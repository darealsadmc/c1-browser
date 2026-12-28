// How something is known. Every answer about a session says it, and every note.
export const EVIDENCE = {
  live: 'seen live: a page really did this on the network',
  replay: 'seen in a replay: offline, with the recorded answers',
  file: 'read from a recording that is not saved here',
};

const kindOf = (instance) => (JSON.parse(instance.config ?? '{}').replayOf ? 'replay' : 'live');

// `input` is what a verb was asked. Undefined when the answer is not about one session.
export function evidenceOf(store, input) {
  if (input.recording !== undefined && !/^\d+$/.test(input.recording))
    return input.recording === 'live' ? EVIDENCE.live : EVIDENCE.file;
  const id =
    input.recording !== undefined
      ? Number(input.recording)
      : input.event !== undefined
        ? store.all('SELECT instance FROM events WHERE id=?', input.event)[0]?.instance
        : input.id;
  const [instance] = id === undefined ? [] : store.all('SELECT * FROM instances WHERE id=?', id);
  return instance && EVIDENCE[kindOf(instance)];
}
