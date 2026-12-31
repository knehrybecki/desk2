//! OS credentials shared with Accounts and automation channels. Never fall back to files.

/// No backend diagnostics, command output or credential data can cross this boundary.
#[derive(Debug, PartialEq, Eq)]
pub enum VaultError {
    Unavailable,
    Missing,
    SecretTool,
    Locked,
    TooLong,
}

impl From<VaultError> for String {
    fn from(error: VaultError) -> Self {
        match error {
            VaultError::Unavailable => tr!(
                "Nie można uzyskać dostępu do systemowego pęku kluczy.",
                "Cannot access the system keychain."
            ),
            VaultError::Missing => tr!(
                "Brak wpisu w systemowym pęku kluczy. Dodaj klucz ponownie.",
                "The system keychain entry is missing. Add the key again."
            ),
            VaultError::SecretTool => tr!(
                "Brakuje programu secret-tool. Zainstaluj pakiet libsecret-tools.",
                "Cannot find secret-tool. Install the libsecret-tools package."
            ),
            VaultError::Locked => tr!(
                "Uruchom usługę Secret Service i odblokuj systemowy pęk kluczy.",
                "Start Secret Service and unlock the system keyring."
            ),
            VaultError::TooLong => tr!(
                "Klucz jest za długi dla Menedżera poświadczeń Windows (maks. 2560 bajtów).",
                "The key is too long for Windows Credential Manager (maximum 2560 bytes)."
            ),
        }.into()
    }
}

pub trait Vault {
    fn put(&self, id: &str, secret: &str) -> Result<(), VaultError>;
    fn get(&self, id: &str) -> Result<Option<String>, VaultError>;
    fn delete(&self, id: &str) -> Result<(), VaultError>;

    fn required(&self, id: &str) -> Result<String, VaultError> {
        self.get(id)?.filter(|s| !s.is_empty()).ok_or(VaultError::Missing)
    }
}

pub enum SystemVault {
    Api,
    Channels,
}

impl SystemVault {
    fn service(&self) -> &'static str {
        match self {
            Self::Api => "local.desk2.api",
            Self::Channels => crate::env::identifier_for(crate::env::is_dev()),
        }
    }
}

impl Vault for SystemVault {
    fn put(&self, id: &str, secret: &str) -> Result<(), VaultError> {
        backend::put(self.service(), id, secret)
    }

    fn get(&self, id: &str) -> Result<Option<String>, VaultError> {
        backend::get(self.service(), id)
    }

    fn delete(&self, id: &str) -> Result<(), VaultError> {
        backend::delete(self.service(), id)
    }
}

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;
#[cfg(all(target_os = "linux", not(test)))]
use linux as backend;
#[cfg(all(windows, not(test)))]
use windows as backend;

#[cfg(all(target_os = "macos", not(test)))]
mod backend {
    use super::VaultError;
    use security_framework::passwords;
    const ITEM_NOT_FOUND: i32 = -25300; // errSecItemNotFound

    pub fn put(service: &str, id: &str, secret: &str) -> Result<(), VaultError> {
        passwords::set_generic_password(service, id, secret.as_bytes())
            .map_err(|_| VaultError::Unavailable)
    }

    pub fn get(service: &str, id: &str) -> Result<Option<String>, VaultError> {
        match passwords::get_generic_password(service, id) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| VaultError::Unavailable),
            Err(e) if e.code() == ITEM_NOT_FOUND => Ok(None),
            Err(_) => Err(VaultError::Unavailable),
        }
    }

    pub fn delete(service: &str, id: &str) -> Result<(), VaultError> {
        match passwords::delete_generic_password(service, id) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == ITEM_NOT_FOUND => Ok(()),
            Err(_) => Err(VaultError::Unavailable),
        }
    }
}

// Unit tests must never touch a developer's real credentials.
#[cfg(any(test, not(any(target_os = "macos", target_os = "linux", windows))))]
mod backend {
    use super::VaultError;
    pub fn put(_: &str, _: &str, _: &str) -> Result<(), VaultError> {
        Err(VaultError::Unavailable)
    }
    pub fn get(_: &str, _: &str) -> Result<Option<String>, VaultError> {
        Err(VaultError::Unavailable)
    }
    pub fn delete(_: &str, _: &str) -> Result<(), VaultError> {
        Err(VaultError::Unavailable)
    }
}
