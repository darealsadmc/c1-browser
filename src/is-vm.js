// Is this place where numbers pick code the dispatcher of a VM? Judged by what the lifted steps did, with the rules of
// src/detect.js, which needs a simpler recording but cannot follow a program that is kept in a text.
//
//   vm         a list that stays the same with other input, whose instructions go different ways and pass values on
//   possible   some of that was seen but not enough. One recording alone never gives more than this
//   list       a fixed list that is run straight through, such as flattened code
//   parser     the numbers are input that is being read, not a program
import { sameProgram, signs } from './detect.js';
import { text } from './formula.js';
import { Ref } from './shadow.js';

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

// { verdict, why, same, back, hasOperands }. `back`: how often it went back in its list. `other`: a recording with
// other input, lifted with `like: lifted`.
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
  let verdict = 'possible';
  if (same !== null && same < 0.9) verdict = 'parser';
  else if (s.own < 2) verdict = 'parser';
  else if (!s.reused && !s.branches) verdict = 'list';
  else if (same !== null && s.branches && s.shared && s.own >= s.opcodes / 2 && s.path >= 0.75) verdict = 'vm';
  const { back } = s;
  return { verdict, why, same, back, hasOperands: steps.some((x) => x.operands.length > 0) };
}
