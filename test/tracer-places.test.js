// Which changes of the VM view are places for back and forward, and what coming back restores.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { Tracer, faultTitle } = await pageModule('tracer.js');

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

test('steps that cannot be read are not called a script without a program', async () => {
  const worker = { postMessage: ({ to, ask }) => to && queueMicrotask(() => worker.onmessage({ data: { to, answer: ask === 'threads' ? answer : { error: 'no place was found' } } })) }; // prettier-ignore
  let answer = { error: 'part 2 is missing' };
  const read = async () => {
    const tracer = new Tracer(() => worker, () => {}); // prettier-ignore
    await tracer.want(800);
    return [tracer.error, faultTitle(tracer.threads)];
  };
  assert.deepEqual(await read(), ['part 2 is missing', 'The steps cannot be read']);
  answer = [{ name: '1:1', bytes: 5 }];
  assert.deepEqual(await read(), ['no place was found', 'No program found']);
});

test('a stop ends the reading and keeps the worker where the page shares memory with it, and a second one ends both', async (t) => {
  t.after(() => delete globalThis.crossOriginIsolated);
  for (const isShared of [true, false]) {
    globalThis.crossOriginIsolated = isShared;
    let [stops, ended, answer] = [null, 0, null];
    const worker = {
      terminate: () => ended++,
      postMessage(m) {
        if (m.ask === 'begin') stops = m.stops;
        if (m.ask === 'threads') queueMicrotask(() => this.onmessage({ data: { to: m.to, answer: [{ name: '1:1', bytes: 5 }] } })); // prettier-ignore
        if (m.ask === 'open') answer = (meta) => this.onmessage({ data: { to: m.to, answer: meta } });
      },
    };
    const tracer = new Tracer(() => worker, () => {}); // prettier-ignore
    const begin = async () => {
      const read = tracer.want(800);
      await new Promise((ok) => setTimeout(ok, 5));
      return read;
    };
    begin();
    await new Promise((ok) => setTimeout(ok, 20));
    tracer.stop();
    if (!isShared) {
      assert.deepEqual([stops, ended, tracer.error], [null, 1, 'Stopped']);
      continue;
    }
    assert.deepEqual([stops[0], ended, tracer.error, tracer.stage.stage], [1, 0, '', 'Stopping']);
    answer({ steps: 7, isStopped: true });
    await new Promise((ok) => setTimeout(ok, 5));
    assert.equal(tracer.meta.steps, 7, 'the part is shown');
    tracer.again();
    begin();
    await new Promise((ok) => setTimeout(ok, 20));
    assert.equal(stops[0], 0, 'a new reading is not stopped');
    tracer.stop();
    tracer.stop();
    assert.deepEqual([ended, tracer.error], [1, 'Stopped']);
  }
});

test('a row that was pressed is where the program stands at once, until another step is chosen', async () => {
  const asked = [];
  const worker = { postMessage: (m) => m.to && asked.push(m) };
  const say = (ask, answer) => {
    const { to } = asked.findLast((m) => m.ask === ask);
    worker.onmessage({ data: { to, answer } });
    return new Promise((ok) => setTimeout(ok));
  };
  const drawn = [];
  const tracer = new Tracer(() => worker, () => {}, undefined, undefined, (ms) => drawn.push(ms)); // prettier-ignore
  tracer.meta = { steps: 100 };
  tracer.moment.data = { n: 0, address: 0 };

  tracer.goAddress(9);
  assert.deepEqual([tracer.address, tracer.now.n, drawn], [9, 0, [0]]);
  await say('next', { n: 3 });
  assert.deepEqual([tracer.address, tracer.now.n], [9, 3]);
  tracer.moment.data = { n: 3, address: 9 };
  assert.equal(tracer.address, 9);

  // Another step while the answer is on its way: the press is forgotten.
  tracer.goAddress(15);
  tracer.go(50, true);
  await say('next', { n: 5 });
  assert.deepEqual([tracer.address, tracer.now.n], [9, 50]);

  // Two presses: the later one counts, whichever answer comes first.
  tracer.goAddress(12);
  tracer.goAddress(18);
  await say('next', { n: 6 });
  assert.deepEqual([tracer.address, tracer.now.n], [18, 6]);

  // An address that no step was at leaves everything as it was.
  tracer.moment.data = { n: 6, address: 18 };
  tracer.goAddress(99);
  await say('next', { error: 'never there' });
  assert.deepEqual([tracer.address, tracer.now.n], [18, 6]);
});
