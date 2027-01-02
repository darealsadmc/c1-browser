import { fitted } from './arguments.js';
import { blame } from './blame.js';
import { buildNote, buildOf, sayBuild } from './build.js';
import { allowedBefore, Caution } from './caution.js';
import { capture as run } from './capture.js';
import { diff as compare, notCompared, pick } from './diff.js';
import { evidenceOf } from './evidence.js';
import { live } from './live.js';
import { channel } from './channel.js';
import { forAgents } from './hidden-places.js';
import { answerFor, hiddenIn, isAsBefore, readRights, redacts, seesContents } from './rights.js';
import { codeVerbs } from './code-verbs.js';
import { controlVerbs } from './control-verbs.js';
import { NameBook } from './name-book.js';
import { markVerbs } from './mark-verbs.js';
import { nameVerbs } from './name-verbs.js';
import { leftOrder } from './replay.js';
import { apisOf } from './unkept.js';
import { noteVerbs } from './note-verbs.js';
import { traceVerbs } from './trace-verbs.js';
import { workVerbs } from './work-verbs.js';
import { searchVerbs } from './search-verbs.js';
import { targetVerbs } from './target-verbs.js';
import { toolVerbs } from './tool-verbs.js';
import { errorOf } from './names.js';
import { opener } from './opened.js';
import * as unsaved from './opened-answers.js';
import { events, overview, pageOf, scripts, sensors, source, value, why } from './overview.js';
import { libraryVerbs } from './library-verbs.js';
import { recordingVerbs } from './recording-verbs.js';
import { profileOf } from './running.js';
import { SECRET_HEADER } from './secret-headers.js';
import { markOf, Secrets } from './secrets.js';
import { settled } from './settled.js';
import { shorter } from './shorter.js';
import { stepVerbs } from './step-verbs.js';
import { startVerbs } from './start-verbs.js';
import { versionVerbs } from './version-verbs.js';
import { deobfuscateVerbs } from './deobfuscate-verbs.js';
import { vmOpener } from './vm-recording.js';
import { vmVerbs } from './vm-verbs.js';
import { ALLOWED, askable, Withheld } from './without-contents.js';
import { wasmVerbs } from './wasm-verbs.js';
import { ghidraVerbs } from './ghidra-verbs.js';
import { extractVerbs } from './extract-verbs.js';
import { proofVerbs } from './proof-verbs.js';
import { readingVerbs } from './reading-verbs.js';
import { KeptAnswer } from './kept-answer.js';
import { isLate } from './mcp-calls.js';
import { payloadVerbs } from './payload-verbs.js';
import { rebuildVerbs } from './rebuild-verbs.js';
import { REFUSED } from './asker.js';
import { HeldBack } from './held-back.js';
import { identityVerbs } from './identity-verbs.js';
import { Sessions } from './sessions.js';
import { fromPage, render } from './untrusted.js';

const J = JSON.stringify;
const str = (description) => ({ type: 'string', description });
const int = (description, minimum = 1, maximum = Number.MAX_SAFE_INTEGER) => ({
  type: 'integer',
  description,
  minimum,
  maximum,
});
const flag = (description) => ({ type: 'boolean', description });

// The harness itself. The REPL, the MCP server and later the browser's own panels all call these and add no behaviour.
// `args` lists the positional order used by the REPL; `props` is a JSON Schema checked on every call.
// `typed` is for models: everything a page wrote comes in marked objects, apart from our own words (untrusted.js).
// Their answers hold something of several recordings, whatever recording they are asked about.
const SPANS = new Set(['names', 'marks', 'seen_before', 'check_code', 'codes', 'import', 'compare']);
const CODE = new Set([
  'source',
  'scripts',
  'picture',
  'code',
  'vm',
  'deobfuscate',
  'compare_code',
  'listing',
  'variants',
  'wasm',
]); // Code is full of words such as "password" that hold no secret.
const TAKES_STORED = /cookie|storage|indexeddb|caches/i;
const HIDES =
  'What is marked <hidden is a cookie, stored value, token, password or card number. The person can show them in C1 under Agents';
const SHOWN = 'off: the person turned redaction off';
// `mask` is for tests. Otherwise the setting is read for every answer, so that a click in C1 counts from the next one
// on. `structure`: an agent sees no contents, whatever the person allows in C1.
export function harness(store, { mask, typed = false, structure = false, anySite = false } = {}) {
  const isBare = () => typed && (structure || !seesContents(readRights(profileOf(store))));
  const withheld = new Withheld(store.dir);
  const masks = () => mask ?? redacts(readRights(profileOf(store)));
  const secret = (v) => (masks() ? markOf(String(v).length) : v);
  const headers = (json) =>
    fromPage('header', {
      ...Object.fromEntries(
        Object.entries(JSON.parse(json ?? '{}')).map(([k, v]) => [k, SECRET_HEADER.test(k) ? secret(v) : v]),
      ),
    });
  // What kind of text a stored body is, for the comments in it.
  const written = (hash) =>
    store.all("SELECT 1 FROM scripts WHERE hash=? AND kind<>'wasm'", hash).length
      ? 'script'
      : /(html|css|script)/.exec(
          store.all('SELECT mime FROM requests WHERE resp_body=? AND mime IS NOT NULL', hash)[0]?.mime ?? '',
        )?.[1];
  const count = (t, id) => store.whole(() => store.all(`SELECT count(*) n FROM ${t} WHERE instance=?`, id))[0].n;
  const row = (table, id) => {
    const { place, ...r } = store.whole(() => store.all(`SELECT * FROM ${table} WHERE id=?`, id))[0] ?? {};
    if (!r.id) throw new Error(`No ${table.slice(0, -1)} ${id}`);
    if (place !== undefined && !held.mayTell(place === null ? undefined : JSON.parse(place))) throw new Error(REFUSED);
    return r;
  };
  const isLive = (i) => !!JSON.parse(i.config ?? '{}').live;
  // How much a replay was really given of what was recorded, see replay.js.
  const replayed = (i) => {
    const { replay: r } = JSON.parse(i.config ?? '{}');
    if (!r) return {};
    if (!r.able) return { replay: { able: false, why: r.why } };
    const { api, call, why: reason, who } = r.first ?? {};
    const other = r.builds && buildNote(r.builds.recorded, r.builds.replayed);
    const first = r.first && fromPage('script', { api, call: call + 1, why: reason, url: who?.url, line: who?.line });
    return {
      replay: {
        able: true,
        ...(other && { other_browser: other }),
        same: r.same,
        answers: r.calls,
        handed_back: r.handedBack,
        real: r.real,
        left: r.left,
        first,
        ...(r.others?.length && { other_than_recorded: apisOf(r.others) }),
        ...(r.unsure?.length && { not_known_to_be_recorded: r.unsure }),
        ...(r.order?.length && { in_order: !leftOrder(r) }),
      },
    };
  };
  const summary = (i) => ({
    id: i.id,
    label: i.label,
    url: i.url,
    started: i.started,
    complete: !!i.ended,
    browser: sayBuild(buildOf(i)),
    ...(isLive(i)
      ? {
          kind: 'watched',
          events: count('events', i.id),
          requests: count('requests', i.id),
          scripts: count('scripts', i.id),
        }
      : { kind: 'capture', requests: count('requests', i.id), scripts: count('scripts', i.id) }),
    gaps: count('gaps', i.id),
    ...replayed(i),
  });
  const webUrl = (s) => {
    const u = new URL(s);
    if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https URLs can be captured');
    return u;
  };
  // One browser run at a time: parallel runs would disturb each other's timing.
  let queue = Promise.resolve();
  const alone = (job) => {
    const p = queue.then(job);
    queue = p.catch(() => {});
    return p;
  };
  const repeat = (n = 1, job, step) =>
    alone(async () => {
      const out = [];
      for (let i = 0; i < n; i++) {
        step(i, n, `Run ${i + 1} of ${n}`);
        out.push(summary(store.instance(await job())));
      }
      return out;
    });

  const browser = channel({ rights: () => readRights(profileOf(store)) });
  // Commands for a person leave nothing out.
  const hidden = () => (typed ? forAgents(hiddenIn(profileOf(store))) : []);
  const open = opener(store, hidden);
  const held = new HeldBack(store, hidden);
  const wholeSession = (id) => held.session(id);
  // These answer from a saved session by its number, or from any recording, also the one that is being written now.
  const RECORDING = str('Instead of a saved session: live for the C1 browser that is open now, or any other recording');
  const either =
    (name, fromStore, fromRecording) =>
    ({ recording, ...o }) => {
      if ((recording === undefined) === (o[name] === undefined))
        throw new Error(`Give either ${name} or recording, and not both`);
      if (recording !== undefined) return fromRecording(open(recording), o);
      if (name !== 'id' || !held.holds(o.id)) return fromStore(o);
      const { id, ...rest } = o;
      return fromRecording(open(id), rest);
    };
  // Only the recording knows what it could not see. An older session has none, and then nothing is said.
  const savedEvents = (o) => {
    const answer = events(store, o);
    if (answer.total) return answer;
    try {
      return unsaved.sayBlind(answer, open(String(o.id)), o);
    } catch {
      return answer;
    }
  };
  // Only the number of its session, so that the recording of that can answer.
  const sessionWith = (event) =>
    store.whole(() => store.all('SELECT instance FROM events WHERE id=?', event))[0]?.instance;
  // An event of a saved session needs no more than its number.
  const eventIn =
    (fromStore, fromRecording) =>
    ({ recording, ...o }) => {
      if (recording !== undefined) return fromRecording(open(recording), o);
      const from = sessionWith(o.event);
      return from !== undefined && held.holds(from) ? fromRecording(open(from), o) : fromStore(o);
    };

  const sessions = new Sessions(store, open, held);
  const traces = vmOpener(store, hidden, alone, sessions.resolve);
  const book = new NameBook(store, held);
  const notes = noteVerbs(store, { str, int, flag, open, held, byModel: typed, alone, row, sessionOf: wholeSession });
  const steps = stepVerbs(store, { str, int, flag, alone, open, held, sessionOf: wholeSession, sessionWith });
  const verbs = {
    ...startVerbs(store, { str, int, open, structure }),
    ...libraryVerbs(store, { str, int, open, held, summary, sessions, traces, book }),
    capture: {
      about: 'Open a page in a fresh browser profile and record it n times. Each run is stored as an instance.',
      args: ['url', 'n'],
      need: ['url'],
      props: {
        url: str('http or https URL'),
        n: int('Number of runs; two or more give diff a noise floor', 1, 20),
        label: str('Group name for diff; default is the host'),
        functions: flag('Also count how often each function runs, for code; the page can get slower'),
        headless: flag('Run without a window'),
        timeout: int('Limit per run in ms', 1000, 120000),
      },
      run: ({ url, n, ...o }, step) => {
        const u = webUrl(url);
        return repeat(n, () => run(store, u.href, { ...o, label: o.label ?? u.host }), step);
      },
    },
    replay: {
      about:
        'Run a recorded instance again offline. Every request is answered from the recording and, in our own browser, every API gives the recorded answer. `replay` in the result says how much really came from the recording and where the first difference was.',
      args: ['id', 'n'],
      need: ['id'],
      props: {
        id: int('Instance id'),
        n: int('Number of runs', 1, 20),
        label: str('Group name; default is replay-<id>'),
        functions: flag('Also count how often each function runs, for code'),
        headless: flag('Run without a window'),
      },
      run: ({ id, n, ...o }, step) => {
        const src = wholeSession(id);
        if (isLive(src) && !(src.url && count('requests', id)))
          throw new Error(
            `Instance ${id} is a watched session without a starting address or saved answers, so it cannot be replayed`,
          );
        return repeat(n, () => run(store, src.url, { ...o, label: o.label ?? `replay-${id}`, replay: src }), step);
      },
    },
    instances: {
      about: 'List recorded instances. kind is capture (start with show) or watched (start with overview).',
      args: [],
      props: {},
      run: () =>
        store
          .all('SELECT * FROM instances ORDER BY id')
          .filter((i) => held.mayList(i))
          .map(summary),
    },
    watch: {
      about:
        'Open a page and watch it for some seconds: what it runs, takes, sends and stores, and why. Returns an overview.',
      args: ['url', 'seconds'],
      need: ['url'],
      props: {
        url: str('http or https URL'),
        seconds: int('How long to watch, default 15', 1, 600),
        label: str('Group name; default is the host'),
        headless: flag('Run without a window'),
        shields: flag('Keep Brave Shields on, as a visitor has it. Default true'),
      },
      run: ({ url, seconds = 15, ...o }, step) => {
        const u = webUrl(url);
        return alone(async () => {
          const view = await live(u.href, { ...o, store, label: o.label ?? u.host });
          let gone = false;
          view.closed.then(() => {
            gone = true;
          });
          for (let s = 0; s < seconds && !gone; s++) {
            step(s, seconds, 'Watching');
            await Promise.race([new Promise((r) => setTimeout(r, 1000)), view.closed]);
          }
          await view.close();
          return verbs.overview.run({ id: view.instance });
        });
      },
    },
    blame: {
      about:
        'Is it the site or is it us? Opens a page in unmodified Brave and in C1 by turns, each with an empty profile, and says what differs: errors, failed requests, processes that died, text, size and load time. What also changes between two runs of the same browser is listed apart. It only looks: nothing is clicked or solved, and nothing is saved.',
      args: ['url', 'runs'],
      need: ['url'],
      props: {
        url: str('http or https URL'),
        runs: int('Runs of each browser, default 2', 2, 5),
        seconds: int('How long to look at least, default 5', 1, 120),
        timeout: int('Limit per run in ms, default 30000', 1000, 180000),
        headless: flag('Run without windows. Otherwise they open outside the screen'),
      },
      run: ({ url, ...o }, step) => {
        const { href } = webUrl(url);
        if (!held.mayName(href)) throw new Error(REFUSED);
        return alone(() => blame(href, { ...o, step, mayTell: (place) => held.mayTell(place) }));
      },
    },
    overview: {
      about: 'Summary of a watched session, page by page. Start here, then use events and why.',
      args: ['id'],
      props: { id: int('Instance id'), recording: RECORDING },
      run: either('id', ({ id }) => overview(store, id), unsaved.overview),
    },
    events: {
      about:
        'List single events of a watched session in order of time. Go on with the number in `more`. In the open browser an event can arrive late: it then stands in a later answer, and ms is its time.',
      args: ['id', 'kind', 'text'],
      props: {
        id: int('Instance id'),
        recording: RECORDING,
        kind: {
          type: 'string',
          enum: ['run', 'take', 'send', 'store', 'message', 'wasm', 'console', 'pause', 'crash', 'agent'],
          description:
            'agent (what an agent did), run, take, send (to a server), store, message (between windows, frames and workers), wasm (calls between JavaScript and WASM), console (what the page wrote there, and errors nobody caught), or pause (the page was asked to stop there; only in recordings that are not saved)',
        },
        text: { ...str('Text in the event, its script or its address'), minLength: 1 },
        page: int('Page number from overview'),
        after: int('Continue after this event', 0),
        limit: int('Maximum events, default 50', 1, 500),
      },
      run: either('id', savedEvents, unsaved.events),
    },
    why: {
      about:
        'Explain one event: who did it and the chain of causes behind it. "unknown" marks where the recording cannot say.',
      args: ['event'],
      need: ['event'],
      props: { event: int('Event number'), recording: RECORDING },
      run: eventIn(
        ({ event }) => why(store, event, secret),
        (opened, o) => unsaved.why(opened, o, secret),
      ),
    },
    value: {
      about:
        'Read the exact value of a read or script cookie, or one argument of the call. Events show only the first 200 characters.',
      args: ['event', 'argument'],
      need: ['event'],
      props: {
        event: int('Event number'),
        recording: RECORDING,
        argument: int('Which argument, from 1; default is the value the page got', 1, 8),
        offset: int('First character or byte', 0),
        length: int('How much to read, default 8000', 1, 50000),
      },
      run: eventIn(
        (o) => value(store, o, secret),
        (opened, o) => unsaved.value(opened, o, secret),
      ),
    },
    source: {
      about: 'Show the code at the place an event came from: the text before it, and from there on.',
      args: ['event', 'caller'],
      need: ['event'],
      props: {
        event: int('Event number'),
        recording: RECORDING,
        caller: int('1 is the calling function, 2 the one that called it, and so on', 1, 100),
        around: int('Characters before and after, default 400', 20, 20000),
        raw: flag('Leave the comments in the code'),
      },
      run: ({ raw, ...input }) =>
        eventIn(
          (o) => source(store, o, typed && !raw),
          (opened, o) => unsaved.source(opened, o, typed && !raw),
        )(input),
    },
    scripts: {
      about:
        'List every script and WASM module of a watched session, including code made while running and who made it. Read one with body.',
      args: ['id', 'kind'],
      props: {
        id: int('Instance id'),
        recording: RECORDING,
        kind: {
          type: 'string',
          enum: ['url', 'eval', 'anonymous', 'blob', 'data', 'wasm'],
          description: 'eval also covers new Function; anonymous is code without an address',
        },
        after: int('Continue after this script', 0),
        limit: int('Maximum scripts, default 50', 1, 500),
      },
      run: either('id', (o) => scripts(store, o), unsaved.scripts),
    },
    page: {
      about:
        'Read the text of a page as a person sees it. Text that nobody can see, comments and attributes are listed apart, with the reason.',
      args: ['id', 'page'],
      need: ['id'],
      props: {
        id: int('Instance id'),
        page: int('Page number from overview; default is the first with text'),
        part: {
          type: 'string',
          enum: ['visible_text', 'hidden_text', 'comments', 'attributes'],
          description: 'Only this part, in full',
        },
        moment: int('Which reading, from 1; default is the last'),
        after: int('Skip this many items', 0),
        limit: int('Maximum items', 1, 500),
        offset: int('First character of the visible text', 0),
        length: int('Characters of visible text, default 20000', 1, 50000),
      },
      run: (o) => pageOf(store, { ...o, id: wholeSession(o.id).id }),
    },
    sensors: {
      about:
        'Show which mouse, touch, key, scroll and motion data each page of a watched session samples: what it listens for, which fields it reads, how often and from which line.',
      args: ['id'],
      props: { id: int('Instance id'), recording: RECORDING },
      run: either('id', ({ id }) => sensors(store, id), unsaved.sensors),
    },
    ...recordingVerbs(store, {
      str,
      int,
      flag,
      secret,
      typed,
      alone,
      held,
      hide: (v) => (masks() ? secrets.hide(v).result : v),
      open,
    }),
    ...controlVerbs({ str, int, flag }, browser),
    ...toolVerbs({ str, int }, browser),
    show: {
      about: 'List the requests, scripts and known gaps of one instance.',
      args: ['id'],
      need: ['id'],
      props: { id: int('Instance id') },
      run: ({ id }) => ({
        ...summary(wholeSession(id)),
        requests: store
          .all(
            'SELECT id,target,method,url,type,status,error,mime,req_body,resp_body FROM requests WHERE instance=? ORDER BY id',
            id,
          )
          .map((r) => ({ ...r, error: errorOf(r)?.told ?? null })),
        scripts: store.all('SELECT id,target,kind,url,hash FROM scripts WHERE instance=? ORDER BY id', id),
        gaps: store.gapsOf(id),
      }),
    },
    request: {
      about:
        'Show one request with its headers and the call stack that started it. For a recording that is not saved, such as the open browser, give recording and event.',
      args: ['id'],
      props: { id: int('Request id'), recording: RECORDING, event: int('With recording: the event of the request') },
      run: ({ recording, event, id }) => {
        if ((recording === undefined) !== (event === undefined) || (id === undefined) === (event === undefined))
          throw new Error('Give either id, or recording and event');
        if (recording !== undefined) return unsaved.request(open(recording), { event }, secret);
        // `moments` puts answers in order for a replay, and says nothing on its own.
        const { moments, ...r } = row('requests', id);
        wholeSession(r.instance);
        return {
          ...r,
          error: errorOf(r)?.told ?? null,
          req_headers: headers(r.req_headers),
          resp_headers: headers(r.resp_headers),
          initiator: r.initiator ? fromPage('script', JSON.parse(r.initiator)) : null,
        };
      },
    },
    body: {
      about:
        'Read part of a stored body or script by hash. For a recording that is not saved, such as the open browser, give recording and the event of the request or the number of the script. Binary data comes back as hex. Comments in code are listed apart from it; for the text of a page use page.',
      args: ['hash', 'offset', 'length'],
      props: {
        hash: { ...str('SHA-256 from show or request'), pattern: '^[0-9a-f]{64}$' },
        recording: RECORDING,
        event: int('With recording: the event of a request'),
        script: int('With recording: a script, from scripts'),
        part: {
          type: 'string',
          enum: ['answer', 'sent'],
          description: 'With event: the answer, or what was sent. Default answer',
        },
        offset: int('First byte', 0),
        length: int('Bytes to read, default 8000', 1, 50000),
        raw: flag('Leave the comments in the code'),
      },
      run: ({ raw, ...input }) =>
        either(
          'hash',
          ({ hash, offset = 0, length = 8000 }) => {
            const all = store.get(hash);
            return unsaved.bodyPart(all, { language: typed && !raw ? written(hash) : undefined, offset, length });
          },
          (opened, o) => unsaved.body(opened, o, typed && !raw),
        )(input),
    },
    diff: {
      about:
        'Compare request fields across runs. constant: always equal. machine: stable in each group but different between them. signal: changes every run. unknown: a group has only one run.',
      args: ['a', 'b'],
      need: ['a'],
      props: {
        a: str('Label, or instance ids separated by commas'),
        b: str('Second group'),
        all: flag('Include constant fields'),
        limit: int('Maximum fields, default 200', 1, 5000),
        save: str('Also save the result to this target notebook'),
      },
      run: ({ a, b, all, limit = 200, save }) => {
        const A = pick(store, a),
          B = pick(store, b),
          [mine, theirs] = [A, B].map((ids) => ids.map((id) => wholeSession(id).id));
        const d = compare(store, mine, theirs),
          missed = notCompared(store, [...mine, ...theirs]),
          totals = {};
        for (const x of d) totals[x.kind] = (totals[x.kind] ?? 0) + 1;
        const secretField = (f) => SECRET_HEADER.test(f.split(' header.')[1] ?? '');
        const kept = d.filter((x) => all || x.kind !== 'constant');
        const builds = [...A, ...B].map((id) => buildOf(store.instance(id))),
          other = builds.map((b) => buildNote(builds[0], b, [`instance ${A[0]}`, 'another one'])).find(Boolean);
        const result = {
          browsers: [...new Set(builds.map(sayBuild))],
          ...(other && { other_browser: other }),
          totals,
          shown: Math.min(limit, kept.length),
          of: kept.length,
          fields: kept
            .slice(0, limit)
            .map((x) => (secretField(x.field) ? { ...x, values: x.values.map((v) => v.map(secret)) } : x)),
          ...(missed.length && { not_compared: missed }),
        };
        if (save !== undefined)
          result.note = verbs.note.run({
            target: save,
            kind: 'diff',
            text: `Diff of ${a}${b ? ` and ${b}` : ''}: ${J(totals)}`,
            refs: [...A, ...B].map((i) => `instance:${i}`),
            data: { totals, fields: result.fields },
          }).id;
        return result;
      },
    },
    ...notes.verbs,
    ...workVerbs({ str, int, flag, open, store, typed, sessionOf: wholeSession }),
    ...traceVerbs(store, { str, int, flag, alone, sessionOf: wholeSession }),
    ...steps.verbs,
    ...vmVerbs(store, { str, int, traces, book }),
    ...payloadVerbs({ str, int, open, traces, book }),
    ...rebuildVerbs({ str, int, open, traces }),
    ...identityVerbs({ str, int, open }),
    ...nameVerbs({
      str,
      int,
      open,
      held,
      traces,
      book,
      byModel: typed,
      checkRefs: notes.checkRefs,
      placesOf: notes.placesOf,
    }),
    ...markVerbs({ str, int, open, held, book, byModel: typed }),
    ...targetVerbs(store, { str, int, open, held, book }),
    ...searchVerbs(store, { str, int, flag, open, held, secret }),
    ...codeVerbs(store, { str, int, open, held, byModel: typed }),
    ...extractVerbs({ str, int, open, traces }),
    ...proofVerbs({ str, int, flag }),
    ...readingVerbs({ flag }, traces),
    ...deobfuscateVerbs(store, { str, int, flag, hidden, alone, resolve: sessions.resolve }),
    ...versionVerbs(store, { str, int, hidden, resolve: sessions.resolve }),
    ...wasmVerbs(store, { str, int, resolve: sessions.resolve }),
    ...ghidraVerbs(store, { str, int, sessions, held }),
  };
  const secrets = new Secrets();
  // The files the open browser writes. Without one, or when the person has turned agents off, there are none.
  const liveFiles = () => {
    try {
      return open.running().parts.map((p) => p.file);
    } catch {
      return [];
    }
  };
  // The recordings and files an answer is about. Nothing for a verb that looks through all of them, and nothing when it
  // is asked by the number of an event or by a digest: then every secret counts.
  const aboutOf = (name, input) => {
    const from = input?.recording ?? input?.module;
    if (from === undefined || !Object.hasOwn(verbs, name) || SPANS.has(name)) return undefined;
    return [from, ...(input.against === undefined ? [] : [input.against])].map(String);
  };
  // Everything that leaves passes here: answers, errors and what is told on the way. No verb can go around it, because
  // nobody outside gets a verb that can be run.
  const cleared = (input, answer, { name, ...options } = {}) => {
    if (!masks()) return { result: answer, count: 0 };
    store.whole(() => secrets.learn(store, input, liveFiles(), aboutOf(name, input)));
    return secrets.hide(answer, options);
  };
  // The recording an answer is about, if it is one that says who did something in code.
  const recordingOf = ({ recording, id, event }) => recording ?? (event === undefined ? id : sessionWith(event));
  const withNames = (input, answer) => {
    const from = recordingOf(input);
    if (from === undefined) return answer;
    const isNamed = book.namesFunctions;
    if (!isNamed && !book.marks.known().length) return answer;
    try {
      const opened = open(String(from));
      const told = book.marks.annotated(opened, answer, (script) => book.digest(script));
      return isNamed ? book.annotated(opened, told) : told;
    } catch {
      return answer; // A capture has no recording, and other numbers are no session
    }
  };
  // An answer about a recording with private windows says that they are not in it.
  const windowsOf = (input) => {
    const from = recordingOf(input);
    if (from === undefined) return {};
    try {
      const { pages, requests, cookies } = open.known(String(from))?.session.leftPrivate ?? {};
      return pages || requests || cookies ? { private_windows: 'left out, agents never see them' } : {};
    } catch {
      return {}; // Not a recording. Then the answer has said so
    }
  };
  const caution = new Caution();
  const kept = new KeptAnswer(isLate);
  // The pages of the open browser and of the recording that was asked about last.
  let asked = 'live';
  const pagesNow = () =>
    ['live', asked].flatMap((from) => {
      try {
        return open(from).pages;
      } catch {
        return [];
      }
    });
  const isFine = async (name, host, url) => {
    if (allowedBefore(readRights(profileOf(store)), pagesNow)(host, url)) return true;
    return name === 'go' && browser.wasOpened(host);
  };
  const answerOf = async (name, given, step, ask) => {
    if (!Object.hasOwn(verbs, name)) throw new Error(`Unknown verb ${name}`);
    const input = fitted(name, verbs[name], given);
    if (isBare()) askable(name, input);
    if (typed && !anySite) await caution.before(name, input, { ask, isFine: (...site) => isFine(name, ...site) });
    asked = recordingOf(input)?.toString() ?? asked;
    // An answer that came too late is given when the same is asked again, unless other things are hidden by then.
    const answer = await kept.of([name, input, hidden()], () => verbs[name].run(input, step));
    const evidence = evidenceOf(store, name, verbs[name], input);
    const told = typed ? withNames(input, render(answer, typed)) : render(answer, typed);
    if (typed && told && typeof told === 'object' && !Array.isArray(told)) Object.assign(told, windowsOf(input));
    return evidence && !Array.isArray(told) ? { ...told, evidence } : told;
  };
  // `step(done, total, words)` is told how far a long task is. `ask({ host, message })` asks the person, see
  // caution.js.
  const call = (...asked) => {
    const run = () => store.askedBy(hidden, () => answered(...asked));
    return typed ? answerFor(profileOf(store), run) : run();
  };
  const answered = async (name, input = {}, step = () => {}, ask = () => undefined) => {
    const bare = isBare();
    const said = (words) => {
      const { result } = cleared(input, words, { name });
      return bare && typeof result === 'string' ? withheld.words(result, input) : result;
    };
    const isStill = () => {
      try {
        return !typed || isAsBefore(profileOf(store));
      } catch {
        return false;
      }
    };
    const tell = (done, total, words) => {
      if (isStill()) step(done, total, said(words));
    };
    let answer;
    try {
      answer = await answerOf(name, input, tell, ask);
    } catch (e) {
      if (!e.isOurs) e.message = said(e.message);
      throw e;
    }
    const isOpen = masks() && (verbs[name].acts !== undefined || input?.recording === 'live');
    const filter = isOpen ? await settled(browser.written) : undefined;
    const isStored = TAKES_STORED.test(input?.code ?? input?.api ?? ''); // All its values are the person's, also short ones and those the recorder has not written down yet.
    const { result: found, count } = cleared(input, answer, { name, isCode: CODE.has(name), isStored });
    const whole = bare || isBare() ? withheld.answer(found, name) : found; // The person may have changed it meanwhile
    // Only after the secrets are out: cut in two, one could not be recognised any more.
    if (typed) caution.heard(name, whole);
    const result = !typed ? whole : whole?.panel ? { ...whole, told: shorter(name, whole.told) } : shorter(name, whole);
    if (!result || Array.isArray(result) || typeof result !== 'object' || result.picture) return result;
    const isShown = typed && mask === undefined && !masks();
    const note = {
      ...(count && { hidden_values: count, hidden_note: HIDES }),
      ...(filter && { filter }),
      ...(isShown && { hidden_values: SHOWN }),
    };
    return result.panel ? { ...result, told: { ...result.told, ...note } } : { ...result, ...note };
  };
  const step = (name, { text, code, ...input } = {}) => browser.step(name, J(input).slice(1, 160));
  // `close` ends what a verb left open.
  const close = async () => {
    await steps.end();
    sessions.end();
  };
  const told = Object.fromEntries(
    Object.entries(verbs)
      .filter(([name]) => !isBare() || ALLOWED.has(name))
      .map(([name, { run: _, ...about }]) => [name, about]),
  );
  // For what a command prints without a verb.
  const clear = (text, input) => cleared(input, text, { isCode: true }).result;
  return { verbs: told, call, clear, step, close, forget: traces.forget };
}
