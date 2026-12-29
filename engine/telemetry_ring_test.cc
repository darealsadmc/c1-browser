#include "telemetry_ring.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <thread>

#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)

struct Memory {
  explicit Memory(uint64_t capacity) : bytes(sizeof(c1::RingHeader) + capacity), p(static_cast<uint8_t*>(::operator new(bytes, std::align_val_t{64}))) { std::memset(p, 0, bytes); }
  ~Memory() { ::operator delete(p, std::align_val_t{64}); }
  uint64_t bytes; uint8_t* p;
};

void Basics() {
  constexpr uint64_t kCap = 256;
  static_assert(c1::ValidCapacity(kCap) && !c1::ValidCapacity(100));
  Memory m(kCap); c1::RingWriter w(m.p, kCap); c1::RingReader r(m.p, kCap);
  uint32_t type; std::vector<uint8_t> out;
  CHECK(r.Read(type, out) == c1::ReadResult::kEmpty);
  // Every size, many times round the buffer, so each wrap position is used.
  for (int i = 0; i < 20000; i++) {
    std::vector<uint8_t> in(i % 121, static_cast<uint8_t>(i));
    CHECK(w.Write(i, in)); CHECK(r.Read(type, out) == c1::ReadResult::kRecord); CHECK(type == uint32_t(i) && out == in);
  }
  CHECK(!w.Write(1, std::vector<uint8_t>(121))); CHECK(!w.Write(1, std::vector<uint8_t>(5000))); CHECK(r.dropped() == 2);
  int fit = 0; while (w.Write(7, std::vector<uint8_t>(8))) fit++;
  CHECK(fit >= 14 && r.dropped() == 3);
  for (int i = 0; i < fit; i++) CHECK(r.Read(type, out) == c1::ReadResult::kRecord);
  CHECK(r.Read(type, out) == c1::ReadResult::kEmpty); CHECK(w.Write(7, {}));
}

void HostileMemory() {
  constexpr uint64_t kCap = 256;
  for (uint32_t word : {c1::kCommitted | 249u, c1::kCommitted | c1::kSizeMask, 5u, c1::kPadding | 8u, 0xffffffffu}) {
    Memory m(kCap); c1::RingReader r(m.p, kCap); uint32_t type; std::vector<uint8_t> out;
    std::memcpy(m.p + sizeof(c1::RingHeader), &word, 4);
    CHECK(r.Read(type, out) == c1::ReadResult::kCorrupt); CHECK(r.Read(type, out) == c1::ReadResult::kCorrupt);
  }
}

// What was begun before a question is read before its answer, whatever is written meanwhile.
void Begun() {
  constexpr uint64_t kCap = 256;
  Memory m(kCap);
  c1::RingWriter w(m.p, kCap);
  c1::RingReader r(m.p, kCap);
  uint32_t type;
  std::vector<uint8_t> out;
  CHECK(r.HasRead(r.begun()));
  for (int round = 0; round < 1000; round++) {
    const uint32_t before = round % 4 + 1;
    for (uint32_t i = 0; i < before; i++) CHECK(w.Write(i, std::vector<uint8_t>(round % 24)));
    const uint64_t place = r.begun();
    CHECK(w.Write(99, std::vector<uint8_t>(3)));
    for (uint32_t i = 0; i < before; i++) {
      CHECK(!r.HasRead(place));
      CHECK(r.Read(type, out) == c1::ReadResult::kRecord && type == i);
    }
    CHECK(r.HasRead(place));
    CHECK(r.Read(type, out) == c1::ReadResult::kRecord && type == 99);
  }
  // A writer that stopped in the middle of a record: the place is never reached.
  auto* header = reinterpret_cast<c1::RingHeader*>(m.p);
  header->head.fetch_add(16);
  const uint64_t place = r.begun();
  CHECK(r.Read(type, out) == c1::ReadResult::kEmpty && !r.HasRead(place));
  // A page that lies about its place cannot make it further away than one ring.
  header->head.store(UINT64_MAX);
  CHECK(r.begun() - place <= kCap);
}

void ManyWriters() {
  constexpr uint64_t kCap = 1 << 16; constexpr int kWriters = 4, kEach = 200000;
  Memory m(kCap); c1::RingReader r(m.p, kCap);
  std::atomic<uint64_t> sent{0}; std::atomic<int> running{kWriters}; std::vector<std::thread> threads;
  for (int t = 0; t < kWriters; t++) threads.emplace_back([&, t] {
    c1::RingWriter w(m.p, kCap); std::vector<uint8_t> b;
    for (uint32_t i = 0; i < kEach; i++) {
      b.assign(4 + (i * 7 + t) % 90, static_cast<uint8_t>(i ^ t)); std::memcpy(b.data(), &i, 4);
      if (w.Write(t, b)) sent.fetch_add(1);
      if (i % 64 == 0) std::this_thread::yield();
    }
    running.fetch_sub(1);
  });
  uint64_t got = 0; int64_t last[kWriters]; for (auto& x : last) x = -1;
  uint32_t type; std::vector<uint8_t> out;
  for (;;) {
    const bool finished = running.load() == 0; const auto res = r.Read(type, out);
    CHECK(res != c1::ReadResult::kCorrupt);
    if (res == c1::ReadResult::kEmpty) { if (finished) break; std::this_thread::yield(); continue; }
    uint32_t i; CHECK(type < kWriters && out.size() >= 4); std::memcpy(&i, out.data(), 4);
    CHECK(int64_t(i) > last[type]); last[type] = i; CHECK(out.size() == 4 + (i * 7 + type) % 90);
    for (size_t k = 4; k < out.size(); k++) CHECK(out[k] == static_cast<uint8_t>(i ^ type));
    got++;
  }
  for (auto& t : threads) t.join();
  CHECK(got == sent.load()); CHECK(got + r.dropped() == uint64_t{kWriters} * kEach); CHECK(got > 0);
  std::printf("many writers: %llu read, %llu dropped and counted\n", (unsigned long long)got, (unsigned long long)r.dropped());
}

void Cost() {
  constexpr uint64_t kCap = 1 << 22; constexpr int kN = 40000;
  Memory m(kCap); c1::RingWriter w(m.p, kCap); std::vector<uint8_t> b(64);
  const auto t0 = std::chrono::steady_clock::now(); for (int i = 0; i < kN; i++) CHECK(w.Write(1, b));
  std::printf("write cost: about %.0f ns per 64-byte record\n", std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now() - t0).count() / kN);
}

int main() { Basics(); Begun(); HostileMemory(); ManyWriters(); Cost(); std::puts("telemetry ring: all passed"); }
