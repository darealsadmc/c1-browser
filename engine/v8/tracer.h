// The V8 hook. For replay isolates only: it needs everything to stay in the interpreter, and it is slow.
#ifndef C1_ENGINE_V8_TRACER_H_
#define C1_ENGINE_V8_TRACER_H_

#include <map>
#include <memory>
#include <vector>

#include "trace_out.h"

namespace v8 { class Isolate; }

namespace c1 {

class Tracer {
 public:
  // Call on the isolate's own thread, before the page's code runs, with --no-sparkplug --no-maglev --no-turbofan.
  // Replaces the isolate's interpreter dispatch table; the destructor puts it back.
  Tracer(v8::Isolate* isolate, StreamWriter& writer);
  ~Tracer();
  Tracer(const Tracer&) = delete;
  Tracer& operator=(const Tracer&) = delete;

  // An experiment: the n-th recorded property load (from 0) gives this integer instead of the real value. `steps` interpreter steps
  // after the last one, the script is terminated, because it is no longer the run that was recorded.
  void Override(std::map<uint64_t, int> loads, uint64_t steps);

  // In the browser. Only functions that lie in one of `parts` are written, or all of them without any.
  struct Part { int script = 0, start = 0, end = 0; };
  enum class Level { kAccesses, kSteps, kCalls, kCallsAndNatives, kNothing };
  struct Fetch { int start = 0, offset = -1; };  // The bytecode that reads a VM's instructions, see program_copies.h
  struct Options {
    Level level = Level::kAccesses;
    bool everything = true;
    uint64_t limit = 0;  // Bytes
    Fetch fetch;
    TraceHost host;
  };
  Tracer(v8::Isolate* isolate, StreamWriter& writer, const Options& options);
  void Add(Part part);
  // The fetch is in this script, and its function begins at `start`.
  void FetchIn(int script, int start);
  void Flush();
  // What the programs of a VM hold now, see ProgramCopies::Look().
  void CopyPrograms();

  // Records every bytecode instead of property accesses and calls, see steps.h. Up to `limit` bytes; `complete` says whether that was enough.
  void RecordSteps(uint64_t limit, bool every_value = false);
  bool complete() const;

  // Writes which functions of the traced scripts ran, how much of each, and which never did.
  void WriteCoverage();
  uint64_t steps() const;
  uint64_t lost() const;

  struct Impl;

 private:
  std::unique_ptr<Impl> impl_;
};

}  // namespace c1

#endif  // C1_ENGINE_V8_TRACER_H_
