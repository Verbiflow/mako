//! macOS: ScreenCaptureKit and VideoToolbox (`stream`), VideoToolbox's decoder (`decode`), CoreGraphics' input.

pub mod decode;
mod ffi;
mod input;
pub mod present;
pub mod stream;

pub use decode::{PixelBuffer, VtDecoder};
pub use stream::MacStream;

use crate::platform::{Decoder, Injector, Sink, Source, Stream, StreamOptions};

pub fn open_stream(options: &StreamOptions, sink: Sink) -> Result<Box<dyn Stream>, String> {
    Ok(Box::new(MacStream::open(options, sink)?))
}

pub fn open_injector(source: &Source) -> Result<Box<dyn Injector>, String> {
    Ok(Box::new(input::MacInjector::open(source)?))
}

pub fn open_decoder() -> Result<Box<dyn Decoder>, String> {
    Ok(Box::new(VtDecoder::new()))
}
