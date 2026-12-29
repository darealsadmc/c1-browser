// Whose name a host is: the part of it that somebody registered. www.a.co.uk belongs to a.co.uk, and a.github.io to
// nobody above it.
import { SUFFIXES } from './public-suffixes.js';

let endings = null; // Top-level domain -> Set of what can stand before it. Made when somebody first asks

function read() {
  const lines = SUFFIXES.split('\n').map((line) => line.split(' '));
  return new Map(lines.map(([top, ...names]) => [top, new Set(names)]));
}

// How many labels at the end of a name are such an ending. One that is not in the list is one label.
function lengthOfEnding(labels) {
  endings ??= read();
  const top = labels.at(-1);
  const names = endings.get(top);
  let most = 1;
  for (let n = 2; names && n <= labels.length; n++) {
    const before = labels.slice(-n, -1);
    if (names.has(`!${before.join('.')}`)) return n - 1;
    if (names.has(before.join('.')) || names.has(['*', ...before.slice(1)].join('.'))) most = n;
  }
  return most;
}

/** The registered name of a host. An address of numbers, and an ending itself, belong to nobody else. */
export function ownerOf(host) {
  // A browser opens example.com. with its last dot as well.
  const name = host.replace(/:\d+$/, '').replace(/\.$/, '').toLowerCase();
  if (/^[\d.]+$|^\[/.test(name)) return name;
  const labels = name.split('.');
  return labels.slice(-lengthOfEnding(labels) - 1).join('.');
}
