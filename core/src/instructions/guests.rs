//! Functions of a VM's program that run the interpreter again, and where they are made and called. All runs that began
//! at the same address are one function. The same as `Guests` in src/guests.js, without the runs of other recordings.

use super::beginning::in_time;
use super::block::{Called, Guests};
use super::fixed::id_of;
use crate::formula::Formulas;
use crate::lifted::{is_it, Id, Key, Lifted, Origin, Place};
use crate::value::{text_of_number, Val};
use std::collections::{HashMap, HashSet};

/// The program that a run ran, or the place in the script that makes it anew for each call
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Program {
    Site(Id),
    List(Option<u32>),
}
/// An address in a program, as bits
type At = (Program, u64);

pub struct Guest {
    pub name: String,
    pub runs: Vec<usize>,
    /// It was started by an instruction, and not by the script.
    pub is_inner: bool,
}
struct Closure {
    guest: usize,
    /// The run that made it
    maker: Option<usize>,
    /// When it was called first
    since: f64,
}
#[derive(Default)]
struct Ran {
    guests: Vec<usize>,
    /// The built-in function that called it, and which argument of that it was
    through: Option<(Id, usize)>,
}

pub struct AllGuests<'a> {
    pub(super) lifted: &'a Lifted,
    /// The numbers of all steps by time
    pub order: Vec<usize>,
    pub all: Vec<Guest>,
    /// The function that each run is one of
    pub of: Vec<usize>,
    closures: HashMap<u32, Closure>,
    /// The name of a function -> the function, or nothing if there are several
    made: HashMap<At, HashMap<Id, Option<usize>>>,
    called: HashMap<At, HashMap<Id, Ran>>,
    /// Instructions that called a function object, not the interpreter
    via_object: HashSet<At>,
    /// Number of an object -> the runs that used what is in it
    touched: HashMap<u32, HashSet<usize>>,
    /// Variables of the interpreter that are the same ones for a run and the runs inside it
    pub shared: HashSet<Id>,
}

fn held_in(place: Place) -> Option<u32> {
    if let Place::Entry(id, _) = place {
        Some(id)
    } else {
        None
    }
}

fn is_length(all: &mut Formulas, place: Place) -> bool {
    matches!(place, Place::Entry(_, Key::Name(name)) if all.written(name) == "length")
}

impl<'a> AllGuests<'a> {
    pub fn new(all: &mut Formulas, lifted: &'a Lifted) -> Self {
        let mut order: Vec<usize> = (0..lifted.steps.len()).collect();
        order.sort_by(|a, b| lifted.steps[*a].at.total_cmp(&lifted.steps[*b].at));
        let mut found = Self {
            lifted,
            order,
            all: Vec::new(),
            of: Vec::new(),
            closures: HashMap::new(),
            made: HashMap::new(),
            called: HashMap::new(),
            via_object: HashSet::new(),
            touched: HashMap::new(),
            shared: HashSet::new(),
        };
        found.add_runs();
        found.see_steps(all);
        found.see_calls(all);
        found.shared = found.shared_variables();
        found
    }
    fn at(&self, run: usize, pc: f64) -> At {
        let program = self.lifted.runs[run].program;
        let site = program.and_then(|id| self.lifted.sites.get(&id));
        // 0 and -0 are one address.
        (site.map_or(Program::List(program), |site| Program::Site(*site)), (pc + 0.0).to_bits())
    }
    fn add_runs(&mut self) {
        let mut known: HashMap<(bool, At), usize> = HashMap::new();
        for (n, run) in self.lifted.runs.iter().enumerate() {
            let is_inner = run.caller.is_some();
            let guest = *known.entry((is_inner, self.at(n, run.entry))).or_insert_with(|| {
                let first = format!("f{}", text_of_number(run.entry));
                let is_free = |name: &String| self.all.iter().all(|guest| guest.name != *name);
                let others = (2..).map(|k| format!("{first}_{k}"));
                let name = std::iter::once(first.clone()).chain(others).find(is_free).unwrap_or_default();
                self.all.push(Guest { name, runs: Vec::new(), is_inner });
                self.all.len() - 1
            });
            self.all[guest].runs.push(n);
            self.of.push(guest);
            if let Some(id) = run.caller.as_ref().and_then(|caller| caller.callee).and_then(id_of) {
                let since = self.closures.get(&id).map_or(run.time.0, |known| known.since.min(run.time.0));
                self.closures.insert(id, Closure { guest, maker: None, since });
            }
        }
    }
    fn see_steps(&mut self, all: &mut Formulas) {
        let lifted = self.lifted;
        let given: Vec<HashSet<u32>> = lifted
            .runs
            .iter()
            .map(|run| {
                run.values.iter().flatten().filter(|_| run.caller.is_some()).copied().filter_map(id_of).collect()
            })
            .collect();
        let mut written: HashSet<Place> = HashSet::new();
        for n in self.order.clone() {
            let step = &lifted.steps[n];
            for s in &step.stretches {
                for (place, v) in &s.reads {
                    let Some(id) = held_in(*place) else { continue };
                    self.touch(id, step.run);
                    // What a function finds in a list that it was called with came from its caller, also if no
                    // instruction put it there: `run(at, stack.splice(-2, 2))`.
                    let is_nothing = matches!(v, Val::Undefined)
                        || (matches!(v, Val::Number(n) if *n == 0.0) && is_length(all, *place));
                    let is_given = given[step.run].contains(&id) && !written.contains(place);
                    if let Some(caller) = &lifted.runs[step.run].caller {
                        if !is_nothing && is_given && !self.is_own_number(*place) {
                            self.touch(id, caller.run);
                        }
                    }
                }
                for e in s.effects() {
                    if let Some(id) = held_in(e.place) {
                        self.touch(id, step.run);
                    }
                    written.insert(e.place);
                    let Some((known, id)) = id_of(e.v).and_then(|id| Some((self.closures.get_mut(&id)?, id))) else {
                        continue;
                    };
                    // Whoever writes it down after it was called did not make it. It can be what was called itself.
                    if known.maker.is_some() || step.at >= known.since {
                        continue;
                    }
                    known.maker = Some(step.run);
                    let guest = known.guest;
                    let names = self.made.entry(self.at(step.run, step.pc)).or_default();
                    // By its code, or by the name of an object, `f.apply(...)`
                    for name in [&lifted.names, &lifted.spoken].into_iter().filter_map(|names| names.get(&id)) {
                        let one = names.entry(*name).or_insert(Some(guest));
                        if *one != Some(guest) {
                            *one = None;
                        }
                    }
                }
            }
        }
    }
    fn touch(&mut self, id: u32, run: usize) {
        self.touched.entry(id).or_default().insert(run);
    }
    fn see_calls(&mut self, all: &mut Formulas) {
        for (n, run) in self.lifted.runs.iter().enumerate() {
            let Some(caller) = &run.caller else { continue };
            let Some(step) = caller.step.map(|n| &self.lifted.steps[n]) else { continue };
            let at = self.at(caller.run, step.pc);
            if caller.callee.is_some() {
                self.via_object.insert(at);
            }
            let calls = self.called.entry(at).or_default();
            // The trace can have ended inside of it.
            let Some(s) = step.stretches.get(caller.stretch) else { continue };
            let place = format!("{} | {} | {}", all.written(s.at), all.written(s.path), caller.call);
            let through = caller.through;
            let ran = calls.entry(all.word(&place)).or_insert_with(|| Ran { guests: Vec::new(), through });
            if !ran.guests.contains(&self.of[n]) {
                ran.guests.push(self.of[n]);
            }
        }
    }
    fn shared_variables(&self) -> HashSet<Id> {
        let mut users: HashMap<(Id, Id), Vec<usize>> = HashMap::new();
        for (n, run) in self.lifted.runs.iter().enumerate() {
            for user in &run.scopes {
                users.entry(*user).or_default().push(n);
            }
        }
        let effects = self.lifted.steps.iter().flat_map(|step| &step.stretches).flat_map(|s| s.effects());
        let written: HashSet<Id> = effects
            .filter_map(|e| if let Place::Variable(name) | Place::Named(name) = e.place { Some(name) } else { None })
            .collect();
        let is_inside = |run: &usize| self.lifted.runs[*run].caller.is_some();
        let shared = users.into_iter().filter(|(_, runs)| runs.len() > 1 && runs.iter().any(is_inside));
        shared.map(|((name, _), _)| name).filter(|name| written.contains(name)).collect()
    }
    /// What the instructions of the program that a run ran make and call
    pub fn seen_from(&self, all: &mut Formulas, run: usize) -> Guests {
        let (program, _) = self.at(run, 0.0);
        let mut seen = Guests::default();
        for ((of, pc), names) in &self.made {
            if *of != program {
                continue;
            }
            let known = names.iter().filter_map(|(code, guest)| Some((*code, (*guest)?)));
            let known: HashMap<Id, Id> = known.map(|(code, guest)| (code, all.word(&self.all[guest].name))).collect();
            if !known.is_empty() {
                seen.made.insert(*pc, known);
            }
        }
        for (at, calls) in &self.called {
            if at.0 != program {
                continue;
            }
            let is_direct = !self.via_object.contains(at);
            for (place, Ran { guests, through }) in calls {
                let name = if let [one] = guests[..] { Some(all.word(&self.all[one].name)) } else { None };
                let needs_self = guests.iter().any(|guest| self.uses_this(*guest));
                let one = Called { name, needs_self, is_direct, through: *through };
                seen.called.entry(at.1).or_default().insert(*place, one);
            }
        }
        seen
    }
    fn uses_this(&self, guest: usize) -> bool {
        self.all[guest].runs.iter().any(|run| {
            let Some(this) = self.lifted.runs[*run].values.as_ref().and_then(|values| values.first()) else {
                return false;
            };
            let Some(id) = id_of(*this) else { return false };
            let steps = in_time(self.lifted, &self.order, *run).iter().map(|n| &self.lifted.steps[*n]);
            let mut reads =
                steps.filter(|step| step.run == *run).flat_map(|step| &step.stretches).flat_map(|s| &s.reads);
            reads.any(|(place, v)| is_it(*v, *this) || held_in(*place) == Some(id))
        })
    }
    /// The run that no other one is around of
    pub fn root(&self, mut run: usize) -> usize {
        while let Some(caller) = &self.lifted.runs[run].caller {
            run = caller.run;
        }
        run
    }
    /// The run of a function that a run is inside of
    pub fn above(&self, mut run: usize, guest: usize) -> Option<usize> {
        while let Some(caller) = &self.lifted.runs[run].caller {
            run = caller.run;
            if self.of[run] == guest {
                return Some(run);
            }
        }
        None
    }
    /// The run that made the function object which this one was started with
    pub fn maker_of(&self, run: usize) -> Option<usize> {
        let callee = self.lifted.runs[run].caller.as_ref()?.callee.and_then(id_of)?;
        self.closures.get(&callee)?.maker
    }
    /// The function of the program that an object is
    pub fn closure(&self, v: Val) -> Option<usize> {
        Some(self.closures.get(&id_of(v)?)?.guest)
    }
    /// Whether other runs of the same call into the VM use what is in this object
    pub fn is_shared(&self, v: Val, run: usize) -> bool {
        let Some(users) = id_of(v).and_then(|id| self.touched.get(&id)) else { return false };
        users.iter().any(|other| *other != run && self.root(*other) == self.root(run))
    }
    /// Whether the interpreter began a memory with this number, which stands in its code
    pub fn is_own_number(&self, place: Place) -> bool {
        self.lifted.origins.get(&place) == Some(&Origin::Own)
    }
    /// Whether its code worked this out of no argument, such as the number of the call
    pub fn is_worked_out(&self, place: Place) -> bool {
        self.lifted.origins.get(&place) == Some(&Origin::WorkedOut)
    }
}
