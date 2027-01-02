//! HTTP for this computer alone. Any page can send requests to 127.0.0.1, so each one is checked before its body is read:
//! it has to name this address, must not come from a page, and needs the key of an agent.

use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

const MOST_HEAD: usize = 16 << 10;
const MOST_BODY: usize = 16 << 20;
const MOST_AT_ONCE: usize = 64;
/// How long a client may take for the next piece of its request
const PATIENCE: Duration = Duration::from_secs(20);

#[derive(Debug, PartialEq)]
pub struct Asked {
    /// What the key belongs to
    pub agent: String,
    pub method: String,
    pub path: String,
    pub body: Vec<u8>,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Answer {
    pub status: u16,
    pub kind: &'static str,
    pub body: Vec<u8>,
}
impl Answer {
    pub fn json(status: u16, body: impl Into<Vec<u8>>) -> Answer {
        Answer { status, kind: "application/json", body: body.into() }
    }
    fn refused(status: u16, code: &str, message: &str) -> Answer {
        // None of these texts holds anything that has to be escaped.
        Answer::json(status, format!(r#"{{"error":{{"code":"{code}","message":"{message}"}}}}"#))
    }
}

pub trait Service: Send + Sync + 'static {
    /// The name of the agent that has this key
    fn agent_of(&self, key: &str) -> Option<String>;
    fn answer(&self, asked: Asked) -> Answer;
}

pub struct Server {
    listener: TcpListener,
    pub address: SocketAddr,
}
impl Server {
    /// Port 0 takes any that is free.
    pub fn open(port: u16) -> io::Result<Server> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))?;
        let address = listener.local_addr()?;
        Ok(Server { listener, address })
    }
    /// Answers until the listener fails, each client in a thread of its own.
    pub fn run(self, service: Arc<impl Service>) -> io::Result<()> {
        let open = Arc::new(AtomicUsize::new(0));
        let port = self.address.port();
        for client in self.listener.incoming() {
            let mut client = client?;
            if open.fetch_add(1, Ordering::SeqCst) >= MOST_AT_ONCE {
                open.fetch_sub(1, Ordering::SeqCst);
                let _ = write(&mut client, &Answer::refused(503, "busy", "Too many connections. Try again"), true);
                continue;
            }
            let (service, open) = (service.clone(), open.clone());
            std::thread::spawn(move || {
                let _gone = Leaving(open);
                let _ = talk(&mut client, port, &*service);
            });
        }
        Ok(())
    }
}
/// Counts a client out, also if its thread ends in a panic
struct Leaving(Arc<AtomicUsize>);
impl Drop for Leaving {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn talk(client: &mut TcpStream, port: u16, service: &impl Service) -> io::Result<()> {
    client.set_read_timeout(Some(PATIENCE))?;
    client.set_write_timeout(Some(PATIENCE))?;
    client.set_nodelay(true)?;
    let mut held = Vec::new();
    loop {
        let Some(end) = read_head(client, &mut held)? else {
            return Ok(());
        };
        let head = match checked(&held[..end], port, service) {
            Ok(head) => head,
            // What follows could be a body that nobody reads, so the connection ends.
            Err(refused) => return write(client, &refused, true),
        };
        held.drain(..end + 4);
        while held.len() < head.length {
            if !more(client, &mut held)? {
                return Ok(());
            }
        }
        let body = held.drain(..head.length).collect();
        let (is_last, agent) = (head.is_last, head.agent);
        let answer = service.answer(Asked { agent, method: head.method, path: head.path, body });
        write(client, &answer, is_last)?;
        if is_last {
            return Ok(());
        }
    }
}
fn more(client: &mut TcpStream, held: &mut Vec<u8>) -> io::Result<bool> {
    let mut piece = [0; 16 << 10];
    let length = client.read(&mut piece)?;
    held.extend_from_slice(&piece[..length]);
    Ok(length > 0)
}
/// Where the empty line stands that ends the head. None: the client is gone.
fn read_head(client: &mut TcpStream, held: &mut Vec<u8>) -> io::Result<Option<usize>> {
    loop {
        let end = held.windows(4).position(|four| four == b"\r\n\r\n");
        if end.is_some() || held.len() > MOST_HEAD {
            return Ok(Some(end.unwrap_or(held.len())));
        }
        if !more(client, held)? {
            return Ok(None);
        }
    }
}

struct Head {
    agent: String,
    method: String,
    path: String,
    length: usize,
    is_last: bool,
}
fn checked(head: &[u8], port: u16, service: &impl Service) -> Result<Head, Answer> {
    let bad = |message| Answer::refused(400, "bad_request", message);
    if head.len() > MOST_HEAD {
        return Err(Answer::refused(431, "too_long", "The head of the request is too long"));
    }
    let text = std::str::from_utf8(head).map_err(|_| bad("The head is not text"))?;
    let mut lines = text.split("\r\n");
    let first: Vec<&str> = lines.next().unwrap_or_default().split(' ').collect();
    let &[method, path, version @ ("HTTP/1.1" | "HTTP/1.0")] = &first[..] else {
        return Err(bad("This is no HTTP/1.1"));
    };
    let fields: Option<Vec<(String, &str)>> =
        lines.map(|line| line.split_once(':').map(|(name, value)| (name.to_ascii_lowercase(), value.trim()))).collect();
    let fields = fields.ok_or_else(|| bad("A line of the head has no colon"))?;
    // The same field twice could mean one thing here and another one elsewhere.
    let one = |name: &str| {
        let mut all = fields.iter().filter(|(one, _)| one == name).map(|(_, value)| *value);
        let first = all.next();
        if all.next().is_some() {
            Err(bad("A field of the head is there twice"))
        } else {
            Ok(first)
        }
    };
    // A page can point a name of its own at this computer. It can not write another name into `Host`.
    let hosts = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
    if !one("host")?.is_some_and(|host| hosts.iter().any(|ours| ours.eq_ignore_ascii_case(host))) {
        return Err(Answer::refused(403, "wrong_host", "Ask 127.0.0.1 by its address"));
    }
    // A browser adds these, and no script of a page can take them away.
    if one("origin")?.is_some() || one("sec-fetch-site")?.is_some() {
        return Err(Answer::refused(403, "from_a_page", "Pages can not ask"));
    }
    let key = one("authorization")?.and_then(|value| value.strip_prefix("Bearer "));
    let agent = key.and_then(|key| service.agent_of(key));
    let agent =
        agent.ok_or_else(|| Answer::refused(401, "no_key", "Send the key of an agent as Authorization: Bearer"))?;
    if one("transfer-encoding")?.is_some() {
        return Err(Answer::refused(411, "no_length", "Send the body with Content-Length"));
    }
    let length = match one("content-length")? {
        None => 0,
        Some(digits) if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) => {
            digits.parse().unwrap_or(usize::MAX)
        }
        Some(_) => return Err(bad("Content-Length is no number")),
    };
    if length > MOST_BODY {
        return Err(Answer::refused(413, "too_large", "The body is larger than 16 MB"));
    }
    let is_last = version == "HTTP/1.0" || one("connection")?.is_some_and(|how| how.eq_ignore_ascii_case("close"));
    Ok(Head { agent, method: method.into(), path: path.into(), length, is_last })
}

fn write(client: &mut TcpStream, answer: &Answer, is_last: bool) -> io::Result<()> {
    let reason = match answer.status {
        200 => "OK",
        202 => "Accepted",
        400..=499 => "Refused",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {} {reason}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\nConnection: {}\r\n\r\n",
        answer.status,
        answer.kind,
        answer.body.len(),
        if is_last { "close" } else { "keep-alive" }
    );
    client.write_all(&[head.as_bytes(), &answer.body].concat())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Echo;
    impl Service for Echo {
        fn agent_of(&self, key: &str) -> Option<String> {
            (key == "right").then(|| "ann".into())
        }
        fn answer(&self, asked: Asked) -> Answer {
            let body = String::from_utf8(asked.body).unwrap();
            Answer::json(200, format!("{} {} {} {body}", asked.agent, asked.method, asked.path))
        }
    }
    fn opened() -> u16 {
        let server = Server::open(0).unwrap();
        let port = server.address.port();
        std::thread::spawn(move || server.run(Arc::new(Echo)));
        port
    }
    /// Sends lines of a head and a body, and gives the status and the last line of the answer.
    fn ask(port: u16, lines: &[&str], body: &str) -> (u16, String) {
        let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let length = format!("Content-Length: {}", body.len());
        let head = [lines, &[&length, "Connection: close", "", ""]].concat().join("\r\n");
        client.write_all((head + body).as_bytes()).unwrap();
        let mut all = String::new();
        let _ = client.read_to_string(&mut all);
        (all.split(' ').nth(1).unwrap().parse().unwrap(), all.split("\r\n\r\n").nth(1).unwrap().into())
    }

    #[test]
    fn who_has_a_key_gets_an_answer() {
        let port = opened();
        let host = format!("Host: 127.0.0.1:{port}");
        let first = ask(port, &["POST /v1/events HTTP/1.1", &host, "Authorization: Bearer right"], "{}");
        assert_eq!(first, (200, "ann POST /v1/events {}".into()));
        let named = format!("host: LOCALHOST:{port}");
        assert_eq!(ask(port, &["GET / HTTP/1.1", &named, "authorization: Bearer right"], "").0, 200);
    }
    #[test]
    fn a_page_gets_none_even_with_the_key() {
        let port = opened();
        let (host, key) = (format!("Host: 127.0.0.1:{port}"), "Authorization: Bearer right");
        let line = "POST /v1/events HTTP/1.1";
        for (lines, status, code) in [
            (vec![line, &host, key, "Origin: https://evil.example"], 403, "from_a_page"),
            (vec![line, &host, key, "Origin: null"], 403, "from_a_page"),
            (vec![line, &host, key, "Sec-Fetch-Site: cross-site"], 403, "from_a_page"),
            (vec![line, "Host: evil.example", key], 403, "wrong_host"),
            (vec![line, "Host: 127.0.0.1", key], 403, "wrong_host"),
            (vec![line, key], 403, "wrong_host"),
            (vec![line, &host, &host, key], 400, "bad_request"),
            (vec![line, &host], 401, "no_key"),
            (vec![line, &host, "Authorization: Bearer wrong"], 401, "no_key"),
            (vec![line, &host, "Authorization: Bearer "], 401, "no_key"),
            (vec![line, &host, key, "Transfer-Encoding: chunked"], 411, "no_length"),
            (vec![line, &host, key, "Content-Length: 5"], 400, "bad_request"),
            (vec!["nonsense", &host, key], 400, "bad_request"),
        ] {
            let (given, body) = ask(port, &lines, "{}");
            assert_eq!(given, status, "{lines:?}");
            assert!(body.contains(code), "{lines:?}: {body}");
        }
    }
    #[test]
    fn two_questions_come_over_one_connection() {
        let port = opened();
        let mut client = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let one = |body: &str, how: &str| {
            format!(
                "POST /a HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer right\r\nConnection: {how}\r\n\
                 Content-Length: {}\r\n\r\n{body}",
                body.len()
            )
        };
        client.write_all((one("first", "keep-alive") + &one("second", "close")).as_bytes()).unwrap();
        let mut all = String::new();
        client.read_to_string(&mut all).unwrap();
        assert!(all.contains("ann POST /a first") && all.ends_with("ann POST /a second"), "{all}");
    }
}
