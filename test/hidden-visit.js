// A page of a shown site with a frame of the hidden one, which starts work in the page, for the tests of what an agent is
// not told.
import { planted } from './planted.js';

export const HIDDEN = 'vault.example';
// Each stands in one kind of place only, so that a leak says where it came from.
export const PLANTED = {
  address: HIDDEN,
  script: 'vault-app.js',
  function: 'openTheVault',
  code: 'codeInTheVault',
  line: '7393',
  value: 'readInTheVault',
  sent: 'sentFromTheVault',
  answer: 'answeredToTheVault',
  cookie: 'cookieOfTheVault',
  message: 'saidByTheVault',
  redirect: 'onTheWayToTheVault',
};
const frame = { frame: 'FRAME9', top: 'FRAME1' };
const inFrame = { process: 4243, stream: 1, realm: 1 };
const NETWORK = { process: 4294967295, stream: 1, realm: 0 }; // As in shop.js
const line = Number(PLANTED.line);

export function visit() {
  return planted({
    after(site, at) {
      const app = `https://www.${HIDDEN}/${PLANTED.script}`;
      const stack = [{ script: 5, line, column: 3 }];
      const add = (kind, fields) => site.add(kind, fields, inFrame);
      add('StreamBegin', { type: 'page' });
      add('RealmBegin', { url: `https://www.${HIDDEN}/`, origin: `https://www.${HIDDEN}`, path: '0/1', ...frame });
      add('ScriptCompiled', { script: 5, type: 0, url: app, source: `function lock() { /* ${PLANTED.code} */ }`, line: 0, column: 0 });
      add('FunctionSeen', { script: 5, line, column: 3, name: PLANTED.function, offset: 1, end: 9 });
      add('Cause', { task: 1, type: 1, name: 'setTimeout', value: line, stack });
      const read = { api: 'Navigator', name: 'get userAgent', value: PLANTED.value, valueKind: 'string' };
      add('ApiCall', { ...read, count: 1, total: 1, stack, cause: 1 });
      site.request(null, `https://www.${HIDDEN}/${PLANTED.sent}`, {
        method: 'POST',
        body: PLANTED.sent,
        answer: PLANTED.answer,
        got: `set-cookie: ${PLANTED.cookie}=1\n`,
      });
      serverCookie(site, 903, `https://www.${HIDDEN}/`);
      // What the frame said starts work in the page: a reading and a request of the page itself.
      add('MessageSend', { api: 'Window.postMessage', edge: 77, value: PLANTED.message, valueKind: 'string', stack, cause: 1 });
      site.add('MessageReceive', { api: 'Window', edge: 77 });
      site.add('Cause', { task: 900, type: 5, edge: 77 });
      site.read(at(1), 'Navigator', 'get language', 'en-GB', { cause: 900 });
      site.add('RequestStart', { name: 'R.900', url: 'https://shop.example/after', frame: 'FRAME1', stack: at(2), cause: 900 });
      // A function of the frame that the page calls stands in the stack of the page.
      site.add('ScriptSeen', { script: 66, url: app });
      site.add('FunctionSeen', { script: 66, line, column: 3, name: PLANTED.function, offset: 1, end: 9 });
      site.read([{ script: 66, line, column: 3 }, ...at(1)], 'Screen', 'get height', 1080);
      site.read([...at(1), { script: 66, line, column: 3 }], 'Screen', 'get colorDepth', 24);
      hop(site, 901, 'https://shop.example/out', `https://www.${HIDDEN}/${PLANTED.redirect}`);
      hop(site, 902, `https://www.${HIDDEN}/${PLANTED.redirect}`, 'https://shop.example/back');
    },
  });
} // prettier-ignore

// An answer sets a cookie: the header, whose value no agent sees, and the browser's own record of it with the name.
function serverCookie(site, task, url) {
  const network = (kind, fields) => site.add(kind, { task, ...fields }, NETWORK);
  const line = `${PLANTED.cookie}=1; Path=/`;
  network('NetworkRequest', { request: `R.${task}`, process: 4243, url, method: 'GET' });
  network('NetworkResponse', { result: 200, headers: `set-cookie: ${line}\n` });
  network('NetworkEnd', { result: 0, total: 0, count: 0 });
  site.add('CookieOutcome', { url, source: line, result: 1, request: `R.${task}` }, { ...NETWORK, stream: 0 });
}
// A server sends a request of the page on to another address.
function hop(site, task, from, to) {
  const network = (kind, fields) => site.add(kind, { task, ...fields }, NETWORK);
  site.add('RequestStart', { name: `R.${task}`, url: from, frame: 'FRAME1', stack: [] });
  network('NetworkRequest', { request: `R.${task}`, process: 7, url: from, method: 'GET' });
  network('NetworkResponse', { result: 302, headers: `location: ${to}\nset-cookie: seen=1\n` });
  network('NetworkRequest', { url: to, method: 'GET' });
  network('NetworkRequest', { method: 'GET', headers: `referer: ${from}\n` });
  network('NetworkResponse', { result: 200, headers: 'content-type: text/plain\n' });
  network('NetworkEnd', { result: 0, total: 0, count: 0 });
}
