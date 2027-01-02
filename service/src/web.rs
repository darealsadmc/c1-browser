//! Requests to the provider of a model, whose answer is read while it comes. The system does the encryption and knows
//! which certificates it trusts, so no library is needed. So far this is Windows.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

/// How long a connection may take, and how long an answer may be silent. Some models think for minutes.
const TO_CONNECT: Duration = Duration::from_secs(30);
const SILENCE: Duration = Duration::from_secs(600);

pub struct Request<'a> {
    pub method: &'a str,
    pub address: &'a str,
    pub fields: Vec<(&'a str, String)>,
    pub body: &'a [u8],
    /// Whether another address may answer instead. Never with a key.
    pub may_move: bool,
}
#[derive(Debug, PartialEq)]
pub struct Address {
    pub is_secure: bool,
    pub host: String,
    pub port: u16,
    pub path: String,
}
/// A key goes only over an encrypted connection, or to this computer.
pub fn address_of(text: &str) -> Result<Address, String> {
    let (is_secure, rest) = match (text.strip_prefix("https://"), text.strip_prefix("http://")) {
        (Some(rest), _) => (true, rest),
        (_, Some(rest)) => (false, rest),
        _ => return Err(format!("{text} does not begin with https://")),
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (place, path) = rest.split_at(end);
    let (host, port) = match place.rsplit_once(':').filter(|(_, port)| !port.ends_with(']')) {
        Some((host, port)) => (host, port.parse().map_err(|_| format!("{text} has no right port"))?),
        None => (place, if is_secure { 443 } else { 80 }),
    };
    let is_plain = |c: char| c.is_ascii_alphanumeric() || ".-_[]:".contains(c);
    if host.is_empty() || !host.chars().all(is_plain) || !path.chars().all(|c| c.is_ascii_graphic()) {
        return Err(format!("{text} is no address"));
    }
    if !is_secure && !["127.0.0.1", "localhost", "[::1]"].contains(&host) {
        return Err(format!("{text} is not encrypted. Only a model on this computer may be asked over http://"));
    }
    let path = if path.is_empty() { "/" } else { path };
    Ok(Address { is_secure, host: host.into(), port, path: path.into() })
}

/// Ends a request from another thread, at once.
#[derive(Clone, Default)]
pub struct Stop(Arc<Mutex<Stopping>>);
#[derive(Default)]
struct Stopping {
    is_over: bool,
    /// The handle of the request that runs
    request: Option<usize>,
}
impl Stop {
    fn with<T>(&self, run: impl FnOnce(&mut Stopping) -> T) -> T {
        run(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner))
    }
    pub fn now(&self) {
        self.with(|it| {
            it.is_over = true;
            if let Some(request) = it.request.take() {
                system::close(request);
            }
        });
    }
    pub fn is_over(&self) -> bool {
        self.with(|it| it.is_over)
    }
    /// For the next request
    pub fn again(&self) {
        self.with(|it| it.is_over = false);
    }
}
pub struct Answer {
    pub status: u16,
    /// Seconds to wait before the same is asked again
    pub wait: Option<u64>,
    open: system::Open,
}
impl Answer {
    /// The next bytes. Empty: it is complete.
    pub fn more(&mut self) -> Result<Vec<u8>, String> {
        self.open.more()
    }
    pub fn all(mut self, most: usize) -> Result<Vec<u8>, String> {
        let mut all = Vec::new();
        loop {
            let more = self.more()?;
            if more.is_empty() || all.len() > most {
                return Ok(all);
            }
            all.extend(more);
        }
    }
}
pub fn send(request: &Request, stop: &Stop) -> Result<Answer, String> {
    let to = address_of(request.address)?;
    let is_text = |text: &str| text.chars().all(|c| c == ' ' || c.is_ascii_graphic());
    if !request.fields.iter().all(|(name, value)| is_text(name) && is_text(value)) {
        return Err("The key holds characters that no key has".into());
    }
    system::send(&to, request, stop)
}

#[cfg(windows)]
mod system {
    use super::{Address, Answer, Request, Stop, SILENCE, TO_CONNECT};
    use std::ffi::c_void;
    use std::io::Error;
    use std::ptr::{null, null_mut};

    const SECURE: u32 = 0x0080_0000;
    const AUTOMATIC_PROXY: u32 = 4;
    const STATUS_AS_NUMBER: u32 = 19 | 0x2000_0000;
    const WAIT_AS_NUMBER: u32 = 36 | 0x2000_0000; // Retry-After
    static NO_REDIRECTS: u32 = 2; // A key must not go on to another address.
    const DISABLE: u32 = 63;
    const CANCELLED: i32 = 12017;

    #[link(name = "winhttp")]
    extern "system" {
        fn WinHttpOpen(agent: *const u16, access: u32, proxy: *const u16, bypass: *const u16, flags: u32) -> usize;
        fn WinHttpConnect(session: usize, host: *const u16, port: u16, reserved: u32) -> usize;
        fn WinHttpOpenRequest(
            connection: usize,
            method: *const u16,
            path: *const u16,
            version: *const u16,
            referrer: *const u16,
            types: *const *const u16,
            flags: u32,
        ) -> usize;
        fn WinHttpSetTimeouts(handle: usize, resolve: i32, connect: i32, send: i32, receive: i32) -> i32;
        fn WinHttpSetOption(handle: usize, option: u32, value: *const c_void, length: u32) -> i32;
        fn WinHttpSendRequest(
            request: usize,
            fields: *const u16,
            length: u32,
            body: *const c_void,
            sent: u32,
            total: u32,
            context: usize,
        ) -> i32;
        fn WinHttpReceiveResponse(request: usize, reserved: *mut c_void) -> i32;
        fn WinHttpQueryHeaders(
            request: usize,
            what: u32,
            name: *const u16,
            to: *mut c_void,
            length: *mut u32,
            index: *mut u32,
        ) -> i32;
        fn WinHttpQueryDataAvailable(request: usize, length: *mut u32) -> i32;
        fn WinHttpReadData(request: usize, to: *mut c_void, length: u32, read: *mut u32) -> i32;
        fn WinHttpCloseHandle(handle: usize) -> i32;
    }

    pub fn close(handle: usize) {
        // SAFETY: each handle is closed by whoever took it out of its place, so once.
        unsafe { WinHttpCloseHandle(handle) };
    }
    struct Handle(usize);
    impl Drop for Handle {
        fn drop(&mut self) {
            close(self.0);
        }
    }
    pub struct Open {
        _session: Handle,
        _connection: Handle,
        request: usize,
        stop: Stop,
    }
    impl Drop for Open {
        fn drop(&mut self) {
            if let Some(request) = self.stop.with(|it| it.request.take()) {
                close(request);
            }
        }
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }
    fn problem() -> String {
        let error = Error::last_os_error();
        match error.raw_os_error() {
            Some(CANCELLED | 6) => "stopped".into(),
            Some(12002) => "it took too long".into(),
            Some(12007) => "the address was not found".into(),
            Some(12029) => "no connection".into(),
            Some(12030 | 12152) => "the connection ended early".into(),
            Some(12175) => "the certificate of the address is not trusted".into(),
            Some(number) => format!("Windows error {number}"),
            None => "unknown".into(),
        }
    }
    fn opened(handle: usize) -> Result<Handle, String> {
        if handle == 0 {
            Err(problem())
        } else {
            Ok(Handle(handle))
        }
    }
    fn done(result: i32) -> Result<(), String> {
        if result == 0 {
            Err(problem())
        } else {
            Ok(())
        }
    }

    pub fn send(to: &Address, asked: &Request, stop: &Stop) -> Result<Answer, String> {
        let fields: String = asked.fields.iter().map(|(name, value)| format!("{name}: {value}\r\n")).collect();
        let (fields, method, path, host) = (wide(&fields), wide(asked.method), wide(&to.path), wide(&to.host));
        let flags = if to.is_secure { SECURE } else { 0 };
        let length = u32::try_from(asked.body.len()).map_err(|_| "The request is too large")?;
        let [short, long] = [TO_CONNECT, SILENCE].map(|time| time.as_millis() as i32);
        // SAFETY: every text ends with a zero and lives until the calls have returned, the body as well, and each handle
        // is checked before it is used.
        unsafe {
            let agent = wide("agent-service");
            let session = opened(WinHttpOpen(agent.as_ptr(), AUTOMATIC_PROXY, null(), null(), 0))?;
            done(WinHttpSetTimeouts(session.0, short, short, long, long))?;
            let connection = opened(WinHttpConnect(session.0, host.as_ptr(), to.port, 0))?;
            let request =
                WinHttpOpenRequest(connection.0, method.as_ptr(), path.as_ptr(), null(), null(), null(), flags);
            let request = opened(request)?;
            if !asked.may_move {
                done(WinHttpSetOption(request.0, DISABLE, (&raw const NO_REDIRECTS).cast(), 4))?;
            }
            let open = Open { _session: session, _connection: connection, request: request.0, stop: stop.clone() };
            // From here on `stop` closes it.
            let is_over = stop.with(|it| {
                if !it.is_over {
                    it.request = Some(request.0);
                    std::mem::forget(request);
                }
                it.is_over
            });
            if is_over {
                return Err("stopped".into());
            }
            let body = asked.body.as_ptr().cast();
            done(WinHttpSendRequest(open.request, fields.as_ptr(), u32::MAX, body, length, length, 0))?;
            done(WinHttpReceiveResponse(open.request, null_mut()))?;
            let status = open.number(STATUS_AS_NUMBER).ok_or("The answer has no status")?;
            let wait = open.number(WAIT_AS_NUMBER).map(u64::from);
            Ok(Answer { status: u16::try_from(status).unwrap_or(0), wait, open })
        }
    }
    impl Open {
        fn number(&self, what: u32) -> Option<u32> {
            let (mut number, mut length) = (0u32, 4u32);
            // SAFETY: with this flag the system writes four bytes, which is what `number` has.
            let found = unsafe {
                WinHttpQueryHeaders(self.request, what, null(), (&raw mut number).cast(), &raw mut length, null_mut())
            };
            (found != 0).then_some(number)
        }
        pub fn more(&mut self) -> Result<Vec<u8>, String> {
            if self.stop.is_over() {
                return Err("stopped".into());
            }
            // Reading alone would wait until all of `piece` is full, and the answer would not be seen while it comes.
            let (mut there, mut read) = (0u32, 0u32);
            // SAFETY: the system writes one number.
            done(unsafe { WinHttpQueryDataAvailable(self.request, &raw mut there) })?;
            let mut piece = vec![0u8; there.min(1 << 20) as usize];
            if piece.is_empty() {
                return Ok(piece);
            }
            // SAFETY: the system writes at most as many bytes as `piece` has.
            done(unsafe {
                WinHttpReadData(self.request, piece.as_mut_ptr().cast(), piece.len() as u32, &raw mut read)
            })?;
            piece.truncate(read as usize);
            Ok(piece)
        }
    }
}
#[cfg(not(windows))]
mod system {
    use super::{Address, Answer, Request, Stop};
    pub struct Open;
    impl Open {
        pub fn more(&mut self) -> Result<Vec<u8>, String> {
            Ok(Vec::new())
        }
    }
    pub fn close(_: usize) {}
    pub fn send(_: &Address, _: &Request, _: &Stop) -> Result<Answer, String> {
        Err("Models can only be asked on Windows so far".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_goes_only_where_nobody_can_read_it() {
        let at = |text| address_of(text).map(|to| (to.is_secure, to.host, to.port, to.path));
        let found = |secure, host: &str, port, path: &str| Ok((secure, host.to_string(), port, path.to_string()));
        assert_eq!(at("https://api.example/v1/messages"), found(true, "api.example", 443, "/v1/messages"));
        assert_eq!(at("http://127.0.0.1:11434/v1"), found(false, "127.0.0.1", 11434, "/v1"));
        assert_eq!(at("http://[::1]:80"), found(false, "[::1]", 80, "/"));
        for wrong in [
            "http://api.example/v1",
            "http://127.0.0.1.evil.example/",
            "http://localhost@evil.example/",
            "ftp://api.example",
            "https://",
            "https://a b/",
            "https://api.example/a b",
            "https://api.example:x/",
            "https://api.example/\r\nHost: evil",
        ] {
            assert!(address_of(wrong).is_err(), "{wrong}");
        }
    }
}
