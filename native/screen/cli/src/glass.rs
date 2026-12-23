//! The glass-to-glass check's three commands: `flip` on the served device, `watch` on the viewer, `glass` to match
//! their lines once both are done.

use mako_screen::glass::{latencies, Flip, Square};
use mako_screen::pipeline::Timing;
use mako_screen::platform::Picture;
use mako_screen::stats::Series;
use serde_json::{json, Value};

use crate::{emit, ms, option, wall_minus_mono};

/// Flips a square at the display's top left for `--seconds`, printing each flip's wall time.
pub fn flip(args: &[String]) -> Result<(), String> {
    let seconds: u64 = option(args, "--seconds").map_or(Ok(30), str::parse).map_err(|_| "--seconds")?;
    let size: i32 = option(args, "--size").map_or(Ok(240), str::parse).map_err(|_| "--size")?;
    let shift = wall_minus_mono();
    #[cfg(windows)]
    return mako_screen::platform::windows::flip::flip(size, seconds, |bright, drawn, composed| {
        emit(json!({ "t": "flip", "bright": bright, "wall_us": drawn as i64 + shift, "composed_wall_us": composed as i64 + shift }));
    });
    #[cfg(not(windows))]
    {
        let _ = (seconds, size, shift);
        Err("flip is only on Windows yet".into())
    }
}

/// Watches this display for `--seconds`: finds the flipping square, then prints the wall time each swing was shown.
pub fn watch(args: &[String]) -> Result<(), String> {
    let seconds: u64 = option(args, "--seconds").map_or(Ok(30), str::parse).map_err(|_| "--seconds")?;
    #[cfg(target_os = "macos")]
    {
        use std::sync::atomic::{AtomicU64, Ordering};
        use std::sync::{Arc, Mutex};
        use std::time::Duration;

        use mako_screen::glass::Square;
        use mako_screen::platform::mac::stream::MacStream;
        use mako_screen::platform::{Source, StreamOptions};
        let fps: u8 = option(args, "--fps").map_or(Ok(120), str::parse).map_err(|_| "--fps")?;
        let shift = wall_minus_mono();
        let square = Arc::new(Mutex::new(Square::new(8, 3_000_000)));
        let frames = Arc::new(AtomicU64::new(0));
        let (seen, counted) = (square.clone(), frames.clone());
        // A quarter of a 4K display is plenty to find a square that's tens of pixels across.
        let options = StreamOptions { source: Source::Display(None), fps, bitrate: 0, max: Some((960, 600)), encoder: None };
        let stream = MacStream::watch(
            &options,
            Box::new(move |luma, width, height, stride, at| {
                counted.fetch_add(1, Ordering::Relaxed);
                let mut square = seen.lock().unwrap();
                let was_found = square.found();
                if let Some(swing) = square.frame(luma, width, height, stride, at as i64) {
                    emit(json!({ "t": "seen", "bright": swing.bright, "wall_us": swing.at + shift }));
                }
                if !was_found && square.found() {
                    emit(json!({ "t": "found" }));
                }
            }),
        )?;
        std::thread::sleep(Duration::from_secs(seconds));
        drop(stream);
        emit(json!({ "t": "watched", "frames": frames.load(Ordering::Relaxed), "found": square.lock().unwrap().found() }));
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = seconds;
        Err("watch is only on macOS yet".into())
    }
}

/// The square in each decoded picture: when a flip was decoded, and when the frame that carries it was captured.
pub struct Marks {
    square: Square,
    shift: i64,
}

impl Marks {
    pub fn new() -> Marks {
        Marks { square: Square::new(8, 3_000_000), shift: wall_minus_mono() }
    }

    pub fn picture(&mut self, picture: &Picture, timing: &Timing) {
        let Some(decoded) = timing.decoded_at else { return };
        #[cfg(target_os = "macos")]
        let swing = picture.handle.as_ref().and_then(|buffer| {
            mako_screen::platform::mac::decode::with_luma(buffer, |luma, width, height, stride| self.square.frame(luma, width, height, stride, decoded as i64))
        });
        #[cfg(not(target_os = "macos"))]
        let swing: Option<Option<Flip>> = {
            let _ = (picture, decoded, &mut self.square);
            None
        };
        if let Some(Some(swing)) = swing {
            emit(json!({
                "t": "decoded", "bright": swing.bright, "wall_us": swing.at + self.shift,
                "captured_wall_us": timing.captured.map(|c| c as i64 + self.shift), "complete_wall_us": timing.complete_at as i64 + self.shift,
            }));
        }
    }
}

fn read_flips(path: &str, kind: &str, field: &str) -> Result<Vec<Flip>, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
    Ok(text
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line.trim_start_matches(|c: char| c != '{')).ok())
        .filter(|v| v["t"] == kind)
        .filter_map(|v| Some(Flip { at: v[field].as_i64()?, bright: v["bright"].as_bool()? }))
        .collect())
}

/// `glass FLIPS SEEN [--decoded VIEWER] --shift-us N`: each swing seen against the flip it shows, the flips' wall times
/// moved by N onto the viewer's wall clock. Prints p50 and p90 from when the square was drawn and from when it was
/// composed; with the viewer's `--mark` lines, also how long each flip took to be captured, to arrive and to be decoded.
pub fn glass(args: &[String]) -> Result<(), String> {
    let (Some(flips), Some(seen)) = (args.first(), args.get(1)) else { return Err("usage: glass FLIPS SEEN --shift-us N".into()) };
    let shift: i64 = option(args, "--shift-us").map_or(Ok(0), str::parse).map_err(|_| "--shift-us")?;
    let flips_at = |field: &str| -> Result<Vec<Flip>, String> {
        Ok(read_flips(flips, "flip", field)?.into_iter().map(|f| Flip { at: f.at + shift, ..f }).collect())
    };
    let series = |flips: &[Flip], seen: &[Flip]| {
        let mut series = Series::default();
        for latency in latencies(flips, seen, 2_000_000) {
            series.push(latency.max(0) as u64);
        }
        series
    };
    let drawn = flips_at("wall_us")?;
    let seen = read_flips(seen, "seen", "wall_us")?;
    let glass = series(&drawn, &seen);
    let mut out = json!({
        "t": "glass", "flips": drawn.len(), "seen": seen.len(), "matched": glass.len(),
        "from_drawn_ms": ms(&glass), "from_composed_ms": ms(&series(&flips_at("composed_wall_us")?, &seen)),
    });
    if let Some(viewer) = option(args, "--decoded") {
        for (name, field) in [("to_captured_ms", "captured_wall_us"), ("to_arrived_ms", "complete_wall_us"), ("to_decoded_ms", "wall_us")] {
            out[name] = ms(&series(&drawn, &read_flips(viewer, "decoded", field)?));
        }
    }
    emit(out);
    Ok(())
}
