// Takes parts of the lift out of the JavaScript, for comparing it with a core that does not have them yet. To load with
// --import, since it has to be there before src/lift.js. A part that the core has goes out of the list.
import { registerHooks } from 'node:module';

const WITHOUT = {
  'one-name.js': 'export const giveOneName = () => {}; export const nameOutputs = () => {};',
  'made-functions.js': `export class MadeFunctions {
    asked = new Set();
    watch() {} makes() {} enter() {} marks() {} found() {} reads() {} wrote() {} refuse() {} settle() {}
    staysWhole() { return false; } callsStay() { return false; } isWritten() { return false; }
    codeOf() { return null; } of() { return null; } takesOf() { return null; } texts() { return new Map(); }
  }`,
  'scope-copies.js': (source) => `${source}
    ScopeCopies.prototype.settle = () => {};
    ScopeCopies.prototype.isOneOfMany = ScopeCopies.prototype.isCopied = () => false;`,
};
registerHooks({
  load(url, context, next) {
    const name = Object.keys(WITHOUT).find((one) => url.endsWith(`/src/${one}`));
    if (!name) return next(url, context);
    const to = WITHOUT[name];
    if (typeof to === 'string') return { format: 'module', source: to, shortCircuit: true };
    const loaded = next(url, context);
    return { ...loaded, source: to(String(loaded.source)) };
  },
});
