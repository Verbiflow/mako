# How a renderer loads

This page holds the desk scheme, code cache and first paint. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## How a renderer loads

The packaged desk loads `mako-app://desk/index.html`
(`desk-scheme.ts`, `desk-protocol.ts`). Electron registers the scheme as
`standard` with `codeCache`. The previous `file:` loader lacked that
registration. Electron 43 can cache `file:` scripts with those privileges too.
The handler serves only files under `dist/`. Vite lists emitted JavaScript
chunks in `desk-scripts.json`. For a whole-script GET the handler reads
the file directly with Electron's ASAR-aware filesystem and returns
`text/javascript`, avoiding a second request for each import. It keeps only
the list of paths. Ranges, unlisted files and builds without a list keep
Electron's file loader. The desk-browser policy admits only the exact
document path. The scheme is also the storage origin: `renderer-storage.ts`
moves the `file://` origin's localStorage (drafts, preferences, review notes)
across once per profile through the blank `storage-bridge.html`, records a
marker only on success, and deletes nothing. In development the desk stays on
Vite's origin.

### When compiled code is reused

Bundled desk windows set `v8CacheOptions: "bypassHeatCheck"`. This lets
Chromium write bytecode for eligible scripts under `Code Cache/js` on first
use after an update. With the default heat check most scripts get a marker
first and bytecode on the second load. The benefit comes on the next visit.
A chunk opened only once costs extra writes. Vite keeps the default.

On macOS with Electron 43.8.12, we built the production mock desk
(`scripts/desk-performance.html`) and served it at the desk document URL in
a hidden sandboxed window. Each trial seeded a fresh profile, removed just
`Code Cache/js` to model changed scripts, then started Electron three times.
The OS file cache stayed warm. These are medians of nine untraced trials per
setting, alternating which setting went first. Paint starts at navigation.
CPU and resident memory are for the renderer process around 1.25 seconds
after navigation. Each pair shows default → bypass.

| Launch | First contentful paint (ms) | CPU (ms) | Resident memory (MiB) | JS cache entries on disk (bytes) |
| --- | ---: | ---: | ---: | ---: |
| Cold code cache | 368 → 372 | 798 → 809 | 267 → 270 | 19,634 → 3,465,818 |
| First return | 408 → 372 | 838 → 727 | 271 → 266 | 4,254,258 → 4,254,258 |
| Second return | 364 → 376 | 729 → 735 | 263 → 263 | 4,254,258 → 4,254,258 |

A separate trace counted desk modules with `producedCacheSize` in
`v8.produceModuleCache` and accepted `consumedCacheSize` in `v8.compileModule`.
The default wrote 0, 79 and 0 modules and reused 0, 0 and 79. Bypass wrote
77, 2 and 0 and reused 0, 77 and 79. Neither rejected any. Timings vary
with machine load. Both settings used the same cache by the third launch.

### When an earlier build's code goes

A build names its scripts by their hash, so each update writes new
`Code Cache/js` entries and never reads the last build's again. Chromium
bounds the folder only by its own size limit: one Mac's held 115.3 MiB in
4,803 entries after two weeks of builds, where one build's is about 4.25 MB
(the table above). `desk-code-cache.ts` hashes `dist/index.html`, which names
the entry script's hash and so changes with any script the desk loads, and
compares it with `desk-code-build.json` in the profile. When they differ it
clears the whole code cache once, at app ready and without the first window
waiting on it, then records the build. The new build's scripts compile on
that launch anyway, so nothing it would have reused is lost.

The whole cache goes because one script's can't: in Electron 43,
`session.clearCodeCaches({ urls })` removes the 229-byte entry that names a
script and leaves its bytecode (324,504 bytes for a 190 KB test script) on
disk under a key no address matches. With three scripts cached, clearing all
three by URL left three of six entries; `clearCodeCaches({})` left none. A
clear that fails records nothing, so the next start tries again. Development
desks skip it, since Vite serves them from another origin.

### When a desk stops responding

Only the bundled desk document opts into JavaScript stack collection via
`Document-Policy`. Electron 43 needs no process switch. On `unresponsive`
the desktop logs the warning immediately, then asks the main frame for
its current stack. The stack reader and repeat-crash dialog load on demand
from `renderer-diagnostics.ts` so neither adds to the first window's startup.
An idle frame can leave that request unanswered.
Main stops waiting after 500 ms and keeps at most one outstanding request
per frame. Recovery or a lost frame discards the sample.

A local `desktop.log` line marked `hang stack` holds up to eight generated
locations. Match the first 12 hex digits of the SHA-256 of a JavaScript
file's basename in that build's `dist/assets` to the chunk ID, then use
the one-based line and column. Main examines only the first 8,192 characters
and keeps no function names, exception text, URLs or paths from the stack.
The watcher leaves the renderer running and writes no crash report for a hang.

### Renderer isolation and startup

Every renderer runs with `sandbox: true`. A sandboxed preload is loaded by
Chromium, not Node, so it cannot `import`: `scripts/build-preload.mjs` bundles
`electron/preload.ts` into `dist-electron/preload.cjs` (`build:electron` runs
it; the dev launcher watches it). The preload imports only
`contracts/renderer-bridge.ts` and type-only contracts, because the other
contracts' schemas are values and would put all of zod into every renderer.
`test-preload.mjs` loads the bundle sandboxed.

The host's own modules are compiled once per build: `compile-cache.ts`
enables Node's module compile cache under `<data root>/compile-cache` before
`entry.ts` imports anything (about 20 ms of a 220 ms import phase;
`MAKO_COMPILE_CACHE=0` disables it for a measurement). Electron's main
process is a client of the host and starts on what a client needs: the
wire's contracts, the host's base and the transport's client end. It reaches
a package by the sub-path it uses, never through a package's or a host
domain's entry, and loads what a desktop handler needs at the host's first
ask (`desktop-answers-electron.ts`); `check-main-start-set.mjs`, in
`npm run lint`, holds it. Through `@mako/sessions` and the application
domain's entry it read every harness's tool names, Git and the model SDKs'
loaders before its first window, half of its 1.00 MiB start. Main checks the
arguments only of the calls it answers or acts on itself (the client calls and
`DESKTOP_OWN_CALLS`, with `desktop-call-inputs.ts`, generated from the host's
handlers as the host's own table is) and forwards every other call as the
window sent it, for the host to check (`HostMethods`); it registers each call
by name from `host-channels.ts`, so the whole table (`host-call-inputs.ts`,
190 KB) stays out of its start. The check keeps that table out and holds
main's start to a budget of files and source bytes. A window's `mako:boot`
crosses main unread too: main adds what the desktop answers itself (its folder
chooser, and in development its source root) as one more field by text
(`withDesktopBoot`, `BootPayload.desktop`), and the window reads the two
together (`bootMachine`). Client windows are
created with the shell colour as `backgroundColor` and shown on
`ready-to-show`, so neither the first frame nor a maximize flashes white.

`dependencies` in `package.json` is what the host imports at runtime and
nothing else: electron-builder ships that tree in `app.asar`, and the
renderer's libraries (bundled by Vite), the CSS toolchain and the test tooling
belong in `devDependencies`. React, `react-dom` and `esbuild` stay runtime
dependencies because Cursor canvas previews bundle a canvas in the host.

What the desk loads before it draws is `npm run check:desk-start`
(`scripts/check-desk-start-set.mjs`, in the gate): the start set `index.html`
reaches and what the first paint waits for, in a production build. Each run
says both sizes against their baselines in the log and the job's summary, and
fails on a jump of more than 10% (a view, dialog or library joining the
start) or on any Office viewer before the first paint. A few KB more is
read in the summary, not failed on: budgets a few KB above the sets failed 54
gate runs in three weeks. Lower a baseline with the change that makes the
start lighter.

The first script is the last desk's copy, the stylesheet's loader and
`main.tsx` with the failure watcher: 300 KB. Everything that reaches the
state layer (`state/session.ts` and what it imports) comes with `App.tsx`,
the error boundary included, because the copy is on screen before any of it
is needed. Until December 2026 the boundary and the watcher imported the
desktop's actions for "is there a bridge" and "show the report", and with them
the whole state layer: 1.37 MB parsed before the copy could draw.

The model button, Older Cloud copies link, app controls and side tabs draw
with the desk. Their menus, results and panels load through `CodePiece`
on demand. The first idle pass warms Models, Files and Control alongside
Settings. The others warm after the transcript settles. Pointer entry or focus
on the model button starts the read early. The loaded menu stays mounted
through closing so its exit animation and keyboard focus return still run.
The transcript keeps the live preview anchor and reads its card when it has
something to show. A thumbnail needs just the pinch gesture to open a
picture. The full zoom engine loads with a viewer or binary diff. Only a
window that can't use the orb worker reads the fallback drawing engine.

`node scripts/test-desk-pieces.mjs` checks the static import paths to these
features. `npm run check:desk-start` measures the resulting production chunks.

What the desk costs once loaded is `npm run audit:desk`
(`scripts/audit-desk-performance.mjs`): the whole desk on the mock bridge
(`scripts/desk-performance.html`), built for production, in a hidden Electron
window driven through the DevTools protocol. It times start, a Thread switch,
a key in a long draft, the palette, a streamed answer, a scroll through 300
turns, the terminal and Changes, and the code highlighter; with `--phases
gpu`, what a shown, covered, hidden and unattended window costs the GPU
process and the renderer, in a window on screen; counts React's
commits and rendered components from a commit hook; and reads idle cost shown
and hidden, the heap over five rounds of switching, and (`--phases bundle`)
where the start set's bytes are. `--check` holds counts, never times, to the
budgets at the top of the script, and `npm run report:desk-performance`
(`--report`, main's `desk-performance` job) writes each beside its budget to
the job's summary and fails nothing: components per streamed batch, per key and per switch and at start,
commits per key, a settled desk's wakes shown and a hidden window's, and the
restyles of a working Apex. Raise a budget only with the measured reason in its
comment. The December 2026 numbers and what each
fix moved are in `docs/public-audits/2026-12-06/desk-performance-2026-12.md`. Detached DOM
nodes are read once, at the end: DevTools keeps every node it is handed, so
asking each round looked like a leak. The desk's first render is a
transition (`src/main.tsx`), so React draws it in slices; a layout read in a
row or pane's first layout effect forces the whole desk's first layout into
that one task, so a measurement nothing uses until something moves waits for
idle (`use-row-flip.ts`).

Each of the person's windows has a renderer of its own (`openWindow` in
`electron/client-main.ts`), and the preload reads the window's client id from
that renderer's arguments (`--mako-client=`). A second window opened with
`window.open` from the desk would share the first's renderer and cost less:
113 MB against 191 MB for one with its own, on the mock desk
(`npm run audit:desk -- --phases windows`). We keep them apart. Two windows on
one renderer share one main thread, so an answer streaming in one would cost
the other frames, and a renderer crash would close both. Second windows are
rare (the palette's shared-host preview window, a second launch on Windows and
Linux), so the 79 MB doesn't pay for either. Agents' hidden desk windows cost
209 MB each the same way; they are reaped after five idle minutes and a left
one goes to the next agent (`docs/browser-and-computer-control.md`).

### The last desk, drawn first

A desk can't draw itself until the host answers its boot and the open
Thread's newest page. Warm, that is half a second; cold, it is the host's
whole start (its core domain alone loaded in 5.3 s on a loaded Mac), and the
window showed an empty "New thread" over the ocean all that time. So the
desktop window keeps a copy of its own page and the next start paints it
before React or the host has done anything (`src/desk/desk-snapshot.ts`,
drawn from `src/desk-snapshot-entry.ts`, the first module `index.html`
names: Vite puts both in one start bundle, so it draws once that has loaded,
before any of the desk's modules run).

The copy is `#root`'s markup with each scrolled box's offset, and the root's
theme class and style, in `localStorage` (`mako:desk-snapshot`). It holds
nothing that runs or points at a dead page (scripts, frames, media, canvases,
`on…` attributes, `blob:` sources) and no field's value: React writes a
field's value as its attribute, and a field can hold a key being pasted. It
is kept only against the stylesheet it was drawn with (the hashed file name),
so another build, or Vite in development, draws nothing. It's drawn inert and
`aria-hidden`, over the page, without animations, transitions or
`content-visibility` skipping (a fresh page has no remembered sizes, so a
skipped row would stand at its placeholder). The window opens at its default
size and is fitted to the screen after, so each scrolled offset is put back at
every size until the copy goes: put back once, at the taller size, the
transcript was cut short and moved when the live desk took over. At the
newest turn the copy remembers the end of the transcript. A pixel offset
there can land many turns earlier once the copy lays out every skipped row.

`bindDeskSnapshot` (`src/desk/desk-snapshot-release.ts`) takes the copy away
once the live desk has drawn the same thing: the boot answered, and the open
conversation's newest page read, or its refusal. The rail, Changes,
composer and transcript can land in different frames. The handoff compares
their positions, sizes and scroll offsets across consecutive frames. It
waits while the composer opens its draft, a bookmark restores or a Changes
panel the copy showed is loading. Changes uses `CodePiece` to draw as soon
as its module arrives, avoiding the Suspense fallback delay. The restored
transcript finishes its entrance fade behind the copy. Bringing a hidden
window back starts the layout check afresh.

Text and attribute updates that leave the layout alone no longer
restart a 120 ms wait. A continuously moving page still takes over after
1.5 s, and the boot failure limit remains 60 s.

The window keeps a fresh copy when it goes away or hides, and every 30 s
at an idle moment while shown. Nothing watches the page between copies,
so a stream or a scroll pays nothing for it.
`scripts/test-desk-snapshot-ui.mjs` holds what the copy keeps and leaves
out, the refusal of another build's copy, fitted scroll and the
handoff during a panel resize with a focused draft.

For the copy to be the desk that starts, a window's first start opens the
conversation the app last showed (`mako:last-conversation`, written with the
selection; "new" opens New thread), not the newest live one; a reload keeps
its own window's (`reloadSelection`, `test-reload-selection.ts`).

Another device's conversation reaches this host's list only once the account's word does, seconds after its owner
reported it on a slow link, and a desk opens only what it lists. So a window holds one it was asked for before then
(`open-when-listed.ts`): the one it last showed at its first start, a reload's that its first read didn't find, and
one a notification, a `mako:` link or the menu bar names, even one that reaches the window before its boot does
(`client-main.ts` sends those just before it answers `mako:boot`). The listing that names it, the boot's included,
opens it as the person's own open does, read, followed and watched, unless the person acted meanwhile. The held ask
watches the screen itself, one choke point rather than each way there is to move: any change to what's shown (the
active conversation, the Thread in view, the panes and the focused one) lets it go unless the window made it, so a
Thread they started, a tab they closed, a fork, a shared link or a path added later all count. The window marks its
own changes where it makes them, by running them in `asWindow` (`screen-origin.ts`, which nests): its start choosing
what it shows, the panes and focus a reload puts back and what it shows in them, a pane beside closed because its
Session went and what the pane left then shows, a conversation it no longer lists taken off screen, a Thread it learns
is an internal review taken off screen, a Thread followed where its record moved, and the held open's own apply. A
store batch can tell of a change late, so the watch looks again as each of the window's changes starts and ends: what
moved before one began is still the person's. An `asWindow` scope ends when its callback returns, so a change that
lands after an await (a Thread's page or its owner named, a fork, a rewind, a capture, a transfer, a reply that reopens
its conversation, a tab closed, a plan's build in its conversation, an automation made from a
Thread, a message sent to an Apex that opens it, a new Apex, a new Thread once its folder is chosen, its project made
or cloned or its issue read) lands as the origin its action took as it began (an `Origin`, the
person's from `personNow` or `claimOpen`, taken in the click or the sync start of the action and carried past every
await): if something was asked since, such as an ask held for its listing, it lands as the window's doing, shown while that ask waits, and the ask still opens once listed. A plan built
in a new session asks more: its tab shows only while its origin is still the person's and nothing on screen changed by
their hand during the stop, by the held ask's own rule (`personMoves`), and else waits beside the plan's Thread without
the screen or focus. A send made
that way is the window's too, and lets no ask go, and so is an action begun inside it (the resume a reply goes on to,
a draft's start, a plan's request), whenever that one lands. A late open that's only an open (a search hit, another version of a
prompt, a run's Thread, a Cloud history row, a new Thread) doesn't land at all once the person opened something since, and a fork,
as a rewind, opens only while the screen still shows what it was made from. The window's own reread of an open the
host's outage broke is the window's, as a Thread it follows where its record moved is, a Session it follows onto its
own branch, and a start the host answered under another name. What a start or a reload puts back notes the person's
intent as it begins (`hydrateLiveSummaries`' restore, `openWhenListed`'s ask), before the boot or the read it waits on,
so it gives way to whatever they open meanwhile. The browser has no async
context, so nothing can tell a late change from one made in the person's click as it's made, and treating every
unmarked change as the window's would let a held ask take the screen from any person's change nobody marked. So no
change is unmarked: every change to the screen (acp's open, activate, starts and sends, the Thread viewed or closed,
a draft shown, the viewer's tabs and panes, and the pane actions) takes an `Origin` as its first argument, and the
type checker refuses a call without one, through a helper, an alias or a callback alike. The window's own bookkeeping
passes `WINDOW`. An origin taken after an await would claim the person's newer intent for an older action, so one is
taken only where the person acts. The types can't hold that, so `scripts/check-late-origins.mjs` (in `npm run lint`)
does: across src it fails an origin taken (`personNow`, `claimOpen`, `inboxView`'s opens), the intent moved, or the
active conversation, the Thread viewed or the pane in focus written raw, after an await or in a callback run later (a
store's subscriber included, and one handed on from a late place), and a call made there to a function that does any
of those at once, by its name, a name it's given and imports, across files. One that's sound as it stands
is named in its `SOUND` list with why. The focused Session a reload puts back waits for its Thread's modules, so
it gives way to an ask held before it starts, and one asked while it's read outranks it the same way. An open the
person starts (a conversation, a Thread, a pane beside, a Fin in its Apex, the Inbox, Automations or Pulls, a rewind,
a fork) moves `inboxView`'s intent at the click, so going elsewhere and back before the screen settles still counts,
and a fork or rewind that takes seconds isn't overtaken by a listing meanwhile. The same open made as the window's
(inside `asWindow`, a late one landing as the window's among them) moves no intent: it claims nothing of the person's,
so it never drops a held ask that `heldOpen()` would still name. Typing in a composer, sending,
replying, a steer, a queued message sent now, an interrupt, a fresh start, a handoff or a Stop lets it go though
nothing moved. A person's ask outranks the window's own restore, which never replaces it while that ask still stands,
and the Inbox a notice was opened from stays open until its conversation does. There's no timer: the menu bar's open used to give up after 8 s, which a link 3 s off each way
outlasts, and an ask ends on the person's own activity, not on time. An ask that's never listed is let go by the
next (`test-open-when-listed.ts`, `test-open-before-boot.ts`).

The window was already shown on its first paint (`ready-to-show`): the copy
is that paint. Drawing it costs 2–7 ms to parse and 12–19 ms of layout for a
135 KB, 1,072-node desk.

Measured in December 2026 from outside the app (a window-capture probe from
launch to the first frame within 2% of the settled one), on a desk reopening
a 152-turn conversation, main's renderer and this one alternating at the same
load (30–56 on a 14-core Mac, so the spread is wide): a warm start completed in
3,051/1,328/1,356 ms before and 1,140/1,600/1,271 ms after, a cold one (host
too) in 4,599/12,892/4,602 ms before and 980/2,873/1,962 ms after. A cold start
still waits as long for the host; the person sees their desk while it does.

## The phone's web client

A tap or a vertical scroll at the left edge lets an opening screen finish
moving. A rightward drag takes it at its current position. If the browser
cancels the gesture or another finger joins, the Thread stays open. A
completed swipe returns through the existing history entry. Phone navigation
uses a shorter spring than sheets, and skips the spring under reduced motion.

The web app keeps its one-screen stack when a touch phone rotates past
768 CSS pixels wide. A screen with a short side below 600 CSS pixels still
uses the phone shell in landscape. The screen size stays independent of the
keyboard. Wider tablets retain their rail and fine pointers with hover keep
the desk. The gallery can resize its controls without replacing the Thread,
the open image or the composer.

The web client (`src/web-client/`, built as `packages/web-client`) paints the
Thread list from a first load that holds only the list, its connection and
its live store. The transcript, the sheets, the row menu and the desk's own
state come later through `chunk()` (`src/lib/code-chunk.ts`), read after the
first paint (`readNextScreens` in `app.tsx`). On a phone's line every 100 KB
of script is about half a second, so one static import matters: a module the
list reads that imports `state/acp.ts` brings the whole desk state with it.
That is why `state/window-routes.ts` holds only the routes and
`state/window-open.ts` opens Threads, why the list's palette rows are in
`palette/listed-threads.ts` and the review opener in `state/review-opener.ts`,
and why the web client imports its host calls and direct routes when it first
uses them. Before these splits the host page's first scripts were 564 KB
gzipped; after them, 299 KB. The build's `INEFFECTIVE_DYNAMIC_IMPORT`
warnings name modules a dynamic import didn't split off. None of the five
left is in the phone's first load; check that a new one isn't either.

The phone's Needs you cards answer through the conversation already loaded
for the card by `peek`. Importing live approvals directly pulled live recovery
into the list. The dock also imports its limit card directly so the Fin card
in the list does not pull in the dock's state. Together these splits took
the web client library's initial scripts from 631 KB to 403 KB gzipped. The
Thread still reads that code after the list paints.

On the phone the list mounts 32 rows per open section at first and another
32 as the next batch comes within 640 px of the scroller. A button also lets
the person ask for more. The rows stay mounted for Back. Search, the Inbox,
counts and ordering use the full account. The tablet rail still draws every
row. This keeps a large account from mounting hundreds of gesture handlers
and redrawing all its rows every second while a Thread works. After building
`@mako/web-client`, run `node packages/web-client/test-phone-list.mjs` with
`PLAYWRIGHT_CORE` pointing to Playwright Core with WebKit installed.

On a phone, tapping a running Fin keeps its Thread ID in the address
alongside the listed Session and any intervening Fins. The owner resolves
each step through its roster before the browser reads the final conversation
or previews its saved page. A local Fin has no separate account row. Its
device stream follows its own journal. Only the exact warm transcript left by
the validated owner can paint again.
If it came from a peek or a different device, the browser retires its reads
and starts with the new listing, retaining the draft and pending messages.
A separately placed Fin opens through its own listing. A queued Fin or an
ask in the list still takes the person to the parent that can act on it.
Back cancels the remaining lookups.

The conversation bridge uses the same code loader as the Thread screen.
An interrupted download offers Retry and Reload and tries again online.
The packaged WebKit check above interrupts that download, opens an ordinary
Thread, then opens a Fin and returns to it through browser history.

A Thread opened again after the app was ended draws what this browser kept of
it while its opening read is out (`kept-pages.ts`). The newest page of each of
the last eight Threads opened is kept in IndexedDB (`mako-pages`), per
account, a second after the Mac's page lands; keeping one never subscribes to
anything. The kept page is drawn through the live door (`previewKeptPage` in
`state/live-recovery.ts`) only while the read is out, never over content
already drawn and never once the Thread has its Mac's page, which then
replaces it. Each key includes the account, conversation, owner stream and
save time. Eviction reads only keys so saving one page doesn't deserialize
the others. Old keys without an owner are ignored and removed on the next
write. Closing the screen cancels its preview. Signing out or losing the
sign-in cancels queued saves and forgets the pages. A fresh launch still
confirms the account before showing any cached content.

Returning to a phone keeps the reader's place. Tapping a notification or
opening a Thread still goes to the newest message. A hide parks the list
even if the app was visible for less than a second, so each hide needs its
own wake. Only duplicate signals for the same return share a repaint.
While the list locates a Thread opened by link, its transcript placeholder
fills the space under the title. In an Apex the folded phone digest shows
pending decisions and plan items first. Expand it for the purpose, new
work and progress. `scripts/test-phone-open-ui.mjs` covers the cache,
quick returns and digest, and `scripts/test-live-door.ts` covers the
handoff to live content.

Coming back after more than ten seconds away (`LONG_AWAY_MS` in `resume.ts`),
the old socket gets 700 ms (`LONG_RETURN_ANSWER_MS`) to answer its probe
instead of the usual three seconds. A phone's radio leaves a socket silent,
not closed, and waiting out the full probe held the newest message back by
about 3.4 seconds. The socket session's `wake(onPong, answerMs)` shortens the
deadline of a probe already out and never lengthens it.

A call made while its socket is being asked whether it's alive waits for the
answer (`check.held` in `packages/protocol/src/socket.ts`). It goes out once
the socket is heard. If the socket is dropped, the call is answered
`not-applied`, never `unknown`, because it was never written. A message sent
the moment the person is back is therefore repeated on the new socket under
its ID and arrives once. Before this hold, it went into the dead socket, its
outcome was unknown, and the outbox only waited for a receipt that never came
("Delivery hasn't been confirmed"). A message written into a socket that died
unnoticed is still unknown and still waits for its receipt: prompts are
receipt-only on loss (`receiptOnlyOnLoss`). The capsule above the composer
says "Reconnecting…" only for messages waiting on the link (`awaitsLink`).
`packages/protocol/test/socket-liveness.mjs` holds the probe and the hold.

The page's `connect` is the app's first request and everything else waits on
it, so a host page may ask for the connection before the scripts arrive and
hand that answer to the first `connect` call.

The app fills the rectangle the phone shows (`keyboard.ts`). It is as tall as
the visual viewport (`--app-height`), and while a field is focused its top
follows the visual viewport's (`--app-top`), because iOS pans the page to the
field instead of resizing it. The keyboard's height is the layout viewport
less what's visible (`keyboardCovers`: `documentElement.clientHeight` less
`visualViewport.height`). It is never read from `innerHeight`: iOS 27 shrinks
`innerHeight` with the keyboard, in Safari and on the Home Screen, so a sum
built on it always said no keyboard was up. While the keyboard is up the root
says so (`data-keyboard`), and every composer at the foot of a Thread folds
its status line, so the box sits on the keyboard. A send made at the end of
the transcript puts the keyboard away, and so does a drag on the transcript
toward older messages. The host page's status bar style decides how much of
the screen a Home Screen app gets: on iOS 27, `black-translucent` leaves the
status bar's height at the bottom as a band no page can draw in, and the
default gives the page the whole screen below the status bar.

iOS reads the status bar style once, when the icon is added, and never at
launch, so an icon added while the host page said `black-translucent` keeps
the band whatever the page says now. Such an icon is the only standalone page
on iOS with a top safe area in portrait, and `old-icon.ts` finds it by that:
it switches the viewport to `viewport-fit=auto`, after which iOS gives the page
the whole screen below the status bar. With `auto` iOS reports no bottom inset
although the home indicator still sits over the page's foot, so the inset
measured before the switch is kept in `--safe-bottom` (21 px in landscape on a
phone that had one), and every bar's foot reads
`var(--safe-bottom, env(safe-area-inset-bottom))` rather than the `env()`
value alone. The icon has storage of its own, so it remembers and switches
before its first paint next time; a new icon remembers nothing and never
switches.

A newer build reaches an open page through `build.json` (`update.ts`). The
page normally reloads into it at a quiet moment, eight seconds untouched. A
Home Screen app is brought forward frozen with the build it started with, and
a person back for thirty seconds touches it the whole time, so coming back from
hidden is also a moment to look: the page asks for the build at once and, if
it's newer and nothing has been touched since, reloads before they begin
(`takeOnReturn`, within three seconds of the return).

### Large desktop replies

Boot, Git status and the file list arrive at the preload as JSON text.
The sandbox exposes a named, argument-free read for each under
`window.mako.encodedReads`. The frozen desktop bridge lets `getMako()`
decode that text in the page, avoiding a second copy of every row across
context isolation. Each call still asks the host once and propagates the
same refusal. Direct callers and older preloads keep their decoded methods.
The web bridge and the host wire are unchanged.
