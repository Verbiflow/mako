//! Windows Graphics Capture into the GPU's encoder.
//!
//! Each frame the compositor makes arrives as a D3D11 texture on a capture thread (a free-threaded frame pool, so no
//! message loop). It's copied into a texture this owns, on the GPU, and encoded at once from there: AMF converts and
//! scales it to NV12 and encodes it without the picture leaving GPU memory. With no AMD GPU, the copy is read back
//! and OpenH264 encodes it on the CPU. Frames come only when the picture changes; the newest is kept so a key frame
//! can be made at once on a still screen.
//!
//! Windows hands over every frame it composes, at the display's rate. The first change after a pause is encoded at
//! once; changes that come quicker than the stream's frame rate wait, newest first, until a frame's interval has
//! passed since the last encode. Asking Windows itself for fewer frames (`MinUpdateInterval`) instead holds each
//! change back by up to an interval.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::Duration;

use windows::core::Interface;
use windows::Foundation::{TimeSpan, TypedEventHandler};
use windows::Graphics::Capture::{Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Win32::Foundation::{HMODULE, HWND};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Texture2D, D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE,
    D3D11_BOX, D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ, D3D11_MAPPED_SUBRESOURCE, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC,
    D3D11_USAGE_DEFAULT, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

use super::amf::Amf;
use crate::clock::{self, now_us};
use crate::h264;
use crate::platform::soft::SoftEncoder;
use crate::platform::{fit, Encoded, Encoder, Sink, Source, Stream, StreamOptions};

/// The GPU objects, used from the capture thread and from a viewer asking for a key frame. The device is
/// free-threaded and its immediate context is made thread-safe (`SetMultithreadProtected`), so both may.
struct Gpu {
    device: ID3D11Device,
    context: ID3D11DeviceContext,
}

unsafe impl Send for Gpu {}
unsafe impl Sync for Gpu {}

enum Coder {
    Amf(Amf),
    // Boxed: OpenH264's planes make it far larger than the AMF variant.
    Soft { encoder: Box<SoftEncoder>, staging: Option<(ID3D11Texture2D, u32, u32)> },
}

unsafe impl Send for Coder {}

struct Latest {
    texture: ID3D11Texture2D,
    width: u32,
    height: u32,
    captured: u64,
    /// Whether this picture has been encoded since it was copied.
    encoded: bool,
}

unsafe impl Send for Latest {}

struct Shared {
    gpu: Gpu,
    sink: Sink,
    fps: u8,
    bitrate: AtomicU32,
    key: AtomicBool,
    max: Mutex<Option<(u16, u16)>>,
    size: Mutex<(u16, u16)>,
    /// The newest picture and the encoder, locked together: an encode reads the one and drives the other.
    work: Mutex<(Option<Latest>, Option<Coder>)>,
    choice: Option<Encoder>,
    kind: Mutex<Encoder>,
    /// When the last frame was encoded, and whether a newer picture waits for its turn.
    last_encode: AtomicU64,
    waiting: Mutex<bool>,
    wake: Condvar,
}

impl Shared {
    /// A captured texture: copied into the newest picture, then encoded.
    fn arrived(&self, texture: &ID3D11Texture2D, width: u32, height: u32, captured: u64) -> Result<(), String> {
        let mut work = self.work.lock().unwrap();
        let reuse = work.0.as_ref().is_some_and(|l| l.width == width && l.height == height);
        if !reuse {
            work.0 = Some(Latest { texture: self.texture(width, height, false)?, width, height, captured, encoded: false });
        }
        let latest = work.0.as_mut().unwrap();
        latest.captured = captured;
        latest.encoded = false;
        let region = D3D11_BOX { left: 0, top: 0, front: 0, right: width, bottom: height, back: 1 };
        unsafe { self.gpu.context.CopySubresourceRegion(&latest.texture, 0, 0, 0, 0, texture, 0, Some(&region)) };
        if now_us().saturating_sub(self.last_encode.load(Ordering::Relaxed)) >= self.interval() {
            return self.encode(&mut work);
        }
        *self.waiting.lock().unwrap() = true;
        self.wake.notify_one();
        Ok(())
    }

    fn interval(&self) -> u64 {
        // A little under the frame rate's interval, so frames composed on the display's beat aren't skipped by jitter.
        900_000 / self.fps.max(1) as u64
    }

    /// Encodes a picture that came too soon once its turn comes, unless a newer one already took it. Ends with the
    /// stream.
    fn pace(shared: Weak<Shared>) {
        loop {
            let Some(this) = shared.upgrade() else { return };
            let mut waiting = this.waiting.lock().unwrap();
            if !*waiting {
                let (still, _) = this.wake.wait_timeout(waiting, Duration::from_millis(500)).unwrap();
                waiting = still;
                if !*waiting {
                    continue;
                }
            }
            *waiting = false;
            drop(waiting);
            let due = this.last_encode.load(Ordering::Relaxed) + this.interval();
            let now = now_us();
            if due > now {
                std::thread::sleep(Duration::from_micros(due - now));
            }
            let mut work = this.work.lock().unwrap();
            if work.0.as_ref().is_some_and(|l| !l.encoded) {
                if let Err(why) = this.encode(&mut work) {
                    eprintln!("mako-screen: {why}");
                }
            }
        }
    }

    fn texture(&self, width: u32, height: u32, staging: bool) -> Result<ID3D11Texture2D, String> {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: width,
            Height: height,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: if staging { D3D11_USAGE_STAGING } else { D3D11_USAGE_DEFAULT },
            // AMF's converter reads it as a shader resource.
            BindFlags: if staging { 0 } else { (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0) as u32 },
            CPUAccessFlags: if staging { D3D11_CPU_ACCESS_READ.0 as u32 } else { 0 },
            MiscFlags: 0,
        };
        let mut texture = None;
        unsafe { self.gpu.device.CreateTexture2D(&desc, None, Some(&mut texture)) }.map_err(|e| format!("no texture: {e}"))?;
        texture.ok_or_else(|| "no texture".into())
    }

    /// Encodes the newest picture at the size the viewers draw, falling back from AMF to the CPU if AMF fails.
    fn encode(&self, work: &mut (Option<Latest>, Option<Coder>)) -> Result<(), String> {
        let Some(latest) = work.0.as_mut() else { return Ok(()) };
        latest.encoded = true;
        self.last_encode.store(now_us(), Ordering::Relaxed);
        let latest = &*latest;
        let (width, height, captured) = (latest.width, latest.height, latest.captured);
        let out = fit(width, height, *self.max.lock().unwrap());
        *self.size.lock().unwrap() = (out.0 as u16, out.1 as u16);
        if work.1.is_none() {
            work.1 = Some(self.coder(out)?);
        }
        let submitted = now_us();
        let mut key = self.key.swap(false, Ordering::Relaxed);
        let result = match work.1.as_mut().unwrap() {
            Coder::Amf(amf) => amf.encode(&latest.texture, (width, height), out, key).map(|unit| unit.map(|bytes| {
                let is_key = h264::is_key(&bytes);
                (if is_key { h264::with_low_delay_sps(bytes) } else { bytes }, is_key)
            })),
            Coder::Soft { encoder, staging } => {
                if encoder.size() != out {
                    **encoder = SoftEncoder::new(out.0, out.1, self.fps, self.bitrate.load(Ordering::Relaxed))?;
                    key = true;
                }
                if staging.as_ref().is_none_or(|s| s.1 != width || s.2 != height) {
                    *staging = Some((self.texture(width, height, true)?, width, height));
                }
                let staging = &staging.as_ref().unwrap().0;
                unsafe { self.gpu.context.CopyResource(staging, &latest.texture) };
                let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                unsafe { self.gpu.context.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped)) }.map_err(|e| format!("couldn't read the picture: {e}"))?;
                let pitch = mapped.RowPitch as usize;
                let bytes = unsafe { std::slice::from_raw_parts(mapped.pData as *const u8, pitch * height as usize) };
                let encoded = encoder.encode_bgra(bytes, pitch, width as usize, height as usize, key);
                unsafe { self.gpu.context.Unmap(staging, 0) };
                encoded.map(Some)
            }
        };
        match result {
            Ok(Some((bytes, is_key))) => {
                let now = now_us();
                (self.sink)(Encoded {
                    bytes,
                    key: is_key,
                    captured,
                    encode_us: now.saturating_sub(captured) as u32,
                    capture_us: submitted.saturating_sub(captured) as u32,
                });
                Ok(())
            }
            Ok(None) => {
                self.key.fetch_or(key, Ordering::Relaxed);
                Ok(())
            }
            Err(why) if matches!(work.1, Some(Coder::Amf(_))) && self.choice.is_none() => {
                eprintln!("mako-screen: AMF failed ({why}); encoding on the CPU");
                work.1 = Some(self.soft(out)?);
                self.key.store(true, Ordering::Relaxed);
                Ok(())
            }
            Err(why) => Err(why),
        }
    }

    fn coder(&self, out: (u32, u32)) -> Result<Coder, String> {
        let bitrate = self.bitrate.load(Ordering::Relaxed);
        if matches!(self.choice, None | Some(Encoder::Amf)) {
            match Amf::open(&self.gpu.device, self.fps, bitrate) {
                Ok(amf) => {
                    *self.kind.lock().unwrap() = Encoder::Amf;
                    return Ok(Coder::Amf(amf));
                }
                Err(why) if self.choice == Some(Encoder::Amf) => return Err(why),
                Err(why) => eprintln!("mako-screen: no AMF ({why}); encoding on the CPU"),
            }
        }
        self.soft(out)
    }

    fn soft(&self, out: (u32, u32)) -> Result<Coder, String> {
        *self.kind.lock().unwrap() = Encoder::OpenH264;
        Ok(Coder::Soft { encoder: Box::new(SoftEncoder::new(out.0, out.1, self.fps, self.bitrate.load(Ordering::Relaxed))?), staging: None })
    }
}

/// Now on the clock Windows Graphics Capture stamps frames with: QueryPerformanceCounter, in 100 ns units.
fn qpc_100ns() -> i64 {
    let (mut count, mut frequency) = (0i64, 0i64);
    unsafe {
        let _ = QueryPerformanceCounter(&mut count);
        let _ = QueryPerformanceFrequency(&mut frequency);
    }
    (count as i128 * 10_000_000 / frequency.max(1) as i128) as i64
}

fn gpu() -> Result<Gpu, String> {
    let (mut device, mut context) = (None, None);
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
    }
    .map_err(|e| format!("no Direct3D device: {e}"))?;
    let (device, context): (ID3D11Device, ID3D11DeviceContext) = (device.ok_or("no device")?, context.ok_or("no context")?);
    let multithread: ID3D11Multithread = device.cast().map_err(|e| e.to_string())?;
    unsafe {
        let _ = multithread.SetMultithreadProtected(true);
    }
    Ok(Gpu { device, context })
}

fn item(source: &Source) -> Result<GraphicsCaptureItem, String> {
    let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().map_err(|e| e.to_string())?;
    unsafe {
        match source {
            Source::Display(index) => interop.CreateForMonitor(super::monitor(*index)?),
            Source::Window(hwnd) => interop.CreateForWindow(HWND(*hwnd as isize as *mut _)),
            Source::Pattern => return Err("a test pattern isn't a screen".into()),
        }
    }
    .map_err(|e| format!("Windows can't capture that: {e}"))
}

/// A WinRT object made on a multithreaded apartment, which any thread may use: windows-rs doesn't know that it is.
struct Agile<T>(T);

unsafe impl<T> Send for Agile<T> {}

pub struct WinStream {
    shared: Arc<Shared>,
    session: GraphicsCaptureSession,
    pool: Direct3D11CaptureFramePool,
}

unsafe impl Send for WinStream {}
unsafe impl Sync for WinStream {}

impl WinStream {
    pub fn open(options: &StreamOptions, sink: Sink) -> Result<WinStream, String> {
        if options.encoder.is_some_and(|e| !matches!(e, Encoder::Amf | Encoder::OpenH264)) {
            return Err(format!("{} isn't on Windows", options.encoder.unwrap().name()));
        }
        unsafe {
            let _ = RoInitialize(RO_INIT_MULTITHREADED);
        }
        super::dpi_aware();
        let gpu = gpu()?;
        let dxgi: IDXGIDevice = gpu.device.cast().map_err(|e| e.to_string())?;
        let device: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi) }.and_then(|d| d.cast()).map_err(|e| e.to_string())?;
        let item = item(&options.source)?;
        let size = item.Size().map_err(|e| e.to_string())?;
        let out = fit(size.Width as u32, size.Height as u32, options.max);
        let shared = Arc::new(Shared {
            gpu,
            sink,
            fps: options.fps,
            bitrate: AtomicU32::new(options.bitrate),
            key: AtomicBool::new(true),
            max: Mutex::new(options.max),
            size: Mutex::new((out.0 as u16, out.1 as u16)),
            work: Mutex::new((None, None)),
            choice: options.encoder,
            kind: Mutex::new(options.encoder.unwrap_or(Encoder::Amf)),
            last_encode: AtomicU64::new(0),
            waiting: Mutex::new(false),
            wake: Condvar::new(),
        });
        {
            let shared = Arc::downgrade(&shared);
            std::thread::Builder::new().name("mako-screen-pace".into()).spawn(move || Shared::pace(shared)).map_err(|e| e.to_string())?;
        }
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size).map_err(|e| e.to_string())?;
        let session = pool.CreateCaptureSession(&item).map_err(|e| e.to_string())?;
        {
            let shared = shared.clone();
            let device = Agile(device.clone());
            let mut pool_size = size;
            pool.FrameArrived(&TypedEventHandler::new(move |pool: &Option<Direct3D11CaptureFramePool>, _| {
                // The whole wrapper, not its field, which the closure would otherwise take alone.
                let device = &device;
                let Some(pool) = pool else { return Ok(()) };
                let frame = pool.TryGetNextFrame()?;
                let content = frame.ContentSize()?;
                // When the frame was composed, on QueryPerformanceCounter's clock.
                let at = frame.SystemRelativeTime()?.Duration;
                let captured = clock::ago(Duration::from_nanos((qpc_100ns() - at).max(0) as u64 * 100));
                let access: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
                let texture: ID3D11Texture2D = unsafe { access.GetInterface()? };
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                unsafe { texture.GetDesc(&mut desc) };
                let (width, height) = ((content.Width as u32).min(desc.Width) & !1, (content.Height as u32).min(desc.Height) & !1);
                if width >= 2 && height >= 2 {
                    if let Err(why) = shared.arrived(&texture, width, height, captured) {
                        eprintln!("mako-screen: {why}");
                    }
                }
                drop(frame);
                if content.Width != pool_size.Width || content.Height != pool_size.Height {
                    // The window or display changed size: the pool's buffers follow it from the next frame.
                    pool_size = content;
                    pool.Recreate(&device.0, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, content)?;
                }
                Ok(())
            }))
            .map_err(|e| e.to_string())?;
        }
        let _ = session.SetIsCursorCaptureEnabled(true);
        // Without the yellow border Windows otherwise draws around what's captured (Windows 11).
        let _ = session.SetIsBorderRequired(false);
        // Every frame the display composes (Windows 11 24H2 otherwise caps it at 60 a second): the pacing is ours.
        let _ = session.SetMinUpdateInterval(TimeSpan { Duration: 10_000 });
        session.StartCapture().map_err(|e| format!("the capture didn't start: {e}"))?;
        Ok(WinStream { shared, session, pool })
    }
}

impl Stream for WinStream {
    fn key_frame(&self) {
        self.shared.key.store(true, Ordering::Relaxed);
        let mut work = self.shared.work.lock().unwrap();
        if let Some(latest) = work.0.as_mut() {
            latest.captured = now_us();
        }
        if let Err(why) = self.shared.encode(&mut work) {
            eprintln!("mako-screen: {why}");
        }
    }

    fn set_bitrate(&self, bitrate: u32) {
        self.shared.bitrate.store(bitrate, Ordering::Relaxed);
        match self.shared.work.lock().unwrap().1.as_mut() {
            Some(Coder::Amf(amf)) => amf.set_bitrate(bitrate),
            Some(Coder::Soft { encoder, .. }) => encoder.set_bitrate(bitrate),
            None => {}
        }
    }

    fn resize(&self, max: Option<(u16, u16)>) {
        *self.shared.max.lock().unwrap() = max;
    }

    fn size(&self) -> (u16, u16) {
        *self.shared.size.lock().unwrap()
    }

    fn encoder(&self) -> Encoder {
        *self.shared.kind.lock().unwrap()
    }
}

impl Drop for WinStream {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
        let mut work = self.shared.work.lock().unwrap();
        work.1 = None;
        work.0 = None;
    }
}
