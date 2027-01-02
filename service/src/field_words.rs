//! Words of this field that a model for speech writes as others which sound like them. Only what can not be right
//! English is changed: "each of code" is, "clean up code" and "is this a frame?" are not.

/// Before a noun. Two of them, or one and "of", do not follow each other.
const ARTICLES: [&str; 3] = ["the", "an", "every"];
const BEFORE_OPCODE: [&str; 7] = ["the", "an", "every", "each", "which", "this", "next"];

/// A word without the signs around it, in small letters, and the signs after it
fn plain(word: &str) -> (String, &str) {
    let end = word.trim_end_matches(|c: char| !c.is_alphanumeric()).len();
    (word[..end].trim_start_matches(|c: char| !c.is_alphanumeric()).to_lowercase(), &word[end..])
}
/// The right word for one or two others, without a plural
fn right(before: &str, first: &str, second: Option<&str>) -> Option<&'static str> {
    Some(match (first, second) {
        ("upcode" | "op-code", None) | ("op", Some("code")) => "opcode",
        ("of" | "up", Some("code")) if BEFORE_OPCODE.contains(&before) => "opcode",
        ("app", Some("code")) if matches!(before, "each" | "which") => "opcode",
        ("aframe" | "affrain" | "i-frame", None) => "iframe",
        ("a-frame", None) | ("a" | "i" | "eye", Some("frame")) if ARTICLES.contains(&before) => "iframe",
        ("basc64" | "bass64", None) | ("base" | "bass", Some("64")) => "base64",
        _ => return None,
    })
}
pub fn corrected(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    let (mut out, mut before, mut at) = (Vec::with_capacity(words.len()), String::new(), 0);
    while at < words.len() {
        let (first, signs) = plain(words[at]);
        let next = words.get(at + 1).map(|word| plain(word)).filter(|_| signs.is_empty());
        let single = |word: &str| word.strip_suffix('s').unwrap_or(word).to_string();
        let found =
            right(&before, &single(&first), None).map(|word| (word, first.ends_with('s'), signs, 1)).or_else(|| {
                let (second, signs) = next.as_ref()?;
                right(&before, &first, Some(&single(second))).map(|word| (word, second.ends_with('s'), *signs, 2))
            });
        match found {
            Some((word, is_many, signs, count)) => {
                let capital = words[at].starts_with(char::is_uppercase) && at == 0;
                let mut word = word.to_string();
                if capital {
                    word[..1].make_ascii_uppercase();
                }
                out.push(format!("{word}{}{signs}", if is_many { "s" } else { "" }));
                before = word;
                at += count;
            }
            None => {
                out.push(words[at].to_string());
                // A sentence that ended has nothing to do with the next.
                before = if signs.is_empty() { first } else { String::new() };
                at += 1;
            }
        }
    }
    out.join(" ")
}

#[cfg(test)]
mod tests {
    use super::corrected;

    #[test]
    fn broken_english_is_put_right() {
        for (heard, said) in [
            ("name each of code by what it does", "name each opcode by what it does"),
            ("Which of code reads it?", "Which opcode reads it?"),
            ("Count the upcodes, then sort.", "Count the opcodes, then sort."),
            ("Upcode handlers", "Opcode handlers"),
            ("Find the A frame that loads it.", "Find the iframe that loads it."),
            ("And the a-frame that reads them.", "And the iframe that reads them."),
            ("posts to the affrain before", "posts to the iframe before"),
            ("encoded in basc64?", "encoded in base64?"),
            ("or base 64.", "or base64."),
        ] {
            assert_eq!(corrected(heard), said);
        }
    }
    #[test]
    fn right_english_stays() {
        for text in [
            "Clean up code and run the app code.",
            "Is this a frame? Show me a frame of the video.",
            "In which a frame is lost",
            "The quality of code matters, and so does each line of code.",
            "I frame the question. An eye for it.",
            "",
        ] {
            assert_eq!(corrected(text), text);
        }
    }
}
