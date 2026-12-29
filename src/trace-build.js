// Which V8 wrote a trace. src/shadow.js and src/step-check.js work out what a bytecode does from their own list, and
// that list was compared with the one of one V8 (test/bytecodes.test.js). For another one nothing is certain.

// Hash of V8's list of bytecodes -> a version that has it. Several versions can have the same one.
// `node --test test/bytecodes.test.js` says the hash of a new V8 when the list has changed.
export const KNOWN_LISTS = new Map([['4359b0bd', '15.9']]);

// The same as HashOfBytecodes() in engine/v8/build_name.h. `list`: name -> { use, types }, as bytecodes.h has them:
// { use: 'ReadAccumulator', types: ', OperandType::kReg, OperandType::kIdx' }.
export function hashOf(list) {
  const lines = [...list].map(([name, { use, types }]) => {
    const operands = [...types.matchAll(/OperandType::k(\w+)/g)].map(([, type]) => type);
    return `${[name, use, ...operands].join()};`;
  });
  lines.sort();
  let hash = 2166136261;
  for (const line of lines) for (const c of line) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(16).padStart(8, '0');
}

// { v8, bytecodes, flags, runs, isKnown }, or undefined for a trace of a browser that did not write it yet.
export function buildOf(records) {
  const found = records.find((r) => r.kind === 'Build');
  if (!found) return undefined;
  const build = JSON.parse(found.fields.value);
  // The code of a WebAssembly module is the same in every V8.
  return { ...build, isKnown: build.runs !== 'ignition' || KNOWN_LISTS.has(build.bytecodes) };
}

// What to say with everything that is read out of the trace, or undefined.
export function doubtOf(build) {
  if (!build || build.isKnown) return undefined;
  const known = [...KNOWN_LISTS.values()].join(', ');
  return (
    `the trace was written by V8 ${build.v8}, whose bytecodes are other ones than those of V8 ${known} that C1 knows: ` +
    'what is worked out here can be wrong'
  );
}
