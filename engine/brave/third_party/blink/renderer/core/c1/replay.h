// What the pages of one thread are told by the APIs in engine/answers.h. While recording it is only written down. In a replay the
// recorded answer is put in place of the browser's own, before the page sees it, and whatever does not match is written down too.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_REPLAY_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_REPLAY_H_

#include <map>
#include <memory>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "base/memory/raw_ref.h"
#include "brave/components/c1/answers.h"
#include "brave/components/c1/made_scripts.h"
#include "brave/components/c1/record_format.h"
#include "brave/third_party/blink/renderer/core/c1/stops.h"
#include "brave/v8/include/v8-c1.h"
#include "mojo/public/cpp/base/big_buffer.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"
#include "third_party/blink/renderer/platform/wtf/text/wtf_string.h"
#include "v8/include/v8-forward.h"

namespace blink {

class ExecutionContext;

// Whether this process replays a recording.
CORE_EXPORT bool C1Replaying();

struct C1Tape {
  std::optional<mojo_base::BigBuffer> answers;
  std::optional<mojo_base::BigBuffer> order;  // Of its whole thread, for turn_order.h
  uint32_t number = 0;   // Counted from 1; 0 when the recording has none for this address.
  bool similar = false;  // It was recorded at a slightly different address.
};

class C1Answers {
 public:
  // What this needs from the recorder around it.
  class Recorder {
   public:
    virtual ~Recorder() = default;
    virtual c1::StreamWriter& writer() = 0;
    virtual uint64_t CauseNow() = 0;
    virtual size_t Callers(v8::Isolate*, uint32_t realm, std::span<c1::StackFrame>) = 0;
    // The contents of a plain object or list as JSON. False for anything else.
    virtual bool Contents(v8::Isolate*, v8::Local<v8::Value>, std::u16string& out) = 0;
    // Makes Flush() be called when the page's code has run.
    virtual void WatchTasks(ExecutionContext*) = 0;
    // Which frame or worker this is among the others, see turn_order.h.
    virtual std::string PathOf(ExecutionContext*) = 0;
    virtual C1Tape TakeTape(const String& address, bool worker, const std::string& path) = 0;
    virtual void TakeOrder(const mojo_base::BigBuffer& order) = 0;
    // Which recorded script each script of this thread is. Lives as long as the recorder.
    virtual const c1::MadeScripts& Scripts() = 0;
  };
  // Who is asked. No script runs while one of these exists.
  struct Asked {
    STACK_ALLOCATED();

   public:
    v8::Isolate* isolate;
    ExecutionContext* context;
    uint32_t realm;
    uint64_t key;             // The same for the same API
    bool can_look_around;     // Whether V8 can be asked for a stack
  };

  explicit C1Answers(Recorder& recorder);
  ~C1Answers();

  // Takes the tape of a page that has not asked for anything yet.
  void Prepare(const Asked&);
  void OnCall(const Asked&, const v8::c1::ApiCall&);
  void OnBuiltin(const Asked&, std::string_view api, v8::c1::BuiltinRead&);
  double OnNumber(const Asked&, std::string_view api, double real);
  String OnText(const Asked&, std::string_view api, const String& real);
  // What a promise is about to be kept or broken with. Gives what the page is told, or nothing when that stays as it is.
  v8::Local<v8::Value> OnResult(const Asked&, std::string_view api, v8::Local<v8::Value> real, bool kept);
  // The recorded text that the next call from here will be given, without using it up. Null when there is none.
  String Next(const Asked&, std::string_view api);
  uint64_t OnSeed(const Asked&, uint64_t real);
  void Flush();

  // The call that was answered last, until Forget(), and the one before it that script could stop at. Null when there is none.
  const C1Place* current() const { return current_ ? &*current_ : nullptr; }
  const C1Place* before() const;
  void Forget() { current_.reset(); }

 private:
  class Realm;
  struct Api {
    std::string name;
    bool clock = false, only_compared = false, image = false;
    int filled = -1;  // The argument that takes the answer
  };
  Api& ApiOf(uint64_t key, std::string_view interface_name, std::string_view name);
  Realm& RealmOf(const Asked&);
  // Takes the browser's own answer and gives back what the page is told. `put` puts a recorded answer in place, or says that it cannot.
  template <typename Put>
  void Answer(const Asked&, const Api&, c1::Answer real, Put put, bool anything = false);
  // The calling line. V8 is asked at most once, and only when somebody wants to know.
  auto PlaceOf(const Asked&);
  c1::Answer Read(v8::Isolate*, v8::Local<v8::Value>);

  const raw_ref<Recorder> recorder_;
  c1::Allowance allowance_;
  std::map<uint64_t, Api> apis_ ALLOW_DISCOURAGED_TYPE("keys use all 64 bits, and there are few");
  std::map<uint32_t, std::unique_ptr<Realm>> realms_ ALLOW_DISCOURAGED_TYPE("few, and 0 is a valid key");
  // Both can be stopped at, except `current_` when `current_stops_` is false.
  std::optional<C1Place> current_, latest_, before_;
  bool current_stops_ = false;
  std::vector<raw_ptr<Realm>> changed_ ALLOW_DISCOURAGED_TYPE("in the order they were asked, which becomes the order in the file");
};

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_REPLAY_H_
