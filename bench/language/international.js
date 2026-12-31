// Intl and Temporal, with a small example of each function in the form of functions.js. Names of months and countries
// come from the ICU data of whoever runs an example, so the browser and Node can word a text in two ways. That is no
// fault of C1 and has to be told apart from one. Node has no Intl.v8BreakIterator, so that has no example.
const stepped = (code) => `(() => { ${code} })()`;
const DIGITS = [[1], [2], [5], [7]];

const TAGGED = [['de-DE'], ['en-US'], ['fr-CA'], ['ja-JP']];
const WHEN = [[0, 'en-US'], [864e5, 'de-DE'], [1e12, 'fr-FR'], [123456789, 'ja-JP']]; // prettier-ignore
const AMOUNTS = [[1234.5, 'en-US'], [0.25, 'de-DE'], [-98765, 'fr-FR'], [7, 'ja-JP']]; // prettier-ignore
const joined = (code) => `${code}.map((o) => o.value).join("|")`;
// Of each class: how one is made, what is given to it, and [function, call on it].
const formats = [
  [
    'DateTimeFormat',
    'new Intl.DateTimeFormat(y, { timeZone: "UTC" })',
    WHEN,
    [
      ['formatToParts', joined('.formatToParts(x)')],
      ['get format', '.format(x)'],
      ['formatRange', '.formatRange(x, x + 1e9)'],
      ['formatRangeToParts', joined('.formatRangeToParts(x, x + 1e9)')],
    ],
  ],
  [
    'NumberFormat',
    'new Intl.NumberFormat(y)',
    AMOUNTS,
    [
      ['formatToParts', joined('.formatToParts(x)')],
      ['get format', '.format(x)'],
      ['formatRange', '.formatRange(x, x + 9)'],
      ['formatRangeToParts', joined('.formatRangeToParts(x, x + 9)')],
    ],
  ],
  [
    'PluralRules',
    'new Intl.PluralRules(y)',
    [
      [1, 'en'],
      [2, 'ar'],
      [0, 'fr'],
      [5, 'de'],
    ],
    [
      ['select', '.select(x)'],
      ['selectRange', '.selectRange(x, x + 1)'],
    ],
  ],
  [
    'RelativeTimeFormat',
    'new Intl.RelativeTimeFormat(y)',
    AMOUNTS,
    [
      ['format', '.format(x, "day")'],
      ['formatToParts', joined('.formatToParts(x, "hour")')],
    ],
  ],
  [
    'ListFormat',
    'new Intl.ListFormat(y)',
    [
      [['a', 'b'], 'en'],
      [['c', 'd', 'e'], 'de'],
      [['f'], 'fr'],
      [['g', 'h'], 'es'],
    ],
    [
      ['format', '.format(x)'],
      ['formatToParts', joined('.formatToParts(x)')],
    ],
  ],
  [
    'DisplayNames',
    'new Intl.DisplayNames(y, { type: "region" })',
    [
      ['US', 'en'],
      ['DE', 'de'],
      ['FR', 'es'],
      ['JP', 'fr'],
    ],
    [['of', '.of(x)']],
  ],
  [
    'Segmenter',
    'new Intl.Segmenter(y, { granularity: "word" })',
    [
      ['a b', 'en'],
      ['cd ef', 'de'],
      ['g', 'fr'],
      ['h-i j', 'es'],
    ],
    [['segment', undefined]],
  ],
  [
    'DurationFormat',
    'new Intl.DurationFormat(y)',
    AMOUNTS.map(([, tag], n) => [n * 3 + 1, tag]),
    [
      ['format', '.format({ hours: x })'],
      ['formatToParts', joined('.formatToParts({ hours: x })')],
    ],
  ],
  [
    'Collator',
    'new Intl.Collator(y)',
    [
      ['\u00e4', 'de'],
      ['b', 'sv'],
      ['a', 'en'],
      ['z', 'fr'],
    ],
    [['get compare', '.compare(x, "a")']],
  ],
].flatMap(([name, made, inputs, calls]) => {
  const of = `Intl.${name}`;
  const how = made.replace('(y', '(x');
  const isKind = name === 'DisplayNames';
  return [
    [of, `${how}.resolvedOptions().locale`, ...TAGGED],
    [`${of}.prototype.resolvedOptions`, `${how}.resolvedOptions().locale`, ...TAGGED],
    [`${of}.supportedLocalesOf`, `${of}.supportedLocalesOf([x, "xx"])`, ...TAGGED],
    ...calls.map(([call, code = '']) => {
      const [kind, own] = call.startsWith('get ') ? ['get ', call.slice(4)] : ['', call];
      const whole = name === 'Segmenter' ? `[...${made}.segment(x)].map((o) => o.segment)` : `${made}${code}`;
      return [`${kind}${of}.prototype.${own}`, whole, ...inputs];
    }),
  ].filter(([, code]) => code || isKind);
});

const LOCALES = [['de-DE-u-ca-gregory-nu-latn'], ['en-US-u-hc-h12-kf-upper'], ['zh-Hant-TW-u-co-stroke-kn'], ['sl-rozaj-u-fw-mon']]; // prettier-ignore
const locale = [
  ['Intl.getCanonicalLocales', 'Intl.getCanonicalLocales(x)', ['EN-us'], ['de-de'], ['FR'], ['zh-hant']],
  ['Intl.supportedValuesOf', 'Intl.supportedValuesOf(x).length > 20', ['currency'], ['unit'], ['calendar'], ['timeZone']], // prettier-ignore
  ['Intl.Locale', 'new Intl.Locale(x).toString()', ...LOCALES],
  ['Intl.Locale.prototype.toString', 'new Intl.Locale(x, { calendar: "buddhist" }).toString()', ...LOCALES],
  ...['maximize', 'minimize'].map((name) => [`Intl.Locale.prototype.${name}`, `new Intl.Locale(x).${name}().baseName`, ...LOCALES]), // prettier-ignore
  // Node has no Intl.Locale.prototype.variants yet.
  ...'language script region baseName calendar caseFirst collation firstDayOfWeek hourCycle numeric numberingSystem'
    .split(' ')
    .map((name) => [`get Intl.Locale.prototype.${name}`, `[String(new Intl.Locale(x).${name}), x]`, ...LOCALES]),
  ...'getCalendars getCollations getHourCycles getNumberingSystems getTimeZones'
    .split(' ')
    .map((name) => [`Intl.Locale.prototype.${name}`, `[String(new Intl.Locale(x).${name}()?.[0]), x]`, ...LOCALES]),
  ['Intl.Locale.prototype.getTextInfo', 'new Intl.Locale(x).getTextInfo().direction', ['en'], ['ar'], ['he'], ['de']],
  ['Intl.Locale.prototype.getWeekInfo', 'new Intl.Locale(x).getWeekInfo().firstDay', ['en-US'], ['de-DE'], ['ar-EG'], ['fr-FR']], // prettier-ignore
];

// Of each class of Temporal: texts of one, a duration to add, a unit, and [function, call on it] or only the name of a
// value that it holds. `$` stands for the class.
const DATED = 'calendarId year month monthCode day dayOfWeek dayOfYear weekOfYear yearOfWeek daysInWeek daysInMonth daysInYear monthsInYear inLeapYear era eraYear'; // prettier-ignore
const TIMED = 'hour minute second millisecond microsecond nanosecond';
const [DATES, CLOCKS] = [
  ['2024-02-29', '2023-11-05', '2020-12-31', '1999-01-01'],
  ['01:02:03.004005006', '13:14:15.161718192', '23:59:59.999999999', '08:09:10.000001002'],
];
const both = DATES.map((date, n) => `${date}T${CLOCKS[n]}`);
const temporal = [
  [
    'PlainDate',
    DATES,
    DATED,
    '{ days: y }',
    {
      with: '{ day: y }',
      withCalendar: '"buddhist"',
      toPlainDateTime: '"10:11"',
      toZonedDateTime: '"UTC"',
      toPlainYearMonth: '',
      toPlainMonthDay: '',
    },
  ],
  ['PlainTime', CLOCKS, TIMED, '{ minutes: y }', { with: '{ hour: y }', round: '"minute"' }],
  [
    'PlainDateTime',
    both,
    `${DATED} ${TIMED}`,
    '{ hours: y }',
    {
      with: '{ hour: y }',
      withCalendar: '"buddhist"',
      withPlainTime: '"10:11"',
      round: '"hour"',
      toZonedDateTime: '"UTC"',
      toPlainDate: '',
      toPlainTime: '',
    },
  ],
  [
    'ZonedDateTime',
    both.map((text) => `${text}+01:00[Europe/Berlin]`),
    `${DATED} ${TIMED} timeZoneId epochMilliseconds epochNanoseconds hoursInDay offsetNanoseconds offset`,
    '{ hours: y }',
    {
      with: '{ hour: y }',
      withCalendar: '"buddhist"',
      withPlainTime: '"10:11"',
      withTimeZone: '"Asia/Tokyo"',
      round: '"hour"',
      startOfDay: '',
      getTimeZoneTransition: '"next"',
      toInstant: '',
      toPlainDate: '',
      toPlainTime: '',
      toPlainDateTime: '',
    },
  ],
  [
    'Duration',
    ['P1DT2H', 'PT3M4.005006007S', '-P3DT1H', 'PT0S'],
    'years months weeks days hours minutes seconds milliseconds microseconds nanoseconds sign blank',
    '{ hours: 2 * y }',
    {
      with: '{ hours: x.startsWith("-") ? -y : y }',
      negated: '',
      abs: '',
      round: '{ largestUnit: "minutes", relativeTo: "2024-01-01" }',
      total: '{ unit: "minutes", relativeTo: "2024-01-01" }',
    },
  ],
  [
    'Instant',
    both.map((text) => `${text}Z`),
    'epochMilliseconds epochNanoseconds',
    '{ hours: y }',
    { round: '"hour"', toZonedDateTimeISO: '"UTC"' },
  ],
  [
    'PlainYearMonth',
    DATES.map((text) => text.slice(0, 7)),
    'calendarId era eraYear year month monthCode daysInYear daysInMonth monthsInYear inLeapYear',
    '{ months: y }',
    { with: '{ month: y }', toPlainDate: '{ day: y }' },
  ],
  [
    'PlainMonthDay',
    DATES.map((text) => text.slice(5)),
    'calendarId monthCode day',
    '',
    { with: '{ day: y }', toPlainDate: '{ year: 2000 + y }' },
  ],
].flatMap(([name, texts, held, more, calls]) => {
  const of = `Temporal.${name}`;
  const one = `${of}.from(x)`;
  const inputs = texts.map((text, n) => [text, n + 1]);
  const isDuration = name === 'Duration';
  const older = JSON.stringify(texts[2]);
  const spoken = { Instant: '"en", { timeZone: "UTC" }', PlainYearMonth: '"en-u-ca-iso8601"', PlainMonthDay: '"en-u-ca-iso8601"' }[name] ?? '"en"'; // prettier-ignore
  const parts = { PlainYearMonth: '2000 + y, 5', PlainMonthDay: '5, y', PlainDate: '2000 + y, 5, 6', PlainDateTime: '2000 + y, 5, 6', PlainTime: 'y, 5', ZonedDateTime: 'BigInt(y), "UTC"', Duration: 'y, 5', Instant: 'BigInt(y)' }; // prettier-ignore
  const compared = isDuration ? ', { relativeTo: "2024-01-01" }' : '';
  const added = more && ['add', 'subtract'].map((call) => [`${of}.prototype.${call}`, `${one}.${call}(${more}).toString()`]); // prettier-ignore
  const between = more && !isDuration ? ['until', 'since'].map((call) => [`${of}.prototype.${call}`, `${one}.${call}(${older}).toString()`]) : []; // prettier-ignore
  return [
    [of, `new ${of}(${parts[name]}).toString()`],
    [`${of}.from`, `${one}.toString()`],
    ...(name === 'PlainMonthDay' ? [] : [[`${of}.compare`, `${of}.compare(x, ${older}${compared}) + y`]]),
    ...held.split(' ').map((own) => [`get ${of}.prototype.${own}`, `[String(${one}.${own}), y]`]),
    ...(added || []),
    ...between,
    ...(isDuration ? [] : [[`${of}.prototype.equals`, `[${one}.equals(${older}), y]`]]),
    ...Object.entries(calls).map(([call, given]) => [
      `${of}.prototype.${call}`,
      `[String(${one}.${call}(${given})), y]`,
    ]),
    [`${of}.prototype.toString`, `${one}.toString() + y`],
    [`${of}.prototype.toJSON`, `${one}.toJSON() + y`],
    [`${of}.prototype.toLocaleString`, `[${one}.toLocaleString(${spoken}), y]`],
    [`${of}.prototype.valueOf`, stepped(`try { ${one}.valueOf(); } catch (e) { return e.name + y; }`)],
  ].map((example) => [...example, ...inputs]);
});
const instants = [
  ['Temporal.Instant.fromEpochMilliseconds', 'Temporal.Instant.fromEpochMilliseconds(x).toString()', ...WHEN.map(([when]) => [when])], // prettier-ignore
  ['Temporal.Instant.fromEpochNanoseconds', 'Temporal.Instant.fromEpochNanoseconds(BigInt(x)).toString()', ...WHEN.map(([when]) => [when])], // prettier-ignore
  // What the clock says is another value each time. Whether it is later than the input is not.
  ['Temporal.Now.instant', 'Temporal.Now.instant().epochMilliseconds > x', [5], [6], [1e15], [7]],
  ['Temporal.Now.timeZoneId', '[typeof Temporal.Now.timeZoneId(), x]', ...DIGITS],
  ...['plainDateTimeISO', 'zonedDateTimeISO', 'plainDateISO'].map((name) => [`Temporal.Now.${name}`, `Temporal.Now.${name}("UTC").year > x`, [5], [6], [9999], [7]]), // prettier-ignore
  ['Temporal.Now.plainTimeISO', 'Temporal.Now.plainTimeISO("UTC").hour > x', [-5], [-6], [25], [-7]],
];

export const INTERNATIONAL = [...formats, ...locale, ...temporal, ...instants];
