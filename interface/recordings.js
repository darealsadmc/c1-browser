// Recordings somebody kept, in "C1 recordings" of the profile folder. The browser answers two questions about them:
//   kept                                a list of { name: '20261228-171302-406', parts: [{ number, size }] }
//   kept/<name>/<number>/<offset>       the next bytes of a part, at most 4 MB, as for `data`
// The name is the time the recording began, in UTC. Older browsers do not answer.
import { host } from './names.js';
import { request } from './platform.js';
import { Session } from './session.js';

const NAME = /^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-(\d{3})$/;

export function beganAt(name) {
  const [, year, month, day, ...time] = NAME.exec(name)?.map(Number) ?? [];
  return year === undefined ? undefined : Date.UTC(year, month - 1, day, ...time);
}

// null when this browser does not know the question.
export async function keptList(ask = request) {
  const list = await ask('kept').catch(() => null);
  if (!Array.isArray(list)) return null;
  const whole = list.filter((r) => NAME.test(r?.name) && r.parts?.length);
  return whole.map(({ name, parts }) => ({
    name,
    parts,
    at: beganAt(name),
    size: parts.reduce((n, p) => n + p.size, 0),
  }));
}

// Answers the reader of a session from a kept recording.
export function fromKept({ name, parts }, ask = request) {
  return async (question) => {
    if (question.startsWith('data/')) return ask(`kept/${name}/${question.slice('data/'.length)}`, 'arraybuffer');
    return { recording: true, temporary: false, file: true, rules: '{}', parts };
  };
}

// The sites opened first, as far as the first piece of a recording goes.
export async function firstSites({ name, parts }, ask = request) {
  const session = new Session({ light: true });
  session.feed(new Uint8Array(await ask(`kept/${name}/${parts[0].number}/0`, 'arraybuffer')));
  session.end();
  const pages = session.visits.map((v) => v.url).filter((url) => /^https?:/.test(url));
  return [...new Set(pages.map(host))];
}
