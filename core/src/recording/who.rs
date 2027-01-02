//! Who did something, and why: places in scripts, and the steps that led to them.

use super::address::HIDDEN;
use super::text::Text;
use std::sync::Arc;

/// A place in a script, and the function around it
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct Who {
    pub url: Text,
    /// Its number in the session
    pub script: Option<usize>,
    /// It begins somewhere inside a file of HTML
    pub is_inline: bool,
    pub line: u32,
    pub column: u32,
    pub function: Text,
    /// Where the function begins and ends in the text of the script
    pub range: Option<(u64, u64)>,
    /// A script of a site the person has hidden: no name, address, line or function
    pub is_hidden: bool,
    /// Only an address: that of a server
    pub is_address: bool,
}
impl Who {
    pub fn nobody() -> Who {
        Who { url: Text::from(HIDDEN), is_hidden: true, ..Who::default() }
    }
    pub fn server(url: Option<Text>) -> Arc<Who> {
        Arc::new(Who { url: url.unwrap_or_default(), is_address: true, ..Who::default() })
    }
    /// Code outside any function, and functions without a name, are said to be that.
    pub fn named(self: &Arc<Who>) -> Arc<Who> {
        if self.is_hidden || !self.function.is_empty() {
            return self.clone();
        }
        let function = Text::from(if self.range.is_some() { "(no name)" } else { "(top level)" });
        Arc::new(Who { function, ..Who::clone(self) })
    }
}

/// The places of a stack, from the inside out
#[derive(Clone, Debug)]
pub struct Callers {
    pub raw: Arc<[Arc<Who>]>,
    /// The same with a word for each function without a name
    pub named: Arc<[Arc<Who>]>,
}
impl Default for Callers {
    fn default() -> Self {
        Callers { raw: Arc::new([]), named: Arc::new([]) }
    }
}
impl Callers {
    pub fn new(raw: Vec<Arc<Who>>) -> Callers {
        Callers { named: raw.iter().map(Who::named).collect(), raw: raw.into() }
    }
}

/// One step on the way to why something happened: what happened and who did it, or what is not known
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Step {
    pub what: Option<Text>,
    pub gap: Option<Text>,
    pub who: Option<Arc<Who>>,
}
impl Step {
    pub fn what(what: impl Into<Text>) -> Step {
        Step { what: Some(what.into()), gap: None, who: None }
    }
    pub fn by(what: impl Into<Text>, who: Arc<Who>) -> Step {
        Step { what: Some(what.into()), gap: None, who: Some(who) }
    }
    pub fn gap(gap: impl Into<Text>) -> Step {
        Step { what: None, gap: Some(gap.into()), who: None }
    }
    pub fn hidden() -> Step {
        Step::what(HIDDEN)
    }
}

/// The way to an event. Most of it is the same for many events, so that part is shared.
#[derive(Clone, Debug, Default)]
pub struct Why {
    pub own: Arc<[Step]>,
    /// Who called. The steps before this name the innermost one.
    pub callers: Option<Arc<[Arc<Who>]>>,
    pub has_more_callers: bool,
    pub behind: Arc<[Step]>,
}
impl Why {
    pub fn steps(&self) -> Vec<Step> {
        let mut all = self.own.to_vec();
        let callers = self.callers.iter().flat_map(|all| all.iter().skip(1));
        all.extend(callers.map(|who| Step::by("called from", who.clone())));
        all.extend(self.has_more_callers.then(|| Step::gap("more callers than are kept")));
        all.extend_from_slice(&self.behind);
        all
    }
}
impl From<Vec<Step>> for Why {
    fn from(own: Vec<Step>) -> Why {
        Why { own: own.into(), ..Why::default() }
    }
}
