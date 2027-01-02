//! Whose each thing in a recording is, for the sites a person hides from agents. A script made by eval has no address,
//! and about:srcdoc or a blob does not always say one either, so the place itself is asked: its origin, its address,
//! and then the frame or worker that made it. Whatever can not be told for certain counts as hidden.

use super::address::{covers, site_inside};
use super::format::Kind;
use super::ordered::Ordered;
use super::realm::{Home, Realm};
use super::text::Text;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Site {
    Named(Arc<str>),
    /// Nothing says whose it is.
    NobodyKnown,
    /// In the place of a request of which no record says who asked
    NoAsker,
    /// Of a private window. Agents never see that, whatever the person chose.
    Private,
    /// A request or a cookie that says itself that it is of a private window
    SentInPrivate,
}
pub type Place = Arc<[Site]>;

fn both<'a>(places: impl IntoIterator<Item = &'a Place>) -> Place {
    let (mut all, mut seen) = (Vec::new(), HashSet::new());
    for site in places.into_iter().flat_map(|place| place.iter()) {
        if seen.insert(site) {
            all.push(site.clone());
        }
    }
    all.into()
}

/// What may not be told
#[derive(Default)]
pub struct Hidden {
    sites: Vec<String>,
    private: bool,
    /// The same few addresses come with every event.
    known: HashMap<Text, Place>,
    verdicts: HashMap<usize, (Place, bool)>,
    /// Addresses whose name of a host is not read here. They count as hidden while a site is.
    unread: HashSet<Text>,
}
// The pointers only name places, which are kept beside them.
const MOST: usize = 2000;
impl Hidden {
    pub fn new(sites: &[String], private: bool) -> Hidden {
        Hidden { sites: sites.to_vec(), private, ..Hidden::default() }
    }
    pub fn is_empty(&self) -> bool {
        self.sites.is_empty() && !self.private
    }
    /// Whether a site is hidden, and not only private windows. Then what nobody knows the site of is out as well.
    pub fn has_sites(&self) -> bool {
        !self.sites.is_empty()
    }
    pub fn has_private(&self) -> bool {
        self.private
    }
    /// How many addresses are left out because their site is not read here
    pub fn unread(&self) -> usize {
        if self.has_sites() {
            self.unread.len()
        } else {
            0
        }
    }
    /// The site an address names
    pub fn site_of(&mut self, url: Option<&Text>) -> Place {
        let Some(url) = url.filter(|url| !url.is_empty()) else { return Arc::new([]) };
        if let Some(known) = self.known.get(url) {
            return known.clone();
        }
        let place: Place = match site_inside(url) {
            Ok(None) => Arc::new([]),
            Ok(Some(site)) => Arc::new([Site::Named(site.into())]),
            Err(_) => {
                self.unread.insert(url.clone());
                Arc::new([Site::NobodyKnown])
            }
        };
        if self.known.len() > MOST {
            self.known.clear();
        }
        self.known.insert(url.clone(), place.clone());
        place
    }
    /// The one decision: whether nothing of this place may be told
    pub fn is_out(&mut self, place: &Place) -> bool {
        if place.is_empty() || self.is_empty() {
            return false;
        }
        if let Some((_, verdict)) = self.verdicts.get(&(place.as_ptr() as usize)) {
            return *verdict;
        }
        let verdict = place.iter().any(|site| match site {
            Site::Private | Site::SentInPrivate => self.private,
            Site::NobodyKnown | Site::NoAsker => self.has_sites(),
            Site::Named(site) => covers(&self.sites, site),
        });
        if self.verdicts.len() > MOST {
            self.verdicts.clear();
        }
        self.verdicts.insert(place.as_ptr() as usize, (place.clone(), verdict));
        verdict
    }
    pub fn hides(&mut self, url: Option<&Text>) -> bool {
        let place = self.site_of(url);
        self.is_out(&place)
    }
}

/// An address alone says nothing of whose a place is, such as about:srcdoc.
fn says_nothing(url: &[u8]) -> bool {
    let begins = |word: &str| url.get(..word.len()).is_some_and(|start| start.eq_ignore_ascii_case(word.as_bytes()));
    url.is_empty() || ["blob:", "data:", "about:"].iter().any(|word| begins(word))
}

struct Known {
    own: Place,
    /// The outermost frame around an inner one
    top: Option<Text>,
    time: f64,
    is_deep: bool,
    /// What was around it when somebody asked last, and the place with that
    last: Option<(Place, Place, Place)>,
}
/// A frame is of its own site and of every page around it: what runs in it can read their addresses, and what it did
/// was done in them. Records of two processes can come in the other order, so what is around is looked up when somebody
/// asks, and `ahead` takes the pages that are read already but not told yet.
pub struct RealmPlaces {
    /// By number of the realm
    places: HashMap<usize, Known>,
    /// Process and path -> outermost frame -> realm
    by_path: HashMap<(u32, Text), Ordered<Option<Text>, Arc<Realm>>>,
    /// Process and frame -> the document that is there
    by_frame: HashMap<(u32, Text), Arc<Realm>>,
    /// Outermost frame -> all sites that ever were in it
    in_page: HashMap<Text, Place>,
    /// Outermost frame -> the documents that were in it, by time
    outermost: HashMap<Text, Vec<(f64, Place)>>,
    /// Those that `ahead` has taken
    known: HashSet<usize>,
    /// Processes of private windows. All pages of a process are of one profile.
    privately: HashSet<u32>,
    /// Frames in a page whose own site is known
    inner: Vec<usize>,
    /// Of the others, those of which nothing says whose they are
    unknown: usize,
    nothing: Place,
    nobody: Place,
    private: Place,
    private_nobody: Place,
}
impl Default for RealmPlaces {
    fn default() -> Self {
        RealmPlaces {
            places: HashMap::new(),
            by_path: HashMap::new(),
            by_frame: HashMap::new(),
            in_page: HashMap::new(),
            outermost: HashMap::new(),
            known: HashSet::new(),
            privately: HashSet::new(),
            inner: Vec::new(),
            unknown: 0,
            nothing: Arc::new([]),
            nobody: Arc::new([Site::NobodyKnown]),
            private: Arc::new([Site::Private]),
            private_nobody: Arc::new([Site::NobodyKnown, Site::Private]),
        }
    }
}
impl RealmPlaces {
    /// Frames and workers of which nothing says whose they are
    pub fn unknown(&self) -> usize {
        let around = self
            .inner
            .iter()
            .filter_map(|id| self.places.get(id))
            .filter(|known| known.top.as_ref().is_some_and(|top| *self.around(top, known.time) == self.nobody));
        self.unknown + around.count()
    }
    fn own_place(&self, hidden: &mut Hidden, realm: &Realm) -> Option<Place> {
        let places = [hidden.site_of(realm.origin.as_ref()), hidden.site_of(realm.url.as_ref())];
        let known = match &places {
            [origin, url] if url.is_empty() || url == origin => origin.clone(),
            [origin, url] if origin.is_empty() => url.clone(),
            _ => both(&places),
        };
        let url = realm.url.as_ref().map_or(&[][..], Text::bytes);
        (!known.is_empty() || !says_nothing(url)).then_some(known)
    }
    fn with_window(&self, place: Place, realm: &Realm) -> Place {
        if realm.is_private {
            both([&place, &self.private])
        } else {
            place
        }
    }
    fn add_to_page(&mut self, top: &Text, own: &Place) {
        let place = match self.in_page.get(top) {
            Some(known) if own.iter().all(|site| known.contains(site)) => return,
            Some(known) => both([known, own]),
            None => own.clone(),
        };
        self.in_page.insert(top.clone(), place);
    }
    /// The document of a page or frame, before anybody asks whose something is that ran at that time
    pub fn ahead(&mut self, hidden: &mut Hidden, realm: &Realm, time: f64) {
        let (Some(frame), Some(top)) = (&realm.frame, realm.top()) else { return };
        if realm.world.is_some() || !self.known.insert(realm.id) {
            return;
        }
        let own = self.own_place(hidden, realm);
        if let Some(own) = &own {
            let own = self.with_window(own.clone(), realm);
            self.add_to_page(top, &own);
        }
        if frame != top {
            return;
        }
        // An empty document is around nothing yet: the page that a frame is in is still to come, or was never seen.
        let own = self.with_window(own.unwrap_or_else(|| self.nobody.clone()), realm);
        let documents = self.outermost.entry(top.clone()).or_default();
        documents.insert(documents.partition_point(|(other, _)| *other <= time), (time, own));
    }
    /// Each StreamBegin and RealmBegin. The first is there also when the second was lost.
    pub fn began(&mut self, kind: Kind, process: u32, flags: Option<u64>) {
        let is_private = match flags {
            // Of another type than the engine writes: then nobody can say that it is not private.
            None => true,
            Some(flags) => flags & if kind == Kind::StreamBegin { 2 } else { 1 } > 0,
        };
        if is_private {
            self.privately.insert(process);
        }
    }
    pub fn is_private(&self, process: u32) -> bool {
        self.privately.contains(&process)
    }
    /// A realm, and when it began. The one that made a place is always told before it.
    pub fn add(&mut self, hidden: &mut Hidden, process: u32, realm: &Arc<Realm>, time: f64) {
        self.ahead(hidden, realm, time);
        let own = self.own_of(hidden, process, realm);
        let own = self.with_window(own, realm);
        let inner = realm.top().filter(|top| realm.frame.as_ref().is_some_and(|frame| frame != *top)).cloned();
        let parts = realm.path.as_ref().map_or(1, |path| path.bytes().iter().filter(|byte| **byte == b'/').count() + 1);
        let (is_unknown, is_inner) = (own.contains(&Site::NobodyKnown), inner.is_some());
        let known = Known { own: own.clone(), top: inner, time, is_deep: is_inner && parts != 2, last: None };
        self.places.insert(realm.id, known);
        if realm.world.is_some() {
            return;
        }
        self.unknown += usize::from(is_unknown);
        if is_inner && !is_unknown {
            self.inner.push(realm.id);
        }
        if let (Some(frame), Some(top)) = (&realm.frame, realm.top()) {
            self.by_frame.insert((process, frame.clone()), realm.clone());
            self.add_to_page(top, &own);
        }
        if let Some(path) = realm.path.as_ref().filter(|path| !path.is_empty()) {
            self.by_path.entry((process, path.clone())).or_default().set(realm.top.clone(), realm.clone());
        }
    }
    fn own_of(&mut self, hidden: &mut Hidden, process: u32, realm: &Realm) -> Place {
        let own = self.own_place(hidden, realm);
        // Code of an extension or of the browser reads the document of the frame it is in.
        let frame = realm.frame.clone().unwrap_or_default();
        let inside = realm.world.and_then(|_| self.by_frame.get(&(process, frame)).cloned());
        if let Some(inside) = inside {
            let around = self.of(&Home::Known(inside), None);
            return own.map_or(around.clone(), |own| both([&own, &around]));
        }
        match own {
            Some(own) => own,
            None if realm.frame.is_some() && realm.frame == realm.top => self.nothing.clone(),
            None => self.makers_of(process, realm),
        }
    }
    fn makers_of(&mut self, process: u32, realm: &Realm) -> Place {
        let path = realm.path.clone().unwrap_or_default();
        // Without its last part. One that ends with a slash has none.
        let parent = match path.bytes() {
            [.., b'/'] => path.clone(),
            bytes => Text::utf8(&bytes[..bytes.iter().rposition(|byte| *byte == b'/').unwrap_or(0)]),
        };
        let makers = self.by_path.get(&(process, parent));
        let said: Vec<Arc<Realm>> = match makers.and_then(|all| all.get(&realm.top)) {
            Some(maker) => vec![maker.clone()],
            // A worker does not say in which page its path is.
            None if realm.frame.is_none() => {
                makers.into_iter().flat_map(|all| all.iter().map(|one| one.1.clone())).collect()
            }
            None => Vec::new(),
        };
        let places: Vec<Place> = said.into_iter().map(|maker| self.of(&Home::Known(maker), None)).collect();
        if places.is_empty() {
            self.nobody.clone()
        } else {
            both(&places)
        }
    }
    /// The document around it at that time, or the first one when its record is the later one
    fn around(&self, top: &Text, time: f64) -> &Place {
        let documents = self.outermost.get(top).map_or(&[][..], Vec::as_slice);
        let at = documents.partition_point(|(other, _)| *other <= time);
        documents.get(at.saturating_sub(1)).map_or(&self.nobody, |(_, own)| own)
    }
    /// Of a realm that no record began, nobody knows whose it is. Without a realm nothing ran there.
    pub fn of(&mut self, home: &Home, process: Option<u32>) -> Place {
        let is_in = process.is_some_and(|process| self.is_private(process));
        let realm = match home {
            Home::None => return if is_in { self.private.clone() } else { self.nothing.clone() },
            Home::Known(realm) if self.places.contains_key(&realm.id) => realm,
            _ => return if is_in { self.private_nobody.clone() } else { self.nobody.clone() },
        };
        let Some(known) = self.places.get(&realm.id) else { return self.nobody.clone() };
        let Known { own, top, time, is_deep, last } = known;
        let Some(top) = top else { return own.clone() };
        let around = self.around(top, *time).clone();
        // A path does not say for certain which frame is the one around, because they are counted in each process.
        let between = self.in_page.get(top).filter(|_| *is_deep).unwrap_or(&self.nothing).clone();
        if let Some((a, b, place)) = last {
            if Arc::ptr_eq(a, &around) && Arc::ptr_eq(b, &between) {
                return place.clone();
            }
        }
        let named: Place = between.iter().filter(|site| **site != Site::NobodyKnown).cloned().collect();
        let place = both([own, &around, &named]);
        if let Some(known) = self.places.get_mut(&realm.id) {
            known.last = Some((around, between, place.clone()));
        }
        place
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn realm(id: usize, url: &str, frame: &str, top: &str, path: &str) -> Arc<Realm> {
        let some = |text: &str| Some(Text::from(text)).filter(|text| !text.is_empty());
        let (url, frame, top, path) = (some(url), some(frame), some(top), some(path));
        Arc::new(Realm { id, url, frame, top, path, ..Realm::default() })
    }
    fn is_out(hidden: &mut Hidden, places: &mut RealmPlaces, realm: &Arc<Realm>) -> bool {
        let place = places.of(&Home::Known(realm.clone()), Some(1));
        hidden.is_out(&place)
    }
    #[test]
    fn what_is_in_a_hidden_page_or_made_by_one_is_out() {
        let mut hidden = Hidden::new(&["bank.example".into()], true);
        let mut places = RealmPlaces::default();
        let page = realm(1, "https://www.bank.example/", "A", "A", "0");
        let frame = realm(2, "https://ads.example/", "B", "A", "0/0");
        let empty = realm(3, "about:srcdoc", "C", "C2", "0/1");
        let worker = realm(4, "blob:null/1", "", "", "0/0/w1");
        let other = realm(5, "https://shop.example/", "D", "D", "1");
        // The frame comes before the page around it.
        for one in [&frame, &page, &empty, &worker, &other] {
            places.add(&mut hidden, 1, one, if one.id == 2 { 5.0 } else { 9.0 });
        }
        let all = [&page, &frame, &empty, &worker, &other];
        let out: Vec<bool> = all.map(|one| is_out(&mut hidden, &mut places, one)).into();
        assert_eq!(out, [true, true, true, true, false]);
        assert_eq!(places.unknown(), 1);
        let unknown = places.of(&Home::Unknown, Some(1));
        assert!(hidden.is_out(&unknown));
    }
    #[test]
    fn a_private_window_is_out_also_when_its_mark_can_not_be_read() {
        let mut hidden = Hidden::new(&[], true);
        let mut places = RealmPlaces::default();
        places.began(Kind::StreamBegin, 1, Some(2));
        places.began(Kind::RealmBegin, 2, None);
        places.began(Kind::StreamBegin, 3, Some(1));
        for (process, expected) in [(1, true), (2, true), (3, false)] {
            let place = places.of(&Home::None, Some(process));
            assert_eq!(hidden.is_out(&place), expected);
        }
    }
    #[test]
    fn an_address_nobody_can_read_here_is_out_while_a_site_is_hidden() {
        let url = Text::from("https://bänk.example/");
        let mut hidden = Hidden::new(&["bank.example".into()], true);
        assert!(hidden.hides(Some(&url)) && hidden.unread() == 1);
        assert!(!Hidden::new(&[], true).hides(Some(&url)));
    }
}
