// The verb that leads from a request to the readings in each of its fields and to the instructions of the VM that
// made
// them. src/payload.js has the method; here is what an agent gives and gets.
import { equalTo, placeAmong } from './equal-requests.js';
import { callersOf } from './callers.js';
import { by } from './overview.js';
import { itemLine } from './follow.js';
import { FieldOrigin } from './field-origin.js';
import { fieldsFrom, findSent, instructionsIn, noField } from './payload.js';
import { uploadOf } from './sent.js';
import { fromPage } from './untrusted.js';
import { listingOf } from './vm-verbs.js';

const MOST_SCRIPTS = 3; // Each may need two replays
const NEAR = 20; // Names of fields that differ from what was sent
const CHOICES = 20;
const LONG = 200;

const cut = (text) => (text.length > LONG ? `${text.slice(0, LONG)}...` : text);
const hasQuery = (url) => URL.parse(url)?.search.length > 1;
const byScript = (item) => item.kind === 'send' && !item.own && !item.world && callersOf(item).length > 0;

// The requests that a script sent something with, those with a body first.
const candidates = (opened) =>
  opened.session.items
    .filter((i) => byScript(i) && (i.sent || hasQuery(i.url)))
    .sort((a, b) => (b.sent ?? 0) - (a.sent ?? 0));

/** Whether a text that a script handed out is what this request sent. */
/** { part, is, sent? }: `is` accepts a text or bytes. `message` says which one of a WebSocket, counted from 1. */
export async function sentBy(opened, item, message) {
  const messages = (opened.session.bodies.get(item.id)?.messages ?? []).filter((m) => m.sent);
  if (messages.length) return { part: 'message', ...sameAs(messageOf(messages, message).bytes) };
  if (message !== undefined) throw new Error('This request has no messages. Leave message out');
  if (!item.sent) {
    return {
      part: 'address',
      is: (text) => /[?&=]/.test(text) && URL.parse(text, item.who?.url ?? item.url)?.href === item.url,
    };
  }
  const bytes = await uploadOf(opened.session, item);
  if (!bytes) throw new Error('What this request sent is not in the recording');
  return { part: 'body', ...sameAs(bytes) };
}
function messageOf(messages, number) {
  const numberOf = (m, at) => m.n ?? at + 1; // A channel does not keep all of them
  const last = numberOf(messages.at(-1), messages.length - 1);
  if (number === undefined && last > 1)
    throw new Error(`${last} messages were sent here. Name one with message, from 1`);
  const found = messages.find((m, at) => numberOf(m, at) === (number ?? numberOf(messages[0], 0)));
  if (found) return found;
  if (number > last || number < 1) throw new Error(`There is no message ${number}; ${last} were sent`);
  throw new Error(`Message ${number} is no longer in memory. The first and the newest are`);
}
function sameAs(sent) {
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(sent);
  return { sent, is: (v) => (typeof v === 'string' ? v === text : Buffer.compare(v, sent) === 0) };
}

// The scripts that asked for the request, the one that called the browser first: [{ script, number }]
function scriptsOf(opened, item) {
  const all = callersOf(item)
    .map((w) => opened.session.scripts[w.script])
    .filter((s) => s && !s.world && s.kind !== 'wasm');
  return [...new Set(all)].map((script) => ({ script, number: opened.scriptOf(script).script }));
}

// A value with its type, so that the text "1" is not the number 1.
const typed = (v) => `${v === null ? 'null' : typeof v === 'bigint' ? 'number' : typeof v} ${v}`;
// The same of an answer. A flag is recorded as 0 or 1, null as nothing, with the kind beside it.
function typedAnswer({ value, kind } = {}) {
  if (kind === 'boolean') return typed(!!value);
  return value && typeof value === 'object' ? `${kind} ${kind}` : typed(value);
}

// The first event that is this reading, from one of these scripts if there is one. `values`: what it gave, when that
// is known, to tell several calls of one function apart.
export function eventOf(opened, reading, item, scripts, values = []) {
  const name = reading.replace(/^global\./, 'Window.');
  const all = opened.session.items.filter((i) => i.kind === 'take' && i.name === name && i.page === item.page);
  const ids = new Set(scripts.map((s) => s.script.id));
  const wanted = new Set(values.filter((v) => typeof v !== 'symbol').map(typed));
  const same = all.filter((i) => wanted.has(typedAnswer(opened.session.raws.get(i.id))));
  const found = [same, all].flatMap((list) => [list.find((i) => ids.has(i.who?.script)), list[0]]).find(Boolean);
  return found && opened.eventOf(found);
}

function instructionsOf(vm, steps, limit, names) {
  const runs = [...instructionsIn(vm.lifted, steps)].sort((a, b) => b[1].size - a[1].size);
  return runs.slice(0, 3).map(([run, times]) => {
    const lines = listingOf(vm, run, null, names)
      .filter((l) => times.has(l.pc))
      .map((l) => l.line);
    return {
      run,
      instructions: lines.length,
      lines: fromPage('script', { lines: lines.slice(0, limit) }),
      ...(lines.length > limit && { left_out: lines.length - limit }),
    };
  });
}

// The same fields with other values: the code is the right one, and the replay gave it something else.
const nearlySaid = ({ to, fields, equal, other, missing }) => ({
  went_to: to,
  fields,
  same_values: equal,
  data: fromPage('script', { other_values: other.slice(0, NEAR), missing_fields: missing.slice(0, NEAR) }),
});

const TWICE =
  'this script was replayed twice: the first replay ended soon after the request was sent again and did not show for sure what this script sent, so the second went on for the whole time'; // prettier-ignore
const unsure = ({ of }) =>
  `the recording has ${of} requests with the same address, method and content, and it cannot be told which of them this explains`;
const NOT_SENT = 'the request was not seen again with the same content in this replay';
/**
 * What searchSender() has to know of the request. `until`: a replay need not wait until the page rests, many a page
 * never does. It is enough when as many like it were sent as in the recording. `placeOf(script)`: which one it is of
 * its equals.
 */
export function aimAt(opened, item) {
  const equal = equalTo(opened, item);
  const until = {
    key: String(opened.eventOf(item)),
    url: item.url,
    method: item.method,
    body: item.sent ? opened.session.bodies.get(item.id)?.upload : undefined, // As it was sent, also when it is packed
    times: equal.indexOf(item) + 1,
  };
  return { until, placeOf: (script) => placeAmong(opened, equal, item, script) };
}

const OTHER_WAY = 'The script handed out something else when it ran once more for the program of its VM';
// What `look` finds in the trace that also has the program. It is the same trace when no VM was found.
async function withProgram(traces, name, thread, run, look, until) {
  const { records } = await traces.records(name, { thread, until });
  if (records === run.records) return {};
  const { handed, ended, isUnsure } = look(records);
  return handed && { handed, ended, isUnsure };
}

/**
 * Runs the scripts again, one after the other, until one is seen handing out what was sent. `look` gets the records and
 * placeOf() of the script, and gives { handed, ... } or { others }, as findSent does. Only the script that is found
 * runs once more for a copy of the program of its VM, and only with `program`; `hasProgram` is false when it then
 * handed out something else. `until` and `placeOf` are from aimAt(): then all scripts have a replay that ends early,
 * and where none of those shows it, one after the other is replayed for the whole time.
 */
export async function searchSender(traces, recording, scripts, look, { program = false, until, placeOf } = {}) {
  const all = scripts.slice(0, MOST_SCRIPTS).map(({ number }) => ({ number, which: placeOf?.(number) }));
  const replay = async ({ number, which }, until) => {
    try {
      return await inTrace(traces, `${recording}:${number}`, (records) => look(records, which), { program, until });
    } catch (e) {
      return { missed: [{ failed: e.message }], isCut: e.isCut };
    }
  };
  const answerOf = ({ number, which, notes = [] }, found) => {
    const more = isUnsure(found) ? [unsure(which)] : [];
    return { ...found, name: `${recording}:${number}`, number, notes: [...found.notes, ...more, ...notes] };
  };
  // A long replay of a script that did not send it is only worth its time when no other script was seen sending it.
  for (const one of until ? all : []) {
    one.found = await replay(one, until);
    if (one.found.handed && isEnough(one.found)) return answerOf(one, one.found);
  }
  for (const one of all) {
    const first = one.found;
    if (first && isEnough(first)) continue;
    const second = await replay(one);
    one.found = second.handed || !first?.handed ? second : first;
    if (first) Object.assign(one, { notes: [TWICE], isMet: first.isMet });
    if (one.found.handed) return answerOf(one, one.found);
  }
  return { missed: all.flatMap(missedBy) };
}
const isUnsure = ({ isUnsure, handed }) => !!(isUnsure || handed?.isUnsure);
// Whether a longer replay could not show more.
const isEnough = (found) => !found.isCut || (found.handed && !isUnsure(found));
const missedBy = ({ number, found, isMet, notes: more = [] }) =>
  found.missed.map(({ notes = [], ...row }) => ({
    script: number,
    ...row,
    ...((isMet ?? found.isMet) === false && { not_sent: NOT_SENT }),
    ...((notes.length || more.length) && { notes: [...notes, ...more] }),
  }));
// One script, in each of its threads: what `look` found, or { missed }, with isCut and isMet of its replay.
async function inTrace(traces, name, look, { program, until }) {
  const missed = [];
  let [threads, how] = [1, {}];
  for (let thread = 1; thread <= threads; thread++) {
    const run = await traces.records(name, { thread, once: true, until });
    ({ threads } = run);
    how = { isCut: run.isCut, isMet: run.isMet };
    const { others = [], near, ...found } = look(run.records);
    const again = program && found.handed && (await withProgram(traces, name, thread, run, look, until));
    const notes = [...run.notes, found.ended ?? found.handed?.ended].filter(Boolean);
    if (found.handed) return { thread, until, ...how, ...found, hasProgram: !!again, ...again, notes };
    missed.push({
      handed_out_instead: others.slice(0, 5).map((o) => ({ went_to: o.to, times: o.times })),
      ...(near && { nearly_sent: nearlySaid(near) }),
      ...(notes.length && { notes }),
    });
  }
  return { missed, ...how };
}
const isInside = (name, field) => name === field || (name.startsWith(field) && /^[. ]/.test(name.slice(field.length)));
function chooseRequest(opened) {
  const all = candidates(opened);
  return {
    note: all.length
      ? 'Several requests hold something a script sent. Name one with event'
      : 'No script sent anything in this recording',
    requests: { total: all.length, items: all.slice(0, CHOICES).map((i) => itemLine(opened, i)) },
  };
}
/** The request that was asked for and the scripts that sent it, or { choose } when it has to be named. */
export function requestOf(opened, { event, script }) {
  const all = event === undefined ? candidates(opened) : [opened.itemOf(event)];
  if (event === undefined && all.length !== 1) return { choose: chooseRequest(opened) };
  const [item] = all;
  if (item.kind !== 'send') throw new Error(`Event ${event} is not a request. Leave event out to get a list`);
  const scripts = script === undefined ? scriptsOf(opened, item) : [{ script: { id: -1 }, number: script }];
  if (!scripts.length)
    throw new Error('No script asked for this request, so nothing calculated it. why tells what did');
  return { item, scripts };
}

export function payloadVerbs({ str, int, open, traces, book }) {
  const vmOf = async (name, thread, until) => {
    try {
      return { vm: await traces(name, { thread, until }) };
    } catch (e) {
      return { why: e.message };
    }
  };

  return {
    payload: {
      about:
        'What a request is made of: each field of its body or address, also inside base64 and forms, who put it there, the readings behind it, and the instructions of the VM that did it. Replays the page offline and records every step, so unlike follow it goes through hashes, ciphers and a VM. Takes 10 seconds to a few minutes. Without event: the only request that sent something, or a list.',
      args: ['recording', 'event', 'field'],
      need: ['recording'],
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        event: int('The request, by its event number'),
        field: str('Only this field and what is in it, as this answer names it: d (base64).screen'),
        script: int('Look only at this script. Default: those that sent the request'),
        limit: int('Maximum instructions for each field, default 40', 1, 2000),
      },
      async run({ recording, event, field, script, limit = 40 }) {
        const opened = open(recording);
        const { item, scripts, choose } = requestOf(opened, { event, script });
        if (choose) return choose;
        const { part, is, sent } = await sentBy(opened, item);
        const look = (records, which) => findSent(records, is, { sent, which });
        const aim = part === 'message' ? {} : aimAt(opened, item);
        const found = await searchSender(traces, recording, scripts, look, { program: true, ...aim });
        const request = itemLine(opened, item);
        if (!found.handed) {
          return {
            request,
            missing: `No traced script was seen handing out the ${part} of this request as one text`,
            looked_at: found.missed,
            next: 'It may be bytes, or put together elsewhere: taint(recording, script) lists all a script handed out; script names another script here',
          };
        }
        const { vm, why } = found.hasProgram ? await vmOf(found.name, found.thread, found.until) : { why: OTHER_WAY };
        const origin = new FieldOrigin(opened.session.scripts.find((s) => opened.scriptOf(s)?.script === found.number));
        const reading = ({ name, calls, by: readers }) => ({
          api: name,
          event: eventOf(
            opened,
            name,
            item,
            scripts,
            calls?.map((c) => c.v),
          ),
          ...(calls?.length > 1 && { times: calls.length }),
          ...(readers.length && { read_by: readers.map(by) }),
        });
        const all = fieldsFrom(found.handed);
        const wanted = all.filter((f) => field === undefined || isInside(f.name, field));
        if (!wanted.length) throw new Error(noField(field, all));
        const fields = wanted.map((one) => {
          const { name, text, steps, opened: isOpened } = one;
          const { put, readings } = origin.of(one);
          const named = (how) => readings.filter((r) => r.how === how).map(reading);
          const chosen = named('choice');
          const maybe = named('maybe');
          const through = vm && steps.length ? instructionsOf(vm, steps, limit, book.handlers(vm).names) : [];
          return {
            data: fromPage('body', { field: name || part, value: cut(text) }),
            ...(isOpened && { opened: true }),
            made_of: named('value'),
            ...(chosen.length && { chosen_by: chosen }),
            ...(maybe.length && { maybe_made_of: maybe }),
            ...(put && {
              put_by: by(put.by),
              ...(put.callers.length && { called_from: put.callers.map(by) }),
            }),
            ...(through.length && { vm: through }),
          };
        });
        return {
          request,
          script: found.number,
          who: by(item.who),
          went_to: found.handed.to,
          part,
          fields,
          ...(all.isCut && {
            cut: `Only the first ${all.length} fields of this request are looked at; there are more`,
          }),
          vm: vm
            ? {
                opcodes: vm.explained.score.opcodes,
                opcodes_explained: vm.explained.score.explained,
                columns: 'address opcode operands effect times',
              }
            : { missing: `No VM was found in this script: ${why}` },
          ...(found.notes.length && { notes: found.notes }),
          note: 'made_of went into the calculation, chosen_by only picked it from a table, maybe_made_of is in the same list or object and may not be in this field. read_by are the functions that read it, put_by the one that wrote the value into the object or text that was sent, with the line of its name where that is the only one, else where the function begins. An opened field holds the ones below it. A field without any is a constant, or was decided by a branch: what_if shows those. Seen in one replay of one recording.',
          next: vm
            ? `vm(recording, script, show: "code") is the whole program${vm.isCut ? ', after one more replay' : ', and at once now'}. extract(recording, event, field) writes the code of one field as a small script. test changes one reading and checks that its field follows`
            : 'source(recording, event) shows the code. test changes one reading and checks that its field follows',
        };
      },
    },
  };
}
