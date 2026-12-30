// What stays open for an agent between two calls is asked again with the list of hidden sites at every use. The replay
// that go_to_call opens has its own test, hidden-while-stepping.test.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { HIDDEN } from './hidden-visit.js';
import { OpenBrowser } from './open-browser.js';
import { Site } from './shop.js';

const SRC = path.join(import.meta.dirname, '../src');

// Everything that a function with verbs keeps for the next call, and what asks again.
const KEPT = {
  'channel.js': 'line control held: the browser ends the connection when a site is hidden (Agents::Narrower)',
  'deobfuscate-verbs.js': 'last: found() opens the script again first',
  'mcp.js':
    'listed agreed questions running: names of tools, the version of MCP, and answers that are under way (answerFor in rights.js)',
  'opened.js': 'kept without running: begins anew with another list',
  'recording-verbs.js': 'news: numbers and times only, the recording is opened again',
  'search-verbs.js': 'index: each recording in it says its sites, and is asked at every search',
  'step-verbs.js': 'stepper borrowed tapes whole timer: current() asks for all sites of the session',
  'target-verbs.js': 'index: digests, whose places are read from the store',
  'tool-verbs.js': 'interest: a timer that keeps the connection',
  'verbs.js':
    'withheld queue held sessions book secrets caution kept asked: a key, a queue, who decides, Sessions.of() asks first, ' +
    'NameBook asks for each name, secrets are only hidden with it, hosts for a question to the person, an answer that came too late and has the list of hidden sites in its key',
  'version-verbs.js': 'last: textOf() opens both scripts again first',
  'vm-recording.js': 'last traced: the list is a part of the key, and resolve() asks first',
  'wasm-verbs.js': 'kept: bytesOf() reads the module again first',
};
const VERBS = /^export (?:async )?function (?:\w*Verbs|vmOpener|opener|channel|harness|serveMcp)\([\s\S]*?^}$/gm;

test('everything that is kept for the next call is known', () => {
  const kept = {};
  for (const file of fs.readdirSync(SRC).filter((name) => name.endsWith('.js'))) {
    const verbs = [...fs.readFileSync(path.join(SRC, file), 'utf8').matchAll(VERBS)].join('\n');
    const names = [...verbs.matchAll(/^ {2}(?:let (\w+)|const (\w+) = new \w+\()/gm)].map((m) => m[1] ?? m[2]);
    if (names.length) kept[file] = names.join(' ');
  }
  const known = Object.entries(KEPT).map(([file, why]) => [file, why.split(':')[0]]);
  assert.deepEqual(kept, Object.fromEntries(known));
});

const WORD = 'secretInTheVault';
const CODE = `function pack(list){return "${WORD}"+list.length}pack([1]);`;
const MODULE = Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
function visit(more = '') {
  const site = new Site(`https://${HIDDEN}/`);
  const at = site.script(`https://${HIDDEN}/a.js`, CODE + more);
  site.read(at(1), 'Navigator', 'get language', WORD);
  site.script(`https://${HIDDEN}/m.wasm`, MODULE, { type: 2 });
  return site.end();
}
function hide(dir, hidden) {
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden }));
}

test('what an agent opened is refused at its next use once the site is hidden', async (t) => {
  const { call, dir, file, save } = desk(t, { typed: true, mask: false });
  const [one, two] = [visit(), visit('var later;')].map((bytes, n) => file(`visit${n}.c1rec`, bytes));
  new OpenBrowser(path.join(dir, 'data/profile')).write(visit());
  const saved = String(save([one]));
  const second = String(save([two]));
  hide(dir, []);
  const { scripts } = await call('show', { id: Number(saved) });
  const [script] = scripts.map((s) => s.id);
  const other = (await call('show', { id: Number(second) })).scripts[0].id;
  const uses = [
    ['events', { recording: 'live' }],
    ['news', { recording: 'live' }],
    ['events', { recording: one }],
    ['compare_code', { first: `${one}:1`, second: `${two}:1` }],
    ['compare_code', { first: `${saved}:${script}`, second: `${second}:${other}` }],
    ['wasm', { module: `${one}:2` }],
    ['seen_before', { recording: one, script: 1 }],
    ['search', { text: WORD }],
  ];
  const said = async ([verb, input]) => JSON.stringify(await call(verb, input).catch((e) => ({ error: e.message })));
  const before = [];
  for (const use of uses) before.push(await said(use));
  for (const n of [0, 2, 7]) assert.ok(before[n].includes(WORD), `${uses[n][0]} tells it before: ${before[n]}`);
  for (const [n, text] of before.entries()) assert.ok(!text.startsWith('{"error"'), `${uses[n][0]}: ${text}`);
  hide(dir, [HIDDEN]);
  for (const use of uses) {
    const text = await said(use);
    assert.ok(!text.includes(WORD) && !/pack|imports/.test(text), `${use[0]}: ${text.slice(0, 300)}`);
  }
});
