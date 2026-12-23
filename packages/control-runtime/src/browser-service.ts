import { webBrowserCandidate } from "@mako/control/control"
import { loopbackEndpoint } from "./contracts/control-preview-frames.js"
import { LivePointer, type LivePointerSample } from "./live-pointer.js"
import { BrowserCapture, transportTap, type BrowserFrame, type CaptureSize, type ScreencastSink } from "./browser-capture.js"
import { PageInput, staleInput, type PageProof } from "./browser-input.js"
import { BrowserFocus } from "./browser-focus.js"
import { BrowserRecordings } from "./browser-recording.js"
import { BrowserPreferences } from "./browser-preference.js"
import {
  asideSelectionGuidance,
  tabInterruption,
} from "./browser-compatibility.js"
import { createHash, randomUUID } from "node:crypto"
import { copyFile, mkdtemp, stat, writeFile } from "node:fs/promises"
import { basename, dirname, isAbsolute, join } from "node:path"
import { z } from "zod"
import { imageSize } from "image-size"
import { heavy } from "./heavy-packages.js"
import {
  BrowserConnection,
  type DispatchGuard,
  type BrowserProtocolEvent,
  type BrowserStall,
} from "./browser-connection.js"
import {
  navigatePage,
  pageMetrics,
  screenshotGeometry,
  type ElementBox,
} from "./browser-page.js"
import {
  AccessibilityNodeSchema,
  scopeAccessibilityNodes,
  browserObservation,
  OBSERVATION_BUDGET_BYTES,
} from "./browser-observation.js"
import { localBrowsers, type LocalBrowser } from "./browser-discovery.js"
import { DESK_OUTSIDE_ORIGIN } from "./desk-browser-registration.js"
import { EXTENSION_SESSION_GONE } from "./browser-extension-protocol.js"
import { InstalledBrowsers } from "./browser-installed.js"
import { MACHINE_CAPTURE_PAGES } from "./machine-capture.js"
import { inScope, isExactName, scopeLabel } from "@mako/control/control/scope"
import {
  BrowserFault,
  browserCommandEffect,
  type BrowserCommand,
  type BrowserControlStatus,
  type BrowserTarget,
  type KeyModifierSchema,
} from "./contracts/browser-control.js"
import type { JsonObject, JsonValue } from "./json.js"

const targetInfo = z.lazy(() => z.object({
  openerId: z.string().optional(),
  makoOwner: z.string().optional(),
  makoTaskLifetime: z.boolean().optional(),
  targetId: z.string(),
  type: z.string(),
  title: z.string(),
  url: z.string(),
}))
const targetsResult = z.lazy(() => z.object({ targetInfos: z.array(targetInfo) }))
const targetReply = z.lazy(() => z.object({ targetInfo }))
const targetConfirmed = z.lazy(() => z.object({ result: z.object({ value: z.literal(true) }) }))
const optionResult = z.lazy(() => z.object({
  result: z.object({ value: z.union([
    z.object({ refused: z.string() }),
    z.object({ value: z.string(), label: z.string() }),
  ]) }),
}))
const sessionResult = z.lazy(() => z.object({ sessionId: z.string() }))
const layoutViewport = z.lazy(() => {
  const box = z.object({ clientWidth: z.number().positive(), clientHeight: z.number().positive() })
  return z.object({ cssVisualViewport: box.optional(), cssLayoutViewport: box.optional() })
})
/**
 * Chrome's and the extension's words for a debugger session that no longer
 * exists while its tab may live on, as when Chromium detaches an extension
 * from a page that embeds another extension's frame.
 */
const SESSION_GONE = ["Session with given id not found", "Detached while handling command", EXTENSION_SESSION_GONE]
const sessionGone = (message: string) => SESSION_GONE.some((words) => message.includes(words))
const TARGET_GONE = /No target with given id|Target closed/i
/** `Browser.getVersion`: its user agent says whether the browser is headless. */
const browserVersion = z.lazy(() => z.object({ userAgent: z.string() }))
const pointResult = z.lazy(() => z.object({
  result: z.object({
    value: z.union([
      z.object({ x: z.number(), y: z.number() }),
      z.object({ blocked: z.literal("covered"), by: z.string() }),
      z.object({ blocked: z.literal("hidden"), why: z.string() }),
    ]),
  }),
}))
/** How long a click waits for its element to be hit-testable: an overlay fading out, a menu opening. */
const POINT_SETTLE_MS = 1_500
/**
 * Scroll the element into view and find a point on it that receives the
 * click: its centre, else the nearest of a 5×5 grid over its visible part.
 * Says what covers it, or why it shows nothing, instead of guessing.
 */
const POINT_FUNCTION = `function(){
if(!this.isConnected)throw Error('Element detached: observe again');
const describe=(e)=>{if(!e)return 'nothing on the page';const tag='<'+e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+(typeof e.className==='string'&&e.className.trim()?'.'+e.className.trim().split(/\\s+/).slice(0,2).join('.'):'')+'>';const role=e.getAttribute('role');const label=(e.getAttribute('aria-label')||e.getAttribute('title')||e.innerText||'').replace(/\\s+/g,' ').trim().slice(0,60);const modal=e.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]');const within=modal&&modal!==e?' inside '+(modal.getAttribute('aria-label')?'dialog "'+modal.getAttribute('aria-label')+'"':'a dialog'):'';return tag+(role?' role='+role:'')+(label?' "'+label+'"':'')+within};
this.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
const r=this.getBoundingClientRect();
if(!r.width||!r.height){for(let e=this;e;e=e.parentElement)if(getComputedStyle(e).display==='none')return {blocked:'hidden',why:e===this?'is display:none':'is inside '+describe(e)+', which is display:none'};return {blocked:'hidden',why:'has no size'}}
const style=getComputedStyle(this);
if(style.visibility!=='visible')return {blocked:'hidden',why:'is visibility:'+style.visibility};
const left=Math.max(r.left,0),top=Math.max(r.top,0),right=Math.min(r.right,innerWidth),bottom=Math.min(r.bottom,innerHeight);
if(right<=left||bottom<=top)return {blocked:'hidden',why:'stays outside the viewport after scrolling'};
const root=this.getRootNode(),cx=(left+right)/2,cy=(top+bottom)/2,steps=[0.5,0.3,0.7,0.1,0.9],points=[];
for(const a of steps)for(const b of steps)points.push([left+(right-left)*a,top+(bottom-top)*b]);
points.sort((p,q)=>Math.hypot(p[0]-cx,p[1]-cy)-Math.hypot(q[0]-cx,q[1]-cy));
let cover=null;
for(const [x,y] of points){const hit=root.elementFromPoint(x,y);if(hit&&(hit===this||this.contains(hit)||hit.contains(this)))return {x,y};cover=cover||hit}
return {blocked:'covered',by:describe(cover)}}`
const boxResult = z.lazy(() => z.object({
  result: z.object({
    value: z.object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    }),
  }),
}))
const editableResult = z.lazy(() => z.object({
  result: z.object({
    value: z.object({ tag: z.string(), length: z.number(), secret: z.boolean().optional() }),
  }),
}))
const scrollResult = z.lazy(() => z.object({
  result: z.object({ value: z.object({ x: z.number(), y: z.number() }) }),
}))
const mainFrame = z.lazy(() => z.object({
  frame: z.object({ parentId: z.string().optional() }),
}))
const dialogOpening = z.lazy(() => z.object({
  type: z.string(),
  message: z.string().default(""),
  defaultPrompt: z.string().optional(),
  url: z.string().optional(),
}))
const requestEvent = z.lazy(() => z.object({ requestId: z.string() }))
const extensionDownloadSchema = z.lazy(() => z.object({
  id: z.number(),
  state: z.enum(["completed", "canceled", "inProgress"]),
  url: z.string(),
  path: z.string().nullable(),
  bytes: z.number(),
  error: z.string().nullable(),
}))

const downloadBegin = z.lazy(() => z.object({
  guid: z.string(),
  url: z.string().optional(),
  suggestedFilename: z.string().optional(),
}))
const downloadProgress = z.lazy(() => z.object({
  guid: z.string(),
  state: z.enum(["inProgress", "completed", "canceled"]),
  receivedBytes: z.number().optional(),
  totalBytes: z.number().optional(),
}))
const frameNode = z.lazy(() => z.object({
  frame: z.object({
    id: z.string(),
    parentId: z.string().optional(),
    url: z.string(),
    name: z.string().optional(),
    securityOrigin: z.string().optional(),
  }),
  childFrames: z.array(z.json()).optional(),
}))
const historyResult = z.lazy(() => z.object({
  currentIndex: z.number().int(),
  entries: z.array(z.object({ id: z.number().int(), url: z.string() })),
}))
const cookieList = z.lazy(() => z.object({
  cookies: z.array(
    z.looseObject({
      name: z.string(),
      value: z.string(),
      domain: z.string(),
      path: z.string(),
      expires: z.number().optional(),
      secure: z.boolean().optional(),
      httpOnly: z.boolean().optional(),
      sameSite: z.string().optional(),
    })
  ),
}))
const isolatedWorld = z.lazy(() => z.object({ executionContextId: z.number() }))
const pdfResult = z.lazy(() => z.object({ data: z.string() }))
/** A page check answers met or not and the milliseconds the page spent on it, or the selector's syntax error. */
const waitResult = z.lazy(() => z.object({
  result: z.object({
    value: z.union([z.object({ met: z.boolean(), ms: z.number().catch(0) }), z.string().transform((invalid) => ({ met: false, ms: 0, invalid }))]),
  }),
}))
const dragIntercepted = z.lazy(() => z.object({ data: z.json() }))
/** Waits poll from here: a hidden tab runs its own timers about once a
 * second, which would make every page-side poll a second late. */
const WAIT_POLL_MS = 50
/**
 * A page-side DOM wait answers after at most this long and is armed again with a fresh check: the safety net for a
 * condition met without a mutation (a stylesheet that shows hidden text), and for a tab whose timers run late or not
 * at all. Its own timer may not fire there, so the session also ends each arm, `DOM_WAIT_GRACE_MS` later.
 */
const DOM_WAIT_REARM_MS = 1000
const DOM_WAIT_GRACE_MS = 100
/**
 * Before a wheel: note each scroll and scroll end on the page from now on, in any scroller (capture sees the events
 * that don't bubble). Arming again drops an earlier arm.
 */
const SCROLL_ARM = "(()=>{const key=Symbol.for('mako.scroll');window[key]?.cancel();const state={scrolled:false,ended:false,wake:null};const onScroll=()=>{state.scrolled=true;state.ended=false};const onEnd=()=>{state.ended=true;state.wake?.()};const options={capture:true,passive:true};addEventListener('scroll',onScroll,options);addEventListener('scrollend',onEnd,options);state.cancel=()=>{removeEventListener('scroll',onScroll,options);removeEventListener('scrollend',onEnd,options);if(window[key]===state)delete window[key]};window[key]=state})()"
/** How long a wheel's scroll may take to settle before its position is read anyway. */
const SCROLL_SETTLE_MS = 250
/**
 * After a wheel: the page's scroll position once the scroll it started has ended (`scrollend`), at once when nothing
 * under the pointer can move that way (already at its edge), and after `SCROLL_SETTLE_MS` at most, as when the page
 * handles the wheel itself. A frame, a shadow root or a right-to-left box counts as able to move, so it is waited for.
 * Without the arm, or in a browser without `scrollend`, it watches the position every 16 ms as before.
 */
function scrollSettleScript(point: { x: number; y: number }, deltaX: number, deltaY: number): string {
  return `new Promise((resolve)=>{const read=()=>({x:window.scrollX,y:window.scrollY});const key=Symbol.for('mako.scroll');const state=window[key];const X=${point.x},Y=${point.y},DX=${deltaX},DY=${deltaY},CAP=${SCROLL_SETTLE_MS};if(!state||!('onscrollend' in window)){state?.cancel();let last=read(),changed=false;const start=performance.now();const tick=()=>{const now=read();if(now.x!==last.x||now.y!==last.y){changed=true;last=now;return setTimeout(tick,16)}if(changed||performance.now()-start>CAP)return resolve(now);setTimeout(tick,16)};return setTimeout(tick,16)}const can=(n)=>{if(DX!==0&&getComputedStyle(n).direction==='rtl')return true;return (DY>0&&n.scrollTop+n.clientHeight<n.scrollHeight-1)||(DY<0&&n.scrollTop>0)||(DX>0&&n.scrollLeft+n.clientWidth<n.scrollWidth-1)||(DX<0&&n.scrollLeft>0)};const movable=()=>{const root=document.scrollingElement||document.documentElement;for(let el=document.elementFromPoint(X,Y);el&&el!==root;el=el.parentElement){if(el.shadowRoot||/^(IFRAME|FRAME|EMBED|OBJECT)$/.test(el.tagName))return true;const style=getComputedStyle(el);if(/auto|scroll|overlay/.test(style.overflowX+' '+style.overflowY)&&can(el))return true}return !!root&&can(root)};let timer=0;const done=()=>{clearTimeout(timer);state.cancel();resolve(read())};if(state.ended||(!state.scrolled&&!movable()))return done();state.wake=done;timer=setTimeout(done,CAP)})`
}
/**
 * A caller's value as a literal in page script. JSON leaves `<`, `>`, `/` and the line separators as they are; escaping
 * them too keeps the value a plain string wherever the script ends up embedded.
 */
function scriptLiteral(value: string | null): string {
  return JSON.stringify(value).replace(/[<>/\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
}
/** A protocol error that says the page's document went away under a script: a navigation, not a failure. */
const CONTEXT_GONE = /context was destroyed|Cannot find (default )?(execution )?context|Inspected target navigated or closed/i

/**
 * A page script that checks a wait's selector and text once, at once: it needs no page timer, so a tab whose timers
 * don't run still answers it. It answers met or not with the page's time, or the selector's syntax error.
 */
function domLookScript(selector: string | null, text: string | null, hidden: boolean): string {
  return `(()=>{const began=performance.now();const wantSelector=${scriptLiteral(selector)};const wantText=${scriptLiteral(text)};const hidden=${hidden};let found;try{found=wantSelector===null?null:!!document.querySelector(wantSelector)}catch(e){return String(e.message)}const s=found===null?true:found!==hidden;const t=wantText===null?true:(!!document.body&&document.body.innerText.includes(wantText))!==hidden;return {met:s&&t,ms:performance.now()-began}})()`
}

/**
 * A page script for `wait` on a selector or text: checks once, then again on every DOM mutation, and resolves when
 * the condition holds or after `budgetMs`. A check that took the page `ms` is not run again within `2 * ms`, so the
 * text of a large page never takes more than a third of its time. Arming replaces any earlier arm, which a tab whose
 * timers don't run cannot end itself.
 */
function domWaitScript(selector: string | null, text: string | null, hidden: boolean, budgetMs: number): string {
  return `new Promise((resolve)=>{const key=Symbol.for('mako.wait');window[key]?.();const wantSelector=${scriptLiteral(selector)},wantText=${scriptLiteral(text)},hidden=${hidden};const check=()=>(wantSelector===null||!!document.querySelector(wantSelector)!==hidden)&&(wantText===null||(!!document.body&&document.body.innerText.includes(wantText))!==hidden);let cost=0,last=0,pending=0,done=false,observer,timer;const stop=()=>finish({met:false,ms:cost});const finish=(value)=>{if(done)return;done=true;observer?.disconnect();clearTimeout(timer);clearTimeout(pending);if(window[key]===stop)delete window[key];resolve(value)};const run=()=>{pending=0;const began=performance.now();let met;try{met=check()}catch(e){return finish(String(e.message))}last=performance.now();cost=last-began;if(met)finish({met:true,ms:cost})};window[key]=stop;run();if(done)return;observer=new MutationObserver(()=>{if(done||pending)return;const wait=last+2*cost-performance.now();if(wait<=0)run();else pending=setTimeout(run,wait)});observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true});timer=setTimeout(stop,${budgetMs})})`
}
interface DialogState {
  type: string
  message: string
  defaultPrompt?: string
  url?: string
  openedAt: number
}
interface DownloadState {
  guid: string
  url?: string
  suggestedFilename?: string
  state: "inProgress" | "completed" | "canceled"
  receivedBytes?: number
  totalBytes?: number
}
/** Targets that render a document and accept page-level input. */
const PAGE_TARGET_TYPES = new Set(["page", "iframe", "webview"])
const EVENT_ENTRY_LIMIT = 128
const EVENT_ENTRY_BYTES = 16_384
const MAX_PAGE_REFS = 20_000
type Modifier = z.infer<typeof KeyModifierSchema>
const MODIFIER_BITS = {
  Alt: 1,
  Control: 2,
  Meta: 4,
  Shift: 8,
} satisfies Record<Modifier, number>
const BUTTON_BITS = { left: 1, right: 2, middle: 4 } as const
interface KeySpec {
  key: string
  code: string
  keyCode: number
  text?: string
}
const NAMED_KEYS = new Map<string, KeySpec>([
  ["Enter", { key: "Enter", code: "Enter", keyCode: 13, text: "\r" }],
  ["Tab", { key: "Tab", code: "Tab", keyCode: 9 }],
  ["Escape", { key: "Escape", code: "Escape", keyCode: 27 }],
  ["Backspace", { key: "Backspace", code: "Backspace", keyCode: 8 }],
  ["Delete", { key: "Delete", code: "Delete", keyCode: 46 }],
  ["ArrowUp", { key: "ArrowUp", code: "ArrowUp", keyCode: 38 }],
  ["ArrowDown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40 }],
  ["ArrowLeft", { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 }],
  ["ArrowRight", { key: "ArrowRight", code: "ArrowRight", keyCode: 39 }],
  ["Home", { key: "Home", code: "Home", keyCode: 36 }],
  ["End", { key: "End", code: "End", keyCode: 35 }],
  ["PageUp", { key: "PageUp", code: "PageUp", keyCode: 33 }],
  ["PageDown", { key: "PageDown", code: "PageDown", keyCode: 34 }],
  ["Space", { key: " ", code: "Space", keyCode: 32, text: " " }],
  ...Array.from({ length: 12 }, (_, index): [string, KeySpec] => [
    `F${index + 1}`,
    { key: `F${index + 1}`, code: `F${index + 1}`, keyCode: 112 + index },
  ]),
])
const PUNCTUATION_CODES = new Map<string, [string, number]>([
  [";", ["Semicolon", 186]],
  ["=", ["Equal", 187]],
  [",", ["Comma", 188]],
  ["-", ["Minus", 189]],
  [".", ["Period", 190]],
  ["/", ["Slash", 191]],
  ["`", ["Backquote", 192]],
  ["[", ["BracketLeft", 219]],
  ["\\", ["Backslash", 220]],
  ["]", ["BracketRight", 221]],
  ["'", ["Quote", 222]],
])

function keySpec(name: string): KeySpec {
  const named = NAMED_KEYS.get(name)
  if (named) return named
  if ([...name].length !== 1)
    fault(
      "invalid-request",
      `Unknown key "${name}". Use one printable character or a named key such as Enter, Tab, Escape, Backspace, Delete, Arrow keys, Home, End, PageUp, PageDown, Space or F1-F12.`
    )
  const upper = name.toUpperCase()
  if (/^[A-Z]$/.test(upper))
    return {
      key: name,
      code: `Key${upper}`,
      keyCode: upper.charCodeAt(0),
      text: name,
    }
  if (/^[0-9]$/.test(name))
    return {
      key: name,
      code: `Digit${name}`,
      keyCode: name.charCodeAt(0),
      text: name,
    }
  const punctuation = PUNCTUATION_CODES.get(name)
  return {
    key: name,
    code: punctuation?.[0] ?? "",
    keyCode: punctuation?.[1] ?? 0,
    text: name,
  }
}
const KEY_GLYPHS = new Map([
  ["Enter", "⏎"], ["Tab", "⇥"], ["Backspace", "⌫"], ["Delete", "⌦"], ["Escape", "esc"], ["Space", "space"],
  ["ArrowUp", "↑"], ["ArrowDown", "↓"], ["ArrowLeft", "←"], ["ArrowRight", "→"], ["PageUp", "page up"], ["PageDown", "page down"],
])
/** How a recording's key hint names a key and its modifiers: "⌘A", "⇧⇥", "⏎". */
function keyLabel(name: string, modifiers: number) {
  const glyphs = (modifiers & MODIFIER_BITS.Control ? "⌃" : "") + (modifiers & MODIFIER_BITS.Alt ? "⌥" : "") +
    (modifiers & MODIFIER_BITS.Shift ? "⇧" : "") + (modifiers & MODIFIER_BITS.Meta ? "⌘" : "")
  const key = KEY_GLYPHS.get(name) ?? ([...name].length === 1 && modifiers ? name.toUpperCase() : name)
  return glyphs + key
}

function modifierMask(modifiers: readonly Modifier[] | undefined): number {
  return (modifiers ?? []).reduce((mask, name) => mask | MODIFIER_BITS[name], 0)
}

function visualViews(
  command: Extract<BrowserCommand, { target: BrowserTarget }>
): string[] {
  const points =
    command.action === "drag" ? [command.from, command.to] : "at" in command ? [command.at] : []
  return points.flatMap((point) => (point && "view" in point && point.view !== undefined ? [point.view] : []))
}

/** A negative answer from the select script precedes its first edit. */
class OptionRefusal extends BrowserFault {}

type BoundCommand = Extract<BrowserCommand, { target: BrowserTarget }>
type SendInput = (method: string, params: JsonObject, signal: AbortSignal, sent?: () => void) => Promise<JsonObject>

interface Binding {
  capture: BrowserCapture
  owner: string
  target: BrowserTarget
  connection: BrowserConnection
  sessionId: string
  focus: BrowserFocus
  lineage: string
  input?: PageInput
  inputReady: boolean
  readonly revoked: AbortController
  viewGeometry?: string
  pickRevision: number
  intentionalDetach?: boolean
  uncertain: boolean
  mutationRevision: number
  mutations: number
  running: number
  tail: Promise<void>
  /** Refs usable now: every node read since the last clear. */
  refs: Map<string, number>
  /** This document's ref for each DOM node it has shown; cleared only when the
   * document is replaced, so a ref always names one node. */
  refIds: Map<number, string>
  view?: string
  observation?: { token: string; digest: string; refs: string[] }
  events: BrowserProtocolEvent[]
  dialog: DialogState | null
  dialogPolicy: "ask" | "accept" | "dismiss"
  network: { enabled: boolean; inflight: Set<string> }
  downloadExports: Map<number, { directory: string; path?: string }>
  downloads: Map<string, DownloadState>
  /** People pointing at this tab through `borrow`; the owner's input waits for them. */
  borrowed: number
}
interface BrowserEntry {
  definition: LocalBrowser
  status: BrowserControlStatus
  connection?: BrowserConnection
  connecting?: Promise<BrowserConnection>
  connectAbort?: AbortController
  selections: Promise<void>
  endpoint?: string
}
interface OwnedTarget {
  owner: string
  browser: string
  tab: string
  connection: BrowserConnection
  browserContextId?: string
}
export type BrowserFocusPolicy = "lease" | "action" | "off"
export interface BrowserServiceOptions {
  preferencePath?: string
  defaultApplication?: () => Promise<string | undefined>
  /** The browser preferred until someone chooses one, such as a machine's own; it needs no setup. */
  defaultBrowser?: string
  focusPolicy?: BrowserFocusPolicy
  /** How long a browser has to acknowledge a capture's stop before its attachment is released; a test that holds that acknowledgement sets it. */
  captureStopMs?: number
  /**
   * How long an action keeps its tab visible after it ends (FOCUS_LINGER_MS by default), so the agent's next action,
   * wait or screenshot finds the page running at full speed. 0 restores the page as each action ends.
   */
  focusLingerMs?: number
  /** Why a command to the Mako Browser extension got no answer, as it says once asked (`BrowserConnection.onStall`). */
  onStall?: (stall: BrowserStall & { browser: string }) => void
}
const DOM_INPUT = new Set(["DOM.focus", "DOM.setFileInputFiles"])
const FOCUS_INPUT_ACTIONS: ReadonlySet<BrowserCommand["action"]> = new Set([
  "click",
  "hover",
  "drag",
  "scroll",
  "type",
  "press",
  "selectOption",
  "upload",
  "scrollIntoView",
])
/**
 * Actions that hold the tab visible while they run. A background tab is hidden: Chrome runs its timers about once a
 * second and draws no frames, so a wait for the page's own change took 975 ms where the page answered in 150, and a
 * headless Linux screenshot 2.7 s at the median and 16 s at p95 (scripts/bench-control-actions.ts). Reads that
 * aren't waits (observe, evaluate) don't take it, so reading never changes the page's visibility on its own.
 */
const FOCUS_ACTIONS: ReadonlySet<BrowserCommand["action"]> = new Set([
  ...FOCUS_INPUT_ACTIONS,
  "screenshot",
  "wait",
  "navigate",
  "history",
])
/** Long enough to cover the next call of a program, short enough that the page is hidden again between turns. */
const FOCUS_LINGER_MS = 1_500
function fault(
  code:
    | "target-closed"
    | "target-busy"
    | "target-covered"
    | "target-hidden"
    | "stale-target"
    | "invalid-request"
    | "disconnected"
    | "unavailable",
  message: string
): never {
  throw new BrowserFault({ code, message, outcome: "not-dispatched" })
}
function pageUrl(url: string, transport?: LocalBrowser["transport"]): string {
  const parsed = z.string().url().safeParse(url).success
    ? new URL(url)
    : fault(
        "invalid-request",
        `"${url}" is not a URL. Navigation supports http, https, about and data URLs.`
      )
  if (!["http:", "https:", "about:", "data:"].includes(parsed.protocol))
    fault(
      "invalid-request",
      "Navigation supports http, https, about and data URLs."
    )
  if (parsed.protocol === "data:" && transport === "extension")
    fault(
      "invalid-request",
      "This browser is connected through the Mako extension, and Chrome does not let extensions open data: URLs. Serve the page over http, or navigate to about:blank and write the page with tab.evaluate()."
    )
  return parsed.href
}

function browserStatus(
  definition: LocalBrowser,
  connection: BrowserControlStatus["connection"]
): BrowserControlStatus {
  const status: BrowserControlStatus = {
    id: definition.id,
    name: definition.name,
    connection: definition.setupRequired
      ? { status: "setup-required" }
      : connection,
  }
  if (definition.applicationPath)
    status.applicationPath = definition.applicationPath
  if (definition.icon) status.icon = definition.icon
  if (definition.product) status.product = definition.product
  if (definition.profileName) status.profileName = definition.profileName
  if (definition.transport) status.transport = definition.transport
  if (definition.transport === "extension" && definition.product === "Aside")
    status.guidance = asideSelectionGuidance
  if (definition.kind === "desk")
    status.guidance = definition.fixture
      ? "A fixture desk on its own profile: its host refuses every write, provider call and process before it runs, so pages here only read. It refuses URLs outside its own origin."
      : "A live client of the real Mako app, not a sandbox: its clicks and edits change real conversations and settings. It refuses URLs outside its own origin."
  if (definition.kind) status.kind = definition.kind
  if (definition.fixture) status.fixture = true
  if (definition.profile) status.profile = definition.profile
  if (definition.origin) status.origin = definition.origin
  if (definition.sourceRoot) status.sourceRoot = definition.sourceRoot
  return status
}

/** A tab a person reaches beside its agent; see `BrowserService.borrow`. */
export interface BorrowedTab {
  browser: string
  tab: string
  /** An agent's binding holds the tab and this rides its session. */
  shared: boolean
  current(): boolean
  send(method: string, params: JsonObject, signal: AbortSignal): Promise<JsonObject>
  /** This tab's session events, its detach and its destruction. */
  onEvent(listener: (event: BrowserProtocolEvent) => void): () => void
  onClose(listener: () => void): () => void
  /** A PNG of a viewport rectangle (CSS pixels), at most 1600 pixels on its long side. */
  screenshot(region: ElementBox, signal: AbortSignal): Promise<{ data: string; mimeType: "image/png" }>
  release(): Promise<void>
}

/** Host-owned transport; task-owned bindings. No implicit current tab exists. */
export class BrowserService {
  private readonly recordings = new BrowserRecordings()
  private readonly browsers: Map<string, BrowserEntry>
  private readonly bindings = new Map<string, Binding>()
  /** Why a recent lease ended, so its next command hears the cause rather than a bare "released". */
  private readonly endings = new Map<string, { code: "target-closed" | "stale-target"; message: string }>()
  private readonly ownedTargets = new Map<string, OwnedTarget>()
  private readonly listeners = new Set<
    (statuses: BrowserControlStatus[]) => void
  >()
  private readonly preference: BrowserPreferences
  private readonly defaultApplication?: () => Promise<string | undefined>
  private readonly defaultBrowser?: string
  private closing = false
  /** Page refs are e1, e2, … across every tab of this service and never
   * reused, so a ref from one tab or document can never name another node. */
  private refCount = 0
  private readonly discover: () => Promise<LocalBrowser[]>
  private refreshing: Promise<BrowserControlStatus[]> | undefined
  private readonly focusPolicy: BrowserFocusPolicy
  private readonly captureStopMs: number | undefined
  private readonly focusLingerMs: number
  private readonly onStall: BrowserServiceOptions["onStall"]
  /**
   * Applications attached at run time (`attach`): an Electron or Chromium
   * app Mako launched with a private debugging port. They live beside the
   * discovered browsers until their connection closes with the process.
   */
  private readonly attached = new Map<string, LocalBrowser>()
  private readonly attachmentOwners = new Map<string, string>()
  private readonly profileMutations = new Set<string>()
  private readonly uncertainProfiles = new Set<string>()
  private readonly browserOperations = new Map<string, number>()
  private readonly headlessBrowsers = new WeakMap<BrowserConnection, Promise<boolean>>()

  private authorizeBrowser(owner: string, browser: string): void {
    const attachedOwner = this.attachmentOwners.get(browser)
    if (attachedOwner && attachedOwner !== owner)
      fault("target-busy", "This attached application browser belongs to another task.")
    if (this.profileMutations.has(browser))
      fault("target-busy", "A profile-wide cookie operation is pending. Wait for it before using this browser.")
  }

  constructor(
    definitions?:
      LocalBrowser[] | (() => LocalBrowser[] | Promise<LocalBrowser[]>),
    options: BrowserServiceOptions = {}
  ) {
    let discover: () => LocalBrowser[] | Promise<LocalBrowser[]>
    if (definitions === undefined) {
      const installed = new InstalledBrowsers()
      discover = () => localBrowsers(installed)
    } else discover = Array.isArray(definitions) ? () => definitions : definitions
    this.discover = async () => [
      ...(await discover()),
      ...this.attached.values(),
    ]
    this.preference = new BrowserPreferences(options.preferencePath)
    this.defaultApplication = options.defaultApplication
    this.defaultBrowser = options.defaultBrowser
    this.focusPolicy = options.focusPolicy ?? "action"
    this.captureStopMs = options.captureStopMs
    this.focusLingerMs = options.focusLingerMs ?? FOCUS_LINGER_MS
    this.onStall = options.onStall
    this.browsers = new Map(
      (Array.isArray(definitions) ? definitions : []).map((definition) => [
        definition.id,
        {
          definition,
          selections: Promise.resolve(),
          status: browserStatus(definition, {
            status: "disconnected",
          }),
        },
      ])
    )
  }

  status(): BrowserControlStatus[] {
    const selected = this.preference.value
    const statuses = Array.from(this.browsers.values(), (entry) => ({
      ...entry.status,
      preferred: entry.definition.id === selected?.id,
    }))
    if (selected && !this.browsers.has(selected.id)) {
      const application = statuses.find(
        (status) =>
          status.connection.status === "setup-required" &&
          selected.applicationPath &&
          status.applicationPath === selected.applicationPath
      )
      if (application) statuses.splice(statuses.indexOf(application), 1)
      statuses.push({
        ...selected,
        icon: application?.icon,
        kind: "chromium",
        preferred: true,
        connection: {
          status: "unavailable",
          reason:
            selected.transport === "direct"
              ? "This preferred direct connection is not available. Open its browser or choose another profile."
              : "This preferred profile is not available. Open its browser and enable Mako Browser, or choose another profile.",
        },
      })
    }
    return statuses
  }
  refresh(): Promise<BrowserControlStatus[]> {
    this.refreshing ??= this.refreshCatalog().finally(() => {
      this.refreshing = undefined
    })
    return this.refreshing
  }
  private async refreshCatalog(): Promise<BrowserControlStatus[]> {
    const [definitions] = await Promise.all([
      this.discover(),
      this.preference.load(),
    ])
    if (this.closing) return this.status()
    const available = new Set(definitions.map((definition) => definition.id))
    let changed = false
    for (const [id, entry] of this.browsers) {
      if (!available.has(id) && !entry.connection && !entry.connecting) {
        this.browsers.delete(id)
        changed = true
      }
    }
    for (const definition of definitions) {
      const entry = this.browsers.get(definition.id)
      if (entry) {
        entry.definition = definition
        if (
          entry.status.icon !== definition.icon ||
          entry.status.applicationPath !== definition.applicationPath ||
          entry.status.product !== definition.product ||
          entry.status.profileName !== definition.profileName ||
          entry.status.transport !== definition.transport ||
          entry.status.guidance !==
            browserStatus(definition, entry.status.connection).guidance ||
          entry.status.name !== definition.name ||
          entry.status.kind !== definition.kind ||
          entry.status.profile !== definition.profile ||
          entry.status.origin !== definition.origin ||
          entry.status.sourceRoot !== definition.sourceRoot
        ) {
          entry.status = {
            ...browserStatus(definition, entry.status.connection),
            lastInterruption: entry.status.lastInterruption,
          }
          changed = true
        }
      } else {
        this.browsers.set(definition.id, {
          definition,
          selections: Promise.resolve(),
          status: browserStatus(definition, {
            status: "disconnected",
          }),
        })
        changed = true
      }
    }
    const selected = this.preference.value
    const selectedDefinition = selected
      ? this.browsers.get(selected.id)?.definition
      : undefined
    if (
      selected &&
      !selected.applicationPath &&
      selectedDefinition?.applicationPath
    ) {
      await this.preference.set({
        ...selected,
        applicationPath: selectedDefinition.applicationPath,
      })
      changed = true
    }
    if (selected?.setupRequired && selected.applicationPath) {
      const profiles = definitions.filter(
        (browser) =>
          !browser.setupRequired &&
          browser.transport === "extension" &&
          browser.applicationPath === selected.applicationPath
      )
      // Selection before setup grants no authority to an ambiguous profile.
      if (profiles.length === 1 && this.preference.value === selected) {
        const profile = profiles[0]!
        await this.preference.set({
          id: profile.id,
          name: profile.name,
          product: profile.product,
          profileName: profile.profileName,
          transport: profile.transport,
          applicationPath: profile.applicationPath,
        })
        changed = true
      }
    }
    if (!this.preference.hasSavedChoice && this.defaultApplication) {
      const applicationPath = await this.defaultApplication()
      // Several profiles in the same browser are ambiguous. Never pick the first.
      const candidates = applicationPath
        ? definitions.filter(
            (definition) =>
              definition.transport === "extension" &&
              definition.applicationPath === applicationPath
          )
        : []
      if (
        !this.closing &&
        !this.preference.hasSavedChoice &&
        candidates.length === 1
      ) {
        const browser = candidates[0]!
        await this.preference.set({
          id: browser.id,
          name: browser.name,
          product: browser.product,
          applicationPath: browser.applicationPath,
          setupRequired: browser.setupRequired,
          profileName: browser.profileName,
          transport: browser.transport,
        })
        changed = true
      }
    }
    const fallback = this.defaultBrowser ? this.browsers.get(this.defaultBrowser)?.definition : undefined
    if (!this.closing && !this.preference.hasSavedChoice && fallback) {
      await this.preference.set({
        id: fallback.id,
        name: fallback.name,
        product: fallback.product,
        transport: fallback.transport,
      })
      changed = true
    }
    if (changed) this.changed()
    return this.status()
  }
  subscribe(listener: (statuses: BrowserControlStatus[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private changed(): void {
    for (const listener of this.listeners) listener(this.status())
  }
  /** A desk window carries Mako's privileged bridge, so another site never loads in one; name where it can. */
  private outsideDesk(desk: string, url: string): never {
    const others = this.status().filter(
      (status) => status.id !== desk && webBrowserCandidate(status)
    )
    const connected = others
      .filter((status) => status.connection.status === "connected")
      .sort((a, b) => Number(b.preferred === true) - Number(a.preferred === true))[0]
    const open = (id: string) =>
      `control.openTab({browser:${JSON.stringify(id)}, url:${JSON.stringify(url)}})`
    const next = connected
      ? `Open it in ${connected.name} instead: await ${open(connected.id)}`
      : others[0]
        ? `Connect ${others[0].name} first with await control.connectBrowser(${JSON.stringify(others[0].id)}), then await ${open(others[0].id)}`
        : "No browser that opens other sites is set up. Stop and check await control.browsers() for setup guidance"
    return fault(
      "invalid-request",
      `${desk} is a Mako desk: it opens only Mako's own interface, and ${url} is another site. Nothing was opened. ${next}.`
    )
  }
  /**
   * The catalog is read when asked for, not when the service starts, so a fresh process's first call may name a
   * browser nothing has listed yet. A call naming one reads the catalog first: connect as a process's first call
   * connects, rather than answering that no browser is connected until status has run once.
   */
  private async listed(id: string): Promise<void> {
    if (!this.browsers.has(id)) await this.refresh()
  }
  private async known(id: string): Promise<BrowserEntry> {
    await this.listed(id)
    return this.entry(id)
  }
  private entry(id: string): BrowserEntry {
    const entry = this.browsers.get(id)
    if (entry) return entry
    if (this.browsers.size === 0)
      fault(
        "unavailable",
        "No browser is connected to Mako. Install the Mako Browser extension and connect a profile in Settings > MCP > Browser use, then call status again."
      )
    return fault(
      "invalid-request",
      `Unknown browser "${id}". Choose a browser ID returned by status: ${[...this.browsers.keys()].join(", ")}.`
    )
  }

  async prefer(id: string | null): Promise<BrowserControlStatus[]> {
    await this.refresh()
    if (id === null) await this.preference.set(null)
    else {
      const entry = this.entry(id)
      if (entry.definition.kind !== "chromium")
        fault("invalid-request", "Choose an external browser profile.")
      await this.preference.set({
        id,
        name: entry.definition.name,
        product: entry.definition.product,
        applicationPath: entry.definition.applicationPath,
        setupRequired: entry.definition.setupRequired,
        profileName: entry.definition.profileName,
        transport: entry.definition.transport,
      })
    }
    this.changed()
    return this.status()
  }

  async connect(id: string): Promise<BrowserConnection> {
    if (this.closing)
      fault("disconnected", "Mako browser control is shutting down.")
    const entry = await this.known(id)
    if (entry.definition.setupRequired)
      fault(
        "unavailable",
        `Open ${entry.definition.name} and add the Mako Browser extension to use it.`
      )
    if (entry.connection) return entry.connection
    if (!entry.connecting) {
      const abort = new AbortController()
      entry.connectAbort = abort
      entry.connecting = this.start(entry, abort).finally(() => {
        if (entry.connectAbort === abort) {
          entry.connecting = undefined
          entry.connectAbort = undefined
        }
      })
    }
    return entry.connecting
  }

  private async start(
    entry: BrowserEntry,
    abort: AbortController
  ): Promise<BrowserConnection> {
    let opened: BrowserConnection | undefined
    try {
      const endpoint = await entry.definition.endpoint()
      abort.signal.throwIfAborted()
      if ([...this.browsers.values()].some((other) => other !== entry && other.endpoint === endpoint))
        fault("target-busy", "This browser endpoint is already registered. Use its existing browser ID; aliases cannot create independent ownership.")
      entry.endpoint = endpoint
      entry.status = {
        ...entry.status,
        connection:
          entry.definition.requiresApproval === false
            ? { status: "connecting" }
            : { status: "awaiting-approval", startedAt: Date.now() },
      }
      this.changed()
      const connection = await BrowserConnection.connect(endpoint, abort.signal)
      opened = connection
      const onStall = this.onStall
      if (onStall && entry.definition.transport === "extension")
        connection.onStall((stall) => onStall({ ...stall, browser: entry.definition.id }))
      if (this.closing) {
        connection.close()
        fault("disconnected", "Mako browser control closed during connection.")
      }
      connection.onClose(() => {
        if (entry.connection !== connection) return
        entry.connection = undefined
        entry.status = {
          ...entry.status,
          connection: { status: "disconnected" },
        }
        for (const [key, binding] of this.bindings) {
          if (binding.connection !== connection) continue
          entry.status.lastInterruption = {
            tab: binding.target.tab,
            message:
              "The browser connection ended. An in-flight action may have completed. Reconnect, claim the exact tab and observe before deciding what to do; no action was replayed.",
          }
          this.recordings.stopTarget(
            binding.owner,
            binding.target,
            "Tab lease ended"
          )
          this.endBinding(this.bindings.get(key), "Tab binding ended")
          this.bindings.delete(key)
        }
        for (const [key, target] of this.ownedTargets)
          if (target.connection === connection) this.ownedTargets.delete(key)
        // An attached application that closed its endpoint has exited; its
        // row would otherwise offer a connection to nothing.
        if (this.attached.delete(entry.definition.id)) {
          this.browsers.delete(entry.definition.id)
          this.attachmentOwners.delete(entry.definition.id)
          this.uncertainProfiles.delete(entry.definition.id)
        }
        this.changed()
      })
      connection.onEvent((event) => this.event(connection, event))
      await connection.send(
        "Target.setDiscoverTargets",
        { discover: true },
        AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)])
      )
      abort.signal.throwIfAborted()
      entry.connection = connection
      entry.status = {
        ...entry.status,
        connection: { status: "connected", generation: connection.generation },
      }
      this.changed()
      return connection
    } catch (error) {
      opened?.close()
      if (entry.connectAbort === abort) {
        entry.status = {
          ...entry.status,
          connection: {
            status: "unavailable",
            reason:
              error instanceof Error
                ? error.message
                : "Browser connection failed",
          },
        }
        this.changed()
      }
      throw error
    }
  }

  private event(
    connection: BrowserConnection,
    event: BrowserProtocolEvent
  ): void {
    if (event.method === "Page.screencastFrame") return

    if (event.method === "Target.targetCreated") {
      const child = targetReply.safeParse(event.params)
      if (child.success && child.data.targetInfo.makoTaskLifetime) {
        const info = child.data.targetInfo
        const parent = [...this.ownedTargets.values()].find(
          (t) =>
            t.connection === connection &&
            t.tab === info.openerId &&
            t.owner === info.makoOwner
        )
        if (parent)
          this.ownedTargets.set(
            this.key({ browser: parent.browser, tab: info.targetId }),
            { ...parent, tab: info.targetId }
          )
      }
    }
    if (event.method === "Target.targetDestroyed") {
      // Destruction can arrive after detach already removed the binding.
      for (const [key, target] of this.ownedTargets)
        if (
          target.connection === connection &&
          target.tab === event.params.targetId
        )
          this.ownedTargets.delete(key)
    }
    for (const [key, binding] of this.bindings) {
      if (binding.connection !== connection) continue
      if (
        event.method === "Target.targetDestroyed" &&
        event.params.targetId === binding.target.tab
      ) {
        this.recordings.stopTarget(
          binding.owner,
          binding.target,
          "Tab lease ended"
        )
        this.endBinding(this.bindings.get(key), "Tab binding ended")
        this.bindings.delete(key)
        this.ownedTargets.delete(key)
        this.ended(binding, "target-closed", "The exact tab closed. No other tab was selected.")
        continue
      }
      if (
        event.method === "Target.detachedFromTarget" &&
        event.params.sessionId === binding.sessionId
      ) {
        const entry = this.browsers.get(binding.target.browser)
        if (entry && !binding.intentionalDetach) {
          const interruption = tabInterruption(binding.events, z.string().safeParse(event.params.reason).data)
          entry.status = {
            ...entry.status,
            lastInterruption: { tab: binding.target.tab, message: interruption },
          }
          this.changed()
          this.ended(binding, "stale-target", this.detachedMessage(binding, interruption))
        }
        this.recordings.stopTarget(
          binding.owner,
          binding.target,
          "Tab lease ended"
        )
        this.endBinding(this.bindings.get(key), "Tab binding ended")
        this.bindings.delete(key)
        continue
      }
      if (event.sessionId !== binding.sessionId) continue
      this.trackPageEvent(binding, event)
      // A main-frame route change retires the same evidence as a reload.
      // An advertisement iframe loading must not invalidate the page's refs.
      const navigation = event.method === "Page.frameNavigated" && mainFrame.safeParse(event.params)
      if ((navigation && (!navigation.success || navigation.data.frame.parentId === undefined)) ||
          (event.method === "Page.navigatedWithinDocument" && (!binding.input || event.params.frameId === binding.input.frameId))) {
        this.retireDocument(binding)
      }
      const bounded =
        JSON.stringify(event.params).length > EVENT_ENTRY_BYTES
          ? { ...event, params: { truncated: true } }
          : event
      binding.events.push(bounded)
      if (binding.events.length > EVENT_ENTRY_LIMIT) binding.events.shift()
    }
  }

  /** Dialogs, in-flight requests and downloads the tab reports between commands. */
  private trackPageEvent(binding: Binding, event: BrowserProtocolEvent): void {
    switch (event.method) {
      case "Page.javascriptDialogOpening": {
        const dialog = dialogOpening.safeParse(event.params)
        if (!dialog.success) return
        binding.dialog = { ...dialog.data, openedAt: Date.now() }
        void binding.focus.setDialogOpen(true)
        if (binding.dialogPolicy === "ask") return
        const accept = binding.dialogPolicy === "accept"
        void binding.connection
          .send(
            "Page.handleJavaScriptDialog",
            { accept },
            AbortSignal.timeout(5000),
            binding.sessionId
          )
          .then(
            () => {
              binding.connection.emitLocal(
                "mako.dialogAutoHandled",
                { ...dialog.data, accept },
                binding.sessionId
              )
            },
            () => {
              /* The dialog stays open for an explicit answer. */
            }
          )
        return
      }
      case "Page.javascriptDialogClosed":
        binding.dialog = null
        void binding.focus.setDialogOpen(false).catch(() => {
          binding.uncertain = true
          binding.connection.emitLocal("mako.focusRestoreFailed", {
            message: "Focus restoration failed after the dialog closed; the attachment was ended. Observe browser status before continuing.",
          }, binding.sessionId)
        })
        return
      case "Network.requestWillBeSent": {
        const request = requestEvent.safeParse(event.params)
        if (request.success)
          binding.network.inflight.add(request.data.requestId)
        return
      }
      case "Network.loadingFinished":
      case "Network.loadingFailed": {
        const request = requestEvent.safeParse(event.params)
        if (request.success)
          binding.network.inflight.delete(request.data.requestId)
        return
      }
      case "Page.downloadWillBegin":
      case "Browser.downloadWillBegin": {
        const begin = downloadBegin.safeParse(event.params)
        if (begin.success)
          binding.downloads.set(begin.data.guid, {
            ...begin.data,
            state: "inProgress",
          })
        return
      }
      case "Page.downloadProgress":
      case "Browser.downloadProgress": {
        const progress = downloadProgress.safeParse(event.params)
        if (!progress.success) return
        const current = binding.downloads.get(progress.data.guid)
        binding.downloads.set(progress.data.guid, {
          ...(current ?? { guid: progress.data.guid }),
          ...progress.data,
        })
        return
      }
      default:
        return
    }
  }

  private connection(id: string): BrowserConnection {
    const connection = this.entry(id).connection
    if (!connection)
      fault(
        "disconnected",
        "Call control.connectBrowser(id) for this exact browser first. Discovery and actions never initiate or retry a connection."
      )
    return connection
  }
  private key(target: Pick<BrowserTarget, "browser" | "tab">): string {
    return `${target.browser}:${target.tab}`
  }

  private select(
    owner: string,
    browser: string,
    tab: string,
    takeover: boolean,
    signal: AbortSignal
  ): Promise<BrowserTarget> {
    const entry = this.entry(browser)
    const result = entry.selections.then(() => {
      signal.throwIfAborted()
      this.authorizeBrowser(owner, browser)
      return this.attach(owner, browser, tab, takeover, signal)
    })
    entry.selections = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }
  private async attach(
    owner: string,
    browser: string,
    tab: string,
    takeover: boolean,
    signal: AbortSignal
  ): Promise<BrowserTarget> {
    const connection = this.connection(browser)
    const target = Object.freeze({
      browser,
      tab,
      generation: connection.generation,
      lease: randomUUID(),
    })
    const key = this.key(target)
    const owned = this.ownedTargets.get(key)
    let existing = this.bindings.get(key)
    // A claim is how a task recovers, so it never hands back a session Chrome
    // already dropped; one round trip proves the binding is alive.
    if (existing && !(await this.alive(existing, signal))) {
      this.recordings.stopTarget(existing.owner, existing.target, "Tab lease ended")
      this.endBinding(existing, "Tab binding ended")
      if (this.bindings.get(key) === existing) this.bindings.delete(key)
      existing = undefined
    }
    if (existing?.owner === owner) return existing.target
    if (!existing && this.bindings.size >= 512)
      fault(
        "invalid-request",
        "Release unused tab bindings before opening more."
      )
    if (existing && (!takeover || existing.running > 0))
      fault(
        "target-busy",
        "Another task owns this tab. Choose another tab, or explicitly take over after its action finishes."
      )
    if (owned && owned.owner !== owner && !takeover)
      fault(
        "target-busy",
        "Another task owns this temporary browser resource. Choose another target, or explicitly take it over."
      )
    const info = targetReply.parse(await connection.send("Target.getTargetInfo", { targetId: tab }, signal))
    if (info.targetInfo.targetId !== tab) staleInput()
    if (
      info.targetInfo.makoOwner &&
      info.targetInfo.makoOwner !== owner &&
      !takeover
    )
      fault(
        "target-busy",
        "Another task owns this child tab. Claim it only after an explicit takeover."
      )
    const page = PAGE_TARGET_TYPES.has(info.targetInfo.type)
    if (!page)
      fault(
        "invalid-request",
        `Target ${tab} is a ${info.targetInfo.type}, not a page. Select a page target from tabs; workers and service workers accept no page input.`
      )
    if (existing) {
      await existing.focus.close()
      existing.intentionalDetach = true
      try {
        await connection.send(
          "Target.detachFromTarget",
          { sessionId: existing.sessionId },
          signal
        )
      } finally {
        existing.intentionalDetach = false
      }
      this.recordings.stopTarget(
        existing.owner,
        existing.target,
        "Tab lease ended"
      )
      this.endBinding(this.bindings.get(key), "Tab binding ended")
      this.bindings.delete(key)
    }
    const attachParameters: JsonObject = { targetId: tab, flatten: true }
    if (this.entry(browser).definition.transport === "extension")
      attachParameters.makoOwner = owner
    const { sessionId } = sessionResult.parse(
      await connection.send("Target.attachToTarget", attachParameters, signal)
    )
    try {
      await connection.send("Page.enable", {}, signal, sessionId)
      const focus = new BrowserFocus(connection, sessionId)
      if (this.focusPolicy === "lease") await focus.acquire(signal)
      this.bindings.set(key, {
        capture: new BrowserCapture(
          connection, sessionId, this.focusPolicy === "off" ? undefined : focus, this.captureStopMs
        ),
        owner,
        target,
        connection,
        sessionId,
        focus,
        lineage: randomUUID(),
        revoked: new AbortController(),
        pickRevision: 0,
        inputReady: false,
        uncertain: this.uncertainProfiles.has(browser),
        mutationRevision: 0,
        mutations: 0,
        running: 0,
        tail: Promise.resolve(),
        refs: new Map(),
        refIds: new Map(),
        events: [],
        dialog: null,
        dialogPolicy: "ask",
        network: { enabled: false, inflight: new Set() },
        downloads: new Map(),
        downloadExports: new Map(),
        borrowed: 0,
      })
      // Install before returning the lease so a composition starting between
      // the claim and the first action is visible. Unsupported pages remain readable.
      const held = this.bindings.get(key)!
      await this.watchInput(held, signal)
      if (owned) owned.owner = owner
    } catch (error) {
      await connection
        .send(
          "Target.detachFromTarget",
          { sessionId },
          AbortSignal.timeout(2000)
        )
        .catch(() => {})
      throw error
    }
    return target
  }

  /**
   * The pixels of a viewport area, a box, a region or the whole page. An area
   * inside the view is cropped from a full-view capture rather than clipped
   * by CDP, because a clip resizes Chromium's capture surface and leaks into a
   * screencast another viewer is watching.
   */
  private async capturePixels(
    binding: Binding,
    options: { fullPage: boolean; maxSide: number; box?: ElementBox; region?: ElementBox; format: "png" | "jpeg"; quality: number },
    signal: AbortSignal
  ) {
    const send = async (params: JsonObject) => {
      try {
        return await binding.connection.send("Page.captureScreenshot", params, signal, binding.sessionId)
      } catch (error) {
        if (error instanceof BrowserFault)
          throw new BrowserFault({ ...error.detail, message: `Page.captureScreenshot: ${error.detail.message}` })
        throw error
      }
    }
    const { box, region, format, quality } = options
    const geometry = await screenshotGeometry(
      binding.connection,
      binding.sessionId,
      { fullPage: options.fullPage, maxSide: options.maxSide, box, region },
      signal
    )
    const visible = geometry.viewport
    const area = geometry.clip
    const inViewport = !options.fullPage && area.x >= visible.pageX && area.y >= visible.pageY &&
      area.x + area.width <= visible.pageX + visible.clientWidth && area.y + area.height <= visible.pageY + visible.clientHeight
    const ScreenshotSchema = z.object({ data: z.string().max(24 * 1024 * 1024) })
    const clipped = async () => ScreenshotSchema.parse(await binding.capture.screenshot(() => send({
      format,
      ...(format === "jpeg"
        ? { quality }
        : { optimizeForSpeed: true }),
      captureBeyondViewport:
        options.fullPage || Boolean(box || region),
      clip: geometry.clip,
    })))
    if (!inViewport) return { result: await clipped(), geometry }
    // Image pixels per CSS pixel the caller gets: at most one, less under maxSide or the pixel budget.
    const wanted = area.scale * geometry.devicePixelRatio
    // When the whole view at one image pixel per device pixel is what was asked for, Chromium encodes the final JPEG
    // itself: no lossless PNG to encode, decode, crop and encode again, which cost a frame or more of each screenshot.
    // Anything else (a PNG, a crop, a scrollbar to leave out, a resize) starts from a lossless view and goes through
    // sharp below. The JPEG is checked against the crop and resize that path would make, and only used if they'd do
    // nothing, so what the caller gets has the same format, size and clip either way.
    let encoded = format === "jpeg" && !box && !region && Math.abs(geometry.devicePixelRatio - wanted) < 0.005 &&
      Math.abs(geometry.captureWidth - visible.clientWidth) < 0.5 && Math.abs(geometry.captureHeight - visible.clientHeight) < 0.5
    let result = ScreenshotSchema.parse(await send(encoded
      ? { format: "jpeg", quality, optimizeForSpeed: true, captureBeyondViewport: false }
      : { format: "png", optimizeForSpeed: true, captureBeyondViewport: false }))
    for (;;) {
      const pixels = Buffer.from(result.data, "base64")
      const size = imageSize(pixels)
      if (size.width * size.height > 16_000_000)
        fault("invalid-request", "The browser viewport exceeds the screenshot pixel budget.")
      const sx = size.width / geometry.captureWidth, sy = size.height / geometry.captureHeight
      if (Math.abs(size.width * geometry.captureHeight - size.height * geometry.captureWidth) > 2 * Math.max(size.width, size.height, geometry.captureWidth, geometry.captureHeight))
        fault("invalid-request", "The viewport changed during capture. Read its geometry again before using screenshot coordinates.")
      // Chromium can return the view with fewer pixels than its CSS size says
      // (seen on a 1971-px background tab); a crop would shrink what was asked
      // for. The clipped capture pauses any screencast around it instead.
      if (Math.min(sx, sy) < wanted * 0.995) return { result: await clipped(), geometry }
      const left = Math.floor((area.x - visible.pageX) * sx), top = Math.floor((area.y - visible.pageY) * sy)
      const right = Math.min(size.width, Math.ceil((area.x + area.width - visible.pageX) * sx))
      const bottom = Math.min(size.height, Math.ceil((area.y + area.height - visible.pageY) * sy))
      const width = Math.max(1, Math.round(area.width * wanted)), height = Math.max(1, Math.round(area.height * wanted))
      geometry.clip = { ...area, x: visible.pageX + left / sx, y: visible.pageY + top / sy, width: (right - left) / sx, height: (bottom - top) / sy }
      if (encoded) {
        // sharp's fit "inside" without enlargement leaves an image no larger than the target as it is.
        if (left === 0 && top === 0 && right === size.width && bottom === size.height && size.width <= width && size.height <= height)
          return { result, geometry }
        encoded = false
        result = ScreenshotSchema.parse(await send({ format: "png", optimizeForSpeed: true, captureBeyondViewport: false }))
        continue
      }
      const sharp = await heavy.sharp.load("browser screenshot area")
      let image = sharp(pixels, { limitInputPixels: 16_000_000 }).extract({ left, top, width: right - left, height: bottom - top }).resize({
        width, height, fit: "inside", withoutEnlargement: true,
      })
      image = format === "png" ? image.png() : image.jpeg({ quality })
      result.data = (await image.toBuffer()).toString("base64")
      return { result, geometry }
    }
  }

  /**
   * A connected browser's top-level pages for a person choosing one, whichever task
   * attached the browser: listing reads nothing a tab holds. `held` marks a
   * tab some task's binding holds now.
   */
  async pageTabs(browser: string, signal: AbortSignal): Promise<{ tab: string; title: string; url: string; held: boolean }[]> {
    const result = targetsResult.parse(await this.connection(browser).send("Target.getTargets", {}, signal))
    return result.targetInfos
      .filter((info) => info.type === "page" || info.type === "webview")
      .map((info) => ({
        tab: info.targetId,
        title: info.title,
        url: info.url,
        held: this.bindings.has(this.key({ browser, tab: info.targetId })),
      }))
  }

  /** A retained preview can outlive its tab's binding. Checking it must never claim the tab again. */
  hasBinding(target: BrowserTarget): boolean {
    const held = this.bindings.get(this.key(target))?.target
    return held?.generation === target.generation && held.lease === target.lease
  }

  /**
   * A person's way into a tab, beside whatever agent drives it: the element
   * picker reads and draws through this. A tab an agent's binding holds is
   * borrowed on that binding's own session (the extension transport allows
   * one debugger per tab), outside its action queue, so the agent's refs,
   * view token and mutation counts are untouched; only its input waits until
   * the borrow ends. A tab nobody holds is claimed under `owner` and released
   * when the borrow ends.
   */
  async borrow(owner: string, browser: string, tab: string, signal: AbortSignal, expected?: BrowserTarget, mode: "pick" | "review" = "pick"): Promise<BorrowedTab> {
    const key = this.key({ browser, tab })
    let binding = this.bindings.get(key)
    if (expected && (browser !== expected.browser || tab !== expected.tab || !this.hasBinding(expected)))
      fault("stale-target", "The preview changed. Pick the element again.")
    const shared = Boolean(binding && binding.owner !== owner)
    if (!binding) {
      // A temporary tab an agent opened and released stays that agent's to
      // close; the pick claims it without taking that ownership away.
      const owned = this.ownedTargets.get(key)
      const lifetimeOwner = owned?.owner
      try {
        await this.select(owner, browser, tab, Boolean(owned), signal)
      } finally {
        if (owned && lifetimeOwner !== undefined) owned.owner = lifetimeOwner
      }
      binding = this.bindings.get(key)
    }
    if (!binding) fault("target-closed", "The tab closed before Mako could reach it.")
    const held = binding
    // A frozen review observes the source but draws in the desk. It never owns page input.
    if (mode === "pick") {
      held.borrowed++
      held.pickRevision++
      held.connection.emitLocal("mako.input", { actor: "person", action: "pick", pick: held.pickRevision }, held.sessionId)
    }
    let released = false
    const unsubscribers = new Set<() => void>()
    return {
      browser,
      tab,
      shared,
      current: () => !released && this.bindings.get(key) === held,
      send: (method, params, requestSignal) =>
        held.connection.send(method, params, requestSignal, held.sessionId),
      onEvent: (listener) => {
        const stop = held.connection.onEvent((event) => {
          if (
            event.sessionId === held.sessionId ||
            (event.method === "Target.detachedFromTarget" && event.params.sessionId === held.sessionId) ||
            (event.method === "Target.targetDestroyed" && event.params.targetId === tab)
          )
            listener(event)
        })
        unsubscribers.add(stop)
        return stop
      },
      onClose: (listener) => {
        const stop = held.connection.onClose(listener)
        unsubscribers.add(stop)
        return stop
      },
      screenshot: async (region, requestSignal) => {
        const { result } = await this.capturePixels(held, {
          fullPage: false, maxSide: 1600, region, format: "png", quality: 100,
        }, requestSignal)
        return { data: result.data, mimeType: "image/png" as const }
      },
      release: async () => {
        if (released) return
        released = true
        if (mode === "pick") held.borrowed = Math.max(0, held.borrowed - 1)
        for (const stop of unsubscribers) stop()
        unsubscribers.clear()
        if (!shared) await this.releaseOwner(owner).catch(() => undefined)
      },
    }
  }

  private ended(binding: Binding, code: "target-closed" | "stale-target", message: string) {
    this.endings.set(binding.target.lease, { code, message })
    if (this.endings.size > 256) this.endings.delete(this.endings.keys().next().value!)
  }

  private detachedMessage(binding: Binding, interruption: string) {
    const claim = JSON.stringify({ browser: binding.target.browser, tab: binding.target.tab })
    return `${interruption} Nothing was retried, and this handle is finished. Claim the tab again with await control.claimTab(${claim}) and observe before acting.`
  }

  /** False only when the browser says the binding's session is gone; any other answer leaves it to the next command. */
  private async alive(binding: Binding, signal: AbortSignal): Promise<boolean> {
    try {
      await binding.connection.send("Page.getFrameTree", {}, AbortSignal.any([signal, AbortSignal.timeout(2_000)]), binding.sessionId)
      return true
    } catch (error) {
      signal.throwIfAborted()
      return !(error instanceof BrowserFault && (sessionGone(error.message) || TARGET_GONE.test(error.message)))
    }
  }

  private endBinding(binding: Binding | undefined, reason: string) {
    if (!binding) return
    binding.revoked.abort()
    binding.capture.end(reason)
    void binding.focus.close().catch(() => {})
  }

  /** UI consumers share the tab's compositor stream, independent of agent observations. `size` is
   * the largest frame the preview's viewers draw; the screencast is no larger unless another consumer needs it. */
  async previewStream(
    owner: string, target: BrowserTarget, authorize: () => void,
    frame: (value: BrowserFrame) => void, ended: (reason: string) => void,
    size?: () => CaptureSize | undefined
  ) {
    authorize()
    const binding = this.binding(owner, target)
    return binding.capture.subscribe({
      frame: value => { authorize(); frame(value) }, ended, size,
    })
  }

  /**
   * The tab's picture now, as one JPEG at most `size`, for a viewer to paint while a video that encodes for itself (the
   * machine browser's tab capture) makes its first key frame: the shared screencast's first frame, which comes sooner
   * than a screenshot (35–65 ms against 75–105 ms on a two-CPU machine), after which this consumer leaves it.
   */
  async previewPoster(owner: string, target: BrowserTarget, authorize: () => void, size?: () => CaptureSize | undefined): Promise<BrowserFrame> {
    authorize()
    const capture = this.binding(owner, target).capture
    let timer: NodeJS.Timeout | undefined
    const first = new Promise<BrowserFrame>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("The tab sent no picture")), 3_000)
      // Left as soon as its frame came, even when that was before the subscription settled.
      void capture.subscribe({ frame: resolve, ended: (reason) => reject(new Error(reason)), size }).then(
        (stop) => void first.finally(() => stop().catch(() => {})).catch(() => {}),
        reject
      )
    })
    try {
      const frame = await first
      authorize()
      return frame
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Has the tab's screencast frames sent to `sink` too (`BrowserCapture.tap`); whether they are. A browser reached over
   * its debugging port at a loopback endpoint is cast by the sink itself, on a session of its own (`sink.cast`); the
   * Mako Browser extension's native host sends them itself; Mako's desk browser, whose endpoint is this process's own,
   * does neither.
   */
  async previewTap(owner: string, target: BrowserTarget, authorize: () => void, sink: ScreencastSink): Promise<boolean> {
    authorize()
    const binding = this.binding(owner, target)
    const entry = this.entry(target.browser)
    const { definition, endpoint } = entry
    const direct = (definition.transport ?? "direct") === "direct" && definition.kind !== "desk"
    if (!direct) return binding.capture.tap(sink.stream, transportTap(binding.connection, binding.sessionId, sink))
    if (!sink.cast || !endpoint || !loopbackEndpoint(endpoint)) return false
    return binding.capture.tap(sink.stream, sink.cast({ endpoint, targetId: target.tab }))
  }

  /** Stops a tap `previewTap` made, if the tab is still bound. */
  async previewUntap(owner: string, target: BrowserTarget, stream: string): Promise<void> {
    let capture
    try {
      capture = this.binding(owner, target).capture
    } catch {
      return
    }
    await capture.untap(stream)
  }

  /**
   * The agent's pointer on this tab for a live view: `listener` hears where it goes before each mouse event is sent,
   * and the event waits for the move (`LivePointer`). Only while a viewer watches, so an unwatched agent is never
   * held. Returns what stops it.
   */
  async previewPointer(owner: string, target: BrowserTarget, authorize: () => void, listener: (sample: LivePointerSample) => void): Promise<() => void> {
    authorize()
    const binding = this.binding(owner, target)
    let measured: { width: number; height: number } | undefined
    let measuredAt = 0
    let measuring = false
    // The page's size: from the stream when it runs, else the page's own metrics, read again now and then off the
    // input's path.
    const measure = () => {
      if (measuring || Date.now() - measuredAt < 2_000) return
      measuring = true
      void binding.connection
        .send("Page.getLayoutMetrics", {}, AbortSignal.timeout(2_000), binding.sessionId)
        .then((metrics) => {
          const viewport = layoutViewport.safeParse(metrics)
          if (viewport.success) {
            const box = viewport.data.cssVisualViewport ?? viewport.data.cssLayoutViewport
            if (box) measured = { width: box.clientWidth, height: box.clientHeight }
          }
        })
        .catch(() => {})
        .finally(() => {
          measuring = false
          measuredAt = Date.now()
        })
    }
    measure()
    const pointer = new LivePointer(
      () => {
        measure()
        return binding.capture.viewport() ?? measured
      },
      (sample) => {
        try {
          authorize()
        } catch {
          return
        }
        listener(sample)
      }
    )
    return binding.connection.gateInput(binding.sessionId, pointer.gate)
  }

  /** A preview's viewers now draw another size. */
  async previewResized(owner: string, target: BrowserTarget): Promise<void> {
    await this.binding(owner, target).capture.resized()
  }

  async execute(
    owner: string,
    command: BrowserCommand,
    signal: AbortSignal,
    authorize: () => void = () => {}
  ): Promise<JsonValue> {
    authorize()
    signal.throwIfAborted()
    // The caller may keep the object while this command waits for the tab.
    if ("target" in command) command = structuredClone(command)
    if (command.action === "open" && !command.browser) {
      await this.preference.load()
      command = { ...command, browser: this.preference.value?.id }
    }
    const browser = "target" in command ? undefined
      : "browser" in command ? command.browser
        : "id" in command ? command.id : undefined
    if (browser) {
      this.authorizeBrowser(owner, browser)
      this.browserOperations.set(browser, (this.browserOperations.get(browser) ?? 0) + 1)
    }
    try { return await this.executeCommand(owner, command, signal, authorize) }
    catch (error) {
      if (error instanceof BrowserFault && error.message === DESK_OUTSIDE_ORIGIN && "url" in command && command.url)
        this.outsideDesk("target" in command ? command.target.browser : browser ?? "", command.url)
      throw error
    }
    finally {
      if (browser) {
        const remaining = (this.browserOperations.get(browser) ?? 1) - 1
        if (remaining) this.browserOperations.set(browser, remaining)
        else this.browserOperations.delete(browser)
      }
    }
  }

  private async executeCommand(
    owner: string,
    command: BrowserCommand,
    signal: AbortSignal,
    authorize: () => void
  ): Promise<JsonValue> {
    authorize()
    signal.throwIfAborted()
    if (command.action === "status")
      return (await this.refresh()).map(({ icon, ...status }) => {
        // Native app icons belong to Settings, not model context.
        void icon
        return { ...status, connection: { ...status.connection } }
      })
    const browserId = "target" in command ? command.target.browser
      : "browser" in command ? command.browser
        : "id" in command ? command.id : undefined
    if (browserId) this.authorizeBrowser(owner, browserId)
    // Any verb may be a process's first: one naming a browser the catalog hasn't listed yet reads it, so it hears
    // what that browser needs next (connectBrowser, the extension) rather than that no browser is connected. Attach
    // and detach name an application of the task's own, which discovery doesn't find.
    if (browserId && !("target" in command) && command.action !== "attach" && command.action !== "detach") await this.listed(browserId)
    if (command.action === "connect") {
      await this.connect(command.browser)
      return { ...this.entry(command.browser).status.connection }
    }
    if (command.action === "attach") {
      const endpoint = new URL(command.endpoint)
      if (endpoint.protocol !== "ws:" || endpoint.hostname !== "127.0.0.1")
        fault(
          "invalid-request",
          "An attached application's endpoint must be ws://127.0.0.1:<port>/…; Mako never attaches a remote endpoint."
        )
      const previous = this.browsers.get(command.id)
      if (previous)
        fault(
          "invalid-request",
          `Application browser "${command.id}" is already attached. Detach that exact generation before reusing its id.`
        )
      this.attachmentOwners.set(command.id, owner)
      this.attached.set(command.id, {
        id: command.id,
        name: command.name,
        requiresApproval: false,
        endpoint: async () => endpoint.href,
      })
      await this.refresh()
      try {
        await this.connect(command.id)
      } catch (error) {
        this.attached.delete(command.id)
        this.attachmentOwners.delete(command.id)
        this.browsers.delete(command.id)
        this.changed()
        throw error
      }
      return { ...this.entry(command.id).status }
    }
    if (command.action === "detach") {
      const entry = this.browsers.get(command.id)
      if (!entry || !this.attached.has(command.id))
        return { id: command.id, detached: false }
      entry.connectAbort?.abort()
      entry.connection?.close()
      for (const [key, binding] of this.bindings)
        if (binding.target.browser === command.id) {
          this.recordings.stopTarget(
            binding.owner,
            binding.target,
            "Tab lease ended"
          )
          this.endBinding(this.bindings.get(key), "Tab binding ended")
          this.bindings.delete(key)
        }
      for (const [key, target] of this.ownedTargets)
        if (target.browser === command.id) this.ownedTargets.delete(key)
      this.attached.delete(command.id)
      this.attachmentOwners.delete(command.id)
      this.uncertainProfiles.delete(command.id)
      this.browsers.delete(command.id)
      this.changed()
      return { id: command.id, detached: true }
    }
    if (command.action === "tabs") {
      const result = targetsResult.parse(
        await this.connection(command.browser).send(
          "Target.getTargets",
          {},
          signal
        )
      )
      // The machine browser's capture extension is Mako's own, not a tab.
      return result.targetInfos.filter((tab) => !tab.url.startsWith(MACHINE_CAPTURE_PAGES)).map((tab) => ({
        ...tab,
        selectable: PAGE_TARGET_TYPES.has(tab.type),
        claimed:
          this.bindings.has(
            this.key({ browser: command.browser, tab: tab.targetId })
          ) ||
          this.ownedTargets.has(
            this.key({ browser: command.browser, tab: tab.targetId })
          ),
      }))
    }
    if (command.action === "select")
      return {
        ...(await this.select(
          owner,
          command.browser,
          command.tab,
          command.takeover,
          signal
        )),
      }
    if (command.action === "open") {
      if (this.bindings.size >= 512 || this.ownedTargets.size >= 512)
        fault(
          "invalid-request",
          "Close unused temporary targets before opening more pages."
        )
      await this.preference.load()
      const browser = command.browser ?? this.preference.value?.id
      if (!browser)
        fault(
          "invalid-request",
          "Choose a preferred browser in Settings, or pass an explicit browser ID."
        )
      const url = pageUrl(command.url, this.entry(browser).definition.transport)
      this.authorizeBrowser(owner, browser)
      const connection = this.connection(browser)
      if (command.context === "isolated" && command.lifetime === "persistent")
        fault(
          "invalid-request",
          "An isolated browser context must use task lifetime so Mako can dispose it completely."
        )
      let browserContextId: string | undefined
      if (command.context === "isolated") {
        try {
          browserContextId = z
            .object({ browserContextId: z.string() })
            .parse(
              await connection.send(
                "Target.createBrowserContext",
                { disposeOnDetach: true },
                signal
              )
            ).browserContextId
        } catch (error) {
          if (signal.aborted) throw error
          fault(
            "unavailable",
            "This browser transport cannot create isolated contexts. Use context:profile, or attach a direct CDP browser endpoint."
          )
        }
      }
      let targetId: string
      try {
        const headless = await this.headless(browser, connection, signal)
        const targetParameters: JsonObject = {
          url: this.entry(browser).definition.kind === "desk" ? url : "about:blank",
          background: this.entry(browser).definition.foreground || headless ? false : command.background,
          newWindow: headless || command.disposition === "window",
        }
        if (this.entry(browser).definition.transport === "extension") {
          targetParameters.makoTaskLifetime = command.lifetime === "task"
          targetParameters.makoOwner = owner
          targetParameters.makoTaskName = command.name ?? "Mako"
        }
        if (browserContextId)
          targetParameters.browserContextId = browserContextId
        targetId = z
          .object({ targetId: z.string() })
          .parse(
            await connection.send(
              "Target.createTarget",
              targetParameters,
              signal
            )
          ).targetId
      } catch (error) {
        if (browserContextId)
          await connection
            .send(
              "Target.disposeBrowserContext",
              { browserContextId },
              AbortSignal.timeout(2000)
            )
            .catch(() => {})
        throw error
      }
      let target: BrowserTarget
      try {
        target = await this.select(owner, browser, targetId, false, signal)
      } catch (error) {
        if (browserContextId)
          await connection
            .send(
              "Target.disposeBrowserContext",
              { browserContextId },
              AbortSignal.timeout(2000)
            )
            .catch(() => {})
        else
          await connection
            .send("Target.closeTarget", { targetId }, AbortSignal.timeout(2000))
            .catch(() => {})
        throw error
      }
      if (command.lifetime === "task")
        this.ownedTargets.set(this.key(target), {
          owner,
          browser: target.browser,
          tab: target.tab,
          connection,
          browserContextId,
        })
      // Only a tab created by this call starts with a known document.
      // A claim, including one after reconnect, needs its own observation.
      this.binding(owner, target).inputReady = true
      if (url === "about:blank") return { ...target }
      // The tab exists and is bound whatever the navigation does; return the
      // handle with the navigation's outcome rather than losing the tab.
      try {
        const navigation = await this.execute(
          owner,
          { action: "navigate", target, url },
          signal,
          authorize
        )
        return { ...target, navigation }
      } catch (error) {
        if (!(error instanceof BrowserFault)) throw error
        return { ...target, navigation: { fault: error.detail } }
      }
    }
    if (command.action === "recording" && command.operation !== "start") {
      authorize()
      const recording = this.recordings.get(
        owner,
        command.target,
        z.string().parse(command.id)
      )
      return z
        .json()
        .parse(
          command.operation === "stop"
            ? await recording.stop()
            : recording.receipt()
        )
    }
    const binding = this.binding(owner, command.target)
    const input = FOCUS_INPUT_ACTIONS.has(command.action) ||
      (command.action === "download" && command.at !== undefined) ||
      (command.action === "cdp" && (command.method.startsWith("Input.") || DOM_INPUT.has(command.method)))
    const { lineage, pickRevision } = binding
    if (command.action !== "release" && command.action !== "close")
      signal = AbortSignal.any([signal, binding.revoked.signal])
    const focused = (command.action === "type" || command.action === "press") && !command.ref
    const queuedFocus = focused ? binding.input?.current(signal).catch(() => undefined) : undefined
    const check = () => {
      if (signal.aborted) throw new BrowserFault({ code: "cancelled", message: "Control stopped before input.", outcome: "not-dispatched" })
      try { authorize() } catch (error) {
        if (error instanceof BrowserFault) throw error
        fault("unavailable", "The task no longer has access to this tab.")
      }
      if (this.binding(owner, command.target) !== binding) staleInput()
      this.authorizeBrowser(owner, command.target.browser)
      if (!input) return
      if (lineage !== binding.lineage) staleInput()
      if (binding.borrowed || binding.pickRevision !== pickRevision)
        fault("target-busy", "The person is pointing at an element in this tab for Mako. Wait for them to finish, then observe the tab again.")
    }
    const run = async () => {
      check()
      const effect = browserCommandEffect(command)
      const observation =
        effect === "read" || effect === "observe" || effect === "release"
      if (visualViews(command).some((view) => binding.view !== view))
        throw new BrowserFault({
          code: "stale-target",
          message:
            "These coordinates belong to an earlier visual view of this tab. Capture it again and use the new view token.",
          outcome: "not-dispatched",
        })
      const answeringDialog =
        command.action === "dialog" &&
        command.respond !== undefined &&
        command.auto === undefined &&
        binding.dialog !== null
      if (binding.uncertain && !observation && !answeringDialog)
        throw new BrowserFault({
          code: "outcome-unknown",
          message:
            "The previous action's outcome is unknown. Observe or capture this exact target before taking another action.",
          outcome: "not-dispatched",
        })
      if (
        binding.dialog &&
        !["dialog", "events", "release", "close", "recording"].includes(
          command.action
        )
      )
        throw new BrowserFault({
          code: "target-busy",
          message: `A ${binding.dialog.type} dialog is open on this tab: "${binding.dialog.message.slice(0, 200)}". Answer it with the dialog tool (respond accept or dismiss) before other actions; set auto to answer future dialogs automatically.`,
          outcome: "not-dispatched",
        })
      if (effect === "observe" && binding.mutations > 0)
        fault("target-busy", "Wait for this tab's pending mutation before observing it.")
      if (input) {
        const at = command.action === "drag" ? command.from : "at" in command ? command.at : undefined
        const ref = "ref" in command ? command.ref : at && "ref" in at ? at.ref : undefined
        if (ref) this.node(binding, ref)
      }
      let sent = false
      const sentInput = () => {
        if (sent) return
        sent = true
        binding.connection.emitLocal("mako.input", { actor: "agent", action: command.action }, binding.sessionId)
      }
      const guard = input ? this.inputGuard(binding, command, signal, check, sentInput, queuedFocus) : undefined
      const revision = binding.mutationRevision
      const mutating = effect === "mutate" || effect === "release"
      if (mutating) {
        binding.mutationRevision++
        binding.mutations++
      }
      const profileMutation = command.action === "cookies" && command.operation !== "list"
      if (profileMutation) {
        const peers = [...this.bindings.values()].filter((peer) => peer.target.browser === binding.target.browser)
        const foreignTarget = [...this.ownedTargets.values()].some((target) => target.browser === binding.target.browser && target.owner !== owner)
        if (this.browserOperations.has(binding.target.browser) || foreignTarget || peers.some((peer) => peer.owner !== owner || peer.running > 0)) {
          if (mutating) binding.mutations--
          fault("target-busy", "Cookie writes affect the browser profile. Other tasks own tabs or actions are pending; use a separately owned browser for this operation.")
        }
        this.profileMutations.add(binding.target.browser)
        for (const peer of peers) {
          peer.refs.clear()
          peer.view = undefined
          peer.observation = undefined
        }
      }
      binding.running++
      try {
        if (effect === "observe") await this.watchInput(binding, signal)
        await guard?.check()
        const value = await this.withActionFocus(binding, command, signal, () =>
          this.bound(binding, command, signal, guard)
        )
        if (
          !["close", "release"].includes(command.action) &&
          this.bindings.get(this.key(binding.target)) !== binding
        )
          throw new BrowserFault({
            code: "target-closed",
            message:
              "The exact tab closed after the command was dispatched. Its outcome is unknown; no command was retried and no other tab was selected.",
            outcome: "unknown",
          })
        if (!observation && signal.aborted)
          throw new BrowserFault({
            code: "cancelled",
            message: "The command completed after cancellation. Observe this exact tab before continuing.",
            outcome: "unknown",
          })
        if (effect === "observe") {
          if (binding.mutations > 0 || binding.mutationRevision !== revision || binding.lineage !== lineage) {
            binding.uncertain = true
            binding.view = undefined
            binding.refs.clear()
            throw new BrowserFault({
              code: "outcome-unknown",
              message: "This observation overlapped a mutation. Read the exact tab again after its pending action completes.",
              outcome: "unknown",
            })
          }
          binding.uncertain = false
          binding.inputReady = true
        }
        if (effect === "mutate" || effect === "release") binding.view = undefined
        return value
      } catch (cause) {
        let error = cause
        const ending = this.endings.get(binding.target.lease)
        if (ending && guard) throw new BrowserFault({ ...ending, outcome: sent ? "unknown" : "not-dispatched" })
        if (error instanceof OptionRefusal) throw error
        if (guard && sent && (!(error instanceof BrowserFault) || error.detail.outcome !== "unknown"))
          error = new BrowserFault({
            code: "outcome-unknown", outcome: "unknown",
            message: "Input left for this tab before the interruption. Observe the exact tab. Do not repeat the action.",
          })
        if (guard && !sent && (!(error instanceof BrowserFault) || error.detail.outcome !== "not-dispatched"))
          error = new BrowserFault({
            code: error instanceof BrowserFault ? error.detail.code : "stale-target", outcome: "not-dispatched",
            message: error instanceof BrowserFault && (sessionGone(error.message) || TARGET_GONE.test(error.message))
              ? error.message : "The input check failed. Observe this exact tab again. No input was dispatched.",
          })
        const detached = error instanceof BrowserFault && sessionGone(error.message)
        const closed = error instanceof BrowserFault && (
          TARGET_GONE.test(error.message) ||
          (detached && !(await binding.connection
            .send("Target.getTargetInfo", { targetId: binding.target.tab }, AbortSignal.timeout(2_000))
            .then(() => true, () => false)))
        )
        if (error instanceof BrowserFault && (closed || detached)) {
          this.recordings.stopTarget(
            binding.owner,
            binding.target,
            "Tab lease ended"
          )
          this.endBinding(binding, "Tab binding ended")
          if (this.bindings.get(this.key(binding.target)) === binding)
            this.bindings.delete(this.key(binding.target))
          if (closed) {
            const message = "The exact tab closed. No command was retried and no other tab was selected."
            this.ended(binding, "target-closed", message)
            throw new BrowserFault({ code: "target-closed", message, outcome: error.detail.outcome })
          }
          const interruption = tabInterruption(binding.events, undefined)
          const entry = this.browsers.get(binding.target.browser)
          if (entry) {
            entry.status = { ...entry.status, lastInterruption: { tab: binding.target.tab, message: interruption } }
            this.changed()
          }
          const message = this.detachedMessage(binding, interruption)
          this.ended(binding, "stale-target", message)
          throw new BrowserFault({ code: "stale-target", message, outcome: error.detail.outcome })
        }
        if (
          !observation &&
          (!(error instanceof BrowserFault) || error.detail.outcome === "unknown")
        ) {
          binding.uncertain = true
          binding.view = undefined
          if (profileMutation) {
            this.uncertainProfiles.add(binding.target.browser)
            for (const peer of this.bindings.values())
              if (peer.target.browser === binding.target.browser) peer.uncertain = true
          }
        }
        throw error
      } finally {
        binding.intentionalDetach = false
        binding.running--
        if (mutating) binding.mutations--
        if (profileMutation) this.profileMutations.delete(binding.target.browser)
      }
    }
    // Explicit concurrent CDP lets a task answer paused Fetch requests or dialogs
    // while its navigation is waiting. The exact owner and lease still apply.
    if (
      command.action === "events" ||
      command.action === "dialog" ||
      (command.action === "cdp" && command.concurrent && !input)
    )
      return run()
    const result = binding.tail.then(run)
    binding.tail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private binding(owner: string, target: BrowserTarget): Binding {
    const connection = this.connection(target.browser)
    if (connection.generation !== target.generation)
      fault(
        "stale-target",
        "This target belongs to an earlier browser connection. List and select the exact page again."
      )
    const binding = this.bindings.get(this.key(target))
    const ending = binding ? undefined : this.endings.get(target.lease)
    if (ending) fault(ending.code, ending.message)
    if (!binding)
      fault(
        "target-closed",
        "This tab binding is closed or released. No other tab was selected."
      )
    if (binding.owner !== owner)
      fault("target-busy", "This tab is owned by another task.")
    if (binding.target.lease !== target.lease)
      fault(
        "stale-target",
        "This handle belongs to an earlier claim of the tab. Use the handle returned by your latest select call."
      )
    return binding
  }

  private async withActionFocus<T>(
    binding: Binding,
    command: Extract<BrowserCommand, { target: BrowserTarget }>,
    signal: AbortSignal,
    operation: () => Promise<T>
  ): Promise<T> {
    // Raw Input.* stalls in a background tab without focus emulation, the
    // same as managed input.
    if (
      this.focusPolicy !== "action" ||
      !(FOCUS_ACTIONS.has(command.action) ||
        (command.action === "cdp" && command.method.startsWith("Input.")))
    )
      return operation()
    const release = await binding.focus.acquire(signal)
    let succeeded = false
    try {
      const value = await operation()
      succeeded = true
      return value
    } finally {
      // A failed action restores the page at once: the agent observes before it acts again.
      await release(succeeded ? this.focusLingerMs : 0)
    }
  }

  private retireDocument(binding: Binding) {
    binding.lineage = randomUUID()
    binding.refs.clear()
    binding.refIds = new Map()
    binding.view = undefined
    binding.observation = undefined
    binding.input = undefined
  }

  private async watchInput(binding: Binding, signal: AbortSignal) {
    if (binding.input) return
    const lineage = binding.lineage
    const input = await PageInput.watch(binding.connection, binding.sessionId, signal).catch(() => undefined)
    if (lineage === binding.lineage) binding.input = input
  }

  private inputGuard(
    binding: Binding, command: BoundCommand, signal: AbortSignal,
    check: () => void, sent: () => void, queuedFocus?: Promise<PageProof | undefined>
  ) {
    const page = binding.input
    const visual = visualViews(command).length > 0
    const field = command.action === "type" || command.action === "press"
    const validate = async (params?: JsonObject) => {
      check()
      if (!binding.inputReady || !page || page !== binding.input) staleInput()
      const current = await page.current(signal).catch((error) => {
        if (page === binding.input && error instanceof BrowserFault &&
            (error.detail.code === "stale-target" || error.detail.code === "protocol-error"))
          this.retireDocument(binding)
        throw error
      })
      if (visual && current.geometry !== binding.viewGeometry) staleInput()
      if (field && !command.ref && (await queuedFocus)?.focus !== current.focus) staleInput()
      if (params) {
        const point = command.action === "drag" ? (params.type === "drop" ? command.to : command.from)
          : "at" in command ? command.at : undefined
        const hitTest = params.type === "mousePressed" || params.type === "mouseWheel" || params.type === "drop" || command.action === "hover"
        const ref = field ? command.ref : hitTest && point && "ref" in point ? point.ref : undefined
        if (ref) {
          const test = field ? "this.getRootNode().activeElement===this"
            : `(()=>{const hit=this.getRootNode().elementFromPoint(${Number(params.x)},${Number(params.y)});return hit===this||this.contains(hit)})()`
          const result = await this.callOnNode(binding, ref,
            `function(){return this.isConnected && (${test})}`, signal)
          if (!targetConfirmed.safeParse(result).success) staleInput()
        }
      }
      check()
    }
    return {
      check: validate, sent,
      event: (params: JsonObject): DispatchGuard => ({
        check: () => {
          // After a press, even cancellation needs a single cleanup release.
          // Never release onto a replacement document or another lease.
          if (command.action !== "cdp" && (params.type === "mouseReleased" || params.type === "keyUp" || params.type === "dragCancel")) {
            if (page !== binding.input || this.bindings.get(this.key(binding.target)) !== binding) staleInput()
            return
          }
          return validate(params)
        },
        sent,
      }),
    }
  }

  private async bound(
    binding: Binding,
    command: BoundCommand,
    signal: AbortSignal,
    guard?: DispatchGuard & { event(params: JsonObject): DispatchGuard }
  ): Promise<JsonValue> {
    const input: SendInput = (method, params, eventSignal, sent) => {
      if (!guard) staleInput()
      const event = guard.event(params)
      return this.input(binding, method, params, eventSignal, sent ? {
        check: event.check,
        sent: () => {
          event.sent?.()
          sent()
        },
      } : event)
    }
    const send = async (method: string, params: JsonObject = {}) => {
      try {
        return method.startsWith("Input.")
          ? await input(method, params, signal)
          : await binding.connection.send(method, params, signal, binding.sessionId, DOM_INPUT.has(method) ? guard : undefined)
      } catch (error) {
        if (error instanceof BrowserFault)
          throw new BrowserFault({
            ...error.detail,
            message: `${method}: ${error.detail.message}`,
          })
        throw error
      }
    }
    const root = (method: string, params: JsonObject) =>
      binding.connection.send(method, params, signal)
    switch (command.action) {
      case "capabilities": {
        const transport =
          this.entry(binding.target.browser).definition.transport ?? "direct"
        const extension = transport === "extension"
        return {
          target: binding.target,
          transport,
          scopedObservation: true,
          semanticLocators: true,
          dialogs: true,
          children: true,
          retainedResults: !this.ownedTargets.get(this.key(binding.target))
            ?.browserContextId,
          downloads: extension
            ? {
                url: true,
                ref: false,
                completion: "browser-download-id",
                continuation: "downloadStatus(id)",
              }
            : { url: true, ref: true, completion: "protocol-events" },
          cursor: extension,
          recording: {
            state: "preflight-required",
            scope: "exact-tab",
            pageFocus: this.focusPolicy === "off"
              ? "unchanged; hidden pages may not paint"
              : this.focusPolicy === "lease"
                ? "emulated for the tab lease; never activates the tab"
                : "emulated during capture; disabled after the last consumer; never activates the tab",
            cursor: "dispatched-pointer",
            requires: ["mako-video"],
            completion: "record().stop() then recording.status()",
          },
          taskGroups: extension,
          isolatedContexts: !extension,
        }
      }
      case "children": {
        const result = targetsResult.parse(await root("Target.getTargets", {}))
        return {
          children: result.targetInfos
            .filter((t) => t.openerId === binding.target.tab)
            .map((t) => ({
              browser: binding.target.browser,
              tab: t.targetId,
              title: t.title,
              url: t.url,
            })),
          note: "Claim the exact child tab before acting. A page-created popup may activate a browser window.",
        }
      }
      case "retain": {
        const key = this.key(binding.target)
        const owned = this.ownedTargets.get(key)
        if (!owned || owned.owner !== binding.owner)
          fault("invalid-request", "Only a task-owned tab can be retained.")
        if (owned.browserContextId)
          fault(
            "invalid-request",
            "An isolated-context tab cannot outlive its task."
          )
        if (
          this.entry(binding.target.browser).definition.transport ===
          "extension"
        )
          await send("Mako.retainTarget", { name: command.name })
        this.ownedTargets.delete(key)
        return { retained: true, name: command.name, target: binding.target }
      }
      case "recording": {
        return z
          .json()
          .parse(
            await this.recordings.start(
              binding.owner,
              binding.target,
              binding.connection,
              binding.sessionId,
              command.options ?? {},
              signal,
              binding.capture
            )
          )
      }
      case "observe": {
        const lineage = binding.lineage
        const info = await root("Target.getTargetInfo", {
          targetId: binding.target.tab,
        })
        if (targetReply.parse(info).targetInfo.targetId !== binding.target.tab) staleInput()
        const scoped = command.within.length > 0 || command.match !== undefined
        const readTree = async () => {
          if (!scoped)
            return send(
              "Accessibility.getFullAXTree",
              command.frameId ? { frameId: command.frameId } : {}
            )
          if (command.frameId)
            fault(
              "invalid-request",
              "Scoped reads currently require the selected page's main frame; select an out-of-process frame as its own tab or use an explicit frame observation."
            )
          const visibility = z
            .object({
              result: z.object({ value: z.enum(["visible", "hidden"]) }),
            })
            .parse(
              await send("Runtime.evaluate", {
                expression: "document.visibilityState",
                returnByValue: true,
              })
            ).result.value
          // queryAXTree compares roles case-sensitively; any other spelling filters the snapshot instead.
          const exactNames = [...command.within, ...(command.match ? [command.match] : [])].every(
            (scope) => scope.name !== undefined && isExactName(scope.name) && scope.role === scope.role.toLowerCase()
          )
          if (visibility === "hidden" || !exactNames) {
            // queryAXTree waits for a visual lifecycle update, which Chromium
            // can throttle for occluded pages. A synchronous snapshot remains
            // read-only and does not activate or change focus on the page.
            // queryAXTree also matches only exact names, and needs one.
            const snapshot = z
              .object({ nodes: z.array(AccessibilityNodeSchema) })
              .parse(await send("Accessibility.getFullAXTree"))
            return { nodes: scopeAccessibilityNodes(snapshot.nodes, command) }
          }
          const document = z
            .object({ root: z.object({ backendNodeId: z.number() }) })
            .parse(await send("DOM.getDocument", { depth: 0 }))
          let backendNodeId = document.root.backendNodeId
          for (const scope of command.within) {
            const result = z
              .object({ nodes: z.array(AccessibilityNodeSchema) })
              .parse(
                await send("Accessibility.queryAXTree", {
                  backendNodeId,
                  role: scope.role,
                  accessibleName: String(scope.name),
                })
              )
            const matches = result.nodes.filter(
              (node) =>
                node.backendDOMNodeId !== backendNodeId &&
                !node.ignored &&
                inScope(node.role?.value, node.name?.value ?? "", scope)
            )
            if (matches.length !== 1 || !matches[0]?.backendDOMNodeId)
              fault(
                "invalid-request",
                `Scope requires one ${scopeLabel(scope)}; found ${matches.length}. Observe and disambiguate the container.`
              )
            backendNodeId = matches[0]!.backendDOMNodeId!
          }
          const params: JsonObject = { backendNodeId }
          if (command.match) {
            params.role = command.match.role
            params.accessibleName = String(command.match.name)
          }
          const subtree = z
            .object({ nodes: z.array(AccessibilityNodeSchema) })
            .parse(await send("Accessibility.queryAXTree", params))
          if (command.within.length)
            subtree.nodes = subtree.nodes.filter(
              (node) => node.backendDOMNodeId !== backendNodeId
            )
          return subtree
        }
        const [tree, metrics] = await Promise.all([
          readTree(),
          scoped
            ? Promise.resolve(null)
            : pageMetrics(binding.connection, binding.sessionId, signal).catch(
                () => null
              ),
        ])
        const result = z
          .object({ nodes: z.array(AccessibilityNodeSchema) })
          .parse(tree)
        // AX omits some empty values and may abbreviate others. Read the actual
        // matched control, using its backend identity, for exact assertions.
        if (command.match) {
          for (const node of result.nodes.slice(
            command.offset,
            command.offset + command.maxNodes
          )) {
            if (
              !node.backendDOMNodeId ||
              !["textbox", "searchbox", "combobox"].includes(
                String(node.role?.value)
              )
            )
              continue
            const response = await this.callOnBackendNode(
              binding,
              node.backendDOMNodeId,
              "function(){if(!this.isConnected)throw Error('Element detached: observe again');return typeof this.value==='string'?this.value:this.isContentEditable?this.textContent:null}",
              signal
            )
            const value = z
              .object({ result: z.object({ value: z.string().nullable() }) })
              .parse(response).result.value
            if (value !== null) node.value = { value }
          }
        }
        // A navigation during this read replaces the map; refs minted for the
        // old document stay in the old one and the read fails below.
        const refIds = binding.refIds
        const observation = browserObservation({
          refFor: (backendNodeId) => {
            let ref = refIds.get(backendNodeId)
            if (ref === undefined) refIds.set(backendNodeId, (ref = `e${++this.refCount}`))
            return ref
          },
          target: binding.target,
          info,
          nodes: result.nodes,
          maxNodes: command.maxNodes,
          offset: command.offset,
          query: command.query,
          interactiveOnly: command.interactiveOnly,
          exactValues: command.match !== undefined,
          viewport: metrics
            ? {
                ...metrics.cssVisualViewport,
                contentWidth: metrics.cssContentSize.width,
                contentHeight: metrics.cssContentSize.height,
              }
            : undefined,
        })
        if (binding.lineage !== lineage)
          fault(
            "stale-target",
            "The document changed during observation. Read this tab again."
          )
        const semanticNodes = observation.value.nodes.map((node) => {
          const semantic = { ...node }
          delete semantic.ref
          return semantic
        })
        const digest = createHash("sha256")
          .update(
            JSON.stringify({
              ...observation.value,
              nodes: semanticNodes,
            })
          )
          .digest("base64url")
        // Refs from earlier reads of this document stay usable: each names
        // the same node. Past the bound, older refs are refused, never reused.
        if (binding.refs.size + observation.refs.size > MAX_PAGE_REFS) binding.refs.clear()
        if (refIds.size > MAX_PAGE_REFS) refIds.clear()
        if (
          command.since !== undefined &&
          binding.observation?.token === command.since &&
          binding.observation.digest === digest &&
          binding.observation.refs.length === observation.refs.size &&
          [...observation.refs].every(([ref, id], i) => binding.observation?.refs[i] === ref && binding.refs.get(ref) === id)
        ) {
          return {
            target: { ...binding.target },
            observation: binding.observation.token,
            lineage,
            unchanged: true,
          }
        }
        for (const [ref, id] of observation.refs) binding.refs.set(ref, id)
        const token = randomUUID()
        binding.observation = {
          token,
          digest,
          refs: [...observation.refs.keys()],
        }
        return { ...observation.value, observation: token, lineage }
      }
      case "screenshot": {
        if (
          Number(command.fullPage) +
            Number(command.ref !== undefined) +
            Number(command.region !== undefined) >
          1
        )
          fault(
            "invalid-request",
            "Choose one screenshot scope: fullPage, ref, or region."
          )
        const box = command.ref
          ? await this.box(binding, command.ref, signal)
          : undefined
        const before = await binding.input?.current(signal).catch(() => undefined)
        const { result, geometry } = await this.capturePixels(binding, {
          fullPage: command.fullPage,
          maxSide: command.maxSide,
          box,
          region: command.region,
          format: command.format,
          quality: command.quality,
        }, signal)
        const { width, height } = imageSize(Buffer.from(result.data, "base64"))
        const coordinates = {
          units: "CSS pixels",
          imageWidth: width,
          imageHeight: height,
          imageScaleX: width / geometry.clip.width,
          imageScaleY: height / geometry.clip.height,
          devicePixelRatio: geometry.devicePixelRatio,
          pageX: geometry.clip.x,
          pageY: geometry.clip.y,
          viewportPageX: geometry.viewport.pageX,
          viewportPageY: geometry.viewport.pageY,
          viewportWidth: geometry.viewport.clientWidth,
          viewportHeight: geometry.viewport.clientHeight,
          instruction:
            "For click coordinates: x = imageX / imageScaleX + pageX - viewportPageX; y = imageY / imageScaleY + pageY - viewportPageY. Use scroll to bring offscreen content into the viewport before clicking it.",
        }
        const view = randomUUID()
        const after = await binding.input?.current(signal).catch(() => undefined)
        binding.viewGeometry = before?.geometry === after?.geometry ? after?.geometry : undefined
        binding.view = view
        return {
          target: { ...binding.target },
          view,
          coordinates,
          clip: geometry.clip,
          mimeType: command.format === "png" ? "image/png" : "image/jpeg",
          data: result.data,
        }
      }
      case "events": {
        const events: JsonObject[] = []
        let bytes = 0
        let more = false
        for (const event of binding.events) {
          if (event.cursor <= command.after) continue
          const entry: JsonObject = {
            cursor: event.cursor,
            method: event.method,
            params: event.params,
            sessionId: event.sessionId ?? null,
          }
          const size = Buffer.byteLength(JSON.stringify(entry)) + 1
          if (
            events.length >= command.limit ||
            bytes + size > OBSERVATION_BUDGET_BYTES
          ) {
            more = true
            break
          }
          bytes += size
          events.push(entry)
        }
        return {
          target: { ...binding.target },
          events,
          cursor:
            events.length > 0
              ? z.number().parse(events[events.length - 1].cursor)
              : command.after,
          more,
          gap:
            command.after > 0 &&
            binding.events.length === EVENT_ENTRY_LIMIT &&
            command.after < binding.events[0].cursor,
        }
      }
      case "evaluate": {
        const contextId = command.frameId
          ? await this.frameContext(binding, command.frameId, signal)
          : undefined
        const evaluation: JsonObject = {
          expression: command.expression,
          awaitPromise: true,
          returnByValue: true,
        }
        if (contextId !== undefined) evaluation.contextId = contextId
        const result = await send("Runtime.evaluate", evaluation)
        const thrown = z
          .object({
            exceptionDetails: z.object({
              text: z.string().optional(),
              lineNumber: z.number().optional(),
              columnNumber: z.number().optional(),
              exception: z
                .object({ description: z.string().optional(), value: z.json().optional() })
                .optional(),
            }),
          })
          .safeParse(result)
        if (thrown.success) {
          const details = thrown.data.exceptionDetails
          const description =
            details.exception?.description?.split("\n")[0] ??
            (details.exception?.value !== undefined ? JSON.stringify(details.exception.value) : details.text ?? "exception")
          throw new BrowserFault({
            code: "protocol-error",
            message: `Page script threw ${description.slice(0, 500)} at line ${(details.lineNumber ?? 0) + 1}, column ${(details.columnNumber ?? 0) + 1}. Effects before the throw remain.`,
            outcome: "rejected",
          })
        }
        return result
      }
      case "navigate": {
        const navigation = await navigatePage(
          binding.connection,
          binding.sessionId,
          pageUrl(command.url, this.entry(binding.target.browser).definition.transport),
          signal,
          command.waitUntil ?? "load",
          command.timeoutMs
        )
        // The navigation retired the input guard of the document it left. The caller chose this one, so it is
        // watched too: input right after a navigation, or after openTab, needs no observation first.
        await this.watchInput(binding, signal)
        return navigation
      }
      case "close": {
        binding.intentionalDetach = true
        const key = this.key(binding.target)
        const owned = this.ownedTargets.get(key)
        const result = owned?.browserContextId
          ? await root("Target.disposeBrowserContext", {
              browserContextId: owned.browserContextId,
            })
          : await root("Target.closeTarget", {
              targetId: binding.target.tab,
            })
        this.recordings.stopTarget(
          binding.owner,
          binding.target,
          "Tab lease ended"
        )
        this.endBinding(this.bindings.get(key), "Tab binding ended")
        this.bindings.delete(key)
        this.ownedTargets.delete(key)
        return result
      }
      case "release": {
        binding.intentionalDetach = true
        await binding.focus.close()
        const result = await root("Target.detachFromTarget", {
          sessionId: binding.sessionId,
        })
        this.recordings.stopTarget(
          binding.owner,
          binding.target,
          "Tab lease ended"
        )
        this.endBinding(binding, "Tab binding ended")
        this.bindings.delete(this.key(binding.target))
        return result
      }
      case "cdp": {
        if ((command.method.startsWith("Browser.") && command.method !== "Browser.getVersion") ||
            (command.method.startsWith("SystemInfo.") && !["SystemInfo.getInfo", "SystemInfo.getProcessInfo"].includes(command.method)) ||
            command.method.startsWith("Storage.") ||
            ["Network.setCookie", "Network.setCookies", "Network.deleteCookies", "Network.clearBrowserCookies", "Network.clearBrowserCache"].includes(command.method))
          fault("invalid-request", "This raw command changes browser/profile state outside the tab lease. Use cookies for profile cookie operations and managed open/release/close for target lifecycle. Browser-wide administration belongs to the owning supervisor.")
        if (command.method === "Emulation.setFocusEmulationEnabled")
          fault("invalid-request", "Focus emulation belongs to managed input and live capture; raw changes would interrupt other consumers of this tab.")
        if (["Page.startScreencast", "Page.stopScreencast", "Page.screencastFrameAck"].includes(command.method))
          fault("invalid-request", "Use tab.record() for capture; recording and live preview share this tab's stream.")
        if (command.method === "Page.captureScreenshot")
          return binding.capture.screenshot(() => send(command.method, command.params))
        // Target lifecycle stays in the owner so raw protocol calls cannot silently change its bindings.
        if (
          command.method.startsWith("Target.") &&
          ![
            "Target.getTargets",
            "Target.getTargetInfo",
            "Target.activateTarget",
          ].includes(command.method)
        )
          fault(
            "invalid-request",
            "Use open, select, release and close for target lifecycle. Other CDP domains are available through this exact session."
          )
        if (
          command.method === "Target.getTargetInfo" ||
          command.method === "Target.activateTarget"
        )
          return root(command.method, { targetId: binding.target.tab })
        if (command.method === "Page.navigate") {
          const url = z.string().safeParse(command.params.url)
          if (!url.success) fault("invalid-request", "Page.navigate needs url.")
          return send(command.method, {
            ...command.params,
            url: pageUrl(url.data, this.entry(binding.target.browser).definition.transport),
          })
        }
        return command.method.startsWith("Target.") ||
          command.method.startsWith("Browser.") ||
          command.method.startsWith("SystemInfo.")
          ? root(command.method, command.params)
          : send(command.method, command.params)
      }
      case "type": {
        const field = command.ref
          ? await this.focusEditable(binding, command.ref, signal, guard)
          : await this.activeEditable(binding, signal)
        if (command.clear && field.length > 0) {
          await this.keyPress(
            input,
            { key: "a", code: "KeyA", keyCode: 65 },
            0,
            signal,
            { commands: ["selectAll"] }
          )
        }
        // Selection replacement is one edit. Clearing first emits an intermediate
        // empty input event that controlled forms may reject or use to move focus.
        if (command.clear && field.length > 0 && command.text === "")
          await this.keyPress(input, keySpec("Backspace"), 0, signal)
        else if (command.text !== "") {
          // A recording's key hint shows what was typed, never a password: secret fields show dots.
          await input("Input.insertText", { text: command.text }, signal, () =>
            this.recordings.key(binding.target, { text: field.secret ? "•".repeat(Math.min(12, command.text.length)) : command.text }))
        }
        if (command.submit) {
          await this.keyPress(input, keySpec("Enter"), 0, signal, {
            sent: () => this.recordings.key(binding.target, { key: keyLabel("Enter", 0) }),
          })
        }
        return {
          field: field.tag,
          cleared: command.clear && field.length > 0 ? field.length : 0,
          inserted: command.text.length,
          submitted: command.submit,
        }
      }
      case "press": {
        if (command.ref)
          await this.focusEditable(binding, command.ref, signal, guard, false)
        const spec = keySpec(command.key)
        const modifiers = modifierMask(command.modifiers)
        await this.keyPress(input, spec, modifiers, signal, {
          sent: () => this.recordings.key(binding.target, { key: keyLabel(command.key, modifiers) }),
        })
        return { key: command.key, modifiers: command.modifiers ?? [] }
      }
      case "upload": {
        if (!command.files.every(isAbsolute))
          fault(
            "invalid-request",
            "Upload paths must be explicit absolute local paths."
          )
        return send("DOM.setFileInputFiles", {
          backendNodeId: this.node(binding, command.ref),
          files: command.files,
        })
      }
      case "hover": {
        const point = await this.resolvePoint(binding, command.at, signal)
        await send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          ...point,
          button: "none",
          pointerType: "mouse",
        })
        return { ...point }
      }
      case "drag":
        return this.dragBetween(
          input,
          binding,
          command.from,
          command.to,
          command.steps,
          modifierMask(command.modifiers),
          signal
        )
      case "inspect": {
        const result = await this.callOnNode(
          binding,
          command.ref,
          `function(){if(!this.isConnected)throw Error('Element detached: observe again');const names=${JSON.stringify(command.attributes ?? null)},styles=${JSON.stringify(command.styles ?? [])};const r=this.getBoundingClientRect(),cs=getComputedStyle(this);const attributes={};for(const n of names??this.getAttributeNames().slice(0,24)){const v=this.getAttribute(n);if(v!==null)attributes[n]=v.slice(0,500)}const style={};for(const n of styles)style[n]=cs.getPropertyValue(n);const text=String(this.innerText??this.textContent??'').replace(/\\s+/g,' ').trim();const out={tag:this.tagName.toLowerCase(),text:text.slice(0,2000),attributes,box:{x:r.x,y:r.y,width:r.width,height:r.height},visible:cs.display!=='none'&&cs.visibility!=='hidden'&&r.width>0&&r.height>0,inViewport:r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth};if(text.length>2000)out.textLength=text.length;if(styles.length)out.styles=style;if(typeof this.value==='string')out.value=this.value.slice(0,2000);if(typeof this.checked==='boolean')out.checked=this.checked;if(typeof this.disabled==='boolean')out.disabled=this.disabled;return out}`,
          signal
        )
        return z.object({ result: z.object({ value: z.json() }) }).parse(result).result.value
      }
      case "scrollIntoView": {
        const result = await this.callOnNode(
          binding,
          command.ref,
          "function(){if(!this.isConnected)throw Error('Element detached: observe again');this.scrollIntoView({block:'center',inline:'center',behavior:'instant'});const r=this.getBoundingClientRect();return {box:{x:r.x,y:r.y,width:r.width,height:r.height},scrollX:window.scrollX,scrollY:window.scrollY}}",
          signal,
          guard
        )
        return z.object({ result: z.object({ value: z.json() }) }).parse(result).result.value
      }
      case "scroll": {
        // The page listens for the scroll before the wheel is sent, so a scroll that ends before its reply is not
        // missed. A failed arm only means the settle below falls back to watching the position.
        const [point] = await Promise.all([
          command.at ? this.resolvePoint(binding, command.at, signal) : this.viewportCentre(binding, signal),
          send("Runtime.evaluate", { expression: SCROLL_ARM }).catch(() => undefined),
        ])
        await send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          ...point,
          deltaX: command.deltaX,
          deltaY: command.deltaY,
          pointerType: "mouse",
        })
        const position = scrollResult.safeParse(
          await send("Runtime.evaluate", {
            expression: scrollSettleScript(point, command.deltaX, command.deltaY),
            awaitPromise: true,
            returnByValue: true,
          })
        )
        return {
          ...point,
          scrollX: position.success ? position.data.result.value.x : null,
          scrollY: position.success ? position.data.result.value.y : null,
        }
      }
      case "click":
        return this.clickAt(
          input,
          binding,
          command.at,
          command.button,
          command.count,
          modifierMask(command.modifiers),
          signal
        )
      case "dialog": {
        if (command.auto) binding.dialogPolicy = command.auto
        let answered: DialogState | null = null
        if (command.respond) {
          if (!binding.dialog)
            fault(
              "invalid-request",
              "No dialog is open on this tab. Read the pending dialog first, or set auto for future ones."
            )
          answered = binding.dialog
          const answer: JsonObject = { accept: command.respond === "accept" }
          if (command.promptText !== undefined)
            answer.promptText = command.promptText
          await send("Page.handleJavaScriptDialog", answer)
          // Answering may synchronously open another dialog. Do not erase its
          // state or restore focus while that new modal blocks the renderer.
          if (binding.dialog === answered) binding.dialog = null
          await binding.focus.setDialogOpen(binding.dialog !== null)
        }
        const describe = (dialog: DialogState): JsonObject => ({
          type: dialog.type,
          message: dialog.message,
          defaultPrompt: dialog.defaultPrompt ?? null,
          url: dialog.url ?? null,
          openedAt: dialog.openedAt,
        })
        return {
          pending: binding.dialog ? describe(binding.dialog) : null,
          answered: answered
            ? { ...describe(answered), respond: command.respond ?? null }
            : null,
          auto: binding.dialogPolicy,
        }
      }
      case "downloadStatus": {
        if (
          this.entry(binding.target.browser).definition.transport !==
          "extension"
        )
          fault(
            "unavailable",
            "Download IDs are available through the browser extension."
          )
        return this.exportDownload(
          binding,
          extensionDownloadSchema.parse(
            await send("Mako.downloadStatus", {
              id: command.id,
              timeoutMs: command.timeoutMs,
            })
          )
        )
      }
      case "download": {
        if (!isAbsolute(command.directory))
          fault("invalid-request", "directory must be an absolute local path.")
        const directory = await stat(command.directory).catch(() => null)
        if (!directory?.isDirectory())
          fault(
            "invalid-request",
            `${command.directory} is not an existing directory.`
          )
        if (!command.at && !command.url)
          fault("invalid-request", "Pass at (an element to click) or url.")
        if (
          this.entry(binding.target.browser).definition.transport ===
          "extension"
        ) {
          if (!command.url || command.at)
            fault(
              "invalid-request",
              "Extension downloads require an explicit http(s) URL. No click was dispatched. Page-triggered downloads can be inspected in the browser; their IDs cannot safely be inferred from a filename."
            )
          const result = extensionDownloadSchema.parse(
            await send("Mako.download", {
              url: command.url,
              timeoutMs: command.timeoutMs,
            })
          )
          if (binding.downloadExports.size >= 128) {
            const completed = [...binding.downloadExports].find(
              ([, entry]) => entry.path
            )
            if (completed) binding.downloadExports.delete(completed[0])
          }
          binding.downloadExports.set(result.id, {
            directory: command.directory,
          })
          return this.exportDownload(binding, result)
        }
        const known = new Set(binding.downloads.keys())
        await send("Page.setDownloadBehavior", {
          behavior: "allow",
          downloadPath: command.directory,
        })
        if (command.at)
          await this.clickAt(input, binding, command.at, "left", 1, 0, signal)
        else if (command.url) {
          const url = pageUrl(command.url)
          if (!url.startsWith("http"))
            fault("invalid-request", "url must be http or https.")
          await send("Page.navigate", { url })
        }
        const deadline = Date.now() + command.timeoutMs
        let download: DownloadState | undefined
        while (Date.now() < deadline) {
          signal.throwIfAborted()
          download = [...binding.downloads.values()].find(
            (entry) => !known.has(entry.guid)
          )
          if (download && download.state !== "inProgress") break
          await new Promise((resolve) => setTimeout(resolve, 100))
        }
        if (!download)
          throw new BrowserFault({
            code: "timed-out",
            message: `No download started within ${command.timeoutMs} ms. The click or URL may not trigger a file download; observe the tab.`,
            outcome: "unknown",
          })
        const path = download.suggestedFilename
          ? join(command.directory, download.suggestedFilename)
          : null
        const saved = path ? await stat(path).catch(() => null) : null
        return {
          guid: download.guid,
          state: download.state,
          url: download.url ?? null,
          suggestedFilename: download.suggestedFilename ?? null,
          path,
          bytes: saved?.size ?? download.receivedBytes ?? null,
          note:
            download.state === "completed"
              ? saved
                ? null
                : "The browser reported completion but the file is not at the suggested path; the browser may have renamed it to avoid a clash. List the directory."
              : download.state === "canceled"
                ? "The download was cancelled."
                : `The download was still in progress after ${command.timeoutMs} ms.`,
        }
      }
      case "pdf": {
        if (!isAbsolute(command.path))
          fault("invalid-request", "path must be an absolute local file path.")
        const parent = await stat(dirname(command.path)).catch(() => null)
        if (!parent?.isDirectory())
          fault(
            "invalid-request",
            `${dirname(command.path)} is not an existing directory.`
          )
        const print: JsonObject = {
          landscape: command.landscape,
          printBackground: command.printBackground,
          scale: command.scale,
        }
        if (command.paperWidth !== undefined)
          print.paperWidth = command.paperWidth
        if (command.paperHeight !== undefined)
          print.paperHeight = command.paperHeight
        if (command.pageRanges !== undefined)
          print.pageRanges = command.pageRanges
        const result = pdfResult.parse(await send("Page.printToPDF", print))
        const bytes = Buffer.from(result.data, "base64")
        await writeFile(command.path, bytes)
        return { path: command.path, bytes: bytes.byteLength }
      }
      case "cookies": {
        switch (command.operation) {
          case "list": {
            const info = await root("Target.getTargetInfo", {
              targetId: binding.target.tab,
            })
            const current = z
              .object({ targetInfo: z.object({ url: z.string() }) })
              .parse(info).targetInfo.url
            const listed = cookieList.parse(
              await send("Network.getCookies", {
                urls: command.urls ?? [current],
              })
            )
            return {
              cookies: listed.cookies.map((cookie) => ({
                name: cookie.name,
                domain: cookie.domain,
                path: cookie.path,
                expires: cookie.expires ?? null,
                secure: cookie.secure ?? false,
                httpOnly: cookie.httpOnly ?? false,
                sameSite: cookie.sameSite ?? null,
                ...(command.includeValues
                  ? { value: cookie.value }
                  : { valueLength: cookie.value.length }),
              })),
            }
          }
          case "set": {
            if (!command.cookies?.length)
              fault("invalid-request", "cookies is required for set.")
            for (const cookie of command.cookies)
              if (!cookie.url && !cookie.domain)
                fault(
                  "invalid-request",
                  `Cookie ${cookie.name} needs url or domain.`
                )
            await send("Network.setCookies", { cookies: command.cookies })
            return { set: command.cookies.map((cookie) => cookie.name) }
          }
          case "delete": {
            if (!command.name)
              fault("invalid-request", "name is required for delete.")
            const removal: JsonObject = { name: command.name }
            if (command.url !== undefined) removal.url = command.url
            if (command.domain !== undefined) removal.domain = command.domain
            if (command.path !== undefined) removal.path = command.path
            await send("Network.deleteCookies", removal)
            return { deleted: command.name }
          }
          case "clear":
            await send("Network.clearBrowserCookies")
            return { cleared: true }
          default:
            return fault("invalid-request", "Unknown cookie operation.")
        }
      }
      case "frames": {
        const tree = await send("Page.getFrameTree")
        const frames: JsonObject[] = []
        const walk = (value: JsonValue, depth: number) => {
          const node = frameNode.safeParse(value)
          if (!node.success) return
          frames.push({
            id: node.data.frame.id,
            parentId: node.data.frame.parentId ?? null,
            url: node.data.frame.url,
            name: node.data.frame.name ?? null,
            origin: node.data.frame.securityOrigin ?? null,
            depth,
          })
          for (const child of node.data.childFrames ?? [])
            walk(child, depth + 1)
        }
        walk(tree.frameTree, 0)
        return {
          frames,
          note: "Same-process frames accept frameId on observe and evaluate. Out-of-process iframes appear as separate iframe targets in tabs.",
        }
      }
      case "wait": {
        const started = Date.now()
        const deadline = started + command.timeoutMs
        if (command.for.networkIdle && !binding.network.enabled) {
          await send("Network.enable")
          binding.network.enabled = true
        }
        const conditions = command.for
        const domCondition =
          conditions.selector !== undefined || conditions.text !== undefined
        // A selector or text alone is watched on the page and answers on the mutation that meets it. The tab's URL,
        // title and network are read from here, so a wait that names one of them polls.
        if (domCondition && conditions.url === undefined && conditions.title === undefined && !conditions.networkIdle) {
          const satisfied = await this.waitForDom(binding, conditions, deadline, signal)
          return { satisfied, elapsedMs: Date.now() - started }
        }
        const check = domLookScript(conditions.selector ?? null, conditions.text ?? null, conditions.hidden)
        let pause = WAIT_POLL_MS
        const settled = async () => {
          if (domCondition) {
            const dom = await send("Runtime.evaluate", { expression: check, returnByValue: true }).then(
              (result) => waitResult.parse(result).result.value,
              (cause: unknown) => {
                // A navigation replaces the document mid-check; the next poll reads the new one.
                if (cause instanceof Error && CONTEXT_GONE.test(cause.message)) return { met: false, ms: 0 }
                throw cause
              }
            )
            if ("invalid" in dom) fault("invalid-request", `selector ${JSON.stringify(conditions.selector)} is not valid CSS: ${dom.invalid}`)
            // Large pages make innerText slow; poll no more than a third of the page's time. The page times its own
            // check: the round trip also holds the socket and a busy Mac's scheduling, and backing off by those made a
            // small page's wait three times as late as the machine was slow.
            pause = Math.max(WAIT_POLL_MS, 2 * dom.ms)
            if (!dom.met) return false
          }
          let url = true
          if (conditions.url !== undefined || conditions.title !== undefined) {
            const { targetInfo } = z
              .object({ targetInfo: z.object({ url: z.string(), title: z.string() }) })
              .parse(await root("Target.getTargetInfo", { targetId: binding.target.tab }))
            url =
              targetInfo.url.includes(conditions.url ?? "") &&
              targetInfo.title.includes(conditions.title ?? "")
          }
          let idle = true
          if (conditions.networkIdle) {
            idle = binding.network.inflight.size === 0
            if (idle) {
              await new Promise((resolve) => setTimeout(resolve, 500))
              idle = binding.network.inflight.size === 0
            }
          }
          return url && idle
        }
        for (;;) {
          signal.throwIfAborted()
          if (await settled()) return { satisfied: true, elapsedMs: Date.now() - started }
          const remaining = deadline - Date.now()
          if (remaining <= 0) return { satisfied: false, elapsedMs: Date.now() - started }
          await new Promise((resolve) => setTimeout(resolve, Math.min(pause, remaining)))
        }
      }
      case "history": {
        const loaded = this.awaitLoad(binding, signal)
        if (command.go === "reload") await send("Page.reload", {})
        else {
          const history = historyResult.parse(
            await send("Page.getNavigationHistory")
          )
          const index = history.currentIndex + (command.go === "back" ? -1 : 1)
          const entry = history.entries[index]
          if (!entry) {
            loaded.cancel()
            return {
              moved: false,
              url: history.entries[history.currentIndex]?.url ?? null,
            }
          }
          await send("Page.navigateToHistoryEntry", { entryId: entry.id })
        }
        const completion = await loaded.promise
        const after = historyResult.parse(
          await send("Page.getNavigationHistory")
        )
        return {
          moved: true,
          completion,
          url: after.entries[after.currentIndex]?.url ?? null,
        }
      }
      case "selectOption": {
        if (command.value === undefined && command.label === undefined)
          fault("invalid-request", "Pass value or label.")
        const result = await this.callOnNode(
          binding,
          command.ref,
          `function(){if(!this.isConnected)return {refused:'Element detached: observe again'};if(this.tagName!=='SELECT')return {refused:'Element is not a <select>. Use click or type instead.'};const want=${JSON.stringify(command.value ?? null)};const label=${JSON.stringify(command.label ?? null)};const option=[...this.options].find(o=>want!==null?o.value===want:o.label.trim()===label.trim());if(!option)return {refused:'No option matches. Observe the available options again.'};this.value=option.value;this.dispatchEvent(new Event('input',{bubbles:true}));this.dispatchEvent(new Event('change',{bubbles:true}));return {value:option.value,label:option.label.trim()}}`,
          signal,
          guard
        )
        const answer = optionResult.parse(result).result.value
        if ("refused" in answer) throw new OptionRefusal({
          code: "invalid-request", message: answer.refused, outcome: "not-dispatched",
        })
        return answer
      }
    }
  }

  /**
   * Waits for a selector or text on the page itself: each arm checks once and then on every DOM mutation, so the wait
   * answers when the page changes rather than at the next poll. The deadline holds on both sides: the page ends its
   * arm, and the session ends it too, since a hidden or paused tab's timers may fire late or never. A navigation that
   * replaces the document mid-arm is armed again in the new one.
   *
   * An arm whose budget reaches the deadline is the last: once it ends unmet, by the page's timer or the session's, the
   * wait is over. Read off the clock instead, a timer that fired a few milliseconds early by `Date.now()` (Node's do
   * when a busy loop's cached clock is stale) left a sliver of the deadline and armed the page again for it.
   *
   * Every arm, the last too, gets `DOM_WAIT_GRACE_MS` past its budget before the session ends it, so a page answering
   * on its own timer is heard rather than raced. The session's end waits for the loop's input (`setImmediate`): when
   * the loop was held past it, an answer that had already come is read first rather than discarded. A wait whose page
   * answered no arm has checked nothing, so it doesn't say the condition wasn't met: it looks once more (`lastLook`).
   */
  private async waitForDom(
    binding: Binding,
    conditions: { selector?: string; text?: string; hidden: boolean },
    deadline: number,
    signal: AbortSignal
  ): Promise<boolean> {
    let answered = false
    const over = () => (answered ? false : this.lastLook(binding, conditions, signal))
    for (;;) {
      signal.throwIfAborted()
      const remaining = deadline - Date.now()
      if (remaining <= 0) return await over()
      const budget = Math.min(remaining, DOM_WAIT_REARM_MS)
      const last = budget === remaining
      const armed = Date.now()
      const lapse = new AbortController()
      let lapsing: NodeJS.Immediate | undefined
      const timer = setTimeout(() => { lapsing = setImmediate(() => lapse.abort()) }, budget + DOM_WAIT_GRACE_MS)
      try {
        const answer = await binding.connection.send(
          "Runtime.evaluate",
          {
            expression: domWaitScript(conditions.selector ?? null, conditions.text ?? null, conditions.hidden, budget),
            awaitPromise: true,
            returnByValue: true,
          },
          AbortSignal.any([signal, lapse.signal]),
          binding.sessionId
        )
        const dom = waitResult.parse(answer).result.value
        if ("invalid" in dom) fault("invalid-request", `selector ${JSON.stringify(conditions.selector)} is not valid CSS: ${dom.invalid}`)
        if (dom.met) return true
        answered = true
        // An arm ends well before its budget only when something else ended it, such as another arm on this page:
        // look again at the poll's pace rather than at once, so such a page can never spin the session.
        if (Date.now() - armed < budget / 2)
          await new Promise((resolve) => setTimeout(resolve, Math.min(WAIT_POLL_MS, Math.max(0, deadline - Date.now()))))
        else if (last) return false
      } catch (cause) {
        if (signal.aborted) throw cause
        // The page did not answer within its budget: arm again with a fresh check, or end at the deadline.
        if (lapse.signal.aborted) {
          if (last) return await over()
          continue
        }
        if (!(cause instanceof Error && CONTEXT_GONE.test(cause.message))) throw cause
        // The document went away under the arm; the new one may not have its context yet, so look again shortly.
        await new Promise((resolve) => setTimeout(resolve, Math.min(WAIT_POLL_MS, Math.max(0, deadline - Date.now()))))
      } finally {
        clearTimeout(timer)
        clearImmediate(lapsing)
      }
    }
  }

  /**
   * The answer of a page wait whose page answered none of its arms: one look (`domLookScript`), which needs no page
   * timer, so a tab whose timers don't run says the condition isn't met and a selector that isn't CSS is refused. A
   * page that doesn't answer the look within `DOM_WAIT_GRACE_MS` either is reported as not answering: nothing on it
   * was checked, so "not met" would be untrue.
   */
  private async lastLook(
    binding: Binding,
    conditions: { selector?: string; text?: string; hidden: boolean },
    signal: AbortSignal
  ): Promise<boolean> {
    const lapse = new AbortController()
    let lapsing: NodeJS.Immediate | undefined
    const timer = setTimeout(() => { lapsing = setImmediate(() => lapse.abort()) }, DOM_WAIT_GRACE_MS)
    try {
      const answer = await binding.connection.send(
        "Runtime.evaluate",
        { expression: domLookScript(conditions.selector ?? null, conditions.text ?? null, conditions.hidden), returnByValue: true },
        AbortSignal.any([signal, lapse.signal]),
        binding.sessionId
      )
      const dom = waitResult.parse(answer).result.value
      if ("invalid" in dom) fault("invalid-request", `selector ${JSON.stringify(conditions.selector)} is not valid CSS: ${dom.invalid}`)
      return dom.met
    } catch (cause) {
      if (signal.aborted) throw cause
      if (!lapse.signal.aborted && !(cause instanceof Error && CONTEXT_GONE.test(cause.message))) throw cause
      const wanted = JSON.stringify({ selector: conditions.selector, text: conditions.text })
      throw new BrowserFault({
        code: "timed-out",
        message: `The page didn't answer by the wait's deadline, so ${wanted} was never checked: it may be busy, stalled or navigating. Observe or screenshot it, then wait again.`,
        outcome: "not-dispatched",
      })
    } finally {
      clearTimeout(timer)
      clearImmediate(lapsing)
    }
  }

  /** A modal can suspend a renderer's input acknowledgement until answered.
   * Stop waiting on the event, but never treat that event as input success. */
  private async input(
    binding: Binding,
    method: string,
    params: JsonObject,
    signal: AbortSignal,
    guard: DispatchGuard
  ): Promise<JsonObject> {
    const interrupted = new AbortController()
    let dialog: DialogState | null = null
    const opened = () => {
      if (binding.dialogPolicy !== "ask" || !binding.dialog) return
      dialog = binding.dialog
      interrupted.abort()
    }
    const unsubscribe = binding.connection.onEvent((event) => {
      if (event.sessionId === binding.sessionId &&
          event.method === "Page.javascriptDialogOpening") opened()
    })
    try {
      // Dispatch before checking an already open dialog: this permits the one
      // button/key release that cleans up an interrupted press. The normal
      // command boundary refuses new input while a dialog is open.
      const pending = binding.connection.send(
        method, params, AbortSignal.any([signal, interrupted.signal]), binding.sessionId, guard
      )
      opened()
      try {
        return await pending
      } catch (error) {
        if (dialog && !signal.aborted && error instanceof BrowserFault &&
            error.detail.code === "cancelled" && error.detail.outcome === "unknown")
          throw new BrowserFault({
            code: "dialog-open",
            message: "A dialog interrupted input acknowledgement. The input may already have taken effect; do not repeat it. Read dialog({}), answer with dialog({respond:'accept'|'dismiss'}), then observe this exact tab before more input.",
            outcome: "unknown",
          })
        throw error
      }
    } finally {
      unsubscribe()
    }
  }

  /**
   * Move, press and release go out together, as Playwright and Puppeteer send a click: Chromium answers a move only
   * at its next animation frame (16 ms headless), so waiting for each reply cost a frame a click. Each event still
   * leaves only after the one before it has (the connection reports each as it goes): an input gate, such as the
   * live view's pointer, may hold an event, and a press must never overtake its move nor a release its press.
   *
   * A press that left is followed by exactly one release, with its own budget, even when the caller cancels or the
   * press's outcome is unknown; a release is never replayed. A press that never left gets no release.
   */
  private async clickAt(
    input: SendInput,
    binding: Binding,
    at: { ref: string } | { x: number; y: number },
    button: "left" | "right" | "middle",
    count: number,
    modifiers: number,
    signal: AbortSignal
  ): Promise<JsonValue> {
    const point = await this.resolvePoint(binding, at, signal)
    const pressed = {
      ...point,
      button,
      clickCount: count,
      modifiers,
      pointerType: "mouse",
    }
    const sent: Array<Promise<JsonObject>> = []
    // Only this event's socket write authorizes the next event. A failed
    // guard can itself lose a reply without any press having left.
    const dispatch = (params: JsonObject, eventSignal: AbortSignal) =>
      new Promise<boolean>((resolve) => {
        const reply = input("Input.dispatchMouseEvent", params, eventSignal, () => resolve(true))
        sent.push(reply)
        void reply.catch(() => resolve(false))
      })
    if (await dispatch({ type: "mouseMoved", ...point, button: "none", modifiers, pointerType: "mouse" }, signal)) {
      if (await dispatch({ type: "mousePressed", ...pressed, buttons: BUTTON_BITS[button] }, signal))
        await dispatch({ type: "mouseReleased", ...pressed, buttons: 0 }, AbortSignal.timeout(5000))
    }
    const replies = await Promise.allSettled(sent)
    const failures = replies.flatMap((reply) => (reply.status === "rejected" ? [reply.reason] : []))
    // A dialog that interrupted any reply says what to do next; it outranks the rest.
    const dialog = failures.find((error) => error instanceof BrowserFault && error.detail.code === "dialog-open")
    if (dialog) throw dialog
    const release = replies[2]
    if (release?.status === "fulfilled" && signal.aborted)
      throw new BrowserFault({
        code: "cancelled",
        message:
          "Click was dispatched and its button released before cancellation. Observe before deciding whether to click again.",
        outcome: "unknown",
      })
    // An event that never left rejected, so a click without failures has a fulfilled release.
    if (failures.length === 0 && release?.status === "fulfilled") return release.value
    throw failures[0]
  }

  /** Press, move in steps and release. A native HTML5 drag is intercepted
   * after the first move and finished with drag events, since synthetic
   * mouse events alone cannot complete one. */
  private async dragBetween(
    input: SendInput,
    binding: Binding,
    from: { ref: string } | { x: number; y: number },
    to: { ref: string } | { x: number; y: number },
    steps: number,
    modifiers: number,
    signal: AbortSignal
  ): Promise<JsonValue> {
    const send = (method: string, params: JsonObject = {}) =>
      input(method, params, signal)
    const session = (method: string, params: JsonObject = {}) =>
      binding.connection.send(method, params, signal, binding.sessionId)
    const mouse = (type: string, point: { x: number; y: number }, pressed: boolean, sent?: () => void) => {
      const params: JsonObject = {
        type,
        ...point,
        button: pressed || type !== "mouseMoved" ? "left" : "none",
        buttons: pressed ? 1 : 0,
        modifiers,
        pointerType: "mouse",
      }
      if (type !== "mouseMoved") params.clickCount = 1
      return input("Input.dispatchMouseEvent", params, signal, sent)
    }
    const start = await this.resolvePoint(binding, from, signal)
    await mouse("mouseMoved", start, false)
    let intercepted: JsonValue | undefined
    let noticed: (() => void) | undefined
    const unsubscribe = binding.connection.onEvent((event) => {
      if (event.sessionId !== binding.sessionId || event.method !== "Input.dragIntercepted") return
      intercepted = dragIntercepted.safeParse(event.params).data?.data
      noticed?.()
    })
    let html5: JsonValue | undefined
    let last = start
    let pressed = false
    try {
      await mouse("mousePressed", start, true, () => { pressed = true })
      const end = await this.resolvePoint(binding, to, signal)
      await session("Runtime.evaluate", {
        expression:
          "(()=>{let started=Promise.resolve(false),drag=null;const onDrag=e=>drag=e;const onMove=()=>{started=new Promise(done=>{addEventListener('dragstart',onDrag,{once:true,capture:true});setTimeout(()=>done(drag?!drag.defaultPrevented:false),0)})};addEventListener('mousemove',onMove,{once:true,capture:true});window.__makoDragEnd=async()=>{const value=await started;removeEventListener('mousemove',onMove,{capture:true});removeEventListener('dragstart',onDrag,{capture:true});delete window.__makoDragEnd;return value}})()",
      })
      const intercepting = await session("Input.setInterceptDrags", { enabled: true }).then(() => true, () => false)
      for (let step = 1; step <= steps; step++) {
        const point = {
          x: start.x + ((end.x - start.x) * step) / steps,
          y: start.y + ((end.y - start.y) * step) / steps,
        }
        if (html5 !== undefined)
          await send("Input.dispatchDragEvent", { type: "dragOver", ...point, data: html5, modifiers })
        else await mouse("mouseMoved", point, true)
        if (step === 1 && intercepting) {
          const started = z
            .object({ result: z.object({ value: z.boolean().optional() }) })
            .safeParse(
              await session("Runtime.evaluate", {
                expression: "window.__makoDragEnd?.()",
                awaitPromise: true,
                returnByValue: true,
              })
            )
          if (started.success && started.data.result.value) {
            if (intercepted === undefined)
              await new Promise<void>((resolve) => {
                noticed = resolve
                setTimeout(resolve, 2000)
              })
            html5 = intercepted
          }
          await session("Input.setInterceptDrags", { enabled: false }).catch(() => {})
          if (html5 !== undefined)
            await send("Input.dispatchDragEvent", { type: "dragEnter", ...point, data: html5, modifiers })
        }
        last = point
        await new Promise((resolve) => setTimeout(resolve, 16))
      }
      // A missing acknowledgement of the release is never permission to replay it.
      const released = () => { pressed = false }
      if (html5 !== undefined)
        await input("Input.dispatchDragEvent", { type: "drop", ...end, data: html5, modifiers }, signal, released)
      else await mouse("mouseReleased", end, false, released)
      if (signal.aborted)
        throw new BrowserFault({
          code: "cancelled",
          message: "The drag was dispatched and released before cancellation. Observe before deciding whether to drag again.",
          outcome: "unknown",
        })
      return { from: start, to: end, steps, mode: html5 !== undefined ? "html5" : "pointer" }
    } finally {
      unsubscribe()
      if (pressed) {
        // Release once with its own budget; never leave the button held.
        const cleanup = (method: string, params: JsonObject) =>
          input(method, params, AbortSignal.timeout(2000)).catch(() => {})
        if (html5 !== undefined)
          await cleanup("Input.dispatchDragEvent", { type: "dragCancel", ...last, data: html5, modifiers })
        await cleanup("Input.dispatchMouseEvent", {
          type: "mouseReleased", ...last, button: "left", buttons: 0, clickCount: 1, modifiers, pointerType: "mouse",
        })
        await binding.connection
          .send("Input.setInterceptDrags", { enabled: false }, AbortSignal.timeout(2000), binding.sessionId)
          .catch(() => {})
      }
    }
  }

  /** An execution context inside one same-process frame. */
  private async frameContext(
    binding: Binding,
    frameId: string,
    signal: AbortSignal
  ): Promise<number> {
    const world = await binding.connection.send(
      "Page.createIsolatedWorld",
      { frameId, worldName: "mako", grantUniveralAccess: true },
      signal,
      binding.sessionId
    )
    return isolatedWorld.parse(world).executionContextId
  }

  /** Resolve once this session's main frame reports load, or after ten seconds. */
  /**
   * Whether a directly reached browser runs headless. Its windows show on no screen, so each agent's tab opens in a
   * window of its own, in front: there it is visible to its page, which then runs its timers and draws its frames, and
   * covers nobody's tab. A headless background tab is hidden, and Linux Chromium then held its screenshots for 3 to
   * over 8 seconds at random, where a tab in its own window answered every one in 18–52 ms.
   */
  private headless(browser: string, connection: BrowserConnection, signal: AbortSignal): Promise<boolean> {
    // The extension reaches the person's own Chrome, and a desk page is the app's own window: neither is headless.
    const { transport, kind } = this.entry(browser).definition
    if (transport === "extension" || kind === "desk") return Promise.resolve(false)
    const known = this.headlessBrowsers.get(connection)
    if (known) return known
    const asked = connection.send("Browser.getVersion", {}, signal).then(
      (version) => browserVersion.safeParse(version).data?.userAgent.includes("HeadlessChrome") ?? false,
      () => {
        // Asked again next time: a cancelled read says nothing about the browser.
        this.headlessBrowsers.delete(connection)
        return false
      }
    )
    this.headlessBrowsers.set(connection, asked)
    return asked
  }

  private awaitLoad(binding: Binding, signal: AbortSignal) {
    let settle: ((value: "load" | "timeout") => void) | undefined
    const timer = setTimeout(() => settle?.("timeout"), 10_000)
    const unsubscribe = binding.connection.onEvent((event) => {
      if (
        event.sessionId === binding.sessionId &&
        event.method === "Page.lifecycleEvent" &&
        event.params.name === "load"
      )
        settle?.("load")
    })
    const abort = () => settle?.("timeout")
    signal.addEventListener("abort", abort, { once: true })
    const promise = new Promise<"load" | "timeout">((resolve) => {
      settle = (value) => {
        clearTimeout(timer)
        unsubscribe()
        signal.removeEventListener("abort", abort)
        settle = undefined
        resolve(value)
      }
    })
    return { promise, cancel: () => settle?.("timeout") }
  }

  private async keyPress(
    input: SendInput,
    spec: KeySpec,
    modifiers: number,
    signal: AbortSignal,
    { commands, sent }: { commands?: string[]; sent?: () => void } = {}
  ): Promise<void> {
    const down: JsonObject = {
      type: spec.text === undefined || commands ? "rawKeyDown" : "keyDown",
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.keyCode,
      nativeVirtualKeyCode: spec.keyCode,
      modifiers,
    }
    if (spec.text !== undefined && !commands) {
      down.text = spec.text
      down.unmodifiedText = spec.text
    }
    if (commands) down.commands = commands
    const release = () => input("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.keyCode,
      nativeVirtualKeyCode: spec.keyCode,
      modifiers,
    }, AbortSignal.timeout(5000))
    let pressed = false
    try {
      await input("Input.dispatchKeyEvent", down, signal, () => {
        pressed = true
        sent?.()
      })
    } catch (error) {
      if (pressed) await release().catch(() => {})
      throw error
    }
    await release()
    if (signal.aborted)
      throw new BrowserFault({
        code: "cancelled",
        message: "Key input was dispatched and released before cancellation. Observe before deciding whether to press again.",
        outcome: "unknown",
      })
  }

  private node(binding: Binding, ref: string): number {
    const id = binding.refs.get(ref)
    if (id === undefined)
      fault(
        "stale-target",
        `Ref "${ref}" is not from a read of this tab's current document. Observe the exact tab again and use a ref from that result.`
      )
    return id
  }

  private callOnNode(
    binding: Binding,
    ref: string,
    functionDeclaration: string,
    signal: AbortSignal,
    guard?: DispatchGuard
  ): Promise<JsonObject> {
    return this.callOnBackendNode(
      binding,
      this.node(binding, ref),
      functionDeclaration,
      signal,
      guard
    )
  }

  private async callOnBackendNode(
    binding: Binding,
    backendNodeId: number,
    functionDeclaration: string,
    signal: AbortSignal,
    guard?: DispatchGuard
  ): Promise<JsonObject> {
    let node: JsonObject
    try {
      node = await binding.connection.send(
        "DOM.resolveNode",
        {
          backendNodeId,
        },
        signal,
        binding.sessionId
      )
    } catch (error) {
      if (
        error instanceof BrowserFault &&
        error.detail.code === "protocol-error"
      )
        fault(
          "stale-target",
          `Backend node ${backendNodeId} no longer resolves to an element; the page changed. Observe the exact tab again.`
        )
      throw error
    }
    const {
      object: { objectId },
    } = z.object({ object: z.object({ objectId: z.string() }) }).parse(node)
    const result = await binding.connection.send(
      "Runtime.callFunctionOn",
      { objectId, returnByValue: true, functionDeclaration },
      signal,
      binding.sessionId,
      guard
    )
    const failure = z
      .object({
        exceptionDetails: z.object({
          exception: z
            .object({ description: z.string().optional() })
            .optional(),
          text: z.string().optional(),
        }),
      })
      .safeParse(result)
    if (failure.success)
      fault(
        "invalid-request",
        failure.data.exceptionDetails.exception?.description?.split("\n")[0] ??
          failure.data.exceptionDetails.text ??
          "The element could not be used."
      )
    return result
  }

  private async point(
    binding: Binding,
    ref: string,
    signal: AbortSignal
  ): Promise<{ x: number; y: number }> {
    const deadline = Date.now() + POINT_SETTLE_MS
    for (;;) {
      const point = pointResult.parse(await this.callOnNode(binding, ref, POINT_FUNCTION, signal)).result.value
      if ("x" in point) return point
      if (Date.now() >= deadline && point.blocked === "covered")
        fault("target-covered", `${ref} is covered at every visible point by ${point.by}. Nothing was clicked. Close or dismiss that first (often a dialog, menu or toast), or wait for it to go with tab.waitFor({hidden:true,selector}), then act again.`)
      if (Date.now() >= deadline && point.blocked === "hidden")
        fault("target-hidden", `${ref} ${point.why}, so there is nothing to click. Nothing was clicked. It may need a menu, tab or section opened first; observe again to find it shown.`)
      await new Promise((resolve) => setTimeout(resolve, 50))
      signal.throwIfAborted()
    }
  }

  private async box(
    binding: Binding,
    ref: string,
    signal: AbortSignal
  ): Promise<ElementBox> {
    const result = await this.callOnNode(
      binding,
      ref,
      "function(){if(!this.isConnected)throw Error('Element detached: observe again');this.scrollIntoView({block:'center',inline:'center',behavior:'instant'});const r=this.getBoundingClientRect();if(!r.width||!r.height)throw Error('Element has no box');const m=8;return {x:Math.max(0,r.x+window.scrollX-m),y:Math.max(0,r.y+window.scrollY-m),width:r.width+2*m,height:r.height+2*m}}",
      signal
    )
    return boxResult.parse(result).result.value
  }

  private async focusEditable(
    binding: Binding,
    ref: string,
    signal: AbortSignal,
    guard: DispatchGuard | undefined,
    requireEditable = true
  ): Promise<{ tag: string; length: number; secret?: boolean }> {
    const result = await this.callOnNode(
      binding,
      ref,
      `function(){if(!this.isConnected)throw Error('Element detached: observe again');const tag=this.tagName.toLowerCase();const editable=this.isContentEditable||((tag==='input'||tag==='textarea')&&!this.disabled&&!this.readOnly)||tag==='select';if(${requireEditable}&&!editable)throw Error('Element <'+tag+'> is not editable; choose a text field, textarea, select or contenteditable ref');this.scrollIntoView({block:'center',inline:'center',behavior:'instant'});this.focus();const active=this.getRootNode().activeElement;if(active!==this&&!this.contains(active))throw Error('Element <'+tag+'> did not take focus; click it first or use coordinates');return {tag,length:String(this.value??this.textContent??'').length,secret:tag==='input'&&(this.type==='password'||/password|one-time-code|cc-/.test(this.autocomplete||''))}}`,
      signal,
      guard && { check: guard.check }
    )
    return editableResult.parse(result).result.value
  }

  private async activeEditable(
    binding: Binding,
    signal: AbortSignal
  ): Promise<{ tag: string; length: number; secret?: boolean }> {
    const result = await binding.connection.send(
      "Runtime.evaluate",
      {
        expression:
          "(()=>{let a=document.activeElement;while(a&&a.shadowRoot&&a.shadowRoot.activeElement)a=a.shadowRoot.activeElement;if(!a||a===document.body)return null;const tag=a.tagName.toLowerCase();const editable=a.isContentEditable||((tag==='input'||tag==='textarea')&&!a.disabled&&!a.readOnly)||tag==='select';return editable?{tag,length:String(a.value??a.textContent??'').length,secret:tag==='input'&&(a.type==='password'||/password|one-time-code|cc-/.test(a.autocomplete||''))}:{tag,length:-1}})()",
        returnByValue: true,
      },
      signal,
      binding.sessionId
    )
    const active = z
      .object({
        result: z.object({
          value: z.object({ tag: z.string(), length: z.number(), secret: z.boolean().optional() }).nullable(),
        }),
      })
      .parse(result).result.value
    if (!active || active.length < 0)
      fault(
        "invalid-request",
        active
          ? `The focused element <${active.tag}> is not editable. Pass the ref of a text field, or click it first.`
          : "No element has focus in this tab. Pass the ref of a text field, or click it first."
      )
    return active
  }

  private resolvePoint(
    binding: Binding,
    at: { ref: string } | { x: number; y: number },
    signal: AbortSignal
  ): Promise<{ x: number; y: number }> {
    return "ref" in at
      ? this.point(binding, at.ref, signal)
      : Promise.resolve({ x: at.x, y: at.y })
  }

  private async viewportCentre(
    binding: Binding,
    signal: AbortSignal
  ): Promise<{ x: number; y: number }> {
    const metrics = await pageMetrics(
      binding.connection,
      binding.sessionId,
      signal
    )
    return {
      x: metrics.cssVisualViewport.clientWidth / 2,
      y: metrics.cssVisualViewport.clientHeight / 2,
    }
  }

  private async exportDownload(
    binding: Binding,
    result: z.infer<typeof extensionDownloadSchema>
  ): Promise<JsonValue> {
    const destination = binding.downloadExports.get(result.id)
    if (result.state !== "completed" || !result.path)
      return {
        ...result,
        note: "Use downloadStatus(id) to inspect this download; do not start it again.",
      }
    if (!destination) return result
    if (destination.path)
      return { ...result, path: destination.path, browserPath: result.path }
    const original = await stat(result.path)
    if (!original.isFile())
      fault(
        "unavailable",
        "The browser's completed download is not a regular file."
      )
    const folder = await mkdtemp(join(destination.directory, "mako-download-"))
    const path = join(folder, basename(result.path))
    await copyFile(result.path, path)
    destination.path = path
    return { ...result, path, browserPath: result.path, bytes: original.size }
  }

  /** End one task's leases and close every task-lifetime target it created. */
  async releaseOwner(owner: string, options: { finalizeRecordings?: boolean } = {}): Promise<{
    released: number
    closed: number
  }> {
    for (const binding of this.bindings.values())
      if (binding.owner === owner) binding.revoked.abort()
    this.recordings.stopOwner(owner)
    if (options.finalizeRecordings) await this.recordings.finishOwner(owner)
    let released = 0
    let closed = 0
    const bindings = [...this.bindings.values()].filter(
      (binding) => binding.owner === owner
    )
    for (const binding of bindings) {
      await binding.tail
      const key = this.key(binding.target)
      if (this.bindings.get(key) !== binding) continue
      const signal = AbortSignal.timeout(2000)
      await binding.focus.close().catch(() => {})
      binding.intentionalDetach = true
      await binding.connection
        .send(
          "Target.detachFromTarget",
          { sessionId: binding.sessionId },
          signal
        )
        .catch(() => {})
      this.recordings.stopTarget(
        binding.owner,
        binding.target,
        "Tab lease ended"
      )
      this.endBinding(this.bindings.get(key), "Tab binding ended")
      this.bindings.delete(key)
      released++
    }
    const targets = [...this.ownedTargets.entries()].filter(
      ([, target]) => target.owner === owner
    )
    for (const [key, target] of targets) {
      this.ownedTargets.delete(key)
      const didClose = await target.connection
        .send(
          target.browserContextId
            ? "Target.disposeBrowserContext"
            : "Target.closeTarget",
          target.browserContextId
            ? { browserContextId: target.browserContextId }
            : { targetId: target.tab },
          AbortSignal.timeout(2000)
        )
        .then(
          () => true,
          () => false
        )
      if (didClose) closed++
    }
    for (const [id, attachedOwner] of this.attachmentOwners) {
      if (attachedOwner !== owner) continue
      this.end(id, this.entry(id))
      this.attached.delete(id)
      this.attachmentOwners.delete(id)
      this.uncertainProfiles.delete(id)
      this.browsers.delete(id)
      this.changed()
    }
    return { released, closed }
  }

  /** Ends this process's connection to a browser, which a fresh process may name before anything listed it. */
  async disconnect(id: string): Promise<void> {
    this.end(id, await this.known(id))
  }
  private end(id: string, entry: BrowserEntry): void {
    const connection = entry.connection
    entry.connectAbort?.abort()
    entry.connectAbort = undefined
    entry.connecting = undefined
    entry.connection = undefined
    entry.status = { ...entry.status, connection: { status: "disconnected" } }
    for (const [key, binding] of this.bindings)
      if (binding.target.browser === id) {
        this.recordings.stopTarget(
          binding.owner,
          binding.target,
          "Tab lease ended"
        )
        this.endBinding(this.bindings.get(key), "Tab binding ended")
        this.bindings.delete(key)
      }
    for (const [key, target] of this.ownedTargets)
      if (target.browser === id) this.ownedTargets.delete(key)
    connection?.close()
    this.changed()
  }
  close(): void {
    this.closing = true
    for (const [id, entry] of this.browsers) this.end(id, entry)
    for (const binding of this.bindings.values()) this.endBinding(binding, "Browser service closed")
    this.bindings.clear()
    this.attachmentOwners.clear()
    this.attached.clear()
    this.profileMutations.clear()
    this.uncertainProfiles.clear()
    this.browserOperations.clear()
  }
}
