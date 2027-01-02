import { conversationCalls } from "./conversation-calls.js"

// Only a hosted machine has a single home checkout. Older desktops must not land on a peer's default folder.
export const MACHINE_WORKSPACE_CALLS = [
  "mako:list-files",
  "mako:files-folders",
  "mako:files-find",
  "mako:files-grep",
  "mako:read-file",
  "mako:search",
  "mako:git-status",
  "mako:git-diff",
  "mako:git-diff-all",
  "mako:git-log",
  "mako:git-commit-files",
  "mako:git-commit-file-diff",
  "mako:git-commit-diff-all",
  "mako:git-changed-since",
  "mako:git-since-diff",
  "mako:git-default-branch",
  "mako:git-remote",
  "mako:git-select-repository",
  "mako:git-doctor",
  "mako:git-stage",
  "mako:git-unstage",
  "mako:git-stage-all",
  "mako:git-unstage-all",
  "mako:git-init",
  "mako:git-discard",
  "mako:git-restore-discarded",
  "mako:git-commit",
  "mako:git-push",
]

/**
 * What a window asks of a cloud Thread's folder that only a cloud machine answers through the gateway: a shell there, its
 * pull requests and its changes for a commit draft this Mac writes. A Mac's own windows open its shells and run its `gh`; another device of
 * the account reaching a Mac through the gateway gets neither (`HostMethods.invoke` refuses them unless the host is a
 * machine's), so allowing them here opens nothing on a person's computer.
 */
const CLOUD_MACHINE_CALL_LIST = [
  ...MACHINE_WORKSPACE_CALLS,
  // A conversation ID grants no desktop workspace access. Desktop Files goes through mako:peer-workspace.
  "mako:live-files-folders",
  "mako:live-files-find",
  "mako:live-files-grep",
  "mako:resolve-file-references",
  "mako:github-status",
  "mako:pull-request",
  "mako:pull-requests",
  "mako:pull-request-search",
  "mako:issue-search",
  "mako:pull-branches",
  "mako:create-pull",
  "mako:merge-pull",
  "mako:rerun-checks",
  "mako:git-draft-evidence",
  "mako:git-draft-keep",
] as const

export const CLOUD_MACHINE_CALLS: ReadonlySet<string> = new Set(CLOUD_MACHINE_CALL_LIST)

/**
 * The host calls another device may make through the gateway, each because a client that reaches a host that way
 * sends it: everything else a host answers is for its own windows on its own socket, and is refused to a `gateway:`
 * caller (`fromHostOperation`). Any device on the account reaches a host through the gateway, so a call is added here
 * only for a sender that needs it, and a call that names a path confines it to the Thread's folders
 * (`WorkspaceFiles.read`'s `confined`). Kept apart from what those senders import, so the host's list and theirs
 * can't drift silently: `scripts/test-host-gateway.ts` holds each entry to a declared host call.
 */
const ALLOWED: readonly string[] = [
  // A conversation's calls, sent to the host running it by the web app, the phone, the CLI and another Mac's windows
  // (`conversationCalls`, which `mako:read-live-file` is among, confined); and those whose target names one.
  ...conversationCalls,
  "mako:thread-controls",
  "mako:thread-stop",
  // A conversation's transcript as Markdown, its source the conversation (`{kind: "live"}`): the web app's and the
  // phone's Copy transcript, and a shared Thread's Copy as Markdown, read of the host running it.
  "mako:transcript-document",
  "mako:workspace-move-hold",
  // A conversation's diff comments, read and written on the host running it (`git/diff-comments.ts`); a folder's are
  // refused to a gateway caller there.
  "mako:diff-comments",
  "mako:diff-comment-write",
  // The web app and phone (`src/web-client`): its boot, starting a conversation, its rail's Thread actions and
  // worktrees, the harness picker and Fin defaults, and the file links a reply names.
  "mako:boot",
  // The phone's Settings › Usage, shown: the account's hosts read the accounts in use again and tell the account at
  // once (`UsageViewers`, `UsageDigestUpload.soon`), so the screen isn't a ten-minute-old digest.
  "mako:usage-shown",
  "mako:live-start",
  "mako:prompt-upload",
  "mako:live-state",
  "mako:live-fin",
  "mako:live-capture",
  "mako:live-close",
  "mako:thread-create-session",
  "mako:thread-origin",
  "mako:thread-splits",
  "mako:thread-archive",
  "mako:thread-rename",
  "mako:thread-mark",
  // An Apex's digest and plan on the phone and iPad: read, and a plan line checked off.
  "mako:apexes",
  "mako:apex-plan-read",
  // An Apex's Between Apexes list and a New Apex, from the phone's and the browser's Overview and New Apex form.
  "mako:apex-between",
  "mako:apex-create",
  // The laptop browser's own Apex dialog and Thread menu, the desk's (`ApexDialog`): Make this an Apex with its drafted
  // description, Promote folder to Apex and Move into Apex (gather), and Back to a Thread, asked of the Mac that holds it.
  "mako:apex-promote",
  "mako:apex-describe-draft",
  "mako:apex-gather",
  "mako:apex-demote",
  "mako:apex-plan-check",
  "mako:apex-plan-answer",
  "mako:apex-seen",
  // "Part of <Apex>" on a Thread of the phone's or the browser's, and "Latest work on this is in" on an Apex's Overview:
  // asked of the Thread's own Mac, which judges, files and takes back what it holds.
  "mako:apex-belongs",
  "mako:apex-elsewhere",
  "mako:apex-file",
  "mako:apex-unfile",
  "mako:apex-belongs-dismiss",
  // Pause all, from the phone's header: every Mac that runs an Apex stops its turns and holds its messages, or resumes.
  "mako:pause-all",
  "mako:pause-all-resume",
  "mako:pause-all-state",
  "mako:thread-move",
  "mako:thread-return",
  "mako:worktrees",
  "mako:harness-tuning",
  "mako:harness-order-saved",
  // A browser offers a data channel for a single placement. Only its owner can authorize the reader.
  "mako:direct-peer",
  // A device asks how else a peer can be reached over the account's network.
  "mako:direct-routes",
  // A device that followed one of this device's conversations on a direct route and left it for the gateway asks what
  // its direct watchers were sent after the last it heard there (`askDirectTail`): what that route would have sent it.
  "mako:direct-tail",
  // Another device of the account wakes one asleep on this one's network (`@mako/protocol/wake`): this device sends the
  // magic packet to that device's links as the account lists them, never to an address the asker names. And the device
  // it woke, asked by whoever woke it, stays up a while.
  "mako:wake-send",
  "mako:wake-hold",
  "mako:fin-defaults",
  // The person's browser asks the listed owner for its account-scoped project record.
  "mako:project-coordination",
  "mako:project-peer",
  "mako:project-coordinate",
  // The browser's Pull requests page: a project's lists, asked of the computer that runs it, and one pull request
  // opened. They read the named folders' Git remotes and GitHub, nothing else of the folders, and change nothing.
  "mako:project-board",
  "mako:board-pull",
  /** One issue a board listed, read when opened, with the Threads linked to it; changes nothing on GitHub. */
  "mako:board-issue",
  // A Mac's host for a Thread on a cloud machine or another device (`cloud-conversations`, `cloud-moves`,
  // `cloud-returns`, `cloud-follow`, `cloud-archives`): preparing and starting it there, and its moves either way.
  "mako:cloud-prepare",
  "mako:cloud-offer-projects",
  "mako:live-continue-turn",
  "mako:move-stage",
  "mako:move-arrive",
  "mako:move-ready",
  "mako:move-depart",
  "mako:move-stay",
  "mako:move-follow",
  // Another device of the account moving a Thread here (`DeviceArrivals`): its hand-over, and the answer this device's
  // Thread store keeps. `mako:move-ready` and `mako:move-stage` above take its move too, named by `from`.
  "mako:move-bytes",
  "mako:move-hand-over",
  "mako:move-answer",
  "mako:move-refuse",
  // A Mac's host starting a new Thread on this device for its person (`CloudConversations`' start on a device,
  // `LiveStartOptions.device`), and the web app and the phone starting one in a repository this device hasn't cloned:
  // this device's checkout of the project's remote, found or cloned, whose folder the `mako:live-start` that follows
  // names.
  "mako:place-checkout",
  // The web app and the phone setting up on another device a project this one has: what this device would have it
  // clone (each repository's folder and remote), read with Git, the person's alone. Changes nothing.
  "mako:folder-source",
  // Only the published project of a Session still owned here. The local checkout action stays off the gateway.
  "mako:project-source",
  "mako:peer-workspace",
  // What another device's composer offers for a Thread it starts here: this device's harnesses, models and accounts.
  "mako:place-harnesses",
  // Another of the person's devices' place picker updating this one (its Update <device>): this device looks for its
  // Mako update and installs it once its turns end, as its own Install once agents finish does. Nothing else.
  "mako:place-update",
  // Its Mako and update state, only read (`DeviceFollow`).
  "mako:place-version",
  // A paired desktop's trace reading this device's logs (`declareTraceMethods`): refused unless its call carries that
  // desktop's signature for this very query, and read-only.
  "mako:trace-lines",
  // A harness installed here and not signed in, signed in from the device the person is at (`PlaceSignIns`): its own
  // sign-in runs here, only its page and what the person pastes back travel, and nothing reads or sends a token. A
  // cloud machine refuses it: its harnesses run on the account's sign-ins.
  "mako:place-sign-in",
  "mako:place-sign-in-wait",
  // What another device weighs before it moves a Thread here (`CloudMoves.check`): whether this device's Git reaches
  // the Thread's remote, by a look that clones nothing.
  "mako:place-reach",
  // The place picker of a Thread a Mac runs, on the web app, the phone and another Mac's desk: what a move of it to
  // another device would meet, weighed by the host that runs it before anything moves.
  "mako:thread-move-check",
  // The app a Thread runs on its computer.
  "mako:thread-app",
  "mako:thread-app-start",
  "mako:thread-app-stop",
  "mako:thread-app-restart",
  "mako:thread-app-check",
  "mako:thread-app-output",
  "mako:thread-app-probe",
  "mako:thread-app-make-room",
  "mako:thread-app-take-turn",
  "mako:checkout-refresh",
  "mako:checkout-refresh-log",
  "mako:checkout-refresh-run",
  // The same window's shells, pull requests and its changes for a commit draft, answered by a cloud machine alone (`CLOUD_MACHINE_CALLS`).
  ...CLOUD_MACHINE_CALL_LIST,
  // A Fin placed on another device (`agent-places`), and its Apex's operations on it, with the Apex as the caller.
  "mako:agents-capabilities",
  "mako:agents-place",
  "mako:agents-notice",
  // Mail from another host's Apex, which the account alone delivers (`APEX_MAIL_OP`).
  "mako:apex-mail",
  // An Apex in the cloud's operation on a Fin it placed here, which the account alone relays (`APEX_FIN_CALL_OP`).
  "mako:apex-fin-call",
  // A cloud Apex's start of a Fin on this cloud machine, and its operations on it, which the account alone relays
  // (`APEX_CLOUD_FIN_CALL_OP`); a device refuses it.
  "mako:apex-cloud-fin-call",
  "mako:agents-cancel",
  "mako:agents-start",
  "mako:agents-list",
  "mako:agents-read",
  "mako:agents-send",
  "mako:agents-answer",
  "mako:agents-stop",
  "mako:agents-move",
  // A Thread's agent on a cloud machine calls the tools of the host that holds its Thread, as its agent (`machineCall`:
  // a machine is never the person at these doors), and the person's own device calls them as the person.
  "mako:agents-report",
  "mako:agents-status",
  "mako:agents-link",
  "mako:agents-settle",
  "mako:threads-move",
  "mako:threads-act",
  "mako:settings-act",
  "mako:appearance-set",
  "mako:automations-act",
  "mako:automations-run",
  "mako:apex-act",
  "mako:memory-save",
  "mako:memory-recall",
  "mako:skill-act",
  "mako:hook-act",
  "mako:mcp-act",
  // The person's Mac reads a cloud run's agent's proposals from its cloud Thread's host, and says how each went there
  // (`AutomationCloud`): the project's file, and so the decision, is the Mac's.
  "mako:automations-forwarded",
  "mako:automations-forward-settle",
  // The account starts a cloud run on its Thread's host, as the Mac that registered it, mapped as a run on that Mac is.
  "mako:automations-cloud-start",
  // An API run's start, or turn of the person's own Thread, on a device as its key; refused unless it accepts API runs.
  "mako:api-run-start",
  "mako:api-run-continue",
  "mako:harnesses-act",
  // A simulator another device borrows under a lease (`BorrowedSimulators`), with its caller stamped by the host.
  "mako:simulators-list",
  "mako:simulators-open",
  "mako:simulators-act",
  "mako:simulators-read",
  "mako:simulators-shot",
  "mako:simulators-record",
  "mako:simulators-release",
  "mako:simulators-watch",
  // A Thread on another of the person's desktops, or one in the cloud through the account, controlling this one
  // (`control.device(name)`, `RemoteControl`): the handler takes only a desktop's call or the account's own for a cloud
  // Thread, refuses all while the person's switch here is off, and acts only for a Thread the person gave full access.
  "mako:control-remote",
]

/** The gateway's calls of a device's slots (`declareDeviceSlotMethods`), which take its own `gateway:slots` caller alone. */
const SLOT_CALLS = [
  "mako:machine-slot-has", "mako:machine-slot-take", "mako:machine-slot-open", "mako:machine-slot-list", "mako:machine-slot-status",
  "mako:machine-slot-pause", "mako:machine-slot-resume", "mako:machine-slot-close", "mako:machine-slot-fetch",
]

export const GATEWAY_ALLOWED: ReadonlySet<string> = new Set([
  ...ALLOWED,
  ...SLOT_CALLS,
  // Only the signed permission request may change a setting from another device.
  "mako:machine-slots-setting",
  "mako:device-permission-apply",
  // A paired desktop's pointer and keys for the screen it watches: the handler takes only that desktop's own call
  // for a watch it opened with a signed request (`ScreenViews`).
  "mako:screen-input",
])

/**
 * What a runtime caller (`gateway:runtime:…`) may call. The gateway refuses any connection that names an actor but
 * its own device's client (the gateway's hub), so a runtime actor reaches a host only two ways: the gateway itself,
 * acting on a Thread (`gateway:<thread>`, `GATEWAY_RUNTIME_ALLOWED`), and a simulator borrower under a lease, which
 * stamps its own actor and so may say anything of itself. Neither runs a Thread on this host, so neither may act as a
 * Thread's agent here (`agents-*`, `threads-*`, `settings-act`, …: their caller names a session, and nothing ties
 * it to the runtime), nor as the person: a borrower reaches its simulator, and nothing else. The one `agents-*` call
 * the gateway makes as itself is a notice's delivery, which names no caller (`GATEWAY_RUNTIME`).
 */
const MACHINE_ALLOWED_CALLS: readonly string[] = [
  "mako:simulators-list", "mako:simulators-open", "mako:simulators-act", "mako:simulators-read", "mako:simulators-shot",
  "mako:simulators-record", "mako:simulators-release", "mako:simulators-watch",
]

export const MACHINE_ALLOWED: ReadonlySet<string> = new Set(MACHINE_ALLOWED_CALLS)

/** How the gateway names a runtime's calls (`gatewayClientId`): `gateway:runtime:<runtime>`. */
const MACHINE_CALLER = "gateway:runtime:"

/** Why a runtime was refused a call that is the person's or a Thread's agent's. */
export const MACHINE_REFUSED = "A machine runs no Thread here, so it calls neither as the person nor as a Thread's agent"

/**
 * The runtime id the gateway itself stamps when it acts on a Thread (`gateway:<thread>`). A borrower writes its own
 * actor, so this is no proof on its own: what it opens is only what the gateway sends a host as itself. To a machine
 * (the gateway's `#callMachine`) that is reading a conversation's state and a Thread's departure or stay. To a device
 * it is a Fin's notice the account held for its Apex's Session (`mako:agents-notice` as `TREE_NOTICE_OP` delivers it),
 * or mail another host's Apex sent one of its Sessions (`mako:apex-mail` as `APEX_MAIL_OP` delivers it), or an
 * operation of an Apex in the cloud on a Fin it placed there (`mako:apex-fin-call` as `APEX_FIN_CALL_OP` relays it,
 * which the host holds to that Apex's own edges), held to the same rule,
 * and nothing else of an agent's door, never a start. A host can't tell an operation the gateway made from one a
 * borrower wrote, so the notice rests on the account's own rule that a lease's calls reach a device only as the
 * operations of what it lent (a simulator's): under it a notice with this id is the account's alone. `Agents.notice`
 * takes the account's word on who sent one (`from`) from this caller only, and holds it to the Fin's own start, place
 * and Apex before it keeps anything.
 */
const GATEWAY_RUNTIME = "gateway:"

/**
 * What the gateway itself asks of a host: of a machine as it packs a Thread off it, whether a conversation runs, and
 * the move; of a device, to take a notice it held for one of its Apexes.
 */
export const GATEWAY_RUNTIME_ALLOWED: ReadonlySet<string> = new Set([
  "mako:live-state", "mako:move-depart", "mako:move-stay", "mako:move-stage", "mako:move-arrive", "mako:move-ready", "mako:move-follow",
  "mako:agents-notice", "mako:apex-mail", "mako:apex-fin-call",
  // A cloud Apex's start of a Fin on a cloud machine, relayed by the account: refused unless this host is a cloud
  // machine, which hears a runtime's call from the account alone (`Agents.relayedCloud`).
  "mako:apex-cloud-fin-call",
  // A cloud Thread's control operation on this device, relayed by the account for that Thread
  // (`@mako/protocol/device-control`): the handler takes it only as the account's own call (`accountCall`), under this
  // device's switch, and acts only for a Thread at full access.
  "mako:control-remote",
  // A device's slots, where it takes cloud Threads (`DeviceSlots`): each handler takes the gateway's own `slots` caller alone.
  ...SLOT_CALLS,
])

/** Whether a runtime caller (`runtimeId`) may make `channel`: a borrower its simulator, the gateway also its moves and its notices. */
export function runtimeAllows(channel: string, runtimeId: string): boolean {
  if (channel === "mako:direct-peer") return runtimeId === "gateway:peer"
  return MACHINE_ALLOWED.has(channel) || (runtimeId.startsWith(GATEWAY_RUNTIME) && GATEWAY_RUNTIME_ALLOWED.has(channel))
}

/** Whether a `gateway:` caller may make `channel`: a person's device anything allowed, a runtime only its own. */
export function gatewayAllows(channel: string, client: string): boolean {
  if (channel === "mako:direct-peer") return client === "gateway:runtime:gateway:peer"
  return GATEWAY_ALLOWED.has(channel) && (!client.startsWith(MACHINE_CALLER) || runtimeAllows(channel, client.slice(MACHINE_CALLER.length)))
}
