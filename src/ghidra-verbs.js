// The verb that hands programs to Ghidra. Part of the harness in verbs.js.
import fs from 'node:fs';
import path from 'node:path';
import { isArchive, marksOf, marksText, programKind } from './ghidra.js';
import { fromPage } from './untrusted.js';
import { Module } from './wasm-verbs.js';

const SCRIPT = new URL('./ghidra/C1Marks.java', import.meta.url);
const EXTENSION = 'https://github.com/nneonneo/ghidra-wasm-plugin/releases';
const ROWS = 100;

// Every program that one recording holds: { script or request, format, size, url }, and how many archives.
function programsIn({ store, id }) {
  const rows = [];
  let archives = 0;
  for (const s of store.all("SELECT id, url, hash FROM scripts WHERE instance=? AND kind='wasm' ORDER BY id", id)) {
    const bytes = store.get(s.hash);
    if (programKind(bytes)) rows.push({ script: s.id, format: 'WebAssembly', size: bytes.length, url: s.url });
  }
  for (const r of store.all(
    'SELECT id, url, resp_body FROM requests WHERE instance=? AND resp_body IS NOT NULL ORDER BY id',
    id,
  )) {
    // prettier-ignore
    const bytes = store.get(r.resp_body);
    const format = programKind(bytes);
    if (format) rows.push({ request: r.id, format, size: bytes.length, url: r.url });
    else if (isArchive(bytes)) archives++;
  }
  return { rows, archives };
}
function listed(found, { after = 0, limit = ROWS }) {
  const { rows, archives } = programsIn(found);
  return {
    total: rows.length,
    rows: rows.slice(after, after + limit).map(({ url, ...r }) => ({ ...r, data: fromPage('request', { url: url ?? '' }) })), // prettier-ignore
    ...(rows.length > after + limit && { more: `after: ${after + limit}` }),
    notes: [
      ...(archives ? [`${archives} answers are ZIP archives, such as APK and JAR files. What is in them was not looked at`] : []), // prettier-ignore
      'Only answers that the recording holds are here. Whether a file that the browser saves as a download is one of them was not tested',
    ],
  };
}

export function ghidraVerbs(store, { str, int, sessions, held }) {
  const bytesOf = (program, request) => {
    if (/\.wasm$/i.test(program) && fs.existsSync(program)) return fs.readFileSync(program);
    if (request !== undefined) {
      const at = sessions.of(program);
      return held.askIn(at.store, () => {
        const [row] = at.store.all('SELECT resp_body FROM requests WHERE id=? AND instance=?', request, at.id);
        if (!row?.resp_body) throw new Error(`There is no request ${request} with an answer in this recording`);
        return at.store.get(row.resp_body);
      });
    }
    const at = sessions.resolve(program);
    const [, instance, script] = /^(\d+):(\d+)$/.exec(at.name) ?? [];
    if (!script) return null;
    const [row] = at.store.all('SELECT hash FROM scripts WHERE id=? AND instance=?', script, instance);
    if (!row) throw new Error(`Session ${instance} has no script ${script}`);
    return at.store.get(row.hash);
  };
  return {
    ghidra: {
      about:
        'Writes a program out of a recording into a new folder for Ghidra. For a WebAssembly module, what C1 knows comes with it: known hashes, ciphers and tables as comments, labels and bookmarks, set by a script. Without script or request it lists the programs in the recording.',
      args: ['program', 'request'],
      need: ['program'],
      props: {
        program: str('RECORDING:SCRIPT, such as 12:3 or live:3, the path of a module (.wasm), or a recording'),
        request: int('With a recording: the request whose answer is the program'),
        after: int('For the list: rows to skip', 0),
        limit: int('For the list: most rows, default 100', 1, 1000),
      },
      async run({ program, request, ...rest }) {
        const bytes = bytesOf(program, request);
        if (!bytes) {
          const found = sessions.of(program);
          return held.askIn(found.store, () => listed(found, rest));
        }
        const format = programKind(bytes);
        if (!format) throw new Error('These bytes are no program that is known here: WebAssembly, PE, ELF, Mach-O, DEX or a Java class'); // prettier-ignore
        const isModule = format === 'WebAssembly';
        // All of it is made before anything is written.
        const { marks, notes } = isModule ? marksOf(new Module(bytes)) : { marks: [], notes: [] };
        const parent = path.join(store.dir, 'ghidra');
        fs.mkdirSync(parent, { recursive: true });
        const folder = fs.mkdtempSync(path.join(parent, 'c1-'));
        // Never with an ending that Windows would run.
        const file = path.join(folder, isModule ? 'module.wasm' : 'program.bin');
        fs.writeFileSync(file, bytes, { flag: 'wx' });
        if (isModule) {
          fs.writeFileSync(path.join(folder, 'marks.tsv'), marksText(bytes, marks), { flag: 'wx' });
          fs.copyFileSync(SCRIPT, path.join(folder, 'C1Marks.java'), fs.constants.COPYFILE_EXCL);
        }
        const count = (kinds) => marks.filter((m) => kinds.includes(m.kind)).length;
        const marked = isModule ? ` -scriptPath "${folder}" -postScript C1Marks.java` : '';
        return {
          file,
          format,
          size: bytes.length,
          ...(isModule && {
            marks: { comments: count(['function', 'comment']), labels: count(['label']), bookmarks: count(['bookmark']) }, // prettier-ignore
            needs: `The Ghidra extension ghidra-wasm-plugin, ${EXTENSION}. Without it Ghidra cannot read WebAssembly`,
          }),
          command: `analyzeHeadless "${folder}" c1 -import "${file}"${marked}`,
          notes: [
            ...notes,
            ...(isModule ? ['In the window of Ghidra: import module.wasm, then run C1Marks.java from this folder in the Script Manager'] : ['It came from a page and is not checked. It has no ending, so that nothing starts it by accident']), // prettier-ignore
          ],
        };
      },
    },
  };
}
