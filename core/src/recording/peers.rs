//! WebRTC as conversations: one per data channel, and one per connection for how the two computers found each other.
//! The page process records it, because the network service only ever sees it encrypted.

use super::text::Text;
use crate::text;
use std::collections::{HashMap, VecDeque};

// Of one channel: messages, and their bytes. The first and the newest stay; what is between them makes room.
const KEPT: usize = 2000;
const KEPT_BYTES: usize = 32 << 20;

/// A piece of the conversation
#[derive(Debug)]
pub struct Said {
    pub label: Text,
    /// 1 text, 2 binary, 3 description, 4 candidate
    pub kind: u64,
    pub is_sent: bool,
    pub size: u64,
    pub bytes: std::sync::Arc<[u8]>,
}
/// What is known of a channel or a connection so far
#[derive(Clone, Debug, Default)]
pub struct Talk {
    pub is_setup: bool,
    pub url: Text,
    pub sent: f64,
    pub received: f64,
    pub messages: usize,
    pub cut: usize,
    /// How many had to make room
    pub left: usize,
    pub own_addresses: Vec<Text>,
    pub other_addresses: Vec<Text>,
}
#[derive(Default)]
struct Peer {
    talk: Talk,
    /// Of the messages that are kept
    sizes: VecDeque<usize>,
    size: usize,
}
impl Peer {
    fn keep(&mut self, size: usize) {
        self.sizes.push_back(size);
        self.size += size;
        while self.sizes.len() > KEPT || self.size > KEPT_BYTES && self.sizes.len() > 2 {
            self.size -= self.sizes.remove(KEPT.min(self.sizes.len()) >> 1).unwrap_or(0);
            self.talk.left += 1;
        }
    }
}

/// "candidate:842163049 1 udp 1677729535 203.0.113.7 46154 typ srflx ..." names the address the page learns or connects
/// to.
fn address_of(candidate: &[u8]) -> Option<Text> {
    let candidate = String::from_utf8_lossy(candidate);
    let words: Vec<&str> = candidate.split(' ').collect();
    let word = |n: usize| words.get(n).copied().filter(|word| !word.is_empty());
    let kind = word(7).map_or(String::new(), |kind| format!(" ({kind})"));
    Some(text![word(4)?, ":", word(5)?, kind])
}

/// By process and channel
pub type Key = (u32, Option<u64>);
#[derive(Default)]
pub struct Peers(HashMap<Key, Peer>);
impl Peers {
    /// The conversation with this in it, how many bytes of it are kept, and whether it is new
    pub fn add(&mut self, key: Key, said: &Said) -> (Talk, usize, bool) {
        let is_new = !self.0.contains_key(&key);
        let peer = self.0.entry(key).or_default();
        let talk = &mut peer.talk;
        if is_new {
            talk.is_setup = matches!(said.kind, 3 | 4);
            let label = if said.label.is_empty() { Text::from("(no name)") } else { said.label.clone() };
            talk.url = if talk.is_setup { Text::from("webrtc:connection") } else { text!["webrtc:", label] };
        }
        talk.messages += 1;
        talk.cut += usize::from(said.bytes.len() as u64 != said.size);
        *(if said.is_sent { &mut talk.sent } else { &mut talk.received }) += said.size as f64;
        if let Some(address) = address_of(&said.bytes).filter(|_| said.kind == 4) {
            let list = if said.is_sent { &mut talk.own_addresses } else { &mut talk.other_addresses };
            if !list.contains(&address) {
                list.push(address);
            }
        }
        peer.keep(said.bytes.len());
        (peer.talk.clone(), peer.size, is_new)
    }
}
