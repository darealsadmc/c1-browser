// Which script of the recording a script of the replay is, and which line of it a line is.
//
// Numbers of scripts differ between two runs, and code that a page makes with eval can have another text each time: another number of empty
// lines before it, or a random name in it. So a script is known by the script that made it, the place of that call and how many came from
// there before. One that nobody made is known by its text, or else by its address. src/script-table.js writes the table that is read here.
// Knows nothing of Blink or V8.
#ifndef C1_ENGINE_MADE_SCRIPTS_H_
#define C1_ENGINE_MADE_SCRIPTS_H_

#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers
#endif

#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <vector>

#include "answers.h"

namespace c1 {

// The length of a text in 16-bit units, or of a WASM module in bytes, and FNV-1a over them.
struct TextKey {
  uint32_t length = 0, hash = 0;
  bool operator==(const TextKey&) const = default;
};
template <typename Unit>
TextKey KeyOf(std::span<const Unit> units) {
  uint32_t h = 2166136261;
  for (const Unit unit : units) h = (h ^ static_cast<uint32_t>(static_cast<std::make_unsigned_t<Unit>>(unit))) * 16777619;
  return {static_cast<uint32_t>(units.size()), h};
}

// `core` is the text without white space at both ends. `before` units stand before it: `lines` ends of lines, and `columns` units on its own
// first line.
struct ScriptText {
  TextKey whole, core;
  uint32_t before = 0, lines = 0, columns = 0;
};
// What String.prototype.trim() takes away.
constexpr bool IsSpace(uint32_t c) {
  return (c >= 9 && c <= 13) || c == 32 || c == 0xa0 || c == 0x1680 || (c >= 0x2000 && c <= 0x200a) || c == 0x2028 || c == 0x2029 || c == 0x202f || c == 0x205f ||
         c == 0x3000 || c == 0xfeff;
}
template <typename Unit>
ScriptText Measure(std::span<const Unit> text) {
  auto at = [&](size_t i) { return static_cast<uint32_t>(static_cast<std::make_unsigned_t<Unit>>(text[i])); };
  ScriptText out{.whole = KeyOf(text)};
  size_t begin = 0, end = text.size();
  while (begin < end && IsSpace(at(begin))) {
    const uint32_t c = at(begin++);
    out.columns++;
    if (c != '\n' && c != 0x2028 && c != 0x2029 && (c != '\r' || (begin < end && at(begin) == '\n'))) continue;
    out.lines++;
    out.columns = 0;
  }
  while (end > begin && IsSpace(at(end - 1))) end--;
  out.before = static_cast<uint32_t>(begin);
  out.core = KeyOf(text.subspan(begin, end - begin));
  return out;
}

class MadeScripts {
 public:
  struct Entry {
    uint32_t script = 0;
    StackFrame call;  // Where the script was made that made this one; script 0 when nobody knows
    uint32_t address = 0;  // KeyOf() it, or 0
    ScriptText text;
    uint32_t table = 0;
    bool used = false;
  };

  MadeScripts();
  ~MadeScripts();

  // One table for each page, frame and worker; all numbers in it are varints, and a row is: script, maker, line, column, address, whole length,
  // whole hash, core length, core hash, before, lines, columns. No two scripts of a recording have the same number.
  // False when it is damaged; what came before the damage is kept.
  bool Load(std::span<const uint8_t> rows, uint32_t table = 0) {
    Unpacker in(rows);
    while (!in.done()) {
      Entry e;
      for (uint32_t* n : {&e.script, &e.call.script, &e.call.line, &e.call.column, &e.address, &e.text.whole.length, &e.text.whole.hash, &e.text.core.length,
                          &e.text.core.hash, &e.text.before, &e.text.lines, &e.text.columns})
        *n = static_cast<uint32_t>(in.Varint());
      if (!in.ok()) return false;
      e.table = table;
      if (e.call.script) by_maker_[e.call.script].push_back(entries_.size());
      entries_.push_back(e);
    }
    return true;
  }

  // The next script of the replay, in the order in which they arrive. `call` is where it was made, `address` a hash of its address, or 0.
  // `table` is that of its page.
  void Add(uint32_t script, const std::optional<StackFrame>& call, uint32_t address, const ScriptText& text, uint32_t table = 0) {
    Met met{.text = text};
    met.entry = Find(call, address, text, table);
    if (met.entry != kNone) {
      entries_[met.entry].used = true;
      taken_.emplace(entries_[met.entry].script, script);
    }
    met_.emplace(script, met);
  }

  // The recorded script that a script of the replay is, or null.
  const Entry* Of(uint32_t script) const {
    auto it = met_.find(script);
    return it == met_.end() || it->second.entry == kNone ? nullptr : &entries_[it->second.entry];
  }
  const ScriptText* TextOf(uint32_t script) const {
    auto it = met_.find(script);
    return it == met_.end() ? nullptr : &it->second.text;
  }
  // Whether only white space at its ends is different.
  bool HasSameText(uint32_t script) const {
    const Entry* e = Of(script);
    return e && e->text.core == met_.at(script).text.core;
  }
  // For OrderBook in src/order.js, which moves places the same way: the recorded script, whether it has the same text, and the white space
  // before it now and then. Empty when it is not known.
  std::vector<uint8_t> Told(uint32_t script) const {
    std::vector<uint8_t> out;
    const Entry* e = Of(script);
    if (!e) return out;
    const ScriptText& now = met_.at(script).text;
    for (uint32_t n : {e->script, static_cast<uint32_t>(HasSameText(script)), now.lines, now.columns, e->text.lines, e->text.columns, now.before, e->text.before}) {
      for (; n > 127; n >>= 7) out.push_back(static_cast<uint8_t>(n | 128));
      out.push_back(static_cast<uint8_t>(n));
    }
    return out;
  }
  // By how much a position in the recorded text has moved. Only right when the text is the same.
  int Shift(uint32_t script) const {
    const Entry* e = Of(script);
    return e ? static_cast<int>(met_.at(script).text.before) - static_cast<int>(e->text.before) : 0;
  }
  // The place as the recording has it. Where the text is another one, only the line is worth something.
  std::optional<StackFrame> Recorded(const StackFrame& here) const {
    const Entry* e = Of(here.script);
    if (!e) return std::nullopt;
    StackFrame out = Inside(here, met_.at(here.script).text);
    if (out.line == 1) out.column += e->text.columns;
    out.line += e->text.lines;
    out.script = e->script;
    return out;
  }

  // Whether a recorded place is this one. Nothing when the table does not know both scripts.
  std::optional<bool> Agree(const StackFrame& recorded, const StackFrame& here) const {
    if (const std::optional<StackFrame> now = Recorded(here)) return now->script == recorded.script && now->line == recorded.line && now->column == recorded.column;
    if (taken_.contains(recorded.script)) return false;
    return std::nullopt;
  }
  // Whether it is the same script with another text. Then its lines cannot be compared, and the order has to be enough.
  bool AgreeOnScript(const StackFrame& recorded, const StackFrame& here) const {
    const Entry* e = Of(here.script);
    return e && e->script == recorded.script && !HasSameText(here.script);
  }

 private:
  static constexpr size_t kNone = SIZE_MAX;
  struct Met {
    ScriptText text;
    size_t entry = kNone;
  };

  // The place counted from the first character that is not white space.
  static StackFrame Inside(StackFrame at, const ScriptText& text) {
    at.line -= std::min(at.line, text.lines);
    if (at.line == 1) at.column -= std::min(at.column, text.columns);
    return at;
  }
  size_t Find(const std::optional<StackFrame>& call, uint32_t address, const ScriptText& text, uint32_t table) const {
    auto same = [&](const Entry& e) { return e.text.core == text.core; };
    if (const Entry* maker = call ? Of(call->script) : nullptr) {
      auto it = by_maker_.find(maker->script);
      if (it == by_maker_.end()) return kNone;
      const StackFrame place = *Recorded(*call);
      auto here = [&](const Entry& e) { return e.call.line == place.line && e.call.column == place.column; };
      auto anywhere = [](const Entry&) { return true; };
      if (const size_t found = Among(it->second, here, same); found != kNone || HasSameText(call->script)) return found;
      // The maker has another text itself, so the place of the call has moved.
      return Among(it->second, anywhere, same);
    }
    auto fits = [&](const Entry& e) { return !e.used && e.table == table && !e.call.script == !call; };
    for (size_t i = 0; i < entries_.size(); i++) if (fits(entries_[i]) && same(entries_[i])) return i;
    if (call || !address) return kNone;
    for (size_t i = 0; i < entries_.size(); i++) if (fits(entries_[i]) && entries_[i].address == address) return i;
    return kNone;
  }
  // The same text first. V8 can keep the code of an eval or forget it, so one that was found before may be compiled again; it must not take
  // the place of one with another text.
  template <typename Here, typename Same>
  size_t Among(const std::vector<size_t>& made, Here here, Same same) const {
    size_t again = kNone, next = kNone;
    for (const size_t i : made) {
      const Entry& e = entries_[i];
      if (!here(e)) continue;
      if (same(e) && !e.used) return i;
      if (same(e) && again == kNone) again = i;
      if (!e.used && next == kNone) next = i;
    }
    return again != kNone ? again : next;
  }

  std::vector<Entry> entries_;
  std::unordered_map<uint32_t, std::vector<size_t>> by_maker_;
  std::unordered_map<uint32_t, uint32_t> taken_;  // Recorded script -> script of the replay
  std::unordered_map<uint32_t, Met> met_;
};
// Whether a call of the replay is from the recorded place of a run of calls.
enum class Fit { kNo, kYes, kOtherText };
inline Fit FitOf(const MadeScripts& scripts, const StackFrame& recorded, const StackFrame& here, bool otherwise) {
  const std::optional<bool> agree = scripts.Agree(recorded, here);
  if (agree.value_or(otherwise)) return Fit::kYes;
  return scripts.AgreeOnScript(recorded, here) ? Fit::kOtherText : Fit::kNo;
}

inline MadeScripts::MadeScripts() = default;
inline MadeScripts::~MadeScripts() = default;

}  // namespace c1

#endif  // C1_ENGINE_MADE_SCRIPTS_H_
