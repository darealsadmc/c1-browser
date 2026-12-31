// The WebSocket of a page in a replay. It never reaches a server: what the recorded one sent comes out of the tape, see socket_tape.h.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_MODULES_C1_REPLAY_SOCKET_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_MODULES_C1_REPLAY_SOCKET_H_

#include <cstdint>
#include <memory>
#include <optional>
#include <string>

#include "brave/components/c1/socket_tape.h"
#include "third_party/blink/renderer/modules/websockets/websocket_channel.h"
#include "third_party/blink/renderer/platform/heap/member.h"
#include "third_party/blink/renderer/platform/weborigin/kurl.h"
#include "third_party/blink/renderer/platform/wtf/text/wtf_string.h"

namespace blink {

class ExecutionContext;
class WebSocketChannelClient;

class C1ReplaySocket final : public WebSocketChannel {
 public:
  C1ReplaySocket(ExecutionContext*, WebSocketChannelClient*);
  ~C1ReplaySocket() override;

  bool Connect(const KURL&, const String& protocol, network::mojom::blink::IPAddressSpace) override;
  void Send(const std::string&, std::unique_ptr<SendCompletionWatcher>) override;
  void Send(const DOMArrayBuffer&, size_t byte_offset, size_t byte_length, std::unique_ptr<SendCompletionWatcher>) override;
  void Send(scoped_refptr<BlobDataHandle>) override;
  void Close(int code, const String& reason) override;
  void Fail(const String& reason, mojom::ConsoleMessageLevel, SourceLocation*) override;
  void Disconnect() override;
  void CancelHandshake() override;
  void ApplyBackpressure() override;
  void RemoveBackpressure() override;
  void Trace(Visitor*) const override;

 private:
  // Plays all that is due, in a task of its own: nothing may reach the page while its own call is still running.
  void PlaySoon();
  void Play();
  void Open();
  void Receive(const c1::SocketMessage&);
  void End();
  // What a page gets from a connection that broke or was never made.
  void Break();
  void Sent(uint64_t bytes, std::unique_ptr<SendCompletionWatcher>);

  Member<ExecutionContext> context_;
  Member<WebSocketChannelClient> client_;  // Null when the page has been told of the end, or has let go
  std::optional<c1::SocketPlay> play_;  // Empty when the recording has no such connection
  KURL url_;
  const uint64_t identifier_;
  bool is_waiting_ = false, is_held_ = false;
  std::optional<uint16_t> close_code_;  // Given by the page
  String close_reason_;
};

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_MODULES_C1_REPLAY_SOCKET_H_
