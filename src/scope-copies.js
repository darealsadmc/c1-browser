// Scopes that one function of the script made more than once, such as those of registers that are closures:
// `function reg(v) { return { get: () => v, set: (w) => (v = w) }; }`. Which of them a call uses is decided by the
// function that is called, and that one the program picks: `R[C[p]].get()`. So such a scope is an object in memory like
// any other. It lies in the function, `R[C[p]].get.<scope 0>`, and its variables are its fields.
//
// A scope that a function finds without a choice keeps its name, and so do those of the handlers: which handler runs is
// what the instruction is. The same holds for the scope of the function with the loop of the interpreter: that one was
// called long before the instruction, so nothing of what it does says which copy is meant, and it is always the same.
import { Ref } from './shadow.js';

export const COPY = 'copied scope';
const SCOPES = 2e9; // Numbers of such scopes, behind those of all objects and of the programs in pieces
/** The object for the scope that V8 gave a number. */
export const copyOf = (id) => new Ref(SCOPES + id, COPY, `c${id}`);

/** The name under which a function holds the scope it was made in, or with `level` 1 the one around that. */
export const scopeKey = (level) => `<scope ${level}>`;
