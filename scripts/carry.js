// Carries our changes of one file to a newer version of that file, in a folder of its own. Used by update.js.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const NAME = /\b[A-Za-z_]\w{3,}/g;
// Comments, texts and the names of files say nothing about what the compiler will miss.
const NOT_CODE = /\/\/.*|\/\*[^]*?\*\/|"(?:\\.|[^"\\\n])*"|^\s*#include.*/gm;
const WORDS = new Set(
  'auto bool break case catch char class const constexpr continue default delete double else enum explicit extern false final float friend inline long namespace nullptr operator override private protected public return short signed sizeof static static_cast struct switch template this throw true typename union unsigned using virtual void while'.split(' '), // prettier-ignore
);
export const namesIn = (text) => new Set((text.replace(NOT_CODE, ' ').match(NAME) ?? []).filter((n) => !WORDS.has(n)));

/** The files a patch changes: path -> its part of the patch. */
export function partsOfPatch(patch) {
  const parts = patch.split(/^(?=diff --git )/m).filter((part) => part.startsWith('diff --git '));
  return new Map(
    parts.map((part) => [/^\+\+\+ b\/(.+?)\r?$/m.exec(part)?.[1] ?? /^diff --git a\/(\S+)/.exec(part)[1], part]),
  );
}

export class Folder {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
  }
  #write(name, text) {
    const file = path.join(this.dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  }
  #git(args) {
    // The folder can lie inside a repository. git would then look for the files from its root.
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(this.dir)) };
    return spawnSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd: this.dir, env, maxBuffer: 1 << 28 });
  }

  /** The text with a patch in it, or undefined when it does not fit. */
  patched(file, text, patch) {
    if (!patch) return text;
    const target = this.#write(file, text);
    this.#write('one.patch', patch);
    const { status } = this.#git(['apply', '--whitespace=nowarn', 'one.patch']);
    return status === 0 ? fs.readFileSync(target, 'utf8') : undefined;
  }
  /** { text, conflicts } of our changes and theirs, both made to the same old text. */
  merged(old, ours, theirs) {
    const files = [this.#write('ours', ours), this.#write('old', old), this.#write('theirs', theirs)];
    const { status, stdout } = this.#git([
      'merge-file',
      '-p',
      '--diff3',
      '-L',
      'C1',
      '-L',
      'before',
      '-L',
      'new version',
      ...files,
    ]);
    if (status === null || status > 127) throw new Error('git merge-file could not read these files');
    return { text: stdout.toString(), conflicts: status };
  }
  /** How many lines were added and taken away between two texts. */
  changed(old, now) {
    const files = [this.#write('old', old), this.#write('theirs', now)];
    const { stdout } = this.#git(['diff', '--no-index', '--numstat', ...files]);
    const [added = 0, gone = 0] = stdout.toString().split('\t').map(Number);
    return { added, gone };
  }
  remove() {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}

/**
 * Our changes of one file in the new version. `old` and `now` are { text, braves }: the file as Chromium has it and
 * Brave's own patch for it. Gives { state, text, conflicts, lost }, where `lost` are names that our lines use and that
 * stood in the old file, but not in the new one.
 */
export function carried(folder, file, part, old, now) {
  if (now.text === undefined) return { state: 'gone' };
  const before = folder.patched(file, old.text, old.braves);
  const ours = folder.patched(file, old.text, part);
  if (before === undefined || ours === undefined) return { state: 'patch does not fit the old version' };
  const after = folder.patched(file, now.text, now.braves);
  if (after === undefined) return { state: "Brave's patch does not fit its own version" };
  if (before === after) return { state: 'same', text: ours, lost: [] };
  const { text, conflicts } = folder.merged(before, ours, after);
  const [had, has] = [namesIn(before), namesIn(after)];
  const added = part.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++')).map((line) => line.slice(1)).join('\n'); // prettier-ignore
  const lost = [...namesIn(added)].filter((name) => had.has(name) && !has.has(name));
  return { state: conflicts ? 'conflict' : 'merged', text, conflicts, lost };
}

/** Whether git is there at all, before anything is downloaded. */
export const gitVersion = () => execFileSync('git', ['--version']).toString().trim();
