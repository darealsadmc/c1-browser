// The questions that need the whole recording and not only the saved events. Part of the harness in verbs.js.
import { followAll, followEvent } from './follow.js';
import { opener } from './opened.js';

const WHERE = 'Number of a watched session, name of a browsing recording, or path of a .c1rec file or a folder of them';

export function recordingVerbs(store, { str, int }) {
  const open = opener(store);
  const recording = str(WHERE);
  return {
    follow: {
      about:
        'Follow values. With an event: where a reading went, or which readings a request, cookie or message holds and what packed it. Without: which readings left the computer, by host, and what is new since the last visit to the page. sure tells exact from probable.',
      args: ['recording', 'event'],
      need: ['recording'],
      props: {
        recording,
        event: int('Event number, from events, find or follow'),
        page: int('Only this page, by its number'),
        against: str('Compare with this recording instead of the last visit found'),
        limit: int('Maximum entries of each list, default 20', 1, 200),
      },
      run({ recording: source, event, ...o }) {
        const opened = open(source);
        return event === undefined ? followAll(store, open, opened, o) : followEvent(opened, { event, ...o });
      },
    },
  };
}
