// Whose each request and script is, told by the debugging interface: for what is saved while a browser is watched, also
// one without our recorder. The same rules as for a recording (hidden-places.js), with the frame around in place of the
// one that made it.
import { NOBODY_KNOWN, Owners, RealmPlaces, sitesInHeaders, sitesOf } from './hidden-places.js';

const PROCESS = 0; // Frames have one name in all processes here

export class DebuggerPlaces {
  #realms = new RealmPlaces();
  #frames = new Map(); // Frame -> { path, top, realm }: the document that is in it now
  #sessions = new Map(); // Session -> { sites } of a worker, or { top } of a page or frame
  owners = new Owners();

  #document(frame, parent, { url, origin } = {}) {
    const around = this.#frames.get(parent);
    const at = this.#frames.get(frame) ?? {
      path: `${around?.path ?? ''}/${frame}`,
      top: around?.top ?? parent ?? frame,
    };
    at.realm = { url, origin, frame, top: at.top, path: at.path };
    this.#realms.add(PROCESS, at.realm);
    this.#frames.set(frame, at);
    if (frame === at.top) this.owners.pages.set(frame, sitesOf(url));
  }
  /** Every message of the browser, before anybody uses it. */
  hear(method, p, session) {
    if (method === 'Page.frameAttached') this.#document(p.frameId, p.parentFrameId);
    else if (method === 'Page.frameNavigated') {
      const { id, parentId, url, securityOrigin } = p.frame;
      this.#document(id, parentId, { url, origin: securityOrigin });
      if (!parentId) this.#sessions.set(session, { top: id });
    } else if (method === 'Target.attachedToTarget') this.#attached(p, session);
  }
  #attached({ sessionId, targetInfo: { type, targetId, url, parentFrameId } }, from) {
    if (type === 'page') this.#sessions.set(sessionId, { top: targetId });
    else if (type === 'iframe') {
      if (!this.#frames.has(targetId)) this.#document(targetId, parentFrameId, { url });
      this.#sessions.set(sessionId, { top: this.#frames.get(targetId).top });
    } else {
      const own = sitesOf(url);
      this.#sessions.set(sessionId, { sites: own.length ? own : this.#ofSession(from) });
    }
  }
  // Which frame of a page it was is not always said. Then it is of all of them.
  #ofSession(session) {
    const { top, sites } = this.#sessions.get(session) ?? { sites: [NOBODY_KNOWN] };
    return sites ?? this.#realms.inPage(top);
  }

  /** Adds what is known of a thing and gives its place. `frame` or `session` say where it was, `urls` what it names. */
  of(thing, { frame, session, page, urls = [] }) {
    const known = this.#frames.get(frame);
    const top = known?.top ?? page ?? this.#sessions.get(session)?.top;
    const around = page === undefined ? this.#ofSession(session) : this.#realms.inPage(page);
    const place = known ? this.#realms.of(known.realm) : around;
    this.owners.add(thing, place, sitesOf(...urls), this.owners.pages.get(top) ?? []);
    return this.owners.of(thing);
  }
  /** The text of a page is that of all its frames. */
  inPage(session, url) {
    return this.of({}, { session, urls: [url] });
  }
  /** Addresses that stand in something without being whose it is: in headers and among callers. */
  names({ headers, initiator, urls = [] }) {
    const calls = [];
    for (let s = initiator?.stack ?? initiator; s; s = s.parent) calls.push(...(s.callFrames ?? []));
    this.owners.add(undefined, sitesInHeaders(headers), sitesOf(initiator?.url, ...calls.map((c) => c.url), ...urls));
  }
}
