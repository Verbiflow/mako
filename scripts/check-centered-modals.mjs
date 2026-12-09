#!/usr/bin/env node
/**
 * No new centered modal. A dialog in the middle of the window that dims everything behind it is how a short choice
 * used to be asked ("Share this Thread", "Remove this worktree?", a name to save a plan under), and the person called it
 * an anti-pattern on 2026-12-09: a choice opened from a button opens at that button, as a popover, with the desk still
 * there (`AnchoredPopover` in `src/components/ui/anchored.tsx`; `docs/design-rules.md`, "A popover at its control").
 * A few things really take the whole window (a lightbox, the palette, Settings' page); they are listed here, each with
 * why.
 *
 * Flagged in `src/` (not `src/dev/`, whose fixture pages are no product surface):
 * - `@/components/ui/dialog` imported, the centered dialog;
 * - `Dialog` or `AlertDialog` taken from `radix-ui` (or `@radix-ui/react-dialog`, `-alert-dialog`), the same drawn by hand;
 * - a class with `fixed inset-0` and a background, a scrim drawn by hand;
 * - the web app's `<Sheet>` without an `anchor`, which on a wide screen is a dialog in the middle.
 *
 * An entry for a file that no longer opens one fails too, so the list only shrinks.
 *
 *   node scripts/check-centered-modals.mjs            check
 *   node scripts/check-centered-modals.mjs --test     also show it flags and passes what it means to
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

/** What may still take the middle of the window, and why. Add one only for what truly needs the whole window. */
export const ALLOWED = {
  // The primitive itself: the few below are drawn with it.
  "src/components/ui/dialog.tsx": "the centered dialog the files below use",
  "src/components/viewer/expanded-file-preview.tsx": "a lightbox: an image, a video or a page the size of the window",
  "src/components/composer/image-markup.tsx": "drawing on an image takes the window, and nothing else is done until Done or Cancel",
  "src/components/transcript/markdown.tsx": "Expand table: a table too wide for the transcript, shown at the window's size",
  "src/components/transcript/show-original-dialog.tsx": "a viewer of a record's raw entries, as large as the window allows",
  "src/components/palette/command-palette.tsx": "the palette: ⌘K over the whole desk, opened by a key with no control to open at",
  "src/components/palette/open-project-palette.tsx": "the project palette: ⌘O over the whole desk, opened by a key",
  "src/components/settings/settings-dialog.tsx": "Settings is a page the size of the window, not a box over the desk",
  "src/components/settings/application-dialog.tsx": "quitting or restarting Mako stops work across the whole Mac, and opens from ⌘Q or the menu bar",
  "src/components/onboarding/guide.tsx": "What is where: a map of the whole window, opened by a key",
  "src/web-client/preview.tsx": "a Thread's running app, a viewer the size of the window",
  // Still to move to a popover or into the page, as of 2026-12-09 (the inventory in docs/design-rules.md). Take one
  // off once it opens at its control; never add one.
  "src/components/apexes/apex-dialog.tsx": "to convert",
  "src/components/automations/automation-review.tsx": "to convert",
  "src/components/inspector/turn-undo.tsx": "to convert",
  "src/components/transcript/rewind-button.tsx": "to convert",
  "src/components/settings/add-connection.tsx": "to convert",
  "src/components/settings/connect-model.tsx": "to convert",
  "src/components/settings/devices-section.tsx": "to convert",
  "src/components/settings/usage-model-dialog.tsx": "to convert",
  "src/web-client/agents.tsx": "to convert",
  "src/web-client/app.tsx": "to convert",
  "src/web-client/devices.tsx": "to convert",
  "src/web-client/fins.tsx": "to convert",
  "src/web-client/install-card.tsx": "to convert",
  "src/web-client/new-apex.tsx": "to convert",
  "src/web-client/reply.tsx": "to convert",
  "src/web-client/new-thread.tsx": "to convert",
  "src/web-client/move-card.tsx": "to convert",
  "src/web-client/models-settings.tsx": "to convert",
  "src/web-client/steps.tsx": "to convert",
  "src/web-client/review-sheets.tsx": "to convert",
  "src/web-client/continue-cloud.tsx": "to convert",
}

const RULES = [
  { what: "imports the centered dialog (`@/components/ui/dialog`)", test: (source) => /from\s+["']@\/components\/ui\/dialog["']/.test(source) },
  { what: "draws a dialog from Radix", test: (source) => /\b(?:Dialog|AlertDialog)(?:\s+as\s+\w+)?\s*[,}][^;]*from\s+["']radix-ui["']/.test(source) || /from\s+["']@radix-ui\/react-(?:alert-)?dialog["']/.test(source) },
  { what: "draws a full-window scrim (`fixed inset-0` with a background)", test: (source) => /["'`][^"'`]*\bfixed inset-0\b[^"'`]*\bbg-[^"'`]*["'`]|["'`][^"'`]*\bbg-[^"'`]*\bfixed inset-0\b[^"'`]*["'`]/.test(source) },
  { what: "opens the web app's Sheet without an `anchor` (a dialog in the middle on a wide screen)", test: (source) => sheetTags(source).some((tag) => !/\banchor=/.test(tag)) },
]

/** Each `<Sheet …>` opening tag's attributes, up to the `>` outside any `{…}` (an arrow's `=>` isn't its end). */
function sheetTags(source) {
  return [...source.matchAll(/<Sheet\b/g)].map((match) => {
    let depth = 0
    for (let at = match.index + 6; at < source.length; at++) {
      const char = source[at]
      if (char === "{") depth++
      else if (char === "}") depth--
      else if (char === ">" && depth === 0) return source.slice(match.index + 6, at)
    }
    return source.slice(match.index + 6)
  })
}

/** What `source` does that this check refuses, as sentences. */
export function modalsIn(source) {
  return RULES.filter((rule) => rule.test(source)).map((rule) => rule.what)
}

function sources(folder) {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    if (statSync(path).isDirectory()) return name === "dev" && folder.endsWith("src") ? [] : sources(path)
    return /\.tsx?$/.test(name) ? [path] : []
  })
}

if (process.argv.includes("--test")) {
  assert.deepEqual(modalsIn(`import { Dialog, DialogContent } from "@/components/ui/dialog"`), ["imports the centered dialog (`@/components/ui/dialog`)"])
  assert.deepEqual(modalsIn(`import { Dialog as DialogPrimitive } from "radix-ui"`), ["draws a dialog from Radix"])
  assert.deepEqual(modalsIn(`import { AlertDialog, Popover } from "radix-ui"`), ["draws a dialog from Radix"])
  assert.deepEqual(modalsIn(`import { Popover as PopoverPrimitive } from "radix-ui"`), [])
  assert.deepEqual(modalsIn(`<div className="fixed inset-0 z-50 bg-background/55" />`), ["draws a full-window scrim (`fixed inset-0` with a background)"])
  assert.deepEqual(modalsIn(`<div className="fixed inset-0 z-40" onPointerDown={close} />`), [], "a clear layer that only catches a press outside is no scrim")
  assert.deepEqual(modalsIn(`<Sheet open={open} onDismiss={close} label="Steps">`), ["opens the web app's Sheet without an `anchor` (a dialog in the middle on a wide screen)"])
  assert.deepEqual(modalsIn(`<Sheet open={open} onDismiss={close} label="Project" anchor={chip}>`), [])
  assert.deepEqual(modalsIn(`<Sheet open={open} onDismiss={() => setOpen(false)}\n  label="Where" anchor={chip}>`), [], "an arrow in a prop is not the tag's end")
  assert.deepEqual(modalsIn(`<AnchoredPopover open anchor={button}>`), [])
}

const problems = []
const seen = new Set()
for (const path of sources(join(root, "src"))) {
  const file = relative(root, path)
  const found = modalsIn(readFileSync(path, "utf8"))
  if (!found.length) continue
  seen.add(file)
  if (!(file in ALLOWED)) problems.push(`${file}: ${found.join("; ")}. Open it at the control that asked, with AnchoredPopover (src/components/ui/anchored.tsx), or put it in the page; see docs/design-rules.md, "A popover at its control".`)
}
for (const file of Object.keys(ALLOWED)) {
  if (!seen.has(file)) problems.push(`${file}: listed in ALLOWED (scripts/check-centered-modals.mjs) but opens no centered modal now; take it off the list.`)
}
if (problems.length) {
  console.error(problems.join("\n"))
  process.exit(1)
}
console.log(`Centered modals: ${seen.size} files, each listed with why it takes the whole window`)
