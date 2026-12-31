//! Writes a program as JavaScript that does the same. This gives every operation its meaning, so it is made to be right
//! and not to be read: each function is a loop over the numbers of its blocks. What it cannot write yet it refuses.

use super::json::{Json, Text};
use super::program::{Argument, Block, Edge, Function, Program, Step, Value};
use std::collections::HashSet;
use std::fmt::Write;

const RUN: &str = include_str!("run.js");
type Print<T> = Result<T, String>;

/// An expression that gives the function the program begins with. The program has to keep the rules of `check`.
pub fn print(program: &Program) -> Print<String> {
    let begins = program.functions.get(&program.begins).ok_or("it begins nowhere")?;
    if !begins.captures.is_empty() {
        return Err("the function it begins with captures something".into());
    }
    let printer = Printer { end: free_end(program) };
    let mut functions: Vec<_> = program.functions.iter().collect();
    functions.sort_by_key(|(id, _)| **id);
    let mut out = format!("(() => {{\n{RUN}");
    for (id, function) in functions {
        printer.function(&mut out, *id, function).map_err(|why| format!("f{id}: {why}"))?;
    }
    let _ = write!(out, "return f{}{}([]);\n}})()", program.begins, printer.end);
    Ok(out)
}
/// Every name that is made here ends like this, and no name of the page does.
fn free_end(program: &Program) -> String {
    let blocks = program.functions.values().flat_map(|function| &function.blocks);
    let steps = blocks.flat_map(|block| &block.does);
    let names: HashSet<&str> = steps.filter_map(|step| step.mark("name").and_then(Json::text)).collect();
    let mut end = String::from("$");
    while names.iter().any(|name| name.ends_with(&end)) {
        end.push('_');
    }
    end
}
/// A name that can stand in code as it is, and nothing else
fn is_name(text: &str) -> bool {
    const TAKEN: &str = " await break case catch class const continue debugger default delete do else enum export \
        extends false finally for function if implements import in instanceof interface let new null package private \
        protected public return static super switch this throw true try typeof var void while with yield ";
    let mut letters = text.chars();
    let is_first = |c: char| c.is_alphabetic() || c == '$' || c == '_';
    letters.next().is_some_and(is_first)
        && letters.all(|c| is_first(c) || c.is_ascii_digit())
        && !TAKEN.contains(&format!(" {text} "))
}

struct Printer {
    end: String,
}
impl Printer {
    fn value(&self, value: Value) -> String {
        format!("v{value}{}", self.end)
    }
    fn argument(&self, one: &Argument) -> Print<String> {
        Ok(match one {
            Argument::Value(value) | Argument::Spread(value) => self.value(*value),
            Argument::Number(n) if n.is_nan() => "NaN".into(),
            Argument::Number(n) if n.is_infinite() => (if *n > 0.0 { "Infinity" } else { "(-Infinity)" }).into(),
            // The shortest text that gives this number again, as in JavaScript. {:?} keeps the sign of -0.
            Argument::Number(n) if n.is_sign_negative() => format!("({n:?})"),
            Argument::Number(n) => format!("{n:?}"),
            Argument::Text(text) => text.quoted(),
            Argument::BigInt(digits) => format!("({digits}n)"),
            Argument::Boolean(is) => is.to_string(),
            Argument::Null => "null".into(),
            Argument::Undefined => "undefined".into(),
            Argument::Symbol(name) => format!("Symbol.{name}"),
            Argument::Global(path, _) if path.split('.').all(is_name) => path.clone(),
            Argument::Global(path, _) => return Err(format!("{path:?} is no path to a global")),
            Argument::Hole => String::new(),
        })
    }
    fn arguments(&self, all: &[Argument]) -> Print<Vec<String>> {
        all.iter().map(|one| self.argument(one)).collect()
    }
    /// A list for a call, which can end in a list that is spread
    fn list(&self, all: &[Argument]) -> Print<String> {
        Ok(match all.split_last() {
            Some((Argument::Spread(last), before)) => {
                format!("more([{}], {})", self.arguments(before)?.join(", "), self.value(*last))
            }
            _ => format!("[{}]", self.arguments(all)?.join(", ")),
        })
    }

    fn function(&self, out: &mut String, id: u32, function: &Function) -> Print<()> {
        let end = &self.end;
        let captures: Vec<String> = function.captures.iter().map(|value| self.value(*value)).collect();
        let _ = writeln!(out, "const f{id}{end} = (() => {{");
        if function.is_strict {
            out.push_str("'use strict';\n");
        }
        let _ = writeln!(out, "return ([{}]) => {{", captures.join(", "));
        // With `...` nothing of the parameters is tied to `arguments`, and `length` is written by itself
        let (before, behind) = match function.kind.as_str() {
            "plain" | "class" => (format!("function (...p{end}) {{"), "}"),
            "arrow" => (format!("(...p{end}) => {{"), "}"),
            "method" => (format!("{{ m(...p{end}) {{"), "} }.m"),
            "generator" => (format!("function* (...p{end}) {{"), "}"),
            "async" => (format!("async function (...p{end}) {{"), "}"),
            "async generator" => (format!("async function* (...p{end}) {{"), "}"),
            kind => return Err(format!("a {kind} cannot be written yet")),
        };
        let _ = writeln!(out, "const it{end} = {before}");
        if function.kind == "class" {
            let why = "Class constructor cannot be invoked without 'new'";
            let _ = writeln!(out, "if (!new.target) throw new TypeError({why:?});");
        }
        for (n, value) in function.receives.iter().enumerate() {
            let _ = writeln!(out, "const {} = p{end}[{n}];", self.value(*value));
        }
        let itself = format!("it{end}");
        let given = [(function.this, "this"), (function.itself, &itself), (function.new_target, "new.target")];
        for (value, what) in given {
            if let Some(value) = value {
                let _ = writeln!(out, "const {} = {what};", self.value(value));
            }
        }
        let made = function.blocks.iter().flat_map(|block| {
            block.takes.iter().chain(block.does.iter().flat_map(|step| &step.out))
        });
        let made: Vec<String> = made.map(|value| self.value(*value)).collect();
        if !made.is_empty() {
            let _ = writeln!(out, "let {};", made.join(", "));
        }
        self.blocks(out, function)?;
        let (name, length, is_class) = (function.name.quoted(), function.length, function.kind == "class");
        let _ = writeln!(out, "{behind};\nreturn dressed(it{end}, {name}, {length}, {is_class});\n}};\n}})();");
        Ok(())
    }
    fn blocks(&self, out: &mut String, function: &Function) -> Print<()> {
        let end = &self.end;
        let _ = writeln!(out, "let b{end} = {};\nfor (;;) {{", function.blocks[0].id);
        let catches: Vec<(&Block, &Edge)> =
            function.blocks.iter().filter_map(|block| Some((block, block.caught.as_ref()?))).collect();
        if !catches.is_empty() {
            out.push_str("try {\n");
        }
        let _ = writeln!(out, "switch (b{end}) {{");
        for block in &function.blocks {
            let _ = writeln!(out, "case {}: {{", block.id);
            for step in &block.does {
                let code = self.step(function, step).map_err(|why| format!("b{}, {}: {why}", block.id, step.name))?;
                let _ = match step.out.as_slice() {
                    [] => writeln!(out, "{code};"),
                    [one] => writeln!(out, "{} = {code};", self.value(*one)),
                    all => {
                        let names: Vec<String> = all.iter().map(|value| self.value(*value)).collect();
                        writeln!(out, "[{}] = {code};", names.join(", "))
                    }
                };
            }
            self.end(out, function, block).map_err(|why| format!("b{}, end: {why}", block.id))?;
            out.push_str("}\n");
        }
        out.push_str("}\n");
        if !catches.is_empty() {
            let _ = writeln!(out, "}} catch (e{end}) {{\nif (e{end} instanceof Stop) throw e{end};");
            let _ = writeln!(out, "switch (b{end}) {{");
            for (block, edge) in catches {
                let _ = writeln!(out, "case {}: {}", block.id, self.goes(function, edge, Some(&format!("e{end}")))?);
            }
            let _ = writeln!(out, "default: throw e{end};\n}}\n}}");
        }
        out.push_str("}\n");
        Ok(())
    }
    /// Goes to another block. All that it takes is read before any of it is written.
    fn goes(&self, function: &Function, edge: &Edge, first: Option<&str>) -> Print<String> {
        let to = function.blocks.iter().find(|block| block.id == edge.to).ok_or("a block is not there")?;
        let takes: Vec<String> = to.takes.iter().map(|value| self.value(*value)).collect();
        let gives: Vec<String> = first.map(str::to_owned).into_iter().chain(self.arguments(&edge.gives)?).collect();
        let moves = match takes.as_slice() {
            [] => String::new(),
            [one] => format!("{one} = {}; ", gives.join("")),
            _ => format!("[{}] = [{}]; ", takes.join(", "), gives.join(", ")),
        };
        Ok(format!("{{ {moves}b{} = {}; continue; }}", self.end, edge.to))
    }
    fn end(&self, out: &mut String, function: &Function, block: &Block) -> Print<()> {
        let args = self.arguments(&block.end.args)?;
        let to = |name: &str| {
            let edge = block.ways.iter().find(|way| way.name == name).ok_or("a way is missing")?;
            self.goes(function, edge, None)
        };
        let _ = match block.end.name.as_str() {
            "jump" => writeln!(out, "{}", to("to")?),
            "branch" => writeln!(out, "if ({}) {}\n{}", args[0], to("yes")?, to("no")?),
            "switch" => {
                for way in block.ways.iter().filter(|way| way.name != "other") {
                    let is = match &way.is {
                        Some(Json::Text(text)) => text.quoted(),
                        Some(Json::Number(n)) => format!("({n:?})"),
                        _ => return Err("a case is no number and no text".into()),
                    };
                    let _ = writeln!(out, "if ({} === {is}) {}", args[0], to(&way.name)?);
                }
                writeln!(out, "{}", to("other")?)
            }
            "return" => writeln!(out, "return {};", args[0]),
            "throw" => writeln!(out, "throw {};", args[0]),
            "stop" => writeln!(out, "stop({});", quoted(block.end.mark("why"))?),
            "suspend" => {
                if block.ways.iter().any(|way| way.name == "return") {
                    return Err("a yield that does something when it is told to end cannot be written yet".into());
                }
                let next = block.ways.iter().find(|way| way.name == "next").ok_or("a way is missing")?;
                let back = format!("r{}", self.end);
                let kind = block.end.mark("kind").and_then(Json::text).unwrap_or("");
                let _ = writeln!(out, "const {back} = {kind} {};", args[0]);
                writeln!(out, "{}", self.goes(function, next, Some(&back))?)
            }
            name => return Err(format!("{name} cannot be written")),
        };
        Ok(())
    }

    fn step(&self, function: &Function, step: &Step) -> Print<String> {
        let args = self.arguments(&step.args)?;
        let arg = |n: usize| args.get(n).map_or("undefined", String::as_str);
        let is = |mark: &str| step.mark(mark) == Some(&Json::Bool(true));
        let all = args.join(", ");
        let name = || step.mark("name").map_or(Ok("''".into()), |name| quoted(Some(name)));
        // A name of the page has to be one, since it goes into the code as it is
        let global = || match step.mark("name").and_then(Json::text) {
            Some(name) if is_name(name) => Ok(name.to_owned()),
            _ => Err("this is no name of a global".to_owned()),
        };
        if let Some(sign) = sign_between(&step.name) {
            return Ok(format!("{} {sign} {}", arg(0), arg(1)));
        }
        Ok(match step.name.as_str() {
            "not" => format!("!{}", arg(0)),
            "typeof" => format!("typeof {}", arg(0)),
            "to_boolean" => format!("!!{}", arg(0)),
            "negate" => format!("-{}", arg(0)),
            "bit_not" => format!("~{}", arg(0)),
            "increment" => format!("((x) => ++x)({all})"),
            "decrement" => format!("((x) => --x)({all})"),
            "to_number" => format!("+{}", arg(0)),
            "to_numeric" => format!("((x) => x++)({all})"),
            "to_string" => format!("`${{{}}}`", arg(0)),
            "to_key" => format!("toKey({all})"),
            "to_object" => format!("toObject({all})"),
            "get" if args.len() == 3 => format!("Reflect.get({all})"),
            "get" => format!("{}[{}]", arg(0), arg(1)),
            "set" if args.len() == 4 => format!("setFor({all}, {})", is("strict")),
            "set" => format!("{}.set({all})", if is("strict") { "strictly" } else { "loosely" }),
            "delete" => format!("{}.delete({all})", if is("strict") { "strictly" } else { "loosely" }),
            "define" => format!("own({all}, {}, {}, {})", is("enumerable"), is("writable"), is("configurable")),
            "define_accessor" => format!(
                "accessor({}, {}, {}, {}, {}, {})",
                arg(0),
                arg(1),
                is("enumerable"),
                is("configurable"),
                arg(2),
                arg(3)
            ),
            "set_prototype" => format!("if (isObject({0}) || {0} === null) setPrototypeOf({all})", arg(1)),
            "private_name" => format!("{{ name: {}, of: new WeakMap() }}", name()?),
            "private_get" => format!("privateGet({all})"),
            "private_set" => format!("privateSet({all})"),
            "private_has" => format!("privateHas({all})"),
            "private_define" => {
                let kind = quoted(step.mark("kind"))?;
                format!("privateDefine({}, {}, {kind}, {}, {}, {})", arg(0), arg(1), arg(2), arg(3), arg(4))
            }
            "object" => "({})".into(),
            // Every item with a comma behind it, so that a hole at the end counts
            "array" => format!("[{}]", args.iter().map(|one| format!("{one},")).collect::<String>()),
            "array_append" => format!("append({all})"),
            "copy_fields" => format!("copy({all})"),
            "regexp" => format!("new RegExp({}, {})", quoted(step.mark("source"))?, quoted(step.mark("flags"))?),
            "template" => {
                let list = |mark| {
                    let all = step.mark(mark).and_then(Json::list).ok_or("the texts of a template are a list")?;
                    // A text that is written wrongly has no meaning, but is there as it was written
                    let one = |text: &Json| match text {
                        Json::Null => Ok("undefined".into()),
                        text => quoted(Some(text)),
                    };
                    Ok::<_, String>(all.iter().map(one).collect::<Print<Vec<_>>>()?.join(", "))
                };
                let site = step.mark("site").and_then(Json::count).ok_or("`site` is a number")?;
                format!("template({site}, [{}], [{}])", list("strings")?, list("raw")?)
            }
            "closure" => {
                let function = step.mark("function").and_then(Json::text).ok_or("`function` is a name")?;
                format!("{function}{}([{all}])", self.end)
            }
            "arguments" if args.is_empty() && function.kind != "arrow" => "arguments".into(),
            "arguments" => return Err("`arguments` that is tied to the parameters cannot be written yet".into()),
            "rest_arguments" => {
                let from = step.mark("from").and_then(Json::count).ok_or("`from` is a number")?;
                format!("p{}.slice({from})", self.end)
            }
            "slot" => format!("{{ v: {} }}", if args.is_empty() { "NOT_YET" } else { arg(0) }),
            "slot_get" => format!("slotGet({all}, 'a variable')"),
            "slot_set" => format!("slotSet({all}, {}, 'a variable')", is("first")),
            "global_get" if is("quiet") => format!("typeof {0} === 'undefined' ? undefined : {0}", global()?),
            "global_get" => global()?,
            "global_set" => format!("{} = {}", global()?, arg(0)),
            "import" => format!("import({all})"),
            "call" => format!("apply({}, {}, {})", arg(0), arg(1), self.list(&step.args[2..])?),
            "construct" => format!("construct({}, {}, {})", arg(0), self.list(&step.args[2..])?, arg(1)),
            "super_constructor" => format!("getPrototypeOf({all})"),
            "iterator_open" => format!("open({all}, {})", step.mark("kind").and_then(Json::text) == Some("async")),
            "iterator_next" => format!("apply({0}.next, {0}.iterator, [])", arg(0)),
            "iterator_result" => format!("result({all})"),
            "iterator_close" => format!("close({all}, {})", step.mark("after").and_then(Json::text) == Some("throw")),
            "names_open" => format!("names({all})"),
            "names_step" => format!("step({all})"),
            "check" => {
                format!("check({}, {all}, {})", quoted(step.mark("is"))?, name()?)
            }
            "error" => format!("new {}({all})", step.mark("kind").and_then(Json::text).unwrap_or("Error")),
            "debugger" => "debugger".into(),
            "assume" => format!("if (!{}) stop({})", arg(0), quoted(step.mark("assumption"))?),
            "unknown" => format!("stop({})", quoted(step.mark("why"))?),
            _ => return Err("this cannot be written yet".into()),
        })
    }
}
fn quoted(text: Option<&Json>) -> Print<String> {
    match text {
        Some(Json::Text(text)) => Ok(Text::quoted(text)),
        _ => Err("a mark is no text".into()),
    }
}
fn sign_between(name: &str) -> Option<&'static str> {
    Some(match name {
        "add" => "+",
        "sub" => "-",
        "mul" => "*",
        "div" => "/",
        "mod" => "%",
        "exp" => "**",
        "bit_and" => "&",
        "bit_or" => "|",
        "bit_xor" => "^",
        "shift_left" => "<<",
        "shift_right" => ">>",
        "shift_right_zero" => ">>>",
        "equal" => "==",
        "same" => "===",
        "less" => "<",
        "greater" => ">",
        "less_equal" => "<=",
        "greater_equal" => ">=",
        "has" => "in",
        "instance_of" => "instanceof",
        _ => return None,
    })
}
