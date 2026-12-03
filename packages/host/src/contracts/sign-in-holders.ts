import { z } from "zod"

/**
 * Which of the account's devices hold each harness's sign-in or key (`GET /v1/accounts/:id/sign-in-holders`), and what
 * happened to them lately: never a value. A device's Settings row says what it holds, and takes a sign-in back.
 */
export const SignInHolderSchema = z.lazy(() => z.object({
  harness: z.string().min(1).max(64),
  /** `sign-in`: one the cloud refreshes and every device holding it mirrors. `key`: a key a device saved for machines. */
  kind: z.enum(["sign-in", "key"]),
  devices: z.array(z.string()),
  state: z.string(),
}))
export type SignInHolder = z.infer<typeof SignInHolderSchema>

export const SignInEventSchema = z.lazy(() => z.object({
  deviceId: z.string().nullable(),
  harness: z.string(),
  kind: z.string(),
  byDevice: z.string().nullable(),
  at: z.string(),
  /** An account's own sign-in (`account-saved`, `account-removed`, `account-given`, `account-refused`): its name. */
  account: z.string().nullable().optional(),
  /** The machine an account's sign-in was given to or refused, and the Thread it runs. */
  machine: z.string().nullable().optional(),
  threadId: z.string().nullable().optional(),
}))
export type SignInEvent = z.infer<typeof SignInEventSchema>

export const SignInHoldersSchema = z.lazy(() => z.object({ holders: z.array(SignInHolderSchema), events: z.array(SignInEventSchema).default([]) }))
export type SignInHolders = z.infer<typeof SignInHoldersSchema>
