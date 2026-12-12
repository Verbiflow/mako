import { KeptResults } from "./kept-results"

/** A piece of a highlighted line: its words and the colour they're drawn in. */
export interface CodeToken {
  content: string
  color?: string
}
export type CodeLines = CodeToken[][]
export type HighlightReply = { ok: true; lines: CodeLines } | { ok: false }

/** What tokenizes: a worker in the window, and whatever a test gives. */
export type Tokenizer = (source: string, language: string) => Promise<CodeLines | null>

const SEPARATOR = "\u0000"
/** About what a long session's code blocks come to; a block's tokens are several times its source. */
const KEPT = { entries: 300, weight: 1_500_000 }

/**
 * The transcript's highlighted code blocks, by language and source. Tokenized in a worker, never on the page: a
 * block's grammar ran in the click that showed it, and every visible block of an answer in the tick it settled.
 * Kept, so a block that mounts again (a Thread opened again, a turn scrolled back to) draws its colours in its first
 * render, with no plain frame before them. One block's result is handed over per frame (`frame`), so an answer with a
 * dozen blocks colours them over a dozen frames, not in one.
 */
export class HighlightCache {
  private readonly kept: KeptResults<CodeLines>
  private readonly landing: (() => void)[] = []
  private landingSoon = false
  private readonly frame: (run: () => void) => void

  constructor(tokenize: Tokenizer, frame: (run: () => void) => void = nextFrame, limits = KEPT) {
    this.frame = frame
    this.kept = new KeptResults<CodeLines>((key) => {
      const cut = key.indexOf(SEPARATOR)
      return tokenize(key.slice(cut + 1), key.slice(0, cut))
    }, limits)
  }

  /** The block's lines if they're kept: read while rendering, so a block mounting again never draws plain first. */
  get(source: string, language: string): CodeLines | undefined {
    return this.kept.get(language + SEPARATOR + source)
  }

  /** A fence that finished here already has its tokens. Only its final source belongs in the cache. */
  remember(source: string, language: string, lines: CodeLines): void {
    this.kept.keep(language + SEPARATOR + source, lines)
  }

  /** The block's lines, tokenized once however many blocks ask, and handed over a frame apart from any other's. */
  want(source: string, language: string): Promise<CodeLines | null> {
    const key = language + SEPARATOR + source
    const kept = this.kept.get(key)
    if (kept) return Promise.resolve(kept)
    return this.kept.want(key).then((lines) => new Promise<CodeLines | null>((resolve) => {
      this.landing.push(() => resolve(lines))
      this.land()
    }))
  }

  private land(): void {
    if (this.landingSoon) return
    this.landingSoon = true
    this.frame(() => {
      this.landingSoon = false
      this.landing.shift()?.()
      if (this.landing.length) this.land()
    })
  }
}

function nextFrame(run: () => void): void {
  if (globalThis.requestAnimationFrame) globalThis.requestAnimationFrame(run)
  else setTimeout(run, 0)
}

let worker: Worker | null = null
let unavailable = false

/** One channel per block. Closing it also releases the grammar stack when a block disappears or changes. */
function connect(language: string) {
  if (!globalThis.Worker || unavailable) return
  const { port1: port, port2 } = new MessageChannel()
  try {
    worker ??= new Worker(new URL("./highlight-code.worker.ts", import.meta.url), { type: "module" })
    worker.postMessage(language, [port2])
  } catch (error) {
    console.error("Highlight worker could not start:", error)
    unavailable = true
    port.close()
    return
  }
  const instance = worker
  let pending: ((lines: CodeLines | null) => void) | undefined
  let timeout: ReturnType<typeof setTimeout>
  function finish(lines: CodeLines | null) {
    clearTimeout(timeout)
    pending?.(lines)
    pending = undefined
  }
  function close() {
    instance.removeEventListener("error", failed)
    port.postMessage(null)
    port.close()
    finish(null)
  }
  function failed() {
    unavailable = true
    instance.terminate()
    close()
  }
  instance.addEventListener("error", failed)
  port.onmessageerror = failed
  port.onmessage = ({ data }: MessageEvent<HighlightReply>) => finish(data.ok ? data.lines : null)
  return {
    close,
    read(source: string) {
      if (unavailable) return Promise.resolve(null)
      return new Promise<CodeLines | null>((resolve) => {
        pending = resolve
        // A grammar can take seconds to load the first time.
        timeout = setTimeout(failed, 30_000)
        port.postMessage(source)
      })
    },
  }
}

async function inWorker(source: string, language: string): Promise<CodeLines | null> {
  const channel = connect(language)
  if (channel) {
    const lines = await channel.read(source)
    channel.close()
    if (!unavailable) return lines
  }
  // Only a settled block may fall back to tokenizing on the page.
  const { highlightCode } = await import("./highlight-code")
  return highlightCode(source, language)
}

/** The window's own: every code block of every transcript reads and fills this one. */
export const codeHighlights = new HighlightCache(inWorker)

/**
 * Keep one request in flight and only the newest target behind it. The client owns the finished lines and the
 * worker owns their end state. A reply still belongs to the block if more has arrived while the grammar loaded.
 */
export function streamHighlights(
  language: string,
  append: (lines: CodeLines, length: number) => void,
  open = connect,
  cache = codeHighlights
) {
  const lines: CodeLines = []
  let channel: ReturnType<typeof open>
  let wanted = ""
  let done = 0
  let busy = false
  let settled = false
  let stopped = false
  let failed = false
  let last: CodeLines[number] = []

  function stop() {
    stopped = true
    channel?.close()
    channel = undefined
  }

  async function pump() {
    if (stopped || busy) return
    if (failed) {
      if (settled) {
        busy = true
        const whole = await cache.want(wanted, language)
        if (!stopped && whole) append(whole.slice(lines.length), wanted.length - done)
        stop()
      }
      return
    }
    if (done < wanted.length) {
      channel ??= open(language)
      const suffix = wanted.slice(done)
      busy = true
      const batch = await channel?.read(suffix)
      busy = false
      if (stopped) return
      if (!batch) {
        failed = true
        channel?.close()
        channel = undefined
      } else {
        // Shiki returns a last empty line after a newline. It's the next batch's first line.
        if (suffix.endsWith("\n")) last = batch.pop() ?? []
        for (const line of batch) lines.push(line)
        done += suffix.length
        append(batch, suffix.length)
      }
      return pump()
    }
    if (settled) {
      if (wanted.endsWith("\n")) lines.push(last)
      cache.remember(wanted, language, lines)
      stop()
    }
  }

  return {
    stop,
    update(source: string, complete: boolean) {
      wanted = complete ? source : source.slice(0, source.lastIndexOf("\n") + 1)
      settled = complete
      void pump()
    },
  }
}
