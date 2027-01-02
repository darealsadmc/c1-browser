// Tells C1 what a page writes to the console, and looks into the values. Included by builtins-console.cc and by nothing else, because the
// functions of v8-c1-console.h are written out here.
#ifndef V8_API_C1_CONSOLE_CALLS_H_
#define V8_API_C1_CONSOLE_CALLS_H_

#include <algorithm>
#include <atomic>
#include <string>
#include <vector>

#include "brave/v8/include/v8-c1-console.h"
#include "src/api/api-inl.h"
#include "src/builtins/builtins-utils-inl.h"
#include "src/common/assert-scope.h"
#include "src/execution/messages.h"
#include "src/objects/call-site-info-inl.h"
#include "src/objects/debug-objects-inl.h"
#include "src/objects/descriptor-array-inl.h"
#include "src/objects/dictionary-inl.h"
#include "src/objects/js-collection-inl.h"
#include "src/objects/js-objects-inl.h"
#include "src/objects/lookup-inl.h"
#include "src/objects/objects-inl.h"
#include "src/objects/ordered-hash-table-inl.h"
#include "src/objects/string-inl.h"

namespace v8::internal {

inline std::atomic<v8::c1::ConsoleHook> g_c1_console_hook{nullptr};

V8_NOINLINE inline void C1TellConsole(Isolate* isolate, const BuiltinArguments& args, const char* method) {
  HandleScope scope(isolate);
  Local<v8::Value> values[v8::c1::kMostConsoleValues];
  const int count = args.length() - 1;  // The first is the receiver.
  const int given = std::min(count, v8::c1::kMostConsoleValues);
  for (int i = 0; i < given; i++) values[i] = Utils::ToLocal(args.at<Object>(i + 1));
  const v8::c1::ConsoleCall call{reinterpret_cast<v8::Isolate*>(isolate), method, std::span(values, static_cast<size_t>(given)), count};
  g_c1_console_hook.load(std::memory_order_relaxed)(call);
}

// Costs one load when nothing is recorded.
inline void C1ConsoleCall(Isolate* isolate, const BuiltinArguments& args, const char* method) {
  if (V8_UNLIKELY(g_c1_console_hook.load(std::memory_order_relaxed))) C1TellConsole(isolate, args, method);
}

// Whether the properties of an object lie in memory and nobody is asked for them.
inline bool C1IsOpen(Tagged<JSAny> object) {
  if (!IsJSObject(object)) return false;  // A proxy, or an object of WASM
  Tagged<Map> map = Cast<JSObject>(object)->map();
  return !IsSpecialReceiverMap(map) && !map->has_named_interceptor() && !map->has_indexed_interceptor() && !map->is_access_check_needed() &&
         !IsJSModuleNamespace(object);
}

// What lies at the place the iterator stands at.
inline bool C1ReadPlain(LookupIterator& it, Local<v8::Value>* value) {
  if (it.state() != LookupIterator::DATA) return false;
  *value = Utils::ToLocal(DirectHandle<Object>(it.GetDataValue()));
  return true;
}

// Fills in `out` and counts on. Entries that were only counted cost nothing worth measuring; of more than kMostSteps only the number is told.
class C1Finder {
 public:
  static constexpr size_t kMostSteps = 2048;
  C1Finder(Isolate* isolate, DirectHandle<JSObject> object, std::span<v8::c1::Held> out) : isolate_(isolate), object_(object), out_(out) {}

  v8::c1::HeldCount Find() {
    Elements();
    Named();
    return {given_, whole_, true};
  }

 private:
  void Put(Local<v8::Value> name, LookupIterator& it) {
    v8::c1::Held held{name, {}, true};
    if (it.state() != LookupIterator::NOT_FOUND) held.is_read = C1ReadPlain(it, &held.value);
    out_[given_++] = held;
  }
  void PutElement(size_t index) {
    LookupIterator it(isolate_, object_, index, LookupIterator::OWN_SKIP_INTERCEPTOR);
    Put(Utils::ToLocal(isolate_->factory()->NewNumberFromSize(index)), it);
  }

  void Elements() {
    const ElementsKind kind = object_->GetElementsKind();
    if (IsTypedArrayOrRabGsabTypedArrayElementsKind(kind)) return;  // Bytes, which are read as such
    if (IsDictionaryElementsKind(kind)) {
      Scattered();
      return;
    }
    size_t length = object_->elements()->length().value();
    const bool is_list = IsJSArray(*object_);
    if (is_list) length = static_cast<size_t>(Object::NumberValue(Cast<JSArray>(*object_)->length()));
    if (is_list) {
      // Every place counts, also an empty one.
      whole_ += length;
      for (size_t i = 0; i < length && given_ < out_.size(); i++) PutElement(i);
      return;
    }
    // An object with indexes has room for more than it holds.
    for (size_t i = 0; i < std::min(length, kMostSteps); i++) {
      LookupIterator it(isolate_, object_, i, LookupIterator::OWN_SKIP_INTERCEPTOR);
      if (it.state() == LookupIterator::NOT_FOUND) continue;
      whole_++;
      if (given_ < out_.size()) Put(Utils::ToLocal(isolate_->factory()->NewNumberFromSize(i)), it);
    }
  }

  // Few elements far apart. They lie in no order, so the lowest of those that were seen come first.
  void Scattered() {
    std::vector<uint32_t> found;
    const bool is_list = IsJSArray(*object_);
    {
      DisallowGarbageCollection no_gc;
      Tagged<NumberDictionary> dictionary = object_->element_dictionary();
      whole_ += is_list ? static_cast<size_t>(Object::NumberValue(Cast<JSArray>(*object_)->length())) : dictionary->NumberOfElements();
      const ReadOnlyRoots roots(isolate_);
      size_t steps = 0;
      for (InternalIndex i : dictionary->IterateEntries()) {
        if (++steps > kMostSteps) break;
        Tagged<Object> key;
        if (dictionary->ToKey(roots, i, &key)) found.push_back(static_cast<uint32_t>(Object::NumberValue(Cast<Number>(key))));
      }
    }
    std::sort(found.begin(), found.end());
    for (uint32_t index : found) {
      if (given_ == out_.size()) break;
      PutElement(index);
    }
  }

  void Named() {
    std::vector<IndirectHandle<Name>> names;
    const size_t room = out_.size() - given_;
    auto look = [&](Tagged<Object> key, PropertyDetails details) {
      if (!details.IsEnumerable() || (IsSymbol(key) && Cast<Symbol>(key)->is_any_private())) return;
      whole_++;
      if (names.size() < room) names.emplace_back(Cast<Name>(key), isolate_);
    };
    if (object_->HasFastProperties()) {
      Tagged<Map> map = object_->map();
      Tagged<DescriptorArray> descriptors = map->instance_descriptors();
      for (InternalIndex i : map->IterateOwnDescriptors()) look(descriptors->GetKey(i), descriptors->GetDetails(i));
    } else if constexpr (!V8_ENABLE_SWISS_NAME_DICTIONARY_BOOL) {
      Tagged<NameDictionary> dictionary = object_->property_dictionary();
      const ReadOnlyRoots roots(isolate_);
      // In a dictionary the order is kept beside each name.
      std::vector<std::pair<int, InternalIndex>> order;
      size_t steps = 0;
      for (InternalIndex i : dictionary->IterateEntries()) {
        if (++steps > kMostSteps) break;
        Tagged<Object> key;
        if (dictionary->ToKey(roots, i, &key)) order.emplace_back(dictionary->DetailsAt(i).dictionary_index(), i);
      }
      std::sort(order.begin(), order.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
      for (const auto& [_, i] : order) look(dictionary->KeyAt(i), dictionary->DetailsAt(i));
      if (steps > kMostSteps) whole_ = std::max<size_t>(whole_, dictionary->NumberOfElements());
    }
    for (IndirectHandle<Name> name : names) {
      LookupIterator it(isolate_, object_, name, LookupIterator::OWN_SKIP_INTERCEPTOR);
      Put(Utils::ToLocal(Cast<Object>(name)), it);
    }
  }

  Isolate* const isolate_;
  const DirectHandle<JSObject> object_;
  const std::span<v8::c1::Held> out_;
  size_t given_ = 0, whole_ = 0;
};

}  // namespace v8::internal

namespace v8::c1 {

void SetConsoleHook(ConsoleHook hook) { i::g_c1_console_hook.store(hook, std::memory_order_relaxed); }

HeldCount FirstProperties(Isolate* isolate, Local<Object> object, std::span<Held> out) {
  i::Isolate* i_isolate = reinterpret_cast<i::Isolate*>(isolate);
  i::DisallowJavascriptExecution no_script(i_isolate);
  auto receiver = Utils::OpenDirectHandle(*object);
  if (!i::C1IsOpen(*receiver)) return {0, 0, false};
  return i::C1Finder(i_isolate, i::Cast<i::JSObject>(receiver), out).Find();
}

HeldCount FirstEntries(Isolate* isolate, Local<Object> collection, std::span<Held> out) {
  i::Isolate* i_isolate = reinterpret_cast<i::Isolate*>(isolate);
  auto receiver = Utils::OpenDirectHandle(*collection);
  const i::ReadOnlyRoots roots(i_isolate);
  HeldCount count{0, 0, true};
  auto read = [&](auto table, auto value_of) {
    count.whole = static_cast<size_t>(table->NumberOfElements());
    size_t steps = 0;
    for (i::InternalIndex entry : table->IterateEntries()) {
      if (count.given == out.size() || ++steps > i::C1Finder::kMostSteps) break;
      i::Tagged<i::Object> key;
      if (!table->ToKey(roots, entry, &key)) continue;  // It was deleted.
      out[count.given++] = value_of(table, entry, key);
    }
  };
  auto local = [&](i::Tagged<i::Object> value) { return Utils::ToLocal(i::direct_handle(value, i_isolate)); };
  if (i::IsJSMap(*receiver)) {
    read(i::direct_handle(i::Cast<i::OrderedHashMap>(i::Cast<i::JSMap>(*receiver)->table()), i_isolate),
         [&](auto table, i::InternalIndex entry, i::Tagged<i::Object> key) {
           const Local<Value> name = local(key);
           return Held{name, local(table->ValueAt(entry)), true};
         });
  } else if (i::IsJSSet(*receiver)) {
    read(i::direct_handle(i::Cast<i::OrderedHashSet>(i::Cast<i::JSSet>(*receiver)->table()), i_isolate),
         [&](auto, i::InternalIndex, i::Tagged<i::Object> key) { return Held{{}, local(key), true}; });
  } else {
    count.is_opened = false;
  }
  return count;
}

Local<Value> PlainProperty(Isolate* isolate, Local<Object> object, const char* name) {
  i::Isolate* i_isolate = reinterpret_cast<i::Isolate*>(isolate);
  i::DisallowJavascriptExecution no_script(i_isolate);
  auto receiver = Utils::OpenDirectHandle(*object);
  if (!i::C1IsOpen(*receiver)) return {};
  i::LookupIterator it(i_isolate, receiver, i_isolate->factory()->InternalizeUtf8String(name), i::LookupIterator::OWN_SKIP_INTERCEPTOR);
  Local<Value> value;
  return i::C1ReadPlain(it, &value) ? value : Local<Value>();
}

size_t ErrorCalls(Isolate* isolate, Local<Object> error, std::span<ErrorCall> out, Local<String>* text) {
  i::Isolate* i_isolate = reinterpret_cast<i::Isolate*>(isolate);
  i::DisallowJavascriptExecution no_script(i_isolate);
  i::Handle<i::Object> kept = i::ErrorUtils::GetErrorStackProperty(i_isolate, Utils::OpenDirectHandle(*error)).error_stack;
  if (i::IsErrorStackData(*kept)) {
    const i::Tagged<i::ErrorStackData> both = i::Cast<i::ErrorStackData>(*kept);
    kept = both->HasFormattedStack() ? i::handle(i::Cast<i::Object>(both->formatted_stack()), i_isolate)
                                     : i::handle(i::Cast<i::Object>(both->raw_data_for_call_site_infos()), i_isolate);
  }
  if (i::IsString(*kept)) *text = Utils::ToLocal(i::Cast<i::String>(kept));
  if (!i::IsFixedArray(*kept)) return 0;
  // A page can have V8 keep as many calls as it likes, and reading them all would take time.
  i::Handle<i::FixedArray> raw = i::Cast<i::FixedArray>(kept);
  const uint32_t most = static_cast<uint32_t>(out.size()) * i::CallSiteInfo::Fields::kCount;
  if (raw->ulength().value() > most) raw = i_isolate->factory()->CopyFixedArrayUpTo(raw, most);
  raw = i::CallSiteInfo::ExpandDeferredFrames(i_isolate, raw);
  size_t given = 0;
  const int count = static_cast<int>(raw->ulength().value() / i::CallSiteInfo::Fields::kCount);
  for (int n = 0; n < count && given < out.size(); n++) {
    i::DirectHandle<i::CallSiteInfo> call = i::CallSiteInfo::ConstructFromRawData(i_isolate, raw, n);
    if (!call->IsSubjectToDebugging()) continue;  // V8's own
    out[given++] = {call->GetScriptId(), i::CallSiteInfo::GetLineNumber(call), i::CallSiteInfo::GetColumnNumber(call), call->IsAsync(),
                    Utils::ToLocal(i::CallSiteInfo::GetFunctionDebugName(call))};
  }
  return given;
}

std::u16string Beginning(Isolate* isolate, Local<String> string, size_t most) {
  // String::Flatten() joins all parts first. Of a text of a hundred megabytes that takes long enough to be measured.
  static constexpr size_t kMostParts = 20000;
  i::DisallowGarbageCollection no_gc;
  std::u16string out;
  std::vector<i::Tagged<i::String>> parts{*Utils::OpenDirectHandle(*string)};
  for (size_t steps = 0; !parts.empty() && out.size() < most && steps < kMostParts; steps++) {
    i::Tagged<i::String> part = parts.back();
    parts.pop_back();
    if (i::IsConsString(part)) {
      parts.push_back(i::Cast<i::ConsString>(part)->second());
      parts.push_back(i::Cast<i::ConsString>(part)->first());
      continue;
    }
    const size_t at = out.size(), n = std::min<size_t>(part->length(), most - at);
    if (!n) continue;
    out.resize(at + n);
    i::String::WriteToFlat(part, reinterpret_cast<base::uc16*>(out.data() + at), 0, static_cast<uint32_t>(n));
  }
  return out;
}

}  // namespace v8::c1

#endif  // V8_API_C1_CONSOLE_CALLS_H_
