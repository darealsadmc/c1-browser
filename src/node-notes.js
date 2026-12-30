// What is found out about a node of a formula, kept in the node itself. A WeakMap does the same, but it is asked
// millions of times for each trace and has to look for the node each time.
//
// A private field can be put into any object by a constructor that returns it. Nobody else sees it, a copy of the node
// does not have it, and each book has a field of its own.
class Given {
  constructor(node) {
    return node;
  }
}
/** { get(node), set(node, note) }. What was never set is undefined. */
export const noteBook = () =>
  class Note extends Given {
    #note;
    constructor(node, note) {
      super(node);
      this.#note = note;
    }
    static get(node) {
      return #note in node ? node.#note : undefined;
    }
    static set(node, note) {
      if (#note in node) node.#note = note;
      else new Note(node, note);
    }
  };
