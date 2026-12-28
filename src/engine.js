// Turns the C++ recorder's records into live-view items: which script, on which page, read or wrote what.
// Values of cookies and stored data stay in the recording and are not put on the screen or in the item.
import fs from 'node:fs';
import { RecordingReader } from './recording.js';

// What `document.cookie = text` asks for, read the way browsers do: name before the first "=", attributes after ";".
export function parseCookie(text, now = Date.now()) {
  const [pair, ...rest] = text.split(';'), eq = pair.indexOf('='), attr = Object.fromEntries(rest.map(a => { const i = a.indexOf('='); return i < 0 ? [a.trim().toLowerCase(), ''] : [a.slice(0, i).trim().toLowerCase(), a.slice(i + 1).trim()]; }));
  const age = attr['max-age'] !== undefined && /^-?\d+$/.test(attr['max-age']) ? Number(attr['max-age']) : null, expires = attr.expires === undefined ? NaN : Date.parse(attr.expires);
  return { name: eq < 0 ? '' : pair.slice(0, eq).trim(), size: (eq < 0 ? pair : pair.slice(eq + 1)).trim().length, domain: attr.domain, path: attr.path, removes: age !== null ? age <= 0 : expires <= now };
}

// What the watched interfaces in engine/api_calls.h tell a page about its visitor. The first match wins.
const GROUPS = [
  ['Storage', /^(Storage|StorageManager|CookieStore|IDBFactory|CacheStorage)(\.|$)|^(Document\.cookie|Window\.(localStorage|sessionStorage|indexedDB|caches|cookieStore|name|openDatabase))$/],
  ['WebGL and GPU', /^(WebGL|GPU)/], ['Canvas', /Canvas|^TextMetrics/], ['Audio', /Audio|^AnalyserNode|^DynamicsCompressor/], ['Battery', /^BatteryManager|^Navigator\.getBattery/],
  ['Screen and window', /^(Screen|VisualViewport|MediaQueryList)|^Window\./], ['Network address', /^RTC|^NetworkInformation|^Navigator\.connection/],
  ['Permissions and media', /^(Permission|MediaDevice|MediaCapabilities|HTMLMediaElement|MediaSource|MediaRecorder|SpeechSynthesis|Geolocation|Notification)/],
  ['Movement and input', /^(Event|UIEvent|MouseEvent|PointerEvent|WheelEvent|KeyboardEvent|InputEvent|Touch|Device(Motion|Orientation)|Gamepad)/], ['Fonts', /^FontFace|^Window\.queryLocalFonts|^Document\.fonts/],
  ['Timing', /^(Performance|MemoryInfo)/], ['Randomness', /^Crypto/], ['Element sizes', /^(Element|HTMLElement|Range|SVGTextContentElement)\./], ['Page state', /^Document\./], ['Browser and device', /./],
];
export const groupOf = api => GROUPS.find(([, r]) => r.test(api))[0];

const SHORT = 200;
// One line of text for a recorded value. Bytes are shown as hex.
export function show(value, kind = '') {
  if (kind === 'boolean') return String(!!value);
  if (Buffer.isBuffer(value) && value.length) return `${kind} ${value.subarray(0, 32).toString('hex')}${value.length > 32 ? '...' : ''}`;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return JSON.stringify(value.length > SHORT ? `${value.slice(0, SHORT)}...` : value) + (value.length > SHORT ? ` (${value.length} characters)` : '');
  return kind;
}

// Finds the record an item was made from. `mark` is its process, stream and sequence.
export function recordAt(file, [process, stream, sequence]) {
  const reader = new RecordingReader(), fd = fs.openSync(file), piece = Buffer.alloc(8 << 20);
  try {
    for (let n; (n = fs.readSync(fd, piece));) { const r = reader.feed(Buffer.from(piece.subarray(0, n))).find(r => r.process === process && r.stream === stream && r.sequence === sequence); if (r) return r; }
  } finally { fs.closeSync(fd); }
  return null;
}

// Numbers up to 11 belong to the browser itself (isolated_world_ids.h); extensions come after.
const worldName = r => r.name || `${r.world <= 11 ? "Brave itself" : "an extension"} (world ${r.world})`;

export class EngineItems {
  #reader = new RecordingReader(); #scripts = new Map(); #realms = new Map(); #functions = new Map(); #outside = new Map(); #keep;
  // `keep` stores a script and returns its number in the store.
  constructor(keep = () => undefined) { this.#keep = keep; }
  cookies = new Set(); // Every cookie name a script has written so far.
  get problems() { return this.#reader.problems; }

  // The same line doing the same thing again in one piece becomes a count.
  feed(bytes) {
    const out = new Map();
    for (const r of this.#reader.feed(bytes)) {
      const at = `${r.process}:${r.stream}`, f = r.fields;
      if (r.kind === 'ScriptSeen') this.#scripts.set(`${at}:${f.script}`, { url: f.url ?? '' });
      if (r.kind === 'FunctionSeen') this.#functions.set(`${at}:${f.script}:${f.line}:${f.column}`, f.name);
      if (r.kind === 'RealmBegin') this.#realms.set(`${at}:${r.realm}`, f);
      if (r.kind !== 'CookieWrite' && r.kind !== 'ApiCall' && r.kind !== 'ScriptCompiled') continue;
      // Code put into the page by a separate world still belongs to that world, and so does what it makes.
      const maker = f.parentRealm && this.#realms.get(`${at}:${f.parentRealm}`), outside = maker ? `${worldName(maker)}, inside the page` : this.#outside.get(`${at}:${f.stack?.[0]?.script}`);
      const stack = (f.stack ?? []).map(s => ({ url: '', ...this.#scripts.get(`${at}:${s.script}`), line: s.line, column: s.column, fn: this.#functions.get(`${at}:${s.script}:${s.line}:${s.column}`) ?? '' })), realm = this.#realms.get(`${at}:${r.realm}`) ?? {};
      const where = { who: stack[0], stack, frame: realm.frame, url: realm.url, time: r.time / 1e6, mark: [r.process, r.stream, r.sequence], ...(realm.url && !realm.frame && { worker: realm.url }), ...(realm.world !== undefined ? { world: worldName(realm) } : outside && { world: outside }) };
      if (r.kind === 'ScriptCompiled') {
        const url = f.url || f.name || '', kind = f.type === 2 ? 'wasm' : f.type === 1 ? 'eval' : /^(blob|data):/.exec(url)?.[1] ?? (url ? 'url' : 'anonymous');
        const script = this.#keep({ ...where, url, kind, source: f.source ?? '', line: f.line, column: f.column });
        this.#scripts.set(`${at}:${f.script}`, { url, ...(script !== undefined && { script }) });
        if (outside) this.#outside.set(`${at}:${f.script}`, outside);
        continue;
      }
      if (r.kind === 'ApiCall') {
        // Calls that are only counted say nothing about the visitor; they stay in the recording.
        if (f.count === undefined) continue;
        const word = /^(get|set) /.exec(f.name)?.[1], made = !f.api || f.api === f.name, api = made ? `new ${f.name}` : `${f.api}.${word ? f.name.slice(4) : f.name}`, group = groupOf(made ? f.name : api);
        const key = JSON.stringify([at, r.realm, api, word, stack[0], f.valueKind, Buffer.isBuffer(f.value) ? f.value.toString('base64') : f.value]), same = out.get(key);
        if (same) { same.count = f.count; continue; }
        out.set(key, { kind: 'take', group, name: api, how: word === 'set' ? 'set' : word ? 'read' : 'called', count: f.count, ...where,
          ...(group !== 'Storage' && { value: show(f.value, f.valueKind), args: (f.arguments ?? []).map(a => show(a.value, a.kind)) }) });
        continue;
      }
      const c = f.api === 'document.cookie' ? parseCookie(f.value) : { name: f.name, size: f.value?.length ?? 0, domain: f.domain, path: f.path, removes: f.api === 'cookieStore.delete' };
      this.cookies.add(c.name);
      const key = JSON.stringify([at, r.realm, 'cookie', c.name, c.removes, stack[0]]), same = out.get(key);
      if (same) { same.count++; same.size = c.size; same.mark = where.mark; continue; }
      out.set(key, { kind: 'store', by: 'script', api: f.api, name: c.name, size: c.size, domain: c.domain || new URL(realm.url ?? 'about:blank').hostname, removes: c.removes, refused: f.result === 0, count: 1, deeper: f.count > f.stack.length, ...where });
    }
    return [...out.values()];
  }
}
