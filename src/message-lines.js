// The lines that another program writes, one message in JSON in each. Only a line feed ends one: `node:readline` also
// ends lines at U+2028 and U+2029, which stand in JSON as they are, so a page could cut a message in two with them.
import { StringDecoder } from 'node:string_decoder';

/** Calls `tell` with each line of a stream, also with a last one that has no end. */
export function eachLine(stream, tell) {
  const decoder = new StringDecoder('utf8');
  let parts = []; // Of a line that is not over. Long ones come in many pieces, so they are put together once
  const add = (text) => {
    const lines = text.split('\n');
    for (const [n, piece] of lines.entries()) {
      parts.push(piece);
      if (n === lines.length - 1) break;
      const line = parts.join('');
      parts = [];
      tell(line.endsWith('\r') ? line.slice(0, -1) : line);
    }
  };
  stream.on('data', (bytes) => add(typeof bytes === 'string' ? bytes : decoder.write(bytes)));
  stream.on('end', () => {
    const last = parts.join('') + decoder.end();
    parts = [];
    if (last) tell(last);
  });
}

/** The same for `for await`. */
export async function* linesOf(stream) {
  const waiting = [];
  let [isOver, wake] = [false, () => {}];
  const next = () => wake();
  eachLine(stream, (line) => {
    waiting.push(line);
    next();
  });
  const over = () => {
    isOver = true;
    next();
  };
  for (const end of ['end', 'close', 'error']) stream.on(end, over);
  while (waiting.length || !isOver) {
    if (waiting.length) yield waiting.shift();
    else
      await new Promise((ok) => {
        wake = ok;
      });
  }
}
