/*
 * ppmd7.c — Freestanding PPMd7 (Shkarin PPMdH, 7-Zip RESTART variant) codec.
 *
 * Single-source C99:
 *   - Compiled with `-target wasm32-wasi` (`__wasm__`): exports ONLY the tiny
 *     0-import decoder `ppmd7_decode(in_ptr, in_len, out_ptr, out_len, order, mem_bytes)`
 *     (folded directly into p-loader alongside XZ + uutf4).
 *   - Compiled natively with `-DPPMD7_CLI`: builds a fast native CLI encoder/decoder
 *     with identical 32-bit offset-addressed 12-byte sub-allocator units, ensuring
 *     100.000% bit-exact OOM-restart parity between 64-bit host and 32-bit WASM.
 *
 * Public-domain PPMdH / PPMd7 algorithm (Dmitry Shkarin / Igor Pavlov).
 */

#include <stdint.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#define PPMD_INT_BITS   7
#define PPMD_PERIOD_BITS 7
#define PPMD_BIN_SCALE  (1u << (PPMD_INT_BITS + PPMD_PERIOD_BITS)) /* 16384 */
#define PPMD_GET_MEAN_SPEC(summ, shift, round) (((summ) + (1u << ((shift) - (round)))) >> (shift))
#define PPMD_GET_MEAN(summ) PPMD_GET_MEAN_SPEC((summ), PPMD_PERIOD_BITS, 2)
#define PPMD_UPDATE_PROB_0(prob) ((prob) + (1u << PPMD_INT_BITS) - PPMD_GET_MEAN(prob))
#define PPMD_UPDATE_PROB_1(prob) ((prob) - PPMD_GET_MEAN(prob))

#define PPMD_N1 4
#define PPMD_N2 4
#define PPMD_N3 4
#define PPMD_N4 ((128 + 3 - 1 * PPMD_N1 - 2 * PPMD_N2 - 3 * PPMD_N3) / 4) /* 26 */
#define PPMD_NUM_INDEXES (PPMD_N1 + PPMD_N2 + PPMD_N3 + PPMD_N4)          /* 38 */

#define UNIT_SIZE 12u
#define MAX_FREQ 124u
#define PPMD7_MIN_ORDER 2u
#define PPMD7_MAX_ORDER 64u
#define PPMD7_MIN_MEM   (1u << 17)
#define PPMD7_MAX_MEM   (1u << 28)

#define K_TOP_VALUE (1u << 24)
#define K_EMPTY_NODE 0u

typedef struct {
    uint16_t Summ;
    uint8_t  Shift;
    uint8_t  Count;
} CPpmd_See;

/* Exact 6-byte state using u16 halves so alignment is 2 on every target */
typedef struct {
    uint8_t  Symbol;
    uint8_t  Freq;
    uint16_t SuccessorLow;
    uint16_t SuccessorHigh;
} CPpmd_State;

/* Exact 12-byte context: 2 + 6 + 4 = 12 bytes on 32-bit and 64-bit targets */
typedef struct {
    uint16_t NumStats;
    union {
        struct {
            uint16_t SummFreq;
            uint16_t StatsLow;
            uint16_t StatsHigh;
        } s;
        CPpmd_State OneState;
    } u;
    uint32_t Suffix;
} CPpmd7_Context;

typedef struct {
    uint16_t Stamp;
    uint16_t NU;
    uint32_t Next;
    uint32_t Prev;
} CPpmd7_Node;

_Static_assert(sizeof(CPpmd_State) == 6, "CPpmd_State must be 6 bytes");
_Static_assert(sizeof(CPpmd7_Context) == 12, "CPpmd7_Context must be 12 bytes");
_Static_assert(sizeof(CPpmd7_Node) == 12, "CPpmd7_Node must be 12 bytes");

#define REF_TO_PTR(p, r) ((void *)((p)->Base + (r)))
#define PTR_TO_REF(p, ptr) ((uint32_t)((uint8_t *)(ptr) - (p)->Base))
#define GET_CTX(p, r) ((CPpmd7_Context *)((p)->Base + (r)))
#define GET_STATE(p, r) ((CPpmd_State *)((p)->Base + (r)))
#define GET_NODE(p, r) ((CPpmd7_Node *)((p)->Base + (r)))

static inline uint32_t state_get_succ(const CPpmd_State *s) {
    return (uint32_t)s->SuccessorLow | ((uint32_t)s->SuccessorHigh << 16);
}
static inline void state_set_succ(CPpmd_State *s, uint32_t v) {
    s->SuccessorLow  = (uint16_t)(v & 0xFFFFu);
    s->SuccessorHigh = (uint16_t)(v >> 16);
}
static inline uint32_t ctx_get_stats(const CPpmd7_Context *c) {
    return (uint32_t)c->u.s.StatsLow | ((uint32_t)c->u.s.StatsHigh << 16);
}
static inline void ctx_set_stats(CPpmd7_Context *c, uint32_t v) {
    c->u.s.StatsLow  = (uint16_t)(v & 0xFFFFu);
    c->u.s.StatsHigh = (uint16_t)(v >> 16);
}

typedef struct {
    uint32_t MinContext;
    uint32_t MaxContext;
    uint32_t FoundState;
    uint32_t OrderFall;
    uint32_t InitEsc;
    uint32_t PrevSuccess;
    uint32_t MaxOrder;
    uint32_t HiBitsFlag;
    int32_t  RunLength;
    int32_t  InitRL;

    uint32_t Size;
    uint32_t GlueCount;
    uint8_t *Base;
    uint32_t LoUnit;
    uint32_t HiUnit;
    uint32_t Text;
    uint32_t UnitsStart;

    uint32_t FreeList[PPMD_NUM_INDEXES];
    uint8_t  Indx2Units[PPMD_NUM_INDEXES];
    uint8_t  Units2Indx[128];

    uint8_t  NS2Indx[256];
    uint8_t  NS2BSIndx[256];
    uint8_t  HB2Flag[256];
    uint8_t  EscCount;
    uint8_t  CharMask[256];

    CPpmd_See DummySee;
    CPpmd_See See[25][16];
    uint16_t  BinSumm[128][64];
    uint32_t  SuccStack[PPMD7_MAX_ORDER + 1];
    CPpmd_State *SymList[256];
} CPpmd7;

static const uint8_t kExpEscape[16] = { 25, 14, 9, 7, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2, 2 };
static const uint16_t kInitBinEsc[8] = { 0x3CDD, 0x1F3F, 0x59BF, 0x48F3, 0x64A1, 0x5ABC, 0x6632, 0x6051 };

static void ppmd7_construct(CPpmd7 *p) {
    uint32_t i, k, m;
    memset(p, 0, sizeof(*p));

    for (i = 0, k = 0; i < PPMD_N1; i++, k += 1) p->Indx2Units[i] = (uint8_t)k + 1;
    for (k = 4; i < PPMD_N1 + PPMD_N2; i++, k += 2) p->Indx2Units[i] = (uint8_t)(k + 2);
    for (k = 12; i < PPMD_N1 + PPMD_N2 + PPMD_N3; i++, k += 3) p->Indx2Units[i] = (uint8_t)(k + 3);
    for (k = 24; i < PPMD_NUM_INDEXES; i++, k += 4) p->Indx2Units[i] = (uint8_t)(k + 4);

    for (k = 0, i = 0; k < 128; k++) {
        if (p->Indx2Units[i] < k + 1) i++;
        p->Units2Indx[k] = (uint8_t)i;
    }

    p->NS2BSIndx[0] = 0 << 1;
    p->NS2BSIndx[1] = 1 << 1;
    memset(p->NS2BSIndx + 2, 2 << 1, 9);
    memset(p->NS2BSIndx + 11, 3 << 1, 256 - 11);

    for (i = 0; i < 3; i++) p->NS2Indx[i] = (uint8_t)i;
    for (m = i, k = 1; i < 256; i++) {
        p->NS2Indx[i] = (uint8_t)m;
        if (--k == 0) {
            m++;
            k = m - 2;
        }
    }

    memset(p->HB2Flag, 0, 0x40);
    memset(p->HB2Flag + 0x40, 8, 256 - 0x40);
}

#ifdef __wasm__
static CPpmd7   g_ppmd_state;
static uint8_t *g_ppmd_buf = NULL;
static uint32_t g_ppmd_cap = 0;
#endif

static int ppmd7_alloc(CPpmd7 *p, uint32_t size) {
    if (size < PPMD7_MIN_MEM || size > PPMD7_MAX_MEM) return 0;
    /* Keep size2 + UNIT_SIZE strictly below power-of-2 size (e.g. 64 MiB) so dlmalloc
       chunk header doesn't spill into the next 64 MiB bucket in WASM linear memory. */
    uint32_t size2 = ((size - UNIT_SIZE * 4u) / UNIT_SIZE) * UNIT_SIZE;
#ifdef __wasm__
    uint32_t need = size2 + UNIT_SIZE;
    if (need > g_ppmd_cap) {
        if (g_ppmd_buf) {
            free(g_ppmd_buf);
            g_ppmd_buf = NULL;
            g_ppmd_cap = 0;
        }
        uint8_t *nb = (uint8_t *)malloc(need);
        if (!nb) return 0;
        g_ppmd_buf = nb;
        g_ppmd_cap = need;
    }
    p->Base = g_ppmd_buf;
#else
    p->Base = (uint8_t *)malloc(size2 + UNIT_SIZE);
    if (!p->Base) return 0;
#endif
    p->Size = size2;
    return 1;
}

static void ppmd7_free(CPpmd7 *p) {
#ifndef __wasm__
    if (p->Base) {
        free(p->Base);
        p->Base = NULL;
    }
#else
    p->Base = NULL;
#endif
    p->Size = 0;
}

static void insert_node(CPpmd7 *p, uint32_t nodeRef, uint32_t indx) {
    CPpmd7_Node *node = GET_NODE(p, nodeRef);
    node->Stamp = 0xFFFFu;
    node->NU    = p->Indx2Units[indx];
    node->Next  = p->FreeList[indx];
    p->FreeList[indx] = nodeRef;
}

static uint32_t remove_node(CPpmd7 *p, uint32_t indx) {
    uint32_t nodeRef = p->FreeList[indx];
    p->FreeList[indx] = GET_NODE(p, nodeRef)->Next;
    return nodeRef;
}

static void split_block(CPpmd7 *p, uint32_t ptrRef, uint32_t oldIndx, uint32_t newIndx) {
    uint32_t nu = (uint32_t)p->Indx2Units[oldIndx] - (uint32_t)p->Indx2Units[newIndx];
    ptrRef += (uint32_t)p->Indx2Units[newIndx] * UNIT_SIZE;
    uint32_t i = p->Units2Indx[nu - 1];
    if (p->Indx2Units[i] != nu) {
        uint32_t k = p->Indx2Units[--i];
        insert_node(p, ptrRef, i);
        ptrRef += k * UNIT_SIZE;
        nu -= k;
    }
    insert_node(p, ptrRef, p->Units2Indx[nu - 1]);
}

static void glue_free_blocks(CPpmd7 *p) {
    /* Sentinel node lives right at p->Size */
    uint32_t headRef = p->Size;
    CPpmd7_Node *head = GET_NODE(p, headRef);
    head->Stamp = 0;
    head->NU    = 0;
    head->Next  = headRef;
    head->Prev  = headRef;

    if (p->LoUnit != p->HiUnit) {
        p->Base[p->LoUnit] = 0;
    }

    uint32_t i;
    for (i = 0; i < PPMD_NUM_INDEXES; i++) {
        uint32_t nu = p->Indx2Units[i];
        uint32_t cur = p->FreeList[i];
        p->FreeList[i] = 0;
        while (cur) {
            CPpmd7_Node *n = GET_NODE(p, cur);
            uint32_t next = n->Next;
            n->Stamp = 0xFFFFu;
            n->NU    = (uint16_t)nu;
            /* Insert after head */
            uint32_t hnext = head->Next;
            n->Next = hnext;
            n->Prev = headRef;
            GET_NODE(p, hnext)->Prev = cur;
            head->Next = cur;
            cur = next;
        }
    }

    /* Coalesce adjacent free blocks */
    uint32_t cur = head->Next;
    while (cur != headRef) {
        CPpmd7_Node *n = GET_NODE(p, cur);
        uint32_t nu = n->NU;
        for (;;) {
            uint32_t adjRef = cur + nu * UNIT_SIZE;
            if (adjRef >= p->HiUnit) break;
            CPpmd7_Node *adj = GET_NODE(p, adjRef);
            if (adj->Stamp != 0xFFFFu || nu + adj->NU >= 0x10000u) break;
            /* Unlink adj */
            GET_NODE(p, adj->Prev)->Next = adj->Next;
            GET_NODE(p, adj->Next)->Prev = adj->Prev;
            adj->Stamp = 0;
            nu += adj->NU;
        }
        n->NU = (uint16_t)nu;
        cur = n->Next;
    }

    /* Re-populate FreeList */
    cur = head->Next;
    while (cur != headRef) {
        CPpmd7_Node *n = GET_NODE(p, cur);
        uint32_t next = n->Next;
        uint32_t nu = n->NU;
        uint32_t r  = cur;
        while (nu > 128) {
            insert_node(p, r, PPMD_NUM_INDEXES - 1);
            r  += 128u * UNIT_SIZE;
            nu -= 128u;
        }
        uint32_t idx = p->Units2Indx[nu - 1];
        if (p->Indx2Units[idx] != nu) {
            uint32_t k = p->Indx2Units[--idx];
            insert_node(p, r, idx);
            r  += k * UNIT_SIZE;
            nu -= k;
        }
        insert_node(p, r, p->Units2Indx[nu - 1]);
        cur = next;
    }
    p->GlueCount = 1u << 13;
}

static uint32_t alloc_units_rare(CPpmd7 *p, uint32_t indx) {
    if (p->GlueCount == 0) {
        glue_free_blocks(p);
        if (p->FreeList[indx] != 0) return remove_node(p, indx);
    }
    uint32_t i = indx;
    do {
        if (++i == PPMD_NUM_INDEXES) {
            uint32_t numBytes = (uint32_t)p->Indx2Units[indx] * UNIT_SIZE;
            p->GlueCount--;
            return (p->UnitsStart - p->Text > numBytes) ? (p->UnitsStart -= numBytes) : 0u;
        }
    } while (p->FreeList[i] == 0);
    uint32_t ret = remove_node(p, i);
    split_block(p, ret, i, indx);
    return ret;
}

static uint32_t alloc_units(CPpmd7 *p, uint32_t nu) {
    uint32_t indx = p->Units2Indx[nu - 1];
    if (p->FreeList[indx] != 0) return remove_node(p, indx);
    uint32_t ret = p->LoUnit;
    uint32_t nextLo = ret + (uint32_t)p->Indx2Units[indx] * UNIT_SIZE;
    if (nextLo <= p->HiUnit) {
        p->LoUnit = nextLo;
        return ret;
    }
    return alloc_units_rare(p, indx);
}

static uint32_t alloc_context(CPpmd7 *p) {
    if (p->HiUnit != p->LoUnit) {
        p->HiUnit -= UNIT_SIZE;
        return p->HiUnit;
    }
    if (p->FreeList[0] != 0) return remove_node(p, 0);
    return alloc_units_rare(p, 0);
}

static uint32_t expand_units(CPpmd7 *p, uint32_t oldRef, uint32_t oldNU) {
    uint32_t i0 = p->Units2Indx[oldNU - 1];
    uint32_t i1 = p->Units2Indx[oldNU];
    if (i0 == i1) return oldRef;
    uint32_t ptrRef = alloc_units(p, oldNU + 1);
    if (ptrRef != 0) {
        memcpy(p->Base + ptrRef, p->Base + oldRef, oldNU * UNIT_SIZE);
        insert_node(p, oldRef, i0);
    }
    return ptrRef;
}

static uint32_t shrink_units(CPpmd7 *p, uint32_t oldRef, uint32_t oldNU, uint32_t newNU) {
    uint32_t i0 = p->Units2Indx[oldNU - 1];
    uint32_t i1 = p->Units2Indx[newNU - 1];
    if (i0 == i1) return oldRef;
    if (p->FreeList[i1] != 0) {
        uint32_t ptrRef = remove_node(p, i1);
        memcpy(p->Base + ptrRef, p->Base + oldRef, newNU * UNIT_SIZE);
        insert_node(p, oldRef, i0);
        return ptrRef;
    }
    split_block(p, oldRef, i0, i1);
    return oldRef;
}

static void restart_model(CPpmd7 *p) {
    memset(p->FreeList, 0, sizeof(p->FreeList));
    /* Offset 0 is reserved as NULL ref; PText starts at UNIT_SIZE (12) */
    uint32_t size2 = ((p->Size / 8u) / UNIT_SIZE) * 7u * UNIT_SIZE;
    p->Text       = UNIT_SIZE;
    p->HiUnit     = p->Size;
    p->LoUnit     = p->Size - size2;
    p->UnitsStart = p->LoUnit;
    p->GlueCount  = 0;

    p->OrderFall = p->MaxOrder;
    p->RunLength = p->InitRL = -(int32_t)((p->MaxOrder < 12) ? p->MaxOrder : 12) - 1;
    p->PrevSuccess = 0;
    p->EscCount    = 1;
    memset(p->CharMask, 0, sizeof(p->CharMask));

    p->HiUnit -= UNIT_SIZE;
    p->MaxContext = p->MinContext = p->HiUnit;
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    mc->Suffix   = 0;
    mc->NumStats = 256;
    mc->u.s.SummFreq = 257;
    uint32_t statsRef = p->LoUnit;
    p->LoUnit += ((256u / 2u) * UNIT_SIZE);
    ctx_set_stats(mc, statsRef);
    p->FoundState = statsRef;

    CPpmd_State *st = GET_STATE(p, statsRef);
    uint32_t i, k;
    for (i = 0; i < 256; i++) {
        st[i].Symbol = (uint8_t)i;
        st[i].Freq   = 1;
        state_set_succ(&st[i], 0);
    }

    for (i = 0; i < 128; i++) {
        for (k = 0; k < 8; k++) {
            uint16_t val = (uint16_t)(PPMD_BIN_SCALE - kInitBinEsc[k] / (i + 2));
            for (uint32_t m = 0; m < 64; m += 8) {
                p->BinSumm[i][k + m] = val;
            }
        }
    }

    for (i = 0; i < 25; i++) {
        uint16_t summ = (uint16_t)((5 * i + 10) << (PPMD_PERIOD_BITS - 4));
        for (k = 0; k < 16; k++) {
            p->See[i][k].Summ  = summ;
            p->See[i][k].Shift = PPMD_PERIOD_BITS - 4;
            p->See[i][k].Count = 4;
        }
    }
    p->DummySee.Summ  = 0;
    p->DummySee.Shift = PPMD_PERIOD_BITS;
    p->DummySee.Count = 64;
}

static void ppmd7_init(CPpmd7 *p, uint32_t maxOrder) {
    p->MaxOrder = maxOrder;
    restart_model(p);
}

static CPpmd_See *make_esc_freq(CPpmd7 *p, uint32_t numMasked, uint32_t *escFreq) {
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    uint32_t nonMasked = (uint32_t)mc->NumStats - numMasked;
    if (mc->NumStats != 256) {
        CPpmd7_Context *suf = GET_CTX(p, mc->Suffix);
        uint32_t i1 = p->NS2Indx[nonMasked - 1];
        uint32_t i2 = (uint32_t)(nonMasked < (uint32_t)suf->NumStats - mc->NumStats)
                    + 2u * (uint32_t)(mc->u.s.SummFreq < 11u * mc->NumStats)
                    + 4u * (uint32_t)(numMasked > nonMasked)
                    + p->HiBitsFlag;
        CPpmd_See *see = &p->See[i1][i2];
        uint32_t r = see->Summ >> see->Shift;
        see->Summ = (uint16_t)(see->Summ - r);
        *escFreq = r + (r == 0);
        return see;
    } else {
        *escFreq = 1;
        return &p->DummySee;
    }
}

static void see_update(CPpmd_See *s) {
    if (s->Shift < PPMD_PERIOD_BITS && --s->Count == 0) {
        s->Summ <<= 1;
        s->Count = (uint8_t)(3u << s->Shift++);
    }
}

static void swap_states(CPpmd_State *a, CPpmd_State *b) {
    CPpmd_State tmp = *a;
    *a = *b;
    *b = tmp;
}

static void rescale(CPpmd7 *p) {
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    uint32_t statsRef = ctx_get_stats(mc);
    CPpmd_State *stats = GET_STATE(p, statsRef);
    CPpmd_State *found = GET_STATE(p, p->FoundState);

    /* Move FoundState to front */
    CPpmd_State tmp = *found;
    for (CPpmd_State *s = found; s != stats; s--) s[0] = s[-1];
    stats[0] = tmp;

    uint32_t escFreq = mc->u.s.SummFreq - stats[0].Freq;
    stats[0].Freq = (uint8_t)(stats[0].Freq + 4);
    uint32_t adder = (p->OrderFall != 0) ? 1u : 0u;
    stats[0].Freq = (uint8_t)((stats[0].Freq + adder) >> 1);
    uint32_t sumFreq = stats[0].Freq;

    uint32_t i = (uint32_t)mc->NumStats - 1;
    uint32_t idx = 1;
    do {
        escFreq -= stats[idx].Freq;
        stats[idx].Freq = (uint8_t)((stats[idx].Freq + adder) >> 1);
        sumFreq += stats[idx].Freq;
        if (stats[idx].Freq > stats[idx - 1].Freq) {
            CPpmd_State t = stats[idx];
            uint32_t j = idx;
            do {
                stats[j] = stats[j - 1];
                j--;
            } while (j > 0 && t.Freq > stats[j - 1].Freq);
            stats[j] = t;
        }
        idx++;
    } while (--i != 0);

    if (stats[mc->NumStats - 1].Freq == 0) {
        uint32_t numZeros = 0;
        do {
            numZeros++;
        } while (stats[mc->NumStats - 1 - numZeros].Freq == 0);
        escFreq += numZeros;
        uint32_t oldNS = mc->NumStats;
        uint32_t newNS = oldNS - numZeros;
        mc->NumStats = (uint16_t)newNS;
        if (newNS == 1) {
            CPpmd_State s0 = stats[0];
            do {
                s0.Freq = (uint8_t)(s0.Freq - (s0.Freq >> 1));
                escFreq >>= 1;
            } while (escFreq > 1);
            insert_node(p, statsRef, p->Units2Indx[((oldNS + 1u) >> 1) - 1]);
            mc->u.OneState = s0;
            p->FoundState = PTR_TO_REF(p, &mc->u.OneState);
            return;
        }
        uint32_t n0 = (oldNS + 1u) >> 1;
        uint32_t n1 = (newNS + 1u) >> 1;
        if (n0 != n1) {
            statsRef = shrink_units(p, statsRef, n0, n1);
            ctx_set_stats(mc, statsRef);
        }
    }
    mc->u.s.SummFreq = (uint16_t)(sumFreq + escFreq - (escFreq >> 1));
    p->FoundState = statsRef;
}

static uint32_t create_successors(CPpmd7 *p, int skip) {
    CPpmd_State upState;
    uint32_t cRef = p->MinContext;
    uint32_t upBranch = state_get_succ(GET_STATE(p, p->FoundState));
    uint32_t *ps = p->SuccStack;
    uint32_t numPs = 0;

    if (!skip) {
        ps[numPs++] = p->FoundState;
    }

    while (GET_CTX(p, cRef)->Suffix != 0) {
        uint32_t sRef;
        cRef = GET_CTX(p, cRef)->Suffix;
        CPpmd7_Context *c = GET_CTX(p, cRef);
        if (c->NumStats != 1) {
            uint8_t sym = GET_STATE(p, p->FoundState)->Symbol;
            CPpmd_State *s = GET_STATE(p, ctx_get_stats(c));
            while (s->Symbol != sym) s++;
            sRef = PTR_TO_REF(p, s);
        } else {
            sRef = PTR_TO_REF(p, &c->u.OneState);
        }
        uint32_t succ = state_get_succ(GET_STATE(p, sRef));
        if (succ != upBranch) {
            cRef = succ;
            if (numPs == 0) return cRef;
            break;
        }
        ps[numPs++] = sRef;
    }

    upState.Symbol = p->Base[upBranch];
    state_set_succ(&upState, upBranch + 1);
    if (GET_CTX(p, cRef)->NumStats == 1) {
        upState.Freq = GET_CTX(p, cRef)->u.OneState.Freq;
    } else {
        CPpmd7_Context *c = GET_CTX(p, cRef);
        CPpmd_State *s = GET_STATE(p, ctx_get_stats(c));
        while (s->Symbol != upState.Symbol) s++;
        uint32_t cf = (uint32_t)s->Freq - 1u;
        uint32_t s0 = (uint32_t)c->u.s.SummFreq - (uint32_t)c->NumStats - cf;
        upState.Freq = (uint8_t)(1u + ((2u * cf <= s0) ? (uint32_t)(5u * cf > s0) : ((2u * cf + 3u * s0 - 1u) / (2u * s0))));
    }

    do {
        uint32_t newCtxRef = alloc_context(p);
        if (newCtxRef == 0) return 0;
        CPpmd7_Context *nc = GET_CTX(p, newCtxRef);
        nc->NumStats   = 1;
        nc->u.OneState = upState;
        nc->Suffix     = cRef;
        cRef = newCtxRef;
        state_set_succ(GET_STATE(p, ps[--numPs]), cRef);
    } while (numPs != 0);

    return cRef;
}

static void update_model(CPpmd7 *p) {
    uint32_t maxSucc = state_get_succ(GET_STATE(p, p->FoundState));
    uint32_t cRef = GET_CTX(p, p->MinContext)->Suffix;
    uint32_t fFreq = GET_STATE(p, p->FoundState)->Freq;
    uint8_t  fSym  = GET_STATE(p, p->FoundState)->Symbol;

    if (fFreq < MAX_FREQ / 4 && cRef != 0) {
        CPpmd7_Context *c = GET_CTX(p, cRef);
        if (c->NumStats != 1) {
            CPpmd_State *s = GET_STATE(p, ctx_get_stats(c));
            if (s->Symbol != fSym) {
                do { s++; } while (s->Symbol != fSym);
                if (s[0].Freq >= s[-1].Freq) {
                    swap_states(&s[0], &s[-1]);
                    s--;
                }
            }
            if (s->Freq < MAX_FREQ - 9) {
                s->Freq = (uint8_t)(s->Freq + 2);
                c->u.s.SummFreq = (uint16_t)(c->u.s.SummFreq + 2);
            }
        } else {
            CPpmd_State *s = &c->u.OneState;
            if (s->Freq < 32) s->Freq++;
        }
    }

    if (p->OrderFall == 0) {
        uint32_t nc = create_successors(p, 1);
        state_set_succ(GET_STATE(p, p->FoundState), nc);
        p->MinContext = p->MaxContext = nc;
        if (nc == 0) restart_model(p);
        return;
    }

    p->Base[p->Text++] = fSym;
    uint32_t successor = p->Text;
    if (p->Text >= p->UnitsStart) {
        restart_model(p);
        return;
    }

    if (maxSucc != 0) {
        if (maxSucc <= p->Text) {
            maxSucc = create_successors(p, 0);
            if (maxSucc == 0) {
                restart_model(p);
                return;
            }
        }
        if (--p->OrderFall == 0) {
            successor = maxSucc;
            if (p->MaxContext != p->MinContext) p->Text--;
        }
    } else {
        state_set_succ(GET_STATE(p, p->FoundState), successor);
        maxSucc = p->MinContext;
    }

    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    uint32_t ns  = mc->NumStats;
    uint32_t s0  = (uint32_t)mc->u.s.SummFreq - ns - (fFreq - 1u);

    for (cRef = p->MaxContext; cRef != p->MinContext; cRef = GET_CTX(p, cRef)->Suffix) {
        CPpmd7_Context *c = GET_CTX(p, cRef);
        uint32_t ns1 = c->NumStats;
        if (ns1 != 1) {
            if ((ns1 & 1u) == 0) {
                uint32_t oldStats = ctx_get_stats(c);
                uint32_t newStats = expand_units(p, oldStats, ns1 >> 1);
                if (newStats == 0) {
                    restart_model(p);
                    return;
                }
                ctx_set_stats(c, newStats);
            }
            c->u.s.SummFreq = (uint16_t)(c->u.s.SummFreq + (uint16_t)((2u * ns1 < ns) ? 1u : 0u)
                + (uint16_t)(2u * ((4u * ns1 <= ns) && (c->u.s.SummFreq <= 8u * ns1))));
        } else {
            uint32_t statsRef = alloc_units(p, 1);
            if (statsRef == 0) {
                restart_model(p);
                return;
            }
            CPpmd_State *s0p = GET_STATE(p, statsRef);
            *s0p = c->u.OneState;
            ctx_set_stats(c, statsRef);
            if (s0p->Freq < MAX_FREQ / 4 - 1) s0p->Freq = (uint8_t)(s0p->Freq << 1);
            else s0p->Freq = MAX_FREQ - 4;
            c->u.s.SummFreq = (uint16_t)(s0p->Freq + p->InitEsc + (uint32_t)(ns > 3));
        }
        uint32_t cf = 2u * fFreq * ((uint32_t)c->u.s.SummFreq + 6u);
        uint32_t sf = s0 + (uint32_t)c->u.s.SummFreq;
        uint32_t freq;
        if (cf < 6u * sf) {
            freq = 1u + (uint32_t)(cf > sf) + (uint32_t)(cf >= 4u * sf);
            c->u.s.SummFreq = (uint16_t)(c->u.s.SummFreq + 3);
        } else {
            freq = 4u + (uint32_t)(cf >= 9u * sf) + (uint32_t)(cf >= 12u * sf) + (uint32_t)(cf >= 15u * sf);
            c->u.s.SummFreq = (uint16_t)(c->u.s.SummFreq + freq);
        }
        CPpmd_State *newSt = GET_STATE(p, ctx_get_stats(c)) + ns1;
        state_set_succ(newSt, successor);
        newSt->Symbol = fSym;
        newSt->Freq   = (uint8_t)freq;
        c->NumStats   = (uint16_t)(ns1 + 1);
    }
    p->MaxContext = p->MinContext = maxSucc;
}

static void update1(CPpmd7 *p, uint32_t sRef) {
    p->FoundState = sRef;
    CPpmd_State *s = GET_STATE(p, sRef);
    s->Freq = (uint8_t)(s->Freq + 4);
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    mc->u.s.SummFreq = (uint16_t)(mc->u.s.SummFreq + 4);
    if (s[0].Freq > s[-1].Freq) {
        swap_states(&s[0], &s[-1]);
        p->FoundState = PTR_TO_REF(p, &s[-1]);
        if (s[-1].Freq > MAX_FREQ) rescale(p);
    }
}

static void update1_0(CPpmd7 *p) {
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    CPpmd_State *s = GET_STATE(p, p->FoundState);
    p->PrevSuccess = (2u * s->Freq > mc->u.s.SummFreq) ? 1u : 0u;
    p->RunLength  += (int32_t)p->PrevSuccess;
    mc->u.s.SummFreq = (uint16_t)(mc->u.s.SummFreq + 4);
    s->Freq = (uint8_t)(s->Freq + 4);
    if (s->Freq > MAX_FREQ) rescale(p);
}

static void update_bin(CPpmd7 *p) {
    CPpmd_State *s = GET_STATE(p, p->FoundState);
    s->Freq = (uint8_t)(s->Freq + (uint8_t)(s->Freq < 128));
    p->PrevSuccess = 1;
    p->RunLength++;
}

static void update2(CPpmd7 *p, uint32_t sRef) {
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    p->FoundState = sRef;
    CPpmd_State *s = GET_STATE(p, sRef);
    s->Freq = (uint8_t)(s->Freq + 4);
    mc->u.s.SummFreq = (uint16_t)(mc->u.s.SummFreq + 4);
    if (s->Freq > MAX_FREQ) rescale(p);
    p->EscCount++;
    p->RunLength = p->InitRL;
}

static void next_context(CPpmd7 *p) {
    uint32_t succ = state_get_succ(GET_STATE(p, p->FoundState));
    if (p->OrderFall == 0 && succ > p->Text) {
        p->MinContext = p->MaxContext = succ;
    } else {
        update_model(p);
    }
}

static uint16_t *get_bin_summ(CPpmd7 *p) {
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    CPpmd_State *rs = &mc->u.OneState;
    CPpmd7_Context *suf = GET_CTX(p, mc->Suffix);
    p->HiBitsFlag = p->HB2Flag[GET_STATE(p, p->FoundState)->Symbol];
    uint32_t idx2 = p->PrevSuccess
                  + p->NS2BSIndx[(uint32_t)suf->NumStats - 1]
                  + p->HiBitsFlag
                  + 2u * p->HB2Flag[rs->Symbol]
                  + (((uint32_t)p->RunLength >> 26) & 0x20u);
    return &p->BinSumm[(uint32_t)rs->Freq - 1][idx2];
}

static void clear_mask(CPpmd7 *p) {
    p->EscCount = 1;
    memset(p->CharMask, 0, sizeof(p->CharMask));
}

/* =========================== RANGE DECODER =========================== */

typedef struct {
    const uint8_t *In;
    uint32_t       InLen;
    uint32_t       InPos;
    uint32_t       Range;
    uint32_t       Code;
    int            Error;
} CRangeDec;

static inline uint8_t rdec_byte(CRangeDec *r) {
    if (r->InPos < r->InLen) return r->In[r->InPos++];
    r->Error = 1;
    return 0;
}

static int rdec_init(CRangeDec *r, const uint8_t *in, uint32_t inLen) {
    if (inLen < 5) return 0;
    r->In    = in;
    r->InLen = inLen;
    r->InPos = 0;
    r->Range = 0xFFFFFFFFu;
    r->Code  = 0;
    r->Error = 0;
    if (rdec_byte(r) != 0) return 0; /* 7-Zip Ppmd7z first byte is always 0 */
    for (int i = 0; i < 4; i++) {
        r->Code = (r->Code << 8) | rdec_byte(r);
    }
    return 1;
}

static inline uint32_t rdec_get_thresh(CRangeDec *r, uint32_t total) {
    uint32_t step = r->Range / total;
    if (!step) {
        r->Error = 1;
        return total;
    }
    r->Range = step;
    return r->Code / step;
}

static inline void rdec_decode(CRangeDec *r, uint32_t start, uint32_t size) {
    r->Code  -= start * r->Range;
    r->Range *= size;
    while (r->Range < K_TOP_VALUE) {
        r->Range <<= 8;
        r->Code = (r->Code << 8) | rdec_byte(r);
    }
}

static inline uint32_t rdec_decode_bit(CRangeDec *r, uint32_t size0) {
    uint32_t newBound = (r->Range >> (PPMD_INT_BITS + PPMD_PERIOD_BITS)) * size0;
    uint32_t bit;
    if (r->Code < newBound) {
        bit = 0;
        r->Range = newBound;
    } else {
        bit = 1;
        r->Code  -= newBound;
        r->Range -= newBound;
    }
    while (r->Range < K_TOP_VALUE) {
        r->Range <<= 8;
        r->Code = (r->Code << 8) | rdec_byte(r);
    }
    return bit;
}

static int ppmd7_decode_symbol(CPpmd7 *p, CRangeDec *rc) {
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    if (mc->NumStats != 1) {
        CPpmd_State *s = GET_STATE(p, ctx_get_stats(mc));
        uint32_t count = rdec_get_thresh(rc, mc->u.s.SummFreq);
        uint32_t hiCnt = s->Freq;
        if (count < hiCnt) {
            rdec_decode(rc, 0, s->Freq);
            p->FoundState = PTR_TO_REF(p, s);
            uint8_t sym = s->Symbol;
            update1_0(p);
            next_context(p);
            return sym;
        }
        p->PrevSuccess = 0;
        uint32_t i = (uint32_t)mc->NumStats - 1;
        do {
            s++;
            hiCnt += s->Freq;
            if (hiCnt > count) {
                rdec_decode(rc, hiCnt - s->Freq, s->Freq);
                uint8_t sym = s->Symbol;
                update1(p, PTR_TO_REF(p, s));
                next_context(p);
                return sym;
            }
        } while (--i != 0);
        if (count >= mc->u.s.SummFreq) return -2;
        p->HiBitsFlag = p->HB2Flag[GET_STATE(p, p->FoundState)->Symbol];
        rdec_decode(rc, hiCnt, (uint32_t)mc->u.s.SummFreq - hiCnt);
        p->CharMask[s->Symbol] = p->EscCount;
        i = (uint32_t)mc->NumStats - 1;
        do {
            s--;
            p->CharMask[s->Symbol] = p->EscCount;
        } while (--i != 0);
    } else {
        uint16_t *prob = get_bin_summ(p);
        if (rdec_decode_bit(rc, *prob) == 0) {
            *prob = (uint16_t)PPMD_UPDATE_PROB_0(*prob);
            CPpmd_State *rs = &mc->u.OneState;
            p->FoundState = PTR_TO_REF(p, rs);
            uint8_t sym = rs->Symbol;
            update_bin(p);
            next_context(p);
            return sym;
        }
        *prob = (uint16_t)PPMD_UPDATE_PROB_1(*prob);
        p->InitEsc = kExpEscape[*prob >> 10];
        p->CharMask[mc->u.OneState.Symbol] = p->EscCount;
        p->PrevSuccess = 0;
    }

    for (;;) {
        uint32_t numMasked = GET_CTX(p, p->MinContext)->NumStats;
        do {
            p->OrderFall++;
            uint32_t sufRef = GET_CTX(p, p->MinContext)->Suffix;
            if (sufRef == 0) return -1;
            p->MinContext = sufRef;
        } while (GET_CTX(p, p->MinContext)->NumStats == numMasked);

        mc = GET_CTX(p, p->MinContext);
        uint32_t escFreq;
        CPpmd_See *see = make_esc_freq(p, numMasked, &escFreq);
        CPpmd_State *s = GET_STATE(p, ctx_get_stats(mc));
        CPpmd_State **ps = p->SymList;
        uint32_t psCount = 0;
        uint32_t sum = 0;
        uint32_t i = mc->NumStats;
        do {
            uint8_t sym = s->Symbol;
            if (p->CharMask[sym] != p->EscCount) {
                sum += s->Freq;
                ps[psCount++] = s;
            }
            s++;
        } while (--i != 0);

        uint32_t total = sum + escFreq;
        uint32_t count = rdec_get_thresh(rc, total);
        if (count < sum) {
            uint32_t hiCnt = 0;
            uint32_t k = 0;
            do {
                hiCnt += ps[k]->Freq;
            } while (hiCnt <= count && ++k < psCount);
            CPpmd_State *hit = ps[k];
            rdec_decode(rc, hiCnt - hit->Freq, hit->Freq);
            see_update(see);
            uint8_t sym = hit->Symbol;
            update2(p, PTR_TO_REF(p, hit));
            next_context(p);
            return sym;
        }
        if (count >= total) return -2;
        rdec_decode(rc, sum, escFreq);
        see->Summ = (uint16_t)(see->Summ + total);
        for (uint32_t k = 0; k < psCount; k++) {
            p->CharMask[ps[k]->Symbol] = p->EscCount;
        }
    }
}

#ifdef __wasm__
__attribute__((export_name("ppmd7_decode")))
#endif
int32_t ppmd7_decode(const uint8_t *in_ptr, uint32_t in_len,
                     uint8_t *out_ptr, uint32_t out_len,
                     uint32_t order, uint32_t mem_bytes) {
    if (order < PPMD7_MIN_ORDER || order > PPMD7_MAX_ORDER) return -1;
    if (mem_bytes < PPMD7_MIN_MEM || mem_bytes > PPMD7_MAX_MEM) return -1;
    if (out_len > 0x7FFFFFFFu) return -1;
    if (out_len == 0) return (in_len == 0) ? 0 : -3;
    if (!in_ptr || !out_ptr) return -2;

    CRangeDec rc;
    if (!rdec_init(&rc, in_ptr, in_len)) return -3;

#ifdef __wasm__
    CPpmd7 *p = &g_ppmd_state;
#else
    CPpmd7 *p = (CPpmd7 *)malloc(sizeof(CPpmd7));
    if (!p) return -4;
#endif
    ppmd7_construct(p);
    if (!ppmd7_alloc(p, mem_bytes)) {
#ifndef __wasm__
        free(p);
#endif
        return -5;
    }
    ppmd7_init(p, order);

    for (uint32_t i = 0; i < out_len; i++) {
        int sym = ppmd7_decode_symbol(p, &rc);
        if (sym < 0 || rc.Error) {
            ppmd7_free(p);
#ifndef __wasm__
            free(p);
#endif
            return sym < 0 ? (-10 + sym) : -6;
        }
        out_ptr[i] = (uint8_t)sym;
        if (p->EscCount == 0) clear_mask(p);
    }
    if (in_len - rc.InPos > 5u) {
        ppmd7_free(p);
#ifndef __wasm__
        free(p);
#endif
        return -7;
    }

    ppmd7_free(p);
#ifndef __wasm__
    free(p);
#endif
    return (int32_t)out_len;
}

#ifndef __wasm__
/* =========================== RANGE ENCODER (HOST ONLY) =========================== */

typedef struct {
    uint8_t *Out;
    size_t   OutCap;
    size_t   OutLen;
    uint64_t Low;
    uint32_t Range;
    uint8_t  Cache;
    uint64_t CacheSize;
    int      Oom;
} CRangeEnc;

static inline void renc_put(CRangeEnc *r, uint8_t b) {
    if (r->OutLen >= r->OutCap) {
        size_t ncap = r->OutCap ? (r->OutCap * 2) : 65536;
        uint8_t *nb = (uint8_t *)realloc(r->Out, ncap);
        if (!nb) { r->Oom = 1; return; }
        r->Out = nb;
        r->OutCap = ncap;
    }
    r->Out[r->OutLen++] = b;
}

static void renc_shift_low(CRangeEnc *r) {
    if ((uint32_t)r->Low < 0xFF000000u || (uint32_t)(r->Low >> 32) != 0) {
        uint8_t temp = r->Cache;
        do {
            renc_put(r, (uint8_t)(temp + (uint8_t)(r->Low >> 32)));
            temp = 0xFFu;
        } while (--r->CacheSize != 0);
        r->Cache = (uint8_t)((uint32_t)r->Low >> 24);
    }
    r->CacheSize++;
    r->Low = (uint64_t)((uint32_t)r->Low << 8);
}

static void renc_init(CRangeEnc *r, size_t initCap) {
    r->Out       = (uint8_t *)malloc(initCap ? initCap : 65536);
    r->OutCap    = r->Out ? (initCap ? initCap : 65536) : 0;
    r->OutLen    = 0;
    r->Low       = 0;
    r->Range     = 0xFFFFFFFFu;
    r->Cache     = 0;
    r->CacheSize = 1;
    r->Oom       = r->Out ? 0 : 1;
}

static inline void renc_encode(CRangeEnc *r, uint32_t start, uint32_t size, uint32_t total) {
    r->Range /= total;
    r->Low   += (uint64_t)start * r->Range;
    r->Range *= size;
    while (r->Range < K_TOP_VALUE) {
        r->Range <<= 8;
        renc_shift_low(r);
    }
}

static inline void renc_encode_bit_0(CRangeEnc *r, uint32_t size0) {
    r->Range = (r->Range >> (PPMD_INT_BITS + PPMD_PERIOD_BITS)) * size0;
    while (r->Range < K_TOP_VALUE) {
        r->Range <<= 8;
        renc_shift_low(r);
    }
}

static inline void renc_encode_bit_1(CRangeEnc *r, uint32_t size0) {
    uint32_t newBound = (r->Range >> (PPMD_INT_BITS + PPMD_PERIOD_BITS)) * size0;
    r->Low   += newBound;
    r->Range -= newBound;
    while (r->Range < K_TOP_VALUE) {
        r->Range <<= 8;
        renc_shift_low(r);
    }
}

static void renc_flush(CRangeEnc *r) {
    for (int i = 0; i < 5; i++) renc_shift_low(r);
}

static void ppmd7_encode_symbol(CPpmd7 *p, CRangeEnc *rc, int symbol) {
    CPpmd7_Context *mc = GET_CTX(p, p->MinContext);
    if (mc->NumStats != 1) {
        CPpmd_State *s = GET_STATE(p, ctx_get_stats(mc));
        if (s->Symbol == symbol) {
            renc_encode(rc, 0, s->Freq, mc->u.s.SummFreq);
            p->FoundState = PTR_TO_REF(p, s);
            update1_0(p);
            next_context(p);
            return;
        }
        p->PrevSuccess = 0;
        uint32_t sum = s->Freq;
        uint32_t i = (uint32_t)mc->NumStats - 1;
        do {
            s++;
            if (s->Symbol == symbol) {
                renc_encode(rc, sum, s->Freq, mc->u.s.SummFreq);
                update1(p, PTR_TO_REF(p, s));
                next_context(p);
                return;
            }
            sum += s->Freq;
        } while (--i != 0);
        p->HiBitsFlag = p->HB2Flag[GET_STATE(p, p->FoundState)->Symbol];
        p->CharMask[s->Symbol] = p->EscCount;
        i = (uint32_t)mc->NumStats - 1;
        do {
            s--;
            p->CharMask[s->Symbol] = p->EscCount;
        } while (--i != 0);
        renc_encode(rc, sum, (uint32_t)mc->u.s.SummFreq - sum, mc->u.s.SummFreq);
    } else {
        uint16_t *prob = get_bin_summ(p);
        CPpmd_State *rs = &mc->u.OneState;
        if (rs->Symbol == symbol) {
            renc_encode_bit_0(rc, *prob);
            *prob = (uint16_t)PPMD_UPDATE_PROB_0(*prob);
            p->FoundState = PTR_TO_REF(p, rs);
            update_bin(p);
            next_context(p);
            return;
        }
        renc_encode_bit_1(rc, *prob);
        *prob = (uint16_t)PPMD_UPDATE_PROB_1(*prob);
        p->InitEsc = kExpEscape[*prob >> 10];
        p->CharMask[rs->Symbol] = p->EscCount;
        p->PrevSuccess = 0;
    }

    for (;;) {
        uint32_t numMasked = GET_CTX(p, p->MinContext)->NumStats;
        do {
            p->OrderFall++;
            uint32_t sufRef = GET_CTX(p, p->MinContext)->Suffix;
            if (sufRef == 0) return; /* EOF (unreachable for bytes 0..255) */
            p->MinContext = sufRef;
        } while (GET_CTX(p, p->MinContext)->NumStats == numMasked);

        mc = GET_CTX(p, p->MinContext);
        uint32_t escFreq;
        CPpmd_See *see = make_esc_freq(p, numMasked, &escFreq);
        CPpmd_State *s = GET_STATE(p, ctx_get_stats(mc));
        uint32_t sum = 0;
        uint32_t i = mc->NumStats;
        CPpmd_State *found = NULL;
        uint32_t foundLow = 0;
        do {
            uint8_t cur = s->Symbol;
            if (cur == symbol) {
                found = s;
                foundLow = sum;
                /* Finish summing remaining unmasked symbols */
                sum += s->Freq;
                while (--i != 0) {
                    s++;
                    if (p->CharMask[s->Symbol] != p->EscCount) sum += s->Freq;
                }
                break;
            }
            if (p->CharMask[cur] != p->EscCount) sum += s->Freq;
            s++;
        } while (--i != 0);

        uint32_t total = sum + escFreq;
        if (found != NULL) {
            renc_encode(rc, foundLow, found->Freq, total);
            see_update(see);
            update2(p, PTR_TO_REF(p, found));
            next_context(p);
            return;
        }
        renc_encode(rc, sum, escFreq, total);
        see->Summ = (uint16_t)(see->Summ + total);
        s = GET_STATE(p, ctx_get_stats(mc));
        i = mc->NumStats;
        do {
            p->CharMask[s->Symbol] = p->EscCount;
            s++;
        } while (--i != 0);
    }
}

uint8_t *ppmd7_encode_buf(const uint8_t *in_ptr, uint32_t in_len,
                          uint32_t order, uint32_t mem_bytes,
                          size_t *out_len_ptr) {
    if (order < PPMD7_MIN_ORDER || order > PPMD7_MAX_ORDER) return NULL;
    if (in_len == 0) {
        *out_len_ptr = 0;
        return (uint8_t *)malloc(1);
    }
    CPpmd7 *p = (CPpmd7 *)malloc(sizeof(CPpmd7));
    if (!p) return NULL;
    ppmd7_construct(p);
    if (!ppmd7_alloc(p, mem_bytes)) {
        free(p);
        return NULL;
    }
    ppmd7_init(p, order);

    CRangeEnc rc;
    renc_init(&rc, (in_len >> 2) + 4096);
    if (rc.Oom) {
        ppmd7_free(p);
        free(p);
        return NULL;
    }

    for (uint32_t i = 0; i < in_len; i++) {
        ppmd7_encode_symbol(p, &rc, in_ptr[i]);
        if (p->EscCount == 0) clear_mask(p);
    }
    renc_flush(&rc);

    ppmd7_free(p);
    free(p);
    if (rc.Oom) {
        free(rc.Out);
        return NULL;
    }
    *out_len_ptr = rc.OutLen;
    return rc.Out;
}

#ifdef PPMD7_CLI
#include <stdio.h>

static uint8_t *read_all(const char *path, size_t *len_out) {
    FILE *f = fopen(path, "rb");
    if (!f) return NULL;
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return NULL; }
    long sz = ftell(f);
    if (sz < 0) { fclose(f); return NULL; }
    fseek(f, 0, SEEK_SET);
    uint8_t *buf = (uint8_t *)malloc((size_t)sz + 1);
    if (!buf) { fclose(f); return NULL; }
    if (sz > 0 && fread(buf, 1, (size_t)sz, f) != (size_t)sz) {
        free(buf); fclose(f); return NULL;
    }
    fclose(f);
    *len_out = (size_t)sz;
    return buf;
}

int main(int argc, char **argv) {
    if (argc < 6) {
        fprintf(stderr, "usage: ppmd7 e <in> <out> <order> <mem_mb>\n"
                        "       ppmd7 d <in> <out> <out_len> <order> <mem_mb>\n");
        return 2;
    }
    if (argv[1][0] == 'e') {
        uint32_t order = (uint32_t)strtoul(argv[4], NULL, 10);
        uint32_t mem_mb = (uint32_t)strtoul(argv[5], NULL, 10);
        size_t in_len = 0;
        uint8_t *in_buf = read_all(argv[2], &in_len);
        if (!in_buf) { fprintf(stderr, "read failed\n"); return 3; }
        size_t out_len = 0;
        uint8_t *out_buf = ppmd7_encode_buf(in_buf, (uint32_t)in_len, order, mem_mb << 20, &out_len);
        if (!out_buf) { free(in_buf); fprintf(stderr, "encode failed\n"); return 4; }
        /* Built-in 100% bit-exact self-verify before writing */
        uint8_t *chk = (uint8_t *)malloc(in_len ? in_len : 1);
        int32_t got = ppmd7_decode(out_buf, (uint32_t)out_len, chk, (uint32_t)in_len, order, mem_mb << 20);
        if (got != (int32_t)in_len || (in_len && memcmp(chk, in_buf, in_len) != 0)) {
            fprintf(stderr, "ppmd7 self-verify FAILED: got=%d want=%zu\n", got, in_len);
            free(chk); free(out_buf); free(in_buf);
            return 5;
        }
        free(chk);
        FILE *fo = fopen(argv[3], "wb");
        if (!fo || (out_len && fwrite(out_buf, 1, out_len, fo) != out_len)) {
            if (fo) fclose(fo);
            free(out_buf); free(in_buf);
            return 6;
        }
        fclose(fo);
        free(out_buf);
        free(in_buf);
        return 0;
    } else if (argv[1][0] == 'd' && argc >= 7) {
        uint32_t out_len = (uint32_t)strtoul(argv[4], NULL, 10);
        uint32_t order = (uint32_t)strtoul(argv[5], NULL, 10);
        uint32_t mem_mb = (uint32_t)strtoul(argv[6], NULL, 10);
        size_t in_len = 0;
        uint8_t *in_buf = read_all(argv[2], &in_len);
        if (!in_buf) return 3;
        uint8_t *out_buf = (uint8_t *)malloc(out_len ? out_len : 1);
        if (!out_buf) { free(in_buf); return 4; }
        int32_t got = ppmd7_decode(in_buf, (uint32_t)in_len, out_buf, out_len, order, mem_mb << 20);
        if (got != (int32_t)out_len) {
            fprintf(stderr, "decode failed rc=%d\n", got);
            free(out_buf); free(in_buf);
            return 5;
        }
        FILE *fo = fopen(argv[3], "wb");
        if (!fo || (out_len && fwrite(out_buf, 1, out_len, fo) != out_len)) {
            if (fo) fclose(fo);
            free(out_buf); free(in_buf);
            return 6;
        }
        fclose(fo);
        free(out_buf);
        free(in_buf);
        return 0;
    }
    return 2;
}
#endif /* PPMD7_CLI */
#endif /* !__wasm__ */
