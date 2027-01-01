// Scripts whose functions use the variables around them in every way: in blocks, loops, handlers of errors and other
// functions, read, changed, hidden by another one with the same name, handed to the language or kept for later.
const LETTERS = ['a', 'b', 'c', 'd', 'e', 'f'];
const AT_ONCE = ['map', 'filter', 'forEach', 'some', 'every', 'flatMap', 'find', 'findLastIndex'];

/**
 * `random()` gives whole numbers, as randomFrom() of src/chosen-inputs.js does. What comes out may declare a name
 * twice, which no engine takes. Loops end, because nothing else can change `t`, and no text grows:
 * all signs give numbers.
 */
export function randomFunctions(random) {
  const below = (n) => random() % n;
  const one = (...all) => all[below(all.length)];
  const rarely = (n) => below(n) === 0;
  let made = 0;
  const numbered = (word) => `${word}${made++}`;
  const fresh = (scope) => {
    const name = rarely(4) ? one(...LETTERS) : numbered(one(...LETTERS));
    return scope.own.has(name) ? numbered(name) : name;
  };
  const within = (scope, names = [], more = {}) => ({
    ...scope,
    all: [...scope.all, ...names],
    own: new Set(names),
    ...more,
  });
  const declare = (scope, name, isConstant) => {
    scope.own.add(name);
    scope.all.push(name);
    if (isConstant) scope.constant.add(name);
    else scope.constant.delete(name);
  };
  const read = ({ all }) => (all.length && !rarely(6) ? all[all.length - 1 - below(Math.min(all.length, 6))] : '3');
  const changing = ({ all, constant }) => {
    const free = all.filter((name) => !constant.has(name));
    return free.length ? free[free.length - 1 - below(Math.min(free.length, 5))] : null;
  };
  function value(scope, depth) {
    if (depth <= 0) return read(scope);
    const inner = () => value(scope, depth - 1);
    switch (below(13)) {
      case 0:
        return `(${inner()} * ${inner()})`;
      case 1:
        return `Math.max(${inner()}, ${inner()})`;
      case 2:
        return `[${inner()}, 2].${one(...AT_ONCE)}(${func(scope, depth - 1)})`;
      case 3:
        return `call(${func(scope, depth - 1)}, ${inner()})`;
      case 4:
        return rarely(5) ? one('arguments.length', 'this', 'page', 'new.target', 'undefined', 'NaN') : inner();
      case 5:
        return `({ x: ${inner()} }).x`;
      case 6: {
        const name = one('add', 'call2', 'x');
        const sort = one('', '', '*', 'async ', 'get ');
        if (sort === 'get ') return `({ get ${name}() ${body(within(scope), depth - 1)} }).${name}`;
        return `({ ${sort}${name}${params(scope, depth, (s) => body(s, depth - 1))} }).${name}(${inner()})`;
      }
      default:
        return `(${inner()} - ${inner()})`;
    }
  }
  function params(scope, depth, rest) {
    const names = Array.from({ length: below(3) }, () => (rarely(3) ? one(...LETTERS) : numbered('p')));
    const all = [...new Set(names)];
    const inside = within(scope, all);
    inside.constant = new Set([...scope.constant].filter((name) => !all.includes(name)));
    const told = all.map((name) => (rarely(25) ? one(`${name} = ${read(scope)}`, `{ ${name} }`, `...${name}`) : name));
    return `(${told.join(', ')}) ${rest(inside)}`;
  }
  function func(scope, depth) {
    const own = (inside) => body(inside, depth);
    switch (below(8)) {
      case 0:
        return `function ${params(scope, depth, own)}`;
      case 1: {
        const name = numbered('self');
        return `function ${name}${params(within(scope, [name]), depth, own)}`;
      }
      case 2:
        return rarely(3) ? `${one('async function', 'function*')} ${params(scope, depth, own)}` : func(scope, depth);
      case 3:
        return `${rarely(6) ? 'async ' : ''}${params(scope, depth, (inside) => `=> ${body(inside, depth)}`)}`;
      default:
        return params(scope, depth, (inside) => `=> ${value(inside, depth)}`);
    }
  }
  const body = (scope, depth) => {
    const text = several(scope, depth);
    return `{ ${text} return ${value(scope, 1)}; }`;
  };
  const block = (scope, depth, names) => `{ ${several(within(scope, names), depth - 1)} }`;
  const several = (scope, depth) => Array.from({ length: 1 + below(3) }, () => statement(scope, depth)).join(' ');
  function change(scope) {
    const name = changing(scope);
    if (!name) return ';';
    const to = value(scope, 1);
    return one(
      `${name} = ${to};`,
      `${name} -= ${to};`,
      `${name}++;`,
      `[${name}] = [${to}];`,
      `({ ${name} } = { ${name}: ${to} });`,
      `for (${name} of [1, 2]) ;`,
    );
  }
  // A function that changes a variable of the one around it
  const changer = (name) =>
    one(
      `(p) => { ${name} -= p; }`,
      `function (p) { if (p) ${name}++; }`,
      `(p) => { ({ ${name} } = { ${name}: ${name} - p }); }`,
      `(p) => { const box = ${name}; ${name} = box * p; }`,
      `(p) => [p].map((q) => (${name} -= q))`,
      `(p) => { ${name} = (() => ${name} - p)(); }`,
    );
  function statement(scope, depth) {
    const deep = depth > 0;
    switch (below(deep ? 20 : 5)) {
      case 0:
      case 1: {
        const name = fresh(scope);
        const word = one('let', 'let', 'const', 'var');
        const text = `${word} ${name} = ${value(scope, depth)};`;
        declare(scope, name, word === 'const');
        return text;
      }
      case 2:
        return change(scope);
      case 3:
        return `keep.push(${func(scope, depth - 1)});`;
      case 4:
        return `out.push(${value(scope, depth)});`;
      case 5:
        return block(scope, depth);
      case 6: {
        const name = numbered('i');
        return `for (let ${name} = 0, t = 0; t++ < 2; ${name}++) ${block(scope, depth, [name])}`;
      }
      case 7: {
        const name = numbered('k');
        return `for (${one('const', 'let', 'var')} ${name} ${one('of [1, 2]', 'in { x: 1 }')}) ${block(scope, depth, [name])}`;
      }
      case 8: {
        const name = rarely(2) ? 'e' : numbered('e');
        return `try { throw ${value(scope, 1)}; } catch (${name}) ${block(scope, depth, [name])}`;
      }
      case 9: {
        const name = numbered('g');
        const text = `function ${name}${params(scope, depth, (inside) => body(inside, depth - 1))} out.push(${name}(1));`;
        declare(scope, name, false);
        return text;
      }
      case 10:
        return `if (${value(scope, 1)}) ${block(scope, depth)} else ${block(scope, depth)}`;
      case 17:
      case 18: {
        const name = fresh(scope);
        const word = one('let', 'let', 'var');
        declare(scope, name, false);
        const call = `[1, 2].${one('forEach', 'map', 'push')}(${changer(name)})`;
        const more = rarely(4) ? `${name}++;` : '';
        return `${word} ${name} = ${value(scope, 0)}; ${call}; ${more} out.push(${name});`;
      }
      case 11:
        return `out.push([${value(scope, 1)}].${one(...AT_ONCE)}(${func(scope, depth - 1)}));`;
      case 12:
        return `{ let n = 0, t = 0; do { n++; ${several(within(scope, ['n']), depth - 1)} } while (t++ < 1); }`;
      case 13:
        return rarely(6) ? `class ${numbered('K')} { x = ${value(scope, 1)}; m() { return 1; } }` : change(scope);
      case 14:
        return `switch (1) { case 1: ${several(within(scope), depth - 1)} }`;
      default: {
        const name = fresh(scope);
        const text = `const ${name} = ${func(scope, depth - 1)}; out.push(${name}(2));`;
        declare(scope, name, true);
        return text;
      }
    }
  }
  const scope = { all: [], own: new Set(), constant: new Set() };
  const top = `var top1 = 1; let top2 = 2; const keep = [], out = [];
    const call = (f, v) => { let gave = f(v); if (gave?.next) gave = gave.next().value; return gave; };`;
  const start = within(scope, ['a', 'b', ...(rarely(2) ? ['top1', 'top2'] : [])]);
  return `${top}
    function outer(a, b) { ${Array.from({ length: 4 }, () => `try { ${several(within(start), 3)} } catch {}`).join('\n')}
      ${several(start, 3)} }
    try { outer(4, 5); } catch {}
    for (const f of keep.slice(0, 40)) try { call(f, 1); } catch {}`;
}
