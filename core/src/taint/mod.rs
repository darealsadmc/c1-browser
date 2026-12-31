//! Where the values of a trace came from, as src/taint.js says it: `follow::follow` answers for a whole trace. C1 does not
//! use it yet.

mod at;
mod buffers;
pub mod bytes;
mod calls;
mod events;
pub mod follow;
pub mod hand;
mod letters;
pub mod lists;
mod made_of;
pub mod names;
mod objects;
pub mod ordered;
pub mod parts;
pub mod promises;
pub mod sets;
pub mod sources;
pub mod store;
mod written;
