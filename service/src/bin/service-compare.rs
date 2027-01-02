//! For tests: what the service makes of something, to be compared with the JavaScript it takes the place of.
//! `service-compare unpack <most> <packing> <file>...` writes for each file the size and a check sum, or why not.

use c1_core::recording::format::crc32;
use service::unpack::unpack;

fn main() -> Result<(), String> {
    let words: Vec<String> = std::env::args().skip(1).collect();
    match &words.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["unpack", most, packing, files @ ..] => {
            let most = most.parse().map_err(|_| "no number")?;
            for file in files {
                let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
                match unpack(packing, &bytes, most) {
                    Some(Ok(all)) => println!("{} {}", all.len(), crc32(&all)),
                    Some(Err(why)) => println!("{why:?}"),
                    None => println!("not known"),
                }
            }
            Ok(())
        }
        _ => Err("This is no comparison".into()),
    }
}
