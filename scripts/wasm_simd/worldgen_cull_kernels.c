/*
 * Hybrid Worldgen & Client-Culling WASM-SIMD128 Kernels for Minecraft 26.3 (TeaVM)
 *
 * Designed to execute ZERO-COPY directly over TeaVM's exported linear memory
 * (`globalThis.__teavmMemory`) with zero SharedArrayBuffer requirement and
 * 100% single-HTML offline compatibility.
 *
 * ABI / Memory-Safety Guarantees:
 * - ZERO static `.data`, `.rodata`, or `.bss` segments (never collides with
 *   TeaVM's linear heap when instantiated with `{ env: { memory } }`).
 * - ZERO mutable globals (not even `__stack_pointer` spills where avoidable;
 *   only WASM locals / registers and caller-supplied linear-memory pointers).
 * - ZERO libc / libm imports (`-ffreestanding -fno-builtin`).
 * - Dual-target: compiles identically for both
 *     1) `clang-21 --target=wasm32 -msimd128 -O3 -ffreestanding -fno-builtin -c`
 *     2) `clang-21 -O3 -shared -fPIC` (native x86_64 parity & benchmark testing)
 *   using a single unified SIMD implementation across all 7 kernels.
 *
 * Exported Kernels:
 *   1. simd_improved_noise_batch        - Exact Minecraft ImprovedNoise (f64x2)
 *   2. simd_aquifer_voronoi_batch       - Exact Aquifer 12-neighbor top-4 Voronoi (i32x4)
 *   3. simd_beardifier_volume           - Exact Beardifier rigids + junctions (f32x4 + f64x2)
 *   4. simd_biome_fiddle_batch          - Exact BiomeManager 8-corner LCG + Voronoi (i64x2 + f64x2)
 *   5. simd_cull_aabb_frustum_fog       - 4-wide AABB 6-plane frustum + sph/cyl fog cull (f32x4)
 *   6. simd_sort_translucent_quads      - 4-wide 28B BLOCK quad centroid distSq + stable in-place
 *                                         back-to-front sort + 6-index quad expansion (f32x4)
 *   7. simd_mat4_mul_batch              - Column-major JOML Matrix4f batch multiply (f32x4)
 *   8. simd_perlin_add_to_volume        - Exact MC 26.3 PerlinNoise.addToVolume (f32x4 + f64x2)
 *   9. simd_smeared_perlin_add_to_volume- Exact MC 26.3 SmearedPerlinNoise.addToVolume (f32x4 + f64x2)
 *  10. wasm_xxhash32                    - Exact XXHash32 with 16B i32x4 stripe loop
 *  11. wasm_lz4_compress_block          - Spec-compliant LZ4 block compressor (caller hash table)
 *  12. wasm_lz4_decompress_block        - Bounds-checked LZ4 block decompressor (v128 copy/RLE)
 */

#pragma STDC FP_CONTRACT OFF

#include <stdint.h>
#include <stddef.h>

#if defined(__wasm__)
#define KERNEL_EXPORT(name) __attribute__((export_name(#name), used))
#elif defined(_WIN32)
#define KERNEL_EXPORT(name) __declspec(dllexport)
#else
#define KERNEL_EXPORT(name) __attribute__((visibility("default")))
#endif

/* ============================================================================
 * Portable 128-bit SIMD Abstraction
 *   - On wasm32 + simd128: maps 1-to-1 to <wasm_simd128.h> instructions.
 *   - On native x86_64:    bit-for-bit identical 128-bit lane semantics so the
 *                          native .so self-check verifies the exact same code.
 * ============================================================================ */

#if defined(__wasm_simd128__)

#include <wasm_simd128.h>

typedef v128_t k_v128_t;

static inline k_v128_t k_v128_load(const void *p) { return wasm_v128_load(p); }
static inline void k_v128_store(void *p, k_v128_t v) { wasm_v128_store(p, v); }
static inline k_v128_t k_v128_load_u(const void *p) { return wasm_v128_load(p); }
static inline void k_v128_store_u(void *p, k_v128_t v) { wasm_v128_store(p, v); }
static inline k_v128_t k_v128_and(k_v128_t a, k_v128_t b) { return wasm_v128_and(a, b); }
static inline k_v128_t k_v128_or(k_v128_t a, k_v128_t b) { return wasm_v128_or(a, b); }
static inline k_v128_t k_v128_bitselect(k_v128_t a, k_v128_t b, k_v128_t mask) {
    return wasm_v128_bitselect(a, b, mask);
}
static inline int k_v128_any_true(k_v128_t a) { return wasm_v128_any_true(a) ? 1 : 0; }
static inline k_v128_t k_i8x16_splat(int8_t x) { return wasm_i8x16_splat(x); }
static inline k_v128_t k_i16x8_splat(int16_t x) { return wasm_i16x8_splat(x); }
static inline k_v128_t k_i8x16_eq(k_v128_t a, k_v128_t b) { return wasm_i8x16_eq(a, b); }
static inline int32_t k_i8x16_bitmask(k_v128_t a) { return wasm_i8x16_bitmask(a); }
static inline k_v128_t k_i8x16_swizzle(k_v128_t tbl, k_v128_t idx) { return wasm_i8x16_swizzle(tbl, idx); }
#define K_I8X16_CONST(c0,c1,c2,c3,c4,c5,c6,c7,c8,c9,c10,c11,c12,c13,c14,c15) \
    wasm_i8x16_const(c0,c1,c2,c3,c4,c5,c6,c7,c8,c9,c10,c11,c12,c13,c14,c15)
static inline k_v128_t k_i8x4_to_f32x4(k_v128_t a) {
    return wasm_f32x4_convert_i32x4(wasm_i32x4_extend_low_i16x8(wasm_i16x8_extend_low_i8x16(a)));
}
static inline k_v128_t k_i8x2_to_f64x2(k_v128_t a) {
    return wasm_f64x2_convert_low_i32x4(wasm_i32x4_extend_low_i16x8(wasm_i16x8_extend_low_i8x16(a)));
}

/* f32x4 */
static inline k_v128_t k_f32x4_splat(float x) { return wasm_f32x4_splat(x); }
static inline k_v128_t k_f32x4_make(float a, float b, float c, float d) {
    return wasm_f32x4_make(a, b, c, d);
}
static inline k_v128_t k_f32x4_add(k_v128_t a, k_v128_t b) { return wasm_f32x4_add(a, b); }
static inline k_v128_t k_f32x4_sub(k_v128_t a, k_v128_t b) { return wasm_f32x4_sub(a, b); }
static inline k_v128_t k_f32x4_mul(k_v128_t a, k_v128_t b) { return wasm_f32x4_mul(a, b); }
static inline k_v128_t k_f32x4_div(k_v128_t a, k_v128_t b) { return wasm_f32x4_div(a, b); }
static inline k_v128_t k_f32x4_neg(k_v128_t a) { return wasm_f32x4_neg(a); }
static inline k_v128_t k_f32x4_sqrt(k_v128_t a) { return wasm_f32x4_sqrt(a); }
static inline k_v128_t k_f32x4_max(k_v128_t a, k_v128_t b) { return wasm_f32x4_max(a, b); }
static inline k_v128_t k_f32x4_lt(k_v128_t a, k_v128_t b) { return wasm_f32x4_lt(a, b); }
static inline k_v128_t k_f32x4_le(k_v128_t a, k_v128_t b) { return wasm_f32x4_le(a, b); }
static inline k_v128_t k_f32x4_ge(k_v128_t a, k_v128_t b) { return wasm_f32x4_ge(a, b); }
static inline k_v128_t k_f32x4_ne(k_v128_t a, k_v128_t b) { return wasm_f32x4_ne(a, b); }
static inline k_v128_t k_f32x4_convert_i32x4(k_v128_t a) { return wasm_f32x4_convert_i32x4(a); }
static inline float k_f32x4_lane0(k_v128_t a) { return wasm_f32x4_extract_lane(a, 0); }
static inline k_v128_t k_f32x4_splat_lane0(k_v128_t a) { return wasm_i32x4_shuffle(a, a, 0, 0, 0, 0); }
static inline k_v128_t k_f32x4_splat_lane1(k_v128_t a) { return wasm_i32x4_shuffle(a, a, 1, 1, 1, 1); }
static inline k_v128_t k_f32x4_splat_lane2(k_v128_t a) { return wasm_i32x4_shuffle(a, a, 2, 2, 2, 2); }
static inline k_v128_t k_f32x4_splat_lane3(k_v128_t a) { return wasm_i32x4_shuffle(a, a, 3, 3, 3, 3); }

/* f64x2 */
static inline k_v128_t k_f64x2_splat(double x) { return wasm_f64x2_splat(x); }
static inline k_v128_t k_f64x2_make(double a, double b) { return wasm_f64x2_make(a, b); }
static inline k_v128_t k_f64x2_add(k_v128_t a, k_v128_t b) { return wasm_f64x2_add(a, b); }
static inline k_v128_t k_f64x2_sub(k_v128_t a, k_v128_t b) { return wasm_f64x2_sub(a, b); }
static inline k_v128_t k_f64x2_mul(k_v128_t a, k_v128_t b) { return wasm_f64x2_mul(a, b); }
static inline k_v128_t k_f64x2_div(k_v128_t a, k_v128_t b) { return wasm_f64x2_div(a, b); }
static inline k_v128_t k_f64x2_floor(k_v128_t a) { return wasm_f64x2_floor(a); }
static inline k_v128_t k_f64x2_lt(k_v128_t a, k_v128_t b) { return wasm_f64x2_lt(a, b); }
static inline k_v128_t k_f64x2_ge(k_v128_t a, k_v128_t b) { return wasm_f64x2_ge(a, b); }
static inline k_v128_t k_f64x2_convert_i32_pair(int32_t a, int32_t b) {
    return wasm_f64x2_convert_low_i32x4(wasm_i32x4_make(a, b, 0, 0));
}
static inline k_v128_t k_f64x2_promote_low_f32x4(k_v128_t a) { return wasm_f64x2_promote_low_f32x4(a); }
static inline k_v128_t k_f64x2_promote_high_f32x4(k_v128_t a) {
    return wasm_f64x2_promote_low_f32x4(wasm_i32x4_shuffle(a, a, 2, 3, 2, 3));
}
static inline k_v128_t k_f32x4_demote_pair(k_v128_t lo, k_v128_t hi) {
    k_v128_t f_lo = wasm_f32x4_demote_f64x2_zero(lo);
    k_v128_t f_hi = wasm_f32x4_demote_f64x2_zero(hi);
    return wasm_i32x4_shuffle(f_lo, f_hi, 0, 1, 4, 5);
}
static inline double k_f64x2_lane0(k_v128_t a) { return wasm_f64x2_extract_lane(a, 0); }
static inline double k_f64x2_lane1(k_v128_t a) { return wasm_f64x2_extract_lane(a, 1); }

/* i32x4 */
static inline k_v128_t k_i32x4_splat(int32_t x) { return wasm_i32x4_splat(x); }
static inline k_v128_t k_i32x4_make(int32_t a, int32_t b, int32_t c, int32_t d) {
    return wasm_i32x4_make(a, b, c, d);
}
static inline k_v128_t k_i32x4_add(k_v128_t a, k_v128_t b) { return wasm_i32x4_add(a, b); }
static inline k_v128_t k_i32x4_sub(k_v128_t a, k_v128_t b) { return wasm_i32x4_sub(a, b); }
static inline k_v128_t k_i32x4_mul(k_v128_t a, k_v128_t b) { return wasm_i32x4_mul(a, b); }
static inline k_v128_t k_i32x4_max(k_v128_t a, k_v128_t b) { return wasm_i32x4_max(a, b); }
static inline k_v128_t k_i32x4_ge(k_v128_t a, k_v128_t b) { return wasm_i32x4_ge(a, b); }
static inline k_v128_t k_i32x4_shl(k_v128_t a, uint32_t s) { return wasm_i32x4_shl(a, s); }
static inline k_v128_t k_u32x4_shr(k_v128_t a, uint32_t s) { return wasm_u32x4_shr(a, s); }
static inline int32_t k_i32x4_bitmask(k_v128_t a) { return wasm_i32x4_bitmask(a); }
static inline int32_t k_i32x4_lane0(k_v128_t a) { return wasm_i32x4_extract_lane(a, 0); }
static inline int32_t k_i32x4_lane1(k_v128_t a) { return wasm_i32x4_extract_lane(a, 1); }
static inline int32_t k_i32x4_lane2(k_v128_t a) { return wasm_i32x4_extract_lane(a, 2); }
static inline int32_t k_i32x4_lane3(k_v128_t a) { return wasm_i32x4_extract_lane(a, 3); }
#define K_I32X4_SHUFFLE(a, b, c0, c1, c2, c3) wasm_i32x4_shuffle((a), (b), (c0), (c1), (c2), (c3))

/* i64x2 */
static inline k_v128_t k_i64x2_splat(int64_t x) { return wasm_i64x2_splat(x); }
static inline k_v128_t k_i64x2_make(int64_t a, int64_t b) { return wasm_i64x2_make(a, b); }
static inline k_v128_t k_i64x2_add(k_v128_t a, k_v128_t b) { return wasm_i64x2_add(a, b); }
static inline k_v128_t k_i64x2_sub(k_v128_t a, k_v128_t b) { return wasm_i64x2_sub(a, b); }
static inline k_v128_t k_i64x2_mul(k_v128_t a, k_v128_t b) { return wasm_i64x2_mul(a, b); }
static inline k_v128_t k_i64x2_shr_s(k_v128_t a, uint32_t s) { return wasm_i64x2_shr(a, s); }
static inline k_v128_t k_u64x2_shr(k_v128_t a, uint32_t s) { return wasm_u64x2_shr(a, s); }
static inline int64_t k_i64x2_lane0(k_v128_t a) { return wasm_i64x2_extract_lane(a, 0); }
static inline int64_t k_i64x2_lane1(k_v128_t a) { return wasm_i64x2_extract_lane(a, 1); }

#else /* Native host build (x86_64 / aarch64) - bit-exact mirror of WASM SIMD128 */

typedef union {
    int8_t i8[16];
    uint8_t u8[16];
    int16_t i16[8];
    float f32[4];
    double f64[2];
    int32_t i32[4];
    uint32_t u32[4];
    int64_t i64[2];
    uint64_t u64[2];
} k_v128_t;

static inline k_v128_t k_v128_load(const void *p) {
    k_v128_t r;
    const uint32_t *s = (const uint32_t *)p;
    r.u32[0] = s[0]; r.u32[1] = s[1]; r.u32[2] = s[2]; r.u32[3] = s[3];
    return r;
}
static inline void k_v128_store(void *p, k_v128_t v) {
    uint32_t *d = (uint32_t *)p;
    d[0] = v.u32[0]; d[1] = v.u32[1]; d[2] = v.u32[2]; d[3] = v.u32[3];
}
static inline k_v128_t k_v128_load_u(const void *p) {
    k_v128_t r;
    const uint8_t *s = (const uint8_t *)p;
    for (int i = 0; i < 16; i++) r.u8[i] = s[i];
    return r;
}
static inline void k_v128_store_u(void *p, k_v128_t v) {
    uint8_t *d = (uint8_t *)p;
    for (int i = 0; i < 16; i++) d[i] = v.u8[i];
}
static inline k_v128_t k_v128_and(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    r.u64[0] = a.u64[0] & b.u64[0];
    r.u64[1] = a.u64[1] & b.u64[1];
    return r;
}
static inline k_v128_t k_v128_or(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    r.u64[0] = a.u64[0] | b.u64[0];
    r.u64[1] = a.u64[1] | b.u64[1];
    return r;
}
static inline k_v128_t k_v128_bitselect(k_v128_t a, k_v128_t b, k_v128_t mask) {
    k_v128_t r;
    r.u64[0] = (a.u64[0] & mask.u64[0]) | (b.u64[0] & ~mask.u64[0]);
    r.u64[1] = (a.u64[1] & mask.u64[1]) | (b.u64[1] & ~mask.u64[1]);
    return r;
}
static inline int k_v128_any_true(k_v128_t a) {
    return (a.u64[0] | a.u64[1]) != 0ULL;
}
static inline k_v128_t k_i8x16_splat(int8_t x) {
    k_v128_t r;
    uint8_t b = (uint8_t)x;
    for (int i = 0; i < 16; i++) r.u8[i] = b;
    return r;
}
static inline k_v128_t k_i16x8_splat(int16_t x) {
    k_v128_t r;
    for (int i = 0; i < 8; i++) r.i16[i] = x;
    return r;
}
static inline k_v128_t k_i8x16_eq(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 16; i++) r.u8[i] = (a.u8[i] == b.u8[i]) ? 0xFFu : 0u;
    return r;
}
static inline int32_t k_i8x16_bitmask(k_v128_t a) {
    uint32_t m = 0u;
    for (int i = 0; i < 16; i++) m |= ((uint32_t)(a.u8[i] >> 7)) << (uint32_t)i;
    return (int32_t)m;
}
static inline k_v128_t k_i8x16_swizzle(k_v128_t tbl, k_v128_t idx) {
    k_v128_t r;
    for (int i = 0; i < 16; i++) {
        uint8_t k = idx.u8[i];
        r.u8[i] = (k < 16u) ? tbl.u8[k] : 0u;
    }
    return r;
}
static inline k_v128_t k_i8x16_make_fn(
    int8_t c0, int8_t c1, int8_t c2, int8_t c3, int8_t c4, int8_t c5, int8_t c6, int8_t c7,
    int8_t c8, int8_t c9, int8_t c10, int8_t c11, int8_t c12, int8_t c13, int8_t c14, int8_t c15
) {
    k_v128_t r;
    r.i8[0]=c0; r.i8[1]=c1; r.i8[2]=c2; r.i8[3]=c3; r.i8[4]=c4; r.i8[5]=c5; r.i8[6]=c6; r.i8[7]=c7;
    r.i8[8]=c8; r.i8[9]=c9; r.i8[10]=c10; r.i8[11]=c11; r.i8[12]=c12; r.i8[13]=c13; r.i8[14]=c14; r.i8[15]=c15;
    return r;
}
#define K_I8X16_CONST(c0,c1,c2,c3,c4,c5,c6,c7,c8,c9,c10,c11,c12,c13,c14,c15) \
    k_i8x16_make_fn(c0,c1,c2,c3,c4,c5,c6,c7,c8,c9,c10,c11,c12,c13,c14,c15)
static inline k_v128_t k_i8x4_to_f32x4(k_v128_t a) {
    k_v128_t r;
    r.f32[0] = (float)a.i8[0]; r.f32[1] = (float)a.i8[1];
    r.f32[2] = (float)a.i8[2]; r.f32[3] = (float)a.i8[3];
    return r;
}
static inline k_v128_t k_i8x2_to_f64x2(k_v128_t a) {
    k_v128_t r;
    r.f64[0] = (double)a.i8[0]; r.f64[1] = (double)a.i8[1];
    return r;
}

/* f32x4 */
static inline k_v128_t k_f32x4_splat(float x) {
    k_v128_t r; r.f32[0] = x; r.f32[1] = x; r.f32[2] = x; r.f32[3] = x; return r;
}
static inline k_v128_t k_f32x4_make(float a, float b, float c, float d) {
    k_v128_t r; r.f32[0] = a; r.f32[1] = b; r.f32[2] = c; r.f32[3] = d; return r;
}
static inline k_v128_t k_f32x4_add(k_v128_t a, k_v128_t b) {
    return k_f32x4_make(a.f32[0]+b.f32[0], a.f32[1]+b.f32[1], a.f32[2]+b.f32[2], a.f32[3]+b.f32[3]);
}
static inline k_v128_t k_f32x4_sub(k_v128_t a, k_v128_t b) {
    return k_f32x4_make(a.f32[0]-b.f32[0], a.f32[1]-b.f32[1], a.f32[2]-b.f32[2], a.f32[3]-b.f32[3]);
}
static inline k_v128_t k_f32x4_mul(k_v128_t a, k_v128_t b) {
    return k_f32x4_make(a.f32[0]*b.f32[0], a.f32[1]*b.f32[1], a.f32[2]*b.f32[2], a.f32[3]*b.f32[3]);
}
static inline k_v128_t k_f32x4_div(k_v128_t a, k_v128_t b) {
    return k_f32x4_make(a.f32[0]/b.f32[0], a.f32[1]/b.f32[1], a.f32[2]/b.f32[2], a.f32[3]/b.f32[3]);
}
static inline k_v128_t k_f32x4_neg(k_v128_t a) {
    return k_f32x4_make(-a.f32[0], -a.f32[1], -a.f32[2], -a.f32[3]);
}
static inline k_v128_t k_f32x4_sqrt(k_v128_t a) {
    return k_f32x4_make(__builtin_sqrtf(a.f32[0]), __builtin_sqrtf(a.f32[1]),
                        __builtin_sqrtf(a.f32[2]), __builtin_sqrtf(a.f32[3]));
}
static inline k_v128_t k_f32x4_max(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.f32[i] = (a.f32[i] >= b.f32[i]) ? a.f32[i] : b.f32[i];
    return r;
}
static inline k_v128_t k_f32x4_lt(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.u32[i] = (a.f32[i] < b.f32[i]) ? 0xFFFFFFFFu : 0u;
    return r;
}
static inline k_v128_t k_f32x4_le(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.u32[i] = (a.f32[i] <= b.f32[i]) ? 0xFFFFFFFFu : 0u;
    return r;
}
static inline k_v128_t k_f32x4_ge(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.u32[i] = (a.f32[i] >= b.f32[i]) ? 0xFFFFFFFFu : 0u;
    return r;
}
static inline k_v128_t k_f32x4_ne(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.u32[i] = (a.f32[i] != b.f32[i]) ? 0xFFFFFFFFu : 0u;
    return r;
}
static inline k_v128_t k_f32x4_convert_i32x4(k_v128_t a) {
    return k_f32x4_make((float)a.i32[0], (float)a.i32[1], (float)a.i32[2], (float)a.i32[3]);
}
static inline float k_f32x4_lane0(k_v128_t a) { return a.f32[0]; }
static inline k_v128_t k_f32x4_splat_lane0(k_v128_t a) { return k_f32x4_splat(a.f32[0]); }
static inline k_v128_t k_f32x4_splat_lane1(k_v128_t a) { return k_f32x4_splat(a.f32[1]); }
static inline k_v128_t k_f32x4_splat_lane2(k_v128_t a) { return k_f32x4_splat(a.f32[2]); }
static inline k_v128_t k_f32x4_splat_lane3(k_v128_t a) { return k_f32x4_splat(a.f32[3]); }

/* f64x2 */
static inline k_v128_t k_f64x2_splat(double x) { k_v128_t r; r.f64[0] = x; r.f64[1] = x; return r; }
static inline k_v128_t k_f64x2_make(double a, double b) { k_v128_t r; r.f64[0] = a; r.f64[1] = b; return r; }
static inline k_v128_t k_f64x2_add(k_v128_t a, k_v128_t b) {
    return k_f64x2_make(a.f64[0] + b.f64[0], a.f64[1] + b.f64[1]);
}
static inline k_v128_t k_f64x2_sub(k_v128_t a, k_v128_t b) {
    return k_f64x2_make(a.f64[0] - b.f64[0], a.f64[1] - b.f64[1]);
}
static inline k_v128_t k_f64x2_mul(k_v128_t a, k_v128_t b) {
    return k_f64x2_make(a.f64[0] * b.f64[0], a.f64[1] * b.f64[1]);
}
static inline k_v128_t k_f64x2_div(k_v128_t a, k_v128_t b) {
    return k_f64x2_make(a.f64[0] / b.f64[0], a.f64[1] / b.f64[1]);
}
static inline k_v128_t k_f64x2_floor(k_v128_t a) {
    return k_f64x2_make(__builtin_floor(a.f64[0]), __builtin_floor(a.f64[1]));
}
static inline k_v128_t k_f64x2_lt(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    r.u64[0] = (a.f64[0] < b.f64[0]) ? 0xFFFFFFFFFFFFFFFFULL : 0ULL;
    r.u64[1] = (a.f64[1] < b.f64[1]) ? 0xFFFFFFFFFFFFFFFFULL : 0ULL;
    return r;
}
static inline k_v128_t k_f64x2_ge(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    r.u64[0] = (a.f64[0] >= b.f64[0]) ? 0xFFFFFFFFFFFFFFFFULL : 0ULL;
    r.u64[1] = (a.f64[1] >= b.f64[1]) ? 0xFFFFFFFFFFFFFFFFULL : 0ULL;
    return r;
}
static inline k_v128_t k_f64x2_convert_i32_pair(int32_t a, int32_t b) {
    return k_f64x2_make((double)a, (double)b);
}
static inline k_v128_t k_f64x2_promote_low_f32x4(k_v128_t a) {
    return k_f64x2_make((double)a.f32[0], (double)a.f32[1]);
}
static inline k_v128_t k_f64x2_promote_high_f32x4(k_v128_t a) {
    return k_f64x2_make((double)a.f32[2], (double)a.f32[3]);
}
static inline k_v128_t k_f32x4_demote_pair(k_v128_t lo, k_v128_t hi) {
    return k_f32x4_make((float)lo.f64[0], (float)lo.f64[1], (float)hi.f64[0], (float)hi.f64[1]);
}
static inline double k_f64x2_lane0(k_v128_t a) { return a.f64[0]; }
static inline double k_f64x2_lane1(k_v128_t a) { return a.f64[1]; }

/* i32x4 */
static inline k_v128_t k_i32x4_splat(int32_t x) {
    k_v128_t r; r.i32[0] = x; r.i32[1] = x; r.i32[2] = x; r.i32[3] = x; return r;
}
static inline k_v128_t k_i32x4_make(int32_t a, int32_t b, int32_t c, int32_t d) {
    k_v128_t r; r.i32[0] = a; r.i32[1] = b; r.i32[2] = c; r.i32[3] = d; return r;
}
static inline k_v128_t k_i32x4_add(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.u32[i] = a.u32[i] + b.u32[i];
    return r;
}
static inline k_v128_t k_i32x4_sub(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.u32[i] = a.u32[i] - b.u32[i];
    return r;
}
static inline k_v128_t k_i32x4_mul(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.u32[i] = a.u32[i] * b.u32[i];
    return r;
}
static inline k_v128_t k_i32x4_max(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.i32[i] = (a.i32[i] > b.i32[i]) ? a.i32[i] : b.i32[i];
    return r;
}
static inline k_v128_t k_i32x4_ge(k_v128_t a, k_v128_t b) {
    k_v128_t r;
    for (int i = 0; i < 4; i++) r.u32[i] = (a.i32[i] >= b.i32[i]) ? 0xFFFFFFFFu : 0u;
    return r;
}
static inline k_v128_t k_i32x4_shl(k_v128_t a, uint32_t s) {
    k_v128_t r;
    uint32_t sh = s & 31u;
    for (int i = 0; i < 4; i++) r.u32[i] = a.u32[i] << sh;
    return r;
}
static inline k_v128_t k_u32x4_shr(k_v128_t a, uint32_t s) {
    k_v128_t r;
    uint32_t sh = s & 31u;
    for (int i = 0; i < 4; i++) r.u32[i] = a.u32[i] >> sh;
    return r;
}
static inline int32_t k_i32x4_bitmask(k_v128_t a) {
    return (int32_t)(((a.u32[0] >> 31) & 1u)
                   | (((a.u32[1] >> 31) & 1u) << 1)
                   | (((a.u32[2] >> 31) & 1u) << 2)
                   | (((a.u32[3] >> 31) & 1u) << 3));
}
static inline int32_t k_i32x4_lane0(k_v128_t a) { return a.i32[0]; }
static inline int32_t k_i32x4_lane1(k_v128_t a) { return a.i32[1]; }
static inline int32_t k_i32x4_lane2(k_v128_t a) { return a.i32[2]; }
static inline int32_t k_i32x4_lane3(k_v128_t a) { return a.i32[3]; }
static inline k_v128_t k_i32x4_shuffle_fn(k_v128_t a, k_v128_t b, int c0, int c1, int c2, int c3) {
    k_v128_t r;
    r.i32[0] = (c0 < 4) ? a.i32[c0] : b.i32[c0 - 4];
    r.i32[1] = (c1 < 4) ? a.i32[c1] : b.i32[c1 - 4];
    r.i32[2] = (c2 < 4) ? a.i32[c2] : b.i32[c2 - 4];
    r.i32[3] = (c3 < 4) ? a.i32[c3] : b.i32[c3 - 4];
    return r;
}
#define K_I32X4_SHUFFLE(a, b, c0, c1, c2, c3) k_i32x4_shuffle_fn((a), (b), (c0), (c1), (c2), (c3))

/* i64x2 */
static inline k_v128_t k_i64x2_splat(int64_t x) { k_v128_t r; r.i64[0] = x; r.i64[1] = x; return r; }
static inline k_v128_t k_i64x2_make(int64_t a, int64_t b) { k_v128_t r; r.i64[0] = a; r.i64[1] = b; return r; }
static inline k_v128_t k_i64x2_add(k_v128_t a, k_v128_t b) {
    k_v128_t r; r.u64[0] = a.u64[0] + b.u64[0]; r.u64[1] = a.u64[1] + b.u64[1]; return r;
}
static inline k_v128_t k_i64x2_sub(k_v128_t a, k_v128_t b) {
    k_v128_t r; r.u64[0] = a.u64[0] - b.u64[0]; r.u64[1] = a.u64[1] - b.u64[1]; return r;
}
static inline k_v128_t k_i64x2_mul(k_v128_t a, k_v128_t b) {
    k_v128_t r; r.u64[0] = a.u64[0] * b.u64[0]; r.u64[1] = a.u64[1] * b.u64[1]; return r;
}
static inline k_v128_t k_i64x2_shr_s(k_v128_t a, uint32_t s) {
    k_v128_t r; r.i64[0] = a.i64[0] >> s; r.i64[1] = a.i64[1] >> s; return r;
}
static inline k_v128_t k_u64x2_shr(k_v128_t a, uint32_t s) {
    k_v128_t r; r.u64[0] = a.u64[0] >> s; r.u64[1] = a.u64[1] >> s; return r;
}
static inline int64_t k_i64x2_lane0(k_v128_t a) { return a.i64[0]; }
static inline int64_t k_i64x2_lane1(k_v128_t a) { return a.i64[1]; }

#endif /* __wasm_simd128__ */


/* ============================================================================
 * KERNEL 1: simd_improved_noise_batch
 * Exact Minecraft ImprovedNoise.noise(x, y, z) over a 3D DensityVolume grid.
 *
 * Output indexing matches Minecraft 26.3 DensityVolume:
 *   out[(iz * nx + ix) * ny + iy]
 * Coordinates sampled:
 *   sx = (x0 + ix * dx) * freq + xo
 *   sy = (y0 + iy * dy) * freq + yo
 *   sz = (z0 + iz * dz) * freq + zo
 *   val = ImprovedNoise.sampleAndLerp(sx, sy, sz) * amp
 *   accumulate == 0 -> out[idx] = (float)val
 *   accumulate != 0 -> out[idx] += (float)val
 * ============================================================================ */

/* SimplexNoise.GRADIENT[0..15] encoded as immediate bitmasks (zero .rodata!) */
#define MC_GX_POS ((1u<<0)|(1u<<2)|(1u<<4)|(1u<<6)|(1u<<12))
#define MC_GX_NEG ((1u<<1)|(1u<<3)|(1u<<5)|(1u<<7)|(1u<<14))
#define MC_GY_POS ((1u<<0)|(1u<<1)|(1u<<8)|(1u<<10)|(1u<<12)|(1u<<14))
#define MC_GY_NEG ((1u<<2)|(1u<<3)|(1u<<9)|(1u<<11)|(1u<<13)|(1u<<15))
#define MC_GZ_POS ((1u<<4)|(1u<<5)|(1u<<8)|(1u<<9)|(1u<<13))
#define MC_GZ_NEG ((1u<<6)|(1u<<7)|(1u<<10)|(1u<<11)|(1u<<15))

static inline double mc_grad_dot_scalar(uint32_t hash, double x, double y, double z) {
    uint32_t h = hash & 15u;
    int32_t gx = (int32_t)((MC_GX_POS >> h) & 1u) - (int32_t)((MC_GX_NEG >> h) & 1u);
    int32_t gy = (int32_t)((MC_GY_POS >> h) & 1u) - (int32_t)((MC_GY_NEG >> h) & 1u);
    int32_t gz = (int32_t)((MC_GZ_POS >> h) & 1u) - (int32_t)((MC_GZ_NEG >> h) & 1u);
    return ((double)gx * x + (double)gy * y) + (double)gz * z;
}

static inline void mc_grad_xz_y_f64(uint32_t hash, double x, double z, double *outGxX, double *outGy, double *outGzZ) {
    uint32_t h = hash & 15u;
    int32_t gx = (int32_t)((MC_GX_POS >> h) & 1u) - (int32_t)((MC_GX_NEG >> h) & 1u);
    int32_t gy = (int32_t)((MC_GY_POS >> h) & 1u) - (int32_t)((MC_GY_NEG >> h) & 1u);
    int32_t gz = (int32_t)((MC_GZ_POS >> h) & 1u) - (int32_t)((MC_GZ_NEG >> h) & 1u);
    *outGxX = (double)gx * x;
    *outGy = (double)gy;
    *outGzZ = (double)gz * z;
}

#define MC_LUT_GX() K_I8X16_CONST(1,-1,1,-1, 1,-1,1,-1, 0,0,0,0, 1,0,-1,0)
#define MC_LUT_GY() K_I8X16_CONST(1,1,-1,-1, 0,0,0,0, 1,-1,1,-1, 1,-1,1,-1)
#define MC_LUT_GZ() K_I8X16_CONST(0,0,0,0, 1,1,-1,-1, 1,1,-1,-1, 0,1,0,-1)

static inline k_v128_t mc_grad_dot_f64x2(uint32_t hash0, uint32_t hash1, k_v128_t x, k_v128_t y, k_v128_t z) {
    uint32_t packed = (hash0 & 15u) | ((hash1 & 15u) << 8);
    k_v128_t vidx = k_i32x4_splat((int32_t)packed);
    k_v128_t vx = k_i8x2_to_f64x2(k_i8x16_swizzle(MC_LUT_GX(), vidx));
    k_v128_t vy = k_i8x2_to_f64x2(k_i8x16_swizzle(MC_LUT_GY(), vidx));
    k_v128_t vz = k_i8x2_to_f64x2(k_i8x16_swizzle(MC_LUT_GZ(), vidx));
    return k_f64x2_add(k_f64x2_add(k_f64x2_mul(vx, x), k_f64x2_mul(vy, y)), k_f64x2_mul(vz, z));
}

static inline double mc_smoothstep_f64(double t) {
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

static inline k_v128_t mc_smoothstep_f64x2(k_v128_t t) {
    k_v128_t t2 = k_f64x2_mul(t, t);
    k_v128_t t3 = k_f64x2_mul(t2, t);
    k_v128_t poly = k_f64x2_add(
        k_f64x2_mul(t, k_f64x2_sub(k_f64x2_mul(t, k_f64x2_splat(6.0)), k_f64x2_splat(15.0))),
        k_f64x2_splat(10.0)
    );
    return k_f64x2_mul(t3, poly);
}

static inline double mc_lerp_f64(double a, double p0, double p1) {
    return p0 + a * (p1 - p0);
}

static inline k_v128_t mc_lerp_f64x2(k_v128_t a, k_v128_t p0, k_v128_t p1) {
    return k_f64x2_add(p0, k_f64x2_mul(a, k_f64x2_sub(p1, p0)));
}

static inline int32_t mc_floor_f64_i32(double v) {
    int32_t i = (int32_t)v;
    return (v < (double)i && i != INT32_MIN) ? (i - 1) : i;
}

KERNEL_EXPORT(simd_improved_noise_batch)
void simd_improved_noise_batch(
    const uint8_t *perm,
    double xo, double yo, double zo,
    double x0, double y0, double z0,
    double dx, double dy, double dz,
    int nx, int ny, int nz,
    double freq, double amp,
    float *out, int accumulate
) {
    if (nx <= 0 || ny <= 0 || nz <= 0) return;

    const k_v128_t v_one = k_f64x2_splat(1.0);
    const k_v128_t v_freq = k_f64x2_splat(freq);
    const k_v128_t v_amp = k_f64x2_splat(amp);

    /* Fast 2D-slice path (ny == 1): vectorize 2-wide along contiguous x axis */
    if (ny == 1) {
        double sy = y0 * freq + yo;
        int32_t yf = mc_floor_f64_i32(sy);
        double yr = sy - (double)yf;
        double yr1 = yr - 1.0;
        double yAlpha = mc_smoothstep_f64(yr);
        k_v128_t v_yr = k_f64x2_splat(yr);
        k_v128_t v_yr1 = k_f64x2_splat(yr1);
        k_v128_t v_yAlpha = k_f64x2_splat(yAlpha);
        k_v128_t v_x0 = k_f64x2_splat(x0);
        k_v128_t v_dx = k_f64x2_splat(dx);
        k_v128_t v_xo = k_f64x2_splat(xo);

        for (int iz = 0; iz < nz; iz++) {
            double sz = (z0 + (double)iz * dz) * freq + zo;
            int32_t zf = mc_floor_f64_i32(sz);
            double zr = sz - (double)zf;
            double zr1 = zr - 1.0;
            double zAlpha = mc_smoothstep_f64(zr);
            k_v128_t v_zr = k_f64x2_splat(zr);
            k_v128_t v_zr1 = k_f64x2_splat(zr1);
            k_v128_t v_zAlpha = k_f64x2_splat(zAlpha);

            float *row = out + iz * nx;
            int ix = 0;
            for (; ix + 2 <= nx; ix += 2) {
                k_v128_t v_ix = k_f64x2_make((double)ix, (double)(ix + 1));
                k_v128_t v_sx = k_f64x2_add(k_f64x2_mul(k_f64x2_add(v_x0, k_f64x2_mul(v_ix, v_dx)), v_freq), v_xo);
                k_v128_t v_xfl = k_f64x2_floor(v_sx);
                k_v128_t v_xr = k_f64x2_sub(v_sx, v_xfl);
                k_v128_t v_xr1 = k_f64x2_sub(v_xr, v_one);
                int32_t xf_a = (int32_t)k_f64x2_lane0(v_xfl);
                int32_t xf_b = (int32_t)k_f64x2_lane1(v_xfl);

                uint32_t px0_a = perm[(uint32_t)xf_a & 255u];
                uint32_t px1_a = perm[(uint32_t)(xf_a + 1) & 255u];
                uint32_t px0_b = perm[(uint32_t)xf_b & 255u];
                uint32_t px1_b = perm[(uint32_t)(xf_b + 1) & 255u];

                uint32_t xy00_a = perm[(px0_a + (uint32_t)yf) & 255u];
                uint32_t xy01_a = perm[(px0_a + (uint32_t)(yf + 1)) & 255u];
                uint32_t xy10_a = perm[(px1_a + (uint32_t)yf) & 255u];
                uint32_t xy11_a = perm[(px1_a + (uint32_t)(yf + 1)) & 255u];

                uint32_t xy00_b = perm[(px0_b + (uint32_t)yf) & 255u];
                uint32_t xy01_b = perm[(px0_b + (uint32_t)(yf + 1)) & 255u];
                uint32_t xy10_b = perm[(px1_b + (uint32_t)yf) & 255u];
                uint32_t xy11_b = perm[(px1_b + (uint32_t)(yf + 1)) & 255u];

                uint32_t uz0 = (uint32_t)zf;
                uint32_t uz1 = (uint32_t)(zf + 1);
                k_v128_t d000 = mc_grad_dot_f64x2(perm[(xy00_a + uz0) & 255u], perm[(xy00_b + uz0) & 255u], v_xr,  v_yr,  v_zr);
                k_v128_t d100 = mc_grad_dot_f64x2(perm[(xy10_a + uz0) & 255u], perm[(xy10_b + uz0) & 255u], v_xr1, v_yr,  v_zr);
                k_v128_t d010 = mc_grad_dot_f64x2(perm[(xy01_a + uz0) & 255u], perm[(xy01_b + uz0) & 255u], v_xr,  v_yr1, v_zr);
                k_v128_t d110 = mc_grad_dot_f64x2(perm[(xy11_a + uz0) & 255u], perm[(xy11_b + uz0) & 255u], v_xr1, v_yr1, v_zr);
                k_v128_t d001 = mc_grad_dot_f64x2(perm[(xy00_a + uz1) & 255u], perm[(xy00_b + uz1) & 255u], v_xr,  v_yr,  v_zr1);
                k_v128_t d101 = mc_grad_dot_f64x2(perm[(xy10_a + uz1) & 255u], perm[(xy10_b + uz1) & 255u], v_xr1, v_yr,  v_zr1);
                k_v128_t d011 = mc_grad_dot_f64x2(perm[(xy01_a + uz1) & 255u], perm[(xy01_b + uz1) & 255u], v_xr,  v_yr1, v_zr1);
                k_v128_t d111 = mc_grad_dot_f64x2(perm[(xy11_a + uz1) & 255u], perm[(xy11_b + uz1) & 255u], v_xr1, v_yr1, v_zr1);

                k_v128_t v_xAlpha = mc_smoothstep_f64x2(v_xr);
                k_v128_t ly0 = mc_lerp_f64x2(v_yAlpha, mc_lerp_f64x2(v_xAlpha, d000, d100), mc_lerp_f64x2(v_xAlpha, d010, d110));
                k_v128_t ly1 = mc_lerp_f64x2(v_yAlpha, mc_lerp_f64x2(v_xAlpha, d001, d101), mc_lerp_f64x2(v_xAlpha, d011, d111));
                k_v128_t res = k_f64x2_mul(mc_lerp_f64x2(v_zAlpha, ly0, ly1), v_amp);
                float f0 = (float)k_f64x2_lane0(res);
                float f1 = (float)k_f64x2_lane1(res);
                if (accumulate) {
                    row[ix]     += f0;
                    row[ix + 1] += f1;
                } else {
                    row[ix]     = f0;
                    row[ix + 1] = f1;
                }
            }
            if (ix < nx) {
                double sx = (x0 + (double)ix * dx) * freq + xo;
                int32_t xf = mc_floor_f64_i32(sx);
                double xr = sx - (double)xf;
                double xr1 = xr - 1.0;
                uint32_t px0 = perm[(uint32_t)xf & 255u];
                uint32_t px1 = perm[(uint32_t)(xf + 1) & 255u];
                uint32_t xy00 = perm[(px0 + (uint32_t)yf) & 255u];
                uint32_t xy01 = perm[(px0 + (uint32_t)(yf + 1)) & 255u];
                uint32_t xy10 = perm[(px1 + (uint32_t)yf) & 255u];
                uint32_t xy11 = perm[(px1 + (uint32_t)(yf + 1)) & 255u];
                uint32_t uz0 = (uint32_t)zf;
                uint32_t uz1 = (uint32_t)(zf + 1);
                double d000 = mc_grad_dot_scalar(perm[(xy00 + uz0) & 255u], xr,  yr,  zr);
                double d100 = mc_grad_dot_scalar(perm[(xy10 + uz0) & 255u], xr1, yr,  zr);
                double d010 = mc_grad_dot_scalar(perm[(xy01 + uz0) & 255u], xr,  yr1, zr);
                double d110 = mc_grad_dot_scalar(perm[(xy11 + uz0) & 255u], xr1, yr1, zr);
                double d001 = mc_grad_dot_scalar(perm[(xy00 + uz1) & 255u], xr,  yr,  zr1);
                double d101 = mc_grad_dot_scalar(perm[(xy10 + uz1) & 255u], xr1, yr,  zr1);
                double d011 = mc_grad_dot_scalar(perm[(xy01 + uz1) & 255u], xr,  yr1, zr1);
                double d111 = mc_grad_dot_scalar(perm[(xy11 + uz1) & 255u], xr1, yr1, zr1);
                double xAlpha = mc_smoothstep_f64(xr);
                double ly0 = mc_lerp_f64(yAlpha, mc_lerp_f64(xAlpha, d000, d100), mc_lerp_f64(xAlpha, d010, d110));
                double ly1 = mc_lerp_f64(yAlpha, mc_lerp_f64(xAlpha, d001, d101), mc_lerp_f64(xAlpha, d011, d111));
                float f0 = (float)(mc_lerp_f64(zAlpha, ly0, ly1) * amp);
                if (accumulate) row[ix] += f0;
                else row[ix] = f0;
            }
        }
        return;
    }

    /* Standard 3D DensityVolume path: (z, x, y) with f64x2 along contiguous y + cell caching */
    const k_v128_t v_y0 = k_f64x2_splat(y0);
    const k_v128_t v_dy = k_f64x2_splat(dy);
    const k_v128_t v_yo = k_f64x2_splat(yo);

    for (int iz = 0; iz < nz; iz++) {
        double sz = (z0 + (double)iz * dz) * freq + zo;
        int32_t zf = mc_floor_f64_i32(sz);
        double zr = sz - (double)zf;
        double zr1 = zr - 1.0;
        double zAlpha = mc_smoothstep_f64(zr);
        k_v128_t v_zr = k_f64x2_splat(zr);
        k_v128_t v_zr1 = k_f64x2_splat(zr1);
        k_v128_t v_zAlpha = k_f64x2_splat(zAlpha);
        uint32_t uz0 = (uint32_t)zf;
        uint32_t uz1 = (uint32_t)(zf + 1);

        for (int ix = 0; ix < nx; ix++) {
            double sx = (x0 + (double)ix * dx) * freq + xo;
            int32_t xf = mc_floor_f64_i32(sx);
            double xr = sx - (double)xf;
            double xr1 = xr - 1.0;
            double xAlpha = mc_smoothstep_f64(xr);
            k_v128_t v_xr = k_f64x2_splat(xr);
            k_v128_t v_xr1 = k_f64x2_splat(xr1);
            k_v128_t v_xAlpha = k_f64x2_splat(xAlpha);

            uint32_t px0 = perm[(uint32_t)xf & 255u];
            uint32_t px1 = perm[(uint32_t)(xf + 1) & 255u];

            int hasCell = 0;
            int32_t lastYf = 0;
            k_v128_t vx000 = v_one, vy000 = v_one, vz000 = v_one;
            k_v128_t vx100 = v_one, vy100 = v_one, vz100 = v_one;
            k_v128_t vx010 = v_one, vy010 = v_one, vz010 = v_one;
            k_v128_t vx110 = v_one, vy110 = v_one, vz110 = v_one;
            k_v128_t vx001 = v_one, vy001 = v_one, vz001 = v_one;
            k_v128_t vx101 = v_one, vy101 = v_one, vz101 = v_one;
            k_v128_t vx011 = v_one, vy011 = v_one, vz011 = v_one;
            k_v128_t vx111 = v_one, vy111 = v_one, vz111 = v_one;

            float *col = out + (iz * nx + ix) * ny;
            int iy = 0;
            for (; iy + 2 <= ny; iy += 2) {
                k_v128_t v_iy = k_f64x2_make((double)iy, (double)(iy + 1));
                k_v128_t v_sy = k_f64x2_add(k_f64x2_mul(k_f64x2_add(v_y0, k_f64x2_mul(v_iy, v_dy)), v_freq), v_yo);
                k_v128_t v_yfl = k_f64x2_floor(v_sy);
                k_v128_t v_yr = k_f64x2_sub(v_sy, v_yfl);
                k_v128_t v_yr1 = k_f64x2_sub(v_yr, v_one);

                int32_t yf_a = (int32_t)k_f64x2_lane0(v_yfl);
                int32_t yf_b = (int32_t)k_f64x2_lane1(v_yfl);

                k_v128_t d000, d100, d010, d110, d001, d101, d011, d111;
                if (yf_a == yf_b) {
                    if (!hasCell || lastYf != yf_a) {
                        uint32_t uy0 = (uint32_t)yf_a;
                        uint32_t uy1 = uy0 + 1u;
                        uint32_t xy00 = perm[(px0 + uy0) & 255u];
                        uint32_t xy01 = perm[(px0 + uy1) & 255u];
                        uint32_t xy10 = perm[(px1 + uy0) & 255u];
                        uint32_t xy11 = perm[(px1 + uy1) & 255u];
                        double tgx, tgy, tgz;
                        mc_grad_xz_y_f64(perm[(xy00 + uz0) & 255u], xr,  zr,  &tgx, &tgy, &tgz); vx000 = k_f64x2_splat(tgx); vy000 = k_f64x2_splat(tgy); vz000 = k_f64x2_splat(tgz);
                        mc_grad_xz_y_f64(perm[(xy10 + uz0) & 255u], xr1, zr,  &tgx, &tgy, &tgz); vx100 = k_f64x2_splat(tgx); vy100 = k_f64x2_splat(tgy); vz100 = k_f64x2_splat(tgz);
                        mc_grad_xz_y_f64(perm[(xy01 + uz0) & 255u], xr,  zr,  &tgx, &tgy, &tgz); vx010 = k_f64x2_splat(tgx); vy010 = k_f64x2_splat(tgy); vz010 = k_f64x2_splat(tgz);
                        mc_grad_xz_y_f64(perm[(xy11 + uz0) & 255u], xr1, zr,  &tgx, &tgy, &tgz); vx110 = k_f64x2_splat(tgx); vy110 = k_f64x2_splat(tgy); vz110 = k_f64x2_splat(tgz);
                        mc_grad_xz_y_f64(perm[(xy00 + uz1) & 255u], xr,  zr1, &tgx, &tgy, &tgz); vx001 = k_f64x2_splat(tgx); vy001 = k_f64x2_splat(tgy); vz001 = k_f64x2_splat(tgz);
                        mc_grad_xz_y_f64(perm[(xy10 + uz1) & 255u], xr1, zr1, &tgx, &tgy, &tgz); vx101 = k_f64x2_splat(tgx); vy101 = k_f64x2_splat(tgy); vz101 = k_f64x2_splat(tgz);
                        mc_grad_xz_y_f64(perm[(xy01 + uz1) & 255u], xr,  zr1, &tgx, &tgy, &tgz); vx011 = k_f64x2_splat(tgx); vy011 = k_f64x2_splat(tgy); vz011 = k_f64x2_splat(tgz);
                        mc_grad_xz_y_f64(perm[(xy11 + uz1) & 255u], xr1, zr1, &tgx, &tgy, &tgz); vx111 = k_f64x2_splat(tgx); vy111 = k_f64x2_splat(tgy); vz111 = k_f64x2_splat(tgz);
                        lastYf = yf_a;
                        hasCell = 1;
                    }
                    /* Exact left-associative order: (gx*xr + gy*yr) + gz*zr */
                    d000 = k_f64x2_add(k_f64x2_add(vx000, k_f64x2_mul(vy000, v_yr)),  vz000);
                    d100 = k_f64x2_add(k_f64x2_add(vx100, k_f64x2_mul(vy100, v_yr)),  vz100);
                    d010 = k_f64x2_add(k_f64x2_add(vx010, k_f64x2_mul(vy010, v_yr1)), vz010);
                    d110 = k_f64x2_add(k_f64x2_add(vx110, k_f64x2_mul(vy110, v_yr1)), vz110);
                    d001 = k_f64x2_add(k_f64x2_add(vx001, k_f64x2_mul(vy001, v_yr)),  vz001);
                    d101 = k_f64x2_add(k_f64x2_add(vx101, k_f64x2_mul(vy101, v_yr)),  vz101);
                    d011 = k_f64x2_add(k_f64x2_add(vx011, k_f64x2_mul(vy011, v_yr1)), vz011);
                    d111 = k_f64x2_add(k_f64x2_add(vx111, k_f64x2_mul(vy111, v_yr1)), vz111);
                } else {
                    uint32_t xy00_a = perm[(px0 + (uint32_t)yf_a) & 255u];
                    uint32_t xy01_a = perm[(px0 + (uint32_t)(yf_a + 1)) & 255u];
                    uint32_t xy10_a = perm[(px1 + (uint32_t)yf_a) & 255u];
                    uint32_t xy11_a = perm[(px1 + (uint32_t)(yf_a + 1)) & 255u];

                    uint32_t xy00_b = perm[(px0 + (uint32_t)yf_b) & 255u];
                    uint32_t xy01_b = perm[(px0 + (uint32_t)(yf_b + 1)) & 255u];
                    uint32_t xy10_b = perm[(px1 + (uint32_t)yf_b) & 255u];
                    uint32_t xy11_b = perm[(px1 + (uint32_t)(yf_b + 1)) & 255u];

                    d000 = mc_grad_dot_f64x2(perm[(xy00_a + uz0) & 255u], perm[(xy00_b + uz0) & 255u], v_xr,  v_yr,  v_zr);
                    d100 = mc_grad_dot_f64x2(perm[(xy10_a + uz0) & 255u], perm[(xy10_b + uz0) & 255u], v_xr1, v_yr,  v_zr);
                    d010 = mc_grad_dot_f64x2(perm[(xy01_a + uz0) & 255u], perm[(xy01_b + uz0) & 255u], v_xr,  v_yr1, v_zr);
                    d110 = mc_grad_dot_f64x2(perm[(xy11_a + uz0) & 255u], perm[(xy11_b + uz0) & 255u], v_xr1, v_yr1, v_zr);
                    d001 = mc_grad_dot_f64x2(perm[(xy00_a + uz1) & 255u], perm[(xy00_b + uz1) & 255u], v_xr,  v_yr,  v_zr1);
                    d101 = mc_grad_dot_f64x2(perm[(xy10_a + uz1) & 255u], perm[(xy10_b + uz1) & 255u], v_xr1, v_yr,  v_zr1);
                    d011 = mc_grad_dot_f64x2(perm[(xy01_a + uz1) & 255u], perm[(xy01_b + uz1) & 255u], v_xr,  v_yr1, v_zr1);
                    d111 = mc_grad_dot_f64x2(perm[(xy11_a + uz1) & 255u], perm[(xy11_b + uz1) & 255u], v_xr1, v_yr1, v_zr1);
                }

                k_v128_t v_yAlpha = mc_smoothstep_f64x2(v_yr);
                k_v128_t ly0 = mc_lerp_f64x2(v_yAlpha, mc_lerp_f64x2(v_xAlpha, d000, d100), mc_lerp_f64x2(v_xAlpha, d010, d110));
                k_v128_t ly1 = mc_lerp_f64x2(v_yAlpha, mc_lerp_f64x2(v_xAlpha, d001, d101), mc_lerp_f64x2(v_xAlpha, d011, d111));
                k_v128_t res = k_f64x2_mul(mc_lerp_f64x2(v_zAlpha, ly0, ly1), v_amp);
                float f0 = (float)k_f64x2_lane0(res);
                float f1 = (float)k_f64x2_lane1(res);
                if (accumulate) {
                    col[iy]     += f0;
                    col[iy + 1] += f1;
                } else {
                    col[iy]     = f0;
                    col[iy + 1] = f1;
                }
            }
            if (iy < ny) {
                double sy = (y0 + (double)iy * dy) * freq + yo;
                int32_t yf = mc_floor_f64_i32(sy);
                double yr = sy - (double)yf;
                double yr1 = yr - 1.0;
                uint32_t xy00 = perm[(px0 + (uint32_t)yf) & 255u];
                uint32_t xy01 = perm[(px0 + (uint32_t)(yf + 1)) & 255u];
                uint32_t xy10 = perm[(px1 + (uint32_t)yf) & 255u];
                uint32_t xy11 = perm[(px1 + (uint32_t)(yf + 1)) & 255u];
                double d000 = mc_grad_dot_scalar(perm[(xy00 + uz0) & 255u], xr,  yr,  zr);
                double d100 = mc_grad_dot_scalar(perm[(xy10 + uz0) & 255u], xr1, yr,  zr);
                double d010 = mc_grad_dot_scalar(perm[(xy01 + uz0) & 255u], xr,  yr1, zr);
                double d110 = mc_grad_dot_scalar(perm[(xy11 + uz0) & 255u], xr1, yr1, zr);
                double d001 = mc_grad_dot_scalar(perm[(xy00 + uz1) & 255u], xr,  yr,  zr1);
                double d101 = mc_grad_dot_scalar(perm[(xy10 + uz1) & 255u], xr1, yr,  zr1);
                double d011 = mc_grad_dot_scalar(perm[(xy01 + uz1) & 255u], xr,  yr1, zr1);
                double d111 = mc_grad_dot_scalar(perm[(xy11 + uz1) & 255u], xr1, yr1, zr1);
                double yAlpha = mc_smoothstep_f64(yr);
                double ly0 = mc_lerp_f64(yAlpha, mc_lerp_f64(xAlpha, d000, d100), mc_lerp_f64(xAlpha, d010, d110));
                double ly1 = mc_lerp_f64(yAlpha, mc_lerp_f64(xAlpha, d001, d101), mc_lerp_f64(xAlpha, d011, d111));
                float f0 = (float)(mc_lerp_f64(zAlpha, ly0, ly1) * amp);
                if (accumulate) col[iy] += f0;
                else col[iy] = f0;
            }
        }
    }
}


/* ============================================================================
 * KERNEL 2: simd_aquifer_voronoi_batch
 * Exact Aquifer.NoiseBasedAquifer 12-neighbor (or general N-cell) squared
 * Euclidean distance & sorted top-4 extraction using 4-query branchless i32x4 SIMD.
 *
 * Tie-breaking matches Aquifer.java lines 258-282 (`>=` replaces and shifts,
 * so later indices win on exact distance ties).
 * ============================================================================ */

static inline __attribute__((always_inline)) void aquifer_load4_soa(const int32_t *p, k_v128_t *cx, k_v128_t *cy, k_v128_t *cz) {
    /* p layout: [x0,y0,z0, x1, y1,z1,x2,y2, z2,x3,y3,z3] (3 x v128 loads) */
    k_v128_t v0 = k_v128_load(p);
    k_v128_t v1 = k_v128_load(p + 4);
    k_v128_t v2 = k_v128_load(p + 8);
    k_v128_t tx = K_I32X4_SHUFFLE(v0, v1, 0, 3, 6, 7);
    *cx = K_I32X4_SHUFFLE(tx, v2, 0, 1, 2, 5);
    k_v128_t ty = K_I32X4_SHUFFLE(v0, v1, 1, 4, 7, 5);
    *cy = K_I32X4_SHUFFLE(ty, v2, 0, 1, 2, 6);
    k_v128_t tz = K_I32X4_SHUFFLE(v0, v1, 2, 5, 0, 0);
    *cz = K_I32X4_SHUFFLE(tz, v2, 0, 1, 4, 7);
}

static inline __attribute__((always_inline)) void aquifer_store4_transposed(
    int32_t *dst, k_v128_t v0, k_v128_t v1, k_v128_t v2, k_v128_t v3
) {
    k_v128_t t0 = K_I32X4_SHUFFLE(v0, v1, 0, 4, 1, 5);
    k_v128_t t1 = K_I32X4_SHUFFLE(v2, v3, 0, 4, 1, 5);
    k_v128_t t2 = K_I32X4_SHUFFLE(v0, v1, 2, 6, 3, 7);
    k_v128_t t3 = K_I32X4_SHUFFLE(v2, v3, 2, 6, 3, 7);
    k_v128_store(dst + 0,  K_I32X4_SHUFFLE(t0, t1, 0, 1, 4, 5));
    k_v128_store(dst + 4,  K_I32X4_SHUFFLE(t0, t1, 2, 3, 6, 7));
    k_v128_store(dst + 8,  K_I32X4_SHUFFLE(t2, t3, 0, 1, 4, 5));
    k_v128_store(dst + 12, K_I32X4_SHUFFLE(t2, t3, 2, 3, 6, 7));
}

#define AQUIFER_INSERT_TOP4(newDist_, idx_) \
    do { \
        int32_t _nd = (newDist_); \
        int32_t _ix = (idx_); \
        if (d1 >= _nd) { \
            i4 = i3; i3 = i2; i2 = i1; i1 = _ix; \
            d4 = d3; d3 = d2; d2 = d1; d1 = _nd; \
        } else if (d2 >= _nd) { \
            i4 = i3; i3 = i2; i2 = _ix; \
            d4 = d3; d3 = d2; d2 = _nd; \
        } else if (d3 >= _nd) { \
            i4 = i3; i3 = _ix; \
            d4 = d3; d3 = _nd; \
        } else if (d4 >= _nd) { \
            i4 = _ix; \
            d4 = _nd; \
        } \
    } while (0)

#define AQUIFER_SIMD4_INSERT_FULL(vd_, vc_) \
    do { \
        k_v128_t _m4 = k_i32x4_ge(vd4, (vd_)); \
        if (k_v128_any_true(_m4)) { \
            k_v128_t _m3 = k_i32x4_ge(vd3, (vd_)); \
            k_v128_t _m2 = k_i32x4_ge(vd2, (vd_)); \
            k_v128_t _m1 = k_i32x4_ge(vd1, (vd_)); \
            vd4 = k_v128_bitselect(vd3, k_v128_bitselect((vd_), vd4, _m4), _m3); \
            vi4 = k_v128_bitselect(vi3, k_v128_bitselect((vc_), vi4, _m4), _m3); \
            vd3 = k_v128_bitselect(vd2, k_v128_bitselect((vd_), vd3, _m3), _m2); \
            vi3 = k_v128_bitselect(vi2, k_v128_bitselect((vc_), vi3, _m3), _m2); \
            vd2 = k_v128_bitselect(vd1, k_v128_bitselect((vd_), vd2, _m2), _m1); \
            vi2 = k_v128_bitselect(vi1, k_v128_bitselect((vc_), vi2, _m2), _m1); \
            vd1 = k_v128_bitselect((vd_), vd1, _m1); \
            vi1 = k_v128_bitselect((vc_), vi1, _m1); \
        } \
    } while (0)

static inline __attribute__((always_inline)) k_v128_t aquifer_dist4_i32x4(
    k_v128_t cx, k_v128_t cy, k_v128_t cz,
    k_v128_t qx, k_v128_t qy, k_v128_t qz
) {
    k_v128_t dx = k_i32x4_sub(cx, qx);
    k_v128_t dy = k_i32x4_sub(cy, qy);
    k_v128_t dz = k_i32x4_sub(cz, qz);
    return k_i32x4_add(k_i32x4_add(k_i32x4_mul(dx, dx), k_i32x4_mul(dy, dy)), k_i32x4_mul(dz, dz));
}

KERNEL_EXPORT(simd_aquifer_voronoi_batch)
void simd_aquifer_voronoi_batch(
    const int32_t *cellXyz, int cellCount,
    const int32_t *queryXyz, int queryCount,
    int32_t *outBestIdx4, int32_t *outBestDist4
) {
    if (queryCount <= 0) return;

    const k_v128_t v_imax = k_i32x4_splat(INT32_MAX);
    const k_v128_t v_zero = k_i32x4_splat(0);
    int q = 0;

    /* 4-query branchless SIMD path (zero branch mispredictions; works for cellCount==12 and general N) */
    for (; q + 4 <= queryCount; q += 4) {
        k_v128_t qx, qy, qz;
        aquifer_load4_soa(queryXyz + q * 3, &qx, &qy, &qz);

        k_v128_t vd1 = v_imax, vd2 = v_imax, vd3 = v_imax, vd4 = v_imax;
        k_v128_t vi1 = v_zero, vi2 = v_zero, vi3 = v_zero, vi4 = v_zero;

        if (cellCount > 0) {
            /* c = 0: always beats INT32_MAX */
            vd1 = aquifer_dist4_i32x4(k_i32x4_splat(cellXyz[0]), k_i32x4_splat(cellXyz[1]), k_i32x4_splat(cellXyz[2]), qx, qy, qz);
            vi1 = v_zero;
        }
        if (cellCount > 1) {
            /* c = 1: always beats vd2 == INT32_MAX */
            k_v128_t vd = aquifer_dist4_i32x4(k_i32x4_splat(cellXyz[3]), k_i32x4_splat(cellXyz[4]), k_i32x4_splat(cellXyz[5]), qx, qy, qz);
            k_v128_t vc = k_i32x4_splat(1);
            k_v128_t m1 = k_i32x4_ge(vd1, vd);
            vd2 = k_v128_bitselect(vd1, vd, m1);
            vi2 = k_v128_bitselect(vi1, vc, m1);
            vd1 = k_v128_bitselect(vd, vd1, m1);
            vi1 = k_v128_bitselect(vc, vi1, m1);
        }
        if (cellCount > 2) {
            /* c = 2: always beats vd3 == INT32_MAX */
            k_v128_t vd = aquifer_dist4_i32x4(k_i32x4_splat(cellXyz[6]), k_i32x4_splat(cellXyz[7]), k_i32x4_splat(cellXyz[8]), qx, qy, qz);
            k_v128_t vc = k_i32x4_splat(2);
            k_v128_t m2 = k_i32x4_ge(vd2, vd);
            k_v128_t m1 = k_i32x4_ge(vd1, vd);
            vd3 = k_v128_bitselect(vd2, vd, m2);
            vi3 = k_v128_bitselect(vi2, vc, m2);
            vd2 = k_v128_bitselect(vd1, k_v128_bitselect(vd, vd2, m2), m1);
            vi2 = k_v128_bitselect(vi1, k_v128_bitselect(vc, vi2, m2), m1);
            vd1 = k_v128_bitselect(vd, vd1, m1);
            vi1 = k_v128_bitselect(vc, vi1, m1);
        }
        if (cellCount > 3) {
            /* c = 3: always beats vd4 == INT32_MAX */
            k_v128_t vd = aquifer_dist4_i32x4(k_i32x4_splat(cellXyz[9]), k_i32x4_splat(cellXyz[10]), k_i32x4_splat(cellXyz[11]), qx, qy, qz);
            k_v128_t vc = k_i32x4_splat(3);
            k_v128_t m3 = k_i32x4_ge(vd3, vd);
            k_v128_t m2 = k_i32x4_ge(vd2, vd);
            k_v128_t m1 = k_i32x4_ge(vd1, vd);
            vd4 = k_v128_bitselect(vd3, vd, m3);
            vi4 = k_v128_bitselect(vi3, vc, m3);
            vd3 = k_v128_bitselect(vd2, k_v128_bitselect(vd, vd3, m3), m2);
            vi3 = k_v128_bitselect(vi2, k_v128_bitselect(vc, vi3, m3), m2);
            vd2 = k_v128_bitselect(vd1, k_v128_bitselect(vd, vd2, m2), m1);
            vi2 = k_v128_bitselect(vi1, k_v128_bitselect(vc, vi2, m2), m1);
            vd1 = k_v128_bitselect(vd, vd1, m1);
            vi1 = k_v128_bitselect(vc, vi1, m1);
        }
        for (int c = 4; c < cellCount; c++) {
            const int32_t *cp = cellXyz + c * 3;
            k_v128_t vd = aquifer_dist4_i32x4(
                k_i32x4_splat(cp[0]), k_i32x4_splat(cp[1]), k_i32x4_splat(cp[2]),
                qx, qy, qz
            );
            k_v128_t vc = k_i32x4_splat(c);
            AQUIFER_SIMD4_INSERT_FULL(vd, vc);
        }

        aquifer_store4_transposed(outBestIdx4 + q * 4, vi1, vi2, vi3, vi4);
        aquifer_store4_transposed(outBestDist4 + q * 4, vd1, vd2, vd3, vd4);
    }

    /* Scalar/4-cell tail for remaining 0..3 queries */
    for (; q < queryCount; q++) {
        const int32_t *qp = queryXyz + q * 3;
        int32_t bqx = qp[0], bqy = qp[1], bqz = qp[2];
        k_v128_t qx = k_i32x4_splat(bqx);
        k_v128_t qy = k_i32x4_splat(bqy);
        k_v128_t qz = k_i32x4_splat(bqz);

        int32_t d1 = INT32_MAX, d2 = INT32_MAX, d3 = INT32_MAX, d4 = INT32_MAX;
        int32_t i1 = 0, i2 = 0, i3 = 0, i4 = 0;

        int c = 0;
        for (; c + 4 <= cellCount; c += 4) {
            k_v128_t cx, cy, cz;
            aquifer_load4_soa(cellXyz + c * 3, &cx, &cy, &cz);
            k_v128_t dist = aquifer_dist4_i32x4(cx, cy, cz, qx, qy, qz);
            if (c >= 4 && !k_v128_any_true(k_i32x4_ge(k_i32x4_splat(d4), dist))) {
                continue;
            }
            AQUIFER_INSERT_TOP4(k_i32x4_lane0(dist), c + 0);
            AQUIFER_INSERT_TOP4(k_i32x4_lane1(dist), c + 1);
            AQUIFER_INSERT_TOP4(k_i32x4_lane2(dist), c + 2);
            AQUIFER_INSERT_TOP4(k_i32x4_lane3(dist), c + 3);
        }
        for (; c < cellCount; c++) {
            const int32_t *cp = cellXyz + c * 3;
            int32_t dx = (int32_t)((uint32_t)cp[0] - (uint32_t)bqx);
            int32_t dy = (int32_t)((uint32_t)cp[1] - (uint32_t)bqy);
            int32_t dz = (int32_t)((uint32_t)cp[2] - (uint32_t)bqz);
            int32_t dist = (int32_t)((uint32_t)dx * (uint32_t)dx
                                   + (uint32_t)dy * (uint32_t)dy
                                   + (uint32_t)dz * (uint32_t)dz);
            AQUIFER_INSERT_TOP4(dist, c);
        }

        int32_t *oi = outBestIdx4 + q * 4;
        int32_t *od = outBestDist4 + q * 4;
        k_v128_store(oi, k_i32x4_make(i1, i2, i3, i4));
        k_v128_store(od, k_i32x4_make(d1, d2, d3, d4));
    }
}
#undef AQUIFER_SIMD4_INSERT_FULL


/* ============================================================================
 * KERNEL 3: simd_beardifier_volume
 * Exact Minecraft 26.3 Beardifier over a (z, x, y) DensityVolume grid.
 *
 * Packed input layouts:
 *   rigids[r*8 + 0..7] = { minX, minY, minZ, maxX, maxY, maxZ, groundLevelDelta, adjOrdinal }
 *     adjOrdinal matches TerrainAdjustment.ordinal():
 *       0 = NONE, 1 = BURY, 2 = BEARD_THIN, 3 = BEARD_BOX, 4 = ENCAPSULATE
 *   junctions[j*3 + 0..2] = { sourceX, sourceGroundY, sourceZ }
 *   beardKernel[zi * 576 + xi * 24 + yi] = exact 24x24x24 Minecraft BEARD_KERNEL (13824 floats)
 *
 * Output indexing:
 *   outDensity[(iz * nx + ix) * ny + iy]
 * ============================================================================ */

static inline k_v128_t mc_fast_inv_sqrt_f64x2(k_v128_t x) {
    /* Exact Minecraft Mth.fastInvSqrt(double):
     *   xhalf = 0.5 * x;
     *   i = 6910469410427058090L - (bits(x) >> 1);
     *   y = double(i);
     *   return y * (1.5 - xhalf * y * y);
     */
    k_v128_t xhalf = k_f64x2_mul(k_f64x2_splat(0.5), x);
    k_v128_t magic = k_i64x2_splat(6910469410427058090LL);
    k_v128_t y = k_i64x2_sub(magic, k_i64x2_shr_s(x, 1));
    return k_f64x2_mul(y, k_f64x2_sub(k_f64x2_splat(1.5), k_f64x2_mul(k_f64x2_mul(xhalf, y), y)));
}

static inline float mc_fast_inv_sqrt_scalar(float x_f) {
    k_v128_t v = mc_fast_inv_sqrt_f64x2(k_f64x2_splat((double)x_f));
    return (float)k_f64x2_lane0(v);
}

static inline k_v128_t beard_eval_4(
    float dx_f, float dz_f,
    k_v128_t dyToGround_i32,
    k_v128_t kvals,
    float scale
) {
    k_v128_t v_half = k_f32x4_splat(0.5f);
    k_v128_t dyOff = k_f32x4_add(k_f32x4_convert_i32x4(dyToGround_i32), v_half);
    k_v128_t horizSq = k_f32x4_splat(dx_f * dx_f + dz_f * dz_f);
    k_v128_t distSq = k_f32x4_add(horizSq, k_f32x4_mul(dyOff, dyOff));
    k_v128_t halfDistSq = k_f32x4_mul(distSq, v_half);

    k_v128_t inv_lo = mc_fast_inv_sqrt_f64x2(k_f64x2_promote_low_f32x4(halfDistSq));
    k_v128_t inv_hi = mc_fast_inv_sqrt_f64x2(k_f64x2_promote_high_f32x4(halfDistSq));
    k_v128_t invSqrt = k_f32x4_demote_pair(inv_lo, inv_hi);

    /* value = -dyWithOffset * (float)fastInvSqrt(distanceSqr / 2.0F) / 2.0F */
    k_v128_t val = k_f32x4_mul(k_f32x4_mul(k_f32x4_neg(dyOff), invSqrt), v_half);
    return k_f32x4_mul(k_f32x4_mul(val, kvals), k_f32x4_splat(scale));
}

static inline k_v128_t bury_eval_4(float dx_f, float dz_f, k_v128_t dy_f, float scale) {
    /* distanceSq >= 36.0f ? 0.0f : (1.0f - sqrt(distanceSq) / 6.0f) * scale */
    k_v128_t horizSq = k_f32x4_splat(dx_f * dx_f + dz_f * dz_f);
    k_v128_t distSq = k_f32x4_add(horizSq, k_f32x4_mul(dy_f, dy_f));
    k_v128_t mask = k_f32x4_lt(distSq, k_f32x4_splat(36.0f));
    k_v128_t root = k_f32x4_sqrt(distSq);
    k_v128_t contrib = k_f32x4_sub(k_f32x4_splat(1.0f), k_f32x4_div(root, k_f32x4_splat(6.0f)));
    return k_f32x4_mul(k_v128_and(contrib, mask), k_f32x4_splat(scale));
}

static inline float bury_eval_scalar(float dx, float dy, float dz, float scale) {
    float distSq = dx * dx + dy * dy + dz * dz;
    if (distSq >= 36.0f) return 0.0f;
    float root = k_f32x4_lane0(k_f32x4_sqrt(k_f32x4_splat(distSq)));
    return (1.0f - root / 6.0f) * scale;
}

static inline float beard_eval_scalar(int32_t dx, int32_t dy, int32_t dz, int32_t yToGround, const float *beardKernel, float scale) {
    int32_t xi = dx + 12;
    int32_t yi = dy + 12;
    int32_t zi = dz + 12;
    if ((uint32_t)xi >= 24u || (uint32_t)yi >= 24u || (uint32_t)zi >= 24u) return 0.0f;
    float dyOff = (float)yToGround + 0.5f;
    float distSq = (float)dx * (float)dx + dyOff * dyOff + (float)dz * (float)dz;
    float value = -dyOff * mc_fast_inv_sqrt_scalar(distSq / 2.0f) / 2.0f;
    return (value * beardKernel[zi * 576 + xi * 24 + yi]) * scale;
}

KERNEL_EXPORT(simd_beardifier_volume)
void simd_beardifier_volume(
    const float *rigids, int rigidCount,
    const float *junctions, int junctionCount,
    const float *beardKernel,
    int minX, int minY, int minZ,
    int nx, int ny, int nz,
    float *outDensity
) {
    if (nx <= 0 || ny <= 0 || nz <= 0) return;

    /* Zero output buffer using SIMD stores (avoids compiler memset idiom call) */
    int total = nx * ny * nz;
    k_v128_t v_zero = k_f32x4_splat(0.0f);
    int idx = 0;
    for (; idx + 4 <= total; idx += 4) {
        k_v128_store(outDensity + idx, v_zero);
    }
    for (; idx < total; idx++) {
        outDensity[idx] = 0.0f;
    }

    if (rigidCount <= 0 && junctionCount <= 0) return;

    const k_v128_t v_step0123 = k_i32x4_make(0, 1, 2, 3);
    const k_v128_t v_izero = k_i32x4_splat(0);
    const k_v128_t v_half = k_f32x4_splat(0.5f);

    /* Accumulate rigids in exact Beardifier.java order */
    for (int r = 0; r < rigidCount; r++) {
        const float *rp = rigids + r * 8;
        int32_t bMinX = (int32_t)rp[0];
        int32_t bMinY = (int32_t)rp[1];
        int32_t bMinZ = (int32_t)rp[2];
        int32_t bMaxX = (int32_t)rp[3];
        int32_t bMaxY = (int32_t)rp[4];
        int32_t bMaxZ = (int32_t)rp[5];
        int32_t groundDelta = (int32_t)rp[6];
        int32_t adj = (int32_t)rp[7];

        if (adj <= 0 || adj > 4) continue; /* 0 = NONE */
        int32_t groundY = bMinY + groundDelta;

        /* Horizontal bounding reach for O(1) column culling */
        int32_t horizReach = (adj == 1) ? 5 : 11; /* BURY: distSq<36 -> dx<=5; BEARD/ENCAPSULATE: <=11 */
        int zStart = (bMinZ - horizReach) - minZ; if (zStart < 0) zStart = 0;
        int zEnd   = (bMaxZ + horizReach) - minZ; if (zEnd >= nz) zEnd = nz - 1;
        int xStart = (bMinX - horizReach) - minX; if (xStart < 0) xStart = 0;
        int xEnd   = (bMaxX + horizReach) - minX; if (xEnd >= nx) xEnd = nx - 1;

        for (int iz = zStart; iz <= zEnd; iz++) {
            int32_t bz = minZ + iz;
            int32_t dz = bMinZ - bz;
            if (bz - bMaxZ > dz) dz = bz - bMaxZ;
            if (dz < 0) dz = 0;

            for (int ix = xStart; ix <= xEnd; ix++) {
                int32_t bx = minX + ix;
                int32_t dx = bMinX - bx;
                if (bx - bMaxX > dx) dx = bx - bMaxX;
                if (dx < 0) dx = 0;

                float *col = outDensity + (iz * nx + ix) * ny;

                if (adj == 1) {
                    /* BURY: getBuryContribution(dx, (blockY - groundY) / 2.0f, dz) */
                    float dx_f = (float)dx;
                    float dz_f = (float)dz;
                    if (dx_f * dx_f + dz_f * dz_f >= 36.0f) continue;

                    int yStart = (groundY - 11) - minY; if (yStart < 0) yStart = 0;
                    int yEnd   = (groundY + 11) - minY; if (yEnd >= ny) yEnd = ny - 1;
                    int iy = yStart;
                    for (; iy + 4 <= yEnd + 1; iy += 4) {
                        k_v128_t by = k_i32x4_add(k_i32x4_splat(minY + iy), v_step0123);
                        k_v128_t dy = k_f32x4_mul(k_f32x4_convert_i32x4(k_i32x4_sub(by, k_i32x4_splat(groundY))), v_half);
                        k_v128_t cur = k_v128_load(col + iy);
                        k_v128_store(col + iy, k_f32x4_add(cur, bury_eval_4(dx_f, dz_f, dy, 1.0f)));
                    }
                    for (; iy <= yEnd; iy++) {
                        int32_t by = minY + iy;
                        col[iy] += bury_eval_scalar(dx_f, (float)(by - groundY) * 0.5f, dz_f, 1.0f);
                    }
                } else if (adj == 4) {
                    /* ENCAPSULATE: getBuryContribution(dx/2, dy/2, dz/2) * 0.8f */
                    float dx_f = (float)dx * 0.5f;
                    float dz_f = (float)dz * 0.5f;
                    if (dx_f * dx_f + dz_f * dz_f >= 36.0f) continue;

                    int yStart = (bMinY - 11) - minY; if (yStart < 0) yStart = 0;
                    int yEnd   = (bMaxY + 11) - minY; if (yEnd >= ny) yEnd = ny - 1;
                    k_v128_t v_bMinY = k_i32x4_splat(bMinY);
                    k_v128_t v_bMaxY = k_i32x4_splat(bMaxY);
                    int iy = yStart;
                    for (; iy + 4 <= yEnd + 1; iy += 4) {
                        k_v128_t by = k_i32x4_add(k_i32x4_splat(minY + iy), v_step0123);
                        k_v128_t dy_i = k_i32x4_max(v_izero, k_i32x4_max(k_i32x4_sub(v_bMinY, by), k_i32x4_sub(by, v_bMaxY)));
                        k_v128_t dy = k_f32x4_mul(k_f32x4_convert_i32x4(dy_i), v_half);
                        k_v128_t cur = k_v128_load(col + iy);
                        k_v128_store(col + iy, k_f32x4_add(cur, bury_eval_4(dx_f, dz_f, dy, 0.8f)));
                    }
                    for (; iy <= yEnd; iy++) {
                        int32_t by = minY + iy;
                        int32_t dy = bMinY - by;
                        if (by - bMaxY > dy) dy = by - bMaxY;
                        if (dy < 0) dy = 0;
                        col[iy] += bury_eval_scalar(dx_f, (float)dy * 0.5f, dz_f, 0.8f);
                    }
                } else if (adj == 2) {
                    /* BEARD_THIN: dy = blockY - groundY; kernel slice is contiguous in y! */
                    int32_t xi = dx + 12;
                    int32_t zi = dz + 12;
                    if ((uint32_t)xi >= 24u || (uint32_t)zi >= 24u) continue;
                    const float *kSlice = beardKernel + zi * 576 + xi * 24;

                    int yStart = (groundY - 12) - minY; if (yStart < 0) yStart = 0;
                    int yEnd   = (groundY + 11) - minY; if (yEnd >= ny) yEnd = ny - 1;
                    int iy = yStart;
                    for (; iy + 4 <= yEnd + 1; iy += 4) {
                        int32_t dy0 = (minY + iy) - groundY;
                        int32_t yi0 = dy0 + 12;
                        k_v128_t kvals = k_v128_load(kSlice + yi0);
                        k_v128_t dyVec = k_i32x4_add(k_i32x4_splat(dy0), v_step0123);
                        k_v128_t cur = k_v128_load(col + iy);
                        k_v128_store(col + iy, k_f32x4_add(cur, beard_eval_4((float)dx, (float)dz, dyVec, kvals, 0.8f)));
                    }
                    for (; iy <= yEnd; iy++) {
                        int32_t dy = (minY + iy) - groundY;
                        col[iy] += beard_eval_scalar(dx, dy, dz, dy, beardKernel, 0.8f);
                    }
                } else {
                    /* adj == 3: BEARD_BOX: dy = max(0, max(groundY - blockY, blockY - maxY)) */
                    int32_t xi = dx + 12;
                    int32_t zi = dz + 12;
                    if ((uint32_t)xi >= 24u || (uint32_t)zi >= 24u) continue;
                    const float *kSlice = beardKernel + zi * 576 + xi * 24;

                    int32_t lowY  = (groundY < bMaxY) ? groundY : bMaxY;
                    int32_t highY = (groundY > bMaxY) ? groundY : bMaxY;
                    int yStart = (lowY - 12) - minY;  if (yStart < 0) yStart = 0;
                    int yEnd   = (highY + 11) - minY; if (yEnd >= ny) yEnd = ny - 1;
                    k_v128_t v_groundY = k_i32x4_splat(groundY);
                    k_v128_t v_bMaxY   = k_i32x4_splat(bMaxY);

                    int iy = yStart;
                    for (; iy + 4 <= yEnd + 1; iy += 4) {
                        k_v128_t by = k_i32x4_add(k_i32x4_splat(minY + iy), v_step0123);
                        k_v128_t dyToGround = k_i32x4_sub(by, v_groundY);
                        k_v128_t dyBox = k_i32x4_max(v_izero, k_i32x4_max(k_i32x4_sub(v_groundY, by), k_i32x4_sub(by, v_bMaxY)));
                        int32_t yi0 = k_i32x4_lane0(dyBox) + 12;
                        int32_t yi1 = k_i32x4_lane1(dyBox) + 12;
                        int32_t yi2 = k_i32x4_lane2(dyBox) + 12;
                        int32_t yi3 = k_i32x4_lane3(dyBox) + 12;
                        float k0 = ((uint32_t)yi0 < 24u) ? kSlice[yi0] : 0.0f;
                        float k1 = ((uint32_t)yi1 < 24u) ? kSlice[yi1] : 0.0f;
                        float k2 = ((uint32_t)yi2 < 24u) ? kSlice[yi2] : 0.0f;
                        float k3 = ((uint32_t)yi3 < 24u) ? kSlice[yi3] : 0.0f;
                        k_v128_t kvals = k_f32x4_make(k0, k1, k2, k3);
                        k_v128_t cur = k_v128_load(col + iy);
                        k_v128_store(col + iy, k_f32x4_add(cur, beard_eval_4((float)dx, (float)dz, dyToGround, kvals, 0.8f)));
                    }
                    for (; iy <= yEnd; iy++) {
                        int32_t by = minY + iy;
                        int32_t dyToGround = by - groundY;
                        int32_t dyBox = groundY - by;
                        if (by - bMaxY > dyBox) dyBox = by - bMaxY;
                        if (dyBox < 0) dyBox = 0;
                        col[iy] += beard_eval_scalar(dx, dyBox, dz, dyToGround, beardKernel, 0.8f);
                    }
                }
            }
        }
    }

    /* Accumulate JigsawJunction contributions (scale = 0.4f) */
    for (int j = 0; j < junctionCount; j++) {
        const float *jp = junctions + j * 3;
        int32_t jx = (int32_t)jp[0];
        int32_t jy = (int32_t)jp[1];
        int32_t jz = (int32_t)jp[2];

        int zStart = (jz - 12) - minZ; if (zStart < 0) zStart = 0;
        int zEnd   = (jz + 11) - minZ; if (zEnd >= nz) zEnd = nz - 1;
        int xStart = (jx - 12) - minX; if (xStart < 0) xStart = 0;
        int xEnd   = (jx + 11) - minX; if (xEnd >= nx) xEnd = nx - 1;
        int yStart = (jy - 12) - minY; if (yStart < 0) yStart = 0;
        int yEnd   = (jy + 11) - minY; if (yEnd >= ny) yEnd = ny - 1;

        for (int iz = zStart; iz <= zEnd; iz++) {
            int32_t dz = (minZ + iz) - jz;
            int32_t zi = dz + 12;
            for (int ix = xStart; ix <= xEnd; ix++) {
                int32_t dx = (minX + ix) - jx;
                int32_t xi = dx + 12;
                const float *kSlice = beardKernel + zi * 576 + xi * 24;
                float *col = outDensity + (iz * nx + ix) * ny;

                int iy = yStart;
                for (; iy + 4 <= yEnd + 1; iy += 4) {
                    int32_t dy0 = (minY + iy) - jy;
                    int32_t yi0 = dy0 + 12;
                    k_v128_t kvals = k_v128_load(kSlice + yi0);
                    k_v128_t dyVec = k_i32x4_add(k_i32x4_splat(dy0), v_step0123);
                    k_v128_t cur = k_v128_load(col + iy);
                    k_v128_store(col + iy, k_f32x4_add(cur, beard_eval_4((float)dx, (float)dz, dyVec, kvals, 0.4f)));
                }
                for (; iy <= yEnd; iy++) {
                    int32_t dy = (minY + iy) - jy;
                    col[iy] += beard_eval_scalar(dx, dy, dz, dy, beardKernel, 0.4f);
                }
            }
        }
    }
}


/* ============================================================================
 * KERNEL 4: simd_biome_fiddle_batch
 * Exact Minecraft BiomeManager.computeBiome 8-corner LCG + Voronoi argmin.
 *
 * Uses Minecraft's exact LinearCongruentialGenerator.next(rval, c):
 *   rval = rval * (rval * 6364136223846793005L + 1442695040888963407L) + c
 * Vectorized in 4 x (i64x2 + f64x2) pairs across the 8 corners (0,1), (2,3),
 * (4,5), (6,7) with exact smallest-index tie-breaking!
 * ============================================================================ */

static inline uint64_t mc_lcg_next_u64(uint64_t rval, int64_t c) {
    rval *= rval * 6364136223846793005ULL + 1442695040888963407ULL;
    return rval + (uint64_t)c;
}

static inline k_v128_t mc_lcg_next_i64x2(k_v128_t rval, k_v128_t c) {
    k_v128_t mult = k_i64x2_splat(6364136223846793005LL);
    k_v128_t inc  = k_i64x2_splat(1442695040888963407LL);
    k_v128_t mixed = k_i64x2_mul(rval, k_i64x2_add(k_i64x2_mul(rval, mult), inc));
    return k_i64x2_add(mixed, c);
}

static inline k_v128_t mc_fiddle_pair_f64x2(k_v128_t rval) {
    /* floorMod(rval >> 24, 1024) == (rval >> 24) & 1023 for all signed 64-bit rval */
    k_v128_t shifted = k_u64x2_shr(rval, 24);
    int32_t m0 = (int32_t)((uint64_t)k_i64x2_lane0(shifted) & 1023ULL);
    int32_t m1 = (int32_t)((uint64_t)k_i64x2_lane1(shifted) & 1023ULL);
    k_v128_t unif = k_f64x2_mul(k_f64x2_convert_i32_pair(m0, m1), k_f64x2_splat(1.0 / 1024.0));
    return k_f64x2_mul(k_f64x2_sub(unif, k_f64x2_splat(0.5)), k_f64x2_splat(0.9));
}

static inline k_v128_t biome_corner_pair_dist2(
    uint64_t r_xy,
    k_v128_t v_seed,
    k_v128_t v_cx,
    k_v128_t v_cy,
    k_v128_t v_cz_pair,
    k_v128_t v_dx,
    k_v128_t v_dy,
    k_v128_t v_dz_pair
) {
    k_v128_t r = k_i64x2_splat((int64_t)r_xy);
    r = mc_lcg_next_i64x2(r, v_cz_pair);
    r = mc_lcg_next_i64x2(r, v_cx);
    r = mc_lcg_next_i64x2(r, v_cy);
    r = mc_lcg_next_i64x2(r, v_cz_pair);
    k_v128_t fidX = mc_fiddle_pair_f64x2(r);
    r = mc_lcg_next_i64x2(r, v_seed);
    k_v128_t fidY = mc_fiddle_pair_f64x2(r);
    r = mc_lcg_next_i64x2(r, v_seed);
    k_v128_t fidZ = mc_fiddle_pair_f64x2(r);

    k_v128_t sx = k_f64x2_add(v_dx, fidX);
    k_v128_t sy = k_f64x2_add(v_dy, fidY);
    k_v128_t sz = k_f64x2_add(v_dz_pair, fidZ);
    /* Exact BiomeManager.java line 143 order: square(dz) + square(dy) + square(dx) */
    return k_f64x2_add(k_f64x2_add(k_f64x2_mul(sz, sz), k_f64x2_mul(sy, sy)), k_f64x2_mul(sx, sx));
}

KERNEL_EXPORT(simd_biome_fiddle_batch)
void simd_biome_fiddle_batch(
    int64_t seed,
    const int32_t *coordsXyz,
    int count,
    int32_t *outQuartXyz
) {
    if (count <= 0) return;

    const k_v128_t v_seed = k_i64x2_splat(seed);
    const k_v128_t v_idx01 = k_i64x2_make(0, 1);
    const k_v128_t v_idx23 = k_i64x2_make(2, 3);
    const k_v128_t v_idx45 = k_i64x2_make(4, 5);
    const k_v128_t v_idx67 = k_i64x2_make(6, 7);

    for (int i = 0; i < count; i++) {
        const int32_t *cp = coordsXyz + i * 3;
        int32_t absX = cp[0] - 2;
        int32_t absY = cp[1] - 2;
        int32_t absZ = cp[2] - 2;

        int32_t parentX = absX >> 2;
        int32_t parentY = absY >> 2;
        int32_t parentZ = absZ >> 2;

        double fractX = (double)(absX & 3) * 0.25;
        double fractY = (double)(absY & 3) * 0.25;
        double fractZ = (double)(absZ & 3) * 0.25;

        int64_t cx0 = (int64_t)parentX;
        int64_t cx1 = (int64_t)(parentX + 1);
        int64_t cy0 = (int64_t)parentY;
        int64_t cy1 = (int64_t)(parentY + 1);

        /* Precompute shared x and (x,y) LCG prefixes for the 4 corner pairs */
        uint64_t rx0 = mc_lcg_next_u64((uint64_t)seed, cx0);
        uint64_t rx1 = mc_lcg_next_u64((uint64_t)seed, cx1);
        uint64_t r00 = mc_lcg_next_u64(rx0, cy0);
        uint64_t r01 = mc_lcg_next_u64(rx0, cy1);
        uint64_t r10 = mc_lcg_next_u64(rx1, cy0);
        uint64_t r11 = mc_lcg_next_u64(rx1, cy1);

        k_v128_t v_cx0 = k_i64x2_splat(cx0);
        k_v128_t v_cx1 = k_i64x2_splat(cx1);
        k_v128_t v_cy0 = k_i64x2_splat(cy0);
        k_v128_t v_cy1 = k_i64x2_splat(cy1);
        k_v128_t v_cz  = k_i64x2_make((int64_t)parentZ, (int64_t)(parentZ + 1));

        k_v128_t v_dx0 = k_f64x2_splat(fractX);
        k_v128_t v_dx1 = k_f64x2_splat(fractX - 1.0);
        k_v128_t v_dy0 = k_f64x2_splat(fractY);
        k_v128_t v_dy1 = k_f64x2_splat(fractY - 1.0);
        k_v128_t v_dz  = k_f64x2_make(fractZ, fractZ - 1.0);

        /* 4 SIMD f64x2 pairs covering all 8 corners */
        k_v128_t d01 = biome_corner_pair_dist2(r00, v_seed, v_cx0, v_cy0, v_cz, v_dx0, v_dy0, v_dz);
        k_v128_t d23 = biome_corner_pair_dist2(r01, v_seed, v_cx0, v_cy1, v_cz, v_dx0, v_dy1, v_dz);
        k_v128_t d45 = biome_corner_pair_dist2(r10, v_seed, v_cx1, v_cy0, v_cz, v_dx1, v_dy0, v_dz);
        k_v128_t d67 = biome_corner_pair_dist2(r11, v_seed, v_cx1, v_cy1, v_cz, v_dx1, v_dy1, v_dz);

        /* Vectorized argmin with exact smallest-index tie-breaking */
        k_v128_t mA = k_f64x2_lt(d23, d01);
        k_v128_t vA = k_v128_bitselect(d23, d01, mA);
        k_v128_t iA = k_v128_bitselect(v_idx23, v_idx01, mA);

        k_v128_t mB = k_f64x2_lt(d67, d45);
        k_v128_t vB = k_v128_bitselect(d67, d45, mB);
        k_v128_t iB = k_v128_bitselect(v_idx67, v_idx45, mB);

        k_v128_t mC = k_f64x2_lt(vB, vA);
        k_v128_t vMin = k_v128_bitselect(vB, vA, mC);
        k_v128_t iMin = k_v128_bitselect(iB, iA, mC);

        double val0 = k_f64x2_lane0(vMin);
        double val1 = k_f64x2_lane1(vMin);
        int32_t idx0 = (int32_t)k_i64x2_lane0(iMin);
        int32_t idx1 = (int32_t)k_i64x2_lane1(iMin);

        int32_t minI = (val1 < val0 || (val1 == val0 && idx1 < idx0)) ? idx1 : idx0;

        int32_t *op = outQuartXyz + i * 3;
        op[0] = ((minI & 4) == 0) ? parentX : (parentX + 1);
        op[1] = ((minI & 2) == 0) ? parentY : (parentY + 1);
        op[2] = ((minI & 1) == 0) ? parentZ : (parentZ + 1);
    }
}


/* ============================================================================
 * KERNEL 5: simd_cull_aabb_frustum_fog
 * Tests 4 world-space AABBs simultaneously in f32x4 against:
 *   1) All 6 frustum planes (planes24[p*4 + 0..3] = {nx, ny, nz, d},
 *      camera-relative p-vertex test `nx*px + ny*py + nz*pz + d >= 0.0f`), AND
 *   2) Spherical fog (`sphRadSq > 0`: `dx^2 + dy^2 + dz^2 <= sphRadSq`) AND
 *      Cylindrical fog (`cylRadSq > 0`: `max(dx^2 + dz^2, dy^2) <= cylRadSq`),
 *      where `dx = max(0, max(minX - camX, camX - maxX))` etc.
 * Writes packed 1-bit visibility masks into `outVisibleMask[i >> 5] |= (vis << (i & 31))`.
 * ============================================================================ */

typedef struct {
    k_v128_t nx[6], ny[6], nz[6], d[6];
    uint8_t negX[6], negY[6], negZ[6];
    k_v128_t camX, camY, camZ;
    k_v128_t sphRadSq, cylRadSq;
    int hasSph, hasCyl;
} CullCtx;

static inline __attribute__((always_inline)) int32_t cull_4_aabbs(
    const CullCtx *ctx,
    k_v128_t v_minX, k_v128_t v_minY, k_v128_t v_minZ,
    k_v128_t v_maxX, k_v128_t v_maxY, k_v128_t v_maxZ
) {
    k_v128_t x1 = k_f32x4_sub(v_minX, ctx->camX);
    k_v128_t y1 = k_f32x4_sub(v_minY, ctx->camY);
    k_v128_t z1 = k_f32x4_sub(v_minZ, ctx->camZ);
    k_v128_t x2 = k_f32x4_sub(v_maxX, ctx->camX);
    k_v128_t y2 = k_f32x4_sub(v_maxY, ctx->camY);
    k_v128_t z2 = k_f32x4_sub(v_maxZ, ctx->camZ);

    const k_v128_t v_zero = k_f32x4_splat(0.0f);
    k_v128_t vis = k_i32x4_splat(-1);

    /* 6 hoisted frustum planes: precomputed sign selects p-vertex across all 4 AABBs */
    for (int p = 0; p < 6; p++) {
        k_v128_t px = ctx->negX[p] ? x1 : x2;
        k_v128_t py = ctx->negY[p] ? y1 : y2;
        k_v128_t pz = ctx->negZ[p] ? z1 : z2;

        k_v128_t dot = k_f32x4_add(
            k_f32x4_add(k_f32x4_mul(ctx->nx[p], px), k_f32x4_mul(ctx->ny[p], py)),
            k_f32x4_add(k_f32x4_mul(ctx->nz[p], pz), ctx->d[p])
        );
        vis = k_v128_and(vis, k_f32x4_ge(dot, v_zero));
    }

    /* Skip fog math entirely when all 4 AABBs are frustum-culled */
    if ((ctx->hasSph || ctx->hasCyl) && k_v128_any_true(vis)) {
        k_v128_t dx = k_f32x4_max(v_zero, k_f32x4_max(x1, k_f32x4_neg(x2)));
        k_v128_t dy = k_f32x4_max(v_zero, k_f32x4_max(y1, k_f32x4_neg(y2)));
        k_v128_t dz = k_f32x4_max(v_zero, k_f32x4_max(z1, k_f32x4_neg(z2)));
        k_v128_t horizSq = k_f32x4_add(k_f32x4_mul(dx, dx), k_f32x4_mul(dz, dz));
        k_v128_t dySq    = k_f32x4_mul(dy, dy);

        if (ctx->hasSph) {
            k_v128_t distSq = k_f32x4_add(horizSq, dySq);
            vis = k_v128_and(vis, k_f32x4_le(distSq, ctx->sphRadSq));
        }
        if (ctx->hasCyl) {
            k_v128_t cylSq = k_f32x4_max(horizSq, dySq);
            vis = k_v128_and(vis, k_f32x4_le(cylSq, ctx->cylRadSq));
        }
    }

    return k_i32x4_bitmask(vis);
}

KERNEL_EXPORT(simd_cull_aabb_frustum_fog)
void simd_cull_aabb_frustum_fog(
    const float *planes24,
    float camX, float camY, float camZ,
    float sphRadSq, float cylRadSq,
    const float *minX, const float *minY, const float *minZ,
    const float *maxX, const float *maxY, const float *maxZ,
    int count,
    uint32_t *outVisibleMask
) {
    if (count <= 0) return;

    CullCtx ctx;
    for (int p = 0; p < 6; p++) {
        float nx = planes24[p * 4 + 0];
        float ny = planes24[p * 4 + 1];
        float nz = planes24[p * 4 + 2];
        float d  = planes24[p * 4 + 3];
        ctx.nx[p] = k_f32x4_splat(nx);
        ctx.ny[p] = k_f32x4_splat(ny);
        ctx.nz[p] = k_f32x4_splat(nz);
        ctx.d[p]  = k_f32x4_splat(d);
        ctx.negX[p] = (nx < 0.0f) ? 1u : 0u;
        ctx.negY[p] = (ny < 0.0f) ? 1u : 0u;
        ctx.negZ[p] = (nz < 0.0f) ? 1u : 0u;
    }
    ctx.camX = k_f32x4_splat(camX);
    ctx.camY = k_f32x4_splat(camY);
    ctx.camZ = k_f32x4_splat(camZ);
    ctx.sphRadSq = k_f32x4_splat(sphRadSq);
    ctx.cylRadSq = k_f32x4_splat(cylRadSq);
    ctx.hasSph = (sphRadSq > 0.0f) ? 1 : 0;
    ctx.hasCyl = (cylRadSq > 0.0f) ? 1 : 0;

    int wordCount = (count + 31) >> 5;
    for (int w = 0; w < wordCount; w++) {
        int base = w << 5;
        int rem = count - base;
        if (rem > 32) rem = 32;

        uint32_t maskWord = 0u;
        int off = 0;
        for (; off + 4 <= rem; off += 4) {
            int i = base + off;
            int32_t m4 = cull_4_aabbs(
                &ctx,
                k_v128_load(minX + i), k_v128_load(minY + i), k_v128_load(minZ + i),
                k_v128_load(maxX + i), k_v128_load(maxY + i), k_v128_load(maxZ + i)
            );
            maskWord |= ((uint32_t)m4) << (uint32_t)off;
        }
        if (off < rem) {
            int tail = rem - off;
            int i0 = base + off;
            int i1 = (tail > 1) ? (i0 + 1) : i0;
            int i2 = (tail > 2) ? (i0 + 2) : i0;
            int32_t m4 = cull_4_aabbs(
                &ctx,
                k_f32x4_make(minX[i0], minX[i1], minX[i2], minX[i0]),
                k_f32x4_make(minY[i0], minY[i1], minY[i2], minY[i0]),
                k_f32x4_make(minZ[i0], minZ[i1], minZ[i2], minZ[i0]),
                k_f32x4_make(maxX[i0], maxX[i1], maxX[i2], maxX[i0]),
                k_f32x4_make(maxY[i0], maxY[i1], maxY[i2], maxY[i0]),
                k_f32x4_make(maxZ[i0], maxZ[i1], maxZ[i2], maxZ[i0])
            );
            uint32_t validBits = (1u << (uint32_t)tail) - 1u;
            maskWord |= ((uint32_t)m4 & validBits) << (uint32_t)off;
        }
        outVisibleMask[w] = maskWord;
    }
}


/* ============================================================================
 * KERNEL 6: simd_sort_translucent_quads
 * Minecraft DefaultVertexFormat.BLOCK = 28 bytes/vertex (7 floats/vertex),
 * 112 bytes/quad (28 floats/quad).
 *   - Centroid matches MeshData.decodeQuadCentroids:
 *       midpoint of vertex 0 (floats +0..+2) and vertex 2 (floats +14..+16).
 *   - Vectorized 4-wide f32x4 centroid + distSq computation into scratchDist
 *     (scratchDist is preserved unmodified for caller parity).
 *   - Iterative Median-of-3 Introsort (insertion sort for <=24, heapsort depth
 *     fallback) with zero-NaN fast path matching Java's stable descending
 *     `IntArrays.mergeSort(..., Floats.compare(keys[o2], keys[o1]))`.
 *   - Emits 6 triangle indices per quad when `outIndices != NULL`.
 * ============================================================================ */

/* Strict total order matching descending Floats.compare(dist[a], dist[b]) with
 * stable tie-breaking (smaller original quad index comes first).
 * Returns non-zero iff quad `a` should appear BEFORE quad `b` in sorted output. */
static inline int quad_comes_before_nan(const float *dist, uint32_t a, uint32_t b) {
    float da = dist[a];
    float db = dist[b];
    int na = (da != da);
    int nb = (db != db);
    if (na != nb) return na;          /* NaN sorts before finite (Floats.compare) */
    if (!na && da != db) return da > db;
    return a < b;                     /* exact stable tie-break */
}

static inline int quad_comes_before_fast(const float *dist, uint32_t a, uint32_t b) {
    float da = dist[a];
    float db = dist[b];
    return (da > db) || (da == db && a < b);
}

static inline __attribute__((always_inline)) void quad_sift_down_nan(const float *dist, uint32_t *order, int start, int end) {
    int root = start;
    uint32_t val = order[root];
    for (;;) {
        int child = (root << 1) + 1;
        if (child >= end) break;
        if (child + 1 < end && quad_comes_before_nan(dist, order[child], order[child + 1])) {
            child++;
        }
        if (quad_comes_before_nan(dist, val, order[child])) {
            order[root] = order[child];
            root = child;
        } else {
            break;
        }
    }
    order[root] = val;
}

static inline __attribute__((always_inline)) void quad_sift_down_fast(const float *dist, uint32_t *order, int start, int end) {
    int root = start;
    uint32_t val = order[root];
    float dv = dist[val];
    for (;;) {
        int child = (root << 1) + 1;
        if (child >= end) break;
        uint32_t c0 = order[child];
        float d0 = dist[c0];
        if (child + 1 < end) {
            uint32_t c1 = order[child + 1];
            float d1 = dist[c1];
            if (d0 > d1 || (d0 == d1 && c0 < c1)) {
                child++;
                c0 = c1;
                d0 = d1;
            }
        }
        if (dv > d0 || (dv == d0 && val < c0)) {
            order[root] = c0;
            root = child;
        } else {
            break;
        }
    }
    order[root] = val;
}

/* Zero-stack, zero-call median-of-3 quicksort using bit 31 of deferred right-partition
 * endpoints in `order` (valid since 0 <= order[i] < n <= INT32_MAX), with O(N log N)
 * work-budget heapsort fallback and a single linear O(N) final insertion-sort pass. */
static inline __attribute__((always_inline)) void quad_introsort_fast(const float *dist, uint32_t *order, int n) {
    if (n > 24) {
        int lo = 0;
        int hi = n - 1;
        int work = 0;
        int maxWork = n * (3 * (31 - __builtin_clz((uint32_t)n)));

        for (;;) {
            while (hi - lo > 24) {
                work += (hi - lo);
                if (work > maxWork) {
                    for (int k = hi + 1; k < n; k++) order[k] &= 0x7FFFFFFFu;
                    int subLen = n - lo;
                    uint32_t *sub = order + lo;
                    for (int s = (subLen >> 1) - 1; s >= 0; s--) {
                        quad_sift_down_fast(dist, sub, s, subLen);
                    }
                    for (int e = subLen - 1; e > 0; e--) {
                        uint32_t tmp = sub[0];
                        sub[0] = sub[e];
                        sub[e] = tmp;
                        quad_sift_down_fast(dist, sub, 0, e);
                    }
                    goto done_partition_fast;
                }

                int mid = lo + ((hi - lo) >> 1);
                if (quad_comes_before_fast(dist, order[mid], order[lo])) {
                    uint32_t t = order[lo]; order[lo] = order[mid]; order[mid] = t;
                }
                if (quad_comes_before_fast(dist, order[hi], order[lo])) {
                    uint32_t t = order[lo]; order[lo] = order[hi]; order[hi] = t;
                }
                if (quad_comes_before_fast(dist, order[hi], order[mid])) {
                    uint32_t t = order[mid]; order[mid] = order[hi]; order[hi] = t;
                }

                uint32_t pIdx = order[mid];
                float pDist = dist[pIdx];
                int i = lo;
                int j = hi;
                for (;;) {
                    for (;;) {
                        i++;
                        uint32_t a = order[i];
                        float da = dist[a];
                        if (!(da > pDist || (da == pDist && a < pIdx))) break;
                    }
                    for (;;) {
                        j--;
                        uint32_t b = order[j];
                        float db = dist[b];
                        if (!(pDist > db || (pDist == db && pIdx < b))) break;
                    }
                    if (i >= j) break;
                    uint32_t tmp = order[i];
                    order[i] = order[j];
                    order[j] = tmp;
                }

                /* Defer right partition [j+1 .. hi] by marking its right endpoint bit 31 */
                order[hi] |= 0x80000000u;
                hi = j;
            }

            lo = hi + 1;
            if (lo >= n) break;
            hi = lo;
            while ((order[hi] & 0x80000000u) == 0u) hi++;
            order[hi] &= 0x7FFFFFFFu;
        }
    done_partition_fast:;
    }

    /* Final insertion sort pass finishes all <=24 partitions in O(N) */
    for (int i = 1; i < n; i++) {
        uint32_t key = order[i];
        float dk = dist[key];
        int j = i - 1;
        while (j >= 0) {
            uint32_t prev = order[j];
            float dp = dist[prev];
            if (dk > dp || (dk == dp && key < prev)) {
                order[j + 1] = prev;
                j--;
            } else {
                break;
            }
        }
        order[j + 1] = key;
    }
}

static inline __attribute__((always_inline)) void quad_introsort_nan(const float *dist, uint32_t *order, int n) {
    if (n > 24) {
        int lo = 0;
        int hi = n - 1;
        int work = 0;
        int maxWork = n * (3 * (31 - __builtin_clz((uint32_t)n)));

        for (;;) {
            while (hi - lo > 24) {
                work += (hi - lo);
                if (work > maxWork) {
                    for (int k = hi + 1; k < n; k++) order[k] &= 0x7FFFFFFFu;
                    int subLen = n - lo;
                    uint32_t *sub = order + lo;
                    for (int s = (subLen >> 1) - 1; s >= 0; s--) {
                        quad_sift_down_nan(dist, sub, s, subLen);
                    }
                    for (int e = subLen - 1; e > 0; e--) {
                        uint32_t tmp = sub[0];
                        sub[0] = sub[e];
                        sub[e] = tmp;
                        quad_sift_down_nan(dist, sub, 0, e);
                    }
                    goto done_partition_nan;
                }

                int mid = lo + ((hi - lo) >> 1);
                if (quad_comes_before_nan(dist, order[mid], order[lo])) {
                    uint32_t t = order[lo]; order[lo] = order[mid]; order[mid] = t;
                }
                if (quad_comes_before_nan(dist, order[hi], order[lo])) {
                    uint32_t t = order[lo]; order[lo] = order[hi]; order[hi] = t;
                }
                if (quad_comes_before_nan(dist, order[hi], order[mid])) {
                    uint32_t t = order[mid]; order[mid] = order[hi]; order[hi] = t;
                }

                uint32_t pIdx = order[mid];
                int i = lo;
                int j = hi;
                for (;;) {
                    do { i++; } while (quad_comes_before_nan(dist, order[i], pIdx));
                    do { j--; } while (quad_comes_before_nan(dist, pIdx, order[j]));
                    if (i >= j) break;
                    uint32_t tmp = order[i];
                    order[i] = order[j];
                    order[j] = tmp;
                }

                order[hi] |= 0x80000000u;
                hi = j;
            }

            lo = hi + 1;
            if (lo >= n) break;
            hi = lo;
            while ((order[hi] & 0x80000000u) == 0u) hi++;
            order[hi] &= 0x7FFFFFFFu;
        }
    done_partition_nan:;
    }

    for (int i = 1; i < n; i++) {
        uint32_t key = order[i];
        int j = i - 1;
        while (j >= 0 && quad_comes_before_nan(dist, key, order[j])) {
            order[j + 1] = order[j];
            j--;
        }
        order[j + 1] = key;
    }
}

KERNEL_EXPORT(simd_sort_translucent_quads)
void simd_sort_translucent_quads(
    const float *verts28B,
    int quadCount,
    float camX, float camY, float camZ,
    float *scratchDist,
    uint32_t *scratchOrder,
    uint32_t *outIndices
) {
    if (quadCount <= 0) return;

    const k_v128_t v_half = k_f32x4_splat(0.5f);
    const k_v128_t v_camX = k_f32x4_splat(camX);
    const k_v128_t v_camY = k_f32x4_splat(camY);
    const k_v128_t v_camZ = k_f32x4_splat(camZ);
    const k_v128_t v_0123 = k_i32x4_make(0, 1, 2, 3);
    k_v128_t v_nan_acc = k_i32x4_splat(0);
    int hasNaN = 0;

    /* Phase 1: 4-wide f32x4 centroid squared distances + initial order [0..N-1] */
    int q = 0;
    for (; q + 4 <= quadCount; q += 4) {
        const float *p0 = verts28B + (q + 0) * 28;
        const float *p1 = verts28B + (q + 1) * 28;
        const float *p2 = verts28B + (q + 2) * 28;
        const float *p3 = verts28B + (q + 3) * 28;

        k_v128_t x0 = k_f32x4_make(p0[0],  p1[0],  p2[0],  p3[0]);
        k_v128_t y0 = k_f32x4_make(p0[1],  p1[1],  p2[1],  p3[1]);
        k_v128_t z0 = k_f32x4_make(p0[2],  p1[2],  p2[2],  p3[2]);
        k_v128_t x2 = k_f32x4_make(p0[14], p1[14], p2[14], p3[14]);
        k_v128_t y2 = k_f32x4_make(p0[15], p1[15], p2[15], p3[15]);
        k_v128_t z2 = k_f32x4_make(p0[16], p1[16], p2[16], p3[16]);

        k_v128_t dx = k_f32x4_sub(k_f32x4_mul(k_f32x4_add(x0, x2), v_half), v_camX);
        k_v128_t dy = k_f32x4_sub(k_f32x4_mul(k_f32x4_add(y0, y2), v_half), v_camY);
        k_v128_t dz = k_f32x4_sub(k_f32x4_mul(k_f32x4_add(z0, z2), v_half), v_camZ);

        k_v128_t distSq = k_f32x4_add(
            k_f32x4_add(k_f32x4_mul(dx, dx), k_f32x4_mul(dy, dy)),
            k_f32x4_mul(dz, dz)
        );
        v_nan_acc = k_v128_or(v_nan_acc, k_f32x4_ne(distSq, distSq));
        k_v128_store(scratchDist + q, distSq);
        k_v128_store(scratchOrder + q, k_i32x4_add(k_i32x4_splat(q), v_0123));
    }
    for (; q < quadCount; q++) {
        const float *p = verts28B + q * 28;
        float dx = (p[0] + p[14]) * 0.5f - camX;
        float dy = (p[1] + p[15]) * 0.5f - camY;
        float dz = (p[2] + p[16]) * 0.5f - camZ;
        float d = dx * dx + dy * dy + dz * dz;
        if (d != d) hasNaN = 1;
        scratchDist[q] = d;
        scratchOrder[q] = (uint32_t)q;
    }
    if (k_v128_any_true(v_nan_acc)) hasNaN = 1;

    /* Phase 2: In-place O(N log N) median-of-3 introsort back-to-front */
    if (!hasNaN) {
        quad_introsort_fast(scratchDist, scratchOrder, quadCount);
    } else {
        quad_introsort_nan(scratchDist, scratchOrder, quadCount);
    }

    /* Phase 3: Emit 6 sorted triangle indices per quad when requested */
    if (outIndices != NULL) {
        for (int i = 0; i < quadCount; i++) {
            uint32_t base = scratchOrder[i] << 2;
            uint32_t *dst = outIndices + i * 6;
            k_v128_store(dst, k_i32x4_make((int32_t)base, (int32_t)(base + 1u), (int32_t)(base + 2u), (int32_t)(base + 2u)));
            dst[4] = base + 3u;
            dst[5] = base;
        }
    }
}


/* ============================================================================
 * KERNEL 7: simd_mat4_mul_batch
 * Column-major f32x4 SIMD Matrix4f batch multiplication:
 *   out[i] = a[i] * b[i]  (16 floats per matrix; safe for in-place aliasing!)
 * ============================================================================ */

KERNEL_EXPORT(simd_mat4_mul_batch)
void simd_mat4_mul_batch(const float *a, const float *b, float *out, int count) {
    if (count <= 0) return;

    for (int i = 0; i < count; i++) {
        const float *pa = a + i * 16;
        const float *pb = b + i * 16;
        float *po = out + i * 16;

        k_v128_t a0 = k_v128_load(pa + 0);
        k_v128_t a1 = k_v128_load(pa + 4);
        k_v128_t a2 = k_v128_load(pa + 8);
        k_v128_t a3 = k_v128_load(pa + 12);

        k_v128_t b0 = k_v128_load(pb + 0);
        k_v128_t b1 = k_v128_load(pb + 4);
        k_v128_t b2 = k_v128_load(pb + 8);
        k_v128_t b3 = k_v128_load(pb + 12);

        k_v128_t c0 = k_f32x4_add(
            k_f32x4_add(
                k_f32x4_add(k_f32x4_mul(a0, k_f32x4_splat_lane0(b0)),
                            k_f32x4_mul(a1, k_f32x4_splat_lane1(b0))),
                k_f32x4_mul(a2, k_f32x4_splat_lane2(b0))),
            k_f32x4_mul(a3, k_f32x4_splat_lane3(b0))
        );
        k_v128_t c1 = k_f32x4_add(
            k_f32x4_add(
                k_f32x4_add(k_f32x4_mul(a0, k_f32x4_splat_lane0(b1)),
                            k_f32x4_mul(a1, k_f32x4_splat_lane1(b1))),
                k_f32x4_mul(a2, k_f32x4_splat_lane2(b1))),
            k_f32x4_mul(a3, k_f32x4_splat_lane3(b1))
        );
        k_v128_t c2 = k_f32x4_add(
            k_f32x4_add(
                k_f32x4_add(k_f32x4_mul(a0, k_f32x4_splat_lane0(b2)),
                            k_f32x4_mul(a1, k_f32x4_splat_lane1(b2))),
                k_f32x4_mul(a2, k_f32x4_splat_lane2(b2))),
            k_f32x4_mul(a3, k_f32x4_splat_lane3(b2))
        );
        k_v128_t c3 = k_f32x4_add(
            k_f32x4_add(
                k_f32x4_add(k_f32x4_mul(a0, k_f32x4_splat_lane0(b3)),
                            k_f32x4_mul(a1, k_f32x4_splat_lane1(b3))),
                k_f32x4_mul(a2, k_f32x4_splat_lane2(b3))),
            k_f32x4_mul(a3, k_f32x4_splat_lane3(b3))
        );

        k_v128_store(po + 0,  c0);
        k_v128_store(po + 4,  c1);
        k_v128_store(po + 8,  c2);
        k_v128_store(po + 12, c3);
    }
}


/* ============================================================================
 * KERNELS 8 & 9: simd_perlin_add_to_volume & simd_smeared_perlin_add_to_volume
 * Exact Minecraft 26.3 PerlinNoise.addToVolume & SmearedPerlinNoise.addToVolume
 * over a (z, x, y) DensityVolume grid.
 *
 * Output indexing matches Minecraft 26.3 DensityVolume:
 *   out[(iz * nx + ix) * ny + iy]
 *
 * Math parity guarantees:
 *   - Exact double precision for GradientNoise.wrap(block * scale) + offset,
 *     Mth.floor, relative = coord - floor, and SmearedPerlinNoise.computeFudgeY.
 *   - Exact IEEE-754 float32 (f32x4 WASM SIMD128) for smoothstep, gradDot
 *     `(gx*rx + gz*rz) + gy*ry`, Mth.lerp3, amplitude multiply, and accumulate.
 *   - Both 2D slice (ny == 1, 4-wide along contiguous X) and 3D volume
 *     (ny > 1, 4-wide along contiguous Y with cell-gradient caching) paths.
 * ============================================================================ */

#define MC_ROUND_OFF      33554432.0
#define MC_INV_ROUND_OFF  (1.0 / 33554432.0)
#define MC_HALF_ROUND_OFF 0x1.fffffffffffffp+23 /* exact Math.nextDown(16777216.0) */

static inline double mc_wrap_f64(double v) {
    if (v >= -MC_HALF_ROUND_OFF && v < MC_HALF_ROUND_OFF) {
        return v;
    }
    double q = v * MC_INV_ROUND_OFF + 0.5;
    double fl = k_f64x2_lane0(k_f64x2_floor(k_f64x2_splat(q)));
    return v - fl * MC_ROUND_OFF;
}

static inline int mc_need_wrap_range(int32_t minB, int32_t stepB, int32_t n, double scale) {
    int64_t endB = (int64_t)minB + (int64_t)(n - 1) * (int64_t)stepB;
    if (endB < (int64_t)INT32_MIN || endB > (int64_t)INT32_MAX) return 1;
    double v0 = (double)minB * scale;
    double v1 = (double)(int32_t)endB * scale;
    if (!(v0 >= -MC_HALF_ROUND_OFF && v0 < MC_HALF_ROUND_OFF)) return 1;
    if (!(v1 >= -MC_HALF_ROUND_OFF && v1 < MC_HALF_ROUND_OFF)) return 1;
    return 0;
}

static inline float mc_smoothstep_f32(float t) {
    return t * t * t * (t * (t * 6.0f - 15.0f) + 10.0f);
}

static inline k_v128_t mc_smoothstep_f32x4(k_v128_t t) {
    k_v128_t t2 = k_f32x4_mul(t, t);
    k_v128_t t3 = k_f32x4_mul(t2, t);
    k_v128_t poly = k_f32x4_add(
        k_f32x4_mul(t, k_f32x4_sub(k_f32x4_mul(t, k_f32x4_splat(6.0f)), k_f32x4_splat(15.0f))),
        k_f32x4_splat(10.0f)
    );
    return k_f32x4_mul(t3, poly);
}

static inline float mc_lerp_f32(float a, float p0, float p1) {
    return p0 + a * (p1 - p0);
}

static inline float mc_lerp3_f32(
    float ax, float ay, float az,
    float c000, float c100, float c010, float c110,
    float c001, float c101, float c011, float c111
) {
    float ly0 = mc_lerp_f32(ay, mc_lerp_f32(ax, c000, c100), mc_lerp_f32(ax, c010, c110));
    float ly1 = mc_lerp_f32(ay, mc_lerp_f32(ax, c001, c101), mc_lerp_f32(ax, c011, c111));
    return mc_lerp_f32(az, ly0, ly1);
}

static inline k_v128_t mc_lerp_f32x4(k_v128_t a, k_v128_t p0, k_v128_t p1) {
    return k_f32x4_add(p0, k_f32x4_mul(a, k_f32x4_sub(p1, p0)));
}

static inline k_v128_t mc_lerp3_f32x4(
    k_v128_t ax, k_v128_t ay, k_v128_t az,
    k_v128_t c000, k_v128_t c100, k_v128_t c010, k_v128_t c110,
    k_v128_t c001, k_v128_t c101, k_v128_t c011, k_v128_t c111
) {
    k_v128_t ly0 = mc_lerp_f32x4(ay, mc_lerp_f32x4(ax, c000, c100), mc_lerp_f32x4(ax, c010, c110));
    k_v128_t ly1 = mc_lerp_f32x4(ay, mc_lerp_f32x4(ax, c001, c101), mc_lerp_f32x4(ax, c011, c111));
    return mc_lerp_f32x4(az, ly0, ly1);
}

static inline void mc_grad_xz_y(uint32_t hash, float rx, float rz, float *outDotXz, float *outGy) {
    uint32_t h = hash & 15u;
    int32_t gx = (int32_t)((MC_GX_POS >> h) & 1u) - (int32_t)((MC_GX_NEG >> h) & 1u);
    int32_t gy = (int32_t)((MC_GY_POS >> h) & 1u) - (int32_t)((MC_GY_NEG >> h) & 1u);
    int32_t gz = (int32_t)((MC_GZ_POS >> h) & 1u) - (int32_t)((MC_GZ_NEG >> h) & 1u);
    *outDotXz = (float)gx * rx + (float)gz * rz;
    *outGy = (float)gy;
}

static inline k_v128_t mc_grad_dot_xz_plus_y_f32x4(
    uint32_t h0, uint32_t h1, uint32_t h2, uint32_t h3,
    k_v128_t v_rx, k_v128_t v_ry, k_v128_t v_rz
) {
    uint32_t packed = (h0 & 15u) | ((h1 & 15u) << 8) | ((h2 & 15u) << 16) | ((h3 & 15u) << 24);
    k_v128_t vidx = k_i32x4_splat((int32_t)packed);
    k_v128_t v_gx = k_i8x4_to_f32x4(k_i8x16_swizzle(MC_LUT_GX(), vidx));
    k_v128_t v_gy = k_i8x4_to_f32x4(k_i8x16_swizzle(MC_LUT_GY(), vidx));
    k_v128_t v_gz = k_i8x4_to_f32x4(k_i8x16_swizzle(MC_LUT_GZ(), vidx));
    k_v128_t dotXz = k_f32x4_add(k_f32x4_mul(v_gx, v_rx), k_f32x4_mul(v_gz, v_rz));
    return k_f32x4_add(dotXz, k_f32x4_mul(v_gy, v_ry));
}

static inline double mc_compute_fudge_y_scalar(double origY, double relY, double fudgeYScale) {
    double limit = (origY >= 0.0 && origY < relY) ? origY : relY;
    double q = limit / fudgeYScale + (double)1.0e-7f;
    return (double)mc_floor_f64_i32(q) * fudgeYScale;
}

static inline k_v128_t mc_compute_fudge_y_f64x2(k_v128_t origY, k_v128_t relY, k_v128_t v_fudgeYScale) {
    const k_v128_t v_zero = k_f64x2_splat(0.0);
    const k_v128_t v_eps  = k_f64x2_splat((double)1.0e-7f);
    k_v128_t cond = k_v128_and(k_f64x2_ge(origY, v_zero), k_f64x2_lt(origY, relY));
    k_v128_t limit = k_v128_bitselect(origY, relY, cond);
    k_v128_t q = k_f64x2_add(k_f64x2_div(limit, v_fudgeYScale), v_eps);
    return k_f64x2_mul(k_f64x2_floor(q), v_fudgeYScale);
}

#define PERLIN_LOAD_Y_CELL(FY_) \
    do { \
        uint32_t _uy0 = (uint32_t)(FY_); \
        uint32_t _uy1 = _uy0 + 1u; \
        uint32_t _xy00 = perm[(px0 + _uy0) & 255u]; \
        uint32_t _xy01 = perm[(px0 + _uy1) & 255u]; \
        uint32_t _xy10 = perm[(px1 + _uy0) & 255u]; \
        uint32_t _xy11 = perm[(px1 + _uy1) & 255u]; \
        mc_grad_xz_y(perm[(_xy00 + uz0) & 255u], rx,  rz,  &d000xz, &g000y); \
        mc_grad_xz_y(perm[(_xy10 + uz0) & 255u], rx1, rz,  &d100xz, &g100y); \
        mc_grad_xz_y(perm[(_xy01 + uz0) & 255u], rx,  rz,  &d010xz, &g010y); \
        mc_grad_xz_y(perm[(_xy11 + uz0) & 255u], rx1, rz,  &d110xz, &g110y); \
        mc_grad_xz_y(perm[(_xy00 + uz1) & 255u], rx,  rz1, &d001xz, &g001y); \
        mc_grad_xz_y(perm[(_xy10 + uz1) & 255u], rx1, rz1, &d101xz, &g101y); \
        mc_grad_xz_y(perm[(_xy01 + uz1) & 255u], rx,  rz1, &d011xz, &g011y); \
        mc_grad_xz_y(perm[(_xy11 + uz1) & 255u], rx1, rz1, &d111xz, &g111y); \
        lastFloorY = (FY_); \
        hasCell = 1; \
    } while (0)

static inline __attribute__((always_inline)) void perlin_add_to_volume_impl(
    const uint8_t *perm,
    double offsetX, double offsetY, double offsetZ,
    int32_t minX, int32_t minY, int32_t minZ,
    int32_t stepX, int32_t stepY, int32_t stepZ,
    int32_t nx, int32_t ny, int32_t nz,
    double xzScale, double yScale,
    float amplitude,
    float *out,
    int32_t accumulate,
    int smeared,
    double fudgeYScale
) {
    if (nx <= 0 || ny <= 0 || nz <= 0) return;

    const k_v128_t v_one_f = k_f32x4_splat(1.0f);
    const k_v128_t v_amp   = k_f32x4_splat(amplitude);

    /* Fast 2D-slice path (ny == 1): vectorize 4-wide f32x4 along contiguous X axis */
    if (ny == 1) {
        double origY = (double)minY * yScale;
        double sy = mc_wrap_f64(origY) + offsetY;
        int32_t floorY = mc_floor_f64_i32(sy);
        double relY_d = sy - (double)floorY;
        float alphaY = mc_smoothstep_f32((float)relY_d);
        float fry = smeared
            ? (float)(relY_d - mc_compute_fudge_y_scalar(origY, relY_d, fudgeYScale))
            : (float)relY_d;
        float fry1 = fry - 1.0f;

        const uint32_t uy0 = (uint32_t)floorY;
        const uint32_t uy1 = uy0 + 1u;
        const k_v128_t v_fry    = k_f32x4_splat(fry);
        const k_v128_t v_fry1   = k_f32x4_splat(fry1);
        const k_v128_t v_alphaY = k_f32x4_splat(alphaY);
        const k_v128_t v_xzScale = k_f64x2_splat(xzScale);
        const k_v128_t v_xo      = k_f64x2_splat(offsetX);
        const int needWrapX = mc_need_wrap_range(minX, stepX, nx, xzScale);

        for (int32_t iz = 0; iz < nz; iz++) {
            double sz = mc_wrap_f64((double)(minZ + iz * stepZ) * xzScale) + offsetZ;
            int32_t floorZ = mc_floor_f64_i32(sz);
            float rz = (float)(sz - (double)floorZ);
            float rz1 = rz - 1.0f;
            float alphaZ = mc_smoothstep_f32(rz);
            uint32_t uz0 = (uint32_t)floorZ;
            uint32_t uz1 = uz0 + 1u;

            k_v128_t v_rz     = k_f32x4_splat(rz);
            k_v128_t v_rz1    = k_f32x4_splat(rz1);
            k_v128_t v_alphaZ = k_f32x4_splat(alphaZ);

            float *row = out + iz * nx;
            int32_t ix = 0;
            for (; ix + 4 <= nx; ix += 4) {
                int32_t bx0 = minX + (ix + 0) * stepX;
                int32_t bx1 = minX + (ix + 1) * stepX;
                int32_t bx2 = minX + (ix + 2) * stepX;
                int32_t bx3 = minX + (ix + 3) * stepX;

                int32_t fx0, fx1, fx2, fx3;
                k_v128_t v_rx;
                if (!needWrapX) {
                    k_v128_t x01 = k_f64x2_add(k_f64x2_mul(k_f64x2_convert_i32_pair(bx0, bx1), v_xzScale), v_xo);
                    k_v128_t x23 = k_f64x2_add(k_f64x2_mul(k_f64x2_convert_i32_pair(bx2, bx3), v_xzScale), v_xo);
                    k_v128_t f01 = k_f64x2_floor(x01);
                    k_v128_t f23 = k_f64x2_floor(x23);
                    fx0 = (int32_t)k_f64x2_lane0(f01);
                    fx1 = (int32_t)k_f64x2_lane1(f01);
                    fx2 = (int32_t)k_f64x2_lane0(f23);
                    fx3 = (int32_t)k_f64x2_lane1(f23);
                    v_rx = k_f32x4_demote_pair(k_f64x2_sub(x01, f01), k_f64x2_sub(x23, f23));
                } else {
                    double sx0 = mc_wrap_f64((double)bx0 * xzScale) + offsetX;
                    double sx1 = mc_wrap_f64((double)bx1 * xzScale) + offsetX;
                    double sx2 = mc_wrap_f64((double)bx2 * xzScale) + offsetX;
                    double sx3 = mc_wrap_f64((double)bx3 * xzScale) + offsetX;
                    fx0 = mc_floor_f64_i32(sx0);
                    fx1 = mc_floor_f64_i32(sx1);
                    fx2 = mc_floor_f64_i32(sx2);
                    fx3 = mc_floor_f64_i32(sx3);
                    v_rx = k_f32x4_make(
                        (float)(sx0 - (double)fx0),
                        (float)(sx1 - (double)fx1),
                        (float)(sx2 - (double)fx2),
                        (float)(sx3 - (double)fx3)
                    );
                }

                k_v128_t v_rx1 = k_f32x4_sub(v_rx, v_one_f);
                k_v128_t v_alphaX = mc_smoothstep_f32x4(v_rx);

                uint32_t p0_0 = perm[(uint32_t)fx0 & 255u], p1_0 = perm[(uint32_t)(fx0 + 1) & 255u];
                uint32_t p0_1 = perm[(uint32_t)fx1 & 255u], p1_1 = perm[(uint32_t)(fx1 + 1) & 255u];
                uint32_t p0_2 = perm[(uint32_t)fx2 & 255u], p1_2 = perm[(uint32_t)(fx2 + 1) & 255u];
                uint32_t p0_3 = perm[(uint32_t)fx3 & 255u], p1_3 = perm[(uint32_t)(fx3 + 1) & 255u];

                uint32_t xy00_0 = perm[(p0_0 + uy0) & 255u], xy01_0 = perm[(p0_0 + uy1) & 255u];
                uint32_t xy10_0 = perm[(p1_0 + uy0) & 255u], xy11_0 = perm[(p1_0 + uy1) & 255u];
                uint32_t xy00_1 = perm[(p0_1 + uy0) & 255u], xy01_1 = perm[(p0_1 + uy1) & 255u];
                uint32_t xy10_1 = perm[(p1_1 + uy0) & 255u], xy11_1 = perm[(p1_1 + uy1) & 255u];
                uint32_t xy00_2 = perm[(p0_2 + uy0) & 255u], xy01_2 = perm[(p0_2 + uy1) & 255u];
                uint32_t xy10_2 = perm[(p1_2 + uy0) & 255u], xy11_2 = perm[(p1_2 + uy1) & 255u];
                uint32_t xy00_3 = perm[(p0_3 + uy0) & 255u], xy01_3 = perm[(p0_3 + uy1) & 255u];
                uint32_t xy10_3 = perm[(p1_3 + uy0) & 255u], xy11_3 = perm[(p1_3 + uy1) & 255u];

                k_v128_t c000 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy00_0 + uz0) & 255u], perm[(xy00_1 + uz0) & 255u],
                    perm[(xy00_2 + uz0) & 255u], perm[(xy00_3 + uz0) & 255u],
                    v_rx, v_fry, v_rz);
                k_v128_t c100 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy10_0 + uz0) & 255u], perm[(xy10_1 + uz0) & 255u],
                    perm[(xy10_2 + uz0) & 255u], perm[(xy10_3 + uz0) & 255u],
                    v_rx1, v_fry, v_rz);
                k_v128_t c010 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy01_0 + uz0) & 255u], perm[(xy01_1 + uz0) & 255u],
                    perm[(xy01_2 + uz0) & 255u], perm[(xy01_3 + uz0) & 255u],
                    v_rx, v_fry1, v_rz);
                k_v128_t c110 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy11_0 + uz0) & 255u], perm[(xy11_1 + uz0) & 255u],
                    perm[(xy11_2 + uz0) & 255u], perm[(xy11_3 + uz0) & 255u],
                    v_rx1, v_fry1, v_rz);
                k_v128_t c001 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy00_0 + uz1) & 255u], perm[(xy00_1 + uz1) & 255u],
                    perm[(xy00_2 + uz1) & 255u], perm[(xy00_3 + uz1) & 255u],
                    v_rx, v_fry, v_rz1);
                k_v128_t c101 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy10_0 + uz1) & 255u], perm[(xy10_1 + uz1) & 255u],
                    perm[(xy10_2 + uz1) & 255u], perm[(xy10_3 + uz1) & 255u],
                    v_rx1, v_fry, v_rz1);
                k_v128_t c011 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy01_0 + uz1) & 255u], perm[(xy01_1 + uz1) & 255u],
                    perm[(xy01_2 + uz1) & 255u], perm[(xy01_3 + uz1) & 255u],
                    v_rx, v_fry1, v_rz1);
                k_v128_t c111 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy11_0 + uz1) & 255u], perm[(xy11_1 + uz1) & 255u],
                    perm[(xy11_2 + uz1) & 255u], perm[(xy11_3 + uz1) & 255u],
                    v_rx1, v_fry1, v_rz1);

                k_v128_t val = k_f32x4_mul(v_amp, mc_lerp3_f32x4(
                    v_alphaX, v_alphaY, v_alphaZ,
                    c000, c100, c010, c110, c001, c101, c011, c111));
                if (accumulate) {
                    k_v128_store(row + ix, k_f32x4_add(k_v128_load(row + ix), val));
                } else {
                    k_v128_store(row + ix, val);
                }
            }
            for (; ix < nx; ix++) {
                double sx = mc_wrap_f64((double)(minX + ix * stepX) * xzScale) + offsetX;
                int32_t floorX = mc_floor_f64_i32(sx);
                float rx = (float)(sx - (double)floorX);
                float rx1 = rx - 1.0f;
                float alphaX = mc_smoothstep_f32(rx);
                uint32_t px0 = perm[(uint32_t)floorX & 255u];
                uint32_t px1 = perm[(uint32_t)(floorX + 1) & 255u];
                uint32_t xy00 = perm[(px0 + uy0) & 255u];
                uint32_t xy01 = perm[(px0 + uy1) & 255u];
                uint32_t xy10 = perm[(px1 + uy0) & 255u];
                uint32_t xy11 = perm[(px1 + uy1) & 255u];
                float d000xz, g000y, d100xz, g100y, d010xz, g010y, d110xz, g110y;
                float d001xz, g001y, d101xz, g101y, d011xz, g011y, d111xz, g111y;
                mc_grad_xz_y(perm[(xy00 + uz0) & 255u], rx,  rz,  &d000xz, &g000y);
                mc_grad_xz_y(perm[(xy10 + uz0) & 255u], rx1, rz,  &d100xz, &g100y);
                mc_grad_xz_y(perm[(xy01 + uz0) & 255u], rx,  rz,  &d010xz, &g010y);
                mc_grad_xz_y(perm[(xy11 + uz0) & 255u], rx1, rz,  &d110xz, &g110y);
                mc_grad_xz_y(perm[(xy00 + uz1) & 255u], rx,  rz1, &d001xz, &g001y);
                mc_grad_xz_y(perm[(xy10 + uz1) & 255u], rx1, rz1, &d101xz, &g101y);
                mc_grad_xz_y(perm[(xy01 + uz1) & 255u], rx,  rz1, &d011xz, &g011y);
                mc_grad_xz_y(perm[(xy11 + uz1) & 255u], rx1, rz1, &d111xz, &g111y);
                float val = amplitude * mc_lerp3_f32(
                    alphaX, alphaY, alphaZ,
                    d000xz + g000y * fry,  d100xz + g100y * fry,
                    d010xz + g010y * fry1, d110xz + g110y * fry1,
                    d001xz + g001y * fry,  d101xz + g101y * fry,
                    d011xz + g011y * fry1, d111xz + g111y * fry1);
                if (accumulate) row[ix] += val;
                else row[ix] = val;
            }
        }
        return;
    }

    /* Standard 3D DensityVolume path: (z, x, y) with 4-wide f32x4 along contiguous Y */
    const k_v128_t v_yScale = k_f64x2_splat(yScale);
    const k_v128_t v_yo     = k_f64x2_splat(offsetY);
    const k_v128_t v_fudgeS = k_f64x2_splat(fudgeYScale);
    const int needWrapY = mc_need_wrap_range(minY, stepY, ny, yScale);

    for (int32_t iz = 0; iz < nz; iz++) {
        double sz = mc_wrap_f64((double)(minZ + iz * stepZ) * xzScale) + offsetZ;
        int32_t floorZ = mc_floor_f64_i32(sz);
        float rz = (float)(sz - (double)floorZ);
        float rz1 = rz - 1.0f;
        float alphaZ = mc_smoothstep_f32(rz);
        k_v128_t v_alphaZ = k_f32x4_splat(alphaZ);
        uint32_t uz0 = (uint32_t)floorZ;
        uint32_t uz1 = uz0 + 1u;

        for (int32_t ix = 0; ix < nx; ix++) {
            double sx = mc_wrap_f64((double)(minX + ix * stepX) * xzScale) + offsetX;
            int32_t floorX = mc_floor_f64_i32(sx);
            float rx = (float)(sx - (double)floorX);
            float rx1 = rx - 1.0f;
            float alphaX = mc_smoothstep_f32(rx);
            k_v128_t v_rx     = k_f32x4_splat(rx);
            k_v128_t v_rx1    = k_f32x4_splat(rx1);
            k_v128_t v_rz     = k_f32x4_splat(rz);
            k_v128_t v_rz1    = k_f32x4_splat(rz1);
            k_v128_t v_alphaX = k_f32x4_splat(alphaX);
            uint32_t px0 = perm[(uint32_t)floorX & 255u];
            uint32_t px1 = perm[(uint32_t)(floorX + 1) & 255u];

            float d000xz = 0.0f, d100xz = 0.0f, d010xz = 0.0f, d110xz = 0.0f;
            float d001xz = 0.0f, d101xz = 0.0f, d011xz = 0.0f, d111xz = 0.0f;
            float g000y = 0.0f, g100y = 0.0f, g010y = 0.0f, g110y = 0.0f;
            float g001y = 0.0f, g101y = 0.0f, g011y = 0.0f, g111y = 0.0f;
            k_v128_t vd000xz = v_one_f, vd100xz = v_one_f, vd010xz = v_one_f, vd110xz = v_one_f;
            k_v128_t vd001xz = v_one_f, vd101xz = v_one_f, vd011xz = v_one_f, vd111xz = v_one_f;
            k_v128_t vg000y  = v_one_f, vg100y  = v_one_f, vg010y  = v_one_f, vg110y  = v_one_f;
            k_v128_t vg001y  = v_one_f, vg101y  = v_one_f, vg011y  = v_one_f, vg111y  = v_one_f;
            int hasCell = 0;
            int32_t lastFloorY = 0;
            int hasSplat = 0;
            int32_t lastSplatFloorY = 0;

            float *col = out + (iz * nx + ix) * ny;
            int32_t iy = 0;
            for (; iy + 4 <= ny; iy += 4) {
                int32_t by0 = minY + (iy + 0) * stepY;
                int32_t by1 = minY + (iy + 1) * stepY;
                int32_t by2 = minY + (iy + 2) * stepY;
                int32_t by3 = minY + (iy + 3) * stepY;

                int32_t fy0, fy1, fy2, fy3;
                k_v128_t v_ry_raw, v_fry;
                if (!needWrapY) {
                    k_v128_t orig01 = k_f64x2_mul(k_f64x2_convert_i32_pair(by0, by1), v_yScale);
                    k_v128_t orig23 = k_f64x2_mul(k_f64x2_convert_i32_pair(by2, by3), v_yScale);
                    k_v128_t y01 = k_f64x2_add(orig01, v_yo);
                    k_v128_t y23 = k_f64x2_add(orig23, v_yo);
                    k_v128_t f01 = k_f64x2_floor(y01);
                    k_v128_t f23 = k_f64x2_floor(y23);
                    fy0 = (int32_t)k_f64x2_lane0(f01);
                    fy1 = (int32_t)k_f64x2_lane1(f01);
                    fy2 = (int32_t)k_f64x2_lane0(f23);
                    fy3 = (int32_t)k_f64x2_lane1(f23);
                    k_v128_t ry01_d = k_f64x2_sub(y01, f01);
                    k_v128_t ry23_d = k_f64x2_sub(y23, f23);
                    v_ry_raw = k_f32x4_demote_pair(ry01_d, ry23_d);
                    if (smeared) {
                        k_v128_t fu01 = mc_compute_fudge_y_f64x2(orig01, ry01_d, v_fudgeS);
                        k_v128_t fu23 = mc_compute_fudge_y_f64x2(orig23, ry23_d, v_fudgeS);
                        v_fry = k_f32x4_demote_pair(k_f64x2_sub(ry01_d, fu01), k_f64x2_sub(ry23_d, fu23));
                    } else {
                        v_fry = v_ry_raw;
                    }
                } else {
                    double o0 = (double)by0 * yScale;
                    double o1 = (double)by1 * yScale;
                    double o2 = (double)by2 * yScale;
                    double o3 = (double)by3 * yScale;
                    double sy0 = mc_wrap_f64(o0) + offsetY;
                    double sy1 = mc_wrap_f64(o1) + offsetY;
                    double sy2 = mc_wrap_f64(o2) + offsetY;
                    double sy3 = mc_wrap_f64(o3) + offsetY;
                    fy0 = mc_floor_f64_i32(sy0);
                    fy1 = mc_floor_f64_i32(sy1);
                    fy2 = mc_floor_f64_i32(sy2);
                    fy3 = mc_floor_f64_i32(sy3);
                    double r0 = sy0 - (double)fy0;
                    double r1 = sy1 - (double)fy1;
                    double r2 = sy2 - (double)fy2;
                    double r3 = sy3 - (double)fy3;
                    v_ry_raw = k_f32x4_make((float)r0, (float)r1, (float)r2, (float)r3);
                    if (smeared) {
                        v_fry = k_f32x4_make(
                            (float)(r0 - mc_compute_fudge_y_scalar(o0, r0, fudgeYScale)),
                            (float)(r1 - mc_compute_fudge_y_scalar(o1, r1, fudgeYScale)),
                            (float)(r2 - mc_compute_fudge_y_scalar(o2, r2, fudgeYScale)),
                            (float)(r3 - mc_compute_fudge_y_scalar(o3, r3, fudgeYScale))
                        );
                    } else {
                        v_fry = v_ry_raw;
                    }
                }

                k_v128_t v_fry1   = k_f32x4_sub(v_fry, v_one_f);
                k_v128_t v_alphaY = mc_smoothstep_f32x4(v_ry_raw);

                k_v128_t c000, c100, c010, c110, c001, c101, c011, c111;

                if (fy0 == fy1 && fy0 == fy2 && fy0 == fy3) {
                    if (!hasCell || lastFloorY != fy0) {
                        PERLIN_LOAD_Y_CELL(fy0);
                    }
                    if (!hasSplat || lastSplatFloorY != fy0) {
                        vd000xz = k_f32x4_splat(d000xz); vg000y = k_f32x4_splat(g000y);
                        vd100xz = k_f32x4_splat(d100xz); vg100y = k_f32x4_splat(g100y);
                        vd010xz = k_f32x4_splat(d010xz); vg010y = k_f32x4_splat(g010y);
                        vd110xz = k_f32x4_splat(d110xz); vg110y = k_f32x4_splat(g110y);
                        vd001xz = k_f32x4_splat(d001xz); vg001y = k_f32x4_splat(g001y);
                        vd101xz = k_f32x4_splat(d101xz); vg101y = k_f32x4_splat(g101y);
                        vd011xz = k_f32x4_splat(d011xz); vg011y = k_f32x4_splat(g011y);
                        vd111xz = k_f32x4_splat(d111xz); vg111y = k_f32x4_splat(g111y);
                        lastSplatFloorY = fy0;
                        hasSplat = 1;
                    }
                    c000 = k_f32x4_add(vd000xz, k_f32x4_mul(vg000y, v_fry));
                    c100 = k_f32x4_add(vd100xz, k_f32x4_mul(vg100y, v_fry));
                    c010 = k_f32x4_add(vd010xz, k_f32x4_mul(vg010y, v_fry1));
                    c110 = k_f32x4_add(vd110xz, k_f32x4_mul(vg110y, v_fry1));
                    c001 = k_f32x4_add(vd001xz, k_f32x4_mul(vg001y, v_fry));
                    c101 = k_f32x4_add(vd101xz, k_f32x4_mul(vg101y, v_fry));
                    c011 = k_f32x4_add(vd011xz, k_f32x4_mul(vg011y, v_fry1));
                    c111 = k_f32x4_add(vd111xz, k_f32x4_mul(vg111y, v_fry1));
                } else {
                    uint32_t u0 = (uint32_t)fy0, u1 = (uint32_t)fy1;
                    uint32_t u2 = (uint32_t)fy2, u3 = (uint32_t)fy3;
                    uint32_t xy00_0 = perm[(px0 + u0) & 255u], xy01_0 = perm[(px0 + u0 + 1u) & 255u];
                    uint32_t xy10_0 = perm[(px1 + u0) & 255u], xy11_0 = perm[(px1 + u0 + 1u) & 255u];
                    uint32_t xy00_1 = perm[(px0 + u1) & 255u], xy01_1 = perm[(px0 + u1 + 1u) & 255u];
                    uint32_t xy10_1 = perm[(px1 + u1) & 255u], xy11_1 = perm[(px1 + u1 + 1u) & 255u];
                    uint32_t xy00_2 = perm[(px0 + u2) & 255u], xy01_2 = perm[(px0 + u2 + 1u) & 255u];
                    uint32_t xy10_2 = perm[(px1 + u2) & 255u], xy11_2 = perm[(px1 + u2 + 1u) & 255u];
                    uint32_t xy00_3 = perm[(px0 + u3) & 255u], xy01_3 = perm[(px0 + u3 + 1u) & 255u];
                    uint32_t xy10_3 = perm[(px1 + u3) & 255u], xy11_3 = perm[(px1 + u3 + 1u) & 255u];

                    c000 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy00_0 + uz0) & 255u], perm[(xy00_1 + uz0) & 255u],
                        perm[(xy00_2 + uz0) & 255u], perm[(xy00_3 + uz0) & 255u],
                        v_rx, v_fry, v_rz);
                    c100 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy10_0 + uz0) & 255u], perm[(xy10_1 + uz0) & 255u],
                        perm[(xy10_2 + uz0) & 255u], perm[(xy10_3 + uz0) & 255u],
                        v_rx1, v_fry, v_rz);
                    c010 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy01_0 + uz0) & 255u], perm[(xy01_1 + uz0) & 255u],
                        perm[(xy01_2 + uz0) & 255u], perm[(xy01_3 + uz0) & 255u],
                        v_rx, v_fry1, v_rz);
                    c110 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy11_0 + uz0) & 255u], perm[(xy11_1 + uz0) & 255u],
                        perm[(xy11_2 + uz0) & 255u], perm[(xy11_3 + uz0) & 255u],
                        v_rx1, v_fry1, v_rz);
                    c001 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy00_0 + uz1) & 255u], perm[(xy00_1 + uz1) & 255u],
                        perm[(xy00_2 + uz1) & 255u], perm[(xy00_3 + uz1) & 255u],
                        v_rx, v_fry, v_rz1);
                    c101 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy10_0 + uz1) & 255u], perm[(xy10_1 + uz1) & 255u],
                        perm[(xy10_2 + uz1) & 255u], perm[(xy10_3 + uz1) & 255u],
                        v_rx1, v_fry, v_rz1);
                    c011 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy01_0 + uz1) & 255u], perm[(xy01_1 + uz1) & 255u],
                        perm[(xy01_2 + uz1) & 255u], perm[(xy01_3 + uz1) & 255u],
                        v_rx, v_fry1, v_rz1);
                    c111 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy11_0 + uz1) & 255u], perm[(xy11_1 + uz1) & 255u],
                        perm[(xy11_2 + uz1) & 255u], perm[(xy11_3 + uz1) & 255u],
                        v_rx1, v_fry1, v_rz1);
                }

                k_v128_t val = k_f32x4_mul(v_amp, mc_lerp3_f32x4(
                    v_alphaX, v_alphaY, v_alphaZ,
                    c000, c100, c010, c110, c001, c101, c011, c111));
                if (accumulate) {
                    k_v128_store(col + iy, k_f32x4_add(k_v128_load(col + iy), val));
                } else {
                    k_v128_store(col + iy, val);
                }
            }

            /* Scalar tail for remaining 0..3 Y entries */
            for (; iy < ny; iy++) {
                double origY = (double)(minY + iy * stepY) * yScale;
                double sy = mc_wrap_f64(origY) + offsetY;
                int32_t floorY = mc_floor_f64_i32(sy);
                double relY_d = sy - (double)floorY;
                float alphaY = mc_smoothstep_f32((float)relY_d);
                if (!hasCell || lastFloorY != floorY) {
                    PERLIN_LOAD_Y_CELL(floorY);
                }
                float fry = smeared
                    ? (float)(relY_d - mc_compute_fudge_y_scalar(origY, relY_d, fudgeYScale))
                    : (float)relY_d;
                float fry1 = fry - 1.0f;
                float val = amplitude * mc_lerp3_f32(
                    alphaX, alphaY, alphaZ,
                    d000xz + g000y * fry,  d100xz + g100y * fry,
                    d010xz + g010y * fry1, d110xz + g110y * fry1,
                    d001xz + g001y * fry,  d101xz + g101y * fry,
                    d011xz + g011y * fry1, d111xz + g111y * fry1);
                if (accumulate) col[iy] += val;
                else col[iy] = val;
            }
        }
    }
}

#undef PERLIN_LOAD_Y_CELL

KERNEL_EXPORT(simd_perlin_add_to_volume)
void simd_perlin_add_to_volume(
    const uint8_t *perm,
    double offsetX, double offsetY, double offsetZ,
    int32_t minX, int32_t minY, int32_t minZ,
    int32_t stepX, int32_t stepY, int32_t stepZ,
    int32_t nx, int32_t ny, int32_t nz,
    double xzScale, double yScale,
    float amplitude,
    float *out,
    int32_t accumulate
) {
    perlin_add_to_volume_impl(
        perm, offsetX, offsetY, offsetZ,
        minX, minY, minZ, stepX, stepY, stepZ,
        nx, ny, nz, xzScale, yScale, amplitude, out, accumulate,
        0, 1.0
    );
}

KERNEL_EXPORT(simd_smeared_perlin_add_to_volume)
void simd_smeared_perlin_add_to_volume(
    const uint8_t *perm,
    double offsetX, double offsetY, double offsetZ,
    double fudgeYScale,
    int32_t minX, int32_t minY, int32_t minZ,
    int32_t stepX, int32_t stepY, int32_t stepZ,
    int32_t nx, int32_t ny, int32_t nz,
    double xzScale, double yScale,
    float amplitude,
    float *out,
    int32_t accumulate
) {
    perlin_add_to_volume_impl(
        perm, offsetX, offsetY, offsetZ,
        minX, minY, minZ, stepX, stepY, stepZ,
        nx, ny, nz, xzScale, yScale, amplitude, out, accumulate,
        1, fudgeYScale
    );
}

static inline k_v128_t mc_wrap_f64x2(k_v128_t v) {
    k_v128_t half = k_f64x2_splat(MC_HALF_ROUND_OFF);
    k_v128_t negHalf = k_f64x2_splat(-MC_HALF_ROUND_OFF);
    k_v128_t outOfRange = k_v128_or(k_f64x2_lt(v, negHalf), k_f64x2_ge(v, half));
    if (!k_v128_any_true(outOfRange)) return v;
    k_v128_t q = k_f64x2_add(k_f64x2_mul(v, k_f64x2_splat(MC_INV_ROUND_OFF)), k_f64x2_splat(0.5));
    k_v128_t wrapped = k_f64x2_sub(v, k_f64x2_mul(k_f64x2_floor(q), k_f64x2_splat(MC_ROUND_OFF)));
    return k_v128_bitselect(wrapped, v, outOfRange);
}

static inline int mc_need_wrap_range_freq(int32_t minB, int32_t stepB, int32_t n, double scale, double freq) {
    int64_t endB = (int64_t)minB + (int64_t)(n - 1) * (int64_t)stepB;
    if (endB < (int64_t)INT32_MIN || endB > (int64_t)INT32_MAX) return 1;
    double v0 = ((double)minB * scale) * freq;
    double v1 = ((double)(int32_t)endB * scale) * freq;
    if (!(v0 >= -MC_HALF_ROUND_OFF && v0 < MC_HALF_ROUND_OFF)) return 1;
    if (!(v1 >= -MC_HALF_ROUND_OFF && v1 < MC_HALF_ROUND_OFF)) return 1;
    return 0;
}

/* ============================================================================
 * KERNEL 13: simd_perlin_shifted_xz_volume
 * Exact MC 26.3 NoiseFunction.ShiftedXzSampler + NoiseStack.Perlin / PerlinNoise
 *   noiseX = (blockX * xzScale + shiftX[i]) * freq
 *   noiseY = (blockY * yScale) * freq
 *   noiseZ = (blockZ * xzScale + shiftZ[i]) * freq
 * Fast paths:
 *   - ny == 1: 4-wide f32x4 along X with hoisted Y
 *   - ny > 1 with column-constant shiftX/shiftZ (100% of ShiftA/ShiftB climate
 *     noise): hoisted XZ + Y-cell gradient caching + 4-wide f32x4 along Y
 *   - ny > 1 with Y-varying shiftX/shiftZ: general 4-wide f32x4 along Y
 * ============================================================================ */
KERNEL_EXPORT(simd_perlin_shifted_xz_volume)
void simd_perlin_shifted_xz_volume(
    const uint8_t *perm,
    double offsetX, double offsetY, double offsetZ,
    int32_t minX, int32_t minY, int32_t minZ,
    int32_t stepX, int32_t stepY, int32_t stepZ,
    int32_t nx, int32_t ny, int32_t nz,
    double xzScale, double yScale, double freq,
    float amplitude,
    const float *shiftX,
    const float *shiftZ,
    float *out,
    int32_t accumulate
) {
    if (nx <= 0 || ny <= 0 || nz <= 0) return;

    const k_v128_t v_one_f = k_f32x4_splat(1.0f);
    const k_v128_t v_amp   = k_f32x4_splat(amplitude);
    const k_v128_t v_xzS   = k_f64x2_splat(xzScale);
    const k_v128_t v_yS    = k_f64x2_splat(yScale);
    const k_v128_t v_freq  = k_f64x2_splat(freq);
    const k_v128_t v_xo    = k_f64x2_splat(offsetX);
    const k_v128_t v_yo    = k_f64x2_splat(offsetY);
    const k_v128_t v_zo    = k_f64x2_splat(offsetZ);

    if (ny == 1) {
        double sy = mc_wrap_f64(((double)minY * yScale) * freq) + offsetY;
        int32_t floorY = mc_floor_f64_i32(sy);
        float ry = (float)(sy - (double)floorY);
        float ry1 = ry - 1.0f;
        float alphaY = mc_smoothstep_f32(ry);
        uint32_t uy0 = (uint32_t)floorY;
        uint32_t uy1 = uy0 + 1u;
        k_v128_t v_ry = k_f32x4_splat(ry);
        k_v128_t v_ry1 = k_f32x4_splat(ry1);
        k_v128_t v_alphaY = k_f32x4_splat(alphaY);

        for (int32_t iz = 0; iz < nz; iz++) {
            double baseZ = (double)(minZ + iz * stepZ) * xzScale;
            k_v128_t v_baseZ = k_f64x2_splat(baseZ);
            const float *sxRow = shiftX + iz * nx;
            const float *szRow = shiftZ + iz * nx;
            float *row = out + iz * nx;
            int32_t ix = 0;

            for (; ix + 4 <= nx; ix += 4) {
                int32_t bx0 = minX + (ix + 0) * stepX;
                int32_t bx1 = minX + (ix + 1) * stepX;
                int32_t bx2 = minX + (ix + 2) * stepX;
                int32_t bx3 = minX + (ix + 3) * stepX;
                k_v128_t vsx = k_v128_load_u(sxRow + ix);
                k_v128_t vsz = k_v128_load_u(szRow + ix);

                k_v128_t x01 = k_f64x2_add(mc_wrap_f64x2(k_f64x2_mul(
                    k_f64x2_add(k_f64x2_mul(k_f64x2_convert_i32_pair(bx0, bx1), v_xzS), k_f64x2_promote_low_f32x4(vsx)),
                    v_freq)), v_xo);
                k_v128_t x23 = k_f64x2_add(mc_wrap_f64x2(k_f64x2_mul(
                    k_f64x2_add(k_f64x2_mul(k_f64x2_convert_i32_pair(bx2, bx3), v_xzS), k_f64x2_promote_high_f32x4(vsx)),
                    v_freq)), v_xo);
                k_v128_t z01 = k_f64x2_add(mc_wrap_f64x2(k_f64x2_mul(
                    k_f64x2_add(v_baseZ, k_f64x2_promote_low_f32x4(vsz)), v_freq)), v_zo);
                k_v128_t z23 = k_f64x2_add(mc_wrap_f64x2(k_f64x2_mul(
                    k_f64x2_add(v_baseZ, k_f64x2_promote_high_f32x4(vsz)), v_freq)), v_zo);

                k_v128_t fx01 = k_f64x2_floor(x01), fx23 = k_f64x2_floor(x23);
                k_v128_t fz01 = k_f64x2_floor(z01), fz23 = k_f64x2_floor(z23);
                int32_t ifx0 = (int32_t)k_f64x2_lane0(fx01), ifx1 = (int32_t)k_f64x2_lane1(fx01);
                int32_t ifx2 = (int32_t)k_f64x2_lane0(fx23), ifx3 = (int32_t)k_f64x2_lane1(fx23);
                uint32_t uz0_0 = (uint32_t)(int32_t)k_f64x2_lane0(fz01), uz0_1 = (uint32_t)(int32_t)k_f64x2_lane1(fz01);
                uint32_t uz0_2 = (uint32_t)(int32_t)k_f64x2_lane0(fz23), uz0_3 = (uint32_t)(int32_t)k_f64x2_lane1(fz23);

                k_v128_t v_rx = k_f32x4_demote_pair(k_f64x2_sub(x01, fx01), k_f64x2_sub(x23, fx23));
                k_v128_t v_rz = k_f32x4_demote_pair(k_f64x2_sub(z01, fz01), k_f64x2_sub(z23, fz23));
                k_v128_t v_rx1 = k_f32x4_sub(v_rx, v_one_f);
                k_v128_t v_rz1 = k_f32x4_sub(v_rz, v_one_f);
                k_v128_t v_alphaX = mc_smoothstep_f32x4(v_rx);
                k_v128_t v_alphaZ = mc_smoothstep_f32x4(v_rz);

                uint32_t p0_0 = perm[(uint32_t)ifx0 & 255u], p1_0 = perm[(uint32_t)(ifx0 + 1) & 255u];
                uint32_t p0_1 = perm[(uint32_t)ifx1 & 255u], p1_1 = perm[(uint32_t)(ifx1 + 1) & 255u];
                uint32_t p0_2 = perm[(uint32_t)ifx2 & 255u], p1_2 = perm[(uint32_t)(ifx2 + 1) & 255u];
                uint32_t p0_3 = perm[(uint32_t)ifx3 & 255u], p1_3 = perm[(uint32_t)(ifx3 + 1) & 255u];

                uint32_t xy00_0 = perm[(p0_0 + uy0) & 255u], xy01_0 = perm[(p0_0 + uy1) & 255u];
                uint32_t xy10_0 = perm[(p1_0 + uy0) & 255u], xy11_0 = perm[(p1_0 + uy1) & 255u];
                uint32_t xy00_1 = perm[(p0_1 + uy0) & 255u], xy01_1 = perm[(p0_1 + uy1) & 255u];
                uint32_t xy10_1 = perm[(p1_1 + uy0) & 255u], xy11_1 = perm[(p1_1 + uy1) & 255u];
                uint32_t xy00_2 = perm[(p0_2 + uy0) & 255u], xy01_2 = perm[(p0_2 + uy1) & 255u];
                uint32_t xy10_2 = perm[(p1_2 + uy0) & 255u], xy11_2 = perm[(p1_2 + uy1) & 255u];
                uint32_t xy00_3 = perm[(p0_3 + uy0) & 255u], xy01_3 = perm[(p0_3 + uy1) & 255u];
                uint32_t xy10_3 = perm[(p1_3 + uy0) & 255u], xy11_3 = perm[(p1_3 + uy1) & 255u];

                k_v128_t c000 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy00_0 + uz0_0) & 255u], perm[(xy00_1 + uz0_1) & 255u],
                    perm[(xy00_2 + uz0_2) & 255u], perm[(xy00_3 + uz0_3) & 255u], v_rx, v_ry, v_rz);
                k_v128_t c100 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy10_0 + uz0_0) & 255u], perm[(xy10_1 + uz0_1) & 255u],
                    perm[(xy10_2 + uz0_2) & 255u], perm[(xy10_3 + uz0_3) & 255u], v_rx1, v_ry, v_rz);
                k_v128_t c010 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy01_0 + uz0_0) & 255u], perm[(xy01_1 + uz0_1) & 255u],
                    perm[(xy01_2 + uz0_2) & 255u], perm[(xy01_3 + uz0_3) & 255u], v_rx, v_ry1, v_rz);
                k_v128_t c110 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy11_0 + uz0_0) & 255u], perm[(xy11_1 + uz0_1) & 255u],
                    perm[(xy11_2 + uz0_2) & 255u], perm[(xy11_3 + uz0_3) & 255u], v_rx1, v_ry1, v_rz);
                k_v128_t c001 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy00_0 + uz0_0 + 1u) & 255u], perm[(xy00_1 + uz0_1 + 1u) & 255u],
                    perm[(xy00_2 + uz0_2 + 1u) & 255u], perm[(xy00_3 + uz0_3 + 1u) & 255u], v_rx, v_ry, v_rz1);
                k_v128_t c101 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy10_0 + uz0_0 + 1u) & 255u], perm[(xy10_1 + uz0_1 + 1u) & 255u],
                    perm[(xy10_2 + uz0_2 + 1u) & 255u], perm[(xy10_3 + uz0_3 + 1u) & 255u], v_rx1, v_ry, v_rz1);
                k_v128_t c011 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy01_0 + uz0_0 + 1u) & 255u], perm[(xy01_1 + uz0_1 + 1u) & 255u],
                    perm[(xy01_2 + uz0_2 + 1u) & 255u], perm[(xy01_3 + uz0_3 + 1u) & 255u], v_rx, v_ry1, v_rz1);
                k_v128_t c111 = mc_grad_dot_xz_plus_y_f32x4(
                    perm[(xy11_0 + uz0_0 + 1u) & 255u], perm[(xy11_1 + uz0_1 + 1u) & 255u],
                    perm[(xy11_2 + uz0_2 + 1u) & 255u], perm[(xy11_3 + uz0_3 + 1u) & 255u], v_rx1, v_ry1, v_rz1);

                k_v128_t val = k_f32x4_mul(v_amp, mc_lerp3_f32x4(
                    v_alphaX, v_alphaY, v_alphaZ, c000, c100, c010, c110, c001, c101, c011, c111));
                if (accumulate) {
                    k_v128_store(row + ix, k_f32x4_add(k_v128_load(row + ix), val));
                } else {
                    k_v128_store(row + ix, val);
                }
            }
            for (; ix < nx; ix++) {
                double sx = mc_wrap_f64(((double)(minX + ix * stepX) * xzScale + (double)sxRow[ix]) * freq) + offsetX;
                double sz = mc_wrap_f64((baseZ + (double)szRow[ix]) * freq) + offsetZ;
                int32_t floorX = mc_floor_f64_i32(sx);
                int32_t floorZ = mc_floor_f64_i32(sz);
                float rx = (float)(sx - (double)floorX), rx1 = rx - 1.0f;
                float rz = (float)(sz - (double)floorZ), rz1 = rz - 1.0f;
                float alphaX = mc_smoothstep_f32(rx);
                float alphaZ = mc_smoothstep_f32(rz);
                uint32_t px0 = perm[(uint32_t)floorX & 255u], px1 = perm[(uint32_t)(floorX + 1) & 255u];
                uint32_t xy00 = perm[(px0 + uy0) & 255u], xy01 = perm[(px0 + uy1) & 255u];
                uint32_t xy10 = perm[(px1 + uy0) & 255u], xy11 = perm[(px1 + uy1) & 255u];
                uint32_t uz0 = (uint32_t)floorZ, uz1 = uz0 + 1u;
                float d000xz, g000y, d100xz, g100y, d010xz, g010y, d110xz, g110y;
                float d001xz, g001y, d101xz, g101y, d011xz, g011y, d111xz, g111y;
                mc_grad_xz_y(perm[(xy00 + uz0) & 255u], rx,  rz,  &d000xz, &g000y);
                mc_grad_xz_y(perm[(xy10 + uz0) & 255u], rx1, rz,  &d100xz, &g100y);
                mc_grad_xz_y(perm[(xy01 + uz0) & 255u], rx,  rz,  &d010xz, &g010y);
                mc_grad_xz_y(perm[(xy11 + uz0) & 255u], rx1, rz,  &d110xz, &g110y);
                mc_grad_xz_y(perm[(xy00 + uz1) & 255u], rx,  rz1, &d001xz, &g001y);
                mc_grad_xz_y(perm[(xy10 + uz1) & 255u], rx1, rz1, &d101xz, &g101y);
                mc_grad_xz_y(perm[(xy01 + uz1) & 255u], rx,  rz1, &d011xz, &g011y);
                mc_grad_xz_y(perm[(xy11 + uz1) & 255u], rx1, rz1, &d111xz, &g111y);
                float val = amplitude * mc_lerp3_f32(
                    alphaX, alphaY, alphaZ,
                    d000xz + g000y * ry,  d100xz + g100y * ry,
                    d010xz + g010y * ry1, d110xz + g110y * ry1,
                    d001xz + g001y * ry,  d101xz + g101y * ry,
                    d011xz + g011y * ry1, d111xz + g111y * ry1);
                if (accumulate) row[ix] += val;
                else row[ix] = val;
            }
        }
        return;
    }

    const int needWrapY = mc_need_wrap_range_freq(minY, stepY, ny, yScale, freq);

    for (int32_t iz = 0; iz < nz; iz++) {
        double baseZ = (double)(minZ + iz * stepZ) * xzScale;
        k_v128_t v_baseZ = k_f64x2_splat(baseZ);

        for (int32_t ix = 0; ix < nx; ix++) {
            double baseX = (double)(minX + ix * stepX) * xzScale;
            int32_t colOff = (iz * nx + ix) * ny;
            const float *sxCol = shiftX + colOff;
            const float *szCol = shiftZ + colOff;
            float *col = out + colOff;

            float sx0 = sxCol[0], sz0 = szCol[0];
            int constShift = 1;
            for (int32_t k = 1; k < ny; k++) {
                if (sxCol[k] != sx0 || szCol[k] != sz0) {
                    constShift = 0;
                    break;
                }
            }

            if (constShift) {
                double sx = mc_wrap_f64((baseX + (double)sx0) * freq) + offsetX;
                double sz = mc_wrap_f64((baseZ + (double)sz0) * freq) + offsetZ;
                int32_t floorX = mc_floor_f64_i32(sx);
                int32_t floorZ = mc_floor_f64_i32(sz);
                float rx = (float)(sx - (double)floorX), rx1 = rx - 1.0f;
                float rz = (float)(sz - (double)floorZ), rz1 = rz - 1.0f;
                float alphaX = mc_smoothstep_f32(rx);
                float alphaZ = mc_smoothstep_f32(rz);
                k_v128_t v_rx = k_f32x4_splat(rx), v_rx1 = k_f32x4_splat(rx1);
                k_v128_t v_rz = k_f32x4_splat(rz), v_rz1 = k_f32x4_splat(rz1);
                k_v128_t v_alphaX = k_f32x4_splat(alphaX);
                k_v128_t v_alphaZ = k_f32x4_splat(alphaZ);
                uint32_t px0 = perm[(uint32_t)floorX & 255u];
                uint32_t px1 = perm[(uint32_t)(floorX + 1) & 255u];
                uint32_t uz0 = (uint32_t)floorZ, uz1 = uz0 + 1u;

                float d000xz = 0.0f, d100xz = 0.0f, d010xz = 0.0f, d110xz = 0.0f;
                float d001xz = 0.0f, d101xz = 0.0f, d011xz = 0.0f, d111xz = 0.0f;
                float g000y = 0.0f, g100y = 0.0f, g010y = 0.0f, g110y = 0.0f;
                float g001y = 0.0f, g101y = 0.0f, g011y = 0.0f, g111y = 0.0f;
                k_v128_t vd000xz = v_one_f, vd100xz = v_one_f, vd010xz = v_one_f, vd110xz = v_one_f;
                k_v128_t vd001xz = v_one_f, vd101xz = v_one_f, vd011xz = v_one_f, vd111xz = v_one_f;
                k_v128_t vg000y  = v_one_f, vg100y  = v_one_f, vg010y  = v_one_f, vg110y  = v_one_f;
                k_v128_t vg001y  = v_one_f, vg101y  = v_one_f, vg011y  = v_one_f, vg111y  = v_one_f;
                int hasCell = 0, lastFloorY = 0;
                int hasSplat = 0, lastSplatFloorY = 0;

                int32_t iy = 0;
                for (; iy + 4 <= ny; iy += 4) {
                    int32_t by0 = minY + (iy + 0) * stepY;
                    int32_t by1 = minY + (iy + 1) * stepY;
                    int32_t by2 = minY + (iy + 2) * stepY;
                    int32_t by3 = minY + (iy + 3) * stepY;

                    k_v128_t y01 = k_f64x2_mul(k_f64x2_mul(k_f64x2_convert_i32_pair(by0, by1), v_yS), v_freq);
                    k_v128_t y23 = k_f64x2_mul(k_f64x2_mul(k_f64x2_convert_i32_pair(by2, by3), v_yS), v_freq);
                    if (needWrapY) {
                        y01 = mc_wrap_f64x2(y01);
                        y23 = mc_wrap_f64x2(y23);
                    }
                    y01 = k_f64x2_add(y01, v_yo);
                    y23 = k_f64x2_add(y23, v_yo);
                    k_v128_t f01 = k_f64x2_floor(y01);
                    k_v128_t f23 = k_f64x2_floor(y23);
                    int32_t fy0 = (int32_t)k_f64x2_lane0(f01), fy1 = (int32_t)k_f64x2_lane1(f01);
                    int32_t fy2 = (int32_t)k_f64x2_lane0(f23), fy3 = (int32_t)k_f64x2_lane1(f23);
                    k_v128_t v_ry = k_f32x4_demote_pair(k_f64x2_sub(y01, f01), k_f64x2_sub(y23, f23));
                    k_v128_t v_ry1 = k_f32x4_sub(v_ry, v_one_f);
                    k_v128_t v_alphaY = mc_smoothstep_f32x4(v_ry);

                    k_v128_t c000, c100, c010, c110, c001, c101, c011, c111;
                    if (fy0 == fy1 && fy0 == fy2 && fy0 == fy3) {
                        if (!hasCell || lastFloorY != fy0) {
                            uint32_t _uy0 = (uint32_t)fy0, _uy1 = _uy0 + 1u;
                            uint32_t _xy00 = perm[(px0 + _uy0) & 255u], _xy01 = perm[(px0 + _uy1) & 255u];
                            uint32_t _xy10 = perm[(px1 + _uy0) & 255u], _xy11 = perm[(px1 + _uy1) & 255u];
                            mc_grad_xz_y(perm[(_xy00 + uz0) & 255u], rx,  rz,  &d000xz, &g000y);
                            mc_grad_xz_y(perm[(_xy10 + uz0) & 255u], rx1, rz,  &d100xz, &g100y);
                            mc_grad_xz_y(perm[(_xy01 + uz0) & 255u], rx,  rz,  &d010xz, &g010y);
                            mc_grad_xz_y(perm[(_xy11 + uz0) & 255u], rx1, rz,  &d110xz, &g110y);
                            mc_grad_xz_y(perm[(_xy00 + uz1) & 255u], rx,  rz1, &d001xz, &g001y);
                            mc_grad_xz_y(perm[(_xy10 + uz1) & 255u], rx1, rz1, &d101xz, &g101y);
                            mc_grad_xz_y(perm[(_xy01 + uz1) & 255u], rx,  rz1, &d011xz, &g011y);
                            mc_grad_xz_y(perm[(_xy11 + uz1) & 255u], rx1, rz1, &d111xz, &g111y);
                            lastFloorY = fy0; hasCell = 1;
                        }
                        if (!hasSplat || lastSplatFloorY != fy0) {
                            vd000xz = k_f32x4_splat(d000xz); vg000y = k_f32x4_splat(g000y);
                            vd100xz = k_f32x4_splat(d100xz); vg100y = k_f32x4_splat(g100y);
                            vd010xz = k_f32x4_splat(d010xz); vg010y = k_f32x4_splat(g010y);
                            vd110xz = k_f32x4_splat(d110xz); vg110y = k_f32x4_splat(g110y);
                            vd001xz = k_f32x4_splat(d001xz); vg001y = k_f32x4_splat(g001y);
                            vd101xz = k_f32x4_splat(d101xz); vg101y = k_f32x4_splat(g101y);
                            vd011xz = k_f32x4_splat(d011xz); vg011y = k_f32x4_splat(g011y);
                            vd111xz = k_f32x4_splat(d111xz); vg111y = k_f32x4_splat(g111y);
                            lastSplatFloorY = fy0; hasSplat = 1;
                        }
                        c000 = k_f32x4_add(vd000xz, k_f32x4_mul(vg000y, v_ry));
                        c100 = k_f32x4_add(vd100xz, k_f32x4_mul(vg100y, v_ry));
                        c010 = k_f32x4_add(vd010xz, k_f32x4_mul(vg010y, v_ry1));
                        c110 = k_f32x4_add(vd110xz, k_f32x4_mul(vg110y, v_ry1));
                        c001 = k_f32x4_add(vd001xz, k_f32x4_mul(vg001y, v_ry));
                        c101 = k_f32x4_add(vd101xz, k_f32x4_mul(vg101y, v_ry));
                        c011 = k_f32x4_add(vd011xz, k_f32x4_mul(vg011y, v_ry1));
                        c111 = k_f32x4_add(vd111xz, k_f32x4_mul(vg111y, v_ry1));
                    } else {
                        uint32_t u0 = (uint32_t)fy0, u1 = (uint32_t)fy1;
                        uint32_t u2 = (uint32_t)fy2, u3 = (uint32_t)fy3;
                        uint32_t xy00_0 = perm[(px0 + u0) & 255u], xy01_0 = perm[(px0 + u0 + 1u) & 255u];
                        uint32_t xy10_0 = perm[(px1 + u0) & 255u], xy11_0 = perm[(px1 + u0 + 1u) & 255u];
                        uint32_t xy00_1 = perm[(px0 + u1) & 255u], xy01_1 = perm[(px0 + u1 + 1u) & 255u];
                        uint32_t xy10_1 = perm[(px1 + u1) & 255u], xy11_1 = perm[(px1 + u1 + 1u) & 255u];
                        uint32_t xy00_2 = perm[(px0 + u2) & 255u], xy01_2 = perm[(px0 + u2 + 1u) & 255u];
                        uint32_t xy10_2 = perm[(px1 + u2) & 255u], xy11_2 = perm[(px1 + u2 + 1u) & 255u];
                        uint32_t xy00_3 = perm[(px0 + u3) & 255u], xy01_3 = perm[(px0 + u3 + 1u) & 255u];
                        uint32_t xy10_3 = perm[(px1 + u3) & 255u], xy11_3 = perm[(px1 + u3 + 1u) & 255u];
                        c000 = mc_grad_dot_xz_plus_y_f32x4(
                            perm[(xy00_0 + uz0) & 255u], perm[(xy00_1 + uz0) & 255u],
                            perm[(xy00_2 + uz0) & 255u], perm[(xy00_3 + uz0) & 255u], v_rx, v_ry, v_rz);
                        c100 = mc_grad_dot_xz_plus_y_f32x4(
                            perm[(xy10_0 + uz0) & 255u], perm[(xy10_1 + uz0) & 255u],
                            perm[(xy10_2 + uz0) & 255u], perm[(xy10_3 + uz0) & 255u], v_rx1, v_ry, v_rz);
                        c010 = mc_grad_dot_xz_plus_y_f32x4(
                            perm[(xy01_0 + uz0) & 255u], perm[(xy01_1 + uz0) & 255u],
                            perm[(xy01_2 + uz0) & 255u], perm[(xy01_3 + uz0) & 255u], v_rx, v_ry1, v_rz);
                        c110 = mc_grad_dot_xz_plus_y_f32x4(
                            perm[(xy11_0 + uz0) & 255u], perm[(xy11_1 + uz0) & 255u],
                            perm[(xy11_2 + uz0) & 255u], perm[(xy11_3 + uz0) & 255u], v_rx1, v_ry1, v_rz);
                        c001 = mc_grad_dot_xz_plus_y_f32x4(
                            perm[(xy00_0 + uz1) & 255u], perm[(xy00_1 + uz1) & 255u],
                            perm[(xy00_2 + uz1) & 255u], perm[(xy00_3 + uz1) & 255u], v_rx, v_ry, v_rz1);
                        c101 = mc_grad_dot_xz_plus_y_f32x4(
                            perm[(xy10_0 + uz1) & 255u], perm[(xy10_1 + uz1) & 255u],
                            perm[(xy10_2 + uz1) & 255u], perm[(xy10_3 + uz1) & 255u], v_rx1, v_ry, v_rz1);
                        c011 = mc_grad_dot_xz_plus_y_f32x4(
                            perm[(xy01_0 + uz1) & 255u], perm[(xy01_1 + uz1) & 255u],
                            perm[(xy01_2 + uz1) & 255u], perm[(xy01_3 + uz1) & 255u], v_rx, v_ry1, v_rz1);
                        c111 = mc_grad_dot_xz_plus_y_f32x4(
                            perm[(xy11_0 + uz1) & 255u], perm[(xy11_1 + uz1) & 255u],
                            perm[(xy11_2 + uz1) & 255u], perm[(xy11_3 + uz1) & 255u], v_rx1, v_ry1, v_rz1);
                    }
                    k_v128_t val = k_f32x4_mul(v_amp, mc_lerp3_f32x4(
                        v_alphaX, v_alphaY, v_alphaZ, c000, c100, c010, c110, c001, c101, c011, c111));
                    if (accumulate) {
                        k_v128_store(col + iy, k_f32x4_add(k_v128_load(col + iy), val));
                    } else {
                        k_v128_store(col + iy, val);
                    }
                }
                for (; iy < ny; iy++) {
                    double sy = mc_wrap_f64(((double)(minY + iy * stepY) * yScale) * freq) + offsetY;
                    int32_t floorY = mc_floor_f64_i32(sy);
                    float ry = (float)(sy - (double)floorY), ry1 = ry - 1.0f;
                    float alphaY = mc_smoothstep_f32(ry);
                    if (!hasCell || lastFloorY != floorY) {
                        uint32_t _uy0 = (uint32_t)floorY, _uy1 = _uy0 + 1u;
                        uint32_t _xy00 = perm[(px0 + _uy0) & 255u], _xy01 = perm[(px0 + _uy1) & 255u];
                        uint32_t _xy10 = perm[(px1 + _uy0) & 255u], _xy11 = perm[(px1 + _uy1) & 255u];
                        mc_grad_xz_y(perm[(_xy00 + uz0) & 255u], rx,  rz,  &d000xz, &g000y);
                        mc_grad_xz_y(perm[(_xy10 + uz0) & 255u], rx1, rz,  &d100xz, &g100y);
                        mc_grad_xz_y(perm[(_xy01 + uz0) & 255u], rx,  rz,  &d010xz, &g010y);
                        mc_grad_xz_y(perm[(_xy11 + uz0) & 255u], rx1, rz,  &d110xz, &g110y);
                        mc_grad_xz_y(perm[(_xy00 + uz1) & 255u], rx,  rz1, &d001xz, &g001y);
                        mc_grad_xz_y(perm[(_xy10 + uz1) & 255u], rx1, rz1, &d101xz, &g101y);
                        mc_grad_xz_y(perm[(_xy01 + uz1) & 255u], rx,  rz1, &d011xz, &g011y);
                        mc_grad_xz_y(perm[(_xy11 + uz1) & 255u], rx1, rz1, &d111xz, &g111y);
                        lastFloorY = floorY; hasCell = 1;
                    }
                    float val = amplitude * mc_lerp3_f32(
                        alphaX, alphaY, alphaZ,
                        d000xz + g000y * ry,  d100xz + g100y * ry,
                        d010xz + g010y * ry1, d110xz + g110y * ry1,
                        d001xz + g001y * ry,  d101xz + g101y * ry,
                        d011xz + g011y * ry1, d111xz + g111y * ry1);
                    if (accumulate) col[iy] += val;
                    else col[iy] = val;
                }
            } else {
                k_v128_t v_baseX = k_f64x2_splat(baseX);
                int32_t iy = 0;
                for (; iy + 4 <= ny; iy += 4) {
                    int32_t by0 = minY + (iy + 0) * stepY;
                    int32_t by1 = minY + (iy + 1) * stepY;
                    int32_t by2 = minY + (iy + 2) * stepY;
                    int32_t by3 = minY + (iy + 3) * stepY;
                    k_v128_t vsx = k_v128_load_u(sxCol + iy);
                    k_v128_t vsz = k_v128_load_u(szCol + iy);

                    k_v128_t x01 = k_f64x2_add(mc_wrap_f64x2(k_f64x2_mul(
                        k_f64x2_add(v_baseX, k_f64x2_promote_low_f32x4(vsx)), v_freq)), v_xo);
                    k_v128_t x23 = k_f64x2_add(mc_wrap_f64x2(k_f64x2_mul(
                        k_f64x2_add(v_baseX, k_f64x2_promote_high_f32x4(vsx)), v_freq)), v_xo);
                    k_v128_t y01 = k_f64x2_mul(k_f64x2_mul(k_f64x2_convert_i32_pair(by0, by1), v_yS), v_freq);
                    k_v128_t y23 = k_f64x2_mul(k_f64x2_mul(k_f64x2_convert_i32_pair(by2, by3), v_yS), v_freq);
                    if (needWrapY) { y01 = mc_wrap_f64x2(y01); y23 = mc_wrap_f64x2(y23); }
                    y01 = k_f64x2_add(y01, v_yo); y23 = k_f64x2_add(y23, v_yo);
                    k_v128_t z01 = k_f64x2_add(mc_wrap_f64x2(k_f64x2_mul(
                        k_f64x2_add(v_baseZ, k_f64x2_promote_low_f32x4(vsz)), v_freq)), v_zo);
                    k_v128_t z23 = k_f64x2_add(mc_wrap_f64x2(k_f64x2_mul(
                        k_f64x2_add(v_baseZ, k_f64x2_promote_high_f32x4(vsz)), v_freq)), v_zo);

                    k_v128_t fx01 = k_f64x2_floor(x01), fx23 = k_f64x2_floor(x23);
                    k_v128_t fy01 = k_f64x2_floor(y01), fy23 = k_f64x2_floor(y23);
                    k_v128_t fz01 = k_f64x2_floor(z01), fz23 = k_f64x2_floor(z23);
                    int32_t ifx0 = (int32_t)k_f64x2_lane0(fx01), ifx1 = (int32_t)k_f64x2_lane1(fx01);
                    int32_t ifx2 = (int32_t)k_f64x2_lane0(fx23), ifx3 = (int32_t)k_f64x2_lane1(fx23);
                    uint32_t uy0_0 = (uint32_t)(int32_t)k_f64x2_lane0(fy01), uy0_1 = (uint32_t)(int32_t)k_f64x2_lane1(fy01);
                    uint32_t uy0_2 = (uint32_t)(int32_t)k_f64x2_lane0(fy23), uy0_3 = (uint32_t)(int32_t)k_f64x2_lane1(fy23);
                    uint32_t uz0_0 = (uint32_t)(int32_t)k_f64x2_lane0(fz01), uz0_1 = (uint32_t)(int32_t)k_f64x2_lane1(fz01);
                    uint32_t uz0_2 = (uint32_t)(int32_t)k_f64x2_lane0(fz23), uz0_3 = (uint32_t)(int32_t)k_f64x2_lane1(fz23);

                    k_v128_t v_rx = k_f32x4_demote_pair(k_f64x2_sub(x01, fx01), k_f64x2_sub(x23, fx23));
                    k_v128_t v_ry = k_f32x4_demote_pair(k_f64x2_sub(y01, fy01), k_f64x2_sub(y23, fy23));
                    k_v128_t v_rz = k_f32x4_demote_pair(k_f64x2_sub(z01, fz01), k_f64x2_sub(z23, fz23));
                    k_v128_t v_rx1 = k_f32x4_sub(v_rx, v_one_f);
                    k_v128_t v_ry1 = k_f32x4_sub(v_ry, v_one_f);
                    k_v128_t v_rz1 = k_f32x4_sub(v_rz, v_one_f);
                    k_v128_t v_alphaX = mc_smoothstep_f32x4(v_rx);
                    k_v128_t v_alphaY = mc_smoothstep_f32x4(v_ry);
                    k_v128_t v_alphaZ = mc_smoothstep_f32x4(v_rz);

                    uint32_t p0_0 = perm[(uint32_t)ifx0 & 255u], p1_0 = perm[(uint32_t)(ifx0 + 1) & 255u];
                    uint32_t p0_1 = perm[(uint32_t)ifx1 & 255u], p1_1 = perm[(uint32_t)(ifx1 + 1) & 255u];
                    uint32_t p0_2 = perm[(uint32_t)ifx2 & 255u], p1_2 = perm[(uint32_t)(ifx2 + 1) & 255u];
                    uint32_t p0_3 = perm[(uint32_t)ifx3 & 255u], p1_3 = perm[(uint32_t)(ifx3 + 1) & 255u];

                    uint32_t xy00_0 = perm[(p0_0 + uy0_0) & 255u], xy01_0 = perm[(p0_0 + uy0_0 + 1u) & 255u];
                    uint32_t xy10_0 = perm[(p1_0 + uy0_0) & 255u], xy11_0 = perm[(p1_0 + uy0_0 + 1u) & 255u];
                    uint32_t xy00_1 = perm[(p0_1 + uy0_1) & 255u], xy01_1 = perm[(p0_1 + uy0_1 + 1u) & 255u];
                    uint32_t xy10_1 = perm[(p1_1 + uy0_1) & 255u], xy11_1 = perm[(p1_1 + uy0_1 + 1u) & 255u];
                    uint32_t xy00_2 = perm[(p0_2 + uy0_2) & 255u], xy01_2 = perm[(p0_2 + uy0_2 + 1u) & 255u];
                    uint32_t xy10_2 = perm[(p1_2 + uy0_2) & 255u], xy11_2 = perm[(p1_2 + uy0_2 + 1u) & 255u];
                    uint32_t xy00_3 = perm[(p0_3 + uy0_3) & 255u], xy01_3 = perm[(p0_3 + uy0_3 + 1u) & 255u];
                    uint32_t xy10_3 = perm[(p1_3 + uy0_3) & 255u], xy11_3 = perm[(p1_3 + uy0_3 + 1u) & 255u];

                    k_v128_t c000 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy00_0 + uz0_0) & 255u], perm[(xy00_1 + uz0_1) & 255u],
                        perm[(xy00_2 + uz0_2) & 255u], perm[(xy00_3 + uz0_3) & 255u], v_rx, v_ry, v_rz);
                    k_v128_t c100 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy10_0 + uz0_0) & 255u], perm[(xy10_1 + uz0_1) & 255u],
                        perm[(xy10_2 + uz0_2) & 255u], perm[(xy10_3 + uz0_3) & 255u], v_rx1, v_ry, v_rz);
                    k_v128_t c010 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy01_0 + uz0_0) & 255u], perm[(xy01_1 + uz0_1) & 255u],
                        perm[(xy01_2 + uz0_2) & 255u], perm[(xy01_3 + uz0_3) & 255u], v_rx, v_ry1, v_rz);
                    k_v128_t c110 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy11_0 + uz0_0) & 255u], perm[(xy11_1 + uz0_1) & 255u],
                        perm[(xy11_2 + uz0_2) & 255u], perm[(xy11_3 + uz0_3) & 255u], v_rx1, v_ry1, v_rz);
                    k_v128_t c001 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy00_0 + uz0_0 + 1u) & 255u], perm[(xy00_1 + uz0_1 + 1u) & 255u],
                        perm[(xy00_2 + uz0_2 + 1u) & 255u], perm[(xy00_3 + uz0_3 + 1u) & 255u], v_rx, v_ry, v_rz1);
                    k_v128_t c101 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy10_0 + uz0_0 + 1u) & 255u], perm[(xy10_1 + uz0_1 + 1u) & 255u],
                        perm[(xy10_2 + uz0_2 + 1u) & 255u], perm[(xy10_3 + uz0_3 + 1u) & 255u], v_rx1, v_ry, v_rz1);
                    k_v128_t c011 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy01_0 + uz0_0 + 1u) & 255u], perm[(xy01_1 + uz0_1 + 1u) & 255u],
                        perm[(xy01_2 + uz0_2 + 1u) & 255u], perm[(xy01_3 + uz0_3 + 1u) & 255u], v_rx, v_ry1, v_rz1);
                    k_v128_t c111 = mc_grad_dot_xz_plus_y_f32x4(
                        perm[(xy11_0 + uz0_0 + 1u) & 255u], perm[(xy11_1 + uz0_1 + 1u) & 255u],
                        perm[(xy11_2 + uz0_2 + 1u) & 255u], perm[(xy11_3 + uz0_3 + 1u) & 255u], v_rx1, v_ry1, v_rz1);

                    k_v128_t val = k_f32x4_mul(v_amp, mc_lerp3_f32x4(
                        v_alphaX, v_alphaY, v_alphaZ, c000, c100, c010, c110, c001, c101, c011, c111));
                    if (accumulate) {
                        k_v128_store(col + iy, k_f32x4_add(k_v128_load(col + iy), val));
                    } else {
                        k_v128_store(col + iy, val);
                    }
                }
                for (; iy < ny; iy++) {
                    double sx = mc_wrap_f64((baseX + (double)sxCol[iy]) * freq) + offsetX;
                    double sy = mc_wrap_f64(((double)(minY + iy * stepY) * yScale) * freq) + offsetY;
                    double sz = mc_wrap_f64((baseZ + (double)szCol[iy]) * freq) + offsetZ;
                    int32_t floorX = mc_floor_f64_i32(sx), floorY = mc_floor_f64_i32(sy), floorZ = mc_floor_f64_i32(sz);
                    float rx = (float)(sx - (double)floorX), rx1 = rx - 1.0f;
                    float ry = (float)(sy - (double)floorY), ry1 = ry - 1.0f;
                    float rz = (float)(sz - (double)floorZ), rz1 = rz - 1.0f;
                    float alphaX = mc_smoothstep_f32(rx), alphaY = mc_smoothstep_f32(ry), alphaZ = mc_smoothstep_f32(rz);
                    uint32_t px0 = perm[(uint32_t)floorX & 255u], px1 = perm[(uint32_t)(floorX + 1) & 255u];
                    uint32_t uy0 = (uint32_t)floorY, uy1 = uy0 + 1u;
                    uint32_t uz0 = (uint32_t)floorZ, uz1 = uz0 + 1u;
                    uint32_t xy00 = perm[(px0 + uy0) & 255u], xy01 = perm[(px0 + uy1) & 255u];
                    uint32_t xy10 = perm[(px1 + uy0) & 255u], xy11 = perm[(px1 + uy1) & 255u];
                    float d000xz, g000y, d100xz, g100y, d010xz, g010y, d110xz, g110y;
                    float d001xz, g001y, d101xz, g101y, d011xz, g011y, d111xz, g111y;
                    mc_grad_xz_y(perm[(xy00 + uz0) & 255u], rx,  rz,  &d000xz, &g000y);
                    mc_grad_xz_y(perm[(xy10 + uz0) & 255u], rx1, rz,  &d100xz, &g100y);
                    mc_grad_xz_y(perm[(xy01 + uz0) & 255u], rx,  rz,  &d010xz, &g010y);
                    mc_grad_xz_y(perm[(xy11 + uz0) & 255u], rx1, rz,  &d110xz, &g110y);
                    mc_grad_xz_y(perm[(xy00 + uz1) & 255u], rx,  rz1, &d001xz, &g001y);
                    mc_grad_xz_y(perm[(xy10 + uz1) & 255u], rx1, rz1, &d101xz, &g101y);
                    mc_grad_xz_y(perm[(xy01 + uz1) & 255u], rx,  rz1, &d011xz, &g011y);
                    mc_grad_xz_y(perm[(xy11 + uz1) & 255u], rx1, rz1, &d111xz, &g111y);
                    float val = amplitude * mc_lerp3_f32(
                        alphaX, alphaY, alphaZ,
                        d000xz + g000y * ry,  d100xz + g100y * ry,
                        d010xz + g010y * ry1, d110xz + g110y * ry1,
                        d001xz + g001y * ry,  d101xz + g101y * ry,
                        d011xz + g011y * ry1, d111xz + g111y * ry1);
                    if (accumulate) col[iy] += val;
                    else col[iy] = val;
                }
            }
        }
    }
}


/* ============================================================================
 * KERNEL 10: wasm_xxhash32
 * Exact standard XXHash32 (used by net.jpountz.lz4.LZ4Block* with seed
 * 0x9747b28c and 28-bit mask `& 0x0FFFFFFF`).
 * Uses i32x4 WASM SIMD128 for the 16-byte parallel accumulator stripe loop.
 * ============================================================================ */

#define XXH_PRIME32_1 2654435761U
#define XXH_PRIME32_2 2246822519U
#define XXH_PRIME32_3 3266489917U
#define XXH_PRIME32_4  668265263U
#define XXH_PRIME32_5  374761393U

static inline uint32_t xxh_rotl32(uint32_t x, uint32_t r) {
    return (x << r) | (x >> (32u - r));
}

static inline uint32_t lz4_read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

KERNEL_EXPORT(wasm_xxhash32)
uint32_t wasm_xxhash32(const uint8_t *src, int32_t len, uint32_t seed) {
    if (len < 0) len = 0;
    const uint8_t *p = src;
    const uint8_t *end = src + (size_t)len;
    uint32_t h32;

    if (len >= 16) {
        const uint8_t *limit = end - 16;
        k_v128_t v = k_i32x4_make(
            (int32_t)(seed + XXH_PRIME32_1 + XXH_PRIME32_2),
            (int32_t)(seed + XXH_PRIME32_2),
            (int32_t)seed,
            (int32_t)(seed - XXH_PRIME32_1)
        );
        const k_v128_t v_p1 = k_i32x4_splat((int32_t)XXH_PRIME32_1);
        const k_v128_t v_p2 = k_i32x4_splat((int32_t)XXH_PRIME32_2);

        do {
            k_v128_t lanes = k_v128_load_u(p);
            v = k_i32x4_add(v, k_i32x4_mul(lanes, v_p2));
            v = k_v128_or(k_i32x4_shl(v, 13), k_u32x4_shr(v, 19));
            v = k_i32x4_mul(v, v_p1);
            p += 16;
        } while (p <= limit);

        h32 = xxh_rotl32((uint32_t)k_i32x4_lane0(v), 1)
            + xxh_rotl32((uint32_t)k_i32x4_lane1(v), 7)
            + xxh_rotl32((uint32_t)k_i32x4_lane2(v), 12)
            + xxh_rotl32((uint32_t)k_i32x4_lane3(v), 18);
    } else {
        h32 = seed + XXH_PRIME32_5;
    }

    h32 += (uint32_t)len;

    while (p + 4 <= end) {
        h32 += lz4_read_u32_le(p) * XXH_PRIME32_3;
        h32 = xxh_rotl32(h32, 17) * XXH_PRIME32_4;
        p += 4;
    }
    while (p < end) {
        h32 += (uint32_t)(*p++) * XXH_PRIME32_5;
        h32 = xxh_rotl32(h32, 11) * XXH_PRIME32_1;
    }

    h32 ^= h32 >> 15;
    h32 *= XXH_PRIME32_2;
    h32 ^= h32 >> 13;
    h32 *= XXH_PRIME32_3;
    h32 ^= h32 >> 16;
    return h32;
}


/* ============================================================================
 * KERNEL 11: wasm_lz4_compress_block
 * Spec-compliant LZ4 block compressor with strict output bounds checking and
 * caller-supplied 4096-entry int32 hash table (zero WASM stack spill!).
 *
 * Returns:
 *   > 0 : compressed byte count written to dst
 *     0 : srcLen == 0, or compressed output did not fit within dstCap
 *   < 0 : invalid arguments
 * ============================================================================ */

#define LZ4_HASH_LOG      12
#define LZ4_HASH_SIZE     (1 << LZ4_HASH_LOG) /* 4096 entries = 16 KB */
#define LZ4_MIN_MATCH     4
#define LZ4_LAST_LITERALS 5
#define LZ4_MF_LIMIT      12
#define LZ4_MAX_DISTANCE  65535

static inline void lz4_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static inline void lz4_copy_no_overlap(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i = 0;
    for (; i + 16u <= n; i += 16u) {
        k_v128_store_u(dst + i, k_v128_load_u(src + i));
    }
    for (; i + 4u <= n; i += 4u) {
        lz4_write_u32_le(dst + i, lz4_read_u32_le(src + i));
    }
    for (; i < n; i++) {
        dst[i] = src[i];
    }
}

static inline uint32_t lz4_hash4(uint32_t seq) {
    return (seq * 2654435761U) >> (32 - LZ4_HASH_LOG);
}

KERNEL_EXPORT(wasm_lz4_compress_block)
int32_t wasm_lz4_compress_block(
    const uint8_t *src, int32_t srcLen,
    uint8_t *dst, int32_t dstCap,
    int32_t *hashTable4096
) {
    if (srcLen < 0 || dstCap < 0) return -1;
    if (srcLen == 0) return 0;

    int32_t op = 0;
    int32_t anchor = 0;

    if (srcLen >= LZ4_MF_LIMIT + 1) {
        /* Clear caller-supplied 4096-entry hash table to -1 via SIMD stores */
        k_v128_t v_neg1 = k_i32x4_splat(-1);
        for (int32_t i = 0; i < LZ4_HASH_SIZE; i += 4) {
            k_v128_store(hashTable4096 + i, v_neg1);
        }

        const int32_t mfLimit = srcLen - LZ4_MF_LIMIT;
        const int32_t matchLimit = srcLen - LZ4_LAST_LITERALS;

        hashTable4096[lz4_hash4(lz4_read_u32_le(src))] = 0;
        int32_t ip = 1;

        for (;;) {
            int32_t ref = -1;
            uint32_t miss = 0;
            /* Search for next match with adaptive step acceleration */
            for (;;) {
                if (ip > mfLimit) goto emit_last_literals;
                uint32_t seq = lz4_read_u32_le(src + ip);
                uint32_t h = lz4_hash4(seq);
                int32_t cand = hashTable4096[h];
                hashTable4096[h] = ip;
                if (cand >= 0 && (ip - cand) <= LZ4_MAX_DISTANCE && lz4_read_u32_le(src + cand) == seq) {
                    ref = cand;
                    break;
                }
                int32_t step = 1 + (int32_t)(miss >> 6);
                miss++;
                ip += step;
            }

            /* Extend match backwards up to anchor */
            while (ip > anchor && ref > 0 && src[ip - 1] == src[ref - 1]) {
                ip--;
                ref--;
            }

            int32_t matchStart = ip;
            int32_t offset = ip - ref;

            /* Extend match forwards up to matchLimit (16-byte SIMD128 fast path) */
            int32_t ip2 = ip + LZ4_MIN_MATCH;
            int32_t ref2 = ref + LZ4_MIN_MATCH;
            while (ip2 + 16 <= matchLimit) {
                uint32_t eqMask = (uint32_t)k_i8x16_bitmask(
                    k_i8x16_eq(k_v128_load_u(src + ip2), k_v128_load_u(src + ref2))
                );
                if (eqMask == 0xFFFFu) {
                    ip2 += 16;
                    ref2 += 16;
                } else {
                    int32_t adv = __builtin_ctz((~eqMask) & 0xFFFFu);
                    ip2 += adv;
                    ref2 += adv;
                    goto match_done;
                }
            }
            while (ip2 + 4 <= matchLimit && lz4_read_u32_le(src + ip2) == lz4_read_u32_le(src + ref2)) {
                ip2 += 4;
                ref2 += 4;
            }
            while (ip2 < matchLimit && src[ip2] == src[ref2]) {
                ip2++;
                ref2++;
            }
        match_done:;
            int32_t matchLen = ip2 - matchStart;

            /* Exact bounds check before writing sequence */
            int32_t litLen = matchStart - anchor;
            int32_t litExtra = (litLen >= 15) ? ((litLen - 15) / 255 + 1) : 0;
            int32_t mlCode = matchLen - LZ4_MIN_MATCH;
            int32_t mlExtra = (mlCode >= 15) ? ((mlCode - 15) / 255 + 1) : 0;
            int32_t seqBytes = 1 + litExtra + litLen + 2 + mlExtra;
            if (op > dstCap - seqBytes) {
                return 0;
            }

            /* Emit token */
            uint8_t litNib = (uint8_t)((litLen >= 15) ? 15 : litLen);
            uint8_t mlNib  = (uint8_t)((mlCode >= 15) ? 15 : mlCode);
            dst[op++] = (uint8_t)((litNib << 4) | mlNib);

            /* Emit extended literal length */
            if (litLen >= 15) {
                int32_t rem = litLen - 15;
                while (rem >= 255) {
                    dst[op++] = 255u;
                    rem -= 255;
                }
                dst[op++] = (uint8_t)rem;
            }

            /* Emit literals */
            if (litLen > 0) {
                lz4_copy_no_overlap(dst + op, src + anchor, (uint32_t)litLen);
                op += litLen;
            }

            /* Emit 16-bit LE match offset */
            dst[op++] = (uint8_t)(offset & 0xFF);
            dst[op++] = (uint8_t)((offset >> 8) & 0xFF);

            /* Emit extended match length */
            if (mlCode >= 15) {
                int32_t rem = mlCode - 15;
                while (rem >= 255) {
                    dst[op++] = 255u;
                    rem -= 255;
                }
                dst[op++] = (uint8_t)rem;
            }

            ip = ip2;
            anchor = ip;
            if (ip > mfLimit) {
                break;
            }
            /* Seed hash table slightly before end of match for better ratio */
            hashTable4096[lz4_hash4(lz4_read_u32_le(src + ip - 2))] = ip - 2;
        }
    }

emit_last_literals:
    {
        int32_t lastLit = srcLen - anchor;
        int32_t lastExtra = (lastLit >= 15) ? ((lastLit - 15) / 255 + 1) : 0;
        int32_t tailBytes = 1 + lastExtra + lastLit;
        if (op > dstCap - tailBytes) {
            return 0;
        }
        uint8_t litNib = (uint8_t)((lastLit >= 15) ? 15 : lastLit);
        dst[op++] = (uint8_t)(litNib << 4);
        if (lastLit >= 15) {
            int32_t rem = lastLit - 15;
            while (rem >= 255) {
                dst[op++] = 255u;
                rem -= 255;
            }
            dst[op++] = (uint8_t)rem;
        }
        if (lastLit > 0) {
            lz4_copy_no_overlap(dst + op, src + anchor, (uint32_t)lastLit);
            op += lastLit;
        }
    }
    return op;
}


/* ============================================================================
 * KERNEL 12: wasm_lz4_decompress_block
 * Safe, strictly bounds-checked LZ4 block decompressor with v128 non-overlap
 * copy and SIMD pattern expansion for offsets 1, 2, 4, 8 (common for air/stone
 * runs, 16-bit blockstate palettes, and 64-bit packed chunk bit-storage).
 *
 * Returns:
 *   >= 0 : exact decompressed byte count written to dst (entire src consumed)
 *     -1 : corrupt, truncated, or dstCap overflow
 * ============================================================================ */

KERNEL_EXPORT(wasm_lz4_decompress_block)
int32_t wasm_lz4_decompress_block(
    const uint8_t *src, int32_t srcLen,
    uint8_t *dst, int32_t dstCap
) {
    if (srcLen < 0 || dstCap < 0) return -1;
    if (srcLen == 0) return 0;

    const uint8_t *ip = src;
    const uint8_t *const srcEnd = src + (size_t)srcLen;
    uint8_t *op = dst;
    uint8_t *const dstEnd = dst + (size_t)dstCap;

    while (ip < srcEnd) {
        uint32_t token = *ip++;
        uint32_t litLen = token >> 4;
        if (litLen == 15u) {
            uint32_t s;
            do {
                if (ip >= srcEnd) return -1;
                s = *ip++;
                litLen += s;
                if (litLen > (uint32_t)dstCap) return -1;
            } while (s == 255u);
        }

        if ((size_t)(srcEnd - ip) < (size_t)litLen || (size_t)(dstEnd - op) < (size_t)litLen) {
            return -1;
        }
        if (litLen > 0u) {
            lz4_copy_no_overlap(op, ip, litLen);
            ip += litLen;
            op += litLen;
        }

        /* End of block: last sequence contains literals only */
        if (ip >= srcEnd) {
            break;
        }

        if ((size_t)(srcEnd - ip) < 2u) {
            return -1;
        }
        uint32_t offset = (uint32_t)ip[0] | ((uint32_t)ip[1] << 8);
        ip += 2;
        if (offset == 0u || (size_t)offset > (size_t)(op - dst)) {
            return -1;
        }

        uint32_t matchLen = (token & 15u) + LZ4_MIN_MATCH;
        if ((token & 15u) == 15u) {
            uint32_t s;
            do {
                if (ip >= srcEnd) return -1;
                s = *ip++;
                matchLen += s;
                if (matchLen > (uint32_t)dstCap) return -1;
            } while (s == 255u);
        }

        if ((size_t)(dstEnd - op) < (size_t)matchLen) {
            return -1;
        }

        const uint8_t *match = op - offset;
        if (offset >= 16u) {
            uint32_t k = 0;
            for (; k + 16u <= matchLen; k += 16u) {
                k_v128_store_u(op + k, k_v128_load_u(match + k));
            }
            for (; k + 4u <= matchLen; k += 4u) {
                lz4_write_u32_le(op + k, lz4_read_u32_le(match + k));
            }
            for (; k < matchLen; k++) {
                op[k] = match[k];
            }
        } else if (offset == 1u) {
            uint8_t b = *match;
            k_v128_t vb = k_i8x16_splat((int8_t)b);
            uint32_t k = 0;
            for (; k + 16u <= matchLen; k += 16u) {
                k_v128_store_u(op + k, vb);
            }
            for (; k < matchLen; k++) {
                op[k] = b;
            }
        } else if (offset == 2u) {
            uint16_t p2 = (uint16_t)match[0] | ((uint16_t)match[1] << 8);
            k_v128_t vp = k_i16x8_splat((int16_t)p2);
            uint32_t k = 0;
            for (; k + 16u <= matchLen; k += 16u) {
                k_v128_store_u(op + k, vp);
            }
            for (; k < matchLen; k++) {
                op[k] = match[k];
            }
        } else if (offset == 4u) {
            uint32_t p4 = lz4_read_u32_le(match);
            k_v128_t vp = k_i32x4_splat((int32_t)p4);
            uint32_t k = 0;
            for (; k + 16u <= matchLen; k += 16u) {
                k_v128_store_u(op + k, vp);
            }
            for (; k < matchLen; k++) {
                op[k] = match[k];
            }
        } else if (offset == 8u) {
            uint64_t p8 = (uint64_t)lz4_read_u32_le(match)
                        | ((uint64_t)lz4_read_u32_le(match + 4) << 32);
            k_v128_t vp = k_i64x2_splat((int64_t)p8);
            uint32_t k = 0;
            for (; k + 16u <= matchLen; k += 16u) {
                k_v128_store_u(op + k, vp);
            }
            for (; k < matchLen; k++) {
                op[k] = match[k];
            }
        } else {
            for (uint32_t k = 0; k < matchLen; k++) {
                op[k] = match[k];
            }
        }
        op += matchLen;
    }

    return (int32_t)(op - dst);
}
