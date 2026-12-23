//! The CPU path, for a machine with no GPU encoder or decoder: OpenH264, built from source into the binary.
//!
//! The picture is scaled and converted to I420 (BT.709, studio range) in one pass over the captured BGRA, then
//! encoded in OpenH264's screen-content real-time mode: a few threads, no frame skipping, a key frame only when asked.

use openh264::decoder::Decoder as H264Decoder;
use openh264::encoder::{BitRate, Complexity, Encoder as H264, EncoderConfig, FrameRate, IntraFramePeriod, RateControlMode, SpsPpsStrategy, UsageType};
use openh264::formats::YUVSlices;
use openh264::OpenH264API;

use crate::h264;
use crate::platform::{Decoder, Picture};

/// I420 planes for one size.
pub struct Planes {
    pub width: usize,
    pub height: usize,
    pub y: Vec<u8>,
    pub u: Vec<u8>,
    pub v: Vec<u8>,
}

impl Planes {
    pub fn new(width: usize, height: usize) -> Planes {
        Planes { width, height, y: vec![0; width * height], u: vec![128; width * height / 4], v: vec![128; width * height / 4] }
    }

    /// `bgra` (rows `stride` bytes apart, `src_w`×`src_h`) scaled to these planes' size and converted. Each output
    /// pixel averages the 2×2 source pixels nearest its centre, which keeps downscaled text from shimmering.
    pub fn fill_from_bgra(&mut self, bgra: &[u8], stride: usize, src_w: usize, src_h: usize) {
        if (src_w, src_h) == (self.width, self.height) {
            self.convert_bgra(bgra, stride);
        } else {
            self.scale_bgra(bgra, stride, src_w, src_h);
        }
    }

    fn scale_bgra(&mut self, bgra: &[u8], stride: usize, src_w: usize, src_h: usize) {
        let (w, h) = (self.width, self.height);
        let sx = src_w as f32 / w as f32;
        let sy = src_h as f32 / h as f32;
        let at = |x: usize, y: usize| -> (i32, i32, i32) {
            let i = y.min(src_h - 1) * stride + x.min(src_w - 1) * 4;
            (bgra[i + 2] as i32, bgra[i + 1] as i32, bgra[i] as i32)
        };
        let columns: Vec<(usize, usize)> = (0..w)
            .map(|x| {
                let c = (x as f32 + 0.5) * sx;
                ((c - 0.25 * sx).max(0.0) as usize, (c + 0.25 * sx) as usize)
            })
            .collect();
        for y in 0..h {
            let c = (y as f32 + 0.5) * sy;
            let (y0, y1) = ((c - 0.25 * sy).max(0.0) as usize, (c + 0.25 * sy) as usize);
            for (x, &(x0, x1)) in columns.iter().enumerate() {
                let (a, b, cc, d) = (at(x0, y0), at(x1, y0), at(x0, y1), at(x1, y1));
                let r = (a.0 + b.0 + cc.0 + d.0) / 4;
                let g = (a.1 + b.1 + cc.1 + d.1) / 4;
                let bl = (a.2 + b.2 + cc.2 + d.2) / 4;
                // BT.709 studio range, in fixed point.
                self.y[y * w + x] = ((47 * r + 157 * g + 16 * bl + 128) / 256 + 16).clamp(0, 255) as u8;
                if x % 2 == 0 && y % 2 == 0 {
                    let i = (y / 2) * (w / 2) + x / 2;
                    self.u[i] = ((-26 * r - 87 * g + 112 * bl + 128) / 256 + 128).clamp(0, 255) as u8;
                    self.v[i] = ((112 * r - 102 * g - 10 * bl + 128) / 256 + 128).clamp(0, 255) as u8;
                }
            }
        }
    }
}

impl Planes {
    /// The same size: each 2×2 block's four lumas and one averaged chroma pair, a band of rows on each of a few
    /// threads.
    fn convert_bgra(&mut self, bgra: &[u8], stride: usize) {
        let (w, h) = (self.width, self.height);
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).clamp(1, 4);
        // Bands of whole row pairs, so each thread owns its rows of every plane.
        let pairs = (h / 2).div_ceil(threads);
        let (cw, ch) = (w / 2, h / 2);
        let y_bands = self.y.chunks_mut(pairs * 2 * w);
        let u_bands = self.u.chunks_mut(pairs * cw);
        let v_bands = self.v.chunks_mut(pairs * cw);
        std::thread::scope(|scope| {
            for (band, ((y, u), v)) in y_bands.zip(u_bands).zip(v_bands).enumerate() {
                scope.spawn(move || {
                    let first = band * pairs;
                    for pair in 0..(y.len() / (2 * w)).min(ch - first.min(ch)) {
                        let row = (first + pair) * 2;
                        let (top, bottom) = (&bgra[row * stride..], &bgra[(row + 1) * stride..]);
                        for x in 0..cw {
                            let (mut r, mut g, mut b) = (0, 0, 0);
                            for (dy, line) in [top, bottom].into_iter().enumerate() {
                                for dx in 0..2 {
                                    let i = (x * 2 + dx) * 4;
                                    let (pb, pg, pr) = (line[i] as i32, line[i + 1] as i32, line[i + 2] as i32);
                                    y[(pair * 2 + dy) * w + x * 2 + dx] = ((47 * pr + 157 * pg + 16 * pb + 128) / 256 + 16) as u8;
                                    r += pr;
                                    g += pg;
                                    b += pb;
                                }
                            }
                            let (r, g, b) = (r / 4, g / 4, b / 4);
                            u[pair * cw + x] = ((-26 * r - 87 * g + 112 * b + 128) / 256 + 128).clamp(0, 255) as u8;
                            v[pair * cw + x] = ((112 * r - 102 * g - 10 * b + 128) / 256 + 128).clamp(0, 255) as u8;
                        }
                    }
                });
            }
        });
    }
}

pub struct SoftEncoder {
    encoder: H264,
    planes: Planes,
    bitrate: u32,
}

fn config(fps: u8, bitrate: u32) -> EncoderConfig {
    EncoderConfig::new()
        .usage_type(UsageType::ScreenContentRealTime)
        .rate_control_mode(RateControlMode::Bitrate)
        .bitrate(BitRate::from_bps(bitrate))
        .max_frame_rate(FrameRate::from_hz(fps as f32))
        .skip_frames(false)
        .intra_frame_period(IntraFramePeriod::from_num_frames(0))
        .sps_pps_strategy(SpsPpsStrategy::ConstantId)
        .complexity(Complexity::Low)
        // A key frame only when the viewer asks: a new scene is coded as a P-frame, not a sudden large IDR.
        .scene_change_detect(false)
        // Slices on up to four threads, so a full-screen change at 1080p fits in a frame's interval.
        .num_threads(std::thread::available_parallelism().map_or(1, |n| (n.get() / 2).clamp(1, 4)) as u16)
}

impl SoftEncoder {
    pub fn new(width: u32, height: u32, fps: u8, bitrate: u32) -> Result<SoftEncoder, String> {
        let encoder = H264::with_api_config(OpenH264API::from_source(), config(fps, bitrate)).map_err(|e| format!("OpenH264 didn't start: {e}"))?;
        Ok(SoftEncoder { encoder, planes: Planes::new(width as usize, height as usize), bitrate })
    }

    pub fn size(&self) -> (u32, u32) {
        (self.planes.width as u32, self.planes.height as u32)
    }

    pub fn set_bitrate(&mut self, bitrate: u32) {
        if bitrate == self.bitrate {
            return;
        }
        self.bitrate = bitrate;
        // In place, so the stream goes on without a key frame: the rate controller moves the bitrate often.
        let mut info = openh264_sys2::SBitrateInfo { iLayer: openh264_sys2::SPATIAL_LAYER_ALL, iBitrate: bitrate.min(i32::MAX as u32) as i32 };
        unsafe {
            self.encoder.raw_api().set_option(openh264_sys2::ENCODER_OPTION_BITRATE, &mut info as *mut _ as *mut std::ffi::c_void);
        }
    }

    /// Encodes the picture in `bgra`, scaled to this encoder's size: Annex B, and whether it's a key frame.
    pub fn encode_bgra(&mut self, bgra: &[u8], stride: usize, width: usize, height: usize, key: bool) -> Result<(Vec<u8>, bool), String> {
        self.planes.fill_from_bgra(bgra, stride, width, height);
        if key {
            self.encoder.force_intra_frame();
        }
        let p = &self.planes;
        let source = YUVSlices::new((&p.y, &p.u, &p.v), (p.width, p.height), (p.width, p.width / 2, p.width / 2));
        let bytes = self.encoder.encode(&source).map_err(|e| format!("OpenH264 couldn't encode: {e}"))?.to_vec();
        let key = h264::is_key(&bytes);
        Ok((if key { h264::with_low_delay_sps(bytes) } else { bytes }, key))
    }
}

pub struct SoftDecoder(H264Decoder);

impl SoftDecoder {
    pub fn new() -> Result<SoftDecoder, String> {
        H264Decoder::new().map(SoftDecoder).map_err(|e| format!("OpenH264's decoder didn't start: {e}"))
    }
}

impl Decoder for SoftDecoder {
    fn decode(&mut self, bytes: &[u8]) -> Result<Option<Picture>, String> {
        use openh264::formats::YUVSource;
        let picture = self.0.decode(bytes).map_err(|e| format!("OpenH264 couldn't decode: {e}"))?;
        Ok(picture.map(|p| {
            let (width, height) = p.dimensions();
            Picture { width: width as u32, height: height as u32, handle: None }
        }))
    }

    fn name(&self) -> &'static str {
        "openh264"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn white_and_black_convert_to_studio_range() {
        let mut planes = Planes::new(2, 2);
        planes.fill_from_bgra(&[255; 16], 8, 2, 2);
        assert_eq!((planes.y[0], planes.u[0], planes.v[0]), (235, 128, 128));
        planes.fill_from_bgra(&[0, 0, 0, 255].repeat(4), 8, 2, 2);
        assert_eq!(planes.y[0], 16);
    }

    #[test]
    fn the_same_size_path_gives_the_scaled_paths_luma() {
        let (w, h) = (96usize, 70usize);
        let bgra: Vec<u8> = (0..w * h * 4).map(|i| (i * 37 % 251) as u8).collect();
        let mut fast = Planes::new(w, h);
        fast.fill_from_bgra(&bgra, w * 4, w, h);
        // The scaling path, at a scale of one, reads each output pixel's own source pixel for its luma.
        let mut general = Planes::new(w, h);
        general.scale_bgra(&bgra, w * 4, w, h);
        assert_eq!(fast.y, general.y);
    }

    #[test]
    fn a_picture_encodes_and_decodes_on_the_cpu() {
        let (w, h) = (320usize, 192usize);
        let mut bgra = vec![0u8; w * h * 4];
        for (i, px) in bgra.chunks_mut(4).enumerate() {
            px.copy_from_slice(&[(i % 251) as u8, (i / w) as u8, 90, 255]);
        }
        let mut encoder = SoftEncoder::new(w as u32, h as u32, 60, 2_000_000).unwrap();
        let (first, key) = encoder.encode_bgra(&bgra, w * 4, w, h, false).unwrap();
        assert!(key, "the first frame is a key frame");
        let (second, key) = encoder.encode_bgra(&bgra, w * 4, w, h, false).unwrap();
        assert!(!key);
        let (third, key) = encoder.encode_bgra(&bgra, w * 4, w, h, true).unwrap();
        assert!(key, "a key frame when asked");
        let mut decoder = SoftDecoder::new().unwrap();
        for frame in [&first, &second, &third] {
            let picture = decoder.decode(frame).unwrap().expect("each frame decodes at once");
            assert_eq!((picture.width, picture.height), (w as u32, h as u32));
        }
    }
}
