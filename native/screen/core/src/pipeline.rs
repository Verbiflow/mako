//! The two ends put together, as the binary and the Node addon run them.
//!
//! A `Server` is one source on the device: one capture and encoder shared by every viewer, started with the first and
//! stopped with the last. Each viewer has its own UDP view (`net::DevicePeer`); a key frame one asks for goes to all,
//! the picture is encoded for the largest box any draws, and the bitrate is the lowest any route takes.
//!
//! A `Viewer` is one view on the viewing side: frames whole and in order go to a decoding thread, so the receiving
//! thread never waits on a decoder, and each frame's stages are timed.

use std::collections::HashMap;
use std::net::UdpSocket;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

use crate::clock::now_us;
use crate::crypto::Keys;
use crate::input::InputEvent;
use crate::net::{Candidates, DevicePeer, ViewerEvent, ViewerPeer};
use crate::platform::{self, Decoder, Encoded, Encoder, Injector, Picture, Sink, Source, Stream, StreamOptions};
use crate::session::{DeviceEvent, DeviceSession, Frame, Rate};
use crate::stats::Series;
use crate::wire::Config;

struct Peer {
    link: Arc<DevicePeer>,
    max: Option<(u16, u16)>,
    bitrate: u32,
    events: Option<JoinHandle<()>>,
}

#[derive(Default)]
pub struct ServerStats {
    pub frames: u64,
    pub keys: u64,
    pub bytes: u64,
    /// From the capture to the encoded bytes, in microseconds.
    pub encode: Series,
    /// Of that, the capture's own delay in handing the picture over.
    pub capture: Series,
}

struct Inner {
    options: StreamOptions,
    /// Whether viewers may drive this device's input.
    input: bool,
    stream: Mutex<Option<Box<dyn Stream>>>,
    peers: Mutex<HashMap<u64, Peer>>,
    injector: Mutex<Option<Box<dyn Injector>>>,
    stats: Mutex<ServerStats>,
    next_id: AtomicU64,
    ended: Ended,
}

/// Told when a viewer leaves or its input fails: the viewer's id and why.
type Ended = Box<dyn Fn(u64, &str) + Send + Sync>;

/// One viewer's link, as `Server::take_stats` reports it.
pub struct PeerStats {
    pub id: u64,
    pub rtt_us: Option<u64>,
    pub bitrate: u32,
    pub sent_bytes: u64,
}

/// One source on the device and its viewers.
#[derive(Clone)]
pub struct Server(Arc<Inner>);

impl Server {
    /// A source to serve; nothing is captured until a viewer joins. `ended` hears when a viewer's view ends, and why.
    pub fn new(options: StreamOptions, input: bool, ended: impl Fn(u64, &str) + Send + Sync + 'static) -> Server {
        Server(Arc::new(Inner {
            options,
            input,
            stream: Mutex::new(None),
            peers: Mutex::new(HashMap::new()),
            injector: Mutex::new(None),
            stats: Mutex::new(ServerStats::default()),
            next_id: AtomicU64::new(1),
            ended: Box::new(ended),
        }))
    }

    /// A viewer joins over `socket`: its view starts, and the capture with it if it's the first.
    pub fn join(&self, socket: UdpSocket, keys: Keys, candidates: Candidates, max: Option<(u16, u16)>) -> Result<u64, String> {
        let inner = &self.0;
        let id = inner.next_id.fetch_add(1, Ordering::Relaxed);
        let mut stream = inner.stream.lock().unwrap();
        if stream.is_none() {
            let options = StreamOptions { max, ..inner.options.clone() };
            *stream = Some(open(&options, self.sink())?);
        }
        let opened = stream.as_ref().unwrap();
        let (width, height) = opened.size();
        let config = Config { width, height, fps: inner.options.fps, bitrate: inner.options.bitrate, encoder: opened.encoder() as u8 };
        let floor = (inner.options.bitrate / 10).max(500_000);
        let session = DeviceSession::new(config, Rate::new(inner.options.bitrate, floor, inner.options.bitrate * 2), now_us());
        let (events, happened) = mpsc::channel();
        let link = Arc::new(DevicePeer::start(socket, keys, candidates, session, events));
        drop(stream);
        let handle = {
            let server = self.clone();
            thread::Builder::new().name("mako-screen-viewer".into()).spawn(move || server.events(id, happened)).expect("a thread")
        };
        inner.peers.lock().unwrap().insert(id, Peer { link, max, bitrate: inner.options.bitrate, events: Some(handle) });
        self.refit();
        if let Some(stream) = inner.stream.lock().unwrap().as_ref() {
            stream.key_frame();
        }
        Ok(id)
    }

    /// A viewer leaves; the capture stops with the last.
    pub fn leave(&self, id: u64) {
        let peer = self.0.peers.lock().unwrap().remove(&id);
        if let Some(mut peer) = peer {
            drop(peer.link);
            if let Some(handle) = peer.events.take() {
                if handle.thread().id() != thread::current().id() {
                    let _ = handle.join();
                }
            }
        }
        if self.0.peers.lock().unwrap().is_empty() {
            self.0.stream.lock().unwrap().take();
            self.0.injector.lock().unwrap().take();
        } else {
            self.refit();
        }
    }

    pub fn viewers(&self) -> usize {
        self.0.peers.lock().unwrap().len()
    }

    /// What it encoded since last asked, and each viewer's round trip and bitrate.
    pub fn take_stats(&self) -> (ServerStats, Vec<PeerStats>) {
        let stats = std::mem::take(&mut *self.0.stats.lock().unwrap());
        let peers = self.0.peers.lock().unwrap();
        let peers = peers.iter().map(|(id, p)| {
            let counts = p.link.counts();
            PeerStats { id: *id, rtt_us: counts.rtt_us, bitrate: counts.bitrate, sent_bytes: counts.sent_bytes }
        });
        (stats, peers.collect())
    }

    pub fn encoder(&self) -> Option<(Encoder, (u16, u16))> {
        self.0.stream.lock().unwrap().as_ref().map(|s| (s.encoder(), s.size()))
    }

    fn sink(&self) -> Sink {
        let inner = Arc::downgrade(&self.0);
        Arc::new(move |frame: Encoded| {
            let Some(inner) = inner.upgrade() else { return };
            {
                let mut stats = inner.stats.lock().unwrap();
                stats.frames += 1;
                stats.keys += frame.key as u64;
                stats.bytes += frame.bytes.len() as u64;
                stats.encode.push(frame.encode_us as u64);
                stats.capture.push(frame.capture_us as u64);
            }
            let peers: Vec<Arc<DevicePeer>> = inner.peers.lock().unwrap().values().map(|p| p.link.clone()).collect();
            for peer in peers {
                peer.frame(&frame.bytes, frame.key, frame.captured, frame.encode_us);
            }
        })
    }

    fn events(&self, id: u64, happened: Receiver<DeviceEvent>) {
        for event in happened {
            match event {
                DeviceEvent::KeyFrame => {
                    if let Some(stream) = self.0.stream.lock().unwrap().as_ref() {
                        stream.key_frame();
                    }
                }
                DeviceEvent::Input(events) => {
                    if let Err(why) = self.inject(&events) {
                        (self.0.ended)(id, &format!("input: {why}"));
                    }
                }
                DeviceEvent::Resize { width, height } => {
                    if let Some(peer) = self.0.peers.lock().unwrap().get_mut(&id) {
                        peer.max = Some((width, height));
                    }
                    self.refit();
                }
                DeviceEvent::Bitrate(bitrate) => {
                    let lowest = {
                        let mut peers = self.0.peers.lock().unwrap();
                        if let Some(peer) = peers.get_mut(&id) {
                            peer.bitrate = bitrate;
                        }
                        peers.values().map(|p| p.bitrate).min()
                    };
                    if let (Some(lowest), Some(stream)) = (lowest, self.0.stream.lock().unwrap().as_ref()) {
                        stream.set_bitrate(lowest);
                    }
                }
                DeviceEvent::Left => {
                    (self.0.ended)(id, "the viewer left");
                    let server = self.clone();
                    // Leaving joins this thread, so it's done from another.
                    thread::spawn(move || server.leave(id));
                    return;
                }
            }
        }
    }

    fn inject(&self, events: &[InputEvent]) -> Result<(), String> {
        if !self.0.input {
            return Err("this device doesn't take input from viewers".into());
        }
        let mut injector = self.0.injector.lock().unwrap();
        if injector.is_none() {
            *injector = Some(platform_injector(&self.0.options.source)?);
        }
        injector.as_mut().unwrap().apply(events)
    }

    /// Encodes for the largest box any viewer draws.
    fn refit(&self) {
        let boxes: Vec<Option<(u16, u16)>> = self.0.peers.lock().unwrap().values().map(|p| p.max).collect();
        let max = if boxes.iter().any(Option::is_none) {
            None
        } else {
            boxes.iter().flatten().copied().reduce(|a, b| (a.0.max(b.0), a.1.max(b.1)))
        };
        if let Some(stream) = self.0.stream.lock().unwrap().as_ref() {
            stream.resize(max);
        }
    }
}

fn open(options: &StreamOptions, sink: Sink) -> Result<Box<dyn Stream>, String> {
    if options.encoder == Some(Encoder::Synthetic) {
        let size = options.max.unwrap_or((1920, 1080));
        return Ok(Box::new(platform::synthetic::Synthetic::start(options.fps, options.bitrate, size, sink)));
    }
    if options.source == Source::Pattern {
        return Ok(Box::new(platform::synthetic::Pattern::start(options.fps, options.bitrate, options.max, sink)?));
    }
    platform_stream(options, sink)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn platform_stream(options: &StreamOptions, sink: Sink) -> Result<Box<dyn Stream>, String> {
    platform::open_stream(options, sink)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
fn platform_injector(source: &Source) -> Result<Box<dyn Injector>, String> {
    if *source == Source::Pattern {
        return Ok(Box::new(platform::synthetic::Ignored));
    }
    platform::open_injector(source)
}

#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
pub fn platform_decoder() -> Result<Box<dyn Decoder>, String> {
    platform::open_decoder()
}

/// A frame's stages on the viewer's clock, in microseconds.
#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub id: u32,
    pub key: bool,
    pub bytes: usize,
    /// When it was captured on the device, on this clock; none until the clocks are compared.
    pub captured: Option<u64>,
    pub encode_us: u32,
    pub first_at: u64,
    pub complete_at: u64,
    pub decoded_at: Option<u64>,
}

/// Where a viewer's frames go after decoding: shown in a window, handed to a page, or only counted.
pub trait FrameOut: Send {
    /// Each frame as it's whole, before decoding: for an out that decodes elsewhere (a page's WebCodecs).
    fn encoded(&mut self, _frame: &Frame) {}
    /// Each decoded picture, if this viewer decodes.
    fn picture(&mut self, _picture: Picture, _timing: &Timing) {}
    fn ended(&mut self, _why: &str) {}
}

#[derive(Default)]
pub struct ViewerStats {
    pub frames: u64,
    pub keys: u64,
    pub bytes: u64,
    /// Capture on the device to the frame whole here.
    pub arrival: Series,
    /// The frame whole to decoded.
    pub decode: Series,
    /// Capture on the device to decoded here.
    pub total: Series,
    pub encode: Series,
}

pub struct Viewer {
    peer: Option<ViewerPeer>,
    stats: Arc<Mutex<ViewerStats>>,
    decoding: Option<JoinHandle<()>>,
}

impl Viewer {
    /// Starts a view. With `decode`, frames are decoded here (on their own thread) and pictures go to `out`.
    pub fn start(socket: UdpSocket, keys: Keys, candidates: Candidates, decode: bool, mut out: Box<dyn FrameOut>) -> Result<Viewer, String> {
        let stats = Arc::new(Mutex::new(ViewerStats::default()));
        let (frames, queued) = mpsc::channel::<Result<Frame, String>>();
        let mut decoder = if decode { Some(platform_decoder()?) } else { None };
        let decoding = {
            let stats = stats.clone();
            thread::Builder::new()
                .name("mako-screen-decode".into())
                .spawn(move || {
                    for frame in queued {
                        let frame = match frame {
                            Ok(frame) => frame,
                            Err(why) => {
                                out.ended(&why);
                                return;
                            }
                        };
                        out.encoded(&frame);
                        let mut timing = Timing {
                            id: frame.id,
                            key: frame.key,
                            bytes: frame.bytes.len(),
                            captured: frame.captured,
                            encode_us: frame.encode_us,
                            first_at: frame.first_at,
                            complete_at: frame.complete_at,
                            decoded_at: None,
                        };
                        let picture = match decoder.as_mut() {
                            Some(decoder) => match decoder.decode(&frame.bytes) {
                                Ok(picture) => picture,
                                Err(why) => {
                                    eprintln!("mako-screen: {why}");
                                    None
                                }
                            },
                            None => None,
                        };
                        if picture.is_some() {
                            timing.decoded_at = Some(now_us());
                        }
                        {
                            let mut stats = stats.lock().unwrap();
                            stats.frames += 1;
                            stats.keys += frame.key as u64;
                            stats.bytes += frame.bytes.len() as u64;
                            stats.encode.push(frame.encode_us as u64);
                            if let Some(captured) = frame.captured {
                                stats.arrival.push(frame.complete_at.saturating_sub(captured));
                                if let Some(decoded) = timing.decoded_at {
                                    stats.total.push(decoded.saturating_sub(captured));
                                }
                            }
                            if let Some(decoded) = timing.decoded_at {
                                stats.decode.push(decoded.saturating_sub(frame.complete_at));
                            }
                        }
                        if let Some(picture) = picture {
                            out.picture(picture, &timing);
                        }
                    }
                })
                .expect("a thread")
        };
        let peer = ViewerPeer::start(socket, keys, candidates, move |event| match event {
            ViewerEvent::Frame(frame) => {
                let _ = frames.send(Ok(frame));
            }
            ViewerEvent::Ended(why) => {
                let _ = frames.send(Err(why.to_string()));
            }
        });
        Ok(Viewer { peer: Some(peer), stats, decoding: Some(decoding) })
    }

    pub fn input(&self, events: Vec<InputEvent>) {
        self.peer().input(events);
    }

    pub fn key_frame(&self) {
        self.peer().key_frame();
    }

    pub fn resize(&self, width: u16, height: u16) {
        self.peer().resize(width, height);
    }

    pub fn take_stats(&self) -> ViewerStats {
        std::mem::take(&mut *self.stats.lock().unwrap())
    }

    pub fn peer(&self) -> &ViewerPeer {
        self.peer.as_ref().expect("a viewer has its peer until dropped")
    }
}

impl Drop for Viewer {
    fn drop(&mut self) {
        // The peer's thread ends with it, closing the decoding thread's queue.
        drop(self.peer.take());
        if let Some(handle) = self.decoding.take() {
            let _ = handle.join();
        }
    }
}
