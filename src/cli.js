#!/usr/bin/env node
// The command line `c1`. A command that only asks runs in a thread of its own, since the memory of a thread can be as
// large as the computer has room for, and that of the process is set before anybody knows. See src/limit.js for what
// ends an analysis. All others need the process itself: they wait for a key, read what is typed or open a browser.
import { SHARE_ENV, Worker } from 'node:worker_threads';
import { ASKING } from './cli-ask.js';
import { wordsOf } from './cli-words.js';
import { Progress } from './cli-progress.js';
import { roomFor } from './limit.js';
import { serveThroughFront } from './mcp-front.js';

const { command } = wordsOf(process.argv.slice(2));
if (command === 'mcp') serveThroughFront(process.argv.slice(2));
else if (!ASKING.includes(command)) await import('./cli-run.js');
else {
  const megabytes = roomFor();
  const progress = new Progress();
  const run = new Worker(new URL('./cli-run.js', import.meta.url), {
    argv: process.argv.slice(2),
    env: SHARE_ENV, // In a copy `ProgramFiles` is not found when a shell wrote it as PROGRAMFILES
    workerData: { stops: progress.stops },
    resourceLimits: { maxOldGenerationSizeMb: megabytes },
  });
  run.on('message', (told) => progress.show(told));
  run.on('exit', (code) => {
    progress.end();
    process.exitCode ||= code;
  });
  run.on('error', (e) => {
    progress.end();
    const isFull = e.code === 'ERR_WORKER_OUT_OF_MEMORY';
    console.error(isFull ? `error: it needs more than ${megabytes} MB, and more was not free` : e);
    process.exitCode = 1;
  });
}
