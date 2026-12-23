//! ScreenCaptureKit into VideoToolbox, the picture never leaving GPU memory.
//!
//! ScreenCaptureKit scales the display to the encode size and converts it to NV12 (BT.709) on the GPU, handing over
//! IOSurface-backed pixel buffers; VideoToolbox's hardware encoder reads them in place. The encoder runs in its
//! low-latency mode: no frame reordering, a key frame only when asked, rate control that emits each frame as it's
//! encoded. Frames come only when the screen changes, so a still screen costs nothing.

use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::{Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, Bool};
use objc2::{class, define_class, msg_send, AllocAnyThread, DefinedClass};

use super::ffi::*;
use crate::clock::{self, now_us};
use crate::h264;
use crate::platform::{fit, Encoded, Encoder, Sink, Source, Stream, StreamOptions};

#[link(name = "ScreenCaptureKit", kind = "framework")]
extern "C" {
    static SCStreamFrameInfoStatus: *const AnyObject;
    static SCStreamFrameInfoDisplayTime: *const AnyObject;
}

/// The last picture captured, kept so a key frame can be made at once on a still screen.
struct Last {
    buffer: Cf,
    captured: u64,
}

struct Encoding {
    session: Cf,
    width: u32,
    height: u32,
}

/// Times a frame carries through the encoder.
struct InFlight {
    captured: u64,
    submitted: u64,
}

/// What a watch gets of each captured frame: its luma plane, width, height and stride, and when it was shown.
pub type Watcher = Box<dyn Fn(&[u8], usize, usize, usize, u64) + Send + Sync>;

pub struct Shared {
    sink: Sink,
    /// Instead of encoding, hands each frame's luma to this: for measuring, not streaming.
    watcher: Option<Watcher>,
    fps: u8,
    bitrate: AtomicU32,
    key: AtomicBool,
    encoding: Mutex<Option<Encoding>>,
    last: Mutex<Option<Last>>,
    size: Mutex<(u16, u16)>,
    hardware: AtomicBool,
    frames: AtomicU32,
}

impl Shared {
    /// Encodes one captured pixel buffer, making the session again if the size changed.
    fn encode(self: &Arc<Self>, buffer: CFTypeRef, captured: u64) {
        let (width, height) = unsafe { (CVPixelBufferGetWidth(buffer) as u32, CVPixelBufferGetHeight(buffer) as u32) };
        let mut encoding = self.encoding.lock().unwrap();
        if encoding.as_ref().is_none_or(|e| e.width != width || e.height != height) {
            if let Some(old) = encoding.take() {
                unsafe { VTCompressionSessionInvalidate(old.session.0) };
            }
            match self.session(width, height) {
                Ok(session) => {
                    *encoding = Some(Encoding { session, width, height });
                    // A new session's first frame must be a key frame.
                    self.key.store(true, Ordering::Relaxed);
                }
                Err(status) => {
                    eprintln!("mako-screen: VideoToolbox refused a {width}x{height} session ({status})");
                    return;
                }
            }
        }
        let session = &encoding.as_ref().unwrap().session;
        let key = self.key.swap(false, Ordering::Relaxed);
        let properties = key.then(|| unsafe { dictionary(&[(kVTEncodeFrameOptionKey_ForceKeyFrame, kCFBooleanTrue)]) });
        let frame = self.frames.fetch_add(1, Ordering::Relaxed) as i64;
        let in_flight = Box::into_raw(Box::new(InFlight { captured, submitted: now_us() }));
        let status = unsafe {
            VTCompressionSessionEncodeFrame(
                session.0,
                buffer,
                CMTime::new(frame, self.fps as i32),
                CMTime::invalid(),
                properties.as_ref().map_or(ptr::null(), |p| p.0),
                in_flight as *mut c_void,
                ptr::null_mut(),
            )
        };
        if status != 0 {
            drop(unsafe { Box::from_raw(in_flight) });
            if key {
                self.key.store(true, Ordering::Relaxed);
            }
        }
    }

    fn session(self: &Arc<Self>, width: u32, height: u32) -> Result<Cf, OSStatus> {
        unsafe {
            let spec = dictionary(&[(kVTVideoEncoderSpecification_EnableLowLatencyRateControl, kCFBooleanTrue)]);
            let mut session: CFTypeRef = ptr::null();
            let status = VTCompressionSessionCreate(
                ptr::null(),
                width as i32,
                height as i32,
                kCMVideoCodecType_H264,
                spec.0,
                ptr::null(),
                ptr::null(),
                encoded,
                Arc::as_ptr(self) as *mut c_void,
                &mut session,
            );
            if status != 0 {
                return Err(status);
            }
            let session = Cf::owned(session).ok_or(-1)?;
            let set = |key: CFTypeRef, value: CFTypeRef| VTSessionSetProperty(session.0, key, value);
            set(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
            set(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
            set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_ConstrainedHigh_AutoLevel);
            set(kVTCompressionPropertyKey_AverageBitRate, number_i32(self.bitrate.load(Ordering::Relaxed) as i32).0);
            set(kVTCompressionPropertyKey_MaxKeyFrameInterval, number_i32(i32::MAX).0);
            set(kVTCompressionPropertyKey_ExpectedFrameRate, number_i32(self.fps as i32).0);
            set(kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, kCFBooleanTrue);
            VTCompressionSessionPrepareToEncodeFrames(session.0);
            let mut hardware: CFTypeRef = ptr::null();
            if VTSessionCopyProperty(session.0, kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, ptr::null(), &mut hardware) == 0 {
                self.hardware.store(hardware == kCFBooleanTrue, Ordering::Relaxed);
                if !hardware.is_null() {
                    CFRelease(hardware);
                }
            }
            Ok(session)
        }
    }
}

/// VideoToolbox's output: AVCC into Annex B, with the parameter sets before a key frame.
extern "C" fn encoded(refcon: *mut c_void, frame: *mut c_void, status: OSStatus, _flags: u32, sample: CFTypeRef) {
    let shared = unsafe { &*(refcon as *const Shared) };
    let in_flight = unsafe { Box::from_raw(frame as *mut InFlight) };
    if status != 0 || sample.is_null() {
        shared.key.store(true, Ordering::Relaxed);
        return;
    }
    unsafe {
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
        let key = attachments.is_null()
            || CFArrayGetCount(attachments) == 0
            || CFDictionaryGetValue(CFArrayGetValueAtIndex(attachments, 0), kCMSampleAttachmentKey_NotSync).is_null();
        let mut bytes = Vec::new();
        if key {
            let format = CMSampleBufferGetFormatDescription(sample);
            let mut count = 0usize;
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 0, ptr::null_mut(), ptr::null_mut(), &mut count, ptr::null_mut());
            for index in 0..count {
                let (mut set, mut size) = (ptr::null(), 0usize);
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, index, &mut set, &mut size, ptr::null_mut(), ptr::null_mut()) == 0 {
                    bytes.extend_from_slice(&h264::START);
                    bytes.extend_from_slice(std::slice::from_raw_parts(set, size));
                }
            }
        }
        let data = CMSampleBufferGetDataBuffer(sample);
        let len = CMBlockBufferGetDataLength(data);
        let mut avcc = vec![0u8; len];
        CMBlockBufferCopyDataBytes(data, 0, len, avcc.as_mut_ptr() as *mut c_void);
        h264::avcc_to_annex_b(&avcc, &mut bytes);
        let bytes = if key { h264::with_low_delay_sps(bytes) } else { bytes };
        let encode_us = now_us().saturating_sub(in_flight.captured) as u32;
        let capture_us = in_flight.submitted.saturating_sub(in_flight.captured) as u32;
        (shared.sink)(Encoded { bytes, key, captured: in_flight.captured, encode_us, capture_us });
    }
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and Output has no Drop.
    #[unsafe(super(objc2::runtime::NSObject))]
    #[name = "MakoScreenOutput"]
    #[ivars = Arc<Shared>]
    struct Output;

    impl Output {
        /// SCStreamOutput's one method: each captured frame, on the capture queue.
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn did_output(&self, _stream: *mut AnyObject, sample: *mut c_void, kind: isize) {
            if kind != 0 {
                return;
            }
            let shared = self.ivars();
            unsafe {
                let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
                if attachments.is_null() || CFArrayGetCount(attachments) == 0 {
                    return;
                }
                let info = CFArrayGetValueAtIndex(attachments, 0);
                let mut status = -1i32;
                let value = CFDictionaryGetValue(info, SCStreamFrameInfoStatus as CFTypeRef);
                if value.is_null() || !CFNumberGetValue(value, kCFNumberSInt32Type, &mut status as *mut i32 as *mut c_void) || status != 0 {
                    // Idle, blank or suspended: no new picture.
                    return;
                }
                let buffer = CMSampleBufferGetImageBuffer(sample);
                if buffer.is_null() {
                    return;
                }
                // When the frame was shown on the display, which is when it was captured.
                let mut shown = 0u64;
                let value = CFDictionaryGetValue(info, SCStreamFrameInfoDisplayTime as CFTypeRef);
                let captured = if !value.is_null() && CFNumberGetValue(value, kCFNumberSInt64Type, &mut shown as *mut u64 as *mut c_void) {
                    clock::ago(Duration::from_nanos(mach_to_ns(mach_absolute_time().saturating_sub(shown))))
                } else {
                    now_us()
                };
                if let Some(watcher) = &shared.watcher {
                    if let Some(buffer) = Cf::retained(buffer) {
                        super::decode::with_luma(&buffer, |luma, width, height, stride| watcher(luma, width, height, stride, captured));
                    }
                    return;
                }
                *shared.last.lock().unwrap() = Cf::retained(buffer).map(|buffer| Last { buffer, captured });
                shared.encode(buffer, captured);
            }
        }
    }
);

impl Output {
    fn new(shared: Arc<Shared>) -> Retained<Output> {
        let this = Output::alloc().set_ivars(shared);
        unsafe { msg_send![super(this), init] }
    }
}

/// A completion handler's result, waited for.
fn wait_for<T: Send + 'static>(start: impl FnOnce(mpsc::Sender<T>)) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    start(tx);
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "ScreenCaptureKit didn't answer".to_string())
}

fn error_text(error: *mut AnyObject) -> String {
    if error.is_null() {
        return "unknown error".into();
    }
    unsafe {
        let description: *mut AnyObject = msg_send![error, localizedDescription];
        let utf8: *const std::ffi::c_char = msg_send![description, UTF8String];
        std::ffi::CStr::from_ptr(utf8).to_string_lossy().into_owned()
    }
}

struct Sendable(Retained<AnyObject>);
unsafe impl Send for Sendable {}
unsafe impl Sync for Sendable {}

/// The shareable displays and windows now.
fn shareable() -> Result<Retained<AnyObject>, String> {
    let result = wait_for(|tx| {
        let tx = Mutex::new(tx);
        let block = RcBlock::new(move |content: *mut AnyObject, error: *mut AnyObject| {
            let result = unsafe { Retained::retain(content) }.map(Sendable).ok_or_else(|| error_text(error));
            let _ = tx.lock().unwrap().send(result);
        });
        unsafe {
            let _: () = msg_send![class!(SCShareableContent), getShareableContentWithCompletionHandler: &*block];
        }
    })?;
    result.map(|s| s.0).map_err(|why| format!("this device can't share its screen: {why}"))
}

fn array_items(array: *mut AnyObject) -> Vec<*mut AnyObject> {
    let count: usize = unsafe { msg_send![array, count] };
    (0..count).map(|i| unsafe { msg_send![array, objectAtIndex: i] }).collect()
}

/// The capture's content filter and its size in pixels.
fn filter(source: &Source) -> Result<(Retained<AnyObject>, u32, u32, Option<u32>), String> {
    let content = shareable()?;
    unsafe {
        let empty: *mut AnyObject = msg_send![class!(NSArray), array];
        match source {
            Source::Display(index) => {
                let displays = array_items(msg_send![&*content, displays]);
                let main = CGMainDisplayID();
                let display = match index {
                    None => displays.iter().copied().find(|d| {
                        let id: u32 = msg_send![*d, displayID];
                        id == main
                    }),
                    Some(i) => displays.get(*i as usize).copied(),
                }
                .or_else(|| displays.first().copied())
                .ok_or("this device has no display to share")?;
                let id: u32 = msg_send![display, displayID];
                let mode = CGDisplayCopyDisplayMode(id);
                let (width, height) = (CGDisplayModeGetPixelWidth(mode) as u32, CGDisplayModeGetPixelHeight(mode) as u32);
                CGDisplayModeRelease(mode);
                let filter: Allocated<AnyObject> = msg_send![class!(SCContentFilter), alloc];
                let filter: Option<Retained<AnyObject>> = msg_send![filter, initWithDisplay: display, excludingWindows: empty];
                Ok((filter.ok_or("no filter")?, width, height, Some(id)))
            }
            Source::Pattern => Err("a test pattern isn't a screen".into()),
            Source::Window(window_id) => {
                let window = array_items(msg_send![&*content, windows])
                    .into_iter()
                    .find(|w| {
                        let id: u32 = msg_send![*w, windowID];
                        id as u64 == *window_id
                    })
                    .ok_or("that window isn't open")?;
                let frame: CGRect = msg_send![window, frame];
                let filter: Allocated<AnyObject> = msg_send![class!(SCContentFilter), alloc];
                let filter: Option<Retained<AnyObject>> = msg_send![filter, initWithDesktopIndependentWindow: window];
                let filter = filter.ok_or("no filter")?;
                let scale: f32 = msg_send![&*filter, pointPixelScale];
                Ok((filter, (frame.size.width * scale as f64) as u32, (frame.size.height * scale as f64) as u32, None))
            }
        }
    }
}

fn configuration(width: u32, height: u32, fps: u8) -> Retained<AnyObject> {
    unsafe {
        let config: Retained<AnyObject> = msg_send![class!(SCStreamConfiguration), new];
        let _: () = msg_send![&*config, setWidth: width as usize];
        let _: () = msg_send![&*config, setHeight: height as usize];
        let _: () = msg_send![&*config, setMinimumFrameInterval: CMTime::new(1, fps as i32)];
        let _: () = msg_send![&*config, setPixelFormat: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange];
        let _: () = msg_send![&*config, setColorMatrix: kCGDisplayStreamYCbCrMatrix_ITU_R_709_2 as *const AnyObject];
        let _: () = msg_send![&*config, setQueueDepth: 3isize];
        let _: () = msg_send![&*config, setShowsCursor: Bool::YES];
        config
    }
}

pub struct MacStream {
    shared: Arc<Shared>,
    stream: Sendable,
    _output: Sendable,
    source: (u32, u32),
}

impl MacStream {
    pub fn open(options: &StreamOptions, sink: Sink) -> Result<MacStream, String> {
        Self::start(options, sink, None)
    }

    /// Captures as `open` does but encodes nothing, handing each frame's luma to `watcher`.
    pub fn watch(options: &StreamOptions, watcher: Watcher) -> Result<MacStream, String> {
        Self::start(options, Arc::new(|_| {}), Some(watcher))
    }

    fn start(options: &StreamOptions, sink: Sink, watcher: Option<Watcher>) -> Result<MacStream, String> {
        if options.encoder.is_some_and(|e| e != Encoder::VideoToolbox) {
            return Err(format!("{} isn't on macOS", options.encoder.unwrap().name()));
        }
        if !unsafe { CGPreflightScreenCaptureAccess() } {
            return Err("Mako needs Screen Recording permission on this Mac to share its screen".into());
        }
        let (filter, width, height, _) = filter(&options.source)?;
        let (w, h) = fit(width, height, options.max);
        let shared = Arc::new(Shared {
            sink,
            watcher,
            fps: options.fps,
            bitrate: AtomicU32::new(options.bitrate),
            key: AtomicBool::new(true),
            encoding: Mutex::new(None),
            last: Mutex::new(None),
            size: Mutex::new((w as u16, h as u16)),
            hardware: AtomicBool::new(false),
            frames: AtomicU32::new(0),
        });
        let output = Output::new(shared.clone());
        conform(AnyClass::get(c"MakoScreenOutput").unwrap(), c"SCStreamOutput");
        unsafe {
            let stream: Allocated<AnyObject> = msg_send![class!(SCStream), alloc];
            let nil: *mut AnyObject = ptr::null_mut();
            let stream: Option<Retained<AnyObject>> = msg_send![stream, initWithFilter: &*filter, configuration: &*configuration(w, h, options.fps), delegate: nil];
            let stream = stream.ok_or("ScreenCaptureKit made no stream")?;
            let attr = dispatch_queue_attr_make_with_qos_class(ptr::null(), QOS_CLASS_USER_INTERACTIVE, 0);
            let queue = dispatch_queue_create(c"mako-screen.capture".as_ptr() as *const u8, attr) as *mut AnyObject;
            let mut error: *mut AnyObject = ptr::null_mut();
            let added: Bool = msg_send![&*stream, addStreamOutput: &*output, type: 0isize, sampleHandlerQueue: queue, error: &mut error];
            if !added.as_bool() {
                return Err(format!("ScreenCaptureKit took no output: {}", error_text(error)));
            }
            let started = wait_for(|tx| {
                let tx = Mutex::new(tx);
                let block = RcBlock::new(move |error: *mut AnyObject| {
                    let _ = tx.lock().unwrap().send(if error.is_null() { Ok(()) } else { Err(error_text(error)) });
                });
                let _: () = msg_send![&*stream, startCaptureWithCompletionHandler: &*block];
            })?;
            started.map_err(|why| format!("the capture didn't start: {why}"))?;
            Ok(MacStream { shared, stream: Sendable(stream), _output: Sendable(Retained::cast_unchecked(output)), source: (width, height) })
        }
    }
}

/// Declares that `class` conforms to `protocol`, which ScreenCaptureKit checks of its outputs.
fn conform(class: &AnyClass, protocol: &std::ffi::CStr) {
    extern "C" {
        fn class_addProtocol(class: *const AnyClass, protocol: *const AnyProtocol) -> Bool;
    }
    if let Some(protocol) = AnyProtocol::get(protocol) {
        unsafe { class_addProtocol(class, protocol) };
    }
}

impl Stream for MacStream {
    fn key_frame(&self) {
        self.shared.key.store(true, Ordering::Relaxed);
        // A still screen sends no frames, so the last picture is encoded again now.
        let last = self.shared.last.lock().unwrap().as_ref().map(|l| (l.buffer.clone(), l.captured));
        if let Some((buffer, _)) = last {
            self.shared.encode(buffer.0, now_us());
        }
    }

    fn set_bitrate(&self, bitrate: u32) {
        self.shared.bitrate.store(bitrate, Ordering::Relaxed);
        if let Some(encoding) = self.shared.encoding.lock().unwrap().as_ref() {
            unsafe { VTSessionSetProperty(encoding.session.0, kVTCompressionPropertyKey_AverageBitRate, number_i32(bitrate as i32).0) };
        }
    }

    fn resize(&self, max: Option<(u16, u16)>) {
        let (w, h) = fit(self.source.0, self.source.1, max);
        let mut size = self.shared.size.lock().unwrap();
        if *size == (w as u16, h as u16) {
            return;
        }
        *size = (w as u16, h as u16);
        let block = RcBlock::new(|_error: *mut AnyObject| {});
        unsafe {
            let _: () = msg_send![&*self.stream.0, updateConfiguration: &*configuration(w, h, self.shared.fps), completionHandler: &*block];
        }
    }

    fn size(&self) -> (u16, u16) {
        *self.shared.size.lock().unwrap()
    }

    fn encoder(&self) -> Encoder {
        Encoder::VideoToolbox
    }
}

impl MacStream {
    /// Whether VideoToolbox encodes on the GPU's media engine.
    pub fn hardware(&self) -> bool {
        self.shared.hardware.load(Ordering::Relaxed)
    }
}

impl Drop for MacStream {
    fn drop(&mut self) {
        let _ = wait_for(|tx| {
            let tx = Mutex::new(tx);
            let block = RcBlock::new(move |_error: *mut AnyObject| {
                let _ = tx.lock().unwrap().send(());
            });
            unsafe {
                let _: () = msg_send![&*self.stream.0, stopCaptureWithCompletionHandler: &*block];
            }
        });
        if let Some(encoding) = self.shared.encoding.lock().unwrap().take() {
            unsafe {
                VTCompressionSessionCompleteFrames(encoding.session.0, CMTime::invalid());
                VTCompressionSessionInvalidate(encoding.session.0);
            }
        }
    }
}
