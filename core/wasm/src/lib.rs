//! The core in the memory of whoever asks, for Node and for the C1 page, which can start no program. src/core.js is the
//! other side: it writes a question to where `question` says and reads what `answer` gives from `answered`.
#![deny(unsafe_code)]

use c1_core::taint::origins::{Field, Fields, Place};
use c1_core::walk::host::{Asker, Doer, Finder, Host};
use std::cell::RefCell;

/// What the other side gives
mod outside {
    #[allow(unsafe_code)] // Rust calls nothing of another language without that word.
    #[link(wasm_import_module = "c1")]
    unsafe extern "C" {
        /// Writes the steps from `at` on to `to`, `size` bytes
        pub fn read(at: usize, to: *mut u8, size: usize);
        /// Hears how far a walk is, and gives 0 to end it
        pub fn goes_on(look: u32, at: usize, step: f64) -> u32;
        /// Looks for a pattern in a text, both with two bytes for each letter, up to `most` times. Gives how many numbers
        /// `found` writes, or less than 0 when it cannot be looked for.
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
struct Outside;
#[allow(unsafe_code)]
impl Host for Outside {
    fn read(&self, at: usize, to: &mut [u8]) {
        // SAFETY: the other side writes no more than `to` has.
        unsafe { outside::read(at, to.as_mut_ptr(), to.len()) }
    }
    fn goes_on(&self, look: u32, at: usize, step: u64) -> bool {
        // SAFETY: three numbers go out and one comes back.
        unsafe { outside::goes_on(look, at, step as f64) != 0 }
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
}
/// Where a question of so many bytes has to go
#[allow(unsafe_code)] // Only for the names: nothing else in this program has them.
#[no_mangle]
pub extern "C" fn question(size: usize) -> *mut u8 {
    HELD.set(vec![0; size]);
    HELD.with_borrow_mut(|held| held.as_mut_ptr())
}
/// Works out the answer, `verb` 0 for `decoders`, 1 for `dispatcher`, 2 for `follow` and 3 for `slice`, and says how many bytes
/// it has./// Less than 0: they are words for why there is none.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn answer(verb: u32) -> f64 {
    let question = HELD.take();
    let answer = match verb {
        0 => c1_core::decoders(&question, &Outside),
        1 => c1_core::dispatcher(&question, &Outside),
        2 => c1_core::follow(&question, &Outside),
        _ => c1_core::slice(&question, &Outside),
    };
    let (bytes, sign) = match answer {
        Ok(bytes) => (bytes, 1.0),
        Err(fault) => (fault.to_string().into_bytes(), -1.0),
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
