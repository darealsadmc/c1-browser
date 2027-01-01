//! Whether the code around a VM sends what the VM gave it: returned, left in a list or a variable, or handed to one of
//! its functions. The values of the page are followed with the VM as the only source that is asked for.

use super::at::{Taint, MOST_OPEN};
use super::hand::{Handed, Wanted};
use super::sets::How;
use super::vm::Vm;
use crate::fault::Fault;
use crate::lifted::Lifted;
use crate::table::Bytes;
use crate::view::out::{Out, Record};
use crate::walk::host::Host;
use crate::walk::search::{known, size_of_steps, Known};
use crate::walk::state::{LongTexts, Settings, State};
use crate::walk::Walk;

/// A place to which code outside of the VM handed something that is made of what the VM gave
#[derive(Clone, PartialEq, Debug)]
pub struct Left {
    pub to: Vec<u16>,
    pub argument: usize,
    /// Where it lies in what was given
    pub path: Vec<Vec<u16>>,
    /// Otherwise it got an object of which only something is known to come from the VM.
    pub is_sure: bool,
}
#[derive(Default, Debug)]
pub struct Around {
    /// Each place once
    pub sent: Vec<Left>,
    /// The same for cookies
    pub kept: Vec<Left>,
    /// The host stopped the walk, so there can be more.
    pub is_ended: bool,
}
impl Around {
    /// `{ sent, kept, ended }` as src/sent-by-caller.js gives it. `why`: what the host says when it stopped the walk
    pub fn told(&self, why: &str) -> Out {
        let all = |all: &[Left]| Out::list(all.iter().map(Left::told));
        let told = Record::default().with("sent", all(&self.sent)).with("kept", all(&self.kept));
        told.with_some("ended", self.is_ended.then_some(why)).into()
    }
}
impl Left {
    fn told(&self) -> Record {
        let path = Out::List(self.path.iter().cloned().map(Out::Text).collect());
        let to = Record::default().with("to", Out::Text(self.to.clone())).with("argument", self.argument);
        to.with("path", path).with("isSure", self.is_sure)
    }
}

/// Whether something leaves the page there. An address of an image is a request too.
pub fn is_sent(to: &str) -> bool {
    let last = to.rsplit('.').next().unwrap_or(to);
    matches!(last, "sendBeacon" | "fetch" | "send" | "postMessage" | "setRequestHeader")
        || matches!(to, "open" | "XMLHttpRequest.open" | "Window.open")
        || matches!(to, "Location.assign" | "Location.replace" | "Location.href =")
        || to.ends_with(".src =")
        || to.strip_suffix(".location =").is_some_and(is_word)
}
fn is_word(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// The question is that of `Whole`, and only its first part is read. `sends`: which names of what was called or written
/// count as sending, `is_sent` for a page.
pub fn sent_around(
    question: &[u8],
    host: &dyn Host,
    lifted: &Lifted,
    sends: &dyn Fn(&str) -> bool,
) -> Result<Around, Fault> {
    let bytes = &mut Bytes::new(question);
    let Known { code, constants, in_source, mut texts, mut shared } = known(bytes)?;
    let size = size_of_steps(bytes)?;
    let long = LongTexts::new(&constants, in_source, &shared, &mut texts);
    let settings = Settings::default();
    let mut state = State::new(&code, &settings, &mut shared, texts, long);
    let taint = Taint::new(&mut state, MOST_OPEN, Wanted::default(), Some(Vm::of(lifted)), host.finder());
    let mut walk = Walk::new(state, taint, host, size);
    let is_ended = match walk.run() {
        Ok(()) => false,
        Err(Fault::Stopped) => true,
        Err(fault) => return Err(fault),
    };
    let taint = &walk.eyes;
    let mut around = Around { is_ended, ..Around::default() };
    for one in taint.handed.iter().filter(|one| !one.in_vm) {
        let to = String::from_utf16_lossy(&one.to);
        let list = if sends(&to) {
            &mut around.sent
        } else if to.ends_with(".cookie =") {
            &mut around.kept
        } else {
            continue;
        };
        let how = |how: How| one.pieces.iter().any(|piece| taint.how_by_vm(piece.from) == Some(how));
        let is_sure = how(How::Value);
        if is_sure || how(How::Maybe) {
            add(list, one, is_sure);
        }
    }
    Ok(around)
}
fn add(list: &mut Vec<Left>, one: &Handed, is_sure: bool) {
    let is_it = |left: &&mut Left| left.to == one.to && left.argument == one.argument && left.path[..] == one.path[..];
    match list.iter_mut().find(is_it) {
        Some(left) => left.is_sure |= is_sure,
        None => {
            let (to, path) = (one.to.clone(), one.path.to_vec());
            list.push(Left { to, argument: one.argument, path, is_sure });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::is_sent;

    #[test]
    fn what_leaves_the_page() {
        let sent =
            ["fetch", "Window.fetch", "Navigator.sendBeacon", "WebSocket.send", "XMLHttpRequest.setRequestHeader"];
        let other = ["Image.src =", "open", "Window.open", "Location.href =", "Window.location =", "Location.replace"];
        for name in sent.into_iter().chain(other) {
            assert!(is_sent(name), "{name}");
        }
        for name in ["prefetch", "IDBFactory.open", "String.replace", "Image.srcset =", "A.b.location =", ".location ="]
        {
            assert!(!is_sent(name), "{name}");
        }
    }
}
