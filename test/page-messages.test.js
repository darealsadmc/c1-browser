// Messages that only the recording of the engine has: of data channels and WebTransport.
import assert from 'node:assert/strict';
import test from 'node:test';
import { RealmPlaces } from '../src/hidden-places.js';
import { PageMessages } from '../src/page-messages.js';
import { sentIn } from '../src/sent-fields.js';
import { Store } from '../src/store.js';

const PAGE = { process: 7, stream: 1, realm: 1 };
const bytes = (text) => new Uint8Array(Buffer.from(text));
const peer = (type, flags, text, total = text.length) => ({
  kind: 'PeerData',
  time: 1,
  ...PAGE,
  fields: { type, flags, name: 'my chat', value: bytes(text), total },
});
const page = { url: 'https://shop.example/', origin: 'https://shop.example', frame: 'F1', top: 'F1', path: '0' };
const network = (kind, fields) => ({ kind, time: 1, fields });
const URL_ = 'https://t.example/wt?q=1';

test('what a page sent through a data channel and WebTransport is kept and compared', (t) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const instance = store.insert('instances', { url: 'https://t.example/', started: '1', ended: '2', config: '{}' });
  const messages = new PageMessages();
  const places = new RealmPlaces();
  places.add(PAGE.process, page, 1);
  for (const record of [
    { kind: 'RealmBegin', time: 1, ...PAGE, fields: page },
    peer(3, 1, 'v=0 offer'),
    peer(1, 1, '{"width":1920}'),
    peer(1, 0, 'answer'),
    peer(2, 1, 'cut', 9),
    network('NetworkRequest', { task: 1, url: 'https://t.example/other', method: 'GET' }),
    network('NetworkRequest', { task: 2, url: URL_, method: 'WebTransport' }),
    network('SocketData', { task: 2, type: 2, flags: 3, offset: 0, value: bytes('datagram') }),
    network('SocketData', { task: 2, type: 2, flags: 2, offset: 0, value: bytes('back') }),
  ])
    messages.add(record);
  messages.keep(store, instance, places);
  const sent = sentIn(store, instance);
  assert.equal(sent['WebRTC webrtc:my%20chat message#1 data(json).width'], '1920');
  assert.equal(sent['WebRTC webrtc:my%20chat message#2 data'], 'cut');
  assert.equal(sent['WebTransport https://t.example/wt message#1 data'], 'datagram');
  assert.equal(sent['WebTransport https://t.example/wt#1 query.q'], '1');
  assert.ok(!Object.keys(sent).some((field) => /offer|other|message#3/.test(field)));
  const frames = store.all('SELECT direction FROM frames ORDER BY id').map((f) => f.direction);
  assert.deepEqual(frames, ['sent', 'received', 'sent', 'sent', 'received']);
  const whose = (name) => store.all(`SELECT DISTINCT place FROM ${name} ORDER BY place`).map((row) => row.place);
  assert.deepEqual(whose('frames'), ['["shop.example"]', '["t.example","shop.example"]']);
  assert.deepEqual(whose('requests'), ['["t.example","shop.example"]']);
  const seen = (site) => store.askedBy(() => [site], () => store.all('SELECT id FROM frames').length); // prettier-ignore
  assert.deepEqual([seen('other.example'), seen('t.example'), seen('shop.example')], [5, 3, 0]);
  const [gap] = store.all('SELECT * FROM gaps WHERE instance=?', instance);
  assert.equal(gap.detail, '1 message was not kept whole');
});
