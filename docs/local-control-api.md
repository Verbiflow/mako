# Local Control API

Mako agents use `js` on the `mako-computer` MCP server. It accepts `code` and
an optional `title` and `timeout_ms` (default 30000, capped at 60000).
`timeoutMs` is an alias and `timeout_ms` wins if both are supplied.
The other tool, `js_reset`, clears program state. The CLI is named `mako-control`.
Its `exec` command accepts an async function body through `--source-file FILE|-`.

## Choosing a first call

Use a direct API, CLI or file tool where the Thread runs. Use Mako's own tools for
the project app (`app_status`, `app_logs`), worktree (`worktree_status`) and media
already on disk (`show`). For a control task, start with one read and review the
guide it prints before acting.

| Task | First read in `js` |
| --- | --- |
| Check this session’s UI backends | `await control.status()` |
| Find a device or check whether it is online | `await control.devices()` |
| Work with a page or browser profile | `await control.browsers()` |
| Work with a native window | `await control.apps()` or `await control.windows(pid)` for a known process |

Use `const d=control.device(name)` with the exact name of another device. A row
with `you:true` means this machine. Check the other device's UI configuration with
`await d.status()`. Use `await d.run({cmd,reason,key})` for a command there and
inspect `exitCode`. A missing or empty `cmd` fails before dispatch. Pull files with
`await d.pull(path,local,{reason})` and send them with `await d.push(local,path,{reason,key})`.
Use `timeout_ms:60000` for large transfers so the progress receipt can arrive,
then call `await d.transfer(transfer)` for a running copy.

For a passive verification on another device, use an observer from the first UI
read. Each successful read returns after its private worker exits. Creating the
observer makes no request.

```js
const d = control.device("Studio")
const view = d.observer()
const { windows } = await view.windows(pid) // pid belongs to the test app
if (!windows.some(w => w.window_id === testWindowId)) throw new Error("Test window missing")
const shot = await view.window({ pid, window_id: testWindowId }).screenshot()
emitImage(shot)
```

Verify the window ID against the listing first. Await one read at a time.
`view.status()`, `view.apps()`, `view.windows(pid)` and the window's `observe()`,
`screenshot()` and `appshot()` are available. Pictures stay inline. Refs and
view tokens expire with the read. Use the ordinary client for commands, files,
input, tabs and recording. Finish any jobs or transfers separately. After
closing the test app, a final `await view.windows(pid)` needs no extra cleanup.
An ordinary `d.status()` would open or renew a persistent session. An observer
cannot close one. If a read is uncertain, stop and report it. Older builds can
refuse observer reads.

Below full access, wait for the person's approval as instructed. After approval,
submit only that call. Stop on denial. Give each distinct command or push a unique
non-secret key. Recover a lost reply only with the identical keyed request on the
same device. Never replay uncertain input. A failed cell reports earlier device
actions by operation, without their arguments. A completed call can leave a job or
transfer running. Verify its result separately.

For a historical Thread, use its records to confirm the source device and scratch
folder. Ask if either is unknown. Never infer a path or upload an entire scratch
folder automatically. With authorization, use `d.scratchList` to select specific
entries and pass the same revision and selection to `d.scratch` with `preview:true`
before pulling with `preview:false`. Check the final receipt’s verified bytes,
skipped paths and destination files. See the devices topic for full examples.
Scratch listings, previews and `d.transfer(id)` status reads leave no effect label.
A copy or `d.cancelTransfer(id)` does. Cancellation can leave published files in
place. After interruption inspect progress and preview again before continuing.

Read `await control.help({topic:"devices"})` for remote operations or
`await control.help({topic:"command"})` for local command receipts. The offline
fixture `node packages/control-runtime/test/discovery.mjs` runs after building
the control packages. It checks discovery, examples and failure reports against
an in-memory device and prints byte and token counts.

## JavaScript cells

The initialized `control` SDK supports top-level await and persistent JavaScript
bindings. You can redeclare `const` and `let` in later cells. A cell ending with
`return` runs as a function whose declarations stay local. The last expression prints,
and `console.log(value)` prints more: a string as itself, an SDK result in its
compact printed form (see [Keep context small](#keep-context-small)), and any other
value as compact JSON exactly as the program built it. `emitImage(...)` shows images.

`control.help({topic:"actions"})` returns focused signatures and examples in the
current execution syntax. Call `control.rewriteDocumentation()` only if the
documentation has left context. `js_reset` clears program bindings and shared
`state`, preserving owned targets and recordings, and the next call prints the
documentation again. Ordinary errors, and callbacks that throw after their cell
returned, preserve bindings; a late throw is reported at the start of the next cell.
A timeout, cancellation or worker failure resets bindings and prints a one-line
notice instead of the documentation. A failed cell names the failing step and
lists earlier actions. Long errors and cells with output start with a short
notice so a clipped preview still shows completed and uncertain action counts.
A refused step says nothing about earlier actions. Stop on a pause or stop
request. Otherwise observe the exact target before further input. Never replay
the cell, even when saving an output artifact failed.
Calling a method this SDK lacks under its Playwright name (`fill`, `goto`,
`waitForSelector`, `textContent`, …) names the method to use instead.

The composable `mako-control` CLI and Node SDK use the same TypeScript engine,
leases, observations, input guards and recording lifecycle. The MCP adapter calls
that engine directly, without CLI subprocesses. CLI `exec --source-file` takes an
async function body with `return`; only `state` persists between those scripts.
The examples below use MCP syntax. Neither interface returns continuation tickets.

## Preferred browser

Choose and connect a profile in Settings → MCP → Browser use. The shared host
saves the preference for all providers. `await control.openTab({url})` opens a
new task tab there; passing `browser` explicitly overrides the preference.
No preference, an unavailable profile or a disconnected browser causes a refusal.
Use `await control.connectBrowser(id)` to connect an exact discovered target;
input never reconnects automatically or switches profiles. Existing handles keep
their exact browser. Any call may be a host's first: one naming a browser the
host hasn't listed yet lists the browsers itself, so an ID known from before
connects without `control.browsers()` running first.

A `desk` opens only its own Mako origin. For a website, use
`await control.browsers()` and follow the requested web profile’s `next` step.
If no web profile can open or connect, stop and check setup guidance.
A suggested browser never changes the selected target.

For Mako development, match the `desk` browser’s `origin` and `sourceRoot` to the
requested checkout, connect its ID, then open a task tab there. This creates a
hidden view of that dev app without a Chromium extension or remote-debugging
prompt. A dev host launched with `--web` has no visible native window: zero
windows for its PID is expected, not a self-capture restriction. The hidden desk
is a separate view; use the actual browser page/window when the task requires
the user’s current visible state.

`control.browsers()` includes `preferred`, `transport`, optional setup `guidance`
and optional `lastInterruption`. Guidance is not a live compatibility test. A last
interruption is historical evidence from that profile’s controlled tab, not proof
that every tab is broken. After uncertain input, inspect the exact page before
repeating an action. Compatibility diagnostics add no browser polling or captures.

## Select a target

```js
const inventory = await control.app({pid: 123}).windows();
const selected = inventory.windows.find(w => w.title === 'My document');
if (!selected) throw new Error('Document window missing');
state.window = control.window({pid: 123, window_id: selected.window_id});
await state.window.observe();
```

Window selection is explicit. A missing window never falls back to another one.
`control.apps()`, `control.windows(pid)`, `control.browsers()`, and
`control.tabs(browser)` return discovery records. Read their fields before
selecting a target. Known targets can be bound directly without rediscovery.

```js
state.tab = await control.openTab({browser: 'known-browser-id', url: 'https://example.com'});
// For a discovered existing tab: control.claimTab({browser, tab}).
await state.tab.observe();
```

Tab handles retain exact browser, tab, generation and lease identity. Defaults
retain the task/profile/background behavior of the browser service. Mako never
silently replaces an expired lease or retargets a closed tab.

## Act, then check the intended result

```js
const view = await state.tab.observe();
const email = view.get({role: 'textbox', name: 'Email'});
const receipt = await state.tab.setValue(email.ref, 'alice@example.com');
const proof = await state.tab.expect({
  role: 'textbox', name: 'Email', value: 'alice@example.com'
});
({receipt, proof});
```

Window handles have the same observation, assertion and input methods. Native
roles omit the `AX` prefix (for example `TextField`); browser roles remain
browser accessibility roles (for example `textbox`).

Inputs include `setValue`, `activate`, `click`, `pressKey`, `scroll` and
`selectOption`. A receipt says `status: 'dispatched'` and
`verification: 'not-requested'`; it records route, delivery and guard evidence.
It does not prove a UI postcondition. Actions do not automatically read the UI
or replay input. `expect` polls observations, defaults to five seconds, and
never reissues the action.

For native shortcuts, `window.pressKey('Left',{modifiers:['Shift'],ref})`
keeps the addressed field through modifier-key delivery. The equivalent locator
call reads once and sends that field's fresh ref. An older driver that cannot
address a keyboard action to a field refuses before dispatch. This does not
enable background Command shortcuts or bypass exact-window checks.

Native `window.click(point,{button:'middle'})` uses a real middle-button event
when the driver advertises support. `point` must carry the latest screenshot's
`view` and returned-image coordinates. An actionable ref can also be used;
structural nodes without a ref require a screenshot. Repeated middle/right
clicks and triple clicks remain unsupported in the native public API.

Assertions compare the selected node's exact structured value or states.
Empty strings and false states are meaningful. Duplicate observed names fail;
an unrelated field containing the same text does not count. Absence requires
complete observation coverage. Truncated text cannot prove exact equality.
Positive evidence is scoped to the observed nodes, not global uniqueness across
unobserved UI. Inspect `coverage` when a tree is partial; narrow or use an
explicit backend read when a complete answer is unavailable.

## Choose a control inside a form

Use names and roles from the current observation. A scope is an ordered list of
containers, from outermost to innermost. Each container must have exactly one
match; ambiguity fails before input.

```js
const within = [{role: 'form', name: 'Shipping'}];
const view = await state.tab.observe({within, match: {role: 'textbox', name: 'Email'}});
await state.tab.setValue(view.get({role: 'textbox', name: 'Email'}).ref, 'alice@example.com');
await state.tab.expect({within, role: 'textbox', name: 'Email', value: 'alice@example.com'});
const buttons = await state.tab.observe({within, match: {role: 'button', name: 'Save'}});
await state.tab.click(buttons.get({role: 'button', name: 'Save'}).ref);
```

For an already-read full tree, `view.get({within, role, name})` selects locally.
Visible browser pages query the named subtree directly, without a full tree,
layout metrics, or screenshot. Hidden pages use a fresh synchronous accessibility
snapshot and filter it before returning: Chromium can stall asynchronous subtree
queries when rendering is throttled. This does not activate the page or capture
an image. `expect` requests at most two matches, enough to
reject duplicate controls. Exact browser text assertions read the matched DOM
control's current value, including empty strings, rather than inferring an
empty value from a missing accessibility property. Values still have an output
budget; truncated values cannot establish equality.

For a native dialog whose directory tree crowds out its buttons, use an explicit
shallow read: `await state.window.observe({maxDepth:5,max:250})`. `maxDepth` accepts
1–25 and limits the native traversal itself. The observation records this limit
in `scope.maxDepth`. Use its fresh refs for the visible controls; omitted
children keep `coverage.complete:false`, so this cannot prove global uniqueness
or absence. This option is native-only and refuses if the driver does not support
it. Browser observations use `within`/`match` instead.

Native scopes currently filter a driver read of up to 1,000 elements. They save
returned context but do not avoid the underlying whole-window read. Incomplete
native reads cannot establish absence. Browser scopes currently address the
selected page's main frame; explicit frame observations remain available through
the browser backend. A scoped observation reports its `scope` and `coverage`.

## Type into web-backed native windows

Electron and browser windows may expose text fields through macOS accessibility,
but the installed driver can report a successful write that the page did not
accept. Native observations mark fields under a web area with `inputRoute: 'page'`
and, when connected, a `pageBrowser` discovery hint. High-level `setValue` refuses
these native refs with `page-input-required` and `outcome: 'not-dispatched'`.

Use `control.tabs(pageBrowser)`, select the exact inspected page, claim it, and
observe its own field before typing. Mako never converts a native ref to a page
ref based on a matching label. If no page connection exists, the operation stays
unsupported; it does not restart the user's app or silently change permissions.
Native Cocoa text fields continue to use accessibility. Raw driver calls remain
explicit diagnostic escape hatches and retain the driver's limitations.

Page replacement selects existing text and inserts the replacement in one edit.
It does not send an intermediate empty input event for nonempty replacements.
This matters for forms that validate or rerender on every input event. Clear-to-
empty remains a deliberate deletion. Always verify the intended result.

## Keep context small

Every SDK result prints in a form made for what it is, and keeps its full value
for code:

| Result | Prints as |
| --- | --- |
| Page observation | `page "title" url · viewport`, then an indented outline: `e12 button "Save" disabled` |
| Action receipt (a cell's value or a logged value) | `dispatched setValue e4 · route · delivery`, named by the call that made it, plus guard/settling/focus only when unusual |
| Screenshot | size, bytes, view token and coordinate mapping, never pixels |
| `inspect` | `a "Docs" · 34×18 at 8,120 · visible`, then the styles and attributes asked for |
| `browsers()`, `tabs()`, `apps()`, `windows()` | one target per line, the ID to copy first |
| `waitFor`, page-condition `expect` | `satisfied {...} after N ms` |
| Failure | `Error code (outcome): message`, then effects the cell already had |

A page outline counts only shown containers for indentation. Prose reads as
prose: a paragraph, cell or run of sibling text prints as one `text:` line, with
plain links inside it as `[name](e12)`:

```text
e17 table
  row
    text: 1.
    e21 link url="https://news.ycombinator.com/vote?id=…"
    text: [Gemini 4 Argon](e23) ([blog.google](e25))
  text: 1153 points by [bradleyg223](e30) [8 hours ago](e31) | [hide](e33)
```

Each fact prints once. The outline leaves out the document root, layout tables,
unnamed wrappers and formatting roles; text, images, headings and named groups
that the enclosing control's name or visible label already contains; a label's
text that the control it names already holds, so a form prints
`e1 textbox "Name"` once rather than under a `text: Name` line; and the
names cells and rows take from their contents. An unnamed list, item, row or
cell holding a single row gives its place to that row. Leaves with no name,
value or interactivity are pruned. Text lines and unnamed grouping lines print
no ref; every node keeps its ref in `view.nodes`, where a `text:` line's rows
have role `StaticText` and their text in `name`. States print as words
(`checked`, `expanded=false`, `focused`). `visibleText=` prints only when the
name does not already contain the shown label, `value=` only when it differs
from the name, `url=` only for an unnamed link. `interactive`, `query` and
`match` reads print a flat list, never joined. A long page prints
`rows 1–200 of 1450; observe({offset:200}) reads on`.

Measured with the o200k tokenizer against the earlier ref-and-field rows, the
Hacker News and BBC News front pages, each read whole, print in 3,322 and 3,173
tokens instead of 10,932 and 9,088. A first read of GitHub, MDN and Wikipedia
pages, which stops at the per-read size limit, takes 49–58% fewer tokens.

Page refs are `e<n>`, unique across the task and never reused. A ref names one
DOM node of the current document: later reads show the same node under the same
ref, and the session accepts any page ref read since that tab's last change.
Reads keep refs: `observe`, `screenshot`, `inspect`, `expect` and `waitFor`.
Everything that can change the page expires them, which includes `evaluate`,
`cdp`, `hover`, `scroll` and navigation as well as clicks and typing. Then
observe again or use a locator. The refusal names the call that changed the tab,
or says that no read of the tab printed the ref at all. Native refs are `n<n>`
aliases for the driver's element tokens and belong to that window's latest
observation only.

A `within` scope is an observed role and name, or the role alone when only one
container has it, such as `within:[{role:'main'}]`. An ambiguous or missing
scope is refused before anything runs.

`.nodes` is the array of rows. `.select(...)` prints a subset and keeps it in
its own `.nodes`, and `.diff(previous)` prints changed lines. A program's own values print as compact
JSON, unchanged.

```js
const before = await state.window.observe();
state.before = before;
before.select({roles: ['TextField', 'Button'], max: 20});
```

No observation emits a screenshot automatically. Capture explicitly:

```js
state.shot = await state.window.screenshot();
emitImage(state.shot);
// In a later cell, only if this remains the latest capture:
// await state.window.click({x: 100, y: 80, view: state.shot.view});
```

Image output retains its view token and coordinate metadata. Native
`window.screenshot({format:'jpeg',quality:90,maxSide:1024})` supports PNG/JPEG,
JPEG quality 1–100 and a 256–4096 pixel longest-side cap. The cap never enlarges
the source. Defaults preserve the driver's original image bytes. Unknown options
are rejected. `screenshot_out_file` remains available for an explicit native file.
Native click coordinates use the returned image pixels and its view token; the
engine maps them to the original driver capture. Do not rescale coordinates yourself.
Resizing does not enable an unsupported background input route. Browser captures
supply their own coordinate metadata. Mutations, raw calls and known topology
changes invalidate the target's refs and views; a new native observation or
capture supersedes that window's earlier ones. Page reads and screenshots keep
page refs. Obtain fresh refs after input.

A native view token also holds where its window was when the picture was taken:
its frame and the app's other windows over it (`window-place.ts`). Before a
coordinate action with that token, Mako reads the app's windows once (one
`list_windows`, a few milliseconds) and refuses the action, before any input, as
`window-changed` (`not-dispatched`) when the window moved, was resized, left the
screen or closed, or when another real window of its app opened over it: a sheet,
a dialog, an open panel. Tooltips and toolbar strips don't count. The refusal says
what changed and to take a new screenshot. Window moves happen outside Mako, so the
earlier view checks, which only see Mako's own actions, can't catch them. The raw
driver API gets the same check: `get_window_state` with a screenshot returns `view`,
and `click`, `double_click`, `right_click`, `scroll`, `drag` and `move_cursor` take
it as an optional `view`. Without a token, coordinates are sent as given. The
screenshot's scale is the capture's own; a scale change without a move or resize
(a display's resolution changed under the window) isn't seen until the next
screenshot. `scripts/test-window-place.ts` replays a moved, a resized and a covered
window through both APIs.
Oversized output spills to recoverable artifacts under the existing output
budgets. `checkpoint`/`recall` retain bounded JSON facts; use artifacts for trees
and images. `state` is task-local memory, not durable storage.

## Appshots

`window.appshot()` takes the capture a person attaches with Mako's Appshot
shortcut or + menu: the window's picture and its outline, through the same
capture and the same projection.

```js
state.shot = await state.window.appshot();
emitImage(state.shot);
```

It prints the outline, one element per line indented under what holds it,
each with its `[x,y,width,height]` box in the picture's pixels, then the
picture's size and view token. The value keeps `text`, `elements`,
`truncated` and `window`. It is a read: it never focuses the window or sends
input. Its picture becomes the window's latest screenshot, so
`click({x,y,view:state.shot.view})` uses its pixels; the outline has no refs,
so observe before ref-based input. From a shell:
`mako-control appshot --target-file window.json --output window.png`.

## Failures and escape hatches

Invalid caller input returns `code:'invalid-request', outcome:'not-dispatched'`
with a bounded field correction and example. Locators report `target-ambiguous`,
`target-not-found`, `incomplete-observation` or `target-not-actionable` before input.
These outcomes describe the failed operation, not earlier steps in a program:
correct that step without replaying prior writes. Backend failures after dispatch
remain unknown even if their cause is a response-schema error. Common examples
are available in `mako-control api --topic examples`; replace example labels
with exact names from your observation.

Control failures preserve a `code` and an `outcome` across worker, MCP and CLI
boundaries: `not-dispatched`, `rejected`, or `unknown`. An unknown outcome may
have changed the UI. Observe the affected target before deciding what to do;
do not retry merely because a transport failed. High-level input is blocked
after an uncertain dispatch until fresh evidence is obtained.

`window.events({after, limit})` reads bounded host events; tab events come from
the browser service. Event delivery itself does not verify a postcondition.

`tab.navigate`, `screenshot`, `upload`, `release`, `close`, and `cdp` expose
browser operations. `control.help({domain, method})` provides pinned CDP schemas.
`window.raw(name,args)`, `tab.raw(name,args)`, and `control.native(name,args)`
are explicit backend calls; `control.help({tool})` loads a native action's schema on
demand. Raw calls invalidate unified refs. Existing ownership, session,
foreground and backend validation still apply. Native launch with
`page_route: true` registers an Electron/Chromium page route.

`control.command({language,source,cwd?})` supports shell, AppleScript and JXA.
`control.shell({cmd,cwd?})` is shorthand for a shell command with `source:cmd`.
Inspect its result's `exit_code`, `timed_out` and output. Dispatch does not mean
the command succeeded. Control programs remain trusted local code, not an OS
sandbox.

## Migration

The old public `control.act`, `control.observe`, `control.wait`,
`control.advanced`, and `page` object are removed. Use bound handles, explicit
observations and explicit assertions. Internal driver/browser fixture runtimes
remain separate test adapters; they are not an alternative public API.

Implementation and acceptance evidence: [Local Control wayfinder](local-control-map.md).


Native exact-value evidence requires a lossless driver. The host marks older
normalized values `valueExact:false` and renders them as display-only. `expect`
refuses equality against those values immediately, including `states.value`;
it never trims expectations or rewrites a field to make an assertion pass.
The candidate driver contract emits `value_exact:true` only for raw AXValue.
Empty strings remain values, and placeholders never substitute for missing data.

An extension debugger can detach when another extension embeds a restricted
frame. The tab may still exist. An in-flight command then has an unknown outcome;
observe after deliberately re-establishing a connection, never replay the input
automatically. Mako retains ownership for cleanup until the tab actually closes.

## Scoped semantic locators and workflow helpers

```js
const form = state.tab.locator({role: 'form', name: 'Shipping'});
await form.locator({role: 'textbox', name: 'Address'}).setValue('42 Lake Street');
await form.locator({role: 'button', name: 'Save'}).click();
await form.read({max: 40});
```

Locators store selectors, resolve a fresh exact match before each action and
refuse ambiguity or incomplete coverage before dispatch. They never retry input.
`read()` observes the selected subtree. Continue checking intended outcomes with
`expect()`; successful dispatch alone does not establish that a form saved.

A selector name is an exact string, `{prefix}` or `{contains}` (both ignore case and
repeated spaces), or a RegExp, for names that carry live text:
`state.tab.locator({role:'button', name:{prefix:'Inbox'}})`. A miss lists the
observed names of that role.

Page verbs replace raw CDP for common work:

```js
await state.tab.waitFor({text: 'Report ready'}, {timeoutMs: 10000});   // throws assertion-failed
await state.tab.expect({url: '/reports/', title: 'Report'});              // a page condition, no role
await state.tab.evaluate((selector) => document.querySelectorAll(selector).length, 'li');
await state.tab.locator({role: 'link', name: 'Docs'}).inspect({attributes: ['href'], styles: ['color']});
await state.tab.locator({role: 'button', name: 'More'}).hover();
await state.tab.locator({role: 'listitem', name: 'Card'}).dragTo(state.tab.locator({role: 'region', name: 'Done'}));
await state.tab.locator({role: 'button', name: 'Far away'}).scrollIntoView();
```

A page wait for `text` or `selector` (alone, or with `hidden`) checks once,
then again on each change to the page's DOM, and answers on the change that
meets it. Mutations need no page timer, so a hidden task tab, whose timers
Chrome runs about once a second, is not late. The page re-checks at most once
per twice its last check's time, so reading a large page's text takes no more
than a third of its time. Each watch lasts at most a second and is armed again
with a fresh check, which catches text a stylesheet shows without a DOM change.
The session holds the deadline too, 100 ms after each watch's end, since a
hidden or paused tab may never run the page's own timer, and a navigation that
replaces the document is watched again in the new one. The watch that reaches
the deadline is the last: once it ends unmet the wait is over, even when a timer
fired a few milliseconds early and the clock says a sliver is left. A page that
answered no watch has had nothing checked, so the wait looks once more, which
needs no page timer, before it answers; a page that doesn't answer that look
within 100 ms either fails the wait as `timed-out` ("The page didn't answer by
the wait's deadline") rather than calling the condition unmet. A wait that also
names `url`, `title` or `networkIdle` checks every 50 ms from the session. An
invalid `selector` is refused as `invalid-request`, by a watch or by that last
look.

A click sends its move, press and release at once rather than waiting for
each reply: Chromium answers a move only at its next animation frame, which
cost about 16 ms a click headless. Each event still leaves after the one before
it, and a press that left is always followed by exactly one release. `scroll`
answers when the page's scroll ends (`scrollend`), at once when nothing under
the pointer can move that way, and after 250 ms at most.

`inspect` is read-only. `hover`, `drag` and `scrollIntoView` return
`{status:'dispatched', verification:'not-requested', result}`. `drag` handles both
pointer-event drags and native HTML5 drag and drop, and always releases the button.
A page screenshot keeps the tab's refs. `artifacts.save(name, value)` writes JSON or
an image to a file and returns `{path, bytes}`. `control.apps()` and
`control.tabs(browser)` list running apps and pages only; pass `{all: true}` for
everything.

`handle.capabilities()` describes the bound window or browser transport. Request
one section with `mako-control api --topic actions` (see help's topic enum).

Name work with `control.openTab({url, name: 'Quarterly report'})`. Extension task
children appear in `tab.children()`; select an exact returned descriptor with
`control.claimTab(child)`. Page-created popups may activate a browser window.
`tab.retain('Quarterly report')` keeps a task result after cleanup and marks its
group Saved. Isolation contexts do not support retention.

`tab.download({url, directory, timeoutMs})` starts an HTTP(S) URL download and
returns its browser-issued ID and state. If still in progress, call
`tab.downloadStatus(id, {timeoutMs})`; do not start it again. Completed files are
copied into a unique subdirectory of `directory`; `browserPath` identifies the
original. Extension ref-triggered downloads are unsupported because arbitrary
page downloads cannot be safely attributed to a task tab.

## Record a tab or window

Recording is explicit and stays bound to the selected target and task:

```js
state.recording = await state.tab.record({
  name: 'Checkout verification',
  directory: '/absolute/path/to/evidence',
  cursor: true,
  maxDurationMs: 120000,
  maxSide: 1600
});
state.recording;
```

Agents pause between actions, so by default (`idle: 'trim'`) a still stretch
longer than a second plays for about one second. Times in the timeline stay
wall-clock: `timeline.idle.trims` lists each cut as `{at, videoAt, trimmedMs}`,
where `at` is the wall-clock time the cut starts and `videoAt` the matching video
time, and the receipt's `idleTrimmedMs` totals them. Pass `idle: 'keep'` for a
real-time video. A native window's video is cut by shifting packet timestamps,
without re-encoding; it is re-encoded only to draw dispatched pointer events. If
FFmpeg cannot cut it safely, the video keeps real time and `timeline.idle.kept`
says why.

Browser video seals each pause with two copies of its last frame, the first a
keyframe, so a crash mid-pause still leaves every change in the partial file.

Browser previews and recordings share a temporary CDP focus-emulation hold.
The first consumer enables it so an inactive tab can paint; the last consumer
disables it. Input actions share that hold, so finishing a click cannot freeze
an ongoing recording. No browser tab/window activation is requested. Text reads
remain unchanged.

Input, screenshots, waits and navigation take the same hold, and an action that
succeeds lets it go 1.5 s after the last one ends (`focusLingerMs`), not at once.
A background tab is hidden: Chrome runs its timers about once a second, draws no
animation frames, holds a mouse move's reply for a frame and, in headless Linux
Chromium, holds a screenshot for seconds. So without the hold an agent's chain of
actions ran at background speed between them: a click then a wait for the page's
reply 150 ms later took 975 ms, and a Linux screenshot 2.7 s at the median and
16 s at p95 (`scripts/bench-control-actions.ts`). With it, the page runs at full
speed while the agent works and is hidden again once the agent pauses. A failed
action lets go at once; releasing the tab ends the hold without waiting.
Observation and `evaluate` never take it, so a read alone doesn't change the
page's visibility.

A headless browser (its user agent says `HeadlessChrome`) opens each new tab in
a window of its own. Nobody sees a headless window, so there is no reason to
hide the tab behind another, and a tab alone in its window stays visible: its
page runs at full speed between an agent's actions. A three.js scene in headless
Chrome on a Mac's GPU draws 60 fps this way; as a background tab it drew none. A headed browser and
the extension transport keep opening background tabs, so an agent never takes
focus from the person's window.

Embedders can choose `focusPolicy: "off"` when page focus or
visibility events must remain untouched; hidden capture may then refuse for lack
of frames. `"lease"` retains its explicit whole-lease behavior.

Aside acceptance restores both `document.hasFocus()` and visibility after viewing
or a screenshot, including transport loss/reconnect. After a CDP click, Chromium
can keep `hasFocus()` true while the tab is hidden, even after detachment. Mako
does not force a DOM blur or activate another user tab to conceal that difference.
The physical foreground samples and page focus are separate evidence.

Use the same method on `state.window`. Actions continue through the ordinary
handle. Recording does not add screenshots or video frames to observations or
model context. It draws a separate cursor from known mouse dispatch positions;
semantic actions without a dispatched pointer do not invent cursor movement.
The human's pointer is excluded from exact-window recording. The updated native
driver also records dispatched drag, move and scroll positions. Mac background
left/right/middle/double clicks and scroll have live event-count and recording
acceptance. Linux XTest foreground drag/scroll also passed. GNOME helper v9
provides exact-window screenshots and video while covered; minimizing the target
ends capture explicitly and retains playable partial video. Its capture source is
limited to five frames per second; the encoded video may repeat frames. Mac
foreground drag, MPX and Wayland gesture cursors still need separate evidence. Recording
does not relax an operation's foreground requirement.

```js
await state.recording.stop();
// In a later cell, inspect completion without repeating stop or input:
await state.recording.status();
```

`stop()` begins finalization. Receipts report `recording`, `finalizing`,
`finished`, `interrupted`, or `failed`. A finished receipt includes local MP4 and
JSON timeline paths. An interrupted recording can retain valid video plus its
reason. A failed receipt can leave partial source files in `directory` without
claiming they form a usable video. Task end and target loss stop capture.

The default duration limit is two minutes, configurable from one second to ten
minutes. `maxSide` defaults to 1920 pixels and accepts 320–2560. Browser encoding
runs during capture without staging source images. Timestamped compressed source
history is bounded by 32 MiB and two seconds of frame slots; an overloaded encoder
interrupts explicitly. Dropped browser frames are counted. Native transformations
stream RGBA frames to FFmpeg without staging another full set of PNGs. Static output lasts the recording duration rounded up
to one output frame; encoded 60 fps does not imply 60 distinct source frames. Recording currently
uses bundled `ffmpeg` and `ffprobe` in the new macOS arm64 package;
development and Linux hosts require their runtime encoder dependencies. Native capture requires the updated
shared driver; macOS uses ScreenCaptureKit and requires macOS 15 or later for
video, and Linux X11 uses XComposite. Unsupported exact-window capture refuses
before recording a desktop. A native window resize ends capture with an explicit
interruption, retaining playable video when the encoder finalized it. Audio is
not recorded by this API.

`view.diff(previous)` only emits a delta for matching targets, document lineage,
scope and complete coverage. It returns the full current view when those cannot
be established, when order changes, or when the change budget is exceeded.
Native drivers without a document lineage therefore return full views.

The updated native driver adds optional `settling` to raw action results and
bound-action receipts on macOS. Its
`status` is `events_quiet`, `deadline`, or `unavailable`, with a
`process_notifications` scope and elapsed milliseconds/event counts. It observes
a 75 ms quiet interval, bounded to one second after the inner action returns.
An observer that has not serviced its event queue cannot establish quiet.
An app can omit
notifications or schedule later work: use `expect()` or another explicit
observation to verify a postcondition. Settling never upgrades `effect`.

Mac action results may also include `focus_change` with `previous_pid`,
`current_pid` (nullable), `restoration_attempted` and `input_activity_observed`.
This reports an observed interruption, including one that was restored before
return. Input-state activity is a conservative signal to stop restoration; it
contains no key contents and does not prove a physical keypress. Restoration is
reactive and can race a later user switch. An absent report does not guarantee
uninterrupted focus.

After `focus_change`, the shared host requires a new observation of the target
before another unified mutation. Read the actual result before choosing what to
do next; never repeat the previous input simply because focus changed. `guard`
reports the bounded window-topology watcher, not focus isolation.

Native driver faults (2026-09-26):

| Code | Outcome | Meaning |
| --- | --- | --- |
| `driver-exited` | `unknown` for an action, `rejected` for a read | The driver stopped mid-call. An action may have partly happened, including a key left pressed. The next call starts a new driver; observe the target first. |
| `driver-unavailable` | `not-dispatched` | The replacement driver could not start. The next call tries again. |
| `target-unsettled` | `rejected` | After a driver death the window kept changing for 8 s, so interrupted input may still be landing. Observe again later. |
| `native-<refusal code>` | `not-dispatched` | The driver refused before sending input, for example `native-input-busy` while earlier typing into that app finishes. Retrying is safe. |

The observation after a driver death waits until the window's tree has been
unchanged for 600 ms, because the daemon can keep typing after its client died.

## Capture and composable commands update (2026-09-23)

`view.select({role,name})` uses the same exact semantic fields as `get` and
`locator`. `text` still searches accessibility role/name/value, not arbitrary
visible DOM text. Selectors use strings, not regular expressions.

```js
emitImage(await state.tab.locator({role:'button',name:'Save'}).screenshot({maxSide:2048}))
state.recording = await state.tab.record({name:'Save workflow',fps:60,maxSide:1920})
await state.recording.stop()
```

Recording start requires a real source frame admitted to the encoder. No-frame startup refuses without
activating or moving the tab. `stop()` begins finalization; poll `status()` until
finished/interrupted/failed, then use its file paths and encoded `dimensions`.
`sampledFrames` counts fps sampling and replacement of pending samples separately
from invalid/out-of-order `droppedFrames`. Timeline v3 keeps actual pixel dimensions
separate from viewport geometry, with `firstOutputFrame` for source samples used in
the video. It replaces browser per-frame file paths with sample metadata. A small
`timeline.jsonl` journal is written during capture; finalization writes `timeline.json`.
`encodedFrames` and `encodedDurationMs`, when present, describe retained video;
an interrupted prefix may be shorter than the recording's capture duration.
`maxSide` is a cap, not a source-resolution or devicePixelRatio override. Browser
sampling/output supports 1–60 fps and defaults to 60; native recording negotiates the installed driver/backend ceiling (up to 60), with older drivers fixed at 30. GNOME PNG capture remains limited to 5 until continuous capture is implemented. The shared browser video source fits within 1920×1080; this changes neither the page viewport nor explicit screenshot detail. Preview delivery also targets 60 fps. Actual source cadence and renderer presentation can be lower; output fps alone does not prove distinct captured frames.

Opening an unsupported external URL in a desk browser refuses before creating a
window. When creation succeeds but navigation fails, `TabNavigationError.target`
retains the exact owned target for `control.tab(error.target)`. Do not repeat
`openTab` to recover it. A hidden desk remains a live client of the real app;
it is not a sandbox for stubbing side-effecting modules.

The [composable CLI design](local-control-cli.md) shares this engine. Both desktop and Linux task supervisors expose the same command interface.

## Recovery after interrupted actions

An unknown outcome means input may already have reached the app. Mako does not
replay it. Observe or capture that exact target successfully before continuing;
a failed screenshot or a reconnected native driver does not count as evidence.
If a raw native call did not identify a window, observe the intended window and
continue through `control.window({pid, window_id})`. Reading one window cannot
clear uncertainty for other windows or authorize another unspecified destination.

Read-only helpers such as `tab.children()`, download status and dialog inspection
preserve existing refs, as do page observations. Mutations invalidate the affected target's refs. An
observation overlapping an explicit concurrent CDP mutation is rejected; wait for
the mutation, then observe again. Dialog replies and event reads can run while
navigation is waiting. Answering a currently open dialog does not verify or retry
the preceding action.

Cancelling a program stops its script worker; any dispatched action still needs
observation before further input. A cancelled recording finalization waiter does
not discard the recording; inspect its exact receipt through record status.

## Shared task session and browser-wide ownership

[Composable CLI commands](local-control-cli.md) use `createControlSession` through
a private Unix socket. The desktop supervisor supplies the task-bound MCP endpoint and matching CLI/session
to the provider at launch; Linux session start returns its descriptor.
Shell commands preserve the same target generations, refs, recordings and script
state. `diagnostics` returns bounded command/request metadata without arguments
or page contents. A normal shell command exiting does not close the engine.

Cookie mutations affect the browser profile. They refuse while another task owns
tabs or target acquisition/actions are pending; reads never silently grant a
profile write. A pending cookie write blocks concurrent browser work. An unknown
write invalidates evidence for every affected tab, including later claims, until
each exact tab is observed. Raw `Browser` administration, `Storage`, profile cookie/
cache mutation and unmanaged `Target` lifecycle commands are refused through a
tab CDP handle. Use managed cookies and open/claim/release/close instead.

Dynamically attached app browsers belong to the attaching task. Other tasks
cannot connect to, claim through or detach them; aliases for an already registered
endpoint are refused. Task teardown releases those connections. Discovered regular
browsers remain shared, and website-side profile state is not a security boundary.
