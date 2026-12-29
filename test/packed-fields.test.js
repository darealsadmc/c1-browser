// The rows about packed fields in the details of a request. The shapes are those that src/flows.js gives.
import assert from 'node:assert/strict';
import test from 'node:test';
import { stateOf } from '../src/unwrap.js';
import { pageModule } from './page-files.js';

const { fieldRows, gapOf, headOf, measured } = await pageModule('packed-fields.js');
const nameOf = (id) => `call ${id}`;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

test('a field is one row, whichever lists it stands in, and the unknown ones come first', () => {
  const letters = { at: 'd', length: 800, signs: 64, bits: 5.9, unexplained: 493, limit: { unexplained: 24, all_bits: 100 } }; // prettier-ignore
  const rows = fieldRows({
    opened: [{ at: 'e', how: ['base64', 'JSON'] }],
    fields: [
      { at: 'e', size: 40, isPacked: true, sure: true, steps: [1, 2], missing: [] },
      { at: 'n', size: 9, isPacked: false, sure: false, steps: [3], missing: [] },
      {
        at: 'd',
        size: 800,
        isPacked: true,
        sure: false,
        steps: [4],
        missing: [{ from: 0, to: 12, of: 90, given_to: 4 }],
      },
    ],
    why: [letters],
  });
  assert.deepEqual(rows.map((r) => [r.at, r.state, r.layers.length, r.steps]), [['d', 'unknown', 0, [4]], ['e', 'packed', 2, [1, 2]], ['n', 'readable', 0, [3]]]); // prettier-ignore
  assert.equal(measured(rows[0].measured[0]), '800 letters, 64 different, 5.9 bits each; 493 not part of words, limit 24 letters and 100 bits in all'); // prettier-ignore
  assert.equal(fieldRows({ why: [{ at: '', isBytes: true, length: 9 }] })[0].at, 'whole body');
});

test('a field that was opened but still holds something unknown is unknown', () => {
  const [row] = fieldRows({ opened: [{ at: 'd', how: ['base64'] }], why: [{ at: 'd', isBytes: true, length: 600 }] });
  assert.equal(row.state, 'unknown');
  assert.equal(measured(row.measured[0]), '600 bytes that are no text');
});

test('a gap says where it is, what was given it and where it can be from', () => {
  const gap = { from: 0, to: 12, of: 90, given_to: 4 };
  assert.equal(gapOf(gap, nameOf), '0–12 of 90 given to call 4: no call seen that made it');
  assert.match(gapOf({ ...gap, made_by: 1 }, nameOf), /random, from call 1$/);
  assert.equal(measured({ numbers: 600, least: 0, most: 255, different: 239, limit: { numbers: 32 } }), '600 numbers from 0 to 255, 239 different, limit 32'); // prettier-ignore
});

test('what is too short to tell, or as long as a digest, is not called unknown', () => {
  const { undecided } = stateOf(JSON.stringify({ id: 'k3J9x', sum: 'd41d8cd98f00b204e9800998ecf8427e' }));
  const rows = fieldRows({ undecided });
  assert.deepEqual(rows.map((r) => [r.at, r.state, measured(r.measured[0])]), [
    ['id', 'undecided', '5 letters, 5 different, 2.3 bits each; told from 72 letters on'],
    ['sum', 'undecided', '32 hex digits, as long as an MD5'],
  ]); // prettier-ignore
  assert.equal(headOf({ state: 'undecided' }), 'Packed fields: undecided');
  // One that looks packed has the length it could be told from as well, and is told by the letters no word explains.
  const odd = Array.from({ length: 420 }, (_, i) => LETTERS[(i * i * 31 + i * 17 + (i >> 3) * 7) % 64]).join('');
  const [unknown] = fieldRows(stateOf(JSON.stringify({ sig: odd })));
  assert.equal(unknown.state, 'unknown');
  assert.match(measured(unknown.measured[0]), /^420 letters, \d+ different.*; \d+ not part of words, limit \d+ letters and \d+ bits in all$/); // prettier-ignore
  // Made by calls that were seen, but only in part: what is measured does not decide it.
  const [part] = fieldRows({ undecided, fields: [{ at: 'id', isPacked: true, sure: false, steps: [1], missing: [] }] });
  assert.equal(part.state, 'undecided');
});
