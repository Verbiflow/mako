//! The sessions over UDP: one socket per view, hole-punched from both ends, paced on the way out.
//!
//! Each end is told the other's addresses (`Candidates`) and its public key over Mako's authenticated device link.
//! Both send hellos to every address until a sealed datagram comes back, so each side's firewall sees its own end
//! speak first and lets the answers in; nothing needs a port opened. The first address a sealed datagram comes from is
//! the one used, and a later one from another address moves the view there (a laptop changing networks).

use std::io;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::clock::now_us;
use crate::crypto::{Keys, Opener, Sealer};
use crate::input::InputEvent;
use crate::session::{encode, DeviceEvent, DeviceSession, Frame, ViewerSession};
use crate::wire::{Message, DATAGRAM};

/// A socket for one view: large buffers for a key frame's burst, and marked as interactive video, which Wi-Fi
/// queues ahead of bulk traffic.
pub fn bind(address: SocketAddr) -> io::Result<UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let socket = Socket::new(Domain::for_address(address), Type::DGRAM, Some(Protocol::UDP))?;
    let _ = socket.set_recv_buffer_size(4 << 20);
    let _ = socket.set_send_buffer_size(4 << 20);
    if address.is_ipv4() {
        // DSCP AF41, interactive video.
        let _ = socket.set_tos(0x88);
    }
    socket.bind(&address.into())?;
    Ok(socket.into())
}

/// Where the other end may be: its addresses, each with the port its view's socket took.
pub type Candidates = Vec<SocketAddr>;

/// What both ends share: the socket, the sealing half of the keys and where the other end was last heard from.
struct Link {
    socket: UdpSocket,
    sealer: Mutex<(Sealer, Vec<u8>)>,
    peer: Mutex<Option<SocketAddr>>,
    candidates: Candidates,
    closed: AtomicBool,
    sent_bytes: std::sync::atomic::AtomicU64,
}

impl Link {
    fn send(&self, plaintext: &[u8]) {
        let Some(peer) = *self.peer.lock().unwrap() else { return };
        self.send_to(plaintext, peer);
    }

    fn send_to(&self, plaintext: &[u8], to: SocketAddr) {
        let mut guard = self.sealer.lock().unwrap();
        let (sealer, buffer) = &mut *guard;
        sealer.seal(plaintext, buffer);
        debug_assert!(buffer.len() <= DATAGRAM);
        self.sent_bytes.fetch_add(buffer.len() as u64, Ordering::Relaxed);
        // A full send buffer or an unreachable address loses this datagram, as the route would; the session repairs it.
        let _ = self.socket.send_to(buffer, to);
    }

    fn send_all(&self, datagrams: &[Vec<u8>]) {
        for datagram in datagrams {
            self.send(datagram);
        }
    }

    /// Hellos to every candidate, until the other end is heard from.
    fn punch(&self, viewer: bool) {
        if self.peer.lock().unwrap().is_some() {
            return;
        }
        let hello = encode(&Message::Hello { viewer });
        for candidate in &self.candidates {
            self.send_to(&hello, *candidate);
        }
    }

    /// The next sealed datagram from the other end, opened, waiting at most `wait`; it moves the view to the address
    /// it came from.
    fn receive<'a>(&self, opener: &mut Opener, buffer: &'a mut [u8], wait: Duration) -> Option<&'a [u8]> {
        let _ = self.socket.set_read_timeout(Some(wait.max(Duration::from_micros(200))));
        let (len, from) = self.socket.recv_from(buffer).ok()?;
        let plaintext = opener.open(&mut buffer[..len])?;
        let mut peer = self.peer.lock().unwrap();
        if *peer != Some(from) {
            *peer = Some(from);
        }
        Some(plaintext)
    }
}

/// Spaces a large frame's datagrams in bursts at a set rate, so a key frame doesn't overrun a switch's or a Wi-Fi
/// radio's buffer. Most frames of a desktop fit one burst and go at once: pacing them would only add latency.
struct Pacer {
    /// The time one burst takes at the pacing rate.
    gap: Duration,
    burst: usize,
}

impl Pacer {
    fn new(rate_bits: u64, burst: usize) -> Pacer {
        let burst_bits = (burst * DATAGRAM * 8) as u64;
        Pacer { gap: Duration::from_nanos(burst_bits * 1_000_000_000 / rate_bits.max(1)), burst }
    }
}

impl Pacer {
    fn send(&self, link: &Link, datagrams: &[Vec<u8>], newer: &Receiver<Vec<Vec<u8>>>) -> Option<Vec<Vec<u8>>> {
        if datagrams.len() <= self.burst {
            link.send_all(datagrams);
            return None;
        }
        let gap = self.gap;
        let start = Instant::now();
        for (i, chunk) in datagrams.chunks(self.burst).enumerate() {
            link.send_all(chunk);
            // A newer frame waiting means this one is late already: the rest goes at once, then the newer one.
            if let Ok(next) = newer.try_recv() {
                for rest in datagrams.chunks(self.burst).skip(i + 1) {
                    link.send_all(rest);
                }
                return Some(next);
            }
            sleep_until(start + gap * (i as u32 + 1));
        }
        None
    }
}

/// Sleeps to `deadline` closely: the OS's sleep for most of it, then a short spin, since a timer slice can be longer
/// than the gap between two bursts.
fn sleep_until(deadline: Instant) {
    loop {
        let now = Instant::now();
        if now >= deadline {
            return;
        }
        let left = deadline - now;
        if left > Duration::from_micros(1_500) {
            thread::sleep(left - Duration::from_micros(1_000));
        } else {
            thread::yield_now();
        }
    }
}

/// The rate a large frame's bursts go at: well under a LAN's or a tailnet's capacity, well over any picture's bitrate.
const PACING_BITS: u64 = 400_000_000;

/// What the device's view counts, for its stats.
#[derive(Debug, Default, Clone, Copy)]
pub struct LinkCounts {
    pub sent_bytes: u64,
    pub rtt_us: Option<u64>,
    pub bitrate: u32,
}

/// The device's end of one view over UDP.
pub struct DevicePeer {
    link: Arc<Link>,
    session: Arc<Mutex<DeviceSession>>,
    frames: Option<Sender<Vec<Vec<u8>>>>,
    threads: Vec<JoinHandle<()>>,
}

impl DevicePeer {
    /// Starts the view on `socket`; what the viewer asks for (a key frame, input, a new size, a bitrate) comes on
    /// `events`, and `Left` when it leaves or goes silent.
    pub fn start(socket: UdpSocket, keys: Keys, candidates: Candidates, session: DeviceSession, events: Sender<DeviceEvent>) -> DevicePeer {
        let Keys { sealer, mut opener } = keys;
        let link = Arc::new(Link {
            socket,
            sealer: Mutex::new((sealer, Vec::with_capacity(DATAGRAM))),
            peer: Mutex::new(None),
            candidates,
            closed: AtomicBool::new(false),
            sent_bytes: Default::default(),
        });
        let session = Arc::new(Mutex::new(session));
        let (frames, queued) = mpsc::channel::<Vec<Vec<u8>>>();
        let pacer = Pacer::new(PACING_BITS, 16);
        let sending = {
            let link = link.clone();
            thread::Builder::new()
                .name("mako-screen-send".into())
                .spawn(move || {
                    let mut next = queued.recv().ok();
                    while let Some(datagrams) = next.take() {
                        next = pacer.send(&link, &datagrams, &queued).or_else(|| queued.recv().ok());
                    }
                })
                .expect("a thread")
        };
        let receiving = {
            let (link, session) = (link.clone(), session.clone());
            thread::Builder::new()
                .name("mako-screen-receive".into())
                .spawn(move || {
                    let mut buffer = vec![0u8; 2048];
                    let mut next_punch = Instant::now();
                    while !link.closed.load(Ordering::Relaxed) {
                        if Instant::now() >= next_punch {
                            link.punch(false);
                            next_punch = Instant::now() + Duration::from_millis(50);
                        }
                        let message = link.receive(&mut opener, &mut buffer, Duration::from_millis(20)).and_then(|p| Message::decode(p).ok());
                        let now = now_us();
                        let mut session = session.lock().unwrap();
                        let (out, happened) = match message {
                            Some(message) => session.receive(message, now),
                            None => (Vec::new(), Vec::new()),
                        };
                        let due = session.tick(now);
                        let gone = session.gone(now);
                        drop(session);
                        link.send_all(&out);
                        link.send_all(&due);
                        for event in happened {
                            let left = event == DeviceEvent::Left;
                            let _ = events.send(event);
                            if left {
                                return;
                            }
                        }
                        if gone {
                            let _ = events.send(DeviceEvent::Left);
                            return;
                        }
                    }
                })
                .expect("a thread")
        };
        DevicePeer { link, session, frames: Some(frames), threads: vec![sending, receiving] }
    }

    /// An encoded frame, sent paced.
    pub fn frame(&self, bytes: &[u8], key: bool, captured: u64, encode_us: u32) {
        let datagrams = self.session.lock().unwrap().frame(bytes, key, captured, encode_us, now_us());
        if let Some(frames) = &self.frames {
            let _ = frames.send(datagrams);
        }
    }

    pub fn wants_key(&self) -> bool {
        self.session.lock().unwrap().wants_key()
    }

    pub fn counts(&self) -> LinkCounts {
        let session = self.session.lock().unwrap();
        LinkCounts { sent_bytes: self.link.sent_bytes.load(Ordering::Relaxed), rtt_us: session.clock.rtt, bitrate: session.rate.bitrate }
    }

    pub fn connected(&self) -> Option<SocketAddr> {
        *self.link.peer.lock().unwrap()
    }
}

impl Drop for DevicePeer {
    fn drop(&mut self) {
        self.link.send(&encode(&Message::Bye));
        self.link.closed.store(true, Ordering::Relaxed);
        self.frames = None;
        for thread in self.threads.drain(..) {
            let _ = thread.join();
        }
    }
}

/// The viewer's end of one view over UDP.
pub struct ViewerPeer {
    link: Arc<Link>,
    session: Arc<Mutex<ViewerSession>>,
    thread: Option<JoinHandle<()>>,
}

/// What the viewer's end reports besides frames.
pub enum ViewerEvent {
    Frame(Frame),
    /// The device stopped answering, or said goodbye.
    Ended(&'static str),
}

impl ViewerPeer {
    /// Starts the view; each frame whole and in order, or its end, goes to `sink` on the view's own thread, which
    /// should hand it on quickly.
    pub fn start(socket: UdpSocket, keys: Keys, candidates: Candidates, mut sink: impl FnMut(ViewerEvent) + Send + 'static) -> ViewerPeer {
        let Keys { sealer, mut opener } = keys;
        let link = Arc::new(Link {
            socket,
            sealer: Mutex::new((sealer, Vec::with_capacity(DATAGRAM))),
            peer: Mutex::new(None),
            candidates,
            closed: AtomicBool::new(false),
            sent_bytes: Default::default(),
        });
        let session = Arc::new(Mutex::new(ViewerSession::new(now_us())));
        let thread = {
            let (link, session) = (link.clone(), session.clone());
            thread::Builder::new()
                .name("mako-screen-view".into())
                .spawn(move || {
                    let mut buffer = vec![0u8; 2048];
                    let mut next_punch = Instant::now();
                    while !link.closed.load(Ordering::Relaxed) {
                        if Instant::now() >= next_punch {
                            link.punch(true);
                            next_punch = Instant::now() + Duration::from_millis(50);
                        }
                        let wait = {
                            let now = now_us();
                            Duration::from_micros(session.lock().unwrap().next_tick(now).saturating_sub(now))
                        };
                        let opened = link.receive(&mut opener, &mut buffer, wait.min(Duration::from_millis(50)));
                        let message = opened.map(Message::decode);
                        let now = now_us();
                        let mut guard = session.lock().unwrap();
                        let bye = matches!(message, Some(Ok(Message::Bye)));
                        let (mut out, mut frames) = match message {
                            Some(Ok(message)) => guard.receive(message, now),
                            _ => (Vec::new(), Vec::new()),
                        };
                        let (due, more) = guard.tick(now);
                        out.extend(due);
                        frames.extend(more);
                        let gone = guard.gone(now);
                        drop(guard);
                        link.send_all(&out);
                        for frame in frames {
                            sink(ViewerEvent::Frame(frame));
                        }
                        if bye || gone {
                            sink(ViewerEvent::Ended(if bye { "the device ended the view" } else { "the device stopped answering" }));
                            return;
                        }
                    }
                })
                .expect("a thread")
        };
        ViewerPeer { link, session, thread: Some(thread) }
    }

    /// The viewer's input, sent now and again until the device has it.
    pub fn input(&self, events: Vec<InputEvent>) {
        let datagrams = self.session.lock().unwrap().input(events, now_us());
        self.link.send_all(&datagrams);
    }

    /// Asks for a key frame now: a new window showing the stream starts from one.
    pub fn key_frame(&self) {
        self.link.send(&encode(&Message::KeyRequest));
    }

    /// The box the viewer draws in.
    pub fn resize(&self, width: u16, height: u16) {
        self.link.send(&encode(&Message::Resize { width, height }));
    }

    /// The round trip, the clocks' offset, and frames shown and dropped so far.
    pub fn counts(&self) -> (Option<u64>, Option<i64>, u64, u64) {
        let session = self.session.lock().unwrap();
        (session.clock.rtt, session.clock.offset, session.shown, session.dropped)
    }

    pub fn config(&self) -> Option<crate::wire::Config> {
        self.session.lock().unwrap().config
    }

    pub fn connected(&self) -> Option<SocketAddr> {
        *self.link.peer.lock().unwrap()
    }
}

impl Drop for ViewerPeer {
    fn drop(&mut self) {
        self.link.send(&encode(&Message::Bye));
        self.link.closed.store(true, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Waits for `receiver`'s next value until `deadline`.
pub fn recv_until<T>(receiver: &Receiver<T>, deadline: Instant) -> Result<T, RecvTimeoutError> {
    receiver.recv_timeout(deadline.saturating_duration_since(Instant::now()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::{KeyPair, Role};
    use crate::session::Rate;
    use crate::wire::Config;

    #[test]
    fn a_view_runs_over_real_sockets() {
        let device_keys = KeyPair::generate();
        let viewer_keys = KeyPair::generate();
        let device_socket = bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let viewer_socket = bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let device_at = device_socket.local_addr().unwrap();
        let viewer_at = viewer_socket.local_addr().unwrap();
        let config = Config { width: 640, height: 360, fps: 60, bitrate: 2_000_000, encoder: 0 };
        let (events, happened) = mpsc::channel();
        let device = DevicePeer::start(
            device_socket,
            Keys::derive(&device_keys, &viewer_keys.public, Role::Device).unwrap(),
            vec![viewer_at],
            DeviceSession::new(config, Rate::new(2_000_000, 500_000, 4_000_000), now_us()),
            events,
        );
        let (frames, shown) = mpsc::channel();
        let viewer = ViewerPeer::start(viewer_socket, Keys::derive(&viewer_keys, &device_keys.public, Role::Viewer).unwrap(), vec![device_at], move |event| {
            if let ViewerEvent::Frame(frame) = event {
                let _ = frames.send(frame);
            }
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        while device.connected().is_none() || viewer.connected().is_none() {
            assert!(Instant::now() < deadline, "the two ends found each other");
            thread::sleep(Duration::from_millis(5));
        }
        let big: Vec<u8> = (0..200_000u32).map(|i| i as u8).collect();
        device.frame(&big, true, now_us(), 1_000);
        device.frame(b"small", false, now_us(), 1_000);
        let first = recv_until(&shown, deadline).unwrap();
        assert!(first.key);
        assert_eq!(first.bytes, big);
        assert_eq!(recv_until(&shown, deadline).unwrap().bytes, b"small");
        viewer.input(vec![InputEvent::Key { usage: 4, down: true }]);
        loop {
            match recv_until(&happened, deadline).unwrap() {
                DeviceEvent::Input(events) => {
                    assert_eq!(events, vec![InputEvent::Key { usage: 4, down: true }]);
                    break;
                }
                _ => continue,
            }
        }
        drop(viewer);
        loop {
            if recv_until(&happened, deadline).unwrap() == DeviceEvent::Left {
                break;
            }
        }
    }
}
