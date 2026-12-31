use super::VaultError;
use windows_sys::Win32::Foundation::{ERROR_NOT_FOUND, GetLastError};
use windows_sys::Win32::Security::Credentials::{
    CREDENTIALW, CRED_MAX_CREDENTIAL_BLOB_SIZE, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    CredDeleteW, CredFree, CredReadW, CredWriteW,
};

fn target(service: &str, id: &str) -> Result<Vec<u16>, VaultError> {
    if id.contains('\0') {
        return Err(VaultError::Unavailable);
    }
    Ok(format!("{service}:{id}").encode_utf16().chain([0]).collect())
}

pub fn put(service: &str, id: &str, secret: &str) -> Result<(), VaultError> {
    if secret.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
        return Err(VaultError::TooLong);
    }
    let mut name = target(service, id)?;
    let mut user: Vec<_> = id.encode_utf16().chain([0]).collect();
    let mut blob = secret.as_bytes().to_vec();
    let credential = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        TargetName: name.as_mut_ptr(),
        UserName: user.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        CredentialBlob: blob.as_mut_ptr(),
        CredentialBlobSize: blob.len() as u32,
        ..Default::default()
    };
    // SAFETY: name and user are NUL-terminated; all buffers outlive this synchronous call.
    let ok = unsafe { CredWriteW(&credential, 0) };
    blob.fill(0);
    if ok == 0 { Err(VaultError::Unavailable) } else { Ok(()) }
}

fn missing(code: u32) -> Result<(), VaultError> {
    if code == ERROR_NOT_FOUND { Ok(()) } else { Err(VaultError::Unavailable) }
}

pub fn get(service: &str, id: &str) -> Result<Option<String>, VaultError> {
    let name = target(service, id)?;
    let mut ptr = std::ptr::null_mut();
    // SAFETY: name is NUL-terminated and ptr receives the allocation on success.
    if unsafe { CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) } == 0 {
        return missing(unsafe { GetLastError() }).map(|()| None);
    }
    // SAFETY: CredReadW succeeded. Copy the blob before releasing its owning allocation.
    let cred = unsafe { ptr.as_ref() }.ok_or(VaultError::Unavailable)?;
    let result = if cred.CredentialBlob.is_null() || cred.CredentialBlobSize == 0 {
        Err(VaultError::Unavailable)
    } else {
        let bytes = unsafe {
            std::slice::from_raw_parts(cred.CredentialBlob, cred.CredentialBlobSize as usize)
        };
        std::str::from_utf8(bytes).map(|s| Some(s.to_owned())).map_err(|_| VaultError::Unavailable)
    };
    unsafe { CredFree(ptr.cast()) };
    result
}

pub fn delete(service: &str, id: &str) -> Result<(), VaultError> {
    let name = target(service, id)?;
    // SAFETY: name is a live NUL-terminated UTF-16 string.
    if unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
        return missing(unsafe { GetLastError() });
    }
    Ok(())
}

#[test]
fn access_denied_must_not_look_like_a_deleted_credential() {
    assert_eq!(missing(ERROR_NOT_FOUND), Ok(()));
    assert!(missing(windows_sys::Win32::Foundation::ERROR_ACCESS_DENIED).is_err());
    assert!(target("local.desk2.api", "api-1\0x").is_err());
}
