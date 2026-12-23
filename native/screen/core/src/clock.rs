//! One monotonic clock for every stage's timestamps, in microseconds since the process first asked.

use std::sync::OnceLock;
use std::time::{Duration, Instant};

fn start() -> Instant {
    static START: OnceLock<Instant> = OnceLock::new();
    *START.get_or_init(Instant::now)
}

pub fn now_us() -> u64 {
    start().elapsed().as_micros() as u64
}

/// A moment `age` ago on this clock: how a platform's own timestamp (a capture's) is brought onto it.
pub fn ago(age: Duration) -> u64 {
    now_us().saturating_sub(age.as_micros() as u64)
}
