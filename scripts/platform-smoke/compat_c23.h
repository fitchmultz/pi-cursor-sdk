#ifndef COMPAT_C23_H
#define COMPAT_C23_H

#if !defined(COMPAT_C23_FORCE_FALLBACK) && __has_include(<stdckdint.h>)
#include <stdckdint.h>
#define compat_ckd_add(result, a, b) ckd_add((result), (a), (b))
#define compat_ckd_sub(result, a, b) ckd_sub((result), (a), (b))
#define compat_ckd_mul(result, a, b) ckd_mul((result), (a), (b))
#else
#define compat_ckd_add(result, a, b) ((bool)__builtin_add_overflow((a), (b), (result)))
#define compat_ckd_sub(result, a, b) ((bool)__builtin_sub_overflow((a), (b), (result)))
#define compat_ckd_mul(result, a, b) ((bool)__builtin_mul_overflow((a), (b), (result)))
#endif

#endif
