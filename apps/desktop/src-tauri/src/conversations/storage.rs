//! Directory-relative IO for Claude transcripts. In particular, account
//! switches must not read or replace files through redirected paths.

use super::is_session_id;
use std::{
    ffi::OsStr,
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
};

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "expected a regular, unlinked transcript",
    )
}

fn transcript_id(name: &OsStr) -> Option<String> {
    let id = name.to_str()?.strip_suffix(".jsonl")?;
    is_session_id(id).then(|| id.to_owned())
}

fn copy_snapshot(source: &mut File, target: &mut File) -> io::Result<()> {
    source.seek(SeekFrom::Start(0))?;
    let len = source.metadata()?.len();
    // The source tile is deliberately still running. Copy at most the bytes
    // present when the snapshot starts, not an indefinitely growing file.
    if io::copy(&mut source.take(len), target)? != len {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    target.sync_all()
}

#[cfg(unix)]
mod platform {
    use super::*;
    use rustix::{
        fd::OwnedFd,
        fs::{self, AtFlags, Dir, FileType, Mode, OFlags},
        io::Errno,
    };
    use std::{
        os::unix::{ffi::OsStrExt, fs::MetadataExt},
        path::Component,
    };

    const DIRECTORY: OFlags = OFlags::RDONLY
        .union(OFlags::DIRECTORY)
        .union(OFlags::NOFOLLOW)
        .union(OFlags::CLOEXEC);

    pub(super) struct Directory(OwnedFd);

    impl Directory {
        pub(super) fn open(path: &Path) -> io::Result<Self> {
            if !path.is_absolute() {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let mut fd = fs::open("/", DIRECTORY, Mode::empty())?;
            for component in path.components() {
                match component {
                    Component::RootDir => {}
                    Component::Normal(name) => {
                        fd = fs::openat(&fd, name, DIRECTORY, Mode::empty())?
                    }
                    _ => return Err(io::ErrorKind::InvalidInput.into()),
                }
            }
            Ok(Self(fd))
        }

        // name is literal "projects" or the single derived folder name.
        pub(super) fn child(self, name: &OsStr, create: bool) -> io::Result<Self> {
            let open = || fs::openat(&self.0, name, DIRECTORY, Mode::empty());
            let fd = match open() {
                Err(Errno::NOENT) if create => {
                    match fs::mkdirat(&self.0, name, Mode::RUSR | Mode::WUSR | Mode::XUSR) {
                        Ok(()) | Err(Errno::EXIST) => {}
                        Err(e) => return Err(e.into()),
                    }
                    open()?
                }
                result => result?,
            };
            Ok(Self(fd))
        }

        pub(super) fn candidates(&self) -> io::Result<Vec<(u64, String)>> {
            let mut files = Vec::new();
            for entry in Dir::read_from(&self.0)? {
                let entry = entry?;
                let name = OsStr::from_bytes(entry.file_name().to_bytes());
                let Some(id) = transcript_id(name) else {
                    continue;
                };
                match fs::statat(&self.0, name, AtFlags::SYMLINK_NOFOLLOW) {
                    Ok(st)
                        if FileType::from_raw_mode(st.st_mode) == FileType::RegularFile
                            && st.st_nlink == 1 =>
                    {
                        let time = u64::try_from(st.st_mtime)
                            .unwrap_or_default()
                            .saturating_mul(1000)
                            .saturating_add(st.st_mtime_nsec as u64 / 1_000_000);
                        files.push((time, id));
                    }
                    Ok(_) | Err(Errno::NOENT) => {}
                    Err(e) => return Err(e.into()),
                }
            }
            Ok(files)
        }

        pub(super) fn read(&self, name: &str) -> io::Result<File> {
            let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::CLOEXEC | OFlags::NONBLOCK;
            let file = File::from(fs::openat(&self.0, name, flags, Mode::empty())?);
            let meta = file.metadata()?;
            if !meta.is_file() || meta.nlink() != 1 {
                return Err(invalid());
            }
            Ok(file)
        }

        pub(super) fn copy_new(&self, name: &str, source: &mut File) -> io::Result<()> {
            self.write(name, source, false)
        }

        /// Swaps the whole file at once. A rename replaces the name itself, so a link put there meanwhile is not followed.
        pub(super) fn replace(&self, name: &str, source: &mut File) -> io::Result<()> {
            self.write(name, source, true)
        }

        fn write(&self, name: &str, source: &mut File, replace: bool) -> io::Result<()> {
            let tmp = format!(".desk-account-{:032x}.tmp", rand::random::<u128>());
            let flags =
                OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
            let mut file = File::from(fs::openat(
                &self.0,
                tmp.as_str(),
                flags,
                Mode::RUSR | Mode::WUSR,
            )?);
            let result = copy_snapshot(source, &mut file).and_then(|()| match replace {
                true => Ok(fs::renameat(&self.0, tmp.as_str(), &self.0, name)?),
                false => self.publish_new(&tmp, name),
            });
            // Also clean up our own temporary file on every error (including EEXIST).
            if result.is_err() {
                let _ = fs::unlinkat(&self.0, tmp.as_str(), AtFlags::empty());
            }
            result
        }

        #[cfg(any(
            target_vendor = "apple",
            target_os = "linux",
            target_os = "android",
            target_os = "redox"
        ))]
        fn publish_new(&self, tmp: &str, name: &str) -> io::Result<()> {
            fs::renameat_with(&self.0, tmp, &self.0, name, fs::RenameFlags::NOREPLACE)?;
            Ok(())
        }

        #[cfg(not(any(
            target_vendor = "apple",
            target_os = "linux",
            target_os = "android",
            target_os = "redox"
        )))]
        fn publish_new(&self, tmp: &str, name: &str) -> io::Result<()> {
            // A same-directory link exposes only the complete snapshot and fails
            // if the destination appeared in the meantime, just like exclusive rename.
            fs::linkat(&self.0, tmp, &self.0, name, AtFlags::empty())?;
            let _ = fs::unlinkat(&self.0, tmp, AtFlags::empty());
            Ok(())
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        fs::{self, OpenOptions},
        os::windows::{
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        },
        path::{Component, PathBuf},
    };
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
        GetFileInformationByHandle,
    };

    pub(super) struct Directory {
        path: PathBuf,
        // Without FILE_SHARE_DELETE, ancestors cannot be exchanged for junctions
        // or symlinks between validation and the atomic pathname operation.
        guards: Vec<File>,
    }

    fn open_dir(path: &Path) -> io::Result<File> {
        let handle = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let meta = handle.metadata()?;
        if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(invalid());
        }
        Ok(handle)
    }

    impl Directory {
        pub(super) fn open(path: &Path) -> io::Result<Self> {
            if !path.is_absolute() {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            let mut dir = Self {
                path: PathBuf::new(),
                guards: Vec::new(),
            };
            for component in path.components() {
                dir.path.push(component.as_os_str());
                match component {
                    Component::Prefix(_) => {}
                    Component::RootDir | Component::Normal(_) => {
                        dir.guards.push(open_dir(&dir.path)?)
                    }
                    _ => return Err(io::ErrorKind::InvalidInput.into()),
                }
            }
            Ok(dir)
        }

        pub(super) fn child(mut self, name: &OsStr, create: bool) -> io::Result<Self> {
            self.path.push(name);
            let file = match open_dir(&self.path) {
                Err(e) if e.kind() == io::ErrorKind::NotFound && create => {
                    match fs::create_dir(&self.path) {
                        Ok(()) => {}
                        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                        Err(e) => return Err(e),
                    }
                    open_dir(&self.path)?
                }
                result => result?,
            };
            self.guards.push(file);
            Ok(self)
        }

        pub(super) fn candidates(&self) -> io::Result<Vec<(u64, String)>> {
            let mut files = Vec::new();
            for entry in fs::read_dir(&self.path)? {
                let entry = entry?;
                let Some(id) = transcript_id(&entry.file_name()) else {
                    continue;
                };
                let meta = fs::symlink_metadata(entry.path())?;
                if meta.is_file() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
                    files.push((crate::claude_projects::modified_ms(&meta), id));
                }
            }
            Ok(files)
        }

        pub(super) fn read(&self, name: &str) -> io::Result<File> {
            let file = OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
                .open(self.path.join(name))?;
            let meta = file.metadata()?;
            let mut info: BY_HANDLE_FILE_INFORMATION = Default::default();
            // SAFETY: file owns the live handle and info is an initialized output buffer.
            let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            if !meta.is_file()
                || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                || info.nNumberOfLinks != 1
            {
                return Err(invalid());
            }
            Ok(file)
        }

        pub(super) fn copy_new(&self, name: &str, source: &mut File) -> io::Result<()> {
            let mut tmp = tempfile::Builder::new()
                .prefix(".desk-account-")
                .suffix(".tmp")
                .tempfile_in(&self.path)?;
            copy_snapshot(source, tmp.as_file_mut())?;
            tmp.persist_noclobber(self.path.join(name))
                .map(|_| ())
                .map_err(|e| e.error)
        }

        pub(super) fn replace(&self, name: &str, source: &mut File) -> io::Result<()> {
            let mut tmp = tempfile::Builder::new()
                .prefix(".desk-account-")
                .suffix(".tmp")
                .tempfile_in(&self.path)?;
            copy_snapshot(source, tmp.as_file_mut())?;
            tmp.persist(self.path.join(name))
                .map(|_| ())
                .map_err(|e| e.error)
        }
    }
}

// Keep the platform details private to transcript operations.
pub(super) struct Directory(platform::Directory);

impl Directory {
    pub(super) fn open(path: &Path) -> io::Result<Self> {
        platform::Directory::open(path).map(Self)
    }

    pub(super) fn project(config: &Path, cwd: &Path, create: bool) -> io::Result<Self> {
        let folder = super::folder(Path::new(""), cwd);
        let name = folder.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        Self::open(config)?
            .0
            .child(OsStr::new("projects"), create)?
            .child(name, create)
            .map(Self)
    }

    pub(super) fn candidates(&self) -> io::Result<Vec<(u64, String)>> {
        self.0.candidates()
    }

    pub(super) fn read(&self, name: &str) -> io::Result<File> {
        self.0.read(name)
    }

    pub(super) fn copy_new(&self, name: &str, source: &mut File) -> io::Result<()> {
        self.0.copy_new(name, source)
    }

    pub(super) fn replace(&self, name: &str, source: &mut File) -> io::Result<()> {
        self.0.replace(name, source)
    }
}
