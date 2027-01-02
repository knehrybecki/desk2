//! Sensitive data filters, password field detection, forbidden programs, browser origin extraction,
//! key classification and in-memory buffer wiping for recording and replay (Etap 2).
//!
//! Pure and platform-independent so every security rule is unit-tested without a screen.
use super::target::Site;
use crate::screen::{keys, quick::judge::norm};
use std::sync::atomic::{Ordering, compiler_fence};

/// Password-like prefixes (normalized) in Polish and English.
const SECRET_PREFIXES: &[&str] = &["hasl", "password", "passwd", "passphrase", "sekret", "secret"];
/// Whole normalized words that name a secret field without catching innocent words like "opinia" or "alpine".
const SECRET_WORDS: &[&str] = &[
    "pin", "cvv", "cvc", "cvv2", "cvc2", "csc", "cvn", "pwd", "otp", "2fa", "mfa", "totp", "token",
];
/// Multi-word normalized phrases that name a secret/verification field.
const SECRET_PHRASES: &[&str] = &[
    "kod z sms",
    "kod sms",
    "sms code",
    "kod pin",
    "pin code",
    "numer pin",
    "kod weryfikacyjny",
    "verification code",
    "kod jednorazowy",
    "one time code",
    "kod autoryzacyjny",
    "auth code",
    "kod bezpieczenstwa",
    "security code",
    "klucz api",
    "api key",
    "klucz prywatny",
    "private key",
];

/// Rule 4: field names that mean a password, PIN, CVV, SMS code or token even if the program
/// did not mark the control as secure.
pub(crate) fn is_password_field_name(names: &[String]) -> bool {
    names.iter().any(|raw| {
        let text = norm(raw);
        if text.is_empty() {
            return false;
        }
        let padded = format!(" {text} ");
        if SECRET_PHRASES.iter().any(|phrase| padded.contains(&format!(" {phrase} "))) {
            return true;
        }
        text.split(' ').any(|word| {
            SECRET_WORDS.contains(&word) || SECRET_PREFIXES.iter().any(|prefix| word.starts_with(prefix))
        })
    })
}

/// Rule 5: checks whether a field's value contains a payment card number (Luhn),
/// an IBAN / Polish 26-digit NRB (ISO 7064 Mod 97-10), or a PESEL (valid date + checksum).
pub(crate) fn contains_sensitive_data(text: &str) -> bool {
    has_card_number(text) || has_iban(text) || has_pesel(text)
}

/// Customer PII field labels (normalized) whose default values are always cleared when saving
/// an agent browser trace so customer personal data never leaks into `replays/<id>.json`.
const CUSTOMER_PII_WORDS: &[&str] = &[
    "odbiorca",
    "klient",
    "klienta",
    "nazwisko",
    "imie",
    "kontrahent",
    "telefon",
    "tel",
    "komorka",
    "email",
    "mail",
    "nip",
    "pesel",
    "ulica",
    "adres",
    "recipient",
    "customer",
    "surname",
    "phone",
    "mobile",
    "street",
    "address",
];

const CUSTOMER_PII_PHRASES: &[&str] = &[
    "imie i nazwisko",
    "dane klienta",
    "dane odbiorcy",
    "adres email",
    "adres e mail",
    "e mail",
    "nr telefonu",
    "numer telefonu",
    "kod pocztowy",
    "adres dostawy",
    "adres zamieszkania",
    "full name",
    "first name",
    "last name",
    "phone number",
    "email address",
    "shipping address",
    "billing address",
    "postal code",
    "zip code",
];

/// Returns true when the control label clearly names a customer personal-data field.
pub(crate) fn is_customer_pii_field_name(names: &[String]) -> bool {
    names.iter().any(|raw| {
        let text = norm(raw);
        if text.is_empty() {
            return false;
        }
        let padded = format!(" {text} ");
        if CUSTOMER_PII_PHRASES.iter().any(|phrase| padded.contains(&format!(" {phrase} "))) {
            return true;
        }
        text.split(' ').any(|word| CUSTOMER_PII_WORDS.contains(&word))
    })
}

/// Checks whether `text` contains an e-mail address, phone number, Polish NIP (checksum-verified),
/// or financial/PESEL sensitive data.
pub(crate) fn contains_customer_pii(text: &str) -> bool {
    contains_sensitive_data(text) || has_email(text) || has_nip(text) || has_phone_number(text)
}

pub(crate) fn has_email(text: &str) -> bool {
    for token in text.split(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | '<' | '>' | '(' | ')' | '"' | '\'')) {
        let Some((local, domain)) = token.split_once('@') else { continue };
        if local.is_empty() || domain.len() < 4 || domain.contains('@') {
            continue;
        }
        if !local.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'%' | b'+' | b'-')) {
            continue;
        }
        let Some((host, tld)) = domain.rsplit_once('.') else { continue };
        if !host.is_empty()
            && tld.len() >= 2
            && tld.bytes().all(|b| b.is_ascii_alphabetic())
            && host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        {
            return true;
        }
    }
    false
}

/// Validates a 10-digit Polish NIP tax identifier (weights `[6, 5, 7, 2, 3, 4, 5, 6, 7]`, mod 11).
pub(crate) fn valid_nip(digits: &[u8]) -> bool {
    if digits.len() != 10 || digits.iter().all(|&d| d == 0) {
        return false;
    }
    const WEIGHTS: [u32; 9] = [6, 5, 7, 2, 3, 4, 5, 6, 7];
    let sum: u32 = digits[..9].iter().zip(WEIGHTS).map(|(&d, w)| u32::from(d) * w).sum();
    let check = sum % 11;
    check != 10 && check == u32::from(digits[9])
}

fn has_nip(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let starts_pl = i + 2 < bytes.len()
            && bytes[i].eq_ignore_ascii_case(&b'p')
            && bytes[i + 1].eq_ignore_ascii_case(&b'l')
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric());
        let start_digits = if starts_pl {
            let mut k = i + 2;
            while k < bytes.len() && matches!(bytes[k], b' ' | b'-') {
                k += 1;
            }
            if k < bytes.len() && bytes[k].is_ascii_digit() { Some(k) } else { None }
        } else if bytes[i].is_ascii_digit() && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric()) {
            Some(i)
        } else {
            None
        };
        if let Some(mut j) = start_digits {
            let mut digits = Vec::with_capacity(11);
            while j < bytes.len() {
                if bytes[j].is_ascii_digit() {
                    digits.push(bytes[j] - b'0');
                    j += 1;
                } else if matches!(bytes[j], b'-' | b' ') && j + 1 < bytes.len() && bytes[j + 1].is_ascii_digit() {
                    j += 1;
                } else {
                    break;
                }
            }
            let bounded = j == bytes.len() || !bytes[j].is_ascii_alphanumeric();
            if bounded && digits.len() == 10 && valid_nip(&digits) {
                return true;
            }
            i = j.max(i + 1);
            continue;
        }
        i += 1;
    }
    false
}

/// Detects Polish/international phone numbers (9..=13 digits with optional `+` and phone separators),
/// while ignoring dates like `2027-01-02` and `02.01.2027`.
pub(crate) fn has_phone_number(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let starts = (bytes[i] == b'+' && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit())
            || (bytes[i].is_ascii_digit() && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric()));
        if !starts {
            i += 1;
            continue;
        }
        let has_plus = bytes[i] == b'+';
        let mut j = if has_plus { i + 1 } else { i };
        let mut digits = 0usize;
        let mut has_dot = false;
        while j < bytes.len() {
            if bytes[j].is_ascii_digit() {
                digits += 1;
                j += 1;
            } else if matches!(bytes[j], b' ' | b'-' | b'(' | b')') {
                j += 1;
            } else if bytes[j] == b'.' {
                has_dot = true;
                break;
            } else {
                break;
            }
        }
        let bounded = j == bytes.len() || !bytes[j].is_ascii_alphanumeric();
        if bounded && !has_dot && ((has_plus && (9..=15).contains(&digits)) || (!has_plus && digits == 9)) {
            return true;
        }
        i = j.max(i + 1);
    }
    false
}

/// Luhn checksum for a sequence of ASCII digits (13..=19 digits, not all zero).
pub(crate) fn valid_luhn(digits: &[u8]) -> bool {
    if !(13..=19).contains(&digits.len()) || digits.iter().all(|&d| d == 0) {
        return false;
    }
    let mut sum = 0u32;
    let mut double = false;
    for &d in digits.iter().rev() {
        let mut n = u32::from(d);
        if double {
            n *= 2;
            if n > 9 {
                n -= 9;
            }
        }
        sum += n;
        double = !double;
    }
    sum % 10 == 0
}

fn has_card_number(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        // Do not start inside an alphanumeric token such as a hex hash or tracking ID.
        if i > 0 && bytes[i - 1].is_ascii_alphanumeric() {
            while i < bytes.len() && bytes[i].is_ascii_alphanumeric() {
                i += 1;
            }
            continue;
        }
        let mut digits = Vec::with_capacity(20);
        let mut j = i;
        while j < bytes.len() {
            if bytes[j].is_ascii_digit() {
                digits.push(bytes[j] - b'0');
                j += 1;
            } else if matches!(bytes[j], b' ' | b'-')
                && j + 1 < bytes.len()
                && bytes[j + 1].is_ascii_digit()
            {
                j += 1;
            } else {
                break;
            }
        }
        let bounded = j == bytes.len() || !bytes[j].is_ascii_alphanumeric();
        if bounded && valid_luhn(&digits) {
            return true;
        }
        i = j.max(i + 1);
    }
    false
}

/// ISO 7064 Mod 97-10 check on an already stripped uppercase IBAN (2 letters + 2 digits + 11..=30 alnum).
pub(crate) fn valid_iban_raw(clean: &str) -> bool {
    let b = clean.as_bytes();
    if !(15..=34).contains(&b.len()) {
        return false;
    }
    if !b[0].is_ascii_uppercase() || !b[1].is_ascii_uppercase() || !b[2].is_ascii_digit() || !b[3].is_ascii_digit() {
        return false;
    }
    if !b[4..].iter().all(u8::is_ascii_alphanumeric) {
        return false;
    }
    let mut rem = 0u32;
    for &ch in b[4..].iter().chain(&b[..4]) {
        if ch.is_ascii_digit() {
            rem = (rem * 10 + u32::from(ch - b'0')) % 97;
        } else if ch.is_ascii_uppercase() {
            let val = u32::from(ch - b'A') + 10;
            rem = (rem * 100 + val) % 97;
        } else {
            return false;
        }
    }
    rem == 1
}

fn has_iban(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let starts_iban = i + 4 <= bytes.len()
            && bytes[i].is_ascii_alphabetic()
            && bytes[i + 1].is_ascii_alphabetic()
            && bytes[i + 2].is_ascii_digit()
            && bytes[i + 3].is_ascii_digit()
            && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric());
        if starts_iban {
            let mut clean = String::with_capacity(34);
            let mut j = i;
            while j < bytes.len() {
                if bytes[j].is_ascii_alphanumeric() {
                    clean.push(bytes[j].to_ascii_uppercase() as char);
                    j += 1;
                } else if matches!(bytes[j], b' ' | b'-')
                    && j + 1 < bytes.len()
                    && bytes[j + 1].is_ascii_alphanumeric()
                {
                    j += 1;
                } else {
                    break;
                }
            }
            if valid_iban_raw(&clean) {
                return true;
            }
            i = j.max(i + 1);
            continue;
        }
        // Polish 26-digit NRB (domestic account number without "PL" prefix).
        if bytes[i].is_ascii_digit() && (i == 0 || !bytes[i - 1].is_ascii_alphanumeric()) {
            let mut digits = String::with_capacity(28);
            digits.push_str("PL");
            let mut j = i;
            while j < bytes.len() {
                if bytes[j].is_ascii_digit() {
                    digits.push(bytes[j] as char);
                    j += 1;
                } else if matches!(bytes[j], b' ' | b'-')
                    && j + 1 < bytes.len()
                    && bytes[j + 1].is_ascii_digit()
                {
                    j += 1;
                } else {
                    break;
                }
            }
            let bounded = j == bytes.len() || !bytes[j].is_ascii_alphanumeric();
            if bounded && digits.len() == 28 && valid_iban_raw(&digits) {
                return true;
            }
            i = j.max(i + 1);
            continue;
        }
        i += 1;
    }
    false
}

/// Validates an 11-digit Polish PESEL (date encoding + weighted checksum).
pub(crate) fn valid_pesel(digits: &[u8]) -> bool {
    if digits.len() != 11 {
        return false;
    }
    let yy = u32::from(digits[0]) * 10 + u32::from(digits[1]);
    let mm_raw = u32::from(digits[2]) * 10 + u32::from(digits[3]);
    let dd = u32::from(digits[4]) * 10 + u32::from(digits[5]);
    let (century, month) = match mm_raw {
        1..=12 => (1900, mm_raw),
        21..=32 => (2000, mm_raw - 20),
        41..=52 => (2100, mm_raw - 40),
        61..=72 => (2200, mm_raw - 60),
        81..=92 => (1800, mm_raw - 80),
        _ => return false,
    };
    let year = century + yy;
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if leap { 29 } else { 28 },
        _ => return false,
    };
    if dd == 0 || dd > max_day {
        return false;
    }
    const WEIGHTS: [u8; 10] = [1, 3, 7, 9, 1, 3, 7, 9, 1, 3];
    let sum: u32 = digits[..10].iter().zip(WEIGHTS).map(|(&d, w)| u32::from(d) * u32::from(w)).sum();
    let check = (10 - (sum % 10)) % 10;
    check == u32::from(digits[10])
}

fn has_pesel(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if !bytes[i].is_ascii_digit() {
            i += 1;
            continue;
        }
        let start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        let prev_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
        let next_ok = i == bytes.len() || !bytes[i].is_ascii_alphanumeric();
        if prev_ok && next_ok && i - start == 11 {
            let digits: Vec<u8> = bytes[start..i].iter().map(|&b| b - b'0').collect();
            if valid_pesel(&digits) {
                return true;
            }
        }
    }
    false
}

/// Additional macOS bundle identifiers / fragments forbidden during recording and replay (Rule 6):
/// password managers, system consent/auth dialogs, terminals, and Desk itself.
const FORBIDDEN_BUNDLE_FRAGMENTS: &[&str] = &[
    "enpass",
    "protonpass",
    "proton.pass",
    "nordpass",
    "roboform",
    "keeper",
    "authpass",
    "buttercup",
    "strongbox",
    "macpass",
    "alacritty",
    "kitty",
    "wezterm",
    "ghostty",
    "warp-stable",
    "dev.warp.warp",
    "co.zeit.hyper",
    "org.tabby",
    "com.raphaelamorim.rio",
];

const FORBIDDEN_BUNDLES_EXACT: &[&str] = &[
    "com.apple.coreservicesuiagent",
    "com.apple.usernotificationcenter",
    "com.apple.localauthentication",
    "com.apple.authtrampoline",
    "com.apple.systemsettings",
    "com.apple.systempreferences",
    "com.apple.screensaver",
    "com.apple.loginwindow",
    "com.apple.terminal",
    "com.googlecode.iterm2",
    "local.desk2.app",
    "local.desk2.app.dev",
    "local.desk.app",
];

/// Rule 6: password managers, system consent/auth windows, terminals, and Desk itself are skipped.
pub(crate) fn is_forbidden_app(bundle_id: &str, app_name: &str) -> bool {
    let id = bundle_id.trim().to_ascii_lowercase();
    let name = app_name.trim();
    if id.is_empty() && name.is_empty() {
        return true;
    }
    if !id.is_empty() {
        if crate::computer::native::protected_app(&id) {
            return true;
        }
        if FORBIDDEN_BUNDLES_EXACT.contains(&id.as_str())
            || FORBIDDEN_BUNDLE_FRAGMENTS.iter().any(|frag| id.contains(frag))
        {
            return true;
        }
    }
    if !name.is_empty() && crate::screen::programs::closed(name) {
        return true;
    }
    false
}

/// Extracts scheme + host (+ non-default port) from a browser-supplied URL (`AXDocument` or `AXURL`).
/// Never keeps path, query, fragment or credentials. Anything invalid or non-http(s) yields `Site::Unknown`.
pub(crate) fn site_from_url(raw: &str) -> Site {
    let Ok(url) = url::Url::parse(raw.trim()) else {
        return Site::Unknown;
    };
    if !matches!(url.scheme(), "http" | "https") {
        return Site::Unknown;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Site::Unknown;
    }
    let Some(host) = url.host_str().filter(|h| !h.is_empty()) else {
        return Site::Unknown;
    };
    match url.port() {
        Some(port) => Site::At(format!("{}://{host}:{port}", url.scheme())),
        None => Site::At(format!("{}://{host}", url.scheme())),
    }
}

/// Combines browser-reported URLs (`AXDocument`, top-level `AXWebArea.AXURL`) into a `Site`.
/// `Site::Nowhere` is returned ONLY when the program is certainly not a browser, shows no `AXWebArea`,
/// and the accessibility read completed. Disagreement between URL sources fails closed to `Site::Unknown`.
pub(crate) fn resolve_site(
    is_browser: bool,
    complete: bool,
    has_web: bool,
    doc_urls: &[String],
    web_urls: &[String],
) -> Site {
    let mut found: Option<String> = None;
    for raw in doc_urls.iter().chain(web_urls) {
        if let Site::At(origin) = site_from_url(raw) {
            match &found {
                None => found = Some(origin),
                Some(prev) if prev == &origin => {}
                Some(_) => return Site::Unknown,
            }
        }
    }
    if let Some(origin) = found {
        return Site::At(origin);
    }
    if !is_browser && !has_web && complete {
        Site::Nowhere
    } else {
        Site::Unknown
    }
}

/// Rule 1: classifies a macOS hardware key event immediately inside the monitor callback.
/// Printable characters (including Option+letter Polish diacritics) are dropped on the spot
/// as `TypingActivity` with zero payload.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum KeyAction {
    /// A shortcut (`cmd`/`ctrl` + key) or navigation/control key (`return`, `tab`, arrows, etc.).
    Combo(String),
    /// A printable character or plain backspace/space: means "the person is typing", never recorded.
    TypingActivity,
    /// Ignored (e.g. Escape handled by the `Esc Esc` stop guard, or unknown shortcut key).
    Ignored,
}

/// Maps a macOS ANSI virtual keycode to its `screen::keys` name.
pub(crate) fn mac_keycode_name(code: u16) -> Option<&'static str> {
    Some(match code {
        0x24 | 0x4C => "return",
        0x30 => "tab",
        0x31 => "space",
        0x33 | 0x75 => "backspace",
        0x35 => "escape",
        0x7B => "left",
        0x7C => "right",
        0x7D => "down",
        0x7E => "up",
        0x73 => "home",
        0x77 => "end",
        0x74 => "pageup",
        0x79 => "pagedown",
        0x00 => "a", 0x01 => "s", 0x02 => "d", 0x03 => "f", 0x04 => "h", 0x05 => "g",
        0x06 => "z", 0x07 => "x", 0x08 => "c", 0x09 => "v", 0x0B => "b", 0x0C => "q",
        0x0D => "w", 0x0E => "e", 0x0F => "r", 0x10 => "y", 0x11 => "t", 0x1F => "o",
        0x21 => "[", 0x1E => "]",
        0x20 => "u", 0x22 => "i", 0x23 => "p", 0x25 => "l", 0x26 => "j", 0x28 => "k",
        0x2D => "n", 0x2E => "m",
        0x12 => "1", 0x13 => "2", 0x14 => "3", 0x15 => "4", 0x17 => "5", 0x16 => "6",
        0x1A => "7", 0x1C => "8", 0x19 => "9", 0x1D => "0",
        _ => return None,
    })
}

fn format_combo(name: &str, cmd: bool, ctrl: bool, alt: bool, shift: bool) -> String {
    let mut parts = Vec::with_capacity(5);
    if cmd { parts.push("cmd"); }
    if ctrl { parts.push("ctrl"); }
    if alt { parts.push("alt"); }
    if shift { parts.push("shift"); }
    parts.push(name);
    parts.join("+")
}

/// Rule 1 key classifier called directly on the raw macOS event.
pub(crate) fn classify_mac_key(code: u16, cmd: bool, ctrl: bool, alt: bool, shift: bool) -> KeyAction {
    // Bare Escape is the Esc Esc stop gesture, never recorded as a step.
    if code == 0x35 && !cmd && !ctrl {
        return KeyAction::Ignored;
    }
    let Some(name) = mac_keycode_name(code) else {
        return if cmd || ctrl { KeyAction::Ignored } else { KeyAction::TypingActivity };
    };
    let nav_or_submit = matches!(
        name,
        "return" | "tab" | "left" | "right" | "down" | "up" | "home" | "end" | "pageup" | "pagedown"
    );
    // Plain backspace/delete edits text inside fields (and could leak password edits): treat as typing.
    if name == "backspace" && !cmd && !ctrl && !alt {
        return KeyAction::TypingActivity;
    }
    // Shortcuts with Cmd or Ctrl always pass (if supported by keys::parse_combo).
    if cmd || ctrl {
        let combo = format_combo(name, cmd, ctrl, alt, shift);
        return if keys::parse_combo(&combo).is_ok() {
            KeyAction::Combo(combo)
        } else {
            KeyAction::Ignored
        };
    }
    // Navigation/submit keys (including with Shift or Alt, e.g. Shift+Tab, Alt+Left).
    if nav_or_submit || (alt && name == "backspace") {
        let combo = format_combo(name, false, false, alt, shift);
        return if keys::parse_combo(&combo).is_ok() {
            KeyAction::Combo(combo)
        } else {
            KeyAction::Ignored
        };
    }
    // Everything else — including plain letters, digits, Space, Shift+key, and Option+letter
    // (Polish diacritics like ⌥a = ą on macOS!) — is dropped immediately as TypingActivity.
    KeyAction::TypingActivity
}

/// Overwrites all bytes of `bytes` in-place with zeros before clearing so no typed text lingers in heap memory.
pub(crate) fn wipe_bytes(bytes: &mut Vec<u8>) {
    let ptr = bytes.as_mut_ptr();
    let len = bytes.len();
    for i in 0..len {
        // SAFETY: `i < len`, so `ptr.add(i)` points to a valid initialized byte owned by `bytes`.
        unsafe { std::ptr::write_volatile(ptr.add(i), 0) };
    }
    compiler_fence(Ordering::SeqCst);
    bytes.clear();
}

/// Overwrites all bytes of `text` in-place with zeros before clearing.
pub(crate) fn wipe_string(text: &mut String) {
    // SAFETY: zero bytes are valid UTF-8 and we immediately clear the string afterwards.
    let bytes = unsafe { text.as_mut_vec() };
    wipe_bytes(bytes);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_field_names_catch_secrets_without_false_positives() {
        for secret in [
            "Hasło",
            "Hasło do poczty",
            "Nowe hasło:",
            "Password",
            "Confirm Password",
            "PIN",
            "Podaj kod PIN",
            "CVV",
            "Kod CVV/CVC",
            "Kod z SMS",
            "Wpisz kod SMS",
            "SMS code",
            "Token dostępu",
            "Jednorazowy kod 2FA",
            "OTP",
            "Klucz API",
            "Security code",
        ] {
            assert!(is_password_field_name(&[secret.into()]), "{secret}");
        }
        for safe in [
            "Imię i nazwisko",
            "Login",
            "Adres e-mail",
            "Miesiąc",
            "Opinia klienta",
            "Alpine Linux",
            "Kwota przelewu",
            "Uwagi",
            "",
        ] {
            assert!(!is_password_field_name(&[safe.into()]), "{safe}");
        }
    }

    #[test]
    fn card_iban_and_pesel_filters_require_valid_checksums() {
        // Valid Visa test card (Luhn ok), with spaces, hyphens, and plain.
        assert!(contains_sensitive_data("4111 1111 1111 1111"));
        assert!(contains_sensitive_data("4111-1111-1111-1111"));
        assert!(contains_sensitive_data("Nr karty: 4532015112830366"));
        // Invalid Luhn (last digit changed).
        assert!(!contains_sensitive_data("4111 1111 1111 1112"));
        assert!(!contains_sensitive_data("0000 0000 0000 0000"));
        assert!(!contains_sensitive_data("Faktura 2027/01/02"));

        // Valid Polish IBAN & domestic 26-digit NRB (Mod 97 == 1).
        assert!(contains_sensitive_data("PL61 1090 1014 0000 0712 1981 2874"));
        assert!(contains_sensitive_data("pl61109010140000071219812874"));
        assert!(contains_sensitive_data("Konto: 61 1090 1014 0000 0712 1981 2874"));
        assert!(contains_sensitive_data("DE89 3704 0044 0532 0130 00"));
        // Invalid IBAN checksum.
        assert!(!contains_sensitive_data("PL62 1090 1014 0000 0712 1981 2874"));
        assert!(!contains_sensitive_data("62 1090 1014 0000 0712 1981 2874"));

        // Valid PESEL (44051401359 — 1944-05-14 checksum 9; 02270803624 — 2002-07-08 checksum 4).
        assert!(contains_sensitive_data("44051401359"));
        assert!(contains_sensitive_data("PESEL: 44051401359"));
        assert!(contains_sensitive_data("02270803624"));
        // Invalid PESEL checksum or invalid date (month 19).
        assert!(!contains_sensitive_data("44051401358"));
        assert!(!contains_sensitive_data("02270803628"));
        assert!(!contains_sensitive_data("44191401359"));
        // 12 digits is not a PESEL.
        assert!(!contains_sensitive_data("440514013590"));
    }

    #[test]
    fn forbidden_apps_cover_password_managers_consents_terminals_and_desk() {
        for (bundle, name) in [
            ("com.1password.1password", "1Password"),
            ("com.bitwarden.desktop", "Bitwarden"),
            ("com.apple.Passwords", "Passwords"),
            ("com.apple.SecurityAgent", "SecurityAgent"),
            ("com.apple.KeychainAccess", "Keychain Access"),
            ("com.apple.CoreServicesUIAgent", "CoreServicesUIAgent"),
            ("com.apple.LocalAuthentication", "LocalAuthentication"),
            ("com.apple.Terminal", "Terminal"),
            ("com.googlecode.iterm2", "iTerm2"),
            ("dev.warp.Warp-Stable", "Warp"),
            ("com.mitchellh.ghostty", "Ghostty"),
            ("local.desk2.app", "Desk 2"),
            ("local.desk2.app.dev", "Desk Dev"),
            ("", ""),
            ("io.enpass.Enpass", "Enpass"),
        ] {
            assert!(is_forbidden_app(bundle, name), "{bundle} / {name}");
        }
        for (bundle, name) in [
            ("com.apple.Safari", "Safari"),
            ("com.google.Chrome", "Google Chrome"),
            ("com.apple.Notes", "Notes"),
            ("com.microsoft.Excel", "Microsoft Excel"),
            ("com.apple.mail", "Mail"),
        ] {
            assert!(!is_forbidden_app(bundle, name), "{bundle} / {name}");
        }
    }

    #[test]
    fn site_resolution_comes_only_from_browser_urls_and_never_fakes_nowhere() {
        assert_eq!(site_from_url("https://bank.example/transfer?amount=500#ok"), Site::At("https://bank.example".into()));
        assert_eq!(site_from_url("http://localhost:3000/admin"), Site::At("http://localhost:3000".into()));
        assert_eq!(site_from_url("https://user:secret@bank.example/"), Site::Unknown);
        assert_eq!(site_from_url("javascript:alert(1)"), Site::Unknown);
        assert_eq!(site_from_url("about:blank"), Site::Unknown);
        assert_eq!(site_from_url(""), Site::Unknown);

        // Native app with complete read and no web area -> Nowhere.
        assert_eq!(resolve_site(false, true, false, &[], &[]), Site::Nowhere);
        // Incomplete read -> Unknown (never Nowhere!).
        assert_eq!(resolve_site(false, false, false, &[], &[]), Site::Unknown);
        // Browser without URL -> Unknown (never Nowhere!).
        assert_eq!(resolve_site(true, true, false, &[], &[]), Site::Unknown);
        // Native app with embedded AXWebArea without URL -> Unknown.
        assert_eq!(resolve_site(false, true, true, &[], &[]), Site::Unknown);
        // Agreeing AXDocument and AXURL -> Site::At.
        let bank = vec!["https://bank.example/panel".to_string()];
        assert_eq!(resolve_site(true, true, true, &bank, &bank), Site::At("https://bank.example".into()));
        // Conflicting origins (e.g. split view or race) -> Unknown.
        let other = vec!["https://evil.example/".to_string()];
        assert_eq!(resolve_site(true, true, true, &bank, &other), Site::Unknown);
    }

    #[test]
    fn key_classifier_drops_characters_and_polish_diacritics_immediately() {
        // Plain characters, Shift+char, Space, Backspace, and Option+letter (Polish ą = ⌥a) -> TypingActivity!
        assert_eq!(classify_mac_key(0x00, false, false, false, false), KeyAction::TypingActivity); // a
        assert_eq!(classify_mac_key(0x00, false, false, false, true), KeyAction::TypingActivity);  // A
        assert_eq!(classify_mac_key(0x00, false, false, true, false), KeyAction::TypingActivity);  // ⌥a = ą
        assert_eq!(classify_mac_key(0x0E, false, false, true, true), KeyAction::TypingActivity);   // ⌥⇧e = Ę
        assert_eq!(classify_mac_key(0x31, false, false, false, false), KeyAction::TypingActivity); // space
        assert_eq!(classify_mac_key(0x33, false, false, false, false), KeyAction::TypingActivity); // backspace
        // Escape without modifiers is ignored (reserved for Esc Esc stop).
        assert_eq!(classify_mac_key(0x35, false, false, false, false), KeyAction::Ignored);
        // Shortcuts and control keys pass cleanly.
        assert_eq!(classify_mac_key(0x08, true, false, false, false), KeyAction::Combo("cmd+c".into()));
        assert_eq!(classify_mac_key(0x09, true, false, false, false), KeyAction::Combo("cmd+v".into()));
        assert_eq!(classify_mac_key(0x11, true, false, false, true), KeyAction::Combo("cmd+shift+t".into()));
        assert_eq!(classify_mac_key(0x30, false, true, false, false), KeyAction::Combo("ctrl+tab".into()));
        assert_eq!(classify_mac_key(0x24, false, false, false, false), KeyAction::Combo("return".into()));
        assert_eq!(classify_mac_key(0x30, false, false, false, false), KeyAction::Combo("tab".into()));
        assert_eq!(classify_mac_key(0x7D, false, false, false, false), KeyAction::Combo("down".into()));
    }

    #[test]
    fn wipe_string_zeroes_underlying_memory_before_clearing() {
        let mut s = String::from("tajne-haslo-12345");
        let ptr = s.as_ptr();
        let old_len = s.len();
        wipe_string(&mut s);
        assert!(s.is_empty());
        // The capacity is still allocated; verify the previously occupied bytes are all zeroed.
        assert!(s.capacity() >= old_len);
        let raw = unsafe { std::slice::from_raw_parts(ptr, old_len) };
        assert!(raw.iter().all(|&b| b == 0), "buffer must be zeroed in memory: {raw:?}");
    }

    #[test]
    fn customer_pii_filters_catch_email_phone_nip_and_customer_labels() {
        for pii in [
            "jan.kowalski@firma.example",
            "Kontakt: biuro+test@sklep.pl",
            "+48 501 234 567",
            "501-234-567",
            "501234567",
            "5261040828",
            "PL 526-104-08-28",
        ] {
            assert!(contains_customer_pii(pii), "{pii}");
        }
        for safe in [
            "2027-01-02",
            "02.01.2027",
            "Standard do 31,5 kg",
            "Faktury styczeń 2027",
            "4,5 kg",
            "1234567890", // invalid NIP checksum
        ] {
            assert!(!contains_customer_pii(safe), "{safe}");
        }
        assert!(is_customer_pii_field_name(&["Odbiorca".into()]));
        assert!(is_customer_pii_field_name(&["Imię i nazwisko".into()]));
        assert!(is_customer_pii_field_name(&["Numer telefonu".into()]));
        assert!(is_customer_pii_field_name(&["Adres e-mail".into()]));
        assert!(!is_customer_pii_field_name(&["Data nadania".into()]));
        assert!(!is_customer_pii_field_name(&["Typ paczki".into()]));
    }
}
