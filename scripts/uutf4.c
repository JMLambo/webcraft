/* SPDX-License-Identifier: Apache-2.0 */
/* Range-coded 1-4 byte state-safe UTF-8 binary codec for offline HTML5 (uutf4) & XHTML CDATA (xutf3).
 * - mode 0 (uutf4, HTML5 <script>): n1=126 (all ASCII 0x01..0x7F excl. 0x0D), n2=1920 (U+0080..U+07FF),
 *   n3=61438 (U+0800..U+D7FF, U+E000..U+FFFD), n4=1048576 (U+10000..U+10FFFF). State-safe: forbids
 *   '>', '/', '!' immediately after '<' or ']]' -> zero '</script', zero '<!--', zero ']]>'.
 * - mode 1 (xutf3, XML 1.0 CDATA): n1=98 (0x09, 0x0A, 0x20..0x7F), n2=1920, n3=61438, n4=1048574.
 *   State-safe: forbids '>', '/', '!' immediately after '<' or ']]' -> zero '</script', zero '<!--', zero ']]>'.
 * Built both into freestanding WASM32 p-loader (zero host imports) and host native shared library.
 */
#include <stddef.h>
#include <stdint.h>

#define U4_TOP   (1ULL << 56)
#define U4_BOT   (1ULL << 48)
#define U4_MASK  (U4_TOP - 1ULL)
#define U4_CARRY (0xFFULL << 48)

typedef struct {
    int n1, n4, mode;
    uint32_t f1, f2, f3, f4;
    uint32_t b1, b2, b3, tot;
    uint8_t ascii[128];
    int8_t dec_ascii[128];
} U4Spec;

static void u4_init_spec(U4Spec *s, int mode) {
    s->mode = mode;
    for (int i = 0; i < 128; i++) s->dec_ascii[i] = -1;
    int k = 0;
    if (mode == 0) {
        /* Reserve last 5 slots for '<', ']', '>', '/', '!' so 5-char header (base n1-5)
         * never contains any state-trigger or forbidden-tail byte, and last 3 slots ('>', '/', '!')
         * can be forbidden simply by reducing active n1 by 3. */
        for (int c = 1; c < 128; c++) {
            if (c == 0x0D || c == '<' || c == ']' || c == '>' || c == '/' || c == '!') continue;
            s->ascii[k] = (uint8_t)c;
            s->dec_ascii[c] = (int8_t)k;
            k++;
        }
        static const uint8_t tail0[5] = {'<', ']', '>', '/', '!'};
        for (int i = 0; i < 5; i++) {
            s->ascii[k] = tail0[i];
            s->dec_ascii[tail0[i]] = (int8_t)k;
            k++;
        }
        s->n1 = 126; s->n4 = 1048576;
        s->f1 = 7515665u; s->f2 = 52643u; s->f3 = 367u; s->f4 = 3u;
    } else {
        /* XML 1.0 CDATA: reserve last 5 slots for '<', ']', '>', '/', '!' so header (base n1-5)
         * never contains any state-trigger or forbidden-tail byte and forbidding '>', '/', '!'
         * after '<' or ']]' guarantees zero '</script', zero '<!--', and zero ']]>' in XHTML. */
        s->ascii[k] = 0x09; s->dec_ascii[0x09] = (int8_t)k++;
        s->ascii[k] = 0x0A; s->dec_ascii[0x0A] = (int8_t)k++;
        for (int c = 0x20; c <= 0x7F; c++) {
            if (c == '<' || c == ']' || c == '>' || c == '/' || c == '!') continue;
            s->ascii[k] = (uint8_t)c;
            s->dec_ascii[c] = (int8_t)k;
            k++;
        }
        static const uint8_t tail1[5] = {'<', ']', '>', '/', '!'};
        for (int i = 0; i < 5; i++) {
            s->ascii[k] = tail1[i];
            s->dec_ascii[tail1[i]] = (int8_t)k;
            k++;
        }
        s->n1 = 98; s->n4 = 1048574;
        s->f1 = 9020817u; s->f2 = 75721u; s->f3 = 636u; s->f4 = 5u;
    }
    s->b1 = (uint32_t)s->n1 * s->f1;
    s->b2 = s->b1 + 1920u * s->f2;
    s->b3 = s->b2 + 61438u * s->f3;
    s->tot = s->b3 + (uint32_t)s->n4 * s->f4; /* 1 << 30 */
}

static inline int u4_tail_forbid(int mode, uint32_t prev2, uint32_t prev1) {
    (void)mode;
    if (prev1 == '<') return 3;
    if (prev2 == ']' && prev1 == ']') return 3;
    return 0;
}

typedef struct {
    U4Spec spec;
    uint64_t low, range;
    uint32_t out_len, w, cache, cache_sz;
    uint32_t prev2, prev1;
    int started;
} U4DecState;

static int32_t u4_dec_init_state(U4DecState *st, int32_t mode, const uint8_t *hdr5) {
    if (mode != 0 && mode != 1) return -1;
    u4_init_spec(&st->spec, mode);
    int hdr_base = st->spec.n1 - 5;
    uint64_t olen = 0;
    for (int i = 0; i < 5; i++) {
        uint8_t c = hdr5[i];
        int d = (c < 128) ? st->spec.dec_ascii[c] : -1;
        if (d < 0 || d >= hdr_base) return -1;
        olen = olen * (uint64_t)hdr_base + (uint64_t)d;
    }
    if (olen > 0x7FFFFFFFULL) return -1;
    st->out_len = (uint32_t)olen;
    st->w = 0;
    st->low = 0;
    st->range = U4_TOP;
    st->cache = 0;
    st->cache_sz = 1;
    st->started = 0;
    st->prev2 = 0;
    st->prev1 = hdr5[4];
    return (int32_t)st->out_len;
}

static int32_t u4_dec_feed_state(U4DecState *st, const uint8_t *in, uint32_t in_len, uint8_t *out) {
    uint32_t pos = 0;
    uint32_t w = st->w;
    const uint32_t out_len = st->out_len;
    uint64_t low = st->low, range = st->range;
    uint32_t cache = st->cache, cache_sz = st->cache_sz;
    int started = st->started;
    uint32_t prev2 = st->prev2, prev1 = st->prev1;
    const int mode = st->spec.mode;
    const int n1 = st->spec.n1, n4 = st->spec.n4;
    const uint32_t f1 = st->spec.f1, f2 = st->spec.f2, f3 = st->spec.f3, f4 = st->spec.f4;
    const uint32_t b1 = st->spec.b1, b2 = st->spec.b2, b3 = st->spec.b3, tot = st->spec.tot;
    const int8_t *dec_ascii = st->spec.dec_ascii;

    while (pos < in_len) {
        if (w >= out_len) return -5; /* trailing symbols after output complete */
        uint8_t b0 = in[pos++];

        /* Fast path (~88% of symbols): plain 1-byte ASCII with no active state restriction */
        if (__builtin_expect(b0 < 0x80u && prev1 != '<' && prev1 != ']', 1)) {
            int d = dec_ascii[b0];
            if (__builtin_expect(d < 0, 0)) return -2;
            uint64_t step = range >> 30;
            low += (uint64_t)((uint32_t)d * f1) * step;
            range = (uint64_t)f1 * step;
            prev2 = prev1; prev1 = b0;
        } else {
            uint32_t cp;
            if (b0 < 0x80u) {
                cp = b0;
            } else if ((b0 & 0xE0u) == 0xC0u) {
                if (pos >= in_len) return -1;
                uint8_t x1 = in[pos++];
                if ((x1 & 0xC0u) != 0x80u) return -1;
                cp = ((uint32_t)(b0 & 0x1Fu) << 6) | (uint32_t)(x1 & 0x3Fu);
                if (cp < 0x80u) return -1;
            } else if ((b0 & 0xF0u) == 0xE0u) {
                if (pos + 1 >= in_len) return -1;
                uint8_t x1 = in[pos++], x2 = in[pos++];
                if (((x1 | x2) & 0xC0u) != 0x80u) return -1;
                cp = ((uint32_t)(b0 & 0x0Fu) << 12) | ((uint32_t)(x1 & 0x3Fu) << 6) | (uint32_t)(x2 & 0x3Fu);
                if (cp < 0x0800u || (cp >= 0xD800u && cp <= 0xDFFFu) || cp >= 0xFFFEu) return -1;
            } else if ((b0 & 0xF8u) == 0xF0u) {
                if (pos + 2 >= in_len) return -1;
                uint8_t x1 = in[pos++], x2 = in[pos++], x3 = in[pos++];
                if (((x1 | x2 | x3) & 0xC0u) != 0x80u) return -1;
                cp = ((uint32_t)(b0 & 0x07u) << 18) | ((uint32_t)(x1 & 0x3Fu) << 12) | ((uint32_t)(x2 & 0x3Fu) << 6) | (uint32_t)(x3 & 0x3Fu);
                if (cp < 0x10000u || cp >= 0x10000u + (uint32_t)n4) return -1;
            } else {
                return -1;
            }

            int fb = u4_tail_forbid(mode, prev2, prev1);
            uint32_t cut = (uint32_t)fb * f1;
            uint32_t cur_tot = tot - cut;
            uint32_t start, freq;
            if (cp < 0x80u) {
                int d = dec_ascii[cp];
                if (d < 0 || d >= n1 - fb) return -2;
                start = (uint32_t)d * f1;
                freq = f1;
            } else if (cp < 0x0800u) {
                start = (b1 - cut) + (cp - 0x0080u) * f2;
                freq = f2;
            } else if (cp < 0xFFFEu) {
                uint32_t idx = (cp < 0xD800u) ? (cp - 0x0800u) : (cp - 0x1000u);
                start = (b2 - cut) + idx * f3;
                freq = f3;
            } else {
                start = (b3 - cut) + (cp - 0x10000u) * f4;
                freq = f4;
            }

            prev2 = prev1; prev1 = cp;
            uint64_t step = (fb == 0) ? (range >> 30) : (range / (uint64_t)cur_tot);
            uint64_t delta = (uint64_t)start * step;
            low += delta;
            if (start + freq == cur_tot) range -= delta;
            else range = (uint64_t)freq * step;
        }

        while (range < U4_BOT) {
            if ((low & U4_MASK) < U4_CARRY || (low >> 56) != 0) {
                uint32_t carry = (uint32_t)(low >> 56);
                if (started) {
                    if (w < out_len) out[w++] = (uint8_t)(cache + carry);
                    uint8_t fill = (uint8_t)((0xFFu + carry) & 0xFFu);
                    for (uint32_t k = 1; k < cache_sz; k++) {
                        if (w < out_len) out[w++] = fill;
                    }
                } else {
                    started = 1;
                    uint8_t fill = (uint8_t)((0xFFu + carry) & 0xFFu);
                    for (uint32_t k = 1; k < cache_sz; k++) {
                        if (w < out_len) out[w++] = fill;
                    }
                }
                cache = (uint32_t)((low >> 48) & 0xFFu);
                cache_sz = 1;
            } else {
                cache_sz++;
            }
            low = (low & (U4_BOT - 1)) << 8;
            range <<= 8;
        }
    }

    st->w = w; st->low = low; st->range = range;
    st->cache = cache; st->cache_sz = cache_sz; st->started = started;
    st->prev2 = prev2; st->prev1 = prev1;
    return (int32_t)w;
}

#ifdef __wasm__

static U4DecState g_u4_st;
static uint8_t g_u4_inbuf[65536];

uint32_t u4_inbuf(void) {
    return (uint32_t)(uintptr_t)g_u4_inbuf;
}

int32_t u4_init(int32_t mode, const uint8_t *hdr5) {
    return u4_dec_init_state(&g_u4_st, mode, hdr5);
}

int32_t u4_feed(const uint8_t *in, uint32_t in_len, uint8_t *out) {
    return u4_dec_feed_state(&g_u4_st, in, in_len, out);
}

int32_t u4_finish(void) {
    return (g_u4_st.w == g_u4_st.out_len) ? 0 : -4;
}

#else

#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#define U4_API __declspec(dllexport)
#else
#define U4_API
#endif

static inline void u4_emit_utf8(uint8_t **p, uint32_t cp) {
    uint8_t *o = *p;
    if (cp < 0x80u) {
        *o++ = (uint8_t)cp;
    } else if (cp < 0x800u) {
        *o++ = (uint8_t)(0xC0u | (cp >> 6));
        *o++ = (uint8_t)(0x80u | (cp & 63u));
    } else if (cp < 0x10000u) {
        *o++ = (uint8_t)(0xE0u | (cp >> 12));
        *o++ = (uint8_t)(0x80u | ((cp >> 6) & 63u));
        *o++ = (uint8_t)(0x80u | (cp & 63u));
    } else {
        *o++ = (uint8_t)(0xF0u | (cp >> 18));
        *o++ = (uint8_t)(0x80u | ((cp >> 12) & 63u));
        *o++ = (uint8_t)(0x80u | ((cp >> 6) & 63u));
        *o++ = (uint8_t)(0x80u | (cp & 63u));
    }
    *p = o;
}

U4_API size_t u4_encode_buf(int mode, const uint8_t *in, size_t in_len, uint8_t *out) {
    U4Spec s;
    u4_init_spec(&s, mode);
    uint8_t *op = out;
    int hdr_base = s.n1 - 5;
    uint64_t lv = (uint64_t)in_len;
    uint8_t hdr[5];
    for (int i = 4; i >= 0; i--) {
        hdr[i] = s.ascii[lv % (uint64_t)hdr_base];
        lv /= (uint64_t)hdr_base;
    }
    memcpy(op, hdr, 5);
    op += 5;
    if (in_len == 0) return 5;

    size_t rpos = 0;
    uint64_t code = 0;
    for (int i = 0; i < 7; i++) {
        uint8_t b = (rpos < in_len) ? in[rpos] : (rpos == in_len ? 0x80u : 0x00u);
        rpos++;
        code = (code << 8) | b;
    }
    uint64_t range = U4_TOP;
    uint64_t elow = 0;
    uint32_t ecache_sz = 1;
    size_t finalized = 0;
    int started = 0;
    uint32_t prev2 = 0, prev1 = hdr[4];

    while (finalized < in_len) {
        int fb = u4_tail_forbid(mode, prev2, prev1);
        uint32_t cut = (uint32_t)fb * s.f1;
        uint32_t cur_tot = s.tot - cut;
        uint32_t cb1 = s.b1 - cut;
        uint32_t cb2 = s.b2 - cut;
        uint32_t cb3 = s.b3 - cut;

        uint64_t step = (fb == 0) ? (range >> 30) : (range / (uint64_t)cur_tot);
        uint64_t val = code / step;
        if (val >= (uint64_t)cur_tot) val = (uint64_t)(cur_tot - 1);
        uint32_t v = (uint32_t)val;
        uint32_t start, freq, cp;
        if (v < cb1) {
            uint32_t idx = v / s.f1;
            start = idx * s.f1;
            freq = s.f1;
            cp = s.ascii[idx];
        } else if (v < cb2) {
            uint32_t idx = (v - cb1) / s.f2;
            start = cb1 + idx * s.f2;
            freq = s.f2;
            cp = 0x0080u + idx;
        } else if (v < cb3) {
            uint32_t idx = (v - cb2) / s.f3;
            start = cb2 + idx * s.f3;
            freq = s.f3;
            cp = 0x0800u + idx;
            if (cp >= 0xD800u) cp += 0x0800u;
        } else {
            uint32_t idx = (v - cb3) / s.f4;
            if ((int)idx >= s.n4) idx = (uint32_t)(s.n4 - 1);
            start = cb3 + idx * s.f4;
            freq = s.f4;
            cp = 0x10000u + idx;
        }
        u4_emit_utf8(&op, cp);
        prev2 = prev1; prev1 = cp;

        uint64_t delta = (uint64_t)start * step;
        code -= delta;
        elow += delta;
        if (start + freq == cur_tot) range -= delta;
        else range = (uint64_t)freq * step;

        while (range < U4_BOT) {
            uint8_t b = (rpos < in_len) ? in[rpos] : (rpos == in_len ? 0x80u : 0x00u);
            rpos++;
            code = ((code << 8) | b) & U4_MASK;
            range <<= 8;
            if ((elow & U4_MASK) < U4_CARRY || (elow >> 56) != 0) {
                if (started) finalized += ecache_sz;
                else { started = 1; if (ecache_sz > 1) finalized += (ecache_sz - 1); }
                ecache_sz = 1;
            } else {
                ecache_sz++;
            }
            elow = (elow & (U4_BOT - 1)) << 8;
        }
    }
    return (size_t)(op - out);
}

U4_API int u4_decode_buf(int mode, const uint8_t *in, size_t in_len, uint8_t *out, size_t max_out, size_t *out_len_ptr) {
    if (in_len < 5) return -1;
    U4DecState st;
    int32_t olen = u4_dec_init_state(&st, mode, in);
    if (olen < 0) return olen;
    if ((size_t)olen > max_out) return -6;
    *out_len_ptr = (size_t)olen;
    if (olen == 0) return (in_len == 5) ? 0 : -5;
    size_t pos = 5;
    while (pos < in_len) {
        size_t chunk = in_len - pos;
        if (chunk > 0x40000000u) chunk = 0x40000000u;
        int32_t w = u4_dec_feed_state(&st, in + pos, (uint32_t)chunk, out);
        if (w < 0) return w;
        pos += chunk;
    }
    return (st.w == st.out_len) ? 0 : -4;
}

#endif
