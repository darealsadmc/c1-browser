// Lifts the VM of the recording that is shown, beside the worker that reads the session: one large VM takes a minute.
import { fromFiles } from './files.js';
import { fromKept } from './recordings.js';
import { request } from './platform.js';
import { VmDesk } from './vm-desk.js';

let desk;
onmessage = async ({ data: { ask, to, files, recording, stops, ...question } }) => {
  if (ask === 'begin') {
    const from = (files && fromFiles(files)) || (recording && fromKept(recording)) || request;
    desk = new VmDesk(from, (stage) => postMessage(stage), stops ? () => Atomics.load(stops, 0) : undefined);
    return;
  }
  try {
    postMessage({ to, answer: await desk[ask](question) });
  } catch (e) {
    postMessage({ to, answer: { error: e.message } });
  }
};
