// NOTICE names every library from outside that the service holds, in the version that is built.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const read = (...names) => fs.readFileSync(path.join(import.meta.dirname, '..', ...names), 'utf8');
const ONLY_BUILDS = ['cc', 'find-msvc-tools', 'pkg-config', 'shlex', 'vcpkg'];

test('every library of the service stands in NOTICE', () => {
  const packages = read('service', 'Cargo.lock').split('[[package]]').slice(1);
  const held = packages.flatMap((one) => {
    const [name, version] = ['name', 'version'].map((field) => new RegExp(`^${field} = "(.*)"$`, 'm').exec(one)[1]);
    return /^source = /m.test(one) && !ONLY_BUILDS.includes(name) ? [`${name} ${version}`] : [];
  });
  const told = [...read('NOTICE').matchAll(/^\| ([a-z][\w-]*) \| (\d[\d.]*) \|/gm)].map(([, ...one]) => one.join(' '));
  assert.ok(held.length > 2);
  assert.deepEqual(told.toSorted(), held.toSorted());
});
