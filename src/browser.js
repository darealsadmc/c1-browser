import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { endsByItself } from './browser-end.js';
import { flagsOf, versionOf } from './build.js';
import { Cdp } from './cdp.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The browser that tests start: C1_BROWSER, or the development build. Never the copy a person works with.
export const testBuild = () =>
  process.env.C1_BROWSER ?? path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'src/out/Component/brave.exe');

// Not a folder either, which is there and cannot be started.
const isProgram = (file) => !!fs.statSync(file, { throwIfNoEntry: false })?.isFile();

// The scripts for whoever works on C1 itself, not the commands of `c1`.
const OURS = ['scripts', 'bench', 'tools'].map((folder) => path.join(import.meta.dirname, '..', folder) + path.sep);
const isOurScript = () => OURS.some((folder) => path.resolve(process.argv[1] ?? '').startsWith(folder));

export function findBrave() {
  const named = process.env.C1_BROWSER;
  // The copy of the person is only for the person.
  if (!named && isOurScript()) {
    console.error('Set C1_BROWSER to the browser that this script is to start');
    process.exit(1);
  }
  // Another one in its place would be the person's own, and nobody would notice.
  if (named && !isProgram(named)) throw new Error(`Brave not found: C1_BROWSER names ${named}, which is not there.`);
  const roots = [process.env.ProgramFiles, process.env.LOCALAPPDATA, process.env['ProgramFiles(x86)']].filter(Boolean);
  const inTest = process.env.NODE_TEST_CONTEXT !== undefined;
  const copy = path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'browser/brave.exe');
  // Our own last tested build first; the installed Brave is a stand-in without the C++ recorder.
  const found = [
    named,
    inTest ? testBuild() : copy,
    ...roots.map((r) => path.join(r, 'BraveSoftware/Brave-Browser/Application/brave.exe')),
  ].find((p) => p && isProgram(p));
  if (!found) throw new Error('Brave not found. Set C1_BROWSER to its path.');
  return found;
}

const freePort = () =>
  new Promise((ok, no) => {
    const s = net
      .createServer()
      .once('error', no)
      .listen(0, '127.0.0.1', () => {
        const { port } = s.address();
        s.close(() => ok(port));
      });
  });

// C1 records every session for its sidebar unless told not to. A browser driven from here records what was asked for,
// or nothing. Windows that tests open must not get in the way of whoever works on this computer. They still draw as if
// they could be seen.
const outOfSight = () =>
  process.env.NODE_TEST_CONTEXT
    ? ['--window-position=-32000,-32000', '--disable-features=CalculateNativeWinOcclusion']
    : [];

const quietly = (wanted, args) =>
  wanted.some(Boolean) || args.some((a) => a.startsWith('--c1-')) ? [] : ['--c1-no-record'];

// A browser with no debugging interface at all: nothing can steer it, and there is nothing for a page to notice. All
// that is known comes from the recorder. `folder` keeps recording into parts; `profile` is kept afterwards when it is
// named. It ends when its window is closed.
export function launchQuiet(url, { record, folder, profile, shields = true, args = [] } = {}) {
  const browser = findBrave();
  const dir = profile ?? fs.mkdtempSync(path.join(os.tmpdir(), 'c1-profile-')),
    settings = path.join(dir, 'Default/Preferences');
  if (!shields && !fs.existsSync(settings)) {
    fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
    fs.writeFileSync(
      settings,
      JSON.stringify({ profile: { default_content_setting_values: { braveShields: 2, fingerprintingV2: 1 } } }),
    );
  }
  const proc = spawn(
    browser,
    [
      `--user-data-dir=${dir}`,
      '--no-first-run',
      '--no-default-browser-check',
      ...(profile ? [] : ['--disable-background-networking', '--disable-component-update', '--disable-sync']),
      ...(record ? [`--c1-record=${record}`] : []),
      ...(folder ? [`--c1-record-folder=${folder}`] : []),
      ...quietly([record, folder], args),
      ...args,
      ...(url ? [url] : []),
    ],
    { stdio: 'ignore' },
  );
  const closed = new Promise((ok, no) => {
    proc.once('error', no);
    proc.once('exit', ok);
  }).finally(async () => {
    if (!profile)
      for (let i = 0; i < 20; i++)
        try {
          fs.rmSync(dir, { recursive: true, force: true });
          return;
        } catch {
          await sleep(150);
        }
  });
  closed.catch(() => {});
  return {
    closed,
    pid: proc.pid,
    // Once it is open.
    build: () => ({ brave: versionOf(dir), flags: flagsOf(args) }),
    // Asks the window to close, as its cross does, so that the recording gets a proper end. Returns false if it had to
    // be forced.
    async close() {
      if (proc.exitCode !== null) return true;
      spawn('taskkill', ['/PID', String(proc.pid)], { stdio: 'ignore', windowsHide: true });
      const wait =
        record || folder
          ? endsByItself({ ended: closed, pid: proc.pid, record: record ?? folder })
          : Promise.race([closed.then(() => true), sleep(8000).then(() => false)]);
      if (!(await wait)) proc.kill();
      await closed;
      return proc.signalCode === null;
    },
  };
}

// Always a throwaway profile: runs must not share state, and must never touch the user's own Brave profile.
// `person`: somebody uses this browser by hand and gets the ordinary start page.
// navigator.webdriver is false however it is driven, so that a researcher sees what a script does with an ordinary
// visitor. Chromium sets it for any free debugging port, because ChromeDriver asks for that, so the port is named; and
// for a browser without a window, where only a switch turns it off. With a window that switch would show a warning
// above the page and change its height. `program` is another browser than ours or the installed one; it gets no
// switches that only C1 knows. `files` are put into the profile before it starts. `record` names a file for the C++
// recorder; `recording` in the result says whether this browser really writes it.
export async function launch({
  headless = false,
  args = [],
  shields = false,
  record,
  person = false,
  program,
  files = {},
} = {}) {
  const browser = program ?? findBrave();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-profile-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  if (!shields) {
    // Shields blocks requests and randomises fingerprint surfaces per profile, which corrupts captures and diffs.
    fs.mkdirSync(path.join(dir, 'Default'));
    fs.writeFileSync(
      path.join(dir, 'Default/Preferences'),
      JSON.stringify({
        profile: { default_content_setting_values: { braveShields: 2, fingerprintingV2: 1 } },
      }),
    );
  }
  const port = await freePort();
  const proc = spawn(
    browser,
    [
      `--user-data-dir=${dir}`,
      `--remote-debugging-port=${port}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      ...(headless ? ['--headless=new', '--disable-blink-features=AutomationControlled'] : outOfSight()),
      ...(record ? [`--c1-record=${record}`] : []),
      ...(program ? [] : quietly([record], args)),
      ...args,
      ...(person ? [] : ['about:blank']), // A person gets the ordinary start page.
    ],
    { stdio: 'ignore' },
  );
  let spawnError;
  proc.on('error', (e) => {
    spawnError = e;
  });
  const exited = new Promise((r) => proc.once('exit', r));
  const cleanup = async () => {
    for (let i = 0; i < 20; i++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        return;
      } catch {
        await sleep(150);
      }
    }
    console.error(`warning: could not remove temporary profile ${dir}`);
  };
  try {
    const ask = async () => {
      try {
        const { webSocketDebuggerUrl: u } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
        return [String(port), new URL(u).pathname];
      } catch {
        return [];
      }
    };
    let lines = [];
    for (let i = 0; i < 200 && lines.length < 2; i++) {
      if (spawnError) throw spawnError;
      if (proc.exitCode !== null) throw new Error(`Brave exited early (${proc.exitCode})`);
      lines = await ask();
      if (lines.length < 2) await sleep(100);
    }
    if (lines.length < 2) throw new Error('Brave did not open its debugging port');
    const cdp = await Cdp.connect(`ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`);
    const { product, jsVersion } = await cdp.send('Browser.getVersion');
    // The file appears with the first page process, which is already there by now.
    for (let i = 0; record && i < 20 && !fs.existsSync(record); i++) await sleep(50);
    const isRecording = !!record && fs.existsSync(record);
    const build = { brave: versionOf(dir), v8: jsVersion, ...(isRecording && { flags: flagsOf(args) }) };
    return {
      cdp,
      product,
      build,
      profile: dir,
      recording: isRecording,
      async close() {
        await cdp.send('Browser.close').catch(() => {});
        const wait = record
          ? endsByItself({ ended: exited, pid: proc.pid, record })
          : Promise.race([exited.then(() => true), sleep(5000).then(() => false)]);
        if (!(await wait)) proc.kill();
        await exited;
        await cleanup();
        return proc.signalCode === null; // Not when it was ending already and only its last traces were still there.
      },
    };
  } catch (e) {
    proc.kill();
    await cleanup();
    throw e;
  }
}
