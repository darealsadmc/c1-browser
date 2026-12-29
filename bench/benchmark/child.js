// One analysis in a process of its own, with a limit of time and memory. What it had said before it failed is kept.
import { execFile, spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';

/**
 * { lines, failed }: `failed` is null, or why it ended early: 'time', 'memory' or its error. Once the child has printed
 * `ready`, only the scoring is left, which has as much time again.
 */
export function runChild(args, { seconds, megabytes, ready }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${megabytes}`, ...args], { windowsHide: true });
    let [out, err, isLate] = ['', '', false];
    child.stdout.on('data', (piece) => (out += piece));
    child.stderr.on('data', (piece) => (err += piece));
    const end = () => {
      isLate = true;
      // With the V8 test program that it may have started.
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
    };
    let timer = setTimeout(() => {
      if (ready && out.includes(ready)) timer = setTimeout(end, seconds * 1000);
      else end();
    }, seconds * 1000);
    child.on('close', (code) => {
      clearTimeout(timer);
      const why = () => {
        if (isLate || err.includes('too much time')) return 'time';
        if (/out of memory|allocation failed|too much memory/i.test(err)) return 'memory';
        return err.split('\n').find((line) => /^\w*Error: /.test(line)) ?? `it ended with ${code}`;
      };
      resolve({ lines: out.trim().split('\n').filter(Boolean), failed: code === 0 ? null : why() });
    });
  });
}

/**
 * Ends this process when it holds too much. V8's own limit does not count the bytes of a trace. With `seconds` also
 * when it has computed for that long, which other work on the computer does not change, unlike the time on the clock.
 */
export function watchMemory(megabytes, seconds = Infinity) {
  const code = `const { writeSync } = require('node:fs');
    setInterval(() => {
      const { user, system } = process.cpuUsage();
      const isLate = (user + system) / 1e6 > ${seconds};
      if (!isLate && process.memoryUsage.rss() < ${megabytes} * 2 ** 20) return;
      writeSync(2, isLate ? 'too much time' : 'too much memory');
      process.kill(process.pid);
    }, 200);`;
  new Worker(code, { eval: true }).unref();
}
