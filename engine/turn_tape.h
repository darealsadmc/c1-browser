// The order in which a page's code was started, read back in a replay. Timers and messages between threads ask here whether it is their
// turn. Everything else comes when it comes, and is ticked off. Knows nothing of Blink. docs/REPLAY.md has the format.
#ifndef C1_ENGINE_TURN_TAPE_H_
#define C1_ENGINE_TURN_TAPE_H_

#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers
#endif

#include <algorithm>
#include <cstdint>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "answers.h"

namespace c1 {

class TurnTape {
 public:
  static constexpr size_t kLookAhead = 256;  // So many entries are searched. What is further away counts as unknown.

  TurnTape();
  ~TurnTape();

  // Entries of how many turns in a row, and what for: a text, or an empty one and the number of a text that came before, from 0.
  // False when it is damaged; what came before the damage is kept.
  bool Load(std::span<const uint8_t> tape) {
    Unpacker in(tape);
    uint32_t texts = 0;
    while (!in.done()) {
      const uint64_t count = in.Varint();
      const auto bytes = in.Text();
      uint64_t number = texts;
      if (bytes.empty()) number = in.Varint();
      else if (numbers_.emplace(std::string(bytes.begin(), bytes.end()), texts).second) texts_.emplace_back(bytes.begin(), bytes.end()), texts++;
      else return false;  // A text is only written once.
      if (!in.ok() || !count || number >= texts) return false;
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
  // Code started for this reason, whether it was its turn or not.
  void Happened(std::string_view what) {
    const size_t at = Find(what);
    if (at == turns_.size()) return;
    turns_[at].left--;
    SkipDone();
  }
  // What came next in the recording does not come: go on with where `what` is.
  void SkipTo(std::string_view what) {
    if (Ask(what) == When::kLater) front_ = Find(what);
  }
  bool done() const { return front_ == turns_.size(); }
  // What starts next. Empty at the end.
  std::string_view next() const { return done() ? std::string_view() : std::string_view(texts_[turns_[front_].what]); }

 private:
  struct Turn { uint32_t what; uint64_t left; };
  struct Hash {
    using is_transparent = void;
    size_t operator()(std::string_view s) const { return std::hash<std::string_view>()(s); }
  };
  size_t Find(std::string_view what) const {
    auto it = numbers_.find(what);
    if (it == numbers_.end()) return turns_.size();
    const size_t end = std::min(turns_.size(), front_ + kLookAhead);
    for (size_t i = front_; i < end; i++) if (turns_[i].left && turns_[i].what == it->second) return i;
    return turns_.size();
  }
  void SkipDone() {
    while (front_ < turns_.size() && !turns_[front_].left) front_++;
  }

  std::vector<Turn> turns_;
  std::vector<std::string> texts_;
  std::unordered_map<std::string, uint32_t, Hash, std::equal_to<>> numbers_;
  size_t front_ = 0;
};
inline TurnTape::TurnTape() = default;
inline TurnTape::~TurnTape() = default;

}  // namespace c1

#endif  // C1_ENGINE_TURN_TAPE_H_
