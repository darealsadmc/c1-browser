// The VM view: a recording with every step of V8 is lifted in the page, and a step shows what the VM held then.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { serveInterface } from '../scripts/interface.js';
import { readRecording } from '../src/recording.js';
import { recordBytes } from '../src/record-writer.js';
import { skip as noBrowser, start, until } from './c1-page.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { Site } from './shop.js';
import { LOOP, folderOf, traceFile } from './vm-loop.js';
import { PROGRAMS, vm } from './window-vm.js';

const skip = noBrowser || noHook;
const rows = (name) => `[...document.querySelectorAll('[data-grid="${name}"] .row')].map((r) => r.innerText.replace(/\\s+/g, ' ').trim())`; // prettier-ignore
const part = (name) =>
  `[...document.querySelectorAll('#view .chips button')].find((b) => b.textContent.startsWith('${name}')).click()`;
const tab = (name) => `[...document.querySelectorAll('#tabs button')].find((b) => b.textContent.startsWith('${name}')).click()`; // prettier-ignore
const key = (k) => `dispatchEvent(new KeyboardEvent('keydown', { key: '${k}' }))`;

async function open(t, file, tab = 'VM') {
  const server = await serveInterface(file);
  t.after(server.close);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  return Object.assign(await browser.open(`${server.url}#${tab}`), { server });
}

test('a step shows its instruction, what was held and what changed', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t, await traceFile(t, LOOP));
  const program = await until('the program', () => c1(rows('vm-program')), (r) => r.length === 6); // prettier-ignore
  assert.match(program[2], /^6 2 r2, r1 r2 \+= r1; -> 9 4$/);

  const go = (n) => c1(`(() => { const i = document.querySelector('.step'); i.value = ${n}; i.dispatchEvent(new Event('change')); })()`); // prettier-ignore
  await go(5);
  const held = await until('step 5', () => c1(rows('vm-state')), (r) => r.includes('registers[1] 3 3')); // prettier-ignore
  assert.ok(held.includes('position 6 12'), held.join('\n'));
  assert.ok(held.some((r) => /^registers\[2\] 4 2$/.test(r)), held.join('\n')); // prettier-ignore
  assert.match(await c1(`document.querySelector('[data-grid="vm-program"] [aria-selected]').innerText`), /^6\b/);

  // On to the next time at this address, where one more was added.
  await c1(key('>'));
  await until('step 8', () => c1(rows('vm-state')), (r) => r.some((x) => /^registers\[2\] 7\b/.test(x))); // prettier-ignore
  assert.equal(await c1(`document.querySelector('.step').value`), '8');

  // The pointer on a value shows how it was made: 7 is 4 + 3, and the 4 was made of constants as well.
  await c1(`[...document.querySelectorAll('[data-slot]')].find((r) => /registers\\[2\\]/.test(r.innerText)).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: 300, clientY: 300 }))`); // prettier-ignore
  const made = await until('the card', () => c1(`document.getElementById('provenance').hidden ? '' : document.getElementById('provenance').innerText`), Boolean); // prettier-ignore
  assert.match(made, /^registers\[2\][\s\S]*constant[\s\S]*@5[\s\S]*\+[\s\S]*7/);

  await c1(`[...document.querySelectorAll('[data-slot]')].find((r) => /registers\\[2\\]/.test(r.innerText)).click()`);
  const detail = await until('where it came from', () => c1(`document.getElementById('detail').innerText`), (s) => /Went into/.test(s)); // prettier-ignore
  assert.match(detail, /Value\s+7/);
  assert.match(detail, /Written by\s+step 5/);
  assert.match(detail, /Constants of the program/);
  // The 4 and the 3 stand below their sum: one goes on at its depth, the other one is a branch.
  const madeBy = `[...document.querySelectorAll('#detail h3')].find((h) => h.textContent.startsWith('Made by')).nextElementSibling`;
  const tree = await c1(
    `[...${madeBy}.children].map((r) => [r.dataset.depth ?? '0', r.querySelector('button').textContent].join(' '))`,
  );
  assert.equal(tree[0], '0 @5');
  assert.ok(
    tree.some((r) => r.startsWith('1 ')),
    tree.join(),
  );
  assert.ok(
    tree.slice(1).some((r) => r.startsWith('0 ')),
    tree.join(),
  );

  await c1(part('Program'));
  await until('the code', () => c1(rows('vm-code')), (r) => r.some((x) => /while|do \{/.test(x))); // prettier-ignore
  await c1(part('Opcodes'));
  const opcodes = await until('the opcodes', () => c1(rows('vm-opcodes')), (r) => r.length === 5); // prettier-ignore
  assert.ok(
    opcodes.some((r) => /^2 4\b.*\+/.test(r)),
    opcodes.join('\n'),
  );

  // A person gives opcode 2 a name. It goes to the browser, and stands in both lists.
  await c1(`document.querySelector('[data-opcode="2"]').click()`);
  const given = (
    name,
  ) => `(() => { const f = document.querySelector('.name-form'); f.querySelector('.name').value = '${name}';
    f.querySelector('textarea').value = 'r[a] += r[b]'; f.requestSubmit(); return f.innerText; })()`;
  await until('the form', () => c1(`document.querySelector('.texts')?.innerText`), (s) => /Opcode 2\b/.test(s)); // prettier-ignore
  assert.match(await c1(given('2<b>')), /Up to 60 letters/);
  await c1(given('add'));
  await until('the name', () => c1(rows('vm-opcodes')), (r) => r.some((x) => /^2 add 4\b/.test(x))); // prettier-ignore
  await until('who gave it', () => c1(`document.querySelector('.texts').innerText`), (s) => /add\s+stated\s+C1 page \(a person\)/.test(s)); // prettier-ignore
  assert.equal(c1.server.added.length, 1);
  const [line] = c1.server.added.map((l) => JSON.parse(l));
  assert.deepEqual([line.kind, line.opcode, line.name, line.note, line.person], ['handler', '2', 'add', 'r[a] += r[b]', true]); // prettier-ignore
  await c1(part('Program'));
  await until('the name in the program', () => c1(rows('vm-program')), (r) => /^6 2 add (r2, r1 )?r2 \+= r1/.test(r[2])); // prettier-ignore

  // Back goes to the step from before a jump, not through every step of a walk.
  const step = () => c1(`document.querySelector('.step').value`);
  const isAt = (n) => until(`step ${n}`, step, (v) => v === String(n));
  await go(5);
  await isAt(5);
  for (const n of [6, 7]) {
    await c1(key('.'));
    await isAt(n);
  }
  await go(1);
  await isAt(1);
  await c1(`document.getElementById('turn-back').click()`);
  await isAt(7);
  await c1(`document.getElementById('turn-on').click()`);
  await isAt(1);

  // Ctrl+K finds it by that name.
  await c1(`document.getElementById('anywhere').click()`);
  await c1(`(() => { const i = document.querySelector('#palette input'); i.value = 'opcode add'; i.dispatchEvent(new Event('input')); })()`); // prettier-ignore
  const found = await until('the opcode', () => c1(`document.querySelector('#palette [role="option"]')?.innerText`), Boolean); // prettier-ignore
  assert.match(found, /^Opcode 2 add\s+.*\+/);
  await c1(`document.querySelector('#palette [role="option"]').click()`);
  await until('its handler', () => c1(`document.querySelector('.texts')?.innerText`), (s) => /Opcode 2\b/.test(s)); // prettier-ignore

  await c1(`document.querySelector('.sure').click()`);
  const reading = await until('the candidates', () => c1(`document.getElementById('view').innerText`), (s) => /Signs/.test(s)); // prettier-ignore
  assert.match(reading, /Not compared\s+Its result was not compared[^]+Compared[^]+Command\s+c1 vm/);
  assert.match(
    reading,
    noCore ? /Searched in\s+Decoders: JavaScript/ : /Searched in\s+Decoders: Rust\s+Dispatcher: Rust/,
  );
  await c1(part('Values'));
  const cells = await until('the registers', () => c1(rows('vm-cells')), (r) => r.length > 1); // prettier-ignore
  assert.match(cells.at(-1), /^registers\[2\] 5 10$/);
  await c1(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Every slot').click()`);
  await until('all values', () => c1(rows('vm-cells')), (r) => r.some((x) => /^position /.test(x)) && r.some((x) => /^registers\[1\]/.test(x))); // prettier-ignore
  // The marks are seen, not only there.
  const marks = await c1(`[...document.querySelectorAll('[data-grid="vm-cells"] .ticks path:first-child')].map((p) => p.getBoundingClientRect()).map(({ width, height }) => [width, height])`); // prettier-ignore
  assert.ok(
    marks.every(([width, height]) => width > 0 && height > 5),
    JSON.stringify(marks),
  );
  // A click on the line goes to the step.
  await c1(`(() => { const s = document.querySelector('[data-grid="vm-cells"] .ticks'); const { left, width } = s.getBoundingClientRect(); s.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: left + width * 0.5 })); })()`); // prettier-ignore
  await until(
    'step 7',
    () => c1(`document.querySelector('.step').value`),
    (v) => v === '7',
  );
});

test('the graph shows the blocks, the step in them and what never ran', { skip, timeout: 60000 }, async (t) => {
  const program = `function f(a) { let h = 7; for (let i = 0; i < 3; i++) h = h * a + i; if (h === 5) { h = h ^ 1234; } return h; }`;
  const c1 = await open(t, await traceFile(t, compile(program, { seed: 4 }).source([3])));
  await until('the program', () => c1(rows('vm-program')), (r) => r.length > 5); // prettier-ignore
  await c1(part('Graph'));
  const lines = `[...document.querySelectorAll('.flow .line')]`;
  const all = await until('the blocks', () => c1(`${lines}.map((l) => l.dataset.address)`), (r) => r.length > 5); // prettier-ignore
  assert.equal(new Set(all).size, all.length);
  assert.ok((await c1(`document.querySelectorAll('.flow .box').length`)) > 3);
  assert.equal(await c1(`document.querySelectorAll('.flow .box.never').length`), 2);
  assert.equal(await c1(`document.querySelectorAll('.flow .way.never').length`), 2);
  // A rule for something else once hid them all, although they stood in the page.
  assert.ok(
    await c1(`[...document.querySelectorAll('.flow .way')].every((w) => w.getBoundingClientRect().height > 0)`),
  );
  // The letters stand inside of their blocks.
  const isInside = await c1(`[...document.querySelectorAll('.flow .box')].every((b) => { const r = b.firstChild.getBoundingClientRect();
    return [...b.querySelectorAll('text')].every((x) => { const { left, right, bottom } = x.getBoundingClientRect(); return left >= r.left && right <= r.right + 1 && bottom <= r.bottom + 2; }); })`); // prettier-ignore
  assert.equal(isInside, true);

  const step = () => c1(`document.querySelector('.step').value`);
  const marked = () =>
    c1(`${lines}.filter((l) => l.getAttribute('aria-selected') === 'true').map((l) => l.dataset.address).join()`);
  const isMarked = (address) => until(`the mark at ${address}`, marked, (a) => a === address);
  assert.equal(await step(), '0');
  await isMarked(all[0]);
  // The last instruction of the first block: a click goes to its step, and the way it took is marked.
  const press = (find) => c1(`(() => { const l = ${find}; const { left, top } = l.getBoundingClientRect();
    for (const type of ['pointerdown', 'pointerup']) l.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: left + 3, clientY: top + 3, pointerId: 1 }));
    return l.dataset.address; })()`); // prettier-ignore
  const last = await press(`[...document.querySelector('.flow .box').querySelectorAll('.line')].at(-1)`);
  await isMarked(last);
  assert.notEqual(await step(), '0');
  await until('the way it took', () => c1(`document.querySelectorAll('.flow .way[data-now]').length`), (n) => n === 1); // prettier-ignore
  // Back to where it was, and nothing leads to what never ran.
  await c1(`document.getElementById('turn-back').click()`);
  await isMarked(all[0]);
  await press(`document.querySelector('.flow .box.never .line')`);
  assert.equal(await step(), '0');
  await c1(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Fit').click()`);
  // A picture to look at, if somebody asks for it.
  if (process.env.C1_PICTURES) {
    const { data } = await c1.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(`${process.env.C1_PICTURES}/vm-graph.png`, Buffer.from(data, 'base64'));
  }
});

test('a recording with nothing but steps leads to them from an empty view', { skip, timeout: 60000 }, async (t) => {
  const file = await traceFile(t, LOOP);
  // Files from before the source was kept beside the steps, which is the last record.
  const bytes = fs.readFileSync(file);
  const last = readRecording(bytes).records.at(-1);
  assert.equal(last.kind, 'ScriptCompiled');
  fs.writeFileSync(file, bytes.subarray(0, -recordBytes(last).length));
  const c1 = await open(t, file, 'Trace');
  const view = () => c1(`document.getElementById('view').innerText`);
  assert.match(
    await until('the empty view', view, (s) => /Only steps/.test(s)),
    /No events\s+Only steps of V8, [\d.]+ K?B/,
  );
  await c1(tab('Code'));
  await until('the reason under Code', view, (s) => /No scripts\s+Only steps/.test(s));
  await c1(`document.querySelector('#view .empty button').click()`);
  await until('the program', () => c1(rows('vm-program')), (r) => r.length === 6); // prettier-ignore
});

test('the code of a script that caused no event is shown', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t, await traceFile(t, LOOP), 'Code');
  const view = () => c1(`document.getElementById('view').innerText`);
  await until('the script', view, (s) => /switch/.test(s));
});

test('a recording without steps says how to get one', { skip: noBrowser, timeout: 60000 }, async (t) => {
  const file = `${folderOf(t)}/a.c1rec`;
  fs.writeFileSync(file, new Site().end());
  const c1 = await open(t, file);
  const text = await until('the message', () => c1(`document.getElementById('view').innerText`), (s) => /No steps of V8/.test(s)); // prettier-ignore
  assert.match(text, /c1 vm <session>:<script> --keep/);
});

test('a line marks its instructions, and what was left out is a list', { skip, timeout: 60000 }, async (t) => {
  const sample = new URL('../bench/others/js-vm-guard/fnv.plain.js', import.meta.url);
  const c1 = await open(t, await traceFile(t, `globalThis.INPUT = ["hello"];\n${fs.readFileSync(sample, 'utf8')}`));
  await until('the program', () => c1(rows('vm-program')), (r) => r.length > 20); // prettier-ignore
  await c1(part('Program'));
  await until('the code', () => c1(rows('vm-code')), (r) => r.some((x) => /while/.test(x))); // prettier-ignore
  const inColour = (as) => c1(`[...document.querySelectorAll('[data-grid="vm-code"] .is-${as}')].map((e) => e.innerText)`); // prettier-ignore
  assert.ok((await inColour('keyword')).includes('while'));
  assert.ok((await inColour('number')).length > 0);

  // `mem2.i += 1` was made of five instructions.
  const marked = () => c1(`[...document.querySelectorAll('[data-grid="vm-program"] [data-together]')].map((r) => Number(r.dataset.address))`); // prettier-ignore
  await c1(`[...document.querySelectorAll('[data-grid="vm-code"] .row')].find((r) => /\\+= 1;/.test(r.innerText)).click()`); // prettier-ignore
  assert.deepEqual(await until('the instructions of the line', marked, (m) => m.length > 1), [41, 42, 43, 44, 45]);
  // The other way round: any of them marks that line.
  await c1(`document.querySelector('[data-grid="vm-program"] [data-address="42"]').click()`);
  const chosen = () => c1(`document.querySelector('[data-grid="vm-code"] [aria-selected]')?.innerText ?? ''`);
  assert.match(await until('the line', chosen, (s) => /\+= 1/.test(s)), /41 \+4/);

  // The line was chosen before that click too. Once the step has come, the page scrolls to it a last time.
  const address = () => c1(`document.querySelector('[data-grid="vm-program"] [aria-selected]')?.dataset.address`);
  await until('the step', address, (a) => a === '42');
  await c1(`document.querySelector('[data-grid="vm-code"]').closest('.pane').scrollTop = 0`);
  await until('the line that counts them', () => c1(`!!document.querySelector('[data-vm-part="leftOut"]')`), Boolean);
  await c1(`document.querySelector('[data-vm-part="leftOut"]').click()`);
  const checks = await until('the checks', () => c1(rows('vm-left-out')), (r) => r.length > 5); // prettier-ignore
  assert.ok(
    checks.every((r) => / \d+( \d+(, \d+)*)?$/.test(r)),
    checks[0],
  );
});

test('what the program takes for granted stands before it', { skip, timeout: 60000 }, async (t) => {
  const c1 = await open(t, await traceFile(t, vm(PROGRAMS['called twice'], [48, 18])));
  await until('the program', () => c1(rows('vm-program')), (r) => r.length > 5); // prettier-ignore
  await c1(part('Program'));
  await until('the code', () => c1(rows('vm-code')), (r) => r.some((x) => /function/.test(x))); // prettier-ignore
  const above = await c1(`(() => {
    const code = document.querySelector('[data-grid="vm-code"]');
    const said = [...document.querySelectorAll('.caution')].find((p) => p.innerText.startsWith('Taken for granted: '));
    const { height } = said?.getBoundingClientRect() ?? {};
    const isAbove = said && said.compareDocumentPosition(code) & Node.DOCUMENT_POSITION_FOLLOWING;
    return isAbove ? { text: said.innerText, height } : {};
  })()`);
  assert.match(above.text, /^Taken for granted: \d+ conditions?$/);
  assert.ok(above.height <= 40, `one line above the program, not ${above.height} px`);

  // The number stays in sight in every part, and leads to the list.
  await c1(`document.querySelector('.sure').click()`);
  await until('it again beside the state', () => c1(`document.querySelector('.texts')?.innerText`), (s) => /Taken for granted: \d+ condition/.test(s)); // prettier-ignore
  const chip = `[...document.querySelectorAll('#view .chips button')].find((b) => /^Taken for granted \\d+$/.test(b.innerText))`;
  assert.ok(await c1(`!!${chip}`));
  await c1(`document.querySelector('.texts .caution button').click()`);
  const all = await until('the list', () => c1(rows('vm-granted')), (r) => r.length > 0); // prettier-ignore
  assert.match(all[0], /^an address to go back to left alone in .* 1$/);
});
