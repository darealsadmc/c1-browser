// Which recordings go when those that C1 keeps by itself take more room than somebody allowed. Knows nothing of files, so it is tested alone.
#ifndef C1_ENGINE_KEPT_SESSIONS_H_
#define C1_ENGINE_KEPT_SESSIONS_H_

#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <vector>

namespace c1 {

// The parts of one session differ only behind the last dash: "c1-20261229-101500-123-00007.c1rec". Such names sort by age.
inline std::string_view SessionOf(std::string_view part) { return part.substr(0, part.rfind('-')); }

// `parts` has the size of each file by its name. The oldest sessions go first and always as a whole; the newest one stays.
inline std::vector<std::string> PartsToDrop(const std::map<std::string, uint64_t>& parts, uint64_t most) {
  std::vector<std::string> drop;
  uint64_t total = 0;
  for (const auto& [name, size] : parts) total += size;
  for (auto it = parts.begin(); it != parts.end() && total > most;) {
    const std::string_view session = SessionOf(it->first);
    if (session == SessionOf(parts.rbegin()->first)) break;
    for (; it != parts.end() && SessionOf(it->first) == session; ++it) {
      drop.push_back(it->first);
      total -= it->second;
    }
  }
  return drop;
}

}  // namespace c1

#endif  // C1_ENGINE_KEPT_SESSIONS_H_
