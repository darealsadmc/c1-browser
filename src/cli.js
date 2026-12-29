#!/usr/bin/env node
// The command line `c1`. The words are in cli-options.js, their explanation in cli-help.js, and what they do in
// cli-ask.js (commands that only ask a tool) and cli-do.js (all others).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { askedBy } from './cli-ask.js';
import { doneBy } from './cli-do.js';
import { HELP } from './cli-help.js';
import { OPTIONS, VERBS } from './cli-options.js';
import { jsonLines } from './slice.js';
import { Store } from './store.js';
import { json, RULE } from './untrusted.js';
import { harness } from './verbs.js';

const {
  values: o,
  positionals: [command, ...rest],
} = parseArgs({ allowPositionals: true, options: OPTIONS });
if (!Object.hasOwn(VERBS, command ?? '') || rest.length < VERBS[command]) {
  console.log(HELP);
  process.exit(command ? 1 : 0);
}

const store = new Store(o.data ?? path.join(import.meta.dirname, '../data'));
// Models read what commands print, so everything taken from a recording passes the same gate as the answers of verbs.
const { call, clear, close } = harness(store, { typed: false });
const print = (text) => console.log(clear(text, rest));
// Everything a page wrote is marked, unless a person asked for --plain.
async function say(name, input) {
  const result = await (o.plain ? call : harness(store, { typed: true }).call)(name, input);
  console.log(json(o.plain ? result : { about: RULE, result }, 2));
}
// The code of an answer goes into --out FILE, and the rest is printed.
async function writeOut({ name, input }) {
  const { code, ...about } = await call(name, input);
  if (name === 'wasm' && about.more) throw new Error('The code is longer than 100,000 lines; name a function');
  if (code) fs.writeFileSync(o.out, code.text);
  process.stdout.write(jsonLines(about));
}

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
