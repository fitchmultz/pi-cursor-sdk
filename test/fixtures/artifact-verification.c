#define _DARWIN_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static int extractor_main(int argc, char **argv);
static int clone_parent(int fd);
static int close_parent(int fd);
static int stat_directory(int parent, const char *name, struct stat *result, int flags);
static ssize_t write_payload(int fd, const void *buffer, size_t length);
#define dup clone_parent
#define close close_parent
#define fstatat stat_directory
#define write write_payload
#define main extractor_main
#include "../../scripts/platform-smoke/artifact-openat-extract.c"
#undef main
#undef write
#undef fstatat
#undef close
#undef dup

static bool swap_directory;
static bool swapped;
static bool fail_journal_close;
static bool directory_observed;
static int journal_parent = -1;

static int clone_parent(int fd) {
    const int clone = dup(fd);
    if (fail_journal_close && directory_observed && journal_parent < 0) {
        journal_parent = clone;
    }
    return clone;
}

static int close_parent(int fd) {
    const int result = close(fd);
    if (result == 0 && fd == journal_parent) {
        journal_parent = -1;
        errno = EIO;
        return -1;
    }
    return result;
}

static int stat_directory(int parent, const char *name, struct stat *result, int flags) {
    if (fstatat(parent, name, result, flags) != 0)
        return -1;
    directory_observed = S_ISDIR(result->st_mode);
    // Substitute a real directory between mkdir verification and reopening it.
    if (swap_directory && !swapped && S_ISDIR(result->st_mode)) {
        if (renameat(parent, name, parent, "moved") || mkdirat(parent, name, 0700))
            return -1;
        swapped = true;
        if (puts("swapped") == EOF || fflush(stdout) == EOF) {
            return -1;
        }
    }
    return 0;
}

static ssize_t write_payload(int fd, const void *buffer, size_t length) {
    const ssize_t written = write(fd, buffer, length);
    if (written <= 0)
        return written;
    if (!swap_directory && !fail_journal_close && ftruncate(fd, 0) != 0)
        return -1;
    if (puts("wrote") == EOF || fflush(stdout) == EOF)
        return -1;
    return written;
}

int main(int argc, char **argv) {
    if (argc != 5)
        return 1;
    swap_directory = strcmp(argv[4], "swap") == 0;
    fail_journal_close = strcmp(argv[4], "close") == 0;
    return extractor_main(4, argv);
}
