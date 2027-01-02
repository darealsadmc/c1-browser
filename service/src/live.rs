//! What was said, written down while somebody speaks, by the program in `speech/`. It is told the sound as it comes, so
//! there is nothing left to do at the end.

use crate::field_words::corrected;
use crate::voice::quiet_command;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

/// Words that the model would otherwise write as others that sound like them: "upcode", "turn style", "a frame"
const LIKELY: &str = "Deobfuscate, devirtualize, decompile, obfuscated, opcode, bytecode, WebAssembly, WASM, VM, iframe, \
    fetch, payload, cookie, base64, JSON, SHA-256, HMAC, AES, nonce, token, fingerprint, canvas, WebGL, navigator, user \
    agent, sandbox, Cloudflare, Turnstile, BotGuard, reCAPTCHA, hCaptcha, Akamai, DataDome";
/// It needs a few milliseconds after the last word. Later than this it hangs.
const LAST: Duration = Duration::from_secs(10);

/// What is heard, for the two that work on it: the one that hears, and the one that writes
#[derive(Default)]
pub struct Heard {
    sound: Mutex<Vec<i16>>,
    has_ended: AtomicBool,
}
impl Heard {
    /// How many samples there are now
    pub fn add(&self, piece: &[i16]) -> usize {
        let mut sound = self.sound.lock().unwrap_or_else(PoisonError::into_inner);
        sound.extend(piece);
        sound.len()
    }
    pub fn end(&self) {
        self.has_ended.store(true, Ordering::Release);
    }
    /// What came after so many samples
    fn since(&self, from: usize) -> Vec<i16> {
        self.sound.lock().unwrap_or_else(PoisonError::into_inner).get(from..).unwrap_or_default().to_vec()
    }
}

pub struct Live {
    pub program: PathBuf,
    pub model: PathBuf,
    /// Tells it what is a voice and what is not
    pub silence: PathBuf,
    pub language: &'static str,
}
impl Live {
    pub fn is_there(&self) -> bool {
        [&self.program, &self.model, &self.silence].into_iter().all(|file| file.is_file())
    }
    /// Gives all of the text so far whenever there is more of it, and the last text when `heard` has ended.
    pub fn write(&self, heard: &Heard, writes: impl Fn(&str) + Sync) -> Result<String, String> {
        let mut command = quiet_command(&self.program);
        // The words and what they are taken for are English, and were measured with it only.
        let is_english = self.language == "en";
        let right = move |text: &str| if is_english { corrected(text) } else { text.to_string() };
        command.arg(&self.model).arg(&self.silence).arg(self.language).arg(if is_english { LIKELY } else { "" });
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command.spawn().map_err(|why| format!("Speech to text did not start: {why}"))?;
        let (Some(mut input), Some(output), Some(mut notes)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            return Err("Speech to text has no input or output".into());
        };
        let (gives, last) = channel();
        std::thread::scope(|scope| {
            let why = scope.spawn(move || {
                let mut all = Vec::new();
                let _ = notes.read_to_end(&mut all);
                String::from_utf8_lossy(&all).lines().last().unwrap_or("").to_string()
            });
            let writes = &writes;
            scope.spawn(move || {
                for line in BufReader::new(output).lines().map_while(Result::ok) {
                    match line.split_at_checked(1) {
                        Some(("~", text)) => writes(&right(text)),
                        Some(("=", text)) => drop(gives.send(right(text))),
                        _ => (),
                    }
                }
            });
            let mut from = 0;
            loop {
                let has_ended = heard.has_ended.load(Ordering::Acquire); // First, so that nothing is left behind
                let bytes: Vec<u8> = heard.since(from).iter().flat_map(|one| one.to_le_bytes()).collect();
                from += bytes.len() / 2;
                // When it is gone, its own words say why.
                if input.write_all(&bytes).is_err() || has_ended {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            drop(input);
            let text = last.recv_timeout(LAST);
            if matches!(text, Err(RecvTimeoutError::Timeout)) {
                let _ = child.kill();
            }
            let status = child.wait().map_err(|why| why.to_string())?;
            text.map_err(|_| format!("Speech to text ended with {status}: {}", why.join().unwrap_or_default()))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_that_is_not_there_is_an_error() {
        let [program, model, silence] = ["nothing-here.exe", "nothing", "nothing"].map(PathBuf::from);
        let live = Live { program, model, silence, language: "en" };
        assert!(!live.is_there());
        assert!(live.write(&Heard::default(), |_| ()).unwrap_err().contains("did not start"));
    }
    /// With `speech.exe`, the two models and the sound of a voice in `said.wav` in the folder `VOICE`:
    /// `cargo test -- --ignored`
    #[test]
    #[ignore = "needs the program, the models and a recorded voice"]
    fn a_voice_is_written_down() {
        let at = PathBuf::from(std::env::var_os("VOICE").unwrap());
        let [program, model, silence] = ["speech.exe", "en-es-it-pt.tzf", "silero_vad.onnx"].map(|name| at.join(name));
        let live = Live { program, model, silence, language: "en" };
        let (heard, texts) = (Heard::default(), Mutex::new(Vec::new()));
        heard.add(&crate::voice::samples_of(&std::fs::read(at.join("said.wav")).unwrap()).unwrap());
        heard.end();
        let text = live.write(&heard, |text| texts.lock().unwrap().push(text.to_string())).unwrap();
        assert!(text.contains("the body of this request"), "{text}");
        assert!(!texts.lock().unwrap().is_empty());
        // Its own words say what is wrong.
        let wrong = Live { language: "xx", ..live };
        assert!(wrong.write(&heard, |_| ()).unwrap_err().contains("this model does not have the language given"));
        let none = Live { model: at.join("nothing"), language: "en", ..wrong };
        assert!(none.write(&heard, |_| ()).unwrap_err().contains("ended with"));
    }
}
