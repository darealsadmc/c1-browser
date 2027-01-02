// A reporter for `node --test` that writes one line of JSON for every test, for parts.js.
export default async function* lines(events) {
  for await (const { type, data } of events) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (data.details?.type === 'suite' && type === 'test:pass') continue;
    const { name, skip, todo, details } = data;
    yield `${JSON.stringify({ ok: type === 'test:pass', name, skip, todo, ms: details?.duration_ms })}\n`;
  }
}
