// Records what V8 asks its host for, the time and random seeds, and gives the same answers again in a replay.
#ifndef C1_ENGINE_V8_HOST_INPUTS_H_
#define C1_ENGINE_V8_HOST_INPUTS_H_

#include <vector>

#include "../record_format.h"
#include "src/libplatform/default-platform.h"

namespace c1 {

struct HostInputs {
  enum Mode { kReal, kRecord, kReplay } mode = kReal;
  std::vector<double> clock;                    // Each reading of the wall clock, in order.
  std::vector<std::vector<uint8_t>> entropy;    // Each seed V8 asked for.
  size_t next_clock = 0, next_entropy = 0;
  uint64_t missing = 0;                         // Readings the recording did not have: the replay went another way.

  double Clock(double real) {
    if (mode == kRecord) clock.push_back(real);
    if (mode != kReplay) return real;
    if (next_clock < clock.size()) return clock[next_clock++];
    missing++;
    return clock.empty() ? 0 : clock.back();  // Never the real time, which would hide the mistake.
  }
  bool Entropy(unsigned char* out, size_t size) {
    if (mode == kReplay) {
      if (next_entropy < entropy.size() && entropy[next_entropy].size() == size) { std::memcpy(out, entropy[next_entropy++].data(), size); return true; }
      missing++;
      std::memset(out, 0, size);
      return true;
    }
    for (size_t at = 0; at < size; at += sizeof(unsigned int)) { unsigned int v; if (rand_s(&v)) return false; std::memcpy(out + at, &v, std::min(sizeof(v), size - at)); }
    if (mode == kRecord) entropy.emplace_back(out, out + size);
    return true;
  }
  void Write(StreamWriter& w) const {
    for (const auto& e : entropy) w.Begin(Kind::kRandomRead, 0, 0).Latin1(Id::kApi, "seed").Bytes(Id::kValue, e).Commit();
    for (double t : clock) w.Begin(Kind::kClockRead, 0, 0).Latin1(Id::kApi, "wall").F64(Id::kValue, t).Commit();
  }
  // False if the file is damaged; then nothing should be replayed from it.
  bool Load(std::span<const uint8_t> file) {
    if (file.size() < 8 || std::memcmp(file.data(), kFileMagic, 8)) return false;
    Envelope e; std::vector<Field> fields;
    for (size_t at = 8; at < file.size();) {
      uint32_t head[4];
      if (file.size() - at < sizeof(head)) return false;
      std::memcpy(head, file.data() + at, sizeof(head));
      if (head[0] < 8 || head[0] > file.size() - at - 8 || Crc32(file.subspan(at + 8, head[0])) != head[1]) return false;
      if (!ParseRecord(file.subspan(at + 16, head[0] - 8), e, fields)) return false;
      for (const Field& f : fields) if (f.id == Id::kValue) {
        if (head[3] == static_cast<uint32_t>(Kind::kClockRead)) clock.push_back(std::bit_cast<double>(f.number));
        if (head[3] == static_cast<uint32_t>(Kind::kRandomRead)) entropy.emplace_back(f.bytes.begin(), f.bytes.end());
      }
      at += 8 + head[0];
    }
    return true;
  }
};

class RecordingPlatform final : public v8::platform::DefaultPlatform {
 public:
  explicit RecordingPlatform(HostInputs& inputs) : inputs_(inputs) {}
  double CurrentClockTimeMillis() override { return inputs_.Clock(DefaultPlatform::CurrentClockTimeMillis()); }

 private:
  HostInputs& inputs_;
};

}  // namespace c1

#endif  // C1_ENGINE_V8_HOST_INPUTS_H_
