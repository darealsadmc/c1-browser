// "Nothing found" is believed, and the answer of find says in which packings it looked. So it has to have looked
// there in every place of a recording, also in headers and in code.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const VALUE = 'Kq7RtWz93LmXp2';
const PACKED = Buffer.from(JSON.stringify({ v: VALUE, w: 1 })).toString('base64');
const PLACES = {
  'a reading': (site, at) => site.read(at, 'Document', 'get title', PACKED),
  'a body': (site, at) => site.request(at, 'https://api.example/a', { method: 'POST', body: PACKED }),
  'a request header': (site, at) => site.request(at, 'https://api.example/a', { headers: `x-data: ${PACKED}\n` }),
  'an answer header': (site, at) => site.request(at, 'https://api.example/a', { got: `x-data: ${PACKED}\n` }),
  code: (site) => site.script('https://shop.example/b.js', `var data = "${PACKED}";`),
};

for (const [name, put] of Object.entries(PLACES)) {
  test(`find opens base64 in ${name}, or does not say that it did`, async (t) => {
    const { call, file } = desk(t, { typed: true, mask: false });
    const site = new Site('https://shop.example/');
    put(site, site.script('https://shop.example/a.js', 'function a() {}')(1));
    const answer = await call('find', { recording: file('a.c1rec', site.end()), text: VALUE });
    if (!answer.total) assert.doesNotMatch(answer.looked_for, /base64/, JSON.stringify(answer).slice(0, 600));
  });
}
