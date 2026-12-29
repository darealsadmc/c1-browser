// The notebook. What a model writes is a suggestion until a test in a replay supports it or a person confirms it; the note says which.
import { evidenceOf } from './evidence.js';
import { experiment, EXPECT, MOST, whatIf } from './experiment.js';
import * as unsaved from './opened-answers.js';
import { fromPage, render } from './untrusted.js';

const KINDS = ['finding', 'question', 'todo', 'diff'];
const TABLES = { instance: 'instances', request: 'requests', script: 'scripts', frame: 'frames', event: 'events' };
export const STATES = {
  suggestion: 'a model says so; nothing has tested it',
  stated: 'a person wrote it',
  supported: 'a test in a replay came out as it says',
  refuted: 'a test in a replay came out differently',
  confirmed: 'a person looked at it and agrees',
};
const REFS =
  'Evidence: instance:3, request:12, script:4, frame:7, event:90, or live:90 for an event of the open browser, which is written into the note';

export function noteVerbs(store, { str, int, flag, open, byModel, alone, row, sessionOf }) {
  const refs = { type: 'array', items: { type: 'string' }, description: REFS };
  const targetOf = (s) => {
    const t = (/^https?:/.test(s) ? new URL(s).host : s).trim().toLowerCase();
    if (!t) throw new Error('A notebook target cannot be empty');
    return t;
  };
  // The numbers of the open browser are gone when it closes, so what they meant is kept in words.
  const seenLive = (event) => {
    const {
      events: [e],
    } = render(unsaved.events(open('live'), { after: event - 1, limit: 1 }), false);
    if (e?.event !== event) throw new Error(`The open browser has no event ${event} that can be noted`);
    return JSON.stringify({ at: new Date().toISOString(), ...e });
  };
  const checkRefs = (list) => {
    const seen = {};
    for (const r of list) {
      const [, kind, id] = /^(\w+):(\d+)$/.exec(r) ?? [];
      if (kind === 'live') seen[r] = seenLive(Number(id));
      else if (!Object.hasOwn(TABLES, kind ?? '')) throw new Error(`Bad reference "${r}"`);
      else row(TABLES[kind], Number(id));
    }
    return seen;
  };
  const evidence = (list) => [
    ...new Set(
      list
        .map((r) => {
          const [kind, id] = r.split(':');
          if (kind === 'live') return evidenceOf(store, { recording: 'live' });
          return evidenceOf(store, {
            id:
              kind === 'instance'
                ? Number(id)
                : store.all(`SELECT instance FROM ${TABLES[kind]} WHERE id=?`, Number(id))[0]?.instance,
          });
        })
        .filter(Boolean),
    ),
  ];
  const shown = ({ data, tests, state, ...n }) => {
    const { seen, ...rest } = data ? JSON.parse(store.get(data)) : {};
    const list = JSON.parse(n.refs);
    const from = evidence(list);
    return {
      ...n,
      refs: list,
      ...(state && { state, means: STATES[state] }),
      ...(from.length && { evidence: from }),
      ...(seen && {
        seen: Object.entries(seen).map(([ref, what]) => ({ refs: [ref], data: fromPage('value', { data: what }) })),
      }),
      ...(Object.keys(rest).length && { data: rest }),
      ...(tests && { tests: JSON.parse(tests) }),
    };
  };
  const read = (id) => shown(row('notes', id));
  const first = byModel ? 'suggestion' : 'stated';
  const now = () => new Date().toISOString();
  const keep = (data) => (data && Object.keys(data).length ? store.put(Buffer.from(JSON.stringify(data))) : null);

  function remember(id, asked, result) {
    if (result.result === 'undecided') return;
    const n = row('notes', id);
    const tests = [
      ...JSON.parse(n.tests ?? '[]'),
      { created: now(), ...asked, result: result.result, why: result.why },
    ];
    // One test that fails weighs more than any number that passed.
    const state = tests.some((t) => t.result === 'fail') ? 'refuted' : 'supported';
    store.update('notes', id, { tests: JSON.stringify(tests), state, updated: now() });
  }

  const changeOne = {
    id: int('Instance id of a capture made with C1'),
    api: str('What to change, as events name it, such as Navigator.userAgent'),
    value: str('What the page is told instead'),
    call: int('Only this call of it, by its number from calls; default is every call'),
    page: int('Only in this page or worker, by its number from calls'),
    replays: int(
      `At most this many replays, default ${MOST}. It takes 2, and 2 more at a time while results such as of encrypt, a cookie or a drawing have to be worked out anew. With fewer, fields that stayed the same can be left not known`,
      2,
      MOST,
    ),
  };
  const verbs = {
    what_if: {
      about:
        'Change one answer of the browser in an offline replay and list everything that comes out differently: fields the page sends, APIs it asks more or less often, and the place in the code where it first took another way. not_known has fields that are the same but hold a result that a replay cannot work out anew, such as of encrypting with a new key. For finding out what an answer decides; use test to check a claim.',
      args: ['id', 'api', 'value', 'call'],
      need: ['id', 'api', 'value'],
      props: changeOne,
      run: ({ id, ...o }, step) => alone(() => whatIf(store, sessionOf(id).id, o, { step })),
    },
    test: {
      about:
        'Test a claim: replay a recorded page offline with one answer of the browser changed, next to a replay with nothing changed. Say first what you expect. Example: api Navigator.hardwareConcurrency, value 3, expect changes, where payload. The answer is pass, fail or undecided. With note, the result is kept with that entry of the notebook.',
      args: ['id', 'api', 'value', 'expect', 'where'],
      need: ['id', 'api', 'value', 'expect'],
      props: {
        ...changeOne,
        expect: {
          type: 'string',
          enum: EXPECT,
          description:
            'changes or same: whether a field the page sends becomes different. contains or lacks: whether a text is in it',
        },
        where: str('Only requests or fields with this in their address or name'),
        text: str('For contains and lacks'),
        note: int('Entry of the notebook this tests'),
      },
      run: ({ id, note, ...o }, step) =>
        alone(async () => {
          if (note !== undefined) row('notes', note);
          const result = await experiment(store, sessionOf(id).id, o, { step });
          if (note !== undefined) remember(note, { instance: id, ...o }, result);
          return { ...result, ...(note !== undefined && { state: row('notes', note).state }) };
        }),
    },
    note: {
      about:
        'Add an entry to a target notebook, linked to the evidence behind it.' +
        (byModel ? ' It is kept as a suggestion until test supports it or a person confirms it.' : ''),
      args: ['target', 'text', 'refs'],
      need: ['target', 'text'],
      props: {
        target: str('Site host or any project name'),
        text: { ...str('The finding'), minLength: 1 },
        refs,
        kind: { type: 'string', enum: KINDS, description: 'Default finding' },
      },
      run({ target, text, refs: list = [], kind = 'finding', data }) {
        const seen = checkRefs(list);
        const all = { ...data, ...(Object.keys(seen).length && { seen }) };
        return read(
          store.insert('notes', {
            target: targetOf(target),
            kind,
            text,
            refs: JSON.stringify(list),
            data: keep(all),
            created: now(),
            updated: now(),
            state: first,
          }),
        );
      },
    },
    revise: {
      about:
        'Change the text or evidence of a notebook entry. New words have not been tested, so its state begins again.',
      args: ['id', 'text', 'refs'],
      need: ['id'],
      props: { id: int('Note id'), text: { ...str('New text'), minLength: 1 }, refs },
      run({ id, text, refs: list }) {
        const n = row('notes', id);
        const data = n.data ? JSON.parse(store.get(n.data)) : {};
        if (list) data.seen = { ...data.seen, ...checkRefs(list) };
        const other = text !== undefined && text !== n.text;
        store.update('notes', id, {
          text: text ?? n.text,
          refs: list ? JSON.stringify(list) : n.refs,
          data: keep(data.seen && !Object.keys(data.seen).length ? { ...data, seen: undefined } : data),
          updated: now(),
          ...(other && { state: first, tests: null }),
        });
        return read(id);
      },
    },
    notebook: {
      about:
        'Read a target notebook, or list all notebooks when no target is given. The state of an entry says whether it is a suggestion, tested or confirmed.',
      args: ['target'],
      props: {
        target: str('Site host or project name'),
        state: { type: 'string', enum: Object.keys(STATES), description: 'Only entries in this state' },
      },
      run: ({ target, state }) =>
        target === undefined
          ? store.all('SELECT target, count(*) notes, max(updated) updated FROM notes GROUP BY target ORDER BY target')
          : store
              .all('SELECT * FROM notes WHERE target=? ORDER BY id', targetOf(target))
              .filter((n) => !state || n.state === state)
              .map(shown),
    },
    // Only a person can say that a person agrees.
    ...(!byModel && {
      confirm: {
        about: 'Confirm an entry of a notebook, or with not refute it.',
        args: ['id'],
        need: ['id'],
        props: { id: int('Note id'), not: flag('It is wrong') },
        run({ id, not }) {
          row('notes', id);
          store.update('notes', id, { state: not ? 'refuted' : 'confirmed', updated: now() });
          return read(id);
        },
      },
    }),
  };
  return { verbs, checkRefs };
}
