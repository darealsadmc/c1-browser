// Scripts full of lists and objects of every kind, each in a place where V8 makes it in another order or not at all.
/** `random(n)` gives a whole number below n. */
export function randomLiterals(random) {
  const pick = (...all) => all[random(all.length)];
  const number = () => pick('0', '1', '2.5', '-3', '0x1f', '1e3', '-0', '7', '100');
  const text = () => pick("'a'", '"b c"', "''", '`t`', "'x\\ny'");
  const constant = (depth) =>
    pick(
      number,
      number,
      text,
      () => pick('true', 'false', 'null', '!0', '!1', '-(-2)', '~5', '+4', "!'a'", '!null', '![1]'),
      () => `${number()} ${pick('+', '-', '*', '/', '|', '&', '^', '<<', '>>', '>>>')} ${number()}`,
      () => (depth ? list(depth - 1, true) : '5'),
      () => (depth ? object(depth - 1, true) : '6'),
    )();
  const open = (depth) =>
    pick(
      () => pick('x', 'x + 1', 'f(1)', '/r/g', 'void 0', 'undefined', '`${x}`', '() => 1', 'typeof x', '(1, 2)'),
      () => pick('1 ? 2 : 3', '1 && 2', '2 ** 3', '5 % 3', "'a' + 'b'", "-'1'", '5n', 'x ? 1 : 2', "typeof 'a'"),
      () => (depth ? list(depth - 1) : 'x'),
      () => (depth ? object(depth - 1) : 'x'),
    )();
  const value = (depth, isConstant) => (isConstant || random(3) ? constant(depth) : open(depth));
  const many = (make, most = 5) => Array.from({ length: random(most) }, make);
  const list = (depth, isConstant) => {
    const all = many(() => (!isConstant && !random(14) ? pick('...[1, x]', '') : value(depth, isConstant)));
    return `[${all.join(', ')}]`;
  };
  const key = () => pick('a', 'b', 'c', "'d e'", '1', '2', '0', "'7'", '1.5', 'get', 'x1');
  const object = (depth, isConstant) => {
    const all = many(() => {
      if (isConstant || random(7)) return `${key()}: ${value(depth, isConstant)}`;
      return pick('x', '[x]: 1', "['a']: 2", '...{ a: 1 }', 'm() {}', 'get g() { return 1; }', 'set g(v) {}', '__proto__: null'); // prettier-ignore
    });
    return `({ ${all.join(', ')} })`;
  };
  const literal = () => (random(2) ? list(2) : object(2));
  const statement = () =>
    pick(
      () => `y = ${literal()};`,
      () => `y = ${literal()};`,
      () => `f(${literal()}, ${literal()});`,
      () => `f(1, ...${list(1)}, ${literal()});`,
      () => `for (let i = ${literal()}; n++ < 2; ${literal()}) { y = ${literal()}; }`,
      () => `if (${literal()}) y = ${literal()}; else y = ${literal()};`,
      () => `switch (${literal()}) { case ${literal()}: y = ${literal()}; default: y = ${literal()}; }`,
      () => `for (const k of ${list(1)}) y = ${literal()};`,
      () => `for (const k in ${object(1)}) y = ${literal()};`,
      () => `{ const { a: p = ${literal()} } = ${object(1)}; y = p; }`,
      () => `[y = ${literal()}] = ${list(1)};`,
      () => `y = ((p = ${literal()}) => ${literal()})();`,
      () => `y = (function () { return ${literal()}; })();`,
    )();
  const body = many(statement, 7).join('\n  ');
  return `let y, n = 0; const f = (...all) => all.length; (function (x) {\n  ${body}\n  return y;\n})(${number()});`;
}

/** Functions in functions that write variables and properties in every way, of which some run and others do not. */
export function randomWrites(random) {
  const pick = (...all) => all[random(all.length)];
  const many = (make, most) => Array.from({ length: 1 + random(most) }, make);
  const name = () => pick('a', 'b', 'c', 'd', 'e');
  const key = () =>
    pick('.p', '.q', '.r', '.s', "['t u']", '[1]', "['v']", '[a]', '[`w`]', '[2.50]', '.x.y', '?.z', '.#h');
  const member = () => `box${pick(key, key, () => '.p')()}`.replace('.#h', '.h');
  const target = () =>
    pick(
      name,
      member,
      member,
      () => `[${target()}, ${name()} = 2]`,
      () => `{ k: ${target()}, [${member()}]: ${name()}, ...${name()} }`,
    )();
  const assigned = () => target().replaceAll('?.', '.');
  const write = () =>
    pick(
      () => `(${assigned()} = [1, 2]);`,
      () => `${pick(name, () => member().replaceAll('?.', '.'))()} ${pick('+=', '??=', '||=', '**=')} 1;`,
      () => `${pick(name, () => member().replaceAll('?.', '.'))()}${pick('++', '--')};`,
      () => `delete ${member()};`,
      () => `for (${assigned()} of []) { ${write()} }`,
      () => `for (${name()} in {}) ${write()}`,
      () => `Object.assign(${pick('box', '{ no: 1 }', name())}, { ${pick('l', "'m n'", '3', '[a]', '...box')}: 1 }, ${name()});`.replace('...box: 1', '...box'), // prettier-ignore
      () => `Object.defineProperty(${name()}, ${pick("'n'", '4', 'a', 'null', 'true')}, { o: 1 });`,
      () => `{ let ${name()} = 1; ${write()} }`,
      () => `try { ${write()} } catch (${name()}) { ${write()} }`,
      () => `box.read; box.calls();`,
    )();
  const functionOf = (depth) => {
    const own = many(() => pick(`var ${name()} = 1;`, `var ${name()};`, ''), 2).join(' ');
    const body = `${own} ${many(write, 3).join(' ')} ${depth ? many(() => functionOf(depth - 1), 2).join('\n') : ''}`;
    const params = pick('', name(), `{ ${name()} }`);
    return pick(
      () => `(function (${params}) { ${body} })${pick('', '', '({})')};`,
      () => `(() => { ${body} })${pick('', '()')};`,
      () => `function ${pick('f', 'g', name())}(${params}) { ${body} }`,
      () => `({ m(${params}) { ${body} }, get n() { ${body} } })${pick('', '.m({})')};`,
      () => `(class { static m(${params}) { ${body.replaceAll('delete ', '')} } })${pick('', '.m({})')};`,
      () => `${name()} = async (${params}) => { ${body} };`,
    )();
  };
  return `var a = {}, b = {}, c = {}, d, e; const box = { x: {} };\n${many(() => functionOf(2), 3).join('\n')}`;
}
