import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const env = { ...process.env }
delete env.MAKO_REAL_MODELS
const run = fileURLToPath(new URL("./eval-orch-tools/run.ts", import.meta.url))
function check(args: string[], status: number, output: RegExp) {
  const child = spawnSync(process.execPath, ["--import", "tsx", run, "--set", "recall", ...args], {
    encoding: "utf8", env,
  })
  const text = child.stdout + child.stderr
  assert.equal(child.status, status, text)
  assert.match(text, output)
}

const live = ["--live", "antigravity", "--model", "gemini-4-neon"]
check(live, 1, /refused.*MAKO_REAL_MODELS/)
check([...live, "--if-real-models"], 0, /skipped.*MAKO_REAL_MODELS/)
check(["--replay", "codex"], 1, /recall requires/)
check(["--dry-run"], 0, /3 scripted cases.*deliberate failures.*choice unmeasured/)
