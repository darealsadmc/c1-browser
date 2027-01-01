//! Functions of the language that depend on nothing but what they are given.

use super::kind::Kind;
use super::{Formulas, F};
use crate::value::{int32, number_of_text, Val};

/// The functions of Math in the V8 of this build
const MATH: &str = " abs acos acosh asin asinh atan atanh atan2 ceil cbrt expm1 clz32 cos cosh exp floor fround hypot \
    imul log log1p log2 log10 max min pow random round sign sin sinh sqrt tan tanh trunc f16round sumPrecise ";
fn is_in(list: &str, name: &str) -> bool {
    // Each has a space on both sides.
    let is_whole = |at: usize| list[..at].ends_with(' ') && list[at + name.len()..].starts_with(' ');
    !name.is_empty() && !name.contains(' ') && list.match_indices(name).any(|(at, _)| is_whole(at))
}
/// Whether this is a function of Math itself. `Math.toString` is there as well, and it belongs to every object.
pub fn is_of_math(name: &str) -> bool {
    is_in(MATH, name)
}
/// They belong to String, whatever they are called on.
pub fn is_of_texts(name: &str) -> bool {
    is_in(" fromCharCode fromCodePoint ", name)
}
/// Whether it is the same one wherever it is called, and is written without what it was called on.
pub fn is_static(name: &str) -> bool {
    const ALONE: &str = " parseInt parseFloat isNaN isFinite escape unescape encodeURI encodeURIComponent decodeURI \
        decodeURIComponent String Number Boolean BigInt ";
    is_of_math(name) || is_of_texts(name) || is_in(ALONE, name)
}

/// Whether it only takes numbers or letters. Every other method can look into a whole list or object that it gets, such
/// as join(), slice(), indexOf() or JSON.stringify().
pub fn takes_letters(name: &str) -> bool {
    const ALL: &str = " charCodeAt codePointAt charAt substring substr fromCharCode fromCodePoint parseInt parseFloat ";
    is_in(ALL, name)
}
/// Whether it gives a list that nobody else has
pub fn makes_new_list(name: &str) -> bool {
    const LISTS: &str = " concat slice splice map filter flat flatMap split toReversed toSorted toSpliced with keys \
        values entries getOwnPropertyNames ";
    is_in(LISTS, name) || name == "from" && crate::repairs::are_on() // #623
}
/// The same, or a text, which is no list at all
pub fn makes_list(name: &str) -> bool {
    const TEXTS: &str = " join String stringify toString charAt fromCharCode fromCodePoint substring substr repeat \
        padStart padEnd trim toUpperCase toLowerCase toFixed replace replaceAll ";
    makes_new_list(name) || is_in(TEXTS, name)
}

const TYPED: &str =
    " BigInt64Array BigUint64Array Float32Array Float64Array Int16Array Int32Array Int8Array Uint16Array \
    Uint32Array Uint8Array Uint8ClampedArray ";
const ERRORS: &str = " EvalError RangeError ReferenceError SyntaxError TypeError URIError ";
/// Those that have no method of their own
const ALONE: &str =
    " Boolean DataView Set WeakMap WeakRef WeakSet parseInt parseFloat isNaN isFinite escape unescape encodeURI \
    encodeURIComponent decodeURI decodeURIComponent ";
/// The methods of every text
const OF_TEXTS: &str =
    " constructor anchor at big blink bold charAt charCodeAt codePointAt concat endsWith fontcolor fontsize fixed \
    includes indexOf isWellFormed italics lastIndexOf link localeCompare match matchAll normalize padEnd padStart \
    repeat replace replaceAll search slice small split strike sub substr substring sup startsWith toString \
    toWellFormed trim trimStart trimLeft trimEnd trimRight toLocaleLowerCase toLocaleUpperCase toLowerCase \
    toUpperCase valueOf ";
/// Those of every function
const OF_FUNCTIONS: &str = " constructor apply bind call toString ";
/// Those of every object
const OF_OBJECTS: &str =
    " constructor __defineGetter__ __defineSetter__ hasOwnProperty __lookupGetter__ __lookupSetter__ isPrototypeOf \
    propertyIsEnumerable toString valueOf toLocaleString ";
/// Of the language too, but not every browser has them
const NEWER: &str =
    " AggregateError AsyncDisposableStack Atomics DisposableStack FinalizationRegistry Float16Array Iterator \
    SharedArrayBuffer SuppressedError Temporal ";
/// Of the browser
const BROWSER: &str =
    " window self top parent frames document navigator location screen history localStorage sessionStorage indexedDB \
    caches performance crypto visualViewport speechSynthesis chrome console fetch atob btoa matchMedia \
    getComputedStyle postMessage requestAnimationFrame addEventListener setTimeout setInterval queueMicrotask Intl \
    WebAssembly XMLHttpRequest WebSocket Worker SharedWorker Blob URL URLSearchParams Headers Request Response \
    FormData FileReader TextEncoder TextDecoder AudioContext OfflineAudioContext webkitAudioContext OffscreenCanvas \
    Image Audio Path2D RTCPeerConnection Notification MutationObserver IntersectionObserver ResizeObserver \
    PerformanceObserver MediaSource MediaRecorder EventSource ";
/// The objects of the language and their own methods. Node also has Error.prepareStackTrace, and no browser does.
const METHODS: &[(&str, &str)] = &[
    ("Array", " isArray from fromAsync of "),
    ("ArrayBuffer", " isView "),
    ("BigInt", " asUintN asIntN "),
    ("Date", " now parse UTC "),
    ("Error", " captureStackTrace isError "),
    ("Function", " prototype "),
    ("JSON", " parse stringify rawJSON isRawJSON "),
    ("Map", " groupBy "),
    (
        "Math",
        " abs acos acosh asin asinh atan atanh atan2 ceil cbrt expm1 clz32 cos cosh exp floor fround hypot imul log \
        log1p log2 log10 max min pow random round sign sin sinh sqrt tan tanh trunc f16round ",
    ),
    ("Number", " isFinite isInteger isNaN isSafeInteger parseFloat parseInt "),
    (
        "Object",
        " assign getOwnPropertyDescriptor getOwnPropertyDescriptors getOwnPropertyNames getOwnPropertySymbols hasOwn \
        is preventExtensions seal create defineProperties defineProperty freeze getPrototypeOf setPrototypeOf \
        isExtensible isFrozen isSealed keys entries fromEntries values groupBy ",
    ),
    ("Promise", " all allSettled any race resolve reject withResolvers try "),
    ("Proxy", " revocable "),
    (
        "Reflect",
        " defineProperty deleteProperty apply construct get getOwnPropertyDescriptor getPrototypeOf has isExtensible \
        ownKeys preventExtensions set setPrototypeOf ",
    ),
    ("RegExp", " escape "),
    ("String", " fromCharCode fromCodePoint raw "),
    ("Symbol", " for keyFor "),
];
/// `LANGUAGE` of src/standard.js
pub fn is_of_language(name: &str) -> bool {
    [TYPED, ERRORS, ALONE].iter().any(|list| is_in(list, name)) || METHODS.iter().any(|(of, _)| *of == name)
}
/// `BROWSER` of src/standard.js
pub fn is_of_browser(name: &str) -> bool {
    is_in(BROWSER, name)
}
/// Functions of the language that give the same for the same, and what else V8 lists beside them: src/language-functions.js,
/// where V8 is asked. test/core-helped.test.js compares both.
const LANGUAGE: &str = " Array ArrayBuffer BigInt Boolean DataView E EPSILON Error Function LN10 LN2 LOG10E LOG2E \
    MAX_SAFE_INTEGER MAX_VALUE MIN_SAFE_INTEGER MIN_VALUE Map NEGATIVE_INFINITY NaN Number Object PI \
    POSITIVE_INFINITY Promise Proxy RegExp SQRT1_2 SQRT2 Set String Symbol TypedArray WeakMap WeakSet \
    __defineGetter__ __defineSetter__ __lookupGetter__ __lookupSetter__ __proto__ abs acos acosh add all allSettled \
    anchor any apply arguments asIntN asUintN asin asinh assign asyncDispose asyncIterator at atan atan2 atanh big \
    bind blink bold buffer byteLength byteOffset call caller captureStackTrace catch cbrt ceil charAt charCodeAt \
    clear clz32 codePointAt compile concat construct constructor copyWithin cos cosh create decodeURI \
    decodeURIComponent defineProperties defineProperty delete deleteProperty description detached difference dispose \
    dotAll encodeURI encodeURIComponent endsWith entries escape eval every exec exp expm1 f16round fill filter \
    finally find findIndex findLast findLastIndex fixed flags flat flatMap floor fontcolor fontsize for forEach \
    freeze from fromAsync fromCharCode fromCodePoint fromEntries fround get getBigInt64 getBigUint64 getFloat16 \
    getFloat32 getFloat64 getInt16 getInt32 getInt8 getOrInsert getOrInsertComputed getOwnPropertyDescriptor \
    getOwnPropertyDescriptors getOwnPropertyNames getOwnPropertySymbols getPrototypeOf getUint16 getUint32 getUint8 \
    global groupBy has hasIndices hasInstance hasOwn hasOwnProperty hypot ignoreCase imul includes indexOf input \
    intersection is isArray isConcatSpreadable isDisjointFrom isError isExtensible isFinite isFrozen isInteger isNaN \
    isPrototypeOf isRawJSON isSafeInteger isSealed isSubsetOf isSupersetOf isView isWellFormed italics iterator join \
    keyFor keys lastIndexOf lastMatch lastParen leftContext length link log log10 log1p log2 map match matchAll max \
    maxByteLength message min multiline name next normalize of ownKeys padEnd padStart parse parseFloat parseInt pop \
    pow prepareStackTrace preventExtensions propertyIsEnumerable prototype push race raw rawJSON reduce reduceRight \
    reject repeat replace replaceAll resizable resize resolve reverse revocable rightContext round seal search set \
    setBigInt64 setBigUint64 setFloat16 setFloat32 setFloat64 setInt16 setInt32 setInt8 setPrototypeOf setUint16 \
    setUint32 setUint8 shift sign sin sinh size slice small some sort source species splice split sqrt \
    stackTraceLimit startsWith sticky strike stringify sub subarray substr substring sup symmetricDifference tan \
    tanh test then toExponential toFixed toLowerCase toPrecision toPrimitive toReversed toSorted toSpliced toString \
    toStringTag toUpperCase toWellFormed transfer transferToFixedLength trim trimEnd trimLeft trimRight trimStart \
    trunc try unescape unicode unicodeSets union unscopables unshift valueOf values with withResolvers ";
/// By its name only: a function of the browser that is called `get` counts as one of the language.
pub fn is_function_of_language(name: &str) -> bool {
    is_in(LANGUAGE, name)
}
/// Whether a script finds something of the language or of the browser by this name. The same as src/standard.js.
pub fn is_standard(name: &str) -> bool {
    is_of_language(name) || is_in(NEWER, name) || is_in(BROWSER, name)
}
/// Words of the language, also those that only strict code keeps for itself
const RESERVED: &str = " await break case catch class const continue debugger default delete do else enum export extends \
    false finally for function if implements import in instanceof interface let new null package private protected public \
    return static super switch this throw true try typeof var void while with yield ";
pub fn is_reserved(name: &str) -> bool {
    is_in(RESERVED, name)
}
/// Whether the language has a function of this name in one of its own objects, such as Math.imul, or in every text for
/// a holder without a name.
pub fn has_method(holder: &str, name: &str) -> bool {
    if holder.is_empty() {
        return is_in(OF_TEXTS, name) || is_in(OF_OBJECTS, name);
    }
    let is_own = |holder: &str| METHODS.iter().any(|(of, own)| *of == holder && is_in(own, name));
    let inherited = match holder {
        "JSON" | "Math" | "Reflect" => false,
        _ if is_in(TYPED, holder) => {
            is_in(OF_FUNCTIONS, name)
                || is_in(" of from ", name)
                || holder == "Uint8Array" && is_in(" fromBase64 fromHex ", name)
        }
        _ if is_in(ERRORS, holder) => is_in(OF_FUNCTIONS, name) || is_own("Error"),
        _ if is_of_language(holder) => is_in(OF_FUNCTIONS, name),
        _ => return false,
    };
    inherited || is_own(holder) || is_in(OF_OBJECTS, name)
}

/// The place in a text or a list that a value stands for: whole, and with its sign when it is infinite
fn whole(n: f64) -> f64 {
    if n.is_nan() {
        0.0
    } else {
        n.trunc()
    }
}
/// A place counted from the end if it is negative, within a text of this length
fn from_end(n: f64, length: usize) -> usize {
    let length = length as f64;
    (if n < 0.0 { (length + n).max(0.0) } else { n.min(length) }) as usize
}

/// Whether it only reads what it is called on and what it gets
fn only_reads(name: &str) -> bool {
    const ALL: &str = " at charAt charCodeAt codePointAt concat fromCharCode fromCodePoint includes indexOf join \
        lastIndexOf slice substr substring ";
    is_of_math(name) || is_in(ALL, name)
}

impl Formulas {
    /// Whether this is a call that can change something others see
    pub fn can_change(&mut self, f: F) -> bool {
        match self.kind(f) {
            Kind::INVOKE | Kind::NEW => true,
            Kind::CALL => !self.name(f, 0).is_some_and(|name| only_reads(&name)),
            _ => false,
        }
    }
    /// Nothing means that it cannot be worked out here.
    pub fn call(&mut self, name: &str, this: Option<Val>, args: &[Val]) -> Option<Val> {
        if args.iter().any(|v| !v.is_plain() || matches!(v, Val::Thing(_))) {
            return None;
        }
        if is_of_math(name) {
            let numbers = args.iter().map(|v| if let Val::Number(n) = v { Some(*n) } else { None });
            if let Some(numbers) = numbers.collect::<Option<Vec<f64>>>() {
                return math(name, &numbers).map(Val::Number);
            }
        }
        match name {
            "fromCharCode" => {
                let units: Vec<u16> = args.iter().map(|v| int32(self.texts.number_of(*v)) as u16).collect();
                return Some(Val::Text(self.texts.add(units)));
            }
            "parseInt" => {
                let text = self.whole_text(args.first().copied().unwrap_or(Val::Undefined));
                let radix = args.get(1).map_or(0, |v| int32(self.texts.number_of(*v)));
                return parse_int(&text, radix).map(Val::Number);
            }
            "parseFloat" => {
                let text = self.whole_text(args.first().copied().unwrap_or(Val::Undefined));
                return Some(Val::Number(parse_float(&text)));
            }
            _ => {}
        }
        let Some(Val::Text(this)) = this else { return None };
        self.of_text(name, this, args)
    }
    fn whole_text(&mut self, v: Val) -> String {
        let text = self.text_of_value(v);
        self.written(text)
    }
    fn of_text(&mut self, name: &str, this: u32, args: &[Val]) -> Option<Val> {
        let length = self.texts.length(this);
        let is_missing = |n: usize| matches!(args.get(n), None | Some(Val::Undefined));
        let [first, second] = [0, 1].map(|n| args.get(n).map_or(0.0, |v| whole(self.texts.number_of(*v))));
        let within = |n: f64| (0.0..length as f64).contains(&n).then_some(n as usize);
        let cut = |all: &mut Self, from: usize, to: usize| {
            let units = all.texts.units(this)[from..to.max(from)].to_vec();
            Some(Val::Text(all.texts.add(units)))
        };
        match name {
            "charAt" => {
                let (from, to) = within(first).map_or((0, 0), |at| (at, at + 1));
                cut(self, from, to)
            }
            "at" => {
                let at = within(if first < 0.0 { first + length as f64 } else { first });
                at.map_or(Some(Val::Undefined), |at| cut(self, at, at + 1))
            }
            "charCodeAt" => Some(Val::Number(within(first).map_or(f64::NAN, |at| self.texts.units(this)[at].into()))),
            "codePointAt" => Some(match within(first) {
                None => Val::Undefined,
                Some(at) => {
                    let units = &self.texts.units(this)[at..];
                    let letter = char::decode_utf16(units.iter().take(2).copied()).next();
                    Val::Number(match letter {
                        Some(Ok(letter)) => u32::from(letter).into(),
                        _ => units[0].into(),
                    })
                }
            }),
            "slice" => {
                let to = if is_missing(1) { length } else { from_end(second, length) };
                cut(self, from_end(first, length), to)
            }
            "substring" => {
                let to = if is_missing(1) { length as f64 } else { second };
                let [a, b] = [first, to].map(|n| n.clamp(0.0, length as f64) as usize);
                cut(self, a.min(b), a.max(b))
            }
            "substr" => {
                let from = from_end(first, length);
                let count = if is_missing(1) { length as f64 } else { second };
                cut(self, from, (from as f64 + count.max(0.0)).min(length as f64) as usize)
            }
            "indexOf" => {
                let sought = self.text_of_value(args.first().copied().unwrap_or(Val::Undefined));
                let sought = self.texts.units(sought).to_vec();
                let from = second.clamp(0.0, length as f64) as usize;
                let units = &self.texts.units(this)[from..];
                let at = if sought.is_empty() {
                    Some(0)
                } else {
                    units.windows(sought.len()).position(|some| some == sought)
                };
                Some(Val::Number(at.map_or(-1.0, |at| (at + from) as f64)))
            }
            "concat" => {
                let mut all = this;
                for v in args {
                    let more = self.text_of_value(*v);
                    all = self.texts.join(all, more);
                }
                Some(Val::Text(all))
            }
            "toString" => Some(Val::Text(this)),
            _ => None,
        }
    }
}

/// Only those that every machine calculates the same. V8 has its own sine and logarithm, whose last digit can be
/// another.
fn math(name: &str, args: &[f64]) -> Option<f64> {
    let a = args.first().copied().unwrap_or(f64::NAN);
    Some(match name {
        "abs" => a.abs(),
        "ceil" => a.ceil(),
        "floor" => a.floor(),
        "trunc" => a.trunc(),
        "sqrt" => a.sqrt(),
        "fround" => f64::from(a as f32),
        "sign" => {
            if a == 0.0 || a.is_nan() {
                a
            } else {
                a.signum()
            }
        }
        "clz32" => f64::from((int32(a) as u32).leading_zeros()),
        "imul" => int32(a).wrapping_mul(int32(args.get(1).copied().unwrap_or(f64::NAN))).into(),
        "round" => {
            let below = a.floor();
            let nearest = if a - below >= 0.5 { below + 1.0 } else { below };
            if nearest == 0.0 {
                0.0_f64.copysign(a)
            } else {
                nearest
            }
        }
        "max" | "min" => {
            let is_max = name == "max";
            let better = |x: f64, y: f64| {
                if x.is_nan() || y.is_nan() {
                    f64::NAN
                } else if x == y {
                    if x.is_sign_negative() == is_max {
                        y
                    } else {
                        x
                    } // 0 is more than -0
                } else if (x > y) == is_max {
                    x
                } else {
                    y
                }
            };
            args.iter().copied().fold(if is_max { f64::NEG_INFINITY } else { f64::INFINITY }, better)
        }
        _ => return None,
    })
}
fn without_space(text: &str) -> &str {
    text.trim_start_matches(|c: char| crate::value::is_space(c))
}
/// Nothing when the number is so large that V8 itself is not exact
fn parse_int(text: &str, radix: i32) -> Option<f64> {
    let text = without_space(text);
    let (is_negative, text) = match text.as_bytes().first() {
        Some(b'-') => (true, &text[1..]),
        Some(b'+') => (false, &text[1..]),
        _ => (false, text),
    };
    let is_hex = matches!(radix, 0 | 16) && (text.starts_with("0x") || text.starts_with("0X"));
    let (text, radix) = if is_hex { (&text[2..], 16) } else { (text, if radix == 0 { 10 } else { radix }) };
    if !(2..=36).contains(&radix) {
        return Some(f64::NAN);
    }
    let digits: Vec<u32> = text.chars().map_while(|c| c.to_digit(radix as u32)).collect();
    if digits.is_empty() {
        return Some(f64::NAN);
    }
    let n = if radix == 10 {
        text[..digits.len()].parse().ok()?
    } else {
        let mut n = 0.0;
        for digit in digits {
            n = n * f64::from(radix) + f64::from(digit);
            if n > 9007199254740992.0 {
                return None;
            }
        }
        n
    };
    Some(if is_negative { -n } else { n })
}
fn parse_float(text: &str) -> f64 {
    let text = without_space(text);
    let bytes = text.as_bytes();
    let digits = |from: usize| bytes[from.min(bytes.len())..].iter().take_while(|c| c.is_ascii_digit()).count();
    let begin = usize::from(matches!(bytes.first(), Some(b'+' | b'-')));
    if text[begin..].starts_with("Infinity") {
        return if text.starts_with('-') { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    let before = digits(begin);
    let mut end = begin + before;
    let mut behind = 0;
    if bytes.get(end) == Some(&b'.') {
        behind = digits(end + 1);
        if before + behind > 0 {
            end += 1 + behind;
        }
    }
    if before + behind == 0 {
        return f64::NAN;
    }
    if matches!(bytes.get(end), Some(b'e' | b'E')) {
        let sign = usize::from(matches!(bytes.get(end + 1), Some(b'+' | b'-')));
        let count = digits(end + 1 + sign);
        if count > 0 {
            end += 1 + sign + count;
        }
    }
    number_of_text(&text[..end])
}
