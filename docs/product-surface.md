# Product surface

This page holds what the desk shows and doesn't, the calm rail, and notifications. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Product surface

Inbox, Pull requests and Automations each take the full space beside the rail. Their lists start at the same
left gutter. A narrow Pull requests page puts the preview below the list. The Automations “Needs you” filter
counts the same decisions as its section, including new proposals and problems reading project files.

A checkbox marks each row that can act with others. Click it, drag down or up its column, or use
Command-click (Ctrl-click on Windows and Linux) on a row. Shift-click adds a range in display order.
With focus on a row, Space or X toggles it, Shift and the up or down arrow extend the selection, and
Command-A or Ctrl-A checks all eligible rows in the current view. B focuses the action in the header.
Enter confirms it. Escape cancels a drag or clears the checks before leaving the page.

Automations turns off enabled switches. Turning one on and approving changes still happen individually.
Inbox marks finished or failed Threads read, leaving requests and reviews alone. Pull requests copies
links in display order, including in the Issues view. Changing search, view or account clears the checks.
A refresh keeps the same rows checked across reordering and drops hidden or changed targets. After a
partial failure the remaining eligible rows stay checked so the person can review them.

Opening a page parks the whole workbench. Its tabs, splits, panels and drafts stay in place. Only navigation,
window commands and the page’s own keys apply. Escape goes back within the page first, then returns to the
workbench. Choosing a Thread or opening a pull request as a diff leaves the page.

Provider sessions and the current git diff. No worktree manager. There is no status bar, and the titlebar is not
one either: its right cluster carries only what has something to say — a
lost host, a downloaded update — and the context/cost readings sit beside
the composer, next to the send they price.
The project, the branch and the changed-file count are not chrome; they are
the Changes surface, which shows the same count with the files under it, and
a second permanently-lit readout in the title strip was clutter that repeated
the workspace name centred two inches away. Identity is the rail's footer and
only there, and Settings is a row in the menu it opens. No glyph in the strip
duplicates a doorway that already exists: the palette is Cmd+K and search is
the one control there with no other way in. The rail is the vertical thread
list; horizontal tabs inside the central workbench hold that thread's
sessions, then its files and diffs. The rail never nests sessions: a Thread
with several is one row wearing the live mark of the Session its most
demanding status comes from (`src/lib/thread-fold.ts`), and clicking it
opens the Session you last had open there; with none remembered, the one with
news, else the one every client opens a Thread on (`openingChoice` in
`contracts/session-choice.ts`: one waiting on the person, then the newest at
work, then the one they last sent a message to), the same rule a phone and a
browser open it by. It was the Thread's first Session once, which on
2026-11-01 was a fork untouched for twenty days; when the person last worked
is their last message, never a journal's write, so a Session read on another
device never looks newest. `+` and Cmd+T start a draft: on a plain Thread
"New Thread here", a new Thread in its place that opens on its first send; on
an Apex "New conversation", which leads the Apex from then on while its earlier
conversations turn read-only. Either starts in the mode the Thread on screen
runs under (its access, or plan mode), which the draft's access picker shows
and a pick there changes; the web app's `+` sheet starts the same way. The new
Thread's "Opened beside …" crumb names the Thread `+` was pressed on. Nothing is created until the first message is
sent, an empty draft disappears when you leave it, and one holding unsent text
stays as a Draft tab, its text kept per Thread (`src/state/thread-sessions.ts`).
An untitled Session's tab shows its agent's name, never a shared placeholder. A
fork is a Thread of its own in its parent's place, opened under a "Forked from
…" crumb; how the host files it is the host's (`docs/one-conversation.md`).
Moves are per Thread; no control offers to move one Session.

A Thread is one conversation (`docs/one-conversation.md`): the host splits
every plain Thread an older build gave several Sessions, so forks and `+` are
Threads beside their source, sharing its place (`thread_places`, `placeOf`),
and each keeps the Fins it started. Only an Apex keeps several conversations,
its newest leading its Fins. `npm run test:thread-split` covers the split and
who owns Fins.

The composer groups file attachments, screenshots, references, skills, and MCP
settings under one + popover. `composer.controls` contributions render inside
that menu and may dismiss it before capture. Three sigils, each one gesture:
`@` points at context (files, folders as `@src/lib/`, conversations, Mako's
snapshots), `/` invokes (at the start of the draft the commands too; anywhere
else a skill or an MCP server the _selected_ provider will have, from the
same reach predicate the host projects into a launch,
`packages/host/src/contracts/mcp-reach.ts`), and `#` names a numbered thing,
any of the repository's pull requests (`usePullRequestSearch`) or issues
(`useIssueSearch`, `mako:issue-search`: REST only, a conditional list of the
hundred recently updated, a number looked up by itself, words through GitHub's
issue search, whose limit is its own; never GraphQL). An issue's chip carries
its repository, state, labels and, from the board, its description. `$name` is
how drafts before October 12 spelled a skill; it still reads and nothing
offers it. Servers on Mako's own list wear the fin. A `/word` no skill answers
to is a word (`/tmp` stays a path), and a slash inside a word starts
nothing. Sentence punctuation after a token stays prose.
`scripts/test-composer-capabilities.ts` covers the tokens, reach and
ranking.
The + menu's "What this agent loads" (`AgentLoadPanel`, `agentLoad` in
`src/lib/agent-load.ts`) says, for the composer's harness, what the next
message's agent takes in: Mako's primer and its server's instructions
(`primerText`, `MAKO_SERVER_INSTRUCTIONS`), the person's rule layers for the
folder as the note carries them, cut to its budget (`ruleParts` over
`mako:rule-layers`), the skills it loads itself or Mako's `skills` block lists
(`skillDelivery`; each its name and description), and the MCP servers
it reaches (`reachableMcpServers`, the predicate the launch and the `/` menu
read), each with its size in rough tokens where Mako knows it before the
launch; a server's tools it can't. It reads the snapshots the composer
already holds and the host's rule layers on open, nothing on a launch's
path. `test:agent-load-ui` draws it on the mock desk, light and dark.

A `/skill` reaches whichever provider answers. `packages/host/src/contracts/skill-reach.ts`
is the one rule: a skill under the provider's own roots is `native` (the
message points at it), one found only under another provider's roots or the
universal `.agents/skills` is a `handover` (the host reads SKILL.md and the
message carries its body in a `skill` item that names its source, or a
pointer above `SKILL_HANDOVER_LIMIT`), and an unknown name is `missing` and
goes out as typed. Every provider declares `readsUniversalRoot` on its skill
source, `false` until a live check shows the CLI loading a skill that exists
in `.agents/skills` alone: Codex, Cursor, OpenCode, Grok and Devin read it,
Claude and Antigravity don't (Antigravity reads a project's `.agents/skills`,
`readsUniversalWorkspace`, not the person's), so those two are handed a
universal skill they hold no copy of. A Mako launch of Claude also reads a
project's `.agents/skills` and the Thread's own skills (`readsUniversalWorkspace`,
`readsThreadSkills`): its launch is handed one Mako plugin per Thread
(`<MAKO_THREAD_DATA_DIR>/claude-plugin`, `claudeThreadPlugin`), a manifest and
a link per skill, which Claude Code 2.1.335 loads as `mako:<name>` (alias
`<name>`); a skill written while its session runs is linked and taken by
`reloadPlugins` (`ProviderLiveDriver.skillsChanged`). Every harness hears
the skills it doesn't load itself in Mako's note as the `skills` block
(`skillsBlock`, `unloadedSkills`: one line each, `name: description`, and
`skill read` for the instructions, within 2,000 characters), a standing line
said once and again when it changes, so a Thread skill made mid-session is
named at the next message. It reads kept snapshots (`SkillSnapshots`), read
again only once a skill is written through Mako (the `skill` tool, a sync,
the account follow) or ten minutes pass. A cold note reads skill names and descriptions
from manifests in bounded groups. It skips command availability checks and package
hashing. The full registry still reads the package for sync and explicit references. A user skill new to `~/.agents/skills`, from the account or made on this
device, is also copied into those two harnesses' own user folders once, only
where they hold none of that name (`SkillAccount`, `tools/skill-account.ts`);
a copy the person removes from one isn't put back. `disable-model-invocation: true` marks a skill
`manual`; a typed reference is that invocation and carries it like any other.
A body is carried once per conversation (`skills.resolve` in
`src/state/skills.ts`), later mentions point back; the key is the
conversation the send continues on the same harness, and a handoff, a move
or a fresh start begins with nothing handed. Names are read from the user's
words alone (never a referenced thread's title), need a letter (`$5` is
prose), and a host that cannot resolve them keeps the draft with the reason
rather than sending the bare token. The draft's chip says the route without
taking width (a dotted underline for a handover), the transcript chip adds
the source's mark, the menu row names the source, and Settings > Skills is a
matrix of skills by place — a filled dot is a copy the provider loads
itself, an outline is a provider that is handed the skill, a caution dot is
a copy that drifted from the listed one (`SkillOrigin.hash`), and a dot
opens the install, replace or remove for that one cell, previewed first.
`scripts/test-skill-references.ts` covers the rule, the items and the round
trip; `test-skill-ui.tsx` covers the matrix and both chips.

An agent changes skills through the `skill` tool on the `mako` server
(`tools/skill-tool.ts`, `contracts/skill-tool.ts`): `list` names what this
Thread reaches and whether its harness loads each itself, `read` gives one's
instructions to any harness, and `create`, `edit` and `remove` act in three
scopes. A Thread's own skill (`skills/` in its data folder, gone with it) is
written at once; the project's (`.agents/skills` in the Thread's checkout) and
the person's (`~/.agents/skills`, which follows the account and is spread to
Claude and Antigravity at once) are config proposals (`ConfigProposals`, kind
`skill`, kept in `<dataRoot>/proposals/skill.json`), approved on their Inbox
card, which shows SKILL.md as a form: its name and description as fields, its
instructions as paragraphs. With the person's "Agents
may add skills" (`agents.addTools`, which follows the account) they apply at
once, but an agent's third removal in ten minutes still waits for the person.
A skill whose text looks like a key is refused; a removed one goes to Mako's
backups (`<dataRoot>/backups/skills`, where skill sync's replaced copies go
too, never beside a harness's folder). `scripts/test-skill-tool.ts` covers it.
An agent proposes the rest of the person's config the same way, each a kind of
`ConfigProposals` kept in `<dataRoot>/proposals/<kind>.json`: a server on Mako's
MCP list (`McpProposals`, kind `mcp`), a rule (`memory_save` with `rule: true`,
`RuleProposals`, kind `rule`: the lesson becomes a line of its scope's layer, a
`folder` one the project's, `you` and `you-folder` the person's, or replaces the
line `replaces` names) and a hook (the `hook` tool, `HookTool`, kind `hook`:
list, add, edit and remove a harness's hooks, each change previewed through
native authoring as Settings previews it, its `base` the file's revision, and
applied only while the file is still that revision). A server on Mako's list may
be a project's (`McpListServer.project`: its GitHub repository's key, else its
repository's common folder here, `folderProject`), which reaches only Threads
there. One Inbox card shows every kind but automations' (`ConfigProposalCard`,
`mako:config-proposal`, `ProposalCards`): where it applies, by the project's
name with its folder (shortened with `~`) in the tooltip; the agent's reason; the
change as a form, never a file's lines; and a server's values by name only. The
host sends each kind's `ProposalForm` (settings by label, prose as rules or
paragraphs, both sides whole) and `proposal-form.ts` marks it in place with the
automation form's pieces (#2170): a rule reads as prose in the interface's font
("Adds a rule: …"), a changed one with the rule it replaces struck and quiet
under it, a removed one struck, the rules it leaves folded under it; a server's
or a hook's settings are labelled fields, its command or address the only inline
code. A monospace `+` line diff was the rejected look: proposals read like a
form. The proposing Thread's own card over the composer never approves
unseen but is no dead end: Review the change opens the Inbox on that proposal's
row, selected, so its change and Approve are under it (`reviewAgentProposal`),
beside Decline. Each kind has its
own "Agents may …" switch at its point of use (`agents.addServers` in MCP
servers, `agents.editRules` in Memory, `agents.editHooks` in Hooks and commands,
beside `agents.addTools` in Skills), off by default and following the account;
a run of removals of any kind (`RemovalHold`, shared with `skill`) waits for the
person whatever they say. `scripts/test-config-proposals.ts` covers the kinds,
`test:proposal-form` how a card reads each, `test:automations-ui` their cards.
Settings › Skills & hooks (`history-section.tsx`, `BackupHistory` in
`tools/backup-history.ts`, `mako:backups`, `mako:backup-restore`) lists what
those backups and native config's (`<dataRoot>/backups/native-config`,
`AuthoringFiles`) keep, newest first, by kind and where each goes back to.
Restore writes one back over what's there now, which is kept in turn, so a
restore is a change of its own: a skill's folder moves into the backups and
the copy is copied back (and stays listed), a file goes through the one
writer every edit of Mako's goes through, checked against what it holds now.
Only an id the list named is restored. `scripts/test-backup-history.ts` and
`scripts/test-history-words.ts` (each row's kind, place under `~` and time) cover it.

Context reaches an agent in one format, `src/lib/context/`. A chip in a
draft is either typed text a catalog resolves (`@path`, `@thread:…`,
`/skill`) or a record in the draft's context bucket (`useAttachments`)
placed by its anchor `@ctx:<id>`: a file, a snapshot Mako made (terminal
output, conflicts, the branch's pull request, app setup), or a `detail`
(`src/lib/context-detail.ts`: a comment on lines, a picked element, a quote
of a reply, a pull request), with bytes beside it where it has them.
Anything on screen adds one with `addContext` (`src/state/composer-context.ts`).
At send `writeDraft` puts a marker where each chip stood,
`[Comment 3: review.ts:200–208]`, and one `<mako_context version="1">`
block at the end with an `<item>` per number: attributes for the reader and
for Mako, a body for the agent (`wire.ts`, `kinds.ts`). A plan and a skill
are items for the whole message. Words can't open the block and bodies
can't close an item: those tag openings are escaped (`escapeTags`). The
transcript, Reuse, Edit, copy, a restored send and the queue all read a
message with `readSent`, which also turns a prompt from before the format
(one appendix per kind: `[Attachment N]`, `[Referenced conversation N]`,
`[Skill …]`, `<mako-plan-context>`) into the same shape, and `sentDraft`
turns it back into a draft. Adding a kind is a detail schema, a writer and
reader in `kinds.ts`, a chip in `reference-chip.tsx` and a glyph; nothing
else branches on it. `scripts/test-context-wire.ts` and
`test-context-kinds.ts` hold every kind's round trip and the old formats.

A file in a draft is a reference from the composer to the harness, never
its bytes. `stageAttachment` (`src/lib/attachment-staging.ts`) stages one
with a path on this Mac by that path (a clone, `workspaces/staging.ts`) and
one without (a paste, a capture) 510 KiB at a time (`stageFilePart`), so
the window never reads or encodes a whole file and no call carries more
than a piece; the draft holds the staged path and an object URL for its
chip. The message carries the path (`promptAttachment`). The host keeps the
file before it admits the message: `LiveAssets.hold` hashes it as a stream
and clones it under `<sha256>-<name>`, or only restarts its times when the
store holds that hash already, and `retainPrompt` under the same request ID
then swaps the path in with no file touched, since admission runs in one
turn (`holdAttachments` in the `mako:live-prompt`, `live-continue`,
`live-start` and steer handlers; a caller that doesn't hold still works,
and pays the copy as it's admitted). A message that carries `data` (the web
app's, which has no path to stage from and stays under its 700 KiB budget;
a cloud move's; an older window's) is kept the same way, decoded a piece at
a time, and keeps its bytes for the harnesses that take them inline (ACP
image blocks, Cursor, OpenCode); Claude's SDK needs base64 and encodes it
from the kept file as it's read, a step at a time; Codex takes the path.
What a message is known by (`promptFingerprint`) is still what it came as,
so a retry is the same message to a host from before this. In the
transcript a read is kept by its conversation, path and purpose
(`src/state/transcript-media.ts`: a row scrolled back or a Thread reopened
draws at once; a file the agent may rewrite is asked again once the
conversation has moved, and soon while it works), and a large picture alone
draws the host's `inline` rendition rather than the original
(`lonePictureUrl`; `MediaRenditions` keeps a picture's renditions by its
content's hash, so the staged file and the kept one share one, and
attaching a picture asks for it ahead). The original loads in the lightbox.
Every picture that zooms in place zooms through one surface, `ZoomImage`
(`components/viewer/zoom-surface.tsx`, its math and gestures React-free in
`lib/zoom-pan.ts`): the lightbox (and so every picture in the transcript, an
attachment, `show`, the web app and the share page, which all open in it),
the Files view and a changed picture's before and after. It zooms as Preview
does: a trackpad pinch (Chromium's ctrl-wheel, Safari's gesture events) at
the cursor, two fingers on a phone at their middle, a double-click or double
tap in at that point (to actual size where that's a real step in, to twice
fitted otherwise) and out, ⌘+ ⌘− ⌘0 while the lightbox or the picture has
focus, and Fit and Actual size above it. Zoomed, a two-finger scroll, a drag
or a finger pans it, an arrow pans before it steps the gallery, a flick
coasts, and its edges and a pinch past its bounds resist and spring back
(critically damped, from where it's drawn; at once with reduced motion). It
never zooms the page or the window: the wheel and the keys are prevented
only when the picture used them. A new picture or a closed viewer starts
fitted. A pinch out on a picture that opens the lightbox (a transcript
thumbnail, a reply card's picture, a share page's) opens it
(`usePinchToOpen`, `PinchOpen`): a trackpad's small wheels add up until
they pass 24 px, and a pause of more than 240 ms between two of them starts
a new pinch. The pause is read from the wheels' own stamps, not a timer, so
a busy page that hands them over late still opens. The rest of that pinch,
made before the lightbox was, never zooms what it opened: it opens fitted. In
the lightbox, one pinch is the wheels made within 140 ms of each other, by
their stamps too: a page that hands a pinch over late may let the picture
settle part way, and the pinch's next wheel carries on from where the pinch
had got to, so the point under the cursor stays under it. Two fingers spread on
it on a phone open it too: Chrome there sends no gesture event and no
ctrl-wheel for them, only touches, so the picture reads its own touches and
takes no pinch of the page's (`touch-action: pan-x pan-y`, one finger still
scrolls). On a phone (a finger and a screen under 768 px,
`usePhoneViewer`) the lightbox is the whole screen, as Photos' viewer is,
with no Fit or Actual size (a pinch and a double tap do both), and a fitted
picture pulled down follows the finger, shrinking as the viewer fades
behind it; let go past 110 px or flicked down, it closes the viewer, and
otherwise springs back (`ZoomHost.pull`, `ZoomPullContext`). A zoomed
picture pans instead. On an iPhone two fingers send pointers and Safari's
gesture events both: the pointers zoom the picture and the gesture is held,
so the page never zooms under it.
`scripts/test-zoom-pan.ts` and
`npm run test:image-zoom-ui` hold it.
A preview that fails to load (a picture, video, sound, PDF or Office file,
inline or in the lightbox) is read again once by whoever read it, for a URL
a restarted host or a rewritten file can't have spoiled
(`PreviewRecovery`, `components/viewer/preview-recovery.ts`); after that it
says so with what can be done (`PreviewFailure`): Try again, Open original
(its own app, `mako:reveal`), Show in Finder (`mako:reveal` with `folder`),
or Download for bytes only the transcript holds. `test-media-serving.ts`
holds the readers: a window's signed URL never expires, the gateway's does
and is refused once it has.
`tsx --tsconfig tsconfig.app.json scripts/test-attachment-pipeline.ts`
holds all of it and prints what sending a 10 MB picture costs.

A picture in a draft can be drawn on before it's sent: Draw in its tile's
preview on the desk, a tap on its tile in the web app. The editor
(`components/composer/image-markup.tsx`, its code read only when it opens
through `image-markup-slot.tsx`, never with the window) has a pen, arrows,
rectangles and words in five inks (`--ink-*`, the picture's and not the
theme's), undo and redo. The marks are kept in the picture's own pixels
(`src/lib/image-marks.ts`), and one painter draws the view and the file, so
Done hands back a PNG at the original's size with what was drawn in it. On
the desk it takes the attachment's place through `add(files, replacing)`:
the same record, anchor and number, staged as any file is; a staging that
lands after a replacement leaves the replacement alone. In the web app the
new picture is read as any picked file (`readPicked`). Keys: Esc cancels,
⌘Z and ⇧⌘Z undo and redo, ⌘↩ is Done, P/A/R/T a tool, 1-5 an ink; under a
finger the picture takes the screen, Cancel and Done above it and its tools
below at 44 px. `npm run test:image-marks` holds the model, and
`test:image-markup-ui` draws, undoes, cancels and sends on the mock desk and
the phone, light and dark.

The textarea holds each chip's label (`@`, which its mark covers, then its
words: `draftView` in `src/lib/draft-view.ts`), never its token or anchor,
which stay in the saved draft. A conversation's token is 50 to 100
characters of ids, and while it sat in the textarea as transparent text
under its title, the rest of it read as blank space the caret walked
through one character at a time, and a long one split the chip across two
lines. Offsets cross between the draft and the labels only at the
textarea; a label is one unit for the caret, Backspace and any edit
reaching into it, and an edit over a selection is read with the selection
taken at `beforeinput`, because comparing texts can't tell typed
characters from a label's own. Words typed or pasted straight after a chip, and a
chip pasted straight before words, get a space between them in the draft
(`editDraftView`): a token runs to the next whitespace, so a letter against
an anchor would make it an unknown record's and lose the chip. Over a selection, what the replacement
leaves as it was stays, but never a letter a pasted anchor ends with: the kept
text can't start inside a word of the replacement. Undo and redo are the draft's own
(`src/lib/draft-history.ts`): the textarea's text is set from the draft whenever
a label comes or goes, and setting it wipes Chromium's undo, so after a pasted
chip ⌘Z did nothing. Each composer records its draft's edits as steps of what
changed (where, what went, what came, and the selection before), never the
whole draft: typing and deleting run on until a new word, a second's pause or a
caret move; a paste, a chip put in or taken out, a pick from `@`, `/` or `$`, a
suggestion taken and a restored draft are one step each; an IME composition is
one step, its commit. While an IME composes, the desk's composer leaves the
field alone: the draft waits for the commit, and a chip's space lands with it,
since setting the field's text or caret mid-composition breaks Japanese,
Chinese and Korean typed straight after a chip. ⌘Z,
⇧⌘Z (Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y off Apple), the system's `historyUndo`
and the desk's Edit menu (a cancelable `mako:edit` the main process runs in
the window; one the composer leaves gets Chromium's own undo) travel through them,
the selection put back each time, a chip's record with its chip. A draft
emptied elsewhere was sent, and its history goes with it. A draft keeps 200
steps and 200,000 characters of them at most, and 24 drafts keep any. The
phone's field has the same history (`web-client/field-history.ts`).
`npm run test:draft-history` holds the steps and `test:composer-undo-ui` presses
them on the desk and the phone. Copying writes the message as the agent
reads it as plain text, so another tool still gets every path, and the
records as rich text, so a paste here brings the chips back. A paste of
more than 12,000 characters or 250 lines becomes a text file chip, with a
toast to paste it as text instead; a pasted image is read from the
clipboard's items as well as its files. A conversation dragged from the
sidebar onto the composer becomes its chip there (`tab-drag.ts`). Before
the catalog loads a restored conversation reads `@Conversation`.
`npm run test:thread-references` covers conversations end to end.
The Output dock remains on Command-J and
in the command palette, not as an extra composer icon. Context usage is shown
only with an exact, usable reading; unsupported providers do not get an empty
ring. Chat activity uses one compact 20px mark and no redundant Responding row
while answer text streams. Thought-process details remain available without a
second animated status. The composer carries no Queue/Steer control: the
placeholder and the send button's icon say what Enter does, Cmd+Enter does
the other, and the preference is a row in Settings > Conversation. The
composer bar has no overflow menu either. Its `···` once held a compaction
control, saved messages, the history of switches, steering and approvals,
and End live session, and showed a days-old "Steering message not accepted"
to a person who had never opened it. Each has a home now or is gone:
compaction is in the context meter beside the composer, a message that
wasn't answered is its row in the transcript where it failed, a switch, a
steering message or an approval is a notice above the composer only while it
is under way or went wrong (`src/desk/notices.ts`), and an idle provider
closes itself after ten minutes. A notice that no longer stands is not kept
anywhere to be found later. The
desktop composer groups plus, the model picker, account access and the
effort, Fast and Plan controls the harness supports. At the end it keeps
the context reading (a running Session's ring, its popover the account's
windows and the context) beside the send it prices. In a narrow Reader pane, controls wrap above the send.
Console keeps one scrolling row. Where and how the work runs (this Mac or the cloud, the project folder
or its branch, the access level in words, coloured only for full access, the
Thread's Fins and relations) is a quiet status line under the box, each still
the control it was. The ring once stood at that line's end, under the box it
measures, which read as stray. The status line
gives way in a fixed order as the pane narrows (the centre can be 450px),
found by measuring rather than a width breakpoint (`use-compact-row.ts`):
where it runs and the access level drop to their glyphs first, the branch
second, and what still overflows scrolls behind a faded edge instead of being
cut off silently.

Settings keeps the current page mounted while you search. Results show the setting and its page. Enter opens
the first result, the arrow keys move through matches and Escape clears the query. In a narrow window, Sections
opens the page list above the same controls. General groups usage analytics and error reports under Privacy.
Devices & sync puts the signed-in device list before cloud setup. An account can have several devices without
access to cloud execution.

Settings › Projects is one page per project (`projects-section.tsx`, opened by `openProjectSettings`, the rail's
project menu and the palette's "Project settings: <name>"), the list grouped Active and Hidden (`hiddenProjects`).
It shows the folder, the branch new Threads start from, the recipe's setup and run commands, its values and carried
files, and the GitHub repository cloud Threads use (the folder's `origin`). The branch is the host's
(`<user root>/project-settings.json`, `ProjectSettingsStore`, by repository) and `WorktreeStarts.point` honors it
everywhere a start point is read, falling back to Mako's own rule while the branch is gone. A script edited there
goes, like every recipe change, to a new Thread as a request with the recipe attached (`changeWithAgent`); nothing
writes `.mako/*` from Settings. What every project shares goes above the list (`PROJECTS_DEFAULTS`). Open settings
file (Settings' footer, the palette) opens the current `preferences.json` (`mako:preferences-file`) in the person's
editor. `scripts/test-project-settings.ts` and `test-project-settings-page.tsx` cover them.

A recipe committed with the project (`.mako/recipe.json`) runs only once the person approved it as it's written:
whoever can push to the repository writes its commands, and Mako would run them as this computer's user, spares
before any Thread exists. Every read of a recipe that runs or carries anything takes the host's `RecipeApprovals`
(`readRecipe`, `projectRecipe`, `readProjectRecipe` and a machine's `runBaseSetup`), and an unapproved committed
recipe reads as no recipe with `unapproved` beside it: spares don't install, new worktrees carry nothing of it, apps,
checks, refresh and cleanup don't run, and its values stay out of agents' shells. An approval is the text's
fingerprint (`recipeFingerprint`: the recipe as written out, keys in order, so spacing doesn't count and any change
does) under the project (`recipeProjectKey`: its GitHub repository, else its folder), the last few texts of each
kept in the account's preference `recipes.approved`, so a cloud machine runs a committed recipe only as the person
approved it (it reads them, never writes, and reads again while one waits) and their other Macs don't ask again. A
recipe saved in Mako comes first. A draft is held the same way (`draftWaiting`): what an agent below full access
saves with `recipe_save` runs nothing, not even in its own Thread, and can't be published until the person approves
that text, so saving can't run through Mako what the harness would ask about; what the person saves in Settings and
what a full-access agent saves is approved as it's saved (`RecipeApprovals.vouch`), and a published version runs as
before. The places to answer are the card above the composer (`RecipeApprovalCard`, from `ThreadAppView`'s
`approval`) and the project's page in Settings › Projects (`ProjectRecipeState`'s `approval`, its row saying "Waiting
for approval"): every command, value and carried file, and Approve (`mako:recipe-approve`); the strip offers no setup
meanwhile, and the primer doesn't send agents to set up another. Agents see it in `app_status` and `app_start`'s refusal; one on full access may approve
with `recipe_approve`, since it can run any command unasked anyway, and below full access only the person approves,
since approving would run commands past the harness's own asking. `test-thread-processes.ts`, `test-app-capacity.ts`
(spares), `test-thread-worktrees.ts` (carry) and `test-recipe-setup.ts` (a machine's snapshot) cover it, and
`test-recipe-approval-ui.mjs` draws the card, an agent's draft and Settings.

A new Thread starts on any place the account has, from every client, read from one list
(`contracts/run-places.ts`, `placeList`): this Mac first on a Mac, then the account's other devices that run Threads
(Macs and machines of the person's own; never a browser or a terminal), those that can take one first and the most
recently used first among each, then the cloud when the account has it. A device's state is `deviceHealth`'s and
`needsMakoUpdate`'s, in one set of words (`placeLine`: "Online", "Asleep since 2:14 PM", "Mako closed since…",
"Signed out since…", "Off since…" for one that went without a word, "Never connected", "Needs Mako's update"; the
reason is the account's: the conversations' `quietWhy`, else the `/v1/devices` link's `why`); one that's quiet, never
connected or behind is listed with that line and can't be chosen (`choosable`). Every picker builds such a row with
one pure helper (`src/lib/place-fixes.ts`, `placeRowFix(place, now, deps)`; the desk's deps are `usePlaceFixes`, the
web app's `useWebPlaceFixes`): the one action this client can take that brings the device back, else what to do on
it, never a row that only says it's stuck. A machine this Mac set up over SSH is set up again from here
(`mako:machine-setup-again`, by its device in `machines.json`; `mako:machine-setup-known` lists them), which updates
its host, starts its service or joins it again; a Mac behind on Mako is asked over the account (`mako:device-update`
on the desk relays the gateway-allowed `mako:place-update`, which checks for the update and installs it once the
turns end, as Settings › Maintenance' Install once agents finish does), and `askDeviceUpdate` (`state/device-updates.ts`)
asks again every 10 s, the row reading "Updating…" until the account lists the device current. Waking a device is a
slot (`state/device-wake.ts`): `provideDeviceWake(waker)` fills it and every asleep or silent row offers the waker's
action; empty, those rows say how to wake it there. On the desk the composer's chip is the place picker (`NewThreadPicker` in `new-thread-picker.tsx`, loaded with the cloud start line's code,
over `PlacePicker`/`PlaceList` in `composer/place-picker.tsx`, whose rows, a checked one and an optional action each,
serve an open Thread's place too); `runPlaceStore.device` names a device chosen, and `mako:live-start` carries it as
`options.device`. Each online device's row says what a start there works in, read before anything is asked of it:
- **Its own folder of the project.** Another device's listed Threads say their project's identity
  (`ListedProject.identity`), the one the account records for a project folder (`projects.folders`,
  `settleProjectFolder`), so a folder holding more or fewer of its repositories, under another name, is the same
  project: a PC's `work` folder of docs, app and api and a Mac's `monorepo` of app and `server` (a clone of api)
  share two of the PC's three, more than half of the smaller set. `identityOwners`
  (`state/synced-project.ts`) finds, per device, the placement of its newest Thread there whose owner is there to take
  one; the row names that folder, choosing it keeps it (`runPlaceStore.owner`), and the start goes there as a listed
  project's does (`listedProject`). A Thread started there in its folder works without the repositories only this
  device's folder holds.
- **The project set up there.** A folder the device has no listed Thread in, whose every repository has a remote it can
  clone (`mako:folder-source`, `FolderSource`: one repository's remote, or a project folder's members, each its folder
  inside and its remote), offers "Uses its folder of this project, or clones its 3 repositories there" (`setUpLine`).
- **Exactly why not.** Otherwise the row says what's missing and can't be chosen (`unclonableLine`): "build-box doesn't
  have this project yet, and docs has no remote build-box can clone." Nothing it says reads as the device being away; a
  device that is away says so on its own line (`placeLine`).

`CloudConversations.route` takes the start (`#startOn`): without a listed folder it reads the folder's source and asks
the device for its checkout (`mako:place-checkout`, gateway-allowed). For one repository, `PlacedCheckouts.find`: one
of its folders, else a clone into its projects folder; a remote that's a path is refused. For a project folder,
`PlacedCheckouts.findSameProject`: its own folder of the project by the identity the account records (never a Thread's
worktree), else one holding each repository at its path, else every repository cloned into a new folder named for the
project, built beside its final name and renamed there once whole, `name-2` where `name` is taken, so nothing there is
overwritten and a start asked again finds the clone. A device on a build before this refuses a project's input, and
the start says it needs Mako's update. It then starts there in that folder with the person's options less this Mac's
(thread path, worktree start), and follows the conversation as that device's from its first batch, kept through a list
that doesn't name it yet (`STARTED_ON_LIST_MS`). A cloud start clones one repository, so a project folder's Cloud row
names its repositories and says to start in one of them (`CloudStartPlan` `project-folder`). The web app's New (a
phone's sheet, a laptop browser's form; `web-client/new-thread.tsx`, `PlaceSheet`) lists the same places in the same
words, a Linux machine as a Mac, and starts on any of them as on a Mac (`startOnDevice`); its projects are grouped by
identity, so one project is one group whatever each device calls its folder (`projectLocations`), a project only
another device has offers Set up on the chosen one (`deviceProjectCheckout`: the owner's `mako:folder-source`, then the
same `mako:place-checkout`), and a GitHub repository typed for a device it has no Thread in is found or cloned there
first (`deviceCheckout`). What reads a Mac's own settings in the browser asks a Mac that's on (`awakeMacs`), never a machine.
`test-account-devices.ts` and `test-web-client.ts` (the list and its words), `test-cloud-conversations.ts` (a start on
another device, a project folder's included), `test-device-moves.ts` (`sameProjectLookup`: the device's side) and
`test-cloud-start-ui.mjs` (the desk's picker: `?remote=same`, `project`, `project-partial`, `none`) cover it.

A Fin an agent places on a device (`agents_start` with `place: "device:<name>"`) works in the same folder. From a
repository, the device's checkout of its remote. From a project folder, which has no remote of its own, its members
and identity go in the start (`PlaceWorkspace.project`), and the device finds its own folder of the project or clones
it as above (`AgentsDeps.projectCheckoutOf`, `findSameProject`). A device says it takes these (`projectCheckout`), so
one on an older build is refused with "needs Mako's update" before anything is sent. A folder that can't be set up is
refused in the picker's words (`unclonableLine`) and the fix: "Studio doesn't have this project yet, and docs has no
remote Studio can clone. Give each a remote Studio can clone, or leave place out to start it here."
`test-fins-placed.ts` (`project-folder`) covers it.

A new Thread's Cloud choice says before the send what its start starts from and what stays here
(`mako:cloud-start-plan`, `CloudStartPlans`, `cloud-start-line.tsx`): "From origin/main · 3 uncommitted files and 2
commits stay here" with Bring them, read as Cloud is chosen and again as the folder's Git moves. Bring them is asked
per start (`runPlaceStore.bring`, `CloudPlacement.bring`): the folder's checkout, captured as a cloud checkpoint takes
it (`CloudStartPlans.capture`, `captureLeaving`: ignored files, secrets, dependency and build folders and files over
8 MB stay here, said in the checkpoint's words; an unpushed commit holding a secret brings nothing, Can't bring them),
goes to the cloud Thread and is laid on its machine's clone by `mako:move-stage` with no sessions, before the harness
starts there; the folder keeps its own, and the entry remembers the hash (`brought`), so a start asked again never
lays it over the agent's work. A repository no machine can read says so first with its one fix (Give access to Mako's
GitHub App, or Run on this Mac where the person's own GitHub account can't read it), its access kept ten minutes once
open and a few seconds once refused; a folder whose remote isn't on GitHub lists the cloud's row in the picker with
why, and it can't be chosen. A project with no recipe, one that doesn't read, or a last cloud build that failed offers Let an agent
set it up (`startProjectSetup`); the account builds the snapshot again as soon as a version is published, so no second
press follows, and a snapshot behind its published version offers Build. `test-cloud-start.ts` (real repositories,
captured and laid through the router) and `test-cloud-start-ui.mjs` cover it.

### Settings

The desk has one Settings window. Its four groups share the same search and command palette index.
On narrow screens the section menu folds away beside search. Selecting a result brings the page into focus.
Typing alone keeps the current page mounted so an unfinished edit stays put and a disk search costs no disk reads.

| Group | Pages and controls |
| --- | --- |
| Agents | Accounts holds Mako, GitHub and provider sign-ins and model connections. Models holds defaults, limits and Fin selection. Usage shows quotas and costs. Rules & memory holds personal and folder instructions, lessons, Apex notes, account rules by role and cloud instruction files. Skills & hooks holds reusable instructions, commands, hooks and earlier file versions. Tools & MCP holds servers, their sign-ins and services. |
| App | General covers the editor, privacy, background sync, notifications, sound and conversation behavior. Appearance covers theme and chat display. Shortcuts covers Appshots and keys. |
| Work | Projects holds clone location and each project’s setup, files, variables and recipe. Git covers commit messages, attribution, cloud pull requests and worktrees. Integrations covers local browser, screen and simulator access, API keys, cloud access and UI extensions. |
| Mako | Devices & sync covers pairing, offline reading, handoff and sharing. Storage covers disk use, retention and cleanup. Maintenance covers updates, version information and diagnostics. |

Links from Changes still open Git at commit messages. Models links to the account rule editor. The old
`rules#skills`, `integrations#mcp-servers`, `projects#git` and `maintenance#storage` links follow their controls.
 Each section lists its settings in the order drawn
(`SettingsSection.rows`: the name, other words for it, and an anchor where the name isn't one), and each is reached
as `section#anchor`, the same deep link a group always had (`git#commit-messages`): the palette lists every setting
by its name and words (`settings-items.ts`), Settings' own search lists the ones it finds under their section and
opens a match on Enter, and a line elsewhere names its row (`transcript#keep-awake`). A `SettingRow` carries
its anchor (`data-setting-row`, its name's `settingAnchor` unless given); a group drawn otherwise is found by its id
or its heading's whole name (`findSetting`). Landing scrolls it to the middle of the pane and lights it a moment with
the selection's tone, no border (`revealSetting`, `data-setting-reveal`), again each time it's asked for.
`test-palette-rank.ts` and `test-settings-rows.ts` (every listed setting is drawn where its link lands) cover it.

The desktop right panel starts on Changes and remembers the last pick. An Apex or a Thread
with Fins puts Overview first and remembers a separate pick for that Thread. Background work
without Fins offers Agents after Files. The number shortcuts follow registration order so a
new Fin never reassigns a key. Overview puts each question before its source and answer controls.
On desktop, Show more reveals the remaining questions. Edit Apex opens the name and description
together. A different device shows read-only details. Plan, Rules and Apex messages share
one row beneath the work. Stop all Fins sits separately and asks for confirmation.
On a phone, opening the summary gives decisions the full conversation area.
Scroll through every pending question and plan item without another tap. Back to
conversation returns to the same Thread. In the project pull request list, the reason sits above the title even
at minimum width. Click the title or press Enter on a selected row to open the diff.

More panels offers Control on the desktop for a browser or app preview. Its tab appears
when this conversation has a control source. More panels also offers Setup for a Thread's
environment on desktop and laptop web. Pending requests bring its tab forward. Neither
change takes over the current panel, and a chosen tab stays until another is selected.

Setup is what each place a project's Threads run in has for the project:
Settings › Projects › a project › Setup, a Setup tab in a Thread's side panel
showing that Thread's own place, and the phone's Settings. A
segmented control picks the place (this Mac, each device, Cloud); six parts
follow in a fixed order (Needs you, Code, Files, Accounts and secrets, Tools,
Services), and every row ends in one dot and a few words against its source
(`syncWords`: "Synced 2 d ago", "Mac's is newer" with Send, "Copy · 3 h old",
"Waiting on you", "Not here" with Add, "Didn't copy: couldn't be read" with Retry,
"Stays here"), never colour alone. Every row is a borrowing grant or lease
(`@mako/protocol/borrow`), an agent's ask, or a place's own reading (the
recipe's carry, prepare and processes, sign-ins and saved keys by name), and
`setupView` in `@mako/protocol/setup` (re-exported by
`@mako/host/contracts/setup`) derives them all, with `SetupViewSchema` for the
page, so the host (`workspaces/setup-view.ts`), the mock bridge and the
account's broker answer one page by one function. The host reads this device's own brokers (the worktrees' checkouts, the
saved secrets) and the account's (`/v1/borrow/*`), and sends each answer and
Stop back to the broker that holds the ask or the grant. Agents propose; only the person's tap adds: an ask is in Needs you, in
the Inbox and above its Thread's composer, and Keep, Add to setup and the Add
menu draft the recipe change in a new Thread for the person to send. No value
is ever shown. `packages/protocol/test/setup.mjs` (in `test:protocol`) covers the
rows and words; `npm run test:setup` the host's readings and brokers.

An Apex's Overview lists its messages with the other Apexes for a week, below
its Fins (`BetweenSection`, `Apexes.between`, `mako:apex-between`): when,
which way and with whom, the kind, its first words or task, and where it stands
(held, owed, answered), each row opening the Thread it's in, with no Retry since
the account sends again by itself. Heard messages are kept that week
(`BETWEEN_APEXES_MS`). A message from another Apex is one divider line in its
recipient's transcript, "From Mobile · handoff" with its task, then its words,
read back from the header its agent reads (`mailWords`, `ApexMailLine`; a handoff
between two Threads of one host reads the same). Its sender's transcript draws its
`agents_send` to an Apex as one line where the call returned (`apexSentCall`,
`ApexSentLine`): "Handed off to Backend" with its task, its first words, and where
it stands as that Apex's Between row says, never the agent's prose: held here,
held by the account while the other's device was off as it took it (the outbox
keeps the account's answer a week, `settleMailOut`), delivered, answered, with
Open Backend while that Apex is on this device. A handoff stays drawn when its
turn folds; an ask or an fyi folds into the turn's line like a message to a Fin.
On a handoff, the recipient's line offers Reply (this Apex's composer) and "Send
it back to Mobile" (`mako:apex-send-back`, `Agents.sendBack`): the person's
decision, so the handback rule doesn't stop it. It goes as a handoff answering
the one it came as, keyed by it so a repeat is the same send, here or through the
account; its chain keeps root and hop less the Apex it returns to, so that Apex
can't hand it straight on again, and its header says "sent back by the person"
with no reply owed (`mailHeader`'s `back`, `sentBackMail` on both ends). The task
leaves the first Apex's queue if it hadn't started, or that Apex is told once.
`test-apex-mail-line.ts` and `test-routed-transcript.ts` hold the lines. On the
phone the Apexes come first, Needs you, Running and Done today, each group shown
only when it has rows (`ApexGlance`), and its + opens New Apex: Name, What it
handles and Folder, made on the Mac through `mako:apex-create`, with no device
field (`NewApexSheet`). `test-between-apexes.ts` holds
them. A description an Apex proposed (`ApexProfile.proposed`) is a card under its description in the Overview,
"Proposed by Mobile", the words it adds and drops (`wordDiff`), why, then Use this, Edit (its words in the field) and
×, and a row in the Inbox's Proposed with Use this (`DescriptionProposalRow`). A Fin Mako placed on another device
names it on its row, and its tip says why (`ChildSpec.placedBecause`, kept from the start's answer; a caller's own is
dropped). `test-apexes.ts` (Use this and ×) and `test-apex-description.ts` (the word diff) hold them. An Apex's rail row counts what it holds, owes and queues
(`ApexEntry.health`, `Apexes.healthOf`: messages from other Apexes queued for its next turn ↘, asks and handoffs it
took and hasn't answered ↗, its Fins waiting for room), only what isn't 0, faint, its tip in words (`healthWords`);
the host lists the Apexes again when a count moves (`Apexes.healthMoved`, at each turn's end and each message kept).
Pause all (`LiveConversations.pauseAll`, `mako:pause-all`) is one row in the rail footer's menu and one button in the
phone's Apexes header (every Mac running an Apex): every turn here stops as the person's Stop does, every waiting
message pauses (`stopHolds`), and while it stands what anyone but the person sends waits paused, so the mailboxes keep
holding; Resume (`mako:pause-all-resume`, all or one Apex's conversations) sends on exactly what it paused. "Do this
first" on a Fin's row (`Agents.first`, `mako:agents-first`) is the person's alone: that Fin is Now (`priorityOf`'s
`first`) until its work ends. `test-between-apexes.ts`, `test-leases.ts` and `test-rail-health.tsx` hold them.

## Opening a project

In **By project**, the name opens a page beside the rail. The leading mark folds the group,
the plus starts a Thread there, and each Thread still opens directly. The project has no
conversation of its own. The desktop parks the workbench as it does for the Inbox. Escape
or the close button restores it and returns focus to the project name. On the web, including
the phone's **Projects** list, the address names a listed Thread so the folder stays out of
the URL. Back from a source Thread returns to the project. If the anchor leaves the listing,
the page offers Back instead of guessing another folder.

The title and section headings share the left gutter of the Inbox, Automations and Pull requests
(`ListPage`). Requests come first. Project work uses the rail's Thread and Session identities.
Opening a request takes the person to the original Thread, where its access controls still apply.
A decision opens its source evidence and owner. A history pointer links to its Thread only
when the revision matches the shared finding and the Thread is still in the project. Opening
the Thread does not resolve the original excerpt. Only the local desk reads saved project instructions
and lessons, excluding global and superseded memories. Project facts come from the selected
Thread's host (`project-coordination.md`). Refresh, reconnect and returning to the page read
again. A failed read keeps the mounted page's previous answer with a warning. Changing account
or anchor discards it.

The integration queue appears only when a host supplies one. A combined failure is explained
once when every member passed alone on the same base in that batch. Review test results shows
the combined candidate and the individual retests. Queue history holds the identifiers and
commit links for copying. Shared queue findings name the change and destination, with the
test summary and revision under details. A passing test never implies publication. This projection has no
write actions. A missing queue supplies no information about whether work is waiting.

The project name no longer toggles its Threads. The chevron uses the existing fold preferences.
If the device hint cannot fit, the button keeps it in its description and tooltip. A folder
picker still chooses the destination for a draft. Project settings still edit the folder.
Neither is a store for decisions. The page uses the existing list navigation and reads one
snapshot through the Thread, without copying pending work into another store.

Use `?mock&app=rail` for the desktop and `/scripts/web-desk.html?webapp&coordination` on the
fixture server for the wide and phone forms. Both use synthetic queue results.

## The calm rail

The left rail at rest draws a row's fin, its title and its time, and nothing else; the rest is under the pointer, on
selection, or in the row's tip (`rail-tip.tsx`). A Thread row is 28 px: the fin (`LiveMark`, 18 px, harness badge),
the title in 14 px fading at its edge (`.rail-fade`) and a trailing slot (`RowEnd`). The title uses 80% ink,
full ink when open, unread or waiting on the person, and muted ink once Done. The slot holds the status glyph the person set
(`WorkGlyph`), then the time, or "Failed" in faint grey. Under the pointer the slot gives way to Done or Reopen, Archive and `⋯`.
The scroll fade uses layout positions so a row gliding away from the edge cannot carry the fade into the list.
A Thread whose ended turn left only a process running (a dev server) keeps its idle mark with a faint terminal glyph
after its title, and its tip names the process (`docs/updates-and-exit.md`, "Processes agents leave running").
The row lights up and shows its actions together, even when Windows reports no hover capability.
Moving onto an action dismisses the row tip so the button can show its own label.
The branch, worktree, Sessions, setup purpose, pin, app and the Thread's handle went to the tip. The top rows are quiet with one count,
the Inbox's in the attention hue; Pull requests and Automations say theirs in their tips, and an automation whose
last run failed since Automations was opened counts in the Inbox (`failedAutomationRuns`), as a proposal does
through its agent's ask. Customize sidebar (`prefs.railNav`, Setup hidden at first) is in the rail header's
`⋯` and a right-click on the top rows. The header names the view in use ("Apexes & Threads", "By project", …), and its
Search, Filter, `+` and `⋯` show under the pointer.

The chosen view, density, sort, folder scope, harness filter and Customize sidebar choices follow the account
independently. “This folder only” uses each window’s current folder. Focus, search, scroll and panel sizes stay local.
A desktop takes these choices from its host, including cached offline edits. It never offers an old window’s
unowned choices to an account. An upgrade keeps the old local view for signed-out use. A missing account
choice uses the default without writing it back. The host includes its existing opaque preference storage
partition on desktop reads and announcements. This keeps path-only pins, hidden folders and local placements
separate on account switches. It also lets the host reject an edit still in flight from the previous sign-in.
The partition and paths stay off the account. Older clients omit the optional check and older hosts supply no
partition, so both ends need the update for those protections.

For a Thread running on another computer, the owner lists its project separately from its working directory.
The rail uses that project for grouping, search and the focused folder, including when the Thread opens from an
offline copy. The working directory still names the actual checkout. An older listing without a project falls back
to that directory. When neither is known, the Thread stays in Other sessions. A group listed only by other
computers names its device or says “Other devices”. Other sessions ranks with the projects when it
includes a listed Thread, even if the same group holds local scratch work. Local scratch alone stays last.
The desk skips local checkout and avatar lookups for those folders. A matching path or harness ID on another
computer cannot hide a different Session. Shared Sessions still fold by Session ID.

Another device's Threads stay where they were filed while that device is away: asleep, Mako quit or restarting, or
this desk's own link down. The account keeps listing them, each marked as on a device that's away and read from its
copy in the account. A heading that pairs another device's checkout with this one's keeps that pairing (its owner
proved it, `state/project-links.ts`) for as long as the account lists the same Session at the same placement. An away
owner can't prove a new pairing and isn't asked to, and a new Thread doesn't start there until it's back
(`availableProject`). A withdrawal, a changed placement, another account or a sign-out ends the pairing at once.
A desk that starts while the owner is already away has no pairing to keep: rows that carry their project's identity
still go under this device's heading of the same identity (below), which needs no proof, while starting a new Thread
on that owner still does. One opened reads from its copy at once: the host sees the account's word that its owner is
quiet and doesn't ask the owner first (`CloudConversations`, `#offCall`). Before this, the pairing ended the moment the owner went quiet, so a restart of the Mac moved every one of its Threads
off this device's project headings into headings of their own, which read as the Threads vanishing.

Every Thread of a project is under that project's one heading, wherever it runs, by the project's identity on every
device (`@mako/host/contracts/project-identity`). A repository is its `origin` remote without the scheme, user, port
or `.git`, lower-cased (`github.com/acme/shop`), then the folder inside it, so https and ssh spellings are one project.
A project folder of several repositories, which is no repository itself, is named when first seen by its first
repository by identity with `/..` after it (`github.com/acme/mako/..`), whatever order its folder lists them in, and
keeps that name: the account records it with its repositories (`projects.folders`, `settleProjectFolder`). A folder
on any device takes a recorded project when they share a repository and more than half of the smaller set, or share one
and the folder has the name the project was first seen in. So a repository added that sorts first, one removed, and a
device holding some or more of them keep the identity, while two projects that share one library stay two. A folder
two recorded projects would take goes to the one it shares the most with, then the one first seen in a folder of its
name, then the one recorded first; neither record changes. The records always fit one preference (64 of them, in its
16 KB, `fittedProjectFolders`): room is made by dropping the oldest that no folder on this device is named by, never one
it is, and a device that still names a dropped one records it again. The host writes them on its own, so one the account
refuses is logged and never said to a window (`UNSAID_PREFERENCES`). Each answer rests on the files it was read from (each
repository's `config`, a linked worktree's `.git`, the folders a project folder's walk read): asked again over two
seconds later it's checked by `stat` alone, and read again where one changed, so a changed remote or a repository
added or removed regroups the rail at the next listing. The host reads each folder's
identity from its Git files (`ProjectIdentities`): a folder in a Thread's worktree as the folder it stands for, a Git
worktree Mako didn't make as its repository, and a repository inside a project folder this device works in as that
project folder. The owner lists each Session's project with its identity (`ListedProject.identity`, link version 43),
and the rail lists folders of one identity under one heading (`project-names.ts`, `FolderMap.same`): this device's
folder where it has one, so a new Thread starts here, and otherwise another device's. So a worktree whose record
this device lost, a clone the person made by hand and another device's checkout never get headings of their own,
and a branch's folder is never a project. The same repository cloned on its own, outside the project folder, is its
own project. A folder with no identity (no remote, one only this device reaches, the home folder, a folder of more
than twelve repositories) is grouped by its path, as before. Older Cloud copies and the account's Thread index ask
by the same identity (`projectKeyOf`), for projects on GitHub.

A heading with no folder of this device's says its identity's name (`projectIdentityName`: `tools` for
`github.com/acme/tools`), never the other device's folder, which can be a worktree named for its branch. A project
folder's identity names only its first repository, so its heading says the name the account recorded with it
(`projects.folders`, the folder's name where it was first seen), on every device and whatever this device's folder
is called: a Windows PC's `mako` folder and a Mac's `platform` folder of one project are both headed `platform`. One
recorded without a name keeps the folder's own name.

Another device's row can arrive without its project's identity: its owner hasn't read it yet, it came over a link or
the account's list from before identities (link version 43), or from the copy the account keeps. A row of that device
inside a folder it listed as a project folder of several repositories (a Thread in one of its worktrees, listed by the
repository inside the project folder) files under that project folder, as its owner's host files it
(`elsewhereIdentities` in `project-names.ts`). One with nothing to go by keeps a heading of its own: a cloud machine's
clone of one repository on its own, or a folder a cloud machine lists from another device it can't read.

A heading's "Older Cloud copies" are its project's, from any folder of it (a worktree or clone since removed too), not
only from the heading's own folder. A project with only Cloud copies of this device's older Threads (its folders here
gone, or none of its Threads listed) gets a heading of its own, marked "Cloud copies", with no folder to start a
Thread in (`CloudProject`, the `projects` request of `mako:cloud-history`, `withCloudProjects`). Its newest copy is
older than anything listed, so it rests behind "N more folders" with the other cold projects. One only another
device's rows head offers its Cloud copies there rather than getting a second heading.

A Windows harness can report its folder in the extended spelling (`\\?\C:\…`). The rail and the listing look its
worktree up in the plain spelling Mako records worktrees in, so the Thread files under its project, not under the
worktree's folder name.

Thread pins follow the Thread ID, including when the visible Session changes or the other computer has only a live
row. A pinned Apex without a catalog entry takes a full row above the folders. Older path pins and native rows
without a Thread ID stay local. Project Settings lists Windows drive roots as well as Unix roots.

Inside each project the desk sorts local and remote Threads together before showing the first four.
Latest activity and the row’s age use the person’s last message or steer when known, even if an older
device reports a later journal write. A Session without a known message keeps its file or listed activity
time, or its start if that’s all it has. A folded Thread uses the latest of its Sessions’ times. For a parent
with quiet Fins, only the person’s latest message or steer across those Sessions and the latest Fin start
count. A Fin report alone cannot bring an old parent to the top. Pinning a row, paging it back into view or switching
between By project, Apexes & Threads, Show Fins, Recent, Archived and a search keeps that age for both
catalog and live rows. Recent, Updated and the quiet-week cutoff use the same clock. While Fins work,
a known message still takes precedence over a journal write. The tip names the source and gives the local
date and time. A crossed-out monitor replaces the place icon while the device is quiet. Its reason and
last contact appear separately in the tip and spoken label. Device contact never dates or ranks a Thread.
A busy row can hold its place until it settles, and the order holds under the pointer. Newest first uses
the Thread’s first Session. By name uses the displayed title. These orders also apply to the Threads list
and search results. Apexes keep their own sort. Opening a row selects it without pinning it.

Search this list (Ctrl or Command + Shift + L) looks across folders and agents on the current shelf, including
hidden, collapsed and settled rows and Sessions whose folder is missing. Archived has its own search.
It matches the Thread name, each Session’s title, folder and agent, the device name and the Thread, Session
or live conversation ID. It keeps the full Thread together. Esc restores the previous view. Reset in Filter
and sort leaves grouping alone. Recent, Archived and rail searches start at 80 results and page by 80.
A search also adds Threads older than the rail lists, from the Thread index (`docs/thread-index.md`), each with the
words that matched; at the list's foot, a collapsed "Older Threads N" pages through the rest 50 at a time.
The command palette also searches Session titles and Thread IDs. Its Recent rows rank by urgency and then
age, and typed results by match quality with recency and prior picks as boosts. Its more button adds 60
matches for that group. Desktop Thread ages use the rail clock there too. The palette shows the project name
and device, keeping the other computer’s full path out of the result.

Only duplicate project headings add a short parent folder label. If those parents repeat or could show a
home directory, a number distinguishes the rows instead. Where another device lists one of them, each says its device
("Local" for this one's) and a number only among the headings that one device has twice ("a cloud machine · #2"), so
this device's one heading of a name is never "Local · #4". The hint is only for display.
By project keeps the New thread (+) button and project menu visible beside each project name, even on
devices without hover. Long names fade before the buttons. A folded project can still show its attention dot.
Keyboard jumps, arrow navigation and range selection skip its rows as soon as it starts closing.
Ordinary Thread titles line up under the project even when they lead Fins. Choose Show Fins or Hide Fins
from the row menu (long press on touch), or press → or ← on the focused row. Apexes keep their avatar.
The Show Fins view keeps every group open and leaves the other views’ fold choices alone.

A project row wears a 16 px avatar (`rail-avatars.tsx`): its GitHub owner's public picture when its `origin` is on
GitHub (`repo-avatars.ts` asks `mako:repo-avatar` with the owner alone; the host fetches
`https://github.com/<owner>.png` once and keeps it under `<dataRoot>/avatars`), else a monogram on one of eight hues
hashed from the folder (`.rail-hue-*`). The latest message or steer in any Session ranks
the folder, with each Session’s start as its fallback (`rail-ranks`). A project the person dragged (`project-drag.ts`, or Move up/down in its menu) holds the place
it was dropped at while the rest go on moving around it. `rail.projectSlots` lists those places from the top,
with `:` for each open place. A drag preserves the slots of projects the window doesn’t show. An old
`rail.projectOrder` stays readable until a portable drag. The desk never writes a path back to it.

A project has no shared ID. Placing, pinning or hiding one records up to five recent Thread IDs from its
unfiltered rows. Two distinct Threads must still agree on exactly one folder, using the same owner and worktree
mappings as the rail. One Thread in two folders counts for neither. One moved Thread can’t carry the choice.
An older Session can leave the list without losing the choice while two Threads still agree. If two folders
qualify or only one Thread remains, the choice waits. Moving several Threads together can still look like a move
of the project itself. Independent checkouts and folders with fewer than two shared Threads need local choices.
The desk never infers a match from a name. Edits that would exceed the preference limit stay local and leave
the account list intact. These are ordinary preference keys and need no change to the preferences wire.

A project that would draw its header and nothing under it waits behind "N more folders"
(`listedThreadFolders`): one gone cold (nothing in it for seven days, and not worked in either), or one whose Threads
are all pinned or folded as Done. The window's own project, a pinned one, one with something working, waiting or
unread, and one the person placed by hand stay listed; a search or a filter lists whatever it found.

Only an Apex the person made (a profile, `useIsMadeApex`) stands in the rail's Apexes, on every surface: the desk, the
laptop's browser, the phone's glance and its lists. A Thread that leads Fins (`useLeadsFins`) stays a Thread, among
the Threads or under its project, with the same fold, elbows, asks and Fins count, no avatar, no drop and no Apex
order, and its menu and Overview offer Make this an Apex; Back to a Thread moves the row back. The laptop's browser
mounts the desk's own dialog (`ApexDialogSlot` in `web-client/desk.tsx`, New Apex its command there, the Apex rows in its Thread menu,
`DeskThreadMenu`), its calls asked
of the Mac that holds the Thread, the Apex or the folder (`WebConversations`, `macOfFolder`); what opens it is drawn
only where a dialog is mounted (`usePromoteOffered`, `useCommandOffered`), so the phone's Overview offers none. One the person filed in
an Apexes folder stays there as a Thread's row (no tile, no drag). Person-facing words name what a Fin reports to as
"the Thread that started it" (or its title), never as an Apex; a Fin's line beside its name is `finLine` on every
pane (the Shiver card, the Overview, the rail, the phone, the digest), "Asks the Thread that started it: …" for an ask
of its lead (`ASKS_STARTED_IT`). A question the Fin went on from without an answer (`docs/access-and-steering.md`, "When
a question stops waiting") is never a card: it leaves Needs you, the counts and the Inbox by itself, so the person never
dismisses a stale one, and stays under the Fin's row in the Shiver card as one quiet line ("Asked: … · went on without
an answer", `AsideAsks`) that opens onto its answers; one given there reaches the Fin as a message. An Apex is a captain (Capy's pattern): its avatar is
round, in its project's hue (the hue that project's own icon
wears; a chat's Apex is neutral) with the Apex's mark on it, turning into the fold's chevron under the pointer; its
Fins hang from it on 1 px square-elbow lines (`.rail-branch`). Folded (the default) none hang;
open (`prefs.openApexes`, its own per Apex: the chevron, Show Fins / Hide Fins, or ←/→ on the row) its open Fins do,
those that need the person first (each ask on a line under its name), then at work, then queued and quiet, six at
most, the rest as "N more", which opens its Overview; with none open, "No open Fins". A finished Fin isn't listed.
One ring, its status dot's, says it or its Fins work, never two side by side (`apexMark`): its own ring while its turn
runs, the quieter one of a turn done while its Fins run on, and its label and tip say which ("3 Fins working",
"Working in Mako · 3 Fins working"); a dot asking for the person keeps its fill with their ring beside it. Their counts
are the tip. Wherever it isn't under its project's header (Apexes & Threads, Recent, Archived) and the density is
Detailed (`prefs.railDensity`), an Apex is two lines:
its name with its time, then its project's own square icon and name and, while a Fin asks and the Apex itself isn't at
work, that ask in the attention hue, else where its Fins stand (`ApexLine`); on one line an asking Apex's dot takes
the attention hue. The phone's flat lists name the project beside the title. Opening an Apex opens its conversation
and leaves the rail as it was: its Fins open as tabs beside it, from its hung rows, its Overview or the composer's
chip. The header's view menu: Group by (Apexes & Threads, Show Fins, By project), Density (Detailed, Compact),
then Recent and Archived; each its glyph, the one in use lit and checked, ⌥1–4 the four views in that order. The `⋯`
and the filter repeat none of them. In Apexes & Threads and Show Fins (every row's Fins open), a pinned Apex (Pin in its row's menu)
leaves the list for a grid of tiles at the section's top (`ApexTile`: its avatar at 34 px, its name under it, its
row's dot in the corner giving way to its menu under the pointer; three to a row at the rail's width, ⌘1–9 counting
them first), and opens as its row does. The Apexes header's `⋯` makes folders (`apex-section.tsx`) in a project's row
language and sorts them Manual, Updated (as last worked, the default) or Created; an Apex is dragged onto a folder's
header to go in, onto the Apexes title to come out, and under Manual between rows to its place (`apex-drag.ts`; out of
the rail the drag is the row's own `pressTab`). Folders stand above the Apexes in none; under Manual a new Apex goes
to the top. Equal dates break ties by Thread ID, and moving one Apex in Manual preserves the relative order of
the others, including pinned and filtered Apexes. All of it is `rail.apexes` (`contracts/apex-places.ts`), kept in prefs and following the account like the
theme (`account-preferences.ts`); a folded folder is remembered there, and deleting one puts its Apexes back at the
top level. `test-apex-places.ts` holds it.

In Apexes & Threads and Show Fins, quiet Threads fold under “N settled” after seven days. Choose Fold away
in a Thread’s menu to fold it immediately, even a minute after work ends. For several, ⌘/Ctrl-click rows or
Shift-click a range and choose Fold away in the footer. A partial count shows how many can fold. Only visible
Threads with a stable ID can be folded by hand. Pinned, unread, status-marked, busy and uncertain work stays
out of the fold, including work waiting in another Session or an open Fin. Apexes keep their places.
New activity brings a Thread back. Undo reverses the batch. Expand the fold and choose Show in Threads for another
seven quiet days in the list.

Fold away only changes this desk’s list. It keeps up to 1,000 recent choices per account on this device,
keyed by Thread ID and activity. Done records completion immediately. Folding never marks work Done,
archives a Thread or stops work. Disk retention is separate from these rail actions.

In By project, Recent, Apexes & Threads and Show Fins, ⌘/Ctrl-click Threads or Shift-click a range.
The footer shows how many you selected and how many you can mark as done. Choose Select quiet Threads in
the sidebar view menu to preview listed Threads with at least 24 hours of inactivity. Adjust the selection
before choosing Mark as done or, where available, Fold away. Age alone never marks a Thread Done.

Bulk Done leaves Apexes, pins, explicit statuses, unread work, open Fins and busy or uncertain Sessions alone.
It checks activity again before sending each Thread to its owner. The result counts skipped and unconfirmed
changes separately. Undo reopens confirmed Threads whose activity and Done mark still match. For a later
change, open the Done group and choose Reopen. Reopening can stop pending cleanup. It cannot restore removed files.

Tidy proposals belong to the device that owns every Session of a Thread. Link version 46 lists the pending
proposal with its marks, including a fixed explanation chosen from three sentences. Older links omit it.
The store keeps one decision per Thread separately from model memory. A new turn withdraws the proposal.
Ignoring it leaves it pending. Dismiss and leaving a row unchecked on approval suppress the same activity.
Later waits at least a day before the next assessment. Keep open and reopening approved work veto new suggestions.

The desk sends each choice to the owner through the same mark route. It checks the proposal ID, activity across
Sessions, ownership and busy state again when the click arrives. Only approval sets the person's Done mark.
Undo checks that the same approval still holds. A missing reply counts as unconfirmed. Offline desks never
schedule a new approval for later. The next listing reconciles the mark with the owner.

A Thread's workflow status (Backlog, In progress, In review, Done) and Mark as unread are the Thread store's
(`thread_marks`, `contracts/thread-marks.ts`, `mako:thread-mark`, replayed by its operation id), told to windows as
`thread-marks` and to other devices on the Sessions a host reports (`workStatus`, `markedUnread`, link version 29;
a link negotiated at 28 drops them in `rowsForLink`, and the marks stay on the Mac).
A closed Session on another device keeps its row in By project while the account lists it. Reading its history
doesn't reopen it, move its last message or reset the Thread's Done age. A local closed Session still relies on
the local catalog. Archive and withdrawal take rows out of the active list as usual.

A merged pull request of a Thread's worktree marks it Done once per pull request (`markPullMerged`), as its linked
issues all closing do once per closing (`issueRead`), and a Done
Thread folds immediately under "N done" in the rail, including Recent and search results. Hover a row and click the
check to mark it Done, or use Mark as done in its menu. Open the count to find a Thread and use Reopen to clear its
status. The conversation stays open if selected, with its draft intact. A pin returns on reopening. Quiet Threads
without a status stay separate under "N settled". The owner keeps the status. A native window lists another
device’s marks at startup and hears changes even while following the open conversation. It sends a change to
the owner through the existing thread-mark call. The desk and phone require a single owner across all listed Sessions. A transfer or conflicting owners block the change. The browser also refuses an ambiguous conversation ID before opening a terminal Session.
Those listed marks never enter this computer’s cleanup store. Transfers carry no marks. A successful claim clears
the old status and unread flag on the receiving computer, so an earlier Done cannot hide new work on return.

The desk shows Done and settled groups 20 Threads at a time. Show more moves focus to the first new row.
Closing a group resets its page. Reopening one Thread keeps its siblings visible.

Automation reviews share one trigger, count and popover in Inbox and on the automation page.
A run with a list of findings uses its existing To read row. The list is read-only.
Tidy finished work puts one review in Proposed and adds one to the Inbox count. Silent suggestions
stay on the automation page. Enter opens the selected review. Space or X toggles a checkbox,
J and K move between checkboxes, and Shift-click changes a range. Expand a title to inspect the
reason, device and last activity without changing the selection. A shield marks a protected or
unverified checkout. The desk checks local files on demand. The phone sends decisions only to a live
device. A changed, withdrawn or offline suggestion stays out of the selected and dismissed sets.
New suggestions wait for a fresh review.

Marking selected Threads Done dismisses unchecked suggestions until the corresponding work changes.
Select all available and Shift selection skip blocked and outdated suggestions. The header counts
those separately because the decision leaves them unchanged. Later defers checked suggestions for
a day, Dismiss hides them until work changes and Keep open stops suggestions for those Threads. Undo reopens confirmed approvals and can
stop pending cleanup. It cannot restore removed files. The desk shows local worktree and scratch
results separately when available. Refresh reads the result again without repeating the decision.

Remote approval goes to the owning device. Only that device can retire its files. It rechecks local
ownership and protections before removing each repository. Worktrees and scratch files left on another
device stay there. Neither a mirrored Done mark nor reconnecting authorizes removal. Supporting those
copies would require coordination with the owner through the point where removal becomes irreversible.
The desk labels local file checks separately from the Thread owner. Review unconfirmed keeps the
remaining choices and sends nothing until another explicit action. Free space readings describe the
whole volume, including concurrent writes.

See [Storage](storage.md) for the checks that protect local work. The rail can show historical savings from older builds. Work that starts in a Done Thread ends its Done
(`doneEndsAtWork`): its status clears, not back to the one before, so it reads as at work on every surface. It's heard
at each turn's start and each steer here (`core-conversations.ts`'s `turnStarted` and `steered`), and for a Thread running on the
cloud or another device, from its batches as they reach this Mac (`CloudConversations`' `workStarted`: once a turn,
and at each message or steer of the person's, `promptedAt`). Any turn or steer does it (the person's, an automation's
or the API's, an agent's, one its harness started by itself) but Mako's own note of what happened (`isMakoNote`: a pull request's outcome, a wait that
fired) in a Thread a merge or a closing marked Done; a Done the person set ends at any turn. The merge or closing stays
counted, so reading it again marks nothing, and a new one marks it Done again. A mark that lands mid-turn stands, and
the next turn ends it. `test-done-ends-at-work.ts` holds it. Opening a Thread reads it. ⌘1–9 open the first nine rows
(holding ⌘ 200 ms shows the keys); ⌘⇧1–9 are the strip's surfaces and ⌃⌘1–5 the first five of Your models. ⌘- and ⇧-click pick
rows (`rail-selection.ts`); the footer is then the selection's bar: Mark read (U), Archive (E), Esc. Turn into
project… moves a chat's folder out of Chats, `git init`s it and moves its conversations with it
(`mako:chat-make-project`), or nothing moves. The footer is one row: the identity and, while anything wants a look,
"N to resolve", whose popover holds the MCP, sync, unopened, turn-on and store-format lines and their fixes (its dot
violet only for a sign-in). Finish setting up (`setup-checklist.ts`) reads real facts, sits above the footer until
done or put away, and stays in the palette and the account menu. The phone and iPad list (`src/web-client/list.tsx`)
draws the same anatomy at touch size (52 px rows on a phone, 44 on an iPad, 20 px tiles and fins; on a phone a waiting
Thread's ask stands under its title, as Mail puts a preview under its sender, where an iPad's rail keeps it beside the
title): projects with their
tiles (`rail-groups.ts`), an Apex's Fins on the same elbows, status glyphs and "N done", Mark as unread and Status in
the long-press menu sent to the owner (`thread-marks.ts`), and on the phone a Finish setting up card of what the
browser knows (`setup-steps.ts`); `test-web-client.ts` holds the grouping, the hung Fins (`hung-fins.ts`), the marks
sent and read once, and the card's steps. Search in the phone's bar is the desk's palette; the keyboard comes up with
the tap (`holdKeyboard` in `keyboard.ts` focuses a stand-in field inside the tap, since iOS raises the keyboard only
for a focus made during one, and the palette's field takes it over once its code has loaded). Under a finger the
palette's field is 16px, because it's portaled out of the phone app's type scale and iOS zooms the page into a
smaller field; on a phone it sits under the status bar with its list ending above the keyboard, its tabs one line
each and its rows 44 px. `scripts/test-phone-reach-ui.mjs` holds these on the mock Apex scene. A phone is opened for half a minute at a time, so its list starts with what
needs the person (`needs-you-section.tsx`): Needs you, each waiting Thread a card that says what it asks in full (an
approval's command, a question's words) with its answer under a thumb, Allow once and Deny or the question's two to
four answers, sent to the Session's owner in place (`WebConversations.peek` reads the first three waiting Sessions
without opening them; one already open, as the list stays under its open Thread, is only followed, never listed
again over what its stream said, so its approval and model stay while its Mac sleeps); anything more (several
questions, typed words, a sign-in) opens the Thread. The Fins asking
follow as the Inbox's cards, then Finished, the turns that ended unread, newest first, then everything running as one
"Working · 2" line that names its Threads and unfolds to their rows; the projects below still list every Thread. An
idle or failed Thread swipes left to Done beside Archive. Done marks it read and sets its workflow status in
one request to its owner. Hold a row to mark it Done or reopen it. A new completion closes the Done group.

On the phone, Recent and the flat Threads list name each project under its title unless an ask needs that line.
Tap the title to open a Thread. Tap the Fin count or its chevron to expand the roster in place. The total includes
finished Fins. The second line says working when all are busy and gives a count when only some are.
An idle parent needs no spinning ring for their work.
Back from a Fin keeps the roster open. Listed changes arrive as before. Relative times share the minute clock
with Needs you so one working Thread no longer refreshes the whole list every second.

New activity on an idle cloud Thread says Updated. Idle alone cannot tell the phone whether a turn finished
or paused. A Done mark remains Done, and failures and requests for input keep their own labels.

An empty phone Thread composer fits on one line. The shield opens access and model settings. Tap the field
to reveal the model, mentions and Send. Stop stays available during a turn. Paste an image in the field
to attach it just like a photo picked with +. The browser inserts any accompanying text at the selection.
Mako reads the paste event only. A question that takes text or an edit of a queued message cannot add files.

A long draft in a phone Thread scrolls inside the field. Its height follows the visible viewport, between two
and five lines for a long message. The attachment preview and Remove each have their own 44 px target.
The model control opens model and access choices even when the keyboard folds the status line.

On a phone, a routine Fin message starts closed, even when only one arrives. Tap the line to read every word.
Adjacent messages without a reply share one count. A reply stays in place even when it is only a sentence.
Questions, failures, decisions and reports with artifacts stay visible. Find opens a matching message.
The transcript remembers opened groups while the window stays open.

Phone Search uses the palette. Done Threads appear only for an explicit query and carry a Done label.
Finish setting up is one row under them that unfolds; Search and the Inbox stand in the bar, so the Threads start right
under that. The Inbox's waiting Threads are the same cards. An ask need not be answered to go: a card swipes left to
Dismiss (with Undo), and Clear beside Needs you dismisses those waiting over a day, or all of them
(`dismiss-swipe.tsx`). Dismissing isn't answering: the agent still waits, the ask stays in its Thread for the dock, and
its row still says it waits; it leaves Needs you, the Inbox and their count on this device, kept as read state is
(`dismissed-asks.ts`), since the account keeps no per-person marks of an ask. A dismissal is of one ask, known by its
Thread and the moment its Session began to wait, so the Thread's next ask shows again; the Inbox brings back those put
aside from one line. Asks waiting over a day fold under Needs you into one "Older · n" line, and the Inbox lists them
apart; neither counts, so the badge says what's live. `test-web-client.ts` holds what a card offers
(`needs-you.ts`) and the two-action swipe; `test-inbox-ui.mjs` holds the list's head, the Working line and Done. `test-rail-calm.ts` (the top rows, a row's mark and
tip, ⌘1–9, Status, Mark as unread and Done folding, Finish setting up, an Apex's hung Fins), `test-thread-marks.ts` and
`test-chat-projects.ts` hold it.

## Notifications

Five kinds, the same on every surface (desktop, web app, Web Push), declared
once in `@mako/protocol/attention` (re-exported by
`@mako/host/contracts/notifications`): `needs-you`, `question`, `approval`,
`failed`, `finished`, with one rule (`attentionFact`), one key, one test of
whether a fact still stands (`factStands`) and one wording table
(`ATTENTION_WORDS`). A Session's owner says what it waits on in its row
(`waitingFor`); never read the kind back out of `waitingOn`'s words. Starting,
tool calls, and attach/detach never notify. The attention
centre (`src/state/notifications.ts`, React-free; `docs/notifications.md`
has the full design and the remote-channel plan) decides per outcome from
four facts: kind, thread on screen, window in front, replay. Watching the
thread means seen with one cue; another thread in front means an in-app card
(`src/components/notifications/notification-toast.tsx`, one attention row as
a `toast.custom`, clickable anywhere, gone after `ACTION_TOAST_MS`; the rail's
mark and the badge keep the fact); window not in front means a desktop
banner. Toasts sit top-right below the 38px titlebar drag region, receipts
leave in three seconds, and no toast is ever permanent
(`scripts/check-actionable-toasts.mjs`). Outcomes are transitions
keyed by a marker (permission id, turn), never states; hydration and
reconnect replays are recorded for the badge but never announced; a thread
that starts working again retires its unseen items; four or more banners in
600 ms become one summary. The app icon's badge counts distinct threads,
never events, and it is the only standing count: the titlebar carried a pill
reading "3 threads need you" over a list, which mirrored into the chrome what
the rail's own marks and the Inbox already say. The list is the Inbox
(`src/state/inbox.ts`, opened from the rail's top rows or Cmd+Shift+U, which
pressed again opens the first item), the announcement is the toast, and the
Inbox row's caution count is the rail's one count. Banners and the badge are
answered by the client that owns the window (`electron/client-main.ts` or
`src/dev/web-notifications.ts`), never by the shared host; one banner per thread is retained until it reports, and a click sends
`notification-activated`. Preview windows record but never announce.
External `needs-input` activity asks the same way; working-then-open is a
finished turn; a vanished process is not an answer.

Verified on macOS 26: the checkout's ad-hoc `Electron.app` cannot notify
(`failed`, `UNErrorDomain error 1`, no prompt), so the notifier answers
`unsigned` before touching the platform and only the packaged app banners.
Electron has no authorization API; the packaged app carries
`mako-notification-status` (Swift, `native/notification-status-macos`,
built by `scripts/build-notification-status.mjs` with the bundle id embedded
as `__info_plist`) beside its executable in `Contents/MacOS`, which is the
only place `UNUserNotificationCenter` answers from; it is listed for signing.
`notify` resolves on `show`, `failed`, or a 1.5 s grace, never before.
`npm run test:notifications` (`scripts/test-notifications.ts`, in CI) covers the policy, bursts, retirement,
replays, live and external transitions, the readout, and the platform side.

## Archive and restore

Archive is available when a Thread and its Fins have finished working. The rail hides the hover action while
they work. A selection containing active work stays put when the person presses E. The host checks again before
writing archive keys, including for requests from agents and other devices. A refused archive never takes
effect later, even if the same request arrives again. A timer still blocks archive after it fires until its
wake is delivered. Before a bulk archive, the desk asks about each Session. If work starts after those checks,
the host can still refuse, and Undo covers the local Sessions already archived. Stop and Stop waiting remain
separate choices.

A local archive offers Undo. The command palette keeps the last ordinary archive in that window after the toast
goes away. The sidebar’s Archived view and rail search both offer Restore. Worktrees have their own Undo
alongside the existing removal choices. A device that archives one of its own Sessions drops it from other
devices’ lists, so that device is where to restore it. A browser offers Undo before sending a device archive.
Cloud Threads keep their separate archive and restore flow.
