// Finds the recorded answer to a call of the replayed page. One tape per realm, made from its answers by src/tape.js.
//
// Calls of an API are matched in order. Where the recording knows the line a run of calls began at, the line has to be the same. When
// two timers went off in the other order, a later run from the right line is taken and that is said. Knows nothing of Blink or V8.
#ifndef C1_ENGINE_ANSWER_TAPE_H_
#define C1_ENGINE_ANSWER_TAPE_H_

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
#include "made_scripts.h"

namespace c1 {

// How a call of the replay relates to the recording. Numbers are permanent: they are the `Type` of a Divergence record.
enum class Match : uint64_t {
  kSame = 0,
  kUnknownPage = 1,  // The recording has no page or worker with this address, or not that many.
  kNeverCalled = 2,  // The recorded page did not use this API.
  kNoneLeft = 3,     // It did, but less often.
  kNotKept = 4,      // The recording lost the answer, or it was too long.
  kOtherPlace = 5,   // No recorded call from this line is left near here.
  kOutOfOrder = 6,   // The recorded answer was given back, but the calls came in another order.
  kOtherKind = 7,    // The recorded answer does not fit: an object instead of a number, a buffer of another size.
  kOtherContent = 8, // Could only be compared, and is not the same.
  kSimilarPage = 9,  // The page has another address, for example another number in it. Said once for a page.
  kOtherText = 10,   // The recorded answer was given back in the order of the calls, because the script has another text and its lines say nothing.
  kOrderGivenUp = 11,  // Of a thread and not of an answer: too much of the recorded order never came. Nothing waits from here on.
};
// For the others the page was given the browser's own answer.
constexpr bool HandedBack(Match m) { return m == Match::kSame || m == Match::kOutOfOrder || m == Match::kOtherText; }

// Whether a value can be made again from this UTF-16 JSON. The recorder puts these where it left something out; see Inside in recorder.cc.
inline bool SaysAll(std::string_view json) {
  std::string narrow;
  for (size_t i = 0; i + 1 < json.size(); i += 2) narrow += json[i + 1] ? '?' : json[i];
  return !narrow.empty() && std::ranges::none_of(std::to_array<std::string_view>({"\"[object]\"", "\"[other]\"", "\"...\""}), [&](std::string_view left_out) { return narrow.find(left_out) != narrow.npos; });
}

// What to do with a recorded answer once the browser's own is there too.
enum class Use { kNothing, kPutInPlace, kOtherKind, kOtherContent };
// `recorded` is its text, if it has one. A number, a text, true, false, null and undefined can stand in for each other; a buffer only for
// one of the same size. A list or plain object is made again from its JSON, when that says everything. Another object is the browser's own,
// and what is read from it has answers of its own. `anything` is for the result of a promise, where nothing has to fit.
inline Use Weigh(AnswerKind kind, double number, std::string_view recorded, const Answer& real, bool only_compare, bool anything = false) {
  auto plain = [](AnswerKind k) { return k <= AnswerKind::kNumber || k == AnswerKind::kLatin1 || k == AnswerKind::kUtf16; };
  const bool same = kind == real.kind && (kind != AnswerKind::kNumber || std::bit_cast<uint64_t>(number) == std::bit_cast<uint64_t>(real.number)) &&
                    (!HasText(kind) || recorded == real.text);
  if (same) return Use::kNothing;
  if (kind == AnswerKind::kJson && !SaysAll(recorded)) return real.kind == AnswerKind::kJson ? Use::kOtherContent : Use::kOtherKind;
  const bool made = anything && (plain(kind) || kind == AnswerKind::kJson || kind == AnswerKind::kBytes);
  const bool alike = kind == AnswerKind::kJson && real.kind == AnswerKind::kJson && recorded.front() == real.text.front();
  const bool fits = made || alike || (plain(kind) && plain(real.kind)) || (kind == AnswerKind::kBytes && real.kind == AnswerKind::kBytes && recorded.size() == real.text.size());
  if (!fits) return Use::kOtherKind;
  return only_compare ? Use::kOtherContent : Use::kPutInPlace;
}

class AnswerTape {
 public:
  AnswerTape();
  ~AnswerTape();
  static constexpr size_t kLookAhead = 256;  // So many unused runs are searched for one from the right line.

  struct Run {
    uint64_t first;
    uint64_t bits;  // Of the number, or where the text begins in the tape, or its hash when only that was kept
    uint32_t count, size;
    StackFrame place;
    AnswerKind kind;
    AnswerKind of;  // With kDigest: the kind of the text
    bool has_place, used;
  };
  struct Found { Match match; C1_RAW const Run* run; };  // `run` is what the recording has here, also when it was not used. Null if nothing.

  // Knows which recorded script a script of this run is. Has to stay where it is.
  void Follow(const MadeScripts& scripts) { made_ = &scripts; }
  // `tape` has to stay where it is. False when it is damaged; what came before the damage is kept.
  bool Load(std::span<const uint8_t> tape) {
    tape_ = tape;
    Unpacker in(tape);
    std::unordered_map<uint64_t, Track*> numbers;
    std::unordered_map<uint64_t, Text> texts;
    while (!in.done()) {
      const uint64_t head = in.Varint();
      if (!head) {
        const uint64_t number = in.Varint();
        const auto name = in.Text();
        if (in.ok()) numbers[number] = &tracks_[std::string(name.begin(), name.end())];
        continue;
      }
      Run run{};
      run.first = in.Varint();
      const uint64_t count = in.Varint();
      run.has_place = head & 1;
      if (run.has_place) {
        for (uint32_t* n : {&run.place.script, &run.place.line, &run.place.column}) *n = static_cast<uint32_t>(in.Varint());
      }
      const bool whole = ReadAnswer(in, texts, run);
      auto it = numbers.find(head >> 2);
      if (!in.ok() || !whole || it == numbers.end() || !count || count > UINT32_MAX) return false;
      run.count = static_cast<uint32_t>(count);
      if (!Append(*it->second, run)) return false;
    }
    return in.ok();
  }

  // `place()` gives the line that calls, or nothing when V8 cannot be asked.
  template <typename Place>
  Found Next(std::string_view api, Place place) { return Look(api, place, true); }
  // The same without using it up.
  template <typename Place>
  Found Peek(std::string_view api, Place place) { return Look(api, place, false); }

  std::string_view TextOf(const Run& run) const {
    const auto bytes = tape_.subspan(static_cast<size_t>(run.bits), run.size);
    return {reinterpret_cast<const char*>(bytes.data()), bytes.size()};
  }
  static double NumberOf(const Run& run) { return std::bit_cast<double>(run.bits); }
  // Whether `real` is the answer of which the recording only has the digest.
  static bool IsDigestOf(const Run& run, const Answer& real) {
    return run.kind == AnswerKind::kDigest && run.of == real.kind && run.size == real.text.size() && run.bits == HashText(real.text);
  }

 private:
  struct Text { AnswerKind kind; uint64_t at; uint32_t size; };
  struct Track {
    std::vector<Run> runs;
    size_t front = 0, now = 0;  // The first run that is not used, and the one being used
    uint32_t left = 0;          // How many calls that one still answers
  };
  struct NameHash {
    using is_transparent = void;
    size_t operator()(std::string_view s) const { return std::hash<std::string_view>()(s); }
  };

  template <typename Place>
  Found Look(std::string_view api, Place place, bool use) {
    auto it = tracks_.find(api);
    if (it == tracks_.end()) return {Match::kNeverCalled, nullptr};
    Track& t = it->second;
    // Inside a run every answer is the same, so only its beginning is checked.
    if (t.left) { t.left -= use; return Give(t, t.now); }
    SkipUsed(t);
    if (t.front == t.runs.size()) return {Match::kNoneLeft, t.runs.empty() ? nullptr : &t.runs.back()};
    if (!t.runs[t.front].has_place) return use ? Take(t, t.front) : Give(t, t.front);
    const std::optional<StackFrame> here = place();
    const Fit first = here ? FitTo(t.runs[t.front].place, *here) : Fit::kYes;
    const Match said = first == Fit::kOtherText ? Match::kOtherText : Match::kSame;
    if (first != Fit::kNo) return use ? Take(t, t.front, said, here) : Give(t, t.front, said);
    size_t seen = 0;
    for (size_t i = t.front + 1; i < t.runs.size() && seen < kLookAhead; i++) {
      if (t.runs[i].used) continue;
      seen++;
      if (t.runs[i].has_place && FitTo(t.runs[i].place, *here) != Fit::kNo) return use ? Take(t, i, Match::kOutOfOrder, here) : Give(t, i, Match::kOutOfOrder);
    }
    const Run* expected = &t.runs[t.front];
    // Runs whose line never comes again would fill the window in the end.
    if (use && seen == kLookAhead) t.runs[t.front].used = true;
    return {Match::kOtherPlace, expected};
  }

  bool ReadAnswer(Unpacker& in, std::unordered_map<uint64_t, Text>& texts, Run& run) {
    run.kind = static_cast<AnswerKind>(in.Byte());
    if (run.kind == AnswerKind::kInteger || run.kind == AnswerKind::kNumber) {
      run.bits = std::bit_cast<uint64_t>(run.kind == AnswerKind::kInteger ? in.Integer() : in.Double());
      run.kind = AnswerKind::kNumber;
      return true;
    }
    const bool known = run.kind == AnswerKind::kKnown;
    if (run.kind == AnswerKind::kDigest) {
      run.of = static_cast<AnswerKind>(in.Byte());
      const uint64_t size = in.Varint();
      run.size = static_cast<uint32_t>(size);
      run.bits = std::bit_cast<uint64_t>(in.Double());
      return HasText(run.of) && size <= UINT32_MAX;
    }
    if (!known && !HasText(run.kind)) return run.kind <= AnswerKind::kNotKept;
    const uint64_t number = in.Varint();
    if (!known) {
      const auto text = in.Text();
      if (!in.ok() || text.size() > UINT32_MAX) return false;
      const Text found{run.kind, static_cast<uint64_t>(text.data() - tape_.data()), static_cast<uint32_t>(text.size())};
      run.bits = found.at;
      run.size = found.size;
      if (number) texts[number] = found;
      return true;
    }
    auto it = texts.find(number);
    if (it == texts.end()) return false;
    run.kind = it->second.kind;
    run.bits = it->second.at;
    run.size = it->second.size;
    return true;
  }
  // A lost record leaves a hole in the numbers of the calls. The hole answers "not kept", so that what follows stays in step.
  static bool Append(Track& t, const Run& run) {
    const uint64_t next = t.runs.empty() ? 0 : t.runs.back().first + t.runs.back().count;
    if (run.first < next || run.first - next > UINT32_MAX) return false;
    if (run.first > next) t.runs.push_back({.first = next, .bits = 0, .count = static_cast<uint32_t>(run.first - next), .size = 0, .place = {}, .kind = AnswerKind::kNotKept, .of = {}, .has_place = false, .used = false});
    t.runs.push_back(run);
    return true;
  }
  // The number of a script can differ from run to run, so it is learned from the first call that agrees on line and column.
  Fit FitTo(const StackFrame& recorded, const StackFrame& here) const {
    return made_ ? FitOf(*made_, recorded, here, Agree(recorded, here)) : Agree(recorded, here) ? Fit::kYes : Fit::kNo;
  }
  bool Agree(const StackFrame& recorded, const StackFrame& here) const {
    if (recorded.line != here.line || recorded.column != here.column) return false;
    auto it = scripts_.find(recorded.script);
    return it == scripts_.end() || it->second == here.script;
  }
  Found Take(Track& t, size_t i, Match match = Match::kSame, std::optional<StackFrame> here = {}) {
    Run& run = t.runs[i];
    if (here && run.has_place) scripts_.emplace(run.place.script, here->script);
    run.used = true;
    t.now = i;
    t.left = run.count - 1;
    return Give(t, i, match);
  }
  static Found Give(const Track& t, size_t i, Match match = Match::kSame) {
    const Run& run = t.runs[i];
    return {run.kind == AnswerKind::kNotKept || run.kind == AnswerKind::kDigest ? Match::kNotKept : match, &run};
  }
  static void SkipUsed(Track& t) {
    while (t.front < t.runs.size() && t.runs[t.front].used) t.front++;
  }

  C1_RAW std::span<const uint8_t> tape_;
  std::unordered_map<std::string, Track, NameHash, std::equal_to<>> tracks_;
  std::unordered_map<uint32_t, uint32_t> scripts_;
  C1_RAW const MadeScripts* made_ = nullptr;
};
inline AnswerTape::AnswerTape() = default;
inline AnswerTape::~AnswerTape() = default;

}  // namespace c1

#endif  // C1_ENGINE_ANSWER_TAPE_H_
