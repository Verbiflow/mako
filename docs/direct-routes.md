# Direct routes between devices

Every client reaches a device through Mako's cloud gateway, and that stays true.
When the client and the device are on the same network or tailnet, the
device's calls and live updates can also go straight between them. This page
says what goes direct, how it's secured, what each kind of client can use, and
how a client falls back to the gateway.

## The gateway path

A device's host keeps one runtime link open to the gateway
(`/v1/runtimes/d-<device>/connect`). Each client opens one WebSocket per
endpoint, over `clientSessionOverSockets`:

| Client | Code |
| --- | --- |
| The phone or browser web client | `src/web-client/gateway.ts`, `Gateway` |
| Another Mac's or Linux machine's desk | `packages/host/src/usage/cloud-account.ts`, `CloudAccount.session()` |

Each endpoint is one of:

- a Thread: `/v1/threads/<id>/connect`
- a device's runtime: `/v1/runtimes/<id>/clients`
- the account: `/v1/accounts/<id>/connect`

The client offers its connection token as the subprotocols
`mako.v1, mako.token.<jwt>` and renews it in the socket. The gateway then:

- checks the token;
- admits the client only to runtimes of its own account;
- checks that every operation's actor is the token's own device;
- dedupes repeats of an operation by its ID;
- numbers each conversation's live updates (`LiveTail`) and keeps their tail.

## What goes direct

Only a device's runtime endpoint can go direct. It carries host calls and
the live streams of the conversations it runs (`session:<runtime>:<conversation>`),
and, on a second socket, the ports its Threads serve ("A device's ports", below).
The gateway still handles the account stream, device list and presence,
REST, phone previews, file and media watches, SSH and cloud Threads.

One media watch goes direct only: a device's own screen, which a paired desktop
views (`watchRuntime`, `docs/screen-view.md`). The gateway relays media only for a
Thread's runtime, so while a device's media is watched its direct route is taken
and kept whatever the gateway's speed, and the device's calls take it too until the
last watch ends; then the usual re-check may move them back to the gateway. A watch
with no direct route ends as unavailable and asks for the device's routes again at
once, rather than after the usual wait, so the next watch finds the route.

The gateway is the only place that knows the account as a whole, and the only
way in to a cloud machine.

Before sending a runtime call, the client checks the size of the full UTF-8
message, including the envelope and any base64 data. A request over 4 MiB
(`DIRECT_FRAME_BYTES`) goes through the gateway from the start. This keeps
large uploads within the limits of installed listeners. A small request can
still receive a large reply directly. Other calls and streams keep their routes.

## A device's ports

A Thread on another device can run a web app, a page or a dev server. The desk
opens it as it opens its own Thread's app: the app strip's Open, or the server
under it, goes to `http://<thread>.device.localhost:<port>/` on the desk's own computer
(`conversations/device-previews.ts`). That's a local listener this host makes
for the Thread and port, so the page, its WebSockets (Vite's HMR, streaming
replies) and its cookies stay on one origin, as they would on the device.

Each connection to that listener becomes one stream of the device's port tunnel,
when a direct route reaches it: a second WebSocket on the same listener, at
`/v1/runtimes/<runtime>/ports` (`portTunnelPath`), with the same connection token.
The tunnel carries raw TCP, so HTTP, WebSockets and anything else on the port
work unchanged, and bodies are never wrapped in JSON or base64. One socket
carries every stream, and each binary message is one frame
(`protocol/src/port-tunnel.ts`): a kind byte, a stream number and a payload.

| Kind | Payload | Means |
| --- | --- | --- |
| `open` | port (u16) | Connect a new stream to this loopback port. |
| `opened` | none | The device connected it. |
| `data` | up to 128 KiB | Bytes for the stream. |
| `ack` | total bytes written (f64) | The other side wrote this much; send more. |
| `finish` | none | No more bytes this way; the other way stays open. |
| `end` | reason (UTF-8) | The stream is over, with why if it failed. |

The opener sends a request's first bytes right after `open`, without waiting
for `opened`, so a tunnelled request costs no extra round trip. Each side may
have 2 MiB unacknowledged per stream and acknowledges every 512 KiB written, so
one slow page doesn't hold the others or fill memory. A socket holds at most
256 streams. Text messages are only token renewals and pings, as on the
runtime socket. The desk opens the tunnel when a connection needs it and closes
it after two idle minutes.

The device opens only ports its Threads share (`mako:shared-ports`): its
running app's, servers agents left running, and any port a process an agent
started listens on (`workspaces/agent-ports.ts`). An agent's process is any
descendant of a harness process this host started, on every system, found from
the process table and the listening sockets; a harness's own debugging ports
aren't shared. The desk lists each one under the app, with the command that
listens. The device checks the list again every five seconds and ends the
streams of a port that's no longer shared. It connects only to loopback, so
what it reaches is what it would reach itself.

With no direct route, the same listener sends each request to the gateway's
preview for the device's port instead. The phone opens a device's servers
through the gateway the same way. There, a request crosses the device's link as
`port-open`, and a WebSocket as `port-socket` (link version 44,
`protocol/src/ports.ts`): the device opens its own WebSocket to the port on its
loopback (`transport/port-relay.ts`), and each message crosses whole as one
binary media message, its first byte saying text or binary. The device sends at
most 2 MiB the gateway hasn't said it passed on, so a slow phone slows the app's
socket rather than filling a hop.

`scripts/test-port-tunnel.ts` covers the frames, a page with its HMR socket,
large transfers both ways, half-closing, unshared ports, tokens, the gateway
fallback and which ports count as an agent's. `scripts/proof-port-tunnel.ts`
measures the tunnel between two real computers against a plain connection on
the same network.

## Learning a device's routes

A client asks the device itself, through the gateway, with the passive host
call `mako:direct-routes` (`contracts/direct-routes.ts`). The answer
(`DirectRoutesSchema`, `@mako/protocol/direct-routes`) lists WebSocket routes of two kinds:

- **`lan`**: `wss://<private IPv4>:<port>`, with the device's own self-signed
  certificate.
- **`tailnet`**: `wss://<machine>.<tailnet>.ts.net:47443`, served by Tailscale
  Serve with Tailscale's public certificate for that name.

The answer comes from the device over the account's own authenticated path.
Nothing on the local network can hand a client another route, or another
certificate to trust. A build from before direct routes refuses the call, and
the client stays on the gateway. It asks again after `DIRECT_RELEARN_MS`.

## WebSocket security

A direct listener asks for the same things the gateway does, and nothing more
is open on it:

- **The same token.** A connection must offer a gateway-signed connection token
  in the same subprotocol. Without one it gets a plain HTTP 401 before any
  WebSocket opens; there's no hello and no version page. The device checks the
  token against the keys its cloud publishes at `/.well-known/jwks.json`
  (`@mako/protocol/connection-token`). The token must:
  - be signed with ML-DSA-65, or with the retired Ed25519 key until it lapses,
    in the algorithm the key itself names;
  - name the issuer of the device's own token, with audience `<issuer>:connect`;
  - not have expired;
  - be for this device's account (`sub`), or it gets a 403.

  Renewal happens in the socket, as with the gateway, and must keep the same
  account and device. When a token lapses without renewal, the connection gets
  `closing unauthorized` and is closed with code 4001.
- **The same actor rule.** Every operation must act as a client and as the
  token's own device. A `runtime` actor, such as the gateway's own, is refused.
  Only this device's runtime route is served, and only its own conversations'
  streams.
- **Encrypted end to end.** Both routes are TLS between the client and the
  device:
  - **`lan`.** The device's P-256 certificate is made once and kept 0600 in
    `<data root>/direct/certificate.json`. It's renewed 30 days before its year
    runs out. The client trusts that one certificate alone, compared by its
    SHA-256 fingerprint, whatever address answers. A host on the same network
    pretending to be the device can't complete the handshake.
  - **`tailnet`.** WireGuard to the device, then TLS that tailscaled terminates
    with the name's public certificate, forwarding to a listener on the
    device's loopback.
- **Only on the person's own networks.** The LAN listener binds to each
  private IPv4 address (RFC 1918) of a real interface, never to `0.0.0.0`. It
  skips VPN tunnels, bridges, VMs, containers, AirDrop, and Tailscale's own
  interface (`localNetworkAddresses`). It's checked every 30 s, and rebound
  when the addresses change. The tailnet route is reachable only from the
  person's tailnet, and only where its ACLs allow.
- **Bounded.** The listener accepts up to 64 connections at once and up to
  4 MiB per incoming message. A client too slow to follow, with more than 8 MiB
  waiting for it, is closed and follows again. Each `a direct connection ended`
  line says who ended it (`by=device` with its `reason`, such as `too-slow` with
  the `buffered` bytes, or `by=client` with the code it closed with) and how long
  it lasted (`ageMs`), so a link dropping every few minutes can be told apart
  from a client leaving. Each watcher of a conversation says when it joins
  (`outcome=joined`, with its place `after`, the stream's `head` and what it
  was told: `new`, `resumed` with its `updates`, or `reread`) and when it
  leaves (`outcome=left`), and the conversation says when its linger ends
  (`outcome=closed`). That puts a reread after a route move in order with the
  watcher's own log. These fold to one line a minute each, like the device's
  other call lines; `MAKO_GATEWAY_TRACE=1` says every one, as the sync
  scorecard's `--keep` does.
- **Compressed when offered.** The listener accepts `permessage-deflate` when a
  client offers it in its handshake, as a host's client and every browser do,
  with 8 KiB windows (about 100 KB of zlib state a connection) and messages
  under 1 KiB left as they are (`DIRECT_DEFLATE`). A client that doesn't offer
  it, and a listener from before it, carry plain messages as before. History
  between two desktops crossed in about a quarter of its bytes.
- **Revocation.** When a device is removed from the account or signs out,
  the account says so on its stream (`device-removed`), and every direct
  connection to or from it ends at once, as its gateway connections do:
  - each other device's listener closes the removed device's connections,
    saying `closing forbidden` first, with code 4003, and refuses its tokens
    from then on, though they're good for minutes yet
    (`DirectRoutesHost.revoke`). The refusal is kept in the host's data
    folder (`direct/removed.json`) and read before the listener starts, so a
    host that restarts within the token's life still refuses it. It's held
    for `REMOVED_HELD_MS`: the longest a connection token lives (5 minutes),
    plus 15 for a clock behind the cloud's; by then every token the device
    was given has run out, and the gateway gives it no more;
  - each other device's clients drop their direct connection to it and reach
    it only through the gateway, which refuses it
    (`DirectRoutedSession.removed`), on a Mac and in a browser alike;
  - the removed device itself is signed out, which stops its listener and
    closes every session it holds.

  A device that signs in again is a new device, so a removed one is never
  let back. A device that was offline hears of the removal when its account
  stream catches up.

## Who can use which route

| Client | `lan` | `tailnet` |
| --- | --- | --- |
| Another Mac or Linux machine (host client) | yes | yes |
| Desktop Chrome, Safari or Firefox (web client) | no | if the page and browser allow it |
| iOS Safari (web client) | no | if allowed and the Tailscale app is on |

A browser can't take the LAN route, for three reasons:

- **Certificate.** The page is served over https from Mako's origin, so a plain
  `ws://` connection is blocked as mixed content. A `wss://` connection to a
  LAN IP needs a certificate the browser trusts. Browsers give a page no way
  to pin a self-signed one, and no public CA issues a certificate for a
  private IP.
- **Per-device public certificate.** We weighed the Plex approach, a public
  name and certificate for each device that resolves to its LAN IP. We turned
  it down:
  - many home routers drop DNS answers that point at private addresses
    (rebinding protection);
  - it would issue and keep a public certificate per device;
  - it would put a private key that the cloud provisioned on every machine.
- **Private Network Access.** Chrome's Local Network Access rules ask the
  person before a public page reaches a private address. That would be a
  prompt for every device, on a route that can't open anyway.

The web client considers only `tailnet` WebSocket routes (`usable` in
`src/web-client/gateway.ts`). The page's Content Security Policy must allow
the WebSocket destination. A `connect-src 'self'` rule blocks a cross-origin
tailnet socket even when the browser trusts its certificate.
The browser may also require local network access. If either policy blocks the
connection, the client stays on the gateway.

## Browser reading over WebRTC

The prototype uses the same `directRoutedSession` and `DirectServer` for an
ordered, reliable data channel. A host advertises `peer: true` only when it
has a WebRTC implementation and an authority that checks a paired browser's
reading permission. Installed hosts supply neither. The prototype runs in
isolation until browser pairing, packaged support and security review are
complete.

A browser opens its first page on the gateway. Once a numbered update has
painted, it can resume the stream on a faster route without fetching a second
snapshot. A static page starts no negotiation. An active reader needs the
live account listing to still name the same desktop, Thread, Session,
conversation and generation. A cached list can supply a preview only.
Saved pages are keyed by account, browser enrollment and placement, so a
later generation on the same desktop cannot read the old preview.

The browser sends a candidate-free offer in an authenticated POST to
`/v1/runtimes/:runtimeId/direct-peer`. Only the gateway calls
`mako:direct-peer` on that account's connected runtime. Signaling stays
in memory, outside the durable operation queue and reply cache. An existing direct connection cannot signal a peer.
The tab makes an ephemeral key. The desktop uses its current verified device
key. A reader compares the same short code as device pairing. The owner must
enter that code on the desktop for this specific read and confirm the match
in the tab. Neither key comes from the session description. The desktop
never adds the browser to the device list or signs a device grant. These
approval callbacks are exercised only in isolation. No installed UI supplies
them.

Both keys sign their own WebRTC descriptions, including the DTLS fingerprints.
The answer also covers the exact offer. Signatures bind the environment,
account, both peers, scope, one-use approval and deadline. Before passing a
description to WebRTC each endpoint verifies the other key's signature. Only
UDP host candidates from one active LAN listener may go back. A provider
must bind its transport to that interface before any gathering or traffic,
then signal loss before the route changes even if the IP stays the same.
Discovery, consent and serving share that one binding. Losing it cancels
pending confirmations and invalidates every unused or active grant. A new
binding requires fresh consent. An unexpected candidate rejects the full answer. Without a binding or a
browser that generates both nonextractable signing keys in WebCrypto,
the reader stays on the gateway. No STUN
or TURN service is configured. The gateway still authenticates the connection
and sees signaling. No browser bearer token crosses the data channel. This
assumes both client builds and their local confirmation surfaces are trusted.

The grant covers one stream and its live state, snapshot and earlier page
reads. An operation has to match on both sides. A write, file, video,
Fin path, port, screen or unrelated conversation cannot use this reader.
Each text frame crosses as ordered binary pieces up to 16 KiB including
a final-piece byte. Overruns or invalid frames close the connection.
The grant ends on revocation, or at the earlier of its expiry and one
minute. Reconnection requires fresh authorization. A change of account
or owner stops delivery even for an in-flight reply. The gateway stays
available while probing and after a drop. An operation already sent never
moves with the stream.

The addition needs no link version change. Discovery is additive, older
readers ignore the optional capability, older devices never advertise it,
and the gateway already carries opaque host calls. Only two peers that
both opt in exchange the new data channel framing.

## The tailnet route

`DirectRoutesHost` turns Tailscale Serve on for port 47443 only when all of
these hold:

- the `tailscale` CLI is there (on the PATH, or inside Tailscale.app);
- Tailscale is running;
- its HTTPS certificates are on for the device's name (`CertDomains`);
- nothing else holds port 47443. A port that this host set earlier, through a
  listener that's gone, is taken back.

Serve forwards to a plain listener on `127.0.0.1`. The device then connects to
its own tailnet name with its own token. It advertises the route only after
that self-probe gets an answer. It never touches any other Serve entry, and it
turns its own entry off when it stops: on sign-out, when the runtime is off,
or when the host quits. `mako:direct-routes-reading` says what it listens on, the tailnet name it
reached or why not, and what its listener carried.

## Cloud machines

A cloud machine has no direct listener (`machineAgentFd` hosts don't start
one). The gateway is its only entrance, and the gateway is also what wakes it.
A machine of the person's own, such as a Linux server running Mako
(`docs/linux-device.md`), is a device like a Mac. It gets the same routes: its
LAN addresses, and its tailnet name if it runs Tailscale.

A device that's asleep has no route at all, direct or through the gateway, until
it wakes. Another device awake on its network can wake it with a magic packet;
see [device-wake.md](device-wake.md). Its link comes back by itself once it
answers.

## Choosing, falling back, coming back

`directRoutedSession` (`@mako/protocol/direct-routes`) wraps a client's gateway
session. The person never sees which way a call went.

1. **First contact.** The first call to a runtime goes through the gateway
   while the client asks for routes. A LAN address gets a 100 ms head start.
   If it stays silent, the client tries the tailnet before any additional LAN
   addresses. A failed probe frees its place immediately. The client probes
   at most two addresses at once per runtime, each for up to 2.5 seconds
   (`DIRECT_PROBE_MS`), including opening the authenticated socket.
   Only passive probes race. The route lookup measures the trip through the
   gateway to the device, from sending the request to receiving the reply.
   This includes serving the lookup but excludes sign-in and socket setup.
   A gateway ping alone would miss the trip from the gateway to the device.

   A direct socket must beat that trip by at least 8 ms and 20% on two
   consecutive pings. The absolute margin filters small jitter on nearby
   links. The percentage matters on longer paths. A losing first ping
   needs no confirmation. If a transport has no lookup timing, the first
   authenticated pong still qualifies. A healthy gateway that wins needs
   no retry timer.

   If the tailnet wins first, a LAN socket already opening can still win
   within its original deadline. The client discounts a first ping left
   outstanding during setup and compares two warm pings with the tailnet.
   On a change, live followers subscribe again from their last applied
   cursor. Queued frames from the previous subscription cannot advance it.
   A busy socket stays open until its outstanding calls finish.

   Removal or shutdown cancels discovery and all probes. A probe that
   expires or loses while waiting for a shared credential refresh or module
   load skips socket creation. Other callers can still use the result.
2. **Falling back.** If a direct socket drops, its followers subscribe again
   on the surviving direct route or through the gateway. A credential refusal
   sends the client back through the gateway. A call lost before its reply
   has an unknown outcome. The router never resends it.

   If the caller repeats an operation ID, the client uses the original
   socket while available and the gateway once that socket is gone. A call
   first sent through the gateway stays there. The gateway link and direct
   listener share `CarriedOperations`, so a repeat joins an existing run.
   An approval or question answer is such a caller: its host holds it while
   the link is down and repeats its operation ID when a route comes back
   (`docs/delivery-queue.md`, "Answers given while the link is down"). A
   message or steer is held too, but goes again only as `mako:live-resend`
   to the owner's same host process ("Messages and steers whose answer was
   lost").
3. **Coming back.**
   - Routes are tried again after 2 s, 10 s, 30 s, 1 min, then every 5 min
     (`DIRECT_RETRY_MS`).
   - On network change or resume, a wake (`session.wake()`) retries
     discovery from the gateway. On an active direct link, the usual wake
     ping checks for a slowdown. Two slow pongs prompt a fresh passive
     lookup. Only a gateway that beats both by the margin takes over.
     Silence still triggers failover at the original liveness deadline,
     even if the socket close event arrives late.
   - A route that held for 30 s resets the backoff.
   - A connection that ends sooner counts against its route only where the
     gateway's connections answer a ping right after it (the route failed on
     its own). Where none answers, the network both go over was cut or
     stalled, which says nothing of the route: it's tried again at the step it
     was on, rather than backing off further with each disturbance.
   - A device that says it has no route is asked again after 10 min
     (`DIRECT_RELEARN_MS`). A lookup that went unanswered (the gateway or the
     device didn't answer, as through a stall, or the device is off) says
     nothing of its routes. Where the gateway is heard right after it, the
     device or its link didn't answer: it counts against the route and is
     tried again on the backoff. Where it isn't, this computer's network is
     down or stalled: nothing is counted or scheduled, and the lookup is made
     again as soon as the gateway is heard again (`onHeard`), so a network
     that stays down costs no tries. Only a build from before direct routes,
     which refuses the lookup, has none.
   - A returning route competes under the same conditions as on first contact.

When the gateway confirms a device call never reached its owner, a desktop
can read the account's copy for 15 seconds. If the viewer stays connected
and the owner rejoins, the first new batch advancing an affected open
conversation can prompt one passive check of that Session per outage.
The desktop skips stream replays and known stale updates. The batch itself
never proves the owner is back. A silent owner or clock skew can leave
recovery to the regular check.

An owner whose link just dropped is usually only replacing it: a Mac
waking, or one whose link went quiet while it sent, reconnects a second or
a few later. The gateway keeps a call for that device until its next link
is in and sends it there once, so the call is neither refused nor queued in
the account; a repeat of the call's id joins it. A call already on its way
as the link dropped goes to that next link again when a repeat of it does
nothing more (`repeatable`: its owner settles it by its key, as it does an
answer, a message or a steer); any other is answered as unknown once the
device is back or the wait ends, and never sent again. It refuses the call,
unapplied, only once the link has been down as long as the account takes to
call the device quiet (30 seconds), or at once for a device that said it's
going (sleeping, quitting, signing out). So nothing on the desktop waits for
a relink or asks the owner every half second whether it's back: found off, a
message waits in the account, and an answer waits in the desktop's host until
the account says the device woke (`HeldWrites`, `docs/delivery-queue.md`).
One the gateway refused while it couldn't keep it, the account not calling
the device quiet, waits for the look for devices found off, as reads of a
device found off already do. Before, the
gateway refused at once, and the desktop asked the owner every half second
for 5 seconds whether it was back; without that, an approval answered just
as its owner woke was refused, and for the next 15 seconds every message
went to the account's queue while the owner was back (the sync scorecard's
F8, on a direct route with the owner asleep). The test gateway keeps calls
the same way (`createFakeGateway`'s `nextLinkWaitMs`).

A newly authenticated route to that runtime triggers a passive
`mako:live-state` check. If the Session is missing or its reader closed
during the check, the desktop tries one other open reader. Missing Sessions
move to the back for the next round. A runtime refusal ends the round.
A matching answer tells the affected windows to read
again, even if there was no copy. A late refusal cannot undo a newer owner
answer. The check never sends a message or wakes a machine. If no route
comes back, the desktop keeps checking every 15 seconds while needed.

After a wake or gateway reconnect, a fresh account list can show no change
even though the owner is reachable again. On that link, the desktop checks
each previously unreachable owner with open readers once, skipping devices
the account still marks quiet. A reply from a superseded check cannot
replace the current one. The regular check still covers a failed reconnect.

Each conversation's updates carry their owner's number (`n`). The owner's
host numbers each conversation's updates in order (`KeptUpdates`), every one
of them, whether anyone watches it or not, so a follower back from its last
number tells that something went by. A conversation's numbering is held only
while someone watches it. Once nobody does, its numbering goes, and the next
starts above every number the host gave. A follower from before then resumes
only where nothing on this host was numbered since, as every update of any of
its conversations takes the next number; in practice it reads the conversation
again, as before.
The host reserves its numbers on its data root before it gives them
(`numberFloor`, `update-numbers.json`), the first block as it starts so no
update waits on the disk, and a host started again numbers above what it
reserved, so a clock set back never makes new updates read as repeats. A
reservation counts only once its write lands, the file and its directory
synced; until one does, each next number tries again. Where that reservation
was lost or couldn't be written, or another host fed the
gateway's stream, the gateway's word on a new link (`watch`'s `after`) still
raises each conversation's numbering above what it relayed
(`KeptUpdates.relayed`): the gateway takes an update numbered no higher for one
it relayed already and tells no watcher. The raise numbers nothing, so a
direct follower that has the last update given here is sent the next one, not
told to read the conversation again.
A client that reads these numbers says so as it connects
(`numbered=1`, `NUMBERED_PARAM`). The direct listener, and a gateway that
relays them, then put `n` on every update and on the head and reread notices.
The direct listener numbers its stream `DIRECT_SEQ_BASE` (2^52) plus `n`, far
above any gateway number, which counts from the clock.

A follower keeps its place by `n` on both routes (`StreamCursor`). On
whichever route it moves to, it subscribes after the last update it heard,
and an update it heard on both reaches its windows once. The owner keeps a
watched conversation's updates for both routes alike:

- 512 KB or 1,024 updates while the gateway watches it (`GATEWAY_KEPT`),
  each in its compact form and the one the gateway's watchers read, and whole
  only while a watcher it went to reads only the whole form: one that reads
  only that and missed some kept without it reads the conversation again;
- 256 KB or 512 while only direct watchers do (`DIRECT_KEPT`), what a direct
  tail held before. Each update is kept as they were sent it, one line in the
  form they all read, as the tail kept it, so as many updates fit in it; what's
  kept shrinks to that as soon as the gateway stops watching. An update kept
  so goes to a new link's gateway watchers that don't read its form as the
  notice to read the conversation again, never in part;
- none once nobody watches it, after its last direct watcher's `LINGER_MS`
  (30 s) linger, or once the direct routes stop.

One further back than what's kept is told once to read the conversation again
(`reread`) and given none of what's kept, so nothing is applied in part.

The deployed gateway doesn't relay `n` yet. Until it does, a gateway frame
says no owner's number, so a follower's place by `n` holds only across the
direct route: back on it from its own place there while the owner keeps what
came after, and through `mako:direct-tail`, which the owner answers from what
it keeps. A follower that first subscribed through the gateway reads the
conversation again on the direct route, as before. Once the gateway relays `n`
to connections that say `numbered=1`, a follower that first subscribed through
the gateway, or stayed on it past the linger, resumes the direct route from its
number and reads nothing again: the protocol's conformance cases
(`packages/protocol/src/conformance.ts`) hold a gateway to that.

Where a route doesn't say `n` (a gateway or owner from before it), the
follower keeps a place on each route (`StreamCursor.places`), as before:

- Back on the direct route from the gateway, it resumes from its direct place
  while the owner keeps what came after: while anyone watches the
  conversation, and for `LINGER_MS` after its last direct watcher left.
- Dropped to the gateway with no place there that the gateway still keeps, a
  host asks the device, through the gateway, what its direct watchers were sent
  after the last it heard (`mako:direct-tail`, `askDirectTail`), and relays that
  before the gateway's own updates. The gateway watches the conversation before
  it says it can't resume, and the ask follows on its link to the device, so
  the two miss nothing between them.
  The device answers only for a conversation it still publishes, and only
  with a tail that fits one gateway message with room to spare
  (`DIRECT_TAIL_BYTES`, 768 KiB of UTF-8 as encoded).
- Where neither route keeps what it missed (the linger ran out, the tail is
  too large, or the device is a build from before the call), it reads the
  conversation again, once. So without `n`, a move onto the direct route
  resumes only within the 30 s linger: a follower that first subscribed
  through the gateway, or one away longer, reads it again there.

What a device's agent does on its screen (a control activity) has no
revision, so it's ordered by when it happened, by the device's clock. The
direct route's tail can arrive after the gateway brought a newer activity: an
activity older than the last one shown isn't shown, so the preview never steps
back. The end of the preview shown goes through even stamped before what it
ended, as after the device's clock stepped back. A preview source that ended
never comes back (the next preview has a new id), so what's heard of one after
its end, its end again among it, is a repeat and isn't shown; the last few
ended sources are remembered for each conversation. An older preview's end,
and one from a device build whose previews have no ids, is ordered by its time
like any activity, so it never takes down the preview shown. This holds only
for a device's conversations, the ones two routes carry. A cloud Thread's
conversation comes as one log on one route, and the machine that writes it can
be replaced by one whose clock is behind, so its activity shows as it comes. A
known limit: if a device's own clock steps back (an NTP correction), its
activity stays hidden until its clock reaches the last time shown, the
conversation moves to another device or the cloud or is forgotten here, or this
host restarts. A move between its routes doesn't reset it. Ordering by the
owner's update number, which never steps back, instead of its clock removes
that.

The per-route places, `mako:direct-tail` (`askDirectTail`,
`directTailAnswer`) and notices without `n` can be deleted once every
supported host and the deployed gateway read and send `NUMBERED_PARAM`: then
every route says `n`, and no follower needs a place of its own on each.

On the device, the Session publisher sends a watched conversation's updates to
its gateway watchers, its direct watchers, or both
(`SessionPublisher.direct`). A host says the live form it reads on its direct
connection (`DIRECT_LIVE_FORM`, 4: rosters and history pages as what changed).
The owner writes each update in the newest form every direct watcher of the
conversation reads, so a host from before page patches, which says 3, makes it
write pages whole for every watcher while it watches. The reading host relays
each update to its windows in the form it came in (`heardForm`). The gateway's
link carries forms 3 and 4 too from link version 45
(`BASE_PATCH_LIVE_VERSION`), so a watcher on either route hears a page as what
changed where every watcher of the conversation reads that.

## Turning it off

`MAKO_DIRECT_ROUTES=0` turns direct routes off for a host: it stops
listening, and its own calls to other devices go only through the gateway.
Fixture desks never listen. `MAKO_DIRECT_ADDRESSES` names the addresses to
listen on instead of the device's own. Proofs use it to keep two hosts on
loopback (`npm run bench:sync-latency -- --direct`).

## Counting

A host counts how it reached each of its account's other devices, so a claim
about direct routes can be checked on the computers it's about:

```sh
mako-host routes              # the last 7 days, by device
mako-host routes --days 14 --json
npm run routes                # the same, from a checkout
```

- **Time** on the local network, the tailnet and the gateway. Gateway time says
  why it wasn't direct. `unreachable` is a device that offers a route none of
  which opened, as when the two are on different networks. `none` offers no
  route, `preferred` had one the gateway beat, and `asking` is still finding out.
- **Bytes and messages** each way, by route and kind. A kind is the operation
  (`live-read`), or `live` for conversations' streams. Background reads are
  apart from the ones someone waits for. Bytes are the messages themselves,
  before compression and without TLS or WebSocket framing. Pings,
  subscriptions and token renewals aren't counted.

Time runs from the first call to a device until the session closes. Two things
stop it: this device sleeping, and on the gateway, the account holding the other
device quiet. Neither says anything about routes. Several sessions to one device
count as one pair, on the most direct route any of them has.

Each device counts only what it asks of the others, so a pair's whole traffic is
both devices' counts together. A phone or browser counts nothing, and the
device it reads doesn't count for it. Cloud machines have only the gateway and
aren't counted.

The counts are `direct/route-counts.json` in the data folder
(`transport/route-counts.ts`): one row for each UTC day, device, route and kind,
for 14 days. They're written every five minutes and when the host stops. They
hold numbers, the account's random device IDs and Mako's operation names, never
a device's name, an address or anything a message said. Nothing sends them:
they're in no telemetry, and no host call returns them.

## Tests and proof

- `packages/protocol/test/run.mjs` (in `npm run test:protocol`) uses paired
  sockets and a fake clock to cover a silent or slow-opening LAN, a faster
  gateway, jitter, Wi-Fi changes, stream continuity, stale frames, cancellation,
  destination checks, the UTF-8 message limit and no replay on disconnect. It
  also covers `n` both ways: a client that doesn't say `numbered=1` gets no
  `n`, and a gateway or device that sends none leaves the follower its place
  on each route.
- `scripts/test-direct-routes.ts` (in `test:cloud-conversations`) runs a real
  listener on loopback with tokens signed as the gateway signs them. It covers:
  - token refusals: none, another account, another key, expired, another
    cloud, another runtime;
  - the actor rule;
  - renewal for another device;
  - stream numbering by the owner's numbers, what's kept and passing state;
  - a follower moving to the direct route after its first subscription went
    through the gateway, or after it stayed on the gateway past the linger,
    resuming by `n` with nothing read again;
  - a follower further back than what's kept told once to read again;
  - what's kept bounded by bytes, shrinking when the gateway stops watching
    and gone once nobody watches;
  - a client going direct, falling back when the listener stops, and coming
    back when it starts;
  - a removed device cut off at once on both sides, and its still-good token
    refused;
  - repeats staying on the gateway;
  - the browser's WebSocket destination rule, scoped data channel grants,
    split frames, account switches, owner moves and revocation;
  - Tailscale's status and Serve parsing.
- `scripts/test-route-counts.ts` covers time on each route through sleep and quiet
  devices, bytes by kind, restarts, the days kept and that no content is held.
- `npm run bench:sync-latency -- --direct` signs two real hosts into one
  account. Mac B follows Mac A's conversation over A's direct listener while
  the phone follows on the gateway. It checks that the listener carried B's
  calls and live updates.
