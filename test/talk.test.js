// The agent inside: our loop with a model of each format. The provider is made up and runs in this process.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';

const name = process.platform === 'win32' ? 'agent-service.exe' : 'agent-service';
const root = path.join(import.meta.dirname, '..');
const built = process.env.C1_SERVICE ?? path.join(root, 'service', 'target', 'release', name);
const skip =
  (process.platform !== 'win32' && 'models can only be asked on Windows so far') ||
  (!fs.existsSync(built) && 'service/ is not built, or C1_SERVICE does not name its program');
const CLI = path.join(root, 'src', 'cli.js');
const recording = path.join(import.meta.dirname, 'data', 'cookies.c1rec');
const env = { ...process.env, C1_SERVICE: built };
const KEY = 'made-up-key-0123456789';

// What each format sends for a text, for calls, and for an answer that is cut off in the middle of a call.
const FORMATS = {
  anthropic: {
    path: '/v1/messages',
    about: (model) => ({
      id: model,
      max_tokens: 9000,
      capabilities: { thinking: { types: { adaptive: { supported: true } } } },
    }),
    keyOf: (headers) => headers['x-api-key'],
    events({ text, calls = [], cut }) {
      const blocks = [{ type: 'thinking', thinking: '', signature: '' }];
      const deltas = [
        [
          { type: 'thinking_delta', thinking: 'Let me see' },
          { type: 'signature_delta', signature: 'signed' },
        ],
      ];
      if (text) {
        blocks.push({ type: 'text', text: '' });
        deltas.push([...text].map((letter) => ({ type: 'text_delta', text: letter })));
      }
      for (const { id, name: tool, input } of calls) {
        blocks.push({ type: 'tool_use', id, name: tool, input: {} });
        const whole = JSON.stringify(input);
        const halves = [whole.slice(0, 5), ...(cut ? [] : [whole.slice(5)])];
        deltas.push(halves.map((partial_json) => ({ type: 'input_json_delta', partial_json })));
      }
      const reason = cut ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn';
      return [
        { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 50 } } },
        ...blocks.flatMap((content_block, index) => [
          { type: 'content_block_start', index, content_block },
          ...deltas[index].map((delta) => ({ type: 'content_block_delta', index, delta })),
          { type: 'content_block_stop', index },
        ]),
        { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 10 } },
        { type: 'message_stop' },
      ];
    },
    results: ({ messages }) => messages.at(-1).content.map((one) => [one.tool_use_id, one.content[0].text]),
    toolsOf: ({ tools }) => tools.map((tool) => tool.name),
  },
  openai: {
    path: '/chat/completions',
    about: (model) => ({ data: [{ id: model }] }),
    keyOf: (headers) => headers.authorization?.replace('Bearer ', ''),
    events({ text, calls = [], cut }) {
      const pieces = [{ reasoning_content: 'Let me see' }, ...[...(text ?? '')].map((letter) => ({ content: letter }))];
      for (const [index, { id, name: tool, input }] of calls.entries()) {
        const whole = JSON.stringify(input);
        pieces.push({ tool_calls: [{ index, id, function: { name: tool, arguments: whole.slice(0, 5) } }] });
        if (!cut) pieces.push({ tool_calls: [{ index, function: { arguments: whole.slice(5) } }] });
      }
      const reason = cut ? 'length' : calls.length ? 'tool_calls' : 'stop';
      const usage = { prompt_tokens: 150, prompt_tokens_details: { cached_tokens: 50 }, completion_tokens: 10 };
      return [
        ...pieces.map((delta) => ({ choices: [{ index: 0, delta }] })),
        { choices: [{ index: 0, delta: {}, finish_reason: reason }] },
        { choices: [], usage },
      ];
    },
    results: ({ messages }) =>
      messages.slice(messages.findLastIndex((m) => m.role === 'assistant') + 1).map((m) => [m.tool_call_id, m.content]),
    toolsOf: ({ tools }) => tools.map((tool) => tool.function.name),
  },
};

/** A provider that answers with what `next` holds, one after the other. A number is a status. */
async function provider(format) {
  const asked = [];
  const next = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const piece of request) body += piece;
    if (format.keyOf(request.headers) !== KEY) {
      response.writeHead(401).end(JSON.stringify({ error: { message: `no such key` } }));
      return;
    }
    if (request.method === 'GET') {
      response.end(JSON.stringify(format.about('made-up')));
      return;
    }
    asked.push({ path: request.url, ...JSON.parse(body) });
    const answer = next.shift() ?? { text: 'Nothing more' };
    if (typeof answer === 'number') {
      response.writeHead(answer, { 'retry-after': '0' }).end(JSON.stringify({ error: { message: 'busy' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const events = format.events(answer).map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`);
    if (answer.hangs) {
      response.write(events.slice(0, 4).join(''));
      request.socket.once('close', () => answer.hangs());
      return;
    }
    for (const event of answer.drops ? events.slice(0, 4) : events) response.write(event);
    if (answer.drops) response.socket.destroy();
    else response.end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { asked, next, address: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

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
      assert.deepEqual(kindsOf(heard), ['ready', 'thinks', 'asks', 'got', 'part', 'said', 'done']);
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
