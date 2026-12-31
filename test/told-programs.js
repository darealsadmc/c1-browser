// Programs as core/src/bin/c1-compare/main.rs reads and writes them.

/** Formulas as that program reads them */
export function told(v) {
  if (Array.isArray(v)) return v[0] === 'num' && v.length > 3 ? ['num', told(v[1])] : v.map(told);
  if (v === undefined) return { u: 0 };
  if (typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0)))
    return { n: Object.is(v, -0) ? '-0' : `${v}` };
  return v;
}
export function toldEnd(end) {
  const pcs = end.pcs?.length ? { pcs: end.pcs } : {};
  if (end.test) return { test: told(end.test), yes: toldEnd(end.yes), no: toldEnd(end.no), ...pcs };
  const { go, back, returns } = end;
  return { ...(go !== undefined && { go }), ...(back && { back }), ...(returns && { returns: told(returns) }), ...pcs };
}
export const toldStatement = ({ to, f, kept, wild, fn, flag, push, pcs }) => ({
  to: told(to),
  f: told(f),
  ...(kept && { kept }),
  ...(wild && { wild }),
  ...(fn !== undefined && { fn }),
  ...(flag && { flag: told(flag) }),
  ...(push && { push: told(push) }),
  pcs,
});
export const toldBlocks = (blocks) =>
  blocks.map(({ id, body, end }) => ({ id, body: body.map(toldStatement), end: toldEnd(end) }));
