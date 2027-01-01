#include "api_calls.h"
#include "record_sites.h"

#include <array>
#include <cstdio>
#include <cstdlib>
#include <vector>
#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

static_assert(Watched("Navigator", "get userAgent") && Watched("Navigator", "sendBeacon"));
static_assert(Watched("Document", "get cookie") && Watched("Document", "set cookie") && !Watched("Document", "createElement"));
static_assert(!Watched("Document", "get cook") && !Watched("Document", "get") && !Watched("Element", "get id"));
static_assert(Watched("", "OfflineAudioContext") && !Watched("", "URL") && Watched("Window", "get devicePixelRatio") && !Watched("Window", "setTimeout"));
static_assert(Watched("EventTarget", "addEventListener") && Watched("HTMLElement", "set onmousemove") && !Watched("HTMLElement", "get onmousemove") && !Watched("XMLHttpRequest", "set onload"));

static_assert(LevelOf("Navigator", "get userAgent") == Level::kWatched && LevelOf("IDBObjectStore", "put") == Level::kWatched && LevelOf("", "RTCPeerConnection") == Level::kWatched);
static_assert(AsksDatabase("IDBObjectStore", "get") && !AsksDatabase("IDBObjectStore", "get name") && AnswersOfDatabase("IDBRequest", "get result") && !AnswersOfDatabase("IDBRequest", "get source"));
static_assert(ReadsBody("Response", "text") && ReadsBody("Response", "blob") && ReadsBody("Response", "get body") && !ReadsBody("Response", "get bodyUsed") && !ReadsBody("Request", "blob"));
static_assert(LevelOf("HTMLDivElement", "get align") == Level::kBusy && LevelOf("Node", "appendChild") == Level::kBusy && LevelOf("CSSStyleDeclaration", "setProperty") == Level::kBusy);
static_assert(LevelOf("XMLHttpRequest", "open") == Level::kOther && LevelOf("", "Blob") == Level::kOther && LevelOf("Window", "fetch") == Level::kOther && LevelOf("Window", "get document") == Level::kBusy && LevelOf("NodeListOfAKindNobodyKnows", "item") == Level::kOther);

// A page calls 100,000 times, and call number 60,000 comes from a line of its own.
static void NewLines() {
  ApiCalls calls;
  auto* api = calls.Add(7, Level::kWatched);
  int close = 0, asked = 0;
  bool found = false;
  auto call = [&](ApiCalls::Api* of, uint64_t key, uint64_t line) {
    const bool look = ApiCalls::LookClosely(*of) || calls.LookAtLine(key, *of, [&] { asked++; return line; });
    close += look;
    return look;
  };
  for (int i = 1; i <= 100000; i++) {
    const bool look = call(api, 7, i == 60000 ? 2 : 1);
    if (i == 60000) found = look;
  }
  CHECK(found && close == 2000 + 2000 + 1 && asked == 98000);
  // Building the page costs nothing more behind its budget, and a caller that nobody knows is no new line.
  close = asked = 0;
  auto* busy = calls.Add(8, Level::kBusy);
  for (uint64_t i = 1; i <= 1000; i++) call(busy, 8, i);
  CHECK(close == 20 && !asked);
  auto* other = calls.Add(9, Level::kOther);
  for (int i = 0; i < 1000; i++) call(other, 9, 0);
  CHECK(close == 20 + 200);
  // Endless calls do not ask V8 for ever.
  asked = 0;
  for (uint64_t i = 0; i < ApiCalls::kMostAsked + 10; i++) call(api, 7, 1);
  CHECK(asked < static_cast<int>(ApiCalls::kMostAsked) && !call(api, 7, 77));
}

// A line calls 100 times: the records say 1, 2, 4 ... 64, and what follows says 100.
static void LastNumbers() {
  ApiCalls calls;
  auto* api = calls.Add(7, Level::kWatched);
  uint64_t record = 0;
  auto call = [&](uint32_t realm, uint64_t line, bool written = true) {
    calls.CountIn(realm, 7, *api);
    ApiCalls::LookClosely(*api);
    ApiCalls::Place* place = calls.Count(7, line, 1, realm);
    if (!ApiCalls::Write(place->count) || !written) { calls.TellLater(*place); return uint64_t{0}; }
    api->record = ++record;
    return ApiCalls::Told(*place, record);
  };
  using Told = std::vector<std::array<uint64_t, 3>>;
  Told by_api, by_place;
  auto tell = [&] {
    by_api.clear();
    by_place.clear();
    calls.Changed([&](uint32_t realm, uint64_t r, uint64_t n) { by_api.push_back({realm, r, n}); },
                  [&](uint32_t realm, uint64_t r, uint64_t n) { by_place.push_back({realm, r, n}); });
  };
  for (int i = 0; i < 100; i++) call(1, 1);
  CHECK(record == 7);
  tell();
  CHECK(by_api == Told({{1, 7, 100}}) && by_place == Told({{1, 7, 100}}));
  tell();
  CHECK(by_api.empty() && by_place.empty());
  // The next record knows what was told in between, so that nothing is added up twice.
  for (int i = 100; i < 127; i++) call(1, 1);
  CHECK(call(1, 1) == 100);
  // Two frames that share a thread have numbers of their own.
  call(2, 1);
  tell();
  CHECK(by_api == Told({{1, 9, 128}, {2, 9, 1}}) && by_place.empty());
  // A record that was lost has told nothing, and the next chance to do so is taken.
  call(1, 5, false);
  tell();
  CHECK(by_api == Told({{1, 9, 129}}) && by_place.empty());
  call(1, 5);
  CHECK(record == 10);
  // The browser asked and no script did.
  auto* mine = calls.Count(7, 1, 1, 1);
  calls.CountIn(1, 7, *api);
  ApiCalls::Uncount(*api, mine);
  tell();
  CHECK(by_api == Told({{1, 10, 130}}) && by_place.empty());
}

int main() {
  ApiCalls calls;
  CHECK(!calls.Find(7));
  auto* api = calls.Add(7, Level::kWatched);
  CHECK(calls.Find(7) == api);
  int written = 0;
  for (int i = 0; i < 1000; i++) { CHECK(ApiCalls::LookClosely(*api)); written += ApiCalls::Write(calls.Count(7, 1, 1)->count); }
  CHECK(written == 10);  // 1, 2, 4 ... 512
  CHECK(calls.Count(7, 2, 1)->count == 1 && calls.Count(7, 1, 2)->count == 1 && calls.Count(8, 1, 1)->count == 1 && calls.Count(7, 1, 1, 5)->count == 1 && calls.Count(7, 1, 1)->count == 1001);
  for (int i = 0; i < 1000; i++) CHECK(ApiCalls::LookClosely(*api));
  CHECK(!ApiCalls::LookClosely(*api) && api->calls == 2001);
  auto* plain = calls.Add(9, Level::kBusy);
  CHECK(ApiCalls::LookClosely(*plain) && plain->calls == 1);
  CHECK(ApiCalls::KeepWhole(*plain, 1024) && plain->long_bytes == 0);
  CHECK(ApiCalls::KeepWhole(*plain, 65536));
  CHECK(!ApiCalls::KeepWhole(*plain, 65536) && ApiCalls::KeepWhole(*plain, 10));
  for (int i = 0; i < 32; i++) CHECK(ApiCalls::KeepWhole(*api, 65536));
  CHECK(!ApiCalls::KeepWhole(*api, 65536));
  // A page that makes endless new results cannot fill the memory.
  for (uint64_t i = 0; i < ApiCalls::kMaxPlaces + 10; i++) calls.Count(10, i, 0);
  CHECK(!calls.Count(10, ~0ull, 0) && !calls.Write(3));
  LastNumbers();
  NewLines();
  // Blink tells what was named in a storage, V8 what was taken from any other list.
  CHECK(ToldInBlink("Storage", Pick::kName) && ToldInBlink("Storage", Pick::kIndex) && ToldInBlink("CSSStyleProperties", Pick::kName));
  CHECK(!ToldInBlink("CSSStyleProperties", Pick::kIndex) && !ToldInBlink("NodeList", Pick::kIndex) && !ToldInBlink("PluginArray", Pick::kAll));
  CHECK(LevelOf("NodeList", NameOf(Pick::kIndex)) == Level::kBusy && LevelOf("chrome", "loadTimes") == Level::kWatched);
  constexpr std::string_view sites = "example.com,localhost:8080,[::1]:81,[::2]";
  CHECK(IsAmongSites(sites, "example.com", 443) && IsAmongSites(sites, "www.example.com.", 80) && !IsAmongSites(sites, "badexample.com", 443));
  CHECK(IsAmongSites(sites, "localhost", 8080) && !IsAmongSites(sites, "localhost", 80));
  CHECK(IsAmongSites(sites, "[::1]", 81) && !IsAmongSites(sites, "[::1]", 80) && IsAmongSites(sites, "[::2]", 7));
  CHECK(IsAmongSites("*", "anything", 1) && !IsAmongSites("", "example.com", 443) && !IsAmongSites(sites, "", 0));
  std::puts("api calls: all passed");
}
