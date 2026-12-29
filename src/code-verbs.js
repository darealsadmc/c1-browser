// The verbs for code that an agent proposes: a decoder, parser or extractor is run on every recorded payload of one
// sort, and only what was right for all of them is kept. No request is ever made. An encoder only gets what the decoder
// gave for a recorded payload, so nothing here makes a payload that was not recorded.
import { REFUSED } from './asker.js';
import { answerOf, failuresOf, plural, refOf } from './code-answer.js';
import { formOf, scriptChanges } from './code-update.js';
import { judged, rulesOf, seenBefore } from './code-check.js';
import { parsedJson } from './exact-json.js';
import { itemLine } from './follow.js';
import { sitesOf } from './hidden-places.js';
import { digestOf } from './name-book.js';
import { isName } from './name-lines.js';
import { lockedRun } from './locked-run.js';
import { requestOf } from './payload-verbs.js';
import { casesOfSession, casesOfStore, PARTS, targetOf } from './payload-cases.js';
import { spelled } from './sent.js';
import { isSaved } from './sessions.js';
import { shrinkText } from './shrink-text.js';
import { fromPage } from './untrusted.js';

const MOST = 200; // Payloads in one check, the newest first
const SHRUNK = new Set(['runs', 'same_each_time']); // Failures of decode() alone
const VARIES = /\d+|"[^"]*"|'[^']*'/g; // What a message says of the text itself
const LONGEST = 200_000; // Characters of code

const HOW =
  'Define function decode(payload), and if you can encode(value) that gives the payload back, and check(value) that gives true or says what is wrong. The payload is a text, or a Uint8Array when it is bytes. Plain JavaScript that answers at once: no import, no eval, no clock, no Math.random; atob, btoa, TextEncoder and TextDecoder are there';

// Every text the page got or gave away in this recording, also those that say the same as JSON.
function textsOf(session) {
  const all = new Set();
  for (const { value, args = [] } of session.raws.values()) {
    for (const given of [value, ...args]) {
      const x = given?.value ?? given;
      if (typeof x !== 'string' && !(x instanceof Uint8Array)) continue;
      const text = spelled(x);
      all.add(text);
      if (/^\s*[[{]/.test(text)) {
        try {
          all.add(JSON.stringify(parsedJson(text)));
        } catch {} // It only looks like JSON.
      }
    }
  }
  return all;
}

export function codeVerbs(store, { str, int, open, held, byModel }) {
  const keptCode = (id) => {
    const [row] = store.all('SELECT * FROM checked_code WHERE id=?', id);
    if (!row) throw new Error(`No kept code ${id}. codes lists what there is`);
    const [target, checks] = [row.target, row.checks].map((text) => JSON.parse(text));
    return { ...row, target, rules: parsedJson(row.rules), checks };
  };
  // Of whose requests a payload is, by its entry in casesOfStore() or casesOfSession()
  const placeOf = ({ recording, request, event }) => {
    if (request !== undefined) return held.placeOfRow('requests', request);
    const { session, itemOf } = open(recording);
    return session.placeOf(itemOf(event));
  };
  const mayTell = ({ place, target }) => held.mayTellMade(place, () => held.mayName(`https://${target.like}`));
  const addressed = ({ like }) => sitesOf(`https://${like}`);

  const savedIds = () => store.all('SELECT id FROM instances ORDER BY id DESC').map((r) => String(r.id));

  // All payloads of this sort, those of the named recording first, then the newest
  async function gather(target, named, recordings) {
    const only = recordings?.map(String);
    const wanted = [...new Set([...(named ? [named] : []), ...(only ?? savedIds())])];
    const lists = [];
    for (const name of wanted) {
      const list =
        isSaved(name) && name !== named
          ? casesOfStore(store, Number(name), target)
          : await casesOfSession(open(name), target);
      lists.push(list);
    }
    const left = held.sessionsLeft(wanted.filter((name) => isSaved(name) && name !== named));
    return { all: lists.flat(), looked: wanted.length, holding: lists.filter((l) => l.length).length, left };
  }

  function targetFrom({ recording, event, part, field, like }) {
    if (recording === undefined) throw new Error('Give recording and event of one request that holds the payload');
    const opened = open(recording);
    if (event === undefined) {
      const { item, choose } = requestOf(opened, {});
      return choose ? { choose } : { target: targetOf(item, { part, field, like }), item, opened };
    }
    const item = opened.itemOf(event);
    if (item.kind !== 'send') throw new Error(`Event ${event} is not a request`);
    return { target: targetOf(item, { part, field, like }), item, opened };
  }

  const about = ({ like, method, part, field }) => ({
    method,
    part,
    data: fromPage('request', { address: like, ...(field !== undefined && { field }) }),
  });

  async function verdict({ code, rules, target, recording, opened, recordings, steps, step }) {
    const { all, looked, holding, left } = await gather(target, recording && String(recording), recordings);
    const there = all.filter((c) => c.input !== undefined);
    if (!there.length) {
      const fields = [...new Set(all.flatMap((c) => c.has ?? []))].slice(0, 60);
      const why = all[0]?.missing ?? 'no recorded request fits';
      return {
        answer: {
          result: 'undecided',
          why: `There is no such payload: ${why}`,
          looked_through: looked,
          ...left,
          ...(fields.length && { fields_there: fromPage('value', { names: fields }) }),
        },
      };
    }
    const byText = new Map(there.toReversed().map((c) => [digestOf(JSON.stringify(c.input)), c]));
    const different = [...byText].reverse().map(([digest, c], id) => ({ ...c, digest, id }));
    const cases = different.slice(0, MOST);
    step(0, 1, `Running the code on ${plural(cases.length, 'payload')}`);
    const jobs = cases.map(({ id, input }) => ({ id, input: JSON.stringify(input) }));
    const { broken, line, has, results } = await lockedRun(code, jobs, { steps });
    if (broken) throw new Error(`The code does not load: ${broken}${line ? ` (line ${line})` : ''}`);
    if (!has.includes('decode')) throw new Error(`The code has no function decode. ${HOW}`);
    const found = cases.map((c) => ({ ...c, answers: results.get(c.id) ?? {} }));
    for (const f of found) f.wrong = judged(f.input, f.answers, rules);
    const good = found.filter((f) => !f.wrong);
    const values = new Map(good.map((f) => [f, parsedJson(f.answers.first.value)]));
    const texts = opened && textsOf(opened.session);
    const near = opened ? good.filter((f) => f.recording === String(recording)) : [];
    const seen = near.map((f) => seenBefore(values.get(f), (text) => texts.has(text)));
    const answer = {
      ...answerOf(found, { has, rules, seen }),
      looked_through: looked,
      recordings: holding,
      ...left,
      ...(there.length > different.length && { copies: there.length - different.length }),
      ...(different.length > MOST && { left_out: `${different.length - MOST} older payloads` }),
      ...(all.length > there.length && { without_payload: all.length - there.length }),
    };
    const [worst] = failuresOf(found);
    if (worst) Object.assign(answer.smallest, await shorterOf(code, worst, steps));
    const ran = found.map((f) => ({ ...refOf(f), digest: f.digest, isRight: !f.wrong }));
    return { answer, ran, found, values: [...values.values()] };
  }

  // The shortest text that ends in the same way. Only decode() sees it, because encode() works on nothing that was not
  // recorded. It comes twice, for code that gives something else the second time.
  async function shorterOf(code, { input, wrong }, steps) {
    if (!SHRUNK.has(wrong.check) || typeof input !== 'string' || input.length < 2) return undefined;
    const wayOf = ({ check, why, said = '', line }) => [check, why, said.replace(VARIES, ''), line].join('\n');
    const still = async (text) => {
      const cases = [0, 1].map((id) => ({ id, input: JSON.stringify(text) }));
      const { results } = await lockedRun(code, cases, { steps, only: ['decode'] });
      const wrongs = cases.map(({ id }) => judged(text, results?.get(id) ?? {}));
      return wrongs.some((w) => w?.check && wayOf(w) === wayOf(wrong));
    };
    if (!(await still(input))) return undefined; // It only happens together with other payloads.
    const { text, tried, isSmallest } = await shrinkText(input, still);
    if (text === input) return undefined;
    const note = isSmallest ? 'Nothing more can be left out' : `Stopped after ${tried} tries`;
    return { shortest: { data: fromPage('value', { text }), size: text.length, of: input.length, note } };
  }

  // Kept code after an update: what is new since the last check, and what is different where it fails.
  function sinceLast({ checks }, found) {
    const known = new Set(checks.flatMap((c) => c.ran.map((r) => r.digest)));
    const added = found.filter((f) => !known.has(f.digest));
    const good = found.filter((f) => !f.wrong);
    const bad = found.filter((f) => f.wrong?.check);
    const news = { since_last_check: { passed: added.filter((f) => !f.wrong).length, total: added.length } };
    if (!good.length || !bad.length) return news;
    return { ...news, forms: { right: form(good), wrong: form(bad) }, ...behind(good, bad) };
  }
  const form = (list) => {
    const { begins, ...f } = formOf(list.map((x) => x.input));
    return { ...f, data: fromPage('value', { begins }) };
  };
  // The two recordings closest to each other: the first that failed, and the last before it that did not.
  function behind(good, bad) {
    const saved = (list) => list.filter((f) => f.request).sort((a, b) => a.recording - b.recording);
    const [broke] = saved(bad);
    const last = broke && (saved(good).findLast((f) => +f.recording < +broke.recording) ?? saved(good).at(-1));
    if (!last) return {};
    const side = (s) => s && { script: s.id, data: fromPage('script', { url: s.url }) };
    const scripts = scriptChanges(store, last, broke);
    return {
      broke_in: refOf(broke),
      was_right_in: refOf(last),
      scripts: scripts.map(({ was, now, change }) => ({ change, was: side(was), now: side(now) })),
      next: `compare(a: "${last.recording}", b: "${broke.recording}") tells which readings changed`,
    };
  }

  const checkOf = (ran, result) => ({ created: new Date().toISOString(), result, ran });

  return {
    check_code: {
      about: `Check a decoder, parser or extractor you wrote, on every recorded payload of the same sort: the same body, answer, address or field of a request, in all saved recordings. ${HOW}. It runs apart, without network and files. Gives how many are right and the smallest that is not. With keep, code that passed is kept for others and for later versions of the site: kept checks it again.`,
      args: ['recording', 'event'],
      props: {
        recording: str('A recording that holds such a payload: live, the number of a saved session, or a file'),
        event: int('The request, by its event number. Without it: the only one that sent something'),
        part: {
          type: 'string',
          enum: PARTS,
          description: 'Where the payload is. Default: body, or address without one',
        },
        field: str('Only this field of it, for example d or data.0.token. Default: all of it'),
        like: str(
          'Addresses that count as the same, with * for what differs: shop.example/api/*. Default: this address',
        ),
        code: str('The code'),
        kept: int('Check this kept code again instead, by its number from codes'),
        recordings: {
          type: 'array',
          items: { type: 'string' },
          description: 'Only these recordings. Default: all saved ones',
        },
        steps: int('Rounds of loops and calls of functions it may take for one payload, default 5000000', 1, 1e9),
        keep: str('Keep it under this name if it passes'),
        by: str('Who you are, the same words each time. Needed with keep'),
      },
      async run({ code, kept, keep, by, recording, recordings, steps, ...where }, step = () => {}) {
        if ((code === undefined) === (kept === undefined)) throw new Error('Give either code or kept');
        if (code?.length > LONGEST) throw new Error(`The code is longer than ${LONGEST} characters`);
        if (keep !== undefined && !isName(keep))
          throw new Error(`"${keep}" is no name: use up to 60 letters, digits, spaces and . _ $ -`);
        if (keep !== undefined && byModel && !by) throw new Error('Missing by: who you are, the same words each time');
        if (kept !== undefined) {
          const row = keptCode(kept);
          if (!mayTell(row)) throw new Error(REFUSED);
          const { target, rules } = row;
          const text = store.get(row.code).toString();
          const opened = recording === undefined ? undefined : open(recording);
          const { answer, ran, found } = await verdict({
            code: text,
            rules,
            target,
            recording,
            opened,
            recordings,
            steps,
            step,
          });
          if (ran)
            store.update('checked_code', row.id, {
              checks: JSON.stringify([...row.checks, checkOf(ran, answer.result)]),
              ...(row.place && { place: held.madeFrom([JSON.parse(row.place), ...found.map(placeOf)]) }),
            });
          return {
            kept: { id: row.id, name: row.name },
            about: about(target),
            ...answer,
            ...(found && sinceLast(row, found)),
          };
        }
        const { target, item, opened, choose } = targetFrom({ recording, ...where });
        if (choose) return choose;
        const found = await verdict({ code, target, recording, opened, recordings, steps, step });
        const { answer, ran, values } = found;
        const told = { request: itemLine(opened, item), about: about(target), ...answer };
        if (keep === undefined) return told;
        if (answer.result !== 'pass') return { ...told, note: 'Not kept, because only code that passed is' };
        const id = store.insert('checked_code', {
          name: keep,
          by: (by ?? 'a person').slice(0, 60),
          created: new Date().toISOString(),
          code: store.put(Buffer.from(code)),
          target: JSON.stringify(target),
          rules: JSON.stringify(rulesOf(values)),
          checks: JSON.stringify([checkOf(ran, answer.result)]),
          place: held.madeFrom([addressed(target), opened.session.placeOf(item), ...found.found.map(placeOf)]),
        });
        return { ...told, saved: id };
      },
    },
    codes: {
      about:
        'Code that was checked on recorded payloads and kept: for which request, by whom, and what it passed. With id: the code itself.',
      args: ['id'],
      props: { id: int('One of them, with its code') },
      run({ id }) {
        const rows = store.all('SELECT id FROM checked_code ORDER BY id DESC').map((r) => keptCode(r.id));
        const waiting = ({ target, checks }) => {
          const known = new Set(checks.flatMap((c) => c.ran.map((r) => r.digest)));
          const now = savedIds().flatMap((name) => casesOfStore(store, Number(name), target));
          const digests = now.filter((c) => c.input !== undefined).map((c) => digestOf(JSON.stringify(c.input)));
          return new Set(digests).difference(known).size;
        };
        const told = (row) => ({
          id: row.id,
          name: row.name,
          by: row.by,
          created: row.created,
          about: about(row.target),
          not_checked_yet: waiting(row),
          checks: row.checks.map((c) => ({
            created: c.created,
            result: c.result,
            passed: c.ran.filter((r) => r.isRight).length,
            total: c.ran.length,
            recordings: [...new Set(c.ran.map((r) => r.recording))].slice(0, 20),
          })),
        });
        const seen = rows.filter(mayTell);
        const left = held.sessionsLeft(savedIds()); // For not_checked_yet
        if (id === undefined) return { total: seen.length, items: seen.map(told), ...left };
        const row = seen.find((r) => r.id === id);
        if (!row) throw new Error(`No kept code ${id}. codes lists what there is`);
        return { ...told(row), ...left, code: fromPage('value', { text: store.get(row.code).toString() }) };
      },
    },
  };
}
