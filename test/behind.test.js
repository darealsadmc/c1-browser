// What a site runs on: every row has to come from something the recording holds.
import assert from 'node:assert/strict';
import test from 'node:test';
import { behindOf, routesOf } from '../src/behind.js';

let id = 0;
const send = (url, headers = {}, more = {}) => ({ id: ++id, kind: 'send', method: 'GET', status: 200, url, headers: Object.entries(headers), ...more }); // prettier-ignore
const told = (rows) => rows.map((r) => `${r.kind}: ${r.name} at ${r.host} x${r.n} (${r.because.join(' | ')})`);

test('headers, cookies and paths say what is behind a site, each once with its reason', () => {
  id = 0;
  const items = [
    send('https://a.test/', { Server: 'cloudflare', 'CF-RAY': '8f1-FRA', 'x-powered-by': 'Express', 'set-cookie': '__cf_bm=abc; Path=/' }), // prettier-ignore
    send('https://a.test/_next/static/x.js', { server: 'cloudflare', 'cf-ray': '8f2-FRA' }, { sentHeaders: [['Cookie', '__cf_bm=abc; csrftoken=1']] }), // prettier-ignore
    send('https://b.test/', { server: 'nginx/1.25.3' }),
  ];
  assert.deepEqual(told(behindOf(items)), [
    'Protection: Cloudflare Bot Management at a.test x2 (cookie __cf_bm)',
    'Delivery: Cloudflare at a.test x2 (cf-ray: 8f1-FRA | server: cloudflare)',
    'Server: nginx/1.25.3 at b.test x1 (server: nginx/1.25.3)',
    'Framework: Express at a.test x1 (x-powered-by: Express)',
    'Framework: Django ? at a.test x1 (cookie csrftoken)',
    'Framework: Next.js at a.test x1 (path a.test/_next/static/x.js)',
  ]);
  assert.equal(behindOf(items)[0].id, 1);
});

test('a name that only looks similar says nothing', () => {
  const items = [
    send('https://notdatadome.co/x', { 'x-server': 'cloudflare', server: 'my cloudflare', 'x-served-by': 'web-1' }),
    send('https://a.test/?u=/_next/static/', { 'set-cookie': 'my_datadome=1; x=_abck' }),
    { id: 9, kind: 'take', name: 'Navigator.userAgent' },
    send('blob:https://a.test/1'),
  ];
  assert.deepEqual(behindOf(items), []);
});

test('routes with other ids are one route', () => {
  id = 0;
  const json = { 'content-type': 'application/json; charset=utf-8' };
  const items = [
    send('https://a.test/v1/users/17?x=1', json),
    send('https://a.test/v1/users/18', json, { status: 404 }),
    send('https://a.test/v1/orders/9b2f6c1e-0c55-4e0e-9d0f-0a4c3f1f2a11/pay', json, { method: 'POST' }),
    send('https://a.test/graphql', {}),
    send('https://a.test/apiary.html', { 'content-type': 'text/html' }),
  ];
  assert.deepEqual(
    routesOf(items).map((r) => `${r.method} ${r.route} x${r.n} ${r.status.join()}`),
    ['GET /v1/users/* x2 200,404', 'POST /v1/orders/*/pay x1 200', 'GET /graphql x1 200'],
  );
});
