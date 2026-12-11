/*
 * sharp's resize of an opaque picture, bit for bit. See scale.h for what it covers.
 *
 * Written fresh from the algorithm libvips 8.18 uses (vips_resize: reducev then reduceh for a reduce, affine with the
 * bicubic interpolator for an enlargement), not copied from its LGPL sources. Every rounding step decides a pixel, so
 * each one below names the libvips step it reproduces.
 */
#include "scale.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

/* Positions are quantized to 1/64 pixel (VIPS_TRANSFORM_SCALE); coefficients to 1/4096 (VIPS_INTERPOLATE_SCALE). */
#define POSITIONS 64
#define COEFF_SHIFT 12
#define COEFF_ONE (1 << COEFF_SHIFT)
#define COEFF_ROUND (1 << (COEFF_SHIFT - 1))
#define MAX_POINTS 32

/*
 * A reduce computes each output row's source position by stepping from the start of the strip of rows libvips asked
 * for at once, so a position depends on where its strip began. sharp given a JPEG puts libvips's sequential line
 * cache after reducev, which asks for 10-row strips aligned to the image's rows. sharp given raw pixels asks for
 * 16-row strips starting at the top of the extracted window instead: build with -DMV_RESIZE_ROW_STRIP=16
 * -DMV_RESIZE_ROW_STRIP_FROM_TOP=1 to match that. Recording frames reach sharp as JPEGs.
 */
#ifndef MV_RESIZE_ROW_STRIP
#define MV_RESIZE_ROW_STRIP 10
#endif
#ifndef MV_RESIZE_ROW_STRIP_FROM_TOP
#define MV_RESIZE_ROW_STRIP_FROM_TOP 0
#endif

/* Cubic taps reach two pixels past either edge; padded rows let the inner loop read them without clamping. */
#define CUBIC_PAD 3

static uint8_t *scratch;
static size_t scratch_size;

static void *scratch_get(size_t size) {
  if (size > scratch_size) {
    uint8_t *grown = realloc(scratch, size);
    if (!grown) return NULL;
    scratch = grown;
    scratch_size = size;
  }
  return scratch;
}

static size_t align16(size_t n) { return (n + 15) & ~(size_t)15; }

/* A product rounded to double on its own. A compiler may fuse a * b + c into one fma, which rounds once and can move
   a position across a 1/128 boundary. Where libvips rounds the product first these few per-row and per-column steps
   call this, and where its build fuses them they call fma(), whatever -ffp-contract this file is built with. */
static double product(double a, double b) {
  volatile double p = a * b;
  return p;
}

static int clamp_index(int i, int n) { return i < 0 ? 0 : i >= n ? n - 1 : i; }
static uint8_t clamp_byte(int32_t v) { return (uint8_t)(v < 0 ? 0 : v > 255 ? 255 : v); }

/* libvips truncates a position times 128, then rounds the odd half up to pick one of 65 masks. */
static int position_table(double position) {
  return (((int)(position * (POSITIONS * 2)) & (POSITIONS * 2 - 1)) + 1) >> 1;
}

/* ---- sizes ---- */

typedef enum { AXIS_COPY, AXIS_REDUCE, AXIS_ENLARGE } axis_kind;

typedef struct {
  axis_kind kind;
  int in, out;
  double shrink, offset; /* reduce: the factor libvips's reduce sees, and its origin offset */
  int points;            /* reduce: lanczos3 taps */
  double scale;          /* enlarge: the affine scale */
} axis_plan;

/* One axis of vips_resize: keep at least 1 px, reduce by 1 / scale if scale < 1, enlarge if scale > 1. */
static int plan_axis(int in, double shrink, axis_plan *plan) {
  double scale = 1.0 / shrink;
  if (scale < 1.0 / in) scale = 1.0 / in;
  memset(plan, 0, sizeof *plan);
  plan->in = in;
  plan->out = in;
  if (scale < 1.0) {
    double reduce = 1.0 / scale;
    /* vips_reduce[hv]: the size rounds to nearest; the origin moves in by half the pixels invented or dropped. */
    int out = (int)((double)in / reduce + 0.5);
    if (out <= 0) return -1;
    /* A reduce of 4 or more starts with an integer box shrink (reduce gap 2), which isn't ported. */
    if ((int)floor((double)in / out / 2.0) > 1) return -1;
    plan->out = out;
    if (reduce == 1.0) return 0;
    plan->kind = AXIS_REDUCE;
    plan->shrink = reduce;
    plan->offset = (1 + fma((double)out, reduce, -(double)in)) / 2.0 - 1;
    plan->points = 2 * (int)rint(3 * reduce) + 1;
    if (plan->points > MAX_POINTS) return -1;
  } else if (scale > 1.0) {
    plan->kind = AXIS_ENLARGE;
    plan->scale = scale;
  }
  return 0;
}

static int plan_resize(int sw, int sh, double hshrink, double vshrink, axis_plan *h, axis_plan *v) {
  if (sw <= 0 || sh <= 0 || !(hshrink > 0) || !(vshrink > 0)) return -1;
  if (plan_axis(sw, hshrink, h) || plan_axis(sh, vshrink, v)) return -1;
  int enlarge = h->kind == AXIS_ENLARGE || v->kind == AXIS_ENLARGE;
  if (enlarge && (h->kind == AXIS_REDUCE || v->kind == AXIS_REDUCE)) return -1;
  if (enlarge) {
    /* One affine for both axes; an axis that doesn't grow gets scale 1. Its size maps the input's far corner and
       rounds to nearest. */
    axis_plan *axes[2] = {h, v};
    for (int i = 0; i < 2; i++) {
      if (axes[i]->kind != AXIS_ENLARGE) axes[i]->scale = 1.0;
      axes[i]->kind = AXIS_ENLARGE;
      axes[i]->out = (int)(product(axes[i]->scale, axes[i]->in) + 0.5);
    }
  }
  return 0;
}

void mv_resize_size(int source_width, int source_height, double hshrink, double vshrink, int *width, int *height) {
  axis_plan h, v;
  if (plan_resize(source_width, source_height, hshrink, vshrink, &h, &v)) {
    *width = 0;
    *height = 0;
    return;
  }
  *width = h.out;
  *height = v.out;
}

/* ---- lanczos3 reduce: vips_reducev, then vips_reduceh ---- */

static double sinc(double x) {
  if (x == 0.0) return 1.0;
  x = x * 3.14159265358979323846;
  return sin(x) / x;
}

static double lanczos3(double x) { return x >= -3 && x <= 3 ? sinc(x) * sinc(x / 3) : 0.0; }

/* 65 masks, one per 1/64 sub-pixel position: lanczos3 stretched by the shrink, normalised in double, truncated to
   12-bit fixed point. */
static void reduce_tables(const axis_plan *plan, int16_t tables[POSITIONS + 1][MAX_POINTS]) {
  int n = plan->points;
  for (int t = 0; t <= POSITIONS; t++) {
    double c[MAX_POINTS];
    double x = (float)t / POSITIONS;
    double half = x + n / 2.0 - 1;
    double sum = 0.0;
    for (int i = 0; i < n; i++) {
      c[i] = lanczos3((i - half) / plan->shrink);
      sum += c[i];
    }
    for (int i = 0; i < n; i++) tables[t][i] = (int16_t)(c[i] / sum * COEFF_ONE);
  }
}

/* The source position of output index `first`, where a strip starts: (first + 0.5) * shrink - 0.5 - offset, with the
   multiply-subtract fused as libvips's build does. Later indices in the strip add the shrink. */
static double reduce_start(const axis_plan *plan, int first) {
  return fma(first + 0.5, plan->shrink, -0.5) - plan->offset;
}

/* Vertical lanczos over len bytes: sum c[i] * row_i, rounded, clamped. 16 bytes at a time so it vectorizes. */
static void reduce_rows(const uint8_t *const *rows, const int16_t *c, int n, int len, uint8_t *restrict out) {
  int x = 0;
  for (; x + 16 <= len; x += 16) {
    int32_t acc[16];
    for (int k = 0; k < 16; k++) acc[k] = COEFF_ROUND;
    for (int i = 0; i < n; i++) {
      const uint8_t *restrict r = rows[i] + x;
      int32_t ci = c[i];
      for (int k = 0; k < 16; k++) acc[k] += ci * r[k];
    }
    for (int k = 0; k < 16; k++) out[x + k] = clamp_byte(acc[k] >> COEFF_SHIFT);
  }
  for (; x < len; x++) {
    int32_t acc = COEFF_ROUND;
    for (int i = 0; i < n; i++) acc += c[i] * rows[i][x];
    out[x] = clamp_byte(acc >> COEFF_SHIFT);
  }
}

/* Horizontal lanczos for one output row. Each column's taps start at line + start[x], already padded at the edges. */
static void reduce_columns(const uint8_t *restrict line, const int32_t *restrict start, const int16_t *restrict coeffs,
                           int n, int width, uint8_t *restrict out) {
  for (int x = 0; x < width; x++) {
    const uint8_t *restrict p = line + start[x];
    const int16_t *restrict c = coeffs + (size_t)x * MAX_POINTS;
    int32_t s[4] = {COEFF_ROUND, COEFF_ROUND, COEFF_ROUND, COEFF_ROUND};
    for (int i = 0; i < n; i++)
      for (int ch = 0; ch < 4; ch++) s[ch] += c[i] * p[4 * i + ch];
    out[4 * x] = clamp_byte(s[0] >> COEFF_SHIFT);
    out[4 * x + 1] = clamp_byte(s[1] >> COEFF_SHIFT);
    out[4 * x + 2] = clamp_byte(s[2] >> COEFF_SHIFT);
    out[4 * x + 3] = 255;
  }
}

static int resize_reduce(const uint8_t *source, size_t source_stride, const axis_plan *h, const axis_plan *v,
                         int left, int top, uint8_t *out, size_t out_stride, int out_width, int out_height) {
  static int16_t htab[POSITIONS + 1][MAX_POINTS], vtab[POSITIONS + 1][MAX_POINTS];
  int hn = h->kind == AXIS_REDUCE ? h->points : 1;
  int vn = v->kind == AXIS_REDUCE ? v->points : 1;
  if (h->kind == AXIS_REDUCE) reduce_tables(h, htab);
  else htab[0][0] = COEFF_ONE;
  if (v->kind == AXIS_REDUCE) reduce_tables(v, vtab);
  else vtab[0][0] = COEFF_ONE;
  /* libvips pads its input by ceil(n/2)-1 copied pixels, so tap 0 sits that far before int(position). */
  int hpad = (hn + 1) / 2 - 1, vpad = (vn + 1) / 2 - 1;

  /* Scratch: per-column tap offsets and masks, then one vertically reduced row. Taps never reach more than the kernel
     width past either edge, which bounds that row. */
  int sw = h->in, sh = v->in;
  size_t starts_bytes = align16((size_t)out_width * sizeof(int32_t));
  size_t coeffs_bytes = align16((size_t)out_width * MAX_POINTS * sizeof(int16_t));
  size_t line_bytes = align16(((size_t)sw + 4 * MAX_POINTS) * 4);
  uint8_t *base = scratch_get(starts_bytes + coeffs_bytes + line_bytes);
  if (!base) return -1;
  int32_t *starts = (int32_t *)base;
  int16_t *coeffs = (int16_t *)(base + starts_bytes);
  uint8_t *line = base + starts_bytes + coeffs_bytes;

  /* Columns: reduceh steps its position across each row of the window from the window's left edge. */
  double X = h->kind == AXIS_REDUCE ? reduce_start(h, left) : 0;
  int lo = 0, hi = 0;
  for (int x = 0; x < out_width; x++) {
    int first = left + x, table = 0;
    if (h->kind == AXIS_REDUCE) {
      first = (int)X - hpad;
      table = position_table(X);
      X += h->shrink;
    }
    starts[x] = first;
    memcpy(coeffs + (size_t)x * MAX_POINTS, htab[table], sizeof htab[0]);
    if (x == 0 || first < lo) lo = first;
    if (x == 0 || first + hn - 1 > hi) hi = first + hn - 1;
  }
  if (lo < -2 * MAX_POINTS || hi >= sw + 2 * MAX_POINTS) return -1;
  for (int x = 0; x < out_width; x++) starts[x] = (starts[x] - lo) * 4;
  int c0 = clamp_index(lo, sw), c1 = clamp_index(hi, sw);

  const uint8_t *rows[MAX_POINTS];
  double Y = 0;
  for (int y = 0; y < out_height; y++) {
    int oy = top + y;
    const int16_t *cy = vtab[0];
    int first = oy;
    if (v->kind == AXIS_REDUCE) {
      /* reducev restarts its position at each strip of rows and steps by adding the shrink within it. */
      int strip_start = MV_RESIZE_ROW_STRIP_FROM_TOP ? top + (oy - top) / MV_RESIZE_ROW_STRIP * MV_RESIZE_ROW_STRIP
                                                     : oy - oy % MV_RESIZE_ROW_STRIP;
      if (y == 0 || oy == strip_start) {
        Y = reduce_start(v, strip_start);
        for (int k = strip_start; k < oy; k++) Y += v->shrink;
      }
      first = (int)Y - vpad;
      cy = vtab[position_table(Y)];
      Y += v->shrink;
    }
    for (int i = 0; i < vn; i++) rows[i] = source + (size_t)clamp_index(first + i, sh) * source_stride + (size_t)c0 * 4;
    uint8_t *mid = line + (size_t)(c0 - lo) * 4;
    reduce_rows(rows, cy, vn, (c1 - c0 + 1) * 4, mid);
    for (int x = lo; x < c0; x++) memcpy(line + (size_t)(x - lo) * 4, mid, 4);
    for (int x = c1 + 1; x <= hi; x++) memcpy(line + (size_t)(x - lo) * 4, line + (size_t)(c1 - lo) * 4, 4);
    reduce_columns(line, starts, coeffs, hn, out_width, out + (size_t)y * out_stride);
  }
  return 0;
}

/* ---- bicubic enlarge: vips_affine with the "bicubic" interpolator, idx = idy = 0.5, extend copy ---- */

/* Catmull-Rom weights for an offset x in [0, 1], in libvips's order of operations. */
static void catmull(double c[4], double x) {
  double cr1 = 1. - x;
  double cr2 = -.5 * x;
  double cr3 = cr1 * cr2;
  double cone = cr1 * cr3;
  double cfou = x * cr3;
  double cr4 = cfou - cone;
  c[0] = cone;
  c[1] = cr1 - cone + cr4;
  c[2] = x - cfou - cr4;
  c[3] = cfou;
}

/* The affine's inverse for scales (a, d) is (1 / (a * d)) * d, not 1 / a. */
static double inverse_scale(double this_axis, double other_axis) { return 1.0 / (this_axis * other_axis) * other_axis; }

/* A source position in libvips's padded input (2 pixels of copied edge before pixel 0): the first of the 4 taps in
   source pixels, and the mask. Returns 0 outside [1, in + 1], where vips_affine paints its background. */
static int cubic_position(double p, int in, int *first, int *table) {
  int f = (int)floor(p);
  if (f < 1 || f > in + 1) return 0;
  *first = (int)p - 3;
  *table = position_table(p);
  return 1;
}

/* One source row's horizontal Catmull-Rom sums, rounded to 12 bits as libvips rounds them before the vertical sum.
   Each output column reads 4 consecutive pixels from the padded row at start[x]. */
static void cubic_columns(const uint8_t *restrict padded, const int32_t *restrict start,
                          const int16_t *restrict coeffs, int width, int16_t *restrict out) {
  for (int x = 0; x < width; x++) {
    const uint8_t *restrict p = padded + start[x];
    const int16_t *restrict c = coeffs + 4 * x;
    for (int ch = 0; ch < 4; ch++)
      out[4 * x + ch] =
          (int16_t)((c[0] * p[ch] + c[1] * p[4 + ch] + c[2] * p[8 + ch] + c[3] * p[12 + ch] + COEFF_ROUND) >>
                    COEFF_SHIFT);
  }
}

/* The vertical Catmull-Rom sum of 4 rounded rows, clamped; the fourth byte of each pixel is opaque. */
static void cubic_rows(const int16_t *restrict l0, const int16_t *restrict l1, const int16_t *restrict l2,
                       const int16_t *restrict l3, const int *cy, int n, uint8_t *restrict out) {
  int32_t c0 = cy[0], c1 = cy[1], c2 = cy[2], c3 = cy[3];
  for (int i = 0; i < n; i++) {
    int32_t s = (c0 * l0[i] + c1 * l1[i] + c2 * l2[i] + c3 * l3[i] + COEFF_ROUND) >> COEFF_SHIFT;
    out[i] = (i & 3) == 3 ? 255 : clamp_byte(s);
  }
}

static int resize_enlarge(const uint8_t *source, size_t source_stride, const axis_plan *h, const axis_plan *v,
                          int left, int top, uint8_t *out, size_t out_stride, int out_width, int out_height) {
  int ctab[POSITIONS + 1][4];
  for (int t = 0; t <= POSITIONS; t++) {
    double c[4];
    catmull(c, (float)t / POSITIONS);
    for (int i = 0; i < 4; i++) ctab[t][i] = (int)(c[i] * COEFF_ONE);
  }
  int sw = h->in, sh = v->in;
  double ia = inverse_scale(h->scale, v->scale);
  double id = inverse_scale(v->scale, h->scale);

  size_t starts_bytes = align16((size_t)out_width * sizeof(int32_t));
  size_t coeffs_bytes = align16((size_t)out_width * 4 * sizeof(int16_t));
  size_t inside_bytes = align16((size_t)out_width);
  size_t padded_bytes = align16(((size_t)sw + 2 * CUBIC_PAD) * 4);
  size_t line_bytes = align16((size_t)out_width * 4 * sizeof(int16_t));
  uint8_t *base = scratch_get(starts_bytes + coeffs_bytes + inside_bytes + padded_bytes + 4 * line_bytes);
  if (!base) return -1;
  int32_t *starts = (int32_t *)base;
  int16_t *coeffs = (int16_t *)(base + starts_bytes);
  uint8_t *inside = base + starts_bytes + coeffs_bytes;
  uint8_t *padded = inside + inside_bytes;
  int16_t *lines[4];
  for (int i = 0; i < 4; i++) lines[i] = (int16_t *)(padded + padded_bytes + i * line_bytes);
  int line_row[4] = {-1, -1, -1, -1};

  /* Columns: the affine maps output x to ia * x + 0.5 + 1 in the padded input and steps by adding ia across the
     window from its left edge. */
  double X = product(ia, left) + 0.5 + 1.0;
  int any_outside = 0;
  for (int x = 0; x < out_width; x++) {
    int first = 0, table = 0;
    inside[x] = (uint8_t)cubic_position(X, sw, &first, &table);
    any_outside |= !inside[x];
    /* Taps run from first to first + 3, within [-2, sw + 1]: inside the padded row. */
    starts[x] = clamp_index(first + CUBIC_PAD, sw + CUBIC_PAD) * 4;
    for (int i = 0; i < 4; i++) coeffs[4 * x + i] = (int16_t)ctab[table][i];
    X += ia;
  }

  for (int y = 0; y < out_height; y++) {
    uint8_t *restrict o = out + (size_t)y * out_stride;
    /* Rows: computed afresh for each output row. */
    int first, table;
    if (!cubic_position(product(id, top + y) + 0.5 + 1.0, sh, &first, &table)) {
      for (int x = 0; x < out_width; x++) {
        o[4 * x] = o[4 * x + 1] = o[4 * x + 2] = 0;
        o[4 * x + 3] = 255;
      }
      continue;
    }
    const int16_t *tap_line[4];
    for (int j = 0; j < 4; j++) {
      int r = clamp_index(first + j, sh);
      int slot = r & 3;
      if (line_row[slot] != r) {
        const uint8_t *row = source + (size_t)r * source_stride;
        memcpy(padded + CUBIC_PAD * 4, row, (size_t)sw * 4);
        for (int k = 0; k < CUBIC_PAD; k++) {
          memcpy(padded + k * 4, row, 4);
          memcpy(padded + ((size_t)sw + CUBIC_PAD + k) * 4, row + ((size_t)sw - 1) * 4, 4);
        }
        cubic_columns(padded, starts, coeffs, out_width, lines[slot]);
        line_row[slot] = r;
      }
      tap_line[j] = lines[slot];
    }
    cubic_rows(tap_line[0], tap_line[1], tap_line[2], tap_line[3], ctab[table], out_width * 4, o);
    if (any_outside)
      for (int x = 0; x < out_width; x++)
        if (!inside[x]) o[4 * x] = o[4 * x + 1] = o[4 * x + 2] = 0;
  }
  return 0;
}

int mv_resize_region(const uint8_t *source, size_t source_stride, int source_width, int source_height, double hshrink,
                     double vshrink, int left, int top, uint8_t *out, size_t out_stride, int out_width, int out_height) {
  axis_plan h, v;
  if (!source || !out || plan_resize(source_width, source_height, hshrink, vshrink, &h, &v)) return -1;
  if (out_width <= 0 || out_height <= 0 || left < 0 || top < 0 || left > h.out - out_width ||
      top > v.out - out_height || source_stride < (size_t)source_width * 4 || out_stride < (size_t)out_width * 4)
    return -1;
  if (h.kind == AXIS_ENLARGE)
    return resize_enlarge(source, source_stride, &h, &v, left, top, out, out_stride, out_width, out_height);
  return resize_reduce(source, source_stride, &h, &v, left, top, out, out_stride, out_width, out_height);
}
