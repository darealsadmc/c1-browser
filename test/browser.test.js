// What a page can see of how the browser was started.
import test from 'node:test';
import assert from 'node:assert/strict';
import { launch } from '../src/browser.js';
import { channel } from '../src/channel.js';
import { controlVerbs } from '../src/control-verbs.js';
import { render } from '../src/untrusted.js';
import { serve } from './c1-page.js';

const flag = async (o) => {
  const b = await launch(o);
  try {
    const { targetId } = await b.cdp.send('Target.createTarget', { url: 'about:blank' }),
      { sessionId } = await b.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    return (await b.cdp.send('Runtime.evaluate', { expression: 'navigator.webdriver' }, sessionId)).result.value;
  } finally {
    await b.close();
  }
};
// Outside of the screen.
const args = ['--window-position=-3000,-3000'];
test('navigator.webdriver is false in a window and without one', { timeout: 60000 }, async () => {
  assert.equal(await flag({ person: true, args }), false);
  assert.equal(await flag({ args }), false);
  assert.equal(await flag({ headless: true }), false);
});

const PAGE = `<!doctype html><title>Flag</title><link rel=icon href="data:,"><button onclick="done.textContent = 'pressed'">Press</button><p id=done></p><p id=flag></p>
<script>const say = () => { flag.textContent = 'the flag is ' + navigator.webdriver; }; say(); setInterval(say, 50);</script>`;
test('navigator.webdriver stays false when an agent opens, reads and clicks', { timeout: 60000 }, async (t) => {
  const home = await serve(t, { '/': ['text/html', PAGE] });
  const browser = await launch({ args });
  t.after(() => browser.close());
  const type = (name) => (description) => ({ type: name, description });
  const open = channel({ rights: () => ({ level: 'act', sites: [] }), connect: async () => browser.cdp });
  const verbs = controlVerbs({ str: type('string'), int: type('integer'), flag: type('boolean') }, open);
  const call = async (name, input = {}) => render(await verbs[name].run(input), true);
  const says = async (tab) => /the flag is (\w+)/.exec((await call('look', { tab })).outline.text)?.[1];

  const { tab } = await call('go', { url: `${home}/` });
  await call('tabs');
  await call('picture', { tab });
  assert.equal(await says(tab), 'false');

  const { outline } = await call('look', { tab });
  await call('click', { tab, element: Number(/\[(\d+)\] [^\n]*Press/.exec(outline.text)[1]) });
  assert.equal((await call('wait', { tab, text: 'pressed', seconds: 5 })).found, true);
  assert.equal(await says(tab), 'false');
  await call('run', { tab, code: '1 + 1' });
  assert.equal(await says(tab), 'false');
  await call('move', { tab, how: 'reload' });
  assert.equal(await says(tab), 'false');
  // Nothing of ours is in the page: the property is where the browser puts it, and is the browser's own.
  const { result } = await call('run', {
    tab,
    code: "const { get } = Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver'); [Object.hasOwn(navigator, 'webdriver'), get.name, String(get)].join()",
  });
  assert.equal(result.value, '"false,get webdriver,function get webdriver() { [native code] }"');
});
