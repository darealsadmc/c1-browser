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

// Who sent something: the program, or the code around it with what the program gave.
function whoSent(isByProgram, { sent, kept, ended }) {
  if (isByProgram) return 'the program itself sent something';
  const nothing = 'the program itself sent nothing';
  if (sent.some((s) => s.isSure)) return `${nothing}, the code around it sent what it gave`;
  if (kept.some((s) => s.isSure)) return `${nothing}, the code around it put what it gave into a cookie`;
  if (sent.length + kept.length) return `${nothing}, the code around it sent something that can hold what it gave`;
  if (ended) return `${nothing}, and what the code around it sent was not followed to the end`;
  return `${nothing}, and nothing that this script sent is made of what it gave; another script can send it`;
}

// { purpose, reasons, uses: [{ api, group, reads, calls }], around }. `algorithms` as src/algorithms.js gives them.
// `caller()` gives what src/sent-by-caller.js found, and is only asked when the program itself sent nothing.
export function purposeOf(lifted, algorithms, caller) {
  const uses = [...browserUses(lifted).uses].map(([api, n]) => ({ api, group: groupFor(api), ...n }));
  const called = (pattern) => uses.filter((u) => u.calls && pattern.test(u.api));
  // A method that was called is no reading by itself.
  const telling = uses.filter((u) => TELLING.has(u.group) && (!u.calls || READS_BACK.test(u.api) || u.group === 'Timing') && !SENDS.test(u.api) && !DRAWS.test(u.api)); // prettier-ignore
  const groups = new Set(telling.map((u) => u.group));
  const [sends, draws, back, listens] = [SENDS, DRAWS, READS_BACK, LISTENS].map(called);
  const around = sends.length ? { sent: [], kept: [] } : caller();
  const isSent = sends.length > 0 || [...around.sent, ...around.kept].some((s) => s.isSure);
  const mixes = algorithms.filter((a) => a.sure !== 'possible');
  const reasons = [
    telling.length
      ? `it read ${telling.length} things that differ between browsers, of ${groups.size} kinds`
      : 'it read nothing that differs between browsers',
    ...(mixes.length ? [`it holds ${mixes.length} known hashes or ciphers`] : []),
    whoSent(sends.length > 0, around),
    ...(draws.length ? [back.length ? 'it drew and read the picture back' : 'it drew and never read the picture back'] : []), // prettier-ignore
    ...(listens.length ? ['it listens for events'] : []),
  ];
  let purpose = 'unclear';
  if (!uses.length) purpose = 'calculation';
  else if (telling.length >= MANY && (isSent || mixes.length)) purpose = 'protection';
  else if (telling.length >= MANY) purpose = 'readings';
  else if (draws.length && !back.length && telling.length < 3) purpose = 'game';
  return { purpose, reasons, uses, around };
}
