//! The viewer's input as this Mac's own, posted with CoreGraphics' events. Posting needs Accessibility permission.

use std::time::Instant;

use super::ffi::*;
use crate::input::{key_of, InputEvent};
use crate::platform::{Injector, Source};

/// The wheel's units (120 a notch, as Windows counts) per pixel of a desk's wheel.
const WHEEL_PER_PIXEL: f64 = 1.2;

pub struct MacInjector {
    /// The captured display's place among all displays, in points: where a fraction of the picture lands.
    bounds: CGRect,
    at: CGPoint,
    /// Buttons held, by the browser's numbers.
    held: u8,
    flags: u64,
    /// The last press, for double clicks: which button, when and how many in a row.
    last_press: Option<(u8, Instant, i64)>,
}

impl MacInjector {
    pub fn open(source: &Source) -> Result<MacInjector, String> {
        if !unsafe { AXIsProcessTrusted() } {
            return Err("Mako needs Accessibility permission on this Mac to take another device's pointer and keys".into());
        }
        let display = match source {
            Source::Display(Some(index)) => {
                let mut displays = [0u32; 16];
                let mut count = 0u32;
                unsafe { CGGetActiveDisplayList(16, displays.as_mut_ptr(), &mut count) };
                *displays[..count as usize].get(*index as usize).ok_or("no such display")?
            }
            _ => unsafe { CGMainDisplayID() },
        };
        let bounds = unsafe { CGDisplayBounds(display) };
        Ok(MacInjector { bounds, at: bounds.origin, held: 0, flags: 0, last_press: None })
    }

    fn post(event: CFTypeRef) {
        if let Some(event) = Cf::owned(event) {
            unsafe { CGEventPost(kCGHIDEventTap, event.0) };
        }
    }

    fn mouse(&self, kind: u32, button: u32) -> CFTypeRef {
        let event = unsafe { CGEventCreateMouseEvent(std::ptr::null(), kind, self.at, button) };
        if !event.is_null() {
            unsafe { CGEventSetFlags(event, self.flags) };
        }
        event
    }

    fn moved(&self) -> u32 {
        match () {
            _ if self.held & 1 != 0 => kCGEventLeftMouseDragged,
            _ if self.held & 4 != 0 => kCGEventRightMouseDragged,
            _ if self.held != 0 => kCGEventOtherMouseDragged,
            _ => kCGEventMouseMoved,
        }
    }
}

/// CoreGraphics' button number for a browser's: left 0, right 1, middle 2, then back and forward.
fn cg_button(button: u8) -> u32 {
    match button {
        0 => 0,
        1 => 2,
        2 => 1,
        other => other as u32,
    }
}

fn modifier(code: &str) -> u64 {
    match code {
        "ShiftLeft" | "ShiftRight" => kCGEventFlagMaskShift,
        "ControlLeft" | "ControlRight" => kCGEventFlagMaskControl,
        "AltLeft" | "AltRight" => kCGEventFlagMaskAlternate,
        "MetaLeft" | "MetaRight" => kCGEventFlagMaskCommand,
        _ => 0,
    }
}

impl Injector for MacInjector {
    fn apply(&mut self, events: &[InputEvent]) -> Result<(), String> {
        for event in events {
            match event {
                InputEvent::Move { x, y } => {
                    self.at = CGPoint {
                        x: self.bounds.origin.x + *x as f64 / 65535.0 * (self.bounds.size.width - 1.0),
                        y: self.bounds.origin.y + *y as f64 / 65535.0 * (self.bounds.size.height - 1.0),
                    };
                    Self::post(self.mouse(self.moved(), 0));
                }
                InputEvent::Nudge { dx, dy } => {
                    self.at.x = (self.at.x + *dx as f64).clamp(self.bounds.origin.x, self.bounds.origin.x + self.bounds.size.width - 1.0);
                    self.at.y = (self.at.y + *dy as f64).clamp(self.bounds.origin.y, self.bounds.origin.y + self.bounds.size.height - 1.0);
                    let event = self.mouse(self.moved(), 0);
                    unsafe {
                        CGEventSetIntegerValueField(event, kCGMouseEventDeltaX, *dx as i64);
                        CGEventSetIntegerValueField(event, kCGMouseEventDeltaY, *dy as i64);
                    }
                    Self::post(event);
                }
                InputEvent::Down { button } => {
                    let now = Instant::now();
                    let clicks = match self.last_press {
                        Some((b, at, n)) if b == *button && now.duration_since(at).as_millis() < 450 => n + 1,
                        _ => 1,
                    };
                    self.last_press = Some((*button, now, clicks));
                    self.held |= 1 << button;
                    let kind = match button {
                        0 => kCGEventLeftMouseDown,
                        2 => kCGEventRightMouseDown,
                        _ => kCGEventOtherMouseDown,
                    };
                    let event = self.mouse(kind, cg_button(*button));
                    unsafe { CGEventSetIntegerValueField(event, kCGMouseEventClickState, clicks) };
                    Self::post(event);
                }
                InputEvent::Up { button } => {
                    self.held &= !(1 << button);
                    let kind = match button {
                        0 => kCGEventLeftMouseUp,
                        2 => kCGEventRightMouseUp,
                        _ => kCGEventOtherMouseUp,
                    };
                    let clicks = self.last_press.map_or(1, |(_, _, n)| n);
                    let event = self.mouse(kind, cg_button(*button));
                    unsafe { CGEventSetIntegerValueField(event, kCGMouseEventClickState, clicks) };
                    Self::post(event);
                }
                InputEvent::Wheel { dx, dy } => {
                    // A browser's positive delta scrolls down or right; CoreGraphics' scrolls up or left. The wheel comes
                    // in Windows' units, 1.2 to a desk's pixel.
                    let pixels = |units: i16| -(units as f64 / WHEEL_PER_PIXEL).round() as i32;
                    Self::post(unsafe { CGEventCreateScrollWheelEvent2(std::ptr::null(), kCGScrollEventUnitPixel, 2, pixels(*dy), pixels(*dx), 0) });
                }
                InputEvent::Key { usage, down } => {
                    let Some(key) = key_of(*usage) else { continue };
                    let flag = modifier(key.code);
                    if *down {
                        self.flags |= flag;
                    } else {
                        self.flags &= !flag;
                    }
                    if key.code == "CapsLock" && *down {
                        self.flags ^= kCGEventFlagMaskAlphaShift;
                    }
                    let event = unsafe { CGEventCreateKeyboardEvent(std::ptr::null(), key.mac, *down) };
                    if !event.is_null() {
                        unsafe { CGEventSetFlags(event, self.flags) };
                    }
                    Self::post(event);
                }
                InputEvent::Text(text) => {
                    let units: Vec<u16> = text.encode_utf16().collect();
                    for chunk in units.chunks(20) {
                        for down in [true, false] {
                            let event = unsafe { CGEventCreateKeyboardEvent(std::ptr::null(), 0, down) };
                            if !event.is_null() {
                                unsafe { CGEventKeyboardSetUnicodeString(event, chunk.len(), chunk.as_ptr()) };
                            }
                            Self::post(event);
                        }
                    }
                }
            }
        }
        Ok(())
    }
}
