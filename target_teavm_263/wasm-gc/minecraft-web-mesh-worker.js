// minecraft-web by chiikabu (https://github.com/chiikabu)
// minecraft-web chunk section mesher (worker kernel).
//
// Plain JavaScript, no game classes. The page (Web263MeshOffload.java through minecraft-web-mesh.js)
// sends three kinds of little-endian blobs, first u32 = kind:
//   3 RESET  epoch, cutoutLeaves, stateCount            -> forget every definition
//   4 TAGS   on, stateCount, 0, then two i32 tables     -> shader pack block ids (see readTags)
//   1 DEFS   epoch, then records (shape / part / model / fluid model / state), see readDefs
//   2 JOB    header (64 B), state ids (u16 per halo cell), light (u8 per halo cell: sky << 4 | block),
//            then per-cell extras (tint colours, random offset, custom model seed)
// and gets back one ArrayBuffer per job: header (64 B), animated sprite ids, then the BLOCK-format
// vertices (7 x int32: x y z as float bits, ABGR, u v as float bits, packed light) for the SOLID,
// CUTOUT and TRANSLUCENT layers, in the order SectionCompiler would have produced them.
//
// This is a port of 26.3's SectionCompiler / ModelBlockRenderer / BlockModelLighter / FluidRenderer /
// VisGraph arithmetic. Parity target is byte-identical vertex streams (?meshverify checks it against
// the main-thread mesher), so every float operation that is a float in Java goes through Math.fround.
// A job the kernel cannot do exactly is answered with status 1 and meshed on the main thread.
//
// Provenance: written from this repository's own 26.3 classes only. No Sodium or Voxy code was read
// or adapted, and nothing here merges faces or otherwise changes the geometry vanilla produces.
"use strict";

var fr = Math.fround;

// Capability bits this kernel can mesh. Must match Web263MeshOffload.CAP_* / NEED_*.
var CAP_AO = 4, NEED_NONCUBE = 1 << 8, NEED_TINT = 1 << 9, NEED_SHAPES = 1 << 10, NEED_FLUID = 1 << 11,
	NEED_TRANSLUCENT = 1 << 12, NEED_OFFSET = 1 << 13, NEED_SEED = 1 << 14, NEED_CUTOUT = 1 << 15;
var KERNEL_CAPS = NEED_NONCUBE | NEED_TINT | NEED_SHAPES | NEED_TRANSLUCENT | NEED_OFFSET | NEED_SEED | NEED_CUTOUT | NEED_FLUID;
// Smooth lighting reads light-permeability two blocks out along the face normal: needs a halo of 2.
var KERNEL_CAPS_HALO2 = CAP_AO;

var F_AIR = 1, F_SOLID_RENDER = 2, F_MODEL = 4, F_EMISSIVE = 8, F_FORCE_OPAQUE = 16, F_LIGHT_PERMEABLE = 32,
	F_COLLISION_FULL = 64, F_HAS_OFFSET = 128, F_CUSTOM_SEED = 256, F_LEAVES = 512, F_SOLID = 1024,
	F_BLOCKS_FLUID_FLOW = 2048, F_ICE = 4096, F_OVERLAY_NEIGHBOUR = 8192, F_FLUID_SOURCE = 1 << 15,
	F_FLUID_FALLING = 1 << 16, F_FLUID_TINT = 1 << 17;
var EX_OFFSET = 1, EX_SEED = 2;
var FULL_BRIGHT = 15728880;

// Direction ordinals: DOWN UP NORTH SOUTH WEST EAST.
var STEP_X = [0, 0, 0, 0, -1, 1], STEP_Y = [-1, 1, 0, 0, 0, 0], STEP_Z = [0, 0, -1, 1, 0, 0];
var OPPOSITE = [1, 0, 3, 2, 5, 4];

var utf8Dec = typeof TextDecoder === "function" ? new TextDecoder("utf-8") : null;
var sendNamesEnabled = true;

function decodeAscii(u8, start, len) {
	if (len === 0) { return ""; }
	if (utf8Dec) { return utf8Dec.decode(u8.subarray(start, start + len)); }
	var s = "";
	for (var i = 0; i < len; i++) { s += String.fromCharCode(u8[start + i]); }
	return s;
}

var epoch = 0;
var MAX_STATES = 65536;
var stateCap = 0;
var lastResetStateCount = 0;
var sKnown = null, sFlags = null, sNeed = null, sEmission = null, sShade = null, sSkipRule = null,
	sSkipKey = null, sBlock = null, sOcc = null, sTints = null, sModel = null, sFluidGroup = null,
	sFluidModel = null, sAmount = null, sOwnHeight = null, sSturdy = null, sExtra = null;
var sNames = [];
var shapeRows = [null, null]; // id -> Uint16Array(16); 0 = empty, 1 = full block (handled by id)
var FULL_ROWS = new Uint16Array(16).fill(65535);
// Quads: 20 floats (12 position, 8 uv), 6 bounds floats, 8 ints of metadata.
var quadCount = 0, QF = null, QB = null, QM = null;
var QM_DIR = 0, QM_LAYER = 1, QM_TINT = 2, QM_SHADE = 3, QM_EMISSION = 4, QM_SPRITE = 5, QM_FLAGS = 6;
var QFLAG_PARTIAL = 1, QFLAG_PLANAR = 2, QFLAG_BOUNDARY = 4;
var partAO = [], partStart = [], partCount = []; // start/count: 7 buckets per part
var modelKind = [], modelData = []; // kind 0: part id; 1: {total, weights[], children[]}; 2: children[]
var fluidModels = [];
var E4 = fr(1.0E-4), N4 = fr(0.9999);

function nextStateCap(count) {
	var target = count > 32768 ? count : 32768;
	var p = 32768;
	while (p < target && p < MAX_STATES) { p <<= 1; }
	return p < MAX_STATES ? p : MAX_STATES;
}

function ensureStateTables(minCount, preserve) {
	var need = nextStateCap(minCount || 32768);
	if (sKnown !== null && stateCap >= need) { return; }
	var nKnown = new Uint8Array(need), nFlags = new Int32Array(need), nNeed = new Int32Array(need),
		nEmission = new Uint8Array(need), nShade = new Float32Array(need), nSkipRule = new Uint8Array(need),
		nSkipKey = new Uint16Array(need), nBlock = new Uint16Array(need), nOcc = new Uint16Array(need * 6),
		nTints = new Uint8Array(need), nModel = new Uint16Array(need), nFluidGroup = new Uint8Array(need),
		nFluidModel = new Uint16Array(need), nAmount = new Uint8Array(need), nOwnHeight = new Float32Array(need),
		nSturdy = new Uint8Array(need), nExtra = new Uint8Array(need);
	if (preserve && sKnown !== null) {
		nKnown.set(sKnown); nFlags.set(sFlags); nNeed.set(sNeed);
		nEmission.set(sEmission); nShade.set(sShade); nSkipRule.set(sSkipRule);
		nSkipKey.set(sSkipKey); nBlock.set(sBlock); nOcc.set(sOcc);
		nTints.set(sTints); nModel.set(sModel); nFluidGroup.set(sFluidGroup);
		nFluidModel.set(sFluidModel); nAmount.set(sAmount); nOwnHeight.set(sOwnHeight);
		nSturdy.set(sSturdy); nExtra.set(sExtra);
	}
	sKnown = nKnown; sFlags = nFlags; sNeed = nNeed; sEmission = nEmission; sShade = nShade;
	sSkipRule = nSkipRule; sSkipKey = nSkipKey; sBlock = nBlock; sOcc = nOcc; sTints = nTints;
	sModel = nModel; sFluidGroup = nFluidGroup; sFluidModel = nFluidModel; sAmount = nAmount;
	sOwnHeight = nOwnHeight; sSturdy = nSturdy; sExtra = nExtra;
	stateCap = need;
}

function ensureQuadTables() {
	if (QF !== null) { return; }
	QF = new Float32Array(20 * 4096);
	QB = new Float32Array(6 * 4096);
	QM = new Int32Array(8 * 4096);
}

function resetDefs(stateCount) {
	ensureStateTables(stateCount || lastResetStateCount || 32768, false);
	ensureQuadTables();
	sKnown.fill(0);
	sNames = [];
	shapeRows = [null, null];
	quadCount = 0;
	partAO = []; partStart = []; partCount = [];
	modelKind = []; modelData = [];
	fluidModels = [];
	tagOn = false; tagBlock = null; tagFluid = null; curTag = 0; curFluidTag = 0;
}

function growQuads() {
	var n = QF.length / 20 * 2;
	var f = new Float32Array(20 * n); f.set(QF); QF = f;
	var b = new Float32Array(6 * n); b.set(QB); QB = b;
	var m = new Int32Array(8 * n); m.set(QM); QM = m;
}

function readDefs(buf, suppressNames) {
	if (sKnown === null) { ensureStateTables(lastResetStateCount || 32768, false); }
	if (QF === null) { ensureQuadTables(); }
	var dv = new DataView(buf), srcU8 = new Uint8Array(buf), p = 8, end = buf.byteLength, named = (!suppressNames && sendNamesEnabled) ? [] : null;
	while (p < end) {
		var rec = dv.getUint8(p); p += 1;
		if (rec === 1) { // shape
			var sid = dv.getUint16(p, true); p += 2;
			var rows = new Uint16Array(16);
			for (var r = 0; r < 16; r++) { rows[r] = dv.getUint16(p, true); p += 2; }
			shapeRows[sid] = rows;
		} else if (rec === 2) { // part
			var pid = dv.getUint16(p, true); p += 2;
			partAO[pid] = dv.getUint8(p); p += 1;
			for (var b = 0; b < 7; b++) {
				var n = dv.getUint16(p, true); p += 2;
				partStart[pid * 7 + b] = quadCount;
				partCount[pid * 7 + b] = n;
				for (var i = 0; i < n; i++) {
					if ((quadCount + 1) * 20 > QF.length) { growQuads(); }
					var q = quadCount++, f = q * 20, m = q * 8;
					for (var k = 0; k < 20; k++) { QF[f + k] = dv.getFloat32(p, true); p += 4; }
					var dir = dv.getUint8(p);
					QM[m + QM_DIR] = dir;
					QM[m + QM_LAYER] = dv.getUint8(p + 1);
					QM[m + QM_TINT] = dv.getInt8(p + 2);
					QM[m + QM_SHADE] = dv.getInt8(p + 3);
					QM[m + QM_EMISSION] = dv.getUint8(p + 4);
					QM[m + QM_SPRITE] = dv.getUint16(p + 6, true);
					p += 8;
					// BlockModelLighter.prepareQuadShape, the part that only depends on the quad.
					var minX = 32, minY = 32, minZ = 32, maxX = -32, maxY = -32, maxZ = -32;
					for (var v = 0; v < 4; v++) {
						var x = QF[f + v * 3], y = QF[f + v * 3 + 1], z = QF[f + v * 3 + 2];
						minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
						maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
					}
					var bb = q * 6;
					QB[bb] = minX; QB[bb + 1] = minY; QB[bb + 2] = minZ; QB[bb + 3] = maxX; QB[bb + 4] = maxY; QB[bb + 5] = maxZ;
					var partial, planar, boundary;
					if (dir < 2) {
						partial = minX >= E4 || minZ >= E4 || maxX <= N4 || maxZ <= N4;
						planar = minY === maxY; boundary = dir === 0 ? minY < E4 : maxY > N4;
					} else if (dir < 4) {
						partial = minX >= E4 || minY >= E4 || maxX <= N4 || maxY <= N4;
						planar = minZ === maxZ; boundary = dir === 2 ? minZ < E4 : maxZ > N4;
					} else {
						partial = minY >= E4 || minZ >= E4 || maxY <= N4 || maxZ <= N4;
						planar = minX === maxX; boundary = dir === 4 ? minX < E4 : maxX > N4;
					}
					QM[m + QM_FLAGS] = (partial ? QFLAG_PARTIAL : 0) | (planar ? QFLAG_PLANAR : 0) | (boundary ? QFLAG_BOUNDARY : 0);
				}
			}
		} else if (rec === 3) { // model
			var mid = dv.getUint16(p, true); p += 2;
			var kind = dv.getUint8(p); p += 1;
			modelKind[mid] = kind;
			if (kind === 0) {
				modelData[mid] = dv.getUint16(p, true); p += 2;
			} else if (kind === 1) {
				var cn = dv.getUint16(p, true); p += 2;
				var total = dv.getInt32(p, true); p += 4;
				var weights = new Int32Array(cn), children = new Int32Array(cn);
				for (var c = 0; c < cn; c++) { weights[c] = dv.getInt32(p, true); children[c] = dv.getUint16(p + 4, true); p += 6; }
				modelData[mid] = { total: total, weights: weights, children: children };
			} else {
				var mn = dv.getUint16(p, true); p += 2;
				var kids = new Int32Array(mn);
				for (var c2 = 0; c2 < mn; c2++) { kids[c2] = dv.getUint16(p, true); p += 2; }
				modelData[mid] = kids;
			}
		} else if (rec === 4) { // fluid model
			var fid = dv.getUint16(p, true); p += 2;
			var fm = { layer: dv.getUint8(p), overlay: dv.getUint8(p + 1) !== 0, tint: dv.getUint8(p + 2) !== 0, sprites: [] };
			p += 3;
			for (var s = 0; s < 3; s++) {
				fm.sprites.push({ u0: dv.getFloat32(p, true), u1: dv.getFloat32(p + 4, true), v0: dv.getFloat32(p + 8, true),
					v1: dv.getFloat32(p + 12, true), id: dv.getUint16(p + 16, true) });
				p += 18;
			}
			fluidModels[fid] = fm;
		} else if (rec === 5) { // state
			var id = dv.getUint16(p, true); p += 2;
			if (id >= stateCap) { ensureStateTables(id + 1, true); }
			sFlags[id] = dv.getInt32(p, true); sNeed[id] = dv.getInt32(p + 4, true); p += 8;
			sEmission[id] = dv.getUint8(p); p += 1;
			sShade[id] = dv.getFloat32(p, true); p += 4;
			sSkipRule[id] = dv.getUint8(p); sSkipKey[id] = dv.getUint16(p + 1, true); sBlock[id] = dv.getUint16(p + 3, true); p += 5;
			for (var d = 0; d < 6; d++) { sOcc[id * 6 + d] = dv.getUint16(p, true); p += 2; }
			sTints[id] = dv.getUint8(p); sModel[id] = dv.getUint16(p + 1, true); p += 3;
			sFluidGroup[id] = dv.getUint8(p); sFluidModel[id] = dv.getUint16(p + 1, true); sAmount[id] = dv.getUint8(p + 3); p += 4;
			sOwnHeight[id] = dv.getFloat32(p, true); p += 4;
			sSturdy[id] = dv.getUint8(p); sExtra[id] = dv.getUint8(p + 1); p += 2;
			var len = dv.getUint16(p, true); p += 2;
			var name = decodeAscii(srcU8, p, len);
			p += len;
			sNames[id] = name;
			sKnown[id] = 1;
			if (named !== null) { named.push([id, name, sNeed[id]]); }
		} else {
			throw new Error("mesh kernel: unknown definition record " + rec + " at " + (p - 1));
		}
	}
	if (named !== null && named.length) { postMessage({ names: named }); }
}

var m64lo = 0, m64hi = 0;
function mul64(alo, ahi, blo, bhi) {
	var a48 = ahi >>> 16, a32 = ahi & 65535, a16 = alo >>> 16, a00 = alo & 65535;
	var b48 = bhi >>> 16, b32 = bhi & 65535, b16 = blo >>> 16, b00 = blo & 65535;
	var c48 = 0, c32 = 0, c16 = 0, c00 = 0;
	c00 += a00 * b00; c16 += c00 >>> 16; c00 &= 65535;
	c16 += a16 * b00; c32 += c16 >>> 16; c16 &= 65535;
	c16 += a00 * b16; c32 += c16 >>> 16; c16 &= 65535;
	c32 += a32 * b00; c48 += c32 >>> 16; c32 &= 65535;
	c32 += a16 * b16; c48 += c32 >>> 16; c32 &= 65535;
	c32 += a00 * b32; c48 += c32 >>> 16; c32 &= 65535;
	c48 += a48 * b00 + a32 * b16 + a16 * b32 + a00 * b48; c48 &= 65535;
	m64lo = (c16 << 16 | c00) | 0;
	m64hi = (c48 << 16 | c32) | 0;
}

// Mth.getSeed(x, y, z) -> seedLo / seedHi.
var seedLo = 0, seedHi = 0;
function mthSeed(x, y, z) {
	var a = Math.imul(x, 3129871); // int multiply, then widened
	mul64(z | 0, z >> 31, 116129781, 0);
	var lo = a ^ m64lo ^ y, hi = (a >> 31) ^ m64hi ^ (y >> 31);
	mul64(lo, hi, lo, hi);
	mul64(m64lo, m64hi, 42317861, 0);
	var p1lo = m64lo, p1hi = m64hi;
	mul64(lo, hi, 11, 0);
	var sumLo = (p1lo >>> 0) + (m64lo >>> 0);
	var sumHi = (p1hi + m64hi + (sumLo > 4294967295 ? 1 : 0)) | 0;
	sumLo = sumLo | 0;
	seedLo = (sumLo >>> 16 | sumHi << 16) | 0; // seed >> 16
	seedHi = sumHi >> 16;
}

// java.util.Random's 48-bit LCG as two 24-bit halves.
var rngHi = 0, rngLo = 0;
function rngSetSeed(lo, hi) {
	rngLo = (lo & 16777215) ^ 15525485; // 0xECE66D
	rngHi = (((lo >>> 24) | (hi << 8)) & 16777215) ^ 1502; // 0x5DE
}
function rngNext(bits) {
	var lo = rngLo * 15525485 + 11;
	var carry = Math.floor(lo / 16777216);
	lo = lo - carry * 16777216;
	var hi = (rngHi * 15525485 + rngLo * 1502 + carry) % 16777216;
	rngLo = lo; rngHi = hi;
	// (int)(seed >> (48 - bits)), bits is 31 or 32 here
	return bits === 32 ? (hi * 256 + (lo >>> 16)) | 0 : (hi * 128 + (lo >>> 17)) | 0;
}
function rngNextInt(bound) {
	if ((bound & (bound - 1)) === 0) {
		return rngNext(31) >>> (31 - (31 - Math.clz32(bound)));
	}
	var sample, modulo;
	do {
		sample = rngNext(31);
		modulo = sample % bound;
	} while (((sample - modulo + (bound - 1)) | 0) < 0);
	return modulo;
}

var H = 18, HH = 324, PAD = 1; // halo edge, edge squared, cells of padding around the 16^3 centre
var DIR_STEP = new Int32Array([-324, 324, -18, 18, -1, 1]), dirStepH = 18;
var states = null, light = null, exI = null, exF = null;
var cellExtra = new Int32Array(4096).fill(-1);
var extraUsed = new Int32Array(4096), extraUsedN = 0;
var ao = false;
var cardinal = new Float32Array(6);
var grayByDir = new Int32Array(6);
var OUT_F = [null, null, null], OUT_I = [null, null, null], OUT_N = new Int32Array(3);
var sprites = new Set();
var declined = "";
var parts = new Int32Array(64), partN = 0;
var qColor = new Int32Array(4), qLight = new Int32Array(4);
var faceShape = new Float32Array(12);

function outEnsure(layer, ints) {
	var need = OUT_N[layer] + ints;
	if (OUT_I[layer] === null || need > OUT_I[layer].length) {
		var cap = Math.max(need, OUT_I[layer] === null ? 28 * 2048 : OUT_I[layer].length * 2);
		var buf = new ArrayBuffer(cap * 4), ni = new Int32Array(buf);
		if (OUT_I[layer] !== null) { ni.set(OUT_I[layer].subarray(0, OUT_N[layer])); }
		OUT_I[layer] = ni; OUT_F[layer] = new Float32Array(buf);
	}
}

function gray(brightness) {
	var c = Math.floor(fr(brightness * 255)) & 255;
	return (255 << 24 | c << 16 | c << 8 | c) | 0;
}

function multiplyColor(lhs, rhs) {
	if (lhs === -1) { return rhs; }
	if (rhs === -1) { return lhs; }
	return ((((lhs >>> 24) * (rhs >>> 24) / 255) & 255) << 24
		| ((((lhs >> 16) & 255) * ((rhs >> 16) & 255) / 255) & 255) << 16
		| ((((lhs >> 8) & 255) * ((rhs >> 8) & 255) / 255) & 255) << 8
		| (((lhs & 255) * (rhs & 255) / 255) & 255)) | 0;
}

function clamp255(v) { return v < 0 ? 0 : (v > 255 ? 255 : v); }
function scaleRGB3(color, sr, sg, sb) {
	var r = clamp255(Math.trunc(fr(((color >> 16) & 255) * sr)));
	var g = clamp255(Math.trunc(fr(((color >> 8) & 255) * sg)));
	var b = clamp255(Math.trunc(fr((color & 255) * sb)));
	return (color & -16777216 | r << 16 | g << 8 | b) | 0;
}
function scaleRGB(color, scale) { return scaleRGB3(color, scale, scale, scale); }

function lightAt(cell) { // LightCoordsUtil.pack(block, sky)
	var l = light[cell];
	return (l & 15) << 4 | (l >> 4) << 20;
}

// LightCoordsUtil.getLightCoords(level, state, pos) with the snapshot as the level.
function lightCoords(sid, cell) {
	if (sFlags[sid] & F_EMISSIVE) { return FULL_BRIGHT; }
	var packed = lightAt(cell), e = sEmission[sid];
	return ((packed >> 4) & 15) < e ? (packed & 16711680 | e << 4) : packed;
}

function withEmission(lc, emission) {
	if (emission === 0) { return lc; }
	var sky = Math.max((lc >> 20) & 15, emission), block = Math.max((lc >> 4) & 15, emission);
	return block << 4 | sky << 20;
}

// Block.shouldRenderFace(state, neighbourState, direction).
function shouldRenderFace(sid, nsid, dir) {
	var occ = sOcc[nsid * 6 + OPPOSITE[dir]];
	if (occ === 1) { return false; }
	var rule = sSkipRule[sid];
	if (rule !== 0) {
		if (rule === 1) { if (sBlock[nsid] === sSkipKey[sid]) { return false; } }
		else if (rule === 2) { if (sFlags[nsid] & F_LEAVES) { return false; } }
		else if (rule === 3) { if (sFluidGroup[nsid] !== 0 && sFluidGroup[nsid] === sFluidGroup[sid]) { return false; } }
		else if (rule === 4) { if (dir < 2 && sBlock[nsid] === sSkipKey[sid]) { return false; } }
		else if (rule === 5) {
			if (sBlock[nsid] === sBlock[sid] && (dir >= 2 || sSkipKey[nsid] === sSkipKey[sid])) { return false; }
		}
		else { declined = "skip rule " + rule; return false; }
	}
	if (occ === 0) { return true; }
	var sh = sOcc[sid * 6 + dir];
	if (sh === 0) { return true; }
	var a = sh === 1 ? FULL_ROWS : shapeRows[sh], b = shapeRows[occ];
	if (!a || !b) { declined = "shape " + sh + "/" + occ; return true; }
	for (var r = 0; r < 16; r++) {
		if (a[r] & ~b[r]) { return true; }
	}
	return false;
}

function collectParts(model) {
	var kind = modelKind[model];
	if (kind === 0) {
		if (partN === parts.length) { var np = new Int32Array(partN * 2); np.set(parts); parts = np; }
		parts[partN++] = modelData[model];
	} else if (kind === 1) {
		var w = modelData[model], sel = rngNextInt(w.total), weights = w.weights, i = 0;
		for (; i < weights.length; i++) {
			sel -= weights[i];
			if (sel < 0) { break; }
		}
		if (i === weights.length) { declined = "weighted selection"; return; }
		collectParts(w.children[i]);
	} else if (kind === 2) {
		var kids = modelData[model];
		var upper = rngNext(32), lower = rngNext(32); // RandomSource.nextLong
		var lo = lower, hi = (upper + (lower < 0 ? -1 : 0)) | 0;
		for (var k = 0; k < kids.length; k++) {
			rngSetSeed(lo, hi);
			collectParts(kids[k]);
		}
	} else {
		declined = "model " + model;
	}
}

// BlockQuadOutput: one baked quad into its layer, QuadInstance = qColor/qLight.
function putQuad(q, fx, fy, fz, forceOpaque, tintBase) {
	var m = q * 8, f = q * 20;
	var tintIndex = QM[m + QM_TINT];
	var c0 = qColor[0], c1 = qColor[1], c2 = qColor[2], c3 = qColor[3];
	var l0 = qLight[0], l1 = qLight[1], l2 = qLight[2], l3 = qLight[3];
	var flat = c0 === c1 && c0 === c2 && c0 === c3 && l0 === l1 && l0 === l2 && l0 === l3;
	if (tintIndex >= 0) {
		var tint = -1;
		if (tintIndex < tintCount) {
			if (tintBase < 0) { declined = "tint needed but not sent"; return; }
			tint = exI[tintBase + 1 + tintOffsetWords + tintIndex];
		}
		if (flat) {
			c0 = multiplyColor(c0, tint);
		} else {
			c0 = multiplyColor(c0, tint); c1 = multiplyColor(c1, tint); c2 = multiplyColor(c2, tint); c3 = multiplyColor(c3, tint);
		}
	}
	var layer = forceOpaque ? 0 : QM[m + QM_LAYER];
	var sprite = QM[m + QM_SPRITE];
	if (sprite !== 0) { sprites.add(sprite); }
	var emission = QM[m + QM_EMISSION];
	// shader packs: the block's id bits and the quad's face (direction ordinal + 1) in bits 8..10
	var tag = tagOn ? (curTag | (QM[m + QM_DIR] + 1) << 8) : 0;
	outEnsure(layer, 28);
	var F = OUT_F[layer], I = OUT_I[layer], o = OUT_N[layer];
	if (flat) {
		var abgr = c0 & -16711936 | (c0 & 16711680) >> 16 | (c0 & 255) << 16; // ARGB.toABGR
		var packedLight = withEmission(l0, emission) | tag;
		F[o] = QF[f] + fx; F[o + 1] = QF[f + 1] + fy; F[o + 2] = QF[f + 2] + fz;
		I[o + 3] = abgr; F[o + 4] = QF[f + 12]; F[o + 5] = QF[f + 13]; I[o + 6] = packedLight;
		F[o + 7] = QF[f + 3] + fx; F[o + 8] = QF[f + 4] + fy; F[o + 9] = QF[f + 5] + fz;
		I[o + 10] = abgr; F[o + 11] = QF[f + 14]; F[o + 12] = QF[f + 15]; I[o + 13] = packedLight;
		F[o + 14] = QF[f + 6] + fx; F[o + 15] = QF[f + 7] + fy; F[o + 16] = QF[f + 8] + fz;
		I[o + 17] = abgr; F[o + 18] = QF[f + 16]; F[o + 19] = QF[f + 17]; I[o + 20] = packedLight;
		F[o + 21] = QF[f + 9] + fx; F[o + 22] = QF[f + 10] + fy; F[o + 23] = QF[f + 11] + fz;
		I[o + 24] = abgr; F[o + 25] = QF[f + 18]; F[o + 26] = QF[f + 19]; I[o + 27] = packedLight;
		OUT_N[layer] = o + 28;
		return;
	}
	for (var v = 0; v < 4; v++) {
		var color = v === 0 ? c0 : (v === 1 ? c1 : (v === 2 ? c2 : c3));
		var lv = v === 0 ? l0 : (v === 1 ? l1 : (v === 2 ? l2 : l3));
		F[o] = QF[f + v * 3] + fx;
		F[o + 1] = QF[f + v * 3 + 1] + fy;
		F[o + 2] = QF[f + v * 3 + 2] + fz;
		I[o + 3] = color & -16711936 | (color & 16711680) >> 16 | (color & 255) << 16; // ARGB.toABGR
		F[o + 4] = QF[f + 12 + v * 2];
		F[o + 5] = QF[f + 13 + v * 2];
		I[o + 6] = withEmission(lv, emission) | tag;
		o += 7;
	}
	OUT_N[layer] = o;
}

// Packed light high bits for shader packs (ShaderBlockIds.java):
//   bits 8..10 = face + 1; bits 11..15 = table index low 5 bits; bits 24..31 = high 8 bits.
var tagOn = false, tagBlock = null, tagFluid = null, curTag = 0, curFluidTag = 0;
function readTags(buf) {
	var h = new Int32Array(buf, 0, 4), n = h[2];
	tagOn = h[1] !== 0 && n > 0 && buf.byteLength >= 16 + n * 8;
	if (!tagOn) { tagBlock = null; tagFluid = null; curTag = 0; curFluidTag = 0; return; }
	tagBlock = new Int32Array(buf.slice(16, 16 + n * 4));
	tagFluid = new Int32Array(buf.slice(16 + n * 4, 16 + n * 8));
}
var tintOffsetWords = 0; // words between an extra record's header and its colours
var tintCount = 0; // BlockColors.getTintSources(state).size() of the block being meshed

var AO_CORNERS = [[4, 5, 2, 3], [5, 4, 2, 3], [1, 0, 5, 4], [4, 5, 0, 1], [1, 0, 2, 3], [0, 1, 2, 3]];
// SizeInfo indices: DOWN UP NORTH SOUTH WEST EAST, then FLIP_ of the same six.
var D = 0, U = 1, N = 2, S = 3, W = 4, E = 5, FD = 6, FU = 7, FN = 8, FS = 9, FW = 10, FE = 11;
var AO_WEIGHTS = [
	[[FW, S, FW, FS, W, FS, W, S], [FW, N, FW, FN, W, FN, W, N], [FE, N, FE, FN, E, FN, E, N], [FE, S, FE, FS, E, FS, E, S]],
	[[E, S, E, FS, FE, FS, FE, S], [E, N, E, FN, FE, FN, FE, N], [W, N, W, FN, FW, FN, FW, N], [W, S, W, FS, FW, FS, FW, S]],
	[[U, FW, U, W, FU, W, FU, FW], [U, FE, U, E, FU, E, FU, FE], [D, FE, D, E, FD, E, FD, FE], [D, FW, D, W, FD, W, FD, FW]],
	[[U, FW, FU, FW, FU, W, U, W], [D, FW, FD, FW, FD, W, D, W], [D, FE, FD, FE, FD, E, D, E], [U, FE, FU, FE, FU, E, U, E]],
	[[U, S, U, FS, FU, FS, FU, S], [U, N, U, FN, FU, FN, FU, N], [D, N, D, FN, FD, FN, FD, N], [D, S, D, FS, FD, FS, FD, S]],
	[[FD, S, FD, FS, D, FS, D, S], [FD, N, FD, FN, D, FN, D, N], [FU, N, FU, FN, U, FN, U, N], [FU, S, FU, FS, U, FS, U, S]]
];
var AO_REMAP = [[0, 1, 2, 3], [2, 3, 0, 1], [3, 0, 1, 2], [0, 1, 2, 3], [3, 0, 1, 2], [1, 2, 3, 0]];

function smoothBlend(n1, n2, n3, center) {
	if (((center >> 20) & 15) > 2 || ((center >> 4) & 15) > 2) {
		if (n1 === 0) { n1 = center; } else if (((n1 >> 20) & 15) === 0) { n1 |= center & 16711680; }
		if (n2 === 0) { n2 = center; } else if (((n2 >> 20) & 15) === 0) { n2 |= center & 16711680; }
		if (n3 === 0) { n3 = center; } else if (((n3 >> 20) & 15) === 0) { n3 |= center & 16711680; }
	}
	return (n1 + n2 + n3 + center) >> 2 & 16711935;
}

function smoothWeightedBlend(c1, c2, c3, c4, w1, w2, w3, w4) {
	var sky = Math.trunc(fr(fr(fr(fr(((c1 >> 16) & 255) * w1) + fr(((c2 >> 16) & 255) * w2)) + fr(((c3 >> 16) & 255) * w3)) + fr(((c4 >> 16) & 255) * w4)));
	var block = Math.trunc(fr(fr(fr(fr((c1 & 255) * w1) + fr((c2 & 255) * w2)) + fr((c3 & 255) * w3)) + fr((c4 & 255) * w4)));
	return (block & 255) | (sky & 255) << 16;
}

function weighted(t1, t2, t3, t4, w1, w2, w3, w4) {
	var v = fr(fr(fr(fr(t1 * w1) + fr(t2 * w2)) + fr(t3 * w3)) + fr(t4 * w4));
	return v < 0 ? 0 : (v > 1 ? 1 : v);
}

function prepareQuadAO(sid, cell, q) {
	var m = q * 8, bb = q * 6;
	var dir = QM[m + QM_DIR], flags = QM[m + QM_FLAGS];
	var faceCubic = (flags & QFLAG_PLANAR) !== 0 && ((flags & QFLAG_BOUNDARY) !== 0 || (sFlags[sid] & F_COLLISION_FULL) !== 0);
	var dstep = DIR_STEP[dir];
	var base = faceCubic ? cell + dstep : cell;
	var corners = AO_CORNERS[dir];
	var o0 = DIR_STEP[corners[0]];
	var o1 = DIR_STEP[corners[1]];
	var o2 = DIR_STEP[corners[2]];
	var o3 = DIR_STEP[corners[3]];
	var s0 = states[base + o0], s1 = states[base + o1], s2 = states[base + o2], s3 = states[base + o3];
	var light0 = lightCoords(s0, base + o0), shade0 = sShade[s0];
	var light1 = lightCoords(s1, base + o1), shade1 = sShade[s1];
	var light2 = lightCoords(s2, base + o2), shade2 = sShade[s2];
	var light3 = lightCoords(s3, base + o3), shade3 = sShade[s3];
	var perm0 = (sFlags[states[base + o0 + dstep]] & F_LIGHT_PERMEABLE) !== 0;
	var perm1 = (sFlags[states[base + o1 + dstep]] & F_LIGHT_PERMEABLE) !== 0;
	var perm2 = (sFlags[states[base + o2 + dstep]] & F_LIGHT_PERMEABLE) !== 0;
	var perm3 = (sFlags[states[base + o3 + dstep]] & F_LIGHT_PERMEABLE) !== 0;
	var shade02, light02, shade03, light03, shade12, light12, shade13, light13, c, cs;
	if (!perm2 && !perm0) { shade02 = shade0; light02 = light0; } else { c = base + o0 + o2; cs = states[c]; shade02 = sShade[cs]; light02 = lightCoords(cs, c); }
	if (!perm3 && !perm0) { shade03 = shade0; light03 = light0; } else { c = base + o0 + o3; cs = states[c]; shade03 = sShade[cs]; light03 = lightCoords(cs, c); }
	if (!perm2 && !perm1) { shade12 = shade0; light12 = light0; } else { c = base + o1 + o2; cs = states[c]; shade12 = sShade[cs]; light12 = lightCoords(cs, c); }
	if (!perm3 && !perm1) { shade13 = shade0; light13 = light0; } else { c = base + o1 + o3; cs = states[c]; shade13 = sShade[cs]; light13 = lightCoords(cs, c); }
	var lightCenter = lightCoords(sid, cell);
	var next = states[cell + dstep];
	if (faceCubic || (sFlags[next] & F_SOLID_RENDER) === 0) { lightCenter = lightCoords(next, cell + dstep); }
	var shadeCenter = faceCubic ? sShade[states[base]] : sShade[states[cell]];
	var remap = AO_REMAP[dir];
	var t1 = fr(fr(fr(fr(shade3 + shade0) + shade03) + shadeCenter) * 0.25);
	var t2 = fr(fr(fr(fr(shade2 + shade0) + shade02) + shadeCenter) * 0.25);
	var t3 = fr(fr(fr(fr(shade2 + shade1) + shade12) + shadeCenter) * 0.25);
	var t4 = fr(fr(fr(fr(shade3 + shade1) + shade13) + shadeCenter) * 0.25);
	var tc1 = smoothBlend(light3, light0, light03, lightCenter);
	var tc2 = smoothBlend(light2, light0, light02, lightCenter);
	var tc3 = smoothBlend(light2, light1, light12, lightCenter);
	var tc4 = smoothBlend(light3, light1, light13, lightCenter);
	if (flags & QFLAG_PARTIAL) {
		var fs = faceShape;
		fs[W] = QB[bb]; fs[E] = QB[bb + 3]; fs[D] = QB[bb + 1]; fs[U] = QB[bb + 4]; fs[N] = QB[bb + 2]; fs[S] = QB[bb + 5];
		fs[FW] = 1 - fs[W]; fs[FE] = 1 - fs[E]; fs[FD] = 1 - fs[D]; fs[FU] = 1 - fs[U]; fs[FN] = 1 - fs[N]; fs[FS] = 1 - fs[S];
		var ws = AO_WEIGHTS[dir];
		for (var v = 0; v < 4; v++) {
			var w = ws[v];
			var w01 = fr(fs[w[0]] * fs[w[1]]), w23 = fr(fs[w[2]] * fs[w[3]]), w45 = fr(fs[w[4]] * fs[w[5]]), w67 = fr(fs[w[6]] * fs[w[7]]);
			qColor[remap[v]] = gray(weighted(t1, t2, t3, t4, w01, w23, w45, w67));
			qLight[remap[v]] = smoothWeightedBlend(tc1, tc2, tc3, tc4, w01, w23, w45, w67);
		}
	} else {
		qLight[remap[0]] = tc1; qLight[remap[1]] = tc2; qLight[remap[2]] = tc3; qLight[remap[3]] = tc4;
		qColor[remap[0]] = gray(t1); qColor[remap[1]] = gray(t2); qColor[remap[2]] = gray(t3); qColor[remap[3]] = gray(t4);
	}
	var shadeDir = QM[m + QM_SHADE];
	var scale = cardinal[shadeDir >= 0 ? shadeDir : dir];
	qColor[0] = scaleRGB(qColor[0], scale); qColor[1] = scaleRGB(qColor[1], scale);
	qColor[2] = scaleRGB(qColor[2], scale); qColor[3] = scaleRGB(qColor[3], scale);
}

function tesselateBlock(sid, cell, x, y, z, ox, oy, oz) {
	curTag = tagOn && sid < tagBlock.length ? tagBlock[sid] : 0;
	var fl = sFlags[sid], model = sModel[sid];
	if (model === 65535) { declined = "no model for " + sNames[sid]; return; }
	var ex = -1;
	if (sExtra[sid] !== 0 || sTints[sid] !== 0 || (fl & F_FLUID_TINT)) {
		// The page leaves the record out for a tinted block that is boxed in on all six sides.
		ex = cellExtra[x | z << 4 | y << 8];
		if (ex < 0 && sExtra[sid] !== 0) { declined = "missing cell extras for " + sNames[sid]; return; }
	}
	partN = 0;
	if (modelKind[model] === 0) {
		parts[partN++] = modelData[model];
	} else {
		if (fl & F_CUSTOM_SEED) {
			var so = ex + 1 + ((exI[ex] >> 16 & EX_OFFSET) ? 3 : 0);
			rngSetSeed(exI[so], exI[so + 1]);
		} else {
			mthSeed(ox + x, oy + y, oz + z);
			rngSetSeed(seedLo, seedHi);
		}
		collectParts(model);
		if (declined) { return; }
	}
	if (partN === 0) { return; }
	var fx = x, fy = y, fz = z, tintBase = -1;
	if (ex >= 0) {
		var exFlags = exI[ex] >> 16 & 255;
		tintOffsetWords = ((exFlags & EX_OFFSET) ? 3 : 0) + ((exFlags & EX_SEED) ? 2 : 0);
		tintBase = ex;
		if (exFlags & EX_OFFSET) {
			fx = fr(x + exF[ex + 1]); fy = fr(y + exF[ex + 2]); fz = fr(z + exF[ex + 3]);
		}
	}
	tintCount = sTints[sid];
	var forceOpaque = (fl & F_FORCE_OPAQUE) !== 0;
	var smooth = ao && sEmission[sid] === 0 && partAO[parts[0]] !== 0;
	var cacheValid = 0, renderCache = 0, pi, dir, q, n, start, i;
	for (pi = 0; pi < partN; pi++) {
		var part = parts[pi] * 7;
		for (dir = 0; dir < 6; dir++) {
			var mask = 1 << dir;
			var valid = (cacheValid & mask) !== 0, render = (renderCache & mask) !== 0;
			if (!valid || render) {
				n = partCount[part + dir];
				if (n !== 0) {
					var ncell = cell + DIR_STEP[dir];
					if (!valid) {
						render = shouldRenderFace(sid, states[ncell], dir);
						cacheValid |= mask;
						if (render) { renderCache |= mask; }
					}
					if (render) {
						start = partStart[part + dir];
						if (smooth) {
							for (i = 0; i < n; i++) {
								q = start + i;
								prepareQuadAO(sid, cell, q);
								putQuad(q, fx, fy, fz, forceOpaque, tintBase);
							}
						} else {
							var lc = lightCoords(sid, ncell);
							for (i = 0; i < n; i++) {
								q = start + i;
								qLight[0] = qLight[1] = qLight[2] = qLight[3] = lc;
								var sd = QM[q * 8 + QM_SHADE];
								qColor[0] = qColor[1] = qColor[2] = qColor[3] = grayByDir[sd >= 0 ? sd : QM[q * 8 + QM_DIR]];
								putQuad(q, fx, fy, fz, forceOpaque, tintBase);
							}
						}
					}
				}
			}
		}
		n = partCount[part + 6];
		if (n !== 0) {
			start = partStart[part + 6];
			for (i = 0; i < n; i++) {
				q = start + i;
				if (smooth) {
					prepareQuadAO(sid, cell, q);
				} else {
					// prepareQuadFlat with CHECK_LIGHT: light at the neighbour when the face is on the block boundary
					var qf = QM[q * 8 + QM_FLAGS], qd = QM[q * 8 + QM_DIR];
					var cubic = (qf & QFLAG_PLANAR) !== 0 && ((qf & QFLAG_BOUNDARY) !== 0 || (fl & F_COLLISION_FULL) !== 0);
					var lcell = cubic ? cell + DIR_STEP[qd] : cell;
					qLight[0] = qLight[1] = qLight[2] = qLight[3] = lightCoords(sid, lcell);
					var sd2 = QM[q * 8 + QM_SHADE];
					qColor[0] = qColor[1] = qColor[2] = qColor[3] = grayByDir[sd2 >= 0 ? sd2 : qd];
				}
				putQuad(q, fx, fy, fz, forceOpaque, tintBase);
			}
		}
	}
}

var SIN = null;
function mthSin(v) { // Mth.sin(double): table lookup, (long)(v * 10430.378350470453) & 65535
	return SIN[Math.trunc(v * 10430.378350470453) & 65535];
}
function mthCos(v) {
	return SIN[Math.trunc(v * 10430.378350470453 + 16384.0) & 65535];
}
var ASIN_TAB = null, COS_TAB = null, FRAC_BIAS = 0;
var f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);
function initTrig() {
	SIN = new Float32Array(65536);
	for (var i = 0; i < 65536; i++) { SIN[i] = Math.sin(i / 10430.378350470453); }
	u32[0] = 0; u32[1] = 0x42B00000; // Double.longBitsToDouble(4805340802404319232L)
	FRAC_BIAS = f64[0];
	ASIN_TAB = new Float64Array(257); COS_TAB = new Float64Array(257);
	for (var ind = 0; ind < 257; ind++) {
		var asinv = Math.asin(ind / 256.0);
		COS_TAB[ind] = Math.cos(asinv);
		ASIN_TAB[ind] = asinv;
	}
}
function fastInvSqrt(x) {
	var xhalf = 0.5 * x;
	f64[0] = x;
	// i = 6910469410427058090L - (i >> 1), on the two 32-bit halves
	var lo = u32[0], hi = u32[1];
	var slo = (lo >>> 1 | hi << 31) >>> 0, shi = hi >> 1;
	// 6910469410427058090 = 0x5FE6EB50C7B537AA
	var rlo = 0xC7B537AA - slo, borrow = rlo < 0 ? 1 : 0;
	u32[0] = rlo >>> 0; u32[1] = (0x5FE6EB50 - shi - borrow) >>> 0;
	x = f64[0];
	return x * (1.5 - xhalf * x * x);
}
function mthAtan2(y, x) {
	var d2 = x * x + y * y;
	if (d2 !== d2) { return NaN; }
	var negY = y < 0; if (negY) { y = -y; }
	var negX = x < 0; if (negX) { x = -x; }
	var steep = y > x;
	if (steep) { var t = x; x = y; y = t; }
	var rinv = fastInvSqrt(d2);
	x *= rinv; y *= rinv;
	var yp = FRAC_BIAS + y;
	f64[0] = yp;
	var index = u32[0] | 0; // (int)Double.doubleToRawLongBits(yp)
	var phi = ASIN_TAB[index], cPhi = COS_TAB[index];
	var sPhi = yp - FRAC_BIAS;
	var sd = y * cPhi - x * sPhi;
	var d = (6.0 + sd * sd) * sd * 0.16666666666666666;
	var theta = phi + d;
	if (steep) { theta = Math.PI / 2 - theta; }
	if (negX) { theta = Math.PI - theta; }
	if (negY) { theta = -theta; }
	return theta;
}

var MAX_FLUID_HEIGHT = fr(0.8888889), OFFS = fr(0.001), TINY = fr(1.0E-5), F_DYNAMIC_SHAPE = 1 << 18;

// FluidRenderer.isFaceOccludedByState: is the fluid face [0,1] x [0,height] covered by the neighbour's occlusion face?
function fluidOccluded(dir, height, nsid) {
	var occ = sOcc[nsid * 6 + OPPOSITE[dir]];
	if (occ === 0) { return false; }
	if (occ === 1) { return dir !== 1 || height === 1; }
	var rows = shapeRows[occ];
	if (!rows) { declined = "shape " + occ; return false; }
	var r;
	if (dir < 2) {
		// Shapes.blockOccludes needs the fluid box to reach the face: always for DOWN, only at height 1 for UP.
		if (dir === 1 && !(Math.abs(height - 1) <= 1.0E-7)) { return false; }
		for (r = 0; r < 16; r++) { if (rows[r] !== 65535) { return false; } }
		return true;
	}
	for (r = 0; r < 16; r++) {
		if (r / 16 < height && rows[r] !== 65535) { return false; }
	}
	return true;
}

function fluidHeight(group, sid, cell) { // FluidRenderer.getHeight
	if (sFluidGroup[sid] === group) {
		return sFluidGroup[states[cell + HH]] === group ? 1 : sOwnHeight[sid];
	}
	return (sFlags[sid] & F_SOLID) === 0 ? 0 : -1;
}

var whSum = 0, whWeight = 0;
function addWeightedHeight(h) {
	if (h >= fr(0.8)) { whSum = fr(whSum + fr(h * 10)); whWeight = fr(whWeight + 10); }
	else if (h >= 0) { whSum = fr(whSum + h); whWeight = fr(whWeight + 1); }
}
function averageHeight(group, heightSelf, height2, height1, cornerCell) {
	if (!(height1 >= 1) && !(height2 >= 1)) {
		whSum = 0; whWeight = 0;
		if (height1 > 0 || height2 > 0) {
			var hc = fluidHeight(group, states[cornerCell], cornerCell);
			if (hc >= 1) { return 1; }
			addWeightedHeight(hc);
		}
		addWeightedHeight(heightSelf); addWeightedHeight(height1); addWeightedHeight(height2);
		return fr(whSum / whWeight);
	}
	return 1;
}

function fluidLight(cell) { // FluidRenderer.getLightCoords: max of this cell and the one above
	var a = lightCoords(states[cell], cell), b = lightCoords(states[cell + HH], cell + HH);
	return Math.max((a >> 4) & 15, (b >> 4) & 15) << 4 | Math.max((a >> 20) & 15, (b >> 20) & 15) << 20;
}

var HORIZ = [2, 5, 3, 4]; // Direction.Plane.HORIZONTAL: NORTH EAST SOUTH WEST
var flowX = 0, flowZ = 0;
function fluidFlow(sid, cell) { // FlowingFluid.getFlow, x and z of the normalized result
	var group = sFluidGroup[sid], own = sOwnHeight[sid], fx = 0, fz = 0, i, dir, ncell, ns;
	for (i = 0; i < 4; i++) {
		dir = HORIZ[i];
		ncell = cell + DIR_STEP[dir];
		ns = states[ncell];
		var ng = sFluidGroup[ns];
		if (ng === 0 || ng === group) { // affectsFlow
			var nh = ng === 0 ? 0 : sOwnHeight[ns], distance = 0;
			if (nh === 0) {
				if ((sFlags[ns] & F_BLOCKS_FLUID_FLOW) === 0) {
					var bs = states[ncell - HH], bg = sFluidGroup[bs];
					if (bg === 0 || bg === group) {
						nh = bg === 0 ? 0 : sOwnHeight[bs];
						if (nh > 0) { distance = fr(own - fr(nh - MAX_FLUID_HEIGHT)); }
					}
				}
			} else if (nh > 0) {
				distance = fr(own - nh);
			}
			if (distance !== 0) {
				fx += STEP_X[dir] * distance;
				fz += STEP_Z[dir] * distance;
			}
		}
	}
	var vx = fx, vy = 0, vz = fz, len;
	if (sFlags[sid] & F_FLUID_FALLING) {
		for (i = 0; i < 4; i++) {
			dir = HORIZ[i];
			ncell = cell + DIR_STEP[dir];
			if (fluidSolidFace(group, ncell, dir) || fluidSolidFace(group, ncell + HH, dir)) {
				len = Math.sqrt(vx * vx + vy * vy + vz * vz);
				if (len < TINY) { vx = 0; vy = 0; vz = 0; } else { vx /= len; vy /= len; vz /= len; }
				vy += -6.0;
				break;
			}
		}
	}
	len = Math.sqrt(vx * vx + vy * vy + vz * vz);
	if (len < TINY) { flowX = 0; flowZ = 0; } else { flowX = vx / len; flowZ = vz / len; }
}
function fluidSolidFace(group, cell, dir) { // FlowingFluid.isSolidFace, dir is horizontal
	var s = states[cell];
	if (sFluidGroup[s] === group) { return false; }
	if (sFlags[s] & F_ICE) { return false; }
	if (sFlags[s] & F_DYNAMIC_SHAPE) { declined = "falling fluid beside " + sNames[s]; return false; }
	return (sSturdy[s] >> dir & 1) !== 0;
}

function fluidVertex(layer, x, y, z, abgr, u, v, lightTagged) {
	var F = OUT_F[layer], I = OUT_I[layer], o = OUT_N[layer];
	F[o] = x; F[o + 1] = y; F[o + 2] = z;
	I[o + 3] = abgr;
	F[o + 4] = u; F[o + 5] = v;
	I[o + 6] = lightTagged;
	OUT_N[layer] = o + 7;
}
function fluidFace(layer, x0, y0, z0, u0, v0, x1, y1, z1, u1, v1, x2, y2, z2, u2, v2, x3, y3, z3, u3, v3, color, lc, back, faceDir) {
	outEnsure(layer, back ? 56 : 28);
	var abgr = color & -16711936 | (color & 16711680) >> 16 | (color & 255) << 16;
	var lt = tagOn ? (lc | curFluidTag | (faceDir + 1) << 8) : lc;
	fluidVertex(layer, x0, y0, z0, abgr, u0, v0, lt);
	fluidVertex(layer, x1, y1, z1, abgr, u1, v1, lt);
	fluidVertex(layer, x2, y2, z2, abgr, u2, v2, lt);
	fluidVertex(layer, x3, y3, z3, abgr, u3, v3, lt);
	if (back) {
		var blt = tagOn ? (lc | curFluidTag | (OPPOSITE[faceDir] + 1) << 8) : lc;
		fluidVertex(layer, x0, y0, z0, abgr, u0, v0, blt);
		fluidVertex(layer, x3, y3, z3, abgr, u3, v3, blt);
		fluidVertex(layer, x2, y2, z2, abgr, u2, v2, blt);
		fluidVertex(layer, x1, y1, z1, abgr, u1, v1, blt);
	}
}
function spriteU(sp, t) { return fr(sp.u0 + fr(fr(sp.u1 - sp.u0) * t)); }
function spriteV(sp, t) { return fr(sp.v0 + fr(fr(sp.v1 - sp.v0) * t)); }

function tesselateFluid(sid, cell, xi, yi, zi) {
	curFluidTag = tagOn && sid < tagFluid.length ? tagFluid[sid] : 0;
	var group = sFluidGroup[sid];
	var cD = cell - HH, cU = cell + HH, cN = cell - H, cS = cell + H, cW = cell - 1, cE = cell + 1;
	var sD = states[cD], sU = states[cU], sN = states[cN], sS = states[cS], sW = states[cW], sE = states[cE];
	// isFaceOccludedBySelf(state, direction) = isFaceOccludedByState(direction.getOpposite(), 1.0F, state)
	var renderUp = sFluidGroup[sU] !== group;
	var renderDown = sFluidGroup[sD] !== group && !fluidOccluded(1, 1, sid) && !fluidOccluded(0, MAX_FLUID_HEIGHT, sD);
	var renderNorth = sFluidGroup[sN] !== group && !fluidOccluded(3, 1, sid) && !fluidOccluded(2, 1, sN);
	var renderSouth = sFluidGroup[sS] !== group && !fluidOccluded(2, 1, sid) && !fluidOccluded(3, 1, sS);
	var renderWest = sFluidGroup[sW] !== group && !fluidOccluded(5, 1, sid) && !fluidOccluded(4, 1, sW);
	var renderEast = sFluidGroup[sE] !== group && !fluidOccluded(4, 1, sid) && !fluidOccluded(5, 1, sE);
	if (!(renderUp || renderDown || renderEast || renderWest || renderNorth || renderSouth)) { return; }
	var model = fluidModels[sFluidModel[sid]];
	if (!model) { declined = "fluid model for " + sNames[sid]; return; }
	var still = model.sprites[0], flowing = model.sprites[1], overlay = model.sprites[2];
	if (still.id) { sprites.add(still.id); }
	if (flowing.id) { sprites.add(flowing.id); }
	if (model.overlay && overlay.id) { sprites.add(overlay.id); }
	var layer = model.layer, tint = -1;
	if (model.tint) {
		var ex = cellExtra[xi | zi << 4 | yi << 8];
		if (ex < 0) { declined = "missing fluid tint for " + sNames[sid]; return; }
		var exFlags = exI[ex] >> 16 & 255, colours = exI[ex] >>> 24 & 255;
		tint = exI[ex + 1 + ((exFlags & EX_OFFSET) ? 3 : 0) + ((exFlags & EX_SEED) ? 2 : 0) + colours - 1];
	}
	var heightSelf = fluidHeight(group, sid, cell), hNE, hNW, hSE, hSW;
	if (heightSelf >= 1) {
		hNE = 1; hNW = 1; hSE = 1; hSW = 1;
	} else {
		var hN = fluidHeight(group, sN, cN), hS = fluidHeight(group, sS, cS), hE = fluidHeight(group, sE, cE), hW = fluidHeight(group, sW, cW);
		hNE = averageHeight(group, heightSelf, hN, hE, cN + 1);
		hNW = averageHeight(group, heightSelf, hN, hW, cN - 1);
		hSE = averageHeight(group, heightSelf, hS, hE, cS + 1);
		hSW = averageHeight(group, heightSelf, hS, hW, cS - 1);
	}
	var x = xi, y = yi, z = zi;
	var bottomOffs = renderDown ? OFFS : 0;
	var x1 = fr(x + 1), z1 = fr(z + 1);
	if (renderUp && !fluidOccluded(1, Math.min(Math.min(hNW, hSW), Math.min(hSE, hNE)), sU)) {
		hNW = fr(hNW - OFFS); hSW = fr(hSW - OFFS); hSE = fr(hSE - OFFS); hNE = fr(hNE - OFFS);
		fluidFlow(sid, cell);
		var u00, u01, u10, u11, v00, v01, v10, v11;
		if (flowX === 0 && flowZ === 0) {
			u00 = still.u0; v00 = still.v0; u01 = u00; v01 = still.v1; u10 = still.u1; v10 = v01; u11 = u10; v11 = v00;
		} else {
			var angle = fr(fr(mthAtan2(flowZ, flowX)) - fr(Math.PI / 2));
			var s = fr(mthSin(angle) * 0.25), c = fr(mthCos(angle) * 0.25);
			u00 = spriteU(flowing, fr(0.5 + fr(fr(-c) - s))); v00 = spriteV(flowing, fr(0.5 + fr(fr(-c) + s)));
			u01 = spriteU(flowing, fr(0.5 + fr(fr(-c) + s))); v01 = spriteV(flowing, fr(0.5 + fr(c + s)));
			u10 = spriteU(flowing, fr(0.5 + fr(c + s))); v10 = spriteV(flowing, fr(0.5 + fr(c - s)));
			u11 = spriteU(flowing, fr(0.5 + fr(c - s))); v11 = spriteV(flowing, fr(0.5 + fr(fr(-c) - s)));
		}
		var topLight = fluidLight(cell), topColor = scaleRGB(tint, cardinal[1]);
		// FluidState.shouldRenderBackwardUpFace(level, pos.above())
		var back = false;
		for (var bz = -1; bz <= 1 && !back; bz++) {
			for (var bx = -1; bx <= 1; bx++) {
				var bs = states[cU + bx + bz * H];
				if (sFluidGroup[bs] !== group && (sFlags[bs] & F_SOLID_RENDER) === 0) { back = true; break; }
			}
		}
		fluidFace(layer, fr(x + 0), fr(y + hNW), fr(z + 0), u00, v00, fr(x + 0), fr(y + hSW), z1, u01, v01,
			x1, fr(y + hSE), z1, u10, v10, x1, fr(y + hNE), fr(z + 0), u11, v11, topColor, topLight, back, 1);
	}
	if (renderDown) {
		var yb = fr(y + bottomOffs);
		fluidFace(layer, x, yb, z, still.u0, still.v0, x1, yb, z, still.u1, still.v0, x1, yb, z1, still.u1, still.v1,
			x, yb, z1, still.u0, still.v1, scaleRGB(tint, cardinal[0]), fluidLight(cD), false, 0);
	}
	var sideLight = fluidLight(cell);
	for (var hi = 0; hi < 4; hi++) {
		var faceDir = HORIZ[hi], hh0, hh1, fx0, fz0, fx1, fz1, cond, faceState;
		if (faceDir === 2) {
			hh0 = hNW; hh1 = hNE; fx0 = x; fx1 = x1; fz0 = fr(z + OFFS); fz1 = fz0; cond = renderNorth; faceState = sN;
		} else if (faceDir === 3) {
			hh0 = hSE; hh1 = hSW; fx0 = x1; fx1 = x; fz0 = fr(z1 - OFFS); fz1 = fz0; cond = renderSouth; faceState = sS;
		} else if (faceDir === 4) {
			hh0 = hSW; hh1 = hNW; fx0 = fr(x + OFFS); fx1 = fx0; fz0 = z1; fz1 = z; cond = renderWest; faceState = sW;
		} else {
			hh0 = hNE; hh1 = hSE; fx0 = fr(x1 - OFFS); fx1 = fx0; fz0 = z; fz1 = z1; cond = renderEast; faceState = sE;
		}
		if (cond && !fluidOccluded(faceDir, Math.max(hh0, hh1), faceState)) {
			var sprite = flowing, isOverlay = false;
			if (model.overlay && (sFlags[faceState] & F_OVERLAY_NEIGHBOUR)) { sprite = overlay; isOverlay = true; }
			var su0 = spriteU(sprite, 0), su1 = spriteU(sprite, 0.5);
			var sv01 = spriteV(sprite, fr(fr(1 - hh0) * 0.5)), sv02 = spriteV(sprite, fr(fr(1 - hh1) * 0.5)), sv1 = spriteV(sprite, 0.5);
			var shadeSide = faceDir < 4 ? cardinal[2] : cardinal[4];
			var faceColor = scaleRGB(tint, fr(cardinal[1] * shadeSide));
			var yb2 = fr(y + bottomOffs);
			fluidFace(layer, fx0, fr(y + hh0), fz0, su0, sv01, fx1, fr(y + hh1), fz1, su1, sv02, fx1, yb2, fz1, su1, sv1,
				fx0, yb2, fz0, su0, sv1, faceColor, sideLight, !isOverlay, faceDir);
		}
	}
}

var visBits = new Uint8Array(4096), visQueue = new Int32Array(4096), visEdges = null;
function visResolve(opaque, out) {
	if (opaque < 256) { out[0] = -1; out[1] = 15; return; }
	out[0] = 0; out[1] = 0;
	if (opaque === 4096) { return; }
	if (visEdges === null) {
		visEdges = new Int32Array(1352);
		var n = 0;
		for (var ex = 0; ex < 16; ex++) { for (var ey = 0; ey < 16; ey++) { for (var ez = 0; ez < 16; ez++) {
			if (ex === 0 || ex === 15 || ey === 0 || ey === 15 || ez === 0 || ez === 15) { visEdges[n++] = ex | ey << 8 | ez << 4; }
		} } }
	}
	for (var e = 0; e < 1352; e++) {
		var startIndex = visEdges[e];
		if (visBits[startIndex]) { continue; }
		var faces = 0, head = 0, tail = 0;
		visQueue[tail++] = startIndex; visBits[startIndex] = 1;
		while (head < tail) {
			var index = visQueue[head++];
			var x = index & 15, y = index >> 8 & 15, z = index >> 4 & 15;
			if (x === 0) { faces |= 16; } else if (x === 15) { faces |= 32; }
			if (y === 0) { faces |= 1; } else if (y === 15) { faces |= 2; }
			if (z === 0) { faces |= 4; } else if (z === 15) { faces |= 8; }
			if (y !== 0 && !visBits[index - 256]) { visBits[index - 256] = 1; visQueue[tail++] = index - 256; }
			if (y !== 15 && !visBits[index + 256]) { visBits[index + 256] = 1; visQueue[tail++] = index + 256; }
			if (z !== 0 && !visBits[index - 16]) { visBits[index - 16] = 1; visQueue[tail++] = index - 16; }
			if (z !== 15 && !visBits[index + 16]) { visBits[index + 16] = 1; visQueue[tail++] = index + 16; }
			if (x !== 0 && !visBits[index - 1]) { visBits[index - 1] = 1; visQueue[tail++] = index - 1; }
			if (x !== 15 && !visBits[index + 1]) { visBits[index + 1] = 1; visQueue[tail++] = index + 1; }
		}
		for (var d1 = 0; d1 < 6; d1++) {
			if (!(faces >> d1 & 1)) { continue; }
			for (var d2 = 0; d2 < 6; d2++) {
				if (faces >> d2 & 1) {
					var bit = d1 + d2 * 6;
					if (bit < 32) { out[0] |= 1 << bit; } else { out[1] |= 1 << (bit - 32); }
				}
			}
		}
	}
}

var visOut = new Int32Array(2);
var OUT_SHRINK_INTS = 262144;
var MAX_POOL_OUT = 524288;
function runJob(buf, len) {
	var t0 = performance.now();
	var head = new Int32Array(buf, 0, 16), headF = new Float32Array(buf, 0, 16);
	var jobId = head[1], jobEpoch = head[2], flags = head[3];
	var halo = head[14] || 18;
	H = halo; HH = H * H; PAD = (H - 16) >> 1;
	if (dirStepH !== H) {
		dirStepH = H;
		for (var ds = 0; ds < 6; ds++) {
			DIR_STEP[ds] = STEP_X[ds] + STEP_Y[ds] * HH + STEP_Z[ds] * H;
		}
	}
	var cells = H * H * H;
	states = new Uint16Array(buf, 64, cells);
	light = new Uint8Array(buf, 64 + cells * 2, cells);
	var extraAt = 64 + cells * 3, extraBytes = head[13];
	exI = new Int32Array(buf, extraAt, extraBytes >> 2);
	exF = new Float32Array(buf, extraAt, extraBytes >> 2);
	ao = (flags & 1) !== 0;
	declined = "";
	if (jobEpoch !== epoch) { declined = "epoch " + jobEpoch + " != " + epoch; }
	if (ao && PAD < 2) { declined = "smooth lighting needs a halo of 2"; }
	var i, ox = head[10], oy = head[11], oz = head[12];
	for (i = 0; i < 6; i++) { cardinal[i] = headF[4 + i]; grayByDir[i] = gray(cardinal[i]); }
	if (extraUsedN > 0) {
		for (i = 0; i < extraUsedN; i++) { cellExtra[extraUsed[i]] = -1; }
		extraUsedN = 0;
	}
	for (i = 0; i < exI.length;) {
		var w = exI[i], exFlags = w >> 16 & 255, colours = w >>> 24 & 255;
		var cellIdx = w & 65535;
		if (cellIdx < 4096) {
			if (cellExtra[cellIdx] === -1) { extraUsed[extraUsedN++] = cellIdx; }
			cellExtra[cellIdx] = i;
		}
		i += 1 + ((exFlags & EX_OFFSET) ? 3 : 0) + ((exFlags & EX_SEED) ? 2 : 0) + colours;
	}
	OUT_N[0] = 0; OUT_N[1] = 0; OUT_N[2] = 0;
	sprites.clear();
	visBits.fill(0);
	var opaque = 0;
	if (!declined && sKnown === null) { declined = "no definitions loaded"; }
	if (!declined) {
		for (i = 0; i < cells; i++) {
			var hsid = states[i];
			if (hsid >= stateCap || !sKnown[hsid]) { declined = "undefined state " + hsid; break; }
		}
	}
	if (!declined) {
		for (var z = 0; z < 16 && !declined; z++) {
			for (var y = 0; y < 16 && !declined; y++) {
				var cell = ((y + PAD) * H + (z + PAD)) * H + PAD;
				for (var x = 0; x < 16; x++, cell++) {
					var sid = states[cell];
					var fl = sFlags[sid];
					if (fl & F_AIR) { continue; }
					if (fl & F_SOLID_RENDER) { visBits[x | y << 8 | z << 4] = 1; opaque++; }
					if (sFluidGroup[sid] !== 0) { tesselateFluid(sid, cell, x, y, z); }
					if (fl & F_MODEL) { tesselateBlock(sid, cell, x, y, z, ox, oy, oz); }
					if (declined) { break; }
				}
			}
		}
	}
	states = null; light = null; exI = null; exF = null;
	var out, oh, ret = null;
	if (declined) {
		if (buf.byteLength >= 64) {
			out = buf;
		} else {
			out = new ArrayBuffer(64);
		}
		oh = new Int32Array(out, 0, 16);
		oh.fill(0);
		oh[0] = 2; oh[1] = jobId; oh[2] = jobEpoch; oh[3] = 1;
		postMessage({ declined: declined, job: jobId });
		postMessage({ buf: out, len: 64 }, [out]);
		return;
	}
	visResolve(opaque, visOut);
	var animated = sprites.size, n0 = OUT_N[0], n1 = OUT_N[1], n2 = OUT_N[2];
	var totalBytes = 64 + animated * 4 + (n0 + n1 + n2) * 4;
	if (buf.byteLength >= totalBytes) {
		out = buf;
	} else {
		var alloc = totalBytes <= MAX_POOL_OUT ? ((totalBytes + 4095) & ~4095) : totalBytes;
		out = new ArrayBuffer(alloc);
		ret = buf;
	}
	oh = new Int32Array(out, 0, totalBytes >> 2);
	oh.fill(0, 0, 16);
	oh[0] = 2; oh[1] = jobId; oh[2] = jobEpoch; oh[3] = 0;
	oh[4] = visOut[0]; oh[5] = visOut[1];
	oh[6] = n0 * 4; oh[7] = n1 * 4; oh[8] = n2 * 4;
	oh[9] = animated;
	var p = 16;
	sprites.forEach(function (id) { oh[p++] = id; });
	if (n0) { oh.set(OUT_I[0].subarray(0, n0), p); p += n0; }
	if (n1) { oh.set(OUT_I[1].subarray(0, n1), p); p += n1; }
	if (n2) { oh.set(OUT_I[2].subarray(0, n2), p); }
	oh[11] = Math.round((performance.now() - t0) * 1000);
	for (var l = 0; l < 3; l++) {
		if (OUT_I[l] !== null && OUT_I[l].length > OUT_SHRINK_INTS) {
			OUT_I[l] = null; OUT_F[l] = null;
		}
	}
	if (ret) {
		postMessage({ buf: out, len: totalBytes, ret: ret }, [out, ret]);
	} else {
		postMessage({ buf: out, len: totalBytes }, [out]);
	}
}

// BEGIN_MESH_WASM_B64
var MESH_WASM_B64 = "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BAAgAEGQofoIaiAB/QsEACAAQYABaiIAQZD/A0kNAAtBkH8hAANAIABBgKK2CmogAf0LBAAgAEHwobYKaiAB/QsEACAAQeChtgpqIAH9CwQAIABB0KG2CmogAf0LBAAgAEHAobYKaiAB/QsEACAAQbChtgpqIAH9CwQAIABBoKG2CmogAf0LBAAgAEGQobYKaiAB/QsEACAAQYABaiIAQZAfSQ0AC0EAQf//AzsBoICyBkEAQf//AzsBooCyBkEAQf//AzsBpICyBkEAQf//AzsBpoCyBkEAQf//AzsBqICyBkEAQf//AzsBqoCyBkEAQf//AzsBrICyBkEAQf//AzsBroCyBkEAQf//AzsBsICyBkEAQf//AzsBsoCyBkEAQf//AzsBtICyBkEAQf//AzsBtoCyBkEAQf//AzsBuICyBkEAQf//AzsBuoCyBkEAQf//AzsBvICyBkEAQf//AzsBvoCyBkEAQQE6AKGgtgpBAEEANgKYgISAAEEAQQA2ApSAhIAAQXAhAANAIABBoIH3C2r9DP////////////////////8iAf0LBAAgAEGQgfcLaiAB/QsEACAAQYCB9wtqIAH9CwQAIABB8ID3C2ogAf0LBAAgAEHggPcLaiAB/QsEACAAQdCA9wtqIAH9CwQAIABBwID3C2ogAf0LBAAgAEGwgPcLaiAB/QsEACAAQYABaiIAQeH/AUkNAAtBgIB/IQADQCAAQeCDpgxqQQA6AAAgAEGgg6YMakEAOgAAIABB4IKmDGpBADoAACAAQaCCpgxqQQA6AAAgAEHggaYMakEAOgAAIABBoIGmDGpBADoAACAAQeCApgxqQQA6AAAgAEGggKYMakEAOgAAIABBgARqIgANAAtBAEEANgKggISAAEEAQQA6AJyAhIAAQQBBADYCpICEgABBAEEANgKogISAAAsGAEGAgBALBgBBgIAiCwYAQYCAMgsHAEGAgIADC5wcAxt/D30BewJAQQAtAIyAhIAADQAQgICAgAAaC0F/IQICQCABQQhIDQAgACgAAEEBRw0AQQAhAiAAKAAEQQAoApCAhIAARw0AIAFBCEYNACAAQQNqIQMgAEEGaiEEQQghBQNAIAUiBkEBaiEHQXwhAgJAAkACQAJAAkACQCAAIAZqIggtAABBf2oOBQABAgMEBwsCQCAGQSNqIgUgAUwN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";
// END_MESH_WASM_B64

var W_B64_LUT = null;
function decodeWasmBase64(b64) {
	if (W_B64_LUT === null) {
		W_B64_LUT = new Int8Array(128).fill(-1);
		var alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
		for (var k = 0; k < 64; k++) { W_B64_LUT[alpha.charCodeAt(k)] = k; }
	}
	var len = b64.length;
	while (len > 0 && b64.charCodeAt(len - 1) <= 32) { len--; }
	var pad = 0;
	if (len >= 1 && b64.charCodeAt(len - 1) === 61) { pad++; }
	if (len >= 2 && b64.charCodeAt(len - 2) === 61) { pad++; }
	var outLen = Math.max(0, ((len * 3) >>> 2) - pad);
	var out = new Uint8Array(outLen);
	var o = 0, acc = 0, bits = 0;
	for (var i = 0; i < len; i++) {
		var c = b64.charCodeAt(i);
		if (c === 61) { break; }
		if (c >= 128) { continue; }
		var v = W_B64_LUT[c];
		if (v < 0) { continue; }
		acc = (acc << 6) | v;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[o++] = (acc >> bits) & 255;
		}
	}
	return o === outLen ? out : out.slice(0, o);
}

var wasmMesh = null;
var wasmDefsSeen = 0;
var wasmLastTags = null;
var wasmDefHistory = [];

function wasmMemU8(w) {
	var b = w.mem.buffer;
	if (w.memBuf !== b) {
		w.memBuf = b;
		w.memU8 = new Uint8Array(b);
	}
	return w.memU8;
}

function initWasmMesh() {
	try {
		if (typeof self !== "undefined" && self.__minecraftWebDisableWasmMesh) { return null; }
		if (typeof location !== "undefined" && location && location.search &&
			/(?:^|[?&])nowasmmesh(?:[=&]|$)/.test(location.search)) { return null; }
		if (typeof WebAssembly !== "object" || WebAssembly === null ||
			typeof WebAssembly.Module !== "function" || typeof WebAssembly.Instance !== "function") { return null; }
		if (typeof MESH_WASM_B64 !== "string" || MESH_WASM_B64.length < 16) { return null; }
		var bytes = decodeWasmBase64(MESH_WASM_B64);
		if (bytes.byteLength < 8 || bytes[0] !== 0 || bytes[1] !== 97 || bytes[2] !== 115 || bytes[3] !== 109) { return null; }
		var mod = new WebAssembly.Module(bytes);
		var inst = new WebAssembly.Instance(mod, {});
		var ex = inst && inst.exports;
		if (!ex || !ex.memory ||
			typeof ex.wasm_init !== "function" ||
			typeof ex.wasm_reset !== "function" ||
			typeof ex.wasm_job_in_ptr !== "function" ||
			typeof ex.wasm_job_in_cap !== "function" ||
			typeof ex.wasm_out_ptr !== "function" ||
			typeof ex.wasm_out_cap !== "function" ||
			typeof ex.wasm_read_defs !== "function" ||
			typeof ex.wasm_read_tags !== "function" ||
			typeof ex.wasm_run_job !== "function") { return null; }
		if ((ex.wasm_init() | 0) < 0) { return null; }
		var inPtr = ex.wasm_job_in_ptr() >>> 0;
		var inCap = ex.wasm_job_in_cap() | 0;
		var outPtr = ex.wasm_out_ptr() >>> 0;
		var outCap = ex.wasm_out_cap() | 0;
		var memBuf = ex.memory.buffer;
		var memLen = memBuf.byteLength;
		if (inCap < 64 || outCap < 64 || inPtr + inCap > memLen || outPtr + outCap > memLen) { return null; }
		return {
			ex: ex,
			mem: ex.memory,
			memBuf: memBuf,
			memU8: new Uint8Array(memBuf),
			inPtr: inPtr,
			inCap: inCap,
			outPtr: outPtr,
			outCap: outCap
		};
	} catch (e) {
		return null;
	}
}

function disableWasmToJs() {
	var history = wasmDefHistory;
	wasmDefHistory = [];
	wasmMesh = null;
	if (SIN === null) { initTrig(); }
	resetDefs(lastResetStateCount);
	for (var hi = 0; hi < history.length; hi++) {
		try { readDefs(history[hi], true); } catch (e) { /* ignore */ }
	}
	if (wasmLastTags !== null) {
		try { readTags(wasmLastTags); } catch (e) { /* ignore */ }
		wasmLastTags = null;
	}
}

function wasmFlushDefsChunk(w, srcU8, defEpoch, from, to) {
	var len = 8 + (to - from);
	var memU8 = wasmMemU8(w);
	var dv = new DataView(memU8.buffer, w.inPtr, 8);
	dv.setInt32(0, 1, true);
	dv.setInt32(4, defEpoch, true);
	memU8.set(srcU8.subarray(from, to), w.inPtr + 8);
	var rc = w.ex.wasm_read_defs(w.inPtr, len) | 0;
	wasmMemU8(w);
	return rc;
}

function wasmFeedDefs(w, buf) {
	var end = buf.byteLength;
	if (end < 8) { return -1; }
	var dv = new DataView(buf);
	var defEpoch = dv.getInt32(4, true);
	if (defEpoch !== epoch) { return 0; }
	var srcU8 = new Uint8Array(buf);
	var named = sendNamesEnabled ? [] : null;
	var fast = end <= w.inCap;
	var rc = 0;
	if (fast) {
		wasmMemU8(w).set(srcU8, w.inPtr);
		rc = w.ex.wasm_read_defs(w.inPtr, end) | 0;
		wasmMemU8(w);
		if (rc < 0) { return rc; }
		if (named === null) { return 0; }
	}
	var p = 8, chunkStart = 8;
	while (p < end) {
		var recStart = p;
		var rec = dv.getUint8(p); p += 1;
		if (rec === 1) {
			if (p + 34 > end) { return -2; }
			p += 34;
		} else if (rec === 2) {
			if (p + 3 > end) { return -2; }
			p += 3;
			for (var b = 0; b < 7; b++) {
				if (p + 2 > end) { return -2; }
				var n = dv.getUint16(p, true); p += 2;
				var qBytes = n * 88;
				if (p + qBytes > end) { return -2; }
				p += qBytes;
			}
		} else if (rec === 3) {
			if (p + 3 > end) { return -2; }
			var mkind = dv.getUint8(p + 2); p += 3;
			if (mkind === 0) {
				if (p + 2 > end) { return -2; }
				p += 2;
			} else if (mkind === 1) {
				if (p + 6 > end) { return -2; }
				var cn = dv.getUint16(p, true); p += 6;
				if (p + cn * 6 > end) { return -2; }
				p += cn * 6;
			} else {
				if (p + 2 > end) { return -2; }
				var mn = dv.getUint16(p, true); p += 2;
				if (p + mn * 2 > end) { return -2; }
				p += mn * 2;
			}
		} else if (rec === 4) {
			if (p + 59 > end) { return -2; }
			p += 59;
		} else if (rec === 5) {
			if (p + 47 > end) { return -2; }
			var id = dv.getUint16(p, true);
			var need = dv.getInt32(p + 6, true);
			var nlen = dv.getUint16(p + 45, true);
			p += 47;
			if (p + nlen > end) { return -2; }
			if (named !== null) {
				named.push([id, decodeAscii(srcU8, p, nlen), need]);
			}
			p += nlen;
		} else {
			return -4;
		}
		if (!fast && 8 + (p - chunkStart) > w.inCap) {
			if (recStart === chunkStart) { return -3; }
			rc = wasmFlushDefsChunk(w, srcU8, defEpoch, chunkStart, recStart);
			if (rc < 0) { return rc; }
			chunkStart = recStart;
			if (8 + (p - chunkStart) > w.inCap) { return -3; }
		}
	}
	if (!fast && chunkStart < end) {
		rc = wasmFlushDefsChunk(w, srcU8, defEpoch, chunkStart, end);
		if (rc < 0) { return rc; }
	}
	if (named !== null && named.length) { postMessage({ names: named }); }
	return 0;
}

function wasmFeedTags(w, buf) {
	if (buf.byteLength < 16) {
		wasmLastTags = null;
		return -1;
	}
	if (buf.byteLength > w.inCap) { return -3; }
	var h = new Int32Array(buf, 0, 4);
	var on = h[1] !== 0 && h[2] > 0 && buf.byteLength >= 16 + h[2] * 8;
	wasmLastTags = on ? buf.slice(0) : null;
	wasmMemU8(w).set(new Uint8Array(buf), w.inPtr);
	var rc = w.ex.wasm_read_tags(w.inPtr, buf.byteLength) | 0;
	wasmMemU8(w);
	return rc;
}

function wasmDeclineReason(rc) {
	if (rc === -1) { return "wasm: undefined state"; }
	if (rc === -2) { return "wasm: unsupported feature"; }
	if (rc === -3) { return "wasm: epoch or halo mismatch"; }
	if (rc === -4) { return "wasm: missing cell data"; }
	if (rc === -5) { return "wasm: buffer overflow"; }
	return "wasm: declined (" + rc + ")";
}

function postWasmDecline(jobId, jobEpoch, reason, buf) {
	var out = (buf && buf.byteLength >= 64) ? buf : new ArrayBuffer(64);
	var oh = new Int32Array(out, 0, 16);
	oh.fill(0);
	oh[0] = 2; oh[1] = jobId; oh[2] = jobEpoch; oh[3] = 1;
	postMessage({ declined: reason, job: jobId });
	postMessage({ buf: out, len: 64 }, [out]);
}

function runJobWasm(w, buf, len) {
	var t0 = performance.now();
	var headLen = len >= 12 ? 3 : (len >> 2);
	var hdr = new Int32Array(buf, 0, headLen);
	var jobId = headLen > 1 ? hdr[1] : 0;
	var jobEpoch = headLen > 2 ? hdr[2] : 0;
	if (len < 64 || len > w.inCap) {
		postWasmDecline(jobId, jobEpoch, len < 64 ? "wasm: truncated job" : ("wasm: job input " + len + " > " + w.inCap), buf);
		return;
	}
	var memU8 = wasmMemU8(w);
	memU8.set(new Uint8Array(buf, 0, len), w.inPtr);
	var rc = w.ex.wasm_run_job(w.inPtr, len) | 0;
	memU8 = wasmMemU8(w);
	if (rc > 0 && rc <= w.outCap && w.outPtr + rc <= memU8.byteLength) {
		var outBuf, ret = null;
		if (buf.byteLength >= rc) {
			outBuf = buf;
		} else {
			var alloc = rc <= MAX_POOL_OUT ? ((rc + 4095) & ~4095) : rc;
			outBuf = new ArrayBuffer(alloc);
			ret = buf;
		}
		new Uint8Array(outBuf, 0, rc).set(memU8.subarray(w.outPtr, w.outPtr + rc));
		if (rc >= 64) {
			new Int32Array(outBuf, 0, 16)[11] = Math.round((performance.now() - t0) * 1000);
		}
		if (ret) {
			postMessage({ buf: outBuf, len: rc, ret: ret }, [outBuf, ret]);
		} else {
			postMessage({ buf: outBuf, len: rc }, [outBuf]);
		}
		return;
	}
	postWasmDecline(jobId, jobEpoch, rc > 0 ? "wasm: output overflow" : wasmDeclineReason(rc), buf);
}

if (typeof self !== "undefined" && typeof postMessage === "function" && typeof importScripts === "function") {
	wasmMesh = initWasmMesh();
	MESH_WASM_B64 = null;
	W_B64_LUT = null;
	if (wasmMesh === null) { initTrig(); }
	self.onmessage = function (e) {
		var d = e.data;
		var buf, len;
		if (d instanceof ArrayBuffer) {
			buf = d;
			len = d.byteLength;
		} else if (d && d.buf instanceof ArrayBuffer) {
			buf = d.buf;
			len = d.len | 0;
		} else if (d && typeof d.sendNames === "boolean") {
			sendNamesEnabled = d.sendNames;
			return;
		} else {
			return;
		}
		if (len < 8 || len > buf.byteLength) { return; }
		var kind = new Int32Array(buf, 0, 2);
		if (kind[0] === 2) {
			try {
				if (wasmMesh !== null) {
					runJobWasm(wasmMesh, buf, len);
				} else {
					runJob(buf, len);
				}
			} catch (err) {
				states = null; light = null; exI = null; exF = null;
				var jn = len >= 12 ? 3 : (len >> 2);
				var job = new Int32Array(buf, 0, jn);
				var jid = jn > 1 ? job[1] : 0;
				var jep = jn > 2 ? job[2] : 0;
				var out = buf.byteLength >= 64 ? buf : new ArrayBuffer(64);
				var oh = new Int32Array(out, 0, 16);
				oh.fill(0);
				oh[0] = 2; oh[1] = jid; oh[2] = jep; oh[3] = 2;
				postMessage({ declined: "kernel error: " + (err && err.stack || err), job: jid });
				postMessage({ buf: out, len: 64 }, [out]);
			}
		} else if (kind[0] === 1) {
			if (kind[1] === epoch) {
				if (wasmMesh !== null) {
					var drc = -1;
					try { drc = wasmFeedDefs(wasmMesh, buf); } catch (err) { drc = -1; }
					if (drc < 0) {
						disableWasmToJs();
						readDefs(buf);
					} else {
						wasmDefHistory.push(buf);
						wasmDefsSeen++;
					}
				} else {
					readDefs(buf);
				}
			}
		} else if (kind[0] === 3) {
			epoch = kind[1];
			lastResetStateCount = len >= 16 ? (new Int32Array(buf, 0, 4)[3] | 0) : 0;
			wasmDefHistory = [];
			if (wasmMesh !== null) {
				wasmDefsSeen = 0;
				wasmLastTags = null;
				try {
					wasmMesh.ex.wasm_reset(epoch);
					wasmMemU8(wasmMesh);
				} catch (err) {
					disableWasmToJs();
				}
			} else {
				resetDefs(lastResetStateCount);
			}
		} else if (kind[0] === 4) {
			if (wasmMesh !== null) {
				var trc = -1;
				try { trc = wasmFeedTags(wasmMesh, buf); } catch (err) { trc = -99; }
				if (trc === -99 || (trc < 0 && len > wasmMesh.inCap)) {
					disableWasmToJs();
					readTags(buf);
				}
			} else {
				readTags(buf);
			}
		}
	};
	postMessage({ ready: true, caps: KERNEL_CAPS, capsHalo2: KERNEL_CAPS_HALO2, tags: true, wasm: wasmMesh !== null });
}

if (typeof module !== "undefined") {
	// node test hook (scripts/phone_bench/mesh_kernel_test.mjs)
	module.exports = {
		mthSeed: function (x, y, z) { mthSeed(x, y, z); return [seedLo, seedHi]; },
		rngSetSeed: rngSetSeed, rngNext: rngNext, rngNextInt: rngNextInt,
		initTrig: initTrig, mthAtan2: mthAtan2, mthSin: mthSin, mthCos: mthCos, fastInvSqrt: fastInvSqrt
	};
}
