//! What each platform gives: a capture that encodes on the GPU, a decoder, and input replayed as the device's own.
//!
//! A capture and its encoder are one piece per platform, so a picture stays in GPU memory from the screen to the
//! encoded bytes: ScreenCaptureKit's IOSurfaces into VideoToolbox on macOS, Windows Graphics Capture's D3D11
//! textures into AMF (or Media Foundation's hardware encoder) on Windows. Where no GPU encoder exists the picture is
//! encoded on the CPU with OpenH264 (`soft`).

use std::sync::Arc;

use crate::input::InputEvent;

#[cfg(target_os = "macos")]
pub mod mac;
#[cfg(target_os = "macos")]
pub use mac::{open_decoder, open_injector, open_stream};

#[cfg(target_os = "windows")]
pub mod windows;
#[cfg(target_os = "windows")]
pub use self::windows::{open_decoder, open_injector, open_stream};

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "linux")]
pub use linux::{open_decoder, open_injector, open_stream};

pub mod soft;

pub mod synthetic;

/// What encodes a stream, as `wire::Config` names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Encoder {
    Synthetic = 0,
    VideoToolbox = 1,
    Amf = 2,
    MediaFoundation = 3,
    Nvenc = 4,
    Vaapi = 5,
    OpenH264 = 6,
}

impl Encoder {
    pub fn name(self) -> &'static str {
        match self {
            Encoder::Synthetic => "synthetic",
            Encoder::VideoToolbox => "videotoolbox",
            Encoder::Amf => "amf",
            Encoder::MediaFoundation => "mediafoundation",
            Encoder::Nvenc => "nvenc",
            Encoder::Vaapi => "vaapi",
            Encoder::OpenH264 => "openh264",
        }
    }

    pub fn from_name(name: &str) -> Option<Encoder> {
        [Encoder::Synthetic, Encoder::VideoToolbox, Encoder::Amf, Encoder::MediaFoundation, Encoder::Nvenc, Encoder::Vaapi, Encoder::OpenH264]
            .into_iter()
            .find(|e| e.name() == name)
    }

    /// The encoder a `wire::Config` names.
    pub fn from_wire(value: u8) -> Option<Encoder> {
        [Encoder::Synthetic, Encoder::VideoToolbox, Encoder::Amf, Encoder::MediaFoundation, Encoder::Nvenc, Encoder::Vaapi, Encoder::OpenH264]
            .into_iter()
            .find(|e| *e as u8 == value)
    }

    /// Whether it runs on the GPU.
    pub fn hardware(self) -> bool {
        !matches!(self, Encoder::Synthetic | Encoder::OpenH264)
    }
}

/// One encoded frame, Annex B (`h264.rs`), with when its picture was captured and how long encoding took.
pub struct Encoded {
    pub bytes: Vec<u8>,
    pub key: bool,
    pub captured: u64,
    /// From capture to the encoded bytes, in microseconds.
    pub encode_us: u32,
    /// Of that, how long the capture took to hand the picture over, before encoding began.
    pub capture_us: u32,
}

pub type Sink = Arc<dyn Fn(Encoded) + Send + Sync>;

/// What to capture: a display (the main one without an index) or one window by its platform id. Or a moving test
/// picture encoded on the CPU, for checking the whole path where there's no screen to share (CI, a container).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Source {
    Display(Option<u32>),
    Window(u64),
    Pattern,
}

#[derive(Debug, Clone)]
pub struct StreamOptions {
    pub source: Source,
    pub fps: u8,
    pub bitrate: u32,
    /// The largest box the picture is shown in; it's encoded no larger.
    pub max: Option<(u16, u16)>,
    /// One encoder only, instead of the best this machine has.
    pub encoder: Option<Encoder>,
}

/// A capture being encoded. Dropping it stops both.
pub trait Stream: Send + Sync {
    /// Makes the next frame a key frame, encoding the last picture again at once if the screen is still.
    fn key_frame(&self);
    fn set_bitrate(&self, bitrate: u32);
    /// A new largest box; the capture scales on the GPU.
    fn resize(&self, max: Option<(u16, u16)>);
    /// The size it encodes at now.
    fn size(&self) -> (u16, u16);
    fn encoder(&self) -> Encoder;
}

/// The device's input, from a viewer's events.
pub trait Injector: Send {
    fn apply(&mut self, events: &[InputEvent]) -> Result<(), String>;
}

/// A decoded picture, as the platform keeps it, with its size.
pub struct Picture {
    pub width: u32,
    pub height: u32,
    /// The platform's handle (a CVPixelBuffer on macOS), retained, or none for a decoder that keeps the pixels itself.
    pub handle: Option<PlatformPicture>,
}

#[cfg(target_os = "macos")]
pub type PlatformPicture = mac::PixelBuffer;
#[cfg(not(target_os = "macos"))]
pub type PlatformPicture = ();

pub trait Decoder: Send {
    /// One frame's Annex B bytes, decoded now: its picture, or none while the decoder waits for a key frame.
    fn decode(&mut self, bytes: &[u8]) -> Result<Option<Picture>, String>;
    fn name(&self) -> &'static str;
}

/// The largest size within `max` with the source's shape, in even pixels (as 4:2:0 encoders need).
pub fn fit(width: u32, height: u32, max: Option<(u16, u16)>) -> (u32, u32) {
    let (mut w, mut h) = (width.max(2), height.max(2));
    if let Some((mw, mh)) = max {
        let (mw, mh) = (mw.max(2) as u32, mh.max(2) as u32);
        if w > mw || h > mh {
            let scale = (mw as f64 / w as f64).min(mh as f64 / h as f64);
            w = (w as f64 * scale).round() as u32;
            h = (h as f64 * scale).round() as u32;
        }
    }
    (w.max(2) & !1, h.max(2) & !1)
}

/// The bitrate a picture of this size starts at: about what game streaming uses for desktop content.
pub fn default_bitrate(width: u32, height: u32, fps: u8) -> u32 {
    let pixels = (width * height) as f64 * fps as f64;
    (pixels * 0.08).clamp(2_000_000.0, 40_000_000.0) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_keeps_the_shape_within_the_box() {
        assert_eq!(fit(2560, 1080, None), (2560, 1080));
        assert_eq!(fit(2560, 1080, Some((1280, 1280))), (1280, 540));
        assert_eq!(fit(3024, 1964, Some((1512, 982))), (1512, 982));
        assert_eq!(fit(1001, 501, Some((4000, 4000))), (1000, 500));
    }
}
