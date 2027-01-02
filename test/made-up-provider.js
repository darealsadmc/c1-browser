// A provider of a model that is made up and runs in this process, in the two formats that providers use.
import http from 'node:http';

export const KEY = 'made-up-key-0123456789';

// What each format sends for a text, for calls, and for an answer that is cut off in the middle of a call.
export const FORMATS = {
  anthropic: {
    path: '/v1/messages',
    about: (model) => ({
      id: model,
      max_tokens: 9000,
      capabilities: { thinking: { types: { adaptive: { supported: true } } } },
    }),
    keyOf: (headers) => headers['x-api-key'],
    events({ text, calls = [], cut }) {
      const blocks = [{ type: 'thinking', thinking: '', signature: '' }];
      const deltas = [
        [
          { type: 'thinking_delta', thinking: 'Let me see' },
          { type: 'signature_delta', signature: 'signed' },
        ],
      ];
      if (text) {
        blocks.push({ type: 'text', text: '' });
        deltas.push([...text].map((letter) => ({ type: 'text_delta', text: letter })));
      }
      for (const { id, name: tool, input } of calls) {
        blocks.push({ type: 'tool_use', id, name: tool, input: {} });
        const whole = JSON.stringify(input);
        const halves = [whole.slice(0, 5), ...(cut ? [] : [whole.slice(5)])];
        deltas.push(halves.map((partial_json) => ({ type: 'input_json_delta', partial_json })));
      }
      const reason = cut ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn';
      return [
        { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 50 } } },
        ...blocks.flatMap((content_block, index) => [
          { type: 'content_block_start', index, content_block },
          ...deltas[index].map((delta) => ({ type: 'content_block_delta', index, delta })),
          { type: 'content_block_stop', index },
        ]),
        { type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 10 } },
        { type: 'message_stop' },
      ];
    },
    results: ({ messages }) => messages.at(-1).content.map((one) => [one.tool_use_id, one.content[0].text]),
    toolsOf: ({ tools }) => tools.map((tool) => tool.name),
  },
  openai: {
    path: '/chat/completions',
    about: (model) => ({ data: [{ id: model }] }),
    keyOf: (headers) => headers.authorization?.replace('Bearer ', ''),
    events({ text, calls = [], cut }) {
      const pieces = [{ reasoning_content: 'Let me see' }, ...[...(text ?? '')].map((letter) => ({ content: letter }))];
      for (const [index, { id, name: tool, input }] of calls.entries()) {
        const whole = JSON.stringify(input);
        pieces.push({ tool_calls: [{ index, id, function: { name: tool, arguments: whole.slice(0, 5) } }] });
        if (!cut) pieces.push({ tool_calls: [{ index, function: { arguments: whole.slice(5) } }] });
      }
      const reason = cut ? 'length' : calls.length ? 'tool_calls' : 'stop';
      const usage = { prompt_tokens: 150, prompt_tokens_details: { cached_tokens: 50 }, completion_tokens: 10 };
      return [
        ...pieces.map((delta) => ({ choices: [{ index: 0, delta }] })),
        { choices: [{ index: 0, delta: {}, finish_reason: reason }] },
        { choices: [], usage },
      ];
    },
    results: ({ messages }) =>
      messages.slice(messages.findLastIndex((m) => m.role === 'assistant') + 1).map((m) => [m.tool_call_id, m.content]),
    toolsOf: ({ tools }) => tools.map((tool) => tool.function.name),
  },
};

/** A provider that answers with what `next` holds, one after the other. A number is a status. */
export async function provider(format) {
  const asked = [];
  const next = [];
  const server = http.createServer(async (request, response) => {
    let body = '';
    for await (const piece of request) body += piece;
    if (format.keyOf(request.headers) !== KEY) {
      response.writeHead(401).end(JSON.stringify({ error: { message: `no such key` } }));
      return;
    }
    if (request.method === 'GET') {
      response.end(JSON.stringify(format.about('made-up')));
      return;
    }
    asked.push({ path: request.url, ...JSON.parse(body) });
    const answer = next.shift() ?? { text: 'Nothing more' };
    if (typeof answer === 'number') {
      response.writeHead(answer, { 'retry-after': '0' }).end(JSON.stringify({ error: { message: 'busy' } }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const events = format.events(answer).map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`);
    if (answer.hangs) {
      response.write(events.slice(0, 4).join(''));
      request.socket.once('close', () => answer.hangs());
      return;
    }
    for (const event of answer.drops ? events.slice(0, 4) : events) response.write(event);
    if (answer.drops) response.socket.destroy();
    else response.end();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { asked, next, address: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
