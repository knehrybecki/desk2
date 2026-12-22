//! What an agent changed in files, in one form for the chat. Claude tells it with the answer of its tool, Codex with a
//! diff or a whole text, ACP agents with the text before and after. For the others it is what they asked their tool for.

use serde::Serialize;
use serde_json::Value;

/// Lines of one step that the page gets. The counts of added and removed lines are those of the whole change.
const LINES: usize = 1200;
const WIDTH: usize = 500;
/// Unchanged lines shown around a change that Desk finds by itself.
const AROUND: usize = 3;
/// More pairs of lines than this take too long to compare: the old part counts as replaced by the new one.
const PAIRS: usize = 4_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Add,
    Update,
    Delete,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FileChange {
    pub path: String,
    pub kind: ChangeKind,
    /// Where the file is now, when it was moved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moved: Option<String>,
    pub added: usize,
    pub removed: usize,
    pub hunks: Vec<Hunk>,
    /// Some lines were left out.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cut: bool,
}

/// `old` and `new`: the number of the first line before and after the change, 0 when nobody tells it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Hunk {
    pub old: usize,
    pub new: usize,
    /// Each begins with a space, `+` or `-`.
    pub lines: Vec<String>,
}

fn text<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| value[*key].as_str())
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn number(value: &Value) -> usize {
    value.as_u64().and_then(|n| n.try_into().ok()).unwrap_or_default()
}

fn split(line: &str) -> (char, &str) {
    match line.chars().next() {
        Some(sign @ ('+' | '-' | ' ')) => (sign, &line[1..]),
        // Some tools drop the space of an empty line.
        _ => (' ', line),
    }
}

impl FileChange {
    fn new(path: &str, kind: ChangeKind) -> Self {
        Self { path: path.into(), kind, moved: None, added: 0, removed: 0, hunks: Vec::new(), cut: false }
    }

    fn push<'a>(&mut self, old: usize, new: usize, lines: impl IntoIterator<Item = (char, &'a str)>) {
        let room = LINES.saturating_sub(self.hunks.iter().map(|hunk| hunk.lines.len()).sum());
        let mut kept = Vec::new();
        for (sign, line) in lines {
            match sign {
                '+' => self.added += 1,
                '-' => self.removed += 1,
                _ => {}
            }
            if kept.len() < room {
                kept.push(format!("{sign}{}", super::short::clip(line.trim_end_matches('\r'), WIDTH)));
            } else {
                self.cut = true;
            }
        }
        if !kept.is_empty() {
            self.hunks.push(Hunk { old, new, lines: kept });
        }
    }

    /// A file that is new, or that is no more.
    fn whole(mut self, content: &str) -> Self {
        let (sign, old, new) = if self.kind == ChangeKind::Delete { ('-', 1, 0) } else { ('+', 0, 1) };
        self.push(old, new, content.lines().map(|line| (sign, line)));
        self
    }

    /// The parts of a unified diff. Each header tells how many lines follow it: "--- a" can also be a removed line.
    fn unified(mut self, diff: &str) -> Self {
        let mut rest = diff.lines().peekable();
        while let Some(line) = rest.next() {
            let Some((old, new)) = line.strip_prefix("@@ ").and_then(ranges) else { continue };
            let (mut before, mut after) = (old.1, new.1);
            let mut lines = Vec::new();
            while before + after > 0 {
                let Some(line) = rest.next_if(|line| !line.starts_with("@@ ")) else { break };
                if line.starts_with('\\') {
                    continue;
                }
                let (sign, line) = split(line);
                before = before.saturating_sub(usize::from(sign != '+'));
                after = after.saturating_sub(usize::from(sign != '-'));
                lines.push((sign, line));
            }
            self.push(old.0, new.0, lines);
        }
        self
    }

    /// Finds the difference itself. `first`: the number of the first line of both texts, 0 when nobody tells it.
    fn compare(mut self, old: &str, new: &str, first: usize) -> Self {
        let lines = difference(&old.lines().collect::<Vec<_>>(), &new.lines().collect::<Vec<_>>());
        let mut changed = lines.iter().enumerate().filter(|(_, (sign, _))| *sign != ' ').map(|(at, _)| at).peekable();
        let (mut shown, mut before, mut after) = (0, first, first);
        let mut pass = |part: &[(char, &str)]| {
            let at = (before, after);
            if first > 0 {
                before += part.iter().filter(|(sign, _)| *sign != '+').count();
                after += part.iter().filter(|(sign, _)| *sign != '-').count();
            }
            at
        };
        while let Some(at) = changed.next() {
            let start = at.saturating_sub(AROUND).max(shown);
            let mut end = at + 1;
            while let Some(next) = changed.next_if(|next| *next <= end + 2 * AROUND) {
                end = next + 1;
            }
            let end = (end + AROUND).min(lines.len());
            pass(&lines[shown..start]);
            let (old, new) = pass(&lines[start..end]);
            self.push(old, new, lines[start..end].iter().copied());
            shown = end;
        }
        self
    }
}

/// "-12,7 +12,9 @@ …": the first line and the number of lines, before and after.
fn ranges(head: &str) -> Option<((usize, usize), (usize, usize))> {
    let mut parts = head.split_whitespace();
    let mut range = |sign: char| {
        let part = parts.next()?.strip_prefix(sign)?;
        // One line has no count: "-3 +3".
        let (start, count) = part.split_once(',').unwrap_or((part, "1"));
        Some((start.parse().ok()?, count.parse().ok()?))
    };
    range('-').zip(range('+'))
}

/// Lines of both texts in order: ' ' in both, '-' only in the old one, '+' only in the new one.
fn difference<'a>(old: &[&'a str], new: &[&'a str]) -> Vec<(char, &'a str)> {
    let head = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    let (a, b) = (&old[head..old.len() - tail], &new[head..new.len() - tail]);
    let mut out: Vec<(char, &str)> = old[..head].iter().map(|line| (' ', *line)).collect();
    if a.len().saturating_mul(b.len()) > PAIRS {
        out.extend(a.iter().map(|line| ('-', *line)));
        out.extend(b.iter().map(|line| ('+', *line)));
    } else {
        // common[i][j]: how many lines the rest of both texts have in common, in the same order.
        let width = b.len() + 1;
        let mut common = vec![0u32; (a.len() + 1) * width];
        for i in (0..a.len()).rev() {
            for j in (0..b.len()).rev() {
                common[i * width + j] = if a[i] == b[j] {
                    common[(i + 1) * width + j + 1] + 1
                } else {
                    common[(i + 1) * width + j].max(common[i * width + j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < a.len() || j < b.len() {
            if i < a.len() && j < b.len() && a[i] == b[j] {
                out.push((' ', a[i]));
                i += 1;
                j += 1;
            } else if i < a.len() && (j == b.len() || common[(i + 1) * width + j] >= common[i * width + j + 1]) {
                out.push(('-', a[i]));
                i += 1;
            } else {
                out.push(('+', b[j]));
                j += 1;
            }
        }
    }
    out.extend(old[old.len() - tail..].iter().map(|line| (' ', *line)));
    out
}

/// Claude's own description of what its tool did: `tool_use_result` in its output, `toolUseResult` in a transcript.
pub(crate) fn claude(result: &Value) -> Vec<FileChange> {
    if result["notebook_path"].is_string() {
        return asked("NotebookEdit", result, "");
    }
    let (Some(path), Some(patch)) = (text(result, &["filePath"]), result["structuredPatch"].as_array()) else { return Vec::new() };
    if result["type"] == "create" && patch.is_empty() {
        return vec![FileChange::new(path, ChangeKind::Add).whole(text(result, &["content"]).unwrap_or_default())];
    }
    let mut change = FileChange::new(path, ChangeKind::Update);
    for hunk in patch {
        let lines = list(&hunk["lines"]).iter().filter_map(Value::as_str).filter(|line| !line.starts_with('\\')).map(split);
        change.push(number(&hunk["oldStart"]), number(&hunk["newStart"]), lines);
    }
    match (text(result, &["oldString"]), text(result, &["newString"])) {
        (Some(old), Some(new)) if patch.is_empty() => vec![change.compare(old, new, 0)],
        _ => vec![change],
    }
}

/// What a tool was asked to change, for programs whose answer does not tell it: a sub-agent of Claude, Gemini,
/// Antigravity. `answer` is the text of the answer: some say there where the change is, and that a file is new.
pub(crate) fn asked(name: &str, input: &Value, answer: &str) -> Vec<FileChange> {
    let name = name.to_ascii_lowercase();
    if name == "apply_patch" {
        return patch(input.as_str().or_else(|| text(input, &["patch", "input"])).unwrap_or_default());
    }
    if !matches!(name.as_str(), "edit" | "multiedit" | "edit_file" | "replace" | "write" | "write_file" | "notebookedit") {
        return Vec::new();
    }
    let Some(path) = text(input, &["file_path", "filePath", "notebook_path", "path", "Path", "file"]) else { return Vec::new() };
    let change = FileChange::new(path, ChangeKind::Update);
    let pair = |edit: &'_ Value| {
        let (old, new) = (text(edit, &["old_string", "oldString", "Target"])?, text(edit, &["new_string", "newString", "Replacement"])?);
        Some((old.to_owned(), new.to_owned()))
    };
    if let Some((old, new)) = pair(input) {
        // Antigravity: "Made 1 replacement in src/a.ts starting at line 12 (+2/-1 lines)."
        let first = answer.split_once("starting at line ").map(|(_, rest)| rest.chars().take_while(char::is_ascii_digit).collect::<String>());
        return vec![change.compare(&old, &new, first.and_then(|n| n.parse().ok()).unwrap_or_default())];
    }
    let edits: Vec<_> = [&input["edits"], &input["Edits"]].into_iter().flat_map(list).filter_map(pair).collect();
    if !edits.is_empty() {
        return fit(vec![edits.iter().fold(change, |change, (old, new)| change.compare(old, new, 0))]);
    }
    let mut change = change;
    if let Some(source) = text(input, &["new_source"]).filter(|_| input["edit_mode"] != "delete") {
        change.push(0, 0, source.lines().map(|line| ('+', line)));
    } else if let Some(content) = text(input, &["content", "Content"]) {
        if answer.lines().take(4).any(|line| line.to_ascii_lowercase().contains("created")) {
            return vec![FileChange::new(path, ChangeKind::Add).whole(content)];
        }
        change.push(0, 0, content.lines().map(|line| ('+', line)));
    } else if name != "notebookedit" {
        return Vec::new();
    }
    vec![change]
}

/// The text for Codex's `apply_patch`, or a diff of git. A patch says what is around a change, not where it is.
pub(crate) fn patch(text: &str) -> Vec<FileChange> {
    let mut files: Vec<FileChange> = Vec::new();
    if text.starts_with("diff --git ") {
        for part in text.split("\ndiff --git ") {
            let name = |mark: &str| part.lines().find_map(|line| line.strip_prefix(mark)?.split_once('/').map(|(_, path)| path));
            let kind = match (name("--- "), name("+++ ")) {
                (_, Some("dev/null")) => ChangeKind::Delete,
                (Some("dev/null"), _) => ChangeKind::Add,
                _ => ChangeKind::Update,
            };
            let path = if kind == ChangeKind::Delete { name("--- ") } else { name("+++ ") };
            files.extend(path.map(|path| FileChange::new(path, kind).unified(part)));
        }
        return fit(files);
    }
    let mut lines = Vec::new();
    // A last header closes the part before it.
    for line in text.lines().chain(["*** End Patch"]) {
        if (line.starts_with("*** ") || line.starts_with("@@")) && let Some(file) = files.last_mut() {
            file.push(0, 0, std::mem::take(&mut lines));
        }
        let header = ["Add", "Update", "Delete"].iter().find_map(|word| line.strip_prefix("*** ")?.strip_prefix(word)?.strip_prefix(" File: "));
        if let Some(path) = header {
            let kind = match line.as_bytes()[4] {
                b'A' => ChangeKind::Add,
                b'D' => ChangeKind::Delete,
                _ => ChangeKind::Update,
            };
            files.push(FileChange::new(path.trim_end(), kind));
        } else if let (Some(path), Some(file)) = (line.strip_prefix("*** Move to: "), files.last_mut()) {
            file.moved = Some(path.trim_end().into());
        } else if !line.starts_with("@@") && !line.starts_with("*** ") && !files.is_empty() {
            lines.push(split(line));
        }
    }
    fit(files)
}

/// Codex tells a list with `path`, `kind` and `diff` (app server, exec), or a map of paths (its transcripts). For a new
/// or a deleted file the "diff" is the whole text.
pub(crate) fn codex(changes: &Value) -> Vec<FileChange> {
    let one = |path: &str, change: &Value| {
        let kind = match change["kind"]["type"].as_str().or_else(|| text(change, &["kind", "type"])) {
            Some("add") => ChangeKind::Add,
            Some("delete") => ChangeKind::Delete,
            _ => ChangeKind::Update,
        };
        let mut file = FileChange::new(path, kind);
        file.moved = text(&change["kind"], &["move_path"]).or_else(|| text(change, &["move_path"])).map(str::to_owned);
        let body = text(change, &["diff", "unified_diff", "content"]).unwrap_or_default();
        if kind == ChangeKind::Update { file.unified(body) } else { file.whole(body) }
    };
    fit(match changes {
        Value::Array(list) => list.iter().filter_map(|change| Some(one(change["path"].as_str()?, change))).collect(),
        Value::Object(map) => map.iter().map(|(path, change)| one(path, change)).collect(),
        _ => Vec::new(),
    })
}

/// Which files, for the input of a step: what changes in them goes with it separately.
pub(crate) fn names(files: &[FileChange]) -> Value {
    files.iter().map(|file| serde_json::json!({"path": file.path, "kind": file.kind})).collect()
}

/// The "diff" parts of an ACP tool call. Some agents give whole files there and some only the replaced piece, which
/// is then also in the tool's input.
pub(crate) fn acp(content: &Value, input: &Value) -> Vec<FileChange> {
    fit(list(content).iter().filter(|part| part["type"] == "diff").filter_map(|part| {
        let (path, new) = (part["path"].as_str()?, part["newText"].as_str()?);
        let old = part["oldText"].as_str().unwrap_or_default();
        if old.is_empty() {
            return Some(FileChange::new(path, ChangeKind::Add).whole(new));
        }
        let piece = input.as_object().is_some_and(|fields| fields.values().any(|value| value == old));
        Some(FileChange::new(path, ChangeKind::Update).compare(old, new, usize::from(!piece)))
    }).collect())
}

/// The limit of lines is for all the files of one step together.
fn fit(mut files: Vec<FileChange>) -> Vec<FileChange> {
    let mut room = LINES;
    for file in &mut files {
        for hunk in &mut file.hunks {
            file.cut |= hunk.lines.len() > room;
            hunk.lines.truncate(room);
            room -= hunk.lines.len();
        }
        file.hunks.retain(|hunk| !hunk.lines.is_empty());
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn hunk(old: usize, new: usize, lines: &[&str]) -> Hunk {
        Hunk { old, new, lines: lines.iter().map(|line| line.to_string()).collect() }
    }

    /// Answers of Edit and Write as Claude 2.1.354 sends them.
    #[test]
    fn claude_tells_the_change_with_the_answer_of_its_tool() {
        let edit = claude(&json!({"filePath":"/app/queue.txt","oldString":"three","newString":"three and a half","originalFile":"one\ntwo\nthree\nfour\n",
            "structuredPatch":[{"oldStart":1,"oldLines":4,"newStart":1,"newLines":4,"lines":[" one"," two","-three","+three and a half"," four","\\ No newline at end of file"]}],
            "userModified":false,"replaceAll":false}));
        assert_eq!(edit.len(), 1);
        assert_eq!((edit[0].kind, edit[0].added, edit[0].removed, edit[0].cut), (ChangeKind::Update, 1, 1, false));
        assert_eq!(edit[0].hunks, [hunk(1, 1, &[" one", " two", "-three", "+three and a half", " four"])]);

        let new = claude(&json!({"type":"create","filePath":"/app/queue.txt","content":"one\ntwo\n","structuredPatch":[],"originalFile":null}));
        assert_eq!((new[0].kind, new[0].added, new[0].removed), (ChangeKind::Add, 2, 0));
        assert_eq!(new[0].hunks, [hunk(0, 1, &["+one", "+two"])]);

        let same = claude(&json!({"type":"update","filePath":"/app/queue.txt","content":"one\n","structuredPatch":[],"originalFile":"one\n"}));
        assert_eq!((same[0].kind, same[0].added, same[0].hunks.len()), (ChangeKind::Update, 0, 0));

        let cell = claude(&json!({"notebook_path":"/app/a.ipynb","new_source":"a = 1\nb = 2","cell_type":"code","edit_mode":"replace"}));
        assert_eq!((cell[0].path.as_str(), cell[0].added), ("/app/a.ipynb", 2));

        for other in [json!("Error: File has not been read yet."), json!({"type":"text","file":{"filePath":"/app/a.txt"}}), json!({"stdout":"ok","stderr":""}), Value::Null] {
            assert!(claude(&other).is_empty(), "{other}");
        }
    }

    #[test]
    fn a_program_that_tells_nothing_is_taken_at_what_it_asked_for() {
        let edit = json!({"file_path":"a.ts","old_string":"let a = 1;\nlet b = 2;","new_string":"let a = 1;\nlet b = 3;\nlet c = 4;"});
        let found = asked("Edit", &edit, "The file a.ts has been updated successfully.");
        assert_eq!((found[0].added, found[0].removed), (2, 1));
        assert_eq!(found[0].hunks, [hunk(0, 0, &[" let a = 1;", "-let b = 2;", "+let b = 3;", "+let c = 4;"])], "no numbers: nobody knows where it is");
        let several = asked("MultiEdit", &json!({"file_path":"a.ts","edits":[{"old_string":"x","new_string":"y"},{"old_string":"1","new_string":"2"}]}), "");
        assert_eq!((several.len(), several[0].hunks.len(), several[0].added), (1, 2, 2));

        // Antigravity.
        let edit = json!({"Path":"/app/a.ts","Target":"a\nb\nc\nd\ne\nf","Replacement":"a\nb\nc\nd\nE\nf"});
        let found = asked("edit_file", &edit, "Made 1 replacement in /app/a.ts starting at line 40 (+1/-1 lines).");
        assert_eq!(found[0].hunks, [hunk(41, 41, &[" b", " c", " d", "-e", "+E", " f"])]);
        let several = asked("edit_file", &json!({"Path":"/app/a.ts","Edits":[{"Target":"x","Replacement":""}]}), "Applied 1 edits (1 replacements) in /app/a.ts (+0/-1 lines).");
        assert_eq!((several[0].added, several[0].removed), (0, 1));

        let write = json!({"file_path":"b.ts","content":"one\ntwo"});
        assert_eq!(asked("Write", &write, "File created successfully at: b.ts")[0].kind, ChangeKind::Add);
        let over = asked("Write", &write, "The file b.ts has been updated successfully.");
        assert_eq!((over[0].kind, over[0].added, over[0].hunks[0].new), (ChangeKind::Update, 2, 0));

        assert!(asked("Read", &json!({"file_path":"a.ts"}), "").is_empty());
        assert!(asked("Edit", &json!({"file_path":"a.ts"}), "").is_empty());
        assert!(asked("mcp__notes__write", &write, "").is_empty(), "not a file of the project");
    }

    #[test]
    fn a_patch_names_its_files_and_says_nothing_about_lines() {
        let text = "*** Begin Patch\n*** Update File: src/a.rs\n*** Move to: src/b.rs\n@@ fn main() {\n a\n-b\n+c\n@@\n-d\n*** Add File: new.txt\n+one\n+two\n*** Delete File: old.txt\n*** End of File\n*** End Patch";
        for input in [json!(text), json!({"patch": text}), json!({"input": text})] {
            let files = asked("apply_patch", &input, "");
            assert_eq!(files[0].hunks, [hunk(0, 0, &[" a", "-b", "+c"]), hunk(0, 0, &["-d"])]);
            assert_eq!((files[0].moved.as_deref(), files[0].added, files[0].removed), (Some("src/b.rs"), 1, 2));
            assert_eq!((files[1].path.as_str(), files[1].kind, files[1].added), ("new.txt", ChangeKind::Add, 2));
            assert_eq!((files[2].path.as_str(), files[2].kind, files.len()), ("old.txt", ChangeKind::Delete, 3));
        }
        let git = "diff --git a/src/a.rs b/src/a.rs\nindex 1..2 100644\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -3 +3 @@\n-a\n+b\ndiff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1 @@\n+x\ndiff --git a/o.txt b/o.txt\n--- a/o.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-y\n";
        let files = patch(git);
        assert_eq!(files.iter().map(|file| (file.path.as_str(), file.kind)).collect::<Vec<_>>(),
            [("src/a.rs", ChangeKind::Update), ("n.txt", ChangeKind::Add), ("o.txt", ChangeKind::Delete)]);
        assert_eq!(files[0].hunks, [hunk(3, 3, &["-a", "+b"])]);
        assert!(patch("const answer = 1;").is_empty());
    }

    /// The app server sends a list, a transcript keeps a map.
    #[test]
    fn codex_tells_a_diff_for_a_changed_file_and_the_whole_text_for_a_new_one() {
        let diff = "@@ -10,3 +10,4 @@ fn main() {\n a\n--- old\n+-- new\n+more\n b\n\n\nMoved to: src/b.rs";
        let listed = codex(&json!([
            {"path":"src/a.rs","kind":{"type":"update","move_path":"src/b.rs"},"diff":diff},
            {"path":"new.txt","kind":{"type":"add"},"diff":"one\ntwo\n"},
            {"path":"old.txt","kind":{"type":"delete"},"diff":"gone\n"},
            {"path":"known-by-name-only.txt","kind":"update"}
        ]));
        assert_eq!(listed[0].hunks, [hunk(10, 10, &[" a", "--- old", "+-- new", "+more", " b"])]);
        assert_eq!((listed[0].added, listed[0].removed, listed[0].moved.as_deref()), (2, 1, Some("src/b.rs")));
        assert_eq!((listed[1].kind, listed[1].added), (ChangeKind::Add, 2));
        assert_eq!((listed[2].kind, listed[2].removed, listed[2].hunks[0].old), (ChangeKind::Delete, 1, 1));
        assert_eq!((listed[3].added, listed[3].hunks.len()), (0, 0));

        let kept = codex(&json!({
            "src/a.rs":{"type":"update","unified_diff":"@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n@@ -7,2 +7,1 @@\n c\n-d\n","move_path":null},
            "src/c.rs":{"type":"add","content":"x\n"}
        }));
        assert_eq!(kept[0].hunks, [hunk(1, 1, &["-a", "+b"]), hunk(7, 7, &[" c", "-d"])]);
        assert_eq!((kept[0].moved.clone(), kept[1].kind, kept[1].added), (None, ChangeKind::Add, 1));
    }

    #[test]
    fn acp_agents_give_the_text_before_and_after() {
        let old: String = (1..=40).map(|n| format!("line {n}\n")).collect();
        let new = old.replace("line 5\n", "line five\n").replace("line 30\n", "").replace("line 33\n", "line 33\nextra\n");
        let content = json!([{"type":"content","content":{"type":"text","text":"done"}},{"type":"diff","path":"/app/a.txt","oldText":old,"newText":new}]);
        let files = acp(&content, &json!({"file_path":"/app/a.txt"}));
        assert_eq!((files.len(), files[0].added, files[0].removed), (1, 2, 2));
        assert_eq!(files[0].hunks[0], hunk(2, 2, &[" line 2", " line 3", " line 4", "-line 5", "+line five", " line 6", " line 7", " line 8"]));
        assert_eq!((files[0].hunks.len(), files[0].hunks[1].old, files[0].hunks[1].new), (2, 27, 27), "changes close to each other are one part");
        assert_eq!(files[0].hunks[1].lines.last().unwrap(), " line 36");

        let piece = acp(&json!([{"type":"diff","path":"a.txt","oldText":"x","newText":"y"}]), &json!({"oldString":"x","newString":"y"}));
        assert_eq!(piece[0].hunks, [hunk(0, 0, &["-x", "+y"])]);
        let new = acp(&json!([{"type":"diff","path":"a.txt","oldText":null,"newText":"y\n"}]), &Value::Null);
        assert_eq!((new[0].kind, new[0].hunks[0].new), (ChangeKind::Add, 1));
        assert!(acp(&json!([{"type":"terminal","terminalId":"t"}]), &Value::Null).is_empty());
    }

    #[test]
    fn a_long_change_is_cut_but_counted_whole() {
        let long = "żółw\n".repeat(LINES + 300);
        let new = claude(&json!({"type":"create","filePath":"a.txt","content":long,"structuredPatch":[]}));
        assert_eq!((new[0].added, new[0].hunks[0].lines.len(), new[0].cut), (LINES + 300, LINES, true));
        let two = codex(&json!([{"path":"a","kind":{"type":"add"},"diff":long},{"path":"b","kind":{"type":"add"},"diff":"x\n"}]));
        assert_eq!((two[1].added, two[1].hunks.len(), two[1].cut), (1, 0, true), "the page still learns about the second file");
        let wide = asked("Write", &json!({"path":"a","content":"ż".repeat(WIDTH + 1)}), "");
        assert_eq!(wide[0].hunks[0].lines[0].chars().count(), WIDTH + 2);
        // Texts too long to compare line by line are shown as replaced.
        let (a, b) = ("a\n".repeat(2100), "b\n".repeat(2100));
        let replaced = asked("Edit", &json!({"path":"a","old_string":a,"new_string":b}), "");
        assert_eq!((replaced[0].added, replaced[0].removed, replaced[0].cut), (2100, 2100, true));
    }
}
