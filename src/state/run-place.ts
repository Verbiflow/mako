import { createHook, createStore } from "@/state/store"

/**
 * Where the next new Thread runs: on this Mac, on a cloud machine working in a clone of the project's GitHub
 * repository, or on another of the account's devices (`device`, by its ID) in its checkout of the project's remote.
 * Not kept across launches, so nothing starts somewhere by a choice someone made days ago and forgot.
 *
 * `bring`: the cloud start brings the folder's uncommitted files and unpushed commits onto its clone
 * (`CloudPlacement.bring`); otherwise they stay here. Asked per start, never remembered past it.
 */
export const runPlaceStore = createStore<{ cloud: boolean; device?: string | undefined; bring: boolean }>({ cloud: false, bring: false })
export const useRunPlace = createHook(runPlaceStore)
