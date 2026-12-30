// The way to a running C1 for whoever wants to control it. It exists only while the person allows it: the browser then
// writes where its private pipe is, and what is allowed, into a file of its profile.
import { Cdp } from './cdp.js';
import { Control } from './control.js';
import { isOut } from './hidden-places.js';
import { covers } from './sites.js';

export { readRights } from './rights.js';

// What an agent may do on a site. On "ask" that is where the person already is or what they allowed by name. A page
// that talks an agent into going somewhere else ends here.
export function rightsOf(read) {
  const visited = new Set();
  return {
    opened: (host) => host && visited.add(host),
    wasOpened: (host) => visited.has(host),
    isHiding: () => (read().hidden ?? []).length > 0,
    may(host, what) {
      const { level, sites, hidden, why } = read();
      if (why) throw new Error(why);
      if (isOut([host], hidden ?? [])) throw new Error(`Not allowed: the person has hidden ${host} from agents`);
      if (level === 'act') return;
      if (level !== 'ask')
        throw new Error('C1 does not allow agents to control it. The person can change that in C1 under Agents');
      if (visited.has(host) || covers(sites, host)) return;
      throw new Error(
        `Not allowed: ${what} on ${host || 'this page'}. Ask the person to allow this site in C1 under Agents, or to open it`,
      );
    },
  };
}

// After the rights became narrower the browser ends every connection, and names its new pipe a moment later.
async function reach(connect, rights) {
  for (let tries = 0; ; tries++) {
    const now = rights();
    try {
      return await connect(now);
    } catch (e) {
      if (tries === 8 || !now.pipe) throw e;
      await new Promise((r) => {
        setTimeout(r, 150);
      });
    }
  }
}

// Connects when it is first needed and again after C1 was closed or the rights changed.
export function channel({ rights, connect = (r) => Cdp.overPipe(r.pipe) } = {}) {
  let line = null; // A promise of the connection
  let control = null;
  let held = null; // The rights of this connection
  const linked = () => {
    line ??= reach(connect, rights).then(
      (cdp) => {
        cdp.closed.then(() => {
          line = control = null;
        });
        return cdp;
      },
      (e) => {
        line = null;
        throw e;
      },
    );
    return line;
  };
  const open = async () => {
    const { level } = rights();
    if (level !== 'ask' && level !== 'act') rightsOf(rights).may('', 'control');
    const cdp = await linked();
    control ??= new Control(cdp, (held = rightsOf(rights)));
    return control;
  };
  /** Whether the person opened this site. The tabs that are open have to be looked at for that. */
  open.wasOpened = async (host) => {
    await (await open()).tabs();
    return held.wasOpened(host);
  };
  // Tells the browser what the agent is looking at, so that the person can follow along. Never in the way of the work
  // itself.
  open.step = (tool, note) => {
    if (!rights().pipe) return;
    linked()
      .then((cdp) => cdp.send('C1.order', { order: `step/${JSON.stringify({ tool, note })}` }))
      .catch(() => {});
  };
  // Everything recorded so far goes into the file. Nothing when no browser is open, or when it does not know this
  // order.
  open.written = async () => {
    if (!rights().pipe) return undefined;
    try {
      const cdp = await linked();
      const { state } = await cdp.send('C1.order', { order: 'written' });
      return JSON.parse(state).written;
    } catch {
      return undefined;
    }
  };
  return open;
}
