// What a VM in a trace does: its opcodes, its program, and how far the explanation can be trusted. Part of the harness
// in verbs.js.
import { doingLikeOne } from './call-sites.js';
import { MOST_NAMED, RESTS } from './candidates.js';
import { pickerFoundBy, searchedBy } from './core.js';
import { isVm } from './is-vm.js';
import { marked } from './known-names.js';
import { byOpcode } from './operands.js';
import { purposeOf } from './purpose.js';
import { fromPage } from './untrusted.js';
import { listingRows, opcodeRows, valueText } from './vm-listing.js';
import { vmOpener } from './vm-recording.js';
import { ROLES } from './vm-roles.js';

const PARTS = ['summary', 'opcodes', 'listing', 'code', 'tests', 'values', 'state', 'value', 'origin', 'uses', 'sent'];
const DATA = new Set(PARTS.slice(PARTS.indexOf('values')));
// `91.14`: the bytecode at offset 14 of the function that begins at 91.
function tagOf(text) {
  if (text === undefined) return undefined;
  const [, start, offset] = /^(\d+)\.(\d+)$/.exec(text) ?? [];
  if (start === undefined) throw new Error('fetch is START.OFFSET, for example 91.14');
  return { start: Number(start), offset: Number(offset) };
}

// Which function gave a cell its value when no instruction did, see src/who-put.js.
function putText({ code, isCertain, why }) {
  if (code === undefined) return { certain: false, note: 'not known: no read of it was found in that step' };
  const place = code && { name: code.name || '(no name)', script: code.script, from: code.start, to: code.end };
  return {
    certain: isCertain,
    ...((place || why) && { function: fromPage('script', { ...place, ...(why && { through: why }) }) }),
    ...(!place && { note: 'no function was seen that wrote it: a literal or a built-in function made it' }),
  };
}

const called = (names, opcode) => {
  const entry = names.get(String(opcode));
  return entry ? `  // ${marked(entry)}` : '';
};

function pageOf(lines, { after = 0, limit = 200 }) {
  const end = after + limit;
  return { shown: lines.slice(after, end), ...(lines.length > end && { more: `after: ${end}` }) };
}

// The program of one run: [{ id, line }], a line being address, opcode, operands, what it does, how often it ran and
// what somebody called the handler. `names` is from src/name-book.js.
export function listingOf(vm, run, other, names = new Map()) {
  return listingRows(vm, run, other).map(({ id, pc, opcode, operands, does, count }) => {
    const row = `${id.padStart(6)}  ${opcode.padStart(5)}  ${operands.padEnd(16)}  ${does}  ${count}x`;
    return { id, pc, line: `${row}${called(names, opcode)}` };
  });
}

// What a handler is called, and who says so.
const toldName = (n) => ({
  id: n.number,
  state: n.state,
  ...(n.carried && { carried: true }),
  data: fromPage('note', { name: n.name, does: n.note ?? undefined, by: n.by }),
});
const NAMELESS = { names: new Map(), unsure: [] };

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
  ...(a.compared && { compared: a.compared }),
  ...(a.notCompared && { not_compared: a.notCompared }),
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
const readingRow = ({ state, why, detail, assumed, compared, trial, differs, unchanged, candidates }) => ({
  state,
  why: why.join('; '),
  compared,
  ...(trial && { trial }),
  ...((detail || assumed || differs || unchanged) && {
    data: fromPage('script', { detail, assumed, differs, unchanged }),
  }),
  left_out: candidates
    .filter((c) => c.dropped)
    .map((c) => ({ dispatcher: c.number, times: c.times, opcodes: c.opcodes, why: c.dropped })),
});

// Stands before the program itself: whoever asks only for the code has to see how sure it is.
// What the program takes for granted comes first, also what it only does with a second recording: `rests`.
// What was tried with other inputs is the program of the first run and of one recording: `isTried`.
const sureness = ({ reading }, rests, isTried) => {
  if (!reading) return {};
  const isGood = /^(checked|fits)$/.test(reading.state);
  const other = isGood && rests.length ? { state: 'assumed', why: [RESTS] } : null;
  const only = reading.state === 'checked' && !isTried ? { state: 'fits', why: [NOT_THIS_ONE] } : null;
  const { state, why } = other ?? only ?? reading;
  const { trial, differs, unchanged } = isTried ? reading : {};
  return {
    state,
    why: why.join('; '),
    ...(trial && { trial }),
    ...(differs && { differs: fromPage('script', { text: differs }) }),
    ...(rests.length && { assumed: fromPage('script', { values: rests.slice(0, MOST_NAMED) }) }),
    ...(unchanged && { unchanged: fromPage('script', { values: unchanged }) }),
  };
};
const NOT_THIS_ONE = 'only the program of the first run, from one recording, was tried with other inputs';

// What looks like a dispatcher by what it does. Whoever has a program that gives the recorded result need not ask.
const likeOne = (vm) => {
  if (/^(fits|checked|differs)$/.test(vm.reading?.state)) return [];
  const share = (x) => (x === null ? null : Math.round(x * 100) / 100);
  return doingLikeOne(vm.records)
    .filter((place) => place.position)
    .map(({ script, start, offset, calls, targets, common, known, runs, position, program }) => ({
      proven: false,
      script,
      function_at: start,
      bytecode: offset,
      calls,
      handlers: targets,
      runs,
      most_common: share(common),
      next_known_from_last: Object.entries(known).map(([n, x]) => `${n}: ${share(x)}`),
      addresses: position.addresses,
      came_back: position.again,
      contradicted: position.wrong,
      program: program && {
        slot: program.list,
        followed_back: program.tried,
        read_there: program.fits,
        addresses: program.addresses,
        from: program.first,
        to: program.last,
        position_divided_by: program.unit,
      },
      data: fromPage('script', { position: position.place }),
    }));
};

const verbs = {
  values(vm) {
    const { steps, with_formulas, runs, changes, roles } = vm.view.meta;
    const rows = roles.map(({ role, name, slot, sure, why, uses }) => ({ role, confidence: sure, uses, why, data: fromPage('script', { name, slot }) })); // prettier-ignore
    return { steps, with_formulas, runs, changes, values: rows };
  },
  state(vm, { step = 0, against = 'last', slot, after = 0, limit = 40, named }) {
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
        ...(named.names.has(String(now.opcode)) && { known_as: marked(named.names.get(String(now.opcode))) }),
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
    const put = vm.view.putBy(slot, step);
    return {
      step,
      address: v.step.address,
      written_by: v.written_by,
      ...(put && { put_by: putText(put) }),
      next_change: v.next_change,
      total: v.times,
      role: v.role,
      data: fromPage('script', {
        name: v.name,
        slot: v.slot,
        value: v.value,
        history: v.history.map(
          (h) => `@${h.step} ${h.value}${h.outside ? ' from outside' : ''}${h.by ? ` by ${h.by}()` : ''}`,
        ),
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
    // First what went into the value, then what only picked a cell or a function.
    const told = [...made.filter((m) => m.how === 'value'), ...made.filter((m) => m.how === 'choice')];
    const lines = told.map((m) => `@${m.step} ${m.address}  ${m.name || 'it'} = ${m.formula}  (${m.value})${m.from.length ? `  from ${m.from.map((n) => `@${made[n].step}`).join(', ')}` : ''}${m.how === 'choice' ? '  only picked something' : ''}`); // prettier-ignore
    const { shown, more } = pageOf(lines, { after, limit });
    return {
      step,
      total: made.filter((m) => m.how === 'value').length,
      only_picked: made.filter((m) => m.how === 'choice').length,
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
    const { handed, ended } = sent;
    const { shown, more } = pageOf(handed, { after, limit });
    return {
      total: handed.length,
      ...(ended && { notes: [ended] }),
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
          maybe_made_of: from.filter((f) => f.how === 'maybe').map((f) => f.name),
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
    const { purpose, reasons, uses, around } = purposeOf(vm.lifted, algorithms, () => vm.around);
    const caller = [...around.sent, ...around.kept];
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
      ...(caller.length && {
        caller_sent: fromPage('script', {
          values: caller.map(
            ({ to, argument, path, isSure }) =>
              `${isSure ? '' : 'perhaps '}${to}${to.endsWith('=') ? '' : ` argument ${argument + 1}`}${path.length ? ` ${path.join('.')}` : ''}`,
          ),
        }),
      }),
      dispatcher: place(dispatch),
      other_dispatchers: dispatch.others.slice(0, 5).map(place),
      looks_like_a_dispatcher: likeOne(vm),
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
  opcodes(vm, { run, other, opcode, tested, after, limit = 100, named }) {
    const all = opcodeRows(vm, run, other, opcode);
    if (!all.length) throw new Error('No such opcode ran');
    const { shown, more } = pageOf(all, { after, limit });
    return {
      total: all.length,
      opcodes: shown.map(({ opcode: name, count, explained, operands, ways, seen, made }) => ({
        opcode: name,
        ran: count,
        explained,
        verdict: tested?.get(name)?.verdict,
        operands,
        ...(named.names.has(String(name)) && { named: toldName(named.names.get(String(name))) }),
        data: fromPage('script', { ways, ...(seen && { seen }), ...(made && { handler_made: made }) }),
      })),
      ...(named.unsure.length && {
        not_carried: named.unsure.map(({ entry, why }) => ({
          id: entry.number,
          why,
          data: fromPage('note', { name: entry.name }),
        })),
      }),
      more,
    };
  },
  listing(vm, { run, other, after, limit, named }) {
    const lines = listingOf(vm, run, other, named.names).map((r) => r.line);
    const { shown, more } = pageOf(lines, { after, limit });
    const columns = 'address opcode operands effect times';
    const before = sureness(vm, vm.code(run, other).rests, run === 1 && !other);
    return { ...before, total: lines.length, columns, data: fromPage('script', { lines: shown }), more };
  },
  code(vm, { run, other, after, limit = 400 }) {
    const { code, rests } = vm.code(run, other);
    const lines = code.split('\n');
    const { shown, more } = pageOf(lines, { after, limit });
    return {
      ...sureness(vm, rests, run === 1 && !other),
      total: lines.length,
      code: fromPage('script', { text: shown.join('\n') }),
      more,
    };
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
export function vmVerbs(store, { str, int, hidden, alone, traces: open = vmOpener(store, hidden, alone), book }) {
  return {
    vm: {
      about:
        "A VM in a page's script, with every step it ran. show picks the part. summary: dispatcher, runs, how much is explained. opcodes: what each handler does, as formulas that predict every recorded step; 9'1 is opcode 9 after its handler was replaced. listing: the program by instruction. code: the program as JavaScript; unexplained(opcode, address) has no formula. Its state: checked is right for at least 8 other inputs too, fits only for the recorded one, differs names an input where it is wrong. tests: the formulas on a second trace with other input (against); untested means that no step had new values. values: what each value the VM keeps is. state: what it held at a step, what the step did and what changed; @5 is the step that wrote a value. value: one slot and all it was. origin: how it was made, back to readings, inputs and constants. uses: what it went into. sent: what reached the browser, with the steps that made it. A name after // was given with the tool name; ? means nobody else has checked it.",
      args: ['recording', 'show'],
      need: ['recording'],
      props: {
        recording: str(
          'live, the number of a saved session or a file, with script. Or a trace that holds every step already',
        ),
        script: int('Runs again offline with every step written down, which takes a while at first'),
        show: { type: 'string', enum: PARTS, description: 'Default summary' },
        against: str(
          'For state: last (the step before, the default), here (the last time at the same address) or the number of a step. Otherwise a second trace or script of the same VM with other input: for tests, verdicts in opcodes, and constants told from inputs in code',
        ),
        step: int('For state, value, origin and uses: which step of the VM, from 0. Default 0', 0),
        slot: str(
          'A value as values names it, such as registers[3] or variable2, or #17.3 for a cell of object 17. For origin and uses also argument2, what the call of that step was given. For state: objects to open, such as #17,#20',
        ),
        as: str('What a value is, if values is wrong: SLOT=ROLE, several with commas, such as #17=stack,s0.4=position'),
        run: int('Which run of the VM, from 1'),
        opcode: str('Only this opcode: its number, or the name of its handler'),
        dispatcher: int('Which dispatcher, from 1, the most used first', 1, 100),
        fetch: str(
          'Where the VM reads its program, if the finder is wrong: START.OFFSET, the begin of the function in the script and the bytecode in it, as summary shows it',
        ),
        layer: int('2 for the VM inside the VM, when is_a_vm_itself is true. Default 1', 1, 10),
        more_ways: {
          type: 'boolean',
          description: 'Adds the ways of other inputs',
        },
        thread: int('Which thread, from 1, the most steps first', 1, 1000),
        after: int('Rows to leave out, to read on', 0),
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
        more_ways: ways,
        ...o
      }) {
        const vm = await open(script === undefined ? recording : `${recording}:${script}`, {
          dispatcher,
          thread,
          layer,
          run,
          fetch: tagOf(fetch),
          choices: choicesOf(as),
          ways,
        });
        const said = (answer, notes) => {
          const all = [...notes, answer.note].filter(Boolean);
          return {
            ...answer,
            browser: vm.browser,
            decoders_by: searchedBy(vm.records),
            dispatcher_by: pickerFoundBy(vm.records),
            ...(all.length && { note: all.join('; ') }),
          };
        };
        const named = book?.handlers(vm) ?? NAMELESS;
        if (DATA.has(show)) return said(verbs[show](vm, { against, ...o, named }), vm.notes);
        // Of the second recording only the steps are needed, unless they are those of a VM inside.
        const opened = layer > 1 ? open : open.records;
        const second = against === undefined ? null : await opened(against, { layer });
        const notes = [...vm.notes, ...(second?.notes ?? []).map((note) => `the second one: ${note}`)];
        const other = second && second.records;
        const tested = other && ['tests', 'opcodes'].includes(show) ? vm.testOn(other) : null;
        // Inside, the code of one run was run once.
        return said(verbs[show](vm, { run: layer > 1 ? 1 : run, other, tested, ...o, named }), notes);
      },
    },
  };
}
