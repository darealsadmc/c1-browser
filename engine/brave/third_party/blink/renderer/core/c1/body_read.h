// What a page reads of an answer that came out of a cache, through its stream or as a blob. No request of the network has these bytes. Small,
// because files that many others include need it. Like recorder.h, nothing here is reachable from a page.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_BODY_READ_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_BODY_READ_H_

#include <cstddef>
#include <cstdint>
#include <optional>

#include "base/containers/span.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"

namespace blink {

// Whose bytes they are. Without a question nobody waits for them, and nothing is written.
struct C1BodyRead {
  DISALLOW_NEW();
  static constexpr size_t kMost = 256 * 1024;  // Bytes of one body, as many as text() has characters
  uint64_t question = 0;  // `Edge` of the call that gave the page the stream or the blob
  uint32_t realm = 0;
  const char* kind = "object Uint8Array";
  size_t kept = 0;
};

// These bytes were read. `more` says that others can follow. `whole` is the size of all of it where that is known.
CORE_EXPORT void C1BodyGiven(C1BodyRead&, base::span<const uint8_t> bytes, bool more, std::optional<uint64_t> whole = std::nullopt);

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_BODY_READ_H_
