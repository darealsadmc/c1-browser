// What somebody wants to be told about, and where a page should stop. The browser keeps the text and only understands
// the stops.
import { listenedFor } from './listeners.js';

const MOST = 100;
export const ON = {
  take: 'reads',
  send: 'sends to',
  store: 'writes the cookie',
  message: 'sends a message with',
  wasm: 'calls the WASM function',
};

export function parseRules(text) {
  let all = {};
  try {
    all = JSON.parse(text) ?? {};
  } catch {}
  const watch = (Array.isArray(all.watch) ? all.watch : [])
    .filter((r) => r && r.on in ON && typeof r.what === 'string')
    .slice(0, MOST)
    .map(({ on, what, site }) => ({ on, what, site: String(site ?? '') }));
  return { watch, stop: (Array.isArray(all.stop) ? all.stop : []).map(stopRule).filter(Boolean).slice(0, MOST) };
}
// Older files hold only names. Empty conditions fit everything; the engine compares the site without its port.
export function stopRule(rule) {
  if (typeof rule === 'string') return stopRule({ name: rule });
  if (typeof rule?.name !== 'string') return null;
  const text = (key) =>
    String(rule[key] ?? '')
      .trim()
      .slice(0, 500);
  return {
    name: rule.name,
    site: text('site')
      .replace(/^\w+:\/\//, '')
      .replace(/[:/].*$/, ''),
    script: text('script'),
    function: text('function'),
    ...(Number.isInteger(rule.tape) && Number.isInteger(rule.call) && { tape: rule.tape, call: rule.call }),
    skip: Math.min(1e9, Math.max(0, Math.floor(Number(rule.skip)) || 0)),
  };
}

const hostOf = (url) => (URL.canParse(url) ? new URL(url).host : '');
export const subject = (item) =>
  ({ take: item.name, send: hostOf(item.url), store: item.name, message: item.name, wasm: item.name })[item.kind] ?? '';

// `page` is the address of the page the item belongs to.
export function matches(rule, item, page) {
  if (item.kind !== rule.on || item.own || item.world || (item.kind === 'message' && item.how !== 'sent')) return false;
  if (rule.site && hostOf(page) !== rule.site) return false;
  return subject(item).toLowerCase().includes(rule.what.toLowerCase());
}
export const inWords = (rule) => `${rule.site || 'any site'} ${ON[rule.on]} ${rule.what || 'anything'}`;

// The names under which the engine knows a reading. A constructor has no interface of its own.
export function stopNames(item) {
  if (item.kind === 'store' && item.by === 'script') return [item.api.replace(/^document\./, 'Document.')];
  if (item.kind !== 'take' || listenedFor(item.name)) return [];
  const made = /^new (.+)/.exec(item.name)?.[1];
  return made ? [`.${made}`, `${made}.${made}`] : [item.name];
}
