#ifndef BRAVE_BROWSER_C1_SITES_H_
#define BRAVE_BROWSER_C1_SITES_H_

#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/containers/span.h"

class GURL;

namespace content {
class RenderFrameHost;
}

namespace c1 {

// A site as a person names it: "example.com" also means every name under it, "localhost:8080" only that port.
struct Site {
  std::string host;  // As addresses spell it: small letters, punycode, no dot at the end.
  int port = 0;      // 0 is any.
};

// Nothing when it is not the name of a site.
std::optional<Site> ReadSite(std::string_view text);
std::string NameOf(const Site& site);
// Whether everything `inner` names is also named by `outer`.
bool Covers(const Site& outer, const Site& inner);
bool Covers(base::span<const Site> sites, const Site& inner);
bool Covers(base::span<const Site> sites, const GURL& url);

// The site of an address of the web, nothing for any other address.
std::optional<Site> SiteOf(const GURL& url);
// The address that says whose document this is. A document without one of its own, such as about:blank, belongs to whoever made it. Empty
// when nobody did.
GURL OwnerOf(content::RenderFrameHost& frame);

}  // namespace c1

#endif  // BRAVE_BROWSER_C1_SITES_H_
