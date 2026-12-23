import { join, resolve } from "node:path"
import { handedKey, wrappedKey } from "./data-key.js"
import { heavy } from "./heavy-packages.js"
import { dataKeyPath, type HostEnvironment } from "./host-environment.js"
import { hostWarn } from "./host-log.js"
import { processKeychain } from "./keychain.js"
import { nodePlatform, onMac } from "./platform.js"
import { adoptingLegacy, aesSealer, fileKey, fileSecrets, legacyFiles, memorySecrets, type LegacyFiles, type SecretSealer, type SecretKey, type SecretKind, type Secrets, SecretLocked } from "./secrets.js"
import { chromiumSafeStorage, keychainReachable, type LegacySafeStorage } from "./secure-storage.js"
import { keychainWrappingKeys, type WrappingKeys } from "./wrapping-keys.js"
import { GrantedSecrets } from "./secret-grants.js"
import type { LocalBorrowing } from "./local-borrowing.js"

/** How long the host waits after it starts for the desktop's handover before reading the keychain itself. */
const HANDOVER_GRACE_MS = 5_000

interface HostSecretsInput {
  /** `HostEnvironment.userRoot`: the store is `<userRoot>/secrets`. */
  userRoot: string
  /**
   * This binary's wrapping keys (`keychainWrappingKeys`): what opens the data
   * key when no desktop hands it over. None off macOS, where a host keeps its
   * key in `keyFile`.
   */
  wrapping: WrappingKeys
  /**
   * LEGACY: the keychain item older builds' `safeStorage` used, read in this
   * process (`chromiumSafeStorage`) to open a data key the desktop hasn't moved
   * to AES-256-GCM yet, and each domain's older files. None off macOS.
   */
  safeStorage: LegacySafeStorage
  /** Each domain's older files; read as they are when a record is first asked for. */
  legacy: readonly LegacyFiles[]
  /** Until when (epoch ms) a read waits for the desktop's handover before asking `keychain`. */
  handoverUntil?: number
  /**
   * The data key's own file, for a machine no desktop runs on (`secretKeyFile`): used when `wrapping` can't answer,
   * and no handover is waited for.
   */
  keyFile?: string
}

/**
 * How the host gets its data key from the desktop app, which opens it from
 * its own keychain item without asking the person, on the host's private
 * socket (`/secret-key`).
 */
export interface SecretKeyHandover {
  /** This host holds no handed key. */
  wanted(): Promise<boolean>
  /** Refused unless it is this store's key. */
  offer(key: Buffer): Promise<void>
  /**
   * Calls `listener` when a key this host was handed goes stale (another process changed the store), so a desktop
   * waiting to be asked is asked at once. Returns its removal. A handover whose key never goes stale leaves it out.
   */
  onWanted?(listener: () => void): () => void
}

interface HostSecrets {
  deviceAnswers: SecretSealer
  secrets: Secrets
  handover: SecretKeyHandover
}

export { dataKeyPath }

/**
 * Where a host keeps its data key when no keychain and no desktop can give it one (`fileKey`): `MAKO_SECRET_KEY_FILE`,
 * else `<userRoot>/secrets/host-key` on a machine that isn't a Mac. None on a Mac, whose keychain or desktop gives the
 * key, nor on a cloud machine, whose agent delivers its secrets.
 */
export function secretKeyFile(userRoot: string, { env, cloudMachine }: { env: NodeJS.ProcessEnv; cloudMachine: boolean }): string | undefined {
  if (env.MAKO_SECRET_KEY_FILE) return resolve(env.MAKO_SECRET_KEY_FILE)
  return onMac() || cloudMachine ? undefined : join(userRoot, "secrets", "host-key")
}

/**
 * The secrets of every host this user runs: the installed app and
 * `npm run dev` read one Cursor key, and a host isolated in a temporary root
 * keeps its own. The data key is wrapped with AES-256-GCM under a 256-bit
 * key of each binary's own in the keychain (`data-key.ts`).
 *
 * The Helper often keeps its code identity through a local rebuild even
 * when the desktop changes. On attach it can use its own existing item.
 * First use, migration and recovery still go through the desktop.
 */
/**
 * Where the saved keys' borrowing state and lease log are kept: a folder of their own, beside the device's shared
 * `borrowing` folder they were kept in until the worktrees' carried files made a lend there cost tens of milliseconds.
 */
export function secretBorrowingFolder(userRoot: string): string {
  return join(userRoot, "secret-borrowing")
}

export function openHostSecrets({ userRoot, wrapping, safeStorage, legacy, handoverUntil = 0, keyFile }: HostSecretsInput): HostSecrets {
  const path = dataKeyPath(userRoot)
  const wrapped = wrappedKey(path, { wrapping, safeStorage, migrate: false })
  const handed = handedKey(path)
  const own = keyFile === undefined ? undefined : fileKey(keyFile)
  let received = false
  let startup: Promise<void> | undefined
  const openExisting = async () => {
    const key = await wrapped.openOwn()
    if (!key) return
    try {
      // The store may have rotated while the Keychain was answering. Validate
      // the current generation and wake waiting reads exactly as a handover does.
      await handed.offer(key)
      received = true
    } finally {
      key.fill(0)
    }
  }
  const resolve = async (create: boolean, id?: string): Promise<Buffer | null> => {
    const held = await handed.current({ id })
    if (held) return held
    if (received) {
      // Handed a key that went stale: the desktop was asked again the moment it did (`onWanted`). Wait for it once,
      // from then, not once per secret: past the grace every operation answers at once.
      await handed.arrival((handed.staleSince() ?? 0) + HANDOVER_GRACE_MS - Date.now())
      const again = await handed.current({ fresh: true })
      if (again) return again
      throw new SecretLocked("unavailable")
    }
    if (!(await wrapping.available())) return handed.key(create, id)
    await handed.arrival(handoverUntil - Date.now())
    return (await handed.current({ fresh: true })) ?? wrapped.key(create, id)
  }
  const key: SecretKey = own
    ? {
        available: async () => true,
        key: async (create, id) => ((await wrapping.available()) ? wrapped.key(create, id) : own.key(create, id)),
      }
    : {
        // Checked against the key file when it's used (`resolve`), not here too: every read asks both.
        available: async () => received || handed.holds() || (await wrapping.available()),
        key: resolve,
        refresh: () => {
          handed.refresh?.()
          wrapped.refresh?.()
        },
      }
  key.withLock = async <T>(work: () => Promise<T>, needsKey = true): Promise<T> => {
    if (!needsKey) return wrapped.withLock(work, false)
    if (own && !(await wrapping.available())) return work()
    for (;;) {
      // Never wait for a desktop handover, or the keychain, holding the lock the desktop needs to open/rotate its key.
      const result = await wrapped.guarded(work, await key.key(true))
      if (result.done) return result.value
      // The key changed under it: look again rather than trust a recent check.
      key.refresh?.()
    }
  }
  return {
    deviceAnswers: aesSealer(key, { identify: true }),
    secrets: new GrantedSecrets(adoptingLegacy(fileSecrets(join(userRoot, "secrets"), aesSealer(key)), {
      encryption: safeStorage,
      ...legacyFiles(legacy),
    }), secretBorrowingFolder(userRoot), {}, join(userRoot, "borrowing")),
    handover: {
      async wanted() {
        if (!own && !received) {
          // Share one attempt across windows. A locked or changed store still needs the desktop.
          startup ??= openExisting().catch(() => undefined)
          await startup
        }
        return !(await handed.held())
      },
      async offer(value) {
        await handed.offer(value)
        received = true
        // Behind the answer, so the desktop isn't kept waiting on this binary's keychain; on a copy, since the caller
        // clears its buffer once the offer is taken.
        if (!own) void wrapped.adopt(Buffer.from(value)).catch((error: Error) => hostWarn("secrets", "the handed data key couldn't be wrapped for this host", { reason: error.message }))
      },
      onWanted: (listener) => handed.onStale(listener),
    },
  }
}

/** What a domain keeps its secrets through. */
export interface DomainSecrets {
  readonly secrets: Secrets
  /** Where the domain's older builds kept its secrets; declared as it's built, before it reads them. */
  adoptLegacy(files: LegacyFiles): void
}

/** A host's secrets: every domain's, and the desktop's handover of the key that opens them. */
export interface HostSecretStore extends DomainSecrets {
  deviceAnswers?(): SecretSealer
  /** After host calls drain, release an opened broker without opening a secret store just to stop it. */
  close?(): Promise<void>
  readonly handover: SecretKeyHandover
  /** The broker the saved records stand as grants of (`GrantedSecrets`), seeded with every record saved before grants were kept. */
  borrowing(): Promise<LocalBorrowing | undefined>
  /** A saved record's version as its grant's leases name it (`GrantedSecrets.version`), never its value. */
  secretVersion(kind: SecretKind, name: string): Promise<string | undefined>
}

/**
 * The store a domain is handed, opened on its first call: every call is the opened store's own, its lending included,
 * so a Thread takes a value only under the device's grant (`GrantedSecrets.lend`) through it too.
 */
export function openedSecrets(open: () => Secrets): Secrets {
  return {
    durable: () => open().durable(),
    read: (kind, name) => open().read(kind, name),
    write: (kind, name, value, options) => open().write(kind, name, value, options),
    delete: (kind, name, condition) => open().delete(kind, name, condition),
    list: (kind) => open().list(kind),
    lend: (kind, name, borrower, why, correlationId) => {
      const secrets = open()
      return secrets.lend ? secrets.lend(kind, name, borrower, why, correlationId) : Promise.resolve({ refusal: { refused: "unavailable", reason: "error" } })
    },
    // Without it a closed grant's leases (`McpProxy.close`) stood live for their day on every real host.
    releaseLent: async (thread, correlationPrefix) => {
      await open().releaseLent?.(thread, correlationPrefix)
    },
  }
}

/**
 * This host's one store. It opens on its first read, not here: harnesses take
 * it as they are installed, before every domain has declared its older files.
 */
export function hostSecretStore({ userRoot, appName }: Pick<HostEnvironment, "userRoot" | "appName">, { keyFile }: { keyFile?: string | undefined } = {}): HostSecretStore {
  const legacy: LegacyFiles[] = []
  let opened: HostSecrets | undefined
  const host = () => (opened ??= openHostSecrets({
    userRoot,
    wrapping: hostWrappingKeys(appName),
    safeStorage: chromiumSafeStorage({ appName, keychain: processKeychain(() => heavy.keyring.load("keychain")) }),
    legacy,
    handoverUntil: performance.timeOrigin + HANDOVER_GRACE_MS,
    ...(keyFile !== undefined && { keyFile }),
  }))
  return {
    deviceAnswers: () => host().deviceAnswers,
    secrets: openedSecrets(() => host().secrets),
    handover: {
      wanted: () => host().handover.wanted(),
      offer: (key) => host().handover.offer(key),
      onWanted: (listener) => host().handover.onWanted?.(listener) ?? (() => false),
    },
    borrowing: async () => {
      const { secrets } = host()
      if (!(secrets instanceof GrantedSecrets)) return undefined
      await secrets.seed()
      return secrets.broker
    },
    secretVersion: async (kind, name) => {
      const { secrets } = host()
      return secrets instanceof GrantedSecrets ? secrets.version(kind, name) : undefined
    },
    close: async () => { if (opened?.secrets instanceof GrantedSecrets) await opened.secrets.close() },
    adoptLegacy: (files) => {
      legacy.push(files)
    },
  }
}

/**
 * A host's wrapping keys: in this binary's own items of the login keychain on
 * macOS, and none elsewhere, where a host keeps its data key in a file of its
 * own (`secretKeyFile`) or is handed one.
 */
export function hostWrappingKeys(appName: string, { platform = nodePlatform(), home }: { platform?: NodeJS.Platform; home?: string } = {}): WrappingKeys {
  return keychainWrappingKeys({
    appName,
    keychain: processKeychain(() => heavy.keyring.load("keychain"), { persistent: true }),
    reachable: async () => platform === "darwin" && keychainReachable(home),
  })
}

/** Secrets held in memory and lost with the process, for a fixture desk or a detached host. */
export function detachedSecrets(): DomainSecrets {
  return { secrets: memorySecrets({ durable: false }), adoptLegacy: () => {} }
}
