// Records script cookie writes. Knows nothing of Blink, so it is tested alone; the Blink side only gathers the arguments.
#ifndef C1_ENGINE_COOKIE_RECORDER_H_
#define C1_ENGINE_COOKIE_RECORDER_H_

#include <optional>

#include "record_format.h"

namespace c1 {

// A JavaScript string as the engine holds it. Empty and absent differ: `data` is null when the page gave no value.
struct ScriptString {
  C1_RAW const void* data = nullptr;  // Only ever lives as long as the call that records it.
  size_t length = 0;
  bool is_8bit = true;
};

inline constexpr size_t kMaxCookieFrames = 64;

struct CookieWrite {
  std::string_view api;                // "document.cookie", "cookieStore.set" or "cookieStore.delete"
  ScriptString name;                   // CookieStore only
  ScriptString value;                  // For document.cookie, the whole assigned string with its attributes
  ScriptString domain, path;           // CookieStore only
  std::optional<double> expires;       // CookieStore only, milliseconds
  std::optional<bool> accepted;        // document.cookie only: Blink sent it on. The cookie store can still refuse it.
  std::span<const StackFrame> stack;   // Innermost first
  size_t stack_depth = 0;              // Frames there really were, so a shortened stack is visible
  uint64_t cause = 0;                  // See causes.h
};

inline void PutString(StreamWriter::Record& r, Id id, const ScriptString& s) {
  if (!s.data) return;
  if (s.is_8bit) r.Latin1(id, {static_cast<const char*>(s.data), s.length});
  else r.Utf16(id, {static_cast<const char16_t*>(s.data), s.length});
}

inline bool RecordCookieWrite(StreamWriter& writer, uint32_t realm, uint64_t time_ns, const CookieWrite& w) {
  auto r = writer.Begin(Kind::kCookieWrite, realm, time_ns);
  r.Latin1(Id::kApi, w.api);
  PutString(r, Id::kName, w.name);
  PutString(r, Id::kValue, w.value);
  PutString(r, Id::kDomain, w.domain);
  PutString(r, Id::kPath, w.path);
  if (w.expires) r.F64(Id::kExpires, *w.expires);
  if (w.accepted) r.U64(Id::kResult, *w.accepted);
  r.Stack(w.stack.first(std::min(w.stack.size(), kMaxCookieFrames)));
  r.U64(Id::kCount, std::max(w.stack_depth, w.stack.size()));
  if (w.cause) r.U64(Id::kCause, w.cause);
  return r.Commit();
}

}  // namespace c1

#endif  // C1_ENGINE_COOKIE_RECORDER_H_
