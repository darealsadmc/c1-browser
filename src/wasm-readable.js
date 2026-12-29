// A WebAssembly module in readable form: functions as JavaScript that runs, every line with the bytes it stands for.
import { runtime, RUNTIME_NAMES } from './wasm-runtime.js';
import { Names, signatureOf } from './wasm-names.js';
import { printerFor, textOf } from './wasm-print.js';
import { tidy } from './wasm-tidy.js';
import { liftFunction, Unreadable } from './wasm-tree.js';
import { moduleFor } from './wasm-write.js';

const base64 = (bytes) => btoa(String.fromCharCode(...bytes));

export class ReadableModule {
  // `comment(expression, parent)`: text to put behind a number, `counted`: every loop and function calls tick()
  constructor(m, { comment, counted } = {}) {
    this.m = m;
    this.names = new Names(m);
    this.printer = printerFor(m, this.names, { comment, counted });
  }
  // { lines: [{ depth, text, at }], lifted } or { why } when there is no readable form
  read(f) {
    try {
      const lifted = tidy(liftFunction(this.m, f));
      return { lines: this.printer.print(f, lifted), lifted };
    } catch (e) {
      if (e instanceof Unreadable) return { why: e.message };
      throw e;
    }
  }
  // A value that is worked out before the program starts, such as where data goes.
  constant(instructions, type) {
    const at = instructions.at(-1)?.end ?? 0;
    const f = { params: [], locals: [], results: [type] };
    const { body } = liftFunction(this.m, f, [...instructions, { op: 'end', at, end: at }]);
    this.printer.locals = [];
    return this.printer.text(body[0].values[0]);
  }

  // Function -> why it has no readable form. Known after script().
  refused = new Map();
  #whole = null;

  // The parts of a script around the functions. `only`: numbers of the functions to write, all by default.
  parts(only) {
    const { m, names } = this;
    const list = only ? m.functions.filter((f) => only.has(f.index)) : m.functions;
    const functions = list
      .filter((f) => !f.import)
      .map((f) => {
        const { lines, why } = this.read(f);
        if (why) this.refused.set(f.index, why);
        const params = f.params.map((_, n) => `p${n}`).join(', ');
        return lines
          ? textOf(lines)
          : `function ${names.functions[f.index]}(${params}) {\n  trap(${JSON.stringify(`not readable: ${why}`)});\n}`;
      });
    const natives = [...this.printer.natives].map(([word, about]) => {
      const { takes, gives, hasPlace, memory } = about;
      const how = { takes, gives: gives[0], ...(hasPlace && { memory }) };
      const bytes = moduleFor(about, !!m.memories[memory]?.isShared && hasPlace);
      return `const ${word} = native('${base64(bytes)}', ${JSON.stringify(how)});`;
    });
    const globals = m.globals.map((g, n) => {
      const first = g.import ? `imports.globals[${n}]` : this.constant(g.first, g.type);
      return `let ${names.globals[n]} = ${first};`;
    });
    return { functions, natives, globals };
  }
  // The whole module as the text of a function that is given `imports` and what runtime() made.
  script(only) {
    if (only) return this.#write(only);
    this.#whole ??= this.#write();
    return this.#whole;
  }
  #write(only) {
    const { m, names } = this;
    const { functions, natives, globals } = this.parts(only);
    const has = (f) => f.import || !only || only.has(f.index);
    const known = m.functions.filter(has);
    const imported = known
      .filter((f) => f.import)
      .map((f) => `const ${names.functions[f.index]} = imports.functions[${f.index}];`);
    const tables = names.tables.map((name, n) => `const ${name} = table(${n});`);
    const typed = known.map((f) => `typed('${signatureOf(f)}', ${names.functions[f.index]});`);
    const reach = names.globals.map((g, n) => {
      const isShared = m.globals[n].import && m.globals[n].changes;
      return isShared ? g : `{ get value() { return ${g}; }, set value(v) { ${g} = v; } }`;
    });
    return [
      `const { ${RUNTIME_NAMES.join(', ')} } = words;`,
      ...imported,
      ...tables,
      ...natives,
      ...typed,
      ...globals,
      ...functions,
      `return { functions: { ${known.map((f) => `${f.index}: ${names.functions[f.index]}`).join(', ')} }, globals: [${reach.join(', ')}] };`,
    ].join('\n');
  }
}
export { runtime, textOf };
