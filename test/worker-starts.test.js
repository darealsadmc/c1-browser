// Several workers of one address: each gets the start that was its own, or nobody is named.
import assert from 'node:assert/strict';
import test from 'node:test';
import { WorkerStarts } from '../src/worker-starts.js';

// Tells what happens in one process, step by step. `who` is the function that starts, `cause` its reason.
function told() {
  const starts = new WorkerStarts();
  let time = 0;
  return {
    starts,
    ask: (url, who, { realm = '7:1:1', place = '0', cause = who, isFrame } = {}) =>
      starts.asked(url, { at: '7:1', cause, stack: [{ fn: who }], realm, place, time: ++time, isFrame }),
    begin: (stream, url, place) => starts.began(`7:${stream}`, { url, place, time: ++time }),
    who: (stream, url) => {
      const found = starts.of(`7:${stream}`, url);
      return found?.isUnsure ? 'unsure' : found && (found.at ? found.stack[0].fn : `${found.stack[0].fn}, unsure why`);
    },
  };
}
const A = 'https://shop.example/a.js';
const B = 'https://shop.example/b.js';

test('two workers of one file that were started before either began are told apart by their numbers', () => {
  const { ask, begin, who } = told();
  ask(A, 'first');
  ask(A, 'second');
  begin(3, A, '0/w2');
  assert.equal(who(3, A), 'unsure', 'the first one can have ended before it began');
  begin(2, A, '0/w1');
  assert.deepEqual([who(2, A), who(3, A)], ['first', 'second']);
});

test('a worker of another file leaves the ones behind it to the starts behind it', () => {
  const { ask, begin, who } = told();
  ask(B, 'other');
  ask(A, 'first');
  ask(A, 'second');
  begin(4, A, '0/w3');
  begin(3, A, '0/w2');
  begin(2, B, '0/w1');
  assert.deepEqual([who(2, B), who(3, A), who(4, A)], ['other', 'first', 'second']);
});

test('a worker that never began does not give its start to another one', () => {
  const { ask, begin, who } = told();
  ask(A, 'lost');
  ask(A, 'second');
  ask(A, 'third');
  begin(3, A, '0/w2');
  begin(4, A, '0/w3');
  for (const stream of [3, 4]) assert.ok(['unsure', stream === 3 ? 'second' : 'third'].includes(who(stream, A)));
});

test('a frame and a page that was loaded again have numbers of their own', () => {
  const { ask, begin, who } = told();
  ask(A, 'page');
  begin(2, A, '0/w1');
  ask(A, 'frame', { realm: '7:1:2', place: '0/0' });
  begin(3, A, '0/0/w1');
  ask(A, 'again', { realm: '7:1:3' });
  begin(4, A, '0/w1');
  assert.deepEqual([who(2, A), who(3, A), who(4, A)], ['page', 'frame', 'again']);
});

test('one line that starts many is named, and that its reasons differ is said', () => {
  const { ask, begin, who } = told();
  for (const cause of [1, 1]) ask(A, 'pool', { cause });
  begin(3, A, '0/w2');
  assert.equal(who(3, A), 'pool');
  ask(B, 'pool', { cause: 1 });
  ask(B, 'pool', { cause: 2 });
  begin(4, B, '0/w4');
  assert.equal(who(4, B), 'pool, unsure why');
});

test('without places one start is right, and of several nobody is named', () => {
  const { ask, begin, who } = told();
  ask(A, 'first');
  begin(2, A);
  assert.equal(who(2, A), 'first');
  ask(A, 'second');
  begin(3, A);
  assert.deepEqual([who(2, A), who(3, A)], ['first', 'unsure']);
});

test('the address of a frame is not the start of a worker, and code that is none still finds who asked', () => {
  const { ask, begin, who } = told();
  ask(A, 'frame', { isFrame: true });
  begin(2, A, '0/w1');
  assert.deepEqual([who(2, A), who(1, A)], [undefined, 'frame']);
});

// Pages by chance: what is said has to be right, and has to be said most of the time.
test('in 2,000 pages by chance no wrong one is named', () => {
  let state = 7;
  const chance = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
  let [workers, named] = [0, 0];
  for (let page = 0; page < 2000; page++) {
    const { ask, begin, who } = told();
    const waiting = [];
    const right = [];
    const numbers = new Map();
    const start = (n) => {
      const loads = chance(3);
      const place = chance(3) ? '0' : '0/0';
      const realm = `${place} ${loads}`;
      const number = (numbers.get(realm) ?? 0) + 1;
      numbers.set(realm, number);
      const url = chance(3) ? A : B;
      // A worker from a data address has a number and no start.
      if (chance(8)) ask(url, `start ${n}`, { realm, place });
      else return;
      if (chance(6)) waiting.push({ stream: n + 2, url, place: `${place}/w${number}`, fn: `start ${n}` });
    };
    for (let n = 0; n < 7; n++) {
      start(n);
      while (waiting.length && chance(2)) {
        const [one] = waiting.splice(chance(waiting.length), 1);
        begin(one.stream, one.url, one.place);
        right.push(one);
      }
    }
    for (const { stream, url, fn } of right) {
      const found = who(stream, url);
      workers++;
      named += found === fn;
      assert.ok(found === fn || found === 'unsure', `${found} for ${fn}`);
    }
  }
  assert.ok(named / workers > 0.6, `${named} of ${workers}`);
  console.log(`${named} of ${workers} named`);
});
