// Holds the connection of an agent while the tools work in another thread. Reading a long trace takes minutes, and a
// thread that computes hears and says nothing. So after some seconds this one answers in its place: how far it is, and
// that the same question gets the answer later. It also takes the order to stop.
import { MessageChannel, SHARE_ENV, Worker } from 'node:worker_threads';
import { roomEver } from './limit.js';
import { eachLine } from './message-lines.js';
import { inVersion, META, STATELESS, toolResult } from './mcp-words.js';

const PATIENCE = 20_000; // Milliseconds. Clients give up after a minute, some of them earlier
const MEGABYTE = 1 << 20;
export const STOPS = 'stop_reading'; // The tool that ends it, see src/reading-verbs.js

const parsed = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};
// `more` and `change` call another tool.
const toolOf = ({ name, arguments: given } = {}) => {
  const isOther = (name === 'more' || name === 'change') && typeof given?.tool === 'string';
  return isOther ? { name: given.tool, given: given.input } : { name, given };
};
const isAnswer = /^\{"jsonrpc":"2\.0","id":("(?:[^"\\]|\\.)*"|-?[\d.e+]+),"(?:result|error)"/;

export class Front {
  #calls = new Map(); // Id -> { id, key, name, line, isStateless, token, since }: calls that nobody answered yet
  #held = []; // Those of them that the other thread does not know, because it computes
  #busy = null; // The one that computes, with `told`, how far it is, and `isLate`, once this was said
  #count = 0; // Of what was told of progress
  /** `send(line)` reaches the agent, `work(message)` and `order(message)` the other thread. */
  constructor({ send, work, order, patience = PATIENCE }) {
    Object.assign(this, { send, work, order, patience });
  }
  // From the agent
  take(line) {
    const m = parsed(line);
    if (m?.method === 'notifications/cancelled') return this.#cancel(m.params?.requestId);
    if (m?.method === 'ping' && m.id !== undefined && this.#busy) return this.#answer(m, {});
    if (m?.method !== 'tools/call' || m.id === undefined) return this.work({ line });
    const { name, given } = toolOf(m.params);
    if (name === STOPS && this.#busy) return this.#stop(m);
    const { _meta: meta } = m.params;
    const call = { id: m.id, name, key: JSON.stringify([name, given]), line, meta, since: performance.now() };
    this.#calls.set(m.id, call);
    if (this.#busy) this.#held.push(call);
    else this.work({ line });
  }
  // From the other thread: a line for the agent
  give(text) {
    const [, id] = isAnswer.exec(text) ?? [];
    if (id === undefined) return this.send(text);
    const call = this.#calls.get(JSON.parse(id));
    const wasBusy = this.#busy?.id === JSON.parse(id);
    this.#calls.delete(JSON.parse(id));
    if (!(wasBusy && (this.#busy.isLate || this.#busy.isGone)) && !call?.isGone) this.send(text);
    if (!wasBusy) return;
    this.#busy = null;
    for (const { line } of this.#held.splice(0)) this.work({ line });
  }
  // From the other thread: how far a call is
  hear({ id, ...told }) {
    const call = this.#calls.get(id) ?? this.#busy;
    if (!call || call.id !== id) return;
    if (this.#busy?.id !== id) this.#busy = call;
    call.told = told;
    const now = performance.now();
    if (!call.isLate) this.#progress(call);
    if (!call.isLate && !call.isGone && now - call.since > this.patience) {
      call.isLate = true;
      this.order({ late: id });
      this.#tellHowFar(call, call);
    }
    const isOver = (one) => now - one.since > this.patience;
    for (const one of this.#held.filter(isOver)) this.#tellHowFar(one, call);
    this.#held = this.#held.filter((one) => !isOver(one));
  }
  // The other thread ended without being asked to.
  lost(why) {
    for (const { id } of [...this.#calls.values()].filter((call) => !call.isLate && !call.isGone))
      this.#send({ id, error: { code: -32603, message: why } });
    this.#calls.clear();
  }
  // Nobody is there any more who could read an answer.
  end() {
    if (this.#busy) this.order({ gone: this.#busy.id });
    this.work({ isOver: true });
  }

  #send(m) {
    this.send(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  }
  #answer({ id, params, meta = params?._meta }, result) {
    this.#send({ id, result: inVersion(result, meta?.[`${META}protocolVersion`] === STATELESS) });
  }
  #cancel(id) {
    const call = this.#busy?.id === id ? this.#busy : this.#calls.get(id);
    if (!call) return;
    call.isGone = true;
    const at = this.#held.indexOf(call);
    if (at >= 0) {
      this.#held.splice(at, 1);
      this.#calls.delete(id);
    } else this.order({ gone: id });
  }
  #stop(m) {
    const { id, name, told } = this.#busy;
    this.order({ stop: id });
    const note = `It ends at the next look. Ask ${name} the same again: it answers with what was read until then, and says where that ends`; // prettier-ignore
    this.#answer(m, toolResult({ stopped: name, reading: placeOf(told), note }));
  }
  #progress({ meta, told, since }) {
    const token = meta?.progressToken;
    if (token === undefined) return;
    this.#count = Math.max(this.#count + 1, Math.round((performance.now() - since) / 1000));
    const params = { progressToken: token, progress: this.#count, message: placeOf(told) };
    this.#send({ method: 'notifications/progress', params });
  }
  // `call` is told how far `busy` is, which can be the same one.
  #tellHowFar(call, { name, key, told, since }) {
    this.#calls.delete(call.id);
    const isSame = call.key === key;
    const again = `Ask ${call.name} the same again to ${isSame ? 'wait for the answer' : 'have it done after that'}`;
    const result = {
      unfinished: isSame ? 'this answer takes longer' : `not begun: ${name} is still at work`,
      reading: placeOf(told),
      ...(told.part !== undefined && { part_of_this_stage: Math.round(told.part * 100) / 100 }),
      seconds: Math.round((performance.now() - since) / 1000),
      used_mb: Math.round(told.used / MEGABYTE),
      free_mb: Math.round(told.left / MEGABYTE),
      note: `${again}. ${STOPS}, under more, ends it, and what was read until then is answered`,
    };
    this.#answer(call, toolResult(result));
  }
}
const placeOf = ({ stage, at }) => [stage, at].filter(Boolean).join(': ');

/** Serves the command line `argv` over stdio. Gives the thread that works. */
export function serveThroughFront(argv, { input = process.stdin, output = process.stdout, patience } = {}) {
  const { port1: orders, port2: control } = new MessageChannel();
  const worker = new Worker(new URL('./cli-run.js', import.meta.url), {
    env: SHARE_ENV, // See cli.js
    argv,
    workerData: { control },
    transferList: [control],
    resourceLimits: { maxOldGenerationSizeMb: roomEver() },
  });
  const front = new Front({
    send: (text) => output.write(text),
    work: (m) => worker.postMessage(m),
    order: (m) => orders.postMessage(m),
    patience,
  });
  worker.on('message', ({ text, told }) => (told ? front.hear(told) : front.give(text)));
  eachLine(input, (line) => front.take(line));
  input.on('end', () => front.end());
  worker.on('error', (e) => {
    const isFull = e.code === 'ERR_WORKER_OUT_OF_MEMORY';
    front.lost(isFull ? 'It needs more memory than this computer has free, and C1 has to be started again' : e.message);
    process.exitCode = 1;
  });
  worker.on('exit', (code) => {
    process.exitCode ||= code;
    input.destroy();
  });
  return worker;
}
