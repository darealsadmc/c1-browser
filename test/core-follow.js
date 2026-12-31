// What core/src/taint answers about a trace, and that answer beside the one of src/taint.js.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writer, writeCode, writeLongTexts } from '../src/core.js';
import { stepsOf } from '../src/shadow.js';
import { programOf } from './core.js';

const byName = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

function questionOf(records, asked = [], most = 0) {
  const to = new Writer();
  writeCode(to, records);
  writeLongTexts(to, records);
  to.number(most, asked.length, ...asked);
  to.bytes(stepsOf(records));
  return to.all();
}
export function fromCore(records, asked, most) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-follow-'));
  try {
    const [question, lines] = ['question', 'lines'].map((name) => path.join(folder, name));
    writeFileSync(question, questionOf(records, asked, most));
    writeFileSync(lines, JSON.stringify({ part: 'follow', do: [], file: question }));
    const out = execFileSync(programOf('c1-compare'), ['taint', lines], { encoding: 'utf8', maxBuffer: 1 << 29 });
    return JSON.parse(out);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
/** Both answers with the sources in the order of their names */
export function told({ handed, read, calls, steps, stopped, odd }) {
  return {
    handed: handed.map(({ pieces, isBytes = false, ...one }) => ({
      ...one,
      isBytes,
      pieces: pieces.map(({ text, from, steps: between = null }) => ({
        text,
        from: [...from].sort(byName),
        steps: between && [...between],
      })),
    })),
    read: [...read].map(([name, at]) => [name, [...at].sort((a, b) => a - b)]).sort(byName),
    calls,
    steps,
    stopped,
    odd,
  };
}
