// How things are said on the C1 page, and the one way elements are made: always from text, never from HTML, because nearly every
// text here was written by the site being studied.
// Each has a lane in the timeline.
export const KINDS = { run: 'Script time', take: 'Readings', send: 'Requests', store: 'Cookies', message: 'Messages' };
// These are only events.
export const OTHER_KINDS = { wasm: 'WASM calls', pause: 'Stops', crash: 'Crashes', agent: 'What agents did' };

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node[name] = value; // A property, so that morph.js can hand it on
    else if (name === 'width') node.style.width = value;
    else if (name === 'left') node.style.marginLeft = value;
    else node.setAttribute(name, value === true ? '' : value);
  }
  node.append(...children.filter(c => c !== undefined && c !== null && c !== false).map(c => (c instanceof Node ? c : String(c))));
  return node;
}

export const bytes = n => {
  if (n < 1000) return `${n} B`;
  return n < 1e6 ? `${(n / 1e3).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`;
};
export const millis = n => {
  if (!n) return '0 ms';
  if (n < 1) return `${n.toFixed(2)} ms`;
  return n < 1000 ? `${n.toFixed(n < 10 ? 1 : 0)} ms` : `${(n / 1000).toFixed(1)} s`;
};
export const count = n => (n < 10000 ? n.toLocaleString('en') : new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n));
export const plural = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
export const clock = ms => new Date(ms).toLocaleTimeString([], { hour12: false });

export function host(url) {
  if (url?.startsWith('webrtc:')) return 'WebRTC, straight to another computer';
  try {
    return new URL(url).host || url.slice(0, 40);
  } catch {
    return url || '';
  }
}
export function file(url) {
  if (!url) return 'code made while running';
  try {
    const u = new URL(url);
    if (u.protocol === 'blob:') return `${new URL(u.pathname).host}/blob ${u.pathname.split('/').at(-1).slice(0, 8)}`;
    if (!u.protocol.startsWith('http')) return url.slice(0, 60);
    return u.pathname === '/' ? u.host : `${u.host}${u.pathname}`;
  } catch {
    return url;
  }
}
// The end of an address says more than its middle.
export function shortFile(url) {
  const whole = file(url);
  const parts = whole.split('/');
  return parts.length > 3 ? `${parts[0]}/…/${parts.at(-1) || parts.at(-2)}` : whole;
}
// Two lines for a script: its own name, and where it came from.
export function nameAndPlace(url) {
  const whole = file(url);
  const cut = whole.replace(/\/$/, '').lastIndexOf('/');
  return cut < 0 ? [whole, ''] : [whole.slice(cut + 1), whole.slice(0, cut)];
}
// What Chromium's most common network error numbers mean.
const ERRORS = { '-2': 'failed', '-3': 'cancelled', '-7': 'timed out', '-20': 'blocked by the browser', '-21': 'network changed', '-27': 'blocked by its answer', '-100': 'connection closed', '-101': 'connection reset', '-102': 'connection refused', '-105': 'name not found', '-106': 'offline', '-118': 'connection timed out' };
export const failure = item => item.error && (ERRORS[/-\d+/.exec(item.error)?.[0]] ?? item.error);
const spoken = name => name.replace(/^V8/, '').replace(/_(AttributeGetter|Method|Constructor|AttributeSetter)$/, '').replaceAll('_', '.');
// What a call gave back, when it gave something back.
export const valueOf = item => (item.value === undefined || item.value === 'undefined' ? '' : String(item.value));
export const reading = item => (item.how ? item.name : spoken(item.name));
export const place = who => (who ? `${who.fn && !who.fn.startsWith('(') ? `${who.fn}() in ` : ''}${shortFile(who.url)}${who.line ? `:${who.line}` : ''}` : '');

const SAY = {
  run: i => `${i.who?.fn || '(no name)'}${i.count > 1 ? ` ran ${count(i.count)} times` : ' ran'}`,
  take: i => `${i.how === 'called' ? 'Called' : 'Read'} ${reading(i)}`,
  send: i => `${i.method} ${file(i.url)}`,
  store: i => `${i.removes ? 'Removed' : 'Wrote'} cookie ${i.name || '(no name)'}`,
  message: i => (i.how === 'sent' ? 'Sent a message' : 'Received a message'),
  wasm: i => `${i.how === 'called into' ? 'Called into WASM' : 'WASM called out'}: ${i.name}${i.args ? `(${i.args.join(', ')})` : ''}`,
  pause: i => `Stopped after ${i.name}`,
  crash: i => `${i.part ? 'A frame of the page' : 'The page'} ${i.name}`,
  agent: i => `An agent ${i.name}`,
};
export const say = item => SAY[item.kind](item);

const UNDER = {
  run: i => `${millis(i.ms)} · ${place(i.who)}`,
  take: i => [valueOf(i).slice(0, 90), place(i.who)].filter(Boolean).join(' · '),
  send: i => [failure(i) ?? i.status ?? 'waiting', i.sent ? `${bytes(i.sent)} sent` : '', i.received ? `${bytes(i.received)} received` : '', i.who ? place(i.who) : ''].filter(Boolean).join(' · '),
  store: i => `${i.domain ?? ''}${i.refused ? ' · refused' : ''} · ${i.by === 'server' ? 'by a server' : place(i.who)}`,
  message: i => String(i.value ?? '').slice(0, 120),
  wasm: i => [i.threw ? 'threw' : valueOf(i) && `gave ${valueOf(i)}`, i.memory?.text && JSON.stringify(i.memory.text).slice(0, 80), `${count(i.total)} so far`, place(i.who)].filter(Boolean).join(' · '),
  pause: i => `${i.over ? 'went on again' : 'stands still'} · ${place(i.who)}`,
  crash: i => [i.because, i.code, i.who && `last seen in ${place(i.who)}`].filter(Boolean).join(' · '),
  agent: i => i.value ?? '',
};
export const under = item => UNDER[item.kind](item);
