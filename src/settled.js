// What an open page keeps this moment has to be known before an answer about it can be cleaned of secrets. The browser
// empties the memory of its recorder 20 times a second, so this waits for a few of those.
//
// This is a wait and not a promise. The next engine writes out everything recorded so far when it is asked to, and then
// answers; only this file has to change for that.
const WRITTEN = 300; // Milliseconds

/** Waits, and gives the words an answer needs about what may be missing, if any. */
export async function settled() {
  await new Promise((r) => setTimeout(r, WRITTEN));
  return 'A value the page stored in the last moment may not be hidden yet';
}
