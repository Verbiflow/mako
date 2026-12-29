// Release files and SHA-512 digests from the vendor's platform manifests for antigravity 1.6.5, written by scripts/bump-harness-versions.ts.
/** The version every file below is: what Mako installs, and so what it declares tested. */
export const version = "1.6.5"
export const builds = {
  "darwin_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.5-6320729260687360/darwin-arm/cli_mac_arm64.tar.gz",
    "sha512": "f8d6ea8fe9a4bc9c40dac0d88dd678d4567a27018b72542827d2b6fd00be47713680f3db7583db1abba135777145991f6eb954ef66175c1f715ef4e764d5aa7c"
  },
  "darwin_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.5-6320729260687360/darwin-x64/cli_mac_x64.tar.gz",
    "sha512": "84c539be4bf2cb4032cd1b5be0d8824c24df2951ace4642958ce1973a521cf83e566d971d601dcb7540715de21a3f00eb1e7f0300351c99973cf80f3d1f9a5ad"
  },
  "linux_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.5-6320729260687360/linux-x64/cli_linux_x64.tar.gz",
    "sha512": "3b9749fb83e1b10b22aa168449467d417b216a1dac595d574453f86c7f8022c46004381f9d5bf8898b44dd5bbc6cbacc9abc3c4b338dbcafb02f4962f36bb1f8"
  },
  "linux_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.5-6320729260687360/linux-arm/cli_linux_arm64.tar.gz",
    "sha512": "e9133262ff02b247489eca683d912334033875cc86e59300fcaa237b84696d7b66de345a69abdec01fa15a7fd4876abbd4d87347f06a8128ff891e89c664984e"
  },
  "windows_amd64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.5-6320729260687360/windows-x64/cli_windows_x64.exe",
    "sha512": "4d119ea447aa8a49693c73126df61e3b33bd99b55c0535f745818f50e9e956ea3e2d9e2f730e9194c25a78892401715ba82d3c52bf13b13f9a0a341fc67e7eb3"
  },
  "windows_arm64": {
    "url": "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.5-6320729260687360/windows-arm/cli_windows_arm64.exe",
    "sha512": "054a2d15683c974c0115e2a588fab803f64fec4f60f712b2b6b7f294217874b02d8d45ceb4b7c61955949afebd38dba9ced3c3d5b239d2402cbc6662b737e059"
  }
} as const
