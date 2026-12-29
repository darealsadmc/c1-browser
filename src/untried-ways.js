// A key and the height of a stack are built into the program as numbers, since each address always had the same ones.
// That is true for every way that is put together from recorded ones. A way that nobody recorded can lead to an address
// that is known and arrive there with other numbers: then what stands behind it is not right for it.
import { evaluate, same, UNKNOWN } from './formula.js';

const str = JSON.stringify;
const isNumber = (v) => typeof v === 'number' && !Number.isNaN(v);

// What a place holds behind a way, or UNKNOWN. `byteAt`: what is at an address of the program.
export function heldBehind(node, way, place, { byteAt, program }) {
  const effect = way.effects.findLast((e) => same(e.target ? ['cell', ...e.target] : ['var', e.place], place));
  if (!effect) return node.holds.get(str(place));
  const filled = (f) => {
    const key = str(f);
    if (node.holds.has(key)) return ['num', node.holds.get(key)];
    return [f[0], ...f.slice(1).map((a) => (Array.isArray(a) ? filled(a) : a))];
  };
  const read = (object, key) => (object === program ? byteAt(key) : UNKNOWN);
  const nothing = () => UNKNOWN;
  const at = { pc: node.pc, opcode: node.opcode, program, read, variable: nothing, object: nothing, results: [] };
  // A key can begin anew from the address that the program goes to.
  const next = way.next && evaluate(filled(way.next), at);
  const v = evaluate(filled(effect.f), isNumber(next) ? { ...at, next } : at);
  return isNumber(v) ? v : UNKNOWN;
}

// One address has several entries if its code changed, and also if some visits did not read all of its operands.
const isSameCode = (a, b) =>
  a === b ||
  [...a.operands].every(([f, v]) => {
    const other = b.operands.get(f);
    return v === UNKNOWN || other === UNKNOWN || Object.is(v, other);
  });

const isSameHandler = (place, a, b) => {
  const handler = a.handlers?.get(place);
  return handler !== undefined && handler !== UNKNOWN && handler === b.handlers?.get(place);
};
const isSameEntry = (a, b) =>
  a === b || (a.kind === b.kind && isSameCode(a, b) && a.several.every((place) => isSameHandler(place, a, b)));

/**
 * Which entry of an address a way leads to, or null if that cannot be said. `to` is one of them. If no step went from
 * here to there, all `places` have to hold there what they held when it ran, and its code and the handlers that its
 * numbers lead to have to be the same.
 */
export function joined(node, way, to, places, about) {
  const entries = [to, ...about.nodesAt(to.pc).filter((n) => n !== to)];
  const isWent = (n) =>
    [node, ...about.nodesAt(node.pc)].some((o) => o.next.get(way)?.has(n.id) && isSameEntry(o, node));
  const went = entries.filter(isWent);
  // What lies there changed while the program ran, and nothing here says which one is meant.
  if (went.length) return went.every((n) => isSameEntry(n, went[0])) ? went[0] : null;
  const isHeld = (place, n) => {
    const v = heldBehind(node, way, place, about);
    return v !== UNKNOWN && Object.is(v, n.holds.get(str(place)));
  };
  const { handlers } = about;
  // What an instruction puts into a place is only known where it ran.
  const leadsTo = (n) =>
    handlers.isFixed || (!handlers.putsAny(node.kind) && n.leads.every((place) => isSameHandler(place, node, n)));
  const isChanged = entries.some((n) => entries.some((o) => o.kind === n.kind && !isSameCode(n, o)));
  return (!isChanged && entries.find((n) => leadsTo(n) && places.every((place) => isHeld(place, n)))) || null;
}
