//! OS vault boundary shared by API bots and selected accounts. Never fall back to plaintext.
pub trait Vault {
    fn put(&self, id: &str, key: &str) -> Result<(), String>;
    fn get(&self, id: &str) -> Result<String, String>;
    fn delete(&self, id: &str) -> Result<(), String>;
}
pub struct SystemVault;
const VAULT_ERROR: &str = "Nie można uzyskać dostępu do systemowego pęku kluczy.";
impl Vault for SystemVault {
    fn put(&self, id: &str, key: &str) -> Result<(), String> {
        #[cfg(all(target_os = "macos", not(test)))]
        {
            macos::put(id, key.as_bytes())
        }
        #[cfg(any(not(target_os = "macos"), test))]
        {
            let _ = (id, key);
            Err(VAULT_ERROR.into())
        }
    }
    fn get(&self, id: &str) -> Result<String, String> {
        #[cfg(all(target_os = "macos", not(test)))]
        {
            String::from_utf8(macos::get(id)?).map_err(|_| VAULT_ERROR.into())
        }
        #[cfg(any(not(target_os = "macos"), test))]
        {
            let _ = id;
            Err(VAULT_ERROR.into())
        }
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        #[cfg(all(target_os = "macos", not(test)))]
        {
            macos::delete(id)
        }
        #[cfg(any(not(target_os = "macos"), test))]
        {
            let _ = id;
            Err(VAULT_ERROR.into())
        }
    }
}
#[cfg(all(target_os = "macos", not(test)))]
mod macos {
    use super::VAULT_ERROR;
    use std::ffi::c_void;
    type Item = *mut c_void;
    const SERVICE: &[u8] = b"local.desk2.api";
    #[link(name = "Security", kind = "framework")]
    unsafe extern "C" {
        fn SecKeychainAddGenericPassword(
            keychain: *const c_void,
            service_len: u32,
            service: *const u8,
            account_len: u32,
            account: *const u8,
            password_len: u32,
            password: *const u8,
            item: *mut Item,
        ) -> i32;
        fn SecKeychainFindGenericPassword(
            keychain: *const c_void,
            service_len: u32,
            service: *const u8,
            account_len: u32,
            account: *const u8,
            password_len: *mut u32,
            password: *mut *mut c_void,
            item: *mut Item,
        ) -> i32;
        fn SecKeychainItemFreeContent(attr: *mut c_void, data: *mut c_void) -> i32;
        fn SecKeychainItemDelete(item: Item) -> i32;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(value: *const c_void);
    }
    pub fn put(id: &str, secret: &[u8]) -> Result<(), String> {
        // SAFETY: slices live for the complete synchronous framework call.
        let code = unsafe {
            SecKeychainAddGenericPassword(
                std::ptr::null(),
                SERVICE.len() as u32,
                SERVICE.as_ptr(),
                id.len() as u32,
                id.as_ptr(),
                secret.len() as u32,
                secret.as_ptr(),
                std::ptr::null_mut(),
            )
        };
        if code == 0 {
            Ok(())
        } else {
            Err(VAULT_ERROR.into())
        }
    }
    fn find(id: &str) -> Result<(Item, Vec<u8>), String> {
        let (mut length, mut bytes, mut item) = (0, std::ptr::null_mut(), std::ptr::null_mut());
        // SAFETY: output pointers are writable and Security owns returned memory.
        let code = unsafe {
            SecKeychainFindGenericPassword(
                std::ptr::null(),
                SERVICE.len() as u32,
                SERVICE.as_ptr(),
                id.len() as u32,
                id.as_ptr(),
                &mut length,
                &mut bytes,
                &mut item,
            )
        };
        if code != 0 {
            return Err(VAULT_ERROR.into());
        }
        let secret = if bytes.is_null() || length == 0 {
            Vec::new()
        } else {
            // SAFETY: the successful call returned length readable bytes.
            unsafe { std::slice::from_raw_parts(bytes as *const u8, length as usize).to_vec() }
        };
        // SAFETY: Security allocated this buffer, paired with FreeContent.
        unsafe {
            SecKeychainItemFreeContent(std::ptr::null_mut(), bytes);
        }
        Ok((item, secret))
    }
    pub fn get(id: &str) -> Result<Vec<u8>, String> {
        let (item, secret) = find(id)?;
        if !item.is_null() {
            unsafe {
                CFRelease(item);
            }
        }
        Ok(secret)
    }
    pub fn delete(id: &str) -> Result<(), String> {
        let (item, mut bytes) = find(id)?;
        bytes.fill(0);
        if item.is_null() {
            return Err(VAULT_ERROR.into());
        }
        // SAFETY: valid retained item returned by the framework, released once.
        let code = unsafe {
            let code = SecKeychainItemDelete(item);
            CFRelease(item);
            code
        };
        if code == 0 {
            Ok(())
        } else {
            Err(VAULT_ERROR.into())
        }
    }
}
