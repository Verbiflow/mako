//! The viewer's pointer and keys, as they go over the wire and as each platform takes them.
//!
//! Positions are fractions of the picture (0 to 65535 across), so the device maps them onto whatever it captured.
//! Keys go by their physical place as a USB HID usage, the neutral numbering every platform's table below maps from;
//! the viewer turns a browser's `KeyboardEvent.code` into one with [`usage_of`].

use crate::wire::{Malformed, Reader};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InputEvent {
    /// The pointer to a place on the picture, 0..=65535 from its left and top.
    Move { x: u16, y: u16 },
    /// The pointer by an amount, for a pointer the viewer has locked.
    Nudge { dx: i16, dy: i16 },
    /// A button, numbered as a browser numbers them: 0 left, 1 middle, 2 right, 3 back, 4 forward.
    Down { button: u8 },
    Up { button: u8 },
    /// A wheel, in Windows' units: 120 a notch, 1.2 a pixel of a desk's wheel. Positive scrolls down or right.
    Wheel { dx: i16, dy: i16 },
    /// A key by its HID usage (page 7).
    Key { usage: u16, down: bool },
    /// Text no key gives, such as an input method's.
    Text(String),
}

mod kind {
    pub const MOVE: u8 = 1;
    pub const NUDGE: u8 = 2;
    pub const DOWN: u8 = 3;
    pub const UP: u8 = 4;
    pub const WHEEL: u8 = 5;
    pub const KEY: u8 = 6;
    pub const TEXT: u8 = 7;
}

impl InputEvent {
    pub(crate) fn encode(&self, out: &mut Vec<u8>) {
        match self {
            InputEvent::Move { x, y } => {
                out.push(kind::MOVE);
                out.extend_from_slice(&x.to_be_bytes());
                out.extend_from_slice(&y.to_be_bytes());
            }
            InputEvent::Nudge { dx, dy } => {
                out.push(kind::NUDGE);
                out.extend_from_slice(&dx.to_be_bytes());
                out.extend_from_slice(&dy.to_be_bytes());
            }
            InputEvent::Down { button } => out.extend_from_slice(&[kind::DOWN, *button]),
            InputEvent::Up { button } => out.extend_from_slice(&[kind::UP, *button]),
            InputEvent::Wheel { dx, dy } => {
                out.push(kind::WHEEL);
                out.extend_from_slice(&dx.to_be_bytes());
                out.extend_from_slice(&dy.to_be_bytes());
            }
            InputEvent::Key { usage, down } => {
                out.push(kind::KEY);
                out.extend_from_slice(&usage.to_be_bytes());
                out.push(*down as u8);
            }
            InputEvent::Text(text) => {
                let mut end = text.len().min(255);
                while !text.is_char_boundary(end) {
                    end -= 1;
                }
                out.push(kind::TEXT);
                out.push(end as u8);
                out.extend_from_slice(&text.as_bytes()[..end]);
            }
        }
    }

    pub(crate) fn decode(r: &mut Reader) -> Result<InputEvent, Malformed> {
        Ok(match r.u8()? {
            kind::MOVE => InputEvent::Move { x: r.u16()?, y: r.u16()? },
            kind::NUDGE => InputEvent::Nudge { dx: r.i16()?, dy: r.i16()? },
            kind::DOWN => InputEvent::Down { button: r.u8()?.min(4) },
            kind::UP => InputEvent::Up { button: r.u8()?.min(4) },
            kind::WHEEL => InputEvent::Wheel { dx: r.i16()?, dy: r.i16()? },
            kind::KEY => InputEvent::Key { usage: r.u16()?, down: r.u8()? != 0 },
            kind::TEXT => {
                let len = r.u8()? as usize;
                let text = std::str::from_utf8(r.take(len)?).map_err(|_| Malformed)?;
                InputEvent::Text(text.to_owned())
            }
            _ => return Err(Malformed),
        })
    }
}

/// One key's numbers: its `KeyboardEvent.code`, HID usage, Linux evdev code, Windows set-1 scan code (0xE0xx for an
/// extended key) and macOS virtual key code.
pub struct Key {
    pub code: &'static str,
    pub usage: u16,
    pub evdev: u16,
    pub scan: u16,
    pub mac: u16,
}

const fn k(code: &'static str, usage: u16, evdev: u16, scan: u16, mac: u16) -> Key {
    Key { code, usage, evdev, scan, mac }
}

/// Every key the viewer can send. A key not here sends nothing (a viewer types its text instead).
pub static KEYS: &[Key] = &[
    k("KeyA", 0x04, 30, 0x1E, 0x00),
    k("KeyB", 0x05, 48, 0x30, 0x0B),
    k("KeyC", 0x06, 46, 0x2E, 0x08),
    k("KeyD", 0x07, 32, 0x20, 0x02),
    k("KeyE", 0x08, 18, 0x12, 0x0E),
    k("KeyF", 0x09, 33, 0x21, 0x03),
    k("KeyG", 0x0A, 34, 0x22, 0x05),
    k("KeyH", 0x0B, 35, 0x23, 0x04),
    k("KeyI", 0x0C, 23, 0x17, 0x22),
    k("KeyJ", 0x0D, 36, 0x24, 0x26),
    k("KeyK", 0x0E, 37, 0x25, 0x28),
    k("KeyL", 0x0F, 38, 0x26, 0x25),
    k("KeyM", 0x10, 50, 0x32, 0x2E),
    k("KeyN", 0x11, 49, 0x31, 0x2D),
    k("KeyO", 0x12, 24, 0x18, 0x1F),
    k("KeyP", 0x13, 25, 0x19, 0x23),
    k("KeyQ", 0x14, 16, 0x10, 0x0C),
    k("KeyR", 0x15, 19, 0x13, 0x0F),
    k("KeyS", 0x16, 31, 0x1F, 0x01),
    k("KeyT", 0x17, 20, 0x14, 0x11),
    k("KeyU", 0x18, 22, 0x16, 0x20),
    k("KeyV", 0x19, 47, 0x2F, 0x09),
    k("KeyW", 0x1A, 17, 0x11, 0x0D),
    k("KeyX", 0x1B, 45, 0x2D, 0x07),
    k("KeyY", 0x1C, 21, 0x15, 0x10),
    k("KeyZ", 0x1D, 44, 0x2C, 0x06),
    k("Digit1", 0x1E, 2, 0x02, 0x12),
    k("Digit2", 0x1F, 3, 0x03, 0x13),
    k("Digit3", 0x20, 4, 0x04, 0x14),
    k("Digit4", 0x21, 5, 0x05, 0x15),
    k("Digit5", 0x22, 6, 0x06, 0x17),
    k("Digit6", 0x23, 7, 0x07, 0x16),
    k("Digit7", 0x24, 8, 0x08, 0x1A),
    k("Digit8", 0x25, 9, 0x09, 0x1C),
    k("Digit9", 0x26, 10, 0x0A, 0x19),
    k("Digit0", 0x27, 11, 0x0B, 0x1D),
    k("Enter", 0x28, 28, 0x1C, 0x24),
    k("Escape", 0x29, 1, 0x01, 0x35),
    k("Backspace", 0x2A, 14, 0x0E, 0x33),
    k("Tab", 0x2B, 15, 0x0F, 0x30),
    k("Space", 0x2C, 57, 0x39, 0x31),
    k("Minus", 0x2D, 12, 0x0C, 0x1B),
    k("Equal", 0x2E, 13, 0x0D, 0x18),
    k("BracketLeft", 0x2F, 26, 0x1A, 0x21),
    k("BracketRight", 0x30, 27, 0x1B, 0x1E),
    k("Backslash", 0x31, 43, 0x2B, 0x2A),
    k("Semicolon", 0x33, 39, 0x27, 0x29),
    k("Quote", 0x34, 40, 0x28, 0x27),
    k("Backquote", 0x35, 41, 0x29, 0x32),
    k("Comma", 0x36, 51, 0x33, 0x2B),
    k("Period", 0x37, 52, 0x34, 0x2F),
    k("Slash", 0x38, 53, 0x35, 0x2C),
    k("CapsLock", 0x39, 58, 0x3A, 0x39),
    k("F1", 0x3A, 59, 0x3B, 0x7A),
    k("F2", 0x3B, 60, 0x3C, 0x78),
    k("F3", 0x3C, 61, 0x3D, 0x63),
    k("F4", 0x3D, 62, 0x3E, 0x76),
    k("F5", 0x3E, 63, 0x3F, 0x60),
    k("F6", 0x3F, 64, 0x40, 0x61),
    k("F7", 0x40, 65, 0x41, 0x62),
    k("F8", 0x41, 66, 0x42, 0x64),
    k("F9", 0x42, 67, 0x43, 0x65),
    k("F10", 0x43, 68, 0x44, 0x6D),
    k("F11", 0x44, 87, 0x57, 0x67),
    k("F12", 0x45, 88, 0x58, 0x6F),
    k("PrintScreen", 0x46, 99, 0xE037, 0x69),
    k("ScrollLock", 0x47, 70, 0x46, 0x6B),
    k("Insert", 0x49, 110, 0xE052, 0x72),
    k("Home", 0x4A, 102, 0xE047, 0x73),
    k("PageUp", 0x4B, 104, 0xE049, 0x74),
    k("Delete", 0x4C, 111, 0xE053, 0x75),
    k("End", 0x4D, 107, 0xE04F, 0x77),
    k("PageDown", 0x4E, 109, 0xE051, 0x79),
    k("ArrowRight", 0x4F, 106, 0xE04D, 0x7C),
    k("ArrowLeft", 0x50, 105, 0xE04B, 0x7B),
    k("ArrowDown", 0x51, 108, 0xE050, 0x7D),
    k("ArrowUp", 0x52, 103, 0xE048, 0x7E),
    k("NumLock", 0x53, 69, 0x45, 0x47),
    k("NumpadDivide", 0x54, 98, 0xE035, 0x4B),
    k("NumpadMultiply", 0x55, 55, 0x37, 0x43),
    k("NumpadSubtract", 0x56, 74, 0x4A, 0x4E),
    k("NumpadAdd", 0x57, 78, 0x4E, 0x45),
    k("NumpadEnter", 0x58, 96, 0xE01C, 0x4C),
    k("Numpad1", 0x59, 79, 0x4F, 0x53),
    k("Numpad2", 0x5A, 80, 0x50, 0x54),
    k("Numpad3", 0x5B, 81, 0x51, 0x55),
    k("Numpad4", 0x5C, 75, 0x4B, 0x56),
    k("Numpad5", 0x5D, 76, 0x4C, 0x57),
    k("Numpad6", 0x5E, 77, 0x4D, 0x58),
    k("Numpad7", 0x5F, 71, 0x47, 0x59),
    k("Numpad8", 0x60, 72, 0x48, 0x5B),
    k("Numpad9", 0x61, 73, 0x49, 0x5C),
    k("Numpad0", 0x62, 82, 0x52, 0x52),
    k("NumpadDecimal", 0x63, 83, 0x53, 0x41),
    k("IntlBackslash", 0x64, 86, 0x56, 0x0A),
    k("ContextMenu", 0x65, 127, 0xE05D, 0x6E),
    k("NumpadEqual", 0x67, 117, 0x59, 0x51),
    k("ControlLeft", 0xE0, 29, 0x1D, 0x3B),
    k("ShiftLeft", 0xE1, 42, 0x2A, 0x38),
    k("AltLeft", 0xE2, 56, 0x38, 0x3A),
    k("MetaLeft", 0xE3, 125, 0xE05B, 0x37),
    k("ControlRight", 0xE4, 97, 0xE01D, 0x3E),
    k("ShiftRight", 0xE5, 54, 0x36, 0x3C),
    k("AltRight", 0xE6, 100, 0xE038, 0x3D),
    k("MetaRight", 0xE7, 126, 0xE05C, 0x36),
];

/// The HID usage of a browser's `KeyboardEvent.code`, if the viewer can send it.
impl InputEvent {
    /// A desk's input event (screen-view's `ScreenInputEvent`: positions as fractions, keys by `KeyboardEvent.code`).
    pub fn from_json(value: &serde_json::Value) -> Option<InputEvent> {
        let fraction = |v: &serde_json::Value| Some((v.as_f64()?.clamp(0.0, 1.0) * 65535.0).round() as u16);
        let delta = |v: &serde_json::Value| v.as_i64().map(|d| d.clamp(-32768, 32767) as i16);
        Some(match value["t"].as_str()? {
            "move" => InputEvent::Move { x: fraction(&value["x"])?, y: fraction(&value["y"])? },
            "nudge" => InputEvent::Nudge { dx: delta(&value["dx"])?, dy: delta(&value["dy"])? },
            "down" => InputEvent::Down { button: value["b"].as_u64()?.min(4) as u8 },
            "up" => InputEvent::Up { button: value["b"].as_u64()?.min(4) as u8 },
            "wheel" => InputEvent::Wheel { dx: delta(&value["dx"])?, dy: delta(&value["dy"])? },
            "key" => InputEvent::Key { usage: usage_of(value["code"].as_str()?)?, down: value["down"].as_bool()? },
            "text" => {
                let text = value["text"].as_str()?;
                // The wire carries at most 255 bytes of text an event, cut at a character's edge.
                let mut end = text.len().min(255);
                while !text.is_char_boundary(end) {
                    end -= 1;
                }
                InputEvent::Text(text[..end].to_string())
            }
            _ => return None,
        })
    }
}

pub fn usage_of(code: &str) -> Option<u16> {
    KEYS.iter().find(|key| key.code == code).map(|key| key.usage)
}

/// The key with this HID usage.
pub fn key_of(usage: u16) -> Option<&'static Key> {
    KEYS.iter().find(|key| key.usage == usage)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_key_is_numbered_once_on_every_platform() {
        for (name, numbers) in [
            ("usage", KEYS.iter().map(|k| k.usage).collect::<HashSet<_>>().len()),
            ("evdev", KEYS.iter().map(|k| k.evdev).collect::<HashSet<_>>().len()),
            ("scan", KEYS.iter().map(|k| k.scan).collect::<HashSet<_>>().len()),
            ("mac", KEYS.iter().map(|k| k.mac).collect::<HashSet<_>>().len()),
        ] {
            assert_eq!(numbers, KEYS.len(), "{name} repeats");
        }
        assert_eq!(KEYS.iter().map(|k| k.code).collect::<HashSet<_>>().len(), KEYS.len());
    }

    #[test]
    fn a_plain_key_scans_as_its_evdev_code() {
        // Linux's codes came from the PC's set-1 scan codes; only extended keys differ.
        for key in KEYS.iter().filter(|key| key.scan < 0xE000 && key.code != "NumpadEqual") {
            assert_eq!(key.evdev, key.scan, "{}", key.code);
        }
    }

    #[test]
    fn codes_map_to_usages() {
        assert_eq!(usage_of("KeyA"), Some(0x04));
        assert_eq!(usage_of("Enter"), Some(0x28));
        assert_eq!(usage_of("Fn"), None);
        assert_eq!(key_of(0x2C).unwrap().code, "Space");
    }

    #[test]
    fn long_text_is_cut_at_a_character() {
        let mut out = Vec::new();
        InputEvent::Text("é".repeat(200)).encode(&mut out);
        assert_eq!(out[1] as usize, 254);
        let decoded = InputEvent::decode(&mut Reader(&out)).unwrap();
        assert_eq!(decoded, InputEvent::Text("é".repeat(127)));
    }
}
