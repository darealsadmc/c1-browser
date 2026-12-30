// How long a trace may get that is written now. The trace itself does not decide it, only what this computer has left:
// the file goes to the disk, and to be read it lies in memory as a whole.
import fs from 'node:fs';
import { roomFor } from './limit.js';

const MEGABYTE = 1 << 20;
const KEPT = 10_240; // Megabytes that stay free on the disk
const SHARE = 4; // The file, what is read out of it, and what writes it take this many times its size
const IN_ONE = 2000; // Megabytes that Node reads from a file at once
const LEAST = 1;
const LEAST_MEMORY = 512; // Megabytes. V8 and what writes the trace take 150 before the script does anything

const freeOn = (folder) => {
  const { bavail, bsize } = fs.statfsSync(folder);
  return (bavail * bsize) / MEGABYTE;
};
/**
 * { megabytes, why, memory } for a trace that goes into `folder`. `why` says in words what decided it, for whoever
 * reads a trace that ended there. `memory`: megabytes for the program that writes it, with all that the script takes.
 */
export function traceRoom(folder, { memory = roomFor(), disk = freeOn(folder) } = {}) {
  const own = Number(process.env.C1_MEGABYTES) || Infinity;
  const most = Math.min(memory, own);
  const all = [
    [disk - KEPT, `${KEPT} MB of the disk stay free`],
    [most / SHARE, 'more would not fit into the memory that is free'],
    [IN_ONE, 'a longer file cannot be read in one piece'],
  ];
  const [least, why] = all.reduce((a, b) => (b[0] < a[0] ? b : a));
  const megabytes = Math.max(LEAST, Math.floor(least));
  return { megabytes, why: `${megabytes} MB: ${why}`, memory: Math.max(LEAST_MEMORY, Math.floor(most)) };
}
