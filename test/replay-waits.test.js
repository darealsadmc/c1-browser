// How long a replay waits for what comes next in the recording, when it never comes or comes far too early. Local pages
// only.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { tell } from '../src/replay.js';
import { old, page, site, tellOther } from './replay-site.js';

const HAS = 'out.order = []; const has = navigator.hardwareConcurrency !== 77;';

// The recording has timers that the changed replay never sets. What comes after them may not wait for ever.
test('what never comes is passed over, and the order goes on behind it', { timeout: 120000 }, async (t) => {
  const timers = Array.from({ length: 12 }, (_, i) => {
    const line = `setTimeout(() => out.order.push(${i}), ${20 + i * 10});`;
    return i % 5 === 2 ? `if (has) ${line}` : line;
  });
  const visit = await site(t, page([HAS, ...timers, 'setTimeout(send, 400);'].join('\n')));
  const first = await visit();
  if (old(t, first)) return;
  const again = await visit(tellOther(first, 77));
  assert.deepEqual(
    again.given.order,
    first.given.order.filter((n) => n % 5 !== 2),
  );
  assert.deepEqual(again.config.replay.gaveUp, []);
});

// Eleven times a second of waiting would be eleven seconds, and more than five in a row would give the order up.
test('the same thing that never comes costs the patience once', { timeout: 120000 }, async (t) => {
  const code = `${HAS} let n = 0;
    if (has) { const every = setInterval(() => { out.order.push('lost'); if (++n === 11) clearInterval(every); }, 20); }
${Array.from({ length: 11 }, (_, i) => `    setTimeout(() => out.order.push(${i}), ${30 + i * 20});`).join('\n')}
    setTimeout(send, 600);`;
  const visit = await site(t, page(code));
  const first = await visit();
  if (old(t, first)) return;
  const again = await visit(tellOther(first, 77));
  assert.deepEqual(
    again.given.order,
    first.given.order.filter((what) => what !== 'lost'),
  );
  assert.deepEqual(again.config.replay.gaveUp, []);
  assert.ok(again.took - first.took < 5000, `${first.took} ms, and ${again.took} ms in the replay`);
});

test('a run that is another one gives the order up, and the report says where', { timeout: 120000 }, async (t) => {
  const lost = Array.from({ length: 9 }, (_, i) => `if (has) setTimeout(() => out.order.push('lost'), ${20 + i * 5});`);
  const code = [HAS, ...lost, "setTimeout(() => { out.order.push('last'); send(); }, 300);"].join('\n');
  const visit = await site(t, page(code));
  const first = await visit();
  if (old(t, first)) return;
  // The timers of the frame are held one by one here, and each in front of them is another one that never comes.
  const { given, took, config } = await visit(tellOther(first, 77));
  assert.deepEqual(given.order, ['last']);
  assert.ok(took - first.took < 15000, `${first.took} ms, and ${took} ms in the replay`);
  if (config.replay.gaveUp.length)
    assert.match(tell(config.replay).join(' '), /given up in one thread.*It waited for "task /);
});

// In a replay the answer is there at once, hundreds of turns before its time.
test('a script waits for its turn however far away it is', { timeout: 120000 }, async (t) => {
  const code = `let a = 0, b = 0; window.out = out;
    const one = setInterval(() => { a++; }, 4);
    const two = setInterval(() => { b++; }, 4);
    window.done = () => { out.ticks = [a, b]; clearInterval(one); clearInterval(two); send(); };
    document.head.append(Object.assign(document.createElement('script'), { src: '/late.js' }));`;
  const visit = await site(t, page(code), {
    '/late.js': async (q, r) => {
      await sleep(3000);
      r.setHeader('content-type', 'text/javascript');
      r.end('done();');
    },
  });
  const first = await visit();
  if (old(t, first)) return;
  const at = first.turns.findIndex((what) => /^script .*late\.js/.test(what));
  assert.ok(at > 256, `the case is there: the script is turn ${at}`);
  const again = await visit(first.store.instance(first.id));
  assert.deepEqual(again.given.ticks, first.given.ticks, tell(again.config.replay).join('\n'));
});
