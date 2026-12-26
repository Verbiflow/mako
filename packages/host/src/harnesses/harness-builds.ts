// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.358",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.358.tgz",
          "sha256": "06375a25979831f5f7e7c55174856a2370bbc6d8a830302b94e0e3cc64f3c511",
          "size": 160566731,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.358.tgz",
          "sha256": "7d99909cc047bda9e62109744a2c26793bc30a35a70a49d6766901db96235719",
          "size": 159668842,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.358.tgz",
          "sha256": "7c4b2d2b363cd57517499f36001d998478debaeb0b23dd71499332da51f428ed",
          "size": 165747352,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.358.tgz",
          "sha256": "98802e739a1675271fca524acc032678132ae1f16fe1afc433e6b6b66626aa19",
          "size": 170289350,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.358.tgz",
          "sha256": "d7616ab008aa1b4a3242bb186b8d5da0903c511bd17e1c1756a9896adee21b97",
          "size": 168640035,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.358.tgz",
          "sha256": "49c573f3952cb9c2b17a6ba0a29813ef71d4b7628d81118a425bac08306fc7c2",
          "size": 169744287,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        }
      }
    },
    "codex": {
      "version": "0.180.0",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-arm64.tgz",
          "sha256": "d1aceda1320d5ef95be559d97745e5d3c9034989377f0840efa3bd6b3c5c0e94",
          "size": 147801584,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-apple-darwin/bin/codex"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-darwin-x64.tgz",
          "sha256": "d02fed5ece3dce52df303440474dc1a747327a5c7e490541ed13a5652902daa7",
          "size": 159255419,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-apple-darwin/bin/codex"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-linux-x64.tgz",
          "sha256": "237ce4730665925c4d49d870daf3a26605a24fdc60987abc939c47085ab44571",
          "size": 163489578,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-unknown-linux-musl/bin/codex"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-linux-arm64.tgz",
          "sha256": "c023b0091a4ecbd300f3dccdda38c65b325149569afd3b23878a151ee6372c12",
          "size": 165824016,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-unknown-linux-musl/bin/codex"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-x64.tgz",
          "sha256": "a268036769577a16341c3adfa83671ad659d18e955f8293ef803ef8ada7774ed",
          "size": 173135347,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.180.0-win32-arm64.tgz",
          "sha256": "5447ce51ce4c8609e9f662850a57fa13b692d265857ff82937a1d46d490068c7",
          "size": 160998024,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-pc-windows-msvc/bin/codex.exe"
        }
      }
    },
    "opencode": {
      "version": "2.6.7",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.6.7.tgz",
          "sha256": "bf2b1383856fdc248da80b46602680db66fd9f6dc65dc72b74f397792b5daddd",
          "size": 113754522,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-x64/-/cli-darwin-x64-2.6.7.tgz",
          "sha256": "4e0bee2af3853ca4541ec154398deb5174846bde99f14c5359fe73430ddbeb32",
          "size": 114002153,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-x64/-/cli-linux-x64-2.6.7.tgz",
          "sha256": "fdde270813c51927d3b1344f91465c253b92141c476639b72048be7a4448a1ab",
          "size": 129175655,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-arm64/-/cli-linux-arm64-2.6.7.tgz",
          "sha256": "844e642c5e194f58e0fa30d975edf222ba16549f449a51b726377f034640d5c7",
          "size": 126946683,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-x64/-/cli-windows-x64-2.6.7.tgz",
          "sha256": "fa41f9ba7a8499cf438d10b076385dc5bbfb844d85cc0f32c9332f2af3a8616e",
          "size": 131326699,
          "archive": "tar.gz",
          "executable": "package/bin/opencode.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-arm64/-/cli-windows-arm64-2.6.7.tgz",
          "sha256": "38d4146b3ac3e123cccf62ad43a3b7509c752881688bf54777e5295bf60de061",
          "size": 124010972,
          "archive": "tar.gz",
          "executable": "package/bin/opencode.exe"
        }
      }
    },
    "grok": {
      "version": "1.0.116",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-arm64/-/grok-darwin-arm64-1.0.116.tgz",
          "sha256": "d140f458907fd75845f034ba8ef3c56228fcbcfb98eb452e9794349aed48baa3",
          "size": 54811316,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-x64/-/grok-darwin-x64-1.0.116.tgz",
          "sha256": "d5572ae3da9f505cd8883c601addbfbf9b249555bfe7bd6d1d1627787dfb9446",
          "size": 61568279,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-x64/-/grok-linux-x64-1.0.116.tgz",
          "sha256": "e621c9b04dcc04a8d38610a871766d66e8d1f321048c322f621928c4e7871be1",
          "size": 61684411,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-arm64/-/grok-linux-arm64-1.0.116.tgz",
          "sha256": "470bc6548fc3030c1aa628baa8d811223353f55db7e5db7095db9d2d7908182d",
          "size": 56155719,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.116.tgz",
          "sha256": "cab6855e234ce2015692acf48505f282e291b28e285f7b4d59333f24ecddf2c6",
          "size": 56718457,
          "archive": "tar.gz",
          "executable": "package/bin/grok.exe",
          "brotli": "package/bin/grok.exe.br"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-arm64/-/grok-win32-arm64-1.0.116.tgz",
          "sha256": "d99d3102f1ce671187637ac3d1283304d88b406ed5fb0a0c56729ae6fa0d4fc1",
          "size": 52574926,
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
      "version": "1.6.4",
      "targets": {
        "darwin-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/darwin-arm/cli_mac_arm64.tar.gz",
          "sha256": "3efb2d78bd8f0d22fa8114b04c915b242511fe7c857ebba16ab70a7126fa5ad8",
          "size": 113847356,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "darwin-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/darwin-x64/cli_mac_x64.tar.gz",
          "sha256": "9429e0cc40d6c7cca1318101afb1896cfd5ac841b27ae7100b5293fa034ef5d7",
          "size": 122288085,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-x64/cli_linux_x64.tar.gz",
          "sha256": "67034c90fbd89a50bf474a1031c2aef8a4af9233ee9bab085a103636cd417ff0",
          "size": 133361554,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/linux-arm/cli_linux_arm64.tar.gz",
          "sha256": "eeade1b2b4f13bb950c1eceea202ba3ed3476ddc09a356ee442c711293361564",
          "size": 122308845,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "win32-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-x64/cli_windows_x64.exe",
          "sha256": "a96005a611213c9136a0d54c3b842076c2ee93ee7fd40455e24bd84da1203018",
          "size": 335365632,
          "archive": "file",
          "executable": "agy.exe"
        },
        "win32-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.4-4620199824064512/windows-arm/cli_windows_arm64.exe",
          "sha256": "ab46ccac2745e9f5b8c7cd14a83eeb9a0f6788d2eb411aa9c4aebc38053b237c",
          "size": 311477064,
          "archive": "file",
          "executable": "agy.exe"
        }
      }
    }
  }
}
