// Every file a page loaded, by host and folder, for the list of sources. What has no address of its own, such as code
// made at run time, is among the scripts (navigator.js).
import { isFailed } from './counts.js';

const NO_NAME = '/';
const folderOf = () => ({ folders: new Map(), files: new Map(), n: 0 });

/** items: requests. sources: the scripts of the page. Gives { host: { folders, files, n: requests } }. */
export function filesOf(items, sources = []) {
  const scripts = new Map(sources.map((s) => [s.url, s.id]));
  const hosts = new Map();
  for (const i of items) {
    const url = i.kind === 'send' && URL.parse(i.url);
    if (!url || !url.host) continue;
    if (!hosts.has(url.host)) hosts.set(url.host, folderOf());
    let folder = hosts.get(url.host);
    folder.n++;
    const parts = url.pathname.split('/').slice(1);
    const name = parts.pop() || NO_NAME;
    for (const part of parts) {
      if (!folder.folders.has(part)) folder.folders.set(part, folderOf());
      folder = folder.folders.get(part);
      folder.n++;
    }
    const file = folder.files.get(name) ?? { name, n: 0, size: 0, ids: [] };
    file.n++;
    file.size += i.received ?? 0;
    file.ids.push(i.id);
    file.kind = i.holds ?? i.type ?? file.kind;
    file.script ??= scripts.get(i.url);
    file.isBad = isFailed(i);
    folder.files.set(name, file);
  }
  return hosts;
}

const inOrder = (map) => [...map].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));

/**
 * The rows in sight, `n` with the requests in each. Hosts and folders are closed until `turned` has their key. Folders
 * with nothing but one folder are one row. With `find`, only hosts with that in their name, and files with it in their
 * path, with all that those are in.
 */
export function fileRows(hosts, { turned = new Set(), find = '' } = {}) {
  const walk = (folder, path, depth, wanted) => {
    const rows = [];
    for (let [name, inner] of inOrder(folder.folders)) {
      while (!inner.files.size && inner.folders.size === 1) {
        const [[more, next]] = inner.folders;
        name += `/${more}`;
        inner = next;
      }
      const key = `${path}${name}/`;
      const isOpen = !!wanted || turned.has(key);
      const rowsIn = isOpen ? walk(inner, key, depth + 1, wanted) : [];
      if (wanted && !rowsIn.length) continue;
      rows.push({ type: 'folder', key, name: `${name}/`, depth, isOpen, inside: 1, n: inner.n }, ...rowsIn);
    }
    for (const [name, file] of inOrder(folder.files)) {
      const key = `${path}${name}`;
      if (!wanted || key.toLowerCase().includes(wanted)) rows.push({ type: 'file', key, depth, ...file });
    }
    return rows;
  };
  return inOrder(hosts).flatMap(([name, folder]) => {
    const key = `${name}/`;
    const wanted = name.includes(find.toLowerCase()) ? '' : find.toLowerCase();
    const isOpen = !!wanted || turned.has(key);
    const rowsIn = isOpen ? walk(folder, key, 1, wanted) : [];
    if (wanted && !rowsIn.length) return [];
    return [{ type: 'host', key, name, depth: 0, isOpen, inside: 1, n: folder.n }, ...rowsIn];
  });
}
