// The verb that writes the code behind a request, or behind one field of it, as a small script. src/extract.js has the
// method; here is what an agent gives and gets.
import { extract } from './extract.js';
import { itemLine } from './follow.js';
import { by } from './overview.js';
import { eventOf, requestOf, searchSender, sentBy } from './payload-verbs.js';
import { findSent } from './payload.js';
import { placesOfFields } from './text-fields.js';
import { fromPage } from './untrusted.js';

const LINES = 200;
const LONG = 200;
const LONGEST = 2000; // Characters of a line
const FIELDS = 60;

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

/** What `extract` found, as an answer: the code, the inputs and what is not general in it. */
export function described(found, { limit = LINES, eventFor = () => undefined } = {}) {
  const lines = found.code?.split('\n') ?? [];
  return {
    checked: found.isRight
      ? 'It ran alone with the inputs below and gave exactly the recorded value'
      : `NOT right: ${found.why}. Do not rely on it`,
    calculations: found.calculations,
    lines: lines.length,
    code: fromPage('script', {
      text: lines
        .slice(0, limit)
        .map((l) => cut(l, LONGEST))
        .join('\n'),
    }),
    ...(lines.length > limit && { left_out: `${lines.length - limit} lines, limit shows more` }),
    inputs: (found.given ?? []).map(({ name, reading, value, from }) => ({
      ...(reading
        ? { api: reading, event: eventFor(reading) }
        : { missing: 'not known what gave it', made_of: from.map((api) => ({ api })) }),
      data: fromPage('value', { name, value: typeof value === 'string' ? cut(value) : value }),
    })),
    // Found on the way to the value by src/taint.js.
    ...(found.lost.length && { not_in_the_code: found.lost.map((api) => ({ api })) }),
    only_for_this_recording: limitsOf(found),
  };
}

export function extractVerbs({ str, int, open, traces }) {
  return {
    extract: {
      about:
        'The code that made a request, or one field of it, and nothing else: a small script without the VM, the obfuscation and all that has no part in the value. It is run and compared with the recording. Replays the page offline with every step of its script recorded, 10 seconds to a few minutes. Give field, as payload lists them, for the shortest answer. It says which loops and decisions are only as in this recording.',
      args: ['recording', 'event', 'field'],
      need: ['recording'],
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        event: int('The request, by its event number. Default: the only one that sent something'),
        field: str('One field of the body or address, as payload names it, for example device.hash'),
        script: int('Look only at this script. Default: those that sent the request'),
        limit: int(`Maximum lines of code, default ${LINES}`, 1, 100000),
      },
      async run({ recording, event, field, script, limit }) {
        const opened = open(recording);
        const { item, scripts, choose } = requestOf(opened, { event, script });
        if (choose) return choose;
        const { part, is } = await sentBy(opened, item);
        const look = (records) => {
          const handed = extract(records, is, { field });
          return handed ? { handed } : findSent(records, is);
        };
        const found = await searchSender(traces, recording, scripts, look);
        const request = itemLine(opened, item);
        if (!found.handed) {
          return {
            request,
            missing: `No traced script was seen handing out the ${part} of this request as one text`,
            looked_at: found.missed,
            next: 'It may be bytes, or put together elsewhere: taint(recording, script) lists all a script handed out; script names another script here',
          };
        }
        const fields = placesOfFields(found.handed.text).map((f) => f.name);
        return {
          request,
          script: found.number,
          who: by(item.who),
          went_to: found.handed.to,
          part,
          data: fromPage('body', {
            ...(field !== undefined && { field }),
            value: cut(String(found.handed.value)),
            ...(field === undefined && fields.length > 1 && { fields: fields.slice(0, FIELDS) }),
          }),
          ...described(found.handed, { limit, eventFor: (reading) => eventOf(opened, reading, item, scripts) }),
          ...(found.notes.length && { notes: found.notes }),
          next: 'payload lists the fields with their readings. test changes one reading and checks that the field follows',
        };
      },
    },
  };
}
