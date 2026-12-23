//! Samples of one stage's time, and their percentiles.

#[derive(Debug, Default, Clone)]
pub struct Series(Vec<u64>);

impl Series {
    pub fn push(&mut self, value: u64) {
        self.0.push(value);
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn extend(&mut self, other: &Series) {
        self.0.extend_from_slice(&other.0);
    }

    /// The `p`th percentile (0 to 100), nearest rank.
    pub fn percentile(&self, p: f64) -> Option<u64> {
        if self.0.is_empty() {
            return None;
        }
        let mut sorted = self.0.clone();
        sorted.sort_unstable();
        let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
        Some(sorted[rank.clamp(1, sorted.len()) - 1])
    }

    /// p50 and p90 in milliseconds, for a report.
    pub fn ms(&self) -> Option<(f64, f64)> {
        Some((self.percentile(50.0)? as f64 / 1000.0, self.percentile(90.0)? as f64 / 1000.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentiles_by_nearest_rank() {
        let mut s = Series::default();
        for v in 1..=10 {
            s.push(v);
        }
        assert_eq!(s.percentile(50.0), Some(5));
        assert_eq!(s.percentile(90.0), Some(9));
        assert_eq!(s.percentile(100.0), Some(10));
        assert_eq!(Series::default().percentile(50.0), None);
    }
}
