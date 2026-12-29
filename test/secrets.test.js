// What a person typed into a login form does not reach a model, and everything around it does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Secrets } from '../src/secrets.js';

const PASSWORD = 'hunter2&co';
const FORM = encodeURIComponent(PASSWORD);

test('a password is hidden in every form a request is sent in', () => {
  const ways = {
    json: { body: JSON.stringify({ user: 'ada', password: PASSWORD, proof: 'abc' }) },
    json_in_json: {
      body: JSON.stringify({ data: JSON.stringify({ user: 'ada', newPassword: PASSWORD, proof: 'abc' }) }),
    },
    form: { body: `user=ada&user[password]=${FORM}&proof=abc` },
    address: { url: `https://shop.example/login?user=ada&pwd=${FORM}&proof=abc` },
    parts: { body: `--x\r\nContent-Disposition: form-data; name="password"\r\n\r\n${PASSWORD}\r\n--x ada proof abc` },
    cut: { body: `{"user":"ada","proof":"abc","password":"${PASSWORD}` },
    fields: [
      { field: 'body user.password', text: PASSWORD },
      { field: 'body user.name', text: 'ada proof abc' },
    ],
    marked: {
      field: { source: 'untrusted_request', text: 'body password' },
      value: { source: 'untrusted_value', text: PASSWORD },
      also: 'ada proof abc',
    },
  };
  for (const [way, result] of Object.entries(ways)) {
    const text = JSON.stringify(new Secrets().hide(result).result);
    assert.ok(!text.includes('hunter2'), `${way}: ${text}`);
    for (const word of ['ada', 'proof', 'abc']) assert.ok(text.includes(word), `${way} keeps ${word}: ${text}`);
  }
});

test('a password that was seen once is hidden where nothing names it', () => {
  const secrets = new Secrets();
  assert.equal(secrets.hide({ read: `it was ${PASSWORD}` }).result.read, `it was ${PASSWORD}`, 'nobody can know yet');
  secrets.hide({ body: JSON.stringify({ password: PASSWORD }) });
  assert.ok(!secrets.hide({ read: `it was ${PASSWORD}` }).result.read.includes('hunter2'));
});

test('tokens, short values and everything else stay as they are', () => {
  const kept = {
    url: 'https://x.test/?token=0.abc&ts=1700000000000',
    body: '{"cf-turnstile-response":"0.xyz","passive":true,"compass":"north","cvc":""}',
    count: 3,
    none: null,
  };
  assert.deepEqual(new Secrets().hide(kept).result, kept);
});
