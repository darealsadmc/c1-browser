//! What an agent did, and how a page process ended, in words. The browser writes each command of an agent down before
//! it does it (AgentDid, docs/AGENTS.md).

use super::text::Text;
use crate::ir::json::{read_to, Json};
use crate::text;
use crate::value::text_of_number;

/// What an agent looks at with a question, for whoever wants to follow it
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Look {
    pub recording: String,
    /// event, script, line, column and page, as far as the question names them
    pub numbers: Vec<(&'static str, f64)>,
}
#[derive(Clone, Debug)]
pub struct Deed {
    pub name: Text,
    pub value: Option<Text>,
    pub is_step: bool,
    pub look: Option<Look>,
}

const MOST: usize = 300;
/// `String(value ?? '')`
fn string(json: Option<&Json>) -> Text {
    match json {
        None | Some(Json::Null) => Text::default(),
        Some(Json::Text(text)) => Text::utf16(&text.units().into_iter().flat_map(u16::to_le_bytes).collect::<Vec<_>>()),
        Some(Json::Number(n)) => Text::from(text_of_number(*n)),
        Some(Json::Bool(is)) => Text::from(if *is { "true" } else { "false" }),
        Some(Json::List(all)) => {
            let parts = all.iter().enumerate().map(|(i, one)| text![if i > 0 { "," } else { "" }, string(Some(one))]);
            parts.fold(Text::default(), |all, one| text![all, one])
        }
        Some(Json::Object(_)) => Text::from("[object Object]"),
    }
}
fn is_true(json: Option<&Json>) -> bool {
    match json {
        None | Some(Json::Null) => false,
        Some(Json::Bool(is)) => *is,
        Some(Json::Number(n)) => *n != 0.0 && !n.is_nan(),
        Some(Json::Text(text)) => !text.units().is_empty(),
        _ => true,
    }
}
fn round(json: Option<&Json>) -> f64 {
    match json {
        Some(Json::Number(n)) => (n + 0.5).floor(),
        _ => f64::NAN,
    }
}

/// Nothing for the second half of something that was told already
pub fn deed_of(name: &Text, value: Option<&Text>) -> Option<Deed> {
    // What is longer than what is kept is no JSON.
    let details = value.and_then(Text::as_str).and_then(|value| read_to(value, 64).ok()).unwrap_or(Json::Null);
    let get = |name: &str| details.get(name);
    let is = |name: &str, text: &str| get(name).and_then(Json::text) == Some(text);
    let plain = |name: &str| Some((Text::from(name), None));
    let with = |name: Text, json: Option<&Json>| Some((name, is_true(json).then(|| string(json))));
    let (words, more) = match name.as_str().unwrap_or_default() {
        "step" => {
            let tool = if get("tool").is_some() { string(get("tool")) } else { Text::from("undefined") };
            let tool: String = String::from_utf8_lossy(tool.bytes())
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ' '))
                .take(30)
                .collect();
            with(text!["asked for ", tool], get("note"))
        }
        "Page.navigate" => with("opened an address".into(), get("url")),
        "Page.reload" => plain("loaded the page again"),
        "Page.navigateToHistoryEntry" => plain("went back or forward"),
        "Page.close" | "Target.closeTarget" => plain("closed a tab"),
        "Page.bringToFront" => plain("brought a tab to the front"),
        "Page.handleJavaScriptDialog" => {
            let answer = if is_true(get("accept")) { "OK" } else { "Cancel" };
            with(text!["answered a dialog with ", answer], get("promptText"))
        }
        "Input.dispatchMouseEvent" if is("type", "mousePressed") => {
            Some(("pressed the mouse".into(), Some(text![round(get("x")), " x ", round(get("y"))])))
        }
        "Input.dispatchMouseEvent" if is("type", "mouseWheel") => plain("scrolled"),
        "Input.dispatchMouseEvent" => None,
        "Input.dispatchKeyEvent" if is("type", "keyUp") || is("type", "char") => None,
        "Input.dispatchKeyEvent" => with("pressed a key".into(), get("key")),
        // The text itself can be private, and the page has it anyway.
        "Input.insertText" => Some((text!["typed ", string(get("text")).length() as u64, " characters"], None)),
        "Runtime.evaluate" => with("ran a script".into(), get("expression")),
        "Runtime.callFunctionOn" => with("ran a script".into(), get("functionDeclaration")),
        "Target.createTarget" => plain("opened a tab"),
        "rules" => plain("changed what C1 watches for"),
        "continue" => plain("let a page go on"),
        "keep" => plain("kept the recording"),
        _ => Some((text!["did ", name.first(60)], None)),
    }?;
    let is_step = name.is("step");
    let look = look_of(&string(get("note"))).filter(|_| is_step);
    Some(Deed { name: words, value: more.map(|more| more.first(MOST)), is_step, look })
}
/// The question is cut after 160 characters, so it may be no JSON any more. Quotes in a text of the agent have a
/// backslash before them and are not taken for names.
fn look_of(note: &Text) -> Option<Look> {
    let note = String::from_utf8_lossy(note.bytes());
    let behind = |name: &str| -> Vec<&str> {
        let name = format!("\"{name}\":");
        let all = note.match_indices(&name).filter(|(at, _)| !note[..*at].ends_with('\\'));
        all.map(|(at, name)| &note[at + name.len()..]).collect()
    };
    let recording = behind("recording").into_iter().find_map(|rest| {
        let rest = rest.strip_prefix('"')?;
        let name = &rest[..rest.find('"')?];
        let is_name = name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
        Some(name).filter(|name| is_name && (1..=60).contains(&name.len()))
    })?;
    let number = |name: &'static str| {
        let all = behind(name).into_iter().find_map(|rest| {
            let digits = &rest[..rest.bytes().take_while(u8::is_ascii_digit).count()];
            let is_over = rest[digits.len()..].chars().next().is_none_or(|c| c == ',' || c == '}');
            Some(digits).filter(|digits| is_over && (1..=12).contains(&digits.len()))?.parse().ok()
        });
        all.map(|n| (name, n))
    };
    let numbers: Vec<_> = ["event", "script", "line", "column", "page"].into_iter().filter_map(number).collect();
    (!numbers.is_empty()).then(|| Look { recording: recording.into(), numbers })
}

/// How a page process can end without having been asked to. The numbers are Chromium's, from base/process/kill.h.
#[derive(Clone, Debug)]
pub struct Ending {
    pub name: &'static str,
    pub code: String,
    /// Only what is certain. Most codes are the program's own.
    pub because: Option<&'static str>,
}
pub fn how_it_ended(status: Option<u64>, code: u64) -> Ending {
    let name = match status {
        Some(1) => "ended unexpectedly",
        Some(2) => "was ended from outside: by the browser, Windows or another program",
        Some(3) => "crashed",
        Some(5) => "was ended because memory ran out",
        Some(7) => "could not be started",
        Some(8) => "ran out of memory",
        Some(9) => "was stopped by Windows, because a program file is not trusted",
        Some(10) => "was ended to free memory",
        _ => "ended",
    };
    let because = Some(match code {
        0x8000_0003 => "one of the browser's own checks failed",
        0xc000_0005 => "it used memory that is not its own",
        0xc000_00fd => "its stack was full",
        0xc000_0409 => "a safety check of the program failed",
        0xe000_0008 => "out of memory",
        _ => "",
    });
    Ending { name, code: format!("0x{code:08X}"), because: because.filter(|why| !why.is_empty()) }
}
