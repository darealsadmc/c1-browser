// What the Network view of the C1 page says came back, in our own browser and with our own servers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { answeringSites } from './answering-sites.js';
import { skip, start, until } from './c1-page.js';

// What a cell says, by the title of its column, for the request whose row has this text.
const cell = (row, title) => `(() => {
  const at = [...document.querySelectorAll('#view .head button')].findIndex((b) => b.innerText.startsWith('${title}'));
  const row = [...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${row}'));
  return row && at >= 0 ? row.children[at].innerText : null;
})()`;
const pick = (row) =>
  `[...document.querySelectorAll('#view .row')].find((r) => r.innerText.includes('${row}')).click()`;
const head = `document.querySelector('.request-head .line-one')?.innerText ?? ''`;

test('Network shows the code of an answer that the page did not get', { skip, timeout: 120_000 }, async (t) => {
  const sites = await answeringSites(t);
  const browser = await start(t, { args: ['--window-size=1400,900'] });
  await browser.open(`${sites.home}/`);
  await sites.done;
  const c1 = await browser.open('chrome://c1/#Network');
  await until('the last request', () => c1(cell('/done', 'Status')), (s) => s === '200'); // prettier-ignore
  const codes = { '/401': '401', '/slow-403': '403', '/500': '500', '/refused': '-102', '/unknown': '-105' };
  for (const [row, code] of Object.entries(codes)) assert.equal(await c1(cell(row, 'Status')), code, row);
  await c1(pick('/slow-403'));
  await until('the open request', () => c1(head), (s) => /403 Forbidden · ERR_FAILED/.test(s)); // prettier-ignore
  await c1(pick('/refused'));
  await until('the other request', () => c1(head), (s) => /ERR_CONNECTION_REFUSED/.test(s)); // prettier-ignore
});
