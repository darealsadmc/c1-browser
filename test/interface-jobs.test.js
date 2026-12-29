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
    const line = () => c1(`window.box.hidden ? '' : window.box.innerText.replace(/\\s+/g, ' ')`);

    // Jobs that take as long as the test wants, with a line of their own: the page writes its own jobs to #job.
    await c1(`import('./jobs.js').then(({ Jobs }) => {
    window.stopped = 0;
    window.box = document.createElement('span');
    window.box.hidden = true;
    window.box.style.display = 'flex'; // As #job, so that its parts are words of their own
    document.body.append(window.box);
    const began = Date.now();
    new MutationObserver(() => { if (!window.box.hidden) window.after ??= Date.now() - began; }).observe(window.box, { attributes: true });
    const jobs = new Jobs(window.box);
    window.end = jobs.start({ name: () => 'Lifting', done: () => 0.42, stop: () => { window.stopped++; window.end(); } });
    window.other = jobs.ask({ ask: 'search' });
  })`);
    // The second job began in the same moment, but another drawing can come between.
    const both = (said) => said.includes('waiting');
    assert.match(await until('the job', line, both), /^Lifting 42 % \d+ s 1 waiting Stop$/);
    assert.ok((await c1('window.after')) >= 1000, 'nothing in the first second');
    await c1(`window.box.querySelector('button').click()`);
    assert.match(await line(), /^Searching the recording \d+ s$/);
    assert.equal(await c1('window.stopped'), 1);
    await c1('window.other()');
    assert.equal(await line(), '');
  },
);
