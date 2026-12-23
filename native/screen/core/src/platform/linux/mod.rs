//! Linux on X11: the screen read through shared memory when XDamage says it changed (`capture`), encoded with
//! OpenH264, and the viewer's input replayed with XTest (`input`).
//!
//! VAAPI or NVENC encoding and PipeWire capture on Wayland are still to come; until then a Linux device encodes on
//! the CPU and a Wayland session without Xwayland's root window can't be shared.

mod capture;
mod input;

use crate::platform::{Decoder, Injector, Sink, Source, Stream, StreamOptions};

pub fn open_stream(options: &StreamOptions, sink: Sink) -> Result<Box<dyn Stream>, String> {
    Ok(Box::new(capture::X11Stream::open(options, sink)?))
}

pub fn open_injector(source: &Source) -> Result<Box<dyn Injector>, String> {
    Ok(Box::new(input::X11Injector::open(source)?))
}

pub fn open_decoder() -> Result<Box<dyn Decoder>, String> {
    Ok(Box::new(crate::platform::soft::SoftDecoder::new()?))
}

/// Where a source is on the X screen, in pixels, and what to read it from: a monitor of the root window, or a
/// window itself.
pub(crate) fn area(
    conn: &x11rb::rust_connection::RustConnection,
    root: u32,
    source: &Source,
) -> Result<(u32, i16, i16, u16, u16), String> {
    use x11rb::protocol::randr::ConnectionExt as _;
    use x11rb::protocol::xproto::ConnectionExt as _;
    match source {
        Source::Display(index) => {
            let monitors = conn.randr_get_monitors(root, true).ok().and_then(|c| c.reply().ok()).map(|r| r.monitors).unwrap_or_default();
            let chosen = match index {
                Some(i) => monitors.get(*i as usize),
                None => monitors.iter().find(|m| m.primary).or(monitors.first()),
            };
            match chosen {
                Some(m) => Ok((root, m.x, m.y, m.width, m.height)),
                None if index.is_none() || *index == Some(0) => {
                    let geometry = conn.get_geometry(root).map_err(|e| e.to_string())?.reply().map_err(|e| e.to_string())?;
                    Ok((root, 0, 0, geometry.width, geometry.height))
                }
                None => Err(format!("there's no display {}", index.unwrap())),
            }
        }
        Source::Pattern => Err("a test pattern isn't a screen".into()),
        Source::Window(id) => {
            let window = *id as u32;
            let geometry = conn.get_geometry(window).map_err(|e| e.to_string())?.reply().map_err(|_| "that window isn't open".to_string())?;
            Ok((window, 0, 0, geometry.width, geometry.height))
        }
    }
}
