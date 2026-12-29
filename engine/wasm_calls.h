// Decides which calls between JavaScript and WASM are written down. Knows nothing of Blink or V8, so it is tested alone.
//
// The first calls of a function are looked at closely: every calling line and every different set of arguments and results is written the
// 1st, 2nd, 4th, 8th... time. Later only every doubling of the calls is written in full. The number of calls is always exact, because
// what is not written yet follows from time to time.
#ifndef C1_ENGINE_WASM_CALLS_H_
#define C1_ENGINE_WASM_CALLS_H_

#include <algorithm>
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

  // One direction of one function of one module.
  struct Function {
    uint32_t script, number;
    bool into;  // JavaScript calls WASM
    uint32_t module = 0, realm = 0;
    std::string from, name;  // For an import the module and name it was asked for by, otherwise only a name
    uint64_t calls = 0, written = 0;
    bool waiting = false;
    bool Close() const { return calls <= kLookClosely; }
    bool Wanted() const { return Close() || ApiCalls::Write(calls); }
  };

  // Counts a call. `introduce` completes a function that was not seen before. The result stays where it is.
  template <typename Introduce>
  Function* Count(uint32_t script, uint32_t number, bool into, Introduce introduce) {
    const uint64_t key = ApiCalls::Mix(ApiCalls::Mix(into, script), number);
    auto it = functions_.find(key);
    if (it == functions_.end()) {
      if (functions_.size() >= kMostFunctions) return nullptr;
      it = functions_.emplace(key, Function{script, number, into}).first;
      introduce(it->second);
    }
    Function& f = it->second;
    f.calls++;
    if (!std::exchange(f.waiting, true)) waiting_.push_back(&f);
    return &f;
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
  std::unordered_map<uint64_t, Function> functions_;
  std::vector<Function*> waiting_;
  ApiCalls same_;
  uint64_t room_ = kBytesPerSecond, filled_ = 0;
};
inline WasmCalls::WasmCalls() = default;
inline WasmCalls::~WasmCalls() = default;

}  // namespace c1

#endif  // C1_ENGINE_WASM_CALLS_H_
