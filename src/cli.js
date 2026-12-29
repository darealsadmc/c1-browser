#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { OPTIONS, VERBS } from './cli-options.js';
import { Store } from './store.js';
import fs from 'node:fs';
import { capture, captureQuiet } from './capture.js';
import { launchQuiet } from './browser.js';
import { importRecording } from './import.js';
import { diff, pick } from './diff.js';
import { harness } from './verbs.js';
import { startRepl } from './repl.js';
import { connect, connected, disconnect } from './connect.js';
import { serveMcp } from './mcp.js';
import { serveChat } from './chat.js';
import { namesByRight } from './tool-list.js';
import { json, printable, RULE } from './untrusted.js';
import { live } from './live.js';
import { openSaved } from './screen.js';
import { partsIn } from './opened.js';
import { go } from './go.js';
import { tell } from './replay.js';
import { findRecording, opener } from './opened.js';
import { textOf } from './unwrap.js';
import { jsonLines, VIEWS } from './slice.js';
import { sliceOf } from './slice-verbs.js';
import { isBundle } from './bundle.js';
import { shareRecording, tellShared } from './share.js';
import { keepTrace } from './vm-recording.js';

const HELP = `c1 - web reverse-engineering harness

  capture <url> [--n 3] [--label name] [--manual] [--headless] [--shields] [--arg=--flag ...]
  capture <url> --functions   also count how often each function runs, for "code"
  capture <url> --quiet    the same without a debugging interface, so a page has nothing to notice
  browse [url]             everyday browsing with its own profile; everything is recorded, the oldest goes first
  recordings               what everyday browsing has recorded
  import <recording>       turn one of them, or a bundle, into a saved session
  bundle <recording>       one file that can be replayed on another computer, with cookies and all
  share <recording> <file> [--hide <text> ...] [--keep <script> ...]
                           a copy to give away: which code ran and what it called, without what anybody typed, got or stored
  live [url] [--no-open]   browse, and watch what every site runs, takes, sends and stores (saved)
  open <id>                a saved session on the same screen
  watch <url> [--seconds 15]   the same without a screen; prints an overview
  blame <url> [--runs 2] [--seconds 5] [--headless]
                           is it the site or is it us? The page in plain Brave and in C1, and what differs
  overview <id>            what a watched session did, page by page
  events <id> [run|take|send|store|message] [text]
  why <event>              the chain of causes behind one event
  value <event> [argument] the exact value a script got or gave
  source <event> [caller]  the code that did it
  scripts <id> [kind]      all code of a watched session, also code made while running
  request <recording> <event>           one request with its headers
  body <recording> <event> [answer|sent]   what it got or sent
                           overview, events, why, value, source, scripts and sensors take a recording too: c1 why live 12
  page <id> [page]         the text of a page as a person sees it, and apart from it what is hidden
  ls                       list captures and watched sessions
  sensors <id>             which mouse, touch, key and motion data the pages sample
  identity <recording> [--page 1]
                           what pages and servers were told about the computer, and which of it cannot all be true
  browser                  the C1 browser that is open now: is it recording, which pages, what failed
  news [recording] [--since <event>]    what is new, by default in the open browser
  follow <recording> [event] [--page 1] [--against <recording>]
                           where the things a page read went, what a request holds and what packed it, and what is new since the last visit
  find <recording> <text> [--kind code|readings|requests|messages|cookies|wasm_calls] [--exact]
                           every place that touched a value or a name
  ask <recording> first <text>          what first had this value, and why
  ask <recording> readers <api>         which functions used an API, and which code only names it
  ask <recording> between <from> <to>   what happened between two events, or two times such as 1200ms
  slice <recording> <view> [--from ms --to ms] [--from-b ms --to-b ms] [--against <recording>] [--page 1]
                           exact rows as JSON Lines, or with a second stretch or recording what differs; the same
                           question always gives the same bytes. Views: ${Object.keys(VIEWS).join(', ')}
  show <id>                requests, scripts and gaps of one instance
  cat <hash>               write a stored body to stdout
  search <text>            find text in URLs, headers, bodies, scripts, frames and events
  diff <A> [B] [--all]     A and B are labels or comma-separated ids
  vm <session>:<script>|<trace> [summary|opcodes|listing|code|tests|values|state|value|origin|uses|sent] [--against <trace>|last|here|N] [--step N] [--slot registers[3]] [--as '#17=stack'] [--run 1] [--opcode 7] [--dispatcher 1] [--fetch 91.14] [--layer 2]
                           the VM in a trace of V8's steps: its opcodes, its program as code, and how far each formula
                           was tested on a second trace. A script of a session is replayed offline, a .js file is run
                           in the V8 test program
  compare_code <old> <new> [--show changes|all|code] [--out FILE] [--after N] [--limit N]
                           two versions of a script: which functions changed, and the new one with the old names
  vm <session>:<script>|<script.js> --keep FILE
                           the recording of that run with every step, for the VM view of the C1 page
  deobfuscate <session>:<script>|<script.js> [--out FILE [--map FILE]] [--places] [--place LINE:COLUMN] [--after N] [--limit N]
                           the script made readable: texts decoded, constants and conditions worked out, shuffled blocks
                           in order again. It runs once, offline, to learn which functions decode
  wasm <session>:<script>|<module.wasm> [summary|functions|code|graph|calls|compare|check|run] [function] [--out FILE] [--against <module>] [--after N] [--limit N]
                           a WebAssembly module: known hashes, functions as JavaScript that runs, who calls whom, what
                           changed in another build. run calls one function alone, as an experiment: --arg 5000 --arg 3
                           [--memory 5000=text:abc] [--first 'malloc(16)'] [--answer env.now=5] [--start] [--steps N] [--pages N] [--seconds N]
  ghidra <recording>       the programs in a recording: WebAssembly, and answers that are PE, ELF, Mach-O, DEX or Java
  ghidra <session>:<script>|<module.wasm>|<recording> [request]
                           a folder for Ghidra with one of them, and with what C1 knows about a WebAssembly module
  compare <A> <B>          two recordings side by side: what one reads, asks for, stores and runs that the other does not
  code <id> [script] [function] [--show ran|never|all]
                           which functions ran and which never did, for a session made with --functions
  test <id> <api> <value> <changes|same|contains|lacks> [where] [--text T] [--note 3] [--replays N]
                           change one answer in a replay and see whether what you expect comes true
  calls <id> [api]         what a recorded page asked the browser, call by call
  go <recording> --at P:S:N  replay up to that call in a window; the C1 page starts this for "Replay to here"
  what-if <id> <api> <value> [call] [--replays N]
                           change one answer in a replay and list everything that comes out differently;
                           2 replays, or up to 8 when a changed value was encrypted, stored or drawn
  trace <id> <script> [calls|calls+natives|program|wasm] [--from N --to N] [--fetch S.O] [--all]
                           rerun offline and count exactly which functions of a script, and of what it made with
                           eval and the like, called which; --all watches every script
  taint <id> <script> [to] [--from N --to N] [--all]
                           which readings are in each part of what a script handed to the browser
  try <id:script> [file]   replay with other code in the place of one script, by default the deobfuscated one, and compare
                           what the page sends with the recording
  payload <recording> [event] [field] [--script N]
                           each field of a request, also inside base64: its readings, who read them and who put it there
  rebuild <recording> [event] [field] [--script N]
                           calculates a request again from its recorded readings and compares every byte: calculated,
                           constant, taken over from the trace or unclear, field by field. A check of this recording:
                           it takes no other values, sends nothing and gives the comparison, not a body
  extract <recording> [event] [field] [--show code|file|steps] [--step N] [--message N] [--script N] [--out F]
                           the code that made a request or one field of it, as a small script that ran and gave the same
  prove <A> <B> [--kinds 'x=u32, r[3]=u8'] [--solver] [--seconds 10]
                           whether two formulas give the same: proven, refuted with an input, tested on so many, or open
  simplify <formula> [--kinds K] [--solver] [--seconds 10]
                           a shorter formula for mixed bit arithmetic, made only of steps that were proven
  replay <id> [--n 2]      rerun offline: the same network answers and, in our browser, the same answers from every API

  note <target> <text> [--ref request:12 ...]   add a finding to a target's notebook
  notebook [target]        read a notebook, or list them all, and whether each entry is a suggestion, tested or confirmed
  confirm <note> [--not]   you looked at it and agree, or not

  repl                     interactive console: capture(url, 20), diff(a, b), replay(id)
  mcp                      serve the same verbs to a model over stdio
      --structure          only structure, counts and digests; every text, body and value is held back
      --any-site           do not ask before it opens a new site after it has read text of a page
  chat [--act]             talk to your own Claude Code about C1, one JSON line for each question and each part of an answer;
                           for a panel beside the page. It only reads, unless --act lets it use the browser and write notes
  connect                  give Claude Code and the Claude desktop app this server; disconnect takes it away again

  <recording> is "live" for the C1 browser that is open now, the number of a saved session, a name from "recordings", or a
  path to a .c1rec file or a folder of them. C1_PROFILE names the profile of the open browser, if it is not data\\profile.

  --plain                  short sentences for a person; by default everything a page wrote is marked, so a model can tell it apart
  --data <dir>             store location (default: data beside this tool)`;
const {
  values: o,
  positionals: [verb, ...rest],
} = parseArgs({ allowPositionals: true, options: OPTIONS });
if (!Object.hasOwn(VERBS, verb ?? '') || rest.length < VERBS[verb]) { console.log(HELP); process.exit(verb ? 1 : 0); }

const store = new Store(o.data ?? path.join(import.meta.dirname, '../data'));
const opts = { functions: o.functions, manual: o.manual, headless: o.headless, shields: o.shields, args: o.arg, timeout: Number(o.timeout ?? 30000) };
const clip = s => (s = printable(s)).length > 110 ? `${s.slice(0, 107)}...` : s;
const count = (t, id) => store.all(`SELECT count(*) n FROM ${t} WHERE instance=?`, id)[0].n;
const line = i => `#${i.id} [${i.label}] ${printable(i.url)}  ${JSON.parse(i.config ?? '{}').live ? `watched events=${count('events', i.id)}` : `requests=${count('requests', i.id)} scripts=${count('scripts', i.id)}`} gaps=${count('gaps', i.id)}${i.ended ? '' : ' INCOMPLETE'}`;
// Models read what commands print, so everything taken from a recording passes the same gate as the answers of verbs.
const { call, clear, close } = harness(store, { typed: false });
const print = (text) => console.log(clear(text, rest));
const show = address => spawn('cmd', ['/c', 'start', '', address], { stdio: 'ignore', windowsHide: true }).unref();
async function repeat(run) {
  const n = Number(o.n);
  if (!Number.isInteger(n) || n < 1) throw new Error('--n must be a positive whole number');
  for (let i = 0; i < n; i++) {
    const made = store.instance(await run()), { replay } = JSON.parse(made.config ?? '{}');
    console.log(line(made));
    if (replay) for (const text of tell(replay)) console.log(`  ${printable(text)}`);
  }
}
try {
  const folder = path.join(store.dir, 'recordings'), parts = () => partsIn(folder);
  if (verb === 'browse') { const b = launchQuiet(rest[0] && new URL(rest[0]).href, { folder, profile: path.join(store.dir, 'profile'), args: o.arg }); console.log(`Recording to ${folder}\nClose the browser to stop.`); await b.closed; }
  if (verb === 'recordings') for (const [name, files] of parts()) console.log(`${name}  ${Math.ceil(files.reduce((n, f) => n + fs.statSync(f).size, 0) / 1048576)} MB in ${files.length} part${files.length > 1 ? 's' : ''}`);
  if (verb === 'bundle' || (verb === 'import' && isBundle(rest[0]))) await say(verb, { recording: rest[0], label: verb === 'import' ? o.label : undefined });
  else if (verb === 'import') { const files = parts().get(rest[0]) ?? (fs.existsSync(rest[0]) ? [rest[0]] : null); if (!files) throw new Error('No such recording'); console.log(line(store.instance(importRecording(store, files, { label: o.label ?? 'browsing' })))); }
  if (verb === 'share') for (const text of tellShared(shareRecording(findRecording(store, rest[0]).files, rest[1], { hide: o.hide, keep: o.keep?.map(Number) }))) console.log(printable(text));
  if (verb === 'capture') await repeat(() => (o.quiet ? captureQuiet : capture)(store, new URL(rest[0]).href, { ...opts, label: o.label ?? new URL(rest[0]).host }));
  if (verb === 'replay') { const src = store.instance(Number(rest[0])); await repeat(() => capture(store, src.url, { ...opts, label: o.label ?? `replay-${src.id}`, replay: src })); }
  if (verb === 'note') { const n = await call('note', { target: rest[0], text: rest[1], refs: o.ref ?? [] }); console.log(`note ${n.id} saved to ${n.target}`); }
  if (verb === 'notebook') for (const n of await call('notebook', { target: rest[0] }))
    console.log(rest[0] ? `${n.id} [${n.kind}] ${n.updated.slice(0, 16)}  ${n.state ? `(${n.state}) ` : ''}${printable(n.text)}${n.refs.length ? `\n    ${n.refs.join(' ')}` : ''}` : `${n.target}  notes=${n.notes}`);
  if (verb === 'confirm') { const n = await call('confirm', { id: Number(rest[0]), not: o.not }); console.log(`note ${n.id}: ${n.state}`); }
  if (verb === 'repl') await startRepl(store);
  if (verb === 'connect' && o.check) {
    const { ok, text } = connected();
    console.log(text);
    process.exitCode = ok ? 0 : 1;
  } else if (verb === 'connect') console.log(connect({ data: o.data }));
  if (verb === 'disconnect') console.log(disconnect());
  if (verb === 'chat') await serveChat({ folder: store.dir, data: store.dir, tools: namesByRight(harness(store, { typed: true }).verbs), right: o.act ? 'act' : 'read' });
  if (verb === 'mcp') await serveMcp(store, { structure: o.structure, anySite: o['any-site'] });
  const told = (result) => console.log(json(o.plain ? result : { about: RULE, result }, 2));
  const asked = (name, input) => (o.plain ? call : harness(store, { typed: true }).call)(name, input);
  const say = async (name, input) => told(await asked(name, input));
  const numbered = (n) => (n === undefined ? undefined : Number(n));
  // A number is a saved session or one of its events. Anything else names a recording, and then the event comes after it.
  const isSaved = /^\d+$/.test(rest[0] ?? '');
  const session = isSaved ? { id: Number(rest[0]) } : { recording: rest[0] };
  const [single, after] = isSaved ? [{ event: Number(rest[0]) }, rest[1]] : [{ recording: rest[0], event: numbered(rest[1]) }, rest[2]];
  if (verb === 'request' || verb === 'body') await say(verb, { ...single, ...(verb === 'body' && { part: after }) });
  if (verb === 'watch') await say('watch', { url: rest[0], seconds: Number(o.seconds ?? 15), headless: o.headless });
  if (verb === 'overview') await say('overview', session);
  if (verb === 'events') await say('events', { ...session, kind: rest[1], text: rest[2] });
  if (verb === 'why') await say('why', single);
  if (verb === 'value') await say('value', { ...single, argument: numbered(after) });
  if (verb === 'source') await say('source', { ...single, caller: numbered(after) });
  if (verb === 'scripts') await say('scripts', { ...session, kind: rest[1] });
  if (verb === 'page') await say('page', { id: Number(rest[0]), page: rest[1] === undefined ? undefined : Number(rest[1]) });
  if (verb === 'sensors') await say('sensors', session);
  if (verb === 'identity') await say('identity', { recording: rest[0], page: numbered(o.page), limit: numbered(o.limit) });
  if (verb === 'calls') await say('calls', { id: Number(rest[0]), api: rest[1], limit: numbered(o.limit) });
  if (verb === 'what-if') await say('what_if', { id: Number(rest[0]), api: rest[1], value: rest[2], call: numbered(rest[3]), replays: numbered(o.replays) });
  if (verb === 'trace') {
    const [from, to] = [o.from, o.to].map(numbered);
    await say('trace', { id: Number(rest[0]), script: Number(rest[1]), level: rest[2], from, to, fetch: o.fetch, everything: o.all, limit: numbered(o.limit) });
  }
  if (verb === 'taint') await say('taint', { id: Number(rest[0]), script: Number(rest[1]), to: rest[2], start: numbered(o.from), end: numbered(o.to), everything: o.all, limit: numbered(o.limit) });
  if (verb === 'go') await go(store, rest[0], o.at);
  if (verb === 'slice') {
    const [from_ms, to_ms, from_ms_b, to_ms_b] = ['from', 'to', 'from-b', 'to-b'].map((k) => numbered(o[k]));
    process.stdout.write(clear(jsonLines(sliceOf(opener(store), { recording: rest[0], view: rest[1], page: numbered(o.page), from_ms, to_ms, from_ms_b, to_ms_b, against: o.against })), rest));
  }
  if (verb === 'try') await say('try_script', { script: rest[0], code: rest[1] && fs.readFileSync(rest[1], 'utf8') });
  if (verb === 'prove' || verb === 'simplify') {
    const input = verb === 'prove' ? { first: rest[0], second: rest[1] } : { formula: rest[0] };
    await say(verb, { ...input, kinds: o.kinds, solver: o.solver, seconds: numbered(o.seconds) });
  }
  if (verb === 'payload') await say('payload', { recording: rest[0], event: numbered(rest[1]), field: rest[2], script: numbered(o.script), limit: numbered(o.limit) });
  if (verb === 'rebuild') await say('rebuild', { recording: rest[0], event: numbered(rest[1]), field: rest[2], script: numbered(o.script), limit: numbered(o.limit) });
  if (verb === 'extract') {
    const input = { recording: rest[0], event: numbered(rest[1]), field: rest[2], script: numbered(o.script), message: numbered(o.message), show: o.show ?? (o.out ? 'file' : undefined), step: o.step, limit: o.out ? 100000 : numbered(o.limit) };
    if (o.out) {
      const { code, ...about } = await asked('extract', input);
      if (code) fs.writeFileSync(o.out, code.text);
      told(about);
    } else await say('extract', input);
  }
  if (verb === 'vm' && o.keep) {
    const to = o.keep.at(-1);
    const size = await keepTrace(store, rest[0], to);
    console.log(`${to}  ${size} bytes. Open it in the C1 page: Recordings, Choose files, then VM`);
  } else if (verb === 'vm') {
    const [run, opcode, dispatcher, layer, thread, after, limit] = ['run', 'opcode', 'dispatcher', 'layer', 'thread', 'after', 'limit'].map((k) => numbered(o[k]));
    const step = numbered(o.step);
    await say('vm', { recording: rest[0], show: rest[1], against: o.against, fetch: o.fetch, step, slot: o.slot, as: o.as, run, opcode, dispatcher, layer, thread, after, limit });
  }
  if (verb === 'compare_code') {
    const input = { first: rest[0], second: rest[1], show: o.out ? 'code' : o.show, limit: o.out ? 100000 : numbered(o.limit) };
    if (o.out) {
      const { code, ...about } = await asked('compare_code', input);
      fs.writeFileSync(o.out, code.text);
      told(about);
    } else await say('compare_code', { ...input, after: numbered(o.after) });
  }
  if (verb === 'deobfuscate') {
    const limit = o.out ? 100000 : numbered(o.limit);
    if (o.out) {
      const { code, map, ...about } = await asked('deobfuscate', { script: rest[0], limit, place: o.place, map: !!o.map });
      const [file, source] = [path.basename(o.out), path.basename(rest[0])];
      fs.writeFileSync(o.out, o.map ? `${code.text}\n//# sourceMappingURL=${encodeURI(path.basename(o.map))}\n` : code.text);
      if (o.map) fs.writeFileSync(o.map, JSON.stringify({ ...JSON.parse(map.text), file, sources: [source] }));
      told(about);
    } else await say('deobfuscate', { script: rest[0], after: numbered(o.after), limit, place: o.place, places: o.places });
  }
  if (verb === 'wasm') {
    const [after, steps, pages, seconds] = ['after', 'steps', 'pages', 'seconds'].map((k) => numbered(o[k]));
    const input = { module: rest[0], show: rest[1], function: rest[2], against: o.against, arguments: o.arg, memory: o.memory, first: o.first, answers: o.answer, start: o.start, after, steps, pages, seconds };
    if (o.out) {
      const { code, ...about } = await asked('wasm', { ...input, show: 'code', limit: 1e5 });
      if (about.more) throw new Error('The code is longer than 100,000 lines; name a function');
      fs.writeFileSync(o.out, code.text);
      told(about);
    } else await say('wasm', { ...input, limit: numbered(o.limit) });
  }
  if (verb === 'ghidra') await say('ghidra', { program: rest[0], request: numbered(rest[1]), after: numbered(o.after), limit: numbered(o.limit) });
  if (verb === 'compare') await say('compare', { a: rest[0], b: rest[1], limit: numbered(o.limit) });
  if (verb === 'code') await say('code', { id: Number(rest[0]), script: numbered(rest[1]), function: numbered(rest[2]), show: o.show, limit: numbered(o.limit) });
  if (verb === 'test') {
    const [id, api, value, expect, where] = rest;
    await say('test', { id: Number(id), api, value, expect, where, text: o.text, note: numbered(o.note), replays: numbered(o.replays) });
  }
  if (verb === 'browser') await say('browser', { limit: numbered(o.limit) });
  if (verb === 'news') await say('news', { recording: rest[0], since: numbered(o.since), page: numbered(o.page), limit: numbered(o.limit) });
  if (verb === 'follow') await say('follow', { recording: rest[0], event: numbered(rest[1]), page: numbered(o.page), against: o.against, limit: numbered(o.limit) });
  if (verb === 'blame') await say('blame', { url: new URL(rest[0]).href, runs: numbered(o.runs), seconds: numbered(o.seconds), timeout: numbered(o.timeout), headless: o.headless });
  if (verb === 'find') await say('find', { recording: rest[0], text: rest[1], kind: o.kind, exact: o.exact, page: numbered(o.page), limit: numbered(o.limit) });
  if (verb === 'ask') {
    const moment = (name, x) => (/^\d+ms$/.test(x) ? { [`${name}_ms`]: parseInt(x) } : { [name]: Number(x) });
    const between = rest[1] === 'between';
    await say('ask', { recording: rest[0], question: rest[1], ...(between ? { ...moment('from', rest[2]), ...moment('to', rest[3]) } : { text: rest[2] }), exact: o.exact, page: numbered(o.page), limit: numbered(o.limit) });
  }
  if (verb === 'open') {
    const screen = await openSaved(store, Number(rest[0]));
    console.log(`Saved session #${rest[0]}: ${screen.address}\nPress Ctrl+C to stop showing it.`);
    if (!o['no-open']) show(screen.address);
    await new Promise(r => process.once('SIGINT', r)); screen.close();
  }
  if (verb === 'live') {
    const view = await live(rest[0] && new URL(rest[0]).href, { headless: o.headless, args: o.arg, store, label: o.label, person: !o.headless });
    console.log(`Live view: ${view.address}\nBrowse in the C1 browser window. Close it to stop. Saved as #${view.instance}.`);
    process.once('SIGINT', () => view.close());
    if (!o['no-open'] && !o.headless) show(view.address);
    await view.closed; await view.close(); console.log(`Saved. See it again: c1 open ${view.instance}`);
  }
  if (verb === 'ls') for (const i of store.all('SELECT * FROM instances')) print(line(i));
  if (verb === 'cat') {
    const bytes = store.get(rest[0]);
    // Bytes that are no text keep their values, one character for each.
    const kind = textOf(bytes) === undefined ? 'latin1' : 'utf8';
    process.stdout.write(Buffer.from(clear(bytes.toString(kind), rest), kind));
  }
  if (verb === 'search') await say('search', { text: rest[0], exact: o.exact, limit: numbered(o.limit) });
  if (verb === 'show') {
    const { id } = store.instance(Number(rest[0]));
    for (const r of store.all('SELECT * FROM requests WHERE instance=?', id)) print(`${r.id} ${r.target} ${r.method} ${r.status ?? r.error} ${clip(r.url)}\n    req=${r.req_body ?? '-'} resp=${r.resp_body ?? '-'}`);
    for (const s of store.all('SELECT * FROM scripts WHERE instance=?', id)) print(`script ${s.id} ${s.target} ${s.kind} ${clip(s.url)}\n    ${s.hash}`);
    for (const g of store.all('SELECT * FROM gaps WHERE instance=?', id)) print(`GAP ${g.what}: ${printable(g.detail)}`);
  }
  if (verb === 'diff') {
    const colour = { constant: 32, machine: 33, signal: 31, unknown: 35 };
    for (const d of diff(store, pick(store, rest[0]), pick(store, rest[1]))) if (o.all || d.kind !== 'constant')
      print(`\x1b[${colour[d.kind]}m${d.kind.padEnd(8)}\x1b[0m ${printable(d.field)}\n         ${d.values.map(v => v.map(clip).join(' | ')).join('   <>   ')}`);
  }
} catch (e) { console.error(`error: ${clear(e.message, rest)}`); process.exitCode = 1; } finally { await close(); store.close(); }
