//! The C parts of Apple's frameworks this uses: CoreFoundation, CoreMedia, CoreVideo, VideoToolbox, CoreGraphics and
//! libdispatch, declared by hand rather than through generated bindings, to keep the build small.
#![allow(non_upper_case_globals, non_snake_case, dead_code)]

use std::ffi::c_void;

use objc2::encode::{Encode, Encoding, RefEncode};

pub type CFTypeRef = *const c_void;
pub type OSStatus = i32;

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct CMTime {
    pub value: i64,
    pub timescale: i32,
    pub flags: u32,
    pub epoch: i64,
}

unsafe impl Encode for CMTime {
    const ENCODING: Encoding = Encoding::Struct("?", &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING]);
}
unsafe impl RefEncode for CMTime {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
}

impl CMTime {
    pub const VALID: u32 = 1;
    pub fn new(value: i64, timescale: i32) -> CMTime {
        CMTime { value, timescale, flags: Self::VALID, epoch: 0 }
    }
    pub fn invalid() -> CMTime {
        CMTime::default()
    }
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct CGPoint {
    pub x: f64,
    pub y: f64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct CGSize {
    pub width: f64,
    pub height: f64,
}

#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct CGRect {
    pub origin: CGPoint,
    pub size: CGSize,
}

unsafe impl Encode for CGPoint {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}
unsafe impl Encode for CGSize {
    const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}
unsafe impl Encode for CGRect {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[CGPoint::ENCODING, CGSize::ENCODING]);
}

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct CMVideoDimensions {
    pub width: i32,
    pub height: i32,
}

pub const kCFNumberSInt32Type: isize = 3;
pub const kCFNumberSInt64Type: isize = 4;
pub const kCFNumberDoubleType: isize = 13;
pub const kCMVideoCodecType_H264: u32 = u32::from_be_bytes(*b"avc1");
pub const kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange: u32 = u32::from_be_bytes(*b"420v");
pub const kCVPixelFormatType_32BGRA: u32 = u32::from_be_bytes(*b"BGRA");

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    pub fn CFRelease(cf: CFTypeRef);
    pub fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
    pub static kCFBooleanTrue: CFTypeRef;
    pub static kCFBooleanFalse: CFTypeRef;
    pub static kCFTypeDictionaryKeyCallBacks: c_void;
    pub static kCFTypeDictionaryValueCallBacks: c_void;
    pub fn CFDictionaryCreateMutable(allocator: CFTypeRef, capacity: isize, keys: *const c_void, values: *const c_void) -> CFTypeRef;
    pub fn CFDictionarySetValue(dictionary: CFTypeRef, key: CFTypeRef, value: CFTypeRef);
    pub fn CFDictionaryGetValue(dictionary: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
    pub fn CFNumberCreate(allocator: CFTypeRef, kind: isize, value: *const c_void) -> CFTypeRef;
    pub fn CFNumberGetValue(number: CFTypeRef, kind: isize, value: *mut c_void) -> bool;
    pub fn CFArrayGetCount(array: CFTypeRef) -> isize;
    pub fn CFArrayGetValueAtIndex(array: CFTypeRef, index: isize) -> CFTypeRef;
}

#[link(name = "CoreMedia", kind = "framework")]
extern "C" {
    pub static kCMSampleAttachmentKey_NotSync: CFTypeRef;
    pub fn CMSampleBufferGetImageBuffer(buffer: CFTypeRef) -> CFTypeRef;
    pub fn CMSampleBufferGetSampleAttachmentsArray(buffer: CFTypeRef, create: bool) -> CFTypeRef;
    pub fn CMSampleBufferGetDataBuffer(buffer: CFTypeRef) -> CFTypeRef;
    pub fn CMSampleBufferGetFormatDescription(buffer: CFTypeRef) -> CFTypeRef;
    pub fn CMBlockBufferGetDataLength(buffer: CFTypeRef) -> usize;
    pub fn CMBlockBufferCopyDataBytes(buffer: CFTypeRef, offset: usize, length: usize, destination: *mut c_void) -> OSStatus;
    pub fn CMBlockBufferCreateWithMemoryBlock(
        allocator: CFTypeRef,
        memory: *mut c_void,
        length: usize,
        block_allocator: CFTypeRef,
        custom_source: *const c_void,
        offset: usize,
        data_length: usize,
        flags: u32,
        out: *mut CFTypeRef,
    ) -> OSStatus;
    pub fn CMBlockBufferReplaceDataBytes(source: *const c_void, destination: CFTypeRef, offset: usize, length: usize) -> OSStatus;
    pub fn CMSampleBufferCreateReady(
        allocator: CFTypeRef,
        data: CFTypeRef,
        format: CFTypeRef,
        samples: isize,
        timings: isize,
        timing: *const c_void,
        sizes: isize,
        size: *const usize,
        out: *mut CFTypeRef,
    ) -> OSStatus;
    pub fn CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
        format: CFTypeRef,
        index: usize,
        set: *mut *const u8,
        size: *mut usize,
        count: *mut usize,
        header_length: *mut i32,
    ) -> OSStatus;
    pub fn CMVideoFormatDescriptionCreateFromH264ParameterSets(
        allocator: CFTypeRef,
        count: usize,
        sets: *const *const u8,
        sizes: *const usize,
        header_length: i32,
        out: *mut CFTypeRef,
    ) -> OSStatus;
    pub fn CMVideoFormatDescriptionGetDimensions(format: CFTypeRef) -> CMVideoDimensions;
}

#[link(name = "CoreVideo", kind = "framework")]
extern "C" {
    pub static kCVPixelBufferPixelFormatTypeKey: CFTypeRef;
    pub static kCVPixelBufferIOSurfacePropertiesKey: CFTypeRef;
    pub fn CVPixelBufferGetWidth(buffer: CFTypeRef) -> usize;
    pub fn CVPixelBufferGetHeight(buffer: CFTypeRef) -> usize;
    pub fn CVPixelBufferGetIOSurface(buffer: CFTypeRef) -> CFTypeRef;
    pub fn CVPixelBufferLockBaseAddress(buffer: CFTypeRef, flags: u64) -> i32;
    pub fn CVPixelBufferUnlockBaseAddress(buffer: CFTypeRef, flags: u64) -> i32;
    pub fn CVPixelBufferGetBaseAddressOfPlane(buffer: CFTypeRef, plane: usize) -> *const u8;
    pub fn CVPixelBufferGetBytesPerRowOfPlane(buffer: CFTypeRef, plane: usize) -> usize;
}

/// Locks a pixel buffer for reading only.
pub const kCVPixelBufferLock_ReadOnly: u64 = 1;

pub type CompressionOutput = extern "C" fn(refcon: *mut c_void, frame: *mut c_void, status: OSStatus, flags: u32, sample: CFTypeRef);
pub type DecompressionOutput =
    extern "C" fn(refcon: *mut c_void, frame: *mut c_void, status: OSStatus, flags: u32, image: CFTypeRef, pts: CMTime, duration: CMTime);

#[repr(C)]
pub struct DecompressionCallback {
    pub callback: DecompressionOutput,
    pub refcon: *mut c_void,
}

#[link(name = "VideoToolbox", kind = "framework")]
extern "C" {
    pub static kVTCompressionPropertyKey_RealTime: CFTypeRef;
    pub static kVTCompressionPropertyKey_AllowFrameReordering: CFTypeRef;
    pub static kVTCompressionPropertyKey_ProfileLevel: CFTypeRef;
    pub static kVTCompressionPropertyKey_AverageBitRate: CFTypeRef;
    pub static kVTCompressionPropertyKey_MaxKeyFrameInterval: CFTypeRef;
    pub static kVTCompressionPropertyKey_ExpectedFrameRate: CFTypeRef;
    pub static kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality: CFTypeRef;
    pub static kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder: CFTypeRef;
    pub static kVTProfileLevel_H264_ConstrainedHigh_AutoLevel: CFTypeRef;
    pub static kVTVideoEncoderSpecification_EnableLowLatencyRateControl: CFTypeRef;
    pub static kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: CFTypeRef;
    pub static kVTEncodeFrameOptionKey_ForceKeyFrame: CFTypeRef;
    pub static kVTDecompressionPropertyKey_RealTime: CFTypeRef;
    pub fn VTCompressionSessionCreate(
        allocator: CFTypeRef,
        width: i32,
        height: i32,
        codec: u32,
        encoder: CFTypeRef,
        source: CFTypeRef,
        compressed_allocator: CFTypeRef,
        output: CompressionOutput,
        refcon: *mut c_void,
        out: *mut CFTypeRef,
    ) -> OSStatus;
    pub fn VTSessionSetProperty(session: CFTypeRef, key: CFTypeRef, value: CFTypeRef) -> OSStatus;
    pub fn VTSessionCopyProperty(session: CFTypeRef, key: CFTypeRef, allocator: CFTypeRef, out: *mut CFTypeRef) -> OSStatus;
    pub fn VTCompressionSessionPrepareToEncodeFrames(session: CFTypeRef) -> OSStatus;
    pub fn VTCompressionSessionEncodeFrame(
        session: CFTypeRef,
        image: CFTypeRef,
        pts: CMTime,
        duration: CMTime,
        properties: CFTypeRef,
        frame: *mut c_void,
        flags: *mut u32,
    ) -> OSStatus;
    pub fn VTCompressionSessionCompleteFrames(session: CFTypeRef, until: CMTime) -> OSStatus;
    pub fn VTCompressionSessionInvalidate(session: CFTypeRef);
    pub fn VTDecompressionSessionCreate(
        allocator: CFTypeRef,
        format: CFTypeRef,
        decoder: CFTypeRef,
        destination: CFTypeRef,
        output: *const DecompressionCallback,
        out: *mut CFTypeRef,
    ) -> OSStatus;
    pub fn VTDecompressionSessionDecodeFrame(session: CFTypeRef, sample: CFTypeRef, flags: u32, frame: *mut c_void, info: *mut u32) -> OSStatus;
    pub fn VTDecompressionSessionWaitForAsynchronousFrames(session: CFTypeRef) -> OSStatus;
    pub fn VTDecompressionSessionCanAcceptFormatDescription(session: CFTypeRef, format: CFTypeRef) -> bool;
    pub fn VTDecompressionSessionInvalidate(session: CFTypeRef);
}

pub const kCGHIDEventTap: u32 = 0;
pub const kCGEventLeftMouseDown: u32 = 1;
pub const kCGEventLeftMouseUp: u32 = 2;
pub const kCGEventRightMouseDown: u32 = 3;
pub const kCGEventRightMouseUp: u32 = 4;
pub const kCGEventMouseMoved: u32 = 5;
pub const kCGEventLeftMouseDragged: u32 = 6;
pub const kCGEventRightMouseDragged: u32 = 7;
pub const kCGEventOtherMouseDown: u32 = 25;
pub const kCGEventOtherMouseUp: u32 = 26;
pub const kCGEventOtherMouseDragged: u32 = 27;
pub const kCGMouseEventClickState: u32 = 1;
pub const kCGMouseEventDeltaX: u32 = 4;
pub const kCGMouseEventDeltaY: u32 = 5;
pub const kCGScrollEventUnitPixel: u32 = 0;
pub const kCGEventFlagMaskShift: u64 = 0x0002_0000;
pub const kCGEventFlagMaskControl: u64 = 0x0004_0000;
pub const kCGEventFlagMaskAlternate: u64 = 0x0008_0000;
pub const kCGEventFlagMaskCommand: u64 = 0x0010_0000;
pub const kCGEventFlagMaskAlphaShift: u64 = 0x0001_0000;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    pub static kCGDisplayStreamYCbCrMatrix_ITU_R_709_2: CFTypeRef;
    pub fn CGMainDisplayID() -> u32;
    pub fn CGDisplayBounds(display: u32) -> CGRect;
    pub fn CGGetActiveDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
    pub fn CGDisplayCopyDisplayMode(display: u32) -> CFTypeRef;
    pub fn CGDisplayModeGetPixelWidth(mode: CFTypeRef) -> usize;
    pub fn CGDisplayModeGetPixelHeight(mode: CFTypeRef) -> usize;
    pub fn CGDisplayModeRelease(mode: CFTypeRef);
    pub fn CGPreflightScreenCaptureAccess() -> bool;
    pub fn CGEventCreateMouseEvent(source: CFTypeRef, kind: u32, at: CGPoint, button: u32) -> CFTypeRef;
    pub fn CGEventCreateKeyboardEvent(source: CFTypeRef, key: u16, down: bool) -> CFTypeRef;
    pub fn CGEventCreateScrollWheelEvent2(source: CFTypeRef, units: u32, count: u32, wheel1: i32, wheel2: i32, wheel3: i32) -> CFTypeRef;
    pub fn CGEventKeyboardSetUnicodeString(event: CFTypeRef, length: usize, text: *const u16);
    pub fn CGEventSetIntegerValueField(event: CFTypeRef, field: u32, value: i64);
    pub fn CGEventSetFlags(event: CFTypeRef, flags: u64);
    pub fn CGEventPost(tap: u32, event: CFTypeRef);
    pub fn CGEventCreate(source: CFTypeRef) -> CFTypeRef;
    pub fn CGEventGetLocation(event: CFTypeRef) -> CGPoint;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    pub fn AXIsProcessTrusted() -> bool;
}

#[repr(C)]
#[derive(Default)]
pub struct MachTimebase {
    pub numer: u32,
    pub denom: u32,
}

extern "C" {
    pub fn mach_absolute_time() -> u64;
    pub fn mach_timebase_info(info: *mut MachTimebase) -> i32;
    pub fn dispatch_queue_create(label: *const u8, attr: *const c_void) -> *mut c_void;
    pub fn dispatch_queue_attr_make_with_qos_class(attr: *const c_void, qos: u32, priority: i32) -> *const c_void;
    pub fn dispatch_async_f(queue: *mut c_void, context: *mut c_void, work: extern "C" fn(*mut c_void));
    pub fn dispatch_release(object: *mut c_void);
    pub static _dispatch_main_q: c_void;
}

pub const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;

/// Nanoseconds in `ticks` of `mach_absolute_time`.
pub fn mach_to_ns(ticks: u64) -> u64 {
    static TIMEBASE: std::sync::OnceLock<(u64, u64)> = std::sync::OnceLock::new();
    let (numer, denom) = *TIMEBASE.get_or_init(|| {
        let mut info = MachTimebase::default();
        unsafe { mach_timebase_info(&mut info) };
        (info.numer as u64, info.denom.max(1) as u64)
    });
    (ticks as u128 * numer as u128 / denom as u128) as u64
}

/// A CoreFoundation object this owns, released when dropped.
pub struct Cf(pub CFTypeRef);

unsafe impl Send for Cf {}
unsafe impl Sync for Cf {}

impl Cf {
    /// Takes an object already retained for us (from a Create or Copy function).
    pub fn owned(object: CFTypeRef) -> Option<Cf> {
        (!object.is_null()).then_some(Cf(object))
    }
    /// Retains an object we were lent.
    pub fn retained(object: CFTypeRef) -> Option<Cf> {
        (!object.is_null()).then(|| Cf(unsafe { CFRetain(object) }))
    }
}

impl Clone for Cf {
    fn clone(&self) -> Cf {
        Cf(unsafe { CFRetain(self.0) })
    }
}

impl Drop for Cf {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) }
    }
}

pub fn number_i32(value: i32) -> Cf {
    Cf::owned(unsafe { CFNumberCreate(std::ptr::null(), kCFNumberSInt32Type, &value as *const i32 as *const c_void) }).expect("a number")
}

pub fn number_f64(value: f64) -> Cf {
    Cf::owned(unsafe { CFNumberCreate(std::ptr::null(), kCFNumberDoubleType, &value as *const f64 as *const c_void) }).expect("a number")
}

pub fn dictionary(pairs: &[(CFTypeRef, CFTypeRef)]) -> Cf {
    unsafe {
        let d = CFDictionaryCreateMutable(std::ptr::null(), 0, &kCFTypeDictionaryKeyCallBacks as *const _ as *const c_void, &kCFTypeDictionaryValueCallBacks as *const _ as *const c_void);
        for (key, value) in pairs {
            CFDictionarySetValue(d, *key, *value);
        }
        Cf::owned(d).expect("a dictionary")
    }
}
