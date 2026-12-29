// Processes of C1 talk in lines of JSON, which end at a line feed only: JSON may hold U+2028 and U+2029 as they are.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { eachLine, linesOf } from '../src/message-lines.js';
import { canLock } from '../src/locked-run.js';
import { serveMcp } from '../src/mcp.js';
import { desk } from './desk.js';

// Everything the server says to these messages.
async function answersTo(t, messages) {
  const [input, output] = [new PassThrough(), new PassThrough()];
  const done = serveMcp(desk(t).store, { input, output });
  input.end(messages.map((m) => `${JSON.stringify(m)}\n`).join(''));
  await done;
  output.end();
  const text = (await output.toArray()).join('');
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line)); // prettier-ignore
}
const noteOf = (id, text) => {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'note', arguments: { target: 'x', text } } };
};

test('a text with a line feed is one message', async (t) => {
  const [answer] = await answersTo(t, [noteOf(1, 'one\ntwo')]);
  assert.equal(answer.id, 1);
});

test('a text with U+2028 or U+2029 is one message', async (t) => {
  const answers = await answersTo(t, [noteOf(1, 'one\u2028two'), noteOf(2, 'one\u2029two')]);
  assert.deepEqual(answers.map((a) => a.id).sort(), [1, 2]); // prettier-ignore
});

test('version 2025-03-26 takes several messages in one', { todo: 'Newest MCP protocol' }, async (t) => {
  const hello = { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } };
  const pings = ['a', 'b'].map((id) => ({ jsonrpc: '2.0', id, method: 'ping' }));
  const answers = await answersTo(t, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: hello }, pings]);
  const ids = answers.flat().map((a) => a.id);
  assert.deepEqual(ids.sort(), [1, 'a', 'b']);
});

const skip = canLock() ? false : 'needs Node 25 or newer';
test('code that gives a text with U+2028 does not end the server that checks it', { skip }, () => {
  const program = `
    import { lockedRun } from ${JSON.stringify(new URL('../src/locked-run.js', import.meta.url))};
    const code = 'const decode = (x) => x + String.fromCharCode(0x2028)';
    const { results } = await lockedRun(code, [{ id: 0, input: '"a"' }]);
    console.log(results.get(0).first.steps);`;
  const { status } = spawnSync(process.execPath, ['--input-type=module', '-e', program]);
  assert.equal(status, 0);
});

test('lines come whole, however the bytes are cut', async () => {
  const text = 'eins\r\nzw\u2028ei \u{1f600}\n\nlast';
  const bytes = Buffer.from(text);
  for (const size of [1, 2, 5, bytes.length]) {
    const pieces = Array.from({ length: Math.ceil(bytes.length / size) }, (_, n) =>
      bytes.subarray(n * size, (n + 1) * size),
    );
    const [one, other] = [new PassThrough(), new PassThrough()];
    const heard = [];
    eachLine(one, (line) => heard.push(line));
    for (const stream of [one, other]) {
      for (const piece of pieces) stream.write(piece);
      stream.end();
    }
    const expected = ['eins', 'zw\u2028ei \u{1f600}', '', 'last'];
    assert.deepEqual(await Array.fromAsync(linesOf(other)), expected);
    assert.deepEqual(heard, expected);
  }
});
