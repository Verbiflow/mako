import { heavy } from "@mako/host/base/heavy-packages"
import { processKeychain } from "@mako/host/base/keychain"
import { onLinux, onMac } from "@mako/host/base/platform"
import { keychainReachable, type LegacySafeStorage } from "@mako/host/base/secure-storage"
import { keychainWrappingKeys, type WrappingKeys } from "@mako/host/base/wrapping-keys"

/**
 * LEGACY, read only: Electron's `safeStorage`, which older builds wrapped the
 * data key with, read once to move the store to AES-256-GCM
 * (`data-key.ts`). Reached lazily so callers also load in a plain Node test.
 * A `basic_text` backend is not encryption and is refused. Under Node, or
 * Electron's Helper in Node mode, there is no `safeStorage`: nothing is
 * available, rather than a crash.
 */
export function electronSafeStorage(): LegacySafeStorage {
  // A packaged Helper in Node mode has no `electron` module at all.
  const electron: Promise<Partial<typeof import("electron")>> = import("electron").catch(() => ({}))
  return {
    async available() {
      if (!keychainReachable()) return false
      const { safeStorage } = await electron
      if (!safeStorage) return false
      if (onMac()) return safeStorage.isAsyncEncryptionAvailable()
      return (
        safeStorage.isEncryptionAvailable() &&
        (!onLinux() || safeStorage.getSelectedStorageBackend() !== "basic_text")
      )
    },
    async decrypt(value) {
      const { safeStorage } = await electron
      if (!safeStorage) throw new Error("Electron's safeStorage isn't in this process")
      return onMac() ? (await safeStorage.decryptStringAsync(value)).result : safeStorage.decryptString(value)
    },
  }
}

/**
 * The desktop's wrapping keys: its own item in the platform's keychain (the
 * macOS keychain, Windows' Credential Manager, Linux's Secret Service), made
 * by this process, so macOS reads it back without asking the person.
 * `appName` is `app.getName()`, the name the host's `HostEnvironment.appName`
 * reads from the same manifest.
 */
export function desktopWrappingKeys(appName: string): WrappingKeys {
  return keychainWrappingKeys({
    appName,
    keychain: processKeychain(() => heavy.keyring.load("keychain"), { persistent: true }),
    reachable: async () => keychainReachable(),
  })
}
