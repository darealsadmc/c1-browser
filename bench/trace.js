// Test rig only, never part of the browser. Until the V8 hook exists, this produces the same event stream by rewriting a script
// and running it in an empty sandbox. Run with --expose-internals, for the parser that ships inside Node.
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { generate, answer } from './vm.js';
const acorn = createRequire(import.meta.url)('internal/deps/acorn/acorn/dist/acorn');

export function rewrite(source) {
  const emit = (n) => {
    if (n.type === 'MemberExpression' && !n.optional)
      return n.computed
        ? `$.load(${n.start},${text(n.object)},${text(n.property)})`
        : `$.named(${n.start},${text(n.object)},${JSON.stringify(n.property.name)})`;
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression') {
      const c = n.callee,
        args = `[${n.arguments.map(text)}]`;
      return c.computed
        ? `$.callKeyed(${c.start},${text(c.object)},${text(c.property)},()=>${args})`
        : `$.call(${n.start},${text(c.object)},${JSON.stringify(c.property.name)},${args})`;
    }
    if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && n.left.computed) {
      const l = n.left,
        head = `${l.start},${text(l.object)},${text(l.property)}`;
      return n.operator === '='
        ? `$.store(${head},${text(n.right)})`
        : `$.update(${head},a=>a${n.operator.slice(0, -1)}(${text(n.right)}))`;
    }
    if (n.type === 'UpdateExpression' && n.argument.type === 'MemberExpression')
      throw new Error('update of a property is not supported here');
    return null;
  };
  const text = (n) => {
    const own = emit(n);
    if (own !== null) return own;
    const kids = Object.values(n)
      .flat()
      .filter((v) => v && typeof v.type === 'string')
      .sort((a, b) => a.start - b.start);
    let out = '',
      at = n.start;
    for (const k of kids) {
      if (k.start < at) continue;
      out += source.slice(at, k.start) + text(k);
      at = k.end;
    }
    return out + source.slice(at, n.end);
  };
  return text(acorn.parse(source, { ecmaVersion: 'latest' }));
}
export function trace(script, input) {
  const events = [],
    ids = new WeakMap();
  let next = 0;
  const id = (o) => {
      if (Object(o) !== o) return 0;
      if (!ids.has(o)) ids.set(o, ++next);
      return ids.get(o);
    },
    plain = (v) => (typeof v === 'number' ? v : null);
  const access = (t, site, o, key, v) => {
    events.push({ t, site, obj: id(o), key, value: plain(v), fn: typeof v === 'function' });
    return v;
  };
  const $ = {
    load: (s, o, k) => access('load', s, o, k, o[k]),
    store: (s, o, k, v) => {
      o[k] = v;
      access('store', s, o, k, o[k]);
      return v;
    },
    update: (s, o, k, f) => {
      const v = f(access('load', s, o, k, o[k]));
      o[k] = v;
      access('store', s, o, k, o[k]);
      return v;
    },
    named: (site, o, name) => {
      const v = o[name];
      if (typeof v === 'number') events.push({ t: 'named', site, obj: id(o), name, value: v });
      return v;
    },
    call: (site, o, name, args) => {
      events.push({ t: 'call', site, name, args: args.map(plain) });
      return o[name](...args);
    },
    callKeyed: (s, o, k, args) => access('load', s, o, k, o[k]).apply(o, args()),
  };
  const result = vm.runInNewContext(
    `${rewrite(script)};var out;solve(${JSON.stringify([...input])}).then(function(v){out=v});`,
    { $, Uint8Array, Uint32Array, Math, Reflect, Promise },
  );
  return result.then(() => events);
}
if (process.argv[2]) {
  const { seed, hideFetch, inputs } = JSON.parse(process.argv[2]),
    { script, truth } = generate({ seed, hideFetch, worker: false });
  console.log(
    JSON.stringify({
      truth,
      answers: inputs.map(answer),
      runs: await Promise.all(inputs.map((i) => trace(script, i))),
    }),
  );
}
