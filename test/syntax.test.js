// What the C1 page colours: what a part of a text is there for, and that no letter of it is lost on the way.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { copyInterface } from '../scripts/interface.js';

// As much of an element as is used to draw.
class Fake {
  constructor(tag) {
    Object.assign(this, { tag, children: [], props: {} });
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.children = children;
  }
  setAttribute(name, value) {
    this.props[name] = value;
  }
  get textContent() {
    return textOf(this.children);
  }
}
const textOf = (nodes) => nodes.map((n) => n.textContent ?? n).join('');
let seen; // What the page calls when a part comes into sight
Object.assign(globalThis, {
  Node: Fake,
  document: { createElement: (tag) => new Fake(tag) },
  getSelection: () => ({ isCollapsed: true }),
  IntersectionObserver: class {
    constructor(call) {
      seen = (target) => call([{ target, isIntersecting: true }]);
    }
    observe() {}
    unobserve() {}
  },
});

// The files lie beside each other in the browser only.
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-syntax-'));
copyInterface(folder);
process.once('exit', () => fs.rmSync(folder, { recursive: true, force: true }));
const load = (name) => import(pathToFileURL(path.join(folder, 'c1-interface', name)));
const syntax = await load('syntax.js');
const { lineOf } = await load('code-line.js');
const { CONTINUED, layoutOf } = await load('code-layout.js');
const { jsonLayout } = await load('json-text.js');
const { cssLayout } = await load('css-layout.js');
const { dump } = await load('copy.js');
const { filterOf } = await load('filter.js');

// [text, role] for everything that has one.
function rolesOf(text, { tokens }) {
  const { size, starts, ends } = tokens;
  const all = Array.from({ length: size }, (_, n) => [text.slice(starts[n], ends[n]), syntax.roleOf(text, tokens, n)]);
  return all.filter(([, role]) => role && !role.startsWith('bracket'));
}
const drawnAs = (nodes) => nodes.filter((n) => n.props).map((n) => [n.textContent, n.props.class]);

test('code is coloured by what its parts are there for', () => {
  const text = 'const a = { b: 1, c: f(x) ? y : null }; switch (a) { case k: go(`t`, /r/, true) } // end';
  assert.deepEqual(rolesOf(text, layoutOf(text)), [
    ['const', 'keyword'],
    ['b', 'name'],
    ['1', 'number'],
    ['c', 'name'],
    ['f', 'call'],
    ['null', 'constant'],
    ['switch', 'keyword'],
    ['case', 'keyword'],
    ['go', 'call'],
    ['`t`', 'string'],
    ['/r/', 'string'],
    ['true', 'constant'],
    ['// end', 'comment'],
  ]);
  const json = '{"a": "b", "c": [true, null, -1.5]}';
  assert.deepEqual(rolesOf(json, jsonLayout(json)), [
    ['"a"', 'name'],
    ['"b"', 'string'],
    ['"c"', 'name'],
    ['true', 'constant'],
    ['null', 'constant'],
    ['-1.5', 'number'],
  ]);
});

test('only a declaration of a style sheet has a name', () => {
  const css = 'a:hover { color: red; margin:0 }';
  const names = rolesOf(css, cssLayout(css))
    .filter(([, role]) => role === 'name')
    .map(([name]) => name);
  assert.deepEqual(names, ['color', 'margin']);
});

test('two brackets that belong together have one colour, and the next ones another', () => {
  for (const [text, layout] of [
    ['f([{a: (1)}], [2])', layoutOf],
    ['[[{"a": [1]}], [2]]', jsonLayout],
  ]) {
    const { tokens } = layout(text);
    const roles = Array.from({ length: tokens.size }, (_, n) => n).filter((n) => tokens.mates[n] > n);
    assert.ok(roles.length >= 5);
    for (const n of roles) assert.equal(tokens.rings[n], tokens.rings[tokens.mates[n]]);
    assert.deepEqual([...new Set(roles.map((n) => tokens.rings[n]))].sort(), [0, 1, 2]);
  }
});

test('a line keeps its letters, and an address in it says where it leads', () => {
  const doc = (text, layout) => ({ text, layout, places: { placeOf: () => ({ line: 1, column: 1 }) } });
  const state = { asIs: true, closed: new Set(), chosen: -1, hits: [], hitSize: 0 };
  const marks = { sites: [], calls: [], functions: [] };
  const line = (text, layout, more) => lineOf(doc(text, layout), 0, { ...state, ...more }, marks, {}).children[1];
  const text = 'get("https://a.example/x?b=1#c", 2); // see (http://b.example/).';
  const node = line(text, layoutOf(text));
  assert.equal(node.textContent, text);
  const links = node.children.filter((n) => n.props?.['data-link']);
  assert.deepEqual(links.map((n) => n.textContent), ['https://a.example/x?b=1#c', 'http://b.example/']); // prettier-ignore
  // In JSON a stroke can stand behind a backslash.
  const json = String.raw`{"u":"https:\/\/a.example\/x"}`;
  const [link] = line(json, jsonLayout(json)).children.filter((n) => n.props?.['data-link']);
  assert.equal(link.props['data-link'], 'https://a.example/x');
  // A text without tokens is parted where the pane ends, also inside an address: each part leads to all of it.
  const plain = 'see https://a.example/long/path now';
  const tokens = { size: 0, starts: [], ends: [] };
  const raw = { size: 2, at: [0, 20], token: [0, 0], indent: [0, CONTINUED], fold: [0, 0] };
  const wrapped = doc(plain, { raw, tokens });
  const parts = [0, 1].flatMap((n) => lineOf(wrapped, n, state, marks, {}).children[1].children);
  assert.deepEqual(
    parts.filter((n) => n.props?.['data-link']).map((n) => [n.textContent, n.props['data-link']]),
    [['https://a.exampl', 'https://a.example/long/path'], ['e/long/path', 'https://a.example/long/path']],
  ); // prettier-ignore
  // What is asked with it finds the request.
  const fits = filterOf('url:https://a.example/x?b=1');
  const ask = (url) => fits({ kind: 'send', url }, 0);
  assert.deepEqual([ask('https://a.example/x?b=1'), ask('https://a.example/x?b=2')], [true, false]);
  // A long line is drawn up to a limit, also when all of it is one text.
  const long = `"${'https://a.example/ '.repeat(1000)}"`;
  assert.match(line(long, layoutOf(long), { asIs: false }).textContent, /^"https.*… 16K more characters$/);
});

test('an address and a command are drawn letter for letter', () => {
  const urls = [
    'https://a.example/x/y?b=1&c=&&d&e=f=g#top',
    'wss://user@a.example:8443',
    'data:text/plain,a?b=c',
    `https://a.example/?${Array.from({ length: 1000 }, (_, n) => `p${n}=${n}`).join('&')}`,
    '',
  ];
  for (const url of urls) assert.equal(textOf(syntax.addressParts(url)), url);
  assert.deepEqual(drawnAs(syntax.addressParts('https://a.example/x?b=1')), [
    ['https://', 'soft'],
    ['a.example', 'is-host'],
    ['/x', 'is-path'],
    ['?', 'soft'],
    ['b', 'is-name'],
    ['=', 'soft'],
    ['1', 'is-string'],
  ]);
  const text = 'when !r1: -> 177 | r2[0] = "a -> b" + f(3); -> 12';
  const drawn = syntax.does(text);
  assert.equal(textOf(drawn), text);
  const roles = Object.fromEntries(drawnAs(drawn));
  assert.equal(roles['-> 177'], 'is-call');
  assert.equal(roles['"a -> b"'], 'is-string');
});

test('bytes get their colours when they are seen, and stay the same text', () => {
  const hex = Array.from({ length: 1000 }, (_, n) => (n % 256).toString(16).padStart(2, '0')).join('');
  const blocks = syntax.bytesDrawn(hex);
  assert.equal(textOf(blocks), dump(hex));
  for (const block of blocks) seen(block);
  assert.equal(textOf(blocks), dump(hex));
  const classes = new Set(blocks[0].children.filter((n) => n.props).map((n) => n.props.class));
  assert.deepEqual([...classes].sort(), ['is-keyword', 'is-number', 'is-string', 'soft']);
});
