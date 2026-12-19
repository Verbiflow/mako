import assert from "node:assert/strict"

/**
 * Two desk windows sharing one `localStorage` record (`src/state/prefs.ts`), each its own copy of the module as each
 * window has: a window writes only the fields it changed, over the record as storage holds it, and takes every field
 * another window changed. A window whose storage event hasn't arrived yet (one opened a while, or slow to hear) never
 * writes its older copy of a field over a newer one it didn't touch.
 */

interface StorageEventLike {
  key: string
  oldValue: string | null
  newValue: string | null
}

const KEY = "mako.prefs.v2"
const saved = new Map<string, string>()
const windows: { listeners: ((event: StorageEventLike) => void)[]; held: StorageEventLike[]; hold: boolean }[] = []

Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const event = { key, oldValue: saved.get(key) ?? null, newValue: value }
      saved.set(key, value)
      // Every window hears it in a later task (the writer too, which changes nothing there); a held one only once let go.
      for (const each of windows) each.held.push(event)
    },
    removeItem: (key: string) => saved.delete(key),
  },
})

async function openWindow(name: string) {
  const listeners: ((event: StorageEventLike) => void)[] = []
  const held: StorageEventLike[] = []
  const window = { listeners, held, hold: false }
  windows.push(window)
  Object.assign(globalThis, {
    window: {
      mako: {},
      location: { search: "" },
      addEventListener: (type: string, listener: (event: StorageEventLike) => void) => { if (type === "storage") window.listeners.push(listener) },
      removeEventListener() {},
    },
  })
  // A window is its own JavaScript world: its own copy of the module and its store.
  const prefs: typeof import("../src/state/prefs") = await import(`../src/state/prefs.ts?window=${name}`)
  return { prefs, window }
}

/** Lets each window that isn't held hear what was written since it last heard. */
async function deliver() {
  await Promise.resolve()
  for (const window of windows) {
    if (window.hold) continue
    const events = window.held.splice(0)
    for (const event of events) for (const listener of window.listeners) listener(event)
  }
  await Promise.resolve()
}

const record = () => JSON.parse(saved.get(KEY) ?? "{}")

const a = await openWindow("a")
const b = await openWindow("b")
// Two windows editing different settings: neither loses the other's.
a.prefs.setPref("notifyDesktop", false)
await Promise.resolve()
b.prefs.setPref("diffStyle", "split")
await Promise.resolve()
await deliver()
assert.equal(record().notifyDesktop, false, "the first window's edit stands")
assert.equal(record().diffStyle, "split", "beside the second's")
assert.equal(b.prefs.prefsStore.get().notifyDesktop, false, "the second window shows the first's")
assert.equal(a.prefs.prefsStore.get().diffStyle, "split", "and the first the second's")

// Every field follows, not seven: a commit prompt, an editor, a panel's width.
a.prefs.setPref("commitPrompt", "Write it short")
a.prefs.setPref("externalEditor", "zed")
a.prefs.setPref("surfaceWidths", { changes: 420 })
await Promise.resolve()
await deliver()
assert.equal(b.prefs.prefsStore.get().commitPrompt, "Write it short")
assert.equal(b.prefs.prefsStore.get().externalEditor, "zed")
assert.deepEqual(b.prefs.prefsStore.get().surfaceWidths, { changes: 420 })

// A stale window, which hasn't heard the newer value yet, can't write its older copy over it.
b.window.hold = true
a.prefs.setPref("wrapDiff", true)
await Promise.resolve()
await deliver()
assert.equal(b.prefs.prefsStore.get().wrapDiff, false, "the second window hasn't heard yet")
b.prefs.setPref("railWidth", 300)
await Promise.resolve()
assert.equal(record().wrapDiff, true, "its save of something else leaves the newer value")
assert.equal(record().railWidth, 300)
b.window.hold = false
await deliver()
assert.equal(b.prefs.prefsStore.get().wrapDiff, true, "and it shows it once it hears")
assert.equal(a.prefs.prefsStore.get().railWidth, 300)

// Clearing an optional field in one window clears it in the other.
a.prefs.setPref("commitPrompt", undefined)
await Promise.resolve()
await deliver()
assert.equal("commitPrompt" in record(), false)
assert.equal(b.prefs.prefsStore.get().commitPrompt, undefined)

// On the desktop, what follows the account is the host's: a window never writes it to the record.
a.prefs.setPref("theme", "light")
await Promise.resolve()
assert.notEqual(record().theme, "light", "the theme is the host's, not this record's")

console.log("Window preferences: each window writes only what it changed, hears every field the others change, and a stale one never writes over a newer value")
