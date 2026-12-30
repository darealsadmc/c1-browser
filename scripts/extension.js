// Makes "C1 Browser.mcpb": one file that adds C1 to the Claude desktop app with a double-click. It holds the server and
// what it needs, and no recordings. The format: https://github.com/modelcontextprotocol/mcpb
//   node scripts/extension.js [folder of C1's data] [file]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { RECIPES } from '../src/recipes.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const root = path.join(import.meta.dirname, '..');
// Files of prettier that src/ imports, as both kinds of module. Read from the imports, so that none is left out.
const srcDir = path.join(root, 'src');
const ofPrettier = fs
  .readdirSync(srcDir)
  .filter((name) => name.endsWith('.js'))
  .flatMap((name) => [...fs.readFileSync(path.join(srcDir, name), 'utf8').matchAll(/from '(prettier\/[\w/]+)'/g)])
  .flatMap(([, name]) => [`node_modules/${name}.js`, `node_modules/${name}.mjs`]);
const NEEDED = [
  'package.json',
  'LICENSE',
  'src',
  'node_modules/prettier/package.json',
  'node_modules/prettier/LICENSE',
  ...new Set(ofPrettier),
];

const filesOf = (name) => {
  const full = path.join(root, name);
  if (!fs.existsSync(full)) return [];
  return fs.statSync(full).isDirectory() ? fs.readdirSync(full).flatMap((n) => filesOf(`${name}/${n}`)) : [name];
};

// A zip file with nothing special in it. The time is always the same, so that the same files give the same bytes.
export function zip(files) {
  const [parts, list] = [[], []];
  let at = 0;
  for (const [name, bytes] of files) {
    const packed = zlib.deflateRawSync(bytes, { level: 9 });
    const named = Buffer.from(name);
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0); // Version needed
    head.writeUInt16LE(0x800, 2); // Names are UTF-8
    head.writeUInt16LE(8, 4); // Deflate
    head.writeUInt16LE(0x21, 8); // 1 January 1980
    head.writeUInt32LE(zlib.crc32(bytes), 10);
    head.writeUInt32LE(packed.length, 14);
    head.writeUInt32LE(bytes.length, 18);
    head.writeUInt16LE(named.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), head, named, packed);
    list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head, place, named);
    at += 4 + head.length + named.length + packed.length;
  }
  const size = list.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...list, end]);
}

export function manifest(tools, data) {
  const { version, description, license } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return {
    manifest_version: '0.3',
    name: 'c1-browser',
    display_name: 'C1 Browser',
    version,
    description,
    license,
    author: { name: 'C1 Browser' },
    server: {
      type: 'node',
      entry_point: 'src/cli.js',
      mcp_config: { command: 'node', args: ['${__dirname}/src/cli.js', 'mcp', '--data', '${user_config.data}'] },
    },
    tools: Object.entries(tools).map(([name, { about }]) => ({ name, description: about })),
    prompts: RECIPES.map(({ name, title, about, input, steps }) => ({
      name,
      description: `${title} ${about}`,
      arguments: [input.name],
      text: `${title}\n${input.name}: \${arguments.${input.name}}\n\n${steps.map((s, n) => `${n + 1}. ${s}`).join('\n')}`,
    })),
    user_config: {
      data: {
        type: 'directory',
        title: 'Data folder of C1',
        description: 'The folder named data beside C1.exe',
        required: true,
        ...(data && { default: path.resolve(data) }),
      },
    },
    compatibility: { platforms: ['win32'], runtimes: { node: '>=24' } },
  };
}

export function makeExtension(data, tools) {
  const files = NEEDED.flatMap(filesOf).map((name) => [name, fs.readFileSync(path.join(root, name))]);
  return zip([['manifest.json', Buffer.from(JSON.stringify(manifest(tools, data), null, 2))], ...files]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [, , data = path.join(root, 'data'), to = path.join(root, 'C1 Browser.mcpb')] = process.argv;
  const store = new Store(data);
  const bytes = makeExtension(data, harness(store, { typed: true }).verbs);
  store.close();
  fs.writeFileSync(to, bytes);
  console.log(`${to}  ${Math.round(bytes.length / 1024)} KB`);
}
