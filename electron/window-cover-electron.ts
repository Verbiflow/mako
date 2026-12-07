import type { BrowserWindow } from "electron"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { existsSync } from "node:fs"
import { createInterface } from "node:readline"

/**
 * Whether each desk window is wholly covered by other windows, for its moving marks to rest at once
 * (`visible-animation.ts`). Chromium turns a page hidden when macOS says its window is occluded, but macOS doesn't
 * say so of a window under another of the same size (an editor maximized over a maximized desk), and the desk drew its
 * marks at the display's rate behind it all day. The Mac helper (`mako-sleep-watch --covered`) reads where the windows
 * above it are, once a second, only while the window is shown without focus: a focused window is in front.
 *
 * A window hears `window-covered` as it loads, `covered: false`, which tells it the signal is there and the two-minute
 * stand-in for it can go; then each change. Where there's no helper (Windows, Linux, a checkout that hasn't built it),
 * it hears nothing and keeps the stand-in, and if the helper goes it hears `null` and takes the stand-in back.
 */
export class WindowCovers {
  #helper: ChildProcessWithoutNullStreams | undefined
  #gone = false
  /** Each tracked window by its number, with what it last heard. */
  readonly #windows = new Map<number, { window: BrowserWindow; covered: boolean; watched: boolean }>()

  private readonly options: {
    /** The helper's path, where it exists. */
    helper: string | undefined
    /** `null`: the signal is gone. */
    send: (window: BrowserWindow, covered: boolean | null) => void
    log?: (message: string) => void
  }

  constructor(options: WindowCovers["options"]) {
    this.options = options
  }

  /** Starts following `window`; its listeners go with it. */
  track(window: BrowserWindow): void {
    if (!this.options.helper || !existsSync(this.options.helper)) return
    // A window has its number once it's on screen: one not shown yet is followed from its first showing.
    const number = Number(window.getMediaSourceId().split(":")[1])
    if (!Number.isInteger(number) || number <= 0) {
      if (!window.isVisible()) window.once("show", () => this.track(window))
      return
    }
    const entry = { window, covered: false, watched: false }
    this.#windows.set(number, entry)
    const update = () => this.#update(number)
    window.on("focus", update)
    window.on("blur", update)
    window.on("show", update)
    window.on("hide", update)
    window.on("minimize", update)
    window.on("restore", update)
    // A reloaded page starts over: it hears where it stands again.
    const loaded = () => this.#say(entry, entry.covered, true)
    window.webContents.on("did-finish-load", loaded)
    window.once("closed", () => {
      this.#windows.delete(number)
      if (entry.watched) this.#write(`unwatch ${number}`)
    })
    loaded()
    update()
  }

  /** Watched while it shows without focus; otherwise not covered, as far as its page need know. */
  #update(number: number): void {
    const entry = this.#windows.get(number)
    if (!entry || entry.window.isDestroyed()) return
    const wanted = entry.window.isVisible() && !entry.window.isMinimized() && !entry.window.isFocused()
    if (wanted === entry.watched) return
    entry.watched = wanted
    if (wanted) this.#write(`watch ${number}`)
    else {
      this.#write(`unwatch ${number}`)
      this.#say(entry, false)
    }
  }

  #say(entry: { window: BrowserWindow; covered: boolean }, covered: boolean, always = false): void {
    if ((entry.covered === covered && !always) || this.#gone) return
    entry.covered = covered
    if (!entry.window.isDestroyed()) this.options.send(entry.window, covered)
  }

  #write(line: string): void {
    const helper = this.#start()
    if (helper?.stdin.writable) helper.stdin.write(`${line}\n`)
  }

  #start(): ChildProcessWithoutNullStreams | undefined {
    if (this.#helper || this.#gone || !this.options.helper) return this.#helper
    const helper = spawn(this.options.helper, ["--covered"], { stdio: ["pipe", "pipe", "pipe"] })
    this.#helper = helper
    helper.stdin.on("error", () => undefined)
    createInterface({ input: helper.stdout }).on("line", (line) => {
      const [word, number, covered] = line.split(" ")
      const entry = word === "covered" ? this.#windows.get(Number(number)) : undefined
      if (entry?.watched) this.#say(entry, covered === "1")
    })
    helper.once("exit", (code, signal) => {
      // Gone, it says nothing more: every window takes its stand-in back.
      this.options.log?.(`window cover helper exited code=${code} signal=${signal}`)
      this.#gone = true
      this.#helper = undefined
      for (const entry of this.#windows.values()) if (!entry.window.isDestroyed()) this.options.send(entry.window, null)
    })
    helper.once("error", (error) => this.options.log?.(`window cover helper failed: ${error.message}`))
    return helper
  }

  /** Lets the helper go: closing its input ends it. */
  dispose(): void {
    this.#helper?.stdin.end()
    this.#helper = undefined
    this.#gone = true
  }
}
