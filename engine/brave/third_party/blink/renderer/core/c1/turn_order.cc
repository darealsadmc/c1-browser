#include "brave/third_party/blink/renderer/core/c1/turn_order.h"

#include <algorithm>
#include <ranges>
#include <utility>

#include "base/command_line.h"
#include "base/containers/span.h"
#include "base/functional/bind.h"
#include "base/location.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/single_thread_task_runner.h"
#include "brave/components/c1/switches.h"
#include "third_party/blink/public/platform/task_type.h"
#include "third_party/blink/renderer/core/execution_context/execution_context.h"

namespace blink {
namespace {

// Without any progress. Then what waits longest goes first. A busy computer needs some time for the same work.
constexpr base::TimeDelta kPatience = base::Seconds(1);
constexpr base::TimeDelta kNetworkPatience = base::Seconds(5);  // For a script or an answer that is on its way
constexpr int kMostForced = 5;  // So often in a row; then this is another run, and waiting would only make it slow.
constexpr int kMostStops = 200;  // Of a parser, while the same turn is next
constexpr size_t kMostWaiting = 1000, kMostTimers = 1000, kMostEarly = 10000;

bool Fast() {
  static const bool on = base::CommandLine::ForCurrentProcess()->HasSwitch(c1::kReplayFastSwitch);
  return on;
}

}  // namespace

C1TurnOrder::C1TurnOrder() = default;
C1TurnOrder::~C1TurnOrder() = default;

void C1TurnOrder::Load(const mojo_base::BigBuffer& tape) {
  if (tape_) return;
  tape_.emplace();
  tape_->Load(base::span(tape));  // What comes before a damage is still an order.
  for (const std::string& what : std::exchange(early_, {})) tape_->Happened(what);
  progress_ = base::TimeTicks::Now();
}

void C1TurnOrder::Began(const std::string& what) {
  if (what.empty()) return;
  if (!tape_) {
    if (early_.size() < kMostEarly) early_.push_back(what);
    return;
  }
  if (tape_->Ask(what) == c1::TurnTape::When::kNow) {
    // What was let go before its turn is no sign that the page follows the recording again.
    if (what != forced_what_) forced_ = 0;
    forced_what_.clear();
    progress_ = base::TimeTicks::Now();
  }
  tape_->Happened(what);
}

void C1TurnOrder::Ended() {
  if (tape_ && !tape_->done()) LookLater(base::TimeDelta());
  else if (!waiting_.empty()) LookLater(base::TimeDelta());
}

bool C1TurnOrder::MustWait(ExecutionContext* context, const std::string& what, uintptr_t task) {
  if (std::exchange(passing_, false) || !tape_ || what.empty()) return false;
  // A repeating timer that is due again while it waits.
  for (auto& [number, w] : waiting_) if (task && w.task == task) return true;
  // Those of the same sort stay in their own order.
  const bool behind = std::ranges::any_of(waiting_, [&](const auto& w) { return w.second.what == what; });
  if ((!behind && tape_->Ask(what) != c1::TurnTape::When::kLater) || waiting_.size() >= kMostWaiting) return false;
  if (waiting_.empty()) progress_ = base::TimeTicks::Now();
  waiting_.emplace_back(++numbers_, Waiting{context, what, task, {}});
  LookLater(base::TimeDelta());
  return true;
}

base::TimeDelta C1TurnOrder::Patience() const {
  const std::string_view next = tape_->next();
  return next.starts_with("script ") || next.starts_with("answer ") ? kNetworkPatience : kPatience;
}

bool C1TurnOrder::NotYet(const std::string& what) {
  if (!tape_ || still_ || what.empty() || tape_->Ask(what) != c1::TurnTape::When::kLater) return false;
  const base::TimeTicks now = base::TimeTicks::Now();
  if (now - progress_ < Patience()) return true;
  if (waiting_.empty()) {  // Otherwise Look() decides who goes first.
    tape_->SkipTo(what);
    progress_ = now;
  }
  return false;
}

void C1TurnOrder::WhenItsTurn(base::OnceClosure again) {
  // Not when it was a repeating timer that waits already.
  if (!waiting_.empty() && !waiting_.back().second.again && !waiting_.back().second.released) waiting_.back().second.again = std::move(again);
}

void C1TurnOrder::SetTimer(uintptr_t task, const std::string& what, C1Hurry hurry) {
  if (!Fast() || what.empty()) return;
  // Most are gone when they went off, and say so only now.
  if (timers_.size() >= kMostTimers) std::erase_if(timers_, [](const Timer& t) { return !t.task || !t.hurry.Run(false); });
  timers_.push_back({task, what, std::move(hurry)});
}

// Can be called while garbage is collected, so nothing is destroyed here.
void C1TurnOrder::Forget(uintptr_t task) {
  for (Timer& t : timers_) if (t.task == task) t.task = 0;
  for (auto& [number, w] : waiting_) if (w.task == task) w.task = 0;
}

void C1TurnOrder::StandStill(bool still) {
  still_ = still;
  progress_ = base::TimeTicks::Now();
  if (!still && tape_) LookLater(base::TimeDelta());
}

void C1TurnOrder::LookLater(base::TimeDelta delay) {
  const base::TimeTicks at = base::TimeTicks::Now() + delay;
  if ((look_at_ && *look_at_ <= at) || !base::SequencedTaskRunner::HasCurrentDefault()) return;
  look_at_ = at;
  base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(FROM_HERE, base::BindOnce(&C1TurnOrder::Look, weak_.GetWeakPtr(), ++looks_), delay);
}

void C1TurnOrder::Look(uint64_t look) {
  using When = c1::TurnTape::When;
  if (look != looks_) return;  // An earlier one took its place.
  look_at_.reset();
  if (still_ || !tape_) return;
  std::erase_if(timers_, [](const Timer& t) { return !t.task; });
  std::erase_if(waiting_, [](const auto& w) { return !w.second.context || (!w.second.again && !w.second.released); });
  if (tape_->done()) {
    for (auto& [number, w] : waiting_) Release(w);
    return;
  }
  // One at a time: which one is next is only known when this one has begun.
  if (std::ranges::none_of(waiting_, [](const auto& w) { return w.second.released; })) {
    auto next = std::ranges::find_if(waiting_, [&](const auto& w) { return tape_->Ask(w.second.what) != When::kLater; });
    if (next != waiting_.end()) Release(next->second);
    else if (Fast()) Hurry();
  }
  if (waiting_.empty()) return;
  // One that was let go already is on its way, or its page stands still.
  auto held = std::views::filter(waiting_, [](const auto& w) { return !w.second.released; });
  if (!held.empty() && base::TimeTicks::Now() - progress_ >= Patience()) {
    if (++forced_ > kMostForced) return GiveUp();
    progress_ = base::TimeTicks::Now();
    // The one that comes first in the recording, so that as little as possible is passed over.
    auto first = std::ranges::min_element(held, {}, [&](const auto& w) { return tape_->DistanceOf(w.second.what).value_or(0); });
    forced_what_ = first->second.what;
    tape_->SkipTo(forced_what_);
    Release(first->second);
  }
  LookLater(kPatience / 10);
}

void C1TurnOrder::Release(Waiting& w) {
  if (std::exchange(w.released, true) || !w.context) return;
  const auto at = std::ranges::find_if(waiting_, [&](const auto& other) { return &other.second == &w; });
  // This runner stands still together with its page.
  w.context->GetTaskRunner(TaskType::kJavascriptTimerImmediate)->PostTask(FROM_HERE, base::BindOnce(&C1TurnOrder::Run, weak_.GetWeakPtr(), at->first));
}

void C1TurnOrder::Run(uint64_t number) {
  const auto at = std::ranges::find_if(waiting_, [&](const auto& w) { return w.first == number; });
  if (at == waiting_.end()) return;
  base::OnceClosure again = std::move(at->second.again);
  waiting_.erase(at);
  if (again) {
    passing_ = true;
    std::move(again).Run();
    passing_ = false;
  }
  LookLater(base::TimeDelta());
}

// The next thing is a timer that is already set: there is nothing to wait for. The page's clocks say what they said in the recording.
void C1TurnOrder::Hurry() {
  const std::string_view next = tape_->next();
  if (!next.starts_with("task set")) return;
  const Timer* first = nullptr;
  std::optional<base::TimeDelta> shortest;
  for (const Timer& t : timers_) {
    if (t.what != next) continue;
    const std::optional<base::TimeDelta> left = t.hurry.Run(false);
    if (left && (!shortest || *left < *shortest)) { first = &t; shortest = left; }
  }
  if (first && shortest->is_positive()) first->hurry.Run(true);
}

std::optional<bool> C1TurnOrder::ParserStops(const std::string& where, uint64_t read) {
  if (!tape_ || tape_->done() || still_) return std::nullopt;
  if (tape_->has_parser()) {
    if (!next_stop_ || next_stop_->where != where || next_stop_->changes != tape_->changes()) next_stop_ = NextStop{where, tape_->changes(), tape_->StopOf(where)};
    return next_stop_->read ? std::optional(read >= *next_stop_->read) : std::nullopt;
  }
  // An older recording does not say where it stopped. What runs next there tells whether it went on until the next script.
  if (tape_->next().starts_with("script ")) return false;
  if (std::exchange(stops_at_, tape_->changes()) != tape_->changes()) stops_ = 0;
  return ++stops_ > kMostStops ? std::nullopt : std::optional(true);
}

std::optional<uint64_t> C1TurnOrder::ParserStopped(const std::string& where, uint64_t read) {
  if (!FollowsParser()) return read;
  const std::optional<uint64_t> recorded = tape_->ParserStopped(where, read);
  std::erase(free_parsers_, where);
  if (!recorded) {
    free_parsers_.push_back(where);
  } else {
    forced_ = 0;
    progress_ = base::TimeTicks::Now();
  }
  return recorded;
}
bool C1TurnOrder::ParserIsFree(const std::string& where) const { return std::ranges::contains(free_parsers_, where); }

void C1TurnOrder::GiveUp() {
  tape_.reset();
  tape_.emplace();  // An empty one: nothing waits any more.
  for (auto& [number, w] : waiting_) Release(w);
}

}  // namespace blink
