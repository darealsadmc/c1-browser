// Is this place where numbers pick code the dispatcher of a VM? Judged by what the lifted steps did, with the rules of
// src/detect.js, which needs a simpler recording but cannot follow a program that is kept in a text.
//
//   vm         a list that stays the same with other input, whose instructions go different ways and pass values on
//   possible   some of that was seen but not enough. One recording alone never gives more than this
//   list       a fixed list whose pieces each stand at one place and always lead to the same next one, such as
//              flattened code
//   apart      each number picks something that has nothing to do with the others, such as a template for each row
//   parser     the numbers are input that is being read, not a program
import { sameProgram, signs } from './detect.js';
import { text } from './formula.js';
import { tieOf } from './ordinary-picks.js';
import { Ref } from './shadow.js';

/** Why even a program that gives the right result may be none of a VM. */
export const LOOSE =
  'only a value that is handed on ties its instructions together, without operands and jumps, as in a reducer';
const ONE_BY_ONE = 0.9; // Of the steps, for a list that is read piece by piece. An operand would be stepped over
const percent = (x) => `${Math.round(x * 100)}%`;

// Lifted steps in the form that signs() takes. What code an opcode has of its own is told by its formulas.
function stepsOf(lifted) {
  return lifted.steps.map((s) => {
    const { program } = lifted.runs[s.run];
    const effects = [];
    const operands = new Set();
    for (const x of s.stretches) {
      for (const [place] of x.reads) {
        const [, obj, key] = /^([^.]*)\.(.*)$/s.exec(place ?? '') ?? [];
        if (obj === undefined) continue;
        if (obj === String(program)) {
          const at = Number(key);
          if (at > s.pc && at < s.pc + 16) operands.add(at);
        } else effects.push({ t: 'load', obj, key, site: `read ${place}` });
      }
      for (const e of x.effects) {
        const [, obj, key] = /^([^.]*)\.(.*)$/s.exec(e.place) ?? [];
        const site = e.target ? text(['=', ['cell', ...e.target], e.f]) : text(['=', ['var', e.place], e.f]);
        effects.push({ t: 'store', obj, key, site });
      }
      for (const c of x.calls) effects.push({ t: 'call', site: text(c.f) });
      if (x.next) effects.push({ t: 'jump', site: `to ${text(x.next)}` });
    }
    return {
      op: s.kind,
      pc: s.pc,
      code: program instanceof Ref ? program.id : program,
      operands: [...operands],
      effects,
    };
  });
}

// How the lists are read. `isOneByOne`: from each piece on to the one beside it, as text is read by its characters.
// `isBackwards`: from the end to the beginning, always one piece at a time. No VM was seen that runs like that.
// `programs`: how many different lists there are.
function reading({ steps, runs }) {
  let went = 0;
  let toNext = 0;
  let toLast = 0;
  for (const [n, s] of steps.entries()) {
    const next = steps[n + 1];
    if (next?.run !== s.run) continue;
    went++;
    if (next.pc === s.pc + 1) toNext++;
    if (next.pc === s.pc - 1) toLast++;
  }
  const programs = new Set(runs.map(({ program }) => (program instanceof Ref ? program.id : program))).size;
  const isBackwards = went > 0 && toLast === went;
  return { isOneByOne: isBackwards || (went > 0 && toNext >= went * ONE_BY_ONE), isBackwards, programs };
}

// { verdict, why, same, back, hasOperands, isText, isLoose, isOneByOne, programs }. `back`: how often it went back in
// its list, which is never for one that is read from its end.
// `isText`: it only looks at each piece of a list, and most of them are treated alike, as the characters of a text are.
// `isLoose`: it may be a reducer as well, `state = H[actions[i]](state)`, so it stays `possible`.
// `other`: a recording with other input, lifted with `like: lifted`.
export function isVm(lifted, other = null) {
  const steps = stepsOf(lifted);
  const s = signs(steps);
  const again = other?.steps.length ? stepsOf(other) : null;
  const same = again ? sameProgram(steps, again) : null;
  const why = [
    same !== null
      ? `with another input, ${percent(same)} of the list stayed the same`
      : other
        ? 'with another input it never got here'
        : 'not yet checked with another input',
    s.branches ? `${s.branches} positions led to different places at different times` : 'every position always led to the same next one', // prettier-ignore
    ...(s.path === null ? [] : [`${percent(s.path)} of the time it went the usual way from there`]),
    s.shared ? `${s.shared} of ${s.steps} steps used a value another opcode had stored` : 'no step used a value stored by another', // prettier-ignore
    `${s.own} of ${s.opcodes} opcodes do something that no other does`,
    `${s.reused} appear in more than one position`,
  ];
  const tie = tieOf(lifted);
  const isLoose = tie === 'one value';
  if (isLoose) why.push(LOOSE);
  const { isOneByOne, isBackwards, programs } = reading(lifted);
  const back = isBackwards ? 0 : s.back;
  const hasOperands = steps.some((x) => x.operands.length > 0);
  let verdict = 'possible';
  if (same !== null && same < 0.9) verdict = 'parser';
  else if (s.own < 2) verdict = 'parser';
  // One loop looks the same, but it goes back in its list, and its instructions take something out of it.
  else if (!s.reused && !s.branches && !(back && hasOperands)) verdict = 'list';
  // Nothing ran twice, not even in another list, such as modules that load one another.
  else if (s.steps === s.opcodes) verdict = 'list';
  else if (tie === 'nothing') verdict = 'apart';
  else if (!isLoose && same !== null && s.branches && s.shared && s.own >= s.opcodes / 2 && s.path >= 0.75)
    verdict = 'vm';
  // A VM can have several numbers for one instruction, but its programs then jump or have operands.
  const isText = isOneByOne && !back && s.own < s.opcodes / 2;
  return { verdict, why, same, back, hasOperands, isText, isLoose, isOneByOne, programs };
}
