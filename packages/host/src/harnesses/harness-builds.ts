// The harness builds this Mako release runs from its own copies, written by scripts/pin-harness-builds.ts from each
// harness's tested version: never edited by hand. See docs/pinned-harness-builds.md.
import type { HarnessBuilds } from "../contracts/harness-builds.js"

export const HARNESS_BUILDS: HarnessBuilds = {
  "format": 1,
  "builds": {
    "claude": {
      "version": "2.1.336",
      "targets": {
        "darwin-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.336.tgz",
          "sha256": "afb9f06de043fb7787bb19efe137a49e4c9a156382ff19f5c8cfeb4b15bab4de",
          "size": 185935428,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "darwin-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-x64/-/claude-agent-sdk-darwin-x64-0.3.336.tgz",
          "sha256": "7a5b9f455de6f0ca3355e5149a16889c3893750006d73b900aea380c89544a0f",
          "size": 191845238,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-x64/-/claude-agent-sdk-linux-x64-0.3.336.tgz",
          "sha256": "07c26aff85fad65b1ce46c2d9332e95c4c1fabf95d06e4a3b15857a4ecf945cd",
          "size": 195569984,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "linux-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-linux-arm64/-/claude-agent-sdk-linux-arm64-0.3.336.tgz",
          "sha256": "a2f43b365b8a7d799ed716f042dc906d29bce1ab252b679ced419c18da16bf47",
          "size": 193510592,
          "archive": "tar.gz",
          "executable": "package/claude"
        },
        "win32-x64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-0.3.336.tgz",
          "sha256": "3c0ebe41533abf5e247b75da565bb835d501fa473fa907ef3574b2d560ccd1e2",
          "size": 171978473,
          "archive": "tar.gz",
          "executable": "package/claude.exe"
        },
        "win32-arm64": {
          "url": "https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-arm64/-/claude-agent-sdk-win32-arm64-0.3.336.tgz",
          "sha256": "c52d37cccbfade6375046eac1d748ab5a13425893c63b1eab46877335780a93c",
          "size": 194620621,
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
      "version": "1.5.25",
      "targets": {
        "darwin-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.25-4542227695927296/darwin-arm/cli_mac_arm64.tar.gz",
          "sha256": "e9ed99d5c5fda4dd3e426382e1b4d89965f52bfedea5883f9539225cb3f408c7",
          "size": 90615429,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "darwin-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.25-4542227695927296/darwin-x64/cli_mac_x64.tar.gz",
          "sha256": "bd2b65c41a0d5790f162de3b47b5769612d2919a264ef0115aa7eada95fe4782",
          "size": 96716938,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.25-4542227695927296/linux-x64/cli_linux_x64.tar.gz",
          "sha256": "1b46028b579c9e14ddff352caa5d921a4e9c6bd81cdfa936ab4c48ec5c217210",
          "size": 108905425,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "linux-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.25-4542227695927296/linux-arm/cli_linux_arm64.tar.gz",
          "sha256": "b0b2245872d8d1663d62567ecb8c58138c92597aca8ebaabcdfa30b03bfb9115",
          "size": 99467579,
          "archive": "tar.gz",
          "executable": "antigravity"
        },
        "win32-x64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.25-4542227695927296/windows-x64/cli_windows_x64.exe",
          "sha256": "c6b97f2ed1745ebca73357ef7299e16f65f03dc36e60a7e1a6c26121e0d6e954",
          "size": 281153824,
          "archive": "file",
          "executable": "agy.exe"
        },
        "win32-arm64": {
          "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.25-4542227695927296/windows-arm/cli_windows_arm64.exe",
          "sha256": "34bee843533e26a3041c9069fcda11af1be575ad2b0c3f95d8f9235f5d53379d",
          "size": 266103648,
          "archive": "file",
          "executable": "agy.exe"
        }
      }
    }
  }
}
