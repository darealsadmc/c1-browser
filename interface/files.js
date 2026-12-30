// A recording from a file, answered the way the browser answers for the session it is writing. Several files are parts
// of one session.
const PIECE = 4 << 20;

export function fromFiles(files) {
  const parts = [...files].sort((a, b) => a.name.localeCompare(b.name));
  return async (question) => {
    const [what, number, offset] = question.split('/');
    if (what !== 'data') {
      return {
        recording: true,
        temporary: false,
        file: true,
        rules: '{}',
        parts: parts.map((f, i) => ({ number: i + 1, size: f.size })),
      };
    }
    return parts[number - 1].slice(Number(offset), Number(offset) + PIECE).arrayBuffer();
  };
}
