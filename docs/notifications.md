# Notifications

How Mako reaches you when an agent needs you, and the plan for reaching you
somewhere other than the desk.

## One model on every surface

The desktop's banners, in-app cards and marks, the web app's notifications
(a phone's Home Screen app or a browser tab) and the account's Web Push are
one model, declared once in `@mako/protocol/attention` and re-exported for
the renderer by `@mako/host/contracts/notifications`:

| Kind        | Meaning                                              | Words (`ATTENTION_WORDS`)                          |
| ----------- | ---------------------------------------------------- | -------------------------------------------------- |
| `needs-you` | It waits on you for something else (a terminal's harness waits for input, a sign-in). | "Codex needs you" · "Waiting for you" |
| `question`  | The agent asked something, even inside an approval. | "Codex has a question" · "A question: …"         |
| `approval`  | A permission or a plan waits for a yes or no.        | "Codex needs your approval" · "Approve: …"        |
| `failed`    | The turn ended in an error Mako isn't continuing.    | "Codex failed" · "Its turn failed"                 |
| `finished`  | The turn ended with an answer.                       | "Codex finished" · "Finished its turn"             |

- **One source.** A Session's owner says where it stands in its row of the
  account's list (`ReportedSession`): `state`, `waitingOn` and, from link
  version 10, `waitingFor`, the kind of ask, which the host decides once
  (`requestWaiting`: a permission carrying questions is a question).
  Nothing reads the kind back out of the words.
- **One rule and key.** `attentionFact(previous, next)` says what a row's
  change is, under `attentionKey`; `factStands` says whether it is still
  true. The account's Web Push and a Mac's host both run it over the same
  rows: a Mac announces another device's Session (`LiveSummary.attention`)
  under the key the phone's notice has.
- **Withdrawn everywhere.** An ask answered on any device, a Session back at
  work, or a Thread opened on another device takes its notice back: the
  desktop retires the item and its banner, and the account sends each
  browser that shows it a withdrawal under the same tag and topic.
- **Where the person is.** While a Mac is in use and its banners would show
  (below), or the web app is in front, that device tells them. A finished or failed turn then isn't said again on
  the phone; an unanswered ask is, once they've left.
- **Same words.** Banner subtitles, toasts, push bodies, burst summaries
  ("3 Threads need you", from `ATTENTION_SUMMARY_FROM`) and list lines come
  from the one table.

The renderer still notices its own conversations' transitions from their
live batches (below); its kinds, keys for asks and words are the shared ones.

### Where asks go: what the Mac would really show

"Touched recently" alone said a person at the Mac would see its banner, which
isn't true when macOS won't show one. So a Mac says its person is at it
(`CloudAttention`, `usage/cloud-attention.ts`) only when both hold:

- they touched its keyboard, pointer or trackpad in the last two minutes
  (`macIdleSeconds`), and
- Mako's banners there would show (`readMacBanners`, `usage/mac-banners.ts`):
  the packaged app's `mako-notification-status` helper reads
  `UNNotificationSettings` (authorization, whether alerts are on, the alert
  style), and the Focus in force is read from macOS's own record of it
  (`~/Library/DoNotDisturb/DB/Assertions.json`, which apps get no API for).
  Banners off, alert style None, not yet asked, or a Focus on: they won't
  show.

When they won't, the Mac tells the account it isn't attended, so the
account sends the ask to the phone and the web app at once rather than
holding it for a banner nobody sees. A banner state Mako can't read (a
checkout, which has no helper; a reading that timed out) counts as showing,
as it did before. An unreadable Focus is unknown, never off.

The choice is never silent. `noticeRoute` returns where an ask goes and
why (`NoticeRoute`: `mac` while touched, `phone` for `away`, `banners-off`
or `focus`, `mac-only` while signed out), the host logs each change of
reason with the settings it read, and Settings › Notifications says it in
words under "Where asks go" (`mako:notice-route`, `notice-route-words.ts`),
re-read on focus and each half minute. Where a setting is the reason, the
row carries the one action that changes it: Allow banners (not asked yet),
Open System Settings (turned off or None), or Sign in (no account). A Focus
is the person's own choice and gets no action. `scripts/test-cloud-attention.ts`
holds the routes: banners off sends an ask to the phone even while the
Mac is in use; banners on and touched keeps it on the Mac; a Focus routes
to the phone and says so.

Mako's own Desktop notifications switch lives in the window's preferences,
which the host doesn't read yet, so turning it off doesn't by itself route
asks to the phone.


Starting, tool calls, and attach/detach never notify: the working mark is
enough.

### Where it lives

- `src/state/notifications.ts` is the attention centre. React-free. It
  owns the item list, the policy, the burst coalescer, the badge count, and
  the seen bookkeeping. `scripts/test-notifications.ts` drives it against a
  fake environment.
- `src/state/notifications-desk.ts` binds the centre to the window: which
  thread is on screen, whether the window is in front, and how to open a
  thread from a banner. Preview windows observe but never announce.
- `src/lib/notification-text.ts` turns markdown into a banner body: first
  paragraph, plain text, 200 characters, cut at a word.
- `electron/desktop-notifications.ts` is the platform side, Electron-free:
  one banner per thread, retained until it reports, badge writes deduplicated
  and capped at `99+`. `desktop-notifications-electron.ts` supplies the real
  `Notification` and dock calls; the desktop client uses it, and the host
  never does. `src/dev/web-notifications.ts` answers the same channels in a
  browser with the page Notification API and the tab title.
- Outcomes are noted at the sites that already decide rail attention:
  `syncThreadStatus` in `acp-live.ts` (live conversations), `applyThreadRun`
  in `thread-status.ts` (native runs), and the tab turn tracking in
  `session.ts` (built-in tabs).

### The policy

`decideDelivery` in `notifications.ts` is the whole rule, as a pure function
of four facts: the outcome's kind, whether its thread is on screen, whether
the window is in front, and whether this is a replay.

| Thread on screen | Window in front | Result                                   |
| ---------------- | --------------- | ---------------------------------------- |
| yes              | yes             | Seen at once. One cue. Nothing else.     |
| no               | yes             | An in-app card you click to go there; a cue. |
| any              | no              | A desktop banner. Silent unless sounds are on. |

Three rules sit on top of the table:

- **Transitions, never states.** An `ask` carries its permission id; a
  `ready` carries the turn. The same fact twice is one item. Hydration and
  reconnect replays are recorded so the badge stays honest, but never
  announced, because a reconnect must not re-ring every banner you lived
  through.
- **A thread that starts again retires its unseen items.** The answer you
  did not read is the one you just replied to. An answered permission retires
  only the `ask`.
- **Bursts are one banner.** Desktop banners wait 600 ms. Three or more in
  that window become one summary with the names in the body. Fewer
  stay individual, and the platform replaces an earlier banner for the same
  thread instead of stacking.

Failures are never toasted by the centre: the run's own error toast already
says what broke. They still badge and still banner when you are away.

### Which Thread name appears

The desk reads the name again before handing a banner to the platform,
including each name in a burst summary. An in-app card follows renames
while it is visible. It follows the [same name as the rail](one-conversation.md#thread-names-on-another-computer).
Another computer supplies its Thread's name in the account list. For a local
Thread, a stored rename takes precedence over an older window override.
The Session title or the harness's session label supplies the fallback. A rename leaves the outcome key and the Session
that a click opens alone. A Fin's ask on its Apex keeps the Apex's title
and names the Fin in the body.

A banner already handed to macOS or the browser keeps the name it had
when sent. Mako won't post another alert to change that text. Web Push
uses the latest name the account has received when it sends a notice.
A push already on its way can still show the earlier name.

### What you see

- **The app icon** counts distinct threads with something unseen. Not
  events, not running agents. It clears as you open threads, and Settings
  can turn it off.
- **The rail** marks each thread: an unread answer is the brightest mark a
  row carries, an ask and a failure wear their own, and the Status view
  groups threads by what they need. The titlebar carried a pill with the
  same count over its own list; the chrome does not need to repeat what the
  list beside it already shows, so the pill is gone. The unread dot and the
  "finished" notice go by one rule (`answeredTurn` in
  `src/state/acp-live.ts`): a turn that ended with an answer for the person.
  A turn someone stopped, here or on another device, an Apex wake that said
  nothing and a silent automation run light neither.
- **Cmd+Shift+U** opens the next thread that needs you. "Mark every
  notification seen" is in the palette.
- **Settings > Notifications** holds the desktop toggle (enabling asks the
  system for permission), the app-icon count, a test banner, the three
  "tell me when" switches, and the sounds. The permission readout re-reads
  on window focus because macOS only lets System Settings flip it.

Clicking a banner surfaces the window that asked (`app.focus({steal:true})`
on macOS) and sends `notification-activated` with the subject; the renderer
opens the thread the way the rail would, once this window lists it: another
device's conversation can reach its list seconds after the notice, and the
open waits for the listing (`docs/renderer-loading.md`). The wait shows
nothing on purpose: the window is already up and the person can go on, the
listing usually lands within seconds, and anything they do meanwhile lets the
open go, so a notice saying "waiting" would only describe a state that ends
by itself.

### macOS authorization, verified

Electron 43 exposes no notification authorization API (`isSupported`,
`getHistory`, `remove*` only), and `show()` returns before macOS decides.
Two facts were checked on macOS 26.6 rather than assumed:

- The checkout's ad-hoc `Electron.app` cannot notify at all. `show()` is
  answered by a `failed` event ten milliseconds later with
  `UNErrorDomain error 1`, `getHistory()` stays empty, and macOS never
  prompts because the binary is not signed. The notifier therefore refuses
  before touching the platform (`reason: "unsigned"`) and Settings says so.
  Only the packaged, signed app notifies; it appears as Mako.
- `UNUserNotificationCenter` does answer from a tiny Swift helper, but only
  from inside the bundle: run from `/tmp` it aborts (exit 134); run from
  `Contents/MacOS` it prints `{"authorization":"not-determined",…}`.
  `scripts/build-notification-status.mjs` compiles
  `native/notification-status-macos/main.swift` with the app's bundle id
  embedded as an `__info_plist` section (so `codesign` derives
  `dev.mako.app` for it, verified), packaging places it beside the Electron
  executable and lists it for signing, and
  `electron/notification-authorization.ts` reads it with a shared in-flight
  call. Authorized with alert style "None" reads as denied. The host runs
  the same helper for where asks go (above); its answer's schema and the
  permission it maps to live in `@mako/host/contracts/notifications`, and
  where an ask goes (`NoticeRoute`) in `@mako/host/contracts/notice-route`.

Delivery is honest as well: `notify` resolves on `show` (delivered),
`failed` (denied) or after a 1.5 s grace, so the test button's toast and the
fallback in-app toast reflect what the platform did.

### External activity

Claude Code's session registry and Mako's OpenCode plugin report
`needs-input` for a terminal session that is waiting, keyed by `since`; the
activity engine polls each provider and `threads.ts` emits a
`thread-activity` event only on change. Those transitions are outcomes:
`needs-input` asks you, answering retires the ask, working then open is a
finished turn. A process that vanished mid-turn says nothing, because an
exit is not an answer. Codex, Cursor, and Grok probes only report `open`, so
they never ask through this path.

### Known limits

- Two clients on one host (the desktop app and a `npm run web` tab) each
  announce. Preview windows do not.
- The helper is arm64 only, matching the packaged target. A machine without
  the Command Line Tools cannot package; `--require` makes that explicit.

## The plan: beyond the desk

The user asked whether a queue is overkill. For the desk it is: the renderer
is the only thing that knows what you are looking at, delivery is
synchronous, and a lost banner costs nothing because the badge and the pill
carry the same fact. Local is flushed immediately and that stays.

Remote channels are different in three ways that force a queue: delivery is
asynchronous and can fail, a duplicate is a real interruption on someone's
phone, and "did the user already see this on the desk" is a fact that
changes after the event fired. So the design is an **outbox with receipts**,
not a message bus.

### Phase 1 — host-owned attention ledger (no new channels yet)

Move the outcome derivation from the renderer's attention sites to the host,
as one provider-neutral stream. The host already sees every transition
(`live-batch`, `thread-run`, session meta); it emits
`attention` events `{ kind, subject, marker, at, body }` and the renderer's
centre consumes them instead of deriving its own. The renderer keeps the
policy (it still owns "on screen"), and reports **seen receipts** back:
`mako:attention-seen { subject, marker, at }`.

The host keeps a small SQLite table beside the journals:
`attention(subject, marker, kind, at, body, seen_at)`. Bounded (30 days /
1,000 rows), idempotent on `(subject, marker)`. This is what makes the
badge survive a renderer restart and what every remote channel reads.

Why first: it removes the only duplication (three derivation sites) and
gives remote channels a single truth without touching the desk UX.

### Phase 2 — presence and the escalation ladder

A remote channel must not ring for something you are looking at. Every
client heartbeats presence to the host: visible, focused, the subject on
screen, last real input (never advanced by the heartbeat itself), and on
Electron the OS idle time. The host computes one plan per outcome:

1. Some client is focused on the subject → nobody is told.
2. Some client was active in the last 3 minutes → that client's desk
   announces (already true today).
3. Otherwise → the outbox takes it.

One piece of this heartbeat exists already, for another use: every client
says which Thread it shows while visible and focused (`mako:thread-watched`,
each minute, lapsing after 150 s; `ThreadViewers` in the host), and an Apex
watched that way hears an all-wait's results at once instead of held for the
others (`providers.md`). The outbox's "focused on the subject" can read it.

An outbox row is created only in step 3, with a **hold** of 20 seconds. If a
seen receipt for the subject arrives during the hold, the row is cancelled.
This is the cheap answer to "I got a Slack ping for the thing I was reading":
most of those are the desk and the phone racing, and the hold wins the race
for the desk.

### Phase 3 — the outbox and the first remote channel (Slack)

- `outbox(id, subject, marker, kind, body, channel, state, attempts,
  next_at, hold_until)` on the host. States: `held → due → sent | cancelled
  | dead`. At-least-once delivery with exponential backoff to 10 minutes and
  a 24-hour dead line; idempotency key `subject:marker:channel` so a retry
  after a crash cannot double-send.
- The host drains due rows to the hosted service, which posts into the
  Slack thread the subject is mapped to, or a DM when it has none, with an
  **Open in Mako** deep link and, for `ask`, allow/deny controls. A
  permission answered from Slack flows back through the existing control
  path and retires the outbox row. The earlier Slack relay
  (`packages/relay`, `packages/backend`) was removed; this channel waits on
  the hosted service's Slack gateway.
- The Slack message is edited, not re-sent, when the subject moves on:
  "needs you" becomes "answered", "ready" becomes "read" once a seen
  receipt lands. That is the remote equivalent of replacing the banner.

Per-channel preferences live on the host, not in localStorage:
which kinds, quiet hours, and a per-project mute. Failures are excluded from
remote channels by default; they are frequent, self-explanatory in situ, and
rarely time-sensitive.

### Phase 4 — push and anything else

Push (an APNs relay or a web push endpoint) is one more `channel` value and
one more adapter. Because the outbox already carries hold, receipts, and
idempotency, a new channel is an adapter plus a preference row. The desk and
the phone never both ring: the plan picks one recipient, and a receipt from
either cancels the rest.

**Built 2026-10-28: Web Push to the web app, decided by the account.** The
first push channel didn't wait for the host's ledger. The account already
holds one row per Session, written only by its owner (a Mac, or a cloud
Thread's machine), so the cloud decides from those rows: a Session turning
`waiting` (an approval or a question), `failed`, or finishing a turn is one
fact, keyed by its Session, generation, state and time, sent once. A device
says while its person is at it (`PUT /v1/attention`): a Mac while its
keyboard or pointer moved in the last two minutes (`CloudAttention`, never a
host with no screen), the web app while its page is in front. While any is,
the notice waits, and it goes once they leave if its fact is still true. So
the Mac's own banner is the one a person at the Mac sees, and the phone is
told two minutes after they walk away. The web app's service worker shows
every notice it's sent (a browser takes a push that shows nothing as abuse);
a tap opens the Thread. With the app already open, iOS brings its page forward
exactly as it was, so the worker doesn't navigate it: it posts the address to the
page and leaves it in Cache Storage (`mako-notice`, `/__mako/notice`), which the
page reads as it comes into view, and the page opens the Thread itself, once per
tap (`open-notice.ts`). The web client is `@mako/web-client`
(`packages/web-client`, its code in `src/web-client`).

### What stays out

- No notification history surface beyond the titlebar list. The ledger
  keeps 30 days for the badge and the remote channels, not for browsing.
- No "still working after N minutes" alerts until someone asks; the rail
  already shows elapsed time.
- No per-thread mute until per-project mute proves insufficient.

### Order of work

1. Ledger + host `attention` events + seen receipts (renderer derivation
   deleted). Tests: `scripts/test-attention-ledger.ts` against a temporary
   profile; the existing notification test keeps covering the policy.
2. Presence heartbeats and the plan function, pure and unit-tested like
   `agent-attention-policy` in Paseo.
3. Outbox with hold and receipts; Slack adapter; tests cover state
   transitions, idempotency, and cancellation on receipt.
4. Push adapter.

Each step ships on its own and none of them changes what the desk does
today.

## Automation results

Settings → Notifications → Manage automations opens the list. Edit an automation to choose
where its findings and failures go. A project keeps that choice in the reviewed definition
in `.mako/automations.json`. Personal automations keep it with the person's definition.
The approval card shows a change to this field, including its removal.

- **Thread defaults** leaves `notificationDelivery` absent. Existing definitions keep their
  fingerprints, Thread alerts and failure notices.
- **Silent** (`silent`) keeps results and failures in Runs.
- **Inbox only** (`inbox`) adds a review row for a new finding, a request for help or a
  failure. Opening Automations reads the row. Open the run there to see details.
- **Inbox and desktop** (`desktop`) also allows a banner when Mako is in the background.
  Desktop notifications and the matching answer or failure setting must be on.
  The banner opens Inbox. It contains no automation name, prompt, report or error text.

With explicit delivery, only a completed report marked `notify` with outcome `findings`
or `needs-you` requests review. A failure overrides a partial report. The host keeps the
first notice time across consecutive identical reports or failures, including restarts.
A later success clears the failure. Permissions, sign-in and questions still reach the
person, and later personal turns in a standing Thread keep their own alerts.

Tidy finished work uses the device schedule editor. Its runner and access stay fixed.
It defaults to Inbox and groups suggestions for review. Approving a suggestion is a
separate decision. A banner never marks anything Done.

The desk reads existing Tidy proposals silently when it opens or reconnects. The first
new desktop suggestion can raise a banner. More suggestions join the same open group
without another banner until the pending desktop suggestions have been reviewed.
A live owner report that arrives while the desk reads the snapshot still counts as new if the snapshot did not already contain its group.
