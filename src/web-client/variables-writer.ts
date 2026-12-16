import { VARIABLES_PATHS } from "@mako/protocol/variables"
import type { VariablesWriter } from "@/state/project-variables"
import type { Gateway } from "./gateway"

/**
 * How the phone and a browser write a value an agent asked for: straight to the account's variables under this
 * browser's own sign-in (the gateway's `PUT /variables`, its writer "the web"), where it's sealed as a Mac's write is.
 * The answer lists the variable and never its value; nothing here keeps one.
 */
export function webVariablesWriter(gateway: Gateway, accountId: string, deviceId: string): VariablesWriter {
  return async (put, current) => {
    await gateway.rest("PUT", VARIABLES_PATHS.list(accountId), put, {
      authorize: (account, device) => current() && account === accountId && device === deviceId,
    })
  }
}
