#include "made_scripts.h"

#include <cstdio>
#include <cstdlib>
#include <string>
#include <string_view>

#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

ScriptText Text(std::string_view text) { return Measure(std::span(text.data(), text.size())); }

struct Table {
  void Put(uint64_t n) {
    for (; n > 127; n >>= 7) bytes.push_back(static_cast<uint8_t>(n | 128));
    bytes.push_back(static_cast<uint8_t>(n));
  }
  void Row(uint32_t script, StackFrame call, uint32_t address, std::string_view text) {
    const ScriptText t = Text(text);
    for (const uint32_t n : {script, call.script, call.line, call.column, address, t.whole.length, t.whole.hash, t.core.length, t.core.hash, t.before, t.lines, t.columns}) Put(n);
  }
  std::vector<uint8_t> bytes;
};
bool Same(const std::optional<StackFrame>& a, StackFrame b) { return a && a->script == b.script && a->line == b.line && a->column == b.column; }

void Measures() {
  const ScriptText none = Text("f()"), lines = Text("\n\r\n  f()\n ");
  CHECK(none.whole == none.core && !none.lines && !none.columns);
  CHECK(lines.core == none.core && lines.lines == 2 && lines.columns == 2 && lines.whole.length == 10);
  CHECK(Text("\r\rf()").lines == 2 && Text("").core.length == 0 && Text(" \n ").core.length == 0);
  const std::u16string wide = u"\u2028\u3000f()";
  const ScriptText far = Measure(std::span(wide.data(), wide.size()));
  CHECK(far.core == none.core && far.lines == 1 && far.columns == 1);
  // The same units give the same key, however V8 keeps them.
  const std::string narrow = "\xE9()";
  const std::u16string same = u"\u00E9()";
  CHECK(Text(narrow).whole == Measure(std::span(same.data(), same.size())).whole);
}

// BotGuard's hidden script: the same text after another number of empty lines, and code that it makes itself.
void OtherLines() {
  Table table;
  table.Row(10, {}, 7, "loader");
  table.Row(11, {10, 3, 5}, 0, "\n\n\nbody");
  table.Row(12, {11, 5, 9}, 0, "small");
  table.Row(13, {11, 4, 9}, 0, "first line");
  MadeScripts made;
  CHECK(made.Load(table.bytes));
  made.Add(20, {}, 7, Text("loader"));
  made.Add(21, StackFrame{20, 3, 5}, 0, Text("\n  body"));
  CHECK(made.Of(21)->script == 11 && made.HasSameText(21));
  CHECK(Same(made.Recorded({21, 3, 9}), {11, 5, 9}));
  CHECK(Same(made.Recorded({21, 2, 11}), {11, 4, 9}));  // Two columns are only on the first line of the code
  made.Add(22, StackFrame{21, 3, 9}, 0, Text("small"));
  made.Add(23, StackFrame{21, 2, 11}, 0, Text("first line"));
  CHECK(made.Of(22)->script == 12 && made.Of(23)->script == 13);
  CHECK(made.Shift(21) == 0 && made.Told(21) == std::vector<uint8_t>({11, 1, 1, 2, 3, 0, 3, 3}));
  CHECK(made.Agree({11, 5, 9}, {21, 3, 9}) == true && made.Agree({11, 5, 9}, {21, 4, 9}) == false);
  CHECK(made.Agree({11, 5, 9}, {99, 5, 9}) == false);  // Unknown now, but the recorded one was found elsewhere
  CHECK(!made.Agree({98, 1, 1}, {99, 1, 1}));
}

// A random name or number in the text: the maker, the place and the how-many-th are enough.
void OtherText() {
  Table table;
  table.Row(1, {}, 0, "maker");
  for (uint32_t i = 0; i < 3; i++) table.Row(2 + i, {1, 2, 2}, 0, "var a" + std::to_string(i));
  table.Row(5, {1, 9, 9}, 0, "elsewhere");
  table.Row(6, {3, 1, 40}, 0, "inner");
  MadeScripts made;
  CHECK(made.Load(table.bytes));
  made.Add(1, {}, 0, Text("maker"));
  made.Add(7, StackFrame{1, 2, 2}, 0, Text("var b77"));
  made.Add(8, StackFrame{1, 9, 9}, 0, Text("elsewhere"));
  made.Add(9, StackFrame{1, 2, 2}, 0, Text("var b78"));
  CHECK(made.Of(7)->script == 2 && made.Of(8)->script == 5 && made.Of(9)->script == 3);
  CHECK(!made.HasSameText(9) && made.AgreeOnScript({3, 1, 40}, {9, 1, 44}) && !made.AgreeOnScript({2, 1, 40}, {9, 1, 44}));
  made.Add(10, StackFrame{9, 1, 44}, 0, Text("inner"));  // The place moved with the longer name
  CHECK(made.Of(10)->script == 6);
  made.Add(11, StackFrame{1, 2, 2}, 0, Text("var b79"));
  made.Add(12, StackFrame{1, 2, 2}, 0, Text("var b80"));
  CHECK(made.Of(11)->script == 4 && !made.Of(12));
}

// V8 compiled an eval twice here and once there.
void Again() {
  Table table;
  table.Row(1, {}, 0, "maker");
  for (const uint32_t i : {2, 3, 4}) table.Row(i, {1, 2, 2}, 0, i == 3 ? "b" : i == 2 ? "a" : "c");
  MadeScripts made;
  CHECK(made.Load(table.bytes, 1));
  made.Add(1, {}, 0, Text("maker"), 1);
  for (const auto& [script, text] : {std::pair(5, "a"), {6, "a"}, {7, "c"}, {8, "new"}}) made.Add(script, StackFrame{1, 2, 2}, 0, Text(text), 1);
  CHECK(made.Of(5)->script == 2 && made.Of(6)->script == 2 && made.Of(7)->script == 4 && made.Of(8)->script == 3);
  made.Add(9, {}, 0, Text("maker"), 2);  // Another page's
  CHECK(!made.Of(9));
}

// The order in which scripts of a page arrive depends on the network.
void NobodyMade() {
  Table table;
  table.Row(1, {}, 100, "a");
  table.Row(2, {}, 200, "b");
  table.Row(3, {}, 0, "b");
  MadeScripts made;
  CHECK(made.Load(table.bytes));
  made.Add(5, {}, 200, Text("another b"));
  made.Add(6, {}, 100, Text("a"));
  made.Add(7, {}, 0, Text("b"));
  made.Add(8, {}, 0, Text("new"));
  CHECK(made.Of(5)->script == 2 && made.Of(6)->script == 1 && made.Of(7)->script == 3 && !made.Of(8));
}

void Damaged() {
  Table table;
  table.Row(1, {}, 0, "a");
  table.Row(2, {}, 0, "b");
  table.bytes.pop_back();
  MadeScripts made;
  CHECK(!made.Load(table.bytes));
  made.Add(5, {}, 0, Text("a"));
  CHECK(made.Of(5)->script == 1);
  MadeScripts empty;
  CHECK(empty.Load({}) && !empty.Of(1) && !empty.Agree({1, 1, 1}, {1, 1, 1}));
}

int main() {
  Measures();
  OtherLines();
  OtherText();
  Again();
  NobodyMade();
  Damaged();
  std::puts("made scripts: all passed");
}
