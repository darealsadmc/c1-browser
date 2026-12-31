// Programs as core/src/bin/c1-compare/main.rs reads and writes them.

const marked = ([, , mark]) => (mark ? [mark] : []); // `assumed`
/** Formulas as that program reads them */
export function told(v) {
  if (Array.isArray(v)) return v[0] === 'num' && v.length > 3 ? ['num', told(v[1]), ...marked(v)] : v.map(told);
  if (v === undefined) return { u: 0 };
  if (typeof v === 'bigint') return { b: `${v}` };
  if (typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0)))
    return { n: Object.is(v, -0) ? '-0' : `${v}` };
  return v;
}
/** The same for a formula that is a text: num() marks the values that JSON does not have. */
export function toldText(text) {
  const read = (f) => {
    if (!Array.isArray(f)) return typeof f?.bigint === 'string' ? { b: f.bigint } : f;
    if (f[0] === 'num' && f.length > 3) return ['num', f[3] === 'undefined' ? { u: 0 } : { n: f[3] }, ...marked(f)];
    return f.map(read);
  };
  return read(JSON.parse(text));
}
export function toldEnd(end) {
  const pcs = end.pcs?.length ? { pcs: end.pcs } : {};
  if (end.test) return { test: told(end.test), yes: toldEnd(end.yes), no: toldEnd(end.no), ...pcs };
  const { go, back, returns, stop } = end;
  return {
    ...(go !== undefined && { go }),
    ...(back && { back }),
    ...(returns && { returns: told(returns) }),
    ...(stop !== undefined && { stop }),
    ...pcs,
  };
}
export const toldStatement = ({ to, f, kept, wild, fn, flag, push, isPopped, pcs, pc }) => ({
  to: told(to),
  f: told(f),
  ...(kept && { kept }),
  ...(wild && { wild }),
  ...(fn !== undefined && { fn }),
  ...(flag && { flag: told(flag) }),
  ...(push && { push: told(push) }),
  ...(isPopped && { popped: true }),
  pcs,
  ...(pc && { pc }),
});
export const toldBlocks = (blocks) =>
  blocks.map(({ id, pc, body, end }) => {
    return { id, body: body.map(toldStatement), end: toldEnd(end), ...(pc && { pc }) };
  });
