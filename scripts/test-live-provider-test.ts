import { spawnSync } from "node:child_process"
import assert from "node:assert/strict"
import { REAL_MODELS_VARIABLE, realModelsAllowed } from "./lib/real-models.mjs"
import { openCodeFreeModels } from "./opencode-free-models.ts"

for (const value of [undefined, "", "0", "true"]) assert.equal(realModelsAllowed({ [REAL_MODELS_VARIABLE]: value }), false, `${REAL_MODELS_VARIABLE}=${value} doesn't opt in`)
assert.equal(realModelsAllowed({ [REAL_MODELS_VARIABLE]: "1" }), true)
// Without the opt-in, even preselected models are refused before discovery, startup or a prompt.
const optIn = process.env[REAL_MODELS_VARIABLE]
delete process.env[REAL_MODELS_VARIABLE]
try {
  await assert.rejects(openCodeFreeModels("/not-a-test-executable", {
    MAKO_OPENCODE_MODEL: "synthetic/one", MAKO_OPENCODE_SECOND_MODEL: "synthetic/two",
  }, "/not-a-test-root"), /refused.*It runs only with MAKO_REAL_MODELS=1/)
} finally {
  if (optIn !== undefined) process.env[REAL_MODELS_VARIABLE] = optIn
}
for (const script of ["test-opencode-live.ts", "test-opencode-relocate-live.ts", "test-opencode-prompt-identity.ts"]) {
  const env: NodeJS.ProcessEnv = { ...process.env, OPENCODE_BIN_PATH: "/not-a-test-executable" }
  delete env[REAL_MODELS_VARIABLE]
  // A refusal ends within a second, and one past ten is stuck: `SIGKILL`, and what it printed. The default SIGTERM did
  // nothing to a child that had loaded proper-lockfile, whose signal-exit takes SIGTERM in JavaScript, which a stuck
  // process never runs: gate 33 and 41 on #1682 waited 180 s on test-opencode-relocate-live.ts, saying nothing.
  const child = spawnSync(process.execPath, ["--import", "tsx", `scripts/${script}`], { env, encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL" })
  assert.equal(child.status, 1, child.signal
    ? `${script} was still running after 10 s, ended by ${child.signal}; it printed: ${child.stderr.slice(-2_000) || "nothing"}`
    : `${script} refuses by default`)
  assert.match(child.stderr, /refused.*It runs only with MAKO_REAL_MODELS=1/)
}
console.log("PASS: live model tests refuse provider access by default")
