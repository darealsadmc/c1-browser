//! The names of formulas, as numbers. They are the first texts of `Formulas`, behind the types of `Texts`, so the
//! number of a kind is the number of its name.

use crate::value::TYPES;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Kind(pub u32);

const FIRST: u32 = TYPES.len() as u32;

macro_rules! kinds {
    ($($name:ident $text:literal)*) => {
        #[allow(non_camel_case_types, clippy::upper_case_acronyms)]
        enum Order { $($name),* }
        impl Kind {
            $(pub const $name: Kind = Kind(FIRST + Order::$name as u32);)*
        }
        pub const NAMES: &[&str] = &[$($text),*];
    };
}
kinds! {
    NUM "num" VAR "var" CELL "cell" CHAR "char" CALL "call" INVOKE "invoke" NEW "new" FRESH "fresh"
    CLOSURE "closure" LIST "list" COPY "copy" REST "rest" REGEXP "regexp" ITERATOR "iterator" NAMES_OF "names"
    SPREAD "spread" GLOBAL "global" GUEST "guest" GIVEN "given" OPERAND "operand" OP "op" NEXT "next" PC "pc"
    HERE "here" AT "at" TO "to" OPCODE "opcode" RESULT "result" THREW "threw" UNUSED "unused" TYPEOF "typeof"
    IS_OBJECT "isObject" PICK "pick" IN "in" INSTANCEOF "instanceof" NEG "neg" BIT_NOT "not" NOT "!" BOOL "bool"
    TEXT "text" I8 "i8" U8 "u8" I16 "i16" U16 "u16" I32 "i32" U32 "u32" F64 "f64" CLAMPED "clamped" F32 "f32"
    IMUL "imul" ADD "+" SUBTRACT "-" MULTIPLY "*" DIVIDE "/" REMAINDER "%" POWER "**" OR "|" XOR "^" AND "&"
    LEFT "<<" RIGHT ">>" UNSIGNED ">>>" EQUAL "==" SAME "===" NOT_EQUAL "!=" NOT_SAME "!==" LESS "<" MORE ">"
    AT_MOST "<=" AT_LEAST ">=" BOTH "&&" EITHER "||" CHOICE "?"
}
impl Kind {
    pub const NUMBER: Kind = Kind(0);
    pub const OBJECT: Kind = Kind(7);
    pub fn named(name: &str) -> Option<Kind> {
        let types = TYPES.iter().position(|other| *other == name);
        let n = types.or_else(|| Some(TYPES.len() + NAMES.iter().position(|other| *other == name)?));
        n.map(|n| Kind(n as u32))
    }
    /// Nothing for a kind that is not known here
    pub fn name(self) -> &'static str {
        let Some(n) = self.0.checked_sub(FIRST) else { return TYPES[self.0 as usize] };
        NAMES.get(n as usize).copied().unwrap_or("")
    }
    /// Whether it is a calculation that `Formulas::evaluate` knows
    pub fn is_calculation(self) -> bool {
        self == Kind::NUMBER || (Kind::NEG.0..=Kind::AT_LEAST.0).contains(&self.0)
    }
}
