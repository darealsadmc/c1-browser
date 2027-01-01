//! The scripts of a trial: what the script of the recording does with each input, and what its program does. The same
//! as in src/trial.js. Whoever asked runs them in the V8 test program and hands over the text that each gives.

use super::inputs::{is_changed, value_at, Changes, Path, To};
use super::page::{LOOK, MOST_LOOKED_AT};
use super::source::KEY;
use super::Plain;
use crate::formula::text::quoted;
use crate::value::text_of_number;
use crate::walk::came_in::PAGE;
use std::collections::HashMap;

/// What V8 says when a buffer finds no room. A script can catch it, so it is an error like others there.
pub const NO_ROOM: &str = "(message) => /buffer allocation failed|could not allocate memory/i.test(message)";
const MORE: u32 = 10; // Times what the recorded input needs
pub const MOST_ENTRIES: usize = 64; // Of one list or object that are changed

/// A value as a text that is the same exactly if the values are. What was taken from the platform before the script ran
/// is used, since the script can change it.
const SPELL: &str = r#"const $c1spell = (() => {
  const { isArray } = Array, { isView } = ArrayBuffer, { ownKeys, getPrototypeOf } = Reflect, { stringify } = JSON;
  const [Text, is, imul, tag] = [String, Object.is, Math.imul, Function.prototype.call.bind(Object.prototype.toString)];
  const [codeAt, slice] = ['charCodeAt', 'slice'].map((name) => Function.prototype.call.bind(''[name]));
  const MOST = 100000;
  let left = MOST;
  const show = (v, open) => {
    if (--left < 0) return '…';
    if (typeof v === 'string') return stringify(v);
    if (typeof v === 'number') return is(v, -0) ? '-0' : Text(v);
    if (typeof v === 'bigint') return Text(v) + 'n';
    if (v === null || typeof v !== 'object') return typeof v === 'function' || typeof v === 'symbol' ? 'a ' + typeof v : Text(v);
    if (open.includes(v)) return 'itself ' + open.indexOf(v);
    const inside = [...open, v];
    if (isArray(v) || isView(v)) {
      let out = isArray(v) ? '[' : tag(v) + '[';
      for (let n = 0; n < v.length && left > 0; n++) out += (n ? ',' : '') + (n in v ? show(v[n], inside) : '');
      return out + ']';
    }
    const name = tag(v);
    if (name !== '[object Object]') return name;
    return '{' + ownKeys(v).filter((k) => typeof k === 'string').sort().map((k) => stringify(k) + ':' + show(v[k], inside)).join() + '}';
  };
  return (v) => {
    left = MOST;
    const text = show(v, []);
    let h = 0x811c9dc5, g = 77;
    for (let n = 0; n < text.length; n++) { h = imul(h ^ codeAt(text, n), 0x01000193); g = imul(g + codeAt(text, n), 0x5bd1e995) ^ (g >>> 13); }
    return text.length > 200 ? slice(text, 0, 200) + '… ' + text.length + ' ' + (h >>> 0) + ' ' + (g >>> 0) : text;
  };
})();"#;
/// JavaScript that gives a text as one line of plain letters, which is all that the test program can print
const IN_ONE_LINE: &str =
    r#"JSON.stringify(@{text}).replace(/[^ -~]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))"#;
/// The script, once for each input. Each is over when the interpreter has given something.
const SCRIPT: &str = r#"@{spell}
@{look}
var @{key} = (() => {
  const text = @{source};
  const all = [@{all}];
  const { stringify } = JSON, { is } = Object;
  const evaluate = eval, OVER = {}, held = [];
  // What the variables of the page hold that are inputs. One that has something else there is no variable of the page.
  const known = new Map([@{known}]);
  // What the objects that came in held then: [[path, [[key, kind, text]]]].
  const contents = (n, v) => {
    for (const path of @{objects}) {
      if (+path[0] !== n) continue;
      let holder = v;
      for (let k = 1; k < path.length; k++) holder = holder?.[path[k]];
      if (holder === null || typeof holder !== 'object') continue;
      const own = [];
      for (const key in holder) {
        const x = holder[key];
        if (own.length >= @{most_entries}) break;
        if (typeof x !== 'object' && typeof x !== 'function' && typeof x !== 'symbol' || x === null)
          own[own.length] = [key, x === null ? 'null' : typeof x, is(x, -0) ? '-0' : '' + x];
      }
      held[held.length] = [path, own];
    }
  };
  let steps, most, calls, runs, isIn, isOver, turned, out, changes, isTaken, before;
  const put = (holder, key, value) => { holder[key] = value; if (!is(holder[key], value)) isTaken = false; };
  const me = {
    step() { if (isOver || ++steps > most) { isOver = true; throw OVER; } },
    enter() {
      if (isIn || ++calls !== @{nth}) return false;
      isIn = true;
      if (changes.length) me.in('@{page}', globalThis);
      return true;
    },
    in(n, v) {
      let mine = v;
      if (@{has_objects}) contents(n, v);
      for (const [path, value, length] of changes) {
        if (path[0] !== '' + n) continue;
        if (length === undefined && path.length === 1) { mine = value; continue; }
        let holder = v;
        const last = length === undefined ? path.length - 1 : path.length;
        for (let k = 1; k < last; k++) holder = holder?.[path[k]];
        if (holder === null || typeof holder !== 'object') { isTaken = false; continue; }
        const was = stringify(path);
        if (known.has(was) && !is(holder[path[last]], known.get(was))) isTaken = false;
        if (length === undefined) put(holder, path[last], value); else put(holder, 'length', length);
      }
      return mine;
    },
    begin() {
      if (!isIn) return 0;
      if (++runs === @{inner}) before = $c1page.look();
      return runs;
    },
    turn(run) { if (run === @{inner}) turned = true; return run; },
    gave(run, v) {
      if (@{is_left} || run !== @{inner} || out || isOver) return v;
      out = turned ? ['gave', $c1spell(v), steps, $c1page.since(before)] : ['beside'];
      isOver = true;
      throw OVER;
    },
  };
  me.all = () => {
    const said = [];
    most = 1e8;
    $c1page.begin();
    for (const one of all) {
      $c1page.clear();
      [steps, calls, runs, isIn, isOver, turned, out, changes, isTaken] = [0, 0, 0, false, false, false, null, one, true];
      let error = null;
      try {
        const v = evaluate(text);
        if (@{is_left} && turned && !isOver) out = ['gave', $c1spell(v), steps, $c1page.since(before)];
      } catch (e) { error = e; }
      if (!said.length) most = @{more} * (steps + 1000);
      if (!isTaken) out = ['kept'];
      let name = 'something';
      let isFull = false;
      try { name = String(error.name); isFull = (@{no_room})(String(error.message)); } catch {}
      said[said.length] = out ?? (isOver ? ['endless'] : isFull ? ['memory'] : error && turned ? ['threw', name] : ['beside']);
    }
    return stringify(@{says});
  };
  return me;
})();
@{asks}"#;
/// The script with all inputs in one recording. Each goes on to its end, and nothing is counted.
const ALL_IN_ONE: &str = r#"
var @{key} = (() => {
  const text = @{source};
  const all = [@{all}];
  const evaluate = eval;
  let calls, changes;
  const me = {
    enter() {
      if (++calls !== @{nth}) return false;
      @{from_page}
      return true;
    },
    in(n, v) {
      let mine = v;
      for (const [path, value, length] of changes) {
        if (path[0] !== '' + n) continue;
        if (length === undefined && path.length === 1) { mine = value; continue; }
        let holder = v;
        const last = length === undefined ? path.length - 1 : path.length;
        for (let k = 1; k < last; k++) holder = holder?.[path[k]];
        if (length === undefined) holder[path[last]] = value; else holder.length = length;
      }
      return mine;
    },
  };
  const ready = Promise.resolve();
  for (const one of all) ready.then(() => { calls = 0; changes = one; return evaluate(text); }).catch(() => {});
  return me;
})();"#;
/// The program, once for each input
const PROGRAM: &str = r#"@{spell}
@{look}
$c1page.begin();
const $c1all = [@{all}];
const $c1said = [];
for (const [$c1in, $c1change] of $c1all) {
  let $c1stopped = false;
  $c1page.clear();
  $c1said.push((() => {
    let $c1there;
    try {
      const said = (() => {
@{lines}
function $c1held(list, ...more) { const own = held(list, ...more); $c1page.raw.set(own, list); return own; }
$c1change({ @{objects} }, $c1in);
const $c1before = $c1page.look(@{page});
const $c1gave = $c1spell(@{gives}vm(@{given}));
$c1there = $c1page.since($c1before@{and_page});
return $c1gave;
      })();
      return $c1stopped ? ['stopped'] : ['gave', said, 0, $c1there];
    } catch (e) {
      if ($c1stopped) return ['stopped', String(e?.message)];
      if (/^went round more often/.test(e?.message)) return ['endless'];
      if ((@{no_room})(String(e?.message))) return ['memory'];
      return ['threw', String(e?.name), String(e?.message)];
    }
  })());
}
@{asks}"#;

// Puts texts in the place of `@{name}`.
fn filled(template: &str, texts: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len() + texts.iter().map(|(_, text)| text.len()).sum::<usize>());
    let mut rest = template;
    while let Some((before, from)) = rest.split_once("@{") {
        let (name, after) = from.split_once('}').unwrap_or((from, ""));
        out.push_str(before);
        out.push_str(texts.iter().find(|(other, _)| *other == name).map_or("", |(_, text)| text));
        rest = after;
    }
    out + rest
}
pub fn in_one_line(text: &str) -> String {
    filled(IN_ONE_LINE, &[("text", text)])
}
fn in_list(all: impl Iterator<Item = String>, between: &str) -> String {
    all.collect::<Vec<_>>().join(between)
}
/// A path as JSON
pub fn path_text(path: &[std::rc::Rc<[u16]>]) -> String {
    format!("[{}]", in_list(path.iter().map(|part| quoted(part)), ","))
}
fn looking() -> String {
    filled(LOOK, &[("most", &MOST_LOOKED_AT.to_string())])
}
fn is_in_page(path: &Path) -> bool {
    path.first().is_some_and(|first| first.iter().copied().eq(PAGE.encode_utf16()))
}
fn changes_text(all: &[Changes]) -> String {
    let of_one = |changes: &Changes| {
        let each = changes.iter().map(|one| match &one.to {
            To::Value(v) => format!("[{}, {}, undefined]", path_text(&one.path), v.literal()),
            To::Length(length) => format!("[{}, undefined, {}]", path_text(&one.path), text_of_number(*length)),
        });
        format!("[{}]", in_list(each, ","))
    };
    in_list(all.iter().map(of_one), ",\n")
}

/// Where the input goes in: which call of the function that takes it, and from there on which one of the interpreter
#[derive(Clone, Copy, Debug)]
pub struct Calls {
    pub nth: i64,
    pub inner: i64,
}
/// What one run of the script is asked beside its inputs
#[derive(Default)]
pub struct More<'a> {
    /// Objects that came in, of which the script says what they held
    pub objects: &'a [Path],
    /// Variables of the page that are inputs. One that has something else there is no variable of the page.
    pub page: &'a [(&'a Path, &'a Plain)],
    /// The script goes on to its end, and what it gives there counts.
    pub is_left: bool,
}
/// The script with room for another input, once for each of `all`
pub fn of_script(source: &[u16], all: &[Changes], calls: Calls, more: &More) -> String {
    let known = more.page.iter().map(|(path, value)| {
        let text: Vec<u16> = path_text(path).encode_utf16().collect();
        format!("[{}, {}]", quoted(&text), value.literal())
    });
    let objects = in_list(more.objects.iter().map(|path| path_text(path)), ",");
    let has_objects = !more.objects.is_empty();
    filled(
        SCRIPT,
        &[
            ("spell", SPELL),
            ("look", &looking()),
            ("key", KEY),
            ("source", &Plain::Text(source.into()).literal()),
            ("all", &changes_text(all)),
            ("known", &in_list(known, ", ")),
            ("objects", &format!("[{objects}]")),
            ("most_entries", &MOST_ENTRIES.to_string()),
            ("nth", &calls.nth.to_string()),
            ("page", PAGE),
            ("has_objects", &has_objects.to_string()),
            ("inner", &calls.inner.to_string()),
            ("is_left", &more.is_left.to_string()),
            ("more", &MORE.to_string()),
            ("no_room", NO_ROOM),
            ("says", if has_objects { "[said, held]" } else { "said" }),
            ("asks", &in_one_line(&format!("{KEY}.all()"))),
        ],
    )
}
/// The same for a trace of all inputs. `bare`: the script in which only the input is changed, so nothing of ours runs
/// inside of the VM. Each input has a task of its own, so that what the script gives in the end belongs to it.
pub fn of_all(bare: &[u16], nth: i64, all: &[Changes]) -> String {
    let is_from_page = all.iter().flatten().any(|one| is_in_page(&one.path));
    filled(
        ALL_IN_ONE,
        &[
            ("key", KEY),
            ("source", &Plain::Text(bare.into()).literal()),
            ("all", &changes_text(all)),
            ("nth", &nth.to_string()),
            ("from_page", &if is_from_page { format!("me.in('{PAGE}', globalThis);") } else { String::new() }),
        ],
    )
}

/// A plain value that came in, and where the program has it
pub use super::entry::Input;
/// What the program is run with
pub struct Runs<'a> {
    /// The lines of the script, with the code of the program among them
    pub lines: &'a [String],
    /// The parameters of the program, and what each one is as JavaScript
    pub params: &'a [(&'a str, &'a str)],
    /// What the script calls each object
    pub names: &'a HashMap<u32, String>,
    pub inputs: &'a [Input],
    /// Lists and objects that came in as a whole: where each came in, and its number
    pub whole: &'a [(&'a Path, u32)],
    /// What the script calls the page, if the program has it
    pub page: Option<&'a str>,
    /// What the program gives is only what the script reads afterwards.
    pub gives_nothing: bool,
}
/// The program, once for each of `all`
pub fn of_program(runs: &Runs, all: &[Changes]) -> String {
    let Runs { names, inputs, .. } = runs;
    let is_whole = |id: &u32| runs.whole.iter().any(|(_, other)| other == id);
    let input_of: HashMap<&str, usize> =
        inputs.iter().enumerate().flat_map(|(n, one)| one.params.iter().map(move |name| (name.as_str(), n))).collect();
    let given = runs.params.iter().map(|(name, arg)| match input_of.get(name) {
        Some(n) => format!("$c1in[{n}]"),
        None => (*arg).to_owned(),
    });
    let in_quotes = |text: &str| quoted(&text.encode_utf16().collect::<Vec<_>>());
    let cells: Vec<(u32, &str, &str, usize)> = inputs
        .iter()
        .enumerate()
        .flat_map(|(n, one)| one.cells.iter().map(move |(id, key)| (*id, key.as_str(), n)))
        .filter_map(|(id, key, n)| names.get(&id).map(|name| (id, name.as_str(), key, n)))
        .collect();
    let mut ordered: Vec<&String> = names.values().collect();
    ordered.sort_by_key(|name| name[1..].parse::<usize>().unwrap_or(usize::MAX)); // `o1`, `o2` and so on
    let objects = in_list(ordered.into_iter().cloned(), ", ");
    // Also those entries that nobody read when it was recorded.
    let entered: Vec<String> = cells
        .iter()
        .filter(|(id, ..)| is_whole(id))
        .map(|(_, name, key, n)| {
            // Nothing was found behind the end of a list, and to write that down would make it longer.
            let value = &inputs[*n].value;
            let is_index = !key.is_empty() && key.bytes().all(|c| c.is_ascii_digit());
            let is_behind = matches!(value, Plain::Undefined) && is_index;
            let if_there = if is_behind { format!("if (!({name}.length <= {key})) ") } else { String::new() };
            format!("{if_there}{name}[{}] = {};", in_quotes(key), value.literal())
        })
        .collect();
    let object_at = |path: &[std::rc::Rc<[u16]>]| {
        runs.whole.iter().rev().find(|(other, _)| other[..] == *path).and_then(|(_, id)| names.get(id))
    };
    let of_one = |changes: &Changes| {
        let values = in_list(inputs.iter().map(|one| value_at(&one.path, &one.value, changes).literal()), ",");
        let does = changes.iter().filter_map(|change| match &change.to {
            To::Length(length) => {
                object_at(&change.path).map(|name| format!("{name}.length = {};", text_of_number(*length)))
            }
            To::Value(v) => {
                let (key, holder) = change.path.split_last()?;
                object_at(holder).map(|name| format!("{name}[{}] = {};", quoted(key), v.literal()))
            }
        });
        // Other lists that hold the same value
        let is_other = |(id, _, _, n): &&(u32, &str, &str, usize)| {
            !is_whole(id) && is_changed(&inputs[*n].path, &inputs[*n].value, changes)
        };
        let rest = cells.iter().filter(is_other);
        let rest = rest.map(|(_, name, key, n)| format!("{name}[{}] = $c1in[{n}];", in_quotes(key)));
        let all = in_list(entered.iter().cloned().chain(does).chain(rest), " ");
        format!("[[{values}], ({{ {objects} }}, $c1in) => {{ {all} }}]")
    };
    // The page of the program is one of its objects. To look at it must not stop the program.
    let seen = runs.lines.iter().map(|line| {
        let name = line.strip_prefix("const ").and_then(|rest| rest.split_once(" = held("));
        match name {
            Some((name, rest)) if is_name_of_object(name) => format!("const {name} = $c1held({rest}"),
            _ => line.clone(),
        }
    });
    let stop = "function stopped(why) {";
    let lines = in_list(seen, "\n").replacen(stop, &format!("{stop} $c1stopped = true;"), 1);
    filled(
        PROGRAM,
        &[
            ("spell", SPELL),
            ("look", &looking()),
            ("all", &in_list(all.iter().map(of_one), ",\n")),
            ("lines", &lines),
            ("objects", &objects),
            ("page", runs.page.unwrap_or("")),
            ("gives", if runs.gives_nothing { "void " } else { "" }),
            ("given", &in_list(given, ", ")),
            ("and_page", &runs.page.map_or(String::new(), |page| format!(", {page}"))),
            ("no_room", NO_ROOM),
            ("asks", &in_one_line("JSON.stringify($c1said)")),
        ],
    )
}
fn is_name_of_object(name: &str) -> bool {
    name.strip_prefix('o').is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
}
