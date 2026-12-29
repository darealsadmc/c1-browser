import assert from 'node:assert/strict';
import test from 'node:test';
import { Planned } from '../interface/planned.js';

test('what is asked for several times is done once, at the earliest time', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let clock = 0;
  t.mock.method(performance, 'now', () => clock);
  const pass = (ms) => {
    clock += ms;
    t.mock.timers.tick(ms);
  };
  let done = 0;
  const planned = new Planned(() => done++);
  planned.in(5000);
  planned.in(200); // Before, this one was forgotten
  planned.in(900);
  pass(199);
  assert.equal(done, 0);
  pass(1);
  assert.equal(done, 1);
  pass(9000);
  assert.equal(done, 1, 'the later ones are over with it');
  planned.in(100);
  planned.cancel();
  pass(1000);
  assert.equal(done, 1);
  planned.in(100);
  pass(100);
  assert.equal(done, 2);
});
