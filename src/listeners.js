// What a page listens for, as an event of the recording: `added a` "listener for mousemove", and `took away the`
// "handler for mousemove" when it sets onmousemove to nothing.

const NO_CODE = /^(?:null|undefined|boolean|number|string|symbol|bigint)\b/; // Kinds of a value that cannot be called
const isNothing = (argument) => NO_CODE.test(argument?.kind ?? '');

export const TOOK_AWAY = 'took away the';
const NAME = /^(listener|handler) for ([^]*)$/;

/**
 * What a recorded call did to a listener: { how, name }, or nothing when it is no such call. addEventListener without
 * a function does nothing, so that is a call like any other.
 */
export function listening({ name, arguments: args = [] }) {
  if (name === 'addEventListener')
    return isNothing(args[1]) ? undefined : { how: 'added a', name: `listener for ${args[0]?.value ?? ''}` };
  const event = /^set on(.+)/.exec(name)?.[1];
  if (event === undefined) return undefined;
  return isNothing(args[0]) ? { how: TOOK_AWAY, name: `handler for ${event}` } : { how: 'added a', name: `listener for ${event}` }; // prettier-ignore
}

/** { what: 'listener' or 'handler', event } of such a name. A page can choose the event. */
export function listenedFor(name) {
  const [, what, event] = NAME.exec(name) ?? [];
  return what && { what, event };
}
