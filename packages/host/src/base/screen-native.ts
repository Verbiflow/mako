import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { networkInterfaces } from "node:os"
import { dirname, isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"
import { hostWarn } from "./host-log.js"

/**
 * mako-screen's Node addon (`native/screen/node`, `docs/screen-native.md`): a screen captured and encoded on the GPU,
 * sent sealed over UDP straight between the two devices, and the viewer's input sent back the same way. The host
 * loads it in-process; nothing else in Mako needs it.
 */

/** The other end of a view: its public key (hex) and where it may be reached ("host:port"). */
export interface NativePeer {
  key: string
  candidates: string[]
  width?: number
  height?: number
}

export interface NativeServerEvent {
  /** "ended": the viewer left or stopped answering. "input": its input couldn't be replayed. */
  kind: "ended" | "input"
  id: number
  why: string
}

/** One source of this device's screen, shared by every viewer that joins it. */
export interface NativeScreenServer {
  readonly key: string
  readonly viewers: number
  join(peer: NativePeer): { id: number; port: number }
  leave(id: number): void
  close(): void
}

export interface NativeFrame {
  /** H.264 units with 4-byte lengths, as WebCodecs takes them. */
  data: Uint8Array
  /** A key frame's `avcC` record. */
  description?: Uint8Array
  key: boolean
  id: number
  /** How long ago the device captured it, once the clocks are compared. */
  ageMs?: number
}

/** Another device's screen, as its encoded frames. */
export interface NativeScreenViewer {
  readonly key: string
  readonly port: number
  readonly size: { width: number; height: number } | null
  connect(peer: NativePeer): void
  input(events: readonly unknown[]): void
  keyFrame(): void
  resize(width: number, height: number): void
  close(): void
}

export interface NativeScreens {
  server(options: { source: string; fps: number; input: boolean }, events: (event: NativeServerEvent) => void): NativeScreenServer
  viewer(frames: (frame: NativeFrame) => void, ended: (why: string) => void): NativeScreenViewer
}

interface Addon {
  ScreenServer: new (options: { source: string; fps: number; input: boolean }, events: (event: NativeServerEvent) => void) => NativeScreenServer
  ScreenViewer: new (frames: (frame: NativeFrame) => void, ended: (why: string) => void) => NativeScreenViewer
}

/** The addon's file name: in a packaged app beside its executable, and in a checkout's build. */
export const NATIVE_SCREENS_ADDON = "mako-screen.node"

/**
 * Where the addon is: `MAKO_SCREEN_NATIVE` (the host sets it to a packaged app's, as it does the video helper's), else
 * a checkout's build (`scripts/build-screen-native.mjs`).
 */
export function nativeScreensPath(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const configured = env.MAKO_SCREEN_NATIVE
  if (configured) return isAbsolute(configured) && existsSync(configured) ? configured : undefined
  const checkout = join(dirname(fileURLToPath(import.meta.url)), "../../../../build", NATIVE_SCREENS_ADDON)
  return existsSync(checkout) ? checkout : undefined
}

/**
 * The addon, loaded on first use and then kept; none where it isn't built or won't load here, and screen views use
 * the helper's path.
 */
export function nativeScreensLoader(path: () => string | undefined = () => nativeScreensPath()): () => NativeScreens | undefined {
  let loaded: { screens: NativeScreens | undefined } | undefined
  return () => {
    if (loaded) return loaded.screens
    loaded = { screens: undefined }
    const found = path()
    if (!found) return undefined
    try {
      // SAFETY: the file is mako-screen's addon (`native/screen/node`), whose napi exports are these two classes.
      const addon = createRequire(import.meta.url)(found) as Addon
      loaded.screens = {
        server: (options, events) => new addon.ScreenServer(options, events),
        viewer: (frames, ended) => new addon.ScreenViewer(frames, ended),
      }
    } catch (error) {
      hostWarn("screen-native", "mako-screen didn't load; screen views use the video helper", { error: error instanceof Error ? error.message : String(error) })
    }
    return loaded.screens
  }
}

/** The most addresses one end offers. */
export const NATIVE_CANDIDATES = 8

/**
 * Where this device may be reached on `port`: each address of its own interfaces that another device could route to,
 * tailnet and LAN alike. Both ends send to all of the other's until one answers, so a firewall that lets replies in
 * lets the view through.
 */
export function nativeCandidates(port: number, interfaces = networkInterfaces()): string[] {
  const out: string[] = []
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.internal) continue
      // Link-local IPv6 needs a scope the other end can't know.
      if (address.family === "IPv6" && /^fe80:/i.test(address.address)) continue
      out.push(address.family === "IPv6" ? `[${address.address}]:${port}` : `${address.address}:${port}`)
    }
  }
  // IPv4 first: the routes devices share (a LAN, a tailnet) all carry it.
  return out.sort((a, b) => Number(a.startsWith("[")) - Number(b.startsWith("["))).slice(0, NATIVE_CANDIDATES)
}
