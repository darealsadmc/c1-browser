// Which recordings there are, and saving one, so that nobody needs a command line for it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { completeness, ENDING, isBundle, withBundle, writeBundle } from './bundle.js';
import { importRecording } from './import.js';
import { partsIn } from './opened.js';
import { fromPage } from './untrusted.js';

const NEWEST = 20;

// The open browser goes on writing into its file, and a session is saved as a link to it.
function still(files) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-import-'));
  const copies = files.map((file) => path.join(folder, path.basename(file)));
  files.forEach((file, n) => fs.copyFileSync(file, copies[n]));
  return { copies, remove: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

export function libraryVerbs(store, { str, int, open, summary, sessions }) {
  const HIDES = 'This recording holds sites the person has hidden from agents, so only they can';
  const hides = ({ session }) => session.items.some((item) => item.veiled);
  const everySession = () => store.all('SELECT * FROM instances ORDER BY id DESC');
  const told = (instance) => {
    const { id, url, label, started, kind, requests, scripts, events } = summary(instance);
    return { recording: String(id), kind, started, requests, scripts, events, site: fromPage('page', { url, label }) };
  };
  const openNow = () => {
    try {
      const { since, name } = open.running();
      if (since === undefined) return 'C1 is not open';
      return name ? 'C1 is open and records: recording "live"' : 'C1 is open but does not record';
    } catch (error) {
      return error.message;
    }
  };
  // What a replay has and lacks, the addresses in it marked as the page's.
  const replayable = (from, id) => {
    const { kept, missing } = completeness(from, id);
    return {
      kept: kept.map(({ page, ...n }) => ({ ...n, data: fromPage('page', { url: page }) })),
      missing: missing.map(({ what, total, items }) => ({
        note: `Missing: ${what}`,
        total,
        data: fromPage('page', { items: items.slice(0, NEWEST) }),
      })),
    };
  };
  const saved = (recording, label) => {
    const { session, files, instance } = open(recording);
    if (instance !== undefined) return { recording: String(instance), note: 'This session is saved already' };
    // A saved session shows all sites to every verb.
    if (hides({ session })) throw new Error(`${HIDES} save it`);
    const { copies, remove } = still(files);
    try {
      return told(store.instance(importRecording(store, copies, { label })));
    } finally {
      remove();
    }
  };
  return {
    bundle: {
      about:
        'Put a recording into one file that can be replayed on another computer: pages, scripts, requests, cookies, and the answers the browser gave. Says what a replay will lack. The file holds secrets of the visit, so tell the person where it is and that share makes one without them. import reads it.',
      args: ['recording'],
      need: ['recording'],
      props: { recording: str('live, the number of a saved session, or the name or path of a recording') },
      run({ recording }) {
        const opened = open(recording);
        if (hides(opened)) throw new Error(`${HIDES} put it into a bundle`);
        const { copies, remove } = still(opened.files);
        try {
          const { store: from, id } = sessions.of(recording);
          const folder = path.join(store.dir, 'bundles');
          fs.mkdirSync(folder, { recursive: true });
          const time = new Date()
            .toISOString()
            .replace(/[-:]|\..*/g, '')
            .replace('T', '-');
          const file = path.join(folder, `c1-${time}${ENDING}`);
          const { size } = writeBundle(copies, file, { url: from.instance(id).url });
          return { file, size, ...replayable(from, id) };
        } finally {
          remove();
        }
      },
    },
    recordings: {
      about:
        'Every recording there is, the newest first: the open browser, saved sessions and files of earlier visits.',
      args: [],
      props: { limit: int('Maximum of each, default 20', 1, 500), after: int('Skip this many', 0) },
      run({ limit = NEWEST, after = 0 }) {
        const all = everySession();
        const files = [...partsIn(path.join(store.dir, 'recordings')).keys()].reverse();
        return {
          now: { note: openNow() },
          total: all.length,
          saved: all.slice(after, after + limit).map(told),
          files: files.slice(after, after + limit),
          next: 'overview {"recording": …} begins with one of them. import saves the open browser or a file',
        };
      },
    },
    import: {
      about:
        'Save the open browser ("live"), a .c1rec file or a .c1bundle file as a session, so that it stays and can be replayed. Gives its number.',
      args: ['recording'],
      need: ['recording'],
      props: { recording: str('live, or a file or folder with a recording'), label: str('A name for it') },
      run({ recording, label = 'browsing' }) {
        if (!isBundle(recording)) return saved(recording, label);
        if (/^[\\/]{2}/.test(recording)) throw new Error('A bundle must be on this computer');
        const answer = withBundle(recording, (folder) => saved(folder, label));
        return { ...answer, ...replayable(store, Number(answer.recording)) };
      },
    },
  };
}
