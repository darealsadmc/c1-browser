// Functions of the script that a program hands to others, such as the one in `[v].map((x) => x + 1)`. A formula only
// has the place where such a function stands, and its text is read there. One that uses nothing from outside can stand
// in the code of the program as it is. Of any other one the code has a name that says so when it is called.
import { isFunction, parse, scopesOf, usedBy, walk } from './scopes.js';
import { isAlwaysThere, isStandard } from './standard.js';

const PLACE = /^function:(\d*):(\d+)$/;
const MOST_TEXT = 2000; // Characters. What is longer hides the program
// These mean what the function stands in, or how it was called.
const AROUND = new Set(['ThisExpression', 'Super', 'MetaProperty']);

// V8 has a function begin at its parameters. Its name is left out: one that calls itself by it uses a variable, and
// another function can be in that one later. A method has no head, so it does not parse.
const MOST_HEAD = 200;
function headOf(before) {
  const [head, isAsync, star] = /\b(async\s+)?function\s*(\*?)\s*[\w$]*\s*$/.exec(before.slice(-MOST_HEAD)) ?? [];
  if (head) return `${isAsync ? 'async ' : ''}function${star} `;
  return /\basync\s*$/.test(before.slice(-MOST_HEAD)) ? 'async ' : '';
}

/** Gives the text of the function that begins at a place of the scripts, or null. */
export function functionTexts(records, codes) {
  const scripts = records.filter((r) => r.kind === 'ScriptCompiled' && typeof r.fields.source === 'string');
  return (script, start) => {
    const code = [...codes.values()].find((c) => String(c.script ?? '') === script && c.start === start);
    // The V8 test program runs one script and gives it no number.
    const from = scripts.find(({ fields: f }) => f.script === undefined || String(f.script) === script);
    if (!code || !from) return null;
    const { source } = from.fields;
    return headOf(source.slice(0, code.start)) + source.slice(code.start, code.end);
  };
}

/** Whether a function does the same wherever it stands. */
export function isClosed(text) {
  try {
    const ast = parse(`(${text})`);
    const node = ast.body[0].expression;
    if (ast.body.length !== 1 || !isFunction(node)) return false;
    const { variables, names } = usedBy(node, scopesOf(ast));
    return (
      !variables.size &&
      [...names].every((name) => isStandard(name) || isAlwaysThere(name)) &&
      ![...walk(node)].some((n) => AROUND.has(n.type))
    );
  } catch {
    return false; // A method, `{ add(x) { … } }`, is no function for itself
  }
}

/** The names of these functions in one program, and the lines that declare them. */
export class NamedFunctions {
  #names = new Map(); // Name in the formulas -> { name, line }
  #textOf;
  constructor(textOf) {
    this.#textOf = textOf;
  }
  /** What the code calls the function that has this name in the formulas, or null if it is none. */
  of(about, taken) {
    const [, script, start] = PLACE.exec(about) ?? [];
    if (start === undefined) return null;
    if (!this.#names.has(about)) {
      let name = `fn${start}`;
      for (let n = 2; taken.has(name); n++) name = `fn${start}_${n}`;
      taken.add(name);
      this.#names.set(about, { name, line: this.#declare(name, this.#textOf?.(script, Number(start))) });
    }
    return this.#names.get(about).name;
  }
  #declare(name, text) {
    if (text && text.length <= MOST_TEXT && isClosed(text)) return `const ${name} = ${text};`;
    const why = text ? 'uses more than what it is given' : 'is not in the recording';
    return `const ${name} = () => stopped(${JSON.stringify(`a function of the script that ${why}`)});`;
  }
  lines() {
    const all = [...this.#names.values()].flatMap(({ line }) => line.split('\n'));
    return all.map((text) => ({ text: `  ${text}` }));
  }
}
