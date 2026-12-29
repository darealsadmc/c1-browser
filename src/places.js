// Lines and columns of a script, both ways. The engine counts them from 1 and from the start of the file. A script
// inside HTML begins somewhere in it: at `line` and `column`, counted from 0.
export function lineStarts(text) {
  const starts = [0];
  const end = /\r\n|[\n\r\u2028\u2029]/g;
  while (end.exec(text)) starts.push(end.lastIndex);
  return starts;
}

export class Places {
  #starts;
  #size;
  #line;
  #column;
  constructor(text, { line = 0, column = 0 } = {}) {
    this.#starts = lineStarts(text);
    this.#size = text.length;
    this.#line = line;
    this.#column = column;
  }
  // The character at a place, or undefined when the script has no such place.
  offsetOf({ line, column }) {
    const n = line - 1 - this.#line;
    const start = this.#starts[n];
    if (start === undefined) return undefined;
    const at = start + column - 1 - (n ? 0 : this.#column);
    return at >= start && at <= this.#size ? at : undefined;
  }
  placeOf(offset) {
    let [low, high] = [0, this.#starts.length - 1];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.#starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    const column = offset - this.#starts[low] + 1 + (low ? 0 : this.#column);
    return { line: low + 1 + this.#line, column };
  }
}
