//! The bytecodes for the reader that checks each step, see steps.rs, out of those that a walk goes through: `Program` of
//! src/step-check.js, where the reasons stand. The registers get their places in the same order as there, because what
//! comes first counts where two of them tell the same.

use super::code::{Code, Does, Function, Instruction, Name, Operand, Question, Rule, Slot, CLOSURE, CONTEXT, THIS};
use crate::fault::Fault;
use crate::steps::{self as kind, ENDS, HEAD, MOVES, SHORT, WAITS};
use crate::table::{Program, NO_REGISTER};
use crate::value::{Sign, Val, SIGNS};
use std::collections::HashMap;

const MOST_PARAMETERS: u32 = 300;

/// All functions by their number in the trace
pub fn programs(code: &Code) -> Result<HashMap<u32, Program>, Fault> {
    code.functions.iter().map(|function| Ok((function.number, program(code, function)?))).collect()
}

/// What has a place among the registers. An operand that is none has one as well.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Held {
    Register(Slot),
    Number(i64),
    Nothing,
}
struct Places<'a> {
    code: &'a Code,
    function: &'a Function,
    places: HashMap<Held, i32>,
    order: Vec<Held>,
}
impl Places<'_> {
    fn place(&mut self, held: Held) -> i32 {
        let next = self.order.len() as i32;
        let place = *self.places.entry(held).or_insert(next);
        if place == next {
            self.order.push(held);
        }
        place
    }
    fn all(&mut self, held: impl IntoIterator<Item = Held>) -> Vec<i32> {
        held.into_iter().map(|one| self.place(one)).collect()
    }
    fn name(&self, i: &Instruction) -> &'_ Name {
        &self.code.names[i.name as usize]
    }
    fn operand(&self, i: &Instruction, n: usize) -> Held {
        match self.function.operands(i).get(n) {
            Some(Operand::Register(slot)) => Held::Register(*slot),
            Some(Operand::Number(x)) => Held::Number(*x),
            None => Held::Nothing,
        }
    }
    fn number(&self, i: &Instruction, n: usize) -> i32 {
        match self.operand(i, n) {
            Held::Number(x) => x as i32,
            _ => 0,
        }
    }
    fn row(&self, i: &Instruction, first: u32, count: u32) -> Result<Vec<Held>, Fault> {
        Ok(self.function.row(i, first, count)?.map(Held::Register).collect())
    }
    fn outputs(&self, i: &Instruction) -> Result<Vec<Held>, Fault> {
        Ok(self.function.outputs(i, self.name(i))?.map(Held::Register).collect())
    }

    /// What a bytecode does, with its three numbers, and the registers that go with it
    fn doing(&mut self, i: &Instruction) -> Result<([i32; 4], Vec<i32>), Fault> {
        let first = self.operand(i, 0);
        let fixed = |n| [kind::FIXED.into(), n, 0, 0];
        let change = |n| [kind::CHANGE.into(), n, 0, 0];
        let compare = |n| [kind::COMPARE.into(), n, 0, 0];
        let with = |sign, n| [kind::WITH_NUMBER.into(), sign_at(sign), n, 0];
        let mut list = Vec::new();
        if let Some(scope) = self.name(i).scope {
            let slot = self.number(i, if scope.is_current { 0 } else { 1 });
            return Ok(([kind::CONTEXT.into(), scope.stores.into(), slot, 0], list));
        }
        let does = match i.does {
            Does::Zero => [kind::NUMBER.into(), 0, 0, 0],
            Does::Undefined => fixed(0),
            Does::Null => fixed(1),
            Does::True => fixed(2),
            Does::False => fixed(3),
            Does::Hole | Does::JumpLoop | Does::StoreGlobal => fixed(4),
            Does::Increase => with(Sign::Add, 1),
            Does::Decrease => with(Sign::Subtract, 1),
            Does::Negate => change(0),
            Does::BitNot => change(1),
            Does::ToNumber | Does::ToNumeric => change(2),
            Does::ToBoolean => change(3),
            Does::Not => change(4),
            Does::TestUndefined => compare(0),
            Does::TestNull => compare(1),
            Does::TypeOf => [kind::TYPE.into(), -1, 0, 0],
            Does::TestTypeOf => [kind::TYPE.into(), self.number(i, 0), 0, 0],
            Does::WithNumber(sign) => with(sign, self.number(i, 0)),
            Does::Two(sign) => [kind::CALCULATE.into(), sign_at(sign), self.place(first), 0],
            Does::PutShort(slot) => [kind::STORE.into(), self.place(Held::Register(slot)), 0, 0],
            Does::Store => [kind::STORE.into(), self.place(first), 0, 0],
            Does::Load => [kind::LOAD.into(), self.place(first), 0, 0],
            Does::Smi => [kind::NUMBER.into(), self.number(i, 0), 0, 0],
            Does::Constant => [kind::CONSTANT.into(), self.number(i, 0), 0, 0],
            Does::ForInStep => [kind::COUNT.into(), self.place(first), 0, 0],
            Does::CallProperty(_)
            | Does::CallPlain(_)
            | Does::CallPlainRow
            | Does::CallRow
            | Does::CallSpread
            | Does::Construct => {
                let given = match i.does {
                    Does::CallProperty(count) | Does::CallPlain(count) => {
                        let end = self.function.operands(i).len().min(2 + usize::from(count));
                        (1..end).map(|n| self.operand(i, n)).collect()
                    }
                    _ => self.row(i, 1, 2)?,
                };
                list = self.all(given);
                let has_receiver = matches!(i.does, Does::CallProperty(_) | Does::CallRow | Does::CallSpread);
                [kind::CALL.into(), self.place(first), 0, has_receiver.into()]
            }
            Does::SetNamed { .. } => [kind::PUT.into(), self.place(first), -1, self.number(i, 1)],
            Does::SetKeyed | Does::SetInLiteral => {
                let put = if i.does == Does::SetInLiteral { kind::PUT_KEPT } else { kind::PUT };
                let object = self.place(first);
                [put.into(), object, self.place(self.operand(i, 1)), self.number(i, 1)]
            }
            Does::Named => [kind::GET.into(), self.place(first), -1, self.number(i, 1)],
            Does::Keyed => [kind::GET.into(), self.place(first), -1, -1],
            Does::Move if !matches!(first, Held::Register(CLOSURE | CONTEXT)) => {
                let from = self.place(first);
                [kind::MOVE.into(), from, self.place(self.operand(i, 1)), 0]
            }
            // The scope from before goes into the register.
            Does::Move | Does::PushContext => {
                let to = self.operand(i, (i.does == Does::Move).into());
                list = self.all([to]);
                [kind::SPOIL.into(), 0, 0, 0]
            }
            _ => {
                list = self.all(self.outputs(i)?);
                let generator = match i.does {
                    Does::Suspend => 1,
                    Does::Resume => 2,
                    _ if list.is_empty() => return Ok(([kind::NOTHING.into(), 0, 0, 0], list)),
                    _ => 0,
                };
                let holder = if generator > 0 { self.place(first) } else { 0 };
                [kind::SPOIL.into(), holder, generator, (i.does == Does::ToObject).into()]
            }
        };
        Ok((does, list))
    }
    /// Gives a place to each register that a bytecode reads or writes and that has none yet.
    fn uses(&mut self, i: &Instruction) -> Result<(), Fault> {
        let is_register = |held: &Held| matches!(held, Held::Register(slot) if *slot == THIS || *slot > CLOSURE);
        let writes = match i.does {
            Does::Store | Does::PushContext => vec![self.operand(i, 0)],
            Does::Move => vec![self.operand(i, 1)],
            Does::PutShort(slot) => vec![Held::Register(slot)],
            _ => self.outputs(i)?,
        };
        let name = self.name(i).text.as_str();
        let has_row =
            ["Call", "Construct", "InvokeIntrinsic", "SuspendGenerator"].iter().any(|one| name.starts_with(one))
                && i.does != Does::ForwardAll
                && !name.ends_with(|last: char| last.is_ascii_digit());
        let mut reads = Vec::new();
        for (n, operand) in (0..).zip(self.function.operands(i)) {
            let held = self.operand(i, n as usize);
            let is_written_only = match i.does {
                Does::Store | Does::PushContext => true,
                Does::Move => n == 1,
                _ => false,
            };
            if !is_register(&held) || is_written_only {
                continue;
            }
            let Operand::Register(slot) = operand else { continue };
            if has_row && matches!(self.operand(i, n as usize + 1), Held::Number(_)) {
                reads.extend(self.row(i, n, n + 1)?);
            } else if i.does == Does::NextName && n == 2 {
                reads.extend(self.function.row_of(i, n, 2)?.map(Held::Register));
            } else if i.does == Does::Move || !writes.contains(&held) {
                reads.push(Held::Register(*slot));
            }
        }
        self.all(reads.into_iter().chain(writes).filter(is_register));
        Ok(())
    }
}
fn sign_at(sign: Sign) -> i32 {
    SIGNS.iter().position(|(_, one)| *one == sign).map_or(-1, |at| at as i32)
}
/// What a jump asks, as the reader has it: 0 for one that says nothing here
fn jump_of(i: &Instruction, name: &str) -> u8 {
    let Does::JumpIf(question) = i.does else { return 0 };
    let is_not = name.starts_with("JumpIfNot");
    match question {
        None | Some(Question::Receiver) => 0,
        Some(Question::Itself) => match name {
            "JumpIfTrue" | "JumpIfTrueConstant" => 1,
            "JumpIfFalse" | "JumpIfFalseConstant" => 2,
            _ if name.starts_with("JumpIfToBooleanTrue") => 3,
            _ => 4,
        },
        Some(Question::Null) => 5 + u8::from(is_not),
        Some(Question::Undefined) => 7 + u8::from(is_not),
        Some(Question::Nothing) => 9,
    }
}
/// Whether V8 says what comes out
fn waits(i: &Instruction, name: &Name, does: u8) -> bool {
    match does {
        kind::CONTEXT => !name.scope.is_some_and(|scope| scope.stores),
        kind::CALL | kind::GET => true,
        kind::NOTHING | kind::SPOIL => {
            let leaves = match i.does {
                Does::Move | Does::PushContext | Does::PopContext | Does::Nothing | Does::Switch | Does::JumpIf(_) => {
                    true
                }
                _ => name.text == "StaModuleVariable",
            };
            !leaves && name.rule != Rule::Nothing
        }
        _ => false,
    }
}

fn program(code: &Code, function: &Function) -> Result<Program, Fault> {
    let size = 1 + function.all.iter().map(|i| i.offset as usize).max().unwrap_or(0);
    let mut places = Places { code, function, places: HashMap::new(), order: Vec::new() };
    let (mut does, mut flags, mut jumps) = (vec![0; size], vec![0; size], vec![0; size]);
    let mut next = vec![0; size];
    let (mut x, mut y, mut z) = (vec![0; size], vec![0; size], vec![0; size]);
    let mut lists = HashMap::new();
    for i in &function.all {
        let at = i.offset as usize;
        let (doing, list) = places.doing(i)?;
        let name = places.name(i);
        does[at] = doing[0] as u8;
        [x[at], y[at], z[at]] = [doing[1], doing[2], doing[3]];
        next[at] = i.next as i32;
        jumps[at] = jump_of(i, &name.text);
        let is = |is: bool, flag: u8| if is { flag } else { 0 };
        flags[at] = is(waits(i, name, does[at]), WAITS)
            | is(i.moves, MOVES)
            | is(i.ends, ENDS)
            | is(matches!(i.does, Does::PutShort(_)), SHORT)
            | is(i.is_head, HEAD);
        if !list.is_empty() {
            lists.insert(i.offset, list);
        }
    }
    for i in &function.all {
        places.uses(i)?;
    }
    let parameter = |n: u32| Held::Register(if n > 0 { function.argument(n as usize - 1) } else { THIS });
    let parameters = (0..MOST_PARAMETERS).map(|n| places.places.get(&parameter(n)).copied().unwrap_or(-1)).collect();
    let name_of = |held: &Held| match held {
        Held::Register(slot) => match function.register_name(*slot) {
            (0, n) => n as i32,
            (1, n) => -2 - n as i32,
            (_, THIS) => -1,
            _ => NO_REGISTER,
        },
        _ => NO_REGISTER,
    };
    let program = Program {
        number: function.number,
        slots: places.order.len(),
        does,
        flags,
        jumps,
        next,
        x,
        y,
        z,
        parameters,
        names: places.order.iter().map(name_of).collect(),
        lists,
        // Whoever only checks leaves a BigInt to V8.
        constants: (function.constants.iter())
            .map(|v| if matches!(v, Val::BigInt(_)) { Val::Other } else { *v })
            .collect(),
    };
    program.check()?;
    Ok(program)
}
