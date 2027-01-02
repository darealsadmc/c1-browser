//! The agents that may ask over HTTP. Each has a name and a key. Only the SHA-256 of a key is kept, so the file gives
//! nobody a key, and the key itself is shown once, when it is made.

use crate::json::Json;
use std::fs;
use std::io;
use std::path::PathBuf;

const MOST_NAME: usize = 40;

pub struct Keys {
    file: PathBuf,
}
impl Keys {
    pub fn at(file: impl Into<PathBuf>) -> Keys {
        Keys { file: file.into() }
    }
    /// Name and hash of each. A file that is there but can not be read lets nobody in.
    fn all(&self) -> Result<Vec<(String, String)>, String> {
        let text = match fs::read_to_string(&self.file) {
            Ok(text) => text,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("The keys can not be read: {e}")),
        };
        let all = Json::read(&text)?;
        let Json::Object(fields) = all else {
            return Err("The file of the keys holds none".into());
        };
        let one = |(name, hash): (String, Json)| Some((name, hash.as_text()?.to_string()));
        fields.into_iter().map(one).collect::<Option<_>>().ok_or_else(|| "The file of the keys is damaged".into())
    }
    fn write(&self, all: Vec<(String, String)>) -> Result<(), String> {
        let fields = all.into_iter().map(|(name, hash)| (name, Json::Text(hash))).collect();
        let new = self.file.with_extension("new");
        let written = fs::write(&new, Json::Object(fields).to_string()).and_then(|()| fs::rename(&new, &self.file));
        written.map_err(|e| format!("The keys can not be written: {e}"))
    }
    pub fn names(&self) -> Result<Vec<String>, String> {
        Ok(self.all()?.into_iter().map(|(name, _)| name).collect())
    }
    /// The new key of an agent of this name
    pub fn add(&self, name: &str) -> Result<String, String> {
        let fits = |c: char| c.is_alphanumeric() || " -_.".contains(c);
        if name.trim() != name || name.is_empty() || name.chars().count() > MOST_NAME || !name.chars().all(fits) {
            return Err(format!("A name has 1 to {MOST_NAME} letters, digits, spaces, dots, _ or -"));
        }
        let mut all = self.all()?;
        if all.iter().any(|(one, _)| one == name) {
            return Err(format!("There is an agent {name} already. Take its key back first, or choose another name"));
        }
        let key = format!("key-{}", hex(&random()?));
        all.push((name.to_string(), hex(&sha256(key.as_bytes()))));
        self.write(all)?;
        Ok(key)
    }
    /// Whether there was such an agent. Its key is worth nothing from now on.
    pub fn remove(&self, name: &str) -> Result<bool, String> {
        let mut all = self.all()?;
        let before = all.len();
        all.retain(|(one, _)| one != name);
        let was = all.len() < before;
        if was {
            self.write(all)?;
        }
        Ok(was)
    }
    /// Read anew each time, so a key that was taken back counts no longer at once. What is compared are hashes, so the
    /// time it takes says nothing about a key.
    pub fn agent_of(&self, key: &str) -> Option<String> {
        let hash = hex(&sha256(key.as_bytes()));
        self.all().ok()?.into_iter().find(|(_, one)| *one == hash).map(|(name, _)| name)
    }
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(windows)]
fn random() -> Result<[u8; 32], String> {
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(algorithm: *mut std::ffi::c_void, to: *mut u8, length: u32, flags: u32) -> i32;
    }
    const USE_SYSTEM: u32 = 2;
    let mut bytes = [0; 32];
    // SAFETY: the system writes as many bytes as the list is long, and no algorithm is given with this flag.
    let status = unsafe { BCryptGenRandom(std::ptr::null_mut(), bytes.as_mut_ptr(), 32, USE_SYSTEM) };
    if status == 0 {
        Ok(bytes)
    } else {
        Err(format!("Windows gave no random numbers: {status:#x}"))
    }
}
#[cfg(not(windows))]
fn random() -> Result<[u8; 32], String> {
    use std::io::Read;
    let mut bytes = [0; 32];
    let read = fs::File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut bytes));
    read.map(|()| bytes).map_err(|e| format!("The system gave no random numbers: {e}"))
}

/// The first 32 bits behind the point of the root of the nth prime number: the square root for the state at the
/// beginning, the cube root for the constants of the rounds (FIPS 180-4)
fn of_primes(count: usize, power: u32) -> Vec<u32> {
    let is_prime = |n: &u128| (2..*n).take_while(|d| d * d <= *n).all(|d| n % d != 0);
    let root = |n: u128| {
        // The largest x with x^power <= n * 2^(32 * power)
        let goal = n << (32 * power);
        let (mut low, mut high) = (0u128, 1u128 << 40);
        while low + 1 < high {
            let middle = (low + high) / 2;
            if middle.pow(power) <= goal {
                low = middle
            } else {
                high = middle
            }
        }
        low as u32
    };
    (2u128..).filter(is_prime).take(count).map(root).collect()
}
pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    let rounds = of_primes(64, 3);
    let mut state = of_primes(8, 2);
    let mut all = bytes.to_vec();
    all.push(0x80);
    while all.len() % 64 != 56 {
        all.push(0);
    }
    all.extend((bytes.len() as u64 * 8).to_be_bytes());
    for block in all.chunks(64) {
        let mut w: Vec<u32> = block.chunks(4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]])).collect();
        for i in 16..64 {
            let (a, b) = (w[i - 15], w[i - 2]);
            let low = a.rotate_right(7) ^ a.rotate_right(18) ^ (a >> 3);
            let high = b.rotate_right(17) ^ b.rotate_right(19) ^ (b >> 10);
            w.push(w[i - 16].wrapping_add(low).wrapping_add(w[i - 7]).wrapping_add(high));
        }
        let mut s = state.clone();
        for i in 0..64 {
            let high = s[4].rotate_right(6) ^ s[4].rotate_right(11) ^ s[4].rotate_right(25);
            let choice = (s[4] & s[5]) ^ (!s[4] & s[6]);
            let one = s[7].wrapping_add(high).wrapping_add(choice).wrapping_add(rounds[i]).wrapping_add(w[i]);
            let low = s[0].rotate_right(2) ^ s[0].rotate_right(13) ^ s[0].rotate_right(22);
            let most = (s[0] & s[1]) ^ (s[0] & s[2]) ^ (s[1] & s[2]);
            s.rotate_right(1);
            s[4] = s[4].wrapping_add(one);
            s[0] = one.wrapping_add(low).wrapping_add(most);
        }
        for (sum, one) in state.iter_mut().zip(s) {
            *sum = sum.wrapping_add(one);
        }
    }
    let mut out = [0; 32];
    for (to, word) in out.chunks_mut(4).zip(state) {
        to.copy_from_slice(&word.to_be_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(name: &str) -> Keys {
        let file = std::env::temp_dir().join(format!("keys-{}-{name}.json", std::process::id()));
        let _ = fs::remove_file(&file);
        Keys::at(file)
    }

    /// The examples of the standard, and one that ends where the length just does not fit
    #[test]
    fn a_hash_is_the_one_of_the_standard() {
        for (text, hash) in [
            ("", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
            ("abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"),
            (
                "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
                "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
            ),
        ] {
            assert_eq!(hex(&sha256(text.as_bytes())), hash, "{text}");
        }
    }
    #[test]
    fn a_key_is_known_until_it_is_taken_back() {
        let keys = keys("life");
        assert_eq!(keys.agent_of("key-x"), None);
        let first = keys.add("first").unwrap();
        let second = keys.add("second").unwrap();
        assert_ne!(first, second);
        assert_eq!(keys.agent_of(&first).as_deref(), Some("first"));
        assert_eq!(keys.agent_of(&second).as_deref(), Some("second"));
        assert!(!fs::read_to_string(&keys.file).unwrap().contains(&first), "the key itself is not kept");
        assert!(keys.add("first").unwrap_err().contains("already"));
        assert!(keys.remove("first").unwrap() && !keys.remove("first").unwrap());
        assert_eq!((keys.agent_of(&first), keys.names().unwrap()), (None, vec!["second".to_string()]));
        fs::remove_file(&keys.file).unwrap();
    }
    #[test]
    fn a_wrong_name_and_a_damaged_file_let_nobody_in() {
        let keys = keys("wrong");
        for name in ["", " a", "a\"b", "a\nb", &"x".repeat(41)] {
            assert!(keys.add(name).is_err(), "{name:?}");
        }
        let key = keys.add("ok").unwrap();
        fs::write(&keys.file, "{\"ok\":1}").unwrap();
        assert_eq!(keys.agent_of(&key), None);
        assert!(keys.add("other").is_err(), "a damaged file is not written over");
        fs::remove_file(&keys.file).unwrap();
    }
}
