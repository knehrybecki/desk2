//! Questions of an ACP agent (`elicitation/create`, form mode): Antigravity's `ask_question` and
//! Mistral Vibe's `ask_user_question`. The page gets them in the shape of Claude's AskUserQuestion
//! and answers by question text; the agent wants its own field names and values.
use serde_json::{Map, Value, json};

/// Sent for a question the form requires and the person left without an answer.
const SKIPPED: &str = "Skipped by the user";

pub(super) struct Form {
    fields: Vec<Field>,
}

struct Field {
    /// The text of the question, which the page answers by.
    question: String,
    header: String,
    key: String,
    /// A second field of the form for the person's own words. Without one they go into `key`.
    other: Option<String>,
    /// What the page shows, and what the agent takes for it.
    options: Vec<(String, Value)>,
    multi: bool,
    required: bool,
}

impl Form {
    /// None: not a form of questions that the panel can show. Nothing is answered then.
    pub fn parse(params: &Value) -> Option<Self> {
        if params["mode"].as_str().is_some_and(|mode| mode != "form") {
            return None;
        }
        let schema = &params["requestedSchema"];
        let properties = schema["properties"].as_object()?;
        let required = schema["required"].as_array();
        let mut fields: Vec<Field> = Vec::new();
        for (key, property) in properties {
            if key.strip_suffix("_other").is_some_and(|base| properties.contains_key(base)) {
                continue;
            }
            let multi = match property["type"].as_str()? {
                "string" => false,
                "array" => true,
                _ => return None,
            };
            let other = Some(format!("{key}_other")).filter(|other| properties.contains_key(other));
            let title = property["title"].as_str().filter(|text| !text.is_empty());
            let description = property["description"].as_str().filter(|text| !text.is_empty());
            // Antigravity puts the question in the title; Vibe a short header there and the
            // question in the description.
            let (mut question, header) = match description {
                Some(description) if other.is_none() => (description.to_owned(), title.unwrap_or_default()),
                _ => (title.unwrap_or(key).to_owned(), ""),
            };
            while fields.iter().any(|field| field.question == question) {
                question.push_str(" (2)");
            }
            fields.push(Field {
                header: header.to_owned(),
                question,
                key: key.clone(),
                other,
                options: options(if multi { &property["items"] } else { property }),
                multi,
                required: required.is_some_and(|list| list.iter().any(|name| name == key.as_str())),
            });
        }
        (!fields.is_empty()).then_some(Self { fields })
    }

    /// The questions as the input of Claude's AskUserQuestion: what `lib/attention.ts` reads.
    pub fn questions(&self) -> Value {
        let questions: Vec<Value> = self
            .fields
            .iter()
            .map(|field| {
                let options: Vec<Value> = field.options.iter().map(|(label, _)| json!({"label": label})).collect();
                json!({"question": field.question, "header": field.header, "multiSelect": field.multi, "options": options})
            })
            .collect();
        json!({ "questions": questions })
    }

    /// The content of the form, from the answers of the panel: question text to the chosen labels
    /// and typed words, joined with ", ".
    pub fn content(&self, answers: &Map<String, Value>) -> Value {
        let mut content = Map::new();
        for field in &self.fields {
            let answer = answers.get(&field.question).and_then(Value::as_str).map(str::trim);
            let Some(answer) = answer.filter(|text| !text.is_empty()) else {
                if field.required {
                    let skipped = if field.multi { json!([SKIPPED]) } else { json!(SKIPPED) };
                    content.insert(field.key.clone(), skipped);
                }
                continue;
            };
            let (mut picks, typed) = field.split(answer);
            let own = field.other.as_ref().unwrap_or(&field.key);
            if !field.multi {
                match picks.pop() {
                    Some(value) => content.insert(field.key.clone(), value),
                    None => content.insert(own.clone(), typed.into()),
                };
                continue;
            }
            if !typed.is_empty() {
                match &field.other {
                    Some(other) => {
                        content.insert(other.clone(), typed.into());
                    }
                    None => picks.push(typed.into()),
                }
            }
            if !picks.is_empty() {
                content.insert(field.key.clone(), picks.into());
            }
        }
        content.into()
    }
}

impl Field {
    /// The values of the chosen options and what is left, which the person typed. A label may have
    /// commas of its own, so the labels are looked for, longest first, instead of splitting.
    fn split<'a>(&self, answer: &'a str) -> (Vec<Value>, &'a str) {
        let mut left: Vec<&(String, Value)> = self.options.iter().collect();
        left.sort_by_key(|(label, _)| std::cmp::Reverse(label.len()));
        let mut rest = answer;
        let mut picks = Vec::new();
        while !rest.is_empty() {
            let found = left.iter().position(|(label, _)| {
                rest.strip_prefix(label.as_str())
                    .is_some_and(|after| after.is_empty() || (self.multi && after.starts_with(", ")))
            });
            let Some(found) = found else { break };
            let (label, value) = left.remove(found);
            picks.push(value.clone());
            rest = rest[label.len()..].strip_prefix(", ").unwrap_or_default();
            if !self.multi {
                break;
            }
        }
        (picks, rest)
    }
}

fn options(schema: &Value) -> Vec<(String, Value)> {
    let titled = schema["oneOf"].as_array().or_else(|| schema["anyOf"].as_array());
    if let Some(list) = titled {
        return list
            .iter()
            .filter_map(|option| {
                let value = option.get("const")?.clone();
                let label = option["title"].as_str().or_else(|| value.as_str())?;
                Some((recommended_last(label), value))
            })
            .collect();
    }
    schema["enum"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|value| Some((recommended_last(value.as_str()?), value.clone())))
        .collect()
}

/// Antigravity marks the option it recommends in front of its name; the panel reads the mark at the end.
fn recommended_last(label: &str) -> String {
    for mark in ["(Recommended)", "(Zalecane)", "(Polecane)"] {
        if label.get(..mark.len()).is_some_and(|start| start.eq_ignore_ascii_case(mark)) {
            let name = label[mark.len()..].trim_start();
            if !name.is_empty() {
                return format!("{name} {mark}");
            }
        }
    }
    label.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The form of Mistral Vibe 3.2.8: values are the labels, every question is required and the
    /// person's own words go into the same field.
    fn vibe() -> Form {
        Form::parse(&json!({"mode": "form", "requestedSchema": {"type": "object", "required": ["q0", "q1"], "properties": {
            "q0": {"type": "string", "title": "Database", "description": "Which database?",
                   "oneOf": [{"const": "Postgres", "title": "Postgres (Recommended)"}, {"const": "SQLite", "title": "SQLite"}]},
            "q1": {"type": "array", "description": "Which extras?",
                   "items": {"anyOf": [{"const": "logs", "title": "logs"}, {"const": "logs, metrics", "title": "logs, metrics"}]}},
        }}}))
        .unwrap()
    }

    fn content(form: &Form, answers: Value) -> Value {
        form.content(answers.as_object().unwrap())
    }

    #[test]
    fn a_form_of_vibe_becomes_questions_with_headers() {
        assert_eq!(vibe().questions(), json!({"questions": [
            {"question": "Which database?", "header": "Database", "multiSelect": false,
             "options": [{"label": "Postgres (Recommended)"}, {"label": "SQLite"}]},
            {"question": "Which extras?", "header": "", "multiSelect": true,
             "options": [{"label": "logs"}, {"label": "logs, metrics"}]},
        ]}));
    }

    #[test]
    fn answers_go_back_in_the_values_of_the_agent_and_no_required_field_is_left_out() {
        let form = vibe();
        assert_eq!(
            content(&form, json!({"Which database?": "Postgres (Recommended)", "Which extras?": "logs, metrics, traces"})),
            json!({"q0": "Postgres", "q1": ["logs, metrics", "traces"]}),
        );
        assert_eq!(
            content(&form, json!({"Which database?": "SQLite, but in memory"})),
            json!({"q0": "SQLite, but in memory", "q1": [SKIPPED]}),
        );
        assert_eq!(
            content(&form, json!({"Which extras?": "logs, logs, metrics"})),
            json!({"q0": SKIPPED, "q1": ["logs", "logs, metrics"]}),
        );
    }

    #[test]
    fn a_form_the_panel_cannot_fill_is_not_taken() {
        for params in [
            json!({"mode": "url", "url": "https://example.com"}),
            json!({"mode": "form", "requestedSchema": {"type": "object", "properties": {}}}),
            json!({"mode": "form", "requestedSchema": {"type": "object", "properties": {"ok": {"type": "boolean"}}}}),
        ] {
            assert!(Form::parse(&params).is_none(), "{params}");
        }
    }
}
