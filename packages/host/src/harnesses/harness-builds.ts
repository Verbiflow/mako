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
      "version": "2.4.6",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.4.6.tgz",
          "sha256": "ae777e905c135f1adbc2bba9b08eaa31cd3835673acb47fb4231f2896ad80b8b",
          "size": 117727446,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-x64/-/cli-darwin-x64-2.4.6.tgz",
          "sha256": "f99aea1ec12ad69ec79153de7eb645e9bb353648d5193bdc10c8eea04daee9c4",
          "size": 117980738,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-x64/-/cli-linux-x64-2.4.6.tgz",
          "sha256": "7ea1bb324f2b9953aef0c477fd34c32059f73c2e92eecac089f9243691574c95",
          "size": 133132749,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-arm64/-/cli-linux-arm64-2.4.6.tgz",
          "sha256": "a891efcfda191b692f2456f295a7d8a5081562b83b6446c23d8725b1ab4da1f9",
          "size": 130898154,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-x64/-/cli-windows-x64-2.4.6.tgz",
          "sha256": "990d68b4d540c171e32baa7e97b210055e71593dc422925bf7ec70cf43dbe97d",
          "size": 135279654,
          "archive": "tar.gz",
          "executable": "package/bin/opencode.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-arm64/-/cli-windows-arm64-2.4.6.tgz",
          "sha256": "d3c19937ea1265a6ed1f6dc678b40742242e67761a8e00e840a1c246caa0f2c9",
          "size": 127970672,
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
      "version": "3000.16.16",
      "targets": {
        "darwin-arm64": {
          "url": "https://static.devin.ai/cli/3000.16.16/devin-3000.16.16-aarch64-apple-darwin.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.16.16/devin-3000.16.16-aarch64-apple-darwin.tar.gz",
          "sha256": "67d056d3a49de614b63364651c0689ed740f70ec7a514cc81fba0821f49e8875",
          "size": 89572001,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "darwin-x64": {
          "url": "https://static.devin.ai/cli/3000.16.16/devin-3000.16.16-x86_64-apple-darwin.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.16.16/devin-3000.16.16-x86_64-apple-darwin.tar.gz",
          "sha256": "f59e98fa3ab0c3544d528fc25bd62e3b7993bbbbd2eabce56fc833bec022059e",
          "size": 97762201,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "linux-x64": {
          "url": "https://static.devin.ai/cli/3000.16.16/devin-3000.16.16-x86_64-unknown-linux.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.16.16/devin-3000.16.16-x86_64-unknown-linux.tar.gz",
          "sha256": "1cb9f1395caa1b430154fd8c9420d1f174d5b6a4fa211f472a4bfe957bc84c45",
          "size": 98556776,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "linux-arm64": {
          "url": "https://static.devin.ai/cli/3000.16.16/devin-3000.16.16-aarch64-unknown-linux.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.16.16/devin-3000.16.16-aarch64-unknown-linux.tar.gz",
          "sha256": "bfec88bd4d63fc91531b56f18567d07bf6553e57685b24ee26a48457e0040939",
          "size": 91897363,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "win32-x64": {
          "url": "https://static.devin.ai/cli/3000.16.16/devin-3000.16.16-x86_64-pc-windows.zip",
          "sha256": "699b5aa193e93750c974f864ba190143ea6265ff9331fdcab6f9dc5e122522b4",
          "size": 97718266,
          "archive": "zip",
          "executable": "bin/devin.exe"
        },
        "win32-arm64": {
          "url": "https://static.devin.ai/cli/3000.16.16/devin-3000.16.16-aarch64-pc-windows.zip",
          "sha256": "a596646b4daf8787448adeaf0f9924ce1a8637849b14c95b00bbadd4360806ee",
          "size": 87760143,
          "archive": "zip",
          "executable": "bin/devin.exe"
        }
      }
    },
    "antigravity": {
      "version": "1.5.27",
      "targets": {
        "darwin-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/darwin-arm/cli_mac_arm64.tar.gz",
          "sha256": "911dbc2c047cda9bf7fd70e383fe4d6f6ca57d051d17104a1b357ed70ba4ac18",
          "size": 91720790,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "darwin-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/darwin-x64/cli_mac_x64.tar.gz",
          "sha256": "b6f9534b1cf31b9c9bb9c342c6171fecbf319c789ef21ae8518325cfaf29e3f9",
          "size": 97968290,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/linux-x64/cli_linux_x64.tar.gz",
          "sha256": "7265b9b1ce68fce4e5b29e12bcfbb2c67a04c675d5b1f7698ed6d693e93422d2",
          "size": 110165050,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/linux-arm/cli_linux_arm64.tar.gz",
          "sha256": "bd48b7c4d813475221540ed0dc6e1b7bdc5403f7a7542dab0a7f420bd44ae54d",
          "size": 100618040,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "win32-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/windows-x64/cli_windows_x64.exe",
          "sha256": "d9ed57ca40f41b2df6b063c47691c0bad0957f95b1cd8c633be6e463e90f6cd4",
          "size": 285342472,
          "archive": "file",
          "executable": "agy.exe"
        },
        "win32-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.27-6126849739325440/windows-arm/cli_windows_arm64.exe",
          "sha256": "5d8b38a5806504cfbe537172f4ed5db7259525baa048aa443194d26fb4599eff",
          "size": 270035776,
          "archive": "file",
          "executable": "agy.exe"
        }
      }
    }
  }
}
