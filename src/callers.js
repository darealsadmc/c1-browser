// Who caused an event. Without any import, since the page and the agents' tools both ask.

/** Everybody who was on the stack, the function itself first. */
export const callersOf = (x) =>
  (x.stack?.length
    ? x.stack
    : [x.who, ...(x.why ?? []).filter((y) => y.what === 'called from').map((y) => y.who)]
  ).filter(Boolean);
