// The WebSockets of a recorded page, for a replay that never reaches a server. SocketBook in src/socket-table.js writes the table.
#ifndef C1_ENGINE_SOCKET_TAPE_H_
#define C1_ENGINE_SOCKET_TAPE_H_

#include <cstddef>
#include <cstdint>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "answers.h"

namespace c1 {

struct SocketMessage {
  uint32_t after = 0;  // How many messages the page had sent before
  bool binary = false;
  std::span<const uint8_t> bytes;
};

enum class SocketEnd : uint8_t { kStayedOpen = 0, kByServer = 1, kByPage = 2, kBroken = 3 };

struct RecordedSocket {
  std::string address, protocol, extensions;
  bool opened = false;
  std::vector<SocketMessage> messages;  // Of the server
  SocketEnd end = SocketEnd::kStayedOpen;
  uint32_t end_after = 0;  // As `after`
  uint16_t code = 0;
  std::string reason;
  bool used = false;
};

// One table for each page, frame and worker. All numbers are varints and a text has its length before it. A connection is: address,
// protocol, extensions, opened, how many messages, those (after, binary, bytes), end, end_after, code, reason.
class SocketTape {
 public:
  SocketTape();
  ~SocketTape();
  // The messages stay where they are, so `table` has to live as long as this. False when it is damaged; then it has no connections.
  bool Load(std::span<const uint8_t> table) {
    sockets_.clear();
    Unpacker in(table);
    auto text = [&] {
      const auto b = in.Text();
      return std::string(b.begin(), b.end());
    };
    auto number = [&] { return static_cast<uint32_t>(in.Varint()); };
    while (!in.done()) {
      RecordedSocket s;
      s.address = text();
      s.protocol = text();
      s.extensions = text();
      s.opened = in.Byte() != 0;
      for (uint64_t left = in.Varint(); left && in.ok(); left--) {
        SocketMessage m;
        m.after = number();
        m.binary = in.Byte() != 0;
        m.bytes = in.Text();
        s.messages.push_back(m);
      }
      const uint8_t end = in.Byte();
      s.end = end <= static_cast<uint8_t>(SocketEnd::kBroken) ? static_cast<SocketEnd>(end) : SocketEnd::kStayedOpen;
      s.end_after = number();
      s.code = static_cast<uint16_t>(in.Varint());
      s.reason = text();
      if (!in.ok()) {
        sockets_.clear();
        return false;
      }
      sockets_.push_back(std::move(s));
    }
    return true;
  }
  // The next connection to this address, or one that only has another query, because a page can put a reading there.
  std::optional<RecordedSocket> Take(std::string_view address) {
    auto path = [](std::string_view s) { return s.substr(0, s.find('?')); };
    for (const bool similar : {false, true})
      for (RecordedSocket& s : sockets_) {
        if (s.used || (similar ? path(s.address) != path(address) : s.address != address)) continue;
        s.used = true;
        return s;
      }
    return std::nullopt;
  }
  size_t size() const { return sockets_.size(); }

 private:
  std::vector<RecordedSocket> sockets_;
};
inline SocketTape::SocketTape() = default;
inline SocketTape::~SocketTape() = default;

// What a server that is not there does next.
class SocketPlay {
 public:
  enum class Step { kNothing, kOpen, kMessage, kClose };

  explicit SocketPlay(RecordedSocket recorded) : recorded_(std::move(recorded)) {}
  // Ask again after each step, and whenever the page sent something or began to close. A step counts as done when it is given.
  Step Next() {
    const Step step = Coming();
    if (step == Step::kOpen) is_open_ = true;
    if (step == Step::kMessage) next_++;
    if (step == Step::kClose) is_over_ = true;
    return step;
  }
  // What Next() would give.
  Step Coming() const {
    if (is_over_) return Step::kNothing;
    if (is_closing_) return Step::kClose;
    if (!is_open_) {
      if (recorded_.opened) return Step::kOpen;
      // A connection that nobody saw the end of was still being made.
      return recorded_.end == SocketEnd::kStayedOpen ? Step::kNothing : Step::kClose;
    }
    if (next_ < recorded_.messages.size()) return recorded_.messages[next_].after <= sent_ ? Step::kMessage : Step::kNothing;
    const bool ends = recorded_.end == SocketEnd::kByServer || recorded_.end == SocketEnd::kBroken;
    return ends && recorded_.end_after <= sent_ ? Step::kClose : Step::kNothing;
  }
  void PageSent() { sent_++; }
  void PageCloses() { is_closing_ = true; }
  const SocketMessage& message() const { return recorded_.messages[next_ - 1]; }
  bool is_closing() const { return is_closing_; }
  const RecordedSocket& recorded() const { return recorded_; }

 private:
  RecordedSocket recorded_;
  size_t next_ = 0;
  uint32_t sent_ = 0;
  bool is_open_ = false, is_closing_ = false, is_over_ = false;
};

}  // namespace c1

#endif  // C1_ENGINE_SOCKET_TAPE_H_
