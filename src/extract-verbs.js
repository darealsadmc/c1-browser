// The verb that writes the code behind a request, or behind one field of it, as a small script. src/extract.js has the
// method; here is what an agent gives and gets.
import { asFile, cutOut, writtenOut } from './extract.js';
import { gaveThen } from './gave-then.js';
import { layerOf, said } from './layers.js';
import { literal } from './source-text.js';
import { itemLine } from './follow.js';
import { by } from './overview.js';
import { aimAt, eventOf, requestOf, searchSender, sentBy } from './payload-verbs.js';
import { findSent } from './payload.js';
import { placesOfFields } from './text-fields.js';
import { fromPage } from './untrusted.js';

const LINES = 200;
const LONG = 200;
const LONGEST = 2000; // Characters of a line
const FIELDS = 60;
const PLACES = 20; // Of decisions
const LAYER = 30; // Calculations of one layer
const SHORT = 60; // Characters of a value inside a calculation

const NO_SOCKETS =
  'What was sent through a WebSocket cannot be traced yet: an offline replay does not open one, so the code that sends never runs. value and request show the messages themselves';
const SHOWN = new Set(['code', 'file', 'steps']);

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const cut = (text, most = LONG) =>
  text.length > most ? `${text.slice(0, most)}... (${text.length} characters)` : text;

// What the script holds for this recording only. All of it is known, so nobody has to find out by trying.
function limitsOf({ loops, decisions, others, given, whyLong }) {
  const fixed = loops.filter((l) => l.isFixed).length;
  const unknown = given.filter((i) => !i.reading).length;
  return [
    fixed && fixed === loops.length && `All ${plural(fixed, 'loop')} run as often as in the recording`,
    fixed &&
      fixed < loops.length &&
      `${fixed} of ${loops.length} loops run as often as in the recording; the others end where the script ended them`,
    decisions.times &&
      `Until then the page decided ${plural(decisions.times, 'time')} at ${plural(decisions.places, 'place')} by something that came from an input. The code has only the ways that were taken`,
    unknown &&
      `${plural(unknown, 'input')} without a reading: a value that no calculation here gives, so what made it is not in the code`,
    others && `${plural(others, 'other calculation')} gave the same value as this field; the last one is shown`,
    whyLong && `Without loops, because with them ${whyLong[0].toLowerCase()}${whyLong.slice(1)}`,
  ].filter(Boolean);
}

// How much there was and how much of it is left, so that a short answer does not look like all there is.
function sizesOf(found, code) {
  return {
    before: { steps: found.steps, trace_bytes: found.size },
    after: { calculations: found.calculations, steps: found.used, ...(code && sizeOf(code)) },
    steps_left_out: found.steps - found.used,
    unknown_sources: found.given ? found.given.filter((i) => !i.reading).length : unknownIn(found),
  };
}
const sizeOf = (code) => ({ lines: code.split('\n').length, characters: code.length });
const unknownIn = ({ inputs }) => inputs.filter((i) => !i.name).length;

// They are not in the code: it goes the ways that were taken.
function decisionsOf({ places, times, all }) {
  if (!times) return {};
  const items = all.slice(0, PLACES).map((d) => ({
    v8_script: d.script,
    data: fromPage('script', { function: d.function || '(no name)' }),
    function_at: d.function_at,
    bytecode: d.offset,
    times: d.times,
    yes: d.yes,
    first_step: d.first_step,
    made_of: d.made_of.map((api) => ({ api })),
  }));
  const more = all.length > PLACES && { left_out: `${all.length - PLACES} more places` };
  return { decisions: { places, times, items, ...more } };
}

/** What `extract` found, as an answer: the code, the inputs and what is not general in it. */
export function described(found, { limit = LINES, eventFor = () => undefined, isFile = false } = {}) {
  const checked = found.isRight
    ? 'It ran alone with the inputs below and gave exactly the recorded value'
    : `NOT right: ${found.why}. Do not rely on it`;
  const limits = limitsOf(found);
  const code = isFile && found.code ? asFile(found, [checked, ...limits]) : found.code;
  const lines = code?.split('\n') ?? [];
  // A file with a line cut in the middle would not run.
  const shown = lines.slice(0, limit).map((l) => (isFile ? l : cut(l, LONGEST)));
  return {
    checked,
    size: sizesOf(found, found.code),
    code: fromPage('script', { text: shown.join('\n') }),
    ...(lines.length > limit && { left_out: `${lines.length - limit} lines, limit shows more` }),
    inputs: (found.given ?? []).map(({ name, reading, value, from }) => ({
      ...(reading
        ? { api: reading, event: eventFor(reading) }
        : { missing: 'not known what gave it', made_of: from.map((api) => ({ api })) }),
      data: fromPage('value', { name, value: typeof value === 'string' ? cut(value) : value }),
    })),
    // Found on the way to the value by src/taint.js.
    ...(found.lost.length && { not_in_the_code: found.lost.map((api) => ({ api })) }),
    ...decisionsOf(found.decisions),
    only_for_this_recording: limits,
  };
}

/** Some calculations with their steps, the last ones first asked for, and what stands behind the others. */
export function layerSaid(part, { step, limit = LAYER } = {}) {
  const { shown, open, behind, names } = layerOf(part, { step, limit });
  const value = (v) => cut(typeof v === 'object' && v !== null ? JSON.stringify(v) : literal(v), SHORT);
  const nameOf = (a) => {
    if ('c' in a) return value(a.c);
    return a.s.op === 'input' ? (a.s.name ?? `unknown input of step ${a.s.step}`) : `#${names.get(a.s)}`;
  };
  const then = gaveThen(part.lines, [...shown, ...open].map(({ line }) => line), value); // prettier-ignore
  const gave = (line) => {
    if (line.isUnchecked) return { missing: 'what it gave: the trace does not hold it' };
    return then.has(line) ? { gave: then.get(line) } : { missing: 'what it gave then' };
  };
  const read = [...new Set(shown.flatMap(({ line }) => line.args.map((a) => a.s)))].filter((s) => s?.op === 'input');
  return {
    size: sizesOf({ ...part, calculations: part.lines.length, used: new Set(part.lines.map((l) => l.step)).size }),
    behind_this: behind,
    calculations: shown.map(({ line, name }) => ({
      step: name,
      ...(line.isUnchecked && { checked: 'no: it could not be done again, and what it gave is not in the trace' }),
      data: fromPage('script', {
        does: said(line, nameOf),
        ...(!line.effect && line.op !== 'list' && gave(line)),
      }),
    })),
    reads: read.map((s) => ({
      ...(s.name ? { api: s.name } : { missing: 'not known what gave it', made_of: s.from.map((api) => ({ api })) }),
      step: String(s.step),
      data: fromPage('value', { value: typeof s.v === 'string' ? cut(s.v) : s.v }),
    })),
    not_shown: open.map(({ line, name, behind: n, inputs }) => ({
      step: name,
      calculations: n,
      made_of: [...new Set(inputs.map((i) => i.name ?? 'unknown'))].map((api) => ({ api })),
      ...(line.op !== 'list' && { data: fromPage('value', gave(line)) }),
    })),
  };
}

export function extractVerbs({ str, int, open, traces }) {
  return {
    extract: {
      about:
        'The code that made a request, or one field of it, and nothing else: a small script without the VM, the obfuscation and all that has no part in the value. It is run and compared with the recording. Replays the page offline with every step of its script recorded, 10 seconds to a few minutes. Give field, as payload lists them, for the shortest answer. It says which loops and decisions are only as in this recording, and how much was left out. show: "file" gives a file that runs by itself and compares; show: "steps" gives the last calculations with the steps in which they ran, and step asks for those behind one of them.',
      args: ['recording', 'event', 'field'],
      need: ['recording'],
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        event: int('The request, by its event number. Default: the only one that sent something'),
        field: str('One field of the body or address, as payload names it, for example device.hash'),
        message: int('Which message of a WebSocket, counted from 1 among those that were sent'),
        show: str('code (default), file or steps'),
        step: str('With show: "steps", the calculation to go on from, as an answer names it'),
        script: int('Look only at this script. Default: those that sent the request'),
        limit: int(`Maximum lines of code, default ${LINES}, or of calculations, default ${LAYER}`, 1, 100000),
      },
      async run({ recording, event, field, message, show = 'code', step, script, limit }) {
        if (!SHOWN.has(show)) throw new Error(`show is ${[...SHOWN].join(', ')}`);
        if (step !== undefined && show !== 'steps') throw new Error('step needs show: "steps"');
        const opened = open(recording);
        const { item, scripts, choose } = requestOf(opened, { event, script });
        if (choose) return choose;
        const { part, is, sent } = await sentBy(opened, item, message);
        // Its code would run in vain for minutes: a replay opens no connection, so onopen and onmessage never come.
        if (part === 'message') return { request: itemLine(opened, item), missing: NO_SOCKETS };
        const look = (records, which) => {
          const handed = cutOut(records, is, { field, sent, which });
          return handed ? { handed } : findSent(records, is, { sent, which });
        };
        const found = await searchSender(traces, recording, scripts, look, aimAt(opened, item));
        const request = itemLine(opened, item);
        if (!found.handed) {
          return {
            request,
            missing: `No traced script was seen handing out the ${part} of this request as one text or one list of bytes`,
            looked_at: found.missed,
            next: 'It may have been put together elsewhere: taint(recording, script) lists all a script handed out; script names another script here',
          };
        }
        const cutPart = found.handed;
        const fields = cutPart.text === undefined ? [] : placesOfFields(cutPart.text).map((f) => f.name);
        const eventFor = (reading) => eventOf(opened, reading, item, scripts);
        return {
          request,
          script: found.number,
          who: by(item.who),
          went_to: found.handed.to,
          part,
          data: fromPage('body', {
            ...(field !== undefined && { field }),
            value: cut(cutPart.bytes ? Buffer.from(cutPart.value).toString('hex') : String(cutPart.value)),
            ...(cutPart.bytes && { encoding: 'hex' }),
            ...(field === undefined && fields.length > 1 && { fields: fields.slice(0, FIELDS) }),
          }),
          ...(show === 'steps'
            ? layerSaid(cutPart, { step, limit })
            : described(writtenOut(cutPart), { limit, eventFor, isFile: show === 'file' })),
          ...(found.notes.length && { notes: found.notes }),
          next: 'payload lists the fields with their readings. test changes one reading and checks that the field follows',
        };
      },
    },
  };
}
