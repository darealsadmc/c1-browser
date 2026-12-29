// cl /nologo /std:c++20 /O2 /W4 /WX /EHsc kept_sessions_test.cc && kept_sessions_test.exe
#include "kept_sessions.h"

#include <cstdio>
#include <cstdlib>

using namespace c1;

#define CHECK(x) do { if (!(x)) { std::printf("failed: %s, line %d\n", #x, __LINE__); std::exit(1); } } while (0)

int main() {
  const std::map<std::string, uint64_t> parts = {
      {"c1-20260101-000000-000-00001.c1rec", 10}, {"c1-20260101-000000-000-00002.c1rec", 10},
      {"c1-20260102-000000-000-00007.c1rec", 10}, {"c1-20260103-000000-000-00001.c1rec", 50}};
  using Names = std::vector<std::string>;
  CHECK(PartsToDrop(parts, 80).empty());
  // A session goes as a whole, also when half of it would be enough.
  CHECK((PartsToDrop(parts, 75) == Names{"c1-20260101-000000-000-00001.c1rec", "c1-20260101-000000-000-00002.c1rec"}));
  CHECK(PartsToDrop(parts, 55).size() == 3);
  // The newest stays, however large it is.
  CHECK(PartsToDrop(parts, 1).size() == 3 && PartsToDrop({}, 1).empty());
  std::puts("kept sessions: all passed");
}
