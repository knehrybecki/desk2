//! What a tool was asked for and what it answered, short enough for the page.

use serde_json::Value;

/// The whole input of a tool, as text, in bytes.
const INPUT: usize = 6000;
/// The input of a tool that takes plain text, as a command of Codex.
const COMMAND: usize = 2000;
/// An answer keeps its beginning and its end: a command says at the end how it went.
const START: usize = 2400;
const END: usize = 1600;

pub(crate) fn clip(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.to_string(),
    }
}

/// The input as JSON that can still be read: long texts and lists inside are shortened, never the JSON itself.
pub(crate) fn input(value: &Value) -> String {
    match value {
        Value::Null => return String::new(),
        Value::String(text) => return clip(text, COMMAND),
        _ => {}
    }
    let whole = value.to_string();
    if whole.len() <= INPUT {
        return whole;
    }
    // At worst only the simple fields: they say what it is about.
    let simple = || {
        let fields = value.as_object()?.iter().filter(|(_, item)| !item.is_object() && !item.is_array());
        let fields: Value = Value::Object(fields.map(|(key, item)| (key.clone(), item.clone())).collect());
        Some(shorten(&fields, 60, 20).to_string())
    };
    [(1500, 60), (300, 40), (60, 20), (40, 6)]
        .into_iter()
        .map(|(chars, items)| shorten(value, chars, items).to_string())
        .find(|text| text.len() <= INPUT)
        .or_else(simple)
        .unwrap_or_default()
}

fn shorten(value: &Value, chars: usize, items: usize) -> Value {
    match value {
        Value::String(text) => clip(text, chars).into(),
        Value::Array(list) => list.iter().take(items).map(|item| shorten(item, chars, items)).collect(),
        Value::Object(map) => Value::Object(map.iter().take(items).map(|(key, item)| (key.clone(), shorten(item, chars, items))).collect()),
        other => other.clone(),
    }
}

/// The text of an answer: plain, or in parts of which some are pictures.
pub(crate) fn text(content: &Value) -> String {
    match content {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Array(parts) if parts.iter().any(|part| part["text"].is_string() || part["type"] == "image") => parts
            .iter()
            .filter_map(|part| match part["type"].as_str() {
                Some("image") => Some(tr!("[obraz]", "[image]")),
                _ => part["text"].as_str(),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        other => other.to_string(),
    }
}

/// An answer as the page shows it: without colours of a terminal, and without the middle of a long one.
pub(crate) fn output(text: &str) -> String {
    let plain;
    let text = if text.contains(['\u{1b}', '\r', '\u{8}']) {
        plain = crate::lenses::strip_output(text);
        plain.as_str()
    } else {
        text
    };
    let total = text.chars().count();
    if total <= START + END {
        return text.to_string();
    }
    let at = |n: usize| text.char_indices().nth(n).map_or(text.len(), |(at, _)| at);
    format!("{}\n…\n{}", &text[..at(START)], &text[at(total - END)..])
}

pub(crate) fn answer(content: &Value) -> String {
    output(&text(content))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_long_input_stays_readable() {
        let small = json!({"command": "pnpm test", "timeout": 5});
        assert_eq!(input(&small), small.to_string());
        let write = json!({"content": "ż".repeat(90_000), "file_path": "src/note.txt", "zone": {"deep": ["x".repeat(5000)]}});
        let read: Value = serde_json::from_str(&input(&write)).unwrap();
        assert_eq!(read["file_path"], "src/note.txt");
        assert!(read["content"].as_str().unwrap().ends_with('…') && input(&write).len() <= INPUT);
        let many = json!((0..5000).map(|n| json!({"path": format!("src/a/long/enough/path/{n}.ts"), "diff": "x".repeat(400)})).collect::<Vec<_>>());
        let read: Value = serde_json::from_str(&input(&many)).unwrap();
        assert_eq!(read[0]["path"], "src/a/long/enough/path/0.ts");
        let tree = (0..6).fold(json!("leaf of a tree"), |inner, _| json!((0..8).map(|_| inner.clone()).collect::<Vec<_>>()));
        let read: Value = serde_json::from_str(&input(&json!({"name": "a tree", "tree": tree}))).unwrap();
        assert_eq!(read, json!({"name": "a tree"}));
        assert_eq!(input(&json!("ls\n".repeat(2000))).chars().count(), COMMAND + 1);
        assert_eq!(input(&Value::Null), "");
    }

    #[test]
    fn an_answer_keeps_its_beginning_and_its_end() {
        assert_eq!(answer(&json!("ok\n")), "ok\n");
        let long = format!("first\n{}last", "żółw\n".repeat(3000));
        let shown = answer(&json!(long));
        assert!(shown.starts_with("first\n") && shown.ends_with("last") && shown.contains("\n…\n"));
        assert_eq!(shown.chars().count(), START + END + 3);
        assert_eq!(answer(&json!("\u{1b}[32m✓\u{1b}[0m done\r\n10%\r100%")), "✓ done\n100%");
    }

    #[test]
    fn parts_of_an_answer_are_text_and_pictures() {
        assert_eq!(text(&json!([{"type":"text","text":"one"},{"type":"text","text":"two"}])), "one\ntwo");
        let picture = json!([{"type":"image","source":{"type":"base64","data":"AAAA"}}]);
        assert!(!text(&picture).contains("AAAA"));
        assert_eq!(text(&json!([{"path":"a.txt"}])), r#"[{"path":"a.txt"}]"#);
        assert_eq!(text(&json!({"a":1})), r#"{"a":1}"#);
    }
}
