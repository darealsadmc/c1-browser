// Every bytecode a script runs, with exactly those values that cannot be worked out from the ones before. src/shadow.js computes the rest,
// so it knows of every value where it came from. Replay only, like the hook that feeds it.
#ifndef C1_ENGINE_V8_STEPS_H_
#define C1_ENGINE_V8_STEPS_H_

#include <functional>
#include <memory>

#include "trace_out.h"
#include "src/execution/isolate.h"
#include "src/interpreter/bytecodes.h"
#include "src/objects/js-function.h"

namespace c1 {

// The records hold one long row of packed numbers (`Packer` in answers.h). An entry begins with a number whose lowest two bits say
// what it is:
//
//   0  the same frame goes on      (zigzag(offset - offset after the last bytecode) << 1 | has a value)
//   1  a function begins           its number, how many values follow (receiver, then arguments), and those
//   2  an older frame goes on      how many frames ended; then an entry of kind 0
//   3  a definition                0 an object: its number, what it is, a text about it   1 a text: its number, length, how much is here, characters
//
// The value is the accumulator when the bytecode begins: what the one before it gave. A bytecode that uses a context slot is followed by
// the number of that context. Values: 0 undefined, 1 null, 2 false, 3 true, 4 whole number, 5 double, 6 text, 7 object, 9 anything else.
class StepRecorder {
 public:
  using IdOf = std::function<uint32_t(v8::internal::Tagged<v8::internal::Object>)>;
  // `limit` is how many bytes it may write. With `every_value` it also writes the values that can be worked out, to check those who do.
  StepRecorder(StreamWriter& writer, IdOf id_of, uint64_t limit, bool every_value = false, const TraceHost& host = {});
  ~StepRecorder();

  // Before each bytecode. `width` is the width of its operands: 1, 2 or 4.
  void OnDispatch(v8::internal::Tagged<v8::internal::Object> accumulator, int offset, v8::internal::Tagged<v8::internal::BytecodeArray> array,
                  v8::internal::Tagged<v8::internal::JSFunction> function, v8::internal::Address frame, int width);
  void Flush();
  bool full();

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace c1

#endif  // C1_ENGINE_V8_STEPS_H_
