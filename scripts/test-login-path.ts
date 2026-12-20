// The person's login shell's PATH, for every process the host starts for them or an agent (`base/login-path.ts`):
// what it reads from a real zsh and bash in a home of their own, the order a harness's environment gets, a slow or
// broken profile, what's logged, and when it's read again.
//
//   npm run test:login-path
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileMark, LoginPath, MARKS_MS, readLoginPath, runShell, STALE_MS, SYSTEM_PATH, type LoginPathDependencies } from "@mako/host/base/login-path"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { HarnessAccounts } from "@mako/host/harnesses/accounts"
import { ProviderRegistry } from "@mako/host/harnesses/registry"

const root = await mkdtemp(join(tmpdir(), "mako-login-path-"))
/** A shell this machine has, and the file its interactive login reads last: zsh on a Mac, bash on a Linux runner. */
const [SHELL, RC] = existsSync("/bin/zsh") ? ["/bin/zsh", ".zshrc"] : ["/bin/bash", ".bash_profile"]
const SECRET = "sk-login-path-probe"

type Said = { message: string; fields: Record<string, string | number> }

function real(home: string, shell: string, said: Said[], timeoutMs?: number): LoginPath {
  return new LoginPath({
    shell: () => shell,
    env: () => ({ HOME: home, USER: process.env.USER ?? "someone", PATH: "/opt/host-only:/usr/bin:/bin" }),
    home: () => home,
    run: runShell,
    mark: fileMark,
    log: (message, fields) => said.push({ message, fields }),
    warn: (message, fields) => said.push({ message, fields }),
    now: () => performance.now(),
    ...timeoutMs !== undefined && { timeoutMs },
  })
}

async function home(name: string, files: Record<string, string>): Promise<string> {
  const folder = join(root, name)
  await mkdir(folder, { recursive: true })
  for (const [file, text] of Object.entries(files)) await writeFile(join(folder, file), text)
  return folder
}

try {
  // zsh: `.zprofile` and `.zshrc` (an interactive shell's alone, where most installers write) both count, in the order
  // the shell makes them, and a profile that prints and exports a key is read for PATH alone.
  if (existsSync("/bin/zsh")) {
    const zsh = await home("zsh", {
      ".zprofile": 'export PATH="$HOME/profile-bin:$PATH"\n',
      ".zshrc": `echo "welcome ${SECRET}"\nexport GEMINI_API_KEY=${SECRET}\nexport PATH="$HOME/rc-bin:$PATH"\n`,
    })
    const said: Said[] = []
    const login = real(zsh, "/bin/zsh", said)
    await login.fresh()
    const folders = login.folders ?? []
    assert.deepEqual(folders.slice(0, 2), [join(zsh, "rc-bin"), join(zsh, "profile-bin")], `zsh's folders lead its PATH: ${folders.join(":")}`)
    for (const folder of SYSTEM_PATH.split(":")) assert.ok(folders.includes(folder), `and the system's are there: ${folder}`)
    assert.equal(said.length, 1)
    assert.equal(said[0]!.message, "the login shell's PATH read")
    assert.equal(said[0]!.fields.shell, "zsh")
    assert.ok(Number(said[0]!.fields.added) >= 2)
    assert.ok(!JSON.stringify(said).includes(SECRET), "nothing the profile printed or exported is logged")

    // The host's own folders the shell doesn't list come first, then the shell's; Mako's own are put ahead later.
    const merged = login.merge("/opt/stand-in:/usr/bin:/bin")!.split(":")
    assert.equal(merged[0], "/opt/stand-in")
    assert.equal(merged[1], join(zsh, "rc-bin"))
    assert.ok(merged.indexOf(join(zsh, "rc-bin")) < merged.indexOf("/usr/bin"), "the profile's folders precede the system's, as in a terminal")
    assert.equal(new Set(merged).size, merged.length, "no folder twice")
    assert.equal(login.merge(login.merge("/opt/stand-in")), login.merge("/opt/stand-in"), "merging again changes nothing")
    assert.equal(login.merge(undefined), folders.join(":"))
  }

  // bash reads `.bash_profile` as a login shell.
  if (existsSync("/bin/bash")) {
    const bash = await home("bash", { ".bash_profile": 'export PATH="$HOME/bash-bin:$PATH"\n' })
    const login = real(bash, "/bin/bash", [])
    await login.fresh()
    assert.equal(login.folders?.[0], join(bash, "bash-bin"), `bash's profile folder leads: ${login.folders?.join(":")}`)
  }

  // A profile that hangs is ended at the bound, its whole process group with it, and PATH stays the host's.
  {
    const slow = await home("slow", { [RC]: `sleep 31.${process.pid}\n` })
    const said: Said[] = []
    const login = real(slow, SHELL, said, 1_000)
    const began = performance.now()
    await login.fresh()
    assert.ok(performance.now() - began < 5_000, "a hanging profile holds a launch no longer than the bound")
    assert.equal(login.folders, undefined)
    assert.equal(login.merge("/usr/bin"), "/usr/bin")
    assert.equal(said[0]?.message, "the login shell's PATH wasn't read; agents keep the host's")
    assert.equal(said[0]?.fields.why, "ETIMEDOUT")
    await delay(300)
    assert.ok(!execFileSync("ps", ["-axo", "command="], { encoding: "utf8" }).includes(`sleep 31.${process.pid}`), "the profile's own child was ended too")
    // Not asked again until a profile changes.
    await login.fresh()
    assert.equal(said.length, 1)
  }

  // A shell that exits without printing PATH says how it ended, and nothing it printed.
  {
    const said: Said[] = []
    const login = fake({ said, run: async () => ({ stdout: `${SECRET}\n`, code: 2 }) })
    await login.fresh()
    assert.deepEqual(said.map((each) => [each.message, each.fields.why]), [["the login shell's PATH wasn't read; agents keep the host's", "exit 2"]])
    assert.ok(!JSON.stringify(said).includes(SECRET))
  }

  // Read once for launches at once; again, and waited for, once a profile changes; past its age, behind a launch.
  {
    let runs = 0
    let looks = 0
    let profile = "a"
    let clock = 0
    let answer = "/first"
    const login = fake({
      run: async (_shell, args) => {
        runs++
        await delay(20)
        const mark = /echo (\S+);/.exec(args.at(-1)!)![1]
        return { stdout: `noise\n${mark}\n${answer}:/usr/bin\n${mark}\n`, code: 0 }
      },
      mark: async (path) => {
        if (path.endsWith(".zshrc")) looks++
        return path.endsWith(".zshrc") ? profile : undefined
      },
      now: () => clock,
    })
    await Promise.all([login.fresh(), login.fresh(), login.fresh()])
    assert.equal(runs, 1, "launches at once share one reading")
    assert.equal(looks, 1, "and one look at the profiles")
    assert.deepEqual(login.folders, ["/first", "/usr/bin"])
    await login.fresh()
    assert.equal(runs, 1, "an unchanged profile isn't read again")
    assert.equal(looks, 1, "nor looked at again within a second")
    profile = "b"
    answer = "/second"
    await login.fresh()
    assert.equal(runs, 1, "a change within that second waits for the next look")
    clock += MARKS_MS
    await login.fresh()
    assert.equal(looks, 2)
    assert.equal(runs, 2, "a changed one is, before the launch goes on")
    assert.deepEqual(login.folders, ["/second", "/usr/bin"])
    clock += STALE_MS + 1
    answer = "/third"
    await login.fresh()
    assert.equal(runs, 3, "an old reading is made again")
    assert.deepEqual(login.folders, ["/second", "/usr/bin"], "behind the launch, which keeps the one it had")
    await delay(50)
    assert.deepEqual(login.folders, ["/third", "/usr/bin"])
  }

  // Every harness's launch starts from it, once the host has made its reading (here, of this process's home).
  {
    const host = await home("host", { [RC]: 'export PATH="$HOME/host-bin:$PATH"\n' })
    const accounts = new HarnessAccounts(new ProviderRegistry(), new AccountRoot(join(root, "accounts")))
    const before = await accounts.launch("harness", { PATH: "/usr/bin:/bin", MAKO_DATA_ROOT: "/x" }, { trackCredential: false })
    assert.equal(before.env.PATH, "/usr/bin:/bin", "before a host reads it, a launch's PATH is the host's")
    const was = process.env.HOME
    process.env.HOME = host
    try {
      // The host's first launch waits for the reading it began as it started.
      accounts.launchOnLoginPath(readLoginPath(() => SHELL))
      const launched = await accounts.launch("harness", { PATH: "/opt/stand-in:/usr/bin:/bin", MAKO_DATA_ROOT: "/x" }, { trackCredential: false })
      assert.equal(launched.env.MAKO_DATA_ROOT, undefined)
      assert.deepEqual(launched.env.PATH!.split(":").slice(0, 2), ["/opt/stand-in", join(host, "host-bin")], `a launch's PATH: ${launched.env.PATH}`)
    } finally {
      process.env.HOME = was
    }
  }

  console.log("login path: zsh and bash profiles read for PATH alone, host folders first, a hang ended at its bound, nothing printed logged, read again on a profile's change")
} finally {
  await rm(root, { recursive: true, force: true })
}

function fake(overrides: Partial<LoginPathDependencies> & { said?: Said[] }): LoginPath {
  const said = overrides.said ?? []
  return new LoginPath({
    shell: () => "/bin/zsh",
    env: () => ({ PATH: "/usr/bin" }),
    home: () => "/Users/someone",
    run: async () => ({ stdout: "", code: 0 }),
    mark: async () => undefined,
    log: (message, fields) => said.push({ message, fields }),
    warn: (message, fields) => said.push({ message, fields }),
    now: () => performance.now(),
    ...overrides,
  })
}
