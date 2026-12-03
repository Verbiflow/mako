import { createHook, createStore } from "@/state/store"

/**
 * Where the next new Thread runs: on this Mac, or on a cloud machine working
 * in a clone of the project's GitHub repository. Not kept across launches, so
 * no machine is started by a choice someone made days ago and forgot.
 *
 * `bring`: the cloud start brings the folder's uncommitted files and unpushed
 * commits onto its clone (`CloudPlacement.bring`); otherwise they stay here.
 * Asked per start, never remembered past it.
 */
export const runPlaceStore = createStore<{ cloud: boolean; bring: boolean }>({ cloud: false, bring: false })
export const useRunPlace = createHook(runPlaceStore)
