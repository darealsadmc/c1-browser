// The notebook. What a model writes is a suggestion until a test in a replay supports it or a person confirms it; the
// note says which. Both belong to the words and the evidence they were given for: when one of these changes, the entry
// begins again and says who changed it, when, and what it was before. What a person decided stands above any test.
import { EVIDENCE, evidenceOfSession, sessionWith } from './evidence.js';
import { REFUSED } from './asker.js';
import { experiment, EXPECT, MOST, whatIf } from './experiment.js';
import { leftOut } from './held-back.js';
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
/** The state of the entry `n` with these tests: [{ result: 'pass' or 'fail' }]. */
export function stateAfter(n, tests) {
  // Stores of earlier versions did not write down that it was a person.
  const isDecided = n.decided || n.state === 'confirmed' || (n.state === 'refuted' && !n.tests);
  // One test that fails weighs more than any number that passed, and the word of a person more than any test.
  if (isDecided) return n.state;
  return tests.some((t) => t.result === 'fail') ? 'refuted' : 'supported';
}
const REFS =
  'Evidence: instance:3, request:12, script:4, frame:7, event:90, or live:90 for an event of the open browser, which is written into the note';

export function noteVerbs(store, { str, int, flag, open, held, byModel, alone, row, sessionOf }) {
  const refs = { type: 'array', items: { type: 'string' }, description: REFS };
  const targetOf = (s) => {
    const t = (/^https?:/.test(s) ? new URL(s).host : s).trim().toLowerCase();
    if (!t) throw new Error('A notebook target cannot be empty');
    return t;
  };
  // The numbers of the open browser are gone when it closes, so what they meant is kept in words.
  const seenLive = (event) => {
    const opened = open('live');
    const {
      events: [e],
    } = render(unsaved.events(opened, { after: event - 1, limit: 1 }), false);
    if (e?.event !== event) throw new Error(`The open browser has no event ${event} that can be noted`);
    const place = opened.session.placeOf(opened.itemOf(event));
    return JSON.stringify({ at: new Date().toISOString(), ...e, place });
  };
  // Whose the thing is that a reference names. What somebody wrote without one is not searched for sites.
  const placeOf = (ref, seen) => {
    const [kind, id] = ref.split(':');
    if (kind === 'live') return seen?.[ref] && JSON.parse(seen[ref]).place;
    return kind === 'instance' ? held.placesOf(id) : held.placeOfRow(TABLES[kind], id);
  };
  const placesOf = (list, seen) => list.map((ref) => placeOf(ref, seen));
  // For a note that was saved without its places: what it names now, named before it was revised, and was tested on.
  const placesNow = (n) => {
    const seen = n.data && JSON.parse(store.get(n.data)).seen;
    const written = [n, ...JSON.parse(n.history ?? '[]')].flatMap((v) =>
      Array.isArray(v.refs) ? v.refs : JSON.parse(v.refs),
    );
    const refs = [...written, ...JSON.parse(n.tests ?? '[]').map((test) => `instance:${test.instance}`)];
    return placesOf(refs, seen);
  };
  const madeFrom = (n, more) => held.madeFrom([...(n.place ? [JSON.parse(n.place)] : placesNow(n)), ...more]);
  const isShown = (n) =>
    held.mayName(`https://${n.target}`) &&
    held.mayTellMade(n.place, () => placesNow(n).every((place) => held.mayTell(place)));
  const saved = (id) => {
    const [n] = store.all('SELECT * FROM notes WHERE id=?', id);
    if (!n) throw new Error(`No note ${id}`);
    return n;
  };
  const entry = (id) => {
    const n = saved(id);
    if (!isShown(n)) throw new Error(REFUSED);
    return n;
  };
  const checkRefs = (list) => {
    const seen = {};
    for (const r of list) {
      const [, kind, id] = /^(\w+):(\d+)$/.exec(r) ?? [];
      if (kind === 'live') seen[r] = seenLive(Number(id));
      else if (!Object.hasOwn(TABLES, kind ?? '')) throw new Error(`Bad reference "${r}"`);
      else if (kind === 'instance') sessionOf(Number(id));
      else row(TABLES[kind], Number(id));
    }
    return seen;
  };
  const evidence = (list) => [
    ...new Set(
      list
        .map((r) => {
          const [kind, id] = r.split(':');
          if (kind === 'live') return EVIDENCE.live;
          return evidenceOfSession(store, kind === 'instance' ? Number(id) : sessionWith(store, TABLES[kind], id));
        })
        .filter(Boolean),
    ),
  ];
  const shown = ({ data, tests, state, decided, history, place: _place, ...n }) => {
    const before = JSON.parse(history ?? '[]');
    const { seen, ...rest } = data ? JSON.parse(store.get(data)) : {};
    const list = JSON.parse(n.refs);
    const from = evidence(list);
    return {
      ...n,
      refs: list,
      ...(state && { state, means: STATES[state] }),
      ...(before.length && !decided && !tests && { note: changedNote(before) }),
      ...(before.length && { revised: before.map(revisionOf) }),
      ...(from.length && { evidence: from }),
      ...(seen && {
        seen: Object.entries(seen).map(([ref, what]) => ({
          refs: [ref],
          data: fromPage('value', { data: withoutPlace(what) }),
        })),
      }),
      ...(Object.keys(rest).length && { data: rest }),
      ...(tests && { tests: JSON.parse(tests) }),
    };
  };
  const withoutPlace = (what) => {
    const { place: _, ...said } = JSON.parse(what);
    return JSON.stringify(said);
  };
  const revisionOf = ({ created, state, text, refs: old, by }) => ({
    created,
    ...(state && { state }),
    data: fromPage('note', { text, refs: old.length ? old : undefined, by }),
  });
  // The change that took a decision or a test away is the one to know about, also when others came after it.
  // `person` was written by us, `by` is what an agent calls itself.
  const changedNote = (all) => {
    const lost = all.findLast((x) => !['suggestion', 'stated', null].includes(x.state));
    const { created, state, what, person } = lost ?? all.at(-1);
    const change = `${person ? 'A person' : 'An agent'} changed its ${what} at ${created}.`;
    return lost ? `${change} Before, it was ${state}: ${STATES[state]}. That does not hold for what it says now.` : change; // prettier-ignore
  };
  const read = (id) => shown(entry(id));
  const first = byModel ? 'suggestion' : 'stated';
  const now = () => new Date().toISOString();
  const keep = (data) => (data && Object.keys(data).length ? store.put(Buffer.from(JSON.stringify(data))) : null);

  function remember(id, asked, result) {
    if (result.result === 'undecided') return;
    const n = entry(id);
    const tests = [
      ...JSON.parse(n.tests ?? '[]'),
      { created: now(), ...asked, result: result.result, why: result.why },
    ];
    const state = stateAfter(n, tests);
    const place = madeFrom(n, [held.placesOf(asked.instance)]); // A test says what the page of its session sent
    store.update('notes', id, { tests: JSON.stringify(tests), state, updated: now(), place });
  }

  const changeOne = {
    id: int('Instance id of a capture made with C1'),
    api: str('What to change, as events name it, such as Navigator.userAgent'),
    value: str('What the page is told instead'),
    call: int('Only this call, by its number from calls; default every call'),
    page: int('Only in this page or worker, by its number from calls'),
    replays: int(`Most replays. Fewer leave more not_known`, 2, MOST),
  };
  const verbs = {
    what_if: {
      about:
        'Change one answer of the browser in an offline replay and list everything that comes out differently: fields the page sends, APIs asked more or less often, and where the code first took another way. not_known: the same, maybe only because a result came from the recording. To find out what an answer decides; test checks a claim.',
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
          if (note !== undefined) entry(note);
          const result = await experiment(store, sessionOf(id).id, o, { step });
          if (note !== undefined) remember(note, { instance: id, ...o }, result);
          return { ...result, ...(note !== undefined && { state: saved(note).state }) };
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
            place: held.madeFrom(placesOf(list, seen)),
          }),
        );
      },
    },
    revise: {
      about:
        'Change the text or evidence of a notebook entry. Nobody has tested or confirmed the new ones, so its state begins again, and the entry keeps what it was.',
      args: ['id', 'text', 'refs'],
      need: ['id'],
      props: {
        id: int('Note id'),
        text: { ...str('New text'), minLength: 1 },
        refs,
        by: str('Who you are, the same words each time'),
      },
      run({ id, text, refs: list, by }) {
        const n = entry(id);
        const { seen: old = {}, ...data } = n.data ? JSON.parse(store.get(n.data)) : {};
        const had = JSON.parse(n.refs);
        const seen = list ? checkRefs(list) : old;
        const isOther = {
          text: text !== undefined && text !== n.text,
          // A number of the open browser can mean another event by now, so what was seen counts as well.
          evidence: !!list && JSON.stringify([list, seen]) !== JSON.stringify([had, old]),
        };
        const what = ['text', 'evidence'].filter((part) => isOther[part]).join(' and ');
        if (!what) return read(id);
        const person = !byModel;
        const said = { created: now(), by: (by ?? (person ? 'a person' : 'an agent')).slice(0, 60), person, what };
        const history = [...JSON.parse(n.history ?? '[]'), { ...said, state: n.state, text: n.text, refs: had }];
        store.update('notes', id, {
          text: text ?? n.text,
          refs: JSON.stringify(list ?? had),
          data: keep({ ...data, ...(Object.keys(seen).length && { seen }) }),
          updated: said.created,
          history: JSON.stringify(history),
          place: madeFrom(n, placesOf(list ?? had, seen)),
          ...{ state: first, tests: null, decided: null },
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
      run({ target, state }) {
        const all =
          target === undefined
            ? store.all('SELECT * FROM notes ORDER BY target, id')
            : store.all('SELECT * FROM notes WHERE target=? ORDER BY id', targetOf(target));
        const told = all.filter(isShown);
        const left = all.length > told.length ? [leftOut(all.length - told.length)] : [];
        if (target !== undefined) return [...told.filter((n) => !state || n.state === state).map(shown), ...left];
        const books = Map.groupBy(told, (n) => n.target);
        const last = (notes) =>
          notes
            .map((n) => n.updated)
            .toSorted()
            .at(-1);
        return [
          ...[...books].map(([name, notes]) => ({ target: name, notes: notes.length, updated: last(notes) })),
          ...left,
        ];
      },
    },
    // Only a person can say that a person agrees.
    ...(!byModel && {
      confirm: {
        about: 'Confirm an entry of a notebook, or with not refute it.',
        args: ['id'],
        need: ['id'],
        props: { id: int('Note id'), not: flag('It is wrong') },
        run({ id, not }) {
          entry(id);
          const at = now();
          store.update('notes', id, { state: not ? 'refuted' : 'confirmed', decided: at, updated: at });
          return read(id);
        },
      },
    }),
  };
  return { verbs, checkRefs, placesOf };
}
