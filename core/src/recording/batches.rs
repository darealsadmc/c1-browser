//! Cuts a recording into pieces that depend only on what is in it. A session numbers events in the order it learns of
//! them, and what comes in one piece is told together. With pieces cut anywhere, event 5 of one answer would be another
//! event in the next, because a growing recording is read by whoever asks, whenever they ask.

/// How much time one piece covers, in milliseconds
pub const PIECE_MS: f64 = 250.0;
const SPAN: f64 = PIECE_MS * 1e6; // The recorder's clock counts nanoseconds.
const MOST: usize = 4 << 20;
const START: usize = 8; // The first bytes of a file say what it is.
const HEAD: usize = 32;

pub struct Batches {
    held: Vec<u8>,
    /// How far `held` has been looked through
    scanned: usize,
    /// The time of the first record in `held`
    begun: Option<f64>,
    is_broken: bool,
    /// The time of the last whole record, in nanoseconds
    pub newest: Option<f64>,
}
impl Default for Batches {
    fn default() -> Self {
        Batches { held: Vec::new(), scanned: START, begun: None, is_broken: false, newest: None }
    }
}
impl Batches {
    /// Gives each piece that is finished.
    pub fn add<E>(&mut self, bytes: &[u8], mut give: impl FnMut(&[u8]) -> Result<(), E>) -> Result<(), E> {
        self.held.extend_from_slice(bytes);
        let mut from = 0;
        while !self.is_broken {
            let Some(head) = self.held.get(from + self.scanned..from + self.scanned + HEAD) else { break };
            let size = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
            let time = head[24..32].iter().rev().fold(0, |all, byte| all << 8 | u64::from(*byte)) as f64;
            // A damaged length: from here on nobody knows where records begin. The reader says so.
            self.is_broken = size < HEAD - 8;
            if self.is_broken || size > self.held.len() - from - self.scanned - 8 {
                break;
            }
            let end = self.scanned + 8 + size;
            if self.begun.is_some_and(|begun| time > begun + SPAN || self.scanned >= MOST) {
                give(&self.held[from..from + self.scanned])?;
                from += self.scanned;
                self.scanned = end - self.scanned;
                self.begun = Some(time);
            } else {
                self.begun.get_or_insert(time);
                self.scanned = end;
            }
            self.newest = Some(time);
        }
        self.held.drain(..from);
        if self.is_broken {
            give(&self.held)?;
            self.cut(self.held.len());
        }
        Ok(())
    }
    fn cut(&mut self, at: usize) -> Vec<u8> {
        self.scanned = 0;
        self.begun = None;
        self.held.drain(..at).collect()
    }
    /// The whole records that wait for the end of their piece. Only right when nothing more follows soon.
    pub fn quiet(&mut self) -> Option<Vec<u8>> {
        self.begun.is_some().then(|| self.cut(self.scanned))
    }
    /// Everything, also half a record: the file is over.
    pub fn end(&mut self) -> Vec<u8> {
        let rest = self.cut(self.held.len());
        self.scanned = START;
        self.is_broken = false;
        rest
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(size: u32, ms: u64) -> Vec<u8> {
        let mut out = vec![0; 8 + size as usize];
        out[..4].copy_from_slice(&size.to_le_bytes());
        out[24..32].copy_from_slice(&(ms * 1_000_000).to_le_bytes());
        out
    }
    fn pieces(file: &[u8], step: usize) -> Vec<Vec<u8>> {
        let (mut batches, mut out) = (Batches::default(), Vec::new());
        for some in file.chunks(step) {
            batches.add(some, |piece| Ok::<_, ()>(out.push(piece.to_vec()))).unwrap();
        }
        out.push(batches.end());
        out
    }
    #[test]
    fn pieces_do_not_depend_on_how_the_file_came() {
        let mut file = vec![1; START];
        for ms in [5, 100, 255, 256, 300, 507, 9000, 9001] {
            file.extend(record(32 + (ms % 7) as u32, ms));
        }
        let whole = pieces(&file, file.len());
        assert_eq!(whole.concat(), file);
        assert_eq!(whole.len(), 4);
        for step in 1..60 {
            assert_eq!(pieces(&file, step), whole, "{step}");
        }
    }
    #[test]
    fn a_damaged_length_ends_the_cutting() {
        let file = [vec![1; START], record(32, 1), vec![0; 50]].concat();
        let mut batches = Batches::default();
        let mut out = Vec::new();
        batches.add(&file, |piece| Ok::<_, ()>(out.push(piece.to_vec()))).unwrap();
        batches.add(&[1, 2], |piece| Ok::<_, ()>(out.push(piece.to_vec()))).unwrap();
        assert_eq!(out.concat(), [file, vec![1, 2]].concat());
        assert_eq!(batches.end(), []);
    }
    #[test]
    fn what_waits_is_given_when_nothing_follows() {
        let file = [vec![1; START], record(32, 1), vec![40, 0]].concat();
        let mut batches = Batches::default();
        batches.add(&file, |_| Err(())).unwrap();
        assert_eq!(batches.quiet().unwrap(), file[..START + 40]);
        assert_eq!((batches.quiet(), batches.newest, batches.end()), (None, Some(1e6), vec![40, 0]));
    }
}
