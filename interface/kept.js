// The table of kept recordings.
import { bytes, clock, count } from './format.js';
import { grid } from './grid.js';

export function keptTable(app, list, sitesOf) {
  const date = (ms) => `${new Date(ms).toLocaleDateString('sv')} ${clock(ms).slice(0, 8)}`;
  return grid(app, 'kept', {
    rows: list,
    sort: ['at', true],
    empty: 'Nothing kept yet',
    attributes: (r) => ({ 'data-kept': r.name }),
    columns: [
      {
        key: 'at',
        title: 'Recorded',
        about: 'When the recording began, in local time',
        width: '150px',
        num: true,
        value: (r) => r.at,
        text: (r) => date(r.at),
      },
      {
        key: 'site',
        title: 'First sites',
        about: 'Sites in the first 4 MB of the recording',
        width: 'minmax(0, 1fr)',
        value: (r) => sitesOf(r.name)?.join(' ') ?? '',
      },
      { key: 'size', title: 'Size', width: '80px', num: true, value: (r) => r.size, text: (r) => bytes(r.size) },
      {
        key: 'parts',
        title: 'Files',
        width: '50px',
        num: true,
        soft: true,
        from: 500,
        value: (r) => r.parts.length,
        text: (r) => count(r.parts.length),
      },
      {
        key: 'name',
        title: 'Name',
        about: 'What agents and the command line call it',
        width: '180px',
        soft: true,
        from: 800,
        value: (r) => r.name,
      },
    ],
  });
}
