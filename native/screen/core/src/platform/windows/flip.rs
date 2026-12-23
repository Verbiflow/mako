//! The served side of the glass-to-glass check: a square at the display's top left, topmost, that flips black and
//! white at uneven intervals, each flip timed as it's drawn and again once the compositor has taken it.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Dwm::DwmFlush;
use windows::Win32::Graphics::Gdi::{BeginPaint, EndPaint, FillRect, GetStockObject, InvalidateRect, UpdateWindow, BLACK_BRUSH, HBRUSH, PAINTSTRUCT, WHITE_BRUSH};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW, RegisterClassW, TranslateMessage, MSG, PM_REMOVE, WM_PAINT,
    WNDCLASSW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP, WS_VISIBLE,
};

use crate::clock::now_us;

static BRIGHT: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn window(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if message == WM_PAINT {
        let mut paint = PAINTSTRUCT::default();
        let dc = BeginPaint(hwnd, &mut paint);
        let brush = GetStockObject(if BRIGHT.load(Ordering::Relaxed) { WHITE_BRUSH } else { BLACK_BRUSH });
        FillRect(dc, &paint.rcPaint, HBRUSH(brush.0));
        let _ = EndPaint(hwnd, &paint);
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, message, wparam, lparam)
}

fn pump() {
    let mut message = MSG::default();
    unsafe {
        while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
}

/// Flips for `seconds`, calling `flipped(bright, drawn, composed)` with each flip's times on the stream's clock.
pub fn flip(size: i32, seconds: u64, mut flipped: impl FnMut(bool, u64, u64)) -> Result<(), String> {
    super::dpi_aware();
    let hwnd = unsafe {
        let instance = GetModuleHandleW(None).map_err(|e| e.to_string())?;
        let class = WNDCLASSW { lpfnWndProc: Some(window), hInstance: instance.into(), lpszClassName: w!("MakoScreenFlip"), ..Default::default() };
        RegisterClassW(&class);
        CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            w!("MakoScreenFlip"),
            w!("Mako screen flip"),
            WS_POPUP | WS_VISIBLE,
            0,
            0,
            size,
            size,
            None,
            None,
            instance,
            None,
        )
        .map_err(|e| e.to_string())?
    };
    let end = Instant::now() + Duration::from_secs(seconds);
    // Uneven intervals, 200 to 400 ms, so a flip never lines up with the stream's frames the same way twice.
    let mut seed = now_us() | 1;
    while Instant::now() < end {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        let wait = Instant::now() + Duration::from_millis(200 + seed % 200);
        while Instant::now() < wait {
            pump();
            std::thread::sleep(Duration::from_millis(2));
        }
        let bright = !BRIGHT.load(Ordering::Relaxed);
        BRIGHT.store(bright, Ordering::Relaxed);
        let drawn = now_us();
        unsafe {
            let _ = InvalidateRect(hwnd, None, false);
            let _ = UpdateWindow(hwnd);
            let _ = DwmFlush();
        }
        flipped(bright, drawn, now_us());
    }
    unsafe {
        let _ = DestroyWindow(hwnd);
    }
    Ok(())
}
