// Puts what a filter needs from inside of the requests beside them, because the filter itself cannot wait for it.
import { insideOf } from './filter.js';
import { readField } from './request-fields.js';

/** fields: the RequestFields of this session. */
export async function readInside(session, fields, query) {
  for (const name of insideOf(query))
    for (const [id, value] of await fields.values(session.items, readField(name)))
      (session.items[id - 1].inside ??= {})[name] = value;
}
