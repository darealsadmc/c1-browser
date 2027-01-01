//! What is known of functions and classes by their name: src/taint-names.js. A name of which nothing is known belongs
//! to the outside: what such a function gives is a source, and what it is given has left the script.

/// Several facts about one name
#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub struct Facts(u32);

const LISTS: [(Facts, &str); 14] = [
    (
        Facts::PASSES,
        "[Symbol.iterator] abs acos acosh apply Array asin asinh asIntN assign asUintN at atan atan2 atanh atob \
         BigInt bind Boolean btoa call cbrt ceil charAt charCodeAt clz32 codePointAt concat cos cosh decode decodeURI \
         decodeURIComponent encode encodeInto encodeURI encodeURIComponent endsWith entries escape every exec exp \
         expm1 filter find findIndex findLast findLastIndex flat flatMap floor forEach freeze from fromCharCode \
         fromCodePoint fromEntries fround get has hasOwn hasOwnProperty hypot imul includes indexOf isArray isFinite \
         isInteger isNaN isSafeInteger join keys lastIndexOf log log10 log1p log2 map match matchAll max min \
         normalize Number Object of padEnd padStart parse parseFloat parseInt pow reduce reduceRight repeat replace \
         replaceAll round seal search sign sin sinh slice some split sqrt startsWith String stringify subarray substr \
         substring tan tanh test toFixed toLowerCase toPrecision toReversed toSorted toSpliced toString toUpperCase \
         trim trimEnd trimStart trunc unescape valueOf values with",
    ),
    (Facts::PROMISES, "all allSettled any race reject resolve try withResolvers"),
    (
        Facts::CHANGES,
        "add clear copyWithin delete fill next pop push reverse set shift sort splice unshift return throw",
    ),
    (
        Facts::CALLS,
        "every filter find findIndex findLast findLastIndex flatMap from groupBy map parse reduce reduceRight replace \
         replaceAll some sort stringify toSorted",
    ),
    (Facts::JOINS, "concat join replace replaceAll stringify toString"),
    (Facts::EACH, "every filter find findIndex flatMap forEach map some"),
    (Facts::ASKS, "every find findIndex findLast findLastIndex some"),
    (Facts::TAKES, "at find findLast get pop shift"),
    (Facts::WHOLE, "decode encode exec filter from match matchAll parse slice split toReversed toSorted"),
    (
        Facts::OBJECTS,
        "create defineProperties defineProperty deleteProperty getOwnPropertyDescriptor getOwnPropertyDescriptors \
         getOwnPropertyNames getOwnPropertySymbols getPrototypeOf groupBy is isExtensible isFrozen isPrototypeOf \
         isSealed ownKeys preventExtensions propertyIsEnumerable setPrototypeOf __defineGetter__ __defineSetter__ \
         __lookupGetter__ __lookupSetter__",
    ),
    (
        Facts::ABOUT,
        "create deleteProperty getOwnPropertySymbols getPrototypeOf is isExtensible isFrozen isPrototypeOf isSealed \
         preventExtensions propertyIsEnumerable setPrototypeOf __lookupGetter__ __lookupSetter__",
    ),
    (Facts::DEFINES, "assign defineProperties defineProperty set setPrototypeOf"),
    (Facts::CIPHERS, "digest encrypt decrypt sign verify importKey exportKey deriveKey deriveBits wrapKey unwrapKey"),
    (Facts::HOLDS, "Blob CryptoKey File FormData Headers Request Response TextDecoder TextEncoder URL URLSearchParams"),
];

impl Facts {
    /// A function of the language that asks nobody: what it gives is made of what it was given.
    pub const PASSES: Facts = Facts(1);
    /// The same for a function of Promise itself. What it is given comes out of the promise.
    pub const PROMISES: Facts = Facts(1 << 1);
    /// It changes what it is called on.
    pub const CHANGES: Facts = Facts(1 << 2);
    /// `getUint8` and the like, of a DataView
    pub const VIEW: Facts = Facts(1 << 3);
    /// It calls a function that it is given, and what that one gives goes into its result.
    pub const CALLS: Facts = Facts(1 << 4);
    /// The text that it gives holds several things side by side.
    pub const JOINS: Facts = Facts(1 << 5);
    /// It calls a function that it is given with one entry of a list after the other.
    pub const EACH: Facts = Facts(1 << 6);
    /// It stops at the first entry for which the function says yes, or no.
    pub const ASKS: Facts = Facts(1 << 7);
    /// It gives one entry of a list or Map, and nobody can say which one without following every entry.
    pub const TAKES: Facts = Facts(1 << 8);
    /// Everything in what it gives is made of the one text or list that it is given.
    pub const WHOLE: Facts = Facts(1 << 9);
    /// It writes what the browser knows over all that was in a list.
    pub const FILLS: Facts = Facts(1 << 10);
    /// A function of Object, of Reflect or of every object. With an object of the script it asks nothing of the browser.
    /// toLocaleString is none of them: it shows the language of the visitor.
    pub const OBJECTS: Facts = Facts(1 << 11);
    /// Of these, one that answers with an object as it is, or whether something is so. What is in the object is no part
    /// of the answer.
    pub const ABOUT: Facts = Facts(1 << 12);
    /// A class that builds something out of what it is given
    pub const BUILDS: Facts = Facts(1 << 13);
    pub const DEFINES: Facts = Facts(1 << 14);
    pub const MAPS: Facts = Facts(1 << 15);
    /// A class of the language. What it is given goes nowhere, and what it makes holds nothing else.
    pub const PLAIN: Facts = Facts(1 << 16);
    /// A function of SubtleCrypto whose result is made of what it is given. generateKey() makes something new.
    pub const CIPHERS: Facts = Facts(1 << 17);
    /// A class of the browser that only holds what it is given
    pub const HOLDS: Facts = Facts(1 << 18);
    /// An object of the language that holds constants
    pub const SPACES: Facts = Facts(1 << 19);
    /// Two of this class can show the same bytes.
    pub const SHARES: Facts = Facts(1 << 20);

    /// Each name is asked once, and whoever asks keeps the answer.
    pub fn of(name: &str) -> Facts {
        let mut all = Facts::default();
        for (fact, list) in LISTS {
            all.set(fact, list.split_ascii_whitespace().any(|one| one == name));
        }
        let is_array = name.strip_suffix("Array").is_some_and(is_word);
        let is_error = name.strip_suffix("Error").is_some_and(is_word);
        let is_map = matches!(name, "Map" | "WeakMap");
        let builds = matches!(name, "Object" | "Map" | "Set" | "RegExp" | "String" | "Number" | "Boolean");
        let is_plain = matches!(
            name,
            "ArrayBuffer"
                | "SharedArrayBuffer"
                | "DataView"
                | "Date"
                | "WeakMap"
                | "WeakSet"
                | "WeakRef"
                | "Proxy"
                | "Promise"
                | "Function"
                | "Symbol"
                | "BigInt"
        );
        all.set(Facts::VIEW, is_of_view(name));
        all.set(Facts::FILLS, fills(name));
        all.set(Facts::BUILDS, builds || is_array || is_error);
        all.set(Facts::MAPS, is_map);
        all.set(Facts::PLAIN, is_plain || builds || is_array || is_error);
        all.set(Facts::SPACES, matches!(name, "Atomics" | "Intl" | "JSON" | "Math" | "Reflect"));
        all.set(Facts::SHARES, name == "DataView" || (is_array && name != "Array"));
        all
    }
    fn set(&mut self, fact: Facts, is_so: bool) {
        if is_so {
            self.0 |= fact.0;
        }
    }
    pub fn has(self, fact: Facts) -> bool {
        self.0 & fact.0 != 0
    }
}
fn is_word(text: &str) -> bool {
    text.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn is_of_view(name: &str) -> bool {
    let kind = name.strip_prefix("get").or_else(|| name.strip_prefix("set"));
    let Some(kind) = kind.map(|kind| kind.strip_prefix("Big").unwrap_or(kind)) else {
        return false;
    };
    let bits = ["Int", "Uint", "Float"].into_iter().find_map(|one| kind.strip_prefix(one));
    bits.is_some_and(|bits| !bits.is_empty() && bits.bytes().all(|b| b.is_ascii_digit()))
}
fn fills(name: &str) -> bool {
    let of_sound = |rest: &str| {
        let rest = rest.strip_prefix("Float").or_else(|| rest.strip_prefix("Byte"));
        matches!(rest, Some("FrequencyData" | "TimeDomainData"))
    };
    matches!(name, "getRandomValues" | "readPixels" | "copyFromChannel" | "encodeInto")
        || name.strip_prefix("get").is_some_and(of_sound)
}

/// Which arguments of a function say where it writes
pub fn places(name: &str) -> Option<&'static [usize]> {
    Some(match name {
        "copyWithin" => &[0, 1, 2],
        "fill" => &[1, 2],
        "set" => &[1],
        "splice" => &[0, 1],
        _ => return None,
    })
}

/// What a function is given that a built-in runs
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Gives {
    Entry,
    /// The place of one
    At,
    /// What it gave before
    Before,
}
/// The first parameters of a function that these call
pub fn gives(name: &str) -> Option<&'static [Gives]> {
    use Gives::{At, Before, Entry};
    Some(match name {
        "findLast" | "findLastIndex" => &[Entry, At],
        "reduce" => &[Before, Entry, At],
        "reduceRight" => &[Entry, Entry, At],
        "sort" | "toSorted" => &[Entry, Entry],
        _ if Facts::of(name).has(Facts::EACH) => &[Entry, At],
        _ => return None,
    })
}

/// Bytecodes that are given a row of registers: the operand with the first one. The next says how many.
pub fn row_of(bytecode: &str) -> Option<usize> {
    let has_one = matches!(
        bytecode,
        "CallJSRuntime"
            | "CallRuntime"
            | "CallRuntimeForPair"
            | "Construct"
            | "ConstructWithSpread"
            | "InvokeIntrinsic"
    );
    has_one.then_some(1)
}
pub fn reads_accumulator(bytecode: &str) -> bool {
    matches!(
        bytecode,
        "ToString" | "ToObject" | "ToName" | "CreateArrayFromIterable" | "ArrayDestructure" | "SetPendingMessage"
    ) || bytecode.strip_prefix("DeleteProperty").is_some_and(|rest| !rest.is_empty() && is_word(rest))
}
