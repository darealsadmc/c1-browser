// The verbs for moving through a recorded page: what it asked call by call, and standing at one of those calls in a replay.
import { plainName, spokenName } from './answers.js';
import { REFUSED } from './asker.js';
import { leftOut } from './held-back.js';
import { borrow, placeIn, placeOfMark, replayRun, Stepper, tapesOf } from './stepper.js';
import { showAnswer } from './tape.js';
import { fromPage } from './untrusted.js';

const IDLE = 20 * 60_000; // Nobody is left with a browser that stands still.
const SHOWN = 200;

const short = (text) => (text.length > SHOWN ? `${text.slice(0, SHOWN)}...` : text);
const told = ({ tape, api, call }) => ({ page: tape, api: spokenName(api), call: call + 1 });
const spot = ({ url, line, column, fn }) => fromPage('script', { name: fn, url, line, column });
const runsOf = (tape, api) => tape.apis.get([...tape.apis.keys()].find((n) => plainName(n) === plainName(api)));

export function stepVerbs(store, { str, int, flag, alone, open, held, sessionOf, sessionWith, run = replayRun }) {
  let stepper = null;
  let borrowed = null; // The store of a recording that is not saved, while it is replayed
  let tapes = [];
  let whole; // Every site in the session that is replayed
  let timer;
  const page = int('Page or worker, by its number from calls');
  const seconds = int('How long to wait for it, default 20', 1, 600);
  const end = async () => {
    clearTimeout(timer);
    const [was, held] = [stepper, borrowed];
    stepper = borrowed = null;
    await was?.close();
    held?.remove();
  };
  // Where the replay comes from: { from, id, mark }, with the record of the event when one is named.
  const sourceOf = ({ id, recording, event }) => {
    if (recording === undefined) {
      if (event === undefined) return { from: store, id: sessionOf(id).id };
      const instance = sessionWith(event);
      if (instance === undefined) throw new Error(`No event ${event}`);
      const { id: own } = sessionOf(instance);
      const [row] = store.all('SELECT data FROM events WHERE id=?', event);
      return { from: store, id: own, mark: JSON.parse(row.data).mark };
    }
    const opened = open(recording);
    // A replay shows everything the page did, so it cannot leave a site out.
    held.needsAll(opened, 'it cannot be replayed');
    const { session, files, itemOf } = opened;
    const mark = event === undefined ? undefined : session.raws.get(itemOf(event).id)?.mark;
    const { store: from, id: own } = borrow(files);
    borrowed = from;
    return { from, id: own, mark, place: held.placesIn(opened) };
  };
  const current = () => {
    clearTimeout(timer);
    if (!stepper) throw new Error('No replay is open; begin with go_to_call');
    if (!held.mayTell(whole)) {
      end().catch(() => {});
      throw new Error(`${REFUSED}. The replay was closed`);
    }
    timer = setTimeout(end, IDLE);
    timer.unref();
    return stepper;
  };
  const shown = (pause) => {
    if (!pause)
      return {
        note: 'It is still running and has not come to a stop. step with wait gives it more time, end_replay closes it',
      };
    const { place, before, vars, stack } = pause;
    const answer = runsOf(tapes[place.tape - 1], place.api)?.find(
      (r) => place.call >= r.first && place.call < r.first + r.count,
    );
    return {
      ...told(place),
      ...(answer && { value: fromPage('value', { value: short(showAnswer(answer)) }) }),
      ...(before && { before: told(before) }),
      stack: stack.map(spot),
      variables: fromPage('value', {
        functions: vars.map((f, number) => ({
          number,
          name: f.fn,
          variables: f.vars.map(([scope, name, value, opens]) => ({ name, scope, value, ...(opens && { opens }) })),
        })),
      }),
      note: 'It stands still right after this call, before the page uses the answer',
    };
  };

  const verbs = {
    calls: {
      about:
        'What a recorded page asked the browser, call by call. Without api: each page and worker with the APIs it asked and how often. With api: rows of calls that got the same answer, with the position in the code of the first of them. go_to_call takes the numbers.',
      args: ['id', 'api', 'page'],
      need: ['id'],
      props: {
        id: int('Instance id of a session recorded with C1'),
        api: str('As events name it, such as Navigator.userAgent'),
        page,
        after: int('Leave out this many rows, to read on', 0),
        limit: int('Maximum rows, default 50', 1, 1000),
      },
      run({ id, api, page: only, after = 0, limit = 50 }) {
        const all = tapesOf(store, id)
          .map((tape, i) => ({ tape, page: i + 1 }))
          .filter((p) => !only || p.page === only);
        const pages = all.filter(({ tape }) => held.mayTell(tape.place));
        const left = leftOut(all.length - pages.length);
        if (left.left_out && all.some(({ tape }) => !tape.place)) {
          left.left_out_are = `saved before C1 wrote down whose the answers of each page are, and a site is hidden from agents now. ${held.again(id)}`;
        }
        if (!api) {
          return {
            pages: pages.map(({ tape, page: n }) => {
              const asked = [...tape.apis].map(([name, runs]) => ({
                api: spokenName(name),
                calls: runs.reduce((sum, r) => sum + r.count, 0),
              }));
              return {
                page: n,
                worker: tape.worker,
                url: tape.url,
                total: asked.length,
                apis: asked.sort((a, b) => b.calls - a.calls).slice(0, limit),
              };
            }),
            ...left,
          };
        }
        const rows = pages.flatMap(({ tape, page: n }) =>
          (runsOf(tape, api) ?? [])
            .toSorted((a, b) => a.first - b.first)
            .map((r) => ({
              page: n,
              call: r.first + 1,
              times: r.count,
              data: fromPage('value', { value: short(showAnswer(r)) }),
              ...(r.place && { line: r.place.line, column: r.place.column }),
            })),
        );
        if (!rows.length) {
          const where = left.left_out
            ? `What may be told of the recording never asked ${api}. Pages left out: ${left.left_out}, ${left.left_out_are}`
            : `The recording never asked ${api}`;
          throw new Error(`${where}; calls without api lists what it did ask`);
        }
        const end = after + limit; // Each page counts its calls from 1, so the number of a call is no place in this list
        return {
          total: rows.length,
          calls: rows.slice(after, end),
          ...left,
          ...(rows.length > end && { more: `after: ${end}` }),
        };
      },
    },
    go_to_call: {
      about:
        'Go back in time: replay a recorded page offline and stop right after one call it made, to see the functions and variables there. Name the call by event, or by api and call (and page) from calls. Then use step and open_variable. Close it with end_replay.',
      args: ['id', 'api', 'call'],
      props: {
        id: int('Instance id; not needed with event'),
        recording: str('Instead of a saved session: live for the C1 browser that is open now, or any other recording'),
        event: int('Event number of a reading'),
        api: str('As calls names it'),
        call: int('Which call of it in that page, from 1. Default 1'),
        page,
        show: flag('In a window, for a person to follow'),
        seconds,
      },
      run: ({ id, recording, event, api, call, page: n, show, seconds: s }) =>
        alone(async () => {
          if ((event === undefined) === (api === undefined)) throw new Error('Give either event, or api and call');
          if (recording === undefined && event === undefined && id === undefined)
            throw new Error('Give id or recording');
          await end();
          try {
            const source = sourceOf({ id, recording, event });
            tapes = tapesOf(source.from, source.id);
            whole = source.place ?? held.placesOf(source.id);
            if (event !== undefined && !source.mark) throw new Error(`Event ${event} is not a reading of an API`);
            const place = source.mark
              ? placeOfMark(source.from, source.id, tapes, source.mark)
              : placeIn(tapes, { page: n, api, call });
            stepper = new Stepper((o) => run(source.from, source.id, o));
            return shown(await current().go(place, { seconds: s, visible: !!show }));
          } catch (e) {
            await end();
            throw e;
          }
        }),
    },
    step: {
      about:
        'Move from where the replay stands. next: the next recorded call of the same thread, of any API. back: the call before this one, by running again up to there. on: run on to the next stop. wait: give a running one more time.',
      args: ['how'],
      need: ['how'],
      props: { how: { type: 'string', enum: ['next', 'back', 'on', 'wait'], description: 'Which way' }, seconds },
      run: ({ how, seconds: s }) =>
        alone(async () => {
          const it = current();
          return shown(await (how === 'back' ? it.back({ seconds: s }) : it[how](s)));
        }),
    },
    open_variable: {
      about:
        'What is in a variable where the replay stands: its properties, or the bytes of a buffer. Runs no code of the page.',
      args: ['path', 'function'],
      need: ['path'],
      props: {
        path: {
          type: 'array',
          items: { type: 'string' },
          description: 'The variable, then names of properties inwards, such as ["state", "keys", "0"]',
        },
        function: int('Number of the function from go_to_call or step; default 0, the innermost', 0),
      },
      run: async ({ path, function: fn = 0 }) => {
        const { kind, text, properties = [], more, hex } = await current().look(fn, path);
        const list = properties.map(([name, value, opens]) => ({ name, value, ...(opens && { opens }) }));
        return {
          data: fromPage('value', { type: kind, value: text, properties: list, ...(hex && { hex }) }),
          ...(more > 0 && { left: more }),
        };
      },
    },
    end_replay: {
      about: 'Close the replay that go_to_call opened.',
      args: [],
      props: {},
      run: async () => {
        await end();
        return { note: 'Closed' };
      },
    },
  };
  return { verbs, end };
}
