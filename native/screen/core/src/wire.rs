//! What goes in one datagram, before it's sealed (`crypto.rs`) and after it's opened.
//!
//! Every datagram carries one message. The first byte says which; the rest is fixed-width big-endian fields. Video
//! goes as shards of a frame (`fec.rs`); everything else is small and fits one datagram.

use crate::input::InputEvent;

/// The most a sealed datagram takes, so it fits one packet on a tailnet (1280-byte MTU over IPv6) without fragmenting.
pub const DATAGRAM: usize = 1232;
/// A sealed datagram's header (`crypto::HEADER`) and tag, which the plaintext doesn't have.
pub const SEAL_OVERHEAD: usize = 12 + 16;
/// The fixed fields before a video shard's bytes.
pub const VIDEO_HEADER: usize = 1 + 4 + 1 + 1 + 1 + 1 + 1 + 1 + 4 + 8 + 4;
/// The most picture bytes one shard carries.
pub const SHARD: usize = DATAGRAM - SEAL_OVERHEAD - VIDEO_HEADER;

pub const FLAG_KEY: u8 = 1;

/// Kinds of message, by their first byte.
mod kind {
    pub const VIDEO: u8 = 1;
    pub const NACK: u8 = 2;
    pub const KEY_REQUEST: u8 = 3;
    pub const PING: u8 = 4;
    pub const PONG: u8 = 5;
    pub const INPUT: u8 = 6;
    pub const INPUT_ACK: u8 = 7;
    pub const STATS: u8 = 8;
    pub const CONFIG: u8 = 9;
    pub const HELLO: u8 = 10;
    pub const BYE: u8 = 11;
    pub const RESIZE: u8 = 12;
}

/// One shard of an encoded frame: data or parity, in one FEC block of the frame (`fec.rs`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shard<'a> {
    pub frame: u32,
    pub block: u8,
    pub blocks: u8,
    /// Its place in the block: data shards first, then parity.
    pub index: u8,
    pub data: u8,
    pub parity: u8,
    pub flags: u8,
    /// The frame's encoded length, which its last data shard is padded past.
    pub frame_len: u32,
    /// When the frame was captured, on the device's clock (`clock::now_us`).
    pub captured: u64,
    /// How long encoding it took, in microseconds.
    pub encode_us: u32,
    pub bytes: &'a [u8],
}

/// Shards a viewer lacks: in `block` of `frame`, those whose bit is set (bit 0 is the block's first shard). A block
/// the viewer has seen nothing of is asked for whole, as `all`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Nack {
    pub frame: u32,
    pub block: u8,
    pub all: bool,
    pub missing: u64,
}

/// What the viewer saw over the last window, so the device fits its bitrate to the route.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Stats {
    pub window_ms: u16,
    pub shards: u32,
    /// Shards that never came, even after FEC and NACK.
    pub lost: u32,
    /// Frames dropped because they came too late or broken.
    pub dropped: u16,
    pub bytes: u32,
    /// The median of how far behind its capture a frame was complete here, in microseconds.
    pub delay_us: u32,
}

/// What the device sends: its picture's size and the rate it encodes at.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Config {
    pub width: u16,
    pub height: u16,
    pub fps: u8,
    pub bitrate: u32,
    /// What encodes it: `codec::EncoderKind` as a byte.
    pub encoder: u8,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Message<'a> {
    Video(Shard<'a>),
    Nack(Vec<Nack>),
    /// The viewer needs a key frame: it lost one it can't recover.
    KeyRequest,
    Ping { id: u32, sent: u64 },
    /// The other side's answer: when it got the ping and when it sent this, on its own clock.
    Pong { id: u32, echo: u64, received: u64, sent: u64 },
    /// Input events numbered from `first`; sent again until acknowledged.
    Input { first: u32, events: Vec<InputEvent> },
    /// Every input event before `next` has been applied.
    InputAck { next: u32 },
    Stats(Stats),
    Config(Config),
    /// Sent to every address the other side might be at, until one answers: it opens both sides' firewalls.
    Hello { viewer: bool },
    Bye,
    /// The box the viewer draws the picture in, so the device encodes no more pixels than it shows.
    Resize { width: u16, height: u16 },
}

#[derive(Debug, PartialEq, Eq)]
pub struct Malformed;

struct Writer<'a>(&'a mut Vec<u8>);

impl Writer<'_> {
    fn u8(&mut self, value: u8) -> &mut Self {
        self.0.push(value);
        self
    }
    fn u16(&mut self, value: u16) -> &mut Self {
        self.0.extend_from_slice(&value.to_be_bytes());
        self
    }
    fn u32(&mut self, value: u32) -> &mut Self {
        self.0.extend_from_slice(&value.to_be_bytes());
        self
    }
    fn u64(&mut self, value: u64) -> &mut Self {
        self.0.extend_from_slice(&value.to_be_bytes());
        self
    }
}

pub(crate) struct Reader<'a>(pub(crate) &'a [u8]);

impl<'a> Reader<'a> {
    pub(crate) fn take(&mut self, count: usize) -> Result<&'a [u8], Malformed> {
        if self.0.len() < count {
            return Err(Malformed);
        }
        let (head, rest) = self.0.split_at(count);
        self.0 = rest;
        Ok(head)
    }
    pub(crate) fn u8(&mut self) -> Result<u8, Malformed> {
        Ok(self.take(1)?[0])
    }
    pub(crate) fn u16(&mut self) -> Result<u16, Malformed> {
        Ok(u16::from_be_bytes(self.take(2)?.try_into().unwrap()))
    }
    pub(crate) fn i16(&mut self) -> Result<i16, Malformed> {
        Ok(self.u16()? as i16)
    }
    pub(crate) fn u32(&mut self) -> Result<u32, Malformed> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().unwrap()))
    }
    pub(crate) fn u64(&mut self) -> Result<u64, Malformed> {
        Ok(u64::from_be_bytes(self.take(8)?.try_into().unwrap()))
    }
}

impl Message<'_> {
    /// Appends this message's bytes to `out`.
    pub fn encode(&self, out: &mut Vec<u8>) {
        let mut w = Writer(out);
        match self {
            Message::Video(s) => {
                w.u8(kind::VIDEO).u32(s.frame).u8(s.block).u8(s.blocks).u8(s.index).u8(s.data).u8(s.parity).u8(s.flags);
                w.u32(s.frame_len).u64(s.captured).u32(s.encode_us);
                w.0.extend_from_slice(s.bytes);
            }
            Message::Nack(entries) => {
                w.u8(kind::NACK).u8(entries.len() as u8);
                for n in entries {
                    w.u32(n.frame).u8(n.block).u8(n.all as u8).u64(n.missing);
                }
            }
            Message::KeyRequest => {
                w.u8(kind::KEY_REQUEST);
            }
            Message::Ping { id, sent } => {
                w.u8(kind::PING).u32(*id).u64(*sent);
            }
            Message::Pong { id, echo, received, sent } => {
                w.u8(kind::PONG).u32(*id).u64(*echo).u64(*received).u64(*sent);
            }
            Message::Input { first, events } => {
                w.u8(kind::INPUT).u32(*first).u8(events.len() as u8);
                for event in events {
                    event.encode(w.0);
                }
            }
            Message::InputAck { next } => {
                w.u8(kind::INPUT_ACK).u32(*next);
            }
            Message::Stats(s) => {
                w.u8(kind::STATS).u16(s.window_ms).u32(s.shards).u32(s.lost).u16(s.dropped).u32(s.bytes).u32(s.delay_us);
            }
            Message::Config(c) => {
                w.u8(kind::CONFIG).u16(c.width).u16(c.height).u8(c.fps).u32(c.bitrate).u8(c.encoder);
            }
            Message::Hello { viewer } => {
                w.u8(kind::HELLO).u8(*viewer as u8);
            }
            Message::Bye => {
                w.u8(kind::BYE);
            }
            Message::Resize { width, height } => {
                w.u8(kind::RESIZE).u16(*width).u16(*height);
            }
        }
    }

    pub fn decode(bytes: &[u8]) -> Result<Message<'_>, Malformed> {
        let mut r = Reader(bytes);
        let message = match r.u8()? {
            kind::VIDEO => {
                let shard = Shard {
                    frame: r.u32()?,
                    block: r.u8()?,
                    blocks: r.u8()?,
                    index: r.u8()?,
                    data: r.u8()?,
                    parity: r.u8()?,
                    flags: r.u8()?,
                    frame_len: r.u32()?,
                    captured: r.u64()?,
                    encode_us: r.u32()?,
                    bytes: r.0,
                };
                let shards = shard.data as usize + shard.parity as usize;
                if shard.data == 0 || shard.blocks == 0 || shard.block >= shard.blocks || shard.index as usize >= shards || shards > 64 {
                    return Err(Malformed);
                }
                return Ok(Message::Video(shard));
            }
            kind::NACK => {
                let count = r.u8()?;
                let mut entries = Vec::with_capacity(count as usize);
                for _ in 0..count {
                    entries.push(Nack { frame: r.u32()?, block: r.u8()?, all: r.u8()? != 0, missing: r.u64()? });
                }
                Message::Nack(entries)
            }
            kind::KEY_REQUEST => Message::KeyRequest,
            kind::PING => Message::Ping { id: r.u32()?, sent: r.u64()? },
            kind::PONG => Message::Pong { id: r.u32()?, echo: r.u64()?, received: r.u64()?, sent: r.u64()? },
            kind::INPUT => {
                let first = r.u32()?;
                let count = r.u8()?;
                let mut events = Vec::with_capacity(count as usize);
                for _ in 0..count {
                    events.push(InputEvent::decode(&mut r)?);
                }
                Message::Input { first, events }
            }
            kind::INPUT_ACK => Message::InputAck { next: r.u32()? },
            kind::STATS => Message::Stats(Stats {
                window_ms: r.u16()?,
                shards: r.u32()?,
                lost: r.u32()?,
                dropped: r.u16()?,
                bytes: r.u32()?,
                delay_us: r.u32()?,
            }),
            kind::CONFIG => Message::Config(Config { width: r.u16()?, height: r.u16()?, fps: r.u8()?, bitrate: r.u32()?, encoder: r.u8()? }),
            kind::HELLO => Message::Hello { viewer: r.u8()? != 0 },
            kind::BYE => Message::Bye,
            kind::RESIZE => Message::Resize { width: r.u16()?, height: r.u16()? },
            _ => return Err(Malformed),
        };
        if !r.0.is_empty() {
            return Err(Malformed);
        }
        Ok(message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::input::InputEvent;

    fn round_trip(message: Message) {
        let mut bytes = Vec::new();
        message.encode(&mut bytes);
        assert_eq!(Message::decode(&bytes).unwrap(), message);
    }

    #[test]
    fn every_message_round_trips() {
        round_trip(Message::Video(Shard {
            frame: 7,
            block: 1,
            blocks: 2,
            index: 3,
            data: 4,
            parity: 1,
            flags: FLAG_KEY,
            frame_len: 9000,
            captured: 123456789,
            encode_us: 1900,
            bytes: &[1, 2, 3],
        }));
        round_trip(Message::Nack(vec![Nack { frame: 1, block: 0, all: false, missing: 0b101 }, Nack { frame: 2, block: 1, all: true, missing: 0 }]));
        round_trip(Message::KeyRequest);
        round_trip(Message::Ping { id: 1, sent: 2 });
        round_trip(Message::Pong { id: 1, echo: 2, received: 3, sent: 4 });
        round_trip(Message::Input {
            first: 10,
            events: vec![InputEvent::Move { x: 1, y: 65535 }, InputEvent::Key { usage: 0x28, down: true }, InputEvent::Text("hé".into())],
        });
        round_trip(Message::InputAck { next: 11 });
        round_trip(Message::Stats(Stats { window_ms: 250, shards: 100, lost: 1, dropped: 0, bytes: 99_000, delay_us: 9_000 }));
        round_trip(Message::Config(Config { width: 2560, height: 1080, fps: 60, bitrate: 12_000_000, encoder: 2 }));
        round_trip(Message::Hello { viewer: true });
        round_trip(Message::Bye);
        round_trip(Message::Resize { width: 1280, height: 540 });
    }

    #[test]
    fn a_shard_fits_one_datagram() {
        assert_eq!(SEAL_OVERHEAD + VIDEO_HEADER + SHARD, DATAGRAM);
    }

    #[test]
    fn junk_is_refused() {
        assert!(Message::decode(&[]).is_err());
        assert!(Message::decode(&[99]).is_err());
        assert!(Message::decode(&[kind::PING, 0, 0]).is_err());
        let mut bytes = Vec::new();
        Message::Bye.encode(&mut bytes);
        bytes.push(0);
        assert!(Message::decode(&bytes).is_err(), "trailing bytes");
    }
}
