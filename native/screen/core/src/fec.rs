//! A frame cut into shards that fit one datagram each, with Reed-Solomon parity so a lost shard or two needs no
//! round trip, and put back together on the other side.
//!
//! A frame's shards all have one size, the frame's length spread evenly over as few shards as carry it. They go in
//! blocks of at most [`BLOCK`] data shards, each block with its own parity: any `data` of a block's `data + parity`
//! shards rebuild it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use reed_solomon_erasure::galois_8::ReedSolomon;

use crate::wire::{Message, Nack, Shard, SHARD};

/// The most data shards in one block.
pub const BLOCK: usize = 48;
/// The most shards, data and parity, in one block: a NACK's bitmap covers them.
pub const BLOCK_SHARDS: usize = 64;

/// Cloning a ReedSolomon inverts its matrix again. Share the encoder across frames
/// and release the map lock before computing parity.
fn coder(data: usize, parity: usize) -> Arc<ReedSolomon> {
    static CODERS: Mutex<Option<HashMap<(usize, usize), Arc<ReedSolomon>>>> = Mutex::new(None);
    let mut coders = CODERS.lock().unwrap();
    coders
        .get_or_insert_with(HashMap::new)
        .entry((data, parity))
        .or_insert_with(|| Arc::new(ReedSolomon::new(data, parity).expect("data and parity within 1..=64")))
        .clone()
}

/// How a frame of `len` bytes is cut: its shard size and each block's data shards.
fn layout(len: usize) -> (usize, Vec<usize>) {
    let shards = len.div_ceil(SHARD).max(1);
    let size = len.div_ceil(shards).max(1);
    let blocks = shards.div_ceil(BLOCK);
    let (base, extra) = (shards / blocks, shards % blocks);
    (size, (0..blocks).map(|b| base + usize::from(b < extra)).collect())
}

/// The parity shards for a block of `data` shards at `percent` overhead: at least one when there is any.
pub fn parity_for(data: usize, percent: u8) -> usize {
    if percent == 0 {
        return 0;
    }
    (data * percent as usize).div_ceil(100).clamp(1, BLOCK_SHARDS - data)
}

/// What the device knows about a frame for its shards' headers.
#[derive(Debug, Clone, Copy)]
pub struct FrameInfo {
    pub frame: u32,
    pub flags: u8,
    pub captured: u64,
    pub encode_us: u32,
}

/// A frame's shards as messages, block by block, data before parity. Each is a plaintext datagram.
pub fn shard_frame(info: FrameInfo, frame: &[u8], fec_percent: u8) -> Vec<Vec<u8>> {
    let (size, blocks) = layout(frame.len());
    let mut out = Vec::new();
    let mut offset = 0;
    for (block, &data) in blocks.iter().enumerate() {
        let parity = parity_for(data, fec_percent);
        let mut shards: Vec<Vec<u8>> = (0..data)
            .map(|i| {
                let start = (offset + i * size).min(frame.len());
                let end = (start + size).min(frame.len());
                let mut shard = frame[start..end].to_vec();
                shard.resize(size, 0);
                shard
            })
            .collect();
        offset += data * size;
        if parity > 0 {
            shards.extend((0..parity).map(|_| vec![0u8; size]));
            coder(data, parity).encode(&mut shards).expect("shards of one size");
        }
        for (index, bytes) in shards.iter().enumerate() {
            let mut datagram = Vec::with_capacity(crate::wire::VIDEO_HEADER + size);
            Message::Video(Shard {
                frame: info.frame,
                block: block as u8,
                blocks: blocks.len() as u8,
                index: index as u8,
                data: data as u8,
                parity: parity as u8,
                flags: info.flags,
                frame_len: frame.len() as u32,
                captured: info.captured,
                encode_us: info.encode_us,
                bytes,
            })
            .encode(&mut datagram);
            out.push(datagram);
        }
    }
    out
}

struct Block {
    data: usize,
    parity: usize,
    size: usize,
    shards: Vec<Option<Vec<u8>>>,
    have: usize,
    /// The block's data once rebuilt.
    done: Option<Vec<u8>>,
}

/// One frame as its shards arrive.
pub struct Assembly {
    pub frame: u32,
    pub flags: u8,
    pub captured: u64,
    pub encode_us: u32,
    len: usize,
    blocks: Vec<Option<Block>>,
    /// When its first shard and its newest came, on this end's clock.
    pub first_at: u64,
    pub last_at: u64,
    /// How many times its missing shards were asked for, and when last.
    pub asked: u8,
    pub asked_at: u64,
    /// Shards that came, and ones that came after the frame was whole (parity it didn't need, or late answers).
    pub received: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Added {
    Partial,
    /// This shard made the frame whole.
    Complete,
    /// The frame was already whole, or the shard doesn't fit what came before.
    Ignored,
}

impl Assembly {
    pub fn new(first: &Shard, now: u64) -> Assembly {
        Assembly {
            frame: first.frame,
            flags: first.flags,
            captured: first.captured,
            encode_us: first.encode_us,
            len: first.frame_len as usize,
            blocks: (0..first.blocks).map(|_| None).collect(),
            first_at: now,
            last_at: now,
            asked: 0,
            asked_at: 0,
            received: 0,
        }
    }

    pub fn complete(&self) -> bool {
        self.blocks.iter().all(|b| b.as_ref().is_some_and(|b| b.done.is_some()))
    }

    pub fn add(&mut self, shard: &Shard, now: u64) -> Added {
        if shard.blocks as usize != self.blocks.len() || shard.frame_len as usize != self.len || self.complete() {
            return Added::Ignored;
        }
        self.last_at = now;
        self.received += 1;
        let (data, parity) = (shard.data as usize, shard.parity as usize);
        let block = self.blocks[shard.block as usize].get_or_insert_with(|| Block {
            data,
            parity,
            size: shard.bytes.len(),
            shards: vec![None; data + parity],
            have: 0,
            done: None,
        });
        let index = shard.index as usize;
        if block.done.is_some() || block.data != data || block.parity != parity || block.size != shard.bytes.len() || block.shards[index].is_some() {
            return Added::Ignored;
        }
        block.shards[index] = Some(shard.bytes.to_vec());
        block.have += 1;
        if block.have < block.data {
            return Added::Partial;
        }
        if block.shards[..block.data].iter().any(Option::is_none) {
            // Keep the decoder's cache of missing shard combinations local to this repair.
            ReedSolomon::new(block.data, block.parity)
                .expect("valid shard counts")
                .reconstruct_data(&mut block.shards)
                .expect("enough shards to rebuild");
        }
        let mut bytes = Vec::with_capacity(block.data * block.size);
        for shard in block.shards.drain(..block.data) {
            bytes.extend_from_slice(&shard.expect("rebuilt"));
        }
        block.shards.clear();
        block.done = Some(bytes);
        if self.complete() {
            Added::Complete
        } else {
            Added::Partial
        }
    }

    /// The shards still needed, to ask for again: a block's missing data shards, or a block nothing came of.
    pub fn missing(&self) -> Vec<Nack> {
        let mut out = Vec::new();
        for (index, block) in self.blocks.iter().enumerate() {
            match block {
                None => out.push(Nack { frame: self.frame, block: index as u8, all: true, missing: 0 }),
                Some(block) if block.done.is_none() => {
                    let missing = block.shards[..block.data].iter().enumerate().filter(|(_, s)| s.is_none()).fold(0u64, |bits, (i, _)| bits | 1 << i);
                    out.push(Nack { frame: self.frame, block: index as u8, all: false, missing });
                }
                Some(_) => {}
            }
        }
        out
    }

    /// The whole frame's bytes; only once complete.
    pub fn take(self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(self.len);
        for block in self.blocks {
            bytes.extend_from_slice(&block.and_then(|b| b.done).expect("complete"));
        }
        bytes.truncate(self.len);
        bytes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i * 31 % 251) as u8).collect()
    }

    fn shards_of(bytes: &[u8], fec: u8) -> Vec<Vec<u8>> {
        shard_frame(FrameInfo { frame: 9, flags: 1, captured: 77, encode_us: 5 }, bytes, fec)
    }

    fn assemble(datagrams: &[Vec<u8>], skip: impl Fn(usize) -> bool) -> (Assembly, bool) {
        let mut assembly: Option<Assembly> = None;
        let mut done = false;
        for (i, datagram) in datagrams.iter().enumerate() {
            if skip(i) {
                continue;
            }
            let Message::Video(shard) = Message::decode(datagram).unwrap() else { panic!("video") };
            let assembly = assembly.get_or_insert_with(|| Assembly::new(&shard, 0));
            done |= assembly.add(&shard, 1) == Added::Complete;
        }
        (assembly.unwrap(), done)
    }

    #[test]
    fn same_shape_reuses_the_parity_matrix() {
        let first = coder(48, 10);
        let second = coder(48, 10);
        assert!(Arc::ptr_eq(&first, &second));
    }

    #[test]
    fn layouts_spread_bytes_evenly() {
        assert_eq!(layout(10), (10, vec![1]));
        assert_eq!(layout(SHARD), (SHARD, vec![1]));
        assert_eq!(layout(SHARD + 1), ((SHARD + 1).div_ceil(2), vec![2]));
        let (size, blocks) = layout(SHARD * 100);
        assert_eq!(size, SHARD);
        assert_eq!(blocks, vec![34, 33, 33]);
    }

    #[test]
    fn a_frame_comes_back_whole() {
        for len in [1, 500, SHARD, SHARD * 3 + 7, SHARD * 130 + 1] {
            let bytes = frame(len);
            let (assembly, done) = assemble(&shards_of(&bytes, 20), |_| false);
            assert!(done, "{len}");
            assert_eq!(assembly.take(), bytes, "{len}");
        }
    }

    #[test]
    fn parity_rebuilds_lost_shards() {
        let bytes = frame(SHARD * 10);
        let datagrams = shards_of(&bytes, 20); // 10 data, 2 parity
        assert_eq!(datagrams.len(), 12);
        let (assembly, done) = assemble(&datagrams, |i| i == 0 || i == 5);
        assert!(done);
        assert_eq!(assembly.take(), bytes);
        let (assembly, done) = assemble(&datagrams, |i| i < 3);
        assert!(!done, "three lost, two parity");
        assert_eq!(assembly.missing(), vec![Nack { frame: 9, block: 0, all: false, missing: 0b111 }]);
    }

    #[test]
    fn a_block_nothing_came_of_is_asked_for_whole() {
        let bytes = frame(SHARD * 60); // two blocks of 30
        let datagrams = shards_of(&bytes, 0);
        let (assembly, done) = assemble(&datagrams, |i| i >= 30);
        assert!(!done);
        assert_eq!(assembly.missing(), vec![Nack { frame: 9, block: 1, all: true, missing: 0 }]);
    }

    #[test]
    fn duplicates_and_late_shards_change_nothing() {
        let bytes = frame(SHARD * 2);
        let datagrams = shards_of(&bytes, 50);
        let doubled: Vec<_> = datagrams.iter().flat_map(|d| [d.clone(), d.clone()]).collect();
        let (assembly, done) = assemble(&doubled, |_| false);
        assert!(done);
        assert_eq!(assembly.take(), bytes);
    }

    #[test]
    fn parity_is_at_least_one_and_fits_a_nack() {
        assert_eq!(parity_for(1, 20), 1);
        assert_eq!(parity_for(10, 20), 2);
        assert_eq!(parity_for(48, 50), 16);
        assert_eq!(parity_for(10, 0), 0);
    }
}
