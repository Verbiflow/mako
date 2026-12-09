# Waking a device

When the device a Thread runs on is asleep, a phone, a browser, another Mac or an agent can wake it. Another of the
account's devices, awake on the same network, sends it a Wake-on-LAN magic packet, and the Thread reconnects by itself
once the device answers. This page covers what macOS and Linux allow, what each device says about itself, who sends
the packet, and what every surface shows.

Code: `packages/protocol/src/wake.ts` (the packet, the plan, the words when it fails),
`packages/host/src/usage/wake-facts.ts` (what a device reads of itself),
`packages/host/src/usage/device-wake.ts` (sending, waiting, the host calls), and `src/lib/wake-device.ts` with
`src/components/ui/wake-action.tsx` (the shared Wake action, its state and button).

## What macOS allows

- **Reading** whether a Mac wakes for a magic packet takes no root. `pmset -g` prints `womp` (Wake for network
  access) for the power source in use. The MACs, the subnet and the router's MAC come from `os.networkInterfaces()`,
  `netstat -rn -f inet` and `arp -an`. Ethernet and Wi-Fi are told apart by `networksetup -listallhardwareports`.
- **Sending** a magic packet takes no root either: any process can send a UDP broadcast. Mako sends 102 bytes (six
  `0xff`, then the MAC 16 times) to the subnet's broadcast address, on ports 9 and 7, three times each.
- **Turning waking on** (`pmset -a womp 1`) needs an administrator. Mako asks through macOS's own password prompt
  (`osascript … with administrator privileges`), once, from Settings › Devices & sync › Devices on that Mac. It never
  turns it on silently.
- **What wakes.** A Mac on Ethernet with `womp` on, on power, wakes directly. A Mac asleep on Wi-Fi has its radio
  off. Only a Bonjour Sleep Proxy on its network (an Apple TV, a HomePod, an AirPort base station) answers for it and
  wakes it. A device looks for one (`dns-sd -B _sleep-proxy._udp`, `avahi-browse` on Linux) and says whether it found
  one. On battery, `womp` is off by default, and a laptop with its lid closed on battery doesn't wake.
- **A wake is a dark wake.** A Mac woken by a packet comes up for its network with the display off, and goes back to
  sleep within a minute or so. So the device that sent the packet then asks the woken Mac to stay up
  (`mako:wake-hold`). That Mac runs `caffeinate -u` (as if a key were pressed) and holds idle sleep off for 10 minutes
  (`KeepAwake.holdFor`), or for as long as its agents work.
- **Skipped:** `pmset schedule wake` needs root, and the time to wake is never known in advance.
- **Tailscale doesn't help.** A sleeping Mac's Tailscale is asleep too, and a magic packet doesn't cross a tailnet or a
  router. Some device awake on the sleeper's own network has to send it.

Linux: reading `Wake-on` needs `ethtool` (`g` is on), with no root needed to read. Turning it on needs root, so a
Linux machine never sets itself up; its fix names the system's own setting.

## What a device says

Each signed-in device reads its facts (`readLocalWake`) 20 s after it starts and every 10 minutes after that. When
they change, it tells the account (`PUT /v1/devices/<id>/wake`). The account's list carries them on each device as
`wake` (`WakeFactsSchema`):

- `links`: up to 8, each with a `mac`, a `medium` (`ethernet`, `wifi`, `other`), a `lan` and, on Wi-Fi, `proxy`
  (whether a Sleep Proxy answered).
- `wakes`: `on`, `off` or `unknown`.
- `setup`: present when the device can turn waking on itself (a Mac).

`lan` names a network without giving its address: the first 16 hex characters of a SHA-256 of the subnet, its prefix
and the router's MAC (or its address when the MAC can't be read). Two homes both on 192.168.1.0/24 are two
networks. No IP address leaves the device. A cloud older than this keeps no facts (`unserved`, logged once), and a
browser or a cloud machine has none. A device with no facts gets no Wake.

## Who sends it

`wakePlan(target, devices)` picks a device that:

- is online;
- said facts of its own;
- shares a `lan` with one of the target's links.

It prefers a peer on Ethernet. A target set not to wake (`off`), or one only on Wi-Fi with no Sleep Proxy found, has
no plan. The device that asks for a wake never supplies the target's address: the peer reads the target's MACs from the
account's list (`mako:wake-send <device>`). So nobody can use the call to send packets anywhere else.

- **A Mac's window, or an agent:** `mako:wake-device` on its own host. When the host is on the target's network it
  sends the packet itself. Otherwise it calls the peer's `mako:wake-send` through the account. Then it reads the
  list every 2 s until the target answers, and calls the target's `mako:wake-hold`.
- **A phone or browser:** no UDP. It calls the peer's `mako:wake-send` through the gateway (it's in
  `GATEWAY_ALLOWED`), then reads the list itself and calls `mako:wake-hold`.
- **An agent:** the `machine` tool's `wake` action with `device: "Studio"`. It answers `awake` or `not-awake` with
  why and the fix.

## What each surface shows

The Wake action is one action with shared state (`useWake`) and one component (`WakeAction`):

- the quiet-device line on the phone (`QuietDeviceLine`);
- the desk's notice over the composer (`useCopyNotice`) and its off panel;
- each device's row in Settings › Devices & sync › Devices;
- every place picker's rows, through the slot they read (`provideDeviceWake`): Wake Studio, "Waking Studio…",
  Wake again.

What it shows depends on the plan:

- **A peer is on the network:** Wake. Pressed, it says "Waking Studio…", and the line clears by itself once the
  device answers. If it hasn't answered in 30 s (`WAKE_ANSWER_MS`), it says why it probably didn't wake, with
  Wake again. On Wi-Fi it probably lacks a Sleep Proxy, and the fix is a Sleep Proxy or Ethernet. When waking may be
  off, the fix is to turn on Wake from your other devices there. Otherwise it may be on battery with its lid closed, and
  the fix is a key press there.
- **No peer on its network:** no Wake. The fix is what to do on the device itself, and Continue in the cloud stays
  where the Thread may move.
- **This Mac**, in Settings › Devices & sync › Devices: with waking off, "Let them wake it" turns it on with macOS's
  password prompt. On Wi-Fi it suggests keeping another device, a Sleep Proxy or Ethernet on the network.

## Keeping it awake instead

A Mac with agents at work, or serving another place's Thread, already holds idle sleep off (`KeepAwake`, Settings ›
General). A wake adds a 10-minute hold on top of that. Only the person's own lid or a low battery puts it to
sleep while it works.

## Tests and proof

- `npm run test:device-wake` (in the PR gate) covers:
  - the packet's bytes;
  - which peer `wakePlan` chooses, and which targets have no plan;
  - why a wake failed, and its fix;
  - the list's facts, and an older cloud's lack of them;
  - each parser, against real `netstat`, `arp`, `networksetup`, `pmset`, `/proc/net` and `ethtool` output;
  - that reading takes no root;
  - a host sending only to the networks it's on, from its own address, or passing the wake to the peer and waiting;
  - a real packet over loopback.
- `npm run test:keep-awake` covers the hold after a wake.
- `npm run test:device-wake-live` runs two screenless hosts in scratch HOMEs, signed in to the fake cloud. Each reads
  and reports its real facts. Then one stops (its link drops), and a UDP listener on a high port stands in for its
  network card. The test runs:
  - the phone's Wake through the gateway;
  - a desk Wake that goes unanswered, said with why in under 40 s;
  - a desk Wake that the restarted host answers, then holds.

  Every packet is checked byte for byte. The packet names a made-up, locally administered MAC, and a screenless host
  never stirs or holds the Mac it runs on, so the proof neither wakes nor sleeps the computer it runs on.
