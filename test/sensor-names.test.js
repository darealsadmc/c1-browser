// The map of sensors names everything a page listens for that tells how its visitor moves and types.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

function listening(names) {
  const site = new Site();
  const line = site.script('https://cdn.example/a.js', 'function look(){}');
  for (const value of names)
    site.read(line(1), 'EventTarget', 'addEventListener', undefined, {
      kind: 'undefined',
      args: [{ value, kind: 'string' }],
    });
  return site.end();
}
async function missingIn(t, names) {
  const { call, file } = desk(t);
  const { pages } = await call('sensors', { recording: file('a.c1rec', listening(names)) });
  const told = pages.flatMap((p) => p.sensors.flatMap((s) => s.listens.map((l) => l.for)));
  return names.filter((name) => !told.includes(name));
}

test('the usual events of mouse, pointer, touch, keys, scrolling and motion are named', async (t) => {
  const names = [
    'mousemove',
    'click',
    'pointermove',
    'touchstart',
    'keydown',
    'input',
    'scroll',
    'wheel',
    'devicemotion',
  ];
  assert.deepEqual(await missingIn(t, names), []);
});

const SENSORS = {
  mouse: ['auxclick', 'mousemove', 'drop'],
  clipboard: ['copy', 'cut', 'paste'],
  keyboard: ['beforeinput', 'compositionstart', 'compositionend'],
  pointer: ['gotpointercapture', 'lostpointercapture'],
  scrolling: ['mousewheel', 'scrollend'],
  selection: ['selectstart', 'selectionchange'],
};

test('also those that tell of pasting, of composing letters and of the third button, each by its sensor', async (t) => {
  const { call, file } = desk(t);
  const { pages } = await call('sensors', { recording: file('a.c1rec', listening(Object.values(SENSORS).flat())) });
  const told = Object.fromEntries(pages[0].sensors.map((s) => [s.sensor, s.listens.map((l) => l.for)]));
  assert.deepEqual(told, SENSORS);
});

test('what tells nothing about a movement is no sensor', async (t) => {
  const names = ['load', 'message', 'copyright', 'cutoff', 'DOMContentLoaded'];
  assert.deepEqual(await missingIn(t, names), names);
});

test('two long values that differ only at their end are two', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const line = site.script('https://cdn.example/a.js', 'function look(){}');
  for (const end of ['A', 'B', 'B']) site.read(line(1), 'InputEvent', 'get data', `${'x'.repeat(5000)}${end}`);
  const { pages } = await call('sensors', { recording: file('a.c1rec', site.end()) });
  assert.equal(pages[0].sensors[0].reads[0].values, 2);
});
