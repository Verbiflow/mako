import { execFile, execFileSync, spawn } from "node:child_process"
import { closeSync, existsSync, openSync } from "node:fs"
import { createRequire } from "node:module"
import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir, networkInterfaces, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { promisify } from "node:util"
import { parseArgs } from "node:util"
import WebSocket from "ws"
import { z } from "zod"
import { invokeRuntime, runtimeInfo } from "@mako/host/transport/connection"
import { hostCommand, runtimeLocation } from "@mako/host/transport/service"
import { assertOwnHarnessStores, proofDataRoot } from "./lib/proof-host.ts"
import { scratchHostHome, standInHostHome } from "./scratch-harness-home.ts"
import { activeSeal, allowed } from "./lib/harness-seal.mjs"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import type { JsonObject } from "@mako/host/contracts/json"
import type { RuntimeValue } from "@mako/host/contracts/runtime"
import { isHostReconnectingError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { holdHostLease } from "@mako/host/base/host-idle"
import { openCodeStandIn } from "./scripted-harness-env.ts"

/**
 * 4.4's live proof: a Thread of this Mac's own host moved to the cloud, on each harness, through the calls the window
 * makes. For each harness it:
 *
 * 1. starts a Thread in its own worktree of a public repository, and has the agent write a file there;
 * 2. adds a commit and a staged file of its own, so the move carries all three kinds of change;
 * 3. asks for a move while a turn runs, which must be refused with nothing moved, and the turn must still finish here;
 * 4. moves the Thread, asks again under the same move id (the same answer, nothing done twice), and reads each step's
 *    time from the move's plan;
 * 5. sends a turn that now runs on the cloud machine: the agent must say from memory what it wrote (the same native
 *    session), and its commands' own output must show the files, the commit and the Mac's path.
 *
 * With `--handoff <harness>`, a Thread of that harness is then handed off while its agent runs a long command: the
 * turn must pause here, go on and finish on the machine, and the file it wrote there come back with the Thread.
 *
 * Prints no secret; writes a JSON report. The Threads stay, on their cloud machines, to be looked at, and so does the
 * project their worktrees were made from, so any of them can come back: in the data root on a host of its own.
 *
 *   npx tsx scripts/prove-cloud-moves.ts --data-root <dir> (--spawn-host --cloud <url> | --scratch-host) [--harness claude …] [--report <file>]
 *   npx tsx scripts/prove-cloud-moves.ts --data-root <dir> --spawn-host --cloud <url> --stand-in [--project <folder>] [--report <file>]
 *
 * With `--stand-in` every turn is the scripted model's, on OpenCode, in a host holding no sign-in of the person's, so
 * it runs without the real-model opt-in, on Windows as on a Mac. Its data root must be in a folder the launch guard's
 * seal lets a host keep (the temporary folder, say): a host started outside one is moved into the seal's own home. On
 * Windows, a host of its own has no harness builds: name a folder holding OpenCode's in `MAKO_HARNESS_BUILDS`.
 *
 * Only ever on a host of its own, never this Mac's own Mako: a proof's Threads, sessions and worktrees would be the
 * person's. `--data-root <dir>` names that host's data root; with `--spawn-host` the run starts it there from this
 * checkout's build, screenless, its cloud `--cloud <url>`, for an end-to-end run beside a local cloud; with
 * `--scratch-host` it's one already running (a packaged app's, started by `PackagedApp`). Either way its harnesses run in
 * a home of its own (`scratchHostHome`): their sessions land there, never in the person's `~/.claude` and the like,
 * which the person's Mako lists. The run checks it before anything else: the host's catalog may list nothing from the
 * person's harness stores. A host that isn't signed in is asked to sign in, and the page it waits on
 * is printed on a line of its own (`SIGN IN <url>`) for whoever plays the person; the run goes on once the account is
 * signed in with the cloud.
 *
 * A host of its own shares each harness's sign-in with its cloud as access alone (`accessOnly`): its machines run the
 * harnesses signed in as this Mac is, and the throwaway cloud is never given a refresh token, so nothing there can
 * rotate the sign-in this Mac and Mako Cloud hold. Step 5 reads the machine's side from the conversation's history as
 * the machine serves it (the session's records arrived and its native session resumed there). Then it opens a new tab
 * in the cloud Thread and forks it, each a turn on the machine (`--tab-harness`), brings the Thread back, and has the
 * moved conversation, the tab and the fork each recall here what it said, in the same native sessions.
 */
const { values } = parseArgs({
  options: {
    harness: { type: "string", multiple: true },
    repository: { type: "string", default: "https://github.com/octocat/Hello-World" },
    report: { type: "string" },
    "data-root": { type: "string" },
    "spawn-host": { type: "boolean", default: false },
    /**
     * The host at `--data-root` is a scratch one already running (a packaged app's, started on a profile of its own):
     * its own-host steps run, and it stays signed in when the run ends, for whoever drives it next.
     */
    "scratch-host": { type: "boolean", default: false },
    /**
     * The main proof's moves go to one of the person's own machines instead of the cloud's: that device's ID, a Linux
     * machine set up to run cloud Threads ("Run cloud Threads here" on). Its way back is the same.
     */
    "to-device": { type: "string" },
    cloud: { type: "string" },
    /**
     * On a host of its own: the harness of the new tab and the fork begun in the cloud, each running a turn on the
     * machine. The Thread's own by default.
     */
    "tab-harness": { type: "string" },
    /**
     * At the end, the cloud's machine places, filled: that many cloud conversations are started (OpenCode, which runs
     * unsigned), then a move of a Thread back here must be refused at once, saying the cloud is full, never queued.
     */
    "full-cloud": { type: "string" },
    /**
     * At the end, a Thread of this harness handed off mid-turn (rule 2 of moves): its agent runs a long command, the
     * move pauses the turn, and the turn must go on and finish on the machine; then it comes back with what it wrote.
     */
    handoff: { type: "string" },
    /**
     * Seconds the handoff's Thread works before it's handed off, once kept ready: long enough (a machine's grace and its
     * boot) and the cloud Thread standing by has started, warmed and paused, as it has by the time a lid closes.
     */
    "handoff-wait": { type: "string" },
    /**
     * What hands the Thread off: `asked` (the move's own call, by default), `quit` (the person quits the app: Cmd+Q in
     * its window, then "Hand off to the cloud and quit" in the sheet, through `--devtools`, the window's DevTools page
     * socket), or `sleep` (the person closes the lid; the run says when, and waits for the handoff the sleep makes).
     */
    "handoff-by": { type: "string", default: "asked" },
    /**
     * A Thread of its own, moved to the cloud with a tab begun there, whose tab is then forked this many times on its
     * machine, each fork checked to be in a Session of its own (the Mac and the machine naming it alike). Left in the
     * cloud, so turnless forks never ride a way back.
     */
    "fork-burst": { type: "string" },
    /**
     * This many Threads, each moved onto a machine of its own, whose agent runs a fresh process printing a random UUID
     * and the kernel's view of the machine: no two machines cloned from one image may draw the same randomness.
     */
    entropy: { type: "string" },
    devtools: { type: "string" },
    /**
     * A Thread of this harness in a project whose recipe carries `.env` (a dummy value) and whose app reads it: copied
     * to the account's store with the person's word, its app started on the machine reads it; back here it's
     * unchanged; changed here, the next move's app reads the new one; removed from the cloud, the next start says the
     * named secret is missing. The values are written to `carried-values.txt` beside the report, for grepping logs.
     */
    carried: { type: "string" },
    /**
     * A Thread of this harness in a project of its own, moved to the cloud, whose project is then moved away on this
     * Mac: the way back must be refused before the cloud is asked anything, naming the project, the Thread going on in
     * the cloud (a turn runs there); then, brought back with the folder the project moved to, it comes back into its
     * worktree at the same folder, with what it wrote.
     */
    "project-gone": { type: "string" },
    /**
     * A Thread of this harness moved to the cloud, a turn run there, then archived from this Mac as the sidebar does:
     * the cloud ends it (its machine packs and goes), a call to it is refused, asked again nothing is done twice, and
     * restored it comes back here with what it wrote in the cloud. Prints `ARCHIVED <cloud Thread>` and `RESTORED
     * <cloud Thread>` as each lands, for a second device to watch the account's list say so.
     */
    archive: { type: "string" },
    /**
     * Every kind of Thread a move takes, on each harness named (repeat the flag): a Thread in the project's main
     * checkout, whose agent wrote files outside the project, moved in one step (onto its own branch first, only its own
     * changes leaving the main checkout); a turn in the cloud reads and changes what it carried; the Mac's worktree
     * follows that turn; the person then changes the worktree and an outside file here, so following stops; another
     * turn in the cloud; back, the person's changes merged with the cloud's, the file both changed in conflict, the
     * outside file the person changed kept and the cloud's waiting beside; and a turn here hears how it landed.
     */
    "every-kind": { type: "string", multiple: true },
    /**
     * A Thread of this harness in a project folder of two repositories (the run's repository and `--second-repository`),
     * one worktree each on one branch: moved, a turn in the cloud reads and writes in both, and back, both come home.
     */
    several: { type: "string" },
    "second-repository": { type: "string", default: "https://github.com/octocat/Spoon-Knife" },
    /**
     * A private repository (its HTTPS URL), which this Mac clones with the person's Git sign-in and a cloud machine
     * clones with the GitHub access its gateway gives it for the repository: a Thread of `--private-harness` there is
     * moved; a turn in the cloud commits, pushes a branch and opens a pull request with the machine's own Git and `gh`
     * (seen here through this Mac's `gh`); it comes back with its commit; a turn runs here after. The pull request is
     * closed and its branch deleted as the proof ends. With `--scripted-opencode`, OpenCode's turns are scripted.
     */
    private: { type: "string" },
    "private-harness": { type: "string", default: "claude" },
    /**
     * `--every-kind opencode`'s turns answered by the scripted model (`scripts/scripted-model.ts`) rather than a free model,
     * which a run from one computer soon exhausts ("Free usage limit reached"). OpenCode reaches it through the clone's
     * own `opencode.json`, committed there before the Thread starts so its worktree and its machine have it too, at an
     * address of this computer's that a local cloud machine reaches.
     */
    "scripted-opencode": { type: "boolean", default: false },
    /**
     * `--scripted-opencode`'s model at this public address rather than one on this computer's network: for a deployed
     * cloud, whose machines can't reach this computer. Whatever serves the address forwards it to `--scripted-port` on
     * this computer's loopback, where the model listens.
     */
    "scripted-at": { type: "string" },
    "scripted-port": { type: "string" },
    /**
     * `--every-kind`'s Threads start in their own worktree rather than the main checkout: everything else as it is. For
     * a harness whose session can't go on in another folder from a scratch home, as OpenCode's can't while the person's
     * own OpenCode service runs on this Mac (its registry is in their home, so the scratch host can't tell it holds
     * nothing of the run's, and Mako forks the Thread onto its branch instead, which has no native session to move yet).
     */
    "every-kind-worktree": { type: "boolean", default: false },
    /**
     * A Thread of this harness whose session the machine's build may not read: once a turn here wrote it, its records
     * are made to name a build newer than any either side's Mako measured (`9.0.0`), as a person's own newer CLI would
     * write them. Moved, its conversation must go on on the machine from Mako's transcript, in a new session of the
     * harness, the line above the reply naming the build that wrote it; then it comes back and a turn runs here. Only
     * OpenCode's records are rewritten (its session row's `version`), so the harness is `opencode`, its turns scripted
     * (`--scripted-opencode`).
     */
    unreadable: { type: "string" },
    /**
     * The project the Threads take worktrees of, at this folder rather than one the run makes in its data root: a clone
     * of `--repository` made there if the folder doesn't exist yet, else the repository already there, as it is (its
     * unpushed commits, line endings and file modes included). For a project where a person's would be, such as a
     * Windows drive's folder with spaces and non-ASCII letters in its name.
     */
    project: { type: "string" },
    /**
     * Every turn of the main proof answered by the scripted model (`scripts/scripted-model.ts`), on OpenCode alone, its
     * host in a home holding none of the person's sign-ins (`standInHostHome`), so it needs no real-model opt-in. The
     * model listens on this computer's loopback, or on `--scripted-port` behind `--scripted-at` for a deployed cloud's
     * machines to reach.
     */
    "stand-in": { type: "boolean", default: false },
    /**
     * With `--spawn-host`: a desktop window on its host once it's signed in, for whoever records the proof, and with
     * `--carried` a pause while the Thread is in the cloud (`--pause <seconds>`, or until the data root's `continue` file).
     */
    desk: { type: "boolean", default: false },
    pause: { type: "string" },
    /**
     * A Thread of this harness moved to the cloud and left there, for another device to take (`--take`): prints `LEFT
     * <conversation> <token>`, the token being the line its first turn wrote.
     */
    leave: { type: "string" },
    /**
     * `<conversation>:<token>`, a Thread another device left in the cloud (`--leave`), taken here: into a worktree of
     * this run's project, its first turn's file with it, and a turn here after remembers the token.
     */
    take: { type: "string" },
    /**
     * A Thread of this harness whose commit holds `Readme` beside `README`, which a Windows or macOS disk holds as one
     * file: moved, the machine holds both; the way back must write nothing here that loses either.
     */
    "twin-names": { type: "string" },
    /**
     * A Thread of this harness working when this run's host goes off, killed as a lost power supply kills it: prints
     * `OFF <conversation> <token>`, waits for the data root's `back` file (another device continued it in the cloud
     * meanwhile, `--continue`), starts the host again on the same data root, and brings the Thread home with what it wrote.
     */
    "off-mid-turn": { type: "string" },
    /** `<conversation>:<token>`, a Thread whose device went off mid-turn (`--off-mid-turn`): continued in the cloud from here. */
    continue: { type: "string" },
  },
})
// With `--handoff` or `--fork-burst` alone, only that runs.
const ALONE = values.leave || values.take || values["twin-names"] || values["off-mid-turn"] || values.continue
const HARNESSES = values.harness?.length ? values.harness : ALONE ? [] : values["stand-in"] ? ["opencode"] : values.handoff || values["fork-burst"] || values.entropy || values.carried || values["project-gone"] || values.archive || values["every-kind"]?.length || values.several || values.private || values.unreadable ? [] : ["claude", "codex", "cursor", "opencode", "grok", "devin"]
if (values["stand-in"] && HARNESSES.some((harness) => harness !== "opencode")) throw new Error("--stand-in answers OpenCode alone: its host holds no sign-in for another harness")
if (values["stand-in"] && !values["spawn-host"]) throw new Error("--stand-in needs --spawn-host: the host it starts is the one with no sign-ins")
const dataRoot = proofDataRoot(values["data-root"], "the moves proof", { standIn: values["stand-in"] })
if (!values["spawn-host"] && !values["scratch-host"]) throw new Error("the moves proof needs --spawn-host or --scratch-host: a host of its own")
/**
 * Where the host answers, read for each call: on Windows a host draws its pipe for each start and publishes it under its
 * local application data (`runtimeLocation`), so it's known only once the host listens, and only from the same folder.
 */
const socket = () => runtimeLocation(dataRoot).socket
const client = randomUUID()
/** How the host this run spawned ended, once it has: a call it drops then says so, not only that it disconnected. */
let hostEnded: Promise<string> | undefined
const call = async (channel: string, args: unknown[]): Promise<RuntimeValue> => {
  // A call the host never received (its pipe refused it: on Windows, while a held loop draws no new pipe instance) is
  // asked again for a minute while the host runs; one it may have received isn't.
  for (const deadline = Date.now() + 60_000; ; await new Promise((resolve) => setTimeout(resolve, 500))) {
    try {
      return await invokeRuntime(socket(), client, channel, args)
    } catch (error) {
      const ended = hostEnded && (await Promise.race([hostEnded, new Promise<undefined>((done) => setTimeout(done, 3_000))]))
      if (ended) throw new Error(`the proof host ended (${ended}) during ${channel}; its output is in ${join(dataRoot, "logs", "host-output.log")}`, { cause: error })
      if (!(error instanceof RuntimeDisconnectedError) || error.unconfirmed || Date.now() > deadline) throw error
    }
  }
}
/** The main proof's move's target past its hand-off, when it's one of the person's own machines (`--to-device`). */
const toDevice: unknown[] = values["to-device"] ? [undefined, { device: values["to-device"] }] : []
const run = promisify(execFile)

/** `--stand-in`'s scripted model, started with the host it answers for. */
let movesStandIn: ScriptedStandIn | undefined
/** `--desk`'s window: the desktop app on the run's own host, its home and data root. */
let deskCommand: { executable: string; env: NodeJS.ProcessEnv } | undefined
/**
 * Starts the run's own host (`--spawn-host`) on its data root and waits until it listens; `stop` ends it as a crash or a
 * lost power supply does, with no word to the account, and waits for it to be gone.
 */
let startHost: (() => Promise<{ stop(): Promise<void> }>) | undefined
// A host of its own, when asked: screenless, so its sign-in opens nothing on this Mac, sharing sign-ins as access alone,
// held up by this run's lease (a profile host stops once nothing holds it) and stopped when the run ends. It runs in a
// scratch home in its data root, kept with it, so a Thread left in the cloud comes back into the same harness stores.
if (values["spawn-host"]) {
  if (!values.cloud) throw new Error("--spawn-host needs --cloud")
  await mkdir(join(dataRoot, "cloud"), { recursive: true, mode: 0o700 })
  // A run under the launch guard's seal starts its host sealed too: a data root, home and application data outside the
  // seal's folders are replaced with its own, where this run would never find the host.
  const seal = activeSeal()
  if (seal && !allowed(dataRoot, seal)) throw new Error(`--data-root ${dataRoot} is outside the folders this run's seal lets its host keep (${seal.roots.join(", ")}), so the host would start in the seal's own data root instead; name one inside them`)
  await writeFile(join(dataRoot, "cloud", "sign-ins.json"), JSON.stringify({ version: 2, sharing: true, accessOnly: true, inStep: {} }), { mode: 0o600 })
  // As `ensureRuntime` starts one: this checkout's build, under Electron's Helper in Node mode.
  // SAFETY: the electron package's main export is the path of its executable.
  const electron = createRequire(import.meta.url)("electron") as string
  // Kept with the data root: its sign-ins and keychain go as the run ends, its sessions stay for the Threads left in the cloud.
  const { env, home } = values["stand-in"] ? standInHostHome(dataRoot, { keep: true }) : scratchHostHome(dataRoot, { keep: true })
  if (values["stand-in"]) {
    // OpenCode's own config in the host's home names the scripted model: Mako runs OpenCode's server for many folders,
    // so a project's config alone isn't what it reads for each launch, and a sealed host refuses one that may reach
    // OpenCode's hosted models.
    movesStandIn = await scriptedStandIn((heard) => moveScript(heard))
    await mkdir(join(home, ".config", "opencode"), { recursive: true })
    await writeFile(join(home, ".config", "opencode", "opencode.json"), `${JSON.stringify(openCodeStandIn(movesStandIn.base, "mako-moves-proof"), null, 2)}\n`)
    // A machine runs a harness only with a sign-in its account holds: OpenCode's login here is the stand-in's own key, no
    // one's account, which the host shares as it shares a person's, so the moved Thread's OpenCode can start there.
    const data = join(env.XDG_DATA_HOME ?? join(home, ".local", "share"), "opencode")
    await mkdir(data, { recursive: true })
    await writeFile(join(data, "auth.json"), `${JSON.stringify({ anthropic: { type: "api", key: "mako-moves-proof" } })}\n`, { mode: 0o600 })
  }
  // A host of its own keeps no harness builds: the folder of copies the run names (`MAKO_HARNESS_BUILDS`), as a host finds it.
  const harnessBuilds = process.env.MAKO_HARNESS_BUILDS ? { MAKO_HARNESS_BUILDS: process.env.MAKO_HARNESS_BUILDS } : {}
  // Windows keeps the host's pipe under its home's local application data: this process reads it from the same place.
  if (process.platform === "win32") Object.assign(process.env, { APPDATA: env.APPDATA, LOCALAPPDATA: env.LOCALAPPDATA })
  if (values.desk) deskCommand = { executable: electron, env: { ...env, ...harnessBuilds, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: socket(), MAKO_CLOUD_URL: values.cloud } }
  // What it says before its own log opens (a refusal, a crash) goes beside that log, as a host `ensureRuntime` starts.
  await mkdir(join(dataRoot, "logs"), { recursive: true })
  startHost = async () => {
    const command = hostCommand({ executable: electron, args: [process.cwd()], env: { ...env, ...values.private && privateGit(), ...harnessBuilds, MAKO_DATA_ROOT: dataRoot, MAKO_WEB_SOCKET: socket(), MAKO_CLOUD_URL: values.cloud, MAKO_SCREENLESS: "1" } })
    const output = openSync(join(dataRoot, "logs", "host-output.log"), "a")
    const host = spawn(command.executable, command.args, { env: command.env, stdio: ["ignore", output, output] })
    closeSync(output)
    let exited: string | undefined
    const ended = new Promise<string>((done) => host.once("exit", (code, signal) => done((exited = signal ?? `exit ${code}`))))
    hostEnded = ended
    const atExit = () => host.kill("SIGTERM")
    process.once("exit", atExit)
    for (const deadline = Date.now() + 60_000; !(await runtimeInfo(socket()).catch(() => null)); ) {
      const logs = `its output is in ${join(dataRoot, "logs", "host-output.log")} and its log in ${join(dataRoot, "logs", "host.log")}`
      if (exited) throw new Error(`the host at ${dataRoot} ended as it started (${exited}); ${logs}`)
      if (Date.now() > deadline) throw new Error(`the host at ${dataRoot} didn't start within a minute; ${logs}`)
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    const release = await holdHostLease(runtimeLocation(dataRoot).directory)
    process.once("beforeExit", () => void release())
    return {
      stop: async () => {
        process.off("exit", atExit)
        // Killed, not asked to quit: a host that quits sends the account a going-away note, and this is the PC losing power.
        host.kill("SIGKILL")
        await ended
        await release()
      },
    }
  }
}
let spawned = await startHost?.()

/**
 * Git on this Mac reaching a private repository as the person's does, for a host in a scratch home, whose keychain
 * holds none of the person's: through their own `gh` sign-in (`gh auth git-credential`), read where it is for each
 * call and never copied. A Thread coming back from the cloud fetches its base from the repository (`--private`).
 */
function privateGit() {
  const gh = execFileSync("/usr/bin/which", ["gh"], { encoding: "utf8" }).trim()
  const config = process.env.GH_CONFIG_DIR ?? join(homedir(), ".config", "gh")
  return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.https://github.com.helper", GIT_CONFIG_VALUE_0: `!GH_CONFIG_DIR='${config}' '${gh}' auth git-credential` }
}

await assertOwnHarnessStores(call, dataRoot)

// Signed in, with the cloud: asked for once if not, the page printed for whoever plays the person.
const AccountSchema = z.object({ state: z.object({ status: z.string(), url: z.string().optional(), account: z.object({ entitlements: z.array(z.string()) }).loose().optional() }).loose() }).loose()
let account = AccountSchema.parse(await call("mako:cloud-account", []))
if (account.state.status !== "signed-in") {
  account = AccountSchema.parse(await call("mako:cloud-sign-in", []))
  if (account.state.status === "signing-in") console.log(`SIGN IN ${account.state.url ?? ""}`)
}
for (const deadline = Date.now() + 10 * 60_000; !(account.state.status === "signed-in" && account.state.account?.entitlements.includes("cloud")); ) {
  if (Date.now() > deadline) throw new Error(`the host isn't signed in with the cloud: ${account.state.status}`)
  await new Promise((resolve) => setTimeout(resolve, 1_000))
  account = AccountSchema.parse(await call("mako:cloud-account", []))
}
console.log("signed in with the cloud")
if (deskCommand) {
  // The window attaches to the host already running at the data root, as the app does, and goes as the run ends.
  const desk = spawn(deskCommand.executable, [process.cwd()], { env: deskCommand.env, stdio: "ignore" })
  process.once("exit", () => desk.kill())
  console.log(`a desktop window on this run's host (pid ${desk.pid ?? "unknown"})`)
}
/**
 * Git in a Thread's worktree, waiting out another Git process's lock as Git asks: a harness runs `git status` as its
 * turn ends, which takes the index's lock for a moment.
 */
async function git(cwd: string, ...args: string[]): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return (await run("git", ["-C", cwd, ...args])).stdout.trim()
    } catch (error) {
      if (attempt >= 20 || !String(error).includes(".lock': File exists")) throw error
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
}

const ChunkSchema = z.object({ record: z.string(), data: z.string(), next: z.number().nullable() }).loose()
const HistorySchema = z.object({
  base: z.object({ entries: z.array(z.unknown()).optional() }).loose().nullable(),
  blocks: z.array(z.unknown()),
  session: z.object({ status: z.string(), harness: z.string().nullish(), nativeId: z.string().nullish(), nativePath: z.string().nullish(), lastError: z.string().nullish() }).loose(),
}).loose()
/** A conversation's history as a window reads it: every part of the snapshot, once its base is read from its records. */
async function history(id: string): Promise<z.infer<typeof HistorySchema>> {
  for (const deadline = Date.now() + 60_000; ; await new Promise((resolve) => setTimeout(resolve, 500))) {
    const first = ChunkSchema.parse(await call("mako:live-read", [id, { kind: "snapshot" }]))
    let data = first.data
    for (let next = first.next; next !== null; ) {
      const part = ChunkSchema.parse(await call("mako:live-read", [id, { kind: "part", record: first.record, offset: next }]))
      data += part.data
      next = part.next
    }
    const read = HistorySchema.parse(JSON.parse(data))
    if (read.base !== null || Date.now() > deadline) return read
  }
}

const DescriptorSchema = z.array(z.object({ provider: z.string(), modes: z.array(z.object({ id: z.string(), access: z.string().optional() }).loose()).default([]) }).loose())
const descriptors = DescriptorSchema.parse(await call("mako:harness-descriptors", []))
/** The widest tier the harness offers: the proof is about where the work runs, not what it asks. */
const widestMode = (harness: string) => {
  const modes = descriptors.find((descriptor) => descriptor.provider === harness)?.modes ?? []
  for (const access of ["full", "auto", "edits"]) {
    const mode = modes.find((candidate) => candidate.access === access)
    if (mode) return mode.id
  }
  return undefined
}

const RequestSchema = z.object({
  id: z.string(),
  status: z.string(),
  error: z.string().optional(),
  failure: z.string().optional(),
  interruption: z.object({ reason: z.string() }).loose().optional(),
  continues: z.object({ requestId: z.string(), reason: z.string() }).loose().optional(),
}).loose()
const OptionSchema = z.object({ optionId: z.string(), kind: z.string().optional(), name: z.string().optional() }).loose()
const PermissionSchema = z.object({ id: z.string(), options: z.array(OptionSchema).default([]) }).loose()
const SnapshotSchema = z.object({
  session: z.object({ status: z.string(), cwd: z.string().nullish(), nativeId: z.string().nullish(), error: z.string().nullish() }).loose(),
  threadId: z.string().optional(),
  sessionId: z.string().optional(),
  elsewhere: z.string().optional(),
  permissions: z.array(PermissionSchema).default([]),
  requests: z.array(RequestSchema).default([]),
  blocks: z.array(z.object({ type: z.string() }).loose()).default([]),
}).loose()
type Snapshot = z.infer<typeof SnapshotSchema>
const OutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("moved"), cloudThread: z.string(), conversation: z.string().optional() }),
  z.object({ kind: z.literal("kept-here"), reason: z.string() }),
  z.object({ kind: z.literal("unsettled"), reason: z.string() }),
])
const LandedSchema = z.object({ merged: z.array(z.string()), conflicts: z.array(z.string()), mine: z.string().optional(), outside: z.object({ placed: z.array(z.string()), removed: z.array(z.string()), waiting: z.array(z.string()), kept: z.string().optional() }) })
const ReturnOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("back"), landed: LandedSchema.optional() }),
  z.object({ kind: z.literal("stayed"), reason: z.string(), missing: z.object({ folder: z.string(), project: z.string().optional() }).optional() }),
  z.object({ kind: z.literal("unsettled"), reason: z.string(), waitsOn: z.string().optional() }),
])
const ReturnTimingsSchema = z.object({ phase: z.string(), timings: z.record(z.string(), z.number()), sessions: z.array(z.object({ conversationId: z.string(), begun: z.boolean().optional() }).loose()).default([]) }).loose()
const PlacementSchema = z.object({ thread: z.string(), session: z.string() })
const PlanTimingsSchema = z.object({ phase: z.string(), cloudThread: z.string(), folder: z.string(), timings: z.record(z.string(), z.number()), checkpoint: z.object({ bytes: z.number() }).loose().optional() }).loose()

/** What `<data root>/cloud/ready.json` says of each Thread kept ready to move. */
const ReadyFileSchema = z.object({ threads: z.record(z.string(), z.object({ cloudThread: z.string(), folder: z.string(), cloudFolder: z.string().optional() }).loose()) }).loose()
const TuningModelsSchema = z.object({ models: z.array(z.object({ id: z.string() }).loose()).default([]) }).loose()
const OfferedToolsSchema = z.object({ tools: z.array(z.unknown()).optional() }).loose()
/** A checkout's state as a window reads it (`mako:git-status`): where it is, and each changed file. */
const GitStatusSchema = z.object({ cwd: z.string(), root: z.string().optional(), files: z.array(z.object({ path: z.string(), status: z.string(), staged: z.boolean() }).loose()) }).loose()
const GitLogSchema = z.array(z.object({ subject: z.string() }).loose())
/** A project's recipe as its card reads it (`mako:project-app-setup`): a committed one waiting for the person's approval. */
const RecipeSetupSchema = z.object({ recipe: z.object({ approval: z.object({ project: z.string(), fingerprint: z.string() }).loose().optional() }).loose() }).loose()
/** What this host shares of each harness's sign-in with its account (`mako:cloud-sign-ins`). */
const SignInsSchema = z.object({ harnesses: z.array(z.object({ harness: z.string(), status: z.string() }).loose()) }).loose()
/** A file as a window reads it (`mako:read-file`). */
const FileReadSchema = z.object({ contents: z.string(), withheld: z.string().optional() }).loose()
/** A return's outcome whatever its kind, every field it says kept (a fix asked of the cloud among them). */
const AnyReturnSchema = z.object({ kind: z.string(), reason: z.string().optional() }).loose()
/** One folder as this computer names it: Windows' in any case and with either slash. */
const sameFolderHere = (left: string, right: string) => process.platform === "win32" ? resolve(left).toLowerCase() === resolve(right).toLowerCase() : resolve(left) === resolve(right)

const snapshot = async (id: string): Promise<Snapshot> => SnapshotSchema.parse(await call("mako:live-snapshot", [id]))
/**
 * Why a request ended as it did, in Mako's own words: its error, failure kind and interruption, then the session's last
 * error. A turn that fails before its harness says anything (a wake that couldn't restore its session) says why here.
 */
const ended = (shot: Snapshot, id: string): string => {
  const request = shot.requests.find((candidate) => candidate.id === id)
  const parts = [
    request?.status ?? "missing",
    request?.failure && `failure ${request.failure}`,
    request?.interruption && `interrupted (${request.interruption.reason})`,
    request?.error && `error: ${request.error.slice(0, 400)}`,
    shot.session.error && `session: ${shot.session.error.slice(0, 300)}`,
  ]
  return parts.filter(Boolean).join("; ")
}
/** Every word the blocks after `from` hold, the agent's prose and its tools' output alike. */
const blockText = (shot: Snapshot, from: number, only?: "text") =>
  shot.blocks
    .slice(from)
    .filter((block) => !only || block.type === only)
    .map((block) => JSON.stringify(block))
    .join("\n")
const proseText = (shot: Snapshot, from: number) =>
  shot.blocks.slice(from).filter((block) => block.type === "text").map((block) => z.object({ text: z.string() }).loose().safeParse(block).data?.text ?? "").join(" ")
const settled = (shot: Snapshot, request: string) => {
  const found = shot.requests.find((entry) => entry.id === request)
  return found !== undefined && !["queued", "dispatching", "running", "pending"].includes(found.status)
}

/** Waits on the conversation, answering each permission once with an allowing option, until `done`. */
async function until(id: string, done: (shot: Snapshot) => boolean, timeoutMs: number, answered: string[]): Promise<Snapshot> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    // A host whose loop was held a while (a cold first load of a package on Windows) drops the connection under a
    // call: read again, as a window does once it reconnects.
    const shot = await snapshot(id).catch((error: Error) => {
      if (isHostReconnectingError(error) && Date.now() < deadline) return undefined
      throw error
    })
    if (!shot) {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      continue
    }
    for (const permission of shot.permissions) {
      if (answered.includes(permission.id)) continue
      const allow = permission.options.find((option) => option.kind === "allow_once") ??
        permission.options.find((option) => /allow|approve|yes|accept/i.test(`${option.kind ?? ""} ${option.name ?? ""} ${option.optionId}`) && !/always|session/i.test(`${option.kind ?? ""} ${option.optionId}`)) ??
        permission.options[0]
      answered.push(permission.id)
      await call("mako:live-permission", [id, permission.id, { kind: "choice", optionId: allow?.optionId ?? null }])
    }
    if (done(shot)) return shot
    if (Date.now() > deadline) throw new Error(`timed out; session ${shot.session.status}, requests ${shot.requests.map((request) => `${request.id.slice(0, 4)}:${request.status}`).join(" ")}`)
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

type Step = { step: string; ms: number; ok: boolean; detail?: string }
/** What `mako:live-start` reads for a Thread in its own worktree, as the composer sends it. */
type StartOptions = { conversationId: string; worktree: true; modeId?: string; tuning?: { model: string }; initialRequest: { id: string; text: string; attachments: [] } }
type Proved = { steps: Step[]; conversation: string; timings?: Record<string, number> }
/** What `mako:live-start` reads for a `+` tab's first send, in the Session the tab made. */
type TabOptions = { conversationId: string; session: string; modeId?: string; initialRequest: { id: string; text: string; attachments: [] } }

async function prove(harness: string, project: string): Promise<Proved> {
  const steps: Step[] = []
  const proved = (): Proved => {
    const result: Proved = { steps, conversation: id }
    if (timings) result.timings = timings
    return result
  }
  const id = randomUUID()
  const answered: string[] = []
  const timed = async (step: string, work: () => Promise<string | undefined>) => {
    const started = performance.now()
    try {
      const detail = await work()
      const done: Step = { step, ms: Math.round(performance.now() - started), ok: true }
      if (detail) done.detail = detail
      steps.push(done)
    } catch (error) {
      steps.push({ step, ms: Math.round(performance.now() - started), ok: false, detail: error instanceof Error ? error.message : String(error) })
    }
    const last = steps.at(-1)!
    console.log(`${harness.padEnd(9)} ${step.padEnd(30)} ${last.ok ? "ok  " : "FAIL"} ${String(last.ms).padStart(7)} ms  ${last.detail ?? ""}`)
    return last.ok
  }
  const token = `move-proof-${randomUUID().slice(0, 8)}`
  const committed = `committed-${randomUUID().slice(0, 8)}`
  const staged = `staged-${randomUUID().slice(0, 8)}`
  let folder = ""
  let timings: Record<string, number> | undefined
  const first = randomUUID()

  // 1. The Thread, in its own worktree, writing a file there.
  if (!(await timed("start in its worktree", async () => {
    const options: StartOptions = {
      conversationId: id,
      worktree: true,
      initialRequest: { id: first, text: `Create a file named move-proof.txt in the current folder containing exactly one line: ${token}\nDo not commit it. Then reply with one short sentence that includes the word WRITTEN.`, attachments: [] },
    }
    const mode = widestMode(harness)
    if (mode) options.modeId = mode
    if (standIn) options.tuning = { model: standIn.model }
    // The start carries its conversation's and request's ids, which the host settles once: one whose connection
    // dropped under it is waited for like any other.
    await call("mako:live-start", [harness, project, options]).catch((error: Error) => {
      if (!isHostReconnectingError(error)) throw error
    })
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    folder = shot.session.cwd ?? ""
    if (!/[\\/]worktrees[\\/][^\\/]+[\\/][^\\/]+$/.test(folder)) throw new Error(`not in a Thread worktree: ${folder}`)
    // What the agent said and did, when the file isn't what it was asked for: a model's miss reads apart from Mako's.
    const said = () => `; it said: ${blockText(shot, 0).replace(/\s+/g, " ").slice(0, 400)}`
    const written = (await readFile(join(folder, "move-proof.txt"), "utf8").catch(() => { throw new Error(`no move-proof.txt in ${folder}${said()}`) })).trim()
    if (written !== token) throw new Error(`move-proof.txt holds ${JSON.stringify(written.slice(0, 80))}${said()}`)
    return `${folder.replace(/^.*[\\/]worktrees[\\/]/, "…/worktrees/")}, mode ${mode ?? "its one"}`
  }))) return proved()

  // 2. A commit, a staged file and a change left unstaged beside the agent's untracked one: every kind a move carries.
  await timed("commit and stage beside it", async () => {
    await writeFile(join(folder, "committed.txt"), `${committed}\n`)
    await git(folder, "add", "committed.txt")
    await git(folder, "-c", "user.name=Mako proof", "-c", "user.email=proof@mako.local", "commit", "-q", "-m", `move proof ${committed}`)
    await writeFile(join(folder, "committed.txt"), `${committed}\nchanged, not staged\n`)
    await writeFile(join(folder, "staged.txt"), `${staged}\n`)
    await git(folder, "add", "staged.txt")
    return (await git(folder, "status", "--short")).replaceAll("\n", ", ")
  })

  // The Thread at work kept ready to move: a round after its turn wrote makes its cloud Thread standing by, and the
  // host remembers it in its data root (`CloudReadiness`).
  await timed("kept ready", async () => {
    const entry = await eventually(120_000, async () => {
      const ready = ReadyFileSchema.safeParse(JSON.parse(await readFile(join(dataRoot, "cloud", "ready.json"), "utf8").catch(() => "{}"))).data
      return Object.values(ready?.threads ?? {}).find((each) => sameFolderHere(each.folder, folder))
    }).catch(async (error: Error) => {
      // Why not, in the host's words, when it said: its log's last line about keeping a Thread ready.
      const said = (await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")).split("\n").findLast((line) => /\breadiness\b/.test(line) && /isn't kept ready|couldn't be brought up to date/.test(line))
      throw new Error(`${error.message}${said ? `; the host said: ${said.replace(/^\S+\s+\S+\s+/, "").slice(0, 400)}` : ""}`)
    })
    return `${entry.cloudThread}${entry.cloudFolder ? `, at ${entry.cloudFolder} on its machine` : ""}`
  })

  // 3. A move asked while a turn runs: refused, nothing moved, and the turn goes on here.
  const busy = randomUUID()
  await timed("a move while working stays", async () => {
    await call("mako:live-prompt", [id, busy, "Run the shell command `node -e \"setTimeout(() => console.log('BUSY-DONE'), 20000)\"` in the foreground, then reply with the word FINISHED.", []])
    const before = (await snapshot(id)).blocks.length
    await until(id, (current) => ["dispatching", "running"].includes(current.requests.find((request) => request.id === busy)?.status ?? "") && current.blocks.length > before, 120_000, answered)
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "kept-here") throw new Error(`a busy Thread moved: ${JSON.stringify(outcome)}`)
    const shot = await until(id, (current) => settled(current, busy), 240_000, answered)
    const status = shot.requests.find((request) => request.id === busy)?.status
    if (status !== "completed") throw new Error(`the turn didn't finish here after the refused move: ${ended(shot, busy)}`)
    return outcome.reason
  })

  // 4. The move, then the same move asked again.
  const move = randomUUID()
  let cloudThread = ""
  let refused: string | undefined
  if (!(await timed("move to the cloud", async () => {
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, move, ...toDevice]))
    // A host of its own shares no sign-ins: a harness that can't start without one is refused before the claim.
    if (outcome.kind === "kept-here" && /couldn't start in the cloud: .* Mako Cloud has no sign-in for /.test(outcome.reason)) {
      refused = outcome.reason
      return `refused before the claim: ${outcome.reason.slice(0, 160)}`
    }
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    cloudThread = outcome.cloudThread
    const plan = PlanTimingsSchema.parse(JSON.parse(await readFile(join(dataRoot, "cloud", "moves", `${move}.json`), "utf8")))
    timings = plan.timings
    if (plan.phase !== "started") throw new Error(`the plan reads ${plan.phase}`)
    const order = ["made", "ahead", "released", "sent", "arrived", "claimed", "started"]
    return `${cloudThread}; ${order.filter((name) => name in plan.timings).map((name) => `${name} ${(plan.timings[name]! / 1000).toFixed(1)} s`).join(", ")}; checkpoint ${plan.checkpoint ? `${(plan.checkpoint.bytes / 1024).toFixed(0)} KiB` : "?"}`
  }))) return proved()
  if (refused !== undefined) {
    // Taken back here whole: the same move answers the same, and a turn runs here, in the same session.
    await timed("runs here after the refusal", async () => {
      const again = OutcomeSchema.parse(await call("mako:thread-move", [id, move, ...toDevice]))
      if (again.kind !== "kept-here") throw new Error(`the same move answered ${JSON.stringify(again)}`)
      const back = randomUUID()
      await call("mako:live-prompt", [id, back, "Reply with one short sentence that includes the word BACK.", []])
      const shot = await until(id, (current) => settled(current, back), 300_000, answered)
      const status = shot.requests.find((request) => request.id === back)?.status
      if (status !== "completed") throw new Error(`the turn here ended ${ended(shot, back)}`)
      return "the same answer again; a turn ran here"
    })
    return proved()
  }
  await timed("the same move again", async () => {
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, move, ...toDevice]))
    if (outcome.kind !== "moved" || outcome.cloudThread !== cloudThread) throw new Error(`answered ${JSON.stringify(outcome)}`)
    return undefined
  })

  // 5: the machine's side read from the conversation's history as the machine serves it.
  await timed("its history in the cloud", async () => {
    const seen = await history(id)
    const read = JSON.stringify(seen)
    // What the machine showed, so a failure says where it stopped: its base unread, empty, or read without the turn.
    const showed = `base ${seen.base === null ? "unread" : `${seen.base.entries?.length ?? 0} entries`}, ${seen.blocks.length} live blocks, session ${seen.session.status} at ${seen.session.nativePath ?? "no path"}${seen.session.lastError ? `, last error: ${seen.session.lastError.slice(0, 200)}` : ""}`
    if (!read.includes(token)) throw new Error(`the machine's history of the conversation doesn't hold its first turn (${showed})`)
    if (!read.includes("BUSY-DONE")) throw new Error(`the machine's history doesn't hold the turn that finished here before the move (${showed})`)
    return "both turns from before the move, read on the machine"
  })
  // The machine's checkout as a window opened on the moved Thread reads it, its calls going to the machine: at the
  // cloud's path, holding every kind of change, and nothing else changed (a line ending or a file mode would be).
  await call("mako:boot", [])
  await call("mako:set-cwd", [folder, id])
  await timed("its checkout on the machine", async () => {
    const status = GitStatusSchema.parse(await call("mako:git-status", []))
    const root = status.root ?? status.cwd
    if (!root.startsWith("/home/mako/")) throw new Error(`the machine's checkout is at ${root}`)
    const changes = status.files.map((file) => `${file.staged ? "staged " : ""}${file.status} ${file.path}`).sort()
    const expected = ["modified committed.txt", "staged added staged.txt", "untracked move-proof.txt"]
    if (changes.join(", ") !== expected.join(", ")) throw new Error(`at ${root} it reads ${changes.join(", ") || "no change"}, not ${expected.join(", ")}`)
    const [head] = GitLogSchema.parse(await call("mako:git-log", [3]))
    if (head?.subject !== `move proof ${committed}`) throw new Error(`its last commit is ${head?.subject ?? "none"}`)
    return `${root}: ${changes.join(", ")}; HEAD "${head.subject}"`
  })
  // An edit and a commit on the machine, made as a window there makes them (Changes' discard and commit, which a window
  // opened on a cloud folder sends to its machine), that the way back must bring here: the unstaged change is put back
  // as committed, and the staged file committed.
  const cloudEdit = `cloud-edit-${randomUUID().slice(0, 8)}`
  const editedThere = await timed("an edit and a commit there", async () => {
    await call("mako:git-discard", [["committed.txt"]])
    await call("mako:git-commit", [`cloud edit ${cloudEdit}`])
    const [head] = GitLogSchema.parse(await call("mako:git-log", [3]))
    if (head?.subject !== `cloud edit ${cloudEdit}`) throw new Error(`its last commit is ${head?.subject ?? "none"}`)
    const status = GitStatusSchema.parse(await call("mako:git-status", []))
    const changes = status.files.map((file) => `${file.staged ? "staged " : ""}${file.status} ${file.path}`).sort()
    if (changes.join(", ") !== "untracked move-proof.txt") throw new Error(`after it the machine reads ${changes.join(", ")}`)
    return `committed there: ${head.subject}; committed.txt put back`
  })
  await call("mako:set-cwd", [folder])
  // 6. Conversations begun in the cloud: a new tab of the Thread's and a fork of it, each a turn on the machine. The
  // scripted model answers this computer alone, so with `--stand-in` no turn runs there.
  const tabHarness = values["tab-harness"] ?? harness
  const tab = randomUUID()
  const fork = randomUUID()
  const tabToken = `tab-proof-${randomUUID().slice(0, 8)}`
  const tabTurn = randomUUID()
  let tabSession = ""
  const recall = `Without running anything, reply with one line starting with MEMORY: followed by the exact line you replied with first in this conversation.`
  const tabbed = !standIn && await timed("a new tab in the cloud", async () => {
    const threadId = (await snapshot(id)).threadId
    if (!threadId) throw new Error("the moved conversation names no Thread")
    tabSession = PlacementSchema.parse(await call("mako:thread-create-session", [randomUUID(), threadId])).session
    const mode = widestMode(tabHarness)
    const options: TabOptions = { conversationId: tab, session: tabSession, initialRequest: { id: tabTurn, text: `Without running anything, reply with exactly this line and nothing else: ${tabToken}`, attachments: [] }, ...mode && { modeId: mode } }
    const started = SnapshotSchema.parse(await call("mako:live-start", [tabHarness, folder, options]))
    if (!started.elsewhere) throw new Error("the new tab started on this Mac, not in the cloud with its Thread")
    const shot = await until(tab, (current) => settled(current, tabTurn), 300_000, answered)
    if (shot.requests.find((request) => request.id === tabTurn)?.status !== "completed") throw new Error(`its turn ended ${ended(shot, tabTurn)}`)
    if (!proseText(shot, 0).includes(tabToken)) throw new Error(`it didn't say the line: ${proseText(shot, 0).slice(0, 200)}`)
    if (shot.sessionId !== tabSession) throw new Error(`the machine put it in Session ${shot.sessionId ?? "none"}, not the tab's ${tabSession}`)
    return `${tabHarness}, in the tab's Session on the machine`
  })
  const forked = tabbed && (await timed("a fork of it in the cloud", async () => {
    const made = SnapshotSchema.parse(await call("mako:live-fork", [tab, { id: fork, provider: tabHarness, point: { kind: "run", requestId: tabTurn } }]))
    if (!made.elsewhere) throw new Error("the fork was made on this Mac, not in the cloud")
    const turn = randomUUID()
    await call("mako:live-prompt", [fork, turn, recall, []])
    const shot = await until(fork, (current) => settled(current, turn), 300_000, answered)
    if (shot.requests.find((request) => request.id === turn)?.status !== "completed") throw new Error(`its turn ended ${ended(shot, turn)}`)
    if (!proseText(shot, 0).includes(tabToken)) throw new Error(`it didn't remember the line: ${proseText(shot, 0).slice(0, 200)}`)
    if (!shot.sessionId || shot.sessionId === tabSession) throw new Error(`it isn't in a Session of its own: ${shot.sessionId ?? "none"}`)
    return "remembered the tab's line, in a Session of its own"
  }))

  // 7. The way back: the machine's checkout and every session come back here, and a turn here remembers the first.
  const back = randomUUID()
  if (!(await timed("back to this Mac", async () => {
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, back]))
    if (outcome.kind !== "back") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    const plan = ReturnTimingsSchema.parse(JSON.parse(await readFile(join(dataRoot, "cloud", "returns", `${back}.json`), "utf8")))
    if (plan.phase !== "done") throw new Error(`the return's plan reads ${plan.phase}`)
    const carried = plan.sessions.filter((session) => session.begun).map((session) => session.conversationId)
    const expected = [...tabbed ? [tab] : [], ...forked ? [fork] : []]
    if (expected.some((each) => !carried.includes(each))) throw new Error(`the return carried ${carried.length} begun in the cloud, not the tab and fork`)
    const files = [(await readFile(join(folder, "move-proof.txt"), "utf8")).trim(), (await readFile(join(folder, "staged.txt"), "utf8")).trim(), await git(folder, "log", "-1", "--format=%s")]
    const head = editedThere ? `cloud edit ${cloudEdit}` : `move proof ${committed}`
    if (files[0] !== token || files[1] !== staged || files[2] !== head) throw new Error(`the worktree came back as ${JSON.stringify(files)}`)
    if (editedThere && (await readFile(join(folder, "committed.txt"), "utf8")).trim() !== committed) throw new Error("committed.txt didn't come back as the machine put it back")
    // Here as there, and nothing else: the commit there took the staged file with it.
    const kind = async (label: string, ...args: string[]) => (await git(folder, ...args)).split("\n").filter(Boolean).map((path) => `${label} ${path}`)
    const status = [...await kind("unstaged", "diff", "--name-only"), ...await kind("staged", "diff", "--cached", "--name-only"), ...await kind("untracked", "ls-files", "--others", "--exclude-standard")]
    const left = [...editedThere ? [] : ["unstaged committed.txt", "staged staged.txt"], "untracked move-proof.txt"]
    if (status.join(", ") !== left.join(", ")) throw new Error(`the worktree here reads ${status.join(", ")}, not ${left.join(", ")}`)
    const order = ["packed", "released", "applied", "claimed", "done"]
    return `${status.join(", ")}; ${order.filter((name) => name in plan.timings).map((name) => `${name} ${(plan.timings[name]! / 1000).toFixed(1)} s`).join(", ")}`
  }))) return proved()
  await timed("the same return again", async () => {
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, back]))
    if (outcome.kind !== "back") throw new Error(`answered ${JSON.stringify(outcome)}`)
    return undefined
  })
  await timed("a turn here after", async () => {
    const here = randomUUID()
    const before = (await snapshot(id)).blocks.length
    await call("mako:live-prompt", [id, here, "Without running anything, write one line starting with MEMORY: followed by the exact line you wrote into move-proof.txt earlier in this conversation, from memory.", []])
    const shot = await until(id, (current) => settled(current, here), 300_000, answered)
    const status = shot.requests.find((request) => request.id === here)?.status
    if (status !== "completed") throw new Error(`the turn ended ${ended(shot, here)}; said: ${proseText(shot, before).slice(0, 200)}`)
    if (!proseText(shot, before).includes(token)) throw new Error(`it didn't remember the token: ${proseText(shot, before).slice(0, 300)}`)
    return "the same session: remembered the token"
  })
  // Each begun in the cloud goes on here, in its own native session: it remembers what it said there.
  for (const [step, conversation] of [["the new tab here", tabbed && tab], ["the fork here", forked && fork]] as const) {
    if (!conversation) continue
    await timed(step, async () => {
      const turn = randomUUID()
      const shot0 = await snapshot(conversation)
      if (shot0.elsewhere) throw new Error("this Mac still reads it as the cloud's")
      const before = shot0.blocks.length
      await call("mako:live-prompt", [conversation, turn, recall, []])
      const shot = await until(conversation, (current) => settled(current, turn), 300_000, answered)
      if (shot.requests.find((request) => request.id === turn)?.status !== "completed") throw new Error(`the turn ended ${ended(shot, turn)}; said: ${proseText(shot, before).slice(0, 200)}`)
      if (!proseText(shot, before).includes(tabToken)) throw new Error(`it didn't remember the line: ${proseText(shot, before).slice(0, 300)}`)
      return "the same session: remembered its line from the cloud"
    })
  }
  return proved()
}

/**
 * The cloud full: `places` cloud conversations take every machine place, then a move of `conversation`'s Thread, back
 * here from an earlier step, is asked. It must be refused before anything is released, at once, saying the cloud is
 * full, rather than wait in the cloud's queue for a place.
 */
/** How long a cloud start may take before it reads as waiting for a place: a machine's boot and clone, with room. */
const FULL_START_MS = 90_000

async function fullCloud(places: number, conversation: string): Promise<Proved> {
  const steps: Step[] = []
  const timed = async (step: string, work: () => Promise<string>) => {
    const started = performance.now()
    const done: Step = await work().then(
      (detail) => ({ step, ms: Math.round(performance.now() - started), ok: true, detail }),
      (error: Error) => ({ step, ms: Math.round(performance.now() - started), ok: false, detail: error.message }),
    )
    steps.push(done)
    console.log(`${"full".padEnd(9)} ${step.padEnd(30)} ${done.ok ? "ok  " : "FAIL"} ${String(done.ms).padStart(7)} ms  ${done.detail ?? ""}`)
    return done.ok
  }
  const filled = await timed("the cloud's places taken", async () => {
    // A Thread an earlier step left in the cloud may hold a place already: a start that waits for one means it's full.
    let started = 0
    for (let place = 0; place < places; place++) {
      const start = call("mako:live-start", ["opencode", project, { conversationId: randomUUID(), cloud: { repository: { url: values.repository } } }])
      const waiting = new Promise<"waiting">((resolve) => setTimeout(() => resolve("waiting"), FULL_START_MS).unref())
      if ((await Promise.race([start.then(() => "started" as const), waiting])) === "waiting") {
        // Left to wait in the cloud's queue; the run's end takes it with the cloud.
        start.catch(() => undefined)
        return `${started} started; the next waited for a place, so the cloud is full`
      }
      started += 1
    }
    return `${started} cloud conversations running`
  })
  if (filled) await timed("a move into a full cloud", async () => {
    const began = performance.now()
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [conversation, randomUUID()]))
    const ms = performance.now() - began
    if (outcome.kind !== "kept-here") throw new Error(`it ${outcome.kind === "moved" ? "moved" : `was ${outcome.kind}: ${outcome.reason}`}`)
    if (!/full/i.test(outcome.reason)) throw new Error(`refused, but not for a full cloud: ${outcome.reason}`)
    if (ms > 20_000) throw new Error(`refused only after ${(ms / 1000).toFixed(1)} s: ${outcome.reason}`)
    const shot = await snapshot(conversation)
    if (shot.elsewhere) throw new Error("the conversation reads as the cloud's after the refusal")
    return outcome.reason
  })
  return { steps, conversation }
}

/**
 * Rule 2 of moves, end to end: a Thread whose agent is mid-turn is handed to the cloud. The turn pauses here, the
 * Thread moves with it, and Mako continues the turn on the machine, where it finishes what it was doing; then the
 * Thread comes back with the file the turn wrote there.
 */
async function handOffProof(harness: string, project: string): Promise<Proved> {
  const steps: Step[] = []
  const id = randomUUID()
  const answered: string[] = []
  let timings: Record<string, number> | undefined
  const timed = async (step: string, work: () => Promise<string>) => {
    const started = performance.now()
    const done: Step = await work().then(
      (detail) => ({ step, ms: Math.round(performance.now() - started), ok: true, detail }),
      (error: Error) => ({ step, ms: Math.round(performance.now() - started), ok: false, detail: error.message }),
    )
    steps.push(done)
    console.log(`${"handoff".padEnd(9)} ${step.padEnd(30)} ${done.ok ? "ok  " : "FAIL"} ${String(done.ms).padStart(7)} ms  ${done.detail ?? ""}`)
    return done.ok
  }
  const proved = (): Proved => ({ steps, conversation: id, ...timings && { timings } })
  const token = `handoff-proof-${randomUUID().slice(0, 8)}`
  const command = `sleep ${90 + Number(values["handoff-wait"] ?? 0)} && echo ${token} > handoff-proof.txt`
  const first = randomUUID()
  let folder = ""

  // The agent's own call of the command, not the prompt that names it.
  const running = (shot: Snapshot) => shot.blocks.some((block) => block.type !== "user" && block.type !== "text" && JSON.stringify(block).includes(command.split(" &&")[0]!))

  // 1. A turn at work in a Thread's worktree: the agent is inside a long command.
  if (!(await timed("a turn at work", async () => {
    const mode = widestMode(harness)
    const model = await freeModel(harness, project)
    const options: StartOptions = {
      conversationId: id,
      worktree: true,
      ...model && { tuning: { model } },
      initialRequest: { id: first, text: `Run this shell command in the foreground and wait for it to finish: \`${command}\`\nThen reply with one short sentence that includes the word FINISHED.`, attachments: [] },
      ...mode && { modeId: mode },
    }
    await call("mako:live-start", [harness, project, options])
    const shot = await until(id, (current) => ["dispatching", "running"].includes(current.requests.find((request) => request.id === first)?.status ?? "") && running(current), 300_000, answered)
    folder = shot.session.cwd ?? ""
    // Kept ready while it works, as handing off on sleep has it: a round sends it ahead within half a minute or so.
    const ready = join(dataRoot, "cloud", "ready.json")
    const kept = async () => Object.keys(z.object({ threads: z.record(z.string(), z.unknown()) }).loose().safeParse(JSON.parse(await readFile(ready, "utf8").catch(() => "null"))).data?.threads ?? {}).length > 0
    for (const deadline = Date.now() + 60_000; !(await kept()) && Date.now() < deadline; ) await new Promise((resolve) => setTimeout(resolve, 1_000))
    if (!(await kept())) throw new Error("no cloud Thread stood by for it within a minute")
    const wait = Number(values["handoff-wait"] ?? 0)
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait * 1000))
    return `${harness}${model ? ` on ${model}` : ""} running \`${command.replace(token, "…")}\``
  }))) return proved()

  // 2. Handed off mid-turn: the turn pauses, the Thread moves, the turn is carried.
  const by = values["handoff-by"]
  if (!(await timed("handed off mid-turn", async () => {
    let move: string = randomUUID()
    let how = ""
    if (by === "asked") {
      const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, move, { why: "asked" }]))
      if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    } else if (by === "quit") {
      how = await quitThroughWindow()
      move = await handedOffBy(id, "quit", 120_000)
    } else if (by === "sleep") {
      console.log("CLOSE THE LID NOW: the Thread is at work and kept ready; keep it closed for a minute, then open it")
      move = await handedOffBy(id, "sleep", 30 * 60_000)
      how = "the lid closed"
    } else throw new Error(`--handoff-by ${by}: asked, quit or sleep`)
    const plan = PlanTimingsSchema.parse(JSON.parse(await readFile(join(dataRoot, "cloud", "moves", `${move}.json`), "utf8")))
    timings = plan.timings
    if (plan.phase !== "started") throw new Error(`the plan reads ${plan.phase}`)
    const order = ["made", "ready", "ahead", "paused", "released", "sent", "arrived", "claimed", "started"]
    return `${by === "asked" ? "" : `by ${by}${how ? ` (${how})` : ""}: `}${plan.cloudThread}${"standby" in plan.timings ? ", the one kept ready" : ", a new one"}; ${order.filter((name) => name in plan.timings).map((name) => `${name} ${(plan.timings[name]! / 1000).toFixed(1)} s`).join(", ")}`
  }))) return proved()

  // 3. The turn goes on there: Mako's continuation of the paused turn finishes on the machine.
  if (!(await timed("the turn goes on in the cloud", async () => {
    const shot = await until(id, (current) => current.requests.some((request) => request.continues?.reason === "handed-off" && settled(current, request.id)), 600_000, answered)
    const continued = shot.requests.find((request) => request.continues?.reason === "handed-off")!
    if (continued.continues?.requestId !== first) throw new Error(`the continuation continues ${continued.continues?.requestId}`)
    // The turn paused mid-way, or, when the agent had sent its command to the background and ended it, the command
    // stopped and named in the continuation's words.
    const paused = shot.requests.find((request) => request.id === first)
    const named = blockText(shot, 0).includes("The handoff stopped what you had left running in the background")
    if (paused && paused.interruption?.reason !== "handed-off" && !named) throw new Error(`the first turn reads ${ended(shot, first)}, and nothing stopped was named`)
    const how = paused?.interruption?.reason === "handed-off" ? "its turn paused here" : "its background command stopped and named"
    if (continued.status !== "completed") throw new Error(`the continuation ended ${ended(shot, continued.id)}`)
    // An agent that starts the command again in the background ends that turn and answers when it's done, in a turn
    // it starts on the command's notification: waited for, as long as the command runs and a minute or two more.
    const done = await until(id, (current) => proseText(current, 0).includes("FINISHED") || current.session.status === "failed", (100 + Number(values["handoff-wait"] ?? 0) + 180) * 1000, answered)
      .catch((error: Error) => { throw new Error(`it didn't say FINISHED: ${error.message}; said: ${proseText(shot, 0).slice(-300)}`) })
    if (!proseText(done, 0).includes("FINISHED")) throw new Error(`it didn't say FINISHED: ${done.session.error ?? proseText(done, 0).slice(-300)}`)
    return `${how}, continued and finished on the machine`
  }))) return proved()

  // 4. Back with what the turn wrote there.
  await timed("back with its work", async () => {
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, randomUUID()]))
    // This Mac's harness older than the machine's, which wrote the continued turn, keeps nothing: it comes back and goes
    // on from Mako's transcript here.
    if (outcome.kind !== "back") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    const written = (await readFile(join(folder, "handoff-proof.txt"), "utf8").catch(() => "")).trim()
    if (written !== token) throw new Error(`handoff-proof.txt holds ${JSON.stringify(written.slice(0, 80))}`)
    return "handoff-proof.txt came back as the turn wrote it in the cloud"
  })
  return proved()
}

/**
 * Forks of a tab begun in the cloud, `count` of them on its machine, each without a turn: every one must be in a
 * Session of its own, which the Mac files under the same ID as the machine. One in twelve was once filed into its
 * parent's Session (2026-10-23); this looks for that.
 */
async function forkBurst(harness: string, project: string, count: number): Promise<Proved> {
  const steps: Step[] = []
  const id = randomUUID()
  const answered: string[] = []
  const timed = async (step: string, work: () => Promise<string>) => {
    const started = performance.now()
    const done: Step = await work().then(
      (detail) => ({ step, ms: Math.round(performance.now() - started), ok: true, detail }),
      (error: Error) => ({ step, ms: Math.round(performance.now() - started), ok: false, detail: error.message }),
    )
    steps.push(done)
    console.log(`${"forks".padEnd(9)} ${step.padEnd(30)} ${done.ok ? "ok  " : "FAIL"} ${String(done.ms).padStart(7)} ms  ${done.detail ?? ""}`)
    return done.ok
  }
  const first = randomUUID()
  const mode = widestMode(harness)
  let folder = ""
  if (!(await timed("a Thread, moved", async () => {
    await call("mako:live-start", [harness, project, { conversationId: id, worktree: true, ...mode && { modeId: mode }, initialRequest: { id: first, text: "Without running anything, reply with the word READY.", attachments: [] } }])
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    folder = shot.session.cwd ?? ""
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    return outcome.cloudThread
  }))) return { steps, conversation: id }
  const tab = randomUUID()
  const tabTurn = randomUUID()
  let tabSession = ""
  if (!(await timed("a tab in the cloud", async () => {
    const threadId = (await snapshot(id)).threadId
    if (!threadId) throw new Error("the moved conversation names no Thread")
    tabSession = PlacementSchema.parse(await call("mako:thread-create-session", [randomUUID(), threadId])).session
    await call("mako:live-start", [harness, folder, { conversationId: tab, session: tabSession, ...mode && { modeId: mode }, initialRequest: { id: tabTurn, text: "Without running anything, reply with the word TAB.", attachments: [] } }])
    const shot = await until(tab, (current) => settled(current, tabTurn), 300_000, answered)
    if (shot.sessionId !== tabSession) throw new Error(`the machine put it in Session ${shot.sessionId ?? "none"}, not the tab's`)
    return tabSession
  }))) return { steps, conversation: id }
  await timed(`${count} forks of it`, async () => {
    const sessions = new Set<string>([tabSession])
    const wrong: string[] = []
    for (let n = 0; n < count; n++) {
      const fork = randomUUID()
      const made = SnapshotSchema.parse(await call("mako:live-fork", [tab, { id: fork, provider: harness, point: { kind: "run", requestId: tabTurn } }]))
      if (!made.elsewhere) throw new Error(`fork ${n + 1} was made on this Mac`)
      const session = made.sessionId ?? (await snapshot(fork)).sessionId
      if (!session || sessions.has(session)) wrong.push(`fork ${n + 1}: Session ${session ?? "none"}${session === tabSession ? " (the tab's)" : ""}`)
      if (session) sessions.add(session)
    }
    if (wrong.length) throw new Error(`${wrong.length} of ${count} not in a Session of their own: ${wrong.join("; ")}`)
    return `each in a Session of its own`
  })
  return { steps, conversation: id }
}

/**
 * A Thread whose project moves away while it runs in the cloud, as a person moving or deleting the project folder does.
 * In a clone of its own, so the move touches no other proof's Threads.
 */
async function projectGoneProof(harness: string): Promise<Proved> {
  const steps: Step[] = []
  const id = randomUUID()
  const answered: string[] = []
  const timed = async (step: string, work: () => Promise<string>) => {
    const started = performance.now()
    const done: Step = await work().then(
      (detail) => ({ step, ms: Math.round(performance.now() - started), ok: true, detail }),
      (error: Error) => ({ step, ms: Math.round(performance.now() - started), ok: false, detail: error.message }),
    )
    steps.push(done)
    console.log(`${"gone".padEnd(9)} ${step.padEnd(30)} ${done.ok ? "ok  " : "FAIL"} ${String(done.ms).padStart(7)} ms  ${done.detail ?? ""}`)
    return done.ok
  }
  const own = join(scratch, "gone-project")
  const moved = join(scratch, "moved-project")
  await run("git", ["clone", "-q", values.repository, own])
  const token = `gone-proof-${randomUUID().slice(0, 8)}`
  const first = randomUUID()
  const mode = widestMode(harness)
  let folder = ""
  if (!(await timed("a Thread, moved", async () => {
    const model = await freeModel(harness, own)
    await call("mako:live-start", [harness, own, { conversationId: id, worktree: true, ...mode && { modeId: mode }, ...model && { tuning: { model } }, initialRequest: { id: first, text: `Create a file named gone-proof.txt in the current folder containing exactly one line: ${token}\nDo not commit it. Then reply with one short sentence that includes the word WRITTEN.`, attachments: [] } }])
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    folder = shot.session.cwd ?? ""
    if ((await readFile(join(folder, "gone-proof.txt"), "utf8").catch(() => "")).trim() !== token) throw new Error(`no gone-proof.txt in ${folder}`)
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    return outcome.cloudThread
  }))) return { steps, conversation: id }
  await rename(own, moved)
  const refused = randomUUID()
  if (!(await timed("refused, its project gone", async () => {
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, refused]))
    if (outcome.kind !== "stayed") throw new Error(`${outcome.kind}${outcome.kind === "unsettled" ? `: ${outcome.reason}` : ""}`)
    if (outcome.missing?.project !== own || outcome.missing.folder !== folder) throw new Error(`stayed without naming the project: ${JSON.stringify(outcome)}`)
    // Refused before the cloud was asked: no plan was written, so nothing was begun.
    if (await lstat(join(dataRoot, "cloud", "returns", `${refused}.json`)).then(() => true, () => false)) throw new Error("a return was planned and begun")
    return outcome.reason
  }))) return { steps, conversation: id }
  // Still the cloud's: a turn runs on its machine, which is Linux, at the same folder.
  await timed("a turn in the cloud after", async () => {
    const turn = randomUUID()
    const before = (await snapshot(id)).blocks.length
    await call("mako:live-prompt", [id, turn, "Run the shell command `uname -s; pwd` and show its output, then reply with the word STILL.", []])
    const shot = await until(id, (current) => settled(current, turn), 300_000, answered)
    const status = shot.requests.find((request) => request.id === turn)?.status
    if (status !== "completed") throw new Error(`the turn ended ${ended(shot, turn)}`)
    const said = blockText(shot, before)
    if (!said.includes("Linux") || !said.includes(folder)) throw new Error(`it didn't run on its machine: ${said.replace(/\s+/g, " ").slice(0, 300)}`)
    return "on its machine (Linux), at the same folder"
  })
  await timed("back into the moved project", async () => {
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, randomUUID(), { project: moved }]))
    if (outcome.kind !== "back") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    const written = (await readFile(join(folder, "gone-proof.txt"), "utf8")).trim()
    if (written !== token) throw new Error(`gone-proof.txt holds ${JSON.stringify(written.slice(0, 80))}`)
    const common = await git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir")
    if (!common.startsWith(moved)) throw new Error(`its worktree belongs to ${common}`)
    return `its worktree at the same folder, of ${moved.replace(scratch, "…")}`
  })
  return { steps, conversation: id }
}

/** What archiving answers (`ArchiveAnswer`): the keys as they stand, and how the cloud Thread's archive went. */
const ArchiveAnswerSchema = z.object({ keys: z.array(z.string()), cloud: z.object({ kind: z.string(), thread: z.string(), reason: z.string().optional() }).optional() }).loose()

/** Whether the host shows the conversation archived (`want`) within 15 s, as every window's snapshot says. */
async function shownArchived(conversation: string, want: boolean): Promise<boolean> {
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 100)))
    if (ArchiveAnswerSchema.parse(await call("mako:thread-archives", [])).keys.includes(`live:${conversation}`) === want) return true
  return false
}

async function archiveProof(harness: string): Promise<Proved> {
  const steps: Step[] = []
  const id = randomUUID()
  const answered: string[] = []
  const timed = async (step: string, work: () => Promise<string>) => {
    const started = performance.now()
    const done: Step = await work().then(
      (detail) => ({ step, ms: Math.round(performance.now() - started), ok: true, detail }),
      (error: Error) => ({ step, ms: Math.round(performance.now() - started), ok: false, detail: error.message }),
    )
    steps.push(done)
    console.log(`${"archive".padEnd(9)} ${step.padEnd(30)} ${done.ok ? "ok  " : "FAIL"} ${String(done.ms).padStart(7)} ms  ${done.detail ?? ""}`)
    return done.ok
  }
  const own = join(scratch, "archive-project")
  await run("git", ["clone", "-q", values.repository, own])
  const token = `archive-proof-${randomUUID().slice(0, 8)}`
  const cloudToken = `archived-cloud-${randomUUID().slice(0, 8)}`
  const mode = widestMode(harness)
  let folder = ""
  let cloudThread = ""
  if (!(await timed("a Thread, moved", async () => {
    const model = await freeModel(harness, own)
    const first = randomUUID()
    await call("mako:live-start", [harness, own, { conversationId: id, worktree: true, ...mode && { modeId: mode }, ...model && { tuning: { model } }, initialRequest: { id: first, text: `Create a file named archive-proof.txt in the current folder containing exactly one line: ${token}\nDo not commit it. Then reply with one short sentence that includes the word WRITTEN.`, attachments: [] } }])
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    folder = shot.session.cwd ?? ""
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    cloudThread = outcome.cloudThread
    return cloudThread
  }))) return { steps, conversation: id }
  // What its machine's checkout holds only in the cloud: archiving keeps it, and restoring brings it here. Only where a
  // turn runs on a machine with no sign-ins (OpenCode's free models): another harness's would wait there for one.
  const wroteThere = (await freeModel(harness, own)) !== undefined && await timed("a turn in the cloud", async () => {
    const turn = randomUUID()
    await call("mako:live-prompt", [id, turn, `Create a file named archive-cloud.txt in the current folder containing exactly one line: ${cloudToken}\nDo not commit it. Then reply with the word DONE.`, []])
    const shot = await until(id, (current) => settled(current, turn), 300_000, answered)
    const status = shot.requests.find((request) => request.id === turn)?.status
    if (status !== "completed") throw new Error(`the turn ended ${ended(shot, turn)}`)
    return "archive-cloud.txt written on its machine"
  })
  const archive = { id: randomUUID(), target: { kind: "live", id }, archived: true }
  if (!(await timed("archived from this Mac", async () => {
    const answer = ArchiveAnswerSchema.parse(await call("mako:thread-archive", [archive]))
    if (answer.cloud?.kind !== "archived") throw new Error(`${answer.cloud?.kind ?? "archived here only"}: ${answer.cloud?.reason ?? ""}`)
    // Shown archived by the account's word, as its stream says it a moment later: never a key of this Mac's own.
    if (!(await shownArchived(id, true))) throw new Error("this Mac doesn't show it archived")
    const plan = z.object({ phase: z.string() }).loose().parse(JSON.parse(await readFile(join(dataRoot, "cloud", "archives", `${archive.id}.json`), "utf8")))
    if (plan.phase !== "archived") throw new Error(`its plan reads ${plan.phase}`)
    console.log(`ARCHIVED ${cloudThread}`)
    return `its machine packed and ended; archived by the account's word`
  }))) return { steps, conversation: id }
  await timed("asked again: the same", async () => {
    const answer = ArchiveAnswerSchema.parse(await call("mako:thread-archive", [archive]))
    if (answer.cloud?.kind !== "archived") throw new Error(JSON.stringify(answer.cloud))
    return "archived, nothing asked twice"
  })
  await timed("a call refused", async () => {
    const refused = await call("mako:live-prompt", [id, randomUUID(), "Reply with the word NO.", []]).then(() => undefined, (error: Error) => error.message)
    if (!refused) throw new Error("a message to an archived Thread was taken")
    if (!/archived/i.test(refused)) throw new Error(refused)
    return refused
  })
  await timed("restored here", async () => {
    const answer = ArchiveAnswerSchema.parse(await call("mako:thread-archive", [{ id: randomUUID(), target: { kind: "live", id }, archived: false }]))
    if (answer.cloud?.kind !== "restored") throw new Error(`${answer.cloud?.kind}: ${answer.cloud?.reason ?? ""}`)
    if (!(await shownArchived(id, false))) throw new Error("still shown archived")
    if ((await readFile(join(folder, "archive-proof.txt"), "utf8")).trim() !== token) throw new Error("archive-proof.txt didn't come back")
    if (wroteThere && (await readFile(join(folder, "archive-cloud.txt"), "utf8").catch(() => "")).trim() !== cloudToken) throw new Error("what it wrote in the cloud didn't come back")
    console.log(`RESTORED ${cloudThread}`)
    return wroteThere ? "back here with what it wrote here and in the cloud" : "back here with what it wrote here"
  })
  return { steps, conversation: id }
}

/**
 * Machines cloned from one image, each asked for fresh randomness: a new process's random UUID, the kernel's boot id
 * and whether the kernel has a VM generation counter (which reseeds it as a snapshot is restored). Two machines that
 * print the same UUID draw the same randomness, and so mint the same IDs.
 */
async function entropy(harness: string, project: string, count: number): Promise<Proved> {
  const steps: Step[] = []
  const answered: string[] = []
  const seen: Array<{ uuid: string; boot: string; vmgenid: string }> = []
  const mode = widestMode(harness)
  const started = performance.now()
  for (let n = 0; n < count; n++) {
    const id = randomUUID()
    const first = randomUUID()
    await call("mako:live-start", [harness, project, { conversationId: id, worktree: true, ...mode && { modeId: mode }, initialRequest: { id: first, text: "Without running anything, reply with the word READY.", attachments: [] } }])
    await until(id, (current) => settled(current, first), 300_000, answered)
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    const turn = randomUUID()
    const command = `node -e 'console.log("UUID " + require("crypto").randomUUID())'; echo "BOOT $(cat /proc/sys/kernel/random/boot_id)"; echo "VMGENID $(ls /sys/bus/acpi/devices 2>/dev/null | grep -ci -e vmgen -e qemuvgid)"`
    await call("mako:live-prompt", [id, turn, `Run this exact shell command and reply with its output verbatim and nothing else: ${command}`, []])
    const shot = await until(id, (current) => settled(current, turn), 300_000, answered)
    const text = proseText(shot, 0) + JSON.stringify(shot.blocks)
    const pick = (label: string) => new RegExp(`${label} ([0-9a-f-]+)`).exec(text)?.[1] ?? "?"
    seen.push({ uuid: pick("UUID"), boot: pick("BOOT"), vmgenid: pick("VMGENID") })
    console.log(`${"entropy".padEnd(9)} machine ${n + 1}: ${JSON.stringify(seen.at(-1))}`)
  }
  const uuids = new Set(seen.map((each) => each.uuid))
  const ok = uuids.size === seen.length && !uuids.has("?")
  steps.push({ step: `${count} machines' randomness`, ms: Math.round(performance.now() - started), ok, detail: JSON.stringify(seen) })
  return { steps, conversation: "" }
}

/**
 * The move a quit or a sleep made of the Thread `asked` was in: its plan, once it has started where it lands or stopped.
 * The plans are this host's own record of every move (`<data root>/cloud/moves`).
 */
async function handedOffBy(asked: string, why: "quit" | "sleep", timeoutMs: number): Promise<string> {
  const folder = join(dataRoot, "cloud", "moves")
  const PlanSchema = z.object({ move: z.string(), asked: z.string(), phase: z.string(), reason: z.string().optional(), handingOff: z.object({ why: z.string() }).loose().optional() }).loose()
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 500))) {
    for (const name of await readdir(folder).catch(() => [])) {
      if (!name.endsWith(".json")) continue
      const plan = PlanSchema.safeParse(JSON.parse(await readFile(join(folder, name), "utf8").catch(() => "null"))).data
      if (plan?.asked !== asked || plan.handingOff?.why !== why) continue
      if (plan.phase === "started") return plan.move
      if (plan.phase === "kept-here") throw new Error(`the ${why} handoff ended ${plan.phase}: ${plan.reason ?? ""}`)
    }
  }
  throw new Error(`no ${why} handoff started within ${timeoutMs / 1000} s`)
}

/**
 * Quits the app as a person does, in its window: Cmd+Q (the window's own keyboard layer runs the quit command the
 * app menu's Quit sends it), then, once the sheet offers it, a click on "Hand off to the cloud and quit". Trusted input
 * through the window's DevTools socket, so the person's own windows keep their focus. Answers when the window closed.
 */
async function quitThroughWindow(): Promise<string> {
  if (!values.devtools) throw new Error("--handoff-by quit needs --devtools, the window's DevTools page socket")
  const socket = new WebSocket(values.devtools)
  await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject) })
  const closed = new Promise<number>((resolve) => socket.once("close", () => resolve(performance.now())))
  let next = 0
  const ReplySchema = z.object({ id: z.number().optional(), result: z.unknown().optional(), error: z.unknown().optional() }).loose()
  const pending = new Map<number, (message: z.infer<typeof ReplySchema>) => void>()
  socket.on("message", (data: Buffer) => {
    const message = ReplySchema.parse(JSON.parse(data.toString()))
    if (message.id) pending.get(message.id)?.(message)
  })
  type Params = Record<string, string | number | boolean>
  const command = (method: string, params: Params = {}) => new Promise<unknown>((resolve, reject) => {
    const sent = ++next
    pending.set(sent, (message) => (message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result)))
    socket.send(JSON.stringify({ id: sent, method, params }))
  })
  const evaluate = async (expression: string) => z.object({ result: z.object({ value: z.unknown().optional() }).loose() }).loose().parse(await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value
  const shot = async (name: string) => {
    const { data } = z.object({ data: z.string() }).parse(await command("Page.captureScreenshot", { format: "png" }))
    const path = join(dirname(values.report ?? join(tmpdir(), "x")), `quit-${name}.png`)
    await writeFile(path, Buffer.from(data, "base64"))
    return path
  }
  for (const type of ["keyDown", "keyUp"]) await command("Input.dispatchKeyEvent", { type, modifiers: 4, key: "q", code: "KeyQ", windowsVirtualKeyCode: 81, nativeVirtualKeyCode: 81 })
  const asked = performance.now()
  // The sheet offers the handoff once it has asked which Threads at work can go.
  let rect: { x: number; y: number } | undefined
  for (const deadline = Date.now() + 30_000; !rect && Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 100)))
    rect = z.object({ x: z.number(), y: z.number() }).optional().parse(await evaluate(`(() => { const b = document.querySelector("[data-handoff-action]"); if (!b || b.disabled) return undefined; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`))
  if (!rect) throw new Error(`the quit sheet offered no handoff (${await shot("sheet")})`)
  const offered = performance.now()
  const sheet = await shot("sheet")
  for (const type of ["mousePressed", "mouseReleased"]) await command("Input.dispatchMouseEvent", { type, x: rect.x, y: rect.y, button: "left", clickCount: 1 })
  const clicked = performance.now()
  await new Promise((resolve) => setTimeout(resolve, 300))
  const going = await shot("handing-off").catch(() => "the window had closed")
  const gone = await Promise.race([closed, new Promise<undefined>((resolve) => setTimeout(resolve, 120_000))])
  if (gone === undefined) throw new Error(`the window didn't close within two minutes of the click (${await shot("stuck")})`)
  return `Cmd+Q to the sheet's offer ${((offered - asked) / 1000).toFixed(1)} s, click to the window closed ${((gone - clicked) / 1000).toFixed(1)} s; ${sheet}, ${going}`
}

/** What the proof's app prints of the value it read: a hash, never the value. */
const valueHash = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16)

/** The app a carried-files proof runs: it reads `.env` itself, as an app's own loader does, and says only a hash of it. */
const CARRY_PROOF_APP = `import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
let value
try {
  value = /^CARRY_PROOF_TOKEN=(.*)$/m.exec(readFileSync(".env", "utf8"))?.[1]
} catch {}
console.log(value ? \`carry-proof sha256 \${createHash("sha256").update(value).digest("hex").slice(0, 16)}\` : "carry-proof missing")
createServer((_request, response) => response.end("ok")).listen(Number(process.env.PORT))
`

/**
 * A project's carried files on a move (\`--carried\`): its recipe carries \`.env\` and names the secret its app reads.
 * Copied to the account's store with the person's word, it reaches the machine before the app starts there; back
 * here it's as it was; changed here, the next move's machine has the new one; removed from the cloud in Settings, the
 * next start there says it's missing.
 */
async function carriedProof(harness: string, project: string): Promise<Proved> {
  const steps: Step[] = []
  const id = randomUUID()
  const answered: string[] = []
  const timed = async (step: string, work: () => Promise<string | undefined>) => {
    const started = performance.now()
    try {
      const detail = await work()
      const done: Step = { step, ms: Math.round(performance.now() - started), ok: true }
      if (detail) done.detail = detail
      steps.push(done)
    } catch (error) {
      steps.push({ step, ms: Math.round(performance.now() - started), ok: false, detail: error instanceof Error ? error.message : String(error) })
    }
    const last = steps.at(-1)!
    console.log(`${"carried".padEnd(9)} ${step.padEnd(30)} ${last.ok ? "ok  " : "FAIL"} ${String(last.ms).padStart(7)} ms  ${last.detail ?? ""}`)
    return last.ok
  }
  const proved = (): Proved => ({ steps, conversation: id })
  const dummies = [`carry-proof-${randomUUID()}`, `carry-proof-${randomUUID()}`]
  if (values.report) await writeFile(join(dirname(values.report), "carried-values.txt"), `${dummies.join("\n")}\n`, { mode: 0o600 })
  const envLine = (value: string) => `# the proof's dummy secret\nCARRY_PROOF_TOKEN=${value}\n`
  let folder = ""
  let booted = false

  if (!(await timed("a project carrying .env", async () => {
    await mkdir(join(project, ".mako"), { recursive: true })
    await writeFile(join(project, ".mako", "recipe.json"), `${JSON.stringify({ processes: { web: { command: "node carry-proof-app.mjs", port: "{port}" } }, carry: [".env"], secretNames: ["CARRY_PROOF_TOKEN"] }, null, 2)}\n`)
    await writeFile(join(project, "carry-proof-app.mjs"), CARRY_PROOF_APP)
    await git(project, "add", ".mako/recipe.json", "carry-proof-app.mjs")
    await git(project, "-c", "user.name=Mako proof", "-c", "user.email=proof@mako.local", "commit", "-q", "-m", "carried-files proof: a recipe carrying .env, and an app reading it")
    // Ignored on this Mac alone, as a person's own exclude does: the machine's clone has no rule for it of its own.
    await writeFile(join(project, ".git", "info", "exclude"), ".env\n", { flag: "a" })
    await writeFile(join(project, ".env"), envLine(dummies[0]!), { mode: 0o600 })
    // A committed recipe runs nothing, its carried files included, until the person approves it as it's written: the
    // proof plays the person on its card, as it does at the sign-in page, and the account keeps it for the machine too.
    const setup = RecipeSetupSchema.parse(await call("mako:project-app-setup", [project]))
    if (setup.recipe.approval) await call("mako:recipe-approve", [setup.recipe.approval.project, setup.recipe.approval.fingerprint])
    return setup.recipe.approval ? `approved its recipe for ${setup.recipe.approval.project}` : undefined
  }))) return proved()

  if (!(await timed("start in its worktree", async () => {
    const first = randomUUID()
    const mode = widestMode(harness)
    await call("mako:live-start", [harness, project, { conversationId: id, worktree: true, ...mode && { modeId: mode }, ...standIn && { tuning: { model: standIn.model } }, initialRequest: { id: first, text: "Without running anything, reply with the word READY.", attachments: [] } }])
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    folder = shot.session.cwd ?? ""
    const here = await readFile(join(folder, ".env"), "utf8")
    if (here !== envLine(dummies[0]!)) throw new Error("the worktree's .env isn't the main checkout's")
    return "the worktree got .env from the main checkout, as the recipe carries it"
  }))) return proved()

  const CarriedSchema = z.object({ decision: z.string(), files: z.array(z.object({ path: z.string(), cloud: z.object({ current: z.boolean() }).nullable(), kept: z.boolean() }).loose()) }).loose()
  // Every step after needs `.env` in the account's store: one that failed ends the proof with its report.
  if (!(await timed("asked, then allowed", async () => {
    const before = CarriedSchema.parse(await call("mako:cloud-carried-files", [folder]))
    // What a project carries is its recipe's list, and a recipe the account keeps for the repository outranks the one
    // committed here (the account's syncs down by the first read after sign-in): then this proof's isn't in force.
    if (!before.files.some((file) => file.path === ".env"))
      throw new Error(`the recipe in force isn't this proof's: it carries ${before.files.map((file) => file.path).join(", ") || "nothing"}, not .env. The account keeps a recipe for ${values.repository}, which outranks the project's committed .mako/recipe.json; run the proof with --repository naming one the account keeps no recipe for`)
    if (before.decision !== "unasked" || before.files.some((file) => file.cloud)) throw new Error(`before the person's word: ${JSON.stringify(before)}`)
    const after = CarriedSchema.parse(await call("mako:cloud-carried-files-decide", [folder, true]))
    if (after.files.find((file) => file.path === ".env")?.cloud?.current !== true) throw new Error(`after it: ${JSON.stringify(after)}`)
    return ".env in the account's store"
  }))) return proved()

  /** Moves the Thread, opens its folder in this run's tab, and starts its app there; answers the app's first line, or why it didn't start. */
  /**
   * Moves the Thread and opens its folder in this run's tab; answers `.env` as a window there reads it on the machine,
   * which may withhold a secret's contents from another computer and then says why.
   */
  const moveThere = async (): Promise<{ contents: string; withheld?: string }> => {
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "moved") throw new Error(`the move: ${outcome.kind}: ${outcome.reason}`)
    // This run's own tab, opened on the moved folder: its app calls go to the machine, as a window's do.
    if (!booted) booted = Boolean(await call("mako:boot", []))
    await call("mako:set-cwd", [folder, id])
    // A file the person removed from the cloud isn't there at all: the app's start says so, which is what's proved then.
    return call("mako:read-file", [".env"]).then(
      (answer) => FileReadSchema.parse(answer),
      (error: Error) => {
        if (!/No file named/.test(error.message)) throw error
        return { contents: "" }
      },
    )
  }
  const moveAndStart = async (): Promise<{ problems: string[]; line: string }> => {
    await moveThere()
    return startThere()
  }
  const startThere = async (): Promise<{ problems: string[]; line: string }> => {
    // A start the recipe's named secrets refuse throws, saying which; the proof reads it as the window shows it.
    const started = await call("mako:thread-app-start", [folder]).then(
      (answer) => z.object({ problems: z.array(z.string()) }).parse(answer).problems,
      (error: Error) => [error.message],
    )
    if (started.length) {
      // A recipe the machine doesn't find: what its checkout holds, read there, says whether it got the file.
      if (started.some((problem) => problem.includes("no recipe yet"))) {
        const recipe = await call("mako:read-file", [".mako/recipe.json"]).then(() => "it reads .mako/recipe.json", (error: Error) => `it can't read .mako/recipe.json: ${error.message.slice(0, 160)}`)
        const [head] = GitLogSchema.parse(await call("mako:git-log", [3]))
        started.push(`on the machine ${recipe}; its HEAD is "${head?.subject ?? "none"}"`)
      }
      return { problems: started, line: "" }
    }
    for (const deadline = Date.now() + 120_000; ; await new Promise((resolve) => setTimeout(resolve, 500))) {
      const output = z.object({ text: z.string() }).loose().parse(await call("mako:thread-app-output", [folder, "process:web"]))
      const line = /carry-proof (sha256 [0-9a-f]{16}|missing)/.exec(output.text)?.[0]
      if (line) {
        await call("mako:thread-app-stop", [folder])
        return { problems: [], line }
      }
      if (Date.now() > deadline) throw new Error(`the app said nothing of .env within two minutes: ${output.text.slice(-300)}`)
    }
  }
  const back = async () => {
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, randomUUID()]))
    if (outcome.kind !== "back") throw new Error(`the way back: ${JSON.stringify(outcome)}`)
    await call("mako:set-cwd", [folder])
  }

  if (!(await timed("moved", async () => {
    const there = await moveThere()
    if (there.contents === envLine(dummies[0]!)) return "the machine's checkout has the .env the person allowed, read there"
    // The machine links a carried file in from the account's store and keeps it out of Git, and a read from another
    // computer is withheld: its app, which reads it there, is what shows it landed.
    if (!there.withheld) throw new Error(`the machine's .env reads ${there.contents.length} other characters`)
    return `its .env is withheld from this computer (${there.withheld}); the app there reads it`
  }))) return proved()
  // The way back is asked whatever the app did, so the Thread comes home.
  const appRan = await timed("its app there reads .env", async () => {
    const { problems, line } = await startThere()
    if (problems.length) throw new Error(`the app didn't start: ${problems.join("; ")}`)
    if (line !== `carry-proof sha256 ${valueHash(dummies[0]!)}`) throw new Error(`the app read another value: ${line}`)
    return line
  })

  if (values.pause) await pauseInCloud(Number(values.pause))

  if (!(await timed("back, .env unchanged", async () => {
    await back()
    const info = await lstat(join(folder, ".env"))
    if (!info.isFile()) throw new Error("the worktree's .env isn't a file of its own any more")
    if ((await readFile(join(folder, ".env"), "utf8")) !== envLine(dummies[0]!)) throw new Error("the worktree's .env changed on the way back")
    return "the same file, the same value"
  }))) return proved()
  // The later moves start the app again, so they say nothing more once it can't start there.
  if (!appRan) return proved()

  if (!(await timed("changed here, moved again", async () => {
    await writeFile(join(project, ".env"), envLine(dummies[1]!))
    const { problems, line } = await moveAndStart()
    if (problems.length) throw new Error(`the app didn't start: ${problems.join("; ")}`)
    if (line !== `carry-proof sha256 ${valueHash(dummies[1]!)}`) throw new Error(`the machine has an older value: ${line}`)
    await back()
    return line
  }))) return proved()

  await timed("removed in Settings, missing", async () => {
    const kept = CarriedSchema.parse(await call("mako:cloud-carried-files-keep", [folder, ".env", true]))
    if (!kept.files.find((file) => file.path === ".env")?.kept) throw new Error(`not kept here: ${JSON.stringify(kept)}`)
    const { problems, line } = await moveAndStart()
    if (!problems.some((problem) => problem.includes("no value for CARRY_PROOF_TOKEN"))) throw new Error(`the start didn't say it's missing: ${problems.join("; ") || line}`)
    await back()
    return problems.join("; ").slice(0, 240)
  })
  return proved()
}

/** Waits while a Thread is in the cloud, for a recording: `seconds` at most, or until the data root's `continue` file. */
async function pauseInCloud(seconds: number): Promise<void> {
  const go = join(dataRoot, "continue")
  console.log(`PAUSED in the cloud for up to ${seconds} s: create ${go} to go on`)
  for (const deadline = Date.now() + seconds * 1_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 1_000))) {
    if (await lstat(go).then(() => true, () => false)) break
  }
  console.log("going on")
}

/** A Thread started in a worktree of `project`, its first turn writing `file` with `token`, settled: its folder. */
async function startWriting(harness: string, project: string, id: string, file: string, token: string, answered: string[]): Promise<string> {
  const first = randomUUID()
  const mode = widestMode(harness)
  await call("mako:live-start", [harness, project, { conversationId: id, worktree: true, ...mode && { modeId: mode }, ...standIn && { tuning: { model: standIn.model } }, initialRequest: { id: first, text: `Create a file named ${file} in the current folder containing exactly one line: ${token}\nDo not commit it. Then reply with one short sentence that includes the word WRITTEN.`, attachments: [] } }])
  const shot = await until(id, (current) => settled(current, first), 300_000, answered)
  const folder = shot.session.cwd ?? ""
  if ((await readFile(join(folder, file), "utf8").catch(() => "")).trim() !== token) throw new Error(`${file} in ${folder} doesn't hold the token`)
  return folder
}

/** A Thread moved to the cloud and left there, for another device's run to take (`--leave`). */
async function leaveProof(harness: string, project: string): Promise<Proved> {
  const { steps, timed } = stepper("leave")
  const id = randomUUID()
  const token = `left-proof-${randomUUID().slice(0, 8)}`
  await timed("moved, left in the cloud", async () => {
    await startWriting(harness, project, id, "left-proof.txt", token, [])
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    console.log(`LEFT ${id} ${token}`)
    return outcome.cloudThread
  })
  return { steps, conversation: id }
}

/** A Thread another device left in the cloud, taken by this one into its project (`--take <conversation>:<token>`). */
async function takeProof(taken: string, project: string): Promise<Proved> {
  const { steps, timed } = stepper("take")
  const [id = "", token = ""] = taken.split(":")
  let folder = ""
  const took = await timed("taken from the cloud", async () => {
    const asked = async (options: { project?: string }) => ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, randomUUID(), options]))
    let outcome = await eventually(180_000, async () => {
      const answer = await asked({}).catch((error: Error) => (/isn't in a Thread|no such|unknown/i.test(error.message) ? undefined : Promise.reject(error)))
      return answer
    })
    if (outcome.kind === "stayed" && outcome.missing) outcome = await asked({ project })
    if (outcome.kind !== "back") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    const shot = await snapshot(id)
    if (shot.elsewhere) throw new Error("this computer still reads it as the cloud's")
    folder = shot.session.cwd ?? ""
    const there = (await readFile(join(folder, "left-proof.txt"), "utf8").catch(() => "")).trim()
    if (there !== token) throw new Error(`left-proof.txt in ${folder} reads ${JSON.stringify(there.slice(0, 60))}`)
    return `into ${folder}, with left-proof.txt`
  })
  if (took) await timed("a turn here after", async () => {
    const turn = randomUUID()
    const before = (await snapshot(id)).blocks.length
    await call("mako:live-prompt", [id, turn, "Without running anything, write one line starting with MEMORY: followed by the exact line you wrote into left-proof.txt earlier in this conversation, from memory.", []])
    const shot = await until(id, (current) => settled(current, turn), 300_000, [])
    if (shot.requests.find((request) => request.id === turn)?.status !== "completed") throw new Error(`the turn ended ${ended(shot, turn)}`)
    if (!proseText(shot, before).includes(token)) throw new Error(`it didn't remember the token: ${proseText(shot, before).slice(0, 200)}`)
    return "the same session: remembered the token"
  })
  return { steps, conversation: id }
}

/**
 * A Thread that commits `Readme` beside `README` in the cloud, a clash its checkout here never had: the way back is
 * refused and writes nothing here that would lose one of them. The twin goes with the move staged by Git's index, as
 * no disk here holds both, and leaves this index once the Thread is away, so only the cloud's commit has both.
 */
async function twinNamesProof(harness: string, project: string): Promise<Proved> {
  const { steps, timed } = stepper("twins")
  const id = randomUUID()
  const token = `twin-proof-${randomUUID().slice(0, 8)}`
  let folder = ""
  let twin = ""
  let before = ""
  if (!(await timed("Readme staged beside README", async () => {
    folder = await startWriting(harness, project, id, "twin-proof.txt", token, [])
    const names = (await git(folder, "ls-files")).split("\n")
    const upper = names.find((name) => name.toLowerCase() === "readme")
    if (!upper) throw new Error("the project has no README to set a twin beside")
    twin = upper === "Readme" ? "README" : "Readme"
    const blob = execFileSync("git", ["-C", folder, "hash-object", "-w", "--stdin"], { input: `${token}\n`, encoding: "utf8" }).trim()
    await git(folder, "update-index", "--add", "--cacheinfo", `100644,${blob},${twin}`)
    return `${twin} staged beside ${upper}; here: ${await git(folder, "status", "--short") || "clean"}`
  }))) return { steps, conversation: id }
  if (!(await timed("moved", async () => {
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    // Out of the index only: Git refuses `rm --cached` of a file staged unlike both the disk and HEAD.
    await git(folder, "update-index", "--force-remove", "--", twin)
    before = `${await git(folder, "rev-parse", "HEAD")} ${await git(folder, "status", "--porcelain")}`
    return `${outcome.cloudThread}; ${twin} left this index`
  }))) return { steps, conversation: id }
  await call("mako:boot", [])
  await call("mako:set-cwd", [folder, id])
  const committed = await timed("committed with both names there", async () => {
    await call("mako:git-commit", [`twin names ${token}`])
    const [head] = GitLogSchema.parse(await call("mako:git-log", [3]))
    if (head?.subject !== `twin names ${token}`) throw new Error(`its head is "${head?.subject ?? "none"}"`)
    const status = GitStatusSchema.parse(await call("mako:git-status", []))
    return `HEAD "${head.subject}"; changes: ${status.files.map((file) => `${file.staged ? "staged " : ""}${file.status} ${file.path}`).join(", ") || "none"}`
  })
  await call("mako:set-cwd", [folder])
  if (committed) await timed("the way back refused, nothing written", async () => {
    const outcome = AnyReturnSchema.parse(await call("mako:thread-return", [id, randomUUID()]))
    const after = `${await git(folder, "rev-parse", "HEAD")} ${await git(folder, "status", "--porcelain")}`
    if (after !== before) throw new Error(`${outcome.kind}: the worktree here changed (${after.slice(0, 200)}); ${JSON.stringify(outcome).slice(0, 300)}`)
    if (outcome.kind === "back") throw new Error(`it came back over a tree this disk can't hold: ${JSON.stringify(outcome).slice(0, 300)}`)
    return `${outcome.kind}: ${JSON.stringify(outcome).slice(0, 400)}`
  })
  return { steps, conversation: id }
}

/**
 * A Thread working when its device goes off (`--off-mid-turn`): its first turn writes `off-proof.txt`, a second runs a
 * long command, the account hears it started with the checkpoint it goes on from, and the host is killed. Another
 * device continues it in the cloud (`--continue`) and says so with the data root's `back` file; the host starts again on
 * its data root, joins the Thread where it went on, and brings it home to its worktree with the file.
 */
async function offMidTurnProof(harness: string, project: string): Promise<Proved> {
  const { steps, timed } = stepper("off")
  const id = randomUUID()
  const token = `off-proof-${randomUUID().slice(0, 8)}`
  const held = randomUUID()
  let folder = ""
  const logLines = async () => (await readFile(join(dataRoot, "logs", "host.log"), "utf8").catch(() => "")).split("\n")
  if (!(await timed("working when it goes off", async () => {
    folder = await startWriting(harness, project, id, "off-proof.txt", token, [])
    const before = (await logLines()).length
    await call("mako:live-prompt", [id, held, "Run the shell command `node -e \"setTimeout(() => console.log('OFF-DONE'), 900000)\"` in the foreground, then reply with the word FINISHED.", []])
    await until(id, (current) => ["dispatching", "running"].includes(current.requests.find((request) => request.id === held)?.status ?? ""), 120_000, [])
    // The account hears the turn started, with the checkpoint a continue goes on from (`cloud-checkpoints.ts`).
    await eventually(120_000, async () => (await logLines()).slice(before - 1).find((line) => /a Thread's turn started: its cloud checkpoint says so/.test(line)))
    return `${folder}: off-proof.txt written, a turn running, the account told`
  }))) return { steps, conversation: id }
  const stopped = await timed("off mid-turn", async () => {
    if (!spawned) throw new Error("--off-mid-turn needs --spawn-host: it stops the host it started")
    await spawned.stop()
    console.log(`OFF ${id} ${token}`)
    return "the host killed, sending the account no word, as a lost power supply does"
  })
  if (!stopped) return { steps, conversation: id }
  const go = join(dataRoot, "back")
  console.log(`WAITING for ${go}`)
  for (const deadline = Date.now() + 45 * 60_000; !(await lstat(go).then(() => true, () => false)); await new Promise((resolve) => setTimeout(resolve, 2_000)))
    if (Date.now() > deadline) throw new Error(`nothing said the Thread was continued elsewhere within 45 minutes (${go})`)
  const joined = await timed("back on, joined it in the cloud", async () => {
    const before = (await logLines()).length
    spawned = await startHost!()
    // The host asks the account whose the Sessions it held are, and gives up here the one continued in the cloud.
    const given = await eventually(300_000, async () => (await logLines()).slice(before - 1)
      .find((line) => /a Thread continued in the cloud while this Mac was off was given up here.*outcome=released/.test(line)))
    const shot = await snapshot(id).then((current) => `it reads as ${current.elsewhere ?? "here"}; ${current.requests.map((request) => `${request.id === held ? "held turn" : request.continues ? `continued (${request.continues.reason})` : "turn"} ${request.status}`).join(", ")}`, (error: Error) => `its snapshot: ${error.message.slice(0, 200)}`)
    return `${given.match(/elapsedMs=\d+/)?.[0] ?? "given up here"}; ${shot}`
  })
  if (!joined) return { steps, conversation: id }
  await timed("brought home", async () => {
    // A Thread goes back between turns, so the way back waits out the turn continued in the cloud. Just after the
    // release, this computer can still read the Thread as its own for a moment; both refusals are kept for the report.
    const started = Date.now()
    const refusals = new Set<string>()
    let outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, randomUUID()]))
    for (const deadline = started + 15 * 60_000; outcome.kind === "stayed" && /running a turn|runs on this computer already/.test(outcome.reason) && Date.now() < deadline;) {
      refusals.add(outcome.reason)
      await new Promise((resolve) => setTimeout(resolve, 5_000))
      outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, randomUUID()]))
    }
    if (outcome.kind !== "back") throw new Error(`the way back: ${JSON.stringify(outcome).slice(0, 400)}`)
    const there = (await readFile(join(folder, "off-proof.txt"), "utf8").catch(() => "")).trim()
    if (there !== token) throw new Error(`off-proof.txt in ${folder} reads ${JSON.stringify(there.slice(0, 60))}`)
    return `into ${folder}, with off-proof.txt, after ${Math.round((Date.now() - started) / 1000)} s${refusals.size ? ` (first refused: ${[...refusals].join(" / ")})` : ""}`
  })
  return { steps, conversation: id }
}

const ContinueOfferAnswerSchema = z.object({ offer: z.looseObject({ offer: z.boolean(), why: z.string().optional(), checkpoint: z.unknown().optional() }), waiting: z.number() })
const ContinueOutcomeSchema = z.looseObject({ kind: z.string(), cloudThread: z.string().optional(), reason: z.string().optional() })

/** A Thread whose device went off mid-turn (`--continue <conversation>:<token>`), continued in the cloud from here. */
async function continueProof(taken: string): Promise<Proved> {
  const { steps, timed } = stepper("continue")
  const [id = "", token = ""] = taken.split(":")
  const offered = await timed("offered while its device is off", async () => {
    // The account offers it once it marks the device quiet; until then it says why not, which is kept for the report.
    let why = ""
    const answer = await eventually(20 * 60_000, async () => {
      const read = await call("mako:thread-continue-offer", [id]).then((value) => ContinueOfferAnswerSchema.parse(value), (error: Error) => {
        why = error.message
        return undefined
      })
      if (read && !read.offer.offer) why = read.offer.why ?? "not offered"
      return read?.offer.offer ? read : undefined
    }).catch((error: Error) => Promise.reject(new Error(`${error.message}; last: ${why.slice(0, 300)}`)))
    return answer.offer.checkpoint ? "from its device's cloud checkpoint" : "with no checkpoint: from the branch as pushed"
  })
  if (!offered) return { steps, conversation: id }
  const continued = await timed("continued in the cloud", async () => {
    const outcome = ContinueOutcomeSchema.parse(await call("mako:thread-continue", [id, randomUUID()]))
    if (outcome.kind !== "continued") throw new Error(`${outcome.kind}: ${outcome.reason ?? ""}`)
    return outcome.cloudThread ?? ""
  })
  if (!continued) return { steps, conversation: id }
  await timed("its checkpoint there", async () => {
    const shot = await eventually(180_000, async () => {
      const current = await snapshot(id).catch(() => undefined)
      return current?.session.cwd ? current : undefined
    })
    await call("mako:boot", [])
    await call("mako:set-cwd", [shot.session.cwd, id])
    const there = FileReadSchema.parse(await call("mako:read-file", ["off-proof.txt"]))
    if (there.contents.trim() !== token) throw new Error(`off-proof.txt on the machine reads ${JSON.stringify(there.contents.slice(0, 60))}${there.withheld ? ` (${there.withheld})` : ""}`)
    console.log(`CONTINUED ${id}`)
    return `at ${shot.session.cwd} with off-proof.txt; ${shot.requests.map((request) => `${request.continues ? `continued (${request.continues.reason})` : "turn"} ${request.status}`).join(", ")}`
  })
  return { steps, conversation: id }
}

/** A proof's steps, and the way each is taken: timed, printed as it finishes, answering whether it passed. */
type Stepper = { steps: Step[]; timed(step: string, work: () => Promise<string>): Promise<boolean> }

/** A proof's steps, timed and printed under `label` as they finish; each answers whether it passed. */
function stepper(label: string): Stepper {
  const steps: Step[] = []
  return {
    steps,
    async timed(step, work) {
      const started = performance.now()
      const done: Step = await work().then(
        (detail) => ({ step, ms: Math.round(performance.now() - started), ok: true, detail }),
        (error: Error) => ({ step, ms: Math.round(performance.now() - started), ok: false, detail: error.message }),
      )
      steps.push(done)
      console.log(`${label.padEnd(9)} ${step.padEnd(30)} ${done.ok ? "ok  " : "FAIL"} ${String(done.ms).padStart(7)} ms  ${done.detail ?? ""}`)
      return done.ok
    },
  }
}

/** Waits until `check` answers, a second at a time, up to `ms`; the last error says why it didn't. */
async function eventually<Value>(ms: number, check: () => Promise<Value | undefined>): Promise<Value> {
  let last: unknown
  for (const deadline = Date.now() + ms; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 1_000))) {
    try {
      const value = await check()
      if (value !== undefined) return value
    } catch (error) {
      last = error
    }
  }
  throw last instanceof Error ? last : new Error(`not within ${ms / 1000} s`)
}

/** Sends a turn and waits for it to complete, answering permissions; answers what it said and its tools showed. */
async function turn(id: string, text: string, answered: string[]): Promise<string> {
  const request = randomUUID()
  const before = (await snapshot(id)).blocks.length
  await call("mako:live-prompt", [id, request, text, []])
  const shot = await until(id, (current) => settled(current, request), 300_000, answered)
  if (shot.requests.find((each) => each.id === request)?.status !== "completed") throw new Error(`the turn ended ${ended(shot, request)}`)
  return blockText(shot, before)
}

const MovePlanFileSchema = z.object({
  phase: z.string(), cloudThread: z.string(), folder: z.string(), project: z.string().optional(), timings: z.record(z.string(), z.number()),
  carry: z.object({ manifest: z.object({ repositories: z.array(z.object({ path: z.string() }).loose()), outside: z.array(z.object({ path: z.string() }).loose()), left: z.array(z.object({ path: z.string(), why: z.string() })), history: z.boolean() }).loose() }).loose().optional(),
  takesCarry: z.boolean().optional(),
}).loose()
const movePlan = async (move: string) => MovePlanFileSchema.parse(JSON.parse(await readFile(join(dataRoot, "cloud", "moves", `${move}.json`), "utf8")))
const timingsOf = (timings: Record<string, number>, order: readonly string[]) => order.filter((name) => name in timings).map((name) => `${name} ${(timings[name]! / 1000).toFixed(1)} s`).join(", ")

/**
 * Every kind of Thread a move takes, on one harness: from the main checkout, with files outside the project, followed
 * while away, changed here meanwhile, and merged on the way back (`--every-kind`). In a clone of its own.
 */
async function everyKindProof(harness: string): Promise<Proved> {
  const { steps, timed } = stepper(harness)
  let id: string = randomUUID()
  const answered: string[] = []
  const own = join(scratch, `every-kind-${harness}`)
  await run("git", ["clone", "-q", values.repository, own])
  const token = randomUUID().slice(0, 8)
  // Outside the project, where a machine holds files at the same path: a note the Thread wrote and one it only wrote once.
  const outside = `/tmp/mako-move-outside-${token}`
  const notes = join(outside, "notes.txt")
  const other = join(outside, "other.txt")
  const mode = widestMode(harness)
  const first = randomUUID()
  let folder = ""
  let cloudThread = ""
  const moveId = randomUUID()
  const scripted = harness === "opencode" && values["scripted-opencode"] ? await scriptedOpenCode(own) : undefined
  const inWorktree = values["every-kind-worktree"]
  if (!(await timed(inWorktree ? "in its own worktree" : "in the main checkout", async () => {
    const model = scripted?.model ?? (await freeModel(harness, own))
    await call("mako:live-start", [harness, own, { conversationId: id, ...inWorktree && { worktree: true }, ...mode && { modeId: mode }, ...model && { tuning: { model } }, initialRequest: { id: first, text: `Do these three things, using your file-writing tool where you have one:\n1. Create a file named move-proof.txt in the current folder containing exactly one line: HERE-${token}\n2. Create the file ${notes} (make its folder) containing exactly one line: NOTES-${token}\n3. Create the file ${other} containing exactly one line: OTHER-${token}\nDo not commit anything. Then reply with one short sentence that includes the word WRITTEN.`, attachments: [] } }])
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    folder = shot.session.cwd ?? ""
    if (inWorktree ? !/\/worktrees\//.test(folder) : folder !== own) throw new Error(`not in ${inWorktree ? "its own worktree" : "the main checkout"}: ${folder}`)
    const written = [await readFile(join(folder, "move-proof.txt"), "utf8"), await readFile(notes, "utf8"), await readFile(other, "utf8")].map((each) => each.trim())
    if (written.join(" ") !== `HERE-${token} NOTES-${token} OTHER-${token}`) throw new Error(`it wrote ${JSON.stringify(written)}; said: ${blockText(shot, 0).replace(/\s+/g, " ").slice(0, 300)}`)
    return `${folder.replace(scratch, "…").replace(/^.*\/worktrees\//, "…/worktrees/")}, and two files in ${outside}`
  }))) return { steps, conversation: id }

  if (!(await timed(inWorktree ? "moved" : "moved in one step", async () => {
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, moveId]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    cloudThread = outcome.cloudThread
    if (outcome.conversation) id = outcome.conversation
    const plan = await movePlan(moveId)
    folder = plan.folder
    if (!/\/worktrees\//.test(folder)) throw new Error(`moved from ${folder}, not its own worktree`)
    const status = await git(own, "status", "--porcelain")
    if (status) throw new Error(`the main checkout kept changes: ${status}`)
    const carried = plan.carry?.manifest.outside.map((entry) => entry.path).sort() ?? []
    const expected = [notes, other].sort()
    if (!plan.takesCarry) throw new Error("the machine didn't take a carry")
    if (JSON.stringify(carried) !== JSON.stringify(expected)) throw new Error(`it carried ${JSON.stringify(carried)} from outside, not ${JSON.stringify(expected)}; left ${JSON.stringify(plan.carry?.manifest.left)}`)
    if (!plan.carry?.manifest.history) throw new Error("its file history didn't go")
    return `${outcome.conversation ? "forked" : "the same conversation"} onto ${folder.replace(/^.*\/worktrees\//, "…/worktrees/")}; outside 2, history; ${timingsOf(plan.timings, ["made", "ahead", "released", "sent", "handed", "claimed", "started"])}`
  }))) return { steps, conversation: id }

  await timed("a turn in the cloud", async () => {
    // And what its Git can reach from there: fetching the repository, and pushing to it (a dry run, which sends nothing).
    const access = `git fetch --dry-run origin >/dev/null 2>&1 && echo FETCH-YES || echo FETCH-NO; git push --dry-run origin HEAD:refs/heads/mako-proof-${token} >/dev/null 2>&1 && echo PUSH-YES || echo PUSH-NO`
    const said = await turn(id, `Run exactly this shell command: \`uname -s; cat ${notes}; ${access}\` and show its output. Then replace the contents of move-proof.txt in the current folder with exactly one line: CLOUD-${token}, and append the line CLOUD-${token} to ${notes} and to ${other}. Reply with one short sentence that includes the word DONE.`, answered)
    if (!said.includes("Linux")) throw new Error(`it didn't run on its machine: ${said.replace(/\s+/g, " ").slice(0, 300)}`)
    if (!said.includes(`NOTES-${token}`)) throw new Error(`the outside file didn't arrive: ${said.replace(/\s+/g, " ").slice(0, 300)}`)
    // As the command printed them, one under the other (a newline, escaped in the blocks' JSON): the prompt names both
    // answers, with the push command between them.
    const [, fetched, pushed] = /FETCH-(YES|NO)(?:\\n|\s)+PUSH-(YES|NO)/.exec(said) ?? []
    const git = fetched && pushed ? `its Git ${fetched === "YES" ? "fetches" : "can't fetch"} and ${pushed === "YES" ? "pushes" : "can't push"}` : "its Git access unsaid"
    return `on its machine, the outside file there at its path; ${git}`
  })

  await timed("the worktree here follows", async () => {
    const started = performance.now()
    await eventually(60_000, async () => ((await readFile(join(folder, "move-proof.txt"), "utf8")).trim() === `CLOUD-${token}` ? true : undefined))
    return `move-proof.txt reads the cloud's turn here, ${((performance.now() - started) / 1000).toFixed(1)} s after it ended`
  })

  // The person, meanwhile: the worktree and an outside file, here.
  await writeFile(join(folder, "move-proof.txt"), `PERSON-${token}\n`)
  await writeFile(join(folder, "person.txt"), `the person's own ${token}\n`)
  await writeFile(other, `the person's other ${token}\n`)
  await timed("changed here, following stops", async () => {
    await turn(id, `Replace the contents of move-proof.txt in the current folder with exactly one line: CLOUD2-${token}. Reply with one short sentence that includes the word DONE.`, answered)
    const file = join(dataRoot, "cloud", "follow", `${cloudThread}.json`)
    const edited = await eventually(60_000, async () => z.object({ edited: z.object({ folders: z.array(z.string()) }).optional() }).loose().parse(JSON.parse(await readFile(file, "utf8"))).edited)
    const here = (await readFile(join(folder, "move-proof.txt"), "utf8")).trim()
    if (here !== `PERSON-${token}`) throw new Error(`the person's edit was written over: ${here}`)
    return `stopped for ${edited.folders.map((each) => each.replace(/^.*\/worktrees\//, "…/")).join(", ")}; the person's edit stands`
  })

  await timed("back, merged", async () => {
    const back = randomUUID()
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, back]))
    if (outcome.kind !== "back") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    const landed = outcome.landed
    if (!landed) throw new Error("it came back saying nothing merged")
    const merged = [...landed.merged].sort()
    if (JSON.stringify(merged) !== JSON.stringify(["move-proof.txt", "person.txt"]) || JSON.stringify(landed.conflicts) !== JSON.stringify(["move-proof.txt"])) throw new Error(`landed ${JSON.stringify(landed)}`)
    const proof = await readFile(join(folder, "move-proof.txt"), "utf8")
    if (!proof.includes(`PERSON-${token}`) || !proof.includes(`CLOUD2-${token}`) || !proof.includes("<<<<<<< ")) throw new Error(`move-proof.txt reads ${JSON.stringify(proof)}`)
    if ((await readFile(join(folder, "person.txt"), "utf8")).trim() !== `the person's own ${token}`) throw new Error("the person's new file didn't stay")
    if (!(await readFile(notes, "utf8")).includes(`CLOUD-${token}`)) throw new Error("the outside file the person didn't change wasn't put in place")
    if ((await readFile(other, "utf8")).trim() !== `the person's other ${token}`) throw new Error("the outside file the person changed was written over")
    const waiting = join(dataRoot, "cloud", "outside", (await snapshot(id)).threadId ?? "", other)
    if (!(await readFile(waiting, "utf8")).includes(`CLOUD-${token}`)) throw new Error(`the cloud's copy doesn't wait at ${waiting}`)
    if (JSON.stringify(landed.outside.waiting) !== JSON.stringify([other]) || !landed.outside.placed.includes(notes)) throw new Error(`outside landed ${JSON.stringify(landed.outside)}`)
    if (`${landed.outside.kept ?? ""}${other}` !== waiting) throw new Error(`the window is told the cloud's copy is kept at ${landed.outside.kept ?? "nowhere"}, not where it is (${waiting})`)
    const plan = ReturnTimingsSchema.parse(JSON.parse(await readFile(join(dataRoot, "cloud", "returns", `${back}.json`), "utf8")))
    return `conflict in move-proof.txt, person.txt kept, notes placed, other waiting; ${timingsOf(plan.timings, ["packed", "released", "applied", "claimed", "done"])}`
  })

  await timed("a turn here hears it", async () => {
    const said = await turn(id, "Without running anything: did Mako tell you anything about files in this worktree that the user changed while you were away? Reply with one line starting with HEARD: naming any files it said hold conflict markers, or HEARD: none.", answered)
    if (!/HEARD:[^\n]*move-proof\.txt/.test(said)) throw new Error(`it didn't hear: ${said.replace(/\s+/g, " ").slice(0, 300)}`)
    return "named move-proof.txt"
  })
  await rm(outside, { recursive: true, force: true })
  await scripted?.close()
  return { steps, conversation: id }
}

/** An Anthropic Messages request as the scripted model reads it: each message's blocks, one of text when it's a string. */
const ScriptedBlockSchema = z.object({ type: z.string(), text: z.string().optional() }).loose()
const ScriptedRequestSchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.union([z.string().transform((text) => [{ type: "text", text }]), z.array(ScriptedBlockSchema)]) }).loose()),
}).loose()

/**
 * The every-kind proof's turns as a model would take them, step by step, for OpenCode's tools (`write`, `shell`): each
 * request carries the turn so far, so the step is the number of tool results since the prompt. A note Mako gave the
 * agent is read from the request itself, as a model reads it.
 */
function everyKindScript(heard: string): ScriptedReply | undefined {
  const body = ScriptedRequestSchema.safeParse(JSON.parse(heard)).data
  if (!body) return undefined
  const blocks = (content: z.infer<typeof ScriptedBlockSchema>[]) => content
  // Files in the project by the shell, those outside it by `write`, as a model writes them: the footprint names those.
  // The prompt: the last user message with words of its own, not a tool's result.
  const at = body.messages.findLastIndex((message) => message.role === "user" && blocks(message.content).some((block) => block.type === "text" && block.text))
  const prompt = at < 0 ? "" : blocks(body.messages[at]!.content).map((block) => block.text ?? "").join("\n")
  const done = body.messages.slice(at + 1).flatMap((message) => blocks(message.content)).filter((block) => block.type === "tool_result").length
  const write = (path: string, content: string) => ({ name: "write", arguments: { path, content } })
  const shell = (command: string) => ({ name: "shell", arguments: { command } })
  let calls: Array<{ name: string; arguments: JsonObject }> = []
  let answer = "DONE"
  const here = /HERE-(\w+)/.exec(prompt)
  const cloud = /\bCLOUD-(\w+)/.exec(prompt)
  const again = /CLOUD2-(\w+)/.exec(prompt)
  if (here) {
    const token = here[1]!
    const [notes = "", other = ""] = [/Create the file (\S+) \(make its folder\)/.exec(prompt)?.[1], /3\. Create the file (\S+) containing/.exec(prompt)?.[1]]
    calls = [shell(`printf 'HERE-${token}\\n' > move-proof.txt; mkdir -p ${dirname(notes)}`), write(notes, `NOTES-${token}\n`), write(other, `OTHER-${token}\n`)]
    answer = "WRITTEN"
  } else if (cloud) {
    const token = cloud[1]!
    const command = /exactly this shell command: `([^`]+)`/.exec(prompt)?.[1] ?? "uname -s"
    const [, notes = "", other = ""] = /append the line CLOUD-\w+ to (\S+) and to (\S+)\. Reply/.exec(prompt) ?? []
    calls = [shell(command), shell(`printf 'CLOUD-${token}\\n' > move-proof.txt`), write(notes, `NOTES-${token}\nCLOUD-${token}\n`), write(other, `OTHER-${token}\nCLOUD-${token}\n`)]
  } else if (again) calls = [shell(`printf 'CLOUD2-${again[1]}\\n' > move-proof.txt`)]
  else if (prompt.includes("HEARD:")) {
    const conflicts = /You and the user both changed (.+?): (?:it holds|they hold)/.exec(heard)?.[1]
    answer = `HEARD: ${conflicts ?? "none"}`
  } else return { text: "There's nothing to do." }
  const call = calls[done]
  return call ? { call: { id: `call_${randomUUID().slice(0, 8)}`, ...call } } : { text: answer }
}

type ScriptedStandIn = { base: string; close(): Promise<void> }

/**
 * The scripted model answering with `reply`, on an address of this computer's network, which this Mac and a local
 * cloud machine both reach, or at `--scripted-at`: `base` is the API's base URL there.
 */
async function scriptedStandIn(reply: (heard: string) => ScriptedReply | undefined): Promise<ScriptedStandIn> {
  const at = values["scripted-at"]
  if (at && !values["scripted-port"]) throw new Error("--scripted-at needs --scripted-port, the port on this computer its address forwards to")
  // `--stand-in` without an address of its own answers this computer alone: no firewall is asked to let it listen.
  const address = at || values["stand-in"] ? "127.0.0.1" : Object.values(networkInterfaces()).flat().find((each) => each?.family === "IPv4" && !each.internal)?.address
  if (!address) throw new Error("this computer has no network address a cloud machine reaches it at")
  // A port of its own, given: the project's committed `opencode.json` names it, so another computer's run that takes a
  // Thread of it (`--take`) answers it at the same address.
  const model = await scriptedModel({ reply, host: address, ...values["scripted-port"] && { port: Number(values["scripted-port"]) } })
  return { base: `${at?.replace(/\/$/, "") ?? model.url}/v1`, close: () => model.close() }
}

/**
 * OpenCode answered by the scripted model in the clone at `cwd`: its `opencode.json` points the Anthropic provider at
 * the model on an address of this computer's network, which this Mac and a local cloud machine both reach, committed so
 * the Thread's worktree and its machine have it. The model a Thread starts on is the profile's first Anthropic one.
 */
async function scriptedOpenCode(cwd: string, reply: (heard: string) => ScriptedReply | undefined = everyKindScript, given?: ScriptedStandIn): Promise<{ model: string; close(): Promise<void> }> {
  const model = given ?? await scriptedStandIn(reply)
  await writeFile(join(cwd, "opencode.json"), `${JSON.stringify(openCodeStandIn(model.base, "mako-moves-proof"), null, 2)}\n`)
  await git(cwd, "add", "opencode.json")
  // A model on a fixed port (`--scripted-port`) writes the file an earlier run committed: there's nothing new to commit.
  if (await git(cwd, "diff", "--cached", "--name-only", "--", "opencode.json"))
    await git(cwd, "-c", "user.name=Mako proof", "-c", "user.email=proof@mako.invalid", "commit", "-q", "-m", "OpenCode answered by the proof's scripted model")
  // Asked again while OpenCode offers nothing: a host just started may not have read it yet (on Windows its first
  // `--version` alone can take most of the host's eight seconds).
  let offered: string[] = []
  const anthropic = await eventually(120_000, async () => {
    const profile = TuningModelsSchema.parse(await call("mako:harness-tuning", ["opencode", cwd]))
    offered = profile.models.map((each) => each.id)
    return offered.find((id) => id.startsWith("anthropic/")) ?? (offered.length ? null : undefined)
  }).catch(() => null)
  if (!anthropic) throw new Error(`OpenCode offers no Anthropic model in ${cwd}: ${offered.slice(0, 8).join(", ")}`)
  return { model: anthropic, close: () => model.close() }
}

/**
 * The main proof's turns (`prove`) as a model would take them, on OpenCode's tools: each request carries the turn so
 * far, so the step is the number of tool results since the prompt. Files are written through Node, which reads the same
 * in every shell OpenCode may run its commands in. What the agent recalls it reads from the conversation the request
 * carries, as a model does: a session that came without its history recalls nothing.
 */
function moveScript(heard: string): ScriptedReply | undefined {
  const body = ScriptedRequestSchema.safeParse(JSON.parse(heard)).data
  if (!body) return undefined
  const at = body.messages.findLastIndex((message) => message.role === "user" && message.content.some((block) => block.type === "text" && block.text))
  const prompt = at < 0 ? "" : body.messages[at]!.content.map((block) => block.text ?? "").join("\n")
  const done = body.messages.slice(at + 1).flatMap((message) => message.content).filter((block) => block.type === "tool_result").length
  const shell = (command: string) => ({ id: `call_${randomUUID().slice(0, 8)}`, name: "shell", arguments: { command } })
  const nodeWrite = (file: string, line: string) => `node -e "require('fs').writeFileSync('${file}', '${line}' + String.fromCharCode(10))"`
  // OpenCode's own requests beside the turn (a title for the session) offer no tools: they're answered in words.
  const tools = OfferedToolsSchema.safeParse(JSON.parse(heard)).data?.tools?.length ?? 0
  const steps = (calls: ReturnType<typeof shell>[], answer: string): ScriptedReply => {
    const next = tools > 0 ? calls[done] : undefined
    return next ? { call: next } : { text: answer }
  }
  const written = /Create a file named ([\w.-]+) in the current folder containing exactly one line: (\S+)/.exec(prompt)
  if (written) return steps([shell(nodeWrite(written[1]!, written[2]!))], /word DONE/.test(prompt) ? "DONE" : "The file is WRITTEN.")
  const command = /Run (?:the shell command|this shell command in the foreground and wait for it to finish:) `([^`]+)`/.exec(prompt)
  if (command) return steps([shell(command[1]!)], "FINISHED")
  const exact = /reply with exactly this line and nothing else: (\S+)/.exec(prompt)
  if (exact) return { text: exact[1]! }
  // Each proof file's line is its name and eight hex digits: move-proof.txt holds move-proof-1a2b3c4d.
  const recalled = /MEMORY: followed by the exact line you wrote into ([\w-]+)\.txt/.exec(prompt)?.[1]
  if (recalled) return { text: `MEMORY: ${new RegExp(`${recalled}-[0-9a-f]{8}`).exec(heard)?.[0] ?? "nothing"}` }
  if (/MEMORY: followed by the exact line you replied with first/.test(prompt)) {
    const first = body.messages.find((message) => message.role === "assistant" && message.content.some((block) => block.type === "text" && block.text))
    return { text: `MEMORY: ${first?.content.find((block) => block.type === "text" && block.text)?.text ?? "nothing"}` }
  }
  const word = /the word ([A-Z]+)/.exec(prompt)
  return { text: word ? `${word[1]}.` : "OK" }
}

/** A turn as the unreadable proof's agent takes it: the command the prompt names, then a reply saying what it read. */
function unreadableScript(heard: string): ScriptedReply | undefined {
  const body = ScriptedRequestSchema.safeParse(JSON.parse(heard)).data
  if (!body) return undefined
  const at = body.messages.findLastIndex((message) => message.role === "user" && message.content.some((block) => block.type === "text" && block.text))
  const prompt = at < 0 ? "" : body.messages[at]!.content.map((block) => block.text ?? "").join("\n")
  const command = /Run exactly this shell command: `([^`]+)`/.exec(prompt)?.[1]
  if (!command) return { text: "There's nothing to do." }
  const done = body.messages.slice(at + 1).flatMap((message) => message.content).some((block) => block.type === "tool_result")
  // Handed Mako's transcript, the turn says so: the note is in the request, as a model reads it.
  return done ? { text: heard.includes("This conversation's history (") ? "DONE FROM-TRANSCRIPT" : "DONE" } : { call: { id: `call_${randomUUID().slice(0, 8)}`, name: "shell", arguments: { command } } }
}

/**
 * A Thread whose session the machine's build may not read, moved, going on there from Mako's transcript, and back
 * (`--unreadable`). Before the arrival took such a session's conversation hibernated, the hand-over's start resumed the
 * native session its harness's store there didn't hold, and the Thread's every turn in the cloud failed.
 */
async function unreadableProof(harness: string): Promise<Proved> {
  if (harness !== "opencode" || !values["scripted-opencode"]) throw new Error("--unreadable rewrites OpenCode's records: use --unreadable opencode --scripted-opencode")
  const { steps, timed } = stepper("unread")
  const id = randomUUID()
  const answered: string[] = []
  const own = join(scratch, "unreadable-project")
  await run("git", ["clone", "-q", values.repository, own])
  const scripted = await scriptedOpenCode(own, unreadableScript)
  const token = randomUUID().slice(0, 8)
  const mode = widestMode(harness)
  let folder = ""
  let native = ""
  const moved = await timed("its records name 9.0.0", async () => {
    const first = randomUUID()
    await call("mako:live-start", [harness, own, { conversationId: id, worktree: true, ...mode && { modeId: mode }, tuning: { model: scripted.model }, initialRequest: { id: first, text: `Run exactly this shell command: \`printf 'HERE-${token}\\n' > unreadable-proof.txt\``, attachments: [] } }])
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    if (shot.requests.find((request) => request.id === first)?.status !== "completed") throw new Error(`the turn here ended ${ended(shot, first)}`)
    folder = shot.session.cwd ?? ""
    if ((await readFile(join(folder, "unreadable-proof.txt"), "utf8").catch(() => "")).trim() !== `HERE-${token}`) throw new Error(`no unreadable-proof.txt in ${folder}`)
    const read = await history(id)
    native = read.session.nativeId ?? ""
    const database = read.session.nativePath?.split("#")[0]
    if (!native || !database) throw new Error(`no native session to rewrite: ${read.session.nativePath ?? "no path"}`)
    // As a newer OpenCode writes its session's row, which moves the row's update time past its messages': the catalog's
    // stamp of the session (the newest of them) moves with it, so the move captures the row again with what wrote it.
    await run("sqlite3", ["-cmd", ".timeout 10000", database, `update session_v2 set version = '9.0.0', time_updated = cast((julianday('now') - 2440587.5) * 86400000 as integer) where id = '${native.replaceAll("'", "''")}'`])
    const version = (await run("sqlite3", [database, `select version from session_v2 where id = '${native.replaceAll("'", "''")}'`])).stdout.trim()
    if (version !== "9.0.0") throw new Error(`the session's row says ${version || "nothing"}`)
    return `${native} in ${database.replace(dataRoot, "…")}`
  }) && await timed("moved, unreadable there", async () => {
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, randomUUID()]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    return outcome.cloudThread
  })
  if (!moved) {
    await scripted.close()
    return { steps, conversation: id }
  }
  const TransferSchema = z.object({ control: z.object({ transfers: z.array(z.object({ state: z.object({ kind: z.string(), manifest: z.object({ outdated: z.object({ wrote: z.object({ version: z.string() }).loose().optional(), installed: z.string().nullable() }).loose().optional() }).loose().optional() }).loose() }).loose()).default([]) }).loose().optional() }).loose()
  const cloudTurn = await timed("goes on from Mako's transcript", async () => {
    const said = await turn(id, "Run exactly this shell command: `cat unreadable-proof.txt; uname -s`", answered)
    if (!said.includes(`HERE-${token}`) || !said.includes("Linux")) throw new Error(`it didn't run on its machine with its checkout: ${said.replace(/\s+/g, " ").slice(0, 300)}`)
    if (!said.includes("FROM-TRANSCRIPT")) throw new Error("the agent wasn't handed Mako's transcript")
    const shot = await snapshot(id)
    if (!shot.session.nativeId || shot.session.nativeId === native) throw new Error(`it ran in ${shot.session.nativeId ?? "no session"}, not a new one`)
    const transfers = TransferSchema.parse(await call("mako:live-snapshot", [id])).control?.transfers ?? []
    const outdated = transfers.map((transfer) => transfer.state.manifest?.outdated).find((each) => each !== undefined)
    if (outdated?.wrote?.version !== "9.0.0") throw new Error(`its line doesn't name the build that wrote it: ${JSON.stringify(outdated ?? null)}`)
    return `a new session ${shot.session.nativeId}; "Continued from" names ${outdated.wrote.version}, Mako runs ${outdated.installed ?? "none"}`
  })
  if (cloudTurn && await timed("back to this Mac", async () => {
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, randomUUID()]))
    if (outcome.kind !== "back") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    return "back"
  })) await timed("a turn here after", async () => {
    const said = await turn(id, "Run exactly this shell command: `cat unreadable-proof.txt; uname -s`", answered)
    if (!said.includes("Darwin")) throw new Error(`it didn't run here: ${said.replace(/\s+/g, " ").slice(0, 300)}`)
    return `in ${(await snapshot(id)).session.nativeId ?? "no session"}`
  })
  await scripted.close()
  return { steps, conversation: id }
}

/** A project folder of two repositories, one worktree each on one branch, moved and brought back (`--several`). */
async function severalProof(harness: string): Promise<Proved> {
  const { steps, timed } = stepper("several")
  const id = randomUUID()
  const answered: string[] = []
  const project = join(scratch, "several")
  await mkdir(project, { recursive: true })
  await run("git", ["clone", "-q", values.repository, join(project, "app")])
  await run("git", ["clone", "-q", values["second-repository"], join(project, "api")])
  const token = randomUUID().slice(0, 8)
  const mode = widestMode(harness)
  const first = randomUUID()
  let folder = ""
  const moveId = randomUUID()
  if (!(await timed("a Thread in both", async () => {
    const model = await freeModel(harness, project)
    await call("mako:live-start", [harness, project, { conversationId: id, worktree: true, ...mode && { modeId: mode }, ...model && { tuning: { model } }, initialRequest: { id: first, text: `Create the file app/one.txt containing exactly one line: ONE-${token}, and the file api/two.txt containing exactly one line: TWO-${token}. Do not commit them. Then reply with one short sentence that includes the word WRITTEN.`, attachments: [] } }])
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    folder = shot.session.cwd ?? ""
    const written = [await readFile(join(folder, "app", "one.txt"), "utf8"), await readFile(join(folder, "api", "two.txt"), "utf8")].map((each) => each.trim())
    if (written.join(" ") !== `ONE-${token} TWO-${token}`) throw new Error(`in ${folder} it wrote ${JSON.stringify(written)}`)
    return folder.replace(/^.*\/worktrees\//, "…/worktrees/")
  }))) return { steps, conversation: id }
  if (!(await timed("moved, both repositories", async () => {
    const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, moveId]))
    if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    const plan = await movePlan(moveId)
    const repositories = plan.carry?.manifest.repositories.map((repository) => repository.path.replace(`${folder}/`, "")) ?? []
    if (plan.project !== folder || JSON.stringify(repositories) !== JSON.stringify(["api", "app"])) throw new Error(`the plan's project is ${plan.project}, its repositories ${JSON.stringify(repositories)}`)
    return `${repositories.join(" and ")}; ${timingsOf(plan.timings, ["made", "ahead", "released", "sent", "handed", "claimed", "started"])}`
  }))) return { steps, conversation: id }
  await timed("a turn in the cloud, in both", async () => {
    const said = await turn(id, `Run the shell command \`uname -s; pwd; cat app/one.txt api/two.txt\` and show its output. Then create the file api/three.txt containing exactly one line: THREE-${token}. Reply with one short sentence that includes the word DONE.`, answered)
    if (!said.includes("Linux") || !said.includes(`ONE-${token}`) || !said.includes(`TWO-${token}`)) throw new Error(`said: ${said.replace(/\s+/g, " ").slice(0, 300)}`)
    return "both repositories there, at the project's folder"
  })
  await timed("both follow here", async () => {
    const started = performance.now()
    await eventually(60_000, async () => ((await readFile(join(folder, "api", "three.txt"), "utf8").catch(() => "")).trim() === `THREE-${token}` ? true : undefined))
    return `api/three.txt here ${((performance.now() - started) / 1000).toFixed(1)} s after the turn ended`
  })
  await timed("back, both repositories", async () => {
    const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, randomUUID()]))
    if (outcome.kind !== "back") throw new Error(`${outcome.kind}: ${outcome.reason}`)
    const files = [await readFile(join(folder, "app", "one.txt"), "utf8"), await readFile(join(folder, "api", "two.txt"), "utf8"), await readFile(join(folder, "api", "three.txt"), "utf8")].map((each) => each.trim())
    if (files.join(" ") !== `ONE-${token} TWO-${token} THREE-${token}`) throw new Error(`came back as ${JSON.stringify(files)}`)
    return "app and api, with what the cloud wrote in api"
  })
  return { steps, conversation: id }
}

/**
 * A Thread in a private repository, moved to the cloud, where its machine's own GitHub access clones it, and a turn
 * commits, pushes a branch and opens a pull request; back with its commit (`--private`). The pull request and its
 * branch are this Mac's `gh`'s to check and to clean up, never the machine's token.
 */
async function privateProof(url: string, harness: string): Promise<Proved> {
  const { steps, timed } = stepper("private")
  let id: string = randomUUID()
  const answered: string[] = []
  const own = join(scratch, "private")
  await run("git", ["clone", "-q", url, own])
  const repository = /github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1]
  if (!repository) throw new Error(`${url} isn't a GitHub repository`)
  const token = randomUUID().slice(0, 8)
  const branch = `mako-private-proof-${token}`
  const first = randomUUID()
  const mode = widestMode(harness)
  const scripted = harness === "opencode" && values["scripted-opencode"] ? await scriptedOpenCode(own, privateScript) : undefined
  let folder = ""
  let pull = ""
  if (!(await timed("a Thread in it", async () => {
    const model = scripted?.model ?? (await freeModel(harness, own))
    await call("mako:live-start", [harness, own, { conversationId: id, worktree: true, ...mode && { modeId: mode }, ...model && { tuning: { model } }, initialRequest: { id: first, text: `Create a file named private-proof.txt in the current folder containing exactly one line: HERE-${token}\nDo not commit it. Then reply with one short sentence that includes the word WRITTEN.`, attachments: [] } }])
    const shot = await until(id, (current) => settled(current, first), 300_000, answered)
    folder = shot.session.cwd ?? ""
    if ((await readFile(join(folder, "private-proof.txt"), "utf8")).trim() !== `HERE-${token}`) throw new Error("it didn't write the file")
    return folder.replace(/^.*\/worktrees\//, "…/worktrees/")
  }))) return { steps, conversation: id }
  try {
    if (!(await timed("moved", async () => {
      const move = randomUUID()
      const outcome = OutcomeSchema.parse(await call("mako:thread-move", [id, move]))
      if (outcome.kind !== "moved") throw new Error(`${outcome.kind}: ${outcome.reason}`)
      if (outcome.conversation) id = outcome.conversation
      const plan = await movePlan(move)
      return `${timingsOf(plan.timings, ["made", "ready", "ahead", "released", "sent", "handed", "claimed", "started"])}`
    }))) return { steps, conversation: id }

    if (!(await timed("commit, push, pull request", async () => {
      // The machine's Git and gh, with the access its gateway gave it: who commits, what it pushes, the pull request.
      const command = `uname -s; git add private-proof.txt && git commit -q -m "Private proof ${token}" && git log -1 --format='AUTHOR %an <%ae>' && git push -q origin HEAD:refs/heads/${branch} && echo PUSHED && gh pr create --head ${branch} --title "Mako private proof ${token}" --body "Opened from a cloud Thread by Mako's moves proof, which closes it." && echo OPENED`
      const said = await turn(id, `Run exactly this shell command: \`${command}\` and show its output. Reply with one short sentence that includes the word DONE.`, answered)
      const flat = said.replace(/\\n/g, "\n")
      if (!flat.includes("Linux")) throw new Error(`it didn't run on its machine: ${flat.replace(/\s+/g, " ").slice(0, 400)}`)
      if (!flat.includes("PUSHED")) throw new Error(`it didn't push: ${flat.replace(/\s+/g, " ").slice(0, 600)}`)
      pull = /https:\/\/github\.com\/[^\s"\\]+\/pull\/\d+/.exec(flat)?.[0] ?? ""
      if (!pull || !flat.includes("OPENED")) throw new Error(`it didn't open a pull request: ${flat.replace(/\s+/g, " ").slice(0, 600)}`)
      // The command as the tool showed it names the format too: the commit's own line has no `%`.
      const author = [...flat.matchAll(/AUTHOR ([^\n<%]+<[^>\n%]+>)/g)].at(-1)?.[1]?.trim()
      // Seen from here, with this Mac's own sign-in.
      const seen = z.object({ state: z.string(), headRefName: z.string(), title: z.string() }).loose().parse(JSON.parse((await run("gh", ["pr", "view", pull, "--repo", repository, "--json", "state,headRefName,title"])).stdout))
      if (seen.state !== "OPEN" || seen.headRefName !== branch) throw new Error(`GitHub has it ${seen.state} on ${seen.headRefName}`)
      const pushed = (await run("git", ["ls-remote", url, `refs/heads/${branch}`], { cwd: own })).stdout.trim()
      if (!pushed) throw new Error(`${branch} isn't on GitHub`)
      return `committed as ${author ?? "?"}, pushed ${branch}, opened ${pull.replace(/^https:\/\/github\.com\//, "")}`
    }))) return { steps, conversation: id }

    if (!(await timed("back, with its commit", async () => {
      const back = randomUUID()
      const outcome = ReturnOutcomeSchema.parse(await call("mako:thread-return", [id, back]))
      if (outcome.kind !== "back") throw new Error(`${outcome.kind}: ${outcome.reason}`)
      const subject = await git(folder, "log", "-1", "--format=%s")
      if (subject !== `Private proof ${token}`) throw new Error(`the worktree's last commit reads ${JSON.stringify(subject)}`)
      const plan = ReturnTimingsSchema.parse(JSON.parse(await readFile(join(dataRoot, "cloud", "returns", `${back}.json`), "utf8")))
      return `its commit here; ${timingsOf(plan.timings, ["packed", "released", "applied", "claimed", "done"])}`
    }))) return { steps, conversation: id }

    await timed("a turn here after", async () => {
      const said = await turn(id, "Without running anything, reply with one short sentence that includes the word HERE.", answered)
      if (!said.includes("HERE")) throw new Error(`said: ${said.slice(0, 200)}`)
      return "it runs on this Mac as before"
    })
  } finally {
    // What the proof made on GitHub goes, by this Mac's own sign-in.
    if (pull) await run("gh", ["pr", "close", pull, "--repo", repository, "--delete-branch"]).catch((error: Error) => console.error(`the proof's pull request ${pull} wasn't closed: ${error.message}`))
    else await run("git", ["push", "-q", url, `:refs/heads/${branch}`], { cwd: own }).catch(() => undefined)
    await scripted?.close()
  }
  return { steps, conversation: id }
}

/**
 * The private proof's turns as a model would take them, for OpenCode's `shell`: the file it's asked to write, then
 * exactly the command it's given; otherwise a sentence with the word asked for.
 */
function privateScript(heard: string): ScriptedReply | undefined {
  const body = ScriptedRequestSchema.safeParse(JSON.parse(heard)).data
  if (!body) return undefined
  const at = body.messages.findLastIndex((message) => message.role === "user" && message.content.some((block) => block.type === "text" && block.text))
  const prompt = at < 0 ? "" : body.messages[at]!.content.map((block) => block.text ?? "").join("\n")
  const done = body.messages.slice(at + 1).flatMap((message) => message.content).filter((block) => block.type === "tool_result").length
  const shell = (command: string) => ({ name: "shell", arguments: { command } })
  const here = /exactly one line: (HERE-\w+)/.exec(prompt)?.[1]
  const command = /exactly this shell command: `([^`]+)`/.exec(prompt)?.[1]
  const calls = here ? [shell(`printf '${here}\\n' > private-proof.txt`)] : command ? [shell(command)] : []
  const call = calls[done]
  if (call) return { call: { id: `call_${randomUUID().slice(0, 8)}`, ...call } }
  return { text: here ? "WRITTEN" : command ? "DONE" : "HERE, on this Mac." }
}

/**
 * A model a turn handed to a machine with no sign-ins can go on with: for OpenCode, one of its free models
 * (`MAKO_OPENCODE_MODEL` choosing), its default first. Undefined for other harnesses: their own default.
 */
async function freeModel(harness: string, cwd: string): Promise<string | undefined> {
  if (harness !== "opencode") return undefined
  if (process.env.MAKO_OPENCODE_MODEL) return process.env.MAKO_OPENCODE_MODEL
  const profile = z.object({ models: z.array(z.object({ id: z.string() }).loose()).default([]), defaultModel: z.string().optional() }).loose().parse(await call("mako:harness-tuning", [harness, cwd]))
  const free = profile.models.map((model) => model.id).filter((id) => id.startsWith("opencode/") && id.endsWith("-free"))
  return free.find((id) => id === profile.defaultModel) ?? free[0]
}

// A clone of the repository as a person's project: the Threads take worktrees of it. A host of its own keeps it in its
// data root, for as long as the worktrees made of it: a Thread the run leaves in the cloud comes back into its worktree
// later, which needs its project, and the data root goes whole when it's cleaned up.
const projects = join(dataRoot, "proof-projects")
await mkdir(projects, { recursive: true, mode: 0o700 })
const scratch = await mkdtemp(join(projects, "mako-move-proof-"))
const project = values.project ? resolve(values.project) : join(scratch, "project")
if (!values.project || !existsSync(project)) await run("git", ["clone", "-q", values.repository, project])
// The main proof's turns answered by the scripted model: OpenCode in the project reaches it through the project's own
// `opencode.json`, committed there so each worktree and its machine have it too.
const standIn = movesStandIn ? await scriptedOpenCode(project, moveScript, movesStandIn) : undefined
// OpenCode makes its database, importing the stand-in's login, as it first runs (above): the host shares that login
// with the account as it shares a person's, asked again until it says it sent it, so a machine can start OpenCode.
if (standIn) {
  const shared = await eventually(120_000, async () => {
    const state = SignInsSchema.parse(await call("mako:cloud-sign-ins-share", [true]))
    const row = state.harnesses.find((each) => each.harness === "opencode")
    return row?.status === "sent" ? row : undefined
  }).catch((error: Error) => { throw new Error(`the stand-in's OpenCode login wasn't shared with the account: ${error.message}`) })
  console.log(`OpenCode's stand-in login shared with the account (${shared.status})`)
}
const report: Record<string, Awaited<ReturnType<typeof prove>>> = {}
for (const harness of HARNESSES) report[harness] = await prove(harness, project)
const places = values["full-cloud"] === undefined ? 0 : Number(values["full-cloud"])
// Any Thread that's here again (back from the cloud, or kept here) moves no differently.
const here = Object.values(report).find(({ steps }) => steps.some((step) => (step.step === "back to this Mac" || step.step === "runs here after the refusal") && step.ok))?.conversation
if (places > 0 && here) report["full cloud"] = await fullCloud(places, here)
if (values.handoff) report["handoff"] = await handOffProof(values.handoff, project)
if (values["fork-burst"]) report["fork burst"] = await forkBurst(values["tab-harness"] ?? "claude", project, Number(values["fork-burst"]))
if (values.entropy) report["entropy"] = await entropy(values["tab-harness"] ?? "claude", project, Number(values.entropy))
if (values.carried) report["carried"] = await carriedProof(values.carried, project)
if (values["project-gone"]) report["project gone"] = await projectGoneProof(values["project-gone"])
if (values.archive) report["archive"] = await archiveProof(values.archive)
for (const harness of values["every-kind"] ?? []) report[`every kind: ${harness}`] = await everyKindProof(harness)
if (values.several) report["several repositories"] = await severalProof(values.several)
if (values.private) report["private repository"] = await privateProof(values.private, values["private-harness"])
if (values.unreadable) report["unreadable there"] = await unreadableProof(values.unreadable)
if (values.leave) report["left in the cloud"] = await leaveProof(values.leave, project)
if (values.take) report["taken here"] = await takeProof(values.take, project)
if (values["twin-names"]) report["twin names"] = await twinNamesProof(values["twin-names"], project)
if (values["off-mid-turn"]) report["off mid-turn"] = await offMidTurnProof(values["off-mid-turn"], project)
if (values.continue) report["continued here"] = await continueProof(values.continue)
await standIn?.close()
// A host this run started signs out as it ends: its device leaves the account, and its credential leaves the keychain.
if (values["spawn-host"]) await call("mako:cloud-sign-out", [])
if (values.report) await writeFile(values.report, `${JSON.stringify(report, null, 2)}\n`)

const stepNames = [...new Set(Object.values(report).flatMap(({ steps }) => steps.map((step) => step.step)))]
console.log(`\n${["harness", ...stepNames.map((name) => name.split(" ").slice(0, 3).join(" "))].map((name) => name.padEnd(16)).join(" ")}`)
for (const [harness, { steps }] of Object.entries(report))
  console.log([harness, ...stepNames.map((name) => {
    const step = steps.find((entry) => entry.step === name)
    return step ? `${step.ok ? "" : "✗ "}${(step.ms / 1000).toFixed(1)} s` : "–"
  })].map((cell) => cell.padEnd(16)).join(" "))
const failed = Object.entries(report).flatMap(([harness, { steps }]) => steps.filter((step) => !step.ok).map((step) => `${harness}: ${step.step}: ${step.detail}`))
console.log(`\nProject (kept for the Threads left in the cloud): ${project}`)
console.log(`Threads (conversation ids): ${Object.entries(report).map(([harness, { conversation }]) => `${harness} ${conversation}`).join(", ")}`)
console.log(failed.length ? `\n${failed.length} step${failed.length === 1 ? "" : "s"} failed:\n${failed.join("\n")}` : "\nEvery step passed on every harness.")
process.exit(failed.length ? 1 : 0)
