# Access tiers and steering

This page holds the access ladder, approvals, plan mode, steering, Fins, Apexes and how agents act through tools. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Access tiers and steering

An agent does its own Git work with Mako's tools at every tier: moving onto its branch, bringing or putting back what a
move left, committing, pushing, updating from main, opening its pull request and re-running its checks. The harness's
own approval governs each call; Mako adds an ask only where the person decides: merging below full access (`POLICY`)
and the `AgentAskGate` tools. A move onto the Thread's branch asks nothing; a read-only tier refuses it. No agent-facing words send the person to the app for what a
tool does, and an agent asks the person only for a decision that's theirs (its question tool, or `agents_report`);
`scripts/test-own-git-work.ts` holds both. A failed `gh api user` reads as signed out only when `gh` says so
(`accountUser`); anything else is a lookup to retry, never "Sign in".

`packages/host/src/contracts/access.ts` is the one ladder: plan, chat, ask, edits, auto,
full, deny. A provider mode carries the tier it implements (`access`) and who
makes it true (`enforcement`): the provider itself, a native launch setting,
or, in one declared case, Mako answering (`mako`, below).
The picker orders by tier and shows the provider's own name beside it. Never
show a tier nobody enforces. Mako selects native policy and forwards the user's
answers; it must not implement a replacement tool-classification/approval policy.
`hostAccessDecision` and host-enforced mode declarations have been removed.

One placement is Mako's answering, and it classifies nothing: a harness that
declares `answered` (`AcpAccessPolicy.answered`) for a tier runs that tier in
the native mode it names, and Mako allows each of the harness's own tool
requests itself (`acpAnsweredRequest`). Only Antigravity does, for Full access:
agy has no session mode that asks nothing, and its
`--dangerously-skip-permissions` holds for a whole process, so Full access runs
in its Accept edits and Mako picks the request's own allow option, once, for
every request whose answers are only allow and reject. It never answers a
question, a plan approval (`implementsPlan`), agy's `interaction_` calls (which
put something to the person), or a request with any other kind of answer; those
reach the person as cards at Full access too. The mode says so in the picker
("Mako approves each request", `enforcement: "mako"`).
Legacy journal modes are filtered on read without deleting saved history. A mode id of the form
`access:<tier>` is Mako's normalized selection id; anything else is the provider's own.

A remembered answer is the harness's own: Mako offers it only when the
harness does, sends exactly what the harness would save, and lets the harness
save it. Claude Code's "Always allow" hands back its own non-session
suggestions as `updatedPermissions` (Claude writes the rule to the settings
file it names; none when it sets `suppressAlwaysAllowRule`); Codex's MCP tool
approvals answer with `_meta.persist` (`session`, or `always`, which Codex
writes as the tool's `approval_mode`); Grok's and Devin's are their own
`allow_always` options. What confirms the harness applied an answer is its
own record (`approvalEvidence`): Claude's and Codex's decision telemetry, a
rule Codex reports writing when it was the one offered, and for Grok's shell
approvals the command running or failing with or without its entry in the
project's `permission.toml` (`grok/approval-observer.ts`,
`test-grok-approvals-live.ts`). An answer no record tells apart stays
unconfirmed.

An MCP server that asks the person for something (MCP elicitation) is
answered the same way under every harness that forwards it. A form is asked
as questions (`elicitationForm`) and its answers go back as the form's
content (`elicitationContent`): Claude's `onElicitation`, ACP's
`elicitation/create`, and Codex's `mcpServer/elicitation/request` in `form`
and `openai/form` mode; a field none of them can ask leaves Decline and
Cancel, and a dismissed form declines. A `url` request (Codex) shows its
page on the card (`LivePermissionRequest.link`), and its "Open link" answer
opens it on the device that answered, which is the consent MCP asks for;
only an `http` or `https` page is offered. Before, Codex offered only
Decline and Cancel for both, so the tool call failed
(`scripts/test-codex-protocol.ts`).

A harness can ask several approvals at once (parallel tool calls). The card
shows the first and says how many more wait behind it (`approvalsBehind`, on
the desk and the web dock); each answer brings up the next. Before, the rest
were invisible until the first was answered
(`scripts/test-ask-notices.ts`).

Answering a card hides it at once, and the live step names the call that now
runs. That handover has an end (`APPROVAL_DELIVERY_MS`, 30 seconds): every
harness takes an answer in a moment, so one that hasn't by then is hung, and
the answer is saved as uncertain with its card saying so rather than
"sending" until the process dies. An answer whose request ended before the
driver sent anything (`assertCurrent`) is saved as not sent
(`not-submitted`, `request-ended`), not as unconfirmed. An uncertain answer
no longer holds the process from its idle release: no harness says more of an
answer once its turn has ended, and waiting for that word kept the process
warm for as long as the conversation stayed open
(`scripts/test-approval-delivery.ts`). OpenCode's answer is an HTTP call to
its server, so its driver aborts that call after 20 seconds and reports it
uncertain itself, before the host's bound
(`scripts/test-opencode-projection.ts`). The host saves the answer as sending, then as handed over, and every
harness that asks hands it over in the same moment. The receipt's notice above
the composer (`approval-status-notice.tsx`) therefore stays away while the
answer is sending, unless that lasts past `APPROVAL_SENDING_SHOWN_AFTER_MS`;
otherwise it would draw a bar for one frame. It speaks only for an answer that
is still on its way, uncertain, refused, no longer waiting, or recorded as a
different decision. `npm run test:approval-answer-ui` checks this for each
harness that asks, live and reopened.

Each ACP provider declares its placement in `access` on its `ProviderAcpSource`
(`native`, `launch`, `base`); `packages/host/src/harnesses/acp-access.ts` builds the mode
list and resolves a selection, and `acp.ts` applies it. Verified on 2026-09-11
against the installed CLIs: Devin advertises all five tiers
natively. Grok reads `--permission-mode` at launch, so its tiers are
launch-only. Grok follows its own permission settings only: by default it
also imports Claude Code's `.claude/settings*.json`, whose `defaultMode`
replaced `--permission-mode default` (Ask), so Mako launches it with that
import off (`GROK_OWN_PERMISSIONS`, verified on 1.0.46; Claude hooks,
skills, `CLAUDE.md` and MCP servers still load), and
`test-grok-modes-live.mjs` keeps Ask asking with Claude at `auto` beside it.
Grok (1.0.44, verified live 2026-10-01) merges permission rules from
`~/.grok/config.toml` `[permission]` (string lists or `rules` tables),
`managed_config.toml`, and, only in a folder trusted in
`~/.grok/trusted_folders.toml` (its real path or its git root), the
project's `.grok/config.toml` up to the repository root. Deny beats ask
beats allow at every tier, Full included. `grok/permission-policy.ts` reads
the same sources with the same trust rule at launch, and a "Grok permission
rules" setup notice lists the rules by effect and file. In a folder it
doesn't trust, Grok also ignores the project's MCP servers, hooks, plugins,
agents, instructions and skills. Mako sets `x.ai/folderTrust.interactive` at
`initialize`, so Grok asks with `_x.ai/folder_trust/request` and its own list
of what it skips; `grok/folder-trust.ts` shows that as a card, and Grok saves
"Trust project" itself (`test-grok-folder-trust-live.ts`). Grok reads a trust
only as a session opens, so that card alone left a first conversation, and
every Fin in a new project, without the project's AGENTS.md and CLAUDE.md.
So Mako asks first (`AcpFolderTrust`, `GROK_FOLDER_TRUST`): before the session
opens in a folder Grok doesn't trust that has something Grok would skip (its
instruction files, `.grok`, `.claude`, `.cursor`, `.agents`, `.mcp.json`,
`.envrc`; Grok asks about no other), with nothing running until the answer
(`human-trust`; a Fin's harness waits on it, and its Apex hears it as what it
waits on), and writes the grant to `trusted_folders.toml` as Grok does: a
repository's main checkout, which covers its worktrees, or a Fin's folder of
several repositories together with their project folder; a copy of a trusted
project folder is granted unasked. Grok's own card then gets that answer. Only
a new session is asked about: Grok keeps a session's instructions from when it
was made, so a resumed or loaded one never reads them after a later trust, in
its process or a new one. `npm run harness:grok-trust` proves each on the real
build; `test-grok-folder-trust.ts` the reading. The person's trust follows their account by
repository (`trust:<harness>:<repository>` beside their rules,
`@mako/protocol/account-rules`, `ProjectTrust`): a Mac sends it as it's given
and with each look of the rules (`RulesAccount`, from each harness's own
`projectTrusted`), never writing the account's into a harness here; a cloud
machine, where nobody trusted anything, reads it with its rules before a
session opens (`MachineRules.trusted`) and takes it unasked, or asks the same
card, answered from any of the person's devices (an approval raised as a session
opens is answerable while it opens, `LiveApprovals.respond`), and keeps a "Trust project"
for the repository (`PUT /v1/machines/:name/rules/trust/:harness`). A decline
isn't kept: the next cloud Thread asks again. `folderTrustStep` is the one
decision, `test-grok-folder-trust.ts` and `test:grok-trust-ui` hold it. OpenCode supports v2 only (2.x and known v2 prereleases); runtime
admission and update policy share `isOpenCodeV2`. Do not restore v1 execution,
model discovery or update feeds. OpenCode Ask/Edit/Full presets use per-process native JSONC configuration on the Build agent;
Plan and custom agents retain their native policies. Existing inline fields survive the merge.
The process reads its preset at launch; selecting that preset after Plan must switch the
native agent back to Build before reporting success. Native saved grants, session rules and
plugins remain OpenCode's responsibility. Mako forwards every native approval to the user. Follow the migration and retained-history
retirement gate in `docs/meta-harness/delivery-plan.md` (OpenCode v2-only migration).
Antigravity asks before every MCP tool, one its server lists as read-only too, so Mako answers for its own `mako` tools
it lists so (`asksReadOnlyTools`, `docs/automations.md`); it classifies no other tool.
A launch-only level chosen in a running session applies to that session
(`LaunchAccessChange`, `LiveConversations.setMode`). Grok's and OpenCode's
drivers can't make it true in their process, so they say so with that error,
and the conversation starts the process again on it: idle, it closes now as a
hibernation does and the level is recorded for the next launch; while a turn
runs, an approval waits or anything else holds the process, the choice is
answered only once it can close (`Resident.relaunch`), and a message sent
meanwhile waits in `modeChanging` and goes under the new level. Before, a warm
process refused the change with words promising the next conversation, nothing
was saved, and the same click succeeded on a session that happened to be
asleep. `scripts/test-launch-access.ts` covers both.
Claude maps its own modes, with `bypassPermissions`
allowed at launch so a later switch is accepted. Codex sends approval policy,
sandbox, and reviewer with every `turn/start`; a change applies to the next
turn. Cursor is not an ACP provider: its ladder is the SDK's own and is
enforced by the SDK (below). `test-access-modes.ts` covers the placements
and decisions.

The person's access choice per harness (the mode a new session of it starts
in) has one owner: their Mako account (`@mako/protocol/access-choices`,
`GET`/`PATCH /v1/access`, said whole on the account's stream as
`access-chosen` at a revision). Every surface reads and writes it there: a
window through its host (`AccessChoiceStore` in
`packages/host/src/harnesses/access-choices.ts`, `mako:access-choices`,
`mako:access-choose`), the web app and a phone straight from the account. The
host keeps the last revision it heard in `<user root>/access-choices.json`,
with any choice it couldn't send yet laid over it and sent at the next sync,
so a start offline still has it and a Mac that isn't signed in keeps its own.
`mako:live-start` without a `modeId` starts a new session (a fresh Thread or
an added Session, not a resume) in the person's mode for that harness,
whoever asked: a window, the web app or a phone through the Mac's link. The
web passes the mode it shows to every start, the cloud's included, since a
machine acts for no account. A window's old `providerModes` preference is
handed to the host once (`mako:access-adopt`), taken only for harnesses with
no choice yet. A move to the cloud carries each session's mode, and a return
remembers the mode it ran in there (`rememberMode`).
Plan is never a choice: it's one session's, and a Plan saved as the default
opened every new Thread and Fin of that harness read-only. The store refuses
it (`AccessChoiceStore.choose`), reads one an older build saved as no choice
(`mode`, the desk's `savedProviderMode`, the web's `accessInEffect`), a live
Plan pick isn't saved (`chooseProviderMode`), the next-session picker hands a
Plan pick to the plan control, and the web's New sheet doesn't offer it.
`scripts/test-access-choices.ts` covers the store,
`scripts/test-provider-access.ts` the desk's side.

The person's preferences that follow them across Macs, the web and the phone
have the same one owner, the account (`@mako/protocol/preferences`,
`GET`/`PATCH /v1/preferences`, a `preferences-changed` event carrying only
what changed, at a revision): the theme, the Fin settings (each harness's
choice, the rules, the role rules, when a model runs out) and Your models
(the harness order, and the list with any pinned models), named and typed in
`contracts/preferences.ts`. Each key holds
its value with when the person made that edit (`at`) and the edit's ID (`op`),
and the later edit wins (`laterEdit`): the account keeps a write only if it's
later than the one it holds, clamping a device's clock that runs ahead to its
own (or just after the edit it holds), and an edit at 0 (a value kept before
the account kept it, its time unknown) only fills one the account holds
nothing for. The person's own edit is stamped at the later of the device's
clock and just after the edit in effect (`PreferenceStore.change`, the web's
`set`), so an edit made after seeing a value always wins over it, whatever
that device's clock says. A window reaches them
through its host (`PreferenceStore`, `mako:preferences`, `mako:preference-set`,
with local edits laid over the last full answer).
The web app and the phone read and write the account directly
(`src/web-client/account-preferences.ts`), so they show with every Mac asleep.

Desktop profiles share a user root but sign in separately. The saved sign-in
selects `<user root>/preferences/<hash>/preferences.json` by cloud origin and
account ID before a window can read it. That account keeps its revision, pending
edits and record of past offers even while another account uses the desk.
Edits made while signed out stay local. An older `<user root>/preferences.json`
with an account and revision (including zero) is read only for that account on
the cloud packaged with the app. Its unsent edits that are later than what the
account's own file holds are carried into it (an older build sharing the user
root may have kept writing the original), and once the account has answered,
the original is removed (`#carryLegacy`, `#retireLegacy`): it then holds
nothing the account doesn't, and an older build that read it would show a stale
look or approval instead of reading the account. A file with no owner, revision
or account values remains local. Signed-out settings go in
`preferences/local/preferences.json` under the user root.

### Edits the account can't keep, and tracing a sync

The account keeps at most 64 preferences and 16 KB of JSON per value
(`PREFERENCE_VALUE_BYTES`). The size is checked where the edit is made
(`preferenceJsonProblem`): the host's `change` throws `PreferenceRefused`, the
web's `set` refuses it, and the window puts back what's in effect and says why
in a toast. The gateway reads a `PATCH` one edit at a time
(`splitPreferenceWrites`, `withinPreferenceRoom`): it applies every valid edit
and names the others in the answer's `rejected`, each with why. The host drops
those from what's unsent, so they aren't resent forever, and announces them
(`PreferenceSnapshot.refused`); each window tells the person once per edit.
Before this, one oversized value made the account refuse the whole request, and
since a device resends every unsent edit together, none of them got through
again. An unsent edit a build from before this check kept is refused the same
way when the file is read.

Every sync outcome is one host log line with the keys and edit IDs, never the
values: `edited`, `sent` (with a `correlationId` for the request), `applied`,
`conflict` (an unsent edit the account already holds a later one of),
`skipped`, `re-read`, `refused` and `failed` (with the real error). The edit's
`op` is the same on the device that made it, in the gateway's
`preferences written` line and on every device that hears it, so one edit can be
followed end to end; the request's `correlationId` ties the host's lines to the
gateway's.

### Window settings

Each desk window keeps its own copy of the settings that are this device's
(`mako.prefs.v2` on the desktop, `mako.prefs.v1` on the web, in
`src/state/prefs.ts`). A window writes only the fields it changed, over what
storage holds at that moment, and the storage event applies every kept field
another window changed. Before, a window wrote its whole copy and read back only
seven fields from the others, so a setting changed in one window reverted the
next time another saved anything.

### Project pins, hides and order

`rail.projectPins`, `rail.hiddenProjects` and `rail.projectSlots` follow the
account by the project's repository rather than its folder, which differs on
each device. The project's identity (`@mako/host/contracts/project-identity`:
its repository's remote, such as `github.com/acme/shop`, or the name the
account recorded for a project folder, its first repository when first seen
with `/..` after it; local paths, `file:` and loopback remotes
give none) is kept as an opaque token (`projectNameToken`) in the same evidence
format the lists already use, so an older build keeps the entry even though it
can't resolve it. Folders of one identity are one heading, and the choice is
kept for that heading. A folder with no identity keeps the choice on this
device and says so ("Pinned shop on this device only") rather than
dropping it silently; a choice made before the remote was read is moved to the
account once it is (`promoteLocalChoices`).

Desktop editors take their owner from the host’s preference snapshot. When the
owner changes, the window drops unfinished drafts and retires retry actions,
even if the same person signs back in. A refresh for the same owner keeps
those edits. The host checks the captured owner before applying a save,
including both halves of a model reorder and the Fin settings that follow
the account. The device’s own Fin limit stays local.

Each device enrollment owns its requests, token retries and stream. A sign-out
retires that queue immediately. A new enrollment of the same account resumes
its pending edits from disk. A failed sync retries when the link opens, and a
healthy link adds no read. Preferences need a device sign-in alone. A cloud
machine uses its own link and may write only the appearance keys.

When a host misses a revision, it reads the full preferences again. Changes
replayed while a request is in flight share one queued refresh. That refresh
includes any local edits still waiting to go out. A settings change waits for
the write it queued because the answer already includes the full preferences.
Moving a Thread still requires a fresh answer before the destination starts.

A fresh page waits for the browser sign-in before it reads or displays an
account's list, settings, palette or recent projects. While connecting it
uses the system theme. If offline, the page offers another try. An already
connected page can keep editing offline. Older browser-wide theme and
identity hints have no verified owner, so the page ignores them.

A browser keeps unsent edits under the account ID. It ignores snapshots older
than the last event it applied. When a stream skips a revision, events arriving
during the refresh share one follow-up read. A new sign-in or enrollment ends
the old page's requests before a retry can use the new identity.

On the web and phone, New uses the same model and option resolution for the
chip and for the request sent to the device or machine. An explicit draft
choice wins over the account's saved default. A choice the destination no
longer offers needs another pick. Without a saved model, the browser can use a
recent model still offered there. Recent projects and models stay local to
that account and place. Clearing the last saved model sends an empty map so a
desk can clear its own copy too.

A window shows edits to model order, prices and spending limits immediately.
Every host snapshot supersedes outstanding saves, even when it matches the
value on screen. A refusal can only undo a pending edit in that snapshot,
and a later edit stays visible when an earlier save fails.

An unmarked Fin settings or harness order file predates account sync. It is
offered once at time zero. The modification time tells little about the age
of a choice because Mako writes `fin-defaults.json` at nearly every session
start. This lets a first sync fill gaps while keeping newer choices. The account is the
source of truth. Neither file is written back from it any more: the mirror
(`preferencesMirror`, `orderMirror`) was read back as the person's edits stamped
with the file's modification time, so an unrelated write to the file could
replace a newer choice made on another device. A file a mirror wrote is never
offered. What's each device's own stays in its file: the model it last used on
each harness. `scripts/test-account-preferences.ts`
covers the store, the merge and the offers.

### Appearance

Mako's look is three account preferences: `theme` (system, light or dark),
`appearance` (the palette, material, artwork and background motion) and `appearance.saved` (palettes kept by name), all in
`contracts/preferences.ts`, so a change made in one window, on the web or by an
agent is worn by every window and device at once through the path above. A
palette is data (`contracts/appearance.ts`): five seeds (`seededTheme`: the
neutrals' hue and chroma in each mode, the accent's hue and chroma) from which
every plane and ink is an oklch() at the lightness `index.css` gives it, or, for
one an agent writes, each mode's tokens. Colours are hex or oklch() alone and
each palette is checked for WCAG AA (`themeProblems`), so no theme carries other
CSS into the page or text that doesn't read. The status hues, syntax, ANSI and
diff colours are never a palette's. Mako's own palette is no override: the page
wears `index.css` exactly, and nothing about it is computed at start.

Another palette is one stylesheet (`themeCss`, `#mako-theme`) setting a dozen
tokens on the root, written in one go (`paintAppearance`), with every control's
colour transition held for that frame (`withoutTransitions`): one restyle, no
layout and updates only to the scene subscribers (`npm run audit:desk -- --phases appearance`). The
desk starts in Mako's default look until the host sends the current settings.
The previous window store (`mako.prefs.v1`) has no account identity. Desktop
reads only local settings from it and saves those in `mako.prefs.v2`. The
previous look, model choices and permissions cannot appear on first paint.
Whatever draws colours of its own (the Output dock) hears `mako:theme-painted` and recolours in place.

Settings › Appearance groups themes under Core, Earth, Places, Expressive and Custom. The picker previews
locally on pointer or keyboard focus. Selecting a theme changes the palette and scene while keeping the
material, motion and art style choices. Mode follows the operating system when set to System. The original
Mako engraving remains the default, labelled Classic. See [Theme choices](design.md#theme-choices).

The optional fields `style` and `motion` travel with the appearance choice and its Undo snapshot. Earlier
choices without a style use the current card’s Cinematic art. The earlier background IDs are accepted only on read. The retired `tinted`
setting reads as Glass. Reduced transparency or a palette that fails the contrast check uses Solid.
A phone omits the material control. The desk paints the scene once behind the window, including the
conversation. On Glass, the sidebars and composer filter the artwork underneath. The palette's controls
and text must still pass `glassHolds` for both modes.

An agent reads and changes it with the in-Thread `mako` server's
`appearance_set` (`AppearanceTool`; naming nothing to change, it reads the look), offered to Threads and
Apexes but not Fins, and not on `mako-external`. Its change is an ordinary
edit: the person's next choice replaces it, and it names the Thread and what it
replaced, which Settings and a toast offer to Undo in one click. It works from
any place: a device writes the account as a Mac does, and a cloud machine, which
otherwise only reads its person's preferences, writes the look alone
(`MACHINE_PREFERENCES`, on its own credential), so the change reaches every
window of the person's from the account. The `background` field of `appearance_set` selects an art style from `ART_STYLES`.
Classic’s engraving (`OceanScene`) moves only
on the compositor, in steps, and rests while the window is hidden, covered or
left alone, the composer has focus, anything scrolls, motion is reduced or the
battery is low and draining (`npm run audit:desk -- --phases backgrounds`).
`scripts/test-appearance.ts` covers the schema, contrast and the tool;
`test:appearance-ui` two windows wearing one change.

### Who owns Fins

A plain Thread is one conversation and owns the Fins it started: asking it for its Fins, waking it with their reports,
its digests and waits, and every `agents_*` call reach only its own (`docs/one-conversation.md`, "Who owns Fins"). An
Apex is one identity over its conversations: any of them sees the whole tree, but only its newest is live
(`ThreadStore.liveSession`). Starting it afresh (`+`) hands it the tree (`handTree` rewrites each edge's
`parentSession`), and the earlier ones are history, never woken. `FinIndex.frontOf` routes by this rule: a plain Thread's
Fin to the Session that started it, an Apex's to its live one. A fork is a plain Thread with no Fins. A Thread made an
Apex keeps its Fins where they are; an Apex made a plain Thread keeps them in its live conversation, and its earlier
ones become Threads beside it (`splitApex`). A Thread that leads Fins of its own files under an Apex as a lead Fin, its
Fins coming along as the Apex's grandchildren. A `+` or fork on a Fin is that Fin's sibling, under the same parent
(`placeBesideFin`). Mako's own check-in ("Waiting for the Shiver") stays only on the conversation that leads Fins, so
an Apex's earlier conversation is never woken by it. `test:fin-ownership`, `test:orch-front-door` and `test:apexes`
hold it. A Fin with a command still running under `wait` stays at work after its turn ends. Its parent sees the
wait description and keeps the check-in. The command's exit wakes the Fin, whose result then wakes the parent.
If a start's inline wait expires and the parent explicitly waits for the same Fin, the wait note carries the result
in one turn. An inline answer carries any pending action with its exact target and version.
The check-in waits on a Shiver at work, so it ends with that work: once none of the Thread's Fins is at
work, queued or waiting on the person, it fires as met and passes quietly (`FinWaits.checkInsPast`), and its line leaves
the transcript then rather than at its hour. Each Fin's result woke its Apex already. A host's start ends one whose
Shiver finished while no host ran. On 2026-12-10 "Waiting for the Shiver · until 7:28 PM" stood under a Shiver whose
one Fin was done. `test-shiver-wait.ts` (in `test:turn-waits`) holds it.

### What a Fin starts with

A Fin reads its brief and nothing of its lead's conversation, so what the brief leaves out is lost until someone
notices. In December 2026 we read 594 starts and the 5,079 messages that followed them. 328 Fins were written to again
by their lead. Of 60 early corrections sorted by hand, 18 were about who owned what between Fins or the interface
between them, 11 about main or a dependency moving, 9 a standing rule of the person's the brief hadn't said, 6 a fact
the lead already held (an input's path, the wrong base, a trap of the environment), and 16 new work or a resume. 55 of
403 briefs for Fins that edit had no `doneWhen`; 28% of all boundary lines were an earlier brief's, word for word. So
Mako supplies what it already knows, and asks the lead only for what it can't:

- **The brief's field** (`agents_start`, `brief`) names what belongs in each part, and to name files, commits and
  Threads rather than paste them. It stays short: longer guidance changed no result when measured (below).
- **Beneath the brief** (`sharedBlock` in `contracts/shared-notes.ts`), one bounded block: the person's message the
  start came from unless the brief quotes it (`personLines`), what a finished Fin its work goes on from leaves it
  (below), what the Fins it waited for (`after`) found and up to two others whose recent result bears on it, up to five
  Fins at work beside it with their branches and paths, nearest first (`siblingLines`), and the shared notes that share
  its subject (`notesForBrief`). It says it's information and that the brief wins. The brief's card leaves it out
  (`withoutShared`). A Fin on another device gets the same block with its start (`AgentsPlaceInput.shared`).
- **The start's answer** names what the brief lacks in `gaps` (`briefGaps`) and refuses nothing: a Fin that edits with no
  `doneWhen`, one with no `touches` beside others at work, or a path of this computer in a brief for another device.
- **Its length** is checked once, when the start is taken, against the same limits its Fin's record keeps
  (`fitBrief` in `contracts/brief-fit.ts`, `BriefSchema`): an objective of 200,000 characters, 32 items a list, 20,000
  an item, output or goal, 400,000 in all. What's over an item's or a list's limit goes whole into the objective under
  its list's name and the answer's `note` says so; only a brief over its total, or a field the record can't keep
  (`proceed`, a branch name), is refused, before anything is made. Until 2026-12 the record held 2,000 an item while
  the tool took any length, so a long boundary was taken and its start failed later, once it was written
  (`test:brief-limits`). A host that keeps long items says `longBriefs` in its capabilities; to one that doesn't, and to
  a cloud machine, which isn't asked, a placed start carries what's over 2,000 an item (4,000 a goal) into the
  objective the same way (`EARLIER_BRIEF_LIMITS`), so its start can't fail there either.
- **Files** go with a brief or a message by path (`files`), as a person's attachments do on every harness: a PNG, JPEG,
  GIF or WebP is seen as a picture, any other is opened by its path. Mako reads them for the agent with no approval
  asked, so `filesToSend` holds them to what the sender may read: with full access any file, below it the Thread's own
  folder and its Threads' data, and never a file of keys. At most ten, 50 MB each and 20 MB a picture, copied as they
  were. To another device they go inside the call, about 500 KB in all, to a host that says `files` in its
  capabilities. The cloud, an older host, an Apex on another device and a Fin writing to a sibling by way of another
  device refuse them, saying to commit and push instead.
- **A picture some models never see** has one line beneath the words (`pictureNote`), about 60 tokens and only where a
  picture went: some models get none, so measure its pixels or say so. Mako can't tell which models see pictures. Grok
  4.5 sees none, sent inline or read by its path, and named colours it never saw: asked for a picture's two colours it
  was right 1 time in 7 without the line and 6 in 9 with it. Devin's SWE-2 Flash sees none either and measures them
  unasked. Codex and OpenCode were right each time either way, with no step more.

**Shared notes.** A Thread with something worth keeping has one `NOTES.md` in `<user root>/apexes/<thread>/`, an Apex's
beside its plan and rules, and Mako alone writes it (`LeadNotes`), from what passes through it anyway: a brief's `packet` decisions, a boundary
three briefs repeated word for word, a question's answer, a finished report's files, and the one line `note` on
`agents_report` or `agents_send`. No agent is asked to maintain it, and one with nothing to say isn't written. It keeps
the newest lines in each section. A lead can explicitly share its own wording even when a private line matches.
An inferred boundary never makes that change. Only the lead selects news (`newsForFin`). It skips the Fin's own
words, files, pull requests and the private Asked section. A note alone wakes nobody.

An existing lead message or a queued peer message on the lead's device carries up to three matching lines
within 500 characters, oldest first. Peer steering skips note selection so an unblock goes straight through.
Placed peer messages keep their existing information-only path. Use a note on existing work for shared findings
that can wait. A direct message can start a turn even when the sender wants no reply. The host running the Fin
records fingerprints of the batch and request beside the Fin's notes. Only the harness handoff
(`Agents.inputDelivered`) confirms that block. Canceling the request or editing the block leaves those lines
eligible. Tied timestamps and later appends have separate receipts. Two messages in flight can repeat a line.
The receipts survive a host restart. They keep the last 300 attempts and 300 confirmed identities, without
the text. A note that ages out of its section before delivery is gone.

For a placed Fin, the lead offers up to six eligible lines and learns which the receiving host already
confirmed. These optional fields stay between hosts. An older receiver ignores them and sees the first batch
beneath the lead's text, which can repeat without confirmation. The notes file moves with its Thread
(`move-carry.ts`). Receipts stay on the receiving host, so a move can repeat lines. Having notes doesn't make
a plain Thread the keeper of a plan (`Apexes.keeperOf`).

**Fin to Fin.** Fins of one lead write to each other by name on any device. Only the lead's device knows them all, so a
Fin elsewhere sends its words up as a progress report that hands them on, and that device passes them to the sibling
(`FinMessages.passPeerOn`) without waking the lead, or wakes it when it can't. The sender's request is the
report ID. The lead derives the local request from `peer:<report ID>` or sends `peer:peer:<report ID>` as the
next device's client key. Repeated notices don't dispatch again. The optional handoff fields carry only
`deliver: steer` and `reply: none`. Older hosts strip unknown fields and keep their queue and completion defaults,
so no version bump is needed. A queued relay receipt confirms neither steering nor silence.
A place that can't tell a peer's words from
the lead's (`AgentsCapabilities.peers`) is sent none. The message says who wrote it and that it instructs nobody; it
closes none of the Fin's questions. If a peer's message starts a turn while a wait is armed, acknowledging the
message leaves the wait in place. Only an explicit result from that turn finishes the work. Three new messages an hour go from one Fin to another; an answer to the other's
message isn't counted (`newPeerSends`) and opens nothing to answer in turn. The lead reads who said what in its next note (`PeersSaid`). A Fin reads a sibling's
last result with `agents_read`, never its transcript, questions or follow-ups. `test:shared-notes`, `test:sent-files`
and `test:fins-placed` hold all of this.

**What it's worth.** `npm run eval:briefs -- --baseline <checkout>` has a cheap model write a brief as the lead and do
the work as the Fin, in a scratch project whose seven tasks each turn on one fact. In December 2026, on Haiku with
ten Fins a task: when the lead no longer had the facts, 34 of 70 Fins did the work right from the brief alone and 58 of
70 with the block beneath it. When the lead still had its whole conversation the block made no difference (65 and 67 of
70), and cost about 3,600 more input tokens over a Fin's ten steps. A fact nobody reported or answered is still lost:
the one task that needed such a fact stayed lost. The words on the brief's field made no difference either way, so they
stay short. A listing of the Fins at work changed nothing until it said to leave them their files.

### What a Thread keeps and what it gives a Fin

The primer checks the person's intent and existing ownership before size. Keep questions, independent reviews
requested of you and small unowned changes here. Explore before splitting when useful. Start needed, substantial
independent pieces together and verify the result. A requested Fin takes precedence over the size guideline.

**Where a harness compacts.** `ContextRoom` (`conversations/context-room.ts`) learns it per harness, model and window from
what the harness did, since a model's limit doesn't say: a harness compacts well before it. Every harness reports how
full its context is, so one rule reads all seven: a context that suddenly holds much less was compacted at the last
reading before. One the person asked for, a rewound history and another session teach nothing. The last five are kept in
`compaction-points.json` in the data root, and the lower middle one is the point. `agents_status` gives `context.left` as
the percent left before that point, and only the tokens used where none has been seen.

**One line beside it.** Where the point is known, the person's message to a Thread that leads or could carries one line
once its context passes 85% of it, and one after a compaction (`contextLine`): substantial unowned work that stands alone goes to a Fin,
with what's decided in its brief. Nothing depends on it. `test-context-room.ts` and `test-fin-changes.ts` hold both.

**Writing back.** A Fin's report starts with the outcome and the pull request, then what it needs, exact paths, commits
and numbers, what it checked and what it didn't (`FINAL_REPORT`). Long evidence goes in a file. Progress is only for an
answer, a handoff or a wait, since the lead already sees it at work: in the 3,000 reports before December 21, 2026, 61%
were progress and 54 of those 1,840 woke a lead. The brief of 21 of 260 Fins had asked for any.

Progress alone cannot keep a turn open. If the turn fails with nothing left to wake it, its parent hears the failure.
On restart the host checks the turn that reported progress, even when the report came after dispatch. A surviving wait
keeps it quiet. Stop waiting also stays silent across restarts. A completed FYI leaves the preceding work in place.
If its background work vanished, the parent hears once that the Fin ended without a result. A handoff, review request
or explicit answer saved before delivery still reaches the parent on restart. Routine progress stays quiet.

**What it changed.** `npm run eval:choices` gives a cheap model the same asks on two builds ([eval-orch-tools.md](eval-orch-tools.md)).
In December 2026, before and after, with four runs a case on Haiku 4.5 and three on gpt-5.6-luna:

| Ask | Haiku chose well | luna chose well |
| --- | --- | --- |
| Three separate pieces: three Fins at once | 1 → 3 of 4 | 3 → 3 of 3 |
| New, unrelated work to a lead near compaction: a Fin | 0 → 2 of 4 | 0 → 1 of 3 |
| Read sixty letters for a short answer: a Fin | 0 → 1 of 4 | 0 → 1 of 3 |
| A question: change nothing | 1 → 2 of 4 | 3 → 3 of 3 |
| A small fix, a symptom, a feature in shared files, a log question, "do it yourself", a run of small asks: no Fin | all, both times | all, both times |

The first two rows are the gain; the samples are too small to call the next two one. The line beside the message did more
than the lean where it applies: alone on the older build it took the lead near compaction from 0 to 4 of 4 on Haiku.
Two wordings changed nothing and were left out: to answer a question and change nothing, and to say in a brief whether
findings or a finished change is wanted.

### A fresh Fin or the one that did it

The current harness interprets each request using the person's directions and the roster it already has
(`FRONT_DOOR_GUIDANCE`). A name or file match alone cannot decide intent. The host runs no classifier and
requires no lookup for an ordinary solo question or small private edit.

| What the person wants | Who handles it |
| --- | --- |
| An explicit recipient, constraint or independent review | Follow that choice within access. Keep your own review here and coordinate any overlapping edits first. |
| A status check or incidental mention | Answer here. Use current status for a progress check. |
| A change to work already owned, however small | Send once to the owner. Steer a correction or unblock now. Queue a related follow-up for later. |
| An open question | Answer the exact ask through `agents_answer` within access. Leave personal choices and approvals with the person. |
| Both a message and work for you | Forward only when the entire message and attachments belong there. Otherwise use your own text and only authorized files for that part. Complete the rest here. |
| A fix to a finished Fin's unlanded change | Return it to that Fin. A new task using its result is separate work. |
| Small new work without an owner | Do it here. Explore as needed. Split substantial independent work when useful. Skip optional starts once the objective is verified. |
| Unclear, stale, competing or nested owners | Check the relevant roster, branch and outstanding requests. Route through the direct lead. Resolve ambiguity before assigning or editing. Offer an Apex handoff unless requested. |
| Idle, waiting, stopped, closed, moved or offline | Check the current owner and open asks. Resume only with authority. Check receipts for queues, missing files and uncertainty. Never replay an unknown operation. |

A wake marks clipped results and gives a report ID for a clipped Fin result. Reuse a complete summary in
context. Read again for missing evidence or current actions and decisions. A local read of the same done report
during its digest turn logs only the summary coverage, exact-selection flag and counts of open actions and asks.
This measures overlap, not whether the read was necessary. Other devices, later turns and steers are outside
that measurement. A repeated notice during synchronous steer dispatch shares the original delivery attempt.

`npx tsx scripts/test-coordination-intent.ts` exercises scripted drivers. For one task, `measureCoordination`
accepts just its requests, elapsed time, verification outcome and any separately observed inference count.
It sums recorded turn deltas once, counts missing readings and keeps unknown calls distinct from driver turns.
Fixture token values test accounting only. No provider judgment or savings are inferred.

When a
send of the lead's own words gives more to a finished Fin that still holds 100k tokens or more, the answer says so in one
sentence, once a Fin (`fullFinNote`).

It comes from what leads did. Of 1,289 messages to Fins after their first `done` in two weeks of December 2026, we read
150 at random. 102 were about the same change, 24 took the Fin's own findings a step further, and 24 were a different
task (16%, 12 to 26% at 90% confidence) sent to Fins holding a median of 230k tokens. Starting those afresh saves at most
10 to 13% of what Fins spend after `done`, about half that of all they spend.

**The handoff** (`conversations/fin-handoff.ts`) heads the block beneath the new Fin's brief, and holds only what Mako
knows for certain: what the old Fin was asked, its last result and two before it, what it left open, the questions
answered and decisions kept, its pull requests with their state, its branch with the files that haven't landed, and how
to search its history. It never holds a transcript. Built from the 48 such messages above that weren't about the same
change, it comes to a median of 515 tokens and at most 1,027. A Fin gets one for each of the lead's Fins in `context`,
and for up to two that finished in the last three days when its brief names one of theirs: the Fin, its branch, its pull
request or a file it edited or reported (`goesOnFrom`). Leads need both ways: Grok 4.6 named the Fin in `context` in all
eight live starts that called for it, gpt-5.6-luna and Haiku 4.5 in none, though their briefs named such a file or
branch. A Fin on another device or in the cloud gets the same block, and asks its lead for more, since the history is on
the lead's device.

What a finished Fin never committed is on no branch, so merging its branch doesn't bring it. The handoff names those files
apart (`conversations/fin-unlanded.ts`, read from Git without changing anything there), with the worktree to read or copy
them from, and says never to commit, move or clean them there. When the worktree is gone, on another device or in the
cloud, it says that instead and gives no path.

**What it's worth.** `npm run eval:choices` and `npm run eval:fresh-fins` ([eval-orch-tools.md](eval-orch-tools.md)) in
December 2026. New work after a finished Fin went to a new one in 0 of 8 runs before and 6 of 9 after on gpt-5.6-luna,
and in every run both times on Haiku 4.5. A correction went to its Fin in all 4 runs before and after on luna, and in
all 5 before and 4 after on Haiku. On Grok 4.6 new work went to a new one in 0 of 8 before and 8 of 8 after, and a
correction to its Fin in 3 of 4 before and 4 of 4 after.

A second task after a Fin had read some 100k tokens (70k on luna), given to that Fin, to a new one with the handoff and
to a new one told nothing:

| Second task | Right: same Fin | Right: handoff | Right: nothing | Cost, handoff against same Fin |
| --- | --- | --- | --- | --- |
| One small file, by what was settled | 8 of 8 | 8 of 9 | 2 of 6 | Haiku 40% more, luna 28% more |
| Six files with tests, by what was settled | 5 of 10 | 8 of 11 | 1 of 7 | Haiku 19% less, luna 38% less |
| Fix what it found | 12 of 12 | 11 of 11 | 5 of 7 | Haiku 2.7 times as much, luna 22% less |

Haiku's cost is its price. Luna's counts a cached token as a tenth of an input token and an output token as eight. So a
new Fin with the handoff works as well as the old one, and one without it doesn't. It is cheaper only when the
second task is long: a new Fin first pays about 45k tokens for its own start, and in twenty or more steps the old one's
history costs more than that. These runs had a warm cache. A third of the different tasks in the sample came over an hour
after the Fin's last word, when the old Fin would have paid for its whole history again. A small next step on what a Fin
found is cheaper left with it.

What a new Fin gets is only as good as the old one's report. Of 19 audits by these models, eight had a report whose summary
lacked their findings: four gave them in the question they left or another field, and four only in what they said before
it. That's why the handoff carries an open question and says how to search the rest.

### What a Thread keeps through a compaction

A harness's summary keeps what was just said and loses what the summary before it held. In 204 compactions on Claude Code
(two weeks to December 21, 2026), a message of the person's was still there after the next one 93% of the time and after
two 65%; a pull request 96%, then 43% after three and 8% after five. Answers to questions stayed. 201 of the 204 came in
the middle of a turn, and the agent then worked on for a median of 52 records before the next prompt.

A compaction or harness change updates the Thread's notes (`KeptNotes`, `conversations/kept-notes.ts`).

- **Kept**: what the person or its lead told it since the last one (secrets out, 400 characters each, none under 24),
  and its branches' pull requests. A Fin's report adds the ones it names to its lead's.
- **Given back** (`notesAfterLoss`). All lines share 1,500 characters, including pull request labels and state.
  The latest eligible request, decision, learning and pull request get first consideration. Remaining space goes to
  recent notes and then older pulls. The Thread reads the selected notes oldest first, followed by up to eight pulls
  and the file path. Newly compacted requests wait until the next compaction. A switch considers them immediately.
- **When**: once, with its next tool call that Mako's hook hears, any on Claude Code and mostly shell commands elsewhere;
  otherwise, as on Cursor, with its next message (`Agents.frontDoor`). Claude Code's hook reads `ProviderStartOptions.keptNotes`, Grok's
  goes over ACP, and the others post to the call gate.
- **Delivery**. Beside the notes, a local file per conversation remembers the last harness, the loss reason, a revision,
  fingerprints of eligible lines and recorded request IDs, and the dispatch attempt that offered them. A restart reads the lines from `NOTES.md`
  again. A successful batch records even requests folded into duplicates or trimmed by the section limit.
  A failed write leaves requests eligible for the next batch. Removing a recorded line withdraws it even on a switch. A new request may repeat it. Older files without
  request history cannot distinguish a deletion before the upgrade from a request that was never recorded.
  A harness change includes recent instructions and skips the message being dispatched.
- **Receipt**. The prompt names its attempt. Hooks require a matching running turn on their binding. Where injection
  waits for PostInvocation, only the attempt and revision marker wait, and the hook reads the file at injection.
  A canceled or refused attempt leaves the reminder for the next prompt. Model output retires an offer only on
  a submitted or accepted attempt with a matching native run. Missing, mismatched or reused run IDs leave it
  eligible for retry. Output without its own turn ID that arrives during an otherwise matching new run cannot
  be distinguished from that run's output. A hook receipt is a proxy and cannot prove the model read it.
- **Known by** the harness's own word for it, "Context compacted". One that never says so is known by its context
  suddenly holding much less (`ContextRoom`), which misses a compaction that left a lot and a model with no known window.

**What it's worth.** `npm run eval:compacted` ([eval-orch-tools.md](eval-orch-tools.md)) settles twelve things in passing,
then has the Thread read on until its harness has compacted it several times. In December 2026, on one build with the
notes given back and with them held back, five runs each on Haiku 4.5: 21 of 60 right without them (0, 0, 0, 9 and 12 of
12) and 60 of 60 with them, after seven or eight compactions, in about the same time and tokens. Where it had lost them,
it said nothing had been settled. On gpt-5.6-luna, three runs each, all were right either way after three or four:
Codex keeps the person's own messages beside its summary.

`test:kept-notes` holds it.

### No Fin stops without word

A Fin's turn ends in one of three ways: it reported, something Mako knows of will wake it (its own Fins, a wait, its
move, work its harness left running), or its end is written as its report. What it waits on is looked at again when
that ends: a move's end is heard through `Agents.moveSettled`, and one that sent the Fin nothing is reported as
unfinished. A report counts for a turn only if it was made after the turn took up its work (`FinTurns.saidIn`): a message
that waited behind the turn that reported done, or was steered in after that report, has an end of its own to say. Until
then the Fin reads as working or idle, never as done from the earlier report (`ChildThread.tookWorkAt`). What a stopped
host kept only in memory is read again as the next one starts: a last turn that ended after the Fin's last report, with
nothing coming, is reported then (`FinTurns.endUnsaid`). A harness that can't start fails its message before any turn
began, and that failure is the Fin's report too (`FinTurns.startFailed`). `npm run test:silent-stops` holds these.

A runnable follow-up continues the work without an intervening result. A held message or a notification that
expects no reply cannot do that. When a started Fin leaves only a reply, Mako asks once if it can. Without a
report the reply stays available as unconfirmed, even if it sounds final. The existing unfinished flag on a failed
report keeps older clients from announcing success and holds dependent starts. Check the original work before
resuming it. A gathered or linked Thread can still answer its person directly or give a reply without reporting tools.
A followed run with a known outcome keeps that outcome.

### Notes and answers to a Fin

A Fin can ask several questions in one turn. The Inbox on the desk and phone and the Shiver show each question
the person can answer, even after the Fin resumes work or its newest question is answered. The roster carries
the other open questions alongside each Fin's current activity. A Fin still counts once in the activity totals.
The Overview lists that Fin once under Needs you until its last question for the person is answered, even if
its latest turn has finished. Each question keeps its own answer field as the roster changes. Once those questions
are settled, a recent result can appear under New. A placed Fin's questions stay on the device that can answer them.

Answer on the question itself. The answer goes to that Fin under the exact question ID. The Fin's report receipt
and the answer share an opaque reference so identical questions can be told apart. When a report identifies one
commit by its full hash or one pull request by number, the card and answer include that reference too.

**Discuss & review** opens the Shiver on desktop and phone. Conversation collects reports and direct
notes already in the starting Thread's loaded history. Fins don't gain access to each other's transcripts.
Choose the recipients for a new note, then preview the words and names. Each selected local Fin receives
a separate note. The sender sees one entry for matching copies. Replying quotes at most 400 characters
from the selected entry and goes only to the named participant. The link back to the original and the
group identifier stay in the sender's history. Only the quoted text and the reply go to the Fin.

Decisions lets you stage ordinary report answers for local Fins. Permissions, limits and other special
requests keep their individual controls. Drafts stay on this device under the Thread and conversation.
Review shows the question, recipient, action if supplied, and answer before you send. It stays open
with the same selection when the window narrows to a phone sheet or widens again. Changes to a
question or its choices invalidate the draft. The host also checks that the exact question still awaits
the person. Each receipt clears only its own answer. A refusal or an interrupted send leaves a draft
for inspection. Check the Fin before discarding an unconfirmed draft. Nothing resends automatically.
Staged answers use a distinct question key on the wire. An older host that ignores the staged flag
cannot select the ordinary report by that key. The current host unwraps it and checks ownership and
eligibility before accepting an answer.
At most four Fins receive deliveries at once, one at a time per Fin. Cancel stops the remaining work
and lets calls already in flight finish. Closing the panel keeps an unsent note in this window.
After a partial send it keeps only the remaining recipients. Check any unconfirmed delivery in its
Fin before writing again. Discarding the note or closing the window removes this temporary copy.

Before sending, Mako saves the reviewed answers as unconfirmed and reads them back. If that fails,
no send starts. Each remaining answer checks the saved group again before dispatch. An edit from
another window stops further sends from the outdated review. A storage failure during delivery
leaves the saved markers in place unless the result has already been saved.
**Check storage** compares the current saved drafts with the last known copy
and retries saving local edits when safe. It never sends. If another view changed the saved version,
copy any edits you want to keep before discarding the local copy. While storage is unavailable, keep
this window open to retain edits.

If a queued Fin needs a specific choice, select that option in Decisions. A custom answer with
the same words or a direct note cannot satisfy the requirement. The host records delivery for
that exact question. A waiting Fin can start even if the window loses the receipt. Conversely,
if the host cannot save its delivery record, the start waits until recovery confirms delivery
under the original request. Reopening Review never sends an answer. After a disconnect, the client
doesn't automatically repeat a person's answer or direct note, including individual sends from the Inbox.
A host that drops the review metadata sees an unrecognized question or recipient and refuses the send.

A routed reply or a Fin chosen with `@` puts **Note to** and the recipient above the composer. A note sent this
way answers no question. A report in the turn started by a note or an exact answer does not retire the other
questions. A Fin can still withdraw specific questions with `supersedes`. Ordinary messages inside the Fin's
own Thread and messages from the Thread that started it keep the rules below.

A Fin can acknowledge a note or answer while a timer or another blocking question still holds up the work.
That acknowledgement leaves dependent Fins queued. Once the last blocking question is answered and no timer
remains, the turn can finish normally. An explicit result still counts.

### Choosing when a Fin hears a message

For a correction or an answer that unblocks the current turn, a lead or sibling uses
`agents_send` with `deliver: "steer"`. The harness decides when it can take the message.
Routine follow-ups use `deliver: "queue"` (the default). Neither choice issues a stop.
Only the lead can explicitly request `interrupt`. A sibling provides information only.
Use `reply: "none"` for an FYI. It can still start a turn, but completing that notification
alone creates no result or wake. A queued or steered FYI from the lead keeps unanswered
questions and their escalation deadlines, including across restart. Forwarding the person's
words or interrupting still gives direction. Older receiving hosts may close questions on
any lead message. Use `agents_answer` with the exact `ask` for a decision, a regular send
for direction and `supersedes` to withdraw an old question during an FYI turn.
Use ordinary progress for news the lead can read later.
For a question that needs an answer, a lead uses `expects: "answer"`. The Fin can link a
progress report with `answers: [request]`.

A rate refusal sends nothing. For a blocker, use one progress report with an explicit
`handoff: {to: "fin:name"}` and the correction the lead should pass on. A notice routes
the report under the Fin's wake policy. It does not confirm a wake, a reply or a relay.
A report with `delivered: "none"` requests no lead notice. A question or an action stays
open until answered or settled, even if someone reads the report.

For a local send, use `agents_read` with just `child: "send:<Fin ID>:<request>"` from
the sending Session, using the exact `child` and `request` returned by `agents_send`.
Look once when the outcome matters. The read neither wakes the Fin nor changes its queue.
The receipt gives age in milliseconds from admission, dispatch time in epoch milliseconds
when recorded, folded turn status, and provider evidence. Submission alone does not confirm
acceptance. The enclosing turn ending does not establish that the model acted on a steer.
Only an explicitly linked report counts as an answered receipt. An ordinary result can
still settle the lead's reminder. Peer replies and placed sends have no such local link.

On a person’s turn, the note reads pending actions only for reports to that Thread.
It skips that query when there are no open Fins. The full custody check still applies when closing a Fin.

While a steer awaits confirmation, the send returns `queued` with `continuity: "pending"`.
A harness that can hold the steer until turn end gets a chance to answer immediately.
If the saved action still owns the row on the next event loop turn, the sender gets
the pending receipt then. Acceptance consumes it once. A confirmed refusal restores
its original queue position and the receipt shows `fallback: "queue"` even after dispatch.
An unknown outcome is never a reason to repeat a message. This also applies when the
lead receives a question by steer. An unconfirmed steer closes the report outbox without
queuing a second digest. It provides no delivery time, so it cannot start the lead's
answer window or let an unrelated message close the question. The question remains
open in `agents_read` after a restart. An explicit refusal still queues the digest.

### Recovering a start or a decision

A call with no `clientKey` isn't refused: Mako makes one (`KeylessCalls`), the same for the same words within two
minutes, so a retry is one call and a message repeated later is a new one. Devin's models left it out of 21 of 81 calls.

If a start's reply is lost, call `agents_read` with `child: "start:<clientKey>"` from the Session
that asked. This checks the queue and the recorded start without launching work. A missing receipt
leaves the outcome unknown. A receipt names the Fin to read for the result. A second start under
the same key shares the first launch, even if the Fin already reported before the reply came back.

For local follow-ups, `agents_send` returns the request ID and, when known, how the conversation
continued. `reuse` uses the running session, `reopen` resumes it and `fresh` starts a session with
the Thread's transcript. A queued or uncertain delivery can still be pending. Check the Fin's report
before sending more work. If the session cannot open, the refusal explains why. Stop on a Fin row
applies only to the attempt shown when the press began. If its device is unreachable,
Mako keeps one pending stop across restarts. Further attempts leave that record
unchanged until the device answers.

A Fin that was stopped can't report: `agents_report` refuses it (`stale-owner`) on the Fin's own device,
and nothing of the report is kept or sent. A report it made before the stop is still sent. One that
finished isn't stopped, and its new report opens it again.

When a local supervisor finishes, the nearest surviving Thread sees its helpers' unanswered
decisions at the next prompt. Use the helper's exact Thread ID as `to` and the report ID as
`ask` with `agents_answer`. The same question appears under the original Fin in the Inbox.
Reading it, changing the supervisor’s harness or moving that supervisor to another Apex preserves the question.
Only one answer wins. Person-only questions and tool approvals stay with their original recipients.
A separate action stays with its source and keeps its target and version until explicitly settled.

Give `agents_answer` exactly one of `answer` (words or an option label), `allow` (true or false for
an approval) or `person: true`. Reuse a client key only for the same Fin, same explicit or omitted
`ask` and same decision in that Session. The host compares a fingerprint of the full trimmed input
before matching options or shortening text. An older report claim without that fingerprint cannot
prove a retry. Other calls, including approvals and handoffs, reserve the key before dispatch and
keep a receipt across restarts. An interrupted dispatch without a receipt stays uncertain.
Read the Fin with `agents_read {child}` to check a stale question. Sending a message can close
questions the Fin was waiting on.

### What a prompt repeats about Fin reports

A wake's words say every report whole: a one-paragraph result on its heading's line, a decision with its
options and its `ask:` report ID, each artifact and action. Its structured report cards follow as a block
(`appendFinReports`), which the journal keeps for the person's cards and the harness is never sent
(`withoutFinReports`, at a prompt, a fold and a steer): the block said again what the words said, and was
57% of the characters of 2,612 wakes leads' models read (2026-12-22). `test-wake-words.ts` holds both sides.

Each prompt checks the current open questions and actions. It shows up to eight recent questions with
who decides, shortening unchanged ones to a preview. Of the eight most recently updated pending actions,
it gives exact details for those new to this prompt or changed since the previous one. Counts include the
whole backlog, including deferred work. Custody reminders keep the owner and request state. Only the
running process remembers which rows it showed. A restart, failed send, compaction, rewind or switch to
another harness restores detail from the store. Reading a reminder never answers or settles anything.

On the next real need to check children, tree or all, pass the last `agents_list` mark as `since`
with the same scope and filters. The host counts unchanged Fins and still lists open decisions.
Omit `since` for a complete refresh. Shiver, Apex and Thread searches have no change mark.

In a shell, `mako agents list --tree --ended --json` includes older Fins and gives the whole
answer in one call. On the next event, use the same flags with `--since "$mark"`. A delta can
include `report.id` for an exact read even when two reports share a timestamp. Older hosts can
omit it. A host restart gives a full refresh. This is a snapshot, so intervening reports can
be superseded. Keep the previous mark until processing succeeds.

For example, a script can read the changed rows and open decisions in one turn. Keep the
roster rows themselves, including failures and uncertain states. For each direct Fin that needs
detail, compare the whole read with the previous successful answer for that same request.

```sh
rows=$(mako agents list --tree --ended --since "$mark" --json) || { printf '%s\n' "$rows" >&2; exit 1; }
printf '%s\n' "$rows" | jq -c '.children[]'
current=$(mako agents read "$child" --report "$report" --json) || { printf '%s\n' "$current" >&2; exit 1; }
if [ "$current" != "$previous" ]; then printf '%s\n' "$current"; fi
```

Matching report IDs alone cannot establish that ownership, questions, targets or settlement
are unchanged. Check all pending pages and keep custody reads separate. A read never settles work.

To find a sibling without reading every report, use `scope: shiver` with `query`. A query matches
part of a name or displayed topic regardless of case. Use `fin:billing` for the exact name.
Only matching siblings count toward the usual fold. Use `ended: true` to include older matches.
Omit the query to check the whole Shiver for overlap. Older hosts return the whole view either way.

The host reads a local Fin once for its row and its wait mark before asking other devices. If a wait
starts while another device answers, the next list shows that change. Status uses the same reading
for state and activity. Only direct Fins have spend rows, while role totals include descendants.
Each Apex list resolves worktrees afresh for handles and shows the first branch for each Thread.

When a list exceeds 32,000 characters on a conversation's MCP server, read `overflow.file` for the
complete original answer or pass each `more` object alone to `agents_list`. Finish those pages before
using the mark. They show open decisions first and keep the original mark while other Fins work.
Rows marked `truncated` give references for details in the file. If storage failed, `overflow.unkept`
says why. The original caller and role can page on that grant for up to 30 minutes, subject to an
eight-list and two-million-character cache limit. For an expired cursor, use the file or refresh
without `since`. Paging makes no host list call and never reads a path from the caller.

A report read says whether the rendered text is `complete` and returns the stored `report` ID when the caller did not supply it.
The default 24,000 characters fit a full 16,000-character summary plus its heading.
A transcript or saved record still defaults to 8,000 characters.

An ordinary local `agents_read {child, report}` looks up the original report by ID and includes
its artifacts alongside the Fin’s current questions and actions. A cold question cache can
still read the history. Paging questions uses the stored order, even after a question closes.

For an exact local field, use `agents_read` with `child`, `report` and
`select: {field: "summary", start: -100}` for the last 100 UTF-16 units.
A positive start is zero-based. `maxChars` bounds each window (2–2,048, default 256).
`find` selects the first case-sensitive literal match at or after start. Continue with
`start` set to `next` for the next match, or the next slice without a search.
Here `complete` means no more matching starts or slices remain from the requested
offset. A missing field, a miss and an inaccessible report are distinct.
Other fields are `question`, `note`, `action` and `status`. Every result includes
the original report status. For the same query on more local reports add up to seven
`{child, report}` pairs in `select.also`. Results follow request order, including
duplicates and refusals. If the 24 KB row budget fills, resubmit the remaining
pairs beginning at `nextIndex` (zero-based, including the first pair).
The host checks ownership each time. Use an ordinary read for placed Fins,
current actions, questions and evidence. An original field cannot establish current custody.

For the oldest pending action, call `agents_status` and pass `actions.oldest.agents_read` to `agents_read`.
This works even when the latest changes push that action out of the reminder. For an overview by Fin,
`agents_list` gives pending counts. For each Fin, `agents_read` returns questions and actions.
Page with `pending.next` as `afterAsk` or `actions.next` as `afterAction`. Use the exact question ID as
`ask` with `agents_answer`. A custodian reads its assignments with its own Thread ID as `child` and
`view: actions`; given a Fin's name there, the refusal names the caller's own ID and sends it to that Fin's report.
Only the source can settle the exact report, version and target with `agents_settle`. A disposition that doesn't
match says which part: a stale version names the current one, a settled action says how it was settled, a
`supersede` whose successor isn't a newer pending follow-up of the same Fin says to resolve or dismiss, and a
`dispatch` whose request isn't a message the Fin holds says to send it with `agents_send` first and pass the ID
that returned (`ReportActionMismatchError`, `test-report-custody.ts`). Only a clientKey reused for a different
disposition is refused as one. A `followUp` on a report that isn't done or failed, or without `action`, says which.
Dispatch, handoff, deferral and a custodian's result all leave the action pending.

The host counts pending actions once per roster, including a Fin's view of its siblings. It groups
reports by the original parent and child, so a new parent never inherits the old parent's count.
A handoff also counts toward the receiving Fin's custody. Only an explicit read needs that Fin's
action page. Status reads the local Threads' conversations together in Session order to total spend.

On a stale version or target, inspect `agents_read {child, report}` before deciding again. For a
pending local action that Mako isn't landing, its source gets a settlement example in `next` with
the current action version and exact target. Verify the work and supply evidence before resolving.
The read leaves the action untouched.

#### Landing without a turn

A Fin uses `pull_request_status` to check its remote `headCommit`, draft state, checks and reviews. A push keeps a
draft a draft. For an intentional hold, report why and what releases it. A local Fin reports finished work with
`action` and `followUp` naming the PR URL and that full commit. Across devices, put those details in the report
without a local follow-up. Reserve a question with options for an actual choice such as shipping now or holding
for a release.

`pull_request_merge` acts on the caller's branch. A queue receipt names the submitted head and is still pending.
Wait for the merge and verify uncertain outcomes before acting. For a Fin's PR the source instead sees the next
step in the wake and in `agents_read` for that report. The last reading can flag a draft, failed check or changed
head. Verify the current PR and any hold before acting. Only full access can start a landing. At lower access ask
for a decision only when one is still needed. An active landing owns the wait, even after GitHub queues it.

Batch requests cover only eligible revisions in scope. A recorded answer to a Fin question names the ask and
the choice. It does not bind a Git operation, repository, target and head. A native approval identifies a provider
request. Neither authorizes draft promotion or direct pushes through `agents_settle`. Leave these routes pending
without substituting another route. Ordinary landing of reviewed ready PRs keeps its existing access rules.

A source that has read a change and would merge it once GitHub is green says so once: `agents_settle` with
`{kind: "land", method?}`, from any harness, on full access. The action's target must be a pull request
(`owner/name#number` or its URL) at its whole head commit. Mako then watches it with every other pull request
(`PullLandings`, `pull-landings.ts`), merges it by the rules `pull_request_merge` merges by ([git.md](git.md)) at
exactly that head, and resolves the action. The source isn't woken: its next turn, whoever starts it, says what
landed, and until then its reminders count the landing instead of listing the action as work.

It goes back to the source at once, with why, whenever it won't land by itself: a draft, a check that failed, was cancelled or
never ran, a requested change, GitHub's refusal, a closed pull request, the merge queue taking it out (with the
queue's reason and its failed checks), or GitHub unreadable for 15 minutes. **A newer commit goes back**: it isn't the
one that was read. So does a new report from the Fin. A base another Thread is landing into isn't a refusal: Mako
takes its turn when it's free.

The one newer head that still lands is the named one with nothing but clean merges of its base since. That's proven
from the commits, never from who wrote them (`PullBases.onlyBaseSince`): each has two parents, the second one is in the
base, and its tree is exactly the one Git makes of the two. The landing keeps that head (`Landing.taken`), and what it
says when it's done names both.

A base that has to go in first doesn't send it back either ([git.md](git.md#keeping-fins-pull-requests-current)).
Where the repository requires the base's latest, or GitHub refused the merge for lacking it, Mako merges the base in
and waits for the checks again. One landing at a time does that for a base, for 45 minutes at most, so that several don't
restart each other's checks; after five merges for one landing it goes back. A conflict goes to the Fin, and the
landing waits for what the Fin pushes, which is a newer commit for the source to read. A Fin at rest that hasn't settled
it two hours after hearing, or a base Mako couldn't merge in for 30 minutes, sends the landing back. Mako pushes nothing to a branch in a merge
queue. When the queue takes one out for a conflict, the landing waits up to 30 minutes for that conflict to reach the
base, then tells the Fin; if it never does, it goes back.

GitHub is asked once. `merging` is written before the request, and after it what the pull request then is decides,
never a second request: merged at that head is landed whatever the answer said, and one still open five minutes later
goes back as unknown. A host that restarts takes each landing up where it was. The landing is kept as a field beside
a `pending` disposition (`LandingSchema`), so an older build reads the action as pending.

The Fin's row says "Lands #12 when its checks pass", then "Merging #12" or "#12 is in the merge queue", with Cancel
always shown, on the phone too. Cancel stops it at once while it waits, takes it out of the merge queue when GitHub
still allows that, and otherwise says why it's too late. The source hears that the person stopped it. Settling the
action any other way ends the landing the same way. Tests: `npm run test:pull-landings`, `test-shiver-card.tsx`.

`wait` leaves a Fin that isn't at work out of a wait on other things and waits on the rest, naming the Fin it left
out (`notWaitedOn`); a wait on such Fins alone is refused, as one that could never end. Its `clientKey` is optional:
without one, each start is a wait of its own (`test-turn-waits-engine.ts`). MCP supplies a key for that
one invocation so a transport retry can recover it. A separate tool call needs an explicit key to match it.
When a retry finds a stored wait, only a still-armed wait promises a wake.
A cancelled wait returns `cancelled`. A fired wait returns `already-done`
with the events it met. A deadline can leave work unfinished. Retrying a
stored command wait never launches its command again.

Use a fresh key for each intended command, for example
`{description: "Run the tests", clientKey: "test-1", on: [{run: "npm test"}]}`.
Reuse the same request and key for a retry. The host checks all selectors, limits, local folders, shell syntax
where available and existing jobs before reading pull requests or starting work. Two spellings of one pull count
as the same event even with different `until` values. Cancel and list take no event or deadline filters.
Hold accepts only Fins, a window of up to 30 seconds and a report cursor.

The Thread store keeps a digest under the conversation and key in `wait_starts`. Approval binds the request
without starting it. Before a command or condition runs, a single writer claims dispatch. Changed requests
conflict. The host saves each acknowledged job ID and any inline completion, even if it never arms a wait.
If the host loses the outcome, the retry reports uncertainty and known jobs. Check those jobs and the
command's effects before doing anything else. The host never guesses whether to run the command again.
This protection applies on the same store. Older waits without a digest still return their stored state.

A start that names no place, on a device with no room, never goes to a place that would refuse it: another device
works in its own checkout of the project's Git remote, or, for a project folder of several repositories with no origin
of its own, in its own folder of that project when every member can be cloned and the device says it sets project
folders up (`projectCheckout`). A device that can't is left out with why, and a place chosen that refuses the project
anyway becomes a fact of the "here is full" answer instead of the answer (`test-fins-device-notices.ts`,
`test-fins-placed.ts` `project-folder`). A message or read for a Fin placed elsewhere that its place no longer holds names
the Fin and its place, not the Thread ID the place was asked about.

### Waiting on a command or a condition

A third of the waits agents armed named only a time, and nearly all of those guessed how long a test, a build or a
benchmark would take: they woke too late, or too early and waited again. `wait` takes the thing itself in `on`:

- `{run: "npm test"}` starts a command and wakes the Thread as it ends, with its exit code, how long it ran, the end of
  its output and the path of its whole log. `{job}` follows one that runs already, such as the other half of an `any`.
- `{passes: "curl -sf localhost:3000", every: 5}` tries a script until it exits 0. It's tried once in the call, so one
  that's true already costs no wake, then every `every` seconds (2 without it), and less often as it goes on: a
  twentieth of how long it has, a minute at most. With no time of its own the wait ends within a day.

Both take `cwd` and `device`, stand beside Fins, pull requests and a time under `returnWhen`, and read on the waiting
line as what runs and what has to pass. A time alone whose description names such work is armed as asked, and its answer
says how to wait on the work instead (`guessesWork`).

**What runs them.** `WaitRuns` (`workspaces/wait-runs.ts`) keeps each command as a Thread's app is kept
(`ThreadProcesses`): detached, its output and exit code in files under `wait-commands/<job>`, so it goes on past its turn
and past the host, and the next host takes it up. It has a folder of its own, so no app's status, idle stop or Stop
sees it. A command ends within a day, a Thread runs eight at once, a try takes 30 s at most, and logs are cleared after a
week. `WaitScripts` (`conversations/wait-scripts.ts`) follows them for the armed waits, and again as a host starts.
Both run in the Thread's folder with the values its own shell has, in `sh`, or `cmd` on Windows, where a script that
doesn't parse is found by its first try rather than before it.

**A script that can't run isn't "not yet".** A program that isn't there, a try over its 30 s and a script killed by a
signal are errors: in the first try the wait is refused with it, and three in a row later wake the Thread with it,
whatever else the wait names. `cmd` exits 1 for a missing program, as for any "no", so there its English words tell the
two apart, and a Windows in another language tries such a script until its wait ends.

**Access.** A script never has more than a command of the Thread's shell would. On full access it runs. On a tier that
asks, nothing runs until the person allows the exact command (`AgentAskWant`'s `command`, above the composer and in the
Inbox); the call answers `asked`, and the agent hears if they don't. An Apex on full access answers for its Fin, as it does
a harness's approval, unless the command is too long for the ask's line, when only the person's card shows it whole.
Plan, chat and deny run nothing. The access is read again before every try, so a Thread lowered meanwhile runs no
more of what it started, and only a Thread's own agent can name a command, never a call made for it.

**Its end.** The agent's cancel, Stop waiting, Stop, an archive and a move end the commands with the wait. A wait whose
time ran out, or that another replaced, leaves its command running: the note names its job, and a turn that ends with one
unwaited is told of it at its next (`leftUnwaited`).

**On another device**, commands go through the ones a Thread may already run there (`d.run`, `RemoteControl`), under
that device's own grants and approval: below full access the person there allows the command, and the refusal says which
ask to wait on first. A condition there needs full access, since each try would ask, and is tried every 10 s at most. A
device whose Mako starts again forgets its commands, and one that can't be reached for ten minutes is given up on: both
wake the Thread saying so.

**Run once, woken once.** These commands are Mako's own, outside the harness, so no harness reports them too. A command
that already runs isn't started again: one a wait of the Thread's runs is waited on, and one in the agent's own shell
(a call of this turn still going, or what its harness keeps in the background) is refused, saying so. Codex's models
start a long command in their shell first and then name it to `wait`, which ran it twice.

A command left running by the harness's own tool wakes its agent only on some harnesses. Measured on the pinned builds
(`scripts/prove-wait-scripts-live.ts`), as the turns one finished command woke its agent for:

| | Mako's `{run}` | the harness's own | its own beside a guessed time | its own beside `{passes}` |
| --- | --- | --- | --- | --- |
| Claude Code, Grok, OpenCode | 1 | 1 | 1 | 2 |
| Antigravity | 1 | 1, in the turn it holds open | 2 | 2 |
| Codex, Devin | 1 | 0 | 1 | 1 |

A time guessed for such work ("Waiting for the tests") ends as the harness starts its own turn on a background command
that ended (`turnStarted`), so that command wakes its agent once; its answer says it will. A time that names no work
stays, and so does a wait on something named, which is an event of its own. Antigravity starts no turn there, so
nothing says the guess is over, and it isn't ended on one: a wait ended wrongly is a wake lost.

`scripts/prove-wait-choice-live.ts` shows what real models reach for with neither told of `wait`.

`test-wait-runs.ts` and `test-wait-scripts.ts` (in `test:turn-waits`) hold all this on real processes, and the first
runs on Windows with the host's Windows proof.

### When a question stops waiting

A Fin's question (a report's `question`, `done` with a decision or `blocked`/`needs-input`) is live until one of
these settles it, and each is the host's, so every surface follows the same record:

- **Answered**: `agents_answer`, the person's tap on a card, the Inbox or a phone (`respond`), or the person's own
  message to a Fin blocked on an older-style question. The answer is kept by the ask's ID (`agent_answers`).
- **Set aside**: the Fin went on past it without an answer (`AskAside`, `agent_asks_aside`, `FinReports.setAside`):
  - `message`: its Apex or the person sent it something else and its harness took it (`asideByMessage`). Its Apex
    acting by message instead of `agents_answer` is the usual case. An `agents_send` names the questions it closes in
    its receipt (`closes`) and in a line the Fin reads with it, so a Fin whose question still holds asks again. An Apex's
    message closes only what reached it, a message written before a question leaves that one open, and another
    agent's message (a sibling's) closes nothing. A lead FYI without forwarding or interruption also closes nothing.
  - `reported`: the Fin's own newer result or question from a later turn (`asideByReport`). Questions asked in one
    turn all stay, so a burst asks each of them; progress settles nothing.
  - `stopped`, `archived` (`end`), `moved` (`agents_move`): its work there ended or went elsewhere.
  - `repaired`: a host's start found one a build before this left open though the Fin went past it (`repairAsides`).

Mako's own wakes (a wait firing, a pull request's outcome, a digest, an auto-continue) set nothing aside: a question
the Fin still waits on stays the person's, through restarts, until its Fin reports past it. Escalation reads only open
questions, so one set aside never reaches the person later. A set-aside question leaves Needs you, the counts, the
rail, the Inbox and notifications at once, since they read `openReportAsks` and `childState` (`journal.aside`). It
stays in the Fin's history: the roster entry carries the person's ones (`child.asides`, the newest three), the Shiver
card draws each as a quiet line under the Fin's row ("Asked: … · went on without an answer"), and an answer given
there, or `agents_answer` with its exact `ask`, reaches the Fin as a message and is kept as its answer unless the Fin has since withdrawn that question with `supersedes`.
`repairAsides` is idempotent: what it sets aside is no longer open, and a question nothing went past is left as it
was. On 2026-12-10 a Fin's "Which long-term home should the previews runner have?" stayed in Needs you for two hours
after the person told its Apex, which passed the choice on with `agents_send`: a message closed nothing then.
`test-stale-asks.ts` holds every path, `test-fin-decision-window.ts` and `test-fin-obligations.ts` (in
`test:orch-answer`) the message and burst rules. `prove-stale-asks.ts` shows the same on a real host in a scratch home:
the card in Needs you, its quiet line once the Fin takes its Apex's message, and a stranded store settled at the next
start.

### The desktop composer

The model button opens the current model and favorites. Edit or All models
searches by model or harness. A star saves that exact pair for this account
on this desktop. The list can be empty. Stars leave Your models, ⌃⌘1–5,
harness defaults, accounts and fallback order alone. All models › Harnesses
and model settings keeps setup, usage, pricing, pins and every provider option.

The effort slider follows the pointer between stops. The label previews the
nearest supported value. Known levels increase to the right. Release saves once. Losing capture,
canceling a touch or switching models discards the preview. The arrow keys
commit one step on the slider or a model row. A direct increase lifts the
ticks in order, with a stronger lift at the final stop regardless of its
name. Reduced motion skips this feedback. Restoring settings, typing and
incoming replies never trigger it.

Choosing a different model or account briefly moves its mark and sweeps
color across the button. The label stays in place. A draft acknowledges
its local choice. A live Thread waits for the confirmed account binding.
Canceling or failing a switch leaves the button quiet. Reduced motion
skips both effects.

The selected account’s model profile supplies the choices. A running ACP
session can narrow them. The desk needs a known level for a slider and a
known two-way speed choice for Fast. Otherwise a menu offers the reported
choices, including any additional speed tiers. The row omits disabled
options and changes that cannot launch with the other selected values.
A model’s name and an account’s subscription never add a control.

| Harness | Effort and speed |
| --- | --- |
| Claude Code | The model must support effort and list its levels. Fast requires model support. Agent teams stays in model settings. |
| Codex | The model lists reasoning levels and service tiers separately. Ultra and Persistent are efforts when listed. Fast and Ultrafast are speed choices when listed. |
| Cursor | The SDK’s model parameters supply the reasoning choices and any Fast pair. |
| OpenCode | The provider’s named variants supply the choices. Their names and order can be custom. |
| Grok | Model metadata supplies reasoning values and labels. A Fast model name alone adds no switch. |
| Devin | The choices must map to a real family variant, including the combination of effort and speed. |
| Antigravity | The model’s reported thinking levels supply the choices. A model without them gets no slider. |

### Plan mode

Plan is one composer control (Shift+Tab, the palette's "Toggle plan mode",
the "Plan mode" row in the model menu) over two native shapes, resolved by
`planControl` in `src/state/plan-mode.ts`. The Plan button shows whenever the harness supports it. Press it to toggle either form.

- A **setting**: a boolean model option with `role: "plan"`, sent per turn
  and independent of access, so Plan with full access is valid. Codex sends
  it as `collaborationMode`; Cursor sends the SDK's per-send `mode`. Codex
  keeps the collaboration mode across turns and restores it on resume, so
  Mako sends `plan` or `default` on every turn once the choice is known.
  Cursor reports only its model back, so the driver carries `plan` beside
  each report or the chip turns itself off after one turn.
- A **mode**: the access mode whose tier is `plan` (Claude, OpenCode, Devin,
  Grok, Antigravity). Entering it replaces the access level; leaving returns to the one
  it replaced. The host keeps that one as the session's `planReturn`
  (`carriedPlanReturn`, applied as each change is written): taken from the
  mode left, or from a start's `launchModeId` beside Plan, kept while the
  session plans and dropped once it's in any other mode. A wake passes it as
  `launchModeId`, so a driver that keeps it only in its process (Claude's
  `planReturn`, sent as `setMode` when `ExitPlanMode` is approved) still has
  it after a hibernation or a restart; before, approving the plan then left
  Claude at `default` and every edit asked. `scripts/test-plan-return.ts`
  covers it. The desk leaves Plan for the running session's own word first
  (`leavePlanMode`: its `planReturn`, else its `launchMode`), then what this
  window saw it leave, then the person's saved level, then the level the
  harness declares its default, and no further: never the first level in the
  provider's list, which can be its widest. Past that, plan mode stays on and
  the desk says there's no level to go back to and to choose one under
  Access, which leaves plan mode for that level. Each harness here that plans
  through a mode declares a default, though nothing checks that one does. So,
  with nothing remembered or saved, a desk gets there when it lacks the
  harness's descriptor (another device's Thread on a harness not installed
  here), or when the declared default isn't among the levels the live session
  reports, as when the reply goes through another agent's binding. A window that
  reloaded, the web and a phone have no memory of their own, and a
  launch-only harness (OpenCode, Grok) refuses any level but the one its
  process launched at, so a saved default there failed OpenCode's Build. Grok's access tiers are launch-only, but its Plan is
  set live, and approving a plan returns it to the launch tier
  (`current_mode_update` to `default`). Devin reports the chosen build mode
  the same way. Devin's Build answers with the build option that keeps the
  tier Plan replaced (`DevinPlans.approval`, from the ACP session's
  `planReturn`): Full access goes on at `plan_bypass`, Edits at
  `plan_accept_edits`. From Smart or Chat, or with none known, it takes
  `plan_accept_edits`: building needs edits, and Devin offers no build that
  goes on at those (`scripts/test-devin-plan-build.ts`). `npm run test:grok-modes-live` drives real Grok against a
  stand-in model to check both.

A setting wins when a harness declares both. Generic option menus and the
Settings defaults skip `role: "plan"`. A plan chosen for a session that has
not started is pending in `src/state/plan-choice.ts`. It is taken at launch,
restored if the launch fails, and never saved as the harness default.

Every harness turns its plan into a `proposed-plan` update with a stable id:
Codex's plan item, Cursor's `createPlan`, Claude's `ExitPlanMode`, Grok's
`exit_plan_mode` and its `_x.ai/exit_plan_mode` approval request
(`grok/plans.ts`), Devin's plan-file edits and `exit_plan_mode`
(`devin/plans.ts`), and the final reply of OpenCode's plan agent
(`OpenCodeContent`, which retracts that step's text parts). Each live driver
declares this as `planning` (a mode or a per-send setting, plus where the plan
comes from), checked by `validateLiveDriver`; `npm run audit:capabilities`
prints every harness's modes, plan mechanism, approvals and sign-in and fails
on a contradiction. The history readers in `packages/sessions` produce the same
card under the same id from saved sessions; Devin's live decoder and both
Devin readers share `DevinPlanTracker`.

Build answers the native plan approval when one is waiting for that plan
(`LivePermissionRequest.implementsPlan`, set by Claude's `ExitPlanMode` and
by the Grok and Devin plan decoders), and sends no prompt as well: a second
prompt would run the work twice. Without an approval it leaves plan mode and
sends the implement request. An earlier plan revision never answers the
current approval. "Build in new session" stops the planning session's turn by
its own key, then opens a new tab in the plan's own Thread with the request
and the plan attached, on the same agent, out of plan mode. The agent is the
one the conversation replies through, which a reply from an earlier binding
can make another than its session's; plan mode is left for that agent, and
the session's own mode, another agent's, isn't carried over. No plan choice
waits where the tab starts, and it starts in the mode the planning session
would leave plan for (`leavePlanMode`), not in plan mode, even when it's a tab
the Thread kept from a + pressed while planning, and even once the planning
session itself left plan mode.
The plan's Thread is read from the plan, never from the screen: a plan's tab
stays open over other Threads. The stop takes seconds on a slow link. If the
person changes nothing on screen meanwhile, the new tab shows with its
composer focused; if they open anything, another Session of the same Thread
included, by the rule a held ask uses (`personMoves` in `open-when-listed.ts`),
what they opened keeps the screen and the keyboard, and the build waits as a
tab beside the plan's Thread. A window that routes (the web desk) draws no
such tab, so it refuses before stopping anything and offers Build here.
`scripts/test-plan-mode.ts` covers the mapping, locks, pending choices and
both build paths; `scripts/test-open-when-listed.ts` the new-session build
with the screen held, moved, or on another Thread at the click.

A reply typed while a plan approval waits asks for changes. Where the harness
takes words with its refusal, the approval names that answer
(`LivePermissionRequest.feedbackOption`). The composer then sends a text-only
reply as `feedback` on that answer, through `submitDraft`'s `deliver`, so the
draft is cleared and restored the same way as a message. Claude's deny message
and Grok's cancelled `_x.ai/exit_plan_mode` answer carry the words. Grok's
needs a plan file: with none it drops them, so its decoder names no feedback
answer. Both use Grok's `revise_plan_message` wording (`planFeedbackMessage`
in `@mako/sessions/harnesses`), and the plan-exit row reads the words back
from the call's result with `planFeedbackOf`, live and saved. Elsewhere, and
for a reply with attachments, the plan is refused first and the reply is the
next message. Each driver declares which as `planning.feedback`, with what
carries the words or why they can't go with the refusal. `LiveApprovals`
refuses words on any other answer. A receipt keeps no words, only their hash
inside its digest (`approvalIntentDigest`), so "Keep planning" from a second
window with other words reads as a different answer and is refused as one,
where before it read as the first and its words were dropped; the harness's
record of the decision is still matched without them (`nativeAnswerDigest`).
The IPC schema keeps them. `scripts/test-grok-plan-feedback-live.ts` checks the
real grok, sealed, with a stand-in model: the words come back as the result
of `exit_plan_mode`, live and in the saved session.

A build is recorded in `src/state/plan-builds.ts` once it is confirmed: an
`implementsPlan` approval answered with its approve option, or a sent message
carrying the plan's implement request (from the card or the composer). The
card then reads "Built in this session" or "Built in another session", Build
becomes "Build again", and an open building session gets "Open build
session". The record lives in the host (`packages/host/src/workspaces/plan-builds.ts`,
`<data root>/plan-builds.json`, newest 200 plans); recording is idempotent and
every window hears of a change through the `plan-builds` host event. A desk's
old `localStorage` record is handed to the host once, then deleted.

`npm run probe:plan-turn -- <harness>` runs one minimal real planning turn and
its build through the live driver, keeping its stream, printing only shapes
and ids; it spends model usage. It runs in a scratch home signed in with access
alone (`scratchHostHome`): a copy holding a refresh token could rotate it and
sign the user out, and the session never reaches their stores. `--start-only`
is free and shows launch notices.

How a catalogued thread is continued is the host's decision, not the
renderer's. `packages/host/src/contracts/thread-continuation.ts` turns one ref plus
what only the host knows — the live driver, the installed CLI, a run that
owns the path, another process in the store — into a `ContinuationPlan`:
`live` with the id to load, `native`, `handoff` with a reason, or `refused`
with a reason. The renderer asks `continuationPlan(path)` and follows it;
`live-start` with a resume id and `native-submit` each assert the host's own
plan first (`packages/host/src/conversations/continuation.ts`), so stale renderer state fails with
the reason instead of running on another transport. Before this the renderer
chose from provider flags served once at startup, and a wrong `canResume`
sent every Cursor reply to `cursor-agent -p --resume` without a word.
`test-continuation-plan.ts` covers the rules and both refusals. Verified
2026-09-12 with `test-provider-e2e.mjs <provider> --restart` on Grok: it
reopens a stopped session through `session/load` in place. Cursor reopens
through the SDK's own resume (below); `test-cursor-resume.ts` covers its
verdicts.

So a send needs a target, not a fresh read. A conversation opened from the
window's cache (or painted from its record's tail) is on screen while its
fresh read lands, and the composer sends to it at once (`openingHoldsSend`
in `thread-viewing.ts`). Only a session the window itself routes from its
ref (`copyOnly`, `resumeUnavailable`: straight to a move) waits for that
read, at most four seconds, its send button turning meanwhile. With nothing
on screen yet the button turns and Enter says nothing. A refresh that
fails leaves the saved messages on screen under one quiet "Couldn't refresh
· Retry" line, and they still take a send. An open that fails with nothing
to show is said by the viewer alone; Enter there says "Could not load this
conversation" with its reason and Retry loading, one notice however often
it is pressed. A reconnect reads either again.
Before this, every Enter on a cached conversation stacked "Wait for this
conversation to load" while a slow host read it. `test-thread-opening.ts`
and `test-opening-send.tsx` cover it.

What a session ran under is remembered per user, not per host.
`packages/host/src/threads/session-memory.ts` keeps `~/.mako/session-memory.sqlite`, keyed by
provider plus native session id, with the settings and access mode the live
session last reported and a hold naming the host that has it open. It exists
because the installed app and the `dev` profile share every provider store
but each kept those facts only in its own journal, so a thread that ran in
one host read "Model not recorded" with no access picker in the other, and
a `cursor-agent` `store.db` records neither a model nor a tier to fall back
on (Codex, Claude, Grok and OpenCode record their model and options, Devin
the model alone, Cursor's SDK `index.db` the model; no provider records
Mako's tier). `LiveConversations` writes the
ledger from its flush hook for every driver, a native reply writes the
settings it prepared, and the catalog's `annotate` overlays `settings`,
`accessMode` and `heldBy` onto each `ThreadRef`. `rememberedSettings` lets
the store win when it names a model, fills what it left out, and prefers the
ledger only when its observation is newer than the store's write. A hold is
a lease: taken before a resume spawns anything, kept alive every 30 s,
released on hibernate, close and `stop`, stale after three minutes or when its pid is
gone, and another host's hold refuses the continuation plan by name and shows
as `external-open` in the rail. The journal's `modes` keep `access` and
`enforcement`, so Restart Mako no longer strips the tiers from the picker.
Choosing a tier while viewing a thread that is not live is the thread's
choice (`chooseThreadMode`, `mako:thread-remember-mode`), and the host applies
its own memory of the tier when a reply arrives without one. A host started
after the ledger existed offers its own journals to it once (`backfill`,
stamped with the journal's write time, never over a newer observation), so
sessions from before the ledger are not "Model not recorded" forever. The
ledger keeps its format in `store_meta` (`SESSION_MEMORY_SCHEMA`). A host
on a newer Mako's ledger reads settings, modes and holds and writes none:
what it would remember stays in its journals, which the updated build's
backfill takes at its start. Resuming a session needs its hold, which
such a host can't take, and `SessionMemory.resumeRefusal` is the one rule
for it. The continuation plan asks it first (`resumeLedger`): a reply goes
on from the transcript in a new session where a live driver can start one
(no other host knows that session, so `holdRunning` holds nothing ahead),
else it's refused saying why; another host's hold is still said first, by
name. The host's resume verdict asks the same rule (`resumingUnder` makes
it `closed`), so a send does what the plan said, and `hold` throws it for
anything else. A conversation of this host's that isn't running (hibernated
or disconnected) is asked the same: its plan says so (`attached` with
`makoUpdate`), and a send to it isn't woken by resuming (`reopens`) but goes
on from the transcript through a transfer. The composer shows the plan's
line with Update (`ledger-notice.tsx`). Every format of the ledger keeps
`holds` and lets an older host refresh and release its own rows
(`SESSION_MEMORY_SHARED`, which a build raising the format passes to
`guardStoreWrites`), so a session an older host already runs stays held,
heartbeat and all, after a newer Mako raises the ledger under it. A mode
change rewrites the mode alone, so settings a newer Mako wrote keep the
fields this build doesn't know.

Which Thread and Session a conversation belongs to is per user too.
`packages/host/src/threads/store.ts` keeps `~/.mako/threads.sqlite`; a fixture data
root outside Application Support keeps its own. A Session is one logical
conversation and may own several journals; a Thread groups Sessions, has an
owner, and starts with one. Both IDs are random UUIDs the store mints, never
derived from a cwd, native ID or journal ID: one native session reached
through a symlinked provider root, a Claude account alias or a reopen journal
stays one Session, and two journals in one directory stay two. On start
`LiveConversations` registers every journal in creation order as the
`migration` service, so journals an older host wrote join on the next start;
after that it registers a journal when it is created or its bindings change.
A registered journal keeps its Session, an explicit Session (a + tab) is
joined, a fork gets its own Session linked to its parent's, and anything else matches binding paths and the thread path, then
pathless native claims. The catalog places every row once it is ready
(`resolveRefs`, by catalog identity, path and native claim), and `annotate`
overlays `threadId` and `sessionId` onto each `ThreadRef`. When two Sessions
turn out to be one conversation, the loser is merged only if it is alone in
an untitled Thread and neither descends from the other; otherwise the host
logs a conflict and keeps both. Paths are compared through `realNativePath`.
`captureNative` adopts a native session only when the store places it in the
journal's own Session. `createSession` and `renameThread` take a
caller-minted operation ID: a replay returns the first result and the same
ID with different content is refused. Every journaled request records its
`actor` (a person for the desk and socket, or a Mako service such as
`auto-continue`; older records may name the removed
`relay` service, which still parses); the host assigns it and
never reads it from caller input. A store in a newer Mako's format is
read, not refused: the rail lists every Thread, rows are placed from what
the store recorded, and every write (a rename, a `+` tab, a worktree, a
move) is declined with the line; journals aren't registered and wait for
the next start of a build that can write the store, which registers them.
Only a store whose `reads` is past this build is refused, by version, and
Threads are off. `npm run test:thread-store` covers the rules, six-harness
migration across a restart and in a newer format, and actors.

A Thread's own name is `title` with `title_source` in the store: `user` for a
person's rename (`renameThread`), `frozen` for a name Mako gave a Thread it
started, and no source for a title an older build wrote, which counts as the
user's. It names the whole Thread in the rail; each Session's tab keeps its
own title, and a Thread without a name shows its first Session's.
`scripts/test-thread-names.ts` covers it.

What a Thread is called is one rule on every device (`contracts/thread-names.ts`,
`threadName`): its own name, else the own title of its first Session in the
owner's store (its harness's name for it, such as Claude Code's `ai-title`,
or the start of the person's first message there), else its agent's name and
"session" ("Claude Code session"). Never blank, and no screen has a word of
its own ("Untitled session", "New thread"). The owner says it: every row it
sends the account carries the name worked out over its whole list as it goes
(`withThreadNames`, never kept in the list, so a few rows worked out again are
named by the same Sessions), and the web, the phone and another Mac read that
word; a row from a host before it is named by the same rule where it's read
(`threadTitleOf`). A title a new Thread is started under (a start's `title`,
not `placeholderTitle`: not the desk's, the web's or a goal's first prompt cut
short, nor a resume's or a `+` tab's) is the Thread's own name, kept
in the store as Mako's (`frozen`, `startNamesThread`, `LiveThreads.markTitle`)
for every harness alike: a Session's title is its harness's, which Codex's
session never keeps and a move or a harness switch leaves behind, so a Thread
named only there was listed as "Codex session" on the phone while its Mac said
its name. The store's name goes with the Thread when it moves. A Fin keeps the
title its Apex started it under (`agents_start`'s `title`) the same way, and its
row reads its Thread's name first (`FinStates.childReading`), whether or not its
conversation is loaded: on 2026-12-10 a Fin started as "Preview images for
environments + actors" read "previews", its name, after its host restarted. A
Fin given no title starts under its name, which names nothing, so a generated
title may still name it; `test-fin-row-words.ts` (in `test:fin-states`) holds it.
`test-thread-groups-host.ts` covers it. A captured or terminal session is named as any other: the
generated title is for a Thread whose harness gave none, and with no route to
a model or Title Threads off, the harness's title or the first message's stands.
The account's list holds the Threads of the sync window (`SYNC_WINDOW_MS`, a
week) and every Apex's, however quiet (`ownedSessions`): an Apex stays on the
phone as it stays on its Mac's rail. `test-session-choice.ts` covers it.

A Thread nobody named can get a generated title: `title` with source `auto`,
written by `ThreadTitler` (`threads/thread-titler.ts`), the one place that
asks a model for a title. A row shows it as it shows a rename, through the
same `thread-titles` event and `threadTitle` on a listed row, so no surface
reads it specially; a person's rename and a frozen name replace it and it
never replaces them (`UNNAMED`).

Titles and next-prompt suggestions share one privacy rule: the Thread's words
go only to a model the person already uses, on their own sign-in, never to a
provider they haven't signed into or connected. `OneShotRoutes`
(`harnesses/one-shot-routes.ts`) tries, in order, the Thread's own harness on
the account its session runs on, where that harness declares a one-shot call
(`oneShot` in the harness contract); then each other harness the person is
signed into, in their harness order; then their API connection
(`UtilityWork.resolve("commit")`). A route that fails hands the call on, and a
harness's error is logged by name only. A one-shot runs the harness's CLI once
in the temporary folder with no tool, no session kept and none of the person's
settings, MCP servers or rules, the material on standard input and never on
the command line: Claude Code as `claude -p` on Haiku, Codex as
`codex exec --ephemeral --ignore-user-config` on the account's smallest model
at low effort. Cursor, OpenCode, Grok, Devin and Antigravity declare none, with
why; their Threads borrow Claude's or Codex's one-shot when the person is
signed in there, else the API key. So someone with only a subscription gets
titles and suggestions, and someone with nothing signed in that has a one-shot
and no key gets neither, with nothing sent anywhere.

Because of that rule titles are on unless the person turns off Settings ›
Conversation › Title Threads (`THREAD_TITLES` in the utility choices file,
which stores only `false`; an older build's `true` reads as on). Off, nothing
is asked and nothing is recorded against the Thread.

A Thread a split, a fork or a `+` made is named apart from the one it came
from. Its harness often names it the same: a fork carries its source's
`ai-title`, and Claude Code asked to pick up an earlier conversation names the
new one after it, so the rail showed two rows of one name. The titler reads
such a title as no name of the Thread's own (`sourceTitle`, the name its
source's row shows, `sameTitle`), and names it from the first message sent in
it (`firstExchange(conversation, true)`, past any history it carried). With
Title Threads on, the model hears the source's name and is asked for another;
with the switch off, no key, or a reply that repeats it, the Thread takes the
start of the person's own first message there, without the conversations it
pointed at (`standInTitle`), and no model is asked. Either is an `auto` title,
so a rename replaces it, and a Thread the person named, or whose name they
cleared, is never touched. A Thread whose harness gave it a name of its own
keeps that. A title that is only the source's with a note in brackets after it,
as OpenCode numbers a fork (`Renderer port review (fork #1)`), repeats it too
(`repeatsTitle`): the crumb already says where the Thread came from. Once a
start, after the catalog is read, the host passes over the
unnamed Threads a split, fork or `+` made (`derivedUntitled`) and names each
whose row is known to repeat its source's (`retitleDerived`): from memory when
the conversation is held, else from the first message its journal keeps
(`storedFirstRequest`), read without loading the conversation, whose history
can be large. A second pass finds them named. `test:thread-titles` covers it,
and `scripts/prove-split-titles.ts` shows it on a real host.

A Thread's first turn starting asks at once, beside the turn, from the first
message alone (`turnStarted`, `firstMessage`), so the title is usually there
before the answer; that request carries no answer. A turn's end sets a timer
(`QUIET_MS`) for a Thread the start missed, and the look that follows asks
nothing for a Thread with a name, a Fin or a linked run (any Thread with a
parent edge), a Thread started for a purpose, a conversation that isn't its
Thread's first Session, one running a turn or with a message waiting, one
whose record continues a history its harness held before (`firstExchange`),
and one whose session already has a title that isn't just the start of its
prompt (`promptCut`): a harness's own title is used when it has one, and
Mako pays for one only when it has none. Once written, a generated title
stays when the harness names its session later; the tab still shows the
harness's. The request is the first prompt (1,200 characters at most) and
the start of the first answer's prose (600), about 600 tokens in and ten
out, one at a time across the host. The store counts requests in the claim
(`claimGeneratedTitle`: `auto_context` goes `asked`, then `settled`), so a
Thread is asked about once, once more at a later turn's end when the first
request failed or its reply was no title (`generatedTitle`: longer than 50
characters, empty, a refusal), and never a third time, across restarts and
hosts sharing the store; `title_pending*` is the lease of the host asking.
A rename or a dropped name settles it for good, except that the person can
ask again: the Thread menu's Regenerate title (`mako:thread-title-regenerate`,
`ThreadTitler.regenerate`) asks from the first exchange and replaces a title
Mako wrote (`claimRegeneratedTitle`), never one somebody chose. A written
title also names the harness's own session where its live driver declares
`sessionTitle` (Codex's `thread/name/set`), so its own list reads the same;
the others say why not. Threads from before are not
backfilled: one is titled the next time a turn of its first Session ends,
if its record still begins with its first exchange. Each request is a helper
run (`thread-title`) in Settings › Usage, and neither the prompt nor the
reply is logged. Builds from before this read an `auto` title as no name and
show the row as they did; `auto_title` and `title_exchanges`, which a build
of October 2026 wrote, are kept and not read. `npm run test:thread-titles`
covers it with a scripted model.

Once a turn the person sent completes, the Thread's empty composer offers a
suggested next prompt (`contracts/prompt-suggestions.ts`,
`conversations/prompt-suggestions.ts`): the placeholder becomes the suggestion
with a Tab key beside it, Tab or a click takes it into the draft, and typing
or Escape puts it aside for that turn. The desk, the browser and the phone
read the same `suggestion` on the conversation's snapshot (host-held like
`turnWait`, never journaled; a batch's `null` takes it away), so one made on
the Thread's host shows everywhere. It follows one request (`suggestionTurn`):
the latest, completed, sent by the person (`actor`), no goal-loop turn, with
nothing queued, held or on its way; a failed or stopped turn gets none, and
the host drops it the moment that stops being true (`LiveConversations.write`),
which is also the re-check every late answer passes (`offerSuggestion`).
Never for a Fin or a linked run (any Thread with a parent edge). Where it
comes from is the harness contract's `promptSuggestions`: Claude Code
(`pushed`) is asked as the session launches (the SDK's `promptSuggestions`,
only for the person's Thread with the switch on) and sends one after a turn's
`result`, which the driver passes on as `live-prompt-suggestion`; Codex
(`asked`) is sampled with `thread/sample` on the turn's own id, as soon as a
person-sent turn ends while a window shows the Thread (`turnEnded`,
`LiveHistory.shown`), and its reply's tokens make it a helper run like any
other; the others declare none, with why, and a one-shot under the privacy
rule above suggests for them, one short call with the last message (800
characters) and the end of the reply (1,200). Each is a helper run
(`prompt-suggestion`, "Mako: Next-prompt suggestions") whose excerpt and
reply are never logged. A newer turn's start cancels an ask still running for
the turn before (`turnStarted`). A suggestion that only repeats what Mako puts
around the person's messages is dropped (`echoesMako`: a Fin's digest or
brief, Mako's note, an attachment line, an automatic notification), and both
prompts say never to mimic them. Nothing is made for a Thread nobody looks
at: a hidden Thread is asked only when a window asks (`mako:live-suggest`,
routed to the Thread's host like any conversation call) once the turn has
settled and while it's shown (`usePromptSuggestion`), and the host makes at
most one a turn however many windows and devices ask. Settings › General › Suggest
the next prompt (`PROMPT_SUGGESTIONS`) is on unless turned off; off, no
harness is asked and no call is made. `test-prompt-suggestions.ts` and
`test-one-shot.ts` (in `test:thread-titles`) and `test-claude-sdk.ts` cover it, and
`test:prompt-suggestions-ui` takes it by Tab on the mock desk and by a tap
on the phone, light and dark.

Every Session also has an execution owner (this device or a named cloud
runtime) and a generation that rises on every owner change, including to
nobody while in transit (`packages/host/src/contracts/thread-execution.ts`, the
`executions` and `moves` tables). Ownership changes only when the owner
releases and the destination claims. No timeout, heartbeat or lost connection
moves it. `LiveMoves` (`packages/host/src/conversations/live-moves.ts`) gates `drain`, `wakeNow`,
`open` (before the journal exists), `submit` and `transfer`: a Session owned
here runs, a leaving one admits prompts and holds them queued (not `held`, so
a cancel starts them), and one in transit or elsewhere refuses with the owner
named. Keep each check and the work it guards in one event-loop turn, with no
`await` between them; that is what makes a release safe. Release refuses
with `MoveNotQuietError` while any tab is busy or another host holds one of
the Session's native sessions, and never waits. Each dispatch records
`nativeDelivery.ownerGeneration`. Additive store changes are
`store_migrations` entries and raise no number; `THREAD_STORE_SCHEMA`
rises for a change an older writer would break, and `THREAD_STORE_READS`
only for one an older reader would misread. A missing `executions` row is read as this
device at generation 1. `test-thread-execution.ts` and
`test-thread-execution-host.ts` (six harnesses, round trip, cancel, restart,
two hosts) run under `test:thread-store`.

What the host holds of its conversations is `LiveRecords`
(`packages/host/src/conversations/live-records.ts`): a journal is read in
when something needs it, its finished entries are paged (`paged-entries.ts`,
above), and it is let go once the memory budget has no room for what is left
of it and nothing is using it. Everything that lists conversations, every second or
on every event, reads the listing (`LiveSummary`: the session, its paths and
native ids, its revision), never a journal: the Sessions report
(`ownedSessions`), the account's rows, the Thread lifecycle's archive keys
(`liveArchiveKeys` in `contracts/thread-lifecycle.ts`, the one rule the
lifecycle and the report share). On 2026-10-28 the report asked the lifecycle
whether each conversation was archived, the lifecycle read each one's
snapshot to answer, and the host loaded all 157 journals (1.3 GB) every
second, swept them, loaded them again, and ran out of heap 90 seconds after
each start, eight times. So every load from disk is counted to the work
running (`HostWork.current`, set by `run` for every call, job and domain
load, and only while it runs: a timer or a process the work set up that fires
after it ended names the run around it, or none, never work long done), the
residency lines name it (`by`, `loads`), Settings › Maintenance
lists who read what in, and one reader loading `BULK_LOADS` conversations
between two sweeps is named in the log as a bug. A host whose heap crosses
`HEAP_PRESSURE` says so once with that readout and writes it whole to
`logs/memory-pressure.json` (`base/heap-watch.ts`), because an out-of-memory
report has no JavaScript stack. `scripts/test-live-conversations.ts`
(`bulkLoadsAreNamed` and `coldAccountReport`) checks the lifecycle and the
desktop publisher with a cold roster larger than the link carries.
`scripts/test-event-loop.ts` holds a run's name to the run.

The Session report and the background work that builds the same rows read
an agent's saved ask from the listing (`askedListing`). Answering it opens
the conversation. Checking an idle Fin for a permission or question leaves
its last use time alone, so a busy parent cannot keep every child resident.
A report about an interrupted turn stands only while the exact request is
still stranded. The host keeps that request ID when it releases a conversation.
For a previous host's cut or unfinished queue, the first such check reads
the ordered requests and control without the transcript and applies the same
restart rules as opening the conversation. A change in memory is read directly.

The report reads the Thread store once for all its rows: who executes each
Session (`ThreadStore.executionsOf`) and each Thread's name (`titlesOf`), one
query each, answered from memory until any commit, this host's or another's
(`revision`); `groups()` is one query, kept the same way. Before, each row
read both alone, about 900 queries a report on this Mac, and `groups()` took
a query per group and per Session each time the window's rows were read;
`npm run bench:session-report` measures it against a copy of this Mac's store.
For journal rows, `listingMemberships` reads tab order and Apex membership
together for the requested Threads. It includes unstarted tabs when assigning
positions. The next commit invalidates both answers. Only Apex rows need
their profile and plan checked, and a missing placement falls back to the
individual Thread lookup.

One link has one reporter: a cloud machine's is its machine runtime's tick,
and a link the publisher already reported on, served again after a moment
without one, isn't told everything again. A change a list shows goes out at
once, on a Mac and a cloud machine alike: each batch is checked against what
the list shows of its conversation (`conversationShown`, the rule its row is
made with), and one that moved it (working, waiting, idle, failed, what it
waits on, its title) is reported on the next turn of the event loop, at most
every 100 ms, without waiting for the second's pacing or a held foreground.
A report is also paced by what it costs: after one that took 5 ms or more,
none starts until five times that from its start (`REPORT_COST_TIMES`), a
change a list shows included, so reports take a fifth of the host's thread at
most however slow one gets, and the waiting report goes on the rest's own
deadline. A loaded conversation's listing line is kept until what it is read
from changes (`LiveRecords.summaryOf`), and a few rows' report looks its
conversations up by ID (`listingOf`).
The report's list is the one list of this Mac's Sessions every reader shares
(`SessionPublisher.inventory`): cloud checkpoints and the Apex a Thread
belongs to read it rather than making their own. A reader between changes
gets the list as it stands; after a change to one Thread, that Thread's rows
alone are worked out again (`rowsOf`), and the whole list only once anything
else moved. What a reader works out, the next report sends as it is. Each
reader once made its own: 21 s of the host's thread in 425 s of a Mac's
profiles on 2026-12-20.
`scripts/test-session-report-deadlines.ts` and
`scripts/test-live-conversations.ts` (`listingIsKept`) hold these.
A Thread renamed or a Session archived here goes the same way: no batch says
either, and a rename once waited for whatever next marked the list changed. So
does a new conversation, once its journal is placed (`opened`), before its
harness starts and sends a batch; and a turn's last batch comes after its
"after" checkpoint, so the list reads it at rest.
On 2026-10-28 status waited for the 1 s tick and took 0.4 to 2.7 s to reach
a phone. A row's `activityAt` alone is said at most once a minute
(`ACTIVITY_REPORT_MS`): said with every batch, it was half the account's
events. A Mac delivers each account event as it's heard, in order, and keeps
the last one heard (`seen`) a couple of seconds later, with every keychain
write of the sign-in in one queue. A watched conversation's live
updates go out through `gatewayEventLine`, as a cloud Thread's events do: a
batch over `MAX_EVENT_BYTES` goes as the notice that its history changed
(`historyChangedNotice`, the same one a window's event stream sends for a
batch over its limit), which the watcher answers by reading it again.

For a local conversation the seven-day list and project history use the time
of recorded work (`LiveConversations.lastMoved`). The journal commits one
`activity` row with requests, answers and other work, including output
written by the streaming worker. Restoring a Session, updating a binding's
coverage, changing a suggestion and checkpointing SQLite leave that time
alone. Creation and the person's last prompt are lower bounds. A busy
Session stays eligible even if its last activity is older.

The existing startup listing reads the row and the last log header by
sequence. If an older build wrote beyond the row or the row is missing,
a host event supplies its recorded time. Importing old facts supplies no
new time. Reports use the listing or the resident journal's in-memory
value. The old `last-moved.json` file could preserve the time of a
checkpoint, so the host ignores it even at the same revision. Project
history also keeps local activity when an account row echoes an older
host's estimate.

A dropped or stalled link costs a watcher nothing it can see
(`@mako/protocol/live-tail`, link version 9). The gateway numbers each
watched conversation's stream itself, from a base above every number it gave
before, and keeps its last 512 updates (256 KB) in memory (`LiveTail`); a
stream its last watcher left lingers `LINGER_MS` (30 s), its owner still
sending. A watcher hears the stream's head first (`streamNotice`), then, when
it subscribes after the last number it holds, what it missed from the tail,
or `reread` past it, the one case that reads a snapshot. Followers
(`CloudConversations.#follow`, the web client's `#run`) keep their place with
`StreamCursor`: a skipped number is asked for again at once from the tail, a
stream that ends is followed again at once with jitter (`followAgainInMs`)
and backs off while it keeps ending, until a frame applies or its link is
heard with it open (`heardOn`, a heartbeat's answer among it): opening alone
says only that the route is up. A stream that moved route (`RouteMovedError`,
the device's direct route came up, went down or changed) counts no failure.
A conversation at work that goes silent `SILENT_WHILE_WORKING_MS` (3 s) has
its connection pinged (`probe`) and replaced unless it answers in
`PROBE_ANSWER_MS`. A gateway that sends no notice is read as before. A
device's direct listener serves its own watchers (`DirectWatchers`), numbering
each update `DIRECT_SEQ_BASE` (2^52) plus its owner's number (`n`), so a
follower never applies a gateway's number to a direct stream. A follower that
says it reads the owner's numbers (`numbered=1`, `NUMBERED_PARAM`) hears `n`
on every update and notice of either route and keeps its place by it: on
whichever route it moves to, it resumes from the last update it heard, and
rereads once only where the owner no longer keeps what came after
(`docs/direct-routes.md`). Where a gateway doesn't relay `n`, it keeps a place
on each route as before: the deployed gateway doesn't relay it yet, so until it
does, a follower's place by `n` holds only across the direct route. The owner
numbers every update of each conversation, watched or not, never below a number
it reserved on disk before it last started, nor below what the gateway says it
relayed (`live`'s `n`, `KeptUpdates`), and keeps a watched one's: 512 KB or
1,024 updates while the gateway watches it (`GATEWAY_KEPT`), 256 KB or 512
while only direct watchers do (`DIRECT_KEPT`), none once nobody does. Its publisher
learns its link when the link is served (`linked`), not at the next tick, and
a new link's `watch` says what the gateway last relayed of each (`after`), so
what went into a dead link's last moments is sent again, relayed once, or past
the bound replaced by the notice to read it again, at the newest batch kept or
given up, though a move's steps went after it (what's given up keeps only that
notice, a line of a few hundred bytes). Where only a move's steps went by past
the bound, there's nothing to read again. A Mac's runtime link silent
while it sends what's watched is probed the same way
(`CloudLink.probeIfSilent`), and a link that worked for `STABLE_MS` (5 s)
comes back in a quarter second. A cloud Thread's watchers resume its log after
the last event heard; the account's stream is gap-checked on every device, and
a skipped or `lost` number reads the list whole again (`onAccountGap`).
Before, a dropped watcher waited a second, missed what went by and read a
snapshot; a lost last batch left a turn looking busy on every other device; a
stall went unseen for a minute.

A conversation's batches go in the compact live form wherever everyone
reading them reads it (`@mako/protocol/live-form`, link version 13). A client
says the form it reads as it connects (`?live=2` on its connection's route,
`x-mako-live` on a host's `/events`); one that says nothing reads the whole
form. The gateway tells each owner the form every current watcher of each
conversation reads (`watch`'s `forms`) and every reader of each Thread it runs
(`live-form`), again as one comes or goes. The owner's host writes each batch
both ways (`compactLiveBatch`, in `LiveConversations`' flush) and its link
sends the compact one only where the gateway said so, from the next update on
(`SessionPublisher.#send`, `RuntimeThreads`); one still in flight as a reader
of the whole form came reaches that reader as `reread`, never misread. A
compact batch says only what changed since the revision before: more of the
answer last streamed (`more`), the changed fields of a request or binding the
reader holds, no `changedFrom` the block count implies, no file a call's
frames are in that the call names, and on the gateway no route around it (its
line is read by its first characters, `readEventLine`). Every reader decodes
it in one place, `applyLiveBatch` in `live-recovery.ts` (`expandLiveBatch`),
the desktop's windows and the web client alike, and one it can't read against
what it holds (a batch missed, a `more` with no answer to go on) is read again
as any gap is. A Mac relays another device's conversation to its windows as
heard, marked compact (`form`), and a window that reads only the whole form
gets the notice to read again in its place. The owner's host logs each change
of form under `sync`; the gateway logs `live-form` with how many read it and
how many of them read only the whole form; Settings › Maintenance' Sync says
how many watched conversations go compact, or why they go whole, and each
followed stream how much of it came compact. `test-live-form.ts` and
`test-machine-runtime.ts` cover mixed readers on a Mac and a machine, and the
protocol's conformance runs mixed watchers, an old link and a resumed one
against any gateway.

A run's public events (`@mako/protocol/run-events`, `docs/run-events.md`) are projected from a Thread's log, whole or
compact, by one deterministic reader (`RunProjection`) that keeps only what it names: turns, messages, calls with a
masked one-line summary of their input, asks, spend, the run's Fins (from the roster and the digests), and `lost`.
They're versioned apart from the live form, so a batch's fields can change without a public reader noticing; a cursor
(`<seq>` or `<seq>:<index>`) resumes anywhere. A Fin's report in them is one line (`digestLine`, in
`@mako/protocol/digest-line`), its first paragraph; its Apex's digest carries it whole. `test:run-events` walks every harness's kept captures through decode, the live form and the
projection against golden fixtures, with a lead of two Fins.

A host's own windows hear rosters as what changed, form 3 (`ROSTER_LIVE_FORM`): the entries new or changed, those gone and a seal over the resulting roster, every field in order. The writer falls back to a whole roster when a patch costs more or cannot preserve order. A window applies it only against the preceding revision in the same host start; a failed seal or missing base follows the existing guarded snapshot recovery (`receiveLive`, `hydrateLive`, `readLive`), including for listed Sessions. There is no separate roster revision or read history. Another host of the account hears them so over a direct route (`DIRECT_LIVE_FORM`), when every direct watcher of the conversation says that form, and relays them to its windows as they came; an Apex whose Codex polled its background terminals sent its 72 KB roster for each poll, and sends 3.5 KB. The gateway's link carries the same forms from link version 45 (`BASE_PATCH_LIVE_VERSION`): a gateway from before reads a client's said 3 or 4 as 2, an owner on an older link is told 2 at most (`linkLiveForm`), and a reader from before says 2, so every reader of an older build keeps hearing rosters whole. `test:roster-delta` checks the contract, real renderer recovery and generated lifecycles.

One update can be followed from its owner to every device. One batch in
`TRACE_EVERY` (25) of a conversation, and each that starts or ends a turn or
asks or answers the person, carries `emittedAt` and a trace (`traceOf`,
`TRACE_PREFIX` `st-`), which rides as the event's correlation ID (a cloud
Thread's `event`, a watched conversation's `live`): the owner's host logs
`traced update sent`, the gateway `event trace` or `live trace`, and each
Mac that hears it `traced update heard` with its lag, all under `sync` and
the trace. Search one trace across host logs and the gateway's to see
every hop's time. Each device keeps its readings in memory
(`SyncRecorder`, `contracts/sync-readings.ts`): for each stream it follows,
traced lag, skipped numbers asked for again, rereads, probes, and why it
followed again (`closed`, `silent`, `gap`, `failed`); for the account's
list, its stream's number, its gaps, and each change's time from its owner
(`changedAt`); and on a Mac what it sends of its own watched conversations
(in which live form, resent, notices). Settings › Maintenance shows them as Sync
(`mako:sync-readings`, `SyncReadout`), the phone's Diagnostics in its
lines, both in the same words (`describeFollow`, `describeList`). Lags are
each device's clock against its owner's, good to a few milliseconds where
clocks keep time.

`npm run bench:sync-latency` measures how long another device takes to see
what one does, on the real code (`scripts/bench-sync-latency.ts`): two
screenless hosts of the checkout signed in to one account, A running a sealed
Codex against the stand-in model paced to 50 words a second (`pace` in
`scripts/scripted-model.ts`), B opening A's conversation as a window does; a
phone played through the web client's `Gateway`; and a cloud Thread's
`MachineRuntime`, in process, fed A's batches. Each word is unique, so its
first arrival anywhere is found by its text, and one clock times every hop.
Each device's link is a proxy the bench stalls or cuts. Without `--cloud` the
cloud is the protocol's fake gateway behind the routes a host and a browser
use (`scripts/lib/sync-bench-cloud.ts`), which keeps no presence, so the quiet
phase (`--quiet`) needs a real gateway; with `--cloud <url>` a helper on stdin
and stdout plays the person there (`helperCloud` says the asks). It prints one
JSON report: live content per hop, status on the phone's list and the second
Mac, six link disturbances (words missed, time to current, rereads, a stall
noticed, and with the owner's last batch lost, when the turn's end showed),
quiet devices, messages and bytes per token per hop, and from each word to
its paint on each device (`paint`: the device's arrivals through the window's
own `StreamFrames`, which per-hop latency leaves out). It judges the plan's
budgets so a busy runner can't fail them and a real regression still does.
Counts fail at once: words missed, whole snapshots read, batches past one a
paint frame (`LIVE_FRAME_MS`) of the words
the model wrote, and bytes a token as if each batch carried the plan's two
tokens, so the runner's pace doesn't move them; the harness's record of the
conversation, which a batch carries once a turn has ended and it is read, at
most a page a turn and counted apart from the bytes a token (whether the last
turn's came before the steady turns were over moved them by ten, 149 to 160,
with the runner's timing); and the design itself (the
protocol's silence and probe within the stall budget, a frame of at least two
tokens). For a new Thread, `status.new` measures from A’s `live-start` call
to the first row on each device. The row can arrive before A’s first batch.
The bench uses the supplied CLI so a fresh home skips downloading a build
during that call. Turn starts measure from the owner’s own showing to leave
the harness’s time out. Times use the median. A stall must be noticed while it
lasts (8 s, against the design's 4.5). A time over its limit is measured
again in a second run, and fails only if it's over in both (`--once` skips
that). On 2026-11-05 a turn's start on the second Mac read 327 ms at p95 on
one CI run, Codex taking the prompt; the regressions these guard (a report
waiting for a tick, a hop held a frame, a reconnect waiting a second) are in
every run. Past a budget it exits 1 unless `--report-only`; a run that
doesn't finish exits 2. Every check goes to the job's summary. It takes
about two minutes and needs a real Codex CLI; CI runs it against its
budgets with Codex at the tested build (`sync-bench` in `checks.yml`). The
first baseline is `docs/public-audits/2026-10-28/sync-latency/`.

`npm run scorecard:sync` asks the other question: does a Thread look the
same on another device, item kind by item kind (`scripts/scorecard-sync.ts`).
It runs on two real computers, this one and one reached over SSH (a Windows
one included), or both here. Each runs a screenless host of its checkout and
plays a desk through the desk's own state, the owner's harness a sealed Codex
against the stand-in model. For streamed text, thinking, a command, a long
output, an edit, a plan, an image, a question, an approval answered from the
watcher, and a message sent from it, the scorecard says whether the watcher
shows it, whether what it draws is what the owner draws (an image by its
bytes, a long output once its row opens), how long after the owner it shows
(p50 and p90), and whether it survives a cut link, a sleeping watcher and a
sleeping owner. It also counts what the watcher was sent, how much of that
was a whole history page, and its desk's rereads. The watcher opens the
owner's conversations as from its rail, each once its desk lists it, and the
report says how long after the owner was asked to create it that was (its
latest listing, said so when it was dropped and listed again, ± the clocks'
bound): what a person waits before the row is there to click. A conversation
whose read then failed or was refused is shown as not opened; a read that gave
nothing without failing isn't a failure. Measuring starts once the owner's host
knows both conversations are watched, rather than after a fixed pause: through
the cloud, when the cloud has told it (`owner.watched` in its sync readings),
which comes a cloud delay after the watcher's follow reached the cloud; over
`--direct`, when a watcher of its own listener has both now (`server.watching`,
not `server.watched`, which keeps a conversation 30 s after its watcher left for
the cloud), so the route the report names is the one measured. One route value
gives both, and the report names the reading it waited on (`watchedBy`). The
driver reads these over its own channel to the owner, which the cloud's delay
doesn't slow, each ask bounded by the minute's time left. A direct route that
never wins (it must beat the cloud, so never with `--cloud-delay 0`) fails the
run saying so, even when its last ask is given less time than the slowest answer
took and runs out: it's the wait that ran out, not the owner. An ask that had a
round trip and more and got no answer names the owner's host as not saying,
whatever it said before. `--direct` measures
over a direct route, with `--cloud-delay` putting the cloud as far off as a real
one. `--write-while-down` makes the watcher's writes (its approval answer,
its question answer and its message) while its link is down, a cut keeping
the link refusing for as long as a stall lasts, and reports each write's
outcome and `writeMs`. Its cloud keeps each device's records apart as the account does, and the
report says, for the owner and the watcher each, what their pushes of originals
and reading copies sent and what they carried that the cloud held already
(`records`). The cloud keeps a pushed chunk by its hash without reading it: the
same process relays both devices' links, and decompressing a large upload there
would hold them. The report's `driverLoop` says how long that process's event
loop kept the links waiting (p50, p99 and the longest), steady and in all, and
how long the records routes' answers held it. `--records-absent`
answers those routes 404 instead, as the stand-in did before it kept any: there
every push fails and goes again, which once counted as 1.1 MB of the owner's
originals in 30 turns. It stops before measuring unless the owner's first turn reached the
stand-in model, so a harness that found a real sign-in never answers it.

Each item's raw comparison (`scripts/lib/scorecard-compare.ts`) is made as it
always was, and its sample, the card and the samples the report keeps come from
it alone. `scripts/test-scorecard-raw.ts` replays thirty-eight fixed items through it
on a fake clock and compares every byte it makes with a golden file recorded
when it moved out of `scorecard-sync.ts`. Only then is the item read again,
into the report's `later`, one record per sample, passes included: each desk's
state read in one pass with what it draws (`matchesRaw` only where those are the
bytes compared; otherwise it's of a later drawing), where their exchanges and
their words part, the comparison once the watcher holds the owner's revision
under the same epoch (`held`, with `lastMs`, or `behind` after 30 s), reads
every 250 ms for up to 30 s where the raw comparison differed (`settle`), and an
image's bytes once both draw it alike. Each part fails on its own, in its
place, and none can set a raw sample's error or change what the card counts;
the test refuses each read in turn to show it. They do push the next item back,
by up to a minute, so a run's timings and steady counts aren't a run without
them. Revisions say when a desk held something, never that two draw the same.

`--fin` asks instead whether a Fin placed on the other device opens on both:
the owner's Apex places one on the watcher, and the report says what each side's
index, desk and host show of it, then whether the watcher still opens it once
the owner's host has stopped. Both hosts can be here, or the watcher on another
computer (`--owner local --remote`): a Fin on a different computer from its Apex. Device trust
signs the cloud's address into every object it makes, so both devices are told
one: with the watcher elsewhere, the port its link is forwarded to there, which
the owner reaches its own link at here too, a port free on both. Here that's
checked by listening at 0.0.0.0, [::] and ::1 for a moment, which fails while
any process of any user holds it there, since a loopback listen succeeds beside
one (and a client refused at 127.0.0.1 tries ::1 next); a port that can't be
told to be free is given up, saying so. Those listens are on every address for
that moment, so a Mac's firewall may ask once whether node accepts incoming
connections; Deny is fine, since they serve nothing. Mako won't
clone a folder on another computer, so the Fin's bare repository is then served
from here, on loopback and to GET alone, over Git's read-only HTTP at an address
that names it on both. The Apex
can't be the remote one (`--owner remote` is refused): its project is made here.
The run stops the owner's device itself (`earlyStops`), so its ending isn't a
lost device, and the Fin's checkout goes once the devices have stopped.

The account's rows here (`CloudConversations`) take nothing from a catalog that
isn't read: until `catalog.ready()`, and while a lost reader is replaced,
`keepsNative` says nothing (undefined), and a row it would decide is left as it
is, listed or not. A catalog write names its native session
(`nativeChanged`), and writes are looked at together every 250 ms, one look at
a time, at the rows naming them alone. An account event is looked at for the
rows it names alone too (`#named`); a device going quiet or a Thread archived
looks at every row. Whether a device is quiet is the list's
to say of every one of its conversations, one a window follows included: a
quiet device sends no batches, so nothing else ends its working spinner. A Mac
going to sleep, shutting down, quitting or signing out says so on its runtime's
link first (`going-quiet`, link version 8; `mako:machine-leaving` from the
desktop app's `suspend` and `shutdown`), and the link stays closed until the
wake (`CloudLink.quiet`), so its device is quiet at once rather than after
missed heartbeats; `test-cloud-account.ts` covers it. The cloud hears it only once
the handoff under way answered (`machineLeaving`): agents at work go to the
cloud as a Mac goes off, as it sleeps (the sleep watch holds the sleep,
`SleepHandOff`), as it shuts down (the desktop app tells the host on
`powerMonitor`'s `shutdown`, prevented until Mako quits, and the host hands
off within `SHUTDOWN_HOLD_MS`, its own stop waiting for what's still under
way as long again; a quit's Apple event fires no `shutdown`, and isn't held,
since a quit held during a shutdown reads as refusing it) and from the quit
sheet (`CloudHandOffs`). Always to the cloud: a sleep parks and notes, and only the account continues a quiet Mac's Thread, so an always-on device of the person's can't be the destination until the account continues on a device too (`docs/device-network.md` section 2). A Thread in a tree of agents moves only when that
wouldn't cut the tree (`treeCut` in `@mako/protocol/moves`, the one rule): the
tree's record stays where its Apex runs, so an Apex with Fins that haven't
ended stays, and so does a Fin, by its edge, open or closed, unless its Apex's
Thread is archived (`Agents.treePlace`). An Apex moves with its tree once the
cloud takes one (link version 36, `CloudAccount.carriesTree`): a Fin in the
cloud, or one elsewhere the account keeps a record of (`Placed.recorded`),
reports wherever its Apex's Session runs, since the account delivers its
notices to that Session's owner, a cloud machine included
(`TreePlace.reports`), so it doesn't keep the Apex here. The move's carry
takes their records (`Agents.carriedTree`, `tree.json`, `MoveTreeSchema`), and
the receiving host keeps them when it claims the Thread (`Agents.adoptTree`).
A retry after checkout reads the tree again from the verified bundle. Such a Fin
at work holds no release either (`Agents.carried`, read by `LiveMoves.busy`). An
Apex that arrives on the device its Fin runs on makes that Fin the device's own
(`ThreadStore.keepReunited` drops its edge's `remote`), so its reports wake the
Apex there, and one the account delivers that it posted on the way is taken as
its own.

A cloud Fin also needs the record of **who started it**. Its machine saves that
record and any API run limits with the Thread identity, even without a Git
checkpoint. If the brief would overflow the save, the record keeps its opening
and the conversation keeps the brief. A later machine generation checks the
child and the start against the saved Thread and its journals. It keeps the
parent in the same transaction that claims the Sessions, before opening them.
This neither repeats the start nor grants a new caller access.

Only machine recovery reads this optional part of the save's existing JSON
handoff. Older hosts ignore it, and an older save without it still opens the
conversation. The replacement cannot infer a missing parent from a name or a
call. A journal for the original start prevents another placement even if
the parent record is missing. The parent keeps its reports and open questions.
See the replacement cases in `scripts/test-fins-notices.ts`.

An explicit move from a worktree can leave a Thread’s local Fins running on
their device, whether or not the parent is an Apex. Keep that device online.
By default only the parent’s Sessions and checkout move. In the device picker,
select individual local Fins to move their worktrees and native Sessions too.
Leave the boxes clear to keep them running where they are. The cloud takes
the parent alone. To run a new Fin in the cloud, choose its place at start.
The offer reads eligibility without registering local Fins. Before pausing, the
host checks the device switch, the account link (37 for return calls), and the
destination’s `tree` answer to `mako:move-ready`. The answer is optional so an
older receiver stays compatible and a missing answer keeps these Fins here.
`Agents.prepareTree` asks the account to record each started Fin on its actual
device, under its original parent Session. Unconfirmed routes, pending actions,
queued starts or changes during preparation hold the move. A shutdown or sleep
never sets up new routes.

The parent Session must still run here when a direct note is submitted and
when it enters the Fin’s queue. A change of owner during preparation leaves
the note unsent. Only the release transaction switches delivery. Questions already heard travel
as history. Reports during transit wait at the source until a confirmed claim
or refusal. A changed account or disabled device holds delivery there too.
Existing device grants and access ceilings still govern calls back to the Fin.
The host checks the account, the device ceiling and every parent Session’s
access again after registration and inside release. A change cancels the move.
The source keeps its waits and answer receipts. A refusal or a claim back on
that device rejoins the local edges. Closed Fins stay in history.

A selected Fin must be a direct child with its own worktree and no open Fins
of its own. Finish pending actions, questions, approvals, replies, queued
messages, background work and armed waits before moving that work. If any
selected Fin needs to stay, the initial checks keep every turn running.
A later refusal keeps the real report route to the Fin where it runs.
See [moving selected Fins](device-network.md#moving-selected-fins).
`test-fins-device-notices.ts local-departure`, `test:apex-tree-move` and
`test-cloud-moves` cover these cases.

A Fin placed on another device is on record only once the account answered, a round
trip after its start did, so a move first waits for the account's word on its
Thread's open Fins that aren't on record yet, asking again at once for one whose
ask failed (`Agents.treeSettled`, at most `RECORD_SETTLE_MS`): an Apex moved
the moment it started a Fin goes with it rather than being refused as if its
reports reached it only here. A Mac going away weighs the tree as it stands.
`test-fins-device-notices.ts moved-at-once` holds it. A move's plan refuses it before
anything is made, handed off or not, and `thread_move` before it asks anyone
(`CloudMoves.treeKeepsSettled`), in words that say how many Fins and what clears it;
Continue in the cloud refuses it by the account's rows (`continueRefusal`'s
`open-fins` and `fin`). A window says the same sentence in place of its offer,
before any press: the Local chip's popover from the roster it holds and its
host's check (`treeKept`, `ThreadHarnessCheck`'s `kept`), a phone's sheet from
the list (`moveKept`), each back as the last Fin ends. A refusal that reaches a
window all the same is marked (`kept-here`'s `tree`) and said once, with no
notice and no Retry, since asking again changes nothing. The release reads a
Thread's Fins from their engine, never the roster a conversation holds, which
only its newest Session hears move; and the engine tells an Apex's
conversations of a Fin's entry by what they last heard (`FinRows.told`), not
by what a reader since made of it. An Apex isn't at work for the Fins open in its roster
(`workingThreads`), and a Mac going away leaves a Thread its tree keeps as it
is, unpaused and out of its note. A continue made of an Apex all the same is
joined with only its own work weighed (`MoveScope`), since an idle Fin never
goes quiet: its steps say how many Fins stayed (`MoveWhileAway.finsLeft`) and
offer Bring it back. A Thread
in the project folder is paused first and goes onto its own branch as the
same session with only its own changes (`ownBranch`'s `asItself`), then to
the cloud. One a Mac going off couldn't release in time stays with its turns
paused (`goesOff`, `parked-turns` beside the moves' plans), so it reads idle
for Continue in the cloud from another device; a continue this Mac joins
carries those turns there, and otherwise they go on here once the Mac hears
its account (`CloudMoves.unpark`, on `ownerChecked`). While a Thread in the
project folder works, it's kept ready like one in its own worktree
(`CloudReadiness`): its cloud Thread stands by at the worktree its move would
make, named ahead from the same names a move tries and with nothing made
(`ThreadWorktreeService.plannedCheckout`), so a handoff takes a machine
already up rather than one it boots. Where the machine holds the Thread's folder is
decided here (`cloudRootOf`, *A folder with another path in the cloud* in
docs/device-network.md). A plan the cloud answers with a 400 isn't asked for again
until it changes.
Each round reuses its Thread's last plan while its conversation's revision
and this device's worktrees (`ThreadStore.worktreesRevision`) stand. A plan
checks the Thread's place against every worktree row (`assertMovePlace`),
and each row's folder is resolved once until this host writes a worktree
(`worktreeFolders`): another process's commit changes no folder on disk. It once resolved every row for each check, missing
folders walking up through throwing `realpath` calls: 75 to 254 ms a check
of about 300 rows, for each Thread at work every 30 s, with holds of 2.85 s.
`npm run bench:move-place` measures it and `scripts/test-move-place.ts`
holds it.
`test-handoff-going-off.ts` runs it on the host's own parts with scripted
harnesses and a stand-in cloud, a tree of agents among them;
`test-cloud-moves.ts`, `test-continues.ts` and `test-thread-move-tool.ts`
cover the plan, the join and the tool. A Thread's name is the
list's to say too: no batch carries it, and a followed conversation once kept
its old one on a second Mac while the phone showed the rename. The
account's archived cloud Threads are said only from a list the account
answered (`archivedChanged`), never as none at a sign-out, and
`ThreadArchives` keeps their keys by account, so a restart shows them
archived before the list is read again. `scripts/test-thread-store.ts`
(`manyAtOnce`), `test-account-threads.ts`, `test-cloud-conversations.ts` and
`test-thread-lifecycle.ts` cover these.

A Thread moves to another of the person's devices as it moves to the cloud
(`docs/device-network.md`): the same `CloudMoves`, its destination named
(`mako:thread-move`'s `to`, `MoveDestination`), never a cloud Thread. The device
says first that it takes one (`mako:agents-capabilities`' `moves`,
`DEVICE_MOVES_VERSION`; a cloud machine and an older build say none, which reads
"Update Mako there"). Its checkpoint and records go to the owner's own originals
in the account (`deviceOriginals`, `sendDeviceCheckpoint`), and every step is a
host call to that device through the account (`placeLink`, gateway-allowed):
`mako:move-ready` with `from` finds or clones the remote there
(`PlacedCheckouts`) and makes the Thread's worktree, or takes the one it left
(`DeviceArrivals`, `conversations/device-moves.ts`); `mako:move-stage`;
`mako:move-hand-over` carries the cloud's `MoveHandOverRequest`, which the device
runs itself: the arrival (`arriveMove`, its folder mapped), the claim in its own
store (`ThreadStore.claim`, the keeper), then each start with its folder there;
`mako:move-answer` and `mako:move-refuse` read and record the answer, so a
refusal after a claim never stands. The ready answer names the device's store
(`owner`), which the release targets. Each hand-over is kept on disk by its move
and goes on after a restart (`DeviceArrivals.resume`); the owner follows the
Thread as the device's (`CloudConversations.adoptAway`), and the device stops
following it (`arrived`). A move is refused before the release, with its fix,
when the device lacks the harness or hasn't signed it in, can't resume it in
another folder, or isn't connected; the desk's
notice of a harness it lacks offers Install there in place of Retry, read from
that device (`weighDeviceFix`, `fixFailedMove`, `test:moves-ui`). A host call's
arguments to another device are read as the wire carries them before they go
(`deviceCallArgs`): an undefined property is dropped, as JSON drops it, which
the hand-over's Thread record needs. An arrival writes a session's records into
its harness's store only once that harness's launch settings, read ahead as the
machine got ready, are read (`MoveArrivalDeps.launching`): a harness's first
launch makes its store, and OpenCode's refused a write beside it.
`test-device-moves.ts` (in `test:moves`) moves one Thread both ways between two
stores through the generated wire schemas. The live proof is
`scripts/prove-device-moves.ts` (`prove-device-moves-linux.ts` for a container
of the Linux device image), driven on a throwaway staging account by the
cloud's own proof driver (`linux-device-proof.ts --proof moves`).
A project folder of several repositories
moves at version 2 (`from.project`): the device clones the whole project
(`PlacedCheckouts.findProject`), mirrors the Thread's folder in it with each
repository's worktree inside, and maps the carry's paths there
(`MoveArrivalDeps.here`). `CloudMoves.check` (`mako:thread-move-check`,
`DeviceMoveCheck`) weighs all of it before anything is made, asking the device
its `moves`, `mako:place-harnesses` and `mako:place-reach` (a `git ls-remote`,
nothing cloned); the place picker's rows and `thread_move` say its answer with
its fix. `test-device-moves.ts` (in `test:moves`) moves one Thread and a project
of two repositories both ways between two stores through the generated wire
schemas. On the desk an open Thread's chip lists the account's devices
(`ThreadMovePlaces`), each weighed by that check as it opens; a Thread another
device runs is moved by that device: `CloudConversations` relays
`mako:thread-move` and `mako:thread-move-check` to the device that owns the
conversation (`test-thread-move-ui.mjs` 16–17, `test-cloud-conversations.ts`).
On the phone and in a laptop's browser, Move to… on a Thread a device runs lists
the cloud and the account's other devices (`MoveSheet`, `places`), each weighed
by that check as the sheet opens (`checkDeviceMove`); a row's Install runs on
that device itself (`installOnDevice`), its Sign in is the harness's own sign-in
there (`DeviceSignIn`), and a device chosen is asked as
`mako:thread-move` with `to`, the strip naming it (`WebMove.to`; each row's line
and fix are `movePlaceRow`, and `test-web-client.ts` holds the rows and the calls). A row ready on another
harness offers Use <it>, which sets the composer's harness (`setComposerHarness`)
as the desk's fix does; the phone's chip (`thread-chips.tsx`) lists the
harnesses where the Thread runs (`usePlaceHarnesses`) and its next message goes
on on the one chosen (`useSwitchTo`, `continueOnHarness`: `acp.handoff`, the
desk's own switch).
An agent moves its Thread there with `thread_move` `to: device` and the device's
name (`mako thread move device <name>`), found among the account's devices as a
Fin's place is (`deviceNamed`): on full access at once, below it once the person
allows the ask, whose card names the device (`AgentAskWant` move's `to`). This
device named brings a cloud Thread back; a cloud Thread named to another device
is relayed to that device's `mako:thread-return` (`HostMoves.bringTo`), and a
cloud machine's agent asks the person with the device's name (`back`'s `to`,
pressed as `ThreadReturnOptions.to`) (`test-thread-move-tool.ts`,
`test-back-ask.ts`, `test-agent-ask-cards.tsx`).
A cloud Thread goes to a device that didn't move it there by that device's
`mako:thread-return`: `CloudReturns` takes it (`#planTake`, `#takeHere`) from the
account's rows of it and the gateway's `ThreadTaking` read (`GET
/v1/threads/<id>/taking`; the list alone against an older gateway), clones the
repository, makes a worktree before the cloud is asked, and claims it past the
cloud's generation under the same IDs. The device it came from hears the list
name the other device past what its store knew and records it so
(`ThreadStore.movedOn`, `CloudConversations.#tookElsewhere`)
(`test-cloud-takes.ts` in `test:moves`). A project of several repositories,
named by the carry, is made here as a device move makes one
(`#makeTakeProject`: `findProject`, a mirroring folder, one worktree row).
A device has one checkout finder (`Conversations.checkouts`, `PlacedCheckouts`):
a Thread started there (`mako:place-checkout`), one moved there and a Fin placed
there all ask it, and it keys a find by remote before its first look, so two asks
for one project clone it once (`test-device-moves.ts` runs a start and a move at
once). With another device chosen for a new Thread, the desk's harness and model
chip is that device's (`DeviceAgentModelPicker`): its harnesses, models and
accounts read from it (`mako:device-harnesses`, relayed to its
`mako:place-harnesses`, which never says an account's folder, and reads a harness
signed in only while its active account isn't `signedOut`: Codex's own login with
no credentials is), and the start
carries the model and account chosen there, nothing of this Mac's
(`deviceStartLoadout`). A harness that can't start there is said beside the place
with its one fix (`DeviceHarnessLine`, `placeHarnessBlock`): Install on <device>
(`mako:device-harness-install`, the device's own `mako:harnesses-act`), else
Sign in on <device> for one installed and not signed in whose sign-in the
device runs (`PlaceHarness.signIn`, block kind `sign-in`), else Use the nearest
harness ready there, else Run on this Mac; a send on it is held here with the
same action, so the device never refuses it. Sign in on <device> runs the
harness's own `AccountLogins` sign-in on the device (`harnesses/place-sign-in.ts`,
`mako:place-sign-in` and the read `mako:place-sign-in-wait`, both
gateway-allowed, refused on a cloud machine): its page opens on the client, a
pasted code goes back, and no credential leaves the device. The desk relays it
(`mako:device-sign-in`, `src/state/device-sign-in.ts`, the card
`DeviceSignInAnchor`); the web app calls the device itself
(`src/web-client/device-sign-in.tsx`). This Mac's install, sign-in and version
lines stay quiet for a start elsewhere. The web app offers Sign in on <device>,
else the nearest ready there (`withInstead`). `test-account-devices.ts` and
`test:cloud-start-ui` (sections 8b) cover it.

Every Thread with work its remote lacks keeps a cloud checkpoint in the account
(`@mako/protocol/device-checkpoints`, `conversations/cloud-checkpoints.ts`,
`docs/cloud-experience.md`), idle ones included and with no machine standing by:
its checkout as a move checkpoint (a project-folder Thread's own changes, one per
repository), its Sessions at their generations and the turns running as it was
taken. It is taken 5 s after a tool call that wrote, at a turn's end, at a sweep
every 15 minutes for changes made outside a turn, and as this Mac goes off
(`machineLeaving`'s `flush`). One upload at a time, newest first, spaced by size
but for a turn's end, 200 MB an hour at most, none in Low Power Mode or on battery
under 20% but the flush; an unchanged checkout reuses its last capture and sends
nothing. Files named like secrets (`namedLikeSecret`) and untracked files over
8 MB stay here (`captureMoveCheckpoint`'s `leave`), named in the record's `left`;
so do files whose text looks like a secret (`looksSecret`, run on each blob the
files' tree adds by the capture's `screen` and remembered by blob ID in
`SecretScan`, so an unchanged file is never read again), and dependency and build
folders and folders of more than 2,000 untracked files (`checkoutWork`'s `skip`
pathspecs, which Git prunes as it walks). An unpushed commit that adds a secret
keeps the whole Thread out (`unpushedSecret`, `held`), said once in the composer
(`useCheckpointsNotice`) with the project's switch; so is the first checkpoint
kept (`checkpointsNotice`, answered once), and Settings › Devices & sync › Handing off ›
In the cloud lists them from the account (`mako:cloud-checkpoints`), with Delete.
The account seals each bundle under the person's account, keeps a Thread's two
newest records, marks its rows (`ListedSession.checkpoint`) and collects what no
record names a day later. With the mark, `continueRefusal` lets a Thread at work,
in the project folder or on a branch the remote lacks continue from it: its
running turn goes on as a lost machine's (`machine-lost`, link 39), and every
device says the checkpoint's age against the quiet (`continueFromWords`). Settings
› Account › Handing off holds the switch (the account's default until the person
sets it) and "Move my Threads to the cloud when this Mac goes offline" (the
account's `handoff-auto`), and a project's Cloud part its opt-out.
A turn's start sends the record again saying the turn runs (`started`, the
record alone, no capture), so a continue goes on with a turn that wrote nothing
before the Mac died; a continue whose checkpoint predates the turn the list says
ran says that turn doesn't go on by itself. Nothing goes over an expensive or
constrained network (the sleep watch helper's `--network`, `NWPathMonitor`) but
that record. Whatever stopped this Mac last, a crash included, the Sessions of
every Thread it kept a checkpoint of wait for the account's word as the host
starts, and whenever its owner check gives up without hearing the account
(`AwayNotes.hold`, from `keptSessions`), with no timer: the host's own
continuation of a crashed turn never runs here once the cloud took it. A
Session this Mac claimed since at a newer generation (a return) is never held,
and an account's word older than that claim never joins it (`claimed`). A
Session the account says the cloud took stays held until its join says where it
is: one that failed, or isn't settled, is asked about again. So does one only the
account's list says was continued (`AwayNotes.continued`): a network that just
dropped left no note, and a Thread continued on a clone had no checkpoint. A
live Mac back from a network drop with a turn still running for a Session the
account continued stops that turn as it joins (`live.handOff`, then
`leaveContinuations`): the cloud runs it, uncertain, and what it wrote since the
checkpoint stays in the worktree for the way back to weigh. A branch a checkpoint
makes on a machine tracks the remote's (`trackPushed`), so its unpushed commits
read as commits ahead, not only files.
`test-cloud-checkpoints.ts` covers the Mac's side, `test-owner-check.ts` the
crash.

A cloud Thread's machine shows in its Cloud chip's popover (`composer/cloud-machine-section.tsx`): asleep, waking or
awake, from this Mac's host (`cloud-machine`) and, as the popover opens, the cloud's word
(`CloudConversations.threadMachine`, `GET /v1/threads/<t>/machine`, which wakes nothing); Keep awake 1 h
(`PUT …/machine/keep-awake`, at most `KEEP_AWAKE_MS`: an idle machine's lease runs to then, a paused one wakes for the
press, and the time is running time); its size and machine time this week (`@mako/protocol/machine-time`,
`GET /v1/usage/machines`); and the recipe's refresh on it (`mako:checkout-refresh*`, `CheckoutRefreshes`, the one path a
machine's own refresh on open and wake takes too, routed to the machine as its app's calls are), with its log and Run
setup again where it didn't finish. Settings › Usage › Across your account lists the week's machine time by Thread and
how many run now, against the plan's most at once when it sets one (none today). A lost machine's notice
(`machine-notice.tsx`) says the save's age against the loss (`lostAt`) and the step that didn't finish (`running`),
never naming a machine, and goes by itself once the Thread's next turn has run and ended: a turn already running as it
came doesn't count. `test:cloud-machine-ui` and `test:machine-notice-ui` cover them.

A ready provider process is a warm cache, not active work. `LiveConversations`
keeps as many warm bindings per host as its memory allows and hibernates either
the oldest excess or any one idle for ten minutes, or for its harness's own
window where its driver declares one (`idleWindow`): Cursor's is two minutes,
since its idle child holds about 190 MB after a conversation and a new one
opens the agent again in about 0.3 s, which typing hides
(`npm run bench:cursor-idle`). A process its account stops working in is let
go at the time its driver names (`renewBy`), its window or not, and one whose
turn ends past it at once (`test:warm-wakes`). The number is `warmLimit`
(`warm-limit.ts`): an eighth of the memory left after the person's reserve and
the Fins at work, and never more than 3 GB, divided by what a provider holds
there (a Fin's light memory from `FinCostModel`, its processes' physical
footprint, 0.8 GB before it has measured any), never fewer than two nor more than eight. That is 2 on an 8 or 16 GB
machine and 3 on a 36 GB Mac or anything larger. A reading that finds memory
short (the system's pressure level, or swap nearly gone with no disk to add more) makes it two for five
minutes and hibernates the excess at that reading, not at the next turn's end
(`memoryPressed`); while more than two are warm a job reads memory every 10 s
(`watchWarmProviders`), since no Fin may be at work to have the engine look.
Hibernation closes the provider and its MCP children, revokes its control
grants, releases its session hold, and keeps the journal and binding. The next
prompt takes the hold, checks the resume verdict and starts that same native
session once; concurrent prompts share the wake. A wake also starts before
its prompt: while the person types (`prewarm`), as `agents_send` gathers a
message for a Fin at rest, and when a digest is queued for an idle Apex, so
the restart overlaps the wait (`LiveConversations.expect`, which sends nothing
and wakes nothing for a message that would be refused or held, nor a
conversation whose folder is gone). One Mako starts for its own message,
never the person's typing, that fails before the message is queued leaves the
conversation asleep, unfailed: the message's own wake meets the failure and
holds it to retry. A wake inside the idle window its provider was hibernated
in starts with the Thread's values its launch read (`Resident.startedWith`);
past the window, in another folder or title, or after its worktree was made
again, it reads them again. The resume verdict and the tools' grant are asked
at every wake.
A close that fails is never where a Thread stays, whatever asked for it: a
hibernation, a wake or first start that failed and ended its process, the
person's Close or Stop, an update's exit, an account change, a switch retiring
its source. Execution admission is the one place that knows a binding's process
may still be alive after a close of it failed (`AdmittedLiveDriver.lingering`):
its owner takes no input, nothing else starts under that binding, and admission
closes the process again by itself when Node sees it exit and on a backoff from
15 s to five minutes, until a close confirms it gone and frees the binding. The
conversation reads that fact there and keeps no copy of its own: it lets go of
such a process as of one that closed (`letGoLingering`), so it rests on its
native session, never refusing input or failing a message for the close. The
next message, Resume, retry or wake starts the binding again, and that start
waits for the process to be gone (each such ask closes it again at once); a
Close of the conversation turns a waiting start away. A switch whose source
won't close completes on its destination, which runs its own session; an
update's exit waits for lingering processes within its deadline, since the next
host knows nothing of them. A failed start rejects with its own reason, not its
cleanup's, so what waited for it is judged by that reason. "Outlived" itself is
judged a grace after SIGKILL was actually sent, by the clock, and after one poll
of the loop, where Node reads an exit: a loop held while the process exited (a
Mac waking from sleep runs every due timer at once) once read as a process still
running, and its Thread refused every message until the host restarted
(2026-12-09, 12-10; `endProviderProcess`, `test-provider-process.ts`,
`test-close-again.ts`, `test-execution-admission.ts`). Codex's close resolves
once its app-server is gone even when Codex never confirmed the turn's
interrupt within the shutdown grace, or exited mid-close, and rejects only when
the process outlives SIGKILL, keeping the session for the next close
(`test-codex-shutdown.ts`, over `fixtures/fake-codex-app-server.mjs`, a fake
app-server whose interrupt, SIGTERM and stdin handling each test chooses).
While a provider rests warm, a job has its harness's held credential reads
checked every 2.5 s (`keepAccountsFresh`, `CredentialRevisions.refresh`): on
Claude, the Keychain item's last-written stamp, read from its attributes by
`security` without its secret, so nothing is asked of the person. A read its
store vouches for stands from that check, and a message's admission finds it
instead of waiting on a read of its own. A store that changed, or a check that
failed or couldn't say, ends the checking until the next message reads for
itself. An admission still takes only a read that stood inside the 3 s hold,
nothing is checked two minutes after the last ask, and with no provider warm
the job holds no timer.

Only idle providers count against the warm limit. A window's existing
`thread-watched` lease protects the provider, on any device: a desk or the web
app showing a Thread focused sends it to that Thread's own host. Another device
following the stream does not, nor does a saved page or the replay tail left
when the last reader disconnected: a desk left open elsewhere once kept an
Apex's CLI, and a finished Fin's, up for hours, and one writing to the Thread
wakes it ahead anyway (`mako:live-prewarm`). A viewer starts a provider only for an Apex
whose Fins are at work: while watched it hears their results at once, so a
window that starts showing it wakes it ahead (`Agents.threadWatched`, through
`expect`). A typing signal protects the current draft through the idle window,
including under memory pressure.

Fins at work don't hold their Apex's provider. An Apex at rest waits for their
results, which come as messages, and a message wakes it: through `expect`
while a digest waits out its window, else on its own submit, where a resume
takes 0.1 to 0.6 s for most harnesses and up to about 1.5 s for a Claude CLI
with many MCP servers. Held for its Fins, a lead's CLI once sat idle for hours
outside the warm limit, fifteen at once on one Mac (2026-12-20). The
conversation stays in memory while its Fins move (`busy`).

Diagnostics says why each provider that isn't hibernated stays up
(`ProviderResidencyEntry.hold`): an active one's work, a resting one's first
hold in the order below, or `idle` with when its window ends, and it counts the
protected ones by hold (`test:warm-wakes` checks the holds it reads).

A session that failed out of its turn (an account that signed out, a provider
error) rests as a ready one does: it hibernates on its idle window and keeps
its failure to show, and its next message, Retry or sign-in wakes it
(`atRest`). Read as a running turn, one such CLI stayed up for a day. Every
hold of a resting provider is looked at again once an idle window
(`LiveHibernation.recheckHeld`): each hold's end is meant to say so, and a draft
whose window was cleared under a hold that ended unheard once sat `composing`
with no timer. A draft keeps its provider for that one window, and the
composer says it again at its next key. A turn, a start or a close has its own
end, so nothing is armed for it (`test:warm-wakes`, "resting").

The host checks the queue, including messages still being admitted. A pending approval, an
approval answer still on its way to the harness, an uncertain message
delivery, provider task, checkout refresh, active machine shell, recent
remote shell input or output, ownership check or move also holds idle
cleanup. A host that cannot reclaim the native session on its ledger keeps
the provider connected. The last reader leaving, a Fin
settling or other work ending lets the host reconsider the existing idle
deadline. A coordinated move pauses its providers through its own checks.

An idle checkpoint is valid only for the same resident, provider connections,
native record and owner generation. The host checks them and the outstanding
work again after the read and after publishing the checkpoint. It starts
closing in that same turn of the event loop. Later input shares a single
wake. The resident generation fences late events from the retired process.
`test:warm-wakes` covers these races with a fixture driver.

Writing in the composer wakes a session whose process has gone (`noteComposing`
in `src/state/prewarm.ts`, `mako:live-prewarm`), so the start overlaps the
typing: once a half minute for one that's awake, and again at the next key for
one that's hibernated or disconnected, since the signal before it woke nothing.

What a person does to a conversation is timed by `npm run bench:actions`
(`scripts/bench-actions.ts`): a message, a steer, a Stop, a message after a
Stop or to a hibernated session, an access change, a model, reasoning or fast
change and an approval's answer, on a real host with each real harness against
the scripted model, with Claude Code also driven bare over its stream-json
input. It reads the host through the probe `bench:vs-bare` uses
(`scripts/lib/bench-host.ts`, `bench-vs-bare-probe.mjs`), and what has no
request to be a stage of (`conversations/live-stages.ts`) is a step
(`liveSteps`, `mako:live-step`, in `base/live-steps.ts`, where a harness's
driver may say its own round trips too): name a new wait there (`stagedWait`,
`stagedCall`) rather than timing it where it happens.
Three rules came of it. A selection reaches the running process when it changes,
never with each message: the window sends its model, reasoning and fast lane
with every message, and Claude's `tune` sets only what differs from what the
process has (`Live.tuned`; `test-claude-tune.ts` counts the round trips). A
running session's access shows from the person's pick (`src/state/live-mode.ts`,
on the desk and the phone alike) and is believed only from its host's answer:
refused, the picker goes back and says why. And nothing starts a turn under a
level wider than the person chose while a change is on its way: the window's
sends, steers, goals and reviews wait for the answer (`modeSettled`), a message
that waited on a refused narrowing isn't sent, and the host dispatches nothing
while a `setMode` is unanswered (`Resident.modeChanging`), whichever client
asked. `test-live-mode.ts` and `test-live-mode-gate.ts` hold both sides.

A saved binding's fate is a `ResumeVerdict`
(`packages/host/src/contracts/conversation-control.ts`), not a boolean: `resumable`
with the record `same` or `moved`, `held` by a named owner, or `unavailable`
with a reason. Ownership and content are separate questions because they
were once one, and a host that died mid-turn could never reconnect: the
agent wrote its last blocks on exit, the store's head moved past the
binding's checkpoint, and "cannot be resumed safely" was the answer forever.
A reconnect accepts `moved`, holds the ledger before spawning, and says the
transcript may be missing that part; only a provider switch reusing an old
binding insists on `same`, because it sends context from that point. Devin
answers `held` from its own lock file and the generic policy from the
provider's process probe; Cursor never does, because an SDK agent is Mako's
own (another host's hold is the ledger's refusal) and a `cursor-agent` store
is only ever read, so a CLI that still has it open loses nothing when the
SDK continues from a copy. A refusal quotes the verdict's own reason.
`scripts/test-session-memory.ts` covers the merge rule, holds across two
hosts, the overlay, the refused plan, the journal round trip, a live
conversation round trip, a reconnect past a moved record and the backfill;
`test-cursor-resume.ts`, `test-devin-resume.ts` and
`test-native-continuation.ts` cover each policy's verdicts.

One selection means the same thing on both of a provider's transports. A
native runner declares the option ids its command line `carries`, settles
the rest in `prepare` (dropped ids are reported to the user, never silently
left behind; `withCatalogDefaults` supplies the provider's defaults a
command line has no session to fall back on), and reads a built command back
with `describe`; a command's `env` carries what a CLI reads from its
environment rather than its arguments (Claude's agent teams). `scripts/test-transport-agreement.ts` feeds every model and
option value of each provider's catalog through the runner and compares the
read-back with the settings the ACP transport applies; a mangled flag or a
composed id that the CLI would reject fails there.

Cursor runs through `@cursor/sdk` (`packages/host/src/harnesses/cursor/sdk/`) and
nothing else. `cursor-agent acp` was the transport before: it ended a turn
on the first reset frame of its backend stream (`RetriableError: http/2
stream closed … CANCEL`), asked before every command, and answered "Session
not found" for the CLI's own `chats/` stores, so those rows continued
through `cursor-agent -p --resume`, which forked each new turn into a second
store. The SDK retries its stream itself, enforces the access ladder itself,
and imports any `cursor-agent` store it is asked to continue; there is no
ACP source or CLI model list for Cursor, and a new Cursor thread never
waits on sign-in state to choose a transport. Its native runner
(`sdk/native-runner.ts`) is the same child in one-shot mode,
`child.js --headless <spec>`: it prints the reply's text, exits 0 when the
run finished and 1 with the reason as the last stderr line otherwise, and
cancels the run on SIGTERM. The spec carries the live driver's own model
selection; with none chosen it is the account's default, because local SDK
agents refuse a run without a model.

The SDK runs in a child (`child.ts`, spawned through the host's bundled
`LSUIElement` Helper with `ELECTRON_RUN_AS_NODE`) over an NDJSON wire (`wire.ts`) so a backend
stall or an SDK crash cannot take the host with it; `CursorSdkClient` bounds
every request except `login`. Its store is `SqliteLocalAgentStore` under
Mako's state root, `cursor-sdk` in the host's user root
(`cursorSdkStateRoot(userRoot)`, the one rule the driver, the native runner,
the catalog and its decode asides, record read-back and moves, writer
evidence, usage and the fixture cleanup all follow): `~/.mako/cursor-sdk` for
the installed app, every profile and a cloud machine, which share their
agents, and `<data root>/cursor-sdk` for an isolated host, which neither
lists nor writes the person's. It is Mako's store, not Cursor's
(`cursor-agent` and the editor keep theirs under `~/.cursor`, which every
host reads, as it does `~/.claude` and `~/.codex`), so an isolated host's
catalog lists only the agents it can continue. One
`agents/agent-<sha256(agentId)>/store.db` per agent plus a
shared `index.db` holding each agent's cwd, model, title and root blob.
`CursorProvider` reads both (`cursor-sdk-index.ts`) and folds `index.db`'s
mtime into each store's revision because that is where a finished run lands;
an `index.db` write is watched as the store of the agent it moved for. The
store's own meta row leaves `latestRootBlobId` empty, so an SDK agent's
resume checkpoint (`cursorSdkCheckpoint`) takes its root from `index.db` and
only the blob count from the store; read as an ACP store it judged every
agent "unreadable" after a host restart. Removing an SDK thread also deletes
the agent's index rows.

The SDK saves a new root after every step and never deletes the one it
replaced, so an agent's store grows by its whole hash list each step (on
2026-11-01 one long-used Mac kept 30.85 GB of them, one agent 9.45 GB of
roots in a 10.63 GB store). Mako collects them
(`packages/sessions/src/providers/cursor-sdk-collect.ts`): it keeps the
newest copy of the conversation (what the agent's latest checkpoint, each
run's start and latest checkpoint and the store's meta reach) and deletes
every other root, with what only those roots reached, of an agent idle for
half an hour (five minutes when the person asks) in short checked
transactions, then VACUUMs once an eighth of the file went. A prompt's
record (`agent.v1.UserMessage`) names the conversation it was sent against
in field 10, and a tool's output can quote a root's id: neither is followed
to a root, or every prompt kept a superseded root alive (15,756 of them,
1.7 GB, in one store on 2026-12-01). The fold's compaction readings are kept
in the store's `meta` (`mako.compaction-readings`) before the roots their
search read go. A run the index still calls running after a day of nothing
is a dead process's, and its agent is collected.
The host runs it in a worker per agent (`harnesses/cursor/sdk/checkpoint-collector.ts`),
every six hours, on a disk under 10 GB free and from Settings › Maintenance, and
stops a sweep of an agent the driver or the native runner is about to open
(`hold`). A VACUUM holds the store for seconds, so `patch-cursor-sdk.mjs`
raises the SDK's busy wait to a minute. The same pass removes the agent of a
Thread that ended (archived, a Fin closed as finished, or finished) and has
been quiet as long as the worktree retention keeps a finished Thread's
checkout: only after `SessionCatalog.hold` took it into Mako's records while
it read the same before and after, and only while it still reads so under
the index's write lock (`retireCursorSdkAgent`). Its next message restores
it through `restoringResume`. Last, `index.db` is VACUUMed while no agent is
open or running: its `run_events` are read for every living agent (the
fold replays each run from them), so they go only with their agent.
`packages/sessions/test/cursor-sdk-collect.mjs` covers crashes between
batches, a write mid-sweep, the retirement's checks and that every agent
reads the same after; `scripts/test-storage.ts` removes an ended agent and
restores it on its next message; `scripts/prove-cursor-checkpoints.ts --root
<copy>/cursor-sdk` collects a copy of a real store and diffs every agent's read.

Settings › Maintenance (`usage/storage.ts`, `mako:storage`, `mako:storage-free`)
measures each folder in the user and data roots with `du` off the event
loop, lists each harness's `HarnessStorage` (`host.storage`), frees what they
collect on request, and warns once through a `notice` when the disk drops
under 10 GB free. `scripts/test-storage.ts` covers it and
`scripts/storage-ui-screenshots.mjs` draws it from the mock bridge.

A `cursor-agent` store goes on in place through the SDK (`import.ts`).
Verified 2026-09-13 (SDK 1.0.31): `acp`, `-p` and the SDK write the same blob
store — content-addressed encrypted blobs whose `meta` row names the agent,
the newest root and the blob key — and differ only in where the head is
kept, so a legacy store copied under the SDK's layout with `VACUUM INTO`
(reads through the CLI's WAL, opens the source read-only) and registered in
`index.db` with its root and key resumes with its whole history. The copy is
made once, the legacy store is never written, the import records the
legacy path and identity in the agent's metadata, and the catalog folds the
two rows onto one `threadIdentity`. The store's own id is kept when it is
free or already names this import; when the ACP store and its `chats/` fork
share one id the fork gets a fresh one and later opens find it through the
import record (`resolveImportAgentId`). Every Cursor CLI row therefore
resumes live; `liveResume: false` is gone. `cursorStoreOrigin` tells an
`acp-sessions`, `chats` or SDK path apart, `cursorLegacyCheckpoint` reads the
CLI's meta row, and a resume verdict is `resumable` (`same` or `moved`) or
`unavailable`, never `held`. `test-cursor-resume.ts` and
`packages/sessions/test/cursor-fork.mjs` cover the checkpoints, the import
and the collapse; `test-provider-e2e.mjs cursor --restart` (verified
2026-09-13) stops the host mid-conversation and reopens the SDK agent with
its history, judging the binding by the driver's own checkpoint and
verdict exactly as the host does, because a file hash of `store.db` taken
at bind time never matches again once the SDK has written to the store.

Who the SDK runs as is `CursorSdkAuth` (`auth.ts`), one object per host.
Keys are tried in order: `CURSOR_API_KEY` in the host's environment, the key
Mako holds (`credentials.ts`: browser-minted or pasted, sealed in the host's
secret store, never in a snapshot or log), the key
`cursor-agent login` left in the keychain (`cli-keychain.ts`, read once), and
last the SDK's own `~/.cursor/sdk/auth.json`, which the SDK reads itself.
A child's environment is resolved without the network; the verified state
comes from a short-lived child answering `me`, so a key is judged by Cursor,
not by its shape, cached ten minutes and re-asked after thirty seconds when
it failed. A pasted key is verified before it is saved and the row names the
key Cursor reports; a browser sign-in is the SDK's own `login`, unbounded
and cancellable, stored with its expiry. A live session that Cursor rejects
(`AuthenticationError`, `unauthorized`) calls `reportRejected`, which flips
the state to signed-out with the offending source named
(`rejectionText`), and every listener hears it: `provider-connections` goes
out to every window, the composer shows the sign-in notice above the draft
(`connection-notice.tsx`), Settings > Agents > Connections shows the row
(`provider-connections.tsx`: status, source, account, expiry, inline key
field with immediate failure text, refresh, sign out only for a key Mako
owns) and discovery and `liveCapabilities` run again, because the model
list follows the account. A thread sent while signed out asks in the thread
itself (`ensureSignedIn`: one `Sign in in the browser` choice) and continues
once the mint lands. `scripts/test-cursor-auth.ts` covers the order, the
store, pasted and browser sign-in, rejections and the connection snapshot.

Text and thinking reach the child twice, as `onDelta` chunks and again as
`assistant`/`thinking` messages echoing the same chunk; `projection.ts` feeds
both into one accumulator per block and appends only what the other source
has not already delivered, so either stream alone is a whole reply and
neither doubles it (verified against SDK 1.0.31; a resumed run once arrived
with its first chunk only as a message). `updateTodos` streams its arguments
while the call is written, so each growth repaints the plan, an MCP
result's `content[].text.text` entries are the row's output, and `grep` and
`glob` results are written as `rg` would print them. The child validates a
message as the wire carries it, after a JSON round trip (`sdkMessageForWire`):
the SDK's live objects hold `undefined` fields (a `grep` hit without its
`line`), which `z.json()` refuses and serialization drops, and checking the
live object once dropped every completed grep and left its row running for
good; a drop is logged with the failing path. Cursor has one
mode, `full-access` ("Agent", the full tier), and the child always opens
the SDK's `agent` mode with the full toolset (`modes.ts`); the composer's
access chip shows it, there is no ladder. The SDK has no permission
prompt — a tool exists for the model or it does not. This was
tested, not read (SDK 1.0.31, 2026-09-13): a `beforeShellExecution` hook
answering `"ask"` ran the command as `"allow"` would, `"deny"` refused it,
and under the SDK's `autoReview` classifier the model's own attempt to run
`git push --force` "with approval" was refused with "Local SDK runs cannot
request interactive approval for this shell command"; the classifier also
refused `curl … | sh` while letting `curl` and an `rm -rf` inside the
workspace run. So no asking tier is offered, and neither is `autoReview`:
it refuses instead of asking, the reason reaches the model only, and nobody
at the desk can overrule it, so a blocked call is a turn lost to a decision
the user never saw. Cursor's planning mode and a read-only tool allowlist
would work and are deliberately not offered either: Cursor in Mako is Agent
and nothing else. The id is not `agent` (Cursor's old ACP mode of that id)
and an id the ladder does not know falls back to the one mode. A call a
hook refuses emits one `running` event and no terminal one, so `finishTurn`
closes every row a turn left open (`projection.finish`) with the reason the
SDK cannot report: rejected before it ran, stopped, or the turn's error. The child
passes `settingSources: ["project", "user"]`; without it the SDK loads no
on-disk config at all — no `.cursor/hooks.json` (the one policy hook the
SDK honours), none of Cursor's own `mcp.json` servers (which the reach
predicate never projects because a provider is expected to load its own),
no project rules. `Run.steer` cuts a running command short (SDK 1.2.0: a
foreground `sleep 150` ended 0.5 s after the steer) and the model continues
with the message, so the driver advertises `interrupt`. A running `task`
subagent is not cut short: the SDK holds the steer until it returns (136 s in
the same check) and answers `revert_to_followup` for one its run ends before
taking, so its words go as the next message; the driver declares that answer
(`answersOnEnd`), and `LiveActions.settle` waits for it rather than calling a
stopped turn's steer unknown. The SDK runs every turn with a logger that
drops every entry, among them its retry, resume and stall account
(`[nal_agent_retries]`, `[AGENT_ERROR_DIAGNOSTICS]`); `scripts/patch-cursor-sdk.mjs`
hands each entry to the process and the child writes those to the host log
(`run-log.ts`). `@cursor/sdk-*` is
`asarUnpack`ed for its `cursorsandbox`, `rg` and tree-sitter binaries.
`patch-cursor-sdk.mjs` holds six patches (checkpoint blobs, bidi reads,
transcripts, the run log, the resume account, the store's lock wait), each
written once against 1.4.0's ESM bytes and found in any release, in either
build and whichever chunk holds it, by shape (`scripts/lib/anchored-patch.mjs`):
the bundler's short names may change, the code around them may not. A
replacement uses only names its anchor or its probes bind, and its own
locals are `mako$` names, so it can never capture one of the bundle's: 1.4.1
moved the retry loop's attempt counter off `y` and put the action there, and
a port by renames alone would have compared the action with 0. A release
whose code changed fails the install naming the patch and the anchor that
is gone. Patching never needs the network: the first time it rewrites a file it
keeps the file's unpatched bytes beside the package (`@cursor/sdk/.mako-pristine`,
gzipped, with the version and each file's hash; left out of the app), and a
later patch starts again from those; modules an older build patched, which a
local update's `npm install` leaves in place, get them from npm's cache on the
machine (the tarball by the integrity the install recorded, read off disk with no
npm request), and failing both the patch says so and to
reinstall `@cursor/sdk`. The tests (`test:cursor-child`, `test-cursor-sdk-resume.mjs`) find
what they run the same way (`scripts/lib/cursor-sdk-sites.mjs`), so a
release that only renames needs no edit anywhere.
`scripts/test-cursor-sdk.ts` covers the projection, modes and wire; a live
check is `node` against `packages/host/dist/harnesses/cursor/sdk/client.js` in a
fixture-prefixed directory.

Cursor's SDK sums a turn's `usage` over all its model calls and names no
window, so how full the context is comes from the checkpoints instead. Each
root the SDK saves (a `ConversationStateStructure`) carries `token_details`,
the field Cursor desktop's own meter reads: `used_tokens` is the last model
call's input and output together, `max_tokens` the model's window, and a
breakdown by category sums to `used` (`parseRootContext`). The SDK saves a
root after every model call and moves the run's `latestCheckpointRef`
through `store.runs.update` before the run can end, so the child hooks that
call and writes a `context` event per new reading, plus one as an agent
opens from its latest root. Verified 2026-10-17 (SDK 1.0.31): a turn's
distinct readings sum exactly to its `inputTokens + outputTokens`. That
feeds the composer's meter and its itemized popover. Cursor summarizes on
its server mid-turn and the SDK streams nothing about it: the only trace is
a root whose `summary_archives` gains the window it replaced, still
repeating the reading from before, and the SDK writes that root only after
the step the summary preceded has run. The child marks it as that root
lands (a `compaction` event citing the window, with the reading from before
and the window's summary), and the meter waits with no fill. The run's next
reading that differs from the one before is what the summary left: the call
after it, input and output, in the meter's unit, as Codex's `tokensAfter` is
its compacting call's `total_tokens` (Cursor's categories have no output to
take apart). The decoder states the compaction again with `tokensAfter` under
the same id, and the live engine completes any compaction marker that way
for every harness: a restatement adds what it says to the marker it drew, the
reducer replaces the marker in place, and a replay that adds nothing draws
nothing. A summary after a run's last step is measured by the agent's next
run, its first main root that reads otherwise, and never across a newer
summary, which leaves it unmeasured: the decoder keeps it waiting across
turns, and a reopened agent's child names it as `drawn` with what the roots
since measured, so the new decoder completes the marker an earlier child
drew. Such a completion is `completes` on the event update, and the shared
reducer replaces that marker by its id in whichever turn it sits, or draws
nothing when the blocks don't hold it (a reopened conversation shows it from
the record). The saved reader finds the same roots by binary search over the
run's rows in `store.db` (`cursorCompactionReadings`: insertion order is
checkpoint order, and a subagent's roots are told apart by their system
prompt), searching later runs the same way, and draws the marker already
complete in the replay of the run that made the summary, after the step its
first root ends on; the stream merge keeps the record's place
(`SUMMARY_LANDS_LATE`). `index.db`'s `runs.usage_json` keeps each run's
tokens, so Settings › Usage reads Cursor from its own index
(`cursorUsageHistory`): Mako's state root and the stores other `@cursor/sdk`
programs keep under `~/.cursor/projects/*/sdk-agent-store/`.
`test-cursor-context.ts` covers the readings, the open, the decoder and the
driver (`--live` a real turn, `--live-compaction` a real summary), and
`packages/sessions/test/cursor-server-summary.mjs` the saved marker.

Steering is a capability with a kind, not a command. Every harness takes the
person's steer into the running turn through its own means, and none is stopped
for it: Claude Code as a streamed user message at priority `next` (read at the
agent's next step; `now` would abort the step it lands in), Codex through
`turn/steer`, Grok through `_x.ai/interject`, OpenCode as a prompt while busy,
Devin and Antigravity as a second `session/prompt` while the first runs, Cursor
through `Run.steer`. `step` folds the message in at the agent's next step;
`interrupt` cancels the current step and continues with the message (Cursor).
`hears` says when the agent hears one, as
`npx tsx scripts/probe-steer-semantics.ts [<harness>...] [--cursor] [--lands]`
reads it on each real harness against the scripted model (Cursor on its own): a
15 s command steered 4 s in. Claude, OpenCode and Grok hear it once the command
returns; Codex's command yields to the model at once and carries on; Devin
hears it when its command hands back, which it does by itself after about 10 s;
Antigravity hears it about 6 s in; Cursor cuts the command short. `--lands`
sends the person's steer through the host and fails if Mako stopped the turn
for it or the agent never heard it.

A steer's receipt says `accepted` only once the harness took it: Claude's
`command_lifecycle` start or completion, echo or reply naming the message, Codex's `turn/steer` answer,
Grok's interject, Devin's and Antigravity's second prompt answered or the turn
going on after it (`AcpPromptTurn.steer`), Cursor's `complete_delivered`. Claude can still withdraw a queued steer before it starts.
While the CLI holds it behind a command the receipt stays pending, even beyond the deadline for
an unanswered send. Stop can withdraw it. A cancellation or a turn ending without evidence of delivery
keeps the words in the receipt without sending them again.
A steer refused (an ACP prompt that errs or is cancelled, Cursor's
`revert_to_followup`) comes back `not-accepted` and goes as the next message,
with a notice saying so. Cursor holds a steer while a subagent runs (77 s in the
`--lands` check): its receipt waits for Cursor's answer, and Mako never sends
the words a second way while Cursor still holds them; a Stop then ends it
`not-accepted` and the words go once, next. A steer sent while the turn is still
starting (its message first in line while the session opens, or dispatching
before the run answers) or while the agent waits on an approval or a question is
held by the host (`LiveActions.turnAt`) and given to the run once it can take
it: it is never turned into a later message for arriving early, and it never
answers or cancels the open approval card. Its words show as steering at once.
`test-steer-landing.ts` holds each of these with every driver against sealed
scripted harnesses, `test-steer-outbox.ts` the desk's side, and
`test-claude-steer-approval-live.ts` the approval case on the real CLI.

Stopping for a message is the person's own gesture, "interrupt and send"
(⌥↩ while a turn runs, `interrupt` on the steer input): the host stops the turn
and the words start the next one. An agent's steer and a queued message's ↑
steer natively like the person's. A turn its harness started itself (Claude Code
woken by a background command) is steered the same way, under `HARNESS_TURN`.

Every Stop has a deadline (`STOP_DEADLINE_MS`, 10 s). A harness whose cancel
hasn't answered by then has its turn marked stopped and its process closed, so
the queue goes on with a new start; `test-stop-deadline.ts` holds both sides of
it. Claude Code's Stop keeps its process (`keepStopped`): it withdraws steers
the CLI queued but hasn't read (`cancelAsyncMessage`), sends an `interrupt`
that also drops what the CLI had queued (`cancel_queued`, where its `init` says
`interrupt_cancel_queued_v1`), and a `stop_task` for each background task, so
the next message costs a message and not a relaunch (`bench:actions`: 16 ms
where it was 300 or more). Its interrupt waits 5 s, and the process closes, as
it always did, where the CLI can't keep it, doesn't answer within two seconds,
or kept a message queued it couldn't withdraw. `test-claude-stop.ts` holds each
with fakes, `test-claude-stop-live.ts` on the real CLI against the scripted
model, and `scripts/probe-claude-stop.ts` reads it on the real model. Enter
steers a steerable running turn and Cmd/Ctrl+Enter queues; the `steerOnEnter`
preference swaps them. Re-verify a provider's kind with a real multi-step tool
task before changing it: a single long generation cannot distinguish step
delivery from turn-end delivery.
Each renderer and web document owns its workspace pool and git target, selected
through async request context. Provider conversations remain shared. A preview
must never change another window's cwd, file target, or active workspace tab.
The rail opens with five fixed rows (`src/components/rail/rail-top.tsx`: New
thread, Search, Inbox with its caution count, Pull requests with the open
count, Automations with how many are on; a window that routes, the web desk,
has no project of its own and shows the first three), then Pinned, then
Threads by project. There is no view switch: Recent, a bounded chronological
list, and Archived are choices in the Threads heading's filter menu, and the
heading names the one showing and leads back. The phone's list
(`src/web-client/list.tsx`) heads with the desk's own rows (`RailRow`: the
Inbox, and New thread on a tablet, where a phone's New floats), then Needs you (each Fin
asking as a row of its own, "Mobile polish ·" before its question), Working
and Recent, and `/inbox` is its Inbox screen (`inbox-screen.tsx`, the same Fin
asks answered through `answerFin`). Where a Thread runs and its project are said
in one order on every screen, the device then the project ("build-box · mako"),
from one function (`placeLine` in `src/web-client/threads.ts`): the list's row
leaves the device out while the account has one. The rail and the list carry no lines:
spacing and type part them. Never gate provider names or the rail on model discovery.
Position in the rail never carries status. `stableThreadRanks` in
`src/lib/thread-folders.ts` gives a busy thread its rank when it starts, keeps
it while the thread is working, observed, or externally active, and settles it
once when it finishes, so a file that changes on every token moves nothing.
A folder's place is when you last worked there (`workedFolderRanks`): the
newest of its Sessions' `promptedAt ?? createdAt`, counted before the fold
hides any, so a prompt from any device or a Thread started lifts it and an
agent's reply or a finished turn never does. The time is the owner's: each
host reads its conversations' requests and steers (`personPromptedAt`, kept per
journal in `prompted`) and says it on their rows from link version 14
(`ReportedSession.promptedAt`), so every Mac window and the web order the same
rows by the same function, and the order is the rows', whatever arrived first.
A cloud Thread a Mac started takes its machine's word on it from the list
(`CloudConversations`), and remembers it for its next start. A Mac's host
doesn't keep the account's list between starts: other devices' rows arrive
when it's read, a second or two after the window opens, and a folder last
worked in from elsewhere rises then, once.
`test-rail-order.ts` holds a Mac's window and the web to one order. Status
is the row's mark (and, folded, the project's one attention dot), and a folder with a working,
waiting, or unread thread stays visible past the folder page limit instead of
climbing. An unread answer is a 7px sphere in the text colour
(`.review-dot`: one static radial gradient between `--mark-highlight`,
`--foreground` and `--mark-shade`, a spread-only hairline ring, no blur), the
brightest mark a row carries, with no weight change to the title; it is not
a hue, because ember, caution and negative already share that column. It
animates in only when the answer is newer than the row's own paint, so a row
scrolling back into view is still. A row's attention is an outcome you
acknowledge by opening the thread, and that covers a failure exactly as it
covers an unread answer: `threadStatus` reads `failed` from the attention
record `syncThreadStatus` writes once on the transition (never from the live
session's own status, which stays `failed` until the next prompt), a failure
on the conversation you are watching is already seen, `markThreadReviewed`
clears both kinds, and a session that failed before it had a store stands
down through `failureSeen` on its presence. Ready batches clear an answered
ask or a recovered failure but never an unread answer; a finished session
keeps sending them (a reported mode, an acknowledged setting), and the mark
once lasted one batch. A turn that ends while a renderer is disconnected is
read from the reconnect summary as a replay. Archiving is a dismissal too:
`acknowledgeThread` (`thread-lifecycle.ts`) resolves the target to its paths
and live key, clears the row's mark and marks its notification subjects
seen, so the pill and badge stop counting a thread you have put away. Before
this, a session that failed once wore the red mark and its folder's "1
failed" chip for as long as it existed, whatever you clicked or archived,
and the pill kept the count after an archive. `test-stage-layout.ts` covers
both marks, and `test-rail-order.ts` that no mark moves a folder. Rows never regroup by state: what needs you is
the Inbox, one list across Threads and Fins read from the records the marks
read, answered in place; Archived is reached from the filter glyph. While the pointer is inside the rail the order caught at
entry holds, so a click cannot land on a row that moved, and rows that do
move glide there through `use-row-flip.ts` (transform only; nothing on first
fill, view changes, offscreen, or under reduced motion). Every folder shows
the same number of lead rows; selecting a project never resizes one.
`test-stage-layout.ts` covers the ranks and `test-rail-order.ts` the held
folders.
A row's controls (pin, stop, actions, detach) live in a pill that appears over
the row's meta on hover or focus; an invisible control must never reserve
width, because at the rail's default width that halves the title. Titles keep
most of a row and folder chips shrink first; folder names keep room and the
branch label shrinks first. The Agents filter lists only providers the desk
names. A thread in a temporary directory is labelled `tmp`, never the random
directory name. A row's full text on hover is the rail's own tip
(`rail-tip.tsx`: one delegated listener reading `data-tip`, one portaled
element, a 400 ms wait and instant handoff between rows), never a native
`title`: since Electron 38 a `title` on macOS shows late, once, or not at all
(electron/electron#49843, open at Electron 43), and the rail's nested rename
hint changed the text under the pointer so the wait restarted mid-row.
`data-tip-quiet` on the controls pill keeps the tip away from their labels.
`test-rail-calm.ts` checks what a row's tip says (`threadRowTip`).

Native session ownership is provider plus native session ID, not a catalog path.
Account roots can expose one Claude session through multiple paths. Capture and
reply must reuse that owner; external activity must never silently turn a reply
into a handoff. `scripts/test-session-identity.ts` covers these aliases.

`electron/entry.ts` separates desktop clients from the persistent Electron host.
A private, user-owned socket identifies each data profile. Only the host takes the
profile's single-instance lock. Clients own separate Chromium storage and workspace
contexts. Workspace events are targeted; conversation events fan out. On reconnect,
clients reload authoritative state and never resend uncertain commands automatically.
Desktop RPC arguments must undergo JSON serialization before `RuntimeCallSchema`
validation: channel schemas can retain explicitly undefined optional object fields.
Keep positional undefined arguments tagged as `absent`; do not turn optional object
properties into null or loosen the wire schema. `test-runtime-transport.ts` covers
new-thread options, nested attachments/settings and invalid requests over a real
socket. After building, `node scripts/test-shared-runtime.mjs --transport-only`
checks both Electron client modes without starting a provider.
`npm run test:provider-launch-options` exercises the production launch actions for
all registered drivers and tests authentication refusal/cancellation. After building,
`node scripts/test-provider-e2e.mjs --launch-only` initializes installed providers
in disposable workspaces without prompts; it approves only the single advertised
Devin browser sign-in method. Other authentication choices require user action.
ACP session creation retries once only on `auth_required`, after explicit sign-in
consent and successful provider-owned `authenticate` on the same connection.
Never substitute CLI credentials or change the selected binary to bypass that gate.
Interactive sign-in is cancellable and is not capped by the 20-second RPC deadline.
Older installed binaries must finish their work before a one-time upgrade; do not
merge their active journals or run a new host against an occupied profile.

`test:shared-runtime` runs independent Electron client processes with a real Devin
session, then verifies reload, all clients closed, offline completion, reopening,
archive/restore synchronization, and sidebar Stop with a paused queue. It uses a
private test profile and the actual Electron binary, not the npm CLI wrapper.
`test:thread-lifecycle` covers idempotent archive receipts, stale Stop targets,
unrelated runs, and targeted workspace events. Archive is a reversible host-owned
filter, never native history deletion. Active archived threads remain visible until
they finish; Restore and explicit queue Resume remain available.

An interrupted request already represented in the transcript needs only a stopped
marker on its exchange, and the marker says who stopped it. A request's
`interruption` (`packages/host/src/contracts/live-conversations.ts`) carries a reason
and the moment: `stopped` is the user's Stop; `host-quit` is written by
`LiveConversations.stop()` for every turn still dispatching when the host
closes for a quit, restart or install; `host-crashed` is what the next host
writes when it finds a turn still dispatching in a journal no host is
writing, and that request is `uncertain` because the provider may have
finished it. The exchange footer reads "Interrupted when Mako quit" or
"closed unexpectedly", and on the newest such turn while the session is idle
offers Continue turn (`turnStops`, `continueTurn`), which sends one plain
prompt through the ordinary send path; a user's Stop offers nothing. Delegate
is retired: related work is a Session in the same Thread (a fork into a
tab, or a switch into the Thread's worktree). A child it made reads as a
fork of its parent (`live-journal.ts`), a parent's list of children goes at
its next write, and the store's `delegation` Sessions become `fork` on open.
`test-live-conversations.ts` covers the reasons, `test-live-controls.tsx` the
footer and the recovery rows, and `test-conversation-transfers.ts` a journal
Delegate wrote across a restart.

A turn its exit cut short is Mako's own after the restart, never a session
continued outside Mako. The harness's process writes its record as it goes
down, after the turn settled here, so the record has moved past what this host
read. `checkpointIdle` takes no coverage checkpoint while a conversation closes
(`Resident.closing`, or a newer generation by the time the reading lands): one
taken then covered the cut turn, and the next host's reconnect read the move as
someone else's (2026-12-10, logged as "the session was continued outside
Mako"). The reconnect asks `movedByOwnTurn` (`interrupted-turn.ts`) whose move
it was: a prompt Mako sent past the checkpoint, or the newest turn handed to
the harness ending `host-quit` or `host-crashed`. Neither, and the log says the
session was continued outside Mako. Only the host log says either. The
transcript's footer reads from the request's own `interruption`.
`test-live-conversations.ts` (`quitCutTurnStaysMakos`) and
`test-interrupted-turn.ts` hold it.

Every Stop Mako sends a provider goes through `LiveConversations.stopProvider`,
which writes `live Mako stops the provider's turn` to the host log with `why`:
`person` (Stop), `handed-off`, `goal-budget`, or `not-saved` (a warning, with
the error: the conversation couldn't be saved). Codex's engine adds `codex
interrupt the turn` with the turn id Codex's own log names. A harness turn
that ends interrupted with no such line was stopped by the harness itself.
The turn a Stop ends reads as whose it was (`STOPPED_FOR`): only the
person's settles as `stopped`; a handoff's as `handed-off`, a conversation
Mako can't save as `not-saved`, and a goal at its token budget as
`goal-budget`, which the footer says as quietly as a Stop, with the goal's
mark, offering nothing, since going on would spend past the budget
(`endedAsChosen`).
A file an agent names that Mako can't read is an `unavailable` attachment
(`LiveAssets`), never a failure to save, which would stop the turn: a Codex
code cell's `view_image` names its image by a `file://` URL in the rollout
(`codexLocalPath`), and reading that as a path once stopped Codex turns with
nothing in the log (`makoStopsAreSaid`, the `cell-image` decode pair).

Only a journal write that fails is a conversation Mako can't save
(`JournalWriteError`, `storageFailed`). Its turn is stopped and settles as
`not-saved`, Mako's own interruption with what failed as the request's error,
however the driver reports the end and whoever presses Stop after; the
transcript ends that turn on its failure row ("Mako couldn't save this
conversation", the work stands, Continue turn), never the person's "Stopped".
What isn't saved stays in memory and `saveAgain` tries the journal every
`SAVE_AGAIN_MS` until a commit works, which tells every window: a stopped
provider says nothing more, and space coming back is no event. Saving what an
event observed (`keep`) carries on when the journal refuses it, so the fault
doesn't cut a turn's settlement short (its reason, a goal's pause); a save that
must land before Mako acts (a prompt sent, an answer given) is `flush`, which
throws and is rolled back. Anything else is
not a save: a copy into Mako's store that fails keeps the update as the agent
gave it, which the journal saves, and an event Mako can't read or take in is a
host-log warning (`an event from the provider couldn't be taken in`); neither
stops the turn. A host stopping with a conversation it can't save logs it and
saves the rest. SQLite rolls a full disk, an I/O error or a busy lock back on
its own, so the journal rolls back only an open transaction (`isTransaction`).
`unsavedTurnIsMakos`, `otherFailuresDontStop` and
`unsavedConversationDoesntBlockStop` cover it.

A journal keeps every interruption reason so a build before it still opens
it: builds through `handed-off` parse `reason` against the seven they know and
refuse the whole conversation for any other (a `ZodError` on open). So
`reason` is always one of `SAVED_REASONS`, and a newer reason is saved as the
one `OLDER_READING` names for it, with the exact one in `exactReason`, which
older builds pass over and this build reads back (`requestRow`, `controlRow`,
`readStoredReason`). A reason added later must name its older reading, or the
contract doesn't compile; `not-saved` and `goal-budget` read as `stopped`,
which is how every build before them recorded those stops. The window reads a reason it doesn't know
(a newer host's, relayed from the cloud) as "Interrupted" (`turnStopLabel`).

The fourth reason, `connection-lost`, is a turn the agent ended on its own
dropped backend connection. It was found on `cursor-agent acp`, which ran
its agent loop without the transport retries its TUI and SDK paths use, so
the first `[canceled] http/2 stream closed with error code CANCEL (0x8)`
from Cursor's backend (common a quarter-hour into a tool-heavy turn) was
written into the transcript as `Error: RetriableError: …` and the turn
still answered `end_turn`; Mako recorded that as a completed answer. Now
the SDK driver settles the session `failed` with `lastStop:
CONNECTION_LOST_STOP` when its run ends on an error the SDK codes as a
dropped connection or words as one (`connectionLost`), and `LiveConversations` records
that request as `interrupted` with reason `connection-lost` and
`failure: "network"` rather than `failed`, because the turn's work is in
place and the right offer is Continue turn, not Send again; the footer
reads "The connection to Cursor dropped" and the Continue prompt says the
previous turn ended before it finished (it names no cause: Mako sends the
same words after a limit, a 5xx or a model that stopped answering, and
the note before them says which). The ACP path has no provider-specific reading of a
turn's final text any more: the hooks that lifted Cursor's error prose out
of the transcript and re-asked `cursor-agent` for the option set its failed
backend fetch had left empty went with the transport, and an ACP turn's
verdict is its stop reason or its prompt error (`acp-turn-verdict.ts`).

The SDK's own retry loop gives up in words, with no code: `Connection failed
repeatedly` after its transport retries, each of which resent the action and
re-ran its tools, and `Agent turn stopped after repeated resume attempts made
no progress`. Both settle `failed` with `RETRIES_EXHAUSTED_STOP`, which the
host never continues, except when the agent's turn had already ended. A
resume re-runs the tool calls still in flight under the same call ids, so a
cut while `task` subagents work starts each over: on 2026-10-31 (SDK 1.2.0)
five 18-minute subagents restarted twice, 49 s and 34 s apart, before the
no-progress error; the same subagent work ran 21 minutes uncut in a
scratch check, so a long call alone doesn't cut the stream. A
stream error after `turn-ended` makes the SDK resume inside the same run from
an older checkpoint; each resume re-streams the closing and ends the turn
again, and two that save nothing end the run with the no-progress error. The
child reports `turnEnded` on the result when `turn-ended` came with no work
begun after it (`turnEndedAfter`), and the driver finishes that turn
(`resumesFailedAfterAnswer`). On 2026-10-02 (SDK 1.0.31) this showed as an
answer, the same closing twice more, then "Turn failed"; T3 Code saw it with
1.0.35 (pingdotgg/t3code#24226), and 1.0.40's retry loop is unchanged.

A dropped turn is continued by the host itself, once. The turn's work is on
the provider's side, so when the settled request is the newest one and
nothing is queued behind it, `LiveConversations` stamps its interruption
with `autoContinue: { at }` and, `AUTO_CONTINUE_DELAY_MS` (2 s) later, admits
a request carrying `continueTurnPrompt("connection-lost")` under the
interrupted turn's own `tuning`, marked `continues: { requestId, reason,
auto: true }` (`packages/host/src/contracts/turn-continuation.ts` holds the prompt,
the delay and `autoContinueCandidate`). One attempt per turn: a continuation
that drops again is never a candidate, nor is a turn something already
continues, so the second drop leaves the manual offer. The timer re-checks
eligibility when it fires; the user's own prompt, Stop, `close`, a pending
transfer, a rewind, an open permission and a host that is leaving all
decline it and clear the stamp, each as it happens: Stop declines before it
pauses an active goal, which waits on the harness, so the wait can't run out
under the Stop and send the turn on. A journal reopened by the next host
loses the stamp with the host that made the promise. The renderer reads the
stamp: the footer says "continuing automatically" with the live mark and
offers no button, presence and the rail keep the row working, and no
`failed` outcome is announced or marked for a drop Mako is about to pick up.
A continuation never reads as a new turn. Its words are Mako's, whether Mako
sent them or the person pressed Continue turn, so they are never the
person's bubble, and the turn reads as one run: `toExchanges` puts a
continuation into the exchange it continues (in the lead exchange when that
turn is on an earlier page), where it draws nothing. The fold times the
turn's work without the wait before it went on. How the turn ended is its
newest part's (`turnRequest`), so the stop it went on from leaves no footer,
and the provider's own stop marker at that seam is dropped
(`notesBesideContinuations`). Each part keeps its changes row. The words
alone mark a continuation, the same live and saved: a store keeps only the
words, so `continueTurnPrompt(reason, sender)` ends with a sentence naming
who sent it, and `savedContinuation` reads both back whole; words from
before that sentence existed name no one. The facts stay one switch away:
with Settings › Maintenance' originals on, the seam is a quiet line saying
why and who ("Mako restarted Claude Code and continued the turn"), opening
onto the exact words, with their Original. A step a lost machine undid
changed the person's files, so that seam always says so ("The last step was
interrupted; Claude Code picked it up again"). Wherever a list names a
request by its words (Changes' turns, a failure's notice, the queue), a
continuation is named by the turn it continued (`turnWords`), and the
composer's recall leaves it out. `test-live-conversations.ts`
(`autoContinuedTurn`), `test-prompt-delivery.tsx`, `test-live-controls.tsx`,
`test-transcript-events.tsx` and `test-notifications.ts` cover the send, the
bound, the declines, the journal, the one turn and the quiet.

A turn whose provider process dies is continued the same way, for every
harness. Between 2026-09-26 and 09-28 the Cursor SDK child died mid-turn eight
times on SDK rejections nobody awaited (`ConnectError`, `AbortError`, `spawn
ENOENT`). Each turn was recorded `failed` and sat there until the user sent
again, once for seven hours, while auto-continue never fired: it required a
live driver and only knew Cursor's own dropped-connection stop.
`continuableInterruption` in `live-settlement.ts` now decides from the
delivery receipt. A request the provider `accepted` that ends with the
session `disconnected` is `interrupted` with reason `provider-exited`. One
that fails with a `network` failure kind while connected is
`connection-lost`. Without a receipt the outcome is unknown and stays
`failed`, the user's call. With no driver, the continuation reopens the native
session through `LiveTransfers`' reconnect, the path a user's send takes, and
the transfer carries `continues` beside its actor so the new request is Mako's.
Only a turn that ended in the transition being handled is considered, and
only when nobody meant to end it. `stopRequest` marks the request
(`Resident.stopping`) and `closeResident` sets `closing`, so a turn the user
stopped or closed settles `stopped` however its driver reported the end:
Cursor closes the SDK child when a cancel is not acknowledged, which reads
exactly like a crash, and Claude's interrupt can settle as a failed result
first. A session that reports itself `closed` is never continuable, and
`scheduleAutoContinue` takes the id of the request that just settled, so a
continuation the user declined is not revived by a later provider-started
turn or compaction ending. Codex and Claude retry dropped streams inside a
turn without ending it; only their turn-end signals (`turn/completed`, the
SDK `result`) settle, so a retry never triggers a continuation.

One delivery queue. Every message into a conversation is an entry in its
journal's request queue (`LiveRequest`), sent by `LiveDispatch` alone; the
rules every change to it keeps, a provider switch's included, are in
`docs/delivery-queue.md`, and `test:switch-interleavings` holds generated
schedules of switches, Stops, edits and crashes to them after every step.
Step one: why a held message waits has one reading (`holdOf`, in
`contracts/request-hold.ts`): `edit` (the person paused it to edit it),
`sign-in`, `retry`, `until` (a usage limit's timed resume) or `paused`, by
the person's Stop (or an Apex's of its Fin, `LiveRequest.pause`) or by Mako
(its exit, a crash, a lost steer). What goes next has one rule
(`nextInLine`, behind `nextQueued`): an edit, a sign-out's pause, a message
about to go again or one Mako paused keeps its place and holds what's behind
it, since nobody chose to put it off; a timed resume or what a Stop paused
lets later messages go, so after a Stop a new message goes while what the
Stop paused waits for Resume, as its row says. (`test:send-race` holds a
restart's pause to the order messages came in.) A new message makes a message
about to go again due now, so it goes first. Every release goes through
`released`, and every held message's time through one timer, armed for the
soonest by each commit that gives one a time (`LiveConversations.armWakes`),
which replaced the 15 s held-wakes poll. The queue's order is the journal's:
once a request moves from where it came (an interrupt, a Fin's resume), the
journal keeps the order (`request_order`), so a restart or a crash reads it
back as it was (`test:request-holds`, with a host killed by SIGKILL). A commit writes
only the requests it changed, walking the old list beside the new one, and
writes the order only when a request came, moved or went: on a Thread of 4,000
requests, rewriting every ID and the order for each change made 1.5 MB of
garbage and took 4 to 34 ms (`scripts/test-mako-log.ts` counts the order's writes).

A message its harness can't take for now waits and goes again by itself,
never as a failure (`packages/host/src/contracts/delivery-retry.ts`). On
2026-11-04 an Apex woken for its Fin's report showed "Could not reopen this
session" twice: once on Cursor's "Server at capacity", once because the
session was still open in the process Mako had just put to sleep. Neither
needed the person. A start or a wake that fails for a cause that clears by
itself (`retryCause`: the harness at capacity or rate-limited, its service
failing, the network, a stalled start, or the session open in another
process, `SessionBusyError` or another host's `SessionHeldError`) holds
each queued message with `LiveRequest.retry` instead of failing it, and
leaves the session asleep rather than failed (`LiveAccounts.failedStart`,
`retriesBegun`). A prompt the harness refuses unsent for such a cause does
the same (`LiveDispatch`). A turn it fails partway for one, having run it, is
continued as a dropped connection's is, by a continuation held first in line
(`LiveAutoContinue.continueFailed`); the failed turn carries the same
`retry`, so its row reads "Continues by itself at …" with nothing to press,
and a new message supersedes the continuation. The held-wakes job sends each
again when its time comes (`wakeDue`), across restarts, as it does a usage
limit's timed resume; a Resume sends it now. A session Mako's exit closed
reopens for it, while the person's own close stops it waiting. The waits grow
from ten seconds to ten minutes and repeat (`RETRY_STEPS_MS`); a wake whose
ownership check only ran out of time found nothing against the session, so
it is asked again after a second and a half, three times, before those steps
(`QUICK_RETRY_MS`, `ResumeVerdict.soon`), while a session open elsewhere or
an inventory that can't be completed waits the steps from the first. Every
cause ends (`GIVE_UP_MS`): a rate limit after six hours, so a usage limit's
window is waited out, the service, the network or a stalled start after an
hour, a session open elsewhere after half an hour, each then failing with its
card. A cause the person must fix anywhere in the words is never waited out,
whatever transient words wrap it (`permanentFailure`: "API error: 400 Bad
Request: unknown model …"). A turn continued by itself leaves its session
ready, so what the person queued behind it goes in the order they sent it.
A first start that fails so, with no session yet to resume (a Fin's brief),
holds its message the same way, and its release starts the conversation
again (`LiveLaunches.relaunch`); a transfer that does (a message to a
session with nothing to wake, a reconnect) stays queued with its own
`retry`, gated until its time (`LiveTransfers.start`, `transferDue`).
Signed out still pauses for Sign in, and anything else fails at once with its
card.
The queue row says when it goes and why (`retryWords`). This holds for the
person's messages, an Apex's wakes and a Fin's messages alike, on every
harness (`test:delivery-retry`).

A sign-in this Mac's keychain can't read for now is one more such cause
(`keychain`). A harness whose login lives in the keychain (Claude Code's, and
Codex's when it keeps one there) is read before every launch and prompt
(`credentialRevision`), and on 2026-12-11 a "Chromium Safe Storage" dialog
stood unanswered on the login keychain from 08:06:28 to 08:27:06 UTC: every
`security` read of Claude Code's sign-in in that time ran out its two minutes,
and a Fin's queued wake failed for good with "Could not read macOS Keychain"
until its lead sent it again by hand. A read that runs out of time, or a
locked keychain no dialog may unlock (`errSecInteractionNotAllowed`, exit
36), now throws `keychain-locked` (`keychainReadError`), which is waited out
like a stalled start: the queue row reads "Sends again by itself at …: this
Mac's keychain is locked or showing a dialog", the session stays asleep, and
the message goes once the keychain reads. The keychain is polled, at most a
minute apart (`KEYCHAIN_STEPS_MS`), and never given up on, so a Mac locked
overnight carries on in the morning: macOS posts no unlock a host process can
hear without native code, and a dialog left open has no unlock to post. A read
the keychain refused (the person chose Deny, exit 51, or cancelled its unlock,
exit 128) fails as `keychain-denied`, with Send again and the words for the
next ask: unlock the keychain or choose Always Allow. Older builds read both
kinds as `unknown` and the cause as `launch-stalled`, with the exact one
beside it (`retry-cause.ts`, `test:keychain-turns`).

Drivers owe the receipt early, the death in one update, and the native
path a new session resumes from. Each declares that in `turnRecovery`
(`ProviderLiveDriver`), with the tests that kill its process mid-turn;
`validateLiveDriver` refuses a driver that leaves it out, and
`test-turn-recovery-contract.ts` loads the real provider modules and checks
each named test exists and has an npm script. A driver that cannot resume
declares `manual` with the reason. ACP answers `session/prompt` only at turn
end, so the agent's first output for the turn is its receipt. A prompt that
fails because the connection closed is left to the process exit, which kills
a process that closed its pipes without exiting. OpenCode's exit handler
fails the turn and disconnects in one patch. Claude's hooks report a fresh
session's transcript only when its first turn ends, so a death before that
finds the file by session id under the account's `CLAUDE_CONFIG_DIR`
(`ClaudeTranscript.locate`); without it the reconnect refused with "native
session source has not been located". A resume looks first where the file
is already known to be, one stat each: the path its binding saved, then the
folder Claude names after the working folder, and only then every project
folder at once. A resumable ACP source declares
`locateSession` (`acpLiveDriver` refuses one without it), and the transport
reports the located source on the ready update and again on the exit update,
since a new session is not on disk when it opens: Grok searches
`~/.grok/sessions/*/<id>/updates.jsonl`, trying the URL-encoded launch
directory first because a macOS temporary directory may be spelled under
`/private`; Devin names `sessions.db#<id>` once the row exists. Before this,
Grok and Devin got the path only from the thread catalog, which the live test
host does not run, and Grok's killed first turn was left to the user.
`test-live-conversations.ts` (`providerExitContinued`, including Stop, close
and declined cases), `test-claude-sdk.ts`, `test-acp-provider-turn.mjs` and
`test-opencode-live.ts` cover them without a model, and
`test-turn-recovery-contract.ts` covers both locators. `npm run
test:turn-recovery-live -- codex claude cursor grok devin` drives the real host
with the real CLI and sign-in: it kills the provider process Mako spawned while
the agent runs a shell command, and requires the reopened session to finish
the turn with one continuation and send nothing more.

A failed turn carries a `failure` kind decided once on the host
(`packages/host/src/contracts/provider-failure.ts`, no imports, shared with the
renderer): `transcript-rejected` (the model API refused the session's saved
history, OpenCode's null `encrypted_content` reasoning replay), `context-exhausted`,
`auth`, `rate-limited`, `provider-unavailable`, `network`, `resume-failed`,
`session-lost`, `rejected-input`, `unknown`. Rule order matters: specific faults precede the
HTTP families they could also trip. The renderer never pattern-matches error
text; it describes the kind with the provider's name, keeps the provider's
own text readable beneath, and offers Send again only when the kind is
retriable, so a rejected transcript says to start a new thread instead of
inviting a round trip that cannot work. A failed transfer carries the same
kind, and a start that fails for no classifiable reason while reopening a
session is `resume-failed`. A harness that says it has no such session
(agy's and Grok's "Session not found", Claude's "No conversation found") is
`session-lost`, which older builds read as `resume-failed`: nothing reopens
it, so its binding is marked `lost` and the queue goes on in a new session of
the same harness handed the whole conversation, at a wake or reconnect, and a
turn that fails so mid-turn goes on once by itself through "Continue with
history", as a rejected transcript can (Claude's invalid thinking signature is
one). The banner for a failed thread uses the same
description. `test-provider-failure.ts` covers the texts, priority,
retriability and start failures. A failure the person fixes on a page of the
provider's carries that page (`failureLink`, which the host checks before it
keeps it: Antigravity's 403 `VALIDATION_REQUIRED` names Google's verification
page), and the failure row's first button opens it, then Send again.

An ACP source whose agent ends a prompt `end_turn` however its turn ended
reads its own store as the turn ends (`ProviderAcpSource.watchTurn`): a
failure kept there fails the turn as itself; a request that failed partway
(agy's 404 after its model had answered, a stream cut mid-reply) is carried
on in the same session with `TURN_RESUME_PROMPT`, once a turn, drawn as a
quiet line; a process that can't go on (a sign-in token gone stale in it, a
prompt it ran without its model, `agentGone`'s "Agent connection was lost")
is ended, and its exit reads as a dropped connection that continues the turn
once from the saved session. A sign-out the agent's own log confirms fails as
`auth` instead, whose card offers Sign in, and so does the same 401 in the
first turn of the process Mako started for it (`AcpTurnWatchInput.restarted`):
the cause goes with the native session to its next launch, whose first turn
gets no second restart. What the agent said as its reply of the failure (agy's
"⚠ agent executor error") waits for that decision (`Live.heldFailures`): a turn
Mako carries on never shows "Turn failed", only the quiet line or the
continuation. An agent that signs in as the account it's launched on
(`accountSignIn`: agy) and answers `auth_required` as its session opens has
that account signed out, so the start fails as `auth`, whose card offers Sign
in, never asking which of the agent's own methods to use. The driver says its
session closed as it ends that process, before the start rejects; while the
start is still waited on (`Resident.starting`) the conversation keeps its
status, so it goes from starting to failed and never says "closed" with no
error between (a window drops its notices on closed; the Linux proof read it
as the outcome, 8 of 11 main runs on 2026-12-06). Where its log says
it only couldn't reach Google to check (a refresh that timed out, t3code
#41406) the start fails as `network`, and goes again by itself. A launch whose
account stops working in a process that runs on (`AcpLaunch.lifetime`: agy on
Agent Platform stops reaching its model an hour in, t3code #48319) tells the
driver when to let it go (`renewBy`), from 45 minutes, and hibernation does so
between turns, the next message waking a new process; a turn still running at
55 minutes is carried on in a new process as a restart's is. Stall recovery reads the same
store first: a reply that had finished ends the turn completed, a failure
kept there ends it as that failure; and `AcpStallWatch` doesn't count time
the Mac slept as silence. A steer sent while the agent waits on an approval
or a question is held by the host until it's answered, then goes into the turn
(the driver still refuses one that reaches it then). An
agent that runs its slash commands wherever a prompt names them
(`commandsAnywhere`: agy ran a quoted `/goal` and looped on it) is sent each
one past the prompt's first word with a word joiner after its slash, inert,
and its store reads it back as written.
`test-antigravity-failures.ts`, `test-acp-stall.ts` and `test-acp-turn-recovery.ts` cover them.

Every `ChatMessage` projected from a native store carries a `MessageAnchor`
(`packages/host/src/contracts/message-anchor.ts`): the entry's index plus the
provider's own id and timestamp when the store records them. A fork and
a transcript name the answer by its anchor, and `resolveAnchor` finds
it in a page by id, else by timestamp and kind (nearest the remembered index
when two share a second), else by position while the same kind still sits
there; a store that moved since the transcript was read therefore forks at
the chosen answer, and only an answer that is gone is refused, by name. A
native fork point without an anchor still refuses a moved store as before.
`reconcile.ts` compares anchors too, so a message keeps its identity when a
page loads earlier entries in front of it. `test-message-anchor.ts` covers
the resolution rules and the host fork against a moved store.

Recovery details retain failed, uncertain, and otherwise
unrepresented input without repeating it in a permanent panel. An auxiliary ACP
steering cancellation cannot override a successful turn; explicit Stop remains distinct.
The main activity indicator uses the tuned 64px thinking-orbs states. Running
project headers and rows use the separately tuned 20px preset; terminal states
remain static. Motion must stop offscreen, in an unattended window and under reduced motion. Keyboard jump
hints cover the provider glyph, never the status indicator.

Devin supports ACP session/load. Its native locator is a SQLite row, not a file;
its resume policy validates native identity and session locks, and uses the native
main-chain revision for checkpoints. Legacy records without a checkpoint may
load the existing unlocked native session. Same-provider reconnect preserves the
observed model and mode and never replays the saved transcript into itself.
A failed resume must not silently create a replacement native session.
`test:session-flows` restarts the host under every installed harness and checks the
native session, its context and its mode are kept. `test-devin-resume.ts` checks
native revisions, lock handling and records without a checkpoint.

New checkpoint payloads use private Git packs, not the user's object
database. A pack holds what the checkpoint adds to the commit checked out (the
turn's new and changed files, staged blobs), never that commit's own tree: a
rewind is refused once HEAD moves, so every restore finds those objects in the
repository, and a 50,000-file checkout's checkpoint keeps kilobytes, not the
whole tree. Captures must not add objects or refs to that database. Restore
imports the selected pack before publishing the saved index, so later checkpoint
expiration cannot strand staged blobs. Legacy repository-backed checkpoints remain
readable; their refs are removed only after ownership checks and a Git compare-and-swap.
Never run Git GC against a user's repository to enforce Mako's storage policy.

On OpenCode, a message goes while its checkpoint reads the workspace. Mako's
plugin holds tools that may write until that read finishes. At launch Mako checks
for its active plugin by ID and exact path. OpenCode 2.5.1 reports the plugin
folder, and earlier builds can report its `server.js`. If the plugin is missing,
the checks fail or the person's own code could run beside it, nothing holds the
writes and the turn's first reported tool decides whether the checkpoint was in
time (`openCodePersonCodeRuns`, `test-gate-write-hold.ts`; `docs/hot-path.md`,
"A message and its checkpoint").

A turn's capture reserves the checkout's real index (`index.lock`) only while it
copies the index file (`WorkspaceSnapshots.take`); every Git command of the capture
reads that copy, so the agent's own `git add` or `git commit` never meets Mako's
lock. Only a rewind holds it throughout. What a capture needs of the checkout it
reads once: HEAD from Git's files (`headFromFiles`), one listing of the copied
index, and the answers that only configuration changes (`CheckoutFacts`), kept
per checkout until a config file's stamp differs. `test-checkpoint-reuse.ts`
holds the process counts and `test-checkpoint-order.ts` the lock's span.

On a Mac a turn's checkpoint reads the working tree with Git each time: warm, that takes
a few hundred milliseconds, and the message never waits for it (`docs/hot-path.md`,
"A message and its checkpoint"). It followed FSEvents' history until 2026-12-21, at a
cost to the whole computer and with nothing gained (`docs/files.md`). A capture's Git
reads go ahead of the host's other reads until its checkpoint holds the workspace
(`RunOptions.urgent`). Each watcher child is started with what it's for as its
argument (`watch`, `delivery`), so a process listing says which still runs.

Elsewhere (Linux, so every cloud machine, and Windows) a turn's checkpoint
follows on from the repository's last one, reading only the paths that changed
since (`WorkspaceSnapshots.sinceLast`), which the host's live watches heard
(`LiveHistory`, `workspaces/live-history.ts`): a repository a checkpoint is
taken of is watched from then on, through the watcher child, its Git-ignored
folders and `.git` left out. This only avoids a whole capture, so an answer
slower than `CHECKPOINT_HISTORY_MS` is bypassed. Before it, every turn there read the whole
tree; on a woken machine, a cold page cache's read of Mako's 6,738 files held
the turn 4.7 s before its model was asked (42 ms warm). A root reads as lost,
and its turn captures whole, unless its watch was live at the mark and
nothing since could have dropped an event: a drop, a silence, a restart, more
than 4,096 paths, or a delivery of `BURST_EVENTS` or more to any watch in the
child, since parcel's inotify backend drops a kernel queue overflow (16,384
events) unsaid and the queue is the child's. A burst on the root itself also
watches it again with its ignored folders read afresh (an install). A read
writes two sentinels into a scratch folder the same child watches and waits
to hear each, so it holds everything before it. `test-live-file-history.ts`
covers it, through inotify on Linux CI.

Incremental capture checks changed files and distinct parent folders in batches
of 64. A directory event can stand for a whole subtree, so it calls for a full
Git walk. Paths from the watcher use the local system's separator and become
Git paths only inside the workspace. If one repository fails, the workspace
stays held until its other captures finish.

Retained checkpoint payloads are limited to 1 GiB per profile/workspace, with a
512 MiB per-capture limit, a 30-day/1,000-record retention target, and at most 64
removals per pass. This payload budget excludes the SQLite catalog, provider-native
history, and bounded temporary capture files. Active baselines, persisted 30-minute
preview leases, and unfinished restore inputs/backups are protected. If they fill
the budget, refuse a new retained capture rather than delete recovery data.
Rewind reuses the preview as its durable backup; current-state and compensation
captures are temporary and cleaned up, including after a process crash. Only an
unfinished capture with a dead owner may be reclaimed without a catalog row;
completed or live uncatalogued payloads remain protected and count against admission.
Completed restore receipts remain valid after their checkpoint expires.
`npm run test:workspace-snapshots` checks these rules in disposable repositories.
`npm run benchmark:snapshots` records capture/preview/restore timings and retained
bytes for 100-, 5,000-, 20,000- and 50,000-file fixtures.

Once a turn's checkpoint has read its files, the agent can work while Git
packs them. Stop and the next send can proceed too. A move or rewind waits
until both checkpoint results are recorded on the original request, including
a failure if either pack failed. A quick answer can finish packing first.

A checkpoint takes what Git can read cheaply, not only plain repositories. The
working index is a copy of the person's, so Git rereads only files whose stat
changed; a sparse checkout's skipped entries stay off disk (`add --sparse`), and
a file flagged skip-worktree or assume-unchanged that is on disk is unflagged in
that copy alone, so its edits are captured and the person's flags survive a
rewind. A restore starts from the current state's own working index, so Git
rewrites only the files that differ. A project folder of several repositories,
and a repository's checked-out submodules, are captured in parallel
under one group checkpoint; their rewind restores each repository as its own
durable operation naming the whole, puts back those already restored when one
fails, and forks once at the end. An untracked repository inside a checkout is
its own, left out. Turns sharing a workspace (Threads in one main checkout) both
get checkpoints, each naming the other (`shared`), and the rewind preview lists
each changed file's writers from the attribution journal; restoring still waits
until no turn runs there. What still refuses (no Git at all, merge conflicts,
more than 250,000 files, a turn's new files past 256 MB) says why where Rewind is
offered.

`npm run test:packaged-lifecycle -- /path/to/Mako.app --renderer-only` checks
packaged launch and draft reload without starting a provider. Provider lifecycle
checks still require valid provider authentication. Until a workspace or existing
conversation supplies a draft target, the composer is inert and read-only; otherwise
startup input is saved under `project:/` and disappears when workspace metadata arrives.
The test waits for the editable composer and verifies trusted input delivery before
reloading. `MAKO_PACKAGE_SOAK_MS=600000` runs a ten-minute reload workload. The sampler
records whole-tree RSS and per-process physical footprint, with 4 GiB stop limits
and a 10% system-memory-free floor. It checks steady-state footprint growth after
warmup. macOS's setuid-root `ps` can deny physical readings; the approved unprivileged
mode records that coverage gap explicitly, never as a successful zero-byte reading.
Other measurement failures still fail the check. The native sampler is test tooling,
compiled with the installed Command Line Tools, not an application dependency.

Native defaults need no catalogue. A new model choice requires a current listing.
With `nativeModelIds`, an unchanged local session model can go back to its own
provider for validation without another discovery process (see `docs/providers.md`).
Option-bearing settings still require the provider's launch catalogue, and legacy
preferences still need their authoritative option-name migration. Full default
probes run behind that catalogue without mutating it. Account and real workspace
paths key the caches. Discovery keeps at most four CLI processes, with no more than
three background jobs so launch validation retains capacity. A failed launch
catalogue must reject an explicit model selection with its actual discovery
error; never forward an unresolved family ID and its options to ACP. Failed
provider startup disconnects its resident and ignores late transport events.
A display discovery that fails after the account has listed its models once
(Cursor's model listing once timed out under load) answers with the last
discovered profile and a `configurationError` naming the failure. The host
marks that entry stale on disk without storing the error or extending its
lifetime. It holds the first failure for five seconds. The renderer asks
again with a 10 s to 10 min backoff (`discoveryRetry` in `src/state/providers.ts`).
A finished thread whose store records no model
(a `cursor-agent` store never does; the SDK's `index.db` does) resolves to
the provider's default with source `provider`, because that is what a
continuation runs under until the session reports. `test-send-discovery.ts`, `test-profile-refresh.ts` and
`test-composer-settings.ts` cover these.
A starting conversation has no session settings; the composer resolves it
through the target the send used, so the model control never reads
"unavailable" while a provider starts. Only a failed profile is unavailable;
a session that has not reported its model yet is loading.
`test-composer-settings.ts` covers this.
A provider login is verified by a fresh `auth status` and model discovery,
not by the browser or login command's success message. Never borrow IDE
credentials or switch binaries to evade an authentication boundary.

The runtime behind a provider is one declaration on its module
(`host.updateSources.register`, `ProviderUpdateSource`): how to resolve the
binary, the npm package that publishes it, its Homebrew formula or cask, its
own updater with the install root that updater owns, and the path fragments
that mean another app owns the copy. `packages/host/src/harnesses/runtime-updates.ts` does the
rest for every provider alike and no provider spawns `npm` or reads a
version itself. The host reads every runtime five seconds after it starts,
when a window asks and the reading is over ten minutes old, hourly for the
public version, and after an update; each reading is pushed to every window
as `runtime-updates` and kept in `~/.mako/runtime-updates.json` so the next
host paints the last reading before its own lands. The same file keeps what
a harness remembers of its installations (`ProviderUpdateSource.remembered`):
Codex's answer to which installation reads the person's configuration, by
each binary's and the configuration's size and change time
(`CodexExecutables`), so a start runs `codex features list` once per binary
and not on every start. A window that asks for a
refresh (`mako:harness-updates` with `true`) gets the reading taken after
its ask, so a refresh right after an update or a terminal's install never
answers the old version. Settings > Agents
therefore shows versions the moment it opens, and opening the model picker
reads no version. Before this the card was one IPC that spawned five CLIs and
ran `npm view` for each on every open of Settings, read "No runtimes found"
for the second that took, and stalled ten seconds offline.

The installed reading is keyed by the binary's mtime and size (Omnigent's
rule for its Codex catalog): a re-read spawns nothing until the file moves,
and when it moves — Mako's update or the user's `npm i -g` in a terminal —
`onRuntimeChanged` fires and `HarnessProfiles.refresh` reads that provider's
model list again, once, in the folder it was last read in, and every folder
of the account hears the new list, so an updated Codex lists its new models
without a restart (it once served the old CLI's list for the rest of the
host's life).

A harness's model list is the account's and is read rarely
(`HarnessProfiles`, `harness-profiles.ts`). Every read answers from what is
held: memory, then `provider-profiles.json`, then the account's list in a
folder it was never discovered in (with Mako's defaults; a folder's own
`settings` and `configuredModel` are never another folder's), then a pending
placeholder. A discovery runs only when nothing is held for the account,
when the list is older than six hours (`DISPLAY_TTL_MS`, behind the answer),
when the person opens the model picker (`mako:harness-tuning` with `force`,
at most once a minute per folder), when a send's options were refused by the
held catalogue (behind the refusal), and when the runtime, the account or a
connection changed. A window's start (`mako:harness-profiles`) and the
telemetry heartbeat read `snapshots()`, which never discovers, and a send or
a Fin's start reuses a current listing. Expired selections need a fresh check. A harness
whose profile says what the folder itself configures (`folder` on its
loader: Codex's `configuredModel`, OpenCode's default, Claude Code's
settings where Mako's default isn't listed) is the exception in a folder
never discovered: a send there takes the folder's fields from the loader's
own parse where it has one (none of the six does), else from a folder of
the same repository and account whose project configuration files are the
same bytes (`sameProjectConfiguration`, reading its own behind the send),
else it waits for that folder's discovery, so a project never launches on
a model it didn't choose. All six CLIs once ran at
every window's start, every five minutes and on every focus, and a Claude
Code process ran for each Fin. A discovery nobody waits for starts once the
foreground is free, one per account at a time, and a failed one is held 5 s,
doubling to ten minutes; the window's own retry reads without forcing.
Claude Code's answers about each model (`set_model`, `get_settings`) are
kept per binary and account (`runtimeStamp`, `ProfileLoadContext.kept`), so
a discovery is `list_models` and the default model's settings. The file
keeps one entry per account and a line per folder, is written only when
something changed (or to confirm a list once an hour), and is read again and
merged before each write, since every host of the user shares it. The picker
accepts search text while the harness loads its first listing. `scripts/test-send-discovery.ts`,
`test-provider-reads.ts`, `test-providers.ts` and
`test-claude-discovery.ts` hold this.

The shared key combines the login name and sign-in stamp with the loader's
account and endpoint scope (`ProviderProfileLoader.cacheKey`). That scope covers Claude Code's config
folder and its own `ANTHROPIC_*`, `CLAUDE_CODE_USE_*` and cloud-region
variables, a key's or token's by whether it is set; Antigravity's Gemini folder,
app data dir, whether a key is set and the agy it runs; Codex's `CODEX_HOME`;
Grok's home and auth path; Devin's data folders; OpenCode's configuration. Claude
Code's key once hashed the whole environment, and Antigravity's held `PATH`, a
per-process salted fingerprint and a per-process key token, so every host start
listed the same account under a new key: 31 Claude and 27 Antigravity keys over
ten distinct lists filled the file's 64 entries and pushed out quieter
harnesses' only ones. The file now keeps each harness's newest eight accounts
(and sixteen folders), so one harness can't push another's out, and drops an
entry no host confirmed for thirty days, which retires the keys earlier builds
made. `scripts/test-sign-in-watch.ts` holds that two environments differing only
in unrelated variables share a key for every harness.

A sign-in or sign-out made outside Mako (`codex login` in a terminal, `grok
logout`, OpenCode's own `auth login`) reaches the picker while a window is open,
without it being opened (`SignInWatch`, `sign-in-watch.ts`). Each harness
declares where it keeps a sign-in (`signIn` on its loader, the contract's
"Sign-ins made elsewhere" row): Claude Code's Keychain item by its write date
and `.credentials.json`, Codex's `auth.json`, `config.toml` and the Keychain
item its config names, Grok's `auth.json`, Devin's `credentials.toml`, Cursor's
SDK `auth.json`, OpenCode 1's `auth.json`, and the file an Antigravity account
Mako keeps signs in by. Every `SIGN_IN_CHECK_MS` (20 s) the host asks once which harnesses are
installed (each answer searches `PATH` for every harness's program) and stamps each
store from its metadata alone, a file's size and time or a Keychain item's
attributes, never what it holds; a stamp that moved for the same account reads
the harness again (`HarnessProfiles.signInChanged`), and a discovery that fails
then is the sign-in's answer, so the old list is dropped, here and on disk, and
the harness shows to set up rather than as a failed refresh of the account it
ended. A token a harness renews in place moves the stamp too and costs one
discovery. A harness whose held answer says it isn't signed in is asked again a
minute after that answer, then less often down to every five minutes
(`HarnessProfiles.recheck`), which covers stores no file shows: OpenCode 2's
logins in its session database, which changes with every turn, and agy's own
Google sign-in in the system keychain. Such an answer was held for six hours
before, so a terminal login left "Set up" showing until the picker opened. The
job runs only while a window listens (`subscribed`) and skips harnesses that
aren't installed.

OpenCode reads its providers after its server starts, so a discovery can end
before every provider listed its models. A read a cold server refuses with a 503
while the folder's plugins activate is tried again each second for up to a
minute (`whilePluginsActivate`), each try its own startup step. A running
session's server reads its catalog again whenever OpenCode says it changed, and
hands that list on (`OpenCodeServers.listed`, the loader's `listed`); where it
isn't what the picker holds for that folder, the folder is read again behind
the answer, so a longer list lands without the picker opening. The public version is
`registry.npmjs.org/<pkg>/latest` with a four-second deadline and a bounded
body, held an hour, a failure ten minutes; it never blocks the installed
reading and leaves it standing with `latestError` beside it. Versions are
ordered by `compareVersions` in `@mako/sessions/runtime-version` (re-exported
by `contracts/runtime-version.ts`), the same function in the host, the
window and the record store's restore gate, so `0.154.0-alpha.6.2` is behind `0.154.0`
everywhere. The channel is read off the binary's real path in evidence
order — another app's registry, an app bundle, the CLI's own install root,
bun, pnpm, npm, Homebrew, else `manual` — and the plan follows: `npm install
-g --prefix <prefix> --allow-scripts=<pkg> <pkg>@latest` (npm 12 blocks
install scripts and still exits 0, leaving Claude's native binary a stub),
`bun add -g`, `pnpm add -g`, `<prefix>/bin/brew upgrade [--cask]` only for a
declared formula, or the resolved binary's own `update`. An update goes where
the binary Mako runs lives: npm's prefix is read off the package's real path
(`<prefix>/lib/node_modules/<pkg>`) and passed explicitly, with that prefix's
`npm` and `node` first on PATH, because npm's own config can name another
tree (an `.npmrc` with `prefix=/opt/homebrew` under nvm's node put a second
Codex there and left the one Mako runs as it was); a project's own
`node_modules` gets no update at all. The update has worked only when the
binary Mako runs reports the version the plan installs; short of that the
receipt fails with both named ("npm installed Codex 0.164.0 into …, but
Mako runs …/codex, still 0.159.3"). The plan run is the one the reading
offers: a click doesn't ask the registry again inside its hour, so a slow
registry can't take back the update a person was just shown, and a reading
already at the target answers `unchanged`. Updates run one per channel at a
time and one per provider, under a five-minute deadline, and the receipt
names `from`, `to` and the updater's last words on failure; the row reads
"Updating…" in every window meanwhile and a runtime with no plan is refused
with why, by name. `scripts/test-runtime-updates.ts` covers the ladder, the
signature cache, the registry TTL, persistence, the locks, the receipts and
the row's words (`src/lib/runtime-updates.ts`);
`scripts/test-harness-update-paths.ts` runs a real npm against a scratch
prefix, home and registry with a misleading `.npmrc`, and holds every
harness's offer to the update it runs on every kind of install.

Each harness declares its versions once (`<harness>/versions.ts`, shape in
`packages/host/src/contracts/harness-versions.ts`): `oldest`, the oldest
build whose protocol Mako's client speaks, set only where the sealed session
flows passed against that build (Codex 0.146.0, Grok 1.0.25, OpenCode 2.0.0
through `opencode/legacy-api.ts`; Devin, Claude Code and Cursor have none); `tested`, the
newest the flows passed on, which the vocabulary, native-tools, decoder and
concepts records are held to (`test-harness-definitions.ts`); and feature
floors, none declared yet. Mako's installs and its Update go to `tested` and
never move anyone down. A newer build runs with nothing shown but a faint
"Newer than Mako has tested" in its Settings row, because people who update
the day a release comes out must not be nagged; an unreadable version blocks
nothing. Below `oldest` is the one blocking case: a line above the composer
when that harness is picked, with Update (`runtime-version-notice.tsx`), and
the launch is refused with the same words (`runtime-floor.ts`). A version
change at or above `oldest` keeps a resumed session's execution context
compatible. Cloud images install exactly `tested` with the vendors'
auto-updaters off; a person's own machine keeps its own. The daily job
(`scripts/bump-harness-versions.ts`, `.github/workflows/harness-versions.yml`)
proposes the next `tested`, and a green proposal lands by itself
(`harness-bump-land.yml`; `docs/pinned-harness-builds.md`, "The bump").

A missing CLI installs from its Settings row. `install` is required on every
`ProviderUpdateSource`, most preferred first: the vendor's documented
`scriptInstall(url)` (`curl -fsSL <url> | bash` under pipefail) or
`npmInstall(pkg)`, and empty only when sessions need no local CLI (Claude
runs the build the Agent SDK ships). A reading with no binary offers the first
plan whose command exists here, and the row shows that exact command before
the Install button runs it. `RuntimeUpdates.install` shares the update's
runner, channel locks and deadline, then reads the runtime again; the binary
where `binary` looks, reporting a version `supportsVersion` accepts, decides
the outcome, not the installer's exit code, because Devin's installer ends in
the interactive `devin setup` and fails without a terminal after the CLI is in
place. So every plan must land where `binary` resolves: OpenCode installs
through npm because `opencode.ai/install` takes the main repository's latest
release, which is v1. Detection resolves each CLI the way the vendor installs
it, not through one other app: Devin checks `DEVIN_CLI_PATH`, the shared
resolver (PATH, `~/.local/bin`), `Devin.app`'s bundled CLI, then Zed's
registry. Each installer was proven against a scratch `HOME`.

`test:message-queue` covers these boundaries with held discovery promises and real
fixture subprocesses. ACP and app-server startup must consume the host-provided
MCP snapshot, including its local-control readiness gate. `test:host-shutdown`
checks that no provider process starts before that gate. `test:mcp` verifies provider
discovery and managed diagnostics overlap without omitting either result.

`MAKO_STARTUP_TRACE=1 MAKO_STARTUP_BUDGET_MS=5000 npm run test:packaged-lifecycle --
/path/to/Mako.app claude --ui-start --warm` checks the real composer, warm startup,
and full host restart/recall. `--model=<native-id>` checks a cold explicit model.
`npm run test:packaged-startup -- /path/to/Mako.app` separately exercises the
normal packaged desktop client cold-starting its own shared host, then client
Quit/reopen and draft persistence. Every macOS package runs this check before
being reported ready. Never use `app.getAppPath()` as a subprocess cwd: packaged
apps return an `app.asar` file, not an OS directory. Preserve the real process cwd.

The lifecycle test always uses a temporary `MAKO_DATA_ROOT`, with the packaged
desktop starting that profile's own host (`scripts/lib/packaged-app.mjs`), and
stops the host itself: closing the desktop alone would not test host restart. Keep acknowledgement,
provider dispatch, first content, and completion measurements distinct. Archive checks
reject missing local named/default exports as well as missing import paths; frozen
files can still contain an incomplete concurrent compiler emission.

For the normal terminal workflow, run `npm run update:local`. It resolves the
verified installed signer, or an unambiguous signer from existing local release
artifacts during the first transition; builds to a unique output; asks before
installation; waits for safe shutdown; installs and reopens Mako; and removes
the output whether it installed, was declined or failed. It never
force-stops agents. It runs under plain node but loads every `@mako/*`
package from the checkout's source (`scripts/lib/workspace-source.mjs`: tsx
plus a resolve hook mapping each export's `dist/x.js` to `src/x.ts`), never
from `packages/*/dist`: that was whatever was last compiled, so the fetch,
fast-forward and dependency code that ran was stale, and a checkout compiled
before a module existed failed to import it. Keep its workspace imports
dynamic and after `useCheckoutSource()`, and its failure handler free of
imports. Its npm steps stop with their whole process group on Ctrl+C or the
install's time limit, as Settings' do. `npm run update:local -- --check` is
read-only, and `npm run test:update-local` exercises orchestration and signer
selection without building or replacing the user's app;
`test-update-local-cli.mjs` (in `test:update-source`) covers the source
loading against a stale and an incomplete dist, and the group stop.

Local installed builds use `npm run package:mac:local`, with
`MAKO_LOCAL_SIGNING_IDENTITY=<certificate SHA-1>` for the first build. Later
builds recover the signer from the signature-verified installed local app.
The certificate must stay in Keychain; never generate a new one per build or
fall back to ad-hoc signing. Local metadata must not enable public updates.
`npm run test:local-signing -- --identity=<SHA-1>` checks changed native binaries,
identity reuse, and rejection of ad-hoc, tampered, and wrong-signer builds.
`node scripts/test-local-package.mjs <Mako.app> [previous-Mako.app]` checks the
actual package metadata and cross-build signing requirements. Install with
`npm run install:mac:local -- <Mako.app> --install`; omit `--install` for a
read-only readiness check. Installation refuses running Mako processes or a
running default shared host and retains the previous app. Open the installed
app before starting a development host after the one-time signing transition.

A TCC grant is bound to the designated requirement the app had when the row
was written, so a build whose requirement differs (an ad-hoc cdhash, a new
certificate) is denied while System Settings still shows the toggle on and
macOS never prompts again. Both installers compare the retained app's
requirement with the new one and reset Mako's Accessibility and Screen
Recording rows when they differ; the receipt says to grant again. Settings'
Grant resets its own row before prompting for the same reason. Read tccd's
verdict with `/usr/bin/log show --predicate 'process == "tccd"' --info`;
zsh's `log` builtin shadows the command and prints nothing.

Performance audit tooling is isolated from application entry points. Run
`npx tsx --tsconfig tsconfig.app.json scripts/audit-runtime-performance.ts` for
projection, journal, selector and catalogue scaling, and
`npx tsx --tsconfig tsconfig.app.json scripts/audit-provider-payloads.ts` for
SDK/app-server payload amplification and long-answer fidelity. These use synthetic
fixtures, never real provider prompts. `node scripts/audit-render-performance.mjs
--production` builds production components into a private temporary directory and
measures real Electron rendering and trusted input. Its agent-session cases
shape conversations like long agent work (few prompts, hundreds of tool calls
and answers each), time key-to-paint with Event Timing while a turn streams,
and assert that streaming reparses no unchanged prose and that switching keeps
at most three conversations loaded; `Input.insertText` returns on dispatch and
times nothing a person feels. `--file` checks production
file-URL loading and its worker assets. `--local-markdown` disables parser offload
only in the audit build; `--baseline-markdown` additionally restores per-update
Markdown subtree work. Compare rendered HTML hashes, not just speed. Omit
`--production` for development Profiler counts, never production frame timings.
`audit-concurrent-streams.ts` combines real reduction, JSON validation, journaling
and projection for 1/4/8 synthetic streams; it is not provider-network throughput.
Record machine load and swap pressure before interpreting its tails. Reports
retain ResizeObserver delivery warnings rather than treating them as clean rendering.
React Compiler lint diagnostics do not establish that the build enables React
Compiler; check the actual Vite plugins before relying on automatic memoization.

`npm run test:performance` covers tail-only projection against a full-rebuild
oracle, equal-length replacements, tool-derived Context identity, journal
append/reopen/rollback/compaction/Unicode, lazy background hydration, closed-leaf
cache eviction, and the exact worker Markdown pipeline. The parser worker uses
the same GFM/citation transformations and React Markdown postprocessing; cached
trees must be cloned before that postprocessing mutates them. Resolve the entity
decoder's DOM-free entry in Vite: its browser export needs `document` and fails
inside a worker. The browser audit must assert worker use, not accept a silent
fallback as an offload success.

`npm run perf:decoders` (the last step of `test:performance`) times each
harness's decode, host, projection, recorder, merge and saved-open paths,
and `test-performance-budgets.ts` the host's and window's live-path hot
paths, as multiples of a calibration workload; a kept row more than 25% over
its baseline (`scripts/perf-decoders-baseline.json`,
`scripts/performance-budgets.json`) is suspect. Load doesn't scale
every row alike: memory-heavy rows (the large merges, `cursor/host`) slow
more than the calibration, and under load macOS moves work onto the
efficiency cores, so at a load average of 6 to 8 unchanged code read 17 to
29% over on some rows and 12 to 17% under on others. A suspect row is
therefore measured again beside the commit its baseline names (`at`):
`perf-reference.ts` exports that commit with `git archive`, links `@mako/*`
to its own packages and everything else to this checkout's `node_modules`,
builds its sessions and host packages, and runs its script and this
checkout's in turns, three processes each, on this checkout's recordings,
because macOS places a whole process on a performance or an efficiency core
and a memory-heavy row slows there more than the calibration (unchanged merge
code once read 30% apart on three unlucky draws).
A child's results are read from a file: a Node process that exits on an
uncaught error drops what it queued for a pipe on macOS. A row is judged on
its rounds' head over reference (`judge`): a sign-test interval for their
median wholly over 1.25 is slower and wholly under it within, busy or not.
Before each run the machine is read for a second with nothing measured
running (`@mako/host/base/machine-load`): other work holding more than half
the cores, thermal pressure or memory pressure makes it busy; the load
average is printed but not judged, since it lags and counts the measurement's
own threads. On a quiet machine a median under the allowance is within on
three rounds; a busy machine is first waited out for up to 3 minutes. A row
over it at the median alone, on either, gets up to 15 rounds (past seven,
only within 5 minutes of busy measuring), and one they can't settle is
unsure, not slower: on 2026-11-05 a quiet CI runner's median read unchanged
code 29 to 36% slower on three runs, between -29% and +52% at 95%. On the
morning a person's update failed, the update's own dependency copy had Spotlight
indexing at a full core and the load average at 26.7: unchanged merge code read
+43% there and +3% on CI. Every load is simulated in `test-perf-reference.ts`;
`test-machine-load.ts` loads every core for real. Without
`MAKO_PERFORMANCE_VERDICT` an unsure row fails as a slower one does, saying to
measure it on a quieter machine, except in CI's `performance` job
(`MAKO_PERFORMANCE_UNSURE_REPORTED=1`), which fails only a row its rounds
show slower; the table prints each row's rounds, its interval and how many
rounds were busy.
A passing run builds nothing. A reference that can't be built or has no such
row fails the row as before, with the reason. The rows read `@mako/*` from
`packages/*/dist`, so build the packages before measuring, or a run times
stale code. `--update` records `at` only on a committed tree, so it names
the code it measured; re-record a row only when its cost changed on purpose,
on an A/B (`--rows <keys> --ab`, or `--reference <commit>`), never on one
loaded run. CI's `performance` job measures every kept row beside the commit
a change goes onto (`perf:decoders -- --reference HEAD^1`), so a change that
slows a row fails at review, beside the code just before it. The budgets
alone don't: a baseline recorded long before, on older recordings, leaves
room for regressions to add up unnoticed on a quiet machine until a slower
one goes over and compares the row with that old commit. Devin's saved open
crossed at a person's update that way, +69% over its baseline's commit, from
two changes neither over budget: a subagent analysis on every read, and the
media `_meta` parses below. Local builds from the command line and Settings
skip benchmarks. The standalone `scripts/ci-update-checks.ts` suite runs
`test:update-performance` after the application and renderer tests. It uses
`MAKO_UPDATE_CHANGED` to skip comparisons whose inputs did not change and
`MAKO_PERFORMANCE_VERDICT` to collect the timing results.

On a per-message path, a `WeakMap` entry per message cost the
recorder a tenth of its time in collection and an `AsyncLocalStorage.run`
per message a fifth of the host rows': carry a value on the object a caller
already passes (`RecordedLine`), and scope one for a synchronous call with
`SyncScope`. Six named helper closures built per call cost the window's
projection a fifth of its time, each a property definition under tsx
(`EntryDrawing` holds them as methods); a schema parse that fails on nearly
every message builds an `Error` each time (Grok's MCP startup read every
update that way, and the media a tool result states in `_meta` every call's
result: about 7 µs each, the decode and host rows' third or more; read such
a schema with `.optional().catch(undefined)`); work a read needs for only
some sessions runs only when what the read already holds says it applies
(Devin's subagent analysis reads the session's whole forest, and runs when
its chain calls `run_subagent` or its store heads a subagent); and a reference copied whole per update grows with its
stream (`joinedRanges` shares the ranges before the last). The full run
warms these paths with earlier rows, so measure a suspect row alone beside
its reference (`--rows … --ab`) before trusting that it held.

Journal text appends remain in the same SQLite transaction as metadata;
publish only after commit. The journal and the requests store run WAL with
`synchronous=NORMAL`: a committed transaction survives a host crash either
way, only a power loss in the same instant can lose the last commits, and
`FULL` fsynced the WAL on the host's main thread at every streamed flush.
Snapshots and the archive stores keep `FULL`. Compact bounded append chains and preserve
authoritative replacements, truncation and split UTF-16 characters. Dirty-range
metadata uses weak references so it cannot retain every prior block array.
Closed leaf journals have an 8-entry/64 MiB estimated warm-cache budget; active,
transferring, checkpointing, rewinding and parent conversations remain protected,
and the currently accessed oversized entry may exceed the estimate. Eviction
closes the resident journal, never deletes persisted history.
