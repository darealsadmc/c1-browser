//! Cookies: what `document.cookie = text` asks for, why the browser refused one, and which answer of a server set it.

use super::format::{Id, Kind};
use super::reader::{Record, Wrong};
use super::text::Text;
use std::collections::{HashMap, VecDeque};

/// Attributes in the order of an object of JavaScript
pub type Rules = Vec<(Text, Text)>;

#[derive(Clone, Debug, Default)]
pub struct Cookie {
    pub name: Text,
    pub value: Text,
    pub domain: Option<Text>,
    pub rules: Rules,
    pub removes: bool,
}

/// Read the way browsers do: name before the first "=", attributes after ";". `written` is the date on which that was
/// done, which decides whether the cookie was over at once.
pub fn parse_cookie(text: &Text, written: f64) -> Cookie {
    let mut parts = text.split(b';');
    let pair = parts.next().unwrap_or_default();
    let mut rules: Rules = Vec::new();
    for part in parts {
        let (name, value) = match part.cut(b'=') {
            Some((name, value)) => (name.trim().lower(), value.trim()),
            None => (part.trim().lower(), Text::default()),
        };
        match rules.iter_mut().find(|(known, _)| *known == name) {
            Some((_, known)) => *known = value,
            None => rules.push((name, value)),
        }
    }
    // An object names those first that are numbers.
    let number = |name: &Text| name.as_str()?.parse::<u32>().ok().filter(|n| *n < u32::MAX && name.is(&n.to_string()));
    rules.sort_by_key(|(name, _)| number(name).map_or((1, 0), |n| (0, n)));
    let get = |name: &str| rules.iter().find(|(known, _)| known.is(name)).map(|(_, value)| value);
    let age = get("max-age").and_then(Text::as_str).filter(|age| {
        let digits = age.strip_prefix('-').unwrap_or(age);
        !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
    });
    let removes = match (age, get("expires")) {
        (Some(age), _) => age.starts_with('-') || age.bytes().all(|b| b == b'0'),
        (None, Some(expires)) => date_of(expires.bytes()).is_some_and(|date| date <= written),
        (None, None) => false,
    };
    let domain = get("domain").cloned();
    let (name, value) = pair.cut(b'=').unwrap_or_else(|| (Text::default(), pair.clone()));
    Cookie { name: name.trim(), value: value.trim(), domain, rules, removes }
}

/// The date of `Expires` in ms since 1970, as net/cookies/cookie_util.cc reads it: the words in any order, always in
/// UTC. Nothing when that finds no date in it: then the cookie lives as long as the browser runs.
fn date_of(text: &[u8]) -> Option<f64> {
    let months = [b"jan", b"feb", b"mar", b"apr", b"may", b"jun", b"jul", b"aug", b"sep", b"oct", b"nov", b"dec"];
    let (mut day, mut month, mut year, mut time) = (None, None, None, None);
    let is_sign = |b: &u8| *b == b'\t' || *b == b' ' || b.is_ascii_punctuation() && *b != b':';
    for word in text.split(is_sign).filter(|word| !word.is_empty()) {
        if !word[0].is_ascii_digit() {
            let begins = |one: &&[u8; 3]| word.get(..3).is_some_and(|start| start.eq_ignore_ascii_case(&one[..]));
            month = month.or_else(|| months.iter().position(begins));
        } else if word.contains(&b':') {
            let parts = word.split(|b| *b == b':').map(number).collect::<Option<Vec<i64>>>();
            let [hour, minute, second] = parts.unwrap_or_default()[..] else { continue };
            time = time.or(Some((hour, minute, second)));
        } else if day.is_none() && word.len() <= 2 {
            day = number(word);
        } else if year.is_none() && word.len() <= 5 {
            year = number(word);
        }
    }
    let (day, month, (hour, minute, second)) = (day?, month? as i64 + 1, time?);
    let year = match year? {
        year @ 0..=69 => year + 2000,
        year @ 70..=99 => year + 1900,
        year => year,
    };
    let is_date = (1..=31).contains(&day) && hour <= 23 && minute <= 59 && second <= 59;
    let days = days(year, month, day);
    // No day of that month
    let is_date = is_date && days < self::days(year + month / 12, month % 12 + 1, 1);
    is_date.then_some(((days * 24 + hour) * 60 + minute) as f64 * 60_000.0 + second as f64 * 1000.0)
}
fn number(word: &[u8]) -> Option<i64> {
    let is_number = !word.is_empty() && word.len() < 10 && word.iter().all(u8::is_ascii_digit);
    is_number.then(|| word.iter().fold(0, |all, digit| all * 10 + i64::from(digit - b'0')))
}
/// Days since 1970. A day after the end of a month is one of the next.
fn days(year: i64, month: i64, day: i64) -> i64 {
    let (year, month) = if month > 2 { (year, month - 3) } else { (year - 1, month + 9) };
    let (era, of_era) = (year.div_euclid(400), year.rem_euclid(400));
    era * 146_097 + of_era * 365 + of_era / 4 - of_era / 100 + (153 * month + 2) / 5 + day - 1 - 719_468
}

/// Why the network service refused a cookie, from net/cookies/cookie_inclusion_status.cc, in words
fn refused(rule: &str) -> Option<&'static str> {
    Some(match rule {
        "HTTP_ONLY" => "a script may not set an HttpOnly cookie",
        "SECURE_ONLY" => "a Secure cookie needs https",
        "DOMAIN_MISMATCH" | "INVALID_DOMAIN" => "this site may not set cookies for that domain",
        "SAMESITE_STRICT" | "SAMESITE_LAX" => "SameSite forbids it inside another site",
        "SAMESITE_UNSPECIFIED_TREATED_AS_LAX" => "without SameSite=None it is forbidden inside another site",
        "SAMESITE_NONE_INSECURE" => "SameSite=None needs Secure",
        "USER_PREFERENCES" => "the settings of the browser block it",
        "THIRD_PARTY_PHASEOUT" => "cookies of other sites are blocked",
        "FAILURE_TO_STORE" => "the browser could not store it",
        "NONCOOKIEABLE_SCHEME" => "this kind of address has no cookies",
        "OVERWRITE_SECURE" => "it would replace a Secure cookie without https",
        "OVERWRITE_HTTP_ONLY" => "the server has an HttpOnly cookie of that name",
        "INVALID_PREFIX" => "the rules for names with __Secure- or __Host- are not met",
        "INVALID_PARTITIONED" => "Partitioned needs Secure",
        "NAME_VALUE_PAIR_EXCEEDS_MAX_SIZE" => "name and value are longer than 4096 bytes",
        "ATTRIBUTE_VALUE_EXCEEDS_MAX_SIZE" => "an attribute is too long",
        "DISALLOWED_CHARACTER" => "it holds a character that is not allowed",
        "NO_COOKIE_CONTENT" => "it has no name and no value",
        _ => return None,
    })
}
pub fn refusal(text: &Text) -> Text {
    let text = String::from_utf8_lossy(text.bytes());
    let mut all: Vec<String> = Vec::new();
    for (at, before) in text.match_indices("EXCLUDE_") {
        let is_inside = text[..at].ends_with(|c: char| c.is_ascii_alphanumeric() || c == '_');
        let rest = &text[at + before.len()..];
        let rule = &rest[..rest.bytes().take_while(|b| b.is_ascii_uppercase() || *b == b'_').count()];
        if is_inside || rule.is_empty() {
            continue;
        }
        let why = refused(rule).map_or_else(|| format!("the browser's rule {rule}"), String::from);
        if !all.contains(&why) {
            all.push(why);
        }
    }
    all.join("; ").into()
}

const KEPT: usize = 1000;
const LATER: f64 = 60_000.0; // An answer can be told late when the computer is busy
const EARLIER: f64 = 1000.0;
/// Which request of the network service, and how often it was sent on
pub type Hop = (u64, usize);
struct Answer {
    url: Text,
    hop: Hop,
    names: Vec<Text>,
    at: f64,
}
/// Which answer of a server set a cookie. The browser tells what became of each cookie, and since build 53 the number
/// of the request too. A server can send a request on and set a cookie each time, so which of its answers it was is
/// looked for here. Older recordings have the number only when the page itself asked for something: not for the page, a
/// frame or a move to another address. There the address, the name and the time decide among all answers.
#[derive(Default)]
pub struct CookieAnswers {
    /// The address of a request now, and how often it was sent on
    open: HashMap<Option<u64>, (Text, usize)>,
    set: VecDeque<Answer>,
}
impl CookieAnswers {
    pub fn feed(&mut self, r: &Record) -> Result<(), Wrong> {
        if !matches!(r.kind, Kind::NetworkEnd | Kind::NetworkRequest | Kind::NetworkResponse) {
            return Ok(());
        }
        let task = r.whole(Id::Task)?;
        if r.kind == Kind::NetworkEnd {
            self.open.remove(&task);
        }
        if r.kind == Kind::NetworkRequest && r.has(Id::Url) {
            let hop = self.open.get(&task).map_or(0, |(_, hop)| hop + 1);
            self.open.insert(task, (r.text(Id::Url)?.map_or_else(Text::default, without_hash), hop));
        }
        let (Kind::NetworkResponse, Some((url, hop)), Some(headers)) =
            (r.kind, self.open.get(&task), r.text(Id::Headers)?)
        else {
            return Ok(());
        };
        let headers = String::from_utf8_lossy(headers.bytes());
        let lines = headers.split(['\n', '\r', '\u{2028}', '\u{2029}']);
        let names: Vec<Text> = lines.filter_map(cookie_named).map(Text::from).collect();
        if names.is_empty() {
            return Ok(());
        }
        self.set.push_back(Answer { url: url.clone(), hop: (task.unwrap_or(0), *hop), names, at: r.time / 1e6 });
        if self.set.len() > KEPT {
            self.set.pop_front();
        }
        Ok(())
    }
    /// The answer, or nothing when none of them set this cookie at this address and time. `task`: the request, when
    /// the browser said it.
    pub fn find(&self, url: &Text, name: &Text, at: f64, task: Option<u64>) -> Option<Hop> {
        let url = without_hash(url);
        let is_it = |one: &&Answer| match task {
            Some(task) => one.hop.0 == task,
            None => one.at > at - LATER && one.at < at + EARLIER,
        };
        let all = self.set.iter().filter(|one| one.url == url && one.names.contains(name)).filter(is_it);
        all.reduce(|best, one| if (best.at - at).abs() <= (one.at - at).abs() { best } else { one }).map(|one| one.hop)
    }
}
fn cookie_named(line: &str) -> Option<&str> {
    let head = line.get(..11).filter(|head| head.eq_ignore_ascii_case("set-cookie:"))?;
    let rest = line[head.len()..].trim_start_matches(' ');
    Some(rest[..rest.find(['=', ';']).unwrap_or(rest.len())].trim_end_matches(' '))
}
pub fn without_hash(url: &Text) -> Text {
    url.cut(b'#').map_or_else(|| url.clone(), |(before, _)| before)
}

/// Who set a cookie whose request is not named
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Unnamed {
    Request,
    /// Not even who wrote it is known.
    Writer,
}
impl Unnamed {
    pub fn said(self) -> &'static str {
        match self {
            Unnamed::Request => "a server set it; its request is not known",
            Unnamed::Writer => {
                "not known: no answer of this address in the recording set it, and no recorded script wrote it"
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_date_is_read_as_the_browser_does() {
        for (text, expected) in [
            ("Thu, 01 Jan 1970 00:00:00 GMT", Some(0.0)),
            ("Thu, 01-Jan-70 00:00:10 GMT", Some(10_000.0)),
            ("\"Sat Jan 02 2027 03:04:05\"", Some(1_798_859_045_000.0)),
            ("2 january 27 03:04:05 GMT+0200", Some(1_798_859_045_000.0)),
            ("29 Feb 2028 23:59:59", Some(1_835_481_599_000.0)),
            ("31 Dec 9999 23:59:59", Some(253_402_300_799_000.0)),
            ("1 Jan 1 0:0:0", Some(978_307_200_000.0)),
            ("29 Feb 2027 00:00:00", None),
            ("1 Jan 2027 24:00:00", None),
            ("1 Jan 2027 03:04", None),
            ("2027-01-02T03:04:05.678Z", None),
            ("1 Jan 123456 00:00:00", None),
            ("Session", None),
            ("0", None),
            ("-1", None),
        ] {
            assert_eq!(date_of(text.as_bytes()), expected, "{text}");
        }
    }
    /// What decides is when the cookie was written, not when somebody reads the recording.
    #[test]
    fn a_cookie_removes_when_its_date_was_over_as_it_was_written() {
        let text = Text::from("a=b; expires=Sat, 02 Jan 2027 03:04:05 GMT");
        let removes = |written: f64| parse_cookie(&text, written).removes;
        assert!(!removes(1_798_859_044_999.0) && removes(1_798_859_045_000.0) && removes(4e12));
        assert!(!parse_cookie(&"a=b; expires=0".into(), 4e12).removes);
        assert!(parse_cookie(&"a=b; max-age=0; expires=Sat, 02 Jan 2027 03:04:05 GMT".into(), 5.0).removes);
        assert!(!parse_cookie(&"a=b; max-age=60; expires=Thu, 01 Jan 1970 00:00:00 GMT".into(), 4e12).removes);
    }
    #[test]
    fn a_cookie_is_read_as_browsers_do() {
        let read = |text: &str| parse_cookie(&Text::from(text), 5.0);
        let cookie = read(" a = b=c ; Path=/x; path = /y;Secure; 7=1; Max-Age=-0");
        assert_eq!((cookie.name, cookie.value, cookie.removes), ("a".into(), "b=c".into(), true));
        let rules: Vec<String> = cookie.rules.iter().map(|(name, value)| format!("{name:?}{value:?}")).collect();
        assert_eq!(rules, [r#""7""1""#, r#""path""/y""#, r#""secure""""#, r#""max-age""-0""#]);
        assert_eq!((read("x").name, read("x").value, read("x; max-age=1.5").removes), ("".into(), "x".into(), false));
    }
    #[test]
    fn a_rule_is_told_in_words_once() {
        let said = refusal(&"EXCLUDE_HTTP_ONLY, EXCLUDE_NEW_ONE, EXCLUDE_HTTP_ONLY, XEXCLUDE_SECURE_ONLY".into());
        assert!(said.is("a script may not set an HttpOnly cookie; the browser's rule NEW_ONE"));
    }
}
