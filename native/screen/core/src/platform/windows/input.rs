//! The viewer's input as this PC's own, with SendInput: absolute moves over the captured display, buttons, wheel,
//! keys by scan code (so games reading raw input get the key a keyboard would give, whatever the layouts), and
//! text no key gives as Unicode.

use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITORINFO};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE,
    KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP,
    MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP,
    MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN};

use crate::input::{key_of, InputEvent};
use crate::platform::{Injector, Source};

pub struct WinInjector {
    /// Where the captured display or window is, in virtual-desktop pixels.
    area: RECT,
}

impl WinInjector {
    pub fn open(source: &Source) -> Result<WinInjector, String> {
        super::dpi_aware();
        let area = match source {
            Source::Display(index) => {
                let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
                if !unsafe { GetMonitorInfoW(super::monitor(*index)?, &mut info) }.as_bool() {
                    return Err("no such display".into());
                }
                info.rcMonitor
            }
            Source::Pattern => return Err("a test pattern takes no input".into()),
            Source::Window(hwnd) => {
                use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
                let mut rect = RECT::default();
                let hwnd = windows::Win32::Foundation::HWND(*hwnd as isize as *mut _);
                unsafe { DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, &mut rect as *mut _ as *mut _, std::mem::size_of::<RECT>() as u32) }
                    .map_err(|e| format!("that window isn't open: {e}"))?;
                rect
            }
        };
        Ok(WinInjector { area })
    }
}

fn mouse(flags: MOUSE_EVENT_FLAGS, dx: i32, dy: i32, data: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 { mi: MOUSEINPUT { dx, dy, mouseData: data as u32, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

fn key(scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(0), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

impl Injector for WinInjector {
    fn apply(&mut self, events: &[InputEvent]) -> Result<(), String> {
        let (vx, vy) = unsafe { (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN)) };
        let (vw, vh) = unsafe { (GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2), GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2)) };
        let a = self.area;
        let mut inputs = Vec::with_capacity(events.len());
        for event in events {
            match event {
                InputEvent::Move { x, y } => {
                    // A place on the picture, as a place on the whole virtual desktop in SendInput's 0..65535.
                    let px = a.left as f64 + *x as f64 / 65535.0 * (a.right - a.left - 1) as f64;
                    let py = a.top as f64 + *y as f64 / 65535.0 * (a.bottom - a.top - 1) as f64;
                    let ax = ((px - vx as f64) * 65535.0 / (vw - 1) as f64).round() as i32;
                    let ay = ((py - vy as f64) * 65535.0 / (vh - 1) as f64).round() as i32;
                    inputs.push(mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ax, ay, 0));
                }
                InputEvent::Nudge { dx, dy } => inputs.push(mouse(MOUSEEVENTF_MOVE, *dx as i32, *dy as i32, 0)),
                InputEvent::Down { button } | InputEvent::Up { button } => {
                    let down = matches!(event, InputEvent::Down { .. });
                    let (flags, data) = match (button, down) {
                        (0, true) => (MOUSEEVENTF_LEFTDOWN, 0),
                        (0, false) => (MOUSEEVENTF_LEFTUP, 0),
                        (1, true) => (MOUSEEVENTF_MIDDLEDOWN, 0),
                        (1, false) => (MOUSEEVENTF_MIDDLEUP, 0),
                        (2, true) => (MOUSEEVENTF_RIGHTDOWN, 0),
                        (2, false) => (MOUSEEVENTF_RIGHTUP, 0),
                        (b, true) => (MOUSEEVENTF_XDOWN, *b as i32 - 2),
                        (b, false) => (MOUSEEVENTF_XUP, *b as i32 - 2),
                    };
                    inputs.push(mouse(flags, 0, 0, data));
                }
                InputEvent::Wheel { dx, dy } => {
                    // A viewer's positive dy scrolls down, as a browser's wheel says; Windows' positive wheel scrolls up.
                    if *dy != 0 {
                        inputs.push(mouse(MOUSEEVENTF_WHEEL, 0, 0, -(*dy as i32)));
                    }
                    if *dx != 0 {
                        inputs.push(mouse(MOUSEEVENTF_HWHEEL, 0, 0, *dx as i32));
                    }
                }
                InputEvent::Key { usage, down } => {
                    let Some(k) = key_of(*usage) else { continue };
                    let mut flags = KEYEVENTF_SCANCODE;
                    if k.scan & 0xFF00 == 0xE000 {
                        flags |= KEYEVENTF_EXTENDEDKEY;
                    }
                    if !down {
                        flags |= KEYEVENTF_KEYUP;
                    }
                    inputs.push(key(k.scan & 0xFF, flags));
                }
                InputEvent::Text(text) => {
                    for unit in text.encode_utf16() {
                        inputs.push(key(unit, KEYEVENTF_UNICODE));
                        inputs.push(key(unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                    }
                }
            }
        }
        if inputs.is_empty() {
            return Ok(());
        }
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent as usize != inputs.len() {
            // Blocked by a window of higher integrity (an elevated app, UAC) or the lock screen.
            return Err(format!("Windows took {sent} of {} input events", inputs.len()));
        }
        Ok(())
    }
}
