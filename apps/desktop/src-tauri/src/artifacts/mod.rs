//! Artifacts: pages, documents and pictures that agents save in Desk, above all
//! mockups. Every save is a new version; what the owner thinks of a mockup is
//! written only by the owner's click. Nothing leaves this computer.
pub mod folder;
#[cfg(target_os = "macos")]
mod hints;
pub mod host;
pub mod page;
pub mod store;
pub mod tools;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Mockup,
    Document,
    Other,
}

impl Kind {
    pub const NAMES: [&str; 3] = ["mockup", "document", "other"];

    /// Also the words an agent may take over from the owner.
    pub fn parse(name: &str) -> Option<Self> {
        match name.trim().to_lowercase().as_str() {
            "mockup" | "makieta" => Some(Self::Mockup),
            "document" | "dokument" => Some(Self::Document),
            "other" | "inne" => Some(Self::Other),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    Html,
    Markdown,
    Svg,
    Png,
    Jpeg,
    Gif,
    Webp,
}

impl Format {
    pub fn of_extension(extension: &str) -> Option<Self> {
        match extension.to_ascii_lowercase().as_str() {
            "html" | "htm" => Some(Self::Html),
            "md" | "markdown" => Some(Self::Markdown),
            "svg" => Some(Self::Svg),
            "png" => Some(Self::Png),
            "jpg" | "jpeg" => Some(Self::Jpeg),
            "gif" => Some(Self::Gif),
            "webp" => Some(Self::Webp),
            _ => None,
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Html => "html",
            Self::Markdown => "md",
            Self::Svg => "svg",
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Gif => "gif",
            Self::Webp => "webp",
        }
    }

    pub fn is_text(self) -> bool {
        matches!(self, Self::Html | Self::Markdown | Self::Svg)
    }

    pub fn mime(self) -> &'static str {
        match self {
            Self::Html => "text/html",
            Self::Markdown => "text/markdown",
            Self::Svg => "image/svg+xml",
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
        }
    }
}

/// What the owner decided about one version. No decision: it waits for one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Accepted,
    Changes,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub verdict: Verdict,
    pub note: String,
    pub at_ms: i64,
}

/// Who saved a version, and how it got here.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Author {
    /// Id of the agent; empty when a file appeared and nobody knows whose it is.
    pub agent: String,
    /// The conversation or the terminal; empty like above.
    pub session: String,
    /// The tile of Sesje, when the session has one.
    pub tile: Option<String>,
    pub via: Via,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Via {
    #[default]
    Tool,
    File,
    /// The owner, who went back to an older version in Desk.
    Owner,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub n: u32,
    pub at_ms: i64,
    pub author: Author,
    pub size: u64,
    pub sha: String,
    /// What the author says has changed.
    pub note: String,
    /// The older version it repeats.
    pub restored_from: Option<u32>,
    /// Something that looked like a password or a key was covered.
    pub masked: bool,
    pub decision: Option<Decision>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    pub format: Format,
    /// The main folder of the project, also when a worktree saved it. Empty: a loose conversation.
    pub project: String,
    pub created_ms: i64,
    /// From the oldest; never empty.
    pub versions: Vec<Version>,
}

impl Artifact {
    pub fn latest(&self) -> &Version {
        self.versions.last().expect("an artifact has a version")
    }

    pub fn version(&self, n: u32) -> Option<&Version> {
        self.versions.iter().find(|v| v.n == n)
    }

    /// `review`, `accepted` or `changes`; only a mockup has a state.
    pub fn state(&self) -> Option<&'static str> {
        (self.kind == Kind::Mockup).then(|| match self.latest().decision.as_ref().map(|d| d.verdict) {
            None => "review",
            Some(Verdict::Accepted) => "accepted",
            Some(Verdict::Changes) => "changes",
        })
    }
}
