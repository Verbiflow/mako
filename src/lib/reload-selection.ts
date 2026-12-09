/**
 * Which conversation a window selects as it starts (`hydrateLiveSummaries`), from the host's live conversations and
 * the one this window last showed (`mako:reload-conversation`, kept per window through any reload, a raw one
 * included): that one again; one this host doesn't list, from elsewhere, by its own route; nothing when the window
 * last showed New; the newest on a window's first start. Nothing once something is selected. Apart from the live
 * state, so `test-reload-selection.ts` checks it without a window.
 */
export function reloadSelection<Summary extends { session: { id: string }; createdAt: number }>(
  summaries: readonly Summary[],
  requested: string | null | undefined,
  active: string | null
): { kind: "elsewhere"; key: string } | { kind: "listed"; summary: Summary } | null {
  if (active || requested === "new") return null
  if (requested && !summaries.some((summary) => summary.session.id === requested)) return { kind: "elsewhere", key: requested }
  const summary = summaries.find((summary) => summary.session.id === requested) ?? summaries.toSorted((a, b) => b.createdAt - a.createdAt)[0]
  return summary ? { kind: "listed", summary } : null
}
