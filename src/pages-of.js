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
