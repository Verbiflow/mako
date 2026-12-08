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
      "version": "1.0.104",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-arm64/-/grok-darwin-arm64-1.0.104.tgz",
          "sha256": "baf3b6e75c00da78b5a4f1c2b9e240c420dfbd3dc858fa0abba155a700d53e77",
          "size": 54009558,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-x64/-/grok-darwin-x64-1.0.104.tgz",
          "sha256": "be59eb785bc03777f9bd72a4920279462d2e518170f7fb56d513fbca15f1bc34",
          "size": 60769982,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-x64/-/grok-linux-x64-1.0.104.tgz",
          "sha256": "970adb5c992e32e4567b971614649d2af95c6094c60f88b0e737e2eaed9304ff",
          "size": 58365586,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-arm64/-/grok-linux-arm64-1.0.104.tgz",
          "sha256": "149dde52d0e21384947b2226621044a732cb122fe2b3418dd10a0acb05adbfbe",
          "size": 53350236,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.104.tgz",
          "sha256": "fe91b48c4d9eb2e366304c7bf20c96a4a65644933068e3840de41d6b01cca1fe",
          "size": 53855065,
          "archive": "tar.gz",
          "executable": "package/bin/grok.exe",
          "brotli": "package/bin/grok.exe.br"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-arm64/-/grok-win32-arm64-1.0.104.tgz",
          "sha256": "3e47f7bcf94e3c92aed351b85195538c271db5f73ddca9ef2c183765d62b3a5a",
          "size": 49785204,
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
      "version": "1.5.26",
      "targets": {
        "darwin-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/darwin-arm/cli_mac_arm64.tar.gz",
          "sha256": "20149228cba6b4a08fd78251c64ab60db17265495a2fb3d03d1596bc29ac5ab5",
          "size": 90876686,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "darwin-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/darwin-x64/cli_mac_x64.tar.gz",
          "sha256": "c2477381a984705059c66f60e5b89699a2519633242053d4e8f7431add9280c2",
          "size": 97021450,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/linux-x64/cli_linux_x64.tar.gz",
          "sha256": "d89c1b6bdb55695f108265deb7c524cf1a2d93a3d325d23376b0c53c385f90b0",
          "size": 109211890,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/linux-arm/cli_linux_arm64.tar.gz",
          "sha256": "75ce6c8443e8041a165dd69df590178463ed04c459d435a03f8b638e1a8561e6",
          "size": 99744999,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "win32-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/windows-x64/cli_windows_x64.exe",
          "sha256": "e138fae489e8a44b1ea1f77f6c2f33de0b30c5223580ab099f9f657445497ae1",
          "size": 282555672,
          "archive": "file",
          "executable": "agy.exe"
        },
        "win32-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.26-5842117080252416/windows-arm/cli_windows_arm64.exe",
          "sha256": "fc65f0c71b287f55e3e18d9cb6b9eeef0b983a1c34f6ef3fed82a7ab6800083a",
          "size": 267436944,
          "archive": "file",
          "executable": "agy.exe"
        }
      }
    }
  }
}
