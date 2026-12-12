// A recording's picture composed in the video helper, the same on every platform that has it (macOS and Linux).
//
// The host lays the picture out and rasterizes every sprite with the code that draws them for the TypeScript path
// (packages/control-runtime/src/recording-render.ts); this only follows what it's told. It decodes nothing and draws
// nothing of its own: the helper decodes the screencast's JPEG to BGRA, and this resizes that into the picture as
// sharp's `contain` does (scale.c, libvips' arithmetic), fills the ground around it, keeps the zoom's window, and
// blends the premultiplied sprites the host gave it at the places it gave, in its order.
//
// The commands (packages/control-runtime/src/video-helper-composite.ts), each a body after the helper's type byte and length:
//   'S'  a sprite: u32 id, u16 width, u16 height, then width·height premultiplied R,G,B,A bytes. Kept until released.
//   'X'  a sprite let go: u32 id.
//   'F'  format 3, a picture to compose: u8 3, u32 sequence, f64 capture time, u16 width, u16 height, u8 R,G,B of the
//        ground, u16 canvas width, u16 canvas height, u16 window left, u16 window top, u16 sprite count, then each
//        sprite's u32 id, i32 left, i32 top (its top-left corner on the picture), then u32 JPEG length and the JPEG.
//        A JPEG of length 0 is the page picture of the last composed picture again.
//   'F'  format 4, the last picture again: u8 4, u32 sequence, f64 capture time.
// All numbers are big-endian.
#ifndef MAKO_VIDEO_COMPOSITE_H
#define MAKO_VIDEO_COMPOSITE_H

#include <stddef.h>
#include <stdint.h>

/** The version of the picture above, as `mako-video features` names it ("composite"). */
#define MV_COMPOSITE_VERSION 1

/**
 * Whether this build reduces a picture (resizes it smaller) exactly as sharp does, as `mako-video features` says
 * ("reduce"): on arm64 and x86-64, where scale.c follows how sharp's libvips build rounds its multiply-adds (FUSED in
 * scale.c) and matches it byte for byte (scripts/test-video-composite-scale.mjs). Elsewhere a host renders the pictures
 * it makes smaller itself. Pictures kept at their size or enlarged match everywhere.
 */
#if defined(__aarch64__) || defined(__arm64__) || defined(__x86_64__) || defined(_M_X64)
#define MV_COMPOSITE_REDUCE 1
#else
#define MV_COMPOSITE_REDUCE 0
#endif

typedef struct {
  uint32_t sequence;
  double captured_at;
  int width, height;
  uint8_t ground[3];
  int canvas_width, canvas_height, left, top;
  int count;
  /** `count` records of u32 id, i32 left, i32 top, inside the command's body. */
  const uint8_t *sprites;
  const uint8_t *jpeg;
  uint32_t jpeg_length;
} mv_picture;

/** A format 3 'F' body read into `picture`, which points into it; 0, or -1 for one that's malformed. */
int mv_picture_read(const uint8_t *body, size_t length, mv_picture *picture);

/** An 'S' body kept as a sprite; 0, or -1 for one that's malformed or past the store's limits. */
int mv_sprite_put(const uint8_t *body, size_t length);

/** An 'X' body: the sprite let go. 0, or -1 for one that's malformed. */
int mv_sprite_release(const uint8_t *body, size_t length);

/** Draw only the sprites when another compositor has already filled the picture. */
int mv_blend(const mv_picture *picture, uint8_t *out, size_t out_stride);

#ifdef __APPLE__
/** The source pixels and fixed-point weights for one output coordinate, shared with Metal. */
typedef struct {
  int32_t first;
  int32_t count;
  int16_t weights[32];
} mv_filter;

/** The columns and rows for a window fully inside a scaled page. Returns 1 for reduction, 2 for enlargement,
 *  or 0 to use mv_compose (including letterboxing). */
int mv_filters(const mv_picture *picture, int width, int height, mv_filter *columns, mv_filter *rows);
#endif

/** Every sprite let go. */
void mv_sprites_clear(void);

/**
 * The picture composed into `out` (B,G,R,A bytes, `picture->width`·`picture->height`, rows `out_stride` apart) from
 * the page's decoded picture (`source`, B,G,R,A, opaque). 0, or -1 when the picture names a sprite it wasn't given
 * or a size past the limits.
 */
int mv_compose(const mv_picture *picture, const uint8_t *source, int source_width, int source_height, size_t source_stride,
               uint8_t *out, size_t out_stride);

/**
 * A JPEG's size from its frame header, and whether it's sequential (not progressive) with its colour sampled 4:2:0
 * (three components, luma 2×2, chroma 1×1), as a screencast's is. 0, or -1 for bytes that aren't a JPEG this can read.
 */
int mv_jpeg_size(const uint8_t *jpeg, size_t length, int *width, int *height, int *sequential420);

/**
 * Full-range 4:2:0 YCbCr planes (luma, and Cb,Cr pairs at half size, as a JPEG holds them) to B,G,R,A, with libjpeg's
 * "fancy" upsampling and its integer colour conversion: the pixels libjpeg-turbo (and so sharp) decodes the same JPEG
 * to, up to its inverse DCT's rounding. Returns -1 if the row scratch space could not be allocated, 0 on success.
 */
int mv_ycc420_to_bgra(const uint8_t *luma, size_t luma_stride, const uint8_t *chroma, size_t chroma_stride, int width,
                       int height, uint8_t *out, size_t out_stride);

#endif
