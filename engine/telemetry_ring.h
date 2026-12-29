// Out-of-band channel from engine hooks to the browser process.
//
// Many renderer threads write and one browser-process thread reads. A full ring drops the record and counts it; a hook
// never waits. The reader treats the memory as hostile, because a compromised renderer can write anything into it.
// Plain C++20 with no Chromium dependencies, so it is tested on its own and then moved into brave-core.
#ifndef C1_ENGINE_TELEMETRY_RING_H_
#define C1_ENGINE_TELEMETRY_RING_H_

// Chromium refuses raw memory code unless a file asks for it. This one lays records out in memory by hand, and every size that
// comes from outside is checked first; the tests cover full, damaged and hostile input.
#ifdef UNSAFE_BUFFERS_BUILD
#pragma allow_unsafe_buffers
#endif

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <span>
#include <vector>

// Marks pointers into shared memory and short-lived references, which Chromium's checked pointers are not for.
#if __has_include("base/memory/raw_ptr_exclusion.h") && __has_include("partition_alloc/pointers/raw_ptr_exclusion.h")
#include "base/memory/raw_ptr_exclusion.h"
#define C1_RAW RAW_PTR_EXCLUSION
#else
#define C1_RAW
#endif

namespace c1 {

struct RingHeader {
  alignas(64) std::atomic<uint64_t> head;  // Next byte to reserve; moved by writers.
  alignas(64) std::atomic<uint64_t> tail;  // Next byte to read; moved by the reader.
  alignas(64) std::atomic<uint64_t> dropped;
  alignas(64) std::atomic<uint64_t> counting;  // Threads that have counted calls and not written the numbers yet.
};

struct RecordHeader {
  std::atomic<uint32_t> commit;  // 0 until the record is complete, then kCommitted | flags | payload size.
  uint32_t type;
};

static_assert(std::atomic<uint64_t>::is_always_lock_free && std::atomic<uint32_t>::is_always_lock_free);
static_assert(sizeof(RecordHeader) == 8);

inline constexpr uint32_t kCommitted = 1u << 31;
inline constexpr uint32_t kPadding = 1u << 30;  // Skips the unusable space at the end of the buffer.
inline constexpr uint32_t kSizeMask = kPadding - 1;

constexpr uint64_t RecordBytes(uint64_t payload) {
  return (sizeof(RecordHeader) + payload + 7) & ~uint64_t{7};
}
constexpr bool ValidCapacity(uint64_t c) {
  return c >= 64 && c <= kPadding && (c & (c - 1)) == 0;
}

// The mapping is a RingHeader followed by `capacity` bytes, zeroed before first use. `capacity` is a power of two agreed
// outside the shared memory.
class RingWriter {
 public:
  RingWriter(void* memory, uint64_t capacity)
      : header_(static_cast<RingHeader*>(memory)), data_(static_cast<uint8_t*>(memory) + sizeof(RingHeader)), capacity_(capacity) {}

  bool Write(uint32_t type, std::span<const uint8_t> payload) {
    const uint64_t need = RecordBytes(payload.size());
    // Larger records could never fit once padding is added. Hooks split long values instead.
    if (payload.size() > capacity_ / 2 || need > capacity_ / 2) return Drop();
    uint64_t head = header_->head.load(std::memory_order_relaxed);
    uint64_t pad;
    do {
      const uint64_t room = capacity_ - (head & (capacity_ - 1));
      pad = room < need ? room : 0;
      const uint64_t used = head - header_->tail.load(std::memory_order_acquire);
      // A stale head can make `used` wrap to a huge value; the comparison is written so that counts as full or retries.
      if (used > capacity_ || pad + need > capacity_ - used) {
        const uint64_t now = header_->head.load(std::memory_order_relaxed);
        if (now == head) return Drop();
        head = now;
        pad = UINT64_MAX;
        continue;
      }
    } while (pad == UINT64_MAX || !header_->head.compare_exchange_weak(head, head + pad + need, std::memory_order_relaxed));
    if (pad) {
      At(head)->commit.store(kCommitted | kPadding | static_cast<uint32_t>(pad - sizeof(RecordHeader)), std::memory_order_release);
      head += pad;
    }
    RecordHeader* record = At(head);
    record->type = type;
    if (!payload.empty()) std::memcpy(record + 1, payload.data(), payload.size());
    record->commit.store(kCommitted | static_cast<uint32_t>(payload.size()), std::memory_order_release);
    return true;
  }
  // How many bytes the reader has made free. Others may use them first.
  uint64_t room() const {
    const uint64_t used = header_->head.load(std::memory_order_relaxed) - header_->tail.load(std::memory_order_acquire);
    return used > capacity_ ? 0 : capacity_ - used;
  }
  void Counting(bool begins) {
    if (begins) header_->counting.fetch_add(1, std::memory_order_relaxed);
    else header_->counting.fetch_sub(1, std::memory_order_relaxed);
  }

 private:
  bool Drop() {
    header_->dropped.fetch_add(1, std::memory_order_relaxed);
    return false;
  }
  RecordHeader* At(uint64_t position) { return reinterpret_cast<RecordHeader*>(data_ + (position & (capacity_ - 1))); }

  C1_RAW RingHeader* const header_;
  C1_RAW uint8_t* const data_;
  const uint64_t capacity_;
};

enum class ReadResult { kRecord, kEmpty, kCorrupt };

class RingReader {
 public:
  RingReader(void* memory, uint64_t capacity)
      : header_(static_cast<RingHeader*>(memory)), data_(static_cast<uint8_t*>(memory) + sizeof(RingHeader)), capacity_(capacity) {}

  // Copies the next record out. After kCorrupt the ring must be abandoned.
  ReadResult Read(uint32_t& type, std::vector<uint8_t>& payload) {
    while (!corrupt_) {
      const uint64_t offset = tail_ & (capacity_ - 1);
      auto* record = reinterpret_cast<RecordHeader*>(data_ + offset);
      // Loaded once: the renderer could change it between a check and a use.
      const uint32_t commit = record->commit.load(std::memory_order_acquire);
      if (commit == 0) return ReadResult::kEmpty;
      const uint64_t size = commit & kSizeMask, bytes = RecordBytes(size);
      if (!(commit & kCommitted) || bytes > capacity_ - offset) break;
      const bool padding = commit & kPadding;
      if (!padding) {
        type = record->type;
        const auto* begin = reinterpret_cast<const uint8_t*>(record + 1);
        payload.assign(begin, begin + size);
      }
      // Later headers may land anywhere in this space, so it must read as "not committed" before it is reused.
      std::memset(static_cast<void*>(record), 0, bytes);
      tail_ += bytes;
      header_->tail.store(tail_, std::memory_order_release);
      if (!padding) return ReadResult::kRecord;
    }
    corrupt_ = true;
    return ReadResult::kCorrupt;
  }
  // Everything that was begun up to now ends before this place, unless the page lies about it: then the place is at most one ring away.
  uint64_t begun() const {
    const uint64_t ahead = header_->head.load(std::memory_order_acquire) - tail_;
    return tail_ + (ahead > capacity_ ? capacity_ : ahead);
  }
  // Whether everything before a place has been read.
  bool HasRead(uint64_t place) const { return tail_ >= place; }
  uint64_t dropped() const { return header_->dropped.load(std::memory_order_relaxed); }
  uint64_t counting() const { return header_->counting.load(std::memory_order_relaxed); }

 private:
  C1_RAW RingHeader* const header_;
  C1_RAW uint8_t* const data_;
  const uint64_t capacity_;
  uint64_t tail_ = 0;  // Private copy; the shared one is only a hint to writers.
  bool corrupt_ = false;
};

}  // namespace c1

#endif  // C1_ENGINE_TELEMETRY_RING_H_
