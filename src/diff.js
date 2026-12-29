import { createHash } from 'node:crypto';
import { digitsOf, exactJson } from './exact-json.js';
import { formFields, isForm } from './unwrap.js';

// Turns a label or "1,2,3" into captures. Watched sessions often share a label with captures of the same site but have no requests to compare.
export function pick(store, s) {
  if (s === undefined) return [];
  const isLive = i => !!JSON.parse(i.config ?? '{}').live, byId = /^\d+(,\d+)*$/.test(s);
  const found = byId ? s.split(',').map(n => store.instance(Number(n))) : store.all('SELECT * FROM instances WHERE label=? AND ended IS NOT NULL', s).filter(i => !isLive(i));
  const live = found.find(isLive);
  if (live) throw new Error(`Instance ${live.id} is a watched session, which diff cannot compare; use capture`);
  if (!found.length) throw new Error(`No captures labelled "${s}"`);
  return found.map(i => i.id);
}

const isText = b => !b.includes(0) && Buffer.from(b.toString('utf8')).equals(b);
const summary = b => `<${b.length} bytes sha256:${createHash('sha256').update(b).digest('hex').slice(0, 16)}>`;

// Flattens a value to path -> string, looking inside JSON strings and base64-wrapped JSON.
function flatten(v, at, out, depth = 0) {
  if (typeof v === 'string' && depth < 8) {
    let inner;
    if (/^\s*[[{]/.test(v)) try { inner = exactJson(v); } catch {}
    if (inner) return flatten(inner, `${at}(json)`, out, depth + 1);
    if (v.length > 7 && /^[\w+/-]+=*$/.test(v)) {
      const d = Buffer.from(v, 'base64').toString();
      if (/^\s*[[{]/.test(d)) try { return flatten(exactJson(d), `${at}(b64)`, out, depth + 1); } catch {}
    }
  }
  if (v && typeof v === 'object' && digitsOf(v) === undefined && Object.keys(v).length) for (const [k, x] of Object.entries(v)) flatten(x, `${at}.${k}`, out, depth + 1);
  else out[at] = typeof v === 'string' ? v : JSON.stringify(v);
}

export function fields(store, instance) {
  const out = {}, count = {};
  for (const r of store.all("SELECT * FROM requests WHERE instance=? AND type<>'Preflight' ORDER BY id", instance)) {
    if (!/^https?:/.test(r.url)) continue;
    const u = new URL(r.url), base = `${r.method} ${u.origin}${u.pathname}`;
    const n = count[base] = (count[base] ?? 0) + 1, key = `${base}#${n}`;
    out[`${key} status`] = String(r.status ?? r.error);
    for (const [k, v] of Object.entries(formFields(u.search.slice(1)))) flatten(v, `${key} query.${k}`, out);
    for (const [k, v] of Object.entries(JSON.parse(r.req_headers ?? '{}'))) out[`${key} header.${k.toLowerCase()}`] = String(v);
    if (!r.req_body) continue;
    const body = store.get(r.req_body);
    if (!isText(body)) { out[`${key} body`] = summary(body); continue; }
    const s = body.toString();
    if (isForm(s)) for (const [k, v] of Object.entries(formFields(s))) flatten(v, `${key} body.${k}`, out);
    else flatten(s, `${key} body`, out);
  }
  return out;
}

// constant: same everywhere. machine: stable within each group, differs between them. signal: changes from run to run.
export function diff(store, a, b = []) {
  const groups = [a, b].filter(g => g.length).map(g => g.map(i => fields(store, i)));
  const keys = [...new Set(groups.flat().flatMap(Object.keys))].sort();
  // One run in a group gives no noise floor, so a difference there cannot be attributed.
  const floor = groups.every(g => g.length > 1);
  return keys.map(field => {
    const values = groups.map(g => [...new Set(g.map(f => f[field] ?? '<absent>'))]);
    const all = new Set(values.flat());
    const kind = all.size === 1 ? 'constant' : values.some(v => v.length > 1) ? 'signal' : floor ? 'machine' : 'unknown';
    return { field, kind, values };
  });
}
