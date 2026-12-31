#include "../../scripts/platform-smoke/compat_c23.h"

#include <stdio.h>

#define CHECK(expr)                                                                  \
    do {                                                                             \
        if (!(expr)) {                                                               \
            fprintf(stderr, "%s:%d: check failed: %s\n", __FILE__, __LINE__, #expr); \
            return EXIT_FAILURE;                                                     \
        }                                                                            \
    } while (false)

int main(void) {
    size_t size = 0u;
    CHECK(!compat_ckd_add(&size, (size_t)3u, (size_t)5u) && size == 8u);
    CHECK(!compat_ckd_sub(&size, size, (size_t)3u) && size == 5u);
    CHECK(!compat_ckd_mul(&size, size, (size_t)2u) && size == 10u);
    CHECK(compat_ckd_add(&size, SIZE_MAX, (size_t)1u));
    CHECK(compat_ckd_sub(&size, (size_t)0u, (size_t)1u));
    CHECK(compat_ckd_mul(&size, SIZE_MAX, (size_t)2u));

    int number = 0;
    CHECK(!ckd_add(&number, -3, 5u) && number == 2);
    CHECK(!ckd_sub(&number, number, 5) && number == -3);
    CHECK(!ckd_mul(&number, number, 2) && number == -6);
    CHECK(ckd_add(&number, INT_MAX, 1));
    CHECK(ckd_sub(&number, INT_MIN, 1));
    CHECK(ckd_mul(&number, INT_MIN, -1));
#ifdef COMPAT_C23_TEST_REJECT_BOOL
    CHECK(!ckd_add(&number, true, 1));
#endif

    CHECK(compat_leading_zeros((unsigned char)0u) == UCHAR_WIDTH);
    CHECK(compat_leading_zeros((unsigned short)0u) == USHRT_WIDTH);
    CHECK(compat_leading_zeros(0u) == UINT_WIDTH);
    CHECK(compat_leading_zeros(0ul) == ULONG_WIDTH);
    CHECK(compat_leading_zeros(0ull) == ULLONG_WIDTH);
    CHECK(compat_leading_zeros((unsigned char)1u) == UCHAR_WIDTH - 1u);
    CHECK(compat_leading_zeros((unsigned short)1u) == USHRT_WIDTH - 1u);
    CHECK(compat_leading_zeros(1u) == UINT_WIDTH - 1u);
    CHECK(compat_leading_zeros(1ul) == ULONG_WIDTH - 1u);
    CHECK(compat_leading_zeros(1ull) == ULLONG_WIDTH - 1u);
    CHECK(compat_leading_zeros(ULLONG_MAX) == 0u);

    constexpr size_t align = 64u;
    void *aligned = aligned_alloc(align, align);
    CHECK(aligned != nullptr && ((uintptr_t)aligned % align) == 0u);
    compat_c23_free_aligned(aligned, align, align);
    compat_c23_free_aligned(nullptr, align, 0u);

    unsigned char bytes[] = {0xffu, 0xabu, 0xefu, 0xffu};
    compat_c23_wipe(bytes + 1, 2u);
    CHECK(bytes[0] == 0xffu && bytes[1] == 0u && bytes[2] == 0u && bytes[3] == 0xffu);
    compat_c23_wipe(nullptr, 0u);

    CHECK(compat_c23_round_up_asan_granule(0u) == 0u);
    CHECK(compat_c23_round_up_asan_granule(1u) == 8u);
    CHECK(compat_c23_round_up_asan_granule(8u) == 8u);
    CHECK(compat_c23_round_up_asan_granule(12u) == 16u);
    CHECK(compat_c23_round_up_asan_granule(SIZE_MAX) == 0u);
#if COMPAT_C23_HAS_ASAN
    alignas(COMPAT_C23_ASAN_GRANULE) unsigned char arena[24] = {};
    compat_c23_poison_region(arena, 12u);
    CHECK(__asan_address_is_poisoned(arena + 15));
    CHECK(!__asan_address_is_poisoned(arena + 16));
    compat_c23_unpoison_region(arena, compat_c23_round_up_asan_granule(12u));
    CHECK(!__asan_address_is_poisoned(arena + 15));
#endif

    return EXIT_SUCCESS;
}
