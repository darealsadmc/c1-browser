// Packs what the hook sees into blocks and writes them into the thread's stream.
#ifndef C1_ENGINE_V8_TRACE_OUT_H_
#define C1_ENGINE_V8_TRACE_OUT_H_

#include <cstdint>
#include <utility>
#include <vector>

#include "../answers.h"
#include "../record_format.h"
#include "src/common/globals.h"
#include "src/objects/tagged.h"

namespace c1 {

// What the browser adds. The test program has none of it.
struct TraceHost {
  // The number of the page or worker a native context belongs to, or 0 while it has none. Must not allocate on V8's heap.
  uint32_t (*realm)(v8::internal::Isolate*, v8::internal::Address native_context) = nullptr;
  uint64_t (*now)() = nullptr;
  // Waits until the browser process has read enough. A replay has time, and a gap would make the trace worthless.
  void (*wait)() = nullptr;
};

// Everything in a block happened after the record `Before` of the same thread and before the next one that is not from the hook, so the
// trace and the calls of browser APIs have one order.
class TraceOut {
 public:
  static constexpr size_t kPiece = 64 * 1024;

  // `limit`: how many bytes it may write.
  TraceOut(StreamWriter& writer, const TraceHost& host, Kind kind, uint64_t limit)
      : writer_(writer), host_(host), kind_(kind), limit_(limit), after_(writer.last()) {}

  Packer& out() { return out_; }
  uint64_t written() const { return written_ + size(); }
  // The limit is reached: nothing may be added any more. A last block with Flags 1 says so.
  bool full() {
    if (written() <= limit_) return false;
    if (!std::exchange(ended_, true)) Flush();
    return true;
  }
  size_t size() const { return const_cast<Packer&>(out_).out().size(); }
  void Append(Packer& more) { out_.out().insert(out_.out().end(), more.out().begin(), more.out().end()); }
  // Before each entry.
  void Turn() {
    if (host_.now && writer_.last() != after_) Flush();
    after_ = size() ? after_ : writer_.last();
  }
  // For a record of the hook that belongs to no moment, such as the names of a scope: the block goes on behind it. A page makes tens of
  // thousands of scopes, and each would end a block otherwise.
  template <typename Write>
  void Beside(Write write) {
    const bool goes_on = writer_.last() == after_;
    write();
    if (goes_on) after_ = writer_.last();
  }
  void Flush() {
    const std::vector<uint8_t> bytes = std::exchange(out_.out(), {});
    if (!bytes.empty() || (ended_ && !said_)) {
      written_ += bytes.size();
      if (host_.wait) host_.wait();
      auto r = writer_.Begin(kind_, 0, host_.now ? host_.now() : 0);
      if (host_.now) r.U64(Id::kBefore, after_);
      r.Bytes(Id::kValue, bytes);
      if (ended_) r.U64(Id::kFlags, 1);
      said_ = ended_;
      r.Commit();
    }
    after_ = writer_.last();
  }

 private:
  StreamWriter& writer_;
  const TraceHost host_;
  const Kind kind_;
  const uint64_t limit_;
  bool ended_ = false, said_ = false;
  Packer out_;
  uint64_t after_;
  uint64_t written_ = 0;
};

}  // namespace c1

#endif  // C1_ENGINE_V8_TRACE_OUT_H_
