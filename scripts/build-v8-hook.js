// Builds engine/v8/run.exe against the v8.dll of the Brave build, and limited.exe, which limits its memory. Reads the
// build folder and never writes to it. build-v8-hook.js [folder] [limited]: with the word only limited.exe is made,
// which needs no v8.dll and takes a second.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const OUT = process.env.C1_OUT ?? 'C:/src/c1/src/out/Component',
  HERE = path.join(import.meta.dirname, '../engine/v8'),
  TO = process.argv[2] ?? 'C:/src/c1/hook-test-engine';
const ninja = (f) => fs.readFileSync(path.join(OUT, f), 'utf8'),
  d8 = ninja('obj/v8/d8.ninja'),
  tools = ninja('toolchain.ninja');
const plain = (s) => s.replace(/\$([:$ ])/g, '$1'),
  variable = (n) => plain(new RegExp(`^\\s*${n} = (.*)$`, 'm').exec(d8)[1]);
const rule = (n) => plain(new RegExp(`^rule ${n}\\r?\\n\\s*command = (.*)$`, 'm').exec(tools)[1]);
const run = (exe, args) => {
  const rsp = path.join(TO, 'args.rsp');
  fs.writeFileSync(rsp, args.join('\n'));
  const r = spawnSync(path.join(OUT, exe), [`@${rsp}`], { cwd: OUT, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
fs.mkdirSync(TO, { recursive: true });
const llvm = '../../third_party/llvm-build/Release+Asserts/bin/',
  objects = [];
const sdk = rule('cxx').match(/"-imsvc[^"]*"/g),
  libs = rule('link').match(/"-libpath:[^"]*"|-libpath:[^ "]+/g);
const limited = path.join(TO, 'limited'),
  alone = path.join(HERE, 'limited.cc').replaceAll('\\', '/');
run(`${llvm}clang-cl.exe`, [
  '/c',
  `"${alone}"`,
  `/Fo"${limited}.obj"`.replaceAll('\\', '/'),
  ...sdk,
  '/nologo /O1 /MT /W4 /WX /utf-8 -m64',
]);
run(`${llvm}lld-link.exe`, ['/nologo', `/OUT:"${limited}.exe"`, ...libs, `"${limited}.obj"`, '/SUBSYSTEM:CONSOLE']);
console.log('built', `${limited}.exe`);
if (process.argv[3] === 'limited') process.exit();
const common = [
  variable('defines').replace(' -DUSE_LIBCXX_MODULES', ''),
  variable('include_dirs'),
  '-I../../third_party/libc++/src/include',
  '-I../../base/allocator/partition_allocator/src',
  '-Igen/base/allocator/partition_allocator/src',
  ...sdk,
  '/nologo /std:c++23preview /GR- /EHs-c- /MD /O2 /bigobj /utf-8 /Zc:dllexportInlines- /Zc:twoPhase -m64 -msse3 -fmsc-version=1934 -w -D_HAS_EXCEPTIONS=0',
];
for (const name of ['calls', 'program_copies', 'steps', 'tracer', 'run']) {
  const object = path.join(TO, `${name}.obj`).replaceAll('\\', '/'),
    source = path.join(HERE, `${name}.cc`).replaceAll('\\', '/');
  const inputs = [
    source,
    ...[
      'build_name.h',
      'calls.h',
      'known_objects.h',
      'page_functions.h',
      'program_copies.h',
      'steps.h',
      'trace_out.h',
      'tracer.h',
      '../answers.h',
      'host_inputs.h',
      '../access_trace.h',
      '../record_format.h',
      '../telemetry_ring.h',
    ].map((f) => path.join(HERE, f)),
  ];
  objects.push(`"${object}"`);
  if (fs.existsSync(object) && inputs.every((f) => fs.statSync(f).mtimeMs < fs.statSync(object).mtimeMs)) continue;
  run(`${llvm}clang-cl.exe`, ['/c', `"${source}"`, `/Fo"${object}"`, ...common]);
}
const needed = /^build \.\/d8\.exe.*$/m.exec(d8)[0].match(/\.\/[^ ]+\.dll\.lib/g);
run(`${llvm}lld-link.exe`, [
  '/nologo',
  `/OUT:"${path.join(TO, 'run.exe')}"`,
  ...libs,
  ...objects,
  ...needed,
  variable('libs'),
  '/DEFAULTLIB:msvcprt.lib /SUBSYSTEM:CONSOLE /ignore:4199 /STACK:2097152 /alternatename:hypotf=_hypotf',
]);
// Windows has an icuuc.dll of its own and would find it first, so the right DLLs sit beside the program. The build's
// stay unlocked.
const copy = (f) => {
  const from = path.join(OUT, f),
    to = path.join(TO, f);
  if (!fs.existsSync(from)) return;
  const s = fs.statSync(from);
  if (!fs.existsSync(to) || fs.statSync(to).mtimeMs !== s.mtimeMs) {
    fs.copyFileSync(from, to);
    fs.utimesSync(to, s.atime, s.mtime);
  }
};
for (const f of [
  ...needed.map((n) => path.basename(n, '.lib')),
  'third_party_zlib.dll',
  'third_party_boringssl.dll',
  'VCRUNTIME140.dll',
  'VCRUNTIME140_1.dll',
  'snapshot_blob.bin',
  'icudtl.dat',
])
  copy(f);
console.log('built', path.join(TO, 'run.exe'));
