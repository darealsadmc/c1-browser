// What an open page keeps this moment has to be known before an answer about it can be cleaned of secrets.
//
// The browser is asked to write out every record that was begun before the question, and answers when they are in the
// file. A browser from before that order is waited for: it empties the memory of its recorder 20 times a second.
const WRITTEN = 300; // Milliseconds

const WAITED = 'A value the page stored in the last moment may not be hidden yet';

// What may be missing although the browser wrote out all it could, or nothing. `written` is explained in
// docs/RECORDING.md, "When everything is in the file".
export function missingIn({ failed, processes = [] }) {
  if (failed)
    return 'The browser can no longer write its recording, so what a page stored since then may not be hidden';
  const count = (is) => processes.filter(is).length;
  const broken = count((p) => p.state === 'stopped' || p.state === 'damaged');
  const lost = processes.reduce((sum, p) => sum + p.lost, 0);
  const parts = [
    broken && `the records of ${broken} process${broken === 1 ? '' : 'es'} cannot be read to the end`,
    lost && `${lost} record${lost === 1 ? ' was' : 's were'} lost`,
  ].filter(Boolean);
  return parts.length ? `A value the page stored may not be hidden: ${parts.join(', and ')}` : undefined;
}

/**
 * Waits until what the page stored is known, and gives the words an answer needs about what may be missing, if any.
 * `ask()` gives what the browser says to the order "written", or nothing when it does not know it.
 */
export async function settled(ask = () => undefined) {
  const written = await ask();
  if (written) return missingIn(written);
  await new Promise((r) => setTimeout(r, WRITTEN));
  return WAITED;
}
