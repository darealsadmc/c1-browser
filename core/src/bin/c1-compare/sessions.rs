//! c1-compare sessions FILE: makes events and pages out of recordings, for test/core-session.test.js. Every line has
//! `files`, the parts of one recording, `piece`, how many bytes are read at a time, `hidden`, the sites to leave out,
//! `private`, whether private windows are left out, and `room` in bytes. It gets one line
//! with everything a session says, in the shapes of src/session.js, or `error`. With `timed` it gets only how many
//! events there are and how many ms it took to make them.

use super::records::value;
use super::{Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::ir::json::{read_to, Json};
use c1_core::recording::batches::Batches;
use c1_core::recording::counts::Mark;
use c1_core::recording::inflate::unpack;
use c1_core::recording::items::{By, Raw, Take};
use c1_core::recording::reader::Value;
use c1_core::recording::session::{Doing, Item, Room, Send, Session};
use c1_core::recording::text::Text;
use c1_core::recording::who::{Step, Who};
use std::time::Instant;

/// A JSON object in the making. What is nothing is left out.
#[derive(Default)]
struct Fields(Vec<String>);
impl Fields {
    fn add(&mut self, name: &str, json: impl Into<Option<String>>) -> &mut Self {
        self.0.extend(json.into().map(|json| format!("\"{name}\":{json}")));
        self
    }
    fn text(&mut self, name: &str, text: Option<&Text>) -> &mut Self {
        self.add(name, text.map(Text::quoted))
    }
    fn word(&mut self, name: &str, word: &str) -> &mut Self {
        self.add(name, quoted(word))
    }
    /// Only said when it is so
    fn sure(&mut self, name: &str, is: bool) -> &mut Self {
        self.add(name, is.then(|| "true".to_string()))
    }
    fn end(&self) -> String {
        format!("{{{}}}", self.0.join(","))
    }
}
fn quoted(word: &str) -> String {
    Text::from(word).quoted()
}
fn list(all: impl IntoIterator<Item = String>) -> String {
    format!("[{}]", all.into_iter().collect::<Vec<_>>().join(","))
}
fn number(n: f64) -> String {
    value(&Value::Double(n))
}
fn mark(mark: &Mark) -> String {
    format!("[{},{},{}]", mark.0, mark.1, number(mark.2))
}
fn who(who: &Who) -> String {
    let mut all = Fields::default();
    if who.is_address {
        return all.text("url", Some(&who.url).filter(|url| !url.is_empty())).end();
    }
    all.text("url", Some(&who.url));
    all.add("script", who.script.map(|n| n.to_string())).sure("inline", who.is_inline).sure("isHidden", who.is_hidden);
    all.add("line", who.line.to_string()).add("column", who.column.to_string()).text("fn", Some(&who.function));
    all.add("range", who.range.map(|(from, to)| format!("[{from},{to}]"))).end()
}
fn step(step: &Step) -> String {
    let mut all = Fields::default();
    all.text("what", step.what.as_ref()).text("gap", step.gap.as_ref());
    all.add("who", step.who.as_ref().map(|one| who(one))).end()
}
fn pairs(all: &[(Text, Text)]) -> String {
    list(all.iter().map(|(name, value)| format!("[{},{}]", name.quoted(), value.quoted())))
}

fn take(out: &mut Fields, take: &Take) {
    out.word("group", take.group).text("name", Some(&take.name)).word("how", take.how).sure("isRest", take.is_rest);
    out.add("count", take.count.map(number)).text("value", take.value.as_ref());
    out.add("args", take.args.as_ref().map(|args| list(args.iter().map(Text::quoted))));
}
fn send(out: &mut Fields, send: &Send) {
    out.text("method", send.method.as_ref()).text("type", send.kind.as_ref()).text("error", send.error.as_ref());
    out.add("sent", number(send.sent)).add("received", number(send.received));
    out.add("status", send.status.map(|n| n.to_string()));
    out.add("waited", send.waited.map(number)).add("took", send.took.map(number));
    out.sure("cached", send.is_cached).sure("done", send.is_done).sure("unfinished", send.is_unfinished);
    out.sure("cut", send.is_cut).sure("sentCut", send.is_sent_cut).add("missing", send.missing.map(|n| n.to_string()));
    out.text("redirected", send.redirected.as_ref()).add("asked", send.asked.as_ref().map(mark));
    out.add("headers", send.headers.as_deref().map(pairs)).add("sentHeaders", send.sent_headers.as_deref().map(pairs));
    let closed = |one: &_| {
        let c1_core::recording::session::Closed { code, reason } = one;
        Fields::default().add("code", code.to_string()).text("reason", Some(reason)).end()
    };
    out.add("closed", send.closed.as_ref().map(closed)).add("messages", send.messages.map(|n| n.to_string()));
    if let Some(talk) = &send.talk {
        let some = |n: usize| (n > 0).then(|| n.to_string());
        let all = |list_of: &[Text]| (!list_of.is_empty()).then(|| list(list_of.iter().map(Text::quoted)));
        out.add("cutMessages", some(talk.cut)).add("leftMessages", some(talk.left));
        out.add("ownAddresses", all(&talk.own_addresses)).add("otherAddresses", all(&talk.other_addresses));
    }
}
fn item(item: &Item) -> String {
    let mut out = Fields::default();
    out.add("id", item.id.to_string()).add("at", number(item.at)).word("kind", item.doing.kind());
    out.text("page", item.page.as_ref()).add("pid", item.pid.map(|n| n.to_string())).text("url", item.url.as_ref());
    out.text("worker", item.worker.as_ref()).text("world", item.world.as_ref());
    out.add("mark", item.mark.as_ref().map(mark));
    let task = item.task.map(|((process, stream), cause)| {
        quoted(&format!("{process}:{stream}:{}", cause.map_or(String::new(), |cause| cause.to_string())))
    });
    out.add("task", task).sure("own", item.is_own).add("who", item.who.as_ref().map(|one| who(one)));
    let again = |again: &c1_core::recording::session::Again| {
        Fields::default().add("n", number(again.n)).add("until", number(again.until)).end()
    };
    out.add("again", item.again.as_ref().map(again)).sure("deeper", item.has_more_callers);
    let is_raw = matches!(item.doing, Doing::Run { .. } | Doing::Veiled(_));
    let stack = if is_raw { &item.stack.raw } else { &item.stack.named };
    out.text("unread", item.unread.as_ref())
        .add("stack", list(stack.iter().map(|one| who(one))))
        .add("why", list(item.why.steps().iter().map(step)));
    match &item.doing {
        Doing::Veiled(_) => _ = out.word("name", "").sure("veiled", true),
        Doing::Take(one) => take(&mut out, one),
        Doing::Run { count, ms } => _ = out.add("count", number(*count)).add("ms", number(*ms)),
        Doing::Store { store, from } => {
            let by = match store.by {
                By::Script => "script",
                By::Server => "server",
                By::Unknown => "unknown",
            };
            out.word("by", by).text("api", store.api.as_ref()).text("name", Some(&store.name));
            out.text("from", from.as_ref()).add("size", store.size.to_string()).text("domain", Some(&store.domain));
            out.add("rules", pairs(&store.rules)).add("removes", store.removes.to_string());
            out.add("count", store.count.to_string()).add("stored", store.is_stored.to_string());
            out.sure("refused", store.refused.is_some());
            out.text("because", store.refused.as_ref());
            out.add("httpOnly", (store.by != By::Script).then(|| store.http_only.to_string()));
        }
        Doing::Message { name, value, from } => {
            out.text("name", Some(name)).text("value", Some(value));
            out.word("how", if from.is_some() { "received" } else { "sent" });
            let from = from.as_ref().map(|from| {
                let mut all = Fields::default();
                all.add("who", from.who.as_ref().map(|one| who(one))).text("url", from.url.as_ref());
                all.add("mark", mark(&from.mark)).end()
            });
            out.add("from", from);
        }
        Doing::Wasm(call) => {
            out.word("how", if call.is_into { "called into" } else { "called out of" }).text("name", Some(&call.name));
            out.word("module", &call.module).add("function", call.function.to_string());
            out.add("total", call.total.to_string()).add("count", call.count.to_string()).sure("threw", call.threw);
            out.add("args", call.args.as_ref().map(|args| list(args.iter().map(Text::quoted))));
            out.text("value", call.value.as_ref()).sure("cut", call.is_cut);
            let memory = call.memory.as_ref().map(|memory| {
                let mut all = Fields::default();
                all.sure("guess", true).add("argument", memory.argument.to_string());
                all.add("size", memory.size.to_string());
                let hex = memory.bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
                all.text("text", memory.text.as_ref()).add("hex", memory.text.is_none().then(|| quoted(&hex))).end()
            });
            out.add("memory", memory);
        }
        Doing::Send(one) => send(&mut out, one),
        Doing::Pause { pause, is_over } => {
            out.text("name", Some(&pause.name)).add("vars", String::from_utf8_lossy(pause.vars.bytes()).into_owned());
            out.add("before", pause.before.as_ref().map(|text| String::from_utf8_lossy(text.bytes()).into_owned()));
            let place = pause.tape.as_ref().map(|(tape, api, call)| {
                let mut all = Fields::default();
                all.add("tape", tape.map(|n| n.to_string())).text("api", Some(api)).add("call", call.to_string()).end()
            });
            out.add("place", place).sure("over", *is_over);
        }
        Doing::Crash(crash) => {
            out.word("name", crash.ending.name).word("code", &crash.ending.code);
            out.add("because", crash.ending.because.map(quoted)).sure("part", crash.is_part);
            out.sure("over", crash.is_over).add("last", crash.last.map(|id| id.to_string()));
            out.add("maybeLater", (crash.maybe_later > 0).then(|| crash.maybe_later.to_string()));
        }
        Doing::Agent(deed) => {
            out.text("name", Some(&deed.name)).text("value", deed.value.as_ref()).sure("step", deed.is_step);
            let look = deed.look.as_ref().map(|look| {
                let mut all = Fields::default();
                all.word("recording", &look.recording);
                look.numbers.iter().for_each(|(name, n)| _ = all.add(name, number(*n)));
                all.end()
            });
            out.add("look", look);
        }
    }
    out.end()
}
fn raw(raw: &Raw) -> String {
    let kind = |kind: &Option<Text>| kind.as_ref().map_or("null".into(), Text::quoted);
    let mut out = Fields::default();
    out.add("value", raw.value.as_ref().map(value)).text("kind", raw.kind.as_ref());
    out.add("args", list(raw.args.iter().map(value))).add("kinds", list(raw.kinds.iter().map(kind))).end()
}

fn all_of(session: &Session, changed: &[String]) -> String {
    let mut out = Fields::default();
    out.add("items", list(session.items().map(|one| item(&one)))).add("changed", list(changed.iter().cloned()));
    out.add(
        "pages",
        list(session.pages().map(|page| {
            let mut all = Fields::default();
            all.text("id", Some(&page.id)).text("url", Some(&page.url)).add("process", page.process.to_string());
            all.add("since", number(page.since)).sure("private", page.is_private);
            all.add("closed", page.closed.map(number)).end()
        })),
    );
    out.add(
        "visits",
        list(session.visits().iter().map(|one| {
            let mut all = Fields::default();
            all.text("page", Some(&one.page)).text("url", Some(&one.url)).add("process", one.process.to_string());
            all.add("since", number(one.since)).sure("private", one.is_private).end()
        })),
    );
    out.add(
        "scripts",
        list(session.scripts().iter().map(|one| {
            let mut all = Fields::default();
            all.add("id", one.id.to_string()).text("url", Some(&one.url)).word("kind", one.kind);
            all.add("source", one.source.as_ref().map(value)).add("line", one.line.map(|n| n.to_string()));
            all.add("column", one.column.map(|n| n.to_string())).sure("inline", one.is_inline);
            all.text("page", one.page.as_ref()).add("at", number(one.at));
            all.add("maker", one.maker.as_ref().map(|one| who(one))).sure("failed", one.has_failed);
            all.text("world", one.world.as_ref()).sure("veiled", one.is_veiled).end()
        })),
    );
    out.add(
        "totals",
        list(session.totals().iter().map(|one| {
            let mut all = Fields::default();
            all.word("kind", "count").text("name", Some(&one.name)).word("group", one.group).add("n", number(one.n));
            all.add("at", number(one.at)).add("since", one.since.map(number)).text("page", one.page.as_ref());
            all.text("url", one.url.as_ref()).add("pid", one.pid.to_string()).text("worker", one.worker.as_ref());
            all.text("world", one.world.as_ref()).end()
        })),
    );
    let ids = |all: &[usize]| list(all.iter().map(usize::to_string));
    out.add("finished", ids(session.finished())).add("late", ids(session.late()));
    out.add("problems", list(session.problems().iter().map(|one| quoted(one))));
    out.add("least", list(session.least().map(|(process, why)| format!("[{process},{}]", quoted(why)))));
    let names = |all: Vec<&Text>| list(all.into_iter().map(Text::quoted));
    out.add("untold", list(session.untold().map(|(process, all)| format!("[{process},{}]", names(all)))));
    let (requests, alone) = session.unasked();
    out.add("unknownPlaces", session.unknown_places().to_string()).add("unasked", format!("[{requests},{alone}]"));
    let left = session.left_private();
    out.add("leftPrivate", format!("[{},{},{}]", left.pages, left.requests, left.cookies));
    let before = session.just_before();
    out.add("justBefore", format!("[{},{}]", before.events, before.scripts));
    let dropped = session.dropped();
    out.add("dropped", format!("[{},{}]", dropped.bodies, dropped.values)).add("now", number(session.now()));
    let ids = 1..=session.count();
    let raws = ids.clone().filter_map(|id| Some(format!("[{id},{}]", raw(session.raw(id)?))));
    out.add("raws", list(raws)).add("bodies", list(ids.filter_map(|id| Some(format!("[{id},{}]", session.body(id)?)))));
    out.end()
}

fn read(line: &Json) -> Told<Result<String, String>> {
    let get = |name: &str| line.get(name).ok_or(format!("no {name}"));
    let count = |json: &Json| json.count().unwrap_or(u64::MAX as _) as usize;
    let room = match line.get("room") {
        Some(room) => Room { bodies: count(room), values: count(room) },
        None => Room { bodies: 500 << 20, values: 300 << 20 },
    };
    let hidden: Vec<String> =
        get("hidden")?.list().ok_or("no list")?.iter().filter_map(Json::text).map(String::from).collect();
    let mut session = Session::new(&hidden, matches!(line.get("private"), Some(Json::Bool(true))), room, unpack);
    let (mut batches, mut changed) = (Batches::default(), Vec::new());
    let begun = Instant::now();
    for (n, file) in get("files")?.list().ok_or("no list")?.iter().enumerate() {
        let bytes = std::fs::read(file.text().ok_or("no name of a file")?).map_err(|e| e.to_string())?;
        if n > 0 {
            session.next_part();
        }
        let mut feed = |batch: &[u8]| {
            let ids = session.feed(batch, false, 0.0)?;
            changed.extend((!ids.is_empty()).then(|| list(ids.iter().map(usize::to_string))));
            Ok::<_, String>(())
        };
        for piece in bytes.chunks(count(get("piece")?).max(1)) {
            if let Err(why) = batches.add(piece, &mut feed) {
                return Ok(Err(why));
            }
        }
        if let Err(why) = feed(&batches.end()) {
            return Ok(Err(why));
        }
    }
    match session.end(0.0) {
        Ok(ids) => changed.push(list(ids.iter().map(usize::to_string))),
        Err(why) => return Ok(Err(why)),
    }
    if line.get("timed").is_some() {
        let ms = begun.elapsed().as_secs_f64() * 1e3;
        return Ok(Ok(Fields::default().add("count", session.count().to_string()).add("ms", number(ms)).end()));
    }
    Ok(Ok(all_of(&session, &changed)))
}
pub fn told(_: &mut Formulas, line: &str) -> Told<()> {
    match read(&read_to(line, DEEPEST)?)? {
        Ok(all) => println!("{all}"),
        Err(why) => println!("{}", Fields::default().word("error", &why).end()),
    }
    Ok(())
}
