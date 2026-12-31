// The browser keeps this page open out of sight while there are rules to watch. The work is in a worker, because hidden
// pages are slowed.
const policy = window.trustedTypes?.createPolicy('c1-worker', { createScriptURL: () => 'watch-worker.js' });
const worker = new Worker(policy ? policy.createScriptURL('') : 'watch-worker.js', { type: 'module' });
worker.onmessage = ({ data }) => {
  window.c1 = data;
}; // For tests
