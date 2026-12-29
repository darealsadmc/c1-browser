// Marks for agents: put one on a request, a call or a script, and list them all. Part of the harness in verbs.js.
import { scriptAt } from './execution-verbs.js';
import { leftOut } from './held-back.js';
import { LONGEST_NOTE, MARK_COLORS, markedAs } from './name-lines.js';
import { fromPage } from './untrusted.js';

const SHOWN = 100;
const aboutOf = (item) => (item.kind === 'send' ? `${item.method} ${item.url}` : (item.name ?? '')).slice(0, 200);

export function markVerbs({ str, int, open, held, book, byModel }) {
  const { marks } = book;
  const toldOf = ({ on, color, text, about, by, person, created }, where = {}) => ({
    ...where,
    ...(on.script && !where.script && { hash: on.script }),
    ...(color && { color }),
    created,
    data: fromPage('note', {
      text: text || undefined,
      about: about ?? undefined,
      by: person ? `${by} (a person)` : by,
    }),
  });
  return {
    mark: {
      about:
        'Mark a request, call or script with a colour and a short text, for the person in C1 and for other agents. It then stands beside it in every answer. Replaces your earlier mark there, never one of the person. Without colour and text it is taken away.',
      args: ['recording', 'event', 'text'],
      need: ['recording'],
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        event: int('The event: a request, call, cookie or message'),
        script: int('Or the script'),
        color: { type: 'string', enum: MARK_COLORS, description: 'Colour of the row' },
        text: str(`Up to ${LONGEST_NOTE} letters`),
        by: str('Who you are, the same words each time, so that others can tell you apart'),
      },
      run({ recording, event, script, color = '', text = '', by }) {
        if (byModel && !by) throw new Error('Missing by: who you are, the same words each time');
        if ((event === undefined) === (script === undefined)) throw new Error('Give either event or script');
        if (text.length > LONGEST_NOTE) throw new Error(`A text on a mark takes up to ${LONGEST_NOTE} letters`);
        const opened = open(recording);
        const item = event === undefined ? undefined : opened.itemOf(event);
        const code = item ? undefined : scriptAt(opened, script);
        const digest = code && book.digest(code);
        if (code && !digest) throw new Error('This script has no recorded text');
        const on = item ? markedAs(item) : { script: digest };
        const about = item ? aboutOf(item) : code.url;
        const place = opened.session.placeOf(item ?? code);
        book.mark({ on, color, text, about, by: (by ?? 'a person').slice(0, 60), person: !byModel, place });
        return { ...(item ? { event } : { script }), ...(color || text ? { is: 'added' } : { is: 'gone' }) };
      },
    },
    marks: {
      about:
        'What people and agents marked: requests, calls and scripts with a colour or a text. With recording only what is in it, by the numbers of its events.',
      args: ['recording'],
      props: {
        recording: str('Only what is in this recording'),
        after: int('Leave out this many', 0),
        limit: int(`Maximum marks, default ${SHOWN}`, 1, 1000),
      },
      run({ recording, after = 0, limit = SHOWN }) {
        book.refresh();
        let rows;
        let left = {};
        if (recording === undefined) {
          const all = marks.known();
          const isTold = ({ on, ...m }) =>
            on.script ? held.mayTellScript(on.script) : held.mayTell(() => marks.placeOf({ on, ...m }));
          const isSaved = ({ on, ...m }) => (on.script ? held.isSaved(on.script) : !!marks.placeOf({ on, ...m }));
          const told = all.filter(isTold);
          const out = all.filter((m) => !told.includes(m));
          const nowhere = out.filter((m) => !isSaved(m)).length;
          left = leftOut(out.length - nowhere, nowhere);
          rows = told.map((m) => toldOf(m));
        } else {
          const opened = open(recording);
          const { items, scripts } = marks.in(opened, (s) => book.digest(s));
          rows = [
            ...[...items].flatMap(([item, all]) => all.map((m) => toldOf(m, { event: opened.eventOf(item) }))),
            ...[...scripts].flatMap(([s, all]) => all.map((m) => toldOf(m, { script: opened.scriptOf(s).script }))),
          ];
        }
        return {
          total: rows.length,
          items: rows.slice(after, after + limit),
          ...(rows.length > after + limit && { more: `after: ${after + limit}` }),
          ...left,
        };
      },
    },
  };
}
