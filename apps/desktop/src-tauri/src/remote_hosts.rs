//! User-owned SSH metadata and local network diagnostics. Keys are never read.
use crate::servers::{ServerHost, ServerInventory};
use serde::Serialize;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub fn validate(host: &ServerHost) -> Result<(), String> {
    let atom = |s: &str| {
        !s.is_empty()
            && s.len() <= 255
            && !s.starts_with('-')
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':'))
    };
    if !atom(&host.alias)
        || !host.host_name.as_deref().is_none_or(atom)
        || !host.user.as_deref().is_none_or(atom)
        || host.port == 0
    {
        return Err("Podaj poprawny host, użytkownika i port SSH.".into());
    }
    if host.proxy_jump.as_deref().is_some_and(|s| {
        s.is_empty()
            || s.len() > 2048
            || s.split(',')
                .any(|hop| hop.is_empty() || hop.starts_with('-'))
            || !s.chars().all(|c| {
                c.is_ascii_alphanumeric()
                    || matches!(c, '.' | '_' | '-' | ':' | '@' | ',' | '[' | ']')
            })
    }) {
        return Err("Nieprawidłowy skok SSH.".into());
    }
    if host
        .identity_file
        .as_deref()
        .is_some_and(|s| s.len() > 2048 || s.starts_with('-') || s.chars().any(|c| c.is_control()))
    {
        return Err("Nieprawidłowa ścieżka klucza.".into());
    }
    Ok(())
}
pub fn upsert(mut inventory: ServerInventory, host: ServerHost) -> Result<ServerInventory, String> {
    validate(&host)?;
    if inventory
        .hosts
        .iter()
        .any(|h| h.alias.eq_ignore_ascii_case(&host.alias))
    {
        return Err("Ten host jest już na liście.".into());
    }
    inventory.hosts.push(host);
    Ok(inventory)
}
pub fn args(host: &ServerHost, test: bool) -> Result<Vec<String>, String> {
    validate(host)?;
    let mut args = vec![
        "-o".into(),
        "ForwardAgent=no".into(),
        "-o".into(),
        "ClearAllForwardings=yes".into(),
        "-o".into(),
        format!("StrictHostKeyChecking={}", if test { "yes" } else { "ask" }),
        "-p".into(),
        host.port.to_string(),
    ];
    if test {
        args.extend([
            "-o".into(),
            "BatchMode=yes".into(),
            "-o".into(),
            "ConnectTimeout=5".into(),
        ]);
    }
    if let Some(user) = &host.user {
        args.extend(["-l".into(), user.clone()]);
    }
    if let Some(identity) = host.identity_file.as_ref().filter(|s| !s.is_empty()) {
        args.extend(["-i".into(), identity.clone()]);
    }
    if let Some(jump) = &host.proxy_jump {
        args.extend(["-J".into(), jump.clone()]);
    }
    args.push(host.host_name.clone().unwrap_or_else(|| host.alias.clone()));
    if test {
        args.push("true".into());
    }
    Ok(args)
}
pub fn terminal_command(host: &ServerHost) -> Result<String, String> {
    let args = args(host, false)?;
    let quote = |s: &str| {
        if cfg!(windows) {
            crate::agents::ps_quote(s)
        } else {
            crate::tmux::shell_quote(s)
        }
    };
    Ok(format!(
        "ssh {}",
        args.iter().map(|s| quote(s)).collect::<Vec<_>>().join(" ")
    ))
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub ok: bool,
    pub code: String,
}
pub fn check(host: &ServerHost) -> Result<Check, String> {
    check_with(Path::new("ssh"), host)
}
pub fn check_with(program: &Path, host: &ServerHost) -> Result<Check, String> {
    let mut child = Command::new(program)
        .args(args(host, true)?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Nie można uruchomić SSH.")?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) => {
                return Ok(Check {
                    ok: s.success(),
                    code: if s.success() {
                        "OK".into()
                    } else {
                        format!("SSH_EXIT_{}", s.code().unwrap_or(-1))
                    },
                })
            }
            Ok(None) if start.elapsed() < Duration::from_secs(8) => {
                std::thread::sleep(Duration::from_millis(25))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Ok(Check {
                    ok: false,
                    code: "SSH_TIMEOUT".into(),
                });
            }
        }
    }
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tailscale {
    pub state: String,
    pub name: Option<String>,
    pub addresses: Vec<String>,
}
pub fn parse_tailscale(raw: &str) -> Result<Tailscale, String> {
    let v: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| "Nieczytelna odpowiedź Tailscale.")?;
    Ok(Tailscale {
        state: v["BackendState"].as_str().unwrap_or("Unknown").into(),
        name: v["Self"]["DNSName"]
            .as_str()
            .map(|s| s.trim_end_matches('.').into()),
        addresses: v["TailscaleIPs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| s.as_str().map(Into::into))
            .collect(),
    })
}
pub fn tailscale_status() -> Result<Tailscale, String> {
    let bin = crate::agents::which(if cfg!(windows) {
        "tailscale.exe"
    } else {
        "tailscale"
    });
    let Some(bin) = bin else {
        return Ok(Tailscale {
            state: "NotInstalled".into(),
            name: None,
            addresses: vec![],
        });
    };
    let mut child = Command::new(bin)
        .args(["status", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Nie można uruchomić Tailscale.")?;
    // Drain concurrently, with a bound; otherwise a large peer list can fill stdout.
    let stdout = child.stdout.take().ok_or("Brak odpowiedzi Tailscale.")?;
    let reader = std::thread::spawn(move || {
        use std::io::Read;
        let mut data = String::new();
        stdout
            .take(1024 * 1024)
            .read_to_string(&mut data)
            .map(|_| data)
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) => {
                let raw = reader
                    .join()
                    .map_err(|_| "Błąd odczytu Tailscale.")?
                    .map_err(|_| "Błąd odczytu Tailscale.")?;
                if !s.success() {
                    return Err(format!("TAILSCALE_EXIT_{}", s.code().unwrap_or(-1)));
                }
                return parse_tailscale(&raw);
            }
            Ok(None) if started.elapsed() < Duration::from_secs(5) => {
                std::thread::sleep(Duration::from_millis(25))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return Err("TAILSCALE_TIMEOUT".into());
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn host() -> ServerHost {
        ServerHost {
            alias: "render".into(),
            host_name: Some("render.example.test".into()),
            user: Some("designer".into()),
            port: 2222,
            identity_file: Some("/test data/key".into()),
            proxy_jump: None,
            tags: vec![],
            services: vec![],
        }
    }
    #[test]
    fn added_host_is_persistent_server_inventory() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("servers.json");
        let inv = upsert(ServerInventory::default(), host()).unwrap();
        crate::servers::save_inventory(&path, &inv).unwrap();
        assert_eq!(
            crate::servers::load_inventory(&path).unwrap().hosts[0],
            host()
        );
        assert!(upsert(inv, host()).is_err());
    }
    #[test]
    fn ssh_uses_metadata_and_keeps_host_authentication() {
        let args = args(&host(), true).unwrap();
        assert!(args.contains(&"StrictHostKeyChecking=yes".into()));
        assert!(args.contains(&"BatchMode=yes".into()));
        assert!(args.contains(&"2222".into()));
        assert!(args.contains(&"designer".into()));
        assert_eq!(args.last().unwrap(), "true");
        assert!(terminal_command(&host())
            .unwrap()
            .contains("render.example.test"));
        let mut bad = host();
        bad.host_name = Some("-oProxyCommand=bad".into());
        assert!(validate(&bad).is_err());
    }
    #[test]
    fn tailscale_reports_observed_status_without_claiming_phone_reachability() {
        assert_eq!(
            parse_tailscale(r#"{"BackendState":"NeedsLogin","TailscaleIPs":[]}"#)
                .unwrap()
                .state,
            "NeedsLogin"
        );
        let s=parse_tailscale(r#"{"BackendState":"Running","Self":{"DNSName":"desk.example.ts.net."},"TailscaleIPs":["100.64.0.10"]}"#).unwrap();
        assert_eq!(s.name.as_deref(), Some("desk.example.ts.net"));
        assert_eq!(s.addresses.len(), 1);
    }
    #[test]
    fn imported_proxy_jump_is_kept_as_one_argument() {
        let mut h = host();
        h.proxy_jump = Some("jump@bastion.example.test:2200,next.example.test".into());
        let a = args(&h, false).unwrap();
        let i = a.iter().position(|v| v == "-J").unwrap();
        assert_eq!(a[i + 1], h.proxy_jump.unwrap());
    }
    #[cfg(unix)]
    #[test]
    fn connection_check_uses_only_the_supplied_fake_process() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let program = dir.path().join("fake-ssh");
        std::fs::write(&program, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(
            check_with(&program, &host()).unwrap(),
            Check {
                ok: true,
                code: "OK".into()
            }
        );
        std::fs::write(&program, "#!/bin/sh\nexit 17\n").unwrap();
        assert_eq!(
            check_with(&program, &host()).unwrap(),
            Check {
                ok: false,
                code: "SSH_EXIT_17".into()
            }
        );
    }
}
