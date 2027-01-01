// What core/src/taint says of the bytes of a text. The V8 of the tests has no TextEncoder, so a page in a real browser
// was recorded once, without its times and its address: test/data/bytes-of-a-text.json.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { skip } from './built-core.js';
import { fromCore } from './core-follow.js';

const file = new URL('./data/bytes-of-a-text.json', import.meta.url);
const revived = (_, v) => (typeof v?.base64 === 'string' ? Buffer.from(v.base64, 'base64') : v);
// For each value the page handed out: its pieces, with a sign for how Math.random() is in them: `*` for a piece that it
// gave and `?` for one that only hangs on it
const SIGN = { value: '*', choice: '?', maybe: '?' };
const shortly = ({ to, pieces }) =>
  `${to} ${pieces.map(({ text, from }) => text + [...from].map(([, how]) => SIGN[how]).join('')).join('|')}`;
const NUMBER = '1.4107471586326237';
const BYTES = [...NUMBER].map((letter) => `|${letter.charCodeAt(0)}*`);

test('the bytes of a text and how many there are', { skip }, () => {
  const { handed, odd } = fromCore(JSON.parse(fs.readFileSync(file, 'utf8'), revived));
  assert.equal(odd, 0);
  const zeros = Array(12).fill(0).join();
  assert.deepEqual(handed.map(shortly), [
    `HTMLDocument.title = =97,195,164,${BYTES.join('|,')}|,240,159,152,128`,
    'HTMLDocument.title = =|25*',
    `HTMLDocument.title = =${BYTES.slice(1).join('|,')}|,240,159,152,128`,
    `HTMLDocument.title = =${BYTES.join('|,')}|,${zeros}`,
    `SubtleCrypto.digest ${NUMBER}*`, // And not its length beside it
    'HTMLDocument.title = =|0,0,0,0*',
  ]);
});
