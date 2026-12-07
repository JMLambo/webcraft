/* minecraft-web by chiikabu (https://github.com/chiikabu)
 *
 * OGVP-V7 — 100% SHA-256 Bit-Exact Lossless Ogg-Vorbis Codec
 *   Single-file C99 core + freestanding 0-import WASM32 SIMD128 lazy decoder + 8-thread native encoder.
 *
 * Build targets:
 *   WASM32 SIMD128 decoder (0 imports, freestanding):
 *     zig cc -target wasm32-wasi -mexec-model=reactor -msimd128 -Oz -flto
 *            -DOGVP_V5_WASM -DV5_DECODER_ONLY scripts/ogvp_v7.c ... (+ wasm-opt -Oz --enable-simd)
 *   Native 8-thread encoder + SHA-256 verifier:
 *     zig cc -O3 -std=c99 -DOGVP_V5_ENCODER scripts/ogvp_v7.c -o ogvp_v7_encode[.exe] [-lpthread]
 *
 * Pass 3 Breakthroughs over OGVP-V6 (100% deterministic & SIMD128 bit-exact identical to scalar):
 *   1. Orthogonal 3-Expert Oblique Decision-Tree Forest (fused single-pass WASM32 SIMD128):
 *        res_vq_nz (w_lnz[512]+w_rnz[256]+w_pnz[256] x 80 feats) & res_vq_gt (w_lgt[512]+w_rgt[256]+w_pgt[128] x 48 feats)
 *        via v7_dot3_norm_s / v7_upd3_s; 2-expert res_cls (32+64 x 24) & fl_sb_mag (32+64 x 24) via v7_dot2_norm_s / v7_upd2_s.
 *   2. Mixer clamp lift (4096 -> 8192 scalar & SIMD128 v8192) + P1 max 255 + balanced expert init weights.
 *   3. Stereo-Aware Expert Keys & Stereo-Recycled Dead-Slot Polar/Cross-Channel Physics (rtype == 2).
 *   4. Harmonic Overtones (k/3, 3k, 4k), 2D Time x Freq Occupancy, and Bilinear Physics Features (80 nz / 48 gt).
 *   5. Sign V7: Z_2 sign-flip equivariance on dsgn+dsg2, bf-split w_lsg[64], fused 2nd combiner w_rsg[64].
 *   6. Synchronized 3-Epoch Annealed Corpus-SGD Pass 1 (96 -> 56 -> 32) + L0 deadzone weight shrinkage (qstep=384, dz=260).
 *   7. OGVP7M01 columnar metadata (exact OGVP6M01 layout with dynamic iw_size from WASM).
 */

#ifndef OGVP_V5_FINAL_CORE_H
#define OGVP_V5_FINAL_CORE_H

#include <stdint.h>
#include <stddef.h>
#include <string.h>
#include <stdlib.h>
#if defined(__wasm_simd128__)
#include <wasm_simd128.h>
static inline int32_t v5_hsum4(v128_t v) {
    v128_t s2 = wasm_i32x4_add(v, wasm_i32x4_shuffle(v, v, 2, 3, 0, 1));
    v128_t s1 = wasm_i32x4_add(s2, wasm_i32x4_shuffle(s2, s2, 1, 0, 3, 2));
    return wasm_i32x4_extract_lane(s1, 0);
}
static __attribute__((noinline)) void v5_ar_upd_simd(int32_t *w, const int32_t *f, int n, int32_t dec, int32_t gain) {
    v128_t vdec = wasm_i32x4_splat(dec), vg = wasm_i32x4_splat(gain);
    v128_t vlo = wasm_i32x4_splat(-16384), vhi = wasm_i32x4_splat(16384);
    for (int i = 0; i < n; i += 4) {
        v128_t vw = wasm_v128_load(w + i), vf = wasm_v128_load(f + i);
        v128_t v0 = wasm_i32x4_shr(wasm_i32x4_mul(vw, vdec), 10);
        v128_t dv = wasm_i32x4_shr(wasm_i32x4_mul(vg, vf), 6);
        v0 = wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(v0, dv), vlo), vhi);
        wasm_v128_store(w + i, v0);
    }
}
#endif


#if defined(OGVP_V5_WASM)
#define V6_NOINLINE __attribute__((noinline))
#else
#define V6_NOINLINE
#endif
static V6_NOINLINE void v6_dot_norm_s(const int32_t *w, const int32_t *f, int n, int32_t *out_acc, int32_t *out_norm) {
#if defined(__wasm_simd128__)
    v128_t vacc = wasm_i32x4_const_splat(0), vnorm = wasm_i32x4_const_splat(0);
    for (int i = 0; i < n; i += 4) {
        v128_t vf = wasm_v128_load(f + i);
        vacc  = wasm_i32x4_add(vacc,  wasm_i32x4_mul(wasm_v128_load(w + i), vf));
        vnorm = wasm_i32x4_add(vnorm, wasm_i32x4_mul(vf, vf));
    }
    *out_acc = v5_hsum4(vacc);
    *out_norm += v5_hsum4(vnorm);
#else
    int32_t acc = 0, nrm = *out_norm;
    for (int i = 0; i < n; i++) { acc += w[i] * f[i]; nrm += f[i] * f[i]; }
    *out_acc = acc; *out_norm = nrm;
#endif
}
static V6_NOINLINE void v6_lin_upd_s(int32_t *w, const int32_t *f, int n, int32_t g, int32_t lim) {
    if (g == 0) return;
#if defined(__wasm_simd128__)
    v128_t vg = wasm_i32x4_splat(g), v32 = wasm_i32x4_const_splat(32);
    v128_t vlo = wasm_i32x4_splat(-lim), vhi = wasm_i32x4_splat(lim);
    for (int i = 0; i < n; i += 4) {
        v128_t vw = wasm_v128_load(w + i), vf = wasm_v128_load(f + i);
        v128_t dv = wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_mul(vg, vf), v32), 6);
        vw = wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(vw, dv), vlo), vhi);
        wasm_v128_store(w + i, vw);
    }
#else
    for (int i = 0; i < n; i++) { int32_t v0 = w[i] + ((g * f[i] + 32) >> 6); if (v0 < -lim) v0 = -lim; else if (v0 > lim) v0 = lim; w[i] = v0; }
#endif
}


static V6_NOINLINE void v7_dot2_norm_s(
    const int32_t *w1, const int32_t *w2, const int32_t *f, int n,
    int32_t *o1, int32_t *o2, int32_t *onrm
) {
#if defined(__wasm_simd128__)
    v128_t va1 = wasm_i32x4_const_splat(0), va2 = wasm_i32x4_const_splat(0), vn = wasm_i32x4_const_splat(0);
    for (int i = 0; i < n; i += 4) {
        v128_t vf = wasm_v128_load(f + i);
        va1 = wasm_i32x4_add(va1, wasm_i32x4_mul(wasm_v128_load(w1 + i), vf));
        va2 = wasm_i32x4_add(va2, wasm_i32x4_mul(wasm_v128_load(w2 + i), vf));
        vn  = wasm_i32x4_add(vn,  wasm_i32x4_mul(vf, vf));
    }
    *o1 = v5_hsum4(va1); *o2 = v5_hsum4(va2); *onrm += v5_hsum4(vn);
#else
    int32_t a1 = 0, a2 = 0, nrm = *onrm;
    for (int i = 0; i < n; i++) { int32_t fv = f[i]; a1 += w1[i] * fv; a2 += w2[i] * fv; nrm += fv * fv; }
    *o1 = a1; *o2 = a2; *onrm = nrm;
#endif
}
static V6_NOINLINE void v7_dot3_norm_s(
    const int32_t *w1, const int32_t *w2, const int32_t *w3, const int32_t *f, int n,
    int32_t *o1, int32_t *o2, int32_t *o3, int32_t *onrm
) {
#if defined(__wasm_simd128__)
    v128_t va1 = wasm_i32x4_const_splat(0), va2 = wasm_i32x4_const_splat(0), va3 = wasm_i32x4_const_splat(0), vn = wasm_i32x4_const_splat(0);
    for (int i = 0; i < n; i += 4) {
        v128_t vf = wasm_v128_load(f + i);
        va1 = wasm_i32x4_add(va1, wasm_i32x4_mul(wasm_v128_load(w1 + i), vf));
        va2 = wasm_i32x4_add(va2, wasm_i32x4_mul(wasm_v128_load(w2 + i), vf));
        va3 = wasm_i32x4_add(va3, wasm_i32x4_mul(wasm_v128_load(w3 + i), vf));
        vn  = wasm_i32x4_add(vn,  wasm_i32x4_mul(vf, vf));
    }
    *o1 = v5_hsum4(va1); *o2 = v5_hsum4(va2); *o3 = v5_hsum4(va3); *onrm += v5_hsum4(vn);
#else
    int32_t a1 = 0, a2 = 0, a3 = 0, nrm = *onrm;
    for (int i = 0; i < n; i++) { int32_t fv = f[i]; a1 += w1[i] * fv; a2 += w2[i] * fv; a3 += w3[i] * fv; nrm += fv * fv; }
    *o1 = a1; *o2 = a2; *o3 = a3; *onrm = nrm;
#endif
}
static V6_NOINLINE void v7_upd2_s(int32_t *w1, int32_t *w2, const int32_t *f, int n, int32_t g1, int32_t g2, int32_t lim) {
    if (!g1 && !g2) return;
#if defined(__wasm_simd128__)
    if (g1 && g2) {
        v128_t vg1 = wasm_i32x4_splat(g1), vg2 = wasm_i32x4_splat(g2), v32 = wasm_i32x4_const_splat(32);
        v128_t vlo = wasm_i32x4_splat(-lim), vhi = wasm_i32x4_splat(lim);
        for (int i = 0; i < n; i += 4) {
            v128_t vf = wasm_v128_load(f + i);
            v128_t d1 = wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_mul(vg1, vf), v32), 6);
            wasm_v128_store(w1 + i, wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(wasm_v128_load(w1 + i), d1), vlo), vhi));
            v128_t d2 = wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_mul(vg2, vf), v32), 6);
            wasm_v128_store(w2 + i, wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(wasm_v128_load(w2 + i), d2), vlo), vhi));
        }
        return;
    }
#endif
    if (g1) v6_lin_upd_s(w1, f, n, g1, lim);
    if (g2) v6_lin_upd_s(w2, f, n, g2, lim);
}
static V6_NOINLINE void v7_upd3_s(int32_t *w1, int32_t *w2, int32_t *w3, const int32_t *f, int n, int32_t g1, int32_t g2, int32_t g3, int32_t lim) {
    if (!g1 && !g2 && !g3) return;
#if defined(__wasm_simd128__)
    if (g1 && g2 && g3) {
        v128_t vg1 = wasm_i32x4_splat(g1), vg2 = wasm_i32x4_splat(g2), vg3 = wasm_i32x4_splat(g3), v32 = wasm_i32x4_const_splat(32);
        v128_t vlo = wasm_i32x4_splat(-lim), vhi = wasm_i32x4_splat(lim);
        for (int i = 0; i < n; i += 4) {
            v128_t vf = wasm_v128_load(f + i);
            v128_t d1 = wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_mul(vg1, vf), v32), 6);
            wasm_v128_store(w1 + i, wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(wasm_v128_load(w1 + i), d1), vlo), vhi));
            v128_t d2 = wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_mul(vg2, vf), v32), 6);
            wasm_v128_store(w2 + i, wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(wasm_v128_load(w2 + i), d2), vlo), vhi));
            v128_t d3 = wasm_i32x4_shr(wasm_i32x4_add(wasm_i32x4_mul(vg3, vf), v32), 6);
            wasm_v128_store(w3 + i, wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(wasm_v128_load(w3 + i), d3), vlo), vhi));
        }
        return;
    }
#endif
    if (g1) v6_lin_upd_s(w1, f, n, g1, lim);
    if (g2) v6_lin_upd_s(w2, f, n, g2, lim);
    if (g3) v6_lin_upd_s(w3, f, n, g3, lim);
}

#ifndef V5_STATEMAP
#define V5_STATEMAP   0
#endif
#ifndef V5_TRAIN_W
#define V5_TRAIN_W    1
#endif
#ifndef V5_APM
#define V5_APM        1
#endif
#ifndef V5_PROF
#define V5_PROF       0
#endif
#ifndef V5_NZE
#define V5_NZE        0
#endif
#ifndef V5_FLR
#define V5_FLR        1
#endif
#ifndef V5_PBOUNDS
#define V5_PBOUNDS    1
#endif
#ifndef V5_SIGN_AR
#define V5_SIGN_AR    1
#endif
#ifndef V5_FLOOR1_2D
#define V5_FLOOR1_2D  1
#endif
#ifndef V5_RC14
#define V5_RC14       1
#endif
#ifndef V5_AR_ADDITIVE
#define V5_AR_ADDITIVE 0
#endif
#ifndef V5_STEREO_POLAR
#define V5_STEREO_POLAR 1
#endif
#ifndef V5_SIGN_MDCT
#define V5_SIGN_MDCT    1
#endif
#ifndef V5_BHIST
#define V5_BHIST        0
#endif
#ifndef V5_APM_V2
#define V5_APM_V2       0
#endif
#ifndef V5_MIX2
#define V5_MIX2         1
#endif
#ifndef V5_APM2S
#define V5_APM2S        0
#endif
#ifndef V5_ST_GT
#define V5_ST_GT        1
#endif
#ifndef V5_FAST_ADAPT
#define V5_FAST_ADAPT   0
#endif
#ifndef V5_PERSIST_M5
#define V5_PERSIST_M5   1
#endif
#ifndef V6_RC16
#define V6_RC16         1
#endif
#ifndef V6_SIGN_V4
#define V6_SIGN_V4      1
#endif
#ifndef V6_LIN64
#define V6_LIN64        1
#endif
#ifndef V6_SIGN_NORM
#define V6_SIGN_NORM    1
#endif
#ifndef V6_EXTRA_LIN
#define V6_EXTRA_LIN    1
#endif
#ifndef V6_CSGD_EPOCHS
#define V6_CSGD_EPOCHS  2
#endif
#ifndef V6_EP0
#define V6_EP0          96
#endif
#ifndef V6_EP1
#define V6_EP1          48
#endif
#ifndef V6_P2_LR
#define V6_P2_LR        28
#endif
#ifndef V6_SG_LR
#define V6_SG_LR        4
#endif
#ifndef V6_PRUNE_TINY_PRI
#define V6_PRUNE_TINY_PRI 1
#endif
#ifndef V6_PRI_TOT_MIN
#define V6_PRI_TOT_MIN  12
#endif
#ifndef V6_LAVF_PAGES
#define V6_LAVF_PAGES   1
#endif


#define V5_MAX_CBS        64
#define V5_MAX_FLOORS     8
#define V5_MAX_RESIDUES   8
#define V5_MAX_MAPPINGS   8
#define V5_MAX_MODES      8
#define V5_MAX_CH         4
#define V5_MAX_PARTS      256
#define V5_MAX_BINS       4096
#define V5_MAX_MAGS       24
#define V5_MAX_CLS        16
#define V5_LUT_BITS       10
#define V5_LUT_SIZE       (1 << V5_LUT_BITS)
#if V6_RC16
#define V5_PROB_BITS      16
#elif V5_RC14
#define V5_PROB_BITS      14
#else
#define V5_PROB_BITS      12
#endif
#define V5_PROB_TOT       (1 << V5_PROB_BITS)
#define V5_PROB_HALF      (V5_PROB_TOT >> 1)

/* ===================== Zero-libm Stretch / Squash Log-Odds LUTs ===================== */
static int16_t  g_v5_stretch[V5_PROB_TOT];
static uint16_t g_v5_squash[4097];
static int      g_v5_math_ok = 0;

static double v5_ln(double x) {
    int e = 0; while (x >= 2.0) { x *= 0.5; e++; } while (x < 1.0) { x *= 2.0; e--; }
    double y = (x - 1.0) / (x + 1.0), y2 = y * y, term = y, sum = y;
    for (int k = 3; k <= 21; k += 2) { term *= y2; sum += term / (double)k; }
    return 2.0 * sum + (double)e * 0.69314718055994530942;
}
static double v5_exp(double x) {
    const double LN2 = 0.69314718055994530942;
    int k = (int)(x / LN2 + (x >= 0.0 ? 0.5 : -0.5));
    double r = x - (double)k * LN2, sum = 1.0, term = 1.0;
    for (int i = 1; i <= 14; i++) { term *= r / (double)i; sum += term; }
    while (k > 0) { sum *= 2.0; k--; } while (k < 0) { sum *= 0.5; k++; }
    return sum;
}
static void v5_math_init(void) {
    if (g_v5_math_ok) return;
    g_v5_stretch[0] = -2048;
    for (int p = 1; p < V5_PROB_TOT; p++) {
        double pr = (double)p / (double)V5_PROB_TOT;
        double s = 256.0 * v5_ln(pr / (1.0 - pr));
        int v = (int)(s >= 0.0 ? s + 0.5 : s - 0.5);
        if (v < -2048) v = -2048; if (v > 2048) v = 2048;
        g_v5_stretch[p] = (int16_t)v;
    }
    for (int i = 0; i <= 4096; i++) {
        double x = (double)(i - 2048) / 256.0;
        double pr = 1.0 / (1.0 + v5_exp(-x));
        int q = (int)(pr * (double)V5_PROB_TOT + 0.5);
        if (q < 1) q = 1; if (q >= V5_PROB_TOT) q = V5_PROB_TOT - 1;
        g_v5_squash[i] = (uint16_t)q;
    }
    g_v5_math_ok = 1;
}
static inline int32_t v5_sq12(int x) { if (x < -2048) x = -2048; if (x > 2048) x = 2048; return (int32_t)(g_v5_squash[x + 2048] >> (V5_PROB_BITS - 12)); }
static inline uint16_t v5_squash(int x) {
    if (x < -2048) x = -2048; if (x > 2048) x = 2048;
    return g_v5_squash[x + 2048];
}

#if V5_STATEMAP
/* ===================== PAQ-Style 256-State Bit-History StateTable ===================== */
/* States 0..30: exact bit-history tree up to length 4 (distinguishes 001 vs 100!)
 * States 31..255: (n0, n1, last_bit) compressed non-stationary counter table! */
static uint8_t  g_st_next[256][2];
static uint8_t  g_st_cnt[256];   /* effective observation count 0..32 for mixer gating */
static uint16_t g_st_init[256];  /* initial p0 (0..4095) */
static int      g_st_ok = 0;

static void v5_state_init(void) {
    if (g_st_ok) return;
    /* Build states:
       0: empty
       1..2: len 1 (0, 1)
       3..6: len 2 (00, 01, 10, 11)
       7..14: len 3 (000..111)
       15..30: len 4 (0000..1111)
       31..254: grid of (n0_q in 0..14, n1_q in 0..14) -> 225 states! Wait: 31 + 225 = 256!
       Let's reserve last_bit distinction for moderate counts:
       Grid: for (n0, n1) with n0+n1 >= 5, map to state = 31 + (n0_i * 15 + n1_i) where n0_i, n1_i in 0..14 (cap at 14, halving both on overflow so it tracks non-stationary recency!).
       Wait: even better for audio bursts: keep 1 bit for last_bit when min(n0,n1) > 0:
       n0_i in 0..10 (11 vals), n1_i in 0..9 (10 vals), last_bit in 0..1 -> 220 states (31..250)! */
    int st_n0[256] = {0}, st_n1[256] = {0}, st_lb[256] = {0};
    /* Exact tree 0..30 */
    g_st_cnt[0] = 0; g_st_init[0] = V5_PROB_HALF;
    for (int len = 1; len <= 4; len++) {
        int base = (1 << len) - 1;
        for (int mask = 0; mask < (1 << len); mask++) {
            int id = base + mask;
            int n1 = __builtin_popcount((unsigned)mask);
            int n0 = len - n1;
            st_n0[id] = n0; st_n1[id] = n1; st_lb[id] = mask & 1;
            g_st_cnt[id] = (uint8_t)len;
            /* Slight recency bias toward last bit */
            int num = (n0 * 2 + 1) * 4096;
            int den = (n0 + n1) * 2 + 2;
            int p = num / den;
            if (p < 16) p = 16; else if (p > 4080) p = 4080;
            g_st_init[id] = (uint16_t)p;
        }
    }
    /* Non-stationary (n0_i in 0..10, n1_i in 0..9, lb in 0..1) -> states 31..250 */
    static const int VALS11[11] = {0, 1, 2, 3, 4, 6, 9, 13, 19, 28, 42};
    static const int VALS10[10] = {0, 1, 2, 3, 4, 6, 9, 14, 22, 36};
    for (int i0 = 0; i0 < 11; i0++) {
        for (int i1 = 0; i1 < 10; i1++) {
            for (int lb = 0; lb < 2; lb++) {
                int id = 31 + (i0 * 10 + i1) * 2 + lb;
                int n0 = VALS11[i0], n1 = VALS10[i1];
                st_n0[id] = n0; st_n1[id] = n1; st_lb[id] = lb;
                int tot = n0 + n1;
                g_st_cnt[id] = (uint8_t)(tot > 32 ? 32 : tot);
                int p = ((n0 * 2 + 1) * 4096) / ((n0 + n1) * 2 + 2);
                if (p < 8) p = 8; else if (p > 4088) p = 4088;
                g_st_init[id] = (uint16_t)p;
            }
        }
    }
    /* Helper to quantize (n0, n1, lb) -> 31..250 */
    for (int id = 0; id < 251; id++) {
        for (int b = 0; b < 2; b++) {
            if (id < 15) {
                g_st_next[id][b] = (uint8_t)(id * 2 + 1 + b);
            } else {
                int n0 = st_n0[id] + (b == 0 ? 1 : 0);
                int n1 = st_n1[id] + (b == 1 ? 1 : 0);
                /* Non-stationary decay when opposite bit arrives on a skewed run, or total grows large */
                if (b == 0 && n1 > 2) n1 = (n1 + 1) >> 1;
                if (b == 1 && n0 > 2) n0 = (n0 + 1) >> 1;
                if (n0 > 42 || n1 > 36) { n0 = (n0 * 3) >> 2; n1 = (n1 * 3) >> 2; }
                int b0 = 0, b1 = 0, best0 = 999, best1 = 999;
                for (int k = 0; k < 11; k++) { int d = VALS11[k] - n0; if (d < 0) d = -d; if (d < best0) { best0 = d; b0 = k; } }
                for (int k = 0; k < 10; k++) { int d = VALS10[k] - n1; if (d < 0) d = -d; if (d < best1) { best1 = d; b1 = k; } }
                g_st_next[id][b] = (uint8_t)(31 + (b0 * 10 + b1) * 2 + b);
            }
        }
    }
    for (int id = 251; id < 256; id++) { g_st_next[id][0] = g_st_next[id][1] = 0; g_st_cnt[id] = 0; g_st_init[id] = V5_PROB_HALF; }
    g_st_ok = 1;
}

#else
static inline void v5_state_init(void) {}
#endif

#if V5_PROF
#include <math.h>
enum {
    PC_HDR=0, PC_FL_Y01, PC_FL_MB, PC_FL_SB_MAG, PC_FL_SB_TAIL, PC_FL_SB_SGN,
    PC_RES_CLS, PC_RES_NZ, PC_RES_GT, PC_RES_SGN_REF, PC_RES_SGN_FIRST, PC_RES_FB, PC_CNT
};
static const char *PC_NAMES[PC_CNT] = {
    "hdr+fl_nz", "fl_y01", "fl_mb", "fl_sb_mag", "fl_sb_tail", "fl_sb_sgn",
    "res_cls", "res_vq_nz", "res_vq_gt", "res_vq_sgn_ref", "res_vq_sgn_first", "res_fallback"
};
static int g_p_on = 0, g_p_cat = 0;
static double g_p_bits[PC_CNT];
static uint64_t g_p_cnt[PC_CNT];
static double g_p_log2[V5_PROB_TOT + 1];
static void v5_prof_init(void) { for (int i = 1; i <= V5_PROB_TOT; i++) g_p_log2[i] = -log2((double)i / (double)V5_PROB_TOT); }
static inline void v5_prof_rec(uint16_t p0, int bit) {
    if (!g_p_on) return;
    int pp = bit ? (V5_PROB_TOT - (int)p0) : (int)p0; if (pp < 1) pp = 1;
    g_p_bits[g_p_cat] += g_p_log2[pp]; g_p_cnt[g_p_cat]++;
}
#define PSET(c) do { g_p_cat = (c); } while (0)
#else
#define PSET(c) do {} while (0)
#endif

/* ===================== Ogg CRC32 ===================== */
static uint32_t g_v5_crc[256];
static int g_v5_crc_ok = 0;
static void v5_crc32_init(void) {
    if (g_v5_crc_ok) return;
    for (uint32_t i = 0; i < 256; i++) {
        uint32_t r = i << 24;
        for (int b = 0; b < 8; b++) r = (r & 0x80000000u) ? ((r << 1) ^ 0x04C11DB7u) : (r << 1);
        g_v5_crc[i] = r;
    }
    g_v5_crc_ok = 1;
}
static uint32_t v5_crc32(const uint8_t *data, size_t len) {
    uint32_t crc = 0;
    for (size_t i = 0; i < len; i++) crc = (crc << 8) ^ g_v5_crc[((crc >> 24) ^ data[i]) & 0xFFu];
    return crc;
}

/* ===================== Bit & Range Coder Primitives ===================== */
static inline int v5_ilog(uint32_t x) { int r = 0; while (x > 0) { r++; x >>= 1; } return r; }
static uint32_t v5_lookup1_values(uint32_t entries, uint32_t dims) {
    if (!dims) return 0;
    uint32_t r = 1;
    for (;;) {
        uint64_t p = 1; uint32_t nxt = r + 1; int over = 0;
        for (uint32_t i = 0; i < dims; i++) { p *= nxt; if (p > entries) { over = 1; break; } }
        if (over) break; r = nxt;
    }
    return r;
}
static uint32_t v5_revbits(uint32_t v, int n) { uint32_t r = 0; for (int i = 0; i < n; i++) { r = (r << 1) | (v & 1u); v >>= 1; } return r; }
static double v5_float32_unpack(uint32_t val) {
    int32_t mant = (int32_t)(val & 0x1FFFFFu); if (val & 0x80000000u) mant = -mant;
    int32_t exp = (int32_t)((val & 0x7FE00000u) >> 21) - 788;
    double d = (double)mant; while (exp > 0) { d *= 2.0; exp--; } while (exp < 0) { d *= 0.5; exp++; }
    return d;
}

typedef struct { const uint8_t *data; size_t nbytes; size_t bitpos; } V5BR;
static inline void v5_br_init(V5BR *br, const uint8_t *d, size_t n) { br->data = d; br->nbytes = n; br->bitpos = 0; }
static inline uint32_t v5_br_peek32(const V5BR *br) {
    size_t bi = br->bitpos >> 3; uint32_t bo = (uint32_t)(br->bitpos & 7); uint64_t v = 0;
    for (int k = 0; k < 5; k++) if (bi + (size_t)k < br->nbytes) v |= ((uint64_t)br->data[bi + (size_t)k]) << (k * 8);
    return (uint32_t)(v >> bo);
}
static inline uint32_t v5_br_read(V5BR *br, int n) {
    if (!n) return 0;
    uint32_t v = v5_br_peek32(br); br->bitpos += (size_t)n;
    return (n == 32) ? v : (v & ((1u << n) - 1u));
}

typedef struct { uint8_t *buf; size_t cap; size_t byte_pos; uint64_t acc; int acc_bits; } V5BW;
static inline void v5_bw_init(V5BW *bw, uint8_t *b, size_t c) { bw->buf = b; bw->cap = c; bw->byte_pos = 0; bw->acc = 0; bw->acc_bits = 0; }
static inline void v5_bw_write(V5BW *bw, uint32_t bits, int n) {
    if (!n) return;
    bw->acc |= ((uint64_t)(bits & (n == 32 ? 0xFFFFFFFFu : ((1u << n) - 1u)))) << bw->acc_bits;
    bw->acc_bits += n;
    while (bw->acc_bits >= 8) { if (bw->byte_pos < bw->cap) bw->buf[bw->byte_pos] = (uint8_t)(bw->acc & 0xFFu); bw->byte_pos++; bw->acc >>= 8; bw->acc_bits -= 8; }
}
static inline size_t v5_bw_finish(V5BW *bw) {
    if (bw->acc_bits > 0) { if (bw->byte_pos < bw->cap) bw->buf[bw->byte_pos] = (uint8_t)(bw->acc & 0xFFu); bw->byte_pos++; bw->acc = 0; bw->acc_bits = 0; }
    return bw->byte_pos;
}

typedef struct { uint8_t *buf; size_t cap; size_t pos; uint64_t low; uint32_t range; uint8_t cache; uint32_t cache_size; } V5RC;
static inline void v5_rc_init(V5RC *rc, uint8_t *b, size_t c) { rc->buf = b; rc->cap = c; rc->pos = 0; rc->low = 0; rc->range = 0xFFFFFFFFu; rc->cache = 0; rc->cache_size = 1; }
static inline void v5_rc_shift(V5RC *rc) {
    if ((uint32_t)rc->low < 0xFF000000u || (rc->low >> 32) != 0) {
        uint8_t tmp = rc->cache;
        do { if (rc->pos < rc->cap) rc->buf[rc->pos] = (uint8_t)(tmp + (uint8_t)(rc->low >> 32)); rc->pos++; tmp = 0xFFu; } while (--rc->cache_size != 0);
        rc->cache = (uint8_t)((uint32_t)rc->low >> 24);
    }
    rc->cache_size++; rc->low = (uint64_t)((uint32_t)rc->low << 8);
}
static inline void v5_rc_enc(V5RC *rc, uint16_t p0, int bit) {
#if V5_PROF
    v5_prof_rec(p0, bit);
#endif
    uint32_t bound = (rc->range >> V5_PROB_BITS) * (uint32_t)p0;
    if (bit == 0) rc->range = bound; else { rc->low += bound; rc->range -= bound; }
    while (rc->range < 0x01000000u) { rc->range <<= 8; v5_rc_shift(rc); }
}
static inline size_t v5_rc_finish(V5RC *rc) { for (int i = 0; i < 5; i++) v5_rc_shift(rc); return rc->pos; }

typedef struct { const uint8_t *buf; size_t len; size_t pos; uint32_t range; uint32_t code; } V5RD;
static inline void v5_rd_init(V5RD *rc, const uint8_t *b, size_t l) {
    rc->buf = b; rc->len = l; rc->pos = 0; rc->range = 0xFFFFFFFFu; rc->code = 0;
    for (int i = 0; i < 5; i++) rc->code = (rc->code << 8) | (rc->pos < rc->len ? rc->buf[rc->pos++] : 0u);
}
static inline int v5_rd_dec(V5RD *rc, uint16_t p0) {
    uint32_t bound = (rc->range >> V5_PROB_BITS) * (uint32_t)p0;
    int bit;
    if (rc->code < bound) { rc->range = bound; bit = 0; } else { rc->range -= bound; rc->code -= bound; bit = 1; }
    while (rc->range < 0x01000000u) { rc->range <<= 8; rc->code = (rc->code << 8) | (rc->pos < rc->len ? rc->buf[rc->pos++] : 0u); }
    return bit;
}
typedef struct { V5RC rc; V5RD rd; } V5Coder;
static inline int v5_bit(V5Coder *c, uint16_t p0, int bit, int is_enc) {
    if (is_enc) { v5_rc_enc(&c->rc, p0, bit); return bit; } else { return v5_rd_dec(&c->rd, p0); }
}

/* ===================== Vorbis Setup Structures ===================== */
typedef struct { uint32_t cw; uint8_t len; uint16_t sym; } V5Slow;
typedef struct { uint32_t allowed_mask; int32_t child[V5_MAX_MAGS]; } V5TrieNode;
typedef struct { uint8_t sign_mask[8]; } V5Leaf;

typedef struct {
    int idx, dims, entries, used, max_len, lookup_type, radix;
    uint8_t *lengths; uint32_t *codewords;
    uint32_t *lut;
    V5Slow *slow; int slow_count; int *slow_head; int *slow_next;
    int factored, n_mags, interleave_sign, is_int_vals;
    uint8_t digit_to_mag[64]; int8_t digit_to_sign[64];
    uint8_t ms_to_digit[V5_MAX_MAGS][2];
    int32_t mag_abs_val[V5_MAX_MAGS], max_abs_val;
    uint8_t mag_has_sign[V5_MAX_MAGS];
    V5TrieNode *trie; int trie_count, trie_cap;
    V5Leaf *leaves; int leaf_count, leaf_cap;
    int cls_factored, cls_radix;
    V5TrieNode *cls_trie; int cls_trie_count, cls_trie_cap;
    uint16_t *used_syms; uint16_t *sym_to_used_idx;
} V5CB;

typedef struct {
    int partitions, pclasses[32], class_dims[16], class_subclasses[16], class_masterbooks[16], subclass_books[16][8], mult, vbits;
    int range, x_count, x_list[65], lo_nb[65], hi_nb[65], x_order[65];
} V5Floor1;

typedef struct { uint16_t min_l1, max_l1, min_mx, max_mx; uint8_t valid; } V5PBound;
typedef struct {
    int type, begin, end, part_size, classifications, classbook, books[64][8], max_pass;
    uint8_t cls_npass[64], cls_last_pass[64]; V5PBound bounds[V5_MAX_CLS];
} V5Res;
typedef struct { int submaps, coupling_steps, coupling_mag[16], coupling_ang[16], mux[V5_MAX_CH], floors[16], residues[16]; } V5Map;
typedef struct {
    int channels; uint32_t rate; int blocksize[2];
    int cb_count; V5CB cbs[V5_MAX_CBS];
    int floor_count; V5Floor1 floors[V5_MAX_FLOORS];
    int res_count; V5Res residues[V5_MAX_RESIDUES];
    int map_count; V5Map mappings[V5_MAX_MAPPINGS];
    int mode_count, mode_bits, mode_bf[V5_MAX_MODES], mode_map[V5_MAX_MODES];
    uint8_t stereo_polar_strict;
} V5Setup;

static void v5_setup_free(V5Setup *s) {
    for (int i = 0; i < s->cb_count; i++) {
        V5CB *cb = &s->cbs[i];
        free(cb->lengths); free(cb->codewords); free(cb->lut); free(cb->slow_head); free(cb->slow); free(cb->slow_next);
        free(cb->trie); free(cb->leaves); free(cb->cls_trie); free(cb->used_syms); free(cb->sym_to_used_idx);
    }
    memset(s, 0, sizeof(*s));
}
static int v5_add_trie(V5TrieNode **arr, int *cnt, int *cap) {
    if (*cnt >= *cap) { *cap = *cap ? (*cap * 2) : 64; *arr = (V5TrieNode *)realloc(*arr, (size_t)(*cap) * sizeof(V5TrieNode)); }
    int id = (*cnt)++; (*arr)[id].allowed_mask = 0;
    for (int k = 0; k < V5_MAX_MAGS; k++) (*arr)[id].child[k] = -1;
    return id;
}
static int v5_add_leaf(V5CB *cb) {
    if (cb->leaf_count >= cb->leaf_cap) { cb->leaf_cap = cb->leaf_cap ? cb->leaf_cap * 2 : 64; cb->leaves = (V5Leaf *)realloc(cb->leaves, (size_t)cb->leaf_cap * sizeof(V5Leaf)); }
    int id = cb->leaf_count++; memset(&cb->leaves[id], 0, sizeof(V5Leaf)); return id;
}
static void v5_build_huff(V5CB *cb) {
    uint32_t marker[33] = {0};
    cb->codewords = (uint32_t *)calloc((size_t)cb->entries, sizeof(uint32_t));
    cb->used_syms = (uint16_t *)malloc((size_t)(cb->used + 1) * sizeof(uint16_t));
    cb->sym_to_used_idx = (uint16_t *)malloc((size_t)cb->entries * sizeof(uint16_t));
    memset(cb->sym_to_used_idx, 0xFF, (size_t)cb->entries * sizeof(uint16_t));
    int ucnt = 0, single = -1;
    for (int i = 0; i < cb->entries; i++) if (cb->lengths[i]) { cb->used_syms[ucnt] = (uint16_t)i; cb->sym_to_used_idx[i] = (uint16_t)ucnt; ucnt++; single = i; }
    if (ucnt == 1) cb->codewords[single] = 0;
    else if (ucnt > 1) {
        for (int u = 0; u < ucnt; u++) {
            int i = cb->used_syms[u], l = cb->lengths[i]; uint32_t entry = marker[l];
            cb->codewords[i] = v5_revbits(entry, l);
            for (int j = l; j >= 1; j--) { if (marker[j] & 1u) { marker[j] = (j == 1) ? (marker[1] + 1u) : (marker[j - 1] << 1); break; } marker[j]++; }
            for (int j = l + 1; j <= 32; j++) { if ((marker[j] >> 1) == entry) { entry = marker[j]; marker[j] = marker[j - 1] << 1; } else break; }
        }
    }
    cb->lut = NULL; cb->slow_head = NULL; cb->slow = NULL; cb->slow_next = NULL; cb->slow_count = 0;
#ifndef V5_DECODER_ONLY
    if (ucnt > 0) {
        cb->lut = (uint32_t *)calloc(V5_LUT_SIZE, sizeof(uint32_t));
        cb->slow_head = (int *)malloc(V5_LUT_SIZE * sizeof(int));
        for (int i = 0; i < V5_LUT_SIZE; i++) cb->slow_head[i] = -1;
        int scap = 0; for (int u = 0; u < ucnt; u++) if (cb->lengths[cb->used_syms[u]] > V5_LUT_BITS) scap++;
        if (scap) { cb->slow = (V5Slow *)malloc((size_t)scap * sizeof(V5Slow)); cb->slow_next = (int *)malloc((size_t)scap * sizeof(int)); }
        for (int u = 0; u < ucnt; u++) {
            int i = cb->used_syms[u], l = cb->lengths[i]; uint32_t cw = cb->codewords[i];
            if (l <= V5_LUT_BITS) { uint32_t step = 1u << l, val = ((uint32_t)i << 8) | (uint32_t)l; for (uint32_t f = cw; f < V5_LUT_SIZE; f += step) cb->lut[f] = val; }
            else { int id = cb->slow_count++; uint32_t pref = cw & (V5_LUT_SIZE - 1); cb->slow[id].cw = cw; cb->slow[id].len = (uint8_t)l; cb->slow[id].sym = (uint16_t)i; cb->slow_next[id] = cb->slow_head[pref]; cb->slow_head[pref] = id; }
        }
    }
#endif
}
static inline int v5_huff_dec(const V5CB *cb, V5BR *br) {
    uint32_t peek = v5_br_peek32(br); uint32_t lv = cb->lut[peek & (V5_LUT_SIZE - 1)];
    if (lv) { br->bitpos += (lv & 0xFFu); return (int)(lv >> 8); }
    int id = cb->slow_head[peek & (V5_LUT_SIZE - 1)];
    while (id >= 0) { const V5Slow *e = &cb->slow[id]; uint32_t mask = (e->len == 32) ? 0xFFFFFFFFu : ((1u << e->len) - 1u); if ((peek & mask) == e->cw) { br->bitpos += e->len; return (int)e->sym; } id = cb->slow_next[id]; }
    return -1;
}
static void v5_build_lattice(V5CB *cb, const double *vals, int radix) {
    cb->factored = 0; cb->interleave_sign = 0; cb->is_int_vals = 1; cb->max_abs_val = 0;
    if (cb->lookup_type != 1 || radix <= 1 || radix > 64 || cb->dims <= 0 || cb->dims > 8) return;
    double abs_list[64]; int n_mags = 0, grp_cnt[64] = {0}, grp_d[64][2]; double grp_v[64][2];
    for (int d = 0; d < radix; d++) {
        double v = vals[d], av = v < 0 ? -v : v; int found = -1;
        for (int m = 0; m < n_mags; m++) { double df = abs_list[m] - av; if (df < 0) df = -df; if (df < 1e-4) { found = m; break; } }
        if (found < 0) { if (n_mags >= V5_MAX_MAGS) return; found = n_mags++; abs_list[found] = av; }
        if (grp_cnt[found] >= 2) return;
        grp_d[found][grp_cnt[found]] = d; grp_v[found][grp_cnt[found]] = v; grp_cnt[found]++;
    }
    int order[V5_MAX_MAGS]; for (int i = 0; i < n_mags; i++) order[i] = i;
    for (int i = 0; i < n_mags; i++) for (int j = i + 1; j < n_mags; j++) if (abs_list[order[j]] < abs_list[order[i]]) { int t = order[i]; order[i] = order[j]; order[j] = t; }
    cb->n_mags = n_mags; memset(cb->ms_to_digit, 0, sizeof(cb->ms_to_digit)); memset(cb->mag_abs_val, 0, sizeof(cb->mag_abs_val)); memset(cb->mag_has_sign, 0, sizeof(cb->mag_has_sign));
    for (int m_id = 0; m_id < n_mags; m_id++) {
        int g = order[m_id]; int32_t iv = (int32_t)(abs_list[g] + 0.5); double err = abs_list[g] - (double)iv; if (err < 0) err = -err;
        if (err > 1e-3) cb->is_int_vals = 0;
        cb->mag_abs_val[m_id] = iv; if (iv > cb->max_abs_val) cb->max_abs_val = iv;
        if (grp_cnt[g] == 1) { int d = grp_d[g][0]; cb->digit_to_mag[d] = (uint8_t)m_id; cb->digit_to_sign[d] = -1; cb->ms_to_digit[m_id][0] = cb->ms_to_digit[m_id][1] = (uint8_t)d; cb->mag_has_sign[m_id] = 0; }
        else { int d0 = grp_d[g][0], d1 = grp_d[g][1], dn = (grp_v[g][0] < grp_v[g][1]) ? d0 : d1, dp = (grp_v[g][0] < grp_v[g][1]) ? d1 : d0;
               cb->digit_to_mag[dn] = (uint8_t)m_id; cb->digit_to_sign[dn] = 0; cb->digit_to_mag[dp] = (uint8_t)m_id; cb->digit_to_sign[dp] = 1;
               cb->ms_to_digit[m_id][0] = (uint8_t)dn; cb->ms_to_digit[m_id][1] = (uint8_t)dp; cb->mag_has_sign[m_id] = 1; }
    }
    cb->trie = NULL; cb->trie_count = cb->trie_cap = 0; cb->leaves = NULL; cb->leaf_count = cb->leaf_cap = 0;
    v5_add_trie(&cb->trie, &cb->trie_count, &cb->trie_cap);
    for (int u = 0; u < cb->used; u++) {
        int sym = cb->used_syms[u], t = sym, mags[8]; int8_t sgns[8];
        for (int dm = 0; dm < cb->dims; dm++) { int dig = t % radix; t /= radix; mags[dm] = cb->digit_to_mag[dig]; sgns[dm] = cb->digit_to_sign[dig]; }
        int node = 0;
        for (int dm = 0; dm < cb->dims; dm++) {
            int mg = mags[dm]; cb->trie[node].allowed_mask |= (1u << mg);
            if (dm < cb->dims - 1) { if (cb->trie[node].child[mg] < 0) cb->trie[node].child[mg] = v5_add_trie(&cb->trie, &cb->trie_count, &cb->trie_cap); node = cb->trie[node].child[mg]; }
            else { if (cb->trie[node].child[mg] < 0) cb->trie[node].child[mg] = v5_add_leaf(cb); int lf = cb->trie[node].child[mg]; for (int k = 0; k < cb->dims; k++) { if (sgns[k] == 0) cb->leaves[lf].sign_mask[k] |= 1u; else if (sgns[k] == 1) cb->leaves[lf].sign_mask[k] |= 2u; } }
        }
    }
    int can_il = 1;
    for (int u = 0; u < cb->used; u++) {
        int sym = cb->used_syms[u], t = sym, mags[8]; for (int dm = 0; dm < cb->dims; dm++) { mags[dm] = cb->digit_to_mag[t % radix]; t /= radix; }
        int node = 0; for (int dm = 0; dm < cb->dims - 1; dm++) node = cb->trie[node].child[mags[dm]];
        int lf = cb->trie[node].child[mags[cb->dims - 1]];
        for (int dm = 0; dm < cb->dims; dm++) if (cb->leaves[lf].sign_mask[dm] != (cb->mag_has_sign[mags[dm]] ? 3u : 0u)) { can_il = 0; break; }
        if (!can_il) break;
    }
    cb->interleave_sign = can_il; cb->factored = 1;
}
static void v5_build_class_trie(V5CB *cb, int classifications) {
    if (cb->cls_factored || classifications <= 1 || classifications > V5_MAX_MAGS || cb->dims <= 0 || cb->dims > 8) return;
    cb->cls_radix = classifications; cb->cls_trie = NULL; cb->cls_trie_count = cb->cls_trie_cap = 0;
    v5_add_trie(&cb->cls_trie, &cb->cls_trie_count, &cb->cls_trie_cap);
    for (int u = 0; u < cb->used; u++) {
        int sym = cb->used_syms[u], t = sym, digs[8]; for (int k = cb->dims - 1; k >= 0; k--) { digs[k] = t % classifications; t /= classifications; }
        int node = 0;
        for (int k = 0; k < cb->dims; k++) {
            int d = digs[k]; cb->cls_trie[node].allowed_mask |= (1u << d);
            if (k < cb->dims - 1) { if (cb->cls_trie[node].child[d] < 0) cb->cls_trie[node].child[d] = v5_add_trie(&cb->cls_trie, &cb->cls_trie_count, &cb->cls_trie_cap); node = cb->cls_trie[node].child[d]; }
        }
    }
    cb->cls_factored = 1;
}
static int v5_setup_parse(V5Setup *s, const uint8_t *ident, size_t ilen, const uint8_t *setup, size_t slen) {
    v5_math_init(); v5_crc32_init(); v5_state_init();
    memset(s, 0, sizeof(*s));
    if (ilen != 30 || memcmp(ident, "\x01vorbis", 7) != 0 || slen < 10 || memcmp(setup, "\x05vorbis", 7) != 0) return -1;
    s->channels = ident[11];
    s->rate = (uint32_t)ident[12] | ((uint32_t)ident[13] << 8) | ((uint32_t)ident[14] << 16) | ((uint32_t)ident[15] << 24);
    uint8_t bs = ident[28]; s->blocksize[0] = 1 << (bs & 0x0Fu); s->blocksize[1] = 1 << ((bs >> 4) & 0x0Fu);
    V5BR br; v5_br_init(&br, setup + 7, slen - 7);
    s->cb_count = (int)v5_br_read(&br, 8) + 1;
    for (int ci = 0; ci < s->cb_count; ci++) {
        V5CB *cb = &s->cbs[ci]; cb->idx = ci; if (v5_br_read(&br, 24) != 0x564342u) return -2;
        cb->dims = (int)v5_br_read(&br, 16); cb->entries = (int)v5_br_read(&br, 24);
        cb->lengths = (uint8_t *)calloc((size_t)cb->entries, 1);
        if (!v5_br_read(&br, 1)) { int sp = (int)v5_br_read(&br, 1); for (int i = 0; i < cb->entries; i++) if (!sp || v5_br_read(&br, 1)) cb->lengths[i] = (uint8_t)(v5_br_read(&br, 5) + 1); }
        else { int cl = (int)v5_br_read(&br, 5) + 1, ce = 0; while (ce < cb->entries) { int num = (int)v5_br_read(&br, v5_ilog((uint32_t)(cb->entries - ce))); for (int k = 0; k < num && ce < cb->entries; k++) cb->lengths[ce++] = (uint8_t)cl; cl++; } }
        for (int i = 0; i < cb->entries; i++) if (cb->lengths[i]) { cb->used++; if (cb->lengths[i] > cb->max_len) cb->max_len = cb->lengths[i]; }
        cb->lookup_type = (int)v5_br_read(&br, 4); double vals[64]; cb->radix = 0;
        if (cb->lookup_type == 1 || cb->lookup_type == 2) {
            double fmin = v5_float32_unpack(v5_br_read(&br, 32)), fdelta = v5_float32_unpack(v5_br_read(&br, 32));
            int vb = (int)v5_br_read(&br, 4) + 1; v5_br_read(&br, 1);
            uint32_t lv = (cb->lookup_type == 1) ? v5_lookup1_values((uint32_t)cb->entries, (uint32_t)cb->dims) : (uint32_t)(cb->entries * cb->dims);
            if (cb->lookup_type == 1) cb->radix = (int)lv;
            for (uint32_t k = 0; k < lv; k++) { uint32_t m = v5_br_read(&br, vb); if (cb->lookup_type == 1 && k < 64) vals[k] = fmin + (double)m * fdelta; }
        }
        v5_build_huff(cb); if (cb->lookup_type == 1 && cb->radix <= 64) v5_build_lattice(cb, vals, cb->radix);
    }
    int tc = (int)v5_br_read(&br, 6) + 1; for (int i = 0; i < tc; i++) v5_br_read(&br, 16);
    s->floor_count = (int)v5_br_read(&br, 6) + 1;
    static const int RT[4] = {256, 128, 86, 64};
    for (int fi = 0; fi < s->floor_count; fi++) {
        if (v5_br_read(&br, 16) != 1) return -3;
        V5Floor1 *fl = &s->floors[fi]; fl->partitions = (int)v5_br_read(&br, 5);
        int mc = -1; for (int i = 0; i < fl->partitions; i++) { fl->pclasses[i] = (int)v5_br_read(&br, 4); if (fl->pclasses[i] > mc) mc = fl->pclasses[i]; }
        for (int c = 0; c <= mc; c++) {
            fl->class_dims[c] = (int)v5_br_read(&br, 3) + 1; fl->class_subclasses[c] = (int)v5_br_read(&br, 2);
            fl->class_masterbooks[c] = fl->class_subclasses[c] ? (int)v5_br_read(&br, 8) : -1;
            for (int k = 0; k < (1 << fl->class_subclasses[c]); k++) fl->subclass_books[c][k] = (int)v5_br_read(&br, 8) - 1;
        }
        fl->mult = (int)v5_br_read(&br, 2) + 1; int rb = (int)v5_br_read(&br, 4);
        fl->range = RT[fl->mult - 1]; fl->vbits = v5_ilog((uint32_t)(fl->range - 1));
        fl->x_list[0] = 0; fl->x_list[1] = 1 << rb; int xc = 2;
        for (int i = 0; i < fl->partitions; i++) for (int k = 0; k < fl->class_dims[fl->pclasses[i]]; k++) fl->x_list[xc++] = (int)v5_br_read(&br, rb);
        fl->x_count = xc;
        for (int i = 0; i < xc; i++) fl->x_order[i] = i;
        for (int i = 0; i < xc; i++) for (int j = i + 1; j < xc; j++) if (fl->x_list[fl->x_order[j]] < fl->x_list[fl->x_order[i]]) { int t = fl->x_order[i]; fl->x_order[i] = fl->x_order[j]; fl->x_order[j] = t; }
        for (int i = 2; i < xc; i++) {
            int lo = 0, hi = 1, bx_lo = -1, bx_hi = 1000000;
            for (int j = 0; j < i; j++) { if (fl->x_list[j] < fl->x_list[i] && fl->x_list[j] > bx_lo) { bx_lo = fl->x_list[j]; lo = j; } if (fl->x_list[j] > fl->x_list[i] && fl->x_list[j] < bx_hi) { bx_hi = fl->x_list[j]; hi = j; } }
            fl->lo_nb[i] = lo; fl->hi_nb[i] = hi;
        }
    }
    s->res_count = (int)v5_br_read(&br, 6) + 1;
    for (int ri = 0; ri < s->res_count; ri++) {
        V5Res *res = &s->residues[ri]; res->type = (int)v5_br_read(&br, 16);
        res->begin = (int)v5_br_read(&br, 24); res->end = (int)v5_br_read(&br, 24);
        res->part_size = (int)v5_br_read(&br, 24) + 1; res->classifications = (int)v5_br_read(&br, 6) + 1;
        res->classbook = (int)v5_br_read(&br, 8);
        uint8_t casc[64];
        for (int c = 0; c < res->classifications; c++) { uint8_t lo = (uint8_t)v5_br_read(&br, 3), hi = v5_br_read(&br, 1) ? (uint8_t)v5_br_read(&br, 5) : 0; casc[c] = (uint8_t)((hi << 3) | lo); }
        res->max_pass = 0;
        for (int c = 0; c < res->classifications; c++) { int np = 0, lp = 0; for (int p = 0; p < 8; p++) { if (casc[c] & (1u << p)) { res->books[c][p] = (int)v5_br_read(&br, 8); if (p + 1 > res->max_pass) res->max_pass = p + 1; np++; lp = p; } else res->books[c][p] = -1; } res->cls_npass[c] = (uint8_t)np; res->cls_last_pass[c] = (uint8_t)lp; }
        v5_build_class_trie(&s->cbs[res->classbook], res->classifications);
    }
    s->map_count = (int)v5_br_read(&br, 6) + 1;
    for (int mi = 0; mi < s->map_count; mi++) {
        V5Map *mp = &s->mappings[mi]; if (v5_br_read(&br, 16) != 0) return -4;
        mp->submaps = v5_br_read(&br, 1) ? (int)v5_br_read(&br, 4) + 1 : 1;
        mp->coupling_steps = v5_br_read(&br, 1) ? (int)v5_br_read(&br, 8) + 1 : 0;
        int chb = v5_ilog((uint32_t)(s->channels - 1));
        for (int k = 0; k < mp->coupling_steps; k++) { mp->coupling_mag[k] = (int)v5_br_read(&br, chb); mp->coupling_ang[k] = (int)v5_br_read(&br, chb); }
        v5_br_read(&br, 2);
        for (int c = 0; c < s->channels; c++) mp->mux[c] = (mp->submaps > 1) ? (int)v5_br_read(&br, 4) : 0;
        for (int sm = 0; sm < mp->submaps; sm++) { v5_br_read(&br, 8); mp->floors[sm] = (int)v5_br_read(&br, 8); mp->residues[sm] = (int)v5_br_read(&br, 8); }
    }
    s->mode_count = (int)v5_br_read(&br, 6) + 1; s->mode_bits = v5_ilog((uint32_t)(s->mode_count - 1));
    for (int i = 0; i < s->mode_count; i++) { s->mode_bf[i] = (int)v5_br_read(&br, 1); v5_br_read(&br, 32); s->mode_map[i] = (int)v5_br_read(&br, 8); }
    if (v5_br_read(&br, 1) != 1) return -5;
    return 0;
}

static inline int v5_render_point(int x0, int y0, int x1, int y1, int X) {
    int dy = y1 - y0, adx = x1 - x0, ady = dy < 0 ? -dy : dy;
    int off = (ady * (X - x0)) / adx;
    return dy < 0 ? (y0 - off) : (y0 + off);
}
static inline int v5_fl1_sym_to_y(int sym, int pred, int range) {
    if (sym == 0) return pred;
    int hiroom = range - pred, loroom = pred, room = (hiroom < loroom ? hiroom : loroom) * 2;
    if (sym >= room) return (hiroom > loroom) ? (sym - loroom + pred) : (pred - sym + hiroom - 1);
    return (sym & 1) ? (pred - ((sym + 1) >> 1)) : (pred + (sym >> 1));
}
static inline int v5_fl1_y_to_sym(int y, int pred, int range) {
    if (y == pred) return 0;
    int hiroom = range - pred, loroom = pred;
    if (y > pred) { int d = y - pred; return (d <= loroom) ? (d * 2) : (d + loroom); }
    else          { int d = pred - y; return (d <= hiroom) ? (d * 2 - 1) : (d + hiroom - 1); }
}
static void v5_render_floor(const V5Floor1 *fl, const int Y[65], const uint8_t step2[65], int n_half, uint8_t *out) {
    int hx = 0, hy = Y[0] * fl->mult; if (hy > 255) hy = 255; out[0] = (uint8_t)hy;
    for (int i = 1; i < fl->x_count; i++) {
        int id = fl->x_order[i]; if (!step2[id]) continue;
        int x1 = fl->x_list[id], y1 = Y[id] * fl->mult; if (y1 > 255) y1 = 255; if (x1 > n_half) x1 = n_half;
        int dx = x1 - hx;
        for (int x = hx; x < x1; x++) { int y = (dx > 0) ? (hy + ((y1 - hy) * (x - hx)) / dx) : hy; if (y < 0) y = 0; else if (y > 255) y = 255; out[x] = (uint8_t)y; }
        hx = x1; hy = y1;
    }
    for (int x = hx; x < n_half; x++) out[x] = (uint8_t)hy;
}

/* ===================== V5.3 Context Layout ===================== */
#define P5_HDR      0       /* 64 */
#define P5_FL_MISC  64      /* 512 */
#define P5_FL_MB    576     /* 4096 */
#define P5_FL_SBC   4672    /* 2048 */
#define P5_FL_SBF   6720    /* 8192 */
#define P5_FL_EG    14912   /* 4096 */
#define P5_CLS_C    19008   /* 1024 */
#define P5_CLS_F    20032   /* 8192 */
#define P5_VQC_NZ   28224   /* 8192 */
#define P5_VQF1_NZ  36416   /* 65536 */
#define P5_VQF2_NZ  101952  /* 32768 */
#define P5_VQC_GT   134720  /* 8192 */
#define P5_VQF_GT   142912  /* 32768 (expanded for vq_cls + stereo |M| headroom!) */
#define P5_SGN      175680  /* 4096 */
#define P5_PB_NZ    179776  /* 8192 */
#define P5_PB_GT    187968  /* 4096 */
#define P5_FL_SGN   192064  /* 2048 */
#define P5_TOTAL    194112

#if V5_STATEMAP
#define D5_MUL 2   /* 2x larger tables in LESS total RAM (1B/ctx vs 3B/ctx)! */
#else
#define D5_MUL 1
#endif

#define D5_BIN_SZ   (16384 * D5_MUL)
#define D5_LOC_SZ   (65536 * D5_MUL)
#define D5_TMP_SZ   (65536 * D5_MUL)
#define D5_GT_SZ    (32768 * D5_MUL)
#define D5_CLS_SZ   (16384 * D5_MUL)
#define D5_FL_SZ    (32768 * D5_MUL)
#define D5_BP_SZ    (32768 * D5_MUL)
#define D5_GT2_SZ   (16384 * D5_MUL)
#define D5_SGN_SZ   (32768 * D5_MUL)
#define D5_PM_SZ    (65536 * D5_MUL)
#define D5_HARM_SZ  (32768 * D5_MUL)
#define D5_GT3_SZ   (32768 * D5_MUL)
#define D5_GT4_SZ   (32768 * D5_MUL)
#define D5_FLS_SZ   (16384 * D5_MUL)
#define D5_FLMB_SZ  (16384 * D5_MUL)
#define D5_CLS2_SZ  (32768 * D5_MUL)
#define D5_SGB_SZ   (32768 * D5_MUL)
#define D5_FLY_SZ   (8192  * D5_MUL)
#define D5_FL2_SZ   (32768 * D5_MUL)
#define D5_FLEG_SZ  (16384 * D5_MUL)
#define D5_PB_SZ    (32768 * D5_MUL)
#define D5_FLR_SZ   (32768 * D5_MUL)
#define D5_CLS3_SZ  (32768 * D5_MUL)
#define D5_NZ_EXT   0
#define D5_GT_EXT   0
#define D5_SGN2_SZ  (32768 * D5_MUL)
#define D5_BH_SZ    0
#define D5_PP_SZ    0

#define D5_OFF_LOC  (D5_BIN_SZ)
#define D5_OFF_TMP  (D5_OFF_LOC  + D5_LOC_SZ)
#define D5_OFF_GT   (D5_OFF_TMP  + D5_TMP_SZ)
#define D5_OFF_CLS  (D5_OFF_GT   + D5_GT_SZ)
#define D5_OFF_FL   (D5_OFF_CLS  + D5_CLS_SZ)
#define D5_OFF_BP   (D5_OFF_FL   + D5_FL_SZ)
#define D5_OFF_GT2  (D5_OFF_BP   + D5_BP_SZ)
#define D5_OFF_SGN  (D5_OFF_GT2  + D5_GT2_SZ)
#define D5_OFF_PM   (D5_OFF_SGN  + D5_SGN_SZ)
#define D5_OFF_HARM (D5_OFF_PM   + D5_PM_SZ)
#define D5_OFF_GT3  (D5_OFF_HARM + D5_HARM_SZ)
#define D5_OFF_GT4  (D5_OFF_GT3  + D5_GT3_SZ)
#define D5_OFF_FLS  (D5_OFF_GT4  + D5_GT4_SZ)
#define D5_OFF_FLMB (D5_OFF_FLS  + D5_FLS_SZ)
#define D5_OFF_CLS2 (D5_OFF_FLMB + D5_FLMB_SZ)
#define D5_OFF_SGB  (D5_OFF_CLS2 + D5_CLS2_SZ)
#define D5_OFF_FLY  (D5_OFF_SGB  + D5_SGB_SZ)
#define D5_OFF_FL2  (D5_OFF_FLY  + D5_FLY_SZ)
#define D5_OFF_FLEG (D5_OFF_FL2  + D5_FL2_SZ)
#define D5_OFF_PB   (D5_OFF_FLEG + D5_FLEG_SZ)
#define D5_OFF_FLR  (D5_OFF_PB   + D5_PB_SZ)
#define D5_OFF_CLS3 (D5_OFF_FLR  + D5_FLR_SZ)
#define D5_OFF_NZE  (D5_OFF_CLS3 + D5_CLS3_SZ)
#define D5_OFF_GTE  (D5_OFF_NZE  + D5_NZ_EXT)
#define D5_OFF_SG2  (D5_OFF_GTE  + D5_GT_EXT)
#define D5_OFF_BH   (D5_OFF_SG2  + D5_SGN2_SZ)
#define D5_OFF_PP   (D5_OFF_BH   + D5_BH_SZ)
#define D5_ALL_SZ   (D5_OFF_PP   + D5_PP_SZ)

/* StateMap model IDs (one adaptive 256-entry probability map per dynamic model!) */
enum {
    SM_BIN=0, SM_LOC, SM_TMP, SM_GT, SM_CLS, SM_FL, SM_BP, SM_GT2, SM_SGN,
    SM_PM, SM_HARM, SM_GT3, SM_GT4, SM_FLS, SM_FLMB, SM_CLS2, SM_SGB,
    SM_FLY, SM_FL2, SM_FLEG, SM_PB, SM_FLR, SM_CLS3, SM_NZE, SM_GTE, SM_SG2, SM_BH, SM_PP, SM_COUNT
};

#define APM_NZ_N   64
#define APM_GT_N   32
#define APM_SGN_N  32
#define APM_CLS_N  32
#define APM_FL_N   32

#define W_NZ_IN   (12 + 3)
#define W_NZ_PAD  16
#define W_GT_IN   (7  + 3)
#define W_GT_PAD  12
#define W_CLS_IN  (5  + 2)
#define W_FL_IN   (4  + 2)
#define W_FLS_IN  (3  + (V6_LIN64 ? 1 : 0))
#define W_SGN_IN  7
#define V6_LNZ_K  512
#define V6_LNZ_F  80
#define V6_LGT_K  512
#define V6_LGT_F  48
#define V6_LCL_K  32
#define V6_LCL_F  24
#define V6_LFL_K  32
#define V6_LFL_F  24
#define V6_LFS_K  16
#define V6_LFS_F  12
#define V6_LSG_K  64
#define V6_LSG_F  16
#define V6_LSR_K  16
#define V6_LSR_F  12
#define V6_LFT_K  16
#define V6_LFT_F  12
#define V7_RNZ_K  256
#define V7_RGT_K  256
#define V7_PNZ_K  256
#define V7_PGT_K  128
#define V7_RCL_K  64
#define V7_RFL_K  64
#define V7_RSG_K  64

typedef struct {
    int16_t w_nz[1024][W_NZ_IN];
    int16_t w_nz2[512][W_NZ_IN];
    int16_t w_gt[1024][W_GT_IN];
    int16_t w_gt2[256][W_GT_IN];
    int16_t w_cls[256][W_CLS_IN];
    int16_t w_fl[256][W_FL_IN];
    int16_t w_sgn[256][W_SGN_IN];
    int16_t w_lnz[V6_LNZ_K][V6_LNZ_F]; uint8_t w_lnz_ok[V6_LNZ_K];
    int16_t w_lgt[V6_LGT_K][V6_LGT_F]; uint8_t w_lgt_ok[V6_LGT_K];
    int16_t w_lcl[V6_LCL_K][V6_LCL_F]; uint8_t w_lcl_ok[V6_LCL_K];
    int16_t w_lfl[V6_LFL_K][V6_LFL_F]; uint8_t w_lfl_ok[V6_LFL_K];
    int16_t w_lfs[V6_LFS_K][V6_LFS_F]; uint8_t w_lfs_ok[V6_LFS_K];
    int16_t w_lsg[V6_LSG_K][V6_LSG_F]; uint8_t w_lsg_ok[V6_LSG_K];
    int16_t w_lsr[V6_LSR_K][V6_LSR_F]; uint8_t w_lsr_ok[V6_LSR_K];
    int16_t w_lft[V6_LFT_K][V6_LFT_F]; uint8_t w_lft_ok[V6_LFT_K];
    int16_t w_rnz[V7_RNZ_K][V6_LNZ_F]; uint8_t w_rnz_ok[V7_RNZ_K];
    int16_t w_rgt[V7_RGT_K][V6_LGT_F]; uint8_t w_rgt_ok[V7_RGT_K];
    int16_t w_pnz[V7_PNZ_K][V6_LNZ_F]; uint8_t w_pnz_ok[V7_PNZ_K];
    int16_t w_pgt[V7_PGT_K][V6_LGT_F]; uint8_t w_pgt_ok[V7_PGT_K];
    int16_t w_rcl[V7_RCL_K][V6_LCL_F]; uint8_t w_rcl_ok[V7_RCL_K];
    int16_t w_rfl[V7_RFL_K][V6_LFL_F]; uint8_t w_rfl_ok[V7_RFL_K];
    int16_t w_rsg[V7_RSG_K][V6_LSG_F]; uint8_t w_rsg_ok[V7_RSG_K];
    int valid;
} V5InitW;

#define V5_IW_RAW_BYTES (1024*W_NZ_IN + 512*W_NZ_IN + 1024*W_GT_IN + 256*W_GT_IN + 256*W_CLS_IN + 256*W_FL_IN + 256*W_SGN_IN   + (V6_LIN64 ? (V6_LNZ_K*(V6_LNZ_F+1) + V6_LGT_K*(V6_LGT_F+1) + V6_LCL_K*(V6_LCL_F+1) + V6_LFL_K*(V6_LFL_F+1) + V6_LFS_K*(V6_LFS_F+1)) : 0)   + (V6_SIGN_NORM ? (V6_LSG_K*(V6_LSG_F+1)) : 0)   + (V6_EXTRA_LIN ? (V6_LSR_K*(V6_LSR_F+1) + V6_LFT_K*(V6_LFT_F+1)) : 0) + V7_RNZ_K*(V6_LNZ_F+1) + V7_RGT_K*(V6_LGT_F+1) + V7_PNZ_K*(V6_LNZ_F+1) + V7_PGT_K*(V6_LGT_F+1) + V7_RCL_K*(V6_LCL_F+1) + V7_RFL_K*(V6_LFL_F+1) + V7_RSG_K*(V6_LSG_F+1))

static inline uint8_t v6_ps8(int16_t v)    { if (v > -260 && v < 260) return 128; int q = ((int)v + (v>=0?192:-192))/384; if(q<-127)q=-127; else if(q>127)q=127; return (uint8_t)(q+128); }
static inline int16_t v6_us8(uint8_t b)    { return (int16_t)(((int)b - 128) * 128); }
static inline uint8_t v6_ps8_16(int16_t v) { int q = ((int)v + (v>=0?8:-8))/16;    if(q<-127)q=-127; else if(q>127)q=127; return (uint8_t)(q+128); }
static inline int16_t v6_us8_16(uint8_t b) { return (int16_t)(((int)b - 128) * 16); }

static void v5_iw_pack(const V5InitW *iw, uint8_t *out) {
    size_t p = 0;
    #define P1(v) do { int q = ((int)(v) + 16) >> 5; if (q < 1) q = 1; else if (q > 255) q = 255; out[p++] = (uint8_t)q; } while(0)
    for (int a = 0; a < 1024; a++) for (int k = 0; k < W_NZ_IN; k++) P1(iw->w_nz[a][k]);
    for (int a = 0; a < 512;  a++) for (int k = 0; k < W_NZ_IN; k++) P1(iw->w_nz2[a][k]);
    for (int a = 0; a < 1024; a++) for (int k = 0; k < W_GT_IN; k++) P1(iw->w_gt[a][k]);
    for (int a = 0; a < 256;  a++) for (int k = 0; k < W_GT_IN; k++) P1(iw->w_gt2[a][k]);
    for (int a = 0; a < 256;  a++) for (int k = 0; k < W_CLS_IN; k++) P1(iw->w_cls[a][k]);
    for (int a = 0; a < 256;  a++) for (int k = 0; k < W_FL_IN; k++) P1(iw->w_fl[a][k]);
    for (int a = 0; a < 256;  a++) for (int k = 0; k < W_SGN_IN; k++) P1(iw->w_sgn[a][k]);
#if V6_LIN64
    memcpy(out + p, iw->w_lnz_ok, V6_LNZ_K); p += V6_LNZ_K;
    memcpy(out + p, iw->w_lgt_ok, V6_LGT_K); p += V6_LGT_K;
    memcpy(out + p, iw->w_lcl_ok, V6_LCL_K); p += V6_LCL_K;
    memcpy(out + p, iw->w_lfl_ok, V6_LFL_K); p += V6_LFL_K;
    memcpy(out + p, iw->w_lfs_ok, V6_LFS_K); p += V6_LFS_K;
#endif
#if V6_SIGN_NORM
    memcpy(out + p, iw->w_lsg_ok, V6_LSG_K); p += V6_LSG_K;
#endif
#if V6_EXTRA_LIN
    memcpy(out + p, iw->w_lsr_ok, V6_LSR_K); p += V6_LSR_K;
    memcpy(out + p, iw->w_lft_ok, V6_LFT_K); p += V6_LFT_K;
    memcpy(out + p, iw->w_rnz_ok, V7_RNZ_K); p += V7_RNZ_K;
    memcpy(out + p, iw->w_rgt_ok, V7_RGT_K); p += V7_RGT_K;
    memcpy(out + p, iw->w_pnz_ok, V7_PNZ_K); p += V7_PNZ_K;
    memcpy(out + p, iw->w_pgt_ok, V7_PGT_K); p += V7_PGT_K;
    memcpy(out + p, iw->w_rcl_ok, V7_RCL_K); p += V7_RCL_K;
    memcpy(out + p, iw->w_rfl_ok, V7_RFL_K); p += V7_RFL_K;
    memcpy(out + p, iw->w_rsg_ok, V7_RSG_K); p += V7_RSG_K;
#endif
#if V6_LIN64
    for (int a = 0; a < V6_LNZ_K; a++) for (int k=0;k<V6_LNZ_F;k++) out[p++] = iw->w_lnz_ok[a] ? v6_ps8(iw->w_lnz[a][k]) : 128;
    for (int a = 0; a < V6_LGT_K; a++) for (int k=0;k<V6_LGT_F;k++) out[p++] = iw->w_lgt_ok[a] ? v6_ps8(iw->w_lgt[a][k]) : 128;
    for (int a = 0; a < V6_LCL_K; a++) for (int k=0;k<V6_LCL_F;k++) out[p++] = iw->w_lcl_ok[a] ? v6_ps8(iw->w_lcl[a][k]) : 128;
    for (int a = 0; a < V6_LFL_K; a++) for (int k=0;k<V6_LFL_F;k++) out[p++] = iw->w_lfl_ok[a] ? v6_ps8(iw->w_lfl[a][k]) : 128;
    for (int a = 0; a < V6_LFS_K; a++) for (int k=0;k<V6_LFS_F;k++) out[p++] = iw->w_lfs_ok[a] ? v6_ps8(iw->w_lfs[a][k]) : 128;
#endif
#if V6_SIGN_NORM
    for (int a = 0; a < V6_LSG_K; a++) for (int k=0;k<V6_LSG_F;k++) out[p++] = iw->w_lsg_ok[a] ? v6_ps8_16(iw->w_lsg[a][k]) : 128;
#endif
#if V6_EXTRA_LIN
    for (int a = 0; a < V6_LSR_K; a++) for (int k=0;k<V6_LSR_F;k++) out[p++] = iw->w_lsr_ok[a] ? v6_ps8(iw->w_lsr[a][k]) : 128;
    for (int a = 0; a < V6_LFT_K; a++) for (int k=0;k<V6_LFT_F;k++) out[p++] = iw->w_lft_ok[a] ? v6_ps8(iw->w_lft[a][k]) : 128;
    for (int a = 0; a < V7_RNZ_K; a++) for (int k=0;k<V6_LNZ_F;k++) out[p++] = iw->w_rnz_ok[a] ? v6_ps8(iw->w_rnz[a][k]) : 128;
    for (int a = 0; a < V7_RGT_K; a++) for (int k=0;k<V6_LGT_F;k++) out[p++] = iw->w_rgt_ok[a] ? v6_ps8(iw->w_rgt[a][k]) : 128;
    for (int a = 0; a < V7_PNZ_K; a++) for (int k=0;k<V6_LNZ_F;k++) out[p++] = iw->w_pnz_ok[a] ? v6_ps8(iw->w_pnz[a][k]) : 128;
    for (int a = 0; a < V7_PGT_K; a++) for (int k=0;k<V6_LGT_F;k++) out[p++] = iw->w_pgt_ok[a] ? v6_ps8(iw->w_pgt[a][k]) : 128;
    for (int a = 0; a < V7_RCL_K; a++) for (int k=0;k<V6_LCL_F;k++) out[p++] = iw->w_rcl_ok[a] ? v6_ps8(iw->w_rcl[a][k]) : 128;
    for (int a = 0; a < V7_RFL_K; a++) for (int k=0;k<V6_LFL_F;k++) out[p++] = iw->w_rfl_ok[a] ? v6_ps8(iw->w_rfl[a][k]) : 128;
    for (int a = 0; a < V7_RSG_K; a++) for (int k=0;k<V6_LSG_F;k++) out[p++] = iw->w_rsg_ok[a] ? v6_ps8_16(iw->w_rsg[a][k]) : 128;
#endif
    #undef P1
}
static V6_NOINLINE void v6_unpack_w5(const uint8_t **pp, int16_t *dst, int n) {
    const uint8_t *in = *pp;
    for (int i = 0; i < n; i++) dst[i] = (int16_t)((int)in[i] << 5);
    *pp = in + n;
}
static V6_NOINLINE void v6_unpack_wt(const uint8_t **pp, int16_t *dst, int n, int step) {
    const uint8_t *in = *pp;
    for (int i = 0; i < n; i++) dst[i] = (int16_t)(((int)in[i] - 128) * step);
    *pp = in + n;
}
static void v5_iw_unpack(const uint8_t *in, V5InitW *iw) {
    const uint8_t *p = in;
    v6_unpack_w5(&p, &iw->w_nz[0][0],  1024 * W_NZ_IN);
    v6_unpack_w5(&p, &iw->w_nz2[0][0],  512 * W_NZ_IN);
    v6_unpack_w5(&p, &iw->w_gt[0][0],  1024 * W_GT_IN);
    v6_unpack_w5(&p, &iw->w_gt2[0][0],  256 * W_GT_IN);
    v6_unpack_w5(&p, &iw->w_cls[0][0],  256 * W_CLS_IN);
    v6_unpack_w5(&p, &iw->w_fl[0][0],   256 * W_FL_IN);
    v6_unpack_w5(&p, &iw->w_sgn[0][0],  256 * W_SGN_IN);
#if V6_LIN64
    memcpy(iw->w_lnz_ok, p, V6_LNZ_K); p += V6_LNZ_K;
    memcpy(iw->w_lgt_ok, p, V6_LGT_K); p += V6_LGT_K;
    memcpy(iw->w_lcl_ok, p, V6_LCL_K); p += V6_LCL_K;
    memcpy(iw->w_lfl_ok, p, V6_LFL_K); p += V6_LFL_K;
    memcpy(iw->w_lfs_ok, p, V6_LFS_K); p += V6_LFS_K;
#endif
#if V6_SIGN_NORM
    memcpy(iw->w_lsg_ok, p, V6_LSG_K); p += V6_LSG_K;
#endif
#if V6_EXTRA_LIN
    memcpy(iw->w_lsr_ok, p, V6_LSR_K); p += V6_LSR_K;
    memcpy(iw->w_lft_ok, p, V6_LFT_K); p += V6_LFT_K;
    memcpy(iw->w_rnz_ok, p, V7_RNZ_K); p += V7_RNZ_K;
    memcpy(iw->w_rgt_ok, p, V7_RGT_K); p += V7_RGT_K;
    memcpy(iw->w_pnz_ok, p, V7_PNZ_K); p += V7_PNZ_K;
    memcpy(iw->w_pgt_ok, p, V7_PGT_K); p += V7_PGT_K;
    memcpy(iw->w_rcl_ok, p, V7_RCL_K); p += V7_RCL_K;
    memcpy(iw->w_rfl_ok, p, V7_RFL_K); p += V7_RFL_K;
    memcpy(iw->w_rsg_ok, p, V7_RSG_K); p += V7_RSG_K;
#endif
#if V6_LIN64
    v6_unpack_wt(&p, &iw->w_lnz[0][0], V6_LNZ_K * V6_LNZ_F, 384);
    v6_unpack_wt(&p, &iw->w_lgt[0][0], V6_LGT_K * V6_LGT_F, 384);
    v6_unpack_wt(&p, &iw->w_lcl[0][0], V6_LCL_K * V6_LCL_F, 384);
    v6_unpack_wt(&p, &iw->w_lfl[0][0], V6_LFL_K * V6_LFL_F, 384);
    v6_unpack_wt(&p, &iw->w_lfs[0][0], V6_LFS_K * V6_LFS_F, 384);
#endif
#if V6_SIGN_NORM
    v6_unpack_wt(&p, &iw->w_lsg[0][0], V6_LSG_K * V6_LSG_F, 16);
#endif
#if V6_EXTRA_LIN
    v6_unpack_wt(&p, &iw->w_lsr[0][0], V6_LSR_K * V6_LSR_F, 384);
    v6_unpack_wt(&p, &iw->w_lft[0][0], V6_LFT_K * V6_LFT_F, 384);
    v6_unpack_wt(&p, &iw->w_rnz[0][0], V7_RNZ_K * V6_LNZ_F, 384);
    v6_unpack_wt(&p, &iw->w_rgt[0][0], V7_RGT_K * V6_LGT_F, 384);
    v6_unpack_wt(&p, &iw->w_pnz[0][0], V7_PNZ_K * V6_LNZ_F, 384);
    v6_unpack_wt(&p, &iw->w_pgt[0][0], V7_PGT_K * V6_LGT_F, 384);
    v6_unpack_wt(&p, &iw->w_rcl[0][0], V7_RCL_K * V6_LCL_F, 384);
    v6_unpack_wt(&p, &iw->w_rfl[0][0], V7_RFL_K * V6_LFL_F, 384);
    v6_unpack_wt(&p, &iw->w_rsg[0][0], V7_RSG_K * V6_LSG_F, 16);
#endif
    iw->valid = 1;
}

typedef struct {
    uint16_t prob[P5_TOTAL];
    uint8_t  cnt[P5_TOTAL];
#if V5_STATEMAP
    uint8_t  dstate[D5_ALL_SZ];
    uint16_t smap[SM_COUNT][256];
#else
    uint16_t dprob[D5_ALL_SZ];
    uint8_t  dcnt[D5_ALL_SZ];
#endif
    uint32_t *tz;
    uint32_t *to;
    int rate_shift;
    int32_t w_nz[1024][W_NZ_PAD];
    int32_t w_nz2[512][W_NZ_PAD];
    int32_t w_gt[1024][W_GT_PAD];
    int32_t w_gt2[256][W_GT_PAD];
    int32_t w_lnz[V6_LNZ_K][V6_LNZ_F]; uint32_t lnz_seen[V6_LNZ_K];
    int32_t w_lgt[V6_LGT_K][V6_LGT_F]; uint32_t lgt_seen[V6_LGT_K];
    int32_t w_lcl[V6_LCL_K][V6_LCL_F]; uint32_t lcl_seen[V6_LCL_K];
    int32_t w_lfl[V6_LFL_K][V6_LFL_F]; uint32_t lfl_seen[V6_LFL_K];
    int32_t w_lfs[V6_LFS_K][V6_LFS_F]; uint32_t lfs_seen[V6_LFS_K];
    int32_t w_lsg[V6_LSG_K][V6_LSG_F]; uint32_t lsg_seen[V6_LSG_K];
    int32_t w_lsr[V6_LSR_K][V6_LSR_F]; uint32_t lsr_seen[V6_LSR_K];
    int32_t w_lft[V6_LFT_K][V6_LFT_F]; uint32_t lft_seen[V6_LFT_K];
    int32_t w_rnz[V7_RNZ_K][V6_LNZ_F]; uint32_t rnz_seen[V7_RNZ_K];
    int32_t w_rgt[V7_RGT_K][V6_LGT_F]; uint32_t rgt_seen[V7_RGT_K];
    int32_t w_pnz[V7_PNZ_K][V6_LNZ_F]; uint32_t pnz_seen[V7_PNZ_K];
    int32_t w_pgt[V7_PGT_K][V6_LGT_F]; uint32_t pgt_seen[V7_PGT_K];
    int32_t w_rcl[V7_RCL_K][V6_LCL_F]; uint32_t rcl_seen[V7_RCL_K];
    int32_t w_rfl[V7_RFL_K][V6_LFL_F]; uint32_t rfl_seen[V7_RFL_K];
    int32_t w_rsg[V7_RSG_K][V6_LSG_F]; uint32_t rsg_seen[V7_RSG_K];
    int csgd_lr;
    int32_t w_cls[256][W_CLS_IN];
    int32_t w_fl[256][W_FL_IN];
    int32_t w_fls[128][W_FLS_IN];
    int32_t w_sgn[256][W_SGN_IN];
    uint16_t apm_nz[APM_NZ_N][33];
    uint16_t apm_gt[APM_GT_N][33];
    uint16_t apm_sgn[APM_SGN_N][33];
    uint16_t apm_cls[APM_CLS_N][33];
    uint16_t apm_fl[APM_FL_N][33];
} V5Model;

typedef struct {
    int prev_y0[V5_MAX_CH], prev_y1[V5_MAX_CH], prev_nz[V5_MAX_CH];
    int prev_Y[2][V5_MAX_CH][65];
    int prev_pred[2][V5_MAX_CH][65];
    uint8_t has_prev_Y[2][V5_MAX_CH];
    uint8_t prev_fl_mb[2][V5_MAX_CH][32];
    uint8_t prev_fl_sb[2][V5_MAX_CH][64];
    uint8_t prev2_fl_sb[2][V5_MAX_CH][64];
    int8_t  prev_fl_sb_sgn[2][V5_MAX_CH][64];
    uint8_t cur_fl_curve[V5_MAX_CH][V5_MAX_BINS];
    uint8_t prev_fl_curve[2][V5_MAX_CH][V5_MAX_BINS];
    uint8_t prev2_fl_curve[2][V5_MAX_CH][V5_MAX_BINS];
    uint16_t prev_frame_nz[2][V5_MAX_RESIDUES];
    uint8_t prev_part_cls[2][V5_MAX_RESIDUES][V5_MAX_CH][V5_MAX_PARTS];
    uint8_t prev2_part_cls[2][V5_MAX_RESIDUES][V5_MAX_CH][V5_MAX_PARTS];
    uint16_t prev_part_l1[2][V5_MAX_RESIDUES][V5_MAX_CH][V5_MAX_PARTS];
    uint8_t prev_frame_mag[2][V5_MAX_RESIDUES][V5_MAX_BINS];
    uint8_t prev2_frame_mag[2][V5_MAX_RESIDUES][V5_MAX_BINS];
    uint8_t prev_pass_mask[2][V5_MAX_RESIDUES][V5_MAX_BINS];
    int8_t  prev_frame_sgn[2][V5_MAX_RESIDUES][V5_MAX_BINS];
    int8_t  prev2_frame_sgn[2][V5_MAX_RESIDUES][V5_MAX_BINS];
    int16_t prev_frame_val[2][V5_MAX_RESIDUES][V5_MAX_BINS];
    int16_t cur_val[V5_MAX_BINS];
    uint8_t ema_t[2][V5_MAX_RESIDUES][V5_MAX_BINS];
    int8_t  cur_fv[V5_MAX_BINS + 448];
    int8_t  pf_fv_alt[2][V5_MAX_RESIDUES][V5_MAX_BINS + 448];
    int32_t persist_m5_ang[2][V5_MAX_RESIDUES][12];
    uint8_t persist_m5_ang_ok[2][V5_MAX_RESIDUES];
    uint8_t cur_mag[V5_MAX_BINS];
    uint8_t cur_pass_mask[V5_MAX_BINS];
    uint8_t prev_pass_mag[V5_MAX_BINS];
    int8_t  cur_sgn[V5_MAX_BINS];
    int8_t  last_sgn[V5_MAX_BINS];
    uint8_t part_cls[V5_MAX_CH][V5_MAX_PARTS];
    int32_t persist_m5[2][V5_MAX_RESIDUES][12];
    uint8_t persist_m5_ok[2][V5_MAX_RESIDUES];
} V5Frame;

typedef struct { V5Model model; V5Frame frame; } V5Work;

/* Unified dynamic context get/count/update (switches cleanly between dprob+dcnt and 1B StateMap!) */
#if V5_STATEMAP
static inline uint16_t v5_dget(const V5Model *m, int sm, int dctx) { return m->smap[sm][m->dstate[dctx]]; }
static inline uint32_t v5_dcnt(const V5Model *m, int dctx)         { return g_st_cnt[m->dstate[dctx]]; }
static inline void v5_dupd(V5Model *m, int sm, int dctx, int bit) {
    uint8_t st = m->dstate[dctx];
    int p = (int)m->smap[sm][st];
    int tgt = bit ? 0 : V5_PROB_TOT;
    p += (tgt - p) >> 6;
    if (p < 1) p = 1; else if (p >= V5_PROB_TOT) p = V5_PROB_TOT - 1;
    m->smap[sm][st] = (uint16_t)p;
    m->dstate[dctx] = g_st_next[st][bit];
}
#else
#if V5_FAST_ADAPT
static const uint16_t V5_DYN_RATE[16] = { 640, 384, 280, 220, 180, 152, 132, 117, 105, 95, 87, 80, 74, 69, 65, 61 };
#else
static const uint16_t V5_DYN_RATE[16] = { 512, 341, 256, 205, 171, 146, 128, 114, 102, 93, 85, 79, 73, 68, 64, 60 };
#endif
static inline uint16_t v5_dget(const V5Model *m, int sm, int dctx) { (void)sm; return m->dprob[dctx]; }
static inline uint32_t v5_dcnt(const V5Model *m, int dctx)         { return m->dcnt[dctx]; }
static inline void v5_dupd(V5Model *m, int sm, int dctx, int bit) {
    (void)sm;
    int p = (int)m->dprob[dctx]; uint32_t c = m->dcnt[dctx];
    if (c < 16) { int tgt = bit ? 0 : V5_PROB_TOT; p += ((tgt - p) * (int)V5_DYN_RATE[c]) >> 10; }
    else { int sh = (V5_FAST_ADAPT ? ((c < 96) ? 4 : 5) : ((c < 64) ? 4 : 5)); if (bit == 0) p += (V5_PROB_TOT - p) >> sh; else p -= p >> sh; }
    if (p < 1) p = 1; else if (p >= V5_PROB_TOT) p = V5_PROB_TOT - 1;
    m->dprob[dctx] = (uint16_t)p;
    if (c < 255) m->dcnt[dctx] = (uint8_t)(c + 1);
}
#endif

static void v5_apm_init(uint16_t (*tbl)[33], int n) {
    for (int c = 0; c < n; c++) for (int i = 0; i <= 32; i++) tbl[c][i] = v5_squash((i - 16) * 128);
}
static inline uint16_t v5_apm_map(uint16_t (*tbl)[33], int ctx, uint16_t p_in, int *out_idx) {
    int st = (int)g_v5_stretch[p_in] + 2048; if (st < 0) st = 0; else if (st > 4095) st = 4095;
    int idx = st >> 7, frac = st & 127; *out_idx = idx;
    uint32_t p0 = tbl[ctx][idx], p1 = tbl[ctx][idx + 1];
    uint32_t pa = (p0 * (uint32_t)(128 - frac) + p1 * (uint32_t)frac + 64u) >> 7;
    if (pa < 1) pa = 1; else if (pa >= V5_PROB_TOT) pa = V5_PROB_TOT - 1;
#if V5_APM_V2 == 1
    int sp = ((int)g_v5_stretch[p_in] * 2 + (int)g_v5_stretch[pa] * 2) >> 2;
    return v5_squash(sp);
#elif V5_APM_V2 == 2
    int sp = ((int)g_v5_stretch[p_in] * 3 + (int)g_v5_stretch[pa]) >> 2;
    return v5_squash(sp);
#else
    uint32_t pf = ((uint32_t)p_in * 3u + pa + 2u) >> 2;
    if (pf < 1) pf = 1; else if (pf >= V5_PROB_TOT) pf = V5_PROB_TOT - 1;
    return (uint16_t)pf;
#endif
}
static inline void v5_apm_upd(uint16_t (*tbl)[33], int ctx, int idx, int bit) {
    int tgt = bit ? 0 : V5_PROB_TOT;
    int a = (int)tbl[ctx][idx], b = (int)tbl[ctx][idx + 1];
#if V5_APM_V2
    a += (tgt - a) >> 4; b += (tgt - b) >> 4;
#else
    a += (tgt - a) >> 5; b += (tgt - b) >> 5;
#endif
    if (a < 1) a = 1; else if (a >= V5_PROB_TOT) a = V5_PROB_TOT - 1;
    if (b < 1) b = 1; else if (b >= V5_PROB_TOT) b = V5_PROB_TOT - 1;
    tbl[ctx][idx] = (uint16_t)a; tbl[ctx][idx + 1] = (uint16_t)b;
}

static void v5_model_reset(V5Model *m, const uint8_t *pri, const V5InitW *iw, uint8_t pri_cnt, int rate_shift) {
    v5_state_init();
    m->tz = NULL; m->to = NULL; m->rate_shift = rate_shift;
    if (iw && iw->valid) {
        for (int i = 0; i < 1024; i++) {
            for (int k = 0; k < W_NZ_PAD; k++) m->w_nz[i][k] = (k < W_NZ_IN) ? iw->w_nz[i][k] : 0;
            for (int k = 0; k < W_GT_PAD; k++) m->w_gt[i][k] = (k < W_GT_IN) ? iw->w_gt[i][k] : 0;
        }
        for (int i = 0; i < 512; i++) for (int k = 0; k < W_NZ_PAD; k++) m->w_nz2[i][k] = (k < W_NZ_IN) ? iw->w_nz2[i][k] : 0;
        for (int i = 0; i < 256; i++) {
            for (int k = 0; k < W_GT_PAD; k++) m->w_gt2[i][k] = (k < W_GT_IN) ? iw->w_gt2[i][k] : 0;
            for (int k = 0; k < W_CLS_IN; k++) m->w_cls[i][k] = iw->w_cls[i][k];
            for (int k = 0; k < W_FL_IN; k++)  m->w_fl[i][k]  = iw->w_fl[i][k];
            for (int k = 0; k < W_SGN_IN; k++) m->w_sgn[i][k] = iw->w_sgn[i][k];
        }
    } else {
        for (int i = 0; i < 1024; i++) {
            int32_t *wn = m->w_nz[i];
            wn[0]=140; wn[1]=380; wn[2]=320; wn[3]=240; wn[4]=200; wn[5]=220; wn[6]=260; wn[7]=240; wn[8]=180;
            wn[9]=280; wn[10]=220; wn[11]=180; for (int kk=12; kk<W_NZ_PAD; kk++) wn[kk]=(kk<W_NZ_IN?2200:0);
            int32_t *wg = m->w_gt[i];
            wg[0]=180; wg[1]=380; wg[2]=320; wg[3]=260; wg[4]=240; wg[5]=200; wg[6]=260; for(int kk=7;kk<W_GT_PAD;kk++) wg[kk]=(kk<W_GT_IN?1800:0);
        }
        for (int i = 0; i < 512; i++) {
            int32_t *wn = m->w_nz2[i];
            wn[0]=140; wn[1]=380; wn[2]=320; wn[3]=240; wn[4]=200; wn[5]=220; wn[6]=260; wn[7]=240; wn[8]=180;
            wn[9]=280; wn[10]=220; wn[11]=180; for (int kk=12; kk<W_NZ_PAD; kk++) wn[kk]=(kk<W_NZ_IN?2200:0);
        }
        for (int i = 0; i < 256; i++) {
            int32_t *wg = m->w_gt2[i]; wg[0]=180; wg[1]=380; wg[2]=320; wg[3]=260; wg[4]=240; wg[5]=200; wg[6]=260; for(int kk=7;kk<W_GT_PAD;kk++) wg[kk]=(kk<W_GT_IN?1800:0);
            int32_t *wc = m->w_cls[i]; wc[0]=200; wc[1]=480; wc[2]=340; wc[3]=300; wc[4]=260; for (int kk=5; kk<W_CLS_IN; kk++) wc[kk]=900;
            int32_t *wf = m->w_fl[i];  wf[0]=200; wf[1]=480; wf[2]=340; wf[3]=280; for (int kk=4; kk<W_FL_IN; kk++) wf[kk]=900;
            int32_t *ws = m->w_sgn[i]; ws[0]=240; ws[1]=360; ws[2]=220; ws[3]=(i>=128?900:220); ws[4]=240; ws[5]=1600; ws[6]=1200;
        }
    }
    for (int i = 0; i < 128; i++) { m->w_fls[i][0]=256; m->w_fls[i][1]=480; m->w_fls[i][2]=300; for (int kk=3; kk<W_FLS_IN; kk++) m->w_fls[i][kk]=900; }
#if V5_STATEMAP
    memset(m->dstate, 0, sizeof(m->dstate));
    for (int sm = 0; sm < SM_COUNT; sm++) memcpy(m->smap[sm], g_st_init, sizeof(g_st_init));
#else
    for (int i = 0; i < D5_ALL_SZ; i++) { m->dprob[i] = V5_PROB_HALF; m->dcnt[i] = 0; }
#endif
    if (pri) {
        for (int i = 0; i < P5_TOTAL; i++) {
            uint32_t v = pri[i];
            if (v == 0) { m->prob[i] = V5_PROB_HALF; m->cnt[i] = 0; }
            else        { m->prob[i] = v5_squash(((int)v - 128) * 16); m->cnt[i] = pri_cnt; }
        }
    } else {
        for (int i = 0; i < P5_TOTAL; i++) { m->prob[i] = V5_PROB_HALF; m->cnt[i] = 0; }
    }
    v5_apm_init(m->apm_nz, APM_NZ_N);
    v5_apm_init(m->apm_gt, APM_GT_N);
    v5_apm_init(m->apm_sgn, APM_SGN_N);
    v5_apm_init(m->apm_cls, APM_CLS_N);
    v5_apm_init(m->apm_fl, APM_FL_N);
    if (iw && iw->valid) {
        #define V6_RST(dst, sn, src, ok, K, F) do { for (int i_=0;i_<(K);i_++) { for (int k_=0;k_<(F);k_++) (dst)[i_][k_]=(src)[i_][k_]; (sn)[i_]=(ok)[i_]?64:0; } } while(0)
        V6_RST(m->w_lnz, m->lnz_seen, iw->w_lnz, iw->w_lnz_ok, V6_LNZ_K, V6_LNZ_F);
        V6_RST(m->w_lgt, m->lgt_seen, iw->w_lgt, iw->w_lgt_ok, V6_LGT_K, V6_LGT_F);
        V6_RST(m->w_lcl, m->lcl_seen, iw->w_lcl, iw->w_lcl_ok, V6_LCL_K, V6_LCL_F);
        V6_RST(m->w_lfl, m->lfl_seen, iw->w_lfl, iw->w_lfl_ok, V6_LFL_K, V6_LFL_F);
        V6_RST(m->w_lfs, m->lfs_seen, iw->w_lfs, iw->w_lfs_ok, V6_LFS_K, V6_LFS_F);
        V6_RST(m->w_lsr, m->lsr_seen, iw->w_lsr, iw->w_lsr_ok, V6_LSR_K, V6_LSR_F);
        V6_RST(m->w_lft, m->lft_seen, iw->w_lft, iw->w_lft_ok, V6_LFT_K, V6_LFT_F);
        V6_RST(m->w_rnz, m->rnz_seen, iw->w_rnz, iw->w_rnz_ok, V7_RNZ_K, V6_LNZ_F);
        V6_RST(m->w_rgt, m->rgt_seen, iw->w_rgt, iw->w_rgt_ok, V7_RGT_K, V6_LGT_F);
        V6_RST(m->w_pnz, m->pnz_seen, iw->w_pnz, iw->w_pnz_ok, V7_PNZ_K, V6_LNZ_F);
        V6_RST(m->w_pgt, m->pgt_seen, iw->w_pgt, iw->w_pgt_ok, V7_PGT_K, V6_LGT_F);
        V6_RST(m->w_rcl, m->rcl_seen, iw->w_rcl, iw->w_rcl_ok, V7_RCL_K, V6_LCL_F);
        V6_RST(m->w_rfl, m->rfl_seen, iw->w_rfl, iw->w_rfl_ok, V7_RFL_K, V6_LFL_F);
        for(int i=0;i<V7_RSG_K;i++){ if(iw->w_rsg_ok[i]){ for(int k=0;k<V6_LSG_F;k++) m->w_rsg[i][k]=iw->w_rsg[i][k]; m->rsg_seen[i]=64; } else { memset(m->w_rsg[i],0,sizeof(m->w_rsg[i])); m->w_rsg[i][11]=1024; m->rsg_seen[i]=0; } }
        #undef V6_RST
        for (int i=0;i<V6_LSG_K;i++) {
            if (iw->w_lsg_ok[i]) { for (int k=0;k<V6_LSG_F;k++) m->w_lsg[i][k]=iw->w_lsg[i][k]; m->lsg_seen[i]=64; }
            else { memset(m->w_lsg[i],0,sizeof(m->w_lsg[i])); m->w_lsg[i][11]=1024; m->lsg_seen[i]=0; }
        }
    } else if (!m->csgd_lr) {
        memset(m->w_lnz,0,sizeof(m->w_lnz)); memset(m->lnz_seen,0,sizeof(m->lnz_seen));
        memset(m->w_lgt,0,sizeof(m->w_lgt)); memset(m->lgt_seen,0,sizeof(m->lgt_seen));
        memset(m->w_lcl,0,sizeof(m->w_lcl)); memset(m->lcl_seen,0,sizeof(m->lcl_seen));
        memset(m->w_lfl,0,sizeof(m->w_lfl)); memset(m->lfl_seen,0,sizeof(m->lfl_seen));
        memset(m->w_lfs,0,sizeof(m->w_lfs)); memset(m->lfs_seen,0,sizeof(m->lfs_seen));
        memset(m->w_lsr,0,sizeof(m->w_lsr)); memset(m->lsr_seen,0,sizeof(m->lsr_seen));
        memset(m->w_lft,0,sizeof(m->w_lft)); memset(m->lft_seen,0,sizeof(m->lft_seen));
        memset(m->w_rnz,0,sizeof(m->w_rnz)); memset(m->rnz_seen,0,sizeof(m->rnz_seen));
        memset(m->w_rgt,0,sizeof(m->w_rgt)); memset(m->rgt_seen,0,sizeof(m->rgt_seen));
        memset(m->w_pnz,0,sizeof(m->w_pnz)); memset(m->pnz_seen,0,sizeof(m->pnz_seen));
        memset(m->w_pgt,0,sizeof(m->w_pgt)); memset(m->pgt_seen,0,sizeof(m->pgt_seen));
        memset(m->w_rcl,0,sizeof(m->w_rcl)); memset(m->rcl_seen,0,sizeof(m->rcl_seen));
        memset(m->w_rfl,0,sizeof(m->w_rfl)); memset(m->rfl_seen,0,sizeof(m->rfl_seen));
        for(int i=0;i<V7_RSG_K;i++){ memset(m->w_rsg[i],0,sizeof(m->w_rsg[i])); m->w_rsg[i][11]=1024; m->rsg_seen[i]=0; }
        for (int i=0;i<V6_LSG_K;i++) { memset(m->w_lsg[i],0,sizeof(m->w_lsg[i])); m->w_lsg[i][11]=1024; m->lsg_seen[i]=0; }
    }
}

static inline int v5_hash(uint32_t x, int base, int mask) {
    x ^= x >> 16; x *= 0x7FEB352Du; x ^= x >> 15; x *= 0x846CA68Bu; x ^= x >> 16;
    return base + (int)(x & (uint32_t)mask);
}
static inline void v5_upd(V5Model *m, int ctx, int bit) {
    if (m->tz) { if (bit == 0) m->tz[ctx]++; else m->to[ctx]++; }
    uint32_t p = m->prob[ctx], c = m->cnt[ctx];
    int sh = (c < 4) ? 3 : ((c < 16) ? 4 : ((c < 64) ? m->rate_shift : 6));
    if (bit == 0) { p += (V5_PROB_TOT - p) >> sh; if (p >= V5_PROB_TOT) p = V5_PROB_TOT - 1; }
    else          { p -= p >> sh; if (p < 1) p = 1; }
    m->prob[ctx] = (uint16_t)p;
    if (c < 255) m->cnt[ctx] = (uint8_t)(c + 1);
}

static inline int v5_mix_step(
    V5Coder *rc, V5Model *m, int32_t *w, int n_in,
    const int *s, const int *gate,
    uint16_t (*apm)[33], int apm_ctx,
    int bit, int is_enc
) {
    int32_t acc = 0, ws = 0;
    for (int i = 0; i < n_in; i++) {
        int32_t wi = (gate[i] == 16) ? w[i] : ((w[i] * gate[i]) >> 4);
        acc += wi * s[i]; ws += wi;
    }
    if (ws < 16) ws = 16;
    uint16_t p_mix = v5_squash(acc / ws);
    uint16_t p_use = p_mix; int apm_idx = 0;
#if V5_APM
    if (apm) p_use = v5_apm_map(apm, apm_ctx, p_mix, &apm_idx);
#endif
    int b = v5_bit(rc, p_use, bit, is_enc);
#if V5_APM
    if (apm) v5_apm_upd(apm, apm_ctx, apm_idx, b);
#endif
    int err = (b ? 0 : V5_PROB_TOT) - (int)p_mix;
    for (int i = 0; i < n_in; i++) {
        if (gate[i] >= 8) {
            w[i] += (err * s[i]) >> (V5_PROB_BITS + 3);
            if (w[i] < 16) w[i] = 16; else if (w[i] > 8192) w[i] = 8192;
        }
    }
    return b;
}

static inline int v5_mix2_step(
    V5Coder *rc, V5Model *m, int32_t *w1, int32_t *w2, int n_in,
    const int *s, const int *gate,
    uint16_t (*apm1)[33], int c1, uint16_t (*apm2)[33], int c2,
    int bit, int is_enc
) {
    int32_t a1 = 0, a2 = 0, ws1 = 0, ws2 = 0;
#if defined(__wasm_simd128__)
    int n4 = (n_in + 3) & ~3;
    v128_t va1 = wasm_i32x4_const_splat(0), vws1 = wasm_i32x4_const_splat(0);
    v128_t va2 = wasm_i32x4_const_splat(0), vws2 = wasm_i32x4_const_splat(0);
    for (int i = 0; i < n4; i += 4) {
        v128_t vg = wasm_v128_load(gate + i), vs = wasm_v128_load(s + i);
        v128_t vwi1 = wasm_i32x4_shr(wasm_i32x4_mul(wasm_v128_load(w1 + i), vg), 4);
        va1 = wasm_i32x4_add(va1, wasm_i32x4_mul(vwi1, vs));
        vws1 = wasm_i32x4_add(vws1, vwi1);
#if V5_MIX2
        v128_t vwi2 = wasm_i32x4_shr(wasm_i32x4_mul(wasm_v128_load(w2 + i), vg), 4);
        va2 = wasm_i32x4_add(va2, wasm_i32x4_mul(vwi2, vs));
        vws2 = wasm_i32x4_add(vws2, vwi2);
#endif
    }
    a1 = v5_hsum4(va1); ws1 = v5_hsum4(vws1);
#if V5_MIX2
    a2 = v5_hsum4(va2); ws2 = v5_hsum4(vws2);
#endif
#else
    for (int i = 0; i < n_in; i++) {
        int32_t g = gate[i];
        int32_t wi1 = (g == 16) ? w1[i] : ((w1[i] * g) >> 4);
        a1 += wi1 * s[i]; ws1 += wi1;
#if V5_MIX2
        int32_t wi2 = (g == 16) ? w2[i] : ((w2[i] * g) >> 4);
        a2 += wi2 * s[i]; ws2 += wi2;
#endif
    }
#endif
    if (ws1 < 16) ws1 = 16;
    int z1 = a1 / ws1;
    int z_mix = z1;
#if V5_MIX2
    if (ws2 < 16) ws2 = 16;
    int z2 = a2 / ws2;
    z_mix = (z1 + z2) >> 1;
#endif
    uint16_t p_mix = v5_squash(z_mix);
    uint16_t p_use = p_mix; int idx1 = 0, idx2 = 0;
#if V5_APM
    if (apm1) p_use = v5_apm_map(apm1, c1, p_mix, &idx1);
#if V5_APM2S
    if (apm2) p_use = v5_apm_map(apm2, c2, p_use, &idx2);
#endif
#endif
    int b = v5_bit(rc, p_use, bit, is_enc);
#if V5_APM
    if (apm1) v5_apm_upd(apm1, c1, idx1, b);
#if V5_APM2S
    if (apm2) v5_apm_upd(apm2, c2, idx2, b);
#endif
#endif
    int err1 = (b ? 0 : V5_PROB_TOT) - (int)v5_squash(z1);
    int sh_lr = V5_FAST_ADAPT ? (V5_PROB_BITS + 2) : (V5_PROB_BITS + 3);
#if defined(__wasm_simd128__)
    int err2 = (b ? 0 : V5_PROB_TOT) - (int)v5_squash(z2);
    v128_t ve1 = wasm_i32x4_splat(err1), ve2 = wasm_i32x4_splat(err2);
    v128_t v8 = wasm_i32x4_const_splat(8), v16 = wasm_i32x4_const_splat(16), v8192 = wasm_i32x4_const_splat(8192);
    for (int i = 0; i < n4; i += 4) {
        v128_t vm = wasm_i32x4_ge(wasm_v128_load(gate + i), v8);
        v128_t vs = wasm_v128_load(s + i);
        v128_t d1 = wasm_v128_and(vm, wasm_i32x4_shr(wasm_i32x4_mul(ve1, vs), sh_lr));
        wasm_v128_store(w1 + i, wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(wasm_v128_load(w1 + i), d1), v16), v8192));
#if V5_MIX2
        v128_t d2 = wasm_v128_and(vm, wasm_i32x4_shr(wasm_i32x4_mul(ve2, vs), sh_lr));
        wasm_v128_store(w2 + i, wasm_i32x4_min(wasm_i32x4_max(wasm_i32x4_add(wasm_v128_load(w2 + i), d2), v16), v8192));
#endif
    }
#else
    for (int i = 0; i < n_in; i++) if (gate[i] >= 8) {
        w1[i] += (err1 * s[i]) >> sh_lr;
        if (w1[i] < 16) w1[i] = 16; else if (w1[i] > 8192) w1[i] = 8192;
    }
#if V5_MIX2
    int err2 = (b ? 0 : V5_PROB_TOT) - (int)v5_squash(z2);
    for (int i = 0; i < n_in; i++) if (gate[i] >= 8) {
        w2[i] += (err2 * s[i]) >> sh_lr;
        if (w2[i] < 16) w2[i] = 16; else if (w2[i] > 8192) w2[i] = 8192;
    }
#endif
#endif
    return b;
}

static inline int v5_c1(V5Coder *rc, V5Model *m, int c, int bit, int is_enc) {
    int b = v5_bit(rc, m->prob[c], bit, is_enc); v5_upd(m, c, b); return b;
}
static int v5_cbt(V5Coder *rc, V5Model *m, int base, int n, int val, int is_enc) {
    if (n <= 1) return 0;
    int lo = 0, hi = n, node = 1;
    while (hi - lo > 1) {
        int mid = (lo + hi) >> 1;
        int b = v5_c1(rc, m, base + (node & 63), val >= mid, is_enc);
        if (b) { lo = mid; node = node * 2 + 1; } else { hi = mid; node *= 2; }
    }
    return lo;
}
static int v5_cbt_dyn(V5Coder *rc, V5Model *m, int sm, int base, int dbase, int n, int val, int is_enc) {
    if (n <= 1) return 0;
    int lo = 0, hi = n, node = 1;
    while (hi - lo > 1) {
        int mid = (lo + hi) >> 1;
        int c = base + (node & 63), d = dbase + (node & 63);
        uint32_t nd = v5_dcnt(m, d);
        uint16_t p;
        if (!nd) p = m->prob[c];
        else {
            int s0 = g_v5_stretch[m->prob[c]], s1 = g_v5_stretch[v5_dget(m, sm, d)];
            int32_t w0 = 320, w1 = nd < 12 ? (int32_t)(640 * nd / 12) : 640;
            p = v5_squash((w0 * s0 + w1 * s1) / (w0 + w1));
        }
        int b = v5_bit(rc, p, val >= mid, is_enc);
        v5_upd(m, c, b); v5_dupd(m, sm, d, b);
        if (b) { lo = mid; node = node * 2 + 1; } else { hi = mid; node *= 2; }
    }
    return lo;
}

typedef struct { const uint8_t *ptr; uint32_t len; } V5Slice;


typedef struct {
    int32_t wa[4], wb[8], wc[16], wd[36], we[64], wq[8], wx[24];
    int32_t woa[8], wob[16], woc[36], wm[20], m5[12];
    int frame_sgn_seen, last_pass;
} V5SignAR;

static int v5_code_sign_one(
    V5Coder *rc, V5Model *m, V5Frame *fs, const V5Setup *s, const V5Res *res, const V5CB *cb,
    V5SignAR *ar, const int8_t *pf_sgn, const int8_t *pf2_sgn, const int16_t *pf_val,
    int bf, int ri, int rtype, int ch_st, int rb, int re, int actual_size,
    int bi, int vq_cls, int pass, int bidx_s, int mg_s, uint8_t smk, int target_sg, int is_enc
) {
    int stp_s = (rtype == 2) ? (bidx_s & 1) : 0;
    int av_s = cb->mag_abs_val[mg_s];
    if (V5_STEREO_POLAR && rtype == 2 && stp_s == 1 && pass == res->cls_last_pass[vq_cls] && s->stereo_polar_strict && cb->is_int_vals && bidx_s > rb && mg_s > 0 && smk == 3u) {
        int mv_s = (int)fs->cur_val[bidx_s - 1];
        int m_abs = mv_s < 0 ? -mv_s : mv_s;
        int ap_s = (int)fs->cur_val[bidx_s], lim2_s = 2 * m_abs;
        int vp_s = ap_s + av_s, vn_s = ap_s - av_s;
        uint8_t psm = 0;
        if ((vn_s < 0 ? -vn_s : vn_s) <= lim2_s && !(m_abs > 0 && vn_s == lim2_s)) psm |= 1u;
        if ((vp_s < 0 ? -vp_s : vp_s) <= lim2_s && !(m_abs > 0 && vp_s == lim2_s)) psm |= 2u;
        if (smk & psm) smk &= psm;
    }
    int sg_s = 0;
    if (smk == 2u) { sg_s = 1; }
    else if (smk == 1u) { sg_s = 0; }
    else if (smk == 3u) {
        int sp = fs->last_sgn[bidx_s];
        int ls1 = (bidx_s >= ch_st) ? fs->last_sgn[bidx_s - ch_st] : 0;
        int ls2 = (bidx_s >= 2 * ch_st) ? fs->last_sgn[bidx_s - 2 * ch_st] : 0;
        int ls3 = (bidx_s >= 3 * ch_st) ? fs->last_sgn[bidx_s - 3 * ch_st] : 0;
        int ls4 = (bidx_s >= 4 * ch_st) ? fs->last_sgn[bidx_s - 4 * ch_st] : 0;
        int rs1 = (bidx_s + ch_st < actual_size) ? fs->last_sgn[bidx_s + ch_st] : 0;
        int psg = pf_sgn[bidx_s], p2sg = pf2_sgn[bidx_s];
        int mg_hi = mg_s > 1 ? 1 : 0, pp_hi = fs->prev_pass_mag[bidx_s] > 1 ? 1 : 0;
        if (sp != 0) {
            PSET(PC_RES_SGN_REF);
            int sc_c = P5_SGN + 1056 + ((pass & 7) << 2) + (mg_hi << 1) + pp_hi;
            int sc_f = P5_SGN + 1088 + ((((bi & 31) << 3) | ((vq_cls & 3) << 1) | mg_hi) & 255);
            int dsgn = D5_OFF_SGN + v5_hash(((uint32_t)bf << 15) | ((uint32_t)bi << 9) | ((uint32_t)stp_s << 8) | ((uint32_t)mg_hi << 7) | ((uint32_t)pp_hi << 6) | ((uint32_t)(ls1 * sp + 1) << 4) | ((uint32_t)(rs1 * sp + 1) << 2) | (uint32_t)(vq_cls & 3), 0, D5_SGN_SZ - 1);
#if V6_EXTRA_LIN
            int32_t srf[12]; int lsr_k = (((pass & 3) << 2) | (mg_hi << 1) | stp_s) & (V6_LSR_K - 1);
            int32_t *wlsr = m->w_lsr[lsr_k];
            int cv_a = (int)fs->cur_val[bidx_s]; if (cv_a < 0) cv_a = -cv_a; if (cv_a > 32) cv_a = 32;
            int pv_s = (int)pf_val[bidx_s] * sp; if (pv_s < -32) pv_s = -32; else if (pv_s > 32) pv_s = 32;
            srf[0]=16; srf[1]=cv_a*2-8; srf[2]=(mg_s>4?4:mg_s)*8; srf[3]=(fs->prev_pass_mag[bidx_s]>4?4:fs->prev_pass_mag[bidx_s])*8;
            srf[4]=ls1*sp*16; srf[5]=rs1*sp*16; srf[6]=ls2*sp*12; srf[7]=psg*sp*16;
            srf[8]=pv_s; srf[9]=(pass*8)-12; srf[10]=vq_cls*4-12; srf[11]=bf?16:-16;
            int32_t acc_sr = 0, norm_sr = 1024;
            v6_dot_norm_s(wlsr, srf, 12, &acc_sr, &norm_sr);
            int z_lsr = -(acc_sr >> 9); if(z_lsr<-2048)z_lsr=-2048; else if(z_lsr>2048)z_lsr=2048;
            int s_in[4] = { g_v5_stretch[m->prob[sc_c]], g_v5_stretch[m->prob[sc_f]], g_v5_stretch[v5_dget(m, SM_SGN, dsgn)], z_lsr };
            int g_in[4] = { 16, m->cnt[sc_f] < 16 ? (int)m->cnt[sc_f] : 16, v5_dcnt(m, dsgn) < 12 ? (int)(v5_dcnt(m, dsgn) * 16 / 12) : 16, m->lsr_seen[lsr_k] < 24 ? (int)(m->lsr_seen[lsr_k]*16/24) : 16 };
            int target_sbit = (sp > 0) ? (target_sg ^ 1) : target_sg;
            int sbit = v5_mix_step(rc, m, m->w_sgn[128 + (((bi & 31) << 2) | (mg_hi << 1) | stp_s)], 4, s_in, g_in, NULL, 0, target_sbit, is_enc);
            { int32_t esr = (sbit ? 4096 : 0) - (4096 - v5_sq12(z_lsr));
              int32_t lrs = m->csgd_lr ? m->csgd_lr : V6_P2_LR;
              int32_t gsr = (esr * (lrs << 4)) / norm_sr;
              v6_lin_upd_s(wlsr, srf, 12, gsr, 32768);
              m->lsr_seen[lsr_k]++; }
#else
            int s_in[3] = { g_v5_stretch[m->prob[sc_c]], g_v5_stretch[m->prob[sc_f]], g_v5_stretch[v5_dget(m, SM_SGN, dsgn)] };
            int g_in[3] = { 16, m->cnt[sc_f] < 16 ? (int)m->cnt[sc_f] : 16, v5_dcnt(m, dsgn) < 12 ? (int)(v5_dcnt(m, dsgn) * 16 / 12) : 16 };
            int target_sbit = (sp > 0) ? (target_sg ^ 1) : target_sg;
            int sbit = v5_mix_step(rc, m, m->w_sgn[128 + (((bi & 31) << 2) | (mg_hi << 1) | stp_s)], 3, s_in, g_in, NULL, 0, target_sbit, is_enc);
#endif
            v5_upd(m, sc_c, sbit); v5_upd(m, sc_f, sbit); v5_dupd(m, SM_SGN, dsgn, sbit);
            sg_s = (sp > 0) ? (sbit ^ 1) : sbit;
        } else {
            PSET(PC_RES_SGN_FIRST);
            int run_ar = (V5_SIGN_AR && (!V5_STEREO_POLAR || stp_s == 0 || V6_SIGN_V4));
            int32_t af[64], ao[36] = {0}, aq[8] = {0}, ax[24], am_st[20] = {0};
            int32_t na=5, nb=6, nc=7, nd_=8, ne=10, nq=6, nx=10, noa=6, nob=8, noc=10, nm_=10;
            int32_t za=0, zb=0, zc=0, zd=0, ze=0, zq=0, zx=0, zoa=0, zob=0, zoc=0, zm=0, z_ar4=0;
            int32_t sgf[16] = {0}; int32_t norm_sg = 4096; int lsg_k = 0, rsg_k = 0, z_rsg = 0;
            if (run_ar) {
#if V6_SIGN_V4
                if (pass != ar->last_pass) {
                    for (int d = 0; d < 3; d++) ar->wa[d] >>= 1;
                    for (int d = 0; d < 7; d++) ar->wb[d] = (ar->wb[d] * 3) >> 2;
                    for (int d = 0; d < 5; d++) ar->woa[d] >>= 1;
                    ar->last_pass = pass;
                }
#endif
                int32_t aa=0, ab=0, ac=0, ad=0, ae=0, aqv=0, axv=0, aoa=0, aob=0, aoc=0, amv=0;
                int32_t *wa = ar->wa, *wb = ar->wb, *wc = ar->wc, *wd = ar->wd, *we = ar->we, *wq = ar->wq, *wx = ar->wx;
                int32_t *woa = ar->woa, *wob = ar->wob, *woc = ar->woc, *wm = ar->wm;
                const int8_t *cfv = fs->cur_fv + 224 + bidx_s;
                const int8_t *pfa = fs->pf_fv_alt[bf][ri] + 224 + bidx_s;
                int s5 = (bidx_s>=5*ch_st)?fs->cur_sgn[bidx_s-5*ch_st]:0, s6 = (bidx_s>=6*ch_st)?fs->cur_sgn[bidx_s-6*ch_st]:0;
                aq[0]=ls1*ls2*ls3*2; aq[1]=ls1*ls2*ls4*2; aq[2]=ls1*ls3*ls4*2;
                aq[3]=ls2*ls3*ls4*2; aq[4]=ls1*ls3*s5*2;  aq[5]=ls2*ls4*s6*2;
                if (ch_st == 1) {
                    for (int d = 1; d <= 36; d++) { int32_t lm = cfv[-d], rp = cfv[d]; af[d - 1] = lm + rp; ao[d - 1] = lm - rp; }
                    for (int d = 37; d <= 64; d++) af[d - 1] = (int32_t)cfv[-d] + (int32_t)cfv[d];
                    for (int d = 1; d <= 24; d++) ax[d - 1] = (int32_t)pfa[-d] - (int32_t)pfa[d];
                } else {
                    for (int d = 1; d <= 36; d++) { int32_t lm = cfv[-d * 2], rp = cfv[d * 2]; af[d - 1] = lm + rp; ao[d - 1] = lm - rp; }
                    for (int d = 37; d <= 64; d++) af[d - 1] = (int32_t)cfv[-d * 2] + (int32_t)cfv[d * 2];
                    for (int d = 1; d <= 24; d++) ax[d - 1] = (int32_t)pfa[-d * 2] - (int32_t)pfa[d * 2];
                    if (stp_s == 1) {
                        const int8_t *mfv = cfv - 1;
                        am_st[0] = (int32_t)mfv[0] * 2;
                        for (int d = 1; d <= 8; d++) { int32_t lm = mfv[-d*2], rp = mfv[d*2]; am_st[d] = lm + rp; am_st[8+d] = lm - rp; }
                    }
                }
#if defined(__wasm_simd128__)
                {
                    v128_t vae = wasm_i32x4_const_splat(0), vne = wasm_i32x4_const_splat(0);
                    v128_t vad = wasm_i32x4_const_splat(0), vnd = wasm_i32x4_const_splat(0);
                    v128_t vac = wasm_i32x4_const_splat(0), vnc = wasm_i32x4_const_splat(0);
                    for (int i = 0; i < 16; i += 4) {
                        v128_t vf = wasm_v128_load(af + i), vf2 = wasm_i32x4_mul(vf, vf);
                        vae = wasm_i32x4_add(vae, wasm_i32x4_mul(wasm_v128_load(we + i), vf)); vne = wasm_i32x4_add(vne, vf2);
                        vad = wasm_i32x4_add(vad, wasm_i32x4_mul(wasm_v128_load(wd + i), vf)); vnd = wasm_i32x4_add(vnd, vf2);
                        vac = wasm_i32x4_add(vac, wasm_i32x4_mul(wasm_v128_load(wc + i), vf)); vnc = wasm_i32x4_add(vnc, vf2);
                    }
                    for (int i = 16; i < 36; i += 4) {
                        v128_t vf = wasm_v128_load(af + i), vf2 = wasm_i32x4_mul(vf, vf);
                        vae = wasm_i32x4_add(vae, wasm_i32x4_mul(wasm_v128_load(we + i), vf)); vne = wasm_i32x4_add(vne, vf2);
                        vad = wasm_i32x4_add(vad, wasm_i32x4_mul(wasm_v128_load(wd + i), vf)); vnd = wasm_i32x4_add(vnd, vf2);
                    }
                    for (int i = 36; i < 64; i += 4) {
                        v128_t vf = wasm_v128_load(af + i), vf2 = wasm_i32x4_mul(vf, vf);
                        vae = wasm_i32x4_add(vae, wasm_i32x4_mul(wasm_v128_load(we + i), vf)); vne = wasm_i32x4_add(vne, vf2);
                    }
                    ae = v5_hsum4(vae); ne += v5_hsum4(vne);
                    ad = v5_hsum4(vad); nd_ += v5_hsum4(vnd);
                    ac = v5_hsum4(vac); nc  += v5_hsum4(vnc);
                    for (int d = 0; d < 7; d++) { int32_t fv = af[d]; ab += wb[d] * fv; nb += fv * fv; if (d < 3) { aa += wa[d] * fv; na += fv * fv; } }
                    v128_t vaoc = wasm_i32x4_const_splat(0), vnoc = wasm_i32x4_const_splat(0);
                    v128_t vaob = wasm_i32x4_const_splat(0), vnob = wasm_i32x4_const_splat(0);
                    for (int i = 0; i < 16; i += 4) {
                        v128_t vf = wasm_v128_load(ao + i), vf2 = wasm_i32x4_mul(vf, vf);
                        vaoc = wasm_i32x4_add(vaoc, wasm_i32x4_mul(wasm_v128_load(woc + i), vf)); vnoc = wasm_i32x4_add(vnoc, vf2);
                        vaob = wasm_i32x4_add(vaob, wasm_i32x4_mul(wasm_v128_load(wob + i), vf)); vnob = wasm_i32x4_add(vnob, vf2);
                    }
                    for (int i = 16; i < 36; i += 4) {
                        v128_t vf = wasm_v128_load(ao + i), vf2 = wasm_i32x4_mul(vf, vf);
                        vaoc = wasm_i32x4_add(vaoc, wasm_i32x4_mul(wasm_v128_load(woc + i), vf)); vnoc = wasm_i32x4_add(vnoc, vf2);
                    }
                    aoc = v5_hsum4(vaoc); noc += v5_hsum4(vnoc);
                    aob = v5_hsum4(vaob); nob += v5_hsum4(vnob);
                    for (int d = 0; d < 5; d++) { int32_t fo = ao[d]; aoa += woa[d] * fo; noa += fo * fo; }
                    v6_dot_norm_s(wx, ax, 24, &axv, &nx);
                    v6_dot_norm_s(wq, aq, 8, &aqv, &nq);
                    if (stp_s == 1) { v6_dot_norm_s(wm, am_st, 20, &amv, &nm_); }
                }
#else
                for (int d = 0; d < 64; d++) {
                    int32_t fv = af[d];
                    if (fv) {
                        int32_t f2 = fv * fv;
                        ae += we[d] * fv; ne += f2;
                        if (d < 36) { ad += wd[d] * fv; nd_ += f2; }
                        if (d < 16) { ac += wc[d] * fv; nc += f2; }
                        if (d < 7)  { ab += wb[d] * fv; nb += f2; }
                        if (d < 3)  { aa += wa[d] * fv; na += f2; }
                    }
                }
                for (int d = 0; d < 36; d++) {
                    int32_t fo = ao[d];
                    if (fo) {
                        int32_t f2 = fo * fo;
                        aoc += woc[d] * fo; noc += f2;
                        if (d < 16) { aob += wob[d] * fo; nob += f2; }
                        if (d < 5)  { aoa += woa[d] * fo; noa += f2; }
                    }
                }
                for (int qi = 0; qi < 6; qi++) { aqv += wq[qi] * aq[qi]; nq += aq[qi] * aq[qi]; }
                for (int d = 0; d < 24; d++) { int32_t fx = ax[d]; if (fx) { axv += wx[d] * fx; nx += fx * fx; } }
                if (stp_s == 1) { for (int d = 0; d < 17; d++) { int32_t f = am_st[d]; if (f) { amv += wm[d] * f; nm_ += f * f; } } }
#endif
                za = aa >> 5;   if (za < -2048) za = -2048;   else if (za > 2048) za = 2048;
                zb = ab >> 5;   if (zb < -2048) zb = -2048;   else if (zb > 2048) zb = 2048;
                zc = ac >> 5;   if (zc < -2048) zc = -2048;   else if (zc > 2048) zc = 2048;
                zd = ad >> 5;   if (zd < -2048) zd = -2048;   else if (zd > 2048) zd = 2048;
                ze = ae >> 5;   if (ze < -2048) ze = -2048;   else if (ze > 2048) ze = 2048;
                zq = aqv >> 5;  if (zq < -2048) zq = -2048;   else if (zq > 2048) zq = 2048;
                zx = axv >> 5;  if (zx < -2048) zx = -2048;   else if (zx > 2048) zx = 2048;
                zoa = aoa >> 5; if (zoa < -2048) zoa = -2048; else if (zoa > 2048) zoa = 2048;
                zob = aob >> 5; if (zob < -2048) zob = -2048; else if (zob > 2048) zob = 2048;
                zoc = aoc >> 5; if (zoc < -2048) zoc = -2048; else if (zoc > 2048) zoc = 2048;
                zm = amv >> 5;  if (zm < -2048) zm = -2048;   else if (zm > 2048) zm = 2048;
                int32_t zp = ar->m5[0]*za + ar->m5[1]*zb + ar->m5[2]*zc + ar->m5[3]*zd + ar->m5[4]*zq + ar->m5[5]*zx
                           + ar->m5[6]*ze + ar->m5[7]*zoa + ar->m5[8]*zob + ar->m5[9]*zoc + (stp_s == 1 ? ar->m5[10]*zm : 0);
                z_ar4 = zp >> 10; if (z_ar4 < -2048) z_ar4 = -2048; else if (z_ar4 > 2048) z_ar4 = 2048;
#if V6_SIGN_NORM
                {
                    int b_s = ((rtype == 2 ? (bidx_s >> 1) : bidx_s) >> 7); if (b_s > 3) b_s = 3;
                    lsg_k = (((bf & 1) << 5) | ((pass > 0) << 4) | ((mg_s > 1) << 3) | (stp_s << 2) | b_s) & (V6_LSG_K - 1);
                    rsg_k = (((bi & 7) << 3) | ((ls1 != 0) << 2) | ((psg != 0) << 1) | stp_s) & (V7_RSG_K - 1);
                    int32_t *wsg = m->w_lsg[lsg_k];
                    sgf[0]=za>>4; sgf[1]=zb>>4; sgf[2]=zc>>4; sgf[3]=zd>>4; sgf[4]=zq>>4; sgf[5]=zx>>4;
                    sgf[6]=ze>>4; sgf[7]=zoa>>4; sgf[8]=zob>>4; sgf[9]=zoc>>4; sgf[10]=(stp_s==1?(zm>>4):0);
                    sgf[11]=z_ar4>>4;
                    sgf[12]=ls1*16; sgf[13]=ls2*16; sgf[14]=psg*16; sgf[15]=p2sg*16;
                    int32_t acc_sg = 0, acc_rs = 0; norm_sg = 4096;
                    v7_dot2_norm_s(wsg, m->w_rsg[rsg_k], sgf, 16, &acc_sg, &acc_rs, &norm_sg);
                    z_ar4 = acc_sg >> 6; if (z_ar4 < -2048) z_ar4 = -2048; else if (z_ar4 > 2048) z_ar4 = 2048;
                    z_rsg = acc_rs >> 6; if (z_rsg < -2048) z_rsg = -2048; else if (z_rsg > 2048) z_rsg = 2048;
                }
#endif
            }
            int sc_c = P5_SGN + ((ls1 + 1) * 9 + (ls2 + 1) * 3 + (psg + 1));
            int sc_f = P5_SGN + 32 + (((bi * 2 + stp_s) * 27 + (ls1 + 1) * 9 + (ls2 + 1) * 3 + (psg + 1)) & 1023);
            int sref = ls1 ? ls1 : (ls2 ? ls2 : (psg ? psg : 1));
            int sflp = (sref < 0) ? 1 : 0;
            int r_l1 = ls1 * sref, r_l2 = ls2 * sref, r_l3 = ls3 * sref, r_l4 = ls4 * sref;
            int r_r1 = rs1 * sref, r_ps = psg * sref, r_p2 = p2sg * sref;
            int dsgn = D5_OFF_SGN + v5_hash(((uint32_t)bf << 16) | ((uint32_t)ri << 13) | ((uint32_t)bi << 8) | ((uint32_t)stp_s << 7) | ((uint32_t)(r_l1 + 1) << 5) | ((uint32_t)(r_l2 + 1) << 3) | ((uint32_t)(r_r1 + 1) << 1) | (uint32_t)(r_ps > 0), 0, D5_SGN_SZ - 1);
            int dsgb = D5_OFF_SGB + v5_hash(((uint32_t)bf << 14) | ((uint32_t)ri << 11) | (uint32_t)(bidx_s & 2047), 0, D5_SGB_SZ - 1);
            int dsg2 = D5_OFF_SG2 + v5_hash(((uint32_t)bf << 16) | ((uint32_t)stp_s << 15) | ((uint32_t)bi << 10) | ((uint32_t)(r_l1 + 1) << 8) | ((uint32_t)(r_l2 + 1) << 6) | ((uint32_t)(r_l3 + 1) << 4) | ((uint32_t)(r_l4 + 1) << 2) | (uint32_t)(r_p2 + 1), 0, D5_SGN2_SZ - 1);
            int flip2 = (psg == 0) ? -1 : (psg > 0 ? 1 : 0);
            int s3 = g_v5_stretch[v5_dget(m, SM_SGB, dsgb)];
            if (flip2 < 0) s3 = 0; else if (flip2) s3 = -s3;
            int s_d1 = g_v5_stretch[v5_dget(m, SM_SGN, dsgn)]; if (sflp) s_d1 = -s_d1;
            int s_d2 = g_v5_stretch[v5_dget(m, SM_SG2, dsg2)]; if (sflp) s_d2 = -s_d2;
            int s_in[W_SGN_IN], g_in[W_SGN_IN];
            s_in[0] = g_v5_stretch[m->prob[sc_c]];             g_in[0] = 16;
            s_in[1] = g_v5_stretch[m->prob[sc_f]];             g_in[1] = m->cnt[sc_f] < 16 ? (int)m->cnt[sc_f] : 16;
            s_in[2] = s_d1;                                    g_in[2] = v5_dcnt(m, dsgn) < 12 ? (int)(v5_dcnt(m, dsgn) * 16 / 12) : 16;
            s_in[3] = s3;                                      g_in[3] = (flip2 < 0) ? 0 : (v5_dcnt(m, dsgb) < 8 ? (int)(v5_dcnt(m, dsgb) * 2) : 16);
            s_in[4] = s_d2;                                    g_in[4] = v5_dcnt(m, dsg2) < 10 ? (int)(v5_dcnt(m, dsg2) * 16 / 10) : 16;
            int nin_s = 5;
            if (run_ar) { s_in[5] = -z_ar4; g_in[5] = (ar->frame_sgn_seen < 16) ? ar->frame_sgn_seen : 16; nin_s = 6; s_in[6] = -z_rsg; g_in[6] = (ar->frame_sgn_seen < 16) ? ar->frame_sgn_seen : 16; nin_s = 7; }
            int za_abs = z_ar4 < 0 ? -z_ar4 : z_ar4;
            sg_s = v5_mix_step(rc, m, m->w_sgn[((bi & 31) << 2) | (stp_s << 1) | (ls1 != 0)], nin_s, s_in, g_in, m->apm_sgn, ((bi & 7) << 2) | (stp_s << 1) | (za_abs > 120), target_sg, is_enc);
            v5_upd(m, sc_c, sg_s); v5_upd(m, sc_f, sg_s); v5_dupd(m, SM_SGN, dsgn, sg_s ^ sflp); v5_dupd(m, SM_SG2, dsg2, sg_s ^ sflp);
            if (flip2 >= 0) v5_dupd(m, SM_SGB, dsgb, sg_s ^ flip2);
            if (run_ar) {
                /* Hoist ALL 6 divisions ONCE outside the loops (6 divs instead of 92 divs per sign -> 3x faster WASM!) */
                int32_t ga = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-za))) * 80) / na;
                int32_t gb = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zb))) * 68) / nb;
                int32_t gc = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zc))) * 52) / nc;
                int32_t gd = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zd))) * 44) / nd_;
                int32_t gq = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zq))) * 56) / nq;
                int32_t ep = (sg_s ? 4096 : 0) - (4096 - v5_sq12(-z_ar4));
                int32_t *wa = ar->wa, *wb = ar->wb, *wc = ar->wc, *wd = ar->wd, *wq = ar->wq, *wx = ar->wx;
                int32_t gx = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zx))) * 48) / nx;
                int32_t ge  = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-ze)))  * 38) / ne;
                int32_t goa = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zoa))) * 68) / noa;
                int32_t gob = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zob))) * 52) / nob;
                int32_t goc = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zoc))) * 44) / noc;
                int32_t *we = ar->we, *woa = ar->woa, *wob = ar->wob, *woc = ar->woc, *wm = ar->wm;
#if defined(__wasm_simd128__)
                for (int d = 0; d < 3; d++)  { int32_t v0 = (wa[d]  * 983)  >> 10; if (af[d]) { v0 += (ga  * af[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wa[d]=v0; }
                for (int d = 0; d < 7; d++)  { int32_t v0 = (wb[d]  * 1009) >> 10; if (af[d]) { v0 += (gb  * af[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wb[d]=v0; }
                for (int d = 0; d < 5; d++)  { int32_t v0 = (woa[d] * 1002) >> 10; if (ao[d]) { v0 += (goa * ao[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } woa[d]=v0; }
                v5_ar_upd_simd(wc,  af, 16, 1019, gc);
                v5_ar_upd_simd(wd,  af, 36, 1022, gd);
                v5_ar_upd_simd(we,  af, 64, 1023, ge);
                v5_ar_upd_simd(wob, ao, 16, 1019, gob);
                v5_ar_upd_simd(woc, ao, 36, 1022, goc);
                v5_ar_upd_simd(wq,  aq, 8,  1014, gq);
                v5_ar_upd_simd(wx,  ax, 24, 1021, gx);
                if (stp_s == 1) { int32_t gm_ = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zm))) * 56) / nm_; v5_ar_upd_simd(wm, am_st, 20, 1018, gm_); ar->m5[10] += (ep * zm) >> 15; }
#else
                for (int d = 0; d < 3;  d++) { int32_t v0 = (wa[d]  * 983)  >> 10; if (af[d]) { v0 += (ga  * af[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wa[d]=v0; }
                for (int d = 0; d < 7;  d++) { int32_t v0 = (wb[d]  * 1009) >> 10; if (af[d]) { v0 += (gb  * af[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wb[d]=v0; }
                for (int d = 0; d < 16; d++) { int32_t v0 = (wc[d]  * 1019) >> 10; if (af[d]) { v0 += (gc  * af[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wc[d]=v0; }
                for (int d = 0; d < 36; d++) { int32_t v0 = (wd[d]  * 1022) >> 10; if (af[d]) { v0 += (gd  * af[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wd[d]=v0; }
                for (int d = 0; d < 64; d++) { int32_t v0 = (we[d]  * 1023) >> 10; if (af[d]) { v0 += (ge  * af[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } we[d]=v0; }
                for (int d = 0; d < 5;  d++) { int32_t v0 = (woa[d] * 1002) >> 10; if (ao[d]) { v0 += (goa * ao[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } woa[d]=v0; }
                for (int d = 0; d < 16; d++) { int32_t v0 = (wob[d] * 1019) >> 10; if (ao[d]) { v0 += (gob * ao[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wob[d]=v0; }
                for (int d = 0; d < 36; d++) { int32_t v0 = (woc[d] * 1022) >> 10; if (ao[d]) { v0 += (goc * ao[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } woc[d]=v0; }
                for (int d = 0; d < 6;  d++) { int32_t v0 = (wq[d]  * 1014) >> 10; if (aq[d]) { v0 += (gq  * aq[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wq[d]=v0; }
                for (int d = 0; d < 24; d++) { int32_t v0 = (wx[d]  * 1021) >> 10; if (ax[d]) { v0 += (gx  * ax[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wx[d]=v0; }
                if (stp_s == 1) { int32_t gm_ = (((sg_s ? 4096 : 0) - (4096 - v5_sq12(-zm))) * 56) / nm_; for (int d = 0; d < 17; d++) { int32_t v0 = (wm[d] * 1018) >> 10; if (am_st[d]) { v0 += (gm_ * am_st[d]) >> 6; if (v0<-16384)v0=-16384; else if(v0>16384)v0=16384; } wm[d]=v0; } ar->m5[10] += (ep * zm) >> 15; }
#endif
                ar->m5[5] += (ep * zx)  >> 15;
                ar->m5[0] += (ep * za)  >> 15; ar->m5[1] += (ep * zb)  >> 15;
                ar->m5[2] += (ep * zc)  >> 15; ar->m5[3] += (ep * zd)  >> 15;
                ar->m5[4] += (ep * zq)  >> 15; ar->m5[6] += (ep * ze)  >> 15;
                ar->m5[7] += (ep * zoa) >> 15; ar->m5[8] += (ep * zob) >> 15; ar->m5[9] += (ep * zoc) >> 15;
#if V6_SIGN_NORM
                { int32_t *wsg = m->w_lsg[lsg_k];
                  int32_t lrs = m->csgd_lr ? (m->csgd_lr >> 1) : V6_SG_LR;
                  if (lrs > 0) {
                      int32_t gsg = (int32_t)(((int64_t)ep * (lrs << 4)) / norm_sg);
                      int32_t epr = (sg_s ? 4096 : 0) - (4096 - v5_sq12(-z_rsg));
                      int32_t grs = (int32_t)(((int64_t)epr * (lrs << 4)) / norm_sg);
                      v7_upd2_s(wsg, m->w_rsg[rsg_k], sgf, 16, gsg, grs, 1536);
                  }
                  m->lsg_seen[lsg_k]++; m->rsg_seen[rsg_k]++; }
#endif
                for (int ii = 0; ii < 12; ii++) { if (ar->m5[ii] < 0) ar->m5[ii] = 0; else if (ar->m5[ii] > 1536) ar->m5[ii] = 1536; }
                ar->frame_sgn_seen++;
            }
        }
    }
    if (mg_s > 0) {
        int nv_s = sg_s ? 1 : -1;
        if (cb->mag_has_sign[mg_s]) {
            if (fs->cur_sgn[bidx_s] == 0) { fs->cur_sgn[bidx_s] = (int8_t)nv_s; fs->cur_fv[224 + bidx_s] = (int8_t)(nv_s * (fs->cur_mag[bidx_s] > 1 ? 3 : 2)); }
            fs->last_sgn[bidx_s] = (int8_t)nv_s;
            fs->cur_val[bidx_s] = (int16_t)(fs->cur_val[bidx_s] + (sg_s ? av_s : -av_s));
        } else {
            fs->cur_val[bidx_s] = (int16_t)(fs->cur_val[bidx_s] + av_s);
        }
    }
    return sg_s;
}

/* ===================== UNIFIED V5 FINAL CODEC ===================== */
static inline int ogvp_v5_codec(
    const V5Setup *s,
    const V5Slice *enc_pkts, int num_pkts,
    const uint8_t *dec_comp, size_t dec_clen,
    const uint8_t *pri, const V5InitW *iw, V5Work *work,
    uint8_t **out_buf_p, size_t *out_cap_p, uint8_t *out_buf, size_t out_cap,
    uint32_t *dec_lens_out,
    uint32_t *train_z, uint32_t *train_o,
    int is_enc
) {
    V5Model *m = &work->model;
    V5Frame *fs = &work->frame;
#if V5_FAST_ADAPT
    uint8_t pcnt = (num_pkts < 70) ? 24 : ((num_pkts < 180) ? 14 : 6);
    v5_model_reset(m, pri, iw, pcnt, (num_pkts >= 200) ? 4 : 5);
#else
    uint8_t pcnt = (num_pkts < 150) ? 16 : 8;
    v5_model_reset(m, pri, iw, pcnt, 5);
#endif
    if (is_enc) { m->tz = train_z; m->to = train_o; }
    memset(fs, 0, sizeof(*fs));

    uint8_t *pkt_modes = (uint8_t *)malloc((size_t)(num_pkts + 1));
    if (!pkt_modes) return -1;
    V5Coder rc;
    if (is_enc) v5_rc_init(&rc.rc, out_buf, out_cap);
    else        v5_rd_init(&rc.rd, dec_comp, dec_clen);

    PSET(PC_HDR);
    int prev_mode = 0, mrun = 0;
    for (int pi = 0; pi < num_pkts; pi++) {
        int mode = 0;
        if (is_enc) {
            V5BR br; v5_br_init(&br, enc_pkts[pi].ptr, enc_pkts[pi].len);
            if (v5_br_read(&br, 1) != 0) { free(pkt_modes); return -2; }
            mode = (int)v5_br_read(&br, s->mode_bits);
        }
        if (s->mode_count == 2) mode = v5_c1(&rc, m, P5_HDR + prev_mode * 8 + (mrun > 7 ? 7 : mrun), mode, is_enc);
        else if (s->mode_count > 2) mode = v5_cbt(&rc, m, P5_HDR, s->mode_count, mode, is_enc);
        pkt_modes[pi] = (uint8_t)mode;
        if (mode == prev_mode) mrun++; else { prev_mode = mode; mrun = 0; }
    }

    int ch = s->channels;
    size_t dec_out_off = 0;

    for (int pi = 0; pi < num_pkts; pi++) {
        V5BR br; V5BW bw;
        int mode = pkt_modes[pi];
        if (is_enc) { v5_br_init(&br, enc_pkts[pi].ptr, enc_pkts[pi].len); v5_br_read(&br, 1 + s->mode_bits); }
        else {
            if (out_buf_p && dec_out_off + 32768 > *out_cap_p) {
                size_t nc = (*out_cap_p ? *out_cap_p * 2 : 65536); while (nc < dec_out_off + 32768) nc *= 2;
                uint8_t *nb = (uint8_t *)realloc(*out_buf_p, nc); if (!nb) { free(pkt_modes); return -9; }
                *out_buf_p = nb; *out_cap_p = nc; out_buf = nb; out_cap = nc;
            }
            v5_bw_init(&bw, out_buf + dec_out_off, out_cap - dec_out_off); v5_bw_write(&bw, 0, 1); v5_bw_write(&bw, (uint32_t)mode, s->mode_bits);
        }
        int bf = s->mode_bf[mode], map_idx = s->mode_map[mode];
        PSET(PC_HDR);
        if (bf) {
            int ppw = (pi > 0) ? s->mode_bf[pkt_modes[pi - 1]] : 0;
            int pnw = (pi + 1 < num_pkts) ? s->mode_bf[pkt_modes[pi + 1]] : 0;
            int pw = is_enc ? (int)v5_br_read(&br, 1) : 0;
            int nw = is_enc ? (int)v5_br_read(&br, 1) : 0;
            int dpw = v5_c1(&rc, m, P5_HDR + 32, pw != ppw, is_enc);
            int dnw = v5_c1(&rc, m, P5_HDR + 33, nw != pnw, is_enc);
            if (!is_enc) { v5_bw_write(&bw, (uint32_t)(dpw ? (ppw ^ 1) : ppw), 1); v5_bw_write(&bw, (uint32_t)(dnw ? (pnw ^ 1) : pnw), 1); }
        }
        const V5Map *mp = &s->mappings[map_idx];
        int n_half = s->blocksize[bf] >> 1;

        /* ===================== FLOOR 1 ===================== */
        int no_res[V5_MAX_CH] = {0}, cur_y0[V5_MAX_CH] = {0}, cur_y1[V5_MAX_CH] = {0};
        uint8_t ch0_mb[32] = {0}, ch0_sb[64] = {0}; int8_t ch0_sb_sgn[64] = {0};
        int ch0_Y[65] = {0}, ch0_pred[65] = {0};

        for (int c = 0; c < ch; c++) {
            const V5Floor1 *fl = &s->floors[mp->floors[mp->mux[c]]];
            PSET(PC_HDR);
            int nz = is_enc ? (int)v5_br_read(&br, 1) : 0;
            nz = v5_c1(&rc, m, P5_FL_MISC + bf * 16 + c * 8 + fs->prev_nz[c] * 2 + (c == 1 && !no_res[0]), nz, is_enc);
            fs->prev_nz[c] = nz;
            if (!is_enc) v5_bw_write(&bw, (uint32_t)nz, 1);
            if (!nz) { no_res[c] = 1; memset(fs->cur_fl_curve[c], 0, (size_t)n_half); continue; }

            /* V4-exact fl_y01 (already optimal!) */
            PSET(PC_FL_Y01);
            int vb = fl->vbits, rng = 1 << vb;
            int y0 = is_enc ? (int)v5_br_read(&br, vb) : 0;
            int y1 = is_enc ? (int)v5_br_read(&br, vb) : 0;
            int r0 = (c == 1 && !no_res[0]) ? cur_y0[0] : fs->prev_y0[c];
            int r1 = (c == 1 && !no_res[0]) ? cur_y1[0] : fs->prev_y1[c];
            for (int yk = 0; yk < 2; yk++) {
                int r_use = yk ? r1 : r0, yv = yk ? y1 : y0;
                int dv = (yv - r_use) & (rng - 1);
                int sv = (dv < (rng >> 1)) ? dv : (dv - rng);
                int am = sv < 0 ? -sv : sv, mg = am > 8 ? 8 : am;
                int yb = P5_FL_MISC + 32 + (bf * 4 + c * 2 + yk) * 16;
                int dec_mg = 0;
                for (int k = 0; k < 8; k++) {
                    int dfy = D5_OFF_FLY + v5_hash(((uint32_t)bf << 11) | ((uint32_t)c << 10) | ((uint32_t)yk << 9) | ((uint32_t)(r_use >> 3) << 3) | (uint32_t)k, 0, D5_FLY_SZ - 1);
                    uint32_t nd = v5_dcnt(m, dfy);
                    uint16_t py = !nd ? m->prob[yb + k] : v5_squash((320 * (int)g_v5_stretch[m->prob[yb + k]] + (int)(nd < 12 ? 640 * nd / 12 : 640) * (int)g_v5_stretch[v5_dget(m, SM_FLY, dfy)]) / (320 + (int)(nd < 12 ? 640 * nd / 12 : 640)));
                    int gt = v5_bit(&rc, py, mg > k, is_enc);
                    v5_upd(m, yb + k, gt); v5_dupd(m, SM_FLY, dfy, gt);
                    if (!gt) { dec_mg = k; break; }
                    dec_mg = k + 1;
                }
                if (dec_mg == 0) yv = r_use;
                else if (dec_mg < 8) { int pos = v5_c1(&rc, m, yb + 8, sv >= 0, is_enc); yv = (r_use + (pos ? dec_mg : -dec_mg)) & (rng - 1); }
                else { int ddec = 0; for (int b = 0; b < vb; b++) { int bb = v5_c1(&rc, m, yb + 9 + (b < 6 ? b : 6), (dv >> b) & 1, is_enc); ddec |= (bb << b); } yv = (r_use + ddec) & (rng - 1); }
                if (yk == 0) { y0 = yv; cur_y0[c] = y0; } else { y1 = yv; cur_y1[c] = y1; }
            }
            if (!is_enc) { v5_bw_write(&bw, (uint32_t)y0, vb); v5_bw_write(&bw, (uint32_t)y1, vb); }
            fs->prev_y0[c] = y0; fs->prev_y1[c] = y1;

            int Y[65] = {0}, preds[65] = {0}; uint8_t step2[65] = {0};
            Y[0] = y0; Y[1] = y1; step2[0] = step2[1] = 1;
            int idx = 2, mb_st = 0, sb_st = 0, prev_sb_m = 0, prev2_sb_m = 0, prev_sb_sgn = 0;

            for (int p = 0; p < fl->partitions; p++) {
                int cls = fl->pclasses[p], cdim = fl->class_dims[cls], csub = fl->class_subclasses[cls], cval = 0;
                if (csub) {
                    PSET(PC_FL_MB);
                    int mbi = fl->class_masterbooks[cls]; const V5CB *cb = &s->cbs[mbi];
                    int ui = 0; if (is_enc) { cval = v5_huff_dec(cb, &br); ui = cb->sym_to_used_idx[cval]; }
                    int pf = fs->prev_fl_mb[bf][c][mb_st & 31], pr = (c == 1) ? ch0_mb[mb_st & 31] : pf;
                    int base = v5_hash(((uint32_t)mbi << 12) | ((uint32_t)mb_st << 6) | ((uint32_t)(pr & 7) << 3) | (uint32_t)(pf & 7), P5_FL_MB, 2047) & ~63;
                    int dmb = D5_OFF_FLMB + (v5_hash(((uint32_t)bf << 13) | ((uint32_t)c << 12) | ((uint32_t)(mb_st & 31) << 6) | ((uint32_t)(pr & 7) << 3) | (uint32_t)(pf & 7), 0, D5_FLMB_SZ - 1) & ~63);
                    ui = v5_cbt_dyn(&rc, m, SM_FLMB, base, dmb, cb->used, ui, is_enc);
                    cval = cb->used_syms[ui];
                    if (!is_enc) v5_bw_write(&bw, cb->codewords[cval], cb->lengths[cval]);
                    fs->prev_fl_mb[bf][c][mb_st & 31] = (uint8_t)ui;
                    if (c == 0) ch0_mb[mb_st & 31] = (uint8_t)ui;
                    mb_st++;
                }
                int tc = cval;
                for (int k = 0; k < cdim; k++) {
                    int sbi = fl->subclass_books[cls][tc & ((1 << csub) - 1)]; tc >>= csub;
                    int lo = fl->lo_nb[idx], hi = fl->hi_nb[idx];
                    int interp_cur = v5_render_point(fl->x_list[lo], Y[lo], fl->x_list[hi], Y[hi], fl->x_list[idx]);
                    preds[idx] = interp_cur;
                    int sym = 0;
                    if (sbi >= 0) {
                        const V5CB *cb = &s->cbs[sbi];
                        if (is_enc) sym = v5_huff_dec(cb, &br);

                        int has_p = (c == 1 && !no_res[0]) ? 1 : (int)fs->has_prev_Y[bf][c];
                        int y_pred = interp_cur, d_nb = 0, d_nb_sgn = 1, pcurv_sgn = 1;
                        if (c == 1 && !no_res[0]) {
                            int pc = ch0_Y[idx] - ch0_pred[idx];
                            y_pred = interp_cur + pc;
                            int dl = Y[lo] - ch0_Y[lo], dh = Y[hi] - ch0_Y[hi];
                            d_nb = (dl < 0 ? -dl : dl) + (dh < 0 ? -dh : dh);
                            d_nb_sgn = (dl + dh < -1) ? 0 : ((dl + dh > 1) ? 2 : 1);
                            pcurv_sgn = (pc < -2) ? 0 : ((pc > 2) ? 2 : 1);
                        } else if (fs->has_prev_Y[bf][c]) {
                            int pc = fs->prev_Y[bf][c][idx] - fs->prev_pred[bf][c][idx];
                            y_pred = interp_cur + pc;
                            int dl = Y[lo] - fs->prev_Y[bf][c][lo], dh = Y[hi] - fs->prev_Y[bf][c][hi];
                            d_nb = (dl < 0 ? -dl : dl) + (dh < 0 ? -dh : dh);
                            d_nb_sgn = (dl + dh < -1) ? 0 : ((dl + dh > 1) ? 2 : 1);
                            pcurv_sgn = (pc < -2) ? 0 : ((pc > 2) ? 2 : 1);
                        }
                        if (y_pred < 0) y_pred = 0; else if (y_pred >= fl->range) y_pred = fl->range - 1;
                        int dnb_q = (d_nb <= 1) ? 0 : (d_nb <= 4 ? 1 : (d_nb <= 10 ? 2 : 3));

                        int16_t tier_pos[260], tier_neg[260];
                        int max_m = -1, target_m = 0, target_sgn = 0;
                        {
                            int s0 = v5_fl1_y_to_sym(y_pred, interp_cur, fl->range);
                            if (s0 < cb->entries && cb->lengths[s0]) { max_m = 0; tier_pos[0] = (int16_t)s0; tier_neg[0] = -1; if (is_enc && sym == s0) { target_m = 0; target_sgn = 0; } }
                        }
                        for (int d = 1; d < fl->range; d++) {
                            int sp = -1, sn = -1;
                            if (y_pred + d < fl->range) { int s1 = v5_fl1_y_to_sym(y_pred + d, interp_cur, fl->range); if (s1 < cb->entries && cb->lengths[s1]) sp = s1; }
                            if (y_pred - d >= 0)        { int s2 = v5_fl1_y_to_sym(y_pred - d, interp_cur, fl->range); if (s2 < cb->entries && cb->lengths[s2]) sn = s2; }
                            if (sp >= 0 || sn >= 0) {
                                max_m++; tier_pos[max_m] = (int16_t)sp; tier_neg[max_m] = (int16_t)sn;
                                if (is_enc) { if (sym == sp) { target_m = max_m; target_sgn = 1; } else if (sym == sn) { target_m = max_m; target_sgn = 0; } }
                            }
                        }
                        for (int u = 0; u < cb->used; u++) { int su = cb->used_syms[u]; if (su >= fl->range) { max_m++; tier_pos[max_m] = (int16_t)su; tier_neg[max_m] = -1; if (is_enc && sym == su) { target_m = max_m; target_sgn = 1; } } }

                        int pf = fs->prev_fl_sb[bf][c][sb_st & 63], pr = (c == 1) ? ch0_sb[sb_st & 63] : pf;
                        int pf2_sb = fs->prev2_fl_sb[bf][c][sb_st & 63];
                        int cc = v5_hash(((uint32_t)sbi << 10) | ((uint32_t)has_p << 9) | ((uint32_t)dnb_q << 7) | (uint32_t)(sb_st >> 1), P5_FL_SBC, 2047) & ~7;
                        int cf = v5_hash(((uint32_t)sbi << 16) | ((uint32_t)has_p << 15) | ((uint32_t)dnb_q << 13) | ((uint32_t)(sb_st & 63) << 6) |
                                         ((uint32_t)(pr > 3 ? 3 : pr) << 4) | ((uint32_t)(pf > 3 ? 3 : pf) << 2) | (uint32_t)(prev_sb_m > 3 ? 3 : prev_sb_m), P5_FL_SBF, 8191) & ~7;

                        PSET(PC_FL_SB_MAG);
                        int lim = max_m <= 6 ? max_m : 6, dec_m = 0;
                        for (int uk = 0; uk < lim; uk++) {
                            int dfl = D5_OFF_FL + v5_hash(((uint32_t)bf << 17) | ((uint32_t)c << 16) | ((uint32_t)dnb_q << 14) | ((uint32_t)(sb_st & 63) << 8) | ((uint32_t)(pr > 3 ? 3 : pr) << 6) | ((uint32_t)(pf > 3 ? 3 : pf) << 4) | ((uint32_t)(prev_sb_m > 3 ? 3 : prev_sb_m) << 2) | (uint32_t)(uk & 3), 0, D5_FL_SZ - 1);
                            int dfl2 = D5_OFF_FL2 + v5_hash(((uint32_t)bf << 15) | ((uint32_t)dnb_q << 13) | ((uint32_t)(sb_st & 63) << 6) | ((uint32_t)(pf > 3 ? 3 : pf) << 4) | ((uint32_t)(pf2_sb > 0) << 3) | (uint32_t)(uk & 7), 0, D5_FL2_SZ - 1);
                            int s_in[W_FL_IN], g_in[W_FL_IN];
                            s_in[0] = g_v5_stretch[m->prob[cc + uk]]; g_in[0] = 16;
                            s_in[1] = g_v5_stretch[m->prob[cf + uk]]; g_in[1] = m->cnt[cf + uk] < 16 ? (int)m->cnt[cf + uk] : 16;
                            s_in[2] = g_v5_stretch[v5_dget(m, SM_FL, dfl)]; g_in[2] = v5_dcnt(m, dfl) < 12 ? (int)(v5_dcnt(m, dfl) * 16 / 12) : 16;
                            s_in[3] = g_v5_stretch[v5_dget(m, SM_FL2, dfl2)]; g_in[3] = v5_dcnt(m, dfl2) < 8 ? (int)(v5_dcnt(m, dfl2) * 2) : 16;
                            int n_fl_in = 4;
#if V6_LIN64
                            int32_t ff24[24]; int lf_k = (((bf & 1) << 4) | (has_p << 3) | (uk & 7)) & (V6_LFL_K - 1);
                            int32_t *wlf = m->w_lfl[lf_k];
                            int x_span = fl->x_list[hi] - fl->x_list[lo];
                            int x_l = v5_ilog((uint32_t)(x_span > 0 ? x_span : 1));
                            int yp_d = y_pred - interp_cur; if (yp_d < -32) yp_d = -32; else if (yp_d > 32) yp_d = 32;
                            int yl_yh = Y[lo] - Y[hi]; int a_yh = yl_yh < 0 ? -yl_yh : yl_yh;
                            int x_pos_r = (fl->x_list[idx] - fl->x_list[lo]) * 32 / (x_span > 0 ? x_span : 1);
                            ff24[0]=16; ff24[1]=(d_nb>32?32:d_nb)-6; ff24[2]=(d_nb==0)?16:-8; ff24[3]=x_l*4-16;
                            ff24[4]=(pf>16?16:pf)*2-4; ff24[5]=(pf==0)?16:-8; ff24[6]=(pf2_sb>16?16:pf2_sb)*2-4; ff24[7]=(pr>16?16:pr)*2-4;
                            ff24[8]=(prev_sb_m>16?16:prev_sb_m)*2-4; ff24[9]=(prev_sb_m==0)?16:-8; ff24[10]=(prev2_sb_m>16?16:prev2_sb_m)*2-4;
                            ff24[11]=(interp_cur-(fl->range>>1))>>2; ff24[12]=yp_d; ff24[13]=(yp_d<0?-yp_d:yp_d)-4;
                            ff24[14]=(sb_st&63)-16; ff24[15]=(yl_yh>>1); if(ff24[15]<-32)ff24[15]=-32; else if(ff24[15]>32)ff24[15]=32;
                            ff24[16]=(a_yh>>1); if(ff24[16]>32)ff24[16]=32;
                            ff24[17]=(c?16:-16); ff24[18]=((pf>uk?16:-8)+(prev_sb_m>uk?16:-8))>>1; ff24[19]=(sbi&15)*2-14;
                            ff24[20]=(pf>uk && pf2_sb>uk)?16:-8; ff24[21]=(x_pos_r - 16);
                            ff24[22]=(step2[lo] && step2[hi])?12:-12; ff24[23]=(d_nb > 8)?16:-8;
                            int rfl_k = (((bf & 1) << 5) | ((d_nb >= 6) << 4) | ((pf > uk) << 3) | ((prev_sb_m > uk) << 2) | (uk & 3)) & 63;
                            int32_t *wrf = m->w_rfl[rfl_k], acc_f = 0, acc_rf = 0, norm_f = 1280;
                            v7_dot2_norm_s(wlf, wrf, ff24, 24, &acc_f, &acc_rf, &norm_f);
                            int z_lfl = -(acc_f  >> 9); if (z_lfl < -2048) z_lfl = -2048; else if (z_lfl > 2048) z_lfl = 2048;
                            int z_rfl = -(acc_rf >> 9); if (z_rfl < -2048) z_rfl = -2048; else if (z_rfl > 2048) z_rfl = 2048;
                            s_in[4] = z_lfl; g_in[4] = (m->lfl_seen[lf_k]  < 24) ? (int)(m->lfl_seen[lf_k]  * 16 / 24) : 16;
                            s_in[5] = z_rfl; g_in[5] = (m->rfl_seen[rfl_k] < 24) ? (int)(m->rfl_seen[rfl_k] * 16 / 24) : 16;
                            n_fl_in = 6;
#endif
                            int gt = v5_mix_step(&rc, m, m->w_fl[(((sbi & 31) << 3) | uk) & 255], n_fl_in, s_in, g_in, m->apm_fl, ((uk & 7) << 2) | dnb_q, target_m > uk, is_enc);
#if V6_LIN64
                            { int32_t err_f = (gt ? 4096 : 0) - (4096 - v5_sq12(z_lfl));
                              int32_t lr_f = m->csgd_lr ? m->csgd_lr : V6_P2_LR;
                              int32_t gf_l = (err_f * (lr_f << 4)) / norm_f;
                              int32_t lr_fe = m->csgd_lr ? m->csgd_lr : 20;
                              int32_t grf = (((gt ? 4096 : 0) - (4096 - v5_sq12(z_rfl))) * (lr_fe << 4)) / norm_f;
                              v7_upd2_s(wlf, wrf, ff24, 24, gf_l, grf, 32768); m->lfl_seen[lf_k]++; m->rfl_seen[rfl_k]++; }
#endif
                            v5_upd(m, cc + uk, gt); v5_upd(m, cf + uk, gt); v5_dupd(m, SM_FL, dfl, gt); v5_dupd(m, SM_FL2, dfl2, gt);
                            if (!gt) { dec_m = uk; break; }
                            dec_m = uk + 1;
                        }
                        if (max_m > 6 && dec_m == 6) {
                            PSET(PC_FL_SB_TAIL);
                            int rem_max = max_m - 6, max_eb = v5_ilog((uint32_t)(rem_max + 1)) - 1;
                            int val_r = is_enc ? (target_m - 6) : 0, val_eb = is_enc ? (v5_ilog((uint32_t)(val_r + 1)) - 1) : 0;
                            int pf_b = (pf > 15 ? 3 : (pf > 7 ? 2 : (pf > 3 ? 1 : 0)));
                            int dec_eb = 0;
                            for (int eb = 0; eb < max_eb; eb++) {
                                int ceg = P5_FL_EG + (((sbi & 15) << 8) | (dnb_q << 6) | (pf_b << 4) | (has_p << 3) | (eb & 7));
                                int deg = D5_OFF_FLEG + v5_hash(((uint32_t)bf << 15) | ((uint32_t)dnb_q << 13) | ((uint32_t)(sb_st & 63) << 7) | ((uint32_t)pf_b << 5) | ((uint32_t)(prev_sb_m > 7 ? 1 : 0) << 4) | (uint32_t)eb, 0, D5_FLEG_SZ - 1);
                                uint32_t nd = v5_dcnt(m, deg);
                                int z_base = !nd ? (int)g_v5_stretch[m->prob[ceg]] : ((320 * (int)g_v5_stretch[m->prob[ceg]] + (int)(nd < 12 ? 640 * nd / 12 : 640) * (int)g_v5_stretch[v5_dget(m, SM_FLEG, deg)]) / (320 + (int)(nd < 12 ? 640 * nd / 12 : 640)));
#if V6_EXTRA_LIN
                                int32_t ft12[12]; int lft_k = (((bf & 1) << 3) | (eb & 7)) & (V6_LFT_K - 1);
                                int32_t *wft = m->w_lft[lft_k];
                                int x_sp_t = fl->x_list[hi] - fl->x_list[lo];
                                ft12[0]=16; ft12[1]=(d_nb>32?32:d_nb)-10; ft12[2]=v5_ilog((uint32_t)(x_sp_t>0?x_sp_t:1))*4-16;
                                ft12[3]=(pf>32?32:pf)-8; ft12[4]=(pf2_sb>32?32:pf2_sb)-8; ft12[5]=(prev_sb_m>32?32:prev_sb_m)-8;
                                ft12[6]=(pr>32?32:pr)-8; ft12[7]=(Y[lo]>Y[hi]?Y[lo]-Y[hi]:Y[hi]-Y[lo])>>1; if(ft12[7]>32)ft12[7]=32;
                                ft12[8]=has_p?16:-16; ft12[9]=(sb_st&63)-16; ft12[10]=(rem_max>64?64:rem_max)>>1; ft12[11]=c?16:-16;
                                int32_t acc_ft=0, norm_ft=1024;
                                v6_dot_norm_s(wft, ft12, 12, &acc_ft, &norm_ft);
                                int z_lft = -(acc_ft >> 9); if(z_lft<-2048)z_lft=-2048; else if(z_lft>2048)z_lft=2048;
                                int w_ft = (m->lft_seen[lft_k] < 24) ? (int)(m->lft_seen[lft_k] * 16 / 24) : 16;
                                uint16_t p = v5_squash((z_base * 32 + z_lft * w_ft) / (32 + w_ft));
#else
                                uint16_t p = v5_squash(z_base);
#endif
                                int b = v5_bit(&rc, p, val_eb > eb, is_enc);
                                v5_upd(m, ceg, b); v5_dupd(m, SM_FLEG, deg, b);
#if V6_EXTRA_LIN
                                { int32_t eft = (b ? 4096 : 0) - (4096 - v5_sq12(z_lft));
                                  int32_t lrt = m->csgd_lr ? m->csgd_lr : V6_P2_LR;
                                  int32_t gft = (eft * (lrt << 4)) / norm_ft;
                                  v6_lin_upd_s(wft, ft12, 12, gft, 32768);
                                  m->lft_seen[lft_k]++; }
#endif
                                if (!b) { dec_eb = eb; break; }
                                dec_eb = eb + 1;
                            }
                            int base_r = (1 << dec_eb) - 1, span = (1 << dec_eb);
                            if (base_r + span > rem_max + 1) span = rem_max + 1 - base_r;
                            int sub = 0;
                            if (span > 1) {
                                int lo_s = 0, hi_s = span, nd_s = 1;
                                while (hi_s - lo_s > 1) {
                                    int mid = (lo_s + hi_s) >> 1;
                                    int cb_eg = P5_FL_EG + 2048 + (((dec_eb & 7) << 6) | (nd_s & 63));
                                    int b = v5_c1(&rc, m, cb_eg, (val_r - base_r) >= mid, is_enc);
                                    if (b) { lo_s = mid; nd_s = nd_s * 2 + 1; } else { hi_s = mid; nd_s *= 2; }
                                }
                                sub = lo_s;
                            }
                            dec_m = 6 + base_r + sub;
                        }
                        PSET(PC_FL_SB_SGN);
                        int cur_fl_sgn = 0;
                        if (tier_pos[dec_m] >= 0 && tier_neg[dec_m] >= 0) {
                            int pfs = fs->prev_fl_sb_sgn[bf][c][sb_st & 63];
                            int c0s = (c == 1) ? ch0_sb_sgn[sb_st & 63] : pfs;
                            int dfls = D5_OFF_FLS + v5_hash(((uint32_t)bf << 16) | ((uint32_t)has_p << 15) | ((uint32_t)d_nb_sgn << 13) | ((uint32_t)pcurv_sgn << 11) | ((uint32_t)(sb_st & 31) << 6) | ((uint32_t)(prev_sb_sgn + 1) << 4) | ((uint32_t)(pfs + 1) << 2) | (uint32_t)(c0s > 0), 0, D5_FLS_SZ - 1);
                            int c_s = P5_FL_SGN + (((has_p << 9) | (d_nb_sgn << 7) | (pcurv_sgn << 5) | ((sbi & 7) << 2) | (dec_m > 3 ? 3 : dec_m)) & 2047);
                            int s_in[W_FLS_IN], g_in[W_FLS_IN];
                            s_in[0] = g_v5_stretch[m->prob[c_s]]; g_in[0] = 16;
                            s_in[1] = g_v5_stretch[m->prob[cf + 7]]; g_in[1] = m->cnt[cf + 7] < 16 ? (int)m->cnt[cf + 7] : 16;
                            s_in[2] = g_v5_stretch[v5_dget(m, SM_FLS, dfls)]; g_in[2] = v5_dcnt(m, dfls) < 12 ? (int)(v5_dcnt(m, dfls) * 16 / 12) : 16;
                            int n_fls_in = 3;
#if V6_LIN64
                            int32_t sf12[12]; int lfs_k = (((bf & 1) << 3) | (has_p << 2) | (dec_m > 3 ? 3 : dec_m)) & (V6_LFS_K - 1);
                            int32_t *wls = m->w_lfs[lfs_k];
                            int yp_room = (fl->range - 1 - y_pred) - y_pred; if (yp_room < -64) yp_room = -64; else if (yp_room > 64) yp_room = 64;
                            int dl_h = (has_p) ? ((Y[lo] - fs->prev_Y[bf][c][lo]) + (Y[hi] - fs->prev_Y[bf][c][hi])) : 0; if (dl_h < -32) dl_h = -32; else if (dl_h > 32) dl_h = 32;
                            int pc_v = (has_p) ? (fs->prev_Y[bf][c][idx] - fs->prev_pred[bf][c][idx]) : 0; if (pc_v < -32) pc_v = -32; else if (pc_v > 32) pc_v = 32;
                            sf12[0]=16; sf12[1]=yp_room>>1; sf12[2]=dl_h; sf12[3]=pc_v;
                            sf12[4]=(y_pred-interp_cur); if(sf12[4]<-32)sf12[4]=-32; else if(sf12[4]>32)sf12[4]=32;
                            sf12[5]=prev_sb_sgn*16; sf12[6]=pfs*16; sf12[7]=c0s*16;
                            sf12[8]=(Y[hi]-Y[lo])>>1; if(sf12[8]<-32)sf12[8]=-32; else if(sf12[8]>32)sf12[8]=32;
                            sf12[9]=(dec_m>16?16:dec_m)*2; sf12[10]=v5_ilog((uint32_t)(fl->x_list[hi]-fl->x_list[lo]+1))*4-16;
                            sf12[11]=(Y[lo]+Y[hi]-2*interp_cur); if(sf12[11]<-32)sf12[11]=-32; else if(sf12[11]>32)sf12[11]=32;
                            int32_t acc_fs = 0, norm_fs = 1024;
                            v6_dot_norm_s(wls, sf12, 12, &acc_fs, &norm_fs);
                            int z_lfs = -(acc_fs >> 9); if (z_lfs < -2048) z_lfs = -2048; else if (z_lfs > 2048) z_lfs = 2048;
                            s_in[3] = z_lfs; g_in[3] = (m->lfs_seen[lfs_k] < 24) ? (int)(m->lfs_seen[lfs_k] * 16 / 24) : 16;
                            n_fls_in = 4;
#endif
                            int sbit = v5_mix_step(&rc, m, m->w_fls[((sbi & 31) << 2) | (has_p << 1) | (dec_m > 2)], n_fls_in, s_in, g_in, NULL, 0, target_sgn, is_enc);
#if V6_LIN64
                            { int32_t err_s = (sbit ? 4096 : 0) - (4096 - v5_sq12(z_lfs));
                              int32_t lr_s = m->csgd_lr ? m->csgd_lr : V6_P2_LR;
                              int32_t gs_l = (err_s * (lr_s << 4)) / norm_fs;
                              v6_lin_upd_s(wls, sf12, 12, gs_l, 32768);
                              m->lfs_seen[lfs_k]++; }
#endif
                            v5_upd(m, c_s, sbit); v5_upd(m, cf + 7, sbit); v5_dupd(m, SM_FLS, dfls, sbit);
                            sym = sbit ? tier_pos[dec_m] : tier_neg[dec_m]; cur_fl_sgn = sbit ? 1 : -1;
                        } else if (tier_pos[dec_m] >= 0) { sym = tier_pos[dec_m]; cur_fl_sgn = (dec_m > 0) ? 1 : 0; }
                        else                             { sym = tier_neg[dec_m]; cur_fl_sgn = -1; }
                        if (!is_enc) v5_bw_write(&bw, cb->codewords[sym], cb->lengths[sym]);
                        int fm_rec = dec_m > 255 ? 255 : dec_m;
                        prev2_sb_m = prev_sb_m; prev_sb_m = fm_rec; prev_sb_sgn = cur_fl_sgn;
                        fs->prev2_fl_sb[bf][c][sb_st & 63] = fs->prev_fl_sb[bf][c][sb_st & 63];
                        fs->prev_fl_sb[bf][c][sb_st & 63] = (uint8_t)fm_rec;
                        fs->prev_fl_sb_sgn[bf][c][sb_st & 63] = (int8_t)cur_fl_sgn;
                        if (c == 0) { ch0_sb[sb_st & 63] = (uint8_t)fm_rec; ch0_sb_sgn[sb_st & 63] = (int8_t)cur_fl_sgn; }
                        sb_st++;
                    }
                    if (sym) { step2[lo] = 1; step2[hi] = 1; step2[idx] = 1; Y[idx] = v5_fl1_sym_to_y(sym, interp_cur, fl->range); }
                    else     { step2[idx] = 0; Y[idx] = interp_cur; }
                    idx++;
                }
            }
            if (c == 0) { memcpy(ch0_Y, Y, sizeof(Y)); memcpy(ch0_pred, preds, sizeof(preds)); }
            memcpy(fs->prev_Y[bf][c], Y, sizeof(Y)); memcpy(fs->prev_pred[bf][c], preds, sizeof(preds));
            fs->has_prev_Y[bf][c] = 1;
            v5_render_floor(fl, Y, step2, n_half, fs->cur_fl_curve[c]);
        }

        for (int k = 0; k < mp->coupling_steps; k++) { int mg = mp->coupling_mag[k], ag = mp->coupling_ang[k]; if (!no_res[mg] || !no_res[ag]) no_res[mg] = no_res[ag] = 0; }

        /* ===================== RESIDUE ===================== */
        for (int sm = 0; sm < mp->submaps; sm++) {
            int dnd[V5_MAX_CH], r_ch = 0;
            for (int c = 0; c < ch; c++) if (mp->mux[c] == sm) dnd[r_ch++] = no_res[c];
            int ri = mp->residues[sm]; const V5Res *res = &s->residues[ri];
            int rtype = res->type, actual_size, eff_ch, eff_skip[V5_MAX_CH];
            if (rtype == 2) { int all_s = 1; for (int c = 0; c < r_ch; c++) if (!dnd[c]) all_s = 0; if (all_s) continue; actual_size = n_half * r_ch; eff_ch = 1; eff_skip[0] = 0; }
            else { actual_size = n_half; eff_ch = r_ch; for (int c = 0; c < r_ch; c++) eff_skip[c] = dnd[c]; }
            int rb = res->begin < actual_size ? res->begin : actual_size;
            int re = res->end < actual_size ? res->end : actual_size;
            int ps = res->part_size, ntr = re - rb; if (ntr <= 0) continue;
            int ptr = ntr / ps, ncls = res->classifications;
            const V5CB *cbc = &s->cbs[res->classbook]; int cw = cbc->dims;
            uint8_t *pf_mag = fs->prev_frame_mag[bf][ri], *pf2_mag = fs->prev2_frame_mag[bf][ri];
            uint8_t *pf_pmask = fs->prev_pass_mask[bf][ri];
            int8_t  *pf_sgn = fs->prev_frame_sgn[bf][ri], *pf2_sgn = fs->prev2_frame_sgn[bf][ri];
            int16_t *pf_val = fs->prev_frame_val[bf][ri];
            memset(fs->cur_val, 0, sizeof(int16_t) * (size_t)actual_size);
            memset(fs->cur_fv, 0, (size_t)actual_size + 448);
            int8_t *pf_alt = fs->pf_fv_alt[bf][ri];
            uint8_t *ema_t = fs->ema_t[bf][ri];
            memset(fs->cur_mag, 0, (size_t)actual_size); memset(fs->cur_pass_mask, 0, (size_t)actual_size);
            memset(fs->prev_pass_mag, 0, (size_t)actual_size); memset(fs->cur_sgn, 0, (size_t)actual_size);
            memset(fs->last_sgn, 0, (size_t)actual_size);
            int ch_st = (rtype == 2) ? 2 : 1;

            V5SignAR ar, ar_ang; memset(&ar, 0, sizeof(ar)); memset(&ar_ang, 0, sizeof(ar_ang));
            ar.m5[0]=320; ar.m5[1]=320; ar.m5[2]=320; ar.m5[3]=320; ar.m5[4]=224; ar.m5[5]=288;
            ar.m5[6]=240; ar.m5[7]=220; ar.m5[8]=220; ar.m5[9]=200; ar.m5[10]=240; ar.m5[11]=0;
            for (int ii = 0; ii < 12; ii++) ar_ang.m5[ii] = ar.m5[ii];
#if V5_PERSIST_M5
            if (fs->persist_m5_ok[bf][ri]) { for (int ii = 0; ii < 12; ii++) ar.m5[ii] = (fs->persist_m5[bf][ri][ii] * 3 + ar.m5[ii]) >> 2; }
            if (fs->persist_m5_ang_ok[bf][ri]) { for (int ii = 0; ii < 12; ii++) ar_ang.m5[ii] = (fs->persist_m5_ang[bf][ri][ii] * 3 + ar_ang.m5[ii]) >> 2; }
#endif

            uint8_t part_fl_mean[V5_MAX_PARTS] = {0}, part_fl_span[V5_MAX_PARTS] = {0}; int8_t part_fl_dfl[V5_MAX_PARTS] = {0};
            for (int p = 0; p < ptr && p < V5_MAX_PARTS; p++) {
                int s_cur = 0, s_prv = 0, b0 = rb + p * ps, cnt_b = 0, fmn = 255, fmx = 0;
                for (int u = 0; u < ps; u++) { int bidx = b0 + u, kbin = (rtype == 2) ? (bidx >> 1) : bidx; if (kbin < n_half) { int fv = fs->cur_fl_curve[0][kbin]; s_cur += fv; if (fv < fmn) fmn = fv; if (fv > fmx) fmx = fv; s_prv += fs->prev_fl_curve[bf][0][kbin]; cnt_b++; } }
                if (cnt_b > 0) { int mc = s_cur / cnt_b, mpv = s_prv / cnt_b; part_fl_mean[p] = (uint8_t)mc; part_fl_span[p] = (uint8_t)(fmx - fmn); int df = mc - mpv; if (df < -127) df = -127; else if (df > 127) df = 127; part_fl_dfl[p] = (int8_t)df; }
            }
            uint16_t cur_part_l1[V5_MAX_CH][V5_MAX_PARTS]; memset(cur_part_l1, 0, sizeof(cur_part_l1));

            for (int pass = 0; pass < res->max_pass; pass++) {
                int part_i = 0, loc_nz_mask = 0;
                while (part_i < ptr) {
                    if (pass == 0) {
                        PSET(PC_RES_CLS);
                        for (int j = 0; j < eff_ch; j++) {
                            if (eff_skip[j]) continue;
                            int digs[8] = {0};
                            if (is_enc) { int temp = v5_huff_dec(cbc, &br), t = temp; for (int k = cw - 1; k >= 0; k--) { digs[k] = t % ncls; t /= ncls; } }
                            int cnode = 0;
                            for (int k = 0; k < cw; k++) {
                                int pi_k = part_i + k;
                                uint32_t am = cbc->cls_factored ? cbc->cls_trie[cnode].allowed_mask : ((1u << ncls) - 1u);
                                int d = 0;
                                if ((am & (am - 1u)) == 0) { while (!((am >> d) & 1u)) d++; }
                                else {
                                    int cc, cf, dfl_q = 2, flm_q = 0, pl1_q = 0, fp2 = 0, fpl = 0;
                                    if (pi_k < ptr) {
                                        int lp = (pi_k > 0) ? fs->part_cls[j][pi_k - 1] : 0;
                                        int fp = fs->prev_part_cls[bf][ri][j][pi_k];
                                        fp2 = fs->prev2_part_cls[bf][ri][j][pi_k];
                                        fpl = (pi_k > 0) ? fs->prev_part_cls[bf][ri][j][pi_k - 1] : 0;
                                        uint16_t pl1 = fs->prev_part_l1[bf][ri][j][pi_k];
                                        pl1_q = (pl1 == 0) ? 0 : (pl1 <= 2 ? 1 : (pl1 <= 5 ? 2 : (pl1 <= 8 ? 3 : (pl1 <= 14 ? 4 : (pl1 <= 24 ? 5 : (pl1 <= 45 ? 6 : 7))))));
                                        int df = part_fl_dfl[pi_k];
                                        dfl_q = (df <= -12) ? 0 : (df <= -4 ? 1 : (df < 4 ? 2 : (df < 12 ? 3 : 4)));
                                        flm_q = part_fl_mean[pi_k] >> 5;
                                        int band = pi_k >> 2, lpt = lp > 5 ? 5 : lp, fpt = fp > 5 ? 5 : fp;
                                        cc = P5_CLS_C + (((ri * 32 + (band & 31)) & 127) << 3);
                                        cf = v5_hash(((uint32_t)ri << 16) | ((uint32_t)(band & 31) << 8) | ((uint32_t)lpt << 4) | (uint32_t)fpt, P5_CLS_F, 8191) & ~7;
                                    } else { cc = P5_CLS_C + 1016; cf = P5_CLS_C + 1016; }
                                    uint32_t rem = am; int step_k = 0;
                                    for (int cand = 0; cand < ncls; cand++) {
                                        if (!(rem & (1u << cand))) continue;
                                        rem &= ~(1u << cand); if (rem == 0) { d = cand; break; }
                                        int gt;
                                        if (step_k < 7) {
                                            int lp2 = (pi_k > 1 && pi_k < ptr) ? fs->part_cls[j][pi_k - 2] : 0;
                                            int lp1 = (pi_k > 0 && pi_k < ptr) ? fs->part_cls[j][pi_k - 1] : 0;
                                            int fp0 = (pi_k < ptr) ? fs->prev_part_cls[bf][ri][j][pi_k] : 0;
                                            int fpr = (pi_k + 1 < ptr) ? fs->prev_part_cls[bf][ri][j][pi_k + 1] : 0;
                                            int dcls = D5_OFF_CLS + v5_hash(((uint32_t)bf << 15) | ((uint32_t)ri << 12) | ((uint32_t)(pi_k & 127) << 5) | ((uint32_t)(lp2 > 3 ? 3 : lp2) << 3) | (uint32_t)step_k, 0, D5_CLS_SZ - 1);
                                            int dcls2 = D5_OFF_CLS2 + v5_hash(((uint32_t)bf << 18) | ((uint32_t)ri << 15) | ((uint32_t)(pi_k & 63) << 9) | ((uint32_t)(lp1 > 3 ? 3 : lp1) << 7) | ((uint32_t)(fp0 > 3 ? 3 : fp0) << 5) | ((uint32_t)(fpr > 3 ? 3 : fpr) << 3) | (uint32_t)step_k, 0, D5_CLS2_SZ - 1);
                                            int dcls3 = D5_OFF_CLS3 + v5_hash(((uint32_t)bf << 18) | ((uint32_t)ri << 15) | ((uint32_t)pl1_q << 12) | ((uint32_t)dfl_q << 9) | ((uint32_t)(fp2 > 3 ? 3 : fp2) << 7) | ((uint32_t)(fpl > 3 ? 3 : fpl) << 5) | ((uint32_t)(flm_q >> 1) << 3) | (uint32_t)step_k, 0, D5_CLS3_SZ - 1);
                                            int s_in[W_CLS_IN], g_in[W_CLS_IN];
                                            s_in[0] = g_v5_stretch[m->prob[cc + step_k]]; g_in[0] = 16;
                                            s_in[1] = g_v5_stretch[m->prob[cf + step_k]]; g_in[1] = m->cnt[cf + step_k] < 16 ? (int)m->cnt[cf + step_k] : 16;
                                            s_in[2] = g_v5_stretch[v5_dget(m, SM_CLS, dcls)];  g_in[2] = v5_dcnt(m, dcls) < 12 ? (int)(v5_dcnt(m, dcls) * 16 / 12) : 16;
                                            s_in[3] = g_v5_stretch[v5_dget(m, SM_CLS2, dcls2)]; g_in[3] = v5_dcnt(m, dcls2) < 8 ? (int)(v5_dcnt(m, dcls2) * 2) : 16;
                                            s_in[4] = g_v5_stretch[v5_dget(m, SM_CLS3, dcls3)]; g_in[4] = v5_dcnt(m, dcls3) < 8 ? (int)(v5_dcnt(m, dcls3) * 2) : 16;
                                            int n_cls_in = 5;
#if V6_LIN64
                                            int32_t cf24[24]; int lc_k = (((ri & 3) << 3) | (step_k & 7)) & (V6_LCL_K - 1);
                                            int32_t *wlc = m->w_lcl[lc_k];
                                            int pk_ok = (pi_k < ptr && pi_k < V5_MAX_PARTS);
                                            int fm_c = pk_ok ? (int)part_fl_mean[pi_k] : 128;
                                            int fm_l = (pk_ok && pi_k > 0) ? (int)part_fl_mean[pi_k - 1] : fm_c;
                                            int fm_r = (pk_ok && pi_k + 1 < ptr && pi_k + 1 < V5_MAX_PARTS) ? (int)part_fl_mean[pi_k + 1] : fm_c;
                                            int fsp  = pk_ok ? (int)part_fl_span[pi_k] : 0; if (fsp > 48) fsp = 48;
                                            int pl1_c = pk_ok ? (int)fs->prev_part_l1[bf][ri][j][pi_k] : 0; if (pl1_c > 48) pl1_c = 48;
                                            int pl1_l = (pk_ok && pi_k > 0) ? (int)fs->prev_part_l1[bf][ri][j][pi_k - 1] : pl1_c; if (pl1_l > 48) pl1_l = 48;
                                            int pl1_r = (pk_ok && pi_k + 1 < ptr) ? (int)fs->prev_part_l1[bf][ri][j][pi_k + 1] : pl1_c; if (pl1_r > 48) pl1_r = 48;
                                            int df_c = pk_ok ? (int)part_fl_dfl[pi_k] : 0; if (df_c < -32) df_c = -32; else if (df_c > 32) df_c = 32;
                                            cf24[0]=16; cf24[1]=(lp1-cand)*8; cf24[2]=(lp1>cand)?16:-12; cf24[3]=(lp2-cand)*6;
                                            cf24[4]=(fp0-cand)*8; cf24[5]=(fp0>cand)?16:-12; cf24[6]=(fpr-cand)*6; cf24[7]=(fp2-cand)*6; cf24[8]=(fpl-cand)*6;
                                            cf24[9]=pl1_c-12; cf24[10]=(pl1_c==0)?16:-8; cf24[11]=(pl1_l+pl1_r-24)>>1;
                                            cf24[12]=(fm_c-128)>>2; cf24[13]=df_c;
                                            cf24[14]=fm_c-fm_l; if(cf24[14]<-32)cf24[14]=-32; else if(cf24[14]>32)cf24[14]=32;
                                            cf24[15]=fm_r-fm_c; if(cf24[15]<-32)cf24[15]=-32; else if(cf24[15]>32)cf24[15]=32;
                                            cf24[16]=fsp-8; cf24[17]=(pi_k*32)/(ptr>0?ptr:1)-16; cf24[18]=(k*8)-12; cf24[19]=bf?16:-16;
                                            cf24[20]=(lp1>cand && fp0>cand)?20:-8;
                                            cf24[21]=(pl1_c > (cand + 1) * 4)?16:-12;
                                            cf24[22]=((int)fs->prev_frame_nz[bf][ri] - 64) >> 2;
                                            cf24[23]=(df_c < -4)?16:((df_c > 4)?-16:0);
                                            int rcl_k = (((bf & 1) << 5) | ((lp1 > cand) << 4) | ((fp0 > cand) << 3) | ((pl1_c > 8) << 2) | (step_k & 3)) & 63;
                                            int32_t *wrc = m->w_rcl[rcl_k], acc_c = 0, acc_rc = 0, norm_c = 1280;
                                            v7_dot2_norm_s(wlc, wrc, cf24, 24, &acc_c, &acc_rc, &norm_c);
                                            int z_lcls = -(acc_c  >> 9); if (z_lcls < -2048) z_lcls = -2048; else if (z_lcls > 2048) z_lcls = 2048;
                                            int z_rcl  = -(acc_rc >> 9); if (z_rcl  < -2048) z_rcl  = -2048; else if (z_rcl  > 2048) z_rcl  = 2048;
                                            s_in[5] = z_lcls; g_in[5] = (m->lcl_seen[lc_k]  < 24) ? (int)(m->lcl_seen[lc_k]  * 16 / 24) : 16;
                                            s_in[6] = z_rcl;  g_in[6] = (m->rcl_seen[rcl_k] < 24) ? (int)(m->rcl_seen[rcl_k] * 16 / 24) : 16;
                                            n_cls_in = 7;
#endif
                                            gt = v5_mix_step(&rc, m, m->w_cls[(((ri & 3) << 6) | (((pi_k >> 4) & 7) << 3) | (step_k & 7)) & 255], n_cls_in, s_in, g_in, m->apm_cls, ((step_k & 7) << 2) | ((ri & 1) << 1) | bf, digs[k] > cand, is_enc);
#if V6_LIN64
                                            { int32_t err_c = (gt ? 4096 : 0) - (4096 - v5_sq12(z_lcls));
                                              int32_t lr_c = m->csgd_lr ? m->csgd_lr : V6_P2_LR;
                                              int32_t gc_l = (err_c * (lr_c << 4)) / norm_c;
                                              int32_t lr_ce = m->csgd_lr ? m->csgd_lr : 20;
                                              int32_t grc = (((gt ? 4096 : 0) - (4096 - v5_sq12(z_rcl))) * (lr_ce << 4)) / norm_c;
                                              v7_upd2_s(wlc, wrc, cf24, 24, gc_l, grc, 32768); m->lcl_seen[lc_k]++; m->rcl_seen[rcl_k]++; }
#endif
                                            v5_upd(m, cc + step_k, gt); v5_upd(m, cf + step_k, gt); v5_dupd(m, SM_CLS, dcls, gt); v5_dupd(m, SM_CLS2, dcls2, gt); v5_dupd(m, SM_CLS3, dcls3, gt);
                                        } else gt = v5_c1(&rc, m, cc + 7, digs[k] > cand, is_enc);
                                        if (!gt) { d = cand; break; }
                                        step_k++;
                                    }
                                }
                                digs[k] = d;
                                if (cbc->cls_factored && k < cw - 1) cnode = cbc->cls_trie[cnode].child[d];
                                if (pi_k < ptr) {
                                    fs->part_cls[j][pi_k] = (uint8_t)d;
                                    fs->prev2_part_cls[bf][ri][j][pi_k] = fs->prev_part_cls[bf][ri][j][pi_k];
                                    fs->prev_part_cls[bf][ri][j][pi_k] = (uint8_t)d;
                                }
                            }
                            if (!is_enc) { int sym = 0; for (int k = 0; k < cw; k++) sym = sym * ncls + digs[k]; v5_bw_write(&bw, cbc->codewords[sym], cbc->lengths[sym]); }
                        }
                    }

                    for (int k = 0; k < cw && part_i < ptr; k++, part_i++) {
                        for (int j = 0; j < eff_ch; j++) {
                            if (eff_skip[j]) continue;
                            int vq_cls = fs->part_cls[j][part_i], bi = res->books[vq_cls][pass];
                            if (bi < 0) continue;
                            const V5CB *cb = &s->cbs[bi];
                            int step = cb->dims, count = ps / step, base_bin = rb + part_i * ps;
                            int band = (part_i >> 3); if (band > 5) band = 5;
                            int part_nz = 0, zrun = 0, part_l1 = 0, part_mx = 0;

                            int use_pb = 0, pb_min_l1 = 0, pb_max_l1 = 65535, pb_min_mx = 0, pb_max_mx = 65535;
#if V5_PBOUNDS
                            if (vq_cls < V5_MAX_CLS && res->bounds[vq_cls].valid && res->cls_npass[vq_cls] == 1 && cb->factored && cb->is_int_vals && eff_ch == 1) {
                                use_pb = 1;
                                pb_min_l1 = res->bounds[vq_cls].min_l1; pb_max_l1 = res->bounds[vq_cls].max_l1;
                                pb_min_mx = res->bounds[vq_cls].min_mx; pb_max_mx = res->bounds[vq_cls].max_mx;
                            }
#endif
                            int do_il_sgn = cb->interleave_sign;

                            for (int v = 0; v < count; v++) {
                                int sym = is_enc ? v5_huff_dec(cb, &br) : 0;
                                if (cb->factored) {
                                    int radix = cb->radix, mags[8] = {0}; int8_t sgns[8] = {0};
                                    if (is_enc) { int t = sym; for (int dm = 0; dm < step; dm++) { int dg = t % radix; t /= radix; mags[dm] = cb->digit_to_mag[dg]; sgns[dm] = cb->digit_to_sign[dg]; } }
                                    int node = 0, leaf = 0, vec_pat = 0;
                                    for (int dm = 0; dm < step; dm++) {
                                        int bidx = base_bin + v * step + dm, pos_in_part = v * step + dm, bins_left = ps - pos_in_part;
                                        int stp = (rtype == 2) ? (bidx & 1) : 0;
                                        uint32_t am = cb->trie[node].allowed_mask;

#if V5_PBOUNDS
                                        if (use_pb) {
                                            int l1_rem_max = pb_max_l1 - part_l1, l1_need = pb_min_l1 - part_l1;
                                            int max_future = (bins_left - 1) * cb->max_abs_val;
                                            int min_here = (l1_need > max_future) ? (l1_need - max_future) : 0;
                                            if (bins_left == 1 && part_mx < pb_min_mx && pb_min_mx > min_here) min_here = pb_min_mx;
                                            uint32_t bmask = 0;
                                            for (int cand = 0; cand < cb->n_mags; cand++) { int av = cb->mag_abs_val[cand]; if (av >= min_here && av <= l1_rem_max && av <= pb_max_mx) bmask |= (1u << cand); }
                                            if (am & bmask) am &= bmask;
                                        }
#endif
                                        int is_last_pass = (pass == res->cls_last_pass[vq_cls]);
#if V5_STEREO_POLAR
                                        if (rtype == 2 && stp == 1 && is_last_pass && s->stereo_polar_strict && cb->is_int_vals && bidx > rb) {
                                            int m_prev_zero = (fs->cur_val[bidx - 1] == 0);
                                            if (do_il_sgn || (m_prev_zero && dm > 0)) {
                                                int mv = do_il_sgn ? (int)fs->cur_val[bidx - 1] : cb->mag_abs_val[mags[dm - 1]];
                                                int polar_M = mv < 0 ? -mv : mv;
                                                int polar_Ap = (int)fs->cur_val[bidx];
                                                uint32_t pmask = 0;
                                                int lim2 = 2 * polar_M;
                                                if ((polar_Ap < 0 ? -polar_Ap : polar_Ap) <= lim2 && !(polar_M > 0 && polar_Ap == lim2)) pmask |= 1u;
                                                for (int cand = 1; cand < cb->n_mags; cand++) {
                                                    int av = cb->mag_abs_val[cand];
                                                    int vp = polar_Ap + av, vn = polar_Ap - av;
                                                    int pok = ((vp < 0 ? -vp : vp) <= lim2) && !(polar_M > 0 && vp == lim2);
                                                    int nok = ((vn < 0 ? -vn : vn) <= lim2) && !(polar_M > 0 && vn == lim2);
                                                    if (pok || nok) pmask |= (1u << cand);
                                                }
                                                if (am & pmask) am &= pmask;
                                            }
                                        }
#endif
                                        int mg = 0;
                                        if ((am & (am - 1u)) == 0) { while (!((am >> mg) & 1u)) mg++; }
                                        else {
                                            int pp_s = fs->prev_pass_mag[bidx], pp_st = pp_s >= 2 ? 2 : pp_s;
                                            int pp_nb = ((bidx >= ch_st && fs->prev_pass_mag[bidx - ch_st]) || (bidx + ch_st < actual_size && fs->prev_pass_mag[bidx + ch_st])) ? 1 : 0;
                                            int tf_s = pf_mag[bidx], tf_st = tf_s >= 2 ? 2 : tf_s;
                                            int tf_nb = ((bidx >= ch_st && pf_mag[bidx - ch_st]) || (bidx + ch_st < actual_size && pf_mag[bidx + ch_st])) ? 1 : 0;
                                            int lm = (bidx >= ch_st) ? fs->cur_mag[bidx - ch_st] : 0, lm_t = lm >= 2 ? 2 : lm;
                                            int st_pm = (rtype == 2 && stp == 1) ? fs->cur_mag[bidx - 1] : 0, st_pt = st_pm >= 2 ? 2 : st_pm;
                                            int dens = (part_nz == 0) ? 0 : (part_nz <= 2 ? 1 : (part_nz <= 6 ? 2 : 3));

                                            int bl_q = (bins_left <= 2) ? 0 : (bins_left <= 4 ? 1 : (bins_left <= 8 ? 2 : (bins_left <= 16 ? 3 : 4)));
                                            int slack = use_pb ? (pb_max_l1 - part_l1) : 15;
                                            int sl_q = (slack <= 1) ? 0 : (slack <= 2 ? 1 : (slack <= 4 ? 2 : (slack <= 8 ? 3 : 4)));
                                            int need = use_pb ? (pb_min_l1 - part_l1) : 0;
                                            int nd_q = (need <= 0) ? 0 : (need <= 1 ? 1 : (need <= 3 ? 2 : (need <= 6 ? 3 : 4)));
                                            int hit_mx = (use_pb && part_mx >= pb_min_mx) ? 1 : 0;
                                            int edge = (pos_in_part < 4) ? 0 : ((bins_left <= 4) ? 2 : 1);
                                            int pcls_edge = (edge == 0 && part_i > 0) ? fs->part_cls[j][part_i - 1] : ((edge == 2 && pass > 0 && part_i + 1 < ptr) ? fs->part_cls[j][part_i + 1] : vq_cls);
                                            int pb_ctx_nz = v5_hash(((uint32_t)bi << 11) | ((uint32_t)bl_q << 8) | ((uint32_t)sl_q << 5) | ((uint32_t)nd_q << 2) | ((uint32_t)hit_mx << 1) | (uint32_t)(edge == 2), P5_PB_NZ, 8191);
                                            int pb_ctx_gt = v5_hash(((uint32_t)bi << 10) | ((uint32_t)bl_q << 7) | ((uint32_t)sl_q << 4) | ((uint32_t)nd_q << 1) | (uint32_t)hit_mx, P5_PB_GT, 4095);
                                            int pb_dyn = D5_OFF_PB + v5_hash(((uint32_t)bi << 13) | ((uint32_t)edge << 11) | ((uint32_t)(pcls_edge & 7) << 8) | ((uint32_t)bl_q << 5) | ((uint32_t)nd_q << 2) | (uint32_t)(sl_q > 3 ? 3 : sl_q), 0, D5_PB_SZ - 1);

                                            int kbin = (rtype == 2) ? (bidx >> 1) : bidx, kc = (kbin < n_half) ? kbin : (n_half - 1);
                                            int fch = (rtype == 2 && ch >= 2) ? stp : 0;
                                            int f_cur = fs->cur_fl_curve[fch][kc], f_prv = fs->prev_fl_curve[bf][fch][kc];
                                            int dfl = f_cur - f_prv, dfl_q = (dfl <= -8) ? 0 : (dfl <= -2 ? 1 : (dfl < 2 ? 2 : (dfl < 8 ? 3 : 4)));
                                            int f_rel = f_cur - (int)part_fl_mean[part_i < V5_MAX_PARTS ? part_i : 0], fr_q = (f_rel <= -4) ? 0 : (f_rel < 4 ? 1 : 2);
                                            int flr_dyn = D5_OFF_FLR + v5_hash(((uint32_t)bi << 14) | ((uint32_t)stp << 13) | ((uint32_t)vq_cls << 9) | ((uint32_t)dfl_q << 6) | ((uint32_t)fr_q << 4) | ((uint32_t)tf_st << 2) | (uint32_t)lm_t, 0, D5_FLR_SZ - 1);




                                            int need_gt = 1;
                                            if (am & 1u) {
                                                PSET(PC_RES_NZ);
                                                uint32_t ck = ((uint32_t)bi << 9) | ((uint32_t)stp << 8) | ((uint32_t)vq_cls << 4) | ((uint32_t)(band >> 1) << 2) | (uint32_t)pp_st;
                                                int cc  = v5_hash(ck, P5_VQC_NZ, 8191);
                                                int cf1 = v5_hash((ck << 10) | ((uint32_t)pp_nb << 9) | ((uint32_t)tf_st << 7) | ((uint32_t)tf_nb << 6) | ((uint32_t)dens << 4) | ((uint32_t)(stp ? st_pt : lm_t) << 2) | (uint32_t)(vec_pat & 3), P5_VQF1_NZ, 65535);
                                                int cf2 = v5_hash(((uint32_t)bi << 13) | ((uint32_t)stp << 12) | ((uint32_t)vq_cls << 8) | ((uint32_t)(dm & 3) << 6) | ((uint32_t)(vec_pat & 7) << 3) | ((uint32_t)(stp ? st_pt : lm_t) << 1) | (uint32_t)(pp_s > 0), P5_VQF2_NZ, 32767);
                                                int mi_nz = (((bi & 31) << 5) | ((vq_cls & 7) << 2) | (stp << 1) | (pp_s > 0)) & 1023;
                                                int rm_pp = (bidx + ch_st < actual_size) ? (fs->prev_pass_mag[bidx + ch_st] > 0 ? 1 : 0) : 0;
                                                int lm2 = (bidx >= 2 * ch_st) ? (fs->cur_mag[bidx - 2 * ch_st] > 0 ? 1 : 0) : 0;
                                                int tf2_st = pf2_mag[bidx] >= 2 ? 2 : pf2_mag[bidx];
                                                int pcls_l = (part_i > 0) ? (fs->part_cls[j][part_i - 1] > 3 ? 3 : fs->part_cls[j][part_i - 1]) : 0;
                                                int pcls_r = (pass > 0 && part_i + 1 < ptr) ? (fs->part_cls[j][part_i + 1] > 3 ? 3 : fs->part_cls[j][part_i + 1]) : 0;
                                                int d3 = v5_hash(((uint32_t)bf << 14) | ((uint32_t)ri << 11) | (uint32_t)(bidx & 2047), 0, D5_BIN_SZ - 1);
                                                int d4 = D5_OFF_LOC + v5_hash(((uint32_t)bi << 15) | ((uint32_t)stp << 14) | ((uint32_t)vq_cls << 10) | ((uint32_t)(vec_pat & 15) << 6) | ((uint32_t)dens << 4) | ((uint32_t)(stp ? st_pt : lm_t) << 2) | ((uint32_t)lm2 << 1) | (uint32_t)rm_pp, 0, D5_LOC_SZ - 1);
                                                int d5 = D5_OFF_TMP + v5_hash(((uint32_t)bi << 14) | ((uint32_t)stp << 13) | ((uint32_t)vq_cls << 9) | ((uint32_t)tf_st << 7) | ((uint32_t)tf2_st << 5) | ((uint32_t)pcls_l << 3) | ((uint32_t)pcls_r << 1) | (uint32_t)(pp_s > 0), 0, D5_TMP_SZ - 1);
                                                int d6 = D5_OFF_BP + v5_hash(((uint32_t)bf << 15) | ((uint32_t)ri << 12) | ((uint32_t)pass << 9) | (uint32_t)(bidx & 511) | ((uint32_t)((bidx >> 9) & 3) << 16), 0, D5_BP_SZ - 1);
                                                int pfm = (pass < 8) ? pf_pmask[bidx] : 0, pf_sp = (pass < 8) ? ((pfm >> pass) & 1) : 0;
                                                int pf_hp = (pass > 0 && pass < 8) ? ((pfm & ((1u << pass) - 1u)) != 0) : 0;
                                                int zr = zrun <= 3 ? zrun : (zrun <= 6 ? 4 : (zrun <= 11 ? 5 : (zrun <= 19 ? 6 : 7)));
                                                int st_oth = (rtype == 2 && stp == 0 && bidx + 1 < actual_size) ? (fs->prev_pass_mag[bidx + 1] > 0) : (st_pt > 0);
                                                int d7 = D5_OFF_PM + v5_hash(((uint32_t)bi << 15) | ((uint32_t)stp << 14) | ((uint32_t)vq_cls << 10) | ((uint32_t)pf_sp << 9) | ((uint32_t)pf_hp << 8) | ((uint32_t)zr << 5) | ((uint32_t)lm_t << 3) | ((uint32_t)rm_pp << 2) | ((uint32_t)st_oth << 1) | (uint32_t)(pp_s > 0), 0, D5_PM_SZ - 1);
                                                int hbin = (rtype == 2) ? (((bidx >> 1) >> 1) << 1) | stp : (bidx >> 1);
                                                int h_nz = (hbin > 0 && hbin < actual_size && (fs->cur_mag[hbin] > 0 || pf_mag[hbin] > 0)) ? 1 : 0;
                                                int pf_l = (bidx >= ch_st && pf_mag[bidx - ch_st] > 0) ? 1 : 0;
                                                int pf_r = (bidx + ch_st < actual_size && pf_mag[bidx + ch_st] > 0) ? 1 : 0;
                                                int d8 = D5_OFF_HARM + v5_hash(((uint32_t)bi << 14) | ((uint32_t)stp << 13) | ((uint32_t)(part_i & 63) << 7) | ((uint32_t)h_nz << 6) | ((uint32_t)pf_l << 5) | ((uint32_t)pf_r << 4) | ((uint32_t)(v & 3) << 2) | (uint32_t)(vec_pat & 3), 0, D5_HARM_SZ - 1);

                                                int s_in[W_NZ_PAD] = {0}, g_in[W_NZ_PAD] = {0};
                                                s_in[0]  = g_v5_stretch[m->prob[cc]];             g_in[0]  = 16;
                                                s_in[1]  = g_v5_stretch[m->prob[cf1]];            g_in[1]  = m->cnt[cf1] < 16 ? (int)m->cnt[cf1] : 16;
                                                s_in[2]  = g_v5_stretch[m->prob[cf2]];            g_in[2]  = m->cnt[cf2] < 16 ? (int)m->cnt[cf2] : 16;
                                                s_in[3]  = g_v5_stretch[v5_dget(m, SM_BIN, d3)];  g_in[3]  = v5_dcnt(m, d3) < 8 ? (int)(v5_dcnt(m, d3) * 2) : 16;
                                                s_in[4]  = g_v5_stretch[v5_dget(m, SM_LOC, d4)];  g_in[4]  = v5_dcnt(m, d4) < 12 ? (int)(v5_dcnt(m, d4) * 16 / 12) : 16;
                                                s_in[5]  = g_v5_stretch[v5_dget(m, SM_TMP, d5)];  g_in[5]  = v5_dcnt(m, d5) < 12 ? (int)(v5_dcnt(m, d5) * 16 / 12) : 16;
                                                s_in[6]  = g_v5_stretch[v5_dget(m, SM_BP,  d6)];  g_in[6]  = v5_dcnt(m, d6) < 8 ? (int)(v5_dcnt(m, d6) * 2) : 16;
                                                s_in[7]  = g_v5_stretch[v5_dget(m, SM_PM,  d7)];  g_in[7]  = v5_dcnt(m, d7) < 12 ? (int)(v5_dcnt(m, d7) * 16 / 12) : 16;
                                                s_in[8]  = g_v5_stretch[v5_dget(m, SM_HARM,d8)];  g_in[8]  = v5_dcnt(m, d8) < 12 ? (int)(v5_dcnt(m, d8) * 16 / 12) : 16;
                                                int nin = 9;
#if V5_PBOUNDS
                                                s_in[nin] = g_v5_stretch[m->prob[pb_ctx_nz]];          g_in[nin] = m->cnt[pb_ctx_nz] < 16 ? (int)m->cnt[pb_ctx_nz] : 16; nin++;
                                                s_in[nin] = g_v5_stretch[v5_dget(m, SM_PB, pb_dyn)];   g_in[nin] = v5_dcnt(m, pb_dyn) < 12 ? (int)(v5_dcnt(m, pb_dyn) * 16 / 12) : 16; nin++;
#endif
#if V5_FLR
                                                s_in[nin] = g_v5_stretch[v5_dget(m, SM_FLR, flr_dyn)]; g_in[nin] = v5_dcnt(m, flr_dyn) < 12 ? (int)(v5_dcnt(m, flr_dyn) * 16 / 12) : 16; nin++;
#endif
#if V5_NZE
                                                s_in[nin] = g_v5_stretch[v5_dget(m, SM_NZE, nz_ext)];  g_in[nin] = v5_dcnt(m, nz_ext) < 12 ? (int)(v5_dcnt(m, nz_ext) * 16 / 12) : 16; nin++;
#endif
#if V5_BHIST
                                                s_in[nin] = g_v5_stretch[v5_dget(m, SM_BH, bh_dyn)];   g_in[nin] = v5_dcnt(m, bh_dyn) < 12 ? (int)(v5_dcnt(m, bh_dyn) * 16 / 12) : 16; nin++;
                                                s_in[nin] = g_v5_stretch[v5_dget(m, SM_PP, pp_dyn)];   g_in[nin] = v5_dcnt(m, pp_dyn) < 12 ? (int)(v5_dcnt(m, pp_dyn) * 16 / 12) : 16; nin++;
#endif
                                                int mi_nz2 = (((vq_cls & 7) << 6) | (tf_st << 4) | (dens << 2) | ((lm_t > 0) << 1) | (band >= 3)) & 511;
                                                int apm_c = ((vq_cls & 7) << 3) | ((pass & 3) << 1) | (pp_s > 0);
#if V6_LIN64
                                                int32_t lf[80];
                                                int bl_eff = bins_left > 0 ? bins_left : 1;
                                                int need_r = (use_pb && need > 0) ? ((need * 64) / bl_eff) : 0; if (need_r > 64) need_r = 64;
                                                int slk_r = use_pb ? ((slack * 32) / bl_eff) : 32; if (slk_r > 64) slk_r = 64;
                                                int pos_c = ((pos_in_part * 2 - ps) * 32) / ps;
                                                int p_l = (part_i > 0) ? (int)fs->part_cls[j][part_i - 1] : vq_cls;
                                                int p_r = (pass > 0 && part_i + 1 < ptr) ? (int)fs->part_cls[j][part_i + 1] : vq_cls;
                                                int f_l1 = (kc >= 1) ? fs->cur_fl_curve[fch][kc - 1] : f_cur;
                                                int f_r1 = (kc + 1 < n_half) ? fs->cur_fl_curve[fch][kc + 1] : f_cur;
                                                int f_l4 = (kc >= 4) ? fs->cur_fl_curve[fch][kc - 4] : f_cur;
                                                int f_r4 = (kc + 4 < n_half) ? fs->cur_fl_curve[fch][kc + 4] : f_cur;
                                                int f_prv2 = fs->prev2_fl_curve[bf][fch][kc];
                                                int c1 = (bidx >= ch_st) ? fs->cur_mag[bidx - ch_st] : 0; if (c1 > 5) c1 = 5;
                                                int c2 = (bidx >= 2*ch_st) ? fs->cur_mag[bidx - 2*ch_st] : 0; if (c2 > 5) c2 = 5;
                                                int c3 = (bidx >= 3*ch_st) ? fs->cur_mag[bidx - 3*ch_st] : 0; if (c3 > 4) c3 = 4;
                                                int c47 = 0, c47_sum = 0;
                                                for (int dd = 4; dd <= 7; dd++) if (bidx >= dd*ch_st) { int cm = fs->cur_mag[bidx - dd*ch_st]; if (cm) { c47++; c47_sum += (cm > 3 ? 3 : cm); } }
                                                int kb_h = (rtype == 2) ? (bidx >> 1) : bidx;
                                                int b2x = (kb_h * 2 < n_half) ? (rtype == 2 ? ((kb_h * 2) << 1) | stp : kb_h * 2) : -1;
                                                int bhf = (kb_h >= 2) ? (rtype == 2 ? ((kb_h >> 1) << 1) | stp : (kb_h >> 1)) : -1;
                                                int pfm0 = pf_mag[bidx] > 6 ? 6 : pf_mag[bidx];
                                                int pfm_l1 = (bidx >= ch_st) ? (pf_mag[bidx - ch_st] > 4 ? 4 : pf_mag[bidx - ch_st]) : 0;
                                                int pfm_r1 = (bidx + ch_st < actual_size) ? (pf_mag[bidx + ch_st] > 4 ? 4 : pf_mag[bidx + ch_st]) : 0;
                                                int f_rat = 16 + (f_prv - f_cur); if (f_rat < 2) f_rat = 2; else if (f_rat > 48) f_rat = 48;
                                                int pf_resc = (pfm0 * f_rat) >> 2; if (pf_resc > 48) pf_resc = 48;
                                                int pf_env = pfm0 + pfm_l1 + pfm_r1
                                                    + ((bidx >= 2*ch_st) ? (pf_mag[bidx - 2*ch_st] > 3 ? 3 : pf_mag[bidx - 2*ch_st]) : 0)
                                                    + ((bidx + 2*ch_st < actual_size) ? (pf_mag[bidx + 2*ch_st] > 3 ? 3 : pf_mag[bidx + 2*ch_st]) : 0);
                                                int pf_env_resc = (pf_env * f_rat) >> 4; if (pf_env_resc > 48) pf_env_resc = 48;
                                                int pp_r1 = (bidx + ch_st < actual_size) ? (fs->prev_pass_mag[bidx + ch_st] > 3 ? 3 : fs->prev_pass_mag[bidx + ch_st]) : 0;
                                                int pp_r2 = (bidx + 2*ch_st < actual_size) ? (fs->prev_pass_mag[bidx + 2*ch_st] > 3 ? 3 : fs->prev_pass_mag[bidx + 2*ch_st]) : 0;
                                                int pp_l1 = (bidx >= ch_st) ? (fs->prev_pass_mag[bidx - ch_st] > 3 ? 3 : fs->prev_pass_mag[bidx - ch_st]) : 0;
                                                int pp_l2 = (bidx >= 2*ch_st) ? (fs->prev_pass_mag[bidx - 2*ch_st] > 3 ? 3 : fs->prev_pass_mag[bidx - 2*ch_st]) : 0;
                                                int part_dens_cur = (part_l1 * 16) / (pos_in_part + 2); if (part_dens_cur > 48) part_dens_cur = 48;
                                                int part_nz_r = (part_nz * 32) / (pos_in_part + 2); if (part_nz_r > 32) part_nz_r = 32;
                                                int pfm2_0 = pf2_mag[bidx] > 4 ? 4 : pf2_mag[bidx];
                                                int prev_pl1_v = (part_i < V5_MAX_PARTS) ? (int)fs->prev_part_l1[bf][ri][j][part_i] : 0; if (prev_pl1_v > 48) prev_pl1_v = 48;
                                                int dfl_v = f_cur - f_prv; if (dfl_v < -32) dfl_v = -32; else if (dfl_v > 32) dfl_v = 32;
                                                int dfl2_v = f_cur - f_prv2; if (dfl2_v < -32) dfl2_v = -32; else if (dfl2_v > 32) dfl2_v = 32;
                                                lf[0]=16; lf[1]=need_r; lf[2]=slk_r-24; lf[3]=hit_mx?16:-16; lf[4]=pos_c;
                                                lf[5]=((p_r-p_l)*pos_c)>>3; lf[6]=(p_l+p_r-2*vq_cls)*6; lf[7]=(f_cur-128)>>2;
                                                lf[8]=dfl_v;
                                                lf[9]=(f_cur-(int)part_fl_mean[part_i<V5_MAX_PARTS?part_i:0]); if(lf[9]<-32)lf[9]=-32; else if(lf[9]>32)lf[9]=32;
                                                lf[10]=(2*f_cur-f_l4-f_r4)>>1; if(lf[10]<-32)lf[10]=-32; else if(lf[10]>32)lf[10]=32;
                                                lf[11]=c1*10; lf[12]=c2*10; lf[13]=c3*10; lf[14]=c47*8;
                                                lf[15]=(zrun>16?16:zrun)*2-8; lf[16]=pfm0*10; lf[17]=pf_resc; lf[18]=pf_env*3;
                                                lf[19]=pfm2_0*10; lf[20]=((int)ema_t[bidx]-64)>>2;
                                                lf[21]=(bhf>=0&&(fs->cur_mag[bhf]||pf_mag[bhf]))?16:-4;
                                                lf[22]=(b2x>=0&&b2x<actual_size&&pf_mag[b2x])?16:-4;
                                                lf[23]=(pp_s>4?4:pp_s)*12; lf[24]=pp_r1*12; lf[25]=pp_r2*10; lf[26]=pp_l1*10;
                                                lf[27]=part_dens_cur-12; lf[28]=(dm>0&&mags[dm-1]>0)?16:-8; lf[29]=(dm>1&&mags[dm-2]>0)?16:-8;
                                                lf[30]=(need_r*(pos_c+32))>>6;
                                                lf[31]=(rtype==2&&stp==1)?((st_pm>4?4:st_pm)*12):((bidx>=ch_st&&pf_mag[bidx-ch_st]&&fs->cur_mag[bidx-ch_st])?16:0);
                                                lf[32]=(c1==0)?16:-12;
                                                lf[33]=(pfm0==0)?16:-12;
                                                lf[34]=(pfm0==0 && pfm_l1>0 && pfm_r1>0)?20:-4;
                                                lf[35]=(c1>0 && c2>0)?16:-8;
                                                lf[36]=(pfm0 - pfm2_0) * 8;
                                                lf[37]=pf_env_resc;
                                                lf[38]=pfm_l1*10 + pfm_r1*10 - 12;
                                                lf[39]=pf_sp?16:-12;
                                                lf[40]=pf_hp?16:-12;
                                                lf[41]=(use_pb && slack<=2)?24:-4;
                                                lf[42]=(use_pb && !hit_mx && bins_left<=3)?24:-4;
                                                lf[43]=part_nz_r - 12;
                                                lf[44]=(f_r1 - f_l1)*4; if(lf[44]<-32)lf[44]=-32; else if(lf[44]>32)lf[44]=32;
                                                lf[45]=prev_pl1_v - 12;
                                                lf[46]=(vq_cls - (int)fs->prev_part_cls[bf][ri][j][part_i < V5_MAX_PARTS ? part_i : 0]) * 8;
                                                lf[47]=(rtype==2&&stp==1)?(((int)fs->cur_fl_curve[0][kc]-(int)fs->cur_fl_curve[1][kc])*2):((dm==0)?12:((dm==step-1)?-12:0));
                                                if(lf[47]<-32)lf[47]=-32; else if(lf[47]>32)lf[47]=32;
                                                lf[48]=(c1 >= 2)?16:-8; lf[49]=(pfm0 >= 2)?16:-8;
                                                lf[50]=(pfm0 > 0 && c1 > 0)?16:-8; lf[51]=(pfm0 > 0 && pp_s > 0)?16:-8;
                                                lf[52]=(pfm0 == 0 && pfm2_0 > 0)?16:-4; lf[53]=c47_sum * 4 - 8;
                                                lf[54]=bf ? 16 : -16;
                                                lf[55]=(part_i < V5_MAX_PARTS) ? ((int)part_fl_span[part_i] - 8) : 0; if(lf[55]>32)lf[55]=32;
                                                lf[56]=(n_half > 0 ? ((kc << 5) >> (v5_ilog((uint32_t)n_half) - 1)) : 0) - 16;
                                                lf[57]=(kc < 32) ? 16 : ((kc > (n_half * 3) / 4) ? -16 : 0);
                                                lf[58]=(pp_l2 + pp_l1 + pp_r1 + pp_r2) * 5 - 10;
                                                lf[59]=dfl2_v; lf[60]=(dfl_v > 4) ? 16 : ((dfl_v < -4) ? -16 : 0);
                                                lf[61]=((int)fs->prev_frame_nz[bf][ri] - 64) >> 2;
                                                lf[62]=(dm > 0 && mags[dm - 1] > 1) ? 16 : ((dm > 0 && mags[0] > 0) ? 8 : -8);
                                                lf[63]=(bidx >= 2*ch_st && fs->cur_sgn[bidx - ch_st] != 0 && fs->cur_sgn[bidx - ch_st] == -fs->cur_sgn[bidx - 2*ch_st]) ? 12 : -4;
                                                int lin_k = (((bi & 63) << 3) | ((bf & 1) << 2) | (stp << 1) | (pp_s > 0)) & 511;
                                                int b3x = (kb_h * 3 < n_half) ? (rtype == 2 ? ((kb_h * 3) << 1) | stp : kb_h * 3) : -1;
                                                int b4x = (kb_h * 4 < n_half) ? (rtype == 2 ? ((kb_h * 4) << 1) | stp : kb_h * 4) : -1;
                                                int b3d = (kb_h >= 3) ? (rtype == 2 ? ((kb_h / 3) << 1) | stp : (kb_h / 3)) : -1;
                                                int occ2d = (c1>0)+(c2>0)+(pfm0>0)+(pfm_l1>0)+(pfm_r1>0)+(pfm2_0>0)+(pp_s>0)+(pp_r1>0);
                                                int v_rem = step - 1 - dm; int v_l1 = 0; for (int uu = 0; uu < dm; uu++) v_l1 += (mags[uu] > 3 ? 3 : mags[uu]);
                                                lf[64]=(b3x>=0&&b3x<actual_size&&pf_mag[b3x])?16:-4;
                                                lf[65]=(b4x>=0&&b4x<actual_size&&pf_mag[b4x])?16:-4;
                                                lf[66]=(b3d>=0&&(fs->cur_mag[b3d]||pf_mag[b3d]))?16:-4;
                                                lf[67]=(b2x>=0&&b2x<actual_size&&fs->cur_fl_curve[fch][kb_h*2]>f_cur+4)?16:-8;
                                                lf[68]=occ2d*6 - 16;
                                                lf[69]=(occ2d==0)?20:-8;
                                                lf[70]=(pf_resc * need_r) >> 5; if(lf[70]>48)lf[70]=48;
                                                lf[71]=(c1 * pf_resc) >> 3; if(lf[71]>48)lf[71]=48;
                                                lf[72]=(dfl_v * pfm0) >> 2; if(lf[72]<-32)lf[72]=-32; else if(lf[72]>32)lf[72]=32;
                                                lf[73]=v_rem*6 - 8;
                                                lf[74]=v_l1*6 - 6;
                                                lf[75]=(dm==0&&bidx>=ch_st&&fs->cur_mag[bidx-ch_st]==0)?16:-8;
                                                lf[76]=(bf ? (pf_resc - 12) : (c1*8 - 12));
                                                lf[77]=(bf ? (dfl_v) : (f_r1 - f_l1)*3); if(lf[77]<-32)lf[77]=-32; else if(lf[77]>32)lf[77]=32;
                                                lf[78]=(need_r > 0 && slk_r <= 8)?24:-4;
                                                lf[79]=(pf_env_resc * (c1 > 0 ? 2 : 1)) >> 1; if(lf[79]>48)lf[79]=48;
                                                if (rtype == 2) {
                                                    int st_mv = (stp == 1 && bidx > rb) ? ((do_il_sgn || fs->cur_val[bidx - 1] != 0) ? (int)fs->cur_val[bidx - 1] : ((dm > 0) ? cb->mag_abs_val[mags[dm - 1]] : (int)fs->cur_mag[bidx - 1])) : 0;
                                                    if (st_mv < 0) st_mv = -st_mv;
                                                    int st_av = (stp == 1) ? (int)fs->cur_val[bidx] : 0; if (st_av < 0) st_av = -st_av;
                                                    int st_hr = 2 * st_mv - st_av; if (st_hr < -8) st_hr = -8; else if (st_hr > 16) st_hr = 16;
                                                    int opp_pf = stp ? (bidx >= 1 ? (pf_mag[bidx - 1] > 4 ? 4 : pf_mag[bidx - 1]) : 0) : (bidx + 1 < actual_size ? (pf_mag[bidx + 1] > 4 ? 4 : pf_mag[bidx + 1]) : 0);
                                                    int opp_pp = stp ? (bidx >= 1 ? (fs->prev_pass_mag[bidx - 1] > 3 ? 3 : fs->prev_pass_mag[bidx - 1]) : 0) : (bidx + 1 < actual_size ? (fs->prev_pass_mag[bidx + 1] > 3 ? 3 : fs->prev_pass_mag[bidx + 1]) : 0);
                                                    int opp_l1 = stp ? (bidx >= 3 ? (fs->cur_mag[bidx - 3] > 4 ? 4 : fs->cur_mag[bidx - 3]) : 0) : (bidx >= 1 ? (fs->cur_mag[bidx - 1] > 4 ? 4 : fs->cur_mag[bidx - 1]) : 0);
                                                    int df_opp = ((int)fs->cur_fl_curve[1 - stp][kc] - (int)fs->prev_fl_curve[bf][1 - stp][kc]); if (df_opp < -32) df_opp = -32; else if (df_opp > 32) df_opp = 32;
                                                    lf[1]  = stp ? ((st_mv > 12 ? 12 : st_mv) * 4) : (opp_pf * 10);
                                                    lf[2]  = stp ? (st_hr * 3 - 8) : (opp_pp * 12 - 8);
                                                    lf[3]  = stp ? (st_mv == 0 ? -24 : (st_mv == 1 ? 4 : 16)) : (opp_l1 * 8 - 8);
                                                    lf[30] = df_opp;
                                                    lf[41] = (opp_pf > 0) ? 18 : -8;
                                                    lf[42] = (opp_pp > 0) ? 18 : -8;
                                                    lf[70] = stp ? ((st_mv > 8 ? 8 : st_mv) * (pfm0 > 0 ? 5 : 2)) : (((int)fs->cur_fl_curve[1][kc] - (int)fs->cur_fl_curve[0][kc]) * 2);
                                                    if (lf[70] < -32) lf[70] = -32; else if (lf[70] > 48) lf[70] = 48;
                                                    lf[78] = stp ? (opp_l1 * 8 - 8) : ((bidx + 1 < actual_size && pf2_mag[bidx + 1] > 0) ? 16 : -6);
                                                }
                                                int rnz_k = (((bf & 1) << 7) | ((pass > 0) << 6) | ((pfm0 > 0) << 5) | ((c1 > 0) << 4) | ((c2 > 0) << 3) | ((rtype == 2 ? (st_pm > 0) : (use_pb && need > 0)) << 2) | ((pp_s > 0) << 1) | (band >= 2)) & 255;
                                                int pos_q = (pos_in_part * 4) / (ps > 0 ? ps : 1); if (pos_q > 3) pos_q = 3;
                                                int pnz_k = (((vq_cls & 7) << 5) | (pos_q << 3) | ((dens >= 2) << 2) | ((dfl_v > 0) << 1) | (rtype == 2 ? stp : (hit_mx ? 1 : 0))) & 255;
                                                int32_t *wl = m->w_lnz[lin_k], *wrn = m->w_rnz[rnz_k], *wpn = m->w_pnz[pnz_k];
                                                int32_t acc_l = 0, acc_rn = 0, acc_pn = 0, norm_l = 2048;
                                                v7_dot3_norm_s(wl, wrn, wpn, lf, V6_LNZ_F, &acc_l, &acc_rn, &acc_pn, &norm_l);
                                                int z_lin = -(acc_l  >> 9); if (z_lin < -2048) z_lin = -2048; else if (z_lin > 2048) z_lin = 2048;
                                                int z_rnz = -(acc_rn >> 9); if (z_rnz < -2048) z_rnz = -2048; else if (z_rnz > 2048) z_rnz = 2048;
                                                int z_pnz = -(acc_pn >> 9); if (z_pnz < -2048) z_pnz = -2048; else if (z_pnz > 2048) z_pnz = 2048;
                                                s_in[nin] = z_lin; g_in[nin] = (m->lnz_seen[lin_k] < 32) ? (int)(m->lnz_seen[lin_k] >> 1) : 16; nin++;
                                                s_in[nin] = z_rnz; g_in[nin] = (m->rnz_seen[rnz_k] < 32) ? (int)(m->rnz_seen[rnz_k] >> 1) : 16; nin++;
                                                s_in[nin] = z_pnz; g_in[nin] = (m->pnz_seen[pnz_k] < 32) ? (int)(m->pnz_seen[pnz_k] >> 1) : 16; nin++;
#endif
                                                int is_nz = v5_mix2_step(&rc, m, m->w_nz[mi_nz], m->w_nz2[mi_nz2], nin, s_in, g_in, m->apm_nz, apm_c, NULL, 0, mags[dm] > 0, is_enc);
#if V6_LIN64
                                                { int32_t err_l = (is_nz ? 4096 : 0) - (4096 - v5_sq12(z_lin));
                                                  int32_t lr_n = m->csgd_lr ? m->csgd_lr : V6_P2_LR;
                                                  int32_t gl = (err_l * (lr_n << 4)) / norm_l;
                                                  int32_t lr_ex = m->csgd_lr ? m->csgd_lr : 20;
                                                  int32_t grn = (((is_nz ? 4096 : 0) - (4096 - v5_sq12(z_rnz))) * (lr_ex << 4)) / norm_l;
                                                  int32_t gpn = (((is_nz ? 4096 : 0) - (4096 - v5_sq12(z_pnz))) * (lr_ex << 4)) / norm_l;
                                                  v7_upd3_s(wl, wrn, wpn, lf, V6_LNZ_F, gl, grn, gpn, 32768);
                                                  m->lnz_seen[lin_k]++; m->rnz_seen[rnz_k]++; m->pnz_seen[pnz_k]++; }
#endif
                                                v5_upd(m, cc, is_nz); v5_upd(m, cf1, is_nz); v5_upd(m, cf2, is_nz);
                                                v5_dupd(m, SM_BIN, d3, is_nz); v5_dupd(m, SM_LOC, d4, is_nz); v5_dupd(m, SM_TMP, d5, is_nz);
                                                v5_dupd(m, SM_BP,  d6, is_nz); v5_dupd(m, SM_PM,  d7, is_nz); v5_dupd(m, SM_HARM,d8, is_nz);
#if V5_PBOUNDS
                                                v5_upd(m, pb_ctx_nz, is_nz); v5_dupd(m, SM_PB, pb_dyn, is_nz);
#endif
#if V5_FLR
                                                v5_dupd(m, SM_FLR, flr_dyn, is_nz);
#endif
#if V5_NZE
                                                v5_dupd(m, SM_NZE, nz_ext, is_nz);
#endif
#if V5_BHIST
                                                v5_dupd(m, SM_BH, bh_dyn, is_nz);
                                                v5_dupd(m, SM_PP, pp_dyn, is_nz);
#endif
                                                if (!is_nz) { mg = 0; need_gt = 0; }
                                            }
                                            if (need_gt) {
                                                PSET(PC_RES_GT);
                                                uint32_t rem = am & ~1u; int sk = 0;
                                                for (int cand = 1; cand < cb->n_mags; cand++) {
                                                    if (!(rem & (1u << cand))) continue;
                                                    rem &= ~(1u << cand); if (rem == 0) { mg = cand; break; }
                                                    int st_hr_q = 0, st_fld_q = 2;
#if V5_ST_GT
                                                    if (rtype == 2 && stp == 1 && bidx > rb) {
                                                        int mv_g = (do_il_sgn || fs->cur_val[bidx - 1] != 0) ? (int)fs->cur_val[bidx - 1] : ((dm > 0) ? cb->mag_abs_val[mags[dm - 1]] : 0);
                                                        int ma_g = mv_g < 0 ? -mv_g : mv_g;
                                                        int hr_g = 2 * ma_g - cb->mag_abs_val[cand];
                                                        st_hr_q = (hr_g <= 0) ? 0 : (hr_g == 1 ? 1 : (hr_g == 2 ? 2 : (hr_g <= 4 ? 3 : 4)));
                                                        int df_st = (int)fs->cur_fl_curve[0][kc] - (int)fs->cur_fl_curve[1][kc];
                                                        st_fld_q = (df_st < -4) ? 0 : (df_st < -1 ? 1 : (df_st <= 1 ? 2 : (df_st <= 4 ? 3 : 4)));
                                                    }
#endif
                                                    int gc = v5_hash(((uint32_t)bi << 10) | ((uint32_t)stp << 9) | ((uint32_t)vq_cls << 5) | ((uint32_t)sk << 2) | (uint32_t)(band >> 1), P5_VQC_GT, 8191);
                                                    int gf = v5_hash(((uint32_t)bi << 14) | ((uint32_t)stp << 13) | ((uint32_t)vq_cls << 9) | ((uint32_t)(stp && V5_ST_GT ? st_hr_q : pp_st) << 6) | ((uint32_t)tf_st << 4) | ((uint32_t)(stp ? st_pt : lm_t) << 2) | (uint32_t)(sk & 3) | ((uint32_t)(stp && V5_ST_GT ? st_fld_q : dens) << 18), P5_VQF_GT, 32767);
                                                    int mi_gt = (((bi & 31) << 4) | ((sk & 3) << 2) | (stp << 1) | (pp_s > 0)) & 1023;
                                                    int dgt  = D5_OFF_GT  + v5_hash(((uint32_t)bi << 14) | ((uint32_t)vq_cls << 10) | ((uint32_t)(vec_pat & 7) << 7) | ((uint32_t)(stp && V5_ST_GT ? st_hr_q : dens) << 4) | ((uint32_t)((stp ? st_pm : lm) > 3 ? 3 : (stp ? st_pm : lm)) << 2) | (uint32_t)(sk & 3) | ((uint32_t)(stp && V5_ST_GT ? st_fld_q : 0) << 19), 0, D5_GT_SZ - 1);
                                                    int dgt2 = D5_OFF_GT2 + v5_hash(((uint32_t)bf << 14) | ((uint32_t)ri << 11) | ((uint32_t)(bidx >> 1) << 2) | (uint32_t)(sk & 3), 0, D5_GT2_SZ - 1);
                                                    int pf_sp_g = (pass < 8) ? ((pf_pmask[bidx] >> pass) & 1) : 0;
                                                    int tf2_g = pf2_mag[bidx] >= 2 ? 2 : pf2_mag[bidx];
                                                    int rm_g = (bidx + ch_st < actual_size) ? (fs->prev_pass_mag[bidx + ch_st] > 0) : 0;
                                                    int dgt3 = D5_OFF_GT3 + v5_hash(((uint32_t)bi << 14) | ((uint32_t)stp << 13) | ((uint32_t)vq_cls << 9) | ((uint32_t)pf_sp_g << 8) | ((uint32_t)(pp_s > 0) << 7) | ((uint32_t)tf_st << 5) | ((uint32_t)tf2_g << 3) | (uint32_t)(sk & 7), 0, D5_GT3_SZ - 1);
                                                    int dgt4 = D5_OFF_GT4 + v5_hash(((uint32_t)bi << 13) | ((uint32_t)stp << 12) | ((uint32_t)(part_i & 31) << 7) | ((uint32_t)lm_t << 5) | ((uint32_t)rm_g << 4) | ((uint32_t)(st_pt > 0) << 3) | (uint32_t)(sk & 7), 0, D5_GT4_SZ - 1);
                                                    int pbg = pb_ctx_gt ^ (sk & 3);


                                                    int s_in[W_GT_PAD] = {0}, g_in[W_GT_PAD] = {0};
                                                    s_in[0] = g_v5_stretch[m->prob[gc]];             g_in[0] = 16;
                                                    s_in[1] = g_v5_stretch[m->prob[gf]];             g_in[1] = m->cnt[gf] < 16 ? (int)m->cnt[gf] : 16;
                                                    s_in[2] = g_v5_stretch[v5_dget(m, SM_GT,  dgt)]; g_in[2] = v5_dcnt(m, dgt) < 12 ? (int)(v5_dcnt(m, dgt) * 16 / 12) : 16;
                                                    s_in[3] = g_v5_stretch[v5_dget(m, SM_GT2,dgt2)]; g_in[3] = v5_dcnt(m, dgt2) < 8 ? (int)(v5_dcnt(m, dgt2) * 2) : 16;
                                                    s_in[4] = g_v5_stretch[v5_dget(m, SM_GT3,dgt3)]; g_in[4] = v5_dcnt(m, dgt3) < 12 ? (int)(v5_dcnt(m, dgt3) * 16 / 12) : 16;
                                                    s_in[5] = g_v5_stretch[v5_dget(m, SM_GT4,dgt4)]; g_in[5] = v5_dcnt(m, dgt4) < 12 ? (int)(v5_dcnt(m, dgt4) * 16 / 12) : 16;
                                                    int nin = 6;
#if V5_PBOUNDS
                                                    s_in[nin] = g_v5_stretch[m->prob[pbg]];          g_in[nin] = m->cnt[pbg] < 16 ? (int)m->cnt[pbg] : 16; nin++;
#endif
#if V5_NZE
                                                    s_in[nin] = g_v5_stretch[v5_dget(m, SM_GTE,gte)];g_in[nin] = v5_dcnt(m, gte) < 12 ? (int)(v5_dcnt(m, gte) * 16 / 12) : 16; nin++;
#endif
                                                    int mi_gt2 = (((vq_cls & 7) << 5) | ((sk & 3) << 3) | (tf_st << 1) | (dens >= 2)) & 255;
#if V6_LIN64
                                                    int32_t gf32[48];
                                                    int lgt_k = (((bi & 63) << 3) | ((bf & 1) << 2) | (sk > 3 ? 3 : sk)) & (V6_LGT_K - 1);
                                                    int32_t *wlg = m->w_lgt[lgt_k];
                                                    int bl_g = bins_left > 0 ? bins_left : 1;
                                                    int nr_g = (use_pb && need > 0) ? ((need * 64) / bl_g) : 0; if (nr_g > 64) nr_g = 64;
                                                    int sr_g = use_pb ? ((slack * 32) / bl_g) : 32; if (sr_g > 64) sr_g = 64;
                                                    int c1_g = (bidx >= ch_st) ? fs->cur_mag[bidx - ch_st] : 0; if (c1_g > 6) c1_g = 6;
                                                    int c2_g = (bidx >= 2*ch_st) ? fs->cur_mag[bidx - 2*ch_st] : 0; if (c2_g > 6) c2_g = 6;
                                                    int p_l_g = (part_i > 0) ? (int)fs->part_cls[j][part_i - 1] : vq_cls;
                                                    int p_r_g = (pass > 0 && part_i + 1 < ptr) ? (int)fs->part_cls[j][part_i + 1] : vq_cls;
                                                    int pos_g = ((pos_in_part * 2 - ps) * 32) / ps;
                                                    int f_rat_g = 16 + (f_prv - f_cur); if (f_rat_g < 2) f_rat_g = 2; else if (f_rat_g > 48) f_rat_g = 48;
                                                    int pfm_g = pf_mag[bidx] > 8 ? 8 : pf_mag[bidx];
                                                    int pf_rg = (pfm_g * f_rat_g) >> 2; if (pf_rg > 48) pf_rg = 48;
                                                    int pfm_lg = (bidx >= ch_st) ? (pf_mag[bidx-ch_st]>4?4:pf_mag[bidx-ch_st]) : 0;
                                                    int pfm_rg = (bidx + ch_st < actual_size) ? (pf_mag[bidx+ch_st]>4?4:pf_mag[bidx+ch_st]) : 0;
                                                    int pfm2_g = pf2_mag[bidx] > 6 ? 6 : pf2_mag[bidx];
                                                    gf32[0]=16; gf32[1]=nr_g; gf32[2]=sr_g-24; gf32[3]=hit_mx?16:-16; gf32[4]=((p_r_g-p_l_g)*pos_g)>>3;
                                                    gf32[5]=(f_cur-128)>>2;
                                                    gf32[6]=(f_cur-f_prv); if(gf32[6]<-32)gf32[6]=-32; else if(gf32[6]>32)gf32[6]=32;
                                                    gf32[7]=(f_cur-(int)part_fl_mean[part_i<V5_MAX_PARTS?part_i:0]); if(gf32[7]<-32)gf32[7]=-32; else if(gf32[7]>32)gf32[7]=32;
                                                    gf32[8]=c1_g*8; gf32[9]=c2_g*8; gf32[10]=pf_rg; gf32[11]=pfm2_g*8;
                                                    gf32[12]=(pp_s>6?6:pp_s)*8; gf32[13]=(part_nz>16?16:part_nz)*2-8;
                                                    gf32[14]=(rtype==2&&stp==1)?(st_hr_q*12-16):(((int)ema_t[bidx]-64)>>2);
                                                    gf32[15]=(rtype==2&&stp==1)?((st_fld_q-2)*12):(vq_cls*6-12);
                                                    gf32[16]=(pfm_g > cand)?20:-12; gf32[17]=(c1_g > cand)?16:-8;
                                                    gf32[18]=(pfm_lg + pfm_rg)*6 - 12; gf32[19]=(use_pb && slack <= cand + 1)?-24:4;
                                                    gf32[20]=(use_pb && !hit_mx && bins_left<=2 && cand < pb_min_mx)?24:-4;
                                                    gf32[21]=(pp_s > 0)?16:-12; gf32[22]=stp?16:-16; gf32[23]=(dm>0 && mags[dm-1]>1)?16:-8;
                                                    gf32[24]=(pfm_g - pfm2_g) * 6; gf32[25]=(pfm_g == 0)?16:-12; gf32[26]=bf ? 16 : -16;
                                                    gf32[27]=(n_half > 0 ? ((kc << 5) >> (v5_ilog((uint32_t)n_half) - 1)) : 0) - 16;
                                                    gf32[28]=(part_l1 * 16) / (pos_in_part + 2) - 12; if(gf32[28]>32)gf32[28]=32;
                                                    gf32[29]=((bidx+ch_st<actual_size?fs->prev_pass_mag[bidx+ch_st]:0) > 1)?16:-8;
                                                    gf32[30]=(part_i < V5_MAX_PARTS) ? ((int)fs->prev_part_l1[bf][ri][j][part_i] - 16) : 0; if(gf32[30]>32)gf32[30]=32;
                                                    gf32[31]=(cand * 6) - 12;
                                                    int c3_g = (bidx>=3*ch_st)?(fs->cur_mag[bidx-3*ch_st]>5?5:fs->cur_mag[bidx-3*ch_st]):0;
                                                    int pp_l1g = (bidx>=ch_st)?(fs->prev_pass_mag[bidx-ch_st]>4?4:fs->prev_pass_mag[bidx-ch_st]):0;
                                                    int pp_r1g = (bidx+ch_st<actual_size)?(fs->prev_pass_mag[bidx+ch_st]>4?4:fs->prev_pass_mag[bidx+ch_st]):0;
                                                    int f_l1g = (kc>=1)?fs->cur_fl_curve[fch][kc-1]:f_cur;
                                                    int f_r1g = (kc+1<n_half)?fs->cur_fl_curve[fch][kc+1]:f_cur;
                                                    int kb_hg = (rtype==2)?(bidx>>1):bidx;
                                                    int b2xg = (kb_hg*2<n_half)?(rtype==2?((kb_hg*2)<<1)|stp:kb_hg*2):-1;
                                                    int bhfg = (kb_hg>=2)?(rtype==2?((kb_hg>>1)<<1)|stp:(kb_hg>>1)):-1;
                                                    gf32[32]=c3_g*6;
                                                    gf32[33]=(pp_l1g+pp_r1g)*6 - 8;
                                                    gf32[34]=(f_r1g-f_l1g)*4; if(gf32[34]<-32)gf32[34]=-32; else if(gf32[34]>32)gf32[34]=32;
                                                    gf32[35]=(2*f_cur-f_l1g-f_r1g)*4; if(gf32[35]<-32)gf32[35]=-32; else if(gf32[35]>32)gf32[35]=32;
                                                    gf32[36]=(pfm_g-cand)*8; if(gf32[36]<-32)gf32[36]=-32; else if(gf32[36]>32)gf32[36]=32;
                                                    gf32[37]=(c1_g-cand)*6; if(gf32[37]<-32)gf32[37]=-32; else if(gf32[37]>32)gf32[37]=32;
                                                    gf32[38]=(pf_rg > cand*6)?16:-12;
                                                    gf32[39]=(pfm2_g > cand)?16:-8;
                                                    gf32[40]=(b2xg>=0&&b2xg<actual_size&&pf_mag[b2xg]>1)?16:-4;
                                                    gf32[41]=(bhfg>=0&&(fs->cur_mag[bhfg]>1||pf_mag[bhfg]>1))?16:-4;
                                                    gf32[42]=(dm>0&&mags[dm-1]>cand)?16:-8;
                                                    gf32[43]=(pf_rg * nr_g) >> 5; if(gf32[43]>48)gf32[43]=48;
                                                    gf32[44]=(bf ? (pf_rg - 12) : (c1_g*6 - 10));
                                                    gf32[45]=((int)fs->prev_frame_nz[bf][ri] - 64) >> 2;
                                                    gf32[46]=(part_i<V5_MAX_PARTS)?((int)part_fl_span[part_i]-8):0; if(gf32[46]>32)gf32[46]=32;
                                                    gf32[47]=(f_cur - fs->prev2_fl_curve[bf][fch][kc]); if(gf32[47]<-32)gf32[47]=-32; else if(gf32[47]>32)gf32[47]=32;
                                                    if (rtype == 2) {
                                                        int st_mvg = (stp == 1 && bidx > rb) ? ((do_il_sgn || fs->cur_val[bidx - 1] != 0) ? (int)fs->cur_val[bidx - 1] : ((dm > 0) ? cb->mag_abs_val[mags[dm - 1]] : (int)fs->cur_mag[bidx - 1])) : 0;
                                                        if (st_mvg < 0) st_mvg = -st_mvg;
                                                        int st_avg = (stp == 1) ? (int)fs->cur_val[bidx] : 0; if (st_avg < 0) st_avg = -st_avg;
                                                        int hr_rem = 2 * st_mvg - st_avg - cb->mag_abs_val[cand]; if (hr_rem < -8) hr_rem = -8; else if (hr_rem > 12) hr_rem = 12;
                                                        int opp_pfg = stp ? (bidx >= 1 ? (pf_mag[bidx - 1] > 6 ? 6 : pf_mag[bidx - 1]) : 0) : (bidx + 1 < actual_size ? (pf_mag[bidx + 1] > 6 ? 6 : pf_mag[bidx + 1]) : 0);
                                                        int opp_l1g = stp ? (bidx >= 3 ? (fs->cur_mag[bidx - 3] > 6 ? 6 : fs->cur_mag[bidx - 3]) : 0) : (bidx >= 1 ? (fs->cur_mag[bidx - 1] > 6 ? 6 : fs->cur_mag[bidx - 1]) : 0);
                                                        gf32[1]  = stp ? ((st_mvg > 12 ? 12 : st_mvg) * 4) : (opp_pfg * 8);
                                                        gf32[2]  = stp ? (hr_rem * 4) : (opp_l1g * 8 - 10);
                                                        gf32[3]  = stp ? ((hr_rem <= 1) ? -24 : 12) : ((opp_pfg > cand) ? 16 : -10);
                                                        gf32[19] = stp ? ((st_mvg > cand) ? 20 : -12) : (((int)fs->cur_fl_curve[1][kc] - (int)fs->cur_fl_curve[0][kc]) * 2);
                                                        if (gf32[19] < -32) gf32[19] = -32; else if (gf32[19] > 32) gf32[19] = 32;
                                                        gf32[20] = (opp_l1g > cand) ? 16 : -8;
                                                        gf32[43] = stp ? ((st_mvg > 8 ? 8 : st_mvg) * (pfm_g > cand ? 5 : 2)) : ((bidx + 1 < actual_size && fs->prev_pass_mag[bidx + 1] > 0) ? 16 : -8);
                                                    }
                                                    int rgt_k = (((bf & 1) << 7) | ((pfm_g > cand) << 6) | ((c1_g > cand) << 5) | ((pp_s > 0) << 4) | ((cand > 1) << 3) | ((rtype == 2 ? (st_hr_q >= 2) : (use_pb && need > 0)) << 2) | ((band >= 2) << 1) | (stp & 1)) & 255;
                                                    int pgt_k = (((vq_cls & 7) << 4) | ((sk & 3) << 2) | ((dens >= 2) << 1) | (rtype == 2 ? stp : (hit_mx ? 1 : 0))) & 127;
                                                    int32_t *wrg = m->w_rgt[rgt_k], *wpg = m->w_pgt[pgt_k];
                                                    int32_t acc_g = 0, acc_rg = 0, acc_pg = 0, norm_g = 1792;
                                                    v7_dot3_norm_s(wlg, wrg, wpg, gf32, V6_LGT_F, &acc_g, &acc_rg, &acc_pg, &norm_g);
                                                    int z_lgt = -(acc_g  >> 9); if (z_lgt < -2048) z_lgt = -2048; else if (z_lgt > 2048) z_lgt = 2048;
                                                    int z_rgt = -(acc_rg >> 9); if (z_rgt < -2048) z_rgt = -2048; else if (z_rgt > 2048) z_rgt = 2048;
                                                    int z_pgt = -(acc_pg >> 9); if (z_pgt < -2048) z_pgt = -2048; else if (z_pgt > 2048) z_pgt = 2048;
                                                    s_in[nin] = z_lgt; g_in[nin] = (m->lgt_seen[lgt_k] < 32) ? (int)(m->lgt_seen[lgt_k] >> 1) : 16; nin++;
                                                    s_in[nin] = z_rgt; g_in[nin] = (m->rgt_seen[rgt_k] < 32) ? (int)(m->rgt_seen[rgt_k] >> 1) : 16; nin++;
                                                    s_in[nin] = z_pgt; g_in[nin] = (m->pgt_seen[pgt_k] < 32) ? (int)(m->pgt_seen[pgt_k] >> 1) : 16; nin++;
#endif
                                                    int gt = v5_mix2_step(&rc, m, m->w_gt[mi_gt], m->w_gt2[mi_gt2], nin, s_in, g_in, m->apm_gt, ((vq_cls & 7) << 2) | (sk & 3), NULL, 0, mags[dm] > cand, is_enc);
#if V6_LIN64
                                                    { int32_t err_g = (gt ? 4096 : 0) - (4096 - v5_sq12(z_lgt));
                                                      int32_t lr_g = m->csgd_lr ? m->csgd_lr : V6_P2_LR;
                                                      int32_t gg = (err_g * (lr_g << 4)) / norm_g;
                                                      int32_t lr_ge = m->csgd_lr ? m->csgd_lr : 20;
                                                      int32_t grg = (((gt ? 4096 : 0) - (4096 - v5_sq12(z_rgt))) * (lr_ge << 4)) / norm_g;
                                                      int32_t gpg = (((gt ? 4096 : 0) - (4096 - v5_sq12(z_pgt))) * (lr_ge << 4)) / norm_g;
                                                      v7_upd3_s(wlg, wrg, wpg, gf32, V6_LGT_F, gg, grg, gpg, 32768);
                                                      m->lgt_seen[lgt_k]++; m->rgt_seen[rgt_k]++; m->pgt_seen[pgt_k]++; }
#endif
                                                    v5_upd(m, gc, gt); v5_upd(m, gf, gt);
                                                    v5_dupd(m, SM_GT, dgt, gt); v5_dupd(m, SM_GT2, dgt2, gt); v5_dupd(m, SM_GT3, dgt3, gt); v5_dupd(m, SM_GT4, dgt4, gt);
#if V5_PBOUNDS
                                                    v5_upd(m, pbg, gt);
#endif
#if V5_NZE
                                                    v5_dupd(m, SM_GTE, gte, gt);
#endif
                                                    if (!gt) { mg = cand; break; }
                                                    sk++;
                                                }
                                            }
                                        }
                                        mags[dm] = mg;
                                        if (dm < step - 1) node = cb->trie[node].child[mg]; else leaf = cb->trie[node].child[mg];
                                        vec_pat = (vec_pat << 1) | (mg > 0 ? 1 : 0);
                                        loc_nz_mask = (loc_nz_mask << 1) | (mg > 0 ? 1 : 0);
                                        if (mg > 0) {
                                            part_nz++; zrun = 0;
                                            int av = cb->mag_abs_val[mg]; part_l1 += av; if (av > part_mx) part_mx = av;
                                            int nv = (int)fs->cur_mag[bidx] + mg; fs->cur_mag[bidx] = (uint8_t)(nv > 255 ? 255 : nv);
                                            if (fs->cur_sgn[bidx]) fs->cur_fv[224 + bidx] = (int8_t)(fs->cur_sgn[bidx] * (nv > 1 ? 3 : 2));
                                            if (pass < 8) fs->cur_pass_mask[bidx] |= (uint8_t)(1u << pass);
                                        } else { zrun++; }

                                        /* Interleaved sign coding via single shared helper (zero code duplication!) */
                                        if (do_il_sgn && mg > 0) {
                                            sgns[dm] = (int8_t)v5_code_sign_one(&rc, m, fs, s, res, cb, (V6_SIGN_V4 && rtype == 2 && (bidx & 1)) ? &ar_ang : &ar, pf_sgn, pf2_sgn, pf_val, bf, ri, rtype, ch_st, rb, re, actual_size, bi, vq_cls, pass, bidx, mg, cb->mag_has_sign[mg] ? 3u : 0u, sgns[dm], is_enc);
                                        }
                                    }

                                    int digs[8];
                                    for (int dm = 0; dm < step; dm++) {
                                        if (do_il_sgn && mags[dm] > 0) { digs[dm] = cb->ms_to_digit[mags[dm]][cb->mag_has_sign[mags[dm]] ? sgns[dm] : 0]; continue; }
                                        uint8_t smask = cb->leaves[leaf].sign_mask[dm];
                                        if (mags[dm] > 0) {
                                            sgns[dm] = (int8_t)v5_code_sign_one(&rc, m, fs, s, res, cb, (V6_SIGN_V4 && rtype == 2 && ((base_bin + v * step + dm) & 1)) ? &ar_ang : &ar, pf_sgn, pf2_sgn, pf_val, bf, ri, rtype, ch_st, rb, re, actual_size, bi, vq_cls, pass, base_bin + v * step + dm, mags[dm], smask, sgns[dm], is_enc);
                                        } else { sgns[dm] = 0; }
                                        digs[dm] = cb->ms_to_digit[mags[dm]][cb->mag_has_sign[mags[dm]] ? sgns[dm] : 0];
                                    }
                                    if (!is_enc) { sym = 0; int mult = 1; for (int dm = 0; dm < step; dm++) { sym += digs[dm] * mult; mult *= cb->radix; } }
                                } else {
                                    PSET(PC_RES_FB);
                                    int ui = is_enc ? cb->sym_to_used_idx[sym] : 0;
                                    ui = v5_cbt(&rc, m, P5_SGN + 1472 + ((bi & 31) * 64), cb->used, ui, is_enc);
                                    sym = cb->used_syms[ui];
                                }
                                if (!is_enc) v5_bw_write(&bw, cb->codewords[sym], cb->lengths[sym]);
                            }
                            cur_part_l1[j][part_i] = (uint16_t)(cur_part_l1[j][part_i] + (uint16_t)part_l1);
                        }
                    }
                }
                memcpy(fs->prev_pass_mag, fs->cur_mag, (size_t)actual_size);
            }
            for (int j = 0; j < eff_ch; j++) for (int p = 0; p < ptr && p < V5_MAX_PARTS; p++) fs->prev_part_l1[bf][ri][j][p] = cur_part_l1[j][p];

            memcpy(pf_val, fs->cur_val, sizeof(int16_t) * (size_t)actual_size);
            memset(pf_alt, 0, (size_t)actual_size + 448);
            for (int b = rb; b < re; b++) {
                if (fs->cur_sgn[b]) {
                    int kb = (rtype == 2) ? (b >> 1) : b;
                    int sk = (kb & 1) ? -1 : 1;
                    int pv = fs->cur_val[b];
                    pf_alt[224 + b] = (int8_t)(sk * fs->cur_sgn[b] * ((pv < -1 || pv > 1) ? 3 : 2));
                }
            }
#if V5_PERSIST_M5
            if (ar.frame_sgn_seen >= 16) { memcpy(fs->persist_m5[bf][ri], ar.m5, sizeof(ar.m5)); fs->persist_m5_ok[bf][ri] = 1; }
            if (ar_ang.frame_sgn_seen >= 16) { memcpy(fs->persist_m5_ang[bf][ri], ar_ang.m5, sizeof(ar_ang.m5)); fs->persist_m5_ang_ok[bf][ri] = 1; }
#endif
            int fnz_c = 0; for (int b = 0; b < actual_size; b++) { int nz_b = (fs->cur_mag[b] > 0); fnz_c += nz_b; int ev = ema_t[b]; ema_t[b] = (uint8_t)((ev * 3 + (nz_b ? 255 : 0) + 2) >> 2); }
            fs->prev_frame_nz[bf][ri] = (uint16_t)((fnz_c * 256) / (actual_size > 0 ? actual_size : 1));
            memcpy(pf2_mag, pf_mag, (size_t)actual_size); memcpy(pf_mag, fs->cur_mag, (size_t)actual_size);
            memcpy(pf_pmask, fs->cur_pass_mask, (size_t)actual_size);
            memcpy(pf2_sgn, pf_sgn, (size_t)actual_size); memcpy(pf_sgn, fs->cur_sgn, (size_t)actual_size);
        }
        for (int c = 0; c < ch; c++) { memcpy(fs->prev2_fl_curve[bf][c], fs->prev_fl_curve[bf][c], (size_t)n_half); memcpy(fs->prev_fl_curve[bf][c], fs->cur_fl_curve[c], (size_t)n_half); }
        if (!is_enc) { size_t plen = v5_bw_finish(&bw); dec_lens_out[pi] = (uint32_t)plen; dec_out_off += plen; }
    }

    free(pkt_modes);
    return is_enc ? (int)v5_rc_finish(&rc.rc) : (int)dec_out_off;
}

static int ogvp_v5_encode(const V5Setup *s, const V5Slice *pkts, int num_pkts, const uint8_t *pri, const V5InitW *iw, V5Work *work, uint8_t *out_buf, size_t out_cap, uint32_t *tz, uint32_t *to) {
    return ogvp_v5_codec(s, pkts, num_pkts, NULL, 0, pri, iw, work, NULL, NULL, out_buf, out_cap, NULL, tz, to, 1);
}
static int ogvp_v5_decode(const V5Setup *s, const uint8_t *comp_buf, size_t comp_len, int num_pkts, const uint8_t *pri, const V5InitW *iw, V5Work *work, uint8_t *pkt_data_out, size_t pkt_data_cap, uint32_t *pkt_lens_out) {
    return ogvp_v5_codec(s, NULL, num_pkts, comp_buf, comp_len, pri, iw, work, NULL, NULL, pkt_data_out, pkt_data_cap, pkt_lens_out, NULL, NULL, 0);
}
static int ogvp_v5_decode_grow(const V5Setup *s, const uint8_t *comp_buf, size_t comp_len, int num_pkts, const uint8_t *pri, const V5InitW *iw, V5Work *work, uint8_t **pkt_data_p, size_t *pkt_cap_p, uint32_t *pkt_lens_out) {
    return ogvp_v5_codec(s, NULL, num_pkts, comp_buf, comp_len, pri, iw, work, pkt_data_p, pkt_cap_p, *pkt_data_p, *pkt_cap_p, pkt_lens_out, NULL, NULL, 0);
}

#endif /* OGVP_V5_FINAL_CORE_H */


static int v6_gen_lavf_ppp(const V5Setup *s, const uint8_t *pkts, const uint32_t *plens, int nap, uint8_t *out_ppp, int max_pg) {
    uint32_t mask = (1u << s->mode_bits) - 1u;
    int pbs = -1; int64_t cg = 0, prev_pg_gr = 0;
    size_t off = 0; int npg = 0, cur_cnt = 0;
    for (int k = 0; k < nap; k++) {
        int md = (pkts[off] >> 1) & (int)mask;
        int cbs = s->blocksize[s->mode_bf[md]];
        if (pbs >= 0) cg += (pbs + cbs) >> 2;
        pbs = cbs;
        off += plens[k];
        cur_cnt++;
        if (k == nap - 1 || (cg - prev_pg_gr >= (int64_t)s->rate && cur_cnt > 0)) {
            if (npg >= max_pg || cur_cnt > 255) return -1;
            out_ppp[npg++] = (uint8_t)cur_cnt;
            prev_pg_gr = cg;
            cur_cnt = 0;
        }
    }
    return npg;
}

#ifdef OGVP_V5_WASM
/* ===================== Zero-Import Freestanding WASM32 SIMD128 Lazy Decoder ===================== */
#define W5_MAX_SETUPS 64
static V5Setup *g_s[W5_MAX_SETUPS];
static uint8_t *g_id[W5_MAX_SETUPS];
static uint32_t g_il[W5_MAX_SETUPS];
static uint8_t *g_su[W5_MAX_SETUPS];
static uint32_t g_sl[W5_MAX_SETUPS];
static uint8_t *g_pr[W5_MAX_SETUPS];
static V5InitW *g_iw[W5_MAX_SETUPS];
static V5Work  *g_work = NULL;
static uint8_t *g_arena = NULL; static size_t g_arena_cap = 0;
static uint8_t *g_out = NULL;   static size_t g_out_cap = 0;

static size_t w5_emit_pg(uint8_t *out, size_t out_cap, size_t pos,
                         uint8_t ht, int64_t gr, uint32_t ser, uint32_t seq,
                         const uint8_t *lac, uint8_t ns, const uint8_t *body, size_t bl) {
    size_t tot = 27 + (size_t)ns + bl;
    if (pos + tot > out_cap) return 0;
    uint8_t *p = out + pos;
    memcpy(p, "OggS", 4); p[4] = 0; p[5] = ht;
    memcpy(p + 6, &gr, 8); memcpy(p + 14, &ser, 4); memcpy(p + 18, &seq, 4); memset(p + 22, 0, 4);
    p[26] = ns; memcpy(p + 27, lac, ns); memcpy(p + 27 + ns, body, bl);
    uint32_t crc = v5_crc32(p, tot); memcpy(p + 22, &crc, 4);
    return tot;
}

static size_t w5_unpack_comm(uint8_t ctype, const uint8_t *body, size_t avail, uint8_t *out, size_t out_cap) {
    static const char P1[] =
        "\x03vorbis\x0c\x00\x00\x00Lavf61.1.100\x03\x00\x00\x00"
        "\x1e\x00\x00\x00" "encoder=Lavc61.3.100 libvorbis"
        "\x0e\x00\x00\x00" "mj_e=\"ogg_aq4\""
        "\x47\x00\x00\x00" "mj_s=\"";
    static const char P2_PRE[] =
        "\x03vorbis\x0c\x00\x00\x00Lavf61.1.100\x03\x00\x00\x00"
        "\x1e\x00\x00\x00" "encoder=Lavc61.3.100 libvorbis"
        "\x47\x00\x00\x00" "mj_s=\"";
    static const char P2_POST[] = "\"\x0e\x00\x00\x00" "mj_e=\"ogg_aq4\"\x01";
    static const char HEX[] = "0123456789abcdef";
    if (ctype == 1) {
        if (avail < 32 || out_cap < 155) return 0;
        memcpy(out, P1, 89);
        for (int i = 0; i < 32; i++) { out[89 + i*2] = (uint8_t)HEX[(body[i]>>4)&15]; out[89 + i*2 + 1] = (uint8_t)HEX[body[i]&15]; }
        out[153] = '"'; out[154] = 1; return 155;
    } else if (ctype == 2) {
        if (avail < 32 || out_cap < 155) return 0;
        memcpy(out, P2_PRE, 71);
        for (int i = 0; i < 32; i++) { out[71 + i*2] = (uint8_t)HEX[(body[i]>>4)&15]; out[71 + i*2 + 1] = (uint8_t)HEX[body[i]&15]; }
        memcpy(out + 135, P2_POST, 20); return 155;
    } else if (ctype == 0) {
        if (avail < 2) return 0;
        size_t cl = (size_t)body[0] | ((size_t)body[1] << 8);
        if (avail < 2 + cl || cl > out_cap) return 0;
        memcpy(out, body + 2, cl); return cl;
    }
    return 0;
}

__attribute__((export_name("ogvp_prior_size")))
int ogvp_prior_size(void) { return P5_TOTAL; }

__attribute__((export_name("ogvp_iw_size")))
int ogvp_iw_size(void) { return V5_IW_RAW_BYTES; }

__attribute__((export_name("ogvp_out_ptr")))
const uint8_t *ogvp_out_ptr(void) { return g_out; }

__attribute__((export_name("ogvp_malloc")))
void *ogvp_malloc(uint32_t sz) { return malloc(sz); }

__attribute__((export_name("ogvp_free")))
void ogvp_free(void *p) { free(p); }

__attribute__((export_name("ogvp_init_setup")))
int ogvp_init_setup(int sid, uint32_t sflags,
                    const uint8_t *ident, uint32_t ilen,
                    const uint8_t *setup, uint32_t slen,
                    const uint8_t *bounds, uint32_t n_bounds,
                    const uint8_t *iw_raw, const uint8_t *prior) {
    v5_crc32_init(); v5_math_init(); v5_state_init();
    if (sid < 0 || sid >= W5_MAX_SETUPS) return -1;
    if (!g_work) { g_work = (V5Work *)malloc(sizeof(V5Work)); if (!g_work) return -2; }
    if (g_s[sid]) {
        v5_setup_free(g_s[sid]); free(g_s[sid]); free(g_id[sid]); free(g_su[sid]); free(g_pr[sid]); free(g_iw[sid]);
        g_s[sid] = NULL; g_id[sid] = NULL; g_su[sid] = NULL; g_pr[sid] = NULL; g_iw[sid] = NULL;
    }
    g_s[sid] = (V5Setup *)calloc(1, sizeof(V5Setup));
    g_id[sid] = (uint8_t *)malloc(ilen); g_su[sid] = (uint8_t *)malloc(slen);
    if (!g_s[sid] || !g_id[sid] || !g_su[sid]) return -2;
    memcpy(g_id[sid], ident, ilen); g_il[sid] = ilen;
    memcpy(g_su[sid], setup, slen); g_sl[sid] = slen;
    int rc = v5_setup_parse(g_s[sid], ident, ilen, setup, slen);
    if (rc != 0) return rc;
    g_s[sid]->stereo_polar_strict = (uint8_t)(sflags & 1u);
    for (uint32_t i = 0; i < n_bounds; i++) {
        const uint8_t *b = bounds + i * 10;
        int ri = b[0], cls = b[1];
        if (ri < g_s[sid]->res_count && cls < V5_MAX_CLS) {
            V5PBound *pb = &g_s[sid]->residues[ri].bounds[cls];
            pb->min_l1 = (uint16_t)(b[2] | (b[3] << 8)); pb->max_l1 = (uint16_t)(b[4] | (b[5] << 8));
            pb->min_mx = (uint16_t)(b[6] | (b[7] << 8)); pb->max_mx = (uint16_t)(b[8] | (b[9] << 8));
            pb->valid = 1;
        }
    }
    if ((sflags & 2u) && iw_raw) {
        g_iw[sid] = (V5InitW *)malloc(sizeof(V5InitW));
        if (!g_iw[sid]) return -2;
        v5_iw_unpack(iw_raw, g_iw[sid]);
    }
    if (prior) {
        g_pr[sid] = (uint8_t *)malloc(P5_TOTAL);
        if (!g_pr[sid]) return -2;
        for (int c = 0; c < P5_TOTAL; c++) g_pr[sid][c] = (uint8_t)(prior[c] << 3);
    }
    return 0;
}

__attribute__((export_name("ogvp_decode_v7")))
int ogvp_decode_v7(int sid, int has_cont, uint32_t ser, uint32_t trim_u, uint32_t nap_u, uint32_t npg_u,
                   const uint8_t *page_tbl, uint32_t page_tbl_len,
                   uint32_t ctype, const uint8_t *comm_body, uint32_t comm_body_len,
                   const uint8_t *comp, uint32_t clen) {
    if (sid < 0 || sid >= W5_MAX_SETUPS || !g_s[sid] || !g_work) return -2;
    if (has_cont < 0 || has_cont > 2 || !comp || clen == 0 || !comm_body) return -3;
    int nap = (int)nap_u, npg = (int)npg_u; uint16_t trim = (uint16_t)trim_u;
    if (nap <= 0 || (has_cont != 2 && npg <= 0) || nap > 131072 || npg > 65536) return -3;
    if (has_cont == 0 && npg > 1 && (!page_tbl || page_tbl_len < (uint32_t)(npg - 1))) return -4;
    if (has_cont == 1 && (!page_tbl || page_tbl_len == 0)) return -4;
    uint8_t comm[4096];
    size_t comm_len = w5_unpack_comm((uint8_t)ctype, comm_body, comm_body_len, comm, sizeof(comm));
    if (comm_len == 0) return -5;

    const V5Setup *s = g_s[sid];
    size_t init_a = (size_t)clen * 2 + 65536;
    if (init_a > g_arena_cap) {
        uint8_t *nb = (uint8_t *)realloc(g_arena, init_a); if (!nb) return -6;
        g_arena = nb; g_arena_cap = init_a;
    }
    uint32_t *lens = (uint32_t *)malloc((size_t)(nap + 1) * 4);
    if (!lens) return -6;

    int db = ogvp_v5_decode_grow(s, comp, clen, nap, g_pr[sid], g_iw[sid], g_work, &g_arena, &g_arena_cap, lens);
    if (db < 0) { free(lens); return -7; }
    uint8_t lavf_ppp[4096];
    if (has_cont == 2) {
        npg = v6_gen_lavf_ppp(s, g_arena, lens, nap, lavf_ppp, 4096);
        if (npg <= 0) { free(lens); return -9; }
    }

    size_t need_out = (size_t)db + (size_t)(npg + 2) * 288 + g_il[sid] + comm_len + g_sl[sid] + 1024;
    if (need_out > g_out_cap) {
        uint8_t *nb = (uint8_t *)realloc(g_out, need_out); if (!nb) { free(lens); return -6; }
        g_out = nb; g_out_cap = need_out;
    }
    uint8_t *out_ogg = g_out; size_t out_cap = g_out_cap;
    const uint8_t *arena = g_arena;

    size_t pos = 0; uint8_t lac[255];
    { uint8_t ns = 0; size_t r = g_il[sid]; while (r >= 255) { lac[ns++] = 255; r -= 255; } lac[ns++] = (uint8_t)r;
      size_t w = w5_emit_pg(out_ogg, out_cap, pos, 0x02, 0, ser, 0, lac, ns, g_id[sid], g_il[sid]);
      if (!w) { free(lens); return -8; } pos += w; }
    { uint8_t ns = 0; size_t r = comm_len; while (r >= 255) { lac[ns++] = 255; r -= 255; } lac[ns++] = (uint8_t)r;
      r = g_sl[sid]; while (r >= 255) { lac[ns++] = 255; r -= 255; } lac[ns++] = (uint8_t)r;
      uint8_t *hb = (uint8_t *)malloc(comm_len + g_sl[sid]); if (!hb) { free(lens); return -6; }
      memcpy(hb, comm, comm_len); memcpy(hb + comm_len, g_su[sid], g_sl[sid]);
      size_t w = w5_emit_pg(out_ogg, out_cap, pos, 0x00, 0, ser, 1, lac, ns, hb, comm_len + g_sl[sid]);
      free(hb); if (!w) { free(lens); return -8; } pos += w; }

    int64_t *pg = (int64_t *)malloc((size_t)(nap + 1) * 8);
    size_t *po = (size_t *)malloc((size_t)(nap + 1) * sizeof(size_t));
    if (!pg || !po) { free(pg); free(po); free(lens); return -6; }
    int pbs = -1; int64_t cg = 0; size_t ao = 0; uint32_t mask = (1u << s->mode_bits) - 1u;
    for (int i = 0; i < nap; i++) {
        po[i] = ao; int md = (arena[ao] >> 1) & (int)mask; int cbs = s->blocksize[s->mode_bf[md]];
        if (pbs >= 0) cg += (pbs + cbs) >> 2; pbs = cbs; pg[i] = cg; ao += lens[i];
    }
    if (has_cont != 1) {
        int cp = 0;
        for (int p = 0; p < npg; p++) {
            int np = (has_cont == 2) ? (int)lavf_ppp[p] : ((p + 1 < npg) ? (int)page_tbl[p] : (nap - cp));
            if (np <= 0 || cp + np > nap) { free(pg); free(po); free(lens); return -9; }
            uint8_t ns = 0; size_t bs = po[cp], bl = 0;
            for (int k = 0; k < np; k++) { size_t r = lens[cp + k]; bl += r; while (r >= 255) { lac[ns++] = 255; r -= 255; } lac[ns++] = (uint8_t)r; }
            int eos = (p == npg - 1); int64_t gr = pg[cp + np - 1] - (eos ? (int64_t)trim : 0);
            size_t w = w5_emit_pg(out_ogg, out_cap, pos, eos ? 0x04 : 0x00, gr, ser, (uint32_t)(p + 2), lac, ns, arena + bs, bl);
            if (!w) { free(pg); free(po); free(lens); return -8; } pos += w; cp += np;
        }
    } else {
        size_t sp = 0, ac = 0; int cp = 0;
        for (int p = 0; p < npg; p++) {
            if (sp + 2 > page_tbl_len) { free(pg); free(po); free(lens); return -4; }
            uint8_t ht = page_tbl[sp++], ns = page_tbl[sp++];
            if (sp + ns > page_tbl_len) { free(pg); free(po); free(lens); return -4; }
            const uint8_t *lc = page_tbl + sp; sp += ns;
            size_t bl = 0; int ed = 0; for (int i = 0; i < ns; i++) { bl += lc[i]; if (lc[i] < 255) ed++; }
            if (cp + ed > nap || ac + bl > (size_t)db) { free(pg); free(po); free(lens); return -9; }
            int eos = (p == npg - 1); int64_t gr = (ed == 0) ? -1 : (pg[(cp += ed) - 1] - (eos ? (int64_t)trim : 0));
            size_t w = w5_emit_pg(out_ogg, out_cap, pos, ht, gr, ser, (uint32_t)(p + 2), lc, ns, arena + ac, bl);
            if (!w) { free(pg); free(po); free(lens); return -8; } pos += w; ac += bl;
        }
    }
    free(pg); free(po); free(lens);
    return (int)pos;
}
#endif /* OGVP_V5_WASM */

#ifdef OGVP_V5_ENCODER
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#define V5_TH_RET DWORD WINAPI
#define V5_TH_ARG LPVOID
#else
#include <pthread.h>
#define V5_TH_RET void *
#define V5_TH_ARG void *
#endif
#include <stdio.h>
#include <time.h>

#define NTHREADS 8

static const uint32_t K256[64] = {
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
};
static inline uint32_t rr32(uint32_t x, int n) { return (x >> n) | (x << (32 - n)); }
static void sha256_buf(const uint8_t *data, size_t len, uint8_t out[32]) {
    uint32_t h[8] = {0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19};
    uint64_t bl = (uint64_t)len * 8;
    size_t pad = ((len + 9 + 63) / 64) * 64;
    uint8_t *b = (uint8_t *)calloc(pad, 1);
    memcpy(b, data, len); b[len] = 0x80;
    for (int i = 0; i < 8; i++) b[pad - 1 - i] = (uint8_t)(bl >> (i * 8));
    for (size_t off = 0; off < pad; off += 64) {
        uint32_t w[64];
        for (int i = 0; i < 16; i++)
            w[i] = ((uint32_t)b[off+i*4]<<24)|((uint32_t)b[off+i*4+1]<<16)|((uint32_t)b[off+i*4+2]<<8)|b[off+i*4+3];
        for (int i = 16; i < 64; i++) {
            uint32_t s0 = rr32(w[i-15],7)^rr32(w[i-15],18)^(w[i-15]>>3);
            uint32_t s1 = rr32(w[i-2],17)^rr32(w[i-2],19)^(w[i-2]>>10);
            w[i] = w[i-16] + s0 + w[i-7] + s1;
        }
        uint32_t a=h[0],bb=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],k=h[7];
        for (int i = 0; i < 64; i++) {
            uint32_t S1 = rr32(e,6)^rr32(e,11)^rr32(e,25), ch = (e&f)^((~e)&g);
            uint32_t t1 = k + S1 + ch + K256[i] + w[i];
            uint32_t S0 = rr32(a,2)^rr32(a,13)^rr32(a,22), mj = (a&bb)^(a&c)^(bb&c);
            uint32_t t2 = S0 + mj;
            k=g; g=f; f=e; e=d+t1; d=c; c=bb; bb=a; a=t1+t2;
        }
        h[0]+=a; h[1]+=bb; h[2]+=c; h[3]+=d; h[4]+=e; h[5]+=f; h[6]+=g; h[7]+=k;
    }
    free(b);
    for (int i = 0; i < 8; i++) { out[i*4]=h[i]>>24; out[i*4+1]=h[i]>>16; out[i*4+2]=h[i]>>8; out[i*4+3]=h[i]; }
}
static int hx(uint8_t c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

typedef struct { uint8_t htype, nseg, lacing[255]; int64_t granule; uint32_t serial, seqno; int pkts_ending; } PInfo;
typedef struct {
    uint8_t *raw; size_t raw_len; PInfo *pages; int num_pages;
    uint8_t *arena; V5Slice *pkts; int num_pkts;
    int has_cont; uint32_t serial; uint8_t *ppp; int num_ap; uint8_t *raw_sb; size_t raw_sb_len;
} OggF;
static void oggf_free(OggF *o) { free(o->raw); free(o->pages); free(o->arena); free(o->pkts); free(o->ppp); free(o->raw_sb); memset(o, 0, sizeof(*o)); }
static int oggf_load(const char *path, OggF *o) {
    memset(o, 0, sizeof(*o)); FILE *f = fopen(path, "rb"); if (!f) return -1;
    fseek(f, 0, SEEK_END); long sz = ftell(f); fseek(f, 0, SEEK_SET);
    o->raw_len = (size_t)sz; o->raw = (uint8_t *)malloc(o->raw_len);
    fread(o->raw, 1, o->raw_len, f); fclose(f);
    size_t pos = 0, ap = 0, cs = 0; int pc = 16, pkc = 256;
    o->pages = (PInfo *)malloc((size_t)pc * sizeof(PInfo));
    o->pkts = (V5Slice *)malloc((size_t)pkc * sizeof(V5Slice));
    o->arena = (uint8_t *)malloc(o->raw_len);
    while (pos < o->raw_len) {
        if (o->num_pages >= pc) { pc *= 2; o->pages = (PInfo *)realloc(o->pages, (size_t)pc * sizeof(PInfo)); }
        PInfo *pg = &o->pages[o->num_pages++];
        pg->htype = o->raw[pos + 5]; memcpy(&pg->granule, o->raw + pos + 6, 8);
        memcpy(&pg->serial, o->raw + pos + 14, 4); memcpy(&pg->seqno, o->raw + pos + 18, 4);
        pg->nseg = o->raw[pos + 26]; memcpy(pg->lacing, o->raw + pos + 27, pg->nseg);
        pg->pkts_ending = 0; if (pg->htype & 1) o->has_cont = 1;
        size_t bp = pos + 27 + pg->nseg;
        for (int i = 0; i < pg->nseg; i++) {
            uint8_t l = pg->lacing[i]; memcpy(o->arena + ap, o->raw + bp, l); ap += l; bp += l;
            if (l < 255) {
                if (o->num_pkts >= pkc) { pkc *= 2; o->pkts = (V5Slice *)realloc(o->pkts, (size_t)pkc * sizeof(V5Slice)); }
                o->pkts[o->num_pkts].ptr = o->arena + cs; o->pkts[o->num_pkts].len = (uint32_t)(ap - cs);
                o->num_pkts++; cs = ap; pg->pkts_ending++;
            }
        }
        pos = bp;
    }
    o->serial = o->pages[0].serial; o->num_ap = o->num_pages - 2;
    o->ppp = (uint8_t *)malloc((size_t)(o->num_ap + 1));
    for (int i = 0; i < o->num_ap; i++) o->ppp[i] = (uint8_t)o->pages[i + 2].pkts_ending;
    if (o->has_cont) {
        size_t sbsz = 0; for (int i = 2; i < o->num_pages; i++) sbsz += 2 + o->pages[i].nseg;
        o->raw_sb = (uint8_t *)malloc(sbsz); size_t sp = 0;
        for (int i = 2; i < o->num_pages; i++) {
            o->raw_sb[sp++] = o->pages[i].htype; o->raw_sb[sp++] = o->pages[i].nseg;
            memcpy(o->raw_sb + sp, o->pages[i].lacing, o->pages[i].nseg); sp += o->pages[i].nseg;
        }
        o->raw_sb_len = sbsz;
    }
    return 0;
}
static size_t pack_comm(const uint8_t *cm, size_t cl, uint8_t *out) {
    static const char P1[] =
        "\x03vorbis\x0c\x00\x00\x00Lavf61.1.100\x03\x00\x00\x00"
        "\x1e\x00\x00\x00" "encoder=Lavc61.3.100 libvorbis"
        "\x0e\x00\x00\x00" "mj_e=\"ogg_aq4\""
        "\x47\x00\x00\x00" "mj_s=\"";
    static const char P2_PRE[] =
        "\x03vorbis\x0c\x00\x00\x00Lavf61.1.100\x03\x00\x00\x00"
        "\x1e\x00\x00\x00" "encoder=Lavc61.3.100 libvorbis"
        "\x47\x00\x00\x00" "mj_s=\"";
    static const char P2_POST[] = "\"\x0e\x00\x00\x00" "mj_e=\"ogg_aq4\"\x01";
    if (cl == 155 && memcmp(cm, P1, 89) == 0 && cm[153] == '"' && cm[154] == 1) {
        int ok = 1; uint8_t h[32];
        for (int i = 0; i < 32; i++) { int a = hx(cm[89 + i*2]), b = hx(cm[89 + i*2 + 1]); if (a < 0 || b < 0) { ok = 0; break; } h[i] = (uint8_t)((a << 4) | b); }
        if (ok) { out[0] = 1; memcpy(out + 1, h, 32); return 33; }
    }
    if (cl == 155 && memcmp(cm, P2_PRE, 71) == 0 && memcmp(cm + 135, P2_POST, 20) == 0) {
        int ok = 1; uint8_t h[32];
        for (int i = 0; i < 32; i++) { int a = hx(cm[71 + i*2]), b = hx(cm[71 + i*2 + 1]); if (a < 0 || b < 0) { ok = 0; break; } h[i] = (uint8_t)((a << 4) | b); }
        if (ok) { out[0] = 2; memcpy(out + 1, h, 32); return 33; }
    }
    out[0] = 0; out[1] = (uint8_t)(cl & 255); out[2] = (uint8_t)(cl >> 8); memcpy(out + 3, cm, cl); return 3 + cl;
}
static size_t emit_pg(uint8_t *out, uint8_t ht, int64_t gr, uint32_t ser, uint32_t seq, const uint8_t *lac, uint8_t ns, const uint8_t *body, size_t bl) {
    memcpy(out, "OggS", 4); out[4] = 0; out[5] = ht;
    memcpy(out + 6, &gr, 8); memcpy(out + 14, &ser, 4); memcpy(out + 18, &seq, 4); memset(out + 22, 0, 4);
    out[26] = ns; memcpy(out + 27, lac, ns); memcpy(out + 27 + ns, body, bl);
    size_t tot = 27 + (size_t)ns + bl; uint32_t crc = v5_crc32(out, tot); memcpy(out + 22, &crc, 4);
    return tot;
}
static size_t rebuild_ogg(const V5Setup *s, const uint8_t *id, size_t il, const uint8_t *cm, size_t cl, const uint8_t *su, size_t sl,
    const uint8_t *aa, const uint32_t *al, int nap, uint32_t ser, uint16_t trim, int npg, const uint8_t *ppp, int has_cont, const uint8_t *rsb, uint8_t *out) {
    size_t pos = 0; uint8_t lac[255];
    { uint8_t ns = 0; size_t r = il; while (r >= 255) { lac[ns++] = 255; r -= 255; } lac[ns++] = (uint8_t)r;
      pos += emit_pg(out + pos, 0x02, 0, ser, 0, lac, ns, id, il); }
    { uint8_t ns = 0; size_t r = cl; while (r >= 255) { lac[ns++] = 255; r -= 255; } lac[ns++] = (uint8_t)r;
      r = sl; while (r >= 255) { lac[ns++] = 255; r -= 255; } lac[ns++] = (uint8_t)r;
      uint8_t *hb = (uint8_t *)malloc(cl + sl); memcpy(hb, cm, cl); memcpy(hb + cl, su, sl);
      pos += emit_pg(out + pos, 0x00, 0, ser, 1, lac, ns, hb, cl + sl); free(hb); }
    int64_t *pg = (int64_t *)malloc((size_t)(nap + 1) * 8);
    size_t *po = (size_t *)malloc((size_t)(nap + 1) * sizeof(size_t));
    int pbs = -1; int64_t cg = 0; size_t ao = 0; uint32_t mask = (1u << s->mode_bits) - 1u;
    for (int i = 0; i < nap; i++) {
        po[i] = ao; int md = (aa[ao] >> 1) & (int)mask; int cbs = s->blocksize[s->mode_bf[md]];
        if (pbs >= 0) cg += (pbs + cbs) >> 2; pbs = cbs; pg[i] = cg; ao += al[i];
    }
    if (!has_cont) {
        int cp = 0;
        for (int p = 0; p < npg; p++) {
            int np = ppp[p]; uint8_t ns = 0; size_t bs = po[cp], bl = 0;
            for (int k = 0; k < np; k++) { size_t r = al[cp + k]; bl += r; while (r >= 255) { lac[ns++] = 255; r -= 255; } lac[ns++] = (uint8_t)r; }
            int eos = (p == npg - 1);
            int64_t gr = pg[cp + np - 1] - (eos ? (int64_t)trim : 0);
            pos += emit_pg(out + pos, eos ? 0x04 : 0x00, gr, ser, (uint32_t)(p + 2), lac, ns, aa + bs, bl);
            cp += np;
        }
    } else {
        size_t sp = 0, ac = 0; int cp = 0;
        for (int p = 0; p < npg; p++) {
            uint8_t ht = rsb[sp++], ns = rsb[sp++]; const uint8_t *lc = rsb + sp; sp += ns;
            size_t bl = 0; int ed = 0; for (int i = 0; i < ns; i++) { bl += lc[i]; if (lc[i] < 255) ed++; }
            int eos = (p == npg - 1);
            int64_t gr = (ed == 0) ? -1 : (pg[(cp += ed) - 1] - (eos ? (int64_t)trim : 0));
            pos += emit_pg(out + pos, ht, gr, ser, (uint32_t)(p + 2), lc, ns, aa + ac, bl); ac += bl;
        }
    }
    free(pg); free(po); return pos;
}

static void scan_bounds(V5Setup *s, const V5Slice *pkts, int nap) {
    static int16_t cur_val[V5_MAX_BINS];
    int ch = s->channels; uint8_t part_cls[V5_MAX_CH][V5_MAX_PARTS];
    for (int pi = 0; pi < nap; pi++) {
        V5BR br; v5_br_init(&br, pkts[pi].ptr, pkts[pi].len);
        if (v5_br_read(&br, 1) != 0) break;
        int mode = (int)v5_br_read(&br, s->mode_bits), bf = s->mode_bf[mode], map_idx = s->mode_map[mode];
        if (bf) v5_br_read(&br, 2);
        const V5Map *mp = &s->mappings[map_idx]; int n_half = s->blocksize[bf] >> 1, no_res[V5_MAX_CH] = {0};
        for (int c = 0; c < ch; c++) {
            const V5Floor1 *fl = &s->floors[mp->floors[mp->mux[c]]];
            if (!v5_br_read(&br, 1)) { no_res[c] = 1; continue; }
            v5_br_read(&br, fl->vbits); v5_br_read(&br, fl->vbits);
            for (int p = 0; p < fl->partitions; p++) {
                int cls = fl->pclasses[p], cdim = fl->class_dims[cls], csub = fl->class_subclasses[cls], cval = csub ? v5_huff_dec(&s->cbs[fl->class_masterbooks[cls]], &br) : 0, tc = cval;
                for (int k = 0; k < cdim; k++) { int sbi = fl->subclass_books[cls][tc & ((1 << csub) - 1)]; tc >>= csub; if (sbi >= 0) v5_huff_dec(&s->cbs[sbi], &br); }
            }
        }
        for (int k = 0; k < mp->coupling_steps; k++) { int mg = mp->coupling_mag[k], ag = mp->coupling_ang[k]; if (!no_res[mg] || !no_res[ag]) no_res[mg] = no_res[ag] = 0; }
        for (int sm = 0; sm < mp->submaps; sm++) {
            int dnd[V5_MAX_CH], r_ch = 0; for (int c = 0; c < ch; c++) if (mp->mux[c] == sm) dnd[r_ch++] = no_res[c];
            int ri = mp->residues[sm]; V5Res *res = &s->residues[ri];
            int rtype = res->type, actual_size, eff_ch, eff_skip[V5_MAX_CH];
            if (rtype == 2) { int all_s = 1; for (int c = 0; c < r_ch; c++) if (!dnd[c]) all_s = 0; if (all_s) continue; actual_size = n_half * r_ch; eff_ch = 1; eff_skip[0] = 0; }
            else { actual_size = n_half; eff_ch = r_ch; for (int c = 0; c < r_ch; c++) eff_skip[c] = dnd[c]; }
            int rb = res->begin < actual_size ? res->begin : actual_size, re = res->end < actual_size ? res->end : actual_size;
            int ps = res->part_size, ntr = re - rb; if (ntr <= 0) continue;
            int ptr = ntr / ps, ncls = res->classifications; const V5CB *cbc = &s->cbs[res->classbook]; int cw = cbc->dims;
            memset(cur_val, 0, sizeof(int16_t) * (size_t)actual_size);
            for (int pass = 0; pass < res->max_pass; pass++) {
                int part_i = 0;
                while (part_i < ptr) {
                    if (pass == 0) for (int j = 0; j < eff_ch; j++) { if (eff_skip[j]) continue; int temp = v5_huff_dec(cbc, &br); for (int k = cw - 1; k >= 0; k--) { if (part_i + k < ptr) part_cls[j][part_i + k] = (uint8_t)(temp % ncls); temp /= ncls; } }
                    for (int k = 0; k < cw && part_i < ptr; k++, part_i++) {
                        for (int j = 0; j < eff_ch; j++) {
                            if (eff_skip[j]) continue;
                            int vq_cls = part_cls[j][part_i], bi = res->books[vq_cls][pass]; if (bi < 0) continue;
                            const V5CB *cb = &s->cbs[bi]; int step = cb->dims, count = ps / step, l1 = 0, mx = 0;
                            for (int v = 0; v < count; v++) {
                                int sym = v5_huff_dec(cb, &br);
                                if (cb->factored) {
                                    int t = sym;
                                    for (int dm = 0; dm < step; dm++) {
                                        int dg = t % cb->radix; t /= cb->radix; int mg = cb->digit_to_mag[dg], sg = cb->digit_to_sign[dg];
                                        int av = cb->mag_abs_val[mg], bidx = rb + part_i * ps + v * step + dm;
                                        if (mg > 0 && bidx < actual_size) cur_val[bidx] = (int16_t)(cur_val[bidx] + (cb->mag_has_sign[mg] ? (sg ? av : -av) : av));
                                        l1 += av; if (av > mx) mx = av;
                                    }
                                }
                            }
                            if (vq_cls < V5_MAX_CLS && res->cls_npass[vq_cls] == 1 && cb->factored && cb->is_int_vals && eff_ch == 1) {
                                V5PBound *pb = &res->bounds[vq_cls];
                                if (!pb->valid) { pb->min_l1 = pb->max_l1 = (uint16_t)l1; pb->min_mx = pb->max_mx = (uint16_t)mx; pb->valid = 1; }
                                else { if (l1 < pb->min_l1) pb->min_l1 = (uint16_t)l1; if (l1 > pb->max_l1) pb->max_l1 = (uint16_t)l1; if (mx < pb->min_mx) pb->min_mx = (uint16_t)mx; if (mx > pb->max_mx) pb->max_mx = (uint16_t)mx; }
                            }
                        }
                    }
                }
            }
            if (rtype == 2 && s->stereo_polar_strict) {
                for (int b = rb; b + 1 < re; b += 2) { int mv = cur_val[b], av = cur_val[b+1], ma = mv<0?-mv:mv, aa = av<0?-av:av; if (aa > 2*ma || (ma>0 && av==2*ma)) { s->stereo_polar_strict = 0; break; } }
            }
        }
    }
}

typedef struct {
    uint8_t sha[32]; uint8_t *id; size_t il; uint8_t *su; size_t sl;
    V5Setup vs; int n_files;
    uint32_t tz[P5_TOTAL], to[P5_TOTAL]; uint8_t pri[P5_TOTAL]; int has_pri;
    int64_t sum_wnz[1024][W_NZ_IN], sum_wnz2[512][W_NZ_IN];
    int64_t sum_wgt[1024][W_GT_IN], sum_wgt2[256][W_GT_IN];
    int64_t sum_lnz[V6_LNZ_K][V6_LNZ_F], sum_lnz_w[V6_LNZ_K];
    int64_t sum_lgt[V6_LGT_K][V6_LGT_F], sum_lgt_w[V6_LGT_K];
    int64_t sum_lcl[V6_LCL_K][V6_LCL_F], sum_lcl_w[V6_LCL_K];
    int64_t sum_lfl[V6_LFL_K][V6_LFL_F], sum_lfl_w[V6_LFL_K];
    int64_t sum_lfs[V6_LFS_K][V6_LFS_F], sum_lfs_w[V6_LFS_K];
    int64_t sum_lsg[V6_LSG_K][V6_LSG_F], sum_lsg_w[V6_LSG_K];
    int64_t sum_lsr[V6_LSR_K][V6_LSR_F], sum_lsr_w[V6_LSR_K];
    int64_t sum_lft[V6_LFT_K][V6_LFT_F], sum_lft_w[V6_LFT_K];
    int64_t sum_rnz[V7_RNZ_K][V6_LNZ_F], sum_rnz_w[V7_RNZ_K];
    int64_t sum_rgt[V7_RGT_K][V6_LGT_F], sum_rgt_w[V7_RGT_K];
    int64_t sum_pnz[V7_PNZ_K][V6_LNZ_F], sum_pnz_w[V7_PNZ_K];
    int64_t sum_pgt[V7_PGT_K][V6_LGT_F], sum_pgt_w[V7_PGT_K];
    int64_t sum_rcl[V7_RCL_K][V6_LCL_F], sum_rcl_w[V7_RCL_K];
    int64_t sum_rfl[V7_RFL_K][V6_LFL_F], sum_rfl_w[V7_RFL_K];
    int64_t sum_rsg[V7_RSG_K][V6_LSG_F], sum_rsg_w[V7_RSG_K];
    int64_t sum_wcls[256][W_CLS_IN], sum_wfl[256][W_FL_IN], sum_wsgn[256][W_SGN_IN];
    int64_t w_files;
    V5InitW iw;
    uint8_t iw_raw[V5_IW_RAW_BYTES];
    int has_iw;
} SE5;
#define MAX_SETUPS 64
static SE5 g_se[MAX_SETUPS]; static int g_nse = 0;

static int add_setup(const uint8_t *id, size_t il, const uint8_t *su, size_t sl) {
    uint8_t h[32]; sha256_buf(su, sl, h);
    for (int i = 0; i < g_nse; i++)
        if (memcmp(g_se[i].sha, h, 32) == 0 && g_se[i].il == il && memcmp(g_se[i].id, id, il) == 0) return i;
    int k = g_nse++; memset(&g_se[k], 0, sizeof(SE5)); memcpy(g_se[k].sha, h, 32);
    g_se[k].id = (uint8_t *)malloc(il); memcpy(g_se[k].id, id, il); g_se[k].il = il;
    g_se[k].su = (uint8_t *)malloc(sl); memcpy(g_se[k].su, su, sl); g_se[k].sl = sl;
    if (v5_setup_parse(&g_se[k].vs, id, il, su, sl) != 0) { g_nse--; return -1; }
    g_se[k].vs.stereo_polar_strict = (g_se[k].vs.channels == 2) ? 1 : 0;
    return k;
}

typedef struct {
    uint8_t sha1[20], audio_hash[32];
    char path[1024];
    int sid, dup_of;
    uint32_t orig_len, audio_len, nap, npg, serial;
    uint16_t trim; uint8_t has_cont;
    uint8_t *ppp; uint8_t *rsb; uint32_t rsb_len;
    uint8_t *comm; uint32_t comm_len;
    uint8_t *comp_buf;
    int pass2_err;
} Entry5;

static Entry5 *g_ent = NULL; static int g_nf = 0;

/* Per-thread Pass 1 accumulators (100% deterministic merge!) */
typedef struct {
    int tid, ep;
    uint32_t *tz; /* [MAX_SETUPS * P5_TOTAL] */
    uint32_t *to;
    int64_t sum_wnz[MAX_SETUPS][1024][W_NZ_IN];
    int64_t sum_wnz2[MAX_SETUPS][512][W_NZ_IN];
    int64_t sum_wgt[MAX_SETUPS][1024][W_GT_IN];
    int64_t sum_wgt2[MAX_SETUPS][256][W_GT_IN];
    int32_t c_lnz[MAX_SETUPS][V6_LNZ_K][V6_LNZ_F]; uint32_t c_lnz_n[MAX_SETUPS][V6_LNZ_K];
    int32_t c_lgt[MAX_SETUPS][V6_LGT_K][V6_LGT_F]; uint32_t c_lgt_n[MAX_SETUPS][V6_LGT_K];
    int32_t c_lcl[MAX_SETUPS][V6_LCL_K][V6_LCL_F]; uint32_t c_lcl_n[MAX_SETUPS][V6_LCL_K];
    int32_t c_lfl[MAX_SETUPS][V6_LFL_K][V6_LFL_F]; uint32_t c_lfl_n[MAX_SETUPS][V6_LFL_K];
    int32_t c_lfs[MAX_SETUPS][V6_LFS_K][V6_LFS_F]; uint32_t c_lfs_n[MAX_SETUPS][V6_LFS_K];
    int32_t c_lsg[MAX_SETUPS][V6_LSG_K][V6_LSG_F]; uint32_t c_lsg_n[MAX_SETUPS][V6_LSG_K];
    int32_t c_lsr[MAX_SETUPS][V6_LSR_K][V6_LSR_F]; uint32_t c_lsr_n[MAX_SETUPS][V6_LSR_K];
    int32_t c_lft[MAX_SETUPS][V6_LFT_K][V6_LFT_F]; uint32_t c_lft_n[MAX_SETUPS][V6_LFT_K];
    int32_t c_rnz[MAX_SETUPS][V7_RNZ_K][V6_LNZ_F]; uint32_t c_rnz_n[MAX_SETUPS][V7_RNZ_K];
    int32_t c_rgt[MAX_SETUPS][V7_RGT_K][V6_LGT_F]; uint32_t c_rgt_n[MAX_SETUPS][V7_RGT_K];
    int32_t c_pnz[MAX_SETUPS][V7_PNZ_K][V6_LNZ_F]; uint32_t c_pnz_n[MAX_SETUPS][V7_PNZ_K];
    int32_t c_pgt[MAX_SETUPS][V7_PGT_K][V6_LGT_F]; uint32_t c_pgt_n[MAX_SETUPS][V7_PGT_K];
    int32_t c_rcl[MAX_SETUPS][V7_RCL_K][V6_LCL_F]; uint32_t c_rcl_n[MAX_SETUPS][V7_RCL_K];
    int32_t c_rfl[MAX_SETUPS][V7_RFL_K][V6_LFL_F]; uint32_t c_rfl_n[MAX_SETUPS][V7_RFL_K];
    int32_t c_rsg[MAX_SETUPS][V7_RSG_K][V6_LSG_F]; uint32_t c_rsg_n[MAX_SETUPS][V7_RSG_K];
    int64_t sum_wcls[MAX_SETUPS][256][W_CLS_IN];
    int64_t sum_wfl[MAX_SETUPS][256][W_FL_IN];
    int64_t sum_wsgn[MAX_SETUPS][256][W_SGN_IN];
    int64_t w_files[MAX_SETUPS];
} TAcc;

static V5_TH_RET pass1_worker(V5_TH_ARG arg) {
    TAcc *ta = (TAcc *)arg;
    size_t WCAP = 16 * 1024 * 1024;
    uint8_t *cbuf = (uint8_t *)malloc(WCAP);
    V5Work *work = (V5Work *)calloc(1, sizeof(V5Work));
    static const int EP_LR[4] = { 96, 56, 32, 20 };
    int ep = ta->ep;
    for (int i = ta->tid; i < g_nf; i += NTHREADS) {
        if (g_ent[i].dup_of >= 0) continue;
        OggF o; oggf_load(g_ent[i].path, &o);
        int sid = g_ent[i].sid;
        int nap = o.num_pkts - 3;
        work->model.csgd_lr = EP_LR[ep < 4 ? ep : 3];
        memcpy(work->model.w_lnz, ta->c_lnz[sid], sizeof(work->model.w_lnz)); memcpy(work->model.lnz_seen, ta->c_lnz_n[sid], sizeof(work->model.lnz_seen));
        memcpy(work->model.w_lgt, ta->c_lgt[sid], sizeof(work->model.w_lgt)); memcpy(work->model.lgt_seen, ta->c_lgt_n[sid], sizeof(work->model.lgt_seen));
        memcpy(work->model.w_lcl, ta->c_lcl[sid], sizeof(work->model.w_lcl)); memcpy(work->model.lcl_seen, ta->c_lcl_n[sid], sizeof(work->model.lcl_seen));
        memcpy(work->model.w_lfl, ta->c_lfl[sid], sizeof(work->model.w_lfl)); memcpy(work->model.lfl_seen, ta->c_lfl_n[sid], sizeof(work->model.lfl_seen));
        memcpy(work->model.w_lfs, ta->c_lfs[sid], sizeof(work->model.w_lfs)); memcpy(work->model.lfs_seen, ta->c_lfs_n[sid], sizeof(work->model.lfs_seen));
        memcpy(work->model.w_lsg, ta->c_lsg[sid], sizeof(work->model.w_lsg)); memcpy(work->model.lsg_seen, ta->c_lsg_n[sid], sizeof(work->model.lsg_seen));
        memcpy(work->model.w_lsr, ta->c_lsr[sid], sizeof(work->model.w_lsr)); memcpy(work->model.lsr_seen, ta->c_lsr_n[sid], sizeof(work->model.lsr_seen));
        memcpy(work->model.w_lft, ta->c_lft[sid], sizeof(work->model.w_lft)); memcpy(work->model.lft_seen, ta->c_lft_n[sid], sizeof(work->model.lft_seen));
        memcpy(work->model.w_rnz, ta->c_rnz[sid], sizeof(work->model.w_rnz)); memcpy(work->model.rnz_seen, ta->c_rnz_n[sid], sizeof(work->model.rnz_seen));
        memcpy(work->model.w_rgt, ta->c_rgt[sid], sizeof(work->model.w_rgt)); memcpy(work->model.rgt_seen, ta->c_rgt_n[sid], sizeof(work->model.rgt_seen));
        memcpy(work->model.w_pnz, ta->c_pnz[sid], sizeof(work->model.w_pnz)); memcpy(work->model.pnz_seen, ta->c_pnz_n[sid], sizeof(work->model.pnz_seen));
        memcpy(work->model.w_pgt, ta->c_pgt[sid], sizeof(work->model.w_pgt)); memcpy(work->model.pgt_seen, ta->c_pgt_n[sid], sizeof(work->model.pgt_seen));
        memcpy(work->model.w_rcl, ta->c_rcl[sid], sizeof(work->model.w_rcl)); memcpy(work->model.rcl_seen, ta->c_rcl_n[sid], sizeof(work->model.rcl_seen));
        memcpy(work->model.w_rfl, ta->c_rfl[sid], sizeof(work->model.w_rfl)); memcpy(work->model.rfl_seen, ta->c_rfl_n[sid], sizeof(work->model.rfl_seen));
        memcpy(work->model.w_rsg, ta->c_rsg[sid], sizeof(work->model.w_rsg)); memcpy(work->model.rsg_seen, ta->c_rsg_n[sid], sizeof(work->model.rsg_seen));
        ogvp_v5_encode(&g_se[sid].vs, o.pkts + 3, nap, NULL, NULL, work, cbuf, WCAP,
                       ep == 0 ? (ta->tz + (size_t)sid * P5_TOTAL) : NULL, ep == 0 ? (ta->to + (size_t)sid * P5_TOTAL) : NULL);
        memcpy(ta->c_lnz[sid], work->model.w_lnz, sizeof(work->model.w_lnz)); memcpy(ta->c_lnz_n[sid], work->model.lnz_seen, sizeof(work->model.lnz_seen));
        memcpy(ta->c_lgt[sid], work->model.w_lgt, sizeof(work->model.w_lgt)); memcpy(ta->c_lgt_n[sid], work->model.lgt_seen, sizeof(work->model.lgt_seen));
        memcpy(ta->c_lcl[sid], work->model.w_lcl, sizeof(work->model.w_lcl)); memcpy(ta->c_lcl_n[sid], work->model.lcl_seen, sizeof(work->model.lcl_seen));
        memcpy(ta->c_lfl[sid], work->model.w_lfl, sizeof(work->model.w_lfl)); memcpy(ta->c_lfl_n[sid], work->model.lfl_seen, sizeof(work->model.lfl_seen));
        memcpy(ta->c_lfs[sid], work->model.w_lfs, sizeof(work->model.w_lfs)); memcpy(ta->c_lfs_n[sid], work->model.lfs_seen, sizeof(work->model.lfs_seen));
        memcpy(ta->c_lsg[sid], work->model.w_lsg, sizeof(work->model.w_lsg)); memcpy(ta->c_lsg_n[sid], work->model.lsg_seen, sizeof(work->model.lsg_seen));
        memcpy(ta->c_lsr[sid], work->model.w_lsr, sizeof(work->model.w_lsr)); memcpy(ta->c_lsr_n[sid], work->model.lsr_seen, sizeof(work->model.lsr_seen));
        memcpy(ta->c_lft[sid], work->model.w_lft, sizeof(work->model.w_lft)); memcpy(ta->c_lft_n[sid], work->model.lft_seen, sizeof(work->model.lft_seen));
        memcpy(ta->c_rnz[sid], work->model.w_rnz, sizeof(work->model.w_rnz)); memcpy(ta->c_rnz_n[sid], work->model.rnz_seen, sizeof(work->model.rnz_seen));
        memcpy(ta->c_rgt[sid], work->model.w_rgt, sizeof(work->model.w_rgt)); memcpy(ta->c_rgt_n[sid], work->model.rgt_seen, sizeof(work->model.rgt_seen));
        memcpy(ta->c_pnz[sid], work->model.w_pnz, sizeof(work->model.w_pnz)); memcpy(ta->c_pnz_n[sid], work->model.pnz_seen, sizeof(work->model.pnz_seen));
        memcpy(ta->c_pgt[sid], work->model.w_pgt, sizeof(work->model.w_pgt)); memcpy(ta->c_pgt_n[sid], work->model.pgt_seen, sizeof(work->model.pgt_seen));
        memcpy(ta->c_rcl[sid], work->model.w_rcl, sizeof(work->model.w_rcl)); memcpy(ta->c_rcl_n[sid], work->model.rcl_seen, sizeof(work->model.rcl_seen));
        memcpy(ta->c_rfl[sid], work->model.w_rfl, sizeof(work->model.w_rfl)); memcpy(ta->c_rfl_n[sid], work->model.rfl_seen, sizeof(work->model.rfl_seen));
        memcpy(ta->c_rsg[sid], work->model.w_rsg, sizeof(work->model.w_rsg)); memcpy(ta->c_rsg_n[sid], work->model.rsg_seen, sizeof(work->model.rsg_seen));
        work->model.csgd_lr = 0;
        if (ep < 2) { oggf_free(&o); continue; }
        int64_t wt = nap < 1 ? 1 : nap;
        for (int a = 0; a < 1024; a++) {
            for (int k = 0; k < W_NZ_IN; k++) ta->sum_wnz[sid][a][k] += work->model.w_nz[a][k] * wt;
            for (int k = 0; k < W_GT_IN; k++) ta->sum_wgt[sid][a][k] += work->model.w_gt[a][k] * wt;
        }
        for (int a = 0; a < 512; a++) for (int k = 0; k < W_NZ_IN; k++) ta->sum_wnz2[sid][a][k] += work->model.w_nz2[a][k] * wt;
        for (int a = 0; a < 256; a++) {
            for (int k = 0; k < W_GT_IN; k++)  ta->sum_wgt2[sid][a][k] += work->model.w_gt2[a][k] * wt;
            for (int k = 0; k < W_CLS_IN; k++) ta->sum_wcls[sid][a][k] += work->model.w_cls[a][k] * wt;
            for (int k = 0; k < W_FL_IN; k++)  ta->sum_wfl[sid][a][k]  += work->model.w_fl[a][k] * wt;
            for (int k = 0; k < W_SGN_IN; k++) ta->sum_wsgn[sid][a][k] += work->model.w_sgn[a][k] * wt;
        }
        ta->w_files[sid] += wt;
        oggf_free(&o);
    }
    free(cbuf); free(work);
    return 0;
}

static V5_TH_RET pass2_worker(V5_TH_ARG arg) {
    int tid = *(int *)arg;
    size_t WCAP = 16 * 1024 * 1024;
    uint8_t *cbuf = (uint8_t *)malloc(WCAP), *darena = (uint8_t *)malloc(WCAP), *rogg = (uint8_t *)malloc(WCAP);
    uint32_t *dlens = (uint32_t *)malloc(131072 * 4);
    V5Work *work = (V5Work *)calloc(1, sizeof(V5Work));
    uint8_t tcm[4096];

    for (int i = tid; i < g_nf; i += NTHREADS) {
        Entry5 *e = &g_ent[i];
        if (e->dup_of >= 0) continue; /* verified in second quick pass after canonicals are encoded! */
        OggF o; oggf_load(e->path, &o);
        SE5 *se = &g_se[e->sid];
        int nap = o.num_pkts - 3;
        int pbs = -1; int64_t cg = 0; uint32_t mask = (1u << se->vs.mode_bits) - 1u;
        for (int k = 0; k < nap; k++) {
            int md = (o.pkts[3 + k].ptr[0] >> 1) & (int)mask;
            int cbs = se->vs.blocksize[se->vs.mode_bf[md]];
            if (pbs >= 0) cg += (pbs + cbs) >> 2;
            pbs = cbs;
        }
        uint16_t trim = (uint16_t)(cg - o.pages[o.num_pages - 1].granule);
        const V5InitW *iw_ptr = se->has_iw ? &se->iw : NULL;
        const uint8_t *pri_ptr = se->has_pri ? se->pri : NULL;
        int cl = ogvp_v5_encode(&se->vs, o.pkts + 3, nap, pri_ptr, iw_ptr, work, cbuf, WCAP, NULL, NULL);
        int db = (cl >= 0) ? ogvp_v5_decode(&se->vs, cbuf, (size_t)cl, nap, pri_ptr, iw_ptr, work, darena, WCAP, dlens) : -1;
        if (cl < 0 || db < 0) { e->pass2_err = 1; oggf_free(&o); continue; }
        size_t rlen = rebuild_ogg(&se->vs, se->id, se->il, o.pkts[1].ptr, o.pkts[1].len, se->su, se->sl,
                                  darena, dlens, nap, o.serial, trim, o.num_ap, o.ppp, o.has_cont, o.raw_sb, rogg);
        uint8_t h1[32], h2[32]; sha256_buf(o.raw, o.raw_len, h1); sha256_buf(rogg, rlen, h2);
        if (rlen != o.raw_len || memcmp(h1, h2, 32) != 0) { e->pass2_err = 2; oggf_free(&o); continue; }
        e->audio_len = (uint32_t)cl;
        e->comp_buf = (uint8_t *)malloc((size_t)cl); memcpy(e->comp_buf, cbuf, (size_t)cl);
        e->nap = (uint32_t)nap; e->npg = (uint32_t)o.num_ap; e->serial = o.serial; e->trim = trim; e->has_cont = (uint8_t)o.has_cont;
#if V6_LAVF_PAGES
        if (!o.has_cont) {
            uint8_t lppp[4096];
            int lnpg = v6_gen_lavf_ppp(&se->vs, darena, dlens, nap, lppp, 4096);
            if (lnpg == o.num_ap && memcmp(lppp, o.ppp, (size_t)lnpg) == 0) e->has_cont = 2;
        }
#endif
        if (e->has_cont == 0) { e->ppp = (uint8_t *)malloc((size_t)o.num_ap); memcpy(e->ppp, o.ppp, (size_t)o.num_ap); }
        else { e->rsb_len = (uint32_t)o.raw_sb_len; e->rsb = (uint8_t *)malloc(o.raw_sb_len); memcpy(e->rsb, o.raw_sb, o.raw_sb_len); }
        size_t cml = pack_comm(o.pkts[1].ptr, o.pkts[1].len, tcm);
        e->comm_len = (uint32_t)cml; e->comm = (uint8_t *)malloc(cml); memcpy(e->comm, tcm, cml);
        oggf_free(&o);
    }
    free(cbuf); free(darena); free(rogg); free(dlens); free(work);
    return 0;
}

static void w_u16(FILE *f, uint16_t v) { uint8_t b[2] = {(uint8_t)(v&255), (uint8_t)(v>>8)}; fwrite(b, 1, 2, f); }
static void w_u32(FILE *f, uint32_t v) { uint8_t b[4] = {(uint8_t)(v&255), (uint8_t)((v>>8)&255), (uint8_t)((v>>16)&255), (uint8_t)(v>>24)}; fwrite(b, 1, 4, f); }
static void w_uv(FILE *f, uint32_t v) { uint8_t b[5]; int n = 0; while (v >= 128u) { b[n++] = (uint8_t)((v & 127u) | 128u); v >>= 7; } b[n++] = (uint8_t)v; fwrite(b, 1, (size_t)n, f); }

int main(int argc, char **argv) {
    if (argc < 4) { fprintf(stderr, "Usage: %s <manifest.tsv> <out_meta.bin> <out_audio.bin>\n", argv[0]); return 1; }
    v5_crc32_init(); v5_math_init(); v5_state_init();
    FILE *mf = fopen(argv[1], "r");
    int cap = 1024; g_ent = (Entry5 *)calloc((size_t)cap, sizeof(Entry5));
    char line[2048];
    while (fgets(line, sizeof(line), mf)) {
        char *tab = strchr(line, '\t'); if (!tab) continue; *tab++ = 0;
        char *nl = strpbrk(tab, "\r\n"); if (nl) *nl = 0;
        if (strlen(line) != 40) continue;
        if (g_nf >= cap) { cap *= 2; g_ent = (Entry5 *)realloc(g_ent, (size_t)cap * sizeof(Entry5)); }
        Entry5 *e = &g_ent[g_nf]; memset(e, 0, sizeof(*e)); e->dup_of = -1;
        for (int i = 0; i < 20; i++) e->sha1[i] = (uint8_t)((hx((uint8_t)line[i*2]) << 4) | hx((uint8_t)line[i*2+1]));
        strncpy(e->path, tab, 1023); g_nf++;
    }
    fclose(mf);

    double t0 = (double)clock() / CLOCKS_PER_SEC;
    /* Pass 0: setups + bounds + stereo_polar_strict + exact audio stream dedup! */
    int n_dups = 0; uint64_t dup_raw_pkts = 0;
    for (int i = 0; i < g_nf; i++) {
        OggF o; oggf_load(g_ent[i].path, &o);
        int sid = add_setup(o.pkts[0].ptr, o.pkts[0].len, o.pkts[2].ptr, o.pkts[2].len);
        g_ent[i].sid = sid; g_ent[i].orig_len = (uint32_t)o.raw_len;
        g_se[sid].n_files++;
        int nap = o.num_pkts - 3;
        /* Hash (sid, nap, all raw audio packet lengths + bytes) for exact lossless stream dedup! */
        size_t ab_sz = 8;
        for (int k = 0; k < nap; k++) ab_sz += 4 + o.pkts[3 + k].len;
        uint8_t *ab = (uint8_t *)malloc(ab_sz); size_t ap = 0;
        memcpy(ab + ap, &sid, 4); ap += 4; memcpy(ab + ap, &nap, 4); ap += 4;
        for (int k = 0; k < nap; k++) { uint32_t pl = o.pkts[3+k].len; memcpy(ab + ap, &pl, 4); ap += 4; memcpy(ab + ap, o.pkts[3+k].ptr, pl); ap += pl; }
        sha256_buf(ab, ab_sz, g_ent[i].audio_hash); free(ab);
        for (int j = 0; j < i; j++) {
            if (g_ent[j].dup_of < 0 && memcmp(g_ent[j].audio_hash, g_ent[i].audio_hash, 32) == 0) {
                g_ent[i].dup_of = j; n_dups++; dup_raw_pkts += (ab_sz - 8 - (size_t)nap * 4); break;
            }
        }
        if (g_ent[i].dup_of < 0) scan_bounds(&g_se[sid].vs, o.pkts + 3, nap);
        oggf_free(&o);
    }
    printf("Pass 0 done (%.1fs): %d files, %d setups, %d exact audio dups (%.1f KB raw pkts)\n",
           (double)clock()/CLOCKS_PER_SEC - t0, g_nf, g_nse, n_dups, dup_raw_pkts / 1000.0);
    fflush(stdout);

    /* Pass 1: 8-thread deterministic prior + mixer weight training! */
    double t1s = (double)clock() / CLOCKS_PER_SEC;
    TAcc *tas = (TAcc *)calloc(NTHREADS, sizeof(TAcc));
#ifdef _WIN32
    HANDLE th[NTHREADS];
#else
    pthread_t th[NTHREADS];
#endif
    for (int t = 0; t < NTHREADS; t++) {
        tas[t].tid = t;
        tas[t].tz = (uint32_t *)calloc((size_t)MAX_SETUPS * P5_TOTAL, sizeof(uint32_t));
        tas[t].to = (uint32_t *)calloc((size_t)MAX_SETUPS * P5_TOTAL, sizeof(uint32_t));
        for (int s0 = 0; s0 < g_nse; s0++) for (int a = 0; a < V6_LSG_K; a++) tas[t].c_lsg[s0][a][11] = 1024;
        for (int s0 = 0; s0 < g_nse; s0++) for (int a = 0; a < V7_RSG_K; a++) tas[t].c_rsg[s0][a][11] = 1024;
    }
    for (int ep_i = 0; ep_i < 3; ep_i++) {
        for (int t = 0; t < NTHREADS; t++) {
            tas[t].ep = ep_i;
#ifdef _WIN32
            th[t] = CreateThread(NULL, 0, pass1_worker, &tas[t], 0, NULL);
#else
            pthread_create(&th[t], NULL, pass1_worker, &tas[t]);
#endif
        }
#ifdef _WIN32
        WaitForMultipleObjects(NTHREADS, th, TRUE, INFINITE);
        for (int t = 0; t < NTHREADS; t++) CloseHandle(th[t]);
#else
        for (int t = 0; t < NTHREADS; t++) pthread_join(th[t], NULL);
#endif
        if (ep_i < 2) {
            #define SYNC_W(fld, n_fld, K, F) do { \
                for (int s0 = 0; s0 < g_nse; s0++) for (int a = 0; a < (K); a++) { \
                    int64_t tw = 0; for (int t = 0; t < NTHREADS; t++) tw += tas[t].n_fld[s0][a]; \
                    if (tw >= 16) { \
                        for (int k = 0; k < (F); k++) { \
                            int64_t sv = 0; for (int t = 0; t < NTHREADS; t++) sv += (int64_t)tas[t].fld[s0][a][k] * tas[t].n_fld[s0][a]; \
                            int32_t avg = (int32_t)(sv / tw); \
                            for (int t = 0; t < NTHREADS; t++) tas[t].fld[s0][a][k] = avg; \
                        } \
                    } \
                    for (int t = 0; t < NTHREADS; t++) tas[t].n_fld[s0][a] = (uint32_t)(tw > 256 ? 256 : tw); \
                } \
            } while(0)
            SYNC_W(c_lnz, c_lnz_n, V6_LNZ_K, V6_LNZ_F);
            SYNC_W(c_lgt, c_lgt_n, V6_LGT_K, V6_LGT_F);
            SYNC_W(c_lcl, c_lcl_n, V6_LCL_K, V6_LCL_F);
            SYNC_W(c_lfl, c_lfl_n, V6_LFL_K, V6_LFL_F);
            SYNC_W(c_lfs, c_lfs_n, V6_LFS_K, V6_LFS_F);
            SYNC_W(c_lsg, c_lsg_n, V6_LSG_K, V6_LSG_F);
            SYNC_W(c_lsr, c_lsr_n, V6_LSR_K, V6_LSR_F);
            SYNC_W(c_lft, c_lft_n, V6_LFT_K, V6_LFT_F);
            SYNC_W(c_rnz, c_rnz_n, V7_RNZ_K, V6_LNZ_F);
            SYNC_W(c_rgt, c_rgt_n, V7_RGT_K, V6_LGT_F);
            SYNC_W(c_pnz, c_pnz_n, V7_PNZ_K, V6_LNZ_F);
            SYNC_W(c_pgt, c_pgt_n, V7_PGT_K, V6_LGT_F);
            SYNC_W(c_rcl, c_rcl_n, V7_RCL_K, V6_LCL_F);
            SYNC_W(c_rfl, c_rfl_n, V7_RFL_K, V6_LFL_F);
            SYNC_W(c_rsg, c_rsg_n, V7_RSG_K, V6_LSG_F);
            #undef SYNC_W
        }
    }
    for (int t = 0; t < NTHREADS; t++) {
        for (int sid = 0; sid < g_nse; sid++) {
            SE5 *se = &g_se[sid];
            uint32_t *zt = tas[t].tz + (size_t)sid * P5_TOTAL, *ot = tas[t].to + (size_t)sid * P5_TOTAL;
            for (int c = 0; c < P5_TOTAL; c++) { se->tz[c] += zt[c]; se->to[c] += ot[c]; }
            for (int a = 0; a < 1024; a++) { for (int k = 0; k < W_NZ_IN; k++) se->sum_wnz[a][k] += tas[t].sum_wnz[sid][a][k]; for (int k = 0; k < W_GT_IN; k++) se->sum_wgt[a][k] += tas[t].sum_wgt[sid][a][k]; }
            for (int a = 0; a < 512; a++)  for (int k = 0; k < W_NZ_IN; k++) se->sum_wnz2[a][k] += tas[t].sum_wnz2[sid][a][k];
            for (int a = 0; a < 256; a++) {
                for (int k = 0; k < W_GT_IN; k++)  se->sum_wgt2[a][k] += tas[t].sum_wgt2[sid][a][k];
                for (int k = 0; k < W_CLS_IN; k++) se->sum_wcls[a][k] += tas[t].sum_wcls[sid][a][k];
                for (int k = 0; k < W_FL_IN; k++)  se->sum_wfl[a][k]  += tas[t].sum_wfl[sid][a][k];
                for (int k = 0; k < W_SGN_IN; k++) se->sum_wsgn[a][k] += tas[t].sum_wsgn[sid][a][k];
            }
            se->w_files += tas[t].w_files[sid];
            for (int a=0;a<V6_LNZ_K;a++) { int64_t wn=tas[t].c_lnz_n[sid][a]; if(wn>=32){ se->sum_lnz_w[a]+=wn; for(int k=0;k<V6_LNZ_F;k++) se->sum_lnz[a][k]+=(int64_t)tas[t].c_lnz[sid][a][k]*wn; } }
            for (int a=0;a<V6_LGT_K;a++) { int64_t wn=tas[t].c_lgt_n[sid][a]; if(wn>=32){ se->sum_lgt_w[a]+=wn; for(int k=0;k<V6_LGT_F;k++) se->sum_lgt[a][k]+=(int64_t)tas[t].c_lgt[sid][a][k]*wn; } }
            for (int a=0;a<V6_LCL_K;a++) { int64_t wn=tas[t].c_lcl_n[sid][a]; if(wn>=24){ se->sum_lcl_w[a]+=wn; for(int k=0;k<V6_LCL_F;k++) se->sum_lcl[a][k]+=(int64_t)tas[t].c_lcl[sid][a][k]*wn; } }
            for (int a=0;a<V6_LFL_K;a++) { int64_t wn=tas[t].c_lfl_n[sid][a]; if(wn>=24){ se->sum_lfl_w[a]+=wn; for(int k=0;k<V6_LFL_F;k++) se->sum_lfl[a][k]+=(int64_t)tas[t].c_lfl[sid][a][k]*wn; } }
            for (int a=0;a<V6_LFS_K;a++) { int64_t wn=tas[t].c_lfs_n[sid][a]; if(wn>=24){ se->sum_lfs_w[a]+=wn; for(int k=0;k<V6_LFS_F;k++) se->sum_lfs[a][k]+=(int64_t)tas[t].c_lfs[sid][a][k]*wn; } }
            for (int a=0;a<V6_LSG_K;a++) { int64_t wn=tas[t].c_lsg_n[sid][a]; if(wn>=64){ se->sum_lsg_w[a]+=wn; for(int k=0;k<V6_LSG_F;k++) se->sum_lsg[a][k]+=(int64_t)tas[t].c_lsg[sid][a][k]*wn; } }
            for (int a=0;a<V6_LSR_K;a++) { int64_t wn=tas[t].c_lsr_n[sid][a]; if(wn>=24){ se->sum_lsr_w[a]+=wn; for(int k=0;k<V6_LSR_F;k++) se->sum_lsr[a][k]+=(int64_t)tas[t].c_lsr[sid][a][k]*wn; } }
            for (int a=0;a<V6_LFT_K;a++) { int64_t wn=tas[t].c_lft_n[sid][a]; if(wn>=24){ se->sum_lft_w[a]+=wn; for(int k=0;k<V6_LFT_F;k++) se->sum_lft[a][k]+=(int64_t)tas[t].c_lft[sid][a][k]*wn; } }
            for (int a=0;a<V7_RNZ_K;a++) { int64_t wn=tas[t].c_rnz_n[sid][a]; if(wn>=32){ se->sum_rnz_w[a]+=wn; for(int k=0;k<V6_LNZ_F;k++) se->sum_rnz[a][k]+=(int64_t)tas[t].c_rnz[sid][a][k]*wn; } }
            for (int a=0;a<V7_RGT_K;a++) { int64_t wn=tas[t].c_rgt_n[sid][a]; if(wn>=32){ se->sum_rgt_w[a]+=wn; for(int k=0;k<V6_LGT_F;k++) se->sum_rgt[a][k]+=(int64_t)tas[t].c_rgt[sid][a][k]*wn; } }
            for (int a=0;a<V7_PNZ_K;a++) { int64_t wn=tas[t].c_pnz_n[sid][a]; if(wn>=32){ se->sum_pnz_w[a]+=wn; for(int k=0;k<V6_LNZ_F;k++) se->sum_pnz[a][k]+=(int64_t)tas[t].c_pnz[sid][a][k]*wn; } }
            for (int a=0;a<V7_PGT_K;a++) { int64_t wn=tas[t].c_pgt_n[sid][a]; if(wn>=32){ se->sum_pgt_w[a]+=wn; for(int k=0;k<V6_LGT_F;k++) se->sum_pgt[a][k]+=(int64_t)tas[t].c_pgt[sid][a][k]*wn; } }
            for (int a=0;a<V7_RCL_K;a++) { int64_t wn=tas[t].c_rcl_n[sid][a]; if(wn>=32){ se->sum_rcl_w[a]+=wn; for(int k=0;k<V6_LCL_F;k++) se->sum_rcl[a][k]+=(int64_t)tas[t].c_rcl[sid][a][k]*wn; } }
            for (int a=0;a<V7_RFL_K;a++) { int64_t wn=tas[t].c_rfl_n[sid][a]; if(wn>=32){ se->sum_rfl_w[a]+=wn; for(int k=0;k<V6_LFL_F;k++) se->sum_rfl[a][k]+=(int64_t)tas[t].c_rfl[sid][a][k]*wn; } }
            for (int a=0;a<V7_RSG_K;a++) { int64_t wn=tas[t].c_rsg_n[sid][a]; if(wn>=32){ se->sum_rsg_w[a]+=wn; for(int k=0;k<V6_LSG_F;k++) se->sum_rsg[a][k]+=(int64_t)tas[t].c_rsg[sid][a][k]*wn; } }
        }
        free(tas[t].tz); free(tas[t].to);
    }
    free(tas);

    for (int sid = 0; sid < g_nse; sid++) {
        SE5 *se = &g_se[sid];
        int step_q = 8;
        for (int c = 0; c < P5_TOTAL; c++) {
            uint64_t tot = (uint64_t)se->tz[c] + se->to[c];
            if (tot < V6_PRI_TOT_MIN) se->pri[c] = 0;
            else {
                uint64_t p14 = ((uint64_t)se->tz[c] * (uint64_t)V5_PROB_TOT + (tot >> 1)) / tot;
                if (p14 < 1) p14 = 1; if (p14 >= V5_PROB_TOT) p14 = V5_PROB_TOT - 1;
                int lv = ((int)g_v5_stretch[p14] + 2048 + 8) >> 4;
                if (step_q > 1) lv = ((lv + step_q / 2) / step_q) * step_q;
                if (lv < 8) lv = 8; if (lv > 248) lv = 248;
                se->pri[c] = (uint8_t)lv;
            }
        }
        se->has_pri = (V6_PRUNE_TINY_PRI ? (se->n_files >= 20) : 1);
        if (se->n_files >= 20 && se->w_files > 0) {
            for (int a = 0; a < 1024; a++) {
                for (int k = 0; k < W_NZ_IN; k++) se->iw.w_nz[a][k] = (int16_t)(se->sum_wnz[a][k] / se->w_files);
                for (int k = 0; k < W_GT_IN; k++) se->iw.w_gt[a][k] = (int16_t)(se->sum_wgt[a][k] / se->w_files);
            }
            for (int a = 0; a < 512; a++) for (int k = 0; k < W_NZ_IN; k++) se->iw.w_nz2[a][k] = (int16_t)(se->sum_wnz2[a][k] / se->w_files);
            for (int a = 0; a < 256; a++) {
                for (int k = 0; k < W_GT_IN; k++)  se->iw.w_gt2[a][k] = (int16_t)(se->sum_wgt2[a][k] / se->w_files);
                for (int k = 0; k < W_CLS_IN; k++) se->iw.w_cls[a][k] = (int16_t)(se->sum_wcls[a][k] / se->w_files);
                for (int k = 0; k < W_FL_IN; k++)  se->iw.w_fl[a][k]  = (int16_t)(se->sum_wfl[a][k] / se->w_files);
                for (int k = 0; k < W_SGN_IN; k++) se->iw.w_sgn[a][k] = (int16_t)(se->sum_wsgn[a][k] / se->w_files);
            }
            for (int a=0;a<V6_LNZ_K;a++) if(se->sum_lnz_w[a]>=64)  { se->iw.w_lnz_ok[a]=1; for(int k=0;k<V6_LNZ_F;k++) se->iw.w_lnz[a][k]=(int16_t)(se->sum_lnz[a][k]/se->sum_lnz_w[a]); }
            for (int a=0;a<V6_LGT_K;a++) if(se->sum_lgt_w[a]>=64)  { se->iw.w_lgt_ok[a]=1; for(int k=0;k<V6_LGT_F;k++) se->iw.w_lgt[a][k]=(int16_t)(se->sum_lgt[a][k]/se->sum_lgt_w[a]); }
            for (int a=0;a<V6_LCL_K;a++) if(se->sum_lcl_w[a]>=32)  { se->iw.w_lcl_ok[a]=1; for(int k=0;k<V6_LCL_F;k++) se->iw.w_lcl[a][k]=(int16_t)(se->sum_lcl[a][k]/se->sum_lcl_w[a]); }
            for (int a=0;a<V6_LFL_K;a++) if(se->sum_lfl_w[a]>=32)  { se->iw.w_lfl_ok[a]=1; for(int k=0;k<V6_LFL_F;k++) se->iw.w_lfl[a][k]=(int16_t)(se->sum_lfl[a][k]/se->sum_lfl_w[a]); }
            for (int a=0;a<V6_LFS_K;a++) if(se->sum_lfs_w[a]>=32)  { se->iw.w_lfs_ok[a]=1; for(int k=0;k<V6_LFS_F;k++) se->iw.w_lfs[a][k]=(int16_t)(se->sum_lfs[a][k]/se->sum_lfs_w[a]); }
            for (int a=0;a<V6_LSG_K;a++) if(se->sum_lsg_w[a]>=128) { se->iw.w_lsg_ok[a]=1; for(int k=0;k<V6_LSG_F;k++) se->iw.w_lsg[a][k]=(int16_t)(se->sum_lsg[a][k]/se->sum_lsg_w[a]); }
            for (int a=0;a<V6_LSR_K;a++) if(se->sum_lsr_w[a]>=32)  { se->iw.w_lsr_ok[a]=1; for(int k=0;k<V6_LSR_F;k++) se->iw.w_lsr[a][k]=(int16_t)(se->sum_lsr[a][k]/se->sum_lsr_w[a]); }
            for (int a=0;a<V6_LFT_K;a++) if(se->sum_lft_w[a]>=32)  { se->iw.w_lft_ok[a]=1; for(int k=0;k<V6_LFT_F;k++) se->iw.w_lft[a][k]=(int16_t)(se->sum_lft[a][k]/se->sum_lft_w[a]); }
            for (int a=0;a<V7_RNZ_K;a++) if(se->sum_rnz_w[a]>=160) { se->iw.w_rnz_ok[a]=1; for(int k=0;k<V6_LNZ_F;k++) se->iw.w_rnz[a][k]=(int16_t)(se->sum_rnz[a][k]/se->sum_rnz_w[a]); }
            for (int a=0;a<V7_RGT_K;a++) if(se->sum_rgt_w[a]>=160) { se->iw.w_rgt_ok[a]=1; for(int k=0;k<V6_LGT_F;k++) se->iw.w_rgt[a][k]=(int16_t)(se->sum_rgt[a][k]/se->sum_rgt_w[a]); }
            for (int a=0;a<V7_PNZ_K;a++) if(se->sum_pnz_w[a]>=160) { se->iw.w_pnz_ok[a]=1; for(int k=0;k<V6_LNZ_F;k++) se->iw.w_pnz[a][k]=(int16_t)(se->sum_pnz[a][k]/se->sum_pnz_w[a]); }
            for (int a=0;a<V7_PGT_K;a++) if(se->sum_pgt_w[a]>=160) { se->iw.w_pgt_ok[a]=1; for(int k=0;k<V6_LGT_F;k++) se->iw.w_pgt[a][k]=(int16_t)(se->sum_pgt[a][k]/se->sum_pgt_w[a]); }
            for (int a=0;a<V7_RCL_K;a++) if(se->sum_rcl_w[a]>=160) { se->iw.w_rcl_ok[a]=1; for(int k=0;k<V6_LCL_F;k++) se->iw.w_rcl[a][k]=(int16_t)(se->sum_rcl[a][k]/se->sum_rcl_w[a]); }
            for (int a=0;a<V7_RFL_K;a++) if(se->sum_rfl_w[a]>=160) { se->iw.w_rfl_ok[a]=1; for(int k=0;k<V6_LFL_F;k++) se->iw.w_rfl[a][k]=(int16_t)(se->sum_rfl[a][k]/se->sum_rfl_w[a]); }
            for (int a=0;a<V7_RSG_K;a++) if(se->sum_rsg_w[a]>=160) { se->iw.w_rsg_ok[a]=1; for(int k=0;k<V6_LSG_F;k++) se->iw.w_rsg[a][k]=(int16_t)(se->sum_rsg[a][k]/se->sum_rsg_w[a]); }
            /* Pack to 1-byte quantized form AND unpack back so encoder uses exact decoder weights! */
            v5_iw_pack(&se->iw, se->iw_raw);
            v5_iw_unpack(se->iw_raw, &se->iw);
            se->has_iw = 1;
        }
    }
    printf("Pass 1 (8 threads) done in %.1fs\n", (double)clock()/CLOCKS_PER_SEC - t1s); fflush(stdout);

    /* Pass 2: 8-thread encode + SHA-256 verify all unique files! */
    double t2s = (double)clock() / CLOCKS_PER_SEC;
    int tids[NTHREADS];
#ifdef _WIN32
    for (int t = 0; t < NTHREADS; t++) { tids[t] = t; th[t] = CreateThread(NULL, 0, pass2_worker, &tids[t], 0, NULL); }
    WaitForMultipleObjects(NTHREADS, th, TRUE, INFINITE);
    for (int t = 0; t < NTHREADS; t++) CloseHandle(th[t]);
#else
    for (int t = 0; t < NTHREADS; t++) { tids[t] = t; pthread_create(&th[t], NULL, pass2_worker, &tids[t]); }
    for (int t = 0; t < NTHREADS; t++) pthread_join(th[t], NULL);
#endif

    /* Verify ALL deduped files by decoding their canonical audio stream + own Ogg metadata + SHA-256! */
    {
        size_t WCAP = 16 * 1024 * 1024;
        uint8_t *darena = (uint8_t *)malloc(WCAP), *rogg = (uint8_t *)malloc(WCAP);
        uint32_t *dlens = (uint32_t *)malloc(131072 * 4);
        V5Work *work = (V5Work *)calloc(1, sizeof(V5Work));
        uint8_t tcm[4096];
        for (int i = 0; i < g_nf; i++) {
            Entry5 *e = &g_ent[i];
            if (e->pass2_err) { fprintf(stderr, "FAIL pass2_err=%d on file %d (%s)\n", e->pass2_err, i, e->path); return 2; }
            if (e->dup_of < 0) continue;
            Entry5 *ref = &g_ent[e->dup_of];
            OggF o; oggf_load(e->path, &o);
            SE5 *se = &g_se[e->sid];
            int nap = o.num_pkts - 3;
            int pbs = -1; int64_t cg = 0; uint32_t mask = (1u << se->vs.mode_bits) - 1u;
            for (int k = 0; k < nap; k++) { int md = (o.pkts[3+k].ptr[0]>>1)&(int)mask; int cbs = se->vs.blocksize[se->vs.mode_bf[md]]; if (pbs>=0) cg += (pbs+cbs)>>2; pbs = cbs; }
            uint16_t trim = (uint16_t)(cg - o.pages[o.num_pages - 1].granule);
            int db = ogvp_v5_decode(&se->vs, ref->comp_buf, ref->audio_len, nap, se->has_pri ? se->pri : NULL, se->has_iw ? &se->iw : NULL, work, darena, WCAP, dlens);
            size_t rlen = (db >= 0) ? rebuild_ogg(&se->vs, se->id, se->il, o.pkts[1].ptr, o.pkts[1].len, se->su, se->sl,
                                                  darena, dlens, nap, o.serial, trim, o.num_ap, o.ppp, o.has_cont, o.raw_sb, rogg) : 0;
            uint8_t h1[32], h2[32]; sha256_buf(o.raw, o.raw_len, h1); sha256_buf(rogg, rlen, h2);
            if (db < 0 || rlen != o.raw_len || memcmp(h1, h2, 32) != 0) {
                fprintf(stderr, "DEDUP SHA-256 MISMATCH on file %d (dup_of %d): %s\n", i, e->dup_of, e->path); return 3;
            }
            e->audio_len = 0; e->nap = (uint32_t)nap; e->npg = (uint32_t)o.num_ap; e->serial = o.serial; e->trim = trim; e->has_cont = (uint8_t)o.has_cont;
#if V6_LAVF_PAGES
            if (!o.has_cont) {
                uint8_t lppp[4096];
                int lnpg = v6_gen_lavf_ppp(&se->vs, darena, dlens, nap, lppp, 4096);
                if (lnpg == o.num_ap && memcmp(lppp, o.ppp, (size_t)lnpg) == 0) e->has_cont = 2;
            }
#endif
            if (e->has_cont == 0) { e->ppp = (uint8_t *)malloc((size_t)o.num_ap); memcpy(e->ppp, o.ppp, (size_t)o.num_ap); }
            else { e->rsb_len = (uint32_t)o.raw_sb_len; e->rsb = (uint8_t *)malloc(o.raw_sb_len); memcpy(e->rsb, o.raw_sb, o.raw_sb_len); }
            size_t cml = pack_comm(o.pkts[1].ptr, o.pkts[1].len, tcm);
            e->comm_len = (uint32_t)cml; e->comm = (uint8_t *)malloc(cml); memcpy(e->comm, tcm, cml);
            oggf_free(&o);
        }
        free(darena); free(rogg); free(dlens); free(work);
    }

    /* Write out_audio.bin */
    FILE *fa = fopen(argv[3], "wb");
    uint64_t total_orig = 0, total_audio = 0, dup_audio_saved = 0;
    for (int i = 0; i < g_nf; i++) {
        total_orig += g_ent[i].orig_len;
        if (g_ent[i].dup_of >= 0) dup_audio_saved += g_ent[g_ent[i].dup_of].audio_len;
        else { fwrite(g_ent[i].comp_buf, 1, g_ent[i].audio_len, fa); total_audio += g_ent[i].audio_len; }
    }
    fclose(fa);

    /* Write Columnar OGVP5M01 metadata (v5_meta.bin)! */
    FILE *fm = fopen(argv[2], "wb");
    fwrite("OGVP7M01", 1, 8, fm);
    w_u32(fm, (uint32_t)g_nse); w_u32(fm, (uint32_t)g_nf); w_u32(fm, (uint32_t)P5_TOTAL);
    /* Setups section */
    for (int sid = 0; sid < g_nse; sid++) {
        SE5 *se = &g_se[sid];
        w_u16(fm, (uint16_t)se->il); w_u16(fm, (uint16_t)se->sl);
        uint8_t sflags = (uint8_t)((se->vs.stereo_polar_strict ? 1 : 0) | (se->has_iw ? 2 : 0) | (se->has_pri ? 4 : 0));
        fwrite(&sflags, 1, 1, fm);
        fwrite(se->id, 1, se->il, fm); fwrite(se->su, 1, se->sl, fm);
        /* Count & emit valid V5PBound records */
        uint8_t nb = 0;
        for (int ri = 0; ri < se->vs.res_count; ri++) for (int c = 0; c < V5_MAX_CLS; c++) if (se->vs.residues[ri].bounds[c].valid) nb++;
        fwrite(&nb, 1, 1, fm);
        for (int ri = 0; ri < se->vs.res_count; ri++) for (int c = 0; c < V5_MAX_CLS; c++) if (se->vs.residues[ri].bounds[c].valid) {
            V5PBound *pb = &se->vs.residues[ri].bounds[c];
            uint8_t rc2[2] = {(uint8_t)ri, (uint8_t)c}; fwrite(rc2, 1, 2, fm);
            w_u16(fm, pb->min_l1); w_u16(fm, pb->max_l1); w_u16(fm, pb->min_mx); w_u16(fm, pb->max_mx);
        }
        if (se->has_iw) fwrite(se->iw_raw, 1, V5_IW_RAW_BYTES, fm);
        if (se->has_pri) { uint8_t *p3 = (uint8_t *)malloc(P5_TOTAL); for (int c = 0; c < P5_TOTAL; c++) p3[c] = (uint8_t)(se->pri[c] >> 3); fwrite(p3, 1, P5_TOTAL, fm); free(p3); }
    }
    /* Columnar OGVP6M01 Entries: structured first (byte-plane audio_len, ULEB trim/nap, Lavf 1-sec pageout), random serial+comm_body at end! */
    int n_lavf = 0, n_pri = 0;
    for (int sid = 0; sid < g_nse; sid++) if (g_se[sid].has_pri) n_pri++;
    for (int i = 0; i < g_nf; i++) if (g_ent[i].has_cont == 2) n_lavf++;
    for (int b = 0; b < 4; b++) for (int i = 0; i < g_nf; i++) { uint8_t v = (uint8_t)((g_ent[i].audio_len >> (b * 8)) & 255u); fwrite(&v, 1, 1, fm); }
    for (int i = 0; i < g_nf; i++) w_u16(fm, g_ent[i].dup_of < 0 ? 0xFFFFu : (uint16_t)g_ent[i].dup_of);
    for (int i = 0; i < g_nf; i++) { uint8_t v = (uint8_t)g_ent[i].sid; fwrite(&v, 1, 1, fm); }
    for (int i = 0; i < g_nf; i++) fwrite(&g_ent[i].has_cont, 1, 1, fm);
    for (int i = 0; i < g_nf; i++) w_uv(fm, g_ent[i].trim);
    for (int i = 0; i < g_nf; i++) w_uv(fm, g_ent[i].nap);
    for (int i = 0; i < g_nf; i++) if (g_ent[i].has_cont != 2) w_u16(fm, (uint16_t)g_ent[i].npg);
    for (int i = 0; i < g_nf; i++) if (g_ent[i].has_cont == 0 && g_ent[i].npg > 1) fwrite(g_ent[i].ppp, 1, g_ent[i].npg - 1, fm);
    for (int i = 0; i < g_nf; i++) if (g_ent[i].has_cont == 1) { w_u32(fm, g_ent[i].rsb_len); fwrite(g_ent[i].rsb, 1, g_ent[i].rsb_len, fm); }
    for (int i = 0; i < g_nf; i++) fwrite(&g_ent[i].comm[0], 1, 1, fm);
    /* High-entropy crypto/random columns grouped at end so LZMA dictionary stays clean on structured data! */
    for (int i = 0; i < g_nf; i++) w_u32(fm, g_ent[i].serial);
    for (int i = 0; i < g_nf; i++) fwrite(g_ent[i].comm + 1, 1, g_ent[i].comm_len - 1, fm);
    printf("[OGVP-V7] meta: lavf_1s=%d/%d (%.1f%%), kept_pri=%d/%d setups\n", n_lavf, g_nf, 100.0*n_lavf/g_nf, n_pri, g_nse);
    long meta_sz = ftell(fm);
    fclose(fm);

    printf("[OGVP-V7] SHA-256 VERIFIED %d/%d (100%% BIT-EXACT, %d setups, %d deduped saving %llu B)\n",
           g_nf, g_nf, g_nse, n_dups, (unsigned long long)dup_audio_saved);
    printf("[OGVP-V7] orig=%llu B | audio=%llu B (no_dedup=%llu B) | raw_meta=%ld B | pass2=%.1fs\n",
           (unsigned long long)total_orig, (unsigned long long)total_audio,
           (unsigned long long)(total_audio + dup_audio_saved), meta_sz, (double)clock()/CLOCKS_PER_SEC - t2s);
    return 0;
}

#endif /* OGVP_V5_ENCODER */
