// In which browser a session was recorded: the versions of Chrome, Brave and V8, and the flags V8 ran with. A number of
// calls, a trace and the order of a page's code all depend on it. The recording itself does not say it yet (PLAN.md),
// so it is known of sessions that C1 opened by itself, and of the browser that is open now.
import fs from 'node:fs';
import path from 'node:path';

export const NOT_RECORDED = 'version not recorded';
const NAMES = { chrome: 'Chrome', brave: 'Brave', v8: 'V8' };
const VERSION = /^\d{1,6}(\.\d{1,6}){0,4}$/;
const FLAG = /^--[\w-]{1,60}(=[\w.-]{1,30})?$/;
// What the browser gives V8 in each page that is recorded, and in one that is traced (brave_content_browser_client.cc).
export const RECORDED = [
  '--no-turbo-fast-api-calls',
  '--no-turbo-inline-js-wasm-calls',
  '--no-wasm-in-js-inlining-body',
  '--no-wasm-in-js-inlining-wrapper',
];
export const TRACED = [
  '--no-sparkplug',
  '--no-maglev',
  '--no-turbofan',
  '--no-flush-bytecode',
  '--no-enable-lazy-source-positions',
];
export const TRACED_WASM = ['--trace-wasm', '--trace-wasm-memory', '--no-wasm-tier-up'];

/** The version of Brave that opened this profile last, which is the one that has it open. */
export function versionOf(profile) {
  try {
    return fs.readFileSync(path.join(profile, 'Last Version'), 'latin1').trim();
  } catch {
    return undefined;
  }
}

/** The flags of V8 in the pages of a browser of ours that was started with these arguments and records. */
export function flagsOf(args) {
  const valueOf = (name) => args.findLast((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
  const given = valueOf('--js-flags');
  if (given) return [...new Set(given.split(/\s+/).filter(Boolean))].sort(); // They take the place of the browser's own
  const trace = valueOf('--c1-trace');
  const wasm = trace?.startsWith('level=wasm') ? TRACED_WASM : [];
  return [...RECORDED, ...(trace ? [...TRACED, ...wasm] : [])].sort();
}

/** What looks like versions and flags of { chrome, brave, v8, flags }: a session can come from somebody else's file. */
export function knownBuild({ flags, ...versions } = {}) {
  const known = Object.keys(NAMES).filter((key) => VERSION.test(versions[key] ?? ''));
  const isList = Array.isArray(flags) && flags.length < 40 && flags.every((flag) => FLAG.test(flag));
  return { ...Object.fromEntries(known.map((key) => [key, versions[key]])), ...(isList && { flags }) };
}
/** { chrome, brave, v8, flags } of a saved session, each only when it is known. */
export function buildOf({ browser, config } = {}) {
  const chrome = /^(?:Headless)?Chrome\/(.*)$/.exec(browser ?? '')?.[1];
  return knownBuild({ chrome, ...JSON.parse(config ?? '{}').build });
}

/** The versions in one line. */
export const sayVersions = (build = {}) =>
  Object.entries(NAMES)
    .filter(([key]) => build[key])
    .map(([key, name]) => `${name} ${build[key]}`)
    .join(', ') || NOT_RECORDED;
/** The versions and flags in one line. */
export const sayBuild = (build = {}) =>
  build.flags?.length ? `${sayVersions(build)}, V8 flags ${build.flags.join(' ')}` : sayVersions(build);

// A replay always draws its numbers by chance from the same seed. That changes no count.
const compared = (flags) => flags?.filter((flag) => !flag.startsWith('--random-seed='));
const only = (a, b) => (a && b ? a.filter((flag) => !b.includes(flag)).join(' ') : '');
/** What the browsers of two runs may have changed in them. '' when they are known to be the same. */
export function buildNote(first, second, [one, other] = ['recording', 'replay']) {
  const shared = Object.keys(NAMES).filter((key) => first[key] && second[key]);
  const isSame = shared.length > 0 && shared.every((key) => first[key] === second[key]);
  const [a, b] = [compared(first.flags), compared(second.flags)];
  const flags = [
    [one, only(a, b)],
    [other, only(b, a)],
  ].filter(([, list]) => list);
  const said = [
    ...(isSame ? [] : [`${one}: ${sayVersions(first)}`, `${other}: ${sayVersions(second)}`]),
    ...flags.map(([name, list]) => `V8 flags only of the ${name}: ${list}`),
  ];
  if (!said.length) return '';
  const cause = isSame ? 'Other flags of V8' : shared.length ? 'Another browser' : 'Perhaps another browser';
  return `${cause}, which can be the cause of differences. ${said.join('; ')}`;
}
