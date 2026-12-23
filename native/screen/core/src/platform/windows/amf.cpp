// AMD's Advanced Media Framework behind a C interface for mako-screen (core/src/platform/windows/amf.rs).
//
// AMF's API is C++ (reference-counted interfaces), so this is the one part of the Windows path not in Rust. A
// captured D3D11 texture goes in; AMF's converter scales it and makes NV12 on the GPU, and its H.264 encoder, in its
// ultra-low-latency usage, gives the unit back before the next picture goes in. The runtime ships with AMD's driver
// (amfrt64.dll); on another GPU `mako_amf_open` fails and another encoder is used.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>

#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>

#include "core/Factory.h"
#include "components/VideoConverter.h"
#include "components/VideoEncoderVCE.h"

namespace {

struct Amf {
  HMODULE library = nullptr;
  amf::AMFFactory *factory = nullptr;
  amf::AMFContextPtr context;
  amf::AMFComponentPtr converter, encoder;
  int in_width = 0, in_height = 0, width = 0, height = 0, fps = 60, bitrate = 0;
  amf_pts pts = 0;
  std::vector<uint8_t> unit;
  std::string error;

  bool fail(const char *what, AMF_RESULT result = AMF_OK) {
    error = what;
    if (result != AMF_OK) error += " (AMF " + std::to_string(int(result)) + ")";
    return false;
  }

  bool configure(int source_width, int source_height, int out_width, int out_height) {
    if (encoder) encoder->Terminate();
    if (converter) converter->Terminate();
    encoder = nullptr;
    converter = nullptr;
    AMF_RESULT r = factory->CreateComponent(context, AMFVideoConverter, &converter);
    if (r != AMF_OK) return fail("AMF has no video converter", r);
    converter->SetProperty(AMF_VIDEO_CONVERTER_MEMORY_TYPE, amf_int64(amf::AMF_MEMORY_DX11));
    converter->SetProperty(AMF_VIDEO_CONVERTER_OUTPUT_FORMAT, amf_int64(amf::AMF_SURFACE_NV12));
    converter->SetProperty(AMF_VIDEO_CONVERTER_OUTPUT_SIZE, AMFConstructSize(out_width, out_height));
    // Downscaled text stays legible with bicubic; at the source's size it isn't scaled at all.
    converter->SetProperty(AMF_VIDEO_CONVERTER_SCALE, amf_int64(AMF_VIDEO_CONVERTER_SCALE_BICUBIC));
    // BT.709 in studio range, as a Mac's capture writes, and as the encoder's VUI says.
    converter->SetProperty(AMF_VIDEO_CONVERTER_COLOR_PROFILE, amf_int64(AMF_VIDEO_CONVERTER_COLOR_PROFILE_709));
    r = converter->Init(amf::AMF_SURFACE_BGRA, source_width, source_height);
    if (r != AMF_OK) return fail("AMF's converter can't take this size", r);

    r = factory->CreateComponent(context, AMFVideoEncoderVCE_AVC, &encoder);
    if (r != AMF_OK) return fail("AMF has no H.264 encoder on this GPU", r);
    // The usage sets everything else for latency first (no B pictures, no lookahead); what follows only narrows it.
    encoder->SetProperty(AMF_VIDEO_ENCODER_USAGE, amf_int64(AMF_VIDEO_ENCODER_USAGE_ULTRA_LOW_LATENCY));
    encoder->SetProperty(AMF_VIDEO_ENCODER_FRAMESIZE, AMFConstructSize(out_width, out_height));
    encoder->SetProperty(AMF_VIDEO_ENCODER_FRAMERATE, AMFConstructRate(amf_uint32(fps), 1));
    encoder->SetProperty(AMF_VIDEO_ENCODER_B_PIC_PATTERN, amf_int64(0));
    encoder->SetProperty(AMF_VIDEO_ENCODER_QUALITY_PRESET, amf_int64(AMF_VIDEO_ENCODER_QUALITY_PRESET_SPEED));
    // Capped VBR: a still screen spends next to nothing, a moving one at most the bitrate, in a buffer of a fifth of a
    // second so a key frame is never much larger than a few others.
    encoder->SetProperty(AMF_VIDEO_ENCODER_RATE_CONTROL_METHOD, amf_int64(AMF_VIDEO_ENCODER_RATE_CONTROL_METHOD_LATENCY_CONSTRAINED_VBR));
    encoder->SetProperty(AMF_VIDEO_ENCODER_TARGET_BITRATE, amf_int64(bitrate));
    encoder->SetProperty(AMF_VIDEO_ENCODER_PEAK_BITRATE, amf_int64(bitrate));
    encoder->SetProperty(AMF_VIDEO_ENCODER_VBV_BUFFER_SIZE, amf_int64(bitrate / 5));
    encoder->SetProperty(AMF_VIDEO_ENCODER_RATE_CONTROL_SKIP_FRAME_ENABLE, false);
    encoder->SetProperty(AMF_VIDEO_ENCODER_FILLER_DATA_ENABLE, false);
    // Key frames only when a viewer asks.
    encoder->SetProperty(AMF_VIDEO_ENCODER_IDR_PERIOD, amf_int64(0));
    encoder->SetProperty(AMF_VIDEO_ENCODER_HEADER_INSERTION_SPACING, amf_int64(0));
    encoder->SetProperty(AMF_VIDEO_ENCODER_OUTPUT_COLOR_PROFILE, amf_int64(AMF_VIDEO_CONVERTER_COLOR_PROFILE_709));
    encoder->SetProperty(AMF_VIDEO_ENCODER_QUERY_TIMEOUT, amf_int64(50));
    r = encoder->Init(amf::AMF_SURFACE_NV12, out_width, out_height);
    if (r != AMF_OK) return fail("AMF's H.264 encoder can't encode this size", r);
    in_width = source_width;
    in_height = source_height;
    width = out_width;
    height = out_height;
    return true;
  }
};

}  // namespace

extern "C" {

/// AMF on `device`, or null with why in `error`.
void *mako_amf_open(ID3D11Device *device, int fps, int bitrate, char *error, size_t error_len) {
  auto *amf = new Amf();
  amf->fps = fps;
  amf->bitrate = bitrate;
  auto failed = [&](const char *why, AMF_RESULT r) {
    snprintf(error, error_len, "%s (%d)", why, int(r));
    delete amf;
    return nullptr;
  };
  amf->library = LoadLibraryExW(AMF_DLL_NAME, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
  if (!amf->library) return failed("AMD's media runtime isn't installed", AMF_OK);
  auto init = reinterpret_cast<AMFInit_Fn>(GetProcAddress(amf->library, AMF_INIT_FUNCTION_NAME));
  if (!init) return failed("AMD's media runtime has no entry point", AMF_OK);
  AMF_RESULT r = init(AMF_FULL_VERSION, &amf->factory);
  if (r != AMF_OK || !amf->factory) return failed("AMD's media runtime didn't start", r);
  r = amf->factory->CreateContext(&amf->context);
  if (r != AMF_OK) return failed("AMF couldn't make a context", r);
  r = amf->context->InitDX11(device);
  if (r != AMF_OK) return failed("AMF can't use this Direct3D device", r);
  return amf;
}

/// Encodes `texture` (BGRA, `in_width`×`in_height` of it) at `out_width`×`out_height` and waits for its unit, which
/// `*unit` points at until the next call. Returns 1 with a unit, 0 if the encoder gave none in time, -1 on failure.
int mako_amf_encode(void *handle, ID3D11Texture2D *texture, int in_width, int in_height, int out_width, int out_height, int key,
                    const uint8_t **unit, size_t *unit_len, char *error, size_t error_len) {
  auto *amf = static_cast<Amf *>(handle);
  auto failed = [&]() {
    snprintf(error, error_len, "%s", amf->error.c_str());
    return -1;
  };
  if (in_width != amf->in_width || in_height != amf->in_height || out_width != amf->width || out_height != amf->height) {
    if (!amf->configure(in_width, in_height, out_width, out_height)) return failed();
    key = 1;
  }
  amf::AMFSurfacePtr input;
  AMF_RESULT r = amf->context->CreateSurfaceFromDX11Native(texture, &input, nullptr);
  if (r != AMF_OK) return amf->fail("AMF couldn't take the captured texture", r), failed();
  r = amf->converter->SubmitInput(input);
  if (r != AMF_OK) return amf->fail("AMF's converter refused a picture", r), failed();
  amf::AMFDataPtr converted;
  r = amf->converter->QueryOutput(&converted);
  if (r != AMF_OK || !converted) return amf->fail("AMF's converter made no picture", r), failed();
  amf::AMFSurfacePtr nv12(converted);
  nv12->SetPts(++amf->pts);
  if (key) {
    nv12->SetProperty(AMF_VIDEO_ENCODER_FORCE_PICTURE_TYPE, amf_int64(AMF_VIDEO_ENCODER_PICTURE_TYPE_IDR));
    nv12->SetProperty(AMF_VIDEO_ENCODER_INSERT_SPS, true);
    nv12->SetProperty(AMF_VIDEO_ENCODER_INSERT_PPS, true);
  }
  r = amf->encoder->SubmitInput(nv12);
  for (int tries = 0; r == AMF_INPUT_FULL && tries < 50; tries++) {
    Sleep(1);
    r = amf->encoder->SubmitInput(nv12);
  }
  if (r != AMF_OK && r != AMF_NEED_MORE_INPUT) return amf->fail("AMF's encoder refused a picture", r), failed();
  // The usage gives each picture's unit before the next goes in: it's waited for here, so nothing is held back.
  ULONGLONG deadline = GetTickCount64() + 100;
  while (true) {
    amf::AMFDataPtr data;
    r = amf->encoder->QueryOutput(&data);
    if (r == AMF_OK && data) {
      amf::AMFBufferPtr buffer(data);
      if (!buffer) return amf->fail("AMF's encoder gave something other than a buffer"), failed();
      auto *bytes = static_cast<const uint8_t *>(buffer->GetNative());
      amf->unit.assign(bytes, bytes + buffer->GetSize());
      *unit = amf->unit.data();
      *unit_len = amf->unit.size();
      return 1;
    }
    if (r != AMF_OK && r != AMF_REPEAT) return amf->fail("AMF's encoder failed", r), failed();
    if (GetTickCount64() > deadline) return 0;
    Sleep(0);
  }
}

void mako_amf_bitrate(void *handle, int bitrate) {
  auto *amf = static_cast<Amf *>(handle);
  amf->bitrate = bitrate;
  if (!amf->encoder) return;
  amf->encoder->SetProperty(AMF_VIDEO_ENCODER_TARGET_BITRATE, amf_int64(bitrate));
  amf->encoder->SetProperty(AMF_VIDEO_ENCODER_PEAK_BITRATE, amf_int64(bitrate));
}

void mako_amf_close(void *handle) {
  auto *amf = static_cast<Amf *>(handle);
  if (amf->encoder) amf->encoder->Terminate();
  if (amf->converter) amf->converter->Terminate();
  amf->encoder = nullptr;
  amf->converter = nullptr;
  if (amf->context) amf->context->Terminate();
  amf->context = nullptr;
  delete amf;
}

}  // extern "C"
