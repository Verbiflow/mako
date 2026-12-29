# mako-screen: the screen over UDP

mako-screen (`native/screen`) is the faster path for a screen view (`docs/screen-view.md`). It captures and encodes on
the served device's GPU and sends the picture sealed over UDP straight to the viewer. The viewer's input goes back the
same way. It's Rust, with C++ only where a vendor's API is C++ (AMD's AMF). It builds two ways from one core crate:

- `mako-screen.node`, a napi-rs addon the host loads in-process (`packages/host/src/base/screen-native.ts`). It's
  1.5 MB on macOS and 1.8 MB on Windows.
- `mako-screen`, a standalone binary for benchmarks and for driving a stream without a host. It's 1.4 MB on macOS,
  1.7 MB on Windows and 2.2 MB on Linux arm64. It has no runtime besides the OS's own libraries.

Where a device has no addon, or the view shows nothing, screen views use the video helper's stream as before.

## How a view opens

1. The viewer's host makes an addon viewer, which binds a UDP socket and a fresh X25519 key. Its watch request carries
   `native: { key, candidates }`: the key and each address of its interfaces on that port (`nativeCandidates`).
   The desktop signs the request, and the digest covers the offer (`screenViewDigestParts`). Nobody between the two
   devices can swap in their own key or address.
2. The device checks the request as for any screen view (`docs/screen-view.md`, "Who may call what"). If it has the
   addon, it joins the viewer to the source's server (one capture per source, shared by every viewer). It answers with
   its own key and addresses as the stream's only packet (`ScreenViewNativeAnswer`, JSON). From then on, the stream
   through the device link only says how long the view lasts.
3. Both ends send hellos to every address of the other's, every 50 ms, until one is heard. A sealed datagram from a
   new address moves the view there, so whichever route answers first carries it. Anyone who can't open the seal is
   ignored.
4. The viewer's frames become the control-video packets the window already decodes (WebCodecs in the desk). Input,
   a new window's key frame and a resize go to the addon.

A device that answers with video instead of JSON has no addon: the viewer drops its own and reads the stream. If no
frame arrives 4 s after the answer, the viewer ends that watch and watches again without an offer. It goes on that way
until no window shows that screen.

## The wire

- **Sealing.** ChaCha20-Poly1305. The keys come from X25519 between the two ends' keys, through HKDF, one per direction.
  Each datagram's sequence number is its nonce, so a replayed or forged datagram doesn't open.
- **Datagrams** are at most 1232 bytes: IPv6's smallest MTU, 1280 bytes, less its and UDP's headers. Any path
  carries one without fragmenting.
- **Video.** Each frame is split into shards, with 20% Reed-Solomon parity (at least one shard a block). The viewer
  asks again for missing shards (NACK) after 3 ms without one. A frame it can't finish by its deadline is dropped, not
  waited for. The deadline is twice the round trip plus 6 ms, between 10 and 80 ms. No frame waits more than 300 ms.
  A key frame is sent only when the viewer asks: at the start, after a loss it can't repair, or for a new window.
- **Parity.** The sender shares a Reed-Solomon encoder for each pair of data and parity counts. Only the matrix
  depends on those counts. Frame bytes stay with the stream. The viewer builds a decoder for each repair so its
  cache of missing shard combinations goes away with the repair.
- **Rate.** AIMD on the loss and delay the viewer reports. The pacer sends in bursts of 16 at 400 Mbit/s, so a large
  key frame doesn't overrun a Wi-Fi queue.
- **Input** is sequenced, acknowledged and sent again until acknowledged. A click is never lost or replayed twice.
- **Clocks.** Pings give the offset between the two monotonic clocks. Each frame says how long ago it was captured, by
  the viewer's clock.

## Per OS

| | Capture | Encode | Decode (standalone viewer) | Input |
| --- | --- | --- | --- | --- |
| macOS | ScreenCaptureKit, IOSurface (420v) | VideoToolbox, low-latency mode | VideoToolbox to an IOSurface on a CALayer | CGEvent |
| Windows | Windows.Graphics.Capture to a D3D11 texture | AMF (AMD) from the texture, converted on the GPU; OpenH264 elsewhere | OpenH264 | SendInput |
| Linux X11 | XDamage + MIT-SHM | OpenH264 | OpenH264 | XTest |

- **Pacing.** On Windows and Linux mako-screen paces frames itself. The first change after a pause is encoded at once,
  and quicker ones wait for the frame's interval. Windows' own minimum interval held a change for up to a frame.
- **CPU fallback.** OpenH264 is compiled in: bitrate changes in place, scene-change detection is off (a new scene
  would otherwise be a sudden IDR), up to four threads, and the BGRA to I420 conversion runs on up to four threads.
- **Not yet built:** NVENC and Quick Sync on Windows, VAAPI on Linux, PipeWire capture on Wayland, and input on
  Wayland.

## Measured

Glass to glass, the method `docs/screen-view.md` describes. `mako-screen flip` flips a square on the served device;
`mako-screen watch` captures the viewer's display and finds the square; `mako-screen glass` matches the two with the
clocks' offset. The served device was a Windows 11 PC with an AMD GPU, and the viewer was an M3 Max MacBook on Wi-Fi
with mako-screen's own window (`view --window`). Each run is 30–60 s; p50 / p90 in ms.

| | LAN | Tailnet |
| --- | --- | --- |
| The video helper's stream (before) | 62 / 402 | |
| A game-streaming pair | 30–38 / 95–106 | |
| mako-screen | 33 / 86, 37 / 65, 37 / 82, 46 / 103 | 35 / 85, 37 / 90, 37 / 105, 39 / 108, 44 / 85, 44 / 116, 50 / 102 |
| voxl (one encode per change, WebSocket) | | 35 / 87, 38 / 98, 39 / 100, 42 / 99, 42 / 116 |

Where the time goes, LAN p50:

| Stage | ms |
| --- | --- |
| Drawn to captured (the compositor's 3–4 ms included) | ~10 |
| Captured to encoded (AMF) | 3.3 (p90 5.2) |
| Encoded to arrived at the viewer | ~5 |
| Decoded | 2–3 |
| Decoded to on the viewer's glass (the Mac's compositor and panel) | 13–14 |

The tail is mostly the network. The Mac's Wi-Fi round trip to the PC over the tailnet was p50 8 / p90 71 / p99 147 ms
while these ran, and that alone exceeds the 100 ms target's budget in a bad second. On the LAN, mako-screen's p50 is
within the game-streaming pair's range and its p90 is under it in three runs of four.

Other numbers, from the same machines:

- **Served device:** 1.6–12% of one core while streaming, 59–60 MB of memory (the standalone binary).
- **Viewer:** 7.9 MB of memory (the standalone binary, decoding).
- **Bandwidth:** 1–5 Mbit/s for desktop work at 2560×1080.
- **In one process over loopback** (`mako-screen bench`, Windows, 2560×1080, AMF encode and OpenH264 decode): captured
  to decoded p50 5.5 / p90 8.4 ms, at 15% of one core.
- **Linux** (arm64, Xvfb at 1920×1080, OpenH264): captured to decoded p50 11.4 / p90 16.7 ms, with about 9 ms of that
  encoding. It used 62% of one core at 45 fps.

## voxl

voxl (github.com/tembo/voxl) was read and measured in the same harness. It's Rust too: it encodes on a change only
(x264, GPL), sends over a TLS WebSocket, and paints a sharper copy once the screen is still. Its latency was within the
noise of mako-screen's over the tailnet. It can't be a dependency: x264's GPL, TCP's head-of-line blocking on a lossy
route, and its own pairing and server instead of the device link. Ideas taken: encode on damage, not on a clock, and
let acknowledgements pace a relayed stream. Its paint-over is a candidate for still screens.

## The relay

The gateway relays media only for a Thread's runtime, so mako-screen goes only over a direct route: a LAN, a tailnet,
or a route the device link found (`docs/direct-routes.md`). When no address answers, the view falls back to the stream
through the link, which shows why it can't reach the device. Carrying mako-screen's datagrams through a relay needs the
gateway to forward them unreliably. That's the relay's work, not mako-screen's.

## Building and testing

- `npm run build:screen-native` builds both into `build/`, and `build:electron` does too where Cargo is installed
  (`--if-fresh`). The Mac and Windows packages ship the addon beside the executable where it's built. On a Mac,
  an update launched from Finder can inherit a PATH without Cargo. If the command is missing, the screen build
  also looks in `$CARGO_HOME/bin` (by default `~/.cargo/bin`) for rustup's proxy. With no Cargo it skips the addon.
  `Contents/MacOS/mako-screen.node` is signed with the other helpers. The host finds it through
  `MAKO_SCREEN_NATIVE`, as it finds the video helper.
- `npm run test:screen-native`: the host's offer, answer, frames, input and both fallbacks, through a stand-in addon.
  Then, where the addon is built, its test pattern (`source: "pattern"`) over UDP on this machine, through the real
  addon.
- `npm run test:screen-native-rust`: the core's tests (wire, sealing, FEC, sessions, rate, input keys, H.264 parsing,
  the glass-to-glass matcher).
- `build/mako-screen bench --source pattern --fps 60 --seconds 4` measures a moving test picture over loopback,
  including encode and decode. Add `--encoder synthetic --bitrate 40000000` to measure transport alone at a target
  of 40 Mbit/s. Both modes leave the screen alone. Compare CPU for both ends, memory, capture to arrival and drops.
  `flip`, `watch` and `glass` are the two-machine benchmark above.

## Not yet verified

- The desk's WebCodecs decode of mako-screen's frames, measured glass to glass. The numbers above are mako-screen's own
  viewer window.
- A Mac or Linux device served to a Windows viewer, and a Windows viewer's own window (it decodes on the CPU).
- Linux on real hardware and on Wayland. Only Xvfb in a container has run.
- A signed and notarized Mac package with the addon in it.
