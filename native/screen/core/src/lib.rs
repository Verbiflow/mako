//! Another device's screen, live.
//!
//! The device captures its screen on the GPU and encodes it there (`platform`), cuts each frame into sealed
//! datagrams with parity (`fec`, `crypto`) and sends them paced over UDP (`net`). The viewer puts frames back
//! together, drops what comes too late rather than queueing it (`session`), and decodes them in hardware. The
//! viewer's pointer and keys go back the same way and the device replays them as its own input (`input`).

pub mod clock;
pub mod crypto;
pub mod fec;
pub mod glass;
pub mod h264;
pub mod input;
pub mod net;
pub mod pipeline;
pub mod platform;
pub mod session;
pub mod stats;
pub mod wire;
