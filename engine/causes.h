// Why code runs: a timer went off, an event fired, an answer came. Knows nothing of Blink or V8, so it is tested alone.
//
// Every reason gets a number, and a reason has a reason of its own: a click set a timer, the timer sent a message. The same reason
// in the same place, brought about by the same thing, keeps its number, so a page that sets a million timers does not make a million.
#ifndef C1_ENGINE_CAUSES_H_
#define C1_ENGINE_CAUSES_H_

#include <cstddef>
#include <cstdint>
#include <unordered_map>
#include <utility>
#include <vector>

#include "api_calls.h"

namespace c1 {

// Numbers are permanent, like those in record_format.h.
enum class CauseType : uint64_t {
  kTask = 1,      // Asked for by a script or the browser and done later: a timer, a redraw, a script that had to be fetched
  kEvent = 2,     // "click", "load"
  kCallback = 3,  // An observer or another function the page handed over
  kAnswer = 4,    // The browser kept a promise
  kMessage = 5,   // Another window, worker or port sent something
  kSeveral = 6,   // Several answers came at once; which of them let the code go on is not known
  kScript = 7,    // A script ran for the first time
  // No code of the page. These two stand in the order of its turns, so that a replay can do them at the same moment.
  kParser = 8,    // "stops 1234": it has read so many tags of the document and lets other work go first. "goes on"
  kNetwork = 9,   // An answer has arrived as a whole, or failed: its address
  // The code that waits for a kAnswer runs now. A type of its own, because a function that is called in that code has the kAnswer as its
  // reason, and recordings from before this one have such turns without the answers themselves. Its reason is the kAnswer.
  kAnswered = 10,
};

// One per thread.
class Causes {
 public:
  Causes();
  ~Causes();

  static constexpr size_t kMost = 50000;  // Past this, old reasons are forgotten and get new numbers when they come back.
  static constexpr int kDeepest = 32;

  struct Found { uint64_t number; bool fresh; };
  // `what` identifies the reason and its place, `because` is the reason for that reason, or 0. A timer that sets itself again would make
  // a chain without end; a reason that is already among its own reasons is therefore that same reason.
  Found Add(uint64_t what, uint64_t because) {
    uint64_t up = because;
    for (int i = 0; up && i < kDeepest; i++) {
      auto it = causes_.find(up);
      if (it == causes_.end()) break;
      if (it->second.what == what) return {up, false};
      up = it->second.because;
    }
    const uint64_t key = ApiCalls::Mix(ApiCalls::Mix(0, what), because);
    if (auto it = numbers_.find(key); it != numbers_.end()) return {it->second, false};
    if (causes_.size() >= kMost) { causes_.clear(); numbers_.clear(); }
    numbers_.emplace(key, ++last_);
    causes_.emplace(last_, Cause{what, because});
    return {last_, true};
  }

  // Around the code that runs for this reason. They nest.
  void Begin(uint64_t cause) { running_.push_back(cause); }
  void End() { if (!running_.empty()) running_.pop_back(); }

  // The browser kept a promise while no script was running. What waited for it runs next, before anything else.
  void Answer(uint64_t cause) { answer_ = cause; answered_at_ = running_.size(); }
  uint64_t answer() const { return answer_; }
  void AnswersDone() { answer_ = 0; }

  uint64_t Now() const {
    if (answer_ && running_.size() <= answered_at_) return answer_;
    return running_.empty() ? 0 : running_.back();
  }

 private:
  struct Cause { uint64_t what, because; };
  std::unordered_map<uint64_t, Cause> causes_;
  std::unordered_map<uint64_t, uint64_t> numbers_;
  std::vector<uint64_t> running_;
  uint64_t last_ = 0, answer_ = 0;
  size_t answered_at_ = 0;
};
inline Causes::Causes() = default;
inline Causes::~Causes() = default;

// How often each piece of code was started, and how long it took. The first time is written at once, the rest about once a second.
template <typename Place>
class Runs {
 public:
  static constexpr uint64_t kEvery = 1'000'000'000;
  static constexpr size_t kMost = 20000;

  // `make` describes the place and is only called the first time. `write(place, count, ns)` gets what is new since the last time.
  template <typename Make, typename Write>
  void Add(uint64_t key, uint64_t ns, uint64_t now, Make make, Write write) {
    auto it = runs_.find(key);
    if (it == runs_.end()) {
      if (runs_.size() >= kMost) { Flush(write); runs_.clear(); }
      it = runs_.emplace(key, Run{make()}).first;
      write(it->second.place, uint64_t{1}, ns);
    } else {
      Run& run = it->second;
      if (!run.count) waiting_.push_back(key);
      run.count++;
      run.ns += ns;
    }
    if (now - written_ >= kEvery) { Flush(write); written_ = now; }
  }
  template <typename Write>
  void Flush(Write write) {
    for (const uint64_t key : waiting_) {
      Run& run = runs_.at(key);
      write(run.place, std::exchange(run.count, 0), std::exchange(run.ns, 0));
    }
    waiting_.clear();
  }

 private:
  struct Run { Place place; uint64_t count = 0, ns = 0; };
  std::unordered_map<uint64_t, Run> runs_;
  std::vector<uint64_t> waiting_;
  uint64_t written_ = 0;
};

}  // namespace c1

#endif  // C1_ENGINE_CAUSES_H_
