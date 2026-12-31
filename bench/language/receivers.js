// Whether an example would notice that its function is called on the wrong thing. The function is replaced by one that
// calls it on something else while the example runs, and then the answers have to be others.
import { isDeepStrictEqual, types } from 'node:util';
import vm from 'node:vm';
import { HIDDEN } from './build.js';
import { answerOf } from './host.js';

const NAME = /^(?:([gs]et) )?(.+?)(?:\.([^.[\]]+)|\[Symbol\.(\w+)\])$/;
// Functions of a constructor that look at what they are called on. All others there do not, like Math.max().
const USES_IT = /\.prototype[.[]|^Promise\.|^TypedArray\.|^Array\.(from|fromAsync|of)$|\[Symbol\.species\]$/;
// These do the same for everything, and the last one cannot be replaced.
const NEVER =
  /^Temporal\.\w+\.prototype\.valueOf$|^get Iterator\.prototype\[Symbol\.toStringTag\]$|^Function\.prototype\[Symbol\.hasInstance\]$/;

export const hasReceiver = ({ of }) => USES_IT.test(of) && !NEVER.test(of);

/** Gives a function that says whether another receiver changes any answer of an example. */
export function receivers() {
  const realm = vm.createContext(); // Node needs its own functions
  const run = (code) => vm.runInContext(code, realm);
  const hidden = run(HIDDEN);
  const answersOf = async (operation) => {
    const all = [];
    for (const input of operation.inputs)
      all.push(await answerOf(operation, input, run).catch((error) => ({ error: String(error) })));
    return all;
  };
  return async (operation) => {
    const [, accessor = 'value', path, name, symbol] = NAME.exec(operation.of);
    const [first, ...names] = path.split('.');
    const holder = names.reduce((o, one) => o[one], hidden[first] ?? run(first));
    const key = symbol ? Symbol[symbol] : name;
    const own = Object.getOwnPropertyDescriptor(holder, key);
    if (!own) return false; // This Node does not have it
    const right = await answersOf(operation);
    for (const other of [{}, run('Object')]) {
      const instead = function (...args) {
        // Nobody else takes the errors of these promises now.
        for (const one of [this, ...args].flat())
          if (types.isPromise(one)) Promise.prototype.then.call(one, null, () => {});
        return Reflect.apply(own[accessor], other, args);
      };
      Object.defineProperty(holder, key, { ...own, [accessor]: instead });
      const wrong = await answersOf(operation);
      Object.defineProperty(holder, key, own);
      if (!isDeepStrictEqual(wrong, right)) return true;
    }
    return false;
  };
}
