// Functions of the language that change a text: which letter of the result came from where.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

// d is three letters made of Date.now, m three made of Math.random. A letter without a source is a dot, a small letter
// is a reading that went in, one with a star only picked the place.
const START = `const d = String(100 + Date.now() % 900), m = String(100 + Math.floor(Math.random() * 900));
const out = (value) => Symbol.for('' + value);\n`;
const said = async (code) => {
  const { recording } = await run(`${START}${code}`, true, undefined, ['--steps']);
  const { handed, odd } = follow(recording.records);
  assert.equal(odd, 0);
  const names = { 'Date.now': 'd', 'Math.random': 'm' };
  const sign = { value: '', maybe: '?', choice: '*' };
  const all = (from) => [...from].map(([name, how]) => (names[name] ?? name) + sign[how]).sort().join('') || '.'; // prettier-ignore
  return handed
    .at(-1)
    ?.pieces.map((p) => all(p.from) + (p.text.length > 1 ? p.text.length : ''))
    .join(' ');
};

const CASES = {
  "'ab' + d + 'cd'": '.2 d3 .2',
  "atob('YWJj' + 'eHl6') + d": '.6 d3',
  'decodeURIComponent(encodeURIComponent("\u00e4 " + d + "\u20ac"))': '.2 d3 .',
  "decodeURIComponent('%41' + d + '%42')": '. d3 .',
  "decodeURI('%41%2F' + d)": '.4 d3',
  "('ab' + d + 'cd').substr(1, 5)": '. d3 .',
  "('ab' + d + 'cd').substr(-3)": 'd .2',
  "('ab' + d).at(-1) + ('ab' + d).at(0)": 'd .',
  "('  ' + d + 'x ').trim()": 'd3 .',
  "(d + ' ').trimStart() + (' ' + d).trimEnd()": 'd3 .2 d3',
  // That there is a 0 in front follows from the length of d.
  "d.padStart(5, '0') + d.padEnd(5)": 'd*2 d6 d*2',
  "'ab'.padStart(5, m)": 'm3 .2',
  // Of a number it is not known which letter is which.
  "String.prototype.padStart.call(100 + Date.now() % 900, 5) + String.prototype.padEnd.call(+m, 5, 'x')": 'd5 m5',
  "(d + '-').repeat(2)": 'd3 . d3 .',
  "String(d + 'x') + (d + 'y').toString() + d.valueOf()": 'd3 . d3 . d3',
  "('a.' + d + '.b').replace('.', m)": '. m3 d3 .2',
  "('a.' + d + '.b').replaceAll('.', '--')": '.3 d3 .3',
  "('a.' + d + '.b').replace(/\\./g, '')": '. d3 .',
  "('a_' + d + '_b').replace(/_(\\d+)_/, '<$1|$&|$$>')": '.2 d3 .2 d3 .5',
  "('axa' + d).replace(/x|y/gi, (c) => c + m)": '.2 m3 . d3',
  "('a' + d + '=b').replace(/a(\\d+)(=)/, (all, x, y, at, text) => y + x + at + text)": '. d3 .2 d3 .3',
  "'xxxx'.replace(/x/g, () => m[1])": 'm4',
  "('a' + d + 'b,c' + m).split(/,/)[1]": '. m3',
  "('ab' + d + 'c').match(/../g)[1]": 'd2',
  "('ab' + d + 'c').slice(1, 3)": '. d',
};
for (const [code, want] of Object.entries(CASES))
  test(code, { skip }, async () => {
    if (code.startsWith('atob')) return; // The test program has no atob, see engine-payload.test.js
    assert.equal(await said(`out(${code});`), want);
  });

test('a reading that picks the place or is the pattern is not lost', { skip }, async () => {
  const codes = [
    "'abcdef'.slice(Date.now() % 3, 5)",
    "'abcabc'.replaceAll(String.fromCharCode(97 + Date.now() % 3), '-')",
    "'a1b2'.replace(new RegExp('[' + d + ']'), '')",
  ];
  for (const code of codes) assert.match((await said(`out(${code});`)) ?? 'nothing', /d/, code);
});
