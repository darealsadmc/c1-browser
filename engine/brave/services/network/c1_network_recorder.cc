#include "brave/services/network/c1_network_recorder.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <map>

#include "base/check.h"
#include "base/memory/unsafe_shared_memory_region.h"
#include "base/no_destructor.h"
#include "base/synchronization/lock.h"
#include "base/time/time.h"
#include "brave/components/c1/c1.mojom.h"
#include "brave/components/c1/record_format.h"
#include "brave/components/c1/switches.h"
#include "brave/components/c1/telemetry_ring.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "net/http/http_response_headers.h"
#include "net/url_request/url_request.h"

namespace network {
namespace {

using c1::BrowserRecord;
using c1::Id;
using c1::Kind;

class Recorder {
 public:
  explicit Recorder(base::OnceCallback<void(mojo::GenericPendingReceiver)> bind) {
    auto region = base::UnsafeSharedMemoryRegion::Create(sizeof(c1::RingHeader) + c1::kRingCapacity);
    mapping_ = region.Map();
    CHECK(mapping_.IsValid());
    std::move(bind).Run(host_.BindNewPipeAndPassReceiver());
    host_->AddRing(std::move(region));
  }

  template <typename Fill>
  void Write(Kind kind, const net::URLRequest& request, Fill fill) {
    base::AutoLock lock(lock_);
    // The number is used up even if the ring is full, so the reader sees that a record is missing.
    BrowserRecord record((base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds(), next_++, 1);
    record.U64(Id::kTask, request.net_log().source().id);
    fill(record);
    c1::RingWriter(mapping_.data(), c1::kRingCapacity).Write(static_cast<uint32_t>(kind), record.Take());
  }

  // Where the next bytes of a body belong.
  uint64_t Advance(const net::URLRequest& request, uint64_t upload, size_t bytes) {
    base::AutoLock lock(lock_);
    uint64_t& size = sizes_[request.net_log().source().id][upload ? 1 : 0];
    return std::exchange(size, size + bytes);
  }
  std::array<uint64_t, 2> Finish(const net::URLRequest& request) {
    base::AutoLock lock(lock_);
    auto found = sizes_.extract(request.net_log().source().id);
    return found ? found.mapped() : std::array<uint64_t, 2>{};
  }

 private:
  base::WritableSharedMemoryMapping mapping_;
  mojo::Remote<c1::mojom::RecorderHost> host_;
  base::Lock lock_;
  uint64_t next_ GUARDED_BY(lock_) = 0;
  std::map<uint32_t, std::array<uint64_t, 2>> sizes_ GUARDED_BY(lock_);
};

std::atomic<Recorder*> g_recorder{nullptr};
Recorder* Get() { return g_recorder.load(std::memory_order_acquire); }

// `flags` 1: bytes the page sent. A body is many records; each says where it belongs, so a lost one leaves a known hole.
void Data(const net::URLRequest& request, base::span<const uint8_t> bytes, uint64_t flags) {
  constexpr size_t kPart = 32 * 1024;
  Recorder* recorder = Get();
  if (!recorder) return;
  while (!bytes.empty()) {
    const auto part = bytes.first(std::min(kPart, bytes.size()));
    const uint64_t offset = recorder->Advance(request, flags, part.size());
    recorder->Write(Kind::kNetworkData, request, [&](BrowserRecord& r) { r.U64(Id::kFlags, flags).U64(Id::kOffset, offset).Bytes(Id::kValue, part); });
    bytes = bytes.subspan(part.size());
  }
}

}  // namespace

void C1StartNetworkRecorder(base::OnceCallback<void(mojo::GenericPendingReceiver)> bind) {
  static base::NoDestructor<Recorder> recorder(std::move(bind));
  g_recorder.store(recorder.get(), std::memory_order_release);
}

void C1NetworkRequest(const net::URLRequest& request, const std::string& url, const std::optional<std::string>& id, uint32_t process) {
  Recorder* recorder = Get();
  if (!recorder) return;
  recorder->Write(Kind::kNetworkRequest, request, [&](BrowserRecord& r) {
    r.Latin1(Id::kUrl, url).U64(Id::kProcess, process);
    if (id) r.Latin1(Id::kRequest, *id);
  });
}

void C1NetworkHeaders(const net::URLRequest& request, const std::vector<std::pair<std::string, std::string>>& headers) {
  Recorder* recorder = Get();
  if (!recorder) return;
  std::string lines;
  for (const auto& [name, value] : headers) lines += name + ": " + value + "\n";
  recorder->Write(Kind::kNetworkRequest, request, [&](BrowserRecord& r) { r.Latin1(Id::kMethod, request.method()).Latin1(Id::kHeaders, lines); });
}

void C1NetworkUpload(const net::URLRequest& request, base::span<const uint8_t> bytes) { Data(request, bytes, 1); }
void C1NetworkBody(const net::URLRequest& request, base::span<const uint8_t> bytes) { Data(request, bytes, 0); }

void C1NetworkResponse(const net::URLRequest& request, const net::HttpResponseHeaders* headers) {
  Recorder* recorder = Get();
  if (!recorder || !headers) return;
  std::string lines, name, value;
  size_t at = 0;
  while (headers->EnumerateHeaderLines(&at, &name, &value)) lines += name + ": " + value + "\n";
  recorder->Write(Kind::kNetworkResponse, request, [&](BrowserRecord& r) {
    r.U64(Id::kResult, static_cast<uint64_t>(headers->response_code())).U64(Id::kFlags, request.was_cached()).Latin1(Id::kHeaders, lines);
  });
}

void C1NetworkEncoding(const net::URLRequest& request, const std::string& encoding) {
  if (Recorder* recorder = Get(); recorder && !encoding.empty())
    recorder->Write(Kind::kNetworkResponse, request, [&](BrowserRecord& r) { r.Latin1(Id::kEncoding, encoding); });
}

void C1NetworkEnd(const net::URLRequest& request, int error) {
  Recorder* recorder = Get();
  if (!recorder) return;
  const auto [body, upload] = recorder->Finish(request);
  // Chromium's error numbers are negative; 0 is success. The sizes tell whether the last part of a body was lost.
  recorder->Write(Kind::kNetworkEnd, request, [&](BrowserRecord& r) {
    r.U64(Id::kResult, static_cast<uint64_t>(-static_cast<int64_t>(error))).U64(Id::kTotal, body).U64(Id::kCount, upload);
  });
}

}  // namespace network
