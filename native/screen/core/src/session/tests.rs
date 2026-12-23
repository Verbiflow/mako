//! Both ends over a stand-in route that delays, reorders and loses datagrams, on a simulated clock.

use super::*;
use crate::wire::Config;

/// A small deterministic random source, so a failing run fails the same way again.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn chance(&mut self, p: f64) -> bool {
        (self.next() % 1_000_000) as f64 / 1_000_000.0 < p
    }
}

/// One direction of the route: each datagram arrives after `delay` plus up to `jitter`, unless lost.
struct Route {
    delay: u64,
    jitter: u64,
    loss: f64,
    queue: Vec<(u64, Vec<u8>)>,
}

impl Route {
    fn new(delay_ms: u64, jitter_ms: u64, loss: f64) -> Route {
        Route { delay: delay_ms * MS, jitter: jitter_ms * MS, loss, queue: Vec::new() }
    }
    fn send(&mut self, rng: &mut Rng, now: u64, datagrams: Vec<Vec<u8>>) {
        for datagram in datagrams {
            if rng.chance(self.loss) {
                continue;
            }
            let jitter = if self.jitter == 0 { 0 } else { rng.next() % self.jitter };
            self.queue.push((now + self.delay + jitter, datagram));
        }
    }
    fn due(&mut self, now: u64) -> Vec<Vec<u8>> {
        let mut due = Vec::new();
        self.queue.retain(|(at, datagram)| {
            if *at <= now {
                due.push(datagram.clone());
                false
            } else {
                true
            }
        });
        due
    }
}

struct Run {
    shown: Vec<Frame>,
    sent_frames: u32,
    keys_encoded: u32,
    inputs: Vec<InputEvent>,
    viewer: ViewerSession,
}

fn frame_bytes(id: u32, key: bool) -> Vec<u8> {
    let len = if key { 90_000 } else { 2_000 + (id as usize * 7919) % 18_000 };
    (0..len).map(|i| (i as u32 ^ id) as u8).collect()
}

/// Runs a view for `seconds`: 60 frames a second, a key frame whenever the device is asked, and `typed` input events.
fn run(seconds: u64, delay_ms: u64, jitter_ms: u64, loss: f64, typed: u32) -> Run {
    let mut rng = Rng(0x9E3779B97F4A7C15);
    let config = Config { width: 1920, height: 1080, fps: 60, bitrate: 8_000_000, encoder: 0 };
    let mut device = DeviceSession::new(config, Rate::new(8_000_000, 1_000_000, 20_000_000), 0);
    let mut viewer = ViewerSession::new(0);
    let mut down = Route::new(delay_ms, jitter_ms, loss);
    let mut up = Route::new(delay_ms, jitter_ms, loss);
    let (mut shown, mut inputs) = (Vec::new(), Vec::new());
    let (mut sent_frames, mut keys_encoded, mut typed_so_far) = (0, 0, 0);
    let mut next_frame = 0;
    for now in (0..seconds * 1_000 * MS).step_by(500) {
        if now >= next_frame {
            let key = device.wants_key();
            keys_encoded += key as u32;
            let bytes = frame_bytes(sent_frames, key);
            let datagrams = device.frame(&bytes, key, now, 1_000, now);
            down.send(&mut rng, now, datagrams);
            sent_frames += 1;
            next_frame += 16_667;
        }
        if typed_so_far < typed && now % (20 * MS) == 0 {
            let datagrams = viewer.input([InputEvent::Key { usage: typed_so_far as u16, down: true }], now);
            up.send(&mut rng, now, datagrams);
            typed_so_far += 1;
        }
        let device_out = device.tick(now);
        down.send(&mut rng, now, device_out);
        for datagram in up.due(now) {
            let (out, events) = device.receive(Message::decode(&datagram).unwrap(), now);
            down.send(&mut rng, now, out);
            for event in events {
                if let DeviceEvent::Input(batch) = event {
                    inputs.extend(batch);
                }
            }
        }
        for datagram in down.due(now) {
            let (out, frames) = viewer.receive(Message::decode(&datagram).unwrap(), now);
            up.send(&mut rng, now, out);
            shown.extend(frames);
        }
        let (out, frames) = viewer.tick(now);
        up.send(&mut rng, now, out);
        shown.extend(frames);
    }
    Run { shown, sent_frames, keys_encoded, inputs, viewer }
}

fn assert_in_order(shown: &[Frame]) {
    for pair in shown.windows(2) {
        assert!(wrapping_lt(pair[0].id, pair[1].id), "frame {} shown after {}", pair[1].id, pair[0].id);
    }
}

#[test]
fn a_clear_route_shows_every_frame_once_and_in_order() {
    let run = run(3, 5, 0, 0.0, 0);
    assert_eq!(run.keys_encoded, 1, "only the first frame is a key frame");
    // Frames still in flight at the end are the only ones missing.
    assert!(run.shown.len() as u32 >= run.sent_frames - 2, "{} of {}", run.shown.len(), run.sent_frames);
    assert_in_order(&run.shown);
    for frame in &run.shown {
        assert_eq!(frame.bytes, frame_bytes(frame.id, frame.key), "frame {} intact", frame.id);
    }
    assert_eq!(run.viewer.dropped, 0);
}

#[test]
fn the_clocks_agree_once_pinged() {
    let run = run(1, 5, 0, 0.0, 0);
    let late = run.shown.last().unwrap();
    // Captured "now" on the device, shown 5 ms later after crossing the route.
    let behind = late.complete_at - late.captured.expect("clocks compared");
    assert!((4_000..12_000).contains(&behind), "{behind} µs");
    assert!(run.viewer.clock.rtt.unwrap().abs_diff(10 * MS) < 2 * MS);
}

#[test]
fn light_loss_is_repaired_without_dropping_frames() {
    let run = run(5, 5, 2, 0.01, 0);
    assert_in_order(&run.shown);
    let shown = run.shown.len() as f64 / run.sent_frames as f64;
    assert!(shown > 0.97, "{:.3} shown", shown);
    for frame in &run.shown {
        assert_eq!(frame.bytes, frame_bytes(frame.id, frame.key));
    }
}

#[test]
fn eight_percent_loss_is_still_repaired_in_time() {
    let run = run(5, 10, 4, 0.08, 0);
    assert_in_order(&run.shown);
    let shown = run.shown.len() as f64 / run.sent_frames as f64;
    assert!(shown > 0.95, "{:.3} shown", shown);
}

#[test]
fn heavy_loss_drops_frames_and_recovers_with_key_frames() {
    let run = run(5, 10, 4, 0.25, 0);
    assert_in_order(&run.shown);
    assert!(run.viewer.dropped > 0);
    assert!(run.keys_encoded > 1, "a key frame was asked for");
    assert!(run.shown.len() as f64 / run.sent_frames as f64 > 0.3, "{} of {}", run.shown.len(), run.sent_frames);
    // After a drop, the next frame shown is a key frame: nothing is drawn from a broken reference.
    let ids: Vec<u32> = run.shown.iter().map(|f| f.id).collect();
    for (i, pair) in ids.windows(2).enumerate() {
        if pair[1] != pair[0] + 1 {
            assert!(run.shown[i + 1].key, "frame {} follows a gap but isn't a key frame", pair[1]);
        }
    }
    for frame in &run.shown {
        assert_eq!(frame.bytes, frame_bytes(frame.id, frame.key));
    }
}

#[test]
fn input_arrives_once_and_in_order_through_loss() {
    let run = run(4, 5, 3, 0.2, 100);
    let usages: Vec<u16> = run
        .inputs
        .iter()
        .map(|e| match e {
            InputEvent::Key { usage, .. } => *usage,
            _ => unreachable!(),
        })
        .collect();
    assert_eq!(usages, (0..100).collect::<Vec<_>>());
}

#[test]
fn the_bitrate_backs_off_on_loss_and_climbs_when_clear() {
    let mut rate = Rate::new(10_000_000, 1_000_000, 20_000_000);
    let lossy = Stats { window_ms: 250, shards: 90, lost: 10, dropped: 2, bytes: 0, delay_us: 10_000 };
    assert_eq!(rate.observe(&lossy, 0), Some(7_000_000));
    let clear = Stats { lost: 0, dropped: 0, ..lossy };
    assert_eq!(rate.observe(&clear, 250 * MS), None);
    assert_eq!(rate.observe(&clear, 2_300 * MS), Some(7_700_000));
    let queued = Stats { delay_us: 80_000, ..clear };
    assert_eq!(rate.observe(&queued, 2_550 * MS), Some(5_390_000));
}

#[test]
fn a_key_request_while_one_is_on_its_way_encodes_nothing_more() {
    let config = Config { width: 640, height: 360, fps: 60, bitrate: 1_000_000, encoder: 0 };
    let mut device = DeviceSession::new(config, Rate::new(1_000_000, 500_000, 2_000_000), 0);
    device.frame(&[0; 10], true, 0, 0, 0);
    let (_, events) = device.receive(Message::KeyRequest, 5 * MS);
    assert!(events.is_empty());
    let (_, events) = device.receive(Message::KeyRequest, 100 * MS);
    assert_eq!(events, vec![DeviceEvent::KeyFrame]);
    assert!(device.wants_key());
    let (_, events) = device.receive(Message::KeyRequest, 101 * MS);
    assert!(events.is_empty(), "already asked");
}

