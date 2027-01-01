//! The core in the memory of whoever asks, for Node and for the C1 page, which can start no program. src/core.js is the
//! other side: it writes a question to where `question` says and reads what `answer` gives from `answered`.
#![deny(unsafe_code)]

use c1_core::walk::host::{Host, Script};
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
    // No verb gives the code of a program yet, which is all that asks for this.
    fn script(&self, _: &str) -> Script {
        Script::Missing
    }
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
/// Works out the answer, `verb` 0 for `decoders` and 1 for `dispatcher`, and says how many bytes it has. Less than 0:
/// they are words for why there is none.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn answer(verb: u32) -> f64 {
    let question = HELD.take();
    let answer = match verb {
        0 => c1_core::decoders(&question, &Outside),
        _ => c1_core::dispatcher(&question, &Outside),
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
