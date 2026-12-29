// Reads the command line: either what to do, or what to print instead of doing it.
import { parseArgs } from 'node:util';
import { HELP, helpOf } from './cli-help.js';
import { OPTIONS, VERBS } from './cli-options.js';

/** How many letters have to be put in, taken out or replaced to get from `a` to `b`. */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The known name that looks most like `word`, or undefined when none does. */
export function nearest(word, names) {
  const near = names.map((name) => [name.startsWith(word) ? 1 : distance(word, name), name]);
  const [far, name] = near.toSorted(([a], [b]) => a - b)[0];
  return far <= Math.max(1, Math.floor(word.length / 2)) && far < name.length ? name : undefined;
}

const orNearest = (sentence, near) => `error: ${sentence}${near ? `, did you mean ${near}?` : ', see c1 --help'}`;

// What parseArgs says needs several lines and speaks of its own rules.
function wrongOption(e) {
  const option = /'(?:-\w, )?(--?[^' ]*)/.exec(e.message)?.[1] ?? '';
  if (e.code !== 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    const isSwitch = OPTIONS[option.slice(2)]?.type === 'boolean';
    return `error: ${option} ${isSwitch ? 'takes no value' : 'needs a value, such as '}${isSwitch ? '' : `${option}=…`}`;
  }
  const near = nearest(option.replace(/^-+/, ''), Object.keys(OPTIONS));
  return orNearest(`there is no option ${option}`, near && `--${near}`);
}

/**
 * { command, rest, options } for something to do. Otherwise { print } when help was asked for, or { error } when a word
 * is wrong or missing.
 */
export function wordsOf(argv) {
  let words;
  try {
    words = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
  } catch (e) {
    if (!e.code?.startsWith('ERR_PARSE_ARGS')) throw e;
    return { error: wrongOption(e) };
  }
  const { values: options, positionals } = words;
  const [command, ...rest] = positionals;
  if (command === undefined) return { print: HELP };
  if (!Object.hasOwn(VERBS, command))
    return { error: orNearest(`there is no command ${command}`, nearest(command, Object.keys(VERBS))) };
  if (options.help) return { print: helpOf(command) };
  if (rest.length < VERBS[command]) return { error: `error: ${command} needs more words\n${helpOf(command)}` };
  return { command, rest, options };
}
