// What the scoring of a VM reads besides its code: every step, each way of an instruction as code, and the values that
// its program began with. core/src/view/inside.rs writes it and says how a value looks.

/** An object of the page, or a text that the recording only has the beginning of */
export class Held {
  constructor({ o, c, what = 'text', about, collection }) {
    Object.assign(this, { id: o ?? c, what, about, collection });
  }
}
const UNKNOWN = Symbol('not in the recording');

/** Values of the view as those of JavaScript, in lists, formulas and records */
function read(v) {
  if (Array.isArray(v)) return v.map(read);
  if (typeof v !== 'object' || v === null) return v;
  if ('u' in v) return undefined;
  if ('x' in v) return UNKNOWN;
  if ('n' in v) return Number(v.n);
  if ('b' in v) return BigInt(v.b);
  if ('o' in v || 'c' in v) return new Held(v);
  return Object.fromEntries(Object.entries(v).map(([name, one]) => [name, read(one)]));
}

/** The program of a run with all that it is scored by. `other`: the records of another input */
export function solved(vm, run = 1, other = null) {
  const made = vm.code(run, other);
  const { steps, listing, params, variables, cells, globals, ...counts } = vm.inside(run, other);
  return {
    ...{ ...made, ...counts, listing },
    steps: steps.map(([pc, kind, run, opcode = kind]) => ({ pc, run, opcode: read(opcode) })),
    params: params.map(({ name, value }) => ({ name, value: read(value) })),
    initial: { variables: new Map(read(variables)), cells: new Map(read(cells)) },
    globals: new Map(globals),
  };
}
/** Opcode -> { blocks }, its ways as formulas */
export function formulasOf(vm) {
  return new Map(vm.formulas.map(([opcode, blocks]) => [opcode, { blocks: read(blocks) }]));
}
