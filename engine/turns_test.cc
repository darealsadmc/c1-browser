#include "turns.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>

#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

struct Entry { uint64_t cause, count, begin, last; };
std::vector<Entry> Read(std::span<const uint8_t> bytes) {
  Unpacker in(bytes);
  std::vector<Entry> out;
  for (uint64_t at = 0; !in.done();) {
    Entry e{in.Varint(), in.Varint(), 0, 0};
    e.begin = at + in.Varint();
    e.last = e.begin + (e.count > 1 ? in.Varint() : 0);
    at = e.last;
    out.push_back(e);
  }
  CHECK(in.ok());
  return out;
}

int main() {
  Turns turns;
  std::vector<Entry> got;
  uint64_t first = 99;
  auto write = [&](uint64_t n, std::span<const uint8_t> bytes) { first = n; got = Read(bytes); };
  for (uint64_t ms : {5, 6, 9}) CHECK(!turns.Add(3, ms * 1'000'000));
  turns.Add(4, 20'000'000);
  turns.Add(3, 21'000'000);
  turns.Flush(write);
  CHECK(first == 0 && got.size() == 3 && got[0].cause == 3 && got[0].count == 3 && got[0].begin == 5000 && got[0].last == 9000);
  CHECK(got[1].cause == 4 && got[1].begin == 20000 && got[2].cause == 3 && got[2].begin == 21000);
  // The next record begins anew, also for the same cause.
  turns.Add(3, 30'000'000);
  turns.Flush(write);
  CHECK(first == 5 && got.size() == 1 && got[0].begin == 30000);
  first = 99;
  turns.Flush(write);
  CHECK(first == 99);

  constexpr int kTurns = 2'000'000;
  size_t bytes = 0;
  const auto begin = std::chrono::steady_clock::now();
  for (int i = 0; i < kTurns; i++)
    if (turns.Add(static_cast<uint64_t>(i % 500), 1'000'000'000 + static_cast<uint64_t>(i) * 100'000)) turns.Flush([&](uint64_t, std::span<const uint8_t> b) { bytes += b.size(); });
  std::printf("turns: %.0f ns and %.1f bytes each when no two are alike\n", std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now() - begin).count() / kTurns, static_cast<double>(bytes) / kTurns);
  std::puts("turns: all passed");
}
