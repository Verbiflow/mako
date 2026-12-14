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

Only a device's runtime endpoint goes direct: its host calls and the live
streams of the conversations it runs (`session:<runtime>:<conversation>`).
These stay on the gateway:

- the account stream, its list and presence;
- REST;
- previews and ports;
- files and media watches;
- SSH;
- cloud Threads.

The gateway is the only place that knows the account as a whole, and the only
way in to a cloud machine.

## Learning a device's routes

A client asks the device itself, through the gateway, with the passive host
call `mako:direct-routes` (`contracts/direct-routes.ts`). The answer
(`DirectRoutesSchema`, `@mako/protocol/direct-routes`) lists routes of two kinds:

- **`lan`**: `wss://<private IPv4>:<port>`, with the device's own self-signed
  certificate.
- **`tailnet`**: `wss://<machine>.<tailnet>.ts.net:47443`, served by Tailscale
  Serve with Tailscale's public certificate for that name.

The answer comes from the device over the account's own authenticated path.
Nothing on the local network can hand a client another route, or another
certificate to trust. A build from before direct routes refuses the call, and
the client stays on the gateway. It asks again after `DIRECT_RELEARN_MS`.

## Security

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
- **Bounded.** At most 64 connections at once and 4 MiB a frame. A client too
  slow to follow is closed and follows again.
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
| Desktop Chrome, Safari or Firefox (web client) | no | yes |
| iOS Safari (web client) | no | yes, with the Tailscale app on |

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

So the web client lists only `tailnet` routes (`usable` in
`src/web-client/gateway.ts`). A tailnet name has a public certificate, so
there's no mixed content. Desktop Chrome may ask once for local-network access
to a tailnet address. If the person says no, the probe fails and the client
stays on the gateway without saying anything.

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
   Only probes race. The first socket to answer the ping carries new calls
   and live streams. The client closes the others and cancels outstanding
   probes on removal or shutdown. A probe that expires or loses while
   waiting for a shared credential refresh or module load skips socket
   creation. Other callers can still use the result. Streams that were on
   the gateway end, and their followers follow again on the direct route.

   A LAN that takes longer to connect can still be faster once open. If the
   tailnet wins, the client keeps it while it stays healthy. A late LAN
   response cannot interrupt an active call or move streams a second time.
2. **Falling back.** The direct connection may close, go silent past the
   heartbeat, or be told `closing`. Then its streams end, and their followers
   follow again at once through the gateway. A call in flight is answered
   unknown, as on any dropped socket. The router never resends it. If the
   caller repeats the same operation ID while the route is down, the repeat
   goes through the gateway. The device runs one
   operation once, whichever way it came (`CarriedOperations` is shared by the
   gateway link and the direct listener), so the repeat joins the run already
   under way. A call that went first through the gateway stays there for its
   repeats.
3. **Coming back.**
   - Routes are tried again after 2 s, 10 s, 30 s, 1 min, then every 5 min
     (`DIRECT_RETRY_MS`).
   - A wake (`session.wake()`, which a client calls on network change and on
     resume) retries at once.
   - A route that held for 30 s resets the backoff.
   - A route that comes back takes the runtime's streams again.

Each conversation's live stream numbers its updates on the direct listener
from `DIRECT_SEQ_BASE` (2^52), far above any gateway number, which counts from
the clock. A follower that moves between the two subscribes with a number the
other side never gave. It gets a reread and reads the conversation again,
once. It never skips an update or applies one twice. On the device, the
Session publisher sends a watched conversation's updates to its gateway
watchers, its direct watchers, or both (`SessionPublisher.direct`).

## Turning it off

`MAKO_DIRECT_ROUTES=0` turns direct routes off for a host: it stops
listening, and its own calls to other devices go only through the gateway.
Fixture desks never listen. `MAKO_DIRECT_ADDRESSES` names the addresses to
listen on instead of the device's own. Proofs use it to keep two hosts on
loopback (`npm run bench:sync-latency -- --direct`).

## Tests and proof

- `packages/protocol/test/run.mjs` uses paired sockets and a fake clock to
  cover the LAN head start, a silent LAN, cancellation, late socket opens
  and no automatic replay on disconnect.
- `scripts/test-direct-routes.ts` (in `test:cloud-conversations`) runs a real
  listener on loopback with tokens signed as the gateway signs them. It covers:
  - token refusals: none, another account, another key, expired, another
    cloud, another runtime;
  - the actor rule;
  - renewal for another device;
  - stream numbering, the tail and passing state;
  - a client going direct, falling back when the listener stops, and coming
    back when it starts;
  - a removed device cut off at once on both sides, and its still-good token
    refused;
  - repeats staying on the gateway;
  - the browser's tailnet-only rule;
  - Tailscale's status and Serve parsing.
- `npm run bench:sync-latency -- --direct` signs two real hosts into one
  account. Mac B follows Mac A's conversation over A's direct listener while
  the phone follows on the gateway. It checks that the listener carried B's
  calls and live updates.
