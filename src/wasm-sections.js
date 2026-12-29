// The sections of a WebAssembly module as rows: where each stands, how large it is and what it holds.
import { readModule } from './wasm-module.js';

const LISTS = {
  type: ['types', 'type'],
  function: ['functions', 'function'],
  table: ['tables', 'table'],
  memory: ['memories', 'memory'],
  global: ['globals', 'global'],
  export: ['exports', 'export'],
  element: ['elements', 'segment'],
  data: ['data', 'segment'],
  tag: ['tags', 'tag'],
};
const WITH_IMPORTS = ['functions', 'tables', 'memories', 'globals', 'tags'];

/** { rows: [{ name, at, size, count, of, own }], problems }: `count` things `of` a kind, or a name of its `own`. */
export function wasmSections(bytes) {
  let m;
  try {
    m = readModule(bytes);
  } catch (e) {
    return { rows: [], problems: [e.message] };
  }
  const owned = (list) => m[list].filter((x) => !x.import).length;
  const imported = WITH_IMPORTS.reduce((n, list) => n + m[list].length - owned(list), 0);
  const holds = ({ name, at }) => {
    if (name === 'custom') return { own: m.custom.find((c) => c.at === at)?.name };
    if (name === 'import') return { count: imported, of: 'import' };
    if (name === 'code') return { count: owned('functions'), of: 'function' };
    if (name === 'start') return { own: `function ${m.start}` };
    const [list, of] = LISTS[name] ?? [];
    return list && { count: owned(list), of };
  };
  return {
    rows: m.sections.map((s) => ({ name: s.name, at: s.at, size: s.end - s.at, ...holds(s) })),
    problems: m.problems,
  };
}
