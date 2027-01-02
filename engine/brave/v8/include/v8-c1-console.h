// What a page writes to the console, and what lies inside the values it writes. A header of its own, because nearly all of V8 is compiled
// again when v8-c1.h changes.
//
// Nothing here runs script, calls an interceptor or changes an object, and nothing takes longer because a value is large: a page can log a
// list of a million entries and look at the clock. What only code could tell is named and not read.
#ifndef BRAVE_V8_INCLUDE_V8_C1_CONSOLE_H_
#define BRAVE_V8_INCLUDE_V8_C1_CONSOLE_H_

#include <cstddef>
#include <cstdint>
#include <span>
#include <string>

#include "v8/include/v8-isolate.h"
#include "v8/include/v8-local-handle.h"
#include "v8/include/v8-object.h"
#include "v8/include/v8-primitive.h"

namespace v8::c1 {

inline constexpr int kMostConsoleValues = 32;

struct ConsoleCall {
  Isolate* isolate;
  const char* method;              // "log", the same pointer for the same method
  std::span<Local<Value>> values;  // The first kMostConsoleValues, after %s, %d, %i and %f were worked out as the standard says
  int count;                       // How many there were
};
using ConsoleHook = void (*)(const ConsoleCall&);

// Called for every function of `console` and of console.context(), whether or not developer tools listen. An assert that holds is not told.
// The hook must not run script.
V8_EXPORT void SetConsoleHook(ConsoleHook hook);

// One property, or one entry of a Map or Set.
struct Held {
  Local<Value> name;   // A String, a Symbol or the Number of an index. Of a Map the key, of a Set nothing.
  Local<Value> value;  // Empty where nothing is
  bool is_read;        // False for what only code could tell, such as a getter
};
struct HeldCount {
  size_t given;      // How many of `out` were filled in
  size_t whole;      // How many there are
  bool is_opened;    // False for a proxy and for an object of the browser
};

// The first enumerable properties of an object itself, its elements first. Holes of a list are given without a value.
V8_EXPORT HeldCount FirstProperties(Isolate* isolate, Local<Object> object, std::span<Held> out);
// The first entries of a Map or Set, in its order.
V8_EXPORT HeldCount FirstEntries(Isolate* isolate, Local<Object> collection, std::span<Held> out);
// One property of the object itself, also one that is not enumerable. Empty when it is not there or not plain data.
V8_EXPORT Local<Value> PlainProperty(Isolate* isolate, Local<Object> object, const char* name);

// One of the calls that an error was made in. An async one is waiting for the one before it.
struct ErrorCall {
  int script, line, column;  // Lines and columns begin at 1.
  bool is_async;
  Local<String> name;
};
// The first calls that an error keeps, as `stack` has them. V8 has more about them only while somebody debugs. Once the page has asked for `stack`,
// V8 keeps that text instead: then `text` is filled in and no call is given.
V8_EXPORT size_t ErrorCalls(Isolate* isolate, Local<Object> error, std::span<ErrorCall> out, Local<String>* text);

// The first characters of a string, without joining the parts that it may still consist of. They can be fewer than `most` when there are very
// many parts.
V8_EXPORT std::u16string Beginning(Isolate* isolate, Local<String> string, size_t most);

}  // namespace v8::c1

#endif  // BRAVE_V8_INCLUDE_V8_C1_CONSOLE_H_
