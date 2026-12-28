// Turns interpreter steps into property loads, stores and calls. Knows nothing of V8.
//
// A hook runs before a bytecode, so a load's result is only known at the next bytecode of the same frame. Accesses wait here
// until then; one that threw never gets there and is dropped.
#ifndef C1_ENGINE_ACCESS_TRACE_H_
#define C1_ENGINE_ACCESS_TRACE_H_

#include <string>
#include <utility>

#include "record_format.h"

namespace c1 {

struct Value {
  enum Type { kOther, kNumber, kString, kObject, kFunction } type = kOther;
  double number = 0;
  uint64_t id = 0;          // Objects and functions: the same object always has the same id.
  std::string latin1;       // Strings use one of these two.
  std::u16string utf16;
};

// A code position that is stable between runs: script, where the function starts in it, and the bytecode's offset.
struct Site { uint32_t script = 0, function = 0, offset = 0; };

class AccessTrace {
 public:
  explicit AccessTrace(StreamWriter& writer) : writer_(writer) {}

  struct Access { Kind kind; uint32_t realm; Site site; uint64_t object; Value key, value; };

  // Call first for every bytecode. True when an access was waiting for this one; then pass its result to Complete().
  // Stacks grow down, so a waiting access with a lower frame belongs to a frame that is gone.
  bool Arrive(uint64_t frame, uint64_t code, uint32_t offset) {
    while (!waiting_.empty() && waiting_.back().frame < frame) waiting_.pop_back();
    if (waiting_.empty() || waiting_.back().frame != frame) return false;
    const Waiting& w = waiting_.back();
    if (w.code == code && (offset == w.next || offset == w.after_star)) return true;
    waiting_.pop_back();
    return false;
  }
  // About the access Arrive() just matched.
  Kind waiting_kind() const { return waiting_.back().access.kind; }
  bool passed_star(uint32_t offset) const { return offset != waiting_.back().next; }

  void Complete(const Value& result) {
    Access a = std::move(waiting_.back().access);
    waiting_.pop_back();
    if (a.kind == Kind::kPropertyLoad) a.value = result;
    Emit(a);
  }
  // `after_star`: V8 may run a short register store at `next` inline, without a dispatch; then the next stop is after it.
  void Wait(uint64_t frame, uint64_t code, uint32_t next, uint32_t after_star, Access access) {
    waiting_.push_back({frame, code, next, after_star, std::move(access)});
  }
  void Call(uint32_t realm, const Site& site, const Value& callee, bool native, const std::string& name, uint64_t arguments) {
    auto r = Begin(Kind::kCall, realm, site);
    r.U64(Id::kValueObject, callee.id).U64(Id::kNative, native).U64(Id::kCount, arguments).Latin1(Id::kName, name);
    Done(r);
  }
  // A number that decides where the code goes next: `kind` is "switch" or "equal".
  void Branch(uint32_t realm, const Site& site, std::string_view kind, double value, double compared) {
    auto r = Begin(Kind::kBranch, realm, site);
    r.Latin1(Id::kType, kind).F64(Id::kValue, value).F64(Id::kKey, compared);
    Done(r);
  }
  uint64_t lost() const { return lost_; }

 private:
  struct Waiting { uint64_t frame, code; uint32_t next, after_star; Access access; };

  StreamWriter::Record Begin(Kind kind, uint32_t realm, const Site& s) {
    auto r = writer_.Begin(kind, realm, 0);
    r.U64(Id::kScript, s.script).U64(Id::kFunction, s.function).U64(Id::kSite, s.offset);
    return r;
  }
  void Put(StreamWriter::Record& r, Id id, const Value& v) {
    if (v.type == Value::kNumber) r.F64(id, v.number);
    else if (v.type == Value::kString && !v.utf16.empty()) r.Utf16(id, v.utf16);
    else if (v.type == Value::kString) r.Latin1(id, v.latin1);
  }
  void Emit(const Access& a) {
    auto r = Begin(a.kind, a.realm, a.site);
    r.U64(Id::kObject, a.object);
    Put(r, Id::kKey, a.key);
    Put(r, Id::kValue, a.value);
    if (a.value.id) r.U64(Id::kValueObject, a.value.id);
    if (a.value.type == Value::kFunction) r.Latin1(Id::kType, "function");
    Done(r);
  }
  void Done(StreamWriter::Record& r) { lost_ += !r.Commit(); }

  StreamWriter& writer_;
  std::vector<Waiting> waiting_;
  uint64_t lost_ = 0;
};

}  // namespace c1

#endif  // C1_ENGINE_ACCESS_TRACE_H_
