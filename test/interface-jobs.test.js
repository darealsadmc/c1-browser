// What takes long names itself in the last line of the page and can be stopped.
import assert from 'node:assert/strict';
import test from 'node:test';
import { serveInterface } from '../scripts/interface.js';
import { skip as noBrowser, start, until } from './c1-page.js';
import { skip as noHook } from './hook.js';
import { LOOP, traceFile } from './vm-loop.js';

test(
  'a slow job says what it does and for how long, and stops',
  { skip: noBrowser || noHook, timeout: 60000 },
  async (t) => {
    const server = await serveInterface(await traceFile(t, LOOP));
    t.after(server.close);
    const browser = await start(t, { args: ['--window-size=1400,900'] });
    const c1 = await browser.open(`${server.url}#VM`);
    const line = () => c1(`document.getElementById('job').hidden ? '' : document.getElementById('job').innerText.replace(/\\s+/g, ' ')`); // prettier-ignore

    // Jobs that take as long as the test wants.
    await c1(`import('./jobs.js').then(({ Jobs }) => {
    window.stopped = 0;
    const jobs = new Jobs(document.getElementById('job'));
    window.end = jobs.start({ name: () => 'Lifting', done: () => 0.42, stop: () => { window.stopped++; window.end(); } });
    window.other = jobs.ask({ ask: 'search' });
  })`);
    assert.equal(await line(), '', 'nothing in the first second');
    assert.match(await until('the job', line, Boolean), /^Lifting 42 % [12] s 1 waiting Stop$/);
    await c1(`document.querySelector('#job button').click()`);
    assert.match(await line(), /^Searching the recording \d s$/);
    assert.equal(await c1('window.stopped'), 1);
    await c1('window.other()');
    assert.equal(await line(), '');
  },
);
