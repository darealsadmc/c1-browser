//! Writes down what somebody says while they speak: `speech <model> <model for silence> <language> <likely words, with
//! commas>`. It hears samples of 16 bits, 16,000 a second, from its input. Whenever there is more text, all of it comes as
//! a line that begins with `~`. When the input ends, the last text comes as a line that begins with `=`.
//! A program of its own, so that its memory is used only while somebody speaks and its faults stay in here.

use std::io::{Read, Write};
use std::process::ExitCode;
use std::sync::mpsc::channel;
use tinyasr::{Event, Models, Options, Session, Word};

/// How much a likely word is preferred. With 1.5, the library's own value, 8 % of the words in technical sentences were
/// wrong, with 2.2 4 %, and with 3 other words began to turn into likely ones.
const LIKELY: f32 = 2.2;

/// What was said: words that stay, and after them those that can still change
#[derive(Default)]
struct Said {
    stays: String,
    open: String,
}
impl Said {
    fn take(&mut self, events: Vec<Event>) {
        for event in events {
            match event {
                Event::Commit(words) => add(&mut self.stays, &words),
                Event::Replace(words) => {
                    self.stays.clear();
                    add(&mut self.stays, &words);
                }
                Event::Partial { open, tail } => {
                    self.open.clear();
                    add(&mut self.open, &open);
                    add(&mut self.open, &tail);
                }
                Event::Eou { .. } => (),
            }
        }
    }
    /// One line. The library marks a sentence that was not ended with dots, which nobody has said.
    fn text(&self) -> String {
        let all = [self.stays.as_str(), &self.open].concat();
        let all = all.split_whitespace().collect::<Vec<_>>().join(" ");
        all.trim_end_matches("...").to_string()
    }
}
fn add(text: &mut String, words: &[Word]) {
    for word in words {
        // Some languages have no spaces.
        if !word.join {
            text.push(' ');
        }
        text.push_str(&word.text);
    }
}

fn run() -> Result<(), String> {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let [model, silence, language, likely] = words.as_slice() else {
        return Err("speech <model> <model for silence> <language> <likely words>".into());
    };
    let (gives, pieces) = channel();
    std::thread::spawn(move || {
        let (mut input, mut piece, mut half) = (std::io::stdin().lock(), [0; 8192], None);
        // A piece can end in the middle of a sample.
        while let Ok(size @ 1..) = input.read(&mut piece) {
            let bytes: Vec<u8> = half.take().into_iter().chain(piece[..size].iter().copied()).collect();
            half = (bytes.len() % 2 == 1).then(|| bytes[bytes.len() - 1]);
            let samples = bytes.chunks_exact(2).map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32_768.0);
            if gives.send(samples.collect::<Vec<f32>>()).is_err() {
                break;
            }
        }
    });
    let mut models = Models::load_file(model, silence)?;
    models.set_threads(std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).clamp(1, 4)));
    let mut session = Session::new(&models, language, Options::default())?;
    let likely: Vec<&str> = likely.split(',').map(str::trim).filter(|word| !word.is_empty()).collect();
    session.set_context_phrases(&likely, LIKELY);

    let (mut said, mut last, mut out) = (Said::default(), String::new(), std::io::stdout().lock());
    let mut say =
        |sign: char, text: &str| writeln!(out, "{sign}{text}").and_then(|()| out.flush()).map_err(|e| e.to_string());
    while let Ok(mut sound) = pieces.recv() {
        pieces.try_iter().for_each(|more| sound.extend(more));
        said.take(session.push(&sound));
        let text = said.text();
        if text != last {
            say('~', &text)?;
            last = text;
        }
    }
    said.take(session.finish());
    say('=', &said.text())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(text: &str) -> Vec<Word> {
        let word = |text: &str| Word { text: text.into(), start: 0.0, end: 0.0, join: false };
        text.split_whitespace().map(word).collect()
    }

    #[test]
    fn what_can_change_comes_after_what_stays() {
        let mut said = Said::default();
        said.take(vec![Event::Partial { open: words("Where does"), tail: words("it") }]);
        assert_eq!(said.text(), "Where does it");
        said.take(vec![Event::Commit(words("Where is it?")), Event::Partial { open: vec![], tail: words("And...") }]);
        assert_eq!(said.text(), "Where is it? And");
        said.take(vec![Event::Eou { at: 1.0, p: 0.9 }, Event::Partial { open: vec![], tail: vec![] }]);
        said.take(vec![Event::Commit(words("And why?"))]);
        assert_eq!(said.text(), "Where is it? And why?");
        said.take(vec![Event::Replace(words("All. New."))]);
        assert_eq!(said.text(), "All. New.");
    }
    #[test]
    fn a_language_without_spaces_gets_none() {
        let mut all = words("你 好 吗");
        all.iter_mut().skip(1).for_each(|word| word.join = true);
        let mut said = Said::default();
        said.take(vec![Event::Commit(all)]);
        assert_eq!(said.text(), "你好吗");
    }
}
