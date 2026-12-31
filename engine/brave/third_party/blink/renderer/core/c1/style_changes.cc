#include "brave/third_party/blink/renderer/core/c1/style_changes.h"

#include <algorithm>
#include <utility>

#include "brave/v8/include/v8-c1.h"
#include "third_party/blink/renderer/core/css/invalidation/rule_invalidation_data.h"
#include "third_party/blink/renderer/core/css/style_engine.h"
#include "third_party/blink/renderer/core/dom/container_node.h"
#include "third_party/blink/renderer/core/dom/document.h"
#include "third_party/blink/renderer/core/dom/element.h"
#include "third_party/blink/renderer/core/execution_context/agent.h"
#include "third_party/blink/renderer/core/execution_context/execution_context.h"
#include "third_party/blink/renderer/platform/heap/collection_support/heap_hash_map.h"
#include "third_party/blink/renderer/platform/heap/collection_support/heap_hash_set.h"
#include "third_party/blink/renderer/platform/heap/collection_support/heap_vector.h"
#include "third_party/blink/renderer/platform/heap/persistent.h"
#include "third_party/blink/renderer/platform/wtf/std_lib_extras.h"
#include "third_party/blink/renderer/platform/wtf/vector.h"
#include "third_party/blink/renderer/platform/wtf/vector_traits.h"

namespace blink {
namespace c1_style {

struct Mark {
  DISALLOW_NEW();

 public:
  Mark(Node* n, uint32_t w) : node(n), who(w) {}
  void Trace(Visitor* visitor) const { visitor->Trace(node); }
  Member<Node> node;
  uint32_t who;
};

}  // namespace c1_style
}  // namespace blink

WTF_ALLOW_CLEAR_UNUSED_SLOTS_WITH_MEM_FUNCTIONS(blink::c1_style::Mark)

namespace blink {
namespace {

using c1_style::Mark;

// Between two updates of one document. A place costs about a microsecond, and a page can change thousands of elements before anything is drawn.
constexpr wtf_size_t kMostPlaces = 1000, kMostMarks = 5000;
constexpr wtf_size_t kCompared = 8;  // So many of the last places are looked through for the same one.
constexpr uint32_t kNobody = 0;      // No script. Others are the place in `askers_`, from 1.

bool SamePlace(const c1::StackFrame& a, const c1::StackFrame& b) { return a.script == b.script && a.line == b.line && a.column == b.column; }
bool SameLine(const C1Asker& a, const C1Asker& b) { return !a.callers.empty() && !b.callers.empty() && SamePlace(a.callers[0], b.callers[0]); }
bool SameStack(const C1Asker& a, const C1Asker& b) { return a.cause == b.cause && std::ranges::equal(a.callers, b.callers, SamePlace); }

// Of one document, since its styles were last worked out.
class Changes final : public GarbageCollected<Changes> {
 public:
  void Trace(Visitor* visitor) const { visitor->Trace(marks_); }

  void Add(Node& node, uint64_t call) {
    if (lost_) return;
    if (marks_.size() >= kMostMarks) { lost_ = true; return; }
    if (call != call_) {
      call_ = call;
      who_ = Find(node);
      if (lost_) return;
    }
    if (!marks_.empty() && marks_.back().node == &node && marks_.back().who == who_) return;
    marks_.push_back(Mark(&node, who_));
  }

  // What was not worked out stays: below an element that is not shown yet, for example.
  void Clear() {
    HeapVector<Mark> left;
    for (const Mark& mark : marks_) if (IsLeft(*mark.node)) left.push_back(mark);
    if (left.empty()) { askers_.clear(); lost_ = false; }
    marks_ = std::move(left);
    call_ = 0;
  }

  C1StyleAuthor WhoStyled(const Element& element, const C1Asker* writer, bool anywhere) const {
    using Sure = C1StyleAuthor::Sure;
    Vector<const C1Asker*> found;  // One for each line, in the order in which they first changed something
    bool nobody = false;
    for (const Mark& mark : marks_) {
      if (mark.who == kNobody) {
        // Something new in the page, or below it. A neighbour of it says little: the parser adds one after the other.
        nobody |= mark.node->IsShadowIncludingInclusiveAncestorOf(element);
        continue;
      }
      if (!anywhere && !Concerns(*mark.node, element)) continue;
      const C1Asker& asker = askers_[mark.who - 1];
      if (std::ranges::none_of(found, [&](const C1Asker* other) { return SameLine(*other, asker); })) found.push_back(&asker);
    }
    // The address was written since the last update, or no script did anything but write it.
    const bool wrote = writer && (found.empty() ? !lost_ : std::ranges::any_of(found, [&](const C1Asker* other) { return SameLine(*other, *writer); }));
    if (wrote) return {Sure::kCertain, *writer, 1};
    if (found.empty()) return {lost_ ? Sure::kOneOf : Sure::kNoScript, {}, 0};
    if (found.size() == 1 && !nobody && !lost_) return {Sure::kCertain, *found[0], 1};
    return {Sure::kOneOf, *found.back(), found.size()};
  }

 private:
  static bool IsLeft(const Node& node) {
    return node.isConnected() && (node.NeedsStyleRecalc() || node.ChildNeedsStyleRecalc() || node.NeedsStyleInvalidation() || node.ChildNeedsStyleInvalidation());
  }
  // A change reaches the element itself, what is below it, and what is beside it or below that.
  static bool Concerns(const Node& changed, const Element& element) {
    if (changed.IsShadowIncludingInclusiveAncestorOf(element)) return true;
    const Node* parent = changed.ParentOrShadowHostNode();
    return parent && parent->IsShadowIncludingInclusiveAncestorOf(element);
  }
  uint32_t Find(Node& node) {
    ExecutionContext* context = node.GetExecutionContext();
    v8::Isolate* isolate = context ? context->GetIsolate() : nullptr;
    if (!isolate || !isolate->InContext()) return kNobody;
    if (askers_.size() >= kMostPlaces) { lost_ = true; return kNobody; }
    const C1Callers callers(context);
    if (callers.asker().callers.empty()) return kNobody;
    const wtf_size_t end = askers_.size();
    for (wtf_size_t n = end; n > 0 && end - n < kCompared; n--) if (SameStack(askers_[n - 1], callers.asker())) return n;
    askers_.push_back(callers.asker());
    return askers_.size();
  }

  HeapVector<Mark> marks_;
  Vector<C1Asker> askers_;
  uint64_t call_ = 0;
  uint32_t who_ = kNobody;
  bool lost_ = false;  // There were more.
};

using Book = GCedHeapHashMap<WeakMember<Document>, Member<Changes>>;
Book& TheBook() {
  DEFINE_STATIC_LOCAL(Persistent<Book>, book, (MakeGarbageCollected<Book>()));
  return *book;
}
uint64_t g_call = 1;  // Main thread only
C1StyleUpdate* g_update = nullptr;
const C1StyleAsks* g_asks = nullptr;

// Documents whose rules use :has(). There a change can reach any element.
using Reaching = GCedHeapHashSet<WeakMember<const Document>>;
Reaching& WithHas() {
  DEFINE_STATIC_LOCAL(Persistent<Reaching>, documents, (MakeGarbageCollected<Reaching>()));
  return *documents;
}
bool UsesHas(const RuleInvalidationData& rules) {
  return rules.NeedsHasInvalidationForClassChange() || rules.NeedsHasInvalidationForAttributeChange() || rules.NeedsHasInvalidationForIdChange() ||
         rules.NeedsHasInvalidationForPseudoStateChange() || rules.NeedsHasInvalidationForInsertionOrRemoval();
}

}  // namespace

void C1StyleChanged(Node& node) {
  if (!C1Recording() || !IsMainThread() || !node.InActiveDocument()) return;
  Document& document = node.GetDocument();
  if (C1StyleUpdate::Runs(document)) return;
  // `body.dataset.a = 1` calls no function, so nobody says that it is over. It is a line of its own.
  const bool by_name = v8::c1::IsAskedByName(document.GetAgent().isolate());
  if (by_name) g_call++;
  auto result = TheBook().insert(&document, nullptr);
  if (result.is_new_entry) result.stored_value->value = MakeGarbageCollected<Changes>();
  result.stored_value->value->Add(node, g_call);
  if (by_name) g_call++;
}

void C1StyleRules(const Document& document, const RuleInvalidationData& rules) {
  if (!C1Recording() || !IsMainThread()) return;
  if (UsesHas(rules)) WithHas().insert(&document);
  else WithHas().erase(&document);
}

void C1StyleCallOver() {
  if (IsMainThread()) g_call++;
}

C1StyleUpdate::C1StyleUpdate(Document& document, Extent extent) : document_(document), extent_(extent), outer_(g_update) { g_update = this; }
C1StyleUpdate::~C1StyleUpdate() {
  g_update = outer_;
  if (extent_ == kPart || !C1Recording()) return;
  if (const auto it = TheBook().find(&document_); it != TheBook().end()) it->value->Clear();
}
bool C1StyleUpdate::Runs(const Document& document) {
  for (const C1StyleUpdate* update = g_update; update; update = update->outer_) if (&update->document_ == &document) return true;
  return false;
}

C1StyleAsks::C1StyleAsks(const Element* element) : element_(element), outer_(g_asks) {
  if (IsMainThread()) g_asks = this;
}
C1StyleAsks::~C1StyleAsks() {
  if (IsMainThread()) g_asks = outer_;
}
const C1StyleAsks* C1StyleAsks::Current() { return IsMainThread() ? g_asks : nullptr; }

std::optional<C1StyleAuthor> C1WhoStyled(const C1Asker* writer) {
  using Sure = C1StyleAuthor::Sure;
  const C1StyleAsks* asks = C1StyleAsks::Current();
  if (!asks) return C1StyleAuthor{};
  const Element* element = asks->element();
  if (!element) return std::nullopt;
  Document& document = element->GetDocument();
  // Worked out for one element alone, such as a hidden one that is measured. The changes before that are done with.
  if (!C1StyleUpdate::Runs(document)) return C1StyleAuthor{Sure::kOneOf, writer ? *writer : C1Asker(), 0};
  const auto it = TheBook().find(&document);
  if (it == TheBook().end()) return C1StyleAuthor{writer ? Sure::kCertain : Sure::kNoScript, writer ? *writer : C1Asker(), writer ? 1u : 0u};
  return it->value->WhoStyled(*element, writer, WithHas().Contains(&document));
}

}  // namespace blink
