//! What GitHub says of the newest change of a branch, and what that means: the tests still run, they passed, the code is
//! wrong, or something cut them short that the code has nothing to do with.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// Everything about one branch in one question: its newest change, the branch it goes to, and the main branch.
pub(super) const QUERY: &str = "query($owner:String!,$name:String!,$ref:String!){repository(owner:$owner,name:$name){\
defaultBranchRef{name target{...goal}}\
ref(qualifiedName:$ref){name target{...on Commit{oid messageHeadline committer{email}statusCheckRollup{state contexts(first:100){pageInfo{hasNextPage}nodes{...check ...on CheckRun{annotations(first:5){nodes{title message}}}}}}}}\
associatedPullRequests(first:1,states:OPEN){nodes{baseRef{name target{...goal}}}}}}}\
fragment goal on Commit{statusCheckRollup{contexts(first:100){nodes{...check}}}}\
fragment check on StatusCheckRollupContext{__typename ...on CheckRun{databaseId name status conclusion startedAt detailsUrl checkSuite{status workflowRun{databaseId event workflow{name}}}}\
...on StatusContext{context state targetUrl createdAt}}";

/// GitHub ends a job with these words when it had no machine for it or lost it.
const NO_MACHINE: [&str; 8] = [
    "lost communication with the server",
    "runner has received a shutdown signal",
    "was not acquired by runner",
    "job was not started because",
    "no runner matching",
    "hosted runner encountered an error",
    "encountered an internal error when running your job",
    "account payments have failed",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Outcome {
    Pending,
    Passed,
    /// Skipped, or it has no opinion.
    Aside,
    Failed,
    /// Cancelled or never started.
    Cancelled,
    /// It ended as a failure, because its machine was missing or went away.
    NoMachine,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Check {
    /// The job on GitHub. None: another service reported it.
    pub id: Option<u64>,
    pub run: Option<u64>,
    pub name: String,
    pub url: String,
    pub outcome: Outcome,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Report {
    pub sha: String,
    pub title: String,
    /// Who made the change, by the address in it.
    pub email: String,
    pub checks: Vec<Check>,
    /// GitHub has more checks than one page of them.
    pub more: bool,
    /// The branch this one goes to. Empty when it is the main one itself.
    pub goal: String,
    pub failing_there: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Verdict {
    Pending,
    /// This change has no tests.
    Nothing,
    Passed,
    /// Nothing can be said for sure.
    Unclear,
    /// Not the fault of the code.
    Cut(Vec<Check>),
    /// `known`: the names of those that fail on the goal branch as well.
    Failed { new: Vec<Check>, known: Vec<String> },
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().into()
}

fn outcome(node: &Value) -> Outcome {
    if node["__typename"] == "StatusContext" {
        return match node["state"].as_str() {
            Some("SUCCESS") => Outcome::Passed,
            Some("FAILURE" | "ERROR") => Outcome::Failed,
            _ => Outcome::Pending,
        };
    }
    // Jobs that wait for others appear only later, so the whole run has to be over.
    let suite = node["checkSuite"]["status"].as_str();
    if node["status"] != "COMPLETED" || suite.is_some_and(|s| s != "COMPLETED") {
        return Outcome::Pending;
    }
    match node["conclusion"].as_str() {
        Some("SUCCESS") => Outcome::Passed,
        Some("FAILURE") => {
            let notes = node["annotations"]["nodes"].as_array();
            let said = |n: &Value| format!("{} {}", text(&n["title"]), text(&n["message"])).to_lowercase();
            if notes.into_iter().flatten().any(|n| NO_MACHINE.iter().any(|words| said(n).contains(words))) { Outcome::NoMachine } else { Outcome::Failed }
        }
        Some("TIMED_OUT") => Outcome::Failed,
        Some("CANCELLED" | "STALE" | "STARTUP_FAILURE") => Outcome::Cancelled,
        _ => Outcome::Aside,
    }
}

/// The newest result of every check: the same one may have run more than once for a change.
fn checks(commit: &Value) -> Vec<Check> {
    let mut newest: BTreeMap<(String, String), (String, Check)> = BTreeMap::new();
    for node in commit["statusCheckRollup"]["contexts"]["nodes"].as_array().into_iter().flatten() {
        let run = &node["checkSuite"]["workflowRun"];
        let (own, workflow) = (text(&node["name"]) + &text(&node["context"]), text(&run["workflow"]["name"]));
        let check = Check {
            id: node["databaseId"].as_u64().filter(|_| run.is_object()),
            run: run["databaseId"].as_u64(),
            name: if workflow.is_empty() { own } else { format!("{workflow} / {own}") },
            url: text(&node["detailsUrl"]) + &text(&node["targetUrl"]),
            outcome: outcome(node),
        };
        // One that has not begun yet is the newest of all.
        let began = [&node["startedAt"], &node["createdAt"]].into_iter().find_map(|v| v.as_str()).unwrap_or("~").to_string();
        let key = (check.name.clone(), text(&run["event"]));
        if newest.get(&key).is_none_or(|(old, _)| *old <= began) {
            newest.insert(key, (began, check));
        }
    }
    newest.into_values().map(|(_, check)| check).collect()
}

/// None: the branch is not on GitHub, or the answer is not one.
pub(super) fn parse(answer: &Value) -> Option<Report> {
    let repo = &answer["data"]["repository"];
    let (branch, main) = (&repo["ref"], &repo["defaultBranchRef"]);
    let commit = &branch["target"];
    let asked = &branch["associatedPullRequests"]["nodes"][0]["baseRef"];
    let goal = if asked.is_object() { asked } else { main };
    let itself = !asked.is_object() && main["name"] == branch["name"];
    Some(Report {
        sha: commit["oid"].as_str()?.into(),
        title: text(&commit["messageHeadline"]),
        email: text(&commit["committer"]["email"]),
        checks: checks(commit),
        more: commit["statusCheckRollup"]["contexts"]["pageInfo"]["hasNextPage"] == true,
        goal: if itself { String::new() } else { text(&goal["name"]) },
        failing_there: if itself { vec![] } else { checks(&goal["target"]).into_iter().filter(|c| c.outcome == Outcome::Failed).map(|c| c.name).collect() },
    })
}

impl Report {
    pub fn verdict(&self) -> Verdict {
        let of = |wanted: &[Outcome]| self.checks.iter().filter(|c| wanted.contains(&c.outcome)).cloned().collect::<Vec<_>>();
        if self.checks.is_empty() {
            return Verdict::Nothing;
        }
        if !of(&[Outcome::Pending]).is_empty() {
            return Verdict::Pending;
        }
        let failed = of(&[Outcome::Failed]);
        if !failed.is_empty() {
            // One failure often cancels the jobs beside it, so those say nothing more.
            let (known, mut new): (Vec<_>, Vec<_>) = failed.into_iter().partition(|c| self.failing_there.contains(&c.name));
            new.dedup_by(|a, b| a.name == b.name);
            let mut known: Vec<String> = known.into_iter().map(|c| c.name).collect();
            known.dedup();
            return Verdict::Failed { new, known };
        }
        let cut = of(&[Outcome::Cancelled, Outcome::NoMachine]);
        if !cut.is_empty() {
            return Verdict::Cut(cut);
        }
        if self.more || of(&[Outcome::Passed]).is_empty() { Verdict::Unclear } else { Verdict::Passed }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use serde_json::json;

    pub fn job(id: u64, name: &str, conclusion: &str) -> Value {
        json!({ "__typename": "CheckRun", "databaseId": id, "name": name, "status": "COMPLETED", "conclusion": conclusion,
            "startedAt": format!("2030-01-01T00:00:{:02}Z", id % 60), "detailsUrl": format!("https://github.com/o/r/actions/runs/7/job/{id}"),
            "checkSuite": { "status": "COMPLETED", "workflowRun": { "databaseId": 7, "event": "push", "workflow": { "name": "CI" } } } })
    }
    pub fn answer(jobs: Vec<Value>, on_main: Vec<Value>) -> Value {
        let rollup = |nodes: Vec<Value>| json!({ "state": "FAILURE", "contexts": { "pageInfo": { "hasNextPage": false }, "nodes": nodes } });
        json!({ "data": { "repository": {
            "defaultBranchRef": { "name": "main", "target": { "statusCheckRollup": rollup(on_main) } },
            "ref": { "name": "feat/x", "target": { "oid": "abc", "messageHeadline": "Add x", "committer": { "email": "a@example.com" }, "statusCheckRollup": rollup(jobs) },
                "associatedPullRequests": { "nodes": [] } },
        } } })
    }
    fn verdict(jobs: Vec<Value>) -> Verdict {
        parse(&answer(jobs, vec![])).unwrap().verdict()
    }
    fn names(v: Verdict) -> (Vec<String>, Vec<String>) {
        match v {
            Verdict::Failed { new, known } => (new.into_iter().map(|c| c.name).collect(), known),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn nothing_is_said_before_every_test_of_the_change_has_ended() {
        let mut runs = job(2, "lint", "");
        runs["status"] = json!("IN_PROGRESS");
        assert_eq!(verdict(vec![job(1, "test", "FAILURE"), runs]), Verdict::Pending);
        // A job that waits for this one is not on the list yet, only its run is still open.
        let mut early = job(1, "test", "FAILURE");
        early["checkSuite"]["status"] = json!("IN_PROGRESS");
        assert_eq!(verdict(vec![early]), Verdict::Pending);
        let status = |state: &str| json!({ "__typename": "StatusContext", "context": "deploy", "state": state, "targetUrl": "https://example.com", "createdAt": "2030-01-01T00:00:00Z" });
        assert_eq!(verdict(vec![job(1, "test", "FAILURE"), status("PENDING")]), Verdict::Pending);
        assert_eq!(names(verdict(vec![job(1, "test", "SUCCESS"), status("ERROR")])).0, ["deploy"]);
        assert_eq!(verdict(vec![]), Verdict::Nothing);
    }

    #[test]
    fn passed_needs_a_test_that_passed_and_a_whole_list() {
        assert_eq!(verdict(vec![job(1, "test", "SUCCESS"), job(2, "deploy", "SKIPPED")]), Verdict::Passed);
        assert_eq!(verdict(vec![job(2, "deploy", "SKIPPED")]), Verdict::Unclear);
        let mut long = answer(vec![job(1, "test", "SUCCESS")], vec![]);
        long["data"]["repository"]["ref"]["target"]["statusCheckRollup"]["contexts"]["pageInfo"]["hasNextPage"] = json!(true);
        assert_eq!(parse(&long).unwrap().verdict(), Verdict::Unclear);
    }

    #[test]
    fn a_cancelled_run_and_a_missing_machine_are_no_fault_of_the_code() {
        let mut lost = job(3, "test", "FAILURE");
        lost["annotations"] = json!({ "nodes": [{ "title": "", "message": "The hosted runner lost communication with the server." }] });
        for cut in [job(1, "test", "CANCELLED"), job(1, "test", "STARTUP_FAILURE"), lost.clone()] {
            assert!(matches!(verdict(vec![cut, job(2, "lint", "SUCCESS")]), Verdict::Cut(c) if c.len() == 1));
        }
        assert_eq!(names(verdict(vec![lost, job(1, "a", "FAILURE"), job(2, "b", "CANCELLED")])).0, ["CI / a"], "a real failure counts");
        let mut own = job(3, "test", "FAILURE");
        own["annotations"] = json!({ "nodes": [{ "message": "Process completed with exit code 1." }] });
        assert_eq!(names(verdict(vec![own])).0, ["CI / test"]);
        assert_eq!(names(verdict(vec![job(1, "slow", "TIMED_OUT")])).0, ["CI / slow"]);
    }

    #[test]
    fn only_the_newest_run_of_a_test_counts() {
        assert_eq!(verdict(vec![job(9, "test", "SUCCESS"), job(1, "test", "FAILURE")]), Verdict::Passed);
        assert_eq!(names(verdict(vec![job(1, "test", "CANCELLED"), job(9, "test", "FAILURE")])).0, ["CI / test"]);
        let mut waits = job(1, "test", "");
        (waits["status"], waits["startedAt"]) = (json!("QUEUED"), Value::Null);
        assert_eq!(verdict(vec![waits, job(9, "test", "FAILURE")]), Verdict::Pending);
    }

    #[test]
    fn a_test_that_also_fails_on_the_goal_branch_is_told_apart() {
        let both = answer(vec![job(1, "old", "FAILURE"), job(2, "new", "FAILURE")], vec![job(3, "old", "FAILURE"), job(4, "new", "SUCCESS")]);
        let r = parse(&both).unwrap();
        assert_eq!((r.goal.as_str(), names(r.verdict())), ("main", (vec!["CI / new".into()], vec!["CI / old".into()])));
        // The branch of the pull request goes before the main one.
        let mut other = both.clone();
        other["data"]["repository"]["ref"]["associatedPullRequests"]["nodes"] = json!([{ "baseRef": { "name": "dev", "target": { "statusCheckRollup": null } } }]);
        let r = parse(&other).unwrap();
        assert_eq!((r.goal.as_str(), names(r.verdict()).1.len()), ("dev", 0));
        // The main branch is not compared with itself.
        let mut main = both;
        main["data"]["repository"]["ref"]["name"] = json!("main");
        let r = parse(&main).unwrap();
        assert_eq!((r.goal.as_str(), names(r.verdict()).0.len()), ("", 2));
    }

    #[test]
    fn an_answer_without_the_branch_is_no_report() {
        for none in [json!({}), json!({ "data": { "repository": { "ref": null } } }), json!({ "errors": [] })] {
            assert_eq!(parse(&none), None);
        }
    }
}
