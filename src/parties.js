// What a host is for, as far as it is known for certain. The list is short on purpose: names that are well known for
// exactly one use.
// Whatever is not here is called third party. It is never guessed from how a name looks.
import { covers, siteOf } from './sites.js';

export const PARTIES = {
  first: 'First party',
  challenge: 'Challenge / login',
  ads: 'Ads',
  analytics: 'Analytics',
  cdn: 'Content delivery',
  third: 'Third party',
};

// host, or host/path where one host serves several uses. The first match wins.
const KNOWN = {
  challenge: `challenges.cloudflare.com google.com/recaptcha gstatic.com/recaptcha recaptcha.net hcaptcha.com arkoselabs.com
    funcaptcha.com captcha-delivery.com datadome.co perimeterx.net px-cdn.net px-cloud.net px-client.net human-security.com kasada.io
    geetest.com geevisit.com awswaf.com fpjs.io fingerprint.com fptls.com accounts.google.com appleid.apple.com
    login.microsoftonline.com auth0.com okta.com`,
  ads: `doubleclick.net googlesyndication.com googleadservices.com googletagservices.com adservice.google.com 2mdn.net amazon-adsystem.com
    adnxs.com rubiconproject.com pubmatic.com openx.net criteo.com criteo.net casalemedia.com indexww.com btloader.com permutive.app
    permutive.com taboola.com outbrain.com adsrvr.org 3lift.com sharethrough.com bidswitch.net smartadserver.com teads.tv media.net
    33across.com id5-sync.com liadm.com crwdcntrl.net rlcdn.com bluekai.com demdex.net moatads.com adform.net yieldmo.com gumgum.com
    sonobi.com prmutv.co tribalfusion.com ad-delivery.net loopme.me adtrafficquality.google rkdms.com fastclick.net optable.co
    everesttech.net 1rx.io adx.opera.com ups.analytics.yahoo.com dv.tech concert.io ads-twitter.com adsafeprotected.com doubleverify.com`,
  analytics: `google-analytics.com analytics.google.com googletagmanager.com scorecardresearch.com chartbeat.com chartbeat.net
    quantserve.com hotjar.com hotjar.io mixpanel.com segment.com segment.io amplitude.com clarity.ms cloudflareinsights.com nr-data.net
    newrelic.com browser-intake-datadoghq.com sentry.io parsely.com omtrdc.net heap.io fullstory.com sail-horizon.com sail-personalize.com sail-track.com matomo.cloud plausible.io
    connect.facebook.net`,
  cdn: `cdnjs.cloudflare.com jsdelivr.net unpkg.com gstatic.com googleapis.com cloudfront.net akamaized.net fastly.net
    bootstrapcdn.com typekit.net fontawesome.com twimg.com fbcdn.net`,
};
const RULES = Object.entries(KNOWN).flatMap(([party, words]) =>
  words.split(/\s+/).map((word) => [party, ...word.split(/(?=\/)/)]),
);
// Endings under which people register names, where the last two words are not yet a name of their own.
const DOUBLE = /\.(co|com|net|org|gov|edu|ac|gob|or|ne|go)\.[a-z]{2}$/;
const PLACES =
  /(^|\.)(github\.io|pages\.dev|workers\.dev|vercel\.app|netlify\.app|herokuapp\.com|blogspot\.com|web\.app)$/;
function ownerOf(host) {
  const name = host.replace(/:\d+$/, '');
  if (/^[\d.]+$|^\[/.test(name)) return host;
  const deep = DOUBLE.test(name) || PLACES.test(name);
  return name.split('.').slice(deep ? -3 : -2).join('.'); // prettier-ignore
}

// One host can serve several uses. Then the one that says most about it counts.
const TELLING = ['challenge', 'ads', 'analytics', 'first', 'cdn', 'third'];
export const mostTelling = (parties) => TELLING.find((p) => parties.includes(p));

export function partyOf(url, page) {
  const host = siteOf(url);
  if (!host) return undefined;
  const { pathname } = URL.parse(url);
  // Cloudflare serves its challenge from the site's own address.
  if (/^\/cdn-cgi\/(challenge-platform|turnstile)\//.test(pathname)) return 'challenge';
  const known = RULES.find(([, name, path]) => covers([name], host) && (!path || pathname.startsWith(path)));
  const own = page && siteOf(page) && ownerOf(siteOf(page)) === ownerOf(host);
  // A company's own page is first party for its own files, but a challenge stays one.
  if (own && known?.[0] !== 'challenge') return 'first';
  return known?.[0] ?? 'third';
}
