// Copies the program of a VM out of a page: when its interpreter reads from it for the first time, and again at the first element that is
// not what the last copy says, which is the moment fresh code runs. How it was changed does not matter, also by built-in functions.
#ifndef C1_ENGINE_V8_PROGRAM_COPIES_H_
#define C1_ENGINE_V8_PROGRAM_COPIES_H_

#include <cstdint>
#include <memory>

#include "trace_out.h"
#include "src/objects/objects.h"

namespace c1 {

class ProgramCopies {
 public:
  static constexpr uint32_t kMostElements = 4 << 20;  // Of one copy. The record says how long the program is.
  static constexpr uint32_t kMostCopies = 200;        // Of one object

  ProgramCopies(v8::internal::Isolate* isolate, StreamWriter& writer, const TraceHost& host);
  ~ProgramCopies();

  // Before an element of `object` is read. `fetch`: this read was named as the one that fetches the VM's instructions, so the object is a
  // program from now on. The other numbers say where the reading code is.
  void Read(uint32_t id, v8::internal::Tagged<v8::internal::Object> object, v8::internal::Tagged<v8::internal::Object> index, bool fetch,
            uint32_t script, uint32_t function, uint32_t offset);
  bool Knows(uint32_t id) const;
  // Copies every program that is not what its last copy says, though nobody has read the change: a VM can write code that never runs, or
  // wipe it. Between tasks only, and while V8 is there.
  void Look();

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace c1

#endif  // C1_ENGINE_V8_PROGRAM_COPIES_H_
