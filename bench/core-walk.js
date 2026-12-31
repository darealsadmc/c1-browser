// The Rust walk beside src/shadow.js on a recorded trace: whether both hear the same, and what each of them costs.
//
//   node bench/core-walk.js [--way N …] [--times N] FILE …
//
// `--way`: only these of the six ways to walk, 1 to 6; 0 is none of them. `--times`: how often both are measured. A
// trace of 20 million steps needs about a minute for each. C1_CORE is the target folder of core/, if it lies elsewhere.
//
// It prints counts, names of eyes and numbers of steps, and nothing of what the trace holds. Ends with 1 when the two
// differ anywhere. The times are of the walk alone, without the digests, in turn.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { pieces } from '../src/replay.js';
import { RecordingReader } from '../src/recording.js';
import { stepsOf } from '../src/shadow.js';
import { Threads } from '../src/step-threads.js';
import { core, skip } from '../test/core.js';
import { answerOf, compared, CUT_ROUND, fromJavaScript, PRECISE, questionOf, QUIET, WAYS } from '../test/core-walk.js';

const MEGABYTE = 1 << 20;
const MEASURED = PRECISE | CUT_ROUND | QUIET;
const EVERY = 1 << 30;

function threadsIn(file) {
  const [threads, reader] = [new Threads([]), new RecordingReader()];
  for (const { bytes } of pieces(file)) reader.feed(bytes).forEach((r) => threads.take(r));
  return threads.sorted();
}
/** The most memory a process had so far, in bytes. */
function peakOf(pid) {
  if (process.platform !== 'win32')
    return Number(/^VmHWM:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) * 1024;
  const command = `(Get-Process -Id ${pid}).PeakWorkingSet64`;
  return Number(execFileSync('powershell', ['-NoProfile', '-Command', command], { encoding: 'utf8' }));
}
async function coreAlone(records) {
  const child = spawn(core, ['walk'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = new Promise((ok) => {
    child.on('close', ok);
  });
  child.stdin.write(questionOf(records, stepsOf(records), MEASURED, { every: EVERY }));
  const parts = [];
  let size = 0;
  for await (const part of child.stdout) {
    parts.push(part);
    size += part.length;
    // It waits until nobody has a question any more, so its memory can still be asked for.
    if (size >= 8 && size >= 8 + Number(Buffer.concat(parts).readBigUInt64LE())) break;
  }
  const peak = peakOf(child.pid);
  child.stdin.end();
  await ended;
  return { milliseconds: answerOf(Buffer.concat(parts).subarray(8)).milliseconds, peak };
}
function scriptAlone(file, thread) {
  const args = [...process.execArgv, import.meta.filename, '--alone', String(thread), file];
  return JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }));
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    alone: { type: 'string' },
    way: { type: 'string', multiple: true, default: ['1', '2', '3', '4', '5', '6'] },
    times: { type: 'string', default: '3' },
  },
});
const ways = Object.entries(WAYS).filter((_, n) => values.way.includes(String(n + 1)));
if (values.alone !== undefined) {
  const records = threadsIn(positionals[0])[Number(values.alone)];
  const { milliseconds } = fromJavaScript(records, stepsOf(records), MEASURED, { every: EVERY });
  console.log(JSON.stringify({ milliseconds, peak: process.resourceUsage().maxRSS * 1024 }));
  process.exit();
}
// The words of an error can hold a name from the trace.
function comparedOr(name, records, way) {
  try {
    return compared(records, way);
  } catch (error) {
    const at = /[\w-]+\.js:\d+/.exec(error.stack?.split('\n').find((line) => /^\s+at /.test(line)) ?? '')?.[0];
    console.log(`  ${name}: NOT COMPARED, ${error.constructor.name} at ${at ?? 'an unknown place'}`);
    process.exitCode = 1;
    return null;
  }
}
if (skip) throw new Error(skip);
if (!positionals.length) throw new Error('Name a recording with the steps of V8');
for (const [n, file] of positionals.entries())
  for (const [thread, records] of threadsIn(file).entries()) {
    console.log(`trace ${n + 1}, thread ${thread + 1}: ${stepsOf(records).length} bytes of steps`);
    for (const [name, way] of ways) {
      const found = comparedOr(name, records, way);
      if (!found) continue;
      const { steps, events, compared: values, odd, fault, nodes } = found.core;
      const counts = `${steps} steps, ${events} calls, ${values} values, ${odd} odd, ${nodes} nodes at once`;
      if (found.isEqual)
        console.log(`  ${name}: equal, ${counts}${fault ? `, both end with fault ${fault.kind}` : ''}`);
      else {
        const word = found.isRefused ? 'REFUSED' : found.isBroken ? 'JAVASCRIPT BROKE' : 'DIFFERENT';
        const where = word === 'DIFFERENT' ? ` at ${found.eye} in step ${found.step}` : '';
        const kind = fault ? `, fault ${fault.kind}` : '';
        console.log(`  ${name}: ${word}${where}, ${counts}${kind}`);
        console.log(`    src/shadow.js: ${found.script.steps} steps, ${found.script.events} calls${found.script.fault ? ', a fault' : ''}`); // prettier-ignore
        process.exitCode = 1;
      }
    }
    for (let round = 0; round < Number(values.times); round++) {
      const told = ({ milliseconds, peak }) => `${Math.round(milliseconds)} ms, ${Math.round(peak / MEGABYTE)} MB`;
      const mine = await coreAlone(records);
      console.log(`  time and memory: Rust ${told(mine)}; JavaScript ${told(scriptAlone(file, thread))}`);
    }
  }
