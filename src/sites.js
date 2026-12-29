// Names of sites as a person writes them. "example.com" also means every name under it; a port only counts when it is written.
export function siteOf(url) {
  const u = URL.parse(url ?? '');
  return /^(https?|wss?):$/.test(u?.protocol ?? '') ? plain(u.host) : '';
}
/** What stands in place of a script, a function or an address of a site the person has hidden. */
export const HIDDEN = 'hidden';
/** Whose the content of an address is: that of a blob names the site inside. For what is hidden from agents. */
export const siteInside = (url) => siteOf(String(url ?? '').replace(/^(blob:|filesystem:)+/i, ''));
// A browser opens shop.example. with its last dot as the same site, so that no list can be got past with it.
const plain = (host) => host.replace(/\.+(?=:|$)/, '').toLowerCase();
// People also write ".example.com" and "*.example.com" for a site and all names under it.
const asWritten = (site) => site.trim().replace(/^[*.]+/, '');
export const covers = (sites, host) => !!host && sites.some((s) => {
  const [site, full] = [plain(asWritten(s)), plain(host)];
  if (!site) return false;
  const name = site.includes(':') ? full : full.replace(/:\d+$/, '');
  return name === site || name.endsWith(`.${site}`);
});
