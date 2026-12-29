// Who asked for a request that no script made: the HTML or a style sheet, at which line and column, or the browser
// itself. The recorder has no stack for these, but it has the files, and one of them holds the address.
import { addressesIn } from './addresses.js';
import { unpackLater } from './platform.js';

const NO_SCRIPT = /^no script initiator/;
const HTML = 'the HTML asked for it';
const STEPS = {
  css: 'a style sheet asked for it',
  link: 'a header of the page asked for it',
  outside: 'no page asked for it: address bar, bookmark or another program',
  preflight: 'the browser asked first whether a request is allowed',
  icon: 'the browser looks for an icon there by itself',
};
export const ASKED = [HTML, ...Object.values(STEPS)];

const DEEPEST = 6; // Frames in frames, style sheets in style sheets
const LARGEST = 8 << 20;
const headerOf = (list, name) => list?.find(([k]) => k.toLowerCase() === name)?.[1];
const originOf = (url) => URL.parse(url)?.origin;
const plain = (url) => url.split('#')[0];

function placeOf(text, at) {
  const before = text.slice(0, at);
  return { line: before.split('\n').length, column: at - before.lastIndexOf('\n') };
}

const known = new WeakMap(); // Session -> item id -> { text, addresses }
async function fileOf(session, item) {
  if (!known.has(session)) known.set(session, new Map());
  const files = known.get(session);
  if (files.has(item.id)) return files.get(item.id);
  const kept = session.bodies.get(item.id);
  if (!item.done || !kept?.body?.length || kept.body.length > LARGEST) return null;
  const bytes = kept.packed ? await unpackLater(kept.packed, kept.body) : kept.body;
  const text = bytes ? new TextDecoder().decode(bytes) : '';
  const file = { text, addresses: addressesIn(text, item.url, kindOf(item) === 'css') };
  files.set(item.id, file);
  return file;
}
const kindOf = ({ headers }) => /^text\/(html|css)/i.exec(headerOf(headers, 'content-type') ?? '')?.[1].toLowerCase();

// The steps from a request outwards, or null when the recording does not say. `request` is an item of a session.
export async function askedBy(session, request, deep = 0) {
  if (deep > DEEPEST || !request.why?.some((w) => NO_SCRIPT.test(w.gap ?? ''))) return null;
  const further = async (item) => (await askedBy(session, item, deep + 1)) ?? item.why;
  const url = plain(request.url);
  const sent = (name) => headerOf(request.sentHeaders, name);
  const others = session.items.filter((i) => i.kind === 'send' && i !== request);

  if (request.method === 'OPTIONS' && sent('access-control-request-method')) {
    const real = others.find((i) => i.id > request.id && plain(i.url) === url && i.method !== 'OPTIONS');
    return [{ what: STEPS.preflight }, ...(real ? await further(real) : [])];
  }
  if (sent('sec-fetch-site') === 'none' && sent('sec-fetch-dest') === 'document') return [{ what: STEPS.outside }];

  const referrer = plain(sent('referer') ?? '');
  // A request that was sent on to another address has lost its page. Then the site has to be the one that it names.
  const fits = (i) => (request.page ? i.page === request.page : referrer && originOf(i.url) === originOf(referrer));
  const near = others.filter((i) => i.at <= request.at && kindOf(i) && fits(i));
  // The file that the request names itself comes first.
  near.sort((a, b) => (plain(b.url) === referrer) - (plain(a.url) === referrer) || b.at - a.at);
  for (const item of near) {
    const file = await fileOf(session, item);
    const at = file?.addresses.get(url);
    if (at !== undefined) {
      const who = { url: item.url, ...placeOf(file.text, at) };
      return [{ what: kindOf(item) === 'css' ? STEPS.css : HTML, who }, ...(await further(item))];
    }
    const links = headerOf(item.headers, 'link') ?? '';
    const named = [...links.matchAll(/<([^>]*)>/g)].some(([, a]) => plain(URL.parse(a, item.url)?.href ?? '') === url);
    if (named) return [{ what: STEPS.link, who: { url: item.url } }, ...(await further(item))];
  }
  if (sent('sec-fetch-dest') === 'image' && URL.parse(url)?.pathname === '/favicon.ico') return [{ what: STEPS.icon }];
  return null;
}
