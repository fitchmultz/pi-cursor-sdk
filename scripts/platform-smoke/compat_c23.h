#ifndef COMPAT_C23_H
#define COMPAT_C23_H

#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#if !defined(__STDC_HOSTED__) || (__STDC_HOSTED__ == 1)
#define COMPAT_C23_HOSTED 1
#else
#define COMPAT_C23_HOSTED 0
#endif

#if COMPAT_C23_HOSTED
#if __has_include(<stdlib.h>)
#include <stdlib.h>
#endif
#if __has_include(<string.h>)
#include <string.h>
#endif
#if defined(__FreeBSD__) && __has_include(<sys/param.h>)
#include <sys/param.h>
#endif
#if defined(_WIN32) && __has_include(<windows.h>)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#endif
#endif

#define COMPAT_C23_REJECT_BOOL(x) sizeof(char[_Generic((x), bool: -1, default: 1)])

#if !defined(COMPAT_C23_FORCE_FALLBACK) && __has_include(<stdckdint.h>)
#include <stdckdint.h>
#define compat_ckd_add(result, a, b) ckd_add((result), (a), (b))
#define compat_ckd_sub(result, a, b) ckd_sub((result), (a), (b))
#define compat_ckd_mul(result, a, b) ckd_mul((result), (a), (b))
#else
#define compat_ckd_add(result, a, b)                                          \
    ((void)(COMPAT_C23_REJECT_BOOL(*(result)) + COMPAT_C23_REJECT_BOOL((a)) + \
            COMPAT_C23_REJECT_BOOL((b))),                                     \
     (bool)__builtin_add_overflow((a), (b), (result)))
#define compat_ckd_sub(result, a, b)                                          \
    ((void)(COMPAT_C23_REJECT_BOOL(*(result)) + COMPAT_C23_REJECT_BOOL((a)) + \
            COMPAT_C23_REJECT_BOOL((b))),                                     \
     (bool)__builtin_sub_overflow((a), (b), (result)))
#define compat_ckd_mul(result, a, b)                                          \
    ((void)(COMPAT_C23_REJECT_BOOL(*(result)) + COMPAT_C23_REJECT_BOOL((a)) + \
            COMPAT_C23_REJECT_BOOL((b))),                                     \
     (bool)__builtin_mul_overflow((a), (b), (result)))
#undef ckd_add
#undef ckd_sub
#undef ckd_mul
#define ckd_add(result, a, b) compat_ckd_add((result), (a), (b))
#define ckd_sub(result, a, b) compat_ckd_sub((result), (a), (b))
#define ckd_mul(result, a, b) compat_ckd_mul((result), (a), (b))
#endif

/* Standard unsigned integer types only. */
#if !defined(COMPAT_C23_FORCE_FALLBACK) && __has_include(<stdbit.h>)
#include <stdbit.h>
#define compat_leading_zeros_uc(value) stdc_leading_zeros_uc(value)
#define compat_leading_zeros_us(value) stdc_leading_zeros_us(value)
#define compat_leading_zeros_ui(value) stdc_leading_zeros_ui(value)
#define compat_leading_zeros_ul(value) stdc_leading_zeros_ul(value)
#define compat_leading_zeros_ull(value) stdc_leading_zeros_ull(value)
#define compat_leading_zeros(value) stdc_leading_zeros(value)
#else
[[maybe_unused]] static inline unsigned int compat_leading_zeros_uc(unsigned char value) {
    return value == 0u ? (unsigned int)UCHAR_WIDTH
                       : (unsigned int)__builtin_clz((unsigned int)value) -
                             (unsigned int)(UINT_WIDTH - UCHAR_WIDTH);
}

[[maybe_unused]] static inline unsigned int compat_leading_zeros_us(unsigned short value) {
    return value == 0u ? (unsigned int)USHRT_WIDTH
                       : (unsigned int)__builtin_clz((unsigned int)value) -
                             (unsigned int)(UINT_WIDTH - USHRT_WIDTH);
}

[[maybe_unused]] static inline unsigned int compat_leading_zeros_ui(unsigned int value) {
    return value == 0u ? (unsigned int)UINT_WIDTH : (unsigned int)__builtin_clz(value);
}

[[maybe_unused]] static inline unsigned int compat_leading_zeros_ul(unsigned long value) {
    return value == 0ul ? (unsigned int)ULONG_WIDTH : (unsigned int)__builtin_clzl(value);
}

[[maybe_unused]] static inline unsigned int compat_leading_zeros_ull(unsigned long long value) {
    return value == 0ull ? (unsigned int)ULLONG_WIDTH : (unsigned int)__builtin_clzll(value);
}

#define compat_leading_zeros(value)              \
    _Generic((value),                            \
        unsigned char: compat_leading_zeros_uc,  \
        unsigned short: compat_leading_zeros_us, \
        unsigned int: compat_leading_zeros_ui,   \
        unsigned long: compat_leading_zeros_ul,  \
        unsigned long long: compat_leading_zeros_ull)(value)
#endif

#if defined(HAVE_MEMSET_EXPLICIT)
#if (HAVE_MEMSET_EXPLICIT + 0) != 0
#define COMPAT_C23_USE_MEMSET_EXPLICIT 1
#else
#define COMPAT_C23_USE_MEMSET_EXPLICIT 0
#endif
#elif !defined(COMPAT_C23_FORCE_FALLBACK) && COMPAT_C23_HOSTED && __has_include(<string.h>) && \
    ((defined(__STDC_VERSION_STRING_H__) && (__STDC_VERSION_STRING_H__ >= 202311L)) ||         \
     (defined(__GLIBC__) && defined(__GLIBC_MINOR__) &&                                        \
      (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 43)) &&                          \
      (defined(_ISOC23_SOURCE) || defined(_GNU_SOURCE) ||                                      \
       (defined(__STDC_VERSION__) && (__STDC_VERSION__ >= 202311L)))) ||                       \
     (defined(__BIONIC__) && defined(__ANDROID_API__) && (__ANDROID_API__ >= 34)) ||           \
     (defined(__FreeBSD_version) && (__FreeBSD_version >= 1500028) &&                          \
      ((defined(__BSD_VISIBLE) && (__BSD_VISIBLE != 0)) ||                                     \
       (defined(__ISO_C_VISIBLE) && (__ISO_C_VISIBLE >= 2023)))))
#define COMPAT_C23_USE_MEMSET_EXPLICIT 1
#else
#define COMPAT_C23_USE_MEMSET_EXPLICIT 0
#endif

#if defined(HAVE_EXPLICIT_BZERO)
#if (HAVE_EXPLICIT_BZERO + 0) != 0
#define COMPAT_C23_USE_EXPLICIT_BZERO 1
#else
#define COMPAT_C23_USE_EXPLICIT_BZERO 0
#endif
#elif !defined(COMPAT_C23_FORCE_FALLBACK) && COMPAT_C23_HOSTED && __has_include(<string.h>) && \
    ((defined(__GLIBC__) && defined(__GLIBC_MINOR__) &&                                        \
      (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 25)) && defined(__USE_MISC)) ||  \
     ((defined(__OpenBSD__) || defined(__FreeBSD__)) && defined(__BSD_VISIBLE) &&              \
      (__BSD_VISIBLE != 0)))
#define COMPAT_C23_USE_EXPLICIT_BZERO 1
#else
#define COMPAT_C23_USE_EXPLICIT_BZERO 0
#endif

#if defined(HAVE_FREE_ALIGNED_SIZED)
#if (HAVE_FREE_ALIGNED_SIZED + 0) != 0
#define COMPAT_C23_USE_FREE_ALIGNED_SIZED 1
#else
#define COMPAT_C23_USE_FREE_ALIGNED_SIZED 0
#endif
#elif !defined(COMPAT_C23_FORCE_FALLBACK) && COMPAT_C23_HOSTED && __has_include(<stdlib.h>) && \
    ((defined(__STDC_VERSION_STDLIB_H__) && (__STDC_VERSION_STDLIB_H__ >= 202311L)) ||         \
     (defined(__GLIBC__) && defined(__GLIBC_MINOR__) &&                                        \
      (__GLIBC__ > 2 || (__GLIBC__ == 2 && __GLIBC_MINOR__ >= 43)) &&                          \
      (defined(_ISOC23_SOURCE) || defined(_GNU_SOURCE) ||                                      \
       (defined(__STDC_VERSION__) && (__STDC_VERSION__ >= 202311L)))) ||                       \
     (defined(__BIONIC__) && defined(__ANDROID_API__) && (__ANDROID_API__ >= 37)) ||           \
     (defined(__FreeBSD_version) && (__FreeBSD_version >= 1500028) &&                          \
      ((defined(__BSD_VISIBLE) && (__BSD_VISIBLE != 0)) ||                                     \
       (defined(__ISO_C_VISIBLE) && (__ISO_C_VISIBLE >= 2023)))))
#define COMPAT_C23_USE_FREE_ALIGNED_SIZED 1
#else
#define COMPAT_C23_USE_FREE_ALIGNED_SIZED 0
#endif

[[maybe_unused]] static inline void compat_c23_wipe(void *ptr, size_t len) {
    if (ptr == nullptr || len == 0u) {
        return;
    }
#if !defined(COMPAT_C23_FORCE_FALLBACK) && COMPAT_C23_HOSTED && __has_include(<string.h>) && \
    COMPAT_C23_USE_MEMSET_EXPLICIT
    memset_explicit(ptr, 0, len);
#elif !defined(COMPAT_C23_FORCE_FALLBACK) && COMPAT_C23_HOSTED && __has_include(<string.h>) && \
    COMPAT_C23_USE_EXPLICIT_BZERO
    explicit_bzero(ptr, len);
#elif !defined(COMPAT_C23_FORCE_FALLBACK) && COMPAT_C23_HOSTED && defined(_WIN32) && \
    __has_include(<windows.h>)
    (void)SecureZeroMemory(ptr, len);
#else
    volatile unsigned char *p = (volatile unsigned char *)ptr;
    for (size_t i = 0u; i < len; ++i) {
        p[i] = 0u;
    }
#if defined(__GNUC__) || defined(__clang__)
    __asm__ __volatile__("" : : "r"(ptr) : "memory");
#endif
#endif
}

#if COMPAT_C23_HOSTED && __has_include(<stdlib.h>)
[[maybe_unused]] static inline void compat_c23_free_aligned(void *ptr, size_t alignment,
                                                            size_t size) {
    if (ptr == nullptr) {
        return;
    }
#if !defined(COMPAT_C23_FORCE_FALLBACK) && COMPAT_C23_USE_FREE_ALIGNED_SIZED
    free_aligned_sized(ptr, alignment, size);
#else
    (void)alignment;
    (void)size;
    free(ptr);
#endif
}
#endif

#define COMPAT_C23_ASAN_GRANULE ((size_t)8u)

#if COMPAT_C23_HOSTED && __has_include(<sanitizer/asan_interface.h>)
#if defined(__SANITIZE_ADDRESS__)
#define COMPAT_C23_HAS_ASAN 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer)
#define COMPAT_C23_HAS_ASAN 1
#endif
#endif
#endif
#ifndef COMPAT_C23_HAS_ASAN
#define COMPAT_C23_HAS_ASAN 0
#endif

#if COMPAT_C23_HAS_ASAN
#include <sanitizer/asan_interface.h>
#endif

[[maybe_unused]] static inline size_t compat_c23_round_up_asan_granule(size_t n) {
    const size_t rem = n % COMPAT_C23_ASAN_GRANULE;
    if (rem == 0u) {
        return n;
    }
    size_t rounded = 0u;
    if (compat_ckd_add(&rounded, n, COMPAT_C23_ASAN_GRANULE - rem)) {
        return 0u;
    }
    return rounded;
}

[[maybe_unused]] static inline void compat_c23_poison_region(void *ptr, size_t len) {
    if (ptr == nullptr || len == 0u) {
        return;
    }
    const size_t rounded = compat_c23_round_up_asan_granule(len);
    if (rounded == 0u) {
        return;
    }
#if COMPAT_C23_HAS_ASAN
    ASAN_POISON_MEMORY_REGION(ptr, rounded);
#else
    (void)rounded;
#endif
}

[[maybe_unused]] static inline void compat_c23_unpoison_region(void *ptr, size_t len) {
    if (ptr == nullptr || len == 0u) {
        return;
    }
#if COMPAT_C23_HAS_ASAN
    ASAN_UNPOISON_MEMORY_REGION(ptr, len);
#endif
}

#endif
