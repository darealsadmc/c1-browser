//! Where the values of a trace came from, as src/taint.js says it. So far: the sets of sources, and the nodes that only
//! this part has. C1 does not use it yet.

pub mod bytes;
pub mod lists;
pub mod names;
pub mod ordered;
pub mod parts;
pub mod promises;
pub mod sets;
pub mod sources;
pub mod store;
