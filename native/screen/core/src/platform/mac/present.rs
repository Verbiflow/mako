//! A window showing decoded pictures as they come: each IOSurface becomes its layer's contents, with no copy and no
//! animation, so the compositor shows it at its next refresh.

use std::ffi::c_void;
use std::ptr;
use std::sync::Mutex;

use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyObject, Bool};
use objc2::{class, msg_send};

use super::ffi::*;
use crate::platform::Picture;

struct Layer(Retained<AnyObject>);
unsafe impl Send for Layer {}
unsafe impl Sync for Layer {}

static LAYER: Mutex<Option<Layer>> = Mutex::new(None);
static PENDING: Mutex<Option<Cf>> = Mutex::new(None);
/// The picture shown now, held until the next replaces it so the decoder doesn't draw into it meanwhile.
static SHOWN: Mutex<Option<Cf>> = Mutex::new(None);

/// Opens the window on the main thread and runs the app there until the process ends. `start` runs on a new thread
/// once the window is up and gets a function that shows a picture.
pub fn run(title: &str, width: u32, height: u32, start: impl FnOnce(fn(Picture)) + Send + 'static) -> ! {
    unsafe {
        let app: Retained<AnyObject> = msg_send![class!(NSApplication), sharedApplication];
        let _: Bool = msg_send![&*app, setActivationPolicy: 0isize];
        let frame = CGRect { origin: CGPoint { x: 80.0, y: 80.0 }, size: CGSize { width: width as f64 / 2.0, height: height as f64 / 2.0 } };
        let window: Allocated<AnyObject> = msg_send![class!(NSWindow), alloc];
        // Titled, closable, miniaturizable, resizable; buffered.
        let window: Retained<AnyObject> = msg_send![window, initWithContentRect: frame, styleMask: 15usize, backing: 2usize, defer: Bool::NO];
        let title = std::ffi::CString::new(title).unwrap();
        let title: Retained<AnyObject> = msg_send![class!(NSString), stringWithUTF8String: title.as_ptr()];
        let _: () = msg_send![&*window, setTitle: &*title];
        let view: Retained<AnyObject> = msg_send![&*window, contentView];
        let _: () = msg_send![&*view, setWantsLayer: Bool::YES];
        let layer: Retained<AnyObject> = msg_send![&*view, layer];
        let gravity: Retained<AnyObject> = msg_send![class!(NSString), stringWithUTF8String: c"resizeAspect".as_ptr()];
        let _: () = msg_send![&*layer, setContentsGravity: &*gravity];
        *LAYER.lock().unwrap() = Some(Layer(layer));
        let _: () = msg_send![&*window, makeKeyAndOrderFront: ptr::null::<AnyObject>()];
        let _: () = msg_send![&*app, activateIgnoringOtherApps: Bool::YES];
        std::mem::forget(window);
        std::thread::spawn(move || start(show));
        let _: () = msg_send![&*app, run];
    }
    std::process::exit(0)
}

/// Shows a picture at the window's next refresh; one still waiting for the main thread is replaced, never queued.
fn show(picture: Picture) {
    let Some(buffer) = picture.handle else { return };
    let waiting = PENDING.lock().unwrap().replace(buffer).is_some();
    if !waiting {
        unsafe { dispatch_async_f(&_dispatch_main_q as *const _ as *mut c_void, ptr::null_mut(), on_main) };
    }
}

extern "C" fn on_main(_: *mut c_void) {
    let Some(buffer) = PENDING.lock().unwrap().take() else { return };
    let guard = LAYER.lock().unwrap();
    let Some(layer) = guard.as_ref() else { return };
    unsafe {
        let surface = CVPixelBufferGetIOSurface(buffer.0);
        if surface.is_null() {
            return;
        }
        let _: () = msg_send![class!(CATransaction), begin];
        let _: () = msg_send![class!(CATransaction), setDisableActions: Bool::YES];
        let _: () = msg_send![&*layer.0, setContents: surface as *const AnyObject];
        let _: () = msg_send![class!(CATransaction), commit];
    }
    *SHOWN.lock().unwrap() = Some(buffer);
}
