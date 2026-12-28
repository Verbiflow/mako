// Hears file changes for Mako's watcher child on a Mac.
//
// FSEvents hands a process its events in a buffer, and drops them ("dropped by the client") once the process doesn't
// read that buffer fast enough. @parcel/watcher does its work inside the callback that reads it, on one thread for every
// stream: a regular expression for each ignore glob, one or two looks at the disk and, for a folder deleted, a walk of
// every path it has heard. Eight worktrees checking out a branch at once dropped events 634 times that way, and each
// drop cost a rescan of a whole worktree. Here the callback only notes the path; everything else happens on another
// queue, where a path heard again before it is sent is still sent once.
//
// It speaks frames over its standard streams: a 32-bit length, then that many bytes. A frame starts with one byte that
// says what it is and the 32-bit id the host gave; numbers are little-endian, and a string is a 32-bit length and its
// bytes.
//
//   in   'S' id root n excluded... m quiet...   hear changes under root. `excluded` paths (at most eight) are left out
//                                               by the system itself, there now or not, themselves too; a path inside a folder named one
//                                               of `quiet`, at any depth, is left out here, but not that folder's own
//   in   'U' id                                 stop hearing them
//
//   out  'R' id                                 the watch began
//   out  'F' id why                             it couldn't
//   out  'E' id n (kind path)...                changes: 'c' came, 'u' changed, 'd' gone
//   out  'D' id reason                          events were dropped: 'c' this process was too slow, 'k' the kernel, 'e' the system folded
//                                               too many into one, 'r' the root was replaced
//   out  'G' id                                 the root is gone; its watch ended
//
// It exits when its standard input closes, so it never outlives the child that started it.

#include <CoreServices/CoreServices.h>
#include <sys/attr.h>
#include <dispatch/dispatch.h>
#include <errno.h>
#include <limits.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/// Distinct paths one watch holds unsent. Past it the paths are let go and the watch says events were folded: whoever
/// reads it is behind by more files than most checkouts hold.
#define MOST_PENDING 200000
/// Paths in one frame, so a reader takes a burst a piece at a time.
#define FRAME_PATHS 2000
/// The system ignores the whole list of exclusions when it holds more than this.
#define MOST_EXCLUDED 8

/// What an event says happened to an item. An event with none of these (a hard link's or a clone's bookkeeping) is no change.
static const FSEventStreamEventFlags CHANGED = kFSEventStreamEventFlagItemCreated | kFSEventStreamEventFlagItemRemoved |
    kFSEventStreamEventFlagItemInodeMetaMod | kFSEventStreamEventFlagItemRenamed | kFSEventStreamEventFlagItemModified |
    kFSEventStreamEventFlagItemFinderInfoMod | kFSEventStreamEventFlagItemChangeOwner | kFSEventStreamEventFlagItemXattrMod;

static void *must(void *memory) {
  if (!memory) {
    fputs("mako-file-events: out of memory\n", stderr);
    exit(1);
  }
  return memory;
}

// Bytes that grow.

typedef struct {
  uint8_t *bytes;
  size_t length, room;
} Buffer;

static void reserve(Buffer *buffer, size_t more) {
  if (buffer->length + more <= buffer->room) return;
  size_t room = buffer->room ? buffer->room : 4096;
  while (room < buffer->length + more) room *= 2;
  buffer->bytes = must(realloc(buffer->bytes, room));
  buffer->room = room;
}

static void putBytes(Buffer *buffer, const void *bytes, size_t length) {
  reserve(buffer, length);
  memcpy(buffer->bytes + buffer->length, bytes, length);
  buffer->length += length;
}

static void putNumber(Buffer *buffer, uint32_t value) { putBytes(buffer, &value, sizeof value); }
static void putByte(Buffer *buffer, uint8_t value) { putBytes(buffer, &value, 1); }
static void putString(Buffer *buffer, const char *text) {
  size_t length = strlen(text);
  putNumber(buffer, (uint32_t)length);
  putBytes(buffer, text, length);
}

/// Begin a frame: room for its length, then what it is and whose.
static void beginFrame(Buffer *buffer, char kind, uint32_t id) {
  buffer->length = 0;
  putNumber(buffer, 0);
  putByte(buffer, (uint8_t)kind);
  putNumber(buffer, id);
}

/// Frames are written whole, from any queue.
static dispatch_queue_t writing;

static void sendFrame(Buffer *buffer) {
  uint32_t length = (uint32_t)(buffer->length - sizeof(uint32_t));
  memcpy(buffer->bytes, &length, sizeof length);
  dispatch_sync(writing, ^{
    size_t sent = 0;
    while (sent < buffer->length) {
      ssize_t wrote = write(STDOUT_FILENO, buffer->bytes + sent, buffer->length - sent);
      if (wrote > 0) sent += (size_t)wrote;
      else if (wrote < 0 && errno != EINTR) exit(0); // The child that reads this is gone.
    }
  });
}

static void sendPlain(char kind, uint32_t id) {
  Buffer frame = {0};
  beginFrame(&frame, kind, id);
  sendFrame(&frame);
  free(frame.bytes);
}

static void sendByte(char kind, uint32_t id, uint8_t value) {
  Buffer frame = {0};
  beginFrame(&frame, kind, id);
  putByte(&frame, value);
  sendFrame(&frame);
  free(frame.bytes);
}

static void sendText(char kind, uint32_t id, const char *text) {
  Buffer frame = {0};
  beginFrame(&frame, kind, id);
  putString(&frame, text);
  sendFrame(&frame);
  free(frame.bytes);
}

// Paths heard and not yet sent, each once, in the order first heard.

typedef struct {
  uint32_t at, length, hash;
  FSEventStreamEventFlags flags;
} Heard;

typedef struct {
  Buffer text;      // Every path, each ended by a zero byte.
  Heard *heard;
  uint32_t count, room;
  uint32_t *slots;  // Indexes into `heard`, one past; zero is empty.
  uint32_t slotCount;
} Paths;

static void clearPaths(Paths *paths) {
  free(paths->text.bytes);
  free(paths->heard);
  free(paths->slots);
  memset(paths, 0, sizeof *paths);
}

static void growSlots(Paths *paths) {
  uint32_t count = paths->slotCount ? paths->slotCount * 2 : 256;
  uint32_t *slots = must(calloc(count, sizeof *slots));
  for (uint32_t index = 0; index < paths->count; index++) {
    uint32_t slot = paths->heard[index].hash & (count - 1);
    while (slots[slot]) slot = (slot + 1) & (count - 1);
    slots[slot] = index + 1;
  }
  free(paths->slots);
  paths->slots = slots;
  paths->slotCount = count;
}

static void addPath(Paths *paths, const char *path, FSEventStreamEventFlags flags) {
  if ((paths->count + 1) * 2 > paths->slotCount) growSlots(paths);
  size_t length = strlen(path);
  uint32_t hash = 2166136261u;
  for (size_t index = 0; index < length; index++) hash = (hash ^ (uint8_t)path[index]) * 16777619u;
  uint32_t slot = hash & (paths->slotCount - 1);
  for (; paths->slots[slot]; slot = (slot + 1) & (paths->slotCount - 1)) {
    Heard *known = &paths->heard[paths->slots[slot] - 1];
    if (known->hash != hash || known->length != length || memcmp(paths->text.bytes + known->at, path, length)) continue;
    known->flags |= flags;
    return;
  }
  if (paths->count == paths->room) {
    paths->room = paths->room ? paths->room * 2 : 128;
    paths->heard = must(realloc(paths->heard, paths->room * sizeof *paths->heard));
  }
  paths->heard[paths->count] = (Heard){.at = (uint32_t)paths->text.length, .length = (uint32_t)length, .hash = hash, .flags = flags};
  putBytes(&paths->text, path, length + 1);
  paths->slots[slot] = ++paths->count;
}

// A list of strings from a request.

typedef struct {
  char **items;
  uint32_t count;
} Strings;

static void freeStrings(Strings *strings) {
  for (uint32_t index = 0; index < strings->count; index++) free(strings->items[index]);
  free(strings->items);
  *strings = (Strings){0};
}

static CFArrayRef pathArray(char *const *items, uint32_t count) {
  CFMutableArrayRef array = CFArrayCreateMutable(NULL, count, &kCFTypeArrayCallBacks);
  for (uint32_t index = 0; index < count; index++) {
    CFStringRef path = CFStringCreateWithFileSystemRepresentation(NULL, items[index]);
    if (!path) continue;
    CFArrayAppendValue(array, path);
    CFRelease(path);
  }
  return array;
}

/// A stream over `root` on `queue`, started; null when the system refuses it.
static FSEventStreamRef openStream(char *root, const Strings *excluded, FSEventStreamCallback heard, void *context, dispatch_queue_t queue) {
  FSEventStreamContext info = {0, context, NULL, NULL, NULL};
  CFArrayRef watched = pathArray(&root, 1);
  FSEventStreamRef stream = CFArrayGetCount(watched)
      ? FSEventStreamCreate(NULL, heard, &info, watched, kFSEventStreamEventIdSinceNow, 0.001, kFSEventStreamCreateFlagFileEvents | kFSEventStreamCreateFlagWatchRoot)
      : NULL;
  CFRelease(watched);
  if (!stream) return NULL;
  if (excluded->count) {
    CFArrayRef left = pathArray(excluded->items, excluded->count < MOST_EXCLUDED ? excluded->count : MOST_EXCLUDED);
    FSEventStreamSetExclusionPaths(stream, left);
    CFRelease(left);
  }
  FSEventStreamSetDispatchQueue(stream, queue);
  if (FSEventStreamStart(stream)) return stream;
  FSEventStreamInvalidate(stream);
  FSEventStreamRelease(stream);
  return NULL;
}

static void closeStream(FSEventStreamRef stream) {
  FSEventStreamStop(stream);
  FSEventStreamInvalidate(stream);
  FSEventStreamRelease(stream);
}

/// Whether `path` is one of the folders left out: the system says nothing inside one, but still that it came or changed.
static bool isExcluded(const Strings *excluded, const char *path) {
  for (uint32_t index = 0; index < excluded->count; index++)
    if (!strcmp(excluded->items[index], path)) return true;
  return false;
}

static uint8_t dropReason(FSEventStreamEventFlags flags) {
  return flags & kFSEventStreamEventFlagUserDropped ? 'c' : flags & kFSEventStreamEventFlagKernelDropped ? 'k' : 'e';
}

// Watches.

typedef struct Watch {
  struct Watch *next;
  uint32_t id;
  char *root;
  size_t rootLength;
  Strings excluded, quiet;
  FSEventStreamRef stream;
  // Shared by the queue that hears and the one that sends, under `reading`.
  Paths pending;
  uint8_t dropped;
  bool rootMoved, sending;
  // Under `sendingQueue`.
  bool ended;
} Watch;

/// Every stream's callback, and nothing slower than a copy: what keeps the system's buffer from filling.
static dispatch_queue_t reading;
/// Looks at the disk and writes what was heard.
static dispatch_queue_t sendingQueue;
static Watch *watches;

/// Whether `path` is inside a folder with one of the watch's quiet names, below its root.
static bool insideQuiet(const Watch *watch, const char *path) {
  if (strncmp(path, watch->root, watch->rootLength) || path[watch->rootLength] != '/') return false;
  for (const char *part = path + watch->rootLength + 1, *end; (end = strchr(part, '/')); part = end + 1) {
    size_t length = (size_t)(end - part);
    for (uint32_t index = 0; index < watch->quiet.count; index++)
      if (!strncmp(watch->quiet.items[index], part, length) && !watch->quiet.items[index][length]) return true;
  }
  return false;
}

static void sendHeard(Watch *watch);

static void heardLive(ConstFSEventStreamRef stream, void *context, size_t count, void *given, const FSEventStreamEventFlags flags[], const FSEventStreamEventId ids[]) {
  (void)stream;
  (void)ids;
  Watch *watch = context;
  char **paths = given;
  for (size_t index = 0; index < count; index++) {
    if (flags[index] & kFSEventStreamEventFlagRootChanged) watch->rootMoved = true;
    if (flags[index] & kFSEventStreamEventFlagMustScanSubDirs) watch->dropped = dropReason(flags[index]);
    if (!(flags[index] & CHANGED) || isExcluded(&watch->excluded, paths[index]) || insideQuiet(watch, paths[index])) continue;
    addPath(&watch->pending, paths[index], flags[index]);
  }
  if (watch->pending.count > MOST_PENDING) {
    clearPaths(&watch->pending);
    if (!watch->dropped) watch->dropped = 'e';
  }
  if (watch->sending || !(watch->pending.count || watch->dropped || watch->rootMoved)) return;
  watch->sending = true;
  dispatch_async(sendingQueue, ^{ sendHeard(watch); });
}

static bool listen(Watch *watch) {
  watch->stream = openStream(watch->root, &watch->excluded, heardLive, watch, reading);
  return watch->stream != NULL;
}

/// On `sendingQueue`: what `watch` heard since it last sent, and again while more came meanwhile.
static void sendHeard(Watch *watch) {
  __block Paths paths;
  __block uint8_t dropped;
  __block bool moved;
  dispatch_sync(reading, ^{
    paths = watch->pending;
    memset(&watch->pending, 0, sizeof watch->pending);
    dropped = watch->dropped;
    watch->dropped = 0;
    moved = watch->rootMoved;
    watch->rootMoved = false;
    watch->sending = false;
  });
  if (!watch->ended) {
    Buffer frame = {0};
    for (uint32_t from = 0; from < paths.count; from += FRAME_PATHS) {
      uint32_t upTo = from + FRAME_PATHS < paths.count ? from + FRAME_PATHS : paths.count;
      beginFrame(&frame, 'E', watch->id);
      putNumber(&frame, upTo - from);
      for (uint32_t index = from; index < upTo; index++) {
        const Heard *heard = &paths.heard[index];
        const char *path = (const char *)paths.text.bytes + heard->at;
        struct stat found;
        bool came = heard->flags & (kFSEventStreamEventFlagItemCreated | kFSEventStreamEventFlagItemRenamed);
        putByte(&frame, lstat(path, &found) ? 'd' : came ? 'c' : 'u');
        putNumber(&frame, heard->length);
        putBytes(&frame, path, heard->length);
      }
      sendFrame(&frame);
    }
    free(frame.bytes);
    if (dropped) sendByte('D', watch->id, dropped);
    if (moved) {
      // The root was removed, moved away or replaced: its stream follows neither what is there now nor what went.
      struct stat found;
      closeStream(watch->stream);
      watch->stream = NULL;
      if (stat(watch->root, &found) || !S_ISDIR(found.st_mode) || !listen(watch)) {
        watch->ended = true;
        sendPlain('G', watch->id);
      } else sendByte('D', watch->id, 'r');
    }
  }
  clearPaths(&paths);
}

static void startWatch(Watch *watch) {
  struct stat found;
  if (stat(watch->root, &found)) sendText('F', watch->id, strerror(errno));
  else if (!S_ISDIR(found.st_mode)) sendText('F', watch->id, strerror(ENOTDIR));
  else if (!listen(watch)) sendText('F', watch->id, "The system started no stream of file events");
  else {
    watch->next = watches;
    watches = watch;
    sendPlain('R', watch->id);
    return;
  }
  free(watch->root);
  freeStrings(&watch->excluded);
  freeStrings(&watch->quiet);
  free(watch);
}

static void stopWatch(uint32_t id) {
  for (Watch **at = &watches; *at; at = &(*at)->next) {
    Watch *watch = *at;
    if (watch->id != id) continue;
    *at = watch->next;
    if (watch->stream) closeStream(watch->stream);
    watch->ended = true;
    // After whatever its last callback queued: nothing names it from then on.
    dispatch_async(reading, ^{
      dispatch_async(sendingQueue, ^{
        clearPaths(&watch->pending);
        free(watch->root);
        freeStrings(&watch->excluded);
        freeStrings(&watch->quiet);
        free(watch);
      });
    });
    return;
  }
}

// Requests.

typedef struct {
  const uint8_t *at, *end;
  bool bad;
} Request;

static uint32_t takeNumber(Request *request) {
  uint32_t value = 0;
  if (request->end - request->at < (ptrdiff_t)sizeof value) {
    request->bad = true;
    return 0;
  }
  memcpy(&value, request->at, sizeof value);
  request->at += sizeof value;
  return value;
}

static char *takeString(Request *request) {
  uint32_t length = takeNumber(request);
  if (request->bad || request->end - request->at < (ptrdiff_t)length) {
    request->bad = true;
    return NULL;
  }
  char *text = must(malloc(length + 1));
  memcpy(text, request->at, length);
  text[length] = 0;
  request->at += length;
  return text;
}

static Strings takeStrings(Request *request) {
  uint32_t count = takeNumber(request);
  Strings strings = {0};
  if (request->bad || request->end - request->at < (ptrdiff_t)count) {
    request->bad = true;
    return strings;
  }
  strings.items = must(calloc(count ? count : 1, sizeof *strings.items));
  while (strings.count < count) {
    char *item = takeString(request);
    if (!item) break;
    strings.items[strings.count++] = item;
  }
  return strings;
}

static bool readWhole(void *into, size_t length) {
  size_t got = 0;
  while (got < length) {
    ssize_t count = read(STDIN_FILENO, (uint8_t *)into + got, length - got);
    if (count > 0) got += (size_t)count;
    else if (count == 0 || errno != EINTR) return false;
  }
  return true;
}

static void perform(const uint8_t *bytes, size_t length) {
  Request request = {bytes + 1, bytes + length, false};
  uint32_t id = takeNumber(&request);
  switch (bytes[0]) {
    case 'S': {
      Watch *watch = must(calloc(1, sizeof *watch));
      watch->id = id;
      watch->root = takeString(&request);
      watch->excluded = takeStrings(&request);
      watch->quiet = takeStrings(&request);
      if (request.bad) exit(2);
      watch->rootLength = strlen(watch->root);
      dispatch_async(sendingQueue, ^{ startWatch(watch); });
      return;
    }
    case 'U':
      if (request.bad) exit(2);
      dispatch_async(sendingQueue, ^{ stopWatch(id); });
      return;
    default:
      exit(2);
  }
}

// One short-lived batch from the footprint worker. No watches or directory walks. Ask for identity and
// private data together so a replacement or a new hard link invalidates the observation.
#if defined(ATTR_CMNEXT_PRIVATESIZE) && defined(FSOPT_NOFOLLOW_ANY)
static int privateSizes(void) {
  struct attrlist attrs = {
    .bitmapcount = ATTR_BIT_MAP_COUNT,
    .commonattr = ATTR_CMN_RETURNED_ATTRS | ATTR_CMN_DEVID | ATTR_CMN_CHGTIME | ATTR_CMN_FILEID,
    .fileattr = ATTR_FILE_LINKCOUNT,
    .forkattr = ATTR_CMNEXT_PRIVATESIZE,
  };
  struct __attribute__((packed, aligned(4))) {
    uint32_t length;
    attribute_set_t returned;
    dev_t device;
    struct timespec changed;
    uint64_t inode;
    uint32_t links;
    uint64_t bytes;
  } result;
  for (int i = 0; i < 128; i++) {
    char path[PATH_MAX];
    uint32_t length;
    if (!readWhole(&length, sizeof length)) break;
    if (!length || length >= sizeof path || !readWhole(path, length)) return 2;
    path[length] = 0;
    if (getattrlist(path, &attrs, &result, sizeof result, FSOPT_NOFOLLOW_ANY | FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED)
        || result.length != sizeof result || result.returned.commonattr != attrs.commonattr
        || result.returned.fileattr != attrs.fileattr || result.returned.forkattr != attrs.forkattr
        || result.returned.volattr || result.returned.dirattr || result.links != 1) {
      puts("unknown");
      continue;
    }
    printf("%d:%llu:%lld %llu\n", result.device, result.inode,
           result.changed.tv_sec * 1000000000LL + result.changed.tv_nsec, result.bytes);
  }
  return 0;
}
#endif

int main(int argc, char **argv) {
  if (argc != 1) {
#if defined(ATTR_CMNEXT_PRIVATESIZE) && defined(FSOPT_NOFOLLOW_ANY)
    if (argc == 2 && strcmp(argv[1], "--private-sizes") == 0) return privateSizes();
#else
    (void)argv;
#endif
    return 2;
  }
  dispatch_queue_attr_t prompt = dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0);
  reading = dispatch_queue_create("mako.file-events.reading", prompt);
  sendingQueue = dispatch_queue_create("mako.file-events.sending", DISPATCH_QUEUE_SERIAL);
  writing = dispatch_queue_create("mako.file-events.writing", DISPATCH_QUEUE_SERIAL);
  for (;;) {
    uint32_t length;
    if (!readWhole(&length, sizeof length)) return 0;
    if (length < 5 || length > 16 * 1024 * 1024) return 2;
    uint8_t *bytes = must(malloc(length));
    if (!readWhole(bytes, length)) return 0;
    perform(bytes, length);
    free(bytes);
  }
}
