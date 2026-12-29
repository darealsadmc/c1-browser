// Programs handed to Ghidra. Ghidra itself is not run here: its script is compiled and run against stand-ins that have
// the methods of FlatProgramAPI that it uses, with the signatures of Ghidra 12.0.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { harmless, marksOf, marksText, programKind } from '../src/ghidra.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';
import { Module } from '../src/wasm-verbs.js';
import { buildModule } from './wasm-build.js';

const MODULE = fileURLToPath(new URL('data/hashes-O2.wasm', import.meta.url));
const CODE = 0x80000000;
const folderFor = (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-ghidra-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
};
const pe = () => {
  const bytes = Buffer.alloc(200);
  bytes.write('MZ', 'latin1');
  bytes.writeUInt32LE(128, 60);
  bytes.write('PE\0\0', 128, 'latin1');
  return bytes;
};

test('programs are told by how they begin, and texts are none', () => {
  const hex = (text) => Buffer.from(text.replaceAll(' ', ''), 'hex');
  for (const [bytes, kind] of [
    [fs.readFileSync(MODULE), 'WebAssembly'],
    [pe(), 'PE'],
    [hex('7f454c46 02010100'), 'ELF'],
    [hex('cffaedfe 07000001'), 'Mach-O'],
    [hex('cafebabe 00000002'), 'Mach-O'],
    [hex('cafebabe 00000041'), 'Java'],
    [Buffer.from('dex\n035\0'), 'DEX'],
    [Buffer.from('MZ is how this text begins, and it goes on for long enough to have a place 60'), null],
    [hex('0061736d 0d000100'), null], // A component, not a module of version 1
    [Buffer.from('MZ'), null],
  ])
    assert.equal(programKind(bytes), kind, bytes.subarray(0, 8).toString('hex'));
});

test('marks stand where the extension of Ghidra has functions, tables and code', () => {
  const x = new Module(fs.readFileSync(MODULE));
  const { marks } = marksOf(x);
  // The start of a function here is the one behind its size, found by reading the code section again.
  const bytes = x.bytes;
  const u32 = (at) => {
    let [value, shift] = [0, 0];
    for (;;) {
      const b = bytes[at++];
      value |= (b & 127) << shift;
      shift += 7;
      if (!(b & 128)) return [value >>> 0, at];
    }
  };
  const starts = [];
  for (let at = 8; at < bytes.length;) {
    const id = bytes[at];
    const [size, from] = u32(at + 1);
    if (id === 10) {
      let [count, next] = u32(from);
      while (count--) {
        const [length, start] = u32(next);
        starts.push(CODE + start);
        next = start + length;
      }
    }
    at = from + size;
  }
  assert.deepEqual(
    marks.filter((m) => m.kind === 'function').map((m) => m.address),
    starts,
  );
  const crc = marks.find((m) => m.kind === 'function' && /, crc32 /.test(m.text));
  assert.match(crc.text, /\nuses the CRC-32 table/);
  const sha = marks.find((m) => m.kind === 'function' && /, sha1_init /.test(m.text));
  assert.match(sha.text, /\nSHA-1, \w+\. Signs: /);
  assert.ok(marks.some((m) => m.kind === 'bookmark' && m.address === sha.address && /^SHA-1/.test(m.text)));
  for (const t of x.known.tables) assert.ok(marks.some((m) => m.kind === 'label' && m.address === t.address));
});

test('a page cannot write what Ghidra would do at a click', () => {
  assert.ok(!harmless('a {@execute "calc.exe"} {@url x}\n\u202e').includes('{@'));
  assert.ok(!/[\n\u202e]/.test(harmless('a\n\u202e')));
  const name = 'x{@execute "calc.exe" "" "look"}\ty\nlabel\t0\tz';
  const bytes = buildModule({ functions: [{ code: 'nop', name }] });
  const text = marksText(bytes, marksOf(new Module(Buffer.from(bytes))).marks);
  assert.ok(!text.includes('{@'));
  const lines = text.trimEnd().split('\n');
  assert.equal(lines.length, 2); // The head and the one function
  assert.ok(lines.every((l, n) => l.split('\t').length === (n ? 3 : 2)));
});

test('the verb lists programs, writes a folder, and refuses what is none', async (t) => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'c1-ghidra-')));
  t.after(() => store.remove());
  const id = store.insert('instances', { url: 'https://shop.example/' });
  const add = (url, bytes) =>
    store.insert('requests', { instance: id, method: 'GET', url, status: 200, resp_body: store.put(bytes) });
  const program = add('https://shop.example/setup.exe', pe());
  const page = add('https://shop.example/', Buffer.from('<p>a page</p>'));
  add('https://shop.example/app.apk', Buffer.from('504b03040000000000', 'hex'));
  const { call } = harness(store);
  const list = await call('ghidra', { program: String(id) });
  assert.deepEqual(
    list.rows.map((r) => [r.request, r.format, r.size]),
    [[program, 'PE', 200]],
  );
  assert.match(list.notes[0], /^1 answers are ZIP/);
  const made = await call('ghidra', { program: String(id), request: program });
  assert.deepEqual(fs.readdirSync(path.dirname(made.file)), ['program.bin']);
  assert.ok(fs.readFileSync(made.file).equals(pe()));
  await assert.rejects(call('ghidra', { program: String(id), request: page }), /no program that is known/);
  await assert.rejects(call('ghidra', { program: String(id), request: 999 }), /no request 999/);
  assert.equal(fs.readdirSync(path.join(store.dir, 'ghidra')).length, 1, 'a refused one leaves no folder');

  const module = await call('ghidra', { program: MODULE });
  const folder = path.dirname(module.file);
  assert.notEqual(folder, path.dirname(made.file));
  assert.deepEqual(fs.readdirSync(folder).sort(), ['C1Marks.java', 'marks.tsv', 'module.wasm']);
  assert.ok(fs.readFileSync(module.file).equals(fs.readFileSync(MODULE)));
  assert.match(module.command, /-postScript C1Marks\.java$/);
  // For an agent these are our own words.
  const typed = await harness(store, { typed: true }).call('ghidra', { program: MODULE });
  assert.ok(!JSON.stringify(typed).includes('untrusted_'), JSON.stringify(typed));
});

const STAND_INS = {
  'ghidra/program/model/address/Address.java':
    'package ghidra.program.model.address; public record Address(long at) {}',
  'ghidra/app/script/GhidraScript.java': `package ghidra.app.script;
import ghidra.program.model.address.Address;
import java.util.*;
public abstract class GhidraScript {
  public static class ResourceFile {
    final java.io.File f; ResourceFile(java.io.File f) { this.f = f; }
    public ResourceFile getParentFile() { return new ResourceFile(f.getParentFile()); }
    public String getAbsolutePath() { return f.getAbsolutePath(); }
  }
  public static class Namespace {}
  public static class Memory { public boolean contains(Address a) { return a.at() < 0x90000000L; } }
  public static class Program {
    public String getExecutableSHA256() { return System.getProperty("sha"); }
    public Memory getMemory() { return new Memory(); }
    public Namespace getGlobalNamespace() { return new Namespace(); }
  }
  public static class Monitor { public void checkCancelled() {} }
  protected Program currentProgram = new Program();
  protected Monitor monitor = new Monitor();
  final Map<String, String> kept = new TreeMap<>();
  protected abstract void run() throws Exception;
  public String[] getScriptArgs() { return new String[0]; }
  public final ResourceFile getSourceFile() { return new ResourceFile(new java.io.File(System.getProperty("script"))); }
  public java.io.File askFile(String title, String button) { throw new IllegalStateException("asked"); }
  public final Address toAddr(long at) { return new Address(at); }
  public void println(String s) { System.out.println("said " + s); }
  String at(String kind, Address a) { return kind + " " + Long.toHexString(a.at()); }
  public final String getPlateComment(Address a) { return kept.get(at("function", a)); }
  public final boolean setPlateComment(Address a, String s) { kept.put(at("function", a), s); return true; }
  public final String getPreComment(Address a) { return kept.get(at("comment", a)); }
  public final boolean setPreComment(Address a, String s) { kept.put(at("comment", a), s); return true; }
  public final Object createBookmark(Address a, String category, String note) { return kept.put(at("bookmark", a) + " " + note, note); }
  public final Object getSymbolAt(Address a, String name, Namespace n) { return kept.get(at("label", a) + " " + name); }
  public final Object createLabel(Address a, String name, boolean first) { return kept.put(at("label", a) + " " + name, name); }
  public static void main(String[] args) throws Exception {
    GhidraScript s = (GhidraScript) Class.forName("C1Marks").getDeclaredConstructor().newInstance();
    s.run(); int once = s.kept.toString().length(); s.run();
    if (once != s.kept.toString().length()) throw new IllegalStateException("a second run adds more");
    for (var e : s.kept.entrySet()) System.out.println(Base64.getEncoder().encodeToString((e.getKey() + "=" + e.getValue()).getBytes("UTF-8")));
  }
}`,
};
const hasJava = spawnSync('javac', ['-version']).status === 0;
test('the script reads the marks and sets each at its place', { skip: !hasJava && 'there is no javac' }, (t) => {
  const folder = folderFor(t);
  for (const [name, text] of Object.entries(STAND_INS)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    fs.writeFileSync(path.join(folder, name), text);
  }
  const script = path.join(folder, 'C1Marks.java');
  fs.copyFileSync(new URL('../src/ghidra/C1Marks.java', import.meta.url), script);
  const bytes = fs.readFileSync(MODULE);
  const { marks } = marksOf(new Module(bytes));
  const odd = { kind: 'comment', address: 5, text: 'a\\nb\tc\nd \\ ü' };
  const outside = { kind: 'comment', address: 0xa0000000, text: 'nowhere' };
  fs.writeFileSync(path.join(folder, 'marks.tsv'), marksText(bytes, [...marks, odd, outside]));
  execFileSync('javac', ['-d', folder, '-sourcepath', folder, script]);
  const run = (sha) => spawnSync('java', ['-cp', folder, `-Dsha=${sha}`, `-Dscript=${script}`, 'ghidra.app.script.GhidraScript'], { encoding: 'utf8' }); // prettier-ignore
  const digest = createHash('sha256').update(bytes).digest('hex');
  const good = run(digest);
  assert.equal(good.status, 0, good.stderr);
  const [said, ...lines] = good.stdout.split(/\r?\n/).filter(Boolean);
  assert.equal(said, `said C1: ${marks.length + 1} marks are set, 1 have no memory here`);
  const set = lines.filter((l) => !l.startsWith('said')).map((l) => Buffer.from(l, 'base64').toString());
  assert.ok(set.includes(`comment 5=${odd.text}`), 'every letter comes through');
  for (const { kind, address, text } of marks) {
    const at = `${kind} ${address.toString(16)}`;
    assert.ok(
      set.some((s) => s.startsWith(at) && s.includes(text)),
      `${at} ${text}`,
    );
  }
  const other = run('00'.repeat(32));
  assert.notEqual(other.status, 0);
  assert.match(other.stderr, /belong to another module/);
});
