// The Chat view with real clicks and keys: our service, and a provider that is made up.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { openRecording, the } from './hands.js';
import { FORMATS, KEY, provider } from './made-up-provider.js';
import { shop } from './shop.js';
import { folderOf } from './vm-loop.js';

const root = path.join(import.meta.dirname, '..');
const built = process.env.C1_SERVICE ?? path.join(root, 'service', 'target', 'release', 'agent-service.exe');
const noService = !fs.existsSync(built) && 'service/ is not built, or C1_SERVICE does not name its program';
const LOG = '.talk-log';
const input = (name) => the(`.model-form [name=${name}]`);
const button = (title) => the('.talk button', new RegExp(`^${title}$`));
const question = the('.talk .ask textarea');

async function open(t, kind) {
  const made = await provider(FORMATS[kind]);
  const data = folderOf(t);
  const model = `chat-${process.pid}-${kind}`;
  process.env.C1_SERVICE = built;
  const talk = [process.execPath, path.join(root, 'src', 'cli.js'), 'talk', '--data', data];
  const page = await openRecording(t, shop(), 'Chat', { talk });
  const shows = (what, fits, selector = LOG) =>
    until(what, () => page.c1(`document.querySelector('${selector}').innerText`), (s) => fits.test(s)); // prettier-ignore
  async function addModel(key = KEY) {
    await until('the form', () => page.c1(`!!${input('model')}`), (is) => is); // prettier-ignore
    await page.choose(input('provider'), 'Another address');
    await page.write(input('address'), made.address);
    if (kind === 'anthropic') await page.choose(input('format'), 'Anthropic');
    await page.write(input('model'), 'made-up');
    await page.write(input('key'), key);
    await page.click(button('Add'));
  }
  const ask = async (text) => {
    await page.click(question);
    await page.type(text);
    await page.key('Enter');
  };
  // The key goes out of the store of Windows again.
  const remove = async () => {
    await page.choose(the('[aria-label=Model]'), 'Remove made-up');
    await until('no model', () => page.c1(`!!${input('model')}`), (is) => is); // prettier-ignore
  };
  t.after(made.close);
  return { ...page, made, model, shows, addModel, ask, remove };
}

test('a model is added, asked and stopped', { skip: skip || noService, timeout: 120000 }, async (t) => {
  const { c1, click, choose, again, made, shows, addModel, ask, remove } = await open(t, 'openai');
  await addModel('wrong-key-0123456789');
  await shows('the refusal', /does not accept this key/, '.talk [role=alert]');
  await addModel();
  await until('the model', () => c1(`document.querySelector('[aria-label=Model]').value`), (s) => s === 'made-up'); // prettier-ignore

  const TEXT =
    '## Found\nIt **sends** `a|b` in [event 3].\n- <img src=x onerror=alert(1)>\n\n|a|b|\n|-|-|\n|1|2|\n\n```\nx < 1\n```';
  const calls = [{ id: 'c', name: 'recordings', input: {} }, { id: 'd', name: 'run', input: { code: '1' } }]; // prettier-ignore
  made.next.push({ calls }, { text: TEXT });
  await ask('What does it do?');
  const said = await shows('the end', /2 steps/);
  assert.match(
    said,
    /What does it do\?[\s\S]*recordings[\s\S]*letters[\s\S]*run[\s\S]*refused[\s\S]*not allowed it[\s\S]*Found\s+It sends a\|b in event 3\./,
  );
  const count = (selector) => c1(`document.querySelectorAll('${LOG} ${selector}').length`);
  assert.deepEqual(await Promise.all(['h3', 'b', 'img', 'a', 'table td', 'pre', '.step'].map(count)), [1, 3, 0, 0, 2, 1, 2]); // prettier-ignore
  assert.match(said, /<img src=x onerror=alert\(1\)>/, 'what a model writes stays text');
  assert.match(await c1(`document.querySelector('.talk .facts').innerText`), /300 tokens in\s+20 out/);

  // Another page of the browser shows the same conversation, and only once.
  const other = await again('Chat');
  const same = await until('it there', () => other.c1(`document.querySelector('${LOG}').innerText`), (s) => /2 steps/.test(s)); // prettier-ignore
  assert.equal(same, said);

  await click(the('.talk .point'));
  await until('the event', () => c1(`document.getElementById('detail').hidden`), (is) => !is); // prettier-ignore
  // What is open goes along with the question, and a question has more than one line.
  made.asked.splice(0);
  made.next.push({ text: 'Nothing special' });
  await ask('And this?');
  await shows('the second answer', /Nothing special/);
  assert.match(made.asked[0].messages.at(-1).content, /^And this\?\n\nOpen in front of me: \[event 3\] of "live"/);

  let closed;
  const gone = new Promise((done) => {
    closed = done;
  });
  made.next.push({ text: 'A long answer', hangs: closed });
  await ask('Everything');
  await until('the stop', () => c1(`!!${button('Stop')}`), (is) => is); // prettier-ignore
  await until('what it writes', () => c1(`document.querySelector('${LOG} .live').innerText`), (s) => /^A/.test(s)); // prettier-ignore
  await click(button('Stop'));
  await gone;
  await shows('that it stopped', /Stopped/);

  await choose(the('[aria-label=Rights]'), 'May use the browser');
  await until('a new conversation', () => c1(`document.querySelector('${LOG}').innerText`), (s) => !/Found/.test(s)); // prettier-ignore
  made.asked.splice(0);
  await ask('Act');
  await shows('the answer', /Nothing more/);
  assert.ok(FORMATS.openai.toolsOf(made.asked[0]).includes('click'));
  await remove();
});

test('the other format works as well', { skip: skip || noService, timeout: 90000 }, async (t) => {
  const { made, shows, addModel, ask, remove } = await open(t, 'anthropic');
  await addModel();
  made.next.push({ text: 'See [request 1]' });
  await ask('Hello');
  await shows('the answer', /See request 1[\s\S]*1 step/);
  await remove();
});

test('a browser without an agent inside says so', { skip, timeout: 60000 }, async (t) => {
  const { c1 } = await openRecording(t, shop(), 'Chat');
  await until('the note', () => c1(`document.querySelector('.talk [role=alert]')?.innerText ?? ''`), (s) => /no agent inside/.test(s)); // prettier-ignore
  assert.ok(await c1(`${question}.disabled`));
});
