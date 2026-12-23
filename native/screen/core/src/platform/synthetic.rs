//! A stand-in for a capture and its encoder: frames of an encoder's usual sizes at a steady rate, for measuring the
//! transport alone. Its bytes aren't H.264, so a viewer passes them by its decoder.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crate::clock::now_us;
use crate::platform::{Encoded, Encoder, Sink, Stream};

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
