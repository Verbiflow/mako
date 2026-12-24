import { chainTo, hostGraph, staticallyLoaded } from "./lib/host-graph.mjs"

/**
 * What Electron's main process loads before it opens a window: every file reached from electron/client-main.ts by
 * static imports. Main is a client of the host (AGENTS.md, "Layers"): it needs the wire's contracts, the host's base and
 * the transport's client end, never what runs agents. It reaches a package by the sub-path that names what it uses,
 * never through a package's whole entry (`packages/<name>/src/index.ts`) or a host domain's
 * (`packages/host/src/<domain>/index.ts`), each of which loads the domain's every part: the sessions package's entry
 * put every harness's tool names into main's start, and the application domain's put Git and the model SDKs' loaders
 * there, 0.49 MiB of the 1.00 MiB main read before its first window (docs/audits). Load what a desktop handler needs
 * only when the host first asks for it (`desktop-answers-electron.ts`).
 */
const entry = "electron/client-main.ts"
const inputs = await hostGraph(entry)
const parent = staticallyLoaded(inputs, entry)
/** An entry that gathers other files; a package that is one file (`@mako/lazy`) is only itself. */
const gathers = (file) => inputs[file]?.imports.some((item) => !item.external && item.kind === "import-statement")
const entries = [...parent.keys()].filter((file) => (/^packages\/[^/]+\/src\/index\.ts$/.test(file) || /^packages\/host\/src\/[^/]+\/index\.ts$/.test(file)) && gathers(file))
for (const file of entries)
  console.error(`${file} loads with Electron's main process, through ${chainTo(parent, file)}. Import what main uses by its own sub-path, or load it with import() where the host first asks for it.`)

/**
 * Every call's schemas (`host-call-inputs.ts`, 190 KB, the largest file main read at start): main checks only the
 * calls it answers or acts on itself (`desktop-call-inputs.ts`) and registers the rest by name (`host-channels.ts`),
 * for the host to check.
 */
const KEPT_OUT = {
  "packages/host/src/contracts/host-call-inputs.ts": "Main checks its own calls with desktop-call-inputs.ts and names the rest from host-channels.ts.",
  /** The secret store, with `@mako/protocol/borrow` and its records (125 KB): main needs only its errors and a key's id. */
  "packages/host/src/base/secrets.ts": "Main takes the store's errors and a data key's id from secret-basics.ts; the data key loads the store with import() at a rotation.",
}
const kept = Object.keys(KEPT_OUT).filter((file) => parent.has(file))
for (const file of kept)
  console.error(`${file} loads with Electron's main process, through ${chainTo(parent, file)}. ${KEPT_OUT[file]}`)

/**
 * What main's start reads, from sources (comments included): 121 files and 865 KiB once the schemas left (1,033 KiB
 * with them), with a few files and KB to spare, so what grows it says so here and the budget moves on purpose.
 * 897,000: the host's channel list, its gateway list and its replay policy grow with each new host call
 * (`mako:api-run-start` took it 206 bytes past 896,000). 898,000: `mako:account-check-key`, a pasted key's models listed
 * before it's kept, in the channel list and the replay policy (90 bytes past 897,000). 899,000: `mako:appearance-get`
 * and `mako:appearance-set`, an agent's read and change of the person's look. 900,000: a command's Session proof, sent
 * in a header and kept with its call (`SESSION_PROOF_HEADER`, `hostSocketCall`). 901,000: `mako:place-version` and
 * `mako:device-follow`, the other devices brought along to this build by themselves (`DeviceFollow`). 902,000:
 * `mako:set-update-automatic`, Settings' switch for building and installing by itself, and the bundle saying how it was
 * built (`makoBuild.from`, `makoBuild.automatic`). 907,000: Quit leaving Mako in the macOS menu bar, which main does
 * itself (closing to it, the Dock icon, following the host out); the menu bar's own module, its icons and its lifecycle
 * reads load with import() past the first window. 908,000: `control-pointer`, the agent's next pointer move on a watched
 * tab, in the host's events and the preview contract the live view draws it from. 909,000: `agent-pointer`, the
 * desktop channel's method for the agent's pointer on the person's screen, whose params main parses; the overlay itself
 * loads with import() at an agent's first native action. 910,000: a keychain read that ran out of time or found the
 * keychain locked is told from one it refused (`securityReadFailure`), so a message waits for the keychain to read
 * instead of failing. 911,000: `mako:notice-route`, where an ask goes from this Mac, in the channel list and the replay
 * policy, and the banner helper's answer read by main and the host from one contract; the permission card loads with
 * import() at the first ask for the grants. 916,000 and 125 files: `agent-drive` and the `drive` frame, the glow and
 * Stop around a window an agent drives and the person's pause, whose params and frames main parses, with the drive's
 * small contract (`native-drive.ts`) beside the preview's; its overlay loads with import() at the first drive. 126 files:
 * `probe-programs.ts`, the list of probes the host routes to its probe child and the child runs, out of
 * `host-command.ts` so the child reads the same list without loading the host's command module. 127 files:
 * `base/crash.ts` reads a report with `base/json-values.ts` (1.5 KB) rather than its own copy of the same four
 * helpers, so the bytes fell as the count rose by one. 917,000: `PROVIDER_MARK`, which main leaves out of the
 * environment it starts the installed host with, and the reap that ends an earlier host's agent with its whole group.
 * 794,000 and 125 files: main named two of the secret store's errors and opened the data key through `secrets.ts`, which
 * brought the store and `@mako/protocol/borrow` (the grants and leases it seals records to, with its records) into the
 * start, 125 KB main never ran; those errors and a key's id are `secret-basics.ts` now, and the data key loads the store
 * with import() at a rotation (main had reached 918,016 bytes, past 917,000, with a command's awake limit). 795,000:
 * `mako:apex-between` declared a read in the replay policy, so an Apex's Overview isn't asked who calls (~100 ms a call;
 * 12 bytes past 794,000), and a device's own screen watched over its direct route (`watchRuntime`,
 * `RuntimeMediaHandler`) in the protocol's session, with `mako:screen-view-read` beside `mako:control-video` as a call
 * whose answer crosses as bytes (`VIDEO_READS`).
 * 788,000 and 124 files: the updater's state is `update-state.ts`, apart from the usage schemas main never reads
 * (`automations-usage-updates.ts`, 7.6 KB); main had reached 794,131 bytes with the person's home that keeps a
 * sandbox desk's state out of `~/.mako` (`personsHome`). 789,000: a device's screen watched over its direct route
 * (above) took that to 788,669 bytes. 728,000 and 121 files: the Appshot shortcut's holder, its checks and the system
 * shortcuts it reads (64 KB) load with import() when a window first asks for the shortcut, and `launch-steps.ts` times
 * each step of the launch. 729,000: a history page sent as what changed of it (`BASE_PATCH_LIVE_FORM`), the form a
 * window and a host over a direct route say they read, in the forms and the event lines main relays. 730,000: a
 * follower's place on each route (`StreamCursor.places`, `resumeOn`) and `mako:direct-tail` in the channel list, the
 * gateway's and the replay policy, so a move between routes resumes rather than reading again (320 bytes past 729,000).
 * 731,000: the owner's number on each update and notice (`n`, `NUMBERED_PARAM`), read by the same cursor on both routes,
 * so a follower resumes either route from its last update (30 bytes past 730,000).
 */
const BUDGET = { files: 121, bytes: 731_000 }
const bytes = [...parent.keys()].reduce((total, file) => total + (inputs[file]?.bytes ?? 0), 0)
const over = parent.size > BUDGET.files || bytes > BUDGET.bytes
if (over)
  console.error(`Electron's main process now starts on ${parent.size} files, ${bytes} bytes of source (budget ${BUDGET.files} files, ${BUDGET.bytes} bytes). Load what isn't needed before the first window with import(), or raise the budget in scripts/check-main-start-set.mjs and say why.`)
if (entries.length || kept.length || over) process.exit(1)
console.log(`main start set: ${parent.size} files, ${(bytes / 1024).toFixed(0)} KiB of source, no package or domain entry, no call schemas but its own`)
