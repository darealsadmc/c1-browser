// The probe map for an agent: what a page asks about the browser, where, what became of the answers, and whether
// another answer changes anything. Part of the harness in verbs.js.
import { missedNote, tryAnswers } from './experiment.js';
import { gapsOf, heading } from './follow.js';
import { by } from './overview.js';
import { choosePages } from './pages-of.js';
import { probesOf, WAY } from './probes.js';
import { isAnyMissed } from './sent-fields.js';
import { fromPage } from './untrusted.js';

const LINES = 5;
const FIELDS = 6;
const TRIED = 6; // Without a number

const wayRow = (opened) => (way) => ({
  goes: WAY[way.kind],
  to: fromPage('url', { name: way.to }),
  sure: way.sure,
  event: opened.eventOf(opened.session.items[way.ids[0] - 1]),
  ...(way.ids.length > 1 && { times: way.ids.length }),
  fields: way.fields
    .slice(0, FIELDS)
    .map((f) => ({ sure: f.sure, how: f.how, in: fromPage('request', { field: f.field }) })),
  ...(way.fields.length > FIELDS && { left_out: way.fields.length - FIELDS }),
});

function probeRow(opened, probe, tried, hide) {
  const eventAt = (id) => opened.eventOf(opened.session.items[id - 1]);
  const test = tried?.get(probe.api);
  return {
    api: probe.api,
    group: probe.group,
    at_least: probe.calls,
    different_values: probe.different,
    data: fromPage('value', { values: probe.values.map((v) => hide(String(v).slice(0, 200))) }),
    event: eventAt(probe.first),
    functions: probe.functions,
    lines: probe.lines.slice(0, LINES).map(({ who, n }) => ({ events: n, who: by(who) })),
    ...(probe.lines.length > LINES && { left_out: probe.lines.length - LINES }),
    ...(probe.into.length && { into: probe.into.map(wayRow(opened)) }),
    ...(probe.isMissed && { missing: NOT_COMPARED }),
    ...(test && { tried: testRow(test) }),
  };
}

// What another answer did. `matters` is only said when the replay could tell.
function testRow({ told, why, changed, gone, added, readings, parted, open, missed }) {
  if (why) return { ...(told !== undefined && { told: fromPage('value', { value: told }) }), missing: why };
  const fields = [...changed, ...gone, ...added];
  if (open && !fields.length && !readings && !parted)
    return {
      told: fromPage('value', { value: told }),
      missing: `Nothing became different, but ${open} results, such as of encrypt, a cookie or storage, came from the recording although their input was another one. So whether it matters is not known`,
    };
  if (isAnyMissed(missed) && !fields.length && !readings && !parted)
    return { told: fromPage('value', { value: told }), missing: `Nothing became different, but ${missedNote(missed)}` };
  return {
    told: fromPage('value', { value: told }),
    matters: fields.length > 0 || readings > 0 || !!parted,
    fields_changed: fields.length,
    ...(fields.length && {
      fields: fields.slice(0, FIELDS).map((name) => ({ in: fromPage('request', { field: name }) })),
    }),
    readings_changed: readings,
    ...(parted && { parted }),
  };
}

const NOT_COMPARED = 'Some of its answers were not compared with what was sent';
const FULL = 'This page read more values than are compared; `missing` marks the APIs that gave the later ones';
const CUT = 'Something sent holds more values than are compared; an answer can be among the later ones';
const NOTE =
  'into is what was recognised: a value that was encrypted or packed by the code of the page goes unseen, so its absence proves nothing. sure is false when the same value could be there by accident.';

export function probeVerbs({ int, str, open, recording, hide, alone, store, held }) {
  return {
    probe_map: {
      about:
        'Everything a page asked the browser: each API with its answers, the lines that ask, and what the answers went into (requests, cookies, messages, WASM, packing functions). askers: the functions that ask for most. With try: replays the page offline with another answer to one API at a time and says whether anything it sends, reads or does changes; for a session saved by watch, some seconds for each.',
      args: ['recording', 'api'],
      need: ['recording'],
      props: {
        recording,
        api: str('Only APIs with this in their name or group, such as Navigator or Canvas'),
        went: {
          type: 'string',
          enum: ['out', 'nowhere'],
          description: 'Only APIs whose answers were, or were not, recognised in something',
        },
        page: int('Only this page, by its number'),
        try: int(
          `Try another answer for this many of the listed APIs, the first ones; ${TRIED} is a good start`,
          1,
          40,
        ),
        limit: int('Maximum rows, default 25', 1, 300),
        after: int('Leave out this many rows, to read on', 0),
      },
      async run({ recording: source, api = '', went, page, try: tries, limit = 25, after = 0 }, step) {
        const opened = open(source);
        const { chosen, items, leftOut } = choosePages(opened, page);
        const { probes, functions, isCut } = await probesOf(
          opened.session,
          items,
          chosen.length === 1 ? chosen[0].id : undefined,
        );
        const wanted = api.toLowerCase();
        const fits = (p) =>
          `${p.api} ${p.group}`.toLowerCase().includes(wanted) && (!went || !!p.into.length === (went === 'out'));
        const list = probes.filter(fits);
        const rows = list.slice(after, after + limit);
        if (tries && opened.instance === undefined) throw new Error('try needs the number of a session saved by watch');
        if (tries) held.needsAll(opened, 'it cannot be replayed');
        const names = rows.slice(0, tries ?? 0).map((p) => p.api);
        const tests = tries && (await alone(() => tryAnswers(store, opened.instance, names, { step })));
        return {
          ...heading(opened),
          askers: functions.slice(0, LINES).map((f) => ({ apis: f.apis, groups: f.groups.length, who: by(f.who) })),
          total: list.length,
          went_out: list.filter((p) => p.into.length).length,
          ...leftOut,
          items: rows.map((p) => probeRow(opened, p, tests && new Map(tests.map((t) => [t.api, t])), hide)),
          ...(list.length > after + limit && { more: `after: ${after + limit}` }),
          note: NOTE,
          gaps: [
            ...(probes.some((p) => p.isMissed) ? [{ what: 'values', detail: FULL }] : []),
            ...(isCut ? [{ what: 'values', detail: CUT }] : []),
            ...gapsOf(opened),
          ],
        };
      },
    },
  };
}
