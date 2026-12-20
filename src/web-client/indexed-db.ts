/**
 * A database this browser keeps something in, opened once, on its first use. A browser that refuses IndexedDB (a
 * private window) answers null, and the store that asked keeps nothing past the page, or keeps it in memory.
 */
export function databaseOpener(name: string, version: number, upgrade: (db: IDBDatabase) => void): () => Promise<IDBDatabase | null> {
  let opened: Promise<IDBDatabase | null> | undefined
  return () =>
    (opened ??= new Promise((resolve) => {
      if (!("indexedDB" in globalThis)) return resolve(null)
      const request = indexedDB.open(name, version)
      request.onupgradeneeded = () => upgrade(request.result)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    }))
}

/** A request's result once it has one. */
export function asked<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error("IndexedDB refused a read"))
  })
}

/** A write transaction once it has committed. */
export function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB refused a write"))
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB dropped a write"))
  })
}
