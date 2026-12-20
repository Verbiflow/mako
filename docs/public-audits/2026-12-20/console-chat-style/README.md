# Chat style: Console

Settings › Appearance › Chat style › Console draws a Thread as a dense terminal log. It is a scoped stylesheet over
the same transcript DOM (`src/components/transcript/console.css`), not a second renderer, so virtualization, measured
rows, the prose and highlight workers and "never lose a paragraph" are the same code in both looks. Reader stays the
default; touch, phone and compact presentation always draw Reader.

Every shot is the fixture page `scripts/console-browser.html` (`src/dev/console-check.tsx`) at 1440×1000, scale 2,
in headless Chrome. The fixture is made-up data: no real home folder, project or account.

## The shots

| File | What it shows |
| --- | --- |
| `dark-top.webp`, `light-top.webp` | The first prompt (❯), its work opened: thoughts, Search, Read and a command with their times on a dotted leader, the to-dos, Write, an Edit's diff on the text grid, and a failed command in its `sh` run fence |
| `dark-mid.webp`, `light-mid.webp` | The rest of the failed run, the fix, and the Markdown answer: `##` heading, `-` list, a table, a `ts` code fence and the plan as `[x]`/`[~]` rows |
| `dark-bottom.webp`, `light-bottom.webp` | Two Fins started (folded), a Fin's question (◆), a Fin's report, the proposed plan, and a live turn: its spinner glyph, a long thought and a running command |
| `dark-open.webp`, `light-open.webp` | The same turn with the Fin's question and the live thought clicked open: both wrap under their own words instead of ending in "…" |
| `dark-args.webp`, `light-args.webp` | A generic tool (`create_issue`) opened: its input as name and value lines, never the JSON dump, and its result as tree rows |
| `{dark,light,reduced}-composer-{rest,focus}.webp` | The composer at rest and focused with a draft, and with reduced motion |
| `reader-dark-mid.webp` | Reader at the same place, for comparison |
| `switch-1-console.webp`, `switch-2-reader.webp`, `switch-3-console.webp` | Switching style mid-history keeps the reading position |

## Scrolling

The fixture repeated eight times, 1440×900 at scale 1, `Input.synthesizeScrollGesture` at 2400 px/s from the end to
the start and back, after one warm-up pass so both looks scroll measured rows. Three runs each:

| | Reader | Console |
| --- | --- | --- |
| Mean frame | 16.77–16.86 ms | 16.70 ms |
| p95 frame | 16.77–16.80 ms | 16.77 ms |
| p99 frame | 16.8–22.3 ms | 16.8 ms |
| Frames over 25 ms | 6–14 | about 3 |
| Style recalculation | 144–151 ms | 114–116 ms |
| Layout | 43–46 ms | 33–35 ms |
| Script | 1494–1496 ms | 1235–1253 ms |
| Task total | 2201–2208 ms | 1791–1830 ms |
| Scroll height | 15576 px | 13833 px |

Console is no slower; it is a little cheaper, mostly because the same Thread is about 11% shorter. Neither look
jumps mid-history. Both snap to the top 3–4 times where the gesture turns at the very top, as Reader does on main.
In 2 of 3 Console runs the first frame of the upward gesture at the very end corrects by 9–20 px.

## Reader unchanged

Reader screenshots at the top, middle and end of the fixture, light and dark, taken from main and from this branch,
differ only in antialiasing, plus one intended change in both looks: a thought line keeps the underscores inside a
name (`MAX_ATTEMPTS`) instead of dropping them as Markdown.

## Switching

Console at `acp-user-23`/`acp-user-26` → Reader shows `acp-user-26` at the top → back to Console at the identical
scroll offset (1136 px, same rows at the same offsets). The pane's bookmark lives above the timeline the style
remounts.
