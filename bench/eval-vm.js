// A VM that its script hides behind eval, built like the large ones on the web. It is ours and public:
//
//   loader        decodes the text of the machine, puts a new number of empty lines before it, gives it to eval
//   machine       makes its handlers with direct eval, so they are scripts of their own that use its variables
//   made again    some handlers are made anew each time before they run, always with other names
//   own source    the key of the program is worked out from the text of the machine. Whoever changes one letter of it
//                 gets another program
//
// The program and its known answers come from bench/compile.js. The empty lines are not in the text of the function,
// so their number changes nothing but the length and the digest of the script.
import { compile } from './compile.js';

const MOST_LINES = 4000;
const SHIFT = 5; // Of the text that the loader decodes

const digest = (text) => {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 33 + text.charCodeAt(i)) & 0xffff;
  return h;
};

// `if (o === 9) { r[C[p + 1]] = …; p = p + 4; }` of the interpreter, by opcode, as functions with a name to fill in.
export function handlersOf({ interpreter, opcode }) {
  const lines = interpreter.split('\n').map((line) => line.replace(/^function vm.*?(?=if \(o ===)/, ''));
  return [...opcode.values()].map((number) => {
    const start = `if (o === ${number}) { `;
    const line = lines.find((one) => one.includes(start));
    const body = line.slice(line.indexOf(start) + start.length).replace(/ \}( \} \})?$/, '');
    const inside = body.replace(/return ([^;]+);/, 'out = $1; p = -1;').replaceAll('p + ', '@ + ');
    return [number, `0,function (@) { ${inside} }`];
  });
}

// `again`: every how-many-th handler is made anew before it runs.
function machineOf(made, again) {
  const texts = handlersOf(made);
  const fresh = texts.filter((_, n) => n % again === 0).map(([number]) => number);
  return `(function machine(C, r) {
  let p = 0, out, made = 0, key = 0;
  const H = [], T = { ${texts.map(([number, text]) => `${number}: ${JSON.stringify(text)}`).join(', ')} };
  const own = machine.toString();
  for (let i = 0; i < own.length; i++) key = (key * 33 + own.charCodeAt(i)) & 65535;
  for (let i = 0; i < C.length; i++) if (typeof C[i] === 'number') C[i] = C[i] - key;
  const make = function (o) { H[o] = eval(T[o].split('@').join('a' + made++)); };
  for (const o in T) make(o);
  while (p >= 0) {
    const o = C[p];
    if (${fresh.map((number) => `o === ${number}`).join(' || ')}) make(o);
    H[o](p);
  }
  return out;
})`;
}

const literal = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));

/** { source(args), expected(args), layers, machine } like compile(). `again`: see above. */
export function behindEval(code, { seed = 1, again = 4 } = {}) {
  const made = compile(code, { seed });
  const machine = machineOf(made, again);
  const key = digest(machine.slice(1, -1));
  if (made.program.some((v) => typeof v === 'number' && !Number.isSafeInteger(v)))
    throw new Error('Only whole numbers');
  const program = made.program.map((v) => literal(typeof v === 'number' ? v + key : v));
  const hidden = JSON.stringify([...machine].map((c) => String.fromCharCode(c.charCodeAt(0) + SHIFT)).join(''));
  const loader = `var load = function (text) {
  var out = '';
  for (var i = 0; i < text.length; i++) out += String.fromCharCode(text.charCodeAt(i) - ${SHIFT});
  return (0, eval)('\\n'.repeat(1 + Math.floor(Math.random() * ${MOST_LINES})) + out);
};
var hidden = ${hidden};`;
  const outside = made.layers[0].registersFor([]).length; // Names that the program uses and did not declare
  const free = outside ? made.params.slice(-outside) : [];
  return {
    ...made,
    machine,
    source: (args) => `${loader}\nload(hidden)([${program}], [${[...args.map(literal), ...free].join(', ')}])`,
  };
}
