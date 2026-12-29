// The web pages of a recording and what they did themselves, without extensions and the browser's own requests.
export const webPages = (opened) =>
  opened.pages.map((p, n) => ({ ...p, number: n + 1 })).filter((p) => /^(https?|file):/.test(p.url));

// Of the browser itself or an extension: chrome://, brave://, devtools://, chrome-extension://
const isInside = (url) => /^(chrome|brave|devtools|chrome-(untrusted|extension)):/.test(url ?? '');
const NOT_KNOWN = 'of no known page, mostly of workers. Without a page they are here too';

/**
 * What the chosen page did, or all pages: { web, chosen, items, scripts, totals, leftOut, leftOutScripts }. What the
 * recording gives to no page belongs to all pages. For one page it is left out, and the last two say so in an answer.
 */
export function choosePages(opened, page) {
  const web = webPages(opened);
  const chosen = page === undefined ? web : web.filter((p) => p.number === page);
  if (!chosen.length)
    throw new Error(page === undefined ? 'No site is open in this recording yet' : `There is no page ${page}`);
  const ids = new Set(chosen.map((p) => p.id));
  const known = new Set(opened.pages.map((p) => p.id));
  const { items, scripts, totals = [] } = opened.session;
  const isOurs = (one) => !one.own && !one.world;
  const isLoose = (one, url) => isOurs(one) && !one.veiled && !known.has(one.page) && !isInside(url);
  const pick = (list, urlOf) => {
    const loose = new Set(list.filter((one) => isLoose(one, urlOf(one))));
    const isIn = (one) => (isOurs(one) && ids.has(one.page)) || (page === undefined && loose.has(one));
    return { all: list.filter(isIn), left: page === undefined ? 0 : loose.size };
  };
  const events = pick(items, (i) => i.worker ?? i.who?.url);
  const code = pick(scripts, (s) => s.url);
  const said = (n, what) => (n ? { left_out: n, left_out_are: `${what} ${NOT_KNOWN}` } : {});
  return {
    web,
    chosen,
    items: events.all,
    scripts: code.all,
    totals: pick(totals, (t) => t.worker ?? t.url).all,
    leftOut: said(events.left, 'events'),
    leftOutScripts: said(code.left, 'scripts'),
  };
}
