// Takes apart what a site sends: JSON, form fields, percent signs and base64, also inside each other.
const DEEP = 8;
const NESTED = 60;
const MOST = 5000;
const strict = new TextDecoder('utf-8', { fatal: true });

export function textOf(bytes) {
  try {
    const text = strict.decode(bytes);
    // eslint-disable-next-line no-control-regex
    return /[\0-\x08\x0e-\x1f]/.test(text) ? undefined : text;
  } catch {
    return undefined;
  }
}
// base64 in one spelling: sites also use the one for addresses, and leave out the "=" at the end.
export const plainBase64 = text => text.replaceAll('-', '+').replaceAll('_', '/').replace(/=+$/, '');
export function fromBase64(text) {
  try {
    return Uint8Array.from(atob(plainBase64(text)), c => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function open(text) {
  if (/^\s*[[{"]/.test(text)) {
    try {
      return { value: JSON.parse(text), how: 'JSON' };
    } catch {}
  }
  if (/^[^\s=&{["]+=[^\s]*$/.test(text) && !/^[\w+/-]+=+$/.test(text)) {
    const fields = {};
    for (const [name, value] of new URLSearchParams(text)) fields[name in fields ? `${name} (again)` : name] = value;
    return { value: fields, how: 'form' };
  }
  if (/%[0-9a-f]{2}/i.test(text)) {
    try {
      return { value: decodeURIComponent(text), how: 'percent' };
    } catch {}
  }
  if (/^[\w+/-]{12,}={0,2}$/.test(text)) {
    const bytes = fromBase64(text);
    const inner = bytes && textOf(bytes);
    if (inner) return { value: inner, how: 'base64' };
  }
  return undefined;
}

// 40 letters that nothing opened: base64 or hex of something, or a random name.
const CLOSED = /^[\w+/-]{40,}={0,2}$/;
// Whether a body can be read as it is: `as` JSON or form, and `closed` are the fields whose values cannot.
export function readable(text) {
  const how = open(text)?.how;
  if (how !== 'JSON' && how !== 'form') return undefined;
  const closed = leaves(text).filter((l) => !l.opened && CLOSED.test(l.text));
  return { as: how, closed: closed.map((l) => l.at) };
}

// Every value in there with the way to it, such as `data (base64).screen.width`. A wrapped value is listed closed and opened.
export function leaves(value) {
  const out = [];
  const walk = (v, at, opened, nested) => {
    if (out.length >= MOST || nested > NESTED) return;
    if (v && typeof v === 'object') {
      for (const [name, inner] of Object.entries(v)) walk(inner, at ? `${at}.${name}` : name, opened, nested + 1);
      return;
    }
    const text = String(v);
    const inside = typeof v === 'string' && opened < DEEP && v.length > 3 && open(v);
    out.push({ at, text, ...(inside && { opened: true }) });
    if (inside) walk(inside.value, inside.how === 'JSON' || inside.how === 'form' ? at : `${at} (${inside.how})`.trim(), opened + 1, nested + 1);
  };
  walk(value, '', 0, 0);
  return out;
}

// The same as one value: what was wrapped stands opened under its name with the wrapping, `d (base64)`.
export function decoded(text) {
  const walk = (v, opened, nested) => {
    if (nested > NESTED) return v;
    if (Array.isArray(v)) return v.map((inner) => walk(inner, opened, nested + 1));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([name, inner]) => named(name, inner, opened, nested + 1)));
    const inside = typeof v === 'string' && opened < DEEP && v.length > 3 && open(v);
    if (!inside) return v;
    const value = walk(inside.value, opened + 1, nested + 1);
    return isWrapped(inside) ? { [`(${inside.how})`]: value } : value;
  };
  const named = (name, v, opened, nested) => {
    const value = walk(v, opened, nested);
    // One wrapping is written behind the name, so that the way to a value reads like that of a field.
    const [only] = typeof v === 'string' && value && typeof value === 'object' ? Object.keys(value) : [];
    return only?.startsWith('(') && Object.keys(value).length === 1 ? [`${name} ${only}`, value[only]] : [name, value];
  };
  return walk(text, 0, 0);
}
const isWrapped = ({ how }) => how !== 'JSON' && how !== 'form';
