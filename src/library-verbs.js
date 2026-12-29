// Which recordings there are, and saving one, so that nobody needs a command line for it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

export function libraryVerbs(store, { str, int, open, summary }) {
  const saved = () => store.all('SELECT * FROM instances ORDER BY id DESC');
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
  return {
    recordings: {
      about:
        'Every recording there is, the newest first: the open browser, saved sessions and files of earlier visits.',
      args: [],
      props: { limit: int('Maximum of each, default 20', 1, 500), after: int('Skip this many', 0) },
      run({ limit = NEWEST, after = 0 }) {
        const sessions = saved();
        const files = [...partsIn(path.join(store.dir, 'recordings')).keys()].reverse();
        return {
          now: { note: openNow() },
          total: sessions.length,
          saved: sessions.slice(after, after + limit).map(told),
          files: files.slice(after, after + limit),
          next: 'overview {"recording": …} begins with one of them. import saves the open browser or a file',
        };
      },
    },
    import: {
      about:
        'Save the open browser ("live") or a .c1rec file as a session, so that it stays and can be replayed. Gives its number.',
      args: ['recording'],
      need: ['recording'],
      props: { recording: str('live, or a file or folder with a recording'), label: str('A name for it') },
      run({ recording, label = 'browsing' }) {
        const { session, files, instance } = open(recording);
        if (instance !== undefined) return { recording: String(instance), note: 'This session is saved already' };
        // A saved session shows all sites to every verb.
        if (session.items.some((item) => item.veiled)) {
          throw new Error('This recording holds sites the person has hidden from agents, so only they can save it');
        }
        const { copies, remove } = still(files);
        try {
          return told(store.instance(importRecording(store, copies, { label })));
        } finally {
          remove();
        }
      },
    },
  };
}
