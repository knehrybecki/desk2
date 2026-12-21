//! `desk-serve` command line. Run over the owner's SSH by the Desk installer.
use desk_serve::{server, store, tmux::Tmux};
use std::process::{Command, Stdio};

fn usage() -> i32 {
    eprintln!("desk-serve version|init|start|stop|status|token|list|new NAME [CWD [CMD]]|kill NAME|run");
    2
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let dir = store::home();
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("runtime");
    let code = match args.first().map(String::as_str) {
        Some("version") => { println!("desk-serve {}", env!("CARGO_PKG_VERSION")); 0 }
        Some("init") => match store::ensure_token(&dir) { Ok(_) => 0, Err(e) => { eprintln!("init: {e}"); 1 } },
        Some("token") => match store::read_token(&dir) { Some(t) => { println!("{t}"); 0 } None => { eprintln!("brak tokenu"); 1 } },
        Some("status") => {
            let pid = store::read_pid(&dir).filter(|p| store::pid_alive(*p));
            match (pid, store::read_port(&dir)) {
                (Some(p), Some(port)) => { println!("{{\"running\":true,\"pid\":{p},\"port\":{port},\"version\":\"{}\"}}", env!("CARGO_PKG_VERSION")); 0 }
                _ => { println!("{{\"running\":false,\"version\":\"{}\"}}", env!("CARGO_PKG_VERSION")); 0 }
            }
        }
        Some("list") => {
            let list = rt.block_on(Tmux::from_env().list());
            println!("{}", serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()));
            0
        }
        Some("new") => match args.get(1) {
            Some(name) => match rt.block_on(Tmux::from_env().create(name, args.get(2).map(String::as_str), args.get(3).map(String::as_str))) {
                Ok(()) => { println!("{name}"); 0 }
                Err(e) => { eprintln!("{e}"); 1 }
            },
            None => usage(),
        },
        Some("kill") => match args.get(1) {
            Some(name) => match rt.block_on(Tmux::from_env().kill(name)) { Ok(()) => 0, Err(e) => { eprintln!("{e}"); 1 } },
            None => usage(),
        },
        Some("start") => start(&dir),
        Some("stop") => stop(&dir),
        Some("run") => run(&rt, &dir),
        _ => usage(),
    };
    std::process::exit(code);
}

/// Starts the server detached from the SSH session that called it, without sudo.
fn start(dir: &std::path::Path) -> i32 {
    if let Some(pid) = store::read_pid(dir).filter(|p| store::pid_alive(*p)) {
        println!("already running {pid}");
        return 0;
    }
    if let Err(e) = store::ensure_token(dir) { eprintln!("token: {e}"); return 1; }
    let exe = match std::env::current_exe() { Ok(e) => e, Err(e) => { eprintln!("exe: {e}"); return 1; } };
    let _ = std::fs::remove_file(dir.join("port"));
    use std::os::unix::process::CommandExt;
    let child = unsafe {
        Command::new(exe).arg("run").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .pre_exec(|| { libc::setsid(); Ok(()) }).spawn()
    };
    match child {
        Ok(_) => {
            for _ in 0..50 {
                if store::read_port(dir).is_some() { println!("started"); return 0; }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            eprintln!("serwer nie wystartował"); 1
        }
        Err(e) => { eprintln!("start: {e}"); 1 }
    }
}

fn stop(dir: &std::path::Path) -> i32 {
    if let Some(pid) = store::read_pid(dir).filter(|p| store::pid_alive(*p)) {
        unsafe { libc::kill(pid as i32, libc::SIGTERM); }
    }
    let _ = std::fs::remove_file(dir.join("pid"));
    let _ = std::fs::remove_file(dir.join("port"));
    0
}

fn run(rt: &tokio::runtime::Runtime, dir: &std::path::Path) -> i32 {
    let Ok(token) = store::ensure_token(dir) else { eprintln!("token"); return 1 };
    rt.block_on(async {
        let port: u16 = std::env::var("DESK_SERVE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(0);
        let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await else { eprintln!("bind"); return 1 };
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        let _ = store::write_pid(dir, std::process::id());
        let _ = store::write_port(dir, port);
        tokio::select! {
            _ = server::serve(listener, token, Tmux::from_env()) => {}
            _ = tokio::signal::ctrl_c() => {}
        }
        let _ = std::fs::remove_file(dir.join("port"));
        0
    })
}
