// The files of chrome://c1.
//   node scripts/interface.js copy <folder>          puts them beside a browser, in <folder>\c1-interface, and the
//                                                    analysis in Rust with them, as c1-core.wasm
//   node scripts/interface.js serve <recording> …    shows them with a recording in any browser, to work on their look
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { BUILT, CORE } from '../src/platform.js';

const root = path.join(import.meta.dirname, '..');
const CLI = path.join(root, 'src', 'cli.js');

// Files of packages that the page needs: name there -> what the package calls it.
const PACKAGED = { 'acorn.js': 'prettier/plugins/acorn' };

// Our own files, and what they need of src/. A file in interface/ goes before one of the same name in src/.
// What a page uses instead of the file of the same name in src/
const INSTEAD = ['platform.js', 'parser.js'];
export function interfaceFiles() {
  const own = path.join(root, 'interface');
  const files = new Map(fs.readdirSync(own).map((n) => [n, path.join(own, n)]));
  // The page gets both folders as one, so one of two files with the same name would hide the other.
  const twice = [...files.keys()].filter(
    (n) => n.endsWith('.js') && !INSTEAD.includes(n) && fs.existsSync(path.join(root, 'src', n)),
  );
  if (twice.length) throw new Error(`In interface/ and in src/: ${twice.join(', ')}. Give one another name`);
  for (const [, from] of files) {
    if (!from.endsWith('.js')) continue;
    for (const [, name] of fs
      .readFileSync(from, 'utf8')
      .matchAll(/^(?:import|export)(?:[^';]* from)? '\.\/([\w-]+\.js)';/gm)) {
      if (!files.has(name))
        files.set(
          name,
          PACKAGED[name] ? fileURLToPath(import.meta.resolve(PACKAGED[name])) : path.join(root, 'src', name),
        );
    }
  }
  return files;
}

export function copyInterface(folder) {
  const to = path.join(folder, 'c1-interface');
  fs.mkdirSync(to, { recursive: true });
  const files = interfaceFiles();
  for (const [name, from] of files) fs.copyFileSync(from, path.join(to, name));
  // What the browser runs when somebody connects Claude on the C1 page, see docs/AGENTS.md.
  fs.writeFileSync(
    path.join(to, 'connect.json'),
    JSON.stringify({
      program: process.execPath,
      arguments: [CLI],
      talk: { program: process.execPath, arguments: [CLI, 'talk'] }, // The agent inside, in the Chat view
    }),
  );
  return files.size;
}

// Where a build puts the analysis in Rust.
const builtCore = () => path.join(process.env.C1_CORE ?? path.join(root, 'core/target'), BUILT);
/**
 * Puts the analysis in Rust to the files of the C1 page, where src/platform.js looks for it as well, and says in words
 * what it did. It has to be built from the same files as src/, or it says so itself and gives no answers. In core/:
 * `cargo build --release -p c1-core-wasm --target wasm32-unknown-unknown`. C1_CORE is the target folder if it lies
 * elsewhere.
 */
export function copyCore(folder) {
  const [from, to] = [builtCore(), path.join(folder, 'c1-interface')];
  if (!fs.existsSync(from)) return `${CORE} is not built, so ${from} was not copied and JavaScript does its work`;
  fs.mkdirSync(to, { recursive: true });
  fs.copyFileSync(from, path.join(to, CORE));
  return `${CORE} -> ${to}`;
}

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
// Under the name a recording would have in the folder of kept ones.
const nameOf = (file) => fs.statSync(file).mtime.toISOString().replace(/[-:Z]/g, '').replace(/[T.]/g, '-');

// What engine/brave/browser/c1/settings.cc takes: undefined when something in it is not valid.
const USUAL = { private: false, session_mb: 1024, keep: false, kept_mb: 10240, every_call: [] };
export const SETTINGS = { ...USUAL, restart: false };
const isSize = (n) => Number.isInteger(n) && n >= 128 && n <= 1048576;
const isSwitch = (x) => typeof x === 'boolean';
const isSites = (x) => isSwitch(x) || (Array.isArray(x) && x.every((s) => /^[^/\\@?#*%\s]+$/.test(s)));
const FITS = { private: isSwitch, keep: isSwitch, session_mb: isSize, kept_mb: isSize, every_call: isSites };
function changed(settings, atStart, text) {
  const more = JSON.parse(text);
  if (!Object.entries(more).every(([name, value]) => FITS[name]?.(value) ?? true)) return undefined;
  const next = { ...settings, ...more, restart: false };
  return { ...next, restart: JSON.stringify(next) !== JSON.stringify(atStart) };
}

// What engine/brave/browser/c1/talk.cc does: lines go to the agent inside, and a page hears those that came back.
class Talk {
  #lines = [];
  #waiting = [];
  #program;
  constructor(words) {
    this.#program = spawn(words[0], words.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
    readline.createInterface({ input: this.#program.stdout }).on('line', (line) => {
      this.#lines.push(line);
      for (const tell of this.#waiting.splice(0)) tell();
    });
  }
  say = (line) => this.#program.stdin.write(`${line}\n`);
  hear(from, response) {
    const next = this.#lines.length;
    const tell = () => response.end(JSON.stringify({ from, next: this.#lines.length, runs: true, why: '', lines: this.#lines.slice(from) })); // prettier-ignore
    if (from === next) this.#waiting.push(tell);
    else tell();
  }
  close = () => this.#program.stdin.end();
}

// The recording is shown as the live session; it and the others are also listed as kept ones. `names` is what the
// tools left in `C1 names.json`, `added` in the answer the lines the page wrote for `C1 names.jsonl`. `more` goes into
// the state; without `settings` it is that of a browser before build 53. `words` start the agent inside.
export function serveInterface(recording, others = [], names = {}, more = {}, words = undefined) {
  const talk = words && new Talk(words);
  const files = interfaceFiles();
  const kept = new Map([recording, ...others].map((file) => [nameOf(file), file]));
  const state = { recording: true, temporary: true, parts: [{ number: 1, size: 0 }], talk: !!talk, ...more };
  let rules = '{}';
  let agents = { level: 'read', sites: [], hidden: [] };
  let claude;
  const added = [];
  const server = http.createServer((q, r) => {
    const name = q.url.slice(1).split('?')[0] || 'index.html';
    const settings =
      name.startsWith('settings/') &&
      state.settings &&
      changed(state.settings, more.settings, decodeURIComponent(name.slice(9)));
    if (settings) state.settings = settings;
    if (
      name === 'state' ||
      name === 'keep' ||
      settings ||
      /^(rules|agents|connect)\//.test(name) ||
      name.startsWith('names/%7B')
    ) {
      if (name === 'keep') state.temporary = state.automatic = false;
      if (name.startsWith('names/'))
        added.push(`${JSON.stringify({ ...JSON.parse(decodeURIComponent(name.slice(6))), person: true })}\n`);
      if (name.startsWith('agents/')) agents = JSON.parse(decodeURIComponent(name.slice(7)));
      if (name.startsWith('connect/'))
        claude = {
          doing: false,
          ok: name === 'connect/on',
          text: name === 'connect/on' ? 'Connected to Claude Code.' : 'Not connected to a Claude app.',
        };
      if (name.startsWith('rules/')) rules = decodeURIComponent(name.slice(6));
      const parts = state.parts.map(({ number }) => ({ number, size: fs.statSync(recording).size }));
      r.end(
        JSON.stringify({
          ...state,
          claude,
          rules,
          agents: { ...agents, connected: Number(agents.level === 'act') },
          parts,
        }),
      );
    } else if (talk && name === 'talk') {
      let line = '';
      q.on('data', (piece) => (line += piece)).on('end', () => talk.say(line));
      r.end();
    } else if (talk && name.startsWith('talk/')) talk.hear(Number(name.slice(5)), r);
    else if (name === 'names') r.end(JSON.stringify(names));
    else if (name === 'names/new') r.end(added.join(''));
    else if (name.startsWith('data/')) {
      const start = Number(name.split('/')[2]);
      fs.createReadStream(recording, { start, end: start + (4 << 20) - 1 }).pipe(r);
    } else if (name === 'kept') {
      const list = [...kept].map(([began, file]) => ({
        name: began,
        parts: [{ number: 1, size: fs.statSync(file).size }],
      }));
      r.end(JSON.stringify(list));
    } else if (name.startsWith('kept/')) {
      const [, began, , offset] = name.split('/');
      const start = Number(offset);
      fs.createReadStream(kept.get(began), { start, end: start + (4 << 20) - 1 }).pipe(r);
    } else if (name === CORE && fs.existsSync(builtCore())) {
      r.setHeader('content-type', 'application/wasm');
      fs.createReadStream(builtCore()).pipe(r);
    } else if (files.has(name)) {
      r.setHeader('content-type', TYPES[path.extname(name)]);
      // Brave's fonts are built into the browser. Elsewhere the page would wait for a host that does not exist.
      const text = fs.readFileSync(files.get(name), 'utf8');
      r.end(name === 'index.html' ? text.replace(/.*"\/\/resources\/.*\n/g, '') : text);
    } else r.writeHead(404).end();
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () =>
      done({ url: `http://127.0.0.1:${server.address().port}/`, added, close: () => (talk?.close(), server.close()) }),
    );
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , what, where, ...others] = process.argv;
  if (what === 'copy' && where) console.log(`${copyInterface(where)} files -> ${where}\n${copyCore(where)}`);
  else if (what === 'serve' && where) console.log((await serveInterface(where, others)).url);
  else throw new Error('usage: interface.js copy <folder> | serve <recording> [others]');
}
