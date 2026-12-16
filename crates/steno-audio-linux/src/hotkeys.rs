//! Double-press shortcuts (`hotkeys` command, `docs/contracts.md` §2) on X11: a worker thread
//! listens to XInput2 raw key events, which are delivered to every client whichever window has
//! the focus and without grabbing anything (a key is never swallowed). Wayland sessions without
//! XWayland have no X server, so nothing is watched there.
//!
//! Privacy: key codes and keysyms stay in this module. Only the binding ids leave it, and the
//! log holds nothing but `hotkey <id> pressed`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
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
    /// Replaces the keycode → modifier map (the keyboard layout changed).
    fn set_map(&mut self, modifiers: HashMap<u8, Mod>) {
        self.modifiers = modifiers;
        self.down.clear();
        self.counts.clear();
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
        let released = matcher.release_all();
        *matcher = Matcher::new(bindings);
        drop(matcher);
        emit(released);
    }
}

fn run(matcher: &Shared) {
    let reported = AtomicBool::new(false);
    loop {
        if watch(matcher).is_err() && !reported.swap(true, Ordering::Relaxed) {
            log::info("hotkeys unavailable: no X server");
        }
        // The connection is gone: let go of any hold, then look for the server again.
        let released = lock(matcher).release_all();
        emit(released);
        std::thread::sleep(RETRY);
    }
}

/// The X server is missing or its connection broke; the reason is not worth keeping.
struct Lost;

fn lost<E>(_: E) -> Lost {
    Lost
}

/// Connects and feeds the matcher until the connection breaks. Always returns `Err`.
fn watch(matcher: &Shared) -> Result<(), Lost> {
    std::env::var_os("DISPLAY").ok_or(Lost)?;
    let (conn, screen) = x11rb::connect(None).map_err(lost)?;
    let root = conn.setup().roots.get(screen).ok_or(Lost)?.root;
    conn.xinput_xi_query_version(2, 0).map_err(lost)?.reply().map_err(lost)?;
    let mask = XIEventMask::RAW_KEY_PRESS | XIEventMask::RAW_KEY_RELEASE;
    conn.xinput_xi_select_events(root, &[xinput::EventMask { deviceid: ALL_MASTER_DEVICES, mask: vec![mask] }])
        .map_err(lost)?
        .check()
        .map_err(lost)?;

    let mut tracker = KeyTracker::default();
    tracker.set_map(keyboard_map(&conn).map_err(lost)?);
    let origin = Instant::now();
    loop {
        let (keycode, pressed) = match conn.wait_for_event().map_err(lost)? {
            Event::XinputRawKeyPress(e) => (e.detail, true),
            Event::XinputRawKeyRelease(e) => (e.detail, false),
            Event::MappingNotify(_) => {
                tracker.set_map(keyboard_map(&conn).map_err(lost)?);
                continue;
            }
            _ => continue,
        };
        let Ok(keycode) = u8::try_from(keycode) else { continue };
        let Some(input) = tracker.input(keycode, pressed) else { continue };
        let at_ms = u64::try_from(origin.elapsed().as_millis()).unwrap_or(u64::MAX);
        let events = lock(matcher).feed(input, at_ms);
        emit(events);
    }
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
    fn other_keys_are_other_once_per_press() {
        let mut t = tracker();
        assert_eq!(t.input(38, true), Some(KeyInput::Other));
        assert_eq!(t.input(38, true), None);
        assert_eq!(t.input(38, false), None);
        assert_eq!(t.input(38, true), Some(KeyInput::Other));
    }
}
