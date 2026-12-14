import { execFile, spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

/**
 * `mako-host.service` on a Linux machine with systemd, in a container that boots it (`npm run test:memory-kills-linux`;
 * docs/linux-device.md, "When memory runs out"). Its stand-in host is `test-memory-kills.ts`, run by the unit as it is
 * written, with the cgroup's memory capped so filling it is safe: a provider process it starts fills the memory, the
 * kernel ends that process and not the host, Mako reads it as a memory kill, and the unit is still running, never
 * restarted. Then the doc's administrator step, run as written, gives the host -900 and memory protection up its chain.
 * Needs Docker that runs a privileged container; builds the host first (`tsgo -b packages/host`).
 *
 *   node scripts/test-memory-kills-linux.mjs [--keep]
 */
const run = promisify(execFile)
const root = resolve(import.meta.dirname, "..")
const image = "mako-memory-kills:proof"
const name = `mako-memory-kills-${process.pid}`
const keep = process.argv.includes("--keep")
const bundle = "node_modules/.tmp/test-memory-kills.mjs"

function step(command, args, options = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["pipe", "inherit", "inherit"], cwd: root, ...options })
    if (options.input !== undefined) child.stdin.end(options.input)
    else child.stdin.end()
    child.once("error", fail)
    child.once("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} ${args.join(" ")} exited ${code}`))))
  })
}
/** A command in the container, as root or as `node`, the user the host runs as; its output. */
async function inside(script, user = "root") {
  const { stdout } = await run("docker", ["exec", "-u", user, "-e", "XDG_RUNTIME_DIR=/run/user/1000", name, "sh", "-ec", script], { maxBuffer: 4 << 20 })
  return stdout.trim()
}
async function until(what, script, user, ok, timeoutMs = 60_000) {
  for (const deadline = Date.now() + timeoutMs; ; await delay(500)) {
    const said = await inside(script, user).catch((error) => String(error.stderr ?? error.message))
    if (ok(said)) return said
    if (Date.now() > deadline) throw new Error(`${what}: still ${JSON.stringify(said)}`)
  }
}

await step("npx", ["esbuild", "scripts/test-memory-kills.ts", "--bundle", "--platform=node", "--format=esm", "--packages=external", `--outfile=${bundle}`, "--log-level=warning"])
// Node's image, with systemd to boot and sudo for the doc's administrator step.
await step("docker", ["build", "-t", image, "-"], {
  input: [
    "FROM public.ecr.aws/docker/library/node:24.18.0-bookworm-slim",
    "RUN apt-get update && apt-get install -y --no-install-recommends systemd systemd-sysv dbus dbus-user-session sudo procps && rm -rf /var/lib/apt/lists/*",
    "RUN echo 'node ALL=(ALL) NOPASSWD: ALL' >/etc/sudoers.d/node && mkdir -p /var/lib/systemd/linger && touch /var/lib/systemd/linger/node",
    'CMD ["/sbin/init"]',
  ].join("\n"),
})
await step("docker", ["run", "-d", "--name", name, "--privileged", "--cgroupns=private", "--tmpfs", "/run", "--tmpfs", "/run/lock", "-v", `${root}:/mako:ro`, image])
try {
  await until("the user's systemd", "systemctl is-active user@1000.service", "root", (said) => said === "active")
  const unit = await readFile(resolve(root, "runtime/host/mako-host.service"), "utf8")
  // The unit as written; only what it runs is the stand-in's, with the cgroup capped and no swap to go to.
  await inside(`mkdir -p ~/.config/systemd/user/mako-host.service.d
cat >~/.config/systemd/user/mako-host.service <<'UNIT'
${unit}
UNIT
cat >~/.config/systemd/user/mako-host.service.d/proof.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=/usr/local/bin/node /mako/${bundle}
Environment=MAKO_TEST_MEMORY_KILL=1 MAKO_TEST_RESULT=/tmp/memory-kills.json
MemoryMax=600M
MemorySwapMax=0
Restart=no
UNIT
systemctl --user daemon-reload
systemctl --user start mako-host`, "node")
  const result = JSON.parse(await until("the stand-in host's result", "cat /tmp/memory-kills.json", "node", (said) => said.startsWith("{"), 120_000))
  const shown = Object.fromEntries((await inside("systemctl --user show mako-host -p ActiveState -p NRestarts -p MainPID -p OOMPolicy -p MemoryLow -p OOMScoreAdjust", "node")).split("\n").map((line) => line.split("=")))
  const events = await inside("cat /sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/mako-host.service/memory.events")
  console.log({ result, shown, events: events.replace(/\n/g, ", ") })
  if (!result.passed || shown.ActiveState !== "active" || shown.NRestarts !== "0" || Number(shown.MainPID) !== result.pid) throw new Error("the host didn't go on in its unit")
  if (!/oom_kill [1-9]/.test(events)) throw new Error("the kernel counted no kill in the host's cgroup")
  if (result.hostScore >= 800) throw new Error(`the host's score is ${result.hostScore}`)
  const before = result.hostScore

  // The administrator's step, as the doc writes it, run as the user the host runs as; then that user's systemd again.
  const doc = await readFile(resolve(root, "docs/linux-device.md"), "utf8")
  const administer = /The machine's administrator can protect the host further[\s\S]*?```sh\n([\s\S]*?)```/.exec(doc)?.[1]
  if (!administer) throw new Error("docs/linux-device.md has no administrator step")
  await inside(administer, "node")
  await inside("systemctl restart user@1000.service")
  await until("the user's systemd again", "systemctl is-active user@1000.service", "root", (said) => said === "active")
  // This time give the host a separate child budget. The unit's own limit remains a safety net.
  const group = "/sys/fs/cgroup/user.slice/user-1000.slice/user@1000.service/app.slice/mako-host.service"
  await inside(`rm -f /tmp/memory-kills.json
cat >/tmp/with-child-limit.sh <<'SH'
set -eu
cd ${group}
mkdir -p supervisor work
echo 0 > supervisor/cgroup.procs
echo +memory > cgroup.subtree_control
echo 314572800 > work/memory.max
exec /usr/local/bin/node /mako/${bundle}
SH
cat >>~/.config/systemd/user/mako-host.service.d/proof.conf <<'UNIT'
Delegate=memory
Environment=MAKO_CHILD_CGROUP=${group}/work
ExecStart=
ExecStart=/bin/sh /tmp/with-child-limit.sh
UNIT
systemctl --user daemon-reload
systemctl --user start mako-host`, "node")
  const protectedResult = JSON.parse(await until("the protected host's result", "cat /tmp/memory-kills.json", "node", (said) => said.startsWith("{"), 120_000))
  const workEvents = await inside(`cat ${group}/work/memory.events`)
  if (!/oom_kill [1-9]/.test(workEvents)) throw new Error("the child did not hit its own limit")
  const other = await inside("systemd-run --user --quiet --unit=mako-proof-other sleep 30 && sleep 0.5 && cat /proc/$(systemctl --user show -p MainPID --value mako-proof-other)/oom_score_adj", "node")
  const lows = await inside("for c in user.slice user.slice/user-1000.slice user.slice/user-1000.slice/user@1000.service user.slice/user-1000.slice/user@1000.service/app.slice/mako-host.service; do echo \"$c $(cat /sys/fs/cgroup/$c/memory.low)\"; done")
  console.log({ protectedResult, otherUserService: other, lows })
  if (protectedResult.hostScore !== -900) throw new Error(`the host's score is ${protectedResult.hostScore}, not -900`)
  if (other !== "200") throw new Error(`the user's other services take ${other}, not 200`)
  if (lows.split("\n").some((line) => line.endsWith(" 0"))) throw new Error("a cgroup up the host's chain grants no memory protection")
  console.log(`memory kills on Linux with systemd: the kernel ended the agent's process (800), the host (${before}; -900 once its administrator allows) went on in its unit, never restarted`)
} finally {
  if (keep) console.log(`kept: docker exec -it ${name} bash`)
  else await run("docker", ["rm", "-f", name]).catch(() => undefined)
}
