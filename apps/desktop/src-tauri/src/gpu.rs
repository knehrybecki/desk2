//! How busy the graphics card is and which programs keep it busy, as any user may read it: macOS from the registry of
//! IOKit, Windows from its performance counters, Linux from the driver (the whole card: AMD; the programs of this
//! user: every driver that fills `fdinfo`). None: this computer does not say, and Desk says that it does not know.
//! More: docs/badania/karta-graficzna.md.

use std::collections::HashMap;

/// The share of the card each process had since the last look, in %.
pub type Shares = HashMap<u32, f32>;

/// The whole card, for the sensor thread.
pub use os::Total;
/// The programs, only for the open panel.
pub use os::Programs;

/// The time each process has used so far on each part of the card, in nanoseconds.
#[cfg(any(unix, test))]
type Times = HashMap<u32, HashMap<String, u64>>;

/// Of its busiest part, as the Task Manager counts. A program that closed something on the card has used less than
/// before: that counts as nothing. One seen only once is left out.
#[cfg(any(unix, test))]
fn shares(before: &Times, after: &Times, secs: f32) -> Shares {
    let share = |a: &HashMap<String, u64>, b: &HashMap<String, u64>| {
        let most = b.iter().map(|(part, used)| used.saturating_sub(*a.get(part).unwrap_or(used))).max().unwrap_or(0);
        (most as f32 / 1e9 / secs * 100.0).min(100.0)
    };
    after.iter().filter(|_| secs > 0.0).filter_map(|(pid, b)| Some((*pid, share(before.get(pid)?, b)))).collect()
}

/// Remembers the last look at the times.
#[cfg(unix)]
#[derive(Default)]
pub struct Counted(Option<(std::time::Instant, Times)>);

#[cfg(unix)]
impl Counted {
    /// None: nothing to compare with yet, or nothing to read.
    pub fn read(&mut self) -> Option<Shares> {
        let after = os::times();
        let now = std::time::Instant::now();
        let last = std::mem::replace(&mut self.0, after.map(|t| (now, t)));
        let ((then, before), (_, after)) = last.zip(self.0.as_ref())?;
        Some(shares(&before, after, now.duration_since(then).as_secs_f32()))
    }
}

/// "pid 179, WindowServer"
#[cfg(any(target_os = "macos", test))]
fn pid_of(creator: &str) -> Option<u32> {
    creator.strip_prefix("pid ")?.split(',').next()?.trim().parse().ok()
}

/// "pid_1124_luid_0x00000000_0x0000FB3B_phys_0_eng_0_engtype_3D": the process, and the part of the card.
#[cfg(any(windows, test))]
fn part_of(instance: &str) -> Option<(u32, &str)> {
    let (pid, part) = instance.strip_prefix("pid_")?.split_once('_')?;
    Some((pid.parse().ok()?, part))
}

/// The whole card is as busy as its busiest part.
#[cfg(any(windows, test))]
fn whole<'a>(parts: impl Iterator<Item = (&'a str, f32)>) -> Option<f32> {
    let mut sums: HashMap<&str, f32> = HashMap::new();
    parts.for_each(|(part, percent)| *sums.entry(part).or_default() += percent);
    sums.into_values().max_by(f32::total_cmp).map(|n| n.clamp(0.0, 100.0))
}

/// One file of `/proc/<pid>/fdinfo`: the client (one may have many files) and its time on each part, in nanoseconds.
#[cfg(any(target_os = "linux", test))]
fn client(fdinfo: &str) -> Option<(String, Vec<(String, u64)>)> {
    let fields = || fdinfo.lines().filter_map(|line| line.split_once(':')).map(|(k, v)| (k.trim(), v.trim()));
    let of = |name: &str| fields().find(|(k, _)| *k == name).map(|(_, v)| v);
    let card = of("drm-pdev").or(of("drm-driver"))?;
    let used: Vec<_> = fields()
        .filter_map(|(k, v)| {
            let part = k.strip_prefix("drm-engine-").filter(|part| !part.starts_with("capacity-"))?;
            Some((format!("{card} {part}"), v.strip_suffix("ns")?.trim().parse().ok()?))
        })
        .collect();
    (!used.is_empty()).then_some((format!("{card} {}", of("drm-client-id")?), used))
}

#[cfg(target_os = "macos")]
mod os {
    use super::Times;
    use std::ffi::{CStr, c_char, c_void};

    pub use super::Counted as Programs;

    #[derive(Default)]
    pub struct Total;
    impl Total {
        /// %, of the busiest card.
        pub fn read(&mut self) -> Option<f32> {
            busy()
        }
    }

    type CFRef = *const c_void;
    const UTF8: u32 = 0x0800_0100;
    /// kCFNumberSInt64Type
    const INT64: isize = 4;

    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOServiceMatching(name: *const c_char) -> CFRef;
        fn IOServiceGetMatchingServices(port: u32, matching: CFRef, found: *mut u32) -> i32;
        fn IOIteratorNext(iterator: u32) -> u32;
        fn IOObjectRelease(object: u32) -> i32;
        fn IORegistryEntryGetChildIterator(entry: u32, plane: *const c_char, found: *mut u32) -> i32;
        fn IORegistryEntryCreateCFProperty(entry: u32, key: CFRef, allocator: CFRef, options: u32) -> CFRef;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringCreateWithCString(allocator: CFRef, s: *const c_char, encoding: u32) -> CFRef;
        fn CFStringGetCString(s: CFRef, buf: *mut c_char, size: isize, encoding: u32) -> u8;
        fn CFDictionaryGetValue(dict: CFRef, key: CFRef) -> CFRef;
        fn CFNumberGetValue(number: CFRef, kind: isize, value: *mut c_void) -> u8;
        fn CFArrayGetCount(array: CFRef) -> isize;
        fn CFArrayGetValueAtIndex(array: CFRef, i: isize) -> CFRef;
        fn CFGetTypeID(x: CFRef) -> usize;
        fn CFStringGetTypeID() -> usize;
        fn CFDictionaryGetTypeID() -> usize;
        fn CFNumberGetTypeID() -> usize;
        fn CFArrayGetTypeID() -> usize;
        fn CFRelease(x: CFRef);
    }

    /// Something of CoreFoundation that is ours to release.
    struct Owned(CFRef);
    impl Drop for Owned {
        fn drop(&mut self) {
            // SAFETY: made by a function that hands it over, never null (`Owned::new`).
            unsafe { CFRelease(self.0) }
        }
    }
    impl Owned {
        fn new(x: CFRef) -> Option<Self> {
            // then_some would drop Owned(null) and call CFRelease on a missing property.
            (!x.is_null()).then(|| Self(x))
        }
    }

    /// A service or an iterator of IOKit.
    struct Io(u32);
    impl Drop for Io {
        fn drop(&mut self) {
            // SAFETY: handed over by IOKit, never 0 (`Io::new`).
            unsafe { IOObjectRelease(self.0) };
        }
    }
    impl Io {
        fn new(object: u32) -> Option<Self> {
            // IOIteratorNext returns 0 at the end. Never give that sentinel to Drop.
            (object != 0).then(|| Self(object))
        }

        fn next(&self) -> Option<Self> {
            // SAFETY: self is an iterator wherever this is called.
            Self::new(unsafe { IOIteratorNext(self.0) })
        }

        fn children(&self) -> Option<Self> {
            let mut found = 0;
            // SAFETY: a live entry, a C string and a place for the answer.
            let ok = unsafe { IORegistryEntryGetChildIterator(self.0, c"IOService".as_ptr(), &mut found) } == 0;
            Self::new(found).filter(|_| ok)
        }

        fn property(&self, name: &CStr) -> Option<Owned> {
            let key = key(name)?;
            // SAFETY: a live entry and a live key; the answer is ours.
            Owned::new(unsafe { IORegistryEntryCreateCFProperty(self.0, key.0, std::ptr::null(), 0) })
        }
    }

    #[test]
    fn missing_properties_and_exhausted_iterators_have_nothing_to_release() {
        assert!(Owned::new(std::ptr::null()).is_none());
        assert!(Io::new(0).is_none());
    }

    fn key(name: &CStr) -> Option<Owned> {
        // SAFETY: a C string.
        Owned::new(unsafe { CFStringCreateWithCString(std::ptr::null(), name.as_ptr(), UTF8) })
    }

    /// A number in a dictionary.
    fn number(dict: CFRef, name: &CStr) -> Option<i64> {
        let key = key(name)?;
        // SAFETY: every type is asked before it is used as such; what a dictionary gives stays its own.
        unsafe {
            if dict.is_null() || CFGetTypeID(dict) != CFDictionaryGetTypeID() {
                return None;
            }
            let value = CFDictionaryGetValue(dict, key.0);
            if value.is_null() || CFGetTypeID(value) != CFNumberGetTypeID() {
                return None;
            }
            let mut n = 0i64;
            (CFNumberGetValue(value, INT64, (&raw mut n).cast()) != 0).then_some(n)
        }
    }

    fn text(x: &Owned) -> Option<String> {
        let mut buf = [0 as c_char; 256];
        // SAFETY: a string, checked, and a buffer with its size; on success it ends with a zero.
        unsafe {
            (CFGetTypeID(x.0) == CFStringGetTypeID() && CFStringGetCString(x.0, buf.as_mut_ptr(), buf.len() as isize, UTF8) != 0)
                .then(|| CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned())
        }
    }

    fn cards() -> Vec<Io> {
        let mut found = 0;
        // SAFETY: the matching dictionary is taken over by the call, also when it fails.
        let ok = unsafe { IOServiceGetMatchingServices(0, IOServiceMatching(c"IOAccelerator".as_ptr()), &mut found) } == 0;
        let Some(all) = Io::new(found).filter(|_| ok) else { return vec![] };
        std::iter::from_fn(|| all.next()).collect()
    }

    /// %, of the busiest card.
    fn busy() -> Option<f32> {
        let of = |card: &Io| number(card.property(c"PerformanceStatistics")?.0, c"Device Utilization %");
        cards().iter().filter_map(of).max().map(|n| n.clamp(0, 100) as f32)
    }

    /// None: this Mac does not say (an Intel Mac).
    pub(super) fn times() -> Option<Times> {
        let mut all = Times::new();
        for card in cards() {
            let Some(clients) = card.children() else { continue };
            while let Some(client) = clients.next() {
                let Some(pid) = client.property(c"IOUserClientCreator").and_then(|c| super::pid_of(&text(&c)?)) else { continue };
                let Some(queues) = client.property(c"AppUsage") else { continue };
                // SAFETY: an array, checked, read inside its bounds; `number` checks what stands in it.
                let used: i64 = unsafe {
                    if CFGetTypeID(queues.0) != CFArrayGetTypeID() {
                        continue;
                    }
                    (0..CFArrayGetCount(queues.0)).filter_map(|i| number(CFArrayGetValueAtIndex(queues.0, i), c"accumulatedGPUTime")).sum()
                };
                // A program has several clients.
                *all.entry(pid).or_default().entry(String::new()).or_default() += used.max(0) as u64;
            }
        }
        (!all.is_empty()).then_some(all)
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::Times;
    use std::collections::HashSet;
    use std::fs;

    pub use super::Counted as Programs;

    #[derive(Default)]
    pub struct Total;
    impl Total {
        /// Only the driver of AMD says it to everybody.
        pub fn read(&mut self) -> Option<f32> {
            let cards = fs::read_dir("/sys/class/drm").ok()?.flatten();
            let busy = cards.filter_map(|card| fs::read_to_string(card.path().join("device/gpu_busy_percent")).ok()?.trim().parse::<u8>().ok());
            busy.max().map(|n| f32::from(n.min(100)))
        }
    }

    /// None: no program of this user has a card whose driver counts.
    pub(super) fn times() -> Option<Times> {
        let mut all = Times::new();
        for process in fs::read_dir("/proc").ok()?.flatten() {
            let Some(pid) = process.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
            let Ok(files) = fs::read_dir(process.path().join("fd")) else { continue };
            let mut seen = HashSet::new();
            for file in files.flatten() {
                if !fs::read_link(file.path()).is_ok_and(|to| to.starts_with("/dev/dri")) {
                    continue;
                }
                let Ok(info) = fs::read_to_string(process.path().join("fdinfo").join(file.file_name())) else { continue };
                let Some((id, used)) = super::client(&info) else { continue };
                if seen.insert(id) {
                    let parts = all.entry(pid).or_default();
                    used.into_iter().for_each(|(part, ns)| *parts.entry(part).or_default() += ns);
                }
            }
        }
        (!all.is_empty()).then_some(all)
    }
}

#[cfg(windows)]
mod os {
    use super::{Shares, part_of, whole};
    use windows::Win32::System::Performance::{
        PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY, PdhAddEnglishCounterW, PdhCloseQuery,
        PdhCollectQueryData, PdhGetFormattedCounterArrayW, PdhOpenQueryW,
    };
    use windows::core::{PCWSTR, w};

    /// What the Task Manager shows. Every look gives the share since the look before; the first one gives nothing.
    struct Query {
        query: PDH_HQUERY,
        counter: PDH_HCOUNTER,
    }
    // SAFETY: a query may be used from any thread, one at a time, and it lives behind a lock (cpu.rs).
    unsafe impl Send for Query {}

    impl Query {
        fn new() -> Option<Self> {
            let (mut query, mut counter) = (PDH_HQUERY::default(), PDH_HCOUNTER::default());
            // SAFETY: out-pointers to locals; from here on the query is closed in Drop.
            unsafe {
                if PdhOpenQueryW(PCWSTR::null(), 0, &mut query) != 0 {
                    return None;
                }
                let ok = PdhAddEnglishCounterW(query, w!("\\GPU Engine(*)\\Utilization Percentage"), 0, &mut counter) == 0;
                Some(Self { query, counter }).filter(|_| ok)
            }
        }

        /// The name of each instance and its %.
        fn read(&self) -> Option<Vec<(String, f32)>> {
            // SAFETY: the buffer is sized by PDH's first call and outlives the second; the names lie in it.
            unsafe {
                if PdhCollectQueryData(self.query) != 0 {
                    return None;
                }
                let (mut size, mut count) = (0u32, 0u32);
                let _ = PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut size, &mut count, None);
                if size == 0 {
                    return None;
                }
                let n = size as usize / size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>() + 1;
                let mut items = vec![PDH_FMT_COUNTERVALUE_ITEM_W::default(); n];
                if PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut size, &mut count, Some(items.as_mut_ptr())) != 0 {
                    return None;
                }
                let read = items[..(count as usize).min(n)]
                    .iter()
                    // Valid, or valid and new.
                    .filter(|i| i.FmtValue.CStatus <= 1 && !i.szName.is_null())
                    .filter_map(|i| Some((i.szName.to_string().ok()?, i.FmtValue.Anonymous.doubleValue as f32)))
                    .collect::<Vec<_>>();
                (!read.is_empty()).then_some(read)
            }
        }
    }

    impl Drop for Query {
        fn drop(&mut self) {
            // SAFETY: opened in new().
            unsafe {
                let _ = PdhCloseQuery(self.query);
            }
        }
    }

    /// Opened at the first look. None inside: this Windows has no such counter.
    #[derive(Default)]
    struct Counter(Option<Option<Query>>);
    impl Counter {
        fn read(&mut self) -> Option<Vec<(String, f32)>> {
            self.0.get_or_insert_with(Query::new).as_ref()?.read()
        }
    }

    #[derive(Default)]
    pub struct Total(Counter);
    impl Total {
        pub fn read(&mut self) -> Option<f32> {
            whole(self.0.read()?.iter().filter_map(|(name, percent)| Some((part_of(name)?.1, *percent))))
        }
    }

    #[derive(Default)]
    pub struct Programs(Counter);
    impl Programs {
        pub fn read(&mut self) -> Option<Shares> {
            let mut all = Shares::new();
            for (name, percent) in self.0.read()? {
                let Some((pid, _)) = part_of(&name) else { continue };
                let most = all.entry(pid).or_default();
                *most = most.max(percent).min(100.0);
            }
            Some(all)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shares_the_time_of_the_card() {
        assert_eq!(pid_of("pid 179, WindowServer"), Some(179));
        assert_eq!(pid_of("WindowServer"), None);
        let used = |rows: &[(u32, &str, u64)]| {
            let mut all = Times::new();
            rows.iter().for_each(|(pid, part, secs)| _ = all.entry(*pid).or_default().insert(part.to_string(), secs * 1_000_000_000));
            all
        };
        let before = used(&[(1, "gfx", 1), (1, "video", 1), (2, "gfx", 5)]);
        let after = used(&[(1, "gfx", 2), (1, "video", 3), (2, "gfx", 4), (3, "gfx", 9)]);
        let found = shares(&before, &after, 4.0);
        assert_eq!(found.get(&1), Some(&50.0), "its busiest part, not the sum");
        assert_eq!(found.get(&2), Some(&0.0), "it closed something");
        assert_eq!(found.get(&3), None, "seen only once");
    }

    #[test]
    fn reads_the_counters_of_windows() {
        let name = "pid_1124_luid_0x00000000_0x0000FB3B_phys_0_eng_0_engtype_3D";
        assert_eq!(part_of(name), Some((1124, "luid_0x00000000_0x0000FB3B_phys_0_eng_0_engtype_3D")));
        assert_eq!(part_of("_Total"), None);
        assert_eq!(whole([("3d", 30.0), ("copy", 5.0), ("3d", 25.0)].into_iter()), Some(55.0));
        assert_eq!(whole(std::iter::empty()), None, "no card is not a card at rest");
    }

    #[test]
    fn reads_what_a_driver_of_linux_writes() {
        let amd = "pos:\t0\nflags:\t02100002\ndrm-driver:\tamdgpu\ndrm-client-id:\t42\ndrm-pdev:\t0000:03:00.0\ndrm-engine-gfx:\t1500 ns\ndrm-engine-capacity-gfx:\t2\ndrm-engine-dec:\t7 ns\n";
        let (id, used) = client(amd).unwrap();
        assert_eq!((id.as_str(), used), ("0000:03:00.0 42", vec![("0000:03:00.0 gfx".into(), 1500), ("0000:03:00.0 dec".into(), 7)]));
        assert_eq!(client("pos:\t0\nflags:\t02\n"), None, "a file of something else");
        assert_eq!(client("drm-driver:\tnouveau\ndrm-client-id:\t1\n"), None, "a driver that does not count");
    }

    #[test]
    fn reads_this_computer() {
        // A virtual machine may have no card that says how busy it is.
        assert!(Total::default().read().is_none_or(|n| (0.0..=100.0).contains(&n)));
        let mut programs = Programs::default();
        programs.read();
        assert!(programs.read().is_none_or(|all| all.values().all(|n| (0.0..=100.0).contains(n))));
    }
}
