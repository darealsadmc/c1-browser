// Names known hashes, ciphers and generators in decompiled code, by their constants and by what is done with them.
//
// How sure an answer is:
//   strong     the recorded run calculated it: a whole block, or some rounds of one without blocks, gave every word
//              that the standard gives on the way, so each constant, turn and order was compared by what it does.
//              `notCompared` names what stands around it. Of a table every entry was read and is right. See
//              src/algorithm-runs.js
//   likely     most of its signs are there. `missing` names what was not seen, `changed` a constant that is close to
//              the right one, `notCompared` what nobody can say yet. A changed copy can look like this
//   possible   only a sign that other code can have as well
import { FAMILIES, KNOWN, TABLES, tableNamed, valuesOf } from './algorithm-list.js';
import { compareRun } from './algorithm-runs.js';
import { isNum } from './flow.js';
import { same, walk } from './formula.js';
import { withHeld } from './held-values.js';

const str = JSON.stringify;
const u32 = (n) => n >>> 0;
const hex = (n) => (n > 255 ? `0x${n.toString(16)}` : String(n));

const WORD = 32; // Bits
const NEEDED = 8; // Entries of a table that have to be right

const WRONG = 0.25; // Part of a table that may be wrong for it to be a changed copy

// Tables that the program read from: [{ name, sure, found, missing, changed, object }]
export function tablesIn(initial) {
  const lists = new Map();
  for (const [place, v] of initial.cells) {
    const [, id, key] = /^(\d+)\.(\d+)$/.exec(place) ?? [];
    if (id === undefined || !Number.isInteger(v)) continue;
    if (!lists.has(id)) lists.set(id, []);
    lists.get(id).push([Number(key), u32(v)]);
  }
  const out = [];
  for (const [id, entries] of lists) {
    if (entries.length < NEEDED) continue;
    for (const table of TABLES) {
      const values = valuesOf(table);
      // The table of SHA-256 is the beginning of one of SHA-512, which is read to its end in every run.
      if (out.some((o) => o.object === Number(id) && o.name === 'SHA-256')) break;
      const wrong = entries.filter(([n, v]) => values[n] !== v);
      const right = entries.length - wrong.length;
      if (right < NEEDED || wrong.length > entries.length * WRONG || entries.some(([n]) => n >= values.length))
        continue;
      const read = `${entries.length} of ${values.length} entries read, ${wrong.length ? right : 'all'} of them right`;
      const changed = wrong.map(([n, v]) => ({ entry: n, expected: hex(values[n]), is: hex(v) }));
      const unread = values.length - entries.length;
      const sure = wrong.length || unread ? 'likely' : 'strong';
      const open = unread && { notCompared: [`${unread} of its entries, which were not read`] };
      out.push({ name: table.name, sure, found: [read], missing: [], changed, ...open, object: Number(id) });
    }
  }
  return out;
}

// Lists that can be distances for turning a word: Map place -> number, with at least four small numbers. The program
// found them, or it fills them entry by entry.
function distancesIn(functions, initial) {
  const lists = new Map();
  const add = (id, key, v) => {
    if (!lists.has(id)) lists.set(id, new Map());
    lists.get(id).set(Number(key), v);
  };
  for (const [place, v] of initial?.cells ?? []) {
    const [, id, key] = /^(\d+)\.(\d+)$/.exec(place) ?? [];
    if (id !== undefined) add(id, key, v);
  }
  for (const [n, { blocks }] of functions.entries()) {
    for (const { to, f } of blocks.flatMap((b) => b.body)) {
      if (to?.[0] === 'cell' && isNum(to[2])) add(`${n} ${str(to[1])}`, to[2][1], isNum(f) ? f[1] : null);
    }
  }
  const isDistance = (v) => Number.isInteger(v) && v > 0 && v < WORD;
  return [...lists.values()].filter((list) => list.size >= 4 && [...list.values()].every(isDistance));
}

// Constants that nobody has by accident. Without one of them it is not looked what each register holds. `x + c` can be
// written as `x - (-c)`.
const NUMBERS = KNOWN.flatMap((k) => [...k.needs, ...(k.any ?? []).flat()])
  .flatMap((need) => (need.either ?? [need]).flat())
  .filter((n) => typeof n === 'number');
const RARE = new Set(
  [...FAMILIES.flatMap((f) => f.start), ...NUMBERS].filter((n) => n > 0xff).flatMap((n) => [n, u32(-n)]),
);
function isWorthIt({ blocks, given }) {
  // Also as a text, which becomes a number later.
  const isRareOne = (v) => (typeof v === 'number' || typeof v === 'string') && RARE.has(u32(Number(v)));
  if ([...given.values()].some(isRareOne)) return true;
  return blocks.some((b) => b.body.some((s) => [...walk(s.f)].some((g) => g[0] === 'num' && isRareOne(g[1]))));
}

// What the formulas of one function do with constants. `at`: the address where a constant was used first.
function usesIn(whole, given, isWorthIt) {
  const known = isWorthIt ? withHeld(whole, given) : null;
  const blocks = known?.blocks ?? whole;
  const statements = blocks.flatMap((b) => b.body);
  // A register that only ever holds one number is that number.
  const held = new Map();
  for (const s of statements) {
    const key = str(s.to);
    if (!held.has(key)) held.set(key, s.f);
    else if (!same(held.get(key), s.f)) held.set(key, null);
  }
  const valueOf = (f) => {
    const g = isNum(f) ? f : held.get(str(f));
    return g && isNum(g) && Number.isInteger(g[1]) ? u32(g[1]) : undefined;
  };
  const seen = new Map(); // "constant", "operator constant" or "operator" -> address
  const addresses = new Map(); // The same with all addresses
  const note = (key, pc) => {
    if (!seen.has(key)) seen.set(key, pc);
    if (!addresses.has(key)) addresses.set(key, new Set());
    addresses.get(key).add(pc);
  };
  const look = (f, pc) => {
    for (const g of walk(f)) {
      const n = isNum(g) ? valueOf(g) : undefined;
      if (n !== undefined) note(`${n}`, pc);
      const [op, a, b] = operation(g);
      if (!op) continue;
      note(op, pc);
      for (const [x, isLeft] of [
        [a, true],
        [b, false],
      ]) {
        const by = x && valueOf(x);
        // `x >>> -7` is `x >>> 25`.
        const v = by !== undefined && /^(<<|>>>)$/.test(op) ? by % WORD : by;
        // 1 << n and n - 5 are not n << 1 and 5 - n.
        if (v !== undefined && !(isLeft && /^(<<|>>|-|%)/.test(op))) note(`${op} ${v}`, pc);
        if (v !== undefined && op === '-' && !isLeft) note(`+ ${u32(-v)}`, pc);
      }
    }
  };
  const ending = (end, pc) => {
    if (end.test) [look(end.test, pc), ending(end.yes, pc), ending(end.no, pc)];
    if (end.returns) look(end.returns, pc);
  };
  for (const b of blocks) {
    for (const s of b.body) [look(s.f, s.pc), look(s.to, s.pc)];
    ending(b.end, b.pc);
  }
  return { seen, addresses, orders: known?.orders ?? ordersIn(blocks, valueOf), ...turnsIn(blocks, { seen, valueOf }) };
}

// Turning a word to the left by n is `x << n | x >>> 32 - n`. Adds "turn n" to what was seen, and gives
// { turned: the distances of whole turns in one formula, isByVariable: whether some distance is no constant }.
function turnsIn(blocks, { seen, valueOf }) {
  for (const [key, pc] of [...seen]) {
    const n = Number(/^<< (\d+)$/.exec(key)?.[1]);
    if (n > 0 && n < WORD && seen.has(`>>> ${WORD - n}`)) seen.set(`turn ${n}`, pc);
  }
  const turned = new Set();
  const byVariable = new Set();
  for (const s of blocks.flatMap((b) => b.body)) {
    for (const g of walk(s.f)) {
      const [op, x, by] = operation(g);
      if (/^(<<|>>>)$/.test(op) && valueOf(by) === undefined) byVariable.add(op);
      if (!/^[|^+]$/.test(op)) continue;
      const halves = [x, by].map(operation);
      const left = halves.find(([o]) => o === '<<');
      const right = halves.find(([o]) => o === '>>>');
      if (!left || !right || !same(left[1], right[1])) continue;
      const n = valueOf(left[2]) % WORD;
      if (n > 0 && (n + valueOf(right[2])) % WORD === 0) turned.add(n);
    }
  }
  return { turned, isByVariable: byVariable.size === 2 };
}
// Math.imul(a, b) and a * b are one operation here, and >> is as good as >>> for a shape.
function operation(g) {
  if (g[0] === 'invoke' && g[1][0] === 'cell') {
    const name = g[1][2][1];
    return name === 'imul' ? ['*', g[3], g[4]] : name === 'charCodeAt' ? [name] : [];
  }
  if (g[0] === 'call') return g[1] === 'imul' ? ['*', g[3], g[4]] : [g[1]];
  if (g[0] === 'char') return ['charCodeAt'];
  if (g[0] === 'imul') return ['*', g[1], g[2]];
  if (g[0] === '>>') return ['>>>', g[1], g[2]];
  return /^\W+$/.test(g[0]) && g.length === 3 ? g : [];
}
// Whether the value that is multiplied was just mixed with ^ or the other way round, also over several statements.
function ordersIn(blocks, valueOf) {
  const orders = new Set();
  const bare = (f) =>
    (f[0] === '|' && valueOf(f[2]) === 0) || (f[0] === '>>>' && valueOf(f[2]) === 0) ? bare(f[1]) : f;
  for (const b of blocks) {
    const last = new Map();
    const from = (f) => bare(last.get(str(bare(f))) ?? bare(f));
    const isTimes = (f) => {
      const [op, x, y] = operation(f);
      if (op === '*') return [x, y].find((a) => a && valueOf(a) === undefined) ?? null;
      // h + (h << 1) + (h << 4) ...
      const shifted = op === '+' ? [...walk(f)].filter((g) => g[0] === '<<') : [];
      return shifted.length >= 4 ? shifted[0][1] : null;
    };
    for (const s of b.body) {
      for (const g of walk(s.f)) {
        const times = isTimes(g);
        if (times && from(times)[0] === '^') orders.add('^*');
        if (g[0] === '^' && g.slice(1).some((a) => isTimes(from(a)))) orders.add('*^');
      }
      last.set(str(s.to), s.f);
    }
  }
  return orders;
}

// ---- Hashes that begin with the same numbers

const constantsOf = ({ seen }) =>
  [...seen.keys()]
    .filter((k) => /^\d+$/.test(k))
    .map(Number)
    .filter((n) => n > 0xffff);
// A constant that somebody changed is still close to the right one: a few bits, or one byte.
function changedFrom(expected, constants) {
  const difference = (x) => u32(x ^ expected);
  const bits = (x) => x.toString(2).replaceAll('0', '').length;
  const isClose = (x) => bits(x) <= 4 || [0, 8, 16, 24].some((n) => u32(x & ~(255 << n)) === 0);
  return constants.find((x) => x !== expected && isClose(difference(x))) ?? null;
}
const FAMILY_CONSTANTS = new Set([
  ...FAMILIES.flatMap((f) => [...f.start, ...f.members.flatMap((m) => m.all)]),
  ...NUMBERS,
]);

// Which hash a function belongs to that has the start values of a family. The numbers of the rounds can stand in
// another
// function or in a list, but not in one that has start values of its own: that one has its rounds for itself.
function familyOf(family, use, used, { tables, listed, distances }) {
  const { start, least = Math.ceil(start.length / 2), members } = family;
  const own = new Set(constantsOf(use));
  const hasStart = (constants) => start.filter((n) => constants.has(n)).length >= least;
  if (!hasStart(own)) return null;
  const others = used.filter((u) => !hasStart(new Set(constantsOf(u))));
  const pool = new Set([...own, ...listed, ...others.flatMap(constantsOf)]);
  const strange = [...pool].filter((n) => !FAMILY_CONSTANTS.has(n));
  const places = [use, ...others];
  const inTable = (m) => tables.find((t) => t.name === m.table || t.name.startsWith(`${m.table},`));

  const looked = members.map((member) => {
    const { all, table, uses = [] } = member;
    const values = table ? valuesOf(tableNamed(table)) : [];
    const read = table && inTable(member);
    const inCode = read ? [] : values.filter((n) => pool.has(n));
    const isInCode = inCode.length >= NEEDED;
    const wanted = [...start, ...all, ...(isInCode ? values : [])];
    const lost = wanted.filter((n) => !pool.has(n));
    const changed = lost.flatMap((n) => {
      const is = changedFrom(n, strange);
      return is === null ? [] : [{ expected: hex(n), is: hex(is) }];
    });
    const unseen = uses.filter((u) => !places.some((p) => p.seen.has(u.join(' '))));
    const turn = turnsOf(member, { use, places, distances });
    const missing = [
      ...lost.map(hex),
      ...(table && !read && !isInCode ? ['its table'] : []),
      ...unseen.map((u) => u.join(' ')),
      ...turn.missing,
    ];
    // What speaks for this one and not only for the family, and what speaks against it.
    const signs = [
      ...all.filter((n) => pool.has(n) || changedFrom(n, strange) !== null),
      ...(read || isInCode ? [table] : []),
    ];
    const against = members.flatMap((m) => m.all).filter((n) => own.has(n) && !all.includes(n)).length;
    const isWhole = !missing.length && !read?.changed.length && !turn.changed.length;
    return {
      name: member.name,
      isWhole,
      against,
      signs,
      missing,
      changed: [...changed, ...(read?.changed ?? []), ...turn.changed],
      hasUses: uses.length + turn.count > 0 && !unseen.length && !turn.missing.length,
    };
  });
  return { ...chosen(looked), places };
}
// Whole bytes are turned to change their order, which says nothing about a hash.
const SWAPS = new Set([8, 16, 24]);
// What the turns of a program say about one member: { count: its distances, missing, changed }. A distance can stand in
// the code or in a list, and there in a certain order.
function turnsOf({ turns = [], orders = [] }, { use, places, distances }) {
  if (!turns.length) return { count: 0, missing: [], changed: [] };
  const lists = places.some((p) => p.isByVariable) ? distances : [];
  const inOrder = lists.filter((l) => orders.some((order) => [...l].every(([k, n]) => n === order[k])));
  const isIn = (some, n) =>
    places.some((p) => p.seen.has(`turn ${n}`)) || some.some((l) => [...l.values()].includes(n));
  const lost = turns.filter((n) => !isIn(lists, n));
  const isShuffled = orders.length > 0 && !lost.length && !turns.every((n) => isIn(inOrder, n));
  const other = [...use.turned].filter((n) => !turns.includes(n) && !SWAPS.has(n));
  const said = (n) => (n === undefined ? 'no such turn' : `turn by ${n}`);
  return {
    count: turns.length,
    missing: [...lost.map(said), ...(isShuffled ? ['the order of its turns'] : [])],
    changed: other.map((n, k) => ({ expected: said(lost[k]), is: said(n) })),
  };
}
// One member, or all that the same signs speak for.
function chosen(looked) {
  const possible = looked.filter((m) => !m.against);
  const contains = (a, b) => a !== b && a.signs.length > b.signs.length && b.signs.every((n) => a.signs.includes(n));
  const whole = possible.filter((m) => m.isWhole);
  const largest = whole.filter((m) => !whole.some((x) => contains(x, m)));
  if (largest.length === 1 && (largest[0].signs.length || largest[0].hasUses)) return { ...largest[0], sure: 'strong' };
  const list = largest.length ? largest : possible.length ? possible : looked;
  const best = list.filter((m) => !list.some((x) => contains(x, m)));
  const most = Math.max(...best.map((m) => m.signs.length));
  const tied = best.filter((m) => m.signs.length === most);
  if (tied.length === 1) return { ...tied[0], sure: 'likely' };
  const names = tied.map((m) => m.name);
  // Only what is missing for all of them can be named.
  const missing = tied[0].missing.filter((x) => tied.every((m) => m.missing.includes(x)));
  return { name: `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`, sure: 'likely', missing, changed: [] };
}

// What the recorded runs of some functions hold together, in the form of compareRun().
function joined(places) {
  const values = new Set();
  const lines = new Map();
  const withConstant = new Map();
  for (const [n, { numbers, addresses }] of places.entries()) {
    const run = numbers?.();
    if (!run) continue;
    for (const v of run.values) values.add(v);
    for (const [pc, times] of run.lines) lines.set(`${n} ${pc}`, times);
    for (const [key, pcs] of addresses) {
      if (!withConstant.has(key)) withConstant.set(key, new Set());
      for (const pc of pcs) withConstant.get(key).add(`${n} ${pc}`);
    }
  }
  return { values, lines, withConstant };
}
// What a recorded run says about something that was found by its signs. `names`: what it can be, `places`: the
// functions it can stand in.
function settled(found, names, places) {
  const run = joined(places);
  const looked = names.map((name) => ({ name, ...compareRun(name, run) }));
  const whole = looked.find((x) => x.compared);
  if (whole) return { ...found, ...whole, sure: 'strong', missing: [] };
  if (found.sure !== 'strong' && found.sure !== 'likely') return found;
  const { notCompared } = looked.find((x) => x.name === found.name) ?? looked[0];
  return { ...found, sure: 'likely', notCompared };
}

// `functions`: [{ name, blocks, numbers: () => numbersOf() of its recorded run, if there is one,
// given: Map of a place -> the number or text that it held when the function began }],
// `initial`: what the program found.
// [{ name, sure, found, missing: what was not seen, changed: [{ expected, is }], compared, notCompared, pc, in }]
export function algorithmsIn(functions, initial) {
  const tables = initial ? tablesIn(initial) : [];
  const listed = initial
    ? [...initial.cells.values()].filter((v) => Number.isInteger(v) && u32(v) > 0xffff).map(u32)
    : [];
  const distances = distancesIn(functions, initial);
  const out = [];
  const written = new Set(functions.flatMap(({ blocks }) => blocks.flatMap((b) => b.body.map((s) => str(s.to)))));
  const read = functions.map(({ given = [], ...f }) => ({
    ...f,
    given: new Map([...given].filter(([place]) => !written.has(place))),
  }));
  // The rounds of a hash can stand in another function than its first numbers.
  const isWorth = read.some(isWorthIt);
  const used = read.map(({ name: inside, blocks, numbers, given }) => ({
    inside,
    numbers,
    ...usesIn(blocks, given, isWorth),
  }));
  const taken = new Set();
  for (const use of used) {
    for (const family of FAMILIES) {
      const found = familyOf(family, use, used, { tables, listed, distances });
      if (!found) continue;
      const here = family.start.filter((n) => use.seen.has(String(n)));
      const pc = Math.min(...here.map((n) => use.seen.get(String(n))));
      const { name, sure, missing, changed, places } = found;
      const signs = { name, sure, found: here.map(hex), missing, changed, pc, in: use.inside };
      const names = family.members.map((m) => m.name).toSorted((a, b) => (b === name) - (a === name));
      out.push(settled(signs, names, places));
      for (const t of tables) if (name.startsWith(t.name.split(',')[0])) taken.add(t);
      break;
    }
    const singles = singlesIn(use).map((a) => {
      const alone = settled(a, [a.name], [use]);
      if (alone.sure === 'strong' || used.length === 1) return alone;
      // The final mix of a hash can be a function of its own.
      const everywhere = settled(a, [a.name], used);
      return everywhere.sure === 'strong' ? everywhere : alone;
    });
    out.push(
      ...bothOrders(singles.filter((a) => a.sure)).filter((a) => !out.some((o) => o.in === a.in && o.name === a.name)),
    );
  }
  const label = (name) => (/ table|S-box/.test(name) ? name : `${name} table`);
  return [...best(out), ...tables.filter((t) => !taken.has(t)).map((t) => ({ ...t, name: label(t.name) }))];
}
// A loop that was written out several times mixes and multiplies in turns, which is right for both.
function bothOrders(found) {
  const [a, b] = ['FNV-1a, 32 bit', 'FNV-1, 32 bit'].map((name) => found.find((f) => f.name === name));
  if (!a || !b) return found;
  if (a.sure !== b.sure) return found.filter((f) => f !== (a.sure === 'strong' ? b : a));
  return found.filter((f) => f !== b).map((f) => (f === a ? { ...a, name: 'FNV-1a or FNV-1, 32 bit' } : f));
}
// Algorithms that share no start values with others.
function singlesIn({ inside, seen, orders }) {
  const out = [];
  const constants = constantsOf({ seen }).filter((n) => !FAMILY_CONSTANTS.has(n));
  const placeOf = (need) => {
    if (need.either) return need.either.map(placeOf).find((x) => x) ?? null;
    const key = Array.isArray(need) ? need.join(' ') : String(need);
    return seen.has(key) ? { key, pc: seen.get(key), need } : null;
  };
  const textOf = (need) =>
    need.either
      ? textOf(need.either[0])
      : [need]
          .flat()
          .map((x) => (typeof x === 'number' ? hex(x) : x))
          .join(' ');
  for (const known of KNOWN) {
    const spellings = (known.any ?? [[]]).map((more) => [...known.needs, ...more]);
    const tried = spellings.map((needs) => ({ needs, found: needs.map(placeOf).filter(Boolean) }));
    const share = (t) => t.found.length / t.needs.length;
    const [{ needs, found }] = tried.sort((a, b) => share(b) - share(a));
    const lost = needs.filter((need) => !placeOf(need));
    const isOrdered = !known.order || orders.has(known.order.join(''));
    const sure = known.not?.some(placeOf) ? null : judge({ known, found, missing: lost.length, isOrdered });
    // Written in a way that nobody knows here, or with other code around it, only its run can tell. So it is looked for
    // as soon as one of its numbers is there. But FNV-1 gives what FNV-1a makes of the same text behind a zero.
    const isOther = !isOrdered && orders.size > 0;
    const own = sure || known.weak || isOther ? [] : rareOf(known).filter((n) => seen.has(String(n)));
    if (!sure && !own.length) continue;
    if (!sure) {
      const pc = Math.min(...own.map((n) => seen.get(String(n))));
      out.push({ name: known.name, sure, found: own.map(hex), missing: [], changed: [], pc, in: inside });
      continue;
    }
    const changed = lost.flatMap((need) => {
      const expected = Array.isArray(need) ? need[1] : need;
      const is = expected > 0xffff ? changedFrom(expected, constants) : null;
      return is === null ? [] : [{ expected: hex(expected), is: hex(is) }];
    });
    out.push({
      name: known.name,
      sure,
      found: found.map(({ key }) => key.replace(/\d+$/, (n) => hex(Number(n)))),
      missing: [...lost.map(textOf), ...(isOrdered ? [] : [`${known.order[0]} before ${known.order[1]}`])],
      changed,
      pc: Math.min(...found.map((f) => f.pc)),
      in: inside,
    });
  }
  return out;
}
const rareOf = ({ needs, any = [] }) =>
  [...needs, ...any.flat()]
    .flatMap((need) => (need.either ?? [need]).flat())
    .filter((n) => typeof n === 'number' && n > 0xffff);
const isRare = ({ need }) => {
  const n = Array.isArray(need) ? need[1] : need;
  return typeof n === 'number' && n > 0xffff;
};
function judge({ known, found, missing, isOrdered }) {
  const rare = found.filter((f) => isRare(f) || f.need.either).length;
  if (!missing && isOrdered) return known.weak ? 'possible' : 'strong';
  if (known.weak) return null;
  // The other order of the same two steps is another algorithm, which has an entry of its own.
  if (known.order && !isOrdered) return null;
  if (rare >= 2) return 'likely';
  return rare === 1 && missing <= 1 ? 'possible' : null;
}
// One place in a function has one name: the surest, and only what is as sure as that. All signs are more than some.
function best(list) {
  const rankOf = ({ sure, missing, changed }) => {
    if (sure === 'likely') return missing.length || changed.length ? 1 : 2;
    return sure === 'strong' ? 3 : 0;
  };
  const isBetter = (b, a) => b.in === a.in && rankOf(b) > rankOf(a);
  return list.filter((a) => !list.some((b) => isBetter(b, a) && a.found.some((f) => b.found.includes(f))));
}
