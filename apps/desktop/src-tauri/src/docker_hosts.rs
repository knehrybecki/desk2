//! Servers of the Docker screen: a name and an address (`ssh://` or `tcp://`)
//! kept in `docker-hosts.json`. The address becomes an argument of the `docker`
//! CLI and, over SSH, of `ssh`, so only a narrow set of characters is allowed.
//! Desk keeps no passwords and never reads keys.

use crate::docker::{DockerError, Engine, with_store_lock, write_atomic};
use serde::{Deserialize, Serialize};
use std::path::Path;

const HOSTS_FILE: &str = "docker-hosts.json";
const MAX_NAME_CHARS: usize = 80;

/// A server that the owner added to the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerHost {
    pub id: String,
    pub name: String,
    pub url: String,
}

/// The saved servers. A damaged file is kept as `.json.bak`; one that cannot be
/// read is an error, so that a later save does not replace it with a shorter list.
pub fn load(data_dir: &Path) -> Result<Vec<DockerHost>, DockerError> {
    let path = data_dir.join(HOSTS_FILE);
    let failed = |e: std::io::Error| DockerError::Other(format!("{}: {e}", path.display()));
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(failed(e)),
    };
    match serde_json::from_slice(&bytes) {
        Ok(hosts) => Ok(hosts),
        Err(_) => {
            std::fs::rename(&path, path.with_extension("json.bak")).map_err(failed)?;
            Ok(Vec::new())
        }
    }
}

/// Adds a server, or changes the one with `id`.
pub fn save(
    data_dir: &Path,
    id: Option<&str>,
    name: &str,
    url: &str,
) -> Result<DockerHost, DockerError> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > MAX_NAME_CHARS
        || name.chars().any(char::is_control)
    {
        return Err(DockerError::Other(tr!(
            "Podaj nazwę serwera, najwyżej 80 znaków.".to_string(),
            "Give the server a name of at most 80 characters.".to_string()
        )));
    }
    let host = DockerHost {
        id: id.map_or_else(|| format!("{:016x}", rand::random::<u64>()), str::to_string),
        name: name.to_string(),
        url: validate_url(url)?.to_string(),
    };
    with_store_lock(data_dir, HOSTS_FILE, || {
        let mut hosts = load(data_dir)?;
        match hosts.iter().position(|h| h.id == host.id) {
            Some(at) => hosts[at] = host.clone(),
            None if id.is_none() => hosts.push(host.clone()),
            None => return Err(unknown()),
        }
        store(data_dir, &hosts)
    })?;
    Ok(host)
}

/// Takes a server off the list. Nothing changes on the server itself.
pub fn remove(data_dir: &Path, id: &str) -> Result<(), DockerError> {
    with_store_lock(data_dir, HOSTS_FILE, || {
        let mut hosts = load(data_dir)?;
        hosts.retain(|h| h.id != id);
        store(data_dir, &hosts)
    })
}

/// The engine of a saved server; `None` is this computer. An unknown id is an
/// error and never falls back to the local Docker.
pub fn engine(data_dir: &Path, id: Option<&str>) -> Result<Engine, DockerError> {
    let Some(id) = id else {
        return Ok(Engine::default());
    };
    let host = load(data_dir)?
        .into_iter()
        .find(|h| h.id == id)
        .ok_or_else(unknown)?;
    Engine::remote(&host.url)
}

/// Accepts `ssh://[user@]host[:port]` and `tcp://host:port`, nothing more.
pub fn validate_url(url: &str) -> Result<&str, DockerError> {
    if is_valid_url(url) {
        Ok(url)
    } else {
        Err(DockerError::Other(tr!(
            format!("Nieprawidłowy adres serwera: {url}"),
            format!("Invalid server address: {url}")
        )))
    }
}

/// The name or IP address of the server, ready for a web address.
pub fn host_part(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let rest = rest.rsplit_once('@').map_or(rest, |(_, rest)| rest);
    split_port(rest).0
}

fn is_valid_url(url: &str) -> bool {
    let (rest, port_needed) = if let Some(rest) = url.strip_prefix("ssh://") {
        match rest.split_once('@') {
            Some((user, rest)) if is_word(user, b"._-") => (rest, false),
            Some(_) => return false,
            None => (rest, false),
        }
    } else if let Some(rest) = url.strip_prefix("tcp://") {
        (rest, true)
    } else {
        return false;
    };
    let (host, port) = split_port(rest);
    let host_ok = match host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        Some(ip) => ip.parse::<std::net::Ipv6Addr>().is_ok(),
        None => is_word(host, b".-"),
    };
    let port_ok = match port {
        Some(port) => {
            port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok_and(|p| p > 0)
        }
        None => !port_needed,
    };
    host_ok && port_ok
}

/// A leading `-` would be read as an option by `ssh`.
fn is_word(text: &str, more: &[u8]) -> bool {
    !text.is_empty()
        && !text.starts_with('-')
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || more.contains(&b))
}

fn split_port(rest: &str) -> (&str, Option<&str>) {
    match rest.rsplit_once(':') {
        Some((host, port)) if !port.contains(']') => (host, Some(port)),
        _ => (rest, None),
    }
}

fn store(data_dir: &Path, hosts: &[DockerHost]) -> Result<(), DockerError> {
    let text = serde_json::to_string_pretty(hosts)
        .map_err(|e| DockerError::Other(format!("serialize docker hosts: {e}")))?;
    write_atomic(&data_dir.join(HOSTS_FILE), text.as_bytes())
}

fn unknown() -> DockerError {
    DockerError::Other(tr!(
        "Tego serwera nie ma już na liście.".to_string(),
        "This server is no longer on the list.".to_string()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_cannot_carry_options_or_shell_code() {
        for url in [
            "ssh://deploy@192.0.2.10",
            "ssh://serwer",
            "ssh://deploy@example.test:2222",
            "tcp://192.0.2.20:2375",
            "tcp://[2001:db8::1]:2375",
        ] {
            assert!(validate_url(url).is_ok(), "{url}");
        }
        for url in [
            "",
            "192.0.2.10",
            "unix:///var/run/docker.sock",
            "ssh://-oProxyCommand=touch",
            "ssh://-l@serwer",
            "ssh://deploy@-serwer",
            "ssh://deploy:haslo@serwer",
            "ssh://a@b@serwer",
            "ssh://serwer/sciezka",
            "ssh://serwer;id",
            "ssh://$(id)",
            "ssh://serwer x",
            "tcp://192.0.2.20",
            "tcp://192.0.2.20:0",
            "tcp://192.0.2.20:+80",
            "tcp://192.0.2.20:70000",
            "tcp://[zz]:2375",
        ] {
            assert!(validate_url(url).is_err(), "{url}");
        }
        assert_eq!(host_part("ssh://deploy@example.test:2222"), "example.test");
        assert_eq!(host_part("ssh://serwer"), "serwer");
        assert_eq!(host_part("tcp://[2001:db8::1]:2375"), "[2001:db8::1]");
    }

    #[test]
    fn a_missing_server_never_becomes_this_computer_and_a_damaged_list_is_kept() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let first = save(dir, None, " Produkcja ", "ssh://deploy@192.0.2.10").unwrap();
        let second = save(dir, None, "Testowy", "tcp://192.0.2.20:2375").unwrap();
        assert_eq!(first.name, "Produkcja");
        save(dir, Some(&first.id), "Nowa", "ssh://192.0.2.11").unwrap();
        assert_eq!(load(dir).unwrap()[0].url, "ssh://192.0.2.11");

        remove(dir, &first.id).unwrap();
        assert_eq!(load(dir).unwrap(), vec![second.clone()]);
        assert!(engine(dir, Some(&first.id)).is_err());
        assert!(save(dir, Some(&first.id), "Nowa", "ssh://192.0.2.11").is_err());
        assert_eq!(engine(dir, None).unwrap(), Engine::default());
        assert_ne!(engine(dir, Some(&second.id)).unwrap(), Engine::default());

        let path = dir.join(HOSTS_FILE);
        std::fs::write(&path, "{broken").unwrap();
        assert!(load(dir).unwrap().is_empty());
        assert_eq!(
            std::fs::read_to_string(path.with_extension("json.bak")).unwrap(),
            "{broken"
        );
    }
}
