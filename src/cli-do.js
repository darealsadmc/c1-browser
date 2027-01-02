// Commands that do something by themselves: open a browser, write a file, or print the store in short lines. One entry
// each; `cx` is what src/cli-run.js gives them: { store, rest, o, say, call, clear, print, harness }.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { launchQuiet } from './browser.js';
import { isBundle } from './bundle.js';
import { capture, captureQuiet } from './capture.js';
import { serveChat } from './chat.js';
import { connect, connected, disconnect } from './connect.js';
import { diff, pick } from './diff.js';
import { go } from './go.js';
import { importRecording } from './import.js';
import { live } from './live.js';
import { serveMcp } from './mcp.js';
import { throughThread } from './mcp-calls.js';
import { answerOf } from './names.js';
import { findRecording, opener, partsIn } from './opened.js';
import { startRepl } from './repl.js';
import { tell } from './replay.js';
import { openSaved } from './screen.js';
import { shareRecording, tellShared } from './share.js';
import { jsonLines } from './slice.js';
import { sliceOf } from './slice-verbs.js';
import { namesByRight } from './tool-list.js';
import { printable } from './untrusted.js';
import { textOf } from './unwrap.js';
import { keepTrace } from './vm-recording.js';

const COLOURS = { constant: 32, machine: 33, signal: 31, unknown: 35 };
const addressOf = (text) => text && new URL(text).href;
const numbered = (n) => (n === undefined ? undefined : Number(n));
const say = (line) => console.log(line);
const show = (address) => spawn('cmd', ['/c', 'start', '', address], { stdio: 'ignore', windowsHide: true }).unref();

function clip(text) {
  const short = printable(text);
  return short.length > 110 ? `${short.slice(0, 107)}...` : short;
}

/** One session of the store as a line. */
function lineOf(store, { id, label, url, config, ended }) {
  const count = (table) => store.all(`SELECT count(*) n FROM ${table} WHERE instance=?`, id)[0].n;
  const { live: isLive } = JSON.parse(config ?? '{}');
  const holds = isLive
    ? `watched events=${count('events')}`
    : `requests=${count('requests')} scripts=${count('scripts')}`;
  return `#${id} [${label}] ${printable(url)}  ${holds} gaps=${count('gaps')}${ended ? '' : ' INCOMPLETE'}`;
}

const recordingsOf = (store) => path.join(store.dir, 'recordings');
const howToCapture = (o) => ({
  ...{ functions: o.functions, manual: o.manual, headless: o.headless, shields: o.shields, args: o.arg },
  timeout: Number(o.timeout ?? 30000),
});
// Runs a visit --n times and prints each.
async function repeat({ store, o }, visit) {
  const n = Number(o.n);
  if (!Number.isInteger(n) || n < 1) throw new Error('--n must be a positive whole number');
  for (let i = 0; i < n; i++) {
    const made = store.instance(await visit());
    const { replay } = JSON.parse(made.config ?? '{}');
    say(lineOf(store, made));
    if (replay) for (const text of tell(replay)) say(`  ${printable(text)}`);
  }
}

const noteLine = ({ id, kind, updated, state, text, refs }) => {
  const from = refs.length ? `\n    ${refs.join(' ')}` : '';
  return `${id} [${kind}] ${updated.slice(0, 16)}  ${state ? `(${state}) ` : ''}${printable(text)}${from}`;
};

const dataOf = (o) => path.resolve(o.data ?? path.join(import.meta.dirname, '..', 'data'));
const toolsOf = (o) => [process.execPath, path.join(import.meta.dirname, 'cli.js'), 'mcp', '--data', dataOf(o)];
// Runs the program in service/ in place of this one.
async function service(words) {
  const name = process.platform === 'win32' ? 'agent-service.exe' : 'agent-service';
  const program = process.env.C1_SERVICE ?? path.join(import.meta.dirname, '..', 'service', 'target', 'release', name);
  if (!fs.existsSync(program)) throw new Error('The service is not built: cargo build --release in service/');
  const running = spawn(program, words, { stdio: 'inherit' });
  process.exitCode = await new Promise((done, failed) => running.once('exit', done).once('error', failed));
}
const given = (o, names) => names.flatMap((name) => (o[name] === undefined ? [] : [`--${name}`, String(o[name])]));
const modelsOf = (o) => ['--models', path.join(dataOf(o), 'models.json')];

const DO = {
  async browse({ store, rest, o }) {
    const folder = recordingsOf(store);
    const profile = path.join(store.dir, 'profile');
    const browser = launchQuiet(addressOf(rest[0]), { folder, profile, args: o.arg });
    say(`Recording to ${folder}\nClose the browser to stop.`);
    await browser.closed;
  },
  capture(cx) {
    const { store, rest, o } = cx;
    const url = new URL(rest[0]);
    const visit = o.quiet ? captureQuiet : capture;
    return repeat(cx, () => visit(store, url.href, { ...howToCapture(o), label: o.label ?? url.host }));
  },
  cat({ store, rest, clear }) {
    const bytes = store.get(rest[0]);
    // Bytes that are no text keep their values, one character for each.
    const kind = textOf(bytes) === undefined ? 'latin1' : 'utf8';
    process.stdout.write(Buffer.from(clear(bytes.toString(kind), rest), kind));
  },
  chat({ store, o, harness }) {
    const tools = namesByRight(harness(store, { typed: true }).verbs);
    return serveChat({ folder: store.dir, data: store.dir, tools, right: o.act ? 'act' : 'read' });
  },
  async confirm({ rest, o, call }) {
    const note = await call('confirm', { id: Number(rest[0]), not: o.not });
    // What is confirmed is what stands here now, which can be newer than what the person has read.
    say(noteLine(note));
  },
  connect({ o }) {
    if (!o.check) return say(connect({ data: o.data }));
    const { ok, text } = connected();
    say(text);
    process.exitCode = ok ? 0 : 1;
  },
  diff({ store, rest, o, print }) {
    for (const { kind, field, values } of diff(store, pick(store, rest[0]), pick(store, rest[1]))) {
      if (kind === 'constant' && !o.all) continue;
      const both = values.map((v) => v.map(clip).join(' | ')).join('   <>   ');
      print(`\x1b[${COLOURS[kind]}m${kind.padEnd(8)}\x1b[0m ${printable(field)}\n         ${both}`);
    }
  },
  disconnect: () => say(disconnect()),
  go: ({ store, rest, o }) => go(store, rest[0], o.at),
  import({ store, rest, o, say: ask }) {
    if (isBundle(rest[0])) return ask('import', { recording: rest[0], label: o.label });
    const files = partsIn(recordingsOf(store)).get(rest[0]) ?? (fs.existsSync(rest[0]) ? [rest[0]] : undefined);
    if (!files) throw new Error('No such recording');
    say(lineOf(store, store.instance(importRecording(store, files, { label: o.label ?? 'browsing' }))));
  },
  async live({ store, rest, o }) {
    const how = { headless: o.headless, args: o.arg, store, label: o.label, person: !o.headless };
    const view = await live(addressOf(rest[0]), how);
    say(`Live view: ${view.address}`);
    say(`Browse in the C1 browser window. Close it to stop. Saved as #${view.instance}.`);
    process.once('SIGINT', () => view.close());
    if (!o['no-open'] && !o.headless) show(view.address);
    await view.closed;
    await view.close();
    say(`Saved. See it again: c1 open ${view.instance}`);
  },
  ls({ store, print }) {
    for (const instance of store.all('SELECT * FROM instances')) print(lineOf(store, instance));
  },
  mcp({ store, o }) {
    const through = isMainThread ? {} : throughThread(parentPort, workerData.control);
    return serveMcp(store, { ...through, structure: o.structure, anySite: o['any-site'] });
  },
  // Which model the agent inside uses. Its key comes in over standard input and goes into the store of the system.
  model: ({ rest, o }) =>
    service([
      'model',
      ...rest,
      ...modelsOf(o),
      ...given(o, ['provider', 'format', 'address', 'model', 'name', 'effort']),
    ]),
  async note({ rest, o, call }) {
    const note = await call('note', { target: rest[0], text: rest[1], refs: o.ref ?? [] });
    say(`note ${note.id} saved to ${note.target}`);
  },
  async notebook({ rest, call }) {
    for (const x of await call('notebook', { target: rest[0] })) {
      say(rest[0] ? noteLine(x) : `${x.target}  notes=${x.notes}`);
    }
  },
  async open({ store, rest, o }) {
    const screen = await openSaved(store, Number(rest[0]));
    say(`Saved session #${rest[0]}: ${screen.address}\nPress Ctrl+C to stop showing it.`);
    if (!o['no-open']) show(screen.address);
    await new Promise((done) => process.once('SIGINT', done));
    screen.close();
  },
  recordings({ store }) {
    for (const [name, files] of partsIn(recordingsOf(store))) {
      const bytes = files.reduce((n, file) => n + fs.statSync(file).size, 0);
      say(`${name}  ${Math.ceil(bytes / 1048576)} MB in ${files.length} part${files.length > 1 ? 's' : ''}`);
    }
  },
  repl: ({ store }) => startRepl(store),
  replay(cx) {
    const { store, rest, o } = cx;
    const source = store.instance(Number(rest[0]));
    const how = { ...howToCapture(o), label: o.label ?? `replay-${source.id}`, replay: source };
    return repeat(cx, () => capture(store, source.url, how));
  },
  // `run` and `key` of the service, which answers many agents with one program
  serve({ rest, o }) {
    const keys = ['--keys', path.join(dataOf(o), 'agents.json')];
    const port = o.port ? ['--port', o.port] : [];
    return service(rest.length ? [...rest, ...keys] : ['run', ...keys, ...port, '--', ...toolsOf(o)]);
  },
  share({ store, rest, o }) {
    const { files } = findRecording(store, rest[0]);
    const told = shareRecording(files, rest[1], { hide: o.hide, keep: o.keep?.map(Number) });
    for (const text of tellShared(told)) say(printable(text));
  },
  show({ store, rest, print }) {
    const { id } = store.instance(Number(rest[0]));
    const all = (table) => store.all(`SELECT * FROM ${table} WHERE instance=?`, id);
    for (const r of all('requests')) {
      print(`${r.id} ${r.target} ${r.method} ${answerOf(r).told || 'no answer'} ${clip(r.url)}`);
      print(`    req=${r.req_body ?? '-'} resp=${r.resp_body ?? '-'}`);
    }
    for (const s of all('scripts')) print(`script ${s.id} ${s.target} ${s.kind} ${clip(s.url)}\n    ${s.hash}`);
    for (const g of all('gaps')) print(`GAP ${g.what}: ${printable(g.detail)}`);
  },
  slice({ store, rest, o, clear }) {
    const [from_ms, to_ms, from_ms_b, to_ms_b] = [o.from, o.to, o['from-b'], o['to-b']].map(numbered);
    const what = { recording: rest[0], view: rest[1], page: numbered(o.page), against: o.against };
    const rows = sliceOf(opener(store), { ...what, from_ms, to_ms, from_ms_b, to_ms_b });
    process.stdout.write(clear(jsonLines(rows), rest));
  },
  talk({ o }) {
    const limits = given(o, ['steps', 'tokens', 'dollars']);
    return service(['talk', ...modelsOf(o), ...(o.act ? ['--act'] : []), ...limits, '--', ...toolsOf(o)]);
  },
};

// `vm --keep FILE` writes the recording of the run instead of asking about it.
async function keepVm({ store, rest, o }) {
  const to = o.keep.at(-1);
  const size = await keepTrace(store, rest[0], to);
  say(`${to}  ${size} bytes. Open it in the C1 page: Recordings, Choose files, then VM`);
}

export const DOING = Object.keys(DO);

/** What runs a command, or undefined when it only asks something, see cli-ask.js. */
export function doneBy(command, o) {
  if (command === 'vm' && o.keep) return keepVm;
  return Object.hasOwn(DO, command) ? DO[command] : undefined;
}
