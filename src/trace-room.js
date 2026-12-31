// How long a trace may get that is written now. The trace itself does not decide it, only what this computer has left:
// the file goes to the disk, and to be read all of it lies in memory.
import fs from 'node:fs';
import { roomFor } from './limit.js';

const MEGABYTE = 1 << 20;
const KEPT = 10_240; // Megabytes that stay free on the disk
const SHARE = 4; // The file, what is read out of it, and what writes it take this many times its size
const LEAST = 1;
const LEAST_MEMORY = 512; // Megabytes. V8 and what writes the trace take 150 before the script does anything

const freeOn = (folder) => {
  const { bavail, bsize } = fs.statfsSync(folder);
  return (bavail * bsize) / MEGABYTE;
};
/**
 * { megabytes, why, memory } for a trace that goes into `folder`. `why` says in words what decided it, for whoever
 * reads a trace that ended there. `memory`: megabytes for the program that writes it, with all that the script takes.
 * `held`: how many that program can hold, if it writes the file only at its end.
 */
export function traceRoom(folder, { memory = roomFor(), disk = freeOn(folder), held = Infinity } = {}) {
  const own = Number(process.env.C1_MEGABYTES) || Infinity;
  const most = Math.min(memory, own);
  const all = [
    [disk - KEPT, `${KEPT} MB of the disk stay free`],
    [most / SHARE, 'more would not fit into the memory that is free'],
    [held, 'the V8 test program holds a trace until its end, and has no room for more'],
  ];
  const [least, why] = all.reduce((a, b) => (b[0] < a[0] ? b : a));
  const megabytes = Math.max(LEAST, Math.floor(least));
  return { megabytes, why: `${megabytes} MB: ${why}`, memory: Math.max(LEAST_MEMORY, Math.floor(most)) };
}
