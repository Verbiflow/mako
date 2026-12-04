// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.335",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.335.tgz",
          "sha256": "69ea4d39231c4284a86b51fecace15a41010b5ea697f841c7d7b16f074a56948",
          "size": 182805969,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.335.tgz",
          "sha256": "e8e66d73952b1c1fa8eeefbe1afc933fa8b6ac6149f7c1ea4e0b61af1051c5db",
          "size": 189486651,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.335.tgz",
          "sha256": "dcc35f5252305d6639c7ed09e46b7a92ae6a6b8364c6113aa2ab9068b5dbb6cd",
          "size": 193044497,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.335.tgz",
          "sha256": "a2a373ef37484d67b899f748fe7f15e402b1ca3f1f84cb59385aff3a5fe10d5b",
          "size": 190906004,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.335.tgz",
          "sha256": "f20316a8b2e5bde3daca56328da2a69e14ea04af1f8e68678507490d30507e26",
          "size": 194444170,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.335.tgz",
          "sha256": "26454440640e904799ad96b1c2494cafe4d519cbd1515ae0713be80a7e48f120",
          "size": 191158943,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        }
      }
    },
    "codex": {
      "version": "0.173.0",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.173.0-darwin-arm64.tgz",
          "sha256": "43c3ae2fe6a79054c6f89588653abe3c132d33ba688ac81d129d30dfbdbef9ff",
          "size": 142846956,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-apple-darwin/bin/codex"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.173.0-darwin-x64.tgz",
          "sha256": "bc275fd5103aca2a8ecd03f4e08766846a5edc58fb362c2cefedf3cdd1b664f4",
          "size": 154146129,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-apple-darwin/bin/codex"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.173.0-linux-x64.tgz",
          "sha256": "5e39afd7defd0a5b685fa2f44768a9d6df2ea758eb5e77a28acdf8e2cc465137",
          "size": 157470258,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-unknown-linux-musl/bin/codex"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.173.0-linux-arm64.tgz",
          "sha256": "76d632d9a13ff76b37c88ec220d8601da26f23ac6aee4ca698d87c7f92f2994c",
          "size": 159893168,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-unknown-linux-musl/bin/codex"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.173.0-win32-x64.tgz",
          "sha256": "dccb3715301f80b6dd810594bd360a76a947a8eaa184dbc2ad2e188de4d5ee8f",
          "size": 169433459,
          "archive": "tar.gz",
          "executable": "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@openai/codex/-/codex-0.173.0-win32-arm64.tgz",
          "sha256": "de467b91fc61187c613d358e41a2b7dbd2e6079ecff3b282dad46178fb05449b",
          "size": 157617193,
          "archive": "tar.gz",
          "executable": "package/vendor/aarch64-pc-windows-msvc/bin/codex.exe"
        }
      }
    },
    "opencode": {
      "version": "2.4.4",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-arm64/-/cli-darwin-arm64-2.4.4.tgz",
          "sha256": "a54e3fd88862c08712e880e474c83f0c0a3ff0c36209c51e8c438cf8a6062f79",
          "size": 115524048,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-darwin-x64/-/cli-darwin-x64-2.4.4.tgz",
          "sha256": "7ae410ecb61743ef15e56ef2f5788d5a681eca784ad60975eabb1fd3461759e8",
          "size": 115637613,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-x64/-/cli-linux-x64-2.4.4.tgz",
          "sha256": "199f7fedf5d86784d2143a1d2315a38dd1f1f98431acac2caf96e01391fed251",
          "size": 130485529,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-linux-arm64/-/cli-linux-arm64-2.4.4.tgz",
          "sha256": "442f7da51e81ce8e56a3006452e5a1dd6d9cfdf0057e094023bbc0c978c04d45",
          "size": 128630228,
          "archive": "tar.gz",
          "executable": "package/bin/opencode"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-x64/-/cli-windows-x64-2.4.4.tgz",
          "sha256": "1d6f07267a615b0327d23b12b54a544342b530defff5c59cf447bbe7f132c2cd",
          "size": 132981893,
          "archive": "tar.gz",
          "executable": "package/bin/opencode.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@opencode/cli-windows-arm64/-/cli-windows-arm64-2.4.4.tgz",
          "sha256": "2a9f75d6e6a6f0c8037be441b52a3da2952f374f1e10f1ac01b1238fdb37dcb9",
          "size": 125790916,
          "archive": "tar.gz",
          "executable": "package/bin/opencode.exe"
        }
      }
    },
    "grok": {
      "version": "1.0.100",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-arm64/-/grok-darwin-arm64-1.0.100.tgz",
          "sha256": "3a72ae1fefc0ec91f3a49c2739e344ec7a5e76321f0eae6f7fd2b29d9b89ef47",
          "size": 53904193,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-darwin-x64/-/grok-darwin-x64-1.0.100.tgz",
          "sha256": "f552dbd5c1fe4e27041d5a25fe5f3bba575d227070fb6deebdd1eafaa440023d",
          "size": 60857096,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-x64/-/grok-linux-x64-1.0.100.tgz",
          "sha256": "9d2f27a4a5a4cfcd9f940ba9b126b29334b17738ae2391ffb2fab0eb832d2ce3",
          "size": 60000139,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-linux-arm64/-/grok-linux-arm64-1.0.100.tgz",
          "sha256": "ed8f53fd82c90830730d27fb2a9b27c1f270f741b074f55f21d61d3186fe3da5",
          "size": 54475079,
          "archive": "tar.gz",
          "executable": "package/bin/grok",
          "brotli": "package/bin/grok.br"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-x64/-/grok-win32-x64-1.0.100.tgz",
          "sha256": "c549fcc5143bbf79d2c0ffe8ef992cf1e563c6c8239dba8a24ffedcbe0df6431",
          "size": 54772924,
          "archive": "tar.gz",
          "executable": "package/bin/grok.exe",
          "brotli": "package/bin/grok.exe.br"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@xai-official/grok-win32-arm64/-/grok-win32-arm64-1.0.100.tgz",
          "sha256": "99bb7110402ef6086d697b0451ad819eb45195ad15284a446b23090af6a1306a",
          "size": 50538462,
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
      "version": "1.5.24",
      "targets": {
        "darwin-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/darwin-arm/cli_mac_arm64.tar.gz",
          "sha256": "a0b8efcf888738fb0abc9d6f011a9c105e8b301d45f9132717e712741414b0ab",
          "size": 88075822,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "darwin-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/darwin-x64/cli_mac_x64.tar.gz",
          "sha256": "0ae614d6af70ae34e240d3dc28d408c8a2bada7e6f093d10062bf4334de177d0",
          "size": 93850914,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/linux-x64/cli_linux_x64.tar.gz",
          "sha256": "65bbc9ed7e880eece4a7ff8a81c16fd7f469010384080708a531cf3f1fe1520e",
          "size": 105998435,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/linux-arm/cli_linux_arm64.tar.gz",
          "sha256": "f52384af98841b81c8ed47748301688a3df011e47da67c5f0592c525a64f2a36",
          "size": 96577919,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "win32-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/windows-x64/cli_windows_x64.exe",
          "sha256": "1f9bb9c4f41f20af8dd1f9abedbc9d05c11c52c0cdcd84f8eba17f444a2dc826",
          "size": 252955888,
          "archive": "file",
          "executable": "agy.exe"
        },
        "win32-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/windows-arm/cli_windows_arm64.exe",
          "sha256": "c445c50ebc433fca767955750b67a173356f013614cd9d85aedd4d299b4a4516",
          "size": 239430488,
          "archive": "file",
          "executable": "agy.exe"
        }
      }
    }
  }
}
