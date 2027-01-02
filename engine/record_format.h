// The C1 recording format, version 1. docs/RECORDING.md explains it; src/recording.js reads it.
//
// Hooks write records into the telemetry ring. The browser process stamps each with the process it came from, which a
// renderer cannot be trusted to say, and appends it to a file. Writing allocates nothing.
#ifndef C1_ENGINE_RECORD_FORMAT_H_
#define C1_ENGINE_RECORD_FORMAT_H_

// Chromium refuses raw memory code unless a file asks for it. This one lays records out in memory by hand, and every size that
// comes from outside is checked first; the tests cover full, damaged and hostile input.
#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers
#endif

#include <algorithm>
#include <array>
#include <bit>
#include <cstdint>
#include <cstring>
#include <span>
#include <string_view>
#include <utility>
#include <vector>

#include "telemetry_ring.h"

namespace c1 {

static_assert(std::endian::native == std::endian::little);
inline constexpr uint32_t kFormatVersion = 1;
inline constexpr char kFileMagic[8] = {'C', '1', 'R', 'E', 'C', 0, 0, 1};

// Numbers are permanent: add new ones, never reuse or renumber.
enum class Kind : uint32_t {
  kStreamBegin = 1, kStreamEnd = 2, kRealmBegin = 3, kRealmEnd = 4, kBlobPart = 5, kRingEnd = 6,
  kClockRead = 10, kRandomRead = 11, kHostRead = 12, kTaskBegin = 13, kTaskEnd = 14, kMessageSend = 15, kMessageReceive = 16, kTaskSchedule = 17,
  kScriptCompiled = 20, kCookieWrite = 21, kCookieRead = 22, kScriptSeen = 23, kApiCall = 24, kFunctionSeen = 25, kApiAnswer = 26, kRequestStart = 27, kCookieOutcome = 28,
  kNetworkRequest = 40, kNetworkResponse = 41, kNetworkData = 42, kNetworkEnd = 43, kPartBegin = 44, kCause = 45, kRun = 46, kSocketData = 47, kPeerData = 48, kWasmCall = 49, kPause = 50,
  // For replay, see docs/REPLAY.md. A Tape is only written by our tools.
  kAnswers = 60, kAnswerText = 61, kTape = 62, kDivergence = 63, kTurns = 64,
  kProcessGone = 65, kAgentDid = 66, kPageClosed = 67, kLooked = 68, kCounts = 69,
  // What the V8 hook writes in a replay, see docs/TRACER.md.
  kCalls = 70, kTraced = 71, kProgram = 72, kContextNames = 73, kWasmSteps = 74,
  // The scripts of a recording, only written by our tools, and which of them a script of a replay is: engine/made_scripts.h.
  kScripts = 75, kScriptMatch = 76,
  kBuild = 77,  // Before a trace: engine/v8/build_name.h
  kSockets = 78,  // The WebSockets of a page, only written by our tools: engine/socket_tape.h
  kConsole = 79,  // What a page wrote to the console, and errors nobody caught: engine/console_calls.h
  kPropertyLoad = 30, kPropertyStore = 31, kCall = 32, kBranch = 33, kCoverage = 34,
  kFunctionCode = 35, kSteps = 36,  // engine/v8/steps.h
};
enum class Id : uint8_t {
  kVersion = 1, kType = 2, kParentStream = 3, kParentRealm = 4, kUrl = 5, kOrigin = 6, kSource = 7, kValue = 8, kApi = 9, kName = 10,
  kStack = 11, kScript = 12, kTask = 13, kEdge = 14, kBlob = 15, kOffset = 16, kTotal = 17, kCount = 18,
  kDomain = 19, kPath = 20, kExpires = 21, kResult = 22,
  kFunction = 23, kSite = 24, kObject = 25, kKey = 26, kValueObject = 27, kEnd = 28, kNative = 29, kRan = 30, kFrame = 31, kArgument = 32, kValueKind = 33, kLine = 34, kColumn = 35, kWorld = 36, kReason = 37, kRequest = 38, kFlags = 39, kMethod = 40, kHeaders = 41, kEncoding = 42, kProcess = 43, kTop = 44, kCause = 45, kChannel = 46, kModule = 47, kMemory = 48, kLocals = 49, kCall = 50, kOrder = 51, kBefore = 52,
};
// JavaScript strings are Latin-1 or UTF-16 and may hold lone surrogates, so they are never converted to UTF-8 here.
enum class Type : uint8_t { kU64 = 1, kF64 = 2, kBytes = 3, kLatin1 = 4, kUtf16 = 5, kBlobRef = 6 };

struct Envelope {
  uint64_t sequence;  // Counts every record of the stream, written or dropped, so a missing number is a lost record.
  uint64_t time_ns;   // Monotonic clock, for display. Order comes from `sequence` and message edges.
  uint32_t stream;    // One per isolate and thread.
  uint32_t realm;     // 0 when no realm is involved.
};
static_assert(sizeof(Envelope) == 24);

// Script positions only. FunctionSeen names a position the first time it is used; the text is in ScriptCompiled.
struct StackFrame { uint32_t script, line, column; };
static_assert(sizeof(StackFrame) == 12);

struct Field { Id id; Type type; uint64_t number; std::span<const uint8_t> bytes; };

// One per isolate, used on its own thread.
class StreamWriter {
 public:
  static constexpr size_t kMaxRecord = 4096;
  static constexpr size_t kMaxInline = 1024;  // Longer values go into blob parts.
  static constexpr size_t kStretch = 1 << 20;
  static constexpr size_t kReserve = 512;     // Kept free of inline values, so numbers and blob references still fit.

  StreamWriter(RingWriter ring, uint32_t stream) : ring_(ring), stream_(stream) {}

  class Record {
   public:
    Record& U64(Id id, uint64_t v) { return Number(id, Type::kU64, v); }
    Record& F64(Id id, double v) { return Number(id, Type::kF64, std::bit_cast<uint64_t>(v)); }
    Record& Bytes(Id id, std::span<const uint8_t> v) { return Value(id, Type::kBytes, v); }
    Record& Latin1(Id id, std::string_view v) { return Value(id, Type::kLatin1, {reinterpret_cast<const uint8_t*>(v.data()), v.size()}); }
    Record& Utf16(Id id, std::u16string_view v) { return Value(id, Type::kUtf16, {reinterpret_cast<const uint8_t*>(v.data()), v.size() * 2}); }
    Record& Stack(std::span<const StackFrame> v) { return Value(Id::kStack, Type::kBytes, {reinterpret_cast<const uint8_t*>(v.data()), v.size_bytes()}); }
    // False if the record was lost. The gap is visible to the reader either way.
    bool Commit() { return !overflow_ && writer_.ring_.Write(static_cast<uint32_t>(kind_), std::span<const uint8_t>(buffer_).first(size_)); }

   private:
    friend class StreamWriter;
    Record(StreamWriter& writer, Kind kind, uint32_t realm, uint64_t time_ns) : writer_(writer), kind_(kind), realm_(realm), time_(time_ns) {
      Stamp();
    }
    void Stamp() {
      const Envelope e{writer_.next_++, time_, writer_.stream_, realm_};
      std::memcpy(buffer_.data(), &e, sizeof(e));
    }
    void Put(const void* p, size_t n) {
      if (overflow_ || n > kMaxRecord - size_) { overflow_ = true; return; }
      if (n) std::memcpy(buffer_.data() + size_, p, n);
      size_ += n;
    }
    void Tag(Id id, Type type) { const uint8_t t[2] = {static_cast<uint8_t>(id), static_cast<uint8_t>(type)}; Put(t, 2); }
    Record& Number(Id id, Type type, uint64_t v) { Tag(id, type); Put(&v, 8); return *this; }
    Record& Value(Id id, Type type, std::span<const uint8_t> v) {
      if (v.size() > kMaxInline || size_ + 6 + v.size() > kMaxRecord - kReserve) {
        const uint64_t blob = writer_.WriteBlob(v, realm_, time_);
        // The parts took sequence numbers after this record's, so take a fresh one to keep the file in order. The
        // abandoned number is reused by the first part; see WriteBlob.
        Stamp();
        const uint64_t ref[2] = {blob, static_cast<uint64_t>(type)};
        Tag(id, Type::kBlobRef); Put(ref, sizeof(ref));
        return *this;
      }
      const uint32_t n = static_cast<uint32_t>(v.size());
      Tag(id, type); Put(&n, 4); Put(v.data(), n);
      return *this;
    }
    C1_RAW StreamWriter& writer_;
    const Kind kind_;
    const uint32_t realm_;
    const uint64_t time_;
    size_t size_ = sizeof(Envelope);
    bool overflow_ = false;
    std::array<uint8_t, kMaxRecord> buffer_;
  };

  // Finish one record with Commit() before starting the next.
  Record Begin(Kind kind, uint32_t realm, uint64_t time_ns) { return Record(*this, kind, realm, time_ns); }
  // The number of the record that was begun last.
  uint64_t last() const { return next_ - 1; }
  uint64_t room() const { return ring_.room(); }
  // `wait` returns when there is room for more. It is called before each megabyte of a long value but the first, which would otherwise fill the
  // ring and be lost. Only where the page cannot notice that it waits.
  void WaitBetween(void (*wait)()) { wait_ = wait; }

 private:
  uint64_t WriteBlob(std::span<const uint8_t> v, uint32_t realm, uint64_t time_ns) {
    next_--;  // The record being built has not been written; its number goes to the first part.
    const uint64_t blob = ++blobs_, total = v.size();
    for (size_t at = 0; at < v.size(); at += kMaxInline) {
      if (wait_ && at && !(at % kStretch)) wait_();
      Begin(Kind::kBlobPart, realm, time_ns).U64(Id::kBlob, blob).U64(Id::kTotal, total).U64(Id::kOffset, at)
          .Bytes(Id::kValue, v.subspan(at, std::min(kMaxInline, v.size() - at))).Commit();
    }
    return blob;
  }
  RingWriter ring_;
  const uint32_t stream_;
  uint64_t next_ = 0, blobs_ = 0;
  void (*wait_)() = nullptr;
};

// Checks and splits a record that came out of the ring. The bytes are untrusted. `fields` point into `record`.
inline bool ParseRecord(std::span<const uint8_t> record, Envelope& envelope, std::vector<Field>& fields) {
  fields.clear();
  if (record.size() < sizeof(Envelope)) return false;
  std::memcpy(&envelope, record.data(), sizeof(Envelope));
  for (auto rest = record.subspan(sizeof(Envelope)); !rest.empty();) {
    if (rest.size() < 2) return false;
    Field f{static_cast<Id>(rest[0]), static_cast<Type>(rest[1]), 0, {}};
    rest = rest.subspan(2);
    size_t n = 0;
    switch (f.type) {
      case Type::kU64: case Type::kF64:
        if (rest.size() < 8) return false;
        std::memcpy(&f.number, rest.data(), 8); n = 8; break;
      case Type::kBlobRef: n = 16; if (rest.size() < n) return false; std::memcpy(&f.number, rest.data(), 8); f.bytes = rest.first(n); break;
      case Type::kBytes: case Type::kLatin1: case Type::kUtf16: {
        uint32_t size;
        if (rest.size() < 4) return false;
        std::memcpy(&size, rest.data(), 4); rest = rest.subspan(4); n = size;
        if (n > rest.size() || (f.type == Type::kUtf16 && n % 2)) return false;
        f.bytes = rest.first(n); break;
      }
      default: return false;
    }
    fields.push_back(f);
    rest = rest.subspan(n);
  }
  return true;
}

inline bool AboutNetwork(Kind kind) { return (kind >= Kind::kNetworkRequest && kind <= Kind::kNetworkEnd) || kind == Kind::kSocketData; }
// Stream 0 belongs to the browser process: only it can know that a page process is gone, what the ring lost, what became of a cookie, and
// what an agent did.
inline bool OnlyBrowserWrites(Kind kind) {
  return kind == Kind::kRingEnd || kind == Kind::kProcessGone || kind == Kind::kCookieOutcome || kind == Kind::kPartBegin || kind == Kind::kTape || kind == Kind::kScripts ||
         kind == Kind::kAgentDid || kind == Kind::kPageClosed;
}
inline bool PageMayWrite(Kind kind, const Envelope& e) { return e.stream != 0 && !OnlyBrowserWrites(kind) && !AboutNetwork(kind); }
// The network service has a ring of its own and may say nothing about pages. A page process may not claim what the network did.
inline constexpr uint32_t kNetworkProcess = 0xFFFFFFFF;
inline bool NetworkMayWrite(Kind kind, const Envelope& e) { return e.stream == 1 && AboutNetwork(kind); }

// A record of the browser process. It goes straight to the file, so it needs no ring, no blob parts and no sequence number.
class BrowserRecord {
 public:
  explicit BrowserRecord(uint64_t time_ns, uint64_t sequence = 0, uint32_t stream = 0);
  ~BrowserRecord();
  BrowserRecord& U64(Id id, uint64_t v) { Tag(id, Type::kU64); Put(&v, 8); return *this; }
  BrowserRecord& F64(Id id, double v) { Tag(id, Type::kF64); Put(&v, 8); return *this; }
  BrowserRecord& Bytes(Id id, std::span<const uint8_t> v) { return Text(id, Type::kBytes, v.data(), v.size()); }
  BrowserRecord& Latin1(Id id, std::string_view v) { return Text(id, Type::kLatin1, v.data(), v.size()); }
  BrowserRecord& Utf16(Id id, std::u16string_view v) { return Text(id, Type::kUtf16, v.data(), v.size() * 2); }
  std::vector<uint8_t> Take() { return std::move(out_); }

 private:
  void Put(const void* p, size_t n) { const size_t at = out_.size(); out_.resize(at + n); if (n) std::memcpy(out_.data() + at, p, n); }
  void Tag(Id id, Type type) { out_.push_back(static_cast<uint8_t>(id)); out_.push_back(static_cast<uint8_t>(type)); }
  BrowserRecord& Text(Id id, Type type, const void* p, size_t bytes) { const uint32_t n = static_cast<uint32_t>(bytes); Tag(id, type); Put(&n, 4); Put(p, n); return *this; }
  std::vector<uint8_t> out_;
};
inline BrowserRecord::BrowserRecord(uint64_t time_ns, uint64_t sequence, uint32_t stream) { const Envelope e{sequence, time_ns, stream, 0}; Put(&e, sizeof(e)); }
inline BrowserRecord::~BrowserRecord() = default;
inline std::vector<uint8_t> RingEndRecord(uint64_t time_ns, uint64_t dropped, bool intact, uint64_t counting = 0) {
  return BrowserRecord(time_ns).U64(Id::kCount, dropped).U64(Id::kResult, intact).U64(Id::kTotal, counting).Take();
}

inline uint32_t Crc32(std::span<const uint8_t> data) {
  static constexpr auto kTable = [] {
    std::array<uint32_t, 256> t{};
    for (uint32_t i = 0; i < 256; i++) { uint32_t c = i; for (int k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320u ^ (c >> 1) : c >> 1; t[i] = c; }
    return t;
  }();
  uint32_t c = 0xFFFFFFFFu;
  for (uint8_t b : data) c = kTable[(c ^ b) & 255] ^ (c >> 8);
  return ~c;
}

// Browser process: appends one file entry: size, CRC, process, kind, then the record. The CRC covers all after itself.
inline void AppendToFile(std::vector<uint8_t>& file, uint32_t process, uint32_t kind, std::span<const uint8_t> record) {
  const size_t start = file.size();
  const uint32_t head[4] = {static_cast<uint32_t>(8 + record.size()), 0, process, kind};
  file.resize(start + sizeof(head) + record.size());
  std::memcpy(file.data() + start, head, sizeof(head));
  if (!record.empty()) std::memcpy(file.data() + start + sizeof(head), record.data(), record.size());
  const uint32_t crc = Crc32(std::span<const uint8_t>(file).subspan(start + 8));
  std::memcpy(file.data() + start + 4, &crc, 4);
}

}  // namespace c1

#endif  // C1_ENGINE_RECORD_FORMAT_H_
