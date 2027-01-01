//! The bytecodes of all functions as `Shadow` of src/shadow.js goes through them: what a name does is worked out once,
//! when they are read. test/core-walk.js writes the tables.

use crate::fault::Fault;
use crate::table::Bytes;
use crate::value::{Sign, Texts, Val};
use std::collections::HashMap;

pub const MAGIC: u32 = 0x3457_3143; // "C1W4"
const MOST_REGISTERS: usize = 1 << 20;

/// A register of a function by its place in the frame: `<this>`, `<context>`, `<closure>`, then r0, r1, … and a0, a1, …
pub type Slot = u32;
pub const THIS: Slot = 0;
pub const CONTEXT: Slot = 1;
pub const CLOSURE: Slot = 2;
const NAMED: u32 = 3;

#[derive(Clone, Copy)]
pub enum Operand {
    Number(i64),
    Register(Slot),
}
/// What a jump asks about the accumulator
#[derive(Clone, Copy, PartialEq)]
pub enum Question {
    Itself,
    Null,
    Undefined,
    Nothing,
    Receiver,
}
#[derive(Clone, Copy, PartialEq)]
pub enum Literal {
    Array,
    /// One without fields
    Empty,
    Filled,
}
#[derive(Clone, Copy, PartialEq)]
pub enum Does {
    PutShort(Slot),
    Two(Sign),
    WithNumber(Sign),
    JumpIf(Option<Question>),
    Load,
    Store,
    Move,
    Zero,
    Smi,
    Undefined,
    Null,
    True,
    False,
    Hole,
    Constant,
    Increase,
    ForInStep,
    Decrease,
    Negate,
    BitNot,
    ToNumber,
    ToNumeric,
    ToBoolean,
    ToName,
    ToText,
    Not,
    TestNull,
    TestUndefined,
    TestUndetectable,
    TestTypeOf,
    TypeOf,
    PushContext,
    PopContext,
    Nothing,
    JumpLoop,
    Switch,
    Lookup {
        has_slot: bool,
    },
    StoreLookup,
    Global,
    StoreGlobal,
    /// What a module exports or imports
    Module {
        stores: bool,
    },
    Named,
    Keyed,
    SetNamed {
        is_literal: bool,
    },
    Delete,
    SetKeyed,
    SetInLiteral,
    CallProperty(u8),
    CallPlain(u8),
    CallPlainRow,
    CallRow,
    CallSpread,
    In,
    InstanceOf,
    // From here on what src/bytecodes.js says holds as well.
    Runtime,
    Construct,
    RegExp,
    Literal(Literal, bool), // Whether it has constants
    Throw,
    Catch,
    With,
    Suspend,
    Resume,
    ToObject,
    /// `for (const k in x)`
    Names,
    PrepareNames,
    NamesDone,
    NextName,
    ListOf, // [...x]
    Copy,   // { ...x }
    Iterator,
    Intrinsic,
    Reflect,
    Closure,
    Rest,
    Arguments {
        is_mapped: bool,
    },
    Template,
    Super,
    FindConstructor,
    ForwardAll,
    Else,
}
/// The rules of src/bytecodes.js
#[derive(Clone, Copy, PartialEq)]
pub enum Rule {
    Unknown,
    Made,
    Outside,
    Nothing,
}
#[derive(Clone, Copy)]
pub struct Outputs {
    at: u32,
    count: Option<u32>,
    count_at: u32,
}
#[derive(Clone)]
pub struct Name {
    pub text: String,
    pub rule: Rule,
    pub outputs: Option<Outputs>,
    pub does: Does,
    /// A context that the trace names behind it, and whether it is the current one
    pub scope: Option<Scope>,
    pub moves: bool,
    /// Whether its jump goes where the answer is no: `JumpIfFalse`, `JumpIfNotNull`
    pub is_not: bool,
    pub ends: bool,
}
#[derive(Clone, Copy)]
pub struct Scope {
    pub is_current: bool,
    pub stores: bool,
}
#[derive(Clone, Copy)]
pub struct Instruction {
    pub offset: u32,
    pub next: u32,
    pub name: u32,
    pub does: Does,
    pub is_head: bool,
    pub moves: bool,
    pub ends: bool,
    first: u32, // Of its operands
    count: u32,
}
/// What lies in a literal from the beginning
#[derive(Clone)]
pub enum Kept {
    Plain(Val),
    Inner(u32),
}
#[derive(Clone)]
pub struct Entry {
    pub key: Val,
    pub kept: Kept,
    /// The field before it that a bytecode writes
    pub after: Option<Val>,
}
#[derive(Clone)]
pub struct Inner {
    pub is_list: bool,
    pub entries: Vec<Entry>,
}
/// All that a bytecode can have made there: for each number of entries what they are, or nothing if that is not sure
pub type Sizes = Vec<(u32, Option<u32>)>;

#[derive(Clone)]
pub struct Function {
    pub number: u32,
    /// The first one that does the same, by its place in the list, if this one is a copy of it: see same_code.rs
    pub copy_of: Option<u32>,
    pub script: u32,
    pub start: u32,
    pub end: u32,
    /// With `this`
    pub parameters: u32,
    list: Vec<Option<u32>>, // By offset
    pub all: Vec<Instruction>,
    operands: Vec<Operand>,
    pub constants: Vec<Val>,
    /// Place of a constant -> where the function that it stands for begins in the script
    pub inner: HashMap<u32, u32>,
    /// The same -> the digits of a BigInt
    pub digits: HashMap<u32, Vec<u16>>,
    registers: u32, // r0 and so on
    pub literals: HashMap<u32, Sizes>,
    /// As the trace describes a function
    pub about: String,
    /// What the script calls it, where a question says that
    pub name: Vec<u16>,
}
impl Code {
    /// A place in the code, which all copies of a function share
    pub fn site(&self, function: u32, offset: u32) -> (u32, u32) {
        (self.functions[function as usize].copy_of.unwrap_or(function), offset)
    }
}
impl Function {
    pub fn at(&self, offset: i64) -> Option<Instruction> {
        let n = (*self.list.get(usize::try_from(offset).ok()?)?)?;
        Some(self.all[n as usize])
    }
    fn operand(&self, i: &Instruction, n: u32) -> Option<Operand> {
        (n < i.count).then(|| self.operands[(i.first + n) as usize])
    }
    pub fn operands(&self, i: &Instruction) -> &[Operand] {
        &self.operands[i.first as usize..(i.first + i.count) as usize]
    }
    /// Where a jump goes
    pub fn goal(&self, i: &Instruction) -> i64 {
        self.number(i, i.count.wrapping_sub(1))
    }
    pub fn number(&self, i: &Instruction, n: u32) -> i64 {
        match self.operand(i, n) {
            Some(Operand::Number(x)) => x,
            _ => -1,
        }
    }
    pub fn register(&self, i: &Instruction, n: u32) -> Result<Slot, Fault> {
        match self.operand(i, n) {
            Some(Operand::Register(slot)) => Ok(slot),
            _ => Err(WRONG),
        }
    }
    pub fn constant(&self, i: &Instruction, n: u32) -> Val {
        let at = usize::try_from(self.number(i, n)).ok();
        at.and_then(|at| self.constants.get(at).copied()).unwrap_or(Val::Undefined)
    }
    /// `row` of src/bytecodes.js for the operand with the first register and the one that says how many
    pub fn row(&self, i: &Instruction, first: u32, count: u32) -> Result<std::ops::Range<Slot>, Fault> {
        self.row_of(i, first, self.number(i, count).max(0) as u32)
    }
    pub fn row_of(&self, i: &Instruction, first: u32, count: u32) -> Result<std::ops::Range<Slot>, Fault> {
        let first = self.register(i, first)?;
        Ok(first..first + if first < NAMED { count.min(1) } else { count })
    }
    pub fn outputs(&self, i: &Instruction, name: &Name) -> Result<std::ops::Range<Slot>, Fault> {
        match name.outputs {
            None => Ok(0..0),
            Some(Outputs { at, count: Some(count), .. }) => self.row_of(i, at, count),
            Some(Outputs { at, count_at, .. }) => self.row(i, at, count_at),
        }
    }
    pub fn slots(&self) -> usize {
        (NAMED + self.registers) as usize
    }
    pub fn argument(&self, n: usize) -> Slot {
        NAMED + self.registers + n as u32
    }
    pub fn is_argument(&self, slot: Slot) -> bool {
        slot >= NAMED + self.registers
    }
    /// `r3` as (0, 3), `a3` as (1, 3), `<this>` and so on as (2, …): the same in every function
    pub fn register_name(&self, slot: Slot) -> (u32, u32) {
        if slot < NAMED {
            (2, slot)
        } else if self.is_argument(slot) {
            (1, slot - NAMED - self.registers)
        } else {
            (0, slot - NAMED)
        }
    }
    /// The register that `name_of` gives this name
    pub fn slot_of(&self, name: &str) -> Option<Slot> {
        (0..self.slots() as u32 + self.parameters).find(|slot| self.name_of(*slot) == name)
    }
    /// The same as the formulas have it
    pub fn name_of(&self, slot: Slot) -> String {
        match self.register_name(slot) {
            (0, n) => format!("r{n}"),
            (1, n) => format!("a{n}"),
            (_, THIS) => "<this>".into(),
            (_, CONTEXT) => "<context>".into(),
            _ => "<closure>".into(),
        }
    }
    /// The entries that the literal of this bytecode has from the start, if that is sure. `length`: that of a list
    pub fn literal(&self, offset: u32, length: Option<f64>) -> Option<u32> {
        let sizes = self.literals.get(&offset)?;
        let mut fitting = sizes.iter().filter(|(size, _)| length.is_none_or(|length| length == *size as f64));
        let (_, only) = fitting.next()?;
        if fitting.next().is_some() {
            None
        } else {
            *only
        }
    }
}

#[derive(Clone, Default)]
pub struct Code {
    pub names: Vec<Name>,
    pub functions: Vec<Function>,
    pub by_number: HashMap<u32, u32>,
    /// The same by the number that it has in another recording: see `number_like` of same_code.rs
    pub numbered: HashMap<u32, u32>,
    pub inners: Vec<Inner>,
    /// Whether V8 looks up any variable by its name
    pub by_name: bool,
}

const WRONG: Fault = Fault::Tables("a bytecode with operands of another kind");

fn sign_of(name: &str) -> Option<Sign> {
    Some(match name {
        "Add" | "Add_StringConstant_Internalize" => Sign::Add,
        "Sub" => Sign::Subtract,
        "Mul" => Sign::Multiply,
        "Div" => Sign::Divide,
        "Mod" => Sign::Remainder,
        "Exp" => Sign::Power,
        "BitwiseOr" => Sign::Or,
        "BitwiseXor" => Sign::Xor,
        "BitwiseAnd" => Sign::And,
        "ShiftLeft" => Sign::Left,
        "ShiftRight" => Sign::Right,
        "ShiftRightLogical" => Sign::Unsigned,
        "TestEqual" => Sign::Equal,
        "TestEqualStrict" | "TestReferenceEqual" => Sign::Same,
        "TestLessThan" => Sign::Less,
        "TestGreaterThan" => Sign::More,
        "TestLessThanOrEqual" => Sign::AtMost,
        "TestGreaterThanOrEqual" => Sign::AtLeast,
        _ => return None,
    })
}
fn question_of(name: &str) -> Option<Question> {
    Some(match name.strip_suffix("Constant").unwrap_or(name) {
        "True" | "False" | "ToBooleanTrue" | "ToBooleanFalse" => Question::Itself,
        "Null" | "NotNull" => Question::Null,
        "Undefined" | "NotUndefined" => Question::Undefined,
        "UndefinedOrNull" => Question::Nothing,
        "JSReceiver" => Question::Receiver,
        _ => return None,
    })
}
fn does(name: &str) -> Does {
    if let Some(Ok(n)) = name.strip_prefix("Star").filter(|n| !n.is_empty()).map(str::parse::<u32>) {
        return Does::PutShort(NAMED + n);
    }
    if let Some(sign) = name.strip_suffix("Smi").and_then(sign_of) {
        return Does::WithNumber(sign);
    }
    if let Some(sign) = sign_of(name) {
        return Does::Two(sign);
    }
    if let Some(question) = name.strip_prefix("JumpIf").filter(|rest| !rest.starts_with("ForInDone")) {
        return Does::JumpIf(question_of(question));
    }
    match name {
        "Ldar" => Does::Load,
        "Star" => Does::Store,
        "Mov" => Does::Move,
        "LdaZero" => Does::Zero,
        "LdaSmi" => Does::Smi,
        "LdaUndefined" => Does::Undefined,
        "LdaNull" => Does::Null,
        "LdaTrue" => Does::True,
        "LdaFalse" => Does::False,
        "LdaTheHole" | "LdaTdzHole" => Does::Hole,
        "LdaConstant" => Does::Constant,
        "Inc" => Does::Increase,
        "ForInStep" => Does::ForInStep,
        "Dec" => Does::Decrease,
        "Negate" => Does::Negate,
        "BitwiseNot" => Does::BitNot,
        "ToNumber" => Does::ToNumber,
        "ToNumeric" => Does::ToNumeric,
        "ToBoolean" => Does::ToBoolean,
        "ToName" => Does::ToName,
        "ToString" => Does::ToText,
        "ToBooleanLogicalNot" | "LogicalNot" => Does::Not,
        "TestNull" => Does::TestNull,
        "TestUndefined" => Does::TestUndefined,
        "TestUndetectable" => Does::TestUndetectable,
        "TestTypeOf" => Does::TestTypeOf,
        "TypeOf" => Does::TypeOf,
        "PushContext" => Does::PushContext,
        "PopContext" => Does::PopContext,
        "Return" | "Jump" | "JumpConstant" | "ThrowReferenceErrorIfTdzHole" => Does::Nothing,
        "JumpLoop" => Does::JumpLoop,
        "SwitchOnSmiNoFeedback" => Does::Switch,
        "LdaLookupSlot" | "LdaLookupSlotInsideTypeof" => Does::Lookup { has_slot: false },
        "LdaLookupContextSlot"
        | "LdaLookupContextSlotInsideTypeof"
        | "LdaLookupContextSlotNoCell"
        | "LdaLookupContextSlotNoCellInsideTypeof" => Does::Lookup { has_slot: true },
        "StaLookupSlot" => Does::StoreLookup,
        "LdaLookupGlobalSlot" | "LdaLookupGlobalSlotInsideTypeof" | "LdaGlobal" | "LdaGlobalInsideTypeof" => {
            Does::Global
        }
        "StaGlobal" => Does::StoreGlobal,
        "LdaModuleVariable" => Does::Module { stores: false },
        "StaModuleVariable" => Does::Module { stores: true },
        "GetNamedProperty" => Does::Named,
        "GetKeyedProperty" | "GetEnumeratedKeyedProperty" => Does::Keyed,
        "SetNamedProperty" | "DefineNamedOwnProperty" => Does::SetNamed { is_literal: false },
        "DefineNamedOwnPropertyInLiteral" => Does::SetNamed { is_literal: true },
        "DeletePropertySloppy" | "DeletePropertyStrict" => Does::Delete,
        "SetKeyedProperty" | "DefineKeyedOwnProperty" | "StaInArrayLiteral" => Does::SetKeyed,
        "DefineKeyedOwnPropertyInLiteral" => Does::SetInLiteral,
        "CallProperty0" => Does::CallProperty(0),
        "CallProperty1" => Does::CallProperty(1),
        "CallProperty2" => Does::CallProperty(2),
        "CallUndefinedReceiver0" => Does::CallPlain(0),
        "CallUndefinedReceiver1" => Does::CallPlain(1),
        "CallUndefinedReceiver2" => Does::CallPlain(2),
        "CallUndefinedReceiver" => Does::CallPlainRow,
        "CallProperty" | "CallAnyReceiver" => Does::CallRow,
        "CallWithSpread" => Does::CallSpread,
        "TestIn" => Does::In,
        "TestInstanceOf" => Does::InstanceOf,
        "CallRuntime" => Does::Runtime,
        "Construct" | "ConstructWithSpread" => Does::Construct,
        "CreateRegExpLiteral" => Does::RegExp,
        "CreateArrayLiteral" => Does::Literal(Literal::Array, true),
        "CreateEmptyArrayLiteral" => Does::Literal(Literal::Array, false),
        "CreateObjectLiteral" => Does::Literal(Literal::Filled, true),
        "CreateEmptyObjectLiteral" => Does::Literal(Literal::Empty, false),
        "Throw" | "ReThrow" => Does::Throw,
        "CreateCatchContext" => Does::Catch,
        "CreateWithContext" => Does::With,
        "SuspendGenerator" => Does::Suspend,
        "ResumeGenerator" => Does::Resume,
        "ToObject" => Does::ToObject,
        "ForInEnumerate" => Does::Names,
        "ForInPrepare" => Does::PrepareNames,
        "ForInNext" => Does::NextName,
        "JumpIfForInDone" | "JumpIfForInDoneConstant" => Does::NamesDone,
        "CreateArrayFromIterable" => Does::ListOf,
        "CloneObject" => Does::Copy,
        "GetIterator" => Does::Iterator,
        "InvokeIntrinsic" => Does::Intrinsic,
        "CallJSRuntime" => Does::Reflect,
        "CreateClosure" => Does::Closure,
        "CreateRestParameter" => Does::Rest,
        "CreateMappedArguments" => Does::Arguments { is_mapped: true },
        "CreateUnmappedArguments" => Does::Arguments { is_mapped: false },
        "GetTemplateObject" => Does::Template,
        "GetNamedPropertyFromSuper" => Does::Super,
        "FindNonDefaultConstructorOrConstruct" => Does::FindConstructor,
        "ConstructForwardAllArgs" => Does::ForwardAll,
        _ => Does::Else,
    }
}
// The same names as in ContextOf() of engine/v8/steps.cc.
fn scope_of(name: &str) -> Option<Scope> {
    let rest = name.strip_prefix("Lda").or_else(|| name.strip_prefix("Sta"))?;
    let rest = rest.strip_prefix("Immutable").unwrap_or(rest);
    let is_current = rest.starts_with("Current");
    let rest = rest.strip_prefix("Current").unwrap_or(rest);
    rest.starts_with("ContextSlot").then(|| Scope { is_current, stores: name.starts_with("Sta") })
}

struct Reader<'a, 'b> {
    bytes: &'a mut Bytes<'b>,
    texts: &'a mut Texts,
    things: u32,
    inners: Vec<Inner>,
}
const SHORT: Fault = Fault::Tables("a number that is too large");
impl Reader<'_, '_> {
    fn number(&mut self) -> Result<u32, Fault> {
        self.bytes.number()
    }
    fn names(&mut self) -> Result<Vec<Name>, Fault> {
        let mut names = Vec::new();
        for _ in 0..self.number()? {
            let text = String::from_utf16_lossy(&self.bytes.text()?);
            let rule = [Rule::Unknown, Rule::Made, Rule::Outside, Rule::Nothing];
            let rule = *rule.get(self.number()? as usize).ok_or(Fault::Tables("a rule of no known kind"))?;
            let [has, at, count, count_at] = [self.number()?, self.number()?, self.number()?, self.number()?];
            let outputs = (has > 0).then_some(Outputs { at, count: (count > 0).then_some(count), count_at });
            let ends = matches!(text.as_str(), "Return" | "SuspendGenerator" | "Throw" | "ReThrow");
            let moves = text.starts_with("Jump") || text.starts_with("Switch");
            let (does, scope) = (does(&text), scope_of(&text));
            let asked = text.strip_prefix("JumpIf").map(|rest| rest.trim_start_matches("ToBoolean"));
            let is_not = asked.is_some_and(|rest| rest.starts_with("False") || rest.starts_with("Not"));
            names.push(Name { text, rule, outputs, does, scope, moves, is_not, ends });
        }
        Ok(names)
    }
    fn operand(&mut self, registers: &mut u32) -> Result<Operand, Fault> {
        let kind = self.number()?;
        let value = self.number()?;
        if (3..=4).contains(&kind) && value as usize >= MOST_REGISTERS {
            return Err(Fault::Tables("a function with too many registers"));
        }
        Ok(match kind {
            0 => Operand::Number(value as i32 as i64),
            1 => Operand::Number(value as i64),
            2 if value < NAMED => Operand::Register(value),
            3 => {
                *registers = (*registers).max(value + 1);
                Operand::Register(NAMED + value)
            }
            // Those behind the registers, of which nobody knows yet how many there are
            4 => Operand::Register(LATER + value),
            _ => return Err(Fault::Tables("an operand of no known kind")),
        })
    }
    fn function(&mut self, names: &[Name]) -> Result<Function, Fault> {
        let [number, script, start, end] = [self.number()?, self.number()?, self.number()?, self.number()?];
        let [parameters, length] = [self.number()?, self.number()?];
        if length as usize > 1 << 26 {
            return Err(SHORT);
        }
        let mut list = vec![None; length as usize];
        let (mut all, mut operands) = (Vec::new(), Vec::new());
        let mut registers = 0;
        for n in 0..self.number()? {
            let [offset, next, name, is_head, count] =
                [self.number()?, self.number()?, self.number()?, self.number()?, self.number()?];
            let first = operands.len() as u32;
            for _ in 0..count {
                operands.push(self.operand(&mut registers)?);
            }
            // A row of registers says only its first one.
            for pair in operands[first as usize..].windows(2) {
                if let [Operand::Register(slot), Operand::Number(more)] = pair {
                    if (NAMED..LATER).contains(slot) && (0..MOST_REGISTERS as i64).contains(more) {
                        registers = registers.max(slot - NAMED + *more as u32);
                    }
                }
            }
            let about = names.get(name as usize).ok_or(Fault::Tables("a bytecode without a name"))?;
            let Name { does, moves, ends, outputs, .. } = *about;
            if let Does::PutShort(slot) = does {
                registers = registers.max(slot - NAMED + 1);
            }
            if let Some(Outputs { count: Some(count), at, .. }) = outputs {
                if let Some(Operand::Register(slot @ NAMED..LATER)) = operands.get((first + at) as usize) {
                    registers = registers.max(slot - NAMED + count);
                }
            }
            *list.get_mut(offset as usize).ok_or(Fault::Tables("a bytecode behind the end"))? = Some(n);
            let is_head = is_head > 0;
            all.push(Instruction { offset, next, name, does, is_head, moves, ends, first, count });
        }
        for operand in &mut operands {
            if let Operand::Register(slot @ LATER..) = operand {
                *slot = *slot - LATER + NAMED + registers;
            }
        }
        let mut constants = Vec::new();
        for _ in 0..self.number()? {
            constants.push(self.constant()?);
        }
        let (mut inner, mut digits) = (HashMap::new(), HashMap::new());
        for _ in 0..self.number()? {
            inner.insert(self.number()?, self.number()?);
        }
        for _ in 0..self.number()? {
            digits.insert(self.number()?, self.bytes.text()?);
        }
        let mut literals = HashMap::new();
        for _ in 0..self.number()? {
            let offset = self.number()?;
            let mut sizes = Vec::new();
            for _ in 0..self.number()? {
                let size = self.number()?;
                sizes.push((size, if self.number()? > 0 { Some(self.inner(0)?) } else { None }));
            }
            literals.insert(offset, sizes);
        }
        let about = format!("{script}:{start}");
        Ok(Function {
            copy_of: None,
            number,
            script,
            start,
            end,
            parameters,
            list,
            all,
            operands,
            constants,
            inner,
            digits,
            registers,
            literals,
            about,
            name: Vec::new(),
        })
    }
    fn constant(&mut self) -> Result<Val, Fault> {
        self.bytes.constant(self.texts, &mut self.things)
    }
    fn inner(&mut self, depth: u32) -> Result<u32, Fault> {
        if depth > 1000 {
            return Err(Fault::Tables("a literal that is too deep"));
        }
        let is_list = self.number()? > 0;
        let mut entries = Vec::new();
        for _ in 0..self.number()? {
            let key = self.constant()?;
            let is_inner = self.number()? > 0;
            let kept = if is_inner { Kept::Inner(self.inner(depth + 1)?) } else { Kept::Plain(self.constant()?) };
            let after = if self.number()? > 0 { Some(self.constant()?) } else { None };
            entries.push(Entry { key, kept, after });
        }
        self.inners.push(Inner { is_list, entries });
        Ok(self.inners.len() as u32 - 1)
    }
}
const LATER: u32 = 1 << 24;

pub fn read(bytes: &mut Bytes, texts: &mut Texts) -> Result<Code, Fault> {
    if bytes.number()? != MAGIC {
        return Err(Fault::Tables("these are no tables of C1 for a walk"));
    }
    let mut reader = Reader { bytes, texts, things: 0, inners: Vec::new() };
    let names = reader.names()?;
    let mut functions = Vec::new();
    let mut by_number = HashMap::new();
    for n in 0..reader.number()? {
        let function = reader.function(&names)?;
        by_number.insert(function.number, n);
        functions.push(function);
    }
    let is_by_name = |i: &Instruction| {
        let text = names[i.name as usize].text.as_str();
        ["StaLookupSlot", "LdaLookupContextSlot", "LdaLookupSlot"].iter().any(|name| text.starts_with(name))
    };
    let by_name = functions.iter().any(|f| f.all.iter().any(is_by_name));
    Ok(Code { names, functions, numbered: by_number.clone(), by_number, inners: reader.inners, by_name })
}
