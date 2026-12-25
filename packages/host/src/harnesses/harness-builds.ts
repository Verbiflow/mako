// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.356",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.356.tgz",
          "sha256": "5ed259996ffaf2df864540048afa73cfb81243912a79e48b980cb8c595c5cbcd",
          "size": 160539567,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.356.tgz",
          "sha256": "411e35b79940a3c3363efba6190f93a38ca1904583eb41e9e2746f4450e3fe77",
          "size": 159631731,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.356.tgz",
          "sha256": "85b32850b1d902cc87b703a4e4a8a50521eb7fad538a26766f92f0045e162828",
          "size": 165709180,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.356.tgz",
          "sha256": "6b3e738919df1eee4096ff3687b55ceb949913c2be1dfe755bf73393fb72779b",
          "size": 170251962,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.356.tgz",
          "sha256": "8744e638280a71e11e7ad030b4bd4fe1d27a72928c7517bab14b067ed33c5b38",
          "size": 168599756,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.356.tgz",
          "sha256": "fdb46aa78ca8c878fb853f50f782a829458d8a3607c256faa444ac91e8c19d7c",
          "size": 169702246,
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
      "version": "3000.18.13",
      "targets": {
        "darwin-arm64": {
          "url": "https://static.devin.ai/cli/3000.18.13/devin-3000.18.13-aarch64-apple-darwin.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.18.13/devin-3000.18.13-aarch64-apple-darwin.tar.gz",
          "sha256": "c917e3f7e070fa4166ef56caef1797e8298e40003c747079a639c97dbb26440a",
          "size": 94791838,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "darwin-x64": {
          "url": "https://static.devin.ai/cli/3000.18.13/devin-3000.18.13-x86_64-apple-darwin.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.18.13/devin-3000.18.13-x86_64-apple-darwin.tar.gz",
          "sha256": "3641e2a8815b182fecbfb0ad172456d35bcaf33e87122e754c7aef116d32d30b",
          "size": 103408738,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "linux-x64": {
          "url": "https://static.devin.ai/cli/3000.18.13/devin-3000.18.13-x86_64-unknown-linux.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.18.13/devin-3000.18.13-x86_64-unknown-linux.tar.gz",
          "sha256": "1edcb419fd3b1327624c2458d7d08db653a7619a6b57831076a7fe6c89f3589d",
          "size": 103548961,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "linux-arm64": {
          "url": "https://static.devin.ai/cli/3000.18.13/devin-3000.18.13-aarch64-unknown-linux.tar.gz",
          "mirror": "https://github.com/Verbiflow/mako/releases/download/harness-builds-devin-3000.18.13/devin-3000.18.13-aarch64-unknown-linux.tar.gz",
          "sha256": "b21fd1d1fb0f00bdc05adb81cd9e0ef535e96ae35ca8a3f7ade008b7391b400f",
          "size": 96619360,
          "archive": "tar.gz",
          "executable": "bin/devin"
        },
        "win32-x64": {
          "url": "https://static.devin.ai/cli/3000.18.13/devin-3000.18.13-x86_64-pc-windows.zip",
          "sha256": "e3c1bdad47da782179031652d105ab9daf5c9784eac19b3eb50274a848395bf2",
          "size": 98494878,
          "archive": "zip",
          "executable": "bin/devin.exe"
        },
        "win32-arm64": {
          "url": "https://static.devin.ai/cli/3000.18.13/devin-3000.18.13-aarch64-pc-windows.zip",
          "sha256": "5eec618c29b410fd40c81ea22b79877c5e66ea1dc31f6e3380a51a4122a614ed",
          "size": 88117462,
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
