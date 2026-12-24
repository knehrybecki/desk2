//! The volume of the sound that the Mac plays now.
use std::ffi::c_void;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sound {
    /// 0 to 100.
    pub level: u8,
    pub muted: bool,
}

impl Sound {
    pub fn text(self) -> String {
        if self.muted {
            tr!("Dźwięk wyciszony", "Sound muted").into()
        } else {
            tr!(format!("Głośność {}%", self.level), format!("Volume {}%", self.level))
        }
    }
    /// What the person asked for.
    pub fn wanted(self, level: Option<u8>, step: Option<i8>, mute: Option<bool>) -> Self {
        let level = level.unwrap_or(self.level).min(100);
        let level = (i16::from(level) + i16::from(step.unwrap_or(0))).clamp(0, 100) as u8;
        // A new volume that nobody hears would not be what they asked for.
        Self { level, muted: mute.unwrap_or(false) }
    }
    /// Devices round the volume to their own steps.
    pub fn near(self, other: Self) -> bool {
        self.muted == other.muted && self.level.abs_diff(other.level) <= 3
    }
}

#[repr(C)]
struct Address {
    selector: u32,
    scope: u32,
    element: u32,
}
#[link(name = "CoreAudio", kind = "framework")]
unsafe extern "C" {
    fn AudioObjectGetPropertyData(object: u32, at: *const Address, qualifier: u32, q: *const c_void, size: *mut u32, out: *mut c_void) -> i32;
    fn AudioObjectSetPropertyData(object: u32, at: *const Address, qualifier: u32, q: *const c_void, size: u32, data: *const c_void) -> i32;
    fn AudioObjectHasProperty(object: u32, at: *const Address) -> u8;
}
const fn code(text: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*text)
}
const SYSTEM: u32 = 1;
const LEVEL: Address = Address { selector: code(b"vmvc"), scope: code(b"outp"), element: 0 };
const MUTE: Address = Address { selector: code(b"mute"), scope: code(b"outp"), element: 0 };

fn read<T: Default>(object: u32, at: &Address) -> Option<T> {
    let mut out = T::default();
    let mut size = size_of::<T>() as u32;
    // SAFETY: `out` has room for `size` bytes, and T is a plain number.
    let code = unsafe { AudioObjectGetPropertyData(object, at, 0, std::ptr::null(), &mut size, (&raw mut out).cast()) };
    (code == 0).then_some(out)
}
fn write<T>(object: u32, at: &Address, value: T) -> bool {
    // SAFETY: a plain number of the size told.
    unsafe { AudioObjectSetPropertyData(object, at, 0, std::ptr::null(), size_of::<T>() as u32, (&raw const value).cast()) == 0 }
}
fn output() -> Option<u32> {
    read(SYSTEM, &Address { selector: code(b"dOut"), scope: code(b"glob"), element: 0 }).filter(|id| *id != 0)
}

/// None: this output has no volume of its own (a screen, some amplifiers).
pub fn now() -> Option<Sound> {
    let device = output()?;
    let level: f32 = read(device, &LEVEL)?;
    let muted = read::<u32>(device, &MUTE).unwrap_or(0) != 0;
    Some(Sound { level: (level * 100.).round().clamp(0., 100.) as u8, muted })
}

pub fn set(to: Sound) -> bool {
    let Some(device) = output() else { return false };
    // SAFETY: a live device and a constant address.
    let mutes = unsafe { AudioObjectHasProperty(device, &MUTE) } != 0;
    write(device, &LEVEL, f32::from(to.level) / 100.) && (if mutes { write(device, &MUTE, u32::from(to.muted)) } else { !to.muted })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_the_person_asked_for_stays_in_range_and_is_heard() {
        let now = Sound { level: 95, muted: true };
        assert_eq!(now.wanted(Some(30), None, None), Sound { level: 30, muted: false });
        assert_eq!(now.wanted(None, Some(10), None), Sound { level: 100, muted: false });
        assert_eq!(now.wanted(None, None, Some(true)), now);
        assert_eq!(Sound { level: 4, muted: false }.wanted(None, Some(-10), None).level, 0);
        assert!(Sound { level: 30, muted: false }.near(Sound { level: 31, muted: false }));
        assert!(!Sound { level: 30, muted: false }.near(Sound { level: 30, muted: true }));
    }

    /// Sets the volume to exactly what it is, so nothing is heard.
    #[test]
    #[ignore = "a trial by hand: writes to the sound output of this Mac"]
    fn trial_how_long_the_volume_takes() {
        for _ in 0..5 {
            let began = std::time::Instant::now();
            let device = output().expect("an output");
            let level: f32 = read(device, &LEVEL).expect("a volume of its own");
            assert!(write(device, &LEVEL, level));
            let after: f32 = read(device, &LEVEL).unwrap();
            eprintln!("read, set and read again: {} us", began.elapsed().as_micros());
            assert!((after - level).abs() < 0.01);
        }
    }

    /// Only reads: nobody's music changes because of a test.
    #[test]
    fn reads_the_volume_of_this_mac() {
        if let Some(sound) = now() {
            assert!(sound.level <= 100);
        }
    }
}
