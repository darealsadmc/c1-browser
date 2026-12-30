import repl from 'node:repl';
import { harness } from './verbs.js';

// Every verb is a function: positional arguments first, then an optional object for the rest, e.g. capture(url, 3, {
// label: 'a' }).
export function startRepl(store, { input = process.stdin, output = process.stdout, terminal } = {}) {
  const { verbs, call, close } = harness(store);
  output.write('C1 harness. help() lists the verbs; .exit leaves.\n');
  const r = repl.start({ prompt: 'c1> ', input, output, terminal });
  for (const [name, v] of Object.entries(verbs))
    r.context[name] = (...given) => {
      const last = given.at(-1),
        rest = last && typeof last === 'object' && !Array.isArray(last) ? given.pop() : {};
      if (given.length > v.args.length)
        return Promise.reject(new Error(`${name}(${v.args.join(', ')}) got too many arguments`));
      return call(name, { ...Object.fromEntries(given.map((x, i) => [v.args[i], x])), ...rest });
    };
  r.context.help = () => {
    for (const [n, v] of Object.entries(verbs)) output.write(`${`${n}(${v.args.join(', ')})`.padEnd(30)}${v.about}\n`);
  };
  // Await results so verbs print their value instead of a pending promise.
  const evaluate = r.eval;
  r.eval = (code, ctx, file, done) =>
    evaluate.call(r, code, ctx, file, (e, v) => (e ? done(e) : Promise.resolve(v).then((x) => done(null, x), done)));
  return new Promise((ok) => r.on('exit', () => close().then(ok)));
}
