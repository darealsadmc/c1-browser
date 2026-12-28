#include "wasm_calls.h"

#include <cstdio>
#include <cstdlib>
#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

struct Value {
  enum Type { kI32, kI64 } type;
  uint64_t bits;
};

int main() {
  WasmCalls calls;
  int met = 0;
  auto call = [&](uint32_t number, bool into) { return calls.Count(5, number, into, [&](auto& f) { met++; f.name = "f"; }); };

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
