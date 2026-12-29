// Which calls packed the fields of a request. Each field is followed back by itself: a call belongs to it only when
// what the call gave is that field, or stands in it, or is what a later call of the field was given. What nobody was
// seen making is said, with its place. What the browser itself gave, such as the picture of a canvas, was packed by no
// call: the way back ends at that reading.
import { fromBase64, plainBase64 } from './byte-text.js';
import { Buffer } from './platform.js';
import { judged, measured } from './proven-text.js';
import { spelled } from './sent.js';
import { leaves, textOf } from './unwrap.js';

const LEAST = 16; // Letters or bytes. Anything shorter is somewhere by accident
const LEAST_GAP = 8; // Random bytes in front of encrypted ones are at least so many
const MOST_STEPS = 100; // Of one field
const MOST_FIELDS = 200;
const isPlain = (how) => how === 'JSON' || how === 'form';

// Bytes as letters, one for each, so that a part of them can be found. A text stays as it is.
const lettersOf = (value) => (typeof value === 'string' ? value : Buffer.from(value).toString('latin1'));

// No text, but bytes, also when a script keeps them in a string. What is spelled as base64 then is not that text.
const holdsBytes = (v) =>
  typeof v === 'string' ? /[\x80-\xff]/.test(v) && !/[^\0-\xff]/.test(v) : textOf(v) === undefined;

// One way in which something can have come out of a call: as it is, or as what its base64 holds, because a script can
// have its own code for that.
class Form {
  pieces = []; // { from, to }, what came out of calls when it was not the whole
  isMade = false;
  constructor(value) {
    this.letters = lettersOf(value);
    this.isBytes = holdsBytes(value);
    const whole = spelled(value);
    this.whole = new Set([whole, plainBase64(whole)]);
  }
  takes(output) {
    if (this.isMade) return false;
    // Bytes and their base64 have the same spelling, but it is the call for the base64 that made the text.
    if (this.isBytes === output.isBytes && this.whole.has(output.spelled)) {
      this.isMade = true;
      return true;
    }
    const from = output.letters.length < LEAST ? -1 : this.letters.indexOf(output.letters);
    const to = from + output.letters.length;
    if (from < 0 || this.pieces.some((p) => p.from < to && from < p.to)) return false;
    this.pieces.push({ from, to });
    return true;
  }
  // The stretches that nothing seen here made: [{ from, to }]
  gaps() {
    const out = [];
    let at = 0;
    for (const { from, to } of [...this.pieces].sort((a, b) => a.from - b.from)) {
      if (from > at) out.push({ from: at, to: from });
      at = to;
    }
    if (at < this.letters.length) out.push({ from: at, to: this.letters.length });
    return out;
  }
}
// Something whose maker is looked for.
class Wanted {
  constructor(value, givenTo) {
    this.givenTo = givenTo;
    const inside = typeof value === 'string' && /^[\w+/-]+={0,2}$/.test(value) && fromBase64(value);
    this.forms = [new Form(value), ...(inside ? [new Form(inside)] : [])];
  }
  // Each form looks for itself: a call can have made the text, and another one the bytes in it.
  takes = (output) => this.forms.filter((form) => form.takes(output)).length > 0;
  get isMade() {
    return this.forms.some((form) => form.isMade);
  }
  get letters() {
    return this.forms[0].letters;
  }
  // The form of which parts are known, if no form is known as a whole.
  get inParts() {
    return this.isMade ? undefined : this.forms.find((form) => form.pieces.length);
  }
}

function followed({ at, text, isPacked }, calls, chances, readings) {
  const first = new Wanted(text);
  const all = [first];
  const steps = new Set();
  const late = [];
  let isCut = false;
  let isRead = false;
  const offer = (call, wanted) => {
    // Every one of them has to see it, not only the first that takes it.
    const isTaken = wanted.filter((w) => call.outputs.filter((o) => w.takes(o)).length).length > 0;
    if (!isTaken || steps.has(call)) return;
    if (steps.size === MOST_STEPS) {
      isCut = true;
      return;
    }
    steps.add(call);
    const given = call.given.map((value) => new Wanted(value, call.id));
    all.push(...given);
    for (const other of late) offer(other, given);
  };
  for (const call of calls) {
    offer(call, all);
    // The answer of a promise can be written down after the calls that used it.
    if (call.isLate) late.push(call);
  }
  const missing = all.flatMap((wanted) => {
    const isAsked = wanted !== first || isPacked;
    const reading = isAsked && !wanted.isMade && isClosed(wanted.letters) && readings.find((r) => r.is(wanted.letters));
    if (!reading) return missingIn(wanted, wanted === first, chances);
    steps.add(reading);
    if (wanted === first) isRead = true;
    return [];
  });
  const sure = (first.isMade || isRead) && !isCut && missing.every((m) => m.made_by);
  return { at, size: text.length, isPacked, sure, steps: [...steps], missing, ...(isCut && { isCut }) };
}
function missingIn({ givenTo, isMade, inParts, forms: [{ letters }] }, isFirst, chances) {
  const given = givenTo && { given_to: givenTo };
  if (inParts)
    return inParts.gaps().map(({ from, to }) => {
      const part = inParts.letters.slice(from, to);
      const chance = part.length >= LEAST_GAP && chances.find((c) => c.letters === part);
      return { from, to, of: inParts.letters.length, ...given, ...(chance && { made_by: chance.id }) };
    });
  // A call was given something that is not shown to be readable, and nobody was seen making it.
  const why = !isMade && !isFirst && (chances.some((c) => c.letters === letters) ? null : closedOf(letters));
  return why ? [{ from: 0, to: letters.length, of: letters.length, ...given, why }] : [];
}
const isClosed = (letters) => closedOf(letters) !== null;
// Bytes that are no text are never shown to be readable.
function closedOf(letters) {
  if (/\p{Cc}/u.test(letters.replace(/\s/g, ''))) return { is: 'unknown', isBytes: true, ...measured(letters) };
  const found = judged(letters);
  return found.is === 'readable' ? null : found;
}

/**
 * `bytes` are the body. `calls`: [{ id, name, made: [value], given: [value], isLate }] with the newest first, `isLate`
 * for the answer of a promise. `chances`: [{ id, value }], random bytes the page got.
 * `readings`: [{ id, name, value }], what the browser told of itself, the newest first. One that is the whole of
 * something closed is a step like a call.
 * Gives { fields, main, left }: each field as { at, size, isPacked, sure, steps, missing }, the largest first.
 * - `sure`: every byte of the field came out of a call, and what those were given is known in the same way.
 * - `missing` are the stretches nobody was seen making: { from, to, of }, letters of the field or of what the call
 *   `given_to` was given, with `made_by` for random bytes.
 * - `main` is the field that holds the payload, the largest one that is packed. `left` counts fields not looked at.
 */
export function packersOf(bytes, calls, chances, readings = []) {
  const ready = calls.map(({ id, made, given, name, isLate }) => ({
    ...{ id, name, isLate },
    outputs: made
      .filter((v) => v?.length >= LEAST)
      .map((v) => ({ letters: lettersOf(v), spelled: spelled(v), isBytes: holdsBytes(v) })),
    given: given.filter((v) => (typeof v === 'string' || ArrayBuffer.isView(v)) && v.length >= LEAST),
  }));
  const random = chances
    .filter((c) => c.value?.length >= LEAST_GAP)
    .map(({ id, value }) => ({ id, letters: lettersOf(value) }));
  // There can be thousands, and large ones: only one of the right length is looked at.
  const read = readings.map(({ id, name, value }) => ({
    ...{ id, name },
    is: (letters) => value.length === letters.length && lettersOf(value) === letters,
  }));
  const known = new Set(ready.flatMap((c) => c.outputs.map((o) => o.spelled)));
  const all = [];
  let inside = null; // What stands in a packed field belongs to that one
  const body = textOf(bytes);
  if (body === undefined) all.push({ at: '', text: lettersOf(bytes), isPacked: true });
  for (const leaf of leaves(body ?? '')) {
    if (inside !== null && leaf.at.startsWith(inside)) continue;
    inside = null;
    const isPacked = Boolean(
      leaf.sealed ||
      (leaf.found && leaf.found.is !== 'readable') ||
      (leaf.opened && !isPlain(leaf.how) && leaf.how !== 'percent'),
    );
    if (leaf.opened && isPacked) inside = `${leaf.at} (`.trimStart();
    if (leaf.text.length < LEAST) continue;
    const isMade = known.has(spelled(leaf.text)) || known.has(plainBase64(leaf.text));
    if (isPacked || isMade) all.push({ at: leaf.at, text: leaf.text, isPacked });
  }
  all.sort((a, b) => b.isPacked - a.isPacked || b.text.length - a.text.length);
  // The body as a whole always stays: what put the fields together is one of the steps.
  const kept = all.filter((field, n) => n < MOST_FIELDS || field.at === '');
  const fields = kept.map((field) => followed(field, ready, random, read));
  return { fields, main: fields[0], left: all.length - fields.length };
}
