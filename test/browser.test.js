// What a page can see of how the browser was started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from '../src/browser.js';

const flag = async o => {
  const b = await launch(o);
  try {
    const { targetId } = await b.cdp.send('Target.createTarget', { url: 'about:blank' }), { sessionId } = await b.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    return (await b.cdp.send('Runtime.evaluate', { expression: 'navigator.webdriver' }, sessionId)).result.value;
  } finally { await b.close(); }
};
// Headless always counts as automated, so these need a window. It is put outside the screen.
const args = ['--window-position=-3000,-3000'];
test('a browser used by a person does not call itself automated, one driven by code does', { timeout: 60000 }, async () => {
  assert.equal(await flag({ person: true, args }), false);
  assert.equal(await flag({ args }), true);
});
