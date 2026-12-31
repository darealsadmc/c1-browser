// The verb that makes obfuscated code readable. Part of the harness in verbs.js.
import { searchedBy } from './core.js';
import { decodersOf } from './decoders.js';
import { deobfuscate } from './deobfuscate.js';
import { parse } from './scopes.js';
import { sourceMapOf, SyncedSource } from './synced-source.js';
import { runParts, sourceOf } from './step-traces.js';
import { told, tryScript } from './try-script.js';
import { twinSaid } from './twin-answer.js';
import { twins } from './twin-run.js';
import { fromPage } from './untrusted.js';

const isExpression = (text) => {
  try {
    parse(`(${text}\n)`);
    return true;
  } catch {
    return false;
  }
};
const NAMED = { file: 'readable.js', source: 'original.js' };
/** What each count of deobfuscate() means. */
export const NAMES = {
  unpacked: 'scripts taken out of a text',
  texts: 'texts decoded',
  decoded_apart: 'texts decoded that the recording does not have',
  constants: 'constants worked out',
  parts: 'values taken out of lists and objects',
  relays: 'calls of functions that only do one operation',
  branches: 'parts that can never run',
  straightened: 'shuffled blocks brought into order',
  objects: 'objects taken apart into variables',
  unflattened: 'flattened loops opened',
  partly_unflattened: 'of them only for the beginnings that are known',
  copied: 'copies of functions, one for each state they begin with',
  removed: 'pieces nothing uses any more',
};

// For each line shown: where in the original it comes from.
const comesFrom = (line) => (line ? `${line.from}${line.isMade ? '~' : ''}` : '-');

export function deobfuscateVerbs(store, { str, int, flag, hidden, alone, resolve = (name) => ({ store, name }) }) {
  let last = null;
  const found = (name) => {
    const at = resolve(name);
    const from = sourceOf(at.store, at.name, { hidden: hidden(), alone });
    if (!from.source) throw new Error('Give RECORDING:SCRIPT, such as 12:3 or live:3, or the path of a script (.js)');
    return from;
  };
  const sourceOfScript = (name) => found(name).source();
  const open = async (name, isAlone = false) => {
    const from = found(name);
    const source = from.source();
    if (last?.name === name && last.source === source && last.isAlone === isAlone) return last.made;
    let threads = [];
    const notes = [];
    try {
      threads = await from.trace();
      notes.push(...threads.notes);
    } catch {
      // Much can be done without a run, but decoders are found by what they do.
      notes.push('its steps could not be recorded, so no decoder was looked for');
    }
    const tables = threads.flatMap((records) => [...decodersOf(records).tables.values()]);
    const made = await deobfuscate(source, { tables, decode: runParts, places: true, isAlone });
    if (made.places) made.synced = new SyncedSource(made.places);
    if (made.places && made.places.original !== source)
      notes.push('places are those in the script that was taken out of a text');
    made.notes.unshift(...notes);
    made.before = source.length;
    made.searchedBy = threads.map(searchedBy);
    last = { name, source, isAlone, made };
    return made;
  };
  return {
    deobfuscate: {
      about:
        'The code of an obfuscated script, made readable without changing what it does: encoded texts put in their places, disguised constants and conditions worked out, shuffled blocks brought back into order, and code that only served this removed or put last. The script runs once in an offline replay to learn which functions decode texts. Code that a VM runs is not in here, see vm.',
      args: ['script'],
      need: ['script'],
      props: {
        script: str(
          'RECORDING:SCRIPT, such as 12:3 or live:3, or the path of a script (.js), which is run in the V8 test program',
        ),
        only_script: flag('No other script uses its globals: unused ones go, _0x names get short'),
        after: int('Leave out this many lines, to read on', 0),
        limit: int('Maximum lines, default 400', 1, 100000),
        place: str('LINE:COLUMN in the original, both from 1, such as a recorded call: where it stands in this code'),
        places: flag('Also say for each line where in the original it comes from'),
        map: flag('Also give all places as a source map. Long; meant for --map of the command'),
      },
      async run({ script, only_script, after = 0, limit = 400, place, places, map }) {
        const { code, counts, notes, decoders, before, synced, searchedBy: by } = await open(script, !!only_script);
        if (!synced && (place || places || map)) throw new Error('The places of this script cannot be followed');
        const became = place && synced.toReadable(place);
        const lines = code.split('\n');
        const end = after + limit;
        return {
          characters_before: before,
          characters: code.length,
          done: Object.keys(NAMES).flatMap((key) => (counts[key] ? [`${counts[key]} ${NAMES[key]}`] : [])),
          ...(notes.length && { notes }),
          ...(decoders.length && { decoders: fromPage('script', { values: decoders }) }),
          ...(by.length && { decoders_by: [...new Set(by)].join('; ') }),
          total: lines.length,
          ...(became && { became: { asked: place, stands_at: became.places.slice(0, 20), is_exact: became.isExact } }),
          ...(places && { comes_from: synced.lines().slice(after, end).map(comesFrom) }),
          ...(map && { map: fromPage('script', { text: JSON.stringify(sourceMapOf(synced.places, NAMED)) }) }),
          code: fromPage('script', { text: lines.slice(after, end).join('\n') }),
          ...(lines.length > end && { more: `after: ${end}` }),
        };
      },
    },
    check_readable: {
      about:
        'Run a script and its readable form apart from everything, with the same made-up browser, and compare step by step what both ask it, give it, throw and leave in their globals. Every function that it leaves or gives away is called with a few inputs. The answer is same with how many of its functions ran at all, same only in what was compared with what nobody could look at, different with the first difference, or undecided. Quick and for any script; try_script does it with a recorded page and its real answers.',
      args: ['script'],
      need: ['script'],
      props: {
        script: str('RECORDING:SCRIPT, such as 12:3 or live:3, or the path of a script (.js)'),
        code: str('Another text to compare with the script. Default: what deobfuscate makes of it'),
        calls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Expressions that both work out afterwards, such as run(5). Their results are compared',
        },
        only_script: flag('No other script uses its globals: they are not compared'),
        seconds: int('For each of the two, default 10', 1, 120),
      },
      async run({ script, code, calls = [], only_script, seconds = 10 }) {
        const isAlone = !!only_script;
        for (const text of calls)
          if (!isExpression(text)) throw new Error('calls holds JavaScript expressions, such as run(5)');
        const original = code === undefined ? null : sourceOfScript(script);
        const made = original === null ? await open(script, isAlone) : null;
        const found = await twins(original ?? last.source, code ?? made.code, {
          calls,
          seconds,
          isAlone,
          isCounted: true,
        });
        return twinSaid(found, { isAlone });
      },
    },
    try_script: {
      about:
        'Run a recorded page again offline with other code in the place of one of its scripts, and compare every field the page then sends with the recording. Without code, the script as deobfuscate writes it is tried: it proves on the whole page that the readable code still does the same. With code, it shows what a change does. The answer is same, different or undecided. Not for code made while the page ran, such as eval.',
      args: ['script'],
      need: ['script'],
      props: {
        script: str('RECORDING:SCRIPT of a saved session made with C1, such as 12:3'),
        code: str('The whole text to run instead. Default: what deobfuscate makes of the recorded one'),
      },
      async run({ script, code }, step) {
        const at = resolve(script);
        const [, id, row] = /^(\d+):(\d+)$/.exec(at.name) ?? [];
        if (!row) throw new Error('Give RECORDING:SCRIPT of a saved session, such as 12:3');
        const text = code ?? (await open(script)).code;
        return told(await alone(() => tryScript(at.store, Number(id), Number(row), text, { step })));
      },
    },
  };
}
