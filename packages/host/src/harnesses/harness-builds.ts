// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.351",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.351.tgz",
          "sha256": "82a3c63d78dc4f7d01674f16efa130660efe1ebb8cb2f80571b886bf95710e03",
          "size": 155572181,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.351.tgz",
          "sha256": "51a8dcd38f08354a82bf94da604b4fa03840d52f8e5da135d876d82d85e8fc5e",
          "size": 154803233,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.351.tgz",
          "sha256": "7d72df0d196dffe6c0e42ef7f6f0398a8cecfb9b6f8b9d7947c72f26539c3ff8",
          "size": 160965675,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.351.tgz",
          "sha256": "6f39c1c19ecf3f1b0af9cb0f9bda5a33d8ac162294b5e54499e48a2653fc7515",
          "size": 165249664,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.351.tgz",
          "sha256": "f54fb1c7d6353a3a24ad02fcf598c22798769b2724d15cb08497f038456892a7",
          "size": 163785735,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.351.tgz",
          "sha256": "329cf35e954510d9205398c4bc53eb8652b0d73069e7b71deddead5bcd40385f",
          "size": 164623380,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        }
      }
    },
    "codex": {
      "version": "0.178.0",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-darwin-arm64.tgz",
          "sha256": "e373d2a57b44c972dc8083d9d722e53a0276528c7e0291f3b44de6ca019dbcf9",
          "size": 144187423,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-apple-darwin/bin/codex"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-darwin-x64.tgz",
          "sha256": "ca38a599cc6c7b6543ad9c606ec01e4e10318279e84499e842ec1e1bdc7ff45c",
          "size": 155586237,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-apple-darwin/bin/codex"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-linux-x64.tgz",
          "sha256": "8e5bdc15a331b143e1c35863af855f29c1d420d97d5548906aa412a0ba3058ef",
          "size": 159961158,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-unknown-linux-musl/bin/codex"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-linux-arm64.tgz",
          "sha256": "634b235ced4f217344ba3a3a3d6ed21decdf41c87e9a0f59477ae87c9335950d",
          "size": 162098182,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-unknown-linux-musl/bin/codex"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-win32-x64.tgz",
          "sha256": "f46df8a75169eb560dc97aad9d1d70dd25a485a92327d876e22920607ea4f440",
          "size": 169649929,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.178.0-win32-arm64.tgz",
          "sha256": "52b47110f968fd667b787bea59e4fce7e119a3dca441d22f5c24851d5f2bf261",
          "size": 157676187,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-pc-windows-msvc/bin/codex.exe"
        }
      }
    },
    "opencode": {
      "version": "2.6.4",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.6.4.tgz",
          "sha256": "7845b16c3d3803c6146ca16eaf0b09c1d01f4bb31b777c36647c9fee169df61e",
          "size": 113215689,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-x64/-/cli-darwin-x64-2.6.4.tgz",
          "sha256": "4478ca6a079745916060d53c2c24ea04d13fea49317fb49ad38df76682f04684",
          "size": 113462918,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-x64/-/cli-linux-x64-2.6.4.tgz",
          "sha256": "f67bb15c7558cb7a5c4e522f27e952db394107036f44b6123ad41ccc606acb7b",
          "size": 128643736,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-arm64/-/cli-linux-arm64-2.6.4.tgz",
          "sha256": "d5cb84272523a55a774b8bdf9e79aa2a165b3543c9d6da287cfd4ae332188b90",
          "size": 126397380,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-x64/-/cli-windows-x64-2.6.4.tgz",
          "sha256": "9b103c0db5586808a5ba85f1dacba87874e0ab4af0faebc7e3ad84a7cc8044e2",
          "size": 130798673,
          "archive": "tar.gz",
          "executable": "package/bin/opencode.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-arm64/-/cli-windows-arm64-2.6.4.tgz",
          "sha256": "02e085a598d1d47d9443859ce5b8948c6bb8efd367b03662bf7d8891d34ff34d",
          "size": 123472845,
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
      "version": "3000.17.20",
      "targets": {
        "darwin-arm64": {
          "url": "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-aarch64-apple-darwin.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.17.20/devin-3000.17.20-aarch64-apple-darwin.tar.gz",
          "sha256": "3d3d5e31f123eaa31f856cd4eeefa4ebf924642ccc58ad199ba2dc39d8337bce",
          "size": 87739842,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "darwin-x64": {
          "url": "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-x86_64-apple-darwin.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.17.20/devin-3000.17.20-x86_64-apple-darwin.tar.gz",
          "sha256": "763534d55761bf8b6587f38acb21fca0dcbd4029c950d2af428d7229b05fb811",
          "size": 95746194,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "linux-x64": {
          "url": "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-x86_64-unknown-linux.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.17.20/devin-3000.17.20-x86_64-unknown-linux.tar.gz",
          "sha256": "a78743a1469192f4d747a6bda4b20781b86d1c7820a4f85012eccb0e11edec18",
          "size": 96408876,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "linux-arm64": {
          "url": "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-aarch64-unknown-linux.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.17.20/devin-3000.17.20-aarch64-unknown-linux.tar.gz",
          "sha256": "5d029c66ba12c87b300fb3b5b1635959a1afde421f2e7925d2857cf770a63125",
          "size": 89875022,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "win32-x64": {
          "url": "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-x86_64-pc-windows.zip",
          "sha256": "391af17a0170fa762a4fce52164c5c468ed417543787d83e0c21a09a2e8903b7",
          "size": 95843670,
          "archive": "zip",
          "executable": "bin/devin.exe"
        },
        "win32-arm64": {
          "url": "https://static.devin.ai/cli/3000.17.20/devin-3000.17.20-aarch64-pc-windows.zip",
          "sha256": "36330230966fd1eee74691f506da16080544a77bce8af206e621cc99e13fbd8e",
          "size": 85794770,
          "archive": "zip",
          "executable": "bin/devin.exe"
        }
      }
    },
    "antigravity": {
      "version": "1.5.32",
      "targets": {
        "darwin-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/darwin-arm/cli_mac_arm64.tar.gz",
          "sha256": "635d63a0ef40890a9f5ed2079278925e3de568ae543e777309ead23b33699c82",
          "size": 102872311,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "darwin-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/darwin-x64/cli_mac_x64.tar.gz",
          "sha256": "788ffe1d0044d2b927a3764d51abbc60d2a03cb45882489d4f149dfd473db992",
          "size": 110043302,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-x64/cli_linux_x64.tar.gz",
          "sha256": "e27ebe5049e0dd31d5d7340ac02375e15cacc892e879050343ad2446ffb35a5b",
          "size": 126349382,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/linux-arm/cli_linux_arm64.tar.gz",
          "sha256": "81645d3773b58e47a172b714110cc86ac98ff3533d60bd6169b736234817fa32",
          "size": 115834273,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "win32-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/windows-x64/cli_windows_x64.exe",
          "sha256": "bf14c83056131bbb96e0c33ce2596483664cfe94cd3702744f1644f41280902a",
          "size": 310732544,
          "archive": "file",
          "executable": "agy.exe"
        },
        "win32-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.32-6473668667244544/windows-arm/cli_windows_arm64.exe",
          "sha256": "04dcd41f2356e2ce9f63b1735ea1f2c325dace717b5c1bbaa5666030db88baa0",
          "size": 291925352,
          "archive": "file",
          "executable": "agy.exe"
        }
      }
    }
  }
}
