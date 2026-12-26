//! What the system tells about processes, without starting `ps`. Only macOS: elsewhere nothing is known, and the window
//! says "?".

use std::path::PathBuf;
use std::time::Duration;

/// A number alone can belong to another process a moment later; with the exact start it cannot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Id {
    pub pid: u32,
    /// In µs since 1970.
    pub start: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Proc {
    pub id: Id,
    pub parent: u32,
    pub group: u32,
    /// It runs as the user of Desk.
    pub own: bool,
}

pub struct Event {
    /// 0: somebody asked for a look.
    pub pid: u32,
    pub forked: bool,
}

#[cfg(target_os = "macos")]
pub use mac::*;

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use std::ffi::CStr;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};

    /// One structure that `proc_pidinfo` fills. None: no such process, or not ours to read.
    fn info<T>(pid: u32, flavor: i32) -> Option<T> {
        let mut value = std::mem::MaybeUninit::<T>::uninit();
        let size = size_of::<T>() as i32;
        // SAFETY: the system writes at most `size` bytes into `value`; only a full answer is read.
        unsafe {
            (libc::proc_pidinfo(pid as i32, flavor, 0, value.as_mut_ptr().cast(), size) == size).then(|| value.assume_init())
        }
    }

    pub fn one(pid: u32) -> Option<Proc> {
        let info: libc::proc_bsdinfo = info(pid, libc::PROC_PIDTBSDINFO)?;
        // SAFETY: only reads the id of the user.
        let user = unsafe { libc::getuid() };
        (info.pbi_status != libc::SZOMB).then_some(Proc {
            id: Id { pid, start: info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec },
            parent: info.pbi_ppid,
            group: info.pbi_pgid,
            own: info.pbi_uid == user && info.pbi_ruid == user,
        })
    }

    fn pids(read: impl Fn(*mut libc::c_void, i32) -> i32, room: usize) -> Vec<u32> {
        let mut pids = vec![0_i32; room];
        let count = read(pids.as_mut_ptr().cast(), (room * size_of::<i32>()) as i32);
        pids.truncate(count.max(0) as usize);
        pids.into_iter().filter(|pid| *pid > 0).map(|pid| pid as u32).collect()
    }

    /// Every living process.
    pub fn all() -> Vec<Proc> {
        // SAFETY: a null buffer only asks for their number; then the system writes within the given size.
        let room = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) }.max(0) as usize + 256;
        pids(|to, size| unsafe { libc::proc_listallpids(to, size) }, room).into_iter().filter_map(one).collect()
    }

    pub fn children(pid: u32) -> Vec<u32> {
        // SAFETY: the system writes within the given size.
        pids(|to, size| unsafe { libc::proc_listchildpids(pid as i32, to, size) }, 1024)
    }

    /// The arguments and then the environment, as the process got them.
    fn memory(pid: u32) -> Option<(usize, Vec<u8>)> {
        let mut name = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as i32];
        let mut size = 0_usize;
        // SAFETY: the first call asks for the size, the second writes at most that much.
        unsafe {
            if libc::sysctl(name.as_mut_ptr(), 3, std::ptr::null_mut(), &mut size, std::ptr::null_mut(), 0) != 0 { return None; }
            let mut bytes = vec![0_u8; size];
            if libc::sysctl(name.as_mut_ptr(), 3, bytes.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) != 0 { return None; }
            bytes.truncate(size);
            let count = i32::from_ne_bytes(bytes.get(..4)?.try_into().ok()?);
            Some((usize::try_from(count).ok()?, bytes))
        }
    }

    /// After the number: the path of the program, zeros, the arguments, the environment.
    fn strings(bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
        let rest = bytes.get(4..).unwrap_or_default();
        let path = rest.iter().position(|b| *b == 0).unwrap_or(rest.len());
        let zeros = rest[path..].iter().position(|b| *b != 0).unwrap_or(rest.len() - path);
        rest[path + zeros..].split(|b| *b == 0)
    }

    pub fn args(pid: u32) -> Option<Vec<String>> {
        let (count, bytes) = memory(pid)?;
        Some(strings(&bytes).take(count).map(|arg| String::from_utf8_lossy(arg).into_owned()).collect())
    }

    /// The value of one of these variables in the environment of a process. The system hides it for its own programs.
    pub fn mark(pid: u32, names: &[&str]) -> Option<String> {
        let (count, bytes) = memory(pid)?;
        let vars: Vec<_> = strings(&bytes).skip(count).take_while(|var| !var.is_empty()).collect();
        names.iter().find_map(|name| vars.iter().find_map(|var| {
            let value = var.strip_prefix(name.as_bytes())?.strip_prefix(b"=")?;
            Some(String::from_utf8_lossy(value).into_owned())
        }))
    }

    pub fn folder(pid: u32) -> Option<PathBuf> {
        let info: libc::proc_vnodepathinfo = info(pid, libc::PROC_PIDVNODEPATHINFO)?;
        // SAFETY: the system ends the path with a zero.
        let path = unsafe { CStr::from_ptr(info.pvi_cdir.vip_path.as_ptr().cast()) };
        let path = PathBuf::from(path.to_str().ok()?);
        path.is_absolute().then_some(path)
    }

    /// The first process of the session (`setsid`) it stands in: for what works in a terminal, that of the terminal.
    pub fn session(pid: u32) -> Option<u32> {
        // SAFETY: only reads a number.
        u32::try_from(unsafe { libc::getsid(pid as i32) }).ok().filter(|session| *session > 1)
    }

    /// The caller catches processes that live for a few ms, so on a busy computer it must not wait in line.
    pub fn hurry() {
        // SAFETY: changes only the class of this thread.
        unsafe { libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_USER_INITIATED, 0); }
    }

    /// A program that talks with the agent through its input, as MCP servers do, is no command.
    pub fn fed(pid: u32) -> bool {
        const ROOM: usize = 64;
        // SAFETY: zeroes are a valid list; the system writes within the given size.
        unsafe {
            let mut files: [libc::proc_fdinfo; ROOM] = std::mem::zeroed();
            let size = libc::proc_pidinfo(pid as i32, libc::PROC_PIDLISTFDS, 0, files.as_mut_ptr().cast(), size_of_val(&files) as i32);
            let count = (size.max(0) as usize / size_of::<libc::proc_fdinfo>()).min(ROOM);
            // Not readable: no proof that it is a command.
            count == 0 || files[..count].iter().any(|file| file.proc_fd == 0 && matches!(file.proc_fdtype as i32, libc::PROX_FDTYPE_PIPE | libc::PROX_FDTYPE_SOCKET))
        }
    }

    /// The system tells at once when a process starts another one. A look every few seconds would miss the shell of
    /// `server &`, and with it whose server that is.
    pub struct Births(OwnedFd);

    impl Births {
        pub fn new() -> Option<Self> {
            // SAFETY: a new descriptor that nobody else has.
            unsafe {
                let queue = libc::kqueue();
                let births = (queue >= 0).then(|| Self(OwnedFd::from_raw_fd(queue)))?;
                births.change(libc::EV_ADD | libc::EV_CLEAR, 0);
                Some(births)
            }
        }

        /// It ends with the process.
        pub fn watch(&self, pid: u32) {
            let change = libc::kevent {
                ident: pid as usize, filter: libc::EVFILT_PROC, flags: libc::EV_ADD | libc::EV_CLEAR,
                fflags: libc::NOTE_FORK | libc::NOTE_EXEC, data: 0, udata: std::ptr::null_mut(),
            };
            // SAFETY: one valid change, no room for events. A process that is gone gives an error that changes nothing.
            unsafe { libc::kevent(self.0.as_raw_fd(), &change, 1, std::ptr::null_mut(), 0, std::ptr::null()); }
        }

        fn change(&self, flags: u16, fflags: u32) {
            let change = libc::kevent { ident: 0, filter: libc::EVFILT_USER, flags, fflags, data: 0, udata: std::ptr::null_mut() };
            // SAFETY: one valid change, no room for events.
            unsafe { libc::kevent(self.0.as_raw_fd(), &change, 1, std::ptr::null_mut(), 0, std::ptr::null()); }
        }

        /// Ends a wait in another thread.
        pub fn ask(&self) {
            self.change(0, libc::NOTE_TRIGGER);
        }

        pub fn wait(&self, longest: Duration) -> Vec<Event> {
            let time = libc::timespec { tv_sec: longest.as_secs() as i64, tv_nsec: i64::from(longest.subsec_nanos()) };
            // SAFETY: zeroes are valid events; the system fills at most as many as there are.
            unsafe {
                let mut events: [libc::kevent; 64] = std::mem::zeroed();
                let count = libc::kevent(self.0.as_raw_fd(), std::ptr::null(), 0, events.as_mut_ptr(), 64, &time);
                if count < 0 { std::thread::sleep(Duration::from_millis(200)); }
                events[..count.max(0) as usize].iter().map(|event| Event { pid: event.ident as u32, forked: event.fflags & libc::NOTE_FORK != 0 }).collect()
            }
        }
    }

    /// Err: the system refused. A process that is gone is no error.
    pub fn signal(pid: u32, group: bool, signal: i32) -> Result<(), String> {
        let pid = i32::try_from(pid).ok().filter(|pid| *pid > 1).ok_or("pid")?;
        // SAFETY: only sends a signal; whom, the caller has checked just now.
        if unsafe { if group { libc::killpg(pid, signal) } else { libc::kill(pid, signal) } } == 0 { return Ok(()); }
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) { Ok(()) } else { Err(error.to_string()) }
    }

    pub const TERM: i32 = libc::SIGTERM;
    pub const KILL: i32 = libc::SIGKILL;
}

#[cfg(not(target_os = "macos"))]
pub use nothing::*;

#[cfg(not(target_os = "macos"))]
mod nothing {
    use super::*;

    pub const TERM: i32 = 15;
    pub const KILL: i32 = 9;

    pub fn one(_: u32) -> Option<Proc> { None }
    pub fn all() -> Vec<Proc> { vec![] }
    pub fn children(_: u32) -> Vec<u32> { vec![] }
    pub fn args(_: u32) -> Option<Vec<String>> { None }
    pub fn mark(_: u32, _: &[&str]) -> Option<String> { None }
    pub fn folder(_: u32) -> Option<PathBuf> { None }
    pub fn session(_: u32) -> Option<u32> { None }
    pub fn hurry() {}
    pub fn fed(_: u32) -> bool { true }
    pub fn signal(_: u32, _: bool, _: i32) -> Result<(), String> { Err("not here".into()) }

    pub struct Births;

    impl Births {
        pub fn new() -> Option<Self> { None }
        pub fn watch(&self, _: u32) {}
        pub fn ask(&self) {}
        pub fn wait(&self, longest: Duration) -> Vec<Event> {
            std::thread::sleep(longest);
            vec![]
        }
    }
}
