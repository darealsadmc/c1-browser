//! The part of a return that belongs to the caller. The same as src/frame-returns.js.

use crate::flow::{Block, End, Function, Id, Statement};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// What makes new variables and numbers of statements
pub struct Makes<'a> {
    pub helper: &'a mut dyn FnMut(&mut Formulas) -> F,
    pub id: &'a mut dyn FnMut() -> u32,
    /// The name of a function in the code
    pub name: &'a dyn Fn(&mut Formulas, Id) -> u32,
}
/// The statements that all ends of a function share, and what each of them has instead of a variable in them
struct Tail {
    statements: Vec<Statement>,
    values: Vec<(F, Vec<F>)>,
}

/// The instruction that ends a function puts the result where the caller wants it, and goes back to the frame of the
/// caller. That is what the caller does: only there it is known which place this is. So these statements stand behind
/// each call from now on. Where several returns only differ in which value they give, the function gives this value.
pub fn take_returns_out(
    all: &mut Formulas,
    functions: &[Function],
    main: Id,
    makes: &mut Makes,
) -> Option<Vec<Function>> {
    let mut out = functions.to_vec();
    let mut tails: HashMap<Id, Vec<Statement>> = HashMap::new();
    for one in out.iter_mut().filter(|one| one.id != main) {
        let is_choice = |b: &Block| matches!(b.end, End::Choice { .. });
        if one.blocks.iter().any(|b| is_choice(b) && b.end.lasts().iter().any(|last| last.is_back)) {
            return None;
        }
        let goes_back = |b: &&mut Block| matches!(&b.end, End::Last(last) if last.is_back);
        let mut ends: Vec<&mut Block> = one.blocks.iter_mut().filter(goes_back).collect();
        if ends.is_empty() {
            continue; // It never came back
        }
        let is_more = |s: &Statement| s.is_kept || s.flag.is_some() || s.runs.is_some() || s.is_wild;
        if ends.iter().any(|b| b.body.iter().any(is_more)) {
            return None;
        }
        let bodies: Vec<&[Statement]> = ends.iter().map(|b| b.body.as_slice()).collect();
        let Tail { statements, values } = common_tail(all, &bodies, one.id)?;
        for (n, b) in ends.iter_mut().enumerate() {
            let made_of = b.end.made_of().to_vec();
            let gives = |(to, of): &(F, Vec<F>)| Statement {
                id: (makes.id)(),
                to: *to,
                f: of[n],
                is_kept: false,
                is_wild: false,
                runs: None,
                flag: None,
                push: None,
                is_popped: false,
                pc: b.pc,
                made_of: made_of.clone(),
            };
            b.body = values.iter().map(gives).collect();
        }
        tails.insert(one.id, statements);
    }
    for b in out.iter_mut().flat_map(|one| &mut one.blocks) {
        let mut body = Vec::with_capacity(b.body.len());
        for s in std::mem::take(&mut b.body) {
            let tail = s.runs.and_then(|id| tails.get(&id));
            let (pc, made_of) = (s.pc, s.made_of.clone());
            body.push(s);
            // Helpers of the return are helpers of this place from now on.
            let mut own: HashMap<F, F> = HashMap::new();
            for t in tail.into_iter().flatten() {
                let f = with(all, t.f, &own);
                if is_helper(all, t.to) {
                    own.insert(t.to, (makes.helper)(all));
                }
                let to = with(all, t.to, &own);
                body.push(Statement { id: (makes.id)(), to, f, pc, made_of: made_of.clone(), ..t.clone() });
            }
        }
        b.body = body;
    }
    Some(out)
}
fn with(all: &mut Formulas, f: F, now: &HashMap<F, F>) -> F {
    if now.is_empty() {
        f
    } else {
        all.change(f, |_, g| now.get(&g).copied().unwrap_or(g))
    }
}
pub fn is_helper(all: &mut Formulas, f: F) -> bool {
    let name = if all.is(f, Kind::VAR) { all.name(f, 0) } else { None };
    name.is_some_and(|name| {
        name.strip_prefix('t').is_some_and(|n| !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()))
    })
}

/// What the statements of all ends have in common. Nothing if they do different things.
fn common_tail(all: &mut Formulas, ends: &[&[Statement]], id: Id) -> Option<Tail> {
    let (first, others) = ends.split_first()?;
    if others.iter().any(|other| other.len() != first.len()) {
        return None;
    }
    let mut own: Vec<HashMap<F, F>> = vec![HashMap::new(); ends.len()]; // A helper of another end -> that of the first
    let mut joining = Joining { id, values: Vec::new() };
    let mut statements = Vec::with_capacity(first.len());
    for (n, s) in first.iter().enumerate() {
        let (mut gives, mut targets) = (Vec::new(), Vec::new());
        for (end, own) in ends.iter().zip(&own) {
            let Statement { to, f, .. } = end[n];
            gives.push(with(all, f, own));
            targets.push(if all.is(to, Kind::CELL) { with(all, to, own) } else { to });
        }
        let f = joining.join(all, &gives);
        if ends.iter().all(|end| is_helper(all, end[n].to)) {
            for (end, own) in ends.iter().zip(&mut own).skip(1) {
                own.insert(end[n].to, s.to);
            }
        } else if targets.iter().any(|to| *to != targets[0]) {
            return None;
        }
        statements.push(Statement { f, ..s.clone() });
    }
    // A value that is worked out in the function is worked out before the first statement of the return.
    let changed: HashSet<F> = first.iter().map(|s| s.to).collect();
    let is_late = |f: &F| all.within(*f).iter().any(|g| changed.contains(g));
    if joining.values.iter().any(|(_, of)| of.iter().any(is_late)) {
        return None;
    }
    Some(Tail { statements, values: joining.values })
}
struct Joining {
    id: Id,
    values: Vec<(F, Vec<F>)>,
}
impl Joining {
    /// One formula for what each end has here
    fn join(&mut self, all: &mut Formulas, those: &[F]) -> F {
        let f = those[0];
        if those.iter().all(|g| *g == f) {
            return f;
        }
        let kind = all.kind(f);
        // `regs[base + 3]` and `regs[base + 5]` are two values, and not one place with two numbers.
        let is_one = [Kind::NUM, Kind::VAR, Kind::OBJECT, Kind::CELL].contains(&kind);
        if !is_one && those.iter().all(|g| is_alike(all, f, *g)) {
            let mut items = all.items(f).to_vec();
            for (n, item) in items.iter_mut().enumerate() {
                if let Item::Formula(_) = item {
                    let parts: Vec<F> = those.iter().filter_map(|g| all.part(*g, n)).collect();
                    *item = Item::Formula(self.join(all, &parts));
                }
            }
            return all.make_as(kind, &items);
        }
        if let Some((to, _)) = self.values.iter().find(|(_, of)| of == those) {
            return *to;
        }
        // It has a name of its own, since those of helpers never leave their block.
        let mut name: Vec<u16> = "given ".encode_utf16().collect();
        name.extend_from_slice(all.texts.units(self.id));
        name.extend(format!(" {}", self.values.len()).encode_utf16());
        let name = all.text_of(&name);
        let to = all.make_as(Kind::VAR, &[Item::Value(Val::Text(name))]);
        self.values.push((to, those.to_vec()));
        to
    }
}
/// Whether two formulas only differ in formulas inside them
fn is_alike(all: &mut Formulas, f: F, g: F) -> bool {
    if all.kind(f) != all.kind(g) || all.items(f).len() != all.items(g).len() {
        return false;
    }
    let pairs: Vec<(Item, Item)> = all.items(f).iter().copied().zip(all.items(g).iter().copied()).collect();
    pairs.into_iter().all(|pair| match pair {
        (Item::Formula(_), Item::Formula(_)) => true,
        (Item::Formula(_), _) | (_, Item::Formula(_)) => false,
        // As constants they are one formula if they are the same.
        (Item::Value(a), Item::Value(b)) => all.constant(a) == all.constant(b),
        (Item::BigInt(a), Item::BigInt(b)) => a == b,
        _ => false,
    })
}
