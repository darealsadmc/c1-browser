#include "brave/browser/c1/sites.h"

#include <algorithm>

#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "content/public/browser/render_frame_host.h"
#include "url/gurl.h"
#include "url/origin.h"
#include "url/url_constants.h"

namespace c1 {
namespace {

// "bank.example." is the same place as "bank.example".
std::string Plain(std::string_view host) {
  while (host.ends_with('.')) host.remove_suffix(1);
  return std::string(host);
}

}  // namespace

std::optional<Site> ReadSite(std::string_view text) {
  constexpr size_t kLongest = 260;
  text = base::TrimWhitespaceASCII(text, base::TRIM_ALL);
  // People also write ".bank.example" and "*.bank.example" for a site and all names under it.
  text.remove_prefix(std::min(text.find_first_not_of("*."), text.size()));
  if (text.empty() || text.size() > kLongest || text.find_first_of("/\\@?#*% \t\r\n") != text.npos) return std::nullopt;
  // Chromium spells it the way it spells the addresses this is compared with. It leaves out the usual port of a scheme, so ask with two.
  const GURL http("http://" + std::string(text)), https("https://" + std::string(text));
  if (!http.is_valid() || !http.has_host()) return std::nullopt;
  Site site{Plain(http.host()), http.has_port() ? http.IntPort() : https.has_port() ? https.IntPort() : 0};
  if (site.host.empty() || site.host.find('%') != site.host.npos) return std::nullopt;
  return site;
}

std::string NameOf(const Site& site) { return site.port ? site.host + ":" + base::NumberToString(site.port) : site.host; }

bool Covers(const Site& outer, const Site& inner) {
  if (outer.port && outer.port != inner.port) return false;
  return inner.host == outer.host || inner.host.ends_with("." + outer.host);
}
bool Covers(base::span<const Site> sites, const Site& inner) {
  return std::ranges::any_of(sites, [&](const Site& site) { return Covers(site, inner); });
}
bool Covers(base::span<const Site> sites, const GURL& url) {
  const std::optional<Site> site = SiteOf(url);
  return site && Covers(sites, *site);
}

std::optional<Site> SiteOf(const GURL& url) {
  if (!url.is_valid()) return std::nullopt;
  if (url.SchemeIsHTTPOrHTTPS()) return Site{Plain(url.host()), url.EffectiveIntPort()};
  // The address of a blob names the site inside.
  const url::SchemeHostPort owner = url::Origin::Create(url).GetTupleOrPrecursorTupleIfOpaque();
  if (owner.scheme() != url::kHttpScheme && owner.scheme() != url::kHttpsScheme) return std::nullopt;
  return Site{Plain(owner.host()), owner.port()};
}

GURL OwnerOf(content::RenderFrameHost& frame) {
  const GURL& url = frame.GetLastCommittedURL();
  if (url.SchemeIsHTTPOrHTTPS()) return url;
  const url::SchemeHostPort& owner = frame.GetLastCommittedOrigin().GetTupleOrPrecursorTupleIfOpaque();
  return owner.IsValid() ? owner.GetURL() : GURL();
}

}  // namespace c1
