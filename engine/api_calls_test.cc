#include "api_calls.h"

#include <cstdio>
#include <cstdlib>
#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

static_assert(Watched("Navigator", "get userAgent") && Watched("Navigator", "sendBeacon"));
static_assert(Watched("Document", "get cookie") && Watched("Document", "set cookie") && !Watched("Document", "createElement"));
static_assert(!Watched("Document", "get cook") && !Watched("Document", "get") && !Watched("Element", "get id"));
static_assert(Watched("", "OfflineAudioContext") && !Watched("", "URL") && Watched("Window", "get devicePixelRatio") && !Watched("Window", "setTimeout"));
static_assert(Watched("EventTarget", "addEventListener") && Watched("HTMLElement", "set onmousemove") && !Watched("HTMLElement", "get onmousemove") && !Watched("XMLHttpRequest", "set onload"));

int main() {
  ApiCalls calls;
  CHECK(!calls.Find(7));
  auto* api = calls.Add(7, true);
  CHECK(calls.Find(7) == api);
  int written = 0;
  for (int i = 0; i < 1000; i++) { CHECK(ApiCalls::LookClosely(*api)); written += ApiCalls::Write(calls.Count(7, 1, 1)); }
  CHECK(written == 10);  // 1, 2, 4 ... 512
  CHECK(calls.Count(7, 2, 1) == 1 && calls.Count(7, 1, 2) == 1 && calls.Count(8, 1, 1) == 1 && calls.Count(7, 1, 1) == 1001);
  for (int i = 0; i < 1000; i++) CHECK(ApiCalls::LookClosely(*api));
  CHECK(!ApiCalls::LookClosely(*api) && api->calls == 2001);
  auto* plain = calls.Add(9, false);
  CHECK(!ApiCalls::LookClosely(*plain) && plain->calls == 1);
  CHECK(ApiCalls::KeepWhole(*plain, 1024) && plain->long_bytes == 0);
  for (int i = 0; i < 32; i++) CHECK(ApiCalls::KeepWhole(*plain, 65536));
  CHECK(!ApiCalls::KeepWhole(*plain, 65536) && ApiCalls::KeepWhole(*plain, 10) && ApiCalls::KeepWhole(*api, 65536));
  // A page that makes endless new results cannot fill the memory.
  for (uint64_t i = 0; i < ApiCalls::kMaxPlaces + 10; i++) calls.Count(10, i, 0);
  CHECK(calls.Count(10, ~0ull, 0) == 0 && !calls.Write(3));
  std::puts("api calls: all passed");
}
