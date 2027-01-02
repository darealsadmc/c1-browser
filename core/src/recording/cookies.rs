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

/// A date that is not read here as a browser would
#[derive(Debug, PartialEq)]
pub struct Unsure;

/// Read the way browsers do: name before the first "=", attributes after ";". `now` is the date, which decides whether
/// it is over already.
pub fn parse_cookie(text: &Text, now: f64) -> Result<Cookie, Unsure> {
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
        (None, Some(expires)) => date_of(&String::from_utf8_lossy(expires.bytes()))? <= now,
        (None, None) => false,
    };
    let domain = get("domain").cloned();
    let (name, value) = pair.cut(b'=').unwrap_or_else(|| (Text::default(), pair.clone()));
    Ok(Cookie { name: name.trim(), value: value.trim(), domain, rules, removes })
}

/// `Date.parse` for the dates that servers and scripts give cookies. NaN is none.
fn date_of(text: &str) -> Result<f64, Unsure> {
    if !text.bytes().any(|b| b.is_ascii_digit()) {
        return Ok(f64::NAN);
    }
    // Two that everybody writes for "long ago". A browser takes them for a year, in the time of the computer.
    if text == "0" || text == "-1" {
        return Ok(0.0);
    }
    if let Some(date) = by_standard(text) {
        return Ok(date);
    }
    // Thu, 01 Jan 1970 00:00:00 GMT, also with a minus between, a year of two digits or the month first
    let words: Vec<&str> = text.split([' ', ',', '-']).filter(|word| !word.is_empty()).collect();
    let (mut day, mut month, mut year, mut time, mut is_utc) = (None, None, None, None, false);
    for (n, word) in words.iter().enumerate() {
        if word.contains(':') && time.is_none() {
            let parts = word.split(':').map(|part| number(part, 1..=2)).collect::<Option<Vec<i64>>>().ok_or(Unsure)?;
            time = match parts[..] {
                [hour @ 0..=23, minute @ 0..=59] => Some((hour * 60 + minute) * 60),
                [hour @ 0..=23, minute @ 0..=59, second @ 0..=59] => Some((hour * 60 + minute) * 60 + second),
                _ => return Err(Unsure),
            };
        } else if let Some(n) = number(word, 1..=4) {
            match (day, year) {
                (None, _) if word.len() <= 2 => day = Some(n),
                (Some(_), None) if time.is_none() && word.len() != 1 && word.len() != 3 => {
                    year = Some(if word.len() == 4 { n } else { n + if n < 50 { 2000 } else { 1900 } });
                }
                _ => return Err(Unsure),
            }
        } else if let Some(found) = month_of(word).filter(|_| month.is_none()) {
            month = Some(found);
        } else if (*word == "GMT" || *word == "UTC") && n + 1 == words.len() && time.is_some() {
            is_utc = true;
        } else if n > 0 || !is_day(word) {
            return Err(Unsure);
        }
    }
    match (day, month, year, time) {
        (Some(day @ 1..=31), Some(month), Some(year), Some(time)) if is_utc => {
            Ok((days(year, month, day) * 86_400 + time) as f64 * 1000.0)
        }
        _ => Err(Unsure),
    }
}
fn number(text: &str, size: std::ops::RangeInclusive<usize>) -> Option<i64> {
    let is_number = size.contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit());
    is_number.then(|| text.parse().ok()).flatten()
}
fn month_of(word: &str) -> Option<i64> {
    let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let word = word.to_ascii_lowercase();
    months.iter().position(|one| *one == word).map(|n| n as i64 + 1)
}
fn is_day(word: &str) -> bool {
    let days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
    let word = word.to_ascii_lowercase();
    days.iter().any(|one| *one == word || one[..3] == word)
}
/// 2027-01-02T03:04:05.678Z
fn by_standard(text: &str) -> Option<f64> {
    let (date, time) = text.strip_suffix('Z')?.split_once('T')?;
    let [year, month, day] = date.split('-').collect::<Vec<_>>()[..] else { return None };
    let (time, ms) = time.split_once('.').map_or((time, Some(0)), |(time, ms)| (time, number(ms, 3..=3)));
    let [hour, minute, second] = time.split(':').collect::<Vec<_>>()[..] else { return None };
    let (year, month) = (number(year, 4..=4)?, number(month, 2..=2).filter(|n| (1..=12).contains(n))?);
    let last = [31, if is_leap(year) { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month as usize - 1];
    let day = number(day, 2..=2).filter(|n| (1..=last).contains(n))?;
    let within = |text, most| number(text, 2..=2).filter(|n| *n <= most);
    let seconds = (within(hour, 23)? * 60 + within(minute, 59)?) * 60 + within(second, 59)?;
    Some((days(year, month, day) * 86_400 + seconds) as f64 * 1000.0 + ms? as f64)
}
fn is_leap(year: i64) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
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
    fn a_date_is_read_or_said_to_be_unsure() {
        for (text, expected) in [
            ("Thu, 01 Jan 1970 00:00:00 GMT", 0.0),
            ("Thu, 01-Jan-70 00:00:10 GMT", 10_000.0),
            ("Thursday, 01-Jan-1970 00:00:10 UTC", 10_000.0),
            ("Sat Jan 02 2027 03:04:05 GMT", 1_798_859_045_000.0),
            ("2027-01-02T03:04:05.678Z", 1_798_859_045_678.0),
            ("31 Feb 2027 00:00 GMT", 1_804_032_000_000.0),
        ] {
            assert_eq!(date_of(text), Ok(expected), "{text}");
        }
        assert!(date_of("Session").unwrap().is_nan() && date_of("0").unwrap() < 1.0);
        for text in [
            "Sat Jan 02 2027 03:04:05", "2027", "01/02/2027", "2 Jan 2027 03:04:05 PM GMT", "1 2 Jan 2027 1:1 GMT",
        ] {
            assert_eq!(date_of(text), Err(Unsure), "{text}");
        }
    }
    #[test]
    fn a_cookie_is_read_as_browsers_do() {
        let read = |text: &str| parse_cookie(&Text::from(text), 5.0).unwrap();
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
