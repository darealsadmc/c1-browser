// The outer machine of the blind VM, written from public descriptions of real protections, not from what C1 can read:
//  - registers hold everything: values, the place in the program, the key and the handlers. An opcode is a register,
//  - an instruction can exchange two handlers, so the same number means something else a moment later,
//  - every byte is unlocked with a key that depends on all bytes before it; a jump carries the key of its target,
//  - the program is a text that is decoded sixty-four bytes at a time, and only four such pieces are kept.
import { randomFrom } from './random.js';

const PIECE = 64;
const KEPT = 4;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const ENDS_BLOCK = new Set(['jump', 'jumpfalse', 'jumptrue', 'return']);

// What a handler does with its operands. Several ways to write one operation become several handlers with numbers of
// their own.
// `reads` names the operands in the order of the first way; every build shuffles the order for each handler.
export const WAYS = {
  add: ['r[d]=r[a]+r[b]', 'r[d]=r[a]+r[b]'],
  sub: ['r[d]=r[a]-r[b]', null],
  mul: ['r[d]=r[a]*r[b]'],
  div: ['r[d]=r[a]/r[b]'],
  mod: ['r[d]=r[a]%r[b]'],
  xor: ['r[d]=r[a]^r[b]', 'r[d]=(r[a]|r[b])-(r[a]&r[b])|0', 'r[d]=(r[a]&~r[b])|(~r[a]&r[b])'],
  and: ['r[d]=r[a]&r[b]', 'r[d]=~(~r[a]|~r[b])'],
  or: ['r[d]=r[a]|r[b]', 'r[d]=(r[a]^r[b])^(r[a]&r[b])'],
  shl: ['r[d]=r[a]<<r[b]'],
  sar: ['r[d]=r[a]>>r[b]'],
  shr: ['r[d]=r[a]>>>r[b]', null],
  lt: ['r[d]=r[a]<r[b]', null],
  le: ['r[d]=r[a]<=r[b]'],
  gt: ['r[d]=r[a]>r[b]', 'r[d]=r[b]<r[a]'],
  ge: ['r[d]=r[a]>=r[b]'],
  eq: ['r[d]=r[a]===r[b]', null],
  ne: ['r[d]=r[a]!==r[b]'],
  neg: ['r[d]=-r[a]'],
  not: ['r[d]=!r[a]'],
  inv: ['r[d]=~r[a]'],
  type: ['r[d]=typeof r[a]'],
  move: ['r[d]=r[a]', 'r[d]=r[a]'],
  get: ['r[d]=r[a][r[b]]', 'r[d]=r[a][r[b]]'],
  set: ['r[a][r[b]]=r[c]'],
  push: ['r[a].push(r[b])'],
  array: ['r[d]=[]'],
  object: ['r[d]={}'],
  call: ['r[d]=r[a].apply(r[b],r[c])'],
  global: ['r[d]=$world[$text(r)]'],
  text: ['r[d]=$text(r)'],
  number: ['r[d]=$number(r)'],
  small: ['r[d]=$byte(r)'],
  word: ['r[d]=[true,false,null,undefined][$byte(r)]'],
  argument: ['r[d]=r[$ARGUMENTS][$byte(r)]'],
  local: ['r[d]=$start($place(r),$key(r),r[b])'],
  jump: ['$go(r,$place(r),$key(r))'],
  jumpfalse: ['var p=$place(r),k=$key(r);r[a]||$go(r,p,k)'],
  jumptrue: ['var p=$place(r),k=$key(r);r[a]&&$go(r,p,k)'],
  return: ['r[$RESULT]=r[a];r[$PLACE]=-1'],
  exchange: ['var t=r[d];r[d]=r[a];r[a]=t'],
};
const READS = {
  set: ['a', 'b', 'c'],
  push: ['a', 'b'],
  call: ['d', 'a', 'b', 'c'],
  local: ['d', 'b'],
  jump: [],
  jumpfalse: ['a'],
  jumptrue: ['a'],
  return: ['a'],
};
const ONE_READ = new Set(['neg', 'not', 'inv', 'type', 'move', 'exchange']);
const NO_READ = new Set(['array', 'object', 'global', 'text', 'number', 'small', 'word', 'argument']);
// These four share one handler that looks at one more byte to know which of them it is.
const SHARED = ['sub', 'shr', 'lt', 'eq'];

const readsOf = (op) => READS[op] ?? (NO_READ.has(op) ? ['d'] : ONE_READ.has(op) ? ['d', 'a'] : ['d', 'a', 'b']);

/** Everything that differs between two builds of the machine. */
function design(seed) {
  const random = randomFrom(seed);
  const numbers = random.shuffled(Array.from({ length: 256 }, (_, number) => number));
  const special = {};
  for (const name of ['PLACE', 'KEY', 'ARGUMENTS', 'RESULT']) special[name] = numbers.pop();
  const handlers = [];
  for (const [op, ways] of Object.entries(WAYS)) {
    ways.forEach((way, index) => {
      if (way)
        handlers.push({ id: `${op}.${index}`, op, way, reads: random.shuffled(readsOf(op)), number: numbers.pop() });
    });
  }
  const order = random.shuffled(SHARED);
  handlers.push({ id: 'shared', op: 'shared', order, reads: random.shuffled(['d', 'a', 'b']), number: numbers.pop() });
  return {
    random,
    numbers,
    special,
    handlers,
    alphabet: random.shuffled([...ALPHABET]).join(''),
    multiply: random.next() | 1,
    add: random.next() | 1,
    shift: 8 + random.below(12),
    pieceMultiply: random.next() | 1,
    pieceSeed: random.next(),
  };
}

const step = (machine, key, byte) => (Math.imul(key ^ byte, machine.multiply) + machine.add) | 0;

/** Writes bytes and locks each of them with the key as the machine will have it at that moment. */
function writer(machine) {
  const bytes = [];
  let key = 0;
  const byte = (plain) => {
    bytes.push((plain ^ (key >>> machine.shift)) & 255);
    key = step(machine, key, plain & 255);
  };
  const wide = (number, size) => {
    for (let index = 0; index < size; index++) byte((number >>> (8 * index)) & 255);
  };
  const text = (words) => {
    wide(words.length, 2);
    for (const letter of words) wide(letter.charCodeAt(0), 2);
  };
  const double = (number) => new Uint8Array(new Float64Array([number]).buffer).forEach(byte);
  return { bytes, byte, wide, text, double, at: () => bytes.length, setKey: (next) => (key = next) };
}

/** Puts jumps where one block runs into the next, because only a jump can bring the key of the next block. */
function blocksOf(code) {
  const blocks = [{ labels: [], code: [] }];
  for (const one of code) {
    if (one.label === undefined) {
      blocks.at(-1).code.push(one);
      continue;
    }
    if (blocks.at(-1).code.length || blocks.length === 1) {
      const last = blocks.at(-1).code.at(-1);
      if (!last || !['jump', 'return'].includes(last.op)) blocks.at(-1).code.push({ op: 'jump', to: one.label });
      blocks.push({ labels: [], code: [] });
    }
    blocks.at(-1).labels.push(one.label);
  }
  return blocks;
}

function encode(machine, functions) {
  const { random } = machine;
  const listing = [];
  const usedOps = new Set(functions.flatMap(({ code }) => code.map(({ op }) => op)));
  const starts = new Map(functions.map(({ name }) => [name, { key: random.next() | 0 }]));

  // Two passes: the first finds the places, the second writes them. Both must make the same random choices.
  const pass = (choices, places) => {
    const out = writer(machine);
    const found = new Map();
    listing.length = 0;
    for (const one of functions) encodeFunction(one, { out, found, places, choices: randomFrom(choices) });
    return { bytes: out.bytes, found };
  };

  const encodeFunction = (one, { out, found, places, choices }) => {
    const values = choices.shuffled(machine.numbers).slice(0, one.registers);
    const numberOf = new Map(machine.handlers.map((handler) => [handler.id, handler.number]));
    const blocks = blocksOf(one.code);
    const target = (label) => ({ place: places?.get(`${one.name}:${label}`) ?? 0, key: keyFor(one.name, label) });

    const write = (id, fields) => {
      const handler = machine.handlers.find((other) => other.id === id);
      const at = out.at();
      const number = numberOf.get(id);
      out.byte(number);
      const operands = {};
      for (const name of handler.reads) {
        operands[name] = fields.raw ? fields[name] : values[fields[name]];
        out.byte(operands[name]);
      }
      const row = { function: one.name, at, number, handler: id, op: fields.op, operands };
      extras(row, fields);
      row.length = out.at() - at;
      listing.push(row);
    };

    const goTo = ({ place, key }) => {
      out.wide(place, 2);
      out.wide(key, 4);
      return place;
    };
    const extras = (row, fields) => {
      if (row.handler === 'shared') out.byte(handlerOrder(machine).indexOf(fields.op));
      else if (['global', 'text'].includes(fields.op)) out.text((row.constant = fields.text));
      else if (fields.op === 'number') out.double((row.constant = fields.number));
      else if (fields.op === 'small') out.byte((row.constant = fields.number));
      else if (fields.op === 'word') out.byte([true, false, null, undefined].indexOf((row.constant = fields.word)));
      else if (fields.op === 'argument') out.byte((row.constant = fields.index));
      else if (fields.op === 'local')
        row.to = goTo({ place: places?.get(fields.name) ?? 0, key: starts.get(fields.name).key });
      else if (fields.to !== undefined) row.to = goTo(target(fields.to));
    };

    const exchange = (first, second) => {
      write('exchange.0', { op: 'exchange', raw: true, d: numberOf.get(first), a: numberOf.get(second) });
      const kept = numberOf.get(first);
      numberOf.set(first, numberOf.get(second));
      numberOf.set(second, kept);
    };
    // Only handlers that this program uses are exchanged. Exchanging idle ones would change nothing that anybody can
    // see.
    const inUse = machine.handlers.filter(({ op }) => op === 'small' || op === 'exchange' || usedOps.has(op));
    const twoOf = (handlers) => choices.shuffled(handlers.map(({ id }) => id)).slice(0, 2);

    found.set(one.name, out.at());
    out.setKey(starts.get(one.name).key);
    for (let count = 0; count < 5; count++) exchange(...twoOf(inUse));
    for (const block of blocks) {
      block.labels.forEach((label) => found.set(`${one.name}:${label}`, out.at()));
      if (block.labels.length) out.setKey(keyFor(one.name, block.labels[0]));
      let changed = [];
      for (const [index, instruction] of block.code.entries()) {
        const restOfRun = block.code.slice(index).findIndex(({ op }) => ENDS_BLOCK.has(op));
        if (!changed.length && restOfRun > 2 && choices.below(4)) {
          const soon = new Set(block.code.slice(index, index + restOfRun).map(({ op }) => op));
          const near = inUse.filter(({ op }) => soon.has(op) || op === 'small');
          changed = [twoOf(near), twoOf(near), twoOf(inUse)].filter((pair) => pair.length === 2);
          changed.forEach((pair) => exchange(...pair));
        }
        if (restOfRun === 0) {
          changed.reverse().forEach((pair) => exchange(...pair));
          changed = [];
        }
        write(...handlerFor(instruction, choices));
      }
    }
  };

  // All labels of one block share the key of the first, so the key is found through the block.
  const keys = new Map();
  for (const one of functions) {
    for (const block of blocksOf(one.code)) {
      const key = random.next() | 0;
      block.labels.forEach((label) => keys.set(`${one.name}:${label}`, key));
    }
  }
  const keyFor = (name, label) => keys.get(`${name}:${label}`);

  const handlerFor = (instruction, choices) => {
    let { op } = instruction;
    const { number } = instruction;
    if (op === 'number' && Number.isInteger(number) && number >= 0 && number < 256 && !Object.is(number, -0))
      op = 'small';
    const same = machine.handlers.filter((handler) => handler.op === op).map(({ id }) => id);
    if (SHARED.includes(op)) same.push('shared');
    return [choices.pick(same), { ...instruction, op }];
  };

  const choices = random.next();
  const { found } = pass(choices);
  const { bytes } = pass(choices, found);
  const main = functions[0].name;
  return { bytes, listing: [...listing], start: { place: found.get(main), key: starts.get(main).key } };
}

const handlerOrder = (machine) => machine.handlers.find(({ id }) => id === 'shared').order;

/** The program as a text: every piece is locked with its own stream and written with the shuffled alphabet. */
function lockPieces(machine, bytes) {
  let text = '';
  const padded = [...bytes];
  while (padded.length % PIECE) padded.push(machine.random.below(256));
  for (let piece = 0; piece * PIECE < padded.length; piece++) {
    let state = (Math.imul(piece + 1, machine.pieceMultiply) ^ machine.pieceSeed) | 0;
    for (let index = 0; index < PIECE; index++) {
      state = (Math.imul(state, 0x41c64e6d) + 12345) | 0;
      const locked = padded[piece * PIECE + index] ^ ((state >>> 16) & 255);
      text += machine.alphabet[locked >> 4] + machine.alphabet[((locked & 15) << 2) | machine.random.below(4)];
    }
  }
  return text;
}

function runtime(machine, text, start) {
  const { special } = machine;
  const names = {};
  const used = new Set(['r', 't', 'p', 'k']);
  const nameOf = (word) => {
    while (!names[word]) {
      const name =
        machine.random.pick('abcdefghijklmnopqrstuvwxyzGHJKLMNP') + machine.random.next().toString(36).slice(0, 3);
      if (!used.has(name)) names[word] = name;
      used.add(names[word]);
    }
    return names[word];
  };
  const fill = (code) => code.replace(/\$(\w+)/g, (_, word) => special[word] ?? nameOf(word));

  const handlerCode = (handler) => {
    const letters = machine.random.shuffled('efghijlmnoqsuvwxyz');
    const named = (code) => code.replace(/(?<![$\w])[abcd](?!\w)/g, (letter) => letters['abcd'.indexOf(letter)]);
    const operands = handler.reads.map((name) => `var ${name}=$byte(r);`).join('');
    if (handler.op !== 'shared') return named(`function(r){${operands}${handler.way}}`);
    const [first, second, third, fourth] = handler.order.map((op) => WAYS[op][0].slice('r[d]='.length));
    return named(`function(r){${operands}var t=$byte(r);r[d]=t<2?t?${second}:${first}:t<3?${third}:${fourth}}`);
  };

  const parts = machine.random.shuffled([
    `function $byte(r){var p=r[$PLACE]++,k=r[$KEY],t=($piece(p>>6)[p&63]^k>>>${machine.shift})&255;` +
      `r[$KEY]=Math.imul(k^t,${machine.multiply | 0})+${machine.add | 0}|0;return t}`,
    `function $piece(n){for(var i=0;i<$kept.length;i++)if($kept[i][0]===n)return $kept[i][1];` +
      `for(var o=[],s=(Math.imul(n+1,${machine.pieceMultiply | 0})^${machine.pieceSeed | 0})|0,q=n*${2 * PIECE},j=0;j<${PIECE};j++){` +
      `s=Math.imul(s,1103515245)+12345|0;` +
      `o.push((($letters.indexOf($program[q++])<<4)|($letters.indexOf($program[q++])>>2))^(s>>>16&255))}` +
      `$kept.push([n,o]);$kept.length>${KEPT}&&$kept.shift();return o}`,
    `function $place(r){return $byte(r)|$byte(r)<<8}`,
    `function $key(r){return $byte(r)|$byte(r)<<8|$byte(r)<<16|$byte(r)<<24}`,
    `function $go(r,p,k){r[$PLACE]=p;r[$KEY]=k}`,
    `function $text(r){for(var n=$place(r),o='';n--;)o+=String.fromCharCode($place(r));return o}`,
    `function $number(r){for(var o=new Uint8Array(8),i=0;i<8;i++)o[i]=$byte(r);return new Float64Array(o.buffer)[0]}`,
    `function $start(p,k,x){var r=$handlers.slice();r[$ARGUMENTS]=x;$go(r,p,k);` +
      `while(r[$PLACE]>=0)r[$byte(r)](r);return r[$RESULT]}`,
  ]);
  const handlers = machine.random
    .shuffled(machine.handlers)
    .map((handler) => `$handlers[${handler.number}]=${handlerCode(handler)};`);
  return fill(
    `(function($world){var $program=${JSON.stringify(text)},$letters=${JSON.stringify(machine.alphabet)},$kept=[],$handlers=[];\n` +
      `${parts.join('\n')}\n${handlers.join('\n')}\n` +
      `return function(){return $start(${start.place},${start.key},[].slice.call(arguments))}})(globalThis)`,
  );
}

/** Builds the machine for a program. `truth` is what an analysis has to find; nothing of it is in `code`. */
export function buildOuter(functions, seed) {
  const machine = design(seed);
  const { bytes, listing, start } = encode(machine, functions);
  const code = runtime(machine, lockPieces(machine, bytes), start);
  const handlers = machine.handlers.map(({ id, op, number, reads, order }) => ({ id, op, number, reads, order }));
  return { code, truth: { bytes, listing, start, handlers, special: machine.special } };
}
