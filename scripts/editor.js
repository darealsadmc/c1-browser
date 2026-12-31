// Tells an editor how the C++ files here are compiled. They belong into the source tree of Brave, which lies elsewhere,
// and without this an editor finds none of its headers and shows errors that no compiler has.
//
//    node scripts/editor.js [C:/src/c1/src]
//
// It writes compile_commands.json and .vscode/c_cpp_properties.json, for this computer only and in .gitignore. The
// settings are those of the build in out/Component, which is only read. Headers named by their place in Brave
// (brave/components/c1/…) come from the tree, so `engine.js copy` has to have run since they changed: else the editor
// compares new code with old headers.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const slashed = (file) => file.replaceAll('\\', '/');
// Folder of ours -> the part of the build that its files belong to.
const PARTS = [
  [/^engine\/brave\/(browser|components|content|net|services)\//, 'obj/brave/browser/c1/c1.ninja'],
  [/^engine\/brave\/third_party\/blink\//, 'obj/third_party/blink/renderer/core/core.ninja'],
  [/^engine\//, 'obj/v8/v8_base_without_compiler.ninja'],
];
// The build compiles the standard library as modules and has checks of its own as plugins. An editor can do neither.
const isOfBuild = (flag) => /USE_LIBCXX_MODULES|-module|fmodule|-plugin|warning-suppression-mappings/.test(flag);
/** Leaves those out, each with the word in front of it that hands it on. What follows -plugin-arg is handed on too. */
export function forEditors(words) {
  const kept = [];
  for (let n = 0; n < words.length; n++) {
    const isHandedOn = words[n] === '-Xclang';
    const flag = isHandedOn ? words[++n] : words[n];
    if (!isOfBuild(flag)) kept.push(...(isHandedOn ? ['-Xclang', flag] : [flag]));
    else if (/^-(add-plugin|plugin-arg)/.test(flag)) n += 2;
  }
  return kept;
}

/** The words of a variable in a .ninja file, as the shell would give them to the compiler. */
export function wordsOf(text, name) {
  const line = new RegExp(`^ *${name} = (.*)$`, 'm').exec(text)?.[1] ?? '';
  return (line.match(/(?:"(?:\\.|[^"\\])*"|\S)+/g) ?? []).map((word) =>
    word.replace(/"((?:\\.|[^"\\])*)"/g, (_, inside) => inside.replaceAll('\\"', '"')).replace(/\$([ :$])/g, '$1'),
  );
}

/** The flags of one part of the build. `out`: the folder of the build. */
function flagsOf(part, out) {
  const text = fs.readFileSync(path.join(out, part), 'utf8');
  const tools = fs.readFileSync(path.join(out, 'toolchain.ninja'), 'utf8');
  const system = wordsOf(/^rule cxx\r?\n( *command = .*)/m.exec(tools)[1], 'command');
  const own = [...new Set(headerFolders())].map((folder) => `-I${slashed(path.join(root, folder))}`);
  const flags = ['defines', 'include_dirs', 'cflags', 'cflags_cc'].flatMap((name) => wordsOf(text, name));
  return [...own, ...system.filter((word) => word.startsWith('-imsvc')), ...forEditors(flags)];
}
const ourFiles = () =>
  execFileSync('git', ['-C', root, 'ls-files', '*.cc', '*.h'], { encoding: 'utf8' }).split('\n').filter(Boolean);
// The test programs name our headers without a folder.
const headerFolders = () => [
  'engine',
  ...ourFiles()
    .filter((f) => /^engine\/.*\.h$/.test(f))
    .map((f) => path.posix.dirname(f)),
];

export function commands(tree) {
  const out = path.join(tree, 'out/Component');
  const compiler = slashed(path.join(tree, 'third_party/llvm-build/Release+Asserts/bin/clang-cl.exe'));
  const flags = new Map(PARTS.map(([, part]) => [part, flagsOf(part, out)]));
  return ourFiles().flatMap((file) => {
    const part = PARTS.find(([folder]) => folder.test(file))?.[1]; // None: Brave does not compile it
    const full = slashed(path.join(root, file));
    return part ? [{ directory: slashed(out), file: full, arguments: [compiler, ...flags.get(part), '/c', full] }] : [];
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const tree = process.argv[2] ?? 'C:/src/c1/src';
  if (!fs.existsSync(path.join(tree, 'out/Component/toolchain.ninja')))
    throw new Error(
      `There is no build in ${tree}. Give the folder of the source tree: node scripts/editor.js <folder>`,
    );
  const all = commands(tree);
  fs.writeFileSync(path.join(root, 'compile_commands.json'), JSON.stringify(all, null, 1));
  const folder = path.join(root, '.vscode');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, 'c_cpp_properties.json');
  const kept = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 4, configurations: [] };
  const named = {
    name: 'Brave',
    compilerPath: all[0].arguments[0],
    compileCommands: '${workspaceFolder}/compile_commands.json',
    cppStandard: 'c++23',
    intelliSenseMode: 'windows-clang-x64',
    // Otherwise it reads all of Chromium for its list of names, which takes gigabytes.
    browse: { path: ['${workspaceFolder}/engine', '${workspaceFolder}/launcher'], limitSymbolsToIncludedHeaders: true },
  };
  kept.configurations = [named, ...kept.configurations.filter(({ name }) => name !== named.name)];
  fs.writeFileSync(file, JSON.stringify(kept, null, 2));
  console.log(`${all.length} C++ files are described for the editor`);
}
