#include "brave/third_party/blink/renderer/core/c1/trace.h"

#include <algorithm>
#include <limits>
#include <optional>
#include <set>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "base/command_line.h"
#include "base/functional/bind.h"
#include "base/no_destructor.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/synchronization/lock.h"
#include "base/task/sequenced_task_runner.h"
#include "base/thread_annotations.h"
#include "base/threading/platform_thread.h"
#include "base/time/time.h"
#include "brave/components/c1/switches.h"
#include "brave/third_party/blink/renderer/core/c1/replay.h"
#include "third_party/blink/renderer/platform/allow_discouraged_type.h"
#include "third_party/blink/renderer/platform/bindings/v8_binding.h"
#include "third_party/blink/renderer/platform/weborigin/kurl.h"
#include "third_party/blink/renderer/platform/wtf/text/string_view.h"

namespace blink {
namespace {

using c1::Id;

constexpr uint64_t kUsualMegabytes = 100;
constexpr uint64_t kRules = 2;  // Since this one "made=1" finds everything that a script made. The first only found what it ran at once.
constexpr uint64_t kRoom = 4 << 20;  // Free in the ring before a block is written; the longest are a few hundred kilobytes.
constexpr base::TimeDelta kLongestWait = base::Seconds(20), kFlush = base::Milliseconds(250);

struct Part {
  c1::TextKey text;
  int start = 0, end = std::numeric_limits<int>::max();
};
struct Wanted {
  std::optional<v8::c1::TraceOptions::Level> level;
  std::string name;
  uint64_t limit = kUsualMegabytes << 20;
  int fetch_start = 0, fetch_offset = -1;
  bool made = false;  // Also what a traced script makes, at any depth
  std::vector<Part> parts ALLOW_DISCOURAGED_TYPE("a few, read once");
};

std::vector<uint32_t> Numbers(std::string_view text) {
  std::vector<uint32_t> out;
  for (const std::string_view piece : base::SplitStringPiece(text, ".", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL)) {
    uint32_t n = 0;
    out.push_back(base::StringToUint(piece, &n) ? n : 0);
  }
  return out;
}

// "level=steps;max=100;fetch=120.34;script=12345.678901234.0.900;script=...": a script is the length and hash of its text, and then
// where the first of its chosen functions may begin and where the last has to, all in the recorded text. `fetch` is in the first script.
// "made=1" adds what these scripts make, whatever its text is, and what that makes. No script means all of them.
Wanted Read(const std::string& text) {
  using Options = v8::c1::TraceOptions;
  Wanted out;
  for (const std::string_view rule : base::SplitStringPiece(text, ";", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY)) {
    const size_t equals = rule.find('=');
    if (equals == std::string_view::npos) continue;
    const std::string_view key = rule.substr(0, equals), value = rule.substr(equals + 1);
    const std::vector<uint32_t> numbers = Numbers(value);
    if (key == "level") {
      out.name = std::string(value);
      if (value == "accesses") out.level = Options::kAccesses;
      else if (value == "steps") out.level = Options::kSteps;
      else if (value == "calls") out.level = Options::kCalls;
      else if (value == "calls+natives") out.level = Options::kCallsAndNatives;
      else if (value == "program") out.level = Options::kNothing;
      else if (value == "wasm") out.level = Options::kWasm;
    } else if (key == "max" && numbers[0]) {
      out.limit = uint64_t{numbers[0]} << 20;
    } else if (key == "fetch" && numbers.size() == 2) {
      out.fetch_start = static_cast<int>(numbers[0]);
      out.fetch_offset = static_cast<int>(numbers[1]);
    } else if (key == "made") {
      out.made = value == "1";
    } else if (key == "script" && numbers.size() >= 2) {
      Part part{{numbers[0], numbers[1]}};
      if (numbers.size() == 4) {
        part.start = static_cast<int>(numbers[2]);
        part.end = static_cast<int>(numbers[3]);
      }
      out.parts.push_back(part);
    }
  }
  return out;
}
const Wanted& Chosen() {
  static const base::NoDestructor<Wanted> wanted(
      C1Replaying() ? Read(base::CommandLine::ForCurrentProcess()->GetSwitchValueASCII(c1::kTraceSwitch)) : Wanted());
  return *wanted;
}

// What watched scripts of any thread gave away as code.
class Written {
 public:
  static Written& Get() {
    static base::NoDestructor<Written> written;
    return *written;
  }
  void AddAddress(const String& address) {
    base::AutoLock lock(lock_);
    if (addresses_.size() < kMostAddresses) addresses_.insert(KeyOf(KURL(address).GetString().Latin1()));
  }
  void AddHtml(std::u16string html) {
    // The parser makes one end of a line of these two.
    std::erase(html, u'\r');
    base::AutoLock lock(lock_);
    if (letters_ + html.size() > kMostLetters) return;
    letters_ += html.size();
    html_.push_back(std::move(html));
  }
  bool HasAddress(const std::string& address) {
    if (!address.starts_with("blob:") && !address.starts_with("data:")) return false;
    base::AutoLock lock(lock_);
    return addresses_.contains(KeyOf(address));
  }
  bool HasInHtml(const std::u16string& source) {
    base::AutoLock lock(lock_);
    return std::ranges::any_of(html_, [&](const std::u16string& html) { return html.contains(source); });
  }

 private:
  static constexpr size_t kMostAddresses = 100000, kMostLetters = 32 << 20;
  static std::pair<uint32_t, uint32_t> KeyOf(const std::string& text) {
    const c1::TextKey key = c1::KeyOf(std::span(text.data(), text.size()));
    return {key.length, key.hash};
  }

  base::Lock lock_;
  std::set<std::pair<uint32_t, uint32_t>> addresses_ ALLOW_DISCOURAGED_TYPE("used from any thread") GUARDED_BY(lock_);
  std::vector<std::u16string> html_ ALLOW_DISCOURAGED_TYPE("used from any thread") GUARDED_BY(lock_);
  size_t letters_ GUARDED_BY(lock_) = 0;
};
std::u16string UnitsOf(v8::Isolate* isolate, v8::Local<v8::String> text, uint32_t most = std::numeric_limits<uint32_t>::max()) {
  std::u16string out(std::min(static_cast<uint32_t>(text->Length()), most), u'\0');
  text->Write(isolate, 0, static_cast<uint32_t>(out.size()), reinterpret_cast<uint16_t*>(out.data()));
  return out;
}

c1::StreamWriter*& Writer() {
  thread_local c1::StreamWriter* writer = nullptr;
  return writer;
}
uint64_t Now() { return static_cast<uint64_t>(base::TimeTicks::Now().since_origin().InNanoseconds()); }
void WaitForRoom() { C1WaitForRoom(*Writer()); }
// What was seen so far, also while nothing new happens.
void FlushSoon() {
  if (!base::SequencedTaskRunner::HasCurrentDefault()) return;
  base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(FROM_HERE, base::BindOnce([] {
    if (!Writer()) return;
    v8::c1::FlushTrace();
    FlushSoon();
  }), kFlush);
}

}  // namespace

void C1WaitForRoom(const c1::StreamWriter& writer) {
  thread_local bool hopeless = false;
  if (hopeless || writer.room() >= kRoom) return;
  const base::TimeTicks end = base::TimeTicks::Now() + kLongestWait;
  while (!hopeless && writer.room() < kRoom) {
    base::PlatformThread::Sleep(base::Milliseconds(1));
    hopeless = base::TimeTicks::Now() > end;
  }
}

C1Trace::C1Trace(c1::StreamWriter& writer, RealmOf realm) : writer_(writer), realm_(realm) {
  Writer() = &writer_;
  writer_.WaitBetween(WaitForRoom);
}
C1Trace::~C1Trace() {
  if (running_) v8::c1::EndTrace(nullptr);
  writer_.WaitBetween(nullptr);
  Writer() = nullptr;
}
void C1Trace::Flush() {
  if (running_) v8::c1::FlushTrace();
}
bool C1Trace::On() { return Chosen().level.has_value(); }

void C1Trace::Start(v8::Isolate* isolate) {
  const Wanted& wanted = Chosen();
  running_ = v8::c1::BeginTrace(isolate, writer_, {.realm = realm_, .now = Now, .wait = WaitForRoom},
                                {.level = *wanted.level, .everything = wanted.parts.empty(), .limit = wanted.limit,
                                 .fetch_start = wanted.fetch_start, .fetch_offset = wanted.fetch_offset});
  if (running_) FlushSoon();
}

void C1Trace::OnCall(v8::Isolate* isolate, std::string_view name, const v8::FunctionCallbackInfo<v8::Value>& info) {
  if (!Chosen().made || !watched_.contains(static_cast<uint32_t>(v8::StackTrace::CurrentScriptId(isolate)))) return;
  auto keep = [&](v8::Local<v8::Value> v, std::u16string_view begins) {
    if (v.IsEmpty() || !v->IsString() || UnitsOf(isolate, v.As<v8::String>(), 5) != begins) return;
    Written::Get().AddAddress(ToCoreString(isolate, v.As<v8::String>()));
  };
  if (name == "createObjectURL") keep(info.GetReturnValue().Get(), u"blob:");  // Others read the address of somebody else's
  for (int i = 0; i < std::min(info.Length(), 8); i++) keep(info[i], u"data:");
  const bool is_attribute = name == "setAttribute" && info.Length() > 1 && info[0]->IsString() &&
                            EqualIgnoringAsciiCase(ToCoreString(isolate, info[0].As<v8::String>()), "srcdoc");
  if (name != "set srcdoc" && !is_attribute) return;
  if (const v8::Local<v8::Value> html = info[is_attribute ? 1 : 0]; html->IsString()) Written::Get().AddHtml(UnitsOf(isolate, html.As<v8::String>()));
}

void C1Trace::OnScript(const v8::c1::ReadyScript& script, uint32_t realm, const c1::MadeScripts& known, uint32_t maker, const std::string& address) {
  if (!On()) return;
  const Wanted& wanted = Chosen();
  const bool wasm = script.kind == v8::c1::ReadyScript::kWasm;
  // V8 prints what nobody takes, so this one begins with the first script of any kind.
  if (wanted.level == v8::c1::TraceOptions::kWasm && !running_) Start(script.isolate);
  if (wasm != (wanted.level == v8::c1::TraceOptions::kWasm) || (!wasm && script.source.IsEmpty())) return;
  constexpr int kEnd = std::numeric_limits<int>::max();
  const uint32_t id = static_cast<uint32_t>(script.id);
  auto trace = [&](int start, int end) {
    if (!running_) Start(script.isolate);
    v8::c1::TracePart(script.isolate, script.id, start, end);
    watched_.insert(id);
    writer_.Begin(c1::Kind::kTraced, realm, Now()).U64(Id::kScript, id).U64(Id::kFunction, static_cast<uint64_t>(start)).U64(Id::kEnd, static_cast<uint64_t>(end))
        .Latin1(Id::kType, wanted.name).U64(Id::kResult, running_).U64(Id::kVersion, kRules).Commit();
  };
  if (wanted.parts.empty() && (wasm || !running_)) trace(0, kEnd);
  const c1::ScriptText* now = known.TextOf(id);
  const c1::MadeScripts::Entry* then = known.Of(id);
  for (size_t i = 0; i < wanted.parts.size(); i++) {
    const Part& part = wanted.parts[i];
    const bool same = now && now->whole == part.text;
    if (!same && !(then && then->text.whole == part.text)) continue;
    // Positions are those of the recorded text. When more than the white space around it changed, they say nothing, and all of it is traced.
    const bool places = same || known.HasSameText(id);
    const int shift = same ? 0 : known.Shift(id);
    if (places) trace(std::max(0, part.start + shift), part.end == kEnd ? kEnd : part.end + shift);
    else trace(0, kEnd);
    if (!i && wanted.fetch_offset >= 0 && places) v8::c1::TraceFetch(script.isolate, script.id, wanted.fetch_start + shift);
  }
  if (!wanted.made || wasm || watched_.contains(id)) return;
  const bool is_made = (maker && watched_.contains(maker)) || Written::Get().HasAddress(address) ||
                       (address == "about:srcdoc" && Written::Get().HasInHtml(UnitsOf(script.isolate, script.source)));
  if (is_made) trace(0, kEnd);
}

}  // namespace blink
