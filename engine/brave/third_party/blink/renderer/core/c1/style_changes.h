// Which line of a script changed the style of an element, for the pictures that a style asks for. Blink works out styles later, often while
// other code measures the page, and that code did not ask for anything. Main thread only. Like recorder.h, nothing here is reachable from a page.
#ifndef BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STYLE_CHANGES_H_
#define BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STYLE_CHANGES_H_

#include <cstdint>
#include <optional>

#include "brave/third_party/blink/renderer/core/c1/recorder.h"
#include "third_party/blink/renderer/core/core_export.h"
#include "third_party/blink/renderer/platform/wtf/allocator/allocator.h"

namespace blink {

class Document;
class Element;
class Node;
class RuleInvalidationData;

// The style of `node`, or of what is below or beside it, has to be worked out again. Call it where that is noted down. Who runs now did it;
// without a running script it was the parser, the person or the browser.
CORE_EXPORT void C1StyleChanged(Node& node);

// The rules of the document were put together again.
void C1StyleRules(const Document&, const RuleInvalidationData&);

// While styles are worked out. The browser marks more elements then, which are no changes of their own. After the whole of it the changes are
// done with.
class CORE_EXPORT C1StyleUpdate {
  STACK_ALLOCATED();

 public:
  enum Extent { kWhole, kPart };
  explicit C1StyleUpdate(Document&, Extent = kWhole);
  C1StyleUpdate(const C1StyleUpdate&) = delete;
  C1StyleUpdate& operator=(const C1StyleUpdate&) = delete;
  ~C1StyleUpdate();
  static bool Runs(const Document&);

 private:
  Document& document_;
  const Extent extent_;
  C1StyleUpdate* const outer_;
};

// While the style of `element` asks for its pictures. Null for a font: a style or a script can have asked for it, and that is not told apart.
class CORE_EXPORT C1StyleAsks {
  STACK_ALLOCATED();

 public:
  explicit C1StyleAsks(const Element* element);
  C1StyleAsks(const C1StyleAsks&) = delete;
  C1StyleAsks& operator=(const C1StyleAsks&) = delete;
  ~C1StyleAsks();
  static const C1StyleAsks* Current();
  const Element* element() const { return element_; }

 private:
  const Element* const element_;
  const C1StyleAsks* const outer_;
};

// Who changed the style that asks now. The numbers are in the file format: `Flags` of RequestStart.
struct C1StyleAuthor {
  DISALLOW_NEW();
  enum class Sure : uint8_t {
    kNoStyle = 0,   // The request comes from no style.
    kCertain = 1,   // This line, `asker`
    kOneOf = 2,     // One of several, or more than were kept. `asker` is the last known one, and can be empty.
    kNoScript = 3,  // No script changed it: the HTML, the person or the browser
  };
  Sure sure = Sure::kNoStyle;
  C1Asker asker;
  uint32_t lines = 0;  // How many different ones there are, for kOneOf
};
// `writer`: who wrote the value with the address into a style, when a script did. Nothing when it is not told apart, see C1StyleAsks.
std::optional<C1StyleAuthor> C1WhoStyled(const C1Asker* writer);

// The browser went into code of the page, or a function of the browser that the page called has ended. Changes between two of these come from
// the same line, so its place is only looked up once.
void C1StyleCallOver();

}  // namespace blink

#endif  // BRAVE_THIRD_PARTY_BLINK_RENDERER_CORE_C1_STYLE_CHANGES_H_
