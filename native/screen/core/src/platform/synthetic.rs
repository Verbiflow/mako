//! Stand-ins for a screen. `Synthetic` sends frames of an encoder's usual sizes at a steady rate, for measuring the
//! transport alone; its bytes aren't H.264, so a viewer passes them by its decoder. `Pattern` draws a moving picture
//! and encodes it with OpenH264, so the whole path, decoders included, can be checked where there's no screen.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crate::clock::now_us;
use crate::input::InputEvent;
use crate::platform::soft::SoftEncoder;
use crate::platform::{fit, Encoded, Encoder, Injector, Sink, Stream};
use std::sync::Mutex;

pub struct Synthetic {
    key: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    bitrate: Arc<AtomicU32>,
    size: (u16, u16),
}

impl Synthetic {
    pub fn start(fps: u8, bitrate: u32, size: (u16, u16), sink: Sink) -> Synthetic {
        let key = Arc::new(AtomicBool::new(true));
        let stop = Arc::new(AtomicBool::new(false));
        let rate = Arc::new(AtomicU32::new(bitrate));
        {
            let (key, stop, rate) = (key.clone(), stop.clone(), rate.clone());
            thread::spawn(move || {
                let interval = Duration::from_secs(1) / fps.max(1) as u32;
                let start = Instant::now();
                let mut frame = 0u32;
                while !stop.load(Ordering::Relaxed) {
                    let is_key = key.swap(false, Ordering::Relaxed);
                    let per_frame = rate.load(Ordering::Relaxed) / 8 / fps.max(1) as u32;
                    let len = if is_key { per_frame * 8 } else { per_frame / 2 + (frame.wrapping_mul(2_654_435_761) % per_frame.max(1)) };
                    let mut bytes = vec![0u8; len.max(16) as usize];
                    bytes[..4].copy_from_slice(&frame.to_be_bytes());
                    sink(Encoded { bytes, key: is_key, captured: now_us(), encode_us: 0, capture_us: 0 });
                    frame += 1;
                    if let Some(wait) = (start + interval * frame).checked_duration_since(Instant::now()) {
                        thread::sleep(wait);
                    }
                }
            });
        }
        Synthetic { key, stop, bitrate: rate, size }
    }
}

impl Stream for Synthetic {
    fn key_frame(&self) {
        self.key.store(true, Ordering::Relaxed);
    }
    fn set_bitrate(&self, bitrate: u32) {
        self.bitrate.store(bitrate, Ordering::Relaxed);
    }
    fn resize(&self, _max: Option<(u16, u16)>) {}
    fn size(&self) -> (u16, u16) {
        self.size
    }
    fn encoder(&self) -> Encoder {
        Encoder::Synthetic
    }
}

impl Drop for Synthetic {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// The test picture's own size: a bar sweeping across a gradient.
const PATTERN: (u32, u32) = (640, 360);

pub struct Pattern {
    key: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    bitrate: Arc<AtomicU32>,
    size: Arc<Mutex<(u16, u16)>>,
}

impl Pattern {
    pub fn start(fps: u8, bitrate: u32, max: Option<(u16, u16)>, sink: Sink) -> Result<Pattern, String> {
        let (w, h) = fit(PATTERN.0, PATTERN.1, max);
        let mut encoder = SoftEncoder::new(w, h, fps, bitrate)?;
        let key = Arc::new(AtomicBool::new(true));
        let stop = Arc::new(AtomicBool::new(false));
        let rate = Arc::new(AtomicU32::new(bitrate));
        let size = Arc::new(Mutex::new((w as u16, h as u16)));
        {
            let (key, stop, rate) = (key.clone(), stop.clone(), rate.clone());
            thread::Builder::new()
                .name("mako-screen-pattern".into())
                .spawn(move || {
                    let interval = Duration::from_secs(1) / fps.max(1) as u32;
                    let start = Instant::now();
                    let (pw, ph) = (PATTERN.0 as usize, PATTERN.1 as usize);
                    let mut bgra = vec![0u8; pw * ph * 4];
                    let mut frame = 0u32;
                    while !stop.load(Ordering::Relaxed) {
                        let bar = (frame as usize * 8) % pw;
                        for y in 0..ph {
                            for x in 0..pw {
                                let i = (y * pw + x) * 4;
                                let lit = x.abs_diff(bar) < 24;
                                bgra[i] = if lit { 255 } else { (x * 255 / pw) as u8 };
                                bgra[i + 1] = if lit { 255 } else { (y * 255 / ph) as u8 };
                                bgra[i + 2] = if lit { 255 } else { 96 };
                            }
                        }
                        let captured = now_us();
                        encoder.set_bitrate(rate.load(Ordering::Relaxed));
                        let force = key.swap(false, Ordering::Relaxed);
                        if let Ok((bytes, is_key)) = encoder.encode_bgra(&bgra, pw * 4, pw, ph, force) {
                            if !bytes.is_empty() {
                                let encode_us = now_us().saturating_sub(captured) as u32;
                                sink(Encoded { bytes, key: is_key, captured, encode_us, capture_us: 0 });
                            }
                        }
                        frame += 1;
                        if let Some(wait) = (start + interval * frame).checked_duration_since(Instant::now()) {
                            thread::sleep(wait);
                        }
                    }
                })
                .map_err(|e| e.to_string())?;
        }
        Ok(Pattern { key, stop, bitrate: rate, size })
    }
}

impl Stream for Pattern {
    fn key_frame(&self) {
        self.key.store(true, Ordering::Relaxed);
    }
    fn set_bitrate(&self, bitrate: u32) {
        self.bitrate.store(bitrate, Ordering::Relaxed);
    }
    fn resize(&self, _max: Option<(u16, u16)>) {}
    fn size(&self) -> (u16, u16) {
        *self.size.lock().unwrap()
    }
    fn encoder(&self) -> Encoder {
        Encoder::OpenH264
    }
}

impl Drop for Pattern {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// Input for a picture that isn't a screen: taken and dropped.
pub struct Ignored;

impl Injector for Ignored {
    fn apply(&mut self, _events: &[InputEvent]) -> Result<(), String> {
        Ok(())
    }
}
