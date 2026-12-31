// What the recording cannot tell, as one table: calls that were only counted, values of which only the beginning is
// there. It stands where nothing was found as well: there it could be taken for "the page did not do it".
import { count, plural } from './format.js';
import { grid } from './grid.js';

const SAID = { lost: 'lost', counted: 'counted', limited: 'in part', cut: 'cut', wasm: 'WASM', removed: 'removed' };

const rowsOf = ({ what, n, note, apis, left_out: left }) => {
  if (!apis) return [{ what, note, name: note, n }];
  const named = apis.map(({ api, calls, told, values, longest }) => {
    const known = what === 'counted' ? 0 : told;
    return { what, note, name: api, api, n: calls ?? values, told: known, longest };
  });
  return left ? [...named, { what, note, name: `${count(left)} more` }] : named;
};

/** spots: from couldHide() in src/blind-spots.js; block(title, note, table) makes a table of a view, `room` wide. */
export function blindBlock(app, spots, block, room) {
  if (!spots?.length) return null;
  const sum = (...kinds) => spots.reduce((n, spot) => n + (kinds.includes(spot.what) ? spot.n : 0), 0);
  const [calls, cut] = [sum('counted', 'limited'), sum('cut')];
  const facts = [calls && `${plural(calls, 'call')} only counted`, cut && `${plural(cut, 'value')} cut`];
  const table = grid(app, 'blind', {
    room,
    rows: spots.flatMap(rowsOf),
    attributes: ({ api }) => ({ 'data-api': api, chosen: !!api && app.state.chosen === `api ${api}` }),
    columns: [
      {
        key: 'what',
        title: 'Known',
        about: 'counted: only how often. in part: later calls only counted. cut: only the beginning of the value',
        width: '64px',
        soft: true,
        value: (r) => SAID[r.what],
      },
      { key: 'name', title: 'API', value: (r) => r.name, apart: (r) => r.api },
      {
        key: 'n',
        title: 'Calls',
        about: 'Of what was cut: values',
        width: '64px',
        num: true,
        value: (r) => r.n,
        text: (r) => (r.n === undefined ? '' : count(r.n)),
      },
      {
        key: 'told',
        title: 'Told',
        about: 'Calls with a line and a value',
        width: '56px',
        num: true,
        soft: true,
        value: (r) => r.told,
        text: (r) => (r.told === undefined ? '' : count(r.told)),
      },
      {
        key: 'longest',
        title: 'Longest',
        about: 'Characters or bytes of the longest value that was cut',
        width: '76px',
        num: true,
        soft: true,
        from: 450,
        value: (r) => r.longest,
        text: (r) => r.longest?.toLocaleString('en') ?? '',
      },
    ],
  });
  return block('Not recorded', facts.filter(Boolean).join('  '), table);
}
