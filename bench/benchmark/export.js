// Writes the cases as plain files, so that somebody can measure another tool with them:
//   NAME.js           the script, with the arguments that are to be recorded
//   NAME.answers.json the known answers: the instructions of every layer, and what the function gives for other
// arguments
import fs from 'node:fs';
import path from 'node:path';
import { caseNamed } from './cases.js';

export function exportCases(cases, folder) {
  fs.mkdirSync(folder, { recursive: true });
  for (const { name, about, level } of cases) {
    const { script, answer, seen, inputs, layers } = caseNamed(name);
    const answers = {
      name,
      level,
      about,
      recorded: seen,
      results: inputs.map((args) => ({ arguments: args, result: answer(args) })),
      layers: layers.map(({ instructions }) => ({
        instructions: [...instructions].map(([address, { number, name: operation }]) => ({
          address,
          opcode: number,
          operation,
        })),
      })),
    };
    const file = path.join(folder, name.replaceAll('/', '-'));
    fs.writeFileSync(`${file}.js`, `${script(seen)}\n`);
    fs.writeFileSync(`${file}.answers.json`, `${JSON.stringify(answers, null, 1)}\n`);
  }
  console.log(`${cases.length} cases in ${path.resolve(folder)}`);
}
