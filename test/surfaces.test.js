// The Fingerprint view: what was asked by surface, what it gave, and where the answer went.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { surfacesOf } from '../src/surfaces.js';
import { AGENT, Site } from './shop.js';

// A picture of 3 × 2 points.
const HEAD = Buffer.from('89504e470d0a1a0a0000000d49484452000000030000000208060000', 'hex');
const PICTURE = `data:image/png;base64,${Buffer.concat([HEAD, Buffer.alloc(300, 7)]).toString('base64')}`;

function page() {
  const site = new Site();
  const line = site.script('https://cdn.example/fp.js', 'function draw() {}\nfunction ask() {}');
  const context = 'CanvasRenderingContext2D';
  site.read(line(1), context, 'fillText', undefined, { args: [{ value: 'Cwm fjord', kind: 'string' }] });
  site.read(line(1), 'HTMLCanvasElement', 'toDataURL', PICTURE);
  site.read(line(1), context, 'fillText', undefined, { args: [{ value: 'second', kind: 'string' }] });
  site.read(line(1), 'HTMLCanvasElement', 'toDataURL', PICTURE);
  site.read(line(2), 'Navigator', 'get userAgent', AGENT);
  site.read(line(2), 'Navigator', 'get userAgent', AGENT);
  site.request(line(2), 'https://collect.example/v1', {
    method: 'POST',
    body: JSON.stringify({ ua: AGENT, c: PICTURE }),
  });
  const session = new Session();
  session.feed(site.end());
  session.end();
  return session;
}

test('each question stands once under its surface, with the request its answer went into', async () => {
  const session = page();
  const { surfaces } = await surfacesOf(session, session.items);
  assert.deepEqual(surfaces.map((s) => [s.name, s.apis]), [['Canvas', 2], ['Browser and device', 1]]); // prettier-ignore
  const [agent, ...rest] = surfaces[1].questions;
  assert.equal(rest.length, 0);
  assert.match(agent.value, /Mozilla/);
  assert.deepEqual(agent.into.map((w) => [w.kind, w.to, w.field]), [['send', 'collect.example', 'body ua']]); // prettier-ignore
});

test('a picture has its size, the calls before it, and where it went', async () => {
  const session = page();
  const { pictures } = await surfacesOf(session, session.items);
  assert.equal(pictures.length, 1, 'the same picture twice is one');
  const [picture] = pictures;
  assert.deepEqual([picture.width, picture.height, picture.calls], [3, 2, 2]);
  assert.equal(picture.url, PICTURE);
  assert.equal(picture.drawn.length, 1, 'only what came before it was read');
  assert.match(picture.drawn[0].args, /Cwm fjord/);
  assert.deepEqual(picture.into.map((w) => w.field), ['body c']); // prettier-ignore
});
