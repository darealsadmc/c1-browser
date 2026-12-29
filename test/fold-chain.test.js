import assert from 'node:assert/strict';
import test from 'node:test';
import { foldChain } from '../src/fold-chain.js';
import { whyOf } from '../src/overview.js';
import { render } from '../src/untrusted.js';

const who = (names) => [...names].map((fn) => ({ fn, url: 'https://a.example/a.js', line: 1, column: 0 }));
const calls = (names) => who(names).map((x) => ({ what: 'called from', who: x }));
const told = (steps) => steps.map((s) => (s.who ? s.who.fn : s.what));

test('functions that stand in the stack already are named once', () => {
  const chain = [{ what: 'a script sent it', who: who('a')[0] }, ...calls('bcde'), { what: 'a timer went off' }];
  assert.deepEqual(told(foldChain(who('abcde'), chain)), [
    'a',
    'called from the same 4 functions as 2 to 5 of stack',
    'a timer went off',
  ]);
});

test('a run from earlier in the chain is found, and its numbers fit the chain that is shown', () => {
  const chain = [...calls('bcd'), { what: 'a timer went off' }, ...calls('xyzw'), { what: 'a message arrived' }, ...calls('qyzwv')]; // prettier-ignore
  const short = foldChain(who('abcd'), chain);
  assert.deepEqual(told(short), [
    ...['called from the same 3 functions as 2 to 4 of stack', 'a timer went off', 'x', 'y', 'z', 'w', 'a message arrived', 'q'], // prettier-ignore
    ...['called from the same 3 functions as 4 to 6 of because', 'v'],
  ]);
  assert.deepEqual(told(short.slice(3, 6)), ['y', 'z', 'w']);
});

test('nothing is folded that is short, or that is another place', () => {
  const other = [{ what: 'called from', who: { ...who('b')[0], line: 2 } }, ...calls('cd')];
  assert.deepEqual(foldChain(who('abcd'), other), other);
  const gap = [{ gap: 'the recording began later' }, ...calls('cd')];
  assert.deepEqual(foldChain(undefined, gap), gap);
  assert.deepEqual(foldChain([], undefined), []);
});

test('the answer of why has the short chain, in words of ours', () => {
  const x = { event: 1, at: 5, kind: 'send', url: 'https://a.example/x', who: who('a')[0], stack: who('abcd'), why: calls('bcd') }; // prettier-ignore
  const { because } = render(whyOf(x, { instance: 1, pages: [], started: 0 }, String), true);
  assert.deepEqual(because, [{ what: 'called from the same 3 functions as 2 to 4 of stack' }]);
});
