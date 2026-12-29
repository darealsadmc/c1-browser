#include "record_format.h"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <new>
#include <string>

#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

struct Memory {
  explicit Memory(uint64_t capacity) : p(static_cast<uint8_t*>(::operator new(sizeof(RingHeader) + capacity, std::align_val_t{64}))) { std::memset(p, 0, sizeof(RingHeader) + capacity); }
  ~Memory() { ::operator delete(p, std::align_val_t{64}); }
  uint8_t* p;
};

// A page and its worker, as real hooks would write them. src/recording.js has to read the same values back.
std::vector<uint8_t> Sample(uint64_t capacity) {
  Memory m(capacity); RingReader reader(m.p, capacity);
  StreamWriter page(RingWriter(m.p, capacity), 1), worker(RingWriter(m.p, capacity), 2);
  std::string source(3000, 'x'); source.replace(0, 12, "var a = 1;//");
  const StackFrame stack[] = {{7, 10, 3}, {7, 99, 1}};
  page.Begin(Kind::kStreamBegin, 0, 100).U64(Id::kVersion, kFormatVersion).Latin1(Id::kType, "page").Commit();
  page.Begin(Kind::kRealmBegin, 1, 101).Latin1(Id::kType, "main").Latin1(Id::kOrigin, "https://t.example").Commit();
  page.Begin(Kind::kScriptCompiled, 1, 102).U64(Id::kScript, 7).Latin1(Id::kSource, source).Commit();
  page.Begin(Kind::kClockRead, 1, 103).Latin1(Id::kApi, "Date.now").F64(Id::kValue, 1798484265288.0).Commit();
  page.Begin(Kind::kCookieWrite, 1, 104).Latin1(Id::kApi, "document.cookie").Utf16(Id::kValue, std::u16string(u"k=\xD800\u00e9")).Stack(stack).Commit();
  page.Begin(Kind::kMessageSend, 1, 105).U64(Id::kEdge, 900).Commit();
  worker.Begin(Kind::kStreamBegin, 0, 106).U64(Id::kVersion, kFormatVersion).Latin1(Id::kType, "worker").U64(Id::kParentStream, 1).Commit();
  worker.Begin(Kind::kMessageReceive, 1, 107).U64(Id::kEdge, 900).Commit();
  const uint8_t random[] = {1, 2, 254, 255};
  worker.Begin(Kind::kRandomRead, 1, 108).Latin1(Id::kApi, "getRandomValues").Bytes(Id::kValue, random).Commit();
  worker.Begin(Kind::kStreamEnd, 0, 109).Commit();
  page.Begin(Kind::kStreamEnd, 0, 110).Commit();
  std::vector<uint8_t> file(std::begin(kFileMagic), std::end(kFileMagic)), record; uint32_t kind; Envelope e; std::vector<Field> fields;
  while (reader.Read(kind, record) == ReadResult::kRecord) { CHECK(ParseRecord(record, e, fields)); AppendToFile(file, 42, kind, record); }
  return file;
}

void Hostile() {
  Memory m(1 << 14); RingReader reader(m.p, 1 << 14); StreamWriter w(RingWriter(m.p, 1 << 14), 1);
  w.Begin(Kind::kCookieWrite, 1, 5).U64(Id::kScript, 1).Utf16(Id::kValue, u"abc").Bytes(Id::kStack, std::vector<uint8_t>(24)).Commit();
  uint32_t kind; std::vector<uint8_t> good; CHECK(reader.Read(kind, good) == ReadResult::kRecord);
  Envelope e; std::vector<Field> f; CHECK(ParseRecord(good, e, f) && f.size() == 3);
  // Exact-size heap copies, so a read past the end is a real out-of-bounds access under a sanitizer.
  int accepted = 0;
  for (size_t n = 0; n < good.size(); n++) { std::vector<uint8_t> cut(good.begin(), good.begin() + n); accepted += ParseRecord(cut, e, f); }
  CHECK(accepted == 3);  // Only cuts that fall exactly between fields still parse.
  for (size_t i = 24; i < good.size(); i++) for (int v : {0, 1, 127, 255}) {
    std::vector<uint8_t> bad(good); bad[i] = static_cast<uint8_t>(v);
    if (ParseRecord(bad, e, f)) for (const Field& x : f) CHECK(x.bytes.empty() || (x.bytes.data() >= bad.data() && x.bytes.data() + x.bytes.size() <= bad.data() + bad.size()));
  }
  auto big = w.Begin(Kind::kHostRead, 1, 6); for (int i = 0; i < 600; i++) big.U64(Id::kCount, i); CHECK(!big.Commit());
}

// A value that is longer than the ring arrives whole when somebody waits for the reader. Without that, most of it is lost.
RingReader* emptied = nullptr;
size_t arrived = 0;
void Empty() {
  uint32_t kind; std::vector<uint8_t> record;
  while (emptied->Read(kind, record) == ReadResult::kRecord) {
    Envelope e; std::vector<Field> fields;
    CHECK(ParseRecord(record, e, fields));
    if (static_cast<Kind>(kind) == Kind::kBlobPart) arrived += fields.back().bytes.size();
  }
}
void LongValues() {
  constexpr uint64_t kCapacity = 4 << 20;
  const std::string code(10 << 20, 'c');
  for (const bool waits : {false, true}) {
    Memory m(kCapacity); RingReader reader(m.p, kCapacity);
    StreamWriter writer(RingWriter(m.p, kCapacity), 1);
    emptied = &reader; arrived = 0;
    if (waits) writer.WaitBetween(Empty);
    writer.Begin(Kind::kFunctionCode, 1, 1).Latin1(Id::kValue, code).Commit();
    Empty();
    CHECK((arrived == code.size()) == waits);
  }
}

int main(int argc, char** argv) {
  CHECK(Crc32(std::vector<uint8_t>{'1', '2', '3', '4', '5', '6', '7', '8', '9'}) == 0xCBF43926u);
  Hostile();
  LongValues();
  const auto full = Sample(1 << 16), lossy = Sample(1 << 11);
  CHECK(lossy.size() < full.size());
  if (argc > 1) for (auto& [name, data] : {std::pair<const char*, const std::vector<uint8_t>&>{"full.c1rec", full}, {"lossy.c1rec", lossy}}) {
    std::ofstream out(std::string(argv[1]) + "/" + name, std::ios::binary);
    out.write(reinterpret_cast<const char*>(data.data()), static_cast<std::streamsize>(data.size())); CHECK(out.good());
  }
  // What an agent did and which page was closed is for the browser alone to say, whatever stream a page claims.
  for (Kind kind : {Kind::kAgentDid, Kind::kPageClosed, Kind::kProcessGone}) for (uint32_t stream : {0u, 1u, 7u}) {
    CHECK(!PageMayWrite(kind, {1, 1, stream, 1}) && !NetworkMayWrite(kind, {1, 1, stream, 1}));
  }
  CHECK(PageMayWrite(Kind::kApiCall, {1, 1, 1, 1}));
  std::puts("record format: all passed");
}
