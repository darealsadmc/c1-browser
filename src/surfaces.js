// What a page asked the browser, by surface: each question with what it was given and the requests, cookies and
// messages the answer went into, and the pictures a canvas gave with the recorded calls before them.
import { callsOf } from './counts.js';
import { PACKING } from './flows.js';
import { host, reading } from './names.js';
import { wholeKey } from './whole-values.js';

// Those that tell most about a computer first. What is not here is about the page itself.
export const SURFACES = [
  'Canvas',
  'WebGL and GPU',
  'Audio',
  'Fonts',
  'Browser and device',
  'Screen and window',
  'Element sizes',
  'Time zone and language',
  'Network address',
  'Permissions and media',
  'Battery',
  'Storage',
];
const DRAWN = 40; // Calls before a picture that are listed
const READS = /\.(toDataURL|toBlob|convertToBlob|getImageData|readPixels)$/;
const isDrawing = (i) =>
  i.group === 'Canvas' && i.how === 'called' && !READS.test(i.name) && !/\.getContext$/.test(i.name);
const isQuestion = (i) => i.kind === 'take' && i.how !== 'set' && !i.world && !i.own && i.group !== PACKING;

// Width and height of a PNG are the first two numbers in it.
function sizeOf(url) {
  const [, data] = /^data:image\/png;base64,([\w+/]{32})/.exec(url) ?? [];
  if (!data) return undefined;
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

// Where the answers went: number of a reading -> [{ id, kind, to, field, how, sure }].
async function goalsOf(session, page) {
  const out = new Map();
  for (const item of session.items) {
    if (!['send', 'store', 'message'].includes(item.kind) || (page !== undefined && item.page !== page)) continue;
    for (const { from, field, how, sure } of await session.readingsIn(item.id)) {
      if (!out.has(from)) out.set(from, []);
      const to = item.kind === 'send' ? host(item.url) : (item.name ?? '');
      out.get(from).push({ id: item.id, kind: item.kind, to, field, how, sure });
    }
  }
  return out;
}

function questionsIn(session, items, goals) {
  const same = Map.groupBy(items, (i) => `${reading(i)} ${wholeKey(session, i)}`);
  return [...same.values()].map((list) => ({
    api: reading(list[0]),
    name: list[0].name,
    args: list[0].args?.join(', ') ?? '',
    value: list.find((i) => i.value !== undefined)?.value,
    calls: list.reduce((n, i) => n + callsOf(i), 0),
    first: list[0].id,
    at: list[0].at,
    who: list[0].who,
    into: list.flatMap((i) => goals.get(i.id) ?? []),
  }));
}

function picturesIn(session, items, goals) {
  const out = new Map();
  let since = 0; // The place in `items` after the last time a picture was read
  items.forEach((item, n) => {
    if (!READS.test(item.name)) return;
    const value = session.raws.get(item.id)?.value;
    const drawn = items.slice(since, n).filter((i) => isDrawing(i) && i.pid === item.pid);
    since = n + 1;
    if (typeof value !== 'string' || !value.startsWith('data:image/')) return;
    const known = out.get(value);
    if (known) {
      known.calls += callsOf(item);
      known.into.push(...(goals.get(item.id) ?? []));
      return;
    }
    out.set(value, {
      id: item.id,
      api: item.name,
      url: value,
      ...sizeOf(value),
      calls: callsOf(item),
      at: item.at,
      who: item.who,
      drawn: drawn.slice(-DRAWN).map((i) => ({ id: i.id, name: i.name, args: i.args?.join(', ') ?? '' })),
      into: [...(goals.get(item.id) ?? [])],
    });
  });
  return [...out.values()];
}

// items: the events the view is about. Gives { surfaces: [{ name, apis, calls, questions }], pictures, isCut }.
// A question or picture `isMissed` when some answers of its API were not compared with what was sent. isCut: something
// that was sent held more values than are looked at.
export async function surfacesOf(session, items, page) {
  const goals = await goalsOf(session, page);
  const { missed, isCut } = await session.ends(page);
  const marked = (list, nameOf) => list.map((q) => ({ ...q, ...(missed.has(nameOf(q)) && { isMissed: true }) }));
  const asked = items.filter(isQuestion);
  const groups = Map.groupBy(asked, (i) => i.group);
  const surfaces = SURFACES.filter((name) => groups.has(name)).map((name) => {
    const mine = groups.get(name);
    const questions = marked(questionsIn(session, mine, goals), (q) => q.name);
    return {
      name,
      apis: new Set(mine.map((i) => i.name)).size,
      calls: questions.reduce((n, q) => n + q.calls, 0),
      questions,
    };
  });
  return { surfaces, pictures: marked(picturesIn(session, asked, goals), (p) => p.api), isCut };
}
