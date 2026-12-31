#include "brave/third_party/blink/renderer/core/c1/replay.h"

#include <algorithm>
#include <array>
#include <optional>
#include <utility>

#include "base/command_line.h"
#include "base/compiler_specific.h"
#include "base/containers/span.h"
#include "base/time/time.h"
#include "brave/components/c1/answer_tape.h"
#include "brave/components/c1/switches.h"
#include "third_party/blink/renderer/bindings/core/v8/v8_image_data.h"
#include "third_party/blink/renderer/core/execution_context/execution_context.h"
#include "third_party/blink/renderer/core/html/canvas/image_data.h"
#include "third_party/blink/renderer/platform/weborigin/kurl.h"
#include "third_party/blink/renderer/platform/wtf/threading.h"
#include "v8/include/v8.h"

namespace blink {
namespace {

using c1::AnswerKind;
using c1::Id;
using c1::Kind;
using c1::Match;

constexpr size_t kLongest = 2 << 20;  // Of one answer, in bytes. A longer one is only counted.

uint64_t Now() {
  return (base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds();
}

c1::Answer Bytes(base::span<const uint8_t> bytes) {
  if (bytes.size() > kLongest) return {AnswerKind::kNotKept, 0, {}};
  return {AnswerKind::kBytes, 0, std::string(base::as_string_view(bytes))};
}

c1::Answer Text(v8::Isolate* isolate, v8::Local<v8::String> s) {
  const uint32_t length = s->Length();
  const bool narrow = s->ContainsOnlyOneByte();
  if (length > kLongest / (narrow ? 1 : 2)) return {AnswerKind::kNotKept, 0, {}};
  if (narrow) {
    std::string text(length, 0);
    s->WriteOneByteV2(isolate, 0, length, reinterpret_cast<uint8_t*>(text.data()));
    return {AnswerKind::kLatin1, 0, std::move(text)};
  }
  std::u16string text(length, 0);
  s->WriteV2(isolate, 0, length, reinterpret_cast<uint16_t*>(text.data()));
  return {AnswerKind::kUtf16, 0, std::string(base::as_string_view(base::as_byte_span(text)))};
}

// Empty for what is not a value of its own, such as an object.
v8::Local<v8::Value> Value(v8::Isolate* isolate, const c1::Answer& answer) {
  v8::Local<v8::String> text;
  switch (answer.kind) {
    case AnswerKind::kUndefined: return v8::Undefined(isolate);
    case AnswerKind::kNull: return v8::Null(isolate);
    case AnswerKind::kFalse: return v8::False(isolate);
    case AnswerKind::kTrue: return v8::True(isolate);
    case AnswerKind::kNumber: return v8::Number::New(isolate, answer.number);
    case AnswerKind::kLatin1:
      if (v8::String::NewFromOneByte(isolate, reinterpret_cast<const uint8_t*>(answer.text.data()), v8::NewStringType::kNormal, static_cast<int>(answer.text.size())).ToLocal(&text)) return text;
      return {};
    case AnswerKind::kUtf16: {
      std::u16string wide(answer.text.size() / 2, 0);
      base::as_writable_byte_span(wide).copy_from(base::as_byte_span(answer.text).first(wide.size() * 2));
      if (v8::String::NewFromTwoByte(isolate, reinterpret_cast<const uint16_t*>(wide.data()), v8::NewStringType::kNormal, static_cast<int>(wide.size())).ToLocal(&text)) return text;
      return {};
    }
    default: return {};
  }
}

// A list or plain object from its JSON. Empty when that is damaged.
v8::Local<v8::Value> Made(v8::Isolate* isolate, const std::string& json) {
  v8::Local<v8::Value> text = Value(isolate, {AnswerKind::kUtf16, 0, json}), made;
  v8::TryCatch quiet(isolate);
  if (text.IsEmpty() || !v8::JSON::Parse(isolate->GetCurrentContext(), text.As<v8::String>()).ToLocal(&made) || !made->IsObject()) return {};
  return made;
}

c1::Answer Text(const String& s) {
  if (s.IsNull()) return {AnswerKind::kNull, 0, {}};
  if (s.length() > kLongest / 2) return {AnswerKind::kNotKept, 0, {}};
  if (s.ContainsOnlyLatin1OrEmpty()) return {AnswerKind::kLatin1, 0, s.Latin1()};
  return {AnswerKind::kUtf16, 0, std::string(base::as_string_view(base::as_bytes(s.Span16())))};
}
// Of a recorded text.
String AsString(const c1::Answer& answer) {
  if (answer.kind == AnswerKind::kLatin1) return String(base::as_byte_span(answer.text));
  std::u16string wide(answer.text.size() / 2, 0);
  base::as_writable_byte_span(wide).copy_from(base::as_byte_span(answer.text).first(wide.size() * 2));
  return String(base::span(wide));
}

// The memory a call put its answer into: a buffer it was given, one it returns, or the pixels of an image.
std::optional<base::span<uint8_t>> Filled(v8::Isolate* isolate, const v8::FunctionCallbackInfo<v8::Value>& info, int argument, bool image) {
  v8::Local<v8::Value> value = info.GetReturnValue().Get();
  if (image) {
    ImageData* pixels = V8ImageData::ToWrappable(isolate, value);
    if (!pixels || pixels->IsBufferBaseDetached()) return std::nullopt;
    return pixels->RawByteSpan();
  }
  if (argument >= 0 && argument < info.Length()) value = info[argument];
  if (value.IsEmpty() || !value->IsArrayBufferView()) return std::nullopt;
  auto view = value.As<v8::ArrayBufferView>();
  if (!view->ByteLength()) return base::span<uint8_t>();
  // SAFETY: V8 owns the bytes of the view there, and no script runs while the span is used.
  return UNSAFE_BUFFERS(base::span(static_cast<uint8_t*>(view->GetBuffer()->Data()) + view->ByteOffset(), view->ByteLength()));
}

}  // namespace

bool C1Replaying() {
  static const bool on = base::CommandLine::ForCurrentProcess()->HasSwitch(c1::kReplaySwitch);
  return on;
}

// One page, frame or worker.
class C1Answers::Realm : public c1::AnswerSink {
 public:
  Realm(C1Answers& owner, const Asked& asked) : owner_(owner), number_(asked.realm), url_(asked.context->Url().GetString()), path_(owner.recorder_->PathOf(asked.context)), log_(*this, owner.allowance_) {
    if (C1Replaying()) Load(asked);
  }

  // The recorded answer in place of `answer`, where there is one that fits. Otherwise the browser's own stays, or what a clock goes on with.
  // Says whether the page is given the recorded one.
  template <typename Place, typename Put>
  bool Replay(const Asked& asked, const Api& api, c1::Answer& answer, Place place, Put put, bool anything) {
    TellOfTape();
    if (!tape_) return false;
    auto [match, run] = tape_->Next(api.name, place);
    const double real = answer.number;
    // Only its digest was kept, and the browser made the same one here.
    if (match == Match::kNotKept && c1::AnswerTape::IsDigestOf(*run, answer)) return true;
    if (c1::HandedBack(match)) {
      c1::Answer recorded{run->kind, c1::AnswerTape::NumberOf(*run), {}};
      if (c1::HasText(run->kind)) recorded.text = tape_->TextOf(*run);
      switch (c1::Weigh(recorded.kind, recorded.number, recorded.text, answer, api.only_compared, anything)) {
        case c1::Use::kNothing: break;
        case c1::Use::kPutInPlace:
          if (put(recorded)) answer = std::move(recorded);
          else match = Match::kOtherKind;
          break;
        case c1::Use::kOtherKind: match = Match::kOtherKind; break;
        case c1::Use::kOtherContent: match = Match::kOtherContent; break;
      }
    }
    if (api.clock && answer.kind == AnswerKind::kNumber) KeepTime(asked.key, answer, real, c1::HandedBack(match), put);
    if (match != Match::kSame) Differs(asked, api, match, run, answer);
    return c1::HandedBack(match);
  }

  template <typename Place>
  uint64_t Keep(const Asked& asked, const Api& api, c1::Answer answer, bool real, Place place) {
    return log_.Add(asked.key, std::move(answer), real, Now, [&] { return std::string_view(api.name); }, place);
  }
  void Flush() { log_.Flush(); changed = false; }

  template <typename Place>
  String Next(const Api& api, Place place) {
    if (!tape_) return {};
    const auto [match, run] = tape_->Peek(api.name, place);
    if (!c1::HandedBack(match) || (run->kind != AnswerKind::kLatin1 && run->kind != AnswerKind::kUtf16)) return {};
    return AsString({run->kind, 0, std::string(tape_->TextOf(*run))});
  }
  // A page gets the same object each time it reads the same property, and compares them: navigator.languages === navigator.languages.
  v8::Local<v8::Value> Object(const Asked& asked, const Api& api, const std::string& json) {
    if (api.name.find(".get ") == std::string::npos) return Made(asked.isolate, json);
    auto& [known, object] = objects_[asked.key];
    if (known == json && !object.IsEmpty()) return object.Get(asked.isolate);
    v8::Local<v8::Value> made = Made(asked.isolate, json);
    if (made.IsEmpty()) return made;
    // Lists that are properties are frozen.
    if (made->IsArray()) std::ignore = made.As<v8::Object>()->SetIntegrityLevel(asked.isolate->GetCurrentContext(), v8::IntegrityLevel::kFrozen);
    known = json;
    object.Reset(asked.isolate, made);
    return made;
  }
  uint32_t taken() const { return taken_; }

  bool changed = false;  // Asked since the last Flush().

 private:
  struct Clock { double given, real; };

  void Load(const Asked& asked) {
    C1Tape taken = owner_->recorder_->TakeTape(url_, !IsMainThread(), path_);
    if (taken.order) owner_->recorder_->TakeOrder(*taken.order);
    taken_ = taken.number;
    if (taken.answers) {
      bytes_ = std::move(taken.answers);
      tape_.emplace();
      tape_->Follow(owner_->recorder_->Scripts());
      // What comes before the damage can still be used; what is missing then is reported call by call.
      if (!tape_->Load(base::span(*bytes_))) tape_damaged_ = true;
    }
    similar_ = taken.similar;
    if (tape_damaged_) owner_->recorder_->writer().Begin(Kind::kDivergence, number_, Now()).Latin1(Id::kReason, "a tape is damaged").Commit();
  }

  // Only when the page asks: one that never does is no difference.
  void TellOfTape() {
    if (std::exchange(told_, true)) return;
    if (!tape_ || similar_) {
      auto r = owner_->recorder_->writer().Begin(Kind::kDivergence, number_, Now());
      r.U64(Id::kType, static_cast<uint64_t>(tape_ ? Match::kSimilarPage : Match::kUnknownPage)).Latin1(Id::kApi, "").Latin1(Id::kUrl, url_.Utf8()).Commit();
    }
  }

  // Once the recorded readings are used up, a clock goes on from the last one. Real time can lie before it, and code that waits for a
  // moment would never see it come.
  template <typename Put>
  void KeepTime(uint64_t key, c1::Answer& answer, double real, bool handed_back, Put put) {
    auto it = clocks_.find(key);
    if (!handed_back) {
      if (it == clocks_.end()) return;
      c1::Answer later{AnswerKind::kNumber, it->second.given + std::max(0.0, real - it->second.real), {}};
      if (put(later)) answer = std::move(later);
    }
    clocks_.insert_or_assign(key, Clock{answer.number, real});
  }

  // The 1st, 2nd, 4th, 8th... time for each way an API differs.
  void Differs(const Asked& asked, const Api& api, Match match, const c1::AnswerTape::Run* run, const c1::Answer& answer) {
    const uint64_t count = ++differences_[{asked.key, match}];
    if (!c1::ApiCalls::Write(count)) return;
    std::array<c1::StackFrame, 16> frames;
    const size_t depth = asked.can_look_around ? owner_->recorder_->Callers(asked.isolate, number_, frames) : 0;
    auto r = owner_->recorder_->writer().Begin(Kind::kDivergence, number_, Now());
    r.U64(Id::kType, static_cast<uint64_t>(match)).Latin1(Id::kApi, api.name).U64(Id::kOffset, log_.Calls(asked.key)).U64(Id::kCount, count);
    if (run && run->has_place) r.U64(Id::kScript, run->place.script).U64(Id::kLine, run->place.line).U64(Id::kColumn, run->place.column);
    if (const uint64_t cause = owner_->recorder_->CauseNow()) r.U64(Id::kCause, cause);
    if (answer.kind == AnswerKind::kNumber) r.F64(Id::kValue, answer.number);
    else if (answer.kind == AnswerKind::kLatin1) r.Latin1(Id::kValue, std::string_view(answer.text).substr(0, 256));
    r.Stack(std::span(frames).first(depth)).Commit();
  }

  void Entries(std::span<const uint8_t> packed) override {
    auto r = owner_->recorder_->writer().Begin(Kind::kAnswers, number_, Now());
    if (!std::exchange(introduced_, true)) {
      r.Latin1(Id::kUrl, url_.Utf8());
      if (!path_.empty()) r.Latin1(Id::kPath, path_);
      if (C1Replaying()) r.U64(Id::kTask, taken_);
    }
    r.Bytes(Id::kValue, packed).Commit();
  }
  void Text(uint64_t number, AnswerKind kind, std::string_view text) override {
    owner_->recorder_->writer().Begin(Kind::kAnswerText, number_, Now())
        .U64(Id::kObject, number).U64(Id::kType, static_cast<uint64_t>(kind)).Bytes(Id::kValue, base::as_byte_span(text)).Commit();
  }
  uint64_t Room() const override { return owner_->recorder_->writer().room(); }

  const raw_ref<C1Answers> owner_;
  const uint32_t number_;
  const String url_;
  const std::string path_;
  bool introduced_ = false, tape_damaged_ = false, similar_ = false, told_ = false;
  uint32_t taken_ = 0;
  std::optional<mojo_base::BigBuffer> bytes_;  // The tape reads from here.
  std::optional<c1::AnswerTape> tape_;
  // By property: the JSON and what was made of it. Not reset by a destructor: a worker's engine is gone before this is.
  std::map<uint64_t, std::pair<std::string, v8::Persistent<v8::Value>>> objects_ ALLOW_DISCOURAGED_TYPE("a handful");
  std::map<uint64_t, Clock> clocks_ ALLOW_DISCOURAGED_TYPE("a handful");
  std::map<std::pair<uint64_t, Match>, uint64_t> differences_ ALLOW_DISCOURAGED_TYPE("keys use all 64 bits, and there are few");
  c1::AnswerLog log_;
};

C1Answers::C1Answers(Recorder& recorder) : recorder_(recorder) {}
C1Answers::~C1Answers() = default;

C1Answers::Api& C1Answers::ApiOf(uint64_t key, std::string_view interface_name, std::string_view name) {
  auto [it, added] = apis_.try_emplace(key);
  Api& api = it->second;
  if (added) {
    api.name = interface_name.empty() ? std::string(name) : std::string(interface_name) + "." + std::string(name);
    api.clock = c1::IsClock(api.name);
    api.only_compared = c1::OnlyCompared(api.name);
    api.image = name == "getImageData";
    api.filled = c1::FilledArgument(api.name);
  }
  return api;
}

C1Answers::Realm& C1Answers::RealmOf(const Asked& asked) {
  auto it = realms_.find(asked.realm);
  if (it == realms_.end()) {
    it = realms_.emplace(asked.realm, std::make_unique<Realm>(*this, asked)).first;
    recorder_->WatchTasks(asked.context);
  }
  Realm& realm = *it->second;
  if (!std::exchange(realm.changed, true)) changed_.push_back(&realm);
  return realm;
}

void C1Answers::Prepare(const Asked& asked) { RealmOf(asked); }

auto C1Answers::PlaceOf(const Asked& asked) {
  return [this, &asked, known = std::optional<std::optional<c1::StackFrame>>()]() mutable {
    if (!known) {
      std::array<c1::StackFrame, 1> top;
      known.emplace();
      if (asked.can_look_around && recorder_->Callers(asked.isolate, asked.realm, top)) *known = top[0];
    }
    return *known;
  };
}

template <typename Put>
void C1Answers::Answer(const Asked& asked, const Api& api, c1::Answer answer, Put put, bool anything) {
  Realm& realm = RealmOf(asked);
  auto known = PlaceOf(asked);  // Both the tape and the log may want to know it.
  auto place = [&] { return known(); };
  const bool taken = C1Replaying() && realm.Replay(asked, api, answer, place, put, anything);
  const uint64_t call = realm.Keep(asked, api, std::move(answer), C1Replaying() && !taken, place);
  current_ = C1Place{.tape = realm.taken(), .api = api.name, .call = call};
  current_stops_ = asked.can_look_around;
  if (current_stops_) before_ = std::exchange(latest_, current_);
}

const C1Place* C1Answers::before() const {
  const std::optional<C1Place>& found = current_ && current_stops_ ? before_ : latest_;
  return found ? &*found : nullptr;
}

c1::Answer C1Answers::Read(v8::Isolate* isolate, v8::Local<v8::Value> v) {
  if (v.IsEmpty() || v->IsUndefined()) return {AnswerKind::kUndefined, 0, {}};
  if (v->IsNull()) return {AnswerKind::kNull, 0, {}};
  if (v->IsBoolean()) return {v->IsTrue() ? AnswerKind::kTrue : AnswerKind::kFalse, 0, {}};
  if (v->IsNumber()) return {AnswerKind::kNumber, v.As<v8::Number>()->Value(), {}};
  if (v->IsString()) return Text(isolate, v.As<v8::String>());
  if (std::u16string json; recorder_->Contents(isolate, v, json)) return {AnswerKind::kJson, 0, std::string(base::as_string_view(base::as_byte_span(json)))};
  return {AnswerKind::kObject, 0, {}};
}

void C1Answers::OnCall(const Asked& asked, const v8::c1::ApiCall& call) {
  v8::Isolate* isolate = asked.isolate;
  auto it = apis_.find(asked.key);
  if (it == apis_.end()) {
    ApiOf(asked.key, Text(isolate, call.interface_name).text, Text(isolate, call.name).text);
    it = apis_.find(asked.key);
  }
  const Api& api = it->second;
  if (call.threw) {
    Answer(asked, api, {AnswerKind::kThrew, 0, {}}, [](const c1::Answer&) { return false; });
    return;
  }
  const auto& info = *call.info;
  // Looking at an object or making one counts as a call into V8, which wants to know what to do with waiting promises: leave them.
  std::optional<v8::MicrotasksScope> leave;
  if (C1Replaying() || info.GetReturnValue().Get()->IsObject()) leave.emplace(isolate->GetCurrentContext(), v8::MicrotasksScope::kDoNotRunMicrotasks);
  std::optional<base::span<uint8_t>> filled = Filled(isolate, info, api.filled, api.image);
  Answer(asked, api, filled ? Bytes(*filled) : Read(isolate, info.GetReturnValue().Get()), [&](const c1::Answer& recorded) {
    if (filled) {
      // Weigh() has seen that both are the same size.
      if (recorded.kind != AnswerKind::kBytes || recorded.text.size() != filled->size()) return false;
      filled->copy_from(base::as_byte_span(recorded.text));
      return true;
    }
    v8::Local<v8::Value> value = recorded.kind == AnswerKind::kJson ? RealmOf(asked).Object(asked, api, recorded.text) : Value(isolate, recorded);
    if (value.IsEmpty()) return false;
    info.GetReturnValue().Set(value);
    return true;
  });
}

void C1Answers::OnBuiltin(const Asked& asked, std::string_view name, v8::c1::BuiltinRead& read) {
  const Api& api = ApiOf(asked.key, "", name);
  if (read.value.IsEmpty()) {
    Answer(asked, api, {AnswerKind::kNumber, read.number, {}}, [&](const c1::Answer& recorded) {
      if (recorded.kind != AnswerKind::kNumber || (api.clock && !c1::IsDate(recorded.number))) return false;
      read.number = recorded.number;
      return true;
    });
    return;
  }
  Answer(asked, api, Read(asked.isolate, read.value), [&](const c1::Answer& recorded) {
    // These functions give text or an object. V8 may count on that, so nothing else is put there.
    if (recorded.kind == AnswerKind::kJson) {
      v8::Local<v8::Value> made = Made(asked.isolate, recorded.text);
      if (made.IsEmpty() || made->IsArray() != read.value->IsArray()) return false;
      read.value = made;
      return true;
    }
    if (!read.value->IsString() || (recorded.kind != AnswerKind::kLatin1 && recorded.kind != AnswerKind::kUtf16)) return false;
    v8::Local<v8::Value> value = Value(asked.isolate, recorded);
    if (value.IsEmpty()) return false;
    read.value = value;
    return true;
  });
}

double C1Answers::OnNumber(const Asked& asked, std::string_view name, double real) {
  double given = real;
  Answer(asked, ApiOf(asked.key, "", name), {AnswerKind::kNumber, real, {}}, [&](const c1::Answer& recorded) {
    if (recorded.kind != AnswerKind::kNumber || !c1::IsDate(recorded.number)) return false;
    given = recorded.number;
    return true;
  });
  return given;
}

String C1Answers::OnText(const Asked& asked, std::string_view name, const String& real) {
  String given = real;
  Answer(asked, ApiOf(asked.key, "", name), Text(real), [&](const c1::Answer& recorded) {
    if (recorded.kind == AnswerKind::kNull) given = String();
    else if (recorded.kind == AnswerKind::kLatin1 || recorded.kind == AnswerKind::kUtf16) given = AsString(recorded);
    else return false;
    return true;
  });
  return given;
}

v8::Local<v8::Value> C1Answers::OnResult(const Asked& asked, std::string_view name, v8::Local<v8::Value> real, bool kept) {
  v8::Isolate* isolate = asked.isolate;
  v8::Local<v8::Value> given;
  c1::Answer answer = Read(isolate, real);
  if (!kept) answer = {AnswerKind::kThrew, 0, {}};
  else if (!real.IsEmpty() && real->IsArrayBuffer()) {
    auto buffer = real.As<v8::ArrayBuffer>();
    // SAFETY: V8 owns `ByteLength()` bytes there, and no script runs until they are copied.
    answer = buffer->ByteLength() ? Bytes(UNSAFE_BUFFERS(base::span(static_cast<const uint8_t*>(buffer->Data()), buffer->ByteLength()))) : c1::Answer{AnswerKind::kBytes, 0, {}};
  }
  Answer(asked, ApiOf(asked.key, "", name), std::move(answer), [&](const c1::Answer& recorded) {
    if (!kept) return false;  // A promise is not turned from broken into kept.
    if (recorded.kind == AnswerKind::kJson) {
      given = Made(isolate, recorded.text);
    } else if (recorded.kind == AnswerKind::kBytes) {
      if (!real->IsArrayBuffer()) return false;
      auto buffer = v8::ArrayBuffer::New(isolate, recorded.text.size());
      // SAFETY: Made with this size a moment ago.
      if (!recorded.text.empty()) UNSAFE_BUFFERS(base::span(static_cast<uint8_t*>(buffer->Data()), recorded.text.size())).copy_from(base::as_byte_span(recorded.text));
      given = buffer;
    } else {
      given = Value(isolate, recorded);
    }
    return !given.IsEmpty();
  }, /*anything=*/kept);
  return given;
}

String C1Answers::Next(const Asked& asked, std::string_view name) {
  auto known = PlaceOf(asked);
  return RealmOf(asked).Next(ApiOf(asked.key, "", name), [&] { return known(); });
}

uint64_t C1Answers::OnSeed(const Asked& asked, uint64_t real) {
  uint64_t given = real;
  Answer(asked, ApiOf(asked.key, "", "Math.random"), Bytes(base::byte_span_from_ref(real)), [&](const c1::Answer& recorded) {
    if (recorded.kind != AnswerKind::kBytes || recorded.text.size() != sizeof(given)) return false;
    base::byte_span_from_ref(given).copy_from(base::as_byte_span(recorded.text).first<sizeof(given)>());
    return true;
  });
  return given;
}

void C1Answers::Flush() {
  for (Realm* realm : changed_) realm->Flush();
  changed_.clear();
}

}  // namespace blink
