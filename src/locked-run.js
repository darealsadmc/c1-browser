// Runs code that somebody proposes on given texts, apart from everything: in a process of its own that Node allows no
// file, no network and no other process, in a context without any object of Node, and with a limit in steps. See
// src/locked-room.js for the inside.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { withSteps } from './count-steps.js';

const ROOM = fileURLToPath(new URL('locked-room.js', import.meta.url));
const STEPS = 5_000_000;
const SILENCE = 20_000; // Milliseconds for one call. Only for what does not count as steps, such as a slow pattern
const MEGABYTES = 512;
const LARGEST = 64 << 20; // Characters of all answers

/** Whether this Node can take away files and the network. The network is part of it since Node 25. */
export const canLock = () => process.allowedNodeEnvironmentFlags.has('--allow-net');

/**
 * `code` defines decode(payload), and maybe encode(value) and check(value). `cases` are { id, input }, the input being
 * JSON. `only` names the functions that may be called.
 * Gives { has, results: Map id -> { first, again, encoded, checked } }, or { broken, line } when the code does not even
 * load. Each answer is { value: JSON, steps }, { why, line, steps }, { isOver, steps } or { stopped: words }.
 */
export async function lockedRun(code, cases, { steps = STEPS, silence = SILENCE, only } = {}) {
  if (!canLock()) throw new Error('Code can only be checked with Node 25 or newer, which can keep it off the network');
  const key = `$${randomBytes(8).toString('hex')}`;
  let counted;
  try {
    counted = withSteps(code, `${key}()`);
  } catch (e) {
    return { broken: e.message };
  }
  const results = new Map();
  let left = cases;
  let has;
  while (left.length) {
    const job = JSON.stringify({ code: counted, key, limit: steps, cases: left, only });
    const { head, said, begun, ended } = await inside(job, silence);
    if (head?.broken) return { broken: head.broken, line: head.line };
    has ??= head?.has;
    for (const { id, ...r } of said) results.set(id, r);
    if (!ended) break;
    // Whoever ended the process is known. The others get a new one.
    if (!begun) return { broken: `The code ended its process while it was loaded: ${ended}` };
    results.set(begun.id, { [begun.begins === 'decode' ? 'first' : 'ends']: { stopped: ended, in: begun.begins } });
    left = left.filter(({ id }) => !results.has(id));
  }
  return { has: has ?? [], results };
}

function inside(job, silence) {
  const rights = ['--permission', `--allow-fs-read=${ROOM}`, '--disallow-code-generation-from-strings'];
  const flags = [...rights, `--max-old-space-size=${MEGABYTES}`, '--no-warnings'];
  const child = spawn(process.execPath, [...flags, ROOM], {
    cwd: os.tmpdir(),
    env: { TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const { promise, resolve } = Promise.withResolvers();
  const said = [];
  let [head, begun, ended, size] = [undefined, undefined, 'it ended by itself, perhaps for lack of memory', 0];
  let timer;
  const stop = (why) => {
    ended = why;
    child.kill();
  };
  const wait = (most = silence) => {
    clearTimeout(timer);
    timer = setTimeout(() => stop(`no answer within ${most / 1000} seconds`), most);
  };
  wait(SILENCE); // The process has to start first.
  readline.createInterface({ input: child.stdout }).on('line', (text) => {
    wait();
    size += text.length;
    if (size > LARGEST) return stop('its answers are too long');
    const line = JSON.parse(text);
    if (line.begins) begun = line;
    else if (line.done) ended = undefined;
    else if (line.id === undefined) head = line;
    else said.push(line);
    return undefined;
  });
  child.stdin.on('error', () => {}); // It ended before it had read everything.
  child.stdin.end(job);
  child.on('error', (e) => stop(e.message));
  child.on('close', () => {
    clearTimeout(timer);
    resolve({ head, said, begun, ended });
  });
  return promise;
}
