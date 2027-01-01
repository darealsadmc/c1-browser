//! Questions to whoever can run a script. The core runs nothing itself, and the page can only answer later. So a part
//! that needs an answer ends with the script that is to be run, and is begun again when the answer is there: with the
//! same answers it comes to the same place.

use crate::fault::Fault;
use std::rc::Rc;

/// Why a script gave no text
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fail {
    /// It needed more than it may have.
    Memory,
    Time,
    Failed,
}
pub type Answer = Result<Rc<str>, Fail>;
/// Why a part did not come to its end
#[derive(Debug)]
pub enum Stop {
    /// This script has to be run first.
    Ask(String),
    Fault(Fault),
}
impl From<Fault> for Stop {
    fn from(fault: Fault) -> Self {
        Stop::Fault(fault)
    }
}

/// The answers so far, in the order in which they were asked for
#[derive(Default)]
pub struct Asks {
    answers: Vec<Answer>,
    next: usize,
}
impl Asks {
    pub fn answered(&mut self, answer: Answer) {
        self.answers.push(answer);
    }
    /// Before a part is begun again
    pub fn again(&mut self) {
        self.next = 0;
    }
    /// The script is only written if it has to be run.
    pub fn ask(&mut self, script: impl FnOnce() -> String) -> Result<Answer, Stop> {
        let answer = self.answers.get(self.next).cloned();
        self.next += 1;
        answer.ok_or_else(|| Stop::Ask(script()))
    }
}
