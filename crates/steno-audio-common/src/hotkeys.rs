//! Global shortcuts the sidecar watches (`hotkeys` command, `docs/contracts.md` §2): a double
//! press of one modifier, written `"Alt+Alt"`. Any other form stays with the app and is skipped
//! here. The module has no dependency on the core: it parses the wire text itself.

use std::collections::BTreeSet;

/// A modifier key. Left and right are the same modifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Mod {
    Ctrl,
    Alt,
    Shift,
    Cmd,
    Fn,
}

impl Mod {
    /// The modifier a name stands for, case ignored (`ctrl`/`control`, `alt`/`option`/`opt`,
    /// `shift`, `cmd`/`command`/`meta`/`super`, `fn`).
    pub fn from_name(name: &str) -> Option<Mod> {
        match name.trim().to_lowercase().as_str() {
            "ctrl" | "control" => Some(Mod::Ctrl),
            "alt" | "option" | "opt" => Some(Mod::Alt),
            "shift" => Some(Mod::Shift),
            "cmd" | "command" | "meta" | "super" => Some(Mod::Cmd),
            "fn" => Some(Mod::Fn),
            _ => None,
        }
    }
}

/// A double-press binding: the parsed form of `{"id":"aside","keys":"Alt+Alt","hold":true}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HotkeyBinding {
    pub id: String,
    pub modifier: Mod,
    /// The shortcut is active while the second press is held.
    pub hold: bool,
}

impl HotkeyBinding {
    /// `None` when `id` is empty or `keys` is not exactly two parts naming the same modifier.
    pub fn parse(id: &str, keys: &str, hold: bool) -> Option<HotkeyBinding> {
        let id = id.trim();
        if id.is_empty() {
            return None;
        }
        let mut parts = keys.split('+');
        let (first, second) = (parts.next()?, parts.next()?);
        if parts.next().is_some() {
            return None;
        }
        let modifier = Mod::from_name(first)?;
        (Mod::from_name(second)? == modifier).then(|| HotkeyBinding { id: id.to_string(), modifier, hold })
    }
}

/// The bindings a Linux or Windows sidecar can watch: `Fn` exists on the Mac keyboard only, so a
/// binding on it is dropped and logged (R4).
pub fn supported(bindings: Vec<HotkeyBinding>) -> Vec<HotkeyBinding> {
    bindings
        .into_iter()
        .filter(|b| {
            let ok = b.modifier != Mod::Fn;
            if !ok {
                crate::log::info(&format!("hotkey {} skipped: Fn", b.id));
            }
            ok
        })
        .collect()
}

/// A key event the sidecar feeds to the [`Matcher`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyInput {
    /// A modifier went down (auto-repeat included).
    Down(Mod),
    /// A modifier went up.
    Up(Mod),
    /// Any non-modifier key went down.
    Other,
}

/// Two presses count when the second comes within this many milliseconds of the first press.
pub const DOUBLE_PRESS_MS: u64 = 400;

/// Decides when a sequence of key events is a double press of one modifier. Pure: no clock, no
/// I/O; the time of each event comes in as `at_ms`. The same rules, line for line, are in the
/// macOS sidecar, and both are tested on `fixtures/protocol/hotkey-sequences.json`.
#[derive(Debug, Clone)]
pub struct Matcher {
    bindings: Vec<HotkeyBinding>,
    down: BTreeSet<Mod>,
    /// Since `down` was last empty, one modifier went down and no other key.
    clean: bool,
    /// The current lone press and its time.
    pending: Option<(Mod, u64)>,
    /// The last finished clean tap, timed from its press.
    last_tap: Option<(Mod, u64)>,
    /// Indexes into `bindings` of the hold bindings that are active.
    active: Vec<usize>,
}

impl Matcher {
    pub fn new(bindings: Vec<HotkeyBinding>) -> Matcher {
        Matcher { bindings, down: BTreeSet::new(), clean: false, pending: None, last_tap: None, active: Vec::new() }
    }

    /// Feeds one key event; returns the (id, pressed) events it produces, in order.
    pub fn feed(&mut self, input: KeyInput, at_ms: u64) -> Vec<(String, bool)> {
        let mut out = Vec::new();
        match input {
            KeyInput::Down(m) => {
                if self.down.contains(&m) {
                    return out;
                }
                if self.down.is_empty() {
                    self.down.insert(m);
                    self.clean = true;
                    match self.last_tap {
                        Some((tapped, t0)) if tapped == m && at_ms.saturating_sub(t0) <= DOUBLE_PRESS_MS => {
                            self.fire(m, &mut out);
                            self.last_tap = None;
                            self.pending = None;
                            self.clean = false;
                        }
                        _ => self.pending = Some((m, at_ms)),
                    }
                } else {
                    self.down.insert(m);
                    self.clean = false;
                    self.pending = None;
                    self.last_tap = None;
                    self.release_active(None, &mut out);
                }
            }
            KeyInput::Up(m) => {
                if !self.down.remove(&m) {
                    return out;
                }
                self.release_active(Some(m), &mut out);
                match self.pending {
                    Some((p, t)) if self.down.is_empty() && self.clean && p == m => {
                        self.last_tap = Some((p, t));
                        self.pending = None;
                    }
                    _ => self.pending = None,
                }
            }
            KeyInput::Other => {
                self.clean = false;
                self.pending = None;
                self.last_tap = None;
                self.release_active(None, &mut out);
            }
        }
        out
    }

    /// Ends every hold hotkey still active and forgets all state (the sidecar stops or restarts).
    pub fn release_all(&mut self) -> Vec<(String, bool)> {
        let mut out = Vec::new();
        self.release_active(None, &mut out);
        self.down.clear();
        self.clean = false;
        self.pending = None;
        self.last_tap = None;
        out
    }

    fn fire(&mut self, m: Mod, out: &mut Vec<(String, bool)>) {
        for (i, b) in self.bindings.iter().enumerate() {
            if b.modifier != m {
                continue;
            }
            out.push((b.id.clone(), true));
            if b.hold {
                self.active.push(i);
            } else {
                out.push((b.id.clone(), false));
            }
        }
    }

    /// Releases the active holds bound to `only`, or all of them when it is `None`.
    fn release_active(&mut self, only: Option<Mod>, out: &mut Vec<(String, bool)>) {
        let bindings = &self.bindings;
        self.active.retain(|&i| {
            if only.is_none_or(|m| bindings[i].modifier == m) {
                out.push((bindings[i].id.clone(), false));
                false
            } else {
                true
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_double_press_of_one_modifier_parses() {
        let b = HotkeyBinding::parse("aside", "Alt+Alt", true).unwrap();
        assert_eq!(b, HotkeyBinding { id: "aside".into(), modifier: Mod::Alt, hold: true });
        assert_eq!(HotkeyBinding::parse("mark", "shift+shift", false).unwrap().modifier, Mod::Shift);
        assert_eq!(HotkeyBinding::parse("mark", "Fn+Fn", false).unwrap().modifier, Mod::Fn);
        assert_eq!(HotkeyBinding::parse("mark", "Option+opt", false).unwrap().modifier, Mod::Alt);
        assert_eq!(HotkeyBinding::parse("mark", "Command+Super", false).unwrap().modifier, Mod::Cmd);
        assert_eq!(HotkeyBinding::parse("mark", "Control+CTRL", false).unwrap().modifier, Mod::Ctrl);
    }

    #[test]
    fn any_other_form_is_refused() {
        for keys in ["Ctrl+Alt+S", "Ctrl+Alt", "S", "", "Alt", "Alt+Alt+Alt", "A+A", "Alt+", "+Alt"] {
            assert_eq!(HotkeyBinding::parse("aside", keys, false), None, "{keys:?}");
        }
    }

    #[test]
    fn the_id_is_trimmed_and_cannot_be_empty() {
        assert_eq!(HotkeyBinding::parse("  aside ", "Alt+Alt", false).unwrap().id, "aside");
        assert_eq!(HotkeyBinding::parse("  ", "Alt+Alt", false), None);
    }

    fn text<'a>(v: &'a serde_json::Value, key: &str) -> &'a str {
        v[key].as_str().unwrap_or_default()
    }

    fn mod_of(name: &str) -> Mod {
        Mod::from_name(name).unwrap_or_else(|| panic!("unknown modifier {name:?} in the fixture"))
    }

    #[test]
    fn sequences_match_the_shared_fixture() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/protocol/hotkey-sequences.json");
        let raw = std::fs::read_to_string(path).unwrap();
        let cases: Vec<serde_json::Value> = serde_json::from_str(&raw).unwrap();
        assert!(cases.len() >= 15);
        for case in &cases {
            let name = text(case, "name");
            let list = |key: &str| case[key].as_array().cloned().unwrap_or_default();
            let bindings = list("bindings")
                .iter()
                .map(|b| {
                    HotkeyBinding::parse(text(b, "id"), text(b, "keys"), b["hold"].as_bool().unwrap_or(false))
                        .unwrap_or_else(|| panic!("{}: bad binding {b}", name))
                })
                .collect();
            let mut matcher = Matcher::new(bindings);
            let mut got: Vec<(u64, String, String)> = Vec::new();
            for input in &list("inputs") {
                let at = input["t"].as_u64().unwrap();
                let key = if let Some(m) = input["down"].as_str() {
                    KeyInput::Down(mod_of(m))
                } else if let Some(m) = input["up"].as_str() {
                    KeyInput::Up(mod_of(m))
                } else {
                    assert_eq!(input["other"], true, "{}: bad input {input}", name);
                    KeyInput::Other
                };
                for (id, pressed) in matcher.feed(key, at) {
                    let state = if pressed { "pressed" } else { "released" };
                    got.push((at, id, state.to_string()));
                }
            }
            let want: Vec<(u64, String, String)> = list("expect")
                .iter()
                .map(|e| (e["t"].as_u64().unwrap(), text(e, "id").to_string(), text(e, "state").to_string()))
                .collect();
            assert_eq!(got, want, "case {}", name);
        }
    }

    #[test]
    fn fn_bindings_are_skipped() {
        let all = vec![
            HotkeyBinding::parse("mark", "Fn+Fn", false).unwrap(),
            HotkeyBinding::parse("aside", "Alt+Alt", true).unwrap(),
            HotkeyBinding::parse("toggle", "Shift+Shift", false).unwrap(),
        ];
        let kept: Vec<String> = supported(all).into_iter().map(|b| b.id).collect();
        assert_eq!(kept, vec!["aside", "toggle"]);
    }

    #[test]
    fn release_all_ends_a_held_hotkey() {
        let binding = HotkeyBinding::parse("aside", "Alt+Alt", true).unwrap();
        let mut m = Matcher::new(vec![binding]);
        m.feed(KeyInput::Down(Mod::Alt), 0);
        m.feed(KeyInput::Up(Mod::Alt), 50);
        assert_eq!(m.feed(KeyInput::Down(Mod::Alt), 100), vec![("aside".to_string(), true)]);
        assert_eq!(m.release_all(), vec![("aside".to_string(), false)]);
        assert_eq!(m.release_all(), vec![]);
        assert_eq!(m.feed(KeyInput::Up(Mod::Alt), 200), vec![]);
    }
}
