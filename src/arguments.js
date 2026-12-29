// What a verb is asked with, brought into the form it takes. A recording has one name everywhere: `recording` is live,
// the number of a saved session, or a file. Older verbs know a saved session as `id`, and both are understood. An error
// says what to do next, because whoever reads it has nothing else to go by.
const NUMBER = /^\d+$/;
const LIST = 'recordings lists what there is';
const WHICH = `"live" for the open browser, the number of a saved session, or a file; ${LIST}`;

/** Whether this verb knows a saved session as `id`. Others use that name for a note or a request. */
export const takesSession = ({ props }) => /^Instance id/.test(props.id?.description ?? '');

const named = (name) => ({
  recording: `Missing recording: ${WHICH}`,
  event: 'Missing event: the number of an event; events and find list them',
  script: 'Missing script: the number of a script; scripts lists them, and events and why name the one that acted',
}[name]); // prettier-ignore

function withRecording(name, verb, input) {
  const { recording, id, ...rest } = input;
  const takesRecording = !!verb.props.recording;
  if (!takesSession(verb)) {
    // A verb that takes only `recording` was given the number as `id`.
    return id !== undefined && recording === undefined && takesRecording && !verb.props.id
      ? { ...rest, recording: id }
      : input;
  }
  if (recording === undefined || id !== undefined) return input;
  if (NUMBER.test(String(recording))) return { ...rest, id: Number(recording) };
  if (takesRecording) return input;
  const save = `import {"recording": ${JSON.stringify(recording)}}`;
  throw new Error(`${name} works on a saved session. ${save} saves this recording and gives its number`);
}

function inType(value, { type }) {
  if (type === 'string' && Number.isFinite(value)) return String(value);
  if (type === 'array' && Array.isArray(value)) return value.map((v) => (Number.isFinite(v) ? String(v) : v));
  if (type === 'integer' && typeof value === 'string' && /^-?\d{1,15}$/.test(value)) return Number(value);
  return value;
}
// An address as shorter.js writes it for a model. Nothing would be found with it.
const SHORTENED = /^[\w-]+:\S*…\d+…/;
const fits = (value, s) => {
  if (s.type === 'integer') return Number.isInteger(value) && value >= s.minimum && value <= s.maximum;
  if (s.type === 'array') return Array.isArray(value) && value.every((x) => typeof x === 'string');
  if (typeof value !== s.type || value.length === 0) return false;
  return (!s.enum || s.enum.includes(value)) && (!s.pattern || new RegExp(s.pattern).test(value));
};
const expected = (s) => {
  const range = s.type === 'integer' && s.maximum < Number.MAX_SAFE_INTEGER ? ` (${s.minimum} to ${s.maximum})` : '';
  return `${s.description}${range}${s.enum ? `; one of ${s.enum.join(', ')}` : ''}`;
};

/** The arguments as the verb takes them. */
export function fitted(name, verb, given) {
  if (!given || typeof given !== 'object' || Array.isArray(given)) throw new Error('Arguments must be an object');
  const { props, need = [] } = verb;
  const input = { ...withRecording(name, verb, given) };
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(props, key)) {
      const known = Object.keys(namesFor(verb));
      throw new Error(`Unknown argument ${key}. ${name} takes ${known.length ? known.join(', ') : 'nothing'}`);
    }
    if (value === undefined) continue;
    if (typeof value === 'string' && SHORTENED.test(value)) {
      throw new Error(`Invalid ${key}: this address was shortened for you. request, value and source show it whole`);
    }
    input[key] = inType(value, props[key]);
    if (!fits(input[key], props[key])) throw new Error(`Invalid ${key}: expected ${expected(props[key])}`);
  }
  for (const key of need) {
    if (input[key] !== undefined) continue;
    const asked = key === 'id' && takesSession(verb) ? 'recording' : key;
    throw new Error(named(asked) ?? `Missing ${asked}: ${expected(props[key])}`);
  }
  const hasNone = input.recording === undefined && input.id === undefined;
  if (hasNone && neededBy(verb).includes('recording')) throw new Error(named('recording'));
  return input;
}

const SHORT = 'live, the number of a saved session, or a file';
const SAVED = { type: 'string', description: 'The number of a saved session' };
// The same words in most tools. INTRO in mcp.js says once what they mean.
const LONG = /^Instead of a saved session.*|live for the C1 browser that is open now.*folder of them/;

/** The arguments as they are told to a model: `recording` everywhere, never `id` for a session. */
export function namesFor(verb) {
  const { recording, ...rest } = verb.props;
  const told = recording && { ...recording, description: recording.description.replace(LONG, SHORT) };
  if (!takesSession(verb)) return told ? { recording: told, ...rest } : verb.props;
  const { id: _, ...others } = rest;
  return { recording: told ?? SAVED, ...others };
}
export function neededBy(verb) {
  const need = (verb.need ?? []).map((key) => (key === 'id' && takesSession(verb) ? 'recording' : key));
  const asksFor = takesSession(verb) && !verb.props.event && !need.includes('recording');
  return asksFor ? ['recording', ...need] : need;
}
