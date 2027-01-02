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
  await until('the stop', () => c1(`!!${the('.talk [aria-label=Stop]')}`), (is) => is); // prettier-ignore
  await until('what it writes', () => c1(`document.querySelector('${LOG} .live').innerText`), (s) => /^A/.test(s)); // prettier-ignore
  await click(the('.talk [aria-label=Stop]'));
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

test('a voice is seen while it is heard, and its words go into the field', { skip, timeout: 120000 }, async (t) => {
  const talk = [process.execPath, path.join(root, 'test', 'speech-lines.js')];
  const { c1, click, type, key, choose, again } = await openRecording(t, shop(), 'Chat', { talk });
  const shown = (what, selector, fits) => until(what, () => c1(`document.querySelector('${selector}')?.innerText`), (s) => fits.test(s)); // prettier-ignore
  const held = () => c1(`document.querySelector('.talk .ask textarea').value`);
  const [speak, done, gone] = ['.speak', '[aria-label="Write it down"]', '[aria-label="Throw away"]'].map((s) => the(`.talk ${s}`)); // prettier-ignore
  const isThere = (what, node) => until(what, () => c1(`!!${node} && !${node}.disabled`), (is) => is); // prettier-ignore
  // How many of the bars are higher than the dots of silence
  const bars = () =>
    c1(`(() => {
      const wave = document.querySelector('.recorder .wave');
      if (!wave.width) return 0;
      const { data } = wave.getContext('2d').getImageData(0, Math.round(wave.height / 2 - 6 * devicePixelRatio), wave.width, 1);
      let n = 0;
      for (let x = 3; x < data.length; x += 4) if (data[x] > 99 && !(data[x - 4] > 99)) n++;
      return n;
    })()`);

  // Nothing is fetched before the person has read what, how much and from where.
  await click(speak);
  const spoken = async (language) => {
    const select = `document.querySelector('.devices [aria-label="Language that is spoken"]')`;
    await c1(`{ const s = ${select}; s.value = '${language}'; s.dispatchEvent(new Event('change')); }`);
  };
  await shown('the question', '.talk .ask', /TinyASR: 34 MB from huggingface\.co/);
  assert.match(await c1(`document.querySelector('.devices').innerText`), /Dutch\s+English\s+Simplified Chinese/);
  await spoken('nl');
  await shown('what Dutch needs', '.talk .ask', /TinyASR: 40 MB from huggingface\.co/);
  await spoken('en');
  await shown('what English needs', '.talk .ask', /TinyASR: 34 MB from huggingface\.co/);
  await click(button('Install'));
  await shown('the loading', '.talk .ask', /Loading 34 %/);
  await isThere('the end of it', speak);

  // A choice stays for the next page, and headphones are named.
  assert.match(await c1(`document.querySelector('.devices').innerText`), /Headphones \(Arctis 7\)/);
  await choose(the('[aria-label=Microphone]'), 'Headset Microphone (Arctis 7)');
  const other = await again('Chat');
  const used = () => other.c1(`document.querySelector('[aria-label=Microphone]')?.selectedOptions[0]?.text`);
  assert.equal(await until('the choice', used, Boolean), 'Headset Microphone (Arctis 7)');
  await other.c1.close();

  await c1.send('Page.bringToFront'); // Nothing moves on a page behind another one
  await click(question);
  await type('So  exactly?');
  for (let n = 0; n < 9; n++) await key('ArrowLeft');
  await click(speak);
  await shown('which one it records with', LOG, /microphone\s+b\b/);
  await until('the voice', bars, (n) => n > 20);
  await until('the ring to grow', () => c1(`Number(document.querySelector('.recorder .ring').style.scale)`), (n) => n > 1.2); // prettier-ignore
  // The words stand there while somebody still speaks.
  await until('the first words', held, (s) => s === 'So where does it exactly?');
  await type('no'); // Nobody can write in between
  assert.equal(await held(), 'So where does it exactly?');
  // Another page does not disturb it, and cannot record at the same time.
  const third = await again('Chat');
  await until('it to be busy', () => third.c1(`document.querySelector('.talk .speak')?.disabled`), Boolean);
  await third.c1.close();
  await c1.send('Page.bringToFront'); // Nothing moves on a page behind another one
  await isThere('the recorder', done);
  await shown('the time', '.recorder .time', /0:0[1-9]/);
  await click(done);
  await shown('the writing', '.recorder', /Writing/);
  await until('the words', held, (s) => s === 'So where does it come from exactly?');
  assert.ok(!(await c1(`${question}.readOnly`)));
  assert.ok(await c1(`document.activeElement === ${question}`), 'somebody can type on');
  assert.doesNotMatch(await c1(`document.querySelector('${LOG}').innerText`), /where does/);

  // Silence is said, and the field stays as it is. Enter ends a recording and sends nothing.
  await click(speak);
  await isThere('the recorder', done);
  await key('Enter');
  await shown('that nothing was heard', '.talk [role=alert]', /Nothing was heard/);
  // Both ways to throw it away
  for (const away of [() => key('Escape'), () => click(gone)]) {
    await click(speak);
    await until('the voice', bars, (n) => n > 5);
    await away();
    await isThere('the microphone to close', speak);
  }
  assert.equal(await held(), 'So where does it come from exactly?');
});

// The folder with both models and `said.wav`: somebody asks where the body of this request comes from.
const spoken = process.env.C1_VOICE;
test(
  `a sound file stands in for the microphone and is written down`,
  { skip: skip || noService || (!spoken && 'C1_VOICE does not name a folder with a voice'), timeout: 120000 },
  async (t) => {
    const data = folderOf(t);
    fs.mkdirSync(path.join(data, 'voice'));
    fs.cpSync(spoken, path.join(data, 'voice'), { recursive: true });
    process.env.C1_SERVICE = built;
    process.env.C1_MICROPHONE = path.join(spoken, 'said.wav');
    t.after(() => delete process.env.C1_MICROPHONE);
    const talk = [process.execPath, path.join(root, 'src', 'cli.js'), 'talk', '--data', data];
    const { c1, click } = await openRecording(t, shop(), 'Chat', { talk });
    await c1.send('Page.bringToFront');
    const speak = the('.talk .speak');
    await until('the microphone', () => c1(`!!${speak} && !${speak}.disabled`), Boolean);
    assert.match(await c1(`document.querySelector('.devices').innerText`), /said\.wav/);
    await click(speak);
    const held = () => c1(`document.querySelector('.talk .ask textarea').value`);
    await until('the first words', held, Boolean);
    assert.ok(!(await c1(`document.querySelector('.recorder').hidden`)), 'it still listens');
    const time = () => c1(`document.querySelector('.recorder .time').innerText`);
    await until('all of it to be said', time, (s) => s >= '0:06');
    await click(the('.talk [aria-label="Write it down"]'));
    await until('the recorder to close', () => c1(`document.querySelector('.recorder').hidden`), Boolean);
    assert.match(await held(), /the body of this request/);
  },
);

test('who wants no motion sees the voice without any', { skip, timeout: 60000 }, async (t) => {
  const talk = [process.execPath, path.join(root, 'test', 'speech-lines.js')];
  const { c1, click } = await openRecording(t, shop(), 'Chat', { talk });
  await c1.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await c1.send('Page.bringToFront');
  await click(the('.talk .speak'));
  await click(button('Install'));
  await until(
    'the microphone',
    () => c1(`!document.querySelector('.talk .speak').disabled && document.querySelector('.talk .ask > .bar').hidden`),
    Boolean,
  );
  await click(the('.talk .speak'));
  await until('the time', () => c1(`document.querySelector('.recorder .time').innerText`), (s) => s === '0:01'); // prettier-ignore
  const moving = () => c1(`document.querySelector('.talk').getAnimations({ subtree: true }).length`);
  assert.equal(await moving(), 0);
  await click(the('.talk [aria-label="Write it down"]'));
  assert.equal(await moving(), 0);
});

test('a microphone is found when it is put in', { skip, timeout: 60000 }, async (t) => {
  const talk = [process.execPath, path.join(root, 'test', 'speech-lines.js'), 'none'];
  const { c1, click, type, key } = await openRecording(t, shop(), 'Chat', { talk });
  const state = () => c1(`[document.querySelector('.talk .speak')?.disabled, document.querySelector('.devices')?.innerText]`); // prettier-ignore
  await until('that there is none', state, ([isOff, text]) => isOff && /No microphone is connected/.test(text));
  // A suggestion is only written down.
  await click(button('Where does each cookie come from.'));
  assert.equal(await c1(`document.querySelector('.talk .ask textarea').value`), 'Where does each cookie come from?');
  await c1(`document.querySelector('.talk .ask textarea').select()`);
  await type('plug in');
  await key('Enter');
  await until('the headset', state, ([isOff, text]) => !isOff && /Arctis/.test(text));
});
