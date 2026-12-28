// Names of sites as a person writes them. "example.com" also means every name under it; a port only counts when it is written.
export function siteOf(url) {
  const u = URL.parse(url ?? '');
  return /^(https?|wss?):$/.test(u?.protocol ?? '') ? u.host.replace(/\.(?=:|$)/, '') : '';
}
export const covers = (sites, host) => !!host && sites.some((s) => {
  const name = s.includes(':') ? host : host.replace(/:\d+$/, '');
  return name === s || name.endsWith(`.${s}`);
});
