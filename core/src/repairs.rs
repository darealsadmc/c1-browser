//! Faults of the JavaScript that only the Rust repairs. Both are compared until the JavaScript is gone, and a repair
//! would be a difference there. So who compares switches all of them off, and every other fault still shows. This
//! goes together with the JavaScript.

use std::sync::atomic::{AtomicBool, Ordering};

static ARE_ON: AtomicBool = AtomicBool::new(true);

pub fn switch_off() {
    ARE_ON.store(false, Ordering::Relaxed);
}
pub fn are_on() -> bool {
    ARE_ON.load(Ordering::Relaxed)
}
