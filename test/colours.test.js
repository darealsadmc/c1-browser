// The colours of the C1 page: read from its style sheets and computed, never judged by eye. Text has to be readable
// on everything it stands on, and what a reader has to tell apart must stay apart for people who see no red, green or
// blue.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const FOLDER = path.join(import.meta.dirname, '../interface');
const SHEETS = fs.readdirSync(FOLDER).filter((name) => name.endsWith('.css'));
const read = (name) => fs.readFileSync(path.join(FOLDER, name), 'utf8').replaceAll(/\/\*[^]*?\*\//g, '');
const ROOT = /:root \{([^]*?)\n\}/;
const THEMES = ['light', 'dark'];

// --- The colours as the sheets name them: { light: { card: [r, g, b] }, dark: … }, each part from 0 to 1
const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
function coloursIn(css) {
  const [, root] = ROOT.exec(css);
  const pairs = [...root.matchAll(/--([\w-]+): light-dark\((#[\da-f]{6}), (#[\da-f]{6})\);/g)];
  return Object.fromEntries(
    THEMES.map((theme, n) => [theme, Object.fromEntries(pairs.map((p) => [p[1], rgb(p[2 + n])]))]),
  );
}
const COLOURS = coloursIn(read('style.css'));
const over = (top, below, share) => top.map((part, n) => part * share + below[n] * (1 - share));

// --- How bright, how far apart
const straight = (part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
const times = (matrix, v) => matrix.map((row) => row.reduce((sum, n, k) => sum + n * v[k], 0));
/** The contrast of WCAG 2, from 1 to 21. */
function contrast(a, b) {
  const [low, high] = [a, b].map((c) => times([[0.2126, 0.7152, 0.0722]], c.map(straight))[0]).sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}
// What is left of a colour without one of the three kinds of cones: Machado, Oliveira and Fernandes, 2009.
const SIGHTS = {
  all: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  'no red': [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  'no green': [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  'no blue': [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
}; // prettier-ignore
// Oklab, in which equal distances look about equally far.
const CONES = [
  [0.4122214708, 0.5363325363, 0.0514459929],
  [0.2119034982, 0.6806995451, 0.1073969566],
  [0.0883024619, 0.2817188376, 0.6299787005],
];
const LAB = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
];
function distance(a, b, sight = 'all') {
  const [x, y] = [a, b].map((c) => {
    const seen = times(SIGHTS[sight], c.map(straight)).map((part) => Math.min(1, Math.max(0, part)));
    return times(LAB, times(CONES, seen).map(Math.cbrt));
  });
  return 100 * Math.hypot(...x.map((part, k) => part - y[k]));
}

/** Calls `check` for both themes and fails once, with everything that is wrong. */
function everywhere(check) {
  const wrong = THEMES.flatMap((theme) => check(COLOURS[theme]).map((what) => `${theme}: ${what}`));
  assert.deepEqual(wrong, []);
}
const below = (least, list) =>
  list.filter(([, value]) => value < least).map(([what, value]) => `${what} has ${value.toFixed(2)}, not ${least}`);

// --- What stands on what
const CODE = (c) => ({
  ...Object.fromEntries(['page', 'card', 'stripe', 'hover', 'accent-wash', 'hit'].map((name) => [name, c[name]])),
  'a value from a browser API': over(c.take, c.card, 0.16),
  ...Object.fromEntries(MARKS.map((name) => [`a row with ${name}`, over(c[name], c.card, 0.1)])),
});
const MARKS = ['mark-red', 'mark-orange', 'mark-yellow', 'mark-green', 'mark-blue'];
const BAR = 0.2; // How strong the bar behind a name is
const WORDS = ['ink', 'soft', 'accent', 'good', 'bad', 'differs'];
const KINDS = ['run', 'take', 'send', 'store', 'message'];
// Of requests, in a chart where any two can lie on each other. What is wrong never looks like one of them.
const TYPES = ['page', 'script', 'data', 'image', 'style', 'other'].map((type) => `type-${type}`);
const isCode = (name) => name.startsWith('syn-');
const on = (c, names, grounds) =>
  names.flatMap((name) => Object.entries(grounds).map(([ground, colour]) => [`${name} on ${ground}`, contrast(c[name], colour)])); // prettier-ignore
const plain = (c, ...names) => Object.fromEntries(names.map((name) => [name, c[name]]));

test('text can be read on all it stands on', () => {
  assert.ok(Object.keys(COLOURS.light).filter(isCode).length >= 12);
  everywhere((c) => [
    ...below(4.5, on(c, [...WORDS, ...Object.keys(c).filter(isCode)], CODE(c))),
    ...below(4.5, on(c, WORDS, plain(c, 'raise'))),
    ...below(4.5, on(c, ['on-chosen'], plain(c, 'chosen'))),
    ...below(4.5, on(c, ['card'], plain(c, 'accent', 'differs'))),
    ...below(4.5, on(c, ['ink'], { 'a part that differs': over(c.differs, c.card, 0.1) })),
    ...below(
      4.5,
      on(
        c,
        ['ink', 'soft'],
        Object.fromEntries(['take', 'send', 'soft'].map((n) => [`a bar of ${n}`, over(c[n], c.card, BAR)])),
      ),
    ),
  ]);
});
test('marks, the edge of a field and the chosen row are seen', () => {
  const grounds = (c) => plain(c, 'page', 'card', 'stripe', 'hover', 'accent-wash');
  everywhere((c) => [
    ...below(3, on(c, KINDS, grounds(c))),
    ...below(3, on(c, TYPES, plain(c, 'page', 'card'))),
    ...below(3, on(c, ['edge', ...MARKS], plain(c, 'page', 'card'))),
    ...below(3, on(c, ['chosen'], plain(c, 'card', 'stripe'))),
  ]);
});

test('all colours of a text give way on the chosen row', () => {
  const rule = /\.row\[aria-selected="true"\]:not\([^{]*\{([^}]*)\}/.exec(read('style.css'))[1];
  const turned = new Set([...rule.matchAll(/--([\w-]+): var\(--on-chosen\)/g)].map((m) => m[1]));
  const texts = [...WORDS, ...KINDS, ...Object.keys(COLOURS.light).filter(isCode)];
  assert.deepEqual(
    texts.filter((name) => !turned.has(name)),
    [],
  );
});

const DISTANT = { all: 15, 'no red': 8, 'no green': 8, 'no blue': 6 };
test('kinds of events, and types of requests, are told apart by everybody', () => {
  const pairs = [KINDS, [...TYPES, 'bad']].flatMap((all) => all.flatMap((a, k) => all.slice(k + 1).map((b) => [a, b])));
  const near = (c, [a, b]) =>
    Object.entries(DISTANT).flatMap(([sight, least]) => below(least, [[`${a} and ${b}, ${sight}`, distance(c[a], c[b], sight)]])); // prettier-ignore
  everywhere((c) => pairs.flatMap((pair) => near(c, pair)));
});
// Quotes, brackets and places tell them apart as well, so what is near for some may be a little nearer.
test('what stands beside each other in code is told apart', () => {
  const pairs = ['name string', 'name number', 'name constant', 'keyword name', 'keyword call', 'keyword string', 'call name', 'host path', 'bracket-1 bracket-2', 'bracket-2 bracket-3', 'bracket-1 bracket-3']; // prettier-ignore
  everywhere((c) =>
    pairs.flatMap((pair) => {
      const [a, b] = pair.split(' ').map((name) => c[`syn-${name}`]);
      return Object.keys(SIGHTS).flatMap((sight) => below(sight === 'all' ? 15 : 6, [[`${pair}, ${sight}`, distance(a, b, sight)]])); // prettier-ignore
    }),
  );
});

test('every colour is written once, where all are, and every name that is used is there', () => {
  const sheets = new Map(SHEETS.map((name) => [name, read(name)]));
  const rules = [...sheets].map(([name, css]) => [name, name === 'style.css' ? css.replace(ROOT, '') : css]);
  const written = rules.flatMap(([name, css]) =>
    [...css.matchAll(/#[\da-f]{3,8}\b(?=[^{}]*\})|\b(?:rgb|hsl|oklch|light-dark)\(/gi)].map(([colour]) => `${name}: ${colour}`),
  ); // prettier-ignore
  assert.deepEqual(written, []);
  const scripts = fs.readdirSync(FOLDER).filter((name) => name.endsWith('.js'));
  const all = [...sheets.values(), ...scripts.map((name) => fs.readFileSync(path.join(FOLDER, name), 'utf8'))].join(
    '\n',
  );
  const known = new Set([...all.matchAll(/(?<![\w-])--([\w-]+)(?=:|', )/g)].map((m) => m[1]));
  const used = new Set([...all.matchAll(/var\(--([\w-]+)[,)]/g)].map((m) => m[1]));
  assert.deepEqual([...used].filter((name) => !known.has(name)), []); // prettier-ignore
});

test('each state of a request has a shape of its own, so that nobody needs its colour', () => {
  const css = read('style.css');
  const states = ['1xx', '2xx', '3xx', '4xx', '5xx', 'error', 'pending', 'unfinished'];
  const general = /\.dot\[data-state\] \{([^}]*)\}/.exec(css)[1];
  const shapes = states.map(
    (state) => css.match(new RegExp(`\\.dot\\[data-state="${state}"\\] \\{([^}]*)\\}`))?.[1] ?? general,
  );
  assert.equal(new Set(shapes).size, states.length);
  for (const state of states)
    assert.ok(css.includes(`--state-${state}:`) && css.includes(`var(--state-${state})`), state);
});
