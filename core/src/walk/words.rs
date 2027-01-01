//! What V8 calls its objects and built-in functions, each text once, and what is known of a function by its name. The
//! lists are those of src/shadow.js.

use std::collections::HashMap;

pub type Word = u32;

const PURE: &str = "\
imul fromCharCode fromCodePoint charCodeAt codePointAt charAt at apply call abs ceil floor round trunc \
sign sqrt pow min max log exp sin cos tan atan atan2 clz32 fround hypot cbrt log2 log10 String Number Boolean parseInt \
parseFloat toString valueOf slice substring substr indexOf join concat bind keys isArray from get has hasOwn \
hasOwnProperty split";
const WRITES: &str = "copyWithin fill reverse set shift sort splice unshift";
const WRITES_FIRST: &str = "assign defineProperty defineProperties deleteProperty getRandomValues set setPrototypeOf";
const GOES_OVER: &str = "every filter find findIndex flatMap forEach map some";
const CALLS_AT_ONCE: &str = "\
forEach getOrInsertComputed map flatMap filter find findIndex findLast findLastIndex some every reduce reduceRight \
sort toSorted from groupBy replace replaceAll";
const MATH: &str = "\
abs acos acosh asin asinh atan atanh atan2 ceil cbrt expm1 clz32 cos cosh exp floor fround hypot imul \
log log1p log2 log10 max min pow random round sign sin sinh sqrt tan tanh trunc E LN10 LN2 LOG10E LOG2E PI SQRT1_2 \
SQRT2 f16round";

/// Whether a function of the language with this name writes into an object that it gets
pub fn is_writing(name: &str) -> bool {
    [WRITES, WRITES_FIRST].iter().any(|list| list.split(' ').any(|one| one == name))
}
/// Whether it gives the same for the same and changes nothing, as `isPureName` of src/shadow.js says
pub fn is_pure_name(name: &str) -> bool {
    !matches!(name, "apply" | "call") && PURE.split(' ').any(|one| one == name)
}
/// Of `what` of an object
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum What {
    Array,
    Object,
    Typed,
    Function,
    Native,
    Bound,
    Scope,
    /// One of several that are the same scope of the code, see src/scope-copies.js
    Copied,
    Else,
}
impl What {
    /// As the trace says it
    pub fn of(what: &[u8]) -> What {
        match what {
            b"Array" => What::Array,
            b"object" => What::Object,
            b"typed" => What::Typed,
            b"function" => What::Function,
            b"native" => What::Native,
            b"bound" => What::Bound,
            _ => What::Else,
        }
    }
}
#[derive(Clone, Copy, Default)]
pub struct About {
    pub is_pure: bool,
    pub writes: bool,
    pub writes_first: bool,
    pub goes_over: bool,
    pub is_math: bool,
    pub makes_code: bool,
    /// It calls the function that it gets until it is over, and never again.
    pub calls_at_once: bool,
}
#[derive(Clone)]
pub struct Words {
    all: Vec<(Box<str>, About)>,
    by_text: HashMap<Box<str>, Word>,
}
impl Default for Words {
    fn default() -> Self {
        Words::new()
    }
}
impl Words {
    pub fn new() -> Self {
        let mut words = Words { all: Vec::new(), by_text: HashMap::new() };
        words.of("");
        words
    }
    /// One character for each byte, as the recording has them
    pub fn of_bytes(&mut self, bytes: &[u8]) -> Word {
        match std::str::from_utf8(bytes) {
            Ok(text) if text.is_ascii() => self.of(text),
            _ => self.of(&bytes.iter().map(|b| *b as char).collect::<String>()),
        }
    }
    pub fn of(&mut self, text: &str) -> Word {
        if let Some(word) = self.by_text.get(text) {
            return *word;
        }
        let is_in = |list: &str| list.split_ascii_whitespace().any(|one| one == text);
        let is_word = |rest: &str| rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        let about = About {
            is_pure: is_in(PURE),
            writes: is_in(WRITES),
            writes_first: is_in(WRITES_FIRST),
            goes_over: is_in(GOES_OVER),
            calls_at_once: is_in(CALLS_AT_ONCE),
            is_math: is_in(MATH),
            makes_code: text == "eval" || text.strip_suffix("Function").is_some_and(is_word),
        };
        let word = self.all.len() as Word;
        self.all.push((text.into(), about));
        self.by_text.insert(text.into(), word);
        word
    }
    pub fn text(&self, word: Word) -> &str {
        &self.all[word as usize].0
    }
    pub fn about(&self, word: Word) -> About {
        self.all[word as usize].1
    }
}
