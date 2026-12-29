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
#include "third_party/blink/renderer/core/dom/document.h"
#include "third_party/blink/renderer/core/execution_context/execution_context.h"
#include "third_party/blink/renderer/core/frame/local_dom_window.h"
#include "third_party/blink/renderer/platform/loader/fetch/resource_fetcher.h"

namespace blink {
namespace {

// Without any progress. Then what waits longest goes first. A busy computer needs some time for the same work.
constexpr base::TimeDelta kPatience = base::Seconds(1);
// While an answer of the network is on its way. A large one takes long to be handed over, and what comes next may need it.
constexpr base::TimeDelta kPatienceWhileLoading = base::Seconds(10);
// For what did not come the last time either.
constexpr base::TimeDelta kPatienceForLost = base::Milliseconds(100);
// For all that never comes, in one thread. Then the order is given up, and the report says so.
constexpr base::TimeDelta kMostWaited = base::Seconds(30);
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
  else if (!waiting_.empty() || !answers_.empty()) LookLater(base::TimeDelta());
}

bool C1TurnOrder::AnswerMustWait(ExecutionContext* context, const std::string& what, base::OnceClosure again) {
  if (!tape_ || still_ || !context || answers_.size() >= kMostWaiting || !tape_->IsTooEarly(what)) return false;
  answers_.push_back({context, what, base::TimeTicks::Now(), std::move(again)});
  LookLater(kPatienceForLost);
  return true;
}

// Code that ran before them in the recording has run, or does not come. In the second case all of them go on at once.
void C1TurnOrder::ReleaseAnswers() {
  std::erase_if(answers_, [](const Answer& a) { return !a.context || a.context->IsContextDestroyed(); });
  if (answers_.empty()) return;
  const bool stuck = base::TimeTicks::Now() - std::max(progress_, answers_.front().since) >= kPatience;
  std::vector<Answer> ready, held;
  for (Answer& a : answers_) {
    // Of one address only the first: whether the next one is too early is known when that has been ticked off.
    const bool is_behind = std::ranges::any_of(ready, [&](const Answer& other) { return other.what == a.what; });
    (stuck || (!is_behind && !tape_->IsTooEarly(a.what)) ? ready : held).push_back(std::move(a));
  }
  answers_ = std::move(held);
  // What they bring can be what the order waits for.
  if (stuck) progress_ = base::TimeTicks::Now();
  // This runner stands still together with its page.
  for (Answer& a : ready) a.context->GetTaskRunner(TaskType::kJavascriptTimerImmediate)->PostTask(FROM_HERE, std::move(a.again));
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
  if (tape_->IsNextLost()) return kPatienceForLost;
  // A timer that is next was set by code that ran already, so no answer brings it.
  return !tape_->next().starts_with("task ") && OpenRequests() > stuck_ ? kPatienceWhileLoading : kPatience;
}

void C1TurnOrder::Knows(ExecutionContext* context) {
  std::erase_if(pages_, [](const auto& page) { return !page; });
  pages_.emplace_back(context);
}

int C1TurnOrder::OpenRequests() const {
  int open = 0;
  const bool parser_waits = std::ranges::any_of(waiting_, [](const auto& w) { return w.second.what.starts_with("script ") || w.second.what.starts_with("parser "); });
  for (const auto& page : pages_) {
    if (!page || page->IsContextDestroyed()) continue;
    auto* window = DynamicTo<LocalDOMWindow>(page.Get());
    if (!parser_waits && window && window->document() && window->document()->Parsing()) open++;
    if (const ResourceFetcher* fetcher = page->Fetcher()) open += fetcher->ActiveRequestCount();
  }
  // Those that wait here are on their way no more.
  return std::max(0, open - static_cast<int>(answers_.size()));
}

bool C1TurnOrder::PassOver(const std::string& what) {
  const bool was_lost = tape_->IsNextLost();
  waited_ += base::TimeTicks::Now() - progress_;
  if ((!was_lost && ++forced_ > kMostForced) || waited_ > kMostWaited) {
    GiveUp(what);
    return false;
  }
  progress_ = base::TimeTicks::Now();
  stuck_ = OpenRequests();
  tape_->SkipTo(what);
  return true;
}

bool C1TurnOrder::NotYet(const std::string& what) {
  if (!tape_ || still_ || what.empty()) return false;
  const base::TimeTicks now = base::TimeTicks::Now();
  if (now - frame_asked_ > kPatience) frame_.clear();
  frame_asked_ = now;
  // The waiting begins only now, however long ago the last turn was.
  if (waiting_.empty() && frame_.empty()) progress_ = now;
  stuck_ = std::min(stuck_, OpenRequests());
  // Look() decides who goes first when others wait as well.
  if (tape_->Ask(what) == c1::TurnTape::When::kLater && waiting_.empty() && now - progress_ >= Patience() && PassOver(what)) forced_what_ = what;
  if (tape_->Ask(what) != c1::TurnTape::When::kLater) {
    if (frame_ == what) frame_.clear();
    return false;
  }
  frame_ = what;
  return true;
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
  ReleaseAnswers();
  if (tape_->done()) {
    for (auto& [number, w] : waiting_) Release(w);
    if (!answers_.empty()) LookLater(kPatienceForLost);
    return;
  }
  // One at a time: which one is next is only known when this one has begun.
  if (std::ranges::none_of(waiting_, [](const auto& w) { return w.second.released; })) {
    auto next = std::ranges::find_if(waiting_, [&](const auto& w) { return tape_->Ask(w.second.what) != When::kLater; });
    if (next != waiting_.end()) Release(next->second);
    else if (Fast()) Hurry();
  }
  if (waiting_.empty() && answers_.empty()) return;
  stuck_ = std::min(stuck_, OpenRequests());
  // One that was let go already is on its way, or its page stands still.
  auto held = std::views::filter(waiting_, [](const auto& w) { return !w.second.released; });
  if (!held.empty() && base::TimeTicks::Now() - progress_ >= Patience()) {
    // The one that comes first in the recording, so that as little as possible is passed over.
    auto first = std::ranges::min_element(held, {}, [&](const auto& w) { return tape_->DistanceOf(w.second.what).value_or(0); });
    if (base::TimeTicks::Now() - frame_asked_ > kPatience) frame_.clear();
    // A frame asks again by itself, so nobody has to be let go for it.
    const auto before = frame_.empty() ? std::nullopt : tape_->DistanceOf(frame_);
    if (before && *before < tape_->DistanceOf(first->second.what).value_or(0)) {
      if (!PassOver(frame_)) return;
      forced_what_ = std::exchange(frame_, {});
      return LookLater(kPatienceForLost);
    }
    if (!PassOver(first->second.what)) return;
    // It is still later when it is far away. Then only what never comes was passed over.
    if (tape_->Ask(first->second.what) != When::kLater) {
      forced_what_ = first->second.what;
      Release(first->second);
    }
  }
  LookLater(kPatienceForLost);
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

void C1TurnOrder::GiveUp(const std::string& instead) {
  if (gave_up_) gave_up_.Run(std::string(tape_->next()), instead);
  frame_.clear();
  tape_.reset();
  tape_.emplace();  // An empty one: nothing waits any more.
  for (auto& [number, w] : waiting_) Release(w);
  if (!answers_.empty()) LookLater(base::TimeDelta());
}

}  // namespace blink
