/*
 * Bit-exact port of the arithmetic sharp 0.35.5 / libvips 8.18.7 use to resize an opaque 8-bit picture with
 * sharp's default kernel (lanczos3), so the native video helpers draw recording frames with today's pixels.
 *
 * What sharp does for `resize(W, H, { fit: "contain" })`:
 *   shrink = max(sw / W, sh / H)                     (sharp ResolveShrink, both axes the same)
 *   vips_resize(1 / shrink, vscale = 1 / shrink)      then embeds the result centred on the W×H canvas at
 *   left = (W - width) / 2, top = (H - height) / 2    (integer division, sharp CalculateEmbedPosition)
 *
 * Shrinking (shrink > 1) runs libvips's reducev then reduceh (lanczos3, 12-bit fixed point, 1/64-pixel positions).
 * Enlarging (shrink < 1) runs libvips's affine with the bicubic (Catmull-Rom) interpolator.
 *
 * Callers must know:
 * - JPEG shrink-on-load: when sharp is given a JPEG and min(hshrink, vshrink) >= 3, it decodes the JPEG at 1/2, 1/4
 *   or 1/8 size with libjpeg's scaled IDCT and resizes that instead (sharp pipeline.cc, jpegShrinkOnLoad; a shrink in
 *   [2, 3) is lowered back to no shrink-on-load). This module takes decoded pixels, so it matches sharp only for
 *   shrink < 3 on JPEG input (any shrink for raw input up to the limit below).
 * - libvips does an integer box pre-shrink when a reduce is 4× or more (reduce gap 2). That is not ported:
 *   mv_resize_region returns -1 and mv_resize_size reports 0×0 for it, as for any other unsupported shrink.
 * - hshrink and vshrink must both be >= 1 (reduce) or both <= 1 (enlarge); equal to 1 on both axes is a copy.
 * - Pixels are 4 bytes, B,G,R,A, opaque. The fourth byte is written as 255.
 * - A reduce's pixels depend on the strips of rows libvips computes at once, which differ between sharp given a JPEG
 *   (the default here, as recording frames are) and sharp given raw pixels (build with -DMV_RESIZE_ROW_STRIP=16
 *   -DMV_RESIZE_ROW_STRIP_FROM_TOP=1). scripts/test-video-composite-scale.mjs checks both.
 */
#ifndef MAKO_VIDEO_COMPOSITE_SCALE_H
#define MAKO_VIDEO_COMPOSITE_SCALE_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** The shrink at which sharp starts decoding JPEGs at reduced size; this module only matches sharp below it. */
#define MV_RESIZE_JPEG_SHRINK_ON_LOAD 3.0

/** The size libvips makes resizing a sw×sh picture by these shrinks (sharp passes 1/hshrink and vscale 1/vshrink). */
void mv_resize_size(int source_width, int source_height, double hshrink, double vshrink, int *width, int *height);

/**
 * The window [left, left+out_width) × [top, top+out_height) of that resized picture, written to out (B,G,R,A, rows
 * out_stride apart). Computes only the rows and columns the window needs. Not thread-safe: it keeps one static
 * scratch buffer, grown as needed and reused. 0, or -1 on bad arguments or no memory.
 */
int mv_resize_region(const uint8_t *source, size_t source_stride, int source_width, int source_height, double hshrink,
                     double vshrink, int left, int top, uint8_t *out, size_t out_stride, int out_width, int out_height);

#ifdef __cplusplus
}
#endif

#endif
