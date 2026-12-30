// A limit in time for a program of a test. Beside other work a short one can take seconds, so whatever ran out of time
// is run once more, from its beginning and with ten times as much. Only one that does not end at all is left then.
const FIRST = 2000;
const isTimeout = (error) => error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';

/** Whether `error` is the end of the first try: whoever catches errors of the program itself throws it on. */
export const isTooLong = (error, timeout) => timeout === FIRST && isTimeout(error);
/** `run(timeout)` has to begin anew each time it is called. */
export function inTime(run) {
  try {
    return run(FIRST);
  } catch (error) {
    if (!isTooLong(error, FIRST)) throw error;
    return run(FIRST * 10);
  }
}
