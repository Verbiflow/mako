import { randomUUID } from "node:crypto"
import { z } from "zod"
import type { BrowserConnection } from "./browser-connection.js"
import { BrowserFault } from "./contracts/browser-control.js"
import type { JsonObject } from "./json.js"

// The page never sees the guard, and the guard never reads a keystroke, field
// value or selection. Only counters and flags leave the isolated world.
const install = (generation: string) => `(()=>{
  const key=Symbol.for('mako.input');
  if(!globalThis[key]){
    // An edit already in progress at attachment has no observable start.
    const initial=document.activeElement;
    let unobserved=Boolean(document.hasFocus() && (initial?.isContentEditable || initial?.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=password],[type=url],[type=tel])')));
    let composing=false, focus=0, route=location.href, revision=0;
    const listen=(type,fn)=>addEventListener(type,fn,true);
    listen('compositionstart',()=>composing=true);
    listen('compositionend',()=>{composing=false;unobserved=false});
    listen('focusin',()=>focus++);
    listen('focusout',()=>{focus++;unobserved=false});
    globalThis[key]=()=>{
      if(route!==location.href){route=location.href; revision++}
      const viewport=visualViewport;
      return {generation:${JSON.stringify(generation)},revision,focus,composing:composing||unobserved,
        frame:/^(IFRAME|FRAME|OBJECT|EMBED)$/.test(document.activeElement?.tagName),
        geometry:[innerWidth,innerHeight,scrollX,scrollY,devicePixelRatio,viewport?.scale,viewport?.offsetLeft,viewport?.offsetTop].join(',')};
    };
  }
  return globalThis[key]();
})()`
const check = "globalThis[Symbol.for('mako.input')]?.()"
const frame = z.lazy(() => z.object({ frameTree: z.object({ frame: z.object({ id: z.string() }) }) }))
const world = z.lazy(() => z.object({ executionContextId: z.number() }))
const proof = z.lazy(() => z.object({
  generation: z.string(),
  revision: z.number(),
  focus: z.number(),
  composing: z.boolean(),
  frame: z.boolean(),
  geometry: z.string(),
}))
const proofReply = z.lazy(() => z.object({ result: z.object({ value: proof }) }))
export type PageProof = z.infer<typeof proof>

export function staleInput(): never {
  throw new BrowserFault({
    code: "stale-target", outcome: "not-dispatched",
    message: "The page, route, field or view changed. Observe this exact tab again before acting.",
  })
}

/** A context ID can be reused after a renderer swap. The nonce lives only in
 * the original document. An absent guard can be installed by a read, never by input. */
export class PageInput {
  private constructor(
    private readonly connection: BrowserConnection,
    private readonly sessionId: string,
    readonly frameId: string,
    private readonly contextId: number,
    readonly initial: PageProof
  ) {}

  static async watch(connection: BrowserConnection, sessionId: string, signal: AbortSignal) {
    const send = (method: string, params: JsonObject) => connection.send(method, params, signal, sessionId)
    const frameId = frame.parse(await send("Page.getFrameTree", {})).frameTree.frame.id
    const context = world.parse(await send("Page.createIsolatedWorld", { frameId, worldName: "mako.input" }))
    const initial = await readProof(connection, sessionId, context.executionContextId, install(randomUUID()), signal)
    return new PageInput(connection, sessionId, frameId, context.executionContextId, initial)
  }

  async current(signal: AbortSignal) {
    const current = await readProof(this.connection, this.sessionId, this.contextId, check, signal)
    if (current.generation !== this.initial.generation || current.revision !== this.initial.revision) staleInput()
    if (current.composing || current.frame)
      throw new BrowserFault({
        code: "target-busy", outcome: "not-dispatched",
        message: current.composing
          ? "Someone may be composing text in this tab. Wait for them to finish or leave the field, then observe it again."
          : "Focus is inside an embedded frame whose composition cannot be checked. Observe the exact frame before acting.",
      })
    return current
  }
}

async function readProof(connection: BrowserConnection, sessionId: string, contextId: number, expression: string, signal: AbortSignal) {
  const reply = await connection.send("Runtime.evaluate", { contextId, expression, returnByValue: true }, signal, sessionId)
  const parsed = proofReply.safeParse(reply)
  if (!parsed.success) staleInput()
  return parsed.data.result.value
}
