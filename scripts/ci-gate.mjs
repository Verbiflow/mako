// CI starts this with Node directly, past the .npmrc that loads the guard into what npm starts: it seals itself first.
import "./lib/harness-launch-guard.mjs?seal-only"
import { sealSummary } from "./lib/harness-seal.mjs"
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { appendFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { softwareGlElectron } from "./lib/electron-software-gl.mjs"
import { runSuite } from "./lib/run-suite.mjs"

/**
 * The pull request gate's tests on Linux, in shards of about equal time: each shard runs its share however the last
 * went, so one run names every failure, each once, with no second try. A step's seconds are its median over CI's
 * runs of 2026-11-12, which sizes the shards; a step added without one counts as `DEFAULT_SECONDS` until it's
 * measured (`--plan` prints the shards). What a step checks is said where it's listed.
 *
 *   node scripts/ci-gate.mjs <shard> <shards>     what CI runs, shards counted from 1
 *   node scripts/ci-gate.mjs --plan <shards>      each shard's steps and estimated seconds
 *   node scripts/ci-gate.mjs --needs <shard> <shards>   what the shard installs first (`NEEDS`), for CI's cache
 *   --mac, before either, takes `MAC_STEPS` instead
 */

/** [seconds, command] */
export const STEPS = [
  // What an agent's desk browser holds a profile host up for, and for how long (DeskBrowser.busy).
  [2, "tsx scripts/test-desk-browser-hold.ts"],
  // A new desk build lets go of the last builds' compiled code once, on its first start (electron/desk-code-cache.ts).
  [1, "tsx scripts/test-desk-code-cache.ts"],
  // Worktree trash claims across hosts sharing it, and an orphan's repository pruned (worktree-spares).
  [3, "tsx scripts/test-trash-claims.ts"],
  // The protocol's conformance suite, every host call over the socket and the gateway, the host as a cloud machine's runtime and the way back from the cloud.
  [8, "node scripts/generate-host-inputs.mjs --check"],
  // The seal's declarations (scripts/lib/harness-seal.json) match each harness's runs-as.ts.
  [1, "tsx --tsconfig tsconfig.scripts.json scripts/generate-harness-seal.ts --check"],
  [21, "npm run test:protocol"],
  [1, "npx tsx scripts/test-host-liveness.ts"],
  // A host without the desktop app holds none of browser and computer use until its first use (create-host's control domain).
  [20, "node scripts/test-control-on-demand.mjs"],
  // A host with no window and no project keeps no helper process (no watcher child watching, probing or reading history, no Git helper) and starts no process.
  [150, "node scripts/test-idle-helpers.mjs"],
  // What a headless host costs before anyone uses it: what this change added to the JavaScript its start loads, its
  // spawn to /health and the timers its idle loop runs, each within its budget (bench-host-headless.mjs measures them).
  [60, "node scripts/check-host-headless.mjs"],
  // How that check judges one change's growth: 150 KB fails, 149 passes, and many small ones never add up to a failure.
  [1, "node scripts/test-start-growth.mjs"],
  // How that check counts idle timers, on the windows CI measured: by source, the loop's watch as time worked.
  [1, "node scripts/test-idle-timers.mjs"],
  // A stop removes the host's socket and its own empty runtime folder, never a folder its socket was named in.
  [35, "node scripts/test-host-socket-folder.mjs"],
  // A harness none of whose processes runs is answered from the processes' names, read from /proc or by one `ps` on a Mac.
  [1, "tsx scripts/test-probe-names.ts"],
  // The scorecard's link to its devices: an ended device refuses asks, a port that never says its run is given up on
  // without a word to it, a device takes only its own run's driver, and time it spent stopped isn't silence.
  [4, "tsx scripts/test-scorecard-peer.ts"],
  // The scorecard's sweep of a remote computer takes only what an ended run of its own provably made.
  [1, "tsx scripts/test-scorecard-sweep.ts"],
  // How the scorecard runs a command on another computer: its answer whole, ended at its deadline, and a program that
  // can't be started never signals the scorecard's own process group.
  [2, "tsx scripts/test-scorecard-command.ts"],
  // The scorecard's tunnels end with their driver, SIGKILLed too, and a port taken on the remote computer says so.
  [3, "tsx scripts/test-scorecard-tunnel.ts"],
  // Agents' processes get the person's login shell's PATH, read from a real zsh and bash in a home of their own, a hung profile ended at its bound.
  [3, "npm run test:login-path"],
  // An agent's `computer` server answers its handshake and tools/list from a manifest, byte for byte as Local Control's server does.
  [2, "npm run -s test:computer-manifest"],
  // A window opening and `/` typed in its composer ask the host nothing that is a use of browser and computer use.
  [2, "npm run -s test:control-unasked"],
  [19, "npx tsx scripts/test-host-lifecycle.ts"],
  [4, "npx tsx scripts/test-host-lock.ts holder-readiness"],
  [0, "npm run test:loop-profile"],
  [34, "npm run test:machine-runtime"],
  [6, "npx tsx scripts/test-cloud-sign-ins.ts"],
  [1, "npx tsx scripts/test-published-files.ts"],
  [17, "npm run test:harness-conformance"],
  [20, "npm run test:device-join"],
  [56, "npm run test:cloud-conversations"],
  // The account's history inventory: published after every restart, logged each time, and read back as display copies.
  [2, "npm run test:cloud-history"],
  // A paired desktop reading another's history: the reading window and its scheduler, backlogs, depth, retained pages,
  // progress under contention and the owner's log of each read (written with their features, run by nothing until now).
  [100, "npm run -s test:peer-reading"],
  // Projects set up on a paired desktop: the synced project, its worktree base, copies and recent projects, and the
  // answers an owner's refusal gets.
  [60, "npm run -s test:synced-projects"],
  // Fins opened and routed across devices: the router, its open, coordination, history roster, dispatch origin, intake,
  // structured replies and who owns a wake.
  [50, "npm run -s test:remote-fins"],
  // Reviewing a session's turns: its load, a legacy session, prompt versions and a handoff's transcript.
  [18, "npm run -s test:session-review"],
  [1, "npx tsx scripts/test-owned-files.ts"],
  [13, "npx tsx scripts/test-cloud-returns.ts"],
  [1, "npm run test:keep-awake"],
  [1, "npm run test:device-follow"],
  [1, "npm run test:device-wake"],
  // The sync scorecard's rail open: its listing wait, its read's failures, its clock and its wait on the owner knowing it's watched.
  [1, "npm run -s test:scorecard-rail-open"],
  [4, "npm run test:flush-costs"],
  [4, "npx tsx --tsconfig tsconfig.scripts.json scripts/test-host-boundaries.ts"],
  [6, "npm run test:journal-writer"],
  // The renderer's and the live state's own suites, in Node without a window, and the web client's build.
  [4, "npm run build -w @mako/web-client"],
  // What the desk loads before it draws and before its first paint: no Office viewer, each within its byte budget
  // (builds the renderer in memory).
  [15, "node scripts/check-desk-start-set.mjs"],
  // Drawing on a picture before it's sent: which marks are kept, undo and redo, and the picture flattened at its own size.
  [1, "npm run -s test:image-marks"],
  // The composer's own undo and redo: typing in word steps, a paste or a chip one step, a composition one step, bounded.
  [1, "npm run -s test:draft-history"],
  // Open project: what's typed, paths, clones and the host's side; the rows each query lists and what choosing one
  // does, a clone opening or cancelled, a draft moving with its project, a dropped folder, the empty rail's first run.
  [3, "npm run -s test:open-project"],
  // Search from the keyboard: the first match selected, ↑/↓ past headers, Enter and ⌘Enter, Escape, keys left alone.
  [1, "npm run -s test:search-keys"],
  [8, "npm run test:transcript"],
  [3, "npm run test:transcript-events"],
  // The stage and composer: layout, the file tree, test files, Git's next step, opening a Thread, composer settings and
  // capabilities, model readings, session identity and the window's preferences.
  [12, "npm run test:stage"],
  // The highlight pool's workers: an abandoned render's end after the idle wait, a held view's stay, the last view's leaving ends them.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-idle-pool.ts"],
  // Changes turn by turn: "Turn 3 of 7" among the turns that changed files here, steps stopping at either end, tests folded.
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-review-turns.ts"],
  // A project's carried files in Settings and a Thread's first move: what goes, where each stands, the question asked once.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-carried-files-words.ts"],
  // Every event case on the transcript fixture page, drawn without a window: no boilerplate, a continued turn reads as
  // one, a time wherever a prompt would stand, and each line with more to read opens onto it without the provider's sentence.
  [2, "esbuild scripts/test-event-cases.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --splitting --outdir=node_modules/.tmp/event-cases --out-extension:.js=.mjs --log-level=warning && node --max-old-space-size=256 node_modules/.tmp/event-cases/test-event-cases.mjs"],
  // Sending while a conversation opens: the send button's words, Enter quiet while it loads, one failed-read notice with
  // Retry, a failed refresh keeping its send, a window-routed send waiting for the read.
  [2, "esbuild scripts/test-opening-send.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --log-level=warning --outfile=node_modules/.tmp/test-opening-send.mjs && node node_modules/.tmp/test-opening-send.mjs"],
  // A reload, a raw one included, comes back on the conversation the window showed; New stays New.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-reload-selection.ts"],
  // Settings › Rules & skills's rows: what each is, where it goes back to under ~, and when.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-history-words.ts"],
  // What `show` showed under one name: each card's version, and the earlier ones' link to the newest.
  [2, "esbuild scripts/test-shown-versions.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --splitting --outdir=node_modules/.tmp/shown-versions --out-extension:.js=.mjs --log-level=warning && node --max-old-space-size=256 node_modules/.tmp/shown-versions/test-shown-versions.mjs"],
  // A sent text file and picture draw once each in the person's bubble: the file as its chip, the picture as chip and picture.
  [2, "esbuild scripts/test-sent-attachments.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --splitting --outdir=node_modules/.tmp/sent-attachments --out-extension:.js=.mjs --log-level=warning && node --max-old-space-size=256 node_modules/.tmp/sent-attachments/test-sent-attachments.mjs"],
  [0, "npm run test:fin-words"],
  // An Apex under a 30-Fin storm and a Fin's backlog, each held to its targets; timed, so it runs alone (`ALONE`).
  [65, "npm run test:comms-storm"],
  [2, "npm run test:setup"],
  [1, "npm run test:fin-row-time"],
  [0, "npm run test:steer-notices"],
  [1, "npm run test:fin-decisions"],
  // What a Fin started from another is told of it, and which one a start goes on from.
  [2, "npm run test:fin-handoff"],
  // An Apex's rail row: its ring and words, its folded ask, its open Fins needs-you first and six at most, the phone's
  // hung Fins with a placed one once, and folder paging.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-apex-row-fins.ts"],
  // A Fin opened in place and what follows it, Agents' and a Session chip's readings, Fins fresh on return, and an
  // Apex's Fins and transcript kept through every session transition.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-fin-roster-view.ts"],
  // A Fin waiting on the person: its rail line, its ask above its own composer, Done · needs you, its Inbox row.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-fin-asks-view.tsx"],
  // A question form a step at a time: its head, tabs, Recommended as a tag, picks, own words, Send and Later.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-question-steps.tsx"],
  // An agent's asks in their own words, values written before the allow, one Inbox row per cause.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-agent-ask-cards.tsx"],
  // One count for the Inbox page and the rail, each ask listed once, causes counted once.
  [1, "npm run test:inbox-count"],
  // The Shiver card's counts, rows and answers, and a wake's one update, from the mock Apex scene.
  [2, "esbuild scripts/test-shiver-card.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --splitting --outdir=node_modules/.tmp/test-shiver-card --out-extension:.js=.mjs --log-level=warning && node --max-old-space-size=256 node_modules/.tmp/test-shiver-card/test-shiver-card.mjs"],
  // An Apex's front door: the routing line, Reply and @ straight to a Fin, Stop's question, a Fin's crumb and cards,
  // Diagnostics' counts.
  [2, "esbuild scripts/test-orch-surfaces.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --splitting --outdir=node_modules/.tmp/test-orch-surfaces --out-extension:.js=.mjs --log-level=warning && node --max-old-space-size=256 node_modules/.tmp/test-orch-surfaces/test-orch-surfaces.mjs"],
  // What the lines between Apexes say: a handoff held, delivered, sent back.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-apex-mail-line.ts"],
  // The router's lines on a routed run, the Inbox cluster's New Apex and the automation editor's Goes to.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-routing-lines.ts"],
  // The Inbox's Apex suggestions in words.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-apex-suggestion-words.ts"],
  // An Apex's description field and its count, how big an Apex is, a proposed description word by word.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-apex-description.ts"],
  // Apexes' plan, rules, create and promote, and a proposed description used or dismissed.
  [2, "tsx scripts/test-apexes.ts"],
  [1, "npm run test:live-controls"],
  [1, "npm run test:cloud-placement"],
  [2, "npm run test:prompt-delivery"],
  [4, "npm run test:live-prompt-delivery"],
  [2, "npm run test:control-cadence"],
  [1, "npm run test:live-form"],
  // A run's public events from every harness's recorded streams and a lead with two Fins, against their golden fixtures.
  [6, "npm run test:run-events"],
  [22, "npm run test:send-race"],
  [12, "npm run test:durable-outbox"],
  [15, "npm run test:tuning"],
  [1, "npm run test:model-connections"],
  [27, "npm run test:accounts"],
  [30, "npm run test:notifications"],
  [42, "npm run test:update-source"],
  [60, "npm run test:attribution"],
  [24, "npm run test:attribution-holds"],
  [26, "npm run test:workspace-snapshots"],
  [2, "npx tsx scripts/test-package-links.ts"],
  [0, "npx tsx scripts/test-file-events-service.ts"],
  [1, "npm run test:simulator-setup"],
  [2, "npm run test:simulators-remote"],
  [23, "npm run test:simulator-host"],
  // Orchestration with every harness a scripted model: starts, switches, held notices, limits, digests, hand-offs.
  [17, "npm run test:start-interleavings"],
  [4, "npm run test:fin-queue"],
  [52, "npm run test:switch-interleavings"],
  [4, "npm run test:followed-stop-crash"],
  [19, "npm run test:held-notice-crash"],
  [64, "npm run test:limit-replay"],
  [55, "MAKO_TEST_HARNESSES=claude,codex npm run test:held-digest"],
  [55, "MAKO_TEST_HARNESSES=cursor,grok npm run test:held-digest"],
  [55, "MAKO_TEST_HARNESSES=opencode,devin npm run test:held-digest"],
  [62, "MAKO_TEST_HARNESSES=claude,codex npm run test:fin-fallback"],
  [62, "MAKO_TEST_HARNESSES=cursor,grok npm run test:fin-fallback"],
  [62, "MAKO_TEST_HARNESSES=opencode,devin npm run test:fin-fallback"],
  [59, "npm run test:handoff"],
  [31, "npm run test:orch-comms"],
  // A lead Fin's Decision Packet, overlap with another Apex's queued and placed Fins, scope drift, role routing.
  [8, "npx tsx scripts/test-lead-fleet-orchestration.ts"],
  // A brief's limits: long items start their Fin and reach it whole, overflow carried, refusals before anything is made.
  [3, "npm run test:brief-limits"],
  // Every harness's definitions, decoders, recorded pairs and spend readers, and the native-store layer's own suite.
  [2, "npx tsx --tsconfig tsconfig.app.json scripts/test-harness-definitions.ts"],
  // What the model saw in a turn: Claude's and Codex's readers, held values hidden, the size cap and the desk-only door.
  [2, "npm run test:model-trace"],
  [4, "npx tsx scripts/test-harness-concepts.ts"],
  [17, "npm run test:provider-startup"],
  [4, "npx tsx scripts/test-opencode-resume.ts"],
  [17, "npx tsx scripts/test-fork-watches.ts"],
  [2, "npm run test:native-routing"],
  [1, "npm run test:native-calls"],
  [2, "npm run test:primer"],
  [3, "npm run eval:orch-tools -- --dry-run"],
  [87, "npm run test:decoders"],
  [16, "npm run test:usage"],
  [144, "npm test -w @mako/sessions"],
  // Fins held by the tree's budget, woken, resumed, moved, and what each reads as.
  [127, "CASES=statesAndEntries,rosterAndLists,uploadsFollowParents,startsAndWakes,explicitReports,refusals,startRate,launchesBeforeTheirEdge,stopHoldsUntilCancelled,linkTellsUnreadableFromGone,followedStopStuck,harnessLadders,stopAllUnqueues,unreadableQueuedStarts,settingsFollowTheBinding,startedFinsOldQueueRow,stoppedApexHolds,listsReadNoJournal,finsMoveInTheNewestSession,aSessionNeedsYou,followsShellRuns,relinkedRuns,messagesReachLinkedRuns,finRules npm run test:background-agents"],
  [127, "CASES=storeKeeps,readOnlyStoreVersion,finLimit,afterOrder,slotsGoAtOnce,followedStopHoldsUntilExit,followedStopUnknownIdentity,followedStopStaleIdentity,queueProjection,edgeWriteMovesTheLine,accessFits,finReadingsLoadNothing,finsAtWorkByBinding,activityTellsNoOne,progressGoesWhereItsRead,anySessionAsks,finModels,limitedHarnesses,apexStops,staleEndsStayOut,waitingFins,ownSessionIsNoChild npm run test:background-agents"],
  [32, "npm run test:build-slots"],
  [0, "npm run test:agents-migrate"],
  [9, "npm run test:thread-split"],
  [74, "npm run test:agents-wake"],
  [3, "npm run test:fins-reach-released-apex"],
  [68, "npm run test:fin-pull-waits"],
  // How much a wake and its reminders say with 28 actions pending, and that agents_read finds every one.
  [6, "npx tsx scripts/test-fin-reminders.ts"],
  // A lead's `land`: merged once at the head it read, or handed back with why, from every harness and across a restart.
  // Then Fins' pull requests kept current with their bases, on real repositories.
  [42, "npm run test:pull-landings"],
  // The mako server's instructions fit Claude's 4,096-character cut, every rule inside it.
  [1, "npm run test:mako-instructions"],
  // A turn's wait: armed, met, timed and fired once through restarts, a cancel racing it and a sleep.
  // What one runs, on real processes: a command to its end, a condition until it passes, under each access.
  [45, "npm run test:turn-waits"],
  [12, "npm run test:fin-resume"],
  [31, "npm run test:git-helper"],
  [32, "npm run test:fin-reopen"],
  [4, "npm run test:roster-refresh"],
  [33, "npm run test:resume-holds"],
  [36, "npm run test:fin-states"],
  // A Fin's turn's end with no report: work its harness holds, that work's process ending, a promise nothing wakes.
  [10, "npm run test:fin-turn-ends"],
  // Mako's note to a Fin that an exit cut before its harness took it: sent once, or dropped once answered, and never a block on what follows.
  [45, "npm run test:held-note-restart"],
  [20, "npm run test:fin-quiet"],
  // Two Fins changing one file in one folder: their Apex hears it once a pair, never held, and not again after a restart.
  [8, "npm run test:fin-collisions"],
  // What comes back: a crash, a recovery or a Fin moved, with its queue kept through SIGKILL.
  [40, "MAKO_TEST_HARNESSES=claude tsx scripts/test-fin-move.ts"],
  [40, "MAKO_TEST_HARNESSES=codex tsx scripts/test-fin-move.ts"],
  [40, "MAKO_TEST_HARNESSES=cursor tsx scripts/test-fin-move.ts"],
  [40, "MAKO_TEST_HARNESSES=grok tsx scripts/test-fin-move.ts"],
  [40, "MAKO_TEST_HARNESSES=opencode tsx scripts/test-fin-move.ts"],
  [40, "MAKO_TEST_HARNESSES=devin tsx scripts/test-fin-move.ts"],
  // What that suite says as it runs: each part as it ends, and one that doesn't end by name (`saidParts`).
  [2, "tsx scripts/test-said-parts.ts"],
  [20, "npm run test:request-holds"],
  [67, "MAKO_TEST_HARNESSES=claude,codex npm run test:wake-queue"],
  [67, "MAKO_TEST_HARNESSES=cursor,grok npm run test:wake-queue"],
  [67, "MAKO_TEST_HARNESSES=opencode,devin npm run test:wake-queue"],
  // A harness a step, its kill points in two halves: each host after a kill waits out its own timers once.
  [75, "MAKO_TEST_HARNESSES=claude tsx scripts/test-orch-crash.ts launched brief admitted queued send report notice"],
  [75, "MAKO_TEST_HARNESSES=claude tsx scripts/test-orch-crash.ts released lone wake woken held freed"],
  [75, "MAKO_TEST_HARNESSES=codex tsx scripts/test-orch-crash.ts launched brief admitted queued send report notice"],
  [75, "MAKO_TEST_HARNESSES=codex tsx scripts/test-orch-crash.ts released lone wake woken held freed"],
  [75, "MAKO_TEST_HARNESSES=cursor tsx scripts/test-orch-crash.ts launched brief admitted queued send report notice"],
  [75, "MAKO_TEST_HARNESSES=cursor tsx scripts/test-orch-crash.ts released lone wake woken held freed"],
  [75, "MAKO_TEST_HARNESSES=grok tsx scripts/test-orch-crash.ts launched brief admitted queued send report notice"],
  [75, "MAKO_TEST_HARNESSES=grok tsx scripts/test-orch-crash.ts released lone wake woken held freed"],
  [75, "MAKO_TEST_HARNESSES=opencode tsx scripts/test-orch-crash.ts launched brief admitted queued send report notice"],
  [75, "MAKO_TEST_HARNESSES=opencode tsx scripts/test-orch-crash.ts released lone wake woken held freed"],
  [75, "MAKO_TEST_HARNESSES=devin tsx scripts/test-orch-crash.ts launched brief admitted queued send report notice"],
  [75, "MAKO_TEST_HARNESSES=devin tsx scripts/test-orch-crash.ts released lone wake woken held freed"],
  [78, "npm run test:orch-recovery"],
  // Each message queued, steered or interrupting as its sender chose, answered, routed, and going again by itself.
  [112, "npm run test:orch-answer"],
  [41, "MAKO_TEST_HARNESSES=claude,codex npm run test:delivery-retry"],
  [41, "MAKO_TEST_HARNESSES=cursor,grok npm run test:delivery-retry"],
  [41, "MAKO_TEST_HARNESSES=opencode,devin npm run test:delivery-retry"],
  [109, "npm run test:orch-front-door"],
  [72, "npm run test:person-rules"],
  // Settings › Rules & skills: everything agents remember, read off the files their notes are made of, and each edit and Forget written back.
  [3, "npm run test:remembered"],
  [73, "CASES=siblingsMessageDirectly,notificationDoesNotReportCompletion,notificationsAcrossApexes,oldQueuedKeepsNewerInstructions,aRowCountsItsTurn npm run test:orch-deliver"],
  [90, "CASES=idleTakesATurn,queueByDefault,steerAcrossHarnesses,refusedSteerQueues,cursorHoldsASteer,interruptGoesFirst,forwardTakesTheChoice npm run test:orch-deliver"],
  [6, "npm run test:steer-landing"],
  [2, "npm run test:thread-stays-live"],
  [14, "npm run test:agents-doors"],
  // What the `mako` server's tools and instructions cost each role's context, held under fixed ceilings, and each role's tool set.
  [6, "npm run test:tool-budget"],
  [3, "npm run bench:person-ask"],
  [32, "npm run test:agents-cli"],
  [7, "npm run test:thread-move-tool"],
  [12, "npm run test:thread-act-tool"],
  // A palette validated and checked for contrast, Mako's own written as index.css has it, and an agent's appearance_set landing in the person's preference.
  [1, "npm run test:appearance"],
  [32, "npm run test:orch-update"],
  [94, "npm run test:fins-placed"],
  // The npm suites that need no window, which ran on the macOS shards before (`ci-suites.mjs` keeps the rest).
  [37, "npm run -s test:acp-background-work"],
  [1, "npm run -s test:action-recovery"],
  [2, "npm run -s test:appshot-shortcut"],
  // An Appshot through the one context format: the picture, its window and its elements, read back for the transcript.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-appshot-context.ts"],
  // `trace-request.mjs` following one id through several devices' logs, and the media bench's own arithmetic.
  [1, "node --test scripts/test-trace-request.mjs scripts/test-bench-control-media.mjs"],
  // The permission card's order of grants, its place beside System Settings, its words, and the window it finds.
  [2, "npm run -s test:permission-card"],
  [6, "npm run -s test:attachment-sweep"],
  [1, "npm run -s test:automations"],
  [4, "npm run -s test:background-work"],
  [7, "npm run -s test:checkout-heads"],
  [2, "npm run -s test:child-input"],
  [7, "npm run -s test:ci-downloads"],
  [43, "npm run -s test:client"],
  [32, "npm run -s test:cloud-account"],
  [17, "npm run -s test:codex-archived-resume"],
  [25, "npm run -s test:codex-background-work"],
  [2, "npm run -s test:codex-protocol"],
  // A Codex close resolves once its app-server is gone, however it misbehaves on the way out (fake-codex-app-server.mjs).
  [25, "npm run -s test:codex-shutdown"],
  [9, "npm run -s test:commit-generation"],
  [53, "npm run -s test:control-cli"],
  [0, "npm run -s test:control-driver-install"],
  [28, "npm run -s test:control-packages"],
  [17, "npm run -s test:control-preview"],
  [71, "npm run -s test:control-recording-continuous"],
  [33, "npm run -s test:cursor-child"],
  [12, "npm run -s test:desktop-answers"],
  [1, "npm run -s test:dev-updates"],
  [6, "npm run -s test:file-previews"],
  [19, "npm run -s test:git"],
  [8, "npm run -s test:git-remote"],
  // What the harness bump's lander lands, labels red and leaves waiting (`harness-bump-land.yml`).
  [1, "npm run -s test:harness-bump-land"],
  // When the release watch starts the bump (`harness-release-watch.yml`).
  [1, "npm run -s test:harness-release-watch"],
  [1, "npm run -s test:host-load-memory"],
  [7, "npm run -s test:host-shutdown"],
  [28, "npm run -s test:host-signals"],
  [5, "npm run -s test:host-single"],
  [1, "npm run -s test:lazy"],
  [5, "npm run -s test:listed-repositories"],
  [52, "npm run -s test:live-actions"],
  [26, "npm run -s test:live-approvals"],
  [1, "npm run -s test:live-context-children"],
  [1, "npm run -s test:local-signing"],
  [1, "node scripts/test-release-signing.mjs"],
  [16, "npm run -s test:message-queue"],
  [1, "npm run -s test:mobile-behavior"],
  [178, "npm run -s test:moves"],
  [9, "npm run -s test:node-host-secrets"],
  [3, "npm run -s test:opencode-agents"],
  [2, "npm run -s test:opencode-api"],
  [4, "npm run -s test:owner-check"],
  [1, "npm run -s test:plugins"],
  [6, "npm run -s test:proposed-plans"],
  [7, "npm run -s test:provider-launch-options"],
  [4, "npm run -s test:queued-steering"],
  [2, "npm run -s test:rail-list"],
  [66, "npm run -s test:roster-delta"],
  [10, "npm run -s test:run-suite"],
  [1, "npm run -s test:scripted-model"],
  [6, "npm run -s test:secrets-keychain"],
  [5, "npm run -s test:simulators-remote"],
  [6, "npm run -s test:skills"],
  [3, "npm run -s test:test-scratch"],
  [42, "npm run -s test:thread-app"],
  [9, "npm run -s test:thread-environment-launch"],
  [6, "npm run -s test:thread-lifecycle"],
  [6, "npm run -s test:transfer-scheduling"],
  [177, "npm run -s test:tree-watcher"],
  [2, "npm run -s test:update-local"],
  [14, "npm run -s test:usage-worker"],
  [3, "npm run -s test:web-delivery"],
  [2, "npm run -s test:window-boot"],
  [1, "npm run -s test:zod-schemas"],
  // The ACP and MCP packages' schemas, built on first use, are each the schema the package shipped (patch-sdk-schemas).
  [3, "npm run -s test:sdk-schemas"],
  // The host's tests under Node and Electron's Helper (`test-host.ts`), a runtime a step, but the Keychain's on the Mac.
  [86, "MAKO_TEST_HOST_EXCEPT=scripts/test-keychain-safe-storage.ts tsx scripts/test-host.ts --runtime node"],
  [86, "MAKO_TEST_HOST_EXCEPT=scripts/test-keychain-safe-storage.ts tsx scripts/test-host.ts --runtime electron"],
  // Taken apart here, their Mac-only parts (`MAC_PARTS`) on the Mac.
  [207, "npm run -s test:execution-ownership"],
  [201, "npm run -s test:thread-worktrees"],
  [61, "npm run -s test:mcp"],
  // Test files no part of CI ran before 2026-11-15, though npm scripts named them (test:thread-store, test:providers,
  // test:native-agents, test:shared-continuation, test:live and others no workflow runs) or nothing did: each passed
  // on main on a Mac before it came in, as its npm script runs it. Not yet here: test-thread-processes.ts (160 s, past
  // a shard's floor, to be split), the manual proofs (live harnesses, packaged builds, arguments), the *-ui suites of
  // those npm scripts, and the ones red on main (test-update-performance.ts,
  // test-local-update-startup.ts). test-repository-discovery.ts passes again and is below.
  [2, "tsx scripts/test-acp-background.ts"],
  [2, "tsx scripts/test-acp-notifications.ts"],
  [7, "node scripts/test-acp-provider-turn.mjs"],
  [27, "tsx scripts/test-app-capacity.ts"],
  [4, "tsx scripts/test-app-overview-reads.ts"],
  [1, "npm run -s build --workspace @mako/sessions && esbuild scripts/test-app-probe-view.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-app-probe-view.mjs --log-level=warning && node node_modules/.tmp/test-app-probe-view.mjs"],
  [1, "tsx scripts/test-app-sampler.ts"],
  [1, "tsx scripts/test-application-lifecycle.ts"],
  [2, "node scripts/test-application-runtime.mjs"],
  [2, "tsx scripts/test-attachment-references.ts"],
  [10, "tsx scripts/test-base-source.ts"],
  [2, "tsx scripts/test-browser-capture.ts"],
  [1, "tsx scripts/test-browser-default.ts"],
  [1, "node scripts/test-browser-extension-activity.mjs"],
  [1, "node scripts/test-browser-extension-downloads.mjs"],
  [1, "node scripts/test-browser-extension-lifecycle.mjs"],
  [1, "node scripts/test-browser-extension-router.mjs"],
  [2, "tsx scripts/test-browser-focus.ts"],
  [2, "tsx scripts/test-browser-preference.ts"],
  [1, "tsx scripts/test-browser-profile-name.ts"],
  [10, "tsx scripts/test-browser-recording.ts"],
  [6, "tsx scripts/test-browser-video.ts"],
  [5, "node scripts/test-catalog-readiness.mjs"],
  [13, "tsx scripts/test-check-steps.ts"],
  [1, "node scripts/test-checkout-copy.mjs"],
  [3, "tsx scripts/test-child-residency.ts"],
  [1, "node scripts/test-claude-permission-settings.mjs"],
  [11, "tsx scripts/test-claude-runtime.ts"],
  [6, "tsx scripts/test-closed-record-handoff.ts"],
  [1, "tsx scripts/test-codex-activity.ts"],
  [3, "tsx scripts/test-codex-agent-status.ts"],
  [2, "tsx scripts/test-codex-executable.ts"],
  [1, "tsx scripts/test-codex-side-route.ts"],
  // An agent's commands that lead groups of their own end when it dies without closing its session (CommandGroups).
  [2, "tsx scripts/test-command-groups.ts"],
  // What a harness or an MCP server started ends with it: closed, killed, with its host, or at the next host's start.
  [16, "tsx scripts/test-provider-tree.ts"],
  // But for a server its agent left running, which ends with its Thread.
  [15, "tsx scripts/test-kept-servers.ts"],
  [2, "tsx scripts/test-command-utf8.ts"],
  [1, "tsx scripts/test-container-runtime.ts"],
  [1, "tsx scripts/test-context-kinds.ts"],
  [1, "tsx scripts/test-context-wire.ts"],
  [3, "tsx scripts/test-continuation-plan.ts"],
  [2, "tsx scripts/test-control-optional.ts"],
  [10, "tsx scripts/test-control-recording-stream.ts"],
  [30, "tsx scripts/test-control-recording-failures.ts"],
  [3, "tsx scripts/test-control-recording.ts"],
  [4, "tsx scripts/test-conversation-transfers.ts"],
  [2, "node scripts/test-cursor-sdk-lifecycle.mjs"],
  [2, "tsx scripts/test-daemon-claim.ts"],
  [1, "node scripts/test-daemon-login.mjs"],
  [3, "tsx scripts/test-device-cli.ts"],
  // A Linux machine's host keeps itself current: its launcher starts it again on a new build and takes one that doesn't
  // start back; its updater checks the release's build by its sha256 and stages it; setup over SSH never restarts a host
  // mid-turn, laying the Mac's build beside it for the host to move to once idle.
  [3, "npm run -s test:linux-host-updates"],
  [1, "tsx scripts/test-devin-agents.ts"],
  [1, "tsx scripts/test-element-pick-state.ts"],
  [28, "tsx scripts/test-element-pick.ts"],
  [3, "tsx scripts/test-event-stream-limits.ts"],
  [3, "tsx scripts/test-git-stop.ts"],
  [4, "tsx scripts/test-process-group-held.ts"],
  [4, "tsx scripts/test-grok-agents.ts"],
  [2, "tsx scripts/test-grok-connection.ts"],
  [2, "tsx scripts/test-grok-inspect-cache.ts"],
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-grok-store.ts"],
  [11, "tsx scripts/test-harness-update-paths.ts"],
  [2, "tsx scripts/test-heap-watch.ts"],
  // The host's worker census: each running worker counted by who started it, with its heap, for the memory line.
  [1, "tsx scripts/test-worker-census.ts"],
  [1, "tsx scripts/test-host-idle.ts"],
  [2, "tsx scripts/test-host-inputs.ts"],
  [2, "tsx scripts/test-host-log.ts"],
  [2, "tsx scripts/test-log-retention.ts"],
  [1, "tsx scripts/test-idle-app-marks.ts"],
  [2, "tsx scripts/test-tracing.ts"],
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-incremental-projection.ts"],
  // Words for the agent (`<system-reminder>`, OpenCode's `<fork-notice>`, `<mako-…>`, `[mako · …]`) never reach the person as markup.
  [1, "tsx --tsconfig tsconfig.scripts.json scripts/test-internal-envelopes.ts"],
  [1, "tsx scripts/test-interrupted-turn.ts"],
  [6, "node scripts/test-isolated-host.mjs"],
  // Throwaway hosts (`npm run dev:host`) run beside each other and the host their launcher runs under, sharing nothing.
  [15, "node scripts/test-dev-host.mjs"],
  // A fixture desk, a sandbox desk and a proof's profile leave the person's ~/.mako byte for byte as it was.
  [15, "node scripts/test-person-stores.mjs"],
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-journal-deltas.ts"],
  [1, "tsx --tsconfig tsconfig.scripts.json scripts/test-journal-header.ts"],
  [4, "tsx scripts/test-kept-resume.ts"],
  [3, "tsx scripts/test-line-comments.ts"],
  [18, "tsx scripts/test-live-conversations.ts"],
  [8, "tsx --tsconfig tsconfig.app.json scripts/test-live-goals.ts"],
  [8, "tsx --tsconfig tsconfig.app.json scripts/test-live-history-paging.ts"],
  [18, "tsx scripts/test-live-history-transport.ts --ui"],
  [1, "tsx scripts/test-live-markers.ts"],
  [4, "tsx --tsconfig tsconfig.app.json scripts/test-live-reviews.ts"],
  [3, "tsx --tsconfig tsconfig.app.json scripts/test-live-side-questions.ts"],
  [10, "tsx --tsconfig tsconfig.app.json scripts/test-live-view-recovery.ts"],
  [8, "tsx scripts/test-local-build-source.ts"],
  [5, "tsx scripts/test-machine-load.ts"],
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-mako-log.ts"],
  [2, "tsx scripts/test-mcp-preflight.ts"],
  [13, "tsx --tsconfig tsconfig.app.json scripts/test-merged-history.ts"],
  [3, "tsx scripts/test-message-anchor.ts"],
  [1, "tsx scripts/test-native-agents.ts"],
  [11, "tsx scripts/test-native-history-refresh.ts"],
  [1, "tsx scripts/test-native-history.ts"],
  [1, "tsx scripts/test-native-recording.ts"],
  [1, "tsx scripts/test-native-requests.ts"],
  [2, "tsx scripts/test-native-rewind.ts"],
  [1, "tsx scripts/test-native-tools.ts"],
  [24, "node scripts/test-on-demand-catalog.mjs"],
  [2, "tsx scripts/test-opencode-activity.ts"],
  [1, "tsx scripts/test-opencode-background.ts"],
  [1, "tsx scripts/test-opencode-shell-output.ts"],
  [1, "node scripts/test-opencode-native-runner.mjs"],
  [1, "tsx scripts/test-opencode-updates.ts"],
  [2, "tsx scripts/test-opening-notices.ts"],
  [3, "tsx scripts/test-paged-entries.ts"],
  [4, "node --expose-gc --import tsx scripts/test-pager-release.ts"],
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-parsed-markdown.tsx"],
  [2, "tsx scripts/test-performance.ts"],
  [3, "tsx scripts/test-pinned-builds.ts"],
  [9, "tsx scripts/test-probe-child-edges.ts"],
  [1, "tsx scripts/test-prompt-clipboard.ts"],
  [1, "tsx scripts/test-provider-access.ts"],
  [2, "tsx scripts/test-provider-failure.ts"],
  // A sign-in the keychain can't read for now (locked, or a dialog left open) holds the message until it reads; a refusal fails it with Send again.
  [2, "npm run -s test:keychain-turns"],
  // On Linux every child the host starts asks the kernel to end it before the host, and a provider process the kernel
  // ends for memory fails its turn in those words, for the person to continue (`test:memory-kills-linux` boots systemd).
  [2, "npm run -s test:memory-kills"],
  // What Settings › Integrations hands the person to paste into each cloud: trust policy, commands and template.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-cloud-access-setup.ts"],
  // Settings › Integrations › API keys: a key's row in words, the example and MCP line with the new key, the browser's client, the page's links.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-api-keys.tsx"],
  // Settings' rows: each listed setting's link, drawn where it lands, found by the palette and Settings' search; Compact tool calls.
  [3, "tsx --tsconfig tsconfig.app.json scripts/test-settings-rows.ts"],
  // Settings › Devices & sync › Devices without a window: each device's row, Remove's and Add a machine's words and lines, Wake as it goes, use from elsewhere, trusted devices, browsers and a join's toast.
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-account-devices-pane.tsx"],
  // Mako Cloud's turn-on in Settings › Devices & sync and the sidebar: each state's words, one need at a time, retries only in Details, Start's machine ahead and first Thread.
  [1, "esbuild scripts/test-cloud-turn-on-card.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-cloud-turn-on-card.mjs --log-level=warning && node node_modules/.tmp/test-cloud-turn-on-card.mjs"],
  // Settings › Devices & sync's Sync and the rail's line: tiers, backfill, power, Sessions not synced in a person's words, Read again.
  [1, "esbuild scripts/test-sync-status-lines.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-sync-status-lines.mjs --log-level=warning && node node_modules/.tmp/test-sync-status-lines.mjs"],
  // Who cloud commits and pull requests are authored as: the words on every form, the App's fallback line, a save read back however it went.
  [1, "esbuild scripts/test-commit-authorship.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-commit-authorship.mjs --log-level=warning && node node_modules/.tmp/test-commit-authorship.mjs"],
  // Settings › Models' cloud spend a day: $20 by default, dollars as typed, what's kept, the preference sent in cents.
  [1, "esbuild scripts/test-cloud-spend.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --splitting --outdir=node_modules/.tmp/test-cloud-spend --out-extension:.js=.mjs --log-level=warning && node node_modules/.tmp/test-cloud-spend/test-cloud-spend.mjs"],
  // Settings › Accounts: one list, a harness installed from its row or the composer's line through to its sign-in, a key refused in place, Antigravity's kinds.
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-agent-settings.tsx"],
  // Settings › Accounts: each account row's one end, the header's state, Set up all's steps, ↑↓ and Return, a key's models before it's kept, the web's rows.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-accounts-page.tsx"],
  // Gateways and local models and Add a connection: kept rows, the dialog's groups and search, a gateway checked and added, test, off, remove.
  [4, "tsx --tsconfig tsconfig.app.json scripts/test-model-connection-rows.tsx"],
  // When a plan runs out: Ask me until chosen, a choice kept or put back, the phone's written to the account, the way back offered.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-run-out-choice.tsx"],
  // Browser use and Computer use: the extension's browsers, a choice that connects nothing, setup, on and off, a Linux desktop's asks.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-browser-settings.tsx"],
  // A project's page and app in Settings › Projects & Git: Hidden, its base branch, Change with an agent, its palette commands.
  [2, "esbuild scripts/test-project-settings-page.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --splitting --outdir=node_modules/.tmp/test-project-settings-page --out-extension:.js=.mjs --log-level=warning && node node_modules/.tmp/test-project-settings-page/test-project-settings-page.mjs"],
  // A project's environment variables: names and scopes, never a value; Add, Replace's quiet word, Delete asked once, this Mac.
  [2, "esbuild scripts/test-project-variables-part.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-project-variables-part.mjs --log-level=warning && node node_modules/.tmp/test-project-variables-part.mjs"],
  // The quit and install sheet: what it says, what each choice asks the host, handing off to the cloud; Build and Retry.
  [3, "esbuild scripts/test-application-sheet.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-application-sheet.mjs --log-level=warning && node node_modules/.tmp/test-application-sheet.mjs"],
  [1, "tsx scripts/test-pull-request-mentions.ts"],
  [1, "tsx scripts/test-pull-request-search.ts"],
  [1, "tsx scripts/test-issue-search.ts"],
  [1, "tsx scripts/test-issue-links.ts"],
  [1, "node scripts/test-question-history-worker.mjs"],
  [1, "tsx scripts/test-quote-reply.ts"],
  [1, "tsx scripts/test-reader-history.ts"],
  [28, "tsx scripts/test-recipe-authority.ts"],
  [20, "tsx scripts/test-recipe-places.ts"],
  [87, "tsx scripts/test-recipe-proof.ts"],
  [30, "tsx scripts/test-record-reads.ts"],
  [2, "tsx scripts/test-recording-render.ts"],
  // A recording's pictures composed by the video helper, its fallback to the host's drawing, and their pixels compared.
  [6, "tsx scripts/test-recording-composite.ts"],
  [3, "tsx scripts/test-refreshed-fork.ts"],
  [2, "tsx scripts/test-release-timelines.ts"],
  [3, "node scripts/test-remove-fixture-desk.mjs"],
  // build-control-runtime's cache: a build over another run's outputs is a cold build's, whatever their times (#987).
  [2, "node scripts/test-restored-build.mjs"],
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-render-caches.ts"],
  [1, "tsx scripts/test-repeated-calls.ts"],
  [3, "tsx scripts/test-replay-setup-notices.ts"],
  // A kept session in the window: the version offer above the composer and its one action, a deleted session's lines
  // and where a reply goes, Diagnostics' unread records by harness and what each row's Original opens.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-kept-session-words.ts"],
  // An Apex's rail row counts and tip, Do this first only on a Fin waiting or at work, Pause all and Resume all, each
  // with the call it sends the host.
  [1, "esbuild scripts/test-rail-health.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-rail-health.mjs --log-level=warning && node node_modules/.tmp/test-rail-health.mjs"],
  [1, "tsx scripts/test-review-notes.ts"],
  // What the Apex router's answer does to a new Thread's draft: when it asks, when the "To" chip goes on and comes off.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-apex-route-note.ts"],
  [9, "node scripts/test-role-rules-window.mjs"],
  [1, "npm run -s build --workspace @mako/sessions && esbuild scripts/test-room-view.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-room-view.mjs --log-level=warning && node node_modules/.tmp/test-room-view.mjs"],
  [4, "tsx scripts/test-roster-turn-ends.ts"],
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-row-heights.ts"],
  [1, "tsx scripts/test-run-output.ts"],
  [2, "tsx scripts/test-runtime-updates.ts"],
  // Every script that runs a harness gives it a scratch or sealed home; red on main until 2026-11-17.
  // A moved Grok session's replayed context and summary name its new folder (relocateGrokSession).
  [1, "tsx scripts/test-grok-retarget.ts"],
  // A real machine host says which harnesses go on there with a session a Windows folder recorded.
  [3, "tsx scripts/test-machine-move-ready.ts"],
  [6, "tsx scripts/test-scratch-home.ts"],
  // Nothing reaches a real model or the person's accounts without MAKO_REAL_MODELS=1, and chains skip their real parts.
  [2, "tsx scripts/test-real-model-guard.ts"],
  [1, "tsx scripts/test-session-usage.ts"],
  // Where each harness compacts, learned from its own reports, for the room agents_status and a lead's note say.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-context-room.ts"],
  [1, "tsx scripts/test-shared-continuation-upgrade.ts"],
  [7, "tsx scripts/test-shared-conversations.ts"],
  // The right rail's tabs: their order, which are offered, the readings' words and counts, the open tab named, the arrows.
  [1, "esbuild scripts/test-side-rail.tsx --bundle --platform=node --format=esm --packages=external --jsx=automatic --tsconfig=tsconfig.app.json --outfile=node_modules/.tmp/test-side-rail.mjs --log-level=warning && node node_modules/.tmp/test-side-rail.mjs"],
  [24, "tsx scripts/test-stop-outside-work.ts"],
  [49, "node scripts/test-stop-provider-checks.mjs"],
  [2, "tsx scripts/test-storage.ts"],
  [4, "tsx scripts/test-store-formats-hosts.ts"],
  [1, "tsx scripts/test-store-formats.ts"],
  // Each shared store a newer Mako changed as the window says it, the rail's line from the host's event, and Update's steps.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-store-format-words.ts"],
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-streaming-markdown.ts"],
  // A rule field over words kept elsewhere takes newer ones untouched, keeps the person's while edited (`useSyncedText`).
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-synced-text.ts"],
  [1, "tsx scripts/test-thread-activity.ts"],
  [3, "tsx scripts/test-thread-environment.ts"],
  [5, "tsx scripts/test-thread-execution-host.ts"],
  [2, "tsx scripts/test-thread-execution.ts"],
  [4, "tsx --tsconfig tsconfig.scripts.json scripts/test-thread-fins-order.ts"],
  [4, "tsx scripts/test-thread-groups-host.ts"],
  [2, "tsx scripts/test-thread-migration.ts"],
  [1, "tsx scripts/test-thread-names.ts"],
  // A Thread's generated title: asked once, of an API connection alone, for a Thread nothing else named; and the row that shows it.
  [1, "npm run -s test:thread-titles"],
  [6, "tsx scripts/test-thread-store-hosts.ts"],
  [1, "tsx scripts/test-thread-store-read-only.ts"],
  [2, "tsx scripts/test-thread-store.ts"],
  [3, "tsx scripts/test-transcript-residency.ts"],
  // Restoring a released live turn recaptures the window; what the original capture never held stays refused.
  [3, "tsx scripts/test-released-live-turn.ts"],
  // Threads at work that no pane shows let their finished turns go within the window's budget, as they stream.
  [1, "tsx --tsconfig tsconfig.app.json scripts/test-running-residency.ts"],
  // A conversation the window only lists keeps its requests' states, not their words or its Fins' reports.
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-listed-requests.ts"],
  [1, "tsx scripts/test-transport-agreement.ts"],
  [1, "node scripts/test-ui-feedback.mjs"],
  // The helpers' C port of sharp's resize, compared byte for byte with sharp (it compiles with the runner's cc).
  [4, "tsx scripts/test-video-composite-scale.mjs"],
  [2, "tsx --tsconfig tsconfig.app.json scripts/test-warm-open.ts"],
  [2, "node scripts/test-web-proxy.mjs"],
  [2, "tsx scripts/test-window-shutdown.ts"],
  [1, "tsx scripts/test-window-tree.ts"],
  // Test files no CI step ran, found on 2026-12-08 (an Apex/Fins rewrite read test:apexes red on main): each passed
  // on a Mac as its npm script runs it. Three were red and are fixed with them: test-apex-suggestions.ts expected a
  // Fin's name where the Inbox shows its title, test-apex-mail.ts's world read Between Apexes by today's clock, not
  // its own, and test-restore-versions.ts found five Cursor SDK pins missing from MAKO_PINS.
  [1, "npm run -s test:background-rows"],
  [1, "npm run -s test:quiet-errors"],
  [1, "tsx scripts/test-access-modes.ts"],
  [1, "tsx scripts/test-acp-prompt-turn.ts"],
  [2, "tsx scripts/test-acp-registry.ts"],
  [1, "tsx scripts/test-acp-stall.ts"],
  [2, "tsx scripts/test-acp-stream.ts"],
  [7, "tsx scripts/test-acp-turn-recovery.ts"],
  [1, "tsx scripts/test-answer-pace.ts"],
  [1, "tsx scripts/test-antigravity-failures.ts"],
  [1, "tsx scripts/test-antigravity-move-folder.ts"],
  [1, "tsx scripts/test-antigravity-own-turns.ts"],
  [1, "tsx scripts/test-antigravity-run-directories.ts"],
  [1, "tsx scripts/test-antigravity-subagents.ts"],
  [2, "tsx scripts/test-antigravity-usage.ts"],
  [1, "tsx scripts/test-apex-belonging.ts"],
  [1, "tsx scripts/test-apex-mail.ts"],
  [5, "tsx scripts/test-apex-routing.ts"],
  [2, "tsx scripts/test-apex-shiver.ts"],
  [10, "tsx scripts/test-apex-suggestions.ts"],
  [1, "tsx scripts/test-apex-tree-move.ts"],
  [2, "tsx scripts/test-between-apexes.ts"],
  [1, "tsx scripts/test-chat-projects.ts"],
  [1, "tsx scripts/test-cold-history.ts"],
  [15, "tsx scripts/test-cursor-relocate.ts"],
  [7, "tsx scripts/test-cursor-sdk.ts"],
  [1, "tsx scripts/test-cursor-seed-readback.ts"],
  [1, "tsx scripts/test-daemon-vintage.ts"],
  // Devin's fork runs on the person's Devin account: skipped here, as it always was on a runner with no Devin.
  [1, "tsx scripts/test-devin-fork.ts --if-real-models"],
  [1, "tsx scripts/test-devin-permissions.ts"],
  [1, "tsx scripts/test-devin-resume.ts"],
  [1, "tsx scripts/test-devin-session-mcp.ts"],
  [1, "tsx scripts/test-done-ends-at-work.ts"],
  [24, "tsx scripts/test-fin-auto-close.ts"],
  [12, "tsx scripts/test-first-write-hold.ts"],
  [1, "tsx scripts/test-gate-write-hold.ts"],
  [1, "tsx scripts/test-grok-folder-trust.ts"],
  [4, "tsx scripts/test-history-reads-later.ts"],
  [1, "tsx scripts/test-host-warmup.ts"],
  [3, "tsx scripts/test-led-notes.ts"],
  [3, "tsx scripts/test-shared-notes.ts"],
  [3, "tsx scripts/test-kept-notes.ts"],
  [2, "tsx scripts/test-sent-files.ts"],
  [7, "tsx scripts/test-multi-harness-views.ts"],
  [1, "tsx scripts/test-opencode-installation.ts"],
  [1, "tsx scripts/test-opencode-projection.ts"],
  [1, "tsx scripts/test-opencode-wake.ts"],
  [1, "tsx scripts/test-own-harness-builds.ts"],
  [1, "tsx scripts/test-palette-rank.ts"],
  [1, "tsx scripts/test-project-board.ts"],
  [1, "tsx scripts/test-project-settings.ts"],
  [1, "node scripts/test-promise-lanes-rule.mjs"],
  [1, "tsx scripts/test-real-folders.ts"],
  [7, "tsx scripts/test-recipe-setup.ts"],
  [4, "tsx scripts/test-repository-discovery.ts"],
  [2, "tsx scripts/test-restore-versions.ts"],
  [1, "tsx scripts/test-retained-output.ts"],
  [6, "node scripts/test-reviewed-data-decoder-rule.mjs"],
  [1, "tsx scripts/test-runtime-read-failure.ts"],
  // A command's Session proof: verified or not, what only a lead may do refused to a claim, and each change logged by caller.
  [2, "tsx scripts/test-session-proof.ts"],
  [4, "tsx scripts/test-socket-peers.ts"],
  [2, "tsx scripts/test-startable-before-copy.ts"],
  [20, "tsx scripts/test-steer-harness-turn.ts"],
  [1, "tsx scripts/test-stream-pace.ts"],
  [1, "tsx scripts/test-thread-marks.ts"],
  [1, "tsx scripts/test-turn-recovery-contract.ts"],
  [2, "tsx scripts/test-unresumable-wake.ts"],
  [9, "tsx scripts/test-warm-wakes.ts"],
  [1, "tsx scripts/test-web-inbox-count.ts"],
]

/**
 * The steps that pass only on macOS, or that hold what only a Mac does, each for the reason beside it, run by `--mac` on Mac runners: on every push to
 * main, and on a pull request that touches the host or its tests (`ci-changes.mjs`'s `macHost`), with the parts of
 * Linux steps `MAC_PARTS` names: a suite taken apart runs on Linux but for the parts only a Mac passes.
 */
export const MAC_STEPS = [
  // The host's own secret storage test reads the macOS Keychain; Linux's secret store answers otherwise. The rest of
  // `test-host.ts`'s scripts run in the Linux gate.
  [20, "MAKO_TEST_HOST_SCRIPTS=scripts/test-keychain-safe-storage.ts tsx scripts/test-host.ts"],
  // A native crash leaves a minidump only where Crashpad writes one, on the Mac.
  [8, "npm run -s test:desktop-crashes"],
  // It runs Claude's darwin-arm64 binary.
  [11, "npm run -s test:native-authoring"],
  // Test files no CI ran until 2026-11-15 that pass on a Mac and not on Linux: they read macOS's ps and process titles,
  // ~/Library, the native driver, or Electron's Mac behaviour (#783's Linux gate).
  [22, "tsx scripts/test-app-probe.ts"],
  [1, "npm run -s build:electron && node scripts/test-browser-extension.mjs"],
  [30, "tsx scripts/test-claude-sdk-startup.ts"],
  // Run by no CI job until 2026-12-20 and passing on a Mac: installed Chromium browsers found and merged, the agent's
  // cursor kept apart from the page it draws on, and the desktop preview's isolated profiles and builds.
  [1, "tsx --tsconfig tsconfig.scripts.json scripts/test-browser-installed.ts"],
  [2, "node scripts/test-browser-cursor-visual.mjs"],
  [2, "npm run -s build:electron && node scripts/test-desk-iterate.mjs"],
  [9, "tsx scripts/test-control-page-verbs.ts"],
  [23, "npm run -s build:electron && node scripts/test-fixture-desk.mjs"],
  [2, "tsx scripts/test-host-probes.ts"],
  // On a Mac the probes' child is what stayed: nobody reading what the harnesses' processes do, none is looked at.
  [155, "npm run -s build:control-runtime && node scripts/test-idle-helpers.mjs"],
  [3, "tsx scripts/test-local-update-install.ts"],
  // A host stuck in its exit from before an install, adopted by launchd and holding no data root, is ended by the installer; a helper in use is named.
  [6, "tsx scripts/test-orphaned-host-install.ts"],
  [25, "tsx scripts/test-native-driver-death.ts"],
  [1, "npm run -s build:electron && node scripts/test-preload.mjs"],
  [2, "tsx scripts/test-providers.ts"],
  // Native recording is the Mac's: its pointer is drawn by the video helper's AVFoundation overlay, and the fixture's
  // B-frames and held last frame come from Homebrew's FFmpeg as a driver's video has them (Ubuntu's 6.1 drops the hold).
  [18, "tsx scripts/test-control-recording-idle.ts"],
  // A folder's fs.watch is FSEvents on a Mac, which can start after its watch says it's ready and drop or delay what it
  // hears: a first push is heard there all the same. It runs in the Linux gate too (test:fin-pull-waits), on inotify.
  [14, "tsx scripts/test-git-marker-rearm.ts"],
]

/**
 * Parts of the Linux steps that pass only on macOS, which `--mac` runs instead, each for its reason:
 * `test-recovery-probe-scope.ts` reads a resume as unavailable, as it is on a Mac, where Linux reads it resumable;
 * `test-thread-worktrees.ts` holds the npm install to the Mac's lockfile platform packages; `test-mcp.ts` drives the
 * embedded computer-use host, which is macOS-only.
 */
const MAC_PARTS = [
  // The Keychain's: on Linux each skips itself whole ("macOS only, skipped", or a body behind a darwin check), so it ran
  // on every pull request and checked nothing.
  /scripts\/test-(secrets-keychain|node-host-secrets|account-keychain|claude-credential-source)\.(ts|mjs)\b/,
  /^npm run -s test:secrets-keychain$/,
  /scripts\/test-recovery-probe-scope\.ts\b/,
  /scripts\/test-thread-worktrees\.ts\b/,
  /scripts\/test-mcp\.ts\b/,
  // Reads the Mac's document windows ("2 document windows").
  /scripts\/test-computer-tools\.ts\b/,
  // Holds Git's executable to the first on PATH, resolved once, as `@mako/git` resolves it only on a Mac: elsewhere it
  // runs `git` by PATH at each spawn, so its older-Git case can't stand in a Git there (#636's test).
  /scripts\/test-worktree-writes\.ts\b/,
  // Starts the host as the packaged Mac app does, through Electron.app's own binary.
  /scripts\/test-host-exit-hold\.mjs\b/,
]

/**
 * Parts a pull request leaves to main (`--pr`), by the file each runs, which main runs after each merge: a failure there is fixed or
 * reverted. Read from CI's runs of 2026-11-09 to 12-04 (about 2,100 pull request runs, every failed job's log).
 */
export const MAIN_ONLY = [
  // 20 s or more, and failed no pull request in those four weeks, or one: about an hour of the gate's two.
  /scripts\/test-(orch-crash|wake-queue|delivery-retry|limit-or-cut|question-skips-budget|fin-fallback|background-agents|orch-answer|orch-deliver)\.ts\b/,
  /scripts\/test-(fin-reopen|comms-storm|handoff|switch-interleavings|fin-states|orch-update|agents-wake|simulator-host|device-join|request-holds|fin-quiet)\.ts\b/,
  /^(?:\w+=\S+ )*npm run (?:-s )?test:(fin-reopen|comms-storm|handoff|switch-interleavings|fin-states|orch-update|agents-wake|simulator-host|device-join|request-holds|fin-quiet|orch-deliver|background-agents)$/,
  /scripts\/test-(idle-helpers|recipe-proof|thread-moves|stop-provider-checks|roster-invariant|tree-watcher-fallback|source-retention|internal-native-agents|native-failures)\.(ts|mjs)\b/,
  /scripts\/test-(host-socket-folder|cloud-returns|fin-pull-wake-crash|machine-runtime|git-helper|fin-pull-waits|record-reads|element-pick|recipe-authority|update-local-cli|on-demand-catalog)\.(ts|mjs)\b/,
  /scripts\/test-(stop-outside-work|attribution-regressions|fin-decision-window|cloud-handoffs|fin-obligations|tree-poll|host-lifecycle|control-on-demand|recipe-places|person-rules)\.(ts|mjs)\b/,
  /\btest\/observation-lifecycle\.mjs\b/,
  // The Mac's: the same rule.
  /scripts\/test-(thread-worktrees|computer-tools|claude-sdk-startup|fixture-desk|app-probe)\.(ts|mjs)\b/,
]

/**
 * Splits of a harness matrix a pull request leaves to main, by the whole command: one split runs at review. Its
 * splits failed together every time (held-digest 5, 5 and 5 runs; fin-move 3 to 4 on each of its six harnesses), so
 * the rest added time and no finding.
 */
const MAIN_ONLY_SPLITS = [
  /(?:^|\s)MAKO_TEST_HARNESSES=(?!claude )\S+ tsx scripts\/test-fin-move\.ts$/,
  /^MAKO_TEST_HARNESSES=(?!claude,codex )\S+ npm run test:held-digest$/,
]

/** Whether a pull request leaves `unit` to main: `MAIN_ONLY` by what it runs, past the variables it's given. */
function mainOnly({ command }) {
  const runs = command.replace(/^(?:\w+=\S+ )+/, "")
  return MAIN_ONLY.some((rule) => rule.test(runs)) || MAIN_ONLY_SPLITS.some((rule) => rule.test(command))
}

/** A step not yet measured. */
const DEFAULT_SECONDS = 30
/**
 * Past this a part has hung, and is named, its processes listed and ended: well inside the job's 20 minutes, so a hang
 * is a failure that says which part, never a job GitHub cancels with no log. The longest part runs 104 s.
 * Main's run 43581631623 had gate (20) at 15 minutes a part: one hung, the job timed out at 20, and nothing said which.
 */
const STEP_MS = Number(process.env.CI_GATE_PART_MS ?? 4 * 60_000)
/** So has one that says nothing for this long. */
const QUIET_MS = 3 * 60_000
/** A shard past this starts no new part, so its last part's limit still ends it before the job's 20 minutes. */
const SHARD_MS = 12 * 60_000

/** What a step needs on the runner beyond the job's own setup, by its npm script, installed once in a shard that picks it. */
const NEEDS = {
  "test:mcp": "video",
  "test:control-cli": "video",
  "test:control-packages": "video",
  "test:control-recording-continuous": "video",
}
/**
 * Parts of a script `NEEDS` names that don't need it themselves, so a shard that picks only them installs nothing:
 * test:mcp's parts on the Mac read MCP configurations and computer use, and record nothing (installing took 31 s there).
 */
const NEEDS_NOTHING = [/scripts\/test-mcp\.ts\b/, /scripts\/test-computer-tools\.ts\b/]
/** What a part run outside an npm script needs, by its file: recording and live video encode with the video helper, which also takes a video's poster. */
const NEEDS_BY_FILE = [[/scripts\/test-(native-recording|control-recording|control-recording-idle|control-recording-stream|control-recording-failures|recording-composite|browser-recording|browser-video|media-serving)\.ts\b/, "video"]]
/**
 * Each prints `install-via: <path>`: image (already there), cache, apt or archive (`install-apt-cached.sh`), brew.
 * On Linux, the helper's libraries and FFmpeg come from the .debs `MAKO_APT_DEBS` holds, which the gate job keeps between runs, so a shard that
 * restored them installs it with no network: on 2026-11-19 the runners couldn't reach Ubuntu's mirrors and every
 * shard that recorded hung on `apt-get update` until this budget ran out.
 */
/** Runs `install` unless `tool` is on PATH already. */
function unlessPresent(tool, install) {
  return `if command -v ${tool} >/dev/null; then echo "install-via: image"; else ${install}; fi`
}
/** The video helper's build on Linux, and FFmpeg, which the recording checks decode their files with (Mako ships none). */
export const VIDEO_PACKAGES = "ffmpeg gcc pkg-config libx11-dev libxext-dev libxdamage-dev libxfixes-dev libxcomposite-dev libopenh264-dev libyuv-dev libturbojpeg0-dev"
const buildHelper = `node "${new URL("build-video-helper.mjs", import.meta.url).pathname}" --require --if-fresh`
const INSTALL = {
  // Recording and live video encode with the video helper, which the shard builds; the checks decode with FFmpeg.
  video: process.platform === "darwin"
    ? `${unlessPresent("ffmpeg", 'HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install ffmpeg && echo "install-via: brew"')} && ${buildHelper}`
    : `"${new URL("install-apt-cached.sh", import.meta.url).pathname}" "\${MAKO_APT_DEBS:-\${RUNNER_TEMP:-/tmp}/apt-debs}" ${VIDEO_PACKAGES} && ${buildHelper}`,
}

/**
 * The parts that measure the event loop, which run with nothing beside them in their shard: each holds a loop to
 * bounds it measures in the same run (a slice against the whole done at once), and a second lane on a 2-vCPU runner
 * puts its own work into one side of that comparison. test-attribution-holds once read 130 ms against its 117 ms, where
 * it reads 11 to 30 ms alone (#635).
 */
const ALONE = [
  /scripts\/test-(app-overview-reads|attribution-holds|event-loop|git-helper|host-probes|idle-app-marks|probe-child-edges|resume-holds)\.ts\b/,
  // It times idle cuts in a recording against the wall clock to within 120 ms; beside another part it missed by 230.
  /scripts\/test-control-recording-idle\.ts\b/,
  // It stops the video helper for set times and checks how far encoding fell behind; another lane's work moves that.
  /scripts\/test-control-recording-failures\.ts\b/,
  // Beside another lane's Electron, the host took 73 s to start the agent views app, and createTarget passed 90 s.
  /scripts\/test-fixture-desk\.mjs\b/,
  /scripts\/test-comms-storm\.ts\b/,
  // It reads the whole machine's busy cores to see its spinners' fall away; beside other parts, theirs counted as
  // other work (3.3 of 4 cores after the spinners died, #931's first run).
  /scripts\/test-machine-load\.ts\b/,
  // It times the host's start against a budget, which another lane's work beside it would spend.
  /scripts\/check-host-headless\.mjs\b/,
]

/** Evidence a failed step leaves, by its npm script, run after it: its own exit stays the result. */
const ON_FAILURE = {
  "test:resume-holds": "MAKO_RESUME_DIAGNOSTICS=1 node --import tsx scripts/diagnose-resume-holds.mjs",
}

const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts
/** What builds rather than tests: run once a shard, before the first part that needs it. */
const BUILD = /^(npm (run (-s )?build[\w:-]*|run -s build --workspace \S+|--prefix \S+ run -s build)|tsgo )/
/** What the job built before the gate began. */
const BUILT = new Set(["npm run build:control-runtime", "npm run -s build:control-runtime"])

/**
 * A step as the parts it runs: an `npm run test:…` chain (`a && b && c`) taken apart, nested chains too, so one long
 * chain spreads over shards and fails part by part. Each part keeps the builds before it (`builds`), its script
 * (for `NEEDS` and `ON_FAILURE`) and the step's environment prefix; a bundle (`esbuild …`) stays with the run after
 * it. A build is every later part's, not the next one's alone: a part may land in another shard, or on the Mac, than
 * the one after the build (test-host-exit-hold went to the Mac without the `build:electron` before it). A chain's
 * seconds are shared equally among its parts until they're measured.
 */
export function parts([seconds, command]) {
  const workspace = /^npm test -w (@mako\/[\w-]+)$/.exec(command)
  if (workspace) return workspaceParts(seconds, command, workspace[1])
  const match = /^((?:\w+=\S+ )*)npm run (?:-s )?(test:[\w:-]+)$/.exec(command)
  const body = match && scripts[match[2]]
  if (!body || !body.includes(" && ")) return [{ seconds, command, builds: [], script: match?.[2] ?? command }]
  const [env, script] = [match[1], match[2]]
  const units = []
  let builds = [], bundle = ""
  for (const part of body.split(" && ")) {
    if (BUILD.test(part)) builds.push(part)
    else if (part.startsWith("esbuild ")) bundle = `${part} && `
    else {
      const nested = /^npm run (?:-s )?(test:[\w:-]+)$/.exec(part)
      const found = nested ? parts([0, `${env}npm run ${nested[1]}`]) : [{ command: `${scoped(env, part)}${bundle}${part}`, builds: [], script }]
      for (const unit of found) unit.builds = [...builds, ...unit.builds.filter((each) => !builds.includes(each))]
      units.push(...found)
      bundle = ""
    }
  }
  return units.map((unit) => ({ ...unit, seconds: Math.max(1, Math.round((seconds || DEFAULT_SECONDS) / units.length)) }))
}

/** What a test reads when it honours a variable a step sets: `MAKO_TEST_HARNESSES` and `CASES` split one test. */
const READS = { MAKO_TEST_HARNESSES: "TESTED_HARNESSES", CASES: "runCases" }

/**
 * A step's environment as `part` takes it: a splitting variable only for a test that reads it, so a part that runs in
 * full anyway runs once, not in each of the step's splits.
 */
function scoped(env, part) {
  const file = /\bscripts\/[\w./-]+\.(?:ts|mjs|tsx)\b/.exec(part)?.[0]
  const text = file && existsSync(file) ? readFileSync(file, "utf8") : undefined
  return env.split(" ").filter((each) => {
    const name = each.split("=")[0]
    return !(name in READS) || text?.includes(READS[name])
  }).join(" ")
}

/** A workspace's `npm test` chain taken apart the same way, each part run from the workspace's folder. */
function workspaceParts(seconds, command, name) {
  const folder = `packages/${name.slice("@mako/".length)}`
  const body = JSON.parse(readFileSync(new URL(`../${folder}/package.json`, import.meta.url), "utf8")).scripts?.test
  if (!body?.includes(" && ")) return [{ seconds, command, builds: [], script: command }]
  const units = []
  let builds = []
  for (const part of body.split(" && ")) {
    if (BUILD.test(part)) builds.push(`cd ${folder} && ${part}`)
    else {
      units.push({ command: `cd ${folder} && ${part}`, builds: [...builds], script: command })
    }
  }
  return units.map((unit) => ({ ...unit, seconds: Math.max(1, Math.round((seconds || DEFAULT_SECONDS) / units.length)) }))
}

/** Every step's parts, each part once: a part two chains share runs in the first. */
/** Splits by a test's own cases (`runCases`) or the variable it reads, each about half its time (measured 2026-12-05). */
const CASE_SPLITS = {
  // fin-move took 52 s for one harness: the moves and their reviews, then grants, pins, attaching, reading and the pairs.
  ...Object.fromEntries(["claude", "codex", "cursor", "grok", "opencode", "devin"].map((harness) => [`MAKO_TEST_HARNESSES=${harness} tsx scripts/test-fin-move.ts`, ["CASES=onePath,refusals,landing,reviewed", "CASES=grantsAndQuestions,pinsAndStops,callersShareIt,attaching,reading,everyPair"]])),
  // orch-comms took 63 s, plainThreads nearly half of it.
  "tsx scripts/test-orch-comms.ts": ["CASES=compactAnswers,finishedLines,wholeReports,replyDigest,doors,digestTwins,manyReports,shiver,apexes,apexesKept", "CASES=plainThreads"],
  // cut-question took 69 s, an ending a host and a world of its own.
  "tsx scripts/test-cut-question.ts": ["MAKO_CUT_ENDINGS=continued,unverified", "MAKO_CUT_ENDINGS=asked,verified", "MAKO_CUT_ENDINGS=closing,stranded"],
}

/**
 * Parts run as several, each with an environment its test reads (`CASES`, `MAKO_TEST_HARNESSES`), so one long test
 * spreads over shards: test-watch-backend's four native cases took 6, 14, 58 and 29 s, one part of 108 to 138 s.
 */
const SPLITS = {
  ...CASE_SPLITS,
  "tsx scripts/test-watch-backend.ts": ["CASES=silentCanary", "CASES=degradedFseventsd", "CASES=sharedChildAndCrash,probesShareTheChild,warmedChild,lateCanary", "CASES=deadRootBeside"],
  // The host's scripts under each runtime, a third at a time (`test-host.ts`'s `TESTS`): each runtime took 82 s whole.
  // test-cloud-account (75 s) in three shares of its tests (`lib/test-share.ts`), the rest of the scripts in thirds.
  ...Object.fromEntries(["electron", "node"].map((runtime) => [`MAKO_TEST_HOST_EXCEPT=scripts/test-keychain-safe-storage.ts tsx scripts/test-host.ts --runtime ${runtime}`, [...["1/3", "2/3", "3/3"].map((share) => `MAKO_TEST_HOST_SCRIPTS=scripts/test-cloud-account.ts MAKO_TEST_SHARE=${share}`), ...thirds(hostScripts().filter((script) => script !== "scripts/test-cloud-account.ts")).map((scripts) => `MAKO_TEST_HOST_SCRIPTS=${scripts.join(",")}`)]])),
}

/** Parts run as several by the arguments the test takes: test-orch-recovery's scenarios (84 s whole), `raced` with one. */
const ARG_SPLITS = {
  "tsx scripts/test-orch-recovery.ts": ["loop raced", "apex quit power"],
}

/** The scripts `test-host.ts` runs, from its own list, but the Mac's Keychain test. */
function hostScripts() {
  const listed = /const TESTS = \[([^\]]*)\]/.exec(readFileSync(new URL("test-host.ts", import.meta.url), "utf8"))?.[1] ?? ""
  return [...listed.matchAll(/"(scripts\/[\w./-]+)"/g)].map(([, script]) => script).filter((script) => script !== "scripts/test-keychain-safe-storage.ts")
}

/** `items` in three runs of about equal length, in order. */
function thirds(items) {
  const size = Math.ceil(items.length / 3)
  return [0, 1, 2].map((at) => items.slice(at * size, (at + 1) * size)).filter((part) => part.length)
}

/** `unit` as the parts `SPLITS` makes of it; a test that doesn't read the variable runs once, as it is. */
function split(unit) {
  const args = ARG_SPLITS[unit.command]
  if (args) return args.map((each) => ({ ...unit, command: `${unit.command} ${each}`, seconds: Math.round(unit.seconds / args.length) }))
  const ways = SPLITS[unit.command]
  if (!ways) return [unit]
  return ways.map((env) => ({ ...unit, command: `${scoped(`${env} `, unit.command)}${unit.command}`, seconds: Math.round(unit.seconds / ways.length) }))
}

/**
 * What a part runs, however it's spelled, so a file two steps name runs once: `npx tsx` is `tsx`, an `npm run` of a
 * script that is one command is that command, and a workspace's `cd packages/x && node test/y.mjs` is the same file
 * named from the top. Its variables, tsconfig and arguments stay part of it. Compared by text alone, twelve files ran
 * twice on every pull request (test-cloud-sign-ins, test-host-liveness, test-owned-files, test-package-links and others).
 */
function runKey(command) {
  const [, env = "", rest] = /^((?:\w+=\S+ )*)(.*)$/.exec(command)
  const script = /^npm run (?:-s )?([\w:-]+)$/.exec(rest)?.[1]
  let run = script && scripts[script] && !scripts[script].includes(" && ") ? scripts[script] : rest
  const workspace = /^cd (packages\/[\w-]+) && (\w+) (?:(--\S+ )*)(test\/\S+)(.*)$/.exec(run)
  if (workspace) run = `${workspace[2]} ${workspace[3] ?? ""}${workspace[1]}/${workspace[4]}${workspace[5]}`
  return `${env}${run.replace(/^npx tsx /, "tsx ")}`
}

export function units(steps, mac = false) {
  const seen = new Set()
  const own = (unit) => MAC_PARTS.some((rule) => rule.test(unit.command)) === mac
  const linux = STEPS.flatMap((step) => parts(step)).flatMap(split)
  // A file test-host.ts runs under both runtimes runs there alone: test-cloud-account (75 s), test-file-open and
  // test-git-push ran a third time as parts of their npm scripts.
  for (const script of hostScripts()) seen.add(`tsx ${script}`)
  const once = (unit) => !seen.has(runKey(unit.command)) && seen.add(runKey(unit.command))
  return (mac ? [...MAC_STEPS.flatMap((step) => parts(step)), ...linux.filter(own)] : linux.filter(own)).filter(once)
    .map((unit) => (MEASURED[unit.command] === undefined ? unit : { ...unit, seconds: MEASURED[unit.command] }))
}

/**
 * Each part's seconds as CI last measured it (`scripts/ci-gate-times.json`), which sizes the shards in place of a
 * chain's median shared among its parts. `--learn` reads a run's logs on stdin and prints the file anew.
 */
const MEASURED = JSON.parse(readFileSync(new URL("./ci-gate-times.json", import.meta.url), "utf8"))

/**
 * `steps` in `count` shards, longest first onto the shard with the least so far, each shard in the steps' own order;
 * `start` is what each shard holds already.
 */
export function shards(steps, count, start = []) {
  // A step is a part here: `[seconds, …]` first.
  const load = Array.from({ length: count }, (_, at) => ({ seconds: start[at] ?? 0, picked: [] }))
  const order = steps.map((step, index) => ({ step, index })).sort((a, b) => (b.step.seconds || DEFAULT_SECONDS) - (a.step.seconds || DEFAULT_SECONDS) || a.index - b.index)
  for (const { step, index } of order) {
    const lightest = load.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best))
    lightest.seconds += step.seconds || DEFAULT_SECONDS
    lightest.picked.push(index)
  }
  return load.map((shard) => ({ seconds: shard.seconds, steps: shard.picked.sort((a, b) => a - b).map((index) => steps[index]) }))
}

const argv = process.argv.slice(2).filter((arg) => arg !== "--pr")
/** A pull request's run, which leaves out `MAIN_ONLY`. */
const pr = process.argv.includes("--pr")
const mac = argv[0] === "--mac"
const args = argv.slice(mac ? 1 : 0)
if (args[0] === "--learn") {
  const learned = { ...MEASURED }
  for (const [, command, seconds] of readFileSync(0, "utf8").matchAll(/(?:passed|FAILED): (.+) in (\d+) s$/gm)) learned[command] = Number(seconds)
  console.log(JSON.stringify(Object.fromEntries(Object.entries(learned).sort(([a], [b]) => a.localeCompare(b))), null, 2))
  process.exit(0)
}
const listed = mac ? MAC_STEPS : STEPS
/**
 * Each shard runs `LANES` of its parts at once: most of them wait on timers and child processes rather than the CPU,
 * so two at a time on a 2-vCPU runner took about half as long. Linux runners have 4 vCPUs now, and three lanes there
 * keep a pull request to 40 shards where two took 60: under load the runners, not the parts, were the wait (a probe's
 * gate shards waited 84 s for a runner at the median, 2026-12-05). A Mac's 3 cores keep two. A part's output is printed
 * whole when it ends.
 */
const LANES = Number(process.env.CI_GATE_LANES ?? (mac ? 2 : 3))
const isAlone = ({ command }) => ALONE.some((rule) => rule.test(command))
/**
 * A shard's `ALONE` parts run first, one after another, before either lane starts, and the plan charges their time to
 * every lane of their shard: placed among the lanes, test-resume-holds waited 61 s for its neighbour to finish and then
 * held that lane idle for its own 30 s, and its shard took 3 minutes where the plan said 83 s (run 43576192196).
 * The first lane of each shard lists them, ahead of its own parts.
 */
function lanesOf(count) {
  const all = units(listed, mac).filter((unit) => !pr || !mainOnly(unit))
  const solo = shards(all.filter(isAlone), count)
  const lanes = shards(all.filter((unit) => !isAlone(unit)), count * LANES, solo.flatMap(({ seconds }) => Array(LANES).fill(seconds)))
  return lanes.map((lane, at) => (at % LANES === 0 ? { ...lane, steps: [...solo[at / LANES].steps, ...lane.steps] } : lane))
}
if (args[0] === "--plan") {
  const count = Number(args[1])
  const lanes = lanesOf(count)
  for (let index = 0; index < count; index += 1) {
    const own = lanes.slice(index * LANES, (index + 1) * LANES)
    console.log(`shard ${index + 1}: ${Math.max(...own.map((lane) => lane.seconds))} s, ${own.reduce((sum, lane) => sum + lane.steps.length, 0)} steps`)
    own.forEach((lane, at) => console.log(`  lane ${at + 1}, ${lane.seconds} s\n    ${lane.steps.map((step) => `${step.seconds} ${step.command}`).join("\n    ")}`))
  }
  process.exit(0)
}
const needsOnly = args[0] === "--needs"
const [shard, count] = args.slice(needsOnly ? 1 : 0).map(Number)
if (!Number.isInteger(shard) || !Number.isInteger(count) || shard < 1 || shard > count) {
  console.error("Use: node scripts/ci-gate.mjs [--mac] [--needs] <shard> <shards>, or [--mac] --plan <shards>")
  process.exit(2)
}

/** What a part needs installed first (`NEEDS`), unless `NEEDS_NOTHING` says it needs nothing. */
const needOf = ({ script, command }) =>
  NEEDS[script] && !NEEDS_NOTHING.some((rule) => rule.test(command)) ? NEEDS[script] : NEEDS_BY_FILE.find(([rule]) => rule.test(command))?.[1]
// A part that needs an install goes last in its lane, so the lane's other parts run while it installs.
const planned = lanesOf(count).slice((shard - 1) * LANES, shard * LANES).map((lane) => lane.steps)
const first = planned.flat().filter(isAlone)
const lanes = planned.map((steps) => steps.filter((step) => !isAlone(step)).toSorted((a, b) => Number(Boolean(needOf(a))) - Number(Boolean(needOf(b)))))
const picked = [...first, ...lanes.flat()]
if (needsOnly) {
  console.log([...new Set(picked.map(needOf).filter(Boolean))].join(" "))
  process.exit(0)
}
/**
 * Each install runs beside the lanes' parts, and only a part that needs it waits for it: awaited first, apt's ffmpeg
 * (17 to 45 s) held every test of the 20 shards that picked a recording part, and decided pr-gate's time (run
 * 43564312836: 8 of the 9 slowest shards installed it; shard 31's 145 s held 45 s of it). They start once the shard's
 * `ALONE` parts are done, not with them: started at once, dpkg and the video helper's compile ran on both of a
 * runner's cores while a part measured the clock "alone", and a test of the loop read it held 272 ms where
 * alone it reads 17 to 40 (main, 2026-11-20, shard 7: the install took the shard's first 39 s, the part its first 3).
 */
const installing = new Map()
function install(need) {
  if (!installing.has(need)) {
    installing.set(need, (async () => {
      let output = ""
      const began = Date.now()
      const code = await runSuite("bash", ["-c", INSTALL[need]], { limitMs: 5 * 60_000, quietMs: 5 * 60_000, write: (text) => { output += text } })
      const via = output.match(/^install-via: (\S+)$/m)?.[1] ?? "nothing"
      console.log(`::group::install ${need}\n${output}::endgroup::\n${code === 0 ? "installed" : "INSTALL FAILED"}: ${need} in ${Math.round((Date.now() - began) / 1000)} s, via ${via}`)
      return code
    })())
  }
  return installing.get(need)
}

// The suites assert Mako's sentences as a Mac says them, as checks.yml sets for CI: without it a gate run on a Linux
// machine of one's own failed test:protocol where the host says "this computer" (`@mako/protocol/computer-words`).
process.env.MAKO_COMPUTER_WORDS ??= "mac"
// Parts run their scripts' tools as npm would, from the repository's own bin.
process.env.PATH = `${new URL("../node_modules/.bin", import.meta.url).pathname}:${process.env.PATH}`
// Every Electron a part starts on a Linux runner composites in software from the start: there's no GL, and Chromium's
// fall back from its GPU process refused a renderer's shared images, failing a screenshot (`electron-software-gl.mjs`).
if (process.platform === "linux") process.env.ELECTRON_OVERRIDE_DIST_PATH = softwareGlElectron(join(process.env.RUNNER_TEMP ?? tmpdir(), "mako-electron-software-gl"))
/** Each build once a shard, shared by its lanes; a failed one is tried again by the next part that needs it. */
const building = new Map([...BUILT].map((build) => [build, Promise.resolve(0)]))
function build(command) {
  if (!building.has(command)) {
    building.set(command, (async () => {
      let output = ""
      const code = await runSuite("bash", ["-c", command], { limitMs: STEP_MS, quietMs: QUIET_MS, write: (text) => { output += text } })
      console.log(`::group::build: ${command}\n${output}::endgroup::\n${code === 0 ? "built" : "BUILD FAILED"}: ${command}`)
      if (code !== 0) building.delete(command)
      return code
    })())
  }
  return building.get(command)
}

/** Lanes share the shard; a part `ALONE` names waits until no other part runs, and none starts while it does. */
let running = 0
let alone = false
const turns = []
async function enter(solo) {
  while (alone || (solo && running > 0)) await new Promise((next) => turns.push(next))
  running += 1
  alone = solo
}
function leave() {
  running -= 1
  alone = false
  for (const next of turns.splice(0)) next()
}

const results = []
const began = Date.now()
/** What runs now, said as it starts, every minute while it runs, and into the evidence folder, which a cancelled job uploads too. */
const now = new Map()
const evidence = process.env.MAKO_TEST_EVIDENCE
if (evidence) mkdirSync(evidence, { recursive: true })
function progress(line) {
  const stamped = `[gate ${Math.round((Date.now() - began) / 1000)} s] ${line}`
  console.log(stamped)
  if (evidence) appendFileSync(join(evidence, `gate-${mac ? "mac-" : ""}${shard}-progress.log`), `${stamped}\n`)
}
const heartbeat = setInterval(() => {
  if (now.size) progress(`running: ${[...now].map(([command, at]) => `${command} (${Math.round((Date.now() - at) / 1000)} s)`).join("; ")}`)
}, 60_000)
heartbeat.unref()
async function lane(steps) {
  for (const step of steps) {
    const { command, builds, script } = step
    if (Date.now() - began > SHARD_MS) {
      progress(`not started, the shard is past ${SHARD_MS / 60_000} minutes: ${command}`)
      results.push({ command, code: null, seconds: 0 })
      continue
    }
    // A part's seconds are its builds' and its own, not a wait for the shard to itself (`ALONE`), which counted once made
    // test-git-helper read 116 s where it takes 37: `--learn` reads them, and the plan would size shards by the wait.
    let busy = 0
    let at = Date.now()
    let code = 0
    for (const each of builds) if ((code = await build(each)) !== 0) break
    let output = ""
    const write = (text) => { output += text }
    busy += Date.now() - at
    // What it waits for an install isn't its own time either.
    const need = needOf(step)
    const installWait = Date.now()
    if (code === 0 && need && (code = await install(need)) !== 0) write(`${need} didn't install; see "install ${need}" above\n`)
    const installed = Math.round((Date.now() - installWait) / 1000)
    const waiting = Date.now()
    await enter(ALONE.some((rule) => rule.test(command)))
    const waited = Math.round((Date.now() - waiting) / 1000)
    at = Date.now()
    now.set(command, at)
    progress(`started: ${command}`)
    try {
      if (code === 0) code = await runSuite("bash", ["-c", command], { limitMs: STEP_MS, quietMs: QUIET_MS, write })
    } finally {
      now.delete(command)
      leave()
    }
    const diagnose = code !== 0 ? ON_FAILURE[script] : undefined
    if (diagnose) await runSuite("bash", ["-c", diagnose], { limitMs: 3 * 60_000, quietMs: 3 * 60_000, write })
    if (code === null) progress(`HUNG: ${command}; its processes are listed in its output below`)
    const seconds = Math.round((busy + Date.now() - at) / 1000)
    console.log(`::group::${command}\n${output}::endgroup::\n${code === 0 ? "passed" : "FAILED"}: ${command} in ${seconds} s${installed ? `\n(it waited ${installed} s for ${need} to install)` : ""}${waited ? `\n(it waited ${waited} s for its shard to itself)` : ""}`)
    results.push({ command, code, seconds })
  }
}
// The measuring parts first, alone, then the installs and the lanes side by side. A measuring part that needs an install
// goes last, still alone, so its install runs beside the lanes: run first, test-control-recording-idle held its Mac
// shard idle 56 s while Homebrew installed FFmpeg (2026-12-05).
await lane(first.filter((step) => !needOf(step)))
for (const need of new Set(picked.map(needOf).filter(Boolean))) void install(need)
await Promise.all(lanes.map(lane))
await lane(first.filter((step) => needOf(step)))
clearInterval(heartbeat)

const failed = results.filter(({ code }) => code !== 0)
const lines = [
  `### ${mac ? "mac " : ""}gate, shard ${shard} of ${count}: ${failed.length ? `${failed.length} failed` : "passed"}`,
  "",
  "| step | exit | seconds |",
  "|---|---|---|",
  ...results.map(({ command, code, seconds }) => `| \`${command}\` | ${code ?? "none"} | ${seconds} |`),
  "",
  // What the seal did for this shard, by name only: a green shard that ran unsealed would say so here.
  `Seal: ${sealSummary()}`,
]
console.log(lines.join("\n"))
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`)
process.exit(failed.length ? 1 : 0)
