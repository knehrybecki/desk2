//! Which programs Desk keeps out of on Windows and Linux. macOS knows them by bundle identifier
//! (`computer::native::protected_app`); here there is only the name of the program file.

/// Password managers and the windows in which the system itself asks for a password or a consent.
const SECRETS: &[&str] = &[
    // `computer::native::keeps_secrets` adds 1Password, Bitwarden, KeePass, LastPass and Dashlane.
    "enpass", "proton pass", "protonpass", "proton-pass", "nordpass", "roboform", "keeperpassword", "authpass", "buttercup",
    "gnome-secrets", "seahorse", "kwallet", "gcr-prompter", "pinentry", "ssh-askpass", "ksshaskpass", "polkit", "lxqt-sudo",
    "credentialuibroker", "logonui", "lockapp", "winlogon", "securityhealth",
];
/// The same, for names too short to look for inside others.
const SECRETS_EXACT: &[&str] = &["consent", "secrets", "gksu", "kdesu"];
/// Terminals and settings of the system: read and pressed only by the person, as on macOS.
const CLOSED: &[&str] = &[
    "windowsterminal", "powershell", "conhost", "openconsole", "wezterm", "alacritty", "mintty", "terminal", "konsole", "ptyxis",
    "terminator", "tilix", "urxvt", "xterm", "kitty", "ghostty", "systemsettings", "gnome-control-c", "gnome-control-center",
];
const CLOSED_EXACT: &[&str] = &["cmd", "pwsh", "wt", "foot", "footclient", "kgx", "st", "regedit", "mmc", "control"];

fn known(name: &str, inside: &[&str], exact: &[&str]) -> bool {
    let name = name.trim().to_lowercase();
    inside.iter().any(|one| name.contains(one)) || exact.contains(&name.as_str())
}

pub(crate) fn keeps_secrets(name: &str) -> bool {
    crate::computer::native::keeps_secrets(name) || known(name, SECRETS, SECRETS_EXACT)
}

/// Any copy of Desk: its questions about consent are answered by the person only.
pub(crate) fn is_desk(name: &str) -> bool {
    known(name, &["desk 2", "desk2", "desk-2", "desk dev", "desk-dev"], &["desk"])
}

/// Quick commands and agent computer control do not read or press anything there.
pub(crate) fn closed(name: &str) -> bool {
    name.trim().is_empty() || keeps_secrets(name) || is_desk(name) || known(name, CLOSED, CLOSED_EXACT)
}

/// Before every click, key and text, whoever has asked for it.
pub(crate) fn may_touch(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err(tr!("Nie można ustalić aplikacji docelowej. Nic nie wykonano.", "Cannot determine the target application. Nothing was done.").into());
    }
    if is_desk(name) {
        return Err(tr!("Live nie może klikać ani wpisywać w oknach Desk.", "Live cannot click or type inside Desk windows.").into());
    }
    if keeps_secrets(name) {
        return Err(tr!(
            "To okno z hasłami albo z pytaniem systemu o zgodę. Desk go nie dotyka, zrób to samodzielnie.",
            "This window keeps passwords or asks for a consent of the system. Desk does not touch it, do it yourself."
        )
        .into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwords_consents_and_desk_itself_are_never_touched() {
        for name in ["1Password", "Bitwarden", "keepassxc", "Enpass", "CredentialUIBroker", "consent", "LogonUI", "polkit-gnome-au", "desk", "Desk 2", "desk-2", ""] {
            assert!(may_touch(name).is_err() && closed(name), "{name}");
        }
        // Dictation may write in a terminal; a quick command does not press there.
        for name in ["WindowsTerminal", "gnome-terminal-", "cmd", "SystemSettings"] {
            assert!(may_touch(name).is_ok() && closed(name), "{name}");
        }
        for name in ["notepad", "chrome", "AnyDesk", "gedit"] {
            assert!(may_touch(name).is_ok() && !closed(name), "{name}");
        }
    }
}
