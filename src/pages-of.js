// The web pages of a recording and what they did themselves, without extensions and the browser's own requests.
export const webPages = (opened) =>
  opened.pages.map((p, n) => ({ ...p, number: n + 1 })).filter((p) => /^(https?|file):/.test(p.url));

export function choosePages(opened, page) {
  const web = webPages(opened);
  const chosen = page === undefined ? web : web.filter((p) => p.number === page);
  if (!chosen.length)
    throw new Error(page === undefined ? 'No site is open in this recording yet' : `There is no page ${page}`);
  const ids = new Set(chosen.map((p) => p.id));
  return { web, chosen, items: opened.session.items.filter((i) => !i.own && !i.world && ids.has(i.page)) };
}

// Of the browser itself or an extension: chrome://, brave://, devtools://, chrome-extension://
const isInside = (url) => /^(chrome|brave|devtools|chrome-(untrusted|extension)):/.test(url ?? '');

/**
 * What the recording gives to no page: { items, scripts }. A worker of which it does not say who started it is one, and
 * sites ask in workers too.
 */
export function ofNoPage({ pages, session }) {
  const known = new Set(pages.map((p) => p.id));
  const isLoose = (one) => !one.own && !one.world && !one.veiled && !known.has(one.page);
  return {
    items: session.items.filter((i) => isLoose(i) && !isInside(i.worker ?? i.who?.url)),
    scripts: session.scripts.filter((s) => isLoose(s) && !isInside(s.url)),
  };
}
