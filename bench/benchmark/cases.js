// The test VMs from easy to hard. Each case has:
//   part, level, about    where it belongs and what makes it hard
//   script(args)          a script whose last value is what the protected function gives
//   answer(args)          the same without any VM
//   seen, second, unseen  what is recorded, a second recording that tells inputs from constants, and what never is
//   given(args)           the arguments as the program sees them, where a script adds something to them
//   world(args)           global names that the script has made, for a decompiled program that uses them
//   outcome()             where the result is, if the program does not return it
//   layers                known answers for each VM, the outermost first (truth.js); none where only results are known
import fs from 'node:fs';
import vm from 'node:vm';
import { answerOf, build, PROGRAMS } from '../blind/index.js';
import { DOES } from '../blind/inner.js';
import { WAYS } from '../blind/outer.js';
import { compile } from '../compile.js';
import { inBoxes } from '../boxed-vm.js';
import { behindEval } from '../eval-vm.js';
import { buildNames, buildOf } from '../builds.js';
import { formAnswer, formNames, formOf } from '../forms.js';
import { functionVms } from '../function-vms.js';
import { hard } from '../hard-vm.js';
import { calling, CHOICES, choosing, placing } from '../input-choices.js';
import { programs } from '../programs.js';
import { inputsLike } from './inputs.js';
import { randomProgram } from './random-programs.js';
import { blindInner, blindOuter, compiledLayers, hardLayer, virtualizerLayer, walk, watchedLayer } from './truth.js';

const virtualizer = new URL('../others/js-virtualizer/', import.meta.url);

const compiled =
  (name, options, make = compile) =>
  () => {
    const made = make(programs[name].code, options);
    const { seen, unseen } = programs[name];
    return {
      script: made.source,
      answer: made.expected,
      seen,
      second: unseen[0],
      unseen: unseen.slice(1),
      layers: compiledLayers(made),
    };
  };

const blind = (name, options) => () => {
  const { code, inputs, unseen, truth } = build(name, options);
  return {
    script: (args) => `(${code})(${args.map((arg) => JSON.stringify(arg)).join(', ')})`,
    answer: (args) => answerOf(name, args),
    seen: inputs[0],
    second: inputs[1],
    unseen,
    layers: [blindOuter(truth.outer, WAYS), ...(truth.inner ? [blindInner(truth.inner, DOES)] : [])],
  };
};

const virtualized = (name, file, unseen) => () => {
  const read = (path) => fs.readFileSync(new URL(path, virtualizer), 'utf8');
  const { code, inputs } = JSON.parse(read(`${name}.json`));
  const original = vm.runInThisContext(`(${code})`);
  return {
    script: (args) => `${read(file)}\nf(${args.map((arg) => JSON.stringify(arg)).join(', ')})`,
    answer: (args) => original(...structuredClone(args)),
    seen: inputs[0],
    second: inputs[1],
    unseen: [...inputs.slice(2), ...unseen],
    layers: [virtualizerLayer(read(`${name}.js`))],
  };
};

// The V8 test program has no Buffer, no atob and no clock. A browser decodes base64 outside of the page's code, so the
// script gets the decoded bytes and no decoder.
const BASE64 = /"([A-Za-z0-9+/]{4,}={0,2})"/g;
function platformFor(code) {
  const texts = new Set([...code.matchAll(BASE64)].map(([, text]) => text).filter((text) => text.length % 4 === 0));
  const lists = [...texts].map((text) => `"${text}": [${[...Buffer.from(text, 'base64')]}]`);
  return `var decoded = { ${lists.join(', ')} };
var Buffer = { from: function (text) { return decoded[text]; } };
var atob = function (text) {
  for (var out = '', i = 0; i < decoded[text].length; i++) out += String.fromCharCode(decoded[text][i]);
  return out;
};
var performance = { now: function () { return 0; } }, Date = performance;
globalThis.window = globalThis;\n`;
}

const byTool = (tool, name, strength) => () => {
  const folder = new URL(`../others/${tool}/`, import.meta.url);
  const read = (kind) => fs.readFileSync(new URL(`${name}.${strength}.${kind}`, folder), 'utf8');
  const about = JSON.parse(read('json'));
  const code = read('js');
  const original = vm.runInThisContext(`(() => { ${about.code}\nreturn f; })()`);
  const start = platformFor(code);
  // globalThis, because the known answers run in a function.
  const script = (args) => `${start}globalThis.INPUT = ${JSON.stringify(args)};\n${code}\nOUTPUT`;
  return {
    script,
    answer: (args) => original(...structuredClone(args)),
    // The program takes its arguments from a global name and leaves the result in another. Some go through `window`,
    // which platformFor() made for the recording.
    world: (args) => ({ window: globalThis, INPUT: args, OUTPUT: undefined }),
    outcome: () => globalThis.OUTPUT,
    seen: about.inputs[0],
    second: about.inputs[1],
    unseen: about.inputs.slice(2),
    layers: [watchedLayer(tool, about, script)],
  };
};

const hardened = (seed) => () => {
  const made = hard(seed);
  const seen = { name: 'chrome', list: [5, 9, 1000] };
  return {
    script: ([input]) => made.source(input),
    answer: ([input]) => made.expected(input),
    // The script gives its input a function, which JSON cannot hold.
    given: ([input]) => [{ ...input, tag: () => `t${input.name.length}` }],
    world: ([host]) => ({ host }),
    seen: [seen],
    second: [{ name: 'fox', list: [77, 0] }],
    unseen: [[{ name: 'x', list: [] }], [{ name: 'a longer name, with é', list: [-1, 2 ** 31, 7, 0] }]],
    layers: [hardLayer(made)],
  };
};

const withFunctions = (name) => () => {
  const { source, expected, seen, unseen } = functionVms[name];
  return {
    script: source,
    answer: expected,
    seen,
    second: unseen[1],
    unseen: [unseen[0], ...unseen.slice(2)],
    layers: [],
  };
};

const picking = (scriptOf, name) => () => ({
  script: ([input]) => scriptOf(name, input),
  answer: ([input]) => formAnswer(input),
  seen: ['hello world, this is a text'],
  second: ['another'],
  unseen: [['z'], ['a longer text than the one that was recorded'], ['é and ü']],
  layers: [],
});

// `isList`: the program sees the list of all arguments, and not each one that a step before took out of it.
const chosen = (script, [seen, second, ...unseen], { isList = false } = {}) => {
  const given = (args) => (isList ? [args] : args);
  const answer = (args) => vm.runInThisContext(script(args));
  return () => ({ script, answer, given, seen, second, unseen, layers: [] });
};
// What is read is always the same place: the recording does not hold what stands in the others.
const PLACES = [[1, 2, 9], [3, 2, 120], [2, 2, 9], [0, 2, 5], [2, 2, 7]]; // prettier-ignore
const CONSTANTS = [[6], [9], [0], [-4]]; // prettier-ignore

const madeAtRandom = (seed, choices) => () => {
  const { code, seen } = randomProgram(seed, choices);
  const made = compile(code, { seed, merged: seed % 2 === 1, junk: seed % 4 > 1 });
  const [second, ...unseen] = inputsLike(seen, 3, seed + 500);
  return { script: made.source, answer: made.expected, seen, second, unseen, layers: compiledLayers(made) };
};

const all = (part, level, about, entries) => entries.map(([name, load]) => ({ name, part, level, about, load }));
const own = (kind, names, options) => names.map((name) => [`${kind}/${name}`, compiled(name, options)]);

const NAMES = ['gcd', 'fnv', 'weigh'];
const others = (level, tool, version, short, strength, names = NAMES) =>
  all(
    'others',
    level,
    `${tool} ${version}, settings ${strength}`,
    names.map((name) => [`${short}-${strength}/${name}`, byTool(tool, name, strength)]),
  );

// A second blind VM, of another kind than the first. Its source is not in the repository until the first one is read,
// so that whoever works on the analysis cannot suit it. Without the file its cases are left out.
const second = await import('../blind-two/index.js').catch(() => null);
const woven = (name) => () => {
  const { code, watched, inputs, unseen, truth } = second.weave(name, { seed: 1 });
  const called = (made) => (args) => `globalThis.OUTPUT = ${made}(${args.map((arg) => JSON.stringify(arg)).join()});`;
  return {
    script: called(code),
    answer: (args) => answerOf(name, args),
    seen: inputs[0],
    second: inputs[1],
    unseen: [...inputs.slice(2), ...unseen],
    layers: [watchedLayer('threads', { instructions: truth.listing }, called(watched))],
  };
};

export const CASES = [
  ...all('own', 1, 'one opcode for each operation, shuffled', own('plain', ['fnv1a', 'sort', 'tea'], { seed: 11 })),
  ...all(
    'own',
    2,
    'merged opcodes and junk code',
    own('merged', ['fnv1a', 'sort', 'tea'], { seed: 12, merged: true, junk: true }),
  ),
  ...all(
    'own',
    3,
    'the program is a text, constants in a list, merged opcodes and junk code',
    own('text', ['murmur3', 'crc32'], { seed: 13, merged: true, junk: true, inText: true }),
  ),
  ...all('own', 4, 'the program has functions of its own', [
    ['functions/stack', withFunctions('stack')],
    ['functions/registers', withFunctions('registers')],
    ['functions/closures', withFunctions('closures')],
    ['functions/direct', withFunctions('direct')],
    ['functions/captured', withFunctions('captured')],
  ]),
  ...all('own', 4, 'the input chooses more than the recording shows: it may be right or stop, but never wrong', [
    ['chosen/places', chosen((args) => placing('0 50 1 0 51 3 1 5', args), PLACES)],
    ['chosen/constant', chosen(([x]) => calling(x), CONSTANTS)],
    ...Object.entries(CHOICES).map(([name, [program, inputs]]) => [
      `chosen/${name}`,
      chosen((args) => choosing(program, args), inputs, { isList: /^(jump|subroutine)/.test(name) }),
    ]),
  ]),
  ...all('own', 5, 'a key that rolls, functions, caught errors, opcodes with two meanings', [
    ['hard/3', hardened(3)],
    ['hard/21', hardened(21)],
  ]),
  ...all(
    'own',
    5,
    'the handler stands in a box and is taken out by a function; the loop runs 50 instructions a call',
    ['fnv1a', 'sort', 'crc32'].map((name) => [`boxed/${name}`, compiled(name, { seed: 16 }, inBoxes)]),
  ),
  ...all('own', 6, 'a VM inside a VM', own('nested', ['fnv1a', 'sort'], { seed: 14, nested: 1 })),
  ...all(
    'eval',
    5,
    'the machine is made with eval, with other empty lines each time; it makes its handlers with eval and reads its own source',
    ['fnv1a', 'sort', 'crc32'].map((name) => [`eval/${name}`, compiled(name, { seed: 15 }, behindEval)]),
  ),
  ...all(
    'forms',
    1,
    'one small program behind different ways of picking the handler',
    formNames.map((name) => [`forms/${name}`, picking(formOf, name)]),
  ),
  ...all(
    'builds',
    1,
    'the same small program in interpreters that are built in other ways than a loop over a list of numbers',
    buildNames.map((name) => [`builds/${name}`, picking(buildOf, name)]),
  ),
  ...[0, 2, 4, 8].flatMap((choices) =>
    all(
      'random',
      choices ? 3 : 2,
      `functions made at random, the input decides the way at ${choices} places`,
      [1, 2, 3].map((n) => [`random-${choices}/${n}`, madeAtRandom(choices * 10 + n, choices)]),
    ),
  ),
  ...all('others', 4, 'js-virtualizer 1.0.2', [
    ['virtualizer/fnv', virtualized('fnv', 'fnv.js', [['zz']])],
    ['virtualizer/gcd', virtualized('gcd', 'gcd.js', [[8, 0]])],
    ['virtualizer/branch', virtualized('branch', 'branch.js', [[[3, 3, 12, 0, -4]]])],
  ]),
  ...all('others', 6, 'js-virtualizer 1.0.2 behind js-confuser 2, preset low', [
    ['virtualizer+confuser/gcd', virtualized('gcd', 'gcd.obfuscated.js', [[8, 0]])],
    ['virtualizer+confuser/fnv', virtualized('fnv', 'fnv.obfuscated.js', [['zz']])],
  ]),
  ...['light', 'middle', 'strong'].flatMap((strength, n) =>
    others(5 + n, 'js-confuser-vm', '0.1.5', 'confuser-vm', strength, strength === 'strong' ? ['gcd'] : NAMES),
  ),
  ...others(3, 'js-vm-guard', '1.0.16', 'guard', 'plain'),
  ...others(4, 'js-vm-guard', '1.0.16', 'guard', 'packed'),
  ...others(5, 'krakvm', '1.0.0', 'krak', 'plain'),
  // Blind once. Its formulas were read while the lifter was changed, see docs/BENCHMARK.md.
  ...all(
    'known',
    7,
    'the first blind VM: handlers in registers that change place, a rolling key, decoded piece by piece',
    [...Object.keys(PROGRAMS).map((name) => [`blind/${name}`, blind(name, { seed: 1, nested: false })])],
  ),
  ...all('known', 8, 'the first blind VM with a second, different VM inside it', [
    ...Object.keys(PROGRAMS).map((name) => [`blind-nested/${name}`, blind(name, { seed: 1, nested: true })]),
  ]),
  ...(second
    ? all(
        'blind',
        7,
        'the second blind VM',
        Object.keys(PROGRAMS).map((name) => [`blind-two/${name}`, woven(name)]),
      )
    : []),
];

/** Quick cases that work, one of each kind. `npm run benchmark:check` runs them and those of UNSOLVED at each merge. */
export const QUICK = [
  'plain/fnv1a',
  'merged/sort',
  'text/crc32',
  'functions/stack',
  'functions/registers',
  'functions/closures',
  'functions/direct',
  'functions/captured',
  'chosen/places',
  'chosen/constant',
  'chosen/list',
  'chosen/other-list-written',
  'chosen/jump',
  'chosen/jump-each-round',
  'chosen/subroutine',
  'hard/3',
  'nested/fnv1a',
  'random-2/2',
  'random-4/2',
  'random-8/1',
  'virtualizer/gcd',
  'virtualizer/fnv',
  'virtualizer+confuser/fnv',
  'guard-plain/gcd',
  'eval/fnv1a',
  'blind/checksum',
];

/** A quick case of each kind that nothing is known about yet. What must not happen there is a wrong answer. */
export const UNSOLVED = [
  'confuser-vm-middle/gcd',
  'krak-plain/gcd',
  'boxed/fnv1a',
  'chosen/function',
  'blind-two/checksum',
];

const MORE_RECORDINGS = 3;
const FRESH = 12;

export function caseNamed(name) {
  const found = CASES.find((one) => one.name === name);
  if (!found) throw new Error(`There is no case ${name}`);
  const loaded = found.load();
  const { given = (args) => args, seen, second, unseen, layers } = loaded;
  const inputs = [seen, second, ...unseen];
  // js-virtualizer does not list its instructions. They are whatever one of the inputs reaches.
  for (const layer of layers.filter(({ note }) => note)) inputs.forEach((args) => walk(layer, given(args)));
  // `recordings` are inputs that could be recorded, the one that is comes first. `fresh` are never among them.
  const [more, others] = [inputsLike(seen, MORE_RECORDINGS, 71), inputsLike(seen, FRESH, 72)];
  return { ...found, ...loaded, given, inputs, recordings: [seen, second, ...more], fresh: [...unseen, ...others] };
}
