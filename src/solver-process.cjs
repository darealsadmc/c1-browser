// Runs alone in a process that may read the folder of the solver and nothing else: see src/solver.js.
// What it is asked comes in as text, and the answer of Z3 goes out as text.
const path = require('node:path');

const folder = process.argv[2];
const { init } = require(path.join(folder, 'build/low-level/index.js'));
const load = require(path.join(folder, 'build/z3-built.js'));

const pieces = [];
process.stdin.on('data', (piece) => pieces.push(piece));
process.stdin.on('end', async () => {
  const { Z3 } = await init(load);
  const context = Z3.mk_context(Z3.mk_config());
  const answer = await Z3.eval_smtlib2_string(context, Buffer.concat(pieces).toString());
  // Its threads would keep the process alive.
  process.stdout.write(answer, () => process.exit(0));
});
