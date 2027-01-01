//! The core in the memory of whoever asks, for Node and for the C1 page, which can start no program. src/in-core.js is
//! the other side: it writes a question to where `question` says and reads what `answer` gives from `answered`. A VM
//! can stay open in here (core/src/opened.rs): `open` begins with it, and the others go on with that one.
#![deny(unsafe_code)]

use c1_core::fault::Fault;
use c1_core::ir::json::{read, Json};
use c1_core::opened::{Opened, Trace};
use c1_core::taint::origins::{Field, Fields, Place};
use c1_core::trial::asks::Fail;
use c1_core::view::out::{Out, Record};
use c1_core::view::same_handlers::match_handlers;
use c1_core::walk::host::{Asker, Doer, Finder, Host};
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::RefCell;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

/// How many bytes are in use. The memory of WASM never becomes smaller, so its size says only how many there were at most.
static USED: AtomicUsize = AtomicUsize::new(0);
struct Counting;
// SAFETY: all of it is done by `System`.
#[allow(unsafe_code)]
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let at = unsafe { System.alloc(layout) };
        if !at.is_null() {
            USED.fetch_add(layout.size(), Relaxed);
        }
        at
    }
    unsafe fn dealloc(&self, at: *mut u8, layout: Layout) {
        unsafe { System.dealloc(at, layout) };
        USED.fetch_sub(layout.size(), Relaxed);
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let at = unsafe { System.alloc_zeroed(layout) };
        if !at.is_null() {
            USED.fetch_add(layout.size(), Relaxed);
        }
        at
    }
    unsafe fn realloc(&self, at: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let to = unsafe { System.realloc(at, layout, size) };
        if !to.is_null() {
            USED.fetch_sub(layout.size(), Relaxed);
            USED.fetch_add(size, Relaxed);
        }
        to
    }
}
#[global_allocator]
static MEMORY: Counting = Counting;

/// What the other side gives
mod outside {
    #[allow(unsafe_code)] // Rust calls nothing of another language without that word.
    #[link(wasm_import_module = "c1")]
    unsafe extern "C" {
        /// Writes the steps of a trace from `at` on to `to`, `size` bytes. `trace`: its number, from 0
        pub fn read(trace: u32, at: usize, to: *mut u8, size: usize);
        /// Hears how far a walk is and how many bytes are in use, and gives 0 to end it
        pub fn goes_on(trace: u32, look: u32, at: usize, step: f64, used: usize) -> u32;
        /// Says how many letters `found` writes of why a walk was ended, or less than 0 if none was
        pub fn ended(trace: u32) -> i32;
        /// Whether somebody asked for that end: 1, or 0 for a limit
        pub fn is_stopped(trace: u32) -> u32;
        /// Looks for a pattern in a text, both with two bytes for each letter, up to `most` times. Gives how many
        /// numbers `found` writes, or less than 0 when it cannot be looked for.
        pub fn finds(
            pattern: *const u16,
            a: usize,
            flags: *const u8,
            b: usize,
            text: *const u16,
            c: usize,
            most: usize,
        ) -> i32;
        /// Says which fields a text has that goes to this place, if their origins are wanted. Gives how many numbers
        /// `found` writes, or less than 0 for a text that nobody wants. `fields_of` reads them.
        pub fn asks(to: *const u16, a: usize, text: *const u16, b: usize, is_bytes: u32, is_constant: u32) -> i32;
        /// Does a calculation again that is written there, and says what came of it.
        pub fn does(message: *const u8, size: usize) -> u32;
        /// Writes the numbers of the last search or question to `to`
        pub fn found(to: *mut u32);
    }
}
/// Whoever has the steps, and which of its traces this is
struct Outside(u32);
#[allow(unsafe_code)]
impl Host for Outside {
    fn read(&self, at: usize, to: &mut [u8]) {
        // SAFETY: the other side writes no more than `to` has.
        unsafe { outside::read(self.0, at, to.as_mut_ptr(), to.len()) }
    }
    fn goes_on(&self, look: u32, at: usize, step: u64) -> bool {
        // SAFETY: five numbers go out and one comes back.
        unsafe { outside::goes_on(self.0, look, at, step as f64, USED.load(Relaxed)) != 0 }
    }
    fn ended(&self) -> Option<String> {
        // SAFETY: one number comes back.
        let letters = found(unsafe { outside::ended(self.0) })?;
        Some(String::from_utf16_lossy(&letters.iter().map(|unit| *unit as u16).collect::<Vec<_>>()))
    }
    fn is_stopped(&self) -> bool {
        // SAFETY: one number goes out and one comes back.
        unsafe { outside::is_stopped(self.0) != 0 }
    }
    fn finder(&self) -> Finder {
        finds
    }
    fn asker(&self) -> Option<Asker> {
        Some(asks)
    }
    fn doer(&self) -> Option<Doer> {
        Some(does)
    }
}
#[allow(unsafe_code)]
fn finds(pattern: &[u16], flags: &str, text: &[u16], most: usize) -> Option<Vec<u32>> {
    let (a, b, c) = (pattern.len(), flags.len(), text.len());
    // SAFETY: the other side only reads these three, as long as they are.
    found(unsafe { outside::finds(pattern.as_ptr(), a, flags.as_ptr(), b, text.as_ptr(), c, most) })
}
#[allow(unsafe_code)]
fn does(message: &[u8]) -> u32 {
    // SAFETY: the other side only reads it, as long as it is.
    unsafe { outside::does(message.as_ptr(), message.len()) }
}
#[allow(unsafe_code)]
fn asks(to: &[u16], text: &[u16], is_bytes: bool, is_constant: bool) -> Option<Fields> {
    let (a, b) = (to.len(), text.len());
    // SAFETY: the other side only reads these two, as long as they are.
    let count = unsafe { outside::asks(to.as_ptr(), a, text.as_ptr(), b, is_bytes.into(), is_constant.into()) };
    fields_of(&found(count)?)
}
/// How many layers, for each of them its length and its letters, and then five numbers for each field
fn fields_of(all: &[u32]) -> Option<Fields> {
    let (count, mut rest) = all.split_first()?;
    let mut fields = Fields::default();
    for _ in 0..*count {
        let (length, behind) = rest.split_first()?;
        let (layer, behind) = behind.split_at_checked(*length as usize)?;
        fields.layers.push(layer.iter().map(|unit| *unit as u16).collect());
        rest = behind;
    }
    for five in rest.chunks_exact(5) {
        let at = |n: usize| five[n] as usize;
        let place = |n: usize| Place { from: at(n), to: at(n + 1) };
        fields.all.push(Field { whole: place(0), layer: at(2), inner: place(3) });
    }
    Some(fields)
}
#[allow(unsafe_code)]
fn found(count: i32) -> Option<Vec<u32>> {
    let mut all = vec![0; usize::try_from(count).ok()?];
    // SAFETY: it writes as many numbers as it said just now.
    unsafe { outside::found(all.as_mut_ptr()) };
    Some(all)
}

thread_local! {
    static HELD: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) }; // The question, and then the answer
    static OPEN: RefCell<Option<Opened<'static>>> = const { RefCell::new(None) }; // The VM that stays
}
/// Where a question of so many bytes has to go
#[allow(unsafe_code)] // Only for the names: nothing else in this program has them.
#[no_mangle]
pub extern "C" fn question(size: usize) -> *mut u8 {
    HELD.set(vec![0; size]);
    HELD.with_borrow_mut(|held| held.as_mut_ptr())
}
/// Works out the answer, `verb` 0 for `decoders`, 1 for `dispatcher`, 2 for `follow`, 3 for `slice` and 4 for `same`, and
/// says how many bytes it has. Less than 0: they are words for why there is none.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn answer(verb: u32) -> f64 {
    let question = HELD.take();
    let answer = match verb {
        0 => c1_core::decoders(&question, &Outside(0)),
        1 => c1_core::dispatcher(&question, &Outside(0)),
        2 => c1_core::follow(&question, &Outside(0)),
        3 => c1_core::slice(&question, &Outside(0)),
        _ => return said(same(&question)),
    };
    said(answer.map_err(|fault| fault.to_string()))
}
/// Which handlers of two VMs do the same: `[old, next]` in JSON, what `shapes` of an open VM gave for each
fn same(question: &[u8]) -> Result<Vec<u8>, String> {
    let question = std::str::from_utf8(question).map_err(|why| why.to_string())?;
    let question = read(question).map_err(|why| why.to_string())?;
    let Some([old, next]) = question.list() else { return Err("two VMs are needed".into()) };
    let told = match_handlers(old, next).ok_or("these are no shapes of handlers")?;
    Ok(told.json().into_bytes())
}
/// Lays an answer where the other side reads it. Gives how many bytes it has, and less than 0 if they are words for
/// why there is none.
fn said(answer: Result<Vec<u8>, String>) -> f64 {
    let (bytes, sign) = match answer {
        Ok(bytes) => (bytes, 1.0),
        Err(why) => (why.into_bytes(), -1.0),
    };
    let size = bytes.len() as f64 * sign;
    HELD.set(bytes);
    size
}
/// Where the answer lies
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn answered() -> *const u8 {
    HELD.with_borrow(|held| held.as_ptr())
}

/// The hosts of an open VM: its own trace, and one for each time that more inputs are added
static TRACES: [Outside; 8] =
    [Outside(0), Outside(1), Outside(2), Outside(3), Outside(4), Outside(5), Outside(6), Outside(7)];
fn trace_of(number: u32) -> Result<Trace<'static>, String> {
    let host = TRACES.get(number as usize).ok_or("so many traces belong to no VM")?;
    Trace::of(HELD.take(), host).map_err(|fault| fault.to_string())
}
fn with_open(work: impl FnOnce(&mut Opened<'static>) -> Result<Out, String>) -> f64 {
    let answer = OPEN.with_borrow_mut(|open| open.as_mut().ok_or("no VM is open".into()).and_then(work));
    said(answer.map(|out| out.json().into_bytes()))
}
fn on(open: &mut Opened<'static>) -> Result<Out, String> {
    open.go().map_err(|fault: Fault| fault.to_string())
}
/// Opens the trace whose question was written. Nothing in it is lifted yet.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn open() -> f64 {
    OPEN.set(None); // Two of them may not fit into memory.
    let opened = trace_of(0).map(|trace| OPEN.set(Some(Opened::of(trace))));
    said(opened.map(|()| Out::Null.json().into_bytes()))
}
/// One of the places that look like the dispatcher of a VM, 1 for the one that is used the most
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn place(which: u32) -> f64 {
    with_open(|open| open.place(which as usize).map_err(|fault| fault.to_string()))
}
/// Chooses the VM and lifts it. `which`: the place that a person wants, or 0 for the best one. `can_run`: 0 if nobody
/// runs scripts. The slot that a person says is the position in the program was written as a question, or nothing. The
/// answer is that of `go`.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn choose(which: u32, can_run: u32) -> f64 {
    let position = String::from_utf8_lossy(&HELD.take()).into_owned();
    with_open(|open| {
        let position = Some(position).filter(|slot| !slot.is_empty());
        open.choose((which > 0).then_some(which as usize), can_run != 0, position);
        on(open)
    })
}
/// Takes another recording of the same VM, whose question was written. `number`: how many traces were given before it
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn like(number: u32) -> f64 {
    let trace = trace_of(number);
    with_open(|open| open.like(trace?).map_err(|fault| fault.to_string()))
}
/// Goes on with the answer of a script. `fail`: 0 if it was written as a question, else 1 for no memory, 2 for no time
/// and 3 for a script that failed.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn ran(fail: u32) -> f64 {
    let text = HELD.take();
    with_open(|open| {
        open.answered(match fail {
            0 => Ok(String::from_utf8_lossy(&text).into()),
            1 => Err(Fail::Memory),
            2 => Err(Fail::Time),
            _ => Err(Fail::Failed),
        });
        on(open)
    })
}
/// Goes on with the trace of a script, whose question was written. `number`: how many were given before it
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn traced(number: u32) -> f64 {
    let trace = trace_of(number);
    with_open(|open| {
        open.traced(trace?);
        on(open)
    })
}
/// Adds the ways of other inputs.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn widen() -> f64 {
    with_open(|open| {
        open.widen();
        on(open)
    })
}
/// Answers a question to the open VM, a list in JSON. `["says", [[slot, role], …]]` is what a person says of its
/// values.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn ask() -> f64 {
    let question = HELD.take();
    with_open(|open| {
        let question = std::str::from_utf8(&question).map_err(|why| why.to_string())?;
        let question = read(question).map_err(|why| why.to_string())?;
        let asked = question.list().ok_or("a question is a list")?;
        let [Json::Text(what), roles] = asked else { return open.ask(asked) };
        if what.as_str() != Some("says") {
            return open.ask(asked);
        }
        let pair = |pair: &Json| match pair.list()? {
            [slot, role] => Some((slot.text()?.to_owned(), role.text()?.to_owned())),
            _ => None,
        };
        open.says(roles.list().unwrap_or(&[]).iter().filter_map(pair).collect());
        Ok(Record::default().into())
    })
}
/// Gives back what the open VM took.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn close() {
    OPEN.set(None);
}
