// Decides which calls between JavaScript and WASM are written down. Knows nothing of Blink or V8, so it is tested alone.
//
// The first calls of a function are looked at closely: every calling line and every different set of arguments and results is written the
// 1st, 2nd, 4th, 8th... time. Later only every doubling of the calls is written in full. The number of calls is always exact, because
// what is not written yet follows from time to time.
//
// Telling us about a call costs more than the call. When the next record is some calls away, V8 is told to let that many pass and only
// count them. What passed is asked for before any number is used.
#ifndef C1_ENGINE_WASM_CALLS_H_
#define C1_ENGINE_WASM_CALLS_H_

#include <algorithm>
#include <bit>
#include <cstddef>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "api_calls.h"

namespace c1 {

// One per thread.
class WasmCalls {
 public:
  WasmCalls();
  ~WasmCalls();

  static constexpr uint64_t kLookClosely = 1000;
  static constexpr size_t kMostFunctions = 200000;  // Functions past this are not recorded, so that endless new modules cannot fill the memory.
  static constexpr uint64_t kBytesPerSecond = 4 << 20;  // For all modules together. Calls past this are only counted.

  // V8's own counter of one function of one instance, and how many calls it was told to let pass since it was asked last.
  struct Passing { uintptr_t counter; uint32_t left; };
  static constexpr size_t kMostCounters = 8;       // Of one function. Its other instances tell us about every call.
  static constexpr uint64_t kMostPassing = 1 << 28;  // Fits into V8's small integers.

  // One direction of one function of one module.
  struct Function {
    uint32_t script, number;
    bool into;  // JavaScript calls WASM
    uint32_t module = 0, realm = 0;
    std::string from, name;  // For an import the module and name it was asked for by, otherwise only a name
    uint64_t calls = 0, written = 0;
    uint64_t next = std::bit_ceil(kLookClosely + 1);  // After the first ones, the call that is written in full
    bool waiting = false, watched = false;
    std::vector<Passing> passing;
    bool Close() const { return calls <= kLookClosely; }
    // Ask once for each call. With several instances the one that is due can have passed; then it is the first that we are told about.
    bool Wanted() {
      if (Close()) return true;
      if (calls < next) return false;
      next = std::bit_ceil(calls + 1);
      return true;
    }
    // How many calls can pass before one is wanted.
    uint32_t MayPass() const { return calls < kLookClosely ? 0 : static_cast<uint32_t>(std::min(next - calls - 1, kMostPassing)); }
  };

  // Counts a call. `introduce` completes a function that was not seen before, `left(counter)` says how many calls V8 still lets pass. The
  // result stays where it is.
  template <typename Introduce, typename Left>
  Function* Count(uint32_t script, uint32_t number, bool into, Introduce introduce, Left left) {
    const uint64_t key = ApiCalls::Mix(ApiCalls::Mix(into, script), number);
    auto it = functions_.find(key);
    if (it == functions_.end()) {
      if (functions_.size() >= kMostFunctions) return nullptr;
      it = functions_.emplace(key, Function{script, number, into}).first;
      introduce(it->second);
    }
    Function& f = it->second;
    Collect(f, left);
    f.calls++;
    Wait(f);
    return &f;
  }

  // Lets calls pass when none of them is wanted. `is_it(counter)` finds the counter of the call that is running, `make()` gives a new one
  // and `set(counter, calls)` tells V8.
  template <typename IsIt, typename Make, typename Set>
  void LetPass(Function& f, IsIt is_it, Make make, Set set) {
    const uint32_t calls = f.MayPass();
    if (!calls) return;
    auto it = std::ranges::find_if(f.passing, [&](const Passing& p) { return is_it(p.counter); });
    if (it == f.passing.end()) {
      if (f.passing.size() >= kMostCounters) return;
      it = f.passing.insert(it, Passing{make(), 0});
    }
    set(it->counter, it->left = calls);
    if (!std::exchange(f.watched, true)) watched_.push_back(&f);
  }

  // Asks V8 what has passed. A function that nobody called since the last time has to say so when it is called again, so that whoever
  // reads the numbers knows when they are complete. Says whether some can still pass unseen.
  template <typename Left, typename Set>
  bool Look(Left left, Set set) {
    std::erase_if(watched_, [&](Function* f) {
      if (Collect(*f, left)) return false;
      for (Passing& p : f->passing) set(p.counter, p.left = 0);
      f->watched = false;
      return true;
    });
    return !watched_.empty();
  }

  // Before V8 or a page goes: everything is counted, and every call is told again. `drop(counter)` gives a counter back.
  template <typename Left, typename Set, typename Drop>
  void StopPassing(Left left, Set set, Drop drop) {
    for (auto& [key, f] : functions_) {
      Collect(f, left);
      for (const Passing& p : f.passing) {
        set(p.counter, 0);
        drop(p.counter);
      }
      f.passing.clear();
      f.watched = false;
    }
    watched_.clear();
  }

  // Which time this line gave the function these values, and whether that is worth a record. The time is 0 when it is not known.
  std::pair<uint64_t, bool> Same(const Function& f, uint64_t place, uint64_t values) {
    const ApiCalls::Place* same = same_.Count(reinterpret_cast<uintptr_t>(&f), place, values);
    const uint64_t count = same ? same->count : 0;
    return {count, ApiCalls::Write(count ? count : f.calls)};
  }

  // Whether there is room for a record of this size.
  bool Afford(size_t bytes, uint64_t now) {
    room_ = std::min(kBytesPerSecond, room_ + static_cast<uint64_t>(static_cast<double>(now - std::exchange(filled_, now)) * kBytesPerSecond / 1e9));
    if (bytes > room_) return false;
    room_ -= bytes;
    return true;
  }

  // Gives `write` every function that was called since a record last said how often.
  template <typename Write>
  void Totals(Write write) {
    for (Function* f : waiting_) {
      f->waiting = false;
      if (f->written != f->calls) write(*f);
      f->written = f->calls;
    }
    waiting_.clear();
  }

  static std::string Short(std::string_view name) {
    constexpr size_t kLongest = 200;
    return name.size() <= kLongest ? std::string(name) : std::string(name.substr(0, kLongest)) + "...";
  }

  // The first two neighbouring i32 values that `read(address, length)` accepts as a piece of memory. Nothing says that they are one.
  template <typename Value, typename Read>
  static size_t FindMemory(std::span<const Value> values, Read read) {
    constexpr uint32_t kLowest = 16;  // Address 0 is what C calls null, and small numbers are rarely addresses.
    for (size_t i = 0; i + 1 < values.size(); i++) {
      if (values[i].type != Value::kI32 || values[i + 1].type != Value::kI32) continue;
      const uint32_t address = static_cast<uint32_t>(values[i].bits), length = static_cast<uint32_t>(values[i + 1].bits);
      if (address >= kLowest && length && read(address, length)) return i;
    }
    return SIZE_MAX;
  }

 private:
  void Wait(Function& f) {
    if (!std::exchange(f.waiting, true)) waiting_.push_back(&f);
  }
  template <typename Left>
  uint64_t Collect(Function& f, Left left) {
    uint64_t passed = 0;
    for (Passing& p : f.passing) {
      if (!p.left) continue;
      const uint32_t now = left(p.counter);
      passed += p.left - now;
      p.left = now;
    }
    f.calls += passed;
    if (passed) Wait(f);
    return passed;
  }

  std::unordered_map<uint64_t, Function> functions_;
  std::vector<Function*> waiting_, watched_;
  ApiCalls same_;
  uint64_t room_ = kBytesPerSecond, filled_ = 0;
};
inline WasmCalls::WasmCalls() = default;
inline WasmCalls::~WasmCalls() = default;

}  // namespace c1

#endif  // C1_ENGINE_WASM_CALLS_H_
