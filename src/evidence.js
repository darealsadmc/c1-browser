// How something is known. Every answer about a session says it, and every note. The one place for all verbs: a new verb
// that takes a recording has it by itself, and those whose answer is about something else are named here.
import { takesSession } from './arguments.js';
import { pick } from './diff.js';

export const EVIDENCE = {
  live: 'seen live: a page really did this on the network',
  replay: 'seen in a replay: offline, with the recorded answers',
  file: 'read from a recording that is not saved here',
};
const RAN_AGAIN = 'This answer comes from running it again offline';
const words = (text) => new Set(text.split(' '));
// These make something new, or tell what people and agents said, or look through all recordings.
const OTHERWISE = words(
  'import replay bundle ghidra note revise confirm name check_name check_code check_program mark names marks codes seen_before',
);
const STANDS_IN_REPLAY = words('step open_variable');
const RUNS_AGAIN = words(
  'vm deobfuscate payload rebuild extract go_to_call test what_if trace taint try_script check_readable',
);
const SCRIPT_IN = /^(.+):\d+(:all)?$/; // RECORDING:SCRIPT
const isSaved = (recording) => /^\d+$/.test(String(recording));

const kindOf = (instance) => (JSON.parse(instance.config ?? '{}').replayOf ? 'replay' : 'live');
const kindsOf = (store, id) => store.all('SELECT * FROM instances WHERE id=?', id).map(kindOf);
/** The saved session that row `id` of this table belongs to, 0 for none. */
export const sessionWith = (store, table, id) =>
  store.all(`SELECT instance FROM ${table} WHERE id=?`, Number(id))[0]?.instance ?? 0;

/** What a verb was asked about: for each side the kinds of the recordings in it, such as [['live'], ['replay']]. */
function sidesOf(store, name, verb, input) {
  const { recording, id, event, against, a, b, script, module, first, second } = input;
  const named = (from) => {
    if (from === undefined) return [];
    if (isSaved(from)) return kindsOf(store, Number(from));
    return [from === 'live' ? 'live' : 'file'];
  };
  const inScript = (from) => {
    const [, holds] = SCRIPT_IN.exec(from ?? '') ?? [];
    return named(holds);
  };
  if (name === 'diff') return [a, b].map((group) => pick(store, group).flatMap((n) => kindsOf(store, n)));
  if (name === 'compare') return [named(a), named(b)];
  if (name === 'compare_code') return [inScript(first), inScript(second)];
  if (name === 'wasm') return [inScript(module), inScript(against)];
  if (/^(deobfuscate|try_script|check_readable)$/.test(name)) return [inScript(script)];
  if (recording !== undefined) {
    // A trace is named like a script. For vm `against` can be a step as well.
    const one = SCRIPT_IN.test(recording) ? inScript(recording) : named(recording);
    return [one, name === 'vm' ? inScript(against) : named(against)];
  }
  if (name === 'news') return [['live']]; // Without a recording it is the open browser.
  if (event !== undefined) return [kindsOf(store, sessionWith(store, 'events', event))];
  if (id === undefined) return [];
  if (name === 'request') return [kindsOf(store, sessionWith(store, 'requests', id))];
  return [takesSession(verb) ? kindsOf(store, id) : []];
}
// A trace that holds every step already is only read.
const isRunAgain = (name, { recording, script }) =>
  RUNS_AGAIN.has(name) && (name !== 'vm' || script !== undefined || SCRIPT_IN.test(recording));
const told = (kinds) => [...new Set(kinds)].map((kind) => EVIDENCE[kind]).join('; and ');

/** How the answer of this verb is known. Undefined when it is not about sessions. */
export function evidenceOf(store, name, verb, input) {
  if (STANDS_IN_REPLAY.has(name)) return EVIDENCE.replay;
  if (OTHERWISE.has(name) || verb.acts !== undefined || verb.panel) return undefined;
  const [one, two] = sidesOf(store, name, verb, input).map(told).filter(Boolean);
  if (one === undefined) return undefined;
  const both = one === two ? `both ${one}` : `the first: ${one}. The second: ${two}`;
  const known = two === undefined ? one : both;
  return isRunAgain(name, input) ? `${known}. ${RAN_AGAIN}` : known;
}

/** How a note about this saved session is known. */
export const evidenceOfSession = (store, id) => told(kindsOf(store, id));
