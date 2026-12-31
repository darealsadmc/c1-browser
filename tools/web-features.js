// Writes src/web-features.json: Chromium's numbers for the features its own counter reports, by name. Rerun for a new
// Chromium.
import fs from 'node:fs';
import path from 'node:path';
const from = process.argv[2] ?? 'C:/src/c1/src/third_party/blink/public/mojom/use_counter/metrics/web_feature.mojom';
const names = Object.fromEntries(
  [...fs.readFileSync(from, 'utf8').matchAll(/^\s*k(\w+) = (\d+),/gm)].map((m) => [m[2], m[1]]),
);
fs.writeFileSync(path.join(import.meta.dirname, '../src/web-features.json'), JSON.stringify(names));
console.log(Object.keys(names).length, 'features');
