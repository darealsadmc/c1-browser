// Is it the site or is it us? Opens a page in unmodified Brave and in C1, several times and by turns, and says what
// differs. A difference only counts as ours when every run of one browser has it and no run of the other. What also
// changes between two runs of the same browser is listed apart, because sites change by themselves.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testBuild } from './browser.js';
import { leftOut } from './held-back.js';
import { fromPage } from './untrusted.js';
import { visit } from './visit.js';

const AWAY = ['--window-position=-32000,-32000', '--disable-features=CalculateNativeWinOcclusion'];
const SIZE = '--window-size=1280,900'; // The same room for both, or their pages would have different heights.
const SHOWN = 20;
const [TEXT, BEFORE] = [300, 100]; // Letters of a text that are shown, and of those before a difference

const source = () => process.env.C1_SRC ?? 'C:\\src\\c1';
export function programs() {
  const plain = process.env.C1_BASELINE ?? path.join(source(), 'baseline/brave.exe');
  const isTest = process.env.NODE_TEST_CONTEXT !== undefined;
  const c1 = isTest ? testBuild() : (process.env.C1_BROWSER ?? path.join(source(), 'browser/brave.exe'));
  if (!fs.existsSync(plain)) throw new Error('Unmodified Brave was not found. Set C1_BASELINE to its brave.exe');
  if (!fs.existsSync(c1)) throw new Error('The C1 browser was not found. Set C1_BROWSER to its brave.exe');
  return { plain, c1 };
}

// Numbers that a site makes up for each visit must not make two equal things look different. So these are the same at
// first, and apart() looks whether their numbers really change from run to run.
const steady = (text) =>
  text
    .replace(/https?:\/\/[^\s"')]+/g, (url) => url.split(/[?#]/)[0])
    .replace(/\b(?=[0-9a-f-]*\d)[0-9a-f-]{8,}\b/gi, '#')
    .replace(/\d{3,}/g, '#');

// Everything one run can be told by: kind -> what makes two of them the same -> an example.
function signsOf(run) {
  const signs = {
    error: run.errors.map((e) => [steady(`${e.text} ${e.url}`), e.text]),
    'failed request': run.failed.map((f) => [`${f.method} ${steady(f.url)} ${f.why}`, `${f.method} ${f.url}`, f.why]),
    text: (run.text ?? []).map((line) => [steady(line), line]),
    title: run.title === undefined ? [] : [[steady(run.title), run.title]],
    died: run.died.map((who) => [who, undefined, `${who} died`]),
    'did not finish': [
      ...(run.unreachable ? [[run.unreachable, undefined, run.unreachable]] : []),
      ...(run.stuck ? [['stuck', undefined, 'the page did not answer any more']] : []),
      ...(run.finished === false && !run.died.length
        ? [['busy', undefined, 'still loading when the time was up']]
        : []),
    ],
  };
  const seen = new Map();
  for (const [what, list] of Object.entries(signs)) {
    for (const [key, text, why] of list) {
      const name = `${what} ${key}`;
      if (!seen.has(name)) seen.set(name, { what, text, why, texts: [] });
      seen.get(name).texts.push(text);
    }
  }
  return seen;
}

// What only its numbers or addresses tell apart: `ours` when each browser has the same in all its runs and the other
// has something else, `varies` when they change by themselves or one run cannot tell.
function apart(key, ofPlain, ofC1) {
  const [a, b] = [ofPlain, ofC1].map((runs) => runs.map((r) => r.get(key).texts));
  const [inA, inB] = [a, b].map((runs) => new Set(runs.map((texts) => JSON.stringify(texts))));
  if (inA.size === 1 && inB.size === 1 && [...inA][0] === [...inB][0]) return undefined;
  if (inA.size > 1 || inB.size > 1 || a.length < 2 || b.length < 2) return { varies: true };
  const at = a[0].findIndex((text, n) => text !== b[0][n]);
  const place = at < 0 ? a[0].length : at; // One has it more often
  return { ours: [a[0][place], b[0][place]] };
}
// So that the place where two long texts part is in what is shown of them.
function shownFrom(text, other) {
  let at = 0;
  while (at < text.length && text[at] === other?.[at]) at++;
  return at < TEXT - BEFORE ? text : `…${text.slice(at - BEFORE)}`;
}

function sorted(plain, c1) {
  // A page that died has no text. That it died says it all; every line of the other browser would only repeat it.
  const readable = [...plain, ...c1].every((r) => r.text);
  const seen = (r) => signsOf(readable ? r : { ...r, text: undefined, title: undefined });
  const [ofPlain, ofC1] = [plain.map(seen), c1.map(seen)];
  const all = new Map([...ofPlain, ...ofC1].flatMap((m) => [...m]));
  const out = { ours: [], same: [], unsteady: [] };
  for (const [key, sign] of all) {
    const [a, b] = [ofPlain, ofC1].map((runs) => runs.filter((r) => r.has(key)).length);
    const every = [a === plain.length, b === c1.length];
    const row = { ...sign, plain: a, c1: b };
    const parted = every[0] && every[1] && apart(key, ofPlain, ofC1);
    if (parted?.ours) {
      const [ours, theirs] = parted.ours;
      if (ours !== undefined) out.ours.push({ ...row, text: shownFrom(ours, theirs), c1: 0 });
      if (theirs !== undefined) out.ours.push({ ...row, text: shownFrom(theirs, ours), plain: 0 });
    } else if (every[0] && every[1]) out.same.push({ ...row, ...parted });
    else if ((every[0] && !b) || (every[1] && !a)) out.ours.push(row);
    else out.unsteady.push(row);
  }
  return out;
}

// How far apart two groups of numbers must be. C1 records while the page loads, so a little slower is expected.
const MEASURES = {
  load_ms: (n) => Math.max(300, n * 0.5),
  requests: (n) => Math.max(1, n * 0.1),
  page_height: (n) => Math.max(20, n * 0.05),
  page_width: () => 20,
  window_width: () => 20,
};
const NOT_IN_BOTH = 'not compared, because it was not measured in both browsers or was left out';
function measured(plain, c1) {
  const rows = Object.entries(MEASURES).map(([what, room]) => {
    const [a, b] = [plain, c1].map((runs) => runs.map((r) => r[what]).filter((n) => n !== undefined));
    if (!a.length || !b.length) return { what, plain: a, c1: b, missing: NOT_IN_BOTH };
    const spread = Math.max(...[a, b].map((l) => Math.max(...l) - Math.min(...l)));
    const gap = Math.max(Math.min(...b) - Math.max(...a), Math.min(...a) - Math.max(...b));
    return { what, plain: a, c1: b, differs: gap > Math.max(spread, room(Math.min(...a))) };
  });
  return rows;
}

const PROBLEMS = new Set(['error', 'failed request', 'died', 'did not finish']);
function verdict({ ours, same, unsteady }, numbers, runs) {
  const differs = numbers.filter((n) => n.differs).map((n) => n.what);
  if (ours.length || differs.some((what) => what !== 'load_ms')) {
    return 'C1 and plain Brave differ in every run, so this points to C1. See differences and measured.';
  }
  if (differs.length) return 'Only the time to load differs. See load_ms in measured.';
  const broken = same.some((s) => s.what === 'died' || s.what === 'did not finish');
  if (broken) return 'Plain Brave fails in the same way in every run, so this points to the site or the network.';
  if (unsteady.some((u) => u.what === 'died')) {
    return 'A process died, but not in every run. That is not enough to say whose fault it is; try more runs.';
  }
  if (same.some((s) => PROBLEMS.has(s.what)))
    return 'Both browsers have the same problems, so these come from the site.';
  if (unsteady.length) return 'Only things differ that also change between two runs of the same browser.';
  if (!same.some((s) => s.varies)) return 'Nothing differed.';
  return runs < 2
    ? 'Only numbers or addresses in the text differ. One run cannot say whether they change by themselves; try more runs.'
    : 'Only numbers or addresses in the text differ, and they also change between two runs of the same browser.';
}

// What was left out can be the reason for anything that is seen, so nobody is blamed then.
const partly = (said) =>
  /^(Nothing|Only)/.test(said)
    ? 'What may be told does not say whose fault it is, because something was left out. See left_out_are.'
    : `Something was left out, so this is about the rest and does not say whose fault that is. ${said.split(', so ')[0]}.`;

const rowsOf = (runs) => (list) => ({
  total: list.length,
  items: list.slice(0, SHOWN).map(({ what, text, why, plain, c1 }) => ({
    what,
    ...(why && { why }),
    ...(text !== undefined && { data: fromPage('page', { text: text.slice(0, TEXT) }) }),
    in_plain: `${plain} of ${runs}`,
    in_c1: `${c1} of ${runs}`,
  })),
  ...(list.length > SHOWN && { left_out: list.length - SHOWN }),
});

// `plain` and `c1` are the visits of each browser.
export function compareRuns(url, plain, c1) {
  const signs = sorted(plain, c1);
  const left = [...plain, ...c1].reduce((n, r) => n + (r.left_out ?? 0), 0);
  const numbers = measured(plain, c1);
  const rows = rowsOf(plain.length);
  // Text and titles that are the same everywhere are what one expects.
  const shared = signs.same.filter((s) => PROBLEMS.has(s.what));
  return {
    url,
    answer: left ? partly(verdict(signs, numbers, plain.length)) : verdict(signs, numbers, plain.length),
    ...leftOut(left),
    runs: plain.length,
    differences: rows(signs.ours),
    measured: numbers,
    ...(shared.length && { both: rows(shared) }),
    ...(signs.unsteady.length && { changes_by_itself: rows(signs.unsteady) }),
    browsers: { plain: plain[0].browser, c1: c1[0].browser },
    ...(!c1.every((r) => r.recorded) && { missing: 'C1 did not record, so what recording changes was not tested' }),
    note: 'Each browser began with an empty profile and Brave Shields on, and was watched over the debugging interface, which a page can notice in both. Nothing was clicked.',
  };
}

export async function blame(
  url,
  { runs = 2, seconds = 5, timeout = 30000, headless = false, args = [], step = () => {}, mayTell } = {},
) {
  const { plain, c1 } = programs();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-blame-'));
  const all = [...(headless ? [] : AWAY), SIZE, ...args];
  const seen = { plain: [], c1: [] };
  try {
    // By turns, so that a site that changes meanwhile changes for both.
    for (let n = 0; n < runs; n++) {
      step(n, runs, `Visit ${n + 1} of ${runs} in both browsers`);
      const shared = { headless, args: all, seconds, timeout, mayTell };
      seen.plain.push(await visit(url, { program: plain, ...shared }));
      seen.c1.push(await visit(url, { program: c1, record: path.join(folder, `${n}.c1rec`), ...shared }));
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  return compareRuns(url, seen.plain, seen.c1);
}
