//! The Board owner's profile: the display name and photo the app shows for the
//! user, kept by the server in `<home>/board/profile.json` so every client of it
//! shows the same one. Handles are untouched, so mentions keep working.
use super::engine::{BoardError, Caller, Engine};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

/// In UTF-16 units, as the browser's `maxLength` counts the app's field.
pub const MAX_NAME: usize = 80;
/// Decoded bytes. The app draws a 256px PNG, far below this.
pub const MAX_AVATAR: usize = 512 * 1024;
const PNG_URL: &str = "data:image/png;base64,";
const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";
const FILE: &str = "profile.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
}

impl Profile {
    /// Checks a profile a client sent: a name of at most 80 characters, and an
    /// avatar that is a PNG data URL of at most 512 KB once decoded.
    pub fn checked(name: &str, avatar: Option<&str>) -> Result<Self, BoardError> {
        let name = name.trim();
        if super::engine::length(name) > MAX_NAME {
            return Err(BoardError::bad(format!("name: at most {MAX_NAME} characters")));
        }
        if name.chars().any(char::is_control) {
            return Err(BoardError::bad("name: no control characters"));
        }
        let avatar = avatar.filter(|a| !a.is_empty()).map(|avatar| {
            let data = avatar
                .strip_prefix(PNG_URL)
                .ok_or_else(|| BoardError::bad("avatar: a data:image/png;base64 URL"))?;
            // Checked before decoding, so an oversized upload costs no allocation.
            if data.len() > MAX_AVATAR.div_ceil(3) * 4 {
                return Err(too_large());
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|_| BoardError::bad("avatar: not valid base64"))?;
            if bytes.len() > MAX_AVATAR {
                return Err(too_large());
            }
            if !bytes.starts_with(PNG_MAGIC) {
                return Err(BoardError::bad("avatar: not a PNG image"));
            }
            Ok(avatar.to_owned())
        });
        Ok(Profile { name: name.to_owned(), avatar: avatar.transpose()? })
    }

    /// Reads the saved profile. A missing or unreadable file is no profile, never a
    /// board that cannot open.
    pub(super) fn load(dir: &Path) -> Self {
        match std::fs::read(dir.join(FILE)) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
                eprintln!("[board] reading the owner's profile: {error}");
                Self::default()
            }),
            Err(_) => Self::default(),
        }
    }
}

fn too_large() -> BoardError {
    BoardError::new(413, "too_large", format!("avatar: at most {} KB", MAX_AVATAR / 1024))
}

impl Engine {
    /// The owner's saved profile, as Settings edits it.
    pub fn owner_profile(&self) -> Profile {
        self.profile.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Who the owner is on this board, as every client draws them: the handle
    /// mentions use, and the profile's name, or the login before one is set.
    pub fn owner_view(&self) -> Value {
        owner_view(&self.owner, &self.owner_profile())
    }

    /// Saves the owner's profile and tells every client. Only the owner acting
    /// directly may: a guest, an Atom or any other profile, or a token a proxy
    /// narrowed with `x-board-can`, is refused.
    pub fn set_owner_profile(&self, caller: &Caller, body: &Value) -> Result<Profile, BoardError> {
        if !caller.principal.owner || caller.profile.is_some() || caller.can.is_some() {
            return Err(BoardError::forbidden("only the board's owner can change the owner's profile"));
        }
        let name = body["name"].as_str().ok_or_else(|| BoardError::bad("name: a string"))?;
        let avatar = match &body["avatar"] {
            Value::Null => None,
            Value::String(a) => Some(a.as_str()),
            _ => return Err(BoardError::bad("avatar: a string or null")),
        };
        let profile = Profile::checked(name, avatar)?;
        let mut saved = self.profile.lock().unwrap_or_else(|e| e.into_inner());
        if *saved != profile {
            let bytes = serde_json::to_vec(&profile).map_err(|e| BoardError::new(500, "io", e.to_string()))?;
            crate::store::write_private_atomic(&self.dir.join(FILE), &bytes)
                .map_err(|e| BoardError::new(500, "io", format!("couldn't save the owner's profile: {e}")))?;
            *saved = profile.clone();
            drop(saved);
            self.changed([]);
        }
        Ok(profile)
    }
}

/// `owner` as the overview and the HTTP API carry it.
pub fn owner_view(owner: &super::access::Principal, profile: &Profile) -> Value {
    let name = if profile.name.is_empty() { &owner.name } else { &profile.name };
    json!({ "handle": owner.handle, "name": name, "avatar": profile.avatar })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::board::{access::Principal, scratch};
    use crate::sink::Sink;
    use std::sync::{Arc, Mutex};

    /// A PNG data URL of `size` bytes: the signature, then zeros.
    pub(crate) fn png(size: usize) -> String {
        let mut bytes = PNG_MAGIC.to_vec();
        bytes.resize(size, 0);
        format!("{PNG_URL}{}", base64::engine::general_purpose::STANDARD.encode(bytes))
    }

    #[test]
    fn the_owner_sets_a_profile_that_survives_a_restart_and_reaches_live_clients() {
        let board = scratch::open();
        let got = Arc::new(Mutex::new(Vec::new()));
        let captured = got.clone();
        board.engine.sink.set(Sink::new(move |event, payload| captured.lock().unwrap().push((event.to_owned(), payload)))).unwrap();
        assert_eq!(board.engine.owner_profile(), Profile::default());
        assert_eq!(board.engine.owner_view(), json!({ "handle": "ada", "name": "Ada", "avatar": null }));

        let avatar = png(1024);
        let saved = board.engine.set_owner_profile(&board.user(), &json!({ "name": "  Ada Byron  ", "avatar": avatar })).unwrap();
        assert_eq!(saved, Profile { name: "Ada Byron".into(), avatar: Some(avatar.clone()) });
        assert_eq!(board.engine.owner_view(), json!({ "handle": "ada", "name": "Ada Byron", "avatar": avatar }));
        assert_eq!(*got.lock().unwrap(), vec![(crate::board::CHANGED.to_owned(), json!({ "channels": [] }))]);

        // Saving the same profile again tells nobody.
        board.engine.set_owner_profile(&board.user(), &json!({ "name": "Ada Byron", "avatar": avatar })).unwrap();
        assert_eq!(got.lock().unwrap().len(), 1);

        let reopened = Engine::open(&board.dir, scratch::owner()).unwrap();
        assert_eq!(reopened.owner_profile(), saved);

        let cleared = board.engine.set_owner_profile(&board.user(), &json!({ "name": "", "avatar": null })).unwrap();
        assert_eq!(cleared, Profile::default());
        assert_eq!(board.engine.owner_view()["name"], "Ada");
        assert_eq!(Engine::open(&board.dir, scratch::owner()).unwrap().owner_profile(), Profile::default());
    }

    #[test]
    fn a_bad_name_or_avatar_is_refused_and_nothing_is_saved() {
        let board = scratch::open();
        let set = |body: Value| board.engine.set_owner_profile(&board.user(), &body).unwrap_err();
        let jpeg = format!("data:image/jpeg;base64,{}", base64::engine::general_purpose::STANDARD.encode(b"\xff\xd8\xff"));
        let gif_as_png = format!("{PNG_URL}{}", base64::engine::general_purpose::STANDARD.encode(b"GIF89a"));
        assert_eq!(set(json!({ "name": "Ada", "avatar": jpeg })).message, "avatar: a data:image/png;base64 URL");
        assert_eq!(set(json!({ "name": "Ada", "avatar": gif_as_png })).message, "avatar: not a PNG image");
        assert_eq!(set(json!({ "name": "Ada", "avatar": format!("{PNG_URL}not base64!") })).message, "avatar: not valid base64");
        assert_eq!(set(json!({ "name": "Ada", "avatar": "https://example.com/a.png" })).status, 400);
        assert_eq!(set(json!({ "name": "Ada", "avatar": 7 })).message, "avatar: a string or null");
        let large = set(json!({ "name": "Ada", "avatar": png(MAX_AVATAR + 1) }));
        assert_eq!((large.status, large.code.as_str()), (413, "too_large"));
        assert_eq!(set(json!({ "name": "a".repeat(MAX_NAME + 1), "avatar": null })).message, "name: at most 80 characters");
        assert_eq!(set(json!({ "name": "Ada\nByron", "avatar": null })).status, 400);
        assert_eq!(set(json!({ "avatar": null })).message, "name: a string");
        assert_eq!(board.engine.owner_profile(), Profile::default());
        assert!(!board.dir.join(FILE).exists());

        // The limits themselves pass, counted as the app's field counts them.
        let name = "é".repeat(MAX_NAME);
        let saved = board.engine.set_owner_profile(&board.user(), &json!({ "name": name, "avatar": png(MAX_AVATAR) })).unwrap();
        assert_eq!(saved.name, name);
        assert!(set(json!({ "name": "😀".repeat(MAX_NAME / 2 + 1), "avatar": null })).status == 400);
    }

    #[test]
    fn an_atom_a_guest_and_a_narrowed_token_cannot_set_it() {
        let board = scratch::open();
        let body = json!({ "name": "Mallory", "avatar": null });
        let atom = Caller::new(scratch::owner(), Some("buildie".into()));
        let guest = Caller::new(Principal::guest("Bea").unwrap(), None);
        let mut narrowed = board.user();
        narrowed.can = Some(crate::board::access::parse_can(&json!({ "*": "all" })).unwrap());
        for caller in [atom, guest, narrowed] {
            assert_eq!(board.engine.set_owner_profile(&caller, &body).unwrap_err().status, 403);
        }
        assert_eq!(board.engine.owner_profile(), Profile::default());
    }
}
