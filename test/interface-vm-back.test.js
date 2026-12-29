// Back and forward through the VM view: a jump, another part, an opcode and another VM are places, a walk is none.
import assert from 'node:assert/strict';
import test from 'node:test';
import { skip as noBrowser, until } from './c1-page.js';
import { openFiles, the } from './hands.js';
import { skip as noHook } from './hook.js';
import { LOOP, traceFile } from './vm-loop.js';
import { PROGRAMS, vm } from './window-vm.js';

const skip = noBrowser || noHook;

test('back leads to the step, the part, the opcode and the VM before', { skip, timeout: 120000 }, async (t) => {
  const file = await traceFile(t, `${LOOP};\n${vm(PROGRAMS['called twice'], [48, 18])}`);
  const { c1, click, key, write } = await openFiles(t, [file], 'VM');
  const step = () => c1(`document.querySelector('.step')?.value`);
  const isAt = (n) => until(`step ${n}`, step, (v) => v === String(n));
  const part = () => c1(`document.querySelector('#view .chips [aria-pressed="true"]')?.innerText ?? ''`);
  const program = () => c1(`document.querySelectorAll('[data-grid="vm-program"] .row').length`);
  const toStep = async (n) => {
    await write(the('.step'), String(n));
    await key('Enter');
    await isAt(n);
    await c1('document.activeElement.blur()');
  };
  const own = await until('the program', program, (n) => n > 0);

  await toStep(5);
  for (const n of [6, 7]) {
    await key('.');
    await isAt(n);
  }
  await toStep(1);
  await key('[');
  await isAt(7); // Not 6: a walk is no place of its own
  await key(']');
  await isAt(1);

  // An opcode is chosen in its part, then another one.
  await click(the('#view .chips button', 'Opcodes'));
  const opened = () => c1(`document.querySelector('.texts h2, .texts h3, .texts')?.innerText.split('\\n')[0] ?? ''`);
  const codes = await until('the opcodes', () => c1(`[...document.querySelectorAll('[data-opcode]')].map((r) => r.dataset.opcode)`), (all) => all.length > 2); // prettier-ignore
  for (const code of [codes[1], codes[2]]) {
    await click(the(`[data-opcode="${code}"]`));
    await until(`opcode ${code}`, opened, (s) => new RegExp(`^Opcode ${code}\\b`).test(s));
  }
  await key('[');
  await until('the opcode before', opened, (s) => new RegExp(`^Opcode ${codes[1]}\\b`).test(s));

  // Another view and back, with the buttons.
  await click(the('#tabs button', 'Recordings'));
  await until('Recordings', () => c1('location.hash'), (h) => h === '#Recordings'); // prettier-ignore
  await click(the('#turn-back'));
  await until('the same opcode', opened, (s) => new RegExp(`^Opcode ${codes[1]}\\b`).test(s));

  // The other VM of the recording, and back to the first one with its step.
  await click(the('#view .chips button', 'Steps'));
  await toStep(4);
  await click(the('.sure'));
  const other = '[data-dispatcher]:not([aria-selected="true"])';
  await click(the(other));
  await click(the('#view .chips button', 'Steps'));
  await until('the other program', program, (n) => n > 0 && n !== own);
  for (let n = 0; n < 6 && (await program()) !== own; n++) {
    await key('[');
    await until('a place', part, Boolean);
  }
  await click(the('#view .chips button', 'Steps')).catch(() => {});
  await until('the first program', program, (n) => n === own);
  await isAt(4);
  assert.equal(await part().then((p) => p.startsWith('Steps')), true);
});
