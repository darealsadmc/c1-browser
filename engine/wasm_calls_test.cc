#include "wasm_calls.h"

#include <cstdio>
#include <cstdlib>
#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

struct Value {
  enum Type { kI32, kI64 } type;
  uint64_t bits;
};

// Two instances of a module, whose wrappers count as V8's do: -1 tells about the call, anything lower only counts up.
void CallsThatPass() {
  WasmCalls calls;
  int budget[2] = {-1, -1}, told = 0, dropped = 0;
  std::vector<uint64_t> full;
  auto left = [&](uintptr_t c) { return static_cast<uint32_t>(-1 - budget[c]); };
  auto set = [&](uintptr_t c, uint32_t n) { budget[c] = -1 - static_cast<int>(n); };
  auto call = [&](uintptr_t instance) {
    if (budget[instance] < -1) { budget[instance]++; return; }
    told++;
    WasmCalls::Function* f = calls.Count(5, 1, true, [](auto&) {}, left);
    if (f->Wanted() && !f->Close()) full.push_back(f->calls);
    calls.LetPass(*f, [&](uintptr_t c) { return c == instance; }, [&] { return instance; }, set);
  };
  uint64_t total = 0;
  auto sum = [&](const WasmCalls::Function& f) { total = f.calls; };

  // One instance: the same calls are written as if every one had been told.
  for (int i = 0; i < 100000; i++) call(0);
  CHECK((full == std::vector<uint64_t>{1024, 2048, 4096, 8192, 16384, 32768, 65536}) && told == 1000 + 7);
  CHECK(calls.Look(left, set));
  calls.Totals(sum);
  CHECK(total == 100000);

  // Nobody calls, so nothing is watched any more, and the next call is told. After that they pass again.
  CHECK(!calls.Look(left, set) && budget[0] == -1);
  told = 0;
  for (int i = 0; i < 500; i++) call(0);
  CHECK(told == 1 && calls.Look(left, set));
  calls.Totals(sum);
  CHECK(total == 100500);

  // Two at once: no call is lost, and records come at most a little late.
  for (int i = 0; i < 100000; i++) call(i % 3 == 0);
  CHECK(calls.Look(left, set));
  calls.Totals(sum);
  CHECK(total == 200500 && full.size() == 8 && full.back() >= 131072 && full.back() < 2 * 131072);

  // The end of V8. What is asked later must not go there.
  for (int i = 0; i < 77; i++) call(0);
  calls.StopPassing(left, set, [&](uintptr_t) { dropped++; });
  CHECK(dropped == 2 && budget[0] == -1 && budget[1] == -1);
  auto never = [](auto...) { CHECK(false); return 0u; };
  CHECK(!calls.Look(never, never));
  calls.Totals(sum);
  CHECK(total == 200577);
  told = 0;
  call(1);
  CHECK(told == 1);
}

int main() {
  CallsThatPass();
  WasmCalls calls;
  int met = 0;
  auto call = [&](uint32_t number, bool into) {
    return calls.Count(5, number, into, [&](auto& f) { met++; f.name = "f"; }, [](uintptr_t) { return 0u; });
  };

  // A loop leaves few records, but the total is exact.
  uint64_t full = 0, total = 0;
  WasmCalls::Function* f = nullptr;
  for (int i = 0; i < 100000; i++) {
    f = call(1, true);
    if (!f->Wanted()) continue;
    if (f->Close() && !calls.Same(*f, 7, 7).second) continue;
    full++;
    f->written = f->calls;
  }
  CHECK(met == 1 && full == 10 + 7);  // 1, 2, 4 ... 512, then 1024 ... 65536
  auto sum = [&](const WasmCalls::Function& g) { total += g.calls; };
  calls.Totals(sum);
  CHECK(total == 100000);
  calls.Totals(sum);
  CHECK(total == 100000);  // Nothing new, nothing said.
  call(1, true);
  calls.Totals(sum);
  CHECK(total == 200001);

  // The two directions of a function are two things, and other values are new.
  CHECK(call(1, false) != f && call(2, true) != f && met == 3);
  CHECK(calls.Same(*f, 7, 8) == std::pair(uint64_t{1}, true) && calls.Same(*f, 8, 8).second && calls.Same(*f, 7, 8).first == 2);

  // Too much at once is only counted, and there is room again later.
  const uint64_t second = 1'000'000'000;
  CHECK(calls.Afford(WasmCalls::kBytesPerSecond, 100 * second) && !calls.Afford(1000, 100 * second));
  CHECK(calls.Afford(1000, 101 * second) && !calls.Afford(WasmCalls::kBytesPerSecond, 101 * second));

  // Address and length: the first pair that lies in memory.
  const Value values[] = {{Value::kI64, 64}, {Value::kI32, 0}, {Value::kI32, 4000}, {Value::kI32, 32}, {Value::kI32, 5}, {Value::kI32, ~0ull}};
  const std::span<const Value> all(values);
  auto find = [](std::span<const Value> v) { return WasmCalls::FindMemory(v, [](uint64_t address, uint64_t length) { return address + length <= 1000; }); };
  CHECK(find(all) == 3);
  CHECK(find(all.first(4)) == SIZE_MAX && find(all.last(2)) == SIZE_MAX && find({}) == SIZE_MAX);

  CHECK(WasmCalls::Short("abc") == "abc" && WasmCalls::Short(std::string(300, 'x')).size() == 203);
  std::puts("wasm calls: all passed");
}
