// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.348",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.348.tgz",
          "sha256": "bfb50a3fa98b85bf8176c90caa887991297cc966b6bb3cc6746b1a3a5814a34f",
          "size": 154501188,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.348.tgz",
          "sha256": "583653a8379c0c4b1f4c085d334f91d39e8b4f3ab7e74f3b1e03754e9d50f035",
          "size": 153779636,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.348.tgz",
          "sha256": "a47e86ab301cbf8c0a71a7560a6ec1599c042d32183103a387415edd7e40de80",
          "size": 159946309,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.348.tgz",
          "sha256": "070e36f0af138ce4db5110aa814a0bb22e0f5c26a6f08f9d656740ef63236159",
          "size": 164173871,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.348.tgz",
          "sha256": "bf0eec1df6643f585fedf9d1bfa77b9be9e823c43d361a11a65f0a823a572f87",
          "size": 162176867,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.348.tgz",
          "sha256": "023948c38a269cb8a9b1569bf8a0559cc721fd10875836bc0faf56a9093b0e71",
          "size": 163544961,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        }
      }
    },
    "codex": {
      "version": "0.177.4",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-darwin-arm64.tgz",
          "sha256": "38ebfe0d774a57c9daa20db059291349f08ed8ef703497140551bd125da59131",
          "size": 141431477,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-apple-darwin/bin/codex"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-darwin-x64.tgz",
          "sha256": "611796f783b8c66ed467ad425b8afc4829b2fdd41be8f9e08d2f5ba1ca7c707a",
          "size": 152270085,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-apple-darwin/bin/codex"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-linux-x64.tgz",
          "sha256": "59e1a39c26fefa79dc757aaaa0bdcb5416d68b0cb27f0f810b63f653c3709182",
          "size": 156572468,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-unknown-linux-musl/bin/codex"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-linux-arm64.tgz",
          "sha256": "bdc7e9f5645badfaac5af26f147e7c885bab95e98662c4d4d49fccffb0f90b1c",
          "size": 158903045,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-unknown-linux-musl/bin/codex"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-win32-x64.tgz",
          "sha256": "1974a4c0f4d21b92f01a957c4f98b638abf82c98232c66830743048e4dcbffb1",
          "size": 165918406,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.4-win32-arm64.tgz",
          "sha256": "fcfff83753a886b7b067bff3ef9d7ce7d93e48060bf411c9266d1731eb5b9aa6",
          "size": 154281269,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-pc-windows-msvc/bin/codex.exe"
        }
      }
    },
    "opencode": {
      "version": "2.5.1",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.5.1.tgz",
          "sha256": "fec6baef922b37ce0e6f9b8bc01fa15a745091ac4ca780d2edde19173070ea47",
          "size": 118247088,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-x64/-/cli-darwin-x64-2.5.1.tgz",
          "sha256": "923c53f35fdad4338743ebe688d6d32e6e1483d41d6f92c7d2d35916446fc86d",
          "size": 118510321,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-x64/-/cli-linux-x64-2.5.1.tgz",
          "sha256": "1619d2272a1431b2fe3404a630d916b358979af24de908b1edf01048f849e308",
          "size": 133651831,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-arm64/-/cli-linux-arm64-2.5.1.tgz",
          "sha256": "c9d41425539eb25d55270ef97ab8ea24275f533d34d2eb08ce7101fb41207b14",
          "size": 131421417,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-x64/-/cli-windows-x64-2.5.1.tgz",
          "sha256": "ebc2a0355029c800ebff92fa7233c214540d55e5b3ddfa9197411fc107d63e39",
          "size": 135801749,
          "archive": "tar.gz",
          "executable": "package/bin/opencode.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-arm64/-/cli-windows-arm64-2.5.1.tgz",
          "sha256": "c5077b0cf6ab82e739e2315f7b3e62102c95863eec4ad6620a895be9b1e27614",
          "size": 128483571,
          "archive": "tar.gz",
          "executable": "package/bin/opencode.exe"
        }
      }
    },
    "grok": {
      "version": "1.0.112",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-arm64/-/grok-darwin-arm64-1.0.112.tgz",
          "sha256": "1a9a37e42cb1bdddf5f1bea94986976c1f258f4b6527c6c9f311997129b9a6fd",
          "size": 53181094,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-x64/-/grok-darwin-x64-1.0.112.tgz",
          "sha256": "2d3b03650acd8a685e0aa22a744d052d5a45c6c1359aec1f9b8ec479c80e9333",
          "size": 59699269,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-x64/-/grok-linux-x64-1.0.112.tgz",
          "sha256": "1634ee6725e5e85458c53f0c1a54692c16f7a2f60920edd5b373d0c1c52c7881",
          "size": 59980991,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-arm64/-/grok-linux-arm64-1.0.112.tgz",
          "sha256": "6024a474884e9bd193c8439c36c4ba03e207c0fc08df705e2649a51b746c5cdb",
          "size": 54662802,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.112.tgz",
          "sha256": "60786b39257e70ae2259282d17334eebb36f2d42a298d214aa5640b12fbbdb29",
          "size": 55214339,
          "archive": "tar.gz",
          "executable": "package/bin/grok.exe",
          "brotli": "package/bin/grok.exe.br"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-arm64/-/grok-win32-arm64-1.0.112.tgz",
          "sha256": "55aede9c71cb2a679c0b6f182b535cc732e24503cdcb3bdbae2584db07c3d952",
          "size": 50871172,
          "archive": "tar.gz",
          "executable": "package/bin/grok.exe",
          "brotli": "package/bin/grok.exe.br"
        }
      }
    },
    "devin": {
      "version": "3000.17.16",
      "targets": {
        "darwin-arm64": {
          "url": "https://static.devin.ai/cli/3000.17.16/devin-3000.17.16-aarch64-apple-darwin.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.17.16/devin-3000.17.16-aarch64-apple-darwin.tar.gz",
          "sha256": "0aba8924136a5c7ed5eb88b7ea8961e10433061a4e8b4aa6bf8cf9dba2caa54f",
          "size": 87624551,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "darwin-x64": {
          "url": "https://static.devin.ai/cli/3000.17.16/devin-3000.17.16-x86_64-apple-darwin.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.17.16/devin-3000.17.16-x86_64-apple-darwin.tar.gz",
          "sha256": "dd48025245de332a6b41798ce92229fa1ac19c788286f10ab77f6d1c48b24c35",
          "size": 95817829,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "linux-x64": {
          "url": "https://static.devin.ai/cli/3000.17.16/devin-3000.17.16-x86_64-unknown-linux.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.17.16/devin-3000.17.16-x86_64-unknown-linux.tar.gz",
          "sha256": "5cba0c2d804949ef864fc6933efd61fddfd0b413fbc4d66e8c9a966895f6b9f1",
          "size": 96386905,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "linux-arm64": {
          "url": "https://static.devin.ai/cli/3000.17.16/devin-3000.17.16-aarch64-unknown-linux.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.17.16/devin-3000.17.16-aarch64-unknown-linux.tar.gz",
          "sha256": "1e79ca5f3ecb7d122c701d26d5dfd61fa43d1d5e831e83c6726c5e2a0f997cde",
          "size": 89861699,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "win32-x64": {
          "url": "https://static.devin.ai/cli/3000.17.16/devin-3000.17.16-x86_64-pc-windows.zip",
          "sha256": "4916696dc8989435c90a2d2693647ec6ab5aad34830756d796414d60ad5ed74a",
          "size": 95857503,
          "archive": "zip",
          "executable": "bin/devin.exe"
        },
        "win32-arm64": {
          "url": "https://static.devin.ai/cli/3000.17.16/devin-3000.17.16-aarch64-pc-windows.zip",
          "sha256": "7e673fb6f7024b6adaa0f7d7d0c5b4e59e9859cd3470a543f1414fd95963a71f",
          "size": 85921826,
          "archive": "zip",
          "executable": "bin/devin.exe"
        }
      }
    },
    "antigravity": {
      "version": "1.5.30",
      "targets": {
        "darwin-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/darwin-arm/cli_mac_arm64.tar.gz",
          "sha256": "c211043dbfdc7883dd93be668cddb0677fb95ddfeaeb5a14a732016c8755bb5e",
          "size": 97826582,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "darwin-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/darwin-x64/cli_mac_x64.tar.gz",
          "sha256": "3551bf334a3f408a5bf1a208b63968e2fa5e61843d4e55d3e8180c19cc02dcb5",
          "size": 104756737,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64/cli_linux_x64.tar.gz",
          "sha256": "716f4af3c71492cb6b42a71bce39cce7f861c301f6919ba5348c295adb036060",
          "size": 121189949,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm/cli_linux_arm64.tar.gz",
          "sha256": "7e03cd5ba796e4ee2c961e3085a1fe6561e7bb554e5f27f4c7535171c33ed192",
          "size": 110842222,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "win32-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/windows-x64/cli_windows_x64.exe",
          "sha256": "5e7a6620d8b46f020381b7e0b39b40eb962714e6c41f603dbb3311085c8efd66",
          "size": 300578048,
          "archive": "file",
          "executable": "agy.exe"
        },
        "win32-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/windows-arm/cli_windows_arm64.exe",
          "sha256": "c47d8c1939696ebf8f6b8976b4d0dd00e676e88a01c32c3e769b6345b8dbfd7b",
          "size": 282376040,
          "archive": "file",
          "executable": "agy.exe"
        }
      }
    }
  }
}
