//! The processor in the status bar: how hot and how busy it is, and which tile keeps it busy.
//! Read on Macs with Apple silicon. Elsewhere there is no reading, and the status bar shows nothing.

use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const TICK: Duration = Duration::from_secs(5);
/// Ten minutes.
const HISTORY: usize = 120;
const TOP: usize = 8;
/// The CPU time of the processes is compared over at least this long,
const WINDOW: Duration = Duration::from_millis(400);
/// but not with what was read when the panel was open the last time.
const STALE: Duration = Duration::from_secs(10);

/// The CPU time of all cores since the computer started, in any unit.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Ticks {
    user: u64,
    system: u64,
    idle: u64,
}

/// How busy the processor was, in %.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Sample {
    /// Unix time in seconds.
    at: u64,
    user: f32,
    system: f32,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Process {
    name: String,
    /// % of one core, as Activity Monitor counts.
    percent: f32,
    /// The tile or the chat it runs in.
    owner: Option<String>,
}

/// The tile or the chat that uses the processor most, with everything it started.
#[derive(Debug, PartialEq, Serialize)]
pub struct Busiest {
    owner: String,
    /// Its busiest program.
    program: String,
    percent: f32,
}

#[derive(Serialize)]
pub struct Details {
    celsius: Option<f32>,
    cores: usize,
    /// The last 1, 5 and 15 minutes.
    load: [f64; 3],
    /// One for every 5 s, oldest first.
    history: Vec<Sample>,
    top: Vec<Process>,
    busiest: Option<Busiest>,
}

/// A tile or a chat and its first process.
pub type Root = (String, u32);

struct Proc {
    pid: u32,
    parent: u32,
    name: String,
    /// CPU time so far.
    time: Duration,
}

struct Reading {
    at: Instant,
    procs: Vec<Proc>,
}

impl Reading {
    fn now() -> Self {
        Self { procs: parse_ps(&os::ps()), at: Instant::now() }
    }
}

/// The share of user and of system code between two readings, in %.
fn usage(a: Ticks, b: Ticks) -> Option<(f32, f32)> {
    let user = b.user.checked_sub(a.user)? as f64;
    let system = b.system.checked_sub(a.system)? as f64;
    let all = user + system + b.idle.checked_sub(a.idle)? as f64;
    (all > 0.0).then(|| ((user / all * 100.0) as f32, (system / all * 100.0) as f32))
}

/// `ps -A -o pid=,ppid=,time=,comm=`. The time is minutes and seconds ("413:51.32", with a comma in some
/// languages), the program may be a path with spaces, or "-zsh" for a login shell.
fn parse_ps(out: &str) -> Vec<Proc> {
    out.lines()
        .filter_map(|line| {
            let mut rest = line.trim();
            let mut word = || {
                let (word, tail) = rest.split_once(char::is_whitespace)?;
                rest = tail.trim_start();
                Some(word)
            };
            let (pid, parent, time) = (word()?.parse().ok()?, word()?.parse().ok()?, word()?.replace(',', "."));
            let secs = time.split(':').try_fold(0.0, |sum, part| Some(sum * 60.0 + part.parse::<f64>().ok()?))?;
            let name = rest.rsplit('/').next()?.trim_start_matches('-').to_string();
            Some(Proc { pid, parent, name, time: Duration::try_from_secs_f64(secs).ok()? })
        })
        .collect()
}

/// The tile or the chat of each process: the nearest one above it.
fn owners<'a>(roots: &'a [Root], procs: &[Proc]) -> HashMap<u32, &'a str> {
    let parents: HashMap<u32, u32> = procs.iter().map(|p| (p.pid, p.parent)).collect();
    let roots: HashMap<u32, &str> = roots.iter().map(|(owner, pid)| (*pid, owner.as_str())).collect();
    let owner_of = |mut pid: u32| {
        // Process trees are flatter than this; reused numbers could make a circle.
        for _ in 0..64 {
            if let Some(owner) = roots.get(&pid) {
                return Some(*owner);
            }
            pid = *parents.get(&pid)?;
        }
        None
    };
    procs.iter().filter_map(|p| Some((p.pid, owner_of(p.pid)?))).collect()
}

/// What used the processor between two readings. A process seen only once counts for nothing.
fn compare(before: &Reading, after: &Reading, roots: &[Root]) -> (Vec<Process>, Option<Busiest>) {
    let secs = after.at.duration_since(before.at).as_secs_f32();
    let old: HashMap<u32, Duration> = before.procs.iter().map(|p| (p.pid, p.time)).collect();
    let owners = owners(roots, &after.procs);
    let mut used: Vec<(&Proc, f32)> = after
        .procs
        .iter()
        .filter_map(|p| Some((p, p.time.saturating_sub(*old.get(&p.pid)?).as_secs_f32() / secs * 100.0)))
        .filter(|(_, percent)| *percent >= 0.5)
        .collect();
    used.sort_by(|a, b| b.1.total_cmp(&a.1));
    let mut tiles: Vec<Busiest> = vec![];
    for (p, percent) in &used {
        let Some(owner) = owners.get(&p.pid) else { continue };
        match tiles.iter_mut().find(|t| t.owner == *owner) {
            Some(tile) => tile.percent += percent,
            // They come sorted, so the first program of a tile is its busiest.
            None => tiles.push(Busiest { owner: owner.to_string(), program: p.name.clone(), percent: *percent }),
        }
    }
    let top = used.iter().take(TOP).map(|(p, percent)| Process {
        name: p.name.clone(),
        percent: *percent,
        owner: owners.get(&p.pid).map(|o| o.to_string()),
    });
    (top.collect(), tiles.into_iter().max_by(|a, b| a.percent.total_cmp(&b.percent)))
}

#[derive(Default)]
struct State {
    celsius: Option<f32>,
    ticks: Option<Ticks>,
    history: VecDeque<Sample>,
    last: Option<Reading>,
}

impl State {
    fn add(&mut self, celsius: Option<f32>, ticks: Option<Ticks>, at: u64) {
        self.celsius = celsius;
        if let Some((user, system)) = self.ticks.zip(ticks).and_then(|(a, b)| usage(a, b)) {
            self.history.push_back(Sample { at, user, system });
            if self.history.len() > HISTORY {
                self.history.pop_front();
            }
        }
        self.ticks = ticks;
    }
}

#[derive(Default)]
pub struct Monitor(Mutex<State>);

impl Monitor {
    /// Reads the sensors every 5 s as long as the app runs.
    pub fn start() -> Arc<Self> {
        let monitor = Arc::new(Self::default());
        let own = monitor.clone();
        std::thread::spawn(move || {
            let Some(sensor) = os::Sensor::new() else { return };
            loop {
                let at = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
                let (celsius, ticks) = (sensor.celsius(), os::ticks());
                own.state().add(celsius, ticks, at);
                std::thread::sleep(TICK);
            }
        });
        monitor
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The hottest part of the processor. None: this computer has no sensor Desk can read.
    pub fn celsius(&self) -> Option<f32> {
        self.state().celsius
    }

    /// For the open panel. The first look at the processes has nothing to compare with, so it takes `WINDOW`.
    pub fn details(&self, roots: &[Root]) -> Details {
        let last = self.state().last.take().filter(|r| r.at.elapsed() < STALE);
        let before = last.unwrap_or_else(Reading::now);
        std::thread::sleep(WINDOW.saturating_sub(before.at.elapsed()));
        let after = Reading::now();
        let (top, busiest) = compare(&before, &after, roots);
        let mut state = self.state();
        state.last = Some(after);
        Details {
            celsius: state.celsius,
            cores: std::thread::available_parallelism().map_or(1, |n| n.get()),
            load: os::load(),
            history: state.history.iter().cloned().collect(),
            top,
            busiest,
        }
    }
}

#[cfg(target_os = "macos")]
mod os {
    use super::Ticks;
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::{CFType, CFTypeRef, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};

    const TEMPERATURE: i64 = 15;
    const HOST_CPU_LOAD_INFO: i32 = 3;

    // Not in the public headers. Stats and macmon read the temperatures the same way.
    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOHIDEventSystemClientCreate(allocator: CFTypeRef) -> CFTypeRef;
        fn IOHIDEventSystemClientSetMatching(client: CFTypeRef, matching: CFDictionaryRef) -> i32;
        fn IOHIDEventSystemClientCopyServices(client: CFTypeRef) -> CFArrayRef;
        fn IOHIDServiceClientCopyProperty(service: CFTypeRef, key: CFStringRef) -> CFTypeRef;
        fn IOHIDServiceClientCopyEvent(service: CFTypeRef, kind: i64, options: i32, timestamp: i64) -> CFTypeRef;
        fn IOHIDEventGetFloatValue(event: CFTypeRef, field: i32) -> f64;
    }

    unsafe extern "C" {
        fn mach_host_self() -> u32;
        fn host_statistics(host: u32, flavor: i32, info: *mut u32, count: *mut u32) -> i32;
    }

    /// The sensors on the die of the processor ("PMU tdie1", "PMU tdie2"...).
    pub struct Sensor {
        dies: Vec<CFType>,
        /// The sensors live as long as it does.
        _client: CFType,
    }

    /// Takes over what a "create" or a "copy" function returned.
    fn owned(value: CFTypeRef) -> Option<CFType> {
        // SAFETY: not null, and the caller owns the reference it passes.
        (!value.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(value) })
    }

    impl Sensor {
        pub fn new() -> Option<Self> {
            // Apple's own page, usage 5: temperature.
            let matching = CFDictionary::from_CFType_pairs(&[
                (CFString::from_static_string("PrimaryUsagePage"), CFNumber::from(0xff00)),
                (CFString::from_static_string("PrimaryUsage"), CFNumber::from(5)),
            ]);
            let product = CFString::from_static_string("Product");
            // SAFETY: valid CoreFoundation objects go in, and every result is checked for null and released.
            unsafe {
                let client = owned(IOHIDEventSystemClientCreate(std::ptr::null()))?;
                IOHIDEventSystemClientSetMatching(client.as_CFTypeRef(), matching.as_concrete_TypeRef());
                let services = IOHIDEventSystemClientCopyServices(client.as_CFTypeRef());
                if services.is_null() {
                    return None;
                }
                let services: CFArray<CFType> = CFArray::wrap_under_create_rule(services);
                let on_die = |service: &CFType| {
                    owned(IOHIDServiceClientCopyProperty(service.as_CFTypeRef(), product.as_concrete_TypeRef()))
                        .and_then(|name| name.downcast::<CFString>())
                        .is_some_and(|name| name.to_string().contains("tdie"))
                };
                let dies: Vec<CFType> = services.iter().filter(|s| on_die(s)).map(|s| s.clone()).collect();
                (!dies.is_empty()).then_some(Self { dies, _client: client })
            }
        }

        pub fn celsius(&self) -> Option<f32> {
            self.dies
                .iter()
                .filter_map(|die| {
                    // SAFETY: the sensor is retained by `self`; `owned` releases the event.
                    let event = owned(unsafe { IOHIDServiceClientCopyEvent(die.as_CFTypeRef(), TEMPERATURE, 0, 0) })?;
                    Some(unsafe { IOHIDEventGetFloatValue(event.as_CFTypeRef(), (TEMPERATURE as i32) << 16) } as f32)
                })
                // A sensor that is off reports nonsense.
                .filter(|c| (1.0..=130.0).contains(c))
                .reduce(f32::max)
        }
    }

    pub fn ticks() -> Option<Ticks> {
        // Asked once: every call adds a reference to the port.
        static HOST: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
        // SAFETY: takes nothing.
        let host = *HOST.get_or_init(|| unsafe { mach_host_self() });
        let mut ticks = [0u32; 4];
        let mut count = ticks.len() as u32;
        // SAFETY: writes at most `count` numbers into `ticks`.
        let ok = unsafe { host_statistics(host, HOST_CPU_LOAD_INFO, ticks.as_mut_ptr(), &mut count) } == 0;
        let [user, system, idle, nice] = ticks.map(u64::from);
        ok.then_some(Ticks { user: user + nice, system, idle })
    }

    pub fn load() -> [f64; 3] {
        let mut load = [0.0; 3];
        // SAFETY: writes at most 3 numbers into `load`.
        unsafe { libc::getloadavg(load.as_mut_ptr(), 3) };
        load
    }

    /// `ps` runs as root, so it sees the processes of the system too.
    pub fn ps() -> String {
        std::process::Command::new("/bin/ps")
            .args(["-A", "-o", "pid=,ppid=,time=,comm="])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default()
    }
}

#[cfg(not(target_os = "macos"))]
mod os {
    pub struct Sensor;

    impl Sensor {
        pub fn new() -> Option<Self> {
            None
        }
        pub fn celsius(&self) -> Option<f32> {
            None
        }
    }

    pub fn ticks() -> Option<super::Ticks> {
        None
    }
    pub fn load() -> [f64; 3] {
        [0.0; 3]
    }
    pub fn ps() -> String {
        String::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_user_and_system_and_keeps_ten_minutes() {
        let a = Ticks { user: 100, system: 50, idle: 850 };
        assert_eq!(usage(a, Ticks { user: 160, system: 70, idle: 870 }), Some((60.0, 20.0)));
        assert_eq!(usage(a, a), None);
        // The counters started again.
        assert_eq!(usage(a, Ticks { user: 1, system: 1, idle: 1 }), None);

        let mut state = State::default();
        for i in 0..=(HISTORY as u64 + 5) {
            state.add(Some(50.0), Some(Ticks { user: i * 3, system: i, idle: i * 6 }), i);
        }
        assert_eq!(state.history.len(), HISTORY);
        assert_eq!(state.history.back(), Some(&Sample { at: HISTORY as u64 + 5, user: 30.0, system: 10.0 }));
    }

    #[test]
    fn reads_ps() {
        let out = "    1     0  32:21.97 /sbin/launchd\n  412     1   0:00,50 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper (Renderer)\nbad\n  900   412 413:51.32 -zsh\n";
        let rows: Vec<_> = parse_ps(out).into_iter().map(|p| (p.pid, p.parent, p.name, p.time.as_millis())).collect();
        assert_eq!(rows, [
            (1, 0, "launchd".into(), 1_941_970),
            (412, 1, "Google Chrome Helper (Renderer)".into(), 500),
            (900, 412, "zsh".to_string(), 24_831_320),
        ]);
    }

    #[test]
    fn names_the_tile_of_a_process_and_the_busiest_one() {
        let start = Instant::now();
        let reading = |secs: u64, rows: &[(u32, u32, &str, u64)]| Reading {
            at: start + Duration::from_secs(secs),
            procs: rows.iter().map(|&(pid, parent, name, ms)| Proc { pid, parent, name: name.into(), time: Duration::from_millis(ms) }).collect(),
        };
        let before = reading(0, &[(1, 0, "launchd", 0), (100, 1, "zsh", 0), (110, 100, "cargo", 0), (111, 110, "rustc", 0), (200, 1, "claude", 0), (300, 1, "WindowServer", 0)]);
        // 112 started in between.
        let after = reading(1, &[(1, 0, "launchd", 0), (100, 1, "zsh", 0), (110, 100, "cargo", 300), (111, 110, "rustc", 400), (112, 110, "rustc", 900), (200, 1, "claude", 500), (300, 1, "WindowServer", 600)]);
        let (top, busiest) = compare(&before, &after, &[("shop".into(), 100), ("chat".into(), 200)]);
        let top: Vec<_> = top.iter().map(|p| (p.name.as_str(), p.percent.round(), p.owner.as_deref())).collect();
        assert_eq!(top, [("WindowServer", 60.0, None), ("claude", 50.0, Some("chat")), ("rustc", 40.0, Some("shop")), ("cargo", 30.0, Some("shop"))]);
        let busiest = busiest.unwrap();
        assert_eq!((busiest.owner.as_str(), busiest.program.as_str(), busiest.percent.round()), ("shop", "rustc", 70.0));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_this_mac() {
        // A virtual machine has no sensors.
        if let Some(sensor) = os::Sensor::new() {
            let celsius = sensor.celsius().expect("a sensor on the die answers");
            assert!((10.0..=120.0).contains(&celsius), "{celsius}");
        }
        assert!(os::ticks().is_some_and(|t| t.idle > 0));
        let details = Monitor::default().details(&[("self".into(), std::process::id())]);
        assert!(details.load[0] > 0.0 && details.cores > 1, "{:?}", details.load);
        assert!(details.top.len() <= TOP);
    }
}
