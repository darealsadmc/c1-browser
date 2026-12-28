#include "causes.h"

#include <cstdio>
#include <cstdlib>
#include <string>
#include <tuple>

#define CHECK(x) do { if (!(x)) { std::printf("line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)

int main() {
  c1::Causes causes;
  CHECK(causes.Now() == 0);

  // The same reason twice is one reason, but not when something else brought it about.
  const auto click = causes.Add(100, 0), timer = causes.Add(200, click.number);
  CHECK(click.fresh && timer.fresh && click.number != timer.number);
  CHECK(!causes.Add(200, click.number).fresh && causes.Add(200, click.number).number == timer.number);
  CHECK(causes.Add(200, 0).number != timer.number);

  // A timer that sets itself again, and two that set each other, do not make a chain without end.
  CHECK(causes.Add(200, timer.number).number == timer.number);
  const auto other = causes.Add(300, timer.number);
  CHECK(causes.Add(200, other.number).number == timer.number && causes.Add(300, timer.number).number == other.number);

  // Reasons nest.
  causes.Begin(click.number);
  causes.Begin(timer.number);
  CHECK(causes.Now() == timer.number);
  causes.End();
  CHECK(causes.Now() == click.number);
  causes.End();
  causes.End();  // One too many does no harm.
  CHECK(causes.Now() == 0);

  // An answer counts for what waited for it, not for code that starts inside that, and is over once all of it has run.
  causes.Begin(click.number);
  causes.Answer(other.number);
  CHECK(causes.Now() == other.number);
  causes.Begin(timer.number);
  CHECK(causes.Now() == timer.number);
  causes.End();
  causes.End();
  CHECK(causes.Now() == other.number);
  causes.AnswersDone();
  CHECK(causes.Now() == 0);

  // Memory has a limit, and numbers are never used twice.
  uint64_t last = 0;
  for (uint64_t i = 0; i < 3 * c1::Causes::kMost; i++) {
    const auto found = causes.Add(1000 + i, 0);
    CHECK(found.fresh && found.number > last);
    last = found.number;
  }

  // The first run is written at once, later ones together, and nothing is counted twice or lost.
  c1::Runs<std::string> runs;
  std::vector<std::tuple<std::string, uint64_t, uint64_t>> out;
  auto write = [&](const std::string& place, uint64_t count, uint64_t ns) { out.emplace_back(place, count, ns); };
  int made = 0;
  auto run = [&](uint64_t key, uint64_t now) { runs.Add(key, 5, now, [&] { made++; return "f" + std::to_string(key); }, write); };
  const uint64_t start = 10 * runs.kEvery;
  run(1, start);
  CHECK(out.size() == 1 && out[0] == std::tuple("f1", 1u, 5u));
  for (int i = 0; i < 9; i++) run(1, start + 1);
  run(2, start + 1);
  CHECK(out.size() == 2 && made == 2);
  run(1, start + runs.kEvery);
  CHECK(out.size() == 3 && out[2] == std::tuple("f1", 10u, 50u));
  runs.Flush(write);
  CHECK(out.size() == 3);
  run(2, start + runs.kEvery);
  runs.Flush(write);
  CHECK(out.size() == 4 && out[3] == std::tuple("f2", 1u, 5u));

  std::printf("causes: ok\n");
}
