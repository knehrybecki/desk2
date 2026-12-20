// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Claude Code calls desk itself for hooks and the status line on Windows
    // (see hooks::settings_json_exe); those runs never open a window.
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("--desk-hook") => desk_lib::hooks::run_hook(args.get(1).map_or("", String::as_str)),
        Some("--desk-statusline") => desk_lib::usage::run_statusline(),
        // Claude Code's Ctrl+G editor: rewrite the prompt (prompt_ai.rs).
        Some("--desk-prompt-editor") => desk_lib::prompt_ai::run(
            args.get(1).map_or("", String::as_str),
            args.get(2).map_or("", String::as_str),
        ),
        Some("--desk-browser-start") => {
            match desk_lib::agent_browser::cli_start(args.get(1).map(String::as_str)) {
                Ok(url) => println!("{url}"),
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(1);
                }
            }
        }
        Some("--desk-browser-mcp") => {
            match desk_lib::agent_browser::cli_mcp(args.get(1).map(String::as_str)) {
                Ok(code) if code == 0 => {}
                Ok(code) => std::process::exit(code),
                Err(e) => {
                    eprintln!("{e}");
                    std::process::exit(1);
                }
            }
        }
        _ => desk_lib::run(),
    }
}
