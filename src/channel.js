// The way to a running C1 for whoever wants to control it. It exists only while the person allows it: the browser then writes where its
// private pipe is, and what is allowed, into a file of its profile.
import fs from 'node:fs';
import path from 'node:path';
import { Cdp } from './cdp.js';
import { Control } from './control.js';

const FILE = 'C1 agents.json';
export const LEVELS = ['off', 'read', 'ask', 'act'];
export const profileFolder = () => process.env.C1_PROFILE ?? path.join(import.meta.dirname, '../data/profile');

export function readRights(folder = profileFolder()) {
  let all;
  try {
    all = JSON.parse(fs.readFileSync(path.join(folder, FILE), 'utf8'));
  } catch {
    return { level: 'read', sites: [] }; // Nobody chose anything yet, or C1 is closed.
  }
  const sites = Array.isArray(all.sites) ? all.sites.filter((s) => typeof s === 'string') : [];
  return { level: LEVELS.includes(all.level) ? all.level : 'off', sites, pipe: all.pipe };
}

// What an agent may do on a site. On "ask" that is where the person already is or what they allowed by name. A page that talks an agent into
// going somewhere else ends here.
export function rightsOf(read) {
  const visited = new Set();
  return {
    opened: (host) => host && visited.add(host),
    may(host, what) {
      const { level, sites } = read();
      if (level === 'act') return;
      if (level !== 'ask') throw new Error('C1 does not allow agents to control it. The person can change that in C1 under Agents');
      if (visited.has(host) || sites.includes(host)) return;
      throw new Error(`Not allowed: ${what} on ${host || 'this page'}. Ask the person to allow this site in C1 under Agents, or to open it`);
    },
  };
}

// Connects when it is first needed and again after C1 was closed.
export function channel({ rights = readRights, connect = (r) => Cdp.overPipe(r.pipe) } = {}) {
  let control = null;
  return async () => {
    const now = rights();
    if (now.level === 'off' || now.level === 'read') rightsOf(rights).may('', 'control');
    if (control) return control;
    const cdp = await connect(now);
    control = new Control(cdp, rightsOf(rights));
    cdp.closed.then(() => { control = null; });
    return control;
  };
}
