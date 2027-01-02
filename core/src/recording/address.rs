//! Which site an address is of, spelled as browsers spell it (the URL standard), and the names of sites as a person
//! writes them. What hides a site rests on this, so an address that can not be read here for certain says so.

use super::text::Text;
use std::net::Ipv6Addr;

/// A host with letters that are not ASCII. Browsers turn them into others by tables that are not here.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Unsure;

/// What stands in place of a script, a function or an address of a site the person has hidden
pub const HIDDEN: &str = "hidden";

fn letters(url: &Text) -> String {
    String::from_utf8_lossy(url.bytes())
        .trim_matches(|c: char| c <= ' ')
        .chars()
        .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
        .collect()
}
fn scheme_of(url: &str) -> Option<(String, &str)> {
    let (scheme, rest) = url.split_once(':')?;
    let is_scheme = scheme.starts_with(|c: char| c.is_ascii_alphabetic())
        && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c));
    is_scheme.then(|| (scheme.to_ascii_lowercase(), rest))
}
/// Host and port of an address of the web, or nothing when it is of another kind or none at all
pub fn host_of(url: &Text) -> Result<Option<String>, Unsure> {
    let url = letters(url);
    let Some((scheme, rest)) = scheme_of(&url) else { return Ok(None) };
    let usual = match scheme.as_str() {
        "http" | "ws" => 80,
        "https" | "wss" => 443,
        _ => return Ok(None),
    };
    let rest = rest.trim_start_matches(['/', '\\']);
    let all = &rest[..rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len())];
    let all = all.rsplit_once('@').map_or(all, |(_, host)| host);
    let (host, port) = match all.rfind(':').filter(|at| !all[*at..].contains(']')) {
        Some(at) => (&all[..at], &all[at + 1..]),
        None => (all, ""),
    };
    let port = match port {
        "" => None,
        _ if !port.bytes().all(|b| b.is_ascii_digit()) => return Ok(None),
        _ => match port.trim_start_matches('0') {
            "" => Some(0),
            digits => match digits.parse::<u16>() {
                Ok(port) => Some(port),
                Err(_) => return Ok(None),
            },
        },
    };
    let host = spelled(host)?;
    Ok(host.map(|host| port.filter(|port| *port != usual).map_or(host.clone(), |port| format!("{host}:{port}"))))
}
fn spelled(host: &str) -> Result<Option<String>, Unsure> {
    if let Some(inside) = host.strip_prefix('[') {
        let address = inside.strip_suffix(']').and_then(|text| text.parse::<Ipv6Addr>().ok());
        return Ok(address.map(|address| format!("[{}]", shown(address))));
    }
    let mut bytes = Vec::with_capacity(host.len());
    let mut rest = host.as_bytes();
    while let [first, behind @ ..] = rest {
        let coded = match behind {
            [a, b, ..] if *first == b'%' => (*a as char).to_digit(16).zip((*b as char).to_digit(16)),
            _ => None,
        };
        bytes.push(coded.map_or(*first, |(high, low)| (high * 16 + low) as u8));
        rest = if coded.is_some() { &behind[2..] } else { behind };
    }
    if !bytes.is_ascii() {
        return Err(Unsure);
    }
    let host: String = bytes.iter().map(|byte| byte.to_ascii_lowercase() as char).collect();
    let is_forbidden = |c: char| c <= ' ' || c == '\x7f' || "#%/:<>?@[\\]^|".contains(c);
    if host.is_empty() || host.contains(is_forbidden) {
        return Ok(None);
    }
    let labels: Vec<&str> = host.strip_suffix('.').unwrap_or(&host).split('.').collect();
    let last = labels.last().copied().unwrap_or_default();
    let is_number = !last.is_empty() && last.bytes().all(|b| b.is_ascii_digit()) || part_of_ip(last).is_some();
    if !is_number {
        return Ok(Some(host));
    }
    Ok(ip_of(&labels).map(|[a, b, c, d]| format!("{a}.{b}.{c}.{d}")))
}
/// One number of an address, also as hex or octal
fn part_of_ip(text: &str) -> Option<u64> {
    let (digits, radix) = match text.as_bytes() {
        [] => return None,
        [b'0', b'x' | b'X', ..] => (&text[2..], 16),
        [b'0', _, ..] => (&text[1..], 8),
        _ => (text, 10),
    };
    if digits.is_empty() {
        return Some(0);
    }
    if !digits.chars().all(|c| c.is_digit(radix)) {
        return None;
    }
    Some(u64::from_str_radix(digits, radix).unwrap_or(u64::MAX))
}
fn ip_of(labels: &[&str]) -> Option<[u8; 4]> {
    if labels.len() > 4 {
        return None;
    }
    let all = labels.iter().map(|one| part_of_ip(one)).collect::<Option<Vec<u64>>>()?;
    let (last, first) = all.split_last()?;
    if first.iter().any(|n| *n > 255) || *last >= 1 << (8 * (5 - all.len())) {
        return None;
    }
    let sum = first.iter().enumerate().fold(*last, |sum, (i, n)| sum + (n << (8 * (3 - i))));
    Some((sum as u32).to_be_bytes())
}
/// The longest row of zeros is left out, and no part is written as four numbers.
fn shown(address: Ipv6Addr) -> String {
    let all = address.segments();
    let (mut best, mut from) = (0..0, 0);
    for at in 0..=8 {
        if at == 8 || all[at] != 0 {
            if at - from > best.len() && at - from > 1 {
                best = from..at;
            }
            from = at + 1;
        }
    }
    let hex = |part: &[u16]| part.iter().map(|n| format!("{n:x}")).collect::<Vec<_>>().join(":");
    if best.is_empty() {
        hex(&all)
    } else {
        format!("{}::{}", hex(&all[..best.start]), hex(&all[best.end..]))
    }
}
/// `new URL(url).hostname` where a page has such an address: without its port, and nothing for what has no host.
/// None: it is no address.
pub fn name_of_host(url: &Text) -> Result<Option<String>, Unsure> {
    if let Some(host) = host_of(url)? {
        let end = host.rfind(':').filter(|at| !host[*at..].contains(']')).unwrap_or(host.len());
        return Ok(Some(host[..end].to_string()));
    }
    let url = letters(url);
    let Some((scheme, rest)) = scheme_of(&url) else { return Ok(None) };
    match scheme.as_str() {
        "http" | "https" | "ws" | "wss" => Ok(None),
        // Behind two slashes a host of its own follows, by rules that are not those of the web.
        _ if rest.starts_with("//") && !rest.starts_with("///") => Err(Unsure),
        _ => Ok(Some(String::new())),
    }
}

/// A browser opens shop.example. with its last dot as the same site, so that no list can be got past with it.
fn plain(host: &str) -> String {
    let mut from = 0;
    while let Some(at) = host[from..].find('.').map(|at| at + from) {
        let end = at + host[at..].bytes().take_while(|b| *b == b'.').count();
        if end == host.len() || host[end..].starts_with(':') {
            return (host[..at].to_string() + &host[end..]).to_lowercase();
        }
        from = end;
    }
    host.to_lowercase()
}
/// The site of an address of the web, or nothing
pub fn site_of(url: &Text) -> Result<Option<String>, Unsure> {
    Ok(host_of(url)?.map(|host| plain(&host)))
}
/// Whose the content of an address is: that of a blob names the site inside.
pub fn site_inside(url: &Text) -> Result<Option<String>, Unsure> {
    let mut rest = url.bytes();
    let behind = |text: &[u8], word: &str| {
        text.get(..word.len()).is_some_and(|start| start.eq_ignore_ascii_case(word.as_bytes())).then_some(word.len())
    };
    while let Some(size) = behind(rest, "blob:").or_else(|| behind(rest, "filesystem:")) {
        rest = &rest[size..];
    }
    // Cut behind ASCII, so what was whole stays so.
    site_of(&Text::utf8(rest))
}
/// People also write ".example.com" and "*.example.com" for a site and all names under it.
fn as_written(site: &str) -> &str {
    site.trim_matches(crate::value::is_space).trim_start_matches(['*', '.'])
}
/// A name somebody wrote into a list, spelled as addresses spell it. Nothing for what names no site.
pub fn as_host(name: &str) -> Result<Option<String>, Unsure> {
    let written = as_written(name);
    let url = letters(&Text::from(format!("https://{written}")));
    let rest = url["https://".len()..].trim_start_matches(['/', '\\']);
    let end = rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len());
    // An empty user, as in "@example.com", leaves nothing behind in the address.
    let is_name = matches!(&rest[end..], "" | "/" | "\\" | "?" | "#" | "/?" | "/#" | "/?#" | "?#")
        && rest[..end].rsplit_once('@').is_none_or(|(user, _)| user.split(':').next() == Some(""));
    let host = host_of(&Text::from(url.as_str()))?.filter(|_| is_name);
    Ok(host.map(|host| plain(&host)).map(|host| host.strip_suffix(":80").unwrap_or(&host).to_string()))
        .map(|host| host.filter(|host| !host.is_empty()))
}
pub fn covers(sites: &[String], host: &str) -> bool {
    !host.is_empty()
        && sites.iter().any(|site| {
            let (site, full) = (plain(as_written(site)), plain(host));
            if site.is_empty() {
                return false;
            }
            let port = full.rfind(':').filter(|at| {
                let digits = &full[at + 1..];
                !site.contains(':') && !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
            });
            let name = &full[..port.unwrap_or(full.len())];
            name.strip_suffix(site.as_str()).is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
        })
}

/// The addresses a header names, and the header with something else in place of some of them: a server names the next
/// one, and a browser the last one.
pub fn readdressed<E>(value: &Text, mut other: impl FnMut(&Text) -> Result<bool, E>) -> Result<Text, E> {
    let text = value.bytes();
    let is_over = |rest: &[u8]| {
        let Some(chunk) = rest.get(..rest.len().min(4)) else { return true };
        let first = chunk.utf8_chunks().next().and_then(|part| part.valid().chars().next());
        first.is_some_and(|c| crate::value::is_space(c) || "\"',;<>".contains(c))
    };
    let (mut out, mut done, mut at) = (Vec::new(), 0, 0);
    while let Some(slashes) = text[at..].windows(2).position(|two| two == b"//").map(|found| found + at) {
        let mut from = slashes;
        if slashes > done && text[slashes - 1] == b':' {
            let name = text[done..slashes - 1].iter().rev().take_while(|b| b.is_ascii_alphabetic()).count();
            from = if name > 0 { slashes - 1 - name } else { slashes };
        }
        let mut end = slashes + 2;
        while end < text.len() && !is_over(&text[end..]) {
            end += text[end + 1..].iter().take_while(|byte| *byte & 0xc0 == 0x80).count() + 1;
        }
        if end == slashes + 2 {
            at = slashes + 1;
            continue;
        }
        let found = Text::utf8(&text[from..end]);
        let whole = if from == slashes { crate::text!["https:", found] } else { found };
        if other(&whole)? {
            out.extend_from_slice(&text[done..from]);
            out.extend_from_slice(HIDDEN.as_bytes());
            done = end;
        } else {
            out.extend_from_slice(&text[done..end]);
            done = end;
        }
        at = end;
    }
    if done == 0 {
        return Ok(value.clone());
    }
    out.extend_from_slice(&text[done..]);
    Ok(Text::whole(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site(url: &str) -> Option<String> {
        site_inside(&Text::from(url)).unwrap()
    }
    #[test]
    fn a_site_is_spelled_as_browsers_do() {
        for (url, expected) in [
            ("https://Shop.Example/a", "shop.example"),
            ("https://shop.example.:8443/", "shop.example:8443"),
            (" http:\\\\u:p@shop.example:080?x", "shop.example"),
            ("blob:https://shop.example/1-2", "shop.example"),
            ("FILESYSTEM:blob:wss://a.b:443", "a.b"),
            ("http://0x7f.1/", "127.0.0.1"),
            ("http://2130706433", "127.0.0.1"),
            ("http://[0:0:1::0:0:1]:80/", "[0:0:1::1]"),
            ("http://[::ffff:1.2.3.4]/", "[::ffff:102:304]"),
            ("http://%73hop.example", "shop.example"),
            ("ht\ntps:shop.example", "shop.example"),
        ] {
            assert_eq!(site(url).as_deref(), Some(expected), "{url}");
        }
        for url in [
            "",
            "app.js",
            "https://",
            "about:blank",
            "data:text/html,x",
            "https://a b/",
            "http://1.2.3.4.5",
            "http://a:99999",
            "file:///c:/x",
        ] {
            assert_eq!(site(url), None, "{url}");
        }
        assert_eq!(site_inside(&Text::from("https://münchen.example")), Err(Unsure));
    }
    #[test]
    fn a_name_in_a_list_covers_the_names_under_it() {
        let hidden = ["bank.example".to_string(), "127.0.0.1:81".to_string()];
        for (host, expected) in [
            ("bank.example", true),
            ("www.bank.example:8080", true),
            ("BANK.example.", true),
            ("mybank.example", false),
            ("127.0.0.1", false),
            ("127.0.0.1:81", true),
            ("", false),
        ] {
            assert_eq!(covers(&hidden, host), expected, "{host}");
        }
        let host = |name| as_host(name).unwrap();
        assert_eq!(host(" *.Bank.example "), Some("bank.example".into()));
        assert_eq!((host("http://x"), host(""), host("a/b"), host("a b")), (None, None, None, None));
        assert_eq!(host("localhost:80"), Some("localhost".into()));
    }
    #[test]
    fn addresses_in_a_header_are_replaced() {
        let change = |text: &str| {
            readdressed(&Text::from(text), |url| Ok::<_, ()>(site_of(url).unwrap() == Some("a.b".into()))).unwrap()
        };
        let changed = change("<https://a.b/x>; rel=x, <//a.b>, https://c.d/");
        assert_eq!(changed, Text::from("<hidden>; rel=x, <hidden>, https://c.d/"));
        assert_eq!(change("no // address"), Text::from("no // address"));
    }
}
