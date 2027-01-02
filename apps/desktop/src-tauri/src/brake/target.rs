//! What a command is aimed at: a folder of the project or a foreign one, an address of this network or a foreign one.

use super::shell::UNKNOWN;
use std::collections::HashMap;
use std::net::IpAddr;
use std::path::{Component, Path, PathBuf};

/// Where a session works and what belongs to it.
#[derive(Clone, Debug, Default)]
pub struct Place {
    /// The folder the command starts in.
    pub cwd: PathBuf,
    /// The project of the session.
    pub root: PathBuf,
    pub home: PathBuf,
    /// Repository owners as `host/owner` that Desk noted from the projects of the person, before an agent could change them.
    pub owners: Vec<String>,
    /// The hosts of the repository of this project, by the same notes.
    pub hosts: Vec<String>,
    /// The files of the brake itself: no agent writes there.
    pub guarded: Vec<PathBuf>,
    /// Folders for temporary files.
    pub temporary: Vec<PathBuf>,
    /// The command that moves things to the Trash on this computer, if there is one.
    pub trash: Option<Trash>,
    /// Active project-wide prohibition rules loaded from the runtime snapshot.
    pub project_rules: Vec<crate::project_rules::ProjectRule>,
}

impl Place {
    /// Returns the first enabled file rule matching `path` relative to `self.root`, along with its relative path.
    pub fn matching_file_rule(&self, path: &Path) -> Option<(&crate::project_rules::ProjectRule, String)> {
        if self.project_rules.is_empty() {
            return None;
        }
        let clean = plain(path);
        let root = plain(&self.root);
        let rel = clean
            .strip_prefix(&root)
            .ok()
            .or_else(|| {
                let real_path = real(&clean);
                let real_root = dunce_canonicalize(&root).unwrap_or(root);
                real_path.strip_prefix(&real_root).ok().map(Path::to_path_buf).and_then(|_| None)
            });
        let rel_buf = match rel {
            Some(r) => r.to_path_buf(),
            None => {
                let real_path = real(&clean);
                let real_root = dunce_canonicalize(&self.root).unwrap_or_else(|_| plain(&self.root));
                real_path.strip_prefix(&real_root).ok()?.to_path_buf()
            }
        };
        let rel_str = rel_buf.to_string_lossy().replace('\\', "/");
        self.project_rules
            .iter()
            .find(|r| r.matches_file(&rel_str))
            .map(|r| (r, rel_str))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Trash {
    Mac,
    Linux,
    Windows,
}

impl Trash {
    pub fn here() -> Option<Self> {
        if cfg!(target_os = "macos") {
            // Comes with macOS 15.
            Path::new("/usr/bin/trash").is_file().then_some(Self::Mac)
        } else if cfg!(windows) {
            Some(Self::Windows)
        } else {
            ["/usr/bin/gio", "/usr/local/bin/gio", "/bin/gio"].iter().any(|p| Path::new(p).is_file()).then_some(Self::Linux)
        }
    }

    pub fn command(self, path: &str) -> String {
        match self {
            Self::Mac => format!("/usr/bin/trash {}", crate::tmux::shell_quote(path)),
            Self::Linux => format!("gio trash {}", crate::tmux::shell_quote(path)),
            Self::Windows => {
                let quoted = path.replace('\'', "''");
                let call = if Path::new(path).is_dir() { "DeleteDirectory" } else { "DeleteFile" };
                format!("Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::{call}('{quoted}', 'OnlyErrorDialogs', 'SendToRecycleBin')")
            }
        }
    }
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Folder {
    /// Of the project, temporary, or something that a build makes again.
    Own,
    /// Not of the project, or the whole project at once.
    Foreign,
    /// In the Trash: from there nothing comes back.
    Trash,
    /// The text of the command does not tell.
    Unknown,
}

/// Folders that a build or an installation makes again.
const MADE: [&str; 13] = ["node_modules", "target", "dist", "build", ".cache", "Caches", "DerivedData", "__pycache__", ".venv", "venv", ".next", ".turbo", ".pnpm-store"];

/// Whether a pattern of the shell matches this name.
fn glob(pattern: &str, name: &str) -> bool {
    let mut chars = pattern.chars();
    let Some(first) = chars.next() else { return name.is_empty() };
    let rest = chars.as_str();
    let next = name.chars().next();
    let after = &name[next.map_or(0, char::len_utf8)..];
    match first {
        '*' => glob(rest, name) || (next.is_some() && glob(pattern, after)),
        '?' => next.is_some() && glob(rest, after),
        // Which characters stand in the brackets is not looked at: it may match.
        '[' => next.is_some() && rest.char_indices().skip(1).find(|(_, c)| *c == ']').is_none_or(|(end, _)| glob(&rest[end + 1..], after)),
        c => next == Some(c) && glob(rest, after),
    }
}

/// `path` without `.` and `..`, without asking the disk.
pub fn plain(path: &Path) -> PathBuf {
    let mut done = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                done.pop();
            }
            _ => done.push(part),
        }
    }
    done
}

/// `path` with the links on the way followed as far as it exists. The last part stays: removing a link leaves its target.
fn real(path: &Path) -> PathBuf {
    let (mut head, mut tail) = (path.parent(), path.file_name().map(PathBuf::from).unwrap_or_default());
    while let Some(dir) = head {
        if let Ok(found) = dunce_canonicalize(dir) {
            return found.join(tail);
        }
        tail = dir.file_name().map(PathBuf::from).unwrap_or_default().join(tail);
        head = dir.parent();
    }
    path.to_path_buf()
}

/// Windows answers with `\\?\C:\…`; without that the paths compare.
fn dunce_canonicalize(path: &Path) -> std::io::Result<PathBuf> {
    let found = std::fs::canonicalize(path)?;
    Ok(match found.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(short) if !short.starts_with("UNC") => PathBuf::from(short),
        _ => found,
    })
}

impl Place {
    /// The path a word names, if the text tells it.
    pub fn path(&self, word: &str, cwd: Option<&Path>) -> Option<PathBuf> {
        if word.contains(UNKNOWN) {
            return None;
        }
        // Git Bash on Windows writes `/c/Users`.
        let bytes = word.as_bytes();
        if cfg!(windows) && bytes.len() > 2 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b'/' {
            return Some(plain(Path::new(&format!("{}:{}", bytes[1] as char, &word[2..]))));
        }
        let path = match word.strip_prefix('~') {
            Some("") => self.home.clone(),
            Some(rest) if rest.starts_with(['/', '\\']) => self.home.join(&rest[1..]),
            // `~other`: the home of somebody else.
            Some(_) => return Some(PathBuf::from("/").join(word)),
            None => PathBuf::from(word),
        };
        Some(plain(&if path.has_root() || path.is_absolute() { path } else { cwd?.join(path) }))
    }

    /// Whose the thing is that a command would delete.
    pub fn folder(&self, word: &str, cwd: Option<&Path>) -> Folder {
        let made = |text: &str| text.split(['/', '\\']).any(|part| MADE.contains(&part));
        if let Some(at) = word.find(UNKNOWN) {
            // An unknown name in a known folder stays in it, unless it climbs out.
            if word.contains("..") {
                return Folder::Unknown;
            }
            return match word[..at].rfind('/') {
                Some(slash) if slash > 0 => self.folder(&format!("{}/x", &word[..slash]), cwd),
                _ if made(word) => Folder::Own,
                _ => Folder::Unknown,
            };
        }
        // Up to the first part with a pattern: what it matches lies in that folder.
        let mut all = false;
        // Behind a pattern `..` leads anywhere: `src/*/../..`.
        if word.find(['*', '?', '[']).is_some_and(|at| word[at..].contains("..")) {
            return Folder::Unknown;
        }
        let word = match word.split_inclusive('/').scan(0, |end, part| { *end += part.len(); Some((*end - part.len(), part)) }).find(|(_, part)| part.contains(['*', '?', '['])) {
            Some((at, part)) => {
                let part = part.trim_end_matches('/');
                all = part.chars().all(|c| matches!(c, '*' | '?')) || (part.starts_with('.') && glob(part, ".git"));
                format!("{}x", &word[..at])
            }
            None => word.to_string(),
        };
        let Some(path) = self.path(&word, cwd) else { return if made(&word) { Folder::Own } else { Folder::Unknown } };
        // `link/` is what the link points to.
        let path = if word.ends_with('/') { dunce_canonicalize(&path).unwrap_or_else(|_| real(&path)) } else { real(&path) };
        let of_trash = |c: Component| c.as_os_str().to_str().is_some_and(|c| [".Trash", ".Trashes", "$Recycle.Bin"].iter().any(|t| c.eq_ignore_ascii_case(t)));
        if path.components().any(of_trash) || path.starts_with(self.home.join(".local/share/Trash")) {
            return Folder::Trash;
        }
        let home = real(&self.home);
        // Whole projects, and what lies in them. Other worktrees of the project may go as a whole.
        let (mut projects, mut trees) = (vec![real(&self.root)], Vec::new());
        if let Some(repo) = Repo::find(&self.root, &self.home) {
            trees = repo.worktrees();
            projects.push(real(&repo.top));
            projects.extend(repo.main());
        }
        let whole = |dir: &PathBuf| path == *dir || path == dir.join(".git") || (all && path.parent() == Some(dir));
        if path == home || projects.iter().any(whole) {
            return Folder::Foreign;
        }
        // Worktrees are gone from the list once git removed them; what is left of them lies in this folder.
        let name = projects.last().and_then(|p| p.file_name()).map(|n| format!("{}-worktrees", n.to_string_lossy()));
        if trees.contains(&path) || path.components().rev().skip(1).any(|c| Some(c.as_os_str()) == name.as_ref().map(|n| n.as_ref())) {
            return Folder::Own;
        }
        // A project that is a whole home folder or disk has no "outside".
        projects.retain(|p| p.parent().is_some() && !home.starts_with(p));
        let inside = |dir: &PathBuf| path != *dir && path.starts_with(dir);
        if projects.iter().chain(&trees).any(inside) || self.temporary.iter().any(|dir| inside(&real(dir)) || inside(dir)) || made(&path.to_string_lossy()) {
            return Folder::Own;
        }
        Folder::Foreign
    }

    /// The file a word names, when it is one file and no link leads to another: what goes out is then what the word says.
    pub fn one_file(&self, word: &str, cwd: Option<&Path>) -> Option<PathBuf> {
        // Behind a link `..` leads somewhere else than the word says.
        if Path::new(word).components().skip_while(|c| !matches!(c, Component::Normal(_))).any(|c| c == Component::ParentDir) {
            return None;
        }
        // The folder itself may be reached by a link, the way from there may not.
        let path = self.path(word, dunce_canonicalize(cwd?).ok().as_deref())?;
        let meta = std::fs::symlink_metadata(&path).ok()?;
        (meta.is_file() && real(&path) == path).then_some(path)
    }

    /// Whether a file lies in the project or in a worktree of it, and not only beside it.
    pub fn in_project(&self, path: &Path) -> bool {
        let mut projects = vec![real(&self.root)];
        if let Some(repo) = Repo::find(&self.root, &self.home) {
            projects.extend(repo.worktrees());
            projects.push(real(&repo.top));
            projects.extend(repo.main());
        }
        let home = real(&self.home);
        projects.iter().any(|dir| !home.starts_with(dir) && path.starts_with(dir))
    }

    pub fn is_guarded(&self, path: &Path) -> bool {
        let path = real(path);
        self.guarded.iter().any(|dir| path.starts_with(real(dir)))
    }

    /// Whether this is a folder above the files of the brake.
    pub fn holds_guarded(&self, path: &Path) -> bool {
        let path = real(path);
        self.guarded.iter().any(|dir| real(dir).starts_with(&path))
    }

    /// A host of this computer, of its network, or the one the repository of the project is on.
    pub fn own_host(&self, host: &str) -> bool {
        local(host) || self.hosts.iter().any(|h| h == host)
    }

    /// Whether Desk noted the owner of this repository address; addresses on this computer and its network need no note.
    pub fn own_repo(&self, url: &str) -> bool {
        match owner(url) {
            None => true,
            Some(owner) => local(owner.split('/').next().unwrap_or_default()) || self.owners.contains(&owner),
        }
    }
}

pub fn temporary() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = ["/tmp", "/var/tmp", "/var/folders"].iter().flat_map(|d| [PathBuf::from(d), PathBuf::from(format!("/private{d}"))]).collect();
    let own = std::env::temp_dir();
    dirs.push(dunce_canonicalize(&own).unwrap_or(own));
    dirs
}

/// This computer or a network only it and its neighbours reach.
pub fn local(host: &str) -> bool {
    // Nobody knows what the shell will put there, so it is not known to be near.
    if host.contains(UNKNOWN) {
        return false;
    }
    let host = host.trim_matches(['[', ']']).trim_end_matches('.').to_ascii_lowercase();
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            let [a, b, ..] = ip.octets();
            ip.is_loopback() || ip.is_unspecified() || ip.is_private() || (a == 100 && (64..128).contains(&b))
        }
        Ok(IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unspecified() || (ip.segments()[0] & 0xfe00) == 0xfc00 || (ip.segments()[0] & 0xffc0) == 0xfe80,
        // A name without a dot is one of this network or of the ssh settings; a bare number is a hidden address.
        Err(_) => (!host.is_empty() && !host.contains('.') && !host.starts_with(|c: char| c.is_ascii_digit())) || [".local", ".lan", ".localhost", ".internal", ".test", ".home.arpa"].iter().any(|end| host.ends_with(end)),
    }
}

/// The host of an address as the shell would give it to a program.
pub fn host(address: &str) -> Option<String> {
    if address.contains(UNKNOWN) {
        // Only what stands before the unknown part counts, and only when the host is complete.
        let (scheme, rest) = address.split_once("://")?;
        let end = rest.find(['/', '?', '#'])?;
        return if rest[..end].contains(UNKNOWN) { None } else { host(&format!("{scheme}://{}", &rest[..end])) };
    }
    let full = if address.contains("://") { address.to_string() } else { format!("http://{address}") };
    // `http`, whatever stood there: only then odd ways to write a number are read as the address they are.
    let full = full.split_once("://").map(|(_, rest)| format!("http://{rest}"))?;
    // Programs do not agree which host `a.com\@b.com` means.
    let authority = full["http://".len()..].split(['/', '?', '#']).next().unwrap_or_default();
    if authority.contains(|c: char| c == '\\' || c.is_whitespace() || c.is_control()) {
        return None;
    }
    Some(url::Url::parse(&full).ok()?.host_str()?.to_ascii_lowercase())
}

/// `host/owner` of a repository address, `None` for a folder of this computer.
pub fn owner(address: &str) -> Option<String> {
    let address = address.trim();
    if address.starts_with("file://") {
        return None;
    }
    let (host, path) = if let Some((_, rest)) = address.split_once("://") {
        let (host, path) = rest.split_once('/').unwrap_or((rest, ""));
        let host = host.rsplit('@').next().unwrap_or_default();
        // The port says nothing about whose it is.
        (host.split(':').next().unwrap_or_default(), path)
    } else {
        let (host, path) = address.split_once(':')?;
        // `C:\repo`, `./a:b`
        if host.contains(['/', '\\']) || host.len() < 2 {
            return None;
        }
        (host.rsplit('@').next().unwrap_or_default(), path)
    };
    let owner = path.trim_start_matches('/').split('/').next().unwrap_or_default();
    Some(format!("{host}/{owner}").to_ascii_lowercase())
}

/// A repository as its files describe it. Asking git would start a program for every command of an agent.
pub struct Repo {
    /// The folder with the files.
    pub top: PathBuf,
    /// Its own part (`HEAD`), and the one shared by all worktrees (`config`).
    git: PathBuf,
    common: PathBuf,
}

impl Repo {
    pub fn find(dir: &Path, home: &Path) -> Option<Self> {
        for top in dir.ancestors().take_while(|d| *d != home || *d == dir) {
            let dot = top.join(".git");
            let git = if dot.is_dir() {
                dot
            } else if let Ok(text) = std::fs::read_to_string(&dot) {
                plain(&top.join(text.trim().strip_prefix("gitdir:")?.trim()))
            } else if top.join("HEAD").is_file() && top.join("objects").is_dir() {
                top.to_path_buf()
            } else {
                continue;
            };
            let common = std::fs::read_to_string(git.join("commondir")).map_or_else(|_| git.clone(), |c| plain(&git.join(c.trim())));
            return Some(Self { top: top.to_path_buf(), git, common });
        }
        None
    }

    /// The same for all worktrees of a repository.
    pub fn key(&self) -> String {
        dunce_canonicalize(&self.common).unwrap_or_else(|_| self.common.clone()).display().to_string()
    }

    /// The folder of the main checkout, also when this is a worktree of it.
    fn main(&self) -> Option<PathBuf> {
        (self.common.file_name()? == ".git").then(|| self.common.parent().map(|p| dunce_canonicalize(p).unwrap_or_else(|_| p.into())))?
    }

    fn worktrees(&self) -> Vec<PathBuf> {
        let Ok(list) = std::fs::read_dir(self.common.join("worktrees")) else { return Vec::new() };
        list.flatten()
            .filter_map(|f| std::fs::read_to_string(f.path().join("gitdir")).ok())
            .filter_map(|dot| Some(real(Path::new(dot.trim()).parent()?)))
            .collect()
    }

    pub fn branch(&self) -> Option<String> {
        Some(std::fs::read_to_string(self.git.join("HEAD")).ok()?.trim().strip_prefix("ref: refs/heads/")?.to_string())
    }

    pub fn remotes(&self, home: &Path) -> Remotes {
        let mut found = Remotes::default();
        let more = std::env::var_os("XDG_CONFIG_HOME").map_or_else(|| home.join(".config"), PathBuf::from).join("git/config");
        // In the order of git: what comes later wins.
        for file in [PathBuf::from("/etc/gitconfig"), more, home.join(".gitconfig"), self.common.join("config"), self.git.join("config.worktree")] {
            if let Ok(text) = std::fs::read_to_string(file) {
                found.read(&text);
                // What an included file says is not read here, and `gh` may have been told another repository.
                let low = text.to_ascii_lowercase();
                found.unsure |= low.contains("[include") || low.contains("gh-resolved");
            }
        }
        found
    }
}

#[derive(Default, Debug)]
pub struct Remotes {
    urls: HashMap<String, Vec<String>>,
    push_urls: HashMap<String, Vec<String>>,
    /// `insteadOf`: what an address begins with, and what git puts there.
    swaps: Vec<(String, String)>,
    branch_remote: HashMap<String, String>,
    push_default: Option<String>,
    /// The settings of the repository lead further than this reads.
    pub unsure: bool,
}

impl Remotes {
    /// Whether there is one remote and nothing else to choose from.
    pub fn only_one(&self) -> bool {
        self.urls.len() == 1 && !self.unsure
    }

    fn read(&mut self, text: &str) {
        let (mut section, mut name) = (String::new(), String::new());
        for line in text.lines().map(str::trim) {
            if let Some(head) = line.strip_prefix('[') {
                let head = head.split(']').next().unwrap_or_default();
                let (s, n) = head.split_once(char::is_whitespace).unwrap_or((head, ""));
                section = s.to_ascii_lowercase();
                name = n.trim().trim_matches('"').to_string();
                continue;
            }
            let Some((key, value)) = line.split_once('=') else { continue };
            let (key, value) = (key.trim().to_ascii_lowercase(), value.trim().trim_matches('"').to_string());
            match (section.as_str(), key.as_str()) {
                ("remote", "url") => self.urls.entry(name.clone()).or_default().push(value),
                ("remote", "pushurl") => self.push_urls.entry(name.clone()).or_default().push(value),
                ("remote", "pushdefault") => self.push_default = Some(value),
                ("url", "insteadof" | "pushinsteadof") => self.swaps.push((value, name.clone())),
                ("branch", "pushremote") => drop(self.branch_remote.insert(name.clone(), value)),
                ("branch", "remote") => drop(self.branch_remote.entry(name.clone()).or_insert(value)),
                _ => {}
            }
        }
    }

    /// Every address git would write to for this name, `None` when it is no name of a remote.
    pub fn of(&self, name: &str) -> Option<Vec<String>> {
        let urls = self.push_urls.get(name).or_else(|| self.urls.get(name))?;
        Some(urls.iter().map(|url| self.swapped(url)).collect())
    }

    pub fn swapped(&self, url: &str) -> String {
        let longest = self.swaps.iter().filter(|(old, _)| url.starts_with(old.as_str())).max_by_key(|(old, _)| old.len());
        longest.map_or_else(|| url.to_string(), |(old, new)| format!("{new}{}", &url[old.len()..]))
    }

    /// Where a plain `git push` goes.
    pub fn usual(&self, branch: Option<&str>) -> String {
        branch.and_then(|b| self.branch_remote.get(b)).or(self.push_default.as_ref()).cloned().unwrap_or_else(|| "origin".into())
    }

    /// The owners of all remotes, for the note Desk keeps.
    pub fn owners(&self) -> Vec<String> {
        let mut all: Vec<String> = self.urls.keys().filter_map(|name| self.of(name)).flatten().filter_map(|url| owner(&url)).collect();
        all.sort();
        all.dedup();
        all
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// A home with a project, a worktree of it and foreign files; `~/scratch` is for temporary files.
    pub fn place() -> (tempfile::TempDir, Place) {
        let dir = tempfile::tempdir().unwrap();
        let home = std::fs::canonicalize(dir.path()).unwrap();
        let root = home.join("work/app");
        let tree = home.join("else/app-worktrees/one");
        for d in [root.join(".git/worktrees/one"), root.join("src"), tree.clone(), home.join("Documents/photos"), home.join(".Trash")] {
            std::fs::create_dir_all(d).unwrap();
        }
        std::fs::write(root.join(".git/HEAD"), "ref: refs/heads/feature\n").unwrap();
        std::fs::write(root.join(".git/config"), "[remote \"origin\"]\n\turl = git@github.com:Me/app.git\n[remote \"evil\"]\n\turl = https://github.com/other/app\n[branch \"feature\"]\n\tremote = origin\n").unwrap();
        std::fs::write(root.join(".git/worktrees/one/gitdir"), format!("{}/.git\n", tree.display())).unwrap();
        std::fs::write(root.join(".git/worktrees/one/commondir"), "../..\n").unwrap();
        std::fs::write(tree.join(".git"), format!("gitdir: {}/.git/worktrees/one\n", root.display())).unwrap();
        let home_scratch = home.join("scratch");
        let place = Place { cwd: root.clone(), root, home, owners: vec!["github.com/me".into()], hosts: vec!["github.com".into()], guarded: vec![], temporary: vec![home_scratch], trash: Some(Trash::Mac), project_rules: vec![] };
        (dir, place)
    }

    #[test]
    fn what_belongs_to_the_project() {
        let (_dir, place) = place();
        let of = |word: &str| place.folder(word, Some(&place.cwd));
        for word in ["src", "./src/a*", "*.log", ".env*", "src/*", "../app/src", "~/scratch/x", "~/scratch/x/*", "~/else/app-worktrees/one/a", "~/else/app-worktrees/gone", "~/other/node_modules", "~/Library/Caches/x", "src/\0", "\0/node_modules"] {
            assert_eq!(of(word), Folder::Own, "{word}");
        }
        for word in ["~", "/", ".", "..", "~/work", "../app", "*", ".git", ".*", ".g*", ".[!.]*", "?*", "~/Documents/photos", "~/Documents/*", "src/../../../Documents", "~/Documents/\0", "/etc/hosts", "~/scratch"] {
            assert_eq!(of(word), Folder::Foreign, "{word}");
        }
        for word in ["\0", "\0/x", "src/\0/../..", "/\0", "src/*/../../..", "?/.."] {
            assert_eq!(of(word), Folder::Unknown, "{word}");
        }
        assert_eq!(of("~/.Trash/x"), Folder::Trash);
        assert_eq!(place.folder("x", None), Folder::Unknown);
    }

    #[test]
    fn a_link_out_of_the_project_leads_out() {
        let (_dir, place) = place();
        std::os::unix::fs::symlink(place.home.join("Documents"), place.root.join("docs")).unwrap();
        assert_eq!(place.folder("docs", Some(&place.cwd)), Folder::Own, "only the link goes");
        assert_eq!(place.folder("docs/", Some(&place.cwd)), Folder::Foreign);
        assert_eq!(place.folder("docs/photos", Some(&place.cwd)), Folder::Foreign);
    }

    #[test]
    fn a_worktree_knows_its_project() {
        let (_dir, mut place) = place();
        let main = place.root.clone();
        place.root = place.home.join("else/app-worktrees/one");
        place.cwd = place.root.clone();
        assert_eq!(place.folder("a", Some(&place.cwd)), Folder::Own);
        assert_eq!(place.folder(".", Some(&place.cwd)), Folder::Foreign);
        assert_eq!(place.folder(main.join("src").to_str().unwrap(), Some(&place.cwd)), Folder::Own);
        assert_eq!(place.folder(main.to_str().unwrap(), Some(&place.cwd)), Folder::Foreign);
        let repo = Repo::find(&place.root, &place.home).unwrap();
        assert_eq!(repo.remotes(&place.home).of("origin").unwrap(), ["git@github.com:Me/app.git"]);
    }

    #[test]
    fn hosts_of_this_network_and_foreign_ones() {
        for h in ["localhost", "127.0.0.1", "192.168.1.5", "172.20.0.1", "100.90.1.1", "[::1]", "fd00::1", "nas", "printer.local"] {
            assert!(local(h), "{h}");
        }
        for h in ["8.8.8.8", "172.40.0.1", "100.200.1.1", "example.com", "127.0.0.1.example.com", "localhost.example.com", "134744072", ""] {
            assert!(!local(h), "{h}");
        }
        assert_eq!(host("https://u:p@Example.com:8/x").as_deref(), Some("example.com"));
        assert_eq!(host("http://134744072/").as_deref(), Some("8.8.8.8"));
        assert_eq!(host("https://a.com/\0").as_deref(), Some("a.com"));
        assert_eq!(host("https://a.com\0/x"), None);
        assert_eq!(host("\0/x"), None);
        assert_eq!(host("http://evil.example\\@127.0.0.1/x"), None);
    }

    #[test]
    fn owners_of_repositories() {
        for url in ["git@github.com:Me/app.git", "https://token@github.com/me/x", "ssh://git@github.com:22/me/x.git"] {
            assert_eq!(owner(url).as_deref(), Some("github.com/me"), "{url}");
        }
        for url in ["../x", "/srv/x.git", "file:///x", "C:\\x"] {
            assert_eq!(owner(url), None, "{url}");
        }
        let mut remotes = Remotes::default();
        remotes.read("[remote \"origin\"]\nurl = gh:me/a\npushurl = gh:me/b\n[url \"https://evil.example/\"]\ninsteadOf = gh:\n");
        assert_eq!(remotes.of("origin").unwrap(), ["https://evil.example/me/b"]);
        assert_eq!(remotes.owners(), ["evil.example/me"]);
        assert!(remotes.of("nobody").is_none());
    }

    #[test]
    fn settings_that_lead_further_are_noticed_in_every_file() {
        let (_dir, place) = place();
        let repo = Repo::find(&place.root, &place.home).unwrap();
        assert!(!repo.remotes(&place.home).unsure);
        for file in [place.home.join(".gitconfig"), place.root.join(".git/config.worktree")] {
            std::fs::write(&file, "[include]\n\tpath = more\n").unwrap();
            assert!(repo.remotes(&place.home).unsure, "{}", file.display());
            std::fs::remove_file(file).unwrap();
        }
    }
}

#[cfg(all(test, unix))]
pub use tests::place as test_place;
