// Whether a site is among those of which every call is recorded. Knows nothing of Blink, so it is tested alone.
#ifndef C1_ENGINE_RECORD_SITES_H_
#define C1_ENGINE_RECORD_SITES_H_

#include <algorithm>
#include <string>
#include <string_view>

namespace c1 {

inline constexpr std::string_view kEverySite = "*";

// `list` comes from the browser process: "example.com,localhost:8080", spelled as addresses spell a host. A name also stands for every name
// under it, and one with a port only for that port.
inline bool IsAmongSites(std::string_view list, std::string_view host, int port) {
  while (host.ends_with('.')) host.remove_suffix(1);
  while (!list.empty()) {
    const size_t end = std::min(list.find(','), list.size());
    std::string_view site = list.substr(0, end);
    list.remove_prefix(std::min(end + 1, list.size()));
    if (site == kEverySite) return true;
    // The colons of an IPv6 address are inside brackets.
    if (const size_t colon = site.rfind(':'); colon != site.npos && !site.ends_with(']')) {
      if (site.substr(colon + 1) != std::to_string(port)) continue;
      site = site.substr(0, colon);
    }
    if (site.empty() || !host.ends_with(site)) continue;
    if (host.size() == site.size() || host[host.size() - site.size() - 1] == '.') return true;
  }
  return false;
}

}  // namespace c1

#endif  // C1_ENGINE_RECORD_SITES_H_
