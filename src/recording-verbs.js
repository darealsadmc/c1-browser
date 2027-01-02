// The questions that need the whole recording and not only the saved events. Part of the harness in verbs.js.
import { ask, QUESTIONS } from './ask.js';
import { consoleOf } from './console-list.js';
import { LEVELS } from './console-lines.js';
import { executionVerbs } from './execution-verbs.js';
import { find } from './find.js';
import { followAll, followEvent } from './follow.js';
import { listingVerbs } from './listing-verbs.js';
import { browserNow, News } from './now.js';
import { GROUPS } from './occurrences.js';
import { blind } from './opened-answers.js';
import { opener } from './opened.js';
import { LIVE } from './running.js';
import { probeVerbs } from './probe-verbs.js';
import { runDiffVerbs } from './run-diff-verbs.js';
import { sliceVerbs } from './slice-verbs.js';
import { variantVerbs } from './variant-verbs.js';

const WHERE =
  'live for the C1 browser that is open now, the number of a watched session, the name of a browsing recording, or the path of a .c1rec file or a folder of them';

export function recordingVerbs(store, options) {
  const { str, int, flag, secret, typed = false, hide = (v) => v, open = opener(store), alone, held } = options;
  const recording = str(WHERE);
  const news = new News();
  return {
    ...sliceVerbs({ str, int, open, recording }),
    ...executionVerbs({ int, open, recording }),
    ...variantVerbs({ int, open, recording }),
    ...probeVerbs({ str, int, open, recording, hide, alone, store, held }),
    ...runDiffVerbs({ int, flag, open, recording, hide }),
    ...listingVerbs({ int, flag, open, recording, typed, hide }),
    browser: {
      about:
        'The C1 browser that is open now: whether it runs and records, which pages were opened, how much each did, what failed, which stand still at a stop, and what is missing. Start here when somebody is browsing.',
      args: [],
      props: { limit: int('Maximum pages, default 20', 1, 200) },
      run: (o) => browserNow(open, o),
    },
    news: {
      about:
        'What is new in the open browser since you asked last, or since an event: pages, code, requests by host, readings by kind, cookies, messages, stops, and requests that ended meanwhile. Short; the event numbers lead on.',
      args: ['recording', 'since'],
      props: {
        recording: str(`${WHERE}. Default is live`),
        since: int('Only what came after this event. 0 is everything', 0),
        page: int('Only this page, by its number'),
        limit: int('Maximum rows of each list, default 10', 1, 200),
      },
      run: ({ recording: source = LIVE, ...o }) => news.of(open(source), o),
    },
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
    find: {
      about:
        'Every place of one recording that touched a value or name: code with line and column, API readings by name and value, requests (address, headers, bodies sent and received), messages, cookies and WASM calls, each in order of time. Forms, JSON, percent signs, base64, hex, JWTs, data addresses, gzip and digests are seen through, also inside each other. With 0 results it says what was looked for and what could not be opened. A number is only found as a whole number. To look through all sessions use search.',
      args: ['recording', 'text'],
      need: ['recording', 'text'],
      props: {
        recording,
        text: str('A value, part of one, or a name such as toDataURL'),
        kind: { type: 'string', enum: GROUPS, description: 'Only this kind of place' },
        exact: flag('Tell upper and lower case apart'),
        bytes: flag('The text is bytes in hex, such as 0061736d. Then nothing that was packed is seen through'),
        page: int('Only this page, by its number'),
        limit: int('Maximum rows of each kind, default 10', 1, 200),
      },
      run: ({ recording: source, ...o }) => find(open(source), o, secret),
    },
    console: {
      about:
        'What pages, frames and workers wrote to the console, and errors and rejections nobody caught, in order of time: level, text, how often, and the line that wrote it. Objects are shown as they were then; what only code of the page could tell is named and not read. value gives one argument of a line whole, why what led to it.',
      args: ['recording', 'level', 'text'],
      need: ['recording'],
      props: {
        recording,
        level: {
          type: 'string',
          enum: LEVELS,
          description:
            'Only this level. error also has failed asserts, uncaught errors and rejections; gap is lines that were only counted',
        },
        text: { ...str('Only lines with this text'), minLength: 1 },
        script: { ...str('Only lines written by a script with this in its address'), minLength: 1 },
        page: int('Only this page, by its number'),
        after: int('Continue after this event', 0),
        limit: int('Maximum lines, default 50', 1, 500),
      },
      run: ({ recording: source, ...o }) => consoleOf(open(source), o),
    },
    blind_spots: {
      about:
        'What a recording cannot tell, so that "it is not there" is no proof: calls that were only counted, values of which only the beginning is kept, lost records, WebAssembly calls without values, what had to make room, sites left out. Ask it before you say that a page never did something.',
      args: ['recording', 'page'],
      need: ['recording'],
      props: { recording, page: int('Only this page, by its number') },
      run: ({ recording: source, ...o }) => blind(open(source), o),
    },
    ask: {
      about:
        'Ask one recording. first: the earliest record that holds a text, whether it came from an API, a server, a message or a WASM module, and why. readers: which functions used an API, and which code only names it. between: everything that happened from one event or millisecond to another.',
      args: ['recording', 'question', 'text'],
      need: ['recording', 'question'],
      props: {
        recording,
        question: { type: 'string', enum: Object.keys(QUESTIONS), description: 'first, readers or between' },
        text: str('For first a value or part of one, for readers the name of an API or part of it'),
        exact: flag('Tell upper and lower case apart'),
        bytes: flag('For first: the text is bytes in hex'),
        from: int('For between: an event'),
        to: int('For between: the other event'),
        from_ms: int('Instead of from: milliseconds since the start', 0),
        to_ms: int('Instead of to: milliseconds since the start', 0),
        page: int('Only this page, by its number'),
        limit: int('Maximum rows of each list, default 10, for between 50', 1, 500),
      },
      run: ({ recording: source, ...o }) => ask(open(source), o, secret),
    },
  };
}
