// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.5.30, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.5.30"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "e6fcb2c45c73fb3865dd7e15c41a42d93c2d20133dd99899f74e369f9e2580a40cd42b231c047948e2d41aef7400808a6a64b65002a321a5ae330f6c64c039c6"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "8ac994f0f24e0817e5641ebfd51517d392f629570f8462cbdbc08a26df79609bdc939806670ce1e10fa0dd44d1e26f528b85f4fffd3b5812088cca99cbfadfec"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "de52a594377781005cf96e28736e15f9e198abec6c473a366ada3c96072798d37a6327c8af4e6297e9bada5f3a1419c686588d85d09ac59a38335525d99dc868"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "9d8cd240217558b6bfd78d1128f61972266e2da8461f1c0a099e211042847863c50bc9873232f3927b123901585faa8513375b614cd4318817452b41562f0e83"
  },
  "linux_amd64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64-musl/cli_linux_x64_musl.tar.gz",
    "sha512": "a0e4dca2cfb9b745bc8ece3724529438ab9ec970b316c97d4765e0bee8d018425d466892d5e31e415615849143858a9cd0935ebfdfb4a295ccc9e8bd1562ba6c"
  },
  "linux_arm64_musl": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-arm-musl/cli_linux_arm64_musl.tar.gz",
    "sha512": "5bd84a425bcf2a6c7491c741ba26cf2446f121912ee5bbb484cb45413a72d66da0461defe6f26798460ea9e02aae43fec8ed34e507a719eb594d5d95d3398c7b"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/windows-x64/cli_windows_x64.exe",
    "sha512": "734b2590ffa9b23b9f8a0e8328d9a74ed0daa9f46e6552c3abdc945827365235e4323d7d4d782c8e748d4653cba4763bef5b29c881c62e7022b2cf5ccee4d31d"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/windows-arm/cli_windows_arm64.exe",
    "sha512": "835ab6307b474dbf91a449461304f5200349c8100bf2079fffd1e63f3ee5502b74c10392d869a45395219375768714a77eade61317ab01fd4b51989c93524b99"
  }
} as const
