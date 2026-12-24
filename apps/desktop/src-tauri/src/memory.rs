//! How much memory of the computer is in use.

use serde::Serialize;

/// In bytes.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Memory {
    pub used: u64,
    pub total: u64,
}

/// None where Desk cannot tell.
pub fn read() -> Option<Memory> {
    os::read().filter(|m| m.total > 0 && m.used <= m.total)
}

#[cfg(target_os = "macos")]
mod os {
    /// What Activity Monitor calls used: the memory of programs, of the system and the compressed one. Files kept in
    /// memory do not count, macOS drops them when it needs the place.
    pub fn read() -> Option<super::Memory> {
        unsafe extern "C" {
            fn mach_host_self() -> u32;
            fn host_statistics64(host: u32, flavor: i32, info: *mut i32, count: *mut u32) -> i32;
        }
        // Asked once: every call adds a reference to the port.
        static HOST: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
        let mut total = 0u64;
        let mut len = size_of::<u64>();
        // SAFETY: writes at most `len` bytes into `total`.
        let ok = unsafe { libc::sysctlbyname(c"hw.memsize".as_ptr(), (&raw mut total).cast(), &mut len, std::ptr::null_mut(), 0) } == 0;
        // SAFETY: plain numbers, all zeros is a value of it.
        let mut vm: libc::vm_statistics64 = unsafe { std::mem::zeroed() };
        let mut count = (size_of::<libc::vm_statistics64>() / size_of::<i32>()) as u32;
        // SAFETY: writes at most `count` numbers into `vm`.
        let ok = ok && unsafe { host_statistics64(*HOST.get_or_init(|| mach_host_self()), libc::HOST_VM_INFO64, (&raw mut vm).cast(), &mut count) } == 0;
        // SAFETY: only asks.
        let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) } as u64;
        let pages = u64::from(vm.internal_page_count).saturating_sub(vm.purgeable_count.into()) + u64::from(vm.wire_count) + u64::from(vm.compressor_page_count);
        ok.then_some(super::Memory { used: (pages * page).min(total), total })
    }
}

#[cfg(target_os = "linux")]
mod os {
    pub fn read() -> Option<super::Memory> {
        super::meminfo(&std::fs::read_to_string("/proc/meminfo").ok()?)
    }
}

#[cfg(any(target_os = "linux", test))]
fn meminfo(text: &str) -> Option<Memory> {
    let kb = |name: &str| text.lines().find_map(|l| l.strip_prefix(name)?.trim().strip_suffix("kB")?.trim().parse::<u64>().ok());
    let (total, free) = (kb("MemTotal:")?, kb("MemAvailable:")?);
    Some(Memory { used: total.saturating_sub(free) * 1024, total: total * 1024 })
}

#[cfg(windows)]
mod os {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    pub fn read() -> Option<super::Memory> {
        let mut m = MEMORYSTATUSEX { dwLength: size_of::<MEMORYSTATUSEX>() as u32, ..Default::default() };
        // SAFETY: fills the struct whose size it is told.
        unsafe { GlobalMemoryStatusEx(&mut m) }.ok()?;
        Some(super::Memory { used: m.ullTotalPhys.saturating_sub(m.ullAvailPhys), total: m.ullTotalPhys })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_this_computer_and_proc_meminfo() {
        let m = read().unwrap();
        assert!(m.used > m.total / 50 && m.used <= m.total, "{m:?}");
        assert_eq!(meminfo("MemTotal:  100 kB\nMemFree: 5 kB\nMemAvailable:   40 kB\n"), Some(Memory { used: 60 * 1024, total: 100 * 1024 }));
        assert_eq!(meminfo("nothing"), None);
    }
}
