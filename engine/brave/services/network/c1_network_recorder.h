#ifndef BRAVE_SERVICES_NETWORK_C1_NETWORK_RECORDER_H_
#define BRAVE_SERVICES_NETWORK_C1_NETWORK_RECORDER_H_

#include <cstdint>
#include <optional>
#include <string>
#include <utility>
#include <vector>

#include "base/component_export.h"
#include "base/containers/span.h"
#include "base/functional/callback_forward.h"
#include "mojo/public/cpp/bindings/generic_pending_receiver.h"

namespace net {
class HttpResponseHeaders;
class URLRequest;
}

// Records what goes over the network where every byte passes once. Never waits: what does not fit is counted as lost.
// Requests are told apart by the number the network log gives them, which is unique for the life of the process.
namespace network {

// Main thread of the network service process, before the first request. `bind` asks the browser process for the other end.
COMPONENT_EXPORT(NETWORK_SERVICE) void C1StartNetworkRecorder(base::OnceCallback<void(mojo::GenericPendingReceiver)> bind);

// Before anything is sent, and again for every redirect that is followed. Answers from the cache never send headers, so this is separate.
// `process` is the page process that asked, 0 for the browser itself. `id` is the DevTools request id.
void C1NetworkRequest(const net::URLRequest& request, const std::string& url, const std::optional<std::string>& id, uint32_t process);
void C1NetworkHeaders(const net::URLRequest& request, const std::vector<std::pair<std::string, std::string>>& headers);
void C1NetworkUpload(const net::URLRequest& request, base::span<const uint8_t> bytes);
void C1NetworkResponse(const net::URLRequest& request, const net::HttpResponseHeaders* headers);
// `encoding` names what still has to be unpacked, such as "br"; empty when the bytes are what the page gets.
void C1NetworkEncoding(const net::URLRequest& request, const std::string& encoding);
void C1NetworkBody(const net::URLRequest& request, base::span<const uint8_t> bytes);
void C1NetworkEnd(const net::URLRequest& request, int error);

}  // namespace network

#endif  // BRAVE_SERVICES_NETWORK_C1_NETWORK_RECORDER_H_
