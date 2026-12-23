//! VideoToolbox's hardware decoder, into IOSurface-backed NV12 a window shows without a copy.

use std::ffi::c_void;
use std::ptr;
use std::sync::{Arc, Mutex};

use super::ffi::*;
use crate::h264;
use crate::platform::{Decoder, Picture};

/// A decoded picture, retained.
pub type PixelBuffer = Cf;

/// Reads a decoded picture's luma plane: its bytes, width, height and stride.
pub fn with_luma<T>(buffer: &PixelBuffer, read: impl FnOnce(&[u8], usize, usize, usize) -> T) -> Option<T> {
    unsafe {
        if CVPixelBufferLockBaseAddress(buffer.0, kCVPixelBufferLock_ReadOnly) != 0 {
            return None;
        }
        let (width, height) = (CVPixelBufferGetWidth(buffer.0), CVPixelBufferGetHeight(buffer.0));
        let stride = CVPixelBufferGetBytesPerRowOfPlane(buffer.0, 0);
        let luma = std::slice::from_raw_parts(CVPixelBufferGetBaseAddressOfPlane(buffer.0, 0), stride * height);
        let result = read(luma, width, height, stride);
        CVPixelBufferUnlockBaseAddress(buffer.0, kCVPixelBufferLock_ReadOnly);
        Some(result)
    }
}

struct Session {
    session: Cf,
    format: Cf,
    sps: Vec<u8>,
    pps: Vec<u8>,
}

pub struct VtDecoder {
    session: Option<Session>,
    output: Arc<Mutex<Option<Cf>>>,
    /// The callback's place for its picture; boxed so its address stays put.
    refcon: Box<Arc<Mutex<Option<Cf>>>>,
}

unsafe impl Send for VtDecoder {}

impl VtDecoder {
    pub fn new() -> VtDecoder {
        let output = Arc::new(Mutex::new(None));
        VtDecoder { refcon: Box::new(output.clone()), output, session: None }
    }

    fn open(&mut self, sps: &[u8], pps: &[u8]) -> Result<(), String> {
        unsafe {
            let sets = [sps.as_ptr(), pps.as_ptr()];
            let sizes = [sps.len(), pps.len()];
            let mut format: CFTypeRef = ptr::null();
            let status = CMVideoFormatDescriptionCreateFromH264ParameterSets(ptr::null(), 2, sets.as_ptr(), sizes.as_ptr(), 4, &mut format);
            let format = Cf::owned(format).filter(|_| status == 0).ok_or(format!("a bad parameter set ({status})"))?;
            if let Some(session) = &self.session {
                if VTDecompressionSessionCanAcceptFormatDescription(session.session.0, format.0) {
                    let session = self.session.as_mut().unwrap();
                    session.format = format;
                    session.sps = sps.to_vec();
                    session.pps = pps.to_vec();
                    return Ok(());
                }
            }
            if let Some(old) = self.session.take() {
                VTDecompressionSessionInvalidate(old.session.0);
            }
            let surface = dictionary(&[]);
            let destination = dictionary(&[
                (kCVPixelBufferPixelFormatTypeKey, number_i32(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange as i32).0),
                (kCVPixelBufferIOSurfacePropertiesKey, surface.0),
            ]);
            let callback = DecompressionCallback { callback: decoded, refcon: &*self.refcon as *const _ as *mut c_void };
            let mut session: CFTypeRef = ptr::null();
            let status = VTDecompressionSessionCreate(ptr::null(), format.0, ptr::null(), destination.0, &callback, &mut session);
            let session = Cf::owned(session).filter(|_| status == 0).ok_or(format!("VideoToolbox made no decoder ({status})"))?;
            VTSessionSetProperty(session.0, kVTDecompressionPropertyKey_RealTime, kCFBooleanTrue);
            self.session = Some(Session { session, format, sps: sps.to_vec(), pps: pps.to_vec() });
            Ok(())
        }
    }
}

impl Default for VtDecoder {
    fn default() -> Self {
        Self::new()
    }
}

extern "C" fn decoded(refcon: *mut c_void, _frame: *mut c_void, status: OSStatus, _flags: u32, image: CFTypeRef, _pts: CMTime, _duration: CMTime) {
    let output = unsafe { &*(refcon as *const Arc<Mutex<Option<Cf>>>) };
    if status == 0 {
        *output.lock().unwrap() = Cf::retained(image);
    }
}

impl Decoder for VtDecoder {
    fn decode(&mut self, bytes: &[u8]) -> Result<Option<Picture>, String> {
        let units = h264::units(bytes);
        let sps = units.iter().find(|u| h264::kind(u) == h264::NAL_SPS);
        let pps = units.iter().find(|u| h264::kind(u) == h264::NAL_PPS);
        if let (Some(sps), Some(pps)) = (sps, pps) {
            let same = self.session.as_ref().is_some_and(|s| s.sps == *sps && s.pps == *pps);
            if !same {
                self.open(sps, pps)?;
            }
        }
        let Some(session) = &self.session else { return Ok(None) };
        let avcc = h264::to_avcc(units.iter().copied());
        if avcc.is_empty() {
            return Ok(None);
        }
        unsafe {
            let mut block: CFTypeRef = ptr::null();
            let status = CMBlockBufferCreateWithMemoryBlock(ptr::null(), ptr::null_mut(), avcc.len(), ptr::null(), ptr::null(), 0, avcc.len(), 0, &mut block);
            let block = Cf::owned(block).filter(|_| status == 0).ok_or("no memory for a frame")?;
            CMBlockBufferReplaceDataBytes(avcc.as_ptr() as *const c_void, block.0, 0, avcc.len());
            let mut sample: CFTypeRef = ptr::null();
            let size = avcc.len();
            let status = CMSampleBufferCreateReady(ptr::null(), block.0, session.format.0, 1, 0, ptr::null(), 1, &size, &mut sample);
            let sample = Cf::owned(sample).filter(|_| status == 0).ok_or("no sample for a frame")?;
            // Decoded before this returns: the picture is wanted now, not batched.
            let status = VTDecompressionSessionDecodeFrame(session.session.0, sample.0, 0, ptr::null_mut(), ptr::null_mut());
            if status != 0 {
                return Err(format!("VideoToolbox couldn't decode a frame ({status})"));
            }
        }
        let picture = self.output.lock().unwrap().take();
        Ok(picture.map(|buffer| {
            let (width, height) = unsafe { (CVPixelBufferGetWidth(buffer.0) as u32, CVPixelBufferGetHeight(buffer.0) as u32) };
            Picture { width, height, handle: Some(buffer) }
        }))
    }

    fn name(&self) -> &'static str {
        "videotoolbox"
    }
}

impl Drop for VtDecoder {
    fn drop(&mut self) {
        if let Some(session) = self.session.take() {
            unsafe { VTDecompressionSessionInvalidate(session.session.0) };
        }
    }
}
