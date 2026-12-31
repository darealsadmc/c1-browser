// What a replay gives a page through its WebSockets: made out of the records, and read by engine/socket_tape_test.cc.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SocketBook } from '../src/socket-table.js';
import { makeTapes, readTables } from '../src/tape.js';

const PAGE = 'https://t.example/';
const CHAT = 'wss://t.example/chat?w=1';
const [SENT, LAST] = [1, 2];
let sequence = 0;
const record = (kind, fields, stream = 1) => ({
  process: stream ? 1 : 2,
  stream,
  sequence: sequence++,
  time: 1000 * sequence,
  realm: stream,
  kind,
  fields,
});
const begin = (type = 'page', stream = 1) => [
  record('StreamBegin', { type }, stream),
  record('RealmBegin', { url: type === 'page' ? PAGE : `${PAGE}w.js`, path: type === 'page' ? '0' : '0/w1' }, stream),
];

// A connection as the network service writes it. `messages`: [who sent it, opcode, text]. `end`: the fields of its end.
function connection(task, url, messages, { end, stream = 1, status = 101, hole = false } = {}) {
  const net = (kind, fields) => record(kind, { task, ...fields }, 0);
  const at = [0, 0];
  return [
    record('RequestStart', { name: `1.${task}`, url }, stream),
    net('NetworkRequest', { url, process: 1 }), // And no number of the request: Chromium has none here
    net('NetworkRequest', { method: 'GET', headers: 'Upgrade: websocket\n' }),
    net('NetworkResponse', { result: status, flags: 0, headers: 'Sec-WebSocket-Protocol: v2\nServer: x\n' }),
    ...messages.map(([who, type, text], n) => {
      const flags = LAST | (who === 'page' ? SENT : 0);
      const value = Buffer.from(text);
      const offset = at[flags & SENT] + (hole && n === messages.length - 1 ? 9 : 0);
      at[flags & SENT] = offset + value.length;
      return net('SocketData', { type, flags, offset, value });
    }),
    ...(end ? [net('NetworkEnd', { result: 0, total: at[0], count: at[1], flags: 1000, ...end })] : []),
  ];
}
function tablesOf(records) {
  const book = new SocketBook();
  for (const r of records) book.add(r);
  return book.tables();
}
const told = ([{ sockets }]) =>
  sockets.map((s) => [s.address, s.opened, s.end, s.endAfter, s.messages.map((m) => [m.after, String(m.bytes)])]);
const [OPEN, SERVER, OF_PAGE, BROKEN] = [0, 1, 2, 3];

const talk = [
  ['server', 1, 'hello'],
  ['page', 1, 'got hello'],
  ['page', 2, 'more'],
  ['server', 2, 'bytes'],
];

test('each message of the server knows how many the page had sent before it', () => {
  const [table] = tablesOf([
    ...begin(),
    ...connection(7, CHAT, talk, { end: { type: 0, reason: Buffer.from('bye') } }),
  ]);
  assert.deepEqual([table.url, table.path, table.worker], [PAGE, '0', false]);
  const [socket] = table.sockets;
  assert.deepEqual([socket.protocol, socket.extensions, socket.code, socket.reason], ['v2', '', 1000, 'bye']);
  assert.deepEqual(
    socket.messages.map((m) => [m.after, m.binary, String(m.bytes)]),
    [
      [0, false, 'hello'],
      [2, true, 'bytes'],
    ],
  );
});

test('who closed it, and what is not known', () => {
  const ended = (end, more) => told(tablesOf([...begin(), ...connection(7, CHAT, talk, { end, ...more })]))[0];
  assert.equal(ended({ type: 0 })[2], SERVER);
  assert.equal(ended({ type: 1 })[2], OF_PAGE);
  // An older recording does not say it.
  assert.equal(ended({})[2], OF_PAGE);
  assert.equal(ended({ type: 0, result: 103 })[2], BROKEN);
  assert.equal(ended(undefined)[2], OPEN);
  assert.deepEqual(ended({ type: 0, result: 103 }, { status: 403 }).slice(1, 3), [false, BROKEN]);
  // Something was lost before the last message, so neither it nor the end is given to the page.
  assert.deepEqual(ended({ type: 0 }, { hole: true }).slice(2), [OPEN, 2, [[0, 'hello']]]);
});

test('connections belong to the page or worker that opened them, in the order in which they did', () => {
  const records = [
    ...begin(),
    ...begin('worker', 3),
    ...connection(9, `${CHAT}0`, []),
    ...connection(7, CHAT, talk),
    ...connection(8, CHAT, [], { stream: 3 }),
    // Not a WebSocket, and one that nobody is known to have opened.
    record('RequestStart', { name: '1.4', url: PAGE }),
    ...connection(12, CHAT, talk).slice(1),
  ];
  const tables = tablesOf(records);
  assert.deepEqual(
    tables.map((t) => [t.worker, t.path, t.sockets.map((s) => s.address)]),
    [
      [false, '0', [`${CHAT}0`, CHAT]],
      [true, '0/w1', [CHAT]],
    ],
  );
});

test('the engine reads the table that the tape has', () => {
  const tables = tablesOf([
    ...begin(),
    ...connection(7, CHAT, talk, { end: { type: 0, reason: Buffer.from('bye') } }),
    ...connection(8, 'wss://t.example/none', [], { status: 403, end: { type: 0, result: 103, flags: 1006 } }),
  ]);
  const file = makeTapes([], undefined, [], tables);
  const [read] = readTables(file);
  assert.deepEqual([read.url, read.path, read.worker, read.sockets], [PAGE, '0', false, true]);
  assert.deepEqual(makeTapes([], undefined, [], [read]), file);
  // engine/socket_tape_test.cc reads this file.
  const kept = path.join(import.meta.dirname, 'data/sockets.c1rec');
  if (process.env.C1_WRITE_DATA) fs.writeFileSync(kept, file);
  assert.deepEqual(fs.readFileSync(kept), file);
});
