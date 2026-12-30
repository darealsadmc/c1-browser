// Regular expressions as V8 writes them down.

// A pattern in the code has its flags as bits. One that this computer does not know is not followed.
export function patternOf(source, flags = '') {
  const letters = typeof flags === 'number' ? [...'gimyusldv'].filter((_, n) => flags & (1 << n)).join('') : flags;
  try {
    new RegExp(source, letters);
    return typeof source === 'string' ? { source, flags: letters } : undefined;
  } catch {
    return undefined;
  }
}
