import { lstat, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { z } from "zod"
import { hostLog } from "../base/host-log.js"
import type { MethodTable } from "../base/methods.js"
import {
  GLOBAL_INSTRUCTION_BYTES, GLOBAL_INSTRUCTION_FILE_BYTES, GLOBAL_INSTRUCTION_FILES, globalInstructionPath, looksSecret,
  type GlobalInstructionFile, type GlobalInstructionStays, type GlobalInstructionsDecision, type GlobalInstructionsView,
} from "../contracts/cloud-global-instructions.js"
import { writeCarried } from "./move-carry.js"

/** How deep `@` imports are followed from an instruction file, as Claude Code follows them. */
const IMPORT_HOPS = 4
/** An `@path` import on a line of its own or among words, as Claude Code reads one: outside code spans, a relative or home path. */
const IMPORT = /(?:^|\s)@((?:~\/|\.{1,2}\/|[A-Za-z0-9_])[^\s`]*\.(?:md|mdc))/g

const StateSchema = z.object({ decision: z.enum(["allowed", "declined"]), decidedAt: z.number() })

export interface CloudGlobalInstructionsDeps {
  /** Where this Mac keeps the person's word. */
  file: string
  /** The person's home folder, which every declared path is under. */
  home: string
  /** Each harness's instruction files and folders for every project (`HarnessConcepts.instructions.user`), `~/…`. */
  userPaths: () => readonly string[]
}

/**
 * The person's own instruction files on cloud machines (`contracts/cloud-global-instructions.ts`): off until they say
 * so, once for every project. Read from the declared paths each time something goes, so a machine has them as they
 * stand; `@` imports of a file that goes go too, where they're under a harness's own folder.
 */
export class CloudGlobalInstructions {
  readonly #deps: CloudGlobalInstructionsDeps

  constructor(deps: CloudGlobalInstructionsDeps) {
    this.#deps = deps
  }

  async #decision(): Promise<GlobalInstructionsDecision> {
    const text = await readFile(this.#deps.file, "utf8").catch(() => undefined)
    if (text === undefined) return "unasked"
    try {
      return StateSchema.parse(JSON.parse(text)).decision
    } catch {
      return "unasked"
    }
  }

  async view(): Promise<GlobalInstructionsView> {
    const read = await this.#read()
    return { decision: await this.#decision(), files: read.files.map(({ path, text }) => ({ path, bytes: Buffer.byteLength(text) })), staying: read.staying }
  }

  async decide(allowed: boolean): Promise<GlobalInstructionsView> {
    await mkdir(dirname(this.#deps.file), { recursive: true })
    const beside = `${this.#deps.file}.${process.pid}`
    await writeFile(beside, `${JSON.stringify({ decision: allowed ? "allowed" : "declined", decidedAt: Date.now() })}\n`, { mode: 0o600 })
    await rename(beside, this.#deps.file)
    hostLog("cloud", "instruction files for cloud machines", { decision: allowed ? "allowed" : "declined" })
    return this.view()
  }

  /** What goes with a move or a cloud Fin now: nothing unless the person said so. */
  async carried(): Promise<GlobalInstructionFile[] | undefined> {
    if ((await this.#decision()) !== "allowed") return undefined
    const { files } = await this.#read()
    return files.length ? files : undefined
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
