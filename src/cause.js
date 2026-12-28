// Why did this happen? Walks from any record back through the task it ran in, what scheduled that task, and so on.
//
// TaskSchedule and TaskBegin share an edge number; so do MessageSend and MessageReceive. Records in between belong to the task that
// is open in their stream. Where the recording cannot say, the chain ends in { gap } instead of a guess.
export function causes({ records }) {
  const inside = new Map(), sources = new Map(), open = new Map();
  for (const r of records) {
    const stream = `${r.process}:${r.stream}`;
    if (r.kind === 'TaskBegin') { open.set(stream, r); continue; }
    if (r.kind === 'TaskEnd') { open.delete(stream); continue; }
    if (r.kind === 'MessageReceive' && open.has(stream)) open.get(stream).message = r;
    if (r.kind === 'TaskSchedule' || r.kind === 'MessageSend') sources.set(r.fields.edge, r);
    inside.set(r, open.get(stream) ?? null);
  }
  return function causeOf(record) {
    const chain = [record], seen = new Set();
    for (let at = record; ;) {
      const task = inside.get(at);
      if (!task) { chain.push({ gap: 'ran outside any recorded task' }); return chain; }
      if (seen.has(task)) { chain.push({ gap: 'the recording loops here' }); return chain; }
      seen.add(task); chain.push(task);
      const edge = task.message?.fields.edge ?? task.fields.edge;
      if (edge === undefined) return chain;  // The browser or the user started this one.
      const from = sources.get(edge);
      if (!from) { chain.push({ gap: `what scheduled it (${edge}) was not recorded` }); return chain; }
      chain.push(from); at = from;
    }
  };
}
