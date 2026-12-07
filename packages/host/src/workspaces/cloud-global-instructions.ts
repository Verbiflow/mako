import { lstat, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { z } from "zod"
import { homeDigest, type AccountHome, type AccountHomeAnswer } from "@mako/protocol/account-home"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import {
  GLOBAL_INSTRUCTION_BYTES, GLOBAL_INSTRUCTION_FILE_BYTES, GLOBAL_INSTRUCTION_FILES, globalInstructionPath, looksSecret,
  type GlobalInstructionFile, type GlobalInstructionStays, type GlobalInstructionsView,
} from "../contracts/cloud-global-instructions.js"
import { writeCarried } from "./move-carry.js"
import type { WatchBackend, WatchSubscription } from "./watch-backend.js"

/** How deep `@` imports are followed from an instruction file, as Claude Code follows them. */
const IMPORT_HOPS = 4
/** An `@path` import on a line of its own or among words, as Claude Code reads one: outside code spans, a relative or home path. */
const IMPORT = /(?:^|\s)@((?:~\/|\.{1,2}\/|[A-Za-z0-9_])[^\s`]*\.(?:md|mdc))/g

/**
 * The person's word, and what the account was last told: the set it confirmed it keeps (`sent`), or that the copy it
 * keeps is still to be deleted (`dropping`), which every later sync tries again until the account answers.
 */
const StateSchema = z.lazy(() => z.object({
  decision: z.enum(["allowed", "declined"]),
  decidedAt: z.number(),
  sent: z.object({ sha256: z.string(), at: z.number(), files: z.number() }).optional(),
  dropping: z.literal(true).optional(),
}))
type State = z.infer<typeof StateSchema>

/** A burst of edits to the instruction files is one sync, this long after the last. */
const CHANGED_SYNC_MS = 2_000

/** The account's copy of the files for cloud Threads, as this Mac reaches it (`CloudAccount`). */
export interface GlobalInstructionsAccount {
  keep(home: AccountHome): Promise<AccountHomeAnswer>
  drop(): Promise<AccountHomeAnswer>
}

export interface CloudGlobalInstructionsDeps {
  /** Where this Mac keeps the person's word. */
  file: string
  /** The person's home folder, which every declared path is under. */
  home: string
  /** Each harness's instruction files and folders for every project (`HarnessConcepts.instructions.user`), `~/…`. */
  userPaths: () => readonly string[]
  /** The account's copy, while this Mac is signed in with the cloud; undefined otherwise. */
  account?: () => Promise<GlobalInstructionsAccount | undefined>
  /** The host's watch pool, which hears an edit to the files while they go (`watch`). */
  watch?: WatchBackend
  now?: () => number
}

/**
 * The person's own instruction files on cloud machines (`contracts/cloud-global-instructions.ts`): off until they say
 * so, once for every project. Read from the declared paths each time something goes, so a machine has them as they
 * stand; `@` imports of a file that goes go too, where they're under a harness's own folder.
 */
export class CloudGlobalInstructions {
  readonly #deps: CloudGlobalInstructionsDeps
  /** One sync at a time; one asked for while another runs goes once it's done, as one. */
  #syncing: Promise<void> | undefined
  #again: string | undefined
  #watching: Promise<WatchSubscription[]> | undefined
  #changed: NodeJS.Timeout | undefined

  constructor(deps: CloudGlobalInstructionsDeps) {
    this.#deps = deps
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  async #state(): Promise<State | undefined> {
    const text = await readFile(this.#deps.file, "utf8").catch(() => undefined)
    if (text === undefined) return undefined
    try {
      return StateSchema.parse(JSON.parse(text))
    } catch {
      return undefined
    }
  }

  async #save(state: State): Promise<void> {
    await mkdir(dirname(this.#deps.file), { recursive: true })
    const beside = `${this.#deps.file}.${process.pid}`
    await writeFile(beside, `${JSON.stringify(state)}\n`, { mode: 0o600 })
    await rename(beside, this.#deps.file)
  }

  async view(): Promise<GlobalInstructionsView> {
    const [read, state] = await Promise.all([this.#read(), this.#state()])
    return {
      decision: state?.decision ?? "unasked",
      files: read.files.map(({ path, text }) => ({ path, bytes: Buffer.byteLength(text) })),
      staying: read.staying,
      account: state?.dropping ? { kept: null, removing: true } : { kept: state?.decision === "allowed" && state.sent ? { at: state.sent.at, files: state.sent.files } : null },
    }
  }

  /**
   * The person's word. Turned on, the account is given the files now and kept up to date while they go; turned off,
   * the account's copy is deleted now, and the view says once it's confirmed (or that it's still to be, which the next
   * sync tries again).
   */
  async decide(allowed: boolean): Promise<GlobalInstructionsView> {
    const held = await this.#state()
    await this.#save({ decision: allowed ? "allowed" : "declined", decidedAt: this.#now(), ...(allowed ? held?.sent && { sent: held.sent } : (held?.sent || held?.dropping) && { dropping: true as const }) })
    hostLog("cloud", "instruction files for cloud machines", { decision: allowed ? "allowed" : "declined" })
    await this.sync(allowed ? "turned on" : "turned off")
    if (allowed) this.#watch()
    else this.#unwatch()
    return this.view()
  }

  /** What goes with a move or a cloud Fin now: nothing unless the person said so. The account's copy is brought up to date beside it. */
  async carried(): Promise<GlobalInstructionFile[] | undefined> {
    if ((await this.#state())?.decision !== "allowed") return undefined
    void this.sync("a Thread goes to the cloud")
    const { files } = await this.#read()
    return files.length ? files : undefined
  }

  /**
   * Brings the account's copy in line with the person's word and the files as they stand: the set sent only when its
   * digest differs from the last the account confirmed, deleted when they're off or none is left. Never throws: a sync
   * that can't reach the account is logged, and the next one tries again.
   */
  sync(why: string): Promise<void> {
    if (this.#syncing) {
      this.#again = why
      return this.#syncing
    }
    const run = this.#sync(why)
      .catch((error: Error) => hostWarn("cloud", "the account's copy of the instruction files wasn't brought up to date", { why, error: error.message }))
      .finally(() => {
        this.#syncing = undefined
        const again = this.#again
        this.#again = undefined
        if (again) void this.sync(again)
      })
    this.#syncing = run
    return run
  }

  async #sync(why: string): Promise<void> {
    const state = await this.#state()
    if (!state) return
    const account = await this.#deps.account?.()
    if (!account) return
    const files = state.decision === "allowed" ? (await this.#read()).files : []
    if (!files.length) {
      if (!state.sent && !state.dropping) return
      const answer = await account.drop()
      if (answer.kept !== null) throw new Error("the account still keeps them")
      await this.#save({ decision: state.decision, decidedAt: state.decidedAt })
      hostLog("cloud", "the account no longer keeps the instruction files", { why })
      return
    }
    const sha256 = await homeDigest(files)
    if (state.sent?.sha256 === sha256) return
    const at = this.#now()
    const answer = await account.keep({ files, at, sha256 })
    if (answer.kept?.sha256 !== sha256) throw new Error("the account didn't confirm the set it was sent")
    await this.#save({ ...state, sent: { sha256, at, files: files.length } })
    hostLog("cloud", "the account keeps the instruction files", { why, files: files.length })
  }

  /** While the files go, an edit to one is heard through the host's watch pool and synced a moment later. */
  start(): void {
    void this.#state().then((state) => {
      if (state?.decision === "allowed") this.#watch()
      if (state?.dropping || state?.decision === "allowed") void this.sync("the host started")
    })
  }

  #watch(): void {
    const backend = this.#deps.watch
    if (!backend || this.#watching) return
    const home = this.#deps.home
    const declared = this.#deps.userPaths().filter((path) => path.startsWith("~/")).map((path) => path.slice(2))
    const heard = (path: string): boolean => {
      const inside = relative(home, path)
      return declared.some((each) => inside === each || inside.startsWith(`${each}/`))
    }
    const listener = {
      events: (events: ReadonlyArray<{ path: string }>) => {
        if (events.some((event) => heard(event.path))) this.#soon()
      },
      dropped: () => this.#soon(),
      gone: () => undefined,
      muted: () => undefined,
    }
    // Each folder a declared file is in, its other folders left out (a harness keeps its sessions beside its rules), and
    // each declared folder that isn't inside one of those.
    this.#watching = (async () => {
      const roots = new Map<string, string[]>()
      for (const path of declared) {
        const info = await lstat(join(home, path)).catch(() => undefined)
        const folder = info?.isDirectory() ? path : dirname(path)
        if (!roots.has(folder)) roots.set(folder, [])
      }
      for (const folder of roots.keys()) {
        const entries = await readdir(join(home, folder), { withFileTypes: true }).catch(() => [])
        const keep = (name: string) => declared.some((each) => each === `${folder}/${name}` || each.startsWith(`${folder}/${name}/`) || `${folder}/${name}`.startsWith(`${each}/`))
        roots.set(folder, entries.filter((entry) => entry.isDirectory() && !keep(entry.name)).map((entry) => join(home, folder, entry.name)))
      }
      // A declared folder inside another watched folder is heard there: that one never leaves it out.
      const watched = [...roots.entries()].filter(([folder]) => ![...roots.keys()].some((other) => folder.startsWith(`${other}/`)))
      const subscriptions = await Promise.all(watched.map(([folder, ignore]) => backend(join(home, folder), ignore, listener).catch(() => undefined)))
      return subscriptions.filter((each) => each !== undefined)
    })()
  }

  #unwatch(): void {
    clearTimeout(this.#changed)
    const watching = this.#watching
    this.#watching = undefined
    void watching?.then((subscriptions) => Promise.all(subscriptions.map((each) => each.unsubscribe().catch(() => undefined))))
  }

  #soon(): void {
    clearTimeout(this.#changed)
    this.#changed = setTimeout(() => void this.sync("an instruction file changed"), CHANGED_SYNC_MS)
    this.#changed.unref?.()
  }

  async #read(): Promise<{ files: GlobalInstructionFile[]; staying: GlobalInstructionsView["staying"] }> {
    const home = this.#deps.home
    const files: GlobalInstructionFile[] = []
    const staying: GlobalInstructionsView["staying"] = []
    const seen = new Set<string>()
    let total = 0
    const stay = (path: string, why: GlobalInstructionStays): void => {
      staying.push({ path, why })
    }
    const take = async (path: string, hops: number): Promise<void> => {
      if (seen.has(path) || !globalInstructionPath(path)) return
      seen.add(path)
      const at = join(home, path)
      const info = await lstat(at).catch(() => undefined)
      if (!info) return
      if (info.isSymbolicLink()) return stay(path, "link")
      if (!info.isFile()) return
      if (info.size > GLOBAL_INSTRUCTION_FILE_BYTES || total + info.size > GLOBAL_INSTRUCTION_BYTES) return stay(path, "too-large")
      if (files.length >= GLOBAL_INSTRUCTION_FILES) return stay(path, "too-many")
      const text = await readFile(at, "utf8").catch(() => undefined)
      if (text === undefined) return stay(path, "unreadable")
      if (looksSecret(text)) return stay(path, "secret")
      files.push({ path, text })
      total += info.size
      if (hops >= IMPORT_HOPS) return
      for (const imported of importsOf(text, dirname(at), home)) await take(imported, hops + 1)
    }
    for (const declared of this.#deps.userPaths()) {
      if (!declared.startsWith("~/")) continue
      const path = declared.slice(2)
      const info = await lstat(join(home, path)).catch(() => undefined)
      if (info?.isDirectory()) {
        const entries = await readdir(join(home, path), { recursive: true }).catch((): string[] => [])
        for (const entry of entries.sort()) await take(`${path}/${entry}`, 0)
      } else await take(path, 0)
    }
    return { files, staying }
  }
}

/** The files a text imports with `@path`, relative to the home folder; only those inside it. */
function importsOf(text: string, from: string, home: string): string[] {
  const outside = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "")
  return [...outside.matchAll(IMPORT)].flatMap((match) => {
    const target = match[1]!
    const at = target.startsWith("~/") ? join(home, target.slice(2)) : join(from, target)
    const path = relative(home, at)
    return path.startsWith("..") ? [] : [path]
  })
}

/**
 * A move's or a cloud Fin's instruction files where they land: each written at its path under this machine's home,
 * where it differs. A path no harness's own folder holds is never written; one that can't be is said, never failing
 * what brought it.
 */
export async function placeGlobalInstructions(home: string, files: readonly GlobalInstructionFile[]): Promise<{ placed: string[]; failed: string[] }> {
  const placed: string[] = []
  const failed: string[] = []
  for (const { path, text } of files) {
    const at = join(home, path)
    if (!globalInstructionPath(path) || relative(home, at) !== path || Buffer.byteLength(text) > GLOBAL_INSTRUCTION_FILE_BYTES) continue
    try {
      if ((await readFile(at, "utf8").catch(() => undefined)) !== text) await writeCarried(at, "file", Buffer.from(text))
      placed.push(path)
    } catch {
      failed.push(path)
    }
  }
  if (placed.length || failed.length) hostLog("cloud", "the person's instruction files came", { placed: placed.length, ...failed.length && { failed: failed.join(", ") } })
  return { placed, failed }
}

export function declareGlobalInstructionsMethods(methods: MethodTable, instructions: CloudGlobalInstructions | undefined) {
  const unavailable = () => Promise.reject(new Error("This Mako doesn't send instruction files to cloud machines."))
  methods.handle("mako:cloud-global-instructions", (): Promise<GlobalInstructionsView> => instructions?.view() ?? unavailable())
  methods.handle("mako:cloud-global-instructions-decide", (allowed: boolean): Promise<GlobalInstructionsView> => instructions?.decide(allowed) ?? unavailable())
}
