// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.5.24, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.5.24"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "5cb17fd5932e686d715b87eb4a5b901d8d23a3350aad73210f4e1ec8efdce9058a0d2401084598eecfea6bd074b0efac2c5ae874a56ea3552d4af96091197e28"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "144b130be74edece35dea9d2fc08acfcd23094303b1eacb975e33af3abd95a2faafdc4069db358ff5a5a9d9226e8aaec62dc0d37e8b5887f956872563fddb3b4"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "00366289579d1e30e65a8b98ffff59ede938f3c2faf0b216701e2c78f0e9b71406026a93fced86aec98746e52f4c509cf7f5a2a96831d0441de1f34da1e20fe4"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "5349ccec3d7bafc36cbdd06237a190717c24df57288cbcc26636fec4b9d2f366ff7337cc1c64c50e028ad251de2a48e1b83baaa0682fba7921e5e3149936186c"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "d9e82be2b396e938571f02a44bc246b6ba0ac78a1ed82ee92ff9df103a9b0952f85bf3a7b21cfa98596d7ca79810c6508e92c3ff526464e25d2df92175965ecd"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "c67ba1b47c889d766116e95446e8d063ea57570d2dc3c10c157116ba3e306fefb939ae09c68efe62f93fd55cd50f61b23306607ceaa7326e43d2e61717679124"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/windows-x64/cli_windows_x64.exe",
    "sha512": "44165c2727647fdbb726cfc9198e34b96cde4d0c710f5300c5561cb357525432c864b07938cc4e08808fd91ebf98da1d4f223364de44c819b90481f4b8210ff9"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.24-5270640559783936/windows-arm/cli_windows_arm64.exe",
    "sha512": "2e688c387408e52818d8a9f73042f985ec564491aad7842096a59d746d1c8ee3928a5c3ba051bdc10b1abb43a3f9121d52609cf481b3f924ab69320a23fff816"
  }
} as const
