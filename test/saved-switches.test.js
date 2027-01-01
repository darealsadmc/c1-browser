// What is saved of the switches that a visit was given: an address of a proxy goes without its login.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withoutLogins } from '../src/capture.js';

test('the login of a proxy is not saved with a visit', () => {
  const given = {
    '--proxy-server=http://ann:secret@10.0.0.1:8080': '--proxy-server=http://10.0.0.1:8080',
    '--proxy-server=ann:se:cret@proxy.test:8080': '--proxy-server=proxy.test:8080',
    '--proxy-server=http=ann:secret@a.test:1;https=https://bob:x@b.test:2':
      '--proxy-server=http=a.test:1;https=https://b.test:2',
    '--proxy-server=socks5://10.0.0.1:1080': '--proxy-server=socks5://10.0.0.1:1080',
    '--proxy-pac-url=https://host.test/a@b.pac': '--proxy-pac-url=https://host.test/a@b.pac',
    '--lang=de': '--lang=de',
  };
  assert.deepEqual(withoutLogins(Object.keys(given)), Object.values(given));
});
