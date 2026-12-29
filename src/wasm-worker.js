// Work with a module that may take long or never end, in a thread that can be ended.
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { checkReadable } from './wasm-check.js';
import { readModule } from './wasm-module.js';
import { runFunction } from './wasm-run.js';

const MEGABYTES = 1024; // For the objects of a thread; memories of a module have their own limit
const JOBS = {
  run: (m, options) => runFunction(m, options),
  // Functions one after the other, until the time is over. `next` is the first that was not looked at.
  check: (m, { from = 0, count = Infinity, seconds, ...options }) => {
    const end = Date.now() + seconds * 1000;
    const all = m.functions.filter((f) => !f.import && f.index >= from).map((f) => f.index);
    const total = { functions: {}, runs: 0, stopped: 0, cutOff: 0, nanBytes: 0, wrong: [], notRun: [] };
    const reached = new Set(); // A function is also reached from those of other groups
    let of = new Map();
    let done = 0;
    const GROUP = 20;
    while (done < Math.min(count, all.length) && (done === 0 || Date.now() < end)) {
      const only = new Set(all.slice(done, Math.min(done + GROUP, count)));
      const { functions, wrong, notRun, ways, ...counts } = checkReadable(m, { ...options, only });
      for (const [key, n] of Object.entries(functions)) total.functions[key] = (total.functions[key] ?? 0) + n;
      for (const key of ['runs', 'stopped', 'cutOff', 'nanBytes']) total[key] += counts[key];
      total.wrong.push(...wrong);
      total.notRun.push(...notRun);
      for (const way of ways.reached) reached.add(way);
      ({ of } = ways);
      done += only.size;
    }
    const ways = all.slice(0, done).flatMap((index) => {
      const { from: first, to } = of.get(index) ?? { from: 0, to: 0 }; // Without one it has no readable form
      const numbers = Array.from({ length: to - first }, (_, n) => first + n);
      return to > first ? [{ index, all: numbers.length, reached: numbers.filter((n) => reached.has(n)).length }] : [];
    });
    return { ...total, ways, looked: done, next: all[done] ?? null };
  },
};

// Runs a job of JOBS on the bytes of a module. Rejects when it takes longer than `seconds`.
export function inThread(job, bytes, options, seconds) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { job, bytes, options },
    resourceLimits: { maxOldGenerationSizeMb: MEGABYTES },
  });
  const timer = setTimeout(
    () => reject(new Error(`Not finished after ${seconds} seconds, so it was ended`)),
    seconds * 1000,
  );
  worker.on('message', ({ result, error }) => (error ? reject(new Error(error)) : resolve(result)));
  worker.on('error', reject);
  worker.on('exit', () => reject(new Error('The thread ended without an answer')));
  return promise.finally(() => {
    clearTimeout(timer);
    return worker.terminate();
  });
}

if (!isMainThread && workerData?.job in JOBS) {
  const { job, bytes, options } = workerData;
  try {
    parentPort.postMessage({ result: JOBS[job](readModule(bytes), options) });
  } catch (e) {
    parentPort.postMessage({ error: e.message });
  }
}
