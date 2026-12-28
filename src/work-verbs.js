// The verbs for deep work on recordings: two of them side by side, and which code ran.
import { Code } from './coverage.js';
import { separate } from './comments.js';
import { compareSites } from './compare-sites.js';

export function workVerbs({ str, int, flag, open, sessionOf, store, typed }) {
  const which = str('live, a saved session, or any other recording');
  return {
    compare: {
      about:
        'Put two recordings side by side: what one reads, asks for, stores and runs that the other does not, which readings gave other values, and which scripts changed. For the same site on two days, or two sites. diff is for the fields of requests in captures.',
      args: ['a', 'b'],
      need: ['a', 'b'],
      props: {
        a: which,
        b: which,
        page_a: int('Only this page of a, by its number'),
        page_b: int('Only this page of b'),
        limit: int('Maximum rows of each list, default 25', 1, 200),
      },
      run: ({ a, b, ...o }) => compareSites(open(a), open(b), o),
    },
    code: {
      about:
        'Which functions of a session ran, how often, and which never did, for one made by capture or replay with functions. Without script: all scripts. With script: its functions. With function: that function laid out to be read, and its parts that never ran.',
      args: ['id', 'script', 'function'],
      need: ['id'],
      props: {
        id: int('Instance id'),
        script: int('Script number'),
        function: int('Function number'),
        show: {
          type: 'string',
          enum: ['ran', 'never', 'all'],
          description: 'Which functions, default ran, those that ran most often first',
        },
        after: int('Continue after this many', 0),
        limit: int('Maximum rows', 1, 500),
        raw: flag('The function exactly as it is in the script'),
      },
      run({ id, script, function: fn, ...o }) {
        const code = new Code(store, sessionOf(id));
        if (script === undefined) return code.list(o);
        if (fn === undefined) return code.functions(script, o);
        return code.read(script, fn, o, typed && !o.raw ? separate : undefined);
      },
    },
  };
}
