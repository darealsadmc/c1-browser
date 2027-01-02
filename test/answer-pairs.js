// Asks the service and src/verbs.js the same about the same recordings, and compares the answers.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { harness } from '../src/verbs.js';
import { program } from './built-service.js';

const PAGE = 500; // The most events of one answer

/** What the person allows, as the browser writes it into the profile beside the store. */
export function allow(store, rights) {
  const profile = path.join(store.dir, 'profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', redact: false, ...rights }));
  return profile;
}
/** What the service says to each of [name, input]: { result } or { error }, and `took`, in milliseconds. */
export function askService(store, questions) {
  const input = questions.map(([name, input]) => JSON.stringify({ name, input })).join('\n');
  const words = ['answers', store.dir, path.join(store.dir, 'profile')];
  const out = execFileSync(program, words, { input, encoding: 'utf8', maxBuffer: 1 << 30 });
  return out
    .split('\n')
    .slice(0, -1)
    .map((line) => ({ took: Number.parseFloat(line), ...JSON.parse(line.slice(line.indexOf(' '))) }));
}
/** The service as a program that stays. `ask(name, input)`: what it says to one question after the other. */
export function serviceOf(store) {
  const running = spawn(program, ['answers', store.dir, path.join(store.dir, 'profile')], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const over = new Promise((done) => {
    running.once('exit', done);
  });
  const lines = createInterface({ input: running.stdout })[Symbol.asyncIterator]();
  const end = () => {
    running.stdin.end();
    return over;
  };
  const ask = async (name, input) => {
    running.stdin.write(`${JSON.stringify({ name, input })}\n`);
    const { value } = await lines.next();
    return JSON.parse(value.slice(value.indexOf(' ')));
  };
  return { ask, end };
}
export async function askHere(call, [name, input]) {
  try {
    return { result: JSON.parse(JSON.stringify(await call(name, { ...input }))) };
  } catch (e) {
    return { error: e.message };
  }
}

// JavaScript tells the end of a process as a reading, and looks for it as for a cookie of nobody. What the service says
// of one is tested by itself.
const isEnd = ({ did, group }) => (did === 'read' && !group) || / ended$/.test(did);
const withoutEnds = (answer) => {
  const { events } = answer.result ?? {};
  if (!Array.isArray(events)) return answer;
  const without = ({ did: _, note: _note, ...event }) => event;
  return { ...answer, result: { ...answer.result, events: events.map((e) => (isEnd(e) ? without(e) : e)) } };
};

// JavaScript also counts the modules of hidden sites and private windows there.
const SILENT = 'WebAssembly modules of which no call was recorded';
// The recording of a saved session can hold events that the session lacks. JavaScript counts all and shows some.
// The words after this are those of the JavaScript engine.
const AFTER_THIS = /(was not understood: )(?:[^"\\]|\\.)*"/g;
export const compared = (answer) => {
  const { result } = withoutEnds(answer);
  if (!result) return answer;
  const spots = (list) => {
    const left = list.filter(({ note }) => note !== SILENT);
    return left.length ? left : undefined;
  };
  const { cannot_tell: cannot, could_hide: could, ...others } = result;
  const shown = { ...(cannot && { cannot_tell: spots(cannot) }), ...(could && { could_hide: spots(could) }) };
  const list = Array.isArray(others.events) && { events: others.events.filter(({ event }) => event !== undefined) };
  return JSON.parse(JSON.stringify({ ...others, ...shown, ...list }).replace(AFTER_THIS, '$1"'));
};

const KINDS = ['take', 'send', 'store', 'message', 'wasm', 'run', 'agent', 'pause'];
/** Questions about everything a recording holds, going on as an agent does. Returns how many events were compared. */
export async function compareAll(store, recordings, rights, { seed = 0 } = {}) {
  process.env.C1_PROFILE = allow(store, rights);
  const { call } = harness(store, { typed: true });
  const asked = [];
  for (const recording of recordings) {
    const of = (name, input) => asked.push([name, { recording, ...input }]);
    const ends = await askHere(call, ['events', { recording, kind: 'crash' }]);
    // A text also finds the end of a process.
    const kindOf = (n) => (ends.result?.total ? { kind: KINDS[n % 5] } : {});
    const isSaved = /^\d+$/.test(recording);
    const most = (n) => (isSaved ? PAGE : n);
    of('overview');
    const words = [];
    const numbers = [0];
    for (const list of [{}, ...KINDS.map((kind) => ({ kind }))]) {
      const { result } = await askHere(call, ['events', { recording, ...list, limit: PAGE }]);
      for (const event of result?.events ?? []) {
        words.push(...(JSON.stringify(event).match(/[\wäéß🦀.]{4,12}/gu) ?? []));
        numbers.push(event.event);
      }
      of('events', { ...list, limit: PAGE });
      of('events', { ...list, limit: most(7), after: numbers.at(-1) >> 1 });
    }
    for (let n = 0; n < 12 && words.length; n++) {
      const text = words[(seed * 7919 + n * 104729) % words.length];
      of('events', { text, limit: most(1 + (n % 7)), ...kindOf(n) });
      const after = numbers[(seed * 31 + n * 17) % numbers.length];
      const others = { ...(n % 3 && { page: 1 + (n % 3) }), ...(n % 2 && { text: text.toUpperCase() }) };
      of('events', { ...kindOf(n), after, limit: most(3), ...others });
    }
    of('events', { text: 'nothing like this', kind: KINDS[seed % KINDS.length] });
    of('events', { text: 'get', page: 77 });
  }
  const told = askService(store, asked);
  assert.equal(told.length, asked.length);
  let events = 0;
  for (const [n, question] of asked.entries()) {
    const { took: _, ...here } = told[n];
    const expected = await askHere(call, question);
    assert.deepEqual(compared(here), compared(expected), JSON.stringify([rights, question]));
    events += here.result?.events?.length ?? 0;
  }
  return { questions: asked.length, events };
}
