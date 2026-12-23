//! X11 capture: XDamage reports that the screen changed, MIT-SHM reads it into memory shared with the X server
//! (no copy through the socket), and OpenH264 encodes it. Nothing is read or encoded while the screen is still.
//!
//! The first change after a pause is read and encoded at once; quicker ones wait until a frame's interval has passed
//! since the last encode, so a burst of changes costs one frame per interval and the newest picture is the one sent.

use std::os::fd::AsRawFd;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use x11rb::connection::Connection;
use x11rb::protocol::damage::{self, ConnectionExt as _};
use x11rb::protocol::shm::{self, ConnectionExt as _};
use x11rb::protocol::xfixes::ConnectionExt as _;
use x11rb::protocol::xproto::ImageFormat;
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;

use crate::clock::now_us;
use crate::platform::soft::SoftEncoder;
use crate::platform::{fit, Encoded, Encoder, Sink, Stream, StreamOptions};

struct Shared {
    key: AtomicBool,
    bitrate: AtomicU32,
    max: Mutex<Option<(u16, u16)>>,
    size: Mutex<(u16, u16)>,
    stop: AtomicBool,
    /// An eventfd that wakes the capture thread for a key frame or to stop.
    wake: i32,
}

impl Shared {
    fn wake(&self) {
        let one = 1u64;
        unsafe { libc::write(self.wake, &one as *const u64 as *const libc::c_void, 8) };
    }
}

/// A System V shared memory segment the X server writes pictures into.
struct Segment {
    id: i32,
    address: *mut u8,
    size: usize,
    seg: shm::Seg,
}

// The segment's memory is only read by the capture thread that owns it.
unsafe impl Send for Segment {}

impl Segment {
    fn new(conn: &RustConnection, size: usize) -> Result<Segment, String> {
        unsafe {
            let id = libc::shmget(libc::IPC_PRIVATE, size, libc::IPC_CREAT | 0o600);
            if id < 0 {
                return Err("no shared memory for the screen".into());
            }
            let address = libc::shmat(id, std::ptr::null(), 0);
            if address as isize == -1 {
                libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());
                return Err("couldn't map shared memory for the screen".into());
            }
            let seg = conn.generate_id().map_err(|e| e.to_string())?;
            let attached = conn.shm_attach(seg, id as u32, false).map_err(|e| e.to_string()).and_then(|c| c.check().map_err(|e| e.to_string()));
            // Removed once both sides let go of it, so it can't outlive this process.
            libc::shmctl(id, libc::IPC_RMID, std::ptr::null_mut());
            if let Err(why) = attached {
                libc::shmdt(address);
                return Err(format!("the X server can't share memory with this process: {why}"));
            }
            Ok(Segment { id, address: address as *mut u8, size, seg })
        }
    }

    fn detach(self, conn: &RustConnection) {
        let _ = conn.shm_detach(self.seg);
        unsafe { libc::shmdt(self.address as *const libc::c_void) };
        let _ = self.id;
    }
}

pub struct X11Stream {
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

impl X11Stream {
    pub fn open(options: &StreamOptions, sink: Sink) -> Result<X11Stream, String> {
        if options.encoder.is_some_and(|e| e != Encoder::OpenH264) {
            return Err(format!("{} isn't on Linux yet", options.encoder.unwrap().name()));
        }
        let (conn, screen) = RustConnection::connect(None).map_err(|e| format!("no X display to share ({e}); is DISPLAY set?"))?;
        let root = conn.setup().roots[screen].root;
        let (drawable, x, y, width, height) = super::area(&conn, root, &options.source)?;
        conn.shm_query_version().map_err(|e| e.to_string())?.reply().map_err(|_| "the X server has no MIT-SHM".to_string())?;
        conn.xfixes_query_version(5, 0).map_err(|e| e.to_string())?.reply().map_err(|_| "the X server has no XFIXES".to_string())?;
        conn.damage_query_version(1, 1).map_err(|e| e.to_string())?.reply().map_err(|_| "the X server has no DAMAGE".to_string())?;
        let damage = conn.generate_id().map_err(|e| e.to_string())?;
        conn.damage_create(damage, drawable, damage::ReportLevel::NON_EMPTY).map_err(|e| e.to_string())?;
        conn.flush().map_err(|e| e.to_string())?;
        let segment = Segment::new(&conn, width as usize * height as usize * 4)?;
        let out = fit(width as u32, height as u32, options.max);
        let wake = unsafe { libc::eventfd(0, libc::EFD_NONBLOCK | libc::EFD_CLOEXEC) };
        if wake < 0 {
            return Err("no eventfd".into());
        }
        let shared = Arc::new(Shared {
            key: AtomicBool::new(true),
            bitrate: AtomicU32::new(options.bitrate),
            max: Mutex::new(options.max),
            size: Mutex::new((out.0 as u16, out.1 as u16)),
            stop: AtomicBool::new(false),
            wake,
        });
        let fps = options.fps.max(1);
        let thread = {
            let shared = shared.clone();
            let capture = Capture { conn, damage, drawable, x, y, width, height, segment: Some(segment), fps, sink, encoder: None };
            std::thread::Builder::new().name("mako-screen-x11".into()).spawn(move || capture.run(&shared)).map_err(|e| e.to_string())?
        };
        Ok(X11Stream { shared, thread: Some(thread) })
    }
}

struct Capture {
    conn: RustConnection,
    damage: u32,
    drawable: u32,
    x: i16,
    y: i16,
    width: u16,
    height: u16,
    segment: Option<Segment>,
    fps: u8,
    sink: Sink,
    encoder: Option<SoftEncoder>,
}

impl Capture {
    fn run(mut self, shared: &Shared) {
        let interval = 900_000 / self.fps as u64;
        let mut last_encode = 0u64;
        // When the screen first changed since the last read: the picture's capture time.
        let mut changed: Option<u64> = Some(now_us());
        loop {
            if shared.stop.load(Ordering::Relaxed) {
                break;
            }
            while let Ok(Some(event)) = self.conn.poll_for_event() {
                if let Event::DamageNotify(_) = event {
                    changed.get_or_insert_with(now_us);
                }
            }
            let key = shared.key.load(Ordering::Relaxed);
            let due = last_encode + interval;
            let now = now_us();
            if (changed.is_some() || key) && now >= due {
                let captured = changed.take().unwrap_or(now);
                // The interval runs from when a read starts, so a change during an encode waits only what's left of it.
                last_encode = now;
                // Clears what's been reported, so a change while reading is reported again.
                let _ = self.conn.damage_subtract(self.damage, x11rb::NONE, x11rb::NONE);
                if let Err(why) = self.frame(shared, captured) {
                    eprintln!("mako-screen: {why}");
                }
                continue;
            }
            let timeout = if changed.is_some() || key { ((due - now) / 1000).max(1) as i32 } else { -1 };
            let _ = self.conn.flush();
            let mut fds = [
                libc::pollfd { fd: self.conn.stream().as_raw_fd(), events: libc::POLLIN, revents: 0 },
                libc::pollfd { fd: shared.wake, events: libc::POLLIN, revents: 0 },
            ];
            unsafe { libc::poll(fds.as_mut_ptr(), 2, timeout) };
            if fds[1].revents != 0 {
                let mut count = 0u64;
                unsafe { libc::read(shared.wake, &mut count as *mut u64 as *mut libc::c_void, 8) };
            }
            if fds[0].revents != 0 {
                // Reads what's waiting on the socket into the connection's queue for poll_for_event.
                let _ = self.conn.poll_for_event().map(|e| {
                    if let Some(Event::DamageNotify(_)) = e {
                        changed.get_or_insert_with(now_us);
                    }
                });
            }
        }
        if let Some(segment) = self.segment.take() {
            segment.detach(&self.conn);
        }
        let _ = self.conn.damage_destroy(self.damage);
        let _ = self.conn.flush();
    }

    fn frame(&mut self, shared: &Shared, captured: u64) -> Result<(), String> {
        let segment = self.segment.as_ref().ok_or("no segment")?;
        self.conn
            .shm_get_image(self.drawable, self.x, self.y, self.width, self.height, !0, ImageFormat::Z_PIXMAP.into(), segment.seg, 0)
            .map_err(|e| e.to_string())?
            .reply()
            .map_err(|e| format!("couldn't read the screen: {e}"))?;
        let submitted = now_us();
        let bgra = unsafe { std::slice::from_raw_parts(segment.address, segment.size) };
        let out = fit(self.width as u32, self.height as u32, *shared.max.lock().unwrap());
        *shared.size.lock().unwrap() = (out.0 as u16, out.1 as u16);
        let bitrate = shared.bitrate.load(Ordering::Relaxed);
        let mut key = shared.key.swap(false, Ordering::Relaxed);
        if self.encoder.as_ref().is_none_or(|e| e.size() != out) {
            self.encoder = Some(SoftEncoder::new(out.0, out.1, self.fps, bitrate)?);
            key = true;
        }
        let encoder = self.encoder.as_mut().unwrap();
        encoder.set_bitrate(bitrate);
        let (bytes, is_key) = encoder.encode_bgra(bgra, self.width as usize * 4, self.width as usize, self.height as usize, key)?;
        if bytes.is_empty() {
            shared.key.fetch_or(key, Ordering::Relaxed);
            return Ok(());
        }
        let now = now_us();
        (self.sink)(Encoded { bytes, key: is_key, captured, encode_us: now.saturating_sub(captured) as u32, capture_us: submitted.saturating_sub(captured) as u32 });
        Ok(())
    }
}

impl Stream for X11Stream {
    fn key_frame(&self) {
        self.shared.key.store(true, Ordering::Relaxed);
        self.shared.wake();
    }

    fn set_bitrate(&self, bitrate: u32) {
        self.shared.bitrate.store(bitrate, Ordering::Relaxed);
    }

    fn resize(&self, max: Option<(u16, u16)>) {
        *self.shared.max.lock().unwrap() = max;
        self.shared.key.store(true, Ordering::Relaxed);
        self.shared.wake();
    }

    fn size(&self) -> (u16, u16) {
        *self.shared.size.lock().unwrap()
    }

    fn encoder(&self) -> Encoder {
        Encoder::OpenH264
    }
}

impl Drop for X11Stream {
    fn drop(&mut self) {
        self.shared.stop.store(true, Ordering::Relaxed);
        self.shared.wake();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        unsafe { libc::close(self.shared.wake) };
    }
}
