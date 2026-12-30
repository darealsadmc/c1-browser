// Why did this happen? The C++ recorder gives every reason a number, and every record the number of its reason
// (engine/causes.h). This follows those numbers back: an answer was sent by a function, which a timer started, which
// another function set, and so on. Where the recording cannot say, the chain ends in { gap } instead of a guess.
import { ASKED } from './asked-by.js';
import { KnownSteps, withoutRounds } from './repeated-steps.js';
import { HIDDEN } from './sites.js';
import { WorkerStarts } from './worker-starts.js';

const LOST = { gap: 'the record of what started this was lost' };
const UNSURE = {
  gap: 'workers with this address were started at several places; which of them started this one is not known',
};
const UNSURE_WHY = {
  gap: 'this line started several workers with this address, for different reasons; which of them led to this one is not known',
};
const TYPE = { task: 1, event: 2, callback: 3, answer: 4, message: 5, several: 6, script: 7 };
const DEEPEST = 24; // Steps that are told
const FARTHEST = 2000; // Records that are followed, for the beginning of a page that polls
export const GOES_ON = { gap: 'the chain goes on from here, longer than what is told' };

// What a task did when its time came, and what asking for it is called.
const TASKS = {
  setTimeout: ['a timer went off', 'set the timer'],
  setInterval: ['a repeating timer went off', 'set the timer'],
  requestAnimationFrame: ['the screen was about to redraw', 'asked to be called then'],
  requestIdleCallback: ['the browser was idle', 'asked to be called then'],
  postTask: ['a scheduled task began', 'scheduled it'],
  yield: ['it went on after letting others go first', 'let others go first'],
  PendingScript: ['a script had been fetched', 'put the script into the page'],
  ModuleTreeLinker: ['the script and what it imports had been fetched', 'asked for it'],
  'XMLHttpRequest.send': ['the answer to a request came', 'sent the request'],
};
const HTML = 'the HTML asked for it';
const DELAY = /, first for \d+ ms$/;
const FIXED = new Set([
  HIDDEN,
  ...ASKED,
  ...Object.values(TASKS).flat(),
  HTML,
  'called from',
  'asked for it',
  'had asked',
  'brought it about',
  'a message arrived',
  'sent the message',
  'started the worker',
  'the script ran for the first time',
  'a script asked for it',
  'something the script waited for was answered',
]);
// Whether a step is worded by us from beginning to end. A step that holds a name is not: a page can choose names.
export const isOurs = (what) => FIXED.has(what.replace(DELAY, ''));

// Code outside any function, and functions without a name, are said to be that.
const named = (who) => ({ ...who, fn: who.fn || (who.range ? '(no name)' : '(top level)') });
// Of what ran in a hidden place only that it did is told, however long the way through it was.
const step = { what: HIDDEN };
const callers = (what, stack) =>
  stack.map((who, i) => (who.isHidden ? step : { what: i ? 'called from' : what, who: named(who) }));
const once = (chain) => chain.filter((c, i) => c.what !== HIDDEN || chain[i - 1]?.what !== HIDDEN);

export class Causes {
  #known = new Map();
  #sent = new Map();
  #workers = new WorkerStarts();
  #steps = new KnownSteps();
  #walks = 0;
  #last; // { key, chain }: a script asks for much in one go, and all of it has one reason

  // `at` is the process and thread, because numbers are only unique inside one. `stack` has names and addresses
  // already.
  add(at, { task, type, name, edge, cause, value }, stack, script, isHidden) {
    this.#last = undefined;
    this.#known.set(`${at}:${task}`, { at, type, name, edge, cause, stack, script, delay: value, isHidden });
  }
  // A message connects two threads: what happens on arrival goes on with the reasons of the sender.
  sent(edge, at, cause, who, stack) {
    this.#last = undefined;
    this.#sent.set(edge, { at, cause, who, stack });
  }

  // The page asks for a worker's script. `where`: { realm, place, time, isFrame }, see worker-starts.js.
  worker(url, at, cause, stack, where) {
    this.#last = undefined;
    this.#workers.asked(url, { at, cause, stack, ...where });
  }
  // A worker begins on the thread `at`: { url, place, time }.
  workerBegan(at, worker) {
    this.#last = undefined;
    this.#workers.began(at, worker);
  }

  /**
   * The stack of who started the worker with this address, on the thread `at` if it is one. Nothing if several can be.
   */
  starter(url, at) {
    return this.#workers.of(at, url)?.stack;
  }

  /** From the reason itself outwards: [{ what, who } or { gap }]. */
  why(at, number) {
    if (!number) return [{ gap: 'what started this was not seen' }];
    const key = `${at}:${number}`;
    if (this.#last?.key !== key) this.#last = { key, chain: this.#follow(at, number) };
    return [...this.#last.chain];
  }

  #follow(at, number) {
    const records = [];
    const walk = ++this.#walks; // Marks the records of this chain; a set of them takes most of the time
    let c = this.#known.get(`${at}:${number}`);
    let before;
    let isOver = false;
    if (!c) return [LOST];
    while (!isOver && records.length < FARTHEST) {
      if (c.walk === walk) break;
      c.walk = walk;
      const { told, from } = this.#tell(c, before);
      records.push(told);
      isOver = !from;
      [before, c] = [c, from];
    }
    const chain = once(withoutRounds(records, 2 * DEEPEST));
    return (!isOver && c.walk !== walk) || chain.length > DEEPEST ? [...chain.slice(0, DEEPEST), GOES_ON] : chain;
  }

  // What one record says, and the record of what caused it. Kept, because a page that polls has all of them in the
  // chain of each event.
  #tell(c, before) {
    const isQueued = before?.type === TYPE.event && before.name === c.name;
    const isModule = before?.type === TYPE.script && c.name === 'ModuleTreeLinker';
    const isAlone = !isQueued && !isModule;
    if (isAlone && c.told) return c.told;
    const { steps, at, cause } = this.#stepsOf(c, before);
    const from = cause ? this.#known.get(`${at}:${cause}`) : undefined;
    const isLost = cause && !from;
    const answer = { told: this.#steps.of(isLost ? [...steps, LOST] : steps), from };
    if (isAlone && !isLost && c.type !== TYPE.script && !steps.at(-1).gap) c.told = answer;
    return answer;
  }

  #stepsOf(c, before) {
    if (c.type === TYPE.message) {
      const from = this.#sent.get(c.edge);
      const steps = [{ what: 'a message arrived' }];
      if (!from) return { steps: [...steps, { gap: 'who sent the message was not seen' }] };
      return { steps: [...steps, ...callers('sent the message', from.stack)], at: from.at, cause: from.cause };
    }
    const steps = this.#say(c, before);
    // The first script of a worker, or the fetching of it when it is a module.
    const first =
      c.type === TYPE.script ? c : before?.type === TYPE.script && c.name === 'ModuleTreeLinker' ? before : null;
    const starter = !c.cause && first?.script?.inWorker && this.#workers.of(first.at, first.script.url);
    if (!starter) return { steps, at: c.at, cause: c.cause };
    if (starter.isUnsure) return { steps: [...steps, UNSURE] };
    if (!starter.at) return { steps: [...steps, ...callers('started the worker', starter.stack), UNSURE_WHY] };
    return { steps: [...steps, ...callers('started the worker', starter.stack)], at: starter.at, cause: starter.cause };
  }

  #say(c, before) {
    if (c.isHidden || (c.type === TYPE.script && c.script?.isHidden)) return [step];
    if (c.type === TYPE.event) return [{ what: `the "${c.name}" event fired` }];
    if (c.type === TYPE.callback) return [{ what: `the browser called the page back (${c.name})` }];
    if (c.type === TYPE.script)
      return [
        {
          what: 'the script ran for the first time',
          who: { url: c.script?.url ?? '', line: 1, column: 1, fn: '(top level)' },
        },
      ];
    if (c.type === TYPE.several)
      return [{ gap: 'several answers came at once; which of them let this code go on is not known' }];
    if (c.type === TYPE.answer)
      return [
        { what: `${c.name || 'something the script waited for'} was answered` },
        ...callers('had asked', c.stack),
      ];
    // Many events wait in a queue first. The event itself has already said its name.
    if (before?.type === TYPE.event && before.name === c.name) return callers('brought it about', c.stack);
    const [happened, asked] = TASKS[c.name] ?? [`the browser got to it (${c.name})`, 'asked for it'];
    return [
      { what: happened },
      ...callers(c.delay === undefined ? asked : `${asked}, first for ${Math.round(c.delay)} ms`, c.stack),
      ...(c.name === 'PendingScript' && !c.stack.length ? [{ what: HTML }] : []),
    ];
  }
}
