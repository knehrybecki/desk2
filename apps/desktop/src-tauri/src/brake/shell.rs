//! Takes a shell command apart into the simple commands it would run.
//!
//! What stands in quotes is a word and never a command, so the text of a commit may speak of "rm -rf". This is not a whole
//! shell: what cannot be known from the text (a variable from outside, the output of a program) stays marked as unknown.

use std::collections::HashMap;

/// A `$` that the shell leaves alone: it stood in single quotes or after a backslash.
const LITERAL: char = '\u{1}';
/// Before the number of a substitution, written as one character from `SUB_BASE` on.
const SUB: char = '\u{2}';
const SUB_BASE: u32 = 0xE000;
/// Stands in an expanded word for the part that nobody can know from the text.
pub const UNKNOWN: char = '\u{0}';
/// One word can become many (`for d in a b c`); more than this says nothing new.
const MOST: usize = 4096;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Dialect {
    Posix,
    PowerShell,
}

#[derive(Debug, PartialEq)]
pub enum Item {
    /// A subshell begins or ends: a `cd` inside does not reach the outside.
    Open,
    Close,
    Cmd(Cmd),
}

#[derive(Debug, Default, PartialEq, Clone)]
pub struct Cmd {
    /// Still with `$name` in them; see `Vars::expand`.
    pub words: Vec<String>,
    /// Commands inside `$(…)`, backticks and `<(…)`, in the order of their marks.
    pub subs: Vec<String>,
    /// Its input comes from the command before it.
    pub piped: bool,
    /// It stands behind `&&`: it runs only when the command before it did.
    pub and: bool,
    /// Files it writes with `>` or `>>`.
    pub writes: Vec<String>,
    /// The text of a here-document or a here-string.
    pub input: Option<String>,
}

struct Lexer<'a> {
    src: &'a [char],
    i: usize,
    dialect: Dialect,
    items: Vec<Item>,
    cmd: Cmd,
    word: String,
    in_word: bool,
    /// The next word belongs to a redirection.
    redirect: Option<Redirect>,
    /// Here-documents whose text begins after this line: the end word, whether tabs go, whether it is quoted, and the
    /// place in `items` its command gets.
    waiting: Vec<(String, bool, bool, usize)>,
}

#[derive(Clone, Copy, PartialEq)]
enum Redirect {
    Write,
    Read,
    HereString,
    HereDoc { tabs: bool },
}

pub fn parse(src: &str, dialect: Dialect) -> Vec<Item> {
    let chars: Vec<char> = src.chars().map(|c| if matches!(c, LITERAL | SUB | UNKNOWN) { ' ' } else { c }).collect();
    let mut lexer = Lexer { src: &chars, i: 0, dialect, items: Vec::new(), cmd: Cmd::default(), word: String::new(), in_word: false, redirect: None, waiting: Vec::new() };
    lexer.run();
    lexer.items
}

impl Lexer<'_> {
    fn at(&self, ahead: usize) -> Option<char> {
        self.src.get(self.i + ahead).copied()
    }

    fn push(&mut self, c: char) {
        self.word.push(c);
        self.in_word = true;
    }

    fn end_word(&mut self) {
        if !std::mem::take(&mut self.in_word) {
            return;
        }
        let word = std::mem::take(&mut self.word);
        match self.redirect.take() {
            None => self.cmd.words.push(word),
            Some(Redirect::Write) => self.cmd.writes.push(word),
            Some(Redirect::Read) => {}
            Some(Redirect::HereString) => self.cmd.input = Some(word),
            Some(Redirect::HereDoc { tabs }) => {
                // The mark of a quote is kept in front, see `quoted_heredoc`.
                let quoted = word.starts_with(LITERAL);
                self.waiting.push((word.trim_start_matches(LITERAL).to_string(), tabs, quoted, self.items.len()));
            }
        }
    }

    fn end_cmd(&mut self, pipe: bool) {
        self.end_word();
        self.redirect = None;
        let cmd = std::mem::take(&mut self.cmd);
        self.cmd.piped = pipe;
        if !cmd.words.is_empty() || !cmd.subs.is_empty() || !cmd.writes.is_empty() {
            self.items.push(Item::Cmd(cmd));
        }
    }

    fn run(&mut self) {
        let posix = self.dialect == Dialect::Posix;
        while let Some(c) = self.at(0) {
            match c {
                '\\' if posix => {
                    match self.at(1) {
                        Some('\n') | None => {}
                        Some('$') => self.push(LITERAL),
                        Some(next) => self.push(next),
                    }
                    self.i += 2;
                }
                '`' if !posix => {
                    match self.at(1) {
                        Some('\n') | None => {}
                        Some('$') => self.push(LITERAL),
                        Some(next) => self.push(next),
                    }
                    self.i += 2;
                }
                '$' if posix && self.at(1) == Some('\'') => self.ansi(),
                '\'' => self.single(),
                '"' => self.double(),
                '@' if !posix && !self.in_word && matches!(self.at(1), Some('\'' | '"')) => self.here_text(),
                '`' => self.substitution(1, '`'),
                '$' if self.at(1) == Some('(') => self.substitution(2, ')'),
                '<' | '>' if posix && self.at(1) == Some('(') => self.substitution(2, ')'),
                '#' if !self.in_word => {
                    while self.at(0).is_some_and(|c| c != '\n') {
                        self.i += 1;
                    }
                }
                ' ' | '\t' | '\r' => {
                    self.end_word();
                    self.i += 1;
                }
                '\n' => {
                    self.end_cmd(false);
                    self.i += 1;
                    self.here_documents();
                }
                '&' if self.at(1) == Some('>') => {
                    self.end_word();
                    self.i += 1;
                }
                '>' | '<' => self.redirection(c),
                ';' | '&' | '|' => {
                    let twice = self.at(1) == Some(c);
                    self.end_cmd(c == '|' && !twice);
                    self.cmd.and = c == '&' && twice;
                    self.i += if twice { 2 } else { 1 };
                    // `|&` is a pipe too.
                    if c == '|' && !twice && self.at(0) == Some('&') {
                        self.i += 1;
                    }
                }
                '(' | ')' => {
                    self.end_cmd(false);
                    self.items.push(if c == '(' { Item::Open } else { Item::Close });
                    self.i += 1;
                }
                '{' | '}' if !posix => {
                    self.end_cmd(false);
                    self.i += 1;
                }
                _ => {
                    self.push(c);
                    self.i += 1;
                }
            }
        }
        self.end_cmd(false);
    }

    fn redirection(&mut self, c: char) {
        // `2>`: the number is not a word of the command.
        if self.in_word && self.word.chars().all(|c| c.is_ascii_digit()) {
            self.word.clear();
            self.in_word = false;
        }
        self.end_word();
        self.i += 1;
        let next = self.at(0);
        self.redirect = Some(if c == '>' {
            if matches!(next, Some('>' | '|')) {
                self.i += 1;
            }
            Redirect::Write
        } else if next == Some('<') {
            self.i += 1;
            match self.at(0) {
                Some('<') => {
                    self.i += 1;
                    Redirect::HereString
                }
                Some('-') => {
                    self.i += 1;
                    self.heredoc_quote();
                    Redirect::HereDoc { tabs: true }
                }
                _ => {
                    self.heredoc_quote();
                    Redirect::HereDoc { tabs: false }
                }
            }
        } else {
            Redirect::Read
        });
        // `2>&1`, `>&-`: another stream, not a file.
        if self.at(0) == Some('&') {
            self.i += 1;
            if self.at(0).is_some_and(|c| c.is_ascii_digit() || c == '-') {
                self.i += 1;
                self.redirect = None;
            }
        }
    }

    /// Marks an end word in quotes: the text up to it is left as it is.
    fn heredoc_quote(&mut self) {
        let mut j = self.i;
        while self.src.get(j).is_some_and(|c| matches!(c, ' ' | '\t')) {
            j += 1;
        }
        if self.src.get(j).is_some_and(|c| matches!(c, '\'' | '"' | '\\')) {
            self.i = j;
            self.push(LITERAL);
        }
    }

    fn here_documents(&mut self) {
        for (end, tabs, quoted, at) in std::mem::take(&mut self.waiting) {
            let mut text = String::new();
            while self.i < self.src.len() {
                let line: String = self.src[self.i..].iter().take_while(|c| **c != '\n').collect();
                self.i += line.chars().count() + 1;
                if (if tabs { line.trim_start_matches('\t') } else { &line }).trim_end_matches('\r') == end {
                    break;
                }
                text.push_str(&line);
                text.push('\n');
            }
            let subs = if quoted { Vec::new() } else { inside_text(&text) };
            if let Some(Item::Cmd(cmd)) = self.items.get_mut(at) {
                cmd.input = Some(text);
                cmd.subs.extend(subs);
            }
        }
    }

    fn single(&mut self) {
        self.in_word = true;
        self.i += 1;
        while let Some(c) = self.at(0) {
            self.i += 1;
            if c == '\'' {
                if self.dialect == Dialect::PowerShell && self.at(0) == Some('\'') {
                    self.i += 1;
                    self.word.push('\'');
                    continue;
                }
                return;
            }
            self.word.push(if c == '$' { LITERAL } else { c });
        }
    }

    /// `$'…'` with its escapes: letters written as numbers must not hide a command.
    fn ansi(&mut self) {
        self.in_word = true;
        self.i += 2;
        while let Some(c) = self.at(0) {
            self.i += 1;
            match c {
                '\'' => return,
                '$' => self.word.push(LITERAL),
                '\\' => {
                    let Some(next) = self.at(0) else { return };
                    self.i += 1;
                    let (radix, most) = match next {
                        'x' => (16, 2),
                        'u' => (16, 4),
                        '0'..='7' => (8, 3),
                        'n' => {
                            self.word.push('\n');
                            continue;
                        }
                        't' => {
                            self.word.push('\t');
                            continue;
                        }
                        other => {
                            self.word.push(other);
                            continue;
                        }
                    };
                    if radix == 8 {
                        self.i -= 1;
                    }
                    let digits: String = self.src[self.i..].iter().take(most).take_while(|c| c.is_digit(radix)).collect();
                    self.i += digits.len();
                    if let Some(c) = u32::from_str_radix(&digits, radix).ok().and_then(char::from_u32).filter(|c| *c > SUB) {
                        self.word.push(if c == '$' { LITERAL } else { c });
                    }
                }
                _ => self.word.push(c),
            }
        }
    }

    fn double(&mut self) {
        self.in_word = true;
        self.i += 1;
        let escape = if self.dialect == Dialect::Posix { '\\' } else { '`' };
        while let Some(c) = self.at(0) {
            if c == '"' {
                self.i += 1;
                return;
            } else if c == escape {
                match self.at(1) {
                    Some('$') => self.word.push(LITERAL),
                    Some('\n') if escape == '\\' => {}
                    Some(next) if escape == '`' || matches!(next, '"' | '\\' | '`') => self.word.push(next),
                    Some(next) => self.word.extend([c, next]),
                    None => {}
                }
                self.i += 2;
            } else if c == '`' {
                self.substitution(1, '`');
            } else if c == '$' && self.at(1) == Some('(') {
                self.substitution(2, ')');
            } else {
                self.word.push(c);
                self.i += 1;
            }
        }
    }

    /// PowerShell: `@'` to `'@` over many lines.
    fn here_text(&mut self) {
        self.in_word = true;
        let quote = self.at(1).unwrap_or('\'');
        self.i += 2;
        while let Some(c) = self.at(0) {
            if c == '\n' && self.at(1) == Some(quote) && self.at(2) == Some('@') {
                self.i += 3;
                return;
            }
            self.word.push(if c == '$' && quote == '\'' { LITERAL } else { c });
            self.i += 1;
        }
    }

    fn substitution(&mut self, opening: usize, close: char) {
        self.in_word = true;
        self.i += opening;
        let start = self.i;
        let end = if close == '`' {
            let mut j = start;
            while j < self.src.len() && self.src[j] != '`' {
                j += if self.src[j] == '\\' { 2 } else { 1 };
            }
            j.min(self.src.len())
        } else {
            closing(self.src, start)
        };
        let text: String = self.src[start..end].iter().collect();
        self.i = end + 1;
        if let Some(mark) = char::from_u32(SUB_BASE + self.cmd.subs.len() as u32).filter(|_| self.cmd.subs.len() < 4096) {
            self.word.extend([SUB, mark]);
            self.cmd.subs.push(text);
        }
    }
}

/// Where the bracket opened just before `start` closes.
fn closing(src: &[char], start: usize) -> usize {
    let (mut depth, mut j, mut quote) = (1, start, None);
    while j < src.len() {
        let c = src[j];
        match quote {
            Some(q) => {
                if c == '\\' && q == '"' {
                    j += 1;
                } else if c == q {
                    quote = None;
                }
            }
            None => match c {
                '\\' => j += 1,
                '\'' | '"' => quote = Some(c),
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        return j;
                    }
                }
                _ => {}
            },
        }
        j += 1;
    }
    src.len()
}

/// The substitutions a shell runs in the text of a here-document.
fn inside_text(text: &str) -> Vec<String> {
    let src: Vec<char> = text.chars().collect();
    let (mut found, mut i) = (Vec::new(), 0);
    while i < src.len() {
        if src[i] == '\\' {
            i += 1;
        } else if src[i] == '$' && src.get(i + 1) == Some(&'(') {
            let end = closing(&src, i + 2);
            found.push(src[i + 2..end].iter().collect());
            i = end;
        } else if src[i] == '`' {
            let end = src[i + 1..].iter().position(|c| *c == '`').map_or(src.len(), |n| i + 1 + n);
            found.push(src[i + 1..end].iter().collect());
            i = end;
        }
        i += 1;
    }
    found
}

/// What the variables hold as far as the text tells. A `for` gives one variable several values.
#[derive(Clone, Debug, Default)]
pub struct Vars(HashMap<String, Vec<String>>);

impl Vars {
    pub fn set(&mut self, name: &str, values: Vec<String>) {
        self.0.insert(name.to_string(), values);
    }

    /// The value, when there is just one.
    pub fn one(&self, name: &str) -> Option<&str> {
        self.0.get(name).filter(|v| v.len() == 1).map(|v| v[0].as_str())
    }

    /// Every value `word` can have; the parts nobody knows are `UNKNOWN`. `sub` tells what a substitution prints.
    pub fn expand(&self, word: &str, sub: &dyn Fn(usize) -> Option<String>) -> Vec<String> {
        let chars: Vec<char> = word.chars().collect();
        let mut done = vec![String::new()];
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            i += 1;
            let values: Vec<String> = match c {
                LITERAL => vec!["$".into()],
                SUB => {
                    let number = chars.get(i).map(|c| (*c as u32).wrapping_sub(SUB_BASE) as usize);
                    i += 1;
                    vec![number.and_then(sub).unwrap_or_else(|| UNKNOWN.into())]
                }
                '$' => self.variable(&chars, &mut i, sub),
                _ => vec![c.into()],
            };
            if let [one] = values.as_slice() {
                for text in &mut done {
                    text.push_str(one);
                }
            } else {
                let all = done.len() * values.len();
                done = done.iter().flat_map(|text| values.iter().map(move |v| format!("{text}{v}"))).take(MOST).collect();
                if all > MOST {
                    done.push(UNKNOWN.into());
                }
            }
        }
        done
    }

    fn variable(&self, chars: &[char], i: &mut usize, sub: &dyn Fn(usize) -> Option<String>) -> Vec<String> {
        let name_at = |from: usize| -> String { chars[from.min(chars.len())..].iter().take_while(|c| c.is_alphanumeric() || **c == '_').collect() };
        let unknown = || vec![UNKNOWN.to_string()];
        match chars.get(*i) {
            Some('{') => {
                let (mut depth, mut end) = (1, *i + 1);
                while end < chars.len() {
                    match chars[end] {
                        '{' => depth += 1,
                        '}' => depth -= 1,
                        _ => {}
                    }
                    if depth == 0 {
                        break;
                    }
                    end += 1;
                }
                let name = name_at(*i + 1);
                let rest: String = chars[(*i + 1 + name.chars().count()).min(end)..end].iter().collect();
                *i = end + 1;
                let known = self.0.get(&name).cloned();
                let default = rest.strip_prefix(":-").or_else(|| rest.strip_prefix(":=")).or_else(|| rest.strip_prefix('-'));
                match (known, default) {
                    (Some(values), Some(_)) => values,
                    (Some(values), None) if rest.is_empty() || rest.starts_with(":?") || rest.starts_with('?') => values,
                    // It may be set outside, so the default is one of two answers.
                    (None, Some(default)) => {
                        let mut values = self.expand(default, sub);
                        values.push(UNKNOWN.into());
                        values
                    }
                    _ => unknown(),
                }
            }
            Some(c) if c.is_alphabetic() || *c == '_' => {
                let mut name = name_at(*i);
                *i += name.chars().count();
                // PowerShell: `$env:NAME`.
                if name.eq_ignore_ascii_case("env") && chars.get(*i) == Some(&':') {
                    name = name_at(*i + 1);
                    *i += 1 + name.chars().count();
                }
                self.0.get(&name).cloned().unwrap_or_else(unknown)
            }
            Some(c) if c.is_ascii_digit() || "@*#?!$-".contains(*c) => {
                *i += 1;
                unknown()
            }
            _ => vec!["$".into()],
        }
    }
}

/// `a/{b,c}` as the two words the shell makes of it.
pub fn braces(word: &str) -> Vec<String> {
    let mut done = vec![word.to_string()];
    loop {
        let Some((at, (open, close, parts))) = done.iter().enumerate().find_map(|(at, w)| Some((at, brace(w)?))) else { return done };
        if done.len() > MOST {
            return done;
        }
        let word = done.remove(at);
        for (n, part) in parts.into_iter().enumerate() {
            done.insert(at + n, format!("{}{part}{}", &word[..open], &word[close + 1..]));
        }
    }
}

fn brace(word: &str) -> Option<(usize, usize, Vec<String>)> {
    for (open, _) in word.match_indices('{') {
        let (mut depth, mut from, mut parts) = (0, open + 1, Vec::new());
        for (i, c) in word[open..].char_indices().map(|(i, c)| (open + i, c)) {
            match c {
                '{' => depth += 1,
                ',' if depth == 1 => {
                    parts.push(word[from..i].to_string());
                    from = i + 1;
                }
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        if parts.is_empty() {
                            break;
                        }
                        parts.push(word[from..i].to_string());
                        return Some((open, i, parts));
                    }
                }
                _ => {}
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cmds(src: &str) -> Vec<Cmd> {
        parse(src, Dialect::Posix).into_iter().filter_map(|i| if let Item::Cmd(c) = i { Some(c) } else { None }).collect()
    }

    fn words(src: &str) -> Vec<Vec<String>> {
        cmds(src).into_iter().map(|c| c.words).collect()
    }

    #[test]
    fn quotes_keep_words_together_and_operators_part_commands() {
        assert_eq!(words(r#"git commit -m "a; rm -rf ~/x" && echo 'b | c' | wc -l; ls # rm x"#), [
            vec!["git", "commit", "-m", "a; rm -rf ~/x"],
            vec!["echo", "b | c"],
            vec!["wc", "-l"],
            vec!["ls"],
        ]);
        let piped: Vec<bool> = cmds("a | b || c |& d").iter().map(|c| c.piped).collect();
        assert_eq!(piped, [false, true, false, true]);
        assert_eq!(words("r\\m -r\\\n f $'\\x72m' $'a\\'b'"), [["rm", "-r", "f", "rm", "a'b"]]);
    }

    #[test]
    fn redirections_are_not_words() {
        let all = cmds("make 2>&1 >out.txt 2>>'b c' < in &> all; echo x >&2");
        assert_eq!((all[0].words.join(" "), all[0].writes.clone()), ("make".into(), vec!["out.txt".to_string(), "b c".into(), "all".into()]));
        assert_eq!((all[1].words.join(" "), all[1].writes.len()), ("echo x".into(), 0));
    }

    #[test]
    fn the_text_of_a_here_document_is_no_command() {
        let all = cmds("cat > f <<'EOF' && ls\nrm -rf ~/x $(rm y)\nEOF\npwd");
        assert_eq!(all.iter().map(|c| c.words.join(" ")).collect::<Vec<_>>(), ["cat", "ls", "pwd"]);
        assert!(all.iter().all(|c| c.subs.is_empty()));
        assert!(all[0].input.is_some() && all[1].input.is_none());
        // Without quotes the shell runs what stands in `$(…)`.
        let all = cmds("cat <<-EOF\n\ta $(rm y)\n\tEOF\npwd");
        assert_eq!((all[0].subs.clone(), all[0].input.as_deref(), all[1].words.join(" ")), (vec!["rm y".to_string()], Some("\ta $(rm y)\n"), "pwd".into()));
        assert_eq!(cmds("sh <<< 'rm x'")[0].input.as_deref(), Some("rm x"));
    }

    #[test]
    fn substitutions_are_kept_for_themselves() {
        let all = cmds(r#"echo "$(cat "a)b" | wc)" `date` <(ls)"#);
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].subs, [r#"cat "a)b" | wc"#, "date", "ls"]);
        assert!(parse("(cd x; ls)", Dialect::Posix).starts_with(&[Item::Open]));
    }

    #[test]
    fn variables_hold_what_the_text_says() {
        let mut vars = Vars::default();
        vars.set("D", vec!["/a".into(), "/b".into()]);
        let of = |src: &str| vars.expand(&words(src)[0][1], &|_| None);
        assert_eq!(of("x $D/c"), ["/a/c", "/b/c"]);
        assert_eq!(of("x \"${D}\"'$D'"), ["/a$D", "/b$D"]);
        assert_eq!(of("x $E/c"), ["\0/c"]);
        assert_eq!(of("x ${E:-/z}/c"), ["/z/c", "\0/c"]);
        assert_eq!(of("x ${D%/*}"), ["\0"]);
        assert_eq!(of("x $(date)"), ["\0"]);
        assert_eq!(of("x 5$"), ["5$"]);
    }

    #[test]
    fn braces_become_words() {
        assert_eq!(braces("a/{b,c{1,2}}/d"), ["a/b/d", "a/c1/d", "a/c2/d"]);
        assert_eq!(braces("{x} y"), ["{x} y"]);
    }

    #[test]
    fn powershell_has_its_own_escapes() {
        let all = parse("Remove-Item -Recurse 'C:\\a b' `\n -Force; & 'x''y' @'\nrm $z\n'@", Dialect::PowerShell);
        let Item::Cmd(first) = &all[0] else { panic!() };
        assert_eq!(first.words, ["Remove-Item", "-Recurse", "C:\\a b", "-Force"]);
        let Item::Cmd(second) = &all[1] else { panic!() };
        assert_eq!(second.words[0], "x'y");
    }

    #[test]
    fn broken_text_never_panics() {
        for src in ["'", "\"", "$(", "`", "a \\", "<<", "<<EOF", "${", "$", "((", "))", "a <<'E\nx", "$'\\", "$'\\x", "ż`\\", "&>", "2>&"] {
            for dialect in [Dialect::Posix, Dialect::PowerShell] {
                for item in parse(src, dialect) {
                    if let Item::Cmd(cmd) = item {
                        cmd.words.iter().for_each(|w| drop(Vars::default().expand(w, &|_| None)));
                    }
                }
            }
        }
    }
}
