// What a VM did over all its steps, core/src/view/timeline.rs beside src/vm-desk.js: where its program stood, when each
// value was written, and which step was at the same address before and after.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { openVm } from '../src/open-vm.js';
import { RecordingReader } from '../src/recording.js';
import { Threads } from '../src/step-threads.js';
import { VmDesk } from '../src/vm-desk.js';
import { skip as noCore } from './core.js';
import { skip as noHook } from './hook.js';
import { LOOP, traceFile } from './vm-loop.js';
import { PROGRAMS, vm as windowVm } from './window-vm.js';

const skip = noHook || noCore;
const plain = (v) => JSON.parse(JSON.stringify(v, (_, x) => (ArrayBuffer.isView(x) ? [...x] : x)));

async function bothOf(t, script) {
  const bytes = fs.readFileSync(await traceFile(t, script));
  const desk = new VmDesk(async (question) => {
    const [what, , at] = question.split('/');
    if (what === 'state') return { parts: [{ number: 1, size: bytes.length }] };
    return new Uint8Array(bytes.subarray(Number(at), Number(at) + (1 << 20))).buffer;
  });
  const info = await desk.open({ dispatcher: 1 });
  const threads = new Threads([]);
  new RecordingReader().feed(bytes).forEach((record) => threads.take(record));
  const { core, about } = await openVm(threads.sorted()[0], { which: 1 });
  return { desk, info, core, about };
}
const byName = (rows) => rows.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));

const nested = caseNamed('functions/direct').load();
const SCRIPTS = {
  'a loop': LOOP,
  'functions of the program': nested.script(nested.seen),
  ...Object.fromEntries(
    Object.entries(PROGRAMS)
      .slice(0, 2)
      .map(([name, of]) => [name, windowVm(of, [48, 18])]),
  ),
};
for (const [name, script] of Object.entries(SCRIPTS))
  test(name, { skip, timeout: 300_000 }, async (t) => {
    const { desk, info, core, about } = await bothOf(t, script);
    const { steps } = info;
    assert.equal(about.score.steps, steps);
    assert.deepEqual(
      about.runs.map(({ parent, steps: n, first }) => [parent === null ? null : parent + 1, n, first]),
      info.runs.map(({ parent, steps: n, first }) => [parent, n, first ?? null]),
    );
    const parts = [
      [0, steps],
      [1, Math.min(4, steps)],
      [Math.floor(steps / 3), steps - 1],
    ].filter(([a, b]) => a < b);
    for (const [from, to] of parts)
      for (const wide of [1, 7, steps + 5])
        assert.deepEqual(core.ask('course', wide, from, to), plain(desk.course({ from, to, wide })));
    let written = 0;
    for (const slot of [...info.roles.map((role) => role.slot), '*'])
      for (const run of new Set([1, info.runs.length]))
        for (const [from, to] of parts) {
          const mine = plain(desk.cells({ slot, run, wide: 9, from, to }));
          const other = core.ask('cells', slot, run - 1, 9, from, to);
          assert.deepEqual({ ...other, rows: byName(other.rows) }, { ...mine, rows: byName(mine.rows) });
          written += mine.rows.length;
        }
    assert.ok(written > 0);
    for (let n = 0; n < steps; n += Math.ceil(steps / 40)) {
      const { address, top, before, after, to } = plain(desk.moment({ n }));
      const none = (at) => (at < 0 ? null : at);
      assert.deepEqual(core.ask('around', n), { top, before: none(before), after: none(after), to });
      assert.equal(core.ask('next at', address, n), desk.next({ address, n }).n);
    }
    assert.equal(core.ask('next at', -5, 2), 2);
    assert.throws(() => core.ask('around', steps), /no such step/);
    // How often one address followed another is a part of the drawn program.
    const { entry, followed } = core.ask('followed', 0);
    const tops = info.runs.filter((run) => run.parent === null).length;
    assert.equal(entry, desk.moment({ n: 0 }).address);
    const all = followed.reduce((sum, { n }) => sum + n, 0);
    if (tops === 1) assert.equal(all, steps - info.runs.length);
    for (const { from, to, n } of followed) assert.ok(n > 0 && Number.isFinite(from + to));
  });
