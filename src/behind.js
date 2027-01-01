// What a site runs on, as far as its answers say: delivery network, hosting, server, framework, protection. Every row
// has the header, cookie name or path that says so. Only from the recording; nothing is asked of the site.
import { cookiesSent } from './cookie-lines.js';
import { errorOf } from './names.js';

export const KINDS = ['Protection', 'Delivery', 'Hosting', 'Server', 'Framework'];

// [kind, name, header, value]. Without a value the header alone says it. A name `$` is the value itself.
const HEADERS = [
  ['Protection', 'DataDome', /^x-datadome/],
  ['Protection', 'Kasada', /^x-kpsdk-/],
  ['Protection', 'Imperva', /^x-iinfo$/],
  ['Protection', 'Imperva', /^x-cdn$/, /^(Imperva|Incapsula)$/i],
  ['Protection', 'Sucuri', /^x-sucuri-id$/],
  ['Protection', 'Cloudflare challenge', /^cf-mitigated$/, /^challenge$/],
  ['Protection', 'AWS WAF', /^x-amzn-waf-action$/],
  ['Delivery', 'Cloudflare', /^(cf-ray|cf-cache-status)$/],
  ['Delivery', 'Cloudflare', /^server$/, /^cloudflare$/],
  ['Delivery', 'Amazon CloudFront', /^x-amz-cf-(id|pop)$/],
  ['Delivery', 'Fastly', /^x-fastly-request-id$/],
  ['Delivery', 'Fastly', /^x-served-by$/, /^cache-[a-z]/],
  ['Delivery', 'Akamai', /^(akamai-grn|x-akamai-.*)$/],
  ['Delivery', 'Akamai', /^server$/, /^Akamai/],
  ['Delivery', 'Azure Front Door', /^x-azure-ref$/],
  ['Delivery', 'Bunny', /^server$/, /^BunnyCDN/],
  ['Hosting', 'Vercel', /^x-vercel-id$/],
  ['Hosting', 'Netlify', /^x-nf-request-id$/],
  ['Hosting', 'GitHub Pages', /^x-github-request-id$/],
  ['Hosting', 'Fly.io', /^fly-request-id$/],
  ['Hosting', 'Amazon S3', /^server$/, /^AmazonS3$/],
  ['Hosting', 'Google Cloud Storage', /^x-goog-generation$/],
  ['Hosting', 'Google Cloud', /^server$/, /^Google Frontend$/],
  ['Hosting', 'Azure Storage', /^x-ms-blob-type$/],
  ['Hosting', 'Shopify', /^(x-shopid|x-shopify-stage)$/],
  ['Hosting', 'Wix', /^x-wix-request-id$/],
  ['Framework', 'Next.js', /^x-nextjs-/],
  ['Framework', 'Drupal', /^x-drupal-/],
  ['Framework', 'WordPress', /^link$/, /wp-json|api\.w\.org/],
  ['Framework', 'ASP.NET', /^x-aspnet(mvc)?-version$/],
  ['Framework', '$', /^(x-powered-by|x-generator)$/, /./],
  ['Server', '$', /^server$/, /^(nginx|openresty|apache|litespeed|microsoft-iis|caddy|envoy|gunicorn|kestrel|cowboy|uvicorn|jetty|tengine)/i],
]; // prettier-ignore
// [kind, name, cookie]. `?` at the end: other software uses this name as well.
const COOKIES = [
  ['Protection', 'Cloudflare Bot Management', /^__cf_bm$/],
  ['Protection', 'Cloudflare challenge', /^cf_clearance$/],
  ['Protection', 'Akamai Bot Manager', /^(_abck|bm_sz|bm_sv|ak_bmsc)$/],
  ['Protection', 'DataDome', /^datadome$/],
  ['Protection', 'HUMAN (PerimeterX)', /^(_px\d?|_pxhd|_pxvid)$/],
  ['Protection', 'Kasada', /^KP_UIDz(-ssn)?$/],
  ['Protection', 'Imperva', /^(visid_incap_\d+|incap_ses_[\d_]+|nlbi_[\d_]+|reese84|___utmvc)$/],
  ['Protection', 'AWS WAF', /^aws-waf-token$/],
  ['Protection', 'reCAPTCHA', /^_GRECAPTCHA$/],
  ['Delivery', 'AWS load balancer', /^AWSALB(CORS|APP-\d+)?$/],
  ['Delivery', 'F5 BIG-IP', /^BIGipServer/],
  ['Framework', 'PHP', /^PHPSESSID$/],
  ['Framework', 'Java', /^JSESSIONID$/],
  ['Framework', 'ASP.NET', /^(ASP\.NET_SessionId|\.AspNetCore\..+)$/],
  ['Framework', 'Laravel', /^laravel_session$/],
  ['Framework', 'Express ?', /^connect\.sid$/],
  ['Framework', 'Django ?', /^csrftoken$/],
  ['Framework', 'WordPress', /^wordpress_/],
  ['Hosting', 'Shopify', /^_shopify_/],
];
// [kind, name, host and path]
const PATHS = [
  ['Protection', 'Cloudflare challenge', /\/cdn-cgi\/challenge-platform\//],
  ['Protection', 'Cloudflare Turnstile', /^challenges\.cloudflare\.com\/turnstile\//],
  ['Protection', 'Akamai Bot Manager', /\/akam\/\d+\//],
  ['Protection', 'DataDome', /^([\w-]+\.)*(datadome\.co|captcha-delivery\.com)\//],
  ['Protection', 'HUMAN (PerimeterX)', /^([\w-]+\.)*px-(cdn|cloud|client)\.net\//],
  ['Protection', 'Kasada', /\/149e9513-01fa-4fb0-aad4-566afd725d1b\//],
  ['Protection', 'hCaptcha', /^([\w-]+\.)*hcaptcha\.com\//],
  ['Protection', 'reCAPTCHA', /^www\.(google\.com|gstatic\.com|recaptcha\.net)\/recaptcha\//],
  ['Protection', 'Arkose Labs', /^([\w-]+\.)*(arkoselabs|funcaptcha)\.com\//],
  ['Framework', 'Next.js', /\/_next\/(static|data|image)\b/],
  ['Framework', 'Nuxt', /\/_nuxt\//],
  ['Framework', 'Astro', /\/_astro\//],
  ['Framework', 'SvelteKit', /\/_app\/immutable\//],
  ['Framework', 'WordPress', /\/wp-(content|includes|json)\//],
  ['Hosting', 'Netlify', /\/\.netlify\//],
];

const LONGEST = 120;
const short = (text) => (text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text);
const setIn = (headers) => headers.filter(([k]) => /^set-cookie$/i.test(k)).map(([, v]) => v.split('=', 1)[0].trim());

// What one request says: [{ kind, name, because }]
function signsIn({ url, headers = [], sentHeaders = [] }) {
  const { host, pathname } = new URL(url);
  const out = [];
  for (const [kind, name, header, value] of HEADERS) {
    for (const [k, v] of headers) {
      if (!header.test(k.toLowerCase()) || (value && !value.test(v))) continue;
      out.push({ kind, name: name === '$' ? short(v) : name, because: `${k.toLowerCase()}: ${short(v)}` });
    }
  }
  const cookies = new Set([...setIn(headers), ...cookiesSent(sentHeaders).map(([name]) => name)]);
  for (const [kind, name, cookie] of COOKIES)
    for (const c of cookies) if (cookie.test(c)) out.push({ kind, name, because: `cookie ${c}` });
  for (const [kind, name, path] of PATHS)
    if (path.test(`${host}${pathname}`)) out.push({ kind, name, because: `path ${short(`${host}${pathname}`)}` });
  return out.map((s) => ({ ...s, host }));
}

const isWeb = (item) => item.kind === 'send' && /^https?:/.test(item.url) && URL.canParse(item.url);

/**
 * One row for each thing and host: [{ kind, name, host, id, n, because: [text] }], `id` the first request that says it
 * and `n` how many do.
 */
export function behindOf(items) {
  const rows = new Map();
  for (const item of items.filter(isWeb)) {
    const seen = new Set(); // Several signs of one request count once
    for (const { kind, name, host, because } of signsIn(item)) {
      const key = `${kind} ${name} ${host}`;
      if (!rows.has(key)) rows.set(key, { kind, name, host, id: item.id, n: 0, because: [] });
      const row = rows.get(key);
      if (!seen.has(key)) row.n++;
      seen.add(key);
      const what = because.split(/[: ]/, 2).join(' ');
      if (!row.because.some((b) => b.split(/[: ]/, 2).join(' ') === what)) row.because.push(because);
    }
  }
  return [...rows.values()].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.n - a.n);
}

// A part of a path that is another one each time: a number, a UUID, a digest.
const isId = (part) => /^\d+$/.test(part) || /^[0-9a-f-]{16,}$/i.test(part) || (part.length > 20 && /\d/.test(part));
const isData = ({ headers = [], url }) =>
  headers.some(([k, v]) => /^content-type$/i.test(k) && /[/+](x-ndjson|json|grpc-web|protobuf)/i.test(v)) ||
  /\/(api|graphql|rest|rpc)(\/|$)/.test(new URL(url).pathname);

/** The addresses that answer with data: [{ method, host, route, id, n, status: [codes and errors] }], ids as `*`. */
export function routesOf(items) {
  const rows = new Map();
  for (const item of items.filter(isWeb).filter(isData)) {
    const { host, pathname } = new URL(item.url);
    const route = pathname.split('/').map((p) => (isId(p) ? '*' : p)).join('/'); // prettier-ignore
    const key = `${item.method} ${host}${route}`;
    if (!rows.has(key)) rows.set(key, { method: item.method, host, route, id: item.id, n: 0, status: [] });
    const row = rows.get(key);
    row.n++;
    for (const came of [item.status, errorOf(item)?.name])
      if (came && !row.status.includes(came)) row.status.push(came);
  }
  return [...rows.values()].sort((a, b) => b.n - a.n);
}
