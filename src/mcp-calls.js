// The calls of an agent as the thread that works on them sees them. While it computes it hears no message, so whether a
// call was given up or answered early is looked up here, each time src/limit.js asks.
import { AsyncLocalStorage } from 'node:async_hooks';
import { PassThrough } from 'node:stream';
import { receiveMessageOnPort } from 'node:worker_threads';
import { watched } from './limit.js';

const now = new AsyncLocalStorage();
const calls = new Map(); // Id of a request -> { id, stops, isLate, isGone }
let control = null; // Where the other thread puts { stop, late, gone }, each the id of a request

function listen() {
  for (let m; control && (m = receiveMessageOnPort(control));) {
    const { stop, late, gone } = m.message;
    const call = calls.get(stop ?? late ?? gone);
    if (!call) continue;
    if (late === undefined) call.stops++;
    call.isLate ||= late !== undefined;
    call.isGone ||= gone !== undefined;
  }
}
/** Runs `work` as the request `id`. `gone()` is called at its end if nobody waits for the answer any more. */
export async function asCall(id, work, gone) {
  const call = { id, stops: 0, isLate: false, isGone: false };
  calls.set(id, call);
  try {
    return await now.run(call, work);
  } finally {
    listen();
    if (calls.get(id) === call) calls.delete(id);
    if (call.isGone) gone();
  }
}
/** Whether the agent was told already that this one takes longer, so that it will ask again. */
export function isLate() {
  listen();
  return !!now.getStore()?.isLate;
}

/** The input and output of the server in a thread of its own: `port` has the lines, `orders` comes to listen(). */
export function throughThread(port, orders) {
  control = orders;
  const input = new PassThrough();
  port.on('message', ({ line, isOver }) => (isOver ? input.end(() => port.unref()) : input.write(`${line}\n`)));
  const nobody = {};
  watched({
    who: () => now.getStore() ?? nobody,
    tell(told) {
      const call = now.getStore();
      if (call) port.postMessage({ told: { ...told, id: call.id } });
    },
    stops() {
      listen();
      return now.getStore()?.stops ?? 0;
    },
  });
  return { input, output: { write: (text) => port.postMessage({ text }) } };
}
