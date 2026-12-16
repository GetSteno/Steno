//! Global shortcuts the sidecar watches (`hotkeys` command, `docs/contracts.md` §2): a double
//! press of one modifier, written `"Alt+Alt"`. Any other form stays with the app and is skipped
//! here. The module has no dependency on the core: it parses the wire text itself.

/// A modifier key. Left and right are the same modifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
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
}
