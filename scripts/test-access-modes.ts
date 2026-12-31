import assert from "node:assert/strict"
import { ApprovalEvidenceCapabilitySchema } from "@mako/host/harnesses/approval-capability"
import { acpDefaultMode, acpInitialSelection, acpModeChange, acpNativeModes, acpReportedMode, acpSessionModes } from "@mako/host/harnesses/acp-access"
import { accessModeId } from "@mako/host/contracts/access"
import { createAcpLiveDriver } from "@mako/host/harnesses/acp-live-driver"
import { CURSOR_SDK_MODES } from "@mako/host/harnesses/cursor/sdk/modes"
import { CursorSdkAuth } from "@mako/host/harnesses/cursor/sdk/auth"
import { CursorCredentialStore } from "@mako/host/harnesses/cursor/sdk/credentials"
import { memorySecrets } from "@mako/host/base/secrets"
import { createCursorSdkDriver } from "@mako/host/harnesses/cursor/sdk/driver"
import { createDevinAcpSource } from "@mako/host/harnesses/devin/acp"
import { createGrokAcpSource } from "@mako/host/harnesses/grok/acp"
import { AppKeySchema } from "@mako/host/contracts/thread-environments"
import { applyLayerEnvironment } from "@mako/host/harnesses/mako-layer"
import { GROK_AUTH_ENV } from "@mako/host/harnesses/grok/accounts"
import { grokPermissionPolicy } from "@mako/host/harnesses/grok/permission-policy"
import { grokNativeRunner } from "@mako/host/harnesses/grok/native-runner"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createOpenCodeDriver } from "@mako/host/harnesses/opencode/live-driver"
import { OpenCodeServers } from "@mako/host/harnesses/opencode/servers"
import { openCodeAgentForMode, openCodeLaunchAccess, openCodeModeForAgent, openCodeModes, openCodeSessionModes } from "@mako/host/harnesses/opencode/access"
import { codexAccessModes, codexAccessTier, codexObservedTier, codexTurnAccess } from "@mako/host/harnesses/codex/access"
import { ClaudeModeSchema } from "@mako/host/harnesses/claude/input"
import { createClaudeLiveDriver } from "@mako/host/harnesses/claude/live-driver"
import { createCodexLiveDriver } from "@mako/host/harnesses/codex/live-driver"
import type { SandboxPolicy } from "@mako/host/harnesses/codex/generated/v2/SandboxPolicy"
import { validateLiveDriver, type ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { createProviderHost } from "@mako/host/harnesses/host"
import { createCodexProcessProbe } from "@mako/host/harnesses/codex/process-probe"
import { detachedHarnessContext } from "@mako/host/harnesses/harness-host"
import { NativeStores } from "@mako/sessions/read-only-sqlite"

const nativeStores = new NativeStores(false)
const devinAcpSource = createDevinAcpSource(nativeStores)

const context = detachedHarnessContext(nativeStores)
const host = createProviderHost(context)
const codexLiveDriver = createCodexLiveDriver(createCodexProcessProbe(), context)
const claudeLiveDriver = createClaudeLiveDriver(context, host.accounts.root)
const grokAcpSource = createGrokAcpSource()

const servers = new OpenCodeServers()

const lands = (driver: ProviderLiveDriver) => driver.steering.kind === "supported" ? driver.steering.lands : driver.steering.kind

function codexWithout(declaration: keyof ProviderLiveDriver): ProviderLiveDriver {
  // SAFETY: deliberately malformed input: a declaration the type requires is removed, to prove registration rejects it at runtime.
  return { ...codexLiveDriver, [declaration]: undefined } as ProviderLiveDriver
}

// Cursor runs through its SDK, which has no permission prompt: the ladder is
// one provider-enforced mode, Agent on the full tier, and no tier that would
// need a host to answer an ask the SDK never sends or a classifier's refusal
// nobody at the desk can overrule.
const cursorDriver = createCursorSdkDriver({
  stores: nativeStores,
  auth: new CursorSdkAuth({
    env: async () => ({}),
    openUrl: async () => undefined,
    credentials: new CursorCredentialStore(memorySecrets({ durable: false })),
    cliKey: async () => null,
  }),
  stateRoot: () => "/nonexistent",
})
const cursorModes = cursorDriver.modes ?? []
assert.deepEqual(
  cursorModes.map((mode) => [mode.id, mode.access, mode.enforcement]),
  [["full-access", "full", "provider"]],
  "Cursor is Agent on the full tier and nothing else"
)
assert.deepEqual(cursorModes, CURSOR_SDK_MODES)
assert.ok(!cursorModes.some((mode) => mode.id === "agent"), "Cursor ACP's asking mode id is not on the SDK ladder")
assert.ok(
  !cursorModes.some((mode) => mode.access === "auto"),
  "the SDK's Auto review refuses calls nobody at the desk can approve, so it is not a tier"
)
assert.equal(lands(cursorDriver), "interrupt")

// Devin: every tier is native, nothing is synthesized.
const devinNative = {
  currentModeId: "accept-edits",
  availableModes: [
    { id: "accept-edits", name: "Code" },
    { id: "smart", name: "Smart" },
    { id: "ask", name: "Ask" },
    { id: "plan", name: "Plan" },
    { id: "bypass", name: "Bypass Permissions" },
  ],
}
const devinModes = acpSessionModes(devinAcpSource.access, devinNative)
assert.deepEqual(devinModes.map((mode) => [mode.id, mode.access]), [
  ["accept-edits", "edits"],
  ["smart", "auto"],
  ["ask", "chat"],
  ["plan", "plan"],
  ["bypass", "full"],
])
assert.ok(devinModes.every((mode) => mode.enforcement === "provider"))
assert.equal(lands(createAcpLiveDriver(devinAcpSource, host, context)), "step")

// Grok: Plan is a native mode it takes live but does not list; permission
// tiers are fixed at launch through --permission-mode. It steers through
// `_x.ai/interject`, which the running turn reads at its next step.
const grokModes = acpSessionModes(grokAcpSource.access, null)
assert.deepEqual(grokModes.map((mode) => [mode.id, mode.access, mode.enforcement]), [
  ["plan", "plan", "provider"],
  [accessModeId("ask"), "ask", "launch"],
  [accessModeId("auto"), "auto", "launch"],
  [accessModeId("full"), "full", "launch"],
])
assert.equal(lands(createAcpLiveDriver(grokAcpSource, host, context)), "step")
assert.ok(grokAcpSource.steering.kind === "supported" && grokAcpSource.steering.wire !== "concurrent-prompt" && grokAcpSource.steering.wire !== "interrupting-prompt")
const interject = grokAcpSource.steering.wire
assert.equal(interject.extension, "_x.ai/interject")
assert.equal(interject.outcome.parse({ result: { status: "queued" } }).kind, "accepted")
assert.equal(interject.outcome.parse({ result: { status: "rejected" } }).kind, "not-accepted")
for (const reply of [null, {}, { result: { status: "changed" } }])
  assert.equal(interject.outcome.safeParse(reply).success, false, "an unknown receipt must never put a steer back in the queue")
const grokRoot = realpathSync(mkdtempSync(join(tmpdir(), "grok-access-")))
const grokHome = join(grokRoot, "home")
const grokRepo = join(grokRoot, "repo")
const grokProject = join(grokRepo, "app")
mkdirSync(join(grokRepo, ".git"), { recursive: true })
writeFileSync(join(grokRepo, ".git", "HEAD"), "ref: refs/heads/main\n")
mkdirSync(grokProject, { recursive: true })
mkdirSync(join(grokHome, ".grok"), { recursive: true })
const grokLaunch = { appPath: "/app", execPath: process.execPath, cwd: grokProject, env: { HOME: grokHome } }
const grokPaths = { cwd: grokProject, home: grokHome, grokHome: join(grokHome, ".grok") }
interface ClaudeSettingsFile {
  permissions: { defaultMode: string; allow?: string[]; deny?: string[] }
}
const claudeSettings = (dir: string, settings: ClaudeSettingsFile) => {
  mkdirSync(join(dir, ".claude"), { recursive: true })
  writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify(settings))
}
const trustRepo = () => writeFileSync(join(grokHome, ".grok", "trusted_folders.toml"), `[folders."${grokRepo}"]\ntrusted = true\ndecided_at = 1789008263\n`)
const grokFull = await grokAcpSource.launch({ ...grokLaunch, access: "full" })
assert.deepEqual(grokFull?.args.slice(0, 3), ["--permission-mode", "bypassPermissions", "agent"])
const grokAuto = await grokAcpSource.launch({ ...grokLaunch, access: "auto" })
assert.deepEqual(grokAuto?.args.slice(0, 2), ["--permission-mode", "auto"])
const grokAsk = await grokAcpSource.launch({ ...grokLaunch, access: "ask" })
assert.deepEqual(grokAsk?.args.slice(0, 2), ["--permission-mode", "default"], "Grok's default mode asks over ACP")
assert.equal(grokAsk?.notices, undefined)
const grokEnv: NodeJS.ProcessEnv = {}
grokAsk?.configureEnvironment(grokEnv)
assert.equal(grokEnv._GROK_CLAUDE_MARKER_OVERRIDE, "1", "Grok launches with its Claude permission import off")
// A project can supply its app's own credentials. Fresh sessions and resumed agents keep their launch account.
for (const resume of [undefined, "stored-session"]) {
  const launch = await grokAcpSource.launch({ ...grokLaunch, access: "ask", resume, nativeSpawnsOff: true })
  assert.ok(launch)
  assert.equal(launch.command, "grok")
  assert.deepEqual(launch.args, ["--permission-mode", "default", "agent", "--no-leader", "stdio"])
  const env: NodeJS.ProcessEnv = { GROK_HOME: grokPaths.grokHome, GROK_AUTH_PATH: join(grokHome, "auth.json") }
  if (resume) env.XAI_API_KEY = "selected"
  launch.configureEnvironment(env)
  const before = { ...env }
  applyLayerEnvironment(env, { threadEnvironment: {
    app: AppKeySchema.parse("folder-0000000000000000"), host: "example.localhost", port: 30920, ports: 10, dataDir: grokRoot,
    variables: Object.fromEntries(GROK_AUTH_ENV.map(name => [name, "project"])),
    values: { ...Object.fromEntries(Object.keys(before).map(name => [name, "recipe"])), GROK_XAI_API_BASE_URL: "https://example.com", APP_SETTING: "kept" },
  } }, launch.accountVariables)
  for (const name of [...GROK_AUTH_ENV, ...Object.keys(before)]) assert.equal(env[name], before[name], name)
  assert.equal(env.GROK_SUBAGENTS, "0")
  assert.equal(env.GROK_WORKFLOWS, "0")
  assert.equal(env.GROK_XAI_API_BASE_URL, undefined)
  assert.equal(env.APP_SETTING, "kept")
}
for (const command of [grokNativeRunner.fresh("hi", {}), grokNativeRunner.resume("id", "hi", {})])
  assert.equal((await command).env?._GROK_CLAUDE_MARKER_OVERRIDE, "1", "and so do its headless runs")

claudeSettings(grokHome, { permissions: { defaultMode: "auto", allow: ["Bash(git *)"], deny: ["Write"] } })
claudeSettings(grokRepo, { permissions: { defaultMode: "bypassPermissions", deny: ["Edit"] } })
trustRepo()
assert.deepEqual(grokPermissionPolicy(grokPaths).rules, [], "Claude Code's settings are not Grok's: their modes and rules are not counted")
assert.equal((await grokAcpSource.launch({ ...grokLaunch, access: "ask" }))?.notices, undefined)

mkdirSync(join(grokRepo, ".grok"), { recursive: true })
writeFileSync(join(grokRepo, ".grok", "config.toml"), `[permission]\ndeny = ["Write"]\n`)
rmSync(join(grokHome, ".grok", "trusted_folders.toml"))
assert.deepEqual(grokPermissionPolicy(grokPaths).rules, [], "an untrusted project's rules are skipped, as Grok skips them")
trustRepo()
assert.deepEqual(grokPermissionPolicy(grokPaths).rules.map((rule) => [rule.action, rule.rule, rule.file]), [["deny", "Write", join(grokRepo, ".grok", "config.toml")]],
  "in a trusted repository, project rules up to its root count")

writeFileSync(join(grokHome, ".grok", "config.toml"), `[ui]\npermission_mode = "always-approve"\n\n[permission]\nallow = ["Bash(git *)", "Edit(src/**)"]\ndeny = ["Bash(rm -rf *)"]\nrules = [{ action = "ask", tool = "read", pattern = "secrets/**" }]\n`)
const rules = grokPermissionPolicy(grokPaths).rules
assert.deepEqual(rules.map((rule) => [rule.action, rule.rule]), [
  ["deny", "Write"], ["deny", "Bash(rm -rf *)"], ["allow", "Bash(git *)"], ["allow", "Edit(src/**)"], ["ask", "read(secrets/**)"],
], "rules merge from the project's and the user's Grok config, in both of its forms")
for (const access of ["ask", "auto", "full"] as const) {
  const notice = (await grokAcpSource.launch({ ...grokLaunch, access }))?.notices?.find((candidate) => candidate.label === "Grok permission rules")
  assert.equal(notice?.detail, "2 denied, 1 always ask, 2 allowed · 2 files", `the rules are said at ${access} too: deny holds at every tier`)
  assert.equal(notice?.setup, true)
  assert.match(notice?.body ?? "", /^Grok merges these rules from its own settings\./)
  assert.match(notice?.body ?? "", /\*\*Denied, at every access level\*\*\n\n- `Write` · .*repo\/\.grok\/config\.toml\n- `Bash\(rm -rf \*\)` · ~\/\.grok\/config\.toml/)
}
rmSync(grokRoot, { recursive: true, force: true })
const grokUnset = await grokAcpSource.launch(grokLaunch)
assert.equal(grokUnset?.args[0], "agent", "no selection leaves the user's Grok configuration alone")
const grokEdits = await grokAcpSource.launch({ ...grokLaunch, access: "edits" })
assert.equal(grokEdits?.args[0], "agent", "a tier Grok cannot enforce over ACP is not forwarded")
const grokPlanFlag = await grokAcpSource.launch({ ...grokLaunch, access: "plan" })
assert.equal(grokPlanFlag?.args[0], "agent", "the weaker --permission-mode plan is never used; Plan is set live")
assert.deepEqual(acpInitialSelection(grokAcpSource.access, grokModes, null, accessModeId("full")), { currentMode: accessModeId("full") })
assert.deepEqual(acpInitialSelection(grokAcpSource.access, grokModes, null, "plan"), { currentMode: "plan" },
  "a session started in Plan reports it, though Grok lists no modes")
assert.deepEqual(acpModeChange(grokAcpSource.access, grokModes, accessModeId("full"), "full", "grok"), { kind: "unchanged", modeId: accessModeId("full") })
assert.throws(() => acpModeChange(grokAcpSource.access, grokModes, accessModeId("auto"), "full", "grok"), /when its session starts/)
assert.deepEqual(acpModeChange(grokAcpSource.access, grokModes, "plan", "full", "grok", accessModeId("full")),
  { kind: "native", modeId: "plan", nativeModeId: "plan" }, "Plan is entered live")
assert.throws(() => acpModeChange(grokAcpSource.access, grokModes, "invented-mode", "full", "grok"), /does not offer that mode/)
assert.deepEqual(acpModeChange(grokAcpSource.access, grokModes, accessModeId("full"), "full", "grok", "plan"),
  { kind: "native", modeId: accessModeId("full"), nativeModeId: "default" }, "leaving Plan returns to the launch tier through Grok's default mode")
assert.throws(() => acpModeChange(grokAcpSource.access, grokModes, accessModeId("ask"), "full", "grok", "plan"), /when its session starts/,
  "leaving Plan cannot reach another launch tier")
// Grok reports `default` on leaving plan, which means the tier it launched with.
assert.equal(acpReportedMode(grokAcpSource.access, "default", "auto"), accessModeId("auto"))
assert.equal(acpReportedMode(grokAcpSource.access, "plan", "auto"), "plan")
assert.equal(acpReportedMode(devinAcpSource.access, "plan", null), "plan")
// Grok reports no session modes over ACP, so the tier it launches with is
// the declared default: the desk always has a level to report.
assert.equal(acpDefaultMode(grokAcpSource.access), accessModeId("ask"))
assert.equal(createAcpLiveDriver(grokAcpSource, host, context).defaultMode, accessModeId("ask"))
assert.deepEqual(
  acpInitialSelection(grokAcpSource.access, grokModes, null, acpDefaultMode(grokAcpSource.access)),
  { currentMode: accessModeId("ask") },
  "an unchosen Grok session opens under its declared default, reported as such"
)

// OpenCode: Plan and custom primary agents are native; Build is hidden behind
// the ask/edits/full rulesets its session launches with.
const openCodeDriver = createOpenCodeDriver({ stores: nativeStores, servers, approvalRoot: async () => "/nonexistent" })
const openCodeLadder = openCodeSessionModes([
  { id: "build", name: "build" },
  { id: "plan", name: "plan" },
  { id: "review", name: "Review", description: "Reads and comments only" },
])
assert.deepEqual(openCodeLadder.map((mode) => [mode.id, mode.access, mode.enforcement]), [
  ["plan", "plan", "provider"],
  ["review", undefined, undefined],
  [accessModeId("ask"), "ask", "launch"],
  [accessModeId("edits"), "edits", "launch"],
  [accessModeId("full"), "full", "launch"],
])
assert.deepEqual(openCodeSessionModes([{ id: "build", name: "build" }, { id: "plan", name: "plan" }]), [...openCodeModes],
  "a session with only the built-in agents shows the ladder declared before launch")
assert.equal(openCodeAgentForMode(accessModeId("full"), "full"), "build", "returning from Plan must switch the native agent back to Build")
assert.equal(openCodeAgentForMode("plan", "full"), "plan")
assert.equal(openCodeLaunchAccess("plan", accessModeId("full")), "full", "a session opened in Plan launches at the level beside it, which building the plan uses")
assert.equal(openCodeLaunchAccess(accessModeId("edits"), accessModeId("full")), "edits", "a selected access mode wins over the launch level")
assert.equal(openCodeLaunchAccess("plan", undefined), "ask")
assert.equal(openCodeAgentForMode("review", "ask"), "review")
assert.throws(() => openCodeAgentForMode(accessModeId("ask"), "full"), /when its session starts/)
assert.equal(openCodeModeForAgent("build", "edits"), accessModeId("edits"))
assert.equal(openCodeModeForAgent("plan", "full"), "plan")
assert.equal(openCodeModeForAgent("review", "full"), "review")
// ACP agents may report modes as a `mode` config option instead of session.modes.
const modeOption = acpNativeModes([
  {
    id: "mode",
    name: "Session Mode",
    category: "mode",
    type: "select",
    currentValue: "accept-edits",
    options: [
      { value: "accept-edits", name: "Code", description: "Edits without asking." },
      { value: "plan", name: "Plan", description: "Plan mode." },
    ],
  },
])
assert.equal(modeOption?.currentModeId, "accept-edits")
assert.deepEqual(
  acpSessionModes(devinAcpSource.access, modeOption).map((mode) => [mode.id, mode.access]),
  [["accept-edits", "edits"], ["plan", "plan"]],
  "the mode config option builds the same ladder session.modes does"
)
assert.equal(acpNativeModes([]), null)
// Codex: four tiers become the per-turn approval policy, sandbox, and reviewer.
assert.deepEqual(codexAccessModes().map((mode) => mode.access), ["ask", "edits", "auto", "full"])
assert.deepEqual(codexTurnAccess("full"), { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" }, approvalsReviewer: "user" })
assert.equal(codexTurnAccess("auto").approvalsReviewer, "auto_review")
assert.equal(codexTurnAccess("ask").approvalPolicy, "untrusted")
assert.deepEqual(codexTurnAccess(null), {})
assert.equal(codexAccessTier(accessModeId("edits")), "edits")
assert.throws(() => codexAccessTier(accessModeId("plan")), /does not offer/)
assert.throws(() => codexAccessTier("agent"), /does not offer/)
// The thread response's own approval/sandbox pair is the level the session
// opened with; missing or custom policies must remain unclassified.
const workspaceWrite: SandboxPolicy = { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
assert.equal(codexObservedTier({ approvalPolicy: "on-request", sandbox: { type: "readOnly", networkAccess: false }, approvalsReviewer: "user" }), "ask")
assert.equal(codexObservedTier({ approvalPolicy: "on-request", sandbox: workspaceWrite, approvalsReviewer: "user" }), "edits")
assert.equal(codexObservedTier({ approvalPolicy: "on-request", sandbox: workspaceWrite, approvalsReviewer: "auto_review" }), "auto")
assert.equal(codexObservedTier({ approvalPolicy: "never", sandbox: { type: "dangerFullAccess" } }), "full")
assert.equal(codexObservedTier({}), null)
assert.equal(codexObservedTier({ approvalPolicy: "never", sandbox: { type: "readOnly", networkAccess: false } }), null)
assert.equal(codexObservedTier({ sandbox: { type: "externalSandbox", networkAccess: "enabled" } }), null)

// Claude: Full access is a real mode now.
assert.ok(ClaudeModeSchema.safeParse("bypassPermissions").success)

console.log(
  "Access modes: native policy ownership, Cursor SDK tiers, Devin native tiers, Grok launch tiers with a live Plan and text steering, OpenCode native agents and rulesets, Codex per-turn policy, and Claude bypass verified"
)

// Before launch, every driver declares the same ladder its live session will show,
// so the composer can take the choice with the first prompt.
assert.deepEqual(createAcpLiveDriver(devinAcpSource, host, context).modes, devinModes, "Devin's ladder is known before launch")
assert.deepEqual(createAcpLiveDriver(grokAcpSource, host, context).modes, grokModes, "Grok's ladder is known before launch")
assert.deepEqual(openCodeDriver.modes, openCodeModes, "OpenCode's ladder is known before launch")
assert.deepEqual(codexLiveDriver.modes, codexAccessModes())
assert.ok(claudeLiveDriver.modes?.length, "Claude declares its modes before launch")
for (const mode of claudeLiveDriver.modes ?? []) ClaudeModeSchema.parse(mode.id)
const accessDrivers = [cursorDriver, createAcpLiveDriver(devinAcpSource, host, context), createAcpLiveDriver(grokAcpSource, host, context), openCodeDriver, codexLiveDriver, claudeLiveDriver]
for (const driver of accessDrivers) validateLiveDriver(driver)
assert.deepEqual(Object.fromEntries(accessDrivers.map(driver => [driver.provider, driver.approvalEvidence.kind])), {
  cursor: "no-interactive-requests", devin: "native-decisions", grok: "native-decisions",
  opencode: "native-decisions", codex: "native-decisions", claude: "native-decisions",
}, "the actual six adapters declare their evidence, independently of shared host fixtures")
assert.deepEqual(Object.fromEntries(accessDrivers.map(driver => [driver.provider,
  driver.approvalEvidence.kind === "native-decisions" ? driver.approvalEvidence.nativeRequests : [],
])), {
  cursor: [], devin: ["structured-question"], grok: ["tool-permission"], opencode: ["tool-permission", "structured-question"],
  codex: ["tool-permission"], claude: ["structured-question", "tool-permission"],
}, "native question evidence must not certify generic tool permissions")
assert.throws(() => ApprovalEvidenceCapabilitySchema.parse({
  kind: "native-decisions", recovery: "retained-observer", coverage: "Unscoped native evidence",
}), /Invalid/, "the registration schema requires native evidence to name its request families")
assert.throws(() => validateLiveDriver(codexWithout("approvalEvidence")), /Invalid/,
  "registration rejects a new adapter without an approval evidence declaration")
assert.throws(() => validateLiveDriver({ ...cursorDriver, modes: [{ id: "ask", name: "Ask", access: "ask", enforcement: "provider" }] }),
  /requires native interactive requests/, "an adapter without interactive requests cannot advertise Ask")
for (const driver of accessDrivers)
  assert.ok(driver.modes?.every((mode) => !mode.access || mode.enforcement), `${driver.provider}: no tier without an enforcer`)
// Every driver names the level a fresh session runs under, so the desk never
// reports an unchosen session as having no access.
for (const driver of accessDrivers)
  assert.ok(
    driver.defaultMode && driver.modes?.some((mode) => mode.id === driver.defaultMode),
    `${driver.provider}: the declared default is on the ladder`
  )
assert.equal(createAcpLiveDriver(devinAcpSource, host, context).defaultMode, "accept-edits", "Devin opens in its Code mode")
assert.equal(openCodeDriver.defaultMode, accessModeId("ask"))
assert.equal(codexLiveDriver.defaultMode, accessModeId("ask"))
assert.equal(claudeLiveDriver.defaultMode, "default")
assert.equal(cursorDriver.defaultMode, "full-access")

// Invariants the interface cannot type fail at install, not at a call site.
assert.throws(
  () => validateLiveDriver({ ...codexLiveDriver, provider: "x", modes: [{ id: "a", name: "A", access: "full" }], modeSwitching: { kind: "single", reason: "x" } }),
  /no enforcer/
)
assert.throws(
  () => validateLiveDriver({ ...codexLiveDriver, provider: "x", modes: [{ id: "a", name: "A" }], modeSwitching: { kind: "single", reason: "x" }, defaultMode: "b" }),
  /not one of its declared modes/
)

// Every harness says how it plans and which native record carries the plan.
assert.deepEqual(Object.fromEntries(accessDrivers.map(driver => [driver.provider, driver.planning.via === "mode" ? `mode ${driver.planning.mode}` : `setting ${driver.planning.option}`])), {
  cursor: "setting plan", devin: "mode plan", grok: "mode plan", opencode: "mode plan", codex: "setting plan", claude: "mode plan",
})
assert.throws(() => validateLiveDriver({ ...claudeLiveDriver, planning: { via: "mode", mode: "acceptEdits", proposal: "x", feedback: { kind: "next-message", reason: "x" } } }), /doesn't offer as Plan/,
  "a harness can't plan through a mode its ladder doesn't offer as Plan")
assert.throws(() => validateLiveDriver({ ...claudeLiveDriver, defaultMode: "plan" }), /can't start in Plan unasked/)
assert.throws(() => validateLiveDriver(codexWithout("planning")), /how it plans/,
  "registration rejects a new adapter that doesn't say how it plans")
assert.throws(() => validateLiveDriver({ ...codexLiveDriver, planning: { via: "setting", option: "plan", proposal: " ", feedback: { kind: "next-message", reason: "x" } } }), /how its plan reaches Mako/)
assert.throws(() => validateLiveDriver({ ...codexLiveDriver, planning: { ...codexLiveDriver.planning, feedback: { kind: "next-message", reason: " " } } }), /how a reply to its plan reaches it/)
assert.deepEqual(Object.fromEntries(accessDrivers.map(driver => [driver.provider, driver.planning.feedback.kind])), {
  cursor: "next-message", devin: "next-message", grok: "in-refusal", opencode: "next-message", codex: "next-message", claude: "in-refusal",
}, "a reply to a waiting plan goes inside the refusal where the harness takes words there, and as the next message elsewhere")

// Stop ends the turn and the background work it started on every harness.
assert.deepEqual(Object.fromEntries(accessDrivers.map(driver => [driver.provider, driver.backgroundStop.kind])), {
  cursor: "unobserved", devin: "ends-on-stop", grok: "ends-on-stop", opencode: "ends-on-stop", codex: "ends-on-stop", claude: "ends-on-stop",
}, "every adapter says how Stop ends its background work, or why none outlives its turn")
assert.throws(() => validateLiveDriver(codexWithout("backgroundStop")), /how Stop ends its background work/,
  "registration rejects a new adapter that does not say how Stop ends its background work")
assert.throws(() => validateLiveDriver({ ...codexLiveDriver, backgroundStop: { kind: "ends-on-stop", how: " " } }), /how Stop ends its background work/)
assert.throws(() => createAcpLiveDriver({ ...devinAcpSource, observeBackground: undefined }, host, context), /background observer/,
  "an ACP adapter ends background work on Stop only through its background observer")
