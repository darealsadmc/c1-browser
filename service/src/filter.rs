//! The filters of the page, for every list that somebody asks for: `host:cloudflare status:4xx -type:font /pattern/`.
//!
//! Words must all fit, and a minus excludes. `interface/filter.js` says what each of them means, and both give the same
//! answers. One thing differs: a name that is not known is refused here, because whoever asks sees no colour in a field
//! and would take 0 for an answer.

use c1_core::regexp::RegExp;

/// What a row has in letters
pub const TEXTS: [&str; 21] = [
    "op", "kind", "api", "value", "args", "fn", "func", "script", "src", "host", "url", "path", "method", "type",
    "cat", "worker", "world", "party", "error", "mark", "said",
];
/// What it has in numbers
pub const NUMBERS: [&str; 9] = ["status", "up", "down", "took", "ms", "n", "pid", "id", "t"];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Count {
    Is(f64),
    /// It belongs to such a row, and nobody knows it
    Unknown,
    /// Such a row has none
    Never,
}
pub trait Row {
    /// The texts of one of TEXTS. `said` is everything the row shows, one line for each part.
    fn texts(&self, name: &str) -> Vec<String>;
    /// One of NUMBERS, or `script` and `error`, which have a number beside their text
    fn number(&self, name: &str) -> Count;
}

enum Test {
    Has(&'static str, Vec<String>),
    Exactly(&'static str, String),
    Any(&'static str),
    Number(&'static str, Vec<Range>),
    Pattern(Box<RegExp>),
}
enum Range {
    Unknown,
    Hundred(f64),
    Than(Than, f64),
}
#[derive(Clone, Copy)]
enum Than {
    More,
    Less,
    AtLeast,
    AtMost,
    Same,
}

pub struct Filter(Vec<(bool, Test)>);
impl Filter {
    /// The words of a filter, or what is wrong with one of them
    pub fn read(query: &str) -> Result<Filter, String> {
        let words = words_of(query).into_iter();
        words.map(|word| Ok((word.is_not, test_of(&word)?))).collect::<Result<_, _>>().map(Filter)
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    /// An error is a pattern that takes too long on this row.
    pub fn fits(&self, row: &impl Row) -> Result<bool, String> {
        for (is_not, test) in &self.0 {
            if test.fits(row)? == *is_not {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

impl Test {
    fn fits(&self, row: &impl Row) -> Result<bool, String> {
        Ok(match self {
            Test::Has(name, wanted) => {
                let texts: Vec<String> = row.texts(name).iter().map(|text| text.to_lowercase()).collect();
                wanted.iter().any(|one| texts.iter().any(|text| has(text, one)))
            }
            Test::Exactly(name, wanted) => row.texts(name).iter().any(|text| text == wanted),
            Test::Any(name) => row.texts(name).iter().any(|text| !text.is_empty()),
            Test::Number(name, ranges) => {
                let number = row.number(name);
                ranges.iter().any(|range| range.holds(number))
            }
            Test::Pattern(pattern) => {
                let said: Vec<u16> = row.texts("said").join("\n").encode_utf16().collect();
                let found = pattern.exec(&said, 0).map_err(|_| "This pattern takes too long. Use a simpler one")?;
                found.is_some()
            }
        })
    }
}
impl Range {
    fn holds(&self, number: Count) -> bool {
        match (self, number) {
            (Range::Unknown, _) => number == Count::Unknown,
            (Range::Hundred(hundred), Count::Is(n)) => (n / 100.0).floor() == *hundred,
            (Range::Than(how, than), Count::Is(n)) => match how {
                Than::More => n > *than,
                Than::Less => n < *than,
                Than::AtLeast => n >= *than,
                Than::AtMost => n <= *than,
                Than::Same => n == *than,
            },
            _ => false,
        }
    }
}

/// `=x` is exactly x, and a backslash in front of it makes it a part that begins with `=`.
fn has(text: &str, wanted: &str) -> bool {
    match wanted.strip_prefix('=') {
        Some(whole) if !whole.is_empty() => text == whole,
        _ if wanted.trim_start_matches('\\').starts_with('=') => {
            text.contains(wanted.strip_prefix('\\').unwrap_or(wanted))
        }
        _ => text.contains(wanted),
    }
}

struct Word {
    text: String,
    is_not: bool,
    /// All of it stood in quotes, so it names no field.
    is_text: bool,
}

/// The words of a query. A quoted text and a /pattern/ keep their spaces, and a quote that is still open goes to the end.
fn words_of(query: &str) -> Vec<Word> {
    let all: Vec<char> = query.chars().collect();
    let mut words = Vec::new();
    let mut at = 0;
    while at < all.len() {
        if all[at].is_whitespace() {
            at += 1;
            continue;
        }
        let is_not = all[at] == '-' && all.get(at + 1).is_some_and(|c| !c.is_whitespace());
        at += usize::from(is_not);
        let name = name_before_quote(&all[at..]);
        let (text, is_text, length) = match name {
            Some(name) => {
                let (inside, length) = quoted(&all[at + name + 1..]);
                (all[at..at + name].iter().collect::<String>() + &inside, name == 0, name + 1 + length)
            }
            None => {
                let end = pattern_end(&all[at..])
                    .unwrap_or_else(|| all[at..].iter().position(|c| c.is_whitespace()).unwrap_or(all.len() - at));
                (all[at..at + end].iter().collect(), false, end)
            }
        };
        at += length;
        // Only the name of a field so far
        let is_begun =
            !is_text && text.strip_suffix(':').is_some_and(|name| !name.is_empty() && name.chars().all(in_name));
        if !text.is_empty() && !is_begun {
            words.push(Word { text, is_not, is_text });
        }
    }
    words
}
fn in_name(c: char) -> bool {
    c.is_ascii_lowercase() || c == '-'
}
/// How long the name with its colon is that stands in front of a quote: 0 if the quote is the first letter
fn name_before_quote(all: &[char]) -> Option<usize> {
    if all.first() == Some(&'"') {
        return Some(0);
    }
    let length = all.iter().take_while(|c| in_name(**c)).count();
    (length > 0 && all.get(length) == Some(&':') && all.get(length + 1) == Some(&'"')).then_some(length + 1)
}
/// The text up to the quote that ends it, and how many letters that took
fn quoted(all: &[char]) -> (String, usize) {
    let (mut text, mut at) = (String::new(), 0);
    while at < all.len() {
        match all[at] {
            '"' => return (text, at + 1),
            '\\' if matches!(all.get(at + 1), Some('"' | '\\')) => {
                text.push(all[at + 1]);
                at += 2;
            }
            c => {
                text.push(c);
                at += 1;
            }
        }
    }
    (text, at)
}
fn pattern_end(all: &[char]) -> Option<usize> {
    if all.first() != Some(&'/') {
        return None;
    }
    let mut at = 1;
    while *all.get(at)? != '/' {
        at += if all[at] == '\\' { 2 } else { 1 };
    }
    (at > 1 && all.get(at + 1).is_none_or(|c| c.is_whitespace())).then_some(at + 1)
}

fn test_of(word: &Word) -> Result<Test, String> {
    let small = || word.text.to_lowercase();
    if word.is_text {
        return Ok(Test::Has("said", vec![small()]));
    }
    if let Some(inside) = word.text.strip_prefix('/').and_then(|text| text.strip_suffix('/')).filter(|s| !s.is_empty())
    {
        let source: Vec<u16> = inside.encode_utf16().collect();
        let pattern = RegExp::new(&source, "i").map_err(|why| format!("/{inside}/ is no pattern: {why:?}"))?;
        return Ok(Test::Pattern(Box::new(pattern)));
    }
    let letters = word.text.chars().take_while(char::is_ascii_lowercase).count();
    let (name, rest) = word.text.split_at(letters);
    let (is_exact, rest) = match (rest.strip_prefix("-is:"), rest.strip_prefix(':')) {
        (Some(rest), _) => (true, rest),
        (_, Some(rest)) => (false, rest),
        _ => return Ok(Test::Has("said", vec![small()])),
    };
    // An address is a text like any other.
    if name.is_empty() || rest.is_empty() || rest.starts_with("//") {
        return Ok(Test::Has("said", vec![small()]));
    }
    let known = TEXTS.into_iter().find(|one| *one == name && name != "said");
    if let Some(number) = NUMBERS.into_iter().find(|one| *one == name && !is_exact) {
        let ranges = rest.split(',').map(range_of).collect::<Option<_>>();
        return ranges
            .map(|ranges| Test::Number(number, ranges))
            .ok_or_else(|| format!("{name}: takes a number such as 200, 4xx or >10k, and not {rest:?}"));
    }
    let Some(field) = known else {
        return Err(unknown(name));
    };
    if is_exact {
        return Ok(Test::Exactly(field, rest.to_string()));
    }
    let same = |n: f64| vec![Range::Than(Than::Same, n)];
    Ok(match (field, rest) {
        ("mark" | "error", "*") => Test::Any(field),
        ("error", _) if rest.strip_prefix('-').is_some_and(is_digits) => {
            Test::Number(field, same(rest.parse().unwrap()))
        }
        // A number names one script, anything else a part of its address.
        ("script", _) if is_digits(rest) => Test::Number(field, same(rest.parse().unwrap())),
        ("script", _) => Test::Has("src", vec![rest.to_lowercase()]),
        ("type", _) => {
            Test::Has(field, rest.to_lowercase().split(',').filter(|one| !one.is_empty()).map(String::from).collect())
        }
        _ => Test::Has(field, vec![rest.to_lowercase()]),
    })
}
fn is_digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())
}

fn range_of(text: &str) -> Option<Range> {
    let text = text.to_ascii_lowercase();
    if text == "none" {
        return Some(Range::Unknown);
    }
    if let [hundred @ b'1'..=b'5', b'x', b'x'] = text.as_bytes() {
        return Some(Range::Hundred(f64::from(hundred - b'0')));
    }
    let signs = [(">=", Than::AtLeast), ("<=", Than::AtMost), (">", Than::More), ("<", Than::Less), ("=", Than::Same)];
    let (how, rest) =
        signs.iter().find_map(|(sign, how)| Some((*how, text.strip_prefix(sign)?))).unwrap_or((Than::Same, &text));
    let (digits, size) = match rest.as_bytes().last()? {
        b'k' | b's' => (&rest[..rest.len() - 1], 1e3),
        b'm' => (&rest[..rest.len() - 1], 1e6),
        _ => (rest, 1.0),
    };
    let (whole, part) = digits.split_once('.').unwrap_or((digits, "0"));
    (is_digits(whole) && is_digits(part)).then(|| Range::Than(how, digits.parse::<f64>().unwrap() * size))
}

/// What to write instead of a name that no row has
fn unknown(name: &str) -> String {
    let all = || TEXTS.into_iter().filter(|one| *one != "said").chain(NUMBERS);
    let nearest = all().min_by_key(|one| distance(name, one)).filter(|one| distance(name, one) <= 2);
    let hint = nearest.map(|one| format!(" Did you mean {one}:?")).unwrap_or_default();
    format!(
        "No row has {name}:.{hint} Known are {}. Put the text in quotes to look for it as it is",
        all().collect::<Vec<_>>().join(", ")
    )
}
fn distance(a: &str, b: &str) -> usize {
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.bytes().enumerate() {
        let mut before = std::mem::replace(&mut row[0], i + 1);
        for (j, y) in b.bytes().enumerate() {
            let next = (before + usize::from(x != y)).min(row[j] + 1).min(row[j + 1] + 1);
            before = std::mem::replace(&mut row[j + 1], next);
        }
    }
    row[b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Request(usize, Option<f64>, &'static str, f64);
    impl Row for Request {
        fn texts(&self, name: &str) -> Vec<String> {
            let url = format!("https://shop.example/{}", self.0);
            let text = match name {
                "kind" => "send".into(),
                "host" => "shop.example".into(),
                "url" | "said" => url,
                "type" => if self.0 % 2 == 0 { "json" } else { "font" }.into(),
                "error" => self.2.into(),
                _ => String::new(),
            };
            vec![text]
        }
        fn number(&self, name: &str) -> Count {
            match name {
                "status" => self.1.map_or(Count::Unknown, Count::Is),
                "error" => Count::Is(self.3),
                "down" => Count::Is(self.0 as f64 * 1000.0),
                "id" => Count::Is(self.0 as f64),
                _ => Count::Never,
            }
        }
    }
    fn requests() -> Vec<Request> {
        let ends = [
            (Some(200.0), "", 0.0),
            (Some(304.0), "", 0.0),
            (Some(401.0), "", 0.0),
            (Some(403.0), "ERR_FAILED", -2.0),
            (Some(500.0), "", 0.0),
            (None, "ERR_CONNECTION_REFUSED", -102.0),
            (None, "", 0.0),
            (None, "ERR_CERT_AUTHORITY_INVALID", -202.0),
        ];
        ends.into_iter().enumerate().map(|(id, (status, error, number))| Request(id, status, error, number)).collect()
    }
    fn ids(query: &str) -> Vec<usize> {
        let filter = Filter::read(query).unwrap();
        requests().into_iter().filter(|row| filter.fits(row).unwrap()).map(|row| row.0).collect()
    }

    #[test]
    fn a_request_is_found_by_its_code_and_by_having_none() {
        for (query, expected) in [
            ("status:403", vec![3]),
            ("status:4xx", vec![2, 3]),
            ("status:401,5xx", vec![2, 4]),
            ("status:none", vec![5, 6, 7]),
            ("-status:none kind:send", vec![0, 1, 2, 3, 4]),
            ("error:*", vec![3, 5, 7]),
            ("status:4xx error:*", vec![3]),
            ("error:-2", vec![3]),
            ("error:-20", vec![]),
            ("error:-202", vec![7]),
            ("error:ERR_CERT", vec![7]),
            ("error:failed", vec![3]),
            ("down:>5k", vec![6, 7]),
            ("down:<=1k", vec![0, 1]),
            ("down:>=0.007m", vec![7]),
            ("type:json,css", vec![0, 2, 4, 6]),
            ("host:=shop.example id:3", vec![3]),
            ("host:=shop", vec![]),
            ("host-is:shop.example id:3", vec![3]),
            ("/EXAMPLE\\/[12]$/", vec![1, 2]),
            ("https://shop.example/4", vec![4]),
            ("\"example/5\"", vec![5]),
            ("", vec![0, 1, 2, 3, 4, 5, 6, 7]),
        ] {
            assert_eq!(ids(query), expected, "{query}");
        }
    }
    #[test]
    fn what_is_not_known_is_refused_and_says_what_to_write() {
        let problem = |query| Filter::read(query).err().unwrap_or_default();
        assert!(problem("statsu:403").contains("Did you mean status:?"));
        assert!(problem("colour:red").contains("Known are op, kind"));
        assert!(problem("status:401,x").contains("takes a number"));
        assert!(problem("down:>x").contains("takes a number"));
        assert!(problem("/(/").contains("is no pattern"));
        assert!(problem("said:x").contains("No row has said:"));
        assert!(Filter::read("\"statsu:403\"").is_ok());
    }
    #[test]
    fn words_are_cut_as_in_the_page() {
        let cut = |query: &str| -> Vec<(String, bool, bool)> {
            words_of(query).into_iter().map(|word| (word.text, word.is_not, word.is_text)).collect()
        };
        let word = |text: &str, is_not, is_text| (text.to_string(), is_not, is_text);
        assert_eq!(cut("a -b"), [word("a", false, false), word("b", true, false)]);
        assert_eq!(cut("\"a b\" -host:\"x y\""), [word("a b", false, true), word("host:x y", true, false)]);
        assert_eq!(cut(r#""a \"b\" \\" c"#), [word("a \"b\" \\", false, true), word("c", false, false)]);
        assert_eq!(cut("\"open to the end"), [word("open to the end", false, true)]);
        assert_eq!(cut("/a b/ /c"), [word("/a b/", false, false), word("/c", false, false)]);
        assert_eq!(cut(r"/a\/b/"), [word(r"/a\/b/", false, false)]);
        assert_eq!(cut("host: - \"\""), [word("-", false, false)]);
    }
}
