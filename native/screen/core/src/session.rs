//! Both ends of a view as state machines with no sockets or threads: messages and the time go in, messages to send
//! and frames to show come out. `net.rs` drives them over UDP; the tests here drive them over a lossy stand-in.
//!
//! The rules that keep latency low:
//! - A frame is shown the moment it's whole, and never waits behind an older one longer than a deadline a little past
//!   the round trip. A frame that misses it is dropped, the viewer shows nothing newer until a key frame, and asks for
//!   one. Nothing queues.
//! - Loss is first repaired with parity, then by asking once or twice for the missing shards, only if a round trip
//!   still fits the deadline.
//! - The device encodes a key frame only when a viewer asks, never on a timer.

use std::collections::{BTreeMap, VecDeque};

use crate::fec::{self, Added, Assembly, FrameInfo};
use crate::input::InputEvent;
use crate::wire::{Config, Message, Nack, Stats, FLAG_KEY};

const MS: u64 = 1_000;
/// A frame still incomplete this long after its first shard is dropped, however its shards trickle in.
const MAX_AGE: u64 = 300 * MS;

/// A frame the viewer can decode, with when each stage ended on the viewer's clock.
#[derive(Debug, Clone)]
pub struct Frame {
    pub id: u32,
    pub key: bool,
    pub bytes: Vec<u8>,
    /// When the device captured it, moved onto the viewer's clock; none until the clocks are compared.
    pub captured: Option<u64>,
    pub encode_us: u32,
    pub first_at: u64,
    pub complete_at: u64,
}

/// The round trip and the other end's clock, from pings.
#[derive(Debug, Default, Clone)]
pub struct Clock {
    /// The last few samples: round trip and offset (their clock minus ours), in microseconds.
    samples: VecDeque<(u64, i64)>,
    pub rtt: Option<u64>,
    pub offset: Option<i64>,
}

impl Clock {
    fn sample(&mut self, sent: u64, received: u64, their_received: u64, their_sent: u64) {
        let held = their_sent.saturating_sub(their_received);
        let rtt = received.saturating_sub(sent).saturating_sub(held);
        let offset = ((their_received as i64 - sent as i64) + (their_sent as i64 - received as i64)) / 2;
        self.samples.push_back((rtt, offset));
        if self.samples.len() > 16 {
            self.samples.pop_front();
        }
        // The offset from the quickest round trip is the least skewed by queueing; the round trip is a smoothed median.
        let best = self.samples.iter().min_by_key(|(rtt, _)| *rtt).unwrap();
        self.offset = Some(best.1);
        let mut rtts: Vec<u64> = self.samples.iter().map(|(rtt, _)| *rtt).collect();
        rtts.sort_unstable();
        self.rtt = Some(rtts[rtts.len() / 2]);
    }

    fn rtt_or(&self, default: u64) -> u64 {
        self.rtt.unwrap_or(default)
    }
}

/// How the device's bitrate follows the route: down quickly on loss or a growing delay, up slowly when it's clear.
#[derive(Debug, Clone)]
pub struct Rate {
    pub bitrate: u32,
    pub floor: u32,
    pub ceiling: u32,
    /// The least delay seen lately: what the route takes with nothing queued.
    base_delay: Option<(u32, u64)>,
    clear_since: Option<u64>,
}

impl Rate {
    pub fn new(start: u32, floor: u32, ceiling: u32) -> Rate {
        Rate { bitrate: start.clamp(floor, ceiling), floor, ceiling, base_delay: None, clear_since: None }
    }

    /// The bitrate after a viewer's stats; changed only when it should be.
    fn observe(&mut self, stats: &Stats, now: u64) -> Option<u32> {
        let before = self.bitrate;
        let loss = if stats.shards == 0 { 0.0 } else { stats.lost as f64 / (stats.shards + stats.lost) as f64 };
        if stats.delay_us > 0 {
            match self.base_delay {
                Some((base, at)) if stats.delay_us >= base && now.saturating_sub(at) < 10_000 * MS => {}
                _ => self.base_delay = Some((stats.delay_us, now)),
            }
        }
        let queued = self.base_delay.is_some_and(|(base, _)| stats.delay_us > base + 40 * MS as u32);
        let scale = |rate: u32, by: f64| ((rate as f64 * by) as u32).clamp(self.floor, self.ceiling);
        if loss > 0.05 || queued {
            self.bitrate = scale(self.bitrate, 0.7);
            self.clear_since = None;
        } else if loss > 0.01 || stats.dropped > 0 {
            self.bitrate = scale(self.bitrate, 0.9);
            self.clear_since = None;
        } else {
            let since = *self.clear_since.get_or_insert(now);
            if now - since >= 2_000 * MS {
                self.bitrate = scale(self.bitrate, 1.1);
                self.clear_since = Some(now);
            }
        }
        (self.bitrate != before).then_some(self.bitrate)
    }
}

/// What the device must do after a viewer's message.
#[derive(Debug, PartialEq)]
pub enum DeviceEvent {
    /// Encode the next frame as a key frame.
    KeyFrame,
    /// Apply these input events, in order.
    Input(Vec<InputEvent>),
    /// The viewer draws the picture in this box now.
    Resize { width: u16, height: u16 },
    /// Encode at this bitrate from now.
    Bitrate(u32),
    /// The viewer left.
    Left,
}

struct Sent {
    frame: u32,
    at: u64,
    /// Each shard's block and place in it, with its datagram.
    shards: Vec<(u8, u8, u8, Vec<u8>)>,
    resent: u8,
}

/// The device's end of one view.
pub struct DeviceSession {
    pub fec_percent: u8,
    next_frame: u32,
    history: VecDeque<Sent>,
    pub clock: Clock,
    pub rate: Rate,
    pub config: Config,
    next_input: u32,
    last_key_at: Option<u64>,
    key_asked: bool,
    last_heard: u64,
    next_ping: u64,
    ping_id: u32,
    pings: VecDeque<(u32, u64)>,
}

/// How long a frame's shards are kept for a viewer to ask again.
const HISTORY_MS: u64 = 500;

impl DeviceSession {
    pub fn new(config: Config, rate: Rate, now: u64) -> DeviceSession {
        DeviceSession {
            fec_percent: 20,
            next_frame: 0,
            history: VecDeque::new(),
            clock: Clock::default(),
            rate,
            config,
            next_input: 0,
            last_key_at: None,
            key_asked: false,
            last_heard: now,
            next_ping: now,
            ping_id: 0,
            pings: VecDeque::new(),
        }
    }

    /// Whether the next frame should be a key frame: the first, or one a viewer asked for.
    pub fn wants_key(&self) -> bool {
        self.next_frame == 0 || self.key_asked
    }

    /// An encoded frame's datagrams, to send paced.
    pub fn frame(&mut self, bytes: &[u8], key: bool, captured: u64, encode_us: u32, now: u64) -> Vec<Vec<u8>> {
        let frame = self.next_frame;
        self.next_frame = self.next_frame.wrapping_add(1);
        if key {
            self.last_key_at = Some(now);
            self.key_asked = false;
        }
        let datagrams = fec::shard_frame(FrameInfo { frame, flags: if key { FLAG_KEY } else { 0 }, captured, encode_us }, bytes, self.fec_percent);
        let shards = datagrams
            .iter()
            .map(|d| match Message::decode(d) {
                Ok(Message::Video(s)) => (s.block, s.index, s.data, d.clone()),
                _ => unreachable!("our own shard"),
            })
            .collect();
        self.history.push_back(Sent { frame, at: now, shards, resent: 0 });
        while self.history.front().is_some_and(|s| now.saturating_sub(s.at) > HISTORY_MS * MS) || self.history.len() > 120 {
            self.history.pop_front();
        }
        datagrams
    }

    /// A viewer's message: datagrams to send at once (answers, shards asked for again), and what the device must do.
    pub fn receive(&mut self, message: Message, now: u64) -> (Vec<Vec<u8>>, Vec<DeviceEvent>) {
        self.last_heard = now;
        let mut out = Vec::new();
        let mut events = Vec::new();
        match message {
            Message::Nack(entries) => out.extend(self.resend(&entries)),
            Message::KeyRequest => {
                // A key frame sent within the last round trip is already on its way; another would only cost bits.
                let recent = self.last_key_at.is_some_and(|at| now.saturating_sub(at) < self.clock.rtt_or(20 * MS) + 10 * MS);
                if !recent && !self.key_asked {
                    self.key_asked = true;
                    events.push(DeviceEvent::KeyFrame);
                }
            }
            Message::Ping { id, sent } => out.push(encode(&Message::Pong { id, echo: sent, received: now, sent: now })),
            Message::Pong { id, echo, received, sent } => {
                if let Some(index) = self.pings.iter().position(|(p, _)| *p == id) {
                    self.pings.drain(..=index);
                    self.clock.sample(echo, now, received, sent);
                }
            }
            Message::Input { first, events: batch } => {
                // Events come again until acknowledged: apply each once, in order, and only those right after the last.
                if first <= self.next_input {
                    let skip = (self.next_input - first) as usize;
                    let fresh: Vec<_> = batch.into_iter().skip(skip).collect();
                    if !fresh.is_empty() {
                        self.next_input += fresh.len() as u32;
                        events.push(DeviceEvent::Input(fresh));
                    }
                }
                out.push(encode(&Message::InputAck { next: self.next_input }));
            }
            Message::Stats(stats) => {
                if let Some(bitrate) = self.rate.observe(&stats, now) {
                    events.push(DeviceEvent::Bitrate(bitrate));
                }
            }
            Message::Resize { width, height } => events.push(DeviceEvent::Resize { width, height }),
            Message::Hello { viewer: true } => out.push(encode(&Message::Config(self.config))),
            Message::Bye => events.push(DeviceEvent::Left),
            _ => {}
        }
        (out, events)
    }

    fn resend(&mut self, entries: &[Nack]) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        for nack in entries {
            let Some(sent) = self.history.iter_mut().find(|s| s.frame == nack.frame) else { continue };
            if sent.resent >= 8 {
                continue;
            }
            sent.resent += 1;
            let whole = nack.all && nack.block == u8::MAX;
            for (block, index, data, datagram) in &sent.shards {
                let wanted = whole || (*block == nack.block && *index < *data && (nack.all || nack.missing & (1 << index) != 0));
                if wanted {
                    out.push(datagram.clone());
                }
            }
        }
        out
    }

    /// Datagrams due now: pings for the round trip, and the config now and then in case it was lost.
    pub fn tick(&mut self, now: u64) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        if now >= self.next_ping {
            self.ping_id = self.ping_id.wrapping_add(1);
            self.pings.push_back((self.ping_id, now));
            if self.pings.len() > 8 {
                self.pings.pop_front();
            }
            out.push(encode(&Message::Ping { id: self.ping_id, sent: now }));
            out.push(encode(&Message::Config(self.config)));
            self.next_ping = now + 500 * MS;
        }
        out
    }

    /// Whether the viewer has been silent too long to still be there.
    pub fn gone(&self, now: u64) -> bool {
        now.saturating_sub(self.last_heard) > 5_000 * MS
    }

    pub fn key_recently(&self, now: u64, within: u64) -> bool {
        self.last_key_at.is_some_and(|at| now.saturating_sub(at) < within)
    }
}

/// What the viewer has seen since it last told the device.
#[derive(Debug, Default)]
struct Window {
    since: u64,
    shards: u32,
    lost: u32,
    dropped: u16,
    bytes: u32,
    delays: Vec<u32>,
}

/// The viewer's end of one view.
pub struct ViewerSession {
    frames: BTreeMap<u32, Assembly>,
    /// The next frame to show; older ones that come are too late.
    next: u32,
    /// The newest frame any shard came of, and when.
    newest: Option<(u32, u64)>,
    /// Frames nothing came of that were asked for whole: how often and when last.
    whole: BTreeMap<u32, (u8, u64)>,
    /// A frame was dropped: show nothing until a key frame.
    pub broken: bool,
    started: bool,
    key_asked_at: Option<u64>,
    pub clock: Clock,
    pub config: Option<Config>,
    window: Window,
    next_ping: u64,
    ping_id: u32,
    pings: VecDeque<(u32, u64)>,
    input: VecDeque<InputEvent>,
    input_first: u32,
    input_sent_at: u64,
    last_heard: u64,
    /// Frames dropped and shown since the view began.
    pub dropped: u64,
    pub shown: u64,
}

impl ViewerSession {
    pub fn new(now: u64) -> ViewerSession {
        ViewerSession {
            frames: BTreeMap::new(),
            next: 0,
            newest: None,
            whole: BTreeMap::new(),
            broken: false,
            started: false,
            key_asked_at: None,
            clock: Clock::default(),
            config: None,
            window: Window { since: now, ..Window::default() },
            next_ping: now,
            ping_id: 0,
            pings: VecDeque::new(),
            input: VecDeque::new(),
            input_first: 0,
            input_sent_at: 0,
            last_heard: now,
            dropped: 0,
            shown: 0,
        }
    }

    fn rtt(&self) -> u64 {
        self.clock.rtt_or(20 * MS)
    }

    /// How long a frame may wait once its shards stop coming before it's dropped: two round trips and a little, so one
    /// ask can be answered, within bounds that keep a lossy route from holding the picture.
    fn deadline(&self) -> u64 {
        (self.rtt() * 2 + 6 * MS).clamp(10 * MS, 80 * MS)
    }

    /// A device's message: datagrams to send back, and frames to show in order.
    pub fn receive(&mut self, message: Message, now: u64) -> (Vec<Vec<u8>>, Vec<Frame>) {
        self.last_heard = now;
        let mut out = Vec::new();
        match message {
            Message::Video(shard) => {
                self.window.shards += 1;
                self.window.bytes += shard.bytes.len() as u32;
                if !self.started {
                    // The first frame seen starts the view; a key frame is asked for if it isn't one.
                    self.started = true;
                    self.next = shard.frame;
                    if shard.flags & FLAG_KEY == 0 {
                        self.broken = true;
                    }
                }
                if wrapping_lt(shard.frame, self.next) {
                    return (out, Vec::new());
                }
                if self.newest.is_none_or(|(newest, _)| wrapping_lt(newest, shard.frame)) {
                    self.newest = Some((shard.frame, now));
                }
                self.whole.remove(&shard.frame);
                let assembly = self.frames.entry(shard.frame).or_insert_with(|| Assembly::new(&shard, now));
                if assembly.add(&shard, now) == Added::Complete && shard.flags & FLAG_KEY != 0 {
                    // A whole key frame supersedes everything older.
                    let older: Vec<u32> = self.frames.keys().copied().filter(|f| wrapping_lt(*f, shard.frame)).collect();
                    for frame in older {
                        self.frames.remove(&frame);
                        self.drop_frame();
                    }
                    self.whole.retain(|frame, _| !wrapping_lt(*frame, shard.frame));
                    self.next = shard.frame;
                    self.broken = false;
                }
            }
            Message::Ping { id, sent } => out.push(encode(&Message::Pong { id, echo: sent, received: now, sent: now })),
            Message::Pong { id, echo, received, sent } => {
                if let Some(index) = self.pings.iter().position(|(p, _)| *p == id) {
                    self.pings.drain(..=index);
                    self.clock.sample(echo, now, received, sent);
                }
            }
            Message::InputAck { next } => {
                let acked = next.wrapping_sub(self.input_first) as usize;
                if acked <= self.input.len() {
                    self.input.drain(..acked);
                    self.input_first = next;
                }
            }
            Message::Config(config) => self.config = Some(config),
            _ => {}
        }
        let mut shown = Vec::new();
        self.deliver(now, &mut out, &mut shown);
        (out, shown)
    }

    fn drop_frame(&mut self) {
        self.dropped += 1;
        self.window.dropped = self.window.dropped.saturating_add(1);
    }

    /// Shows what's whole in order, drops what missed its deadline, and asks for what's missing while it still can come.
    fn deliver(&mut self, now: u64, out: &mut Vec<Vec<u8>>, shown: &mut Vec<Frame>) {
        loop {
            match self.frames.get(&self.next) {
                Some(assembly) if assembly.complete() => {
                    let assembly = self.frames.remove(&self.next).unwrap();
                    let key = assembly.flags & FLAG_KEY != 0;
                    if key {
                        self.broken = false;
                    }
                    self.next = self.next.wrapping_add(1);
                    if self.broken {
                        self.drop_frame();
                        continue;
                    }
                    self.shown += 1;
                    let captured = self.clock.offset.map(|offset| (assembly.captured as i64 - offset).max(0) as u64);
                    if let Some(captured) = captured {
                        self.window.delays.push(now.saturating_sub(captured).min(u32::MAX as u64) as u32);
                    }
                    shown.push(Frame {
                        id: assembly.frame,
                        key,
                        captured,
                        encode_us: assembly.encode_us,
                        first_at: assembly.first_at,
                        complete_at: now,
                        bytes: assembly.take(),
                    });
                }
                waiting => {
                    // The next frame isn't whole. Drop it once its shards stopped coming for longer than the deadline (a
                    // big key frame takes a while to arrive, and that's no reason to drop it), or it's far too old.
                    let Some((newest, newest_at)) = self.newest else { return };
                    if waiting.is_none() && !wrapping_lt(self.next, newest) {
                        break;
                    }
                    let quiet = now.saturating_sub(waiting.map_or(newest_at, |a| a.last_at));
                    let age = now.saturating_sub(waiting.map_or(newest_at, |a| a.first_at));
                    if quiet < self.deadline() && age < MAX_AGE {
                        break;
                    }
                    self.frames.remove(&self.next);
                    self.whole.remove(&self.next);
                    self.next = self.next.wrapping_add(1);
                    self.window.lost += 1;
                    self.drop_frame();
                    self.broken = true;
                }
            }
        }
        if self.broken {
            let due = self.key_asked_at.is_none_or(|at| now.saturating_sub(at) > self.rtt() + 15 * MS);
            if due {
                self.key_asked_at = Some(now);
                out.push(encode(&Message::KeyRequest));
            }
        }
        out.extend(self.nacks(now));
    }

    /// Asks again for the shards of frames that stopped arriving, if an answer can still beat the deadline.
    fn nacks(&mut self, now: u64) -> Vec<Vec<u8>> {
        let Some((newest, newest_at)) = self.newest else { return Vec::new() };
        let rtt = self.rtt();
        let deadline = self.deadline();
        let mut entries = Vec::new();
        // Every frame from the next to the newest: a stalled one's missing shards, or one nothing came of, whole.
        let quiet = 3 * MS;
        let mut frame = self.next;
        while !wrapping_lt(newest, frame) && entries.len() < 32 {
            match self.frames.get_mut(&frame) {
                Some(assembly) if !assembly.complete() => {
                    let stalled = now.saturating_sub(assembly.last_at) >= quiet;
                    let again = assembly.asked == 0 || now.saturating_sub(assembly.asked_at) > rtt + 2 * MS;
                    let in_time = now.saturating_sub(assembly.last_at) + rtt < deadline;
                    if stalled && again && in_time && assembly.asked < 3 {
                        assembly.asked += 1;
                        assembly.asked_at = now;
                        entries.extend(assembly.missing());
                    }
                }
                None if now.saturating_sub(newest_at) >= quiet => {
                    let (asked, at) = self.whole.entry(frame).or_insert((0, 0));
                    let again = *asked == 0 || now.saturating_sub(*at) > rtt + 2 * MS;
                    if again && *asked < 3 && now.saturating_sub(newest_at) + rtt < deadline {
                        *asked += 1;
                        *at = now;
                        entries.push(Nack { frame, block: u8::MAX, all: true, missing: 0 });
                    }
                }
                _ => {}
            }
            frame = frame.wrapping_add(1);
        }
        if entries.is_empty() {
            return Vec::new();
        }
        entries.chunks(40).map(|chunk| encode(&Message::Nack(chunk.to_vec()))).collect()
    }

    /// Datagrams and frames due now: drops past their deadline, asks, pings, stats and input sent again.
    pub fn tick(&mut self, now: u64) -> (Vec<Vec<u8>>, Vec<Frame>) {
        let mut out = Vec::new();
        let mut shown = Vec::new();
        self.deliver(now, &mut out, &mut shown);
        if now >= self.next_ping {
            self.ping_id = self.ping_id.wrapping_add(1);
            self.pings.push_back((self.ping_id, now));
            if self.pings.len() > 8 {
                self.pings.pop_front();
            }
            out.push(encode(&Message::Ping { id: self.ping_id, sent: now }));
            // Quickly at first, for the clocks; then twice a second.
            self.next_ping = now + if self.ping_id < 8 { 30 * MS } else { 500 * MS };
            if self.config.is_none() {
                out.push(encode(&Message::Hello { viewer: true }));
            }
        }
        if now.saturating_sub(self.window.since) >= 250 * MS {
            out.push(encode(&Message::Stats(self.stats(now))));
        }
        if !self.input.is_empty() && now.saturating_sub(self.input_sent_at) > (self.rtt() * 3 / 2).max(8 * MS) {
            out.extend(self.input_datagram(now));
        }
        (out, shown)
    }

    fn stats(&mut self, now: u64) -> Stats {
        let mut window = std::mem::replace(&mut self.window, Window { since: now, ..Window::default() });
        window.delays.sort_unstable();
        Stats {
            window_ms: (now.saturating_sub(window.since) / MS).min(u16::MAX as u64) as u16,
            shards: window.shards,
            lost: window.lost,
            dropped: window.dropped,
            bytes: window.bytes,
            delay_us: window.delays.get(window.delays.len() / 2).copied().unwrap_or(0),
        }
    }

    /// Input to send: the datagram carrying it and whatever is still unacknowledged.
    pub fn input(&mut self, events: impl IntoIterator<Item = InputEvent>, now: u64) -> Vec<Vec<u8>> {
        self.input.extend(events);
        // A queue this long means the device stopped answering; the oldest go.
        while self.input.len() > 512 {
            self.input.pop_front();
            self.input_first = self.input_first.wrapping_add(1);
        }
        self.input_datagram(now)
    }

    fn input_datagram(&mut self, now: u64) -> Vec<Vec<u8>> {
        self.input_sent_at = now;
        let room = crate::wire::DATAGRAM - crate::wire::SEAL_OVERHEAD - 6;
        let mut out = Vec::new();
        let mut first = self.input_first;
        let mut batch: Vec<InputEvent> = Vec::new();
        let mut size = 0;
        for event in &self.input {
            let mut bytes = Vec::new();
            event.encode(&mut bytes);
            if batch.len() == 255 || size + bytes.len() > room {
                let count = batch.len() as u32;
                out.push(encode(&Message::Input { first, events: std::mem::take(&mut batch) }));
                first = first.wrapping_add(count);
                size = 0;
            }
            size += bytes.len();
            batch.push(event.clone());
        }
        if !batch.is_empty() {
            out.push(encode(&Message::Input { first, events: batch }));
        }
        out
    }

    pub fn gone(&self, now: u64) -> bool {
        now.saturating_sub(self.last_heard) > 5_000 * MS
    }

    /// When `tick` next has something to do, at the latest: frames in flight need a look every millisecond.
    pub fn next_tick(&self, now: u64) -> u64 {
        if self.frames.is_empty() {
            (now + 20 * MS).min(self.next_ping)
        } else {
            now + MS
        }
    }
}

/// `a` comes before `b`, with frame numbers that wrap.
fn wrapping_lt(a: u32, b: u32) -> bool {
    a != b && b.wrapping_sub(a) < u32::MAX / 2
}

pub fn encode(message: &Message) -> Vec<u8> {
    let mut out = Vec::new();
    message.encode(&mut out);
    out
}

#[cfg(test)]
mod tests;
