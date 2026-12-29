import "./lib/scratch-git.mjs"
// What another device may ask of a host through the gateway: only the calls its clients send (`GATEWAY_ALLOWED`), and
// of those, any that names a path reads only the Thread's folders, after symlinks, never a folder of keys, through the
// descriptor it verified. Each path-reading channel is tried with a key and a link to it.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join, parse } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"
import { Git } from "@mako/git"
import { declareConversationMethods } from "@mako/host/conversations"
import { declareAttributionMethods } from "@mako/host/attribution"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { NO_TRANSCRIPT_COPY } from "@mako/host/contracts/git-workspace-search"
import { HostMethods } from "@mako/host/transport/methods"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { withHostClient } from "@mako/host/base/host-client"
import { GATEWAY_ALLOWED, MACHINE_REFUSED, gatewayAllows } from "@mako/host/contracts/gateway-allowed"
import { GATEWAY_REFUSED, fromHostOperation, hostCallInput, toHostOperation } from "@mako/host/contracts/host-operations"
import { hostChannels } from "@mako/host/contracts/host-call-inputs"
import { WorkspaceGit } from "@mako/host/git/workspace-git"
import { verifyFilePreview } from "@mako/host/workspaces/file-previews"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"
import { ConversationFiles, OUTSIDE_THREAD_WORDS, WorkspaceFiles } from "@mako/host/workspaces/files"
import { confinedRoots, openConfined, secretPath } from "@mako/host/workspaces/confined-read"
import { ConversationMedia, NOT_THIS_CONVERSATIONS, TurnMedia, type ConversationHistory } from "@mako/host/media/index"
import type { Entry } from "@mako/sessions/entries"

const attachmentPreview = z.object({ contents: z.literal("attachment"), previewUrl: z.string() })
const run = promisify(execFile)
// A directory junction exercises real link resolution on Windows without requiring Developer Mode.
async function linkToFile(file: string, link: string): Promise<string> {
  if (process.platform === "win32") {
    await symlink(dirname(file), link, "junction")
    return join(link, basename(file))
  }
  await symlink(file, link)
  return link
}

const scratch = await realpath(await mkdtemp(join(tmpdir(), "mako-gateway-confinement-")))
try {
  const root = join(scratch, "project")
  const dataDir = join(scratch, "thread-data")
  const elsewhere = join(scratch, "elsewhere")
  await Promise.all([mkdir(root, { recursive: true }), mkdir(dataDir, { recursive: true }), mkdir(join(elsewhere, ".ssh"), { recursive: true })])
  await run("git", ["init", "-q", "."], { cwd: root })
  const key = join(elsewhere, ".ssh", "id_rsa")
  await writeFile(key, "PRIVATE KEY")
  await writeFile(join(root, "notes.md"), "The Thread's notes")
  await writeFile(join(dataDir, "out.md"), "The Thread's data")
  // The two ways a key is reached from inside: a `.png` link to it in the folder, and a `.ssh` folder inside the root.
  const linkedKey = await linkToFile(key, join(root, "shot.png"))
  assert.equal(await realpath(linkedKey), key)
  await mkdir(join(root, ".ssh"))
  await writeFile(join(root, ".ssh", "id_rsa"), "PRIVATE KEY IN THE REPO")
  const git = new Git()
  const previews = new ArtifactPreviews(() => [])
  const owned = async () => dataDir
  const withheld = (read: { withheld?: string; contents: string; previewUrl?: string }, why: string, reason = OUTSIDE_THREAD_WORDS) => {
    assert.equal(read.withheld, reason, why)
    assert.equal(read.contents, "", `${why}: nothing of it is read`)
    assert.equal(read.previewUrl, undefined, `${why}: and nothing is signed`)
  }
  const keyed = (path: string) => [
    [key, "the key, by its absolute path"],
    ["~/.ssh/id_rsa", "~/.ssh/id_rsa"],
    [linkedKey, "a link to the key"],
    [join(path, ".ssh", "id_rsa"), "a key in a .ssh folder inside the Thread's folder"],
  ] as const

  // Exercise the method table, before any call can be forwarded or handed a folder index.
  {
    const files = new ConversationFiles(git, previews)
    const prompt = join(root, "message.html")
    await writeFile(prompt, "attachment")
    const host = (cloudMachine: boolean) => {
      const methods = new HostMethods({ cloudMachine, fixtureDesk: false, route: async () => ({ handled: false }),
        presentHistory: value => value, breadcrumb() {}, declaring: async () => {}, work: unwatchedWork })
      const live = {
        session: () => ({ cwd: root }),
        keptPrompt: (id: string, real: string) => id === "shared" && real === prompt ? async () => Buffer.from("attachment") : undefined,
      }
      // SAFETY: only the live file methods run, against this temporary checkout and one retained attachment.
      declareConversationMethods(methods, { files, conversations: { live }, threads: {}, workspaces: { environments: { fileDataDir: owned } },
        ...cloudMachine && { arrival: {} } } as never)
      // SAFETY: only the resolver is called. Its return makes dispatch observable.
      declareAttributionMethods(methods, () => ({ resolveFiles: async () => [{ kind: "none" }] } as never))
      return methods
    }
    const desktop = host(false)
    const machine = host(true)
    const general = [
      ["mako:live-files-folders", ["shared", [""]]],
      ["mako:live-files-find", ["shared", "notes"]],
      ["mako:live-files-grep", ["shared", "notes"]],
      ["mako:resolve-file-references", [{ liveId: "shared" }, ["notes.md"]]],
      ["mako:resolve-file-references", [{ threadPath: prompt }, ["notes.md"]]],
    ] as const
    for (const [channel, args] of general) {
      for (const client of ["gateway:web:phone", "gateway:desktop:", "gateway:desktop:viewer"])
        await assert.rejects(desktop.invoke(channel, [...args], client), new RegExp(GATEWAY_REFUSED))
      await desktop.invoke(channel, [...args], "window")
      await machine.invoke(channel, [...args], "gateway:web:phone")
    }
    const correlationId = randomUUID()
    const decisions: HostLogLine[] = []
    const stop = followHostLog(line => { if (line.fields?.op === "file-open") decisions.push(line) })
    const read = async (methods: HostMethods, client: string, path: string, id = "shared", purpose?: "preview") =>
      decodeRuntimeValue(await methods.invoke("mako:read-live-file", [id, path, purpose], client, false, correlationId))
    for (const client of ["gateway:web:phone", "gateway:desktop:", "gateway:desktop:viewer"]) {
      for (const path of ["notes.md", "missing.md", join(root, "notes.md"), join(dataDir, "out.md")]) {
        for (const purpose of [undefined, "preview"] as const)
          assert.partialDeepStrictEqual(await read(desktop, client, path, "shared", purpose), { contents: "", withheld: NO_TRANSCRIPT_COPY })
      }
      const attachment = attachmentPreview.parse(await read(desktop, client, prompt))
      assert.equal((await verifyFilePreview(new URL("other.html", attachment.previewUrl).href)).kind, "invalid")
      assert.partialDeepStrictEqual(await read(desktop, client, prompt, "other"), { contents: "", withheld: NO_TRANSCRIPT_COPY })
    }
    // A shared page's viewer, whoever has the link, reads none of what the Thread kept, here as at the gateway.
    assert.partialDeepStrictEqual(await read(desktop, "gateway:web:share-0123456789abcdef", prompt, "shared", "preview"), { contents: "", withheld: NO_TRANSCRIPT_COPY })
    assert.partialDeepStrictEqual(await read(desktop, "window", "notes.md"), { contents: "The Thread's notes" })
    assert.partialDeepStrictEqual(await read(machine, "gateway:web:phone", "notes.md"), { contents: "The Thread's notes" })
    stop()
    assert.deepEqual(decisions.map(({ fields }) => [fields?.stage, fields?.outcome, fields?.reason]), [
      ["transcript", "refused", "withheld"], ["transcript", "ok", undefined], ["workspace", "ok", undefined],
    ])
    assert.ok(decisions.every(({ fields }) => fields?.correlationId === correlationId))
    assert.doesNotMatch(JSON.stringify(decisions), /notes|message[.]html|attachment|phone|viewer|shared|\.md|html/i)
    files.close()
  }

  // A cloud conversation's read stays confined to its folder, its repository and its data folder.
  {
    const files = new ConversationFiles(git, previews)
    assert.equal((await files.read(root, "notes.md", owned, undefined, true)).contents, "The Thread's notes")
    assert.equal((await files.read(root, join(dataDir, "out.md"), owned, undefined, true)).contents, "The Thread's data")
    for (const [path, why] of keyed(root)) {
      for (const purpose of [undefined, "preview"] as const) {
        const read = await files.read(root, path, owned, purpose, true).catch((error: Error) => ({ withheld: OUTSIDE_THREAD_WORDS, contents: "", error }))
        withheld(read, `read-live-file${purpose ? " (preview)" : ""}: ${why}`)
      }
    }
    files.close()
  }

  // mako:read-file (a cloud folder's read, a window's workspace): the same confinement.
  {
    const workspace = new WorkspaceFiles(root, new WorkspaceGit(git, root), previews)
    assert.equal((await workspace.read("notes.md", { confined: true })).contents, "The Thread's notes")
    for (const [path, why] of keyed(root)) {
      const read = await workspace.read(path, { confined: true }).catch(() => ({ withheld: OUTSIDE_THREAD_WORDS, contents: "" }))
      withheld(read, `read-file: ${why}`)
    }
    assert.equal((await workspace.read(key)).contents, "PRIVATE KEY", "this Mac's own window still reads what the person opens")
  }

  // A Thread rooted at the home folder, or above it, opens nothing of it.
  {
    const home = join(scratch, "home")
    await mkdir(join(home, "project"), { recursive: true })
    await writeFile(join(home, "diary.md"), "Private")
    assert.deepEqual(await confinedRoots([home, scratch, parse(home).root], home), [], "home, its parent and the volume root are excluded")
    const project = join(home, "project")
    const roots = await confinedRoots([project], home)
    assert.deepEqual(roots, [await realpath(project)], "a folder below it is allowed")
    const linked = await linkToFile(join(home, "diary.md"), join(project, "link"))
    assert.equal(await realpath(linked), join(home, "diary.md"))
    assert.equal(await openConfined(linked, roots), undefined, "a link cannot extend a project to its parent")
    assert.equal(await openConfined(join(home, "diary.md"), await confinedRoots([home], home)), undefined)
  }

  // The descriptor read is the file verified: a key's folder is refused by name, and a link swapped in reads nothing.
  {
    assert.ok(secretPath("/Users/me/.ssh/id_rsa") && secretPath("/Users/me/.aws/credentials") && secretPath("/Users/me/.gnupg/x") && secretPath("/Users/me/Library/Keychains/login.keychain-db"))
    assert.ok(!secretPath("/Users/me/project/sshd.md"))
    assert.ok(secretPath("C:/Users/me/.SSH/id_rsa"))
    assert.ok(secretPath(String.raw`C:\Users\me\.aws\credentials`))
    assert.ok(secretPath(String.raw`\\server\share\.gnupg\key`))
    const roots = await confinedRoots([root])
    const opened = await openConfined(join(root, "notes.md"), roots)
    assert.ok(opened, "a file in the folder opens")
    await opened!.handle.close()
    assert.equal(await openConfined(linkedKey, roots), undefined, "a link out of the folder doesn't")
  }

  // Off the allowlist: every call no other device's client sends is refused through the gateway, by name and unrun.
  {
    const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    const ran: string[] = []
    for (const channel of ["mako:thread-file", "mako:stage-file", "mako:stage-file-part", "mako:stage-file-path", "mako:resolve-turn-media", "mako:watch-file"] as const) {
      assert.equal(GATEWAY_ALLOWED.has(channel), false, `${channel} isn't another device's call`)
      const refused = fromHostOperation(toHostOperation(channel, hostCallInput([key], false), { id: randomUUID(), target: { kind: "runtime", runtimeId: "laptop" }, actor: { kind: "client", client: "web", deviceId: "phone" }, correlationId: "c", attempt: 1 }))
      assert.ok(refused.kind === "refused" && refused.problem.type.endsWith("forbidden"), `${channel} is refused at the gateway`)
      // SAFETY: each handler only records that it ran; its arguments are never read.
      methods.handle(channel, (() => { ran.push(channel) }) as never)
      await assert.rejects(withHostClient("gateway:web:phone", () => methods.invoke(channel, [key], "gateway:web:phone")), new RegExp(GATEWAY_REFUSED))
    }
    for (const channel of ["mako:git-status", "mako:git-stage", "mako:read-file", "mako:files-folders"]) {
      await assert.rejects(methods.invoke(channel, [], "gateway:desktop:viewer"), new RegExp(GATEWAY_REFUSED))
    }
    assert.deepEqual(ran, [], "and no handler ran")
    // An answer's embed (`embedded`) is kept only for this Mac's own windows: another device can't have a key kept by
    // naming it, through a `.png` link, as embedded media.
    const embedded = [{ callId: "answer:m1", path: linkedKey, evidence: "embedded", endedAt: Date.now() }]
    const asked = fromHostOperation(toHostOperation("mako:resolve-turn-media", hostCallInput([embedded], false), { id: randomUUID(), target: { kind: "runtime", runtimeId: "laptop" }, actor: { kind: "client", client: "web", deviceId: "phone" }, correlationId: "c", attempt: 1 }))
    assert.ok(asked.kind === "refused" && asked.problem.type.endsWith("forbidden"), "an embedded check from another device is refused")
    await assert.rejects(methods.invoke("mako:resolve-turn-media", [embedded], "gateway:web:phone"), new RegExp(GATEWAY_REFUSED))
    assert.deepEqual(ran, [], "and nothing is kept")
    const declared = new Set<string>(hostChannels)
    for (const channel of GATEWAY_ALLOWED) assert.ok(declared.has(channel), `${channel} is a host call`)
  }
  // A machine (`gateway:runtime:`) is never the person: what would start an agent, make a Session, run an app or answer
  // an approval here is refused to it, while a person's own device makes it and the machine keeps its agent's doors.
  {
    const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
    const ran: string[] = []
    const personal = ["mako:live-start", "mako:live-capture", "mako:thread-create-session", "mako:thread-app-start", "mako:live-prompt", "mako:live-permission", "mako:live-prompt-versions"] as const
    for (const channel of personal)
      // SAFETY: each handler only records that it ran; its arguments are never read.
      methods.handle(channel, (() => { ran.push(channel) }) as never)
    const machine = "gateway:runtime:m-1.g1"
    const operation = (channel: string, actor: Parameters<typeof toHostOperation>[2]["actor"]) =>
      fromHostOperation(toHostOperation(channel, hostCallInput([], false), { id: randomUUID(), target: { kind: "runtime", runtimeId: "laptop" }, actor, correlationId: "c", attempt: 1 }))
    for (const channel of personal) {
      assert.equal(GATEWAY_ALLOWED.has(channel), true, `${channel} is a person's device's call`)
      const refused = operation(channel, { kind: "runtime", runtimeId: "m-1.g1" })
      assert.ok(refused.kind === "refused" && refused.problem.type.endsWith("forbidden"), `${channel} is refused to a machine at the gateway`)
      assert.ok(operation(channel, { kind: "client", client: "web", deviceId: "phone" }).kind === "call", `${channel} reaches the host from the person's phone`)
      await assert.rejects(methods.invoke(channel, [], machine), new RegExp(MACHINE_REFUSED.split(":")[0]!), `${channel} is refused to a machine in the method table`)
    }
    assert.deepEqual(ran, [], "no handler of the person's ran for a machine")
    assert.ok(gatewayAllows("mako:live-start", "gateway:web:phone"), "the person's phone starts one")
    // A prompt's versions are a person's device's read of a conversation, never a machine's: not even the gateway's own.
    assert.equal(gatewayAllows("mako:live-prompt-versions", "gateway:runtime:gateway:t-1"), false, "the gateway acting on a Thread doesn't read them")
    // No runtime runs a Thread here, so none acts as a Thread's agent: a session it names is nothing of its own.
    for (const channel of ["mako:agents-list", "mako:agents-send", "mako:settings-act", "mako:threads-act", "mako:threads-move", "mako:harnesses-act"]) {
      assert.equal(gatewayAllows(channel, machine), false, `${channel} isn't a machine's`)
      assert.equal(gatewayAllows(channel, "gateway:runtime:borrower"), false, `${channel} isn't a borrower's`)
      const asAgent = operation(channel, { kind: "runtime", runtimeId: "borrower" })
      assert.ok(asAgent.kind === "refused" && asAgent.problem.type.endsWith("forbidden"), `${channel} is refused to a runtime at the gateway`)
    }
    assert.ok(gatewayAllows("mako:agents-list", "gateway:web:phone"), "the person's own device keeps them")
    assert.ok(gatewayAllows("mako:simulators-list", "gateway:runtime:borrower"), "and a borrower its simulator")
    // The gateway itself (`gateway:<thread>`), packing a Thread off its machine, asks whether its conversation still
    // runs; no other runtime may, and the gateway's id opens nothing else.
    assert.ok(operation("mako:live-state", { kind: "runtime", runtimeId: "gateway:t-1" }).kind === "call", "the gateway's own runtime reads a conversation's state")
    assert.ok(operation("mako:move-depart", { kind: "runtime", runtimeId: "gateway:t-1" }).kind === "call", "and packs a Thread off its machine")
    const borrowedMove = operation("mako:move-depart", { kind: "runtime", runtimeId: "borrower" })
    assert.ok(borrowedMove.kind === "refused" && borrowedMove.problem.type.endsWith("forbidden"), "a borrower moves nothing")
    assert.ok(gatewayAllows("mako:live-state", "gateway:runtime:gateway:t-1"))
    const stateRefused = operation("mako:live-state", { kind: "runtime", runtimeId: "m-1.g1" })
    assert.ok(stateRefused.kind === "refused" && stateRefused.problem.type.endsWith("forbidden"), "a machine doesn't")
    for (const runtimeId of ["borrower", "gateway:t-1"]) {
      const started = operation("mako:live-start", { kind: "runtime", runtimeId })
      assert.ok(started.kind === "refused" && started.problem.type.endsWith("forbidden"), `${runtimeId} still can't start a conversation`)
    }
    await assert.rejects(methods.invoke("mako:live-start", [], "gateway:runtime:borrower"), new RegExp(MACHINE_REFUSED.split(":")[0]!))
    // The laptop browser's Apex dialog and menu (Make this an Apex, its drafted description, New Apex, Promote folder,
    // Move into Apex, Back to a Thread): the person's own device makes them, as it makes a Thread; no runtime does, not a
    // machine, a borrower or the gateway acting on a Thread, refused unrun. Which account's device may reach this host
    // at all is the gateway's gate, before any call (`RuntimeHub.admits`, the account's gateway).
    const apexCalls = ["mako:apex-create", "mako:apex-promote", "mako:apex-describe-draft", "mako:apex-gather", "mako:apex-demote"] as const
    const apexRan: string[] = []
    for (const channel of apexCalls) {
      // SAFETY: each handler only records that it ran; its arguments are never read.
      methods.handle(channel, (() => { apexRan.push(channel) }) as never)
      assert.ok(gatewayAllows(channel, "gateway:web:laptop"), `${channel} is the person's browser's`)
      assert.ok(operation(channel, { kind: "client", client: "web", deviceId: "laptop" }).kind === "call", `${channel} reaches the host from the person's browser`)
      for (const runtimeId of ["m-1.g1", "borrower", "gateway:t-1"]) {
        assert.equal(gatewayAllows(channel, `gateway:runtime:${runtimeId}`), false, `${channel} isn't ${runtimeId}'s`)
        const refused = operation(channel, { kind: "runtime", runtimeId })
        assert.ok(refused.kind === "refused" && refused.problem.type.endsWith("forbidden"), `${channel} is refused to ${runtimeId} at the gateway`)
        await assert.rejects(methods.invoke(channel, [], `gateway:runtime:${runtimeId}`), new RegExp(MACHINE_REFUSED.split(":")[0]!), `${channel} is refused to ${runtimeId} in the method table`)
      }
    }
    assert.deepEqual(apexRan, [], "no Apex handler ran for a runtime")
  }

  // A phone draws the screenshot `show` kept, from Mako's copy, for that conversation alone: the store is read only for
  // copies a conversation's own records name, and asked to keep only what they name, with their evidence.
  {
    const shots = join(scratch, "tmp-shots")
    await mkdir(shots, { recursive: true })
    const home = join(shots, "home.png")
    await writeFile(home, Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000308060000009d74666b", "hex"))
    const other = join(shots, "other.png")
    await writeFile(other, Buffer.from("89504e470d0a1a0a", "hex"))
    const media = new TurnMedia(join(scratch, "media"), () => 3_500)
    await media.show(home)
    await media.show(other)
    const shown = (id: string, path: string): Entry => ({ type: "tool", id, name: "mcp__mako__show", status: "completed", input: JSON.stringify({ files: [{ path }] }), at: 3_000, endedAt: 4_000 })
    const histories = new Map<string, ConversationHistory>([
      ["c1", { harness: "claude", entries: [shown("show1", home)] }],
      ["c2", { harness: "claude", entries: [shown("show2", other)] }],
    ])
    const conversations = new ConversationMedia(media, async (id) => histories.get(id) ?? null)
    const [kept] = await conversations.confirm("c1", [{ callId: "show1", path: home }])
    assert.ok(kept?.kind === "kept" && kept.media.file !== home, "the conversation's shown file is kept, as Mako's copy")
    assert.deepEqual(await conversations.confirm("c1", [{ callId: "show1", path: key }, { callId: "show2", path: other }]),
      [{ kind: "dropped", reason: NOT_THIS_CONVERSATIONS }, { kind: "dropped", reason: NOT_THIS_CONVERSATIONS }], "a file or a call its records don't name isn't kept for it")
    await conversations.confirm("c2", [{ callId: "show2", path: other }])
    const copy = kept?.kind === "kept" ? kept.media.file : ""
    const files = new ConversationFiles(git, previews)
    const phone = (conversation: string, path: string) => files.read(root, path, owned, "preview", "transcript", (real) => conversations.kept(conversation, real))
    const drawn = await phone("c1", copy)
    assert.equal(drawn.withheld, undefined, "the phone reads the conversation's kept copy")
    assert.ok(drawn.previewUrl, "signed for it, so it draws")
    withheld(await phone("c2", copy), "another conversation can't read it", NO_TRANSCRIPT_COPY)
    const [theirs] = await new ConversationMedia(media, async (id) => histories.get(id) ?? null).confirm("c2", [{ callId: "show2", path: other }])
    withheld(await phone("c1", theirs?.kind === "kept" ? theirs.media.file : ""), "nor this one theirs", NO_TRANSCRIPT_COPY)
    withheld(await phone("c1", join(scratch, "media", "media.db")), "and nothing else in the store is read", NO_TRANSCRIPT_COPY)
    await writeFile(copy, Buffer.alloc(33, 9))
    withheld(await phone("c1", copy), "a replaced copy no longer satisfies the conversation's grant", NO_TRANSCRIPT_COPY)
    await rm(copy)
    const linkedSource = await linkToFile(home, copy)
    assert.equal(await realpath(linkedSource), home)
    withheld(await phone("c1", linkedSource), "a link cannot turn a grant for the copy into a grant for its source", NO_TRANSCRIPT_COPY)
    // An answer that embeds or names a picture by its path, on either system's style, has it kept as the records state
    // it, so another device draws it; a path the answer never names, or a hidden one it does, stays unkept.
    const answered = join(shots, "answered.png")
    // Bytes of its own: the store keeps one copy per content, and the shown copy above was swapped for a link.
    await writeFile(answered, Buffer.from("89504e470d0a1a0a0000000d49484452000000040000000408060000009d74666b", "hex"))
    const prose = join(shots, "prose.png")
    await writeFile(prose, Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489", "hex"))
    const windowsStyle = answered.replaceAll("\\", "/")
    const hiddenShot = join(scratch, "elsewhere", ".ssh", "shot.png")
    await writeFile(hiddenShot, Buffer.from("89504e470d0a1a0a", "hex"))
    const said = (id: string, text: string): Entry => ({ type: "text", id, text, at: Date.now() })
    histories.set("c3", { harness: "codex", entries: [
      said("m1", `Here it is: ![shot](${answered}) and the close-up, ${prose}. Not this: [key](${hiddenShot})`),
      said("m2", `Again, as \`${windowsStyle}\`.`),
    ] })
    const answers = new ConversationMedia(media, async (id) => histories.get(id) ?? null)
    const [embed, named, unnamed, hidden] = await answers.confirm("c3", [
      { callId: "answer:m1", path: answered }, { callId: "answer:m1", path: prose },
      { callId: "answer:m1", path: other }, { callId: "answer:m1", path: hiddenShot },
    ])
    assert.ok(embed?.kind === "kept" && embed.media.file !== answered, "an answer's embed is kept, as Mako's copy")
    assert.ok(named?.kind === "kept", "and a picture it names in prose")
    assert.deepEqual([unnamed, hidden], [{ kind: "dropped", reason: NOT_THIS_CONVERSATIONS }, { kind: "dropped", reason: NOT_THIS_CONVERSATIONS }],
      "a path the answer doesn't name, or a hidden one it does, isn't kept")
    assert.deepEqual(await answers.confirm("c3", [{ callId: "show1", path: answered }]), [{ kind: "dropped", reason: NOT_THIS_CONVERSATIONS }],
      "an answer's picture isn't a tool call's")
    assert.deepEqual(await answers.confirm("c1", [{ callId: "answer:m1", path: answered }]), [{ kind: "dropped", reason: NOT_THIS_CONVERSATIONS }],
      "nor another conversation's")
    const answerRead = await files.read(root, embed?.kind === "kept" ? embed.media.file : "", owned, "preview", "transcript", (real) => answers.kept("c3", real))
    assert.ok(answerRead.previewUrl && !answerRead.withheld, "the phone draws the answer's kept picture")
    // A turn held in memory has its answer twice: in the harness's records, with when it landed, and again as it
    // streamed, without. The streamed copy, newer, doesn't take the landed answer's place, so the copy is the phone's to read.
    const streamed = join(shots, "streamed.png")
    await writeFile(streamed, Buffer.from("89504e470d0a1a0a0000000d49484452000000050000000508060000009d74666b", "hex"))
    histories.set("c4", { harness: "codex", entries: [
      { type: "text", id: "@120", text: `Here: ![shot](${streamed})`, at: Date.now() },
      { type: "text", id: "msg_live", text: `Here: ![shot](${streamed})` },
    ] })
    const held = new ConversationMedia(media, async (id) => histories.get(id) ?? null)
    const [landed] = await held.confirm("c4", [{ callId: "answer:@120", path: streamed }])
    assert.ok(landed?.kind === "kept")
    assert.equal(await held.kept("c4", await realpath(landed.media.file)), true, "the landed answer's copy is the conversation's")
    const arriving = join(shots, "arriving.png")
    await writeFile(arriving, await readFile(streamed))
    const entry = { type: "text" as const, id: "arriving", text: `![chart](${arriving})` }
    histories.set("c5", { harness: "codex", entries: [entry] })
    const check = [{ callId: "answer:arriving", path: arriving }]
    assert.deepEqual(await held.confirm("c5", check), [{ kind: "pending" }], "an untimed embed has no durable grant yet")
    histories.set("c5", { harness: "codex", entries: [{ ...entry, at: Date.now() }] })
    const [ready] = await held.confirm("c5", check)
    assert.ok(ready?.kind === "kept")
    assert.equal(await held.kept("c5", await realpath(ready.media.file)), true)
    files.close()
    media.close()
  }

  console.log("PASS: another device reaches only the allowlisted calls; a phone reads only its conversation's kept media; a runtime is no Thread's agent here, a borrower reaches its simulator and the gateway its moves; a desktop serves only transcript evidence and a cloud machine confines reads to the Thread; a Thread at ~ opens nothing")
} finally {
  await rm(scratch, { recursive: true, force: true })
}
