//! Where the values of a trace came from, as src/taint.js says it: `follow::follow` answers for a whole trace.

pub mod around;
mod at;
mod buffers;
pub mod bytes;
mod calls;
mod events;
pub mod follow;
pub mod hand;
mod history;
mod letters;
pub mod lists;
mod made_of;
pub mod names;
mod objects;
pub mod ordered;
pub mod origins;
pub mod parts;
pub mod promises;
pub mod sets;
pub mod sources;
pub mod store;
pub mod slice;
mod vm;
mod written;
