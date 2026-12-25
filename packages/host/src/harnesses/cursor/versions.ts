import type { HarnessVersions } from "../../contracts/harness-versions.js"

/**
 * Cursor sessions run its SDK inside Mako, so `tested` is the SDK in Mako's
 * lockfile and nothing is pinned: `cursor-agent` is only the CLI Settings
 * updates, on Cursor's own updates.
 *
 * The SDK continues a `cursor-agent` store by importing it, and the two are
 * one codebase (the SDK identifies `cursor-agent`'s runs by
 * `AGENT_CLI_STATIC_VERSION`) released apart: `cursor-agent` names each build
 * by its day, the SDK by a number npm dates. So a store is compared with the
 * day npm published the SDK. On 2026-10-17 the fields of the store's own
 * messages bore that out for SDK 1.0.31 to 1.0.38 against the builds of
 * 2026.09.28, 10.01 and 10.14 (`scripts/cursor-store-fields.ts`): no build
 * made by an SDK's publication day wrote a field that SDK lacks, other than
 * ones later builds dropped, and 9 of the 11 pairs with the build made after
 * did; the rule is cautious about the other two (1.0.34 with 10.01, 1.0.37
 * with 10.14).
 *
 * Moving the SDK (here, in both package.json files and the lockfile) means reading its agent store's writers again:
 * the sessions catalog's look at a shared `index.db` (`readCursorSdkAgentMoves`) stamps only an agent's row and its
 * latest and active runs, because 1.6.0 writes an older run only to patch a finished run's usage or to put a whole
 * record back. An SDK that writes older runs another way would leave a watching run untold of that write.
 */
export const CURSOR_VERSIONS: HarnessVersions = {
  tested: "1.6.0",
  bundled: { package: "@cursor/sdk", version: "1.6.0", released: "2026-12-12T02:26:25.385Z", imports: "cursor-agent" },
  feed: { npm: "@cursor/sdk" },
  checked: {
    on: "2026-12-12",
    how: "@cursor/sdk 1.6.0 in Mako's lockfile: native-tools/cursor-1.6.0.json (no tool changed from 1.5.7), cursor-concepts.json, and its five patches found by shape in the ESM/CJS bundles with test:cursor-child passing (1.5.0's blob store reads through to SQLite itself, so the read-through patch is gone; 1.5.4 opens each store through a shared opener that leaves a 5 s lock wait, so the agent store's minute is set after it, proven by holding its lock 8 s from another process: the write waited and landed, where 1.5.4 unpatched failed at 5.2 s; 1.5.5's through 1.6.0's bundles take all five by shape, 1.6.0's from renumbered chunks), and its 21 live/store pairs recorded on Cursor's own model with 1.6.0 (1.6.0 checks a new agent's model against Cursor's AvailableModels catalog, which the pairs' agents passed)",
  },
}
