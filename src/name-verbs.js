// Names for functions and VM handlers that all agents and people of one store share. Part of the harness in verbs.js;
// src/name-book.js keeps them.
import { scriptAt } from './execution-verbs.js';
import { leftOut } from './held-back.js';
import { isName, LONGEST_NOTE } from './name-lines.js';
import { opcodeTable } from './operands.js';
import { innermost } from './listing-verbs.js';
import { Places } from './places.js';
import { shapesOf } from './same-handlers.js';
import { tokenize } from './tokens.js';

const LINE = /^\s*([\d:']+)\s*=\s*([^:]+?)\s*(?::\s*(.+))?$/s;
const SHOWN = 100;
const IS_SCRIPT = /\.[cm]?js$/;
const ELSEWHERE = 'Handlers named in another version of a VM stand in the answers of vm, which has to run it for that';

// `18=add: r[a] = r[b] + r[c]` -> { at, name, note }
function linesOf(list, what, form) {
  return list.map((line) => {
    const [, at, name, note] = LINE.exec(line) ?? [];
    if (at === undefined || !form.test(at)) throw new Error(`"${line}" is not ${what}`);
    if (!isName(name)) throw new Error(`"${name}" is no name: use up to 60 letters, digits, spaces and . _ $ -`);
    if (note?.length > LONGEST_NOTE) throw new Error(`What "${name}" does takes up to ${LONGEST_NOTE} letters`);
    return { at, name, note };
  });
}
const HANDLER = 'OPCODE=NAME: WHAT IT DOES, for example "18=add: r[a] = r[b] + r[c]"';
const FUNCTION = 'LINE:COLUMN=NAME: WHAT IT DOES, for example "3:120=pack body: builds the text that is sent"';

function functionAt(script, at) {
  const [line, column] = at.split(':').map(Number);
  const offset = new Places(script.source, script).offsetOf({ line, column });
  const found = offset === undefined ? undefined : innermost(tokenize(script.source), offset);
  if (!found) throw new Error(`No function of this script is at line ${line}, column ${column}`);
  return found;
}

export function nameVerbs({ str, int, open, held, traces, book, byModel, checkRefs, placesOf }) {
  const strings = (description) => ({ type: 'array', items: { type: 'string' }, description });
  const BY = str('Who you are, the same words each time, so that others can tell you apart');
  const who = (by) => {
    if (byModel && !by) throw new Error('Missing by: who you are, the same words each time');
    return (by ?? 'a person').slice(0, 60);
  };

  const everyName = () => {
    const all = book.known.all().flatMap(({ earlier, ...n }) => [n, ...earlier]);
    return new Map(all.map((n) => [String(n.number), n]));
  };

  const handlersOf = async (recording, script, lines) => {
    if (!lines.length) return [];
    const vm = await traces(script === undefined ? recording : `${recording}:${script}`);
    const own = book.interpreter(vm);
    if (!own) throw new Error('This trace does not hold the text of its script, so a name would belong to nothing');
    const table = opcodeTable(vm.explained);
    const ran = table.map((o) => String(o.opcode));
    const missing = lines.filter((l) => !ran.includes(l.at)).map((l) => l.at);
    if (missing.length) throw new Error(`Opcode ${missing.join(', ')} did not run here. These did: ${ran.join(', ')}`);
    book.keepShapes(own, shapesOf(table));
    return lines.map(({ at, ...l }) => ({ ...l, thing: { kind: 'handler', ...own, opcode: at } }));
  };
  const placesOfScript = (recording, digest) => {
    if (IS_SCRIPT.test(recording)) return undefined; // A file of its own is of no recording
    const { session } = open(recording);
    const same = session.scripts.filter((s) => book.digest(s) === digest);
    return same.length ? same.map((s) => session.placeOf(s)) : [undefined];
  };
  const functionsOf = (recording, number, lines) => {
    if (!lines.length) return [];
    if (number === undefined) throw new Error('Missing script: the number of the script these functions are in');
    const script = scriptAt(open(recording), number);
    if (typeof script.source !== 'string') throw new Error('This script has no recorded text');
    return lines.map(({ at, ...l }) => {
      const { from, to } = functionAt(script, at);
      const thing = { kind: 'function', script: book.digest(script), start: from, end: to };
      return { ...l, thing, text: script.source.slice(from, to) };
    });
  };

  return {
    name: {
      about:
        'Name functions or VM handlers, for you and all other agents. The names stand in the answers of vm and payload and as known_as beside places in code: in every recording of the script, and in other versions where the code surely does the same. ? means that nobody else has checked it.',
      args: ['recording', 'script'],
      need: ['recording'],
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        script: int('The script they are in'),
        handlers: strings(`Handlers of the VM: ${HANDLER}`),
        functions: strings(`Functions: ${FUNCTION}`),
        refs: strings('Evidence for all of them: event:90, instance:3, request:12 or live:90'),
        by: BY,
      },
      async run({ recording, script, handlers = [], functions = [], refs = [], by }) {
        const me = who(by);
        if (!handlers.length && !functions.length)
          throw new Error(`Give handlers (${HANDLER}) or functions (${FUNCTION})`);
        const seen = checkRefs(refs);
        // The numbers of the open browser are given again after it was closed, so the time belongs to them.
        const known = refs.map((ref) => (seen[ref] ? `${ref} at ${JSON.parse(seen[ref]).at}` : ref));
        const named = [
          ...functionsOf(recording, script, linesOf(functions, FUNCTION, /^\d+:\d+$/)),
          ...(await handlersOf(recording, script, linesOf(handlers, HANDLER, /^\d+(?:'\d+)?$/))),
        ];
        const from = placesOf(refs, seen);
        const placeOf = (n) => {
          const own = placesOfScript(recording, n.thing.script);
          return own && held.madeFrom([...own, ...from]);
        };
        const saved = named.map((n) => book.add({ ...n, refs: known, by: me, person: !byModel, place: placeOf(n) }));
        return {
          saved,
          note: byModel ? 'Another agent should look at them and say so with check_name' : undefined,
        };
      },
    },
    names: {
      about:
        'What people and agents named so far, on what evidence, and who checked it. Look here before you work on a VM or script that others may know.',
      args: ['recording', 'script'],
      props: {
        recording: str('Only what is in this recording: live, the number of a saved session, or a file'),
        script: int('Only in this script'),
        after: int('Leave out this many', 0),
        limit: int(`Maximum names, default ${SHOWN}`, 1, 1000),
      },
      run({ recording, script, after = 0, limit = SHOWN }) {
        if (recording === undefined && script !== undefined) throw new Error('Give recording with script');
        const isAll = recording === undefined;
        const all = isAll ? book.known.all().map((entry) => ({ entry })) : inRecording(open(recording), script);
        const out = isAll ? book.heldBack() : [];
        const nowhere = out.filter((n) => !n.place && !held.isSaved(n.script)).length;
        const rows = all.slice(after, after + limit).map(({ entry, ...where }) => ({ ...where, ...book.told(entry) }));
        return {
          total: all.length,
          items: rows,
          ...(all.length > after + limit && { more: `after: ${after + limit}` }),
          ...(!isAll && { note: ELSEWHERE }),
          ...leftOut(out.length - nowhere, nowhere),
        };
      },
    },
    check_name: {
      about:
        'Say whether a name that somebody else gave is right, after you looked at the code yourself. Not for your own names.',
      args: ['ids', 'agrees', 'why'],
      need: ['ids', 'agrees', 'why'],
      props: {
        ids: strings('Numbers of the names, from names'),
        agrees: { type: 'boolean', description: 'false when it is wrong' },
        why: { ...str('What you looked at'), minLength: 1 },
        by: BY,
      },
      run({ ids, agrees, why, by }) {
        const me = who(by);
        const all = everyName();
        for (const id of ids) {
          const n = all.get(id);
          if (!n) throw new Error(`No name ${id}; names lists them`);
          if (byModel && !n.person && n.by === me)
            throw new Error(`Name ${id} is your own; somebody else has to check it`);
        }
        for (const id of ids)
          book.check({ of: all.get(id).id, by: me, person: !byModel, agrees, why: why.slice(0, LONGEST_NOTE) });
        const now = everyName();
        return { items: ids.map((id) => book.told(now.get(id))) };
      },
    },
  };

  function inRecording(opened, number) {
    const scripts = opened.session.scripts.filter((s) => number === undefined || opened.scriptOf(s).script === number);
    if (!scripts.length) throw new Error(`No script ${number}; see scripts`);
    const handlers = book
      .knownIn(opened)
      .all()
      .filter((n) => n.kind === 'handler');
    const functions = book.functions(opened).filter((f) => scripts.includes(f.script));
    return [
      ...functions.map(({ script, places, from, entry }) => {
        const { line, column } = places.placeOf(from);
        return { script: opened.scriptOf(script).script, at: `${line}:${column}`, entry };
      }),
      ...(handlers.length ? scripts : []).flatMap((script) =>
        handlers
          .filter((n) => n.script === book.digest(script))
          .map((entry) => ({ script: opened.scriptOf(script).script, entry })),
      ),
    ];
  }
}
