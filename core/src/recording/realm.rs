//! Where something ran: the globals of a page, a frame or a worker, or those an extension has beside a page.

use super::format::Id;
use super::reader::{Record, Wrong};
use super::text::Text;
use crate::text;
use std::sync::Arc;

#[derive(Debug, Default)]
pub struct Realm {
    /// Unique in the recording
    pub id: usize,
    pub process: u32,
    pub url: Option<Text>,
    pub origin: Option<Text>,
    /// Nothing in a worker
    pub frame: Option<Text>,
    /// The outermost frame of the page
    pub top: Option<Text>,
    pub path: Option<Text>,
    /// That of an extension or of the browser itself
    pub world: Option<u64>,
    pub name: Option<Text>,
    pub is_private: bool,
}
impl Realm {
    pub fn read(r: &Record, id: usize) -> Result<Realm, Wrong> {
        let text = |id| r.text(id).map(Option::<&Text>::cloned);
        // An empty name of a frame is none.
        let named = |id| text(id).map(|name| name.filter(|name| !name.is_empty()));
        Ok(Realm {
            id,
            process: r.process,
            url: text(Id::Url)?,
            origin: text(Id::Origin)?,
            frame: named(Id::Frame)?,
            top: text(Id::Top)?,
            path: text(Id::Path)?,
            world: r.whole(Id::World)?,
            name: named(Id::Name)?,
            is_private: r.whole(Id::Flags)?.unwrap_or(0) & 1 > 0,
        })
    }
    pub fn top(&self) -> Option<&Text> {
        self.top.as_ref().or(self.frame.as_ref())
    }
    /// The address of a worker
    pub fn worker(&self) -> Option<&Text> {
        self.url.as_ref().filter(|url| self.frame.is_none() && !url.is_empty())
    }
    pub fn world(&self) -> Option<Text> {
        // Numbers up to 11 belong to the browser itself (isolated_world_ids.h); extensions come after.
        self.world.map(|_| self.world_name())
    }
    pub fn world_name(&self) -> Text {
        let whose = if self.world.is_some_and(|world| world <= 11) { "Brave itself" } else { "an extension" };
        let number = self.world.map_or("undefined".to_string(), |world| world.to_string());
        self.name.clone().unwrap_or_else(|| text![whose, " (world ", number, ")"])
    }
    /// A window of the browser itself, above all the one that shows this. The recorder leaves them out by their
    /// process, but Chromium can open one in a process that is recorded already.
    pub fn is_of_browser(&self) -> bool {
        let url = self.url.as_ref().map_or(&[][..], Text::bytes);
        ["chrome:", "chrome-untrusted:", "brave:", "devtools:"].iter().any(|one| url.starts_with(one.as_bytes()))
    }
}

/// The place of an event
#[derive(Clone, Debug, Default)]
pub enum Home {
    /// Nothing ran there.
    #[default]
    None,
    /// The record of its beginning was lost.
    Unknown,
    Known(Arc<Realm>),
}
impl Home {
    pub fn realm(&self) -> Option<&Arc<Realm>> {
        match self {
            Home::Known(realm) => Some(realm),
            _ => None,
        }
    }
}
impl From<Option<Arc<Realm>>> for Home {
    fn from(realm: Option<Arc<Realm>>) -> Home {
        realm.map_or(Home::Unknown, Home::Known)
    }
}
