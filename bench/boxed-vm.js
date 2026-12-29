// A VM of ours whose handlers do not stand in a list as they are, but each in a box with other things. The number read
// from the program picks the box, a function of the machine takes the handler out of it, and only then it is called.
// The loop runs a few instructions a call, as machines do that leave the page time to breathe.
//
// The program and its known answers come from bench/compile.js.
import { compile } from './compile.js';
import { handlersOf } from './eval-vm.js';

const A_CALL = 50; // Instructions
const literal = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));

/** { source(args), expected(args), layers } like compile() */
export function inBoxes(code, options) {
  const made = compile(code, options);
  const boxes = handlersOf(made).map(([number, text]) => {
    return `${number}: { used: 0, value: (${text.replaceAll('@', 'a')}) }`;
  });
  const machine = `function machine(C, r) {
  let p = 0, out;
  const boxes = { ${boxes.join(', ')} };
  const inside = (number) => {
    const box = boxes[number];
    if (box === undefined) throw new Error('No box ' + number);
    box.used++;
    return box.value;
  };
  const some = (n) => { while (n-- && p >= 0) inside(C[p])(p); };
  while (p >= 0) some(${A_CALL});
  return out;
}`;
  const outside = made.layers[0].registersFor([]).length; // Names that the program uses and did not declare
  const free = outside ? made.params.slice(-outside) : [];
  return {
    ...made,
    source: (args) =>
      `${machine}\nmachine([${made.program.map(literal)}], [${[...args.map(literal), ...free].join(', ')}])`,
  };
}
