/**
 * The one opt-in for a script that sends to a real model or a real harness account: the person's sign-ins copied into
 * a scratch home or a packaged app, a shell's API key, a hosted free model, or a harness run in their own home. Each
 * costs their quota and can leave sessions in their accounts, so none runs unless `MAKO_REAL_MODELS=1` is set by the
 * person. Agents never set it: they prove a change with a scripted model or a sealed home (`scripts/scripted-model.ts`,
 * `scripts/harness-sandbox.ts`). A suite that chains a real-model script passes it `--if-real-models`, so the chain
 * skips that part with a line and goes on (`npm run test:live`); without the flag the chain stops at the refusal, which
 * says what it would send. `scripts/test-real-model-guard.ts` holds each refusal and skip.
 */
import { basename } from "node:path"

export const REAL_MODELS_VARIABLE = "MAKO_REAL_MODELS"
/** The flag a chained suite passes so a real-model part skips, rather than fails, without the opt-in. */
export const IF_REAL_MODELS_FLAG = "--if-real-models"

/** Whether the person opted in to real models for this run. */
export function realModelsAllowed(env = process.env) {
  return env[REAL_MODELS_VARIABLE] === "1"
}

/** This run's script, as a refusal names it when the caller doesn't. */
export function scriptName() {
  return basename(process.argv[1] ?? "this script")
}

/** Why a run was refused, and the one thing that runs it. */
function refusal(sends) {
  return `it sends ${sends}. It runs only with ${REAL_MODELS_VARIABLE}=1, which the person sets for a run of their own; agents never do.`
}

/**
 * Called first in a script that sends to a real model, before it builds, starts or reads anything: without the opt-in
 * it refuses (exit 1) and sends nothing. Run with `--if-real-models`, as a chain runs it, it says it skipped and exits
 * 0. With the opt-in it takes the flag out of `process.argv`, so the script's own arguments read as they did.
 * `sends` says what it would send and where, as "two prompts to the person's Devin account".
 */
export function requireRealModels(suite, sends) {
  const chained = process.argv.indexOf(IF_REAL_MODELS_FLAG)
  if (chained !== -1) process.argv.splice(chained, 1)
  if (realModelsAllowed()) return
  if (chained !== -1) {
    console.log(`${suite}: skipped, it sends ${sends} (${REAL_MODELS_VARIABLE}=1 runs it)`)
    process.exit(0)
  }
  console.error(`${suite}: refused, ${refusal(sends)}`)
  process.exit(1)
}

/**
 * For the real-model part of a script that is otherwise stand-ins: whether to run it. Without the opt-in it says
 * which part it skipped and why, and the rest of the script goes on.
 */
export function realModelsFor(part, sends) {
  if (realModelsAllowed()) return true
  console.log(`${part}: skipped, it sends ${sends} (${REAL_MODELS_VARIABLE}=1 runs it)`)
  return false
}

/**
 * Throws rather than exits, for a shared helper a script reaches mid-run (`readPersonSignIns`, `openCodeFreeModels`,
 * `shellApiKey`): the script's own cleanup still runs, and nothing has been sent. Every way a script reaches a real
 * model goes through one of those, so this is where the opt-in holds whichever suite, chain or CI job ran it.
 */
export function assertRealModels(what, sends, env = process.env) {
  if (!realModelsAllowed(env)) throw new Error(`${scriptName()}: refused ${what}: ${refusal(sends)}`)
}

/**
 * An API key from this shell, for a script that sends with it (`CURSOR_API_KEY`, `OPENAI_API_KEY`): the one way a
 * script reads one, so a key a Thread's shell happens to hold is never spent without the opt-in. Undefined when the
 * shell has none.
 */
export function shellApiKey(name, sends) {
  assertRealModels(`a run with this shell's ${name}`, sends)
  return process.env[name] || undefined
}
