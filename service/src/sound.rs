//! Which microphones this computer has and where its sound goes. Windows knows more about them than a page does: whether
//! one is a headset, and the whole of its name.

/// What something that records or plays is
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Microphone,
    Headset,
    Headphones,
    Speakers,
    Other,
}
impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Microphone => "microphone",
            Kind::Headset => "headset",
            Kind::Headphones => "headphones",
            Kind::Speakers => "speakers",
            Kind::Other => "other",
        }
    }
    /// `EndpointFormFactor` of Windows
    #[cfg(windows)]
    fn of(number: u32) -> Kind {
        match number {
            1 => Kind::Speakers,
            3 => Kind::Headphones,
            4 => Kind::Microphone,
            5 | 6 => Kind::Headset,
            _ => Kind::Other,
        }
    }
}
#[derive(Clone, Debug, PartialEq)]
pub struct Device {
    /// Stays the same when others come and go
    pub id: String,
    pub name: String,
    pub kind: Kind,
}
/// The one that is set in Windows comes first.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Devices {
    pub microphones: Vec<Device>,
    pub output: Option<Device>,
}

#[cfg(windows)]
pub use system::number_of;

/// A sound file that stands in for a microphone, for computers without one and for tests: `C1_MICROPHONE=said.wav`
pub const FILE: &str = "file";
pub fn file() -> Option<std::path::PathBuf> {
    std::env::var_os("C1_MICROPHONE").filter(|path| !path.is_empty()).map(Into::into)
}
pub fn devices() -> Devices {
    #[cfg(windows)]
    let mut all = system::devices();
    #[cfg(not(windows))]
    let mut all = Devices::default();
    if let Some(path) = file() {
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        all.microphones.insert(0, Device { id: FILE.into(), name, kind: Kind::Microphone });
    }
    all
}

#[cfg(windows)]
mod system {
    use super::{Device, Devices, Kind};
    use std::ffi::c_void;
    use std::ptr::null_mut;

    const ANY: usize = u32::MAX as usize;
    const PREFERRED: u32 = 0x2015; // DRVM_MAPPER_PREFERRED_GET
    const ID: u32 = 0x0811; // DRV_QUERYFUNCTIONINSTANCEID
    const ID_SIZE: u32 = 0x0812;
    const MACHINE: isize = 0x8000_0002_u32 as i32 as isize;
    const AS_TEXT: u32 = 2;
    const AS_NUMBER: u32 = 16;
    const PLACE: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio";

    #[link(name = "winmm")]
    extern "system" {
        fn waveInGetNumDevs() -> u32;
        fn waveInMessage(device: usize, what: u32, one: usize, two: usize) -> u32;
        fn waveOutMessage(device: usize, what: u32, one: usize, two: usize) -> u32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(
            root: isize,
            key: *const u16,
            value: *const u16,
            kinds: u32,
            kind: *mut u32,
            to: *mut c_void,
            length: *mut u32,
        ) -> i32;
    }
    type Ask = unsafe extern "system" fn(usize, u32, usize, usize) -> u32;

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }
    fn text_of(all: &[u16]) -> String {
        String::from_utf16_lossy(all.split(|c| *c == 0).next().unwrap_or_default())
    }
    /// The one that is set in Windows
    fn preferred(ask: Ask) -> Option<u32> {
        let (mut device, mut flags) = (u32::MAX, 0u32);
        // SAFETY: the system writes one number to each.
        let result = unsafe { ask(ANY, PREFERRED, (&raw mut device) as usize, (&raw mut flags) as usize) };
        (result == 0 && device != u32::MAX).then_some(device)
    }
    fn id_of(ask: Ask, device: u32) -> Option<String> {
        let mut size = 0u32;
        // SAFETY: the system writes one number.
        if unsafe { ask(device as usize, ID_SIZE, (&raw mut size) as usize, 0) } != 0 || size == 0 {
            return None;
        }
        let mut text = vec![0u16; size as usize / 2 + 1];
        // SAFETY: the memory has room for `size` bytes.
        let result = unsafe { ask(device as usize, ID, text.as_mut_ptr() as usize, size as usize) };
        (result == 0).then(|| text_of(&text))
    }
    fn value(key: &str, name: &str, kinds: u32) -> Option<Vec<u16>> {
        let (key, name) = (wide(key), wide(name));
        let mut all = vec![0u16; 512];
        let mut length = all.len() as u32 * 2;
        // SAFETY: both texts end with a zero, and `length` is the size of the memory in bytes.
        let result = unsafe {
            RegGetValueW(
                MACHINE,
                key.as_ptr(),
                name.as_ptr(),
                kinds,
                null_mut(),
                all.as_mut_ptr().cast(),
                &raw mut length,
            )
        };
        (result == 0).then_some(all)
    }
    /// `side` is Capture or Render. The id is `{0.0.1.00000000}.{…}`, and its second half is the name of its key.
    fn about(side: &str, id: String) -> Option<Device> {
        let key = format!("{PLACE}\\{side}\\{}\\Properties", id.rsplit_once('.')?.1);
        let text = |name| value(&key, name, AS_TEXT).map(|all| text_of(&all)).filter(|text| !text.is_empty());
        let what = text("{a45c254e-df1c-4efd-8020-67d146a850e0},2");
        let of = text("{b3f8fa53-0004-438e-9003-51a46e139bfc},6");
        let name = match (what, of) {
            (Some(what), Some(of)) => format!("{what} ({of})"),
            (Some(one), None) | (None, Some(one)) => one,
            (None, None) => "Without a name".into(),
        };
        let number = value(&key, "{1da5d803-d492-4edd-8c23-e0c0ffee7f0e},0", AS_NUMBER);
        let number = number.map_or(u32::MAX, |all| u32::from(all[0]) | u32::from(all[1]) << 16);
        Some(Device { id, name, kind: Kind::of(number) })
    }

    pub fn devices() -> Devices {
        // SAFETY: nothing is given to it.
        let count = unsafe { waveInGetNumDevs() };
        let first = preferred(waveInMessage);
        let rest = (0..count).filter(|device| Some(*device) != first);
        let microphones = first.into_iter().chain(rest);
        let microphones = microphones.filter_map(|device| about("Capture", id_of(waveInMessage, device)?)).collect();
        let output = preferred(waveOutMessage).and_then(|device| about("Render", id_of(waveOutMessage, device)?));
        Devices { microphones, output }
    }
    /// Its number at this moment. They change when one is taken out.
    pub fn number_of(id: &str) -> Option<u32> {
        // SAFETY: nothing is given to it.
        let count = unsafe { waveInGetNumDevs() };
        (0..count).find(|device| id_of(waveInMessage, *device).as_deref() == Some(id))
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// What is there differs from computer to computer, so this asks only that all of it fits together.
    #[test]
    fn every_microphone_can_be_found_by_its_id() {
        let all = devices();
        for (n, one) in all.microphones.iter().enumerate() {
            assert!(number_of(&one.id).is_some() && !one.name.is_empty(), "{one:?}");
            assert!(all.microphones[..n].iter().all(|other| other.id != one.id), "{one:?} is there twice");
        }
        assert_eq!(number_of("{0.0.1.00000000}.{nothing}"), None);
        println!("{all:#?}");
    }
}
