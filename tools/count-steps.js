// node tools/count-steps.js RECORDING [N]
// Steps of a trace by script and function, the N most used (10). It shows lengths and numbers and no text of a page,
// needs little memory and goes on behind a hole (src/step-count.js).
import fs from 'node:fs';
import { RecordingReader } from '../src/recording.js';
import { countSteps } from '../src/step-count.js';

const PIECE = 4 << 20;
const [file, most = 10] = process.argv.slice(2);
if (!file) throw new Error('Name a recording');

const scripts = new Map(); // `thread:number` -> { length, maker }
function each(tell) {
  const reader = new RecordingReader();
  const fd = fs.openSync(file);
  try {
    for (;;) {
      const piece = Buffer.alloc(PIECE);
      const size = fs.readSync(fd, piece, 0, PIECE, null);
      if (!size) return;
      for (const record of reader.feed(piece.subarray(0, size))) {
        if (record.kind === 'ScriptCompiled') {
          const { script, source, stack, type } = record.fields;
          const thread = `${record.process}:${record.stream}`;
          scripts.set(`${thread}:${script}`, { length: source?.length ?? 0, maker: type === 1 && stack?.[0]?.script });
        }
        tell(record);
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

for (const { thread, steps, holes, skipped, isCut, functions } of countSteps(each)) {
  const share = (n) => `${((100 * n) / steps).toFixed(1)}%`.padStart(6);
  const lost = holes ? `, at least: ${holes} holes, ${skipped} bytes passed over` : '';
  const cut = isCut ? ', at least: the trace reached the length it may have' : '';
  console.log(`thread ${thread}: ${steps} steps in ${functions.length} functions${lost}${cut}`);
  const byScript = new Map();
  for (const f of functions) byScript.set(f.script, (byScript.get(f.script) ?? 0) + f.steps);
  for (const [script, n] of [...byScript].sort((a, b) => b[1] - a[1]).slice(0, most)) {
    const { length, maker } = scripts.get(`${thread}:${script}`) ?? {};
    console.log(`  ${share(n)} ${n} script ${script}, length ${length}${maker ? `, made by ${maker}` : ''}`);
  }
  for (const f of functions.slice(0, most)) {
    const where = `script ${f.script} from ${f.start} to ${f.end}`;
    console.log(`  ${share(f.steps)} ${f.steps} in ${f.calls} calls: ${where}, ${f.bytecodes} bytecodes`);
  }
}
