// Which changes of the VM view are places for back and forward, and what coming back restores.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { Tracer } = await pageModule('tracer.js');

function tracerWith(steps) {
  const places = [];
  let tracer;
  const move = (change) => {
    change();
    places.push(tracer.place);
  };
  tracer = new Tracer(() => {}, () => {}, undefined, move); // prettier-ignore
  tracer.meta = { steps };
  return { tracer, places };
}

test('a jump, a part and a VM are places, a walk and a setting are not', () => {
  const { tracer, places } = tracerWith(100);
  tracer.go(50);
  tracer.go(51, true);
  tracer.set({ changed: true });
  tracer.set({ pin: 51, against: 'pin' });
  tracer.set({ part: 'program' });
  tracer.set({ part: 'program' });
  tracer.go(500);
  assert.deepEqual(places.map((p) => [p.part, p.n]), [['steps', 50], ['program', 51], ['program', 99]]); // prettier-ignore
});

test('coming back keeps what a person said about this VM, and drops it for another one', () => {
  const { tracer, places } = tracerWith(100);
  tracer.go(20);
  tracer.say('registers', 'stack');
  tracer.go(30);
  tracer.stand(places[0]);
  assert.deepEqual([tracer.now.n, tracer.now.choices], [20, { registers: 'stack' }]);
  tracer.stand({ ...places[0], dispatcher: 2 });
  assert.deepEqual([tracer.now.dispatcher, tracer.now.choices], [2, {}]);
  assert.equal(places.length, 2, 'going back is no step itself');
});
