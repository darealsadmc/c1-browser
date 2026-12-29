// What a VM is for, judged by what its program uses of the browser. A protection reads what tells browsers apart, mixes
// it and sends it; a game or an emulator draws and listens for keys; other programs only calculate.
import { groupOf } from './engine.js';
import { Ref } from './shadow.js';
import { BROWSER } from './standard.js';

// Groups of src/engine.js that say something about the browser or its owner.
const TELLING = new Set([
  ...['WebGL and GPU', 'Canvas', 'Audio', 'Battery', 'Screen and window', 'Network address', 'Fonts', 'Element sizes'],
  ...['Permissions and media', 'Time zone and language', 'Timing', 'Browser and device'],
]);
const SENDS = /(^|\.)(sendBeacon|fetch|postMessage|send)$/;
const DRAWS =
  /\.(fillRect|strokeRect|drawImage|putImageData|fillText|fill|stroke|drawArrays|drawElements)$|requestAnimationFrame$/;
const READS_BACK = /\.(toDataURL|toBlob|getImageData|readPixels|measureText)$/;
const LISTENS = /\.addEventListener$|\.on(key|mouse|pointer|touch|click)\w*$/;
const MANY = 5; // Different readings that no ordinary program needs together

const groupFor = (path) => {
  const [root, ...rest] = path.split('.');
  if (/getContext/.test(path) || READS_BACK.test(path)) return /webgl|gl\(/i.test(path) ? 'WebGL and GPU' : 'Canvas';
  if (['window', 'self', 'globalThis'].includes(root)) return rest.length ? groupFor(rest.join('.')) : 'Page state';
  return groupOf(`${root[0].toUpperCase()}${root.slice(1)}${rest.length ? `.${rest.join('.')}` : ''}`);
};

// Which objects of the browser the instructions looked into and called: { uses: Map path -> { reads, calls },
// names: Map number of an object -> its path }
export function browserUses(lifted) {
  const names = new Map([...lifted.globals].filter(([, name]) => BROWSER.has(name)));
  const uses = new Map();
  const note = (path, kind) => {
    if (!uses.has(path)) uses.set(path, { reads: 0, calls: 0 });
    uses.get(path)[kind]++;
  };
  const name = (v, path) => v instanceof Ref && v.what !== 'text' && !names.has(v.id) && names.set(v.id, path);
  for (const step of [...lifted.steps].sort((a, b) => a.at - b.at)) {
    for (const s of step.stretches) {
      for (const [place, v] of s.reads) {
        const [, id, key] = /^(\d+)\.([\w$]+)$/.exec(place ?? '') ?? [];
        const holder = names.get(Number(id));
        if (holder === undefined || /^\d+$/.test(key)) continue;
        const path = `${holder}.${key}`;
        note(path, 'reads');
        name(v, path);
      }
      for (const { callee, v } of s.calls) {
        const path = callee instanceof Ref ? names.get(callee.id) : undefined;
        if (path === undefined) continue;
        note(path, 'calls');
        name(v, `${path}()`);
      }
    }
  }
  return { uses, names };
}

// { purpose, reasons, uses: [{ api, group, reads, calls }] }. `algorithms` as src/algorithms.js gives them.
export function purposeOf(lifted, algorithms = []) {
  const uses = [...browserUses(lifted).uses].map(([api, n]) => ({ api, group: groupFor(api), ...n }));
  const called = (pattern) => uses.filter((u) => u.calls && pattern.test(u.api));
  // A method that was called is no reading by itself.
  const telling = uses.filter((u) => TELLING.has(u.group) && (!u.calls || READS_BACK.test(u.api) || u.group === 'Timing') && !SENDS.test(u.api) && !DRAWS.test(u.api)); // prettier-ignore
  const groups = new Set(telling.map((u) => u.group));
  const [sends, draws, back, listens] = [SENDS, DRAWS, READS_BACK, LISTENS].map(called);
  const mixes = algorithms.filter((a) => a.sure !== 'possible');
  const reasons = [
    telling.length
      ? `it read ${telling.length} things that differ between browsers, of ${groups.size} kinds`
      : 'it read nothing that differs between browsers',
    ...(mixes.length ? [`it holds ${mixes.length} known hashes or ciphers`] : []),
    sends.length ? 'the program itself sent something' : 'the program itself sent nothing; its caller may do that',
    ...(draws.length ? [back.length ? 'it drew and read the picture back' : 'it drew and never read the picture back'] : []), // prettier-ignore
    ...(listens.length ? ['it listens for events'] : []),
  ];
  let purpose = 'unclear';
  if (!uses.length) purpose = 'calculation';
  else if (telling.length >= MANY && (sends.length || mixes.length)) purpose = 'protection';
  else if (telling.length >= MANY) purpose = 'readings';
  else if (draws.length && !back.length && telling.length < 3) purpose = 'game';
  return { purpose, reasons, uses };
}
