#include "brave/services/network/c1_network_recorder.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <map>
#include <set>

#include "base/check.h"
#include "base/command_line.h"
#include "base/memory/unsafe_shared_memory_region.h"
#include "base/no_destructor.h"
#include "base/strings/string_number_conversions.h"
#include "base/synchronization/lock.h"
#include "base/time/time.h"
#include "brave/components/c1/c1.mojom.h"
#include "brave/components/c1/record_format.h"
#include "brave/components/c1/switches.h"
#include "brave/components/c1/telemetry_ring.h"
#include "brave/net/c1_upload_hook.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "net/http/http_response_headers.h"
#include "net/log/net_log.h"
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
  void Write(Kind kind, uint32_t number, Fill fill) {
    base::AutoLock lock(lock_);
    if (!sizes_.contains(number)) return;
    // The number is used up even if the ring is full, so the reader sees that a record is missing.
    BrowserRecord record((base::TimeTicks::Now() - base::TimeTicks()).InNanoseconds(), next_++, 1);
    record.U64(Id::kTask, number);
    fill(record);
    c1::RingWriter(mapping_.data(), c1::kRingCapacity).Write(static_cast<uint32_t>(kind), record.Take());
  }

  // Where the next bytes of a body belong.
  uint64_t Advance(uint32_t number, bool upload, size_t bytes) {
    base::AutoLock lock(lock_);
    auto found = sizes_.find(number);
    return found == sizes_.end() ? 0 : std::exchange(found->second[upload], found->second[upload] + bytes);
  }
  void Open(uint32_t number) {
    base::AutoLock lock(lock_);
    sizes_.try_emplace(number);
  }
  // Empty when it is not open, or not any more.
  std::optional<std::array<uint64_t, 2>> Sizes(uint32_t number) {
    base::AutoLock lock(lock_);
    auto found = sizes_.find(number);
    if (found == sizes_.end()) return std::nullopt;
    return found->second;
  }
  void Close(uint32_t number) {
    base::AutoLock lock(lock_);
    std::erase_if(followed_, [&](const auto& f) { return f.second == number; });
    sizes_.erase(number);
    closed_by_page_.erase(number);
  }

  void ClosedByPage(uint32_t number) {
    base::AutoLock lock(lock_);
    if (sizes_.contains(number)) closed_by_page_.insert(number);
  }
  bool IsClosedByPage(uint32_t number) {
    base::AutoLock lock(lock_);
    return closed_by_page_.contains(number);
  }

  void Follow(uint32_t number, const net::UploadDataStream* upload) {
    base::AutoLock lock(lock_);
    if (sizes_.contains(number)) followed_[upload] = number;
  }
  // The request an upload belongs to, and how much of this piece was not seen before: a redirect or a retry sends the upload again.
  std::pair<uint32_t, size_t> Fresh(const net::UploadDataStream* upload, uint64_t offset, size_t bytes) {
    base::AutoLock lock(lock_);
    auto found = followed_.find(upload);
    if (found == followed_.end()) return {0, 0};
    const uint64_t known = sizes_[found->second][1], end = offset + bytes;
    return {found->second, end > known ? static_cast<size_t>(std::min<uint64_t>(end - known, bytes)) : 0};
  }

 private:
  base::WritableSharedMemoryMapping mapping_;
  mojo::Remote<c1::mojom::RecorderHost> host_;
  base::Lock lock_;
  uint64_t next_ GUARDED_BY(lock_) = 0;
  std::map<uint32_t, std::array<uint64_t, 2>> sizes_ GUARDED_BY(lock_);  // Received and sent, of requests that are still running
  std::map<const void*, uint32_t> followed_ GUARDED_BY(lock_);
  std::set<uint32_t> closed_by_page_ GUARDED_BY(lock_);  // Of the sockets in `sizes_`
};

std::atomic<Recorder*> g_recorder{nullptr};
Recorder* Get() { return g_recorder.load(std::memory_order_acquire); }
uint32_t Number(const net::URLRequest& request) { return request.net_log().source().id; }

// Contexts can be older than the recorder.
class PrivateContexts {
 public:
  void Set(const net::URLRequestContext* context, bool on) {
    base::AutoLock lock(lock_);
    if (on) contexts_.insert(Key(context)); else contexts_.erase(Key(context));
  }
  bool Has(const net::URLRequestContext* context) {
    base::AutoLock lock(lock_);
    return contexts_.contains(Key(context));
  }
  static PrivateContexts& Get() {
    static base::NoDestructor<PrivateContexts> all;
    return *all;
  }

 private:
  // Only compared, never followed.
  static uintptr_t Key(const net::URLRequestContext* context) { return reinterpret_cast<uintptr_t>(context); }
  base::Lock lock_;
  std::set<uintptr_t> contexts_ GUARDED_BY(lock_);
};

bool RecordsPrivate() {
  static const bool yes = base::CommandLine::ForCurrentProcess()->HasSwitch(c1::kRecordPrivateSwitch);
  return yes;
}

constexpr size_t kPart = 32 * 1024;

// `flags` 1: bytes the page sent. A body is many records; each says where it belongs, so a lost one leaves a known hole.
void Data(uint32_t number, base::span<const uint8_t> bytes, uint64_t flags) {
  Recorder* recorder = Get();
  if (!recorder) return;
  while (!bytes.empty()) {
    const auto part = bytes.first(std::min(kPart, bytes.size()));
    const uint64_t offset = recorder->Advance(number, flags != 0, part.size());
    recorder->Write(Kind::kNetworkData, number, [&](BrowserRecord& r) { r.U64(Id::kFlags, flags).U64(Id::kOffset, offset).Bytes(Id::kValue, part); });
    bytes = bytes.subspan(part.size());
  }
}

std::string Lines(const std::vector<std::pair<std::string, std::string>>& headers) {
  std::string lines;
  for (const auto& [name, value] : headers) lines += name + ": " + value + "\n";
  return lines;
}

std::string Lines(const net::HttpResponseHeaders& headers) {
  std::string lines, name, value;
  size_t at = 0;
  while (headers.EnumerateHeaderLines(&at, &name, &value)) lines += name + ": " + value + "\n";
  return lines;
}

}  // namespace

void C1StartNetworkRecorder(base::OnceCallback<void(mojo::GenericPendingReceiver)> bind) {
  static base::NoDestructor<Recorder> recorder(std::move(bind));
  g_recorder.store(recorder.get(), std::memory_order_release);
  net::C1SetUploadHook([](const net::UploadDataStream* upload, uint64_t offset, base::span<const uint8_t> bytes) {
    const auto [number, fresh] = Get()->Fresh(upload, offset, bytes.size());
    if (fresh) Data(number, bytes.last(fresh), 1);
  });
}

void C1MarkPrivate(const net::URLRequestContext* context, bool is_private) { PrivateContexts::Get().Set(context, is_private); }

void C1NetworkRequest(const net::URLRequest& request, const std::string& url, const std::optional<std::string>& id, uint32_t process) {
  Recorder* recorder = Get();
  const bool is_private = PrivateContexts::Get().Has(request.context());
  if (!recorder || (is_private && !RecordsPrivate())) return;
  recorder->Open(Number(request));
  recorder->Write(Kind::kNetworkRequest, Number(request), [&](BrowserRecord& r) {
    r.Latin1(Id::kUrl, url).U64(Id::kProcess, process);
    if (id) r.Latin1(Id::kRequest, *id);
    if (is_private) r.U64(Id::kFlags, 1);
  });
}

void C1NetworkHeaders(const net::URLRequest& request, const std::vector<std::pair<std::string, std::string>>& headers) {
  if (Recorder* recorder = Get())
    recorder->Write(Kind::kNetworkRequest, Number(request), [&](BrowserRecord& r) { r.Latin1(Id::kMethod, request.method()).Latin1(Id::kHeaders, Lines(headers)); });
}

void C1NetworkUpload(const net::URLRequest& request, base::span<const uint8_t> bytes) { Data(Number(request), bytes, 1); }
void C1NetworkFollowUpload(const net::URLRequest& request, const net::UploadDataStream* upload) {
  if (Recorder* recorder = Get()) recorder->Follow(Number(request), upload);
}
void C1NetworkBody(const net::URLRequest& request, base::span<const uint8_t> bytes) { Data(Number(request), bytes, 0); }

void C1NetworkResponse(const net::URLRequest& request, const net::HttpResponseHeaders* headers) {
  Recorder* recorder = Get();
  if (!recorder || !headers) return;
  recorder->Write(Kind::kNetworkResponse, Number(request), [&](BrowserRecord& r) {
    r.U64(Id::kResult, static_cast<uint64_t>(headers->response_code())).U64(Id::kFlags, request.was_cached()).Latin1(Id::kHeaders, Lines(*headers));
  });
}

void C1NetworkEncoding(const net::URLRequest& request, const std::string& encoding) {
  if (Recorder* recorder = Get(); recorder && !encoding.empty())
    recorder->Write(Kind::kNetworkResponse, Number(request), [&](BrowserRecord& r) { r.Latin1(Id::kEncoding, encoding); });
}

void C1NetworkEnd(const net::URLRequest& request, int error) {
  Recorder* recorder = Get();
  if (!recorder) return;
  const auto sizes = recorder->Sizes(Number(request));
  if (!sizes) return;
  // Chromium's error numbers are negative; 0 is success. The sizes tell whether the last part of a body was lost.
  recorder->Write(Kind::kNetworkEnd, Number(request), [&](BrowserRecord& r) {
    r.U64(Id::kResult, static_cast<uint64_t>(-static_cast<int64_t>(error))).U64(Id::kTotal, (*sizes)[0]).U64(Id::kCount, (*sizes)[1]);
  });
  recorder->Close(Number(request));
}

std::optional<std::string> C1CookieRequest(const net::URLRequest& request) {
  Recorder* recorder = Get();
  if (!recorder || !recorder->Sizes(Number(request))) return std::nullopt;
  return "c1:" + base::NumberToString(Number(request));
}

void C1SocketHeaders(uint32_t number, const std::vector<std::pair<std::string, std::string>>& headers) {
  if (Recorder* recorder = Get())
    recorder->Write(Kind::kNetworkRequest, number, [&](BrowserRecord& r) { r.Latin1(Id::kMethod, "GET").Latin1(Id::kHeaders, Lines(headers)); });
}

void C1SocketResponse(uint32_t number, const net::HttpResponseHeaders* headers) {
  if (Recorder* recorder = Get(); recorder && headers)
    recorder->Write(Kind::kNetworkResponse, number, [&](BrowserRecord& r) {
      r.U64(Id::kResult, static_cast<uint64_t>(headers->response_code())).U64(Id::kFlags, 0).Latin1(Id::kHeaders, Lines(*headers));
    });
}

void C1SocketData(uint32_t number, bool sent, int opcode, bool last, base::span<const uint8_t> bytes, std::optional<uint32_t> stream) {
  Recorder* recorder = Get();
  if (!recorder) return;
  // An empty message is a message too.
  do {
    const auto part = bytes.first(std::min(kPart, bytes.size()));
    bytes = bytes.subspan(part.size());
    const uint64_t offset = recorder->Advance(number, sent, part.size());
    recorder->Write(Kind::kSocketData, number, [&](BrowserRecord& r) {
      r.U64(Id::kType, static_cast<uint64_t>(opcode)).U64(Id::kFlags, (sent ? 1u : 0u) | (last && bytes.empty() ? 2u : 0u)).U64(Id::kOffset, offset);
      if (stream) r.U64(Id::kChannel, *stream);
      r.Bytes(Id::kValue, part);
    });
    opcode = 0;
  } while (!bytes.empty());
}

void C1SocketClosedByPage(uint32_t number) {
  if (Recorder* recorder = Get()) recorder->ClosedByPage(number);
}

void C1SocketEnd(uint32_t number, int error, uint32_t code, const std::string& reason) {
  Recorder* recorder = Get();
  if (!recorder) return;
  const auto sizes = recorder->Sizes(number);
  if (!sizes) return;
  const uint64_t by_page = recorder->IsClosedByPage(number) ? 1 : 0;  // Not below: Write() holds the lock.
  recorder->Write(Kind::kNetworkEnd, number, [&](BrowserRecord& r) {
    r.U64(Id::kResult, static_cast<uint64_t>(-static_cast<int64_t>(error))).U64(Id::kTotal, (*sizes)[0]).U64(Id::kCount, (*sizes)[1]).U64(Id::kFlags, code).Bytes(Id::kReason, base::as_byte_span(reason)).U64(Id::kType, by_page);
  });
  recorder->Close(number);
}

uint32_t C1TransportStart(const net::URLRequestContext* context, const std::string& url) {
  Recorder* recorder = Get();
  const bool is_private = PrivateContexts::Get().Has(context);
  if (!recorder || (is_private && !RecordsPrivate())) return 0;  // No request ever has the number 0, so nothing more is written.
  const uint32_t number = net::NetLog::Get()->NextID();
  recorder->Open(number);
  recorder->Write(Kind::kNetworkRequest, number, [&](BrowserRecord& r) {
    r.Latin1(Id::kUrl, url).Latin1(Id::kMethod, "WebTransport");
    if (is_private) r.U64(Id::kFlags, 1);
  });
  return number;
}

}  // namespace network
