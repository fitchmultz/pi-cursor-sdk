#define _DARWIN_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

static int stat_directory(int parent, const char *name, struct stat *result, int flags);
static ssize_t write_payload(int fd, const void *buffer, size_t length);
#define fstatat stat_directory
#define write write_payload
#define main extractor_main
#include "../../scripts/platform-smoke/artifact-openat-extract.c"
#undef main
#undef write
#undef fstatat

static bool swap_directory;
static bool swapped;

static int stat_directory(int parent, const char *name, struct stat *result, int flags) {
    if (fstatat(parent, name, result, flags) != 0)
        return -1;
    // Substitute a real directory between mkdir verification and reopening it.
    if (swap_directory && !swapped && S_ISDIR(result->st_mode)) {
        if (renameat(parent, name, parent, "moved") || mkdirat(parent, name, 0700))
            return -1;
        swapped = true;
        puts("swapped");
    }
    return 0;
}

static ssize_t write_payload(int fd, const void *buffer, size_t length) {
    const ssize_t written = write(fd, buffer, length);
    if (written > 0 && !swap_directory && ftruncate(fd, 0) != 0)
        return -1;
    puts("wrote");
    return written;
}

int main(int argc, char **argv) {
    if (argc != 5)
        return 1;
    swap_directory = strcmp(argv[4], "swap") == 0;
    return extractor_main(4, argv);
}
