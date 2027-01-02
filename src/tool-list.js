// Which tools a model sees at once. All of them together are 70 and more, and nobody finds the right one in there. The
// ones that answer most questions are listed. The others are behind two tools, so that a person can allow the reading
// ones without allowing any that change something.
import { namesFor, neededBy } from './arguments.js';

const GROUPS = {
  'Open and list': ['start', 'recipe', 'recordings', 'import', 'capture', 'watch'],
  'What a page did': ['overview', 'events', 'why', 'value', 'source', 'request', 'body', 'scripts', 'page', 'news'],
  'Where a value comes from': ['payload', 'find', 'follow', 'ask'],
  'Code and VMs': ['vm', 'deobfuscate'],
  'Stand in a replay': ['calls', 'go_to_call', 'step', 'open_variable', 'end_replay'],
  Compare: ['compare', 'diff'],
  Findings: ['note', 'notebook', 'name', 'names', 'test'],
  'For the person': ['show_site', 'show_request', 'show_compare'],
  'Act in the open browser': [
    ...['tabs', 'look', 'picture', 'go', 'move', 'click', 'type', 'press', 'scroll', 'answer', 'wait', 'run'],
    'show_aim',
  ],
};
const LISTED = new Set(Object.values(GROUPS).flat());
const REPLACED = new Set(['instances']); // by recordings
const WRITES = new Set([
  ...['blame', 'capture', 'watch', 'replay', 'taint', 'test', 'trace', 'what_if', 'go_to_call', 'step', 'end_replay'],
  ...[
    'note',
    'revise',
    'diff',
    'import',
    'confirm',
    'name',
    'check_name',
    'check_code',
    'try_script',
    'check_readable',
    'bundle',
    'mark',
    'check_program',
    'ghidra',
  ],
]);
const OUTSIDE = new Set(['blame', 'capture', 'watch']);
// These run a recording again when its steps are not known yet. Some of them only read, and nobody expects it of those.
const REPLAYS = new Set([
  ...['vm', 'payload', 'extract', 'deobfuscate', 'name', 'check_name', 'check_readable', 'try_script', 'bundle'],
  ...['check_program', 'replay', 'taint', 'test', 'trace', 'what_if', 'go_to_call', 'rebuild', 'probe_map'],
]);
const aboutOf = (name, { about }) => (REPLAYS.has(name) ? `${about} Can start a hidden browser.` : about);

export const isReadOnly = (name, verb) => !WRITES.has(name) && !verb.acts;
const spoken = (name) => name[0].toUpperCase() + name.slice(1).replaceAll('_', ' ');

// Without limits that say nothing.
function plain({ minimum, maximum, ...schema }) {
  if (schema.type !== 'integer') return schema;
  return { ...schema, ...(minimum !== 1 && { minimum }), ...(maximum < Number.MAX_SAFE_INTEGER && { maximum }) };
}
const schemaOf = (verb) => ({
  type: 'object',
  properties: Object.fromEntries(Object.entries(namesFor(verb)).map(([name, s]) => [name, plain(s)])),
  ...(neededBy(verb).length && { required: neededBy(verb) }),
  additionalProperties: false,
});
// By the protocol a tool that only reads needs no word about what it destroys.
const hints = (readOnlyHint, destructiveHint, openWorldHint) => ({
  readOnlyHint,
  ...(!readOnlyHint && { destructiveHint }),
  openWorldHint,
});
function toolOf(name, verb, panel) {
  return {
    name,
    title: spoken(name),
    description: aboutOf(name, verb),
    inputSchema: schemaOf(verb),
    annotations: hints(isReadOnly(name, verb), !!verb.acts, verb.acts !== undefined || OUTSIDE.has(name)),
    ...(verb.panel && { _meta: { ui: { resourceUri: panel } } }),
  };
}

const INPUT = {
  type: 'object',
  properties: {
    tool: { type: 'string', description: 'Its name. Without one, all are listed' },
    input: { type: 'object', description: 'Its arguments. Without them, they are explained' },
  },
  additionalProperties: false,
};

/** `all` lists every tool by itself, for clients that search among them. */
export function toolList(verbs, { panel, all = process.env.C1_TOOLS === 'all' } = {}) {
  const entries = Object.entries(verbs);
  if (all) return { tools: entries.map(([name, verb]) => toolOf(name, verb, panel)), behind: {} };
  const kept = entries.filter(([name]) => !LISTED.has(name) && !REPLACED.has(name));
  const behind = {
    more: Object.fromEntries(kept.filter(([name, verb]) => isReadOnly(name, verb))),
    change: Object.fromEntries(kept.filter(([name, verb]) => !isReadOnly(name, verb))),
  };
  const dispatcher = (name, about, readOnlyHint) => ({
    name,
    title: spoken(name),
    description: `${about}: ${Object.keys(behind[name]).join(', ')}. With tool alone it explains that one.`,
    inputSchema: INPUT,
    annotations: hints(readOnlyHint, true, !readOnlyHint),
  });
  const order = [...LISTED].filter((name) => verbs[name]);
  return {
    behind,
    tools: [
      ...order.map((name) => toolOf(name, verbs[name], panel)),
      dispatcher('more', 'Further tools that only read', true),
      dispatcher('change', 'Further tools that replay, record or change something', false),
    ],
  };
}

/** The list for clients from before June 2025, which look for the title in another place. */
export const withOldTitles = (tools) =>
  tools.map((tool) => ({ ...tool, annotations: { title: tool.title, ...tool.annotations } }));

/** The names of the tools a client sees, apart by whether they only read. */
export function namesByRight(verbs) {
  const { tools } = toolList(verbs, { all: false });
  const names = (isReading) => tools.filter((t) => t.annotations.readOnlyHint === isReading).map((t) => t.name);
  return { read: names(true), write: names(false) };
}

/** What `more` and `change` answer when no arguments came with it: undefined when the tool is to be called. */
export function explained(tools, { tool, input } = {}) {
  if (tool === undefined) {
    return { tools: Object.entries(tools).map(([name, verb]) => ({ tool: name, note: aboutOf(name, verb) })) };
  }
  if (!Object.hasOwn(tools, tool)) throw new Error(`No tool ${tool} here; there are ${Object.keys(tools).join(', ')}`);
  const needs = neededBy(tools[tool]);
  if (input !== undefined || (!needs.length && !Object.keys(tools[tool].props).length)) return undefined;
  return { tool, note: aboutOf(tool, tools[tool]), schema: schemaOf(tools[tool]) };
}
