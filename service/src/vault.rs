//! Keys of models lie in the store of the system, readable only by this person. Each is bound to the address it was given
//! for: if somebody changes the address in the settings, the key is not sent there.

pub fn keep(name: &str, address: &str, key: &str) -> Result<(), String> {
    system::write(&target(name), address, key.as_bytes())
}
/// None: there is no key for this model at this address.
pub fn key_of(name: &str, address: &str) -> Result<Option<String>, String> {
    let Some((of, key)) = system::read(&target(name))? else {
        return Ok(None);
    };
    if of != address {
        return Err(format!("The key of {name} was given for {of} and is not sent to {address}. Add the model again"));
    }
    String::from_utf8(key).map(Some).map_err(|_| format!("The key of {name} is damaged"))
}
pub fn forget(name: &str) -> Result<(), String> {
    system::remove(&target(name))
}
fn target(name: &str) -> String {
    format!("agent-service/model/{name}")
}

#[cfg(windows)]
mod system {
    use std::io::Error;
    use std::ptr::null_mut;

    const GENERIC: u32 = 1;
    const THIS_COMPUTER: u32 = 2;
    const NOT_FOUND: i32 = 1168;
    const MOST: usize = 2560;

    #[repr(C)]
    struct Credential {
        flags: u32,
        kind: u32,
        target: *mut u16,
        comment: *mut u16,
        written: [u32; 2],
        size: u32,
        secret: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut u8,
        alias: *mut u16,
        user: *mut u16,
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn CredWriteW(credential: *const Credential, flags: u32) -> i32;
        fn CredReadW(target: *const u16, kind: u32, flags: u32, to: *mut *mut Credential) -> i32;
        fn CredDeleteW(target: *const u16, kind: u32, flags: u32) -> i32;
        fn CredFree(credential: *mut Credential);
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }
    fn problem(what: &str) -> String {
        format!("The key can not be {what} in the store of Windows: {}", Error::last_os_error())
    }
    pub fn write(target: &str, user: &str, secret: &[u8]) -> Result<(), String> {
        if secret.len() > MOST {
            return Err("This key is too long".into());
        }
        let (mut target, mut user, mut secret) = (wide(target), wide(user), secret.to_vec());
        let credential = Credential {
            flags: 0,
            kind: GENERIC,
            target: target.as_mut_ptr(),
            comment: null_mut(),
            written: [0; 2],
            size: secret.len() as u32,
            secret: secret.as_mut_ptr(),
            persist: THIS_COMPUTER,
            attribute_count: 0,
            attributes: null_mut(),
            alias: null_mut(),
            user: user.as_mut_ptr(),
        };
        // SAFETY: what the fields point at lives until the call has returned.
        let written = unsafe { CredWriteW(&credential, 0) };
        if written == 0 {
            Err(problem("written"))
        } else {
            Ok(())
        }
    }
    /// Who it is for, and the key
    pub fn read(target: &str) -> Result<Option<(String, Vec<u8>)>, String> {
        let mut found: *mut Credential = null_mut();
        // SAFETY: the system fills `found` only when it says so. It is copied, then given back once.
        unsafe {
            if CredReadW(wide(target).as_ptr(), GENERIC, 0, &raw mut found) == 0 {
                let is_missing = Error::last_os_error().raw_os_error() == Some(NOT_FOUND);
                return if is_missing { Ok(None) } else { Err(problem("read")) };
            }
            let one = &*found;
            let secret = match one.size {
                0 => Vec::new(),
                size => std::slice::from_raw_parts(one.secret, size as usize).to_vec(),
            };
            let mut user = Vec::new();
            while !one.user.is_null() && *one.user.add(user.len()) != 0 {
                user.push(*one.user.add(user.len()));
            }
            CredFree(found);
            Ok(Some((String::from_utf16_lossy(&user), secret)))
        }
    }
    pub fn remove(target: &str) -> Result<(), String> {
        // SAFETY: the text ends with a zero and lives until the call has returned.
        let removed = unsafe { CredDeleteW(wide(target).as_ptr(), GENERIC, 0) };
        if removed != 0 || Error::last_os_error().raw_os_error() == Some(NOT_FOUND) {
            return Ok(());
        }
        Err(problem("removed"))
    }
}
#[cfg(not(windows))]
mod system {
    const WHY: &str = "Keys can only be kept on Windows so far";
    pub fn write(_: &str, _: &str, _: &[u8]) -> Result<(), String> {
        Err(WHY.into())
    }
    pub fn read(_: &str) -> Result<Option<(String, Vec<u8>)>, String> {
        Ok(None)
    }
    pub fn remove(_: &str) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_kept_for_one_address() {
        let name = format!("test-{}", std::process::id());
        assert_eq!(key_of(&name, "https://a.example"), Ok(None));
        keep(&name, "https://a.example", "made up").unwrap();
        assert_eq!(key_of(&name, "https://a.example"), Ok(Some("made up".into())));
        assert!(key_of(&name, "https://evil.example").unwrap_err().contains("is not sent to https://evil.example"));
        keep(&name, "https://b.example", "second").unwrap();
        assert_eq!(key_of(&name, "https://b.example"), Ok(Some("second".into())));
        forget(&name).unwrap();
        assert_eq!(key_of(&name, "https://b.example"), Ok(None));
        forget(&name).unwrap();
    }
}
