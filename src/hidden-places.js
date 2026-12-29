// Whose a place is that script runs in, for the sites a person hides from agents. A script made by eval has no address,
// and about:srcdoc or a blob does not always say one either, so the place itself is asked: its origin, its address, and
// then the frame or worker that made it.
import { covers, siteInside } from './sites.js';

const SAYS_NOTHING = /^(blob:|data:|about:|$)/i;

export class HiddenPlaces {
  #sites;
  #verdicts = new WeakMap(); // Fields of a RealmBegin -> 'shown', 'hidden' or 'unknown'
  #byPath = new Map(); // Process and path -> Map of outermost frame -> verdict
  /** Frames and workers that are left out because nothing says whose they are. */
  unknown = 0;
  constructor(sites = []) {
    this.#sites = sites;
  }

  /** The fields of a RealmBegin. The one that made a place is always told before it. */
  add(process, realm) {
    if (!this.#sites.length || realm.world !== undefined) return;
    const verdict = this.#verdictOf(process, realm);
    this.#verdicts.set(realm, verdict);
    if (verdict === 'unknown') this.unknown++;
    if (!realm.path) return;
    const key = `${process} ${realm.path}`;
    if (!this.#byPath.has(key)) this.#byPath.set(key, new Map());
    this.#byPath.get(key).set(realm.top, verdict);
  }
  #verdictOf(process, { url = '', origin = '', frame, top, path = '' }) {
    const known = [origin, url].filter(siteInside);
    if (known.some((address) => covers(this.#sites, siteInside(address)))) return 'hidden';
    if (known.length || !SAYS_NOTHING.test(url) || (frame && frame === top)) return 'shown';
    const makers = this.#byPath.get(`${process} ${path.replace(/\/?[^/]+$/, '')}`) ?? new Map();
    // A worker does not say in which page its path is.
    const said = new Set(makers.has(top) ? [makers.get(top)] : frame ? [] : makers.values());
    return said.size === 1 ? [...said][0] : 'unknown';
  }
  /** Whether nothing that ran there may be told. */
  isOut(realm) {
    return !!realm && (this.#verdicts.get(realm) ?? 'shown') !== 'shown';
  }
}
