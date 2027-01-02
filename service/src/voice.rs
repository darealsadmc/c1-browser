//! Speech to text on this computer. The microphone is open only between `start` and `end`, its sound stays in memory and
//! goes to whisper.cpp, which runs here as a program of its own. That and its model are fetched once, when the person
//! asks for it, and used only when they are the very files named here.

use crate::keys::{hex, sha256};
use crate::web::{send, Request, Stop};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, PoisonError};

/// Samples in a second, one channel of 16 bits: what the model was made for
pub const RATE: usize = 16_000;
/// Five minutes. What was said until then is written down.
const MOST: usize = RATE * 300;
/// A twentieth of a second
const PIECE: usize = RATE / 20;
/// Loudest sample of a quiet room, of 32,768. From silence the model makes up words.
const QUIET: u16 = 400;

struct Piece {
    name: &'static str,
    address: &'static str,
    size: usize,
    sha256: &'static str,
}
const PROGRAM: Piece = Piece {
    name: "whisper-bin-x64.zip",
    address: "https://github.com/ggml-org/whisper.cpp/releases/download/v1.9.2/whisper-bin-x64.zip",
    size: 8_194_445,
    sha256: "49dcc16de826f20bd53d44f947a1ae49dfa81f86cad67a64d80820cb192d674a",
};
const MODEL: Piece = Piece {
    name: "ggml-base-q5_1.bin",
    address: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin",
    size: 59_707_625,
    sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
};
/// Bytes that `fetch` loads
pub const SIZE: usize = PROGRAM.size + MODEL.size;
const EXE: &str = "whisper-cli.exe";
/// Words that the model would otherwise write as others that sound like them: "upcode", "turn style", "a frame"
const LIKELY: &str = "Deobfuscate, devirtualize, decompile, obfuscated, opcode, bytecode, WebAssembly, WASM, VM, iframe, \
    fetch, payload, cookie, base64, JSON, SHA-256, HMAC, AES, nonce, token, fingerprint, canvas, WebGL, navigator, user \
    agent, sandbox, Cloudflare, Turnstile, BotGuard, reCAPTCHA, hCaptcha, Akamai, DataDome.";

/// Gives the sound of a microphone, or of the one that is set in Windows, to the closure, a twentieth of a second at a
/// time, until that says it is enough.
pub type Source = fn(Option<&str>, &mut dyn FnMut(&[i16]) -> bool) -> Result<(), String>;

pub struct Voice {
    folder: PathBuf,
    source: Source,
    now: Mutex<Now>,
    /// Ends a download
    stop: Stop,
}
#[derive(Clone, Copy, PartialEq, Debug)]
enum Now {
    Idle,
    Listens,
    /// The sound heard so far is wanted, or not.
    Ends(bool),
    Works,
}

/// Hears a sound file at the speed it was recorded with, and silence after it.
fn played(path: &Path, takes: &mut dyn FnMut(&[i16]) -> bool) -> Result<(), String> {
    let file = std::fs::read(path).map_err(|e| format!("The sound in C1_MICROPHONE cannot be read: {e}"))?;
    let samples = samples_of(&file).ok_or("The sound in C1_MICROPHONE has to be WAV, 16 kHz, 16 bits, one channel")?;
    let (began, mut pieces) = (std::time::Instant::now(), samples.chunks(PIECE));
    for n in 1.. {
        let at = std::time::Duration::from_millis(50 * n);
        std::thread::sleep(at.saturating_sub(began.elapsed()));
        if !takes(pieces.next().unwrap_or(&[0; PIECE])) {
            break;
        }
    }
    Ok(())
}
/// The samples of a WAV file as `wav` makes it. Programs put other parts in front of them.
fn samples_of(file: &[u8]) -> Option<Vec<i16>> {
    let number = |at: usize| Some(u32::from_le_bytes(file.get(at..at + 4)?.try_into().ok()?) as usize);
    if file.get(..4)? != b"RIFF" || file.get(8..12)? != b"WAVE" {
        return None;
    }
    let (mut at, mut is_ours) = (12, false);
    loop {
        let (name, size) = (file.get(at..at + 4)?, number(at + 4)?);
        let inside = file.get(at + 8..(at + 8).checked_add(size)?.min(file.len()))?;
        match name {
            b"fmt " => is_ours = inside.get(..8)? == [1, 0, 1, 0, 0x80, 0x3e, 0, 0] && inside.get(14..16)? == [16, 0],
            b"data" if is_ours => {
                return Some(inside.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect())
            }
            b"data" => return None,
            _ => (),
        }
        at += 8 + size + size % 2;
    }
}

impl Voice {
    pub fn at(folder: impl Into<PathBuf>) -> Voice {
        Voice::from(folder, |microphone, takes| match crate::sound::file() {
            Some(path) if microphone == Some(crate::sound::FILE) => played(&path, takes),
            _ => microphone::listen(microphone, takes),
        })
    }
    pub fn from(folder: impl Into<PathBuf>, source: Source) -> Voice {
        Voice { folder: folder.into(), source, now: Mutex::new(Now::Idle), stop: Stop::default() }
    }
    fn with<T>(&self, run: impl FnOnce(&mut Now) -> T) -> T {
        run(&mut self.now.lock().unwrap_or_else(PoisonError::into_inner))
    }
    fn is_there(&self) -> bool {
        [EXE, MODEL.name].iter().all(|name| self.folder.join(name).is_file())
    }
    /// `busy` also for a page that only asks, while another one records.
    pub fn state(&self) -> &'static str {
        match self.with(|now| *now) {
            Now::Idle if self.is_there() => "ready",
            Now::Idle => "missing",
            _ => "busy",
        }
    }
    fn begin(&self, what: Now) -> Result<(), String> {
        self.with(|now| match now {
            Now::Idle => {
                *now = what;
                Ok(())
            }
            Now::Listens => Err("It is already listening".into()),
            _ => Err("It is still working on what was said".into()),
        })
    }
    /// Ends the recording. Its text is wanted, or it is thrown away.
    pub fn end(&self, is_wanted: bool) {
        self.with(|now| {
            if *now == Now::Listens {
                *now = Now::Ends(is_wanted);
            }
        });
    }
    /// For the end of the program
    pub fn close(&self) {
        self.stop.now();
        self.end(false);
    }

    /// Comes before `listen`. Whoever calls `end` right after it is heard, also when `listen` runs on another thread.
    pub fn start(&self) -> Result<(), String> {
        if !self.is_there() {
            return Err("Speech to text is not installed".into());
        }
        self.begin(Now::Listens)
    }
    /// Listens until `end` and gives what was said, or nothing when it is not wanted. `hears` gets the loudness, 0 to 100.
    pub fn listen(&self, microphone: Option<&str>, hears: impl Fn(u32)) -> Result<Option<String>, String> {
        let said = self.heard(microphone, hears);
        self.with(|now| *now = Now::Idle);
        said
    }
    fn heard(&self, microphone: Option<&str>, hears: impl Fn(u32)) -> Result<Option<String>, String> {
        let mut sound: Vec<i16> = Vec::new();
        let mut loudest = 0;
        (self.source)(microphone, &mut |piece| {
            sound.extend(piece);
            let peak = piece.iter().map(|one| one.unsigned_abs()).max().unwrap_or(0);
            loudest = loudest.max(peak);
            hears(loudness(peak));
            sound.len() < MOST && self.with(|now| *now == Now::Listens)
        })?;
        let is_wanted = self.with(|now| std::mem::replace(now, Now::Works)) != Now::Ends(false);
        if !is_wanted {
            return Ok(None);
        }
        if loudest < QUIET {
            return Ok(Some(String::new()));
        }
        text_of(&self.folder.join(EXE), &self.folder.join(MODEL.name), &wav(&sound)).map(Some)
    }

    /// Loads the program and its model. `has` gets the number of bytes so far.
    pub fn fetch(&self, has: impl Fn(usize)) -> Result<(), String> {
        self.begin(Now::Works)?;
        self.stop.again();
        let done = self.fetched(has);
        self.with(|now| *now = Now::Idle);
        done
    }
    fn fetched(&self, has: impl Fn(usize)) -> Result<(), String> {
        let wrong = |why: std::io::Error| format!("{}: {why}", self.folder.display());
        std::fs::create_dir_all(&self.folder).map_err(wrong)?;
        let packed = loaded(&PROGRAM, &self.stop, &has)?;
        let model = loaded(&MODEL, &self.stop, |bytes| has(PROGRAM.size + bytes))?;
        let (zip, part) = (self.folder.join(PROGRAM.name), self.folder.join("model.part"));
        std::fs::write(&zip, packed).map_err(wrong)?;
        let unpacked = unpack(&zip, &self.folder);
        std::fs::remove_file(&zip).map_err(wrong)?;
        unpacked?;
        // Under its name it is always whole.
        std::fs::write(&part, model).and_then(|()| std::fs::rename(&part, self.folder.join(MODEL.name))).map_err(wrong)
    }
}

fn loaded(piece: &Piece, stop: &Stop, has: impl Fn(usize)) -> Result<Vec<u8>, String> {
    let wrong = |why: String| format!("{} was not loaded: {why}", piece.name);
    let request = Request { method: "GET", address: piece.address, fields: vec![], body: b"", may_move: true };
    let mut answer = send(&request, stop).map_err(wrong)?;
    if answer.status != 200 {
        return Err(wrong(format!("status {}", answer.status)));
    }
    let mut all = Vec::with_capacity(piece.size);
    loop {
        let more = answer.more().map_err(wrong)?;
        if more.is_empty() {
            break;
        }
        all.extend(more);
        if all.len() > piece.size {
            break;
        }
        has(all.len());
    }
    if hex(&sha256(&all)) != piece.sha256 {
        return Err(wrong("it is not the file it should be".into()));
    }
    Ok(all)
}
fn quiet_command(program: &Path) -> Command {
    let mut command = Command::new(program);
    command.stderr(Stdio::null());
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // No window of its own
    command
}
/// The program and its libraries, without the others that are in the same file. Windows has had `tar` since 2018.
fn unpack(zip: &Path, to: &Path) -> Result<(), String> {
    let system = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from("C:\\Windows"), PathBuf::from);
    let mut command = quiet_command(&system.join("System32").join("tar.exe"));
    command.arg("-xf").arg(zip).arg("-C").arg(to).args(["--strip-components", "1"]);
    command.args(["Release/whisper-cli.exe", "Release/whisper.dll", "Release/ggml*.dll"]);
    match command.status() {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(format!("{} was not unpacked: {status}", PROGRAM.name)),
        Err(why) => Err(format!("{} was not unpacked: {why}", PROGRAM.name)),
    }
}

/// As an ear hears it: 0 is a quiet room, 50 decibels below the loudest that a microphone can say, which is 100.
fn loudness(peak: u16) -> u32 {
    let decibels = 20.0 * (f32::from(peak.max(1)) / 32_768.0).log10();
    ((decibels + 50.0) * 2.0).clamp(0.0, 100.0) as u32
}
fn wav(sound: &[i16]) -> Vec<u8> {
    let (bytes, rate) = (sound.len() as u32 * 2, RATE as u32);
    let mut file = Vec::with_capacity(44 + sound.len() * 2);
    file.extend(b"RIFF");
    file.extend((36 + bytes).to_le_bytes());
    file.extend(b"WAVEfmt ");
    file.extend(16u32.to_le_bytes());
    for half in [1u16, 1] {
        file.extend(half.to_le_bytes()); // Plain samples, one channel
    }
    file.extend(rate.to_le_bytes());
    file.extend((rate * 2).to_le_bytes());
    for half in [2u16, 16] {
        file.extend(half.to_le_bytes()); // Bytes and bits of a sample
    }
    file.extend(b"data");
    file.extend(bytes.to_le_bytes());
    sound.iter().for_each(|one| file.extend(one.to_le_bytes()));
    file
}
/// The language is the one that is spoken. Nothing is written to a file: `-of` only keeps the program from taking the
/// name of its input, which is the standard input, for one.
fn text_of(program: &Path, model: &Path, sound: &[u8]) -> Result<String, String> {
    let threads = std::thread::available_parallelism().map_or(4, |n| (n.get() / 2).clamp(1, 8));
    let mut command = quiet_command(program);
    command
        .arg("-m")
        .arg(model)
        .args(["-f", "-", "-of", "none", "-nt", "-np", "-sns", "-l", "auto", "--prompt", LIKELY, "-t"]);
    command.arg(threads.to_string()).stdin(Stdio::piped()).stdout(Stdio::piped());
    let mut child = command.spawn().map_err(|why| format!("whisper.cpp did not start: {why}"))?;
    let (Some(mut input), Some(mut output)) = (child.stdin.take(), child.stdout.take()) else {
        return Err("whisper.cpp has no input or output".into());
    };
    let mut text = Vec::new();
    // It reads all of the sound before it writes. When it ends early, its status says so.
    let _ = input.write_all(sound);
    drop(input);
    let read = output.read_to_end(&mut text);
    let status = child.wait().map_err(|why| why.to_string())?;
    if !status.success() || read.is_err() {
        return Err(format!("whisper.cpp ended with {status}"));
    }
    let text = String::from_utf8_lossy(&text);
    let words: Vec<&str> = text.split_whitespace().collect();
    Ok(if is_made_up(&words) { String::new() } else { words.join(" ") })
}
/// What the model writes when it hears keys or a hum and no voice: "you", or one word again and again
fn is_made_up(words: &[&str]) -> bool {
    let plain = |word: &str| word.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    let Some(first) = words.first().map(|word| plain(word)) else { return false };
    (words.len() > 3 || first == "you") && words.iter().all(|word| plain(word) == first)
}

#[cfg(windows)]
mod microphone {
    use super::RATE;
    use crate::sound::number_of;
    use std::ptr::{null_mut, read_volatile};

    const ANY: u32 = u32::MAX; // The one that is set in Windows
    const DONE: u32 = 1;
    const SIZE: usize = RATE / 20;

    #[repr(C, packed)]
    struct Format {
        kind: u16,
        channels: u16,
        rate: u32,
        bytes_a_second: u32,
        bytes_a_sample: u16,
        bits: u16,
        more: u16,
    }
    #[repr(C)]
    struct Header {
        data: *mut i16,
        length: u32,
        filled: u32,
        user: usize,
        flags: u32,
        loops: u32,
        next: *mut Header,
        reserved: usize,
    }
    const LENGTH: u32 = size_of::<Header>() as u32;
    #[link(name = "winmm")]
    extern "system" {
        fn waveInOpen(to: *mut usize, device: u32, format: *const Format, call: usize, with: usize, flags: u32) -> u32;
        fn waveInPrepareHeader(handle: usize, header: *mut Header, length: u32) -> u32;
        fn waveInUnprepareHeader(handle: usize, header: *mut Header, length: u32) -> u32;
        fn waveInAddBuffer(handle: usize, header: *mut Header, length: u32) -> u32;
        fn waveInStart(handle: usize) -> u32;
        fn waveInReset(handle: usize) -> u32;
        fn waveInClose(handle: usize) -> u32;
    }
    fn done(result: u32) -> Result<(), String> {
        match result {
            0 => Ok(()),
            2 | 6 => Err("There is no microphone".into()),
            4 => Err("The microphone is used by another program".into()),
            1 => Err("Windows lets no program use the microphone: Settings, Privacy, Microphone".into()),
            other => Err(format!("The microphone did not start: error {other}")),
        }
    }

    /// The open microphone with the memory it writes to
    struct Open {
        handle: usize,
        headers: Vec<Box<Header>>,
        _sound: Vec<Vec<i16>>,
    }
    impl Drop for Open {
        fn drop(&mut self) {
            // SAFETY: after the reset the system writes to none of the headers and their memory, which live until here.
            unsafe {
                waveInReset(self.handle);
                for header in &mut self.headers {
                    waveInUnprepareHeader(self.handle, &raw mut **header, LENGTH);
                }
                waveInClose(self.handle);
            }
        }
    }
    pub fn listen(microphone: Option<&str>, takes: &mut dyn FnMut(&[i16]) -> bool) -> Result<(), String> {
        // One that was taken out meanwhile: the other one is better than none.
        let device = microphone.and_then(number_of).unwrap_or(ANY);
        let rate = RATE as u32;
        let format =
            Format { kind: 1, channels: 1, rate, bytes_a_second: rate * 2, bytes_a_sample: 2, bits: 16, more: 0 };
        let mut handle = 0;
        // SAFETY: the format lives until the call returns, and nobody is to be called back.
        done(unsafe { waveInOpen(&raw mut handle, device, &raw const format, 0, 0, 0) })?;
        let mut sound = vec![vec![0i16; SIZE]; 16];
        let headers = sound.iter_mut().map(|piece| {
            let (data, length) = (piece.as_mut_ptr(), (SIZE * 2) as u32);
            Box::new(Header { data, length, filled: 0, user: 0, flags: 0, loops: 0, next: null_mut(), reserved: 0 })
        });
        let headers = headers.collect();
        let mut open = Open { handle, headers, _sound: sound };
        for header in &mut open.headers {
            let header = &raw mut **header;
            // SAFETY: the header and its memory stay where they are until `open` ends.
            unsafe {
                done(waveInPrepareHeader(handle, header, LENGTH))?;
                done(waveInAddBuffer(handle, header, LENGTH))?;
            }
        }
        // SAFETY: the handle is open.
        done(unsafe { waveInStart(handle) })?;
        let mut waited = 0;
        for at in (0..open.headers.len()).cycle() {
            let header = &raw mut *open.headers[at];
            // SAFETY: the system sets the flag when it has written the memory and does not touch it again before it gets
            // it back. `filled` is at most the length.
            while unsafe { read_volatile(&raw const (*header).flags) } & DONE == 0 {
                std::thread::sleep(std::time::Duration::from_millis(10));
                waited += 1;
                if waited > 300 {
                    return Err("The microphone gives no sound".into());
                }
            }
            waited = 0;
            let piece = unsafe { std::slice::from_raw_parts((*header).data, (*header).filled as usize / 2) };
            if !takes(piece) {
                return Ok(());
            }
            done(unsafe { waveInAddBuffer(handle, header, LENGTH) })?;
        }
        Ok(())
    }
}
#[cfg(not(windows))]
mod microphone {
    pub fn listen(_: Option<&str>, _: &mut dyn FnMut(&[i16]) -> bool) -> Result<(), String> {
        Err("The microphone can only be used on Windows so far".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn folder(name: &str) -> PathBuf {
        let folder = std::env::temp_dir().join(format!("voice-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        for file in [EXE, MODEL.name] {
            std::fs::write(folder.join(file), b"no program").unwrap();
        }
        folder
    }
    fn quiet(_: Option<&str>, takes: &mut dyn FnMut(&[i16]) -> bool) -> Result<(), String> {
        while takes(&[3; 1600]) {}
        Ok(())
    }
    fn loud(_: Option<&str>, takes: &mut dyn FnMut(&[i16]) -> bool) -> Result<(), String> {
        while takes(&[-16_384; 1600]) {}
        Ok(())
    }

    #[test]
    fn a_sound_is_a_file_that_every_player_knows() {
        let file = wav(&[1, -2]);
        let number = |at: usize| u32::from_le_bytes(file[at..at + 4].try_into().unwrap());
        assert_eq!((&file[..4], &file[8..16], &file[36..40]), (&b"RIFF"[..], &b"WAVEfmt "[..], &b"data"[..]));
        assert_eq!([4, 24, 28, 40].map(number), [40, 16_000, 32_000, 4]);
        assert_eq!(file[44..], [1, 0, 0xfe, 0xff]);
        // And it is read again, also with a part of another program in it, but no other kind of sound is.
        assert_eq!(samples_of(&file), Some(vec![1, -2]));
        let more = [&file[..36], b"LIST\x03\0\0\0abc\0", &file[36..]].concat();
        assert_eq!(samples_of(&more), Some(vec![1, -2]));
        let mut other = file.clone();
        other[22] = 2;
        assert_eq!((samples_of(&other), samples_of(&file[..30]), samples_of(b"RIFF")), (None, None, None));
    }
    #[test]
    fn one_word_again_and_again_was_not_said() {
        let is = |text: &str| is_made_up(&text.split_whitespace().collect::<Vec<_>>());
        assert!(["you", "You You You You", "You. you, You", "so so so so"].into_iter().all(is));
        assert!(!["", "Stop.", "no no no", "you see", "Who are you?"].into_iter().any(is));
    }
    #[test]
    fn loudness_goes_by_the_ear() {
        assert_eq!([0, 33, 104, 1_036, 10_362, 32_767].map(loudness), [0, 0, 0, 39, 79, 99]);
    }
    #[test]
    fn silence_is_no_text_and_what_is_not_wanted_goes_nowhere() {
        let (at, heard) = (folder("quiet"), AtomicUsize::new(0));
        let silent = Voice::from(&at, quiet);
        let listen = |voice: &Voice, is_wanted| {
            voice.start().unwrap();
            heard.store(0, Ordering::Relaxed);
            voice.listen(None, |_| {
                if heard.fetch_add(1, Ordering::Relaxed) == 4 {
                    assert_eq!(voice.state(), "busy");
                    assert_eq!(voice.start(), Err("It is already listening".into()));
                    voice.end(is_wanted);
                }
            })
        };
        assert_eq!(listen(&silent, true), Ok(Some(String::new())));
        assert_eq!(silent.state(), "ready");
        assert_eq!(heard.load(Ordering::Relaxed), 5);
        let noisy = Voice::from(&at, loud);
        assert_eq!(listen(&noisy, false), Ok(None));
        // Only what is wanted goes to the program, which is none here. After the fault it can be used again.
        assert!(listen(&noisy, true).unwrap_err().contains("did not start"));
        assert_eq!(listen(&noisy, false), Ok(None));
        // An end before the first sound counts too.
        noisy.start().unwrap();
        noisy.end(false);
        assert_eq!(noisy.listen(None, |_| ()), Ok(None));
        std::fs::remove_dir_all(at).unwrap();
    }
    #[test]
    fn it_ends_by_itself_and_needs_its_files() {
        let (at, heard) = (folder("long"), AtomicUsize::new(0));
        let silent = Voice::from(&at, quiet);
        let count = |_| _ = heard.fetch_add(1, Ordering::Relaxed);
        silent.start().unwrap();
        assert_eq!(silent.listen(None, count), Ok(Some(String::new())));
        assert_eq!(heard.load(Ordering::Relaxed), 3000);
        std::fs::remove_dir_all(&at).unwrap();
        assert!(silent.start().unwrap_err().contains("not installed"));
    }
    /// With the real files in the folder `VOICE` and the sound of a voice in `said.wav` there: `cargo test -- --ignored`
    #[test]
    #[ignore = "needs the program, the model and a recorded voice"]
    fn a_voice_is_written_down() {
        let at = PathBuf::from(std::env::var_os("VOICE").unwrap());
        let text = text_of(&at.join(EXE), &at.join(MODEL.name), &std::fs::read(at.join("said.wav")).unwrap()).unwrap();
        assert!(text.contains("the body of this request"), "{text}");
    }
}
