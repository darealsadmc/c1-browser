// What the person allows agents, as the browser writes it into its profile (docs/AGENTS.md, "Rights"). It fails closed:
// a file that is there but cannot be read, or is gone since it was read, allows nothing, because the sites in it that
// an agent must not see are not known then.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { asHost } from './sites.js';

const FILE = 'C1 agents.json';
export const LEVELS = ['off', 'structure', 'read', 'ask', 'act'];
const NOTHING_CHOSEN = { level: 'read', sites: [], hidden: [], redact: true };

// Windows puts a new file in the place of the old one in several steps. In between it is busy or not there.
const TRIES = 25;
const TRIES_AT_FIRST = 4;
const PAUSE = 10; // Milliseconds
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, PAUSE);

const AGAIN = 'so nothing is told to agents. The person can choose again in C1 under Agents';
const LOST = `A damaged list of hidden sites was put aside as "${FILE}.broken", ${AGAIN}`;
export const CHANGED =
  'The person hid a site from agents while this answer was made, so it is not given. What was done is done. Ask again';

const closed = (why) => ({ level: 'off', sites: [], hidden: [], redact: true, why });

function namesIn(list, what) {
  if (list === undefined) return [];
  const names = Array.isArray(list) ? list.map((name) => (typeof name === 'string' ? asHost(name) : undefined)) : [];
  if (!Array.isArray(list) || names.includes(undefined)) throw new Error(`"${what}" is no list of sites`);
  return [...new Set(names)];
}
function rightsIn(text) {
  const all = JSON.parse(text);
  if (!all || typeof all !== 'object' || Array.isArray(all)) throw new Error('it holds no rights');
  return {
    level: LEVELS.includes(all.level) ? all.level : 'off',
    sites: namesIn(all.sites, 'sites'),
    hidden: namesIn(all.hidden, 'hidden'),
    redact: all.redact !== false, // Files from before there was a choice do not say.
    pipe: all.pipe,
  };
}

const wasThere = new Map(); // Profile -> whether this process ever read the file

function read(profile) {
  const file = path.join(profile, FILE);
  let error;
  const tries = wasThere.get(profile) ? TRIES : TRIES_AT_FIRST;
  for (let i = 0; i < TRIES; i++) {
    if (i) pause();
    try {
      const rights = rightsIn(fs.readFileSync(file, 'utf8'));
      wasThere.set(profile, true);
      const isLost = rights.level === 'off' && !rights.hidden.length && fs.existsSync(`${file}.broken`);
      return isLost ? closed(LOST) : rights;
    } catch (e) {
      error = e;
    }
    if (error.code !== 'ENOENT') {
      wasThere.set(profile, true);
      continue;
    }
    if (wasThere.get(profile)) continue;
    if (fs.existsSync(`${file}.broken`)) return closed(LOST);
    if (wasThere.get(profile) === false || i + 1 >= tries || !fs.existsSync(profile)) {
      wasThere.set(profile, false);
      return NOTHING_CHOSEN; // Nobody chose anything yet
    }
  }
  // The words of the error can quote the file, and so a hidden site.
  const what = error.code === 'ENOENT' ? 'is gone' : 'cannot be read';
  return closed(`"${FILE}" in the profile of C1 ${what} (${error.code ?? 'it is damaged'}), ${AGAIN}`);
}

const answers = new AsyncLocalStorage(); // { profile, rights, before } of the answer that is being made; `before` is how it began

// What counts for the rest of an answer. A site that was hidden at any time of it stays hidden, and so do contents and
// secrets. Where an agent may act is what the person says now: they can allow it while the agent waits.
function stricter(before, now) {
  if (before.why) return before;
  const isBare = before.level === 'structure' && now.level !== 'off';
  return {
    ...now,
    level: isBare ? 'structure' : now.level,
    hidden: [...new Set([...before.hidden, ...now.hidden])],
    redact: before.redact || now.redact,
  };
}

/** What is allowed now. `why` says why nothing is, when the file cannot be read. */
export function readRights(profile) {
  const answer = answers.getStore();
  if (answer?.profile !== profile) return read(profile);
  answer.rights = stricter(answer.rights, read(profile));
  return answer.rights;
}
/** The sites that are hidden from agents. */
export function hiddenIn(profile) {
  const { hidden, why } = readRights(profile);
  if (why) throw new Error(why);
  return hidden;
}
/** Whether nothing was hidden since this answer began. What is told on the way to it asks this too. */
export const isAsBefore = (profile) =>
  hiddenIn(profile).length === (answers.getStore()?.before.hidden ?? hiddenIn(profile)).length;
/** Makes one answer for an agent: one list of hidden sites counts for all of it, or it is not given. */
export async function answerFor(profile, run) {
  const rights = read(profile);
  if (rights.why) throw new Error(rights.why);
  return answers.run({ profile, rights, before: rights }, async () => {
    const isSame = () => isAsBefore(profile);
    try {
      const answer = await run();
      if (isSame()) return answer;
    } catch (e) {
      if (isSame()) throw e;
    }
    throw new Error(CHANGED);
  });
}

/** Whether an agent sees structure alone. Whoever starts the server can ask for that as well, whatever C1 allows. */
export const seesContents = (rights) => rights.level !== 'structure';

/**
 * Whether cookies, tokens, passwords and the like are hidden in answers. The person chooses it in C1 under Agents. On a
 * command line C1_SECRETS wins: 1 shows them, 0 hides them.
 */
export function redacts(rights) {
  const said = process.env.C1_SECRETS;
  return said === '1' ? false : said === '0' || rights.redact;
}
