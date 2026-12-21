import js from "@eslint/js"
import globals from "globals"
import reactHooks from "eslint-plugin-react-hooks"
import reactRefresh from "eslint-plugin-react-refresh"
import tseslint from "typescript-eslint"
import { defineConfig, globalIgnores } from "eslint/config"

// The renderer resolves only the contracts from source; any other host path
// would resolve to the package's last build.
const chromiumOnlyScheduling = ["requestIdleCallback", "cancelIdleCallback", "scheduler"]
const chromiumOnlyMessage = "Chromium only: use whenIdle or postTask from @/lib/idle, which fall back where WebKit has none."
const rendererHostImports = {
  regex: "^@mako/host(?!/contracts/)",
  message: "The renderer reaches the host only through @mako/host/contracts/*; move a shared pure helper into its contract.",
}

/**
 * The design system's class rules (docs/design.md): hue only through the semantic tokens, square corners, no literal
 * colours, no endless loops.
 */
const designSyntax = [
  {
    selector:
      "Literal[value=/(?:text|bg|ring|border|from|to|via)-(?:red|emerald|amber|green|blue|orange|yellow|rose|sky|violet|indigo|teal|lime|cyan|fuchsia|pink)-[0-9]/]",
    message:
      "Raw Tailwind hue classes are banned; use the semantic tokens (positive, negative, caution, added, removed).",
  },
  {
    selector: "Literal[value=/(?:bg|text|ring|border)-brand/]",
    message:
      "The brand tokens were deleted; use primary, foreground, sea, or the fill tokens.",
  },
  {
    selector: "Literal[value=/text-\\[[0-9.]+px\\]/]",
    message:
      "Literal pixel type sizes are banned; use the scale (text-label, text-row, text-ui, text-title) or prose/code styles.",
  },
  {
    selector: "Literal[value=/(?:^|[\\s:])rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?(?:-(?:xs|sm|md|lg|xl|2xl|3xl|4xl|\\[[^\\]]*\\]))?(?=\\s|$)/]",
    message:
      "Every corner is square (docs/design.md): the radius tokens are 0, so a radius class draws nothing. Leave it out; only what means a dot is rounded-full.",
  },
  {
    selector: "TemplateElement[value.raw=/(?:^|[\\s:])rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?(?:-(?:xs|sm|md|lg|xl|2xl|3xl|4xl|\\[[^\\]]*\\]))?(?=\\s|$)/]",
    message:
      "Every corner is square (docs/design.md): the radius tokens are 0, so a radius class draws nothing. Leave it out; only what means a dot is rounded-full.",
  },
  {
    selector: "BinaryExpression[operator='+'][left.type='Literal'][left.value=/\\S$/][right.type='Literal'][right.value=/^\\S/]",
    message:
      "Two strings joined with no space between them: a class list split over lines reads as one class there ('gap-1.5text-ui'). End the first with a space.",
  },
  {
    selector: "BinaryExpression[operator='+'][left.type='BinaryExpression'][left.right.type='Literal'][left.right.value=/\\S$/][right.type='Literal'][right.value=/^\\S/]",
    message:
      "Two strings joined with no space between them: a class list split over lines reads as one class there ('gap-1.5text-ui'). End the first with a space.",
  },
  {
    selector: "Literal[value=/(?:^|[\\s:])(?:bg|text|border|ring|fill|stroke|from|to|via|shadow|outline|decoration|caret|accent)-\\[(?:#|rgb|hsl|oklch|oklab)/]",
    message:
      "Colour comes from the tokens (docs/design.md): no literal colour in a class; use a token, or color-mix of tokens.",
  },
  {
    selector: "Literal[value=/(?:^|\\s)animate-(?:spin|pulse|ping|bounce)(?:\\s|$)/]",
    message:
      "Work in progress moves on one gate (`observeVisibleAnimation`): use <Spinner>, <Shimmer> or <Skeleton>, never Tailwind's endless animate-* loops.",
  },
]

/**
 * No box around chrome (docs/design.md, Tone): sections part by tone and spacing, so a full `border` class is refused.
 * What means a dot (`rounded-full`) may draw its ring. Files whose edges frame content (an image, a page) are listed
 * in `CONTENT_EDGES`.
 */
const chromeBorder = [
  {
    selector: "Literal[value=/^(?!.*rounded-full).*(?:^|[\\s:])border(?:-[1-9][0-9]*)?(?=\\s|$)/]",
    message: "No box around chrome (docs/design.md, Tone): part by tone (bg-raised, bg-shell/55, bg-fill-hover) and spacing. A content edge (an image, a page) belongs in CONTENT_EDGES.",
  },
  {
    selector: "TemplateElement[value.raw=/^(?!.*rounded-full).*(?:^|[\\s:])border(?:-[1-9][0-9]*)?(?=\\s|$)/]",
    message: "No box around chrome (docs/design.md, Tone): part by tone (bg-raised, bg-shell/55, bg-fill-hover) and spacing. A content edge (an image, a page) belongs in CONTENT_EDGES.",
  },
]

/** Where a full border is the edge of content, not chrome. */
const CONTENT_EDGES = [
  // Fixture pages: scaffolding around what a check draws, never shipped.
  "src/dev/**",
  // An image's, a video's or a page's own edge in the conversation, where it may be the same tone as the transcript.
  "src/components/transcript/inline-media.tsx",
  "src/components/transcript/inline-page.tsx",
  // A step's empty circle, its ring in a string apart from its `rounded-full`.
  "src/components/rail/session-rail.tsx",
  // Chrome still boxed, in the sidebar while it is reworked; part it by tone there, then take it off this list.
  "src/components/rail/restore-versions.tsx",
]

const BRAND_MARKS = ["src/components/ui/provider-icon.tsx", "src/components/ui/harness-mark.tsx"]

export default defineConfig([
  // `ignore/` holds full reference monorepos; linting them costs minutes.
  globalIgnores([
    "**/.eve/**",
    "**/.next/**",
    "**/.output/**",
    "**/.vercel/**",
    "dist",
    "dist-electron",
    "dist-browser-extension",
    "packages/*/dist",
    "ignore",
    "node_modules",
  ]),
  {
    files: ["src/**/*.{ts,tsx}", "electron/**/*.ts"],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },
  {
    files: ["browser-extension/**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.browser, chrome: "readonly" } },
  },
  {
    // The generated start schedules (`test:start-interleavings`) guard the engine's admission; they're linted as code.
    files: ["scripts/test-start-interleavings.ts", "scripts/test-followed-stop-crash.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["packages/control-runtime/src/**/*.ts", "packages/git/src/**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      globals: { ...globals.browser, ...globals.node },
    },
  },
  {
    files: ["packages/host/src/**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "electron", message: "@mako/host imports nothing from Electron; ask the desktop app on /desktop." },
            { name: "electron-updater", message: "@mako/host imports nothing from Electron; ask the desktop app on /desktop." },
          ],
        },
      ],
      // verbatimModuleSyntax keeps `import { type X }` as a runtime import of its module.
      "@typescript-eslint/no-import-type-side-effects": "error",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": ["error", { patterns: [rendererHostImports] }] },
  },
  {
    // WebKit (Safari, a WKWebView shell) has neither: an unguarded call throws on the first frame and the desk shows its
    // error screen. `@/lib/idle` holds the one fallback.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/idle.ts"],
    rules: {
      "no-restricted-globals": ["error", ...chromiumOnlyScheduling.map((name) => ({ name, message: chromiumOnlyMessage }))],
      "no-restricted-properties": [
        "error",
        ...["window", "globalThis", "self"].flatMap((object) =>
          chromiumOnlyScheduling.map((property) => ({ object, property, message: chromiumOnlyMessage }))
        ),
      ],
    },
  },
  {
    files: ["src/components/**/*.{ts,tsx}", "src/desk/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            rendererHostImports,
            {
              group: ["@/lib/bridge"],
              message:
                "Presentation cannot call the host transport; add the operation to its owning state domain.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/host/src/harnesses/*/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "../harness-profiles.js",
                "../../harness-profiles.js",
                "../index.js",
                "../../index.js",
              ],
              message:
                "A harness's own modules cannot import the domain that consumes them; move shared mechanics beside them in packages/host/src/harnesses/.",
            },
          ],
        },
      ],
    },
  },
  {
    // Design-token guards: hue is spent only through the semantic tokens
    // (positive/negative/caution, diff add/remove), never as a raw Tailwind
    // palette class. provider-icon.tsx and harness-mark.tsx draw brand
    // marks, which are logos, not UI color.
    files: ["src/**/*.{ts,tsx}"],
    ignores: [...BRAND_MARKS, ...CONTENT_EDGES],
    rules: { "no-restricted-syntax": ["error", ...designSyntax, ...chromeBorder] },
  },
  {
    files: CONTENT_EDGES.map((path) => (path.endsWith("**") ? `${path}/*.{ts,tsx}` : path)),
    rules: { "no-restricted-syntax": ["error", ...designSyntax] },
  },
])
