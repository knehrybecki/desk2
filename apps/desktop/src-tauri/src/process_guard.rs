//! Cross-platform child-process tree management shared by `automations` and
//! `guardian`: Unix process groups (`killpg`) and Windows Job Objects
//! (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`), plus best-effort RSS inspection.

use std::process::{Child, Command, ExitStatus, Stdio};

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    type Handle = *mut c_void;

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

    #[repr(C)]
    struct BasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    struct ExtendedLimitInformation {
        basic_limit_information: BasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateJobObjectW(lp_job_attributes: *const c_void, lp_name: *const u16) -> Handle;
        fn SetInformationJobObject(
            h_job: Handle,
            info_class: i32,
            info: *const c_void,
            info_len: u32,
        ) -> i32;
        fn AssignProcessToJobObject(h_job: Handle, h_process: Handle) -> i32;
        fn TerminateJobObject(h_job: Handle, exit_code: u32) -> i32;
        fn CloseHandle(h_object: Handle) -> i32;
    }

    pub(super) struct Job(Handle);

    // SAFETY: Windows Job Object handles are safe to transfer across threads.
    unsafe impl Send for Job {}

    impl Job {
        pub(super) fn assign(child: &Child) -> Option<Self> {
            // SAFETY: Null attributes and name create an anonymous job object.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return None;
            }
            let job = Self(handle);
            // SAFETY: ExtendedLimitInformation is all integer fields; zeroed is valid.
            let mut info: ExtendedLimitInformation = unsafe { std::mem::zeroed() };
            info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: `job.0` is valid and `info` matches class 9 layout and size.
            let ok = unsafe {
                SetInformationJobObject(
                    job.0,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                    std::ptr::addr_of!(info).cast::<c_void>(),
                    std::mem::size_of::<ExtendedLimitInformation>() as u32,
                )
            };
            if ok == 0 {
                return None;
            }
            // SAFETY: `job.0` is valid and `child.as_raw_handle()` is the live child process handle.
            let assigned = unsafe { AssignProcessToJobObject(job.0, child.as_raw_handle()) };
            if assigned == 0 {
                return None;
            }
            Some(job)
        }

        pub(super) fn terminate(&self) {
            // SAFETY: `self.0` is a valid job handle held open until `Drop`.
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: `self.0` is owned exclusively by this `Job` and closed once.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}

pub(crate) struct ManagedProcess {
    pub(crate) child: Child,
    #[cfg(windows)]
    job: Option<win_job::Job>,
    reaped: bool,
    tree_killed: bool,
}

impl ManagedProcess {
    pub(crate) fn spawn(mut cmd: Command) -> Result<Self, String> {
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let child = cmd.spawn().map_err(|e| e.to_string())?;
        #[cfg(windows)]
        let job = win_job::Job::assign(&child);
        Ok(Self {
            child,
            #[cfg(windows)]
            job,
            reaped: false,
            tree_killed: false,
        })
    }

    pub(crate) fn pid(&self) -> u32 {
        self.child.id()
    }

    pub(crate) fn try_wait(&mut self) -> Result<Option<ExitStatus>, String> {
        if self.reaped {
            return Ok(None);
        }
        match self.child.try_wait() {
            Ok(Some(st)) => {
                self.reaped = true;
                Ok(Some(st))
            }
            Ok(None) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub(crate) fn kill_tree(&mut self) {
        if self.tree_killed {
            return;
        }
        self.tree_killed = true;
        #[cfg(unix)]
        {
            let pgid = self.child.id() as libc::pid_t;
            if pgid > 0 {
                // SAFETY: `process_group(0)` placed this child and its descendants in group `pgid`.
                unsafe {
                    libc::killpg(pgid, libc::SIGKILL);
                }
            }
        }
        #[cfg(windows)]
        {
            if let Some(job) = &self.job {
                job.terminate();
            } else {
                use std::os::windows::process::CommandExt;
                let _ = Command::new("taskkill.exe")
                    .args(["/T", "/F", "/PID", &self.child.id().to_string()])
                    .creation_flags(0x0800_0000)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
        }
        if !self.reaped {
            let _ = self.child.kill();
            let _ = self.child.wait();
            self.reaped = true;
        }
    }
}

impl Drop for ManagedProcess {
    fn drop(&mut self) {
        if !self.reaped {
            self.kill_tree();
        }
    }
}

/// Best-effort resident set size (in bytes) of a live child process.
#[cfg(target_os = "linux")]
pub(crate) fn process_rss_bytes(pid: u32) -> Option<u64> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            let kb: u64 = rest.split_whitespace().next()?.parse().ok()?;
            return Some(kb.saturating_mul(1024));
        }
    }
    None
}

#[cfg(target_os = "macos")]
pub(crate) fn process_rss_bytes(pid: u32) -> Option<u64> {
    let out = Command::new("/bin/ps")
        .args(["-o", "rss=", "-p", &pid.to_string()])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let kb: u64 = String::from_utf8_lossy(&out.stdout).trim().parse().ok()?;
    Some(kb.saturating_mul(1024))
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(crate) fn process_rss_bytes(_pid: u32) -> Option<u64> {
    let _ = Stdio::null();
    None
}
