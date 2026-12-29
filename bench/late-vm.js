// A VM that makes its handlers with new Function when they are needed first, and lets its program replace one: opcode 9
// is an addition until the program changes it into a multiplication.
const OPS = { NUM: 3, ADD: 9, LESS: 4, IF: 5, REDO: 6, END: 7, INC: 8 };
// a = 1; for (i = 0; i < n; i++) a = a + i;  then opcode 9 changes;  for (i = 1; i < 4; i++) a = a * i;
const program = (n) => [
  OPS.NUM, 0, 1, OPS.NUM, 1, 0, OPS.NUM, 2, n, /* 9 */ OPS.LESS, 3, 1, 2, OPS.IF, 3, 23,
  OPS.ADD, 0, 1, OPS.INC, 1, OPS.IF - 5 + 2, 9,
  /* 23 */ OPS.REDO, OPS.NUM, 1, 1, OPS.NUM, 2, 4, /* 30 */ OPS.LESS, 3, 1, 2, OPS.IF, 3, 44,
  OPS.ADD, 0, 1, OPS.INC, 1, OPS.IF - 5 + 2, 30, /* 44 */ OPS.END, 0,
]; // prettier-ignore
const source = ([n]) => `
var C=[${program(n)}],r=[],p=0,on=1,out;
var S={2:'p=C[p]',3:'r[C[p]]=C[p+1];p+=2',9:'r[C[p]]=r[C[p]]+r[C[p+1]];p+=2',4:'r[C[p]]=r[C[p+1]]<r[C[p+2]];p+=3',
5:'if(r[C[p]])p+=2;else p=C[p+1]',6:'H[9]=new Function("r[C[p]]=r[C[p]]*r[C[p+1]];p+=2")',7:'out=r[C[p]];on=0',8:'r[C[p++]]++'};
var H=[];
function handler(o){return H[o]||(H[o]=new Function(S[o]))}
function vm(){while(on){var o=C[p++];if(!H[o])handler(o);H[o]()}return out}
vm()`;
const expected = ([n]) => {
  let a = 1;
  for (let i = 0; i < n; i++) a += i;
  return a * 6;
};
export const late = { source, expected, OPS };
