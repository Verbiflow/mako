// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.341",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.341.tgz",
          "sha256": "4e7900ab349f6d7b43b1b5ef09b9c4b3370d2aa54c647e034d3ba588fc2b3bbb",
          "size": 147104526,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.341.tgz",
          "sha256": "29ecc9bd3baa0bd89949463c2ba793deb3daa941ab5ab4d159aed2627a756b36",
          "size": 146392607,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.341.tgz",
          "sha256": "560349daa467195230024651fed27787e5b6a27e92fc7773e45547000bee1d2d",
          "size": 152620365,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.341.tgz",
          "sha256": "8df28c3fcaf3126292d313b026a77805280bb712ea495d5b399ddbbb7c51ad29",
          "size": 156638644,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.341.tgz",
          "sha256": "d9f041e9c7c0f0897462b62f8ad93bb6544eb044fd283bc2b0c167c0df04dbbe",
          "size": 155718608,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.341.tgz",
          "sha256": "fa23c8922335ae70e120cd6bfe300e62211aced3b877fa967f377d0454a87031",
          "size": 158693663,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        }
      }
    },
    "codex": {
      "version": "0.177.3",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-darwin-arm64.tgz",
          "sha256": "36c1be20358cb69de2152265ebede052e9fc5cc0160f26a739d429e87cebe357",
          "size": 141270815,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-apple-darwin/bin/codex"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-darwin-x64.tgz",
          "sha256": "6b2129bbbca3acd3cc297a2d882c6a011cc4b10666331afa5bff750108d5c8ef",
          "size": 152428509,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-apple-darwin/bin/codex"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-linux-x64.tgz",
          "sha256": "1f073be2c74e5e2377e7e0590ba428b1638f38e22939bc1796f8d9040187c008",
          "size": 156489197,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-unknown-linux-musl/bin/codex"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-linux-arm64.tgz",
          "sha256": "b0e25a0111b6302ede307ce9736daa7623c88cfe174dab345d0a94f6840a91dd",
          "size": 158888667,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-unknown-linux-musl/bin/codex"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-win32-x64.tgz",
          "sha256": "f519573db75b9a5174d8e28339e7a5d523c663ab5d66b1fdaee822092324dcc3",
          "size": 165841936,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.177.3-win32-arm64.tgz",
          "sha256": "ba9d34945cb789b52f072f93cdfb8bdd0a6e7c505be16ac262eab658e59dd407",
          "size": 154308568,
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
      "version": "1.5.28",
      "targets": {
        "darwin-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/darwin-arm/cli_mac_arm64.tar.gz",
          "sha256": "ea9343acb68580aa320251fc4d9573fcea11d88871b7f0fb55e42037650941ca",
          "size": 93174706,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "darwin-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/darwin-x64/cli_mac_x64.tar.gz",
          "sha256": "ef2d68f91b503eef46546019098a23e657caf8156b714ae30d49d30b055a9271",
          "size": 99916397,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/linux-x64/cli_linux_x64.tar.gz",
          "sha256": "b648a39bbab6d15c9b8516395cc59a14e39ae6c3ead23dc7f9d98cfe37371613",
          "size": 112123323,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/linux-arm/cli_linux_arm64.tar.gz",
          "sha256": "5080e164544c0fd2f94bb2734e8a510d93793f0d7f0a58e62e5b9542540d7479",
          "size": 102150569,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "win32-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/windows-x64/cli_windows_x64.exe",
          "sha256": "6d37dca0411c925695687eadc38aa414693fa4ac6f8d91db82b768c2dd600b02",
          "size": 291474168,
          "archive": "file",
          "executable": "agy.exe"
        },
        "win32-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.28-5974023193100288/windows-arm/cli_windows_arm64.exe",
          "sha256": "34c601ae6ee7e6eca0d6ae94090b77b2f12db75e3c6ae5868fda128e5335c774",
          "size": 273697136,
          "archive": "file",
          "executable": "agy.exe"
        }
      }
    }
  }
}
