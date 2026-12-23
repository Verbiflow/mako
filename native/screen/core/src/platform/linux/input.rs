//! The viewer's input as this X display's own, through XTest: absolute moves over the shared monitor or window,
//! buttons, the wheel as X's wheel buttons, keys by keycode (evdev + 8), and text no key gives by mapping a spare
//! keycode to each character's keysym for as long as it's typed.

use x11rb::connection::Connection;
use x11rb::protocol::xproto::{ConnectionExt as _, BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, KEY_PRESS_EVENT, KEY_RELEASE_EVENT, MOTION_NOTIFY_EVENT};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;
use x11rb::CURRENT_TIME;

use crate::input::{key_of, InputEvent};
use crate::platform::{Injector, Source};

/// X's wheel units: 120 make a notch, as Windows counts.
const NOTCH: i32 = 120;

pub struct X11Injector {
    conn: RustConnection,
    root: u32,
    source: Source,
    /// The shared area on the root window, in pixels: x, y, width, height.
    area: (i16, i16, u16, u16),
    /// A keycode with no keysyms, borrowed to type characters no key gives, and keysyms per keycode.
    spare: Option<(u8, u8)>,
    /// Wheel units not yet a whole notch, across and down.
    wheel: (i32, i32),
}

impl X11Injector {
    pub fn open(source: &Source) -> Result<X11Injector, String> {
        let (conn, screen) = RustConnection::connect(None).map_err(|e| format!("no X display ({e})"))?;
        let root = conn.setup().roots[screen].root;
        conn.xtest_get_version(2, 2).map_err(|e| e.to_string())?.reply().map_err(|_| "the X server has no XTEST".to_string())?;
        let spare = spare_keycode(&conn);
        let mut injector = X11Injector { conn, root, source: source.clone(), area: (0, 0, 1, 1), spare, wheel: (0, 0) };
        injector.locate()?;
        Ok(injector)
    }

    /// Where the source is now on the root window (a window may have moved).
    fn locate(&mut self) -> Result<(), String> {
        let (drawable, x, y, width, height) = super::area(&self.conn, self.root, &self.source)?;
        self.area = if drawable == self.root {
            (x, y, width, height)
        } else {
            let at = self.conn.translate_coordinates(drawable, self.root, 0, 0).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
            (at.dst_x, at.dst_y, width, height)
        };
        Ok(())
    }

    fn fake(&self, kind: u8, detail: u8, x: i16, y: i16) -> Result<(), String> {
        self.conn.xtest_fake_input(kind, detail, CURRENT_TIME, self.root, x, y, 0).map_err(|e| e.to_string())?;
        Ok(())
    }

    fn click(&self, button: u8) -> Result<(), String> {
        self.fake(BUTTON_PRESS_EVENT, button, 0, 0)?;
        self.fake(BUTTON_RELEASE_EVENT, button, 0, 0)
    }

    /// Types one character by mapping the spare keycode to its keysym.
    fn type_char(&self, c: char) -> Result<(), String> {
        let Some((code, per)) = self.spare else { return Ok(()) };
        let keysym = keysym_of(c);
        let syms = vec![keysym; per as usize];
        self.conn.change_keyboard_mapping(1, code, per, &syms).map_err(|e| e.to_string())?;
        // The mapping must reach the server before the key does.
        self.conn.sync().map_err(|e| e.to_string())?;
        self.fake(KEY_PRESS_EVENT, code, 0, 0)?;
        self.fake(KEY_RELEASE_EVENT, code, 0, 0)?;
        self.conn.sync().map_err(|e| e.to_string())
    }
}

/// The highest keycode with no keysyms, if any.
fn spare_keycode(conn: &RustConnection) -> Option<(u8, u8)> {
    let setup = conn.setup();
    let (min, max) = (setup.min_keycode, setup.max_keycode);
    let mapping = conn.get_keyboard_mapping(min, max - min + 1).ok()?.reply().ok()?;
    let per = mapping.keysyms_per_keycode;
    (min..=max).rev().find(|code| {
        let at = (*code - min) as usize * per as usize;
        mapping.keysyms[at..at + per as usize].iter().all(|&s| s == 0)
    })
    .map(|code| (code, per))
}

/// A character's keysym: Latin-1 as itself, the rest as Unicode keysyms.
fn keysym_of(c: char) -> u32 {
    match c as u32 {
        0x0a | 0x0d => 0xff0d,
        0x09 => 0xff09,
        u @ 0x20..=0x7e | u @ 0xa0..=0xff => u,
        u => 0x0100_0000 | u,
    }
}

impl Injector for X11Injector {
    fn apply(&mut self, events: &[InputEvent]) -> Result<(), String> {
        for event in events {
            match event {
                InputEvent::Move { x, y } => {
                    let (ax, ay, w, h) = self.area;
                    let px = ax as i32 + (*x as i64 * (w as i64 - 1) / 65535) as i32;
                    let py = ay as i32 + (*y as i64 * (h as i64 - 1) / 65535) as i32;
                    self.fake(MOTION_NOTIFY_EVENT, 0, px as i16, py as i16)?;
                }
                // Relative: detail 1 moves by the offset.
                InputEvent::Nudge { dx, dy } => self.fake(MOTION_NOTIFY_EVENT, 1, *dx, *dy)?,
                InputEvent::Down { button } | InputEvent::Up { button } => {
                    let kind = if matches!(event, InputEvent::Down { .. }) { BUTTON_PRESS_EVENT } else { BUTTON_RELEASE_EVENT };
                    let x_button = match button {
                        0 => 1,
                        1 => 2,
                        2 => 3,
                        3 => 8,
                        _ => 9,
                    };
                    self.fake(kind, x_button, 0, 0)?;
                }
                InputEvent::Wheel { dx, dy } => {
                    self.wheel.0 += *dx as i32;
                    self.wheel.1 += *dy as i32;
                    // Buttons 4 and 5 scroll up and down, 6 and 7 left and right, a notch a click.
                    while self.wheel.1 >= NOTCH {
                        self.click(5)?;
                        self.wheel.1 -= NOTCH;
                    }
                    while self.wheel.1 <= -NOTCH {
                        self.click(4)?;
                        self.wheel.1 += NOTCH;
                    }
                    while self.wheel.0 >= NOTCH {
                        self.click(7)?;
                        self.wheel.0 -= NOTCH;
                    }
                    while self.wheel.0 <= -NOTCH {
                        self.click(6)?;
                        self.wheel.0 += NOTCH;
                    }
                }
                InputEvent::Key { usage, down } => {
                    let Some(key) = key_of(*usage) else { continue };
                    let code = (key.evdev + 8).min(255) as u8;
                    self.fake(if *down { KEY_PRESS_EVENT } else { KEY_RELEASE_EVENT }, code, 0, 0)?;
                }
                InputEvent::Text(text) => {
                    for c in text.chars() {
                        self.type_char(c)?;
                    }
                }
            }
        }
        self.conn.flush().map_err(|e| e.to_string())
    }
}

impl Drop for X11Injector {
    fn drop(&mut self) {
        // Gives the borrowed keycode back.
        if let Some((code, per)) = self.spare {
            let _ = self.conn.change_keyboard_mapping(1, code, per, &vec![0; per as usize]);
            let _ = self.conn.flush();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::keysym_of;

    #[test]
    fn characters_map_to_keysyms() {
        assert_eq!(keysym_of('a'), 0x61);
        assert_eq!(keysym_of('é'), 0xe9);
        assert_eq!(keysym_of('€'), 0x0100_20ac);
        assert_eq!(keysym_of('\n'), 0xff0d);
    }
}
