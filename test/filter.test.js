// The filter field and what the page puts on the clipboard. Both run without a browser.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { asCurl, asFetch, dump } = await pageModule('copy.js');
const { filterOf, insideOf, isCounted, only, termsOf } = await pageModule('filter.js');
const { spot } = await pageModule('format.js');
const { setGiven } = await pageModule('names.js');

const who = { url: 'https://cdn.example/a/chunk.js', script: 54, line: 1, column: 246220, fn: 'apply' };
const items = [
  {
    id: 1,
    at: 1000,
    pid: 6,
    kind: 'take',
    how: 'called',
    name: 'WebGLRenderingContext.getParameter',
    args: ['37446'],
    value: '"ANGLE (NVIDIA)"',
    group: 'WebGL and GPU',
    count: 3,
    who,
  },
  {
    id: 2,
    at: 1500,
    pid: 6,
    kind: 'send',
    method: 'POST',
    url: 'https://collect.example/v1?x=1',
    sent: 12000,
    received: 300,
    status: 403,
    took: 80,
    holds: 'JSON',
    who,
  },
  {
    id: 3,
    at: 4000,
    pid: 9,
    kind: 'send',
    method: 'GET',
    url: 'https://shop.example/font.woff2',
    sent: 0,
    received: 48000,
    status: 200,
    took: 9,
    holds: 'font',
  },
  {
    id: 4,
    at: 4100,
    pid: 9,
    kind: 'store',
    by: 'script',
    api: 'document.cookie',
    name: 'sid',
    domain: 'shop.example',
    size: 20,
    count: 1,
    who: { url: '', script: 70, line: 2, column: 5, fn: '' },
  },
];
const ids = (query) => items.filter((i) => filterOf(query)(i, 1000)).map((i) => i.id);

test('a filter takes words, fields, numbers, patterns and exclusions', () => {
  for (const [query, expected] of Object.entries({
    '': [1, 2, 3, 4],
    webgl: [1],
    'example get': [1, 3],
    'host:collect': [2],
    'host:collect -status:4xx': [],
    'status:4xx': [2],
    'status:200': [3],
    'status:200,4xx': [2, 3],
    'status:200,abc': [1, 2, 3, 4],
    'status:none': [],
    'error:*': [],
    'down:>10k': [3],
    'up:>=12k': [2],
    'took:<10': [3],
    'script:54': [1, 2],
    'script:chunk': [1, 2],
    'fn:apply -kind:take': [2],
    't:>=3000': [3, 4],
    'cat:"webgl and"': [1],
    '-type:font kind:send': [2],
    '/get(Parameter|Extension)/': [1],
    'value:nvidia': [1],
    'args:37446': [1],
    'op:post': [2],
    'kind:': [1, 2, 3, 4],
    'https://shop': [3],
    VM70: [4],
    '/WebGL and/': [1],
    '/webgl and gpu$/ /angle \\(/': [1],
    '-/webgl and/ kind:send': [2, 3],
    '"webgl and"': [1],
    '-"webgl and"': [2, 3, 4],
    '"webgl and': [1],
    'cat:"webgl and': [1],
    '"kind:send"': [],
    '/v1 /font': [],
    '/font.woff2': [3],
    // What cannot be understood leaves everything as it is.
    'status:abc': [1, 2, 3, 4],
    '/[/': [1, 2, 3, 4],
    '/[/ kind:store': [4],
  }))
    assert.deepEqual(ids(query), expected, query);
  assert.equal(only('cat', 'WebGL and GPU'), 'cat:"=WebGL and GPU"');
});

test('a function is found by its name in the file and by the one somebody gave it', (t) => {
  t.after(() => setGiven([]));
  items[0].who = { ...who, range: [246000, 246300] };
  assert.deepEqual(ids('fn:readScreen'), []);
  setGiven([{ script: 54, start: 246000, name: 'readScreen' }]);
  for (const query of ['fn:readscreen', 'fn:=readScreen', 'func:readscreen', 'readscreen'])
    assert.deepEqual(ids(query), [1], query);
  assert.deepEqual(ids('fn:=apply'), [1, 2], 'the name in the file still counts');
  items[0].who = who;
});

test('a filter says which of its words it does not understand', () => {
  const said = (query) => termsOf(query).map((t) => [t.text, t.problem]);
  assert.deepEqual(said('kind:send status:abc'), [
    ['kind:send', undefined],
    ['status:abc', 'status: takes a number such as 200, 4xx or >10k'],
  ]);
  const [[text, problem], ...rest] = said('/a (b/ x');
  assert.deepEqual([text, rest.length], ['/a (b/', 1]);
  assert.match(problem, /Unterminated group/);
});

test('code is named by file, line and column, or like DevTools when it has no address', () => {
  assert.equal(spot(who), 'chunk.js:1:246220');
  assert.equal(spot(items[3].who), 'VM70:2:5');
});

test(
  'a request becomes a command that survives a hostile address, header or body',
  { skip: spawnSync('bash', ['-c', 'true']).status !== 0 && 'no bash' },
  () => {
    const upload = { text: 'it\'s $(touch x) `y` \\ \n"z"' };
    const curl = asCurl(
      { method: 'POST', url: "https://a.example/?q='$(id)" },
      {
        sentHeaders: [
          ['X-Mine', "a'b"],
          ['Content-Length', '5'],
          [':path', '/'],
        ],
        upload,
      },
    );
    const { stdout, stderr } = spawnSync('bash', ['-s'], {
      input: `curl() { printf '%s\\0' "$@"; }\n${curl}\n`,
      encoding: 'utf8',
    });
    assert.deepEqual(
      stdout.split('\0').slice(0, -1),
      [
        '--globoff',
        "https://a.example/?q='$(id)",
        '-X',
        'POST',
        '-H',
        "X-Mine: a'b",
        '-H',
        'Content-Type:',
        '--compressed',
        '--data-raw',
        upload.text,
      ],
      stderr,
    );
    const raw = asCurl({ method: 'PUT', url: 'https://a.example/' }, { upload: { hex: '00ff27' } });
    assert.match(raw, /^printf '\\x00\\xff\\x27' \| curl/);
    assert.doesNotThrow(
      () =>
        new Function(
          `return async () => { ${asFetch({ method: 'POST', url: 'https://a.example/\'"' }, { sentHeaders: [['a', '`${1}`']], upload })} }`,
        ),
    );
  },
);

test('bytes are shown as offset, hex and text', () => {
  assert.equal(dump('0061736d01000000'), '00000000  00 61 73 6d 01 00 00 00                           |.asm....|');
  assert.equal(dump('41'.repeat(17)).split('\n')[1].slice(0, 12), '00000010  41');
});

test('a field inside of the requests is a word of the filter', () => {
  const [a, b, c] = [
    { inside: { 'sent:$.event.type': 'Move', 'sent:$["a=b"]': '1' } },
    { inside: { 'sent:$.event.type': 'end' } },
    {},
  ];
  const fit = (query) => [a, b, c].map((i) => Number(filterOf(query)(i))).join('');
  assert.deepEqual(insideOf('host:a sent:$.event.type=move -sent:$.event.type got-header:server'), [
    'sent:$.event.type',
    'got-header:server',
  ]);
  assert.deepEqual(
    [fit('sent:$.event.type=move'), fit('sent:$.event.type'), fit('-sent:$.event.type'), fit('sent:$["a=b"]=1')],
    ['100', '110', '001', '100'],
  );
  assert.deepEqual(insideOf('"sent:$.event.type" sent: https://a.example/?q=1'), []);
  assert.deepEqual(insideOf('-got-header:"x-kind=a b"'), ['got-header:x-kind']);
});

// curl reads {a,b} and [1-3] in an address as a list of addresses, unless it is told not to.
test('a copied command keeps braces and brackets of the address', () => {
  const curl = asCurl({ method: 'GET', url: 'https://a.example/?filter={%22a%22:1,%22b%22:2}&ids[0]=1' }, {});
  assert.match(curl, /\s(-g|--globoff)\s/);
});

test('a command made of a body that was cut does not look like a complete one', () => {
  const item = { method: 'POST', url: 'https://a.example/' };
  const [whole, part] = [
    { size: 4, text: 'aaaa' },
    { size: 9000, text: 'aaaa', cut: true },
  ];
  assert.notEqual(asCurl(item, { upload: part }), asCurl(item, { upload: whole }));
  assert.notEqual(asFetch(item, { upload: part }), asFetch(item, { upload: whole }));
});

test('a copied command holds no character that a terminal acts on', () => {
  const item = { method: 'GET', url: 'https://a.example/' };
  const curl = asCurl(item, { sentHeaders: [['x-a', 'a\x1b[201~\x03b\x0f\x9b\x7f']] });
  // eslint-disable-next-line no-control-regex
  assert.doesNotMatch(curl, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  const marks = '\u200b\u200e\u200f\u061c\u2060\ufeff';
  const hidden = /[\u200b-\u200f\u061c\u2060\ufeff]/;
  const details = { sentHeaders: [['x-a', marks]], upload: { text: marks } };
  assert.doesNotMatch(asCurl(item, details), hidden);
  const code = asFetch({ ...item, method: 'POST' }, details);
  assert.doesNotMatch(code, hidden);
  assert.equal(
    new Function('fetch', `return ${code.replace(/^await /, '').replace(/;$/, '')}`)((_, o) => o.body),
    marks,
  );
});

// A shell that gets the line pasted reads a carriage return as a line end, and Git Bash drops it.
test('a copied form with a file keeps its line ends', () => {
  const text = '--X\r\nContent-Disposition: form-data; name="f"; filename="a.txt"\r\n\r\nhi\r\n--X--\r\n';
  assert.doesNotMatch(asCurl({ method: 'POST', url: 'https://a.example/' }, { upload: { text } }), /\r/);
});

test('a copied fetch keeps headers of one name and every character', () => {
  const sentHeaders = [
    ['a', '1'],
    ['a', '2'],
    ['__proto__', 'x\x9b\u202e'],
  ];
  const code = asFetch({ method: 'POST', url: 'https://a.example/' }, { sentHeaders, upload: { text: '\x7f\u2028' } });
  assert.doesNotMatch(code, /[\x7f-\x9f\u2028-\u202e]/);
  const [, options] = new Function('fetch', `return ${code.replace(/^await /, '').replace(/;$/, '')}`)((...all) => all);
  assert.deepEqual([options.headers, options.body], [sentHeaders, '\x7f\u2028']);
});

test('the counter is asked only for what it knows, and a long word is no work', () => {
  for (const query of ['', 'api:canvas', '-api:"a b" pid:1 ', ' world:main  worker:2'])
    assert.ok(isCounted(query), query);
  for (const query of ['canvas', 'api:a x', 'script:3', 'api:"a b']) assert.ok(!isCounted(query), query);
  const began = performance.now();
  assert.ok(!isCounted(`${'api:!'.repeat(28)}a x`));
  assert.ok(performance.now() - began < 200);
});
