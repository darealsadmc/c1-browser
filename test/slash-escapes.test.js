// Servers often write "https:\/\/a.example\/x" in a script inside HTML. The page then has that text without the signs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { HOME, Site } from './shop.js';

const ADDRESS = 'https://files.example/77aa/token/91';
const WRITTEN = ADDRESS.replaceAll('/', '\\/');
const ANSWERS = {
  'a whole JSON answer': ['application/json', `{"a":"${WRITTEN}"}`],
  'a script inside HTML': ['text/html', `<script>var config = {"a":"${WRITTEN}"};</script>`],
  'a script': ['text/javascript', `var config = {"a":"${WRITTEN}"};`],
};

for (const [name, [type, answer]] of Object.entries(ANSWERS)) {
  test(`an address with \\/ is found where the server gave it: ${name}`, async (t) => {
    const { call, file } = desk(t);
    const site = new Site();
    site.request(null, HOME, { answer, got: `content-type: ${type}\n` });
    const at = site.script('https://cdn.example/a.js', 'function a(){}\nfunction b(){}');
    site.request(at(2), 'https://out.example/in', { method: 'POST', body: JSON.stringify({ v: ADDRESS }) });
    const recording = file('a.c1rec', site.end());
    const first = await call('ask', { recording, question: 'first', text: ADDRESS });
    assert.match(first.answer, /answer of a server/);
    const found = await call('find', { recording, text: ADDRESS });
    assert.match(JSON.stringify(found), /"answer"/);
  });
}
