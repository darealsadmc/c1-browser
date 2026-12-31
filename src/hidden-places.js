// Whose each thing in a recording is, for the sites a person hides from agents. A script made by eval has no address,
// and about:srcdoc or a blob does not always say one either, so the place itself is asked: its origin, its address, and
// then the frame or worker that made it.
//
// A place is a list of sites: [] when it is of none, and with NOBODY_KNOWN in it when nothing says whose it is. It does
// not depend on what is hidden, so it can be saved with a session (held-back.js) and asked again whenever that changes.
import { addressesIn, covers, siteInside } from './sites.js';

export const NOBODY_KNOWN = 'unknown';
/**
 * In the place of a request of which no record says who asked. It counts for the request, and not for the whole
 * session.
 */
export const NO_ASKER = 'no asker';
/**
 * In the place of everything of a private window. Agents never see that, whatever the person chose, so it stands in
 * their list of what is hidden and never in the file of the person's choices. No site can have such a name.
 */
export const PRIVATE = 'private window';
/** The same for a request or a cookie, which counts for itself and not for the whole session, as NO_ASKER does. */
export const SENT_IN_PRIVATE = 'sent in a private window';
/** What an agent may not see: the sites the person has hidden, and private windows. */
export const forAgents = (sites) => [...sites, PRIVATE];
const UNKNOWN = [NOBODY_KNOWN];
const JUST_PRIVATE = [PRIVATE];
const PRIVATE_UNKNOWN = [NOBODY_KNOWN, PRIVATE];
const FOR_ITSELF = new Set([NO_ASKER, SENT_IN_PRIVATE]);
const SAYS_NOTHING = /^(blob:|data:|about:|$)/i;

/** Whether a site is hidden, and not only private windows. Then what nobody knows the site of is out as well. */
export const hidesSites = (hidden) => hidden.some((site) => site !== PRIVATE);
const isPrivate = (site) => site === PRIVATE || site === SENT_IN_PRIVATE;
/**
 * The one decision: whether nothing of this place may be told while these are hidden. A place that was never written
 * down is not told either, while that is a site.
 */
export const isOut = (place, hidden) => {
  if (!hidden.length) return false;
  if (hidden.includes(PRIVATE) && place?.some(isPrivate)) return true;
  if (!hidesSites(hidden)) return false;
  return !place || place.some((site) => site === NOBODY_KNOWN || site === NO_ASKER || covers(hidden, site));
};

const NOTHING = [];
const named = new Map(); // Address -> its site. The same few come with every event
function siteAt(address) {
  if (!named.has(address)) {
    if (named.size > 2000) named.clear();
    named.set(address, siteInside(address));
  }
  return named.get(address);
}
/** The sites these addresses name. */
export function sitesOf(...addresses) {
  const sites = addresses.map(siteAt).filter(Boolean);
  return sites.length ? both(sites) : NOTHING;
}
/** Those of the addresses in headers, given as { name: value } or [[name, value]]. */
export const sitesInHeaders = (headers) =>
  sitesOf(...(Array.isArray(headers) ? headers : Object.entries(headers ?? {})).flatMap(([, v]) => addressesIn(v)));
const both = (...places) => [...new Set(places.flat())];
// The path of a frame in a frame, such as 0/2/1: the outermost page is 0.
const isNested = (path = '') => path.split('/').length !== 2;

/** What an address alone says of whose a place is. Undefined for one that says nothing, such as about:srcdoc. */
export const ownPlace = (url = '', origin = '') => {
  const known = sitesOf(origin, url);
  return known.length || !SAYS_NOTHING.test(url) ? known : undefined;
};

const saysPrivate = (kind, flags = 0) => (kind === 'StreamBegin' ? flags & 2 : flags & 1) > 0;
const withWindow = (place, { flags }) => (saysPrivate('RealmBegin', flags) ? both(place, JUST_PRIVATE) : place);

/**
 * A frame is of its own site and of every page around it: what runs in it can read their addresses, and what it did was
 * done in them. Records of two processes can come in the other order, so what is around is looked up when somebody
 * asks, and ahead() takes the pages that are read already but not told yet (ahead.js).
 */
export class RealmPlaces {
  #places = new WeakMap(); // Fields of a RealmBegin -> { own, top, time, isDeep, last }
  #byPath = new Map(); // Process and path -> Map of outermost frame -> fields
  #byFrame = new Map(); // Process and frame -> fields of the document that is there
  #inPage = new Map(); // Outermost frame -> all sites that ever were in it
  #outermost = new Map(); // Outermost frame -> [{ time, own }] of the documents that were in it, by time
  #isKnown = new WeakSet(); // Fields that ahead() has taken
  #privately = new Set(); // Processes of private windows. All pages of a process are of one profile
  #inner = []; // What is known of the frames in a page
  #unknown = 0; // Of the others
  #now = 0;

  /** Frames and workers of which nothing says whose they are. */
  get unknown() {
    return this.#unknown + this.#inner.filter((known) => !known.isUnknown && this.#around(known) === UNKNOWN).length;
  }

  /** The document of a page or frame, before anybody asks whose something is that ran at that time. */
  ahead(realm, time) {
    const { url, origin, world, frame, top = frame } = realm;
    if (world !== undefined || !frame || this.#isKnown.has(realm)) return;
    this.#isKnown.add(realm);
    const own = ownPlace(url, origin);
    if (own) this.#inPage.set(top, both(this.#inPage.get(top) ?? [], withWindow(own, realm)));
    if (frame !== top) return;
    // An empty document is around nothing yet: the page that a frame is in is still to come, or was never seen.
    const documents = [...(this.#outermost.get(top) ?? []), { time, own: withWindow(own ?? UNKNOWN, realm) }];
    this.#outermost.set(top, documents.sort((a, b) => a.time - b.time)); // prettier-ignore
  }

  /** Each StreamBegin and RealmBegin. The first is there also when the second was lost. */
  began({ kind, process, fields }) {
    if (saysPrivate(kind, fields.flags)) this.#privately.add(process);
  }
  isPrivate(process) {
    return this.#privately.has(process);
  }

  /** The fields of a RealmBegin, and when it was. The one that made a place is always told before it. */
  add(process, realm, time = ++this.#now) {
    const { world, frame, top = frame, path } = realm;
    this.ahead(realm, time);
    const own = withWindow(this.#ownOf(process, realm), realm);
    const isInner = !!frame && frame !== top;
    const isUnknown = own.includes(NOBODY_KNOWN);
    const known = { own, top: isInner ? top : undefined, time, isDeep: isInner && isNested(path), isUnknown };
    this.#places.set(realm, known);
    if (world !== undefined) return;
    if (isUnknown) this.#unknown++;
    if (isInner) this.#inner.push(known);
    if (frame) {
      this.#byFrame.set(`${process} ${frame}`, realm);
      this.#inPage.set(top, both(this.#inPage.get(top) ?? [], own));
    }
    if (!path) return;
    const key = `${process} ${path}`;
    if (!this.#byPath.has(key)) this.#byPath.set(key, new Map());
    this.#byPath.get(key).set(realm.top, realm);
  }
  #ownOf(process, realm) {
    const { url, origin, world, frame, top } = realm;
    const own = ownPlace(url, origin);
    // Code of an extension or of the browser reads the document of the frame it is in.
    const inside = world === undefined ? undefined : this.#byFrame.get(`${process} ${frame}`);
    if (inside) return both(own ?? [], this.of(inside));
    return own ?? (frame && frame === top ? NOTHING : this.#makersOf(process, realm));
  }
  #makersOf(process, { frame, top, path = '' }) {
    const makers = this.#byPath.get(`${process} ${path.replace(/\/?[^/]+$/, '')}`) ?? new Map();
    // A worker does not say in which page its path is.
    const said = makers.has(top) ? [makers.get(top)] : frame ? [] : [...makers.values()];
    return said.length ? both(...said.map((maker) => this.of(maker))) : [NOBODY_KNOWN];
  }
  // The document around it at that time, or the first one when its record is the later one.
  #around({ top, time }) {
    const documents = this.#outermost.get(top);
    return (documents?.findLast((d) => d.time <= time) ?? documents?.[0])?.own ?? UNKNOWN;
  }

  /** Of a realm that no record began, nobody knows whose it is. Without a realm nothing ran there. */
  of(realm, process) {
    const isIn = this.isPrivate(process);
    if (!realm) return isIn ? JUST_PRIVATE : NOTHING;
    const known = this.#places.get(realm);
    if (!known) return isIn ? PRIVATE_UNKNOWN : UNKNOWN;
    if (known.top === undefined) return known.own;
    const around = this.#around(known);
    // A path does not say for certain which frame is the one around, because they are counted in each process.
    const between = known.isDeep ? this.inPage(known.top) : NOTHING;
    const { last } = known;
    if (last?.around === around && last.between === between) return last.place;
    const place = both(known.own, around, between.filter((site) => site !== NOBODY_KNOWN)); // prettier-ignore
    known.last = { around, between, place };
    return place;
  }
  /**
   * Every site of the frames that were in a page, by its outermost frame. For what does not say which of them it is of.
   */
  inPage(top) {
    return this.#inPage.get(top) ?? NOTHING;
  }
}

/** Whose the things of a recording are: each has all sites that were ever named for it. */
export class Owners {
  #places = new WeakMap();
  /** Every site that was named, also for no thing. That nobody knows whose something is needs a thing. */
  sites = new Set();
  /** Outermost frame -> the site of the document in it. */
  pages = new Map();
  add(thing, ...places) {
    let place = thing && this.#places.get(thing);
    for (const sites of places) {
      // An empty document begins in the process of a frame of another site, with nothing in it and no word of its
      // maker.
      for (const site of sites) if (!FOR_ITSELF.has(site) && (thing || site !== NOBODY_KNOWN)) this.sites.add(site);
      if (!place)
        place = sites; // Shared by all that are of the same place
      else if (sites.some((site) => !place.includes(site))) place = both(place, sites);
    }
    if (thing) this.#places.set(thing, place ?? NOTHING);
  }
  of(thing) {
    return this.#places.get(thing);
  }
}

/** The same with the sites that are hidden now. */
export class HiddenPlaces {
  #sites;
  #realms = new RealmPlaces();
  #verdicts = new WeakMap(); // Place -> whether it is out
  constructor(sites = []) {
    this.#sites = sites;
  }
  get unknown() {
    return hidesSites(this.#sites) ? this.#realms.unknown : 0;
  }
  began(record) {
    this.#realms.began(record);
  }
  add(process, realm, time) {
    this.#realms.add(process, realm, time);
  }
  ahead(realm, time) {
    this.#realms.ahead(realm, time);
  }
  of(realm, process) {
    return this.#realms.of(realm, process);
  }
  isPrivate(process) {
    return this.#realms.isPrivate(process);
  }
  /** Whether nothing that ran there may be told. */
  isOut(realm, process) {
    if (!this.#sites.length) return false;
    const place = this.of(realm, process);
    if (!this.#verdicts.has(place)) this.#verdicts.set(place, isOut(place, this.#sites));
    return this.#verdicts.get(place);
  }
}
