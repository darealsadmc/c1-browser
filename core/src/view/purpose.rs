//! What a VM is for, judged by what its program uses of the browser. A protection reads what tells browsers apart,
//! mixes it and sends it; a game or an emulator draws and listens for keys; other programs only calculate. The groups
//! of APIs are those of src/engine.js.

use super::browser::BrowserUses;
use super::out::{Out, Record};
use crate::flow::algorithms::{Algorithm, Sure};
use crate::formula::Formulas;
use crate::lifted::Lifted;
use crate::regexp::RegExp;
use std::collections::{HashMap, HashSet};

/// What the watched interfaces in engine/api_calls.h tell a page about its visitor. The first match wins.
const GROUPS: [(&str, &str); 17] = [
    ("Packing", r"^(JSON|SubtleCrypto|TextEncoder|CompressionStream)\b|^(Window|WorkerGlobalScope)\.btoa$"),
    (
        "Storage",
        r"^(Storage|StorageManager|CookieStore|IDB\w+|CacheStorage|Cache)(\.|$)|^(Document\.cookie|Window\.(localStorage|sessionStorage|indexedDB|caches|cookieStore|name|openDatabase))$",
    ),
    ("WebGL and GPU", r"^(WebGL|GPU)"),
    ("Canvas", r"Canvas|^TextMetrics"),
    ("Audio", r"Audio|^AnalyserNode|^DynamicsCompressor"),
    ("Battery", r"^BatteryManager|^Navigator\.getBattery"),
    (
        "Movement and input",
        r"^(UIEvent|MouseEvent|PointerEvent|WheelEvent|KeyboardEvent|InputEvent|Touch|Device(Motion|Orientation)|Gamepad)|^Event\.|^Window\.(scroll[XY]|page[XY]Offset)$|^listener for (mouse|pointer|touch|key|wheel|scroll|click|dblclick|contextmenu|device|input|drag|focus|blur|gamepad)",
    ),
    ("Page events", r"^listener for "),
    ("Screen and window", r"^(Screen|VisualViewport|MediaQueryList)|^Window\."),
    ("Network address", r"^RTC|^NetworkInformation|^Navigator\.connection"),
    (
        "Permissions and media",
        r"^(Permission|MediaDevice|MediaCapabilities|HTMLMediaElement|MediaSource|MediaRecorder|SpeechSynthesis|Geolocation|Notification)",
    ),
    ("Fonts", r"^FontFace|^Window\.queryLocalFonts|^Document\.fonts"),
    ("Time zone and language", r"^Intl|^Date\.(get|to)"),
    ("Timing", r"^(Performance|MemoryInfo)|^Date\.now|^chrome\.(loadTimes|csi)$"),
    ("Randomness", r"^Crypto"),
    ("Element sizes", r"^(Element|HTMLElement|Range|SVGTextContentElement)\."),
    (PAGE, r"^Document\."),
];
const PAGE: &str = "Page state";
const OTHERS: &str = "Browser and device";
/// Groups that say something about the browser or its owner
const TELLING: [&str; 12] = [
    "WebGL and GPU",
    "Canvas",
    "Audio",
    "Battery",
    "Screen and window",
    "Network address",
    "Fonts",
    "Element sizes",
    "Permissions and media",
    "Time zone and language",
    "Timing",
    OTHERS,
];
const SENDS: &str = r"(^|\.)(sendBeacon|fetch|postMessage|send)$";
const DRAWS: &str = r"\.(fillRect|strokeRect|drawImage|putImageData|fillText|fill|stroke|drawArrays|drawElements)$|requestAnimationFrame$";
const READS_BACK: &str = r"\.(toDataURL|toBlob|getImageData|readPixels|measureText)$";
const LISTENS: &str = r"\.addEventListener$|\.on(key|mouse|pointer|touch|click)\w*$";
const MANY: usize = 5; // Different readings that no ordinary program needs together

/// Patterns of this file, each read once
#[derive(Default)]
struct Patterns(HashMap<&'static str, Option<RegExp>>);
impl Patterns {
    fn has(&mut self, pattern: &'static str, text: &str) -> bool {
        let read = || RegExp::new(&pattern.encode_utf16().collect::<Vec<_>>(), "").ok();
        let Some(one) = self.0.entry(pattern).or_insert_with(read) else { return false };
        matches!(one.exec(&text.encode_utf16().collect::<Vec<_>>(), 0), Ok(Some(_)))
    }
    fn group_of(&mut self, api: &str) -> &'static str {
        GROUPS.iter().find(|(_, pattern)| self.has(pattern, api)).map_or(OTHERS, |(group, _)| group)
    }
    /// `path`: from a name that every script finds, `navigator.userAgent`
    fn group_for(&mut self, path: &str) -> &'static str {
        if path.contains("getContext") || self.has(READS_BACK, path) {
            let lower = path.to_ascii_lowercase();
            return if lower.contains("webgl") || lower.contains("gl(") { "WebGL and GPU" } else { "Canvas" };
        }
        let (root, rest) = path.split_once('.').map_or((path, None), |(root, rest)| (root, Some(rest)));
        if matches!(root, "window" | "self" | "globalThis") {
            return rest.map_or(PAGE, |rest| self.group_for(rest));
        }
        let mut api: String = root[..1].to_ascii_uppercase() + &root[1..];
        api.extend(rest.map(|rest| format!(".{rest}")));
        self.group_of(&api)
    }
}

/// What the code around the program handed on of what the program gave: whether it is sure for each place, see
/// taint/vm.rs
#[derive(Default)]
pub struct Around {
    pub sent: Vec<bool>,
    /// The same for what went into a cookie
    pub kept: Vec<bool>,
    /// The trace was too much to follow to its end.
    pub has_ended: bool,
}
pub struct Purpose {
    /// `protection`, `readings`, `game`, `calculation` or `unclear`
    pub purpose: &'static str,
    pub reasons: Vec<String>,
    /// Path from the name that the script found it by, `navigator.userAgent`, how often it was read and called, its group
    pub uses: Vec<(String, [usize; 2], &'static str)>,
}
/// Who sent something: the program, or the code around it with what the program gave
fn who_sent(is_by_program: bool, around: &Around) -> String {
    if is_by_program {
        return "the program itself sent something".into();
    }
    let and = if around.sent.contains(&true) {
        ", the code around it sent what it gave"
    } else if around.kept.contains(&true) {
        ", the code around it put what it gave into a cookie"
    } else if !around.sent.is_empty() || !around.kept.is_empty() {
        ", the code around it sent something that can hold what it gave"
    } else if around.has_ended {
        ", and what the code around it sent was not followed to the end"
    } else {
        ", and nothing that this script sent is made of what it gave; another script can send it"
    };
    format!("the program itself sent nothing{and}")
}
/// `caller` is only asked when the program itself sent nothing.
pub fn purpose_of(
    all: &mut Formulas,
    lifted: &Lifted,
    algorithms: &[Algorithm],
    caller: impl FnOnce() -> Around,
) -> Purpose {
    let mut patterns = Patterns::default();
    let mut uses = Vec::new();
    for (api, often) in BrowserUses::of(all, lifted).uses {
        let group = patterns.group_for(&api);
        uses.push((api, often, group));
    }
    let (mut groups, mut telling) = (HashSet::new(), 0);
    let (mut sends, mut draws, mut is_read_back, mut listens) = (false, false, false, false);
    for (api, [_, calls], group) in &uses {
        let (is_sent, is_drawn) = (patterns.has(SENDS, api), patterns.has(DRAWS, api));
        let is_back = patterns.has(READS_BACK, api);
        // A method that was called is no reading by itself.
        let is_reading = *calls == 0 || is_back || *group == "Timing";
        if TELLING.contains(group) && is_reading && !is_sent && !is_drawn {
            groups.insert(*group);
            telling += 1;
        }
        let is_called = *calls > 0;
        sends |= is_called && is_sent;
        draws |= is_called && is_drawn;
        is_read_back |= is_called && is_back;
        listens |= is_called && patterns.has(LISTENS, api);
    }
    let around = if sends { Around::default() } else { caller() };
    let is_sent = sends || around.sent.iter().chain(&around.kept).any(|is_sure| *is_sure);
    let mixes = algorithms.iter().filter(|one| one.sure != Sure::Possible).count();
    let mut reasons = vec![if telling > 0 {
        format!("it read {telling} things that differ between browsers, of {} kinds", groups.len())
    } else {
        "it read nothing that differs between browsers".into()
    }];
    if mixes > 0 {
        reasons.push(format!("it holds {mixes} known hashes or ciphers"));
    }
    reasons.push(who_sent(sends, &around));
    if draws {
        let read = if is_read_back { "read the picture back" } else { "never read the picture back" };
        reasons.push(format!("it drew and {read}"));
    }
    if listens {
        reasons.push("it listens for events".into());
    }
    let purpose = if uses.is_empty() {
        "calculation"
    } else if telling >= MANY && (is_sent || mixes > 0) {
        "protection"
    } else if telling >= MANY {
        "readings"
    } else if draws && !is_read_back && telling < 3 {
        "game"
    } else {
        "unclear"
    };
    Purpose { purpose, reasons, uses }
}
/// `around`: what the code around it sent, if the program itself sent nothing
pub fn told(one: &Purpose, around: Option<Out>) -> Out {
    let uses = one.uses.iter().map(|(api, [reads, calls], group)| {
        Record::default().with("api", &api[..]).with("group", *group).with("reads", *reads).with("calls", *calls)
    });
    let reasons = Out::list(one.reasons.iter().map(|one| &one[..]));
    let told = Record::default().with("purpose", one.purpose).with("reasons", reasons).with("uses", Out::list(uses));
    told.with_some("around", around).into()
}
