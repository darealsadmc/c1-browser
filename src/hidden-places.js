// Whose each thing in a recording is, for the sites a person hides from agents. A script made by eval has no address, and
// about:srcdoc or a blob does not always say one either, so the place itself is asked: its origin, its address, and then
// the frame or worker that made it.
//
// A place is a list of sites: [] when it is of none, and with NOBODY_KNOWN in it when nothing says whose it is. It does not
// depend on what is hidden, so it can be saved with a session (held-back.js) and asked again whenever that changes.
import { addressesIn, covers, siteInside } from './sites.js';

export const NOBODY_KNOWN = 'unknown';
const SAYS_NOTHING = /^(blob:|data:|about:|$)/i;

/**
 * The one decision: whether nothing of this place may be told while these sites are hidden. A place that was never
 * written down is not told either.
 */
export const isOut = (place, hidden) =>
  hidden.length > 0 && (!place || place.some((site) => site === NOBODY_KNOWN || covers(hidden, site)));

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

/** What an address alone says of whose a place is. Undefined for one that says nothing, such as about:srcdoc. */
export const ownPlace = (url = '', origin = '') => {
  const known = sitesOf(origin, url);
  return known.length || !SAYS_NOTHING.test(url) ? known : undefined;
};

export class RealmPlaces {
  #places = new WeakMap(); // Fields of a RealmBegin -> its place
  #byPath = new Map(); // Process and path -> Map of outermost frame -> place
  #byFrame = new Map(); // Process and frame -> place of the document that is there
  #inPage = new Map(); // Outermost frame -> all sites that ever were in it
  /** Frames and workers of which nothing says whose they are. */
  unknown = 0;

  /** The fields of a RealmBegin. The one that made a place is always told before it. */
  add(process, realm) {
    const place = this.#placeOf(process, realm);
    this.#places.set(realm, place);
    const { world, frame, top = frame, path } = realm;
    if (world !== undefined) return;
    if (place.includes(NOBODY_KNOWN)) this.unknown++;
    if (frame) {
      this.#byFrame.set(`${process} ${frame}`, place);
      this.#inPage.set(top, both(this.#inPage.get(top) ?? [], place));
    }
    if (!path) return;
    const key = `${process} ${path}`;
    if (!this.#byPath.has(key)) this.#byPath.set(key, new Map());
    this.#byPath.get(key).set(realm.top, place);
  }
  #placeOf(process, realm) {
    const { url, origin, world, frame, top } = realm;
    const own = ownPlace(url, origin);
    // Code of an extension or of the browser reads the document of the frame it is in.
    const around = world === undefined ? undefined : this.#byFrame.get(`${process} ${frame}`);
    if (around) return both(own ?? [], around);
    return own ?? (frame && frame === top ? NOTHING : this.#makersOf(process, realm));
  }
  #makersOf(process, { frame, top, path = '' }) {
    const makers = this.#byPath.get(`${process} ${path.replace(/\/?[^/]+$/, '')}`) ?? new Map();
    // A worker does not say in which page its path is.
    const said = makers.has(top) ? [makers.get(top)] : frame ? [] : [...makers.values()];
    return said.length ? both(...said) : [NOBODY_KNOWN];
  }

  /** Of a realm that no record began, nobody knows whose it is. Without a realm nothing ran there. */
  of(realm) {
    return realm ? (this.#places.get(realm) ?? [NOBODY_KNOWN]) : [];
  }
  /** Every site of the frames that were in a page, by its outermost frame. For what does not say which of them it is of. */
  inPage(top) {
    return this.#inPage.get(top) ?? [];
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
      // An empty document begins in the process of a frame of another site, with nothing in it and no word of its maker.
      for (const site of sites) if (thing || site !== NOBODY_KNOWN) this.sites.add(site);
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
  #verdicts = new WeakMap();
  constructor(sites = []) {
    this.#sites = sites;
  }
  get unknown() {
    return this.#sites.length ? this.#realms.unknown : 0;
  }
  add(process, realm) {
    this.#realms.add(process, realm);
  }
  of(realm) {
    return this.#realms.of(realm);
  }
  /** Whether nothing that ran there may be told. */
  isOut(realm) {
    if (!realm || !this.#sites.length) return false;
    if (!this.#verdicts.has(realm)) this.#verdicts.set(realm, isOut(this.of(realm), this.#sites));
    return this.#verdicts.get(realm);
  }
}
