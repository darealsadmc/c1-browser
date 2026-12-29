// Reading what code did, and the code itself with its marks, without a browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { Site, shop } from './shop.js';

// Packed as sites do it: everything on one line.
const CODE = '/*! made by hand */function wide(){return screen.width}function both(){wide();return wide()}both();';
const place = (words, nth = 0) => {
  let from = -1;
  for (let n = 0; n <= nth; n++) from = CODE.indexOf(words, from + 1);
  return { line: 1, column: from + 1 };
};

function packed() {
  const site = new Site();
  const [script] = site.script('https://cdn.example/packed.js', CODE)(1);
  const frame = (...at) => ({ script: script.script, ...place(...at) });
  const calls = { wide: frame('wide()', 1), again: frame('wide()', 2), both: frame('both()', 1) };
  const names = [['wide', 'function wide', '}'], ['both', 'function both', '}both']]; // prettier-ignore
  for (const { line, column } of [frame('width'), calls.wide, calls.again]) {
    const name = names.findLast(([, start]) => CODE.indexOf(start) < column);
    const offset = CODE.indexOf(name[1]);
    site.add('FunctionSeen', { script: script.script, line, column, name: name[0], offset, end: CODE.indexOf(name[2], offset) + 1 }); // prettier-ignore
  }
  site.add('FunctionSeen', { script: script.script, ...place('both()', 1), name: '', offset: 0, end: CODE.length });
  site.read([frame('width'), calls.wide, calls.both], 'Screen', 'get width', 1920);
  site.read([frame('width'), calls.again, calls.both], 'Screen', 'get width', 1920, { count: 2 });
  return site.end();
}

test('packed code comes in lines with their places, and with what was recorded there', async (t) => {
  const { call, file } = desk(t);
  const recording = file('p.c1rec', packed());
  const all = await call('listing', { recording, script: 1 });
  const lines = all.code.text.split('\n').map((l) => l.split('\t'));
  assert.deepEqual(
    lines.map(([, text]) => text.trim()),
    [
      '/*! made by hand */',
      'function wide() {',
      'return screen.width',
      '}',
      'function both() {',
      'wide();',
      'return wide()',
      '}',
      'both();', // prettier-ignore
    ],
  );
  for (const [at, code] of lines) {
    const [line, column] = at.split(':').map(Number);
    const word = /^\W?\w*/.exec(code.trim())[0];
    assert.equal(line, 1);
    assert.equal(CODE.slice(column - 1, column - 1 + word.length), word);
  }
  const [read] = all.recorded.items;
  assert.deepEqual([read.at, read.events, read.at_least], [`1:${place('width').column}`, 2, 2]);
  assert.match(read.last.what, /Screen\.width -> 1920/);
  const called = all.calls.items.map((c) => [c.at, c.events, c.function.who.split(' ')[0]]);
  const spots = [place('wide()', 1), place('wide()', 2), place('both()', 1)].map((p) => `1:${p.column}`);
  assert.deepEqual(called, [[spots[0], 1, 'wide'], [spots[1], 1, 'wide'], [spots[2], 2, 'both']]); // prettier-ignore

  // The code behind an event begins with its function.
  const behind = await call('listing', { recording, event: read.last.event, lines: 4 });
  assert.match(behind.code.text, /^1:20\tfunction wide\(\)/);
  assert.equal(behind.here.at, read.at);
  const rest = await call('listing', { recording, script: 1, after: 7, lines: 1 });
  assert.match(rest.code.text, /^1:\d+\t\}$/);
  assert.equal(rest.more, 'after: 8');
  await assert.rejects(call('listing', { recording, script: 9 }), /No script 9/);
  await assert.rejects(call('listing', { recording }), /script or an event/);
});

test('the tree, the graph and the stacks hold the same steps', async (t) => {
  const { call, file } = desk(t);
  const recording = file('p.c1rec', packed());
  const tree = await call('execution', { recording, how: 'tree' });
  assert.deepEqual(
    tree.items.map((r) => [r.row, r.depth, /^(wide|both)?/.exec(r.who ?? '')[0]]),
    [
      [1, 0, ''],
      [2, 1, ''],
      [3, 2, 'both'],
      [4, 3, 'wide'],
      [5, 4, 'wide'],
      [6, 3, 'wide'],
      [7, 4, 'wide'], // prettier-ignore
    ],
  );
  const part = await call('execution', { recording, how: 'tree', row: 3, depth: 1, limit: 2 });
  assert.deepEqual([part.items.map((r) => r.row), part.total, part.more], [[3, 4], 3, 'after: 2']);
  const graph = await call('execution', { recording, how: 'graph' });
  const wide = graph.items.find((n) => n.who.startsWith('wide'));
  const both = graph.items.find((n) => n.who.startsWith('both'));
  assert.deepEqual([wide.own, wide.events, both.own, both.events], [2, 2, 0, 2]);
  assert.deepEqual(both.calls.items.map((c) => [c.row, c.events, c.at.length]), [[wide.row, 2, 2]]); // prettier-ignore
  const stacks = await call('execution', { recording, how: 'stacks' });
  assert.deepEqual(stacks.items.map((s) => [s.events, s.apis, s.stack.items.length]), [[1, ['Screen.width'], 3], [1, ['Screen.width'], 3]]); // prettier-ignore
  await assert.rejects(call('execution', { recording, how: 'graph', row: 1 }), /for the tree/);
});

test('code compiled again is one group, with what changes in it', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const site = new Site();
  const code = (key, n) => `var ${CANARY}=load("${key}");${CANARY}(${n},"${'-'.repeat(500)}")`;
  site.script('https://cdn.example/other.js', 'let one = 1');
  for (const n of [10, 11, 11]) site.script('', code(`key ${n}`, n), { type: 1 });
  const recording = file('v.c1rec', site.end());
  const all = await call('variants', { recording });
  assert.deepEqual(all.items.map((r) => [r.script, r.times, r.texts]), [[2, 3, 2]]); // prettier-ignore
  const one = await call('variants', { recording, script: 4 });
  assert.deepEqual([one.scripts, one.compared], [[2, 3, 4], [2, 3]]); // prettier-ignore
  assert.deepEqual(one.items.map((r) => [r.token, r.data.values]), [['string', ['"key 10"', '"key 11"']], ['number', ['10', '11']]]); // prettier-ignore
  assert.deepEqual([...unknownFields(all), ...unknownFields(one)], []);
  await assert.rejects(call('variants', { recording, script: 9 }), /No script 9/);
});

test('for a model everything a page wrote is marked, and comments stand apart from the code', async (t) => {
  const { call, file } = desk(t, { typed: true, mask: true });
  const recording = file('shop.c1rec', shop({ words: CANARY }));
  const answers = [await call('listing', { recording, script: 1 })];
  for (const how of ['tree', 'graph', 'stacks']) answers.push(await call('execution', { recording, how }));
  for (const answer of answers) {
    assert.deepEqual(outside(answer).filter((s) => s.includes(CANARY)), []); // prettier-ignore
    assert.deepEqual(unknownFields(answer), []);
  }
  const [{ code, comments }] = answers;
  assert.ok(!code.text.includes(CANARY));
  assert.ok(comments.items[0].text.includes(CANARY));
  assert.ok(JSON.stringify(answers).includes(CANARY));
});
