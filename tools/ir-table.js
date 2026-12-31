// Writes the table of operations in docs/IR.md from schema/ir/operations.json. `--check` only says whether it is right.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.join(import.meta.dirname, '..');
const DOCS = path.join(ROOT, 'docs/IR.md');
const [BEGIN, END] = ['<!-- operations -->', '<!-- end of operations -->'];
const code = (text) => `\`${text.replaceAll('|', '\\|')}\``;

export function table({ operations, ends }) {
  const rows = Object.entries(operations).map(
    ([name, { args, out, effect, calm, throws, flags = [], optional = [], says, js }]) => {
      const marks = [...args, ...flags.map((flag) => `${flag}${optional.includes(flag) ? '?' : ''}=`)].join(' ');
      const results = out === 1 ? '' : ` → ${out || 'nothing'}`;
      const what = `${effect}${calm ? `, calm with ${calm}` : ''}${throws ? ', throws' : ''}`;
      return `| ${code(name)} | ${marks && code(marks)}${results} | ${what} | ${says} | ${code(js)} |`;
    },
  );
  const last = Object.entries(ends).map(([name, { args, edges, flags = [], says }]) => {
    const marks = [...args, ...flags.map((flag) => `${flag}=`)].join(' ');
    return `| ${code(name)} | ${marks && code(marks)} | ${edges.map(code).join(' ')} | ${says} |`;
  });
  return [
    '`a?` can be missing, `a*` is any number of them, `name=` is a mark that is no value. A yes or no that is missing is a no.',
    '',
    '| Operation | Takes | Effect | What it does | In JavaScript |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    '| End of a block | Takes | Ways | What it does |',
    '|---|---|---|---|',
    ...last,
  ].join('\n');
}
/** The text of docs/IR.md with the table as it has to be. */
export function withTable(text, operations) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const [before, rest] = text.split(BEGIN);
  const after = rest.split(END)[1];
  return [before + BEGIN, '', ...table(operations).split('\n'), '', END + after].join(nl);
}

if (process.argv[1] === import.meta.filename) {
  const text = fs.readFileSync(DOCS, 'utf8');
  const right = withTable(text, JSON.parse(fs.readFileSync(path.join(ROOT, 'schema/ir/operations.json'), 'utf8')));
  if (process.argv.includes('--check')) process.exitCode = right === text ? 0 : 1;
  else fs.writeFileSync(DOCS, right);
}
