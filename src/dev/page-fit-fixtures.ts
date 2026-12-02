/**
 * Pages an agent writes, as the transcript draws them inline, for `test:page-fit-ui`: pages whose layout follows
 * their frame's viewport (a 3D app's scene of `100vh`, a canvas sized to `innerHeight` or to its width, a panel of
 * `calc(100vh - …)`, a loading overlay that becomes a canvas), a page whose scrollbar takes room, and pages that only
 * have content (text, a table, a chart that grows as rows arrive). `fills` names the ones that follow their viewport.
 */
export interface PageFitFixture {
  html: string
  /** Its layout follows its frame's height. */
  fills: boolean
}

/** A dark app's chrome as agents write it: a toolbar, a scene, a situation panel with its own scrollbar. */
const APP_STYLE = `*{box-sizing:border-box}body{margin:0;background:#0e1116;color:#d6dbe3;font:13px/1.4 -apple-system,BlinkMacSystemFont,sans-serif}
.bar{display:flex;gap:8px;align-items:center;height:44px;padding:0 12px;background:#161b22;border-bottom:1px solid #262c36}
.bar button,.bar select,.bar input{height:28px;border:1px solid #303744;border-radius:6px;background:#1d232c;color:inherit;padding:0 10px;font:inherit}
.scene{position:relative;background:radial-gradient(circle at 50% 40%,#1f2a3a,#0b0e13)}
.scene canvas{display:block;width:100%}
.loading{position:absolute;inset:0;display:grid;place-content:center;gap:10px;text-align:center}
.loading .track{width:220px;height:4px;border-radius:2px;background:#262c36}.loading .fill{height:100%;width:0;border-radius:2px;background:#4c8dff}
.situation{padding:10px 12px;border-top:1px solid #262c36;background:#11151b;overflow:auto}
.situation li{margin:4px 0}`

const TOOLBAR = `<div class="bar"><button>Overview</button><button>Walk</button><button>Roof</button><select><option>Go to…</option></select><input placeholder="Find…"></div>`
const SITUATIONS = `<a href="#">← all situations</a><h3 style="margin:6px 0">Situation</h3><ul>${Array.from({ length: 14 }, (_, at) => `<li>Opening ${at + 1}: frame and lintel checked, sill level within 2 mm</li>`).join("")}</ul>`
const LOADING = `<div class="loading"><div>Loading the scene…</div><div class="track"><div class="fill"></div></div><div class="pct">0%</div></div>`

/** Progress that ticks every frame until it's done, then swaps the overlay for a canvas drawn at its box's size. */
const LOAD_THEN_DRAW = `<script>(()=>{const scene=document.querySelector(".scene"),overlay=scene.querySelector(".loading"),fill=overlay.querySelector(".fill"),pct=overlay.querySelector(".pct");let done=0;const tick=()=>{done=Math.min(100,done+4);fill.style.width=done+"%";pct.textContent=done+"%";if(done<100)return requestAnimationFrame(tick);overlay.remove();const canvas=document.createElement("canvas");scene.append(canvas);const draw=()=>{const box=scene.getBoundingClientRect();canvas.width=box.width;canvas.height=Math.max(1,box.height);canvas.style.height=box.height+"px";const g=canvas.getContext("2d");g.fillStyle="#4c8dff";g.fillRect(box.width/2-40,box.height/2-40,80,80)};new ResizeObserver(draw).observe(scene);draw()};requestAnimationFrame(tick)})()</script>`

const app = (body: string, style = "") => `<!doctype html><html><head><meta charset="utf-8"><title>Site walk</title><style>${APP_STYLE}${style}</style></head><body>${body}</body></html>`

export const PAGE_FIT_FIXTURES = {
  // The person's page: a toolbar, a scene a viewport tall, a loading overlay over it, and the situation panel below.
  "scene-vh": {
    fills: true,
    html: app(`${TOOLBAR}<div class="scene" style="height:100vh">${LOADING}</div><div class="situation" style="max-height:220px">${SITUATIONS}</div>`),
  },
  // A canvas a script sizes to the window, as a 3D library's `setSize(innerWidth, innerHeight)` does, on every resize.
  "canvas-inner": {
    fills: true,
    html: app(
      `${TOOLBAR}<canvas id="view" style="display:block"></canvas><div class="situation" style="height:160px">${SITUATIONS}</div>` +
        `<script>const view=document.getElementById("view");const size=()=>{view.width=innerWidth;view.height=innerHeight;view.style.width=innerWidth+"px";view.style.height=innerHeight+"px"};addEventListener("resize",size);size()</script>`,
    ),
  },
  // A canvas of a fixed shape across the width, under a page that draws its own scrollbars: a scrollbar coming or
  // going changes the width, so the canvas's height, so whether the scrollbar is needed.
  "aspect-canvas": {
    fills: false,
    html: app(
      `${TOOLBAR}<canvas style="display:block;width:100%;aspect-ratio:16/9;background:#1f2a3a"></canvas><div class="situation">${SITUATIONS.slice(0, 400)}</div>`,
      `::-webkit-scrollbar{width:14px;background:#11151b}::-webkit-scrollbar-thumb{background:#303744;border-radius:7px}`,
    ),
  },
  // The situation panel scrolls inside a height taken from the viewport.
  "calc-panel": {
    fills: true,
    html: app(`${TOOLBAR}<div class="scene" style="height:300px"></div><div class="situation" style="height:calc(100vh - 280px)">${SITUATIONS}</div>`),
  },
  // Text whose height turns on the width a scrollbar leaves it, in a page that draws its own scrollbars.
  "scrollbar-toggle": {
    fills: false,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:16px 20px;font:15px/1.5 Georgia,serif;background:#fff;color:#222}::-webkit-scrollbar{width:16px}::-webkit-scrollbar-thumb{background:#bbb}</style></head><body>${Array.from({ length: 7 }, () => "<p>The north wall's openings were measured against the drawings, each one at its head, its sill and both jambs, and every reading went into the log beside the photograph taken from the same spot.</p>").join("")}</body></html>`,
  },
  // A flex column a viewport tall, its scene filling what the toolbar and panel leave, a loading overlay that
  // becomes a canvas sized to its box.
  "loading-swap": {
    fills: true,
    html: app(`<div style="height:100vh;display:flex;flex-direction:column">${TOOLBAR}<div class="scene" style="flex:1">${LOADING}</div><div class="situation" style="max-height:40vh">${SITUATIONS}</div></div>${LOAD_THEN_DRAW}`),
  },
  // Content only: text and a table, its own height whatever the viewport.
  notes: {
    fills: false,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px 28px;font:14px/1.5 -apple-system,sans-serif;background:#fff;color:#1d2433}table{border-collapse:collapse;width:100%}td,th{border:1px solid #dde3ec;padding:4px 8px;text-align:left}</style></head><body><h1 style="font-size:20px;margin:0 0 12px">Openings</h1><table><tr><th>Opening</th><th>Head</th><th>Sill</th></tr>${Array.from({ length: 6 }, (_, at) => `<tr><td>W${at + 1}</td><td>2.10 m</td><td>0.90 m</td></tr>`).join("")}</table></body></html>`,
  },
  // A chart that grows as its rows arrive: it must follow its content, one row at a time.
  "growing-chart": {
    fills: false,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:16px;font:13px -apple-system,sans-serif;background:#fff}.row{display:flex;gap:8px;align-items:center;height:28px}.row b{display:block;height:16px;background:#1964be;border-radius:3px}</style></head><body><div id="rows"></div><script>let n=0;const add=()=>{const row=document.createElement("div");row.className="row";row.innerHTML="<span>Week "+(++n)+"</span><b style='width:"+(40+n*17)+"px'></b>";document.getElementById("rows").append(row);if(n<12)setTimeout(add,120)};add()</script></body></html>`,
  },
} satisfies Record<string, PageFitFixture>
