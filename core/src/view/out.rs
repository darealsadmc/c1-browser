//! What a view answers, as JSON. A text can hold half of a letter that UTF-16 has in two, so it is no `String`.

use crate::formula::text::quoted;
use crate::value::text_of_number;

#[derive(Clone, Debug)]
pub enum Out {
    Null,
    Bool(bool),
    Number(f64),
    Text(Vec<u16>),
    List(Vec<Out>),
    Record(Record),
    /// JSON already
    Written(String),
}
/// The fields of an object in their order
#[derive(Clone, Debug, Default)]
pub struct Record(Vec<(&'static str, Out)>);

impl Record {
    pub fn with(mut self, name: &'static str, v: impl Into<Out>) -> Self {
        self.0.push((name, v.into()));
        self
    }
    /// A field that is only there if there is something to say
    pub fn with_some(self, name: &'static str, v: Option<impl Into<Out>>) -> Self {
        match v {
            Some(v) => self.with(name, v),
            None => self,
        }
    }
    pub fn and(mut self, other: Record) -> Self {
        self.0.extend(other.0);
        self
    }
}
impl Out {
    pub fn list<T: Into<Out>>(all: impl IntoIterator<Item = T>) -> Out {
        Out::List(all.into_iter().map(Into::into).collect())
    }
    pub fn json(&self) -> String {
        let mut out = String::new();
        self.write(&mut out);
        out
    }
    fn write(&self, out: &mut String) {
        match self {
            Out::Null => out.push_str("null"),
            Out::Bool(is) => out.push_str(if *is { "true" } else { "false" }),
            Out::Number(n) if n.is_finite() => out.push_str(&text_of_number(*n)),
            Out::Number(_) => out.push_str("null"),
            Out::Text(units) => out.push_str(&quoted(units)),
            Out::Written(json) => out.push_str(json),
            Out::List(all) => {
                out.push('[');
                for (n, one) in all.iter().enumerate() {
                    if n > 0 {
                        out.push(',');
                    }
                    one.write(out);
                }
                out.push(']');
            }
            Out::Record(Record(fields)) => {
                out.push('{');
                for (n, (name, one)) in fields.iter().enumerate() {
                    if n > 0 {
                        out.push(',');
                    }
                    out.push_str(&format!("\"{name}\":"));
                    one.write(out);
                }
                out.push('}');
            }
        }
    }
}
impl From<bool> for Out {
    fn from(is: bool) -> Self {
        Out::Bool(is)
    }
}
impl From<f64> for Out {
    fn from(n: f64) -> Self {
        Out::Number(n)
    }
}
impl From<usize> for Out {
    fn from(n: usize) -> Self {
        Out::Number(n as f64)
    }
}
impl From<&str> for Out {
    fn from(text: &str) -> Self {
        Out::Text(text.encode_utf16().collect())
    }
}
impl From<String> for Out {
    fn from(text: String) -> Self {
        text.as_str().into()
    }
}
impl From<Vec<u16>> for Out {
    fn from(units: Vec<u16>) -> Self {
        Out::Text(units)
    }
}
impl From<Record> for Out {
    fn from(all: Record) -> Self {
        Out::Record(all)
    }
}
impl<T: Into<Out>> From<Option<T>> for Out {
    fn from(v: Option<T>) -> Self {
        v.map_or(Out::Null, Into::into)
    }
}
