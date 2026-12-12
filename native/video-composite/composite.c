// A recording's picture composed in the video helper: what composite.h says, and why.
#include "composite.h"

#include <stdlib.h>
#include <string.h>

#include "scale.h"

/** The largest picture, canvas and sprite side, as the helpers' own limits. */
#define SIDE_LIMIT 16384
/** Sprites kept at once, and their bytes: well past the host's own budget (HelperSprites), which releases first. */
#define SPRITE_LIMIT 4096
#define SPRITE_BYTES_LIMIT (256u << 20)
/** Slots in the sprite table: a power of two, at least twice the limit, so probing stays short. */
#define SLOTS 16384
#define TOMBSTONE UINT32_MAX

static uint32_t get32(const uint8_t *p) { return (uint32_t)p[0] << 24 | (uint32_t)p[1] << 16 | (uint32_t)p[2] << 8 | p[3]; }
static int get16(const uint8_t *p) { return p[0] << 8 | p[1]; }

int mv_picture_read(const uint8_t *body, size_t length, mv_picture *picture) {
  if (length < 34 || body[0] != 3) return -1;
  uint64_t bits = 0;
  for (int i = 0; i < 8; i++) bits = bits << 8 | body[5 + i];
  picture->sequence = get32(body + 1);
  memcpy(&picture->captured_at, &bits, sizeof bits);
  picture->width = get16(body + 13);
  picture->height = get16(body + 15);
  memcpy(picture->ground, body + 17, 3);
  picture->canvas_width = get16(body + 20);
  picture->canvas_height = get16(body + 22);
  picture->left = get16(body + 24);
  picture->top = get16(body + 26);
  picture->count = get16(body + 28);
  if (picture->width < 2 || picture->height < 2 || picture->canvas_width < picture->width ||
      picture->canvas_height < picture->height || picture->left > picture->canvas_width - picture->width ||
      picture->top > picture->canvas_height - picture->height)
    return -1;
  size_t at = 30 + (size_t)picture->count * 12;
  if (length < at + 4) return -1;
  picture->sprites = body + 30;
  picture->jpeg_length = get32(body + at);
  if (length != at + 4 + picture->jpeg_length) return -1;
  picture->jpeg = picture->jpeg_length ? body + at + 4 : NULL;
  return 0;
}

// ---- sprites ---------------------------------------------------------------------------------------------------

typedef struct {
  uint32_t id;
  int width, height;
  /** Premultiplied B,G,R,A, for blending onto B,G,R,A pictures. */
  uint8_t *pixels;
} sprite;

static sprite table[SLOTS];
static int held;
static size_t held_bytes;

static size_t slot_of(uint32_t id) { return (id * 2654435761u) & (SLOTS - 1); }

static sprite *find(uint32_t id) {
  for (size_t slot = slot_of(id), probes = 0; probes < SLOTS; slot = (slot + 1) & (SLOTS - 1), probes++) {
    if (table[slot].id == id) return &table[slot];
    if (table[slot].id == 0) return NULL;
  }
  return NULL;
}

static void drop(sprite *entry) {
  held--;
  held_bytes -= (size_t)entry->width * entry->height * 4;
  free(entry->pixels);
  entry->pixels = NULL;
  entry->id = TOMBSTONE;
}

int mv_sprite_put(const uint8_t *body, size_t length) {
  if (length < 8) return -1;
  uint32_t id = get32(body);
  int width = get16(body + 4), height = get16(body + 6);
  size_t bytes = (size_t)width * height * 4;
  if (id == 0 || id == TOMBSTONE || !width || !height || length != 8 + bytes) return -1;
  sprite *existing = find(id);
  if (existing) drop(existing);
  if (held >= SPRITE_LIMIT || held_bytes + bytes > SPRITE_BYTES_LIMIT) return -1;
  uint8_t *pixels = malloc(bytes);
  if (!pixels) return -1;
  // R,G,B,A as sent; B,G,R,A as the pictures are.
  const uint8_t *in = body + 8;
  for (size_t i = 0; i < bytes; i += 4) {
    pixels[i] = in[i + 2];
    pixels[i + 1] = in[i + 1];
    pixels[i + 2] = in[i];
    pixels[i + 3] = in[i + 3];
  }
  size_t slot = slot_of(id);
  while (table[slot].id != 0 && table[slot].id != TOMBSTONE) slot = (slot + 1) & (SLOTS - 1);
  table[slot] = (sprite){ id, width, height, pixels };
  held++;
  held_bytes += bytes;
  return 0;
}

int mv_sprite_release(const uint8_t *body, size_t length) {
  if (length != 4) return -1;
  sprite *entry = find(get32(body));
  if (entry) drop(entry);
  return 0;
}

void mv_sprites_clear(void) {
  for (size_t slot = 0; slot < SLOTS; slot++) {
    free(table[slot].pixels);
    table[slot] = (sprite){ 0 };
  }
  held = 0;
  held_bytes = 0;
}

// ---- composing -------------------------------------------------------------------------------------------------

/**
 * A premultiplied sprite over an opaque picture, clipped to it: each channel is the sprite's plus the picture's
 * share left uncovered, rounded to the nearest level.
 */
static void blend(const sprite *entry, int left, int top, uint8_t *out, size_t out_stride, int width, int height) {
  if (left <= -entry->width || top <= -entry->height || left >= width || top >= height) return;
  int x0 = left < 0 ? -left : 0, y0 = top < 0 ? -top : 0;
  int x1 = entry->width, y1 = entry->height;
  if (left + x1 > width) x1 = width - left;
  if (top + y1 > height) y1 = height - top;
  for (int y = y0; y < y1; y++) {
    const uint8_t *restrict in = entry->pixels + ((size_t)y * entry->width + x0) * 4;
    uint8_t *restrict row = out + (size_t)(top + y) * out_stride + (size_t)(left + x0) * 4;
    for (int x = 0; x < (x1 - x0) * 4; x += 4) {
      unsigned keep = 255u - in[x + 3];
      for (int c = 0; c < 3; c++) row[x + c] = (uint8_t)(in[x + c] + (row[x + c] * keep + 127u) / 255u);
    }
  }
}

static void fill(uint8_t *out, size_t out_stride, int left, int top, int width, int height, const uint8_t ground[3]) {
  for (int y = top; y < top + height; y++) {
    uint8_t *row = out + (size_t)y * out_stride + (size_t)left * 4;
    for (int x = 0; x < width; x++) {
      row[x * 4] = ground[2];
      row[x * 4 + 1] = ground[1];
      row[x * 4 + 2] = ground[0];
      row[x * 4 + 3] = 255;
    }
  }
}

int mv_compose(const mv_picture *picture, const uint8_t *source, int source_width, int source_height, size_t source_stride,
               uint8_t *out, size_t out_stride) {
  int width = picture->width, height = picture->height;
  if (width > SIDE_LIMIT || height > SIDE_LIMIT || picture->canvas_width > SIDE_LIMIT * 4 ||
      picture->canvas_height > SIDE_LIMIT * 4 || source_width < 1 || source_height < 1)
    return -1;
  // sharp's `contain`: one shrink for both sides, the larger, so the picture fits; then centred on the ground.
  double hshrink = (double)source_width / picture->canvas_width, vshrink = (double)source_height / picture->canvas_height;
  double shrink = hshrink > vshrink ? hshrink : vshrink;
  int resized_width = source_width, resized_height = source_height;
  int same = source_width == picture->canvas_width && source_height == picture->canvas_height;
  if (!same) mv_resize_size(source_width, source_height, shrink, shrink, &resized_width, &resized_height);
  int embed_left = (picture->canvas_width - resized_width) / 2, embed_top = (picture->canvas_height - resized_height) / 2;
  // The part of the picture the resized page covers, in the picture's coordinates.
  int x0 = embed_left - picture->left, y0 = embed_top - picture->top;
  int cover_left = x0 > 0 ? x0 : 0, cover_top = y0 > 0 ? y0 : 0;
  int cover_right = x0 + resized_width < width ? x0 + resized_width : width;
  int cover_bottom = y0 + resized_height < height ? y0 + resized_height : height;
  if (cover_right <= cover_left || cover_bottom <= cover_top) {
    fill(out, out_stride, 0, 0, width, height, picture->ground);
  } else {
    fill(out, out_stride, 0, 0, width, cover_top, picture->ground);
    fill(out, out_stride, 0, cover_bottom, width, height - cover_bottom, picture->ground);
    fill(out, out_stride, 0, cover_top, cover_left, cover_bottom - cover_top, picture->ground);
    fill(out, out_stride, cover_right, cover_top, width - cover_right, cover_bottom - cover_top, picture->ground);
    uint8_t *window = out + (size_t)cover_top * out_stride + (size_t)cover_left * 4;
    int window_width = cover_right - cover_left, window_height = cover_bottom - cover_top;
    if (same) {
      for (int y = 0; y < window_height; y++)
        memcpy(window + (size_t)y * out_stride, source + (size_t)(cover_top - y0 + y) * source_stride + (size_t)(cover_left - x0) * 4,
               (size_t)window_width * 4);
    } else if (mv_resize_region(source, source_stride, source_width, source_height, shrink, shrink, cover_left - x0, cover_top - y0,
                                window, out_stride, window_width, window_height)) {
      return -1;
    }
  }
  return mv_blend(picture, out, out_stride);
}

int mv_blend(const mv_picture *picture, uint8_t *out, size_t out_stride) {
  int width = picture->width, height = picture->height;
  for (int i = 0; i < picture->count; i++) {
    const uint8_t *record = picture->sprites + (size_t)i * 12;
    const sprite *entry = find(get32(record));
    if (!entry) return -1;
    blend(entry, (int32_t)get32(record + 4), (int32_t)get32(record + 8), out, out_stride, width, height);
  }
  return 0;
}

// ---- JPEG ------------------------------------------------------------------------------------------------------

int mv_jpeg_size(const uint8_t *jpeg, size_t length, int *width, int *height, int *sequential420) {
  if (length < 4 || jpeg[0] != 0xff || jpeg[1] != 0xd8) return -1;
  size_t at = 2;
  while (at + 4 <= length) {
    if (jpeg[at] != 0xff) return -1;
    uint8_t marker = jpeg[at + 1];
    if (marker == 0xff) {
      at++;
      continue;
    }
    size_t size = (size_t)get16(jpeg + at + 2);
    if (size < 2 || at + 2 + size > length) return -1;
    // SOF0–SOF15, less DHT (C4), JPG (C8) and DAC (CC), which aren't frame headers.
    if (marker >= 0xc0 && marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc) {
      const uint8_t *frame = jpeg + at + 4;
      if (size < 8) return -1;
      *height = get16(frame + 1);
      *width = get16(frame + 3);
      int components = frame[5];
      *sequential420 = (marker == 0xc0 || marker == 0xc1) && components == 3 && size >= 8 + 9 && frame[7] == 0x22 &&
                       frame[10] == 0x11 && frame[13] == 0x11;
      return *width > 0 && *height > 0 ? 0 : -1;
    }
    if (marker == 0xda) return -1;
    at += 2 + size;
  }
  return -1;
}

// ---- 4:2:0 to BGRA ---------------------------------------------------------------------------------------------

/** One output row's column sums of the chroma rows nearest it, 3·near + far, de-interleaved, edges repeated. */
static void column_sums(const uint8_t *restrict near, const uint8_t *restrict far, int chroma_width, int16_t *restrict cb,
                        int16_t *restrict cr) {
  for (int c = 0; c < chroma_width; c++) {
    cb[c + 1] = (int16_t)(near[2 * c] * 3 + far[2 * c]);
    cr[c + 1] = (int16_t)(near[2 * c + 1] * 3 + far[2 * c + 1]);
  }
  cb[0] = cb[1];
  cr[0] = cr[1];
  cb[chroma_width + 1] = cb[chroma_width];
  cr[chroma_width + 1] = cr[chroma_width];
}

static inline uint8_t clamp255(int value) { return (uint8_t)(value < 0 ? 0 : value > 255 ? 255 : value); }

/** libjpeg's YCbCr to RGB (jdcolor.c): 16-bit fixed point, rounded, written B,G,R,A. */
static inline void ycc_pixel(uint8_t *restrict out, int y, int cb, int cr) {
  cb -= 128;
  cr -= 128;
  out[0] = clamp255(y + ((116130 * cb + 32768) >> 16));
  out[1] = clamp255(y + ((-22554 * cb - 46802 * cr + 32768) >> 16));
  out[2] = clamp255(y + ((91881 * cr + 32768) >> 16));
  out[3] = 255;
}

int mv_ycc420_to_bgra(const uint8_t *luma, size_t luma_stride, const uint8_t *chroma, size_t chroma_stride, int width,
                       int height, uint8_t *out, size_t out_stride) {
  int chroma_width = (width + 1) / 2, chroma_height = (height + 1) / 2;
  int16_t *cb = malloc(sizeof(int16_t) * (size_t)(chroma_width + 2) * 2);
  if (!cb) return -1;
  int16_t *cr = cb + chroma_width + 2;
  for (int y = 0; y < height; y++) {
    // libjpeg's h2v2 "fancy" upsampling: an even row leans on the chroma row above, an odd one on the row below.
    int near = y / 2, far = y & 1 ? near + 1 : near - 1;
    if (far < 0) far = 0;
    if (far > chroma_height - 1) far = chroma_height - 1;
    column_sums(chroma + (size_t)near * chroma_stride, chroma + (size_t)far * chroma_stride, chroma_width, cb, cr);
    const uint8_t *restrict row = luma + (size_t)y * luma_stride;
    uint8_t *restrict pixels = out + (size_t)y * out_stride;
    for (int c = 0; c < width / 2; c++) {
      int b3 = cb[c + 1] * 3, r3 = cr[c + 1] * 3;
      ycc_pixel(pixels + 8 * c, row[2 * c], (b3 + cb[c] + 8) >> 4, (r3 + cr[c] + 8) >> 4);
      ycc_pixel(pixels + 8 * c + 4, row[2 * c + 1], (b3 + cb[c + 2] + 7) >> 4, (r3 + cr[c + 2] + 7) >> 4);
    }
    if (width & 1) {
      int c = width / 2;
      ycc_pixel(pixels + 8 * c, row[2 * c], (cb[c + 1] * 3 + cb[c] + 8) >> 4, (cr[c + 1] * 3 + cr[c] + 8) >> 4);
    }
  }
  free(cb);
  return 0;
}
