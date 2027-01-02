// Runs the test files that need no browser in parts, as GitHub does it, and says at the end what ran and what did not.
//   node test/parts.js run <part> <of> <folder>    runs one part and writes its report into the folder
//   node test/parts.js tell <of> <folder>          reads all reports, prints a summary, fails if anything is missing
// Files that need our browser stand in needs-browser.txt. Every other file runs, so a new one can not be forgotten: if
// it needs a browser it fails here until it is on the list.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const AT_ONCE = 3;
const MINUTES = 10; // For one file
const REPORTER = new URL('lines-reporter.js', import.meta.url).href;

/** The files to run, and those left to a computer with our browser. Throws when the list names one that is gone. */
export function filesOf(folder = HERE) {
  const all = fs.readdirSync(folder).filter((name) => name.endsWith('.test.js')).sort(); // prettier-ignore
  const text = fs.readFileSync(path.join(folder, 'needs-browser.txt'), 'utf8');
  const listed = text.split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
  const gone = listed.filter((name) => !all.includes(name));
  if (gone.length) throw new Error(`needs-browser.txt names files that are not there: ${gone.join(', ')}`);
  return { run: all.filter((name) => !listed.includes(name)), browser: listed };
}

const linesOf = (file) =>
  fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) // prettier-ignore
    : [];

// One file in a process of its own: its tests, and what it printed when it did not pass.
function runFile(name, folder) {
  const file = path.join(HERE, name);
  const lines = path.join(folder, `${name}.lines`);
  const args = ['--max-old-space-size=2000', '--test', '--test-force-exit', '--test-reporter=spec'];
  args.push(
    '--test-reporter-destination=stdout',
    `--test-reporter=${REPORTER}`,
    `--test-reporter-destination=${lines}`,
  );
  // Empty: no V8 test program, also where one lies at the usual place.
  const env = { ...process.env, C1_HOOK: '' };
  const begun = performance.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, [...args, file], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const said = [];
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (bytes) => said.push(bytes));
    const timer = setTimeout(() => child.kill(), MINUTES * 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      // A file without a test, or one that ended before its first, is told as one test with the name of the file.
      const tests = linesOf(lines).filter((test) => !test.ok || path.basename(test.name) !== name);
      fs.rmSync(lines, { force: true });
      const ok = code === 0 && tests.length > 0 && tests.every((test) => test.ok || test.todo);
      const seconds = Math.round((performance.now() - begun) / 100) / 10;
      done({ name, ok, code, seconds, tests, said: ok ? '' : Buffer.concat(said).toString() });
    });
  });
}

async function runPart(part, of, folder) {
  fs.mkdirSync(folder, { recursive: true });
  const waiting = filesOf().run.filter((_, at) => at % of === part - 1);
  const files = [];
  const worker = async () => {
    while (waiting.length) {
      const { said, ...file } = await runFile(waiting.shift(), folder);
      files.push(file);
      console.log(`${file.ok ? 'ok    ' : 'FAILED'} ${file.name} ${file.seconds} s, ${file.tests.length} tests`);
      if (!file.ok) console.log(said);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  fs.writeFileSync(path.join(folder, `part-${part}.json`), JSON.stringify(files));
  const failed = files.filter((file) => !file.ok);
  if (failed.length) console.log(`Failed: ${failed.map((file) => file.name).join(', ')}`);
  return !failed.length;
}

const reasonOf = ({ skip }) => (typeof skip === 'string' && skip ? skip : 'no reason given');
const listOf = (title, lines) => [`<details><summary>${title}</summary>`, '', ...lines.map((line) => `- ${line}`), '', '</details>', '']; // prettier-ignore

/** What the reports say together: { text, ok }. `expected` is what filesOf() gives. */
export function summaryOf(reports, { run, browser }) {
  const tests = reports.flatMap((file) => file.tests.map((test) => ({ ...test, file: file.name })));
  const skipped = tests.filter((test) => test.skip !== undefined && test.skip !== false);
  const failed = tests.filter((test) => !test.ok && !test.todo);
  const missing = run.filter((name) => !reports.some((file) => file.name === name));
  const broken = reports.filter((file) => !file.ok);
  const unbuilt = skipped.filter((test) => reasonOf(test).startsWith('core/ is not built'));
  const idle = reports.filter((file) => file.tests.length && file.tests.every((test) => test.skip));
  const reasons = Map.groupBy(skipped, reasonOf);
  const unfinished = tests.filter((test) => !test.ok && test.todo);
  const passed = tests.length - skipped.length - failed.length - unfinished.length;
  const text = [
    `## ${passed} tests passed, ${failed.length} failed, ${skipped.length} skipped`,
    '',
    `${reports.length} of ${run.length + browser.length} test files were started. ` +
      `**${browser.length} files were not run, because they need our browser**, and in ${idle.length} every test was skipped.`,
    '',
    ...broken.map((file) => `- **Failed**: ${file.name}${file.tests.length ? '' : ', no test in it ran'}`),
    ...missing.map((name) => `- **Not run**: ${name}, no part told of it`),
    ...(unbuilt.length ? [`- **${unbuilt.length} tests found no core**, although it was built for them`] : []),
    ...unfinished.map((test) => `- Failed, but marked as not finished: ${test.file}, ${test.name}`),
    '',
    '| Skipped | Files | Why |',
    '|---:|---:|---|',
    ...[...reasons]
      .sort((a, b) => b[1].length - a[1].length)
      .map(
        ([why, all]) =>
          `| ${all.length} | ${new Set(all.map((test) => test.file)).size} | ${why.replaceAll('|', '\\|')} |`,
      ),
    '',
    ...listOf(`${browser.length} files that need our browser and were not run`, browser),
    ...listOf(`${idle.length} files in which every test was skipped`, idle.map((file) => `${file.name}: ${[...new Set(file.tests.map(reasonOf))].join('; ')}`)), // prettier-ignore
  ].join('\n');
  return { text, ok: !broken.length && !missing.length && !unbuilt.length && reports.length > 0 };
}

function tell(of, folder) {
  const parts = Array.from({ length: of }, (_, at) => path.join(folder, `part-${at + 1}.json`));
  const reports = parts.flatMap((file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []));
  const { text, ok } = summaryOf(reports, filesOf());
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  return ok;
}

if (import.meta.main) {
  const [what, ...rest] = process.argv.slice(2);
  const ok =
    what === 'run'
      ? await runPart(Number(rest[0]), Number(rest[1]), path.resolve(rest[2]))
      : tell(Number(rest[0]), path.resolve(rest[1]));
  process.exitCode = ok ? 0 : 1;
}
