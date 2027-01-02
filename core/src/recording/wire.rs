//! Puts the network service's own records together into whole requests, and WebSocket records into whole messages.

use super::cookies::{without_hash, Rules};
use super::format::{Id, Kind};
use super::inflate::{Failed, Unpack, MOST};
use super::ordered::Ordered;
use super::reader::{Record, Wrong};
use super::text::Text;
use crate::text;
use std::sync::Arc;

/// Names and values of headers, line by line
pub fn lines(text: Option<&Text>) -> Rules {
    let all = text.into_iter().flat_map(|text| text.split(b'\n')).filter(|line| !line.is_empty());
    let one = |line: Text| match line.bytes().windows(2).position(|two| two == b": ") {
        Some(at) => (Text::utf8(&line.bytes()[..at]), Text::utf8(&line.bytes()[at + 2..])),
        // As `slice(0, -1)` and `slice(1)` cut a line without a colon
        None => (line.first(line.length() - 1), line.without_first()),
    };
    all.map(one).collect()
}
pub fn header<'a>(list: &'a Rules, name: &str) -> Option<&'a Text> {
    list.iter().find(|(known, _)| known.lower().is(name)).map(|(_, value)| value)
}

/// What Chromium says when a server does not open a WebSocket. Its code is recorded nowhere else.
fn refused(reason: &[u8]) -> Option<u64> {
    let code = reason.strip_prefix(b"Error during WebSocket handshake: Unexpected response code: ")?;
    let is_code = |code: &&str| code.len() == 3 && code.bytes().all(|b| b.is_ascii_digit());
    std::str::from_utf8(code).ok().filter(is_code)?.parse().ok()
}

#[derive(Default)]
struct Body {
    bytes: Vec<u8>,
    size: u64,
    is_broken: bool,
    /// How many bytes were not recorded, where the end says how many there were
    missing: Option<u64>,
}
impl Body {
    fn add(&mut self, offset: Option<u64>, bytes: &[u8]) {
        self.is_broken |= offset != Some(self.size);
        self.bytes.extend_from_slice(bytes);
        self.size = offset.unwrap_or(0).saturating_add(bytes.len() as u64);
    }
    fn end(&mut self, total: Option<u64>) {
        self.is_broken |= total != Some(self.size);
        let missing = total.and_then(|total| total.checked_sub(self.bytes.len() as u64));
        self.missing = missing.filter(|missing| *missing > 0);
    }
}

struct Message {
    channel: Option<u64>,
    size: usize,
}
/// A WebSocket is one long request. Its messages come in pieces, and each direction counts its own bytes. WebTransport
/// is the same with streams that run side by side; each of them is one message here, and what has no stream is a
/// datagram.
#[derive(Default)]
struct Socket {
    /// The direction, stream and size of each message that is over
    messages: Vec<(bool, Option<u64>, usize)>,
    next: [u64; 2],
    open: Ordered<(bool, Option<u64>), Message>,
    /// Streams that had a message
    streams: std::collections::HashSet<(bool, u64)>,
    closed: Option<Closed>,
}
impl Socket {
    fn add(&mut self, r: &Record) -> Result<(), Wrong> {
        let value = r.bytes(Id::Value)?.ok_or(Wrong(Id::Value))?;
        let (flags, channel) = (r.whole(Id::Flags)?.unwrap_or(0), r.whole(Id::Channel)?);
        let (is_sent, offset) = (flags & 1 > 0, r.whole(Id::Offset)?);
        let next = &mut self.next[usize::from(is_sent)];
        let is_hole = offset != Some(*next);
        *next = offset.unwrap_or(0).saturating_add(value.len() as u64);
        // Which stream lost something is not known, so none of this direction is called whole.
        if is_hole {
            let open: Vec<_> = self.open.iter().map(|(key, _)| *key).filter(|key| key.0 == is_sent).collect();
            open.into_iter().for_each(|key| self.finish(key));
        }
        let key = (is_sent, channel);
        if !self.open.has(&key) {
            // The empty end of a stream whose last bytes were already closed by a hole is not a message.
            let had = channel.is_some_and(|channel| is_hole || self.streams.contains(&(is_sent, channel)));
            if had && value.is_empty() {
                return Ok(());
            }
            r.whole(Id::Type)?;
            self.open.set(key, Message { channel, size: 0 });
        }
        if let Some(message) = self.open.get_mut(&key) {
            message.size += value.len();
        }
        if flags & 2 > 0 {
            self.finish(key);
        }
        Ok(())
    }
    fn finish(&mut self, key: (bool, Option<u64>)) {
        let Some(message) = self.open.remove(&key) else { return };
        self.messages.push((key.0, message.channel, message.size));
        self.streams.extend(message.channel.map(|channel| (key.0, channel)));
    }
    fn end(&mut self) {
        let open: Vec<_> = self.open.iter().map(|(key, _)| *key).collect();
        open.into_iter().for_each(|key| self.finish(key));
    }
}

#[derive(Clone, Debug)]
pub struct Closed {
    pub code: u64,
    pub reason: Text,
}
#[derive(Default)]
struct Hop {
    method: Option<Text>,
    status: Option<u64>,
    is_refused: bool,
}
#[derive(Default)]
struct Open {
    id: Option<Text>,
    hops: Vec<Hop>,
    sent: Body,
    got: Body,
    encoding: Vec<Text>,
    socket: Option<Socket>,
}
/// A request that is over
pub struct Finished {
    pub task: Option<u64>,
    pub id: Option<Text>,
    /// Which of its addresses got the body of the request
    pub uploads: Vec<bool>,
    /// The code of a server that did not open a WebSocket
    pub refused: Option<u64>,
    pub error: u64,
    pub socket: Option<(usize, usize, Option<Closed>)>,
    /// Of the body of the request
    pub sent: usize,
    pub is_sent_whole: bool,
    /// Of the answer, without its packing
    pub received: usize,
    pub is_whole: bool,
    pub missing: Option<u64>,
    /// Why the body was not unpacked, so that `received` is of the packed bytes
    pub unread: Option<Text>,
}

pub struct Wire {
    open: Ordered<Option<u64>, Open>,
    unpack: Unpack,
}
impl Wire {
    pub fn new(unpack: Unpack) -> Wire {
        Wire { open: Ordered::default(), unpack }
    }
    pub fn feed(&mut self, r: &Record) -> Result<Option<Finished>, Wrong> {
        let task = r.whole(Id::Task)?;
        let open = self.open.of(task, Open::default);
        let headers = || r.text(Id::Headers);
        match r.kind {
            Kind::NetworkRequest if r.has(Id::Url) => {
                open.id = open.id.take().or(r.text(Id::Request)?.cloned());
                let method = r.text(Id::Method)?.filter(|method| !method.is_empty()).cloned();
                open.hops.push(Hop { method, ..Hop::default() });
            }
            Kind::NetworkRequest => {
                headers()?;
                if let Some(hop) = open.hops.last_mut() {
                    hop.method = r.text(Id::Method)?.cloned();
                }
            }
            Kind::NetworkResponse if r.has(Id::Encoding) => {
                let all = r.text(Id::Encoding)?.cloned().unwrap_or_default();
                open.encoding = all.split(b',').filter(|one| !one.is_empty()).collect();
            }
            Kind::NetworkResponse => {
                let status = r.whole(Id::Result)?;
                if let Some(hop) = open.hops.last_mut() {
                    hop.status = status;
                }
            }
            Kind::NetworkData => {
                let value = r.bytes(Id::Value)?.ok_or(Wrong(Id::Value))?;
                let body = if r.is(Id::Flags) { &mut open.sent } else { &mut open.got };
                body.add(r.whole(Id::Offset)?, value);
            }
            Kind::SocketData => open.socket.get_or_insert_default().add(r)?,
            Kind::NetworkEnd => {
                let error = r.whole(Id::Result)?.unwrap_or(0);
                let (total, count, code) = (r.whole(Id::Total)?, r.whole(Id::Count)?, r.whole(Id::Flags)?);
                let reason = r.bytes(Id::Reason)?.cloned().unwrap_or_else(|| Arc::new([]));
                let Some(mut open) = self.open.remove(&task) else { return Ok(None) };
                if let Some(code) = code {
                    let socket = open.socket.get_or_insert_default();
                    socket.end();
                    socket.closed = Some(Closed { code, reason: Text::utf8(&reason) });
                    let refused = refused(&reason).filter(|_| error != 0);
                    let hop = open.hops.last_mut().filter(|hop| hop.status.is_none());
                    if let (Some(hop), Some(code)) = (hop, refused) {
                        (hop.status, hop.is_refused) = (Some(code), true);
                    }
                    open.sent.end(Some(0));
                    open.got.end(Some(0));
                } else {
                    open.got.end(total);
                    open.sent.end(count);
                }
                return Ok(Some(finish(task, open, error, self.unpack)));
            }
            _ => {}
        }
        Ok(None)
    }
    /// Requests that were still running when the recording ended. Their bodies may be cut.
    pub fn rest(&mut self) -> Vec<Finished> {
        let (all, unpack) = (std::mem::take(&mut self.open), self.unpack);
        let end = |(task, mut open): (Option<u64>, Open)| {
            open.got.is_broken = true;
            if let Some(socket) = &mut open.socket {
                socket.end();
            }
            finish(task, open, 0, unpack)
        };
        all.into_pairs().map(end).collect()
    }
}
/// Which hops sent the body. Chromium sends it again when a redirect keeps the method, and the recorder writes it only
/// once.
fn uploads_of(hops: &[Hop]) -> Vec<bool> {
    let mut all: Vec<bool> = Vec::with_capacity(hops.len());
    for (n, hop) in hops.iter().enumerate() {
        all.push(n == 0 || all[n - 1] && hop.method.is_some() && hop.method == hops[n - 1].method);
    }
    all
}
fn finish(task: Option<u64>, open: Open, error: u64, unpack: Unpack) -> Finished {
    let Open { id, hops, sent, got, encoding, socket } = open;
    let (mut received, mut unread) = (got.bytes.len(), None);
    // Packed bytes with a hole cannot be unpacked, so they are counted as they are.
    if !encoding.is_empty() && !got.is_broken {
        let mut bytes = Some(got.bytes);
        for one in &encoding {
            let Some(packed) = bytes.take() else { break };
            bytes = match unpack(one.as_str().unwrap_or_default(), &packed, MOST) {
                Some(Ok(more)) => Some(more),
                Some(Err(Failed::TooLarge)) => {
                    unread = Some(text!["it is larger than ", (MOST >> 20) as u64, " MB unpacked"]);
                    None
                }
                // For a browser any other name is no packing either.
                None if one.is("br") || one.is("zstd") => {
                    unread = Some(text!["it is packed with ", one, ", which is not unpacked here"]);
                    None
                }
                _ => None,
            };
        }
        received = bytes.map_or(received, |bytes| bytes.len());
    }
    let of_socket = |socket: Socket| {
        let size = socket.messages.iter().map(|(_, _, size)| size).sum();
        (socket.messages.len(), size, socket.closed)
    };
    Finished {
        task,
        id,
        uploads: uploads_of(&hops),
        refused: hops.last().filter(|hop| hop.is_refused).and_then(|hop| hop.status),
        error,
        socket: socket.map(of_socket),
        sent: sent.bytes.len(),
        is_sent_whole: !sent.is_broken,
        received,
        is_whole: !got.is_broken,
        missing: got.missing,
        unread,
    }
}
/// Whether two addresses are the same without what stands behind their `#`
pub fn is_same(a: Option<&Text>, b: Option<&Text>) -> bool {
    let plain = |url: Option<&Text>| url.map(without_hash).unwrap_or_default();
    plain(a) == plain(b)
}
