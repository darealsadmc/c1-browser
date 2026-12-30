// V8's bytecodes for which src/shadow.js has no formula, and what is known of them all the same. Every bytecode of V8
// has to be known in one of the two files: test/bytecodes.test.js compares them with V8's own list, and one that is
// missing is counted while a recording is read (Shadow.unhandled).
//   made      what comes out is made of the operands and the accumulator, or it is no value that is used. Where
//             formulas become code, src/shadow.js has one for some of these, see #spreads there
//   outside   it comes from a place that is not followed, or from another function
//   nothing   the accumulator stays as it was
const RULES = {
  made: `ArrayDestructure CallJSRuntime CallRuntime CallRuntimeForPair CloneObject ConstructForwardAllArgs
    CreateArrayFromIterable CreateBlockContext CreateCatchContext CreateClosure CreateEvalContext
    CreateFunctionContext CreateFunctionContextWithCells CreateMappedArguments CreateRegExpLiteral CreateRestParameter
    CreateUnmappedArguments CreateWithContext Debugger ForInEnumerate ForInNext ForInPrepare ForOfNext GetIterator
    GetTemplateObject InvokeIntrinsic SetPendingMessage SetPrivateField SetPrototypeProperties ToName ToString`,
  outside: `GetNamedPropertyFromSuper GetPrivateField LdaModuleVariable ResumeGenerator`,
  nothing: `Abort FindNonDefaultConstructorOrConstruct GetSuperConstructor Illegal IncBlockCounter JumpIfForInDone
    JumpIfForInDoneConstant ReThrow StaModuleVariable SuspendGenerator SwitchOnGeneratorState Throw
    ThrowIfNotSuperConstructor ThrowSuperAlreadyCalledIfNotTdzHole ThrowSuperNotCalledIfTdzHole ToObject`,
};
const OF = new Map(Object.entries(RULES).flatMap(([rule, names]) => names.split(/\s+/).map((name) => [name, rule])));
export const ruleOf = (name) => OF.get(name);
export const ruled = () => [...OF.keys()];

/** The functions of V8 behind InvokeIntrinsic, by the number that is its first operand. */
export const INTRINSICS = `AsyncFunctionAwait AsyncFunctionEnter AsyncFunctionReject AsyncFunctionResolve
  AsyncGeneratorAwait AsyncGeneratorReject AsyncGeneratorResolve AsyncGeneratorYieldWithAwait CreateJSGeneratorObject
  GeneratorGetResumeMode GeneratorClose GetImportMetaObject CopyDataProperties
  CopyDataPropertiesWithExcludedPropertiesOnStack CreateIterResultObject GeneratorYieldResult
  CreateAsyncFromSyncIterator`.split(/\s+/);

// Those that write their result into registers: the operand with the first one, and how many there are, or which
// operand says so.
export const OUTPUTS = {
  ArrayDestructure: { at: 0, countAt: 1 },
  CallRuntimeForPair: { at: 3, count: 2 },
  FindNonDefaultConstructorOrConstruct: { at: 2, count: 2 },
  ForInPrepare: { at: 0, count: 3 },
  GetSuperConstructor: { at: 0, count: 1 },
  ResumeGenerator: { at: 1, countAt: 2 },
  ToObject: { at: 0, count: 1 },
};
// The names of `count` registers from `first` on, such as r3, r4, r5.
export function row(first, count) {
  const [, kind, n] = /^(\D+)(\d+)$/.exec(first) ?? [];
  return kind ? Array.from({ length: count }, (_, k) => `${kind}${Number(n) + k}`) : count ? [first] : [];
}
export function outputsOf({ name, operands }) {
  const out = OUTPUTS[name];
  return out ? row(operands[out.at], out.count ?? operands[out.countAt]) : [];
}
