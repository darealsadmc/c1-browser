//! whisper.cpp as a program of its own: what was said as a whole, and what has been said so far while somebody speaks.
//! The model was not made to write along. So it reads the newest part again and again, and what stands before a pause
//! stays as it is.

use crate::voice::{loudest, quiet_command, wav, QUIET, RATE};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

/// Words that the model would otherwise write as others that sound like them: "upcode", "turn style", "a frame"
const LIKELY: &str = "Deobfuscate, devirtualize, decompile, obfuscated, opcode, bytecode, WebAssembly, WASM, VM, iframe, \
    fetch, payload, cookie, base64, JSON, SHA-256, HMAC, AES, nonce, token, fingerprint, canvas, WebGL, navigator, user \
    agent, sandbox, Cloudflare, Turnstile, BotGuard, reCAPTCHA, hCaptcha, Akamai, DataDome.";
/// A window of 15 seconds, of which the model knows 30. It needs half the time, and with less it repeats itself.
const HALF: &str = "768";
const LONGEST: usize = RATE * 14;
const SHORTEST: usize = RATE * 4;
/// A twentieth of a second
const PIECE: usize = RATE / 20;
/// So much has to be new before it reads again.
const NEW: usize = RATE / 2;
/// The language is known after so much.
const ENOUGH: usize = RATE * 2;

/// What is heard, for the two that work on it: the one that hears, and the one that writes along.
#[derive(Default)]
pub struct Heard {
    sound: Mutex<Vec<i16>>,
    run: Mutex<Run>,
}
#[derive(Default)]
struct Run {
    has_ended: bool,
    child: Option<Child>,
    language: Option<String>,
    /// What was spoken the last time. Good enough for the first words, and it saves the time to find out.
    guess: Option<String>,
}
fn open<T>(what: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}
impl Heard {
    pub fn after(guess: Option<String>) -> Heard {
        Heard { run: Mutex::new(Run { guess, ..Run::default() }), ..Heard::default() }
    }
    pub fn language(&self) -> Option<String> {
        open(&self.run).language.clone()
    }
    /// How many samples there are now
    pub fn add(&self, piece: &[i16]) -> usize {
        let mut sound = open(&self.sound);
        sound.extend(piece);
        sound.len()
    }
    /// Nobody waits any more for what is being written along.
    pub fn end(&self) {
        let mut run = open(&self.run);
        run.has_ended = true;
        if let Some(child) = &mut run.child {
            let _ = child.kill();
        }
    }
    fn has_ended(&self) -> bool {
        open(&self.run).has_ended
    }
}

pub struct Whisper {
    pub program: PathBuf,
    pub model: PathBuf,
}
impl Whisper {
    /// All that was said
    pub fn whole(&self, heard: &Heard) -> Result<String, String> {
        let language = heard.language();
        let sound = open(&heard.sound);
        self.read(&wav(&sound), sound.len() <= LONGEST, language.as_deref(), None).map(|(text, _)| text)
    }
    /// Gives all of the text so far whenever there is more of it, until `heard` ends. A fault ends it too: the text of
    /// the whole comes later, and says what is wrong.
    pub fn along(&self, heard: &Heard, writes: impl Fn(&str)) {
        let (mut from, mut read_to, mut stays) = (0, 0, String::new());
        while !heard.has_ended() {
            let sound = open(&heard.sound)[from..].to_vec();
            let new = &sound[(read_to - from).min(sound.len())..];
            if new.len() < NEW || loudest(new) < QUIET {
                std::thread::sleep(Duration::from_millis(50));
                continue;
            }
            let end = cut(&sound);
            let part = &sound[..end.unwrap_or(sound.len())];
            let is_enough = part.len() >= ENOUGH;
            let known = heard.language();
            let language = known.clone().or_else(|| open(&heard.run).guess.clone().filter(|_| !is_enough));
            let Ok((text, spoken)) = self.read(&wav(part), true, language.as_deref(), Some(heard)) else { return };
            if heard.has_ended() {
                return;
            }
            if is_enough && known.is_none() && !text.is_empty() {
                open(&heard.run).language = spoken;
            }
            let all = [stays.as_str(), text.as_str()].join(" ").trim().to_string();
            read_to = from + part.len();
            if end.is_some() {
                from = read_to;
                stays.clone_from(&all);
            }
            // After a cut there is often more, which comes at once. Without it the text would get shorter for a moment.
            if end.is_none() || loudest(&sound[part.len()..]) < QUIET {
                writes(&all);
            }
        }
    }
    /// The text, and the language when it was not given
    fn read(
        &self,
        sound: &[u8],
        is_short: bool,
        language: Option<&str>,
        heard: Option<&Heard>,
    ) -> Result<(String, Option<String>), String> {
        let threads = std::thread::available_parallelism().map_or(4, |n| (n.get() / 2).clamp(1, 8));
        let mut command = quiet_command(&self.program);
        command.arg("-m").arg(&self.model).args(["-f", "-", "-of", "none", "-nt", "-sns", "--prompt", LIKELY]);
        command.args(["-l", language.unwrap_or("auto"), "-ac", if is_short { HALF } else { "0" }]);
        command.args(["-t", &threads.to_string()]);
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn().map_err(|why| format!("whisper.cpp did not start: {why}"))?;
        let (Some(mut input), Some(mut output), Some(mut notes)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err("whisper.cpp has no input or output".into());
        };
        // Whoever ends the recording can end the program too.
        let mut own = None;
        match heard {
            Some(heard) => {
                let mut run = open(&heard.run);
                if run.has_ended {
                    let _ = child.kill();
                }
                run.child = Some(child);
            }
            None => own = Some(child),
        }
        let (mut text, mut said) = (Vec::new(), Vec::new());
        let read = std::thread::scope(|scope| {
            scope.spawn(|| notes.read_to_end(&mut said));
            // It reads all of the sound before it writes. When it ends early, its status says so.
            let _ = input.write_all(sound);
            drop(input);
            output.read_to_end(&mut text)
        });
        let child = own.or_else(|| heard.and_then(|heard| open(&heard.run).child.take()));
        let status = child.ok_or("whisper.cpp was lost")?.wait().map_err(|why| why.to_string())?;
        if !status.success() || read.is_err() {
            return Err(format!("whisper.cpp ended with {status}"));
        }
        let text = String::from_utf8_lossy(&text);
        let words: Vec<&str> = text.split_whitespace().collect();
        let text = if is_made_up(&words) { String::new() } else { words.join(" ") };
        Ok((text, language_in(&String::from_utf8_lossy(&said))))
    }
}
/// `auto-detected language: en (p = 0.98)` in what it says beside the text
fn language_in(notes: &str) -> Option<String> {
    let (_, rest) = notes.split_once("auto-detected language: ")?;
    let name = rest.split_whitespace().next()?;
    (name.len() < 4 && name.bytes().all(|b| b.is_ascii_lowercase())).then(|| name.into())
}
/// What the model writes when it hears keys or a hum and no voice: "you", or one word again and again
fn is_made_up(words: &[&str]) -> bool {
    let plain = |word: &str| word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    let Some(first) = words.first().map(|word| plain(word)) else { return false };
    (words.len() > 3 || first == "you") && words.iter().all(|word| plain(word) == first)
}
/// Where the newest part can be cut because what stands before it is complete: in the last pause, or where it is most
/// quiet before it gets too long.
fn cut(sound: &[i16]) -> Option<usize> {
    const PAUSE: usize = 10; // Pieces
    let peaks: Vec<u16> = sound.chunks_exact(PIECE).map(loudest).collect();
    let quiet = QUIET.max(peaks.iter().max()? / 10);
    let first = SHORTEST / PIECE;
    let pause = (first..peaks.len().saturating_sub(PAUSE - 1))
        .rev()
        .find(|n| peaks[*n..n + PAUSE].iter().all(|peak| *peak < quiet))
        .map(|n| n + PAUSE / 2);
    let most = LONGEST / PIECE;
    let forced = || {
        let last = peaks.len().min(most);
        (peaks.len() + 20 >= most)
            .then(|| (last - 100..last - 6).min_by_key(|n| peaks[*n..n + 6].iter().map(|p| u32::from(*p)).sum::<u32>()))
            .flatten()
            .map(|n| n + 3)
    };
    pause.or_else(forced).map(|n| n * PIECE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_word_again_and_again_was_not_said() {
        let is = |text: &str| is_made_up(&text.split_whitespace().collect::<Vec<_>>());
        assert!(["you", "You You You You", "You. you, You", "so so so so"].into_iter().all(is));
        assert!(!["", "Stop.", "no no no", "you see", "Who are you?"].into_iter().any(is));
    }
    #[test]
    fn the_language_is_in_the_notes() {
        let notes = "whisper_init\nwhisper_full_with_state: auto-detected language: de (p = 0.91)\n";
        assert_eq!(language_in(notes).as_deref(), Some("de"));
        assert_eq!([language_in("nothing"), language_in("auto-detected language: --help")], [None, None]);
    }
    #[test]
    fn a_text_is_cut_in_a_pause_or_before_it_is_too_long() {
        let part = |seconds: f64, loud: i16| vec![loud; (seconds * RATE as f64) as usize];
        let at = |sound: &[Vec<i16>]| cut(&sound.concat()).map(|end| end as f64 / RATE as f64);
        assert_eq!(at(&[part(3.0, 9000), part(0.9, 50), part(1.0, 9000)]), None, "too soon");
        assert_eq!(at(&[part(5.0, 9000), part(0.3, 50), part(1.0, 9000)]), None, "only between two words");
        assert_eq!(at(&[part(5.0, 9000), part(1.0, 50), part(1.0, 9000)]), Some(5.75));
        assert_eq!(at(&[part(5.0, 9000), part(1.0, 700), part(1.0, 9000)]), Some(5.75), "a room with a fan");
        assert_eq!(at(&[part(11.0, 9000), part(0.3, 3000), part(2.0, 9000)]), Some(11.15));
        let long = at(&[part(60.0, 9000)]).unwrap();
        assert!(long <= 14.0, "{long}");
        assert_eq!(cut(&[]), None);
    }
    /// With the real files in the folder `VOICE` and the sound of a voice in `said.wav` there: `cargo test -- --ignored`
    #[test]
    #[ignore = "needs the program, the model and a recorded voice"]
    fn a_voice_is_written_down() {
        let at = PathBuf::from(std::env::var_os("VOICE").unwrap());
        let whisper = Whisper { program: at.join("whisper-cli.exe"), model: at.join("ggml-base-q5_1.bin") };
        let (heard, texts) = (Heard::default(), Mutex::new(Vec::new()));
        heard.add(&crate::voice::samples_of(&std::fs::read(at.join("said.wav")).unwrap()).unwrap());
        std::thread::scope(|scope| {
            scope.spawn(|| whisper.along(&heard, |text| open(&texts).push(text.to_string())));
            while open(&texts).is_empty() {
                std::thread::sleep(Duration::from_millis(20));
            }
            heard.end();
        });
        assert_eq!(open(&heard.run).language.as_deref(), Some("en"));
        let text = whisper.whole(&heard).unwrap();
        assert!(text.contains("the body of this request"), "{text}");
    }
}
