// What the service unpacks is what Node unpacks, and a small file that swells to something huge is refused.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { compared, skip } from './built-service.js';

const MOST = 1 << 20;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-unpack-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const unpacked = (packing, all) => {
  const files = all.map((bytes, n) => path.join(folder, `${packing}-${n}`));
  files.forEach((file, n) => fs.writeFileSync(file, all[n]));
  return compared('unpack', MOST, packing, ...files);
};
const byNode = (unpack) => (bytes) => {
  try {
    const all = unpack(bytes, { maxOutputLength: MOST });
    return `${all.length} ${zlib.crc32(all)}`;
  } catch (e) {
    return e.code === 'ERR_BUFFER_TOO_LARGE' ? 'TooLarge' : 'Broken';
  }
};
const WAYS = {
  br: [zlib.brotliCompressSync, zlib.brotliDecompressSync],
  zstd: [zlib.zstdCompressSync, zlib.zstdDecompressSync],
  gzip: [zlib.gzipSync, zlib.gunzipSync],
  deflate: [zlib.deflateSync, zlib.inflateSync],
};
const noise = (size) => {
  let n = 7;
  return Buffer.from({ length: size }, () => (n = (n * 48271) % 2147483647) & 255);
};
const TEXTS = [
  Buffer.alloc(0),
  Buffer.from('a'),
  Buffer.from('{"a":[1,2,3]}'.repeat(5000)),
  noise(70_000),
  fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'engine.js')),
  Buffer.alloc(MOST, 'ab'),
];

for (const [packing, [pack, unpack]] of Object.entries(WAYS)) {
  test(`${packing} is unpacked as Node does it, whole and damaged`, { skip }, () => {
    const whole = TEXTS.map((text) => pack(text));
    const [, , text] = whole;
    const turned = Array.from({ length: 60 }, (_, n) => {
      const bytes = Buffer.from(text);
      bytes[(n * 37) % bytes.length] ^= 1 << (n % 8);
      return bytes;
    });
    const summed = zlib.zstdCompressSync(text, { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } });
    const wrong = Buffer.from(summed);
    wrong[wrong.length - 1] ^= 1;
    const all = [
      ...whole,
      ...[1, 5, text.length >> 1, text.length - 1].map((end) => text.subarray(0, end)),
      ...(packing === 'zstd' ? [summed, wrong] : []),
      ...turned,
    ];
    const expected = all.map(byNode(unpack));
    // A bit that changes nothing in what comes out is not noticed by the library for zstd.
    const isSame = (said, n) => said === expected[n] || (packing === 'zstd' && said === expected[2]);
    assert.deepEqual(
      unpacked(packing, all).filter((said, n) => !isSame(said, n)),
      [],
    );
    assert.equal(expected.filter((said) => said === 'Broken').length > 10, true);
  });
  test(`a bomb in ${packing} is told as too large`, { skip }, () => {
    const bomb = pack(Buffer.alloc(200 << 20));
    assert.ok(bomb.length < 400_000, `${bomb.length} bytes`);
    assert.deepEqual(unpacked(packing, [bomb, pack(Buffer.alloc(MOST + 1))]), ['TooLarge', 'TooLarge']);
  });
}

test('several pieces of zstd are one text, as the browser reads them', { skip }, () => {
  const [one, two] = ['first, ', 'second'].map((text) => zlib.zstdCompressSync(text));
  const note = Buffer.from([0x50, 0x2a, 0x4d, 0x18, 3, 0, 0, 0, 1, 2, 3]);
  const both = Buffer.from('first, second');
  const expected = `${both.length} ${zlib.crc32(both)}`;
  const all = [
    Buffer.concat([one, two]),
    Buffer.concat([note, one, note, two, note]),
    Buffer.concat([one, note, two.subarray(0, 9)]),
  ];
  assert.deepEqual(unpacked('zstd', all), [expected, expected, 'Broken']);
});
