// Only in a replay: lets timers, messages, events and the parser come in the recorded order. The browser starts them whenever it happens to be
// ready, and a page can tell the difference. What the recording does not have comes when it comes. engine/turn_tape.h reads the order.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_TURN_ORDER_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_TURN_ORDER_H_

#include <list>
#include <optional>
#include <string>
#include <vector>

#include "base/functional/callback.h"
#include "base/memory/weak_ptr.h"
#include "base/time/time.h"
#include "brave/components/c1/turn_tape.h"
#include "mojo/public/cpp/base/big_buffer.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "third_party/blink/renderer/platform/heap/persistent.h"
#include "third_party/blink/renderer/platform/wtf/functional.h"

namespace base {
class UnguessableToken;
}

namespace blink {

class AtomicString;
class EventTarget;
class ExecutionContext;
class Frame;
class KURL;

// Says how long a timer still waits, or makes it go off at once. Nothing when it is gone.
using C1Hurry = base::RepeatingCallback<std::optional<base::TimeDelta>(bool now)>;

// One per thread.
class C1TurnOrder {
 public:
  C1TurnOrder();
  ~C1TurnOrder();

  // The recorded order. Turns that came before it was there are remembered and ticked off now.
  void Load(const mojo_base::BigBuffer& tape);
  // Called once when the order is given up: what it waited for, and what went first instead.
  using GaveUp = base::RepeatingCallback<void(const std::string& next, const std::string& instead)>;
  void OnGiveUp(GaveUp told) { gave_up_ = std::move(told); }
  // A page or worker of this thread, whose open requests are a reason to wait longer.
  void Knows(ExecutionContext*);
  // A turn begins, or has ended.
  void Began(const std::string& what);
  void Ended();
  // Whether something has to wait although it could begin. Then say with WhenItsTurn() how to begin later. `task` is only an address, or 0.
  bool MustWait(ExecutionContext*, const std::string& what, uintptr_t task);
  void WhenItsTurn(base::OnceClosure again);
  // Whether an answer of the network is here before code that ran before it in the recording. Then `again` is run when that code has run, or
  // when nothing has moved for a while. Nothing in the order ever waits for an answer.
  bool AnswerMustWait(ExecutionContext*, const std::string& what, base::OnceClosure again);
  // The same for what is asked again by itself, such as a callback for the next frame. Nothing is put on the list.
  bool NotYet(const std::string& what);
  void SetTimer(uintptr_t task, const std::string& what, C1Hurry hurry);
  void Forget(uintptr_t task);
  // The parser of the document at `where` has read `read` tags. Whether it stops here, or nothing when Blink's own clock says it.
  std::optional<bool> ParserStops(const std::string& where, uint64_t read);
  // It has stopped. Where it did so in the recording, or nothing when this stop is not in it.
  std::optional<uint64_t> ParserStopped(const std::string& where, uint64_t read);
  // Whether it goes on without a turn of its own, because it stopped where it did not in the recording.
  bool ParserIsFree(const std::string& where) const;
  // Whether ParserStopped() ticks its turns off. Otherwise Began() has to be told.
  bool FollowsParser() const { return tape_ && tape_->has_parser(); }
  // While the page stands still for somebody, nothing is waited for.
  void StandStill(bool still);

 private:
  struct Waiting {
    WeakPersistent<ExecutionContext> context;
    std::string what;
    uintptr_t task;  // 0 once it is gone
    base::OnceClosure again;
    bool released = false;
  };
  struct Answer {
    WeakPersistent<ExecutionContext> context;
    std::string what;
    base::TimeTicks since;
    base::OnceClosure again;
  };
  struct Timer { uintptr_t task; std::string what; C1Hurry hurry; };

  base::TimeDelta Patience() const;  // How long nothing may move before somebody goes first
  // How many answers these pages wait for, and one more for a document that still comes in. Not when its parser stands still for us.
  int OpenRequests() const;
  // Nothing moved for too long: `what` goes before its turn. False when the order was given up instead.
  bool PassOver(const std::string& what);
  void LookLater(base::TimeDelta delay);
  void Look(uint64_t look);
  void Release(Waiting&);
  void ReleaseAnswers();
  void Run(uint64_t number);
  void Hurry();
  void GiveUp(const std::string& instead);

  std::optional<c1::TurnTape> tape_;
  std::vector<std::string> early_ ALLOW_DISCOURAGED_TYPE("texts that go to turn_tape.h");
  std::list<std::pair<uint64_t, Waiting>> waiting_ ALLOW_DISCOURAGED_TYPE("few, and they must not move while they run");
  std::vector<Answer> answers_ ALLOW_DISCOURAGED_TYPE("cleaned with std::erase_if");
  std::vector<Timer> timers_ ALLOW_DISCOURAGED_TYPE("cleaned with std::erase_if");
  uint64_t numbers_ = 0;
  base::TimeTicks progress_;
  int forced_ = 0;  // In a row
  std::string frame_;  // A callback for a frame that has to wait. Empty for none.
  base::TimeTicks frame_asked_;  // Every frame asks again. One that does not was called off.
  int stuck_ = 0;  // So many requests were open when something was passed over. They are no reason to wait longer again.
  base::TimeDelta waited_;  // For what did not come, in all
  GaveUp gave_up_;
  std::vector<WeakPersistent<ExecutionContext>> pages_ ALLOW_DISCOURAGED_TYPE("a few");
  std::string forced_what_;  // It was let go before its turn and has not begun yet
  std::optional<base::TimeTicks> look_at_;  // When the next look is planned.
  uint64_t looks_ = 0;
  bool passing_ = false, still_ = false;
  std::vector<std::string> free_parsers_ ALLOW_DISCOURAGED_TYPE("a few texts, compared with those of turn_tape.h");
  struct NextStop { std::string where; uint64_t changes; std::optional<uint64_t> read; };
  std::optional<NextStop> next_stop_;  // Asked for behind every tag
  uint64_t stops_at_ = 0;  // The state of the tape in which the parser stopped so often
  int stops_ = 0;
  base::WeakPtrFactory<C1TurnOrder> weak_{this};
};

// For the places in Blink where timers and messages begin. Ask only when C1Replaying(). When one of the first two says true, give the way to
// begin later to C1WhenItsTurn() and leave.
CORE_EXPORT bool C1Replaying();  // In replay.cc
CORE_EXPORT bool C1TimerMustWait(ExecutionContext*, const void* task);
CORE_EXPORT bool C1MessageMustWait(ExecutionContext*, const char* api, const std::string& from);
// A script that is there and could run. Can be asked again while it waits: `script` tells it from others with the same address.
CORE_EXPORT bool C1ScriptMustWait(ExecutionContext*, const KURL&, const void* script);
// Only for an event that starts code. The recording names no other, and would take it for the next of its type that does.
CORE_EXPORT bool C1EventMustWait(EventTarget&, const AtomicString& type);
CORE_EXPORT void C1WhenItsTurn(base::OnceClosure again);
// The whole answer to a request of C1RecordRequest() is there, or it failed. True when `again` was kept for later.
CORE_EXPORT bool C1AnswerMustWait(ExecutionContext*, const String& id, base::OnceClosure again);
// Whether a callback for a frame has to be kept for the next one, because something else came before it in the recording.
CORE_EXPORT bool C1FrameMustWait(const void* task);
CORE_EXPORT void C1TimerSet(const void* task, C1Hurry hurry);

// The parser of a document reads on in tasks of its own. Where it stopped and went on is written down in every recording, and a replay does the
// same. `read` is how many tags it has read. Ask C1ParserStops() behind each tag; nothing means that Blink decides.
CORE_EXPORT void C1ParserStopped(ExecutionContext*, uint64_t read);
CORE_EXPORT void C1ParserGoesOn(ExecutionContext*);
CORE_EXPORT bool C1ParserMustWait(ExecutionContext*);
CORE_EXPORT std::optional<bool> C1ParserStops(ExecutionContext*, uint64_t read);

// Which frame or worker something is among the others: "0/2" is the third frame of the page, "0/2/w1" the first worker that one made. Empty
// for shared workers and service workers.
CORE_EXPORT void C1WorkerMade(ExecutionContext* maker, const base::UnguessableToken& worker);
CORE_EXPORT std::string C1WorkerPath(const base::UnguessableToken& worker);
// The same for a frame, whichever process it lives in. Empty when it is gone.
CORE_EXPORT std::string C1FramePath(const Frame* frame);
// Ports have no place among the frames, so they are counted in the order their page or worker got them: "port 3".
CORE_EXPORT void C1PortMade(ExecutionContext* owner, const void* port);
CORE_EXPORT std::string C1PortName(const void* port);

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_TURN_ORDER_H_
