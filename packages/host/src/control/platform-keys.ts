import { createHash } from "node:crypto"

/**
 * Mako's cloud's platform keys, pinned in this build: what a cloud runner's certificate must be signed by for a device
 * to take its calls (`@mako/protocol/device-trust`). Public keys only, P-256 SPKI, base64url, by the cloud they sign
 * for: the SHA-256 (hex) of its origin, so this file names no cloud but the ones it can be checked against. More than
 * one key for a cloud is a rotation: either is taken. A cloud this build pins none for can't have its runners checked:
 * a device in `enforce` refuses their calls (`platform-unpinned`), and in `observe` writes each down.
 *
 * A development host (a checkout's, never a packaged app's) also takes `MAKO_PLATFORM_KEYS`, `<origin>=<key>,…`, for a
 * cloud of one's own.
 */
const PINNED = {
  // Staging (made 2026-12-02).
  "4e0387547c9fd5f8998991fedd59accadb5ebc0b27db6fd81c43b87c9e24df96": ["MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE9d_6F4u_UnKgaLaRXbZinvCrGMayB7U0uYvAGFHce2Rsb1NY_sDQgO8DMJLPfoyE8j561NsA5fGkirg1KZ4yKA"],
  // Production (made 2026-12-02).
  "ac456a6c92e533af3c77c000984df56038a996084b5a61b15b4ec446e8e8f45d": ["MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEIgdORA_232eJlGLQvss712ff2jsQzFIJM_QFWfkdeuPPvHZo5lx2runvv5f_IvLDje9bV5wLjU-JaxEiTFWvpQ"],
} satisfies Record<string, readonly string[]>

export function originPin(env: string): string {
  return createHash("sha256").update(env).digest("hex")
}

export function pinnedPlatformKeys(env: string, development: boolean): readonly string[] {
  const own = !development ? [] : (process.env.MAKO_PLATFORM_KEYS ?? "").split(",").map((each) => each.trim().split("=")).filter(([origin, key]) => origin === env && key).map(([, key]) => key!)
  const pin = originPin(env)
  return [...(Object.entries(PINNED).find(([each]) => each === pin)?.[1] ?? []), ...own]
}
