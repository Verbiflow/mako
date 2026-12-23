//! H.264 as it goes on the wire: Annex B, each NAL unit after a start code, with a key frame's SPS and PPS before it.
//! Every encoder here gives or is turned into this, and every decoder takes it (WebCodecs reads it with no description).

pub const START: [u8; 4] = [0, 0, 0, 1];

pub const NAL_IDR: u8 = 5;
pub const NAL_SPS: u8 = 7;
pub const NAL_PPS: u8 = 8;
pub const NAL_AUD: u8 = 9;

/// The NAL units in Annex B bytes, without their start codes.
pub fn units(bytes: &[u8]) -> Vec<&[u8]> {
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= bytes.len() {
        if bytes[i] == 0 && bytes[i + 1] == 0 && bytes[i + 2] == 1 {
            starts.push(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    let mut out = Vec::with_capacity(starts.len());
    for (n, &start) in starts.iter().enumerate() {
        let mut end = starts.get(n + 1).map_or(bytes.len(), |next| next - 3);
        // A four-byte start code leaves one more zero behind the unit before it.
        while end > start && bytes[end - 1] == 0 && n + 1 < starts.len() {
            end -= 1;
        }
        if end > start {
            out.push(&bytes[start..end]);
        }
    }
    out
}

pub fn kind(unit: &[u8]) -> u8 {
    unit.first().map_or(0, |b| b & 0x1F)
}

/// Whether Annex B bytes hold a key frame (an IDR slice).
pub fn is_key(bytes: &[u8]) -> bool {
    units(bytes).iter().any(|u| kind(u) == NAL_IDR)
}

/// Length-prefixed units (AVCC, 4-byte lengths), as VideoToolbox gives them, into Annex B appended to `out`.
pub fn avcc_to_annex_b(avcc: &[u8], out: &mut Vec<u8>) {
    let mut rest = avcc;
    while rest.len() >= 4 {
        let len = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        let Some(unit) = rest.get(4..4 + len) else { break };
        out.extend_from_slice(&START);
        out.extend_from_slice(unit);
        rest = &rest[4 + len..];
    }
}

/// Units into AVCC (4-byte lengths), leaving out parameter sets and delimiters, as a decoder's sample takes them.
pub fn to_avcc<'a>(units: impl IntoIterator<Item = &'a [u8]>) -> Vec<u8> {
    let mut out = Vec::new();
    for unit in units {
        if matches!(kind(unit), NAL_SPS | NAL_PPS | NAL_AUD) {
            continue;
        }
        out.extend_from_slice(&(unit.len() as u32).to_be_bytes());
        out.extend_from_slice(unit);
    }
    out
}

/// The decoder configuration record (`avcC`) for a key frame's first SPS and PPS, as WebCodecs and MP4 take it.
pub fn avc_config(bytes: &[u8]) -> Option<Vec<u8>> {
    let all = units(bytes);
    let sps = all.iter().find(|u| kind(u) == NAL_SPS && u.len() >= 4)?;
    let pps = all.iter().find(|u| kind(u) == NAL_PPS)?;
    let mut out = vec![1, sps[1], sps[2], sps[3], 0xff, 0xe1];
    out.extend_from_slice(&(sps.len() as u16).to_be_bytes());
    out.extend_from_slice(sps);
    out.push(1);
    out.extend_from_slice(&(pps.len() as u16).to_be_bytes());
    out.extend_from_slice(pps);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_frames_parameter_sets_make_its_avc_config() {
        let frame = [&START[..], &[0x67, 0x64, 0x00, 0x1f, 0xac], &START, &[0x68, 0xee, 0x3c], &START, &[0x65, 0x88, 0x84]].concat();
        let config = avc_config(&frame).unwrap();
        assert_eq!(config, [1, 0x64, 0x00, 0x1f, 0xff, 0xe1, 0, 5, 0x67, 0x64, 0x00, 0x1f, 0xac, 1, 0, 3, 0x68, 0xee, 0x3c]);
        assert_eq!(to_avcc(units(&frame)), [0, 0, 0, 3, 0x65, 0x88, 0x84]);
        assert_eq!(avc_config(&[&START[..], &[0x41, 0x9a]].concat()), None);
    }

    #[test]
    fn units_split_on_three_and_four_byte_start_codes() {
        let bytes = [0, 0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 4, 5];
        assert_eq!(units(&bytes), vec![&[0x67, 1, 2][..], &[0x68, 3][..], &[0x65, 4, 5][..]]);
        assert!(is_key(&bytes));
        assert!(!is_key(&[0, 0, 0, 1, 0x41, 9]));
    }

    #[test]
    fn avcc_and_annex_b_round_trip() {
        let avcc = [0, 0, 0, 2, 0x65, 7, 0, 0, 0, 1, 0x41];
        let mut annex_b = Vec::new();
        avcc_to_annex_b(&avcc, &mut annex_b);
        assert_eq!(annex_b, [0, 0, 0, 1, 0x65, 7, 0, 0, 0, 1, 0x41]);
        let mut with_sps = vec![0, 0, 0, 1, 0x67, 1];
        with_sps.extend_from_slice(&annex_b);
        assert_eq!(to_avcc(units(&with_sps)), avcc);
    }
}

/// The bytes of a NAL unit's payload with emulation prevention removed (each `00 00 03` back to `00 00`).
fn unescape(unit: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(unit.len());
    let mut zeros = 0;
    for &b in unit {
        if zeros >= 2 && b == 3 {
            zeros = 0;
            continue;
        }
        zeros = if b == 0 { zeros + 1 } else { 0 };
        out.push(b);
    }
    out
}

/// Payload bytes escaped for a NAL unit: a `03` after any two zeros that a 0..=3 byte follows.
fn escape(rbsp: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(rbsp.len() + 8);
    let mut zeros = 0;
    for &b in rbsp {
        if zeros >= 2 && b <= 3 {
            out.push(3);
            zeros = 0;
        }
        zeros = if b == 0 { zeros + 1 } else { 0 };
        out.push(b);
    }
    out
}

struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Bits<'_> {
    fn bit(&mut self) -> Option<u32> {
        let byte = *self.bytes.get(self.at / 8)?;
        let bit = (byte >> (7 - self.at % 8)) & 1;
        self.at += 1;
        Some(bit as u32)
    }
    fn bits(&mut self, n: u32) -> Option<u32> {
        (0..n).try_fold(0, |v, _| Some(v << 1 | self.bit()?))
    }
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some((1u64 << zeros) as u32 - 1 + self.bits(zeros)?)
    }
    fn se(&mut self) -> Option<i32> {
        let v = self.ue()?;
        Some(if v % 2 == 1 { v.div_ceil(2) as i32 } else { -((v / 2) as i32) })
    }
}

#[derive(Default)]
struct BitWriter {
    bytes: Vec<u8>,
    at: usize,
}

impl BitWriter {
    fn bit(&mut self, bit: u32) {
        if self.at.is_multiple_of(8) {
            self.bytes.push(0);
        }
        if bit != 0 {
            *self.bytes.last_mut().unwrap() |= 1 << (7 - self.at % 8);
        }
        self.at += 1;
    }
    fn bits(&mut self, value: u32, n: u32) {
        for i in (0..n).rev() {
            self.bit((value >> i) & 1);
        }
    }
    fn ue(&mut self, value: u32) {
        let v = value as u64 + 1;
        let len = 64 - v.leading_zeros();
        self.bits(0, len - 1);
        for i in (0..len).rev() {
            self.bit(((v >> i) & 1) as u32);
        }
    }
}

fn skip_hrd(r: &mut Bits) -> Option<()> {
    let count = r.ue()?;
    r.bits(8)?;
    for _ in 0..=count {
        r.ue()?;
        r.ue()?;
        r.bit()?;
    }
    r.bits(20)?;
    Some(())
}

/// An SPS that tells decoders no frame is ever reordered, so each is output the moment it's decoded.
///
/// Encoders in low-latency mode never reorder, but most don't say so in the SPS, and a decoder that isn't told holds
/// pictures in its buffer until it fills. That held each frame here until the next came: on a still screen, for
/// hundreds of milliseconds. Sets the VUI's bitstream restriction to no reordering, with a buffer of the reference
/// frames the SPS already names. Returns
/// none when the SPS already says so, or is one it can't read.
pub fn low_delay_sps(unit: &[u8]) -> Option<Vec<u8>> {
    let rbsp = unescape(unit);
    let mut r = Bits { bytes: &rbsp, at: 8 };
    let profile = r.bits(8)?;
    r.bits(16)?;
    r.ue()?;
    if matches!(profile, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135) {
        let chroma = r.ue()?;
        if chroma == 3 {
            r.bit()?;
        }
        r.ue()?;
        r.ue()?;
        r.bit()?;
        if r.bit()? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.bit()? == 1 {
                    let size = if i < 6 { 16 } else { 64 };
                    let (mut last, mut next) = (8i32, 8i32);
                    for _ in 0..size {
                        if next != 0 {
                            next = (last + r.se()? + 256) % 256;
                        }
                        last = if next == 0 { last } else { next };
                    }
                }
            }
        }
    }
    r.ue()?;
    match r.ue()? {
        0 => {
            r.ue()?;
        }
        1 => {
            r.bit()?;
            r.se()?;
            r.se()?;
            for _ in 0..r.ue()? {
                r.se()?;
            }
        }
        _ => {}
    }
    let refs = r.ue()?;
    r.bit()?;
    r.ue()?;
    r.ue()?;
    if r.bit()? == 0 {
        r.bit()?;
    }
    r.bit()?;
    if r.bit()? == 1 {
        for _ in 0..4 {
            r.ue()?;
        }
    }
    // Everything up to here is copied as it is; the VUI is copied up to its bitstream restriction, which is written new.
    let vui_flag_at = r.at;
    let vui = r.bit()? == 1;
    let mut restriction_at = None;
    if vui {
        if r.bit()? == 1 && r.bits(8)? == 255 {
            r.bits(32)?;
        }
        if r.bit()? == 1 {
            r.bit()?;
        }
        if r.bit()? == 1 {
            r.bits(4)?;
            if r.bit()? == 1 {
                r.bits(24)?;
            }
        }
        if r.bit()? == 1 {
            r.ue()?;
            r.ue()?;
        }
        if r.bit()? == 1 {
            r.bits(32)?;
            r.bits(32)?;
            r.bit()?;
        }
        let nal = r.bit()? == 1;
        if nal {
            skip_hrd(&mut r)?;
        }
        let vcl = r.bit()? == 1;
        if vcl {
            skip_hrd(&mut r)?;
        }
        if nal || vcl {
            r.bit()?;
        }
        r.bit()?;
        restriction_at = Some(r.at);
        if r.bit()? == 1 {
            r.bit()?;
            for _ in 0..4 {
                r.ue()?;
            }
            // No reordering is what lets a decoder output each picture at once; its buffer may hold references.
            let reorder = r.ue()?;
            let buffering = r.ue()?;
            if reorder == 0 && buffering <= refs.max(1) {
                return None;
            }
        }
    }
    let mut w = BitWriter::default();
    let copy_to = restriction_at.unwrap_or(vui_flag_at);
    let mut copy = Bits { bytes: &rbsp, at: 0 };
    for _ in 0..copy_to {
        w.bit(copy.bit()?);
    }
    if !vui {
        // A VUI with nothing in it but the restriction: aspect ratio, overscan, signal type, chroma location, timing,
        // both HRDs and picture structure all absent.
        w.bit(1);
        w.bits(0, 8);
    }
    w.bit(1); // bitstream_restriction_flag
    w.bit(1); // motion_vectors_over_pic_boundaries_flag
    w.ue(2); // max_bytes_per_pic_denom
    w.ue(1); // max_bits_per_mb_denom
    w.ue(16); // log2_max_mv_length_horizontal
    w.ue(16); // log2_max_mv_length_vertical
    w.ue(0); // max_num_reorder_frames
    w.ue(refs.max(1)); // max_dec_frame_buffering
    w.bit(1); // rbsp_stop_one_bit
    while w.at % 8 != 0 {
        w.bit(0);
    }
    Some(escape(&w.bytes))
}

/// Annex B bytes with each SPS made low-delay (`low_delay_sps`).
pub fn with_low_delay_sps(bytes: Vec<u8>) -> Vec<u8> {
    let units = units(&bytes);
    if !units.iter().any(|u| kind(u) == NAL_SPS) {
        return bytes;
    }
    let mut out = Vec::with_capacity(bytes.len() + 8);
    for unit in units {
        out.extend_from_slice(&START);
        match (kind(unit) == NAL_SPS).then(|| low_delay_sps(unit)).flatten() {
            Some(sps) => out.extend_from_slice(&sps),
            None => out.extend_from_slice(unit),
        }
    }
    out
}

#[cfg(test)]
mod sps_tests {
    use super::*;

    fn hex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
    }

    /// A rewritten SPS needs no rewriting again: it already says nothing is reordered.
    fn assert_low_delay(sps: &[u8]) {
        assert!(low_delay_sps(sps).is_none(), "rewritten SPS still allows reordering");
    }

    #[test]
    fn videotoolbox_sps_already_says_low_delay() {
        // VideoToolbox's low-latency H.264 at 1662x1080: High, 4 references, no reordering.
        assert!(low_delay_sps(&hex("27640c2aac1314501a0089ea59a81010103c201096")).is_none());
    }

    #[test]
    fn an_sps_without_a_vui_gets_one_that_says_low_delay() {
        // Constrained baseline 640x368, one reference, no VUI, as a software encoder might write it.
        let mut w = BitWriter::default();
        w.bits(0x67, 8);
        w.bits(66, 8);
        w.bits(0xC0, 8);
        w.bits(30, 8);
        w.ue(0); // seq_parameter_set_id
        w.ue(0); // log2_max_frame_num_minus4
        w.ue(2); // pic_order_cnt_type
        w.ue(1); // max_num_ref_frames
        w.bit(0);
        w.ue(39); // 640 / 16 - 1
        w.ue(22); // 368 / 16 - 1
        w.bit(1); // frame_mbs_only_flag
        w.bit(1); // direct_8x8_inference_flag
        w.bit(0); // frame_cropping_flag
        w.bit(0); // vui_parameters_present_flag
        w.bit(1);
        while w.at % 8 != 0 {
            w.bit(0);
        }
        let sps = escape(&w.bytes);
        let rewritten = low_delay_sps(&sps).expect("an SPS with no VUI is rewritten");
        assert!(rewritten.starts_with(&sps[..4]), "its profile and level are kept");
        assert_low_delay(&rewritten);
    }

    #[test]
    fn escaping_round_trips() {
        let raw = [0, 0, 1, 0, 0, 0, 0, 0, 3, 9];
        assert_eq!(unescape(&escape(&raw)), raw);
        assert_eq!(escape(&[0, 0, 1]), [0, 0, 3, 1]);
    }

    #[test]
    fn exp_golomb_round_trips() {
        let mut w = BitWriter::default();
        for v in [0, 1, 2, 7, 255, 1000] {
            w.ue(v);
        }
        w.bits(0, 7);
        let mut r = Bits { bytes: &w.bytes, at: 0 };
        for v in [0, 1, 2, 7, 255, 1000] {
            assert_eq!(r.ue(), Some(v));
        }
    }
}
