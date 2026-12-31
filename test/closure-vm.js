// A VM whose handlers are closures and keep its state in variables that they share.
// r1 counts down from the input and `total` collects; `Q` is a name that says nothing.
export const source = (n) => `(function (input) {
  const program = [1, 1, 2, 1, 5, 3, 1, 4, 1, 2, 6];
  const registers = [0, input];
  let total = 0, position = 0, Q = 1;
  const handlers = {
    1() { total = total + registers[program[position++]]; },
    2() { Q = Q * 3 + registers[program[position++]]; },
    5() { registers[1] = registers[1] - 1; },
    3() { position += 1; },
    4() { const to = program[position++]; if (registers[to] > 0) position = 0; else position += 1; },
    6() { position = -1; },
  };
  while (position >= 0) handlers[program[position++]]();
  return total + ':' + Q;
})(${n})`;
// The same as a class whose handlers are arrow functions: they share `this`.
export const classSource = (n) => `(function (input) {
  class Machine {
    constructor(n) {
      Object.assign(this, { program: [1, 1, 2, 1, 5, 3, 1, 4, 1, 2, 6], registers: [0, n], total: 0, position: 0, other: 1 });
      this.handlers = {
        1: () => { this.total = this.total + this.registers[this.program[this.position++]]; },
        2: () => { this.other = this.other * 3 + this.registers[this.program[this.position++]]; },
        5: () => { this.registers[1] = this.registers[1] - 1; },
        3: () => { this.position += 1; },
        4: () => { const to = this.program[this.position++]; if (this.registers[to] > 0) this.position = 0; else this.position += 1; },
        6: () => { this.position = -1; },
      };
    }
    run() {
      while (this.position >= 0) this.handlers[this.program[this.position++]]();
      return this.total + ':' + this.other;
    }
  }
  return new Machine(input).run();
})(${n})`;
export const expected = (n) => {
  let [total, q] = [0, 1];
  for (; n > 0; n--) [total, q] = [total + n, q * 3 + n];
  return `${total}:${q}`;
};
