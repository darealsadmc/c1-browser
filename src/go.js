// Opens a window with a recorded page run again up to one of its calls. The C1 page starts this for "Replay to here".
import { spokenName } from './answers.js';
import { findRecording } from './opened.js';
import { borrow, placeOfMark, replayRun, Stepper, tapesOf } from './stepper.js';

const LONGEST = 600; // Seconds until the place has to be reached

// `at` is "process:stream:sequence", the record of the call. Ends when the window is closed.
export async function go(store, recording, at, say = console.log) {
  const mark = /^\d+:\d+:\d+$/.test(at ?? '') && at.split(':').map(Number);
  if (!mark) throw new Error('Name the call with --at process:stream:sequence');
  const { store: own, id } = borrow(findRecording(store, recording).files);
  const stepper = new Stepper((o) => replayRun(own, id, o));
  try {
    const place = placeOfMark(own, id, tapesOf(own, id), mark);
    const stood = await stepper.go(place, { visible: true, seconds: LONGEST });
    const name = `${spokenName(place.api)}, call ${place.call + 1}`;
    say(stood ? `Stands at ${name}` : `The replay did not come to ${name}`);
    await stepper.closed;
  } finally {
    await stepper.close();
    own.remove();
  }
}
