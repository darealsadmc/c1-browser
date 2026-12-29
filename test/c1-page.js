// Starts our browser the way a person does and looks at chrome://c1, for the tests of what is built into it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Cdp } from '../src/cdp.js';
import { findBrave } from '../src/browser.js';
import { copyInterface } from '../scripts/interface.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
export const skip = !fs.existsSync(path.join(path.dirname(findBrave()), 'c1-interface')) && 'this browser has no C1 page';

// The page as it is in this folder, not as it was when somebody last copied it to the browser.
const files = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-files-'));
if (!skip) copyInterface(files);
process.once('exit', () => fs.rmSync(files, { recursive: true, force: true }));

// `site` is address -> [type, text].
export async function serve(t, site) {
  const server = http.createServer((q, r) => {
    const [type, body] = site[q.url.split('?')[0]] ?? ['text/plain', ''];
    r.setHeader('content-type', type);
    r.end(body);
  });
  await new Promise(r => { server.listen(0, '127.0.0.1', r); });
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

// Started the way a person starts it: without a word about recording.
export async function start(t, { profile: given, args = [], url = 'about:blank' } = {}) {
  const profile = given ?? fs.mkdtempSync(path.join(os.tmpdir(), 'c1-interface-'));
  const proc = spawn(findBrave(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-background-networking', '--disable-component-update', `--c1-interface=${path.join(files, 'c1-interface')}`, ...args, url], { stdio: 'ignore' });
  const exited = new Promise(r => { proc.once('exit', r); });
  t.after(async () => {
    proc.kill();
    await exited;
    // Its helper processes end a little later, and hold on to their files until then. The retries of rmSync() do not
    // cover that: on Windows it gives up at the first EPERM.
    for (let left = 80; ; left--) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        return;
      } catch (e) {
        // On a full computer they can take over a minute. What the test found stands all the same.
        if (!left) {
          t.diagnostic(`Left behind, still in use: ${profile} (${e.code})`);
          return;
        }
        await sleep(250);
      }
    }
  });
  const portFile = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  await sleep(100);
  const [port, address] = fs.readFileSync(portFile, 'utf8').trim().split('\n');
  const cdp = await Cdp.connect(`ws://127.0.0.1:${port}${address}`);
  const open = async url => {
    const { targetId } = await cdp.send('Target.createTarget', { url });
    const page = await attach(targetId);
    await until(`${url} to load`, () => page("document.readyState + location.protocol"), s => s.startsWith('complete') && !s.includes('about:'));
    return page;
  };
  const attach = async targetId => {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const run = async expression => {
      const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    const send = (method, params = {}) => Promise.race([cdp.send(method, params, sessionId), sleep(3000)]);
    return Object.assign(run, { send, close: () => cdp.send('Target.closeTarget', { targetId }) });
  };
  const targets = async () => (await cdp.send('Target.getTargets', { filter: [{}] })).targetInfos;
  const close = async () => {
    await cdp.send('Browser.close').catch(() => {});
    await exited;
  };
  return { profile, open, close, attach, targets };
}
// Asks again and again, for 12 seconds if nobody says otherwise.
export async function until(what, ask, wanted, seconds = 12) {
  let last;
  for (let i = 0; i < 5 * seconds; i++) {
    last = await ask().catch(e => e.message);
    if (wanted(last)) return last;
    await sleep(200);
  }
  throw new Error(`${what}: ${JSON.stringify(last)}`);
}
