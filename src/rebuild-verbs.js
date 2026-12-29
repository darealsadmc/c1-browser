// The verb that checks an explanation of a request: src/rebuild.js calculates it again from the readings, here is what
// an agent gives and gets.
import { itemLine } from './follow.js';
import { by } from './overview.js';
import { eventOf, requestOf, searchSender, sentBy, untilSent } from './payload-verbs.js';
import { findSent, noField } from './payload.js';
import { rebuild } from './rebuild.js';
import { fromPage } from './untrusted.js';

const FIELDS = 60;
const LONG = 100;
const COPIED = 20;
const FIELD_COPIED = 3;
const NO_SOCKETS =
  'What was sent through a WebSocket cannot be traced yet: an offline replay does not open one, so the code that sends never runs';

const VERDICTS = {
  explained:
    'Every byte came out of the calculations, from readings and constants alone, and is the one that was sent.',
  copied:
    'Every byte is the one that was sent, but some rest on values that no calculation gave. Those were taken from the trace, so for them this proves nothing.',
  lost: 'Every byte is the one that was sent, but readings went into it that these calculations do not use. lost_readings names them.',
  other: 'What was calculated here is not what was sent. differences has the places.',
  failed: 'The calculations could not be run alone.',
};
const cut = (text) => (text.length > LONG ? `${text.slice(0, LONG)}... (${text.length} characters)` : text);
const verdictOf = ({ why, isSame, isExplained, copied }) =>
  why !== undefined ? 'failed' : !isSame ? 'other' : isExplained ? 'explained' : copied.length ? 'copied' : 'lost';

// A value that only the trace has: the step in which it is first seen, and the readings that are in it all the same.
const copiedLine = ({ v, from, step }) => ({
  step,
  made_of: from.map((api) => ({ api })),
  data: fromPage('value', { value: typeof v === 'string' ? cut(v) : typeof v === 'object' ? undefined : String(v) }),
});
const fieldLine = ({ name, bytes, state, copied, why }) => ({
  data: fromPage('body', { field: name }),
  bytes,
  state,
  ...(copied && { taken_over: copied.slice(0, FIELD_COPIED).map(copiedLine) }),
  ...(why && { why }),
});

/** What rebuild() found, in the fields of an answer. */
export function rebuiltSaid(found, { field, limit = FIELDS } = {}) {
  const chosen = found.fields.filter((f) => field === undefined || f.name === field);
  if (field !== undefined && !chosen.length) throw new Error(noField(field, found.fields));
  const verdict = verdictOf(found);
  return {
    verdict,
    about: VERDICTS[verdict],
    bytes: { sent: found.size, same: found.same, ...found.states },
    ...(found.why !== undefined && { failed: String(found.why) }),
    ...(found.stretches.length && {
      differences: { total: found.stretches.length + found.moreStretches, items: found.stretches },
    }),
    ...(found.lost.length && { lost_readings: found.lost.map((api) => ({ api })) }),
    ...(found.copied.length && {
      taken_over: { total: found.copied.length, items: found.copied.slice(0, COPIED).map(copiedLine) },
    }),
    ...(chosen.length && {
      fields: {
        total: chosen.length,
        items: chosen.slice(0, limit).map(fieldLine),
        ...(chosen.length > limit && { left_out: chosen.length - limit }),
      },
    }),
    ...(found.decisions && { decided_by_inputs: found.decisions }),
  };
}

export function rebuildVerbs({ str, int, open, traces }) {
  return {
    rebuild: {
      about:
        'Checks that a request is explained: the calculations behind it run alone with the recorded readings, and every byte is compared with the one that was sent. Says for each field whether it was calculated from readings, is constant, rests on a value that was only taken over from the trace, or is unclear. It is a check of one recording: it uses only the readings of that recording and takes no others, sends nothing, and gives the comparison, not a body. Replays the page offline with every step of its script recorded, 10 seconds to a few minutes.',
      args: ['recording', 'event', 'field'],
      need: ['recording'],
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        event: int('The request, by its event number. Default: the only one that sent something'),
        field: str('List only this field, as payload names it. The whole request is checked all the same'),
        script: int('Look only at this script. Default: those that sent the request'),
        limit: int(`Maximum fields, default ${FIELDS}`, 1, 5000),
      },
      async run({ recording, event, field, script, limit }) {
        const opened = open(recording);
        const { item, scripts, choose } = requestOf(opened, { event, script });
        if (choose) return choose;
        const { part, is, sent } = await sentBy(opened, item);
        const request = itemLine(opened, item);
        if (part === 'message') return { request, missing: NO_SOCKETS };
        const look = (records) => {
          const handed = rebuild(records, is, { sent });
          return handed ? { handed } : findSent(records, is, { sent });
        };
        const found = await searchSender(traces, recording, scripts, look, {
          until: untilSent(opened, item, { part, sent }),
        });
        if (!found.handed) {
          return {
            request,
            missing: `No traced script was seen handing out the ${part} of this request as one text or one list of bytes`,
            looked_at: found.missed,
            next: 'It may have been put together elsewhere: taint(recording, script) lists all a script handed out; script names another script here',
          };
        }
        const { copied, fields } = found.handed;
        const withEvents = (list) => list.map((i) => ({ ...i, from: i.from ?? [] }));
        const readings = [...new Set(copied.flatMap((i) => i.from ?? []))];
        const events = readings.map((api) => ({ api, event: eventOf(opened, api, item, scripts) }));
        const known = {
          ...found.handed,
          copied: withEvents(copied),
          fields: fields.map((f) => (f.copied ? { ...f, copied: withEvents(f.copied) } : f)),
        };
        return {
          request,
          script: found.number,
          who: by(item.who),
          went_to: found.handed.to,
          part,
          ...rebuiltSaid(known, { field, limit }),
          ...(events.length && { behind_taken_over: events }),
          ...(found.notes.length && { notes: found.notes }),
          note: 'bytes: calculated from readings, constant in the script, copied from the trace, or unclear, which means that a value from the trace is in the request and it is not known whether it is in this field. decided_by_inputs counts branches that a reading decided: with other readings another way could be taken. One replay of one recording.',
          next: 'extract(recording, event, field) is the code of one field; its show: "steps" leads to where a value was taken over. test changes one reading and checks that the field follows',
        };
      },
    },
  };
}
