// Drive only the in-memory decoder, never the extraction or filesystem operations.
int extractor_main(int argc, char **argv);
#define main extractor_main
#include "../../scripts/platform-smoke/artifact-openat-extract.c"
#undef main

int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size);
int LLVMFuzzerTestOneInput(const uint8_t *data, size_t size) {
    InputFile *files = nullptr;
    uint32_t count = 0;
    if (parse_input(data, size, &files, &count)) {
        free_input_files(files, count);
    }
    return 0;
}
