import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parsePlan, render } from '../tools/progress.js';

const HEAD = '## Milestones\n- M1 | One | gate\n## Area\n';
test('PLAN.md parses and mistakes name their line', () => {
  const plan = parsePlan(fs.readFileSync(path.join(import.meta.dirname, '../PLAN.md'), 'utf8')),
    names = plan.areas.flatMap((a) => a.items.map((i) => i.name));
  assert.ok(names.length > 50);
  assert.equal(new Set(names).size, names.length);
  assert.ok(plan.decisions.some((d) => d.open) && plan.decisions.some((d) => !d.open));
  assert.throws(() => parsePlan('## Decisions\n- [x] Topic | no outcome'), /line 2/);
  assert.throws(() => parsePlan(`${HEAD}- [x] A | M9 | 1 | C++ | d`), /line 4: unknown milestone M9/);
  assert.throws(() => parsePlan(`${HEAD}- [y] A | M1 | 1 | C++ | d`), /line 4/);
  assert.throws(() => parsePlan(`${HEAD}- [x] A | M1 | 1 | COBOL | d`), /line 4: unknown language "COBOL"/);
});
test('plan text cannot break out of the page script', () => {
  const html = render(parsePlan(`${HEAD}- [x] </script><b>$& | M1 | 1 | C++ | d`));
  assert.ok(!html.includes('</script><b>'));
  assert.ok(html.includes('\\u003c/script>\\u003cb>$&'));
});
