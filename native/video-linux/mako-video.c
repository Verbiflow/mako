// mako-video: Mako's live video encoder on Linux, without FFmpeg.
//
// It captures an X11 display, or one window through XComposite (so whatever covers the window never shows), only
// when XDamage says its pixels changed, or it takes pictures on its input (JPEG, or raw RGB/RGBA as a recording draws
// them). It scales them to the viewers' box and encodes H.264 with OpenH264 (BSD-2-Clause); libyuv converts and scales,
// libjpeg-turbo decodes. With nothing changing it sleeps in poll(): no frame, no CPU.
//
// On Wayland, where no client may read another's pixels, a build with MAKO_PORTAL (GIO and PipeWire, which
// scripts/build-video-helper.mjs adds where they are installed) asks xdg-desktop-portal's ScreenCast for a monitor or
// a window. The portal asks the person once; its restore token, kept in --restore's file, lets later sessions start
// without asking again until they revoke it. The compositor sends a PipeWire buffer only when the picture changed,
// and a buffer whose damage is empty (a cursor that moved, with the cursor hidden) is not encoded.
//
//   mako-video display [options]        the whole X screen ($DISPLAY)
//   mako-video window <xid> [options]   one window, by its X id
//   mako-video portal [options]         what the person shares through the ScreenCast portal (Wayland)
//   mako-video frames [options]         the pictures on its input
//   mako-video draw [options]           the pictures on its input as `frames` takes them, each written out as raw RGB
//                                       instead of encoded (u32 length, u16 width, u16 height, u32 sequence, then the
//                                       bytes): what a recording's composed pictures look like, for checks
//   mako-video poster <out.jpg> [--box WxH] [--picture first|last]
//                                       the first picture of the H.264 on its input ('V' units), as a JPEG that
//                                       fits the box: a video's poster, with no FFmpeg; exits 0 once it is written.
//                                       With `--picture last`, the last one, once its input ends.
//   mako-video composite [options]      a recording's own H.264 under the transparent pictures on its input (its pointer):
//                                       each 'F' sprite layout or RGBA sheet is drawn over the newest 'V' unit decoded before it
//   options: --fps N (30)  --bitrate BPS (from the size)  --box WxH (none)  --keyint N (0: only when asked)
//            --quality Q (0–100: a constant quantizer for recordings, instead of a bitrate)  --threads N (from the size)
//            --content screen (OpenH264's screen-content tools: fewer bits, more CPU; default camera)
//   portal:  --types monitor|window|any (monitor)  --restore <file> (the restore token, read and rewritten, 0600)
//            --consent-ms N (120000: how long the person has to answer the portal's dialog)
//            --cursor embedded (the pointer drawn into the picture, for a recording; hidden otherwise)
//            --still screenshot (a compositor that sends a frame only on damage, wlroots': when no buffer comes within
//            400 ms of connecting, the Screenshot portal's picture of the screen is the first frame, so a view or a
//            recording opened on a still screen isn't blank; `screenshot-always` takes it whatever came, to check it)
//   `mako-video features` prints what this build captures and composes, as JSON.
//
// stdout: each unit as a 4-byte big-endian length, then a ControlVideoPacket (packages/control-runtime/src/contracts/
// control-video.ts): version 1, the kind, the picture's size, the avcC on a key unit, the source frame's sequence
// and capture time, then the H.264 as length-prefixed NAL units.
// stdin: commands, each a type byte and a 4-byte big-endian length, then that many bytes:
//   'K' (0)    the next unit is a key frame, of the picture shown now if nothing changes
//   'B' (4)    the viewers' box: u16 width, u16 height; 0 0 for the source's own size
//   'R' (4)    the bitrate, u32 bits a second
//   'F' (13+)  a picture (frames, draw and composite): u8 format (0 JPEG, 1 RGB, 2 RGBA), u32 sequence, f64 capture time in ms
//              since 1970, then for RGB and RGBA u16 width and u16 height, then the bytes. Format 3 is a recording's
//              picture to compose from its screencast's JPEG and the sprites it was given, format 4 the last picture
//              again at a later time (native/video-composite/composite.h)
//   'S', 'X'   frames, draw and composite: a sprite for composed pictures kept, and let go (composite.h)
//   'V' (3+)   composite only: one unit of the video underneath, u16 avcC length, the avcC (a key unit's), then the
//              unit as length-prefixed NAL units, as a ControlVideoPacket carries them
// The end of stdin ends it. A source that went away ends it with "ended: <why>" on stderr; the last line on stderr is
// always a JSON summary.
#define _GNU_SOURCE
#include <errno.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/shm.h>
#include <time.h>
#include <unistd.h>

#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XShm.h>
#include <X11/extensions/Xcomposite.h>
#include <X11/extensions/Xdamage.h>
#include <libyuv.h>
#include <turbojpeg.h>
#include <wels/codec_api.h>

#include "composite.h"

#ifdef MAKO_PORTAL
#include <fcntl.h>
#include <gio/gio.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <gio/gunixfdlist.h>
#include <linux/dma-buf.h>
#include <pipewire/pipewire.h>
#include <spa/buffer/meta.h>
#include <spa/param/video/format-utils.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#endif

#define LIMIT 4096
#define DESCRIPTION_LIMIT 4096
#define SAMPLES 65536

static double now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}
static double wall_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_REALTIME, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}
static int compare(const void *a, const void *b) {
  double x = *(const double *)a, y = *(const double *)b;
  return x < y ? -1 : x > y;
}

// ---- options and state ----------------------------------------------------------------------------------------

static struct {
  enum { DISPLAY_SOURCE, WINDOW_SOURCE, FRAMES_SOURCE, DRAW_SOURCE, PORTAL_SOURCE, COMPOSITE_SOURCE, POSTER_SOURCE } source;
  const char *poster;
  int poster_last;
  Window window;
  int fps, bitrate, keyint, quality, threads, screen;
  int box_width, box_height;
  // The portal's source types (1 monitor, 2 window), its token file and how long the person has to answer.
  unsigned types;
  const char *restore;
  int consent_ms, still_screenshot, embed_cursor;
} options = { .fps = 30, .types = 1, .consent_ms = 120000 };

static struct {
  // buffers: what PipeWire sent; unchanged: those not encoded, as their damage was empty or their picture the same.
  long frames, bytes, damage, keys, buffers, unchanged;
  double started, capture[SAMPLES], encode[SAMPLES];
} stats;

static const char *ended;
static volatile sig_atomic_t stopping;

// ---- output -------------------------------------------------------------------------------------------------

static void put16(uint8_t *p, unsigned v) { p[0] = v >> 8; p[1] = v; }
static void put32(uint8_t *p, uint32_t v) { p[0] = v >> 24; p[1] = v >> 16; p[2] = v >> 8; p[3] = v; }
static uint32_t get32(const uint8_t *p) { return (uint32_t)p[0] << 24 | p[1] << 16 | p[2] << 8 | p[3]; }

static int write_all(const uint8_t *data, size_t length) {
  while (length) {
    ssize_t n = write(1, data, length);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) return -1;
    data += n;
    length -= n;
  }
  return 0;
}

static uint8_t *packet;
static size_t packet_capacity;

/** One ControlVideoPacket, with its length before it. */
static int emit(int key, int width, int height, const uint8_t *description, int description_length, uint32_t sequence,
                double captured_at, const uint8_t *data, size_t data_length) {
  size_t length = 24 + description_length + data_length;
  if (packet_capacity < 4 + length) {
    packet_capacity = 4 + length + 65536;
    packet = realloc(packet, packet_capacity);
  }
  uint8_t *p = packet;
  put32(p, length);
  p += 4;
  p[0] = 1;
  p[1] = key ? 1 : 0;
  put16(p + 2, width);
  put16(p + 4, height);
  put16(p + 6, description_length);
  put32(p + 8, sequence);
  uint64_t bits;
  memcpy(&bits, &captured_at, 8);
  for (int i = 0; i < 8; i++) p[12 + i] = bits >> (56 - 8 * i);
  put32(p + 20, data_length);
  memcpy(p + 24, description, description_length);
  memcpy(p + 24 + description_length, data, data_length);
  stats.bytes += length;
  return write_all(packet, 4 + length);
}

// ---- the encoder --------------------------------------------------------------------------------------------

static ISVCEncoder *encoder;
static int encoded_width, encoded_height;
static int force_key = 1;
static uint8_t *units;
static size_t units_capacity;

/** The bitrate a size and rate get unless told otherwise: what live video spends (`liveVideoBitrate`). */
static int default_bitrate(int width, int height) {
  double bits = (double)width * height * options.fps * 0.08;
  return (int)fmin(8e6, fmax(4e5, bits));
}

/** Slices, each on its own thread: one per 0.6 megapixels, at most four. */
static int threads_for(int width, int height) {
  if (options.threads) return options.threads;
  int threads = (int)ceil((double)width * height / 600000.0);
  long cores = sysconf(_SC_NPROCESSORS_ONLN);
  if (threads > cores) threads = cores;
  return threads < 1 ? 1 : threads > 4 ? 4 : threads;
}

static void close_encoder(void) {
  if (!encoder) return;
  (*encoder)->Uninitialize(encoder);
  WelsDestroySVCEncoder(encoder);
  encoder = NULL;
}

static int open_encoder(int width, int height) {
  close_encoder();
  if (WelsCreateSVCEncoder(&encoder) || !encoder) return -1;
  SEncParamExt p;
  (*encoder)->GetDefaultParams(encoder, &p);
  int bitrate = options.bitrate ? options.bitrate : default_bitrate(width, height);
  int threads = threads_for(width, height);
  // OpenH264's screen-content mode finds scrolls and spends a third of the bits on a screen, but runs on one thread at
  // two to three times the cost: 21 ms a 2560×1600 frame against 7 ms with four slices (2 CPUs, no GPU). Live video
  // takes the cheaper encode; a recording, written once and kept, asks for the smaller one.
  p.iUsageType = options.screen ? SCREEN_CONTENT_REAL_TIME : CAMERA_VIDEO_REAL_TIME;
  p.iPicWidth = width;
  p.iPicHeight = height;
  p.fMaxFrameRate = options.fps;
  p.iSpatialLayerNum = 1;
  p.iTemporalLayerNum = 1;
  p.uiIntraPeriod = options.keyint;
  p.eSpsPpsIdStrategy = CONSTANT_ID;
  p.bEnableSSEI = false;
  p.bPrefixNalAddingCtrl = false;
  p.bEnableDenoise = false;
  p.bEnableBackgroundDetection = true;
  p.bEnableAdaptiveQuant = true;
  p.bEnableLongTermReference = false;
  p.iMultipleThreadIdc = threads;
  p.iComplexityMode = LOW_COMPLEXITY;
  SSpatialLayerConfig *layer = &p.sSpatialLayers[0];
  layer->iVideoWidth = width;
  layer->iVideoHeight = height;
  layer->fFrameRate = options.fps;
  layer->uiProfileIdc = PRO_BASELINE;
  if (threads > 1) {
    layer->sSliceArgument.uiSliceMode = SM_FIXEDSLCNUM_SLICE;
    layer->sSliceArgument.uiSliceNum = threads;
  } else {
    layer->sSliceArgument.uiSliceMode = SM_SINGLE_SLICE;
  }
  if (options.quality) {
    // A recording: the same quantizer throughout, so a still picture costs nothing and motion keeps its detail.
    p.iRCMode = RC_OFF_MODE;
    p.bEnableFrameSkip = false;
    // 0–100, as VideoToolbox's quality on a Mac: 85 is QP 21, about what x264's CRF 18 spends on a screen.
    int qp = (int)lround(51 - options.quality * 0.35);
    layer->iDLayerQp = qp < 10 ? 10 : qp > 51 ? 51 : qp;
  } else {
    // Live: the bitrate is a ceiling the encoder keeps by skipping a frame rather than overshooting, which over a
    // reliable link would queue behind the viewer instead. The quantizer's range keeps text readable.
    p.iRCMode = RC_BITRATE_MODE;
    p.bEnableFrameSkip = true;
    p.iTargetBitrate = bitrate;
    p.iMaxBitrate = bitrate;
    layer->iSpatialBitrate = bitrate;
    layer->iMaxSpatialBitrate = bitrate;
    p.iMinQp = 18;
    p.iMaxQp = 42;
  }
  if ((*encoder)->InitializeExt(encoder, &p)) return -1;
  int format = videoFormatI420;
  (*encoder)->SetOption(encoder, ENCODER_OPTION_DATAFORMAT, &format);
  encoded_width = width;
  encoded_height = height;
  force_key = 1;
  return 0;
}

static void set_bitrate(int bitrate) {
  options.bitrate = bitrate;
  if (!encoder || options.quality) return;
  SBitrateInfo target = { SPATIAL_LAYER_ALL, bitrate };
  (*encoder)->SetOption(encoder, ENCODER_OPTION_MAX_BITRATE, &target);
  (*encoder)->SetOption(encoder, ENCODER_OPTION_BITRATE, &target);
}

/** NAL units in Annex B as OpenH264 writes them: each start code's position and the unit after it. */
static const uint8_t *next_nal(const uint8_t *p, const uint8_t *end, size_t *length) {
  while (p + 3 <= end && !(p[0] == 0 && p[1] == 0 && (p[2] == 1 || (p + 4 <= end && p[2] == 0 && p[3] == 1)))) p++;
  if (p + 3 > end) return NULL;
  p += p[2] == 1 ? 3 : 4;
  const uint8_t *q = p;
  while (q + 3 <= end && !(q[0] == 0 && q[1] == 0 && (q[2] == 1 || (q + 4 <= end && q[2] == 0 && q[3] == 1)))) q++;
  if (q + 3 > end) q = end;
  *length = q - p;
  return p;
}

/** Encodes the I420 picture; a unit goes out unless rate control skipped the frame. */
static int encode(uint8_t *y, uint8_t *u, uint8_t *v, uint32_t sequence, double captured_at) {
  SSourcePicture picture = { 0 };
  picture.iColorFormat = videoFormatI420;
  picture.iPicWidth = encoded_width;
  picture.iPicHeight = encoded_height;
  picture.iStride[0] = encoded_width;
  picture.iStride[1] = picture.iStride[2] = encoded_width / 2;
  picture.pData[0] = y;
  picture.pData[1] = u;
  picture.pData[2] = v;
  picture.uiTimeStamp = (long long)(now_ms() - stats.started);
  if (force_key) {
    (*encoder)->ForceIntraFrame(encoder, true);
    force_key = 0;
  }
  SFrameBSInfo info;
  memset(&info, 0, sizeof info);
  double started = now_ms();
  if ((*encoder)->EncodeFrame(encoder, &picture, &info) != cmResultSuccess) return -1;
  if (stats.frames < SAMPLES) stats.encode[stats.frames] = now_ms() - started;
  if (info.eFrameType == videoFrameTypeSkip || info.eFrameType == videoFrameTypeInvalid) {
    // A key frame asked for and skipped is asked for again.
    return 0;
  }
  uint8_t sps[256], pps[256];
  int sps_length = 0, pps_length = 0, key = info.eFrameType == videoFrameTypeIDR;
  size_t length = 0;
  for (int l = 0; l < info.iLayerNum; l++) {
    SLayerBSInfo *layer = &info.sLayerInfo[l];
    size_t total = 0;
    for (int n = 0; n < layer->iNalCount; n++) total += layer->pNalLengthInByte[n];
    if (units_capacity < length + total + 64) {
      units_capacity = length + total + 65536;
      units = realloc(units, units_capacity);
    }
    const uint8_t *p = layer->pBsBuf, *end = layer->pBsBuf + total;
    size_t nal_length;
    for (const uint8_t *nal; (nal = next_nal(p, end, &nal_length)); p = nal + nal_length) {
      int type = nal[0] & 0x1f;
      if (type == 7 && nal_length <= sizeof sps) memcpy(sps, nal, sps_length = nal_length);
      else if (type == 8 && nal_length <= sizeof pps) memcpy(pps, nal, pps_length = nal_length);
      else {
        put32(units + length, nal_length);
        memcpy(units + length + 4, nal, nal_length);
        length += 4 + nal_length;
      }
    }
  }
  if (!length) return 0;
  uint8_t description[DESCRIPTION_LIMIT];
  int description_length = 0;
  if (key) {
    if (!sps_length || !pps_length) return -1;
    uint8_t *d = description;
    d[0] = 1;
    d[1] = sps[1];
    d[2] = sps[2];
    d[3] = sps[3];
    d[4] = 0xff;
    d[5] = 0xe1;
    put16(d + 6, sps_length);
    memcpy(d + 8, sps, sps_length);
    d += 8 + sps_length;
    d[0] = 1;
    put16(d + 1, pps_length);
    memcpy(d + 3, pps, pps_length);
    description_length = d + 3 + pps_length - description;
    stats.keys++;
  }
  stats.frames++;
  return emit(key, encoded_width, encoded_height, description, description_length, sequence, captured_at, units, length);
}

// ---- pictures to I420 at the box's size -------------------------------------------------------------------------

static uint8_t *scaled_argb, *yuv;
static size_t scaled_capacity, yuv_capacity;
/** The last picture encoded, kept so a key frame asked for while nothing changes shows it. */
static int have_picture;
static uint32_t last_sequence;
static double last_captured_at;

static void fit(int width, int height, int *out_width, int *out_height) {
  double scale = 1;
  int box_width = options.box_width ? options.box_width : LIMIT, box_height = options.box_height ? options.box_height : LIMIT;
  if (width > box_width) scale = fmin(scale, (double)box_width / width);
  if (height > box_height) scale = fmin(scale, (double)box_height / height);
  *out_width = ((int)floor(width * scale)) & ~1;
  *out_height = ((int)floor(height * scale)) & ~1;
  if (*out_width < 2) *out_width = 2;
  if (*out_height < 2) *out_height = 2;
}

/** A BGRA picture (X11's and libyuv's "ARGB"), scaled to fit the box and encoded. */
static int encode_argb(const uint8_t *argb, int stride, int width, int height, uint32_t sequence, double captured_at) {
  int out_width, out_height;
  fit(width, height, &out_width, &out_height);
  if ((out_width != encoded_width || out_height != encoded_height || !encoder) && open_encoder(out_width, out_height)) return -1;
  size_t plane = (size_t)out_width * out_height;
  if (yuv_capacity < plane * 3 / 2) yuv = realloc(yuv, yuv_capacity = plane * 3 / 2);
  uint8_t *y = yuv, *u = yuv + plane, *v = u + plane / 4;
  if (out_width == (width & ~1) && out_height == (height & ~1)) {
    ARGBToI420(argb, stride, y, out_width, u, out_width / 2, v, out_width / 2, out_width, out_height);
  } else {
    if (scaled_capacity < plane * 4) scaled_argb = realloc(scaled_argb, scaled_capacity = plane * 4);
    ARGBScale(argb, stride, width, height, scaled_argb, out_width * 4, out_width, out_height, kFilterBox);
    ARGBToI420(scaled_argb, out_width * 4, y, out_width, u, out_width / 2, v, out_width / 2, out_width, out_height);
  }
  have_picture = 1;
  last_sequence = sequence;
  last_captured_at = captured_at;
  return encode(y, u, v, sequence, captured_at);
}

/** The kept picture again, as a key frame. */
static int encode_again(void) {
  if (!have_picture || !encoder) return 0;
  size_t plane = (size_t)encoded_width * encoded_height;
  force_key = 1;
  return encode(yuv, yuv + plane, yuv + plane + plane / 4, last_sequence, last_captured_at);
}

/** The kept picture again at a later time, as any other picture: a recording's slot in which nothing changed. */
static int encode_repeat(uint32_t sequence, double captured_at) {
  if (!have_picture || !encoder) return 0;
  size_t plane = (size_t)encoded_width * encoded_height;
  last_sequence = sequence;
  last_captured_at = captured_at;
  return encode(yuv, yuv + plane, yuv + plane + plane / 4, sequence, captured_at);
}

// ---- X11 capture --------------------------------------------------------------------------------------------

static Display *display;
static Drawable drawable;
static Pixmap pixmap;
static XImage *image;
static XShmSegmentInfo shm;
static int damage_event, source_width, source_height, depth;
static Visual *visual;

static int on_x_error(Display *d, XErrorEvent *e) {
  (void)d;
  if (e->error_code == BadWindow || e->error_code == BadDrawable || e->error_code == BadMatch) ended = "The window closed";
  return 0;
}

static void release_image(void) {
  if (!image) return;
  XShmDetach(display, &shm);
  XDestroyImage(image);
  shmdt(shm.shmaddr);
  image = NULL;
}

/** (Re)names what to read and makes a shared image of its size. */
static int prepare_capture(void) {
  release_image();
  XWindowAttributes attributes;
  Window target = options.source == WINDOW_SOURCE ? options.window : DefaultRootWindow(display);
  if (!XGetWindowAttributes(display, target, &attributes) || ended) {
    ended = "The window closed";
    return -1;
  }
  source_width = attributes.width;
  source_height = attributes.height;
  depth = attributes.depth;
  visual = attributes.visual;
  if (options.source == WINDOW_SOURCE) {
    if (attributes.map_state != IsViewable) return 1;
    if (pixmap) XFreePixmap(display, pixmap);
    pixmap = XCompositeNameWindowPixmap(display, options.window);
    XSync(display, False);
    if (ended) return -1;
    drawable = pixmap;
  } else {
    drawable = target;
  }
  image = XShmCreateImage(display, visual, depth, ZPixmap, NULL, &shm, source_width, source_height);
  if (!image || image->bits_per_pixel != 32) {
    fprintf(stderr, "mako-video: only 24- and 32-bit visuals are captured\n");
    return -1;
  }
  shm.shmid = shmget(IPC_PRIVATE, (size_t)image->bytes_per_line * image->height, IPC_CREAT | 0600);
  shm.shmaddr = image->data = shmat(shm.shmid, 0, 0);
  shm.readOnly = False;
  XShmAttach(display, &shm);
  shmctl(shm.shmid, IPC_RMID, 0);
  XSync(display, False);
  return 0;
}

static uint32_t sequence;

static int capture_and_encode(void) {
  if (!image) return 0;
  double started = now_ms();
  double captured_at = wall_ms();
  if (!XShmGetImage(display, drawable, image, 0, 0, AllPlanes)) {
    if (options.source == WINDOW_SOURCE) return prepare_capture() < 0 ? -1 : 0;
    return -1;
  }
  if (stats.frames < SAMPLES) stats.capture[stats.frames] = now_ms() - started;
  return encode_argb((uint8_t *)image->data, image->bytes_per_line, source_width, source_height, ++sequence, captured_at);
}

// ---- Wayland: the ScreenCast portal and PipeWire --------------------------------------------------------------

#ifdef MAKO_PORTAL
#define PORTAL_NAME "org.freedesktop.portal.Desktop"
#define PORTAL_PATH "/org/freedesktop/portal/desktop"
#define SCREENCAST "org.freedesktop.portal.ScreenCast"

static GDBusConnection *bus;
static struct pw_loop *pw;
static struct pw_context *pw_context;
static struct pw_core *pw_core;
static struct pw_stream *stream;
static struct spa_hook stream_listener;
static struct spa_video_info_raw format;
static int streaming;
/** The newest picture the compositor sent, as BGRA, kept after it's encoded for a key frame or a new box. */
static uint8_t *frame;
static size_t frame_capacity;
static int frame_width, frame_height, frame_fresh, have_frame;
/** One row of an RGBx picture as BGRx, to compare with the kept picture's. */
static uint8_t *row;
static size_t row_capacity;
static double frame_captured_at;

typedef struct {
  int done;
  guint32 code;
  GVariant *results;
} Response;

static void on_response(GDBusConnection *connection, const char *sender, const char *path, const char *interface, const char *signal,
                        GVariant *parameters, gpointer data) {
  (void)connection, (void)sender, (void)path, (void)interface, (void)signal;
  Response *response = data;
  g_variant_get(parameters, "(u@a{sv})", &response->code, &response->results);
  response->done = 1;
}

static int read_input(void);

/** While the portal waits on the person, the end of stdin (the host stopped the video) still ends the helper. */
static gboolean tick(gpointer data) {
  (void)data;
  struct pollfd input = { 0, POLLIN, 0 };
  if (poll(&input, 1, 0) > 0 && input.revents & (POLLIN | POLLHUP | POLLERR) && read_input() < 0) stopping = 1;
  return G_SOURCE_CONTINUE;
}

/**
 * Calls a portal method that answers through a Request object, and waits for its Response: 0 granted, 1 the person
 * declined, 2 anything else. The Request's path is known before the call (its handle token), so no answer is missed.
 */
static int portal_call_on(const char *interface, const char *method, GVariant *parameters, const char *token, int timeout_ms,
                          GVariant **results) {
  char *sender = g_strdup(g_dbus_connection_get_unique_name(bus) + 1);
  for (char *p = sender; *p; p++)
    if (*p == '.') *p = '_';
  char *path = g_strdup_printf("%s/request/%s/%s", PORTAL_PATH, sender, token);
  Response response = { 0 };
  guint subscription = g_dbus_connection_signal_subscribe(bus, PORTAL_NAME, "org.freedesktop.portal.Request", "Response", path, NULL,
                                                          G_DBUS_SIGNAL_FLAGS_NONE, on_response, &response, NULL);
  GError *error = NULL;
  GVariant *reply = g_dbus_connection_call_sync(bus, PORTAL_NAME, PORTAL_PATH, interface, method, parameters, G_VARIANT_TYPE("(o)"),
                                                G_DBUS_CALL_FLAGS_NONE, -1, NULL, &error);
  int code = 2;
  if (!reply) {
    fprintf(stderr, "mako-video: the portal refused %s: %s\n", method, error->message);
    g_error_free(error);
  } else {
    g_variant_unref(reply);
    guint timer = g_timeout_add(100, tick, NULL);
    double deadline = now_ms() + timeout_ms;
    while (!response.done && !stopping && now_ms() < deadline) g_main_context_iteration(NULL, TRUE);
    g_source_remove(timer);
    if (response.done) code = response.code;
    else if (!stopping) ended = "Nobody answered the request to share the screen";
    // Stopped while the portal still waited (on the person, or on its own backend): said, so a capture that ends
    // with no picture names why.
    else fprintf(stderr, "mako-video: stopped while the portal had not answered %s\n", method);
  }
  g_dbus_connection_signal_unsubscribe(bus, subscription);
  g_free(path);
  g_free(sender);
  if (code == 0 && results) *results = response.results;
  else if (response.results) g_variant_unref(response.results);
  return code;
}

static int portal_call(const char *method, GVariant *parameters, const char *token, int timeout_ms, GVariant **results) {
  return portal_call_on(SCREENCAST, method, parameters, token, timeout_ms, results);
}

static guint32 portal_property(const char *name) {
  GVariant *reply = g_dbus_connection_call_sync(bus, PORTAL_NAME, PORTAL_PATH, "org.freedesktop.DBus.Properties", "Get",
                                                g_variant_new("(ss)", SCREENCAST, name), G_VARIANT_TYPE("(v)"), G_DBUS_CALL_FLAGS_NONE, -1, NULL, NULL);
  if (!reply) return 0;
  GVariant *value;
  g_variant_get(reply, "(v)", &value);
  guint32 result = g_variant_is_of_type(value, G_VARIANT_TYPE_UINT32) ? g_variant_get_uint32(value) : 0;
  g_variant_unref(value);
  g_variant_unref(reply);
  return result;
}

static char *read_token(void) {
  if (!options.restore) return NULL;
  char *text = NULL;
  if (!g_file_get_contents(options.restore, &text, NULL, NULL)) return NULL;
  g_strstrip(text);
  if (!*text || strlen(text) > 256) {
    g_free(text);
    return NULL;
  }
  return text;
}

/** The new token replaces the old one; the file stays the person's alone. */
static void write_token(const char *token) {
  if (!options.restore || !token || !*token) return;
  char *temporary = g_strdup_printf("%s.%d", options.restore, (int)getpid());
  int fd = open(temporary, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  if (fd >= 0) {
    size_t length = strlen(token);
    int written = write(fd, token, length) == (ssize_t)length;
    close(fd);
    if (!written || rename(temporary, options.restore)) unlink(temporary);
  }
  g_free(temporary);
}

/** When a still screen's picture is due, if no buffer came first (`--still screenshot`); 0 when none is. */
static double still_due;

static void on_stream_state(void *data, enum pw_stream_state old, enum pw_stream_state state, const char *error) {
  (void)data, (void)old;
  if (state == PW_STREAM_STATE_STREAMING) streaming = 1;
  if (state == PW_STREAM_STATE_ERROR) {
    fprintf(stderr, "mako-video: PipeWire: %s\n", error ? error : "stream error");
    ended = "Screen sharing stopped";
  } else if (state == PW_STREAM_STATE_UNCONNECTED && streaming) {
    ended = "Screen sharing stopped";
  }
}

static void on_param_changed(void *data, uint32_t id, const struct spa_pod *param) {
  (void)data;
  if (!param || id != SPA_PARAM_Format) return;
  uint32_t media_type, media_subtype;
  if (spa_format_parse(param, &media_type, &media_subtype) < 0 || media_type != SPA_MEDIA_TYPE_video || media_subtype != SPA_MEDIA_SUBTYPE_raw)
    return;
  spa_format_video_raw_parse(param, &format);
  uint8_t buffer[1024];
  struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(buffer, sizeof buffer);
  const struct spa_pod *params[4];
  // Shared memory, or a DMA-BUF this process maps. No modifier is offered, so a compositor that sends a DMA-BUF sends
  // it linear, which a CPU can read; the encoder is on the CPU anyway.
  params[0] = spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_ParamBuffers, SPA_PARAM_Buffers, SPA_PARAM_BUFFERS_dataType,
                                         SPA_POD_CHOICE_FLAGS_Int((1 << SPA_DATA_MemPtr) | (1 << SPA_DATA_MemFd) | (1 << SPA_DATA_DmaBuf)));
  params[1] = spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_ParamMeta, SPA_PARAM_Meta, SPA_PARAM_META_type, SPA_POD_Id(SPA_META_Header),
                                         SPA_PARAM_META_size, SPA_POD_Int(sizeof(struct spa_meta_header)));
  params[2] = spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_ParamMeta, SPA_PARAM_Meta, SPA_PARAM_META_type, SPA_POD_Id(SPA_META_VideoDamage),
                                         SPA_PARAM_META_size,
                                         SPA_POD_CHOICE_RANGE_Int(sizeof(struct spa_meta_region) * 16, sizeof(struct spa_meta_region),
                                                                  sizeof(struct spa_meta_region) * 16));
  params[3] = spa_pod_builder_add_object(&builder, SPA_TYPE_OBJECT_ParamMeta, SPA_PARAM_Meta, SPA_PARAM_META_type, SPA_POD_Id(SPA_META_VideoCrop),
                                         SPA_PARAM_META_size, SPA_POD_Int(sizeof(struct spa_meta_region)));
  pw_stream_update_params(stream, params, 4);
}

/** Whether a buffer says nothing changed: a damage list whose first region is empty. */
static int undamaged(struct spa_buffer *buffer) {
  struct spa_meta *meta = spa_buffer_find_meta(buffer, SPA_META_VideoDamage);
  if (!meta) return 0;
  struct spa_meta_region *region;
  spa_meta_for_each(region, meta) {
    return !spa_meta_region_is_valid(region);
  }
  return 1;
}

/** Whether two rows of pixels differ only in their fourth byte, which an x format leaves undefined (GNOME fills it). */
static int same_colors(const uint8_t *a, const uint8_t *b, int width) {
  for (int i = 0; i < width; i++, a += 4, b += 4)
    if (a[0] != b[0] || a[1] != b[1] || a[2] != b[2]) return 0;
  return 1;
}

/** The newest buffer, copied as BGRA; older ones queued straight back. Encoding waits for the frame's turn. */
static void on_process(void *data) {
  (void)data;
  struct pw_buffer *newest = NULL, *next;
  while ((next = pw_stream_dequeue_buffer(stream))) {
    if (newest) pw_stream_queue_buffer(stream, newest);
    newest = next;
  }
  if (!newest) return;
  stats.buffers++;
  struct spa_buffer *buffer = newest->buffer;
  struct spa_data *d = &buffer->datas[0];
  struct spa_meta_header *header = spa_buffer_find_meta_data(buffer, SPA_META_Header, sizeof *header);
  if ((header && header->flags & SPA_META_HEADER_FLAG_CORRUPTED) || !d->chunk || !d->chunk->size || d->chunk->flags & SPA_CHUNK_FLAG_CORRUPTED ||
      (have_frame && undamaged(buffer))) {
    stats.unchanged++;
    pw_stream_queue_buffer(stream, newest);
    return;
  }
  double started = now_ms();
  int width = format.size.width, height = format.size.height, x = 0, y = 0;
  struct spa_meta_region *crop = spa_buffer_find_meta_data(buffer, SPA_META_VideoCrop, sizeof *crop);
  if (crop && spa_meta_region_is_valid(crop) && crop->region.position.x >= 0 && crop->region.position.y >= 0 &&
      crop->region.position.x + crop->region.size.width <= (uint32_t)width && crop->region.position.y + crop->region.size.height <= (uint32_t)height) {
    x = crop->region.position.x;
    y = crop->region.position.y;
    width = crop->region.size.width;
    height = crop->region.size.height;
  }
  uint8_t *source = d->data, *mapped = NULL;
  size_t mapped_length = 0;
  if (!source && d->type == SPA_DATA_DmaBuf) {
    mapped_length = d->maxsize + d->mapoffset;
    mapped = mmap(NULL, mapped_length, PROT_READ, MAP_SHARED, d->fd, 0);
    if (mapped == MAP_FAILED) mapped = NULL;
    if (mapped) {
      struct dma_buf_sync sync = { DMA_BUF_SYNC_START | DMA_BUF_SYNC_READ };
      ioctl(d->fd, DMA_BUF_IOCTL_SYNC, &sync);
      source = mapped + d->mapoffset;
    }
  }
  int stride = d->chunk->stride > 0 ? d->chunk->stride : format.size.width * 4;
  if (source && width > 0 && height > 0 && width <= LIMIT * 2 && height <= LIMIT * 2) {
    source += d->chunk->offset + (size_t)y * stride + (size_t)x * 4;
    size_t size = (size_t)width * height * 4, row_bytes = (size_t)width * 4;
    int same_size = have_frame && frame_width == width && frame_height == height, changed = !same_size;
    if (frame_capacity < size) frame = realloc(frame, frame_capacity = size);
    if (row_capacity < row_bytes) row = realloc(row, row_capacity = row_bytes);
    // Row by row, kept only where it differs: some compositors (GNOME's, headless) send buffers at the full rate with
    // no damage list while nothing moves, and an unchanged picture is neither encoded nor sent. libyuv's "ARGB" is
    // B,G,R,A in memory, PipeWire's BGRx; its "ABGR" is R,G,B,A, PipeWire's RGBx.
    int swap = format.format == SPA_VIDEO_FORMAT_RGBx || format.format == SPA_VIDEO_FORMAT_RGBA;
    for (int r = 0; r < height; r++) {
      const uint8_t *line = source + (size_t)r * stride;
      if (swap) {
        ABGRToARGB(line, (int)row_bytes, row, (int)row_bytes, width, 1);
        line = row;
      }
      uint8_t *kept = frame + (size_t)r * row_bytes;
      if (same_size && (!memcmp(kept, line, row_bytes) || same_colors(kept, line, width))) continue;
      memcpy(kept, line, row_bytes);
      changed = 1;
    }
    if (changed) {
      frame_width = width;
      frame_height = height;
      frame_fresh = have_frame = 1;
      frame_captured_at = wall_ms();
      stats.damage++;
      if (stats.frames < SAMPLES) stats.capture[stats.frames] = now_ms() - started;
    } else {
      stats.unchanged++;
    }
  }
  if (mapped) {
    struct dma_buf_sync sync = { DMA_BUF_SYNC_END | DMA_BUF_SYNC_READ };
    ioctl(d->fd, DMA_BUF_IOCTL_SYNC, &sync);
    munmap(mapped, mapped_length);
  }
  pw_stream_queue_buffer(stream, newest);
}

static const struct pw_stream_events stream_events = {
  PW_VERSION_STREAM_EVENTS,
  .state_changed = on_stream_state,
  .param_changed = on_param_changed,
  .process = on_process,
};

/**
 * The portal's session: CreateSession, SelectSources (the restore token, if one was kept), Start (where the person
 * is asked, unless the token stands for their earlier answer), then PipeWire. Returns PipeWire's loop fd, or -1 with
 * `ended` saying why.
 */
static int open_portal(void) {
  GError *error = NULL;
  bus = g_bus_get_sync(G_BUS_TYPE_SESSION, NULL, &error);
  if (!bus) {
    fprintf(stderr, "mako-video: no session bus: %s\n", error->message);
    ended = "This desktop has no session bus for the screen sharing portal";
    return -1;
  }
  guint32 version = portal_property("version"), available = portal_property("AvailableSourceTypes");
  guint32 cursors = portal_property("AvailableCursorModes");
  if (!version) {
    ended = "This desktop has no ScreenCast portal (xdg-desktop-portal and its desktop's backend)";
    return -1;
  }
  guint32 types = options.types & available;
  if (!types) {
    ended = options.types == 2 ? "This desktop's portal can't share a single window" : "This desktop's portal can't share a monitor";
    return -1;
  }
  char token[32], session_token[32];
  snprintf(session_token, sizeof session_token, "mako_video_%d", (int)getpid());
  GVariantBuilder builder;
  g_variant_builder_init(&builder, G_VARIANT_TYPE_VARDICT);
  snprintf(token, sizeof token, "mako_create_%d", (int)getpid());
  g_variant_builder_add(&builder, "{sv}", "handle_token", g_variant_new_string(token));
  g_variant_builder_add(&builder, "{sv}", "session_handle_token", g_variant_new_string(session_token));
  GVariant *results = NULL;
  int code = portal_call("CreateSession", g_variant_new("(a{sv})", &builder), token, 10000, &results);
  if (code) {
    if (!ended && !stopping) ended = "The screen sharing portal didn't open a session";
    return -1;
  }
  const char *session_handle = NULL;
  g_variant_lookup(results, "session_handle", "&s", &session_handle);
  char *session = g_strdup(session_handle);
  g_variant_unref(results);
  if (!session) {
    ended = "The screen sharing portal didn't open a session";
    return -1;
  }

  g_variant_builder_init(&builder, G_VARIANT_TYPE_VARDICT);
  snprintf(token, sizeof token, "mako_select_%d", (int)getpid());
  g_variant_builder_add(&builder, "{sv}", "handle_token", g_variant_new_string(token));
  g_variant_builder_add(&builder, "{sv}", "types", g_variant_new_uint32(types));
  g_variant_builder_add(&builder, "{sv}", "multiple", g_variant_new_boolean(FALSE));
  // Hidden where the portal allows it: in live video the person's pointer is not the agent's. A recording asks for it
  // in the picture (`--cursor embedded`), where the pointer the agent's input moved is the screen's own.
  if (options.embed_cursor && cursors & 2) g_variant_builder_add(&builder, "{sv}", "cursor_mode", g_variant_new_uint32(2));
  else if (cursors & 1) g_variant_builder_add(&builder, "{sv}", "cursor_mode", g_variant_new_uint32(1));
  char *kept = read_token();
  if (version >= 4) {
    // Until the person revokes it, not just for this process: the next session starts without asking again.
    g_variant_builder_add(&builder, "{sv}", "persist_mode", g_variant_new_uint32(2));
    if (kept) g_variant_builder_add(&builder, "{sv}", "restore_token", g_variant_new_string(kept));
  }
  g_free(kept);
  code = portal_call("SelectSources", g_variant_new("(oa{sv})", session, &builder), token, 10000, NULL);
  if (code) {
    if (!ended && !stopping) ended = "The screen sharing portal refused the sources asked for";
    return -1;
  }

  g_variant_builder_init(&builder, G_VARIANT_TYPE_VARDICT);
  snprintf(token, sizeof token, "mako_start_%d", (int)getpid());
  g_variant_builder_add(&builder, "{sv}", "handle_token", g_variant_new_string(token));
  double asked = now_ms();
  code = portal_call("Start", g_variant_new("(osa{sv})", session, "", &builder), token, options.consent_ms, &results);
  if (code) {
    if (!ended && !stopping) ended = code == 1 ? "The person didn't share their screen" : "The screen sharing portal failed to start";
    return -1;
  }
  const char *restore = NULL;
  if (g_variant_lookup(results, "restore_token", "&s", &restore)) write_token(restore);
  GVariant *streams = g_variant_lookup_value(results, "streams", G_VARIANT_TYPE("a(ua{sv})"));
  guint32 node = 0;
  if (streams && g_variant_n_children(streams) > 0) g_variant_get_child(streams, 0, "(u@a{sv})", &node, NULL);
  if (streams) g_variant_unref(streams);
  g_variant_unref(results);
  fprintf(stderr, "mako-video: portal started in %.0f ms (node %u, %s, cursor %s)\n", now_ms() - asked, node, restore ? "token kept" : "no token",
          options.embed_cursor && cursors & 2 ? "embedded" : cursors & 1 ? "hidden" : "as the portal has it");
  if (!node) {
    ended = "The screen sharing portal gave no stream";
    return -1;
  }

  GUnixFDList *fds = NULL;
  g_variant_builder_init(&builder, G_VARIANT_TYPE_VARDICT);
  GVariant *reply = g_dbus_connection_call_with_unix_fd_list_sync(bus, PORTAL_NAME, PORTAL_PATH, SCREENCAST, "OpenPipeWireRemote",
                                                                  g_variant_new("(oa{sv})", session, &builder), G_VARIANT_TYPE("(h)"),
                                                                  G_DBUS_CALL_FLAGS_NONE, -1, NULL, &fds, NULL, &error);
  if (!reply) {
    fprintf(stderr, "mako-video: OpenPipeWireRemote: %s\n", error->message);
    ended = "The screen sharing portal gave no PipeWire connection";
    return -1;
  }
  gint32 handle;
  g_variant_get(reply, "(h)", &handle);
  g_variant_unref(reply);
  int remote = g_unix_fd_list_get(fds, handle, &error);
  g_object_unref(fds);
  if (remote < 0) {
    ended = "The screen sharing portal gave no PipeWire connection";
    return -1;
  }

  pw_init(NULL, NULL);
  pw = pw_loop_new(NULL);
  pw_context = pw_context_new(pw, NULL, 0);
  pw_core = pw_context ? pw_context_connect_fd(pw_context, remote, NULL, 0) : NULL;
  if (!pw_core) {
    ended = "PipeWire refused the screen sharing connection";
    return -1;
  }
  stream = pw_stream_new(pw_core, "mako-video",
                         pw_properties_new(PW_KEY_MEDIA_TYPE, "Video", PW_KEY_MEDIA_CATEGORY, "Capture", PW_KEY_MEDIA_ROLE, "Screen", NULL));
  pw_stream_add_listener(stream, &stream_listener, &stream_events, NULL);
  uint8_t buffer[1024];
  struct spa_pod_builder pod = SPA_POD_BUILDER_INIT(buffer, sizeof buffer);
  const struct spa_pod *params[1];
  params[0] = spa_pod_builder_add_object(
      &pod, SPA_TYPE_OBJECT_Format, SPA_PARAM_EnumFormat, SPA_FORMAT_mediaType, SPA_POD_Id(SPA_MEDIA_TYPE_video), SPA_FORMAT_mediaSubtype,
      SPA_POD_Id(SPA_MEDIA_SUBTYPE_raw), SPA_FORMAT_VIDEO_format,
      SPA_POD_CHOICE_ENUM_Id(5, SPA_VIDEO_FORMAT_BGRx, SPA_VIDEO_FORMAT_BGRx, SPA_VIDEO_FORMAT_BGRA, SPA_VIDEO_FORMAT_RGBx, SPA_VIDEO_FORMAT_RGBA),
      SPA_FORMAT_VIDEO_size, SPA_POD_CHOICE_RANGE_Rectangle(&SPA_RECTANGLE(1280, 720), &SPA_RECTANGLE(1, 1), &SPA_RECTANGLE(LIMIT * 2, LIMIT * 2)),
      // At most the asked rate: the compositor paces what it sends, and sends nothing while the picture holds still.
      SPA_FORMAT_VIDEO_framerate, SPA_POD_Fraction(&SPA_FRACTION(0, 1)), SPA_FORMAT_VIDEO_maxFramerate,
      SPA_POD_CHOICE_RANGE_Fraction(&SPA_FRACTION(options.fps, 1), &SPA_FRACTION(1, 1), &SPA_FRACTION(options.fps, 1)));
  if (pw_stream_connect(stream, PW_DIRECTION_INPUT, node, PW_STREAM_FLAG_AUTOCONNECT | PW_STREAM_FLAG_MAP_BUFFERS, params, 1) < 0) {
    ended = "PipeWire refused the screen sharing stream";
    return -1;
  }
  pw_loop_enter(pw);
  // A compositor that sends nothing until the screen changes may not even start the stream on a still screen.
  if (options.still_screenshot) still_due = now_ms() + 400;
  return pw_loop_get_fd(pw);
}

static void close_portal(void) {
  if (pw) {
    pw_loop_leave(pw);
    if (stream) pw_stream_destroy(stream);
    if (pw_core) pw_core_disconnect(pw_core);
    if (pw_context) pw_context_destroy(pw_context);
    pw_loop_destroy(pw);
    pw = NULL;
  }
  // Closing the bus connection closes the portal's session with it.
  if (bus) g_object_unref(bus);
}

/**
 * The screen as it is, from the Screenshot portal (non-interactive: wlroots' backend answers without asking), as the
 * first frame of a stream whose compositor sends nothing until something changes. A file it leaves in a temporary
 * folder is removed once read.
 */
static void still_screenshot(void) {
  still_due = 0;
  if (have_frame && options.still_screenshot < 2) return;
  char token[32];
  snprintf(token, sizeof token, "mako_still_%d", (int)getpid());
  GVariantBuilder builder;
  g_variant_builder_init(&builder, G_VARIANT_TYPE_VARDICT);
  g_variant_builder_add(&builder, "{sv}", "handle_token", g_variant_new_string(token));
  g_variant_builder_add(&builder, "{sv}", "interactive", g_variant_new_boolean(FALSE));
  GVariant *results = NULL;
  double started = now_ms();
  int code = portal_call_on("org.freedesktop.portal.Screenshot", "Screenshot", g_variant_new("(sa{sv})", "", &builder), token, 5000, &results);
  if (code) {
    if (ended && !strcmp(ended, "Nobody answered the request to share the screen")) ended = NULL;
    fprintf(stderr, "mako-video: no still screen from the Screenshot portal (%d); the first frame waits for a change\n", code);
    return;
  }
  const char *uri = NULL;
  g_variant_lookup(results, "uri", "&s", &uri);
  char *path = uri ? g_filename_from_uri(uri, NULL, NULL) : NULL;
  g_variant_unref(results);
  if (!path) return;
  GdkPixbuf *pixbuf = gdk_pixbuf_new_from_file(path, NULL);
  const char *runtime = g_get_user_runtime_dir();
  if (g_str_has_prefix(path, "/tmp/") || (runtime && g_str_has_prefix(path, runtime))) unlink(path);
  g_free(path);
  if (!pixbuf) return;
  int width = gdk_pixbuf_get_width(pixbuf), height = gdk_pixbuf_get_height(pixbuf), stride = gdk_pixbuf_get_rowstride(pixbuf);
  int channels = gdk_pixbuf_get_n_channels(pixbuf);
  const uint8_t *pixels = gdk_pixbuf_read_pixels(pixbuf);
  // A buffer that came while the portal answered is newer than the screenshot.
  if ((!have_frame || options.still_screenshot == 2) && width > 0 && height > 0 && width <= LIMIT * 2 && height <= LIMIT * 2 && (channels == 3 || channels == 4)) {
    size_t size = (size_t)width * height * 4;
    if (frame_capacity < size) frame = realloc(frame, frame_capacity = size);
    // gdk-pixbuf's rows are R,G,B(,A) bytes: libyuv's "RAW" and "ABGR".
    if (channels == 3) RAWToARGB(pixels, stride, frame, width * 4, width, height);
    else ABGRToARGB(pixels, stride, frame, width * 4, width, height);
    frame_width = width;
    frame_height = height;
    frame_fresh = have_frame = 1;
    frame_captured_at = wall_ms();
    fprintf(stderr, "mako-video: still screen's first frame from the Screenshot portal in %.0f ms\n", now_ms() - started);
  }
  g_object_unref(pixbuf);
}

static int encode_portal_frame(void) {
  if (!have_frame) return 0;
  frame_fresh = 0;
  return encode_argb(frame, frame_width * 4, frame_width, frame_height, ++sequence, frame_captured_at);
}
#endif

// ---- input commands -----------------------------------------------------------------------------------------

static uint8_t *input;
static size_t input_length, input_capacity;
static tjhandle jpeg;
static uint8_t *decoded;
static size_t decoded_capacity;

/** A protocol error: the helper ends, saying why. */
static int refuse(const char *why) {
  ended = why;
  return -1;
}

// ---- pictures written out (draw) ----------------------------------------------------------------------------------

/** The last picture written, its length before it, for a draw's "again". */
static uint8_t *drawn;
static size_t drawn_capacity, drawn_length;

/** A BGRA picture as raw RGB on the output, instead of encoded: u32 length, u16 width, u16 height, u32 sequence. */
static int draw_argb(const uint8_t *argb, int stride, int width, int height, uint32_t sequence) {
  size_t bytes = (size_t)width * height * 3;
  drawn_length = 12 + bytes;
  if (drawn_capacity < drawn_length) drawn = realloc(drawn, drawn_capacity = drawn_length);
  put32(drawn, 8 + bytes);
  put16(drawn + 4, width);
  put16(drawn + 6, height);
  put32(drawn + 8, sequence);
  // libyuv's "RAW" is R,G,B bytes.
  ARGBToRAW(argb, stride, drawn + 12, width * 3, width, height);
  stats.frames++;
  stats.bytes += drawn_length;
  return write_all(drawn, drawn_length);
}

/** The last picture written again, at a later sequence. */
static int draw_again(uint32_t sequence) {
  if (!drawn_length) return 0;
  put32(drawn + 8, sequence);
  stats.frames++;
  stats.bytes += drawn_length;
  return write_all(drawn, drawn_length);
}

/** A decoded picture, encoded, or in draw mode written out at the size the encoder would take it. */
static int take_argb(const uint8_t *argb, int stride, int width, int height, uint32_t sequence, double captured_at) {
  if (options.source != DRAW_SOURCE) return encode_argb(argb, stride, width, height, sequence, captured_at);
  int out_width, out_height;
  fit(width, height, &out_width, &out_height);
  if (out_width == width && out_height == height) return draw_argb(argb, stride, width, height, sequence);
  size_t size = (size_t)out_width * out_height * 4;
  if (scaled_capacity < size) scaled_argb = realloc(scaled_argb, scaled_capacity = size);
  ARGBScale(argb, stride, width, height, scaled_argb, out_width * 4, out_width, out_height, kFilterBox);
  return draw_argb(scaled_argb, out_width * 4, out_width, out_height, sequence);
}

// ---- a recording's composed pictures (composite.h) ----------------------------------------------------------------

/** The last page picture decoded, B,G,R,A: a picture without a JPEG composes it again. */
static uint8_t *page;
static size_t page_capacity;
static int page_width, page_height;
/** The composed picture, B,G,R,A at the picture's size. */
static uint8_t *canvas;
static size_t canvas_capacity;

/**
 * A format 3 picture: its JPEG (if it has one) decoded as sharp decodes it, laid out and blended with its sprites,
 * then encoded, or written out in draw mode at its own size. The decode is libjpeg-turbo's default, its accurate
 * integer inverse DCT and "fancy" upsampling, which is what sharp's libvips asks of the same library: live video's
 * faster DCT would round the page's pixels apart from the TypeScript path's.
 */
static int composed(const uint8_t *body, uint32_t length) {
  mv_picture picture;
  if (mv_picture_read(body, length, &picture)) return refuse("A composed picture was malformed");
  double started = now_ms();
  if (picture.jpeg_length) {
    int width, height, subsampling, colorspace;
    if (!jpeg) jpeg = tjInitDecompress();
    if (tjDecompressHeader3(jpeg, picture.jpeg, picture.jpeg_length, &width, &height, &subsampling, &colorspace)) return 0;
    if (width < 1 || height < 1 || width > 16384 || height > 16384) return 0;
    size_t size = (size_t)width * height * 4;
    if (page_capacity < size) page = realloc(page, page_capacity = size);
    // Not kept when it fails to decode: the next picture without a JPEG would compose a half-written page.
    if (tjDecompress2(jpeg, picture.jpeg, picture.jpeg_length, page, width, width * 4, height, TJPF_BGRA, 0)) {
      page_width = page_height = 0;
      return 0;
    }
    page_width = width;
    page_height = height;
  }
  if (!page_width) return 0;
  size_t size = (size_t)picture.width * picture.height * 4;
  if (canvas_capacity < size) canvas = realloc(canvas, canvas_capacity = size);
  if (mv_compose(&picture, page, page_width, page_height, (size_t)page_width * 4, canvas, (size_t)picture.width * 4))
    return refuse("A composed picture named a sprite it wasn't given, or a size past the limits");
  if (stats.frames < SAMPLES) stats.capture[stats.frames] = now_ms() - started;
  if (options.source == DRAW_SOURCE) return draw_argb(canvas, picture.width * 4, picture.width, picture.height, picture.sequence);
  return encode_argb(canvas, picture.width * 4, picture.width, picture.height, picture.sequence, picture.captured_at);
}

static int picture(const uint8_t *body, uint32_t length) {
  if (length < 13) return refuse("A picture's header was cut short");
  int format = body[0];
  if (format == 3) return composed(body, length);
  uint32_t frame_sequence = get32(body + 1);
  uint64_t bits = 0;
  for (int i = 0; i < 8; i++) bits = bits << 8 | body[5 + i];
  double captured_at;
  memcpy(&captured_at, &bits, 8);
  if (format == 4) {
    if (length != 13) return refuse("A repeated picture's command was malformed");
    return options.source == DRAW_SOURCE ? draw_again(frame_sequence) : encode_repeat(frame_sequence, captured_at);
  }
  body += 13;
  length -= 13;
  double started = now_ms();
  int width, height;
  if (format == 0) {
    int subsampling, colorspace;
    if (!jpeg) jpeg = tjInitDecompress();
    if (tjDecompressHeader3(jpeg, body, length, &width, &height, &subsampling, &colorspace)) return 0;
    if (width > LIMIT * 2 || height > LIMIT * 2) return -1;
    size_t size = (size_t)width * height * 4;
    if (decoded_capacity < size) decoded = realloc(decoded, decoded_capacity = size);
    if (tjDecompress2(jpeg, body, length, decoded, width, width * 4, height, TJPF_BGRA, TJFLAG_FASTDCT)) return 0;
  } else if (format == 1 || format == 2) {
    if (length < 4) return -1;
    width = body[0] << 8 | body[1];
    height = body[2] << 8 | body[3];
    body += 4;
    length -= 4;
    int channels = format == 1 ? 3 : 4;
    if (!width || !height || (size_t)width * height * channels != length) return -1;
    size_t size = (size_t)width * height * 4;
    if (decoded_capacity < size) decoded = realloc(decoded, decoded_capacity = size);
    // libyuv names formats by their order in a little-endian word: "RAW" is R,G,B bytes and "ABGR" is R,G,B,A.
    if (format == 1) RAWToARGB(body, width * 3, decoded, width * 4, width, height);
    else ABGRToARGB(body, width * 4, decoded, width * 4, width, height);
  } else {
    return refuse("Unknown picture format");
  }
  if (stats.frames < SAMPLES) stats.capture[stats.frames] = now_ms() - started;
  return take_argb(decoded, width * 4, width, height, frame_sequence, captured_at);
}

// ---- composite: decode the video underneath, draw the pictures over it --------------------------------------------

static ISVCDecoder *decoder;
static uint8_t *annexb, *base, *base_scaled, *overlay;
static size_t annexb_capacity, base_capacity, base_scaled_capacity, overlay_capacity;
static int base_width, base_height;

static void append_nal(size_t *at, const uint8_t *nal, size_t length) {
  if (annexb_capacity < *at + length + 4) annexb = realloc(annexb, annexb_capacity = *at + length + 65536);
  annexb[*at] = annexb[*at + 1] = annexb[*at + 2] = 0;
  annexb[*at + 3] = 1;
  memcpy(annexb + *at + 4, nal, length);
  *at += length + 4;
}

/** One unit of the video underneath: its parameter sets (on a key unit) and NAL units as Annex B, decoded to ARGB. */
static int video_unit(const uint8_t *body, uint32_t length) {
  if (length < 2) return -1;
  uint32_t description = (uint32_t)body[0] << 8 | body[1];
  if (length < 2 + description) return -1;
  const uint8_t *avcc = body + 2, *data = avcc + description, *end = body + length;
  if (!decoder) {
    if (WelsCreateDecoder(&decoder) || !decoder) return -1;
    SDecodingParam parameters;
    memset(&parameters, 0, sizeof parameters);
    parameters.sVideoProperty.eVideoBsType = VIDEO_BITSTREAM_AVC;
    if ((*decoder)->Initialize(decoder, &parameters)) return -1;
  }
  size_t at = 0;
  if (description >= 7) {
    // avcC: 5 bytes, then SPS count (low 5 bits) and each SPS with its u16 length, then the PPS count and each PPS.
    const uint8_t *p = avcc + 5, *limit = avcc + description;
    for (int pass = 0; pass < 2 && p < limit; pass++) {
      int count = pass ? *p : *p & 0x1f;
      p++;
      for (int i = 0; i < count && p + 2 <= limit; i++) {
        size_t size = (size_t)p[0] << 8 | p[1];
        if (p + 2 + size > limit) return -1;
        append_nal(&at, p + 2, size);
        p += 2 + size;
      }
    }
  }
  while (data + 4 <= end) {
    size_t size = get32(data);
    if (data + 4 + size > end) return -1;
    append_nal(&at, data + 4, size);
    data += 4 + size;
  }
  uint8_t *planes[3] = { NULL, NULL, NULL };
  SBufferInfo info;
  memset(&info, 0, sizeof info);
  if ((*decoder)->DecodeFrameNoDelay(decoder, annexb, (int)at, planes, &info) != dsErrorFree || info.iBufferStatus != 1) return 0;
  int width = info.UsrData.sSystemBuffer.iWidth, height = info.UsrData.sSystemBuffer.iHeight;
  if (width < 2 || height < 2 || width > LIMIT * 2 || height > LIMIT * 2) return -1;
  size_t size = (size_t)width * height * 4;
  if (base_capacity < size) base = realloc(base, base_capacity = size);
  I420ToARGB(planes[0], info.UsrData.sSystemBuffer.iStride[0], planes[1], info.UsrData.sSystemBuffer.iStride[1], planes[2],
             info.UsrData.sSystemBuffer.iStride[1], base, width * 4, width, height);
  base_width = width;
  base_height = height;
  return 0;
}

static int poster_written;

/** The decoded picture as a JPEG that fits the box, at the poster's path. */
static int write_poster(void) {
  if (!base) return 0;
  int width, height;
  fit(base_width, base_height, &width, &height);
  size_t size = (size_t)width * height * 4;
  if (base_scaled_capacity < size) base_scaled = realloc(base_scaled, base_scaled_capacity = size);
  ARGBScale(base, base_width * 4, base_width, base_height, base_scaled, width * 4, width, height, kFilterBox);
  tjhandle compressor = tjInitCompress();
  unsigned char *bytes = NULL;
  unsigned long length = 0;
  int failed = !compressor || tjCompress2(compressor, base_scaled, width, width * 4, height, TJPF_BGRA, &bytes, &length, TJSAMP_420, 82, TJFLAG_FASTDCT);
  if (!failed) {
    FILE *file = fopen(options.poster, "wb");
    failed = !file || fwrite(bytes, 1, length, file) != length;
    if (file && fclose(file)) failed = 1;
  }
  if (bytes) tjFree(bytes);
  if (compressor) tjDestroy(compressor);
  if (failed) return -1;
  poster_written = 1;
  return 0;
}

/** Draw placements or an older host's RGBA sheet over the newest decoded unit at the requested size. */
static int composite(const uint8_t *body, uint32_t length) {
  if (length < 17) return -1;
  mv_picture picture;
  if (body[0] == 3) {
    if (mv_picture_read(body, length, &picture) || picture.jpeg_length) return -1;
  } else if (body[0] == 2) {
    picture.sequence = get32(body + 1);
    uint64_t bits = 0;
    for (int i = 0; i < 8; i++) bits = bits << 8 | body[5 + i];
    memcpy(&picture.captured_at, &bits, sizeof bits);
    picture.width = body[13] << 8 | body[14];
    picture.height = body[15] << 8 | body[16];
    if ((size_t)picture.width * picture.height * 4 != length - 17) return -1;
  } else {
    return -1;
  }
  // OpenH264 may need more units before it has a picture for a stream with reordered frames.
  if (!base) return 0;
  int width = picture.width, height = picture.height;
  if (!width || !height || width > LIMIT * 2 || height > LIMIT * 2) return -1;
  size_t size = (size_t)width * height * 4;
  if (base_scaled_capacity < size) base_scaled = realloc(base_scaled, base_scaled_capacity = size);
  if (!base_scaled || ARGBScale(base, base_width * 4, base_width, base_height, base_scaled, width * 4, width, height, kFilterBox))
    return -1;
  if (body[0] == 3) {
    if (mv_blend(&picture, base_scaled, width * 4)) return -1;
  } else {
    if (overlay_capacity < size) overlay = realloc(overlay, overlay_capacity = size);
    if (!overlay) return -1;
    // libyuv blends a premultiplied foreground over the background: R,G,B,A bytes to B,G,R,A, then premultiplied.
    ABGRToARGB(body + 17, width * 4, overlay, width * 4, width, height);
    ARGBAttenuate(overlay, width * 4, overlay, width * 4, width, height);
    ARGBBlend(overlay, width * 4, base_scaled, width * 4, base_scaled, width * 4, width, height);
  }
  return encode_argb(base_scaled, width * 4, width, height, picture.sequence, picture.captured_at);
}

/** Runs every complete command read so far; returns -1 to stop. */
static int commands(void) {
  size_t at = 0;
  while (input_length - at >= 5) {
    uint8_t type = input[at];
    uint32_t length = get32(input + at + 1);
    if (length > 64u << 20) return -1;
    if (input_length - at - 5 < length) break;
    const uint8_t *body = input + at + 5;
    int result = 0;
    if (type == 'K') {
      result = encode_again();
    } else if (type == 'B' && length == 4) {
      int width = body[0] << 8 | body[1], height = body[2] << 8 | body[3];
      if (width != options.box_width || height != options.box_height) {
        options.box_width = width;
        options.box_height = height;
        // The next picture opens an encoder at the new size; a still source sends its picture again now.
        if (options.source == PORTAL_SOURCE) {
#ifdef MAKO_PORTAL
          result = encode_portal_frame();
#endif
        } else if (options.source != FRAMES_SOURCE && options.source != DRAW_SOURCE) {
          result = capture_and_encode();
        }
      }
    } else if (type == 'R' && length == 4) {
      set_bitrate(get32(body));
    } else if (type == 'F' && (options.source == FRAMES_SOURCE || options.source == DRAW_SOURCE)) {
      result = picture(body, length);
    } else if (type == 'S' && (options.source == COMPOSITE_SOURCE || options.source == FRAMES_SOURCE || options.source == DRAW_SOURCE)) {
      if (mv_sprite_put(body, length)) result = refuse("A sprite was malformed or past the limits");
    } else if (type == 'X' && (options.source == COMPOSITE_SOURCE || options.source == FRAMES_SOURCE || options.source == DRAW_SOURCE)) {
      if (mv_sprite_release(body, length)) result = refuse("A sprite release was malformed");
    } else if (type == 'F' && options.source == COMPOSITE_SOURCE) {
      result = composite(body, length);
    } else if (type == 'V' && options.source == COMPOSITE_SOURCE) {
      result = video_unit(body, length);
    } else if (type == 'V' && options.source == POSTER_SOURCE) {
      result = video_unit(body, length);
      if (!result && !poster_written && !options.poster_last) result = write_poster();
    } else {
      return -1;
    }
    if (result < 0) return -1;
    at += 5 + length;
  }
  memmove(input, input + at, input_length - at);
  input_length -= at;
  return 0;
}

/** Reads what stdin has; returns -1 at its end. */
static int read_input(void) {
  if (input_capacity - input_length < 65536) input = realloc(input, input_capacity = input_capacity * 2 + 65536);
  ssize_t n = read(0, input + input_length, input_capacity - input_length);
  if (n < 0 && (errno == EINTR || errno == EAGAIN)) return 0;
  if (n <= 0) return -1;
  input_length += n;
  return commands();
}

// ---- main ---------------------------------------------------------------------------------------------------

static void on_signal(int signal) {
  (void)signal;
  stopping = 1;
}

static void summary(void) {
  double seconds = (now_ms() - stats.started) / 1000;
  long n = stats.frames < SAMPLES ? stats.frames : SAMPLES;
  qsort(stats.capture, n, sizeof(double), compare);
  qsort(stats.encode, n, sizeof(double), compare);
  if (ended) fprintf(stderr, "ended: %s\n", ended);
  fprintf(stderr,
          "{\"frames\":%ld,\"keys\":%ld,\"seconds\":%.1f,\"fps\":%.1f,\"kbps\":%.0f,\"damage\":%ld,\"captureMs\":[%.2f,%.2f],"
          "\"encodeMs\":[%.2f,%.2f],\"size\":[%d,%d],\"buffers\":%ld,\"unchanged\":%ld}\n",
          stats.frames, stats.keys, seconds, seconds > 0 ? stats.frames / seconds : 0, seconds > 0 ? stats.bytes * 8 / seconds / 1000 : 0,
          stats.damage, n ? stats.capture[n / 2] : 0, n ? stats.capture[n * 95 / 100] : 0, n ? stats.encode[n / 2] : 0,
          n ? stats.encode[n * 95 / 100] : 0, encoded_width, encoded_height, stats.buffers, stats.unchanged);
}

static int usage(void) {
  fprintf(stderr, "usage: mako-video display|window <xid>|portal|frames|draw|composite|poster <out.jpg>|features [--fps N] [--bitrate BPS] [--box WxH] [--keyint N] [--quality Q] [--threads N] [--content screen|camera] [--types monitor|window|any] [--restore FILE] [--consent-ms N] [--picture first|last]\n");
  return 64;
}

int main(int argc, char **argv) {
  if (argc < 2) return usage();
  int arg = 2;
  if (!strcmp(argv[1], "features")) {
#ifdef MAKO_PORTAL
    printf("{\"x11\":true,\"portal\":true,\"composite\":%d,\"reduce\":%d,\"overlay\":%d}\n", MV_COMPOSITE_VERSION, MV_COMPOSITE_REDUCE, MV_COMPOSITE_VERSION);
#else
    printf("{\"x11\":true,\"portal\":false,\"composite\":%d,\"reduce\":%d,\"overlay\":%d}\n", MV_COMPOSITE_VERSION, MV_COMPOSITE_REDUCE, MV_COMPOSITE_VERSION);
#endif
    return 0;
  }
  if (!strcmp(argv[1], "display")) options.source = DISPLAY_SOURCE;
  else if (!strcmp(argv[1], "portal")) options.source = PORTAL_SOURCE;
  else if (!strcmp(argv[1], "frames")) options.source = FRAMES_SOURCE;
  else if (!strcmp(argv[1], "draw")) options.source = DRAW_SOURCE;
  else if (!strcmp(argv[1], "composite")) options.source = COMPOSITE_SOURCE;
  else if (!strcmp(argv[1], "poster") && argc > 2) {
    options.source = POSTER_SOURCE;
    options.poster = argv[2];
    arg = 3;
  }
  else if (!strcmp(argv[1], "window") && argc > 2) {
    options.source = WINDOW_SOURCE;
    options.window = strtoul(argv[2], NULL, 0);
    arg = 3;
  } else return usage();
  for (; arg + 1 < argc; arg += 2) {
    const char *name = argv[arg], *value = argv[arg + 1];
    if (!strcmp(name, "--fps")) options.fps = atoi(value);
    else if (!strcmp(name, "--bitrate")) options.bitrate = atoi(value);
    else if (!strcmp(name, "--keyint")) options.keyint = atoi(value);
    else if (!strcmp(name, "--quality")) options.quality = atoi(value);
    else if (!strcmp(name, "--threads")) options.threads = atoi(value);
    else if (!strcmp(name, "--content")) options.screen = !strcmp(value, "screen");
    else if (!strcmp(name, "--box")) sscanf(value, "%dx%d", &options.box_width, &options.box_height);
    else if (!strcmp(name, "--types")) options.types = !strcmp(value, "window") ? 2 : !strcmp(value, "any") ? 3 : !strcmp(value, "monitor") ? 1 : 0;
    else if (!strcmp(name, "--restore")) options.restore = value;
    else if (!strcmp(name, "--consent-ms")) options.consent_ms = atoi(value);
    else if (!strcmp(name, "--still")) options.still_screenshot = !strcmp(value, "screenshot") ? 1 : !strcmp(value, "screenshot-always") ? 2 : 0;
    else if (!strcmp(name, "--cursor")) options.embed_cursor = !strcmp(value, "embedded");
    else if (!strcmp(name, "--picture")) options.poster_last = !strcmp(value, "last");
    else return usage();
  }
  if (arg != argc || options.fps < 1 || options.fps > 120 || !options.types || options.consent_ms < 1) return usage();
  signal(SIGTERM, on_signal);
  signal(SIGINT, on_signal);
  signal(SIGPIPE, SIG_IGN);
  stats.started = now_ms();

  int x = -1;
  Damage damage = 0;
  if (options.source == PORTAL_SOURCE) {
#ifdef MAKO_PORTAL
    x = open_portal();
    if (x < 0) {
      summary();
      close_portal();
      return 0;
    }
#else
    fprintf(stderr, "mako-video: this build has no ScreenCast portal capture (built without GIO and PipeWire)\n");
    return 69;
#endif
  } else if (options.source != FRAMES_SOURCE && options.source != DRAW_SOURCE && options.source != COMPOSITE_SOURCE &&
             options.source != POSTER_SOURCE) {
    display = XOpenDisplay(NULL);
    if (!display) {
      fprintf(stderr, "mako-video: no X display to capture ($DISPLAY)\n");
      return 69;
    }
    XSetErrorHandler(on_x_error);
    int error, major = 0, minor = 0;
    if (!XShmQueryExtension(display) || !XDamageQueryExtension(display, &damage_event, &error)) {
      fprintf(stderr, "mako-video: this X server has no MIT-SHM or DAMAGE\n");
      return 69;
    }
    Window watched = DefaultRootWindow(display);
    if (options.source == WINDOW_SOURCE) {
      if (!XCompositeQueryExtension(display, &error, &error) || !XCompositeQueryVersion(display, &major, &minor) || (major == 0 && minor < 2)) {
        fprintf(stderr, "mako-video: this X server has no Composite 0.2\n");
        return 69;
      }
      watched = options.window;
      XCompositeRedirectWindow(display, watched, CompositeRedirectAutomatic);
    }
    XSelectInput(display, watched, StructureNotifyMask);
    damage = XDamageCreate(display, watched, XDamageReportNonEmpty);
    if (prepare_capture() < 0) {
      summary();
      return 0;
    }
    x = ConnectionNumber(display);
  }

  double interval = 1000.0 / options.fps, next = 0;
  int dirty = options.source == DISPLAY_SOURCE || options.source == WINDOW_SOURCE, open = 1;
  while (!stopping && !ended && open && !poster_written) {
#ifdef MAKO_PORTAL
    if (pw) {
      // The session bus: the portal may close the session (the person stopped sharing).
      while (g_main_context_iteration(NULL, FALSE)) {
      }
      if (still_due && now_ms() >= still_due) still_screenshot();
      dirty = frame_fresh;
      double t = now_ms();
      if (dirty && t >= next) {
        next = next + interval > t ? next + interval : t;
        if (encode_portal_frame() < 0) break;
        continue;
      }
    }
#endif
    if (display) {
      while (XPending(display)) {
        XEvent event;
        XNextEvent(display, &event);
        if (event.type == damage_event + XDamageNotify) {
          stats.damage++;
          dirty = 1;
        } else if (event.type == ConfigureNotify || event.type == MapNotify) {
          if (prepare_capture() < 0) break;
          dirty = 1;
        } else if (event.type == DestroyNotify) {
          ended = "The window closed";
        } else if (event.type == UnmapNotify && options.source == WINDOW_SOURCE) {
          // Minimized or hidden: nothing to show until it maps again.
          release_image();
        }
      }
      if (ended) break;
      double t = now_ms();
      if (dirty && t >= next) {
        XDamageSubtract(display, damage, None, None);
        dirty = 0;
        next = next + interval > t ? next + interval : t;
        if (capture_and_encode() < 0) break;
        continue;
      }
    }
    struct pollfd fds[2] = { { 0, POLLIN, 0 }, { x, POLLIN, 0 } };
    int wait = dirty ? (int)ceil(next - now_ms()) : -1;
#ifdef MAKO_PORTAL
    if (still_due && !dirty) wait = still_due > now_ms() ? (int)ceil(still_due - now_ms()) : 0;
#endif
    if (poll(fds, x < 0 ? 1 : 2, wait < 0 && dirty ? 0 : wait) < 0 && errno != EINTR) break;
    if (fds[0].revents & (POLLIN | POLLHUP | POLLERR)) open = read_input() == 0;
#ifdef MAKO_PORTAL
    if (pw && fds[1].revents) pw_loop_iterate(pw, 0);
#endif
  }
  if (options.source == POSTER_SOURCE) {
    if (options.poster_last && !stopping) write_poster();
    return poster_written ? 0 : 1;
  }
  summary();
  close_encoder();
#ifdef MAKO_PORTAL
  close_portal();
#endif
  return 0;
}
