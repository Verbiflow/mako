# Extending the desk

This page holds the four registries in src/extend/. It was a section of AGENTS.md until 2026-12-09; AGENTS.md now holds only the rules that apply everywhere. Add to this page, not to AGENTS.md, when you change what it describes.

## Extending the desk

Four registries, all in `src/extend/`. Everything the desk itself ships is
registered through them, so nothing built-in is privileged:

```ts
registerCommand({ id, title, section, keys: "mod+j", run }) // palette + keyboard
registerSlot("my-badge", "composer.controls", Component) // UI seams
registerToolView("bash", { summary, body, icon }) // transcript rows
registerSurface({ id, label, icon, render, minWidth, reading, useOffered }) // stage companions
```

No pane is left blank on the stage. The viewer's panes hold only the chat and
documents they can draw (`shownPanes`, on every write to the store), so a pane
left with neither goes; a chat pane beside the focused one whose Session left its
Thread goes too (`watchSessionPanes`), and one whose Thread the window doesn't
list says so with Close. A pane with nothing to show says so with Close
(`EmptyPane`). When the stage stays laid out wrong for 3 s (panes short of the
workbench, a composer above its pane's bottom, a pane showing nothing) the desk
logs `Stage layout off` once with the window's, workbench's and each pane's size
and what each shows (`stage-layout-watch.ts`), carried to the host's log as
row-check's warnings are. It reads the layout only when a box it measures
changes size or a pane or a box around a composer comes or goes (a
`ResizeObserver` and a non-subtree `MutationObserver`, which no streamed word
reaches), and once more 3 s after finding it off; a settled stage wakes it for
nothing. `scripts/test-session-panes.tsx` (`test:stage`) holds both: which panes close, and when a layout
that stays off is said (`layoutOffWhy`, `layoutOffSaying`).

The stage's surfaces — Changes, Files, Output, Control, Agents —
are all registered through `registerSurface` on exactly the same footing as
anything a plugin would add. The tooltip includes the status even when the bar has no room for a count. Agents is one surface with two names
(`useLabel`): for a Thread that leads Fins it is the **Overview**
(`ApexOverview` in `inspector/apex-overview.tsx`), and an Apex's right rail
opens on it, over whatever the rail last showed, until the person picks
another surface while that Thread is on screen; the pick is that Thread's
(`apexCompanions` in the prefs, `shownCompanion` in `state/stage.ts`), and a
Thread with no Fins keeps the tab's own surface. Once the Overview lists more
than ten Fins, Find Fin searches their names and status, including folded rows.
Enter opens the match just like its row. Escape returns to the button. Neither
changes which sections are open. The Overview's sections draw
only while they hold something, in this order: Needs you (each ask in a line,
with the Shiver card's own answer buttons), Working, Waiting (the idle and the
queued, what a Fin waits on first), Failed, Done (newest first), Pull requests
(each Thread of the tree's worktree branch's, from the worktree summaries the
rail keeps, and any a Fin says it waits on: nothing is read for it), then
Background work, the Apex's own provider's entries. A section shows ten rows
until it's opened, and past a hundred draws the ones in view
(`overview-window.tsx`). The heading folds the section. The window remembers
both choices per Thread. On return, the list finds its enclosing
`data-sheet-scroll` panel during layout so the first rows appear even
before the panel's own ref attaches. A Fin's actions menu takes the place of
its time on hover or keyboard focus. The step below keeps the full line.
Quiet and landing rows keep the menu visible. Stop sits apart from the
other actions in the menu.

Each section reads its own Fins from the roster through the rail's
store (`useOverviewSection`), divided once per roster, so a token streaming
anywhere runs none of them and a Fin's step draws that Fin's row
(`test-apex-overview.ts`; `apex-overview-screenshots.mjs` draws it). One
reading surface opens in the right rail at a fixed, draggable width (the
divider writes the width in a frame and the pref on release); the independent Output dock can remain open below it
at a fixed, draggable height. Neither uses percentage splits. The central workbench
stays mounted under a covering sidebar so transcripts and file tabs keep their state.

Files loaded from the user-data extensions directory are **trusted local UI
extensions**, not sandboxed host plugins. They can read and mutate renderer
state, are bounded by file/contribution limits, and cannot register host
providers. Do not describe them as isolated or safe for third-party code.

Slots are declared in `SlotMap` (`src/extend/slots.ts`) — that table is the
contract for what may render where and with which props. Adding a seam means
adding a key there. Built-in registrations live in `src/desk/builtins.tsx` and
`src/desk/use-desk-commands.ts`.

A command with a `keys` field is automatically live in the palette, in the
keyboard layer, and in any menu that reads the registry. Never add a bare
`keydown` listener for a shortcut.

The palette (`components/palette/command-palette.tsx`) is a Radix dialog, so
it stacks over Settings, a dialog or a menu as one more layer: the layer
beneath keeps its state and gets focus back on close. While it's open every
key is its own: a window capture listener added as its module loads, before
any component's, stops each key (`stopImmediatePropagation`) so nothing
underneath hears it; a chord another command owns closes it and runs. What
each key and chord does is `palette-steps.ts`, which `npm run
test:palette-rank` holds with the ranking.

The palette is the window's one search, over rows its sources make
(`palette-sources.ts`): every Thread and Fin in the catalog (one row a
Thread), what needs the person, projects, pull requests, automations,
Settings' sections and the words each is found by, the desk's commands,
models and the agent's `/` commands. A row is searched by its own fields,
never by its group's name: the title in full, the rest (a project, an agent)
on word starts only, at half. `palette-rank.ts` ranks a match in tiers
(exact, prefix, word, substring, scattered letters, a typo) and a row's boost
(recency, and what the person picked for that query before, kept per device
in `palette-memory.ts`) orders rows within a tier but never across one.
`palette-search.ts` groups them, heads each group once, and orders groups by
their best row's class, so a letter more seldom moves anything; pull
requests and files come from the host after the rest and always go last.
Tabs (All, Threads, Pull requests, Automations, Actions, Files; ←/→ with
nothing typed), prefixes (`>` actions, `#` pull requests, `@` Threads, `/`
agent commands) and scopes (Tab or → on a project looks inside it, ⌘⇧M opens
the models; Escape backs out, then closes) narrow it. A field is prepared once
and kept while its text is the same, so 5,000 Threads search in a few
milliseconds a key (`npm run test:palette-rank` times it); the laptop's
browser and the phone's and iPad's Search pass their own Threads
(`web-client/palette-threads.ts`) instead of registering a command each.
