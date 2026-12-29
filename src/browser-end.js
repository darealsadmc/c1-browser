// How a browser that was asked to close is waited for. Its processes write the rest of the recording then. On a busy
// computer that took between 6 and 81 seconds, and a browser ended by force before leaves a recording without an end.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// An ordinary browser is gone by then, and nothing else is looked at.
const ORDINARY = 3000;
// So long neither the recording may grow nor a process of the browser use computing time.
const QUIET = 20000;
// Computing time alone keeps it no longer than this after the recording last grew.
const UNWRITTEN = 180000;
const EVERY = 500;
// A process that hangs still wakes up now and then. Less than this share of one processor counts as none.
const LEAST = 0.01;

const sleep = (ms) =>
  new Promise((ok) => {
    setTimeout(ok, ms);
  });

// The computing time of a browser and the processes it started, in ms. Null when Windows does not say, and on other
// systems: then only the recording counts.
export function computingTime(pid) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const ask =
    `Get-CimInstance Win32_Process -Filter "ProcessId=${pid} or ParentProcessId=${pid}" | ` +
    'ForEach-Object { $_.KernelModeTime + $_.UserModeTime } | Measure-Object -Sum | ForEach-Object { [int64]$_.Sum }';
  return new Promise((ok) => {
    const args = ['-NoProfile', '-NonInteractive', '-Command', ask];
    execFile('powershell.exe', args, { windowsHide: true, timeout: 60000 }, (error, out) => {
      const sum = parseFloat(out); // In steps of 100 ns
      ok(error || Number.isNaN(sum) ? null : sum / 1e4);
    });
  });
}

// Of a recording, which is a file or a folder of parts. A part can go away while it is looked at.
function sizeOf(record) {
  const found = fs.statSync(record, { throwIfNoEntry: false });
  if (!found?.isDirectory()) return found?.size ?? 0;
  const sizes = fs
    .readdirSync(record)
    .map((n) => fs.statSync(path.join(record, n), { throwIfNoEntry: false })?.size ?? 0);
  return sizes.reduce((a, b) => a + b, 0);
}

// True when the browser ended by itself. False when nothing has moved, or nothing was written, for too long. `ended` is
// a promise for its end.
export async function endsByItself({ ended, pid, record }, limits = {}) {
  const { ordinary = ORDINARY, quiet = QUIET, unwritten = UNWRITTEN, every = EVERY, timeOf = computingTime } = limits;
  let isOver = false;
  const over = ended.then(() => {
    isOver = true;
  });
  await Promise.race([over, sleep(ordinary)]);
  let size = sizeOf(record);
  let moved = Date.now();
  let grew = moved;
  let last = null; // The last reading of the computing time
  let looked = 0; // When the last finished reading began
  const look = async () => {
    while (!isOver) {
      const at = Date.now();
      const time = await timeOf(pid);
      // A process that ended takes its time out of the sum, so less is a sign of life as well.
      if (time !== null && last && Math.abs(time - last.time) > (at - last.at) * LEAST) moved = Date.now();
      if (time !== null) last = { at, time };
      looked = at;
      await Promise.race([over, sleep(every * 4)]);
    }
  };
  if (!isOver) look();
  while (!isOver) {
    await Promise.race([over, sleep(every)]);
    const now = sizeOf(record);
    if (now !== size) {
      moved = Date.now();
      grew = moved;
    }
    size = now;
    // Nothing is known about the time since the last look, however long the computer takes to answer it.
    if (!isOver && (looked - moved >= quiet || Date.now() - grew >= unwritten)) {
      isOver = true;
      return false;
    }
  }
  return true;
}

// What an answer says about a browser that was ended by force. `problems` are those of its recording.
export function cutNote(problems) {
  const open = problems.map((p) => /^stream (\S+) has no end$/.exec(p)?.[1]).filter(Boolean);
  const lost = open.length ? `The recording has no end for the streams ${open.join(', ')}` : 'Every stream has its end';
  return `the browser was ended by force, because it did not close and wrote nothing more. ${lost}`;
}
