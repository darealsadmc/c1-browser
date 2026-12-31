// Rebuilds what was sent from its own recording: the calculations behind it run alone with the recorded inputs, and
// every byte is compared with the one that was sent. The same bytes alone prove little, because a value that no
// calculation gave is taken over from the trace. So it is also told which bytes rest on such a value.
import { cutOut, writtenOut } from './extract.js';
import { Buffer } from './platform.js';
import { bytesOf } from './source-slice.js';
import { placesOfFields } from './text-fields.js';

const MOST_DIFFERENT = 20; // Stretches
const spelled = (value) => Buffer.from(bytesOf(value) ?? String(value));
const inputsOf = ({ lines, result }) => {
  const all = [result, ...lines.flatMap((l) => l.args)].map((a) => a.s).filter((s) => s?.op === 'input');
  return [...new Set(all)];
};

/** Where two lists of bytes are not the same: { same, stretches: [{ from, to }] }, `same` being a number of bytes. */
export function compareBytes(sent, got) {
  const stretches = [];
  let same = 0;
  for (let n = 0; n < Math.max(sent.length, got.length); n++) {
    if (n < sent.length && sent[n] === got[n]) {
      same++;
      continue;
    }
    const last = stretches.at(-1);
    if (last?.to === n) last.to++;
    else stretches.push({ from: n, to: n + 1 });
  }
  return { same, stretches };
}

/** The parts of a text with no reading in them, as { from, to }: the script has them as they are. */
function fixedParts({ text, pieces = [] }) {
  if (pieces.map((p) => p.text).join('') !== text) return [];
  const parts = [];
  let at = 0;
  for (const { text: piece, from: readings } of pieces) {
    if (!readings.size && parts.at(-1)?.to === at) parts.at(-1).to += piece.length;
    else if (!readings.size) parts.push({ from: at, to: at + piece.length });
    at += piece.length;
  }
  return parts;
}

/** How many bytes of them lie in no field. */
function fixedBetween({ text, fixed }, places) {
  const inside = new Uint8Array(text?.length ?? 0);
  for (const { from, to } of fixed) inside.fill(1, from, to);
  for (const { from, to } of places) inside.fill(0, from, to);
  let all = '';
  inside.forEach((is, n) => (all += is ? text[n] : ''));
  return Buffer.byteLength(all);
}

// calculated: from readings by calculations that ran here. constant: from the script alone. copied: a value is in it
// that only the trace has. unclear: such a value is in the text, and whether it is in this field is not known.
// `state`: what is known of the whole text, for a field that cannot be cut out of it.
function fieldOf(records, is, whole, state, { name, from, to }, options) {
  const field = { name, bytes: Buffer.byteLength(whole.text.slice(from, to)) };
  let part;
  try {
    part = cutOut(records, is, { ...options, field: name });
  } catch (e) {
    if (state === 'calculated' && whole.fixed.some((p) => p.from <= from && to <= p.to)) state = 'constant';
    return { ...field, state, ...(state === 'unclear' && { why: e.message }) };
  }
  const inputs = inputsOf(part);
  const copied = inputs.filter((i) => !i.name);
  if (copied.length) return { ...field, state: 'copied', copied };
  if (state === 'unclear' && part.others)
    return { ...field, state: 'unclear', why: 'Several calculations gave this value' };
  return { ...field, state: inputs.length ? 'calculated' : 'constant' };
}

/**
 * null when no script handed out what `is` accepts. `sent` are the recorded bytes. Otherwise
 * { size, same, stretches, isSame, isExplained, copied, fields, states, lost, decisions, to, why, ended }, `ended` in
 * words when the trace was too much to follow to its end.
 */
export function rebuild(records, is, options = {}) {
  const part = cutOut(records, is, options);
  if (!part) return null;
  const sent = Buffer.from(options.sent ?? spelled(part.value));
  const inputs = inputsOf(part);
  const copied = inputs.filter((i) => !i.name);
  const state = copied.length ? 'unclear' : inputs.length ? 'calculated' : 'constant';
  part.fixed = fixedParts(part);
  const places = part.text === undefined ? [] : placesOfFields(part.text).filter((f) => f.name);
  const fields = places.map((place) => fieldOf(records, is, part, state, place, options));
  const run = writtenOut(part); // Changes the lines, so it comes last
  const { same, stretches } = 'got' in run ? compareBytes(sent, spelled(run.got)) : { same: 0, stretches: [] };
  const isSame = 'got' in run && !stretches.length;
  const states = { calculated: 0, constant: 0, copied: 0, unclear: 0 };
  for (const f of fields) states[f.state] += f.bytes;
  let rest = sent.length - fields.reduce((n, f) => n + f.bytes, 0);
  // Without fields, or between them, only the whole is known.
  if (part.result.s?.op === 'input' && !part.result.s.name) states.copied += rest;
  else {
    const fixed = state === 'calculated' ? fixedBetween(part, places) : 0;
    states.constant += fixed;
    rest -= fixed;
    states[state] += rest;
  }
  return {
    size: sent.length,
    same,
    stretches: stretches.slice(0, MOST_DIFFERENT),
    moreStretches: Math.max(0, stretches.length - MOST_DIFFERENT),
    isSame,
    isExplained: isSame && !copied.length && !run.lost.length,
    copied,
    fields,
    states,
    lost: run.lost,
    decisions: run.decisions.times,
    to: run.to,
    why: run.why,
    ended: part.ended,
    isUnsure: part.isUnsure,
  };
}
