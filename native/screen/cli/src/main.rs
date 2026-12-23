//! mako-screen: the screen stream as its own process, driven with JSON lines on stdin and stdout.
//!
//!   mako-screen serve [--source display[:N]|window:ID] [--fps N] [--bitrate BPS] [--max WxH] [--encoder NAME]
//!                     [--input] [--bind ADDR]
//!   mako-screen view [--decode] [--window] [--bind ADDR]
//!   mako-screen bench [--seconds N] [--source ...] [--encoder synthetic|...] [--max WxH] [--fps N]
//!   mako-screen probe
//!   mako-screen flip [--seconds N] [--size PX]        (on the served device)
//!   mako-screen watch [--seconds N] [--fps N]         (on the viewer)
//!   mako-screen glass FLIPS SEEN [--shift-us N]
//!
//! `serve` and `view` print `{"t":"ready","key":"<hex>","port":N}` with their public key and the port their socket
//! took, then wait for `{"t":"peer","key":"<hex>","candidates":["host:port",...]}` naming the other end. A viewer
//! also takes `{"t":"input","events":[...]}` (screen-view's input events) and `{"t":"resize","width":W,"height":H}`.
//! Both print `{"t":"stats",...}` each second and `{"t":"ended","why":"..."}` at the end. The end of stdin ends them.
//!
//! `bench` runs both ends in this process over loopback and prints each stage's p50 and p90 once done: the check that
//! a change kept the stream fast. `probe` prints what this machine can do. `flip`, `watch` and `glass` measure glass to
//! glass between two machines (`docs/screen-native.md`).

mod glass;
mod usage;

use std::io::{BufRead, Write};
use std::net::SocketAddr;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use mako_screen::crypto::{KeyPair, Keys, Role};
use mako_screen::input::{usage_of, InputEvent};
use mako_screen::net::bind;
use mako_screen::pipeline::{FrameOut, Server, Timing, Viewer, ViewerStats};
use mako_screen::platform::{default_bitrate, Encoder, Picture, Source, StreamOptions};
use mako_screen::stats::Series;
use serde_json::{json, Value};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("serve") => serve(&args[1..]),
        Some("view") => view(&args[1..]),
        Some("bench") => bench(&args[1..]),
        Some("probe") => probe(),
        Some("flip") => glass::flip(&args[1..]),
        Some("watch") => glass::watch(&args[1..]),
        Some("glass") => glass::glass(&args[1..]),
        _ => Err("usage: mako-screen serve|view|bench|probe|flip|watch|glass [options]".into()),
    };
    if let Err(why) = result {
        emit(json!({ "t": "ended", "why": why }));
        std::process::exit(1);
    }
}

/// The connection commands came on with `--control`, which hears everything stdout does.
static CONTROL: std::sync::Mutex<Option<std::net::TcpStream>> = std::sync::Mutex::new(None);

fn emit(value: Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{value}");
    let _ = out.flush();
    if let Some(control) = CONTROL.lock().unwrap().as_mut() {
        let _ = writeln!(control, "{value}");
    }
}

fn flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn option<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).map(String::as_str)
}

fn parse_box(text: &str) -> Result<(u16, u16), String> {
    let (w, h) = text.split_once('x').ok_or("a box is WxH")?;
    Ok((w.parse().map_err(|_| "a box's width")?, h.parse().map_err(|_| "a box's height")?))
}

fn parse_source(text: Option<&str>) -> Result<Source, String> {
    match text {
        None | Some("display") => Ok(Source::Display(None)),
        Some(text) => match text.split_once(':') {
            Some(("display", n)) => Ok(Source::Display(Some(n.parse().map_err(|_| "a display's number")?))),
            Some(("window", id)) => Ok(Source::Window(id.parse().map_err(|_| "a window's id")?)),
            _ => Err(format!("unknown source {text}")),
        },
    }
}

fn stream_options(args: &[String]) -> Result<StreamOptions, String> {
    let fps: u8 = option(args, "--fps").map_or(Ok(60), str::parse).map_err(|_| "--fps")?;
    let max = option(args, "--max").map(parse_box).transpose()?;
    let encoder = option(args, "--encoder").map(|name| Encoder::from_name(name).ok_or(format!("unknown encoder {name}"))).transpose()?;
    let (w, h) = max.map_or((1920, 1080), |(w, h)| (w as u32, h as u32));
    let bitrate = option(args, "--bitrate").map_or(Ok(default_bitrate(w, h, fps)), str::parse).map_err(|_| "--bitrate")?;
    Ok(StreamOptions { source: parse_source(option(args, "--source"))?, fps, bitrate, max, encoder })
}

/// This machine's wall clock minus the stream's clock, so logs from two machines' clocks can be lined up: the stream
/// measures the offset between the two ends' stream clocks, and each end says how its wall clock sits on its own.
fn wall_minus_mono() -> i64 {
    let mono = mako_screen::clock::now_us() as i64;
    let wall = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_micros() as i64);
    wall - mono
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Result<[u8; 32], String> {
    if text.len() != 64 {
        return Err("a key is 64 hex digits".into());
    }
    let mut out = [0u8; 32];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).map_err(|_| "a key is hex")?;
    }
    Ok(out)
}

/// Lines of JSON from stdin, or with `--control ADDR` from the first connection to ADDR (for a process started where
/// nothing can write to its stdin, such as a scheduled task on a Windows desktop), on their own thread; the channel
/// closes when the input does.
fn commands(args: &[String]) -> Result<mpsc::Receiver<Value>, String> {
    let (tx, rx) = mpsc::channel();
    let input: Box<dyn BufRead + Send> = match option(args, "--control") {
        Some(address) => {
            let listener = std::net::TcpListener::bind(address).map_err(|e| format!("can't listen on {address}: {e}"))?;
            let (stream, _) = listener.accept().map_err(|e| e.to_string())?;
            *CONTROL.lock().unwrap() = Some(stream.try_clone().map_err(|e| e.to_string())?);
            Box::new(std::io::BufReader::new(stream))
        }
        None => Box::new(std::io::BufReader::new(std::io::stdin())),
    };
    thread::spawn(move || {
        for line in input.lines() {
            let Ok(line) = line else { break };
            match serde_json::from_str::<Value>(&line) {
                Ok(value) => {
                    if tx.send(value).is_err() {
                        break;
                    }
                }
                Err(why) => eprintln!("mako-screen: not a command: {why}"),
            }
        }
    });
    Ok(rx)
}

/// The other end's key and addresses, from its `peer` command.
fn peer(value: &Value) -> Result<([u8; 32], Vec<SocketAddr>, Option<(u16, u16)>), String> {
    let key = unhex(value["key"].as_str().ok_or("a peer has a key")?)?;
    let candidates = value["candidates"]
        .as_array()
        .ok_or("a peer has candidates")?
        .iter()
        .filter_map(|c| c.as_str()?.parse().ok())
        .collect::<Vec<SocketAddr>>();
    if candidates.is_empty() {
        return Err("a peer has at least one address".into());
    }
    let max = match (value["width"].as_u64(), value["height"].as_u64()) {
        (Some(w), Some(h)) => Some((w as u16, h as u16)),
        _ => None,
    };
    Ok((key, candidates, max))
}

fn serve(args: &[String]) -> Result<(), String> {
    let options = stream_options(args)?;
    let input = flag(args, "--input");
    let bind_at: SocketAddr = option(args, "--bind").unwrap_or("0.0.0.0:0").parse().map_err(|_| "--bind")?;
    let socket = bind(bind_at).map_err(|e| format!("no socket: {e}"))?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let own = KeyPair::generate();
    let commands = commands(args)?;
    emit(json!({ "t": "ready", "key": hex(&own.public), "port": port, "wall_minus_mono_us": wall_minus_mono() }));
    let (ended_tx, ended) = mpsc::channel::<String>();
    let server = Server::new(options, input, move |_, why| {
        let _ = ended_tx.send(why.to_string());
    });
    let mut socket = Some(socket);
    let mut usage = usage::Usage::start();
    let mut next_stats = Instant::now() + Duration::from_secs(1);
    loop {
        match commands.recv_timeout(next_stats.saturating_duration_since(Instant::now())) {
            Ok(command) if command["t"] == "peer" => {
                let (theirs, candidates, max) = peer(&command)?;
                let socket = socket.take().ok_or("one viewer per serve")?;
                let keys = Keys::derive(&own, &theirs, Role::Device).map_err(|_| "a weak key")?;
                server.join(socket, keys, candidates, max)?;
                if let Some((encoder, (w, h))) = server.encoder() {
                    emit(json!({ "t": "streaming", "encoder": encoder.name(), "hardware": encoder.hardware(), "width": w, "height": h }));
                }
            }
            Ok(_) => {}
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
        }
        if let Ok(why) = ended.try_recv() {
            if !why.starts_with("input:") {
                emit(json!({ "t": "ended", "why": why }));
                return Ok(());
            }
            eprintln!("mako-screen: {why}");
        }
        if Instant::now() >= next_stats {
            next_stats += Duration::from_secs(1);
            let (stats, peers) = server.take_stats();
            let (cpu, memory) = usage.sample();
            emit(json!({
                "t": "stats", "side": "device", "frames": stats.frames, "keys": stats.keys,
                "kbps": stats.bytes * 8 / 1000, "capture_delay_ms": ms(&stats.capture), "encode_ms": ms(&stats.encode), "cpu": cpu, "memory_mb": memory,
                "peers": peers.iter().map(|(id, rtt, bitrate, sent)| json!({ "id": id, "rtt_ms": rtt.map(|r| r as f64 / 1000.0), "bitrate": bitrate, "sent": sent })).collect::<Vec<_>>(),
            }));
        }
    }
}

fn ms(series: &Series) -> Value {
    series.ms().map_or(Value::Null, |(p50, p90)| json!({ "p50": round(p50), "p90": round(p90) }))
}

fn round(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// A browser's input event (screen-view's `ScreenInputEvent`) as the wire's.
fn input_event(value: &Value) -> Option<InputEvent> {
    let fraction = |v: &Value| Some((v.as_f64()?.clamp(0.0, 1.0) * 65535.0).round() as u16);
    let delta = |v: &Value| v.as_i64().map(|d| d.clamp(-32768, 32767) as i16);
    Some(match value["t"].as_str()? {
        "move" => InputEvent::Move { x: fraction(&value["x"])?, y: fraction(&value["y"])? },
        "nudge" => InputEvent::Nudge { dx: delta(&value["dx"])?, dy: delta(&value["dy"])? },
        "down" => InputEvent::Down { button: value["b"].as_u64()?.min(4) as u8 },
        "up" => InputEvent::Up { button: value["b"].as_u64()?.min(4) as u8 },
        "wheel" => InputEvent::Wheel { dx: delta(&value["dx"])?, dy: delta(&value["dy"])? },
        "key" => InputEvent::Key { usage: usage_of(value["code"].as_str()?)?, down: value["down"].as_bool()? },
        "text" => InputEvent::Text(value["text"].as_str()?.to_string()),
        _ => return None,
    })
}

/// Where a viewer's pictures go in this process: a window, or nowhere (counted only).
struct Shown {
    show: Option<fn(Picture)>,
    /// With `--mark`, finds the glass check's square in each decoded picture and prints when it flips.
    mark: Option<glass::Marks>,
}

impl FrameOut for Shown {
    fn picture(&mut self, picture: Picture, timing: &Timing) {
        if let Some(mark) = &mut self.mark {
            mark.picture(&picture, timing);
        }
        if let Some(show) = self.show {
            show(picture);
        }
    }
}

fn view(args: &[String]) -> Result<(), String> {
    let window = flag(args, "--window");
    if window {
        #[cfg(target_os = "macos")]
        {
            let args = args.to_vec();
            mako_screen::platform::mac::present::run("Mako screen", 1920, 1080, move |show| {
                if let Err(why) = view_with(&args, Some(show)) {
                    emit(json!({ "t": "ended", "why": why }));
                }
                std::process::exit(0);
            });
        }
        #[cfg(not(target_os = "macos"))]
        return Err("--window is only on macOS yet".into());
    }
    view_with(args, None)
}

fn view_with(args: &[String], show: Option<fn(Picture)>) -> Result<(), String> {
    let decode = flag(args, "--decode") || show.is_some();
    let bind_at: SocketAddr = option(args, "--bind").unwrap_or("0.0.0.0:0").parse().map_err(|_| "--bind")?;
    let socket = bind(bind_at).map_err(|e| format!("no socket: {e}"))?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let own = KeyPair::generate();
    let commands = commands(args)?;
    emit(json!({ "t": "ready", "key": hex(&own.public), "port": port, "wall_minus_mono_us": wall_minus_mono() }));
    let mut socket = Some(socket);
    let mut viewer: Option<Viewer> = None;
    let mut usage = usage::Usage::start();
    let mut next_stats = Instant::now() + Duration::from_secs(1);
    let mut connected = false;
    loop {
        match commands.recv_timeout(next_stats.saturating_duration_since(Instant::now())) {
            Ok(command) => match command["t"].as_str() {
                Some("peer") => {
                    let (theirs, candidates, _) = peer(&command)?;
                    let keys = Keys::derive(&own, &theirs, Role::Viewer).map_err(|_| "a weak key")?;
                    let socket = socket.take().ok_or("one device per view")?;
                    viewer = Some(Viewer::start(socket, keys, candidates, decode, Box::new(Shown { show, mark: flag(args, "--mark").then(glass::Marks::new) }))?);
                }
                Some("input") => {
                    if let Some(viewer) = &viewer {
                        let events = command["events"].as_array().map(|e| e.iter().filter_map(input_event).collect()).unwrap_or_default();
                        viewer.input(events);
                    }
                }
                Some("resize") => {
                    if let (Some(viewer), Some(w), Some(h)) = (&viewer, command["width"].as_u64(), command["height"].as_u64()) {
                        viewer.resize(w as u16, h as u16);
                    }
                }
                _ => {}
            },
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
        }
        if Instant::now() >= next_stats {
            next_stats += Duration::from_secs(1);
            let Some(viewer) = &viewer else { continue };
            if !connected {
                if let Some(at) = viewer.peer().connected() {
                    connected = true;
                    emit(json!({ "t": "connected", "peer": at.to_string() }));
                }
            }
            let stats = viewer.take_stats();
            let (rtt, offset, shown, dropped) = viewer.peer().counts();
            let (cpu, memory) = usage.sample();
            emit(viewer_stats(&stats, rtt, offset, shown, dropped, cpu, memory, viewer.peer().config()));
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn viewer_stats(stats: &ViewerStats, rtt: Option<u64>, offset: Option<i64>, shown: u64, dropped: u64, cpu: f64, memory: f64, config: Option<mako_screen::wire::Config>) -> Value {
    json!({
        "t": "stats", "side": "viewer", "frames": stats.frames, "keys": stats.keys, "kbps": stats.bytes * 8 / 1000,
        "encode_ms": ms(&stats.encode), "arrival_ms": ms(&stats.arrival), "decode_ms": ms(&stats.decode), "total_ms": ms(&stats.total),
        "rtt_ms": rtt.map(|r| r as f64 / 1000.0), "offset_ms": offset.map(|o| o as f64 / 1000.0), "shown": shown, "dropped": dropped,
        "cpu": cpu, "memory_mb": memory,
        "encoder": config.and_then(|c| [Encoder::Synthetic, Encoder::VideoToolbox, Encoder::Amf, Encoder::MediaFoundation, Encoder::Nvenc, Encoder::Vaapi, Encoder::OpenH264].into_iter().find(|e| *e as u8 == c.encoder)).map(Encoder::name),
        "size": config.map(|c| format!("{}x{}", c.width, c.height)),
    })
}

/// Both ends in this process over loopback, for a set time; then each stage's percentiles.
fn bench(args: &[String]) -> Result<(), String> {
    let seconds: u64 = option(args, "--seconds").map_or(Ok(10), str::parse).map_err(|_| "--seconds")?;
    let options = stream_options(args)?;
    let synthetic = options.encoder == Some(Encoder::Synthetic);
    let device_socket = bind("127.0.0.1:0".parse().unwrap()).map_err(|e| e.to_string())?;
    let viewer_socket = bind("127.0.0.1:0".parse().unwrap()).map_err(|e| e.to_string())?;
    let (device_at, viewer_at) = (device_socket.local_addr().unwrap(), viewer_socket.local_addr().unwrap());
    let (device_keys, viewer_keys) = (KeyPair::generate(), KeyPair::generate());
    let server = Server::new(options.clone(), false, |_, why| eprintln!("mako-screen: {why}"));
    let mut usage = usage::Usage::start();
    let viewer = Viewer::start(
        viewer_socket,
        Keys::derive(&viewer_keys, &device_keys.public, Role::Viewer).unwrap(),
        vec![device_at],
        !synthetic,
        Box::new(Shown { show: None, mark: None }),
    )?;
    server.join(device_socket, Keys::derive(&device_keys, &viewer_keys.public, Role::Device).unwrap(), vec![viewer_at], options.max)?;
    let all = Arc::new(Mutex::new(ViewerStats::default()));
    let mut device_encode = Series::default();
    let mut device_capture = Series::default();
    let mut device_frames = 0;
    let start = Instant::now();
    thread::sleep(Duration::from_millis(500));
    let _ = viewer.take_stats();
    let _ = server.take_stats();
    while start.elapsed() < Duration::from_secs(seconds) + Duration::from_millis(500) {
        thread::sleep(Duration::from_millis(250));
        let stats = viewer.take_stats();
        let mut all = all.lock().unwrap();
        all.frames += stats.frames;
        all.keys += stats.keys;
        all.bytes += stats.bytes;
        all.arrival.extend(&stats.arrival);
        all.decode.extend(&stats.decode);
        all.total.extend(&stats.total);
        all.encode.extend(&stats.encode);
        let (encoded, _) = server.take_stats();
        device_frames += encoded.frames;
        device_encode.extend(&encoded.encode);
        device_capture.extend(&encoded.capture);
    }
    let (cpu, memory) = usage.sample();
    let (rtt, _, shown, dropped) = viewer.peer().counts();
    let all = all.lock().unwrap();
    let encoder = server.encoder();
    emit(json!({
        "t": "bench", "seconds": seconds, "encoder": encoder.map(|(e, _)| e.name()), "size": encoder.map(|(_, (w, h))| format!("{w}x{h}")),
        "encoded": device_frames, "shown": all.frames, "dropped": dropped, "keys": all.keys,
        "fps": round(all.frames as f64 / seconds as f64), "kbps": all.bytes * 8 / 1000 / seconds.max(1),
        "capture_delay_ms": ms(&device_capture), "capture_to_encoded_ms": ms(&device_encode), "capture_to_arrival_ms": ms(&all.arrival),
        "decode_ms": ms(&all.decode), "capture_to_decoded_ms": ms(&all.total),
        "rtt_ms": rtt.map(|r| r as f64 / 1000.0), "cpu_both_ends": cpu, "memory_mb": memory, "all_shown": shown,
    }));
    drop(viewer);
    server.leave(1);
    Ok(())
}

fn probe() -> Result<(), String> {
    emit(json!({
        "t": "probe",
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "version": env!("CARGO_PKG_VERSION"),
    }));
    Ok(())
}
