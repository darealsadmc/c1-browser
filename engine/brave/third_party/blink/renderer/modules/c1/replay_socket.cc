#include "brave/third_party/blink/renderer/modules/c1/replay_socket.h"

#include <utility>

#include "base/containers/span.h"
#include "base/task/single_thread_task_runner.h"
#include "base/time/time.h"
#include "brave/third_party/blink/renderer/core/c1/recorder.h"
#include "services/network/public/mojom/websocket.mojom-blink.h"
#include "third_party/blink/public/platform/task_type.h"
#include "third_party/blink/renderer/core/execution_context/execution_context.h"
#include "third_party/blink/renderer/core/inspector/identifiers_factory.h"
#include "third_party/blink/renderer/core/loader/base_fetch_context.h"
#include "third_party/blink/renderer/core/probe/core_probes.h"
#include "third_party/blink/renderer/core/typed_arrays/dom_array_buffer.h"
#include "third_party/blink/renderer/modules/websockets/websocket_channel_client.h"
#include "third_party/blink/renderer/platform/blob/blob_data.h"
#include "third_party/blink/renderer/platform/loader/fetch/resource_fetcher.h"
#include "third_party/blink/renderer/platform/loader/fetch/unique_identifier.h"
#include "third_party/blink/renderer/platform/wtf/functional.h"
#include "third_party/blink/renderer/platform/wtf/vector.h"

namespace blink {

namespace {

constexpr int kText = 1, kBinary = 2;  // As in the WebSocket protocol
constexpr base::TimeDelta kLookAgain = base::Milliseconds(4);

}  // namespace

C1ReplaySocket::C1ReplaySocket(ExecutionContext* context, WebSocketChannelClient* client)
    : context_(context), client_(client), identifier_(CreateUniqueIdentifier()) {}

C1ReplaySocket::~C1ReplaySocket() = default;

bool C1ReplaySocket::Connect(const KURL& url, const String& protocol, network::mojom::blink::IPAddressSpace address_space) {
  // The page sees this as an exception, in a replay too.
  auto& fetching = static_cast<BaseFetchContext&>(context_->Fetcher()->Context());
  if (fetching.ShouldBlockWebSocketByMixedContentCheck(url, address_space)) return false;
  url_ = url;
  if (C1Recording()) C1RecordRequest(context_, IdentifiersFactory::SubresourceRequestId(identifier_), url.GetString());
  std::optional<base::UnguessableToken> throttling;
  probe::WillCreateWebSocket(context_, identifier_, url, protocol, &throttling);
  if (std::optional<c1::RecordedSocket> recorded = C1TakeSocket(context_, url.GetString())) play_.emplace(*std::move(recorded));
  PlaySoon();
  return true;
}

void C1ReplaySocket::PlaySoon() {
  if (is_waiting_ || !client_) return;
  is_waiting_ = true;
  context_->GetTaskRunner(TaskType::kNetworking)->PostTask(FROM_HERE, blink::BindOnce(&C1ReplaySocket::Play, WrapPersistent(this)));
}

void C1ReplaySocket::Play() {
  is_waiting_ = false;
  if (client_ && !play_) {
    probe::DidReceiveWebSocketMessageError(context_, identifier_, "The recording has no such connection");
    return Break();
  }
  while (client_ && !is_held_) {
    // The end changes readyState at once, so what came before it has to have reached the page.
    if (play_->Coming() == c1::SocketPlay::Step::kClose && client_->C1HasEventsLeft()) {
      is_waiting_ = true;
      context_->GetTaskRunner(TaskType::kNetworking)
          ->PostDelayedTask(FROM_HERE, blink::BindOnce(&C1ReplaySocket::Play, WrapWeakPersistent(this)), kLookAgain);
      return;
    }
    switch (play_->Next()) {
      case c1::SocketPlay::Step::kNothing:
        return;
      case c1::SocketPlay::Step::kOpen:
        Open();
        break;
      case c1::SocketPlay::Step::kMessage:
        Receive(play_->message());
        break;
      case c1::SocketPlay::Step::kClose:
        return End();
    }
  }
}

void C1ReplaySocket::Open() {
  const c1::RecordedSocket& recorded = play_->recorded();
  auto response = network::mojom::blink::WebSocketHandshakeResponse::New();
  response->url = url_;
  response->status_code = 101;
  response->status_text = "Switching Protocols";
  response->headers_text = "";
  response->selected_protocol = String::FromUtf8(recorded.protocol);
  response->extensions = String::FromUtf8(recorded.extensions);
  probe::DidReceiveWebSocketHandshakeResponse(context_, identifier_, nullptr, response.get());
  client_->DidConnect(response->selected_protocol, response->extensions);
}

void C1ReplaySocket::Receive(const c1::SocketMessage& message) {
  Vector<base::span<const uint8_t>> chunks;
  if (!message.bytes.empty()) chunks.push_back(base::span(message.bytes));
  probe::DidReceiveWebSocketMessage(context_, identifier_, message.binary ? kBinary : kText, false, chunks);
  if (message.binary) return client_->DidReceiveBinaryMessage(chunks);
  // The browser ends a connection with text that is not UTF-8, so the recording has none that a page got.
  const String text = message.bytes.empty() ? g_empty_string : String::FromUtf8(base::span(message.bytes));
  client_->DidReceiveTextMessage(text.IsNull() ? g_empty_string : text);
}

void C1ReplaySocket::End() {
  const c1::RecordedSocket& recorded = play_->recorded();
  // A page can close a connection that the recorded one kept open. The server then answers with the same code.
  const bool as_recorded = recorded.end == (play_->is_closing() ? c1::SocketEnd::kByPage : c1::SocketEnd::kByServer);
  if (!as_recorded && !play_->is_closing()) return Break();
  const uint16_t code = as_recorded ? recorded.code : close_code_.value_or(kCloseEventCodeNoStatusRcvd);
  const String reason = as_recorded ? String::FromUtf8(recorded.reason) : close_reason_;
  const bool is_clean = code != kCloseEventCodeAbnormalClosure;
  if (is_clean && !play_->is_closing()) client_->DidStartClosingHandshake();
  probe::DidCloseWebSocket(context_, identifier_);
  WebSocketChannelClient* client = client_.Release();
  client->DidClose(is_clean ? WebSocketChannelClient::kClosingHandshakeComplete : WebSocketChannelClient::kClosingHandshakeIncomplete, code, reason);
}

void C1ReplaySocket::Break() {
  if (!client_) return;
  client_->DidError();
  if (!client_) return;
  probe::DidCloseWebSocket(context_, identifier_);
  client_.Release()->DidClose(WebSocketChannelClient::kClosingHandshakeIncomplete, kCloseEventCodeAbnormalClosure, String());
}

void C1ReplaySocket::Sent(uint64_t bytes, std::unique_ptr<SendCompletionWatcher> watcher) {
  if (client_ && bytes) client_->DidConsumeBufferedAmount(bytes);
  if (watcher) watcher->OnMessageSent(/*synchronously=*/true);
  if (play_) play_->PageSent();
  PlaySoon();
}

void C1ReplaySocket::Send(const std::string& message, std::unique_ptr<SendCompletionWatcher> watcher) {
  probe::DidSendWebSocketMessage(context_, identifier_, kText, true, base::as_byte_span(message));
  Sent(message.size(), std::move(watcher));
}

void C1ReplaySocket::Send(const DOMArrayBuffer& buffer, size_t byte_offset, size_t byte_length, std::unique_ptr<SendCompletionWatcher> watcher) {
  probe::DidSendWebSocketMessage(context_, identifier_, kBinary, true, buffer.ByteSpan().subspan(byte_offset, byte_length));
  Sent(byte_length, std::move(watcher));
}

void C1ReplaySocket::Send(scoped_refptr<BlobDataHandle> blob) {
  // Its bytes are not looked at. Blink does not show them to the debugging interface either.
  probe::DidSendWebSocketMessage(context_, identifier_, kBinary, true, base::span<const uint8_t>());
  Sent(blob->size(), nullptr);
}

void C1ReplaySocket::Close(int code, const String& reason) {
  if (code != kCloseEventCodeNotSpecified) close_code_ = static_cast<uint16_t>(code);
  close_reason_ = reason.IsNull() ? g_empty_string : reason;
  if (play_) play_->PageCloses();
  PlaySoon();
}

void C1ReplaySocket::Fail(const String& reason, mojom::ConsoleMessageLevel, SourceLocation*) {
  probe::DidReceiveWebSocketMessageError(context_, identifier_, reason);
  context_->GetTaskRunner(TaskType::kNetworking)->PostTask(FROM_HERE, blink::BindOnce(&C1ReplaySocket::Break, WrapPersistent(this)));
}

void C1ReplaySocket::Disconnect() {
  if (client_.Release()) probe::DidCloseWebSocket(context_, identifier_);
}

void C1ReplaySocket::CancelHandshake() { Disconnect(); }

void C1ReplaySocket::ApplyBackpressure() { is_held_ = true; }

void C1ReplaySocket::RemoveBackpressure() {
  if (std::exchange(is_held_, false)) PlaySoon();
}

void C1ReplaySocket::Trace(Visitor* visitor) const {
  visitor->Trace(context_);
  visitor->Trace(client_);
  WebSocketChannel::Trace(visitor);
}

}  // namespace blink
