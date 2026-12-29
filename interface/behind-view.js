// Two tables of the Overview: what the servers of a site run on, and the addresses that answer with data.
import { count, plural } from './format.js';
import { grid } from './grid.js';

// { behind, routes } from src/behind.js; block(title, note, table) makes one table of the Overview.
// room: the width of one card
export function behindBlocks(app, { behind, routes }, block, room) {
  const chosen = (r) => ({ 'data-id': r.id, chosen: app.state.chosen === r.id });
  const hosts = new Set(behind.map((r) => r.host)).size;
  const things = () =>
    grid(app, 'behind', {
      room,
      rows: behind, most: 14, attributes: chosen,
      columns: [
        { key: 'kind', title: 'Kind', width: '84px', soft: true, value: (r) => r.kind },
        { key: 'name', title: 'Runs on', about: '? = other software uses this name as well', width: 'minmax(0, 1fr)', value: (r) => r.name },
        { key: 'host', title: 'Host', width: 'minmax(0, 1fr)', soft: true, from: 450, value: (r) => r.host },
        { key: 'because', title: 'Because', about: 'The header, cookie or path that says so, from the first answer that has it', width: 'minmax(0, 1.3fr)', value: (r) => r.because.join('  ') },
        { key: 'n', title: 'Req', about: 'Requests that say it', width: '52px', num: true, value: (r) => r.n, text: (r) => count(r.n) },
      ],
    }); // prettier-ignore
  const answers = () =>
    grid(app, 'routes', {
      room,
      rows: routes, most: 14, sort: ['n', true], attributes: chosen,
      columns: [
        { key: 'method', title: 'Method', width: '62px', soft: true, value: (r) => r.method },
        { key: 'route', title: 'Route', about: '* = a number or an id that differs from request to request', width: 'minmax(0, 1.4fr)', value: (r) => r.route },
        { key: 'host', title: 'Host', width: 'minmax(0, 1fr)', soft: true, from: 450, value: (r) => r.host },
        { key: 'status', title: 'Status', width: '72px', soft: true, from: 450, value: (r) => r.status.join(' ') },
        { key: 'n', title: 'Req', width: '52px', num: true, value: (r) => r.n, text: (r) => count(r.n) },
      ],
    }); // prettier-ignore
  return [
    behind.length > 0 && block('Behind the site', `${count(behind.length)} on ${plural(hosts, 'host')}`, things()),
    routes.length > 0 && block('Data routes', plural(routes.length, 'route'), answers()),
  ].filter(Boolean);
}
