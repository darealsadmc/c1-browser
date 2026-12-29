// Whether answers hide secrets is the choice of the person, and it counts from the next answer on.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LEVELS } from '../src/rights.js';
import { desk } from './desk.js';
import { pageModule } from './page-files.js';
import { leaksIn, planted } from './planted.js';

// The profile of a browser, with what it wrote about agents.
function profile(t, secrets) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-rights-'));
  const before = { C1_PROFILE: process.env.C1_PROFILE, C1_SECRETS: process.env.C1_SECRETS };
  const set = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  set({ C1_PROFILE: dir, C1_SECRETS: secrets });
  t.after(() => {
    set(before);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return (rights) => {
    const text =
      typeof rights === 'string' ? rights : JSON.stringify({ level: 'read', sites: [], hidden: [], ...rights });
    fs.writeFileSync(path.join(dir, 'C1 agents.json'), text);
  };
}
function visit(t) {
  const { call, file, verbs } = desk(t, { typed: true });
  const recording = file('visit.c1rec', planted());
  return { verbs, call, events: () => call('events', { recording, limit: 500 }) };
}
const shows = (answer) => leaksIn(JSON.stringify(answer)).length > 0;

test('a click counts from the next answer on, both ways', async (t) => {
  const write = profile(t);
  const { events, call } = visit(t);
  const seen = [];
  for (const redact of [true, false, true]) {
    write({ redact });
    const answer = await events();
    seen.push([shows(answer), typeof answer.hidden_values]);
    assert.match((await call('start')).redaction.note, redact ? /^on: / : /^off: /);
  }
  assert.deepEqual(seen, [
    [false, 'number'],
    [true, 'string'],
    [false, 'number'],
  ]);
  write({ redact: false });
  assert.match((await events()).hidden_values, /^off/);
  assert.doesNotMatch(JSON.stringify(await events()), /<hidden/);
});

test('without a choice secrets are hidden', async (t) => {
  const write = profile(t);
  const { events } = visit(t);
  assert.equal(shows(await events()), false, 'no file: C1 never ran');
  for (const rights of [{}, { redact: 'no' }, { redact: null }, { redact: 0 }]) {
    write(rights);
    assert.equal(shows(await events()), false, JSON.stringify(rights));
  }
  write('{"level": "act", "redact": fal');
  await assert.rejects(events(), /cannot be read/);
});

test('on a command line C1_SECRETS wins', async (t) => {
  const write = profile(t, '1');
  const { events } = visit(t);
  write({ redact: true });
  assert.equal(shows(await events()), true);
  process.env.C1_SECRETS = '0';
  write({ redact: false });
  assert.equal(shows(await events()), false);
});

test('no tool takes the setting', async (t) => {
  profile(t)({ redact: true });
  const { verbs } = visit(t);
  const names = Object.entries(verbs).flatMap(([name, { props }]) => [name, ...Object.keys(props)]);
  assert.deepEqual(names.filter((name) => /redact|secret|rights|mask/i.test(name)), []); // prettier-ignore
});

// Only what the view needs of a page.
class Fake {
  constructor(tag) {
    Object.assign(this, { tag, attributes: {}, children: [], style: {} });
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  addEventListener(name, run) {
    this[`on${name}`] = run;
  }
  append(...children) {
    this.children.push(...children);
  }
  get all() {
    return [this, ...this.children.filter((c) => c instanceof Fake).flatMap((c) => c.all)];
  }
}
test('the view offers the level without contents only where the browser knows it', async () => {
  const { levelsFor } = await pageModule('agents.js');
  const names = (now) => levelsFor(now).map(([name]) => name);
  assert.deepEqual(names({ level: 'read' }), ['off', 'read', 'ask', 'act']);
  assert.deepEqual(names({ level: 'read', levels: LEVELS }), LEVELS);
});
test('the view shows what holds, also in a browser that does not know the setting', async (t) => {
  const { document, Node } = globalThis;
  globalThis.Node = Fake;
  globalThis.document = { createElement: (tag) => new Fake(tag), createTextNode: String };
  t.after(() => {
    Object.assign(globalThis, { document, Node });
  });
  const { redaction } = await pageModule('agents.js');
  const drawn = (now) => {
    const sent = [];
    const app = { rights: () => now, setAgents: (next) => sent.push(next) };
    const buttons = redaction(app, now).all.filter((e) => 'data-redact' in e.attributes);
    const pressed = buttons.find((b) => b.attributes['aria-checked'] === 'true').attributes['data-redact'];
    return { buttons, pressed, sent };
  };
  assert.equal(drawn({ redact: true }).pressed, 'true');
  const off = drawn({ redact: false });
  assert.equal(off.pressed, 'false');
  off.buttons[0].onclick();
  assert.equal(off.sent[0].redact, true);
  const old = drawn({});
  assert.equal(old.pressed, 'true');
  for (const { attributes } of old.buttons) assert.match(attributes.title, /cannot change it/);
  assert.ok(old.buttons.every((b) => b.disabled ?? 'disabled' in b.attributes));
});
