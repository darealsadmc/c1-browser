#ifndef BRAVE_NET_C1_UPLOAD_HOOK_H_
#define BRAVE_NET_C1_UPLOAD_HOOK_H_

#include <cstdint>

#include "base/containers/span.h"
#include "net/base/net_export.h"

namespace net {

class UploadDataStream;

// Sees every piece of an upload as it is read to be sent, and where it belongs. Files and streams pass through memory nowhere else.
// Set once, before the first request; called on the network thread.
using C1UploadHook = void (*)(const UploadDataStream*, uint64_t offset, base::span<const uint8_t>);
NET_EXPORT void C1SetUploadHook(C1UploadHook);

}  // namespace net

#endif  // BRAVE_NET_C1_UPLOAD_HOOK_H_
