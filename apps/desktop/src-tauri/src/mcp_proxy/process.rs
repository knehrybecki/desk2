//! Process-tree lifecycle for lazy-started MCP child servers.
//!
//! - Unix: places child in its own process group (`setpgid(0, 0)`) and signals `-pgid`
//!   (`SIGTERM`, then `SIGKILL`) on shutdown so wrappers (`uvx`, `npx`) never leave orphans.
//! - Windows: assigns child to a Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const END_LIMIT: Duration = Duration::from_secs(5);
const STDERR_TAIL_BYTES: usize = 4096;

#[cfg(windows)]
struct JobGuard(windows::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for JobGuard {}

#[cfg(windows)]
impl Drop for JobGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
fn attach_kill_on_close_job(child: &Child) -> Option<JobGuard> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
        SetInformationJobObject,
    };

    unsafe {
        let job = CreateJobObjectW(None, None).ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        );
        if ok.is_err() {
            let _ = windows::Win32::Foundation::CloseHandle(job);
            return None;
        }
        let proc_handle = HANDLE(child.as_raw_handle() as *mut _);
        if AssignProcessToJobObject(job, proc_handle).is_err() {
            let _ = windows::Win32::Foundation::CloseHandle(job);
            return None;
        }
        Some(JobGuard(job))
    }
}

pub(crate) struct ManagedChild {
    pub(crate) child: Child,
    stderr_tail: Arc<Mutex<Vec<u8>>>,
    #[cfg(windows)]
    _job: Option<JobGuard>,
}

impl ManagedChild {
    pub(crate) fn spawn(mut cmd: Command) -> Result<Self, String> {
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            // SAFETY: setpgid(0, 0) is async-signal-safe and puts the child in its own process group.
            unsafe {
                cmd.pre_exec(|| {
                    if libc::setpgid(0, 0) != 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }

        let mut child = cmd.spawn().map_err(|e| e.to_string())?;
        #[cfg(windows)]
        let _job = attach_kill_on_close_job(&child);

        let stderr_tail = Arc::new(Mutex::new(Vec::new()));
        if let Some(mut err) = child.stderr.take() {
            let tail = stderr_tail.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 1024];
                while let Ok(n) = err.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    let mut guard = tail.lock().unwrap_or_else(|e| e.into_inner());
                    guard.extend_from_slice(&buf[..n]);
                    if guard.len() > STDERR_TAIL_BYTES {
                        let drop_n = guard.len() - STDERR_TAIL_BYTES;
                        guard.drain(..drop_n);
                    }
                }
            });
        }

        Ok(Self {
            child,
            stderr_tail,
            #[cfg(windows)]
            _job,
        })
    }

    pub(crate) fn stderr_text(&self) -> String {
        let guard = self.stderr_tail.lock().unwrap_or_else(|e| e.into_inner());
        String::from_utf8_lossy(&guard).trim().to_string()
    }

    pub(crate) fn stop(mut self) -> i32 {
        let start = Instant::now();
        while start.elapsed() < END_LIMIT {
            if let Ok(Some(status)) = self.child.try_wait() {
                return status.code().unwrap_or(1);
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        #[cfg(unix)]
        {
            let pgid = self.child.id() as i32;
            if pgid > 0 {
                unsafe {
                    libc::kill(-pgid, libc::SIGTERM);
                }
                let term_start = Instant::now();
                while term_start.elapsed() < Duration::from_secs(1) {
                    if let Ok(Some(status)) = self.child.try_wait() {
                        return status.code().unwrap_or(1);
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                unsafe {
                    libc::kill(-pgid, libc::SIGKILL);
                }
            }
        }

        let _ = self.child.kill();
        let _ = self.child.wait();
        1
    }
}
