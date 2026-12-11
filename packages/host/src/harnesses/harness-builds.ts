// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.337",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.337.tgz",
          "sha256": "d85cd6c114191a9655018e6a8bbfd5a0e086a7b86029a676e73622c30dcfe8d8",
          "size": 186567869,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.337.tgz",
          "sha256": "085fee686d62645065ddac13370844de15408b8bf4acb1ecb0d0017feb549cec",
          "size": 192480470,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.337.tgz",
          "sha256": "c84566f0c5b307dea0c7acb44f1a6a2d0fd6850599e723dbebb100e99754f2fb",
          "size": 196161342,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.337.tgz",
          "sha256": "601a0656cc6454410606a93fc905d4f9d913e487c53bdf4c3a040b1857e94850",
          "size": 194088945,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.337.tgz",
          "sha256": "57b2fc01f35e39a74301d9723290712cc28c6277937f58afc08b615747361689",
          "size": 172577163,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.337.tgz",
          "sha256": "936eeafde0e1b51b810039d4c752428baac8337134d4a266a77dae68f6302b34",
          "size": 195224696,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        }
      }
    },
    "codex": {
      "version": "0.174.0",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-darwin-arm64.tgz",
          "sha256": "e5a1b67b210b12e19e9c4b2e6d4718900bf11c2807e893f50e18c7fec930c543",
          "size": 138086783,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-apple-darwin/bin/codex"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-darwin-x64.tgz",
          "sha256": "c84f3b855c2b282f98830944bab6bf26af89bcc446e296c384f21c4bfe0f1a4b",
          "size": 148885797,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-apple-darwin/bin/codex"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-linux-x64.tgz",
          "sha256": "8e5c8e15326c377a93e4fc713120dfe3c3bb0f29582ec89d053ac8c36fb29052",
          "size": 152999284,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-unknown-linux-musl/bin/codex"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-linux-arm64.tgz",
          "sha256": "f31e3687226ad881b746dae00d8398c00883c694c69b5f8672bcf1ef0534b4f2",
          "size": 155233583,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-unknown-linux-musl/bin/codex"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-win32-x64.tgz",
          "sha256": "75476ea16558f31a44873c515d70b0fdd8296b524f9ab9fbe417677da7969ffa",
          "size": 162219372,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-win32-arm64.tgz",
          "sha256": "358e10e2ea4ece575204ed7468f0ddadccf19f95ca3fc68af8ea650e75da0ed5",
          "size": 150854672,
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
