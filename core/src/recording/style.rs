//! A picture or a font of a style sheet is asked for when Blink works out the style, and that happens when some code
//! measures the page. Then the recorder names that code, although another line changed the style. In older recordings
//! the text of the script at that place decides whether the code can ask for a picture or a font itself. Since build 53
//! the engine says who changed the style (`Flags` of RequestStart, style_changes.h).

use super::text::Text;
use super::who::{Callers, Step, Who};
use std::sync::Arc;

const AFTER_STYLE: &str = "after a style change; which line changed the style is not recorded";
const WHILE: &str = "asked for while this ran, which can have made the browser work out the style";

#[derive(Clone, Copy, Debug)]
pub struct Style {
    pub sure: u64,
    /// How many lines changed it
    pub lines: u64,
}
/// Whom to name instead. The first step is not among the callers of the innermost one.
pub struct Instead {
    pub stack: Callers,
    pub why: Vec<Step>,
}

fn called_from(stack: &Callers) -> impl Iterator<Item = Step> + '_ {
    stack.named.iter().skip(1).map(|who| Step::by("called from", who.clone()))
}
/// What to say instead when a request for a picture or a font names a script that perhaps only measured, or nothing
/// when the script asked itself. `loads` says whether the code of the innermost caller can ask for something.
pub fn after_style(
    kind: Option<&Text>,
    stack: &Callers,
    style: Option<Style>,
    loads: impl FnOnce(&Who) -> bool,
) -> Option<Instead> {
    let first: Option<&Arc<Who>> = stack.named.first();
    let Some(Style { sure, lines }) = style else {
        let first = first.filter(|_| kind.is_some_and(|kind| kind.is("image") || kind.is("font")))?;
        if loads(first) {
            return None;
        }
        let mut why = vec![Step::gap(AFTER_STYLE), Step::by(WHILE, first.clone())];
        why.extend(called_from(stack));
        return Some(Instead { stack: Callers::default(), why });
    };
    let nobody = |why| Some(Instead { stack: Callers::default(), why });
    match (sure, first) {
        (0, _) => None,
        (1, Some(first)) => {
            let mut why = vec![Step::by("a script changed the style that shows it", first.clone())];
            why.extend(called_from(stack));
            Some(Instead { stack: stack.clone(), why })
        }
        (3, _) => nobody(vec![Step::gap("a style asked for it, and no script changed that style")]),
        _ => {
            let how = match lines {
                0 | 1 => "which line changed the style is not known".to_string(),
                _ => format!("one of {lines} lines that changed the style, and not known which"),
            };
            let mut why = vec![Step::gap(format!("after a style change: {how}"))];
            if let Some(first) = first {
                why.push(Step::by("changed the style last", first.clone()));
                why.extend(called_from(stack));
            }
            nobody(why)
        }
    }
}
