// What a VM did over all its steps, core/src/view/timeline.rs: where its program stood, when each value was written,
// and which step was at the same address before and after. Each answer is worked out here again from the single steps.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { OpenTrace } from '../src/open-vm.js';
import { RecordingReader } from '../src/recording.js';
import { Threads } from '../src/step-threads.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { LOOP, traceFile } from './vm-loop.js';
import { PROGRAMS, vm as windowVm } from './window-vm.js';

const skip = noHook || noCore;
async function opened(t, script) {
  const threads = new Threads([]);
  new RecordingReader().feed(fs.readFileSync(await traceFile(t, script))).forEach((record) => threads.take(record));
  return new OpenTrace(threads.sorted()[0]).choose({ which: 1 });
}

// The lowest and the highest place of an address in each column
function courseOf(addresses, { from, to, wide }) {
  const order = [...new Set(addresses)].sort((a, b) => a - b);
  const columns = Math.min(wide, to - from);
  const all = Array.from({ length: columns }, () => []);
  for (let n = from; n < to; n++)
    all[Math.floor(((n - from) * columns) / (to - from))].push(order.indexOf(addresses[n]));
  const size = order.length;
  return { from, to, size, low: all.map((x) => Math.min(...x)), high: all.map((x) => Math.max(...x)) };
}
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
    const vm = await opened(t, script);
    const { runs, score } = vm.about;
    const { steps } = score;
    const all = Array.from({ length: steps }, (_, n) => vm.ask('step', n));
    const addresses = all.map((step) => step.address);
    const runOf = all.map((step) => step.run - 1);
    assert.deepEqual(
      runs.map(({ steps: n, first }) => [n, first]),
      runs.map((_, run) => [runOf.filter((one) => one === run).length, runOf.indexOf(run)]),
    );
    const parts = [
      [0, steps],
      [1, Math.min(4, steps)],
      [Math.floor(steps / 3), steps - 1],
    ].filter(([a, b]) => a < b);
    for (const [from, to] of parts)
      for (const wide of [1, 7, steps + 5])
        assert.deepEqual(vm.ask('course', wide, from, to), courseOf(addresses, { from, to, wide }));

    let written = 0;
    for (const { slot } of vm.meta.roles)
      for (const [from, to] of parts)
        for (const row of vm.ask('cells', slot, 0, 9, from, to).rows) {
          const { history } = vm.ask('value', row.slot, steps - 1, 0, 1e6);
          const writers = history.map((write) => write.step);
          const column = (n) => Math.floor(((n - from) * 9) / (to - from));
          const inside = writers.filter((n) => n >= from && n < to).map(column);
          assert.deepEqual(row.parts, [...new Set(inside)], row.name);
          assert.deepEqual(
            [row.writes, row.begin, row.end],
            [writers.length, writers[0] ?? null, writers.at(-1) ?? null],
          );
          assert.equal(row.value, history.at(-1)?.value ?? row.value);
          written += writers.length;
        }
    assert.ok(written > 0);

    const topOf = (run) => (runs[run].parent === null ? run : topOf(runs[run].parent));
    const at = (n, address) => runOf[n] !== undefined && addresses[n] === address;
    for (let n = 0; n < steps; n += Math.ceil(steps / 40)) {
      const { top, before, after, to } = vm.ask('around', n);
      assert.equal(top, topOf(runOf[n]) + 1);
      for (const near of [before, after]) assert.ok(near === null || at(near, addresses[n]));
      assert.ok((before ?? -1) < n && (after ?? steps) > n);
      if (runs.length === 1) {
        assert.equal(before ?? -1, addresses.lastIndexOf(addresses[n], n - 1 < 0 ? -steps - 1 : n - 1));
        assert.equal(after ?? -1, addresses.indexOf(addresses[n], n + 1));
        assert.equal(to, addresses[n + 1] ?? null);
      }
      const later = addresses.indexOf(addresses[n], n + 1);
      assert.equal(vm.ask('next at', addresses[n], n), later < 0 ? addresses.indexOf(addresses[n]) : later);
    }
    assert.equal(vm.ask('next at', -5, 2), 2);
    assert.throws(() => vm.ask('around', steps), /no such step/);
  });
