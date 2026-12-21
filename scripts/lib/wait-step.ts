import { writeFileSync } from "node:fs"
import { join } from "node:path"

/**
 * A program a wait's tests run, one for `sh` and `cmd` alike: `step(["say hi", "sleep 200", "exit 3"])` is a command that
 * does each in turn. `touch <file>` marks that it ran, once per run, and `until <file>` exits 0 only once a file is there.
 */
export function waitStep(root: string): (steps: readonly string[]) => string {
  const file = join(root, "step.cjs")
  writeFileSync(file, `
const fs = require("node:fs")
const steps = process.argv.slice(2)
const next = () => {
  const step = steps.shift()
  if (step === undefined) return
  const at = step.indexOf(" ")
  const [verb, rest] = at < 0 ? [step, ""] : [step.slice(0, at), step.slice(at + 1)]
  if (verb === "say") process.stdout.write(rest + "\\n")
  if (verb === "lines") for (let i = 1; i <= Number(rest); i++) process.stdout.write("line " + i + " " + "x".repeat(60) + "\\n")
  if (verb === "touch") fs.appendFileSync(rest, "x")
  if (verb === "until") return process.exitCode = fs.existsSync(rest) ? 0 : 1
  if (verb === "exit") return process.exitCode = Number(rest)
  if (verb === "sleep") return setTimeout(next, Number(rest))
  next()
}
next()
`)
  const quote = (text: string) => `"${text}"`
  return (steps) => [process.execPath, file, ...steps].map(quote).join(" ")
}
