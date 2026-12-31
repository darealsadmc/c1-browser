// The C++ hook in the real V8. Needs `node scripts/build-v8-hook.js` first, which needs a Brave build; skipped without
// it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Shadow, stepsOf } from '../src/shadow.js';
import { answer, generate, referenceTrace, stage2Input } from '../bench/vm.js';
import { run, skip } from './hook.js';
import { codeMap, eventsFrom } from '../src/trace.js';
import { testOpcode } from '../src/oracle.js';
import { check, findDispatch, guestSteps, opcodeTable } from '../src/recover.js';

const inputs = ['fr|1798484265288|0.123|41.5', 'en-US|99|x'].map((s) => [...Buffer.from(s)]);

for (const [seed, hideFetch] of [
  [1, false],
  [1, true],
  [77, true],
  [4096, false],
])
  test(`real V8 trace recovers the VM: seed ${seed}, ${hideFetch ? 'hidden' : 'plain'} fetch`, { skip }, async () => {
    const { script, truth } = generate({ seed, hideFetch, worker: false }),
      source = (i) => `${script};solve([${i}])`;
    const [seen, unseen, bare] = await Promise.all([
      run(source(inputs[0]), true),
      run(source(inputs[1]), true),
      run(source(inputs[0]), false),
    ]);
    assert.equal(seen.result, String(answer(inputs[0])));
    assert.equal(bare.result, seen.result);
    assert.deepEqual(seen.recording.problems, []);
    const [a, b] = [seen, unseen].map((r) => eventsFrom(r.recording)),
      [tag] = findDispatch(a),
      steps = guestSteps(a, tag);
    const one = referenceTrace(truth.stages[0], truth, inputs[0]),
      two = referenceTrace(truth.stages[1], truth, stage2Input(one.out));
    assert.deepEqual(
      steps.map((s) => [s.pc, truth.opcodes[s.op]]),
      [...one.steps, ...two.steps].map((s) => [s.pc, s.op]),
    );
    assert.equal(steps.find((s) => s.fresh).pc, truth.stages[1].fresh[0]);
    const table = opcodeTable(steps),
      got = Object.fromEntries([...table].map(([op, t]) => [truth.opcodes[op], t.meanings.map((m) => m.text)]));
    for (const [op, text] of Object.entries({
      LOADK: 'imm32@1',
      LEN: 'in0',
      INPUT: 'in1',
      XOR: 'xor(in0, in1)',
      MUL: 'mul(in0, in1)',
      ROTL: 'rotl(in0, imm8@1)',
      ADD: 'add(in0, in1)',
      LT: 'lt(in0, in1)',
      JNZ: 'jump to imm16@1 if in0',
      OUT: 'calls push',
      UNLOCK: 'rewrites its own code: xor imm8@4',
      SHR: 'shr(in0, imm8@2)',
    }))
      assert.ok(got[op].includes(text), `${op}: ${got[op]}`);
    assert.equal(check(table, guestSteps(b, tag)).refuted, 0);
    // The one handler that never ran shows up in the code map, with its source.
    const never = codeMap(seen.recording)
      .filter((f) => f.entries === 0)
      .map((f) => script.slice(f.start, f.end));
    assert.deepEqual(never, ['(){x=f();r[x]-=f()}']);
  });

for (const [seed, dispatch] of [
  [1, 'switch'],
  [9, 'switch'],
  [1, 'jump'],
  [9, 'jump'],
])
  test(`real V8 trace recovers a switch VM: seed ${seed}, ${dispatch}`, { skip }, async () => {
    const { script, truth } = generate({ seed, dispatch, worker: false }),
      { result, recording } = await run(`${script};solve([${inputs[0]}])`, true);
    assert.equal(result, String(answer(inputs[0])));
    const events = eventsFrom(recording),
      [tag] = findDispatch(events),
      steps = guestSteps(events, tag);
    const one = referenceTrace(truth.stages[0], truth, inputs[0]),
      two = referenceTrace(truth.stages[1], truth, stage2Input(one.out));
    assert.deepEqual(
      steps.map((s) => [s.pc, truth.opcodes[s.op]]),
      [...one.steps, ...two.steps].map((s) => [s.pc, s.op]),
    );
    const got = Object.fromEntries(
      [...opcodeTable(steps)].map(([op, t]) => [truth.opcodes[op], t.meanings.map((m) => m.text)]),
    );
    for (const [op, text] of Object.entries({
      LOADK: 'imm32@1',
      XOR: 'xor(in0, in1)',
      MUL: 'mul(in0, in1)',
      ROTL: 'rotl(in0, imm8@1)',
      JNZ: 'jump to imm16@1 if in0',
      OUT: 'calls push',
      UNLOCK: 'rewrites its own code: xor imm8@4',
    }))
      assert.ok(got[op].includes(text), `${op}: ${got[op]}`);
  });

for (const [seed, dispatch] of [
  [1, 'table'],
  [9, 'switch'],
  [9, 'jump'],
])
  test(`the oracle settles what watching could not: seed ${seed}, ${dispatch}`, { skip }, async () => {
    const { script, truth } = generate({ seed, dispatch, worker: false }),
      source = `${script};solve([${inputs[0]}])`;
    const events = eventsFrom((await run(source, true)).recording),
      [tag] = findDispatch(events),
      steps = guestSteps(events, tag);
    const experiment = async (change) => guestSteps(eventsFrom((await run(source, true, change)).recording), tag),
      got = {};
    for (const [op, entry] of opcodeTable(steps))
      got[truth.opcodes[op]] = { entry, ...(await testOpcode(entry, steps, experiment, { cases: 5 })) };
    for (const [op, text] of Object.entries({
      LEN: 'in0',
      INPUT: 'in1',
      XOR: 'xor(in0, in1)',
      MUL: 'mul(in0, in1)',
      ROTL: 'rotl(in0, imm8@1)',
      ADD: 'add(in0, in1)',
      LT: 'lt(in0, in1)',
      JNZ: 'jump to imm16@1 if in0',
      UNLOCK: 'rewrites its own code: xor imm8@4',
      SHR: 'shr(in0, imm8@2)',
    })) {
      assert.deepEqual(
        got[op].left.map((m) => m.text),
        [text],
        op,
      );
      assert.match(got[op].verdict, /^passed [1-5] cases$/, op);
    }
    assert.ok(got.LOADK.left.some((m) => m.text === 'imm32@1'));
    assert.ok(got.LOADK.same);
    assert.equal(got.HALT.verdict, 'untested');
    // A wrong explanation that happens to fit nothing it is tested on must be refuted.
    const { entry } = got.XOR,
      wrong = {
        ...entry,
        meanings: [
          {
            text: 'or(in0, in1)',
            run: (x) => (x.in0 | x.in1) >>> 0,
            check: (s) => (s.atoms.in0 | s.atoms.in1) >>> 0 === s.store?.value,
          },
        ],
      };
    assert.equal((await testOpcode(wrong, steps, experiment)).verdict, 'refuted');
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
  const { result, recording } = await run(HARD['every typed array conversion'], true);
  // Each `t[z]=v` is followed by a read of `t[0]`: the recorded store must equal what was read back.
  const events = eventsFrom(recording).filter((e) => e.key === 0 && typeof e.value === 'number'),
    pairs = [];
  events.forEach((e, i) => {
    const n = events[i + 1];
    if (e.t === 'store' && n?.t === 'load' && n.obj === e.obj) pairs.push([e.value, n.value]);
  });
  assert.ok(pairs.length >= 50, `${pairs.length} pairs, ${result}`);
  for (const [a, b] of pairs) assert.ok(Object.is(a + 0, b + 0), `${a} ${b}`);
});
test('an object keeps its identity when garbage collection moves it', { skip }, async () => {
  const { recording } = await run(
    `var o=[7],p=[8],s=0;for(var i=0;i<400;i++){s+=o[0];s+=p[0];for(var j=0;j<60;j++)new Array(512).fill(j)}s`,
    true,
  );
  const loads = eventsFrom(recording).filter((e) => e.t === 'load' && e.key === 0),
    ids = (v) => new Set(loads.filter((e) => e.value === v).map((e) => e.obj));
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
