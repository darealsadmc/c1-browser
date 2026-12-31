// The file a replay reads: one Tape record for each page, frame and worker of the recording, and one with its scripts and one with its
// WebSockets, made by src/tape.js. The browser process
// gives a page process the tape for its address and nothing else. The answers themselves are only unpacked in the page process.
#ifndef C1_ENGINE_TAPES_H_
#define C1_ENGINE_TAPES_H_

#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers
#endif

#include <cstdint>
#include <cstring>
#include <optional>
#include <span>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "record_format.h"

namespace c1 {

// An address without what often differs between two visits: the query, the fragment, and the number that a blob is known by.
constexpr std::string_view WithoutNonce(std::string_view address) {
  address = address.substr(0, address.find_first_of("?#"));
  return address.starts_with("blob:") ? address.substr(0, address.rfind('/')) : address;
}

class Tapes {
 public:
  struct Taken {
    uint32_t number;  // Counted from 1, in the order of the recording
    bool similar;     // The address is not quite the same.
    std::span<const uint8_t> answers;
    std::span<const uint8_t> order;  // Of its whole thread, see turn_tape.h. Only one page of a thread has it.
  };

  Tapes();
  ~Tapes();
  Tapes(Tapes&&);  // The answers stay where they are in memory. A copy would point into the original.
  Tapes& operator=(Tapes&&);

  // False when the file is not whole; then nothing should be replayed from it.
  bool Load(std::vector<uint8_t> file) {
    file_ = std::move(file);
    tapes_.clear();
    scripts_.clear();
    sockets_.clear();
    const std::span<const uint8_t> all(file_);
    if (all.size() < sizeof(kFileMagic) || std::memcmp(all.data(), kFileMagic, sizeof(kFileMagic))) return false;
    Envelope envelope;
    std::vector<Field> fields;
    for (size_t at = sizeof(kFileMagic); at < all.size();) {
      uint32_t head[4];
      if (all.size() - at < sizeof(head)) return false;
      std::memcpy(head, all.data() + at, sizeof(head));
      if (head[0] < 8 || head[0] > all.size() - at - 8 || Crc32(all.subspan(at + 8, head[0])) != head[1]) return false;
      if (!ParseRecord(all.subspan(at + 16, head[0] - 8), envelope, fields)) return false;
      if (head[3] == static_cast<uint32_t>(Kind::kTape)) Add(tapes_, fields);
      if (head[3] == static_cast<uint32_t>(Kind::kScripts)) Add(scripts_, fields);
      if (head[3] == static_cast<uint32_t>(Kind::kSockets)) Add(sockets_, fields);
      at += 8 + head[0];
    }
    return true;
  }

  // Each tape is given once. `path` is the place of a frame or worker among the others, such as "0/2/w1", or empty when nobody knows. It
  // tells apart those with the same address, such as workers made from text. Without it the one that asks first gets the first tape.
  std::optional<Taken> Take(bool worker, std::string_view address, std::string_view path = {}) {
    return Take(tapes_, worker, address, path);
  }
  // The same for its table of scripts, which is in `answers`. A page that never asked for anything has one too.
  std::optional<Taken> TakeScripts(bool worker, std::string_view address, std::string_view path = {}) { return Take(scripts_, worker, address, path); }
  // And for that of its WebSockets, which only a page that opened one has.
  std::optional<Taken> TakeSockets(bool worker, std::string_view address, std::string_view path = {}) { return Take(sockets_, worker, address, path); }
  size_t size() const { return tapes_.size(); }

 private:
  struct Tape {
    std::string address;  // As JavaScript has it, Latin-1; addresses are never anything else.
    std::string path;
    bool worker = false, taken = false;
    std::span<const uint8_t> answers = {}, order = {};
  };
  static std::optional<Taken> Take(std::vector<Tape>& tapes, bool worker, std::string_view address, std::string_view path) {
    if (!path.empty()) {
      for (const bool similar : {false, true}) if (auto found = Find(tapes, worker, address, similar, &path)) return found;
    }
    for (const bool similar : {false, true}) if (auto found = Find(tapes, worker, address, similar, nullptr)) return found;
    return std::nullopt;
  }
  static void Add(std::vector<Tape>& tapes, const std::vector<Field>& fields) {
    Tape tape;
    for (const Field& f : fields) {
      const std::string_view text(reinterpret_cast<const char*>(f.bytes.data()), f.bytes.size());
      if (f.id == Id::kUrl) tape.address = text;
      else if (f.id == Id::kType) tape.worker = text == "worker";
      else if (f.id == Id::kValue) tape.answers = f.bytes;
      else if (f.id == Id::kPath) tape.path = text;
      else if (f.id == Id::kOrder) tape.order = f.bytes;
    }
    tapes.push_back(std::move(tape));
  }
  static std::optional<Taken> Find(std::vector<Tape>& tapes, bool worker, std::string_view address, bool similar, const std::string_view* path) {
    for (size_t i = 0; i < tapes.size(); i++) {
      Tape& t = tapes[i];
      if (t.taken || t.worker != worker || (path && t.path != *path)) continue;
      if (similar ? WithoutNonce(t.address) != WithoutNonce(address) : t.address != address) continue;
      t.taken = true;
      return Taken{static_cast<uint32_t>(i + 1), similar, t.answers, t.order};
    }
    return std::nullopt;
  }

  std::vector<uint8_t> file_;
  std::vector<Tape> tapes_, scripts_, sockets_;
};
inline Tapes::Tapes() = default;
inline Tapes::~Tapes() = default;
inline Tapes::Tapes(Tapes&&) = default;
inline Tapes& Tapes::operator=(Tapes&&) = default;

}  // namespace c1

#endif  // C1_ENGINE_TAPES_H_
