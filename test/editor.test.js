// What scripts/editor.js reads from the build for an editor.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forEditors, wordsOf } from '../scripts/editor.js';

test('the words of a build file come as a compiler gets them', () => {
  const text = 'rule cxx\n  command = clang-cl.exe /c "-imsvcC:/Program Files (x86)/VC" /nologo\n';
  assert.deepEqual(wordsOf(text, 'command'), ['clang-cl.exe', '/c', '-imsvcC:/Program Files (x86)/VC', '/nologo']);
  const flags = 'defines = -DA "-DNAME=\\"a b\\""\ncflags_cc = /std$:c++23preview\n';
  assert.deepEqual(wordsOf(flags, 'defines'), ['-DA', '-DNAME="a b"']);
  assert.deepEqual(wordsOf(flags, 'cflags_cc'), ['/std:c++23preview']);
  assert.deepEqual(wordsOf(flags, 'cflags'), []);
});

test('a flag that is left out takes the word with it that hands it on', () => {
  const flags = '-DUSE_LIBCXX_MODULES /W4 -Xclang -fmodules-cache-path=/x -Xclang -iquote../../brave -fmodules /GR-';
  assert.deepEqual(forEditors(flags.split(' ')), ['/W4', '-Xclang', '-iquote../../brave', '/GR-']);
  const plugins = '-Xclang -add-plugin -Xclang raw-ptr -Xclang -plugin-arg-raw-ptr -Xclang path=a -mllvm -b=0 /MD';
  assert.deepEqual(forEditors(plugins.split(' ')), ['-mllvm', '-b=0', '/MD']);
});
