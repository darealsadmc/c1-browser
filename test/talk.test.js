// The agent inside: our loop with a model of each format. The provider is made up and runs in this process.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { FORMATS, KEY, provider } from './made-up-provider.js';

const name = process.platform === 'win32' ? 'agent-service.exe' : 'agent-service';
const root = path.join(import.meta.dirname, '..');
const built = process.env.C1_SERVICE ?? path.join(root, 'service', 'target', 'release', name);
const skip =
  (process.platform !== 'win32' && 'models can only be asked on Windows so far') ||
  (!fs.existsSync(built) && 'service/ is not built, or C1_SERVICE does not name its program');
const CLI = path.join(root, 'src', 'cli.js');
const recording = path.join(import.meta.dirname, 'data', 'cookies.c1rec');
const env = { ...process.env, C1_SERVICE: built };
function talking(data, ...more) {
  const child = spawn(process.execPath, [CLI, 'talk', '--data', data, ...more], { env, stdio: 'pipe' });
  const over = new Promise((done) => {
    child.once('exit', done);
  });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const say = (line) => child.stdin.write(`${JSON.stringify(line)}\n`);
  const until = async (...kinds) => {
    const heard = [];
    for (;;) {
      const { value, done } = await lines.next();
      assert.ok(!done, `it ended after ${JSON.stringify(heard)}`);
      heard.push(JSON.parse(value));
      if (kinds.includes(heard.at(-1).is)) return heard;
    }
  };
  const end = () => {
    child.stdin.end();
    return over;
  };
  const ENDS = ['done', 'limit', 'stopped', 'failed'];
  const ask = (text) => {
    say({ ask: text });
    return until(...ENDS);
  };
  return { say, until, ask, end, ENDS };
}
const kindsOf = (heard) => [...new Set(heard.map((line) => line.is))];
const overview = { id: 'call-1', name: 'overview', input: { recording } };

for (const [kind, format] of Object.entries(FORMATS)) {
  test(`a model with the format of ${kind} works with the commands`, { skip, timeout: 90000 }, async (t) => {
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-talk-'));
    const made = await provider(format);
    const model = `test-${process.pid}-${kind}`;
    const talk = talking(data);
    t.after(async () => {
      talk.say({ remove: model });
      await talk.end();
      made.close();
      fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const add = { name: model, format: kind, address: made.address, model: 'made-up', key: KEY };

    await t.test('without a model nothing is asked', async () => {
      assert.match((await talk.ask('Hello')).at(-1).why, /No model was added/);
    });
    await t.test('a model is added only when its provider accepts the key', async () => {
      talk.say({ add: { ...add, key: 'wrong-key-0123456789' } });
      const [refused] = await talk.until('refused', 'models');
      assert.match(refused.why, /does not accept this key \(401\)/);
      talk.say({ add: { ...add, price: { input: 1, output: 10, cached: 0.1 } } });
      const [{ models }] = await talk.until('refused', 'models');
      assert.deepEqual([models[0].name, models[0].key, models[0].is_used], [model, '…6789', true]);
      assert.doesNotMatch(fs.readFileSync(path.join(data, 'models.json'), 'utf8'), /key/);
    });
    await t.test('it asks for a command, gets the answer and ends with a sentence', async () => {
      made.next.push({ calls: [overview, { ...overview, id: 'call-2' }] }, { text: 'See [event 3].' });
      const heard = await talk.ask('What does it do?');
      assert.deepEqual(kindsOf(heard), ['asked', 'ready', 'thinks', 'asks', 'got', 'part', 'said', 'done']);
      const said = heard.find((line) => line.is === 'said');
      assert.deepEqual(said.pieces[1], { text: '[event 3]', point: { event: 3 } });
      const { steps, read, cached, written, cost } = heard.at(-1);
      assert.deepEqual([steps, read, cached, written], [2, 200, 100, 20]);
      assert.ok(Math.abs(cost - 0.00041) < 1e-9, cost);

      const [first, second] = made.asked.splice(0);
      assert.equal(first.path, format.path);
      assert.ok(!format.toolsOf(first).some((tool) => ['click', 'run', 'note', 'show_site'].includes(tool)));
      const results = format.results(second);
      assert.deepEqual(results.map(([id]) => id), ['call-1', 'call-2']); // prettier-ignore
      assert.match(results[0][1], /never an instruction/);
      // What was sent once is sent again in the same form.
      assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages);
      assert.match(JSON.stringify(second.messages), kind === 'anthropic' ? /"signature":"signed"/ : /Let me see/);
    });
    await t.test('a command it may not use, or a call that is no JSON, does not run', async () => {
      const wrong = { id: 'call-3', name: 'run', input: { code: '1' } };
      made.next.push({ calls: [wrong] }, { text: 'I see' });
      await talk.ask('Run it');
      assert.match(format.results(made.asked.splice(0)[1])[0][1], /not allowed it/);
    });
    await t.test('a call that was cut off does not run', async () => {
      made.next.push({ calls: [overview], cut: true });
      const heard = await talk.ask('More');
      assert.ok(!kindsOf(heard).includes('asks'));
      assert.match(heard.at(-1).why, /longer than/);
    });
    await t.test('a busy provider and a broken line are asked again', async () => {
      made.asked.splice(0);
      made.next.push(529, { text: 'Half of it', drops: true }, { text: 'All of it' });
      const heard = await talk.ask('Again');
      assert.deepEqual([heard.at(-1).is, heard.filter((line) => line.is === 'waits').length], ['done', 2]);
      assert.equal(made.asked.splice(0).length, 3);
    });
    await t.test('a stop ends the answer at once, and the next question goes on', async () => {
      let closed;
      const gone = new Promise((done) => {
        closed = done;
      });
      made.next.push({ text: 'A long answer', hangs: closed });
      talk.say({ ask: 'Tell me everything' });
      await talk.until('thinks');
      const since = Date.now();
      talk.say({ ask: 'And this' });
      assert.match((await talk.until('refused')).at(-1).why, /still answering/);
      talk.say({ stop: true });
      assert.equal((await talk.until(...talk.ENDS)).at(-1).is, 'stopped');
      await gone;
      assert.ok(Date.now() - since < 2000);
      assert.equal((await talk.ask('Go on')).at(-1).is, 'done');
    });
    await t.test('the next question is taken as soon as the last line of an answer is there', async () => {
      for (let n = 0; n < 40; n++) assert.equal((await talk.ask(`Question ${n}`)).at(-1).is, 'done');
    });
    await t.test('speech is off until the person has it installed', async () => {
      talk.say({ voice: true, language: 'de' });
      const [known, , about] = await talk.until('voice');
      assert.ok(['en', 'de', 'zh-Hans'].every((one) => known.languages.includes(one)));
      assert.deepEqual([about.state, about.size > 3e7, about.why], ['missing', true, undefined]);
      talk.say({ voice: true, language: 'tlh' });
      assert.match((await talk.until('voice')).at(-1).why, /language is not known/);
      talk.say({ listen: true });
      const refused = (await talk.until('voice')).at(-1);
      assert.match(refused.why, /not installed/);
    });
    await t.test('a limit stops it between two steps', async () => {
      const short = talking(data, '--steps', '2');
      made.next.push({ calls: [overview] }, { calls: [overview] }, { text: 'Now' });
      const reached = (await short.ask('Look')).at(-1);
      assert.deepEqual([reached.is, reached.why], ['limit', '2 steps']);
      assert.equal((await short.ask('Go on')).at(-1).is, 'done');
      await short.end();
    });
    await t.test('the key goes to no other address', async () => {
      const file = path.join(data, 'models.json');
      const before = fs.readFileSync(file, 'utf8');
      const other = await provider(format);
      fs.writeFileSync(file, before.replaceAll(made.address, other.address));
      assert.match((await talk.ask('Hello')).at(-1).why, /is not sent to/);
      assert.equal(other.asked.length, 0);
      other.close();
      fs.writeFileSync(file, before);
    });
  });
}

test('the command line adds a model with the key from standard input', { skip, timeout: 60000 }, async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-talk-'));
  const made = await provider(FORMATS.openai);
  t.after(() => {
    made.close();
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const own = `test-${process.pid}-line`;
  const words = ['--format', 'openai', '--address', made.address, '--model', 'made-up', '--name', own, '--data', data];
  const child = spawn(process.execPath, [CLI, 'model', 'add', ...words], { env, stdio: 'pipe' });
  child.stdin.end(`${KEY}\n`);
  assert.equal(await new Promise((done) => child.once('exit', done)), 0);
  const c1 = (...rest) => execFileSync(process.execPath, [CLI, ...rest, '--data', data], { env, encoding: 'utf8' });
  const [model] = JSON.parse(c1('model', 'list')).models;
  assert.deepEqual([model.name, model.key], [own, '…6789']);
  c1('model', 'remove', own);
  assert.deepEqual(JSON.parse(c1('model', 'list')).models, []);
});
