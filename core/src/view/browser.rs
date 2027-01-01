//! Which objects of the browser the instructions of a VM looked into and called. `browserUses()` of src/purpose.js.

use super::moments::digits;
use crate::formula::builtin::is_of_browser;
use crate::formula::Formulas;
use crate::lifted::{Key, Lifted, Place};
use crate::value::Val;
use std::collections::HashMap;

#[derive(Default)]
pub struct BrowserUses {
    /// Number of an object -> its path, such as `navigator.connection`
    pub names: HashMap<u32, String>,
    /// Path -> how often it was read and called, in the order of the first time
    pub uses: Vec<(String, [usize; 2])>,
    at: HashMap<String, usize>,
}
impl BrowserUses {
    pub fn of(all: &mut Formulas, lifted: &Lifted) -> Self {
        let mut out = Self::default();
        for (id, name) in &lifted.globals {
            let name = all.written(*name);
            if is_of_browser(&name) {
                out.names.insert(*id, name);
            }
        }
        let mut steps: Vec<_> = lifted.steps.iter().collect();
        steps.sort_by(|a, b| a.at.total_cmp(&b.at));
        for s in steps.into_iter().flat_map(|step| &step.stretches) {
            for (place, v) in &s.reads {
                let Place::Entry(id, Key::Name(key)) = place else { continue };
                let Some(holder) = out.names.get(id).cloned() else { continue };
                let key = all.written(*key);
                let is_name = key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$');
                if key.is_empty() || !is_name || digits(&key) {
                    continue;
                }
                let path = format!("{holder}.{key}");
                out.note(&path, 0);
                out.name(*v, path);
            }
            for call in s.calls() {
                let Some(Val::Object(id)) = call.callee else { continue };
                let Some(path) = out.names.get(&id).cloned() else { continue };
                out.note(&path, 1);
                out.name(call.v, format!("{path}()"));
            }
        }
        out
    }
    fn note(&mut self, path: &str, kind: usize) {
        let at = *self.at.entry(path.to_owned()).or_insert_with(|| {
            self.uses.push((path.to_owned(), [0, 0]));
            self.uses.len() - 1
        });
        self.uses[at].1[kind] += 1;
    }
    fn name(&mut self, v: Val, path: String) {
        if let Val::Object(id) = v {
            self.names.entry(id).or_insert(path);
        }
    }
}
