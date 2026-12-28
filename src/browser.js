import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Cdp } from './cdp.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));

export function findBrave() {
  const roots = [process.env.ProgramFiles, process.env.LOCALAPPDATA, process.env['ProgramFiles(x86)']].filter(Boolean);
  // Our own last tested build first; the installed Brave is a stand-in without the C++ recorder.
  const found = [process.env.C1_BROWSER, path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'browser/brave.exe'), ...roots.map(r => path.join(r, 'BraveSoftware/Brave-Browser/Application/brave.exe'))]
    .find(p => p && fs.existsSync(p));
  if (!found) throw new Error('Brave not found. Set C1_BROWSER to its path.');
  return found;
}

// Always a throwaway profile: runs must not share state, and must never touch the user's own Brave profile.
// `record` names a file for the C++ recorder; `recording` in the result says whether this browser really writes it.
export async function launch({ headless = false, args = [], shields = false, record } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-profile-'));
  if (!shields) {
    // Shields blocks requests and randomises fingerprint surfaces per profile, which corrupts captures and diffs.
    fs.mkdirSync(path.join(dir, 'Default'));
    fs.writeFileSync(path.join(dir, 'Default/Preferences'), JSON.stringify({
      profile: { default_content_setting_values: { braveShields: 2, fingerprintingV2: 1 } },
    }));
  }
  const proc = spawn(findBrave(), [
    `--user-data-dir=${dir}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    ...(headless ? ['--headless=new'] : []), ...(record ? [`--c1-record=${record}`] : []), ...args, 'about:blank',
  ], { stdio: 'ignore' });
  let spawnError;
  proc.on('error', e => { spawnError = e; });
  const exited = new Promise(r => proc.once('exit', r));
  const cleanup = async () => {
    for (let i = 0; i < 20; i++) {
      try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { await sleep(150); }
    }
    console.error(`warning: could not remove temporary profile ${dir}`);
  };
  try {
    const portFile = path.join(dir, 'DevToolsActivePort');
    let lines = [];
    for (let i = 0; i < 200 && lines.length < 2; i++) {
      if (spawnError) throw spawnError;
      if (proc.exitCode !== null) throw new Error(`Brave exited early (${proc.exitCode})`);
      try { lines = fs.readFileSync(portFile, 'utf8').trim().split('\n'); } catch {}
      if (lines.length < 2) await sleep(100);
    }
    if (lines.length < 2) throw new Error('Brave did not open its debugging port');
    const cdp = await Cdp.connect(`ws://127.0.0.1:${lines[0].trim()}${lines[1].trim()}`);
    const { product } = await cdp.send('Browser.getVersion');
    // The file appears with the first page process, which is already there by now.
    for (let i = 0; record && i < 20 && !fs.existsSync(record); i++) await sleep(50);
    return {
      cdp, product, recording: !!record && fs.existsSync(record),
      async close() {
        await cdp.send('Browser.close').catch(() => {});
        if (await Promise.race([exited.then(() => false), sleep(5000).then(() => true)])) { proc.kill(); await exited; }
        await cleanup();
      },
    };
  } catch (e) { proc.kill(); await cleanup(); throw e; }
}
