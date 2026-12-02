import { z } from "zod"

/**
 * Environment variables for a project's Threads: a name and a value the person writes, at one of three scopes, which
 * every new process of a Thread the scope reaches gets in its environment. The account keeps each value encrypted, as a
 * grant of its vault (`@mako/protocol/borrow`, kind `env`), so a machine borrows it like any other secret: into memory,
 * never into the repository, a snapshot or a log.
 *
 * A value goes one way. Writing it (set or replace) and removing it are the only things anyone can do with it: every
 * listing, on every surface (a device, the web, an agent's tools), says the name, its scope, who wrote it and when, and
 * never the value. The one way a value leaves the account is to a place a Thread runs: a cloud machine for its Thread,
 * through a lease, and a device the person turned the project on for, for its own Threads (`VariablesTakenSchema`).
 *
 * Scopes, narrowest first; a narrower one wins a name over a wider one:
 *   - `thread`: one Thread, wherever it runs;
 *   - `project`: every Thread of one project (its repository);
 *   - `personal`: every Thread of the person's, in every project. It follows them, not the project.
 */

export const VARIABLE_SCOPES = ["thread", "project", "personal"] as const
export const VariableScopeSchema = z.enum(VARIABLE_SCOPES)
export type VariableScope = z.infer<typeof VariableScopeSchema>

/** Which scope wins a name: the lowest. */
export const VARIABLE_PRECEDENCE = { thread: 0, project: 1, personal: 2 } as const satisfies Record<VariableScope, number>

/** The borrowing scope each is kept at: a person's own variables are their account's. */
export const VARIABLE_GRANT_LEVEL = { thread: "thread", project: "project", personal: "account" } as const satisfies Record<VariableScope, "thread" | "project" | "account">

/** A name a shell exports: letters, digits and underscores, not starting with a digit. */
export const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

/**
 * Names a Thread's shell and Mako need for themselves: changing one would break the agent's own shell, its commits'
 * identity or Mako's tools, so they can't be set. `MAKO_` names are all Mako's.
 */
export const RESERVED_VARIABLES: ReadonlySet<string> = new Set([
  "PATH", "HOME", "SHELL", "USER", "LOGNAME", "TMPDIR", "PWD", "OLDPWD", "BASH_ENV", "ENV", "IFS", "PS4", "SHELLOPTS", "BASHOPTS",
  "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH",
  "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_DIR", "GIT_WORK_TREE",
])
const RESERVED_PREFIX = "MAKO_"

/** Why `name` can't be a variable's, or undefined when it can. */
export function variableNameProblem(name: string): string | undefined {
  if (!VARIABLE_NAME.test(name)) return "A name is letters, digits and underscores, up to 64, not starting with a digit"
  if (name.startsWith(RESERVED_PREFIX)) return `${RESERVED_PREFIX} names are Mako's own`
  if (RESERVED_VARIABLES.has(name)) return `${name} is the shell's own; a Thread needs it as it is`
  return undefined
}

/** The longest value, in characters: what a shell exports as one word. A key file belongs in a carried file instead. */
export const VARIABLE_VALUE_MAX = 4_096

/** Why `value` can't be a variable's, or undefined when it can: one line, not empty, at most `VARIABLE_VALUE_MAX`. */
export function variableValueProblem(value: string): string | undefined {
  if (value.length === 0) return "A value can't be empty; delete the variable instead"
  if (value.length > VARIABLE_VALUE_MAX) return `A value is at most ${VARIABLE_VALUE_MAX} characters`
  if (/[\0\n]/.test(value)) return "A value is one line; a key file belongs in a carried file"
  return undefined
}

export const VariableNameSchema = z.string().superRefine((name, context) => {
  const problem = variableNameProblem(name)
  if (problem) context.addIssue({ code: "custom", message: problem })
})

const Id = z.string().min(1).max(128)

/** Who last wrote a variable: one of the person's devices (by its name), the web, or Mako itself. */
export const VariableWriterSchema = z.lazy(() => z.object({ kind: z.enum(["device", "web", "mako"]), name: z.string().max(100).optional() }).strict())
export type VariableWriter = z.infer<typeof VariableWriterSchema>

/** One variable as every listing gives it: never its value. */
export const VariableListingSchema = z.lazy(() =>
  z
    .object({
      name: z.string(),
      scope: VariableScopeSchema,
      /** The Thread a `thread` variable is for. */
      thread: Id.optional(),
      updatedAt: z.number().int().nonnegative(),
      updatedBy: VariableWriterSchema,
      /**
       * The running Threads holding this variable now, and how many of them hold its newest value: after a replace,
       * `current` catches up with `threads` as each machine takes it, within seconds.
       */
      reach: z.object({ threads: z.number().int().nonnegative(), current: z.number().int().nonnegative() }).strict().optional(),
    })
    .strict()
)
export type VariableListing = z.infer<typeof VariableListingSchema>

/**
 * What `GET <list>?repository=<url>[&thread=<id>]` answers: the person's own variables, the project's when a
 * repository is named, and a Thread's when one is. `local`: this project's devices that take its variables for their
 * own Threads (`VariablesLocalSchema`).
 */
export const VariablesAnswerSchema = z.lazy(() =>
  z.object({ variables: z.array(VariableListingSchema), local: z.object({ devices: z.array(Id) }).strict().optional() }).strict()
)
export type VariablesAnswer = z.infer<typeof VariablesAnswerSchema>

/** Writes one variable, replacing any of its name at its scope. `repository` for a project's, `thread` for a Thread's. */
export const VariablePutSchema = z.lazy(() =>
  z
    .object({
      name: VariableNameSchema,
      scope: VariableScopeSchema,
      repository: z.string().max(300).optional(),
      thread: Id.optional(),
      value: z.string().superRefine((value, context) => {
        const problem = variableValueProblem(value)
        if (problem) context.addIssue({ code: "custom", message: problem })
      }),
    })
    .strict()
    .superRefine((put, context) => {
      if (put.scope === "project" && !put.repository) context.addIssue({ code: "custom", path: ["repository"], message: "A project's variable names its repository" })
      if (put.scope === "thread" && !put.thread) context.addIssue({ code: "custom", path: ["thread"], message: "A Thread's variable names its Thread" })
    })
)
export type VariablePut = z.infer<typeof VariablePutSchema>

export const VariablePutAnswerSchema = z.lazy(() => z.object({ variable: VariableListingSchema }).strict())
export const VariableRemoveAnswerSchema = z.lazy(() => z.object({ removed: z.boolean() }).strict())

/** A device turns its own Threads of a project on (or off) for the project's and the person's variables. */
export const VariablesLocalSchema = z.lazy(() => z.object({ repository: z.string().max(300), on: z.boolean() }).strict())
export const VariablesLocalAnswerSchema = z.lazy(() => z.object({ devices: z.array(Id) }).strict())

/**
 * A device that turned a project on, taking the variables for its own Threads of it: the only answer anywhere that holds
 * values, given only to that device, each through a lease of the account's lease log. Its host keeps them in memory and
 * gives them to the processes it starts; nothing it shows or answers holds them.
 */
export const VariablesTakeSchema = z.lazy(() => z.object({ repository: z.string().max(300), thread: Id.optional() }).strict())
export const VariablesTakenSchema = z.lazy(() =>
  z
    .object({
      variables: z.record(z.string().regex(VARIABLE_NAME), z.string().max(VARIABLE_VALUE_MAX)),
      /** Each value's version (its SHA-256), to know when one changed without comparing values. */
      versions: z.record(z.string().regex(VARIABLE_NAME), z.string().max(80)),
    })
    .strict()
)
export type VariablesTaken = z.infer<typeof VariablesTakenSchema>

export const VARIABLES_PATHS = {
  list: (account: string) => `/v1/accounts/${encodeURIComponent(account)}/variables`,
  local: (account: string) => `/v1/accounts/${encodeURIComponent(account)}/variables/local`,
  take: (account: string) => `/v1/accounts/${encodeURIComponent(account)}/variables/take`,
} as const

/** The variables in effect, one per name: the narrowest scope's; ties (two Threads' of one name) keep the first. */
export function variablesInEffect<Entry extends { name: string; scope: VariableScope }>(entries: readonly Entry[]): Map<string, Entry> {
  const effect = new Map<string, Entry>()
  for (const entry of entries) {
    const held = effect.get(entry.name)
    if (!held || VARIABLE_PRECEDENCE[entry.scope] < VARIABLE_PRECEDENCE[held.scope]) effect.set(entry.name, entry)
  }
  return effect
}

/**
 * A value shorter than this isn't hidden in text: hiding `true` or `8080` would cut ordinary words out of every
 * transcript, and a value that short is guessed anyway.
 */
export const REDACT_MIN_CHARS = 6

/** How a hidden value reads in text: its name, never any of it. */
export function hiddenValue(name: string): string {
  return `[${name} hidden]`
}

/**
 * Hides each value in `text` behind its name (`hiddenValue`), the longest first so a value inside another hides as the
 * longer one. Values shorter than `REDACT_MIN_CHARS` stay as they are. Answers `text` itself when nothing is hidden.
 */
export function redactValues(text: string, values: ReadonlyArray<{ name: string; value: string }>): string {
  if (!text) return text
  let out = text
  for (const { name, value } of [...values].filter((each) => each.value.length >= REDACT_MIN_CHARS).sort((left, right) => right.value.length - left.value.length)) {
    if (out.includes(value)) out = out.split(value).join(hiddenValue(name))
  }
  return out
}
