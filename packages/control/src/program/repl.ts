import { parse, type Pattern, type Program } from "acorn"
import type { Runtime } from "node:inspector"
import { Session } from "node:inspector/promises"
import { constants, createContext, type Context } from "node:vm"
import { z } from "zod"
import { ControlFault, controlFaultData } from "../control/fault.js"
import type { controlClient } from "../control/client.js"
import { PresentationSchema } from "../control/present.js"
import type { checkpointTask, recallTask } from "./task-state.js"
import type { JsonValue } from "../json.js"

interface ReplBindings {
  control: ReturnType<typeof controlClient> & {
    rewriteDocumentation(): Promise<void>
  }
  state: Record<string, JsonValue>
  console: { log(...values: unknown[]): void }
  emitImage(value: JsonValue): void
  artifacts: {
    save(name: string, value: JsonValue): { path: string; bytes: number }
  }
  setTimeout: typeof setTimeout
  clearTimeout: typeof clearTimeout
  Buffer: typeof Buffer
  checkpoint(
    value: Record<string, JsonValue>
  ): ReturnType<typeof checkpointTask>
  recall(): ReturnType<typeof recallTask>
}

/** A program that failed to compile never ran, so nothing was dispatched. */
export function syntaxError(where: string): ControlFault {
  return new ControlFault(
    "syntax-error",
    `The program did not run: ${where}. Nothing was dispatched; fix the source and run it again.`,
    "not-dispatched"
  )
}

const functionNodes = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
])
const SyntaxNodeSchema = z.lazy(() => z.looseObject({ type: z.string() }))
function returnsAtTopLevel(node: z.infer<typeof SyntaxNodeSchema>): boolean {
  if (node.type === "ReturnStatement") return true
  if (functionNodes.has(node.type)) return false
  return Object.values(node).some((child) =>
    (Array.isArray(child) ? child : [child]).some((item) => {
      const parsed = SyntaxNodeSchema.safeParse(item)
      return parsed.success && returnsAtTopLevel(parsed.data)
    })
  )
}

function boundNames(pattern: Pattern): string[] {
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name]
    case "ObjectPattern":
      return pattern.properties.flatMap((property) =>
        boundNames(property.type === "RestElement" ? property.argument : property.value)
      )
    case "ArrayPattern":
      return pattern.elements.flatMap((element) => (element ? boundNames(element) : []))
    case "AssignmentPattern":
      return boundNames(pattern.left)
    case "RestElement":
      return boundNames(pattern.argument)
    case "MemberExpression":
      return []
  }
}

/**
 * V8's REPL mode redeclares a name only with the same keyword, so `let x` after
 * an earlier cell's `const x` would not compile: top-level const becomes let.
 * A top-level return (the CLI's program style) makes the cell an async function
 * body whose value is the returned one; its bindings stay local to that cell.
 * Source the parser rejects is left for V8 to report. `lexical` names the
 * cell's top-level let and const bindings.
 */
export function replCell(source: string): ReplCell {
  let program: Program
  try {
    program = parse(source, {
      ecmaVersion: "latest",
      sourceType: "script",
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
    })
  } catch {
    return { expression: source, lexical: [] }
  }
  if (program.body.some((node) => returnsAtTopLevel(SyntaxNodeSchema.parse(node))))
    return { expression: `await (async () => {\n${source}\n})()`, lexical: [] }
  let expression = source
  const lexical = new Set<string>()
  for (const node of [...program.body].reverse()) {
    if (node.type !== "VariableDeclaration" || node.kind === "var") continue
    for (const declarator of node.declarations)
      for (const name of boundNames(declarator.id)) lexical.add(name)
    if (node.kind === "const")
      expression = `${expression.slice(0, node.start)}let${expression.slice(node.start + "const".length)}`
  }
  return { expression, lexical: [...lexical] }
}
export type ReplCell = { expression: string; lexical: string[] }

const PRESENT_VALUE = "mako.control.presentValue"
const shownSchema = z.lazy(() => z.union([
  z.object({ text: z.string() }).strict(),
  z.object({ json: z.string().optional() }).strict(),
]))
/** Receives a cell's value, whatever the program built. */
const showValue = z.function({ input: [z.unknown()], output: shownSchema }).implement((value) => {
  let text: string | undefined
  try {
    text = PresentationSchema.safeParse(value).data
  } catch {
    text = undefined
  }
  return text ? { text } : { json: JSON.stringify(value) }
})

/** V8 owns REPL syntax, lexical bindings and top-level await. Source changes are
 * limited to replCell. No inspector listener or network port. This is trusted
 * code, not an OS sandbox. */
export class ControlRepl {
  private readonly inspector = new Session()
  private readonly ready: Promise<number>
  private sequence = 0
  private context?: Context

  constructor(globals: ReplBindings) {
    this.inspector.connect()
    this.ready = (async () => {
      let contextId: number | undefined
      const created = ({
        params,
      }: {
        params: { context: { name: string; id: number } }
      }) => {
        if (params.context.name === "mako-control")
          contextId = params.context.id
      }
      this.inspector.on("Runtime.executionContextCreated", created)
      try {
        await this.inspector.post("Runtime.enable")
        this.context = createContext(
          {
            ...globals,
            process,
            fetch,
            URL,
            URLSearchParams,
            TextEncoder,
            TextDecoder,
            AbortController,
            AbortSignal,
            structuredClone,
            performance,
            setInterval,
            clearInterval,
            setImmediate,
            clearImmediate,
            queueMicrotask,
            [Symbol.for(PRESENT_VALUE)]: showValue,
          },
          {
            name: "mako-control",
            // Node's own loader preserves import() for trusted scripts. The worker
            // is still the cancellation boundary; vm is not a security boundary.
            importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
          }
        )
        if (contextId === undefined)
          throw new Error("Control REPL context was not created")
        return contextId
      } finally {
        this.inspector.off("Runtime.executionContextCreated", created)
      }
    })()
  }

  /** A cell's value: the text it prints as, or JSON when it has no printed form. */
  async evaluate(source: string): Promise<{ text: string } | { value: JsonValue }> {
    const contextId = await this.ready
    if (!this.context) throw new Error("Control REPL context was lost")
    const objectGroup = `mako-cell-${++this.sequence}`
    const cell = replCell(source)
    try {
      // A cell that throws before reaching its own `let x` leaves x hoisted
      // but uninitialized for every later cell: reading it says "not defined"
      // and assigning throws "Cannot access 'x' before initialization".
      // Declared first, x is undefined until the cell assigns it. A conflict
      // with a var, function or class is left for the cell to report.
      if (cell.lexical.length)
        await this.inspector.post("Runtime.evaluate", {
          expression: `let ${cell.lexical.join(", ")};`,
          contextId,
          replMode: true,
          objectGroup,
        } satisfies Runtime.EvaluateParameterType & { replMode: boolean })
      const evaluation: Runtime.EvaluateParameterType & { replMode: boolean } =
        {
          expression: cell.expression,
          contextId,
          replMode: true,
          awaitPromise: true,
          objectGroup,
        }
      const evaluated = await this.inspector.post(
        "Runtime.evaluate",
        evaluation
      )
      if (evaluated.exceptionDetails) {
        const exception = evaluated.exceptionDetails.exception
        const detail = exception?.objectId
          ? (
              await this.inspector.post("Runtime.callFunctionOn", {
                objectId: exception.objectId,
                functionDeclaration:
                  "function() { return {message: String(this.message ?? this), code: this.code, outcome: this.outcome}; }",
                returnByValue: true,
                objectGroup,
              })
            ).result.value
          : {
              message: String(
                exception?.value ?? evaluated.exceptionDetails.text
              ),
            }
        const parsed = z.object({ message: z.string() }).safeParse(detail)
        const message = parsed.success
          ? parsed.data.message
          : "Control REPL evaluation failed"
        // A cell that failed to compile has no stack frame of its own; one
        // that threw a SyntaxError while running (JSON.parse, eval) has.
        const details = evaluated.exceptionDetails
        // A declaration conflict fails while the cell's bindings are created,
        // before its first statement, though V8 reports a frame for it.
        const conflict = /has already been declared/.test(message)
        if (
          exception?.className === "SyntaxError" &&
          (conflict ||
            !details.stackTrace?.callFrames.some(
              (frame) => frame.scriptId === details.scriptId
            ))
        )
          throw syntaxError(
            `${message} (line ${details.lineNumber + 1})${conflict ? ". An earlier cell declared it with var, function or class; assign to it instead, or use another name" : ""}`
          )
        const fault = controlFaultData(detail)
        throw fault
          ? new ControlFault(fault.code, message, fault.outcome)
          : new Error(message)
      }
      const result = evaluated.result
      if (result.type === "undefined") return { value: null }
      if (result.type === "string" && result.value !== "")
        return { text: z.string().parse(result.value) }
      if (result.objectId) {
        // The SDK's printed forms and compact toJSON views, never private
        // handle fields or the full accessibility tree.
        const shown = await this.inspector.post("Runtime.callFunctionOn", {
          objectId: result.objectId,
          functionDeclaration: `function() { return globalThis[Symbol.for("${PRESENT_VALUE}")](this); }`,
          returnByValue: true,
          objectGroup,
        })
        if (shown.exceptionDetails)
          throw new Error(
            "Program output is not JSON. Print a compact value with console.log instead."
          )
        const value = shownSchema.parse(shown.result.value)
        if ("text" in value) return value
        return {
          value:
            value.json === undefined
              ? null
              : z.json().parse(JSON.parse(value.json)),
        }
      }
      if (result.unserializableValue)
        throw new Error(
          `Program output is not JSON (${result.unserializableValue}). Print a string instead.`
        )
      return { value: z.json().parse(result.value ?? null) }
    } finally {
      await this.inspector.post("Runtime.releaseObjectGroup", { objectGroup })
    }
  }
}
