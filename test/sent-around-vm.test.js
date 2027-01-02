// The command `vm` says where the code around a VM sent what the VM gave. The V8 test program has nothing that leaves a
// page, so JSON.parse() gets the name of fetch() in its trace.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { vmOf } from './analysis.js';
import { NUMBER, vm } from './sending-programs.js';
import { traceOf } from '../src/step-traces.js';
import { verbs } from '../src/vm-verbs.js';

const skip = noHook || noCore;

const inText = (text) => text.replaceAll(/(?<=JSON\.|")parse\b/g, 'fetch');
const inBytes = (bytes) => Buffer.from(Buffer.from(bytes).toString('latin1').replaceAll('parse', 'fetch'), 'latin1');
function renamed(v) {
  if (typeof v === 'string') return inText(v);
  return v instanceof Uint8Array ? inBytes(v) : v;
}
const withFetch = (record) =>
  Object.assign(Object.create(Object.getPrototypeOf(record)), record, {
    fields: Object.fromEntries(Object.entries(record.fields).map(([name, v]) => [name, renamed(v)])),
  });
async function summaryOf(code) {
  const [records] = await traceOf(code);
  return verbs.summary(await vmOf(records.map(withFetch)), { run: 1 });
}

test('names the place to which the code around a VM sent its result', { skip }, async () => {
  const given = `const got = ${vm(NUMBER)};`;
  const { caller_sent: sent, because } = await summaryOf(`${given} JSON.parse('7' + got);`);
  assert.deepEqual(sent?.fields.values, ['fetch argument 1']);
  assert.ok(because.includes('the program itself sent nothing, the code around it sent what it gave'));
  const other = await summaryOf(`${given} JSON.parse('7' + Date.now());`);
  assert.equal(other.caller_sent, undefined);
});
