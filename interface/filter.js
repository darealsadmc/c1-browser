// The filter field. Words must all fit; a minus excludes. A word can name a field:
//   host:cloudflare status:4xx down:>10k api:getParameter -type:font fn:apply script:54 /regular expression/
import { failure, file, host, opOf, reading, targetOf, valueOf } from './format.js';

const FIELDS = {
  op: i => opOf(i), kind: i => i.kind, api: i => (i.kind === 'take' ? reading(i) : ''), value: valueOf, args: i => i.args?.join(' ') ?? '', fn: i => i.who?.fn ?? '',
  script: i => i.who?.script ?? i.who?.url ?? '', src: i => i.who?.url ?? '', host: i => (i.kind === 'send' ? host(i.url) : i.domain ?? ''), url: i => i.url ?? '', path: i => (i.kind === 'send' ? URL.parse(i.url)?.pathname ?? '' : ''),
  method: i => i.method ?? '', type: i => i.holds ?? i.type ?? '', cat: i => i.group ?? '', worker: i => i.worker ?? '', world: i => i.world ?? '', party: i => i.party ?? '', error: i => failure(i) ?? '',
};
const NUMBERS = { status: i => i.status, up: i => i.sent, down: i => i.received, took: i => i.took, ms: i => i.ms, n: i => i.count ?? 1, pid: i => i.pid, id: i => i.id, t: (i, start) => i.at - start };
export const NAMES = [...Object.keys(FIELDS), ...Object.keys(NUMBERS)];

const SIZE = { k: 1e3, m: 1e6, s: 1e3 };
function numeric(of, text) {
  if (/^[1-5]xx$/i.test(text)) return (i, start) => Math.floor((of(i, start) ?? 0) / 100) === Number(text[0]);
  const [, how = '=', digits, unit] = /^(>=|<=|>|<|=)?(\d+(?:\.\d+)?)(k|m|s)?$/i.exec(text) ?? [];
  if (digits === undefined) return () => false;
  const than = digits * (SIZE[unit?.toLowerCase()] ?? 1);
  const fits = { '>': n => n > than, '<': n => n < than, '>=': n => n >= than, '<=': n => n <= than, '=': n => n === than }[how];
  return (i, start) => fits(of(i, start) ?? NaN);
}

const everything = i => [opOf(i), targetOf(i), valueOf(i), i.who?.fn, file(i.who?.url, i.who?.script), i.who?.url, i.url, i.group, i.domain].filter(Boolean).join('\n').toLowerCase();
const has = (of, text) => i => String(of(i)).toLowerCase().includes(text);

function term(text) {
  const [, name, rest] = /^([a-z]+):(.+)$/s.exec(text) ?? [];
  if (name in NUMBERS) return numeric(NUMBERS[name], rest);
  // A number names one script, anything else a part of its address.
  if (name === 'script' && /^\d+$/.test(rest)) return i => i.who?.script === Number(rest);
  if (name === 'script') return has(FIELDS.src, rest.toLowerCase());
  if (name in FIELDS) return has(FIELDS[name], rest.toLowerCase());
  const [, pattern] = /^\/(.+)\/$/s.exec(text) ?? [];
  if (pattern) {
    try {
      const re = new RegExp(pattern, 'i');
      return i => re.test(everything(i));
    } catch { /* Half typed. Until it is whole it is plain text. */ }
  }
  return has(everything, text.toLowerCase());
}

// Gives back (item, start of the page) -> whether it fits.
export function filterOf(query) {
  const terms = [...query.matchAll(/(-?)((?:[a-z]+:)?"[^"]*"|\S+)/g)].map(([, not, text]) => [!!not, text.replaceAll('"', '')]).filter(([, t]) => t && !/^[a-z]+:$/.test(t));
  const tests = terms.map(([not, text]) => [not, term(text)]);
  return (item, start = 0) => tests.every(([not, fits]) => fits(item, start) !== not);
}
// What the filter field has to hold so that only `value` of this field is left.
export const only = (name, value) => `${name}:${/\s/.test(value) ? `"${value}"` : value}`;
