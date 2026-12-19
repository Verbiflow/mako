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
      "version": "0.179.0",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-darwin-arm64.tgz",
          "sha256": "0877c27c872a62c2eddf45f7d55653fea678608c65bf58393450a11d54eaf93f",
          "size": 146070789,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-apple-darwin/bin/codex"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-darwin-x64.tgz",
          "sha256": "435e2cfd63a5e50002163291f85cc0652fd6891bede8051c634fabd685caf02a",
          "size": 157476698,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-apple-darwin/bin/codex"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
          "sha256": "d30846a4ec4cf6176887936b204af7cf2125c06869958194856a4cc5d08e4810",
          "size": 161972582,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-unknown-linux-musl/bin/codex"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-linux-arm64.tgz",
          "sha256": "8a712f8d26f108851f47c6c0ae84d6992b2e885bf5ef7754327824226307c233",
          "size": 164365594,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-unknown-linux-musl/bin/codex"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-win32-x64.tgz",
          "sha256": "af7baa2ba1106e278cb26da29cb6e3f9b7fc8d358e6ed5363aa3a50313889799",
          "size": 171569812,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-win32-arm64.tgz",
          "sha256": "78c8dd03e47f78c1c2dd9009924627018a6eb4d9ba5754e0943cad83e6dcbecd",
          "size": 159453228,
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
