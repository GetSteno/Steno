//! Double-press shortcuts (`hotkeys` command, `docs/contracts.md` §2) on Windows: a low-level
//! keyboard hook (`WH_KEYBOARD_LL`) on a thread of its own sees every key, whichever window has the
//! focus. It only observes: every key is passed on with `CallNextHookEx`, never swallowed, and it
//! needs no permission. Windows gives up on a hook that answers late, so the hook procedure does
//! nothing but queue the key; a worker thread does the matching and sends the events.
//!
//! Privacy: virtual-key codes stay in this module. Only the binding ids leave it, and the log holds
//! nothing but `hotkey <id> pressed`.
//!
//! The pure parts (key codes, left/right counting, the worker) are built and tested on every system;
//! the hook and [`Hotkeys`] are Windows only.

use std::collections::{BTreeMap, HashSet};
use std::time::Instant;

use steno_audio_common::hotkeys::{HotkeyBinding, KeyInput, Matcher, Mod};

/// The Windows virtual-key codes of the modifier keys, side-agnostic (the hook reports the left
/// and right codes; the generic ones are there in case a tool injects them).
pub(crate) fn modifier_for_vk(vk: u32) -> Option<Mod> {
    match vk {
        0x10 | 0xA0 | 0xA1 => Some(Mod::Shift),
        0x11 | 0xA2 | 0xA3 => Some(Mod::Ctrl),
        0x12 | 0xA4 | 0xA5 => Some(Mod::Alt),
        0x5B | 0x5C => Some(Mod::Cmd),
        _ => None,
    }
}

/// Turns hook events into [`KeyInput`]s: left and right modifiers are one modifier (down while
/// either side is down), and the auto-repeat of a key already down is ignored (R7).
#[derive(Debug, Default)]
struct KeyTracker {
    down: HashSet<u32>,
    counts: BTreeMap<Mod, u32>,
}

impl KeyTracker {
    fn input(&mut self, vk: u32, pressed: bool) -> Option<KeyInput> {
        let modifier = modifier_for_vk(vk);
        if pressed {
            if !self.down.insert(vk) {
                return None;
            }
            let Some(m) = modifier else { return Some(KeyInput::Other) };
            let n = self.counts.entry(m).or_insert(0);
            *n += 1;
            (*n == 1).then_some(KeyInput::Down(m))
        } else {
            if !self.down.remove(&vk) {
                return None;
            }
            let m = modifier?;
            let n = self.counts.entry(m).or_insert(1);
            *n = n.saturating_sub(1);
            (*n == 0).then_some(KeyInput::Up(m))
        }
    }
}

/// What the worker thread receives, in order: from the hook, and from `update`.
#[derive(Debug)]
enum Message {
    /// A key went down or up, at `at` (taken in the hook procedure).
    Key { vk: u32, pressed: bool, at: Instant },
    /// The bindings of a `hotkeys` command.
    Bindings(Vec<HotkeyBinding>),
    /// The hook is gone: keys are no longer seen.
    HookStopped,
}

/// The matching, off the hook thread. One thread owns it, so the events of a key and the
/// releases of an `update` come out in the order they went in.
#[derive(Debug)]
struct Worker {
    tracker: KeyTracker,
    matcher: Matcher,
    origin: Instant,
}

impl Worker {
    fn new(origin: Instant) -> Worker {
        Worker { tracker: KeyTracker::default(), matcher: Matcher::new(vec![]), origin }
    }

    /// The (id, pressed) events a message produces.
    fn handle(&mut self, msg: Message) -> Vec<(String, bool)> {
        match msg {
            Message::Key { vk, pressed, at } => {
                let Some(input) = self.tracker.input(vk, pressed) else { return vec![] };
                let at_ms = u64::try_from(at.saturating_duration_since(self.origin).as_millis()).unwrap_or(u64::MAX);
                self.matcher.feed(input, at_ms)
            }
            // A hold hotkey still held is released first (never stuck on).
            Message::Bindings(bindings) => {
                let released = self.matcher.release_all();
                self.matcher = Matcher::new(bindings);
                released
            }
            Message::HookStopped => {
                self.tracker = KeyTracker::default();
                self.matcher.release_all()
            }
        }
    }
}

#[cfg(windows)]
pub(crate) use hook::Hotkeys;

#[cfg(windows)]
mod hook {
    use std::sync::OnceLock;
    use std::sync::mpsc::{self, Sender};
    use std::time::Instant;

    use steno_audio_common::hotkeys::HotkeyBinding;
    use steno_audio_common::log;
    use steno_audio_common::protocol::Outgoing;
    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, HC_ACTION, KBDLLHOOKSTRUCT, MSG, SetWindowsHookExW, UnhookWindowsHookEx, WH_KEYBOARD_LL, WM_KEYDOWN,
        WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    use super::{Message, Worker};

    /// The worker's inbox, for the hook procedure, which gets no user data. Set once per process.
    static HOOK_INBOX: OnceLock<Sender<Message>> = OnceLock::new();

    fn emit(events: Vec<(String, bool)>) {
        for (id, pressed) in events {
            if pressed {
                log::info(&format!("hotkey {id} pressed"));
            }
            log::send(&Outgoing::Hotkey { id, pressed });
        }
    }

    /// Watches the double-press shortcuts. Both threads live as long as the process.
    pub(crate) struct Hotkeys {
        inbox: Sender<Message>,
    }

    impl Hotkeys {
        pub(crate) fn start() -> Hotkeys {
            let (inbox, rx) = mpsc::channel::<Message>();
            let origin = Instant::now();
            let worker = std::thread::Builder::new().name("hotkeys".into()).spawn(move || {
                let mut worker = Worker::new(origin);
                for msg in rx {
                    emit(worker.handle(msg));
                }
            });
            if let Err(e) = worker {
                log::warn(&format!("hotkeys unavailable: {e}"));
            } else if HOOK_INBOX.set(inbox.clone()).is_err() {
                log::warn("hotkeys unavailable: the keyboard hook is already installed");
            } else {
                let stopped = inbox.clone();
                let hook = std::thread::Builder::new().name("hotkeys-hook".into()).spawn(move || {
                    match run_hook() {
                        Ok(()) => log::warn("hotkeys stopped: the keyboard hook's message loop ended"),
                        Err(e) => log::warn(&format!("hotkeys unavailable: {e}")),
                    }
                    let _ = stopped.send(Message::HookStopped);
                });
                if let Err(e) = hook {
                    log::warn(&format!("hotkeys unavailable: {e}"));
                }
            }
            Hotkeys { inbox }
        }

        /// Replaces the bindings. A hold hotkey still held is released first (never stuck on).
        pub(crate) fn update(&self, bindings: Vec<HotkeyBinding>) {
            let _ = self.inbox.send(Message::Bindings(bindings));
        }
    }

    /// Installs the hook on this thread and pumps its messages: Windows calls the hook procedure
    /// from `GetMessageW`. Returns when the loop ends (it does not, short of an error).
    #[expect(unsafe_code, reason = "the low-level keyboard hook and its message loop are only reachable through Win32 calls")]
    fn run_hook() -> windows::core::Result<()> {
        // SAFETY: `keyboard_proc` has the HOOKPROC signature and lives for the whole program.
        // `hmod` is None: a low-level hook runs in this process, from this thread's message loop,
        // so no DLL is loaded anywhere else. Thread id 0: every desktop thread's keys.
        let hook = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), None, 0) }?;
        let mut msg = MSG::default();
        // SAFETY: `&mut msg` points to a writable MSG owned by this frame; no window filter, no
        // message filter. 0 is WM_QUIT and -1 an error: both end the loop.
        while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {}
        // SAFETY: `hook` came from SetWindowsHookExW above on this thread, and is removed once.
        unsafe { UnhookWindowsHookEx(hook) }
    }

    /// The hook procedure: queues the key and its time, then always passes the key on. No lock,
    /// no log, no matching here: Windows removes a hook that answers late.
    ///
    /// # Safety
    ///
    /// Only Windows calls it, as a `WH_KEYBOARD_LL` hook: for `HC_ACTION`, `lparam` points to a
    /// `KBDLLHOOKSTRUCT` valid for the duration of the call.
    #[expect(unsafe_code, reason = "a Win32 hook procedure reads the KBDLLHOOKSTRUCT Windows passes as a raw pointer")]
    unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if u32::try_from(code) == Ok(HC_ACTION) {
            let pressed = match u32::try_from(wparam.0) {
                Ok(WM_KEYDOWN | WM_SYSKEYDOWN) => Some(true),
                Ok(WM_KEYUP | WM_SYSKEYUP) => Some(false),
                _ => None,
            };
            if let (Some(pressed), Some(inbox)) = (pressed, HOOK_INBOX.get()) {
                let info = std::ptr::with_exposed_provenance::<KBDLLHOOKSTRUCT>(lparam.0.cast_unsigned());
                // SAFETY: for HC_ACTION on a WH_KEYBOARD_LL hook, `lparam` is the address of a
                // KBDLLHOOKSTRUCT that Windows keeps valid until this procedure returns; it is
                // only read, here.
                let vk = unsafe { (*info).vkCode };
                let _ = inbox.send(Message::Key { vk, pressed, at: Instant::now() });
            }
        }
        // SAFETY: the arguments are the ones Windows passed to this procedure, unchanged; the hook
        // handle is ignored by CallNextHookEx (None is allowed).
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    use steno_audio_common::hotkeys::{HotkeyBinding, KeyInput, Mod};

    #[test]
    fn vk_mapping() {
        for (vk, want) in [
            (0x10, Mod::Shift),
            (0xA0, Mod::Shift),
            (0xA1, Mod::Shift),
            (0x11, Mod::Ctrl),
            (0xA2, Mod::Ctrl),
            (0xA3, Mod::Ctrl),
            (0x12, Mod::Alt),
            (0xA4, Mod::Alt),
            (0xA5, Mod::Alt),
            (0x5B, Mod::Cmd),
            (0x5C, Mod::Cmd),
        ] {
            assert_eq!(modifier_for_vk(vk), Some(want), "{vk:#x}");
        }
        // A, Space, Caps Lock, the Apps (menu) key, F1, 0.
        for vk in [0x41, 0x20, 0x14, 0x5D, 0x70, 0] {
            assert_eq!(modifier_for_vk(vk), None, "{vk:#x}");
        }
    }

    #[test]
    fn left_and_right_are_one_modifier_and_repeat_is_ignored() {
        let mut t = KeyTracker::default();
        assert_eq!(t.input(0xA0, true), Some(KeyInput::Down(Mod::Shift)));
        assert_eq!(t.input(0xA0, true), None);
        assert_eq!(t.input(0xA1, true), None);
        assert_eq!(t.input(0xA0, false), None);
        assert_eq!(t.input(0xA1, false), Some(KeyInput::Up(Mod::Shift)));
        assert_eq!(t.input(0xA1, false), None);
    }

    #[test]
    fn other_keys_are_other_once_per_press() {
        let mut t = KeyTracker::default();
        assert_eq!(t.input(0x41, true), Some(KeyInput::Other));
        assert_eq!(t.input(0x41, true), None);
        assert_eq!(t.input(0x41, false), None);
        assert_eq!(t.input(0x41, true), Some(KeyInput::Other));
    }

    fn key(origin: Instant, ms: u64, vk: u32, pressed: bool) -> Message {
        Message::Key { vk, pressed, at: origin + Duration::from_millis(ms) }
    }

    fn ev(id: &str, pressed: bool) -> (String, bool) {
        (id.to_string(), pressed)
    }

    #[test]
    fn the_worker_fires_a_double_press_and_releases_on_update() {
        let origin = Instant::now();
        let mut w = Worker::new(origin);
        let aside = HotkeyBinding::parse("aside", "Alt+Alt", true).unwrap();
        assert_eq!(w.handle(Message::Bindings(vec![aside])), vec![]);
        assert_eq!(w.handle(key(origin, 0, 0xA4, true)), vec![]);
        assert_eq!(w.handle(key(origin, 60, 0xA4, false)), vec![]);
        // Right Alt for the second press: the same modifier.
        assert_eq!(w.handle(key(origin, 200, 0xA5, true)), vec![ev("aside", true)]);
        // Auto-repeat while held changes nothing.
        assert_eq!(w.handle(key(origin, 700, 0xA5, true)), vec![]);
        // New bindings end the hold first.
        assert_eq!(w.handle(Message::Bindings(vec![])), vec![ev("aside", false)]);
        assert_eq!(w.handle(key(origin, 900, 0xA5, false)), vec![]);
    }

    #[test]
    fn a_key_between_the_presses_cancels_the_double_press() {
        let origin = Instant::now();
        let mut w = Worker::new(origin);
        w.handle(Message::Bindings(vec![HotkeyBinding::parse("mark", "Shift+Shift", false).unwrap()]));
        w.handle(key(origin, 0, 0xA0, true));
        w.handle(key(origin, 30, 0x41, true));
        w.handle(key(origin, 40, 0x41, false));
        w.handle(key(origin, 60, 0xA0, false));
        assert_eq!(w.handle(key(origin, 120, 0xA0, true)), vec![]);
    }

    #[test]
    fn a_stopped_hook_releases_the_held_hotkeys_and_forgets_the_keys() {
        let origin = Instant::now();
        let mut w = Worker::new(origin);
        w.handle(Message::Bindings(vec![HotkeyBinding::parse("aside", "Ctrl+Ctrl", true).unwrap()]));
        w.handle(key(origin, 0, 0xA2, true));
        w.handle(key(origin, 50, 0xA2, false));
        assert_eq!(w.handle(key(origin, 100, 0xA2, true)), vec![ev("aside", true)]);
        assert_eq!(w.handle(Message::HookStopped), vec![ev("aside", false)]);
        // The key-up the hook never saw does not count; the next press is a first press.
        assert_eq!(w.handle(key(origin, 5000, 0xA2, true)), vec![]);
    }

    /// The literals of `modifier_for_vk` (compiled everywhere) are the Windows constants.
    #[cfg(windows)]
    #[test]
    fn vk_codes_match_the_windows_constants() {
        use windows::Win32::UI::Input::KeyboardAndMouse::*;
        for (vk, want) in [
            (VK_SHIFT, Mod::Shift),
            (VK_LSHIFT, Mod::Shift),
            (VK_RSHIFT, Mod::Shift),
            (VK_CONTROL, Mod::Ctrl),
            (VK_LCONTROL, Mod::Ctrl),
            (VK_RCONTROL, Mod::Ctrl),
            (VK_MENU, Mod::Alt),
            (VK_LMENU, Mod::Alt),
            (VK_RMENU, Mod::Alt),
            (VK_LWIN, Mod::Cmd),
            (VK_RWIN, Mod::Cmd),
        ] {
            assert_eq!(modifier_for_vk(u32::from(vk.0)), Some(want), "{:#x}", vk.0);
        }
        for vk in [VK_A, VK_SPACE, VK_CAPITAL, VK_APPS, VK_F1] {
            assert_eq!(modifier_for_vk(u32::from(vk.0)), None, "{:#x}", vk.0);
        }
    }
}
