// mako-video for macOS: the same program as native/video-linux/mako-video.c, on ScreenCaptureKit and VideoToolbox.
//
// It captures a display or one window with ScreenCaptureKit, which sends a frame only when the picture changes, in
// the encoder's own pixel format, and encodes H.264 on the Mac's media engine. Or it takes pictures on its input (a
// JPEG, or raw RGB/RGBA as a recording draws them). Mako runs it where the desktop app doesn't do this itself: a Mac
// host joined without the app, and recordings.
//
//   mako-video display [<id>] [options]   a display (the main one without an id)
//   mako-video window <id> [options]      one window, by its CGWindowID
//   mako-video frames [options]           the pictures on its input
//   mako-video overlay <video> [options]  a video's frames, each under the transparent RGBA picture sent for its time
//                                         (a recording's cursor), at the pictures' size
//   mako-video draw [options]             the pictures on its input as `frames` takes them, each written out as raw RGB
//                                         instead of encoded (u32 length, u16 width, u16 height, u32 sequence, then
//                                         the bytes): what a recording's composed pictures look like, for checks
//   mako-video features                   what this build offers beyond capture and encoding, as JSON
//   options: --fps N (30)  --bitrate BPS (from the size)  --box WxH (none)  --keyint N (0: only when asked)
//            --quality Q (0–100, constant quality for recordings, instead of a bitrate)
//
// Its input and output are the Linux helper's: units out as length-prefixed ControlVideoPackets, commands in as a
// type byte and a big-endian length ('K' key frame, 'B' box, 'R' bitrate, 'F' picture, and a recording's 'S' sprite
// and 'X' release with its composed pictures, 'F' formats 3 and 4: native/video-composite/composite.h). The end of
// its input ends it; a source that went away ends it with "ended: <why>" on stderr, and the last line on stderr is a
// JSON summary.
import Accelerate
import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import VideoToolbox

// MARK: Options

enum Source { case display(CGDirectDisplayID?), window(CGWindowID), frames, draw, overlay(URL) }

struct Options {
  var source = Source.frames
  var fps = 30
  var bitrate = 0
  var keyint = 0
  var quality = 0
  var box: (width: Int, height: Int)? = nil
}

func usage() -> Never {
  FileHandle.standardError.write("usage: mako-video display [<id>]|window <id>|frames|draw|overlay <video>|features [--fps N] [--bitrate BPS] [--box WxH] [--keyint N] [--quality Q]\n".data(using: .utf8)!)
  exit(64)
}

var options = Options()
var arguments = Array(CommandLine.arguments.dropFirst())
guard let kind = arguments.first else { usage() }
arguments.removeFirst()
// mako-video poster <video> <out.jpg> [--side N]: a video's frame half a second in (most recordings open on black),
// or its first, as a JPEG at most N on its longer side. AVFoundation decodes it; no FFmpeg.
if kind == "poster" {
  guard arguments.count >= 2 else { usage() }
  let side = arguments.count >= 4 && arguments[2] == "--side" ? (Int(arguments[3]) ?? 1280) : 1280
  let generator = AVAssetImageGenerator(asset: AVURLAsset(url: URL(fileURLWithPath: arguments[0])))
  generator.appliesPreferredTrackTransform = true
  generator.maximumSize = CGSize(width: side, height: side)
  var image: CGImage?
  for seconds in [0.5, 0.0] where image == nil {
    image = try? generator.copyCGImage(at: CMTime(seconds: seconds, preferredTimescale: 600), actualTime: nil)
  }
  guard let image, let destination = CGImageDestinationCreateWithURL(URL(fileURLWithPath: arguments[1]) as CFURL, "public.jpeg" as CFString, 1, nil) else { exit(1) }
  CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
  exit(CGImageDestinationFinalize(destination) ? 0 : 1)
}
// A recording's pictures, composed here from its screencast's JPEGs and the sprites its host gives.
if kind == "features" {
  print("{\"composite\":\(MV_COMPOSITE_VERSION),\"reduce\":\(MV_COMPOSITE_REDUCE)}")
  exit(0)
}
switch kind {
case "frames": options.source = .frames
case "draw": options.source = .draw
case "display":
  if let first = arguments.first, !first.hasPrefix("--"), let id = UInt32(first) {
    options.source = .display(id)
    arguments.removeFirst()
  } else {
    options.source = .display(nil)
  }
case "overlay":
  guard let first = arguments.first, !first.hasPrefix("--") else { usage() }
  options.source = .overlay(URL(fileURLWithPath: first))
  arguments.removeFirst()
case "window":
  guard let first = arguments.first, let id = UInt32(first) else { usage() }
  options.source = .window(id)
  arguments.removeFirst()
default: usage()
}
while arguments.count >= 2 {
  let name = arguments.removeFirst(), value = arguments.removeFirst()
  switch name {
  case "--fps": options.fps = Int(value) ?? 0
  case "--bitrate": options.bitrate = Int(value) ?? 0
  case "--keyint": options.keyint = Int(value) ?? 0
  case "--quality": options.quality = Int(value) ?? 0
  case "--box":
    let parts = value.split(separator: "x").compactMap { Int($0) }
    guard parts.count == 2 else { usage() }
    options.box = (parts[0], parts[1])
  default: usage()
  }
}
if !arguments.isEmpty || options.fps < 1 || options.fps > 120 { usage() }

// MARK: Output

let output = DispatchQueue(label: "mako-video.output", autoreleaseFrequency: .workItem)
let started = Date()
/** Counted on the output queue alone, which every unit passes through. */
var stats = (frames: 0, keys: 0, bytes: 0, encodeMs: [Double]())

func be16(_ value: Int) -> [UInt8] { [UInt8(value >> 8 & 0xff), UInt8(value & 0xff)] }
func be32(_ value: Int) -> [UInt8] { [UInt8(value >> 24 & 0xff), UInt8(value >> 16 & 0xff), UInt8(value >> 8 & 0xff), UInt8(value & 0xff)] }

/** One ControlVideoPacket, with its length before it. `encodeMs`: from the picture's submission to this unit. */
func emit(key: Bool, width: Int, height: Int, description: Data, sequence: UInt32, capturedAt: Double, data: Data, encodeMs: Double) {
  var header = [UInt8]()
  header += be32(24 + description.count + data.count)
  header += [1, key ? 1 : 0]
  header += be16(width) + be16(height) + be16(description.count) + be32(Int(sequence))
  let bits = capturedAt.bitPattern
  for shift in stride(from: 56, through: 0, by: -8) { header.append(UInt8(bits >> UInt64(shift) & 0xff)) }
  header += be32(data.count)
  var packet = Data(header)
  packet.append(description)
  packet.append(data)
  output.async {
    stats.frames += 1
    if key { stats.keys += 1 }
    if stats.encodeMs.count < 65536 { stats.encodeMs.append(encodeMs) }
    stats.bytes += packet.count
    FileHandle.standardOutput.write(packet)
  }
}

func finish(_ ended: String?) -> Never {
  output.sync {}
  let seconds = Date().timeIntervalSince(started)
  let sorted = stats.encodeMs.sorted()
  let p50 = sorted.isEmpty ? 0 : sorted[sorted.count / 2], p95 = sorted.isEmpty ? 0 : sorted[sorted.count * 95 / 100]
  if let ended { FileHandle.standardError.write("ended: \(ended)\n".data(using: .utf8)!) }
  let summary = String(format: "{\"frames\":%d,\"keys\":%d,\"seconds\":%.1f,\"fps\":%.1f,\"kbps\":%.0f,\"encodeMs\":[%.2f,%.2f]}\n",
                       stats.frames, stats.keys, seconds, Double(stats.frames) / max(seconds, 0.001), Double(stats.bytes) * 8 / max(seconds, 0.001) / 1000, p50, p95)
  FileHandle.standardError.write(summary.data(using: .utf8)!)
  exit(0)
}

// MARK: The encoder

/** The bitrate a size and rate get unless told otherwise: what live video spends (`liveVideoBitrate`). */
func defaultBitrate(_ width: Int, _ height: Int) -> Int {
  Int(min(8e6, max(4e5, Double(width * height * options.fps) * 0.08)))
}

/**
 * Live video takes the low-latency rate control, which keeps a bitrate; a recording's constant quality is the
 * ordinary hardware encoder's (with low-latency rate control and no bitrate it dropped every frame after the first).
 * Neither falls back to software: the low-latency encoder is hardware only, and a recording asks for hardware.
 */
let lowLatency = options.quality == 0

/** A session, unconfigured: safe on any thread, since it reads no option that a command changes. */
func createSession(_ width: Int, _ height: Int, lowLatency: Bool) -> VTCompressionSession? {
  let specification = (lowLatency
    ? [kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true]
    : [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true]) as CFDictionary
  var made: VTCompressionSession?
  guard VTCompressionSessionCreate(allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
                                   encoderSpecification: specification, imageBufferAttributes: nil, compressedDataAllocator: nil,
                                   outputCallback: nil, refcon: nil, compressionSessionOut: &made) == noErr else { return nil }
  return made
}

/**
 * Sessions made ahead of a live video's first picture, off the work queue. VideoToolbox takes 0.3–1 s to make a
 * process's first low-latency session and about 90 ms for its first ordinary hardware one; any session after that
 * takes a millisecond, at any size. Both are made at once: the ordinary one (at the same bitrate) encodes the pictures
 * that come before the low-latency one is ready, and the first picture after that switches to it with a key frame,
 * whose avcC the viewer reconfigures to as it does at any key frame.
 */
final class Prewarm {
  let width: Int, height: Int
  private let condition = NSCondition()
  private var made = [Bool: VTCompressionSession]()
  private var pending = Set<Bool>()
  private var dropped = false

  init(_ width: Int, _ height: Int) {
    self.width = width
    self.height = height
    pending = [true, false]
    for kind in [true, false] {
      DispatchQueue.global(qos: .userInitiated).async { [self] in
        let session = createSession(width, height, lowLatency: kind)
        condition.lock()
        pending.remove(kind)
        if let session {
          if dropped { VTCompressionSessionInvalidate(session) } else { made[kind] = session }
        }
        condition.broadcast()
        condition.unlock()
      }
    }
  }

  /** The made session of a kind, given up to the caller; nil while it's being made or when it couldn't be. */
  func take(lowLatency: Bool) -> VTCompressionSession? {
    condition.lock()
    defer { condition.unlock() }
    return made.removeValue(forKey: lowLatency)
  }

  func making(lowLatency: Bool) -> Bool {
    condition.lock()
    defer { condition.unlock() }
    return pending.contains(lowLatency)
  }

  /** Until either session is made, or both failed. */
  func waitForOne() {
    condition.lock()
    while made.isEmpty && !pending.isEmpty { condition.wait() }
    condition.unlock()
  }

  /** Sessions not taken are let go, now or as they're made. */
  func drop() {
    condition.lock()
    dropped = true
    for session in made.values { VTCompressionSessionInvalidate(session) }
    made.removeAll()
    condition.unlock()
  }
}

/** One H.264 stream, on the work queue: its session is replaced at a new size, each time with a key frame. */
final class Encoder {
  private var session: VTCompressionSession?
  /** The session is the ordinary hardware encoder, standing in while the low-latency one is made (`Prewarm`). */
  private var bridging = false
  private var prewarm: Prewarm?
  private(set) var width = 0, height = 0
  private var description = Data()
  var forceKey = true
  /** The last picture encoded, kept so a key frame asked for while nothing changes shows it. */
  private var last: (buffer: CVPixelBuffer, sequence: UInt32, capturedAt: Double)?

  /** Live video's sessions start being made for the size its pictures are expected at. */
  func prewarm(_ width: Int, _ height: Int) {
    guard lowLatency, session == nil, prewarm == nil, width >= 2, height >= 2 else { return }
    prewarm = Prewarm(width & ~1, height & ~1)
  }

  private func configure(_ session: VTCompressionSession, _ width: Int, _ height: Int) {
    let set = { (key: CFString, value: CFTypeRef) in VTSessionSetProperty(session, key: key, value: value) }
    // Real time for a recording too. Without it the media engine encoded a 1920×1080 frame in 6.3 ms rather than 11.8,
    // but with the desk busy its frames waited behind other work (one desk recording's p95 was 46 ms against at most 27
    // in real time), and its recordings kept fewer frames. Pictures are pipelined, so the encoder's time isn't the
    // recording's limit.
    _ = set(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue)
    _ = set(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse)
    _ = set(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel)
    _ = set(kVTCompressionPropertyKey_ExpectedFrameRate, options.fps as CFNumber)
    // Said in the stream, so every decoder turns it back into the same RGB: BT.709, as browsers assume for HD.
    _ = set(kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2)
    _ = set(kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2)
    _ = set(kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2)
    _ = set(kVTCompressionPropertyKey_MaxKeyFrameInterval, (options.keyint > 0 ? options.keyint : Int(Int32.max)) as CFNumber)
    if options.quality > 0 {
      _ = set(kVTCompressionPropertyKey_Quality, (Double(options.quality) / 100) as CFNumber)
    } else {
      let bitrate = options.bitrate > 0 ? options.bitrate : defaultBitrate(width, height)
      _ = set(kVTCompressionPropertyKey_AverageBitRate, bitrate as CFNumber)
      // A ceiling over each second, as the Linux helper's rate control keeps one: over a reliable link an overshoot
      // queues behind the viewer.
      _ = set(kVTCompressionPropertyKey_DataRateLimits, [bitrate / 8, 1] as CFArray)
    }
  }

  private func adopt(_ session: VTCompressionSession, _ width: Int, _ height: Int, bridging: Bool) {
    close()
    configure(session, width, height)
    VTCompressionSessionPrepareToEncodeFrames(session)
    self.session = session
    self.bridging = bridging
    self.width = width
    self.height = height
    forceKey = true
  }

  /** A session for pictures of this size: the one there is, one made ahead, or a new one. False when none can be. */
  private func ready(_ width: Int, _ height: Int) -> Bool {
    if session != nil, width == self.width, height == self.height {
      guard bridging, let prewarm else { return true }
      if let made = prewarm.take(lowLatency: true) {
        self.prewarm = nil
        prewarm.drop()
        adopt(made, width, height, bridging: false)
        return true
      }
      if prewarm.making(lowLatency: true) { return true }
      // The low-latency session couldn't be made: made here instead, as it would have been without one ahead.
      self.prewarm = nil
      prewarm.drop()
      return open(width, height)
    }
    if let prewarm {
      self.prewarm = nil
      if prewarm.width == width, prewarm.height == height {
        prewarm.waitForOne()
        if let made = prewarm.take(lowLatency: true) {
          prewarm.drop()
          adopt(made, width, height, bridging: false)
          return true
        }
        if let made = prewarm.take(lowLatency: false) {
          if prewarm.making(lowLatency: true) {
            adopt(made, width, height, bridging: true)
            self.prewarm = prewarm
            return true
          }
          VTCompressionSessionInvalidate(made)
        }
      }
      prewarm.drop()
    }
    return open(width, height)
  }

  private func open(_ width: Int, _ height: Int) -> Bool {
    close()
    guard let made = createSession(width, height, lowLatency: lowLatency) else { return false }
    adopt(made, width, height, bridging: false)
    return true
  }

  /** Every frame given is written before the session goes. */
  func close() {
    if let session {
      VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
      VTCompressionSessionInvalidate(session)
    }
    session = nil
  }

  /** The end: the stream's last units written, and sessions still being made let go. */
  func end() {
    close()
    prewarm?.drop()
    prewarm = nil
  }

  func setBitrate(_ bitrate: Int) {
    options.bitrate = bitrate
    guard let session, options.quality == 0 else { return }
    VTSessionSetProperty(session, key: kVTCompressionPropertyKey_AverageBitRate, value: bitrate as CFNumber)
    VTSessionSetProperty(session, key: kVTCompressionPropertyKey_DataRateLimits, value: [bitrate / 8, 1] as CFArray)
  }

  /**
   * Submits the picture and returns: VideoToolbox encodes it on the media engine while the next is read and drawn,
   * and its unit is written from its callback. VideoToolbox keeps what it needs of the buffer, and holds this call
   * when it has as many frames as it takes.
   */
  func encode(_ buffer: CVPixelBuffer, sequence: UInt32, capturedAt: Double) {
    let width = CVPixelBufferGetWidth(buffer) & ~1, height = CVPixelBufferGetHeight(buffer) & ~1
    guard ready(width, height) else { finish("VideoToolbox couldn't encode a \(width)×\(height) picture") }
    guard let session else { return }
    last = (buffer, sequence, capturedAt)
    let key = forceKey
    forceKey = false
    let properties = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    let submitted = Date()
    let time = CMTime(value: Int64(submitted.timeIntervalSince(started) * 1_000_000), timescale: 1_000_000)
    let (encodedWidth, encodedHeight) = (self.width, self.height)
    VTCompressionSessionEncodeFrame(session, imageBuffer: buffer, presentationTimeStamp: time, duration: .invalid,
                                                 frameProperties: properties, infoFlagsOut: nil) { [weak self] status, _, sample in
      guard let self, status == noErr, let sample, let block = CMSampleBufferGetDataBuffer(sample) else { return }
      let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
      let sync = !(attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool ?? false)
      if sync, let format = CMSampleBufferGetFormatDescription(sample),
         let atoms = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? [String: Any],
         let avcC = atoms["avcC"] as? Data {
        self.description = avcC
      }
      var data = Data(count: CMBlockBufferGetDataLength(block))
      data.withUnsafeMutableBytes { _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: $0.count, destination: $0.baseAddress!) }
      emit(key: sync, width: encodedWidth, height: encodedHeight, description: sync ? self.description : Data(), sequence: sequence,
           capturedAt: capturedAt, data: data, encodeMs: Date().timeIntervalSince(submitted) * 1000)
    }
  }

  /** The kept picture again at a later time, as any other picture (a recording's unchanged slot). */
  func repeatLast(sequence: UInt32, capturedAt: Double) {
    if let last { encode(last.buffer, sequence: sequence, capturedAt: capturedAt) }
  }

  /** The kept picture again, as a key frame. */
  func again() {
    forceKey = true
    if let last { encode(last.buffer, sequence: last.sequence, capturedAt: last.capturedAt) }
  }
}

/**
 * Three stages, each on its own thread, so a picture is read while the one before it is drawn and the one before that
 * encoded: the input (`Commands`), `decode` (a picture into a pixel buffer) and `work` (the encoder, and capture's
 * frames). Each queue drains its autorelease pool after every item, so nothing a picture made outlives it.
 */
let decode = DispatchQueue(label: "mako-video.decode", qos: .userInitiated, autoreleaseFrequency: .workItem)
let work = DispatchQueue(label: "mako-video.work", qos: .userInitiated, autoreleaseFrequency: .workItem)
/**
 * Pictures read and not yet handed to VideoToolbox. Past this many the input isn't read, so a picture written to a
 * helper that is behind stays in the pipe and its writer, which sends one only when the last was taken, skips the slot
 * (as the Linux helper's does) rather than queueing pictures here. Counted to the hand-over, not to the unit: a real-time
 * session may hold frames until more come, and a count it held would stop the input that brings them.
 */
let inflight = DispatchSemaphore(value: 3)
let encoder = Encoder()

/** `width`×`height` scaled to fit the box, even. */
@Sendable func fit(_ width: Int, _ height: Int) -> (Int, Int) {
  var scale = 1.0
  if let box = options.box, box.width > 0, box.height > 0 {
    scale = min(1, Double(box.width) / Double(width), Double(box.height) / Double(height))
  }
  return (max(2, Int(Double(width) * scale) & ~1), max(2, Int(Double(height) * scale) & ~1))
}

// MARK: Pictures on the input

/**
 * BGRA pixel buffers of one size, reused once VideoToolbox lets each go, rather than a new IOSurface for every picture.
 * VideoToolbox converts them to YUV on the media engine. Used on the decode queue alone.
 */
final class Buffers {
  private var pool: CVPixelBufferPool?
  private var size = (width: 0, height: 0)

  func make(_ width: Int, _ height: Int) -> CVPixelBuffer? {
    if pool == nil || size != (width, height) {
      pool = nil
      let attributes = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey: width, kCVPixelBufferHeightKey: height,
                        kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
      guard CVPixelBufferPoolCreate(nil, nil, attributes, &pool) == kCVReturnSuccess else { return nil }
      size = (width, height)
    }
    var buffer: CVPixelBuffer?
    guard let pool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &buffer) == kCVReturnSuccess else { return nil }
    return buffer
  }
}

let buffers = Buffers()

/** A picture drawn into a pixel buffer at the box's size, on a black ground where it's transparent. */
func pixelBuffer(_ image: CGImage) -> CVPixelBuffer? {
  let (width, height) = fit(image.width, image.height)
  guard let buffer = buffers.make(width, height) else { return nil }
  CVPixelBufferLockBaseAddress(buffer, [])
  defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
  guard let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8,
                                bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
                                bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
  let rect = CGRect(x: 0, y: 0, width: width, height: height)
  switch image.alphaInfo {
  case .none, .noneSkipFirst, .noneSkipLast: break
  // A pooled buffer holds an earlier picture: what shows through is black, as in a new one.
  default: context.setFillColor(red: 0, green: 0, blue: 0, alpha: 1); context.fill(rect)
  }
  context.interpolationQuality = .high
  context.draw(image, in: rect)
  return buffer
}

/**
 * Raw RGB at the size it's encoded at (a recording's frames), rearranged into BGRA by vImage: the same bytes
 * CoreGraphics draws from it, without a draw.
 */
func pixelBuffer(rgb body: Data, at offset: Int, _ width: Int, _ height: Int) -> CVPixelBuffer? {
  guard let buffer = buffers.make(width, height) else { return nil }
  CVPixelBufferLockBaseAddress(buffer, [])
  defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
  let converted = body.withUnsafeBytes { raw -> Bool in
    var source = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: raw.baseAddress! + offset), height: vImagePixelCount(height),
                               width: vImagePixelCount(width), rowBytes: width * 3)
    var destination = vImage_Buffer(data: CVPixelBufferGetBaseAddress(buffer), height: vImagePixelCount(height), width: vImagePixelCount(width),
                                    rowBytes: CVPixelBufferGetBytesPerRow(buffer))
    return vImageConvert_RGB888toBGRA8888(&source, nil, 255, &destination, false, vImage_Flags(kvImageNoFlags)) == kvImageNoError
  }
  return converted ? buffer : nil
}

/** A picture command's body as a pixel buffer to encode, on the decode queue; nil for one that doesn't decode. */
func picture(_ body: Data) -> (buffer: CVPixelBuffer, sequence: UInt32, capturedAt: Double)? {
  guard body.count >= 13 else { finish("A picture's header was cut short") }
  let bytes = [UInt8](body.prefix(17))
  let format = bytes[0]
  let sequence = UInt32(bytes[1]) << 24 | UInt32(bytes[2]) << 16 | UInt32(bytes[3]) << 8 | UInt32(bytes[4])
  var bits: UInt64 = 0
  for index in 5..<13 { bits = bits << 8 | UInt64(bytes[index]) }
  let capturedAt = Double(bitPattern: bits)
  var image: CGImage?
  if format == 3 {
    guard let buffer = pages.compose(body) else { return nil }
    return (buffer, sequence, capturedAt)
  }
  if format == 0 {
    if let source = CGImageSourceCreateWithData(body.subdata(in: 13..<body.count) as CFData, nil) {
      image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    }
  } else if format == 1 || format == 2, bytes.count >= 17 {
    let width = Int(bytes[13]) << 8 | Int(bytes[14]), height = Int(bytes[15]) << 8 | Int(bytes[16])
    let channels = format == 1 ? 3 : 4
    guard width > 0, height > 0, body.count - 17 == width * height * channels else { finish("A raw picture's size didn't match its bytes") }
    if format == 1, overlay == nil, fit(width, height) == (width, height) {
      guard let buffer = pixelBuffer(rgb: body, at: 17, width, height) else { return nil }
      return (buffer, sequence, capturedAt)
    }
    if let provider = CGDataProvider(data: body.subdata(in: 17..<body.count) as CFData) {
      image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 8 * channels, bytesPerRow: width * channels,
                      space: CGColorSpaceCreateDeviceRGB(),
                      bitmapInfo: CGBitmapInfo(rawValue: format == 1 ? CGImageAlphaInfo.none.rawValue : CGImageAlphaInfo.last.rawValue),
                      provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
    }
  } else {
    finish("Unknown picture format \(format)")
  }
  guard let image else { return nil }
  let buffer = overlay != nil ? overlay!.compose(image, at: capturedAt / 1000) : pixelBuffer(image)
  return buffer.map { ($0, sequence, capturedAt) }
}

// MARK: A recording's composed pictures

/**
 * A recording's pictures, composed from its screencast's JPEGs (native/video-composite/composite.h): each JPEG is
 * decoded on the media engine to its own 4:2:0 planes, which libjpeg's upsampling and colour conversion turn into the
 * pixels sharp decodes it to, and the composite code lays it out and blends the host's sprites over it. Used on the
 * decode queue alone.
 */
final class Pages {
  private var session: VTDecompressionSession?
  private var format: CMVideoFormatDescription?
  /** The last page picture decoded, B,G,R,A: a picture without a JPEG draws it again. */
  private var source: UnsafeMutableRawPointer?
  private var capacity = 0
  private(set) var width = 0, height = 0

  deinit {
    source?.deallocate()
    if let session { VTDecompressionSessionInvalidate(session) }
  }

  private func reserve(_ width: Int, _ height: Int) {
    if capacity < width * height * 4 {
      source?.deallocate()
      capacity = width * height * 4
      source = UnsafeMutableRawPointer.allocate(byteCount: capacity, alignment: 64)
    }
    self.width = width
    self.height = height
  }

  /** A sequential 4:2:0 JPEG through VideoToolbox's decoder, into `source`. False when it can't. */
  private func decodePlanes(_ jpeg: UnsafeRawBufferPointer, _ width: Int, _ height: Int) -> Bool {
    if session == nil || CMVideoFormatDescriptionGetDimensions(format!).width != Int32(width) ||
        CMVideoFormatDescriptionGetDimensions(format!).height != Int32(height) {
      if let session { VTDecompressionSessionInvalidate(session) }
      session = nil
      guard CMVideoFormatDescriptionCreate(allocator: nil, codecType: kCMVideoCodecType_JPEG, width: Int32(width), height: Int32(height),
                                           extensions: nil, formatDescriptionOut: &format) == noErr, let format else { return false }
      let attributes = [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange] as CFDictionary
      guard VTDecompressionSessionCreate(allocator: nil, formatDescription: format, decoderSpecification: nil, imageBufferAttributes: attributes,
                                         outputCallback: nil, decompressionSessionOut: &session) == noErr else { return false }
    }
    guard let session else { return false }
    // The JPEG is read where it lies, for the length of this synchronous decode.
    var block: CMBlockBuffer?
    guard CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: UnsafeMutableRawPointer(mutating: jpeg.baseAddress!), blockLength: jpeg.count,
                                             blockAllocator: kCFAllocatorNull, customBlockSource: nil, offsetToData: 0, dataLength: jpeg.count,
                                             flags: 0, blockBufferOut: &block) == kCMBlockBufferNoErr else { return false }
    var sample: CMSampleBuffer?
    var size = jpeg.count
    guard CMSampleBufferCreateReady(allocator: nil, dataBuffer: block, formatDescription: format, sampleCount: 1, sampleTimingEntryCount: 0,
                                    sampleTimingArray: nil, sampleSizeEntryCount: 1, sampleSizeArray: &size, sampleBufferOut: &sample) == noErr,
          let sample else { return false }
    var planes: CVPixelBuffer?
    guard VTDecompressionSessionDecodeFrame(session, sampleBuffer: sample, flags: [], infoFlagsOut: nil, outputHandler: { status, _, image, _, _ in
      if status == noErr { planes = image }
    }) == noErr, let planes, CVPixelBufferGetPixelFormatType(planes) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
          CVPixelBufferGetWidth(planes) == width, CVPixelBufferGetHeight(planes) == height else { return false }
    CVPixelBufferLockBaseAddress(planes, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(planes, .readOnly) }
    guard let luma = CVPixelBufferGetBaseAddressOfPlane(planes, 0), let chroma = CVPixelBufferGetBaseAddressOfPlane(planes, 1) else { return false }
    reserve(width, height)
    mv_ycc420_to_bgra(luma.assumingMemoryBound(to: UInt8.self), CVPixelBufferGetBytesPerRowOfPlane(planes, 0),
                      chroma.assumingMemoryBound(to: UInt8.self), CVPixelBufferGetBytesPerRowOfPlane(planes, 1), Int32(width), Int32(height),
                      source!.assumingMemoryBound(to: UInt8.self), width * 4)
    return true
  }

  /** Any other JPEG through ImageIO, drawn in its own colour space so its pixels aren't converted for a screen. */
  private func decodeImage(_ jpeg: UnsafeRawBufferPointer) -> Bool {
    guard let data = CFDataCreateWithBytesNoCopy(nil, jpeg.baseAddress!.assumingMemoryBound(to: UInt8.self), jpeg.count, kCFAllocatorNull),
          let made = CGImageSourceCreateWithData(data, nil), let image = CGImageSourceCreateImageAtIndex(made, 0, nil) else { return false }
    reserve(image.width, image.height)
    guard let context = CGContext(data: source, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                  space: image.colorSpace ?? CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return false }
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return true
  }

  /** A format 3 picture composed into a pooled pixel buffer; nil for one that can't be. */
  func compose(_ body: Data) -> CVPixelBuffer? {
    body.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) -> CVPixelBuffer? in
      var picture = mv_picture()
      let start = bytes.baseAddress!.assumingMemoryBound(to: UInt8.self)
      guard mv_picture_read(start, bytes.count, &picture) == 0 else { finish("A composed picture was malformed") }
      if picture.jpeg_length > 0 {
        let jpeg = UnsafeRawBufferPointer(start: picture.jpeg, count: Int(picture.jpeg_length))
        var width: Int32 = 0, height: Int32 = 0, planar: Int32 = 0
        guard mv_jpeg_size(picture.jpeg, Int(picture.jpeg_length), &width, &height, &planar) == 0,
              width <= 16384, height <= 16384 else { return nil }
        guard (planar != 0 && decodePlanes(jpeg, Int(width), Int(height))) || decodeImage(jpeg) else { return nil }
      }
      guard let source, width > 0 else { return nil }
      guard let buffer = buffers.make(Int(picture.width), Int(picture.height)) else { return nil }
      CVPixelBufferLockBaseAddress(buffer, [])
      defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
      guard mv_compose(&picture, source.assumingMemoryBound(to: UInt8.self), Int32(width), Int32(height), width * 4,
                       CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self), CVPixelBufferGetBytesPerRow(buffer)) == 0 else {
        finish("A composed picture named a sprite it wasn't given")
      }
      return buffer
    }
  }
}

let pages = Pages()

// MARK: Pictures written out (draw)

/** A picture as raw RGB on the output, instead of encoded. */
func drawn(_ buffer: CVPixelBuffer, sequence: UInt32) {
  CVPixelBufferLockBaseAddress(buffer, .readOnly)
  defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
  let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer), row = CVPixelBufferGetBytesPerRow(buffer)
  var packet = Data(be32(8 + width * height * 3) + be16(width) + be16(height) + be32(Int(sequence)))
  packet.reserveCapacity(12 + width * height * 3)
  let pixels = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
  var rgb = [UInt8](repeating: 0, count: width * 3)
  for y in 0..<height {
    let line = pixels + y * row
    for x in 0..<width {
      rgb[x * 3] = line[x * 4 + 2]
      rgb[x * 3 + 1] = line[x * 4 + 1]
      rgb[x * 3 + 2] = line[x * 4]
    }
    packet.append(contentsOf: rgb)
  }
  output.async {
    stats.frames += 1
    FileHandle.standardOutput.write(packet)
  }
}

/** The last picture taken, for a draw's "again". */
var lastDrawn: CVPixelBuffer?

// MARK: A video under pictures

/**
 * A video's frames read in order with AVFoundation, each the one shown at a picture's time (the last one held past
 * its end), letterboxed into the picture's size on a dark ground, with the picture drawn over it.
 */
final class Overlay {
  private let reader: AVAssetReader
  private let output: AVAssetReaderTrackOutput
  /** Decoded frames copied out of the reader's buffers, which it decodes the next frames into. */
  private var current: CGImage?
  private var next: (time: Double, image: CGImage?)?
  private var done = false

  init(_ url: URL) {
    let asset = AVURLAsset(url: url)
    let semaphore = DispatchSemaphore(value: 0)
    var found: AVAssetTrack?
    Task {
      found = try? await asset.loadTracks(withMediaType: .video).first
      semaphore.signal()
    }
    semaphore.wait()
    guard let track = found, let reader = try? AVAssetReader(asset: asset) else { finish("The video can't be read") }
    output = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
    reader.add(output)
    guard reader.startReading() else { finish("The video can't be read: \(reader.error?.localizedDescription ?? "unknown")") }
    self.reader = reader
    advance()
  }

  private func advance() {
    guard !done, let sample = output.copyNextSampleBuffer() else {
      done = true
      next = nil
      return
    }
    var image: CGImage?
    if let buffer = sample.imageBuffer {
      var wrapped: CGImage?
      VTCreateCGImageFromCVPixelBuffer(buffer, options: nil, imageOut: &wrapped)
      if let wrapped, let space = wrapped.colorSpace,
         let copy = CGContext(data: nil, width: wrapped.width, height: wrapped.height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                              bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) {
        copy.draw(wrapped, in: CGRect(x: 0, y: 0, width: wrapped.width, height: wrapped.height))
        image = copy.makeImage()
      }
    }
    next = (sample.presentationTimeStamp.seconds, image)
  }

  func compose(_ picture: CGImage, at time: Double) -> CVPixelBuffer? {
    while let upcoming = next, upcoming.time <= time + 1e-6 {
      if let image = upcoming.image { current = image }
      advance()
    }

    let width = picture.width & ~1, height = picture.height & ~1
    guard let buffer = buffers.make(width, height) else { return nil }
    CVPixelBufferLockBaseAddress(buffer, [])
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    // Drawn in the video's own color space, so its pixels come out as they went in rather than converted for a screen.
    let frame = current
    let space = frame?.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    guard let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: space,
                                  bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue) else { return nil }
    context.setFillColor(red: 0x17 / 255, green: 0x16 / 255, blue: 0x14 / 255, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.interpolationQuality = .high
    if let frame {
      let scale = min(Double(width) / Double(frame.width), Double(height) / Double(frame.height))
      let drawn = CGSize(width: Double(frame.width) * scale, height: Double(frame.height) * scale)
      context.draw(frame, in: CGRect(x: (Double(width) - drawn.width) / 2, y: (Double(height) - drawn.height) / 2, width: drawn.width, height: drawn.height))
    }
    context.draw(picture, in: CGRect(x: 0, y: 0, width: width, height: height))
    return buffer
  }
}

let overlay: Overlay? = { if case .overlay(let url) = options.source { return Overlay(url) } else { return nil } }()

// MARK: ScreenCaptureKit

final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
  var stream: SCStream?
  var configuration = SCStreamConfiguration()
  /** The source's size in pixels, which the box scales. */
  var size = (width: 0, height: 0)
  var sequence: UInt32 = 0

  func start() async {
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
      let filter: SCContentFilter
      switch options.source {
      case .window(let id):
        guard let window = content.windows.first(where: { $0.windowID == id }) else { finish("That window is gone") }
        filter = SCContentFilter(desktopIndependentWindow: window)
      case .display(let id):
        guard let display = content.displays.first(where: { id == nil || $0.displayID == id }) else { finish("That display is gone") }
        filter = SCContentFilter(display: display, excludingWindows: [])
      case .frames, .draw, .overlay: return
      }
      let scale = Double(filter.pointPixelScale)
      size = (Int(filter.contentRect.width * scale), Int(filter.contentRect.height * scale))
      configure()
      // The encoder's sessions start being made while the capture starts, at the size its frames will come at.
      let (width, height) = (configuration.width, configuration.height)
      work.async { encoder.prewarm(width, height) }
      let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
      try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: work)
      try await stream.startCapture()
      self.stream = stream
    } catch {
      finish("Screen capture isn't allowed or failed: \(error.localizedDescription)")
    }
  }

  func configure() {
    let (width, height) = fit(size.width, size.height)
    configuration.width = width
    configuration.height = height
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(options.fps))
    // The encoder's own format: no conversion between the capture and the media engine.
    configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    configuration.queueDepth = 4
    configuration.showsCursor = false
    configuration.scalesToFit = true
  }

  func resize() {
    configure()
    stream?.updateConfiguration(configuration) { _ in }
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, sample.isValid, let buffer = sample.imageBuffer else { return }
    // ScreenCaptureKit marks a frame that repeats the last picture `idle`: nothing to encode.
    let info = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[String: Any]]
    guard let attachments = info?.first, let raw = attachments[SCStreamFrameInfo.status.rawValue] as? Int,
          SCFrameStatus(rawValue: raw) == .complete else { return }
    // A window's capture repeats its picture as `complete` frames at the capture's rate, each with a dirty
    // rectangle, so the planes themselves say whether this one differs: compared whole, so a caret's blink counts.
    if !changed(buffer) { return }
    sequence += 1
    encoder.encode(buffer, sequence: sequence, capturedAt: Date().timeIntervalSince1970 * 1000)
  }

  /** The last picture's planes, to compare the next with. */
  private var previous = [Data]()

  private func changed(_ buffer: CVPixelBuffer) -> Bool {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    var planes = [Data]()
    for plane in 0..<max(1, CVPixelBufferGetPlaneCount(buffer)) {
      guard let base = CVPixelBufferGetBaseAddressOfPlane(buffer, plane) else { return true }
      planes.append(Data(bytes: base, count: CVPixelBufferGetBytesPerRowOfPlane(buffer, plane) * CVPixelBufferGetHeightOfPlane(buffer, plane)))
    }
    defer { previous = planes }
    return planes != previous
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    finish("The capture ended: \(error.localizedDescription)")
  }
}

let capture = Capture()
switch options.source {
case .frames, .draw, .overlay: break
default:
  // ScreenCaptureKit needs this process's window server connection, which nothing else here would open.
  _ = CGMainDisplayID()
  Task { await capture.start() }
}

// MARK: Commands

/** Exactly `count` bytes of the input, or nil at its end. */
func readInput(_ count: Int) -> Data? {
  if count == 0 { return Data() }
  let bytes = UnsafeMutableRawPointer.allocate(byteCount: count, alignment: 16)
  var got = 0
  while got < count {
    let read = Darwin.read(STDIN_FILENO, bytes + got, count - got)
    if read > 0 {
      got += read
    } else if read < 0 && errno == EINTR {
      continue
    } else {
      bytes.deallocate()
      return nil
    }
  }
  return Data(bytesNoCopy: bytes, count: count, deallocator: .custom { pointer, _ in pointer.deallocate() })
}

/** The input ended: what was read is encoded and written, then the summary. */
func ended() -> Never {
  decode.sync {}
  work.sync { encoder.end() }
  finish(nil)
}

/**
 * One command, in order behind every picture before it: each passes through the decode queue and then the work queue,
 * as a picture does, and the input goes on being read meanwhile.
 */
func command(_ type: UInt8, _ body: Data) {
  let bytes = [UInt8](body.prefix(4))
  switch type {
  case UInt8(ascii: "F") where body.first == 4 && body.count == 13:
    // The last picture again: nothing to decode, but in order behind the pictures before it.
    let head = [UInt8](body)
    let sequence = UInt32(head[1]) << 24 | UInt32(head[2]) << 16 | UInt32(head[3]) << 8 | UInt32(head[4])
    var bits: UInt64 = 0
    for index in 5..<13 { bits = bits << 8 | UInt64(head[index]) }
    let capturedAt = Double(bitPattern: bits)
    inflight.wait()
    decode.async {
      work.async {
        if case .draw = options.source {
          if let lastDrawn { drawn(lastDrawn, sequence: sequence) }
        } else {
          encoder.repeatLast(sequence: sequence, capturedAt: capturedAt)
        }
        inflight.signal()
      }
    }
  case UInt8(ascii: "F"):
    inflight.wait()
    decode.async {
      guard let made = picture(body) else {
        inflight.signal()
        return
      }
      work.async {
        if case .draw = options.source {
          lastDrawn = made.buffer
          drawn(made.buffer, sequence: made.sequence)
        } else {
          encoder.encode(made.buffer, sequence: made.sequence, capturedAt: made.capturedAt)
        }
        inflight.signal()
      }
    }
  case UInt8(ascii: "S"):
    decode.async {
      body.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
        if mv_sprite_put(raw.baseAddress!.assumingMemoryBound(to: UInt8.self), raw.count) != 0 { finish("A sprite was malformed or past the limits") }
      }
    }
  case UInt8(ascii: "X"):
    decode.async {
      body.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
        if mv_sprite_release(raw.baseAddress!.assumingMemoryBound(to: UInt8.self), raw.count) != 0 { finish("A sprite release was malformed") }
      }
    }
  case UInt8(ascii: "K"):
    decode.async { work.async { encoder.again() } }
  case UInt8(ascii: "B") where body.count == 4:
    let width = Int(bytes[0]) << 8 | Int(bytes[1]), height = Int(bytes[2]) << 8 | Int(bytes[3])
    decode.async {
      options.box = width > 0 && height > 0 ? (width, height) : nil
      work.async { capture.resize() }
    }
  case UInt8(ascii: "R") where body.count == 4:
    let bitrate = Int(bytes[0]) << 24 | Int(bytes[1]) << 16 | Int(bytes[2]) << 8 | Int(bytes[3])
    decode.async { work.async { encoder.setBitrate(bitrate) } }
  default:
    finish("Unknown command")
  }
}

// Live video's pictures come at the viewers' box: its sessions start being made before the first.
if case .frames = options.source, lowLatency, let box = options.box {
  let (width, height) = fit(box.width, box.height)
  work.async { encoder.prewarm(width, height) }
}

/** Reads commands until the input ends, each read into its own buffer, released once its picture is encoded. */
Thread.detachNewThread {
  while true {
    autoreleasepool {
      guard let head = readInput(5) else { ended() }
      let length = Int(head[1]) << 24 | Int(head[2]) << 16 | Int(head[3]) << 8 | Int(head[4])
      guard length <= 64 << 20 else { finish("A command was too long") }
      guard let body = readInput(length) else { ended() }
      command(head[0], body)
    }
  }
}

signal(SIGPIPE, SIG_IGN)
signal(SIGTERM) { _ in finish(nil) }
dispatchMain()
