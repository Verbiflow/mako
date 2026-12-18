# Local Control interactive streaming

Shared ownership, observability and refactor gates: [architecture contract](local-control-architecture.md).

Design and acceptance notes, 2026-09-23. Current implementation status and priority
live in [wayfinder LC-21](local-control-map.md#lc-21--responsive-capture-recordings-and-cursor).
This document adds experiments and completion checks, not a claim that a new
streaming transport or human-takeover feature is implemented.

The [September 25 lightweight-media review](local-control-media-prior-art.md) adds
current Capy/Tembo evidence, source-reviewed Synara/T3 implementations and measured
hardware/low-delay software encoder probes. These are not adopted backends.

## Reference and what it establishes

Saai Arora's [September 18 X post](https://x.com/SaaiArora/status/2101017068724457569)
links an article also published on the [Replicas site, September 17](https://replicas.dev/blog/faster-smoother-computer-use).
X's public syndication metadata confirmed the article identity; the publisher's
full text and the benchmark image were inspected. The publisher is the source
for the claims below, not an independent benchmark.

Replicas reports WebRTC audio/video, shared encoding, bounded queues, unchanged-
region reuse and reduced idle work. Its published viewer results are 55.7 distinct
frames/s, 29.3 ms p95 frame gap and 127.4 ms median click-to-visible at 1920×1080.
Competitor resolutions differed, and instrumentation initially affected a viewer.
C/Go/Rust variants reached roughly 60 updates/s; maintainability motivated Go.
A browser-task example reduced calls from 45 to 22, with unequal provisioning waits.

This supersedes using the [July article](https://replicas.dev/blog/making-the-agents-computer-feel-local)
as a description of their current transport. Its rejected WebCodecs experiment
was a result for that tested pipeline, not a general rejection of WebRTC.
Neither article proves Mako needs Go, a particular codec, or a new agent runtime.

## September 24 selection: browser streaming, Moonlight and VNC

Recommendation: prototype **Selkies/pixelflux for the isolated Linux desktop**,
compare its WebRTC and binary WebSocket modes, and use **Sunshine/Moonlight as the
native-client performance reference**. For the local Mac, retain ScreenCaptureKit
and evaluate VideoToolbox encoding; for exact Linux windows, retain the portal
window-grant boundary described in the [capture backend review](local-control-capture-backends.md).
These are backend choices under the same session engine. No candidate has been adopted. The September 24 isolated prototype below now
measures capture and a browser viewer, using Mako’s SDK to drive the test browser.

The [continuous-media investigation](local-control-media-investigation.md) adds
the shared-runtime continuous recorder, packaged FFmpeg crash evidence and the
remaining implementation sequence. Browser recording no longer accumulates
source JPEGs. [Binary preview delivery](local-control-preview-binary.md) is now local; Linux capture loops remain. The investigation also
corrects the distinction between pixelflux's two recording
paths below. No streaming stack has been adopted.

Fast desktop streaming has mature implementations. Continuous browser encoding
now removes source-image staging. Local preview packets preserve exact binary image bytes; installed delivery and Linux PNG capture loops remain work. A transport replacement alone still cannot provide
frames from a stalled source, identify the correct window, or make unknown input
safe to repeat.

| Candidate | Evidence and fit | Decision |
| --- | --- | --- |
| [Moonlight Qt](https://github.com/moonlight-stream/moonlight-qt/tree/032529d782242e3833e0b3b147dbbf96e878e3ca) + [Sunshine](https://github.com/LizardByte/Sunshine/tree/c48e50e418b27cba2b387c3a1ae9605da8a96341) | Moonlight is the native GameStream client; Sunshine is the capture/encoding host. Hardware decoding, multiple video codecs and 4:4:4 are documented. The reviewed Qt pacer bounds its render/pacing queues and drops excess decoded frames. | Strong native-viewer benchmark and implementation reference. Qt/GameStream is not an embeddable web viewer, WebRTC implementation or VNC endpoint. Measure before claiming it is the fastest. |
| [Selkies](https://github.com/selkies-project/selkies/tree/3a46db7d58e4bddf2dd1f031ee9577720545e8ab) | Browser viewer and Linux session streaming; native capture/encoding through pixelflux. The reviewed WebRTC pipeline keeps monotonic media timestamps across capture restarts and starts only requested media. Current default is WebSocket/WebCodecs, with WebRTC opt-in. | First complete browser-viewer prototype. Compare both transports on the same source, codec, quality and network. Do not call WebSockets inherently slow or WebRTC automatically faster. |
| [pixelflux](https://github.com/linuxserver/pixelflux/tree/40a9d46ba9b8c137b9812825041c68977ddf615f) | Rust/PyO3 capture/encode component with damage-aware paths, software/hardware encoding and encoded recording output. Its `recording_sink.rs` uses shared encoded buffers and bounded nonblocking per-recorder queues. | First component-reuse investigation. Its published crate is a Python `cdylib`, not a ready Node/Rust library dependency. Compare a supervised helper with a maintained native library boundary; include runtime/package cost. Its portal code requests **monitors**, not exact windows. Do not substitute that route on the user's desktop. |
| [KasmVNC](https://github.com/kasmtech/KasmVNC/tree/e9d297b4defd50d6a46d4ef1d04d443125350b72) | Web desktop stack; current source includes software/hardware video encoding alongside rectangle encoders. Upstream explicitly says it is not standard RFB-compatible. | Second integrated cloud candidate if Selkies fails the measured quality, cost or lifecycle gates. Do not claim ordinary VNC clients work because VNC is in its name. |
| [TigerVNC](https://github.com/TigerVNC/tigervnc/tree/dd416cbfa2023ffcdd3bd23d90ce8254b3faf627) + [noVNC](https://github.com/novnc/noVNC/tree/acca57b997f206683d27796829ee1f72da37002a) | Standard VNC server/client family and browser RFB client. noVNC needs a WebSocket endpoint or a WebSocket-to-TCP proxy. | Compatibility route if ordinary VNC access is required. Benchmark separately; neither universal 60 fps nor poor performance follows from the VNC label alone. |

Pixelflux demonstrates continuous encoded recording, but its two sinks have
different limits. The Unix socket tap disconnects slow recorders; the built-in
H.264 MP4 recorder counts queue drops and continues without a post-loss keyframe
gate. The latter uses delivery timestamps, writes one initial codec configuration
and starts a separate X11 capture. Add explicit readiness, discontinuity handling,
geometry/configuration boundaries and interruption status before reuse.
[Pinned findings and required tests](local-control-media-investigation.md#corrections-from-the-upstream-review).
Reuse an encode only when dimensions, quality, timestamps and cursor composition
match. After encoded-frame loss, recover at a decodable boundary/keyframe; dropping
arbitrary dependent video packets is not equivalent to dropping independent JPEGs.
A slow recorder must receive an explicit interruption and playable partial artifact,
not quietly corrupt video or block interactive input.

The Replicas article identifies a custom Go capture process plus native pixel
conversion/encoding, WebRTC, shared encoding, unchanged-region reuse, bounded
queues and independent recovery. It does **not** identify Moonlight, Selkies or a
specific publicly reusable implementation. Its 55.7 displayed fps, 29.3 ms p95 gap
and 127.4 ms median click-to-visible are publisher measurements with network and
different competitor resolutions; they cannot rank Mako without a matched test.

### September 24 isolated prototype measurements

The pinned Selkies/pixelflux experiment reuses an existing ARM64 container image,
private Xvfb desktop and headless Chromium. Software H.264, 1920×1080, CRF 18,
60 requested fps, four-CPU/2 GiB limits; one measured minute per viewer. The
independent marker reader examines decoded pixels, not server callback counts.
No new image was built/pulled, and no upstream dependency entered Mako's package.
[Fixture and contributor setup](../scripts/linux-control/README.md#isolated-streaming-comparison).

| Viewer | Distinct fps | p95 / maximum frame gap | Approx. whole-container cores | Peak cgroup memory |
| --- | ---: | ---: | ---: | ---: |
| Binary WebSocket | 54.60 | 33.1 / 65.2 ms | 1.34 | 1.68 GB |
| WebRTC | 53.30 | 33.5 / 149.8 ms | 1.23 | 1.54 GB |

Both have zero invalid marker samples and no sampler errors. Cgroup memory
includes file/page cache and all fixture processes, not just resident encoder
memory. CPU includes GTK, capture, encoding, server, Chromium and instrumentation;
resource reads can include up to one extra polling interval. These are separate
single runs on a shared Mac VM, not statistical superiority or a remote-network
comparison. Neither reaches the ordinary 55 fps floor. The results support further
component evaluation; they do not justify replacing Mako's transport wholesale.

The capture/encoder component reached **58.41 distinct fps (4:2:0)** and
**58.34 (4:4:4)** after independently decoding the saved H.264 streams. Both had
zero invalid markers. Raw callback counts exceeded 60 because they include extra
paint-over output; those counts are not distinct motion. Capture plus GTK used
0.45 / 0.55 CPU cores, with 181 / 216 MB peak process RSS. Encoded output averaged
221 / 301 kB/s on this deliberately small changing-region fixture.

Colored 14px text is materially clearer in 4:4:4: sampled RGB mean absolute error
fell from 4.66 to 0.60 levels out of 255, and PSNR rose from 29.07 to 47.30 dB
against GTK's source screenshot. Neither is lossless. The extra chroma accuracy
cost about 36% more encoded bytes and 23% more component CPU in these single runs.
Do not select 4:2:0 solely for its rate or cost. Preserve exact screenshots for
agent observations, and validate browser/hardware 4:4:4 decoding before choosing
that stream format. The three-second post-animation tail still emitted roughly
19–23 fps, so this experiment does not establish negligible idle cost.

The first WebRTC run negotiated H.264 but delivered no frames with `network=none`.
A private internal bridge supplied a non-loopback ICE interface; the corrected
run connected and had zero reported RTP packet loss. No external route or host
port was published. Retain the failed setup as evidence, not a transport result.

Upstream integration issues are concrete:

- The view-only WebSocket gate rejects `CLIENT_FRAME_ACK`, although the upstream
  viewer sends it. The one-minute run logs those denials repeatedly. Flow-control
  telemetry needs a permitted read-only message path before reuse.
- Startup reports missing realized display/backpressure state. Video starts, but
  this is not evidence that reconnect/backpressure behavior is correct.
- Even with gamepads, clipboard, file transfer, audio and commands disabled, the
  server initializes virtual gamepad sockets and attempts an upload directory.
  Keep input authority in Mako; evaluate a media-only helper instead of importing
  an entire second desktop-control system.

The staged pixelflux wheel is 24.03 MB / 52.47 MB unpacked; the full Selkies Python
stack adds about 87 MiB. Its official wheel includes GPL-enabled codec libraries.
Dependency selection, notices, size and lifecycle remain adoption gates, not new
production requirements. Browser decoder compatibility and text quality also
need to govern 4:4:4 selection; capture support alone is insufficient.

Sunshine/Moonlight remains the native-viewer comparison, not a measured winner.
This CPU-only headless browser fixture cannot establish GPU/native-client latency.
Still required: a matched native-viewer host, hardware encoding, network latency/
loss/reconnect, multi-viewer sharing, Mako ownership integration and exact-window
Wayland grants. Preserve the standard VNC compatibility boundary below.

Evidence: `docs/audits/2026-09-24/streaming-prototype/` (ignored media/results),
including `selkies-ws-final`, `selkies-webrtc-final` (failed no-interface setup),
`selkies-webrtc-internal` and each independent `analysis.json`.

### Transport and cloud compatibility contract

- Preferred experiment: full-frame H.264 over WebRTC for remote browser viewing,
  with hardware encoding/decoding where verified and an explicit software path.
  Compare full-frame H.264 over binary WebSocket/WebCodecs on the same fixture.
  The first codec is a compatibility baseline, not a permanent codec restriction.
- Local viewers should avoid network signaling/relay work where a direct local
  media path works. Remote tests cover direct UDP, relay, TCP-only networks,
  latency/jitter/loss and reconnect. A deployment may need STUN/TURN; account for
  relay bandwidth and do not advertise an unreachable media endpoint.
- VNC is an optional compatibility adapter to the **same isolated job desktop**,
  not the required internal media format. Whether ordinary VNC clients are a
  release requirement is awaiting user clarification. Until resolved, design for
  the adapter but do not bundle or start it by default.
- Viewing grants do not grant input. If interactive VNC/human control is enabled,
  its input path must join the same target ownership/takeover policy. A server
  injecting events beside the engine would bypass that policy. Read-only viewing
  can be evaluated now; full human takeover remains deferred.
- Agent browser commands, native semantic input and exact screenshots still use
  Mako's engine near the target. Agent calls and frame bytes do not route through
  one another. A cloud stream must not become a second automation API.

### Prototype decision gate

First run the existing moving/text/input fixture on an isolated Linux desktop
with Selkies/pixelflux, using pinned builds and no replacement of the user's local
browser or desktop. Compare WebRTC and binary WebSocket on CPU-only x64 and ARM64,
then available GPU hardware. Include a Sunshine/Moonlight native-viewer comparison
where the hardware supports it; record that its viewer differs.

Use the selected 1920×1080/60 target. The user accepts roughly 56 distinct fps; the current audit uses 55 fps as a minimum and separately rejects half-second freezes. Report actual rates and tails. Measure
at least 60 seconds plus a longer recording soak, source-to-viewer frame age,
frame-gap and input-to-visible p50/p95, missed/duplicate input, small colored text,
cursor accuracy, bandwidth, idle/active CPU, memory, startup and installed bytes.
Run one/two viewers with recording, bounded slow consumers, encoder failure and
reconnect. Test 4:2:0 text quality against 4:4:4/lossless references; do not reduce
explicit screenshot fidelity to improve video numbers. Publish actual performance
and all failures. Adopt the smallest integration that passes, not every project.

Source review copies and revision metadata are in ignored
`docs/audits/2026-09-24/streaming-selection/`. Repository licenses differ:
Moonlight/Sunshine GPL-3.0, KasmVNC/TigerVNC GPL-2.0, Selkies/pixelflux MPL-2.0,
noVNC primarily MPL-2.0 with exceptions. Codec/build dependencies need their own
inventory: for example pixelflux defaults to its GPL encoder feature. No project
or codec dependency was added to the shipped package during this review.

## What the Mako inspection shows

- [BrowserCapture](../packages/control-runtime/src/browser-capture.ts) already shares one CDP stream
  per attachment and ACKs independently of consumers. It receives complete JPEG
  frames; this is not an unchanged-region capture/encode implementation.
- [ControlPreviews](../packages/host/src/control/previews.ts) bounds delivery to the newest
  frame, scopes watchers and stops unused subscriptions. Passing full base64 JPEGs
  now uses bounded binary packets locally; installation and sustained resource accounting remain open.
- [Renderer preview state](../src/state/control-preview.ts) shares native video
  capture between viewers. The [native component](../src/components/inspector/native-control-preview.tsx)
  consumes a local MediaStream; that is not a remote WebRTC service.
- [Recording](../packages/control-runtime/src/control-recording.ts) retains source frames and finalizes
  files separately. Preview presentation and recorded evidence have different
  lifetimes and quality requirements.
- The [local compositor audit](local-control-preview-evidence.md) now reads independent
  sequence/input markers from the production viewer's composited pixels. It exposed
  an async-image replacement failure, fixed with a bounded decoder that retains
  completed pixels. Local 1080p capture reaches ~59–60 distinct viewer frames/s;
  a separate-host socket comparison cuts response bodies by 32.86% with unchanged
  decoded pixels. Later CPU-instrumented results include a slower run; see the report.
  Installed Aside capture exposed a hidden-tab no-frame limitation. Installed
  runtime/MCP acceptance now passes; sustained installed-media, physical display
  and remote-network acceptance remain open.

Keep those existing ownership and bounded-work mechanisms. The experiments below
must show an improvement over them, not replace them with a second session engine.

## Accepted scope: one engine, multiple backends

User clarification, 2026-09-23: apply low-latency work to Local Control now,
including remote browsers. Do not wait for a managed cloud-agent environment or
build a separate third automation system. A full human-takeover product is deferred.

The harness continues to call the shared browser/computer API. Target/session
ownership, input validation, observation, screenshots, recording and cancellation
remain engine responsibilities. Live media is another output of that engine, with
backend-specific capture/encoding and a viewer transport. It does not own a second
set of targets, input commands or recovery rules.

| Execution case | Reuse | Backend-specific work |
| --- | --- | --- |
| Local Mac/browser | Main harness and existing bound app/window/tab API; current authorization and background policy. | Native Mac or extension/desk capture, efficient local delivery, exact-window boundaries. |
| Remote browser without a cloud-agent product | Same tab/session contract and explicit connection ownership. | Capture near the browser; send media to the viewer over the measured transport. Authenticate access; do not route frame bytes through model/tool responses or expose debugging publicly. |
| Future managed Linux cloud job | Same engine and harness-facing commands, using the existing standalone runtime as a building block. | Isolated desktop/profile, Linux capture/encode/input adapters and supervised worker lifecycle. Advertise additional verified capabilities rather than inventing a cloud-only public API. |

A remote browser is not necessarily a whole remote desktop. Its renderer, viewport
and attachment lifecycle remain browser-specific. Private Linux desktops can offer
broader capture/input than a regular Mac profile, but only through explicit target
capabilities. Faster transport never relaxes identity, foreground or outcome checks.
Capture/encoder workers may be separate processes for performance and fault cleanup;
they remain owned components of Local Control, not another automation service.

## Experiments in order

### 1. Measure the viewer before selecting a transport

Local browser baseline and regression command: `npm run audit:control-preview`.
Use `-- --baseline` to rebuild the old image renderer as a controlled comparison,
or `-- --two-viewers --recording` for concurrent consumers. The benchmark uses
isolated fixture windows and production capture/state/renderer code; it never
connects to a regular browser profile. [Results and scope](local-control-preview-evidence.md).

Build a synthetic page/app with an independently checkable animation sequence and
input-response marker. Observe the displayed sequence at the viewer, not only a
capture callback. A repeated image, hidden viewer or stalled source must not
inflate the displayed-frame count. Distinguish source, encoder, delivery, decode
and presentation timing; record clock domains rather than subtracting unsynchronized
machine clocks. Measure input-to-visible from a single observer clock where possible.

Retain at least these dimensions:

| Case | Measurements and correctness checks |
| --- | --- |
| Local Mac browser and native app | Displayed unique fps, frame-gap p50/p95/max, click/typing/scroll-to-visible p50/p95, exact received input and source/display dimensions. |
| Linux cloud viewed remotely | Same results plus RTT, jitter/loss, bandwidth and reconnect history. Record region and CPU/GPU/software-rendering setup. |
| Static, animated and dense scrolling content | Idle CPU/bandwidth, first update after input, sustained throughput, text/icon readability and memory growth. |
| One viewer, two viewers, recording, and combinations | Capture/encoder counts, incremental CPU/bytes, independent close/reconnect and unchanged artifact quality. |
| Hidden viewer versus hidden/minimized target | Explicit source availability, authorized capture scope, correct wakeup and no focus theft or invented frames. |
| Instrumentation enabled/disabled | Viewer-native counters and sampling overhead; reject a benchmark that materially slows one candidate. |

Use both a controlled equal-resolution run and each product/backend's ordinary
configuration. Warm and fresh sessions are separate. Separate provisioning/model
waits from input/rendering time. Start with the 1080p moving-content workload and
a 60-fps goal; then test higher-density text and real scrolling. Set supported
latency/resource budgets from measured baselines before claiming acceptance.
The external numbers above are comparison references, not universal SLA thresholds.

### 2. Compare transport and capture changes separately

Keep the current JPEG route as the measured baseline. Prototype a lower-overhead transport for an existing remote browser or isolated
Linux fixture, with WebRTC as a candidate, and evaluate efficient local delivery
separately. This needs a test endpoint, not a managed cloud-agent product.
Compare native/software encoding under constrained CPU; record dependency size,
cold start, encode/decode cost and text quality. Reuse existing Rust/native code
where practical. A new language or service needs an independently demonstrated
benefit and a maintained build story for every supported target.

A successful candidate must bound queues at capture, encode, transport and viewer,
drop superseded preview work and let input proceed without waiting for frame
encoding. A shorter input path must still pass the shared engine's authorization,
exact-target/lease checks, foreground policy and unknown-outcome handling. Neither
video metadata nor a browser data channel is permission to control a target.

For regular Chromium profiles, retain the extension transport. For native capture,
retain exact-window isolation. A whole-desktop streaming technique valid inside a
private cloud job cannot silently replace either boundary on the user's Mac.
Do not introduce remote debugging on the regular profile to make a prototype pass.

### 3. Reduce unchanged work without losing state

Investigate backend-supported damage/dirty-region information before hashing or
re-encoding every pixel at full rate. Preserve unchanged pixels only within the
same target generation and geometry. Navigation, resize, scale/rotation, target
change and loss of trust require a verified fresh base frame. Never retain regions
from another app/window or claim that old pixels describe a new target.

When content is idle, reduce capture/conversion/encode work while preserving an
independent liveness signal and prompt first-frame response after input. Reconcile
cursor motion and overlays with region reuse. Distinguish intentional preview
sampling from source/transport/storage loss in diagnostics.

Share capture and compatible encoding across authorized viewers of the same
target/generation. Closing a slow viewer must not stop another viewer or recording.
Different quality requirements may require separate encodes; count and report them.
A recording can retain a faithful source even when the live preview adapts to a
weak network. Do not silently reduce explicit screenshot or saved-evidence fidelity.

### 4. Recover only the failed component

Model at least idle, viewer-hidden, source-not-painting, source-unavailable,
transport-disconnected and target-ended separately. These are proposed states;
they must be supported by actual backend evidence, not guessed from absent frames.
A still desktop does not by itself justify tearing down a healthy connection.
A live connection does not establish that source pixels are current.

Test sleep/wake, hide/show, network interruption, joining/leaving viewers, worker
restart, extension reload, resize and target closure. Media reconnection must not
restore an expired input lease, silently retarget a window or replay input.
Preserve healthy consumers and recording where the backend permits it. On genuine
source loss, keep explicit interruption/partial-artifact reporting. The existing
no-first-frame refusal remains until a better supported readiness contract exists.

## Human takeover: deferred

The user clarified that low-latency agent use and viewing come first, including
remote browsers; full human-control features need not be enabled now. The earlier
question about explicit takeover versus automatic pause or interleaving is therefore
deferred, not answered in favor of one policy. It blocks none of the work above.

If interactive human control is later scheduled, resolve same-target input ownership
before implementation. Then define in-flight/queued actions, held-key/button cleanup,
viewer disconnect, lease expiry and recording attribution. Explicit target-scoped
takeover remains a recommendation, not an accepted decision. Physical input in
another local app must remain distinct from taking over the agent's target.

## Audio scope

The reference carries audio; Mako recording currently does not. Treat streamed
output audio and recorded audio as distinct optional capabilities with explicit
source scope, mute state, synchronization and cleanup. A future output-audio path
must not implicitly capture the microphone or unrelated applications. Audio is
a deferred capability expansion, not a prerequisite for the current low-latency
video work or inferred permission to start capture now.

## Agent API and CLI implications

Short scripts, scoped semantic locators and explicit verification already match
the accepted design. Add a complete CLI script example and benchmark it against
separate commands through the same persistent engine. Report model/tool calls,
observations, retries, context bytes, exact outcomes and provisioning time separately.
Do not add automatic post-action trees or unverified bulk clicking merely to reduce
call count. A later batch failure must retain which earlier actions were dispatched;
no batch-wide retry after unknown input.

## How findings enter the wayfinder

LC-21 owns viewer measurements, media experiments, source efficiency and recovery.
LC-20/22 own script ergonomics and existing target/input ownership contracts. Human-takeover ownership remains
deferred. LC-25 supplies
isolated Linux acceptance, LC-26 owns package/dependency impact, and LC-27 owns
matched complete-job measurements. The [issue ledger](local-control-agent-issues.md)
tracks new gaps as R11–R14 and A12. No implementation or deployment status changes
merely because this plan or an external performance claim exists.

## September 25 delivery decision

Implement and validate Mac hardware encoding now, through the existing shared
session engine. Cloud Linux can use a different capture/encoder/transport backend.
Define the cloud-agent environment, including display, GPU availability, isolation,
network and lifecycle, before further cloud streaming implementation or adoption.
The Selkies/pixelflux and Moonlight findings remain evidence, not a selected dependency.
See [current delivery order](local-control-map.md#delivery-order).

## October 19: encode only the pixels a viewer draws

The browser preview spent 1.6 cores on one 288×162 card. Chrome encoded every
frame at 1920×1080, and the host decoded, scaled and re-encoded each one. The
screencast is now asked for the largest size any viewer draws, so Chrome's
compositor scales on the GPU and the host passes frames through. A recording or
full-detail read still takes full size. Measured with `audit-control-preview.mjs`:
55 → 60 fps, 1.62 → 0.72 cores in total, 0.63 → 0.12 on the host, capture to
publish 11 → 2 ms, click to visible 78 → 57 ms (median of five runs), at the same image quality
([V15](local-control-agent-issues.md#october-19-usage-audit)).

What Moonlight and Sunshine do, and where it applies to Mako:

| Moonlight/Sunshine practice | Local preview (same machine) | Cloud viewer (over a network) |
| --- | --- | --- |
| Stream at the client's resolution, never encode pixels it discards. | Done for browser previews. Native windows need nothing: their live preview is ScreenCaptureKit's zero-copy track, about 0.05 cores at any size, and a snapshot's thumbnail takes 54 ms at the viewer's size against 62 ms at full size (V19). | Done: the viewers' box sets the screencast size, which sets the encode size (below). |
| Hardware encode from GPU memory without a CPU copy. | Chrome's compositor already encodes the screencast; Mac recordings use VideoToolbox. | Use the GPU encoder where the job's machine has one; keep libx264 as the explicit software path. |
| No B-frames, no lookahead, small rate-control buffer; recover from loss with intra refresh or a requested keyframe rather than retransmitting. | Recordings use libx264 `zerolatency` (about one frame held instead of 47). | Done: `zerolatency`, no B-frames, and a key frame only when a viewer needs one, made by restarting the encoder on the newest frame. Over a reliable transport nothing is lost, so there is no intra refresh. |
| RTP over UDP with forward error correction; the client never waits on a lost packet. | Nothing to gain: there is no loss on a local socket, and the binary IPC path already delivers the newest frame only. | WebRTC is the browser's version of this: SRTP over UDP, NACK, FEC and keyframe requests, with congestion control. It needs TURN for networks that block UDP. |
| A frame pacer that drops late frames and keeps at most one queued. | The host already publishes the newest frame and drops the rest. | Done: the encoder takes the newest frame, at most two inside it; a viewer whose socket backs up skips to a fresh key frame instead of queueing. Lowering bitrate under congestion is not built. |

Cloud scaling follows from one rule: one encode per target, shared by every
viewer and the recording, running only while someone watches. A viewer then costs
packet fan-out, not an encoder, and each job's capture and encode run on the
job's own machine, so capacity grows with machines rather than with a central
transcoder. None of this changes the agent API: screenshots and observations stay
exact and never come from the video stream.

## October 19: live H.264 for remote viewers, measured on a cloud machine

A remote viewer of a cloud Thread's browser now has an engine: H.264 at 1–2% of
the JPEG bandwidth, at the same frame rate, first paint and click-to-visible
latency. It is measured on the machine cloud Threads run on. Its transport
through the gateway and the machine's own browser followed on October 20
(below).

**The engine.** [`BrowserVideo`](../packages/control-runtime/src/browser-video.ts)
subscribes to the tab's shared screencast, sized to the largest remote viewer
like every other preview, and runs one FFmpeg per target. The screencast's
JPEGs go in as streaming MOV (the recording's
[`MovVideoInput`](../packages/control-runtime/src/mov-video-input.ts), now with a
JPEG sample type), so there is no decode or pixel copy in Node. FLV comes out:
each tag carries its unit's length, its key flag and the `avcC` configuration,
so a unit is complete the moment it arrives. Each unit reaches every viewer as a
[`ControlVideoPacket`](../packages/control-runtime/src/contracts/control-video.ts):
a 24-byte header, then length-prefixed NAL units, which is what WebCodecs takes.
The renderer's [`ControlVideoPlayer`](../src/lib/control-video-player.ts) decodes
them.

- **Joining.** The viewer paints the newest frame at once, sent as it is (a
  poster). Then the encoder restarts on that frame, so the viewer's first key
  frame shows the current picture even while the page is still.
- **Falling behind.** A viewer whose socket holds more than 512 KB skips units
  until it drains. It then gets a key frame from the newest frame, at most one
  a second, since each costs a whole picture. Other viewers never wait for it.
- **Resizing and failure.** A new screencast size starts a new encoder.
  Three encoder failures in a row end the stream for its viewers.
- **Nothing held.** Each frame leaves the encoder 2–8 ms after it goes in, and
  21 ms for the first, including FFmpeg's start-up. One trap on the way:
  `-fflags nobuffer` makes FFmpeg discard the frame it reads while probing a
  pipe. That looked like every frame being held until the next one arrived,
  in every container and with every codec tried.

**Measured** from a Mac through the machine provider's port proxy to a cloud
machine of the size cloud Threads run on: 2 vCPU, no GPU, Debian
FFmpeg 5.1, libx264 `veryfast` `zerolatency` at CRF 23 with a bitrate cap. The
fixture is a 1920×1080 tab with 12 lines of text and blocks animating every
frame. The viewer is a hidden Electron window running `ControlVideoPlayer`, or
for JPEG, `createImageBitmap`. Both send the newest frame only, under the same
512 KB limit. Click to visible is timed on the viewer's clock, from sending a
click through the product `click` command to the clicked marker's pixel
flipping on the viewer's canvas, 12 clicks per run. Machine CPU is taken from
`/proc`, by process tree, over 8 s.

| Viewer box, cap | Format | Shown fps | Bandwidth | Encoding (cores) | Chromium (cores) | First paint | Click to visible p50 / p90 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 640×360, 30 | JPEG | 30.3 | 6.3 Mbit/s | — | 0.61 | 252 ms | 166 / 169 ms |
| 640×360, 30 | H.264 | 30.1 | 0.11 Mbit/s | 0.08 | 0.60 | 166 ms | 132 / 134 ms |
| 1280×720, 30 | JPEG | 30.1 | 17.2 Mbit/s | — | 1.10 | 199 ms | 133 / 146 ms |
| 1280×720, 30 | H.264 | 30.1 | 0.13 Mbit/s | 0.20 | 1.02 | 219 ms | 132 / 162 ms |
| 1280×720, 30, two viewers | H.264 | 30.3 | 0.13 Mbit/s each | 0.21 | 1.04 | 279 ms | 133 / 137 ms |
| 1280×720, 60 | H.264 | 59.8 | 0.17 Mbit/s | 0.38 | 1.03 | 199 ms | 132 / 135 ms |
| 1280×720, 60 | JPEG | 59.8 | 34.2 Mbit/s | — | 1.05 | 195 ms | 118 / 130 ms |

H.264's first decoded frame follows its poster by 50–110 ms. Text is as legible
as in the JPEG at 1280×720, with faint ghosting around the moving blocks.
Across two full runs, click-to-visible varied by about 30 ms between runs of the
same format, so the formats are equal within this method. Most of the ~130 ms
is the network round trip and Chromium, not encoding. A second viewer adds
fan-out (0.03 cores), not an encoder.

**What it means for the machine.** At these sizes, Chromium's software
rendering of the tab costs five to ten times what the encoder does, so the
encoder needs no GPU. The two-core machine has room for a 720p60 viewer beside
the agent's work. Recordings on the same machine are another matter (V18).

## October 20: the transport, and the machine's own browser

**The transport.** Video rides the link a runtime already has to its gateway
and its clients, from link version 3
([`media.ts`](../packages/protocol/src/media.ts)):

1. **Watching.** A client names a stream with `media-watch`, carrying the
   viewer's box, and the gateway passes it to the runtime unread. Sent again,
   it changes the box. The host joins the target's `BrowserVideo` with a
   viewer whose packets go to that stream.
2. **Media.** Each `ControlVideoPacket` is one binary message: `m`, a format
   byte, the stream's name, then the packet. The gateway forwards it to the
   connection watching that stream without reading it. Nothing records,
   numbers, acknowledges or replays it, and watching doesn't wake the
   Thread's machine.
3. **Backpressure.** A gateway in the middle can't see how much waits in the
   viewer's socket, so the client acknowledges the bytes it has taken
   (`media-ack`) within 50 ms, or at once past 128 KB. The machine takes a
   viewer's backlog as bytes sent past the last acknowledgement, so
   `BrowserVideoViewer.backlog()` and the engine are unchanged, through any
   number of hops.
4. **Ending.** The client stops with `media-unwatch` or by closing its
   connection. The runtime ends a stream with `media-end` and why: its turn
   paused, the tab is gone, or encoding failed. The gateway sends
   `media-ended` when the runtime leaves.
5. **On the Mac.** The app keeps one watch per conversation however many
   windows show it, sized to the largest. Each window reads its packets in
   batches and decodes them with `ControlVideoPlayer`. Local previews keep the
   JPEG path, which measured best on one machine.

**The machine's browser.** A cloud machine has no person's browser, so the
host starts its own: [`MachineBrowser`](../packages/control-runtime/src/machine-browser.ts),
headless Chromium, preferred by default, started when an agent first connects
and again after it exits, so a Thread that never browses pays nothing. It is
registered with the host's child processes and stops with the host. Its
sandbox stays on. That needs user namespaces, which a VM gives and Docker's
default seccomp profile refuses; Chromium's setuid helper fails there the
same way. So a refused sandbox is an error that says so, not a quiet
`--no-sandbox`.
The Linux proof runs its container with the device's profiles, as a machine's
container runs ([docs/linux-device.md](linux-device.md#the-containers-profiles)):
Docker's own with the user namespaces the sandbox makes allowed. Only a host running as root turns the sandbox off, since Chromium's
sandbox refuses root.

**FFmpeg.** The Mac and the machine image build FFmpeg from one recipe
([`build-control-media.mjs`](../scripts/build-control-media.mjs)): static,
with x264, and only the protocols, formats, codecs and filters recordings and
live video use. The build checks each is there. On Linux the binary is
6.3 MB where Debian's package and its libraries added 439 MB to the image.
The Mac's build gains the FLV muxer that live video needs, and `crop`.

**Measured on a cloud machine** of the size cloud Threads run on (2 vCPU,
4 GB), as the host's user:

- **The browser.** An agent's first connect on a fresh machine takes
  2.4–2.8 s, all of it reading Chromium from the machine's disk for the first
  time: with its files already read, the same launch takes 195 ms. Later
  launches take 150–255 ms. A joining viewer gets its poster 84–141 ms after
  joining and its key frame at 148–269 ms, then 31 fps, through the image's
  FFmpeg.
- **The image.** Chromium and its fonts add 671 MB to the machine's disk,
  FFmpeg 25 MB with its sources and licenses.
- **Starting a machine.** The new image was built on the current one inside a
  running machine. A control was built the same way with the old code, so
  the method's own cost shows. Medians of 20 machines each:

| | Before | Control | After |
| --- | --- | --- | --- |
| Create to host ready | 1,189 ms | 1,218 ms | 1,252 ms |
| Boot, on a fresh machine | 524 ms | 525 ms | 610 ms |
| Wake a paused machine | 268 ms | 269 ms | 262 ms |
| Claim a parked machine (resume, boot) | 443 ms | 401 ms | 413 ms |
| Pause | 545 ms | 511 ms | 465 ms |
| Memory in use, fresh machine | 546 MB | 547 MB | 546 MB |

Waking, claiming and memory are unchanged. Only the boot of a freshly
created machine is slower, by 85 ms (significant), within a create-to-ready
difference that isn't. A second build of the same image booted 111 ms
slower than the first, so how a build lays out the machine's snapshot
matters as much as its contents. Boot is one request the agent answers from
memory, so no Mako code on it got slower.

## November 19: WebCodecs in the desktop app

Live video no longer needs FFmpeg where Mako's desktop app is open. The desktop
keeps a page with no window (`src/live-video/page.ts`, loaded by
`electron/live-video-electron.ts`) whose WebCodecs `VideoEncoder` encodes H.264
with the platform's hardware (VideoToolbox, Media Foundation, VA-API), else
Chromium's OpenH264. The host asks for it on `/desktop`
([`contracts/live-video.ts`](../packages/host/src/contracts/live-video.ts)): a
session opens, and each unit comes back as an encoded `ControlVideoPacket`. The
encoder (`src/lib/live-video-encoder.ts`) keeps the `avcC` WebCodecs gives only
with its first key frame and puts it on every key unit, holds at most four
frames in a hardware encoder and two in software, flushes one that sits on a
full queue, and falls back from hardware to software when hardware is missing
or fails. `BrowserVideo` keeps its pacing, posters, recovery key frames and
acknowledged backlog; a source that encodes for itself (`EncodedVideoSource`) is
asked for a key frame instead of having its encoder restarted.

- **Mako's own pages** (the desk browser's hidden windows) are captured as a
  tab, `webContents.getMediaSourceId`: Chromium sends a frame only when the
  page paints, so there's no JPEG, no screencast and nothing for a still page.
  The CDP screencast stays as the fallback, and takes over if the capture
  can't start or stops while viewers watch.
- **Any app's window** (computer use) is captured through `desktopCapturer`
  (ScreenCaptureKit, Windows Graphics Capture, PipeWire or X11) into the same
  encoder. Those capturers repeat a still window about 29 times a second, so
  each frame passes a change gate first (`src/lib/live-video-gate.ts`): a
  160×100 copy made on the GPU is compared with the last, and an unchanged
  picture is encoded twice more, then once a second. A window's preview now
  streams to remote viewers; it needs the desktop app.
- **A tab elsewhere** (a person's Chrome, a direct CDP browser) still sends
  the screencast's JPEGs. With the desktop app open they are decoded and
  encoded there (`desktopLiveEncoder`), else by FFmpeg, as before.
- A Mac now serves its previews' video to the account's other devices on its
  gateway link (`controlVideoMedia`), as a cloud machine does.

Measured on an M3 Max with the spike's scene (a 1280×800-point window, 2560×1600
pixels, animating every frame), 15 s per case, Electron's processes and FFmpeg
summed, host in the Electron process:

| Viewer box, cap | Scene alone | Screencast + FFmpeg | Tab capture + WebCodecs |
| --- | ---: | ---: | ---: |
| 1280×800, 30 | 40.8% | 129.5% (30 fps, 11 ms) | 62.6% (30 fps, 8 ms) |
| 2560×1600, 60 | 58.8% | 473.0% (60 fps, 29 ms) | 62.4% (60 fps, 13 ms) |
| 1280×800, 30, still page | 0.2% | 0.2% | 0.2% (no frames) |

Times are frame age at the viewer, median. Bandwidth matches (2.3 and 6.6–7.2
Mbit/s). The screencast's JPEG encoding is most of the old cost (78% and 295%
in the browser process), which the tab capture removes; the encode itself moves
to the GPU.

Encoding the screencast's JPEGs in the desktop instead of FFmpeg, with the host
as its own process: 180.4% against 197.7% at 1280×800/30, and 422.5% (50 fps)
against 417.9% (46.5 fps) at 2560×1600/60, with frame age 17 → 35 ms and
52 → 89 ms. The JPEGs' extra hop and decode cost what FFmpeg did: this path is
for being off FFmpeg, not for speed. With the host inside Electron's browser
process it fell to 8 fps at 2560×1600/60. Window capture needs an awake,
unlocked screen and wasn't measured; the gate was, on a canvas that repeats its
picture at 30 fps: at most four frames in 2.5 s.

## November 20: a cloud machine's tab, encoded in its own Chromium

A cloud machine's tab no longer goes through the screencast and FFmpeg. The host
loads a small extension into the machine's Chromium
([`machine-capture.ts`](../packages/control-runtime/src/machine-capture.ts)),
written into its data folder before each launch and allowlisted with
`--allowlisted-extension-id`, so `chrome.tabCapture` needs no gesture. Its
offscreen document runs the same `CaptureSession` and WebCodecs encoder as the
desktop's live video page ([`src/live-video/machine-capture.ts`](../src/live-video/machine-capture.ts),
built by `scripts/build-machine-capture.mjs` into the host's `dist`). The host
drives it over a DevTools connection of its own, not the agents', and each unit
comes back through a `Runtime.addBinding` binding. The extension's pages are
never listed as tabs.

Why the extension and not `getDisplayMedia({ preferCurrentTab })` in an
isolated world, as planned: the spike's 22 fps at 1280×800/60 was the encoder
sharing the page's main thread. With the page busy for 40 ms a frame, an
in-page encoder kept 13.4 fps at 40.6 ms an encode, where the offscreen document
encoded every frame the page painted (24.7 fps) at 3.1 ms. A tab capture also
follows the tab through navigations, works for pages that aren't secure
contexts, and shows no "sharing this tab" bar; `getDisplayMedia`'s bar took
57 px off the page's viewport. The offscreen document's renderer costs about
34 MB (PSS) while the machine's browser runs, and nothing while no one watches.

Two Chromium details: without a `minWidth`/`minHeight` below the limits, a tab
capture is scaled up to the limits and letterboxed; and a tab capture's track
never settles `applyConstraints` (Chromium 156, headless), so a new viewer box
captures again.

Measured in a GPU-less Linux container (OrbStack on an M3 Max, arm64, 2 CPUs
like the machines cloud Threads run on, Debian's Chromium 156), the product's
`BrowserVideo` to one viewer at its full size, 12 s per case
(`scripts/bench-machine-tab-video.mjs`; whole-container CPU):

| Window, cap | Screencast + FFmpeg | Extension + WebCodecs |
| --- | ---: | ---: |
| 1280×800, 30 | 87% (30 fps, 1.4 / 17 ms) | 66% (30 fps, 4 / 7 ms) |
| 1280×800, 60 | 118% (60 fps, 2 / 5 ms) | 80% (60 fps, 3 / 5 ms) |
| 1920×1080, 30 | 138% (30 fps, 10 / 25 ms) | 71% (30 fps, 4 / 5 ms) |
| 2560×1600, 60 | 202% (50 fps at 1898×1080, 28 / 68 ms) | 154% (60 fps at 2560×1512, 4 / 6 ms) |
| 1280×800, 30, page busy 40 ms a frame | 149% (24 fps) | 127% (24 fps) |
| 1280×800, 30, still page | 1.8% | 2.7% |

Times are capture to viewer, p50 / p95. The host's own share fell from about
10% to 2%: it no longer reads base64 JPEGs or feeds an encoder.

A viewer still paints at once. A capture that encodes for itself has no frame on
the host, so `BrowserVideo` asks the source for a poster (`previewPoster`: the
shared screencast's first frame at the viewers' box, after which the screencast
is left) beside the capture's start, and the viewer swaps to video at the first
key frame; a poster that comes after it isn't sent. The extension checks its
encoder while the tab's stream opens. Three runs each at 30 fps, join to first
picture / first video frame: 1280×800, screencast 35–46 / 121–130 ms against
extension 42–48 / 114–149 ms; 1920×1080, 43–53 / 115–136 ms against 41–58 /
152–187 ms (`scripts/bench-machine-tab-video.mjs`). A screenshot instead of
the screencast's frame took 76–105 ms. `scripts/test-machine-tab-video.mjs`
checks it end to end against a real Chromium.

## November 20: the video helper, for windows and displays without the desktop app

`mako-video` is a small native program with one protocol and two
implementations ([`video-helper.ts`](../packages/control-runtime/src/video-helper.ts)
is its Node side). Units come out as length-prefixed `ControlVideoPacket`s, so
nothing in Node parses H.264; commands go in as a type byte and a length (`K` key
frame, `B` viewer box, `R` bitrate, `F` a picture to encode).

- **Linux** ([`native/video-linux/mako-video.c`](../native/video-linux/mako-video.c)):
  an X display, or one window through XComposite (whatever covers it never
  shows), read with XShm only when XDamage says it changed, scaled and converted
  by libyuv, encoded by OpenH264. With nothing changing it sleeps in `poll`.
  Debian's OpenH264, libyuv and libjpeg-turbo are BSD-style; the machine image
  compiles it in its own stage and adds about 4 MB of libraries.
- **macOS** ([`native/video-macos/main.swift`](../native/video-macos/main.swift)):
  ScreenCaptureKit in the encoder's own NV12, VideoToolbox's low-latency rate
  control. ScreenCaptureKit repeats a still window as `complete` frames, each
  with one dirty rectangle, so the helper compares the planes themselves and
  encodes only a changed picture: a still window cost 2 units in 3 s, a 30 fps
  one about 5% CPU and 42 MB resident. Shipped in `Contents/MacOS` beside the
  sleep watch.
- **Windows** ([`native/video-windows/mako-video.cpp`](../native/video-windows/mako-video.cpp)):
  Windows Graphics Capture for a window (its HWND, as Electron's `window:<hwnd>:0`
  names it) or a display, which sends a frame only when the desktop composes a
  change; the helper copies it out of the pool on arrival, reads it back at most at
  the asked rate and compares it with the last, since a composition isn't always a
  change. It converts and scales on the CPU (BT.601, as Linux) and encodes with
  Media Foundation: the GPU's hardware encoder where one enumerates, else Windows'
  own (`CLSID_MSH264EncoderMFT`), in low-delay VBR, which follows `R` without a key
  frame (peak-constrained VBR ignored it). The pointer stays out and the capture
  border is turned off where Windows allows. JPEGs decode with WIC. MSVC builds it
  with the C runtime linked in: one 297 KB `.exe` that needs only Windows 10 1903 or
  later (Windows Server 2025 encodes without its Media Foundation feature). A window
  whose process ends is noticed within half a second even when Windows doesn't say
  it closed.

The host captures an app's window with the desktop app where it's open, else with
the helper (a Mac, Windows, or Linux with `DISPLAY`). A Wayland session needs the
portal's PipeWire stream, which the helper doesn't read yet.

OpenH264's screen-content mode finds scrolls and spends about a third of the
bits, but runs on one thread at two to three times the cost (21 ms a 2560×1600
frame against 7 ms). Live video uses its real-time camera mode with one slice
and thread per 0.6 megapixels (at most four), which is what fixed the spike's
2560×1600 throughput (26 fps, 33 ms an encode). Frame skipping keeps the bitrate
a ceiling: asked for 0.6 and 1.5 Mbit/s on moving text, it sent 0.49–0.50 and
1.0, where the spike's settings overshot 2.5–8 Mbit/s targets with 6.4–11.6.

Measured in a 2-CPU container (arm64, no GPU), an Xvfb screen with a plain Xlib
app drawing as fast as it could (about 25 fps at 30 and 48 at 60), 10 s per case
(`scripts/bench-video-helper.mjs`), encoder process CPU against FFmpeg's x11grab
with Mako's libx264 arguments:

| Screen, cap | FFmpeg x11grab + libx264 | Helper (fps, encode p50, capture to unit p50) |
| --- | ---: | ---: |
| 1280×800, 30 | 99.9% | 21.1% (24.7, 5.1 ms, 6 ms) |
| 1280×800, 60 | 131.1% | 38.6% (47.5, 4.8 ms, 6 ms) |
| 1920×1080, 30 | 116.0% | 33.2% (24.7, 6.3 ms, 9 ms) |
| 2560×1600, 30 | 135.6% | 44.4% (24.6, 7.5 ms, 11 ms) |
| 2560×1600, 60 | 185.9% | 48.0% (48.0, 4.0 ms, 6 ms) |
| 2560×1600 into a 1280×800 box, 30 | 141.1% | 17.8% (24.1, 4.0 ms, 7 ms) |
| 1280×800, 30, still screen | 102.8% | 0% (one unit) |
| One 1280×800 window, 30 | — | 17.0% (24.3, 4.0 ms, 5 ms) |

FFmpeg encodes 30 or 60 frames a second whatever changes; the helper encodes the
frames the app drew. Every unit the helper sent decoded.
`scripts/test-video-helper.mjs` (Linux) and `scripts/test-video-helper-mac.mjs`
check them end to end; `scripts/test-video-helper-protocol.ts` checks the Node
side against a fake.

## November 20: recordings without FFmpeg

A recording's pictures are still drawn in its worker (sharp, with the cursor),
but encoded by the video helper's `frames` mode: VideoToolbox on a Mac (the
ordinary encoder at quality 0.85; its low-latency rate control with no bitrate
dropped every frame after the first), OpenH264 at a constant quantizer on
Linux, a key frame a second either way. Each unit is written as its own MP4
fragment the moment the next gives its duration
([`mp4.ts`](../packages/control-runtime/src/mp4.ts)), laid out as FFmpeg lays a
one-sample fragment out, so a crash keeps every unit but the newest. The file is
then read back with Mediabunny (MPL-2.0, pure JavaScript) instead of FFprobe:
nothing is published because a file exists. A native capture's video is read
the same way, its idle stretches are cut by writing its packets again at new
times (no decode), and its pointer is drawn by the Mac helper's `overlay` mode
(AVFoundation decodes the video, CoreGraphics draws the pointer pictures over
each frame in the video's own color space, VideoToolbox encodes). A Linux
driver records through an FFmpeg on PATH, so there that FFmpeg draws the
pointer; without one the video is kept as it is and the pointer stays in the
timeline. Every stream says BT.709, so FFmpeg's decoder and a browser's give
back the colors that went in (they read the Mac's untagged stream as BT.601,
seven levels off).

A recording needs the helper; without one it is refused before the capture
starts, with what to install. Checked on a Mac and in a Linux container by the
recording suite (`npm run test:control-recording`), where an FFmpeg on PATH
decodes the files as an independent check.

## November 20: posters and thumbnails

A picture's thumbnail and inline rendition are scaled with sharp. A video gets
a poster only where an FFmpeg is already on the machine's PATH; otherwise its
read has no `posterUrl` and the transcript's tile draws the video's own frame
half a second in (`<video preload="metadata">`), as the player already did.

## November 20: no FFmpeg ships

Nothing Mako builds or ships contains FFmpeg any more: the GPL FFmpeg/x264
recipe (`build-control-media.mjs`, `vendor/control-media`, its source cache and
workflow), the Mac app's `Resources/control-media`, the host image's FFmpeg
stage, `control-media.ts`, the MOV input and the FLV reader are gone. A
screencast's JPEGs (a tab in a person's Chrome) are encoded by the video
helper's `frames` mode where it's installed (every Mac app and Linux image),
else by the desktop app's WebCodecs (`desktopLiveEncoder`, Windows); with
neither, its live video says so when a viewer joins. Recording refuses before
capture without the helper.

FFmpeg remains only where it isn't Mako's: a Linux driver records a native
window through the FFmpeg on PATH (the control runtime's `native-os` image keeps
Debian's for it, and Mako draws that video's pointer with it), a host with an
FFmpeg on PATH makes video posters, and the checks decode their results with an
FFmpeg the CI runner installs. `scripts/linux-host/prove.mjs` checks the host
image has the helper and no FFmpeg.

## November 20: one source contract, and a bitrate that follows the viewers

`BrowserVideo` now knows one thing about where pictures come from: a
`VideoSource`, which encodes for itself and hands over `ControlVideoPacket`s,
and may send posters. The desktop app's captures, the machine browser's tab, the
video helper's display or window, and the screencast are all one: the
screencast is `screencastVideo(frames, encoder)`, which owns its pacing, its
encoders (one per frame size), their failures (three in a row end it) and the
poster each frame makes. `BrowserVideo` tries its sources in order and moves to
the next when one can't start or ends, keeps the newest poster for a viewer that
joins or lost its picture (a fetched one only until the first key frame), asks
the source for key frames (again after two seconds if none comes; at most one a
second for viewers that fell behind), and fans units out. An encoder that keys
on request (the helper's) is asked rather than replaced, so a joining viewer no
longer costs a new encoder process.

The bitrate follows the slowest viewer, from the acknowledged backlog every
viewer already reports (`media-ack`): once a second, down a third while one holds
more than a quarter of its 512 KB allowance untaken, back up a quarter after
three calm seconds, between 250 kbit/s and what the picture's size and rate get
(`liveVideoBitrate`). Every source takes it in the encoder it has, with no key
frame: the helper's `R` command, the WebCodecs encoder's reconfigure (in the
machine browser's capture page and the desktop's live video page, through a new
`live-video-rate` ask; an older desktop keeps its own rate). Before this, a slow
link only skipped to key frames, each a whole picture at full rate.

## November 20: the video helper on Windows, measured on a hosted runner

`scripts/test-video-helper-windows.mjs` checks the Windows helper end to end on
GitHub's `windows-latest` (Windows Server 2025, 2 cores / 4 threads of an EPYC
7763, Hyper-V video and no GPU, so Direct3D runs on WARP and Media Foundation's
software encoder encodes), in the runner's console session at 1024×768
(`.github/workflows/windows-video.yml`). Every unit was decoded by an FFmpeg
the job installs for the check.

| Case | Result |
| --- | --- |
| 640×400 WinForms window painting 21 times a second | 20–23 units/s, 5% of a core, paint to unit at Node p50 33 ms / p95 52–64 ms |
| 1280×720 window, cap 60 (the fixture paints about 25 a second) | 25 fps, read back 2.2 ms, convert 1.0 ms, encode 1.8 ms a frame (p50), 158 kbit/s |
| Still window, 3 s | 0 units, 0% CPU; a key frame when asked; a smaller box gives a key frame at its size |
| Window under a topmost window | Its own pixels; its process killed ends the video ("The window closed") |
| Whole display, 1024×768, one window animating | 23 units/s, 23% of a core |
| Frames into a recording (`RecordingEncoderProcess`) | 60 pictures, 2.00 s MP4, a key frame a second, read by Mediabunny, all 60 decoded |
| Bitrate on textured 640×360 at 30 fps | asked 4 → 3.9 Mbit/s; 0.3 → 1.1 Mbit/s (the encoder's floor on this content); 4 then 0.3 by `R` → 3.8 then 1.2 Mbit/s with no key frame |

The display costs more than a window: each composition is read back whole and
compared, where WGC's window capture sends far fewer frames. Hardware encoding
(an `MFT_ENUM_FLAG_HARDWARE` transform, driven by its events) is chosen first
wherever one enumerates and falls back to the software encoder if it fails, but
no hosted runner has a GPU, so that path is unmeasured.

The choice itself is checked (`encodedWith` in the same script, run
44932411452): with `MAKO_VIDEO_ENCODER` at `auto` the helper's summary names
"Media Foundation (software)" and 20 units come out, the fallback at work;
`software` gives the same; `hardware`, asked for outright on a machine with
none, sends no unit and says "No hardware H.264 encoder could start". A
hardware encoder has still never run in CI. The installer's smoke records a
window from a Thread on the installed app to a finished MP4 with no FFmpeg on
`PATH` (`scripts/smoke-windows-install.mjs`). A video's poster isn't made on
Windows (`video-poster.ts`); a player draws the video's first frame.

## December 3: a window waits for its next frame instead of an event per frame

A window's preview of a tab took two turns of the host's thread per frame: the
host sent every client a `control-activity` event as each frame came in, and the
window then asked for the frame. On a busy host each turn waits behind whatever
holds the thread, so a preview whose capture ran at 60 fps was painted at a
fraction of it. The card's "N of M fps" says just that: M frames reached the
host, N were drawn.

Now the window names the frame it holds (`mako:control-preview`'s fifth
argument) and the host answers once a newer one is there, or after a second
(`ControlPreviews.next`). No event goes out per frame unless a watcher still
reads on events (a desktop from before this, which the host tells apart by
the argument), and a desktop asks this only of a host that says `previewHeld`.

Measured with `audit-control-preview.mjs --shared-host` (desk browser, 1080p
animating fixture, one 288×162 viewer, 10 s), against the same build without
it. "Busy" holds the fixture host's thread 30 ms or 40 ms out of every 50 ms:

| Case | Before | After |
| --- | --- | --- |
| Idle host, three runs | 58.0–59.6 fps, 601–606 events | 59.7–60.0 fps, 0 events |
| Idle host, publish to the window's store p95 | 2.8–15 ms | 1.5–2.1 ms |
| Host thread 60% busy, two runs | 34.4 and 33.2 fps | 47.8 and 45.4 fps |
| Host thread 80% busy | 22.7 fps | 24.7 fps |
| Recording at the same time | 56.4 fps, 1.45 cores | 58.8 fps, 1.31 cores |

Click to visible is unchanged: 59–62 ms before and 59–60 ms after on idle repeats (a first run after read 78 ms; its repeats didn't). Under a thread busy 80% of the
time the gaps it leaves bound the rate whatever the protocol, so a preview
there stays slow until frames stop passing through the host's thread.
## December 3: 60 fps for a viewer looking closely, while the machine has room

A remote viewer's video ran at 30 fps whatever it drew: `BrowserVideo`'s rate
was fixed, and nothing asked for another. Now the rate is chosen for the
viewers' largest box (`liveVideoFps`): 60 while one draws at least 640×400
and at most 1280×800 device pixels (an enlarged preview, a panel) and the
machine's one-minute load is under half its cores, kept until it passes three
quarters; 30 for a card, above 1280×800, or on a busy machine. A change
restarts the capture at its rate, at most once every five seconds, since each
costs the viewers a key frame. A change those five seconds hold back is made
the moment they end. No client changes: the box they already send
says how closely they look.

Measured on a staging cloud machine (2 vCPU Xeon at 2.6 GHz, no GPU) with
`bench-machine-tab-video.mjs`, the tab capture extension, a page moving six
blocks and scrolling text, 10 s per case, whole-machine CPU:

| Box | 30 fps | 60 fps |
| --- | --- | --- |
| 576×360 | 26% of a core, 0.75 Mbit/s | (stays 30) |
| 1280×800 | 80%, 2.2 Mbit/s, 30.5 fps | 116%, 4.4 Mbit/s, 60.3 fps |
| 1920×1080 | 140%, 4.4 Mbit/s | 147%, 43 fps reached: saturated (stays 30) |
| 1280×800, page busy 40 ms a frame | 24 fps | 24 fps: the page's own rate |

## December 3: a tab's frames reach the window without the host's thread

Held reads take one turn of the host's thread per frame, so a host busy with
other work still slows a preview: 22.9 fps on the extension path with the
thread held 80% of the time. Now, where the tab's transport can, its frames
skip that thread altogether. The Mako Browser extension's native host, its own
process, sees every `Page.screencastFrame` first; when the host taps the tab's
session (`Mako.tapScreencast`, the native host's own command, which a browser
reached any other way refuses as unknown), it also posts each frame's JPEG to
the host's frame server (`preview-frames-worker.ts`, a worker thread on a
socket beside the host's). The preview's read names that stream and its read
key (`frames`), and the desktop reads frames there (`mako:control-preview-frame`
in `client-main.ts`), newest first, each read held until a newer one is
published. The host's thread keeps what decides: it opens and ends the stream,
and a preview that stops (its turn paused, its grant revoked, its tab
changed) ends it at once, answering every waiting read and cutting the
producer off. A screenshot untaps the session around its capture, so its
transient frames never reach the stream. The host still gets every frame and
acks it, for recordings and remote viewers. Direct CDP and the desk browser
refuse the tap and keep held reads. A Windows host, whose pipe namespace any
account shares, has no frame server.

`audit-control-preview.mjs --shared-host --extension` on Chrome for Testing
with this checkout's extension and native host under a scratch home (1080p
animating fixture, one 288×162 viewer, 10 s), the fixture host's thread held
the given share of the time:

| Host thread busy | Before held reads | Held reads | Frame server |
| --- | --- | --- | --- |
| Idle | 55.2 fps | 60.1 fps | 56.4–60.1 fps |
| 60% | 29.3 fps | 41.4 fps | 59.4–59.8 fps |
| 80% | 21.0 fps | 22.9 fps | 58.8–59.5 fps |

Two runs of the frame server each. Frame gaps p95 17–22 ms with it under
every load, against 53–59 ms before; publish to the window's store p95
1.4–1.8 ms. While a consumer takes full size (a recording, a boxless read),
the frame server passes the tab's full frames, which the window's decoder
scales; nothing on the way rescales them.

## December 3: a directly reached Chrome's frames skip the host's thread too

A Chrome reached over its debugging port (and a cloud machine's own Chromium)
has no native host of its own to send a tab's frames to the frame server, so
each screencast frame still crossed the host's thread on its CDP WebSocket. Now
the frame server takes such a tab's frames itself: when a preview's tab is on a
browser reached directly at a loopback endpoint, `BrowserService.previewTap`
hands the frame server the browser's endpoint and the tab's target id
(`PreviewFrames.cast`), and the worker opens its own connection, attaches a flat
session of its own, runs `Page.startScreencast` at the viewers' box, acks each
frame itself and publishes it to the stream (`preview-frames-cast.ts`). It
refuses an endpoint off the loopback. The host's thread still decides: it
starts the cast, pauses it around a screenshot (the cast's screencast stops
before the host's own does, so a clip's transient frames never reach it), sizes
it as the viewers resize, and ends it with the stream, at once, when the turn
pauses, the grant is revoked or the tab changes. A cast whose connection or tab
goes is reported back, and the windows return to the host's own reads. Mako's
desk browser, whose endpoint is the host's own, is never cast.

Two screencasts on one target run side by side in Chrome 156: each session gets
its own frames at its own size (99.5 fps each on an animating page, 1080p and
288×162 together), and one session's acks, late by 200 ms or never sent, don't
pace the other's. So the host keeps its own screencast while the frame server
runs one: it still feeds recordings and remote video, it holds the tab's
focus emulation, it gives a new window its first picture and a boxless read
its full-size frame, and its per-frame authorisation ends the preview at the
first frame after the turn pauses. None of its frames waits for a window any
more, and since December 11 the preview's share of it is a thumbnail while the
cast runs (below).

`audit-control-preview.mjs --shared-host --direct=<port>` against a scratch
Chrome for Testing started with `--remote-debugging-port` (1080p animating
fixture, one 288×162 viewer, 10 s), the fixture host's thread held the given
share of the time. Before is the same build with the frame server off
(`MAKO_PREVIEW_NO_FRAMES=1`), which is how direct CDP ran until now:

| Host thread busy | Before: held reads | After: the frame server's own screencast |
| --- | --- | --- |
| Idle | 57.3 and 60.1 fps, gaps p95 17 and 19 ms | 58.4 and 60.0 fps, gaps p95 19 ms |
| 60% | 43.0 and 45.6 fps, gaps p95 50 ms | 59.9 and 60.2 fps, gaps p95 19 and 20 ms |
| 80% | 25.3 and 24.9 fps, gaps p95 53 and 51 ms | 60.0 and 60.0 fps, gaps p95 20 and 18 ms |

Two runs each. After, the window read 587–667 frames from the frame server per
run and the host 9 or 10 times. The host process, worker included, used 0.11
and 0.12 cores idle against 0.09 before: the second screencast's frames, taken
on the worker.

## December 4: a desk page is painted from the window's own capture

A page of Mako's desk browser is a hidden window the desktop app made, yet its
preview crossed the host: the page's screencast reached the host as base64
inside `/desktop` frames, and each frame then waited on the host's thread for a
window to read it. Now the window paints the page from its own desktop's
capture, as it already does an app's window. A read of a preview showing a desk
page names it (`page`); the window asks its desktop for the page
(`mako:control-preview-page`), and the desktop that made the page answers
with a tab capture id for that window (`webContents.getMediaSourceId`), on the
host's word that the preview shows that page now and may stream. The card
plays the capture in a `<video>` (`DeskControlPreview`), and its reads then say
they paint the page themselves (their sixth argument, to a host that says
`previewPages`). Once every watcher paints it, the host's own screencast of the
page steps back and no frame of it crosses the host for the preview; a watcher
that reads frames (an older window, a desktop that didn't make the page) brings
it back. Recordings and remote video keep their own consumers of the page's
screencast, as before. Until the capture plays, and where it can't, the
host's frames show as before.

The host's thread still decides. A painting window's held read is answered at
once when the preview stops (its turn paused, its grant revoked, its tab
changed or closed), and a read that no longer names the page unmounts the
capture; between turns the page is neither offered nor named. Its held reads
otherwise wait for the activity alone, so a painting window reads the host
about once a second.

The card's "N of M fps" counts frames the `<video>` presented against frames
the capture delivered (`MediaStreamTrack.stats`, at most 60 a second, only as
the page changes), so a still page drops nothing and a busy window shows its
shortfall.

`audit-control-preview.mjs --shared-host` (the desk path: 1080p animating
fixture, one 288×162 viewer, 10 s), the fixture host's thread held the given
share of the time. Before is the same build with pages off
(`MAKO_PREVIEW_NO_PAGES=1`), which is how the desk path ran until now:

| Host thread busy | Before: held reads | After: painted from the window's own capture |
| --- | --- | --- |
| Idle | 60.1 and 60.0 fps, gaps p95 18 ms | 59.2 and 59.1 fps, gaps p95 20 and 21 ms |
| 60% | 51.0 and 52.0 fps, gaps p95 41 and 39 ms | 59.3 and 59.0 fps, gaps p95 22 and 24 ms |
| 80% | 24.0 and 22.9 fps, gaps p95 52 and 51 ms | 59.3 and 59.4 fps, gaps p95 20 and 23 ms |

Two runs each. After, the window read the host 9 or 10 times a run against
about 600, and the idle host used 0.011–0.012 cores against 0.095: no frame of
the page reached it once the window painted. The painted page matches the page
itself, each scaled down the same way, at 47 dB, judged at first against
`capturePage`: the host's own full frame was older (see the next section).

## December 4: a preview that starts again shows the page now

When a preview's stream stopped (every watcher left, or they all painted the
desk page themselves), the host kept its last frame, and when a preview started
again it answered at once with that frame, as if current. The restarted
screencast's first frame, the page now, came some 40 ms later, after the
answer: on a still page nothing newer followed, so a card could open on a
picture from long before (in the desk audit, from the run's first second, 13 s
earlier). Chromium wasn't at fault: on a hidden 1080p window, with and without
a tab capture running, a screencast started again and a tab capture started
afresh each sent the page as it is now, first.

Now a stream that starts marks what's shown as not yet current, and a live read
(`ControlPreviews.look`, which the host's handler uses) waits, at most 500 ms,
for that stream's first frame rather than answer with the kept one; a paused
preview's last view still answers at once. A window's first read of a preview
waits the same way, so a card no longer opens empty until its next read.

The desk audit's fidelity check now judges the painted page against the
host's own full frame again, read after the fixture stopped: 47.1 dB, mean
difference 0.76, in each of three runs, where the frame kept from before scored
22.5 dB. The rate is unchanged: 59.2 and 59.1 fps idle (gaps p95 21 and 20 ms),
59.1 fps with the host's thread held 80% of the time (gaps p95 23 ms).

## Which picture survives a pause

The host keeps a last view only for the same source. A browser preview follows
the binding, browser, tab, connection generation and lease. A native preview
follows the process and window IDs. When the source changes, even under the
same label, the host clears the frame, drops unfinished thumbnails and wakes
held readers. If the new stream has no frame after the 500 ms wait, the read
returns an empty frame. An observation can carry the new source's first image,
so the host checks the source before it starts making that thumbnail.

A status update without a bound tab or window leaves the current picture and
its label together. The host cannot distinguish two native windows if both
their IDs and their label are reused without an intervening change.

## December 10: the Mac helper's memory, its pipeline and its first frame

The control media baseline (`docs/public-audits/2026-12-10/control-perf/media-baseline.md`) found three things wrong
with the Mac helper's `frames` mode. Its resident memory grew with every picture it was sent: 2.3–3.4 GB in a 25 s
recording, 4.5 GB in 10 s of raw 1080p frames, where the Linux helper stays under 61 MB. VideoToolbox took 12.8 ms
a 1080p recording frame. And live video's first frame took 0.6–1.06 s, against 58–81 ms on Linux.

**Memory.** The helper read its input on a thread of its own with `FileHandle.availableData`, which returns an
autoreleased buffer, and that thread had no autorelease pool to drain. Every byte ever read stayed alive until the
helper exited. Ten seconds of raw 1920×1080 at 60 fps is 600 pictures of 6.2 MB, 3.7 GB, which is what the helper
held. The input is now read with `read(2)` into one buffer per command, freed once its picture is encoded, inside an
autorelease pool. Every queue drains its pool after each item, and pictures go into pooled IOSurface pixel buffers
instead of a new one each. A 60 s 1920×1080 60 fps recording now peaks at 62 MB, and raw 1080p60 input stays at
63 MB from its first second to its last.

**Pipeline.** A picture used to be read, drawn and handed to VideoToolbox on the input's thread, so the next one
waited in the pipe until all of that was done. Now each stage runs on its own queue: the input, `decode` (a JPEG
drawn, or raw RGB rearranged into BGRA by vImage, which gives the same bytes as the CoreGraphics draw at a tenth of
the cost) and `work` (the encoder, which submits and returns while the media engine encodes). Commands pass through
the same two queues, so they stay in order behind the pictures before them. At most three pictures are read and not
yet handed to VideoToolbox. Past that the input isn't read, and the writer skips its slot as it does with a busy
Linux helper. The count ends at the hand-over, not at the encoded unit: a real-time session may hold a frame until
more arrive, and counting held frames stopped the input that would bring them (a recording then ended with "Video
encoder stopped consuming frames" in 5 of 20 runs).

Sessions stay real time, recordings' too. Without real time the media engine encoded a 1920×1080 recording frame in
6.3 ms against 11.8, and a 1280×800 one in 3.7 against 7.1, which looked like a free halving. On the desk, under
load averages of 9 to 33 with its preview and a recording running (`audit-control-preview.mjs --recording`), it
wasn't. One run's encode p95 reached 46 ms, against at most 27 ms in real time. In three rounds alternating the two
with main's helper, recordings kept 37–51 encoded frames a second without real time, 46–57 with it, and 46–57 with
main's helper. With pictures pipelined, the encoder's time per frame isn't what limits a recording: the host's drawing
and its worker are.

**First frame.** VideoToolbox takes 0.3–1 s to make a process's first low-latency session and about 90 ms for its
first ordinary hardware session. Every later session, at any size, takes about a millisecond. Live video starts a
helper on the screencast's first frame, so the whole cost came before its first unit. The helper now starts both
sessions as soon as it knows the size (the viewers' box for `frames`, the capture's size for a window or display),
off the work queue. The ordinary hardware session encodes the pictures that come before the low-latency one is ready,
at the same bitrate. The first picture after that switches to the low-latency session with a key frame, whose avcC a
viewer reconfigures to as it does at any key frame. From spawn to first unit the helper now takes 126 ms at
1280×800 and 129 ms at 1920×1080 (p50 of 8), down from 378 and 380. What's left is the ordinary session's creation
and its 26 ms first encode. Hardware is still required for both.

The baseline's encode-only bench (`bench-video-helper-encode.mjs`) counts its own Node process in the helper's
group, because its JSON argument contains the helper's path. Its process sampler also calls `ps -A` synchronously
every 500 ms, which holds Node's event loop and skips slots on its own. Without the sampler, 1080p60 JPEG input
skipped 34 of 602 slots with the old helper and none with this one, and raw 1080p60 input skipped 6 and 5.

## December 11: recordings composed in the video helper

A browser recording's worker decoded every screencast JPEG with sharp, resized it into the video (and again into the
zoomed window while zoom ran), drew the pointer, ripple and key hint over it, and piped 6 MB of RGB a frame at 1080p
to the helper. On a Mac that was 0.63–0.65 of a core on the host at 1080p60. Now the host sends the JPEG as it came
and the helper composes the picture before it encodes.

**What moved.** The host still decides everything about the look. `layoutRecordingFrame` (`recording-render.ts`)
works out the canvas (the page fit into the video, larger while zoomed), the window kept from it, and each sprite and
where it goes, from the same motion and the same rasterized art as before. The worker registers each sprite with the
helper once (`'S'`: an id and premultiplied pixels; `'X'` when it's evicted from a 48 MB budget), and per picture
sends a format 3 `'F'`: the size, the ground colour, the canvas and window, the sprite ids and places in drawing
order, and the JPEG, or no JPEG when the page is the one it last sent. A picture that only holds the last one is a
13-byte format 4. The helper (`native/video-composite/composite.c`, shared by the Mac and Linux helpers) decodes the
JPEG, scales it into the canvas, fills the bars, and blends the sprites in order. It never draws, eases or moves a
pointer. `native/video-composite/composite.h` documents the commands.

**Same pixels.** Each step copies what sharp did, so that the two paths stay interchangeable:

- Decode. On a Mac, VideoToolbox decodes a baseline 4:2:0 JPEG to full-range planes, and the helper upsamples and
  converts them with libjpeg's fancy upsampling and its fixed-point colour conversion. Any other JPEG goes through
  ImageIO. On Linux, libjpeg-turbo decodes with its accurate DCT (not the fast DCT live video uses), which is sharp's
  decoder.
- Scale. `native/video-composite/scale.c` ports libvips 8.18's resize as sharp 0.35 runs it, byte for byte: Lanczos3
  reduce in libvips's row strips, bicubic enlarge, its rounding and fused multiply-adds
  (`npm run test:video-composite-scale`, 472 cases, 0 bytes differ on a Mac, in an arm64 Linux container and on CI's
  x86-64 runner). sharp decodes a JPEG it shrinks three times or more at a fraction of its size, which the helper
  doesn't, so such a picture is still rendered on the host.
  sharp's builds round two of the resize's multiply-adds differently: its arm64 libvips fuses them into one `fma`, its
  x86-64 one (built for the baseline instruction set) rounds the product first, which moved some reduced pixels by up
  to 5 levels. scale.c does as each build does (`FUSED`). A helper declares `"reduce":1` only where it is proven
  exact (`MV_COMPOSITE_REDUCE`: arm64 and x86-64); for any other, the host renders the pictures it makes smaller.

  | Picture | arm64 and x86-64 | Another architecture |
  | --- | --- | --- |
  | Kept at its size (1:1) | helper | helper |
  | Enlarged (zoom, a small page in a larger video) | helper | helper |
  | Reduced by less than 3 (a HiDPI page, a smaller video) | helper | host |
  | Reduced by 3 or more (shrink-on-load) | host | host |
  | Not a JPEG | host | host |
- Blend. Premultiplied sprites over the picture, rounded.

The zoomed window used to pass through a quality 80 JPEG between its two sharp steps, because its `toBuffer()` had
no format. That round trip cost 36.6–39.4 dB against the same resize kept raw, up to 68 levels around text. It's an
accident, not a look, so the host path now keeps raw pixels too (zoomed frames are a little sharper).

`scripts/prove-recording-composite.ts` renders the same frames both ways. It uses real screencast JPEGs from a
scratch Chromium at a device pixel ratio of 1 (1920×1080) and 2 (1280×800, whose JPEGs Chrome sends at 1728×1080 or
2560×1600), and drives one timeline of glides, a click, typed keys and zoom through `pointerAt`, `captionAt` and
`zoomAt`. On a Mac, 120 frames per scenario, every case (pointer, ripple, key hint, zoom, each at both ratios) has a
largest channel difference of 3 to 5, a mean of 0.005–0.015 and a PSNR of 66–71 dB. The page alone, without sprites,
differs by nearly as much, so it's the JPEG decoders' inverse DCT, which rounds a level or two apart between
VideoToolbox and libjpeg. In a Linux container (150 frames per scenario), where libjpeg-turbo's accurate DCT is
sharp's own decoder, the page alone is identical in all 27 cases, and a composed picture differs by at most 2 (mean
0.001–0.005, 71–78 dB), only under a sprite: the host rounds each premultiplied sprite channel and the helper rounds
the blend, where libvips blends the unpremultiplied sprite in floating point and rounds once.

**Few pictures in flight.** A write used to count as done once the pipe took it. On Linux the helper's input is a
socket whose kernel buffer holds some 200 KB: one rendered 640×480 picture, or dozens of small composed ones queued
ahead of a helper that's behind, which then reach the video late and all at once (a recording whose encoder was
throttled froze for 0.7 s). `RecordingEncoderProcess` now sends a picture only while at most four given before it
are unanswered by a unit. Units come in order, so one skipped by the encoder is dropped from the count when a later
one comes.

**Negotiated.** The host asks `mako-video features` as a recording starts and composes only with one that answers
`"composite":1`, and gives it reduced pictures only if it also answers `"reduce":1` (`helperDraws`). The Windows helper, an older helper and one whose answer can't be read get rendered pictures as
before (`scripts/test-video-helper-protocol.ts`, `scripts/test-recording-composite.ts`).

**Measured** on an Apple silicon Mac (other work running, load average 6–10), `bench-control-media.mjs --only=recording`,
25 s of the moving fixture through the product's recording, two runs each:

| Case | Distinct fps before | after | Host cores before | after | Helper cores before | after | Helper peak RSS MB before | after | Finalize ms before | after |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1920×1080 at 60 | 57.8, 57.8 | 57.8, 57.8 | 0.65, 0.63 | 0.17, 0.16 | 0.15, 0.16 | 0.26, 0.26 | 56, 63 | 70, 69 | 603, 627 | 648, 603 |
| 1280×800 at 60 | 57.8, 57.9 | 57.6, 57.7 | 0.49, 0.46 | 0.16, 0.17 | 0.10, 0.10 | 0.15, 0.15 | 45, 45 | 55, 55 | 605, 403 | 404, 606 |
| 1920×1080 at 30 | 29.5, 29.1 | 29.2, 27.4 | 0.39, 0.37 | 0.14, 0.13 | 0.08, 0.08 | 0.13, 0.12 | 62, 56 | 64, 64 | 404, 620 | 405, 607 |
| 1280×800 at 30 | 28.5, 29.6 | 29.6, 29.6 | 0.30, 0.30 | 0.15, 0.13 | 0.05, 0.05 | 0.09, 0.08 | 47, 44 | 49, 50 | 403, 402 | 402, 402 |

Every frame the page sent reached the video before and after: the scratch Chrome's screencast delivers 57.7–58.0
frames a second at 60 here, and the recordings encoded all of them. 60 distinct frames a second is therefore out of
this bench's reach on either path. What changed is the host's cost, the worker's drawing time (7.4–7.6 s of render
per 25 s 1080p60 recording before, 14–16 ms of layout after) and the headroom that leaves under load. On the desk
(`audit-control-preview.mjs --shared-host --seconds=20 --recording`, three runs each), the recording encoded
47.3–57.3 frames a second before and 57.6–57.9 after, and the host and its encoder together took 1.59–1.69 cores
before and 0.77 after. All six runs fail the audit's own marker check the same way (174–179 unreadable frames, the
longest about 2.9 s), on main as on this branch: the audit's recording runs with zoom on, the default since
#2256, and a zoomed frame moves the markers the check reads.

In a 2-CPU, 4 GB arm64 Linux container (Debian, Chromium, Xvfb; not a cloud machine), one run each:

| Case | Distinct fps before | after | Host cores before | after | Helper cores before | after | Helper peak RSS MB before | after | Finalize ms before | after |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1920×1080 at 60 | 57.1 | 59.9 | 0.57 | 0.18 | 0.44 | 0.58 | 61 | 65 | 812 | 803 |
| 1280×800 at 60 | 59.7 | 59.8 | 0.43 | 0.17 | 0.32 | 0.42 | 30 | 32 | 604 | 607 |
| 1920×1080 at 30 | 29.8 | 30.0 | 0.34 | 0.14 | 0.22 | 0.29 | 62 | 65 | 607 | 401 |
| 1280×800 at 30 | 28.2 | 30.0 | 0.28 | 0.15 | 0.15 | 0.21 | 30 | 32 | 404 | 610 |

The host and helper together went from 1.01 to 0.76 cores at 1080p60 there, and the host's peak memory fell by 50–95
MB. `scripts/test-recording-composite.ts` passed 20 runs of 20 on the Mac and in the container.
[The audit](public-audits/2026-12-11/recording-composite.md) keeps the tables and sample pictures.

## December 11: a directly reached Chrome's preview, measured, and one screencast instead of two

A tab in a Chrome reached over its debugging port is the one preview the window
decodes on its CPU: the frame server's cast sends JPEGs, the window's painter
decodes them with `ImageDecoder` and draws them into a canvas. A desk page plays
as a tab capture in a `<video>`. `audit-control-preview.mjs` now measures both
at the desk's real sizes: `--dpr=2` renders the viewer at 2×, `--viewer=WxH
--enlarge` opens the enlarged card (1152×648 CSS, so 1920×1080 frames),
`--viewport=WxH` sets the tab's size, `--still` keeps the page still, and
`--trace` records five seconds of Chromium trace. It also reports each picture's
age (the viewer's paint against the step the tab's page drew, both on the wall
clock), missed display frames, and the scratch Chrome's own CPU with
`--browser-pid`.

On an M3 Max with other work running (load average 5 to 14), against a headed
Chrome 158 on a scratch profile, three 20 s runs each (medians):

| Viewer | Path | fps | Frame age p50 | Click→visible p50 | Viewer renderer | Host |
| --- | --- | --- | --- | --- | --- | --- |
| card at 2×, 1920×1080 tab | direct | 60.0 | 23 ms | 42 ms | 0.090 cores | 0.139 cores |
| card at 2×, 1920×1080 tab | desk page | 59.6 | 25 ms | 37 ms | 0.093 cores | 0.007 cores |
| enlarged at 2×, 1920×1080 tab | direct | 58.9 | 56 ms | 79 ms | 0.234 cores | 0.472 cores |
| enlarged at 2×, 1920×1080 tab | desk page | 59.4 | 32 ms | 41 ms | 0.092 cores | 0.007 cores |

At the card the two paths are equal: the cast sends 640×360 frames, which decode
in 0.4 ms off the main thread. The cost shows up enlarged. A trace of an enlarged direct
run shows where each frame goes: the screencast frame takes 16 ms from Chrome's
capture to the frame server, 2.7 ms on to the window, and 2.3 ms to decode
(`Decode Image` on a worker thread, 130 ms of each second). On the viewer's
main thread each frame costs 1.3 ms: the paint callback and its upload of the
decoded frame (`GpuImageDecodeCache::DecodeImage`, 0.44 ms), and the IPC reply
that carries the JPEG (0.4 ms). The video path's main thread spends 0.15 ms a
frame. Decoding and drawing are not where the age comes from, so moving them to
a worker or to `VideoDecoder` would save under 1 ms of main thread a frame, and
little of the 24 ms the direct path trails by.

The capture side was doing twice the work. While the frame server casts a tab,
the host kept its own screencast at the same viewer size, for the roles above,
though no window paints those frames while it follows the cast, so Chrome
encoded two full-size JPEG streams of the tab. Now the preview's subscription to
the host's own screencast asks for at most 320×320 while the frame server casts
(`ControlPreviews.ownSize`), and its viewers' box again once the cast ends. A
boxless read still takes full size, and recordings and remote video keep their
own subscriptions, so the screencast still takes the largest of them. An
extension's tap forwards the host's own screencast, so it keeps the viewers'
size there.

Before and after on the same machine, interleaved run by run, four pairs, enlarged card at 2× on a
1920×1080 tab: the scratch Chrome used 1.73 cores against 2.68 and the host 0.30
against 0.43; Chrome's capture to the frame server took 12.3 ms against 15.8,
frame age p50 50 ms against 57, at 59 fps either way. At the card the change is
within noise (Chrome 0.51 against 0.54 cores at 2×). Twenty runs of the direct
audit at its default settings then passed every check: 59.4 to 60.0 fps, no
invalid pixel sample.

What's left of the gap enlarged is Chrome's JPEG screencast itself: encoding
and sending 1080p frames, which a tab capture never does. Closing it would take
a video stream rather than JPEGs, not a faster viewer.

The audit's own checks needed three repairs to judge these runs. A headed
Chrome opens the audit's tab in the background, so the tab is hidden once the
capture lets it go, whatever the first probe saw. On a still desk page the
reference frame is a fresh full read, not one kept from before the input. A
directly reached tab's viewer is judged on a frame published after the
full-size read ends, and only once the canvas has drawn it.

### Full reads alongside a direct tab on December 11

A full-size read sent both screencasts to full resolution. This meant a 640×400 card received 1728×1080 JPEGs
from the frame server, even though the reader took its picture from the host. Decoding at three eighths of
1728×1080 gives 648×405. Scaling that to 640×400 blurred the text in the audit fixture (29.6 dB against a
high-quality reduction of the retained frame).

`ControlPreviews` now sizes the two streams independently. The host still sends the requested full picture.
The frame server follows the measured windows while a full read is active, including when they resize. An
unmeasured window waiting for the next frame keeps full resolution. If the cast ends, the host takes over
with the combined demand as before. Recordings, screenshots and the extension's shared capture are unchanged.

Run `scripts/audit-control-preview.mjs` with `--shared-host --direct=<scratch debugging port> --full-reader
--viewport=1728x1080 --dpr=2` to keep a full reader beside the card. The audit counts the frame socket's packet
bytes separately from the host replies. It checks the composited sequence on either side of releasing the
reader and compares the canvas to both its own retained picture and the full capture. On an Apple silicon Mac
the card received 640×400 pictures. The displayed pixels matched the retained JPEG exactly and measured
39.9 dB against the full capture. A pair of loaded runs transferred 46,655,970 bytes in 279 packets before
and 12,193,640 bytes in 289 packets after. Both missed the audit's frame-rate floor. These are transfer
and pixel measurements only.

Two later pairs ran for ten seconds apiece on the same fixture, reversing the order for the second pair.
The card received 42.6 KB per packet instead of 227.8 KB. The viewer decoded a frame in 0.4 ms at the
median, down from 2.3–2.4 ms. Frame age at the offscreen compositor fell from 53.6/69.6 to 36.2/58.4 ms
at p50/p95 in the first pair and from 51.3/84.8 to 28.7/45.4 ms in the second. All four runs delivered
56–59 distinct frames per second and showed all 36 inputs. The old card failed the retained-frame check
twice. The new card passed both times. This measures a concurrent full reader. It says nothing about a
single enlarged viewer or physical display latency.

### Reading a browser response

The browser connection validates numbers and removes prototype keys in the JSON it just parsed. This saves
a second copy of every nested node in an accessibility tree. Observation still requests a fresh tree and
applies the observation schema. No browser command, event order or protocol field changed.

In a loopback replay of one 206 KB, 627-node Chrome response, alternating the two readers 100 times each,
the process used 10.22/25.56 ms of CPU at p50/p95 before and 2.67/9.27 ms after. Each response matched the
original tree. The test includes the loopback server. It excludes the time Chrome takes to build the tree.
`scripts/bench-control-actions.ts` exercises the whole path on a scratch page. It changes a button label
before observing, checks the counter after a click, checks mouse event order and reads an alternating color
from the screenshot returned to the agent. A missing browser or a failed check fails the run.
