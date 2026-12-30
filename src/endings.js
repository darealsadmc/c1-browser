// How a page process can end without having been asked to, in words. The numbers are Chromium's, from
// base/process/kill.h.
const HOW = {
  1: 'ended unexpectedly',
  2: 'was ended from outside: by the browser, Windows or another program',
  3: 'crashed',
  5: 'was ended because memory ran out',
  7: 'could not be started',
  8: 'ran out of memory',
  9: 'was stopped by Windows, because a program file is not trusted',
  10: 'was ended to free memory',
};
// Only what is certain. Most codes are the program's own.
const CODES = {
  0x80000003: "one of the browser's own checks failed",
  0xc0000005: 'it used memory that is not its own',
  0xc00000fd: 'its stack was full',
  0xc0000409: 'a safety check of the program failed',
  0xe0000008: 'out of memory',
};

export const howItEnded = (status, code) => ({
  name: HOW[status] ?? 'ended',
  code: `0x${code.toString(16).toUpperCase().padStart(8, '0')}`,
  because: CODES[code],
});
