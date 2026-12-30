# Browser and computer control

This page holds @mako/control, browsers agents drive, computer use. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Browser and computer control

[`docs/local-control-map.md`](local-control-map.md) lists the Local Control pages and the decisions to keep.
The public API examples live in [`docs/local-control-api.md`](local-control-api.md).

`@mako/control` (`packages/control`) is the pure layer under the control
server, like `@mako/sessions` under the catalog: no Electron, no MCP
transport, testable against a fake driver. `program/` is the runtime that
runs trusted async JavaScript in a `worker_threads` Worker and the artifact
spill; `control/` is the provider-neutral target, operation and planner
contract plus the compact page projection; `browser/` owns the pinned,
complete CDP type mapping and pure AX working-set selectors; `computer/` turns a native
driver's answers into something
a model can read every turn: `projection` (one line per element, the menu
bar out of a window state, `kind` on window records, the driver's data
unwrapped from its MCP envelope), `steps` (`view`, `act`, `until`,
`expect`, `windows`, built over the same actions a program calls by hand),
`reference` (the API text rendered from the live tool catalog) and `policy`
(the background input ladder and the keyboard verdicts).

`@mako/control-runtime` (`packages/control-runtime`) owns the Node session engine,
MCP adapter, CLI, browser connections, driver lifecycle, capture and recording. Its root
`createControlRuntime({artifacts,browsers?,native?})` requires explicit standalone
configuration. `/host`, `/browser` and `/session` serve the desktop and
transport adapters; `/contracts` and `/extension` are safe schema-only imports.
Mako imports these package exports. Keep OS permission hosts and app UI wiring in
`electron/`; do not move engine ownership back there. `runtime/control` is the
Linux deployment recipe, not another package implementation. Build with
`npm run build:control-runtime`; `npm run test:control-packages` checks packed
public imports/types, relocation, workers, cleanup and release boundaries.
`packages/control-runtime/src/browser-tools-main.ts` is a focused regression harness,
not a managed or runtime-recognized server.
`packages/control/test` covers the pure layer.

Every provider receives a task-owned `mako-control` CLI and private session file.
`ControlSessions` starts the worker; provider environments receive PATH/session
configuration through `applyControlEnvironment`. Mako agents primarily use the
`mako-control` MCP `js`/`js_reset` adapter from `@mako/control-runtime/mcp`. It borrows
that same session; it never starts a CLI subprocess or a second engine. The retired
status/help/exec tools stay removed. Keep the native driver’s private protocol. Local Control
v2 programs use `control.app({pid})`, `control.window({pid,window_id})`,
`control.tab(target)`, `control.openTab` and `control.claimTab`. The bound client
in `packages/control/src/control/client.ts` owns API composition; the host owns
routing, target validation, driver sessions and foreground checks. Public
`control.act/observe/advanced/wait` and the separate `page` helper are retired.
The internal driver test executor and browser regression harness are not public provider APIs.
`control.devices()` lists the account's desktops and machines, this one first,
each online or when last seen; `control.device(name)` is the same bound client
for that device (`controlClient(call, {name, local})`), every call wrapped as
`device` and forwarded by the session (`deviceControlClient`, `/device` on the
control service) to `RemoteControl`, which sends it to that device's host over
the account's link (`placeLink`, `mako:control-remote`). There each calling
device and Thread has its own control session (`RemoteControlHost`, closed
after ten minutes unused). The receiving host gives its worker browser access
for that binding only. Each browser request checks the live binding and device
switch. The worker cannot forward calls to a third device. Ending the binding
releases its browser tabs. Passive previews receive no credit for input or a
later popup. The device audit records the calling Thread. A picker records a
person acting, without assigning a viewer identity.

For isolated checks, `control.device(name).observer()` uses a fresh worker
per native read. The receiving host reserves an observer binding for the
calling place and Thread. Overlapping reads on that binding fail. A successful
read sends the existing session `stop` request to that exact launch and waits
for exit. A lost worker reply leaves the launch on normal idle expiry. Late
cleanup checks the launch again. No observer call touches the persistent
session's timer, jobs, transfers or tunnels. A command alone starts no UI
worker, but it can keep an existing persistent session alive.

The link version stays the same. This is an opt-in use of the existing
`device-call` ticket for a read with no operation key or turn receipt. The
sender constructs the ticket and both hosts restrict the enclosed action.
An older sender refuses the reserved operation and a receiver that knows
tickets but predates observers refuses a ticket on a read. There is no retry
as ordinary control. See [the SDK example](local-control-api.md).

Cancelling before the sender forwards a call prevents delivery. Once it has
left, cancelling the wait cannot establish that the other device stopped.
That device has its own deadline. If a UI reply is lost or an error from the
link cannot establish delivery, the sending worker requires a new `observe()`
of the same device and target before sending further input. Neither a read of
a sibling tab nor a late answer clears that requirement.

For a call from another desktop, the receiving computer verifies both computers on the
device list. It checks the sender against the connection and the signature against the
Thread, destination and exact request. A signature cannot be reused. Turning grant
protection off or choosing Observe leaves these checks in place. Verifying GitHub
access for project checkout gives no permission to control another computer.

The account handles calls from its cloud Threads separately (`accountCall`, below).
After authentication a Thread can look at any access level.
A Thread at full access acts (input, commands, files written,
recordings, forwards); one below full access acts only once the person on that
device allows the call (`remoteKind`, `DeviceTrustHost.approve`). Its card
(Settings › Devices and that device's Inbox) shows the call as it is: what it
runs or touches, secrets masked, its folder and the agent's `reason`, which
`d.run`, `d.start`, `d.pull` and `d.push` must give. The person allows it once,
for this Thread (as long as a Thread's grant lasts), always (the device's
`actAlways`, off until chosen there, and turned off again in Settings), or not.
A call nobody answers within 45 s answers that it waits, with the ask's ID: its
Thread waits on `{device, ask}` (the `approval` look, polled by its wait) and
makes the same call again once it's allowed, which an answer of once lets
through then (by its digest; a forward's connections by their target). A
call's steps (a job's reads, a transfer's pages and pieces, a connection's
bytes) never ask again: each goes on only with what its own Thread opened. A
full-access caller sends no reason, so a device before reasons reads its calls
as ever. `shell` is a shell command,
`files.get`/`files.put` move a file into or out of the calling Thread's data
folder, and a finished recording's video comes back there inline (at most
`REMOTE_FILE_BYTES`). By default an offline device answers at once. A call to `run`, `start`, `pull`,
`push` or `files.put` can set `waitFor` in milliseconds, up to one day. The
calling program's own timeout or cancellation ends its wait sooner. Only
the caller holds the command. It asks for a wake once where possible, waits
for the same device ID, checks access again and signs the operation then.
The device checks the deadline after approval. A transfer starts with its
plan or manifest. A push must also reach its commit before the deadline.
Cancellation after dispatch can leave an unknown outcome.

The desktop loads a spare Local Control worker only while one session uses the computer and another session
is listening for its first call. When either group empties, the pool retires its spare. An unused spare also
expires after ten quiet minutes. Closing the pool waits for retiring workers to exit.
The session worker builds the browser command schema and action list on first browser use.
Native calls and JavaScript that never uses a browser skip that work.

A worker lives as long as its task, so its young generations are capped: V8 grows them as cells allocate and never
gives the space back. The worker's main isolate starts with `--max-semi-space-size=4` (`WORKER_V8_FLAGS`) and the
program thread with an 8 MB young generation (`PROGRAM_THREAD_LIMITS`). On Electron, after 1,500 cells, that keeps a
worker's physical footprint at 78 MB rather than 129 MB, its two heaps at 55–63 MB rather than 113–115 MB, and its CPU
per cell the same. Cells that return large values scavenge more often. A string a cell returns or prints crosses to the
session without being copied again. `npm run bench:control-worker-memory` measures a worker's resident memory, both
heaps by space, and its collections and CPU per 1,000 cells. `npm run test:control-worker-memory` fails when a
reading goes over `scripts/control-worker-memory-budget.json`.

With link 40 a machine asks for `operations` and `wakeable` in device lists.
These say which devices understand receipts and which have a peer that can
try a wake. The peer still checks the call and resolves the target itself.
Pass a distinct non-secret `key` for each side effect, for example
`d.run({cmd, key: "publish-42", waitFor: 15000})` or
`d.push(local, path, {key: "copy-42"})`. A key also works with `start` and
`files.put`. A forward opens a separate connection per socket. Each open
gets its own operation ID on supported devices.

The device commits a claim before acting, scoped to cloud, account, device,
caller, Thread and action. It checks the request digest on every duplicate,
including the destination and actual manifest for a push. A matching call
passes through the same access checks and can join a running call or recover
the sealed initial reply for 24 hours. The reply to a long command is a job
handle. Jobs and sockets cannot survive a device restart. If the result is
too large to keep or its seal cannot be opened, the key remains spent.
A crash after a claim leaves the outcome unknown and the call cannot run again.
A replacement machine asks for device receipts on the saved turn and looks
up uncertain ones by ID. It never sends the original command during recovery.
An answered call confirms the device returned a reply, which can still be
a running job. See `test-device-operations.ts` and `test-machine-saves.ts`.

A cloud Thread uses the person's devices the same way (`@mako/protocol/device-control`,
link version 38): its machine has no device's sign-in, so on its credential it
reads the account's devices (`machineDevicesPath`) and posts each operation to
the account (`machineDeviceControlPath`, `machineDeviceReach`), which relays it
to that device's host as its own call for that cloud Thread. The target's host
answers the fast paths itself, never a control session: `d.run`/`d.start` are
jobs (`DeviceJobs`: `exec` waits up to 20 s so a short command is one round
trip, `exec-read` long-polls from an offset so output streams); `d.pull` and
`d.push` move files and folders by content (`TransferStore`: content-defined
pieces of 256 KiB to 4 MiB named by SHA-256, a manifest paged by size, only the
pieces the receiver lacks in its store or its destination crossing, in 8 MiB
calls four at a time, written beside their place and renamed; a repeat crosses
nothing and a cut-short one goes on from what arrived); `d.forward` listens on
the caller's loopback and carries each connection to the device's `host:port`
(`Forwards`, `TunnelEnds`: `net-open` with the first bytes, a read always
waiting, writes batched in order). The person's switch (Settings › Devices,
`DeviceAccess`, `<user root>/devices/access.json`) is read on every call and
refuses everything from elsewhere while off; every call but a job's or a
transfer's or a connection's steps is written to `<user root>/devices/audit.jsonl`
with who, which Thread, its access, what (secrets masked, `maskSecrets`), the
outcome, the time and the size, never the bytes (`test-device-reach.ts`).

### Selecting optional scratch files

Use the same control calls in either direction between authorized endpoints.
A scratch copy leaves other files alone and never changes ownership. It cannot
satisfy a required move checkpoint or grant access to a project or sign-in.
The existing device link chooses the route. A cloud caller still uses its own
machine credential. These commands do not discover or start machines.

For example, to take one frame from a 120 GB folder, list the source first.
Keep the revision when following `next` or selecting files. The listing reads
metadata only and returns up to 256 entries per page. Pass the same path,
direction and revision with `cursor: page.next` to read the next page. Each
page checks access and the root folder again. Pages share one snapshot for up
to ten minutes within the caller's scope. If it expires or is evicted, start
a new listing. Preview and copy rescan the source to validate the revision.

```js
const d = control.device("Studio")
const page = await d.scratchList({ direction: "pull", path: "/work/renders" })
const choice = {
  direction: "pull", path: "/work/renders", local: "/work/review",
  revision: page.revision, select: ["shots/frame.exr"],
}
const estimate = await d.scratch({ ...choice, preview: true })
```

For a push, list the local source with `direction: "push"` and its path. When
copying, `local` always names the folder here and `path` names the remote one.
Below full access include a reason. A selected subfolder includes its regular
files. Empty directories are not copied. Links and special files in a selection
stop the request. Select the desired regular files instead. A changed listing
requires a fresh selection.

Compare `estimate.scratch.required` to `available`. A verified file takes no
additional space. Replacement requires `overwrite: true` and room for the
staged file alongside the original. The estimate uses available filesystem
blocks, any tighter remaining quota supplied by the receiver and a 64 MiB
reserve. The default receiver reads filesystem space only. A separate hosted
quota needs to be supplied by the destination. The 4 GiB piece cache for ordinary transfers is independent. A single
file still needs room for the finished file. Choose another destination or
narrow the selection if it won't fit.

Preview and copy consider each selected file in listing order. They round its
additional space up to a filesystem block and charge the running budget only
for files that fit. With 4 KiB available, a folder with an 8 KiB file and a
one-byte file can still send the one-byte file. Check `scratch.fitFiles` and
`scratch.skipped` for exact counts. `fitPaths` and `skippedPaths` each show
up to 256 relative paths. When `pathsTruncated` is true, preview a smaller
selection for detail. A partial copy leaves the original selection intact.

Run `await d.scratch({ ...choice, preview: false })` to copy. Each batch checks
space before sending data and the receiver checks again before each write.
Files cross in SHA-256 verified pieces up to 4 MiB with one 8 MiB call at
a time. The receiver stages files beside their destinations and publishes
each complete file independently. If space shrinks during a call, the receiver
keeps the verified pieces and continues with files that fit. Bytes sent can
include an in-flight piece that no longer fits. Use `await d.transfer(id)`
to see completed files, verified bytes and bytes sent, or
`await d.cancelTransfer(id)` to stop further work. Cancellation cannot undo
a publication already in flight. After a disconnect, check the destination
with a preview before continuing. The receiver rechecks partial files against
the source and only missing or damaged ranges cross. When publication was
interrupted, preview verifies the final file's identity and contents without
changing it. Continuing removes only the matching private receipt and any
remaining staging link. A changed destination stops recovery. Never replay
an unconfirmed commit. No other destination files are removed.

Scratch is an opt-in extension to the existing manifest and plan calls.
Their strict schemas on older hosts refuse the new fields before any write.
The existing ticketed commit remains the publication step. No host method,
link envelope or existing request shape changes.

### Using a signed-in device or CLI

For a CLI signed in on another device, run the operation there with
`d.run({cmd, reason})` or use an already shared tool. The command inherits
that device host's environment. The calling Thread's variables stay here.
Choose a command that returns the result without printing secrets.

If a CLI must run here, check existing access first. For Hugging Face, for
example, look for the name `HF_TOKEN` with `environment_variables`. The same
works for any allowed variable name the CLI understands. Request a missing
name with its purpose and scope, then use a fresh shell once approved.
Desktop requests can be for one Thread. Cloud requests apply to the project.
Keep values out of commands, device calls and messages.

A cloud Thread may copy one of a device's sign-ins when its work must run in
the cloud (`device-secrets.ts`): `d.cookies(site)` reads one site's cookies
(values included) and local storage from the person's browser through Mako's
browser control on the device (a task tab on `https://<site>`, closed after),
and `d.credential({aws}|{gh})` takes one AWS profile as `aws configure
export-credentials` exports it, or one GitHub host's token as `gh auth token`
prints it; nothing else of either CLI or any credential store is read. The
device checks its switch, grant policy and any required approval. Its audit says "copied
cookies and local storage of <site>" or the profile or host, never a value.
The values cross host to host (`secret-cookies`, `secret-credential`, which a
program can't call itself) into the cloud machine's `Vault`
(`/dev/shm/mako-vault`, 0700, files 0600): a cookie jar and a storage state, an
AWS credentials and config file, a token file. The program hears names, counts,
paths and env names only. A copy is deleted at its time (an hour, at most
eight), on `d.forget`, and whenever the machine's host starts or stops; a host
with no vault (a Mac) refuses to copy and points at `d.run` on the device
(`test-device-copies.ts`). Where the account's cloud access gives the Thread an
AWS role (`$MAKO_CLOUD_ACCESS/access.json` lists an `aws` target,
`MACHINE_CLOUD_ACCESS_ENV`), `d.credential({aws})` refuses, naming the role,
and never asks the device. A listed role awaiting refresh also prevents copying.
When the machine has a cloud access folder, the host requires a valid list
without an AWS target before asking for a profile. A missing, unreadable or
invalid file stops the request before it reaches the device. An empty list
allows the copy. On a machine with no cloud access folder configured, an
explicit copy still warns that Mako could not confirm the role.

A static AWS profile uses the requested lifetime. When AWS supplies an expiration,
the earlier of that time and the requested deadline wins, even for the last few
seconds. Invalid or expired dates prevent placement. A failed write or a copy
that expires while being written leaves the previous copy intact and removes
the new files. Disabling remote access or revoking a grant does not erase
an existing copy. Use `d.copies()` to list copies and `d.forget(name)` to
delete one as soon as the work is done, even if the device is offline.

Settings › Integrations (`cloud-access.tsx`, one account page on the
desktop, in a laptop's browser and, laid out for a finger, in a phone's or
iPad's Settings) keeps the account's cloud connections
(`contracts/cloud-access.ts`): the account is an OIDC issuer, and a cloud
(AWS, Google Cloud, Azure, Vault, or any OIDC service) trusts tokens whose
subject names the account (`account/<a>/*`; Azure's exactly, `account/<a>`).
A connection is every cloud Thread, Apex and Fin's unless narrowed to some
projects or Apexes; a Thread uses the narrowest that admits it. The host
reads, connects, changes, removes and tests them (`mako:cloud-access`,
`-connect`, `-save`, `-remove`, `-test`), keeping nothing; a browser reaches
the same routes through the gateway. The guided setup's trust policy,
commands and CloudFormation template are pure text from the issuer and the
connection's subjects (`src/lib/cloud-access-setup.ts`,
`test-cloud-access-setup.ts`); Google's `google.subject` is the token's
`sub_hash`, as Google caps it at 127 bytes. `scripts/cloud-access-ui-screenshots.mjs`
draws the page from the mock bridge. An environment that issues no
cloud logins (`issuer: null`, or a cloud without the route) says only that.

MCP uses top-level await and persistent lexical bindings; first-use documentation
comes from the worker, with `control.rewriteDocumentation()` after lost context.
CLI exec still takes an async body with `return`; keep shared handles in `state`.
MCP reset clears program state without closing owned targets or recordings. The worker's AsyncLocalStorage associates
calls with their executing cell; a timer from a finished cell cannot borrow a
new run. Ordinary script errors preserve state; timeout, cancellation and worker
faults reset it. Programs are trusted local JavaScript, not an OS sandbox.

Actions return small dispatch receipts, never implied task confirmation. Read
with `handle.observe()` and select structured nodes with `view.get({role,name})`
or `view.select(...)`. `handle.expect(...)` polls exact structured evidence
without replaying input. Duplicate observed matches fail; absence requires
complete coverage. Positive assertions describe the observed match and its
coverage, not global uniqueness. Truncated text cannot establish exact equality.
Returning a view emits compact lines once; `.nodes` exposes structured data and
`.diff(previous)` returns changes without carrying old refs. Images are explicit.

A page ref names the same DOM node across reads. A replacement that looks
identical gets a different ref. Navigation, including a same-document route
change, retires earlier refs and screenshot coordinates. A native ref lasts
for one window snapshot. Observe after claiming a tab, including a claim
after reconnect. A preview frame cannot authorize input.

The browser checks the lease and document again after a queue or live pointer
wait. A small script in an isolated world tracks composition, focus, route and
viewport changes without reading typed text. If the document cannot answer,
input waits for a fresh observation. The check cannot certify physical IME
state outside this renderer. Native input checks the host's Stop decision,
window and snapshot before dispatch. A configured host that stops answering
cannot grant input. A standalone session needs no host.

An SDK receipt identifies agent input and the selected device. The host
already associates each session with its acting Thread. Tab events distinguish
an agent dispatch from a person starting a picker. Watching a preview confers
no input rights. A later popup or a change observed in the page alone cannot
identify who caused it.

For optional evidence, use `await toggle.click({effects:true})` on a locator.
The same option works with `setValue`, `pressKey` and `selectOption`. It adds
one scoped read of at most two matches. The receipt's `effect` reports a
changed route or document, or the control's role and which states changed.
A value change is reported without the value. Unchanged means the sampled
states looked the same. Missing identity, an interrupted guard or ambiguous
evidence leaves the effect unavailable. Test the intended result separately
with `await toggle.expect({states:{checked:true}})`.

Unknown outcomes require observation and are never automatically replayed.
A caught control fault, the CLI error and the js report's error carry
`recovery.dispatch` for that call or failing step alone (`not-sent`, `sent`
or `unknown`) and `recovery.next` (`observe`, `screenshot`, `correct-request`,
`ask-user`, `use-different-tool` or `stop`). Earlier effects still count.
A rejection alone doesn't prove that nothing went out. A person's pause or
Stop ends control for this turn. When a failed js cell printed anything
(including first-call documentation) or the diagnostic exceeds 512 characters,
its first text block gives the outcome and next action from the report, with
counts of completed and uncertain effects when recorded. It always warns against
rerunning the cell, since an unsent step can follow one that ran even when the
report lists no effects. It quotes no printed text, arguments
or error messages. This keeps Stop and replay warnings visible even when the
transcript clips the reply or the host keeps a long text in a file. The original
output and diagnostic follow in their own blocks, in order.

A receipt with a focus change or a lost
window guard says the input went out and to observe the target. It stops
a batch with `step-interrupted` before an expectation can clear the guard.

`handle.steps([...], {allowDestructive?})` sends several inputs in one call,
so a short flow costs one turn without the agent writing its own checks
between them. Each step is sent once, in order, and finds its element fresh
by role and name, since a ref expires after the first input. A step's
`expect` is waited for before the next step is sent; the first change that
doesn't appear stops the rest with `step-unmet`, naming the step, what it
expected and what the target showed instead. A step that fails keeps its own
code and outcome, and an unknown one is never sent again. Before anything is
sent, every step and expectation is checked, and a press on a control named
for deleting, sending, paying, publishing or closing (or a command chord
that quits, closes, sends or deletes) is refused with `destructive-step`
unless the call passes `allowDestructive: true`. A click on a point can't be
judged by its name, so it must say `destructive` itself. The judgment is a
word list, so a step that only looks destructive can say `destructive:
false`; `packages/control/test/batch-steps.mjs` replays an unmet change, an
unknown outcome and the destructive refusals against a fake window.

Native background/foreground routing remains host-owned. Page leases,
generations and action-scoped focus emulation remain BrowserService-owned.
Raw driver/page access is explicit through `control.native`, `window.raw` or
`tab.raw/cdp`; raw calls retire unified refs. Basic help and browser-only
execution do not require native driver startup. Protocol/native schemas load
through help only when needed. Long outputs spill whole to artifacts.

A computer action resolves to the driver's data, not the MCP result: every
model measured lost a turn to `result.structuredContent.apps` before it
found the data, and a window state returned whole paid for the tree twice
through the text echo. A refused action throws with the driver's message,
so `try`/`catch` in a program is the branch. `get_window_state` omits the
application's menu bar (118 of 180 elements on a real app were the Apple
menu and its Recent Items; `include_menu_bar` restores them) and
`tree_markdown`; `list_windows` records carry `kind: document | helper |
unknown`, because Finder keeps nine untitled 30-pixel strips at layer 0
and every model asked to list its windows counted them at every size of
context (F11). `view(target)` reads a window as one line per element
(~13 tokens a line against ~65 as JSON: 12,006 tokens for a real window's
state, 838 as lines); `act(action, args)` performs one action and returns
the lines that appeared and disappeared, so a click and what it revealed
are one call and one turn; its receipt also names same-application windows
opened or closed by the action. While nothing has changed it re-reads on
evidence, not a fixed grid: the gap is a third of the time since dispatch
(25 to 200 ms), and the driver's answer wakes a read at once (on a Mac the
driver answers only once the application's accessibility notifications go
quiet). With neither `wait` nor a postcondition it stops a second after
dispatch if the window hasn't changed and has been read since the driver
answered; `fill` stops once the window has stayed the same for a second
without its text. It used to re-read every 250 ms for 2.5 s (`fill` every
150 ms for 1.5 s), so every action with no visible effect cost 2.8 s and a
change was seen up to 250 ms late. An explicit `wait` and a postcondition
are still watched to their deadline, so a caller that knows a transition is
slow (a WebKit page transition outlasted the old 400 ms settle) passes
`wait`. The receipt's `verification.ended` says what ended the watch
(`seen`, `quiet` or `wait`) and `verification.ms` when;
[local-control-act-settle.md](local-control-act-settle.md) has the
measurements and the risk. `expect` stops a chained program with the current
view in the error when the screen is not what it assumed. Every read is a
new driver snapshot and only its newest tokens are valid. `token(line)`
extracts one without hand-parsing it; never remap an older token by role or
label because duplicate or reordered controls can silently change its target.

Output is never cut. A returned or logged value at or past
`INLINE_TEXT_BUDGET` (40 KB, about 10 K tokens; it was 200 KB, and the
same task then cost 306 K prompt tokens against 18 K), a run's inline text
past `INLINE_TOTAL_BUDGET`, and every image after the `INLINE_IMAGE_COUNT`th
are written whole under the task's artifact directory
(`MAKO_CONTROL_ARTIFACTS` or the temp directory, keyed by `MAKO_TASK_ID`)
and the result carries a receipt with the path, size, hash and an outline
of the value's shape; `artifacts.save(name, value)` lets a program keep
something on purpose. What a program returns crosses the port as JSON: an
object with an `undefined` member once failed the host's message schema as
"invalid message" and lost the run, so the worker round-trips every output
and names a value JSON cannot carry. `test-browser-runtime.ts`,
`test-browser-tools.ts` and `test-computer-tools.ts` cover the surface,
the spill, the receipts and the preflight checks inside programs.

The driver is started behind the user's window. `cua-embedded.ts` once
spawned the executable directly and the driver was the frontmost
application for a fifth of a second every time a host started it (sampled
at 60 ms: `Mako` → `cua-driver` → `Mako`), which is the focus theft the
whole feature was blamed for. The bundle is now launched the way the
driver's own CLI launches it, `/usr/bin/open -g -n -a CuaDriver.app --args
serve …`; `open` owns no child, so the daemon's pid is discovered from its
command line once the socket answers, recorded in
`runtime/provider-children.json` (`trackProviderPid`) for the next host to
reap, and signalled by pid on stop. An executable outside a bundle (a
fixture script) is still spawned directly. `test-local-control-e2e.mjs`
samples the frontmost pid continuously from before the driver starts and
fails if the daemon's pid is ever seen.

Keyboard input to a backgrounded Electron or Chromium renderer does not
land. Measured 2026-09-14 with `scripts/test-local-control-e2e.mjs`
against an Electron fixture behind the user's window: a pid-posted click
lands and `set_value` through accessibility writes the field, but
`hotkey`, `press_key` and `type_text` posted to the pid are dropped with
`escalation.reason: "delivery_failed"` and the renderer's value does not
move. The wrapper marks that result `mako_routes.status: "not-delivered"`
and names the routes that work (`set_value`, `invoke_menu`); a combo the
driver merely could not read back is `unverifiable`. `invoke_menu`
activates a menu item by fronting the app for the activation and restoring
the previous frontmost app itself, so it needs a menu bar (the fixture's
`MAKO_FIXTURE_POLICY=regular`) and is refused without one. The ladder in
`BACKGROUND_INPUT_LADDER` and the server instructions say this in order;
`delivery_mode: "foreground"` is the only keyboard route into a renderer and
is refused while the window is not frontmost.

Nothing fronts the user's application unless the call says so.
`invoke_menu`, `bring_to_front` and `delivery_mode: "foreground"` are
refused before dispatch without `foreground: true`; a call that took the
screen reports `fronted: {ms, pid}` and `status.frontingEvents` counts
them, and the driver's own nudges towards the foreground
(`escalation.target: "foreground"`) are stripped from every result so a
model is never talked into stealing focus. A background Cmd chord is
refused before it is posted (an application that is not frontmost does
not dispatch menu key equivalents; `force: true` posts it anyway), and a
shift chord the driver could not read back is `unverifiable`, never
`not-delivered`. The semantic keyboard is `fill(token, text)` (the
accessibility value write, read back until the line shows the text),
`submit(token)` (the control's confirm action, else its press) and
`routes(target)` (the verdict of every input route for a window before a
round trip is spent on a refusal); `computer.script({language, source})`
runs AppleScript or JXA and `computer.shell({command})` a command, both
spilling long output like any result. An Electron or Chromium app gets a
page route: `launch_app({bundle_id, page_route: true})` starts it in the
background with a private DevTools port and registers it as browser
`app:<bundle_id>`, and the `browser` object is available inside every
computer program, so keyboard, pointer and DOM reads that never touch
focus reach the one kind of window the pid keyboard cannot.
After Mako sends the launch, window discovery or browser attachment can
still fail. The app may already be running. Control reports an unknown
launch outcome and blocks a repeat launch. Observe the exact window and
use its handle for further input.

Recordings draw their own pointer, click ripples and key hints, and cut dead time; the live view of a watched tab
draws the same pointer with the same motion, and input waits for it to arrive while someone watches:
[how a recording looks](local-control-recording-look.md) gives the motion, the rules and why.

On a Mac, a recording's frames and a tab's live video are encoded by the video helper (`native/video-macos/main.swift`,
VideoToolbox on the media engine), which holds no more memory than the few pictures it is working on. Its memory
used to grow with every byte it was sent, to 2.3–3.6 GB in a 25 s recording, because the thread reading its input had
no autorelease pool to free what it read; a 60 s 1080p60 recording now peaks at 62 MB. Reading, drawing and encoding
overlap on three queues, so a picture is taken while the one before it is encoded and the encoder's own time no longer
holds the next picture back. Live video's first frame waited 0.3–1 s for VideoToolbox to make
the process's first low-latency session; the helper now starts that session, and an ordinary hardware one that encodes
until it's ready, as soon as it knows the size. [The streaming notes](local-control-streaming.md#december-10-the-mac-helpers-memory-its-pipeline-and-its-first-frame)
have the measurements.

A browser recording's pictures are composed by the video helper, not drawn on the host. The host hands the helper the
screencast JPEG as it came, registers each sprite (the pointer in a pose, a ripple's phase, a key hint) once, and per
picture sends only the canvas, the window and where each sprite goes: a few dozen bytes. The helper decodes the JPEG
(VideoToolbox on a Mac, libjpeg-turbo on Linux), scales it with a C port of the libvips resize sharp uses, blends the
sprites and encodes. The pointer still has one source: the host rasterizes every sprite with the same code and motion
as before (`recording-render.ts`, `pointer-art.ts`), and the helper never draws, eases or moves anything, so a
recording looks as it did. A helper that can't compose (Windows, an older build) says so to `mako-video features` and
gets pictures rendered on the host as before; so does a picture sharp would decode at a fraction of its size, and a
picture made smaller where the helper doesn't say it reduces exactly (`"reduce"`, on any architecture but arm64 and x86-64). At
1080p60 the host went from 0.63–0.65 cores to 0.16–0.17 on a Mac.
[The streaming notes](local-control-streaming.md#december-11-recordings-composed-in-the-video-helper) have the
measurements and the frame-by-frame comparison with the host's drawing.

A finished recording's receipt, and a stopped `simulator_record`, carry `trim`: one sentence on cutting a clip
cheaply (`recordingTrimGuidance`). Agents cut with `ffmpeg -ss A -to B -i rec.mp4 out.mp4`, which re-encodes with
libx264: 24 s of CPU and 3.4 GB for a 10 s 4K clip, against 0.9 s and 0.8 GB with `h264_videotoolbox` and 0.05 s and
38 MB with `-c copy`. A stream copy keeps the video from the key frame before A, so the receipt says how far before A
that can be, read from the finished file's index (`mp4KeyFrameGap`). Browser, Mac and Windows recordings ask for a key
frame every second of pictures, about 1–2.6 s apart on a quiet screen. A Linux desktop's recording through the helper
keeps one key frame: at OpenH264's fixed quantizer, a key frame each second made a 20 s 1080p typing recording 14 times
larger (0.37 to 5.2 MB) and a busy one 2.5 times, at the same CPU, so it stays as it is and its receipt's gap is the
recording's length.

While someone watches, an agent's pointer input in an app's window waits for Mako's own pointer to glide there
(280–650 ms), drawn over the window on the person's screen by a click-through, content-protected overlay from the
desktop app and over the window's picture in the desk's preview card. The screen shows it only where the person can
see the input land; nobody watching, nothing waits. [How a recording looks](local-control-recording-look.md#the-live-pointer-in-an-apps-window)
has the gate, the overlay and their costs. The driver's own agent cursor stays quiet, below.

While an agent sends input to an app on the person's own screen, the desktop app draws a soft glow around that window
and a small bar under it, "Mako is using this window" with Stop. The person's own keyboard, mouse or trackpad in that
window, a key while its app is in front, or Escape anywhere pauses the Thread's computer use at once: its next input is
refused before the driver hears it as `person-paused`, a decision of the person's and never a failure, and it resumes
with Resume on the bar or their next message. Stop ends it for the rest of the turn. Mako's own synthesized input
never pauses it. [Who drives a window](local-control-drive.md) has the input watch, the host's gate and the words an
agent reads.

A native screenshot's view token holds where its window was. A coordinate action with it is refused before any input,
as `window-changed`, once the window moved, was resized, left the screen or got a sheet or dialog of its app over it;
the refusal says what changed and to take a new screenshot. Raw `get_window_state` screenshots return the same token,
and actions without one go as before ([the API page](local-control-api.md) has the rules and their cost).

The driver's agent cursor is quieted per session. It glides an overlay
along a Dubins path to every new target and awaits the arrival before
acting, and `set_agent_cursor_enabled(false)` hides the overlay without
stopping the awaited glide; measured 2026-09-14 on driver 0.28.0 against
Cocoa and Electron fixtures, every `click` or `set_value` on an element
other than the last one took 2.5 s and a repeat on the same element 0.1–1.1
s, `move_cursor` alone 1.5–2.5 s by distance. `glide_duration_ms: 1` (`0`
is the physics default) ends the glide at once: 20 ms per move, 1.1 s per
action, the composed `fill` + `act` 2.5 s instead of 4.2–5.1 s. The host
sets `set_agent_cursor_motion({glide_duration_ms: 1, dwell_after_click_ms:
0})` and hides the overlay before the first call that names a session and
again after `start_session`, which resets it; the embedded daemon also starts
with `--no-overlay`, so no overlay process activation or animation reaches the
user. The second that remains is the driver's `WindowChangeDetector`, a
one-second poll for a new window after every action whose private skip argument
ingress strips from MCP calls; `act` overlaps its first read with it. Driver
0.28.0/0.28.1 exposes no MCP or CLI duration control. Upstream's Rust
`Snapshot::detect_with` can take one, but action tools call the fixed
`detect_async()` path; test an upstreamable public duration without shortening
focus-steal protection silently before considering a second native AX lane.
Mako's embedded daemon runs
with `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`: the driver posts every tool call
to PostHog by default. `test-computer-tools.ts`
checks the two cursor calls and their order; the e2e's `fill-and-verify`
times a `set_value` and a `click` on two elements under 2 s each.

`scripts/benchmark-control-agents.ts` gives hosted models a shell and the task's
CLI, measuring turns, tokens, wall time, exact fixture outcomes and foreground
changes. Its internal driver executor only administers fixtures. Fresh provider
acceptance covers the actual launch environment and command discovery.

`control-session.ts` wraps the native driver (`cua-driver`, an external
install under `/Applications/CuaDriver.app`) and repairs what the driver gets
wrong for agents. The driver refuses an output path whose deepest existing
parent is a symlink (`/tmp` on macOS), so `computer-paths.ts` realpaths that
ancestor first. A driver session dies with the transport lease that created
it and cannot be revived from another, so the wrapper mints a per-connection
id (`mako-<task>-<nonce>`); never reuse a fixed id across reconnects. The wrapper
remembers which pid and window produced each snapshot so an `element_token`
alone is enough. Tokens are strictly snapshot-bound: every read invalidates
the session's older tokens for that window, and they are never remapped by role or
label; `fill` returns the exact newest `view` for the next action. The wrapper
defaults `max_elements` to 300 and drops `tree_markdown`
because Electron trees otherwise exceed a provider's tool-result limit, and
reads a `screenshot_out_file` capture back for the preview. Rust schemas carry
`uint32`/`double` formats that every MCP client warns about; `driver-schema.ts`
rewrites them into ranges before compiling and before republishing.
`VERIFIED_CUA_DRIVER_VERSION` in `cua-driver-version.ts` is the release whose
embedded contract was checked end to end; Settings offers the driver's own
`update --apply`, which stops running daemons, so the host restarts the embedded
driver afterwards and tasks get a new session on their next call. The driver
cannot scroll Electron windows in the background and foreground input contends
with the user, so the desk itself is reached through the browser tools instead.

On a person's Linux desktop (`linuxDesktop()` in `@mako/control-runtime/desktop`:
a session they logged into, whose `XDG_SESSION_TYPE` is x11 or wayland, with
its display; or `MAKO_DESKTOP_CONTROL=1` for a session no login manager
started; never with `MAKO_SCREENLESS=1`) the host starts the same embedded driver
(`cua-embedded.ts`, with `CUA_DRIVER_RS_ENABLE_WAYLAND=1` on Wayland) and grants
task sessions as on a Mac. A display alone is no desktop: a CI job under
`xvfb-run`, a container's Xvfb or a cloud machine's host starts no driver, and
its computer control stays the standalone runtime's. The exception is a cloud
machine's desktop. Its machine agent starts Xvfb, JWM and a session bus:
- at its agents' first computer use, when the session has no driver yet;
- or as it boots, for a Thread made with `desktop: true` (`CloudPlacement.desktop`).

At first use the session asks the host (`ControlSessions`' `wantNative`). The
host asks its agent (`desktop-start`, machine-agent protocol 15), which reads
the Thread's Desktop switch from the gateway. The host then takes `DISPLAY` and
`MAKO_DESKTOP_CONTROL=1` in place, with no restart, and grants the driver. The
agent's call waits for that, and its output's first line says a desktop started.
If the switch is off, if the machine's agent is older, or if the image has no
desktop, the call is refused with one line saying why (`DESKTOP_OFF` names the
switch on the Cloud chip).

That host drives the desktop as above, and it stays an absent machine with nobody
at it (`probeMachine`). Its own Chromium runs headed on that display from its
next launch, its pages never throttled, so the browser and the apps an agent
drives are one picture. Its preview shows the whole display through the video
helper. The host image carries the driver (`runtime/host/Dockerfile`'s `driver`
stage); a machine whose agents never use the computer runs no display. Without
the desktop app,
a window's live video is the video helper's: XComposite on X11, and on Wayland
the monitor the person shares through the ScreenCast portal and PipeWire, asked
once and restored from `~/.local/state/mako/portal-monitor.token` (on wlroots,
whose portal sends nothing until the screen changes, a still screen's first
frame is the Screenshot portal's). Recordings on a Linux desktop are Mako's own
too (`NativeRecordings.startHelper`): the same capture into the recording's
MP4. A window by its X id gets its pointer from the driver's action journal,
drawn in by the helper's `composite` mode (OpenH264 decodes the recording); a
shared monitor is recorded with the screen's own pointer in the picture. No
Linux video goes through FFmpeg, in Mako or in the driver's Linux build. The machine browser is never saved as a
desktop person's browser. On KDE the driver asks KWin itself, with nothing
installed: a script per request for windows and exact activation, and KWin's
own window capture. What KDE and GNOME ask of the person is never taken
silently (`desktop-grants.ts`): Settings › Computer use offers "Allow window
capture" (KWin's desktop entry for the driver) and "Install helper" (GNOME's
Shell extension, running from the next login), each with its removal, through
`mako:computer-permissions-request` and `-revoke`; a refusal for want of one
names that action to the agent. `scripts/linux-control/run-desktop.sh`
proves X11, Sway, GNOME and KDE Plasma 5.27 and 6.7 with no FFmpeg installed;
its README holds the coverage per compositor and what each needs.

Browser actions publish input-mode JSON Schemas (defaults optional, every
field described, `$defs` kept) through `help`. Input is real:
click sends its move, press and release together, as Playwright and Puppeteer do, since Chromium answers a move
only at its next frame; each event still leaves only after the one before it, so an input gate (the live view's
pointer) that holds events cannot reorder them. A press that left gets exactly one release, on its own budget; type
checks editability and can clear and submit; press covers the keys insertText
cannot. An attached Electron/Chromium route names one verified application
generation as `app:<bundle>:<pid>:<nonce>`; a live id is never replaced,
`detach` closes only that connection, and route cleanup never terminates the
application. Observations carry element states, viewport scroll context, paging
(`offset`/`nextOffset`) and short per-observation refs. The navigation waiter
marks its event boundary before dispatching `Page.navigate`: the reply and the
new document's lifecycle events can share one frame. Wheel scrolls settle on the
compositor, so the page listens for the scroll before the wheel is sent and the position is read on its `scrollend`,
at once when nothing under the pointer can move that way, or after 250 ms. A malformed
frame is dropped, never allowed to close the shared socket. An open JavaScript
dialog blocks every action on its tab except `dialog`, `events`, `release` and
`close`; a per-tab `auto` policy answers dialogs as they open and records the
answer as a `mako.dialogAutoHandled` event through the connection's cursor
sequence. Downloads use `Page.setDownloadBehavior` so they work over the
extension transport, which has no `Browser` domain; the desk browser maps
`Page.printToPDF` onto Electron's own printer because its debugger lacks it.
Cookie listings omit values unless `includeValues` is set. `wait` for a selector or text watches the page's DOM
mutations in arms of at most a second, each shorter than the request timeout; url, title and `networkIdle` poll from
the session, and `networkIdle` counts
requests from `Network` events, so only network events the tab really emits
belong in a fixture that tests it.
An unchanged semantic observation refreshes its refs to the newest backend
node ids. If the exact target disappears after an action dispatch, the outcome
is `target-closed`/`unknown`; no other tab is selected and nothing is retried.

A screenshot gives at most one image pixel per CSS pixel (fewer under `maxSide` or the 16-megapixel budget), in the
format asked for, with the device pixel ratio and a clip in CSS pixels beside it. An area inside the view is taken
from an unclipped capture of the whole view, never a CDP clip, because a clip resizes Chromium's capture surface:
a screencast someone is watching gets frames of the clip's size, and a visible window would show them too. When the
caller wants a JPEG of the whole view and the view is already at one pixel per CSS pixel (a device pixel ratio of
1 and no classic scrollbar to leave out), Chromium encodes that JPEG at the requested quality and nothing else
touches it. Every other shot (a PNG, a region or element, a resize for a higher ratio or `maxSide`, a scrollbar
crop) starts from a lossless PNG of the view that sharp crops, resizes and encodes. The direct JPEG is checked
against the crop and resize the sharp path would make and is taken again losslessly if either would change it, so
both paths return the same format, size and fields. Skipping the PNG saved about 11 ms of a 48 ms screenshot at
the median on a Mac (`scripts/bench-control-actions.ts`, headless Chrome at a ratio of 1). Chromium and sharp both
encode with libjpeg-turbo, and the two JPEGs decoded to identical pixels. A Linux page that scrolls has a 15 px
classic scrollbar and keeps the PNG path: cropping a JPEG from Chromium measured 3 ms slower than the PNG path in a
2-CPU container and lost 2 dB. A higher ratio also keeps the PNG path, since only a clip would let Chromium do the
resize. The page metrics and the window's size and ratio are read concurrently before the capture.

A Chromium that Mako starts on a profile of its own never reaches the operating
system's keychain. This covers the machine's browser, a cloud worker's, the
artifact poster's, and every test and benchmark browser.
`ownProfileChromiumFlags` (`@mako/control-runtime/chromium-flags`) gives it
`--use-mock-keychain` on macOS and `--password-store=basic` on Linux. Without
those flags, Chromium asks the login keychain for its "Chromium Safe Storage"
key and the person sees a dialog for it. Its navigations can also stall until
someone answers. A person's own browser on their own profile never gets these
flags, because its cookies are encrypted with their real key.

The dialog does more harm than the one browser it stalls. While it is open,
other programs' reads of the login keychain wait behind it, and agents' coding
tools keep their sign-ins there. On 2026-12-11 a benchmark started Chrome for
Testing by hand, without the flags, and its dialog stayed open for over an hour.
Fins failed as signed out, Threads hung while starting, and Mako had to be
restarted. So the flags are a rule, not a habit: every launch takes them from
`ownProfileChromiumFlags`, directly or through `HEADLESS_CHROME_ARGS`
(`scripts/lib/headless-chrome.ts`), and never copies the flag by hand.
`scripts/check-chromium-launch-flags.mjs` runs in `npm run lint`. It fails any
array of launch arguments that holds `--remote-debugging-port`,
`--remote-debugging-pipe`, `--user-data-dir=` or `--headless=` without them. It
also fails a Playwright launch with `ignoreDefaultArgs`, which drops the
no-keychain flags Playwright otherwise adds itself. The few launches that rightly
go without the flags are listed in the check, each with its reason: the person's
own application, Mako itself, and Windows-only scripts. A scratch script outside
the repository isn't checked, so it imports the same function.

External browsers are capability-discovered Chromium profiles, not a product
allowlist: `browser-extension-setup.ts` recognizes bounded user-data roots from
their standard `Local State` browser/profile records, so branded forks use the
same extension transport. `open` defaults to a background, task-lifetime target;
`disposition: "window"` creates a separate window and
`lifetime: "persistent"` is the explicit opt-out. A released temporary target
keeps its owner, takeover transfers that owner, and task-session cleanup closes
owned tabs and windows without disconnecting the shared browser.
`context: "isolated"` uses `Target.createBrowserContext` only on direct CDP,
is always task-lifetime, and is disposed as one unit; extension transports
refuse it because their debugger API has no browser-context capability.

The browser with id `mako` (`desk-browser.ts`) is Mako itself: hidden 1600×1000
windows of the desk exposed as page targets over a private loopback bridge,
capped at four, reaped after five idle minutes, never counted as a client that
keeps a profile host alive, and navigating only to the exact desk document
(`deskUrlPolicy` in `packages/host/src/control/desk-policy.ts`). Each such window costs about 400 MB, most of it the
GPU process's picture of it, so a window every agent has detached from goes to
the next agent that opens one: it loads a fresh desk under a preview of its own
and comes under a new target id, so the agent that left can't reach the next
one's window through its old id. It exists so an agent can inspect or capture Mako
without touching the window the user is in. Scripts run there inside the
trusted renderer with its host bridge; it is a convenience for the user's own
agents, not an isolation boundary, which is why the URL policy is exact.
A web launcher publishes its exact Vite URL through
`dev-renderer-registration.ts`; the matching host publishes its private
endpoint through `desk-browser-registration.ts`, and another host discovers it as a distinct
`mako-dev-<checkout>` desk carrying the exact origin and source root. Its
hidden windows still belong to the development host—an installed host never
loads Vite under its own preload. The host has no Electron of its own: the
desktop attached over `/desktop` makes them, or, with none attached, the agent
views app the host starts (`agent-views.ts`), a hidden Electron client with no
Dock icon that leaves with its host. Renderer registrations are launcher-owned and
survive a host runtime-directory replacement; concurrent launchers fall back
to the newest one still alive. `test-desk-browser.ts` covers local and cross-host
bridges with in-memory pages, `test:desk-browser-electron` drives a real
hidden window relayed over `/desktop`, and `test-fixture-desk.mjs` covers the
agent views app end to end.

A person points Mako at an element in a web page with the element picker
(`mako:element-pick-*`, `packages/host/src/control/element-picks.ts`). Mako
shows no web pages, so the pick runs in a tab the control runtime reaches:
`BrowserService.borrow` rides an agent's binding when one holds the tab (the
extension allows one debugger per tab; the agent's refs and view token are
untouched and only its input is refused until the pick ends) or claims the
tab and releases it after. `startElementPick` fronts the tab (the person
asked), draws the overlay from `@mako/control/browser`'s page functions in an
isolated world, reads React's component and owner stack through a main-world
probe that answers on two per-pick events, resolves the source through the
page's own source map within two seconds, and crops through the screenshot
path that never clips a live screencast. The overlay removes itself 45 s
after its host stops polling. Its comment field takes the focus, which moves
the page's selection onto the overlay, so the overlay keeps the page's
selection as it was and puts it back as it leaves: a caret left behind costs
Chrome a walk over the page on its next frame, over 13 s on a page of 20,001
empty elements on a loaded Linux machine. `scripts/test-element-pick.ts` drives a React 19
page on Vite's dev server in headless Chromium.

A pick from the inspector names the preview binding the person saw. Its
opaque ID changes with the tab, owner, connection or lease. A changed
preview ends the pick, even if a new tab has the same title. The host
checks the binding again before the desk adds chips and before a shortcut
send, since the desk can still show the last frame. The browser lease
stays on the host. A pick from the chooser names its own tab directly.

Each selected node keeps its original slot through description, source
lookup and cropping. A detached or changed node is skipped, as are form
fields, editable areas and elements marked `data-private`. The page
address on the chip omits credentials, query and fragment. Mako never
looks up a replacement by selector.

A crop stays inside the selected element. Before and after capture, the
picker checks its bounds against fields and private markers in the page
and open shadow roots, including overlays that ignore pointer events.
The crop and frozen review both measure private text separately because
it can extend past its parent or render when the parent has no box.
They visit each open shadow tree before the host’s light children so a
private slot also hides the text and elements it displays. A chip checks
its own subtree and follows slots and shadow hosts back to the document.
If that path exceeds 256 nodes, or a slot pulls in content the chip cannot
check, the picker skips the chip. Reassigning a slot invalidates a selection
that depends on it and any crop or frozen review in progress.
The picker leaves out the image if a field intersects, the bounds move, the
scan exceeds 20,000 elements and text nodes combined, 256 open shadow roots
or 256 field boxes, or capture fails. An incomplete pick keeps the remaining chips, images and comment
in order as a draft for review. The send shortcut requires every image.

These checks cannot rule out unmarked sensitive text, content in embedded
frames or closed shadow roots, or changes between the two checks. Review
the markup and images before sharing them.

Changing the draft or Thread cancels the pick. The send shortcut belongs
to the draft that accepted every chip. A later edit, a different target,
a routed message, a queue edit or a plan decision leaves sending to the
person. A cancelled or superseded pick cannot add chips on a late reply.

**Freeze & annotate** in the tab chooser, or **Freeze and annotate** in a
browser preview, takes one picture of the visible page. The page keeps
running. The desk marks elements by their rectangles in that picture.
Click to pin an element, drag a region, or use the arrow keys to choose
an element and Enter to pin it. R starts a region. Move it with arrows
and resize it with Shift and arrows. Write a note for each pin. Select
its number to edit it, or remove it to renumber the remaining notes.

Review shows each PNG and its note, tag, position in the original page
and size in CSS pixels. The message pairs these through numbered element
chips and identifies the frozen viewport size. It contains no page URL,
markup, styles or whole frame. The built-in capture supplies the tag and
bounds. If the frozen target also carries a role, component, simple selector
or relative source location, the person can preview and include those
details for that pin. Regions carry none. The desk never looks the element
up again on the live page. Pins use at most 60% of the
frame in total, up to ten per review. A draft with content accepts pins
for later sending. An empty draft can also send the reviewed pins once.
Edit pin notes changes a staged pin. While a message is waiting for its
receipt, editing a pin puts just its new revision in the next draft. A
refusal keeps the original message available alongside newer edits.
Escape or Cancel discards the review. It expires after ten minutes.
Connecting to the tab and capturing the picture have separate deadlines
of 15 and 12 seconds. Once the picture is ready, each source check has
three seconds to answer within the remaining review time.

The host checks the original document and preview before capture returns,
on review, on acceptance and again before a direct send. A page that
changes during capture needs a fresh freeze. A later edit, scroll, zoom,
resize or change of tracked bounds requires confirmation to use the
original picture. Navigation to another document, losing the tab or a
preview switch prevents delivery from the editor. A late change during
staging leaves the chips for review in the original draft. Mako never
looks up a replacement element or takes another picture to send.

The host masks form fields, editable and private areas, embedded frames,
canvas, video, embedded objects and opaque custom elements before the
desk receives the picture. It scans open shadow roots and refuses crops
touching a mask. It stops at 20,000 elements and text nodes combined,
256 open shadow roots, 512 protected nodes, 1,200
element targets and 1,600 pixels on the picture’s long side. A page
that exceeds the privacy scan budget or uses pinch zoom cannot be frozen.
The host keeps the source check, the desk holds the masked image and only
accepted crops enter attachment staging. Check the crops before sharing.
Unmarked text, closed shadow roots on ordinary elements, visual overflow
and changes between checks can escape detection.

An Appshot (a window's picture and its outline, attached from the + menu or
the Appshot shortcut) is a Mako control read, not a system of its own. The
outline is `@mako/control/computer/outline`, a sibling of the view
projection over the same element schema, role names and menu-bar rule; the
capture is `captureAppshot` in `@mako/control-runtime` (`native-appshot.ts`):
picture and tree read side by side, no window list for a known target.
`packages/host/src/control/appshots.ts` only adds the desktop's thumbnails
and icons to a lease on the driver broker; agents take the same capture with
`window.appshot()` and `mako-control appshot`. A new driver daemon's first
window picture costs about 3.6 s, so the broker warms each daemon once
(`warmAppshots`, a 16-pixel picture of Mako's own window, skipped without
Screen Recording) as it connects, and again when the chooser opens or the
shortcut is turned on if that was skipped. `packages/control/test/outline.mjs`
covers the projection and `scripts/test-appshot-live.mjs` a real capture, the
SDK and the CLI.

An Appshot in a sent prompt opens where the reader pressed its chip. The
preview stays there while a late picture or reply moves the transcript,
so the reader can still turn on the element outlines. Escape gives focus
back to the chip without scrolling to it. Opening the preview leaves the
transcript free to follow the answer or keep the reader's place.

One process talks to the driver daemon: the host's `DriverBroker`
(`packages/control-runtime/src/driver-broker.ts`). It speaks the daemon's
own line protocol (`driver-daemon.ts`); no `cua-driver mcp` proxy runs. Each
consumer holds a lease, a transport identity at the daemon, so its sessions,
cursor, recordings and screenshot frames are its own and end with it: the
person's Appshots in process, and each task's session from its worker over
the broker's private socket with the grant `ControlSessions` gives it
(`connectBrokeredDriver`); a worker never sees the daemon's socket. Issuing a
grant starts the daemon in the background so startup can overlap the
worker's own initialization. Cancelling a cold call while it waits for a lease or a
broker connection leaves the lease available for later calls and sends no
action. The broker also checks for cancellation before writing to the daemon.
Once the worker sends an action, cancellation without a confirmed result
leaves its outcome unknown. Observe before acting again. Calls go on
connections of their own: one proxy read one call at a time, and a
quick read waited 3.1 s behind a 3 s `verify_state` on the same connection.
A task's calls stay in order; the Appshots lease lets its reads overlap.
Element snapshots are each lease's own: Mako's driver (+25,
`vendor/cua-driver/0003-transport-scoped-snapshots.patch`) keys them by
retained transport and says so in `metadata.snapshot_scope`, so an Appshot's
or another task's tree read never retires a task's tokens, and a lease's
snapshots go when it closes. Caps (8 per app and 32 per lease, 262,144
elements across leases) bound the daemon's memory; an evicted snapshot's
tokens are refused as stale, never resolved. The broker reads the daemon's metadata once per
daemon: a `contract_version` other than 0.8.x is refused before any call, and
a daemon without `snapshot_scope` (one snapshot per window for everyone) gets
the old guard, where the broker tells the task whose read replaced its
snapshot (`onSuperseded`) and its refs are refused before dispatch. The
readout says which. A daemon that dies is reconnected once for everyone and
warmed once.
`npm run control:driver` prints the broker's readout from a running host
(`mako:computer-driver-connections`): the daemon, each lease, calls in
flight, the last calls' timings and the processes on the driver's side,
never their contents. `packages/control-runtime/test/driver-broker.mjs`
covers it against a fake daemon, `scripts/benchmark-control-driver.mjs`
measures the topology.

### Opting a local Control session into Mako CU

Only a trusted host in the same process can call `broker.grantCu(task, grant)`
and pass the returned lease to `createControlSession(lease, task, undefined,
{ previewEnvironment })`. Close the session and call `broker.revoke(task)`
at task teardown. The broker reserves the task and window until revocation,
including after worker loss. There is no setting, environment switch, CLI
argument or remote grant for this backend. The installed host continues to
use its existing driver. No cross-build wire changes.

The only accepted host grant has `scope: "synthetic"`. The trusted launcher
must pin a synthetic adapter with no desktop access. There is no native
scope. OPEN_EXACT_V1 checks a window identifier, but the Linux adapter can
independently resolve an AT-SPI object by PID and title. It cannot prove
that this object belongs to the approved XID or that its lifetime still
matches at the final accessibility call. General reads and actions stay
unavailable until the adapter proves both at each read and dispatch, including
through duplicate titles and window replacement. Never label a native adapter
as synthetic. The host supplies both the pin and scope independently of the
worker reply.

The [synthetic ownership fixture](cu-synthetic-ownership.md) adds a shared
approval ledger and per-window lock across host processes. Before granting
ownership, a supervisor must confirm that no prior worker can still act.
A released lock alone cannot establish that a worker stopped.

The host supplies all of the following for an isolated fixture.

- `target` identifies an approved local window by PID, exact title, positive
  safe-integer window ID, process birth ticks and a window lifetime marker.
  The last two are nonzero unsigned 64-bit bigints. The adapter must prove
  identity continuously, refuse duplicates and replacements, and exclude
  secret values. A title and PID alone never suffice.
- `launchPinnedWorker()` must launch a fresh, independently pinned worker
  and matching adapter from private verified storage with private pipes,
  no inherited loader settings and no request-controlled arguments. Control
  accepts a child process only. It cannot attest the child. Use an approved
  synthetic build supporting OPEN_EXACT_V1 (command 8, flags zero). Never
  derive a pin from a package sent by a task.
- `active(task, target, action?)` synchronously checks approval, exclusive
  device ownership, continued target identity and pause or stop state.
  It must stay true for a valid operation through receipt. Revoke on loss.
  This authority spans brokers and processes. A broker's local reservation
  alone cannot prove ownership.
- Omit `input` for read-only use. Input also requires the host drive gate,
  `input.action` with a unique button name and a label with distinct
  before and after values, and `input.consume()` that atomically records this
  approval as spent in durable storage. Return true only on confirmed commit.
  Keep the operation unresolved across crashes until independently reconciled.
  No platform distribution, authority or durable approval store is provisioned
  here. Leave the route disabled wherever any required guarantee is missing.

Use `observe` on the exact window and `dispatch` an `activate` with the
returned ref, or raw `get_window_state` and `click` with its element token.
Supply the exact PID and window ID on every raw call. Control checks the
target and a fresh random token before asking the drive gate. Neither tokens
nor SDK aliases carry over between leases. The lease retains the original
host callbacks and invokes them with an undefined receiver. Supply strict
functions that close over fixed synthetic fixture configuration. Keep live
approval, pause and ownership state separate so the original callbacks see
revocation without reading a mutable grant or input object. Never pass methods
already bound to mutable configuration.
The tree is flat and bounded to 1 MiB. A read replaces the previous generation.
Only the approved button can receive a token. Only one press can be consumed.
The worker checks the generation and both predicates, sends an accessibility
press and verifies the changed label. The standard dispatch receipt keeps
its existing SDK verification field. The raw success reports `verified: 1`.
A cancellation before writing RUN sends no press. Anything short of a valid
verified receipt after that boundary is unknown. The session retires the
worker and never retries or falls back. A reply must contain exactly one
frame. Extra buffered data retires the worker. Cancellation and timeout close
the private pipes and settle the call even if another process holds stdout
open. No foreground input, global events,
capture, discovery, shell routing or arbitrary predicates are offered by
this backend. Control programs remain trusted code, outside any OS sandbox.

The ordinary Control runtime tests include the cold denial paths. For an
isolated end-to-end test, set `CU_SOURCE` to the exact-binding worker sources
with the synthetic `MD_FAKE_EXACT` adapter, use a private scratch folder and
an assigned free `MAKO_THREAD_PORT`. Run from the Mako root with Node 24 and
Clang. The adapter wrapper audits sends and can deliberately lose a receipt.
Never substitute a native adapter.

```sh
set -eu
out=$(mktemp -d "${MAKO_THREAD_SCRATCH_DIR:?}/cu-XXXXXX")
trap 'rm -rf "$out"' EXIT
sh "${CU_SOURCE:?}/engine/build.sh" "$out" release --with-fake
case "$(uname -s)" in
  Darwin) mode=-dynamiclib ;;
  Linux) mode=-shared ;;
  *) exit 2 ;;
esac
clang -std=c11 -Wall -Wextra -Werror -O3 "$mode" -fPIC -DMD_FAKE_EXACT \
  -I"$CU_SOURCE/engine" packages/control-runtime/test/cu-local-fake.c -o "$out/md_local.so"
npm run build -w @mako/control-runtime
node packages/control-runtime/test/cu-local.mjs "$out"
```

The 30 timing samples cover fresh worker startup through Control observation
and a verified press, including the loopback drive checks. They exclude
packaging, inference and desktop work. Compare only successful tasks with
matched independent verification. The comparable CUA release for this study
is `0.86.1-nightly.20261225.51723782266`.

### Testing the Mako CU v1 worker without a desktop

The optional benchmark uses a private test daemon behind the real driver broker.
A Control session calls `get_window_state` and `type_text` on one synthetic window.
The test daemon translates those calls into TREE and a single RUN on the C++ worker's
private pipes. A read supplies a single-use 64-bit generation. The worker checks the
fake adapter's send count before and after the action. Only a verified increment
counts. An uncertain result closes admission to the binding.

Use Node 24 and Clang on macOS or Linux. Set `CU_SOURCE` to a trusted Mako CU
source checkout at `f9ba8a76639e4ddc5efb17778b07a8a7b840b18c`. Use a short,
absolute private scratch directory and an available assigned loopback port.
Run from the Mako root. Only the test runner chooses the build directory.
Never substitute a desktop adapter.

```sh
set -eu
out=$(mktemp -d "${MAKO_THREAD_SCRATCH_DIR:?}/worker-XXXXXX")
trap 'rm -rf "$out"' EXIT
sh "${CU_SOURCE:?}/engine/build.sh" "$out" release --with-fake
npm run build -w @mako/control-runtime
node packages/control-runtime/test/cu-worker-test.mjs "$out"
node packages/control-runtime/test/cu-benchmark.mjs "$out"
```

`MAKO_THREAD_PORT` serves the fixture's authenticated drive gate. The benchmark
checks the final pause decision, a cancelled request, another lease, revocation,
a different window, missing observation, unsupported input and lost delivery
acknowledgement. The separate pipe test cancels a real outstanding WAIT.
All durations are milliseconds. `bindMs` starts before spawn. `firstMs` starts
at the same instant and includes listener setup, grant, lease and the first
verified pair. Both exclude module loading. The next 200 pairs report Control
latency and the TREE and RUN pipe intervals nested within it. Negative cases
are outside timing. The fake's counter measures dispatch verification overhead.
It cannot establish text delivery in an app or a speedup against a desktop driver.

Production still needs a trusted, versioned worker and adapter distribution,
a binding proven to match the authorized OS window ID across title changes
and PID reuse, and a real postcondition for each supported action. The v1
binding takes a PID and exact title. An accepted daemon call can outlive the
broker caller. Revocation, pause and cancellation must reach the owner before
dispatch, with uncertain completion held for reconciliation across lease or
process loss. This fixture uses a synthetic host gate and no model, permission
prompt, screenshots, or user applications. It changes no installed driver route.

### Manual Linux editor benchmark

For a real text delivery check, use the same clean CU revision and installed
Mako dependencies as above. From the Mako root with Docker available, run
`sh packages/control-runtime/test/cu-mousepad.sh`. Set `CU_SOURCE`,
`MAKO_THREAD_SCRATCH_DIR`, `MAKO_THREAD_DATA_DIR` and `MAKO_THREAD_PORT`.
The script prints a new evidence directory. It downloads Debian packages in a
disposable Node 24 container, disconnects the network before copying any source,
then builds the release worker and Linux adapter there. It mounts no home,
desktop, socket or checkout. Only the private loopback gate uses the port.

Each trial starts its own Xvfb, session bus, Openbox, two unmodified Mousepad
processes, Node session, broker, test daemon and worker. A Python observer seeds
two unsaved documents so the title stays stable. It checks both child PIDs,
the active XID, each unique window's title and XRes client PID, and both GTK
text values through a separate AT-SPI client before binding and after every
edit. The v1 worker binds by PID and exact title with foreground access in this
private display. After OPEN, the worker observes GTK startup events until
one 80 ms WAIT expires without a change, within a four-second startup budget. This follows
the CU GTK workflow. `firstMs` includes this interval, reported separately as
`settleMs`. Each Control read checks the previous text and supplies a
single-use generation. Each type request runs one insert with exact before and
after text predicates. GTK can invalidate a tree mid-read. Up to four stale
trees may be discarded within the measured read (`staleReads`). Failed input
ends the run without retry. The same lease, pause and pre-cancellation checks
run here, plus rejected requests for the real decoy and a final audit of both
buffers.

`summary.json` pools six numbered trials for six fresh and 120 warm pairs.
Each input order starts three trials. It reports medians and nearest-rank p95
(the maximum for six observations). The separate `capture-Ab` trial adds screenshots in
`frames/` and is excluded from timing. `initial` and `samples` contain the same
stage durations as the synthetic run, with `auditMs` measured separately after
each pair. `firstMs` excludes editor setup, module loading and that audit.
`resources` gives process CPU ticks and current RSS in KiB before the benchmark
and after the last audit of measured input, before negative checks. Subtract
the initial ticks (zero for the newly spawned worker) and divide by the clock
rate on line one of `platform` for CPU seconds. These snapshots omit the display,
bus and decoy processes and do not measure peak memory.

This proves in-memory edits on a static desktop. The gate and daemon are test
fixtures. The observer shares the OS accessibility service with the adapter.
There is no atomic OS-window handoff, mid-dispatch revocation proof, saved-file
check, production route or comparison against another driver.

## Granting computer use on a Mac: the permission card

Computer use on a Mac needs two grants for Mako, which only the person can
give in System Settings › Privacy & Security: Accessibility, to click and type,
and Screen Recording, to see the windows agents work in. Asking for them
(Settings › Integrations' Allow access, the Appshot shortcut, or
`mako:computer-permissions-request` from any other surface) no longer raises
the system's prompts in front of Mako. The desktop app opens the pane for the
first grant still missing and stands a small card beside System Settings'
window (`electron/permission-card-electron.ts`, its page
`src/permission-card/page.ts`): Mako's icon, which the person drags straight
into the pane's list, and one line saying what to do.

Closing or reopening retires the current attempt immediately. A late window
lookup, page load or grant response cannot show the old card, resume polling
or advance the replacement, even when both ask for the same grant.

- **Beside, never centered.** The card finds System Settings' window by its
  bundle id's process through Core Graphics (`WINDOW_LIST_SCRIPT`, a window's
  frame needs no grant, only its title would) and stands to its right, else
  to its left, else over its sidebar's foot (`cardPlacement`). It follows the
  window as it moves. It is a non-activating panel floating over System
  Settings: pressing it never brings Mako's own windows forward.
- **The drag is the app.** Dragging the icon starts a file drag of the
  running app's bundle (`webContents.startDrag`), which the list takes as
  Finder's own drag would. The row added is the running build's own, by its
  bundle id: before the pane opens, a row macOS no longer honours is dropped
  for this app's id only, read from its Info.plist, so a review or scratch
  build never touches the release's grants.
- **Each grant is seen as it lands.** The card reads the grants every 400 ms
  (`isTrustedAccessibilityClient`, the capture preflight). Accessibility on,
  it says so, opens the Screen Recording pane and moves beside it; both on,
  it says computer use is ready and leaves. The host reads the grants from
  the desktop at each use, so agents carry on with no restart; Settings reads
  them again when its window is focused.
- **No dead end.** System Settings closed with the grant still off: the card
  offers to open it again. The card has a close button, and gives up by
  itself after 15 minutes so nothing polls forever.

`scripts/test-permission-card.ts` holds the order of grants, the placement,
the words and the window it finds. A checkout runs as `Electron.app`, so the
card offers that bundle; the packaged app offers itself.

## The live preview card

While an agent drives a browser tab or an app window, its Thread's transcript shows what it sees in a card anchored
in the transcript's top-right corner (`ControlPreviewOverlay`, the `transcript.overlay` slot,
`src/components/inspector/control-preview-overlay.tsx`). It is never a centred dialog at rest.

- **The picture is the card.** One box (`data-control-preview-media`) is exactly the displayed picture: its width is
  the picture's at the most the corner allows (20rem wide, 13.5rem tall, three quarters of a narrow pane), and its
  height follows by the picture's own ratio, so there is no band on any side. The ratio comes from the frame's header,
  or from the live video or the machine's stream once it plays (`onSize`), and a change of shape glides from where the
  card was. Every picture path paints the device pixels it occupies: frames through the painter
  (`control-preview-painter.ts`) and the cloud stream onto canvases sized by `device-pixel-content-box`, desk and
  native captures as video fitted to the same box.
- **One visit to one source.** The host gives each visit a random `sourceId` scoped to the conversation. A change
  of grant, tab lease, browser generation or window starts a new visit. Returning to the same handle starts
  another. The native client marks visits before it combines pending observations, so even a visit too short
  to deliver breaks the chain. The host keeps the grant, lease and native visit marker private. A pause alone
  keeps the same source. A window replacement that reports exactly the same handles without a lifetime event
  is indistinguishable to the producer.
- **When the source changes.** The activity, JPEG envelope and pointer identify their visit. A viewer pins its
  capture or media watch to that visit. On a switch the host retires that watch, including its unread packets.
  The panel and card replace the canvas, decoder and capture even when the title, size and sequence agree.
  Each frame server subscription owns its stream and cannot paint a later visit. A remote viewer can also
  receive a new poster or a key that restarts the sequence on the same
  canvas. It clears that canvas and retires the old decoder, even if the new picture has the same dimensions and
  codec. Once live video paints, a pending poster cannot cover it or a later stream. A simulator streaming JPEGs
  can keep painting them in order. The player discards a late completion if a newer picture already painted.
- **Across builds.** The native visit travels in an optional loopback header so older hosts can keep checking
  the same body. Only a preview advertising `sourceId` gets a pinned page, window or video request. Only a
  pinned video read opts into the reset bit (mask 2) in the local batch flags. A lost watch sets it so the
  viewer clears pending output before accepting another key, regardless of sequence. Legacy readers keep
  the original flags. The link carries the same opaque request and unchanged video packets, so its version
  stays the same. Without producer support the viewer can only distinguish changes to the old target or
  stream fields. The mixed cases run in `test-control-video.ts`, `test-control-preview-media.ts` and
  `test-control-preview-state.ts`.
- **A remote viewer catching up.** Each window has its own unread video queue. When it fills, an incoming key frame
  that fits starts the new queue immediately. The viewer skips deltas until it has the key they need. The host
  still acknowledges bytes on arrival so one slow window cannot stall the others. With all eight viewer slots taken,
  another window waits for the next one-second sweep before trying again. Ending the preview wakes those reads too.
  Changing the target closes the old media watch and retires its queues. Hiding a live window retires its decoder
  and reads. On return it joins as a fresh viewer. A pause between turns keeps the last picture. If the decoder was
  full when the turn paused, the viewer takes its remaining queued pictures once, even if the window hides
  while it draws them. A different viewer cannot take that queue. If the agent
  has already acted again on the same target when a pause arrives, the window takes its final pictures and
  immediately reads for the new action.
- **Pacing the remote canvas.** An isolated decoded picture paints immediately. If the player gets several
  pictures between animation callbacks it keeps one pending picture, closing each one it replaces. A final
  picture can paint even when the source goes still. The player decodes every key and delta in order. It
  pauses its own packet reader when 6 to 12 pictures are outstanding, taking smaller steps when drawing is
  expensive so intermediate results can still appear. A full decoder without progress for a second restarts
  with a fresh viewer. Hiding or replacing a live viewer releases the wait and cancels its pending paint.
  Animation callbacks estimate when the window can paint. Draw time includes synchronous stalls and cannot
  tell us the GPU's actual load. The rate label counts draws against the source sequences they represent.
- **What each picture costs.** A desk page plays as a tab capture in a `<video>`, decoded by the GPU. A tab in a Chrome
  reached over its debugging port arrives as JPEGs from the frame server's own screencast, which the painter decodes
  with `ImageDecoder` off the main thread and draws into the canvas. At the card the two cost the same; enlarged, the
  JPEG path's pictures are some 20 ms older, and that time is spent in Chrome's screencast, not the viewer's decode.
  While the frame server casts a tab, the host's own screencast of it stays a thumbnail, so Chrome encodes one stream
  at the viewers' size. A separate full-size read expands only the host capture. A window that follows the cast
  and has yet to measure its box still receives full frames. See [the measurements](local-control-streaming.md).
- **Who and how, as small marks.** Top left, the fin every Thread wears (`LiveMark` with its harness's badge): working
  while the Thread's turn runs, still between turns, listed over when the turn failed; a negative dot when the last
  action failed; "Last view" when the picture is the one from before the turn ended. The operation's name is the
  mark's accessible name, and its words when enlarged. The running call's `say` caption sits along the bottom. A thin
  light travels the rim while it works.
- **Controls.** On hover or focus (always on a touch screen, and when enlarged): Stop, Enlarge or Shrink, and Hide.
  Stop stops this Thread's turn (`acp.cancelConversation`, as the composer's Stop does for the focused Thread). There
  is no Take over or Pause. A person can't be handed the tab from here honestly: the browser service's `takeover`
  moves a tab's lease between tasks, the desk browser's pages are hidden windows, and a cloud machine's tab has no
  window on this device. Nothing holds an agent's next action either, so a Pause would only hide that the agent goes on.
- **Elevation and motion.** At rest the card is raised over the conversation (`--elevation-raised`); enlarged, it
  floats (`--elevation-floating`) over a scrim. It arrives from its corner (opacity and a 0.96 scale,
  `--duration-menu`), leaves toward it when hidden (`--duration-menu-out`, `--ease-swift`), and enlarges and shrinks
  in place by FLIP from where it is drawn, so a second press mid-way turns it around (`--duration-panel` and
  `--duration-panel-out`); the scrim is a transition for the same reason. Esc and a press on the scrim shrink it.
  Under reduced motion nothing moves.
- **What draws over the picture.** The agent's pointer (`ControlPreviewPointer`) is the last child of the media box,
  `div[data-control-preview-media]`: every child of that box is laid over the whole box, so a point in the picture's
  pixels maps by the box's size, and it rides the enlarge and shrink with the picture.
- **When JPEGs arrive out of order.** Chrome can finish an older picture after a newer one. The shared tab capture
  and the frame server acknowledge every frame and discard older pictures before they replace the newest one, even
  while it waits to be published. Equal timestamps pass. A missing CDP time uses arrival time without advancing the
  comparison, except on the extension tap where the native host already supplies an arrival time. Each screencast
  start or new producer starts a fresh comparison. A local clock step back resets it immediately. On an independent
  browser clock, three ordered timestamps below the newest count as a reset, ignoring stragglers between them.
  A burst of late pictures in that order is indistinguishable from a reset. The Node diagnostics channel `mako:screencast-order`
  reports the incoming and newest times and whether the comparison reset for each reversal.

`src/dev/control-preview-check.tsx` (served as `scripts/control-preview-browser.html` by `npm run dev:fixtures`, and
run in Electron by `scripts/test-control-preview-e2e.mjs`) holds its behaviour; `scripts/control-preview-gallery.html`
shows every state at rest, `?theme=light` for the light look.
