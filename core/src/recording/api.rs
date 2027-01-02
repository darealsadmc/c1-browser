//! What a call of an API is called, which group it is of, and how a value is shown in one line.

use super::reader::{Argument, Value};
use super::text::Text;
use crate::text;
use crate::value::text_of_number;

/// What the watched interfaces in engine/api_calls.h tell a page about its visitor. The first that fits is the one.
pub fn group_of(api: &str) -> &'static str {
    let interface = api.split('.').next().unwrap_or_default();
    let (is, starts) = (|all: &[&str]| all.contains(&api), |all: &[&str]| all.iter().any(|one| api.starts_with(one)));
    // `X` or `X.` and anything: the whole name of an interface
    let of = |all: &[&str]| all.contains(&interface);
    // `X` up to where its word ends, so "JSON-x" too
    let word = |all: &[&str]| {
        all.iter().any(|one| {
            let rest = api.strip_prefix(one);
            rest.is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'))
        })
    };
    let idb = || {
        let rest = api.strip_prefix("IDB").unwrap_or_default();
        let end = rest.find(|c: char| !c.is_ascii_alphanumeric() && c != '_').unwrap_or(rest.len());
        end > 0 && (end == rest.len() || rest[end..].starts_with('.'))
    };
    let event = api.strip_prefix("listener for ");
    let listens = |all: &[&str]| event.is_some_and(|event| all.iter().any(|one| event.starts_with(one)));
    let packs = ["JSON", "SubtleCrypto", "TextEncoder", "CompressionStream"];
    if word(&packs) || is(&["Window.btoa", "WorkerGlobalScope.btoa"]) {
        return "Packing";
    }
    let in_window = ["localStorage", "sessionStorage", "indexedDB", "caches", "cookieStore", "name", "openDatabase"];
    if of(&["Storage", "StorageManager", "CookieStore", "CacheStorage", "Cache"])
        || idb()
        || api == "Document.cookie"
        || api.strip_prefix("Window.").is_some_and(|name| in_window.contains(&name))
    {
        return "Storage";
    }
    if starts(&["WebGL", "GPU"]) {
        return "WebGL and GPU";
    }
    if api.contains("Canvas") || starts(&["TextMetrics"]) {
        return "Canvas";
    }
    if api.contains("Audio") || starts(&["AnalyserNode", "DynamicsCompressor"]) {
        return "Audio";
    }
    if starts(&["BatteryManager", "Navigator.getBattery"]) {
        return "Battery";
    }
    let inputs = [
        "UIEvent",
        "MouseEvent",
        "PointerEvent",
        "WheelEvent",
        "KeyboardEvent",
        "InputEvent",
        "Touch",
        "DeviceMotion",
        "DeviceOrientation",
        "Gamepad",
        "Event.",
    ];
    let heard = [
        "mouse",
        "pointer",
        "touch",
        "key",
        "wheel",
        "scroll",
        "click",
        "dblclick",
        "contextmenu",
        "device",
        "input",
        "drag",
        "focus",
        "blur",
        "gamepad",
    ];
    let places = ["Window.scrollX", "Window.scrollY", "Window.pageXOffset", "Window.pageYOffset"];
    if starts(&inputs) || is(&places) || listens(&heard) {
        return "Movement and input";
    }
    if starts(&["listener for "]) {
        return "Page events";
    }
    if starts(&["Screen", "VisualViewport", "MediaQueryList", "Window."]) {
        return "Screen and window";
    }
    if starts(&["RTC", "NetworkInformation", "Navigator.connection"]) {
        return "Network address";
    }
    let media = [
        "Permission",
        "MediaDevice",
        "MediaCapabilities",
        "HTMLMediaElement",
        "MediaSource",
        "MediaRecorder",
        "SpeechSynthesis",
        "Geolocation",
        "Notification",
    ];
    if starts(&media) {
        return "Permissions and media";
    }
    if starts(&["FontFace", "Window.queryLocalFonts", "Document.fonts"]) {
        return "Fonts";
    }
    if starts(&["Intl", "Date.get", "Date.to"]) {
        return "Time zone and language";
    }
    if starts(&["Performance", "MemoryInfo", "Date.now"]) || is(&["chrome.loadTimes", "chrome.csi"]) {
        return "Timing";
    }
    if starts(&["Crypto"]) {
        return "Randomness";
    }
    if starts(&["Element.", "HTMLElement.", "Range.", "SVGTextContentElement."]) {
        return "Element sizes";
    }
    if starts(&["Document."]) {
        "Page state"
    } else {
        "Browser and device"
    }
}

/// How long a value really was of which only the beginning is there: its kind says "string, first part of 90000
/// characters". With the word for what was counted.
pub fn cut_of(kind: &Text) -> Option<(f64, &'static str)> {
    let kind = String::from_utf8_lossy(kind.bytes());
    kind.match_indices("first part of ").find_map(|(at, before)| {
        let rest = &kind[at + before.len()..];
        let digits = &rest[..rest.bytes().take_while(u8::is_ascii_digit).count()];
        let unit = rest[digits.len()..].strip_prefix(' ')?;
        let unit = ["bytes", "characters"].into_iter().find(|one| unit.starts_with(one))?;
        digits.parse().ok().map(|size| (size, unit))
    })
}
/// Whether the kind is this word, or begins with it
pub fn is_word(kind: &Text, word: &str) -> bool {
    let rest = kind.bytes().strip_prefix(word.as_bytes());
    rest.is_some_and(|rest| !rest.first().is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_'))
}

const SHORT: usize = 200;
/// One line of text for a recorded value. Bytes are shown as hex.
pub fn show(value: Option<&Value>, kind: Option<&Text>) -> Text {
    let kind = kind.cloned().unwrap_or_default();
    if kind.is("boolean") {
        return Text::from(if value.is_some_and(Value::is_true) { "true" } else { "false" });
    }
    let length = match value {
        Some(Value::Text(text)) => Some(text.length()),
        Some(Value::Bytes(bytes)) => Some(bytes.len()),
        _ => None,
    };
    let given = length.unwrap_or_default();
    let (size, unit) = cut_of(&kind).unwrap_or((given as f64, "characters"));
    let is_cut = length.is_some() && size > given as f64;
    let is_long = given > SHORT || is_cut;
    let size = text_of_number(size);
    let length = if is_cut { format!("first {given} of {size} {unit}") } else { format!("{size} characters") };
    match value {
        Some(Value::Text(text)) if is_word(&kind, "json") => {
            if is_long {
                text![text.first(SHORT), "... (", length, ")"]
            } else {
                text.clone()
            }
        }
        Some(Value::Text(text)) if is_long => text![text![text.first(SHORT), "..."].quoted(), " (", length, ")"],
        Some(Value::Text(text)) => Text::from(text.quoted()),
        Some(Value::Bytes(bytes)) if !bytes.is_empty() => {
            let hex: String = bytes.iter().take(32).map(|byte| format!("{byte:02x}")).collect();
            text![kind, " ", hex, if bytes.len() > 32 { "..." } else { "" }]
        }
        Some(Value::Whole(n)) => Text::from(n.to_string()),
        Some(Value::Double(n)) => Text::from(text_of_number(*n)),
        _ => kind,
    }
}

/// What a recorded call did to a listener
pub struct Listens {
    pub how: &'static str,
    pub name: Text,
}
pub const TOOK_AWAY: &str = "took away the";

/// Kinds of a value that cannot be called
fn is_nothing(argument: Option<&Argument>) -> bool {
    let Some(Value::Text(kind)) = argument.and_then(|one| one.kind.as_ref()) else { return false };
    ["null", "undefined", "boolean", "number", "string", "symbol", "bigint"].iter().any(|one| is_word(kind, one))
}
/// A value inside of a longer text, as JavaScript puts it there
pub fn in_text(value: Option<&Value>) -> Text {
    match value {
        Some(Value::Text(text)) => text.clone(),
        Some(Value::Whole(n)) => Text::from(n.to_string()),
        Some(Value::Double(n)) => Text::from(text_of_number(*n)),
        Some(Value::Bytes(bytes)) => Text::utf8(bytes),
        None | Some(Value::Lost) => Text::default(),
    }
}
/// Nothing when it is no such call. addEventListener without a function does nothing, so that is a call like any other.
pub fn listening(name: &Text, arguments: &[Argument]) -> Option<Listens> {
    if name.is("addEventListener") {
        let event = in_text(arguments.first().map(|one| &one.value));
        let adds = !is_nothing(arguments.get(1));
        return adds.then(|| Listens { how: "added a", name: text!["listener for ", event] });
    }
    // One letter at least, and only what stands before the end of a line
    let event = name.as_str()?.strip_prefix("set on").filter(|rest| !rest.is_empty())?;
    let event = event.split(['\n', '\r', '\u{2028}', '\u{2029}']).next().filter(|event| !event.is_empty())?;
    Some(match is_nothing(arguments.first()) {
        true => Listens { how: TOOK_AWAY, name: text!["handler for ", event] },
        false => Listens { how: "added a", name: text!["listener for ", event] },
    })
}
