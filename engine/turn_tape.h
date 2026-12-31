// The order in which a page's code was started, read back in a replay. What can be held back asks here whether it is its turn: timers,
// messages, redraws, scripts, some events and the parser. Everything else comes when it comes, and is ticked off. Knows nothing of Blink. docs/REPLAY.md has the format.
#ifndef C1_ENGINE_TURN_TAPE_H_
#define C1_ENGINE_TURN_TAPE_H_

#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers
#endif

#include <algorithm>
#include <charconv>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "answers.h"

namespace c1 {

class TurnTape {
 public:
  // So many entries are searched. What is further away counts as unknown. Only a script is found anywhere: it has one address and runs
  // once or a few times, so another one is not taken for it, and one that is ready far too early must not run.
  static constexpr size_t kLookAhead = 256;

  TurnTape();
  ~TurnTape();

  // Entries of how many turns in a row, and what for: a text, or an empty one and the number of a text that came before, from 0.
  // False when it is damaged; what came before the damage is kept. After an entry of no turns come the answers of the network, which
  // are no turns: behind how many entries each one had arrived, counted from the one before, and its text. An engine that does not know
  // them takes that entry for the damage and has the whole order.
  bool Load(std::span<const uint8_t> tape) {
    Unpacker in(tape);
    uint32_t texts = 0;
    while (!in.done()) {
      const uint64_t count = in.Varint();
      if (in.ok() && !count) return LoadArrivals(in);
      const auto bytes = in.Text();
      uint64_t number = texts;
      if (bytes.empty()) number = in.Varint();
      else if (numbers_.emplace(std::string(bytes.begin(), bytes.end()), texts).second) {
        texts_.emplace_back(bytes.begin(), bytes.end());
        stops_.push_back(StopIn(texts_.back()));
        has_parser_ |= stops_.back().has_value();
        scripts_.emplace_back();
        lost_.push_back(false);
        texts++;
      }
      else return false;  // A text is only written once.
      if (!in.ok() || !count || number >= texts) return false;
      if (IsScript(texts_[number])) scripts_[number].push_back(turns_.size());
      turns_.push_back({static_cast<uint32_t>(number), count});
    }
    return in.ok();
  }

  enum class When { kNow, kLater, kUnknown };
  // Whether code may start for this reason now. Unknown is what the recording does not have near here; nothing can be said about it.
  When Ask(std::string_view what) const {
    const size_t at = Find(what);
    return at == turns_.size() ? When::kUnknown : at == front_ ? When::kNow : When::kLater;
  }
  // Whether an answer is there sooner than in the recording: code that ran before it then has not run yet. Never true for one that the
  // recording does not have, not that often, or only much later.
  bool IsTooEarly(std::string_view answer) const {
    auto it = arrivals_.find(answer);
    if (it == arrivals_.end() || it->second.next >= it->second.behind.size()) return false;
    const size_t behind = it->second.behind[it->second.next];
    return behind > front_ && behind - front_ <= kLookAhead;
  }
  // Code started for this reason, whether it was its turn or not. Or an answer of the network has arrived.
  void Happened(std::string_view what) {
    if (auto it = arrivals_.find(what); it != arrivals_.end()) {
      it->second.next++;
      return;
    }
    const size_t at = Find(what);
    if (at == turns_.size()) return;
    lost_[turns_[at].what] = false;
    turns_[at].left--;
    changes_++;
    SkipDone();
  }
  // What came next in the recording does not come: go on with where `what` is. When that is far away, only the next one is given up,
  // because the many between them can still come.
  void SkipTo(std::string_view what) {
    if (Ask(what) != When::kLater) return;
    const size_t at = Find(what);
    const size_t end = at - front_ < kLookAhead ? at : front_ + 1;
    for (; front_ < end; front_++) if (turns_[front_].left) lost_[turns_[front_].what] = true;
    SkipDone();
    changes_++;
  }
  // Whether something of the same name as what comes next was given up before and has not come since.
  bool IsNextLost() const { return !done() && lost_[turns_[front_].what]; }
  // How far away its turn is, in entries. Nothing when it is unknown.
  std::optional<size_t> DistanceOf(std::string_view what) const {
    const size_t at = Find(what);
    return at == turns_.size() ? std::nullopt : std::optional(at - front_);
  }

  // The parser of a document stops now and then, and other code runs before it goes on. Its turns are "parser stops 1234", with how
  // many tags it has read, and "parser goes on", both followed by where the document is, such as " in 0/1". Text is not counted,
  // because the network cuts it into other pieces each time.
  bool has_parser() const { return has_parser_; }
  // How far it reads before it stops next. Nothing when no stop is near.
  std::optional<uint64_t> StopOf(std::string_view where) const {
    const size_t at = FindStop(where);
    return at == turns_.size() ? std::nullopt : std::optional(stops_[turns_[at].what]->read);
  }
  // It has stopped behind `read` tags. Which recorded stop that was, or nothing when it did not get as far as the next one. It can be
  // further, when a script made it read on.
  std::optional<uint64_t> ParserStopped(std::string_view where, uint64_t read) {
    const std::string goes_on = "parser goes on" + std::string(where);
    std::optional<uint64_t> last;
    for (size_t at = FindStop(where); at < turns_.size(); at = FindStop(where)) {
      const uint64_t stop = stops_[turns_[at].what]->read;
      if (stop > read) break;
      // A script that let the parser go on by itself left no turn for that, and a later one is not meant.
      if (last && Find(goes_on) < at) Happened(goes_on);
      Happened(texts_[turns_[at].what]);
      last = stop;
    }
    return last;
  }
  // Another number whenever something was ticked off.
  uint64_t changes() const { return changes_; }

  bool done() const { return front_ == turns_.size(); }
  // What starts next. Empty at the end.
  std::string_view next() const { return done() ? std::string_view() : std::string_view(texts_[turns_[front_].what]); }

 private:
  struct Turn { uint32_t what; uint64_t left; };
  struct Stop { uint64_t read; std::string where; };
  struct Arrivals { std::vector<size_t> behind; size_t next = 0; };  // Of one address
  static std::optional<Stop> StopIn(std::string_view text) {
    constexpr std::string_view kStops = "parser stops ";
    if (!text.starts_with(kStops)) return std::nullopt;
    text.remove_prefix(kStops.size());
    Stop stop;
    const auto [rest, error] = std::from_chars(text.data(), text.data() + text.size(), stop.read);
    if (error != std::errc()) return std::nullopt;
    stop.where = std::string(rest, text.data() + text.size());
    return stop;
  }
  struct Hash {
    using is_transparent = void;
    size_t operator()(std::string_view s) const { return std::hash<std::string_view>()(s); }
  };
  bool LoadArrivals(Unpacker& in) {
    size_t behind = 0;
    while (!in.done()) {
      const uint64_t more = in.Varint();
      const auto text = in.Text();
      if (!in.ok() || text.empty() || more > turns_.size() - behind) return false;
      behind += more;
      arrivals_[std::string(text.begin(), text.end())].behind.push_back(behind);
    }
    return in.ok();
  }
  static bool IsScript(std::string_view text) { return text.starts_with("script "); }
  size_t Find(std::string_view what) const {
    auto it = numbers_.find(what);
    if (it == numbers_.end()) return turns_.size();
    if (IsScript(what)) {
      const auto& places = scripts_[it->second];
      const auto at = std::find_if(std::lower_bound(places.begin(), places.end(), front_), places.end(), [&](size_t i) { return turns_[i].left > 0; });
      return at == places.end() ? turns_.size() : *at;
    }
    const size_t end = std::min(turns_.size(), front_ + kLookAhead);
    for (size_t i = front_; i < end; i++) if (turns_[i].left && turns_[i].what == it->second) return i;
    return turns_.size();
  }
  size_t FindStop(std::string_view where) const {
    const size_t end = std::min(turns_.size(), front_ + kLookAhead);
    for (size_t i = front_; i < end; i++) {
      const auto& stop = stops_[turns_[i].what];
      if (turns_[i].left && stop && stop->where == where) return i;
    }
    return turns_.size();
  }
  void SkipDone() {
    while (front_ < turns_.size() && !turns_[front_].left) front_++;
  }

  std::vector<Turn> turns_;
  std::vector<std::string> texts_;
  std::vector<std::optional<Stop>> stops_;  // For each text, if it is one
  std::vector<std::vector<size_t>> scripts_;  // For each text, where it is when it names a script
  std::vector<bool> lost_;  // For each text
  std::unordered_map<std::string, uint32_t, Hash, std::equal_to<>> numbers_;
  std::unordered_map<std::string, Arrivals, Hash, std::equal_to<>> arrivals_;
  size_t front_ = 0;
  bool has_parser_ = false;
  uint64_t changes_ = 0;
};
inline TurnTape::TurnTape() = default;
inline TurnTape::~TurnTape() = default;

}  // namespace c1

#endif  // C1_ENGINE_TURN_TAPE_H_
