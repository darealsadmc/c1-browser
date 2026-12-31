// The files of chrome://c1.
//   node scripts/interface.js copy <folder>          puts them beside a browser, in <folder>\c1-interface
//   node scripts/interface.js serve <recording> …    shows them with a recording in any browser, to work on their look
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(import.meta.dirname, '..');

// Files of packages that the page needs: name there -> what the package calls it.
const PACKAGED = { 'acorn.js': 'prettier/plugins/acorn' };

// Our own files, and what they need of src/. A file in interface/ goes before one of the same name in src/.
export function interfaceFiles() {
  const own = path.join(root, 'interface');
  const files = new Map(fs.readdirSync(own).map((n) => [n, path.join(own, n)]));
  for (const [, from] of files) {
    if (!from.endsWith('.js')) continue;
    for (const [, name] of fs
      .readFileSync(from, 'utf8')
      .matchAll(/^(?:import|export)[^';]* from '\.\/([\w-]+\.js)';/gm)) {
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
    JSON.stringify({ program: process.execPath, arguments: [path.join(root, 'src', 'cli.js')] }),
  );
  return files.size;
}

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
// Under the name a recording would have in the folder of kept ones.
const nameOf = (file) => fs.statSync(file).mtime.toISOString().replace(/[-:Z]/g, '').replace(/[T.]/g, '-');

// The recording is shown as the live session; it and the others are also listed as kept ones. `names` is what the
// tools left in `C1 names.json`, `added` in the answer the lines the page wrote for `C1 names.jsonl`.
export function serveInterface(recording, others = [], names = {}) {
  const files = interfaceFiles();
  const kept = new Map([recording, ...others].map((file) => [nameOf(file), file]));
  let rules = '{}';
  let agents = { level: 'read', sites: [], hidden: [] };
  let claude;
  const added = [];
  const server = http.createServer((q, r) => {
    const name = q.url.slice(1).split('?')[0] || 'index.html';
    if (name === 'state' || name === 'keep' || /^(rules|agents|connect)\//.test(name) || name.startsWith('names/%7B')) {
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
      r.end(
        JSON.stringify({
          recording: true,
          temporary: true,
          claude,
          rules,
          agents: { ...agents, connected: Number(agents.level === 'act') },
          parts: [{ number: 1, size: fs.statSync(recording).size }],
        }),
      );
    } else if (name === 'names') r.end(JSON.stringify(names));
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
    } else if (files.has(name)) {
      r.setHeader('content-type', TYPES[path.extname(name)]);
      // Brave's fonts are built into the browser. Elsewhere the page would wait for a host that does not exist.
      const text = fs.readFileSync(files.get(name), 'utf8');
      r.end(name === 'index.html' ? text.replace(/.*"\/\/resources\/.*\n/g, '') : text);
    } else r.writeHead(404).end();
  });
  return new Promise((done) => {
    server.listen(0, '127.0.0.1', () =>
      done({ url: `http://127.0.0.1:${server.address().port}/`, added, close: () => server.close() }),
    );
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , what, where, ...others] = process.argv;
  if (what === 'copy' && where) console.log(`${copyInterface(where)} files -> ${where}`);
  else if (what === 'serve' && where) console.log((await serveInterface(where, others)).url);
  else throw new Error('usage: interface.js copy <folder> | serve <recording> [others]');
}
