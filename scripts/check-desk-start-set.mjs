import { build } from "vite"

/**
 * What the desk loads before it draws, in a production build of the renderer, the twin of check-host-start-set.mjs for
 * the window, as two sets:
 *
 * - the start set: every chunk `index.html` reaches by static imports, held to `START_BYTES`;
 * - before first paint: the start set and everything `main.tsx` awaits before its first render (`App.tsx` and
 *   `thread-app-host.ts`, imported dynamically), each followed through its static imports, held to `PAINT_BYTES`. The
 *   start set alone was 38% of it: App.tsx's own chunks, 1.9 MB, went unmeasured.
 *
 * The Office viewers (`@file-viewer/renderer-*`) load when a document opens (`office-document.tsx`), never at start.
 * With the file viewer plugin's `chunkStrategy: "renderer"` their groups took Vite's preload helper, and the desk's
 * start imported the PowerPoint viewer to reach it: about 330 KiB at every launch (#545, #919). A module of theirs in
 * what loads before the first paint fails here with the chain that brings it in, and so does either set past its
 * budget: a reviewed change to the number, never a side effect of an import.
 *
 * It builds the renderer in memory (`write: false`), about a minute.
 *
 * Lowered from 1,320,500 to the start set's 1,144,167 bytes and about 20 KB of room (2026-11-30): the Markdown parser
 * loads with the first anchored file link (`anchorLine`), the whole media type table in the shell's first idle moment
 * (`media-types.ts`; `file-preview.ts` carries only the types that say a preview), and the outbox reads a kept start's
 * arguments without every host call's schema (`message-outbox.ts`). The desk reads control's preview and video
 * contracts from `@mako/control-runtime/preview-contracts`: the whole of `/contracts` adds the browser's operations
 * (about 20 KB), which only control's own code reads. A limit's moves load with the views that offer them
 * (`limit-moves.ts`), not with the asks every Apex row reads (`fin-asks.ts`). Raised 1 KB on 2026-12-05 for the
 * `session-lost` failure kind, which every failure row and recovery card reads to name it and offer Continue with history.
 * Raised 1 KB more the same day for a conversation's suggested next prompt, which its state carries from the first
 * batch (`acp-state.ts`, `live-recovery.ts`).
 * Lowered the same day to 1,156,805 bytes and about 5 KB of room: the Appshot shortcut's default is the desk's
 * preference (`prefs.ts`), so its start reads none of the shortcut's clash rules or macOS's own shortcuts
 * (`macos-shortcuts.ts`), and a control preview's sizes (`control-preview-demand.ts`) load apart from its decoder.
 * Raised 100 bytes on 2026-12-06 for the window reading the desktop's folder chooser and source root beside the host's
 * boot (`bootMachine` in `desktop-boot.ts`), which the session's boot adoption needs before anything draws.
 * Lowered on 2026-12-07 to 1,120,062 bytes and about 1.3 KB of room: a copy with attachments builds Mako's clipboard
 * form where it's offered (`copyWithAttachments`, `prompt-copy.ts`), so the store's `copy` no longer brings the
 * attachment, draft and context code to the start, and the desk reads a compaction's recovery and a quiet switch from
 * `conversation-control-states.ts`, without the conversation control schemas only the host parses (about 9 KB, which
 * leave the first paint too).
 */
const START_BYTES = 1_121_400
/**
 * Set to what loads before the first paint, 2,812,031 bytes (42 chunks), and about 18 KB of room (2026-12-03), from
 * 3,044,965 when it was first measured. What the first paint never draws loads where it's used, or on idle once the
 * window has settled (`src/desk/pieces.ts`): the Automations pane with its editor and trigger fields, the command
 * palette, Open project, the Inbox, the accounts menu, the Apex dialog, an automation run's line, the update and quit sheet and `/review`'s choices,
 * an agent's ask cards and their words (`agent-asks-slot.tsx`, `agent-ask-cards.ts`, `agent-ask-words.ts`), a missing
 * folder's line with its words and ways back (`folder-notice-slot.ts`, `folder-recovery.ts`); the rail's sync
 * and cloud lines read Settings' code only when they have something to say (`rail-cloud-lines.tsx`). The Markdown
 * renderer stays: a window's start draws a transcript tens of milliseconds after its first paint, and held back it was
 * read in that gap every time and put the first transcript 67 ms later at a 4× slowed CPU (median of 24 reloads) for no
 * earlier paint. Raised 6 KB on 2026-12-05 for the Pull requests panel's issue rows (their Threads and Start a Thread),
 * which the panel draws as it opens; an issue's preview loads where it's used (`issueFactsCode`).
 * Raised 3 KB more on 2026-12-05 for the composer's suggested next prompt (`prompt-suggestion.ts`, the Tab key beside it),
 * which the first paint draws in a Thread whose last turn has one.
 * Raised 2 KB more the same day for Run on a transcript's shell blocks: which blocks get it (`shell-blocks.ts`) and its
 * closed fences (`remarkClosedFences`) draw with the transcript; what it does on the click loads then (`terminal-run.ts`).
 * Raised 1 KB more the same day for a message waiting for its Thread's folder: the queued row's and failure row's words
 * and the check that one waits draw with the composer; the line above it and its ways back load once one does
 * (`folder-notice-slot.ts`).
 * Raised 1 KB more the same day for drawing on a picture before it's sent: Draw in its tile's preview and the way a
 * drawn picture takes its attachment's place draw with the composer; the editor loads when it opens (`image-markup-slot.tsx`).
 * Lowered the same day from 2,842,570 to 2,776,620 bytes and about 11 KB of room, past the day's 13 KB of
 * raises: the Pull requests page and the panel's list with their rows, an issue's Threads and the preview
 * (`pulls-code.ts`; the panel's tab reading, its controls and its watch of the board stay), Search (`search-pane.tsx`),
 * the context meter's popover (`usage-details.tsx`), Undo's dialog (`turn-undo-code.ts`), the element chooser and the
 * Workspace menu's branch search load where they're used, or on idle once the window has settled.
 * Raised 3 KB on 2026-12-06 for a new Thread on another device: the chip's choice of that device's harnesses and this
 * Mac's install, sign-in and version lines keeping quiet for it draw with the composer; the device's chip, its line,
 * the send's check and the start's loadout load with the cloud start's line (`cloudStartCode`,
 * `start-elsewhere-code.ts`), whose shared pieces the build then groups into fewer, larger chunks before the first paint.
 * Raised 200 bytes the same day: a cloud agent's ask to go to another device draws on the composer's card (its line,
 * words and the device its allow sends the return to, `agent-asks.ts`, `agent-ask-words.ts`).
 * Raised 1 KB more that day for each quiet device's reason: the account's device list reads its link's `why` as it
 * loads, and the place words that say it ("Asleep since", "Off since") are the ones Settings' devices use.
 * Raised 1.3 KB more that day for a move another device refused for a harness it lacks: the notice's Install on that
 * device and its wait draw with the composer (`cloud-moves.ts`); reading the device's harnesses and the install load
 * with the start-elsewhere code (`deviceMoveFix`, `installForMove`).
 * Raised 1.6 KB the same day for Wake (docs/device-wake.md): the composer's notice over a Thread whose device is asleep
 * draws its Wake and "Waking Studio…" in the first paint (`useWake`, `@/lib/wake-state`); the rest of Wake, its plan,
 * its driver and its button, loads after it as a piece of its own (`deskWakeCode`), and the build regroups the account
 * state that piece shares into chunks of their own.
 * Raised 900 bytes more for an open Thread another device runs: its chip is now the button that opens where it can
 * move (`DeviceRunPlace`); the list it opens is a piece of its own (`threadMovePlacesCode`), and the place rows'
 * fixes it shares with Wake's piece regroup again.
 * Raised 1 KB on 2026-12-06 for the composer's chips: an edit against a chip keeps a space between its token and
 * the words beside it (`editDraftView`), so the chip isn't lost, and the composer can't draw without it.
 * Raised 200 bytes on 2026-12-06 for the animation gate's rest in an unattended window (`visible-animation.ts`): a
 * covered desk with a Fin working drew every frame, 12–15% of a core in the GPU process, and the gate pauses the first
 * paint's marks too. The shimmer's clock that came with it loads after the first label sweeps (`motion-steps.ts`).
 * Raised 200 bytes on 2026-12-06 for the window reading the desktop's folder chooser and source root beside the host's
 * boot (`bootMachine`): Electron's main no longer decodes and encodes the boot to set them, and the first paint can't
 * offer Open project without them.
 */
const PAINT_BYTES = 2_797_400
const LAZY = /[\\/]@file-viewer[\\/]renderer-/
/** What `main.tsx` awaits before it renders, besides its imports: the bridge's live store and the window itself. */
const AWAITED = /[\\/]src[\\/](App\.tsx|state[\\/]thread-app-host\.ts)$/

/** The modules main.tsx imports dynamically, read from the module graph as the build ends. */
let awaitedIds = []
const awaitedImports = {
  name: "mako-desk-awaited-imports",
  generateBundle() {
    const main = [...this.getModuleIds()].find((id) => /[\\/]src[\\/]main\.tsx$/.test(id))
    awaitedIds = main ? (this.getModuleInfo(main)?.dynamicallyImportedIds ?? []).filter((id) => AWAITED.test(id)) : []
  },
}

const result = await build({ logLevel: "error", plugins: [awaitedImports], build: { write: false, reportCompressedSize: false } })
const outputs = (Array.isArray(result) ? result : [result]).flatMap((each) => each.output)
const chunks = new Map(outputs.filter((item) => item.type === "chunk").map((chunk) => [chunk.fileName, chunk]))
const entries = [...chunks.values()].filter((chunk) => chunk.isEntry && chunk.facadeModuleId?.endsWith("index.html"))
if (!entries.length) throw new Error("The renderer build has no index.html entry")
const awaited = awaitedIds.map((id) => [...chunks.values()].find((chunk) => chunk.moduleIds.includes(id)))
if (awaitedIds.length !== 2 || awaited.some((chunk) => !chunk))
  throw new Error(`main.tsx no longer awaits App.tsx and thread-app-host.ts as chunks of their own (found ${awaitedIds.length}): update AWAITED in scripts/check-desk-start-set.mjs to what it waits for before its first render`)

/** Each chunk reached from `roots` by static imports, with the chunk that imported it. */
function reach(roots) {
  const parent = new Map(roots.map((chunk) => [chunk.fileName, undefined]))
  const queue = roots.map((chunk) => chunk.fileName)
  while (queue.length) {
    const file = queue.shift()
    for (const next of chunks.get(file)?.imports ?? [])
      if (!parent.has(next)) {
        parent.set(next, file)
        queue.push(next)
      }
  }
  return parent
}
const start = reach(entries)
const paint = reach([...entries, ...awaited])
const chain = (file) => {
  const files = []
  for (let at = file; at; at = paint.get(at)) files.unshift(at)
  return files.join(" → ")
}
const bytesOf = (set) => [...set.keys()].reduce((total, file) => total + Buffer.byteLength(chunks.get(file)?.code ?? ""), 0)

let failed = false
for (const file of paint.keys()) {
  const lazy = chunks.get(file)?.moduleIds.filter((id) => LAZY.test(id)) ?? []
  if (lazy.length) {
    failed = true
    console.error(`An Office viewer loads before the desk's first paint: ${file} holds ${lazy.length} of its modules (${lazy[0].replace(/^.*node_modules[\\/]/, "")}…), through ${chain(file)}. Load it where it's used, as office-document.tsx does, and keep vite.config.ts's file viewer chunkStrategy at "none".`)
  }
}
const startBytes = bytesOf(start)
const paintBytes = bytesOf(paint)
if (startBytes > START_BYTES) {
  failed = true
  console.error(`The desk's start set is ${startBytes.toLocaleString("en-US")} bytes, past its ${START_BYTES.toLocaleString("en-US")}. Find what joined it (a static import of something only some views need), or raise START_BYTES in scripts/check-desk-start-set.mjs if the window can't draw without it.`)
}
if (paintBytes > PAINT_BYTES) {
  failed = true
  const largest = [...paint.keys()].filter((file) => !start.has(file)).map((file) => [file, Buffer.byteLength(chunks.get(file).code)]).sort((a, b) => b[1] - a[1]).slice(0, 5)
  console.error(`What the desk loads before its first paint is ${paintBytes.toLocaleString("en-US")} bytes, past its ${PAINT_BYTES.toLocaleString("en-US")}. Find what joined App.tsx's static imports (a view, dialog or menu the first paint doesn't draw: load it where it's used, as the pieces in src/desk/pieces.ts do), or raise PAINT_BYTES in scripts/check-desk-start-set.mjs if the first paint can't draw without it. Its largest chunks past the start set: ${largest.map(([file, bytes]) => `${file} ${bytes.toLocaleString("en-US")}`).join(", ")}.`)
}
if (failed) process.exit(1)
console.log(`desk start set: ${start.size} chunks, ${startBytes.toLocaleString("en-US")} bytes of ${START_BYTES.toLocaleString("en-US")}; before first paint: ${paint.size} chunks, ${paintBytes.toLocaleString("en-US")} bytes of ${PAINT_BYTES.toLocaleString("en-US")}; no Office viewer`)
