# Mako's design system

One brand, one set of primitives. Everything on screen is built from what's below; a new surface uses these rather
than its own. `src/index.css` holds the tokens and nothing else does, but for the person's palette: Mako's own is
`index.css` as it stands, and each other one (`contracts/appearance.ts`) re-sets the planes, inks, lines and sea from
five seeds at the same lightness, never the status, syntax, ANSI or diff hues. `npm run lint` enforces what a rule can check
(eslint for classes, `scripts/check-design-tokens.mjs` for stylesheets); the rest is review.

## Tone

- **Surfaces are tones, not boxes.** Chrome is `--shell`; a pane's body is `--surface`; anything raised above it
  (a prompt, a row's selection, a card) is `--raised` or a tint of the text colour (`--fill-hover`,
  `--fill-selected`). Sections part by tone and spacing, never a hairline, and nothing has an outline for its own
  sake: a pane's header, a popover's search row and a menu's groups (`MenuSeparator` is a gap) sit on the tone
  they're on. Hairlines (`--hairline`) stay for content: a diff's file header, a table's
  cells, a chart's grid, the guide line down a folded turn, an image's or a page's own edge. An input shows a ring only
  while it has focus. One pane alone has no frame; of two side by side, the focused one is framed.
- **Buttons are tints, not boxes.** The one primary action is solid (`--primary`); every other button is a tint of
  the text colour (`Action tone="tonal"`: `--fill-hover`, a step deeper to `--fill-selected` on hover) or bare
  (`ghost`, `quiet`). Rows grouped in Settings are a recessed tone (`ListCard`, `bg-shell/55`) with no line between
  them. `npm run lint` refuses a full `border` class outside the content edges `eslint.config.js` lists.
- **Three elevations, and shadows only where something stands above.** Each is a shadow in the look's own ink
  (`--shadow-ink`: the shell taken toward black in the dark, the text colour faint in the light) and a 0.5px edge in
  its text colour, so all looks carry it with no token of their own; dark mode adds a rim light along the top.
  - `--elevation-surface` (`.card`): the workbench's pane resting on the shell, a breath of shadow and the hairline.
  - `--elevation-raised` (`.raised-panel`, on `--raised`): what stands over the conversation and belongs to it. Every
    ask over the composer (a Fin's, an approval, a question, a proposal, a setup ask, a recipe to approve), the notice
    stack, the goal, the queue, a plan to decide, a side question, the web app's ask and unsent rows, the jump to the
    end, the waiting pill, controls over an image, a tooltip, a drag ghost, the live preview card in a transcript's
    corner (floating while it's enlarged over the pane). A card over the composer is its width and
    8px above it, a tone up as the composer is, so it reads as a panel of the composer's and not as text on the page.
    The person, on 2026-12-09, of an ask that sat flat on the transcript: "why don't we have a shadow over it to
    denote some difference compared to the background and also the composer".
  - `--elevation-floating` (`.overlay-panel`, on `--popover`): what opens over everything and closes again. Menus,
    popovers and anchored popovers, the palette, dialogs, toasts, the turn navigator, the notice list, a phone's sheet
    (`--elevation-sheet`, cast upward).

  The composer keeps its own (`--elevation-composer`): a tone up and never outlined. Nothing else in a pane casts a
  shadow: rows, inline cards in the transcript, a tool call's expansion and Settings' groups part by tone.
- **The ramp is warm neutrals**, quiet in both themes. Hue appears only where it means something.

## Colour

| Token | Means | Never |
| --- | --- | --- |
| `--sea` | The brand's one accent (the fin's lit face, hue 245): the open Thread's lit fin, the glint on a working fin (`--fin-glint`), the caret, the composer's send once there's something to send (its glyph `--on-sea`) | links, borders, focus, hover, icons at rest, any other fill bigger than a badge; two in one pane |
| `--attention` | Waits on the person: needs you, an ask, an approval, the pip, the ask's edge | warnings |
| `--caution` | A warning: risky access, a limit near, a step that went wrong but can go on | needs you, "changed", decoration |
| `--negative` / `--positive` | Failed, removed / done, added | anything else |
| Text | `--foreground`, `--muted-foreground`, `--faint` | |

The inks for drawing on a picture before it's sent (`--ink-*`) are the picture's, not the window's: the same in both
themes, since the file keeps them, and never chrome.

No literal colour in a component or a rule; no orange, no gold, no "ember" (the accent until November 2026). A
harness's or provider's mark draws in one ink inside the app's own chrome (`tinted={false}`); its brand tint is
for a picker that chooses it.

## Shape

- **Every corner is square**, as the fin is. The radius tokens are all 0 and radius classes are refused. Only what
  means a dot is round (`rounded-full`): a status dot, the unread sphere, a switch's knob, a sheet's grab handle.
- **Type**: `text-label` (12), `text-row` (13), `text-ui` (14), `text-title` (16), prose (16), code (12); weights
  440/530/640 through `font-normal`/`font-medium`/`font-semibold`. `text-row` is the right rail's dense rows (a pull
  request's title, a file, a Setup row): chrome reads small and calm there, the conversation keeps `text-ui`. Sentence
  case, no letterspacing beyond the tokens' own, no uppercase labels. Counts are tabular (`tabular`). Every number
  carries its noun in words where it's read; a tab's count is the exception, its noun the tab's own icon and name.
- **Icons**: lucide, at 14px (`size-3.5`) beside UI text and 12px (`size-3`) beside a label, the default stroke; 16px
  (`size-4`) where the icon leads a tab (the right rail's bar). An icon without words names itself in a
  tooltip (`IconAction`'s, with its key); a state it stands for is a dot in its corner (`IconAction dot`).
  One icon one meaning: Copy, Edit (`PencilLine`), Rewind (`Undo2`), never two circular arrows side by side.
  A file's or folder's mark is the one exception: its kind's own (`components/ui/file-icon.tsx`, by name and
  extension in `lib/file-kinds.ts`), at the same sizes, one stroke on one grid, square joins, told apart by shape or a
  language's letters and never by hue.

## Who and how: the fin

`LiveMark` (`src/components/ui/live-mark.tsx`) is the mark of every Thread and Fin: the two-tone fin for a Thread,
the plain fin for a Fin, the harness a small square badge in the corner, drawn in one ink. The fin itself says how it
stands:

- working: a glint of `--fin-glint` crosses the fin, and it bobs (thinking), glides (writing) or braces (a tool);
- needs you: the fin in `--attention` over a breathing waterline;
- asking its Apex: it drifts, dimmed; queued: faint; idle and open elsewhere: still, dimmed; failed: it lists over
  in `--negative`; an answer to read: the unread sphere.

No spinner beside a name, no ring, no comet, no separate line beside the fin. Wherever a Thread or a Fin is named
(a row, a tab, a chip, a routed line, a message's avatar) it wears this mark, still where its state isn't the point
(`StillMark`, `AgentAvatar`). A harness's logo as the main icon is for choosing a harness, nothing else.

## Components

Use these; don't redraw them.

| Need | Use |
| --- | --- |
| A button | `Action`, `IconAction` (`ui/kit.tsx`), with `pressable`: `solid` for the one primary action, `tonal` for the rest that need to read as buttons, `ghost`/`quiet` in toolbars, `danger` |
| Rows grouped together | `ListCard` (`ui/kit.tsx`): a recessed tone, rows parted by their padding |
| A small fact | `Chip` |
| A switch | `Toggle` |
| Something to read or act on above the composer | `Notice` (`ui/notice.tsx`), on the composer box's own edges: whatever stands over it (notices, the queue, a goal, a plan, an ask) is its width and raised (`.raised-panel`), on every form |
| A menu, a popover | `ui/menu.tsx`, `ui/popover.tsx` |
| A short choice, form or confirmation opened from a control | `AnchoredPopover` (`ui/anchored.tsx`) at that control, never a dialog in the middle; `confirmAction` opens one at whatever was pressed. The web app's `Sheet` does the same wide, and never dims |
| What really takes the whole window (a lightbox, the palette) | `ui/dialog.tsx`, and only from the list in `scripts/check-centered-modals.mjs`, each with why |
| A tooltip | `ui/tooltip.tsx`, or `title` naming the action ("Send", "Copy") |
| Loading | `Skeleton` for a shape to come, `Shimmer` for words at work, `Spinner` only inside a control that waits |
| A list of an Apex's Fins | the Shiver card (`viewer/shiver-card.tsx`): needs you, working, queued, failed; done and idle folded. A row's time is how long the Fin has stood as it does (`since`): a working one's current turn, never its age |
| A row of the left rail's fixed top | `RailRow` (`rail/rail-row.tsx`): New thread, Search, Inbox and the places beside them |
| A row's actions under the pointer | `HOVER_ROW` and `RowActions` (`ui/row-actions.tsx`; `ListRow` and `RowEnd` on the list pages): the row is one fill from edge to edge, and its actions stand inside it at its right end, vertically centred, over its time (`data-row-end`) on the row's own paint, so nothing moves; they fade in at `--duration-tooltip` and leave at once, keyboard focus shows them, and the pointer on one keeps the row lit. Never beside the row on the bare pane, never on a box of their own over the fill. A row that is itself a question (a quiet Fin) keeps them in its line (`always`). The left rail's rows do the same through `.rail-row-actions` |
| A surface of the right rail | `SideTab` in `SideTabs` (`stage/side-tab.tsx`): one 40px bar of tabs 6px apart, each a 16px icon in a 32px box, the open one on `--fill-selected` with its name after its icon in `text-label` medium and no other tab named, the rest muted with a hover fill; a small tabular count after the icon (or the open tab's name) where it asks for the eye, never a sentence; as the bar narrows the open tab's name goes, then the counts; another tab opening takes the name with it and the tabs glide to their places by `transform`, so a closed tab keeps its width and the room between tabs never changes; the tooltip its name and key; the open panel's few controls at the bar's end (`actions`); the desk's (`stage/side-rail.tsx`) and a laptop browser's (`web-client/side-rail.tsx`) alike, a touch sheet's as words |
| A panel's header in the right rail | Only where it says something the tab doesn't (Changes' branch, Setup's place): 36px, on the rail's tone, that in `text-label` on the left, its controls as `IconAction size="xs"` on the right. A panel with nothing to add has no header: its controls go to the tab bar's end (`SurfaceDefinition.actions`), and a second view is a toggle there (Pull requests' Issues), never a second bar of tabs |
| A message | `Prompt` and `FinReports` (`transcript/`), the avatar beside the message's last line |
| The composer | the same in every view and on every client (`composer-frame.tsx`; the web app's `web-client/composer.tsx` draws the same box, its controls a finger's size on a phone or an iPad): in the transcript's column, one square box a tone up from the pane (`--raised`), floated by a soft shadow and never outlined, its fill lifting a breath while typing, the draft, then plus, harness and model with its reasoning, and a running Session's context ring beside the send (on the desktop, supported effort, Fast and Plan controls sit beside the model and wrap in a narrow Reader pane); under the box a quiet status line of where and how the work runs (this Mac or the cloud, the folder or branch, the access level in words, `--caution` only for full access) |

## The rails and tabs

The window is two rails on the shell and the conversation between them, the one pane on `--surface`. The right rail
opens on one bar of tabs (`SideRail`, `SideTabs`): a surface each in a fixed order (Changes, Pull requests, Files,
Control, Overview or Agents, Setup), each its 16px icon with room between them, the open one on a quiet fill with its
name after its icon in `text-label` and the rest muted, on the shell with no line under it; what the open tab shows
fills the rail below. Only the open tab says its name, at any width; every tab's name and key (⌘⇧2 onwards, in the
bar's order) are its tooltip. As the bar narrows the open tab's name goes, and the icons stay. Opening another tab takes
the name with it: the tabs are laid out once at their new places and glide there (`transform`, `--duration-menu`) as
the name fades in, so the bar never jumps, a closed tab keeps its width and the room between tabs stays the same. A tab carries a small tabular count where it's worth a glance (files changed, pull
requests open, who needs the person in `--attention`) or a dot (a live control in `--positive`), and never the sentence
behind it ("3 need you" is the tab's accessible name, not a line on screen); a closed tab keeps its count after its icon
(Pull requests' icon and "2"), the counts go only after the open tab's name, and the bar never scrolls or clips. The open panel's few controls stand at the bar's right end. Changes says its lines in its own header (`+141 −246`).
Agents shows only while there's someone to show: no Fins and nothing running, no tab. Changes is a list; what's read at
length opens as a tab in the stage.

Rows were the first design: a column of them took the rail's height from what it opened, read the same as the left
rail's list so the two sides competed, and wouldn't fit a phone's sheet. A bar of words came next, and at 14px with a
raised box under the open tab it was the heaviest thing on screen, a second title bar. Icons alone were calm but cost a
glance to learn where you were. Every tab's icon and name read at once but filled the bar with words again. The open
tab's name alone says where you are, and the rest stay icons and their counts. A touch sheet's bar is its words at a
finger's height.

A panel under the bar is its list, with a header line only where it says something the tab can't (36px: that on the
left in `text-label`, its controls as icons on the right). Rows are dense: 28–32px, a status glyph that carries the state,
the title in `text-row`, at most one more mark, and the row's actions in place of its age under the pointer. Groups
are a faint `text-label` with a tabular count. How fresh a read is belongs in the tooltip of the control that reads
again, not a footer. Loading is the list's shape (`Skeleton`); empty is one line in the middle with the one action that
fills it, where there is one.

The title bar's right cluster is icons of one size (`IconAction`, 28px, 14px glyphs), each named in its tooltip: Reload
UI and the preview in a packaged build, this Mac kept awake (a cup with a `--positive` dot, `--caution` when it may
sleep), the turn's Stop (a solid square on a tint, as the composer's), Search, and the right rail's toggle. A state is
a dot on its icon, never a pill of words; words stand there only for news that needs reading (an update ready, the
host lost).

A tab is what someone opened on purpose: a file, a diff, a plan, a Session, the one Fin opened in place. Nothing gets a
tab by starting. An Apex's Fins stand in the Shiver card and the rail; opened, a Fin gets one tab, and closing it is the
Apex again. The phone's the same: a count in the bar and the Shiver card, no chip a Fin.

## Words

- No hint lines that explain the interface ("To the Apex · it passes it on…"); the placeholder or the menu that's
  asked for says it.
- Placeholders say the action in a few words: "Ask anything", "Steer Claude · ⌘↩ queues", "Message Dictation".
  An idle composer reads "Ask anything" in a new Thread and an existing one alike: the model chip already names who
  answers, so a placeholder names the harness only when the send does something particular with it (steers, queues,
  moves the conversation, starts a session beside the others).
- Counts of Fins are the roster's one vocabulary (`rollupLine`, `rollupChip`, `rollupLabel`).

## Motion

`transform` and `opacity` only, on HTML boxes, on the shared clock, resting off screen and under reduced motion
(`observeVisibleAnimation`, `observePhaseLockedAnimation`). Two curves: `--ease-out` to arrive, `--ease-swift` to
leave; entrances under 250ms, presses `scale(0.97)`, nothing from `scale(0)`. An endless loop runs only on the gate,
which steps it 30 times a second on one grid (a 20 px fin doesn't need the display's 120 Hz, and the GPU draws
nothing between steps); Tailwind's `animate-*` loops are refused.

One set of durations, in `index.css` and read by script through `src/lib/motion.ts`: `--duration-press` (120),
`--duration-tooltip` (120, out 80), `--duration-menu` (160, out 120) for menus, popovers and rows or cards arriving,
`--duration-switch` (140) for one view of a place giving way to another (`.animate-switch`, a fade), and
`--duration-panel` (240, out 200) for a sidebar. A spring only where a finger hands off its speed
(`src/web-client/motion.ts`). Nothing moves on the first paint or for a change nobody asked for (a launch restoring a
sidebar, another tab bringing its own), and what a key repeats many times a minute (the palette, walking a list)
doesn't animate; a sidebar's toggle does, by key or by click.

A sidebar slides by `transform` beside a pane laid out once at its new width (`side-slide.ts`): the pane's edge and the
parts marked `data-slide-anchor` glide from where they were, so the transcript reflows and measures once, not every
frame. A toggle mid-way turns around from where everything is drawn.

What arrives also leaves (`exit-motion.ts`, `useExit`, `<Exit>`): a prompt answered, a queued message sent, a Fin let
go, a digest item resolved, a card put away. A copy of the element is drawn where it stood and fades with a few pixels
of travel (`--duration-menu-out`, `--ease-swift`); what stood beside it glides into the room by `translate`
(`--duration-panel-out`), read once, so no list lays out per frame. A transcript held at its end under a leaving prompt
or queue glides down with it, the viewport carried rather than its rows, so the virtualizer measures nothing new. One
that comes back mid-way turns around. Nothing leaves this way for another view of the same place (`ExitScene`, a page,
a fold, another conversation), with its place, on a reload, when it was on screen under 300 ms, off screen, or under
reduced motion; focus goes where it went before, since the element itself is gone at once.

## State

A view keeps what it last showed through any transition of its session: a turn, starting, waking, reconnecting,
failing, resting. A transition is a quiet status line, never content vanishing (`scripts/test-fin-roster-view.ts`).

Something that went wrong is said where it happened, once, in plain words in `--muted-foreground` beside the one action
that mends it: read again, preview again, start a Git repository, close a file that's gone, search as plain text
(`MendLine` in `ui/kit.tsx`, `lib/mend.ts`). A view that showed something keeps it through a read that failed, with its
age. The raw cause goes to the log, never on screen, and a failure nobody can act on goes only there. A failure isn't
drawn in the diff's `--removed`; that hue is a removed line.

## Theme choices

Settings › Appearance groups the built-ins by subject. Core contains Classic (Mako's original engraving and
default colours) and True Black. Earth holds Abyss, Kelp, Driftwood, Fern and Lagoon. Places follows ten
waterfronts. Expressive holds Ink, Dusk, Coral, Iris, Honey and Orchid. Custom appears when someone has
a saved or unkept palette. An existing custom palette keeps its colours even when a new built-in shares its name.

Mode selects Light, Dark or System. System follows operating system changes. It does not calculate sunrise or
sunset. Each place has three styles and a distinct daylight and nighttime painting for each style. Only the
selected style's small prints load for the Places gallery. A preview or selection loads the corresponding large
painting. Point or use the arrow keys to preview locally. Click or press Enter to apply a choice across windows. Keep the preview in place until the local choice takes effect.
The check mark identifies the saved choice.

The painting fits the window. Opening, closing or resizing either sidebar leaves the shoreline in place.
Material controls the sidebars, title bar and raised controls independently. Glass filters the scene inside the
window with feathered edges and light along the composer. The composer keeps its material and base colour while
typing or expanding a draft. A diffuse reflection keeps the top edge free of a bright line. Focus lifts the fill through opacity alone and colours the caret. A Shiver or virtualized transcript tints the shared
painting so no bright strip appears between the reading column and the rails. Solid keeps the rails,
tab strip, title bar and composer opaque without backdrop filters and leaves the painting in the conversation. A request for reduced
transparency, forced colours or more contrast makes the surfaces solid without changing a stored Glass choice.
New scenes start still. An explicit Background motion choice follows the person across themes and pauses with Reduce Motion. The desk rests under Settings
so only the preview can animate there. Motion on a city scene uses a WebGL water strip anchored to the painting's
shore and fin. A device without WebGL keeps the same still image.

The picker and appearance tool share one collection. Unset accounts and mock windows use Classic cinematic,
Glass and still water, exactly like selecting Classic with the initial controls. Earlier background IDs are
accepted only when reading a saved choice or its Undo record. They resolve to the selected theme's artwork
in the saved style, or Cinematic if none was set. This keeps the city, custom colours, motion and material.
Reading never writes a preference across devices. The next explicit edit stores the current format.

Thread ages sit an extra six pixels inside the row so single and double digits align
away from the edge where the art shows through. The hover actions and the row keep their full hit areas.
