// What a VM in a trace does: its opcodes, its program, and how far the explanation can be trusted. Part of the harness
// in verbs.js.
import { printer } from './decompile.js';
import { isExplained } from './explain.js';
import { UNKNOWN } from './formula.js';
import { isVm } from './is-vm.js';
import { byOpcode, opcodeTable } from './operands.js';
import { purposeOf } from './purpose.js';
import { isCode, Ref } from './shadow.js';
import { fromPage } from './untrusted.js';
import { vmOpener } from './vm-recording.js';
import { ROLES } from './vm-roles.js';

const PARTS = ['summary', 'opcodes', 'listing', 'code', 'tests', 'values', 'state', 'value', 'origin', 'uses', 'sent'];
const DATA = new Set(PARTS.slice(PARTS.indexOf('values')));
const EXAMPLES = 3;
const LONG = 60;

const cut = (s) => (s.length > LONG ? `${s.slice(0, LONG)}...` : s);
function valueText(v) {
  if (v instanceof Ref) return v.what === 'text' ? cut(JSON.stringify(v.about)) : `<${`${v.what} ${v.about}`.trim()}>`;
  if (v === UNKNOWN || typeof v === 'symbol') return '?';
  return cut(typeof v === 'string' ? JSON.stringify(v) : String(v));
}
const joined = (list, by) => list.filter(Boolean).join(by);

// One way through a handler as a line: "4x when r[a] < 9: r[b] = 1; -> pc+3".
function wayText(w, { show, statement }) {
  if (!isExplained(w)) return `${w.count}x not explained`;
  const when = [...w.chosen, ...w.conditions].map(([f, answer]) => show(answer ? f : ['!', f])).join(' && ');
  const called = new Set();
  const inline = (f) => {
    if (!Array.isArray(f)) return f;
    if (f[0] === 'result' && w.calls[f[1]]) {
      called.add(f[1]);
      return inline(w.calls[f[1]].f);
    }
    return f.map(inline);
  };
  const does = w.effects.map((e) => statement({ to: e.target ? ['cell', ...e.target.map(inline)] : ['var', e.place], f: inline(e.f) })); // prettier-ignore
  const go = w.ends?.returns ? `return ${show(inline(w.ends.returns))}` : w.next ? `-> ${show(inline(w.next))}` : '';
  const loop = typeof w.ends === 'string' ? 'goes on in a loop of the handler' : '';
  const calls = w.calls.filter((_, n) => !called.has(n)).map((c) => `${show(c.f)};`);
  const only = w.assumes.map(([f, answer]) => show(answer ? f : ['!', f])).join(' && ');
  const at = w.at === 'start' ? '' : 'in a loop, ';
  return joined(
    [
      `${w.count}x ${at}${when && `when ${when}: `}`.trim(),
      ...calls,
      ...does,
      go,
      loop,
      only && `(only seen with ${only})`,
      w.open && `(${w.open} steps could not be checked)`,
    ],
    ' ',
  );
}

// What a place in memory is called: "r[3]" for the cell of a list that has a name.
function placeNames({ names, initial }, program) {
  const holders = new Map();
  for (const { name, f } of names.values()) {
    const v = f[0] === 'object' ? initial.things.get(f[1]) : initial.variables.get(f[1]);
    if (v instanceof Ref) holders.set(String(v.id), name);
  }
  if (program instanceof Ref) holders.set(String(program.id), 'program');
  return (place) => {
    const [, id, key] = /^(\d+)\.(.*)$/s.exec(place) ?? [];
    if (id !== undefined) return `${holders.get(id) ?? `#${id}`}[${key}]`;
    return names.get(JSON.stringify(['var', place]))?.name ?? place;
  };
}
// What steps of an opcode without a formula read and wrote, as it was.
function examplesOf(vm, opcode, nameOf) {
  const steps = vm.lifted.steps.filter((s) => s.kind === opcode).slice(0, EXAMPLES);
  // Not what belongs to every step: the handler that was picked, lists by themselves, scratch paper of the interpreter.
  const matters = ([place, v]) => {
    if (!place || isCode(v)) return false;
    return /^\d+\./.test(place) || (vm.explained.state.has(place) && !(v instanceof Ref));
  };
  const pairs = (list) =>
    list
      .filter(matters)
      .map(([place, v]) => `${nameOf(place)} = ${valueText(v)}`)
      .join(', ');
  return steps.map((s) => {
    const read = pairs(s.stretches.flatMap((x) => [...x.reads]));
    const wrote = pairs(s.stretches.flatMap((x) => x.effects.map((e) => [e.place, e.v])));
    return `at ${s.pc}: read ${read || 'nothing'}; wrote ${wrote || 'nothing'}; -> ${s.next ?? 'the end'}`;
  });
}

// When and by what a handler was made while the VM ran: Map opcode -> the makings of that version of it.
function makingsOf({ lifted }) {
  const out = new Map();
  for (const m of lifted.made) {
    const next = lifted.steps.find((s) => s.opcode === m.opcode && s.at >= m.at);
    if (!next) continue;
    if (!out.has(next.kind)) out.set(next.kind, []);
    out.get(next.kind).push(m);
  }
  return out;
}
const makingText = ({ at, by, during, text }) =>
  `at V8 step ${at}, during opcode ${during.opcode} at ${during.pc}, by ${by.name || 'a function'} in script ${by.script}${text ? `: ${text.slice(0, 500)}` : ''}`; // prettier-ignore

// `91.14`: the bytecode at offset 14 of the function that begins at 91.
function tagOf(text) {
  if (text === undefined) return undefined;
  const [, start, offset] = /^(\d+)\.(\d+)$/.exec(text) ?? [];
  if (start === undefined) throw new Error('fetch is START.OFFSET, for example 91.14');
  return { start: Number(start), offset: Number(offset) };
}

function pageOf(lines, { after = 0, limit = 200 }) {
  const end = after + limit;
  return { shown: lines.slice(after, end), ...(lines.length > end && { more: `after: ${end}` }) };
}

// The program of one run: [{ id, line }], a line being address, opcode, operands, what it does and how often it ran.
export function listingOf(vm, run, other) {
  const { listing } = vm.code(run, other);
  const letters = new Map(opcodeTable(vm.explained).map((o) => [o.opcode, o.letters]));
  return listing.map((r) => {
    const operands = [...r.operands]
      .filter(([key]) => letters.get(r.opcode).has(key))
      .map(([key, v]) => `${letters.get(r.opcode).get(key)}=${valueText(v)}`);
    const ways = r.ways.map((w) =>
      joined([w.when && `when ${w.when}:`, ...w.calls.map((c) => `${c};`), w.does, w.go, !w.ran && '(never ran)'], ' '),
    );
    const does = r.explained ? ways.join(' | ') : `not explained -> ${r.goes.join(' or ') || 'the end'}`;
    const line = `${r.id.padStart(6)}  ${String(r.opcode).padStart(5)}  ${operands.join(' ').padEnd(16)}  ${does}  ${r.count}x`;
    return { id: r.id, pc: r.pc, line };
  });
}

const testedRow = ({ opcode, verdict, cases, repeated, examples }) => ({
  opcode,
  verdict,
  cases,
  repeated,
  ...(examples.length && { examples: examples.map((e) => ({ address: e.pc, verdict: e.verdict, why: e.why })) }),
});

const algorithmRow = (a) => ({
  algorithm: a.name,
  confidence: a.sure,
  address: a.pc,
  signs: a.found,
  missing: a.missing,
  ...(a.changed.length && { changed: a.changed }),
});

// `#17=stack,s0.4=position`: what a person says a value is.
function choicesOf(text) {
  const pairs = (text ?? '').split(',').filter(Boolean).map((p) => p.trim().split('=')); // prettier-ignore
  for (const [slot, role] of pairs)
    if (!slot || !ROLES.includes(role)) throw new Error(`as is SLOT=ROLE, and a role is one of ${ROLES.join(', ')}`);
  return new Map(pairs);
}
const heldText = ({ key, value, step, outside }) =>
  `[${key}] = ${value}${step === undefined ? '' : `  @${step}${outside ? ' from outside' : ''}`}`;
const listText = (x) => (x.cells ? x.cells.map(heldText) : [x.text]);

// How sure the choice of the dispatcher is, see src/candidates.js.
const readingRow = ({ state, why, detail, candidates }) => ({
  state,
  why: why.join('; '),
  ...(detail && { data: fromPage('script', { detail }) }),
  left_out: candidates
    .filter((c) => c.dropped)
    .map((c) => ({ dispatcher: c.number, times: c.times, opcodes: c.opcodes, why: c.dropped })),
});

const verbs = {
  values(vm) {
    const { steps, with_formulas, runs, changes, roles } = vm.view.meta;
    const rows = roles.map(({ role, name, slot, sure, why, uses }) => ({ role, confidence: sure, uses, why, data: fromPage('script', { name, slot }) })); // prettier-ignore
    return { steps, with_formulas, runs, changes, values: rows };
  },
  state(vm, { step = 0, against = 'last', slot, after = 0, limit = 40 }) {
    const { view } = vm;
    const to = /^\d+$/.test(against) ? Number(against) : against;
    if (typeof to === 'string' && !['last', 'here'].includes(to)) throw new Error('against is last, here or the number of a step'); // prettier-ignore
    const open = (slot ?? '').split(',').filter(Boolean).map((s) => Number(/^#(\d+)$/.exec(s)?.[1])); // prettier-ignore
    if (open.some(Number.isNaN)) throw new Error('slot is the number of an object here, such as #17');
    const now = view.step(step, { open, after, cells: limit });
    const { from, changes } = view.changes(step, to);
    const { shown, more } = pageOf(changes, { limit });
    const opened = now.opened.map((v) => ({ slot: v.slot, size: v.length, cells: listText(v) }));
    const longest = Math.max(0, ...[...now.values, ...now.opened].map((v) => v.known ?? 0));
    return {
      step,
      address: now.address,
      run: now.run,
      v8_step: now.v8_step,
      data: fromPage('script', {
        opcode: now.opcode,
        does: now.does,
        wrote: now.wrote.map((w) => `${w.name} = ${w.value}`),
        values: now.values.map((v) => ({
          name: v.name,
          slot: v.slot,
          ...(v.cells || v.text ? { size: v.length ?? v.size, cells: listText(v) } : { value: v.value, since: v.step }),
        })),
        ...(opened.length && { opened }),
      }),
      against: from ? { step: from.n, address: from.address } : null,
      changes: fromPage('script', { lines: shown.map((c) => `${c.name}: ${c.before} -> ${c.after}${c.step === undefined ? '' : `  @${c.step}`}`) }), // prettier-ignore
      ...(more && { note: `${changes.length - limit} more changes, raise limit` }),
      more: longest > after + limit ? `after: ${after + limit}` : undefined,
    };
  },
  value(vm, { step = 0, slot, after = 0, limit = 40 }) {
    if (!slot) throw new Error('Give slot: a name from values, such as registers[3], or #17.3');
    const v = vm.view.value(slot, step, { after, limit });
    return {
      step,
      address: v.step.address,
      written_by: v.written_by,
      next_change: v.next_change,
      total: v.times,
      role: v.role,
      data: fromPage('script', {
        name: v.name,
        slot: v.slot,
        value: v.value,
        history: v.history.map((h) => `@${h.step} ${h.value}${h.outside ? ' from outside' : ''}`),
      }),
      more: v.times > after + limit ? `after: ${after + limit}` : undefined,
    };
  },
  origin(vm, { step = 0, slot, after = 0, limit = 40 }) {
    if (!slot)
      throw new Error('Give slot: a name from values, such as registers[3], or argument2 for what a call was given');
    const { ends, made, isCut } = vm.view.origin(slot, step);
    const texts = (kind) => {
      // The name of a field or a function is no part of what was read there.
      const those = ends.filter((e) => e.kind === kind && !(kind === 'constant' && e.how === 'choice'));
      const at = new Map(); // Text -> steps
      for (const e of those) {
        const text = `${e.name ? `${e.name} = ` : ''}${e.value}${e.how === 'choice' ? '  only picked something' : ''}`;
        at.set(text, [...(at.get(text) ?? []), e.step]);
      }
      return [...at].map(([text, steps]) => `${text}  @${Math.min(...steps)}${steps.length > 1 ? ` and ${steps.length - 1} more` : ''}`); // prettier-ignore
    };
    const lines = made.map((m) => `@${m.step} ${m.address}  ${m.name || 'it'} = ${m.formula}  (${m.value})${m.from.length ? `  from ${m.from.map((n) => `@${made[n].step}`).join(', ')}` : ''}`); // prettier-ignore
    const { shown, more } = pageOf(lines, { after, limit });
    return {
      step,
      total: made.length,
      ...(isCut && { cut: 'too long to follow to the end; the readings are at least these' }),
      made_of: fromPage('script', {
        readings: texts('reading'),
        inputs: texts('input'),
        constants: texts('constant').slice(0, limit),
        changed_outside: texts('outside'),
        unknown: texts('unknown'),
      }),
      data: fromPage('script', { lines: shown }),
      more,
    };
  },
  uses(vm, { step = 0, slot, after = 0, limit = 40 }) {
    if (!slot) throw new Error('Give slot: a name from values, such as registers[3]');
    const { uses, isCut } = vm.view.uses(slot, step);
    const lineOf = (u) => {
      const what = { made: `${u.name} = ${u.formula}`, branch: `branch on ${u.formula}`, call: `${u.name} = ${u.formula}`, returned: `return ${u.formula}` }[u.kind]; // prettier-ignore
      return `@${u.step} ${u.address}  ${what}  (${u.value})${u.how === 'choice' ? '  only picked it' : ''}`;
    };
    const { shown, more } = pageOf(uses, { after, limit });
    const count = (kind) => uses.filter((u) => u.kind === kind).length;
    return {
      step,
      total: uses.length,
      ...(isCut && { cut: 'too long to follow to the end; there are at least these' }),
      branches: count('branch'),
      returned: count('returned'),
      left_the_vm: fromPage('script', {
        lines: uses
          .filter((u) => u.isOutside)
          .slice(0, limit)
          .map(lineOf),
      }),
      data: fromPage('script', { lines: shown.map(lineOf) }),
      more,
    };
  },
  sent(vm, { after = 0, limit = 40 }) {
    const { sent, view } = vm;
    const { shown, more } = pageOf(sent, { after, limit });
    return {
      total: sent.length,
      sent: shown.map((h) => ({
        went_to: h.to,
        argument: h.argument + 1,
        ...(h.path.length && { field: h.path.join('.') }),
        step: h.step,
        address: h.step === null ? null : view.states.step(h.step).pc,
        parts: h.pieces.map(({ text, from }) => ({
          data: fromPage('value', { data: text }),
          made_of: from.filter((f) => f.how === 'value').map((f) => f.name),
          chosen_by: from.filter((f) => f.how === 'choice').map((f) => f.name),
          read_at: [...new Set(from.flatMap((f) => f.steps))].sort((a, b) => a - b).slice(0, limit),
        })),
      })),
      more,
    };
  },
  summary(vm, { run, other }) {
    const { dispatch, runs, steps, codes } = vm.lifted;
    const { score } = vm.explained;
    const place = (d) => {
      const code = [...codes.values()].find((c) => c.number === d.code);
      return {
        kind: d.kind,
        times: d.count,
        opcodes: d.opcodes.size,
        script: code?.script,
        fetch: d.fetch && `${d.fetch.start}.${d.fetch.offset}`,
        function: code && fromPage('script', { name: code.name || '(no name)', from: code.start, to: code.end }),
      };
    };
    const { code, functions, missing, assumed, params, listing, isInterpreter, algorithms } = vm.code(run, other);
    const { purpose, reasons, uses } = purposeOf(vm.lifted, algorithms);
    const { verdict, why } = isVm(vm.lifted, other && vm.like(other));
    return {
      is_it_a_vm: verdict,
      reasons: why,
      reading: readingRow(vm.reading),
      looks_like: purpose,
      because: reasons,
      browser_uses: fromPage('script', {
        values: uses.map((u) => `${u.api} ${u.calls ? `called ${u.calls}x` : `read ${u.reads}x`}`),
      }),
      dispatcher: place(dispatch),
      other_dispatchers: dispatch.others.slice(0, 5).map(place),
      threads: vm.threads,
      runs: runs.length,
      steps: steps.length,
      opcodes: score.opcodes,
      opcodes_explained: score.explained,
      steps_explained: score.stepsExplained,
      run: {
        number: run,
        steps: steps.filter((s) => s.run === run - 1).length,
        instructions: listing.length,
        not_explained: listing.filter((r) => !r.explained).length,
        functions,
        lines: code.split('\n').length,
        never_ran: missing.length,
        is_a_vm_itself: isInterpreter,
        algorithms: algorithms.map(algorithmRow),
        takes: fromPage('script', { values: params.map((p) => `${p.name} = ${valueText(p.value)}`) }),
        assumed: fromPage('script', { values: assumed }),
      },
    };
  },
  opcodes(vm, { run, other, opcode, tested, after, limit = 100 }) {
    const made = vm.code(run, other);
    const text = printer(made.names);
    const makings = makingsOf(vm);
    const nameOf = placeNames(made, vm.lifted.runs[run - 1].memory);
    const all = opcodeTable(vm.explained).filter((o) => opcode === undefined || Number.parseFloat(o.opcode) === opcode);
    if (!all.length) throw new Error('No such opcode ran');
    const { shown, more } = pageOf(all, { after, limit });
    return {
      total: all.length,
      opcodes: shown.map((o) => ({
        opcode: o.opcode,
        ran: o.count,
        explained: o.explained,
        verdict: tested?.get(o.opcode)?.verdict,
        operands: o.letters.size,
        data: fromPage('script', {
          ways: o.ways.map((w) => wayText(w, text)),
          ...(!o.explained && { seen: examplesOf(vm, o.opcode, nameOf) }),
          ...(makings.has(o.opcode) && { handler_made: makings.get(o.opcode).map(makingText) }),
        }),
      })),
      more,
    };
  },
  listing(vm, { run, other, after, limit }) {
    const lines = listingOf(vm, run, other).map((r) => r.line);
    const { shown, more } = pageOf(lines, { after, limit });
    return { total: lines.length, columns: 'address opcode operands effect times', data: fromPage('script', { lines: shown }), more }; // prettier-ignore
  },
  code(vm, { run, other, after, limit = 400 }) {
    const { code } = vm.code(run, other);
    const lines = code.split('\n');
    const { shown, more } = pageOf(lines, { after, limit });
    return { total: lines.length, code: fromPage('script', { text: shown.join('\n') }), more };
  },
  tests(vm, { tested }) {
    if (!tested) throw new Error('Give against: a trace of the same VM with other input, or a script that makes one');
    const rows = [...tested.values()].sort(byOpcode);
    const count = (of) => rows.filter((r) => r.verdict.startsWith(of)).length;
    return {
      passed: count('passed'),
      refuted: count('refuted'),
      untested: count('untested'),
      not_explained: count('not explained'),
      opcodes: rows.map(testedRow),
    };
  },
};

// `traces` opens them (src/vm-recording.js); src/payload-verbs.js uses the same, so a trace is not made twice.
export function vmVerbs(store, { str, int, hidden, alone, traces: open = vmOpener(store, hidden, alone) }) {
  return {
    vm: {
      about:
        "The VM in a trace, a recording that holds every step of V8. summary: its dispatcher, runs and how much is explained. opcodes: what each one does, as formulas that predict every recorded step. listing: its program, instruction by instruction. code: the program as JavaScript; unexplained(opcode, address) stands for what has no formula. 9'1 is opcode 9 after its handler was replaced. tests: the formulas tried on a second trace with other input (against). untested means that no step had new values. values: what each value the VM keeps is, and why. state: what the VM held when a step began (step), what that step did, and what changed against last, here or another step; @5 is the step that wrote it. value: one value (slot) at a step and all it was. origin: back over the instructions that made it, to browser readings, inputs and constants. uses: forward to what it went into. sent: what reached the browser, with the step that sent it (step) and the steps that made the readings in it (read_at).",
      args: ['recording', 'show'],
      need: ['recording'],
      props: {
        recording: str(
          'live, the number of a saved session, or the name or path of a recording, with script. Or the path of a trace that holds every step already',
        ),
        script: int(
          'A script of the recording, by its number. It runs again offline with every step of V8 written down, which takes a while the first time',
        ),
        show: { type: 'string', enum: PARTS, description: 'Default summary' },
        against: str(
          'For state: last (the step before, the default), here (the last time this run was at the same address) or the number of a step. Otherwise a second trace or script of the same VM with other input: tests and the verdicts in opcodes need it, summary can then say whether it is a VM, and code tells constants from inputs',
        ),
        step: int('For state, value, origin and uses: which step of the VM, from 0. Default 0', 0),
        slot: str(
          'For value: a value as values names it, such as registers[3] or variable2, or #17.3 for a cell of object 17. For origin and uses the same; argument2 is what the call of that step was given. For state: objects to open as well, such as #17,#20',
        ),
        as: str(
          'What you say a value is, if values is wrong: SLOT=ROLE, several with commas, such as #17=stack,s0.4=position. The rest is worked out again around it',
        ),
        run: int('Which run of the VM, from 1. Default 1'),
        opcode: int('Only this opcode', 0),
        dispatcher: int('Which dispatcher when there are several, from 1, the most used first. Default 1', 1, 100),
        fetch: str(
          'Where the VM reads its program, if the finder is wrong: START.OFFSET, the place in the script where the function begins and the offset of the bytecode in it. summary shows the one that is used',
        ),
        layer: int(
          '2 for the VM inside the VM, when is_a_vm_itself is true: its code is run and recorded in the V8 test program. Default 1',
          1,
          10,
        ),
        thread: int('Which thread, the one with the most steps first. Default 1', 1, 1000),
        after: int('Leave out this many rows, to read on', 0),
        limit: int('Maximum rows', 1, 5000),
      },
      async run({
        recording,
        script,
        show = 'summary',
        against,
        run = 1,
        dispatcher,
        fetch,
        thread,
        layer = 1,
        as,
        ...o
      }) {
        const vm = await open(script === undefined ? recording : `${recording}:${script}`, {
          dispatcher,
          thread,
          layer,
          run,
          fetch: tagOf(fetch),
          choices: choicesOf(as),
        });
        const said = (answer, notes) => {
          const all = [...notes, answer.note].filter(Boolean);
          return all.length ? { ...answer, note: all.join('; ') } : answer;
        };
        if (DATA.has(show)) return said(verbs[show](vm, { against, ...o }), vm.notes);
        // Of the second recording only the steps are needed, unless they are those of a VM inside.
        const opened = layer > 1 ? open : open.records;
        const second = against === undefined ? null : await opened(against, { layer });
        const notes = [...vm.notes, ...(second?.notes ?? []).map((note) => `the second one: ${note}`)];
        const other = second && second.records;
        const tested = other && ['tests', 'opcodes'].includes(show) ? vm.testOn(other) : null;
        // Inside, the code of one run was run once.
        return said(verbs[show](vm, { run: layer > 1 ? 1 : run, other, tested, ...o }), notes);
      },
    },
  };
}
