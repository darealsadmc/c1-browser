// What the command line `c1` does, begun by cli.js. cli-words.js reads it, the words are in cli-options.js and their explanation in
// cli-help.js. What they do is in cli-ask.js (commands that only ask a tool) and cli-do.js (all others).
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { askedBy } from './cli-ask.js';
import { doneBy } from './cli-do.js';
import { wordsOf } from './cli-words.js';
import { watched } from './limit.js';
import { Store } from './store.js';
import { json, printable, RULE } from './untrusted.js';
import { harness } from './verbs.js';

const { command, rest, options: o, print: help, error } = wordsOf(process.argv.slice(2));
if (!command) {
  if (error) console.error(printable(error));
  else console.log(help);
  process.exit(error ? 1 : 0);
}

if (!isMainThread)
  watched({
    tell: (told) => parentPort.postMessage(told),
    stops: () => Atomics.load(workerData.stops, 0),
  });

const store = new Store(o.data ?? path.join(import.meta.dirname, '../data'));
// Models read what commands print, so everything taken from a recording passes the same gate as the answers of verbs.
const { call, clear, close } = harness(store, { typed: false });
const print = (text) => console.log(clear(text, rest));
// Everything a page wrote is marked, unless a person asked for --plain.
const ask = (name, input) => (o.plain ? call : harness(store, { typed: true }).call)(name, input);
const tell = (result) => console.log(json(o.plain ? result : { about: RULE, result }, 2));
const say = async (name, input) => tell(await ask(name, input));
// The code of an answer goes into --out FILE and its source map into --map FILE; the rest is printed. An answer without
// code goes there whole, as JSON.
async function writeOut({ name, input }) {
  const answer = await ask(name, input);
  const { code, map, ...about } = answer;
  if (name === 'wasm' && code && about.more) throw new Error('The code is longer than 100,000 lines; name a function');
  if (!code) return writeWhole([name, input.show].filter(Boolean).join(' '), answer);
  fs.writeFileSync(o.out, map ? `${code.text}\n//# sourceMappingURL=${nameIn(o.map)}\n` : code.text);
  if (map) fs.writeFileSync(o.map, JSON.stringify({ ...JSON.parse(map.text), ...mapped(input.script) }));
  tell(about);
}
function writeWhole(name, answer) {
  const text = `${JSON.stringify(answer, null, 2)}\n`;
  fs.writeFileSync(o.out, text);
  const note = 'the answer itself leaves something out, see "more" and "left_out" in the file';
  const isCut = /"(more|left_out)":/.test(text);
  tell({ in_the_file: `the answer of ${name} as JSON`, characters: text.length, ...(isCut && { note }) });
}
const nameIn = (file) => encodeURI(path.basename(file));
const mapped = (script) => ({ file: path.basename(o.out), sources: [path.basename(script)] });

try {
  const run = doneBy(command, o);
  const asked = run ? undefined : askedBy(command, rest, o);
  if (run) await run({ store, rest, o, say, call, clear, print, harness });
  else if (asked.isCode && o.out) await writeOut(asked);
  else await say(asked.name, asked.input);
} catch (e) {
  console.error(`error: ${clear(e.message, rest)}`);
  process.exitCode = 1;
} finally {
  await close();
  store.close();
}
