//! Windows: Windows Graphics Capture into AMF on the GPU (`capture`, `amf`), OpenH264 where there's no AMD GPU, and
//! SendInput for the viewer's pointer and keys (`input`).

mod amf;
mod capture;
mod input;
pub mod flip;

use crate::platform::{Decoder, Injector, Sink, Source, Stream, StreamOptions};

pub fn open_stream(options: &StreamOptions, sink: Sink) -> Result<Box<dyn Stream>, String> {
    Ok(Box::new(capture::WinStream::open(options, sink)?))
}

pub fn open_injector(source: &Source) -> Result<Box<dyn Injector>, String> {
    Ok(Box::new(input::WinInjector::open(source)?))
}

pub fn open_decoder() -> Result<Box<dyn Decoder>, String> {
    Ok(Box::new(crate::platform::soft::SoftDecoder::new()?))
}

/// Pixels, not the scaled points a DPI-unaware process sees, for monitor rectangles and input positions alike.
fn dpi_aware() {
    use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    });
}

/// The monitor a display source names: the primary one, or the nth.
fn monitor(index: Option<u32>) -> Result<windows::Win32::Graphics::Gdi::HMONITOR, String> {
    use windows::Win32::Foundation::{BOOL, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, MonitorFromPoint, HDC, HMONITOR, MONITOR_DEFAULTTOPRIMARY};
    dpi_aware();
    let Some(index) = index else { return Ok(unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) }) };
    unsafe extern "system" fn each(monitor: HMONITOR, _: HDC, _: *mut RECT, found: LPARAM) -> BOOL {
        (*(found.0 as *mut Vec<HMONITOR>)).push(monitor);
        true.into()
    }
    let mut found: Vec<HMONITOR> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut found as *mut _ as isize));
    }
    found.get(index as usize).copied().ok_or_else(|| format!("there's no display {index}"))
}
