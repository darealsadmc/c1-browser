// Slow questions of the page: which answer counts, and what happens when somebody does not want to wait.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { Latest } = await pageModule('latest.js');
function slow() {
  const open = [];
  const latest = new Latest((question) => new Promise((answer) => open.push({ question, answer })), () => {}); // prettier-ignore
  return { latest, open };
}
const turn = () =>
  new Promise((go) => {
    setTimeout(go);
  });

test('the answer to an older question does not count', async () => {
  const { latest, open } = slow();
  latest.want({ text: 'a' }, 1);
  latest.want({ text: 'b' }, 1);
  open[1].answer({ found: 'b' });
  open[0].answer({ found: 'a' });
  await turn();
  assert.deepEqual([latest.data, latest.isAsking], [{ found: 'b' }, false]);
});

test('a stopped question is not asked again before another one', async () => {
  const { latest, open } = slow();
  latest.want({ text: 'a' }, 1);
  latest.stop();
  assert.deepEqual([latest.isAsking, latest.error], [false, 'Stopped']);
  latest.want({ text: 'a' }, 2); // More was recorded meanwhile
  assert.equal(open.length, 1);
  open[0].answer({ found: 'too late' });
  await turn();
  assert.equal(latest.data, null);
  latest.want({ text: 'b' }, 2);
  assert.equal(open.length, 2);
  open[1].answer({ found: 'b' });
  await turn();
  assert.deepEqual([latest.data, latest.error], [{ found: 'b' }, '']);
});
