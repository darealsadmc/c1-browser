// Whether the code around a VM sent what the VM gave it: core/src/taint/around.rs beside src/sent-by-caller.js.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { programOf, skip } from './core.js';
import { NUMBER, other, sending, vm } from './sending-programs.js';
import { browserVms, page } from '../bench/browser-vms.js';
import { compile } from '../bench/compile.js';
import { wholeQuestion } from '../src/core.js';
import { lift } from '../src/lift.js';
import { sentByCaller } from '../src/sent-by-caller.js';
import { stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';

/** What Rust says of a trace, and what src/sent-by-caller.js says: [mine, other]. `sends`: one name */
function both(records, { sends, stops } = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-around-'));
  try {
    const [question, steps, lines] = ['question', 'steps', 'lines'].map((name) => path.join(folder, name));
    writeFileSync(question, wholeQuestion(records));
    writeFileSync(steps, stepsOf(records));
    writeFileSync(lines, JSON.stringify({ question, steps, sends: sends && [sends], stops }));
    const out = execFileSync(programOf('c1-compare'), ['around', lines], { encoding: 'utf8' });
    const leaves = sends && new RegExp(`^${sends.replaceAll('.', '\\.')}$`);
    return [sentByCaller(lift(records), records, { leaves }), JSON.parse(out)];
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const SENT = [{ to: 'Symbol.for', argument: 0, path: [], isSure: true }];
test('what the code around it sends', { skip }, async () => {
  const inside = vm(NUMBER.replace('return h', "Symbol.for('v' + h); return 0"));
  const all = [
    ...Object.entries(sending).map(([name, source]) => [name, source, SENT]),
    ...Object.entries(other).map(([name, source]) => [name, source, []]),
    ['what the VM hands out itself', inside, []],
    ['two fields of one object', `const got = ${vm(NUMBER)}; Symbol.for({ a: got, b: 1, c: [got] });`, 2],
    ['the same place twice', `const got = ${vm(NUMBER)}; for (const c of 'ab') Symbol.for(c + got);`, SENT],
  ];
  for (const [name, source, sent] of all) {
    const [mine, found] = both((await traceOf(source))[0], { sends: 'Symbol.for' });
    assert.deepEqual(found, mine, name);
    if (typeof sent === 'number') assert.equal(found.sent.length, sent, name);
    else assert.deepEqual(found, { sent, kept: [] }, name);
  }
});

test('a walk that was stopped says so', { skip }, async () => {
  const [records] = await traceOf(sending['a number']);
  const [, found] = both(records, { sends: 'Symbol.for', stops: true });
  assert.deepEqual(found, { sent: [], kept: [], ended: 'it was stopped' });
});

// VMs that read the browser, and code around them that sends what they gave or drops it
const WAYS = {
  'in JSON': 'Symbol.for(JSON.stringify({ t: got, n: 1 }));',
  'in an object': 'Symbol.for({ t: got, n: [navigator.userAgent, got] });',
  nowhere: "Symbol.for(navigator.userAgent + 'nothing of it');",
};
test('programs that read the browser', { skip }, async () => {
  let count = 0;
  for (const [name, { code, args = [7] }] of Object.entries(browserVms)) {
    const source = compile(code, { seed: 3 }).source(args);
    for (const [way, does] of Object.entries(WAYS)) {
      const script = `${page}const got = (0, eval)(${JSON.stringify(source)}); ${does}`;
      const [records] = await traceOf(script);
      const [mine, found] = both(records, { sends: 'Symbol.for' });
      assert.deepEqual(found, mine, `${name}, ${way}`);
      count += found.sent.length;
    }
  }
  assert.ok(count > 0, 'nothing was sent');
});
