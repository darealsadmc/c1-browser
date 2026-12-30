// What every view of the panel is made of. The files of this folder are joined into one page by ../panel.js; their imports are only for tools
// and readers.
export const $ = (id) => document.getElementById(id);
export const NAMES = { run: 'CPU', take: 'API', send: 'Network', store: 'Cookies', message: 'Messages' };
export const textOf = (x) => (typeof x === 'string' ? x : (x?.text ?? x?.url ?? x?.name ?? ''));
export const count = (n) =>
  n < 10000
    ? n.toLocaleString('en')
    : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
export const bytes = (n) =>
  n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`;
export const millis = (n) => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, v] of Object.entries(props)) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), v);
    else if (v !== undefined) node.setAttribute(key, v);
  }
  node.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== false));
  return node;
}
export const shortFile = (url) => {
  if (!URL.canParse(url)) return url;
  const { host, pathname } = new URL(url);
  return `${pathname.split('/').at(-1) || '/'} · ${host || 'made while running'}`;
};
export const tile = (name, value) => el('div', {}, el('dt', {}, name), el('dd', { class: 'num' }, value));
export const whoOf = (who) =>
  who?.fn || who?.url
    ? `${textOf(who.fn) || '(anonymous)'} ${shortFile(textOf(who.url))}:${who.line}:${who.column ?? 0}`
    : '';
export const plainButton = (text, onclick) => el('button', { class: 'plain', type: 'button', onclick }, text);
/** The line under a list that does not show everything. */
export const more = (total, shown) => total > shown && el('div', { class: 'soft' }, `and ${count(total - shown)} more`);
