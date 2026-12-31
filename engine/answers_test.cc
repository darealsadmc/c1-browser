#include "answer_tape.h"
#include "answers.h"
#include "tapes.h"
#include "turn_tape.h"
#include "turns.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <map>
#include <memory>
#include <new>

#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

static_assert(Answered("Performance", "now") && Answered("Navigator", "get userAgent") && Answered("Document", "get cookie") && Answered("DOMRectReadOnly", "get top"));
static_assert(Answered("Performance", "toJSON") && Answered("Animation", "get startTime") && Answered("Animation", "get currentTime") && !Answered("Animation", "set currentTime") && !Answered("Animation", "play"));
static_assert(!Answered("Document", "set cookie") && !Answered("", "AudioContext") && !Answered("AudioContext", "AudioContext") && !Answered("Document", "createElement") && !Answered("Window", "get localStorage"));
static_assert(FilledArgument("Crypto.getRandomValues") == 0 && FilledArgument("WebGL2RenderingContext.readPixels") == 6 && FilledArgument("AnalyserNode.getByteFrequencyData") == 0 && FilledArgument("Crypto.randomUUID") == -1);
static_assert(WithoutNonce("https://a.b/c?d#e") == "https://a.b/c" && WithoutNonce("blob:https://a.b/123-4") == "blob:https://a.b" && WithoutNonce("about:blank") == "about:blank");

// Collects what a log writes. `long_texts` are put in front, as src/tape.js does when it makes a tape.
struct Sink : AnswerSink {
  void Entries(std::span<const uint8_t> packed) override { bytes.insert(bytes.end(), packed.begin(), packed.end()); records++; }
  void Text(uint64_t, AnswerKind, std::string_view) override { texts++; }
  uint64_t Room() const override { return room; }
  std::vector<uint8_t> bytes;
  uint64_t room = 0;
  int records = 0, texts = 0;
};
Answer Number(double n) { return {AnswerKind::kNumber, n, {}}; }
Answer Text(std::string s) { return {AnswerKind::kLatin1, 0, std::move(s)}; }

struct Page {
  Sink sink;
  Allowance allowance;
  AnswerLog log{sink, allowance};
  void Call(std::string_view api, Answer a, std::optional<StackFrame> place = {}, bool real = false) {
    log.Add(HashText(api), std::move(a), real, [] { return 1; }, [&] { return api; }, [&] { return place; });
  }
};
auto At(uint32_t script, uint32_t line) { return [=] { return std::optional<StackFrame>({script, line, 1}); }; }
double Next(AnswerTape& tape, std::string_view api, uint32_t script, uint32_t line, Match match = Match::kSame) {
  const auto found = tape.Next(api, At(script, line));
  if (found.match != match) std::printf("%d instead of %d\n", static_cast<int>(found.match), static_cast<int>(match));
  CHECK(found.match == match);
  return found.run ? AnswerTape::NumberOf(*found.run) : -1;
}

void Numbers() {
  Packer p;
  const double all[] = {0, -0.0, 1, -1, 0.5, 2147483647, -2147483648.0, 2147483648.0, 1798484265288.0, 1e300, INFINITY, -INFINITY};
  for (double v : all) p.Number(v);
  p.Number(NAN);
  Unpacker in(p.out());
  for (double v : all) {
    const auto kind = static_cast<AnswerKind>(in.Byte());
    const double back = kind == AnswerKind::kInteger ? in.Integer() : in.Double();
    CHECK(back == v && std::signbit(back) == std::signbit(v));
  }
  CHECK(static_cast<AnswerKind>(in.Byte()) == AnswerKind::kNumber && std::isnan(in.Double()) && in.done() && in.ok());
  for (uint64_t v : {uint64_t{0}, uint64_t{127}, uint64_t{128}, ~uint64_t{0}}) { Packer q; q.Varint(v); CHECK(Unpacker(q.out()).Varint() == v); }
}

void InOrder() {
  Page page;
  // A loop that waits for a clock: 100,000 calls, 10 different answers.
  for (int i = 0; i < 100000; i++) page.Call("Performance.now", Number(i / 10000 * 0.1), StackFrame{7, 3, 1});
  page.Call("Navigator.get userAgent", Text("Mozilla"), StackFrame{7, 4, 1});
  page.log.Flush();
  page.Call("Navigator.get userAgent", Text("Mozilla"), StackFrame{7, 5, 1});
  page.Call("Screen.get width", Number(1920));
  page.Call("Navigator.get gpu", {AnswerKind::kObject, 0, {}});
  page.log.Flush();
  CHECK(page.sink.records == 2 && page.sink.bytes.size() < 400);

  AnswerTape tape;
  CHECK(tape.Load(page.sink.bytes));
  for (int i = 0; i < 100000; i++) CHECK(Next(tape, "Performance.now", 9, 3) == i / 10000 * 0.1);
  Next(tape, "Performance.now", 9, 3, Match::kNoneLeft);
  for (uint32_t line : {4u, 5u}) {
    const auto found = tape.Next("Navigator.get userAgent", At(9, line));
    CHECK(found.match == Match::kSame && found.run->kind == AnswerKind::kLatin1 && tape.TextOf(*found.run) == "Mozilla");
  }
  CHECK(Next(tape, "Screen.get width", 9, 9) == 1920);  // No line was recorded, so none is asked for.
  CHECK(tape.Next("Navigator.get gpu", At(9, 9)).run->kind == AnswerKind::kObject);
  CHECK(tape.Next("Navigator.get onLine", At(9, 9)).match == Match::kNeverCalled);
}

// Code that never ends is ended from outside, without a last Flush().
void Endless() {
  Page page;
  page.Call("Math.random", {AnswerKind::kBytes, 0, "12345678"});
  for (int i = 0; i < 1000; i++) page.Call("Performance.now", Number(i));
  AnswerTape tape;
  CHECK(page.sink.records > 5 && tape.Load(page.sink.bytes));
  CHECK(tape.Next("Math.random", At(1, 1)).match == Match::kSame);
  for (int i = 0; i < 900; i++) CHECK(Next(tape, "Performance.now", 1, 1) == i);
}

// Slow code that never ends must not keep answers back for long, however little it asks.
void Slow() {
  Page page;
  for (uint64_t i = 0; i < 10; i++) page.log.Add(1, Number(static_cast<double>(i)), false, [i] { return 1'000'000'000 + i * 30'000'000; }, [] { return "Performance.now"; }, [] { return std::optional<StackFrame>(); });
  CHECK(page.sink.records == 2);
}

// Finding out what comes must not use it up.
void Peeking() {
  Page page;
  page.Call("URL.createObjectURL", Text("blob:a/1"), StackFrame{1, 1, 1});
  page.Call("URL.createObjectURL", Text("blob:a/2"), StackFrame{1, 2, 1});
  page.log.Flush();
  AnswerTape tape;
  CHECK(tape.Load(page.sink.bytes));
  for (int i = 0; i < 2; i++) CHECK(tape.TextOf(*tape.Peek("URL.createObjectURL", At(1, 1)).run) == "blob:a/1");
  CHECK(tape.TextOf(*tape.Peek("URL.createObjectURL", At(1, 2)).run) == "blob:a/2");
  CHECK(tape.TextOf(*tape.Next("URL.createObjectURL", At(1, 1)).run) == "blob:a/1" && tape.TextOf(*tape.Peek("URL.createObjectURL", At(1, 2)).run) == "blob:a/2");
  CHECK(tape.Peek("Date.now", At(1, 2)).match == Match::kNeverCalled);
}

void Turning() {
  Packer p;
  auto put = [&](uint64_t count, std::string_view text, uint64_t number = 0) { p.Varint(count); p.Text(text); if (text.empty()) p.Varint(number); };
  put(1, "script a");
  put(2, "timer x");
  put(1, "timer y");
  put(1, "", 1);
  put(1, "message");
  using When = TurnTape::When;
  TurnTape tape;
  CHECK(tape.Load(p.out()) && tape.Ask("script a") == When::kNow && tape.Ask("timer x") == When::kLater && tape.Ask("click") == When::kUnknown);
  for (const char* what : {"script a", "timer x", "click"}) tape.Happened(what);
  CHECK(tape.Ask("timer x") == When::kNow && tape.Ask("timer y") == When::kLater);
  tape.Happened("timer y");  // Before its turn: then it is not waited for.
  tape.Happened("timer x");
  CHECK(tape.Ask("timer y") == When::kUnknown && tape.Ask("timer x") == When::kNow && tape.Ask("message") == When::kLater);
  tape.SkipTo("message");
  CHECK(tape.Ask("message") == When::kNow && tape.Ask("timer x") == When::kUnknown && !tape.done());
  tape.Happened("message");
  CHECK(tape.done() && tape.Ask("message") == When::kUnknown);
  for (size_t cut = 0; cut < p.out().size(); cut++) { TurnTape damaged; damaged.Load(std::span<const uint8_t>(p.out()).first(cut)); }
  Packer wrong;
  wrong.Varint(1);
  wrong.Text("");
  wrong.Varint(7);  // No such text
  CHECK(!TurnTape().Load(wrong.out()));
  CHECK(!tape.has_parser());
}

// Answers of the network do not come before the code that ran before them, and nothing waits for them.
void Arriving() {
  Packer p;
  auto turn = [&](std::string_view text) { p.Varint(1); p.Text(text); };
  auto arrival = [&](uint64_t more, std::string_view text) { p.Varint(more); p.Text(text); };
  for (const char* what : {"script a", "timer x", "timer y"}) turn(what);
  const size_t turns_alone = p.out().size();
  p.Varint(0);
  arrival(0, "network /first");
  arrival(2, "network /image");
  arrival(1, "network /image");
  using When = TurnTape::When;
  TurnTape tape;
  CHECK(tape.Load(p.out()) && tape.Ask("script a") == When::kNow && tape.Ask("network /image") == When::kUnknown);
  CHECK(!tape.IsTooEarly("network /first") && tape.IsTooEarly("network /image") && !tape.IsTooEarly("network /other"));
  tape.Happened("script a");
  CHECK(tape.IsTooEarly("network /image"));
  tape.Happened("timer x");
  CHECK(!tape.IsTooEarly("network /image") && tape.Ask("timer y") == When::kNow);
  tape.Happened("network /image");
  CHECK(tape.IsTooEarly("network /image") && tape.Ask("timer y") == When::kNow);
  tape.Happened("timer y");
  CHECK(!tape.IsTooEarly("network /image") && tape.done());
  for (int i = 0; i < 3; i++) tape.Happened("network /image");  // More often than recorded
  CHECK(!tape.IsTooEarly("network /image"));
  Packer many;
  for (size_t i = 0; i < TurnTape::kLookAhead + 2; i++) { many.Varint(1); many.Text("timer " + std::to_string(i)); }
  many.Varint(0);
  many.Varint(TurnTape::kLookAhead + 1);
  many.Text("network /late");
  TurnTape late;
  CHECK(late.Load(many.out()) && !late.IsTooEarly("network /late"));  // Too far away to be waited for
  late.Happened("timer 0");
  CHECK(late.IsTooEarly("network /late"));
  for (size_t cut = turns_alone; cut < p.out().size(); cut++) {
    TurnTape damaged;
    damaged.Load(std::span<const uint8_t>(p.out()).first(cut));
    CHECK(damaged.Ask("timer y") == When::kLater);
  }
  Packer far;
  far.Varint(1);
  far.Text("script a");
  far.Varint(0);
  far.Varint(2);  // There is only one entry.
  far.Text("network /a");
  CHECK(!TurnTape().Load(far.out()));
}

// Where a parser stopped, in two documents of one thread.
// A turn tape of these texts, each once.
std::vector<uint8_t> TapeOf(std::initializer_list<std::string> turns) {
  Packer p;
  std::map<std::string, uint64_t> known;
  for (const std::string& text : turns) {
    p.Varint(1);
    const auto [it, fresh] = known.emplace(text, known.size());
    p.Text(fresh ? text : "");
    if (!fresh) p.Varint(it->second);
  }
  return p.out();
}

void Missing() {
  using When = TurnTape::When;
  {
    // What was passed over once is known, until it comes after all.
    const std::vector<uint8_t> bytes = TapeOf({"event a", "timer x", "event a", "timer x", "event b", "event a", "timer x"});
    TurnTape tape;
    CHECK(tape.Load(bytes) && !tape.IsNextLost());
    tape.SkipTo("timer x");
    CHECK(tape.next() == "timer x" && !tape.IsNextLost());
    tape.Happened("timer x");
    CHECK(tape.next() == "event a" && tape.IsNextLost());
    tape.SkipTo("timer x");
    tape.Happened("timer x");
    CHECK(tape.next() == "event b" && !tape.IsNextLost());
    tape.Happened("event a");
    tape.Happened("event b");
    CHECK(tape.next() == "timer x");
    tape.Happened("timer x");
    CHECK(tape.done() && !tape.IsNextLost());
  }
  {
    // A script is found however far away it is, and nothing else is.
    Packer p;
    p.Varint(1);
    p.Text("event a");
    p.Varint(1);
    p.Text("timer x");
    for (int i = 0; i < 1000; i++) {
      p.Varint(1);
      p.Text("");
      p.Varint(i % 2);
    }
    for (const char* last : {"script https://t.example/s.js", "timer z"}) {
      p.Varint(1);
      p.Text(last);
    }
    TurnTape tape;
    CHECK(tape.Load(p.out()));
    const std::string script = "script https://t.example/s.js";
    CHECK(tape.Ask(script) == When::kLater && tape.DistanceOf(script) == size_t{1002} && tape.Ask("timer z") == When::kUnknown);
    // To pass over all of them for it would lose the order of what still comes.
    tape.SkipTo(script);
    CHECK(tape.next() == "timer x" && tape.DistanceOf(script) == size_t{1001});
    tape.SkipTo("event a");
    CHECK(tape.next() == "event a" && tape.IsNextLost());
    // It ran although it was not its turn: it is not waited for again.
    tape.Happened(script);
    CHECK(tape.Ask(script) == When::kUnknown);
  }
}

void Parsers() {
  Packer p;
  auto put = [&](uint64_t count, std::string_view text) { p.Varint(count); p.Text(text); };
  auto again = [&](uint64_t count, uint64_t number) { p.Varint(count); p.Text(""); p.Varint(number); };
  put(1, "parser stops 100");          // 0
  put(1, "timer x");                   // 1
  put(1, "parser goes on");            // 2
  put(1, "parser stops 40 in 0/1");    // 3
  put(1, "parser stops 250");          // 4
  again(1, 1);
  again(1, 2);
  put(1, "parser stops 300");          // 5
  put(1, "script b");                  // 6
  using When = TurnTape::When;
  TurnTape tape;
  CHECK(tape.Load(p.out()) && tape.has_parser());
  CHECK(tape.StopOf("") == 100u && tape.StopOf(" in 0/1") == 40u && !tape.StopOf(" in 0/2"));
  // Too early: the answer came in smaller pieces. Nothing is ticked off.
  CHECK(!tape.ParserStopped("", 60) && tape.StopOf("") == 100u && tape.Ask("timer x") == When::kLater);
  // A script made it read on, so it is a little further.
  const uint64_t before = tape.changes();
  CHECK(tape.ParserStopped("", 104) == 100u && tape.changes() != before);
  CHECK(tape.Ask("timer x") == When::kNow && tape.Ask("parser goes on") == When::kLater);
  tape.Happened("timer x");
  CHECK(tape.Ask("parser goes on") == When::kNow && tape.DistanceOf("script b") == 6u && !tape.DistanceOf("click"));
  tape.Happened("parser goes on");
  CHECK(tape.ParserStopped(" in 0/1", 40) == 40u);
  // Past two stops at once: what was between them for the parser is done, what other code did is still to come.
  CHECK(tape.ParserStopped("", 500) == 300u && !tape.StopOf(""));
  CHECK(tape.Ask("timer x") == When::kNow && tape.Ask("script b") == When::kLater);
  tape.Happened("timer x");
  CHECK(tape.Ask("script b") == When::kNow);
  // A script let it go on between the first two, so the only "goes on" belongs to the third stop.
  Packer q;
  for (const char* text : {"parser stops 1", "parser stops 2", "timer y", "parser stops 3", "parser goes on"}) {
    q.Varint(1);
    q.Text(text);
  }
  TurnTape by_script;
  CHECK(by_script.Load(q.out()) && by_script.ParserStopped("", 2) == 2u && by_script.Ask("parser goes on") == When::kLater);
  // Texts that only look like a stop.
  for (const char* text : {"parser stops ", "parser stops x", "parser stops 99999999999999999999999"}) {
    Packer odd;
    odd.Varint(1);
    odd.Text(text);
    TurnTape strange;
    CHECK(strange.Load(odd.out()) && !strange.has_parser() && strange.Ask(text) == When::kNow);
  }
}

void OtherWay() {
  Page page;
  for (uint32_t line = 1; line <= 5; line++) page.Call("Date.now", Number(line * 100), StackFrame{7, line, 1});
  page.log.Flush();
  AnswerTape tape;
  CHECK(tape.Load(page.sink.bytes));
  CHECK(Next(tape, "Date.now", 20, 1) == 100);
  CHECK(Next(tape, "Date.now", 20, 77, Match::kOtherPlace) == 200);  // Nothing was used up.
  CHECK(Next(tape, "Date.now", 21, 2, Match::kOtherPlace) == 200);   // The same line of another script
  CHECK(Next(tape, "Date.now", 20, 4, Match::kOutOfOrder) == 400);   // Two timers went off the other way round.
  CHECK(Next(tape, "Date.now", 20, 2) == 200 && Next(tape, "Date.now", 20, 3) == 300 && Next(tape, "Date.now", 20, 5) == 500);
  Next(tape, "Date.now", 20, 5, Match::kNoneLeft);

  // Lines that never come again must not use up the window for ever.
  Page many;
  for (uint32_t line = 1; line <= 2000; line++) many.Call("Date.now", Number(line), StackFrame{1, line, 1});
  many.log.Flush();
  AnswerTape far;
  CHECK(far.Load(many.sink.bytes));
  int misses = 0;
  while (far.Next("Date.now", At(1, 1000)).match == Match::kOtherPlace) CHECK(++misses < 2000);
  CHECK(misses == 1000 - 1 - static_cast<int>(AnswerTape::kLookAhead));
}

void InPlace() {
  auto weigh = [](const Answer& recorded, const Answer& real, bool compare = false) { return Weigh(recorded.kind, recorded.number, recorded.text, real, compare); };
  const Answer nothing{AnswerKind::kNull, 0, {}}, object{AnswerKind::kObject, 0, {}}, threw{AnswerKind::kThrew, 0, {}};
  const Answer four{AnswerKind::kBytes, 0, "1234"}, other{AnswerKind::kBytes, 0, "5678"}, five{AnswerKind::kBytes, 0, "12345"};
  CHECK(weigh(Number(1), Number(1)) == Use::kNothing && weigh(Number(1), Number(2)) == Use::kPutInPlace && weigh(Number(0), Number(-0.0)) == Use::kPutInPlace);
  CHECK(weigh(Text("a"), nothing) == Use::kPutInPlace && weigh(nothing, Text("a")) == Use::kPutInPlace && weigh(Text("a"), Text("a")) == Use::kNothing);
  CHECK(weigh(four, other) == Use::kPutInPlace && weigh(four, five) == Use::kOtherKind && weigh(four, Text("1234")) == Use::kOtherKind);
  CHECK(weigh(object, object) == Use::kNothing && weigh(object, Number(1)) == Use::kOtherKind && weigh(Number(1), threw) == Use::kOtherKind && weigh(threw, Number(1)) == Use::kOtherKind);
  auto json = [](std::string_view text) { Answer a{AnswerKind::kJson, 0, {}}; for (char c : text) (a.text += c) += '\0'; return a; };
  CHECK(weigh(json("[1]"), json("[2]")) == Use::kPutInPlace && weigh(json("[1]"), json("{}")) == Use::kOtherKind && weigh(json("[1]"), Number(1)) == Use::kOtherKind);
  CHECK(weigh(json("[1]"), json("[1]")) == Use::kNothing && weigh(json("[\"[object]\"]"), json("[2]")) == Use::kOtherContent && weigh(json("[1,\"...\"]"), json("[1]")) == Use::kOtherContent);
  auto promise = [](const Answer& recorded, const Answer& real) { return Weigh(recorded.kind, recorded.number, recorded.text, real, false, true); };
  CHECK(promise(json("{}"), threw) == Use::kPutInPlace && promise(four, five) == Use::kPutInPlace && promise(threw, Number(1)) == Use::kOtherKind && promise(object, Number(1)) == Use::kOtherKind);
  CHECK(weigh(Text("a"), Text("b"), true) == Use::kOtherContent);
}

// Lost records and damaged tapes.
void Holes() {
  Page page;
  page.Call("Date.now", Number(1));
  page.log.Flush();
  const size_t first = page.sink.bytes.size();
  page.Call("Date.now", Number(2));
  page.log.Flush();
  const size_t second = page.sink.bytes.size();
  page.Call("Date.now", Number(3));
  page.log.Flush();
  std::vector<uint8_t> lost(page.sink.bytes);
  lost.erase(lost.begin() + static_cast<ptrdiff_t>(first), lost.begin() + static_cast<ptrdiff_t>(second));
  AnswerTape tape;
  CHECK(tape.Load(lost));
  CHECK(Next(tape, "Date.now", 1, 1) == 1);
  Next(tape, "Date.now", 1, 1, Match::kNotKept);
  CHECK(Next(tape, "Date.now", 1, 1) == 3);

  Page mixed;
  mixed.Call("A.b", Text("some text"), StackFrame{1, 2, 3});
  mixed.Call("A.c", Number(0.25));
  mixed.Call("A.d", Text("some text"));
  mixed.log.Flush();
  int whole = 0;
  for (size_t n = 0; n <= mixed.sink.bytes.size(); n++) { std::vector<uint8_t> cut(mixed.sink.bytes.begin(), mixed.sink.bytes.begin() + static_cast<ptrdiff_t>(n)); AnswerTape t; whole += t.Load(cut); }
  CHECK(whole >= 1 && whole < 9);  // Only cuts between entries are whole.
  for (size_t i = 0; i < mixed.sink.bytes.size(); i++) for (int v = 0; v < 256; v++) {
    std::vector<uint8_t> bad(mixed.sink.bytes);
    bad[i] = static_cast<uint8_t>(v);
    AnswerTape t;
    t.Load(bad);
    for (const char* api : {"A.b", "A.c", "A.d"}) {
      const auto found = t.Next(api, At(1, 2));
      if (found.run && HasText(found.run->kind)) CHECK(t.TextOf(*found.run).size() <= bad.size());
    }
  }
}

void Limits() {
  Page page;
  page.Call("HTMLCanvasElement.toDataURL", Text(std::string(100000, 'x')));
  page.Call("HTMLCanvasElement.toDataURL", Text("short"));
  page.Call("HTMLCanvasElement.toDataURL", Text(std::string(100000, 'x')));
  CHECK(page.sink.texts == 1);  // The same picture again costs nothing.
  for (int i = 0; i < 100; i++) page.Call("HTMLCanvasElement.toDataURL", Text(std::string(200000, static_cast<char>('A' + i % 50)) + std::to_string(i)));
  CHECK(page.sink.texts > 30 && page.sink.texts < 45);  // 8 MB, then only the digest is written.
  Page late;
  const std::string text(200000, 'x');
  CHECK(late.allowance.Afford(Allowance::kBytesPerSecond, 0));
  late.Call("HTMLCanvasElement.toDataURL", Text(text));
  late.log.Flush();
  CHECK(late.sink.texts == 0);
  AnswerTape tape;
  CHECK(tape.Load(late.sink.bytes));
  const auto found = tape.Next("HTMLCanvasElement.toDataURL", At(1, 1));
  CHECK(found.match == Match::kNotKept && AnswerTape::IsDigestOf(*found.run, Text(text)));
  CHECK(!AnswerTape::IsDigestOf(*found.run, Text(std::string(200000, 'y'))) && !AnswerTape::IsDigestOf(*found.run, Text(text + "x")));
  CHECK(!AnswerTape::IsDigestOf(*found.run, {AnswerKind::kBytes, 0, text}));
  Allowance a;
  CHECK(a.Afford(8 << 20, 0) && !a.Afford(1, 0) && a.Afford(4 << 20, 500'000'000) && !a.Afford(1 << 20, 500'000'000));
}

// An audio page reads 506 buffers in a moment, each another one: the shields change them at every reading.
void ManyBuffers() {
  auto read = [](Page& page, AnswerKind kind) {
    for (int i = 0; i < 506; i++) page.Call("AudioBuffer.getChannelData", {kind, 0, std::string(200000, 'x') + std::to_string(i)});
    return page.sink.texts;
  };
  Page free, busy, pictures;
  free.sink.room = pictures.sink.room = 16 << 20;
  busy.sink.room = 8 << 20;
  CHECK(read(free, AnswerKind::kBytes) == 506);
  CHECK(read(busy, AnswerKind::kBytes) < 45);  // The rest of the ring is for others.
  CHECK(read(pictures, AnswerKind::kLatin1) < 45);
  Allowance a;
  CHECK(a.AffordBuffer(Allowance::kBuffers - 1, uint64_t{1} << 40) && !a.AffordBuffer(2, uint64_t{1} << 40) && a.AffordBuffer(1, uint64_t{1} << 40));
}

// What a real recorder would write; src/tape.js turns it into the tape that is read below.
std::vector<uint8_t> Sample() {
  constexpr uint64_t kCapacity = 1 << 20;
  std::unique_ptr<uint8_t, void (*)(uint8_t*)> memory(static_cast<uint8_t*>(::operator new(sizeof(RingHeader) + kCapacity, std::align_val_t{64})), [](uint8_t* p) { ::operator delete(p, std::align_val_t{64}); });
  std::memset(memory.get(), 0, sizeof(RingHeader) + kCapacity);
  RingReader reader(memory.get(), kCapacity);
  StreamWriter writer(RingWriter(memory.get(), kCapacity), 1);
  struct Recorder : AnswerSink {
    Recorder(StreamWriter& w, uint32_t realm, std::string url) : w(w), realm(realm), url(std::move(url)) {}
    void Entries(std::span<const uint8_t> packed) override {
      auto r = w.Begin(Kind::kAnswers, realm, 10);
      if (!url.empty()) r.Latin1(Id::kUrl, std::exchange(url, {}));
      r.Bytes(Id::kValue, packed).Commit();
    }
    void Text(uint64_t number, AnswerKind kind, std::string_view text) override {
      w.Begin(Kind::kAnswerText, realm, 10).U64(Id::kObject, number).U64(Id::kType, static_cast<uint64_t>(kind)).Bytes(Id::kValue, {reinterpret_cast<const uint8_t*>(text.data()), text.size()}).Commit();
    }
    uint64_t Room() const override { return 0; }
    StreamWriter& w;
    uint32_t realm;
    std::string url;
  };
  writer.Begin(Kind::kStreamBegin, 0, 1).U64(Id::kVersion, kFormatVersion).Latin1(Id::kType, "page").Commit();
  writer.Begin(Kind::kRealmBegin, 1, 2).Latin1(Id::kUrl, "about:blank").Commit();
  Recorder one(writer, 1, "https://t.example/?n=1"), two(writer, 2, "https://t.example/frame");
  Allowance room;
  AnswerLog main(one, room), frame(two, room);
  auto call = [](AnswerLog& log, std::string_view api, Answer a, uint32_t line) {
    log.Add(HashText(api), std::move(a), false, [] { return 1; }, [&] { return api; }, [&] { return std::optional<StackFrame>({7, line, 5}); });
  };
  for (int i = 0; i < 9; i++) call(main, "Performance.now", Number(i / 3 + 0.5), 1);
  call(main, "HTMLCanvasElement.toDataURL", Text("data:" + std::string(5000, 'p')), 2);
  call(main, "Crypto.getRandomValues", {AnswerKind::kBytes, 0, std::string("\0\1\xFF\x80", 4)}, 3);
  call(main, "Document.get referrer", {AnswerKind::kUtf16, 0, std::string("\x2D\x4E", 2)}, 4);
  main.Flush();
  call(frame, "Performance.now", Number(-3), 1);
  call(frame, "Navigator.get webdriver", {AnswerKind::kFalse, 0, {}}, 2);
  frame.Flush();
  call(main, "HTMLCanvasElement.toDataURL", Text("data:" + std::string(5000, 'p')), 5);
  main.Flush();
  Turns turns;
  for (uint64_t ms : {5, 6, 9}) turns.Add(3, ms * 1'000'000);
  turns.Add(300, 20'000'000);
  turns.Flush([&](uint64_t first, std::span<const uint8_t> bytes) { writer.Begin(Kind::kTurns, 0, 20).U64(Id::kOffset, first).Bytes(Id::kValue, bytes).Commit(); });
  writer.Begin(Kind::kStreamEnd, 0, 20).Commit();
  std::vector<uint8_t> file(std::begin(kFileMagic), std::end(kFileMagic)), record;
  uint32_t kind;
  while (reader.Read(kind, record) == ReadResult::kRecord) AppendToFile(file, 42, kind, record);
  return file;
}

std::vector<uint8_t> ReadFile(const std::string& name) {
  std::ifstream in(name, std::ios::binary);
  return {std::istreambuf_iterator<char>(in), {}};
}

// Workers made from text all look alike. Whoever asks first must still get its own tape.
void Paths() {
  std::vector<uint8_t> file(std::begin(kFileMagic), std::end(kFileMagic));
  auto add = [&](std::string_view address, std::string_view path) {
    AppendToFile(file, 0, static_cast<uint32_t>(Kind::kTape), BrowserRecord(0).Latin1(Id::kType, "worker").Latin1(Id::kUrl, address).Latin1(Id::kPath, path).Bytes(Id::kValue, {}).Take());
  };
  add("blob:https://t.example/1", "0/w1");
  add("blob:https://t.example/2", "0/w2");
  add("blob:https://t.example/3", "0/w3");
  add("blob:https://t.example/3", "0/w4");
  Tapes tapes;
  CHECK(tapes.Load(file));
  const auto fourth = tapes.Take(true, "blob:https://t.example/3", "0/w4"), second = tapes.Take(true, "blob:https://t.example/other", "0/w2");
  CHECK(fourth && fourth->number == 4 && !fourth->similar && second && second->number == 2 && second->similar);
  const auto lost = tapes.Take(true, "blob:https://t.example/3", "0/1/w9"), last = tapes.Take(true, "blob:https://t.example/other");
  CHECK(lost && lost->number == 3 && last && last->number == 1 && !tapes.Take(true, "blob:https://t.example/3", "0/w3"));
}

void FromTools(const std::string& file) {
  Tapes loaded;
  CHECK(loaded.Load(ReadFile(file)) && loaded.size() == 2);
  Tapes tapes = std::move(loaded);
  loaded = Tapes();
  CHECK(!tapes.Take(true, "https://t.example/?n=1"));  // That was a page and not a worker.
  const auto page = tapes.Take(false, "https://t.example/?n=2"), frame = tapes.Take(false, "https://t.example/frame");
  CHECK(page && page->similar && page->number == 1 && frame && !frame->similar && frame->number == 2);
  CHECK(!tapes.Take(false, "https://t.example/frame"));
  const auto table = tapes.TakeScripts(false, "https://t.example/?n=2");
  CHECK(table && table->similar && !tapes.TakeScripts(false, "https://t.example/?n=2"));
  MadeScripts scripts;
  CHECK(scripts.Load(table->answers, 1));
  const std::string_view address = "https://t.example/a.js";
  const std::u16string changed = u"eval('')", eval = u"\n\u00E9\u4E2D";
  scripts.Add(8, {}, KeyOf(std::span(address.data(), address.size())).hash, Measure(std::span(changed.data(), changed.size())), 1);
  scripts.Add(9, StackFrame{8, 1, 1}, 0, Measure(std::span(eval.data(), eval.size())), 1);
  CHECK(scripts.Of(8) && !scripts.HasSameText(8) && scripts.HasSameText(9) && scripts.Shift(9) == -2 && scripts.Recorded({9, 2, 1})->line == 3);
  AnswerTape tape;
  CHECK(tape.Load(page->answers));
  for (int i = 0; i < 9; i++) {
    const auto found = tape.Next("Performance.now", [] { return std::optional<StackFrame>({3, 1, 5}); });
    CHECK(found.match == Match::kSame && AnswerTape::NumberOf(*found.run) == i / 3 + 0.5);
  }
  auto picture = tape.Next("HTMLCanvasElement.toDataURL", [] { return std::optional<StackFrame>({3, 2, 5}); });
  CHECK(picture.match == Match::kSame && tape.TextOf(*picture.run) == "data:" + std::string(5000, 'p'));
  picture = tape.Next("HTMLCanvasElement.toDataURL", [] { return std::optional<StackFrame>({3, 5, 5}); });
  CHECK(picture.match == Match::kSame && picture.run->size == 5005);
  const auto random = tape.Next("Crypto.getRandomValues", [] { return std::optional<StackFrame>({3, 3, 5}); });
  CHECK(random.run->kind == AnswerKind::kBytes && tape.TextOf(*random.run) == std::string_view("\0\1\xFF\x80", 4));
  std::vector<uint8_t> cut = ReadFile(file);
  cut.pop_back();
  CHECK(!Tapes().Load(cut));
}

// Code made with eval that has another number of empty lines this time, and code that has another text.
void MovedLines() {
  auto row = [](std::vector<uint8_t>& out, std::initializer_list<uint32_t> numbers) {
    for (uint32_t n : numbers) {
      for (; n > 127; n >>= 7) out.push_back(static_cast<uint8_t>(n | 128));
      out.push_back(static_cast<uint8_t>(n));
    }
  };
  const std::string_view body = "body", moved = "\n\n\nbody", other = "other";
  const TextKey key = KeyOf(std::span(body.data(), body.size()));
  std::vector<uint8_t> rows;
  for (const uint32_t script : {1, 2}) row(rows, {script, 0, 0, 0, script, 4, key.hash, 4, key.hash, 0, 0, 0});
  MadeScripts scripts;
  CHECK(scripts.Load(rows));
  scripts.Add(11, {}, 1, Measure(std::span(moved.data(), moved.size())));
  scripts.Add(12, {}, 2, Measure(std::span(other.data(), other.size())));
  Page page;
  for (int i = 0; i < 3; i++) page.Call("a", Number(i), {{1, 4, static_cast<uint32_t>(i)}});
  for (int i = 0; i < 2; i++) page.Call("b", Number(i), {{2, 4, static_cast<uint32_t>(i)}});
  page.log.Flush();
  AnswerTape tape;
  tape.Follow(scripts);
  CHECK(tape.Load(page.sink.bytes));
  auto next = [&](std::string_view api, StackFrame at) { return tape.Next(api, [&] { return std::optional(at); }); };
  CHECK(next("a", {11, 4, 0}).match == Match::kOtherPlace);
  CHECK(next("a", {11, 7, 0}).match == Match::kSame && next("a", {11, 7, 2}).match == Match::kOutOfOrder);
  CHECK(next("a", {12, 4, 1}).match == Match::kOtherPlace);
  const auto first = next("b", {12, 4, 0}), second = next("b", {12, 90, 9});
  CHECK(first.match == Match::kSame && second.match == Match::kOtherText && HandedBack(second.match) && AnswerTape::NumberOf(*second.run) == 1);
}

void Cost() {
  Page page;
  constexpr int kCalls = 5'000'000;
  const auto begin = std::chrono::steady_clock::now();
  for (int i = 0; i < kCalls; i++) page.Call("Performance.now", Number(i >> 10));
  const double same = std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now() - begin).count() / kCalls;
  const auto again = std::chrono::steady_clock::now();
  for (int i = 0; i < kCalls; i++) page.Call("Date.now", Number(i));
  const double other = std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now() - again).count() / kCalls;
  std::printf("answers: %.0f ns for a call with the same answer, %.0f ns and %.1f bytes for a new one (without asking V8 for the line)\n", same, other, static_cast<double>(page.sink.bytes.size()) / kCalls);
}

int main(int argc, char** argv) {
  Numbers();
  InOrder();
  Endless();
  Slow();
  Peeking();
  Turning();
  Arriving();
  Missing();
  Parsers();
  OtherWay();
  Paths();
  InPlace();
  Holes();
  Limits();
  ManyBuffers();
  MovedLines();
  if (argc > 1) {
    const std::string folder(argv[1]);
    const auto sample = Sample();
    std::ofstream(folder + "/answers.c1rec", std::ios::binary).write(reinterpret_cast<const char*>(sample.data()), static_cast<std::streamsize>(sample.size()));
    FromTools(folder + "/tape.c1rec");
  }
  Cost();
  std::puts("answers: all passed");
}
