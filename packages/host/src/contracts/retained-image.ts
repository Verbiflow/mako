/** A spelling shared by Mac and Windows transcripts. Only the owner can verify its meaning. */
export function assetDigest(path: string): string | undefined {
  return path.length <= 4096 ? /[/\\]conversations[/\\]assets[/\\]([a-f0-9]{64})-[\w.-]{0,100}$/.exec(path)?.[1] : undefined
}

export const PEER_IMAGE = "mako-peer-image:"
