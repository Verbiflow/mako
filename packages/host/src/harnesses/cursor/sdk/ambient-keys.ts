/**
 * The places besides `CURSOR_API_KEY` where the Cursor SDK finds a key of its own when a call names none: SDK 1.5.6
 * reads `GROK_BUILD_API_KEY`, then `CURSOR_API_KEY`, then the file `CURSOR_API_KEY_FILE` names (else
 * `/run/cursor/secrets/CURSOR_API_KEY`), then `CURSOR_SERVICE_ACCOUNT_KEY`, and only then the signed-in key Mako shows
 * as the default account; the auth-token and `GROK_BUILD_*` names are read the same way. One of them left in the
 * environment of a person who never chose it would run their sessions on another account while Settings names the
 * one they chose. Mako decides the key (`CursorSdkAuth.resolve`) and hands it over as `CURSOR_API_KEY`, so these never
 * reach the SDK. They're the names the SDK itself keeps from its agent's commands (its credential list):
 * `test-cursor-ambient-keys.ts` holds this list to the bundled SDK's.
 */
export const CURSOR_AMBIENT_KEYS = [
  "CURSOR_API_KEY_FILE",
  "CURSOR_AUTH_TOKEN",
  "CURSOR_AUTH_TOKEN_FILE",
  "CURSOR_SERVICE_ACCOUNT_KEY",
  "GROK_BUILD_API_KEY",
  "GROK_BUILD_API_KEY_FILE",
  "GROK_BUILD_AUTH_TOKEN",
  "GROK_BUILD_AUTH_TOKEN_FILE",
  "GROK_BUILD_SERVICE_ACCOUNT_KEY",
] as const

/**
 * A key file's place when no variable names one; pointed at a path that is never a file, the SDK finds none there,
 * so a machine that has `/run/cursor/secrets/CURSOR_API_KEY` still runs the account Mako chose.
 */
const NO_KEY_FILE = "/dev/null"

/** `env` without the SDK's other key sources (`CURSOR_AMBIENT_KEYS`): only the key Mako named, or the signed-in one. */
export function withoutAmbientKeys(env: NodeJS.ProcessEnv): void {
  for (const name of CURSOR_AMBIENT_KEYS) delete env[name]
  env.CURSOR_API_KEY_FILE = NO_KEY_FILE
}
