//! AMF behind its C shim (`amf.cpp`): a D3D11 texture in, an H.264 unit out, on the GPU throughout.

use std::ffi::c_void;

use windows::core::Interface;
use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11Texture2D};

extern "C" {
    fn mako_amf_open(device: *mut c_void, fps: i32, bitrate: i32, error: *mut u8, error_len: usize) -> *mut c_void;
    #[allow(clippy::too_many_arguments)]
    fn mako_amf_encode(
        handle: *mut c_void,
        texture: *mut c_void,
        in_width: i32,
        in_height: i32,
        out_width: i32,
        out_height: i32,
        key: i32,
        unit: *mut *const u8,
        unit_len: *mut usize,
        error: *mut u8,
        error_len: usize,
    ) -> i32;
    fn mako_amf_bitrate(handle: *mut c_void, bitrate: i32);
    fn mako_amf_close(handle: *mut c_void);
}

fn text(error: &[u8]) -> String {
    let end = error.iter().position(|b| *b == 0).unwrap_or(error.len());
    String::from_utf8_lossy(&error[..end]).into_owned()
}

pub struct Amf(*mut c_void);

unsafe impl Send for Amf {}

impl Amf {
    pub fn open(device: &ID3D11Device, fps: u8, bitrate: u32) -> Result<Amf, String> {
        let mut error = [0u8; 256];
        let handle = unsafe { mako_amf_open(device.as_raw(), fps as i32, bitrate as i32, error.as_mut_ptr(), error.len()) };
        if handle.is_null() {
            return Err(text(&error));
        }
        Ok(Amf(handle))
    }

    /// The texture's `input` part encoded at `output`: its unit, or none if the encoder gave none in time.
    pub fn encode(&mut self, texture: &ID3D11Texture2D, input: (u32, u32), output: (u32, u32), key: bool) -> Result<Option<Vec<u8>>, String> {
        let mut error = [0u8; 256];
        let (mut unit, mut len) = (std::ptr::null(), 0usize);
        let result = unsafe {
            mako_amf_encode(
                self.0,
                texture.as_raw(),
                input.0 as i32,
                input.1 as i32,
                output.0 as i32,
                output.1 as i32,
                key as i32,
                &mut unit,
                &mut len,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        match result {
            1 => Ok(Some(unsafe { std::slice::from_raw_parts(unit, len) }.to_vec())),
            0 => Ok(None),
            _ => Err(text(&error)),
        }
    }

    pub fn set_bitrate(&mut self, bitrate: u32) {
        unsafe { mako_amf_bitrate(self.0, bitrate as i32) }
    }
}

impl Drop for Amf {
    fn drop(&mut self) {
        unsafe { mako_amf_close(self.0) }
    }
}
