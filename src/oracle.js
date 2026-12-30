// Tests explanations of an opcode by experiment: run again, change what the real handler reads, and see what it does.
//
// `experiment({ [load number]: integer })` reruns the same script with those loads changed and returns its guest steps.
// Everything before the change is the same as in the recorded run, so step `i` is still step `i`.
import { immediates, sample } from './recover.js';

const TRY = [0, 1, 2, 3, 5, 8, 31, 32, 127, 128, 255, 256, 1000, 65535, 65536, 0x1234567, 0x2aaaaaaa, 0x3fffffff];
const BYTES = TRY.filter((v) => v < 256);
// What can be changed: the values a step reads, and the operand bytes its explanations mention.
function inputsOf(step, base, claims) {
  const bytes = new Set(
    claims.flatMap((c) =>
      [...c.text.matchAll(/imm(\d+)@(\d+)/g)].flatMap((m) => Array.from({ length: m[1] / 8 }, (_, j) => +m[2] + j)),
    ),
  );
  return [
    ...Object.keys(base.from).map((name) => ({ name, values: TRY, loads: base.from[name] })),
    ...[...bytes].map((b) => ({ name: `byte@${b}`, byte: b, values: BYTES, loads: [step.fetched[b]] })),
  ];
}
// Orders the possible changes by how many different results the explanations predict for them.
function proposals(step, base, inputs, claims) {
  const seen = new Set(),
    out = [];
  for (let i = 0; i < 400 && inputs.length; i++) {
    const values = inputs.map(
        (x, j) => x.values[(i * (2 * j + 1) + ((i / x.values.length) | 0) * (j + 3)) % x.values.length],
      ),
      id = values.join();
    if (seen.has(id)) continue;
    seen.add(id);
    const operands = [...step.operands],
      reads = {};
    inputs.forEach((x, j) => {
      if ('byte' in x) operands[x.byte] = values[j];
      else reads[x.name] = values[j];
    });
    const atoms = { ...base.atoms, ...immediates(operands), ...reads };
    out.push({
      change: Object.fromEntries(inputs.map((x, j) => [x.name, values[j]])),
      loads: Object.fromEntries(inputs.flatMap((x, j) => x.loads.map((n) => [n, values[j]]))),
      split: new Set(claims.map((c) => c.run?.(atoms))).size,
    });
  }
  return out.sort((a, b) => b.split - a.split);
}

// `same` is true when several explanations are left that no input tried could tell apart, such as x and x|0.
export async function testOpcode(entry, steps, experiment, { cases = 8 } = {}) {
  const at = entry.steps[0],
    step = steps[at],
    base = sample(step),
    inputs = inputsOf(step, base, entry.meanings),
    log = [];
  let left = entry.meanings,
    passed = 0;
  while (left.length && inputs.length && log.length < cases) {
    const tried = new Set(log.map((l) => JSON.stringify(l.change))),
      next = proposals(step, base, inputs, left).find((p) => !tried.has(JSON.stringify(p.change)));
    if (!next) break;
    const got = (await experiment(next.loads))[at];
    if (!got || got.op !== step.op || got.pc !== step.pc) {
      log.push({ change: next.change, result: 'the run went another way' });
      continue;
    }
    const s = sample(got),
      said = left.map((c) => c.check(s)),
      dropped = left.filter((_, i) => said[i] === false).map((c) => c.text);
    log.push({ change: next.change, result: s.store?.value ?? s.next, dropped });
    left = left.filter((_, i) => said[i] !== false);
    if (left.length && said.includes(true)) passed++;
  }
  const verdict = entry.meanings.length && !left.length ? 'refuted' : passed ? `passed ${passed} cases` : 'untested';
  return { verdict, passed, left, same: left.length > 1 && proposals(step, base, inputs, left)[0]?.split === 1, log };
}
