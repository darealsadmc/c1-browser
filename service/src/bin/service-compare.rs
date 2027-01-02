//! For tests: what the service makes of something, to be compared with the JavaScript it takes the place of.
//! `service-compare unpack <most> <packing> <file>...` writes for each file the size and a check sum, or why not.
//! `service-compare answers <data> <profile>` reads questions as `{"name":"events","input":{...}}` from its standard
//! input and writes one line for each: how many milliseconds it took, and `{"result":...}` or `{"error":...}`.

use c1_core::recording::format::crc32;
use c1_core::recording::text::Text;
use service::json::Json;
use service::recording::ask::Command;
use service::recording::open::Opener;
use service::rights::Profile;
use service::unpack::unpack;
use std::io::BufRead;
use std::sync::Arc;
use std::time::Instant;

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
        ["answers", data, profile] => {
            let opener = Opener::at(data.into(), Arc::new(Profile::at(profile.into())));
            for line in std::io::stdin().lock().lines() {
                let question = Json::read(&line.map_err(|e| e.to_string())?)?;
                let name = question.get("name").and_then(Json::as_text).and_then(Command::named);
                let input = question.get("input").ok_or("no input")?;
                let begun = Instant::now();
                let answer = opener.answer(name.ok_or("no such command")?, input);
                let answer = match answer {
                    Ok(told) => format!("{{\"result\":{}}}", told.json()),
                    Err(why) => format!("{{\"error\":{}}}", Text::from(why).quoted()),
                };
                println!("{:.1} {answer}", begun.elapsed().as_secs_f64() * 1000.0);
            }
            Ok(())
        }
        _ => Err("This is no comparison".into()),
    }
}
