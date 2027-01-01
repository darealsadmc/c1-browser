// The C++ hook in the real V8. Needs `node scripts/build-v8-hook.js` first, which needs a Brave build; skipped without
// it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OpenTrace } from '../src/open-vm.js';
import { Shadow, stepsOf } from '../src/shadow.js';
import { answer, generate, referenceTrace, stage2Input } from '../bench/vm.js';
import { skip as noCore } from './built-core.js';
import { run, skip } from './hook.js';

const input = [...Buffer.from('fr|1798484265288|0.123|41.5')];
const kindOf = ({ recording }, kind) => recording.records.filter((r) => r.kind === kind).map((r) => r.fields);

// The VM carries out its program in JavaScript of this computer as well, and that says which instructions have to be
// in the trace of V8. What each of them does is judged in test/lift.test.js and test/decompile.test.js.
for (const [seed, dispatch, hideFetch] of [
  [1, 'table', false],
  [1, 'table', true],
  [77, 'table', true],
  [4096, 'table', false],
  [1, 'switch', false],
  [9, 'switch', false],
  [1, 'jump', false],
  [9, 'jump', false],
]) {
  const name = `seed ${seed}, ${dispatch}${hideFetch ? ', hidden fetch' : ''}`;
  test(`the trace has every instruction that a VM ran: ${name}`, { skip: skip || noCore }, async () => {
    const { script, truth } = generate({ seed, dispatch, hideFetch, worker: false });
    const source = `${script};solve([${input}])`;
    const [traced, bare] = [await run(source, true, null, ['--steps']), await run(source, false)];
    assert.equal(traced.result, String(answer(input)));
    assert.equal(bare.result, traced.result);
    assert.deepEqual(traced.recording.problems, []);
    const vm = await new OpenTrace(traced.recording.records).choose();
    const [one, two] = truth.stages;
    const first = referenceTrace(one, truth, input);
    const ran = [first, referenceTrace(two, truth, stage2Input(first.out))];
    assert.deepEqual(
      vm.inside(1).steps.map(([pc, opcode, run]) => [run, pc, truth.opcodes[opcode]]),
      ran.flatMap(({ steps }, run) => steps.map(({ pc, op }) => [run, pc, op])),
    );
  });
}
test('a function that never ran is told with its place', { skip }, async () => {
  const { script } = generate({ seed: 1, hideFetch: false, worker: false });
  const ran = await run(`${script};solve([${input}])`, true);
  const never = kindOf(ran, 'Coverage').filter((f) => f.count === 0);
  assert.deepEqual(
    never.map((f) => script.slice(f.function, f.end)),
    ['(){x=f();r[x]-=f()}'], // The only instruction that the program does not have
  );
});
test('a value that is read can be changed', { skip }, async () => {
  const source = 'var a=[5,6],s=a[0];for(var i=0;i<3;i++)s=s*10+a[1];s';
  const reads = kindOf(await run(source, true), 'PropertyLoad').filter((f) => typeof f.key === 'number');
  assert.deepEqual(
    reads.map((f) => f.value),
    [5, 6, 6, 6],
  );
  assert.equal((await run(source, true, { 2: 9 })).result, '5696');
});

test('a replay gives the same time and random numbers, traced or not', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-replay-')),
    file = path.join(dir, 'in.c1rec');
  const clocky = `var out=[];for(var i=0;i<5;i++){out.push(Date.now(),Math.random(),+new Date());for(var j=0;j<3e4;j++);}var m=new Map();out.push(Date().length);out.join()`;
  try {
    const live = await run(clocky, false, null, [`--record=${file}`]),
      again = await run(clocky, false);
    assert.notEqual(live.result, again.result);
    const replays = await Promise.all([
      run(clocky, false, null, [`--replay=${file}`]),
      run(clocky, true, null, [`--replay=${file}`]),
    ]);
    for (const r of replays) {
      assert.equal(r.result, live.result);
      assert.match(r.stdout, /replay exact/);
    }
    // A script that asks for more or less than was recorded is reported, not papered over.
    for (const other of [`Date.now();1`, `${clocky};Date.now()`])
      assert.match((await run(other, false, null, [`--replay=${file}`])).stdout, /replay differs/);
    const bad = fs.readFileSync(file);
    bad[60] ^= 1;
    fs.writeFileSync(file, bad);
    await assert.rejects(run(clocky, false, null, [`--replay=${file}`]), (e) => /damaged/.test(e.stdout));
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
test('the VM fed with live time and randomness replays to the same payload', { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-replay-')),
    file = path.join(dir, 'in.c1rec'),
    { script } = generate({ seed: 5, worker: false });
  const source = `${script};var t=['fr',Date.now(),Math.random()].join('|'),b=[];for(var i=0;i<t.length;i++)b.push(t.charCodeAt(i));solve(b).then(function(v){return t+'#'+v})`;
  try {
    const live = await run(source, false, null, [`--record=${file}`]),
      replay = await run(source, true, null, [`--replay=${file}`]);
    const [text, token] = live.result.split('#');
    assert.equal(token, String(answer([...Buffer.from(text)])));
    assert.equal(replay.result, live.result);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});

const HARD = {
  'errors in the middle of a read': `var n=0,o={get x(){throw 1},get y(){n++;return 7}},a=[o];for(var i=0;i<50;i++){try{a[0]['x'];n+=1000}catch(e){n+=o['y']}}n`,
  'recursion that throws and returns to the same depth': `function g(d,t){var a=[5];if(d===0){if(t)throw 2;return a[0]}return g(d-1,t)+a[0]}var s=0;for(var i=0;i<20;i++){try{s+=g(i%7,i%2)}catch(e){s+=a_(i)}}function a_(i){return [i][0]}s`,
  'generators and async code': `function*q(){var a=[1,2,3];for(var i=0;i<3;i++){var r=yield a[i];a[i]+=r}return a[2]}(async function(){var it=q(),s=it.next().value;for(var i=0;i<3;i++)s=s*10+it.next(i).value;await null;return s+[4][0]})()`,
  'functions too big for short operands': `eval('(function(){'+Array.from({length:400},function(_,i){return 'var v'+i+'=['+i+'];'}).join('')+'var s=0;'+Array.from({length:400},function(_,i){return 's+=v'+i+'[0]*'+(i+70000)+';v'+i+'[0]=s;'}).join('')+'return s+v399[0]})()')`,
  'every typed array conversion': `[Int8Array,Uint8Array,Uint8ClampedArray,Int16Array,Uint16Array,Int32Array,Uint32Array,Float32Array,Float64Array].map(function(T){var t=new T(1);return [300.5,-1,2.5,1e10,NaN,-0.1].map(function(v){var z=0;t[z]=v;return t[0]}).join()}).join('|')`,
  'garbage collection moving objects': `var keep=[],s=0;for(var i=0;i<3000;i++){var o=[i,[i]];if(i%50===0)keep.push(o);for(var j=0;j<20;j++)new Array(64).fill(j);s=(s+o[1][0])|0}for(var k=0;k<keep.length;k++)s=(s*31+keep[k][1][0])|0;s`,
  'spread, apply, switch and strings': `function f(){return arguments.length}var t='';for(var i=0;i<30;i++){switch(i%12){case 0:t+='a';break;case 1:t+='b';break;case 2:t+='c';break;case 3:t+='\\u4e2d';break;case 4:t+='e';break;case 5:t+='f';break;case 6:t+='g';break;default:t+=f(...[1,2,i])}}t+f.apply(null,[1,2])+t['length']+t[3].charCodeAt(0)`,
};
for (const [name, source] of Object.entries(HARD))
  test(`tracing changes nothing: ${name}`, { skip }, async () => {
    const [bare, traced] = await Promise.all([run(source, false), run(source, true)]);
    assert.ok(bare.result);
    assert.equal(traced.result, bare.result);
    assert.deepEqual(traced.recording.problems, []);
  });
test('stored values are recorded as the typed array keeps them', { skip }, async () => {
  const ran = await run(HARD['every typed array conversion'], true);
  // Each `t[z]=v` is followed by a read of `t[0]`: the recorded store must equal what was read back.
  const touches = ran.recording.records
    .filter(({ kind }) => /^Property(Load|Store)$/.test(kind))
    .map(({ kind, fields }) => ({ kind, ...fields }))
    .filter(({ key, value }) => key === 0 && typeof value === 'number');
  const pairs = touches.flatMap((store, n) => {
    const load = touches[n + 1];
    const isRead = store.kind === 'PropertyStore' && load?.kind === 'PropertyLoad' && load.object === store.object;
    return isRead ? [[store.value, load.value]] : [];
  });
  assert.ok(pairs.length >= 50, `${pairs.length} pairs, ${ran.result}`);
  for (const [a, b] of pairs) assert.ok(Object.is(a + 0, b + 0), `${a} ${b}`);
});
test('an object keeps its identity when garbage collection moves it', { skip }, async () => {
  const ran = await run(
    `var o=[7],p=[8],s=0;for(var i=0;i<400;i++){s+=o[0];s+=p[0];for(var j=0;j<60;j++)new Array(512).fill(j)}s`,
    true,
  );
  const loads = kindOf(ran, 'PropertyLoad').filter((f) => f.key === 0);
  const ids = (v) => new Set(loads.filter((f) => f.value === v).map((f) => f.object));
  assert.equal(loads.length, 800);
  assert.equal(ids(7).size, 1);
  assert.equal(ids(8).size, 1);
});

test('a function keeps its number though V8 moves everything around it', { skip }, async () => {
  const rounds = 20_000;
  const source = `(() => {
    let sum = 0;
    for (let i = 0; i < ${rounds}; i++) {
      // Each is a new object, and V8 gives it a place where another one was before the last clean-up.
      const f = [(x) => x + 1, (x) => x * 2, (x) => x ^ 3, (x) => x - 4][i % 4];
      sum = f(sum) % 1000 + new Array(200).fill(i).length;
    }
    return sum;
  })()`;
  const { recording, result } = await run(source, true, null, ['--steps']);
  const calls = new Map(); // Where the function begins in the script -> how often it ran
  const shadow = new Shadow(recording.records, {
    enter: ({ code }) => calls.set(code.start, (calls.get(code.start) ?? 0) + 1),
  });
  shadow.run(stepsOf(recording.records));
  assert.equal(shadow.odd, 0);
  assert.equal(result, (await run(source, false)).result);
  const small = [...calls].filter(([start]) => /^\(x\) =>/.test(source.slice(start)));
  assert.deepEqual(
    small.map(([, n]) => n),
    Array(4).fill(rounds / 4),
  );
});
