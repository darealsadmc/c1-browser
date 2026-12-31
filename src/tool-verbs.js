// The verbs that use C1's own tools in the browser that is open: watch rules, places to stop at, and keeping the
// recording.
import { ON, inWords, parseRules, stopRule } from './rules.js';

const LOOKING = 1000; // A page only stands still while somebody shows interest, so that none is left standing.

const stopInWords = ({ name, site, script, function: f, skip }) =>
  [
    name,
    site && `on ${site}`,
    script && `in scripts with ${script}`,
    f && `inside ${f}`,
    skip > 0 && `after ${skip} times`,
  ]
    .filter(Boolean)
    .join(', ');
const shown = ({ watch, stop }) => ({
  tell: watch.map((rule, n) => ({ number: n + 1, note: inWords(rule) })),
  stops: stop.map((rule, n) => ({ number: n + 1, note: stopInWords(rule) })),
});

export function toolVerbs({ str, int }, open) {
  let interest;
  const change = async (list, edit) => {
    const control = await open();
    const rules = parseRules((await control.order('state')).rules);
    const next = { ...rules, [list]: edit(rules[list]) };
    const now = parseRules((await control.order('rules', JSON.stringify(next))).rules);
    clearInterval(interest);
    if (now.stop.length) {
      interest = setInterval(
        () =>
          open()
            .then((c) => c.order('state'))
            .catch(() => clearInterval(interest)),
        LOOKING,
      );
      interest.unref();
    }
    return shown(now);
  };
  const remove = (list) => ({
    args: ['number'],
    need: ['number'],
    acts: true,
    props: { number: int('Its number from rules') },
    run: ({ number }) =>
      change(list, (all) => {
        if (!all[number - 1]) throw new Error(`There is no number ${number}; see rules`);
        return all.filter((_, i) => i !== number - 1);
      }),
  });
  return {
    rules: {
      about: 'What C1 tells the person about, and where it stops pages, with the number of each.',
      props: {},
      acts: false,
      run: async () => shown(parseRules((await (await open()).order('state')).rules)),
    },
    tell: {
      about: 'Have C1 tell the person, with a notification, when a site does something.',
      args: ['on', 'what', 'site'],
      need: ['on', 'what'],
      acts: true,
      props: {
        on: {
          type: 'string',
          enum: Object.keys(ON),
          description: 'take is reading an API, send a request, store a cookie',
        },
        what: str('Part of the API, host or name, such as canvas'),
        site: str('Only on this host'),
      },
      run: ({ on, what, site = '' }) => change('watch', (all) => [...all, { on, what, site }]),
    },
    tell_no_more: { about: 'Remove a rule made with tell.', ...remove('watch') },
    stop_at: {
      about:
        'Stop a page right after it used an API, to see the variables of the function that did it. Say conditions, or it stops at once and often. The page stands still until continue.',
      args: ['name', 'site'],
      need: ['name'],
      acts: true,
      props: {
        name: str('Interface and member, such as Navigator.userAgent'),
        site: str('Only on this host'),
        script: str('Only in scripts whose address has this'),
        function: str('Only inside this function'),
        skip: int('Let it pass this many times first', 0),
      },
      run: (rule) => change('stop', (all) => [...all, stopRule(rule)]),
    },
    stop_no_more: { about: 'Remove a place to stop at, made with stop_at.', ...remove('stop') },
    continue: {
      about: 'Let a page go on that stands still. Its process is in the event that says so.',
      args: ['process'],
      need: ['process'],
      acts: true,
      props: { process: int('Process number') },
      run: async ({ process }) => {
        await (await open()).order('continue', process);
        return { process, note: 'It goes on' };
      },
    },
    keep: {
      about: 'Keep the recording of this browser session. Otherwise it is removed when the browser closes.',
      props: {},
      acts: true,
      run: async () => {
        const { temporary } = await (await open()).order('keep');
        return { kept: !temporary };
      },
    },
  };
}
