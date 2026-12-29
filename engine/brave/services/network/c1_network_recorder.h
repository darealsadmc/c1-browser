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
class UploadDataStream;
class URLRequest;
class URLRequestContext;
}

// Records what goes over the network where every byte passes once. Never waits: what does not fit is counted as lost.
// Only what was let in by C1NetworkRequest or C1TransportStart is ever written, so nothing of a private window can slip through later.
// Requests are told apart by the number the network log gives them, which is unique for the life of the process.
namespace network {

// Main thread of the network service process, before the first request. `bind` asks the browser process for the other end.
COMPONENT_EXPORT(NETWORK_SERVICE) void C1StartNetworkRecorder(base::OnceCallback<void(mojo::GenericPendingReceiver)> bind);

// A network context that keeps nothing on disk belongs to a private window, or to the browser itself. What goes through it is not recorded,
// unless --c1-record-private says so, and then each request says where it is from: agents never see it.
// Call with false before the context is gone: its address can be used again.
void C1MarkPrivate(const net::URLRequestContext* context, bool is_private);

// Before anything is sent, and again for every redirect that is followed. Answers from the cache never send headers, so this is separate.
// `process` is the page process that asked, 0 for the browser itself. `id` is the DevTools request id.
void C1NetworkRequest(const net::URLRequest& request, const std::string& url, const std::optional<std::string>& id, uint32_t process);
void C1NetworkHeaders(const net::URLRequest& request, const std::vector<std::pair<std::string, std::string>>& headers);
void C1NetworkUpload(const net::URLRequest& request, base::span<const uint8_t> bytes);
// The same for uploads with files or streams in them, which are not in memory yet: records them while they are sent.
void C1NetworkFollowUpload(const net::URLRequest& request, const net::UploadDataStream* upload);
void C1NetworkResponse(const net::URLRequest& request, const net::HttpResponseHeaders* headers);
// `encoding` names what still has to be unpacked, such as "br"; empty when the bytes are what the page gets.
void C1NetworkEncoding(const net::URLRequest& request, const std::string& encoding);
void C1NetworkBody(const net::URLRequest& request, base::span<const uint8_t> bytes);
void C1NetworkEnd(const net::URLRequest& request, int error);
// Names the request in what the browser process is told of its cookies: "c1:" and its number. Nothing when it is not recorded.
std::optional<std::string> C1CookieRequest(const net::URLRequest& request);

// A WebSocket starts as a request and keeps that request's number, which outlives the request itself.
void C1SocketHeaders(uint32_t number, const std::vector<std::pair<std::string, std::string>>& headers);
void C1SocketResponse(uint32_t number, const net::HttpResponseHeaders* headers);
// `opcode` as in the WebSocket protocol: 1 text, 2 binary, 0 more of the message before. `stream` is for WebTransport, whose streams run
// side by side.
void C1SocketData(uint32_t number, bool sent, int opcode, bool last, base::span<const uint8_t> bytes, std::optional<uint32_t> stream = std::nullopt);
// The page began to close it. Without this the recording says that the page did not.
void C1SocketClosedByPage(uint32_t number);
// `code` and `reason` are what closed it. Only the first call for a socket counts.
void C1SocketEnd(uint32_t number, int error, uint32_t code, const std::string& reason);

// WebTransport is never a URLRequest, so it gets its number here. The rest is recorded like a WebSocket.
uint32_t C1TransportStart(const net::URLRequestContext* context, const std::string& url);

}  // namespace network

#endif  // BRAVE_SERVICES_NETWORK_C1_NETWORK_RECORDER_H_
