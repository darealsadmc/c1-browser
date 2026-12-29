// Every file a page loaded, by host and folder. What has no address of its own, such as code made at run time, is in
// the tree of the code (navigator.js).
import { bytes, count, el, plural } from './format.js';
import { grid } from './grid.js';

const INDENT = 10;
const NO_NAME = '/';

/** items: requests. sources: the scripts of the page. Gives { host: folder }; a folder has { folders, files }. */
export function filesOf(items, sources = []) {
  const scripts = new Map(sources.map((s) => [s.url, s.id]));
  const hosts = new Map();
  for (const i of items) {
    const url = i.kind === 'send' && URL.parse(i.url);
    if (!url || !url.host) continue;
    if (!hosts.has(url.host)) hosts.set(url.host, { folders: new Map(), files: new Map() });
    let folder = hosts.get(url.host);
    const parts = url.pathname.split('/').slice(1);
    const name = parts.pop() || NO_NAME;
    for (const part of parts) {
      if (!folder.folders.has(part)) folder.folders.set(part, { folders: new Map(), files: new Map() });
      folder = folder.folders.get(part);
    }
    const file = folder.files.get(name) ?? { name, n: 0, size: 0, ids: [] };
    file.n++;
    file.size += i.received ?? 0;
    file.ids.push(i.id);
    file.kind = i.holds ?? i.type ?? file.kind;
    file.script ??= scripts.get(i.url);
    file.isBad = !!i.error || i.status >= 400;
    folder.files.set(name, file);
  }
  return hosts;
}

const inOrder = (map) => [...map].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
const countIn = ({ folders, files }) => files.size + [...folders.values()].reduce((n, f) => n + countIn(f), 0);

/**
 * The rows in sight. Hosts are open and folders closed until `turned` says otherwise. Folders with nothing but one
 * folder are one row. With `find`, only files whose path has it, and all that they are in.
 */
export function fileRows(hosts, { turned = new Set(), find = '' } = {}) {
  const wanted = find.toLowerCase();
  const walk = (folder, path, depth) => {
    const rows = [];
    for (let [name, inner] of inOrder(folder.folders)) {
      while (!inner.files.size && inner.folders.size === 1) {
        const [[more, next]] = inner.folders;
        name += `/${more}`;
        inner = next;
      }
      const key = `${path}${name}/`;
      const inside = walk(inner, key, depth + 1);
      if (wanted && !inside.length) continue;
      const isOpen = wanted ? true : turned.has(key);
      rows.push({ type: 'folder', key, name: `${name}/`, depth, isOpen, inside: countIn(inner) });
      if (isOpen) rows.push(...inside);
    }
    for (const [name, file] of inOrder(folder.files)) {
      const key = `${path}${name}`;
      if (!wanted || key.toLowerCase().includes(wanted)) rows.push({ type: 'file', key, depth, ...file });
    }
    return rows;
  };
  return inOrder(hosts).flatMap(([host, folder]) => {
    const key = `${host}/`;
    const inside = walk(folder, key, 1);
    if (!inside.length) return [];
    const isOpen = wanted ? true : !turned.has(key);
    return [{ type: 'host', key, name: host, depth: 0, isOpen, inside: countIn(folder) }, ...(isOpen ? inside : [])];
  });
}

/** chosen: { script, id }: what is open. turn(key) opens and closes a row. */
export function fileNavigator(app, { hosts, turned, find, chosen, turn }) {
  const rows = fileRows(hosts, { turned, find });
  const line = (r) => {
    const about = r.type === 'file' ? `${r.key}\n${r.kind ?? ''} ${plural(r.n, 'request')}` : `${r.key}  ${plural(r.inside, 'file')}`;
    const box = el('span', { class: 'node', title: about });
    box.style.paddingLeft = `${r.depth * INDENT}px`;
    const isLeaf = r.type === 'file';
    box.append(
      isLeaf
        ? el('span', { class: 'turn' })
        : el('button', { type: 'button', class: 'turn', 'aria-expanded': String(r.isOpen), 'aria-label': r.isOpen ? 'Close' : 'Open', onclick: () => turn(r.key) }),
      r.type === 'host' ? el('b', {}, r.name) : el('span', { class: r.isBad ? 'bad' : undefined }, r.name),
      el('span', { class: 'soft' }, isLeaf ? `  ${r.n > 1 ? `×${count(r.n)}` : ''}` : `  ${count(r.inside)}`),
    );
    return box;
  }; // prettier-ignore
  const isChosen = (r) =>
    r.type === 'file' && (chosen.script === undefined ? r.ids.includes(chosen.id) : r.script === chosen.script);
  return {
    rows,
    table: grid(app, 'files', {
      rows,
      fixed: true,
      empty: find ? 'Nothing fits' : 'No files',
      attributes: (r) => ({ 'data-nav': r.key, 'data-type': r.type, chosen: isChosen(r) }),
      columns: [
        { key: 'name', title: 'File', value: (r) => r.name, cell: line },
        { key: 'size', title: 'Down', about: 'Of all requests for it', width: '58px', num: true, soft: true, value: (r) => r.size ?? null, text: (r) => (r.size ? bytes(r.size) : '') },
      ],
    }),
  }; // prettier-ignore
}
