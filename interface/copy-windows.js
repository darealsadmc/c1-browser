// A request as a command for the two shells of Windows, with the curl.exe that Windows has. What a page chose, such as
// the address, the method, a header or the body, never leaves its place.
import { curlHeaders } from './copy.js';

const PLAIN = /^[\x20-\x7e\n]*$/; // What a line typed into cmd can carry
const LONGEST = 8000; // Letters. cmd takes 8,191
const bodyOf = ({ text, hex }) => (text === undefined ? Uint8Array.fromHex(hex) : new TextEncoder().encode(text));

// curl.exe takes its arguments apart by " and \. The ^ in front of every sign, the quotes too, keeps cmd from reading
// any of them: & | > and the names between two %, which are then names nobody has.
function forCmd(text) {
  const argument = `"${text.replaceAll(/(\\*)("|$)/g, (_, slashes, end) => slashes + slashes + (end && '\\"'))}"`;
  return argument.replaceAll(/[^\w \n]/g, '^$&').replaceAll('\n', '^\n\n');
}

/** Nothing when cmd cannot hold it: bytes, letters outside ASCII, or more than 8,000 letters. */
export function asCmd({ method, url }, details = {}) {
  const { upload } = details;
  if (upload?.cut) return undefined;
  const options = [
    ...(method === 'GET' ? [] : method === 'HEAD' ? [['--head']] : [['-X', method]]),
    ...curlHeaders(details).map((h) => ['-H', h]),
    ['--compressed'],
    ...(upload ? [['--data-raw', upload.text ?? '\0']] : []),
  ];
  if ([url, ...options.flat()].some((text) => !PLAIN.test(text))) return undefined;
  const said = options.map(([name, value]) => (value === undefined ? name : `${name} ${forCmd(value)}`));
  const command = [`curl.exe --globoff ${forCmd(url)}`, ...said].join(' ^\n  ');
  return command.length <= LONGEST ? command : undefined;
}

// A line of a configuration of curl. In quotes it knows \\ \" \n \r and \t, so that nothing begins a new line.
const ESCAPES = { '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
const line = (name, value) => `${name} = "${value.replaceAll(/[\\"\n\r\t]/g, (c) => ESCAPES[c])}"`;

/**
 * curl reads its options from a text that PowerShell takes as it is, up to a line that begins with '@. Nothing when the
 * address or a header has letters outside ASCII: how PowerShell writes those to a program depends on its settings.
 */
export function asPowerShell({ method, url }, details = {}) {
  const { upload } = details;
  if (upload?.cut) return undefined;
  // A long line is too much for an older curl, and other letters depend on settings of PowerShell.
  const isText = /^[\x20-\x7e\n\r\t]{0,50000}$/.test(upload?.text ?? '\0');
  const lines = [
    line('url', url),
    'globoff',
    'compressed',
    method === 'HEAD' ? 'head' : method !== 'GET' && line('request', method),
    ...curlHeaders(details).map((h) => line('header', h)),
    upload && isText && line('data-raw', upload.text),
  ].filter(Boolean);
  if (!lines.every((l) => PLAIN.test(l))) return undefined;
  const curl = `@'\n${lines.join('\n')}\n'@ | curl.exe --config -`;
  if (!upload || isText) return curl;
  const bytes = `[IO.File]::WriteAllBytes($body, [Convert]::FromBase64String('${bodyOf(upload).toBase64()}'))`;
  // In a block of its own, because a name of somebody who pastes this could be the same.
  return `& {\n$body = [IO.Path]::GetTempFileName()\n${bytes}\n${curl} --data-binary "@$body"\nRemove-Item $body\n}`;
}
