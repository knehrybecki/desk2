//! Mockups on a paired phone: the list, the page of one version in pieces, and the owner's decision.
//! `remote.rs` has checked the right, Desk's lock and that the phone is still paired.
use super::{Artifact, Kind, Verdict, host, news, page};
use serde_json::{Value, json};
use std::path::Path;
use tauri::AppHandle;

/// More than anybody goes through on a phone; the newest ones.
const MOST: usize = 200;
/// How much of the page goes at once, and how long it may get as JSON: one answer has to fit `MAX_FRAME` (remote.rs).
const PIECE: usize = 600_000;
const AS_JSON: usize = 900_000;

pub fn list(app: &AppHandle) -> Result<Value, String> {
    let open = news::open(app);
    let all = host::of(app)?.store.list();
    let rows: Vec<Value> = all.iter().filter(|a| a.kind == Kind::Mockup).take(MOST).map(|a| row(a, news::maker(app, a, &open))).collect();
    Ok(json!({ "mockups": rows }))
}

fn row(a: &Artifact, slug: Option<String>) -> Value {
    let latest = a.latest();
    json!({
        "id": a.id,
        "title": a.name,
        "project": Path::new(&a.project).file_name().map(|n| n.to_string_lossy()).unwrap_or_default(),
        "agent": news::writer(a, latest).author.agent,
        "slug": slug,
        "at": latest.at_ms,
        "versions": a.versions.iter().map(|v| json!({ "n": v.n, "at": v.at_ms })).collect::<Vec<_>>(),
        "verdict": latest.decision.as_ref().map(|d| d.verdict),
        "note": latest.decision.as_ref().map_or("", |d| &d.note),
    })
}

pub fn piece(app: &AppHandle, id: &str, version: u32, offset: usize) -> Result<Value, String> {
    let (artifact, bytes) = host::of(app)?.store.read(id, Some(version))?;
    cut(&page::for_phone(&artifact, bytes), offset)
}

/// The text from `offset`, as much of it as one answer takes. `next`: where it goes on.
fn cut(page: &str, offset: usize) -> Result<Value, String> {
    let rest = page.get(offset..).ok_or("not a valid request")?;
    let mut most = PIECE;
    loop {
        let end = (0..=most.min(rest.len())).rev().find(|at| rest.is_char_boundary(*at)).unwrap_or_default();
        let data = json!(rest[..end]);
        // A page full of quotes gets much longer.
        if most > 1_000 && data.to_string().len() > AS_JSON {
            most /= 2;
            continue;
        }
        let next = offset + end;
        return Ok(json!({ "data": data, "next": (next < page.len()).then_some(next), "size": page.len() }));
    }
}

/// As the click in Desk's window does it (`artifact_decide`).
pub fn decide(app: &AppHandle, id: &str, version: u32, verdict: Option<Verdict>, note: &str) -> Result<(), String> {
    let artifact = host::of(app)?.store.decide(id, version, verdict, note)?;
    host::tell(app, artifact, false);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::store::Store;
    use super::super::store::tests::html;
    use super::*;

    #[test]
    fn a_page_comes_whole_from_pieces_that_fit_an_answer() {
        for page in ["ż".repeat(700_001), "\"\\\n".repeat(400_000), "\u{1}".repeat(500_000), "krótka".into(), String::new()] {
            let (mut got, mut at) = (String::new(), Some(0));
            while let Some(offset) = at {
                let part = cut(&page, offset).unwrap();
                assert!(part.to_string().len() < 1_000_000);
                assert_eq!(part["size"], page.len());
                got.push_str(part["data"].as_str().unwrap());
                at = part["next"].as_u64().map(|n| n as usize);
                assert!(at.is_none_or(|next| next > offset));
            }
            assert!(got == page);
        }
        assert!(cut("ż", 1).is_err() && cut("ż", 9).is_err());
    }

    #[test]
    fn the_list_tells_the_state_of_the_newest_version() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::new(tmp.path().into());
        let id = store.create("/p/sklep", "Koszyk", Kind::Mockup, html("<p>1</p>")).unwrap().id;
        let a = store.decide(&id, 1, Some(Verdict::Changes), "Większe").unwrap();
        let shown = row(&a, Some("s-1".into()));
        assert_eq!((&shown["title"], &shown["project"], &shown["agent"], &shown["slug"]), (&json!("Koszyk"), &json!("sklep"), &json!("claude"), &json!("s-1")));
        assert_eq!((&shown["verdict"], &shown["note"], shown["versions"][0]["n"].as_u64()), (&json!("changes"), &json!("Większe"), Some(1)));
        let (b, _) = store.update(&id, None, None, html("<p>2</p>")).unwrap();
        let shown = row(&b, None);
        assert_eq!((&shown["verdict"], &shown["note"], &shown["slug"]), (&Value::Null, &json!(""), &Value::Null), "a new version waits again");
        assert!(!shown.to_string().contains(&*tmp.path().to_string_lossy()));
    }
}
