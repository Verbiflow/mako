//! mako-screen inside Node, for Mako's host: `ScreenServer` shares this device's screen with viewers, `ScreenViewer`
//! watches another's and hands its encoded frames to JavaScript. Each runs on its own threads; JavaScript only
//! starts, steers and stops them, and receives frames and events through thread-safe callbacks.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use mako_screen::crypto::{KeyPair, Keys, Role};
use mako_screen::h264;
use mako_screen::input::InputEvent;
use mako_screen::net::bind;
use mako_screen::pipeline::{FrameOut, Server, Viewer};
use mako_screen::platform::{default_bitrate, Encoder, Source, StreamOptions};
use mako_screen::session::Frame;
use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;

type Callback<T> = ThreadsafeFunction<T, (), T, Status, false>;

fn error(why: impl ToString) -> Error {
    Error::from_reason(why.to_string())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn key_from_hex(text: &str) -> Result<[u8; 32]> {
    if text.len() != 64 {
        return Err(error("a key is 64 hex digits"));
    }
    let mut key = [0u8; 32];
    for (i, byte) in key.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).map_err(|_| error("a key is 64 hex digits"))?;
    }
    Ok(key)
}

fn candidates(list: &[String]) -> Result<Vec<SocketAddr>> {
    let parsed: Vec<SocketAddr> = list.iter().filter_map(|c| c.parse().ok()).take(8).collect();
    if parsed.is_empty() {
        return Err(error("no address to reach the other end at"));
    }
    Ok(parsed)
}

#[napi(object)]
pub struct ServeOptions {
    /// "display", "display:N" or "window:ID".
    pub source: Option<String>,
    pub fps: Option<u32>,
    pub bitrate: Option<u32>,
    /// Whether viewers' input is replayed here.
    pub input: Option<bool>,
}

#[napi(object)]
pub struct Peer {
    /// The other end's public key, hex.
    pub key: String,
    /// Where it may be reached, as "host:port".
    pub candidates: Vec<String>,
    /// The largest box it draws the picture in.
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[napi(object)]
pub struct Joined {
    pub id: u32,
    /// The port this viewer's socket took.
    pub port: u32,
}

#[napi(object)]
pub struct ServerEvent {
    /// "ended" (a viewer left or stopped answering) or "input" (its input failed).
    pub kind: String,
    pub id: u32,
    pub why: String,
}

#[napi(object)]
pub struct ServerStats {
    pub frames: u32,
    pub keys: u32,
    pub bytes: f64,
    pub encoder: Option<String>,
    pub hardware: bool,
    pub width: u32,
    pub height: u32,
}

fn parse_source(text: Option<&str>) -> Result<Source> {
    match text {
        None | Some("display") => Ok(Source::Display(None)),
        Some("pattern") => Ok(Source::Pattern),
        Some(text) => match text.split_once(':') {
            Some(("display", n)) => Ok(Source::Display(Some(n.parse().map_err(|_| error("a display's number"))?))),
            Some(("window", id)) => Ok(Source::Window(id.parse().map_err(|_| error("a window's id"))?)),
            _ => Err(error(format!("unknown source {text}"))),
        },
    }
}

/// This device's screen, shared with each viewer that joins.
#[napi]
pub struct ScreenServer {
    server: Option<Server>,
    own: KeyPair,
}

#[napi]
impl ScreenServer {
    #[napi(constructor)]
    pub fn new(options: ServeOptions, events: Callback<ServerEvent>) -> Result<ScreenServer> {
        let fps = options.fps.unwrap_or(60).clamp(1, 120) as u8;
        let stream = StreamOptions {
            source: parse_source(options.source.as_deref())?,
            fps,
            bitrate: options.bitrate.unwrap_or(default_bitrate(1920, 1080, fps)),
            max: None,
            encoder: None,
        };
        let server = Server::new(stream, options.input.unwrap_or(false), move |id, why| {
            let kind = if why.starts_with("input:") { "input" } else { "ended" };
            events.call(ServerEvent { kind: kind.into(), id: id as u32, why: why.to_string() }, ThreadsafeFunctionCallMode::NonBlocking);
        });
        Ok(ScreenServer { server: Some(server), own: KeyPair::generate() })
    }

    /// This end's public key, hex, for viewers to seal to.
    #[napi(getter)]
    pub fn key(&self) -> String {
        hex(&self.own.public)
    }

    /// A viewer joins: its own socket, sealed to its key, punching towards its candidates.
    #[napi]
    pub fn join(&self, peer: Peer) -> Result<Joined> {
        let server = self.server.as_ref().ok_or_else(|| error("closed"))?;
        let theirs = key_from_hex(&peer.key)?;
        let keys = Keys::derive(&self.own, &theirs, Role::Device).map_err(|_| error("a weak key"))?;
        let socket = bind("0.0.0.0:0".parse().unwrap()).map_err(error)?;
        let port = socket.local_addr().map_err(error)?.port() as u32;
        let max = peer.width.zip(peer.height).map(|(w, h)| (w.min(65535) as u16, h.min(65535) as u16));
        let id = server.join(socket, keys, candidates(&peer.candidates)?, max).map_err(error)?;
        Ok(Joined { id: id as u32, port })
    }

    #[napi]
    pub fn leave(&self, id: u32) {
        if let Some(server) = &self.server {
            server.leave(id as u64);
        }
    }

    #[napi(getter)]
    pub fn viewers(&self) -> u32 {
        self.server.as_ref().map_or(0, |s| s.viewers() as u32)
    }

    /// What was encoded since the last call.
    #[napi]
    pub fn stats(&self) -> ServerStats {
        let Some(server) = &self.server else { return ServerStats { frames: 0, keys: 0, bytes: 0.0, encoder: None, hardware: false, width: 0, height: 0 } };
        let (stats, _) = server.take_stats();
        let encoder = server.encoder();
        ServerStats {
            frames: stats.frames as u32,
            keys: stats.keys as u32,
            bytes: stats.bytes as f64,
            encoder: encoder.map(|(e, _)| e.name().to_string()),
            hardware: encoder.is_some_and(|(e, _)| e.hardware()),
            width: encoder.map_or(0, |(_, (w, _))| w as u32),
            height: encoder.map_or(0, |(_, (_, h))| h as u32),
        }
    }

    /// Stops capturing and ends every viewer.
    #[napi]
    pub fn close(&mut self) {
        self.server = None;
    }
}

#[napi(object)]
pub struct ViewerFrame {
    /// One frame as WebCodecs takes it: H.264 units with 4-byte lengths, parameter sets left out.
    pub data: Buffer,
    /// A key frame's decoder configuration (`avcC`); none on other frames.
    pub description: Option<Buffer>,
    pub key: bool,
    pub id: u32,
    /// When the device captured it, as milliseconds before now; none until the clocks are compared.
    pub age_ms: Option<f64>,
}

#[napi(object)]
pub struct Size {
    pub width: u32,
    pub height: u32,
}

#[napi(object)]
pub struct ViewerStats {
    pub frames: u32,
    pub dropped: f64,
    pub bytes: f64,
    pub rtt_ms: Option<f64>,
    /// Capture to arrival, p50 and p90 since the last call.
    pub arrival_p50_ms: Option<f64>,
    pub arrival_p90_ms: Option<f64>,
    pub encoder: Option<String>,
    pub width: u32,
    pub height: u32,
    pub connected: Option<String>,
}

struct ToJs {
    frames: Callback<ViewerFrame>,
    ended: Arc<Mutex<Option<Callback<String>>>>,
}

impl FrameOut for ToJs {
    fn encoded(&mut self, frame: &Frame) {
        let age_ms = frame.captured.map(|c| mako_screen::clock::now_us().saturating_sub(c) as f64 / 1000.0);
        let description = if frame.key { h264::avc_config(&frame.bytes) } else { None };
        // A key frame WebCodecs can't configure from is no use to it: the next key frame will be.
        if frame.key && description.is_none() {
            return;
        }
        let data = h264::to_avcc(h264::units(&frame.bytes));
        let frame = ViewerFrame { data: data.into(), description: description.map(Into::into), key: frame.key, id: frame.id, age_ms };
        self.frames.call(frame, ThreadsafeFunctionCallMode::NonBlocking);
    }

    fn ended(&mut self, why: &str) {
        if let Some(ended) = self.ended.lock().unwrap().take() {
            ended.call(why.to_string(), ThreadsafeFunctionCallMode::NonBlocking);
        }
    }
}

/// Another device's screen: its encoded frames, for the desk to decode, and this end's input back.
#[napi]
pub struct ScreenViewer {
    own: KeyPair,
    socket: Option<std::net::UdpSocket>,
    port: u32,
    viewer: Option<Viewer>,
    frames: Option<Callback<ViewerFrame>>,
    ended: Arc<Mutex<Option<Callback<String>>>>,
}

#[napi]
impl ScreenViewer {
    /// Binds this end's socket; `frames` gets each frame as it's whole, `ended` why the view ended, once.
    #[napi(constructor)]
    pub fn new(frames: Callback<ViewerFrame>, ended: Callback<String>) -> Result<ScreenViewer> {
        let socket = bind("0.0.0.0:0".parse().unwrap()).map_err(error)?;
        let port = socket.local_addr().map_err(error)?.port() as u32;
        Ok(ScreenViewer { own: KeyPair::generate(), socket: Some(socket), port, viewer: None, frames: Some(frames), ended: Arc::new(Mutex::new(Some(ended))) })
    }

    #[napi(getter)]
    pub fn key(&self) -> String {
        hex(&self.own.public)
    }

    #[napi(getter)]
    pub fn port(&self) -> u32 {
        self.port
    }

    /// The device answered: punches towards it and starts receiving.
    #[napi]
    pub fn connect(&mut self, peer: Peer) -> Result<()> {
        let theirs = key_from_hex(&peer.key)?;
        let keys = Keys::derive(&self.own, &theirs, Role::Viewer).map_err(|_| error("a weak key"))?;
        let socket = self.socket.take().ok_or_else(|| error("already connected"))?;
        let frames = self.frames.take().ok_or_else(|| error("already connected"))?;
        let out = ToJs { frames, ended: self.ended.clone() };
        self.viewer = Some(Viewer::start(socket, keys, candidates(&peer.candidates)?, false, Box::new(out)).map_err(error)?);
        Ok(())
    }

    /// The desk's input events (screen-view's `ScreenInputEvent`), sent reliably and in order.
    #[napi]
    pub fn input(&self, events: Vec<serde_json::Value>) {
        if let Some(viewer) = &self.viewer {
            viewer.input(events.iter().filter_map(InputEvent::from_json).collect());
        }
    }

    /// Asks the device for a key frame, for a window that starts showing the stream.
    #[napi]
    pub fn key_frame(&self) {
        if let Some(viewer) = &self.viewer {
            viewer.key_frame();
        }
    }

    /// The box the picture is drawn in, in pixels: the device encodes no larger.
    #[napi]
    pub fn resize(&self, width: u32, height: u32) {
        if let Some(viewer) = &self.viewer {
            viewer.resize(width.min(65535) as u16, height.min(65535) as u16);
        }
    }

    /// The size the device encodes at now, once it has said.
    #[napi(getter)]
    pub fn size(&self) -> Option<Size> {
        let config = self.viewer.as_ref()?.peer().config()?;
        Some(Size { width: config.width as u32, height: config.height as u32 })
    }

    #[napi]
    pub fn stats(&self) -> ViewerStats {
        let Some(viewer) = &self.viewer else {
            return ViewerStats { frames: 0, dropped: 0.0, bytes: 0.0, rtt_ms: None, arrival_p50_ms: None, arrival_p90_ms: None, encoder: None, width: 0, height: 0, connected: None };
        };
        let stats = viewer.take_stats();
        let (rtt, _, _, dropped) = viewer.peer().counts();
        let config = viewer.peer().config();
        let arrival = stats.arrival.ms();
        ViewerStats {
            frames: stats.frames as u32,
            dropped: dropped as f64,
            bytes: stats.bytes as f64,
            rtt_ms: rtt.map(|r| r as f64 / 1000.0),
            arrival_p50_ms: arrival.map(|a| a.0),
            arrival_p90_ms: arrival.map(|a| a.1),
            encoder: config.and_then(|c| Encoder::from_wire(c.encoder)).map(|e| e.name().to_string()),
            width: config.map_or(0, |c| c.width as u32),
            height: config.map_or(0, |c| c.height as u32),
            connected: viewer.peer().connected().map(|a| a.to_string()),
        }
    }

    /// Ends the view: the device hears it at once.
    #[napi]
    pub fn close(&mut self) {
        // Ended by this end: nothing to tell JavaScript.
        self.ended.lock().unwrap().take();
        self.viewer = None;
        self.socket = None;
        self.frames = None;
    }
}
