/**
 * What each of the launch guard's PATH shims runs (`harness-launch-check.mjs`, `sealed`): `node harness-shim.mjs <name>
 * <args…>`. It checks the launch as it was given (its arguments, environment and folder) and finds the next `<name>` on
 * the PATH. On POSIX it prints that file, which the shim then `exec`s, so the harness keeps the shim's process, its
 * terminal and its signals; on Windows, where a batch file can't, it runs it here and exits with its code. A refused
 * launch exits 1, having said why.
 */
import { spawnSync } from "node:child_process"
import { writeSync } from "node:fs"
import { shimLaunch } from "./harness-launch-check.mjs"

const [name, ...args] = process.argv.slice(2)
let real
try {
  real = shimLaunch(name ?? "", args)
} catch (refusal) {
  if (!/refused/.test(refusal.message)) process.stderr.write(`${refusal.message}\n`)
  process.exit(1)
}
if (process.platform !== "win32") {
  // Written before the process ends, which a pipe's write isn't otherwise.
  writeSync(1, real)
  process.exit(0)
}

// The batch shim ran this Node as Node; the harness gets back what it was started with.
const env = { ...process.env }
if (env.MAKO_SHIM_RUN_AS_NODE) env.ELECTRON_RUN_AS_NODE = env.MAKO_SHIM_RUN_AS_NODE
else delete env.ELECTRON_RUN_AS_NODE
delete env.MAKO_SHIM_RUN_AS_NODE

/** An argument quoted for `cmd.exe /s /c`, as cross-spawn quotes one: for the program's own parser, then cmd's metacharacters. */
function forCmd(arg, twice) {
  let quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`
  for (let pass = 0; pass < (twice ? 2 : 1); pass += 1) quoted = quoted.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1")
  return quoted
}
const batch = /\.(cmd|bat)$/i.test(real)
const ran = batch
  ? spawnSync(env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${[real.replace(/([()\][%!^"`<>&|;, *?])/g, "^$1"), ...args.map((arg) => forCmd(arg, /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(real)))].join(" ")}"`], { stdio: "inherit", env, windowsVerbatimArguments: true })
  : spawnSync(real, args, { stdio: "inherit", env })
process.exit(ran.status ?? 1)
