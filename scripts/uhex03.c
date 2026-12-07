// UHEX03: Production 100% Bit-Exact Unifont Codec (Freestanding WASM32, ~14 MB peak RAM)

#include <stdint.h>
#include <stddef.h>

#ifdef UHEX_WASM
extern unsigned char __heap_base;
static uintptr_t g_heap_ptr = 0;
static void arena_reset(void) { g_heap_ptr = ((uintptr_t)&__heap_base + 15u) & ~(uintptr_t)15u; }
static void *arena_alloc(size_t n) {
    if (!g_heap_ptr) arena_reset();
    size_t al = (n + 15u) & ~(size_t)15u;
    void *p = (void *)g_heap_ptr;
    g_heap_ptr += al;
    uintptr_t cur = (uintptr_t)__builtin_wasm_memory_size(0) << 16;
    if (g_heap_ptr > cur) {
        size_t need = (size_t)((g_heap_ptr - cur + 65535u) >> 16);
        if (__builtin_wasm_memory_grow(0, need) == (size_t)-1) return NULL;
    }
    return p;
}
static void *my_memset(void *dst, int v, size_t n) {
    uint8_t *p = (uint8_t *)dst; uint8_t b = (uint8_t)v;
    for (size_t i=0;i<n;i++) p[i]=b;
    return dst;
}
static void *my_memcpy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst; const uint8_t *s = (const uint8_t *)src;
    for (size_t i=0;i<n;i++) d[i]=s[i];
    return dst;
}
#define ALLOC(sz) arena_alloc(sz)
#define FREE(p) ((void)0)
#define MEMSET my_memset
#define MEMCPY my_memcpy
__attribute__((export_name("uhex_reset"))) void uhex_reset(void) { arena_reset(); }
__attribute__((export_name("uhex_alloc"))) void *uhex_alloc(size_t n) { return arena_alloc(n); }
#else
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <time.h>
#define ALLOC(sz) malloc(sz)
#define FREE(p) free(p)
#define MEMSET memset
#define MEMCPY memcpy
#endif

// ---- Zero-libm Pure-Integer Exact Logit/Sigmoid LUT Init (0 math.h imports for WASM32!) ----
static int16_t STRETCH[4096];
static uint16_t SQUASH[4096];
static uint16_t DT_RATE[65];
static int g_luts_ready = 0;

// Deterministic double ln(x) & exp(x) (identical IEEE-754 in native C and WASM32, zero libm!)
static double my_exp(double x) {
    // Range reduction: x = k*ln2 + r, |r| <= ln2/2
    const double LN2 = 0.693147180559945309417232121458;
    const double INV_LN2 = 1.442695040888963407359924681002;
    int k = (int)(x * INV_LN2 + (x >= 0.0 ? 0.5 : -0.5));
    double r = x - (double)k * LN2;
    // Degree-9 Taylor polynomial (error < 1e-12 on |r| <= 0.35)
    double t = 1.0, s = 1.0;
    for (int i = 1; i <= 11; i++) { t *= r / (double)i; s += t; }
    if (k > 0) for (int i = 0; i < k; i++) s *= 2.0;
    else if (k < 0) for (int i = 0; i < -k; i++) s *= 0.5;
    return s;
}
static double my_log(double x) {
    // Reduce x = m * 2^k with m in [sqrt(0.5), sqrt(2)]
    const double LN2 = 0.693147180559945309417232121458;
    int k = 0;
    while (x > 1.4142135623730951) { x *= 0.5; k++; }
    while (x < 0.7071067811865476) { x *= 2.0; k--; }
    double u = (x - 1.0) / (x + 1.0), u2 = u * u, p = u, s = 0.0;
    for (int i = 1; i <= 19; i += 2) { s += p / (double)i; p *= u2; }
    return 2.0 * s + (double)k * LN2;
}

static void init_luts(void) {
    if (g_luts_ready) return;
    for (int p = 0; p < 4096; p++) {
        double pf = (p + 0.5) / 4096.0;
        double lg = my_log(pf / (1.0 - pf)) * 256.0;
        if (lg > 2047.0) lg = 2047.0; if (lg < -2047.0) lg = -2047.0;
        STRETCH[p] = (int16_t)(lg >= 0 ? (lg + 0.5) : (lg - 0.5));
    }
    for (int i = 0; i < 4096; i++) {
        double x = (i - 2048) / 256.0;
        int v = (int)(4096.0 / (1.0 + my_exp(-x)) + 0.5);
        if (v < 1) v = 1; if (v > 4095) v = 4095;
        SQUASH[i] = (uint16_t)v;
    }
    for (int c = 0; c <= 64; c++) DT_RATE[c] = (uint16_t)(65536u / (uint32_t)(c + 2));
    g_luts_ready = 1;
}
static inline uint32_t squash(int x) { return (x < -2047) ? 1 : ((x > 2047) ? 4095 : SQUASH[x + 2048]); }

// ---- 32-bit Carry-Propagating Range Coder ----
#define RC_TOP (1u << 24)
typedef struct { uint8_t *buf; size_t pos; uint64_t low; uint32_t range, cache_sz; uint8_t cache; int started; } RangeEnc;
typedef struct { const uint8_t *buf; size_t pos, len; uint32_t range, code; } RangeDec;

#ifndef UHEX_WASM
static inline void rc_enc_init(RangeEnc *e, uint8_t *buf) {
    e->buf = buf; e->pos = 0; e->low = 0; e->range = 0xFFFFFFFFu; e->cache_sz = 1; e->cache = 0; e->started = 0;
}
static inline void rc_enc_shift(RangeEnc *e) {
    if ((uint32_t)e->low < 0xFF000000u || (e->low >> 32) != 0) {
        uint8_t carry = (uint8_t)(e->low >> 32);
        if (e->started) {
            e->buf[e->pos++] = (uint8_t)(e->cache + carry);
            while (--e->cache_sz > 0) e->buf[e->pos++] = (uint8_t)(0xFFu + carry);
        } else {
            e->started = 1;
            while (--e->cache_sz > 0) e->buf[e->pos++] = (uint8_t)(0xFFu + carry);
        }
        e->cache = (uint8_t)((e->low >> 24) & 0xFFu); e->cache_sz = 1;
    } else e->cache_sz++;
    e->low = (e->low & 0x00FFFFFFu) << 8;
}
static inline void rc_enc_bit_p(RangeEnc *e, uint32_t p12, int bit) {
    uint32_t bound = (e->range >> 12) * (4096u - p12);
    if (bit == 0) e->range = bound;
    else { e->low += bound; e->range -= bound; }
    while (e->range < RC_TOP) { e->range <<= 8; rc_enc_shift(e); }
}
static inline void rc_enc_uniform(RangeEnc *e, uint32_t val, uint32_t n) {
    uint32_t step = e->range / n;
    e->low += (uint64_t)val * step;
    e->range = (val + 1u == n) ? (e->range - val * step) : step;
    while (e->range < RC_TOP) { e->range <<= 8; rc_enc_shift(e); }
}
static inline size_t rc_enc_finish(RangeEnc *e) { for (int i = 0; i < 5; i++) rc_enc_shift(e); return e->pos; }
#else
static inline void rc_enc_bit_p(RangeEnc *e, uint32_t p12, int bit) { (void)e; (void)p12; (void)bit; }
static inline void rc_enc_uniform(RangeEnc *e, uint32_t val, uint32_t n) { (void)e; (void)val; (void)n; }
#endif

static inline void rc_dec_init(RangeDec *d, const uint8_t *buf, size_t len) {
    d->buf = buf; d->pos = 0; d->len = len; d->range = 0xFFFFFFFFu; d->code = 0;
    for (int i = 0; i < 4; i++) d->code = (d->code << 8) | (d->pos < d->len ? d->buf[d->pos++] : 0);
}
static inline int rc_dec_bit_p(RangeDec *d, uint32_t p12) {
    uint32_t bound = (d->range >> 12) * (4096u - p12);
    int bit;
    if (d->code < bound) { bit = 0; d->range = bound; }
    else { bit = 1; d->code -= bound; d->range -= bound; }
    while (d->range < RC_TOP) {
        d->code = (d->code << 8) | (d->pos < d->len ? d->buf[d->pos++] : 0);
        d->range <<= 8;
    }
    return bit;
}
static inline uint32_t rc_dec_uniform(RangeDec *d, uint32_t n) {
    uint32_t step = d->range / n;
    uint32_t val = d->code / step;
    if (val >= n) val = n - 1u;
    d->code -= val * step;
    d->range = (val + 1u == n) ? (d->range - val * step) : step;
    while (d->range < RC_TOP) {
        d->code = (d->code << 8) | (d->pos < d->len ? d->buf[d->pos++] : 0);
        d->range <<= 8;
    }
    return val;
}

static inline uint32_t c32_init(void) { return (1u << 21); }
static inline uint32_t c32_p12(uint32_t c) { uint32_t p = c >> 20; return p < 1 ? 1 : (p > 4095 ? 4095 : p); }
static inline void c32_upd(uint32_t *cell, int bit, uint32_t max_cnt) {
    uint32_t c = *cell, cnt = c & 1023u;
    int32_t p22 = (int32_t)(c >> 10), target = bit ? 4194303 : 0;
    p22 += (int32_t)(((int64_t)(target - p22) * DT_RATE[cnt > 64 ? 64 : cnt]) >> 16);
    if (cnt < max_cnt) cnt++;
    *cell = ((uint32_t)p22 << 10) | cnt;
}
static inline int code_bit32(int enc, RangeEnc *re, RangeDec *rd, uint32_t *cell, int bit, uint32_t max_cnt) {
    uint32_t p = c32_p12(*cell);
    if (enc) rc_enc_bit_p(re, p, bit); else bit = rc_dec_bit_p(rd, p);
    c32_upd(cell, bit, max_cnt);
    return bit;
}
static inline int code_btree(int enc, RangeEnc *re, RangeDec *rd, uint32_t *cells, int nbits, int val, uint32_t max_cnt) {
    int ctx = 1, res = 0;
    for (int b = nbits - 1; b >= 0; b--) {
        int bit = enc ? ((val >> b) & 1) : 0;
        bit = code_bit32(enc, re, rd, &cells[ctx], bit, max_cnt);
        res = (res << 1) | bit;
        ctx = (ctx << 1) | bit;
    }
    return res;
}

static const uint8_t HEX_DIG[16][5] = {
    {0x6,0x9,0x9,0x9,0x6},{0x2,0x6,0x2,0x2,0x7},{0xf,0x1,0xf,0x8,0xf},{0xe,0x1,0x7,0x1,0xe},
    {0x9,0x9,0xf,0x1,0x1},{0xf,0x8,0xf,0x1,0xf},{0x6,0x8,0xe,0x9,0x6},{0xf,0x1,0x2,0x4,0x4},
    {0x6,0x9,0x6,0x9,0x6},{0x6,0x9,0x7,0x1,0x6},{0xf,0x9,0xf,0x9,0x9},{0xe,0x9,0xe,0x9,0xe},
    {0x7,0x8,0x8,0x8,0x7},{0xe,0x9,0x9,0x9,0xe},{0xf,0x8,0xe,0x8,0xf},{0xf,0x8,0xe,0x8,0x8},
};
static void gen_proc_glyph(uint8_t *out, int w, uint32_t cp, int kind) {
    if (kind == 1) { MEMSET(out, 0, (w == 16) ? 32 : 16); return; }
    uint16_t r[16];
    if (kind == 2) {
        MEMSET(r, 0, sizeof(r)); r[1]=r[7]=r[8]=r[14]=0xFFFF;
        for (int dy=0;dy<5;dy++) {
            r[2+dy]=(uint16_t)(0xFFFFu^((HEX_DIG[(cp>>20)&15][dy]<<11)|(HEX_DIG[(cp>>16)&15][dy]<<6)|(HEX_DIG[(cp>>12)&15][dy]<<1)));
            r[9+dy]=(uint16_t)(0xFFFFu^((HEX_DIG[(cp>>8)&15][dy]<<11)|(HEX_DIG[(cp>>4)&15][dy]<<6)|(HEX_DIG[cp&15][dy]<<1)));
        }
    } else if (kind == 3) {
        MEMSET(r, 0, sizeof(r)); r[1]=r[7]=r[8]=r[14]=0x7FFE;
        for (int dy=0;dy<5;dy++) {
            r[2+dy]=(uint16_t)(0x7FFEu^((HEX_DIG[(cp>>12)&15][dy]<<9)|(HEX_DIG[(cp>>8)&15][dy]<<3)));
            r[9+dy]=(uint16_t)(0x7FFEu^((HEX_DIG[(cp>>4)&15][dy]<<9)|(HEX_DIG[cp&15][dy]<<3)));
        }
    } else {
        for (int y=0;y<16;y++) r[y]=0xFFFF;
        for (int dy=0;dy<5;dy++) {
            r[2+dy]=(uint16_t)(0xFFFFu^((HEX_DIG[(cp>>12)&15][dy]<<9)|(HEX_DIG[(cp>>8)&15][dy]<<3)));
            r[9+dy]=(uint16_t)(0xFFFFu^((HEX_DIG[(cp>>4)&15][dy]<<9)|(HEX_DIG[cp&15][dy]<<3)));
        }
    }
    for (int y=0;y<16;y++) { out[y*2]=(uint8_t)(r[y]>>8); out[y*2+1]=(uint8_t)(r[y]&255); }
}
#ifndef UHEX_WASM
static int detect_proc_kind(const uint8_t *g, int w, uint32_t cp) {
    int nb = (w == 16) ? 32 : 16, nz = 0;
    for (int i=0;i<nb;i++) nz |= g[i];
    if (!nz) return 1;
    if (w != 16) return 0;
    uint8_t tmp[32];
    if (cp >= 0x10000) { gen_proc_glyph(tmp, 16, cp, 2); if (memcmp(g, tmp, 32)==0) return 2; }
    else {
        gen_proc_glyph(tmp, 16, cp, 3); if (memcmp(g, tmp, 32)==0) return 3;
        gen_proc_glyph(tmp, 16, cp, 4); if (memcmp(g, tmp, 32)==0) return 4;
    }
    return 0;
}
#endif

static inline void bytes_to_rows(const uint8_t *g, int w, uint16_t r[16]) {
    if (w == 16) for (int y=0;y<16;y++) r[y] = ((uint16_t)g[y*2]<<8) | g[y*2+1];
    else for (int y=0;y<16;y++) r[y] = (uint16_t)g[y] << 8;
}
static inline void rows_to_bytes(const uint16_t r[16], int w, uint8_t *g) {
    if (w == 16) for (int y=0;y<16;y++) { g[y*2]=(uint8_t)(r[y]>>8); g[y*2+1]=(uint8_t)(r[y]&255); }
    else for (int y=0;y<16;y++) g[y]=(uint8_t)(r[y]>>8);
}

#define MAX_POOL 81920
#define DEDUP_BITS 15
#define DEDUP_SIZE (1u << DEDUP_BITS)
#define DEDUP_MASK (DEDUP_SIZE - 1u)
#define MTF_N 64

typedef struct { uint64_t q[4]; } Key256;

static inline uint32_t hash_k256(Key256 k) {
    uint64_t h = k.q[0] ^ (k.q[1]*0x9e3779b97f4a7c15ULL) ^ (k.q[2]*0xbf58476d1ce4e5b9ULL) ^ (k.q[3]*0x94d049bb133111ebULL);
    h ^= h >> 30; h *= 0xbf58476d1ce4e5b9ULL; h ^= h >> 27;
    return (uint32_t)(h & DEDUP_MASK);
}
static inline int eq_k256(Key256 a, Key256 b) {
    return a.q[0]==b.q[0] && a.q[1]==b.q[1] && a.q[2]==b.q[2] && a.q[3]==b.q[3];
}
static inline Key256 make_slice(const uint16_t r[16], int kind) {
    uint16_t tmp[16];
    if (kind == 0) MEMCPY(tmp, r, 32);
    else if (kind == 1) for (int y=0;y<16;y++) tmp[y] = r[y] & 0xFC00u;
    else if (kind == 2) for (int y=0;y<16;y++) tmp[y] = r[y] & 0x03FFu;
    else if (kind == 3) { MEMCPY(tmp, r, 16); MEMSET(tmp+8, 0, 16); }
    else { MEMSET(tmp, 0, 16); MEMCPY(tmp+8, r+8, 16); }
    Key256 k; MEMCPY(k.q, tmp, 32);
    return k;
}

typedef struct {
#ifdef UHEX_WASM
    uint32_t *item_gid;
    const uint16_t (*rows_base)[16];
    uint8_t *hot_bits;
    int kind;
#else
    Key256 *items;
    int32_t *hot_pos;
    int32_t *lsh_head[8];
    int32_t *lsh_next[8];
    int has_lsh;
#endif
    uint32_t cnt;
    int32_t *ht_next;
    int32_t *ht_head;
    int32_t *hot_ids;
    uint32_t hot_cnt;
    int32_t mtf[MTF_N];
    int mtf_len;
    uint32_t m_is_mtf[8];
    uint32_t m_is_mtf0[8];
    uint32_t m_mtf_tree[64];
    uint32_t m_is_hot[8];
    uint32_t m_hot_msb[18];
    uint32_t m_cold_msb[18];
} SlicePool;

static inline Key256 pool_get(const SlicePool *p, int32_t id) {
#ifdef UHEX_WASM
    return make_slice(p->rows_base[p->item_gid[id]], p->kind);
#else
    return p->items[id];
#endif
}
static inline int32_t pool_hot_pos(const SlicePool *p, int32_t id) {
#ifdef UHEX_WASM
    (void)p; (void)id; return -1;
#else
    return p->hot_pos[id];
#endif
}

#ifndef UHEX_WASM
static inline int ham_k256(Key256 a, Key256 b) {
    return __builtin_popcountll(a.q[0]^b.q[0]) + __builtin_popcountll(a.q[1]^b.q[1])
         + __builtin_popcountll(a.q[2]^b.q[2]) + __builtin_popcountll(a.q[3]^b.q[3]);
}
static inline uint32_t lsh8_key(Key256 k, int band) {
    uint32_t x = (uint32_t)((k.q[band >> 1] >> ((band & 1) * 32)) & 0xFFFFFFFFu);
    x ^= x >> 16; x *= 0x85ebca6bu; x ^= x >> 13;
    return x & 65535u;
}
#endif

static void pool_init(SlicePool *p, int with_lsh, uint32_t cap, int kind, const uint16_t (*rows_base)[16]) {
    p->cnt = 0;
    p->ht_head = (int32_t *)ALLOC(DEDUP_SIZE * sizeof(int32_t));
    p->ht_next = (int32_t *)ALLOC(cap * sizeof(int32_t));
    MEMSET(p->ht_head, -1, DEDUP_SIZE * sizeof(int32_t));
    p->hot_ids = (int32_t *)ALLOC(cap * sizeof(int32_t));
    p->hot_cnt = 0; p->mtf_len = 0;
    for (int i=0;i<8;i++) { p->m_is_mtf[i]=c32_init(); p->m_is_mtf0[i]=c32_init(); p->m_is_hot[i]=c32_init(); }
    for (int i=0;i<64;i++) p->m_mtf_tree[i]=c32_init();
    for (int i=0;i<18;i++) { p->m_hot_msb[i]=c32_init(); p->m_cold_msb[i]=c32_init(); }
#ifdef UHEX_WASM
    (void)with_lsh;
    p->item_gid = (uint32_t *)ALLOC(cap * sizeof(uint32_t));
    p->rows_base = rows_base;
    p->kind = kind;
    size_t hbytes = (cap + 7u) >> 3;
    p->hot_bits = (uint8_t *)ALLOC(hbytes);
    MEMSET(p->hot_bits, 0, hbytes);
#else
    (void)kind; (void)rows_base;
    p->items = (Key256 *)ALLOC((size_t)cap * sizeof(Key256));
    p->hot_pos = (int32_t *)ALLOC(cap * sizeof(int32_t));
    MEMSET(p->hot_pos, -1, cap * sizeof(int32_t));
    p->has_lsh = with_lsh;
    for (int b=0;b<8;b++) {
        if (with_lsh) {
            p->lsh_head[b] = (int32_t *)ALLOC(65536 * sizeof(int32_t));
            p->lsh_next[b] = (int32_t *)ALLOC(cap * sizeof(int32_t));
            MEMSET(p->lsh_head[b], -1, 65536 * sizeof(int32_t));
        } else { p->lsh_head[b]=NULL; p->lsh_next[b]=NULL; }
    }
#endif
}
static void pool_free(SlicePool *p) {
    FREE(p->ht_head); FREE(p->ht_next); FREE(p->hot_ids);
#ifdef UHEX_WASM
    FREE(p->item_gid); FREE(p->hot_bits);
#else
    FREE(p->items); FREE(p->hot_pos);
    for (int b=0;b<8;b++) { FREE(p->lsh_head[b]); FREE(p->lsh_next[b]); }
#endif
}
static void pool_insert(SlicePool *p, Key256 k, uint32_t gid, uint32_t cap) {
    if (p->cnt >= cap) return;
    if (!(k.q[0]|k.q[1]|k.q[2]|k.q[3])) return;
    uint32_t h = hash_k256(k);
    for (int32_t id = p->ht_head[h]; id >= 0; id = p->ht_next[id])
        if (eq_k256(pool_get(p, id), k)) return;
    int32_t id = (int32_t)p->cnt++;
#ifdef UHEX_WASM
    p->item_gid[id] = gid;
#else
    (void)gid;
    p->items[id] = k;
#endif
    p->ht_next[id] = p->ht_head[h]; p->ht_head[h] = id;
#ifndef UHEX_WASM
    if (p->has_lsh) {
        for (int b=0;b<8;b++) {
            uint32_t chunk = (uint32_t)((k.q[b >> 1] >> ((b & 1) * 32)) & 0xFFFFFFFFu);
            if (chunk == 0) { p->lsh_next[b][id] = -1; continue; }
            uint32_t bk = lsh8_key(k, b);
            p->lsh_next[b][id] = p->lsh_head[b][bk];
            p->lsh_head[b][bk] = id;
        }
    }
#endif
}
static void pool_touch(SlicePool *p, int32_t id) {
#ifdef UHEX_WASM
    uint32_t u = (uint32_t)id;
    if (!(p->hot_bits[u >> 3] & (1u << (u & 7u)))) {
        p->hot_bits[u >> 3] |= (uint8_t)(1u << (u & 7u));
        p->hot_ids[p->hot_cnt++] = id;
    }
#else
    if (p->hot_pos[id] < 0) {
        p->hot_pos[id] = (int32_t)p->hot_cnt;
        p->hot_ids[p->hot_cnt++] = id;
    }
#endif
    int pos = -1;
    for (int i=0;i<p->mtf_len;i++) if (p->mtf[i] == id) { pos = i; break; }
    if (pos == 0) return;
    int lim = (pos >= 0) ? pos : (p->mtf_len < MTF_N ? p->mtf_len++ : MTF_N - 1);
    for (int i=lim; i>0; i--) p->mtf[i] = p->mtf[i-1];
    p->mtf[0] = id;
}

#ifndef UHEX_WASM
static double my_log2(double x) { return my_log(x) * 1.4426950408889634; }
static int32_t pool_find_exact(const SlicePool *p, Key256 k) {
    uint32_t h = hash_k256(k);
    for (int32_t id = p->ht_head[h]; id >= 0; id = p->ht_next[id])
        if (eq_k256(p->items[id], k)) return id;
    return -1;
}
static double pool_id_bits(const SlicePool *p, int32_t id) {
    for (int i=0;i<p->mtf_len;i++) {
        if (p->mtf[i] == id) return (i == 0) ? 1.4 : (2.6 + my_log2((double)(i + 1)) * 1.05);
    }
    int32_t hp = p->hot_pos[id];
    if (hp >= 0 && p->hot_cnt > 1) {
        uint32_t d = (p->hot_cnt - 1u) - (uint32_t)hp;
        return 3.0 + (d < 2 ? 2.0 : (my_log2((double)(d + 1)) + 2.2));
    }
    uint32_t dist = (p->cnt - 1u) - (uint32_t)id;
    return 3.2 + (dist < 2 ? 2.0 : (my_log2((double)(dist + 1)) + 2.2));
}
static int32_t pool_search_nn(const SlicePool *p, Key256 q, int *out_ham, double *out_id_bits) {
    if (p->cnt == 0) { *out_ham = 256; *out_id_bits = 999.0; return -1; }
    int32_t ex = pool_find_exact(p, q);
    if (ex >= 0) { *out_ham = 0; *out_id_bits = pool_id_bits(p, ex); return ex; }
    int32_t best_id = -1; int best_h = 999; double best_sc = 1e9;
    #define TRY_C(CID) do { \
        int32_t _id = (CID); \
        int _h = ham_k256(q, p->items[_id]); \
        double _sc = _h * 1.75 + pool_id_bits(p, _id); \
        if (_sc < best_sc) { best_sc = _sc; best_h = _h; best_id = _id; } \
    } while(0)
    for (int i=0; i<p->mtf_len; i++) TRY_C(p->mtf[i]);
    int rec = (p->cnt > 64) ? 64 : (int)p->cnt;
    for (int i=1; i<=rec; i++) TRY_C((int32_t)p->cnt - i);
    if (p->has_lsh) {
        for (int b=0; b<8; b++) {
            uint32_t chunk = (uint32_t)((q.q[b >> 1] >> ((b & 1) * 32)) & 0xFFFFFFFFu);
            if (chunk == 0) continue;
            uint32_t bk = lsh8_key(q, b);
            int steps = 0;
            for (int32_t id = p->lsh_head[b][bk]; id >= 0 && steps < 48; id = p->lsh_next[b][id], steps++)
                TRY_C(id);
        }
    }
    #undef TRY_C
    if (best_id < 0) { *out_ham = 256; *out_id_bits = 999.0; return -1; }
    *out_ham = best_h; *out_id_bits = pool_id_bits(p, best_id);
    return best_id;
}
#endif

static uint32_t code_recency_dist(int enc, RangeEnc *re, RangeDec *rd, uint32_t *m_msb, uint32_t d, uint32_t max_d) {
    if (max_d == 0) return 0;
    int max_k = 32 - __builtin_clz(max_d);
    int k = enc ? ((d == 0) ? 0 : (32 - __builtin_clz(d))) : 0;
    int dec_k = 0;
    for (int i = max_k; i >= 1; i--) {
        if (code_bit32(enc, re, rd, &m_msb[i], (k == i), 32)) { dec_k = i; break; }
    }
    if (dec_k == 0) return 0;
    uint32_t base = 1u << (dec_k - 1);
    uint32_t rem_max = (base * 2u - 1u > max_d) ? (max_d - base) : (base - 1u);
    if (rem_max == 0) return base;
    uint32_t rem = enc ? (d - base) : 0;
    if (enc) rc_enc_uniform(re, rem, rem_max + 1u);
    else rem = rc_dec_uniform(rd, rem_max + 1u);
    return base + rem;
}

static int32_t code_pool_id(SlicePool *p, int enc, RangeEnc *re, RangeDec *rd, int32_t id, int ctx_b) {
    if (p->cnt <= 1) { if (p->cnt == 1) pool_touch(p, 0); return 0; }
    int mtf_pos = -1;
    if (enc) for (int i=0;i<p->mtf_len;i++) if (p->mtf[i] == id) { mtf_pos = i; break; }
    int is_mtf = (p->mtf_len > 0) ? code_bit32(enc, re, rd, &p->m_is_mtf[ctx_b & 7], (mtf_pos >= 0), 32) : 0;
    if (is_mtf) {
        int pos = 0;
        if (p->mtf_len > 1) {
            int is0 = code_bit32(enc, re, rd, &p->m_is_mtf0[ctx_b & 7], (mtf_pos == 0), 32);
            if (!is0) {
                int rem = p->mtf_len - 1;
                if (rem == 1) pos = 1;
                else {
                    int nb = 32 - __builtin_clz((uint32_t)(rem - 1));
                    int v = code_btree(enc, re, rd, p->m_mtf_tree, nb, mtf_pos - 1, 32);
                    if (v >= rem) v = rem - 1;
                    pos = v + 1;
                }
            }
        }
        id = p->mtf[pos]; pool_touch(p, id); return id;
    }
    int is_hot = (p->hot_cnt > 0) ? code_bit32(enc, re, rd, &p->m_is_hot[ctx_b & 7], enc ? (pool_hot_pos(p, id) >= 0) : 0, 32) : 0;
    if (is_hot) {
        uint32_t max_d = p->hot_cnt - 1u;
        uint32_t d = enc ? (max_d - (uint32_t)pool_hot_pos(p, id)) : 0;
        d = code_recency_dist(enc, re, rd, p->m_hot_msb, d, max_d);
        id = p->hot_ids[max_d - d];
    } else {
        uint32_t max_d = p->cnt - 1u;
        uint32_t d = enc ? (max_d - (uint32_t)id) : 0;
        d = code_recency_dist(enc, re, rd, p->m_cold_msb, d, max_d);
        id = (int32_t)(max_d - d);
    }
    pool_touch(p, id);
    return id;
}

#define CM_BITS 15
#define CM_SIZE (1u << CM_BITS)
#define CM_MASK (CM_SIZE - 1u)
typedef struct { int32_t slot[2]; } B2;
static inline uint32_t cm_mix(uint32_t x) { x^=x>>16; x*=0x85ebca6bu; x^=x>>13; return x & CM_MASK; }
static inline void b2_push(B2 *b, int32_t v) { if (b->slot[0] == v) return; b->slot[1] = b->slot[0]; b->slot[0] = v; }

#define NM 9
#define MIX_CTXS 512
#define APM1_CTXS 128
#define APM2_CTXS 128
#define APM_BINS 33

typedef struct {
    uint32_t *m0, *m1, *m2, *m3, *m4, *m5, *m6, *m_cmf, *m_cmr;
    uint32_t m_proc[128], m_mode[64], m_exact[64], m_hex[64], m_shift[16], m_has_half[16], m_hmode[16];
    SlicePool p_full, p_l6, p_r10, p_t8, p_b8;
    uint16_t (*rows_base)[16];
    uint32_t *cm_gid;
    uint32_t cm_cnt;
    B2 *cm_f2, *cm_r10;
    int32_t mw[MIX_CTXS][NM];
    uint16_t apm1[APM1_CTXS][APM_BINS];
    uint16_t apm2[APM2_CTXS][APM_BINS];
} Uhex8;

static uint32_t *alloc_c32(size_t n) {
    uint32_t *p = (uint32_t *)ALLOC(n * 4); uint32_t v = c32_init();
    for (size_t i=0;i<n;i++) p[i]=v;
    return p;
}

static void u8_init(Uhex8 *c, int is_enc, uint16_t (*rows_base)[16]) {
    c->rows_base = rows_base;
    init_luts();
    c->m0 = alloc_c32(65536); c->m1 = alloc_c32(65536); c->m2 = alloc_c32(65536);
    c->m3 = alloc_c32(32768); c->m4 = alloc_c32(16384); c->m5 = alloc_c32(32768);
    c->m6 = alloc_c32(32768); c->m_cmf = alloc_c32(1024); c->m_cmr = alloc_c32(1024);
    for (int i=0;i<128;i++) c->m_proc[i]=c32_init();
    for (int i=0;i<64;i++) { c->m_mode[i]=c32_init(); c->m_exact[i]=c32_init(); c->m_hex[i]=c32_init(); }
    for (int i=0;i<16;i++) { c->m_shift[i]=c32_init(); c->m_has_half[i]=c32_init(); c->m_hmode[i]=c32_init(); }
    pool_init(&c->p_full, is_enc, 76000, 0, rows_base);
    pool_init(&c->p_l6,   is_enc, 42000, 1, rows_base);
    pool_init(&c->p_r10,  is_enc, 60000, 2, rows_base);
    pool_init(&c->p_t8,   is_enc, 58000, 3, rows_base);
    pool_init(&c->p_b8,   is_enc, 58000, 4, rows_base);

    c->cm_gid = (uint32_t *)ALLOC((size_t)76000 * sizeof(uint32_t));
    c->cm_cnt = 0;
    c->cm_f2  = (B2 *)ALLOC(CM_SIZE * sizeof(B2)); MEMSET(c->cm_f2,  -1, CM_SIZE * sizeof(B2));
    c->cm_r10 = (B2 *)ALLOC(CM_SIZE * sizeof(B2)); MEMSET(c->cm_r10, -1, CM_SIZE * sizeof(B2));

    for (int mc=0;mc<MIX_CTXS;mc++) {
        c->mw[mc][0]=380; c->mw[mc][1]=320; c->mw[mc][2]=550; c->mw[mc][3]=240; c->mw[mc][4]=200;
        c->mw[mc][5]=450; c->mw[mc][6]=350; c->mw[mc][7]=400; c->mw[mc][8]=400;
    }
    for (int ac=0;ac<APM1_CTXS;ac++) for (int b=0;b<APM_BINS;b++) c->apm1[ac][b]=(uint16_t)(squash((b-16)*128)<<4);
    for (int ac=0;ac<APM2_CTXS;ac++) for (int b=0;b<APM_BINS;b++) c->apm2[ac][b]=(uint16_t)(squash((b-16)*128)<<4);
}
static void u8_free(Uhex8 *c) {
    FREE(c->m0); FREE(c->m1); FREE(c->m2); FREE(c->m3); FREE(c->m4); FREE(c->m5);
    FREE(c->m6); FREE(c->m_cmf); FREE(c->m_cmr);
    pool_free(&c->p_full); pool_free(&c->p_l6); pool_free(&c->p_r10); pool_free(&c->p_t8); pool_free(&c->p_b8);
    FREE(c->cm_gid); FREE(c->cm_f2); FREE(c->cm_r10);
}
static void cm_record(Uhex8 *c, const uint16_t r[16], uint32_t cur_gid, int w) {
    if (w != 16 || c->cm_cnt >= 76000) return;
    int32_t gid = (int32_t)c->cm_cnt++;
    c->cm_gid[gid] = cur_gid;
    for (int y=2; y<16; y++) {
        int32_t ent = (gid << 4) | y;
        uint32_t r1 = r[y-1], r2 = r[y-2];
        if (r1 | r2) b2_push(&c->cm_f2[cm_mix((r1<<16)|r2)], ent);
        if (y >= 3) {
            uint32_t q1=r1&1023u, q2=r2&1023u, q3=r[y-3]&1023u;
            if (q1|q2|q3) b2_push(&c->cm_r10[cm_mix((q1<<20)|(q2<<10)|q3)], ent);
        }
    }
}

static inline int block_id(uint32_t cp, int is_jp) {
    if (is_jp) return 5;
    if (cp <= 0x2FFF) return 0;
    if (cp >= 0xAC00 && cp <= 0xD7AF) return 2;
    if (cp >= 0x10000 && cp <= 0x1FFFF) return 3;
    if ((cp >= 0x3000 && cp <= 0x9FFF) || cp >= 0x20000) return 1;
    return 4;
}
static inline uint32_t apm_eval(uint16_t tbl[][APM_BINS], int ac, int logit, int *bo, int *fo) {
    int x = logit + 2048; if (x < 0) x = 0; if (x > 4095) x = 4095;
    int b = x >> 7, frac = x & 127; *bo = b; *fo = frac;
    uint32_t p = ((uint32_t)tbl[ac][b] * (128u - (uint32_t)frac) + (uint32_t)tbl[ac][b+1] * (uint32_t)frac + 64u) >> 11;
    return p < 1 ? 1 : (p > 4095 ? 4095 : p);
}
static inline void apm_upd(uint16_t tbl[][APM_BINS], int ac, int b, int frac, int bit) {
    int target = bit ? 65535 : 0;
    int p0 = tbl[ac][b], p1 = tbl[ac][b + 1];
    p0 += ((target - p0) * (128 - frac)) >> 12; p1 += ((target - p1) * frac) >> 12;
    tbl[ac][b] = (uint16_t)p0; tbl[ac][b + 1] = (uint16_t)p1;
}
static void shift_rows(const uint16_t src[16], int dx, int dy, uint16_t dst[16]) {
    for (int y=0; y<16; y++) {
        int sy = y + dy; uint16_t v = (sy >= 0 && sy < 16) ? src[sy] : 0;
        dst[y] = (dx == 0) ? v : ((dx < 0) ? (uint16_t)(v << 1) : (uint16_t)(v >> 1));
    }
}

#ifndef UHEX_WASM
static double est_noref_bits(const uint16_t cur[16]) {
    int trans = 0; uint16_t prev = 0;
    for (int y=0; y<16; y++) { uint16_t r = cur[y]; trans += __builtin_popcount((r^(r>>1))|(r^prev)); prev = r; }
    return 6.0 + trans * 0.56;
}
static double est_ref_bits(const uint16_t cur[16], const uint16_t ref[16], double noref) {
    int ham = 0, novel = 0; uint16_t prev_d = 0;
    for (int y=0; y<16; y++) {
        uint16_t d = cur[y] ^ ref[y];
        ham += __builtin_popcount(d);
        novel += __builtin_popcount(d & ~(d >> 1) & ~prev_d);
        prev_d = d;
    }
    if (ham == 0) return 0.4;
    double est = 1.8 + ham * 0.80 + novel * 1.40;
    return (est < noref) ? est : noref;
}
static size_t g_exact_cnt = 0, g_half_skip_cnt = 0;
#endif

static void code_glyph_v8(
    Uhex8 *c, int enc, RangeEnc *re, RangeDec *rd,
    uint8_t *g, int w, uint32_t cp,
    const uint16_t *prev_r, const uint16_t *sec_r, const uint16_t *h588_r,
    int is_jp, int *prev_proc, uint32_t cur_gid
) {
    int bid = block_id(cp, is_jp);
    if (!is_jp) {
        int pctx = ((*prev_proc & 3) << 4) | (bid << 1) | ((cp >= 0x10000) ? 1 : 0);
        int kind = 0;
#ifndef UHEX_WASM
        if (enc) kind = detect_proc_kind(g, w, cp);
#endif
        int is_p = code_bit32(enc, re, rd, &c->m_proc[pctx], kind != 0, 24);
        *prev_proc = ((*prev_proc << 1) | is_p) & 3;
        if (is_p) {
            int zctx = 64 + (w == 16 ? 1 : 0) + ((cp >= 0x10000) ? 2 : 0);
            int is_z = code_bit32(enc, re, rd, &c->m_proc[zctx], kind == 1, 32);
            if (is_z) { if (!enc) gen_proc_glyph(g, w, cp, 1); bytes_to_rows(g, w, c->rows_base[cur_gid]); return; }
            if (cp >= 0x10000) { if (!enc) gen_proc_glyph(g, 16, cp, 2); bytes_to_rows(g, 16, c->rows_base[cur_gid]); return; }
            int is_ff = code_bit32(enc, re, rd, &c->m_proc[72], kind == 4, 32);
            if (!enc) gen_proc_glyph(g, 16, cp, is_ff ? 4 : 3);
            bytes_to_rows(g, 16, c->rows_base[cur_gid]);
            return;
        }
    }

    uint16_t cur[16] = {0}, ref[16] = {0};
    if (enc) bytes_to_rows(g, w, cur);
    int has_ref = 0, mode = 0;
    int32_t id_f = -1, id_l = -1, id_r = -1, id_t = -1, id_b = -1;
    int jp_sh = 4, h_pick = 0;
    int allow_pool = (bid != 2);

    if (bid == 2) {
        uint16_t cand[4][16]; MEMSET(cand, 0, sizeof(cand));
        if (prev_r) MEMCPY(cand[0], prev_r, 32);
        if (sec_r)  MEMCPY(cand[1], sec_r, 32);
        if (h588_r) MEMCPY(cand[2], h588_r, 32);
        for (int y=0;y<9;y++)  cand[3][y] = prev_r ? prev_r[y] : 0;
        for (int y=9;y<16;y++) cand[3][y] = sec_r  ? sec_r[y]  : 0;
#ifndef UHEX_WASM
        if (enc) {
            double nr = est_noref_bits(cur), bc = 1e9;
            for (int k=0;k<4;k++) { double sc = est_ref_bits(cur, cand[k], nr); if (sc < bc) { bc = sc; h_pick = k; } }
        }
#endif
        h_pick = code_btree(enc, re, rd, c->m_hmode, 2, h_pick, 32);
        MEMCPY(ref, cand[h_pick], 32);
        has_ref = 1; mode = 0;
    } else {
#ifndef UHEX_WASM
        if (enc) {
            double rd_bias = is_jp ? 1.15 : 0.85;
            double nr = est_noref_bits(cur);
            double best_cost = nr + 0.5;
            if (is_jp && sec_r) {
                int bs = 4; double bc = 1e9;
                for (int s=0; s<9; s++) {
                    uint16_t tmp[16]; shift_rows(sec_r, (s%3)-1, (s/3)-1, tmp);
                    double sc = est_ref_bits(cur, tmp, nr) + (s == 4 ? 0.3 : 3.5);
                    if (sc < bc) { bc = sc; bs = s; }
                }
                jp_sh = bs; best_cost = bc + 0.5; mode = 0;
            } else if (prev_r) {
                best_cost = est_ref_bits(cur, prev_r, nr) + 0.5; mode = 0;
            }
            if (c->p_full.cnt > 0) {
                int hf; double bf;
                int32_t cf = pool_search_nn(&c->p_full, make_slice(cur, 0), &hf, &bf);
                if (cf >= 0) {
                    uint16_t rf[16]; MEMCPY(rf, c->p_full.items[cf].q, 32);
                    double cost = 1.9 + bf * rd_bias + est_ref_bits(cur, rf, nr);
                    if (cost < best_cost) { best_cost = cost; mode = 1; id_f = cf; }
                }
            }
            const uint16_t *fb = (is_jp && sec_r) ? sec_r : prev_r;
            if (w == 16 && c->p_l6.cnt > 0 && c->p_r10.cnt > 0) {
                int hl, hr; double bl, br;
                int32_t cl = pool_search_nn(&c->p_l6,  make_slice(cur, 1), &hl, &bl);
                int32_t cr = pool_search_nn(&c->p_r10, make_slice(cur, 2), &hr, &br);
                uint16_t rl[16]={0}, rr[16]={0}, r_comb[16];
                if (cl >= 0) MEMCPY(rl, c->p_l6.items[cl].q, 32);
                if (cr >= 0) MEMCPY(rr, c->p_r10.items[cr].q, 32);
                for (int ul=0; ul<=1; ul++) {
                    if (ul && cl < 0) continue;
                    for (int ur=0; ur<=1; ur++) {
                        if (!ul && !ur) continue;
                        if (ur && cr < 0) continue;
                        for (int y=0;y<16;y++)
                            r_comb[y] = (ul ? rl[y] : (fb ? (fb[y]&0xFC00u) : 0)) | (ur ? rr[y] : (fb ? (fb[y]&0x03FFu) : 0));
                        // Give bonus for exact-half skips (saves ~4 bits per exact half!)
                        int l_ex = 1, r_ex = 1;
                        for (int y=0;y<16;y++) {
                            if ((cur[y]&0xFC00u) != (r_comb[y]&0xFC00u)) l_ex = 0;
                            if ((cur[y]&0x03FFu) != (r_comb[y]&0x03FFu)) r_ex = 0;
                        }
                        double cost = 3.0 + ((ul ? bl : 0.8) + (ur ? br : 0.8)) * rd_bias + est_ref_bits(cur, r_comb, nr) - (l_ex ? 2.5 : 0.0) - (r_ex ? 2.5 : 0.0);
                        if (cost < best_cost) { best_cost = cost; mode = 2; id_l = ul ? cl : -1; id_r = ur ? cr : -1; }
                    }
                }
            }
            if (w == 16 && c->p_t8.cnt > 0 && c->p_b8.cnt > 0) {
                int ht, hb; double bt, bb;
                int32_t ct = pool_search_nn(&c->p_t8, make_slice(cur, 3), &ht, &bt);
                int32_t cb = pool_search_nn(&c->p_b8, make_slice(cur, 4), &hb, &bb);
                uint16_t rt[16]={0}, rb[16]={0}, r_comb[16];
                if (ct >= 0) MEMCPY(rt, c->p_t8.items[ct].q, 32);
                if (cb >= 0) MEMCPY(rb, c->p_b8.items[cb].q, 32);
                for (int ut=0; ut<=1; ut++) {
                    if (ut && ct < 0) continue;
                    for (int ub=0; ub<=1; ub++) {
                        if (!ut && !ub) continue;
                        if (ub && cb < 0) continue;
                        for (int y=0;y<8;y++)  r_comb[y] = ut ? rt[y] : (fb ? fb[y] : 0);
                        for (int y=8;y<16;y++) r_comb[y] = ub ? rb[y] : (fb ? fb[y] : 0);
                        int t_ex = 1, b_ex = 1;
                        for (int y=0;y<8;y++) if (cur[y] != r_comb[y]) t_ex = 0;
                        for (int y=8;y<16;y++) if (cur[y] != r_comb[y]) b_ex = 0;
                        double cost = 3.3 + ((ut ? bt : 0.8) + (ub ? bb : 0.8)) * rd_bias + est_ref_bits(cur, r_comb, nr) - (t_ex ? 2.5 : 0.0) - (b_ex ? 2.5 : 0.0);
                        if (cost < best_cost) { best_cost = cost; mode = 3; id_t = ut ? ct : -1; id_b = ub ? cb : -1; }
                    }
                }
            }
        }
#endif
        int mbase = bid * 8;
        int not_m0 = (c->p_full.cnt > 0) ? code_bit32(enc, re, rd, &c->m_mode[mbase + 0], mode != 0, 32) : 0;
        const uint16_t *fb = (is_jp && sec_r) ? sec_r : prev_r;
        if (!not_m0) {
            mode = 0;
            if (is_jp && sec_r) {
                int shifted = code_bit32(enc, re, rd, &c->m_shift[0], jp_sh != 4, 32);
                if (shifted) {
                    int sidx = enc ? (jp_sh < 4 ? jp_sh : jp_sh - 1) : 0;
                    if (enc) rc_enc_uniform(re, (uint32_t)sidx, 8); else sidx = (int)rc_dec_uniform(rd, 8);
                    jp_sh = (sidx < 4) ? sidx : (sidx + 1);
                } else jp_sh = 4;
                shift_rows(sec_r, (jp_sh%3)-1, (jp_sh/3)-1, ref); has_ref = 1;
            } else if (prev_r) { MEMCPY(ref, prev_r, 32); has_ref = 1; }
        } else {
            int is_split = (w == 16 && c->p_l6.cnt > 0 && c->p_r10.cnt > 0)
                ? code_bit32(enc, re, rd, &c->m_mode[mbase + 1], mode >= 2, 32) : 0;
            if (!is_split) {
                mode = 1;
                id_f = code_pool_id(&c->p_full, enc, re, rd, id_f, bid);
                Key256 _kf = pool_get(&c->p_full, id_f); MEMCPY(ref, _kf.q, 32); has_ref = 1;
            } else {
                int is_tb = code_bit32(enc, re, rd, &c->m_mode[mbase + 2], mode == 3, 32);
                if (!is_tb) {
                    mode = 2;
                    int ul = code_bit32(enc, re, rd, &c->m_has_half[0], id_l >= 0, 32);
                    int ur = ul ? code_bit32(enc, re, rd, &c->m_has_half[1], id_r >= 0, 32) : 1;
                    uint16_t rl[16]={0}, rr[16]={0};
                    if (ul) { id_l = code_pool_id(&c->p_l6, enc, re, rd, id_l, bid); Key256 _kl = pool_get(&c->p_l6, id_l); MEMCPY(rl, _kl.q, 32); }
                    if (ur) { id_r = code_pool_id(&c->p_r10, enc, re, rd, id_r, bid); Key256 _kr = pool_get(&c->p_r10, id_r); MEMCPY(rr, _kr.q, 32); }
                    for (int y=0;y<16;y++)
                        ref[y] = (ul ? rl[y] : (fb ? (fb[y]&0xFC00u) : 0)) | (ur ? rr[y] : (fb ? (fb[y]&0x03FFu) : 0));
                    has_ref = 1;
                } else {
                    mode = 3;
                    int ut = code_bit32(enc, re, rd, &c->m_has_half[2], id_t >= 0, 32);
                    int ub = ut ? code_bit32(enc, re, rd, &c->m_has_half[3], id_b >= 0, 32) : 1;
                    uint16_t rt[16]={0}, rb[16]={0};
                    if (ut) { id_t = code_pool_id(&c->p_t8, enc, re, rd, id_t, bid); Key256 _kt = pool_get(&c->p_t8, id_t); MEMCPY(rt, _kt.q, 32); }
                    if (ub) { id_b = code_pool_id(&c->p_b8, enc, re, rd, id_b, bid); Key256 _kb = pool_get(&c->p_b8, id_b); MEMCPY(rb, _kb.q, 32); }
                    for (int y=0;y<8;y++)  ref[y] = ut ? rt[y] : (fb ? fb[y] : 0);
                    for (int y=8;y<16;y++) ref[y] = ub ? rb[y] : (fb ? fb[y] : 0);
                    has_ref = 1;
                }
            }
        }
    }

    // Whole-glyph exact shortcut + half-glyph exact shortcuts!
    int skip_L6 = 0, skip_R10 = 0, skip_T = 0, skip_B = 0, tb_split_y = 8;
    if (has_ref) {
        int ectx = (bid << 2) | mode;
        int is_ex = 0;
        if (enc) {
            is_ex = 1;
            for (int y=0;y<16;y++) if (cur[y] != ref[y]) { is_ex = 0; break; }
        }
        is_ex = code_bit32(enc, re, rd, &c->m_exact[ectx], is_ex, 32);
        if (is_ex) {
#ifndef UHEX_WASM
            if (enc) g_exact_cnt++;
#endif
            MEMCPY(c->rows_base[cur_gid], ref, 32);
            if (!enc) rows_to_bytes(ref, w, g);
            if (allow_pool) {
                pool_insert(&c->p_full, make_slice(ref, 0), cur_gid, 76000);
                if (w == 16) {
                    pool_insert(&c->p_l6, make_slice(ref, 1), cur_gid, 42000); pool_insert(&c->p_r10, make_slice(ref, 2), cur_gid, 60000);
                    pool_insert(&c->p_t8, make_slice(ref, 3), cur_gid, 58000); pool_insert(&c->p_b8, make_slice(ref, 4), cur_gid, 58000);
                    cm_record(c, ref, cur_gid, w);
                }
            }
            return;
        }
        // Half-glyph exact shortcuts (when whole glyph wasn't exact, at most ONE half can be exact!)
        if (mode == 2 && w == 16) {
            int lex = 1, rex = 1;
            if (enc) for (int y=0;y<16;y++) {
                if ((cur[y]&0xFC00u) != (ref[y]&0xFC00u)) lex = 0;
                if ((cur[y]&0x03FFu) != (ref[y]&0x03FFu)) rex = 0;
            }
            skip_L6 = code_bit32(enc, re, rd, &c->m_hex[bid * 8 + 0], lex, 32);
            if (!skip_L6) skip_R10 = code_bit32(enc, re, rd, &c->m_hex[bid * 8 + 1], rex, 32);
#ifndef UHEX_WASM
            if (enc && (skip_L6 || skip_R10)) g_half_skip_cnt++;
#endif
        } else if ((mode == 3 || bid == 2) && w == 16) {
            tb_split_y = (bid == 2) ? 9 : 8;
            int tex = 1, bex = 1;
            if (enc) {
                for (int y=0;y<tb_split_y;y++) if (cur[y] != ref[y]) tex = 0;
                for (int y=tb_split_y;y<16;y++) if (cur[y] != ref[y]) bex = 0;
            }
            skip_T = code_bit32(enc, re, rd, &c->m_hex[bid * 8 + 2], tex, 32);
            if (!skip_T) skip_B = code_bit32(enc, re, rd, &c->m_hex[bid * 8 + 3], bex, 32);
#ifndef UHEX_WASM
            if (enc && (skip_T || skip_B)) g_half_skip_cnt++;
#endif
        }
    }

    const uint16_t *sref = (mode != 0 && !is_jp && bid != 2) ? prev_r : ((bid == 2 && h_pick == 1) ? prev_r : sec_r);
    int has_sref = (sref != NULL);

    uint16_t out_r[16] = {0}, diff_r[16] = {0};
    int vrun[16] = {0};
    int ref_L_eq = 0, ref_R_eq = 0, sref_eq = 0;
    int32_t cf_gid = -1, cr_gid = -1;
    int cf_yoff = 0, cf_len = 0, cf_err = 0, cr_yoff = 0, cr_len = 0, cr_err = 0;
    int use_cm = (w == 16 && bid != 2);

    for (int y = 0; y < 16; y++) {
        // Exact Top/Bottom row skip (instant copy, zero bit-coding!)
        if ((skip_T && y < tb_split_y) || (skip_B && y >= tb_split_y)) {
            out_r[y] = ref[y]; diff_r[y] = 0;
            for (int x=0;x<w;x++) {
                int b = (out_r[y] >> (15 - x)) & 1;
                int bN = (y > 0) ? ((out_r[y-1] >> (15 - x)) & 1) : 0;
                vrun[x] = (y == 0 || b != bN) ? 1 : (vrun[x] + 1);
            }
            continue;
        }
        uint16_t r_p1 = (y >= 1) ? out_r[y-1] : 0;
        uint16_t r_p2 = (y >= 2) ? out_r[y-2] : 0;
        uint16_t r_p3 = (y >= 3) ? out_r[y-3] : 0;
        uint16_t r_p4 = (y >= 4) ? out_r[y-4] : 0;
        uint16_t d_p1 = (y >= 1) ? diff_r[y-1] : 0;
        uint16_t d_p2 = (y >= 2) ? diff_r[y-2] : 0;
        if (y > 0 && has_ref) {
            if ((r_p1 & 0xFC00u) == (ref[y-1] & 0xFC00u)) ref_L_eq++; else ref_L_eq = 0;
            if ((r_p1 & 0x03FFu) == (ref[y-1] & 0x03FFu)) ref_R_eq++; else ref_R_eq = 0;
        }
        if (y > 0 && has_sref) { if (r_p1 == sref[y-1]) sref_eq++; else sref_eq = 0; }
        int rF_same = (y > 0 && has_ref && r_p1 == ref[y-1]);
        int rL_same = (y > 0 && has_ref && (r_p1 & 0xFC00u) == (ref[y-1] & 0xFC00u));
        int rR_same = (y > 0 && has_ref && (r_p1 & 0x03FFu) == (ref[y-1] & 0x03FFu));
        int sr_same = (y > 0 && has_sref && r_p1 == sref[y-1]);

        if (use_cm && y >= 2) {
            if (cf_gid >= 0) {
                int my = y - 1 + cf_yoff;
                if (my < 0 || my >= 16 || y + cf_yoff >= 16) { cf_gid = -1; cf_len = 0; cf_err = 0; }
                else {
                    int pc = __builtin_popcount((uint32_t)(c->rows_base[c->cm_gid[cf_gid]][my] ^ r_p1));
                    if (pc == 0) { if (cf_len < 15) cf_len++; }
                    else if (cf_err + pc <= 2 && cf_len >= 2) cf_err += pc;
                    else { cf_gid = -1; cf_len = 0; cf_err = 0; }
                }
            }
            if ((cf_gid < 0 || cf_err > 0) && (r_p1 | r_p2)) {
                B2 *bk = &c->cm_f2[cm_mix(((uint32_t)r_p1<<16)|r_p2)];
                int bl = (cf_gid >= 0 && cf_err == 0) ? cf_len : 0;
                for (int s=0; s<2; s++) {
                    int32_t ent = bk->slot[s]; if (ent < 0) continue;
                    int32_t gid = ent >> 4; int my = ent & 15;
                    int ml = 0;
                    while (y-1-ml>=0 && my-1-ml>=0 && c->rows_base[c->cm_gid[gid]][my-1-ml]==out_r[y-1-ml]) ml++;
                    if (ml >= 2 && ml > bl) { bl = ml; cf_gid = gid; cf_yoff = my - y; cf_len = ml; cf_err = 0; }
                }
            }
            if (y >= 3) {
                if (cr_gid >= 0) {
                    int my = y - 1 + cr_yoff;
                    if (my < 0 || my >= 16 || y + cr_yoff >= 16) { cr_gid = -1; cr_len = 0; cr_err = 0; }
                    else {
                        int pc = __builtin_popcount((uint32_t)((c->rows_base[c->cm_gid[cr_gid]][my] ^ r_p1) & 1023u));
                        if (pc == 0) { if (cr_len < 15) cr_len++; }
                        else if (cr_err + pc <= 2 && cr_len >= 3) cr_err += pc;
                        else { cr_gid = -1; cr_len = 0; cr_err = 0; }
                    }
                }
                if ((cr_gid < 0 || cr_err > 0) && ((r_p1|r_p2|r_p3) & 1023u)) {
                    uint32_t q1=r_p1&1023u, q2=r_p2&1023u, q3=r_p3&1023u;
                    B2 *bk = &c->cm_r10[cm_mix((q1<<20)|(q2<<10)|q3)];
                    int bl = (cr_gid >= 0 && cr_err == 0) ? cr_len : 0;
                    for (int s=0; s<2; s++) {
                        int32_t ent = bk->slot[s]; if (ent < 0) continue;
                        int32_t gid = ent >> 4; int my = ent & 15;
                        int ml = 0;
                        while (y-1-ml>=0 && my-1-ml>=0 && (c->rows_base[c->cm_gid[gid]][my-1-ml]&1023u)==(out_r[y-1-ml]&1023u)) ml++;
                        if (ml >= 3 && ml > bl) { bl = ml; cr_gid = gid; cr_yoff = my - y; cr_len = ml; cr_err = 0; }
                    }
                }
            }
        }

        int hrun = 0, hval = 0, cur_dL = 0, cur_dR = 0, cur_sd = 0;
        uint32_t cbyte[2] = {1u, 1u};
        uint16_t cur_row = 0, cur_diff = 0;
        uint16_t cf_row = (cf_gid >= 0) ? c->rows_base[c->cm_gid[cf_gid]][y + cf_yoff] : 0;
        uint16_t cr_row = (cr_gid >= 0) ? c->rows_base[c->cm_gid[cr_gid]][y + cr_yoff] : 0;

        for (int x = 0; x < w; x++) {
            int sh = 15 - x;
            int half = (w == 16 && x >= 8) ? 1 : 0;
            int bx = x & 7;
            int bN = (r_p1 >> sh) & 1;

            // Exact Left6 or Right10 pixel skip!
            if ((skip_L6 && x < 6) || (skip_R10 && x >= 6)) {
                int bit = (ref[y] >> sh) & 1;
                if (bit) cur_row |= (uint16_t)(1u << sh);
                if (has_sref && bit != ((sref[y] >> sh) & 1)) cur_sd++;
                cbyte[half] = (cbyte[half] << 1) | (uint32_t)bit;
                if (x == 0 || bit != hval) { hval = bit; hrun = 1; } else hrun++;
                if (y == 0 || bit != bN) vrun[x] = 1; else vrun[x]++;
                continue;
            }

            int bW    = (x >= 1) ? ((cur_row >> (sh+1)) & 1) : 0;
            int bWW   = (x >= 2) ? ((cur_row >> (sh+2)) & 1) : 0;
            int bW3   = (x >= 3) ? ((cur_row >> (sh+3)) & 1) : 0;
            int bW4   = (x >= 4) ? ((cur_row >> (sh+4)) & 1) : 0;
            int bNW   = (x >= 1) ? ((r_p1 >> (sh+1)) & 1) : 0;
            int bNWW  = (x >= 2) ? ((r_p1 >> (sh+2)) & 1) : 0;
            int bNE   = (x + 1 < w) ? ((r_p1 >> (sh-1)) & 1) : 0;
            int bNEE  = (x + 2 < w) ? ((r_p1 >> (sh-2)) & 1) : 0;
            int bNN   = (r_p2 >> sh) & 1;
            int bNNW  = (x >= 1) ? ((r_p2 >> (sh+1)) & 1) : 0;
            int bNNE  = (x + 1 < w) ? ((r_p2 >> (sh-1)) & 1) : 0;
            int bNNWW = (x >= 2) ? ((r_p2 >> (sh+2)) & 1) : 0;
            int bNNEE = (x + 2 < w) ? ((r_p2 >> (sh-2)) & 1) : 0;
            int bN3   = (r_p3 >> sh) & 1;
            int bN4   = (r_p4 >> sh) & 1;

            uint32_t c0 = (bW)|(bWW<<1)|(bW3<<2)|(bW4<<3)|(bNWW<<4)|(bNW<<5)|(bN<<6)|(bNE<<7)
                        | (bNEE<<8)|(bNNWW<<9)|(bNNW<<10)|(bNN<<11)|(bNNE<<12)|(bNNEE<<13)|(bN3<<14)|(bN4<<15);
            uint32_t c1 = ((uint32_t)y << 12) | ((uint32_t)(w == 16 ? x : (x | 8)) << 8)
                        | (bW)|(bWW<<1)|(bNW<<2)|(bN<<3)|(bNE<<4)|(bNN<<5)|(bNWW<<6)|(bNEE<<7);

            uint32_t c2 = 0, c5 = 0, c6 = 0;
            int reg_same = (x < 6) ? rL_same : rR_same;
            int reg_ok   = (x < 6) ? (cur_dL == 0) : (cur_dR == 0);
            int ref_strong = (mode != 0 || is_jp || bid == 2);
            if (has_ref) {
                int rC = (ref[y] >> sh) & 1;
                int rW = (x >= 1) ? ((ref[y] >> (sh+1)) & 1) : 0;
                int rE = (x + 1 < w) ? ((ref[y] >> (sh-1)) & 1) : 0;
                int rN = (y >= 1) ? ((ref[y-1] >> sh) & 1) : 0;
                int rS = (y + 1 < 16) ? ((ref[y+1] >> sh) & 1) : 0;
                int rNW = (x >= 1 && y >= 1) ? ((ref[y-1] >> (sh+1)) & 1) : 0;
                int rNE = (x + 1 < w && y >= 1) ? ((ref[y-1] >> (sh-1)) & 1) : 0;
                c2 = (rC)|(rW<<1)|(rE<<2)|(rN<<3)|(rS<<4)|(rNW<<5)|(rNE<<6)
                   | (bW<<7)|(bN<<8)|(bNW<<9)|(bNE<<10)
                   | (reg_same<<11)|(reg_ok<<12)|(rF_same<<13)|(ref_strong<<14)|((mode>=2)<<15);

                int dW  = (x >= 1) ? ((cur_diff >> (sh+1)) & 1) : 0;
                int dWW = (x >= 2) ? ((cur_diff >> (sh+2)) & 1) : 0;
                int dN  = (d_p1 >> sh) & 1;
                int dNW = (x >= 1) ? ((d_p1 >> (sh+1)) & 1) : 0;
                int dNE = (x + 1 < w) ? ((d_p1 >> (sh-1)) & 1) : 0;
                int dNN = (d_p2 >> sh) & 1;
                int eq2 = ((x < 6 ? ref_L_eq : ref_R_eq) >= 2) ? 1 : 0;
                c5 = (rC)|(dW<<1)|(dWW<<2)|(dN<<3)|(dNW<<4)|(dNE<<5)|(dNN<<6)
                   | (bW<<7)|(bN<<8)|(reg_same<<9)|(reg_ok<<10)|(eq2<<11)|(ref_strong<<12)|((mode&3)<<13);
            }
            if (has_sref) {
                int rC = (sref[y] >> sh) & 1;
                int rW = (x >= 1) ? ((sref[y] >> (sh+1)) & 1) : 0;
                int rE = (x + 1 < w) ? ((sref[y] >> (sh-1)) & 1) : 0;
                int rN = (y >= 1) ? ((sref[y-1] >> sh) & 1) : 0;
                int rS = (y + 1 < 16) ? ((sref[y+1] >> sh) & 1) : 0;
                int rNW = (x >= 1 && y >= 1) ? ((sref[y-1] >> (sh+1)) & 1) : 0;
                int rNE = (x + 1 < w && y >= 1) ? ((sref[y-1] >> (sh-1)) & 1) : 0;
                c6 = (rC)|(rW<<1)|(rE<<2)|(rN<<3)|(rS<<4)|(rNW<<5)|(rNE<<6)
                   | (bW<<7)|(bN<<8)|(bNW<<9)|(bNE<<10)
                   | (sr_same<<11)|((cur_sd==0)<<12)|((sref_eq>=2)<<13)|((is_jp || bid==2)<<14);
            }

            uint32_t hp1 = half ? (r_p1 & 255u) : (r_p1 >> 8);
            uint32_t hp2 = half ? (r_p2 & 255u) : (r_p2 >> 8);
            uint32_t c3 = (((hp1*0x9e3779b1u) ^ (hp2*0x85ebca77u) ^ (cbyte[half]*0xc2b2ae3du) ^ ((uint32_t)((y<<4)|(half<<3)|bx)*0x27d4eb2du)) >> 17) & 32767u;

            int hr_b = (hrun >= 4) ? 3 : (hrun >= 2 ? 2 : hrun);
            int vr_b = (vrun[x] >= 4) ? 3 : (vrun[x] >= 2 ? 2 : vrun[x]);
            uint32_t c4 = (hr_b)|(hval<<2)|(vr_b<<3)|(bN<<5)|(bNW<<6)|(bNNWW<<7)|(bNE<<8)|(bNNEE<<9)|(bW<<10)|(bWW<<11)|(bNN<<12)|((w==16)<<13);

            int cmf_ctx = -1, cmr_ctx = -1;
            if (cf_gid >= 0) {
                int mb = (cf_row >> sh) & 1;
                int lb = cf_len - 2; if (lb > 7) lb = 7;
                int eb = (cf_err > 2) ? 3 : cf_err;
                int pok = (x == 0) ? 1 : (((cf_row >> (sh+1)) & 1) == bW);
                cmf_ctx = (lb << 6) | (eb << 4) | (pok << 3) | (mb << 2) | (bx >> 1);
            }
            if (cr_gid >= 0 && x >= 6) {
                int mb = (cr_row >> sh) & 1;
                int lb = cr_len - 3; if (lb > 7) lb = 7;
                int eb = (cr_err > 2) ? 3 : cr_err;
                int pok = (x == 6) ? 1 : (((cr_row >> (sh+1)) & 1) == bW);
                cmr_ctx = (lb << 6) | (eb << 4) | (pok << 3) | (mb << 2) | (bx >> 1);
            }

            int s[NM];
            s[0] = STRETCH[c32_p12(c->m0[c0])];
            s[1] = STRETCH[c32_p12(c->m1[c1])];
            s[2] = has_ref ? STRETCH[c32_p12(c->m2[c2])] : 0;
            s[3] = STRETCH[c32_p12(c->m3[c3])];
            s[4] = STRETCH[c32_p12(c->m4[c4])];
            s[5] = has_ref ? STRETCH[c32_p12(c->m5[c5])] : 0;
            s[6] = has_sref ? STRETCH[c32_p12(c->m6[c6])] : 0;
            s[7] = (cmf_ctx >= 0) ? STRETCH[c32_p12(c->m_cmf[cmf_ctx])] : 0;
            s[8] = (cmr_ctx >= 0) ? STRETCH[c32_p12(c->m_cmr[cmr_ctx])] : 0;

            int has_cm = (cmf_ctx >= 0 || cmr_ctx >= 0) ? 1 : 0;
            int mc = ((bid << 6) | ((mode & 3) << 4) | (has_cm << 3) | (reg_same << 2) | (bW << 1) | bN) & (MIX_CTXS - 1);
            int32_t *wrow = c->mw[mc];
            int64_t acc = 0;
            for (int k=0;k<NM;k++) acc += (int64_t)wrow[k] * s[k];
            int mix_logit = (int)(acc >> 10);
            if (mix_logit > 2047) mix_logit = 2047; if (mix_logit < -2047) mix_logit = -2047;

            int ac1 = ((bid << 4) | ((mode & 3) << 2) | (has_cm << 1) | reg_same) & (APM1_CTXS - 1);
            int b1, f1; uint32_t p_a1 = apm_eval(c->apm1, ac1, mix_logit, &b1, &f1);
            int l1 = STRETCH[p_a1];
            int ac2 = (((y >> 2) << 5) | (bW << 4) | (bN << 3) | (bNW << 2) | (bNE << 1) | reg_same) & (APM2_CTXS - 1);
            int b2, f2; uint32_t p_a2 = apm_eval(c->apm2, ac2, (l1 * 3 + mix_logit) >> 2, &b2, &f2);
            uint32_t p12 = (p_a2 * 3u + p_a1 + 2u) >> 2;

            int bit;
            if (enc) { bit = (cur[y] >> sh) & 1; rc_enc_bit_p(re, p12, bit); }
            else bit = rc_dec_bit_p(rd, p12);
            if (bit) cur_row |= (uint16_t)(1u << sh);
            int is_diff = has_ref ? (bit ^ ((ref[y] >> sh) & 1)) : 0;
            if (is_diff) { cur_diff |= (uint16_t)(1u << sh); if (x < 6) cur_dL++; else cur_dR++; }
            if (has_sref && bit != ((sref[y] >> sh) & 1)) cur_sd++;
            cbyte[half] = (cbyte[half] << 1) | (uint32_t)bit;

            c32_upd(&c->m0[c0], bit, 36);
            c32_upd(&c->m1[c1], bit, 36);
            if (has_ref) { c32_upd(&c->m2[c2], bit, 32); c32_upd(&c->m5[c5], bit, 32); }
            c32_upd(&c->m3[c3], bit, 28);
            c32_upd(&c->m4[c4], bit, 36);
            if (has_sref) c32_upd(&c->m6[c6], bit, 32);
            if (cmf_ctx >= 0) c32_upd(&c->m_cmf[cmf_ctx], bit, 36);
            if (cmr_ctx >= 0) c32_upd(&c->m_cmr[cmr_ctx], bit, 36);

            int err = (bit ? 4096 : 0) - (int)squash(mix_logit);
            for (int k=0;k<NM;k++) {
                wrow[k] += (int)(((int64_t)err * s[k]) >> 16);
                if (wrow[k] > 8192) wrow[k] = 8192; if (wrow[k] < -2048) wrow[k] = -2048;
            }
            apm_upd(c->apm1, ac1, b1, f1, bit);
            apm_upd(c->apm2, ac2, b2, f2, bit);

            if (x == 0 || bit != hval) { hval = bit; hrun = 1; } else hrun++;
            if (y == 0 || bit != bN) vrun[x] = 1; else vrun[x]++;
        }
        out_r[y] = cur_row;
        diff_r[y] = cur_diff;
    }

    MEMCPY(c->rows_base[cur_gid], out_r, 32);
    if (!enc) rows_to_bytes(out_r, w, g);
    if (allow_pool) {
        pool_insert(&c->p_full, make_slice(out_r, 0), cur_gid, 76000);
        if (w == 16) {
            pool_insert(&c->p_l6, make_slice(out_r, 1), cur_gid, 42000); pool_insert(&c->p_r10, make_slice(out_r, 2), cur_gid, 60000);
            pool_insert(&c->p_t8, make_slice(out_r, 3), cur_gid, 58000); pool_insert(&c->p_b8, make_slice(out_r, 4), cur_gid, 58000);
            cm_record(c, out_r, cur_gid, w);
        }
    }
}

#ifdef UHEX_WASM
__attribute__((export_name("uhex3_decode")))
int uhex3_decode(
    const uint8_t *bs, size_t bs_len,
    uint32_t n_all, const uint8_t *all_w, const uint32_t *all_cp, uint8_t *out_all,
    uint32_t n_jp,  const uint8_t *jp_w,  const uint32_t *jp_cp, const int32_t *jp_ref, uint8_t *out_jp
) {
    Uhex8 *ctx = (Uhex8 *)ALLOC(sizeof(Uhex8));
    if (!ctx) return -2;
    size_t tot_g = (size_t)n_all + (size_t)n_jp;
    uint16_t (*dec_rows)[16] = (uint16_t (*)[16])ALLOC((tot_g ? tot_g : 1u) * sizeof(uint16_t[16]));
    if (!dec_rows) return -2;
    u8_init(ctx, 0, dec_rows);
    RangeDec rd; rc_dec_init(&rd, bs, bs_len);
    int prev_proc = 0; size_t dp = 0;
    for (uint32_t i=0;i<n_all;i++) {
        int nb = (all_w[i]==16)?32:16;
        uint32_t cp = all_cp[i];
        int stride2 = (cp >= 0xAC00 && cp <= 0xD7AF) ? 28 : 16;
        const uint16_t *pr = (i > 0) ? dec_rows[i-1] : NULL;
        const uint16_t *sr = (i >= (uint32_t)stride2) ? dec_rows[i-stride2] : NULL;
        const uint16_t *h588 = (cp >= 0xAC00 && cp <= 0xD7AF && i >= 588) ? dec_rows[i-588] : NULL;
        code_glyph_v8(ctx, 0, NULL, &rd, out_all + dp, all_w[i], cp, pr, sr, h588, 0, &prev_proc, i);
        dp += (size_t)nb;
    }
    size_t jp_dp = 0;
    for (uint32_t i=0;i<n_jp;i++) {
        int nb = (jp_w[i]==16)?32:16;
        int ri = jp_ref[i];
        const uint16_t *pjp = (i > 0) ? dec_rows[n_all + i - 1u] : NULL;
        code_glyph_v8(ctx, 0, NULL, &rd, out_jp + jp_dp, jp_w[i], jp_cp[i], pjp, (ri>=0)?dec_rows[ri]:NULL, NULL, 1, &prev_proc, n_all + i);
        jp_dp += (size_t)nb;
    }
    return (int)dp;
}
#else
int main(int argc, char **argv) {
    if (argc < 3) { fprintf(stderr, "Usage: uhex03 <in_unifont.bin> <out_glyphs.bs>\n"); return 2; }
    FILE *f = fopen(argv[1], "rb"); if (!f) return 3;
    uint32_t n_all = 0, n_jp = 0;
    if (fread(&n_all, 4, 1, f) != 1 || fread(&n_jp, 4, 1, f) != 1) { fclose(f); return 3; }
    uint8_t *all_w = (uint8_t *)malloc(n_all ? n_all : 1);
    uint32_t *all_cp = (uint32_t *)malloc((n_all ? n_all : 1) * 4);
    uint8_t **all_g = (uint8_t **)malloc((n_all ? n_all : 1) * sizeof(uint8_t *));
    uint8_t *all_pool = (uint8_t *)malloc(((size_t)n_all + 1) * 32);
    size_t ap = 0;
    for (uint32_t i=0;i<n_all;i++) {
        if (fread(&all_w[i],1,1,f)!=1 || fread(&all_cp[i],4,1,f)!=1) { fclose(f); return 3; }
        int nb = (all_w[i]==16)?32:16; all_g[i]=all_pool+ap; ap+=(size_t)nb;
        if (fread(all_g[i],1,(size_t)nb,f)!=(size_t)nb) { fclose(f); return 3; }
    }
    uint8_t *jp_w = (uint8_t *)malloc(n_jp ? n_jp : 1);
    uint32_t *jp_cp = (uint32_t *)malloc((n_jp ? n_jp : 1) * 4);
    int32_t *jp_ref = (int32_t *)malloc((n_jp ? n_jp : 1) * 4);
    uint8_t **jp_g = (uint8_t **)malloc((n_jp ? n_jp : 1) * sizeof(uint8_t *));
    uint8_t *jp_pool = (uint8_t *)malloc(((size_t)n_jp + 1) * 32);
    size_t jp_ap = 0;
    for (uint32_t i=0;i<n_jp;i++) {
        if (fread(&jp_w[i],1,1,f)!=1 || fread(&jp_cp[i],4,1,f)!=1 || fread(&jp_ref[i],4,1,f)!=1) { fclose(f); return 3; }
        int nb = (jp_w[i]==16)?32:16; jp_g[i]=jp_pool+jp_ap; jp_ap+=(size_t)nb;
        if (fread(jp_g[i],1,(size_t)nb,f)!=(size_t)nb) { fclose(f); return 3; }
    }
    fclose(f);

    size_t tot_g = (size_t)n_all + (size_t)n_jp;
    uint8_t *enc = (uint8_t *)malloc(ap + jp_ap + 65536);
    RangeEnc re; rc_enc_init(&re, enc);
    Uhex8 *ctx = (Uhex8 *)malloc(sizeof(Uhex8));
    uint16_t (*all_rows)[16] = (uint16_t (*)[16])calloc(tot_g ? tot_g : 1, sizeof(uint16_t[16]));
    clock_t t0 = clock();
    u8_init(ctx, 1, all_rows);

    int prev_proc = 0;
    for (uint32_t i=0;i<n_all;i++) {
        uint32_t cp = all_cp[i];
        int stride2 = (cp >= 0xAC00 && cp <= 0xD7AF) ? 28 : 16;
        const uint16_t *pr = (i > 0) ? all_rows[i-1] : NULL;
        const uint16_t *sr = (i >= (uint32_t)stride2) ? all_rows[i-stride2] : NULL;
        const uint16_t *h588 = (cp >= 0xAC00 && cp <= 0xD7AF && i >= 588) ? all_rows[i-588] : NULL;
        code_glyph_v8(ctx, 1, &re, NULL, all_g[i], all_w[i], cp, pr, sr, h588, 0, &prev_proc, i);
    }
    size_t pos_all_end = re.pos;
    for (uint32_t i=0;i<n_jp;i++) {
        int ri = jp_ref[i];
        const uint16_t *pjp = (i > 0) ? all_rows[n_all + i - 1u] : NULL;
        code_glyph_v8(ctx, 1, &re, NULL, jp_g[i], jp_w[i], jp_cp[i], pjp, (ri>=0)?all_rows[ri]:NULL, NULL, 1, &prev_proc, n_all + i);
    }
    size_t esz = rc_enc_finish(&re);
    double enc_s = (double)(clock() - t0) / CLOCKS_PER_SEC;
    u8_free(ctx);

    // Mandatory 100% bit-exact decode verification before writing output!
    uint8_t *dec_all = (uint8_t *)malloc(ap ? ap : 1);
    uint8_t *dec_jp = (uint8_t *)malloc(jp_ap ? jp_ap : 1);
    uint16_t (*dec_rows)[16] = (uint16_t (*)[16])calloc(tot_g ? tot_g : 1, sizeof(uint16_t[16]));
    RangeDec rd; rc_dec_init(&rd, enc, esz);
    clock_t t1 = clock();
    u8_init(ctx, 0, dec_rows);
    prev_proc = 0; size_t dp = 0, jdp = 0;
    for (uint32_t i=0;i<n_all;i++) {
        int nb = (all_w[i]==16)?32:16;
        uint32_t cp = all_cp[i];
        int stride2 = (cp >= 0xAC00 && cp <= 0xD7AF) ? 28 : 16;
        const uint16_t *pr = (i > 0) ? dec_rows[i-1] : NULL;
        const uint16_t *sr = (i >= (uint32_t)stride2) ? dec_rows[i-stride2] : NULL;
        const uint16_t *h588 = (cp >= 0xAC00 && cp <= 0xD7AF && i >= 588) ? dec_rows[i-588] : NULL;
        code_glyph_v8(ctx, 0, NULL, &rd, dec_all + dp, all_w[i], cp, pr, sr, h588, 0, &prev_proc, i);
        dp += (size_t)nb;
    }
    for (uint32_t i=0;i<n_jp;i++) {
        int nb = (jp_w[i]==16)?32:16;
        int ri = jp_ref[i];
        const uint16_t *pjp = (i > 0) ? dec_rows[n_all + i - 1u] : NULL;
        code_glyph_v8(ctx, 0, NULL, &rd, dec_jp + jdp, jp_w[i], jp_cp[i], pjp, (ri>=0)?dec_rows[ri]:NULL, NULL, 1, &prev_proc, n_all + i);
        jdp += (size_t)nb;
    }
    double dec_s = (double)(clock() - t1) / CLOCKS_PER_SEC;
    u8_free(ctx); free(ctx);

    if ((ap && memcmp(all_pool, dec_all, ap) != 0) || (jp_ap && memcmp(jp_pool, dec_jp, jp_ap) != 0)) {
        fprintf(stderr, "UHEX03 MISMATCH!\n"); return 4;
    }
    FILE *of = fopen(argv[2], "wb");
    if (!of || fwrite(enc, 1, esz, of) != esz) { if (of) fclose(of); return 6; }
    fclose(of);
    printf("%zu\t%zu\t%.2f\t%.2f\n", esz, pos_all_end, enc_s, dec_s);
    free(all_w); free(all_cp); free(all_g); free(all_pool);
    free(jp_w); free(jp_cp); free(jp_ref); free(jp_g); free(jp_pool);
    free(enc); free(all_rows); free(dec_all); free(dec_jp); free(dec_rows);
    return 0;
}
#endif
