// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.346",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.346.tgz",
          "sha256": "2061b2b6bad5fa4b9e342ce53d56669ce46817227d62791a996c58e4cb7987d4",
          "size": 149868431,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.346.tgz",
          "sha256": "e4951dd1706d74fcddc4d755cda79fd6c7acc0801f1fd248cf772227ee26e249",
          "size": 148985828,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.346.tgz",
          "sha256": "10c48e569a46de1021f941e7c57c9f32a2fdb016f312cd42bf72838984b9a170",
          "size": 155155606,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.346.tgz",
          "sha256": "9ebf878352f98eab880ab9f312fc5d796cab95aaa38e3339c5f417b38cb52c35",
          "size": 159358984,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.346.tgz",
          "sha256": "b66a6416cc8445fa1d42d111ac5aa738361d20b6bdd1d804ac4848921e631830",
          "size": 158210340,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.346.tgz",
          "sha256": "b4339c51cb57f7212ef42547a986d9f56d22ad597513a8821d5e04a19272aa7f",
          "size": 161383402,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        }
      }
    },
    "codex": {
      "version": "0.177.1",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.1-darwin-arm64.tgz",
          "sha256": "7005e10cf41dde67993db63053be3c791be5ae1eb4bc09b5bf13b7d6bb49705b",
          "size": 141246582,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-apple-darwin/bin/codex"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.1-darwin-x64.tgz",
          "sha256": "a182eebdbd4b3c316bea806d627e9b825e612221661d1aa1350cbf00ce799a8d",
          "size": 152390360,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-apple-darwin/bin/codex"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.1-linux-x64.tgz",
          "sha256": "26b4b7fdce1219ec28debee321fa1472d18272c08a2ca1c8d041f81dd9c23eb1",
          "size": 156468311,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-unknown-linux-musl/bin/codex"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.1-linux-arm64.tgz",
          "sha256": "b2bbde9e66367ec499d9b59dbeac1757f5634ac2f1c68f40c52a9dcb1a832756",
          "size": 158898875,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-unknown-linux-musl/bin/codex"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.1-win32-x64.tgz",
          "sha256": "a458271cc1e2e94968b46fdbe0ee50748656c9d05ea0bed5b4493c94c2f2dd7f",
          "size": 165826391,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.1-win32-arm64.tgz",
          "sha256": "934a4b59876ab582b9ca4a42de4cfc2a9bc070892a79276f031d558a21424963",
          "size": 154292193,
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
      "version": "1.0.106",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-arm64/-/grok-darwin-arm64-1.0.106.tgz",
          "sha256": "34fc9831d6de468b35936462d5fa9629134e66b2c0254ccbbad54d76ae2a9f9e",
          "size": 54131794,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-x64/-/grok-darwin-x64-1.0.106.tgz",
          "sha256": "a13d727c8bb79649c32e2582b19d7b6622b9460d39da3e5dbda2ff767b87c694",
          "size": 60906101,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-x64/-/grok-linux-x64-1.0.106.tgz",
          "sha256": "4b9fdbc926fcba0112d0f6c56ac793ee4b0949fcb7888a106134d6cd4d43d5e9",
          "size": 58373639,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-arm64/-/grok-linux-arm64-1.0.106.tgz",
          "sha256": "339584076595d9beb55929d751d5388216c3f32156d0e37c27230f9a301ef32b",
          "size": 53327761,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.106.tgz",
          "sha256": "d4b9997403f71fdf4f59dc24096ba938a8758f38606e221d51efb90e7f665d83",
          "size": 53813648,
          "archive": "tar.gz",
          "executable": "package/bin/grok.exe",
          "brotli": "package/bin/grok.exe.br"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-arm64/-/grok-win32-arm64-1.0.106.tgz",
          "sha256": "18d55677ead29e4eb72569362a9300d01a142367e80765b30137697492b350db",
          "size": 49698197,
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
