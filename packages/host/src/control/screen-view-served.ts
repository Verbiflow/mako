import { randomUUID } from "node:crypto"
import { problem, type RuntimeMediaHandler } from "@mako/protocol"
import type { ScreenInputEvent } from "../contracts/screen-view.js"
import { onWindows } from "../base/platform.js"
import { nativeScreensLoader } from "../base/screen-native.js"
import type { ScreenViews, ScreenViewsOptions } from "./screen-view.js"

/** This device's screens as its direct listener and its runtime calls reach them (`ScreenViews`). */
export interface ServedScreens {
  media: RuntimeMediaHandler
  input(device: string, session: string, events: readonly ScreenInputEvent[]): Promise<void>
  close(): void
}

/**
 * `ScreenViews`, loaded at the first watch: capture and encoding live in the control runtime, which a host nobody
 * watches never loads. Calls made while it loads keep their order, since each waits on the same promise.
 */
export function servedScreens(options: Pick<ScreenViewsOptions, "trust">): ServedScreens {
  let loaded: Promise<{ views: ScreenViews; media: RuntimeMediaHandler }> | undefined
  const load = () => loaded ??= Promise.all([import("./screen-view.js"), import("@mako/control-runtime/desktop")])
    .then(([{ ScreenViews }, { videoHelperExecutable }]) => {
      const views = new ScreenViews({ ...options, helper: () => videoHelperExecutable(), input: onWindows(), native: nativeScreensLoader() })
      return { views, media: views.media() }
    })
  // Acks and ends only matter to a watch that loaded it.
  const after = (then: (media: RuntimeMediaHandler) => void) => void loaded?.then(({ media }) => then(media), () => undefined)
  return {
    media: {
      watch: (stream, request, sender, device) => void load().then(({ media }) => media.watch(stream, request, sender, device), (error: Error) =>
        sender.end(problem("unavailable", `Screen views didn't load here: ${error.message}`, randomUUID(), "not-applied", { status: 503 }))),
      acked: (stream, received) => after((media) => media.acked(stream, received)),
      unwatched: (stream) => after((media) => media.unwatched(stream)),
    },
    input: async (device, session, events) => (await load()).views.input(device, session, events),
    close: () => void loaded?.then(({ views }) => views.close(), () => undefined),
  }
}
