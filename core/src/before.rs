//! What a lift knows of the time before the first instruction ran: src/before-run.js. A variable in a scope has the
//! number of that in its name, `c12.x`.

use crate::lifted::Place;
use std::collections::HashMap;

/// Whom an object came from
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Passed {
    #[default]
    No,
    /// A call got it in which the program runs.
    Now,
    /// All calls that got it were over before, such as `new VM(code, constants)`.
    Early,
}
/// What was put into a place
#[derive(Clone, Copy, Debug, Default)]
pub struct Put {
    /// The interpreter put it there, and made it of nothing that came in.
    pub is_own: bool,
    /// The code of the page worked this number out.
    pub is_of_code: bool,
    /// A value of the code stands there.
    pub is_said: bool,
    /// It was put there on a way that an input chose.
    pub is_chosen: bool,
    /// It is that in every run.
    pub is_fixed: bool,
    /// Somebody wrote to it. In an object of a literal the code says what any other place holds.
    pub is_written: bool,
}
#[derive(Clone, Copy, Debug, Default)]
pub struct Object {
    /// The code of the interpreter made it.
    pub is_made: bool,
    /// It stands in the code with all that is in it, `{ PC: 4 }`.
    pub is_literal: bool,
    /// A function of the browser got it.
    pub is_lost: bool,
    /// A map that nobody has put anything into
    pub is_empty_map: bool,
    /// An input found it among others.
    pub is_picked: bool,
    pub passed: Passed,
    /// The interpreter was made with it, and the call that runs the program got something else.
    pub is_set_up_with: bool,
}
#[derive(Clone, Debug, Default)]
pub struct Before {
    pub places: HashMap<Place, Put>,
    pub objects: HashMap<u32, Object>,
    /// An input chose one of several ways. What is written on one of them can be something else the next time.
    pub is_decided: bool,
    /// One chose the way to the interpreter itself, so to all that was put anywhere.
    pub is_chosen: bool,
}
impl Before {
    fn put(&self, place: Place) -> Put {
        let mut put = self.places.get(&place).copied().unwrap_or_default();
        put.is_chosen |= self.is_chosen;
        let Place::Entry(id, _) = place else { return put };
        if put.is_written || !self.object(id).is_literal {
            return put;
        }
        Put { is_own: true, is_said: true, is_fixed: !self.is_decided, ..put }
    }
    pub fn object(&self, id: u32) -> Object {
        self.objects.get(&id).copied().unwrap_or_default()
    }
    pub fn is_own(&self, place: Place) -> bool {
        self.put(place).is_own
    }
    pub fn is_of_code(&self, place: Place) -> bool {
        self.put(place).is_of_code
    }
    pub fn is_said(&self, place: Place) -> bool {
        self.put(place).is_said
    }
    pub fn is_chosen(&self, place: Place) -> bool {
        self.put(place).is_chosen
    }
    pub fn is_fixed(&self, place: Place) -> bool {
        self.put(place).is_fixed
    }
    /// Learns that an object lay in a place, and says whether that is new. V8 makes what stands in a literal together
    /// with it, so nothing tells of it before somebody reads it. It came from whom the literal came from.
    pub fn finds(&mut self, place: Place, id: u32) -> bool {
        let Place::Entry(holder, _) = place else { return false };
        let (around, own) = (self.object(holder), self.object(id));
        let is_written = self.places.get(&place).is_some_and(|put| put.is_written);
        if own.is_made || own.is_lost || is_written || !around.is_literal {
            return false;
        }
        let passed = match (own.passed, around.passed) {
            (Passed::Now, _) | (_, Passed::Now) => Passed::Now,
            (Passed::No, passed) | (passed, _) => passed,
        };
        let now = Object {
            is_made: true,
            is_literal: true,
            is_picked: own.is_picked || around.is_picked,
            passed,
            is_set_up_with: own.is_set_up_with && around.is_set_up_with,
            ..own
        };
        self.objects.insert(id, now);
        true
    }
}
