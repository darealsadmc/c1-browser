#include "socket_tape.h"
#include "tapes.h"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <string_view>

#define CHECK(x) do { if (!(x)) { std::printf("FAILED line %d: %s\n", __LINE__, #x); std::exit(1); } } while (0)
using namespace c1;
using Step = SocketPlay::Step;

struct Message { uint32_t after; std::string_view text; bool binary = false; };
void Put(Packer& out, std::string_view address, bool opened, std::initializer_list<Message> messages, SocketEnd end, uint32_t end_after = 0, uint32_t code = 0) {
  out.Text(address);
  out.Text("chat");
  out.Text("");
  out.Byte(opened);
  out.Varint(messages.size());
  for (const Message& m : messages) {
    out.Varint(m.after);
    out.Byte(m.binary);
    out.Text(m.text);
  }
  out.Byte(static_cast<uint8_t>(end));
  out.Varint(end_after);
  out.Varint(code);
  out.Text("bye");
}

void Finds() {
  Packer out;
  Put(out, "wss://a.example/s?w=1", true, {}, SocketEnd::kStayedOpen);
  Put(out, "wss://a.example/s?w=2", true, {{0, "second"}}, SocketEnd::kStayedOpen);
  SocketTape tape;
  CHECK(tape.Load(out.out()) && tape.size() == 2);
  // The right address wins over one that comes first.
  const RecordedSocket* second = tape.Take("wss://a.example/s?w=2");
  CHECK(second && second->messages.size() == 1 && second->protocol == "chat" && second->reason == "bye");
  CHECK(!tape.Take("wss://a.example/other") && !tape.Take("wss://b.example/s?w=1"));
  const RecordedSocket* similar = tape.Take("wss://a.example/s?w=3");
  CHECK(similar && similar->address == "wss://a.example/s?w=1");
  CHECK(!tape.Take("wss://a.example/s?w=1"));
  // Every cut is noticed or ends between two connections.
  for (size_t n = 1; n < out.out().size(); n++) {
    const bool whole = tape.Load(std::span(out.out()).first(n));
    CHECK(whole ? tape.size() == 1 : tape.size() == 0);
  }
  CHECK(tape.Load({}) && tape.size() == 0);
}

const RecordedSocket& One(SocketTape& tape, Packer& out) {
  CHECK(tape.Load(out.out()));
  const RecordedSocket* found = tape.Take("ws://a/");
  CHECK(found);
  return *found;
}

void AnswersInOrder() {
  Packer out;
  Put(out, "ws://a/", true, {{0, "hello"}, {1, "one"}, {1, "more"}, {3, "three", true}}, SocketEnd::kByServer, 3, 4000);
  SocketTape tape;
  SocketPlay play(One(tape, out));
  CHECK(play.Next() == Step::kOpen && play.Next() == Step::kMessage && play.message().bytes.size() == 5);
  CHECK(play.Next() == Step::kNothing);
  play.PageSent();
  CHECK(play.Next() == Step::kMessage && play.Next() == Step::kMessage && play.message().bytes.size() == 4 && play.Next() == Step::kNothing);
  play.PageSent();
  CHECK(play.Next() == Step::kNothing);
  play.PageSent();
  CHECK(play.Next() == Step::kMessage && play.message().binary);
  CHECK(play.Next() == Step::kClose && !play.is_closing() && play.Next() == Step::kNothing);
}

void PageCloses() {
  Packer out;
  Put(out, "ws://a/", true, {{0, "hello"}, {5, "never"}}, SocketEnd::kByPage, 0, 1000);
  SocketTape tape;
  SocketPlay play(One(tape, out));
  CHECK(play.Next() == Step::kOpen && play.Next() == Step::kMessage && play.Next() == Step::kNothing);
  play.PageCloses();
  CHECK(play.Next() == Step::kClose && play.is_closing() && play.Next() == Step::kNothing);
  // The recorded page closed it. One that does not has it open for good.
  Packer quiet;
  Put(quiet, "ws://a/", true, {}, SocketEnd::kByPage, 0, 1000);
  SocketPlay open(One(tape, quiet));
  CHECK(open.Next() == Step::kOpen && open.Next() == Step::kNothing);
  SocketPlay early(open.recorded());
  early.PageCloses();
  CHECK(early.Next() == Step::kClose && early.Next() == Step::kNothing);
}

void NeverOpened() {
  Packer refused, waiting;
  Put(refused, "ws://a/", false, {}, SocketEnd::kBroken, 0, 1006);
  Put(waiting, "ws://a/", false, {}, SocketEnd::kStayedOpen);
  SocketTape tape;
  SocketPlay no(One(tape, refused));
  CHECK(no.Next() == Step::kClose && no.Next() == Step::kNothing);
  SocketPlay later(One(tape, waiting));
  CHECK(later.Next() == Step::kNothing);
}

// What src/socket-table.js wrote, see test/socket-table.test.js.
void ReadsOurTools(const std::string& folder) {
  std::ifstream in(folder + "/sockets.c1rec", std::ios::binary);
  const std::vector<uint8_t> file((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  Tapes tapes;
  CHECK(tapes.Load(file) && tapes.size() == 0);
  CHECK(!tapes.TakeSockets(true, "https://t.example/"));
  const auto taken = tapes.TakeSockets(false, "https://t.example/", "0");
  CHECK(taken);
  SocketTape tape;
  CHECK(tape.Load(taken->answers) && tape.size() == 2);
  const RecordedSocket* chat = tape.Take("wss://t.example/chat?w=1");
  CHECK(chat && chat->opened && chat->protocol == "v2" && chat->code == 1000 && chat->reason == "bye");
  CHECK(chat->end == SocketEnd::kByServer && chat->end_after == 2 && chat->messages.size() == 2);
  CHECK(chat->messages[1].binary && chat->messages[1].after == 2 && chat->messages[1].bytes.size() == 5);
  const RecordedSocket* none = tape.Take("wss://t.example/none");
  CHECK(none && !none->opened && none->end == SocketEnd::kBroken);
}

int main(int argc, char** argv) {
  Finds();
  AnswersInOrder();
  PageCloses();
  NeverOpened();
  if (argc > 1) ReadsOurTools(argv[1]);
  std::puts("ok");
}
