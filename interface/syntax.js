// The one place that says which colour a part of a text has: code of every kind, what a VM does, addresses, cookies and
// bytes. What a token is comes from src/tokens.js, src/json-text.js and src/css-layout.js. What it is there for is only
// read off its neighbours when it is drawn, so a script of megabytes costs as much as the lines in sight.
import { ringsOf } from './code-layout.js';
import { dump } from './copy.js';
import { el } from './format.js';
import { PART } from './html-layout.js';
import { KIND, TERNARY, tokenize } from './tokens.js';

const OF_KIND = {
  [KIND.number]: 'number',
  [KIND.string]: 'string',
  [KIND.template]: 'string',
  [KIND.regexp]: 'string',
  [KIND.comment]: 'comment',
};
const CONSTANTS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);
const LONGEST = 9; // Letters of a constant

// `name: value` of an object, a declaration or a member of JSON, not the `:` of a choice or behind a case.
function isNamed(text, { starts, ends, flags, signs, spaces, parts }, n) {
  const part = parts?.[n];
  // In JSON only what stands before a colon is a name, in a tag only an attribute.
  if (signs || part === PART.json || part === PART.tag) return true;
  if (ends[n + 1] - starts[n + 1] !== 1 || text[starts[n + 1]] !== ':') return false;
  // `a:hover` of a style sheet is no declaration, and gets no space.
  if (!flags || part === PART.style) return !!spaces[n + 2];
  return !(flags[n + 1] & TERNARY) && text.slice(starts[n - 1], ends[n - 1]) !== 'case';
}
/**
 * What token `n` is there for: the class of its colour without `is-`, or undefined when it is as plain as the rest, as
 * brackets are with `isPlain`.
 */
export function roleOf(text, tokens, n, isPlain) {
  const { starts, ends, kinds, mates, rings, parts } = tokens;
  const kind = kinds[n];
  if (parts?.[n] === PART.text) return undefined;
  if (OF_KIND[kind]) return OF_KIND[kind];
  if (kind === KIND.sign)
    return mates[n] >= 0 && !isPlain && parts?.[n] !== PART.tag ? `bracket-${rings[n] + 1}` : undefined;
  if (ends[n] - starts[n] <= LONGEST && CONSTANTS.has(text.slice(starts[n], ends[n]))) return 'constant';
  if (kind === KIND.keyword) return 'keyword';
  if (text[starts[n + 1]] === '(') return 'call';
  return isNamed(text, tokens, n) ? 'name' : undefined;
}

// What el() makes, without its choices: a screen of packed code has thousands of them.
function spanOf({ text, classes, data }) {
  const node = document.createElement('span');
  if (classes) node.setAttribute('class', classes);
  for (const name in data) if (data[name] !== undefined) node.setAttribute(name, data[name]);
  node.append(text);
  return node;
}
/**
 * Texts and elements for parts { text, as: classes, data }. Neighbours that look the same are one element: a line of a
 * packed script has hundreds of tokens.
 */
export function drawn(parts) {
  const out = [];
  let last;
  for (const { text, as = [], data } of parts) {
    const classes = as.filter(Boolean).join(' ');
    if (last && !data && !last.data && classes === last.classes) last.text += text;
    else out.push((last = { text, classes, data }));
  }
  return out.map((p) => (p.classes || p.data ? spanOf(p) : p.text));
}

// --- Addresses inside a text
const ADDRESS = /https?:(?:\\?\/){2}(?:\\\/|[^\s"'`<>\\])*(?:\\\/|[^\s"'`<>\\.,;:)\]}])/gi;
/** The ranges of the addresses in text.slice(from, to), for code-line.js. A press shows their requests in Network. */
export const addressesAt = (text, from, to) =>
  [...text.slice(from, to).matchAll(ADDRESS)].map(({ 0: found, index }) => {
    const url = found.replaceAll('\\/', '/').replaceAll('&amp;', '&');
    const data = { 'data-link': url, title: `Requests to ${url}` };
    return { at: from + index, end: from + index + found.length, as: 'address-in', data };
  });
/** A text that is no code, with its addresses. */
export function withAddresses(text, role) {
  const parts = [];
  let last = 0;
  const as = [role && `is-${role}`];
  for (const { at, end, as: link, data } of addressesAt(text, 0, text.length)) {
    parts.push({ text: text.slice(last, at), as }, { text: text.slice(at, end), as: [...as, link], data });
    last = end;
  }
  return drawn([...parts, { text: text.slice(last), as }].filter((p) => p.text));
}

// --- Code that has no script behind it
/** One line of code: a list of texts and elements. `isPlain`: what other names are, the cells of a VM for example. */
export function coloured(text, other) {
  const cut = tokenize(text);
  const tokens = { ...cut, rings: ringsOf(cut.mates) };
  const { size, starts, ends, kinds } = tokens;
  const parts = [];
  let from = 0;
  for (let n = 0; n < size; n++) {
    const role = roleOf(text, tokens, n) ?? (kinds[n] === KIND.name ? other : undefined);
    parts.push(
      { text: text.slice(from, starts[n]) },
      { text: text.slice(starts[n], ends[n]), as: [role && `is-${role}`] },
    );
    from = ends[n];
  }
  return drawn([...parts, { text: text.slice(from) }].filter((p) => p.text));
}
// `r1 = r2 + 7; -> 12 | when !r1: -> 177`: what an instruction does, and where it goes on. An arrow in a text is none.
const JUMP = /"(?:[^"\\]|\\.)*"|(-> [^\s;|]+|\bwhen\b)/g;
export function does(said) {
  const text = String(said ?? '');
  const out = [];
  let last = 0;
  for (const { 0: whole, 1: jump, index } of text.matchAll(JUMP)) {
    if (!jump) continue;
    out.push(...coloured(text.slice(last, index), 'name'));
    out.push(el('span', { class: jump === 'when' ? 'is-keyword' : 'is-call' }, jump));
    last = index + whole.length;
  }
  return [...out, ...coloured(text.slice(last), 'name')];
}

// --- What a request is made of
const MOST = 200; // Parameters of an address that are drawn apart
const PARTS = /^([a-z][\w+.-]*:\/\/)([^/?#]+)([^?#]*)(\?[^#]*)?(#.*)?$/is;
/** An address by its parts, letter for letter: its scheme, the host, the path, and the names and values behind it. */
export function addressParts(url) {
  const [, scheme, host, path, query = '', hash = ''] = PARTS.exec(url) ?? [];
  if (!scheme) return [url];
  const soft = (text) => ({ text, as: ['soft'] });
  const pairs = query.split(/(?=&)/);
  const named = pairs.slice(0, MOST).flatMap((pair) => {
    const [, sign, name, is, value] = /^([?&]?)([^=]*)(=?)(.*)$/s.exec(pair);
    return [soft(sign), { text: name, as: ['is-name'] }, soft(is), { text: value, as: ['is-string'] }];
  });
  const parts = [soft(scheme), { text: host, as: ['is-host'] }, { text: path, as: ['is-path'] }, ...named];
  return drawn([...parts, soft(pairs.slice(MOST).join('')), soft(hash)].filter((p) => p.text));
}
/** A cookie that an answer set: its value, then what the server wrote about it. */
export const cookieValue = ({ value, more }) =>
  drawn([{ text: value, as: ['is-string'] }, more && { text: `; ${more}`, as: ['is-aside'] }].filter((p) => p?.text));
/** One line of a header as it was sent. */
export const headerLine = ([name, value]) => [el('span', { class: 'is-name' }, name), `: ${value}`];

// --- Bytes
const BLOCK = 32; // Lines of a dump that are coloured together
const classOf = (byte) => {
  if (byte === 0) return 'soft';
  if (byte > 0x7e) return byte === 0x7f ? 'is-number' : 'is-keyword';
  return byte < 0x20 ? 'is-number' : 'is-string';
};
const LINE = /^([\da-f]+ {2})(.{48})( *)\|(.*)\|$/s;
function colouredBytes(line) {
  const [, offset, hex, gap, chars] = LINE.exec(line);
  const kinds = [...hex.matchAll(/[\da-f]{2}/g)].map(([byte]) => classOf(parseInt(byte, 16)));
  const pairs = hex.match(/[\da-f]{2} *| +/g);
  return [
    { text: offset, as: ['soft'] },
    ...pairs.map((text, n) => ({ text, as: [kinds[n]] })),
    { text: `${gap}|`, as: ['soft'] },
    ...[...chars].map((text, n) => ({ text, as: [kinds[n]] })),
    { text: '|', as: ['soft'] },
  ];
}
/**
 * A dump, for a `pre`: zero, signs that control, letters and the upper half have colours of their own. The text is all
 * there at once, the colours come with the lines that are seen.
 */
export function bytesDrawn(hex) {
  const lines = dump(hex).split('\n');
  const blocks = [];
  for (let at = 0; at < lines.length; at += BLOCK) blocks.push(lines.slice(at, at + BLOCK));
  const seen = new IntersectionObserver((all) => {
    for (const { target, isIntersecting } of all) {
      // What somebody marked stays as it is. It gets its colours when it comes into sight the next time.
      if (!isIntersecting || (!getSelection().isCollapsed && getSelection().containsNode(target, true))) continue;
      seen.unobserve(target);
      const nodes = target.textContent.split('\n').map((line) => (line ? drawn(colouredBytes(line)) : []));
      target.replaceChildren(...nodes.flatMap((line, n) => (n ? ['\n', ...line] : line)));
    }
  });
  return blocks.map((block, n) => {
    const node = el('span', {}, `${n ? '\n' : ''}${block.join('\n')}`);
    seen.observe(node);
    return node;
  });
}
