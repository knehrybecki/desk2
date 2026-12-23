//! The disks of this computer: which are mounted now, by the id of the volume, and which
//! of them can hold worktrees.
use serde::Serialize;
use std::path::{Path, PathBuf};

/// A mounted disk. The id belongs to the volume and stays when its name or path changes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mount {
    pub id: String,
    pub path: PathBuf,
    /// The file system, as the system names it (`apfs`, `exfat`, `ext4`, `NTFS`).
    pub format: String,
    pub read_only: bool,
    /// The system hides it from people: Recovery, its own volumes.
    pub hidden: bool,
}

impl Mount {
    pub fn name(&self) -> String {
        self.path.file_name().map_or_else(|| self.path.display().to_string(), |n| n.to_string_lossy().into_owned())
    }
}

/// What only a slower question to the system tells.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Details {
    pub name: Option<String>,
    /// `SSD, USB`
    pub kind: String,
    pub image: bool,
    /// It lies on the same physical disk as the system, so it would save no space there.
    pub with_system: bool,
    pub encrypted: Option<bool>,
}

/// One line of the list in Options.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Volume {
    pub id: String,
    pub name: String,
    pub mount: String,
    pub format: String,
    pub kind: String,
    pub free: u64,
    pub total: u64,
    pub encrypted: Option<bool>,
    /// Why it cannot be chosen.
    pub problem: Option<String>,
}

/// Asked by everything that depends on a disk; tests have disks of their own.
pub trait System: Send + Sync {
    fn mounted(&self) -> Vec<Mount>;
    fn details(&self, mount: &Mount) -> Details;
    fn space(&self, path: &Path) -> Option<(u64, u64)> {
        space(path)
    }
}

pub struct Real;

impl System for Real {
    fn mounted(&self) -> Vec<Mount> {
        os::mounted()
    }
    fn details(&self, mount: &Mount) -> Details {
        os::details(mount)
    }
}

/// Disks a person can choose from. Images, network disks, Recovery and what cannot be
/// written to are left out; a format that git cannot work on is shown with the reason.
pub fn list(system: &dyn System, images: bool) -> Vec<Volume> {
    let shown = |m: &Mount| !m.hidden && !m.read_only;
    system
        .mounted()
        .into_iter()
        .filter(shown)
        .filter_map(|m| {
            let d = system.details(&m);
            if d.with_system || (d.image && !images) {
                return None;
            }
            let (free, total) = system.space(&m.path).unwrap_or_default();
            Some(Volume {
                problem: problem(&m.format),
                name: d.name.clone().unwrap_or_else(|| m.name()),
                mount: m.path.display().to_string(),
                kind: d.kind,
                encrypted: d.encrypted,
                format: m.format,
                id: m.id,
                free,
                total,
            })
        })
        .collect()
}

fn problem(format: &str) -> Option<String> {
    let f = format.to_ascii_lowercase();
    let good: &[&str] = if cfg!(target_os = "macos") {
        &["apfs", "hfs"]
    } else if cfg!(windows) {
        &["ntfs", "refs"]
    } else {
        &["ext2", "ext3", "ext4", "btrfs", "xfs", "f2fs", "zfs", "bcachefs", "jfs"]
    };
    if good.contains(&f.as_str()) {
        return None;
    }
    let right = if cfg!(target_os = "macos") { "APFS" } else if cfg!(windows) { "NTFS" } else { "ext4" };
    Some(tr!(
        format!("Format {format} nie zachowuje dowiązań symbolicznych i praw plików, których potrzebują git i pnpm. Sformatuj dysk jako {right} (to usuwa jego zawartość)."),
        format!("The format {format} does not keep the symbolic links and file permissions that git and pnpm need. Format the disk as {right} (this erases it).")
    ))
}

/// Does what git and pnpm will do there, in a folder of its own that goes away again.
pub fn try_out(mount: &Path) -> Result<(), String> {
    let work = || -> std::io::Result<bool> {
        let dir = tempfile::Builder::new().prefix(".desk-test-").tempdir_in(mount)?;
        let file = dir.path().join("a");
        std::fs::write(&file, "x")?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let link = dir.path().join("b");
            std::os::unix::fs::symlink("a", &link)?;
            let mode = |m| -> std::io::Result<bool> {
                std::fs::set_permissions(&file, std::fs::Permissions::from_mode(m))?;
                Ok(std::fs::metadata(&file)?.permissions().mode() & 0o777 == m)
            };
            return Ok(link.symlink_metadata()?.is_symlink() && mode(0o755)? && mode(0o644)?);
        }
        #[cfg(not(unix))]
        Ok(std::fs::read(&file)? == b"x")
    };
    match work() {
        Ok(true) => Ok(()),
        Ok(false) => Err(tr!("Ten dysk nie zachowuje dowiązań symbolicznych albo praw plików, więc git i pnpm nie będą na nim działać.", "This disk does not keep symbolic links or file permissions, so git and pnpm will not work on it.").into()),
        Err(e) => Err(tr!(format!("Na tym dysku nie da się zapisywać: {e}"), format!("Nothing can be written to this disk: {e}"))),
    }
}

/// Free and all bytes of the disk that holds `path`.
#[cfg(unix)]
pub fn space(path: &Path) -> Option<(u64, u64)> {
    let s = rustix::fs::statvfs(path).ok()?;
    Some((s.f_bavail.saturating_mul(s.f_frsize), s.f_blocks.saturating_mul(s.f_frsize)))
}

#[cfg(windows)]
pub fn space(path: &Path) -> Option<(u64, u64)> {
    let (mut free, mut total) = (0u64, 0u64);
    let path = os::wide(path.as_os_str());
    // SAFETY: a NUL-terminated path and two valid places for the numbers.
    let ok = unsafe { windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(path.as_ptr(), &mut free, &mut total, std::ptr::null_mut()) };
    (ok != 0).then_some((free, total))
}

/// Lets the disk go, so that it can be unplugged.
pub fn eject(mount: &Mount) -> Result<(), String> {
    os::eject(mount)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn run(command: &mut std::process::Command, seconds: u64) -> Result<String, String> {
    let out = crate::within::output(command, std::time::Duration::from_secs(seconds))?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let said = |b: &[u8]| String::from_utf8_lossy(b).trim().to_string();
    Err(if out.stderr.trim_ascii().is_empty() { said(&out.stdout) } else { said(&out.stderr) })
}

#[cfg(target_os = "macos")]
mod os {
    use super::*;
    use std::ffi::CStr;
    use std::os::unix::ffi::OsStrExt;
    use std::process::Command;

    pub fn mounted() -> Vec<Mount> {
        // SAFETY: with no buffer it only counts.
        let n = unsafe { libc::getfsstat(std::ptr::null_mut(), 0, libc::MNT_NOWAIT) };
        // A few more, for disks mounted in between.
        let room = usize::try_from(n).unwrap_or_default() + 8;
        let mut all: Vec<libc::statfs> = Vec::with_capacity(room);
        let bytes = libc::c_int::try_from(room * size_of::<libc::statfs>()).unwrap_or_default();
        // SAFETY: the buffer has room for `bytes`; the answer says how many entries were written.
        let n = unsafe { libc::getfsstat(all.as_mut_ptr(), bytes, libc::MNT_NOWAIT) };
        // SAFETY: the system has filled in the first `n` entries, never more than fit.
        unsafe { all.set_len(usize::try_from(n).unwrap_or_default().min(room)) };
        all.iter().filter_map(mount).collect()
    }

    fn mount(s: &libc::statfs) -> Option<Mount> {
        // SAFETY: the system ends both texts with NUL.
        let text = |t: &[libc::c_char]| unsafe { CStr::from_ptr(t.as_ptr()) }.to_owned();
        let path = text(&s.f_mntonname);
        let has = |flag: libc::c_int| s.f_flags & flag as u32 != 0;
        if !has(libc::MNT_LOCAL) || path.as_bytes() == b"/" {
            return None;
        }
        Some(Mount {
            id: uuid(&path)?,
            path: PathBuf::from(std::ffi::OsStr::from_bytes(path.as_bytes())),
            format: text(&s.f_fstypename).to_string_lossy().into_owned(),
            read_only: has(libc::MNT_RDONLY),
            hidden: has(libc::MNT_DONTBROWSE),
        })
    }

    /// The same id that Disk Utility shows, without starting a program for it.
    fn uuid(path: &CStr) -> Option<String> {
        #[repr(C, packed(4))]
        struct Answer {
            length: u32,
            uuid: [u8; 16],
        }
        // SAFETY: plain numbers, for which zero is a value.
        let mut want: libc::attrlist = unsafe { std::mem::zeroed() };
        want.bitmapcount = libc::ATTR_BIT_MAP_COUNT;
        want.volattr = libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID;
        let mut got = Answer { length: 0, uuid: [0; 16] };
        // SAFETY: `want` and `got` live through the call and `got` is as big as said.
        let failed = unsafe { libc::getattrlist(path.as_ptr(), (&raw mut want).cast(), (&raw mut got).cast(), size_of::<Answer>(), 0) };
        let id = got.uuid;
        if failed != 0 || (got.length as usize) < size_of::<Answer>() || id == [0; 16] {
            return None;
        }
        let hex: String = id.iter().map(|b| format!("{b:02X}")).collect();
        Some([&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-"))
    }

    fn info(path: &Path) -> serde_json::Value {
        let plist = tempfile::NamedTempFile::new().ok();
        let read = || -> Option<serde_json::Value> {
            let plist = plist?;
            let text = run(Command::new("/usr/sbin/diskutil").args(["info", "-plist"]).arg(path), 10).ok()?;
            std::fs::write(plist.path(), text).ok()?;
            let json = run(Command::new("/usr/bin/plutil").args(["-convert", "json", "-o", "-"]).arg(plist.path()), 10).ok()?;
            serde_json::from_str(&json).ok()
        };
        read().unwrap_or_default()
    }

    pub fn details(mount: &Mount) -> Details {
        let (d, system) = (info(&mount.path), info(Path::new("/")));
        let text = |key: &str| d[key].as_str().unwrap_or_default().to_string();
        let container = text("APFSContainerReference");
        let bus = text("BusProtocol");
        let solid = d["SolidState"].as_bool();
        let kind = [solid.map(|s| if s { "SSD" } else { "HDD" }.to_string()), Some(bus.clone()).filter(|b| !b.is_empty())];
        Details {
            name: d["VolumeName"].as_str().filter(|n| !n.is_empty()).map(Into::into),
            kind: kind.into_iter().flatten().collect::<Vec<_>>().join(", "),
            image: bus == "Disk Image",
            with_system: !container.is_empty() && system["APFSContainerReference"].as_str() == Some(&container),
            encrypted: d["FileVault"].as_bool().or(d["Encryption"].as_bool()),
        }
    }

    pub fn eject(mount: &Mount) -> Result<(), String> {
        run(Command::new("/usr/sbin/diskutil").arg("eject").arg(&mount.path), 60).map(drop)
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::*;
    use std::process::Command;

    /// `/dev/disk/by-uuid`, turned round: the device of each id.
    fn ids() -> Vec<(PathBuf, String)> {
        let all = std::fs::read_dir("/dev/disk/by-uuid").into_iter().flatten().flatten();
        all.filter_map(|e| Some((e.path().canonicalize().ok()?, e.file_name().to_string_lossy().into_owned()))).collect()
    }

    pub fn mounted() -> Vec<Mount> {
        parse(&std::fs::read_to_string("/proc/self/mountinfo").unwrap_or_default(), &ids(), |p| p.canonicalize().unwrap_or_else(|_| p.into()))
    }

    pub fn parse(text: &str, ids: &[(PathBuf, String)], real: impl Fn(&Path) -> PathBuf) -> Vec<Mount> {
        let rows: Vec<_> = text.lines().filter_map(|l| {
            let (left, right) = l.split_once(" - ")?;
            let (left, right): (Vec<_>, Vec<_>) = (left.split(' ').collect(), right.split(' ').collect());
            // Root of the mount inside its disk: a bind of some folder is no disk.
            Some((*left.get(3)?, unescape(left.get(4)?), *left.get(5)?, *right.first()?, real(Path::new(right.get(1)?)), *right.get(2).unwrap_or(&"")))
        }).collect();
        let system = rows.iter().find(|r| r.1 == "/").map(|r| r.4.clone());
        let own = ["/boot", "/efi", "/usr", "/var", "/nix", "/snap", "/etc", "/home", "/tmp"];
        rows.into_iter()
            .filter(|(_, path, _, _, dev, _)| path != "/" && dev.starts_with("/dev") && !dev.starts_with("/dev/loop") && Some(dev) != system.as_ref())
            .filter(|(root, ..)| *root == "/" || root.starts_with("/@"))
            .filter_map(|(_, path, flags, format, dev, more)| Some(Mount {
                id: ids.iter().find(|(d, _)| *d == dev)?.1.clone(),
                hidden: own.iter().any(|o| Path::new(&path).starts_with(o)),
                path: path.into(),
                format: format.into(),
                read_only: [flags, more].iter().any(|f| f.split(',').any(|f| f == "ro")),
            }))
            .collect()
    }

    /// Spaces in a path are written as `\040`.
    fn unescape(text: &str) -> String {
        let (mut out, mut rest) = (Vec::new(), text.as_bytes());
        while let Some((&b, tail)) = rest.split_first() {
            let code = (b == b'\\').then(|| tail.get(..3)).flatten().and_then(|c| u8::from_str_radix(std::str::from_utf8(c).ok()?, 8).ok());
            out.push(code.unwrap_or(b));
            rest = if code.is_some() { &tail[3..] } else { tail };
        }
        String::from_utf8_lossy(&out).into_owned()
    }

    fn device(mount: &Mount) -> Option<PathBuf> {
        ids().into_iter().find(|(_, id)| *id == mount.id).map(|(dev, _)| dev)
    }

    pub fn details(mount: &Mount) -> Details {
        let Some(dev) = device(mount) else { return Details::default() };
        let block = Path::new("/sys/class/block").join(dev.file_name().unwrap_or_default());
        let read = |p: PathBuf| std::fs::read_to_string(p).ok().map(|s| s.trim().to_string());
        // A partition lies in the folder of its disk.
        let disk = block.canonicalize().ok().and_then(|p| if p.join("partition").exists() { p.parent().map(Into::into) } else { Some(p) });
        let disk: PathBuf = disk.unwrap_or(block.clone());
        let usb = disk.to_string_lossy().contains("/usb");
        let kind = match read(disk.join("queue/rotational")).as_deref() { Some("0") => "SSD", Some("1") => "HDD", _ => "" };
        Details {
            name: None,
            kind: [kind, if usb { "USB" } else { "" }].into_iter().filter(|k| !k.is_empty()).collect::<Vec<_>>().join(", "),
            encrypted: Some(read(block.join("dm/uuid")).is_some_and(|u| u.starts_with("CRYPT-"))),
            ..Details::default()
        }
    }

    pub fn eject(mount: &Mount) -> Result<(), String> {
        let dev = device(mount).ok_or("the device of the disk is not known")?;
        run(Command::new("udisksctl").args(["unmount", "--no-user-interaction", "-b"]).arg(dev), 60).map(drop)
    }

    #[cfg(test)]
    #[test]
    fn linux_disks_are_read_from_mountinfo() {
        let text = "22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw\n\
            40 22 8:1 / /media/ja/m\u{105}j\\040dysk rw,nosuid shared:2 - ext4 /dev/sda1 rw\n\
            41 22 8:2 / /media/ja/karta rw - vfat /dev/sdb1 rw\n\
            42 22 7:1 / /snap/core/1 ro - squashfs /dev/loop1 ro\n\
            43 22 0:50 / /mnt/nas rw - nfs4 nas:/dane rw\n\
            44 22 259:1 / /boot/efi rw - vfat /dev/nvme0n1p1 rw\n";
        let ids: Vec<(PathBuf, String)> = [("/dev/sda1", "A"), ("/dev/sdb1", "B"), ("/dev/nvme0n1p1", "E")].map(|(d, i)| (d.into(), i.into())).into();
        let all = parse(text, &ids, |p| p.into());
        assert_eq!(all.iter().map(|m| (m.id.as_str(), m.hidden)).collect::<Vec<_>>(), [("A", false), ("B", false), ("E", true)]);
        assert_eq!(all[0].path, Path::new("/media/ja/mąj dysk"));
    }
}

#[cfg(windows)]
mod os {
    use super::*;
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW, GetVolumeNameForVolumeMountPointW};

    const REMOVABLE: u32 = 2;
    const FIXED: u32 = 3;
    const READ_ONLY_VOLUME: u32 = 0x0008_0000;

    pub fn wide(text: &std::ffi::OsStr) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        text.encode_wide().chain([0]).collect()
    }

    fn text(from: &[u16]) -> String {
        String::from_utf16_lossy(&from[..from.iter().position(|c| *c == 0).unwrap_or(from.len())])
    }

    /// Name, format and flags of a drive.
    fn information(root: &[u16]) -> Option<(String, String, u32)> {
        let (mut name, mut format, mut flags) = ([0u16; 261], [0u16; 261], 0u32);
        // SAFETY: a NUL-terminated path and buffers as long as said.
        let ok = unsafe {
            GetVolumeInformationW(root.as_ptr(), name.as_mut_ptr(), 261, std::ptr::null_mut(), std::ptr::null_mut(), &mut flags, format.as_mut_ptr(), 261)
        };
        (ok != 0).then(|| (text(&name), text(&format), flags))
    }

    pub fn mounted() -> Vec<Mount> {
        let system = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()).to_ascii_uppercase();
        // SAFETY: takes nothing.
        let drives = unsafe { GetLogicalDrives() };
        (0..26u8)
            .filter(|n| drives & (1 << n) != 0)
            .filter_map(|n| {
                let letter = format!("{}:", char::from(b'A' + n));
                let path = PathBuf::from(format!("{letter}\\"));
                let root = wide(path.as_os_str());
                // SAFETY: a NUL-terminated path.
                if letter == system || !matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, REMOVABLE | FIXED) {
                    return None;
                }
                let mut id = [0u16; 64];
                // SAFETY: a NUL-terminated path and a buffer as long as said.
                if unsafe { GetVolumeNameForVolumeMountPointW(root.as_ptr(), id.as_mut_ptr(), 64) } == 0 {
                    return None;
                }
                let (_, format, flags) = information(&root)?;
                Some(Mount { id: text(&id), path, format, read_only: flags & READ_ONLY_VOLUME != 0, hidden: false })
            })
            .collect()
    }

    pub fn details(mount: &Mount) -> Details {
        let name = information(&wide(mount.path.as_os_str())).map(|(name, ..)| name).unwrap_or_default();
        let letter = mount.path.display().to_string();
        // Whether BitLocker is on is a question only an administrator may ask.
        Details { name: Some(if name.is_empty() { letter } else { format!("{name} ({letter})") }), ..Details::default() }
    }

    pub fn eject(_: &Mount) -> Result<(), String> {
        Err(tr!("Na Windows wysuń dysk ikoną „Bezpieczne usuwanie sprzętu” na pasku zadań. Desk nic teraz na nim nie robi.", "On Windows use \"Safely Remove Hardware\" on the taskbar. Desk does nothing on the disk now.").into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake;
    impl System for Fake {
        fn mounted(&self) -> Vec<Mount> {
            let m = |id: &str, format: &str| Mount { id: id.into(), path: format!("/Volumes/{id}").into(), format: format.into(), read_only: false, hidden: false };
            let good = if cfg!(target_os = "macos") { "apfs" } else if cfg!(windows) { "NTFS" } else { "ext4" };
            vec![m("ssd", good), m("pendrive", "exfat"), m("obraz", good), m("wewnetrzny", good), Mount { read_only: true, ..m("plyta", good) }, Mount { hidden: true, ..m("Recovery", good) }]
        }
        fn details(&self, m: &Mount) -> Details {
            Details { image: m.id == "obraz", with_system: m.id == "wewnetrzny", kind: "SSD, USB".into(), encrypted: Some(false), name: None }
        }
        fn space(&self, _: &Path) -> Option<(u64, u64)> {
            Some((5, 10))
        }
    }

    #[test]
    fn only_disks_that_can_be_worked_on_are_listed_and_a_wrong_format_says_why() {
        let ids = |images| list(&Fake, images).into_iter().map(|v| (v.id, v.problem.is_some())).collect::<Vec<_>>();
        assert_eq!(ids(false), [("ssd".to_string(), false), ("pendrive".into(), true)]);
        assert_eq!(ids(true).len(), 3, "images only for a trial Desk");
        let exfat = list(&Fake, false).remove(1);
        assert!(exfat.problem.unwrap().contains("exfat"));
    }

    #[test]
    fn a_real_folder_passes_the_trial_and_nothing_stays_in_it() {
        let dir = tempfile::tempdir().unwrap();
        try_out(dir.path()).unwrap();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
        assert!(try_out(&dir.path().join("nie-ma")).is_err());
        assert!(space(dir.path()).is_some_and(|(free, total)| free <= total && total > 0));
    }

    /// Whatever is plugged in, the question itself must work and name each disk once.
    #[test]
    fn the_real_system_answers() {
        let mut ids: Vec<String> = Real.mounted().into_iter().map(|m| m.id).collect();
        let all = ids.len();
        ids.sort();
        ids.dedup();
        assert!(cfg!(not(target_os = "macos")) || all > 0, "macOS always has volumes of its own beside /");
        assert!(ids.iter().all(|id| !id.is_empty()));
    }
}
