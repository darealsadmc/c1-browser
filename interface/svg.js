// Elements of a drawing.
const NS = 'http://www.w3.org/2000/svg';

export function svg(tag, props = {}, ...children) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== false) node.setAttribute(k, v);
  node.append(...children);
  return node;
}
