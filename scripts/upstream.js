// The two sides of an update: the source tree on this computer, which is only read, and a newer version of Brave and
// Chromium, file by file from their public servers. Used by update.js.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// The projects' own mirrors. Google's server has the same files and refuses after a few.
const MIRROR = 'https://raw.githubusercontent.com';
const TRIES = 6;
const AT_ONCE = 8;

/** Where each repository lies in the tree, our patch for it, and where Brave keeps its own patches for it. */
export const REPOS = {
  brave: { dir: 'brave', patch: 'brave.patch', mirror: 'brave/brave-core' },
  chromium: { dir: '', patch: 'chromium.patch', braves: 'patches/', mirror: 'chromium/chromium' },
  v8: { dir: 'v8', patch: 'v8.patch', braves: 'patches/v8/', mirror: 'v8/v8' },
  perfetto: {
    dir: 'third_party/perfetto',
    patch: 'perfetto.patch',
    braves: 'patches/third_party/perfetto/',
    mirror: 'google/perfetto',
  },
};

/** The versions a version of Brave is made of, from its package.json and Chromium's DEPS. */
export const chromiumOf = (packageJson) => JSON.parse(packageJson).config.projects.chrome.tag;
export const partsOf = (deps) => ({
  v8: /'v8_revision':\s*'([\da-f]{40})'/.exec(deps)?.[1],
  perfetto: /\/perfetto\.git'\s*\+\s*'@'\s*\+\s*'([\da-f]{40})'/.exec(deps)?.[1],
});

/** The tree as it was before anybody changed it. Nothing here writes, not even git's own index. */
export class Tree {
  constructor(src) {
    this.src = src;
  }
  #git(repo, ...args) {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' };
    const options = { env, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] };
    return execFileSync('git', ['-C', path.join(this.src, REPOS[repo].dir), ...args], options);
  }
  version(repo) {
    return this.#git(repo, 'rev-parse', 'HEAD').toString().trim();
  }
  /** The text of a file, or undefined when there is none. */
  text(repo, file) {
    try {
      return this.#git(repo, 'show', `HEAD:${file}`).toString();
    } catch {
      return undefined;
    }
  }
  /** Those of the paths that exist. */
  existing(repo, files) {
    const found = [];
    for (let i = 0; i < files.length; i += 100) {
      const list = this.#git(repo, 'ls-tree', 'HEAD', '--', ...files.slice(i, i + 100)).toString();
      found.push(...[...list.matchAll(/^\d+ blob [\da-f]+\t(.+)$/gm)].map((m) => m[1]));
    }
    return new Set(found);
  }
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Files of another version. Each is asked for once and then kept in a folder. */
export class Upstream {
  #running = 0;
  #waiting = [];
  constructor(folder, versions, ask = fetch) {
    this.folder = folder;
    this.versions = versions; // repository -> tag or commit
    this.ask = ask;
    fs.mkdirSync(folder, { recursive: true });
  }

  async #turn(run) {
    if (this.#running >= AT_ONCE) await new Promise((go) => this.#waiting.push(go));
    this.#running++;
    try {
      return await run();
    } finally {
      this.#running--;
      this.#waiting.shift()?.();
    }
  }
  // What the server says, or undefined when it has no such file.
  async #from(url) {
    const kept = path.join(this.folder, createHash('sha256').update(url).digest('hex'));
    if (fs.existsSync(`${kept}.gone`)) return undefined;
    if (fs.existsSync(kept)) return fs.readFileSync(kept, 'utf8');
    return this.#turn(async () => {
      for (let tries = 1; ; tries++) {
        const answer = await this.ask(url);
        if (answer.status === 404) return void fs.writeFileSync(`${kept}.gone`, url);
        if (answer.ok) {
          const text = await answer.text();
          fs.writeFileSync(kept, text);
          return text;
        }
        const isBusy = answer.status === 429 || answer.status >= 500;
        if (!isBusy || tries === TRIES) throw new Error(`${url} answered ${answer.status}`);
        await pause(1000 * 2 ** tries);
      }
    });
  }
  /** The text of a file, or undefined when the new version has none. */
  text(repo, file) {
    return this.#from(`${MIRROR}/${REPOS[repo].mirror}/${this.versions[repo]}/${file}`);
  }
}
