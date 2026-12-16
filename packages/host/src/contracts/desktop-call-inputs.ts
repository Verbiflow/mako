// Generated from host handler parameter types by scripts/generate-host-inputs.mjs.
// Regenerate after changing a handler's arguments; never edit this table by hand.
import { z } from "zod"

/** The calls Electron's main process answers or reads the arguments of itself; it forwards every other call unread. */
const inputs = {
  "mako:appshot-feedback": () =>
    z.tuple([
      z.object({
        id: z.string(),
        phase: z.union([
          z.literal("capturing"),
          z.literal("added"),
          z.literal("failed"),
        ]),
        app: z.string(),
        title: z.string(),
        bounds: z
          .object({
            x: z.number(),
            y: z.number(),
            width: z.number(),
            height: z.number(),
          })
          .optional(),
        icon: z.string().optional(),
        thumbnail: z.string().optional(),
        destination: z.string().optional(),
        message: z.string().optional(),
        colors: z
          .object({
            surface: z.string(),
            text: z.string(),
            muted: z.string(),
            border: z.string(),
            font: z.string(),
          })
          .optional(),
      }),
    ]),
  "mako:appshot-shortcut": () =>
    z.tuple([
      z.union([
        z.null(),
        z.object({
          kind: z.literal("modifiers"),
          modifier: z.union([
            z.literal("shift"),
            z.literal("command"),
            z.literal("option"),
            z.literal("control"),
          ]),
        }),
        z.object({ kind: z.literal("keys"), chord: z.string() }),
      ]),
    ]),
  "mako:checkout-update": () =>
    z.tuple([
      z.union([z.literal("state"), z.literal("build"), z.literal("switch")]),
    ]),
  "mako:clear-crashes": () => z.tuple([]),
  "mako:control-preview-frame": () =>
    z.tuple([z.string(), z.string(), z.number()]),
  "mako:control-preview-page": () =>
    z.tuple([z.string(), z.string(), z.string().optional()]),
  "mako:copy": () => z.tuple([z.string()]),
  "mako:crashes": () => z.tuple([]),
  "mako:crashes-dir": () => z.tuple([]),
  "mako:notification-permission": () => z.tuple([]),
  "mako:notify": () =>
    z.tuple([
      z.object({
        id: z.string(),
        subject: z.string(),
        title: z.string(),
        subtitle: z.string().optional(),
        body: z.string(),
        silent: z.boolean(),
      }),
    ]),
  "mako:notify-dismiss": () => z.tuple([z.string()]),
  "mako:open-notification-settings": () => z.tuple([]),
  "mako:open-preview-window": () => z.tuple([]),
  "mako:open-url": () => z.tuple([z.string()]),
  "mako:pick-folder": () => z.tuple([z.string().optional()]),
  "mako:quit-client": () => z.tuple([]),
  "mako:reconnect-host": () => z.tuple([]),
  "mako:report-crash": () =>
    z.tuple([
      z.union([z.literal("renderer-error"), z.literal("renderer-rejection")]),
      z.object({
        message: z.string(),
        stack: z.string().optional(),
        source: z.string().optional(),
      }),
    ]),
  "mako:request-notification-permission": () => z.tuple([]),
  "mako:restart-client": () => z.tuple([]),
  "mako:set-badge-count": () => z.tuple([z.number()]),
  "mako:shutdown-ack": () => z.tuple([z.string()]),
  "mako:surface-window": () => z.tuple([]),
}

export type DesktopCall = keyof typeof inputs
export type DesktopCallInput<Channel extends DesktopCall> = ReturnType<
  (typeof inputs)[Channel]
>

export function isDesktopCall(name: string): name is DesktopCall {
  return Object.hasOwn(inputs, name)
}

/** A call's argument schema, built anew. */
function desktopCallSchema<Channel extends DesktopCall>(
  channel: Channel
): DesktopCallInput<Channel> {
  // SAFETY: inputs[channel] is the builder DesktopCallInput<Channel> is the return type of; TypeScript loses that correlation when calling through a generic key.
  return inputs[channel]() as DesktopCallInput<Channel>
}

/** The schemas of main's own calls, each built at its first use and kept for as long as their holder lives. */
export class DesktopCallInputs {
  readonly #built = new Map<DesktopCall, z.ZodType>()

  of<Channel extends DesktopCall>(channel: Channel): DesktopCallInput<Channel> {
    let schema = this.#built.get(channel)
    if (!schema) this.#built.set(channel, (schema = desktopCallSchema(channel)))
    // SAFETY: `#built` only holds what desktopCallSchema(channel) returned for this same key.
    return schema as DesktopCallInput<Channel>
  }
}
