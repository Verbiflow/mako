# Viewing another device's screen

A desktop can show, and drive, the screen of another of the person's computers: a display or one window, with the
pointer, keys and wheel going back. It's for what isn't a web page: native apps, games, installers. It opens from
**Settings → Devices & sync**, with **View screen** on a paired desktop's row, and fills the window until closed.

The view opens **View only**. **Take control** starts sending pointer, wheel and keyboard input once a picture
arrives. **Lock pointer** is available during control. Escape releases the pointer. **Stop control** keeps the
picture open and releases held keys and buttons. A failed screen read or rejected input returns the window to
view only. **Close** leaves the view. A [Thread link](cloud-experience.md) never opens a device screen.
To remove trust for future connections, open **Trusted devices** on another trusted desktop and choose
**Revoke** then **Revoke its key** beside the viewing desktop.

## The path

- **Viewer side** (`packages/host/src/usage/device-screens.ts`, `DeviceScreens`). The host holds one watch per screen
  for all of its windows, and each window reads it as a viewer. A read waits up to a second for packets, so a window
  makes about as many reads as the device sends batches. The device encodes no more pixels than the largest window
  draws. A watch that stops is watched again on a backoff, and a refusal reaches the window in words.
- **Served side** (`packages/host/src/control/screen-view.ts`, `ScreenViews`). A watch arrives on the device's direct
  listener as a media watch from the viewing desktop. Its signed request (`SCREEN_VIEW_ACTION`, digest of the session
  and the source) goes through the device's trust: only a desktop paired under **Trusted devices** gets a picture.
  Capture and encoding are the video helper's (`mako-video`, `docs/local-control-streaming.md`). One capture serves
  every viewer of a source, and stops when the last leaves. The code that captures loads only at the first watch.
- **Input** goes as a runtime call (`mako:screen-input`) naming the watch's session. The served side takes it only from
  the device that opened that watch. On Windows the helper replays it with `SendInput` (`mako-video input`), as
  absolute moves over the picture, buttons, wheel, scan-coded keys and text. Only Windows takes input on this fallback path.
- **Transport.** The screen goes over the device's direct route (`docs/direct-routes.md`). The gateway relays media only
  for a Thread's runtime, so a device whose direct route can't be reached shows why instead of a picture. While its
  media is watched, a device's direct route is taken and kept whatever the gateway's speed.

- **mako-screen.** Where both devices have its addon, the picture and the input go straight between them over UDP
  instead, captured and encoded on the GPU (`docs/screen-native.md`). The watch carries the viewer's key and
  addresses under its signature, and the stream through the link carries only the device's answer.

## Who may call what

A window first opens the screen with `mako:screen-view-open`. That call says who is asking, like any call that isn't a
plain read (`peerMatters` in `transport/socket-peer.ts`, `docs/oir.md`), and it returns a key. The window's reads
(`mako:screen-view-read`) and input (`mako:screen-view-input`) go under that key and skip the check. They go many times
a second, and on macOS the check runs `lsof` on every new connection. That added 50–400 ms to each frame and click
when they went without a key. A caller that couldn't open has no key. A host that forgot a key (it restarted) refuses
it, and the window opens again.

## Why Mako's own video, and not a game-streaming pair

The other candidate was a game-streaming host on the served device with its client on the viewer (Sunshine and
Moonlight). Both were measured on a Mac viewing a Windows 11 PC with an AMD GPU on the same LAN. The method was
glass to glass: a square on the PC flips black and white, both clocks are matched, and the viewer's picture is read
at the square.

| | Mako screen view | Game-streaming pair |
| --- | --- | --- |
| Video latency, p50 / p90 | 62 / 402 ms | 30–38 / 95–106 ms |
| Served device CPU (of one core) | ~4% (host and helper) | ~3.5% |
| Served device video encoder load | ~8% | ~10% |
| Bandwidth | 2.6–3.4 Mbit/s | ~2.4 Mbit/s |
| Shows inside the desk | yes | no: its own app and window |
| Pairing | the person's trusted devices | its own PIN pairing per pair of machines |
| Transport | the device's direct route | its own UDP ports, opened on the served device's firewall |
| Installs | nothing beyond Mako | a system service and firewall rules on the served device |

The game-streaming pair is still faster, mostly in its tail. Mako's picture was measured inside a browser tab
in the background, which the browser throttles. Most of its remaining tail is the page not reading for up to 2 s, and
its p50 halved with the fixes the comparison found. It renders in the desk under the trust the person already set up,
needs nothing installed or opened on the served device, and stays one product. The streaming pair can't show inside a
renderer: its transport is UDP with its own encryption and pairing. Mako's own video was chosen, with the latency still
to close:

- measure in a visible desk window, and pace the page's reads and draws for the tail;
- relay device media through the gateway, for devices with no direct route;
- take input on macOS and Linux.

The encoder on the served side mattered most. Media Foundation's AMD transform queued frames, taking about 60 ms from
capture to encoded unit. Driving AMF directly, with the GPU converting the captured texture, took 1.9 ms.

## Tests

- `npm run test:screen-view`: the viewer and served sides in one process, through a stand-in direct route. It covers
  refusals reaching the window, two windows sharing one watch, keys for reads and input, input from the opening device
  only, the helper's input batch, a viewer leaving or resizing while its request is checked, and leaving ending the
  capture.
- `npm run test:screen-native`: the same path offered mako-screen, with a stand-in addon and then the real one
  (`docs/screen-native.md`).
- `npx tsx scripts/test-direct-routes.ts`: media takes the direct route where the gateway answers sooner, and asks for
  routes again rather than waiting out a lookup that found none.
- `npx tsx scripts/test-socket-peers.ts`: open is peer-checked; keyed reads and input aren't.
