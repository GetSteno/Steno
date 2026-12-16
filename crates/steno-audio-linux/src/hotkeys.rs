//! Double-press shortcuts (`hotkeys` command, `docs/contracts.md` §2) on X11: a worker thread
//! listens to XInput2 raw key events, which are delivered to every client whichever window has
//! the focus and without grabbing anything (a key is never swallowed). Wayland sessions without
//! XWayland have no X server, so nothing is watched there.
//!
//! Privacy: key codes and keysyms stay in this module. Only the binding ids leave it, and the
//! log holds nothing but `hotkey <id> pressed`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use x11rb::connection::Connection;
use x11rb::protocol::Event;
use x11rb::protocol::xinput::{self, ConnectionExt as _, XIEventMask};
use x11rb::protocol::xproto::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

use steno_audio_common::hotkeys::{HotkeyBinding, KeyInput, Matcher, Mod};
use steno_audio_common::log;
use steno_audio_common::protocol::Outgoing;

/// `XIAllMasterDevices`: the virtual core devices, whatever physical keyboard is used.
const ALL_MASTER_DEVICES: xinput::DeviceId = 1;
/// Wait before looking for an X server again (none yet, or its connection broke).
const RETRY: Duration = Duration::from_secs(10);

/// The X keysyms of the modifier keys, side-agnostic. `0xffe7/0xffe8` (Meta) count as Alt.
pub(crate) fn modifier_for_keysym(keysym: u32) -> Option<Mod> {
    match keysym {
        0xffe1 | 0xffe2 => Some(Mod::Shift),
        0xffe3 | 0xffe4 => Some(Mod::Ctrl),
        0xffe7..=0xffea => Some(Mod::Alt),
        0xffeb | 0xffec => Some(Mod::Cmd),
        _ => None,
    }
}

/// Turns raw key events into [`KeyInput`]s: left and right modifiers are one modifier (down while
/// either side is down), and the auto-repeat of a key already down is ignored (R7).
#[derive(Default)]
struct KeyTracker {
    modifiers: HashMap<u8, Mod>,
    down: HashSet<u8>,
    counts: BTreeMap<Mod, u32>,
}

impl KeyTracker {
    /// Replaces the keycode → modifier map (the keyboard layout changed). Returns the modifiers
    /// that were down: the caller releases them in the matcher, which would keep them down.
    fn set_map(&mut self, modifiers: HashMap<u8, Mod>) -> Vec<Mod> {
        let held = self.counts.iter().filter(|&(_, &n)| n > 0).map(|(&m, _)| m).collect();
        self.modifiers = modifiers;
        self.down.clear();
        self.counts.clear();
        held
    }

    fn input(&mut self, keycode: u8, pressed: bool) -> Option<KeyInput> {
        let modifier = self.modifiers.get(&keycode).copied();
        if pressed {
            if !self.down.insert(keycode) {
                return None;
            }
            let Some(m) = modifier else { return Some(KeyInput::Other) };
            let n = self.counts.entry(m).or_insert(0);
            *n += 1;
            (*n == 1).then_some(KeyInput::Down(m))
        } else {
            if !self.down.remove(&keycode) {
                return None;
            }
            let m = modifier?;
            let n = self.counts.entry(m).or_insert(1);
            *n = n.saturating_sub(1);
            (*n == 0).then_some(KeyInput::Up(m))
        }
    }
}

/// The matcher, shared by `update` and the worker. Locks are held for a few instructions only.
type Shared = Arc<Mutex<Matcher>>;

fn lock(m: &Shared) -> MutexGuard<'_, Matcher> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// A Wayland session: XWayland may be there (`DISPLAY` set) but it sees keys only while an X11
/// window has the focus, so nothing is watched. Takes the values of `WAYLAND_DISPLAY` and
/// `XDG_SESSION_TYPE`.
fn wayland_session(wayland_display: Option<&str>, session_type: Option<&str>) -> bool {
    wayland_display.is_some_and(|d| !d.is_empty()) || session_type.is_some_and(|t| t.eq_ignore_ascii_case("wayland"))
}

/// XInput 2.1 and later deliver raw events whatever the grabs (a window manager grabs the keyboard
/// during Alt+Tab); 2.0 sends them to the grabbing client only.
fn raw_events_supported(major: u16, minor: u16) -> bool {
    major > 2 || (major == 2 && minor >= 1)
}

/// Why nothing is watched.
enum Unavailable {
    Wayland,
    NoServer,
    NoXInput,
}

impl Unavailable {
    fn text(&self) -> &'static str {
        match self {
            Unavailable::Wayland => "hotkeys unavailable: Wayland session",
            Unavailable::NoServer => "hotkeys unavailable: no X server",
            Unavailable::NoXInput => "hotkeys unavailable: XInput 2.1 missing",
        }
    }
}

/// Emits events while the caller still holds the matcher lock, so a `pressed` can never be sent
/// after the `released` of a later `update` (lock order: matcher, then stdout).
fn emit(events: Vec<(String, bool)>) {
    for (id, pressed) in events {
        if pressed {
            log::info(&format!("hotkey {id} pressed"));
        }
        log::send(&Outgoing::Hotkey { id, pressed });
    }
}

/// Watches the double-press shortcuts. The worker thread lives as long as the process.
pub(crate) struct Hotkeys {
    matcher: Shared,
}

impl Hotkeys {
    pub(crate) fn start() -> Hotkeys {
        let matcher: Shared = Arc::new(Mutex::new(Matcher::new(vec![])));
        let worker = matcher.clone();
        let spawned = std::thread::Builder::new().name("hotkeys".into()).spawn(move || run(&worker));
        if let Err(e) = spawned {
            log::warn(&format!("hotkeys unavailable: {e}"));
        }
        Hotkeys { matcher }
    }

    /// Replaces the bindings. A hold hotkey still held is released first (never stuck on).
    pub(crate) fn update(&self, bindings: Vec<HotkeyBinding>) {
        let mut matcher = lock(&self.matcher);
        emit(matcher.release_all());
        *matcher = Matcher::new(bindings);
    }
}

fn run(matcher: &Shared) {
    let mut reported = false;
    loop {
        if let Err(why) = watch(matcher)
            && !reported
        {
            reported = true;
            log::info(why.text());
        }
        // The connection is gone: let go of any hold, then look for the server again.
        emit(lock(matcher).release_all());
        std::thread::sleep(RETRY);
    }
}

/// The server refused the XInput request: it has no XInput2.
fn no_xinput<E>(_: E) -> Unavailable {
    Unavailable::NoXInput
}

/// The reason of a failed X call is not worth keeping.
fn lost<E>(_: E) -> Unavailable {
    Unavailable::NoServer
}

/// Connects and feeds the matcher until the connection breaks. Always returns `Err`: the reason
/// nothing is (or no longer) watched.
fn watch(matcher: &Shared) -> Result<(), Unavailable> {
    let env = |name| std::env::var(name).ok();
    if wayland_session(env("WAYLAND_DISPLAY").as_deref(), env("XDG_SESSION_TYPE").as_deref()) {
        return Err(Unavailable::Wayland);
    }
    std::env::var_os("DISPLAY").ok_or(Unavailable::NoServer)?;
    let (conn, screen) = x11rb::connect(None).map_err(lost)?;
    let root = conn.setup().roots.get(screen).ok_or(Unavailable::NoServer)?.root;
    // Ask for 2.2: the server answers with the version it supports.
    let version = conn.xinput_xi_query_version(2, 2).map_err(lost)?.reply().map_err(no_xinput)?;
    if !raw_events_supported(version.major_version, version.minor_version) {
        return Err(Unavailable::NoXInput);
    }
    let mask = XIEventMask::RAW_KEY_PRESS | XIEventMask::RAW_KEY_RELEASE;
    conn.xinput_xi_select_events(root, &[xinput::EventMask { deviceid: ALL_MASTER_DEVICES, mask: vec![mask] }])
        .map_err(lost)?
        .check()
        .map_err(lost)?;

    let mut tracker = KeyTracker::default();
    let _ = tracker.set_map(keyboard_map(&conn).map_err(lost)?);
    let origin = Instant::now();
    loop {
        let (keycode, pressed) = match conn.wait_for_event().map_err(lost)? {
            Event::XinputRawKeyPress(e) => (e.detail, true),
            Event::XinputRawKeyRelease(e) => (e.detail, false),
            Event::MappingNotify(_) => {
                let held = tracker.set_map(keyboard_map(&conn).map_err(lost)?);
                let at_ms = elapsed_ms(origin);
                let mut matcher = lock(matcher);
                for m in held {
                    emit(matcher.feed(KeyInput::Up(m), at_ms));
                }
                continue;
            }
            _ => continue,
        };
        let Ok(keycode) = u8::try_from(keycode) else { continue };
        let Some(input) = tracker.input(keycode, pressed) else { continue };
        let mut matcher = lock(matcher);
        emit(matcher.feed(input, elapsed_ms(origin)));
    }
}

fn elapsed_ms(origin: Instant) -> u64 {
    u64::try_from(origin.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// Which keycodes are modifiers, from the server's keyboard mapping.
fn keyboard_map(conn: &RustConnection) -> Result<HashMap<u8, Mod>, x11rb::errors::ReplyError> {
    let setup = conn.setup();
    let (min, max) = (setup.min_keycode, setup.max_keycode);
    let reply = conn.get_keyboard_mapping(min, max - min + 1)?.reply()?;
    let per_code = usize::from(reply.keysyms_per_keycode).max(1);
    let mut map = HashMap::new();
    for (i, syms) in reply.keysyms.chunks(per_code).enumerate() {
        let Ok(offset) = u8::try_from(i) else { break };
        if let Some(m) = syms.iter().find_map(|&s| modifier_for_keysym(s)) {
            map.insert(min.saturating_add(offset), m);
        }
    }
    Ok(map)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keysym_mapping() {
        for (sym, want) in [
            (0xffe1, Mod::Shift),
            (0xffe2, Mod::Shift),
            (0xffe3, Mod::Ctrl),
            (0xffe4, Mod::Ctrl),
            (0xffe9, Mod::Alt),
            (0xffea, Mod::Alt),
            (0xffe7, Mod::Alt),
            (0xffe8, Mod::Alt),
            (0xffeb, Mod::Cmd),
            (0xffec, Mod::Cmd),
        ] {
            assert_eq!(modifier_for_keysym(sym), Some(want), "{sym:#x}");
        }
        for sym in [0x0061, 0xffe5, 0xffed, 0xff0d, 0] {
            assert_eq!(modifier_for_keysym(sym), None, "{sym:#x}");
        }
    }

    fn tracker() -> KeyTracker {
        let mut t = KeyTracker::default();
        t.set_map(HashMap::from([(50, Mod::Shift), (62, Mod::Shift), (64, Mod::Alt)]));
        t
    }

    #[test]
    fn left_and_right_are_one_modifier_and_repeat_is_ignored() {
        let mut t = tracker();
        assert_eq!(t.input(50, true), Some(KeyInput::Down(Mod::Shift)));
        assert_eq!(t.input(50, true), None);
        assert_eq!(t.input(62, true), None);
        assert_eq!(t.input(50, false), None);
        assert_eq!(t.input(62, false), Some(KeyInput::Up(Mod::Shift)));
        assert_eq!(t.input(62, false), None);
    }

    #[test]
    fn a_wayland_session_is_not_watched() {
        assert!(wayland_session(Some("wayland-0"), None));
        assert!(wayland_session(None, Some("wayland")));
        assert!(wayland_session(Some(""), Some("Wayland")));
        assert!(!wayland_session(None, None));
        assert!(!wayland_session(Some(""), Some("x11")));
        assert!(!wayland_session(None, Some("tty")));
    }

    #[test]
    fn raw_events_need_xinput_2_1() {
        assert!(!raw_events_supported(2, 0));
        assert!(!raw_events_supported(1, 9));
        assert!(raw_events_supported(2, 1));
        assert!(raw_events_supported(2, 2));
        assert!(raw_events_supported(3, 0));
    }

    #[test]
    fn a_new_map_reports_the_modifiers_still_held() {
        let mut t = tracker();
        t.input(50, true);
        t.input(62, true);
        t.input(64, true);
        t.input(38, true);
        let mut held = t.set_map(HashMap::new());
        held.sort();
        assert_eq!(held, vec![Mod::Alt, Mod::Shift]);
        assert_eq!(t.set_map(HashMap::new()), vec![]);
        assert_eq!(t.input(50, true), Some(KeyInput::Other));
    }

    #[test]
    fn other_keys_are_other_once_per_press() {
        let mut t = tracker();
        assert_eq!(t.input(38, true), Some(KeyInput::Other));
        assert_eq!(t.input(38, true), None);
        assert_eq!(t.input(38, false), None);
        assert_eq!(t.input(38, true), Some(KeyInput::Other));
    }
}
