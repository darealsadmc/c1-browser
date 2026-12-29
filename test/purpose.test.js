// What a VM is for, told by what its program uses of the browser. The browser is a stand-in of plain objects.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserVms, page } from '../bench/browser-vms.js';
import { compile } from '../bench/compile.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { skip } from './hook.js';

test('a protection, a game and a calculation are told apart', { skip }, async (t) => {
  const { store, file } = desk(t);
  const { call } = harness(store);
  const about = {};
  for (const [name, { code, args }] of Object.entries(browserVms)) {
    const recording = file(`${name}.js`, page + compile(code, { junk: true }).source(args));
    about[name] = await call('vm', { recording });
    assert.equal(about[name].looks_like, name);
  }
  const { protection, game, calculation } = about;
  assert.ok(protection.browser_uses.values.includes('navigator.userAgent read 1x'));
  assert.ok(protection.browser_uses.values.includes('navigator.sendBeacon called 1x'));
  assert.ok(protection.because.includes('the program itself sent something'));
  assert.ok(game.browser_uses.values.includes('document.createElement().getContext().fillRect called 14x'));
  assert.deepEqual(calculation.browser_uses.values, []);
});
