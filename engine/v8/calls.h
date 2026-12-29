// Every call and return of chosen functions, also of those that ask the browser for nothing.
#ifndef C1_ENGINE_V8_CALLS_H_
#define C1_ENGINE_V8_CALLS_H_

#include <cstdint>
#include <memory>
#include <span>

#include "trace_out.h"
#include "src/execution/isolate.h"
#include "src/interpreter/bytecodes.h"
#include "src/objects/js-function.h"

namespace c1 {

// The records hold one long row of packed numbers (`Packer` in answers.h). The lowest two bits of an entry's first number say what it is:
//
//   0  a function begins    its number << 2, flags, where its caller stands (position in the script + 1; 0: no chosen function called it),
//                           how many arguments it got, how many values follow, and those: receiver, then arguments
//                           flags: 1 the caller called it itself, not through a built-in or a function that was not chosen
//                                  2 it goes on after a yield or await   4 `new`
//   1  functions end        how << 2: 0 returns, 1 yields or awaits, then the value; 2 left by an error, then how many functions
//   2  a definition         number << 2, script, start, end, realm, name
//   3  a built-in function  0 << 2 begins: position in the script + 1, name, how many arguments, how many values follow, and those
//                           1 << 2 gives: the value   2 << 2 left by an error, then how many
//
// Values: 0 undefined, 1 null, 2 false, 3 true, 4 whole number, 5 double, 6 text: length, how much is here, characters,
// 7 function: script + 1 (0: built-in), start or name, 8 array: length, 9 other object, 10 anything else.
class CallRecorder {
 public:
  CallRecorder(StreamWriter& writer, const TraceHost& host, uint64_t limit);
  ~CallRecorder();

  // Before the first bytecode of any function. `chosen`: write it; otherwise it only shows which functions are gone.
  void Enter(v8::internal::Isolate* isolate, v8::internal::Tagged<v8::internal::JSFunction> function,
             v8::internal::Tagged<v8::internal::BytecodeArray> array, v8::internal::Address frame, bool chosen);
  // Before the bytecode that leaves the function.
  void Leave(v8::internal::Address frame, bool suspends, v8::internal::Tagged<v8::internal::Object> value);
  // Before a chosen function calls a built-in one. `given`: the receiver, then arguments, as many as are known. The bytecode after the
  // call is at `next`.
  void Native(v8::internal::Address frame, int offset, int next, v8::internal::Tagged<v8::internal::JSFunction> callee,
              std::span<const v8::internal::Address> given, uint64_t arguments);
  // Before every bytecode of a chosen function, when built-in functions are written.
  void Next(v8::internal::Address frame, int offset, v8::internal::Tagged<v8::internal::Object> accumulator);
  void Flush();
  // The trace is as long as it may be; the rest is left out.
  bool full();

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace c1

#endif  // C1_ENGINE_V8_CALLS_H_
