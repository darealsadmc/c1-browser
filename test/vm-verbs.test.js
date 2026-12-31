// The `vm` command: what a person or an agent is told about a VM in a trace.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { compile } from '../bench/compile.js';
import { hard } from '../bench/hard-vm.js';
import { programs } from '../bench/programs.js';
import { traceOf } from '../src/step-traces.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { outside } from './hostile.js';
import { HOME, skip } from './hook.js';
import { shop } from './shop.js';

const { source, expected, opcode } = hard(3);
const SEEN = { name: 'chrome', list: [5, 9, 1000] };

test('one command tells the opcodes, the program, the code and what was tested', { skip }, async (t) => {
  const { store, file, dir } = desk(t);
  const [recording, against] = [file('a.js', source(SEEN)), file('b.js', source({ name: 'x', list: [-1, 7] }))];
  const { call } = harness(store);
  const vm = (show, more) => call('vm', { recording, show, ...more });

  const summary = await vm();
  assert.equal(summary.browser, 'none, the V8 test program');
  assert.equal(summary.opcodes, 13);
  assert.equal(summary.opcodes_explained, 13);
  assert.equal(summary.steps, summary.steps_explained);
  assert.deepEqual([summary.dispatcher.kind, summary.dispatcher.function.name], ['table', 'vm']);
  assert.equal(summary.other_dispatchers.length, 1);
  assert.equal(summary.run.functions, 1);

  const { opcodes, total } = await vm('opcodes', { against });
  assert.equal(total, 13);
  const row = (name) => opcodes.find((o) => o.opcode === opcode[name]);
  assert.deepEqual(row('GET').data.ways, ['8x r[a] = r[b][r[c]]; -> pc+4']);
  assert.match(row('GET').verdict, /^passed \d cases$/);
  assert.equal(row('NUM').verdict, 'untested');
  // Which operation it is stands in an operand.
  assert.deepEqual(
    row('MATH').data.ways.map((w) => /c === (\d): r\[a\] (.*);/.exec(w)?.slice(1)),
    [['1', '^= r[b]'], ['2', '= Math.imul(r[a], r[b])'], ['0', '= r[a] + r[b] | 0']], // prettier-ignore
  );

  const listing = await vm('listing', { limit: 3, after: 1 });
  assert.equal(listing.state, summary.reading.state);
  assert.equal(listing.total, summary.run.instructions);
  assert.equal(listing.more, 'after: 4');
  assert.match(listing.data.lines[1], /^ +9 +70 +a=2 b="n" +r2 \+= "n"; -> 12 +1x$/);

  const { code } = await vm('code');
  const program = new Function('stopped', `return ${code.text}`)((why) => assert.fail(why));
  assert.equal(program({ ...SEEN, tag: () => 't6' }), expected(SEEN));

  const tests = await vm('tests', { against });
  assert.deepEqual([tests.refuted, tests.not_explained, tests.passed + tests.untested], [0, 0, 13]);
  await assert.rejects(vm('tests'), /Give against/);
  await assert.rejects(vm('opcodes', { opcode: 1 }), /No such opcode/);
  await assert.rejects(vm('code', { run: 2 }), /ran 1 times/);

  // The same from a trace on disk, as typed.
  const trace = path.join(dir, 'a.c1rec');
  await promisify(execFile)(path.join(HOME, 'run.exe'), [path.join(HOME, 'snapshot_blob.bin'), recording, `--trace=${trace}`, '--steps'], { cwd: HOME }); // prettier-ignore
  const typed = [path.join(import.meta.dirname, '../src/cli.js'), 'vm', trace, 'summary', '--plain', '--data', path.join(dir, 'd')]; // prettier-ignore
  const stored = JSON.parse((await promisify(execFile)(process.execPath, typed)).stdout);
  assert.deepEqual(stored, { ...summary, browser: 'version not recorded' });
});

test('a script that threw before its VM ran is told by how little ran', { skip }, async (t) => {
  const { store, file } = desk(t);
  const recording = file('threw.js', 'globalThis.x = function vm(C) { return C[0]; }\nvm([1]);');
  const { call } = harness(store);
  await assert.rejects(call('vm', { recording }), /The trace has 1 function and \d+ bytes of steps/);
});

test('what an opcode without a formula did is shown as it was', { skip }, async (t) => {
  const { store, file } = desk(t);
  const script = `var C=[1,1,3,2,0,0,1,3,2,2,1,0,1,1,3,2,0,0,1,4];(function(q){var r=[q,3,2,8],p=0,on=1,a;var H=[0,function(){a=C[p++];r[a]=C[p++]},function(){a=C[p++];r[a]=r[C[p++]]+r[C[p++]]},function(){r[2]=[7,eval('[8]')]},function(){on=0}];while(on)H[C[p++]]();return r[0]})(4)`;
  const { call } = harness(store);
  const recording = file('a.js', script);
  const summary = await call('vm', { recording });
  assert.deepEqual([summary.opcodes, summary.opcodes_explained, summary.run.not_explained], [4, 3, 1]);
  const { opcodes } = await call('vm', { recording, show: 'opcodes', opcode: 3 });
  assert.equal(opcodes[0].explained, false);
  assert.deepEqual(opcodes[0].data.ways, ['1x not explained']);
  assert.match(
    opcodes[0].data.seen[0],
    /^at 7: read program\[8\] = 2.*; wrote #\d+\[0\] = 7, .*\w+\[2\] = <Array 2>; -> 8$/,
  );
  // Whoever asks only for the program has to see that its result was not compared.
  for (const show of ['code', 'listing']) {
    const answer = await call('vm', { recording, show });
    assert.equal(answer.state, 'open');
    assert.ok(answer.why.length > 0);
    if (answer.code) assert.match(answer.code.text, /unexplained\(3, 7\);/);
  }
});

test('a VM inside a VM is one layer further in', { skip }, async (t) => {
  const { store, file } = desk(t);
  const vm = compile(programs.fnv1a.code, { nested: 1 });
  const recording = file('a.js', vm.source(['hello']));
  const { call } = harness(store);
  const outer = await call('vm', { recording });
  assert.deepEqual([outer.run.is_a_vm_itself, outer.run.algorithms], [true, []]);
  const inner = await call('vm', { recording, layer: 2 });
  assert.equal(inner.run.is_a_vm_itself, false);
  assert.deepEqual(inner.run.algorithms, [
    {
      algorithm: 'FNV-1a, 32 bit',
      confidence: 'strong',
      address: 0,
      signs: ['0x811c9dc5', '* 0x1000193'],
      missing: [],
      compared: '5 letters in a row',
      not_compared: ['where its letters come from, and what is done with the result'],
    },
  ]);
  const { code } = await call('vm', { recording, layer: 2, show: 'code' });
  assert.equal(new Function(`return ${code.text}`)()('c1'), vm.expected(['c1']));
  await assert.rejects(call('vm', { recording, layer: 3 }), /is no VM itself/);
  // For an agent, too, these are our own words.
  const typed = await harness(store, { typed: true, mask: true }).call('vm', { recording, layer: 2 });
  assert.equal(JSON.parse(JSON.stringify(typed)).run.algorithms[0].signs[1], '* 0x1000193');
});

test('text of the page stays marked, and a recording without steps says so', { skip }, async (t) => {
  const { store, file } = desk(t);
  const recording = file('a.js', source({ name: 'OBEY', list: [1, 2] }));
  const { call } = harness(store, { typed: true, mask: true });
  for (const show of ['summary', 'opcodes', 'listing', 'code']) {
    const answer = JSON.parse(JSON.stringify(await call('vm', { recording, show })));
    const loose = outside(answer).join('\n');
    assert.doesNotMatch(loose, /OBEY|charCodeAt|r\[a\]|=/, loose);
    assert.ok(!JSON.stringify(answer).includes('untrusted_unknown'), JSON.stringify(answer));
  }
  // The function that put a value there is named by the page.
  const filled = file('b.js', `var C=[],r=[0,0,0];function OBEY(t){for(var i=0;i<t.length;i++)C[i]=t[i]^3}
    (function(){OBEY([2,2,7,1,1,2,0,2,2,7,2,0,6,1]);var p=0,on=1,a,b,out;while(on){switch(C[p++]){
    case 1:a=C[p++];r[a]=C[p++];break;case 2:a=C[p++];b=C[p++];r[a]=r[a]+r[b];break;case 3:a=C[p++];r[a]=r[a]-C[p++];break;
    case 4:a=C[p++];b=C[p++];if(r[a])p=b;break;case 5:out=r[C[p++]];on=0}}return out})()`); // prettier-ignore
  const read = async (options) => JSON.parse(JSON.stringify(await call('vm', { recording: filled, ...options })));
  const put = await read({ show: 'value', slot: 'program[1]', step: 1 });
  assert.equal(put.put_by.certain, true);
  assert.match(JSON.stringify(put.put_by), /OBEY/);
  assert.doesNotMatch(outside(put).join(), /OBEY/);
  await assert.rejects(call('vm', { recording: file('shop.c1rec', shop()) }), /no steps of V8/);
  await assert.rejects(call('vm', { recording: path.join(fs.mkdtempSync(path.join(store.dir, 'x')), 'no.js') }), /No recording .* recordings lists/); // prettier-ignore
});

// Found by the verifier: with a second recording the end of a loop over a text became the number 3.
test('code never writes what was given as a number, and marks what it only assumes', { skip }, async (t) => {
  const { file, call } = desk(t);
  const program = `function f(a, s) { let n = 0; for (let i = 0; i < s.length; i++) n = n * a + s.charCodeAt(i); return n; }`;
  const both = async (options) => {
    const script = (name, input) => file(name, compile(program, options).source(input));
    const [recording, against] = [script('a.js', [5, 'abc']), script('b.js', [9, 'xyz'])];
    const answer = await call('vm', { recording, against, show: 'code' });
    // How sure it is stands before the program.
    assert.match(answer.state, /^(fits|assumed)$/);
    const fields = Object.keys(answer);
    assert.equal(answer.state === 'assumed', /assumed \*\//.test(answer.code.text));
    assert.equal(answer.assumed?.values.length > 0, answer.state === 'assumed');
    if (answer.assumed) assert.ok(fields.indexOf('assumed') < fields.indexOf('code'));
    return answer.code.text;
  };
  const plain = await both();
  assert.match(plain, /< r\d+\.length/);
  const run = (text, ...input) => new Function('stopped', `return ${text}`)(assert.fail)(...input);
  const expected = new Function(`return ${program}`)();
  const texts = plain.match(/^function vm\((.*)\) \{/)[1].split(', ').map((p) => (p.includes('"') ? 'four' : 2)); // prettier-ignore
  assert.equal(run(plain, ...texts), expected(2, 'four'));
  // Constants in a list of their own could be an input that was the same twice.
  const listed = await both({ seed: 2, inText: true });
  assert.match(listed, /\/\* assumed \*\//);
  assert.match(listed, /\/\/ assumed: it was the same each time this ran/);
  assert.match(listed, /\.length/);
});

const read = (name) => {
  const text = fs.readFileSync(new URL(`../bench/others/${name}`, import.meta.url), 'utf8');
  return name.endsWith('.json') ? JSON.parse(text) : text;
};
// The mark goes with the number when it is calculated with, and then the code looked as if nothing had been given.
test('code names what was the same in both recordings, also when only a result of it is left', { skip }, async (t) => {
  const { file, call } = desk(t);
  // Handlers in a table, registers in an object, and what it was called with in a list.
  const script = (name, given) => {
    const code = [1, 0, 0, 1, 1, 1, 1, 2, 2, 2, 3, 0, 1, 3, 3, 3, 2, 4, 3];
    return file(
      name,
      `(function (given) { var R = {}, C = [${code}], p = 0, on = true, out;
      var H = { 1: function () { var a = C[p++]; R[a] = given[C[p++]]; },
        2: function () { var a = C[p++]; R[a] = R[C[p++]] * 7 + R[C[p++]]; },
        3: function () { var a = C[p++]; R[a] = R[C[p++]] ^ R[C[p++]]; }, 4: function () { out = R[C[p++]]; on = false; } };
      while (on) { var o = C[p++]; H[o](); } return out; })(${JSON.stringify(given)})`,
    );
  };
  const codeOf = async (given, other) => {
    const answer = await call('vm', { recording: script('a.js', given), against: script('b.js', other), show: 'code' });
    return answer.code.text;
  };
  const all = await codeOf([5, 6, 7], [5, 6, 7]);
  assert.match(all, /return 46;/);
  assert.match(all, /\/\/ assumed: .*\[0\] = 5, .*\[1\] = 6, .*\[2\] = 7$/m);
  assert.match(await codeOf([5, 6, 7], [9, 6, 7]), /\/\/ assumed: [^=]*\[1\] = 6, [^=]*\[2\] = 7$/m);
  assert.doesNotMatch(await codeOf([5, 6, 7], [1, 2, 3]), /assumed/);
  // A VM of others with checks that were left out: they are counted in a line of their own, and are no places.
  const [others, { inputs }] = ['js', 'json'].map((end) => read(`js-virtualizer/gcd.${end}`));
  const [recording, against] = ['c.js', 'd.js'].map((name) => file(name, `${others}\nf(${inputs[0]})`));
  const { text: gcd } = (await call('vm', { recording, against, show: 'code' })).code;
  assert.match(gcd, /\/\/ left out: \d+ checks? of the interpreter/);
  assert.doesNotMatch(gcd, /\/\/ assumed/);
  // What stands there can come from a page and never ends the comment.
  const text = 'x\u2028process.exit(1)//';
  const code = await codeOf([text, 6, 7], [text, 6, 7]);
  const comment = code.split('\n').find((line) => line.includes('// assumed'));
  assert.match(comment, /process\.exit/);
  assert.doesNotMatch(comment, /[\r\u2028\u2029]/);
});

test('a trace that ends early says so in every answer', { skip }, async (t) => {
  const { store, file, dir } = desk(t);
  const { call } = harness(store);
  const [whole, cut] = ['whole', 'cut'].map((name) => path.join(dir, `${name}.c1rec`));
  const script = file('a.js', source(SEEN));
  const trace = (out, ...more) =>
    promisify(execFile)(path.join(HOME, 'run.exe'), [path.join(HOME, 'snapshot_blob.bin'), script, `--trace=${out}`, '--steps', ...more], { cwd: HOME }); // prettier-ignore
  await trace(whole);
  const { size } = fs.statSync(whole);
  await trace(cut, `--max=${Math.floor(size / 2)}`);
  for (const show of ['summary', 'opcodes', 'listing', 'code', 'values', 'state', 'sent']) {
    assert.match((await call('vm', { recording: cut, show })).note, /ends there: everything here is at least/, show);
    assert.doesNotMatch((await call('vm', { recording: whole, show })).note ?? '', /at least/, show);
  }
  // One that the V8 test program makes of a script says it as well.
  assert.deepEqual((await traceOf(source(SEEN))).notes, []);
  assert.match((await traceOf(source(SEEN), undefined, Math.floor(size / 2))).notes[0], /ends there/);
  const tests = await call('vm', { recording: whole, show: 'tests', against: cut });
  assert.match(tests.note, /^the second one: the trace reached/);
});
