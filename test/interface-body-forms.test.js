// A body in every form it can be read in, in the page: with a real mouse and real keys.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { skip, until } from './c1-page.js';
import { openRecording, the } from './hands.js';
import { AGENT, HOME, Site } from './shop.js';

// Long enough to be laid out: a script with short lines is shown as it is.
const CODE = `function first(a){if(a){return a+1}return "none"}function second(){return first(41)}${'first(2);'.repeat(80)}`;
const INNER = { screen: { width: 1920 } };
const DEEP = { list: [{ kind: 'move', n: 7 }], 'odd name': { yes: true, words: 'a "b"' } };
const FORM = `name=a+b&agent=${encodeURIComponent(AGENT)}&empty=`;
const TEXT = 'first line\nsecond <b>line</b>';
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

function recording() {
  const site = new Site();
  site.request(null, HOME, { answer: '<title>x</title>', got: 'content-type: text/html\n' });
  const at = site.script(`${HOME}a.js`, 'function a(){}');
  site.read(at(1), 'Navigator', 'get userAgent', AGENT);
  site.request(at(1), 'https://shop.example/form?tag=x%20y&tag=z&empty=', {
    method: 'POST',
    headers: 'content-type: application/x-www-form-urlencoded\nx-kind: one\n',
    body: FORM,
    answer: CODE,
    got: 'content-type: text/javascript\ncontent-encoding: br\nx-served: here\n',
  });
  site.request(at(1), 'https://shop.example/wrapped', {
    method: 'POST',
    body: JSON.stringify({ d: Buffer.from(JSON.stringify(INNER)).toString('base64') }),
    answer: TEXT,
    got: 'content-type: text/plain\n',
  });
  site.request(at(1), 'https://shop.example/deep', { method: 'POST', body: JSON.stringify(DEEP), answer: 'x' });
  return site.end();
}

const HALF = ['Request', 'Response'].map((name) => `.halves > .tabbed:has([aria-label="${name}"])`);
const SENT = `${HALF[0]} [role="tabpanel"]:not([hidden])`;
const GOT = `${HALF[1]} [role="tabpanel"]:not([hidden])`;

test(
  'forms, scripts, texts, wrapped values, folds and what stands around them',
  { skip, timeout: 120000 },
  async (t) => {
    const { c1, click, choose, over, key, write } = await openRecording(t, recording(), 'Network');
    const shown = (selector) => c1(`${the(selector)}?.innerText ?? ''`);
    const shows = (selector, pattern) =>
      until(
        String(pattern),
        () => shown(selector),
        (s) => pattern.test(s),
      );
    const open = async (path) => {
      await click(the('#view .row', path));
      await shows('.request-head .address', new RegExp(path));
    };
    const form = (half) => the(`${half} .forms select`);
    const titles = (half) => c1(`[...${form(half)}.options].map((o) => o.text)`);

    // A form: a name and a value each, with the reading behind the value it went into.
    await open('form');
    await shows(`${SENT} dl`, /^name\s+a b\s+agent\s+Mozilla/);
    assert.equal(await c1(`${the(`${SENT} dd`, 'Mozilla')}.firstChild.textContent`), AGENT);
    await until('the mark', () => shown(`${SENT} .note`), (s) => s === 'Navigator.userAgent'); // prettier-ignore
    assert.deepEqual(await titles(HALF[0]), ['Form', 'Text', 'Hex']);
    const facts = await shown(`${SENT} .body-facts`);
    assert.equal(facts.replace(/\s+/g, ' '), `application/x-www-form-urlencoded SHA-256 ${sha(FORM)}`);
    await choose(form(HALF[0]), 'Text');
    await shows(`${SENT} .lines`, /name=a\+b&agent=Mozilla%2F5\.0/);

    // Its other parts: the query with a name that is there twice, and all of it as it went over the wire.
    await click(the(`${HALF[0]} [role="tab"]`, 'Query'));
    assert.equal((await shows(SENT, /tag/)).replace(/\s+/g, ' ').trim(), 'tag x y tag z empty');
    await click(the(`${HALF[0]} [role="tab"]`, 'Raw'));
    const raw = await shows(`${SENT} pre`, /POST/);
    assert.match(raw, /^POST https:\/\/shop\.example\/form\?tag=x%20y&tag=z&empty=\n/);
    assert.ok(raw.includes('\nx-kind: one\n') && raw.endsWith(`\n\n${FORM}`), raw);
    await click(the(`${HALF[1]} [role="tab"]`, 'Raw'));
    assert.ok((await shows(`${GOT} pre`, /^200 OK\n/)).endsWith(`x-served: here\n\n${CODE}`));

    // A script is laid out, coloured, and folds.
    await click(the(`${HALF[1]} [role="tab"]`, 'Body'));
    await shows(`${GOT} .lines`, /return a \+ 1/);
    assert.deepEqual(await titles(HALF[1]), ['Code', 'Text', 'Hex']);
    assert.match(
      (await shown(`${GOT} .body-facts`)).replace(/\s+/g, ' '),
      new RegExp(`^text/javascript br SHA-256 ${sha(CODE)}$`),
    );
    const kinds = JSON.stringify(['.text', '.is-keyword', '.is-number', '.is-string']);
    const coloured = `${kinds}.map((kind) => getComputedStyle(document.querySelector('${GOT} ' + kind)).color)`;
    await until('four colours', () => c1(coloured), (all) => new Set(all).size === 4); // prettier-ignore
    await click(the(`${GOT} button.turn`));
    await shows(`${GOT} .lines`, /… \d+ lines/);
    assert.doesNotMatch(await shown(`${GOT} .lines`), /return a \+ 1/);
    await click(the(`${GOT} .line .note`, '…'));
    await shows(`${GOT} .lines`, /return a \+ 1/);
    await over(the(`${GOT} .line`, 'second'), 'second');
    const middle = CODE.indexOf('second') + 3;
    await shows(`${GOT} .body-foot`, new RegExp(`^offset (${middle - 1}|${middle})\\b`));

    // A value inside a value is opened, and a plain text keeps its lines and its brackets.
    await open('wrapped');
    await click(the(`${HALF[0]} [role="tab"]`, 'Body')); // The part that was open stays open: Raw
    await choose(form(HALF[0]), 'Decoded');
    await shows(`${SENT} .lines`, /"width": 1920/);
    await over(the(`${SENT} .line`, '1920'), '1920');
    await shows(`${SENT} .body-foot`, /^\$\["d \(base64\)"\]\.screen\.width\s/);
    assert.match(await shows(`${GOT} .lines`, /second/), /1\s+first line\s+2\s+second <b>line<\/b>/);

    // The path under the pointer can be searched as it stands there; a fold and a branch of the tree open and close.
    await open('deep');
    await choose(form(HALF[0]), 'JSON');
    await shows(`${SENT} .lines`, /"kind": "move"/);
    await over(the(`${SENT} .line`, 'words'), 'words');
    const path = /^\S+(?: \S+)*?(?=\s{2}|\n|$)/.exec(await shows(`${SENT} .body-foot`, /odd name/))[0];
    await write(the(`${SENT} .code-find`), path);
    await until(
      'the place of the path',
      () => c1(`document.querySelector('${SENT} .line[aria-selected]')?.innerText`),
      (s) => /words/.test(s),
    );
    assert.equal(await c1(`${the(`${SENT} .code-find`)}.classList.contains('bad')`), false, path);
    await write(the(`${SENT} .code-find`), '');
    await click(the(`${SENT} button.turn`));
    await shows(`${SENT} .lines`, /… \d+ lines/);
    await click(the(`${SENT} button.turn`));
    await choose(form(HALF[0]), 'Tree');
    const branch = the(`${SENT} .branch > summary`, 'odd name');
    await shows(`${SENT} .whole-tree`, /yes: true/);
    await click(branch);
    await until('a closed branch', () => shown(`${SENT} .whole-tree`), (s) => !/yes: true/.test(s)); // prettier-ignore
    await key('Enter'); // The branch has the focus
    await shows(`${SENT} .whole-tree`, /yes: true/);
  },
);
