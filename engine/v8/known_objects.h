// What is known of an object of V8, found by its address. Asking V8 (and the browser) again at every bytecode costs more than writing the step.
#ifndef C1_ENGINE_V8_KNOWN_OBJECTS_H_
#define C1_ENGINE_V8_KNOWN_OBJECTS_H_

#include <array>
#include <cstddef>

#include "src/execution/isolate.h"
#include "src/heap/heap.h"
#include "src/objects/tagged.h"

namespace c1 {

// An address names the same object only until V8 cleans up its heap, so everything is forgotten then. Two objects can want the
// same place, and then the later one has it. `kEntries` is a power of two.
template <typename T, size_t kEntries>
class KnownObjects {
 public:
  using Object = v8::internal::Tagged<v8::internal::Object>;

  // Nothing while it is not known.
  const T* Find(v8::internal::Isolate* isolate, Object object) {
    if (const auto now = isolate->heap()->gc_count(); now != cleaned_) {
      Forget();
      cleaned_ = now;
    }
    const Entry& entry = At(object);
    return entry.object == object.ptr() ? &entry.value : nullptr;
  }
  // Only behind a Find() for the same object, with nothing in between that can clean up the heap.
  void Keep(Object object, const T& value) { At(object) = {object.ptr(), value}; }
  void Forget() { entries_ = {}; }

 private:
  struct Entry {
    v8::internal::Address object = 0;
    T value{};
  };
  Entry& At(Object object) { return entries_[(object.ptr() >> 3 ^ object.ptr() >> 13) % kEntries]; }

  std::array<Entry, kEntries> entries_{};
  v8::internal::GCEpoch cleaned_ = v8::internal::kInitialGCEpoch;
};

}  // namespace c1

#endif  // C1_ENGINE_V8_KNOWN_OBJECTS_H_
