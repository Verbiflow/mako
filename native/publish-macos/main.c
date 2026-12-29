// The host starts us inside the destination directory. Keep that directory
// pinned and address the destination by one leaf even if an ancestor moves.
#include <errno.h>
#include <inttypes.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

static int matches(const char *path, const char *device, const char *inode) {
    struct stat entry;
    if (lstat(path, &entry) != 0) return 0;
    // Compare the complete decimal strings, including inodes beyond JS's safe integer range.
    char dev[32], ino[32];
    snprintf(dev, sizeof dev, "%" PRIu64, (uint64_t)entry.st_dev);
    snprintf(ino, sizeof ino, "%" PRIu64, (uint64_t)entry.st_ino);
    return !strcmp(dev, device) && !strcmp(ino, inode);
}

int main(int argc, char **argv) {
    if (argc != 8 || strcmp(argv[1], "publish-v1") || argv[2][0] != '/') return 1;
    const char *leaf = argv[3];
    if (!*leaf || strchr(leaf, '/') || !strcmp(leaf, ".") || !strcmp(leaf, "..")) return 1;
    int result = EIO;
    if (matches(".", argv[4], argv[5]) && matches(argv[2], argv[6], argv[7]))
        result = renamex_np(argv[2], leaf, RENAME_EXCL) == 0 ? 0 : errno;
    printf("%d\n", result);
    return 0;
}
