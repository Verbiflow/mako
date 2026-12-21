// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.354",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.354.tgz",
          "sha256": "f0b35f4290ec0800c1836b5c631883577dca3e770a2c0839650cd0681a23bf4f",
          "size": 160515755,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.354.tgz",
          "sha256": "7957d9c86bffb2c1f432f7c98aec5bac5cea05d87cd05707f560b12e20ef8165",
          "size": 159626573,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.354.tgz",
          "sha256": "38a32ad8050ced7e2935cbe0059fce330d7b8519f8455e5199ebabbb009350c4",
          "size": 165696366,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.354.tgz",
          "sha256": "b658220ce304644fc869f1a7bcf32bd38e566ad90982a820d2bcd719866a23a3",
          "size": 170237572,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.354.tgz",
          "sha256": "5936854245e9b62e637e934d96805091ce19e8a10618ba4f3afc340d6ba43d06",
          "size": 168594832,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.354.tgz",
          "sha256": "2aec9e94685e9a2d7f34d4bd694ef616fbc94db3ec55a16c96c776b9ae3f92f7",
          "size": 169688945,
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
