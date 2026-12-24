/**
 * What a client may do with a host call whose connection dropped under it.
 *
 * Kept free of imports so the Electron client, the dev web bridge and the
 * host itself read one table. A call has one of three answers:
 *
 * - `read`: it changes nothing, so running it twice is running it once.
 * - `replay`: it is a mutation the host settles by a caller-minted id (a
 *   request, conversation, transfer, action or fork id) or one whose repeat
 *   reaches the same end state (cancel, close, set a mode). The host answers
 *   a repeat with the first acceptance and never starts the work twice, so
 *   the client re-issues it once the host is back instead of telling the
 *   user its outcome is unknown.
 * - `never`: the outcome is unknown and only the user can decide (a commit,
 *   a push, a shell write).
 */
export type HostCallReplay = "read" | "replay" | "never"

const reads = [
  "mako:view-hints",
  /** A move's answer as a device's Thread store keeps it: asking only reads. */
  "mako:move-answer",
  /** Whether Threads elsewhere may use this device, and the newest of what they did here, as they stand. */
  "mako:device-access",
  /** This device's grants, its key and its pairings as they stand (`DeviceTrustHost.view`). */
  "mako:device-trust",
  "mako:place-version",
  "mako:device-follow",
  /**
   * A client's tabs, conversations and models as they are, opening its first tab if it has none: asked twice, the same
   * answer. A cloud start asks it first, so marked so, its Thread sends it on without waiting for the disk.
   */
  "mako:boot",
  /** Changes nothing Mako keeps: watches and the account's link catch up and the sign-ins refresh, and wakes within ten seconds are one (`watchWake`). */
  "mako:machine-woke",
  /** Warms the MCP listing a launch in that folder reads; nothing else sees it. */
  "mako:launch-prewarm",
  /** The Threads at work here a handoff would take, and the person's choice for sleep, as they stand. */
  "mako:handoff-candidates",
  "mako:handoff-settings",
  /** The conversations held since this Mac went away; reads what `AwayNotes` holds. */
  "mako:handoff-away-held",
  /** This Mac's cloud checkpoints as the account lists them; changes nothing. */
  "mako:cloud-checkpoints",
  "mako:conversation-settings",
  /** Whether agents' commits and pull requests credit Mako; reads what `CommitAttribution` holds. */
  "mako:commit-attribution",
  /** Where keeping this Mac awake stands; reads what `KeepAwake` holds. */
  "mako:keep-awake",
  /** How this device could be woken from another, read from its system; changes nothing. */
  "mako:wake-facts",
  "mako:git-status",
  "mako:git-diff",
  "mako:git-diff-all",
  "mako:git-log",
  "mako:git-commit-files",
  "mako:git-commit-file-diff",
  "mako:git-commit-diff-all",
  "mako:git-changed-since",
  "mako:git-default-branch",
  "mako:git-since-diff",
  "mako:live-turn-changes",
  "mako:live-turn-diff",
  /** A turn's diff of one file in stretches, for another device; reads what `live-turn-diff` reads. */
  "mako:live-turn-hunks",
  "mako:live-turn-writers",
  /** An owner's diff comments as kept (`DiffComments.list`); writes nothing. */
  "mako:diff-comments",
  /** What an undo would do, read from the journal; nothing is written. */
  "mako:live-turn-undo-preview",
  "mako:git-doctor",
  "mako:github-status",
  "mako:pull-request",
  "mako:pull-requests",
  /** Asks GitHub and keeps its answer for 30 seconds; changes nothing GitHub or Mako holds. */
  "mako:pull-request-search",
  /** Asks GitHub's REST API and keeps its answer for 30 seconds; changes nothing GitHub or Mako holds. */
  "mako:issue-search",
  "mako:pull-branches",
  /** Lists of projects' pull requests or issues, conditional GETs kept a minute; changes nothing on GitHub. */
  "mako:project-board",
  "mako:saved-worktree",
  "mako:project-hints",
  "mako:project-link",
  "mako:project-source",
  "mako:peer-workspace",
  /** One pull request a board listed, read when opened; changes nothing on GitHub. */
  "mako:board-pull",
  /** One issue a board listed, read when opened; changes nothing on GitHub. */
  "mako:board-issue",
  "mako:lifecycle-state",
  "mako:installation-state",
  /** Fetches the update source's upstream into its remote-tracking branch and reads the checkout; asked twice, the same answer. */
  "mako:check-update-source",
  "mako:update-state",
  "mako:threads",
  "mako:thread-page",
  "mako:thread-preview",
  "mako:thread-entry",
  /** Reads the bytes one saved entry was read from, by the entry's id; the renderer never names a file. */
  "mako:thread-original",
  /** Lists a session's child agents from the stores and the archive; reads no transcript. */
  "mako:transcript-document",
  "mako:thread-archives",
  "mako:thread-groups",
  "mako:thread-purposes",
  "mako:thread-origin",
  "mako:thread-splits",
  "mako:thread-titles",
  /** The Thread index's searches and where a hit opens: answered from its file and the catalog, changing nothing. */
  "mako:thread-index-search",
  "mako:thread-index-older",
  "mako:thread-index-open",
  "mako:thread-app-marks",
  /** What this device shares with the person's other devices, read for a port tunnel's check. */
  "mako:shared-ports",
  /** Connection-local sampling demand; replaying its generation cannot undo a newer demand. */
  "mako:thread-app-demand",
  /** Connection-local too: whether the window shows, said again whenever it changes and on every new stream. */
  "mako:window-shown",
  "mako:conversation-app-demand",
  /** A window's word that it shows a conversation: said again each minute, and a repeat holds the same look. */
  "mako:thread-watched",
  "mako:conversation-app",
  /** Reads the app's processes and files; what it records of them only moves its own read point forward. */
  "mako:thread-app-probe",
  "mako:thread-app-room",
  "mako:project-app-setup",
  "mako:worktrees",
  "mako:worktree-inventory",
  "mako:worktree-retention",
  "mako:snapshot-budget",
  "mako:thread-scratch",
  /** Measures Mako's folders with `du`; writes nothing. */
  "mako:storage",
  /** Previews what each store could give back, measuring with `du`; removes nothing. */
  "mako:storage-plan",
  "mako:worktree-review",
  "mako:worktree-review-diffs",
  "mako:worktree-branches",
  "mako:project-settings",
  "mako:thread-marks",
  /** Deliberate Apexes, an Apex's plan, its rules as a reader takes them, and the person's own layers: as they are. */
  "mako:apexes",
  "mako:apex-plan-read",
  "mako:apex-between",
  "mako:apex-rules-read",
  /** Which Apex a draft belongs to: one utility-model call, kept ten minutes; it changes nothing. */
  "mako:apex-route",
  /** Which Apex a Thread belongs to and an Apex's latest work elsewhere: a utility-model call a Thread, kept; it moves nothing. */
  "mako:apex-belongs",
  "mako:apex-elsewhere",
  /** A description drafted for a Thread being made an Apex: one utility-model call; it keeps nothing. */
  "mako:apex-describe-draft",
  /** A conversation's next-prompt suggestion: asked once a turn, a repeat answered with the one already made. */
  "mako:live-suggest",
  /** Whether Pause all stands. */
  "mako:pause-all-state",
  /** Routing records and clusters as they are, and a description drafted for one: they keep nothing. */
  "mako:routing-of",
  "mako:routing-clusters",
  "mako:apex-suggestions",
  "mako:routing-cluster-draft",
  "mako:rule-layers",
  "mako:remembered",
  /** `Apexes.recall`: the lessons a Thread reads, found by its query; changes nothing. */
  "mako:memory-recall",
  /** A GitHub owner's avatar, kept on disk once fetched: asking again reaches the same picture. */
  "mako:repo-avatar",
  /** A logo or icon file in a project's folder; reads a few directories, writes nothing. */
  "mako:project-image",
  "mako:worktree-pulls",
  "mako:worktree-summaries",
  "mako:worktree-removal",
  "mako:checkout-heads",
  /** Lists folders under a typed path; writes nothing. */
  "mako:folders-browse",
  /** Answers what the last scan of home found, starting one in the background when it's stale; writes nothing. */
  "mako:folders-found",
  "mako:chat-folders",
  "mako:workspace-moves",
  "mako:workspace-move-hold",
  "mako:workspace-move-outcome",
  "mako:thread-changes",
  "mako:change-usage",
  "mako:resolve-file-references",
  /** Copies a turn's media by its content's hash and keeps the answer by call: asked twice, the same copy and answer. */
  "mako:resolve-turn-media",
  "mako:lost-versions",
  "mako:plan-builds",
  "mako:harness-descriptors",
  "mako:access-choices",
  "mako:preferences",
  /** `AppearanceTool.get`: the palette in effect and those to choose from. */
  "mako:appearance-get",
  "mako:thread-continuation-plan",
  "mako:thread-restore-plan",
  /** Weighs a Thread's harnesses against what the cloud says it runs; changes nothing. */
  "mako:thread-harness-check",
  "mako:unread-records",
  "mako:store-formats",
  "mako:stream-original",
  "mako:thread-continuation-resolve",
  "mako:thread-owner-resolve",
  "mako:list-files",
  "mako:files-folders",
  "mako:files-find",
  "mako:live-files-folders",
  "mako:live-files-find",
  /** A text search changes nothing; a newer one in the same folder stops the last. */
  "mako:files-grep",
  "mako:live-files-grep",
  "mako:read-file",
  "mako:capabilities",
  "mako:live-snapshot",
  "mako:remote-fin",
  /** A Thread's children, a child's report or transcript, and a wait for the next report (`contracts/agent-tools.ts`). */
  "mako:agents-list",
  "mako:agents-read",
  "mako:agents-wait",
  /** How an Apex's work stands (`agents_status`): read from memory, changes nothing. */
  "mako:agents-status",
  /** What a Thread and its Fins spent, as `agents_status` sums it: read from memory, changes nothing. */
  "mako:agents-thread-spend",
  /** What this host offers as a place for Fins, as it stands. */
  "mako:agents-capabilities",
  /** Simulators' setup line as it stands, re-read when asked; changes nothing on this Mac. */
  "mako:simulator-setup",
  /** What the hosts run, who holds each simulator, a page or console read, and a screenshot (`contracts/simulators.ts`). */
  "mako:simulators-list",
  "mako:simulators-read",
  "mako:simulators-shot",
  /** A viewer's next packets of a simulator's screen: a repeat answered with the first answer loses nothing it can't redraw from the next key frame. */
  "mako:simulators-watch",
  "mako:live-context-breakdown",
  /** What the model saw in a turn, read from the harness's record; changes nothing. */
  "mako:model-trace",
  "mako:live-read",
  "mako:live-attach",
  "mako:live-locate",
  "mako:live-state",
  "mako:live-fin",
  "mako:harness-availability",
  /** Answers from the host's readings; a re-read it starts behind the answer is idempotent. */
  "mako:harness-updates",
  "mako:accounts",
  /** Lists the models a pasted key reaches; nothing is kept. */
  "mako:account-check-key",
  /** Answers from memory once a saved sign-in has been read back. */
  "mako:cloud-account",
  /** Answers from memory: where this device listens directly, and what it carries there. */
  "mako:direct-routes",
  "mako:direct-routes-reading",
  /** Reads this Mac's idle time and banner settings; tells the account nothing. */
  "mako:notice-route",
  /**
   * Reads a harness account's limits, cached and shared while one is in flight; a window asks for each account every
   * minute or so, and its lines buried the calls that change something. A refresh its reader makes stays a read.
   */
  "mako:account-usage",
  /** Reads every place's usage from the account; asked twice, read twice. */
  "mako:account-usage-places",
  /** Reads the account's machine time; asked twice, read twice. */
  "mako:cloud-machine-time",
  /** Reads a cloud Thread's machine from the cloud; wakes nothing. */
  "mako:cloud-thread-machine",
  /** A checkout's last recipe refresh and its log, as kept; nothing runs. */
  "mako:checkout-refresh",
  "mako:checkout-refresh-log",
  /** How this device's Sessions stand in the account, as last read. */
  "mako:review-sessions",
  "mako:sync-status",
  /** A page of the account's Thread index; reads the account and changes nothing. */
  "mako:account-thread-index",
  /** How this device's sync goes, from memory. */
  "mako:sync-readings",
  /** Each sync area's last outcome, from memory (`SyncAreas`). */
  "mako:sync-areas",
  /** Reads this device's logs, and the person's paired devices' (`mako:trace-lines`); changes nothing anywhere. */
  "mako:trace",
  "mako:trace-lines",
  /**
   * Reads that windows ask every minute or on every composer change, and that once each left a "call changed
   * something" line: an account's usage and limits and whether it has room, the folder's app, a harness's models and
   * tuning, an avatar, a Thread's file. None writes anything Mako keeps (`docs/tracing.md`).
   */
  "mako:account-usage",
  "mako:account-cooldowns",
  "mako:agents-account-room",
  "mako:thread-app",
  "mako:harness-profiles",
  "mako:harness-tuning",
  "mako:user-avatar",
  "mako:read-live-file",
  /** Mako's processes from `ps`, and its file watching from memory. */
  "mako:mako-footprint",
  /** A conversation's turn media, judged by its records: asked twice, the same answers. */
  "mako:live-turn-media",
  /** A prompt's versions, from the host's fork index: asked twice, the same answer. */
  "mako:live-prompt-versions",
  /** fseventsd's health from memory; the restart is never repeated by a client (`mako:file-events-restart`). */
  "mako:file-events-service",
  /** The servers that need sign-in, from memory. */
  "mako:mcp-sign-ins",
  /** The saved conversations this host couldn't open, from memory. */
  "mako:unopened-conversations",
  /** The continues in the cloud this Mac pressed or its list says, from memory. */
  "mako:continue-readings",
  /** Asks the account what a continue would take now; asked twice, it's asked twice. */
  "mako:thread-continue-offer",
  /** Turning the cloud on, read from what owns each step; keeps only when each was first seen done. */
  "mako:cloud-turn-on",
  /** Asks the cloud again what the account has: a repeat asks the same. */
  "mako:cloud-turn-on-check",
  /** May refresh the connection token, which another caller would have refreshed the same way. */
  "mako:cloud-devices",
  "mako:cloud-history",
  "mako:cloud-browser-sessions",
  /** The account's shared Threads as it lists them. */
  "mako:shares",
  /** This Mac's machine setups, from memory. */
  "mako:machine-setups",
  "mako:machine-slot-has",
  "mako:machine-slot-list",
  "mako:machine-slot-status",
  "mako:machine-slots-setting",
  /** Reads every harness's sign-in and sends what changed; a repeat finds nothing changed. */
  "mako:cloud-sign-ins",
  /** A project's carried files and where each stands in the cloud, read, never sent. */
  "mako:cloud-carried-files",
  /** The person's own instruction files and their word on sending them to cloud machines, read, never sent. */
  "mako:cloud-global-instructions",
  "mako:project-variables",
  /** A project's Setup: what each place reads of itself and what the broker grants, read, never changed. */
  "mako:setup",
  /** A project's setup in Settings › Projects & Git › Environment, and one cloud build's log: read, never changed. */
  "mako:environment-setup",
  "mako:environment-setup-log",
  /** Who the account's own GitHub token belongs to, read from the cloud; never the token. */
  "mako:github-token",
  /** The account's cloud access as the account keeps it: roles and identities, never a credential. */
  "mako:cloud-access",
  /** The account's API keys as the account lists them: names, scopes and last use, never a secret. */
  "mako:api-keys",
  /** Signs in to a cloud once with a one-off token the account mints, and throws the credentials away: a repeat tests again. */
  "mako:cloud-access-test",
  /** Who the account's cloud commits and pull requests are authored as, read from the cloud. */
  "mako:github-authorship",
  /** Who the account's cloud Threads are on GitHub, read from the cloud. */
  "mako:github-account",
  /** How a Connect GitHub stands: the account asks GitHub no more often than it said, however often this is asked. */
  "mako:github-device-poll",
  /** Whether a cloud machine could clone a repository, read from the cloud; never a token. */
  "mako:github-access",
  /** What a cloud start of a folder starts from and leaves here: Git read locally, access read from the cloud. */
  "mako:cloud-start-plan",
  /** What another device would clone of a folder: its repositories' folders and remotes, read with Git; changes nothing. */
  "mako:folder-source",
  /** Folders' project identities, read from their Git files; changes nothing. */
  "mako:project-identities",
  /** A device's harnesses as held there, read there or relayed to it; changes nothing. */
  "mako:place-harnesses",
  "mako:device-harnesses",
  /** The devices this Mac set up over SSH, as its record says. */
  "mako:machine-setup-known",
  /** Whether a device reaches a remote, by a look at it (`git ls-remote`); clones nothing. */
  "mako:place-reach",
  /** What a move to another device would meet, read from this host and that device; changes nothing. */
  "mako:thread-move-check",
  /** Waits on a sign-in the host finishes by itself, whoever is waiting. */
  "mako:account-login-wait",
  "mako:place-sign-in-wait",
  "mako:device-sign-in-wait",
  "mako:native-authoring-catalog",
  "mako:native-authoring-view",
  /** Reads the files a change would touch and writes nothing. */
  "mako:native-authoring-preview",
  "mako:provider-connections",
  "mako:list-models",
  "mako:list-plugins",
  "mako:usage",
  "mako:crashes",
  "mako:crashes-dir",
  "mako:host-log-path",
  "mako:provider-residency",
  "mako:agents-diagnostics",
  "mako:native-routing",
  "mako:daemon-status",
  "mako:session-reader-history",
  "mako:daemon-login",
  "mako:utility-model-settings",
  /** Read from one small file; never a key. */
  "mako:model-connections",
  /** Asks Ollama's and LM Studio's usual ports on this Mac what they have loaded. */
  "mako:model-connection-local",
  "mako:harness-order-saved",
  /** Reads Settings › Models and what the person used on each harness from one small file. */
  "mako:fin-defaults",
  "mako:integrations",
  "mako:skills-discover",
  "mako:skills-resolve",
  /** Settings › Rules & skills: Mako's backups as kept, read from their folders. */
  "mako:backups",
  /** Automations (`contracts/automations.ts`): reads of the project's file and this Mac's records. */
  "mako:automations-read",
  "mako:config-proposal",
  "mako:automations-runs",
  "mako:automations-draft",
  "mako:automations-templates",
  "mako:automations-run-of",
  /** A cloud machine's host's proposals its person's Mac takes, as they stand. */
  "mako:automations-forwarded",
  "mako:external-editors",
  "mako:default-commit-prompt",
  "mako:native-requests",
  "mako:browser-control-status",
  "mako:element-pick-targets",
  "mako:element-pick-source",
  "mako:element-pick-check",
  /** A finished pick stays readable for a minute. */
  "mako:element-pick-wait",
  "mako:computer-permissions",
  "mako:computer-driver",
  /** The driver broker's readout: who is connected and what they are doing. */
  "mako:computer-driver-connections",
  "mako:telemetry",
] as const

/**
 * Each entry names the id the host settles the call by, or why a repeat is
 * harmless. Add a channel here only after reading its handler: the host must
 * return the first acceptance for a repeated id and refuse a repeated id whose
 * content differs.
 */
const replays = [
  /** A conversation has one live share: shared again, the account answers with the same link. */
  "mako:share-thread",
  /** A stopped share stays stopped: stopped again, the account answers with it as it is. */
  "mako:share-stop",
  /** Sets who may open a share to what it names: set again, the same. */
  "mako:share-change",
  /** A revoked key stays revoked: revoked again, the account no longer has it, which the host takes as done. Making one is never replayed. */
  "mako:api-key-revoke",
  /** Copies what earlier turns made by their content's hash: the account keeps one copy however often it's sent. */
  "mako:live-keep-made",
  /** `DiffComments.write`: settled by the ids the change names; an add of a kept id or a resolve of a resolved comment changes nothing. */
  "mako:diff-comment-write",
  /** `ProjectFolders.clone`: the window's clone id; a repeat with other details is refused, and one after the clone ended finds the checkout. */
  "mako:project-clone",
  /** Stops the same clone; a clone already over is left as it ended. */
  "mako:project-clone-cancel",
  /** `ProjectSettingsStore.save`: replaces the project's settings with the same ones. */
  "mako:project-settings-save",
  /** `PreferenceStore.file`: writes the file only when there's none, which a repeat finds there. */
  "mako:preferences-file",
  /** Replaces the same retirement settings; never removes a checkout in this call. */
  "mako:worktree-retention-set",
  /** `restoreRetired`: makes the worktree once; a repeat finds it there and answers with nothing to do. */
  "mako:worktree-bring-back",
  /** Replaces the same scratch settings; preview does not remove anything. */
  "mako:snapshot-budget-set",
  "mako:thread-scratch-set",
  /** Snoozes fseventsd's notice until the day ends: a repeat sets the same snooze. */
  "mako:file-events-dismiss",
  /** `MakoStorage.free`: a pass asked for while one runs is that pass, and a second finds nothing more to free. */
  "mako:storage-free",
  /** Sets the same low-disk switch. */
  "mako:storage-budget-set",
  /** Only the outbox can start another preparation after a disconnect. A cancelled row must stay removed. */
  "mako:cancel-prompt-files",
  /** A verified range is written once and a completed upload never admits a prompt. */
  "mako:prompt-upload",
  /** `LiveConversations.submit`: the request id; content is fingerprinted. */
  "mako:live-prompt",
  "mako:live-continue",
  /** `LiveConversations.holdUntil`, through `submit`: the request id; the repeated words are the failed request's. */
  "mako:live-hold-until",
  /** `LiveFolderHolds.remake` and `choose`: a worktree made again is there for a repeat, which finds nothing waiting. */
  "mako:live-folder-remake",
  "mako:live-folder-choose",
  /** `LiveConversations.continueWithHistory`: the refused request names its copy and switch; a repeat finds them made. */
  "mako:live-continue-with-history",
  /** `LiveConversations.start`: the conversation id; a second start returns the session. */
  "mako:live-start",
  /** `LiveTransfers.accept`: the transfer id; content is fingerprinted. */
  "mako:live-transfer",
  /**
   * `LiveConversations.permission`: the approval's or question's id. An approval keeps one answer by its digest, and a
   * repeat of that answer is taken as the first was; a question's answer goes as the request of the question's id. A
   * host that restarted refuses an approval it didn't raise, so a repeat never answers one twice. The carried
   * operation answers a repeat while the first still runs. So a watcher's answer given while its link is down goes
   * once the link is back, never twice.
   */
  "mako:live-permission",
  /** `LiveActions.submit`: the action id. */
  "mako:live-action",
  /**
   * The message's or steer's own id, on the one host process the first went to (`live-resend.ts`): any other refuses
   * it unread, so a repeat that reaches a restored or restarted owner applies nothing.
   */
  "mako:live-resend",
  "mako:live-steer-queued",
  /** `LiveConversations.fork`: the fork id and source point. */
  "mako:live-fork",
  /** `LiveConversations.mergeFork`: the merge id. */
  "mako:live-merge-fork",
  /** `LiveConversations.capture`: the conversation id owns one source path. */
  "mako:live-capture",
  /** `NativeRequests.submit`: the request id; content is fingerprinted. */
  "mako:native-submit",
  /** Writes the same definition, the same switch, or the same deletion again: the end state a repeat reaches is the first's. */
  "mako:automations-save",
  "mako:automations-delete",
  "mako:automations-enabled",
  "mako:automations-elsewhere",
  /** Run now is settled by the caller's key: a repeat is the same occurrence, so the same run and Thread. */
  "mako:automations-run-now",
  /** A waiting occurrence is claimed once: a repeat finds it running, and answers with its run. */
  "mako:automations-run-waiting",
  /** A decided proposal answers as it was decided. */
  "mako:automations-decide",
  /** A settled forwarded proposal answers as it was settled. */
  "mako:automations-forward-settle",
  /** `LiveConversations.start` under the run's conversation id: a second start returns the session. */
  "mako:automations-cloud-start",
  /** `ApiRunStarts`: the conversation id; a repeat answers the run that started. */
  "mako:api-run-start",
  /** `ApiRunStarts.continue`: the turn's request id. */
  "mako:api-run-continue",
  /** A spawn, a link, a report, a message and an answer are settled by the caller's key; stopping a stopped child stops nothing. */
  "mako:agents-start",
  "mako:agents-move",
  "mako:agents-link",
  "mako:agents-report",
  "mako:agents-send",
  "mako:agents-answer",
  "mako:agents-settle",
  "mako:agents-stop",
  /** A start for an Apex on another device is settled by its op: a repeat answers the same Fin. */
  "mako:agents-place",
  /** A placed Fin's notice is kept once by its report's ID: a repeat is heard as the same one. */
  "mako:agents-notice",
  /** A message from another host's Apex is kept once by its ID: a repeat is heard as `deduped`. */
  "mako:apex-mail",
  /** A relayed operation is the operation it carries, settled by that operation's own key. */
  "mako:apex-fin-call",
  /** A relayed cloud operation is the operation it carries: a start settled by its op, the rest by their own keys. */
  "mako:apex-cloud-fin-call",
  /** A stop of a placed start is kept by the start's op: a repeat stops nothing more and answers the same. */
  "mako:agents-cancel",
  /** The moved message's id names the one it becomes; a message already moved is withdrawn once. */
  "mako:agents-redirect",
  // A Fin's owner may have changed since a lost reply. Never replay agents-direct or agents-respond.
  /** A task sent back goes under a key made from the handoff it answers: a repeat answers the first send. */
  "mako:apex-send-back",
  /** A move is settled by its id: a repeat is the same move. */
  "mako:agents-continue-next",
  /** A move is settled by its id: a repeat is the same move. */
  "mako:agents-continue-at",
  /** A wait's new time is settled by its press's id, and setting the same time again changes nothing. */
  "mako:agents-wait-until",
  /** A switch is settled by its id: a repeat is the same move, and one already there moves nothing. */
  "mako:agents-switch-account",
  /** The way back is one move named by its reset: once back, a repeat finds nothing to do. */
  "mako:agents-go-back",
  /** Stop waiting names the wait: one that already ended, or a newer one, is left as it is. */
  "mako:live-wait-stop",
  /** Closing a closed conversation is a no-op. */
  "mako:live-close",
  /** Waking a conversation that is awake or already waking does nothing more. */
  "mako:live-prewarm",
  /** Making a cloud Thread ahead that is already made touches it again: one per folder's repository. */
  "mako:cloud-prepare",
  /** Offered once per account on this Mac: a repeat finds it offered. */
  "mako:cloud-offer-projects",
  /** Asking again for the bases that failed: a base asked for twice is one base. */
  "mako:cloud-turn-on-retry-bases",
  /** A move is settled by its id: a repeat joins the move running, or answers how it went. */
  "mako:thread-move",
  /** A continue is settled by its op ID, here and in the account: a repeat joins the press running, or carries it on there. */
  "mako:thread-continue",
  /** A return is settled by its id: a repeat joins the return running, or answers how it went. */
  "mako:thread-return",
  /** `ThreadMoveTool.move`: the move is named by the caller's key, so a repeat joins it or answers how it went. */
  "mako:threads-move",
  /** `ThreadActTool.act`: named by the caller's key, as Rename and Archive are by their operation. */
  "mako:threads-act",
  /** `SettingsTool.call`: a read, or a setting set to a value; asked twice, the same end state. */
  "mako:settings-act",
  /** `AppearanceTool.set`: a palette set to the one named; asked twice, the same end state. */
  "mako:appearance-set",
  /** `HarnessTool.act`: a repeat under its key gets the first outcome (`OnceByKey`), and after a restart an install under way refuses a second and one done is the same end state. */
  "mako:harnesses-act",
  /** An add while its machine's setup runs answers that setup; a later one goes on from what's installed. */
  "mako:machines-act",
  "mako:machine-setup-start",
  "mako:machine-setup-stop",
  /** A machine set up again: a setup under way of the same machine is answered rather than another started. */
  "mako:machine-setup-again",
  /** Asked again, the update installs once as it did: the lifecycle's wait is one. */
  "mako:place-update",
  "mako:device-update",
  /** `DeviceSlots.take`: the agent's sha256; one kept is kept as it is. */
  "mako:machine-slot-take",
  /** `DeviceSlots.open`: the gateway's machine and generation; a repeat answers the slot opened for them. */
  "mako:machine-slot-open",
  /** Setting the choice to what it is changes nothing. */
  "mako:machine-slots-set",
  "mako:device-threads-set",
  "mako:device-api-runs-set",
  /** The person's switch for Threads elsewhere set to what it is changes nothing. */
  "mako:device-access-set",
  /** Pausing a paused slot, resuming a running one and closing a closed one change nothing. */
  "mako:machine-slot-pause",
  "mako:machine-slot-resume",
  "mako:machine-slot-close",
  /** `AgentAskGate.answer`: the ask's id; an answered ask ignores a repeat. */
  "mako:agent-ask-answer",
  /** Whether a machine has its folder for a move only reads. */
  "mako:move-ready",
  /** A checkout found, or cloned once by remote (`PlacedCheckouts`): a repeat finds the clone the first made. */
  "mako:place-checkout",
  /** A move staged again stages the same, or what the device sent since: nothing of it is the machine's own yet. */
  "mako:move-stage",
  /** A move's arrival on a machine is marked by its id: a repeat answers what it did without doing it again. */
  "mako:move-arrive",
  /** A Thread's departure for its device: a repeat finds it released, sends the same checkpoint by its hash, and only what's new of the records. */
  "mako:move-depart",
  /** Following a Thread's checkout on its machine only reads it, sending each checkpoint by its hash. */
  "mako:move-follow",
  /** A Thread staying on its machine after a departure: a repeat finds it there and changes nothing. */
  "mako:move-stay",
  /** A device's hand-over to another, kept by its move: posted again, the first stands. */
  "mako:move-hand-over",
  /** A device's refusal of a move from another: refused once, then the answer that stands. */
  "mako:move-refuse",
  /** Cancelling a sign-in that has ended cancels nothing. */
  "mako:account-login-cancel",
  /** Cancelling a Mako sign-in that has ended cancels nothing. */
  "mako:cloud-sign-in-cancel",
  /** Cancelling a GitHub sign-in that has ended cancels nothing. */
  "mako:github-sign-in-cancel",
  /** Signing out a Mac that is signed out is a no-op. */
  "mako:cloud-sign-out",
  /** Sharing, or not, a second time is the same choice. */
  "mako:cloud-sign-ins-share",
  /** Taking the account's sign-in a second time finds it taken. */
  "mako:cloud-sign-ins-take",
  /** Taking a sign-in back from a device a second time finds it gone. */
  "mako:cloud-sign-in-take-back",
  /** The same word for a project twice is one: a sync after sends only what changed, by its hash. */
  "mako:cloud-carried-files-decide",
  /** Keeping a file on this Mac, or copying it again, a second time is the same end state. */
  "mako:cloud-carried-files-keep",
  /** The same word on the person's instruction files twice is one. */
  "mako:cloud-global-instructions-decide",
  /** Asking for the snapshot to be made again while one is made is the same build. */
  "mako:environment-setup-rebuild",
  /** Connecting GitHub again with the same sign-in links the same GitHub user; a flow cancelled twice is gone. */
  "mako:github-connect",
  "mako:github-device-cancel",
  /** The same token saved twice is kept once; removing it twice leaves it off. */
  "mako:github-token-save",
  "mako:github-token-remove",
  /** A connection is changed by its ID: saving the same twice is one, removing it twice leaves none. Connecting makes a new one, so it's never replayed. */
  "mako:cloud-access-save",
  "mako:cloud-access-remove",
  /** Choosing who cloud commits are authored as a second time is the same choice. */
  "mako:github-authorship-save",
  /** Setting the mode a session already has is a no-op. */
  "mako:live-mode",
  /** The ledger keeps one mode per thread; the same write twice is one write. */
  "mako:thread-remember-mode",
  /** `ThreadStore.createSession`: the operation id is receipted; a repeat returns the first Session. */
  "mako:thread-create-session",
  /** Each Thread's move is named by the handoff's id: a repeat joins the moves it began, or answers how they went. */
  "mako:handoff",
  /** Setting the same choice again leaves the same choice. */
  "mako:handoff-settings-set",
  /** Setting the same choices again leaves the same choices. */
  "mako:handoff-settings-change",
  /** Sessions let go once are let go: a repeat lets go of none. */
  "mako:handoff-run-here",
  /** A record deleted once is gone: a repeat deletes nothing more. */
  "mako:cloud-checkpoints-delete",
  /** The same settings saved twice are one choice. */
  "mako:conversation-settings-set",
  /** The same choice saved twice is one choice. */
  "mako:commit-attribution-set",
  /** The same choice saved twice is one choice. */
  "mako:keep-awake-set",
  /** A magic packet sent again is the same wake; a hold asked again holds to the same end, or a little later. */
  "mako:wake-send",
  "mako:wake-device",
  "mako:wake-hold",
  /** Keeping a cloud Thread's machine awake until the same time, asked twice, keeps it until then. */
  "mako:cloud-keep-awake",
  /** A cloud Thread's Desktop switch set the same way twice is set once. */
  "mako:cloud-desktop",
  /** `LiveAutoContinue.continueNow`: the request id is the continuation's; a repeat finds it and changes nothing. */
  "mako:live-continue-turn",
  /** `ThreadStore.renameThread` and `clearThreadTitle`: the operation id is receipted. */
  "mako:thread-rename",
  /** `ThreadStore.markThread`: the operation id is receipted. */
  "mako:thread-mark",
  /** A new Apex settles by its client key; the rest of an Apex's changes reach the same end state when repeated. */
  "mako:apex-create",
  "mako:apex-promote",
  "mako:apex-update",
  "mako:apex-describe-use",
  "mako:apex-describe-dismiss",
  /** Pause all again pauses nothing new; Resume again finds nothing it paused; a Fin put first stays first. */
  "mako:pause-all",
  "mako:pause-all-resume",
  "mako:agents-first",
  /** Cancelling a landing twice finds it stopped the second time and changes nothing. */
  "mako:agents-land-cancel",
  /** A routed send is kept by its key; a move to where the task is already changes nothing; a mute sets its time. */
  "mako:routing-sent",
  "mako:routing-move",
  "mako:routing-mute",
  "mako:apex-suggestion-quiet",
  "mako:apex-demote",
  "mako:apex-gather",
  /** Remove from Apex twice finds no edge the second time and changes nothing. */
  "mako:apex-release",
  /** Filing a Thread under an Apex twice keeps the one edge; taking it out twice finds none; a dismissal sets its mark. */
  "mako:apex-file",
  "mako:apex-unfile",
  "mako:apex-belongs-dismiss",
  "mako:apex-seen",
  "mako:apex-plan-save",
  "mako:apex-plan-check",
  "mako:apex-plan-answer",
  "mako:apex-rule-save",
  "mako:memory-forget",
  /** `Apexes.putMemory`: the whole lesson by its id, so putting it twice keeps it once. */
  "mako:memory-put",
  "mako:apex-act",
  "mako:memory-save",
  /** `SkillTool.act`: a change beyond the Thread is a proposal settled by the caller's key; its own skill reaches the same end state. */
  "mako:skill-act",
  /** `HookTool.act`: a change is a proposal settled by the caller's key, or applied against the revision it previewed. */
  "mako:hook-act",
  /** `McpTool.act`: a change beyond the Thread is a proposal settled by the caller's key; the Thread's own reaches the same end state. */
  "mako:mcp-act",
  /** A value written again is the same value kept. */
  "mako:mcp-secret-provide",
  /** A decided proposal answers as it was decided. */
  "mako:config-proposal-decide",
  /** Importing names only fills Threads that have none, so a repeat changes nothing. */
  "mako:thread-titles-import",
  /** Choosing a task's model a second time is the same choice. */
  "mako:utility-choice",
  /** `Telemetry.choose`: the same choice saved twice is one choice. */
  "mako:telemetry-choose",
  /** `ThreadWorktreeService.want`: stamps the project wanted and tops its spares up to a fixed count. */
  "mako:worktree-want",
  /** `ThreadWorktreeService.skip`: a start already skipped, or past its worktree, ignores a repeat. */
  "mako:worktree-skip",
  /** `WorktreeStarts.point`: at most a fetch of the upstream, which a repeat within a minute skips. */
  "mako:worktree-start-point",
  /** `WorkspaceMoves.answer`: the request id; an answered request ignores a repeat. */
  "mako:workspace-move-answer",
  /** Forgetting a project that isn't remembered is a no-op. */
  "mako:workspace-move-forget",
  /** `WorkspaceMoves.bring`: sets the request's choice; the same choice again changes nothing. */
  "mako:workspace-move-bring",
  /** `ThreadWorktreeService.bringStayed`: a move whose changes were brought answers the same again. */
  "mako:workspace-move-bring-stayed",
  /** `ThreadWorktreeService.putBack`: a file put back leaves the move's plan, so putting it back again writes nothing. */
  "mako:workspace-move-put-back",
  /** `Attribution.restore`: writes one kept version; writing it again leaves the same file. */
  "mako:restore-version",
  /** `Attribution.chooseFile`: one row a Thread's spelling; the same pick again writes the same row. */
  "mako:choose-file-reference",
  /** `AccessChoiceStore.choose`: the same choice again changes nothing. */
  "mako:access-choose",
  /** `AccessChoiceStore.adopt`: takes only where no choice is made, so a repeat takes nothing. */
  "mako:access-adopt",
  /** `RecipeApprovals.approve`: approving the same text again leaves it approved. */
  "mako:recipe-approve",
  /** `PlanBuilds.record`: keyed by plan id, and a build no newer than the recorded one changes nothing. */
  "mako:plan-build-record",
  /** `PlanBuilds.claim`: the claim id; a repeat gets the first answer. */
  "mako:plan-build-claim",
  /** `PlanBuilds.release`: the claim id; a released claim releases nothing. */
  "mako:plan-build-release",
  /** Starting again with the same id returns the original pick. */
  "mako:element-pick-start",
  /** Ended picks ignore cancellation. */
  "mako:element-pick-cancel",
  /** `Simulators.open`: the Thread that holds it opens it again; a booted simulator boots as it is. */
  "mako:simulators-open",
  /** `Simulators.record`: a recording started or stopped already answers as it stands. */
  "mako:simulators-record",
  /** `Simulators.release`: a released simulator releases nothing. */
  "mako:simulators-release",
] as const

export const readOnlyHostCalls: ReadonlySet<string> = new Set<string>(reads)
export const replayableHostCalls: ReadonlySet<string> = new Set<string>(replays)

/** The outbox follows these writes by receipt. Even a repeat under the original ID may reach a restored
 * owner that no longer has the first receipt. Only a known refusal permits a second dispatch, or, for a message or
 * steer, the host process the first went to taking it again by its id (`mako:live-resend`, `live-resend.ts`). */
export const receiptOnlyOnLoss = new Set(["mako:move-hand-over", "mako:live-prompt", "mako:live-continue-turn", "mako:live-continue", "mako:live-action", "mako:live-start", "mako:live-transfer", "mako:live-edit-queued"])

export function hostCallReplay(channel: string): HostCallReplay {
  if (readOnlyHostCalls.has(channel)) return "read"
  if (replayableHostCalls.has(channel)) return "replay"
  return "never"
}

/**
 * Calls a Thread's runtime needn't be woken for: where it's asleep (a cloud Thread's paused machine), the gateway
 * takes the call at once and delivers it when the runtime next wakes. Only a call whose answer nobody waits on and
 * whose repeat is harmless: closing a conversation that is already quiet.
 */
export const deferredWhenAsleep: ReadonlySet<string> = new Set<string>(["mako:live-close"])

/** How long a client waits for the host to come back before it gives a dropped call up. */
export const HOST_CALL_REPLAY_WAIT_MS = 20_000
