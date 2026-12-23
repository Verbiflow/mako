//! Glass to glass: a square on the served device flips black and white, a capture of the viewer's own display finds
//! it, and each flip's time is matched with when the viewer's display showed it.
//!
//! The viewer side doesn't need to know where the picture is: it watches its display for a while, picks the cells
//! that keep swinging between black and white, and from then on reports each swing. Both sides' times go through the
//! wall clocks, which the stream's pings line up.

/// A swing seen, or a flip made: when, on one clock, and whether to white.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Flip {
    pub at: i64,
    pub bright: bool,
}

/// How far a cell's mean luma must move between two frames to count as a flip (black is 16, white 235).
const SWING: i32 = 150;

/// Finds the flipping square in a stream of luma planes, then reports its swings.
pub struct Square {
    cell: usize,
    /// How long to look for the square before choosing, and again each time nothing flipped enough.
    look: i64,
    calibrate_until: Option<i64>,
    previous: Vec<u8>,
    swings: Vec<u32>,
    chosen: Vec<usize>,
    bright: Option<bool>,
}

impl Square {
    /// `cell` is the side of the square cells the plane is cut into, `look` how long to look before choosing them.
    pub fn new(cell: usize, look: i64) -> Square {
        Square { cell, look, calibrate_until: None, previous: Vec::new(), swings: Vec::new(), chosen: Vec::new(), bright: None }
    }

    /// Whether the square has been found.
    pub fn found(&self) -> bool {
        !self.chosen.is_empty()
    }

    /// One luma plane captured at `at`. Returns a swing once the square is found.
    pub fn frame(&mut self, luma: &[u8], width: usize, height: usize, stride: usize, at: i64) -> Option<Flip> {
        let means = self.means(luma, width, height, stride);
        if self.previous.len() != means.len() {
            self.previous = means;
            self.swings = vec![0; self.previous.len()];
            self.chosen.clear();
            return None;
        }
        if self.chosen.is_empty() {
            for (i, (now, before)) in means.iter().zip(&self.previous).enumerate() {
                if (*now as i32 - *before as i32).abs() >= SWING {
                    self.swings[i] += 1;
                }
            }
            self.previous = means;
            let until = *self.calibrate_until.get_or_insert(at + self.look);
            if at < until {
                return None;
            }
            let most = self.swings.iter().copied().max().unwrap_or(0);
            if most < 4 {
                // Nothing flipped yet: keep looking.
                self.calibrate_until = Some(at + self.look);
                return None;
            }
            self.chosen = (0..self.swings.len()).filter(|&i| self.swings[i] * 4 >= most * 3).collect();
            return None;
        }
        let mean = self.chosen.iter().map(|&i| means[i] as u32).sum::<u32>() / self.chosen.len() as u32;
        self.previous = means;
        // Hysteresis, so a frame caught halfway through a fade or a scaler's blend isn't counted twice.
        let bright = match self.bright {
            Some(true) if mean < 96 => false,
            Some(false) if mean > 160 => true,
            Some(state) => state,
            None if mean > 160 => true,
            None if mean < 96 => false,
            None => return None,
        };
        let changed = self.bright != Some(bright);
        let first = self.bright.is_none();
        self.bright = Some(bright);
        (changed && !first).then_some(Flip { at, bright })
    }

    fn means(&self, luma: &[u8], width: usize, height: usize, stride: usize) -> Vec<u8> {
        let (cols, rows) = (width / self.cell, height / self.cell);
        let mut means = Vec::with_capacity(cols * rows);
        for row in 0..rows {
            for col in 0..cols {
                let mut sum = 0u32;
                // Every other pixel each way: plenty for a flat square, a quarter of the reads.
                for y in (row * self.cell..(row + 1) * self.cell).step_by(2) {
                    let line = &luma[y * stride + col * self.cell..y * stride + (col + 1) * self.cell];
                    sum += line.iter().step_by(2).map(|&v| v as u32).sum::<u32>();
                }
                let samples = (self.cell.div_ceil(2) * self.cell.div_ceil(2)) as u32;
                means.push((sum / samples) as u8);
            }
        }
        means
    }
}

/// Each swing seen matched with the flip it shows, as latencies on the same clock: the latest flip to the same color
/// before it, if no swing already took that flip. Flips seen late by more than `within` aren't matched.
pub fn latencies(flips: &[Flip], seen: &[Flip], within: i64) -> Vec<i64> {
    let mut taken = vec![false; flips.len()];
    let mut out = Vec::new();
    for swing in seen {
        let Some(index) = flips.iter().rposition(|f| f.bright == swing.bright && f.at <= swing.at) else { continue };
        let latency = swing.at - flips[index].at;
        if taken[index] || latency > within {
            continue;
        }
        // A newer flip the other way before this swing means the picture skipped back and forth: not this one's.
        if flips[index + 1..].iter().any(|f| f.at <= swing.at) {
            continue;
        }
        taken[index] = true;
        out.push(latency);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 64x48 plane, mid grey, with a 16x16 square at (8, 8) in black or white.
    fn plane(bright: bool) -> Vec<u8> {
        let mut plane = vec![120u8; 64 * 48];
        for y in 8..24 {
            for x in 8..24 {
                plane[y * 64 + x] = if bright { 235 } else { 16 };
            }
        }
        plane
    }

    #[test]
    fn the_square_is_found_and_its_swings_reported() {
        let mut square = Square::new(8, 1_000);
        let mut seen = Vec::new();
        for frame in 0..60i64 {
            let bright = (frame / 3) % 2 == 1;
            if let Some(flip) = square.frame(&plane(bright), 64, 48, 64, frame * 100) {
                seen.push(flip);
            }
        }
        assert!(square.found());
        assert!(seen.len() >= 8, "{seen:?}");
        assert!(seen.windows(2).all(|w| w[0].bright != w[1].bright));
        assert!(seen.iter().all(|f| (f.at / 100 / 3) % 2 == f.bright as i64));
    }

    #[test]
    fn noise_elsewhere_isnt_taken_for_the_square() {
        let mut square = Square::new(8, 1_000);
        for frame in 0..30i64 {
            let mut p = plane((frame / 3) % 2 == 1);
            // A cell that flickers a little every frame, like a cursor or a clock.
            for y in 32..40 {
                for x in 40..48 {
                    p[y * 64 + x] = if frame % 2 == 0 { 100 } else { 140 };
                }
            }
            square.frame(&p, 64, 48, 64, frame * 100);
        }
        assert_eq!(square.chosen, vec![8 + 1, 8 + 2, 2 * 8 + 1, 2 * 8 + 2]);
    }

    #[test]
    fn each_flip_is_matched_once() {
        let flips = [Flip { at: 0, bright: true }, Flip { at: 300, bright: false }, Flip { at: 600, bright: true }, Flip { at: 900, bright: false }];
        // The first flip seen twice, the second missed, the third seen, the fourth seen too late.
        let seen = [Flip { at: 40, bright: true }, Flip { at: 60, bright: true }, Flip { at: 650, bright: true }, Flip { at: 5_000, bright: false }];
        assert_eq!(latencies(&flips, &seen, 2_000), vec![40, 50]);
    }
}
