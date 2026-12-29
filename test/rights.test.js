// The file with what agents may see is read so that a fault in it, or a moment without it, shows nothing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { answerFor, CHANGED, hiddenIn, readRights } from '../src/rights.js';

function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-rights-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'C1 agents.json');
  const write = (rights) => fs.writeFileSync(file, typeof rights === 'string' ? rights : JSON.stringify(rights));
  return { dir, file, write };
}
const failing = (code) => () => {
  throw Object.assign(new Error(code), { code });
};

test('a profile without the file has nothing hidden, and one that lost it tells nothing', (t) => {
  const { dir, file, write } = profile(t);
  assert.deepEqual(hiddenIn(dir), []);
  assert.equal(readRights(path.join(dir, 'nowhere')).level, 'read');
  write({ level: 'read', hidden: ['bank.example'] });
  assert.deepEqual(hiddenIn(dir), ['bank.example']);
  fs.rmSync(file);
  assert.throws(() => hiddenIn(dir), /is gone/);
  assert.equal(readRights(dir).level, 'off');
  write({ level: 'read', hidden: [] });
  assert.deepEqual(hiddenIn(dir), []);
});

test('a moment in which the file is busy or not there does not count', (t) => {
  const { dir, write } = profile(t);
  write({ level: 'read', hidden: ['bank.example'] });
  const { readFileSync } = fs;
  for (const code of ['EBUSY', 'ENOENT', 'EPERM']) {
    const mock = t.mock.method(fs, 'readFileSync');
    for (let i = 0; i < 3; i++) mock.mock.mockImplementationOnce(failing(code), i);
    assert.deepEqual(hiddenIn(dir), ['bank.example'], code);
    assert.equal(mock.mock.callCount(), 4);
    mock.mock.restore();
  }
  assert.equal(fs.readFileSync, readFileSync);
});

test('what is no list of rights allows nothing, and the reason quotes nothing of it', (t) => {
  const { dir, write } = profile(t);
  const names = ['bank.example', { hidden: 'bank.example' }, { hidden: ['bank.example', 7] }, { hidden: ['a b'] }];
  const lists = [{ hidden: ['https://bank.example/'] }, { hidden: [''] }, { sites: 'bank.example' }];
  for (const rights of ['', 'null', '[]', '{"hidden":["bank.exa', ...names, ...lists]) {
    write(typeof rights === 'object' ? { level: 'read', ...rights } : rights);
    assert.equal(readRights(dir).level, 'off', JSON.stringify(rights));
    assert.throws(() => hiddenIn(dir), (e) => /cannot be read/.test(e.message) && !e.message.includes('bank')); // prettier-ignore
  }
});

test('names are spelled as addresses spell them', (t) => {
  const { dir, write } = profile(t);
  write({ level: 'read', hidden: ['*.Bank.Example.', 'b\u00fccher.example', 'shop.example:443', 'a.example:8080'] });
  assert.deepEqual(hiddenIn(dir), ['bank.example', 'xn--bcher-kva.example', 'shop.example', 'a.example:8080']);
});

test('a list that the browser put aside keeps everything closed until the person chooses again', (t) => {
  const { dir, file, write } = profile(t);
  fs.writeFileSync(`${file}.broken`, '{');
  assert.throws(() => hiddenIn(dir), /put aside/);
  write({ level: 'off', hidden: [] });
  assert.throws(() => hiddenIn(dir), /put aside/);
  write({ level: 'read', hidden: [] });
  assert.deepEqual(hiddenIn(dir), []);
});

test('one answer has one list: what is hidden meanwhile stays hidden, and the answer is not given', async (t) => {
  const { dir, write } = profile(t);
  const [open, one, two] = [[], ['one.example'], ['two.example']];
  const seen = [];
  const during = (...lists) =>
    answerFor(dir, async () => {
      for (const hidden of lists) {
        write({ level: 'read', hidden });
        seen.push(hiddenIn(dir).join());
        await null;
      }
      return 'told';
    });
  write({ level: 'read', hidden: open });
  await assert.rejects(during(one, open), { message: CHANGED });
  write({ level: 'read', hidden: one });
  await assert.rejects(during(two), { message: CHANGED });
  write({ level: 'read', hidden: [...one, ...one] });
  assert.equal(await during(open), 'told');
  assert.deepEqual(seen, ['one.example', 'one.example', 'one.example,two.example', 'one.example']);
  assert.deepEqual(hiddenIn(dir), open, 'and the next answer has the new one');
});

test('a site that is allowed while the agent waits counts at once', async (t) => {
  const { dir, write } = profile(t);
  write({ level: 'ask', sites: [] });
  const told = await answerFor(dir, async () => {
    write({ level: 'ask', sites: ['shop.example'] });
    return readRights(dir).sites;
  });
  assert.deepEqual(told, ['shop.example']);
});
