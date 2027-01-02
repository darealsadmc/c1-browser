//! The numbers of engine/record_format.h, which docs/RECORDING.md explains, and the sum over each record.

macro_rules! numbered {
    ($(#[$about:meta])* $name:ident($number:ty): $($one:ident = $n:literal),+ $(,)?) => {
        $(#[$about])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
        pub struct $name(pub $number);
        #[allow(non_upper_case_globals)]
        impl $name {
            $(pub const $one: $name = $name($n);)+
            /// Every number that has a name
            pub const ALL: &[($number, &str)] = &[$(($n, stringify!($one))),+];
            fn known(self) -> Option<&'static str> {
                match self.0 {
                    $($n => Some(stringify!($one)),)+
                    _ => None,
                }
            }
        }
    };
}
numbered! {
    /// What a record is about. Kinds that are not known here are passed on.
    Kind(u32):
    StreamBegin = 1, StreamEnd = 2, RealmBegin = 3, RealmEnd = 4, BlobPart = 5, RingEnd = 6,
    ClockRead = 10, RandomRead = 11, HostRead = 12, TaskBegin = 13, TaskEnd = 14, MessageSend = 15, MessageReceive = 16,
    TaskSchedule = 17, ScriptCompiled = 20, CookieWrite = 21, CookieRead = 22, ScriptSeen = 23, ApiCall = 24,
    FunctionSeen = 25, ApiAnswer = 26, RequestStart = 27, CookieOutcome = 28,
    PropertyLoad = 30, PropertyStore = 31, Call = 32, Branch = 33, Coverage = 34, FunctionCode = 35, Steps = 36,
    NetworkRequest = 40, NetworkResponse = 41, NetworkData = 42, NetworkEnd = 43, PartBegin = 44, Cause = 45, Run = 46,
    SocketData = 47, PeerData = 48, WasmCall = 49, Pause = 50,
    Answers = 60, AnswerText = 61, Tape = 62, Divergence = 63, Turns = 64, ProcessGone = 65, AgentDid = 66,
    PageClosed = 67, Looked = 68, Counts = 69, Calls = 70, Traced = 71, Program = 72, ContextNames = 73, WasmSteps = 74,
    Scripts = 75, ScriptMatch = 76, Build = 77, Sockets = 78, Console = 79,
}
numbered! {
    /// Which field of a record a value is
    Id(u8):
    Version = 1, Type = 2, ParentStream = 3, ParentRealm = 4, Url = 5, Origin = 6, Source = 7, Value = 8, Api = 9,
    Name = 10, Stack = 11, Script = 12, Task = 13, Edge = 14, Blob = 15, Offset = 16, Total = 17, Count = 18,
    Domain = 19, Path = 20, Expires = 21, Result = 22, Function = 23, Site = 24, Object = 25, Key = 26, ValueObject = 27,
    End = 28, Native = 29, Ran = 30, Frame = 31, Argument = 32, ValueKind = 33, Line = 34, Column = 35, World = 36,
    Reason = 37, Request = 38, Flags = 39, Method = 40, Headers = 41, Encoding = 42, Process = 43, Top = 44,
    Cause = 45, Channel = 46, Module = 47, Memory = 48, Locals = 49, Call = 50, Order = 51, Before = 52,
}
impl Kind {
    pub fn name(self) -> String {
        self.known().map_or_else(|| format!("kind {}", self.0), String::from)
    }
    pub fn is_of_network(self) -> bool {
        matches!(self, Kind::NetworkRequest | Kind::NetworkResponse | Kind::NetworkData | Kind::NetworkEnd)
    }
}
impl Id {
    /// As src/recording.js calls the field
    pub fn name(self) -> String {
        match self.known() {
            Some(name) => name[..1].to_lowercase() + &name[1..],
            None => format!("field{}", self.0),
        }
    }
}

pub const MAGIC: [u8; 8] = *b"C1REC\0\0\x01";

const TABLES: [[u32; 256]; 8] = {
    let mut all = [[0; 256]; 8];
    let mut i = 0;
    while i < 256 {
        let (mut c, mut bit) = (i as u32, 0);
        while bit < 8 {
            c = if c & 1 == 1 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            bit += 1;
        }
        all[0][i] = c;
        i += 1;
    }
    let mut n = 1;
    while n < 8 {
        let mut i = 0;
        while i < 256 {
            let c = all[n - 1][i];
            all[n][i] = all[0][(c & 255) as usize] ^ (c >> 8);
            i += 1;
        }
        n += 1;
    }
    all
};
/// Eight bytes at a time: a recording has hundreds of megabytes of them.
pub fn crc32(bytes: &[u8]) -> u32 {
    let mut sum = !0;
    let (eights, rest) = bytes.as_chunks::<8>();
    for eight in eights {
        let [a, b, c, d] = (sum ^ u32::from_le_bytes([eight[0], eight[1], eight[2], eight[3]])).to_le_bytes();
        let [e, f, g, h] = [eight[4], eight[5], eight[6], eight[7]];
        let all = [h, g, f, e, d, c, b, a];
        sum = all.iter().zip(&TABLES).fold(0, |sum, (byte, table)| sum ^ table[usize::from(*byte)]);
    }
    for byte in rest {
        sum = TABLES[0][((sum ^ u32::from(*byte)) & 255) as usize] ^ (sum >> 8);
    }
    !sum
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_numbers_are_those_of_the_engine() {
        let engine = include_str!("../../../engine/record_format.h");
        let table = |name: &str| -> Vec<(u32, String)> {
            let (_, rest) = engine.split_once(&format!("enum class {name} ")).unwrap();
            let inside = &rest[rest.find('{').unwrap() + 1..rest.find("};").unwrap()];
            let lines = inside.lines().map(|line| line.split("//").next().unwrap()).collect::<String>();
            let mut all: Vec<_> = lines
                .split(',')
                .filter_map(|one| one.trim().strip_prefix('k')?.split_once(" = "))
                .map(|(name, n)| (n.parse().unwrap(), name.to_string()))
                .collect();
            all.sort();
            all
        };
        let mine =
            |all: Vec<(u32, &str)>| -> Vec<_> { all.into_iter().map(|(n, name)| (n, name.to_string())).collect() };
        assert_eq!(table("Kind"), mine(Kind::ALL.to_vec()));
        assert_eq!(table("Id"), mine(Id::ALL.iter().map(|(n, name)| (u32::from(*n), *name)).collect()));
        let names = [Kind(9).name(), Id(200).name(), Id::ValueKind.name()];
        assert_eq!(names, ["kind 9", "field200", "valueKind"]);
    }
    #[test]
    fn a_sum_is_the_one_of_the_standard() {
        assert_eq!(crc32(b"123456789"), 0xcbf4_3926);
        assert_eq!(crc32(b""), 0);
        let bytes: Vec<u8> = (0..1000).map(|n| (n * 7 % 256) as u8).collect();
        let next = |sum: u32, byte: &u8| TABLES[0][((sum ^ u32::from(*byte)) & 255) as usize] ^ (sum >> 8);
        let slow = !bytes.iter().fold(!0, next);
        assert_eq!(crc32(&bytes), slow);
    }
}
