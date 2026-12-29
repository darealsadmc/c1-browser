// What a page was told about the computer and the browser, and where two answers cannot both be true. It only reads a
// recording. A claim is one answer and all that it can mean: "Linux armv8l" is Linux or Android. Claims about one
// topic contradict each other when nothing is left that all of them can mean.
import { callsOf } from './counts.js';

const RENDERER = '37446'; // UNMASKED_RENDERER_WEBGL
const GPU_VENDOR = '37445';
const HOUR = 60; // Minutes
const SAMPLES = 12; // One day of each month, for summer time

// First match counts.
const SYSTEMS_IN_AGENT = [
  [/Windows/, ['Windows']],
  [/iPhone|iPad|iPod/, ['iOS']],
  [/Android/, ['Android']],
  [/CrOS/, ['Chrome OS']],
  [/Macintosh|Mac OS X/, ['macOS', 'iOS']], // An iPad says that it is a Mac
  [/Linux|X11/, ['Linux']],
];
const SYSTEMS_IN_PLATFORM = [
  [/^Win/, ['Windows']],
  [/^Mac/, ['macOS', 'iOS']],
  [/^iP(hone|ad|od)/, ['iOS']],
  [/^Linux/, ['Linux', 'Android', 'Chrome OS']],
  [/^Android/, ['Android']],
];
const SYSTEMS_IN_GPU = [
  [/Direct3D|D3D\d/, ['Windows']],
  [/Metal|^Apple/, ['macOS', 'iOS']],
  [/Mesa|llvmpipe/, ['Linux', 'Chrome OS']],
  [/Adreno|Mali|PowerVR/, ['Android', 'Linux', 'Chrome OS', 'Windows']],
];
const ARCHITECTURES_IN_AGENT = [
  [/Win64|WOW64|x86_64|x64/, ['x86', 'arm']], // Windows and Linux on ARM say the same
  [/aarch64|armv\d/, ['arm']],
];
const ENGINES_IN_AGENT = [
  [/Firefox\//, ['Firefox']],
  [/Chrome\/|Chromium\//, ['Chromium']],
  [/Version\/.*Safari\//, ['Safari']],
];
const VENDORS = { 'Google Inc.': ['Chromium'], 'Apple Computer, Inc.': ['Safari'], '': ['Firefox'] };
const BUILDS = { 20030107: ['Chromium', 'Safari'], 20100101: ['Firefox'] };

const match = (table, text) => table.find(([pattern]) => pattern.test(text))?.[1];
const exactly = (v) => (v === undefined || v === null || v === '' ? undefined : [String(v)]);
const major = (version) => exactly(/^\d+/.exec(version ?? '')?.[0]);
const languagesIn = (header) => header.split(',').map((part) => part.split(';')[0].trim()).filter(Boolean); // prettier-ignore

// [topic, what it can mean] of a user agent, wherever it stands.
const fromAgent = (text) => [
  ['user agent', exactly(text.trim().replace(/\s+/g, ' '))], // Brave can add blanks
  ['system', match(SYSTEMS_IN_AGENT, text)],
  ['engine', match(ENGINES_IN_AGENT, text)],
  ['architecture', match(ARCHITECTURES_IN_AGENT, text)],
  ['browser version', exactly(/Chrom(?:e|ium)\/(\d+)/.exec(text)?.[1])],
  ['mobile', [String(/Mobile/.test(text))]],
];
const fromBrands = (brands) => {
  const chromium = brands.find((b) => b?.brand === 'Chromium');
  return [
    ['browser version', major(chromium?.version)],
    ['engine', chromium && ['Chromium']],
  ];
};
const brandsIn = (header) =>
  [...header.matchAll(/"([^"]*)";v="([^"]*)"/g)].map(([, brand, version]) => ({ brand, version }));

// Minutes that a zone is ahead of UTC, in the year of `at`: one number, or two with summer time.
function offsetsOf(timeZone, at) {
  let format;
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
  } catch {
    return undefined; // No zone that is known here
  }
  const year = new Date(at).getUTCFullYear();
  const offsets = Array.from({ length: SAMPLES }, (_, month) => {
    const { value } = format.formatToParts(Date.UTC(year, month, 15)).find((p) => p.type === 'timeZoneName');
    return offsetIn(value) ?? '0';
  });
  return [...new Set(offsets)];
}
function offsetIn(text) {
  const [, sign, hours, minutes] = /GMT([+-])(\d\d):?(\d\d)/.exec(text) ?? [];
  return sign && String((sign === '-' ? -1 : 1) * (Number(hours) * HOUR + Number(minutes)) || 0);
}

// API without its interface -> what an answer of it claims. `Navigator` stands for that of a worker too.
const CLAIMS = {
  'Navigator.userAgent': fromAgent,
  'Navigator.appVersion': (v) => fromAgent(`Mozilla/${v}`),
  'Navigator.platform': (v) => [
    ['platform', exactly(v)],
    ['system', match(SYSTEMS_IN_PLATFORM, v)],
  ],
  'Navigator.vendor': (v) => [['engine', VENDORS[v]]],
  'Navigator.productSub': (v) => [['engine', BUILDS[v]]],
  'Navigator.language': (v) => [['language', exactly(v)]],
  'Navigator.languages': (v) => [
    ['language', exactly(v?.[0])],
    ['languages', Array.isArray(v) ? [v.join(', ')] : undefined],
  ],
  'Navigator.hardwareConcurrency': (v) => [['processors', exactly(v)]],
  'Navigator.deviceMemory': (v) => [['memory', exactly(v)]],
  'Navigator.maxTouchPoints': (v) => [['touch points', exactly(v)]],
  'NavigatorUAData.platform': (v) => [['system', exactly(v)]],
  'NavigatorUAData.mobile': (v) => [['mobile', exactly(v)]],
  'NavigatorUAData.brands': (v) => (Array.isArray(v) ? fromBrands(v) : []),
  // What its promise became. The call itself only gave the promise.
  'NavigatorUAData.getHighEntropyValues': (v) => [
    ['system', exactly(v?.platform)],
    ['mobile', exactly(v?.mobile)],
    ['architecture', exactly(v?.architecture)],
    ...fromBrands(Array.isArray(v?.brands) ? v.brands : []),
    ...fromBrands(Array.isArray(v?.fullVersionList) ? v.fullVersionList : []),
    ['browser version', major(v?.uaFullVersion)],
  ],
  'Screen.colorDepth': (v) => [['colour depth', exactly(v)]],
  'Screen.pixelDepth': (v) => [['colour depth', exactly(v)]],
  'Date.getTimezoneOffset': (v) => [['offset', Number.isFinite(v) ? [String(-v || 0)] : undefined]],
  'Date.toString': (v) => [['offset', exactly(offsetIn(String(v)))]],
  'Intl.DateTimeFormat.resolvedOptions': (v, { at }) => [
    ['time zone', v?.timeZone && offsetsOf(v.timeZone, at)],
    ['language of formats', exactly(v?.locale)],
  ],
  'WebGLRenderingContext.getParameter': (v, { args }) =>
    args?.[0] === RENDERER
      ? [
          ['GPU', exactly(v)],
          ['system', match(SYSTEMS_IN_GPU, String(v))],
        ]
      : args?.[0] === GPU_VENDOR
        ? [['GPU vendor', exactly(v)]]
        : [],
};
const HEADERS = {
  'user-agent': fromAgent,
  'accept-language': (v) => [
    ['language', exactly(languagesIn(v)[0])],
    ['languages', [languagesIn(v).join(', ')]],
  ],
  'sec-ch-ua': (v) => fromBrands(brandsIn(v)),
  'sec-ch-ua-platform': (v) => [['system', exactly(v.replaceAll('"', ''))]],
  'sec-ch-ua-arch': (v) => [['architecture', exactly(v.replaceAll('"', ''))]],
  'sec-ch-ua-mobile': (v) => [['mobile', [String(v === '?1')]]],
};
// Answers can differ here for an honest reason, so these only say where to look.
// Measured with test/told-by-context.test.js and the same page in plain Brave.
const BY_SITE =
  'Brave makes this number up for each site. The page, its frames and their workers get that of the site in the ' +
  'address bar, but a shared or service worker gets that of its own site. Plain Brave does this too.';
const WEAK = {
  processors: BY_SITE,
  memory: BY_SITE,
  languages: 'A browser can send a shorter list in the header than it shows to a page.',
  'language of formats': 'A page can ask for formats in another language than that of the browser.',
};
// Numbers of which the first can never be larger than the second.
const LIMITS = [
  ['Screen.availWidth', 'Screen.width'],
  ['Screen.availHeight', 'Screen.height'],
];
const GROUPS = new Set(
  'Browser and device,Screen and window,Time zone and language,WebGL and GPU,Fonts,Audio'.split(','),
);
function valueOf(kept, kind) {
  if (kind === 'boolean') return Boolean(kept);
  if (kind !== 'json' || typeof kept !== 'string') return kept;
  try {
    return JSON.parse(kept);
  } catch {
    return kept; // It was cut
  }
}
const headerOf = (list, wanted) => list.find(([name]) => name.toLowerCase() === wanted)?.[1];
const plainName = (name) => name.replace(/^Worker(?=Navigator)/, '').replace(/^WebGL2/, 'WebGL');

const isIdentity = (item) =>
  item.kind === 'take' && item.how !== 'set' && GROUPS.has(item.group) && !item.name.startsWith('listener for ');
const isNothing = (value) =>
  value === undefined || (value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length);

// What one event told: [{ api, value, args, claims }].
function toldBy(session, item) {
  if (item.kind === 'send') {
    const values = Object.keys(HEADERS).map((name) => [name, item.sentHeaders && headerOf(item.sentHeaders, name)]);
    return values.filter(([, v]) => v).map(([api, value]) => ({ api, value, claims: HEADERS[api](value) }));
  }
  if (!isIdentity(item)) return [];
  const raw = session.raws.get(item.id);
  const value = raw && valueOf(raw.value, raw.kind);
  if (isNothing(value)) return []; // An object of the browser, or a value that was not kept
  return [{ api: item.name, value, args: item.args, claims: CLAIMS[plainName(item.name)]?.(value, item) ?? [] }];
}
const whereOf = (item) => (item.kind === 'send' ? 'request header' : item.worker ? `worker ${item.worker}` : 'page');

// Every identity value: { api, value, args, where, page, id, times, claims: [[topic, meanings]] }. The same answer of
// the same API in the same place is one.
function answersIn(session, page) {
  const all = new Map();
  for (const item of session.items) {
    if (item.world || item.own || (page !== undefined && item.page !== page)) continue;
    const where = whereOf(item);
    const times = item.kind === 'send' ? 1 : callsOf(item);
    for (const told of toldBy(session, item)) {
      const key = JSON.stringify([told.api, told.args, told.value, where, item.page]);
      const known = all.get(key);
      const claims = told.claims.filter(([, meanings]) => meanings?.length);
      if (known) known.times += times;
      else all.set(key, { ...told, claims, where, page: item.page, id: item.id, times });
    }
  }
  return [...all.values()];
}

function between(answers, topic) {
  const claims = answers.flatMap((a) => a.claims.filter(([t]) => t === topic).map(([, can]) => ({ answer: a, can })));
  if (claims.length < 2) return null;
  const left = claims.reduce((all, { can }) => all.filter((m) => can.includes(m)), claims[0].can);
  if (left.length) return null;
  const sides = Map.groupBy(claims, ({ can }) => can.join(' or '));
  return {
    topic,
    sure: !(topic in WEAK),
    why: WEAK[topic],
    sides: [...sides].map(([says, list]) => ({ says, answers: list.map(({ answer }) => answer) })),
  };
}
// An offset belongs to the date that was asked, so two of them can differ. Each has to be one of the zone.
function zones(answers) {
  const of = (topic) => answers.filter((a) => a.claims.some(([t]) => t === topic));
  const can = (a, topic) => a.claims.find(([t]) => t === topic)[1];
  const named = between(answers, 'time zone');
  const known = new Set(of('time zone').flatMap((a) => can(a, 'time zone')));
  const strange = of('offset').filter((a) => !can(a, 'offset').some((n) => known.has(n)));
  if (!known.size || !strange.length) return named;
  const says = (list) => list.map((n) => `${n} minutes`).join(' or ');
  const others = [...Map.groupBy(strange, (a) => says(can(a, 'offset')))].map(([said, list]) => ({ says: said, answers: list })); // prettier-ignore
  return {
    topic: 'time zone',
    sure: false,
    why: 'The offset can be that of a date in another year, when the zone had other rules.',
    sides: [{ says: says([...known]), answers: of('time zone') }, ...others],
  };
}
function beyond(answers, [small, large]) {
  const of = (api) => answers.filter((a) => a.api === api && Number.isFinite(a.value));
  const [parts, wholes] = [of(small), of(large)];
  if (!parts.length || !wholes.length) return null;
  const most = Math.max(...wholes.map((a) => a.value)); // A window can move to another screen
  const over = parts.filter((a) => a.value > most);
  if (!over.length) return null;
  return {
    topic: 'screen',
    sure: true,
    why: `${small} can never be larger than ${large}.`,
    sides: [
      { says: `more than ${most}`, answers: over },
      { says: `${most} at most`, answers: wholes },
    ],
  };
}

/**
 * { answers, topics, contradictions } of a session, or of one of its pages.
 * - `answers`: every value about the computer or the browser that a page or a server was told.
 * - `topics`: what at least two different places were asked about: { topic, asked }, so that no contradiction in one
 *   of them means something.
 * - `contradictions`: { topic, sure, why, sides: [{ says, answers }] }.
 */
export function identityOf(session, page) {
  const answers = answersIn(session, page);
  const asked = new Map();
  for (const a of answers)
    for (const [claimed] of a.claims) {
      const topic = claimed === 'offset' ? 'time zone' : claimed;
      asked.set(topic, (asked.get(topic) ?? new Set()).add(`${a.api} ${a.where}`));
    }
  const compared = [...asked].filter(([, places]) => places.size > 1);
  const contradictions = [
    ...[...asked.keys()].filter((t) => t !== 'offset' && t !== 'time zone').map((topic) => between(answers, topic)),
    zones(answers),
    ...LIMITS.map((pair) => beyond(answers, pair)),
  ].filter(Boolean);
  return {
    answers,
    topics: compared.map(([topic, places]) => ({ topic, asked: places.size })),
    contradictions: contradictions.sort((a, b) => b.sure - a.sure),
  };
}
