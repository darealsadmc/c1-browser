// An ordinary page and beside it one of a private window, of another process and another site, for the tests of what
// an agent is not told. No site is hidden here.
import { planted } from './planted.js';

export const SITE = 'diary.example';
// Each stands in one kind of place only, so that a leak says where it came from.
export const PLANTED = {
  address: SITE,
  script: 'diary-app.js',
  function: 'openTheDiary',
  code: 'codeInTheDiary',
  value: 'readInTheDiary',
  sent: 'sentFromTheDiary',
  answer: 'answeredToTheDiary',
  cookie: 'cookieOfTheDiary',
  written: 'writtenInTheDiary',
  document: 'firstPageOfTheDiary',
  typed: 'typedIntoTheAddressBar',
  frame: 'frameInTheDiary',
  empty: 'readInAnEmptyPage',
  worker: 'workerOfTheDiary',
  lost: 'readWhereTheRecordWasLost',
};
const PRIVATE = 1; // In the flags of RealmBegin and NetworkRequest
const STREAM = { type: 'page', flags: 3 };
const IN_WINDOW = 8; // In the flags of CookieOutcome
const NETWORK = { process: 4294967295, stream: 1, realm: 0 }; // As in shop.js
const [WINDOW, EMPTY, LOST] = [5001, 5002, 5003];
const at = (process, realm = 1, stream = 1) => ({ process, stream, realm });

function request(site, task, url, { id, process, body = '', got = '', headers = '' }) {
  const add = (kind, fields) => site.add(kind, { task, ...fields }, NETWORK);
  add('NetworkRequest', { url, process, flags: PRIVATE, method: 'GET', ...(id && { request: id }) });
  add('NetworkRequest', { method: 'GET', headers });
  add('NetworkResponse', { result: 200, headers: got });
  if (body) add('NetworkData', { offset: 0, value: Buffer.from(body) });
  add('NetworkEnd', { result: 0, total: body.length, count: 0 });
}

function page(site) {
  const add = (kind, fields, realm) => site.add(kind, fields, at(WINDOW, realm));
  const frame = { frame: 'FRAME7', top: 'FRAME7', flags: PRIVATE };
  const stack = [{ script: 5, line: 1, column: 1 }];
  const got = `set-cookie: ${PLANTED.cookie}=1; Path=/\n`;
  // The browser asks for the document before anything says that there is a page.
  request(site, 700, `https://${SITE}/${PLANTED.document}`, { process: 0, got });
  const answered = {
    url: `https://${SITE}/`,
    source: `${PLANTED.cookie}=1; Path=/`,
    result: 1,
    task: 700,
    flags: IN_WINDOW,
  };
  site.add('CookieOutcome', answered, { process: WINDOW, stream: 0, realm: 0 });
  add('StreamBegin', STREAM);
  add('RealmBegin', { url: `https://${SITE}/${PLANTED.document}`, origin: `https://${SITE}`, path: '0', ...frame });
  const app = { script: 5, type: 0, url: `https://${SITE}/${PLANTED.script}`, line: 0, column: 0 };
  add('ScriptCompiled', { ...app, source: `function read() { /* ${PLANTED.code} */ }` });
  add('FunctionSeen', { script: 5, line: 1, column: 1, name: PLANTED.function, offset: 1, end: 9 });
  const read = (value, realm, more) =>
    add(
      'ApiCall',
      { api: 'Navigator', name: 'get userAgent', value, valueKind: 'string', count: 1, total: 1, ...more },
      realm,
    );
  read(PLANTED.value, 1, { stack });
  add('RequestStart', { name: 'R.701', url: `https://${SITE}/${PLANTED.sent}`, frame: 'FRAME7', stack });
  request(site, 701, `https://${SITE}/${PLANTED.sent}`, { id: 'R.701', process: WINDOW, body: PLANTED.answer });
  const line = `${PLANTED.written}=1`;
  add('CookieWrite', { api: 'document.cookie', value: line, result: 1, count: 1, stack });
  const outcome = { name: PLANTED.written, value: '1', result: 1, flags: IN_WINDOW, url: `https://${SITE}/` };
  site.add('CookieOutcome', outcome, { process: WINDOW, stream: 0, realm: 0 });
  // A frame of the site that the ordinary page is of.
  const inner = { frame: 'FRAME8', top: 'FRAME7', path: '0/1', flags: PRIVATE };
  add('RealmBegin', { url: 'https://shop.example/inner', origin: 'https://shop.example', ...inner }, 2);
  read(PLANTED.frame, 2);
  site.add('StreamBegin', { type: 'worker', flags: 3 }, at(WINDOW, 0, 2));
  site.add('RealmBegin', { url: 'https://shop.example/w.js', path: '0/w1', flags: PRIVATE }, at(WINDOW, 1, 2));
  const inWorker = { api: 'WorkerNavigator', name: 'get language', value: PLANTED.worker, valueKind: 'string' };
  site.add('ApiCall', { ...inWorker, count: 1, total: 1 }, at(WINDOW, 1, 2));
}

const readOf = (value) => ({ api: 'Screen', name: 'get width', value, valueKind: 'string', count: 1, total: 1 });

/** What the browser sends by itself while a person types there, and a page that never came. No page asks for either. */
export const typedAlone = (site) => {
  const url = `https://search.example/?q=${PLANTED.typed}`;
  request(site, 702, url, { process: 0 });
  request(site, 703, url, { process: 0, headers: 'sec-fetch-dest: document\n' });
};

export function visit() {
  return planted({
    after(site) {
      page(site);
      const empty = { frame: 'FRAME20', top: 'FRAME20', path: '0', flags: PRIVATE };
      site.add('StreamBegin', STREAM, at(EMPTY));
      site.add('RealmBegin', { url: 'about:blank', origin: 'null', ...empty }, at(EMPTY));
      site.add('ApiCall', readOf(PLANTED.empty), at(EMPTY));
      // The record of the page was lost; only that of the thread is there.
      site.add('StreamBegin', STREAM, at(LOST));
      site.add('ApiCall', readOf(PLANTED.lost), at(LOST));
      typedAlone(site);
      // A cookie of which nothing says who set it.
      const alone = {
        name: `${PLANTED.cookie}2`,
        value: '1',
        result: 1,
        flags: IN_WINDOW,
        url: 'https://shop.example/',
      };
      site.add('CookieOutcome', alone, { process: WINDOW, stream: 0, realm: 0 });
    },
  });
}
