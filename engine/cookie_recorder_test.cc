#include "cookie_recorder.h"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <new>
#include <string>

#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;

ScriptString S(const std::string& s) { return {s.data(), s.size(), true}; }
ScriptString S(const std::u16string& s) { return {s.data(), s.size(), false}; }

int main(int argc, char** argv) {
  constexpr uint64_t kCapacity = 1 << 17;
  auto* p = static_cast<uint8_t*>(::operator new(sizeof(RingHeader) + kCapacity, std::align_val_t{64}));
  std::memset(p, 0, sizeof(RingHeader) + kCapacity);
  RingReader reader(p, kCapacity); StreamWriter w(RingWriter(p, kCapacity), 1);
  std::vector<StackFrame> deep; for (uint32_t i = 0; i < 100; i++) deep.push_back({5, i + 1, 2});
  const std::string plain = "sid=abc; path=/; secure", empty, thousand(1000, 'n'), big(9000, 'v');
  const std::u16string odd = u"k=\xDC00\u4e2d";
  w.Begin(Kind::kStreamBegin, 0, 1).U64(Id::kVersion, kFormatVersion).Latin1(Id::kType, "page").Commit();
  CHECK(RecordCookieWrite(w, 1, 2, {.api = "document.cookie", .value = S(plain), .accepted = true, .stack = std::span(deep).first(2)}));
  CHECK(RecordCookieWrite(w, 1, 3, {.api = "document.cookie", .value = S(odd), .accepted = false}));
  CHECK(RecordCookieWrite(w, 2, 4, {.api = "cookieStore.set", .name = S(plain), .value = S(empty), .expires = 1.5e12}));
  // Every field near or over its limit at once: must be kept whole, not dropped.
  CHECK(RecordCookieWrite(w, 1, 5, {.api = "cookieStore.set", .name = S(thousand), .value = S(big), .domain = S(thousand), .path = S(thousand), .expires = 1.0, .stack = deep, .stack_depth = 250}));
  w.Begin(Kind::kStreamEnd, 0, 6).Commit();
  std::vector<uint8_t> file(std::begin(kFileMagic), std::end(kFileMagic)), record; uint32_t kind; Envelope e; std::vector<Field> f;
  while (reader.Read(kind, record) == ReadResult::kRecord) { CHECK(ParseRecord(record, e, f)); AppendToFile(file, 7, kind, record); }
  // A full ring drops the record and says so; it never waits.
  int lost = 0; for (int i = 0; i < 200; i++) lost += !RecordCookieWrite(w, 1, 7, {.api = "document.cookie", .value = S(thousand)});
  CHECK(lost > 0);
  ::operator delete(p, std::align_val_t{64});
  if (argc > 1) { std::ofstream out(std::string(argv[1]) + "/cookies.c1rec", std::ios::binary); out.write(reinterpret_cast<const char*>(file.data()), static_cast<std::streamsize>(file.size())); CHECK(out.good()); }
  std::puts("cookie recorder: all passed");
}
