// The verb that lists what a page was told about the computer and the browser, and what in it contradicts itself.
// src/identity.js finds it, here is what an agent gives and gets.
import { identityOf } from './identity.js';
import { fromPage } from './untrusted.js';

const LONG = 200;
const VALUES = 100;
const ANSWERS = 5; // For each side of a contradiction

const textOf = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
const cut = (text) => (text.length > LONG ? `${text.slice(0, LONG)}... (${text.length} characters)` : text);

export function identityVerbs({ str, int, open }) {
  return {
    identity: {
      about:
        'What pages and servers were told about the computer and the browser: user agent, client hints, platform, screen, time zone, languages, graphics, fonts, in pages, workers and request headers, and which of these answers cannot all be true. Reads one recording and changes nothing.',
      args: ['recording'],
      need: ['recording'],
      props: {
        recording: str('live, the number of a saved session, or the name or path of a recording'),
        page: int('Only this page, by its number. Workers belong to no page, so theirs are left out'),
        topic: str('Only this topic, as contradictions and compared name it, for example "time zone"'),
        limit: int(`Maximum values, default ${VALUES}`, 1, 5000),
      },
      run({ recording, page, topic, limit = VALUES }) {
        const opened = open(recording);
        if (page !== undefined && !opened.pages[page - 1]) throw new Error(`This recording has no page ${page}`);
        const all = identityOf(opened.session, page === undefined ? undefined : opened.pages[page - 1].id);
        const isWanted = (name) => topic === undefined || name === topic;
        const line = ({ api, args, value, where, id, times }) => ({
          api,
          asked_in: where.startsWith('worker') ? 'worker' : where,
          event: opened.eventOf(opened.session.items[id - 1]),
          times,
          data: fromPage('value', { value: cut(textOf(value)), ...(args?.length && { args: args.map(String) }) }),
        });
        const topicsOf = (a) => a.claims.map(([name]) => (name === 'offset' ? 'time zone' : name));
        const wanted = topic === undefined ? all.answers : all.answers.filter((a) => topicsOf(a).includes(topic));
        return {
          contradictions: all.contradictions
            .filter((c) => isWanted(c.topic))
            .map(({ topic: about, sure, why, sides }) => ({
              topic: about,
              sure,
              ...(why && { why }),
              sides: sides.map(({ says, answers }) => ({
                data: fromPage('value', { value: cut(says) }),
                answers: { total: answers.length, items: answers.slice(0, ANSWERS).map(line) },
              })),
            })),
          compared: all.topics
            .filter((t) => isWanted(t.topic))
            .map(({ topic: about, asked }) => ({ topic: about, places: asked })),
          values: { total: wanted.length, items: wanted.slice(0, limit).map(line) },
          note: 'compared are the topics that at least two places were asked about: a topic that is not in it was not checked. A contradiction that is not sure can have an honest reason, which why names. A value that no page asked for is not known here.',
        };
      },
    },
  };
}
