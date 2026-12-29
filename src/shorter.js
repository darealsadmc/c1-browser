// Makes an answer for a model shorter without taking anything away that it needs: long addresses are cut in the middle,
// and shorter still when they come again. The tools that read one thing exactly are left alone.
const WHOLE = new Set(['value', 'request', 'body', 'source', 'show', 'tabs', 'run', 'payload', 'vm', 'recipe', 'page']);
const ADDRESS = /^(?:https?|wss?|blob|file|chrome-extension):\S+$/;
const FIRST = [110, 30]; // Characters kept at the beginning and at the end
const AGAIN = [36, 12];
const CUT = 12; // Fewer are not worth it
const TIME = /(?:^|_)(?:ms|at|seconds)$/;

const cutTo = (url, [head, tail]) =>
  url.length <= head + tail + CUT ? url : `${url.slice(0, head)}…${url.length - head - tail}…${url.slice(-tail)}`;

export function shorter(name, answer) {
  if (WHOLE.has(name)) return answer;
  const seen = new Set();
  const taken = new Map(); // What stands for which address
  let any = false;
  const address = (url) => {
    const short = cutTo(url, seen.has(url) ? AGAIN : FIRST);
    seen.add(url);
    if (short === url) return url;
    // Two addresses must not look the same.
    if ((taken.get(short) ?? url) !== url) return url;
    taken.set(short, url);
    any = true;
    return short;
  };
  const walk = (value, key) => {
    if (typeof value === 'string') return ADDRESS.test(value) ? address(value) : value;
    if (typeof value === 'number')
      return TIME.test(key) && !Number.isInteger(value) ? Math.round(value * 10) / 10 : value;
    if (Array.isArray(value)) return value.map((v) => walk(v, key));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
  };
  const out = walk(answer, '');
  return any && !Array.isArray(out)
    ? { ...out, addresses: '…N… in an address: N characters left out; request, value and source show it whole' }
    : out;
}
