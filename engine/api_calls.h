// Decides which browser API calls are written down. Knows nothing of Blink or V8, so it is tested alone.
//
// The first calls of every API are looked at closely: each calling line and each different result is recorded. How many that are depends on
// the API: many for one that tells a page about its visitor, few for building the page, which can happen a million times. When an API has
// used them up, a line that was not seen before still gets some of its own. All other calls are counted. Both are written the 1st, 2nd,
// 4th, 8th... time, so a loop of a million calls leaves twenty records. What was counted since then follows from time to time, so that the
// numbers are exact in the end.
#ifndef C1_ENGINE_API_CALLS_H_
#define C1_ENGINE_API_CALLS_H_

#include <algorithm>
#include <cstdint>
#include <span>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "telemetry_ring.h"

namespace c1 {

struct Watch { std::string_view interface_name, names; };  // Names separated by spaces; empty means all of them.
inline constexpr Watch kWatched[] = {
    {"Navigator", ""}, {"WorkerNavigator", ""}, {"NavigatorUAData", ""}, {"PluginArray", ""}, {"Plugin", ""}, {"MimeTypeArray", ""}, {"MimeType", ""}, {"GPU", ""}, {"GPUAdapter", ""}, {"GPUAdapterInfo", ""}, {"GPUSupportedLimits", ""},
    {"Screen", ""}, {"ScreenOrientation", ""}, {"VisualViewport", ""}, {"MediaQueryList", ""}, {"NetworkInformation", ""}, {"BatteryManager", ""}, {"CSSStyleDeclaration", "getPropertyValue in"},
    {"Window", "innerWidth innerHeight outerWidth outerHeight screenX screenY screenLeft screenTop devicePixelRatio matchMedia getComputedStyle localStorage sessionStorage indexedDB caches cookieStore name crossOriginIsolated isSecureContext openDatabase queryLocalFonts scrollX scrollY pageXOffset pageYOffset btoa"}, {"WorkerGlobalScope", "btoa"},
    {"Document", "cookie referrer hidden visibilityState hasFocus fonts featurePolicy lastModified"},
    {"HTMLCanvasElement", "getContext toDataURL toBlob"}, {"OffscreenCanvas", "getContext convertToBlob"}, {"CanvasRenderingContext2D", "measureText getImageData isPointInPath fillText"}, {"OffscreenCanvasRenderingContext2D", "measureText getImageData isPointInPath fillText"}, {"TextMetrics", ""},
    {"WebGLRenderingContext", "getParameter getExtension getSupportedExtensions getShaderPrecisionFormat getContextAttributes readPixels"}, {"WebGL2RenderingContext", "getParameter getExtension getSupportedExtensions getShaderPrecisionFormat getContextAttributes readPixels getInternalformatParameter"}, {"WebGLShaderPrecisionFormat", ""},
    {"BaseAudioContext", ""}, {"AudioContext", ""}, {"OfflineAudioContext", ""}, {"AnalyserNode", ""}, {"DynamicsCompressorNode", ""}, {"AudioBuffer", ""},
    {"Permissions", ""}, {"PermissionStatus", ""}, {"MediaDevices", ""}, {"MediaDeviceInfo", ""}, {"MediaCapabilities", ""}, {"HTMLMediaElement", "canPlayType"}, {"MediaSource", "isTypeSupported"}, {"MediaRecorder", "isTypeSupported"}, {"SpeechSynthesis", ""}, {"SpeechSynthesisVoice", ""},
    {"RTCPeerConnection", ""}, {"RTCIceCandidate", ""}, {"RTCSessionDescription", ""}, {"Geolocation", ""}, {"GeolocationCoordinates", ""}, {"Gamepad", ""}, {"Keyboard", ""}, {"Notification", ""},
    {"Storage", ""}, {"StorageManager", ""}, {"CookieStore", ""}, {"CacheStorage", ""}, {"Cache", ""},
    {"IDBFactory", ""}, {"IDBDatabase", ""}, {"IDBObjectStore", ""}, {"IDBIndex", ""}, {"IDBCursor", ""}, {"IDBCursorWithValue", ""}, {"IDBRequest", "result error"}, {"FontFaceSet", ""}, {"FontFace", ""},
    {"chrome", ""}, {"Performance", ""}, {"PerformanceTiming", ""}, {"PerformanceNavigation", ""}, {"PerformanceObserver", ""}, {"MemoryInfo", ""}, {"Crypto", "getRandomValues randomUUID"},
    // Not about the visitor: how a payload is put together before it is sent. JSON.stringify comes from V8.
    {"SubtleCrypto", "encrypt sign digest"}, {"TextEncoder", "encode encodeInto"}, {"CompressionStream", ""},
    {"EventTarget", "addEventListener"}, {"Event", "isTrusted timeStamp"}, {"UIEvent", ""}, {"MouseEvent", ""}, {"PointerEvent", ""}, {"WheelEvent", ""}, {"KeyboardEvent", ""}, {"InputEvent", ""}, {"TouchEvent", ""}, {"Touch", ""}, {"DeviceMotionEvent", ""}, {"DeviceMotionEventAcceleration", ""}, {"DeviceOrientationEvent", ""},
    {"Element", "getBoundingClientRect getClientRects clientWidth clientHeight scrollWidth scrollHeight"}, {"HTMLElement", "offsetWidth offsetHeight offsetTop offsetLeft"}, {"Range", "getBoundingClientRect getClientRects"}, {"SVGTextContentElement", "getComputedTextLength getSubStringLength getExtentOfChar"},
};

// Whether a list names this API. `name` as V8 has it: "get userAgent", "set cookie", "toDataURL".
constexpr bool Listed(std::span<const Watch> list, std::string_view interface_name, std::string_view name) {
  if (name.starts_with("get ") || name.starts_with("set ")) name.remove_prefix(4);
  // A constructor carries only its own name.
  if (interface_name.empty()) interface_name = name;
  for (const Watch& w : list) {
    if (w.interface_name != interface_name) continue;
    if (w.names.empty() || interface_name == name) return true;
    for (std::string_view rest = w.names; !rest.empty();) {
      const size_t end = std::min(rest.find(' '), rest.size());
      if (rest.substr(0, end) == name) return true;
      rest.remove_prefix(std::min(end + 1, rest.size()));
    }
    return false;
  }
  return false;
}

// Writing to an API is watched like reading it.
constexpr bool Watched(std::string_view interface_name, std::string_view name) {
  // Listening for input with `onmousemove = ...`, which every element, the document and the window have.
  if (name.starts_with("set on")) {
    for (std::string_view input : {"mouse", "pointer", "touch", "key", "wheel", "scroll", "click", "device"})
      if (name.substr(6).starts_with(input)) return true;
  }
  return Listed(kWatched, interface_name, name);
}

// Calls that return an IDBRequest, which gets its answer later. They have a number, and what the page then reads from it names that number.
constexpr bool AsksDatabase(std::string_view interface_name, std::string_view name) {
  if (name.starts_with("get ") || name.starts_with("set ")) return false;
  return interface_name == "IDBFactory" || interface_name == "IDBObjectStore" || interface_name == "IDBIndex" || interface_name == "IDBCursor";
}
// How a script gets the contents of a response. Those of one that came out of a cache are in no other record. The last three give a blob or a
// stream, which the page reads later.
constexpr bool ReadsBody(std::string_view interface_name, std::string_view name) {
  return interface_name == "Response" && (name == "text" || name == "json" || name == "arrayBuffer" || name == "bytes" || name == "blob" || name == "get body" || name == "textStream");
}
constexpr bool AnswersOfDatabase(std::string_view interface_name, std::string_view name) { return interface_name == "IDBRequest" && (name == "get result" || name == "get error"); }

// What a script gets from one of the browser's lists by its index or its name, told by V8. The name is that of the function that does the
// same where there is one. Blink tells some of them itself, also those that found nothing.
enum class Pick : uint8_t { kName = 1, kIndex = 2, kAll = 3 };  // As in C1TellListed()
constexpr std::string_view NameOf(Pick pick) { return pick == Pick::kName ? "namedItem" : pick == Pick::kIndex ? "item" : "values"; }
constexpr bool ToldInBlink(std::string_view interface_name, Pick pick) {
  if (pick == Pick::kAll) return false;
  if (interface_name == "Storage" || interface_name == "PluginArray" || interface_name == "Plugin" || interface_name == "MimeTypeArray") return true;
  return pick == Pick::kName && interface_name.starts_with("CSSStyle");
}

// How closely the calls of an API are looked at.
enum class Level : uint8_t {
  kBusy,     // Building and moving the page
  kOther,    // Everything that has no list
  kWatched,  // kWatched above
};
// Interfaces whose functions a page can call all the time. "HTML" and the like stand for all that begin so.
inline constexpr std::string_view kBusyKinds[] = {"HTML", "SVG", "MathML", "CSS", "DOM", "WebGL", "GPU", "Intersection", "Resize", "Mutation"};
inline constexpr std::string_view kBusy[] = {
    "EventTarget", "Node", "Element", "Document", "DocumentFragment", "ShadowRoot", "Attr", "CharacterData", "Text", "Comment", "NodeList", "NamedNodeMap", "RadioNodeList", "Range", "StaticRange", "Selection",
    "TreeWalker", "NodeIterator", "StyleSheet", "StyleSheetList", "StylePropertyMap", "StylePropertyMapReadOnly", "Event", "CustomEvent", "CanvasRenderingContext2D", "OffscreenCanvasRenderingContext2D", "CanvasGradient",
    "CanvasPattern", "Path2D", "ImageData", "AudioParam", "TimeRanges", "IdleDeadline", "PerformanceEntry"};
constexpr Level LevelOf(std::string_view interface_name, std::string_view name) {
  if (Watched(interface_name, name)) return Level::kWatched;
  // `document` and `self` stand in every loop. fetch() and postMessage() do not.
  if (interface_name == "Window" || interface_name.ends_with("WorkerGlobalScope")) return name.starts_with("get ") ? Level::kBusy : Level::kOther;
  for (std::string_view kind : kBusyKinds) if (interface_name.starts_with(kind)) return Level::kBusy;
  for (std::string_view busy : kBusy) if (interface_name == busy) return Level::kBusy;
  return Level::kOther;
}

// One per thread.
class ApiCalls {
 public:
  ApiCalls();
  ~ApiCalls();

  // After this many calls of one API, looking at every caller would slow the page. After that only a line that has not had `line` calls of
  // its own is looked at.
  struct Budget { uint64_t calls, line; size_t long_bytes; };
  static constexpr Budget BudgetOf(Level level) {
    switch (level) {
      case Level::kBusy: return {20, 0, 64 << 10};
      case Level::kOther: return {200, 50, 256 << 10};
      case Level::kWatched: break;
    }
    return {2000, 2000, 2 << 20};
  }
  // To find a new line behind the budget, V8 has to be asked who calls. That costs about as much as a small function, so a thread does it
  // only this often. It is enough for a loop of a million calls and nothing that a page could feel.
  static constexpr uint64_t kMostAsked = 1'000'000;
  // Different callers and results kept apart. Past this, calls are still counted per API.
  static constexpr size_t kMaxPlaces = 100000;

  struct Calls;
  struct Api {
    Level level = Level::kOther;
    uint64_t calls = 0, long_bytes = 0;
    uint64_t record = 0;  // Number of a record that names it, 0 for none.
    C1_RAW Calls* here = nullptr;  // In the realm that called it last.
    bool answered = false;  // Every answer is kept for a replay, see answers.h.
    bool at_source = false;  // The same, but where Blink works it out.
    bool promised = false;  // So is what its promise becomes.
    bool asks_database = false, database_answer = false;
    bool told_elsewhere = false;  // See ToldInBlink().
    bool reads_body = false;
  };

  // Values longer than kShort are kept whole until an API has used up its `long_bytes`. After that only their start is, so that one API
  // that returns megabytes cannot push everything else out of the ring.
  static constexpr size_t kShort = 1024;
  static bool KeepWhole(Api& api, size_t bytes) {
    if (bytes <= kShort) return true;
    if (api.long_bytes + bytes > BudgetOf(api.level).long_bytes) return false;
    api.long_bytes += bytes;
    return true;
  }

  // Null the first time this API is seen; then Add it.
  Api* Find(uint64_t key) { auto it = apis_.find(key); return it == apis_.end() ? nullptr : &it->second; }
  Api* Add(uint64_t key, Level level) { return &apis_.try_emplace(key, Api{level}).first->second; }

  // Counts a call and says whether the caller and result have to be looked at.
  static bool LookClosely(Api& api) { return ++api.calls <= BudgetOf(api.level).calls; }
  // The same for a call behind that budget. `caller()` gives a number for the place in the code that calls, or 0 when nobody knows it. The
  // same place may have several numbers, and gets a budget for each.
  template <typename Caller>
  bool LookAtLine(uint64_t key, const Api& api, Caller caller) {
    const uint64_t most = BudgetOf(api.level).line;
    if (!most || asked_ >= kMostAsked) return false;
    asked_++;
    const uint64_t who = caller();
    if (!who) return false;
    const uint64_t line = Mix(key, who);
    auto it = lines_.find(line);
    if (it == lines_.end()) {
      if (lines_.size() >= kMaxPlaces) return false;
      it = lines_.emplace(line, 0).first;
    }
    if (it->second >= most) return false;
    it->second++;
    return true;
  }
  static bool Write(uint64_t count) { return (count & (count - 1)) == 0; }

  // The calls of one API in one realm.
  struct Calls {
    C1_RAW const Api* api;
    uint32_t realm;
    uint64_t count = 0, told = 0;
    bool waiting = false;
  };
  void CountIn(uint32_t realm, uint64_t key, Api& api) {
    if (!api.here || api.here->realm != realm) api.here = &calls_.try_emplace(Mix(key, realm), Calls{&api, realm}).first->second;
    api.here->count++;
    if (!std::exchange(api.here->waiting, true)) waiting_calls_.push_back(api.here);
  }

  // One line that got one result of one API. `told` is the count that was written last, in `record` or after it.
  struct Place {
    uint32_t realm = 0;
    uint64_t count = 0, told = 0, record = 0;
    bool waiting = false;
  };
  // How often this API was called from this place with this result. Null when there are too many places.
  Place* Count(uint64_t key, uint64_t place, uint64_t result, uint32_t realm = 0) {
    const uint64_t k = Mix(Mix(Mix(Mix(0, key), place), result), realm);
    auto it = places_.find(k);
    if (it == places_.end()) {
      if (places_.size() >= kMaxPlaces) return nullptr;
      it = places_.emplace(k, Place{realm}).first;
    }
    it->second.count++;
    return &it->second;
  }
  // The count of this place was not written.
  void TellLater(Place& place) {
    if (!std::exchange(place.waiting, true)) waiting_places_.push_back(&place);
  }
  // It was, in the record with this number. Returns how many of these calls had been told before.
  static uint64_t Told(Place& place, uint64_t record) {
    place.record = record;
    return std::exchange(place.told, place.count);
  }

  // The last call was none of the page's.
  static void Uncount(Api& api, Place* place) {
    api.calls--;
    api.here->count--;
    if (place) place->count--;
  }

  // Gives `calls(realm, record, count)` and `places(realm, record, count)` every number that changed since it was told last. What no
  // record has named yet cannot be told: its record was lost.
  template <typename TellCalls, typename TellPlaces>
  void Changed(TellCalls calls, TellPlaces places) {
    for (Calls* c : waiting_calls_) {
      c->waiting = false;
      if (c->count != c->told && c->api->record) calls(c->realm, c->api->record, c->told = c->count);
    }
    waiting_calls_.clear();
    for (Place* p : waiting_places_) {
      p->waiting = false;
      if (p->count != p->told && p->record) places(p->realm, p->record, p->told = p->count);
    }
    waiting_places_.clear();
  }

  static uint64_t Mix(uint64_t h, uint64_t v) {
    h = (h ^ v) * 0x9E3779B97F4A7C15ull;
    return h ^ (h >> 32);
  }

 private:
  std::unordered_map<uint64_t, Api> apis_;
  std::unordered_map<uint64_t, Calls> calls_;
  std::unordered_map<uint64_t, Place> places_;
  std::unordered_map<uint64_t, uint64_t> lines_;  // API and caller -> calls looked at behind the budget of the API
  uint64_t asked_ = 0;
  std::vector<Calls*> waiting_calls_;
  std::vector<Place*> waiting_places_;
};
inline ApiCalls::ApiCalls() = default;
inline ApiCalls::~ApiCalls() = default;

}  // namespace c1

#endif  // C1_ENGINE_API_CALLS_H_
