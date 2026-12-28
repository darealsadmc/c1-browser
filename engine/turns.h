// The order in which the browser started a page's code: timers, events, messages, answers, frames. One entry for each time the browser
// called into JavaScript, so that two runs can be compared. docs/REPLAY.md has the format.
#ifndef C1_ENGINE_TURNS_H_
#define C1_ENGINE_TURNS_H_

#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers
#endif

#include <cstdint>
#include <span>
#include <vector>

#include "answers.h"

namespace c1 {

class Turns {
 public:
  static constexpr size_t kFull = 900;

  Turns();
  ~Turns();

  // `cause` is the number of a Cause record. True when enough has come together to be written.
  bool Add(uint64_t cause, uint64_t now_ns) {
    const uint64_t now = now_ns / 1000;
    turns_++;
    if (cause == cause_ && count_) { count_++; last_ = now; return false; }
    Close();
    cause_ = cause;
    count_ = 1;
    begin_ = last_ = now;
    return packed_.out().size() >= kFull;
  }

  // `write(first, bytes)`: `first` is the number of the first turn in it, counted from 0.
  template <typename Write>
  void Flush(Write write) {
    Close();
    if (packed_.out().empty()) return;
    write(written_, std::span<const uint8_t>(packed_.out()));
    packed_.out().clear();
    written_ = turns_;
    before_ = 0;  // Every record can be read without the one before it.
  }

 private:
  // Cause, how many turns in a row it had, when the first began after the last entry's end, and how long until the last one began.
  void Close() {
    if (!count_) return;
    packed_.Varint(cause_);
    packed_.Varint(count_);
    packed_.Varint(begin_ - before_);
    if (count_ > 1) packed_.Varint(last_ - begin_);
    before_ = last_;
    count_ = 0;
  }

  Packer packed_;
  uint64_t cause_ = 0, count_ = 0, begin_ = 0, last_ = 0, before_ = 0;
  uint64_t turns_ = 0, written_ = 0;
};
inline Turns::Turns() = default;
inline Turns::~Turns() = default;

}  // namespace c1

#endif  // C1_ENGINE_TURNS_H_
