// Whether a decompiled program does what its script does with inputs that nobody recorded. Both run in the V8 test
// program with the same changed inputs, and what the function of the interpreter gives is compared. An input that
// leads to code which the recording does not hold stops the program: that is counted, and says nothing.
//
// A trial finds what is wrong for one of its inputs. What is wrong only in a small range that none of them meets stays
// unseen, so an agreement is no proof.
import { peeled } from './peel.js';
import { withoutDefaults } from './program-heading.js';
import { leftBy, memoryAfter } from './recorded-result.js';
import { isNoRoom } from './run-script.js';
import { Ref } from './shadow.js';
import { takesMemory } from './takes-memory.js';
import { entryOf, placeText } from './trial-entry.js';
import { changesFor, comparedIn, isChanged, valueAt } from './trial-inputs.js';
import { leftInPage, LOOK, PAGE, pageOf, stateOf, withoutState, writtenBy } from './trial-page.js';
import { KEY, withEntry } from './trial-source.js';
import { withTurns } from './turns.js';

export const LEAST = 8; // Inputs that have to stay on the recorded ways
const MOST = 240; // Inputs
const WORK = 20_000_000; // Instructions of the VM, over all inputs. A long program still gets twice the least number
const MORE = 10; // Times what the recorded input needs
const MOST_ENTRIES = 64; // Of one list or object that are changed
const LONG = 60; // Characters of a value in a message
const MOST_UNUSED = 100; // Inputs in which only something changes that the program does not use
const LARGEST = 65535; // Of the numbers for a program that makes something as large as a value says
const MOST_AGAIN = 5; // Differences that are looked at again

const literal = (v) => {
  if (typeof v === 'string')
    return JSON.stringify(v).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  if (typeof v === 'bigint') return `${v}n`;
  return Object.is(v, -0) ? '-0' : String(v);
};
const isPlain = (v) => !(v instanceof Ref) && typeof v !== 'symbol';
const short = (text) => (text.length > LONG ? `${text.slice(0, LONG)}…` : text);

// A value as a text that is the same exactly if the values are. What was taken from the platform before the script ran
// is used, since the script can change it.
const SPELL = `const $c1spell = (() => {
  const { isArray } = Array, { isView } = ArrayBuffer, { ownKeys, getPrototypeOf } = Reflect, { stringify } = JSON;
  const [Text, is, imul, tag] = [String, Object.is, Math.imul, Function.prototype.call.bind(Object.prototype.toString)];
  const [codeAt, slice] = ['charCodeAt', 'slice'].map((name) => Function.prototype.call.bind(''[name]));
  const MOST = 100000;
  let left = MOST;
  const show = (v, open) => {
    if (--left < 0) return '…';
    if (typeof v === 'string') return stringify(v);
    if (typeof v === 'number') return is(v, -0) ? '-0' : Text(v);
    if (typeof v === 'bigint') return Text(v) + 'n';
    if (v === null || typeof v !== 'object') return typeof v === 'function' || typeof v === 'symbol' ? 'a ' + typeof v : Text(v);
    if (open.includes(v)) return 'itself ' + open.indexOf(v);
    const inside = [...open, v];
    if (isArray(v) || isView(v)) {
      let out = isArray(v) ? '[' : tag(v) + '[';
      for (let n = 0; n < v.length && left > 0; n++) out += (n ? ',' : '') + (n in v ? show(v[n], inside) : '');
      return out + ']';
    }
    const name = tag(v);
    if (name !== '[object Object]') return name;
    return '{' + ownKeys(v).filter((k) => typeof k === 'string').sort().map((k) => stringify(k) + ':' + show(v[k], inside)).join() + '}';
  };
  return (v) => {
    left = MOST;
    const text = show(v, []);
    let h = 0x811c9dc5, g = 77;
    for (let n = 0; n < text.length; n++) { h = imul(h ^ codeAt(text, n), 0x01000193); g = imul(g + codeAt(text, n), 0x5bd1e995) ^ (g >>> 13); }
    return text.length > 200 ? slice(text, 0, 200) + '… ' + text.length + ' ' + (h >>> 0) + ' ' + (g >>> 0) : text;
  };
})();`;

/** JavaScript that gives a text as one line of plain letters, which is all that the test program can print. */
const inOneLine = (text) =>
  `JSON.stringify(${text}).replace(/[^ -~]/g, (c) => '\\\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))`;
const changeText = ({ path, value, length }) =>
  `[${JSON.stringify(path.map(String))}, ${length === undefined ? literal(value) : 'undefined'}, ${length}]`;
const isInPage = ({ path }) => path[0] === PAGE;
const inPage = (all) => all.some((changes) => changes.some(isInPage));

// The script, once for each input. Each is over when the interpreter has given something. `most`: rounds and calls that
// one input may take; the first one says how many it needs. `isLeft`: the script goes on to its end instead, and what
// it gives there counts, see leavesAnswer().
const scriptFor = (source, all, { nth, loop, objects = [], page = [], isLeft }) => `${SPELL}
${LOOK}
var ${KEY} = (() => {
  const text = ${literal(source)};
  const all = [${all.map((changes) => `[${changes.map(changeText)}]`).join(',\n')}];
  const { stringify } = JSON, { is } = Object;
  const evaluate = eval, OVER = {}, held = [];
  // What the variables of the page hold that are inputs. One that has something else there is no variable of the page.
  const known = new Map([${page.map(({ path, value }) => `[${JSON.stringify(JSON.stringify(path))}, ${literal(value)}]`).join(', ')}]);
  // What the objects that came in held then: [[path, [[key, kind, text]]]].
  const contents = (n, v) => {
    for (const path of ${JSON.stringify(objects)}) {
      if (+path[0] !== n) continue;
      let holder = v;
      for (let k = 1; k < path.length; k++) holder = holder?.[path[k]];
      if (holder === null || typeof holder !== 'object') continue;
      const own = [];
      for (const key in holder) {
        const x = holder[key];
        if (own.length >= ${MOST_ENTRIES}) break;
        if (typeof x !== 'object' && typeof x !== 'function' && typeof x !== 'symbol' || x === null)
          own[own.length] = [key, x === null ? 'null' : typeof x, is(x, -0) ? '-0' : '' + x];
      }
      held[held.length] = [path, own];
    }
  };
  let steps, most, calls, runs, isIn, isOver, turned, out, changes, isTaken, before;
  const put = (holder, key, value) => { holder[key] = value; if (!is(holder[key], value)) isTaken = false; };
  const me = {
    step() { if (isOver || ++steps > most) { isOver = true; throw OVER; } },
    enter() {
      if (isIn || ++calls !== ${nth}) return false;
      isIn = true;
      if (changes.length) me.in('${PAGE}', globalThis);
      return true;
    },
    in(n, v) {
      let mine = v;
      if (${objects.length > 0}) contents(n, v);
      for (const [path, value, length] of changes) {
        if (path[0] !== '' + n) continue;
        if (length === undefined && path.length === 1) { mine = value; continue; }
        let holder = v;
        const last = length === undefined ? path.length - 1 : path.length;
        for (let k = 1; k < last; k++) holder = holder?.[path[k]];
        if (holder === null || typeof holder !== 'object') { isTaken = false; continue; }
        const was = stringify(path);
        if (known.has(was) && !is(holder[path[last]], known.get(was))) isTaken = false;
        if (length === undefined) put(holder, path[last], value); else put(holder, 'length', length);
      }
      return mine;
    },
    begin() {
      if (!isIn) return 0;
      if (++runs === ${loop}) before = $c1page.look();
      return runs;
    },
    turn(run) { if (run === ${loop}) turned = true; return run; },
    gave(run, v) {
      if (${!!isLeft} || run !== ${loop} || out || isOver) return v;
      out = turned ? ['gave', $c1spell(v), steps, $c1page.since(before)] : ['beside'];
      isOver = true;
      throw OVER;
    },
  };
  me.all = () => {
    const said = [];
    most = 1e8;
    $c1page.begin();
    for (const one of all) {
      $c1page.clear();
      [steps, calls, runs, isIn, isOver, turned, out, changes, isTaken] = [0, 0, 0, false, false, false, null, one, true];
      let error = null;
      try {
        const v = evaluate(text);
        if (${!!isLeft} && turned && !isOver) out = ['gave', $c1spell(v), steps, $c1page.since(before)];
      } catch (e) { error = e; }
      if (!said.length) most = ${MORE} * (steps + 1000);
      if (!isTaken) out = ['kept'];
      let name = 'something';
      let isFull = false;
      try { name = String(error.name); isFull = (${isNoRoom})(String(error.message)); } catch {}
      said[said.length] = out ?? (isOver ? ['endless'] : isFull ? ['memory'] : error && turned ? ['threw', name] : ['beside']);
    }
    return stringify(${objects.length ? '[said, held]' : 'said'});
  };
  return me;
})();
${inOneLine(`${KEY}.all()`)}`;

/**
 * The same for a trace of all inputs: each goes on to its end, as in a trial, and nothing is counted. `bare` is the
 * script in which only the input is changed, see withEntry(), so nothing of ours runs inside the VM. Each input has a
 * task of its own, so that what the script gives in the end belongs to it.
 */
export const scriptOfAll = ({ bare, nth }, all) => `
var ${KEY} = (() => {
  const text = ${literal(bare)};
  const all = [${all.map((changes) => `[${changes.map(changeText)}]`).join(',\n')}];
  const evaluate = eval;
  let calls, changes;
  const me = {
    enter() {
      if (++calls !== ${nth}) return false;
      ${inPage(all) ? `me.in('${PAGE}', globalThis);` : ''}
      return true;
    },
    in(n, v) {
      let mine = v;
      for (const [path, value, length] of changes) {
        if (path[0] !== '' + n) continue;
        if (length === undefined && path.length === 1) { mine = value; continue; }
        let holder = v;
        const last = length === undefined ? path.length - 1 : path.length;
        for (let k = 1; k < last; k++) holder = holder?.[path[k]];
        if (length === undefined) holder[path[last]] = value; else holder.length = length;
      }
      return mine;
    },
  };
  const ready = Promise.resolve();
  for (const one of all) ready.then(() => { calls = 0; changes = one; return evaluate(text); }).catch(() => {});
  return me;
})();`;

// The decompiled program, once for each input.
function programFor(made, lifted, entry, all, rounds) {
  const listOf = new Map(entry.objects.map(({ path, id }) => [JSON.stringify(path.map(String)), id]));
  const whole = new Set(listOf.values());
  // Without what each parameter was, or `undefined` could not be given.
  const code = withTurns(withoutDefaults(made.code, made.params), rounds);
  const { lines, args, unknown, names } = peeled({ ...made, code }, lifted.globals, { heldFrom: whole });
  if (unknown.length) return null;
  const at = new Map(entry.inputs.flatMap(({ params }, n) => params.map((name) => [name, n])));
  const given = made.params.map(({ name }, n) => (at.has(name) ? `$c1in[${at.get(name)}]` : args[n]));
  const cells = entry.inputs.flatMap(({ cells: own }, n) =>
    own.filter(([id]) => names.has(id)).map(([id, key]) => ({ id, key, n })),
  );
  const nameOf = (id) => names.get(id);
  const objects = [...names.values()].join(', ');
  // Also those entries that nobody read when it was recorded.
  const entered = cells
    .filter(({ id }) => whole.has(id))
    .map(({ id, key, n }) => {
      const [name, { value }] = [nameOf(id), entry.inputs[n]];
      // Nothing was found behind the end of a list, and to write that down would make it longer.
      const isThere = value === undefined && /^\d+$/.test(key) ? `if (!(${name}.length <= ${key})) ` : '';
      return `${isThere}${name}[${JSON.stringify(key)}] = ${literal(value)};`;
    });
  const page = names.get(pageOf(lifted.globals));
  // The page of the program is one of its objects. To look at it must not stop the program.
  const seen = lines.map((line) => line.replace(/^const (o\d+) = held\(/, 'const $1 = $c1held('));
  const inputs = all.map((changes) => {
    const values = entry.inputs.map(({ path, value }) => literal(valueAt(path, value, changes)));
    const does = changes.flatMap(({ path, length, value }) => {
      const id = listOf.get(JSON.stringify((length === undefined ? path.slice(0, -1) : path).map(String)));
      if (!names.has(id)) return [];
      if (length !== undefined) return [`${nameOf(id)}.length = ${length};`];
      return [`${nameOf(id)}[${JSON.stringify(String(path.at(-1)))}] = ${literal(value)};`];
    });
    // Other lists that hold the same value.
    const rest = cells
      .filter(({ id, n }) => !whole.has(id) && isChanged(entry.inputs[n].path, entry.inputs[n].value, changes))
      .map(({ id, key, n }) => `${nameOf(id)}[${JSON.stringify(key)}] = $c1in[${n}];`);
    const all = [...entered, ...does, ...rest].join(' ');
    return `[[${values}], ({ ${objects} }, $c1in) => { ${all} }]`;
  });
  // Without a result, what vm() gives is only what the script reads afterwards.
  const gives = lifted.runs[0].gave === undefined && !leavesAnswer(lifted) ? 'void ' : '';
  return `${SPELL}
${LOOK}
$c1page.begin();
const $c1all = [${inputs.join(',\n')}];
const $c1said = [];
for (const [$c1in, $c1change] of $c1all) {
  let $c1stopped = false;
  $c1page.clear();
  $c1said.push((() => {
    let $c1there;
    try {
      const said = (() => {
${seen.join('\n').replace('function stopped(why) {', 'function stopped(why) { $c1stopped = true;')}
function $c1held(list, ...more) { const own = held(list, ...more); $c1page.raw.set(own, list); return own; }
$c1change({ ${objects} }, $c1in);
const $c1before = $c1page.look(${page ?? ''});
const $c1gave = $c1spell(${gives}vm(${given.join(', ')}));
$c1there = $c1page.since($c1before${page ? `, ${page}` : ''});
return $c1gave;
      })();
      return $c1stopped ? ['stopped'] : ['gave', said, 0, $c1there];
    } catch (e) {
      if ($c1stopped) return ['stopped', String(e?.message)];
      if (/^went round more often/.test(e?.message)) return ['endless'];
      if ((${isNoRoom})(String(e?.message))) return ['memory'];
      return ['threw', String(e?.name), String(e?.message)];
    }
  })());
}
${inOneLine('JSON.stringify($c1said)')}`;
}

const read = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const pageText = ([, , , page]) => JSON.stringify(page ?? null);
const isEqual = (a, b) => a[0] === b[0] && a[1] === b[1] && pageText(a) === pageText(b);
const answerOf = (said) => `${said[1]} ${pageText(said)}`;
// `other`: what the other side gave. If only the page differs, that is what is told.
const textOf = ([kind, v, , page], other) =>
  kind === 'gave' && other[0] === 'gave' && other[1] === v
    ? pageDifference(page, other[3])
    : kind === 'gave'
      ? short(v)
      : kind === 'threw'
        ? `the error ${v}`
        : kind === 'endless'
          ? 'no end'
          : 'nothing';
function pageDifference(page, other) {
  const [mine, theirs] = [new Map(page), new Map(other)];
  const name = [...mine.keys(), ...theirs.keys()].find((one) => mine.get(one) !== theirs.get(one));
  return `${short(mine.get(name) ?? 'nothing new')} in the variable ${name}`;
}
// The one that is the easiest to read: few changes, and short ones.
const sizeOf = (changes) =>
  changes.length * 1000 + changes.reduce((n, c) => n + literal(c.value ?? c.length).length, 0);
export const inputText = (changes) =>
  changes
    .map(({ path, value, length }) =>
      length === undefined
        ? `${placeText(path)} = ${short(literal(value))}`
        : `${placeText(path)} with ${length} entries`,
    )
    .join('; ');

/**
 * { why, detail } if nothing could be tried. Otherwise { tried, stayed, left, beside, differs, unchanged, isEnough }:
 *   stayed     inputs with which both gave the same
 *   left       those that led the program to something nobody recorded
 *   beside     those that say nothing for another reason: the script did not reach its VM, did not end, or both failed
 *   differs    null, or { input, script, program, count, isUnused } for the smallest input with which they gave
 *              something else. `isUnused`: the program does not use what was changed there
 *   unchanged  [{ name, why, isInput }]: what no trial changed, or what was changed without an effect
 *   answers    how many different ones the script gave for those that stayed
 *   isConstant whether the script gave the recorded answer for all that stayed, which proves next to nothing
 *   isLeft     whether the end of the script was compared, and not what the interpreter gave, see leavesAnswer()
 *   largest    if there is one, no larger number was tried, because of the memory
 *   isEnough   whether at least LEAST stayed, with different answers, and with every input changed in one of them or
 *              without effect
 *   base, ways the script that was tried, { source, bare, nth, loop, most }, and for each place where the program
 *              stopped the smallest input that led there, see src/more-ways.js
 * `detail`, `differs`, `unchanged`, `base` and `ways` can hold text of the page, everything else never does.
 * `base`: the one of an earlier trial, for a recording of its script.
 * `isFoundPicked`: see entryOf(). Only what differs is tried once more like that.
 */
export async function tryNewInputs(records, lifted, made, runScript, base, isFoundPicked = !!base?.isFoundPicked) {
  const trial = prepare(records, lifted, made, base, isFoundPicked);
  if (trial.why) return trial;
  const { entry, source, names, most } = trial;
  const isLeft = leavesAnswer(lifted);
  let how = {}; // Of the last run
  const ask = async (text) => read(await runScript(text, (how = {})));
  const scriptSays = (some, more = {}) =>
    ask(
      scriptFor(source, some, {
        nth: entry.frame.nth,
        loop: entry.loop.nth,
        page: entry.inputs.filter(isInPage),
        isLeft,
        ...more,
      }),
    );
  const objects = entry.objects.map(({ path }) => path.map(String));
  if (objects.length) {
    const [, contents = []] = (await scriptSays([[]], { objects })) ?? [];
    addEntries(entry, contents, names);
  }
  const used = entry.inputs.filter(({ params, cells }) => params.length + cells.length);
  const unused = entry.inputs.filter((i) => !used.includes(i));
  const lists = entry.objects.filter((l) => l.isHeld && l.isList);
  const largest = takesMemory(made.code, source) ? LARGEST : undefined;
  const inputs = changesFor({ inputs: used, lists, compared: comparedIn(made.code), largest }, most);
  const beside = unused.length
    ? changesFor({ inputs: unused, lists: [], largest }, Math.min(most, MOST_UNUSED)).slice(1)
    : [];
  // Once more without a change at the end: what one input leaves behind must not change the next one.
  let script = await scriptSays([...inputs, ...beside, []]);
  if (!script && how.why === 'memory') return { why: 'with other inputs the script needed more memory than allowed' };
  if (!script) return { why: 'the script does not run outside of its page' };
  // Where the script did not come to an end, or not to its VM, the program has nothing to be compared with.
  const isAnswer = (n) => n === 0 || /^(gave|threw)$/.test(script[n]?.[0]);
  const asked = inputs.filter((_, n) => isAnswer(n));
  // Each round of the program is at least one step of the script, so with this limit an endless one is a fault.
  const rounds = Math.max(...script.map(([, , steps = 0]) => steps)) + 1000;
  const program = programFor(made, lifted, entry, asked, rounds);
  const answers = program && (await ask(program));
  if (!answers && how.why === 'memory') return { why: 'with other inputs the program needed more memory than allowed' };
  if (!answers) return { why: 'the program could not be run' };
  const said = inputs.map((changes) => answers[asked.indexOf(changes)] ?? ['not run']);
  const written = writtenBy(lifted, lifted.runs[0]);
  const [{ gave, end }] = lifted.runs;
  const fault = unlikeRecorded(isLeft ? end : gave, script, said[0], written);
  if (fault) return fault;
  const clean = pagesOf(script[0], said[0], written);
  for (const one of said) one[3] = clean.isCompared ? one[3] : null;
  script = script.map((one, n) => clean.script(one, said[n]));
  if (!isEqual(script[0], script.at(-1))) return { why: 'the script gives something else each time it runs' };
  const found = compare(inputs, script, said);
  let others = withoutProgram(unused, beside, script[0], script.slice(inputs.length));
  const rare = unused.filter((_, n) => others.unchanged[n].isInput).slice(0, MOST_ENTRIES);
  if (rare.length && !others.differing.length) {
    // Each of them alone, as often as it takes.
    const more = rare.flatMap((one) => changesFor({ inputs: [one], lists: [], largest }, 2 * LEAST + 1).slice(1));
    const again = ((await scriptSays([[], ...more, []])) ?? []).map((one) => clean.script(one));
    if (again.length > more.length)
      others = withoutProgram(unused, [...beside, ...more], script[0], [
        ...script.slice(inputs.length, -1),
        ...again.slice(1),
      ]);
  }
  const again = async (changes, program) => {
    const now = (await scriptSays([[], changes]))?.[1];
    return now && clean.script(now, program);
  };
  const [first, second] = [await confirmed(found.differing, again), await confirmed(others.differing, again)];
  const differs = first ?? (second && { ...second, isUnused: true });
  if (differs && !base && !isFoundPicked) {
    // `new VM(tables[n]).run(x)`: the program is the one for this table, so it is tried with run(x).
    const inside = entryOf(records, lifted, made, names, true);
    if (!inside.why && (inside.frame.code !== entry.frame.code || inside.frame.nth !== entry.frame.nth))
      return tryNewInputs(records, lifted, made, runScript, base, true);
  }
  const isConstant = found.answers.difference(new Set([answerOf(script[0])])).size === 0;
  const wasChanged = ({ path, value }) => found.stayed.some((changes) => isChanged(path, value, changes));
  const never = used.filter((one) => !wasChanged(one));
  const wasTried = ({ path, value }) => inputs.some((changes) => isChanged(path, value, changes));
  const unchanged = [
    ...entry.unchanged,
    ...never.map((one) => ({
      name: placeText(one.path),
      why: wasTried(one) ? 'every change of it left the recorded ways' : 'there were too many inputs to try it',
      isInput: true,
    })),
    ...others.unchanged,
    ...entry.others.map((path) => ({ name: placeText(path), why: 'it is no value that can be written down' })),
  ];
  return {
    tried: inputs.length - 1,
    stayed: found.stayed.length,
    left: found.left,
    beside: found.beside,
    differs,
    unchanged,
    answers: found.answers.size,
    isLeft,
    isConstant,
    largest,
    base: { source, bare: trial.bare, nth: entry.frame.nth, loop: entry.loop.nth, most, isFoundPicked },
    ways: [...found.ways.values()],
    isEnough: !differs && !isConstant && found.stayed.length >= LEAST && !unchanged.some((u) => u.isInput),
  };
}

// Whether the VM gave nothing back, and the script gave in the end what it took out of its memory, as with
// `run(); return stack.pop();`. Then the end of the script is the result that is compared.
function leavesAnswer(lifted) {
  const [run, ...more] = lifted.runs.filter((r) => !r.parent);
  if (more.length || run.gave !== undefined || run.outputs.size !== 1 || !isPlain(run.end)) return false;
  const [left] = leftBy(run, memoryAfter(lifted, run).cells);
  return run.end !== undefined && Object.is(left, run.end);
}

// { entry, source, names, most }: where the input goes in, the script with room for another one, the objects of the
// program, and how many inputs there is time for. Or { why }.
function prepare(records, lifted, made, base, isFoundPicked) {
  const [run] = lifted.runs;
  const isInPage = run.gave === undefined && writtenBy(lifted, run).size > 0 && leftInPage(lifted, run);
  if ((run.gave === undefined && !isInPage && !leavesAnswer(lifted)) || typeof run.gave === 'symbol')
    return { why: 'the function of the interpreter gives nothing back that could be compared' };
  const text = base ?? sourceOf(records, lifted);
  if (text.why) return text;
  const { names, unknown } = peeled(made, lifted.globals);
  if (unknown.length) return { why: 'the program holds something that is not in the recording' };
  const entry = entryOf(records, lifted, made, names, isFoundPicked);
  if (entry.why) return entry;
  if (base) {
    entry.frame.nth = base.nth;
    entry.loop.nth = base.loop;
    return { entry, names, most: base.most, source: base.source, bare: base.bare };
  }
  const most = Math.min(MOST, Math.max(2 * LEAST, Math.floor(WORK / (MORE * Math.max(1, lifted.cut)))));
  const { code } = entry.loop;
  const heads = [...code.heads].sort((a, b) => a - b);
  const head = heads.find((h) => lifted.dispatch.heads.has(`${code.number}:${h}`));
  try {
    return { entry, names, most, ...withEntry(text.source, { ...entry, heads, head }) };
  } catch {
    return { why: 'the script could not be read' };
  }
}
// Both have to give what was recorded with the recorded input, or a difference says nothing.
function unlikeRecorded(gave, script, program, written) {
  const recorded = isPlain(gave) ? spelled(gave) : null;
  const [first] = script;
  if (first[0] !== 'gave' || (recorded !== null && short(first[1]) !== short(recorded)))
    return { why: 'with a changed function the script does not give the recorded result again' };
  if (first[1] === program[1] && first[0] === program[0]) {
    if (!first[3] || !program[3]) return written.size ? { why: 'the page holds too much to be compared' } : null;
    if (stateOf(first[3], program[3], written)) return null;
    return { why: 'run with its lists held, the program does not leave in the page what the script does' };
  }
  return { why: 'run with its lists held, the program does not give the recorded result', detail: program[1] };
}
// What the script left in the page, without the state that its interpreter keeps there. The recorded input tells what
// that is: the script changes it and the program does not. `isCompared`: false if the page is too large.
function pagesOf(first, program, written) {
  const state = stateOf(first[3], program[3], written);
  // `mine`: what the program did with the same input. Without one it is what it did with the recorded input.
  const clean = (said, mine) => {
    const own = mine?.[0] === 'gave' ? mine[3] : program[3];
    const page = said[3] && withoutState(said[3], own, state);
    // Written on this way only, and nothing tells whether by the program or by the interpreter for itself.
    const isUnclear = page?.some(([name]) => !written.has(name) && !own?.some(([other]) => other === name));
    return isUnclear || !page ? ['unclear'] : [...said.slice(0, 3), page];
  };
  const without = (said) => [...said.slice(0, 3), null];
  return {
    isCompared: !!state,
    script: (said, mine) => (said[0] !== 'gave' ? said : state ? clean(said, mine) : without(said)),
  };
}
function compare(inputs, script, said) {
  const found = { stayed: [], left: 0, beside: 0, differing: [], answers: new Set(), ways: new Map() };
  for (let n = 1; n < inputs.length; n++) {
    const [s, p] = [script[n], said[n]];
    if (p[0] === 'stopped') {
      found.left++;
      const known = found.ways.get(p[1]);
      if (s[0] === 'gave' && !(known && sizeOf(known) <= sizeOf(inputs[n]))) found.ways.set(p[1], inputs[n]);
    } else if (p[0] === 'memory') found.beside++;
    else if (s[0] === 'gave' && isEqual(s, p)) {
      found.stayed.push(inputs[n]);
      found.answers.add(answerOf(s));
    } else if (s[0] === 'gave' || (s[0] === 'threw' && p[0] === 'gave'))
      found.differing.push({ changes: inputs[n], script: s, program: p });
    else found.beside++;
  }
  return found;
}
// Inputs that the program does not use. It gives what was recorded for each value of them, and never stops there.
function withoutProgram(unused, inputs, recorded, script) {
  const differing = [];
  const same = [];
  inputs.forEach((changes, n) => {
    if (isEqual(script[n], recorded)) same.push(changes);
    else if (script[n][0] === 'gave') differing.push({ changes, script: script[n], program: recorded });
  });
  const unchanged = unused.map(({ path, value }) => {
    const times = same.filter((changes) => isChanged(path, value, changes)).length;
    if (times >= LEAST) return { name: placeText(path), why: `changed ${times} times without effect` };
    return { name: placeText(path), why: 'the program does not use it, and it was not tried', isInput: true };
  });
  return { differing, unchanged };
}
// The smallest input with a difference that is there too in a process of its own, where no other input ran before.
async function confirmed(differing, again) {
  const all = differing.toSorted((a, b) => sizeOf(a.changes) - sizeOf(b.changes)).slice(0, MOST_AGAIN);
  for (const { changes, script, program } of all) {
    const now = await again(changes, program);
    if (now && isEqual(now, script))
      return {
        input: inputText(changes),
        script: textOf(script, program),
        program: textOf(program, script),
        count: differing.length,
      };
  }
  return null;
}
// What the script says that the objects held which came in. The recording has only what was read of them.
function addEntries(entry, contents, names) {
  const known = entry.ofProgram.union(new Set(entry.inputs.map(({ path }) => JSON.stringify(path.map(String)))));
  for (const [path, own] of contents) {
    const { id } = entry.objects.find((o) => JSON.stringify(o.path.map(String)) === JSON.stringify(path));
    for (const [key, kind, text] of own) {
      const mine = [Number(path[0]), ...path.slice(1), key];
      if (known.has(JSON.stringify(mine.map(String)))) continue;
      entry.inputs.push({ path: mine, value: VALUES[kind](text), params: [], cells: names.has(id) ? [[id, key]] : [] });
    }
  }
}
const VALUES = {
  number: Number,
  string: String,
  boolean: (text) => text === 'true',
  bigint: BigInt,
  undefined: () => undefined,
  null: () => null,
};
// The same words that SPELL has for a plain value.
const spelled = (v) => (typeof v === 'string' ? JSON.stringify(v) : literal(v));

// { source }: the text of the script with the interpreter, if it was recorded and is no text made by the script.
export function sourceOf(records, { codes, dispatch }) {
  const sources = records.filter(({ kind, fields }) => kind === 'ScriptCompiled' && typeof fields.source === 'string');
  if (!sources.length) return { why: 'the recording does not hold the text of the script' };
  const { script } = [...codes.values()].find((c) => c.number === dispatch.code) ?? {};
  // The test program writes no number to the one script it runs.
  const { fields: first } = records.find((r) => r.kind === 'FunctionCode');
  const own = sources.find(({ fields }) => (fields.script ?? first.script) === script);
  return own ? { source: own.fields.source } : { why: 'the interpreter was made out of a text by the script itself' };
}
