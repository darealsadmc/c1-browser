//! Where a sentence of a model points at something in a recording, so that the page can open it with a click. What a model
//! says can have been put into its mouth by a page, so all the rest stays text.

use crate::json::Json;

pub const HOW_TO_POINT: &str = "When you name something in a recording, write it as [event 12], [script 3], \
[script 3:LINE:COLUMN], [step 400] or [page 2] with the numbers the tools gave you. The person can open these with a click.";

/// `[{ text }, { text, point: { event: 12 } }, …]`: the texts one after the other are the whole sentence.
pub fn points_in(said: &str) -> Json {
    let mut all = Vec::new();
    let (mut from, mut at) = (0, 0);
    let text = |text: &str| Json::object([("text", Json::text(text))]);
    while let Some(begin) = said[at..].find('[').map(|i| at + i) {
        at = begin + 1;
        let Some((point, length)) = said[at..].split_once(']').and_then(|(one, _)| Some((point_of(one)?, one.len())))
        else {
            continue;
        };
        if begin > from {
            all.push(text(&said[from..begin]));
        }
        at += length + 1;
        from = at;
        let mut one = text(&said[begin..at]);
        one.set("point", point);
        all.push(one);
    }
    if from < said.len() {
        all.push(text(&said[from..]));
    }
    Json::List(all)
}
fn point_of(text: &str) -> Option<Json> {
    let (kind, rest) = text.split_once(' ')?;
    // A request is known by the number of its event.
    let kind = match kind {
        "event" | "request" => "event",
        "script" | "step" | "page" => kind,
        _ => return None,
    };
    let number = |text: &str, most: usize| {
        let fits = (1..=most).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit());
        fits.then(|| text.parse::<u64>().ok().map(Json::number)).flatten()
    };
    let parts: Vec<&str> = rest.split(':').collect();
    match parts[..] {
        [one] => Some(Json::object([(kind, number(one, 12)?)])),
        [one, line, column] if kind == "script" => {
            let (line, column) = (number(line, 9)?, number(column, 9)?);
            Some(Json::object([(kind, number(one, 12)?), ("line", line), ("column", column)]))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_numbers_become_points() {
        let said = "See [event 12] and [script 3:10:5], not [event x] [[step 4] [page 1:2:3]";
        let expected = concat!(
            r#"[{"text":"See "},{"text":"[event 12]","point":{"event":12}},{"text":" and "},"#,
            r#"{"text":"[script 3:10:5]","point":{"script":3,"line":10,"column":5}},{"text":", not [event x] ["},"#,
            r#"{"text":"[step 4]","point":{"step":4}},{"text":" [page 1:2:3]"}]"#
        );
        assert_eq!(points_in(said).to_string(), expected);
        assert_eq!(points_in("").to_string(), "[]");
    }
}
