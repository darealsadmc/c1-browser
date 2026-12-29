// A search over all recordings says that a header with a secret holds the text, and not what stands in it. Without the
// mask, as for the person, it is shown.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const site = () => {
  const s = new Site();
  const at = s.script('https://shop.example/a.js', 'function look(){}');
  return s.request(at(1), 'https://shop.example/in', { got: 'set-cookie: cookieOfMine=1\nx-kind: cookieJar\n' }).end();
};
async function nearsOf(t, mask) {
  const { call, file, save } = desk(t, { typed: true, mask });
  save(file('a.c1rec', site()));
  const found = await call('search', { text: 'cookie', limit: 50 });
  return found.recordings[0].items.filter((i) => i.group === 'requests').map((i) => i.near.text);
}

test('the person sees what stands in the header', async (t) => {
  assert.ok((await nearsOf(t, false)).includes('cookieOfMine=1'));
});
test('an agent sees that there is something, and other headers whole', async (t) => {
  const nears = await nearsOf(t, true);
  assert.ok(!nears.some((near) => near.includes('cookieOfMine')), nears.join('\n'));
  assert.ok(nears.includes('cookieJar'));
  assert.equal(nears.length, (await nearsOf(t, false)).length, 'nothing is missing without a word');
});
