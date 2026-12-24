//! Which commands are heavy work: whole builds and whole test suites. One test file, a test picked by name, a watcher
//! or a dev server is not: agents run those all the time and must get their answer at once.

use super::Kind;

/// What a command is to the queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Heavy(Kind),
    /// `cargo run`: heavy only until the program it built starts.
    WhileCompiling,
    /// Tests, but only a few of them.
    Light,
}

/// The heavy work a shell command line starts, if any (the first, when there are more).
pub fn command(text: &str) -> Option<Kind> {
    in_shell(text, 0)
}

fn in_shell(text: &str, depth: u8) -> Option<Kind> {
    split(text).iter().find_map(|words| match words_verdict(words, depth)? {
        Verdict::Heavy(kind) => Some(kind),
        Verdict::WhileCompiling => Some(Kind::Build),
        Verdict::Light => None,
    })
}

/// The same for the arguments of a running process. Shells are not looked into: what they start has its own process.
pub fn process(args: &[String]) -> Option<Verdict> {
    // Vitest names its own process, and with it hides its arguments.
    if args.len() > 1 && program(&args[0]) == "node" && args[1].starts_with("(vitest") {
        return Some(Verdict::Heavy(Kind::Test));
    }
    if SHELLS.contains(&program(args.first()?).as_str()) {
        return None;
    }
    words_verdict(args, 0)
}

const SHELLS: &[&str] = &["sh", "bash", "zsh", "dash", "ksh", "fish"];

/// "/usr/bin/Cargo.exe" is cargo.
pub fn program(word: &str) -> String {
    crate::thermal::program_name(word)
}

/// The commands of a shell line as words: without quotes, redirections, comments and the text of here-documents.
fn split(text: &str) -> Vec<Vec<String>> {
    let mut all = Vec::new();
    let mut words: Vec<String> = Vec::new();
    let mut word: Option<String> = None;
    // Words that end the here-documents which begin on the next line.
    let mut ends: Vec<String> = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                if let Some(next) = chars.next().filter(|n| *n != '\n') {
                    word.get_or_insert_default().push(next);
                }
            }
            '\'' => {
                let w = word.get_or_insert_default();
                w.extend(chars.by_ref().take_while(|q| *q != '\''));
            }
            '"' => {
                let w = word.get_or_insert_default();
                while let Some(q) = chars.next() {
                    match q {
                        '"' => break,
                        '\\' => w.extend(chars.next()),
                        q => w.push(q),
                    }
                }
            }
            '#' if word.is_none() => while chars.next_if(|n| *n != '\n').is_some() {},
            '<' | '>' => {
                // "2>" is one sign.
                if word.as_ref().is_some_and(|w| !w.chars().all(|d| d.is_ascii_digit())) {
                    words.extend(word.take());
                }
                word = None;
                let here = c == '<' && chars.next_if_eq(&'<').is_some();
                while chars.next_if(|n| matches!(n, '<' | '>' | '&' | '|' | '-')).is_some() {}
                while chars.next_if(|n| matches!(n, ' ' | '\t')).is_some() {}
                let mut target = String::new();
                while let Some(n) = chars.next_if(|n| !n.is_whitespace() && !matches!(n, ';' | '|' | '&' | ')' | '<' | '>')) {
                    if !matches!(n, '\'' | '"' | '\\') {
                        target.push(n);
                    }
                }
                if here && !target.is_empty() {
                    ends.push(target);
                }
            }
            c if c.is_whitespace() || matches!(c, ';' | '|' | '&' | '(' | ')' | '`') => {
                words.extend(word.take());
                if !matches!(c, ' ' | '\t' | '\r') {
                    all.push(std::mem::take(&mut words));
                }
                if c == '\n' {
                    for end in ends.drain(..) {
                        loop {
                            let mut line = String::new();
                            let mut more = false;
                            for n in chars.by_ref() {
                                if n == '\n' {
                                    more = true;
                                    break;
                                }
                                line.push(n);
                            }
                            if !more || line.trim() == end {
                                break;
                            }
                        }
                    }
                }
            }
            c => word.get_or_insert_default().push(c),
        }
    }
    words.extend(word);
    all.push(words);
    all.retain(|w| !w.is_empty());
    all
}

/// Words that stand before a command and leave it what it is.
const BEFORE: &[&str] = &[
    "time", "nice", "env", "nohup", "command", "exec", "caffeinate", "sudo", "timeout", "gtimeout", "stdbuf", "setsid", "if", "then", "else",
    "elif", "while", "until", "do", "!", "{",
];

fn assignment(word: &str) -> bool {
    word.split_once('=').is_some_and(|(name, _)| {
        !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
    })
}

/// "30", "2.5", "10m": what `timeout` and `nice` take.
fn amount(word: &str) -> bool {
    let digits = word.strip_suffix(['s', 'm', 'h', 'd']).unwrap_or(word);
    digits.starts_with(|c: char| c.is_ascii_digit()) && digits.chars().all(|c| c.is_ascii_digit() || c == '.')
}

fn words_verdict(mut words: &[String], depth: u8) -> Option<Verdict> {
    // Also stops a line that calls itself again and again.
    if depth > 4 {
        return None;
    }
    let mut wrapped = false;
    loop {
        let first = words.first()?;
        if assignment(first) || (wrapped && (first.starts_with('-') || amount(first))) {
            words = &words[1..];
        } else if BEFORE.contains(&first.as_str()) {
            wrapped = true;
            words = &words[1..];
        } else {
            break;
        }
    }
    let (name, args) = (program(&words[0]), &words[1..]);
    let deeper = |rest: &[String]| words_verdict(rest, depth + 1);
    let asks = args.iter().take_while(|a| *a != "--").any(|a| matches!(a.as_str(), "--help" | "-h" | "--version" | "-V" | "--list" | "-list" | "-version"));
    if asks {
        return None;
    }
    match name.as_str() {
        n if SHELLS.contains(&n) => {
            let at = args.iter().position(|a| a.starts_with('-') && !a.starts_with("--") && a.ends_with('c'))?;
            in_shell(args.get(at + 1)?, depth + 1).map(Verdict::Heavy)
        }
        "eval" => in_shell(&args.join(" "), depth + 1).map(Verdict::Heavy),
        "npx" | "bunx" | "pnpx" => deeper(&args[plain(args, &["-p", "--package"])?..]),
        "pnpm" | "npm" | "yarn" | "bun" | "corepack" => package_script(&name, args, depth),
        "cargo" => cargo(args),
        "tauri" => args.iter().any(|a| a == "build").then_some(Verdict::Heavy(Kind::Build)),
        "xcodebuild" => {
            let has = |names: &[&str]| args.iter().any(|a| names.contains(&a.as_str()));
            if has(&["-showsdks", "-showBuildSettings", "-showdestinations", "-help"]) || args == ["clean"] {
                None
            } else if has(&["test", "test-without-building"]) {
                Some(tests(args.iter().any(|a| a.starts_with("-only-testing"))))
            } else {
                Some(Verdict::Heavy(Kind::Build))
            }
        }
        "swift" => match args.first()?.as_str() {
            "build" => Some(Verdict::Heavy(Kind::Build)),
            "test" => Some(tests(args.iter().any(|a| a == "--filter"))),
            _ => None,
        },
        "gradle" | "gradlew" => {
            let goals: Vec<String> = args.iter().filter(|a| !a.starts_with('-')).map(|a| a.to_lowercase()).collect();
            let any = |parts: &[&str]| goals.iter().any(|g| parts.iter().any(|p| g.contains(p)));
            if any(&["test", "check"]) {
                Some(tests(args.iter().any(|a| a == "--tests")))
            } else {
                any(&["assemble", "build", "bundle", "install", "compile"]).then_some(Verdict::Heavy(Kind::Build))
            }
        }
        "go" => (args.first()? == "test").then(|| tests(!args.iter().any(|a| a.ends_with("...")))),
        "vitest" => match args.first().map(String::as_str) {
            Some("watch" | "dev" | "list" | "init" | "bench") => None,
            _ => script_tests(args),
        },
        "jest" | "mocha" | "ava" | "pytest" | "py.test" | "tox" | "rspec" | "phpunit" | "ctest" => script_tests(args),
        "playwright" => (args.first()? == "test").then(|| script_tests(args)).flatten(),
        "cypress" => (args.first()? == "run").then(|| script_tests(args)).flatten(),
        "uv" | "poetry" | "pipenv" | "rye" => (args.first()? == "run").then(|| deeper(&args[1..])).flatten(),
        n if n.starts_with("python") => (args.first()? == "-m").then(|| deeper(&args[1..])).flatten(),
        "turbo" | "nx" => {
            let runs = |name: &str| args.iter().any(|a| a == name || a.starts_with(&format!("{name}:")) || a.ends_with(&format!(":{name}")));
            if runs("test") { Some(tests(false)) } else { runs("build").then_some(Verdict::Heavy(Kind::Build)) }
        }
        "vite" | "next" | "nuxt" | "astro" | "webpack" | "rollup" | "ng" => (args.first()? == "build" && !watches(args)).then_some(Verdict::Heavy(Kind::Build)),
        "cmake" => args.iter().any(|a| a == "--build").then_some(Verdict::Heavy(Kind::Build)),
        "ninja" => Some(Verdict::Heavy(Kind::Build)),
        "node" => {
            let at = args.iter().position(|a| !a.starts_with('-'))?;
            let mut rest = args[at..].to_vec();
            rest[0] = script_name(&rest[0])?;
            deeper(&rest)
        }
        _ => None,
    }
}

/// The tool behind a script that node runs: ".../node_modules/vitest/vitest.mjs" is vitest.
fn script_name(path: &str) -> Option<String> {
    let path = path.replace('\\', "/");
    if let Some((_, name)) = path.rsplit_once("/.bin/") {
        return Some(name.into());
    }
    let (_, rest) = path.rsplit_once("node_modules/")?;
    let mut parts = rest.split('/');
    let first = parts.next()?;
    Some(match first {
        "@playwright" => "playwright".into(),
        "@tauri-apps" => "tauri".into(),
        "jest-cli" => "jest".into(),
        // The package managers and npx carry on with their own arguments.
        "npm" if rest.contains("npx") => "npx".into(),
        name => name.into(),
    })
}

fn tests(few: bool) -> Verdict {
    if few { Verdict::Light } else { Verdict::Heavy(Kind::Test) }
}

fn watches(args: &[String]) -> bool {
    args.iter().any(|a| matches!(a.as_str(), "--watch" | "-w" | "--watchAll" | "--ui"))
}

/// So many files are a suite again.
const FEW_FILES: usize = 5;

fn script_tests(args: &[String]) -> Option<Verdict> {
    if watches(args) {
        return None;
    }
    const BY_NAME: &[&str] = &["-t", "--testNamePattern", "-k", "-g", "--grep", "--spec"];
    const TAKE_A_FILE: &[&str] = &["--config", "-c", "--root", "--rootDir", "--project", "-p", "--outputFile", "--setupFiles"];
    let named = args.iter().any(|a| BY_NAME.contains(&a.split('=').next().unwrap_or(a)));
    let files = args
        .iter()
        .enumerate()
        .filter(|(i, a)| !a.starts_with('-') && is_code_file(a) && !i.checked_sub(1).is_some_and(|b| TAKE_A_FILE.contains(&args[b].as_str())))
        .count();
    Some(tests(named || (1..=FEW_FILES).contains(&files)))
}

/// "src/cart.test.ts", "tests/test_a.py::test_b", "e2e/a.spec.ts:12".
fn is_code_file(word: &str) -> bool {
    let word = word.split("::").next().unwrap_or(word);
    let word = word.trim_end_matches(|c: char| c.is_ascii_digit() || c == ':');
    const ENDS: &[&str] = &[".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", ".py", ".rb", ".php", ".vue", ".svelte"];
    !word.contains('*') && ENDS.iter().any(|end| word.ends_with(end))
}

/// Where the first word starts that is neither a flag nor the value of one of `with_value`.
fn plain(args: &[String], with_value: &[&str]) -> Option<usize> {
    let mut i = 0;
    while let Some(a) = args.get(i) {
        if !a.starts_with('-') && !a.starts_with('+') {
            return Some(i);
        }
        i += if with_value.contains(&a.as_str()) { 2 } else { 1 };
    }
    None
}

fn package_script(manager: &str, args: &[String], depth: u8) -> Option<Verdict> {
    const WITH_VALUE: &[&str] = &["-F", "--filter", "-C", "--dir", "--prefix", "-w", "--workspace", "--cwd"];
    // pnpm's -w means the root of the workspace and takes nothing.
    let with_value: Vec<&str> = WITH_VALUE.iter().copied().filter(|f| *f != "-w" || manager == "npm").collect();
    let at = plain(args, &with_value)?;
    let (word, rest) = (args[at].as_str(), &args[at + 1..]);
    match word {
        "exec" | "dlx" | "x" => words_verdict(&rest[plain(rest, &["-p", "--package"])?..], depth + 1),
        "pnpm" | "npm" | "yarn" => package_script(word, rest, depth + 1),
        "run" | "run-script" => {
            let at = plain(rest, &with_value)?;
            script(&rest[at], &rest[at + 1..])
        }
        "test" | "t" | "tst" => script("test", rest),
        // npm runs a script only with `run`; the others also run programs of the project by name.
        _ if manager == "npm" => None,
        _ => script(word, rest).or_else(|| words_verdict(&args[at..], depth + 1)),
    }
}

/// A script of package.json, by its name alone.
fn script(name: &str, args: &[String]) -> Option<Verdict> {
    let is = |what: &str| name == what || name.strip_prefix(what).is_some_and(|rest| rest.starts_with([':', '-', '.']));
    if name.contains("watch") || name.contains("dev") || watches(args) {
        None
    } else if is("test") || name.ends_with(":test") {
        script_tests(args)
    } else {
        is("build").then_some(Verdict::Heavy(Kind::Build))
    }
}

fn cargo(args: &[String]) -> Option<Verdict> {
    let at = plain(args, &["--config", "-Z", "--color", "-C"])?;
    let rest = &args[at + 1..];
    match args[at].as_str() {
        "build" | "b" | "check" | "c" | "clippy" | "doc" | "d" | "bench" | "rustc" | "install" | "fix" => Some(Verdict::Heavy(Kind::Build)),
        "run" | "r" => Some(Verdict::WhileCompiling),
        "tauri" => rest.iter().any(|a| a == "build").then_some(Verdict::Heavy(Kind::Build)),
        "test" | "t" | "nextest" | "llvm-cov" => {
            if rest.iter().any(|a| a == "--no-run") {
                return Some(Verdict::Heavy(Kind::Build));
            }
            let rest = if args[at] == "nextest" { rest.get(1..).unwrap_or_default() } else { rest };
            const WITH_VALUE: &[&str] = &[
                "-p", "--package", "--exclude", "-F", "--features", "-j", "--jobs", "--manifest-path", "--target", "--target-dir", "--profile", "--bin",
                "--example", "--bench", "--color", "--message-format", "--config", "-Z", "--test-threads", "--partition", "--retries",
            ];
            let (own, after) = rest.split_at(rest.iter().position(|a| a == "--").unwrap_or(rest.len()));
            let few = own.iter().any(|a| a == "--test" || a == "-E") || plain(own, WITH_VALUE).is_some() || plain(after.get(1..).unwrap_or_default(), &["--test-threads", "--skip"]).is_some();
            Some(tests(few))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_whole_builds_and_suites_from_the_rest() {
        let (build, test) = (Some(Kind::Build), Some(Kind::Test));
        for (line, want) in [
            ("cargo build", build),
            ("cd app && RUST_LOG=1 cargo +nightly clippy --all-targets 2>&1 | tail -20", build),
            ("cargo run --release", build),
            ("cargo test --no-run", build),
            ("pnpm -F web build", build),
            ("npm run build:prod", build),
            ("pnpm tauri build", build),
            ("./gradlew :app:assembleDebug", build),
            ("xcodebuild -scheme App build", build),
            ("time nice -n 10 cargo check -j 4", build),
            ("cargo test", test),
            ("cargo test --lib -p shop -j 4", test),
            ("cargo test -- --test-threads 2", test),
            ("cargo nextest run", test),
            ("pnpm test", test),
            ("pnpm test orders", test),
            ("npm t", test),
            ("yarn test:unit --run", test),
            ("npx vitest run --config vitest.config.ts", test),
            ("pnpm exec playwright test", test),
            ("timeout 600 python3 -m pytest -q", test),
            ("uv run pytest", test),
            ("go test ./...", test),
            ("bash -lc 'cd x; pnpm run test'", test),
            ("if true; then\n  pnpm test\nfi", test),
            // Quick ones and what is no work at all.
            ("cargo test heavy::", None),
            ("cargo test --test api", None),
            ("cargo test --lib -- parses", None),
            ("pnpm test src/cart.test.ts", None),
            ("pnpm --filter @desk2/desktop test src/lib/work.test.ts", None),
            ("pnpm -F @desk2/desktop exec vitest run src/components/WorkPanel.test.tsx", None),
            ("npx vitest run src/a.test.ts src/b.test.ts", None),
            ("pnpm vitest run -t 'adds one'", None),
            ("pytest tests/test_a.py::test_b", None),
            ("pnpm typecheck", None),
            ("pnpm -F @desk2/desktop typecheck", None),
            ("npx tsc --noEmit", None),
            ("tsc -p packages/protocol/tsconfig.json", None),
            ("pnpm check --list", None),
            ("pnpm test --watch", None),
            ("vitest watch", None),
            ("pnpm dev", None),
            ("pnpm tauri dev", None),
            ("cargo --version", None),
            ("cargo test --help", None),
            ("cargo fmt", None),
            ("npm install", None),
            ("npm test-results", None),
            ("git commit -m 'cargo build is faster; pnpm test too'", None),
            ("echo cargo build", None),
            ("rg 'pnpm test' docs # cargo test", None),
            ("cat > run.sh <<'EOF'\ncargo build\npnpm test\nEOF\nls", None),
            ("test -f a && echo b", None),
            ("", None),
        ] {
            assert_eq!(command(line), want, "{line}");
        }
        // After a here-document the line goes on.
        assert_eq!(command("cat <<EOF > a\nx\nEOF\ncargo build"), build);
        assert_eq!(command(&"sh -c ".repeat(50)), None);
    }

    #[test]
    fn knows_running_programs_by_their_arguments() {
        let args = |line: &str| line.split_whitespace().map(String::from).collect::<Vec<_>>();
        for (line, want) in [
            ("/Users/me/.cargo/bin/cargo test", Some(Verdict::Heavy(Kind::Test))),
            ("cargo run", Some(Verdict::WhileCompiling)),
            ("node (vitest)", Some(Verdict::Heavy(Kind::Test))),
            ("node (vitest 3)", Some(Verdict::Heavy(Kind::Test))),
            ("node /w/node_modules/vitest/vitest.mjs run", Some(Verdict::Heavy(Kind::Test))),
            ("node /w/node_modules/.bin/vitest run a.test.ts", Some(Verdict::Light)),
            ("node --max-old-space-size=4096 /w/node_modules/vite/bin/vite.js build", Some(Verdict::Heavy(Kind::Build))),
            ("node /w/node_modules/.bin/../vite/bin/vite.js", None),
            ("node server.js", None),
            // The shell of an agent: what it starts has its own row.
            ("/bin/zsh -c cargo test", None),
        ] {
            assert_eq!(process(&args(line)), want, "{line}");
        }
    }
}
