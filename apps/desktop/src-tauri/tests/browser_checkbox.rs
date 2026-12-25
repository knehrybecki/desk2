//! Checkboxes and radios with styled hidden controls, wide rows, and inline help buttons ("?").
//!
//! Reproduces the Google Play Console "Data safety" row pattern on a small local page in real WebKit:
//! - styled hidden `<input type="checkbox">` (opacity: 0) with a help icon button inside the label,
//! - custom `<material-checkbox>` row (`cursor: pointer`) wrapping an inner `role="checkbox"` and a
//!   sibling label containing a Material-icon help button (`help`),
//! - styled radio button with a help icon in its label,
//! - a non-toggling checkbox where `click` must explicitly report that the state did not change.

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn main() {
    if std::env::var_os(mac::PORT).is_some() {
        mac::app();
    } else {
        mac::run();
    }
}

#[cfg(target_os = "macos")]
mod mac {
    use desk_lib::{browser_tool, native_browser as pages, preview::Bounds};
    use serde_json::{Value, json};
    use std::io::{BufRead, BufReader, Write};
    use std::net::{TcpListener, TcpStream};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    use tauri::window::WindowBuilder;
    use tauri::AppHandle;

    pub const PORT: &str = "DESK_CHECKBOX_TEST_PORT";
    /// Only stops a test that hangs. A small machine with three cores needs over 30 seconds for all the steps.
    const PATIENCE: Duration = Duration::from_secs(180);

    fn page_html() -> String {
        r#"<!doctype html>
<meta charset="utf-8">
<title>Data types</title>
<style>
  body { margin: 0; padding: 20px; font-family: sans-serif; width: 760px; }
  .row {
    display: flex;
    align-items: center;
    width: 720px;
    padding: 10px 8px;
    cursor: pointer;
    box-sizing: border-box;
    border-bottom: 1px solid #ddd;
  }
  .mdc-box {
    position: relative;
    width: 24px;
    height: 24px;
    margin-right: 12px;
    flex: 0 0 24px;
  }
  .mdc-box input {
    position: absolute;
    inset: 0;
    width: 24px;
    height: 24px;
    opacity: 0;
    margin: 0;
    cursor: pointer;
  }
  .mdc-bg {
    width: 20px;
    height: 20px;
    border: 2px solid #555;
    border-radius: 3px;
    pointer-events: none;
  }
  .wide-label {
    display: flex;
    align-items: center;
    flex: 1;
    gap: 8px;
  }
  .label-text {
    width: 300px;
    display: inline-block;
  }
  .help-btn {
    border: none;
    background: #eee;
    border-radius: 50%;
    width: 44px;
    height: 28px;
    cursor: pointer;
  }
  material-checkbox {
    display: flex;
    align-items: center;
    width: 720px;
    padding: 10px 8px;
    cursor: pointer;
    box-sizing: border-box;
    border-bottom: 1px solid #ddd;
  }
  .acx-icon {
    width: 24px;
    height: 24px;
    margin-right: 12px;
    border: 2px solid #555;
    border-radius: 3px;
    flex: 0 0 24px;
  }
  .acx-content {
    display: flex;
    align-items: center;
    flex: 1;
    gap: 8px;
  }
  .async-cb {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 360px;
    padding: 8px;
    margin-top: 6px;
    border: 1px solid #ccc;
    cursor: pointer;
  }
  .inner-box {
    display: inline-block;
    width: 18px;
    height: 18px;
    border: 2px solid #555;
  }
  .inner-label {
    display: inline-block;
    flex: 1;
  }
  .material-icons {
    font-size: 14px;
  }
</style>

<button id="start" type="button">Start</button>

<!-- Pattern 1: styled hidden <input type="checkbox"> (opacity:0) + wide <label> with help button right in the middle -->
<div class="row">
  <div class="mdc-box">
    <input id="cb-audio" type="checkbox">
    <div class="mdc-bg"></div>
  </div>
  <label class="wide-label" for="cb-audio">
    <span class="label-text">Nagrania głosu lub dźwięku</span>
    <button id="help-audio" class="help-btn" type="button" aria-label="Pomoc">
      <span class="material-icons" aria-hidden="true">help</span>
    </button>
  </label>
</div>

<!-- Pattern 2: Angular ACX style <material-checkbox> (cursor:pointer) wrapping inner role="checkbox" + sibling text with icon button (no aria-hidden), click-only handler (no keydown) -->
<material-checkbox id="mc-loc">
  <div id="cb-loc" class="acx-icon" role="checkbox" aria-checked="false" tabindex="0"></div>
  <div class="acx-content">
    <span class="label-text">Lokalizacja przybliżona</span>
    <span id="help-loc" class="help-btn" role="button" tabindex="0" aria-label="Informacje">
      <i class="material-icons">help</i>
    </span>
  </div>
</material-checkbox>

<!-- Pattern 2b: styled hidden <input type="checkbox"> (opacity:0) WITHOUT <label for>, using aria-labelledby with help icon inside -->
<div class="row">
  <div class="mdc-box">
    <input id="cb-diag" type="checkbox" aria-labelledby="lbl-diag">
    <div class="mdc-bg"></div>
  </div>
  <div id="lbl-diag" class="wide-label">
    <span class="label-text">Dane diagnostyczne</span>
    <button id="help-diag" class="help-btn" type="button" aria-label="Pomoc dla diagnostyki">
      <span class="material-icons">help</span>
    </button>
  </div>
</div>

<!-- Pattern 3: styled hidden <input type="radio"> with help button in label -->
<div class="row">
  <div class="mdc-box">
    <input id="rd-collect" type="radio" name="collect" value="yes">
    <div class="mdc-bg"></div>
  </div>
  <label class="wide-label" for="rd-collect">
    <span class="label-text">Dane zbierane</span>
    <button id="help-collect" class="help-btn" type="button" aria-label="Pomoc dla zbierania">
      <span class="material-icons" aria-hidden="true">help</span>
    </button>
  </label>
</div>

<!-- Pattern 4: checkbox whose handler refuses to toggle (state does not change) -->
<div id="cb-locked" class="acx-icon" role="checkbox" aria-checked="false" tabindex="0" aria-label="Pole zablokowane"></div>

<!-- Pattern 5: role="checkbox" with inner elements updating aria-checked via queueMicrotask -->
<div id="cb-micro" class="async-cb" role="checkbox" aria-checked="false" tabindex="0">
  <span class="inner-box"></span>
  <span class="inner-label">Zgoda microtask</span>
</div>

<!-- Pattern 6: role="checkbox" with inner elements updating aria-checked via setTimeout(~100ms) -->
<div id="cb-delay" class="async-cb" role="checkbox" aria-checked="false" tabindex="0">
  <span class="inner-box"></span>
  <span class="inner-label">Zgoda opozniona</span>
</div>

<!-- Pattern 7: role="checkbox" with own Space keyup handler (no preventDefault) updating asynchronously -->
<div id="cb-space-own" class="async-cb" role="checkbox" aria-checked="false" tabindex="0">
  <span class="inner-box"></span>
  <span class="inner-label">Wlasna spacja</span>
</div>

<pre id="counts"></pre>
<pre id="log"></pre>
<script>
  const log = [];
  const mark = (s) => { log.push(s); document.getElementById('log').textContent = log.join(','); };

  document.getElementById('help-audio').addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    mark('help-audio');
  });
  document.getElementById('help-loc').addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    mark('help-loc');
  });
  document.getElementById('help-collect').addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    mark('help-collect');
  });
  document.getElementById('help-diag').addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    mark('help-diag');
  });

  // Angular ACX material-checkbox toggles on click (tests Space fallback on role="checkbox" without custom keydown).
  const cbLoc = document.getElementById('cb-loc');
  const toggleLoc = () => {
    const next = cbLoc.getAttribute('aria-checked') !== 'true';
    cbLoc.setAttribute('aria-checked', String(next));
    mark('loc:' + next);
  };
  cbLoc.addEventListener('click', (e) => { e.stopPropagation(); toggleLoc(); });
  document.getElementById('cb-audio').addEventListener('change', (e) => mark('audio:' + e.target.checked));
  document.getElementById('cb-diag').addEventListener('change', (e) => mark('diag:' + e.target.checked));
  document.getElementById('rd-collect').addEventListener('change', (e) => mark('collect:' + e.target.checked));
  document.getElementById('cb-locked').addEventListener('click', () => mark('locked:ignored'));

  const counts = { micro: 0, delay: 0, spaceOwn: 0 };
  const showCounts = () => {
    document.getElementById('counts').textContent =
      `micro=${counts.micro},delay=${counts.delay},spaceOwn=${counts.spaceOwn}`;
  };
  showCounts();

  const flipAria = (el) => {
    el.setAttribute('aria-checked', String(el.getAttribute('aria-checked') !== 'true'));
  };

  // Pattern 5: queueMicrotask on click and on Space keydown (without preventDefault)
  const cbMicro = document.getElementById('cb-micro');
  const scheduleMicro = () => {
    counts.micro += 1;
    showCounts();
    queueMicrotask(() => flipAria(cbMicro));
  };
  cbMicro.addEventListener('click', scheduleMicro);
  cbMicro.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.code === 'Space') scheduleMicro();
  });

  // Pattern 6: setTimeout(100ms) on click and on Space keydown (without preventDefault)
  const cbDelay = document.getElementById('cb-delay');
  const scheduleDelay = () => {
    counts.delay += 1;
    showCounts();
    setTimeout(() => flipAria(cbDelay), 100);
  };
  cbDelay.addEventListener('click', scheduleDelay);
  cbDelay.addEventListener('keydown', (e) => {
    if (e.key === ' ' || e.code === 'Space') scheduleDelay();
  });

  // Pattern 7: sync click + own Space keyup handler (without preventDefault) updating via setTimeout(80ms)
  const cbSpaceOwn = document.getElementById('cb-space-own');
  cbSpaceOwn.addEventListener('click', () => {
    counts.spaceOwn += 1;
    showCounts();
    flipAria(cbSpaceOwn);
  });
  cbSpaceOwn.addEventListener('keyup', (e) => {
    if (e.key === ' ' || e.code === 'Space') {
      counts.spaceOwn += 1;
      showCounts();
      setTimeout(() => flipAria(cbSpaceOwn), 80);
    }
  });
</script>"#
        .to_string()
    }

    /// Buttons whose names the safety brake reads before a step presses them.
    const BUTTONS: &str = r##"<!doctype html><meta charset="utf-8"><title>Buttons</title>
<button aria-label="Next step"><span>Buy now</span></button>
<a href="https://example.com/help">Delete guide</a>
<a href="#" role="button">Close account</a>
<form onsubmit="return false"><input placeholder="Amount"><input type="submit" value="Pay"></form>
<form onsubmit="return false"><input placeholder="Words"><button>Search</button></form>
<textarea placeholder="Note"></textarea>
<div role="link" onclick="document.title = 'opened'">Buy one of our many sofas and get a second one for free today</div>
<form onsubmit="document.title = 'bought'; return false"><input placeholder="Reason" oninput="this.form.buy.disabled = false"><button name="buy" disabled>Buy it</button><button>Look</button></form>
<form onsubmit="document.title = 'ordered'; return false"><input placeholder="Street" oninput="this.form.order.disabled = false"><button name="order" disabled>Order it</button></form>
<form onsubmit="return false"><input placeholder="Card"><input type="image" title="Go on" alt="Pay now"></form>"##;

    fn answer(mut stream: TcpStream) {
        let mut lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok);
        let asked = lines.next().unwrap_or_default();
        if asked.contains("/never") {
            // Until the browser gives up.
            lines.for_each(drop);
            return;
        }
        let buttons = asked.contains("/buttons");
        let body = if buttons { BUTTONS.to_string() } else { page_html() };
        let _ = write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
    }

    fn step(app: &AppHandle, chat: &str, args: Value) -> String {
        let checked = browser_tool::pressed(app, chat, &args).unwrap_or_else(|e| panic!("browser_tool {args} was not looked at: {e}"));
        browser_tool::run(app, chat, &args, &checked)
            .unwrap_or_else(|e| panic!("browser_tool {args} failed: {e}"))["text"]
            .as_str()
            .unwrap_or("")
            .to_string()
    }

    fn check(failures: &mut Vec<String>, cond: bool, msg: impl Into<String>) {
        let msg = msg.into();
        if cond {
            println!("PASS {msg}");
        } else {
            println!("FAIL {msg}");
            failures.push(msg);
        }
    }

    fn line_with<'a>(text: &'a str, needle: &str) -> Option<&'a str> {
        text.lines().find(|l| l.contains(needle))
    }

    fn ref_of(line: &str) -> String {
        line.split('[').nth(1).and_then(|s| s.split(']').next()).unwrap_or("").to_string()
    }

    pub fn app() {
        let port: u16 = std::env::var(PORT).unwrap().parse().unwrap();
        let url = format!("http://127.0.0.1:{port}/types");
        let mut app = tauri::Builder::default()
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);

        WindowBuilder::new(&app, "main")
            .position(-898.0, 200.0)
            .inner_size(900.0, 700.0)
            .decorations(false)
            .focused(false)
            .build()
            .unwrap();

        let handle = app.handle().clone();
        std::thread::spawn(move || {
            let mut failures = Vec::new();
            let bot = "bot:cb-test";
            pages::stand(&handle, Some(Bounds { x: 0.0, y: 0.0, width: 900.0, height: 700.0 }));
            pages::native_browser_select_session(handle.clone(), bot.into(), None).unwrap();

            let snap = step(&handle, bot, json!({ "action": "open", "url": url }));
            println!("--- SNAPSHOT ---\n{snap}\n----------------");

            // 1. Snapshot & find: Pattern 1 (hidden input checkbox + label with help icon)
            let audio_line = line_with(&snap, "Nagrania głosu lub dźwięku");
            check(
                &mut failures,
                audio_line.is_some_and(|l| l.contains("checkbox \"Nagrania głosu lub dźwięku\"") && l.contains("not checked") && !l.contains("help")),
                format!("snapshot pattern 1 (styled input checkbox): {audio_line:?}"),
            );
            let find_audio = step(&handle, bot, json!({ "action": "find", "text": "Nagrania" }));
            check(
                &mut failures,
                find_audio.contains("checkbox \"Nagrania głosu lub dźwięku\"") && find_audio.contains("not checked") && !find_audio.contains("help"),
                format!("find pattern 1: {find_audio}"),
            );

            // 2. Snapshot & find: Pattern 2 (material-checkbox cursor:pointer wrapping inner role="checkbox" + sibling text with help icon)
            let loc_line = line_with(&snap, "Lokalizacja przybliżona");
            check(
                &mut failures,
                loc_line.is_some_and(|l| l.contains("checkbox \"Lokalizacja przybliżona\"") && l.contains("not checked") && !l.contains("help")),
                format!("snapshot pattern 2 (material-checkbox role=checkbox): {loc_line:?}"),
            );
            let find_loc = step(&handle, bot, json!({ "action": "find", "text": "Lokalizacja" }));
            check(
                &mut failures,
                find_loc.contains("checkbox \"Lokalizacja przybliżona\"") && find_loc.contains("not checked") && !find_loc.contains("help"),
                format!("find pattern 2: {find_loc}"),
            );

            // 2b. Snapshot & find & click: Pattern 2b (hidden input checkbox with aria-labelledby, no <label>)
            let diag_line = line_with(&snap, "Dane diagnostyczne");
            check(
                &mut failures,
                diag_line.is_some_and(|l| l.contains("checkbox \"Dane diagnostyczne\"") && l.contains("not checked") && !l.contains("help")),
                format!("snapshot pattern 2b (hidden input with aria-labelledby): {diag_line:?}"),
            );
            if let Some(line) = diag_line {
                let r = ref_of(line);
                let out1 = step(&handle, bot, json!({ "action": "click", "ref": r }));
                check(&mut failures, out1.contains("Now checked"), format!("click pattern 2b checks it: {out1}"));
                let out2 = step(&handle, bot, json!({ "action": "click", "ref": r }));
                check(&mut failures, out2.contains("Now not checked"), format!("second click pattern 2b unchecks it: {out2}"));
            }

            // 3. Snapshot: Pattern 3 (styled radio with help icon)
            let radio_line = line_with(&snap, "Dane zbierane");
            check(
                &mut failures,
                radio_line.is_some_and(|l| l.contains("radio \"Dane zbierane\"") && l.contains("not checked") && !l.contains("help")),
                format!("snapshot pattern 3 (styled radio): {radio_line:?}"),
            );

            // 4. Click toggles Pattern 1, reports new state, does NOT trigger help button
            if let Some(line) = audio_line {
                let r = ref_of(line);
                let out1 = step(&handle, bot, json!({ "action": "click", "ref": r }));
                check(&mut failures, out1.contains("Now checked"), format!("click pattern 1 checks it: {out1}"));
                let out2 = step(&handle, bot, json!({ "action": "click", "ref": r }));
                check(&mut failures, out2.contains("Now not checked"), format!("second click pattern 1 unchecks it: {out2}"));
            }

            // 5. Click toggles Pattern 2, reports new state, does NOT trigger help button
            if let Some(line) = loc_line {
                let r = ref_of(line);
                let out1 = step(&handle, bot, json!({ "action": "click", "ref": r }));
                check(&mut failures, out1.contains("Now checked"), format!("click pattern 2 checks it: {out1}"));
                let out2 = step(&handle, bot, json!({ "action": "click", "ref": r }));
                check(&mut failures, out2.contains("Now not checked"), format!("second click pattern 2 unchecks it: {out2}"));
            }

            // 6. Click toggles Pattern 3 (radio)
            if let Some(line) = radio_line {
                let r = ref_of(line);
                let out = step(&handle, bot, json!({ "action": "click", "ref": r }));
                check(&mut failures, out.contains("Now checked"), format!("click pattern 3 radio checks it: {out}"));
            }

            // 7. Click on non-toggling checkbox explicitly says state did not change
            let locked_line = line_with(&snap, "Pole zablokowane");
            if let Some(line) = locked_line {
                let r = ref_of(line);
                let out = step(&handle, bot, json!({ "action": "click", "ref": r }));
                check(
                    &mut failures,
                    out.contains("did not change") && out.contains("still not checked"),
                    format!("click non-toggling checkbox says state did not change: {out}"),
                );
            } else {
                check(&mut failures, false, "locked checkbox missing from snapshot");
            }

            // 8. Tab from Start button lands on Pattern 1 checkbox (does NOT jump straight to help button), Space toggles it
            step(&handle, bot, json!({ "action": "click", "text": "Start" }));
            let after_tab1 = step(&handle, bot, json!({ "action": "press", "key": "Tab" }));
            let snap_tab1 = step(&handle, bot, json!({ "action": "snapshot" }));
            let audio_focused = line_with(&snap_tab1, "Nagrania głosu lub dźwięku").is_some_and(|l| l.contains("focused"));
            check(&mut failures, audio_focused, format!("Tab from Start lands on pattern 1 checkbox (after_tab={after_tab1}):\n{snap_tab1}"));
            let space1 = step(&handle, bot, json!({ "action": "press", "key": "Space" }));
            let snap_sp1 = step(&handle, bot, json!({ "action": "snapshot" }));
            let audio_checked_by_space = line_with(&snap_sp1, "Nagrania głosu lub dźwięku").is_some_and(|l| l.contains("checked") && !l.contains("not checked"));
            check(&mut failures, audio_checked_by_space, format!("Space toggles pattern 1 checkbox ({space1}):\n{snap_sp1}"));

            // 9. Next Tab goes to help button, next Tab lands on Pattern 2 checkbox, Space toggles it
            step(&handle, bot, json!({ "action": "press", "key": "Tab" }));
            step(&handle, bot, json!({ "action": "press", "key": "Tab" }));
            let snap_tab2 = step(&handle, bot, json!({ "action": "snapshot" }));
            let loc_focused = line_with(&snap_tab2, "Lokalizacja przybliżona").is_some_and(|l| l.contains("focused"));
            check(&mut failures, loc_focused, format!("Tab lands on pattern 2 checkbox:\n{snap_tab2}"));
            let space2 = step(&handle, bot, json!({ "action": "press", "key": "Space" }));
            let snap_sp2 = step(&handle, bot, json!({ "action": "snapshot" }));
            let loc_checked_by_space = line_with(&snap_sp2, "Lokalizacja przybliżona").is_some_and(|l| l.contains("checked") && !l.contains("not checked"));
            check(&mut failures, loc_checked_by_space, format!("Space toggles pattern 2 checkbox ({space2}):\n{snap_sp2}"));

            // 10. Help buttons were NEVER accidentally clicked during checkbox clicks
            let page_text = step(&handle, bot, json!({ "action": "read" }));
            check(
                &mut failures,
                !page_text.contains("help-audio") && !page_text.contains("help-loc") && !page_text.contains("help-diag") && !page_text.contains("help-collect"),
                format!("help buttons were never accidentally clicked: {page_text}"),
            );

            // 11. Async ARIA checkboxes (queueMicrotask, setTimeout 100ms, own Space without preventDefault):
            // each must toggle EXACTLY ONCE on 1 click and EXACTLY ONCE on 1 Space (2 toggles total each).
            let snap_async = step(&handle, bot, json!({ "action": "snapshot" }));
            for (label, key_name) in [
                ("Zgoda microtask", "micro"),
                ("Zgoda opozniona", "delay"),
                ("Wlasna spacja", "spaceOwn"),
            ] {
                let line = line_with(&snap_async, label);
                check(&mut failures, line.is_some(), format!("async checkbox present: {label}"));
                if let Some(line) = line {
                    let r = ref_of(line);
                    let click_out = step(&handle, bot, json!({ "action": "click", "ref": r }));
                    check(
                        &mut failures,
                        click_out.contains("Now checked") && !click_out.contains("did not change"),
                        format!("async {label}: click reports Now checked: {click_out}"),
                    );
                    let after_click_text = step(&handle, bot, json!({ "action": "read" }));
                    check(
                        &mut failures,
                        after_click_text.contains(&format!("{key_name}=1")),
                        format!("async {label}: exactly 1 toggle after click ({key_name}=1): {after_click_text}"),
                    );
                    let space_out = step(&handle, bot, json!({ "action": "press", "key": "Space" }));
                    check(
                        &mut failures,
                        space_out.contains("now not checked") && !space_out.contains("did not change"),
                        format!("async {label}: Space reports now not checked: {space_out}"),
                    );
                    let after_space_text = step(&handle, bot, json!({ "action": "read" }));
                    check(
                        &mut failures,
                        after_space_text.contains(&format!("{key_name}=2")),
                        format!("async {label}: exactly 1 toggle after Space ({key_name}=2 total): {after_space_text}"),
                    );
                    let snap_end = step(&handle, bot, json!({ "action": "snapshot" }));
                    let end_ok = line_with(&snap_end, label).is_some_and(|l| l.contains("not checked"));
                    check(&mut failures, end_ok, format!("async {label}: final state is not checked"));
                }
            }

            // 12. The safety brake knows the button of a step by all its names, before anything is pressed.
            let snap = step(&handle, bot, json!({ "action": "open", "url": format!("http://127.0.0.1:{port}/buttons") }));
            let field = |label: &str| ref_of(line_with(&snap, label).unwrap_or(""));
            let pressed = |args: Value| browser_tool::pressed(&handle, bot, &args).map(|found| found.names);
            for (args, names) in [
                (json!({ "action": "click", "text": "Next step" }), "Next step\nBuy now"),
                (json!({ "action": "click", "text": "Delete guide" }), ""),
                (json!({ "action": "click", "text": "Close account" }), "Close account"),
                (json!({ "action": "type", "ref": field("Amount"), "text": "12", "submit": true }), "Pay"),
                (json!({ "action": "type", "ref": field("Amount"), "text": "12" }), ""),
                (json!({ "action": "type", "ref": field("Words"), "text": "Pay", "submit": true }), "Search"),
                (json!({ "action": "type", "ref": field("Note"), "text": "Pay", "submit": true }), ""),
                (json!({ "action": "scroll", "to": "down" }), ""),
                (json!({ "action": "click", "text": "Buy one of our many sofas" }), ""),
                (json!({ "action": "type", "ref": field("Reason"), "text": "x", "submit": true }), "Look"),
                (json!({ "action": "type", "ref": field("Street"), "text": "x", "submit": true }), "Order it"),
                (json!({ "action": "type", "ref": field("Card"), "text": "x", "submit": true }), "Go on\nPay now"),
            ] {
                let found = pressed(args.clone());
                check(&mut failures, found.as_deref() == Ok(names), format!("the button of {args}: {found:?}"));
            }
            step(&handle, bot, json!({ "action": "type", "ref": field("Amount"), "text": "12" }));
            let entered = pressed(json!({ "action": "press", "key": "Enter" }));
            check(&mut failures, entered.as_deref() == Ok("Pay"), format!("Enter in a form presses its button: {entered:?}"));

            // 13. Only the button that was looked at is pressed, and only on the page it was seen on.
            let title = || step(&handle, bot, json!({ "action": "tabs" }));
            let close = json!({ "action": "click", "text": "Close account" });
            let refused = |seen: &browser_tool::Checked| browser_tool::run(&handle, bot, &close, seen).is_err_and(|e| e.contains("not pressed"));
            check(&mut failures, refused(&browser_tool::Checked::default()), "a button nobody looked at stays");
            let other = browser_tool::pressed(&handle, bot, &json!({ "action": "click", "text": "Next step" })).unwrap();
            check(&mut failures, refused(&other), "a look at one button does not press another");
            let before = browser_tool::pressed(&handle, bot, &close).unwrap();
            step(&handle, bot, json!({ "action": "reload" }));
            check(&mut failures, refused(&before), "a look at the page before does not press the same button on the next one");
            let snap = step(&handle, bot, json!({ "action": "snapshot" }));
            let field = |label: &str| ref_of(line_with(&snap, label).unwrap_or(""));
            let reason = json!({ "action": "type", "ref": field("Reason"), "text": "x", "submit": true });
            let seen = browser_tool::pressed(&handle, bot, &reason).unwrap();
            let woken = browser_tool::run(&handle, bot, &reason, &seen);
            check(
                &mut failures,
                woken.as_ref().is_err_and(|e| e.contains("not pressed")) && !title().contains("bought"),
                format!("typing woke up another button, so Enter does not press it: {woken:?} {}", title()),
            );
            step(&handle, bot, json!({ "action": "type", "ref": field("Street"), "text": "x", "submit": true }));
            check(&mut failures, title().contains("ordered"), format!("the button that typing wakes up is known before: {}", title()));

            // 14. While the tab is on its way to another address, the page on it says where it is.
            let tabs = title();
            let tab = line_with(&tabs, "you are here").and_then(|l| l.split(" (").next()).unwrap_or("");
            pages::native_browser_navigate(handle.clone(), tab.into(), format!("http://localhost:{port}/never")).unwrap();
            check(&mut failures, title().contains("/never"), "the tab has the new address already");
            let seen = browser_tool::pressed(&handle, bot, &close).unwrap();
            check(
                &mut failures,
                seen.address == format!("http://127.0.0.1:{port}/buttons") && seen.names == "Close account",
                format!("the address is the one of the page with the button: {seen:?}"),
            );

            println!("DONE failures={}", failures.len());
            handle.exit(if failures.is_empty() { 0 } else { 1 });
        });

        app.run(|_, _| {});
    }

    pub fn run() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in server.incoming().flatten() {
                std::thread::spawn(move || answer(stream));
            }
        });

        let home = tempfile::tempdir().unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .env(PORT, port.to_string())
            .env("CFFIXED_USER_HOME", home.path())
            .env("HOME", home.path())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();

        let out = child.stdout.take().unwrap();
        let reader = std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                eprintln!("  {line}");
            }
        });

        let start = Instant::now();
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if start.elapsed() > PATIENCE {
                let _ = child.kill();
                let _ = child.wait();
                panic!("browser_checkbox test timed out after {PATIENCE:?}");
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let _ = reader.join();
        assert!(status.success(), "browser_checkbox test failed (status: {status})");
    }
}
