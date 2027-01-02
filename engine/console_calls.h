// Decides which lines of the console are written down. Knows nothing of Blink or V8, so it is tested alone.
//
// A page can write a hundred thousand lines a second, and can look at the clock before and after. So each thread has a share of time and of
// room for them that fills up again slowly. What it does not pay for is counted, by realm and method, and told as a gap. The same line again is
// counted too, and costs next to nothing: the same method at the same place with the same plain values, for the same reason.
#ifndef C1_ENGINE_CONSOLE_CALLS_H_
#define C1_ENGINE_CONSOLE_CALLS_H_

#include <algorithm>
#include <cstdint>
#include <map>
#include <string>
#include <string_view>
#include <utility>

namespace c1 {

// What a console record is, in its Type.
enum class ConsoleType : uint64_t {
  kLine = 1,      // Somebody wrote it.
  kAgain = 2,     // The line with the number Edge came again. Count is how often in all, Offset the time from the first to the last.
  kLeftOut = 3,   // Total is how many lines of a method were only counted so far.
  kHandled = 4,   // The rejection with the number Edge got a handler after all.
};
// Names of what the browser writes there itself, beside those of the methods.
inline constexpr std::string_view kUncaught = "uncaught", kRejected = "rejected";

// A share of something. It is full at first.
class ConsoleShare {
 public:
  constexpr ConsoleShare(uint64_t most, uint64_t per_second) : most_(most), per_second_(per_second), left_(static_cast<double>(most)) {}
  bool Has(uint64_t now) {
    if (now > at_) {
      if (at_) left_ = std::min(static_cast<double>(most_), left_ + static_cast<double>(now - at_) * static_cast<double>(per_second_) / 1e9);
      at_ = now;
    }
    return left_ > 0;
  }
  void Take(uint64_t amount) { left_ -= static_cast<double>(amount); }

 private:
  const uint64_t most_, per_second_;
  double left_;
  uint64_t at_ = 0;
};

// One per thread.
class ConsoleCalls {
 public:
  static constexpr uint64_t kNanoseconds = 10'000'000, kNanosecondsPerSecond = 10'000'000;
  static constexpr uint64_t kBytes = 1 << 20, kBytesPerSecond = 1 << 20;
  // What one line can take from the share. Whoever was interrupted while writing one does not pay for it.
  static constexpr uint64_t kMostForOne = 200'000;

  struct Line {
    uint32_t realm = 0;
    const char* method = nullptr;  // Compared as a pointer
    uint64_t place = 0, cause = 0;
    bool operator==(const Line&) const = default;
  };

  ConsoleCalls();
  ~ConsoleCalls();

  bool Affords(uint64_t now) {
    // Both are asked every time, because that is when they fill up.
    const bool has_time = time_.Has(now), has_room = room_.Has(now);
    return has_time && has_room;
  }
  void Paid(uint64_t ns, uint64_t bytes) {
    time_.Take(std::min(ns, kMostForOne));
    room_.Take(bytes);
  }

  // A line that was written under `record`. Only one with plain values can be seen to come again.
  void Wrote(const Line& line, uint64_t record, uint64_t now) {
    last_ = line;
    record_ = record;
    first_ = latest_ = now;
    count_ = told_ = 1;
  }
  // The next line is another one, or its values are not known to be the same.
  void Forget() { record_ = kNone; }
  bool CanRepeat(uint32_t realm, const char* method, uint64_t cause) const {
    return record_ != kNone && last_.realm == realm && last_.method == method && last_.cause == cause;
  }
  bool Repeats(uint64_t place, uint64_t now) {
    if (!place || place != last_.place) return false;
    count_++;
    latest_ = now;
    return true;
  }
  // `write(realm, record, count, ns)` for a line that came again since this was asked last. Before every other line, and from time to time.
  template <typename Write>
  void Again(Write write) {
    if (record_ == kNone || count_ == told_) return;
    told_ = count_;
    write(last_.realm, record_, count_, latest_ - first_);
  }

  void LeaveOut(uint32_t realm, std::string_view method) {
    Forget();
    auto it = left_out_.find(std::pair(realm, method));
    if (it == left_out_.end()) it = left_out_.emplace(std::pair(realm, std::string(method)), Left{}).first;
    it->second.total++;
  }
  // `write(realm, method, total)` for those that changed. The totals go on, so that a record that got lost costs nothing.
  template <typename Write>
  void LeftOut(Write write) {
    for (auto& [key, left] : left_out_) {
      if (left.total == left.told) continue;
      left.told = left.total;
      write(key.first, key.second, left.total);
    }
  }

 private:
  static constexpr uint64_t kNone = ~uint64_t{0};
  struct Left { uint64_t total = 0, told = 0; };
  struct Less {
    using is_transparent = void;
    bool operator()(const auto& a, const auto& b) const {
      return a.first != b.first ? a.first < b.first : std::string_view(a.second) < std::string_view(b.second);
    }
  };
  ConsoleShare time_{kNanoseconds, kNanosecondsPerSecond};
  ConsoleShare room_{kBytes, kBytesPerSecond};
  Line last_;
  uint64_t record_ = kNone, first_ = 0, latest_ = 0, count_ = 0, told_ = 0;
  std::map<std::pair<uint32_t, std::string>, Left, Less> left_out_;
};
// Not in the class, as Chromium wants it.
inline ConsoleCalls::ConsoleCalls() = default;
inline ConsoleCalls::~ConsoleCalls() = default;

}  // namespace c1

#endif  // C1_ENGINE_CONSOLE_CALLS_H_
