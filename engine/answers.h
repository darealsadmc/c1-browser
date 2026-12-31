// What a page was told, call by call, packed small enough to keep all of it. A replay hands the same answers back.
//
// api_calls.h writes a call down the 1st, 2nd, 4th, 8th... time, which is right for reading and useless for repeating. Here every call
// counts. Answers of one API that are the same in a row become one run, so code that waits on a clock costs one run for every tick
// of that clock and not one for every call. Knows nothing of Blink or V8, so it is tested alone. docs/REPLAY.md has the format.
#ifndef C1_ENGINE_ANSWERS_H_
#define C1_ENGINE_ANSWERS_H_

// Chromium refuses raw memory code unless a file asks for it. Numbers are copied to and from bytes here; sizes are checked in Take().
#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers
#endif

#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "api_calls.h"
#include "record_format.h"

namespace c1 {

// APIs whose answer depends on the moment, on chance or on the computer. What follows from the page's own doing is left out: the
// replayed page does it again. An object is never kept, only what is read from it.
inline constexpr Watch kAnswered[] = {
    {"Navigator", ""}, {"WorkerNavigator", ""}, {"NavigatorUAData", ""}, {"PluginArray", "length"}, {"Plugin", "length name filename description"}, {"MimeTypeArray", "length"}, {"MimeType", "type suffixes description"}, {"GPUAdapterInfo", ""}, {"GPUSupportedLimits", ""},
    {"Screen", ""}, {"ScreenOrientation", ""}, {"VisualViewport", ""}, {"MediaQueryList", ""}, {"NetworkInformation", ""}, {"BatteryManager", ""},
    {"Window", "innerWidth innerHeight outerWidth outerHeight screenX screenY screenLeft screenTop devicePixelRatio crossOriginIsolated isSecureContext scrollX scrollY pageXOffset pageYOffset"},
    {"Document", "cookie referrer hidden visibilityState hasFocus lastModified"},
    {"HTMLCanvasElement", "toDataURL"}, {"CanvasRenderingContext2D", "getImageData isPointInPath isPointInStroke"}, {"OffscreenCanvasRenderingContext2D", "getImageData isPointInPath isPointInStroke"}, {"TextMetrics", ""},
    {"WebGLRenderingContext", "getParameter getSupportedExtensions getContextAttributes readPixels"}, {"WebGL2RenderingContext", "getParameter getSupportedExtensions getContextAttributes readPixels getInternalformatParameter getBufferSubData"}, {"WebGLShaderPrecisionFormat", ""},
    {"BaseAudioContext", ""}, {"AudioContext", ""}, {"AnalyserNode", ""}, {"DynamicsCompressorNode", "reduction"}, {"AudioBuffer", ""},
    {"PermissionStatus", ""}, {"MediaDeviceInfo", ""}, {"HTMLMediaElement", "canPlayType"}, {"MediaSource", "isTypeSupported"}, {"MediaRecorder", "isTypeSupported"}, {"SpeechSynthesis", "getVoices"}, {"SpeechSynthesisVoice", ""}, {"Notification", "permission"},
    {"Storage", "key length"},
    {"Performance", "now timeOrigin toJSON"}, {"PerformanceTiming", ""}, {"PerformanceNavigation", ""}, {"PerformanceEntry", ""}, {"PerformanceResourceTiming", ""}, {"PerformanceNavigationTiming", ""}, {"PerformanceServerTiming", ""}, {"PerformanceEventTiming", ""}, {"PerformanceLongTaskTiming", ""}, {"LargestContentfulPaint", ""}, {"LayoutShift", ""}, {"MemoryInfo", ""},
    {"Crypto", "getRandomValues randomUUID"},
    {"Event", "timeStamp"}, {"IdleDeadline", ""}, {"AnimationTimeline", "currentTime"}, {"Animation", "startTime currentTime"}, {"IntersectionObserverEntry", ""}, {"File", "lastModified"},
    {"Element", "clientWidth clientHeight clientTop clientLeft scrollWidth scrollHeight scrollTop scrollLeft"}, {"HTMLElement", "offsetWidth offsetHeight offsetTop offsetLeft"}, {"DOMRect", ""}, {"DOMRectReadOnly", ""}, {"SVGTextContentElement", "getComputedTextLength getSubStringLength"},
};
// What is told where Blink works it out and not at its door: a page reads localStorage.name and localStorage.getItem('name') there alike.
// The address of a blob has to be known before the blob is made.
inline constexpr char kStorageItem[] = "Storage.getItem", kBlobAddress[] = "URL.createObjectURL", kComputedStyle[] = "CSSStyleDeclaration.computed";
constexpr bool AnsweredAtSource(std::string_view interface_name, std::string_view name) {
  return (interface_name == "Storage" && name == "getItem") || (interface_name == "URL" && name == "createObjectURL");
}
// What becomes of the promises of these. Kept under the name of the API with " result " and the number of the call, because several can be
// under way at once and end in any order.
inline constexpr Watch kPromised[] = {
    {"NavigatorUAData", "getHighEntropyValues"}, {"StorageManager", "estimate persist persisted"}, {"MediaCapabilities", "decodingInfo encodingInfo"}, {"MediaDevices", "enumerateDevices"},
    {"SubtleCrypto", "encrypt decrypt sign verify deriveBits exportKey wrapKey"}, {"CookieStore", "get getAll"}, {"Document", "hasStorageAccess browsingTopics"},
    {"Bluetooth", "getAvailability"}, {"PublicKeyCredential", "isUserVerifyingPlatformAuthenticatorAvailable isConditionalMediationAvailable getClientCapabilities"},
    {"Notification", "requestPermission"}, {"Navigator", "getInstalledRelatedApps"}, {"Performance", "measureUserAgentSpecificMemory"}, {"LockManager", "query"}, {"Clipboard", "readText"},
};
constexpr bool Promised(std::string_view interface_name, std::string_view name) { return !interface_name.empty() && Listed(kPromised, interface_name, name); }
constexpr bool Answered(std::string_view interface_name, std::string_view name) {
  return !interface_name.empty() && interface_name != name && !name.starts_with("set ") && Listed(kAnswered, interface_name, name);
}
// The browser keeps a blob under its address, so another address would lead nowhere. Where it can, a replay has the blob made under the
// recorded one, and then they are the same.
constexpr bool OnlyCompared(std::string_view api) { return api == kBlobAddress; }
// When the recorded readings run out, these go on from the last one. Real time can lie before it, and code that waits would then hang.
constexpr bool IsClock(std::string_view api) {
  return api == "Date.now" || api == "Performance.now" || api == "Temporal.Now" || api.ends_with("equestAnimationFrame time");
}
// The largest date JavaScript has, in milliseconds. Whoever changed a tape can have put anything into it.
constexpr bool IsDate(double v) { return v >= -8.64e15 && v <= 8.64e15; }
// Calls that answer by filling a buffer they were given: which argument that is, or -1.
constexpr int FilledArgument(std::string_view api) {
  if (api == "Crypto.getRandomValues" || api == "AudioBuffer.copyFromChannel" || (api.starts_with("AnalyserNode.get") && api.ends_with("Data"))) return 0;
  if (api == "WebGL2RenderingContext.getBufferSubData") return 2;
  return api.ends_with("RenderingContext.readPixels") ? 6 : -1;
}

// Numbers are permanent, like those in record_format.h.
enum class AnswerKind : uint8_t {
  kUndefined = 0, kNull = 1, kFalse = 2, kTrue = 3,
  kNumber = 4,    // 8 bytes, a double
  kInteger = 5,   // The same for whole numbers of 32 bits, shorter. Only in packed form.
  kLatin1 = 6, kUtf16 = 7,
  kBytes = 8,     // The contents of a buffer
  kJson = 9,      // A plain object or list as UTF-16 JSON
  kKnown = 10,    // A text or buffer that came before, by its number. Only in packed form.
  kObject = 11,   // Something of the browser's. What is read from it has answers of its own.
  kThrew = 12,
  kNotKept = 13,  // Too long, or too much at once
  kDigest = 14,   // The same for a text whose kind, size and HashText() are known, so a replay can say whether it is given that one again
};
constexpr bool HasText(AnswerKind k) { return k >= AnswerKind::kLatin1 && k <= AnswerKind::kJson; }

struct Answer {
  AnswerKind kind = AnswerKind::kUndefined;
  double number = 0;
  std::string text;  // Bytes of a string, buffer or JSON
};

class Packer {
 public:
  Packer();
  ~Packer();
  void Byte(uint8_t v) { out_.push_back(v); }
  void Varint(uint64_t v) {
    for (; v >= 128; v >>= 7) out_.push_back(static_cast<uint8_t>(v | 128));
    out_.push_back(static_cast<uint8_t>(v));
  }
  void Text(std::string_view s) { Varint(s.size()); out_.insert(out_.end(), s.begin(), s.end()); }
  void Number(double v) {
    const int32_t whole = v >= -2147483648.0 && v <= 2147483647.0 ? static_cast<int32_t>(v) : 0;
    if (static_cast<double>(whole) == v && !(v == 0 && std::signbit(v))) {
      Byte(static_cast<uint8_t>(AnswerKind::kInteger));
      Varint(static_cast<uint32_t>(whole) << 1 ^ static_cast<uint32_t>(whole >> 31));
      return;
    }
    Byte(static_cast<uint8_t>(AnswerKind::kNumber));
    Eight(std::bit_cast<uint64_t>(v));
  }
  void Eight(uint64_t v) {
    for (int i = 0; i < 64; i += 8) out_.push_back(static_cast<uint8_t>(v >> i));
  }
  std::vector<uint8_t>& out() { return out_; }

 private:
  std::vector<uint8_t> out_;
};
inline Packer::Packer() = default;
inline Packer::~Packer() = default;

// Reads what Packer wrote. The bytes are untrusted: after a mistake `ok` is false and everything reads as empty.
class Unpacker {
 public:
  explicit Unpacker(std::span<const uint8_t> bytes) : rest_(bytes) {}
  bool ok() const { return ok_; }
  bool done() const { return rest_.empty() || !ok_; }
  std::span<const uint8_t> Take(uint64_t n) {
    if (n > rest_.size()) { ok_ = false; rest_ = {}; return {}; }
    const auto out = rest_.first(static_cast<size_t>(n));
    rest_ = rest_.subspan(static_cast<size_t>(n));
    return out;
  }
  uint8_t Byte() { const auto b = Take(1); return b.empty() ? 0 : b[0]; }
  uint64_t Varint() {
    uint64_t v = 0;
    for (int shift = 0; shift < 64; shift += 7) {
      const uint8_t b = Byte();
      v |= static_cast<uint64_t>(b & 127) << shift;
      if (b < 128) return v;
    }
    ok_ = false;
    return 0;
  }
  std::span<const uint8_t> Text() { return Take(Varint()); }
  double Double() {
    const auto b = Take(8);
    double v = 0;
    if (b.size() == 8) std::memcpy(&v, b.data(), 8);
    return v;
  }
  double Integer() { const uint32_t v = static_cast<uint32_t>(Varint()); return static_cast<int32_t>(v >> 1 ^ (0 - (v & 1))); }

 private:
  std::span<const uint8_t> rest_;
  bool ok_ = true;
};

inline uint64_t HashText(std::string_view s) {
  uint64_t h = s.size();
  for (; s.size() >= 8; s.remove_prefix(8)) {
    uint64_t word;
    std::memcpy(&word, s.data(), 8);
    h = ApiCalls::Mix(h, word);
  }
  uint64_t last = 0;
  if (!s.empty()) std::memcpy(&last, s.data(), s.size());
  return ApiCalls::Mix(h, last);
}

// Long texts may take this much of the ring, so that a page reading its canvas over and over does not push other records out.
class Allowance {
 public:
  static constexpr uint64_t kBytesPerSecond = 8 << 20;
  bool Afford(size_t bytes, uint64_t now) {
    const double seconds = static_cast<double>(now - std::exchange(filled_, now)) / 1e9;
    room_ = static_cast<uint64_t>(std::min(static_cast<double>(kBytesPerSecond), static_cast<double>(room_) + seconds * kBytesPerSecond));
    if (bytes > room_) return false;
    room_ -= bytes;
    return true;
  }
  // Buffers past that. A page can read hundreds within a second, and what the shields put into them no replay makes again. They get what is
  // `free` in the ring at this moment, as long as enough of it is left for all other records.
  static constexpr uint64_t kBuffers = 256 << 20, kLeftFree = 8 << 20;
  bool AffordBuffer(size_t bytes, uint64_t free) {
    if (bytes > buffers_ || free < kLeftFree + bytes) return false;
    buffers_ -= bytes;
    return true;
  }

 private:
  uint64_t room_ = kBytesPerSecond, filled_ = 0, buffers_ = kBuffers;
};

// Where the packed answers go.
class AnswerSink {
 public:
  virtual ~AnswerSink() = default;
  virtual void Entries(std::span<const uint8_t> packed) = 0;
  // A long text, by the number that later entries use for it.
  virtual void Text(uint64_t number, AnswerKind kind, std::string_view text) = 0;
  // How many bytes can be written now without waiting for the reader
  virtual uint64_t Room() const = 0;
};

// The answers one realm was given, in the order of its calls of each API.
class AnswerLog {
 public:
  static constexpr size_t kShortText = 256;    // Longer ones get a record of their own.
  static constexpr size_t kFull = 700;         // Then it is written. With the usual few more entries it still fits into one record.
  static constexpr size_t kMostTexts = 20000;  // Past this, a text that comes again is written again.
  static constexpr uint64_t kPatience = 100'000'000;  // Nanoseconds that code which never ends can keep answers back.
  static constexpr uint64_t kPlaces = 2000;    // So many runs of an API say where they began, after that every 16th.

  AnswerLog(AnswerSink& sink, Allowance& allowance);
  ~AnswerLog();

  // `now()` and `place()` cost more than the rest, so they are only asked when the answer is not the same as before.
  // `name()` is asked when an API is new, and `place()` for the calling line when a run begins; it may not know. `real` marks an answer
  // that a replay could not take from its recording.
  // Gives the number of this call, from 0.
  template <typename Now, typename Name, typename Place>
  uint64_t Add(uint64_t key, Answer answer, bool real, Now clock, Name name, Place place) {
    auto [it, fresh] = tracks_.try_emplace(key);
    Track& t = it->second;
    if (fresh) {
      t.number = tracks_.size();
      packed_.Varint(0);
      packed_.Varint(t.number);
      packed_.Text(name());
    }
    const uint64_t hash = answer.text.empty() ? 0 : HashText(answer.text);
    Run& run = t.run;
    if (t.open && run.kind == answer.kind && run.real == real && run.hash == hash && run.size == answer.text.size() &&
        std::bit_cast<uint64_t>(run.number) == std::bit_cast<uint64_t>(answer.number)) {
      run.count++;
      return t.calls++;
    }
    const uint64_t now = clock();
    if (open_.empty()) since_ = now;
    if (t.open) Close(t);
    else open_.push_back(&t);
    // Code that never comes to an end can be ended at any time. Then what it asked only once, such as the seed of Math.random, must not
    // still be waiting here to be asked again.
    if (packed_.out().size() >= kFull || now - since_ > kPatience) {
      t.open = false;
      Flush();
      since_ = now;
      open_.push_back(&t);
    }
    run = {.first = t.calls++, .count = 1, .hash = hash, .size = answer.text.size(), .number = answer.number, .kind = answer.kind, .real = real};
    if (t.runs++ < kPlaces || t.runs % 16 == 0) run.place = place();
    if (answer.text.size() > kShortText) run.kept = KeepLong(run, answer.text, now);
    else run.text = std::move(answer.text);
    t.open = true;
    return run.first;
  }

  uint64_t Calls(uint64_t key) const {
    auto it = tracks_.find(key);
    return it == tracks_.end() ? 0 : it->second.calls;
  }

  // Call when the page's code has run, so that a page process that is ended loses little.
  void Flush() {
    for (Track* t : open_) if (std::exchange(t->open, false)) Close(*t);
    open_.clear();
    Write();
  }

 private:
  struct Run {
    uint64_t first = 0, count = 0, hash = 0;
    size_t size = 0;
    double number = 0;
    AnswerKind kind = AnswerKind::kUndefined;
    bool real = false, kept = true;
    std::optional<StackFrame> place = std::nullopt;
    std::string text = {};
  };
  struct Track { uint64_t number = 0, calls = 0, runs = 0; bool open = false; Run run; };

  static uint64_t TextKey(const Run& run) { return ApiCalls::Mix(run.hash, static_cast<uint64_t>(run.kind)); }
  bool KeepLong(const Run& run, std::string_view text, uint64_t now) {
    if (texts_.contains(TextKey(run))) return true;
    if (texts_.size() >= 2 * kMostTexts) return false;
    if (!allowance_.Afford(text.size(), now) && !(run.kind == AnswerKind::kBytes && allowance_.AffordBuffer(text.size(), sink_.Room()))) return false;
    texts_.emplace(TextKey(run), ++last_text_);
    sink_.Text(last_text_, run.kind, text);
    return true;
  }
  void Close(Track& t) {
    const Run& run = t.run;
    packed_.Varint(t.number << 2 | (run.real ? 2 : 0) | (run.place ? 1 : 0));
    packed_.Varint(run.first);
    packed_.Varint(run.count);
    if (run.place) for (const uint32_t n : {run.place->script, run.place->line, run.place->column}) packed_.Varint(n);
    PutAnswer(run);
  }
  void PutAnswer(const Run& run) {
    if (!run.kept) {
      packed_.Byte(static_cast<uint8_t>(AnswerKind::kDigest));
      packed_.Byte(static_cast<uint8_t>(run.kind));
      packed_.Varint(run.size);
      packed_.Eight(run.hash);
      return;
    }
    if (run.kind == AnswerKind::kNumber) { packed_.Number(run.number); return; }
    if (HasText(run.kind)) {
      if (auto it = texts_.find(TextKey(run)); it != texts_.end()) {
        packed_.Byte(static_cast<uint8_t>(AnswerKind::kKnown));
        packed_.Varint(it->second);
        return;
      }
      packed_.Byte(static_cast<uint8_t>(run.kind));
      const bool again = texts_.size() < kMostTexts;
      if (again) texts_.emplace(TextKey(run), ++last_text_);
      packed_.Varint(again ? last_text_ : 0);
      packed_.Text(run.text);
      return;
    }
    packed_.Byte(static_cast<uint8_t>(run.kind));
  }
  void Write() {
    if (packed_.out().empty()) return;
    sink_.Entries(packed_.out());
    packed_.out().clear();
  }

  C1_RAW AnswerSink& sink_;
  C1_RAW Allowance& allowance_;
  std::unordered_map<uint64_t, Track> tracks_;
  std::vector<Track*> open_;  // Elements of a node-based map stay where they are.
  std::unordered_map<uint64_t, uint64_t> texts_;
  uint64_t last_text_ = 0;
  uint64_t since_ = 0;  // When the oldest answer that waits here was given.
  Packer packed_;
};
inline AnswerLog::AnswerLog(AnswerSink& sink, Allowance& allowance) : sink_(sink), allowance_(allowance) {}
inline AnswerLog::~AnswerLog() = default;

}  // namespace c1

#endif  // C1_ENGINE_ANSWERS_H_
