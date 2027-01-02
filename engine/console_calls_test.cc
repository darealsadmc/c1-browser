#include "console_calls.h"

#include <cstdio>
#include <cstdlib>
#include <tuple>
#include <vector>
#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

constexpr uint64_t kSecond = 1'000'000'000;

// A hundred thousand lines in a second, each of which takes 20 microseconds to write.
void AFloodIsCounted() {
  ConsoleCalls calls;
  uint64_t now = kSecond, written = 0, spent = 0;
  for (int i = 0; i < 100'000; i++, now += kSecond / 100'000) {
    if (!calls.Affords(now)) { calls.LeaveOut(3, "log"); continue; }
    calls.Paid(20'000, 300);
    spent += 20'000;
    written++;
  }
  CHECK(written >= 500 && written <= 1100);
  CHECK(spent <= ConsoleCalls::kNanoseconds + ConsoleCalls::kNanosecondsPerSecond + 20'000);  // 2% of that second, and 1% of any later
  uint64_t total = 0;
  calls.LeftOut([&](uint32_t realm, std::string_view method, uint64_t n) {
    CHECK(realm == 3 && method == "log");
    total = n;
  });
  CHECK(written + total == 100'000);  // Nothing is lost without a word.
  calls.LeftOut([](auto...) { CHECK(false); });
  calls.LeaveOut(3, "log");
  calls.LeaveOut(3, "warn");
  std::vector<std::tuple<uint32_t, std::string, uint64_t>> left;
  calls.LeftOut([&](uint32_t realm, std::string_view method, uint64_t n) { left.emplace_back(realm, method, n); });
  CHECK(left.size() == 2 && std::get<2>(left[0]) == total + 1 && std::get<1>(left[1]) == "warn" && std::get<2>(left[1]) == 1);
}

// A page that stands still between its lines is never cut, and a pause of the computer does not use up its share.
void CalmPages() {
  ConsoleCalls calls;
  for (uint64_t now = kSecond; now < 100 * kSecond; now += kSecond / 20) {
    CHECK(calls.Affords(now));
    calls.Paid(5 * kSecond, 2000);
  }
}

void LargeLinesRunOutOfRoom() {
  ConsoleCalls calls;
  uint64_t bytes = 0;
  for (uint64_t now = kSecond; now < 2 * kSecond; now += 100'000) {
    if (!calls.Affords(now)) continue;
    calls.Paid(1, 16'000);
    bytes += 16'000;
  }
  CHECK(bytes > ConsoleCalls::kBytes && bytes <= ConsoleCalls::kBytes + ConsoleCalls::kBytesPerSecond + 16'000);
}

void TheSameLineAgain() {
  ConsoleCalls calls;
  const char *log = "log", *warn = "warn";
  CHECK(!calls.CanRepeat(1, log, 9));
  calls.Wrote({1, log, 77, 9}, 40, 1000);
  CHECK(calls.CanRepeat(1, log, 9) && !calls.CanRepeat(2, log, 9) && !calls.CanRepeat(1, warn, 9) && !calls.CanRepeat(1, log, 8));
  calls.Again([](auto...) { CHECK(false); });
  CHECK(!calls.Repeats(78, 1100) && !calls.Repeats(0, 1100));
  for (uint64_t i = 1; i <= 5; i++) CHECK(calls.Repeats(77, 1000 + i * 100));
  uint64_t told = 0;
  auto again = [&](uint32_t realm, uint64_t record, uint64_t count, uint64_t ns) {
    CHECK(realm == 1 && record == 40 && ns == (count - 1) * 100);
    told = count;
  };
  calls.Again(again);
  CHECK(told == 6);
  calls.Again([](auto...) { CHECK(false); });
  CHECK(calls.Repeats(77, 1600));
  calls.Again(again);
  CHECK(told == 7);
  // Something between them was only counted, so the next one is no longer the one after the first.
  calls.LeaveOut(1, log);
  CHECK(!calls.CanRepeat(1, log, 9));
}

int main() {
  AFloodIsCounted();
  CalmPages();
  LargeLinesRunOutOfRoom();
  TheSameLineAgain();
  std::printf("console_calls: ok\n");
}
