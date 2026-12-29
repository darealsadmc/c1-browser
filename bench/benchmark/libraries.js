// How many names of a script find their place in its next version? Two published versions of a library are read, every
// variable of the newer one gets a meaningless name, and compare_code has to find the functions and names again. The
// names that the authors wrote are the known answers.
//
//   node bench/benchmark/libraries.js OLD.js NEW.js [--others]
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { carryNames, compareCode, readCode, sameVariables } from '../../src/code-compare.js';
import { Rewrite } from '../../src/rewrite.js';

/** The script with the name $0, $1 … for each variable, and Map: that name -> the one the authors gave. */
export function withoutNames(source) {
  const { ast, scopes, functions } = readCode(source);
  const { variables, parents } = scopes;
  const change = new Rewrite(source, parents);
  const given = new Map();
  variables.forEach((variable, n) => {
    // Not in the order of the script, so that the order says nothing.
    const name = `$${((n * 7919 + 5) % variables.length).toString(36)}`;
    given.set(name, variable.name);
    for (const id of new Set([...variable.refs, ...variable.declared])) change.set(id, () => name);
  });
  if (given.size !== variables.length) throw new Error('Two variables got the same name');
  return { text: change.of(ast), given, functions: functions.map((f) => f.name) };
}

/** What compare_code finds of `next` without its names, counted against the names that the authors gave. */
export function measure(old, next) {
  const bare = withoutNames(next);
  const start = performance.now();
  const first = readCode(old);
  const second = readCode(bare.text);
  const found = compareCode(first, second);
  const variables = sameVariables(first, second, found);
  const carried = carryNames(first, second, variables);
  const milliseconds = Math.round(performance.now() - start);

  const pairs = found.pairs.map(({ from, to, state }) => {
    return { old: first.functions[from].name, new: bare.functions[to], state };
  });
  const named = [...variables].map(([{ name }, { of }]) => ({ old: of.name, new: bare.given.get(name) }));
  const isSame = (pair) => pair.old === pair.new;
  const known = new Set(first.scopes.variables.map((v) => v.name));
  return {
    functions: {
      old: first.functions.length,
      new: second.functions.length,
      paired: pairs.length,
      sameName: pairs.filter(isSame).length,
      removed: found.removed.length,
      added: found.added.length,
    },
    variables: {
      new: second.scopes.variables.length,
      nameInBoth: [...bare.given.values()].filter((name) => known.has(name)).length,
      named: named.length,
      sameName: named.filter(isSame).length,
    },
    milliseconds,
    why: carried.why,
    others: { functions: pairs.filter((p) => !isSame(p)), variables: named.filter((p) => !isSame(p)) },
  };
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { others: { type: 'boolean' } } });
  if (positionals.length !== 2) throw new Error('Name two files: the older version and the newer one');
  const { others, ...counts } = measure(...positionals.map((file) => fs.readFileSync(file, 'utf8')));
  console.log(JSON.stringify(values.others ? { ...counts, others } : counts, null, 2));
}
