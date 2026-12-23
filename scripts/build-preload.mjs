import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { build, context } from "esbuild"
import { icoFile } from "./lib/ico.mjs"

/**
 * The renderer preload as one classic script.
 *
 * Every Mako renderer runs sandboxed, and a sandboxed preload is loaded by
 * Chromium, not Node: it cannot `import`, and its `require` reaches only
 * Electron's renderer subset. `electron/preload.ts` imports the bridge from
 * `contracts/renderer-bridge.ts`, so esbuild folds that into
 * `dist-electron/preload.cjs` with `electron` left external. Type-only imports
 * fall away, which keeps the bundle to the bridge itself.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")

export const preloadBuildOptions = {
  entryPoints: [join(root, "electron/preload.ts")],
  outfile: join(root, "dist-electron/preload.cjs"),
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "chrome150",
  external: ["electron"],
  sourcemap: false,
  legalComments: "none",
  logLevel: "warning",
}

/**
 * The live video page (`src/live-video/page.ts`) as one script beside its own sandboxed preload and HTML. The page
 * has no window; the desktop's main process loads it to encode with WebCodecs (`electron/live-video-electron.ts`).
 */
export const liveVideoBuildOptions = [
  { ...preloadBuildOptions, entryPoints: [join(root, "electron/live-video-preload.ts")], outfile: join(root, "dist-electron/live-video-preload.cjs") },
  {
    entryPoints: [join(root, "src/live-video/page.ts")],
    outfile: join(root, "dist-electron/live-video-page.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome150",
    tsconfig: join(root, "tsconfig.app.json"),
    // The page needs only the packet's wire format; the package's barrel would bring every contract's zod schemas.
    alias: { "@mako/control-runtime/contracts": join(root, "packages/control-runtime/src/contracts/control-video.ts") },
    sourcemap: false,
    legalComments: "none",
    logLevel: "warning",
  },
]

/**
 * The agent pointer overlay's page (`src/agent-pointer/page.ts`), one script beside its HTML, which the desktop's
 * overlay windows load (`electron/agent-pointer-electron.ts`). It needs only the pointer's artwork and motion.
 */
export const agentPointerBuildOptions = {
  entryPoints: [join(root, "src/agent-pointer/page.ts")],
  outfile: join(root, "dist-electron/agent-pointer-page.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "chrome150",
  tsconfig: join(root, "tsconfig.app.json"),
  alias: { "@mako/control-runtime/pointer": join(root, "packages/control-runtime/src/pointer.ts") },
  sourcemap: false,
  legalComments: "none",
  logLevel: "warning",
}

/**
 * The drive overlay's page (`src/agent-drive/page.ts`) and the bar's preload, which the desktop's glow and bar windows
 * load (`electron/agent-drive-electron.ts`).
 */
export const agentDriveBuildOptions = [
  { ...preloadBuildOptions, entryPoints: [join(root, "electron/agent-drive-preload.ts")], outfile: join(root, "dist-electron/agent-drive-preload.cjs") },
  {
    entryPoints: [join(root, "src/agent-drive/page.ts")],
    outfile: join(root, "dist-electron/agent-drive-page.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome150",
    tsconfig: join(root, "tsconfig.app.json"),
    alias: { "@mako/host/contracts/agent-drive": join(root, "packages/host/src/contracts/agent-drive.ts") },
    sourcemap: false,
    legalComments: "none",
    logLevel: "warning",
  },
]

/**
 * The permission card (`src/permission-card/page.ts`), its stylesheet and Geist's Latin face beside it, and its own
 * sandboxed preload, which the desktop's card window loads (`electron/permission-card-electron.ts`).
 */
export const permissionCardBuildOptions = [
  { ...preloadBuildOptions, entryPoints: [join(root, "electron/permission-card-preload.ts")], outfile: join(root, "dist-electron/permission-card-preload.cjs") },
  {
    entryPoints: [join(root, "src/permission-card/page.ts")],
    outfile: join(root, "dist-electron/permission-card-page.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome150",
    tsconfig: join(root, "tsconfig.app.json"),
    loader: { ".woff2": "file" },
    assetNames: "permission-card-[name]",
    sourcemap: false,
    legalComments: "none",
    logLevel: "warning",
  },
]

/** The body of the block `selector {…}` that starts a line of `css`, braces balanced. */
function cssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&")
  const start = css.search(new RegExp("^" + escaped + " \\{", "m"))
  if (start < 0) throw new Error(`src/index.css has no ${selector} block`)
  let depth = 0
  for (let at = css.indexOf("{", start); at < css.length; at++) {
    if (css[at] === "{") depth++
    else if (css[at] === "}" && --depth === 0) return css.slice(css.indexOf("{", start) + 1, at)
  }
  throw new Error(`src/index.css's ${selector} block never closes`)
}

/** The custom properties a block declares, one per line, comments left out. */
function declarations(block) {
  return [...block.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => `${name}:${value.replace(/\s+/g, " ").trim()}`)
}

/**
 * The drive overlay's HTML: the desk's own tokens (the theme's type and motion, the dark look and the light one) read
 * from `src/index.css` as it builds, so the glow and the bar wear the desk's sea, surfaces and type and change with it.
 */
function agentDriveHtml() {
  const css = readFileSync(join(root, "src/index.css"), "utf8")
  const tokens = [
    `:root{${[...declarations(cssBlock(css, "@theme inline")), ...declarations(cssBlock(css, ":root"))].join(";")}}`,
    `.light{${declarations(cssBlock(css, ".light")).join(";")}}`,
  ].join("")
  const page = readFileSync(join(root, "src/agent-drive/agent-drive.css"), "utf8")
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src file:; font-src file:; style-src 'unsafe-inline'"><title>Mako drive</title><style>${tokens}\n${page}</style><body><script src="agent-drive-page.js"></script>\n`
}

const PERMISSION_CARD_HTML = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src file:; style-src file:; font-src file:; img-src data:"><title>Mako</title><link rel="stylesheet" href="permission-card-page.css"><body><script src="permission-card-page.js"></script>\n`

const AGENT_POINTER_HTML = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src file:; img-src data:; style-src 'unsafe-inline'"><title>Mako agent pointer</title><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;pointer-events:none;-webkit-user-select:none}img{position:absolute;top:0;left:0;max-width:none;opacity:0}img.arrow{will-change:transform}</style><body><script src="agent-pointer-page.js"></script>\n`

const LIVE_VIDEO_HTML = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src file:"><title>Mako live video</title><script src="live-video-page.js"></script>\n`

function writeLiveVideoPage() {
  mkdirSync(join(root, "dist-electron"), { recursive: true })
  writeFileSync(join(root, "dist-electron/live-video.html"), LIVE_VIDEO_HTML)
  writeFileSync(join(root, "dist-electron/agent-pointer.html"), AGENT_POINTER_HTML)
  writeFileSync(join(root, "dist-electron/agent-drive.html"), agentDriveHtml())
  copyFileSync(join(root, "node_modules/@fontsource-variable/geist/files/geist-latin-wght-normal.woff2"), join(root, "dist-electron/agent-drive-geist.woff2"))
  writeFileSync(join(root, "dist-electron/permission-card.html"), PERMISSION_CARD_HTML)
}

// The detached Settings installer survives replacement of the running ASAR.
// Its startup probe must carry its dependencies outside that bundle too,
// and the host copies it from beside its own installer.
const startupOptions = {
  entryPoints: [join(root, "packages/host/src/application/local-update-startup.ts")],
  outfile: join(root, "packages/host/dist/application/local-update-startup.mjs"),
  bundle: true, format: "esm", platform: "node", target: "node22",
  logLevel: "warning",
  // A package the host loads only when a feature first needs it (`base/heavy-packages.ts`) is never loaded by the
  // probe: bundled, it carried every agent SDK and a native addon esbuild can't load, and broke the build.
  plugins: [{
    name: "lazy-packages-stay-out",
    setup(plugin) {
      plugin.onResolve({ filter: /^[^./]/ }, (args) => (args.kind === "dynamic-import" ? { path: args.path, external: true } : undefined))
    },
  }],
}

/** Every bundle this step builds, once or watching; `bundledOutputs` reads the same list. */
const bundles = () => [preloadBuildOptions, startupOptions, ...liveVideoBuildOptions, agentPointerBuildOptions, ...agentDriveBuildOptions, ...permissionCardBuildOptions]

/**
 * Every file this step bundles, under `base` (the checkout by default). They sit in folders the compiler also writes
 * to, without a `.ts` beside them there, so the compiler's prune (`prune-host-output.mjs`) reads this list and leaves
 * them alone: a partial build must never delete what this step made.
 */
export function bundledOutputs(base = root) {
  return bundles().map((options) => join(base, relative(root, options.outfile)))
}

/** Explorer groups development windows under electron.exe, so it needs the current fin as a separate icon resource. */
export async function buildWindowsIcon(base) {
  const { default: sharp } = await import("sharp")
  const source = sharp(join(base, "public/icons/app-icon.png"))
  const frames = []
  for (const size of [16, 20, 24, 32, 40, 48, 64, 256])
    frames.push({ size, png: await source.clone().resize(size).png().toBuffer() })
  writeFileSync(join(base, "dist-electron/Mako.ico"), icoFile(frames))
}

/** Build once, or keep rebuilding while `electron/` changes; returns the disposer. */
export async function buildPreload({ watch = false } = {}) {
  writeLiveVideoPage()
  if (process.platform === "win32") await buildWindowsIcon(root)
  if (!watch) {
    await Promise.all(bundles().map((options) => build(options)))
    return async () => {}
  }
  const watchers = await Promise.all(bundles().map((options) => context(options)))
  await Promise.all(watchers.map((watcher) => watcher.watch()))
  return () => Promise.all(watchers.map((watcher) => watcher.dispose()))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildPreload()
}
