//! The models a person has added, in a file without keys. The keys lie in the store of the system (vault.rs).

use crate::format;
use crate::json::Json;
use crate::vault;
use crate::web::address_of;
use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Model {
    /// As the person calls it
    pub name: String,
    pub format: String,
    /// Of the provider, without the last part
    pub address: String,
    /// As the provider calls it
    pub model: String,
    pub effort: Option<String>,
    /// Dollars for a million tokens
    pub price: Option<Price>,
    /// The longest answer in tokens, as the provider says
    pub longest: Option<u64>,
    /// Whether it decides itself how much it thinks
    pub thinks: bool,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Price {
    pub input: f64,
    pub cached: f64,
    pub output: f64,
}
/// Name, format, address, and whether a key is needed
pub const PROVIDERS: [(&str, &str, &str, bool); 5] = [
    ("anthropic", "anthropic", "https://api.anthropic.com", true),
    ("openai", "openai", "https://api.openai.com/v1", true),
    ("openrouter", "openai", "https://openrouter.ai/api/v1", true),
    ("ollama", "openai", "http://127.0.0.1:11434/v1", false),
    ("lmstudio", "openai", "http://127.0.0.1:1234/v1", false),
];
/// As of 2026-12-10. What the person gives counts more, and what the provider says counts most.
const PRICES: [(&str, f64, f64, f64); 5] = [
    ("claude-fable-5-2", 8.0, 0.2, 40.0),
    ("claude-opus-5-6", 4.0, 0.2, 20.0),
    ("claude-opus-5-5", 4.0, 0.2, 20.0),
    ("claude-sonnet-5-6", 2.0, 0.1, 10.0),
    ("claude-sonnet-5-5", 2.0, 0.1, 10.0),
];
/// Storing costs a quarter more than reading.
const STORING: f64 = 1.25;

impl Model {
    pub fn cost_of(&self, used: &format::Used) -> Option<f64> {
        used.cost.or_else(|| {
            let price = self.price?;
            let anew = used.input as f64 + used.stored as f64 * STORING;
            Some((anew * price.input + used.cached as f64 * price.cached + used.output as f64 * price.output) / 1e6)
        })
    }
    /// From what a person or the page gives: `provider` or `format` and `address`, `model`, and if they want `name`,
    /// `effort` and `price`
    pub fn from(asked: &Json) -> Result<Model, String> {
        let text = |name| asked.text_at(&[name]).map(str::trim).filter(|text| !text.is_empty()).map(String::from);
        let known = match text("provider") {
            Some(name) => Some(PROVIDERS.iter().find(|one| one.0 == name).ok_or_else(|| {
                let names: Vec<&str> = PROVIDERS.iter().map(|one| one.0).collect();
                format!("There is no provider {name}. There are {}, or give a format and an address", names.join(", "))
            })?),
            None => None,
        };
        let format = known.map(|one| one.1.to_string()).or(text("format")).ok_or("Name a provider, or a format")?;
        if format::of(&format).is_none() {
            return Err(format!("There is no format {format}. There are anthropic and openai"));
        }
        let address = text("address").or(known.map(|one| one.2.to_string())).ok_or("Give the address")?;
        let address = address.trim_end_matches('/').to_string();
        address_of(&address)?;
        let model = text("model").ok_or("Name the model as the provider calls it")?;
        let name = text("name").unwrap_or_else(|| model.clone());
        if name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err("A name has up to 80 letters".into());
        }
        let number = |name| asked.at(&["price", name]).and_then(Json::as_number::<f64>).filter(|n| *n >= 0.0);
        let price = match (number("input"), number("output")) {
            (Some(input), Some(output)) => Some(Price { input, cached: number("cached").unwrap_or(input), output }),
            _ => PRICES.iter().find(|one| one.0 == model).map(|&(_, input, cached, output)| Price {
                input,
                cached,
                output,
            }),
        };
        let effort = text("effort");
        let longest = asked.get("longest").and_then(Json::as_number);
        let thinks = asked.get("thinks") == Some(&Json::Bool(true));
        Ok(Model { name, format, address, model, effort, price, longest, thinks })
    }
    fn to_json(&self) -> Json {
        let mut all = Json::object([
            ("name", Json::text(&*self.name)),
            ("format", Json::text(&*self.format)),
            ("address", Json::text(&*self.address)),
            ("model", Json::text(&*self.model)),
            ("thinks", Json::Bool(self.thinks)),
        ]);
        if let Some(effort) = &self.effort {
            all.set("effort", Json::text(&**effort));
        }
        if let Some(longest) = self.longest {
            all.set("longest", Json::number(longest));
        }
        if let Some(Price { input, cached, output }) = self.price {
            let of =
                [("input", input), ("cached", cached), ("output", output)].map(|(name, n)| (name, Json::number(n)));
            all.set("price", Json::object(of));
        }
        all
    }
}

/// What a provider answered when it did not do what was asked
pub fn said(status: u16, body: &[u8]) -> String {
    let text = String::from_utf8_lossy(body);
    let all = Json::read(&text).ok();
    let why = all.as_ref().and_then(|all| all.text_at(&["error", "message"]).or(all.text_at(&["error"])));
    let why: String = why.unwrap_or(text.trim()).chars().take(500).collect();
    match status {
        401 | 403 => format!("The provider does not accept this key ({status}): {why}"),
        _ => format!("The provider answered {status}: {why}"),
    }
}

pub struct Models {
    file: PathBuf,
}
impl Models {
    pub fn at(file: impl Into<PathBuf>) -> Models {
        Models { file: file.into() }
    }
    /// The one in use, and all
    fn all(&self) -> Result<(Option<String>, Vec<Model>), String> {
        let text = match fs::read_to_string(&self.file) {
            Ok(text) => text,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok((None, Vec::new())),
            Err(e) => return Err(format!("The models can not be read: {e}")),
        };
        let all = Json::read(&text)?;
        let models = all.get("models").and_then(Json::as_list).unwrap_or_default().iter().map(Model::from);
        Ok((all.text_at(&["use"]).map(String::from), models.collect::<Result<_, _>>()?))
    }
    fn write(&self, used: Option<&str>, all: &[Model]) -> Result<(), String> {
        let models = Json::List(all.iter().map(Model::to_json).collect());
        let text = Json::object([("use", used.map_or(Json::Null, Json::text)), ("models", models)]).to_string();
        let new = self.file.with_extension("new");
        let written = fs::write(&new, text).and_then(|()| fs::rename(&new, &self.file));
        written.map_err(|e| format!("The models can not be written: {e}"))
    }
    /// Asks the provider first. An empty key means the one that is there already, or none.
    pub fn add(&self, asked: &Json) -> Result<Model, String> {
        let mut model = Model::from(asked)?;
        let (_, mut all) = self.all()?;
        let given = asked.text_at(&["key"]).map(str::trim).filter(|key| !key.is_empty());
        let key = match given {
            Some(key) => Some(key.to_string()),
            None => vault::key_of(&model.name, &model.address)?,
        };
        let provider = PROVIDERS.iter().find(|one| one.2 == model.address);
        if key.is_none() && provider.is_some_and(|one| one.3) {
            return Err(format!("{} needs a key", model.address));
        }
        let format = format::of(&model.format).ok_or("There is no such format")?;
        format.check(&mut model, key.as_deref()).map_err(|why| without(&why, key.as_deref()))?;
        if let Some(key) = given {
            vault::keep(&model.name, &model.address, key)?;
        }
        all.retain(|one| one.name != model.name);
        all.push(model.clone());
        self.write(Some(&model.name), &all)?;
        Ok(model)
    }
    pub fn remove(&self, name: &str) -> Result<(), String> {
        let (used, mut all) = self.all()?;
        let before = all.len();
        all.retain(|one| one.name != name);
        if all.len() == before {
            return Err(format!("There is no model {name}"));
        }
        vault::forget(name)?;
        let used = used.filter(|used| used != name).or_else(|| all.last().map(|one| one.name.clone()));
        self.write(used.as_deref(), &all)
    }
    pub fn choose(&self, name: &str) -> Result<(), String> {
        let (_, all) = self.all()?;
        if !all.iter().any(|one| one.name == name) {
            return Err(format!("There is no model {name}"));
        }
        self.write(Some(name), &all)
    }
    /// The one in use, with its key
    pub fn chosen(&self) -> Result<(Model, Option<String>), String> {
        let (used, all) = self.all()?;
        let model = all.into_iter().find(|one| Some(&one.name) == used.as_ref()).ok_or("No model was added yet")?;
        let key = vault::key_of(&model.name, &model.address)?;
        Ok((model, key))
    }
    /// For the person: all but the keys, of which only the last four letters are shown
    pub fn list(&self) -> Result<Json, String> {
        let (used, all) = self.all()?;
        let shown = |model: &Model| {
            let mut one = model.to_json();
            let key = vault::key_of(&model.name, &model.address);
            let end = |key: String| match key.char_indices().rev().nth(3) {
                Some((at, _)) if key.len() >= 12 => format!("…{}", &key[at..]),
                _ => "…".into(),
            };
            match key {
                Ok(key) => one.set("key", key.map_or(Json::Null, |key| Json::Text(end(key)))),
                Err(why) => one.set("problem", Json::Text(why)),
            }
            one.set("is_used", Json::Bool(Some(&model.name) == used.as_ref()));
            one
        };
        let provider = |&(name, format, address, needs_key): &(&str, &str, &str, bool)| {
            let texts = [("name", name), ("format", format), ("address", address)];
            let mut one = Json::Object(texts.map(|(field, text)| (field.to_string(), Json::text(text))).to_vec());
            one.set("needs_key", Json::Bool(needs_key));
            one
        };
        let models = Json::List(all.iter().map(shown).collect());
        Ok(Json::object([("models", models), ("providers", Json::List(PROVIDERS.iter().map(provider).collect()))]))
    }
}
/// Some providers repeat the key in what they say.
pub fn without(text: &str, key: Option<&str>) -> String {
    key.filter(|key| key.len() > 3).map_or_else(|| text.to_string(), |key| text.replace(key, "…"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::format::Used;

    #[test]
    fn a_model_is_what_the_person_gave() {
        let from = |text: &str| Model::from(&Json::read(text).unwrap());
        let model = from(r#"{"provider":"anthropic","model":"claude-opus-5-6","effort":"high"}"#).unwrap();
        assert_eq!((&*model.name, &*model.address), ("claude-opus-5-6", "https://api.anthropic.com"));
        assert_eq!(from(&model.to_json().to_string()), Ok(model.clone()));
        let used = Used { input: 1000, cached: 100_000, stored: 2000, output: 1000, cost: None };
        assert!((model.cost_of(&used).unwrap() - 0.054).abs() < 1e-9);
        assert_eq!(model.cost_of(&Used { cost: Some(0.5), ..used }), Some(0.5));
        let other = from(r#"{"format":"openai","address":"http://localhost:8000/v1/","model":"own"}"#).unwrap();
        assert_eq!((&*other.address, other.price), ("http://localhost:8000/v1", None));
        for wrong in [
            r#"{"provider":"nobody","model":"a"}"#,
            r#"{"provider":"openai"}"#,
            r#"{"format":"openai","address":"http://example.com/v1","model":"a"}"#,
            r#"{"format":"other","address":"https://example.com/v1","model":"a"}"#,
        ] {
            assert!(from(wrong).is_err(), "{wrong}");
        }
    }
    #[test]
    fn a_key_is_not_repeated() {
        assert_eq!(without("Incorrect key sk-12345", Some("sk-12345")), "Incorrect key …");
    }
}
