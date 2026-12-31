// Which recordings there are, and saving one, so that nobody needs a command line for it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { completeness, ENDING, isBundle, withBundle, writeBundle } from './bundle.js';
import { importRecording } from './import.js';
import { comparePrograms, lengthOf, programOf } from './kept-program.js';
import { partsIn } from './opened.js';
import { fromPage } from './untrusted.js';

const NEWEST = 20;
const NAMELESS = 'requests, and cookies without one, of which no record says which page they are of';
const PRIVATELY = 'requests and cookies of private windows';
const leftIn = ({ session: { unasked, leftPrivate } }) => {
  const [nameless, privately] = [unasked.requests + unasked.alone, leftPrivate.requests + leftPrivate.cookies];
  const are = [nameless && NAMELESS, privately && PRIVATELY].filter(Boolean).join('; ');
  return are ? { left_out: nameless + privately, left_out_are: are } : {};
};
// What a bundle for an agent must not hold, by the names of leave-out.js.
const withoutIn = ({ session: { unasked, leftPrivate } }) => ({
  tasks: unasked.tasks.union(leftPrivate.tasks),
  cookies: unasked.cookies.union(leftPrivate.marks),
});

// The open browser goes on writing into its file, and a session is saved as a link to it.
function still(files) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-import-'));
  const copies = files.map((file) => path.join(folder, path.basename(file)));
  files.forEach((file, n) => fs.copyFileSync(file, copies[n]));
  return { copies, remove: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

export function libraryVerbs(store, { str, int, open, held, summary, sessions, traces, book }) {
  const everySession = () => store.all('SELECT * FROM instances ORDER BY id DESC').filter((i) => held.mayList(i));
  const told = (instance) => {
    const { id, url, label, started, kind, browser, requests, scripts, events } = summary(instance);
    return {
      recording: String(id),
      kind,
      started,
      browser,
      requests,
      scripts,
      events,
      site: fromPage('page', { url, label }),
    };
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
    const { kept, missing } = held.askIn(from, () => completeness(from, id));
    return {
      kept: kept.map(({ page, ...n }) => ({ ...n, data: fromPage('page', { url: page }) })),
      missing: missing.map(({ what, total, items }) => ({
        note: `Missing: ${what}`,
        total,
        data: fromPage('page', { items: items.slice(0, NEWEST) }),
      })),
    };
  };
  // The decoded program of the VM in a script, with the text of the script it stands for.
  const decoded = async (name) => {
    const vm = await traces(name);
    const own = book.interpreter(vm);
    if (!own)
      throw new Error('This trace does not hold the text of its script, so its program would belong to nothing');
    return programOf(vm, own);
  };
  const saved = (recording, label, known) => {
    const opened = open(recording);
    const { files, instance, build = known } = opened;
    if (instance !== undefined) return { recording: String(instance), note: 'This session is saved already' };
    held.needsAll(opened, 'only they can save it'); // Most verbs would refuse it
    const { copies, remove } = still(files);
    try {
      return told(store.instance(importRecording(store, copies, { label, config: { build: known ?? build } })));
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
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        script: int('A script with a VM: its decoded program goes in too, and check_program proves it elsewhere'),
      },
      async run({ recording, script }) {
        const opened = open(recording);
        held.needsAll(opened, 'only they can put it into a bundle');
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
          const programs = script === undefined ? [] : [await decoded(`${recording}:${script}`)];
          const { size } = writeBundle(copies, file, {
            url: from.instance(id).url,
            programs,
            build: opened.build,
            without: withoutIn(opened),
          });
          const told = programs.length && { programs: programs.map((p) => ({ script, instructions: lengthOf(p) })) };
          return { file, size, ...leftIn(opened), ...told, ...replayable(from, id) };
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
        const { answer, programs } = withBundle(recording, (folder, programs, build) => ({
          answer: saved(folder, label, build),
          programs,
        }));
        const instance = Number(answer.recording);
        for (const p of programs) {
          const row = {
            instance,
            script: p.script,
            start: p.start,
            program: store.put(Buffer.from(JSON.stringify(p))),
          };
          store.insert('programs', row);
        }
        const next = programs.length && { next: 'check_program says whether the VM really runs the program in it' };
        return { ...answer, ...next, ...replayable(store, instance) };
      },
    },
    check_program: {
      about:
        'Prove the decoded program that came with a bundle: runs the script again offline here, decodes its VM, and compares every instruction. Without script, the scripts it has programs for.',
      args: ['recording', 'script'],
      need: ['recording'],
      props: { recording: str('The number import gave'), script: int('The script with the VM') },
      async run({ recording, script }) {
        const opened = open(recording);
        const kept = store.all('SELECT script, start, program FROM programs WHERE instance=?', opened.instance ?? -1);
        if (!kept.length) throw new Error('No program came with this recording');
        if (script === undefined) {
          const items = opened.session.scripts.filter((s) => kept.some((k) => k.script === book.digest(s)));
          return { total: kept.length, scripts: items.map((s) => ({ script: opened.scriptOf(s).script })) };
        }
        const now = await decoded(`${recording}:${script}`);
        const own = kept.find((k) => k.script === now.script && k.start === now.start);
        if (!own) throw new Error('The program that came with it is of another script or of another place in it');
        const { differs, ...result } = comparePrograms(JSON.parse(store.get(own.program).toString()), now);
        const rows = differs.map(({ run, address, ...words }) => ({ run, address, data: fromPage('script', words) }));
        return { ...result, ...(rows.length && { items: rows }) };
      },
    },
  };
}
