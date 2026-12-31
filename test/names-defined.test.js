// A name that nobody defined breaks a view only where that line runs, so a test of another view does not see it.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { ESLint } from 'eslint';

const cwd = path.join(import.meta.dirname, '..');
const undefinedIn = (results) =>
  results.flatMap(({ filePath, messages }) =>
    messages
      .filter((m) => m.fatal || m.ruleId === 'no-undef')
      .map((m) => `${path.relative(cwd, filePath)}:${m.line} ${m.message}`),
  );

test('every name in the interface and the tools is defined', async () => {
  const eslint = new ESLint({ cwd });
  const seen = await eslint.lintText('missing(1);', { filePath: 'interface/made-up.js' });
  assert.deepEqual(undefinedIn(seen), [`${path.join('interface', 'made-up.js')}:1 'missing' is not defined.`]);
  assert.deepEqual(undefinedIn(await eslint.lintFiles(['interface', 'src', 'scripts'])), []);
});
