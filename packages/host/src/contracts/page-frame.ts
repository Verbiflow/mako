/**
 * The message a page served by URL posts to the frame showing it:
 * `{ type, height, drawn, settled, fills }`. `height` is its content's height
 * in CSS pixels; `drawn` says whether anything in it takes up room (a page
 * whose script never ran is an empty root); `settled` that it has loaded,
 * scripts and all; `fills` that its layout follows its viewport, so `height`
 * is only the viewport it measured, its frame should keep the height it holds,
 * and the page reports nothing more. A reader that knows
 * only `height` keeps working, and a page that reports no `drawn` counts as
 * drawn.
 */
export const PAGE_HEIGHT_MESSAGE = "mako:page-height"

/** Below this a page's height says too little: it is walked for whether it draws anything, and what it draws outside its flow. */
export const PAGE_MIN_HEIGHT = 120

/**
 * Reports the page's height to the frame showing it, so the frame fits the
 * page instead of scrolling inside the transcript. It posts only changes, at
 * most once a frame, and nothing while the document is still being parsed:
 * what it measured then was a page without its body, or with half of it. A
 * report of 0 from before the body shrank the frame to the minimum, and a
 * page whose panel is `calc(100vh - 280px)` measured that viewport too, its
 * panel clamped, and the frame chased it (468, 365, 532), on a busy runner
 * whose parser yielded to a frame before the body. Nor while the page has no layout yet: a page with words in it
 * that measures 0 px is one its browser hasn't laid out, and that report shrank the frame to the minimum all the
 * same, where the same panel set off the same chase (120, 468, 365, 532; CI, 2026-12-03); the root's observer reports
 * once it's laid out (`measuredNothing`). A page shorter than `PAGE_MIN_HEIGHT` is walked, at most
 * 2,000 elements, for anything that takes up room and where the lowest of
 * those ends, so a page drawn in positioned layers isn't read as its empty
 * body.
 *
 * The rule that keeps a frame from chasing its page: what a page reports
 * must not depend on the height its frame gave it. Two things break it, and
 * the script answers both.
 *
 * - A layout that follows the viewport: a scene of `100vh` under a toolbar, a
 *   canvas a script sizes to `innerHeight`, a panel of `calc(100vh - …)`. Its
 *   height is the viewport's plus or minus a constant, so every height the
 *   frame takes moves the page by as much, and the frame chases it to its
 *   cap or, shown whole, for thousands of pixels. When the viewport moved
 *   since the last report, no element came or went, and the content moved by
 *   exactly as much as the viewport did, the page follows its viewport: it
 *   reports `fills` and stops reporting. Its frame keeps the height it holds
 *   then (not the viewport the page measured, which a report still on its
 *   way may already have moved it from), and the page scrolls inside it, as
 *   it would in a window that size. A page whose root is exactly its
 *   viewport reports the viewport's height and is settled from the start.
 * - A scrollbar that takes room (a Mac set to always show them, or a page
 *   that styles its own): the content crossing the viewport's height adds or
 *   removes it, the width changes, text and anything of a fixed shape
 *   reflow, and the height with them. The root reserves the scrollbar's
 *   gutter whether or not it scrolls (`scrollbar-gutter: stable`, in a rule
 *   any rule of the page's own overrides), so the width never turns on the
 *   height. A page that never scrolls (`overflow: hidden` on its root or
 *   body, as a three.js viewer's is) keeps no gutter: one reserved there is
 *   never drawn in, and showed the frame's white down the right edge of a
 *   dark page (2026-12-07).
 *
 * The frame keeps the rest: its viewport is exactly the height it took, and
 * a frame that turns back on itself twice in a second stops shrinking
 * (`followPage`).
 */
export const PAGE_FIT_SCRIPT = `<script>(()=>{if(window.parent===window)return;const gutter=document.createElement("style");gutter.textContent=":where(html){scrollbar-gutter:stable}";document.currentScript.after(gutter);const skip=new Set(["script","style","template","noscript","link","meta","title","base"]);let last="",queued=false,reported=null,changed=false,done=false;const measure=()=>{const root=document.documentElement,body=document.body;const content=body?Math.max(body.scrollHeight,body.getBoundingClientRect().bottom+scrollY+parseFloat(getComputedStyle(body).marginBottom||"0")):0;let height=Math.ceil(Math.max(content,root.getBoundingClientRect().height)),drawn=true;if(body&&height<${PAGE_MIN_HEIGHT}){drawn=Boolean(body.innerText&&body.innerText.trim());let seen=0;for(const element of body.getElementsByTagName("*")){if(++seen>2000){drawn=true;break}if(skip.has(element.localName))continue;const box=element.getBoundingClientRect();if(box.width>0&&box.height>0){drawn=true;height=Math.max(height,Math.ceil(box.bottom+scrollY))}}}return{height,drawn,settled:document.readyState==="complete"}};const send=(next)=>parent.postMessage({type:"${PAGE_HEIGHT_MESSAGE}",...next},"*");const post=()=>{queued=false;if(gutter.isConnected&&document.body){const own=getComputedStyle(document.documentElement).overflowY,y=own==="visible"?getComputedStyle(document.body).overflowY:own;if(y==="hidden"||y==="clip")gutter.remove()}if(done||document.readyState==="loading")return;const next=measure(),viewport=innerHeight;if(next.drawn&&next.height===0)return;if(reported&&!changed&&viewport!==reported.viewport&&next.height!==reported.height&&Math.abs(next.height-viewport-(reported.height-reported.viewport))<=1){done=true;resized.disconnect();watched.disconnect();send({height:viewport,drawn:true,settled:true,fills:true});return}const key=next.height+"/"+next.drawn+"/"+next.settled;if(key===last)return;last=key;reported={height:next.height,viewport};changed=false;send({...next,fills:false})};const soon=()=>{if(queued)return;queued=true;requestAnimationFrame(post)};const resized=new ResizeObserver(soon);resized.observe(document.documentElement);const watched=new MutationObserver((records)=>{for(const record of records)for(const nodes of [record.addedNodes,record.removedNodes])for(const node of nodes)if(node.nodeType===1)changed=true;soon()});addEventListener("resize",soon);addEventListener("DOMContentLoaded",()=>{if(document.body){resized.observe(document.body);watched.observe(document.body,{childList:true,subtree:true})}post()});addEventListener("load",post)})()</script>`

/**
 * Whether a page's report measured nothing: it has something in it (`drawn`, as a page that says nothing of it does)
 * and yet 0 px, which only a page not laid out yet measures. Its frame takes no height from it; the page reports again
 * once it's laid out. A page that loaded and draws nothing says so (`drawn: false`), and that report counts.
 */
export function measuredNothing(report: { height: number; drawn?: boolean }): boolean {
  return report.drawn !== false && Math.ceil(report.height) <= 0
}

/** What a frame has done with its page's reports (`followPage`). */
export interface PageFollowing {
  /** The heights it took over the last `LOOP_WINDOW_MS`, oldest first, each with when. */
  taken: { height: number; at: number }[]
  /** Set once it turned back on itself: it holds this, and grows only past it. */
  floor?: number
}

/** A frame whose height turns back on itself twice within this isn't following anyone's hand. */
const LOOP_WINDOW_MS = 1_000

/**
 * The height a frame takes for its page's report. It follows the page,
 * unless the frame's height went up, down and up again (or down, up and down)
 * within a second: no person moves a page that fast, so the page's height is
 * following the frame's through something the page can't see, such as the
 * transcript's own scrollbar coming and going as the frame grows. Then it
 * holds the tallest height of that second, and from there only grows.
 * `following` is updated in place.
 */
export function followPage(following: PageFollowing, height: number, now: number): number {
  const held = following.floor === undefined ? height : Math.max(height, following.floor)
  if (following.floor !== undefined) following.floor = held
  following.taken = following.taken.filter((taken) => now - taken.at <= LOOP_WINDOW_MS)
  if (following.taken.at(-1)?.height !== held) following.taken.push({ height: held, at: now })
  const heights = following.taken.map((taken) => taken.height)
  let turns = 0
  for (let at = 2; at < heights.length; at++) if ((heights[at] - heights[at - 1]) * (heights[at - 1] - heights[at - 2]) < 0) turns++
  if (turns < 2) return held
  following.floor = Math.max(...heights)
  following.taken = [{ height: following.floor, at: now }]
  return following.floor
}

/**
 * The person's theme as a page they're shown can wear it: each name a page reads (`var(--mako-bg)`) and the token of
 * the window's own it stands for. Set on the page's root by `PAGE_THEME_SCRIPT` before the page's own styles, so any
 * rule of the page's overrides them, and set again whenever the look changes (`PAGE_THEME_MESSAGE`). A page that names
 * none is drawn as it was.
 */
export const PAGE_THEME_TOKENS = {
  "--mako-bg": "--background",
  "--mako-surface": "--surface",
  "--mako-raised": "--raised",
  "--mako-text": "--foreground",
  "--mako-muted": "--muted-foreground",
  "--mako-faint": "--faint",
  "--mako-border": "--border",
  "--mako-accent": "--sea",
  "--mako-positive": "--positive",
  "--mako-negative": "--negative",
  "--mako-caution": "--caution",
  "--mako-font": "--font-sans",
  "--mako-mono": "--font-mono",
} as const

/** What the frame says to its page: `{ type, tokens }`, each of `PAGE_THEME_TOKENS`' names with its value now. */
export const PAGE_THEME_MESSAGE = "mako:page-theme"
/** What a page says to its frame once its theme script runs: send the tokens. */
export const PAGE_THEME_ASK = "mako:page-theme-ask"

/**
 * Puts the person's theme on the page's root, from what its frame sends: the tokens as custom properties in a sheet of
 * their own, first in the head, each name one of `PAGE_THEME_TOKENS` and each value stripped of what could end the
 * rule. It asks once as it runs and takes each change after.
 */
export const PAGE_THEME_SCRIPT = `<script>(()=>{if(window.parent===window)return;const sheet=document.createElement("style");document.currentScript.after(sheet);const names=new Set(${JSON.stringify(Object.keys(PAGE_THEME_TOKENS))});addEventListener("message",(event)=>{const data=event.data;if(event.source!==parent||!data||data.type!=="${PAGE_THEME_MESSAGE}"||!data.tokens||typeof data.tokens!=="object")return;let css=":root{";for(const name of Object.keys(data.tokens))if(names.has(name))css+=name+":"+String(data.tokens[name]).replace(/[;{}<>]/g,"")+";";sheet.textContent=css+"}"});parent.postMessage({type:"${PAGE_THEME_ASK}"},"*")})()</script>`
