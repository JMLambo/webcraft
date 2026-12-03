/*
 * minecraft-web-jvm-translator.js
 *
 * 100% offline, zero-dependency, in-browser JVM .jar / .class parser,
 * bytecode-to-JavaScript basic-block compiler, invokedynamic runtime,
 * and Fabric mod loader for minecraft-web / Minecraft 26.3 WASM-GC.
 *
 * Safe for single-file HTML/XHTML/XML/SVG offline inlining.
 */
(function (globalScope) {
	"use strict";

	const CL_ORDER = new Uint8Array([
		16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15
	]);

	const LEN_BASE = new Uint16Array([
		3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
		35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258
	]);

	const LEN_EXTRA = new Uint8Array([
		0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
		3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0
	]);

	const DIST_BASE = new Uint16Array([
		1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
		257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193,
		12289, 16385, 24577
	]);

	const DIST_EXTRA = new Uint8Array([
		0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
		7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13
	]);

	const FAST_BITS = 9;
	const FAST_SIZE = 1 << FAST_BITS;
	const FAST_MASK = FAST_SIZE - 1;

	function buildHuffmanInto(lengths, start, count, counts, offsets, symbols, fast) {
		counts.fill(0);
		let maxBits = 0;
		for (let i = 0; i < count; i++) {
			const len = lengths[start + i];
			if (len > 0) {
				counts[len]++;
				if (len > maxBits) maxBits = len;
			}
		}
		let total = 0;
		for (let len = 1; len <= 15; len++) {
			offsets[len] = total;
			total += counts[len];
		}
		for (let i = 0; i < count; i++) {
			const len = lengths[start + i];
			if (len > 0) {
				symbols[offsets[len]++] = i;
			}
		}
		fast.fill(0);
		let code = 0;
		let idx = 0;
		for (let len = 1; len <= maxBits; len++) {
			const cnt = counts[len];
			if (len <= FAST_BITS) {
				const step = 1 << len;
				for (let k = 0; k < cnt; k++) {
					const sym = symbols[idx++];
					let rev = 0;
					let c = code;
					for (let b = 0; b < len; b++) {
						rev = (rev << 1) | (c & 1);
						c >>>= 1;
					}
					const entry = (sym << 4) | len;
					for (let fill = rev; fill < FAST_SIZE; fill += step) {
						fast[fill] = entry;
					}
					code++;
				}
			} else {
				idx += cnt;
				code += cnt;
			}
			code <<= 1;
		}
		return maxBits;
	}

	function buildHuffman(lengths, start, count) {
		const counts = new Int32Array(16);
		const offsets = new Int32Array(16);
		const symbols = new Int32Array(count);
		const fast = new Int32Array(FAST_SIZE);
		const maxBits = buildHuffmanInto(lengths, start, count, counts, offsets, symbols, fast);
		return { counts, symbols, fast, maxBits };
	}

	const _inflClLens = new Uint8Array(19);
	const _inflLengths = new Uint8Array(320);
	const _inflOffsets = new Int32Array(16);
	const _inflClTree = { counts: new Int32Array(16), symbols: new Int32Array(19), fast: new Int32Array(FAST_SIZE), maxBits: 0 };
	const _inflLitTree = { counts: new Int32Array(16), symbols: new Int32Array(288), fast: new Int32Array(FAST_SIZE), maxBits: 0 };
	const _inflDistTree = { counts: new Int32Array(16), symbols: new Int32Array(32), fast: new Int32Array(FAST_SIZE), maxBits: 0 };

	const FIXED_LIT_TREE = (function () {
		const lens = new Uint8Array(288);
		lens.fill(8, 0, 144);
		lens.fill(9, 144, 256);
		lens.fill(7, 256, 280);
		lens.fill(8, 280, 288);
		return buildHuffman(lens, 0, 288);
	})();

	const FIXED_DIST_TREE = (function () {
		const lens = new Uint8Array(32);
		lens.fill(5);
		return buildHuffman(lens, 0, 32);
	})();

	function inflateRaw(src, expectedSize) {
		const srcLen = src.length;
		let bytePos = 0;
		let bitBuf = 0;
		let bitCount = 0;

		let outCap = expectedSize > 0 ? expectedSize : Math.max(srcLen * 2, 1024);
		let out = new Uint8Array(outCap);
		let outPos = 0;

		function ensureOut(extra) {
			const needed = outPos + extra;
			if (needed <= outCap) return;
			let nextCap = outCap;
			while (nextCap < needed) {
				nextCap = nextCap < 65536 ? nextCap * 2 : (nextCap + (nextCap >>> 1));
			}
			const next = new Uint8Array(nextCap);
			next.set(out.subarray(0, outPos));
			out = next;
			outCap = nextCap;
		}

		function readBits(n) {
			if (n === 0) return 0;
			while (bitCount < n) {
				if (bytePos >= srcLen) {
					throw new Error("Unexpected end of DEFLATE stream");
				}
				bitBuf |= src[bytePos++] << bitCount;
				bitCount += 8;
			}
			const val = bitBuf & ((1 << n) - 1);
			bitBuf >>>= n;
			bitCount -= n;
			return val;
		}

		function decodeSym(huff) {
			while (bitCount < 15 && bytePos < srcLen) {
				bitBuf |= src[bytePos++] << bitCount;
				bitCount += 8;
			}
			const f = huff.fast[bitBuf & FAST_MASK];
			if (f !== 0) {
				const flen = f & 15;
				if (flen <= bitCount) {
					bitBuf >>>= flen;
					bitCount -= flen;
					return f >>> 4;
				}
			}
			let code = 0;
			let first = 0;
			let index = 0;
			const maxBits = huff.maxBits;
			const counts = huff.counts;
			const symbols = huff.symbols;
			for (let len = 1; len <= maxBits; len++) {
				if (bitCount === 0) {
					if (bytePos >= srcLen) {
						throw new Error("Truncated DEFLATE Huffman code");
					}
					bitBuf = src[bytePos++];
					bitCount = 8;
				}
				code |= (bitBuf & 1);
				bitBuf >>>= 1;
				bitCount--;
				const cnt = counts[len];
				if (code - cnt < first) {
					return symbols[index + (code - first)];
				}
				index += cnt;
				first = (first + cnt) << 1;
				code <<= 1;
			}
			throw new Error("Invalid DEFLATE Huffman code");
		}

		let bfinal = 0;
		while (!bfinal) {
			bfinal = readBits(1);
			const btype = readBits(2);
			if (btype === 0) {
				// Stored uncompressed block: align to byte boundary & put back unread bytes
				const drop = bitCount & 7;
				bitBuf >>>= drop;
				bitCount -= drop;
				const unreadBytes = bitCount >>> 3;
				bytePos -= unreadBytes;
				bitBuf = 0;
				bitCount = 0;
				if (bytePos + 4 > srcLen) {
					throw new Error("Truncated DEFLATE stored block header");
				}
				const len = src[bytePos] | (src[bytePos + 1] << 8);
				const nlen = src[bytePos + 2] | (src[bytePos + 3] << 8);
				bytePos += 4;
				if ((len ^ 0xFFFF) !== nlen) {
					throw new Error("Corrupt DEFLATE stored block length");
				}
				if (bytePos + len > srcLen) {
					throw new Error("Truncated DEFLATE stored block payload");
				}
				ensureOut(len);
				out.set(src.subarray(bytePos, bytePos + len), outPos);
				outPos += len;
				bytePos += len;
			} else if (btype === 1 || btype === 2) {
				let litTree;
				let distTree;
				if (btype === 1) {
					litTree = FIXED_LIT_TREE;
					distTree = FIXED_DIST_TREE;
				} else {
					const hlit = readBits(5) + 257;
					const hdist = readBits(5) + 1;
					const hclen = readBits(4) + 4;
					_inflClLens.fill(0);
					for (let i = 0; i < hclen; i++) {
						_inflClLens[CL_ORDER[i]] = readBits(3);
					}
					_inflClTree.maxBits = buildHuffmanInto(_inflClLens, 0, 19, _inflClTree.counts, _inflOffsets, _inflClTree.symbols, _inflClTree.fast);
					const totalLens = hlit + hdist;
					let i = 0;
					while (i < totalLens) {
						const sym = decodeSym(_inflClTree);
						if (sym < 16) {
							_inflLengths[i++] = sym;
						} else if (sym === 16) {
							if (i === 0) throw new Error("Invalid DEFLATE repeat code");
							const rep = 3 + readBits(2);
							const prev = _inflLengths[i - 1];
							for (let r = 0; r < rep && i < totalLens; r++) _inflLengths[i++] = prev;
						} else if (sym === 17) {
							const rep = 3 + readBits(3);
							for (let r = 0; r < rep && i < totalLens; r++) _inflLengths[i++] = 0;
						} else if (sym === 18) {
							const rep = 11 + readBits(7);
							for (let r = 0; r < rep && i < totalLens; r++) _inflLengths[i++] = 0;
						} else {
							throw new Error("Invalid DEFLATE code length symbol: " + sym);
						}
					}
					_inflLitTree.maxBits = buildHuffmanInto(_inflLengths, 0, hlit, _inflLitTree.counts, _inflOffsets, _inflLitTree.symbols, _inflLitTree.fast);
					_inflDistTree.maxBits = buildHuffmanInto(_inflLengths, hlit, hdist, _inflDistTree.counts, _inflOffsets, _inflDistTree.symbols, _inflDistTree.fast);
					litTree = _inflLitTree;
					distTree = _inflDistTree;
				}

				while (true) {
					const sym = decodeSym(litTree);
					if (sym < 256) {
						if (outPos >= outCap) ensureOut(1);
						out[outPos++] = sym;
					} else if (sym === 256) {
						break;
					} else {
						const lenIdx = sym - 257;
						if (lenIdx < 0 || lenIdx >= 29) {
							throw new Error("Invalid DEFLATE length symbol: " + sym);
						}
						const length = LEN_BASE[lenIdx] + readBits(LEN_EXTRA[lenIdx]);
						const distSym = decodeSym(distTree);
						if (distSym < 0 || distSym >= 30) {
							throw new Error("Invalid DEFLATE distance symbol: " + distSym);
						}
						const dist = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym]);
						if (dist > outPos) {
							throw new Error("Invalid DEFLATE back-reference distance");
						}
						ensureOut(length);
						if (dist >= length) {
							out.copyWithin(outPos, outPos - dist, outPos - dist + length);
							outPos += length;
						} else {
							let srcIdx = outPos - dist;
							for (let k = 0; k < length; k++) {
								out[outPos++] = out[srcIdx++];
							}
						}
					}
				}
			} else {
				throw new Error("Invalid DEFLATE block type: " + btype);
			}
		}

		return outPos === out.length ? out : out.slice(0, outPos);
	}

	const utf8Decoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8") : null;

	function decodeUtf8Bytes(bytes) {
		if (utf8Decoder) {
			return utf8Decoder.decode(bytes);
		}
		let out = "";
		let i = 0;
		const len = bytes.length;
		while (i < len) {
			const b0 = bytes[i++];
			if (b0 < 0x80) {
				out += String.fromCharCode(b0);
			} else if ((b0 & 0xE0) === 0xC0 && i < len) {
				const b1 = bytes[i++];
				out += String.fromCharCode(((b0 & 0x1F) << 6) | (b1 & 0x3F));
			} else if ((b0 & 0xF0) === 0xE0 && i + 1 < len) {
				const b1 = bytes[i++];
				const b2 = bytes[i++];
				out += String.fromCharCode(((b0 & 0x0F) << 12) | ((b1 & 0x3F) << 6) | (b2 & 0x3F));
			} else if ((b0 & 0xF8) === 0xF0 && i + 2 < len) {
				const b1 = bytes[i++];
				const b2 = bytes[i++];
				const b3 = bytes[i++];
				const cp = (((b0 & 0x07) << 18) | ((b1 & 0x3F) << 12) | ((b2 & 0x3F) << 6) | (b3 & 0x3F)) - 0x10000;
				out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
			} else {
				out += "\uFFFD";
			}
		}
		return out;
	}

	function parseLenientJson(text) {
		if (!text) return null;
		let s = String(text);
		if (s.charCodeAt(0) === 0xFEFF) s = s.slice(1);
		try {
			return JSON.parse(s);
		} catch (_strictErr) {
			// Fabric Loader uses Gson lenient mode: escape raw control chars inside strings, strip comments & trailing commas
			let out = "";
			let inStr = false;
			let esc = false;
			for (let i = 0, n = s.length; i < n; i++) {
				const ch = s[i];
				const code = s.charCodeAt(i);
				if (inStr) {
					if (esc) {
						out += ch;
						esc = false;
					} else if (ch === "\\") {
						out += ch;
						esc = true;
					} else if (ch === '"') {
						out += ch;
						inStr = false;
					} else if (code < 0x20) {
						if (code === 0x0A) out += "\\n";
						else if (code === 0x0D) out += "\\r";
						else if (code === 0x09) out += "\\t";
						else out += "\\u" + code.toString(16).padStart(4, "0");
					} else {
						out += ch;
					}
				} else {
					if (ch === '"') {
						inStr = true;
						out += ch;
					} else if (ch === "/" && i + 1 < n && s[i + 1] === "/") {
						i += 2;
						while (i < n && s[i] !== "\n") i++;
						if (i < n) out += "\n";
					} else if (ch === "/" && i + 1 < n && s[i + 1] === "*") {
						i += 2;
						while (i + 1 < n && !(s[i] === "*" && s[i + 1] === "/")) i++;
						i++;
					} else {
						out += ch;
					}
				}
			}
			out = out.replace(/,(\s*[}\]])/g, "$1");
			return JSON.parse(out);
		}
	}

	function toUint8Array(input) {
		if (input instanceof Uint8Array) return input;
		if (input instanceof ArrayBuffer) return new Uint8Array(input);
		if (ArrayBuffer.isView(input)) {
			return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
		}
		throw new Error("Expected Uint8Array or ArrayBuffer");
	}

	function readU16LE(b, o) {
		return b[o] | (b[o + 1] << 8);
	}

	function readU32LE(b, o) {
		return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
	}

	function readU64LE(b, o) {
		const lo = readU32LE(b, o);
		const hi = readU32LE(b, o + 4);
		return hi * 4294967296 + lo;
	}

	function scanZipDirectory(input) {
		const bytes = toUint8Array(input);
		const len = bytes.length;
		const entries = new Map();
		if (len < 22) {
			throw new Error("Invalid ZIP/JAR archive (too short)");
		}

		const minEocd = Math.max(0, len - 65557);
		let eocd = -1;
		for (let pos = len - 22; pos >= minEocd; pos--) {
			if (bytes[pos] === 0x50 && bytes[pos + 1] === 0x4B && bytes[pos + 2] === 0x05 && bytes[pos + 3] === 0x06) {
				const commentLen = readU16LE(bytes, pos + 20);
				if (pos + 22 + commentLen === len) {
					eocd = pos;
					break;
				}
				if (eocd === -1 && pos + 22 + commentLen <= len) {
					eocd = pos;
				}
			}
		}
		if (eocd === -1) {
			throw new Error("Invalid ZIP/JAR archive (EOCD record not found)");
		}

		let totalEntries = readU16LE(bytes, eocd + 10);
		let cdSize = readU32LE(bytes, eocd + 12);
		let cdOffset = readU32LE(bytes, eocd + 16);

		if ((totalEntries === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) && eocd >= 20) {
			const loc = eocd - 20;
			if (readU32LE(bytes, loc) === 0x07064B50) {
				const z64Off = readU64LE(bytes, loc + 8);
				if (z64Off + 56 <= len && readU32LE(bytes, z64Off) === 0x06064B50) {
					totalEntries = readU64LE(bytes, z64Off + 32);
					cdSize = readU64LE(bytes, z64Off + 40);
					cdOffset = readU64LE(bytes, z64Off + 48);
				}
			}
		}

		let ptr = cdOffset;
		const cdEnd = Math.min(len, cdOffset + cdSize);
		for (let idx = 0; idx < totalEntries && ptr + 46 <= cdEnd; idx++) {
			if (readU32LE(bytes, ptr) !== 0x02014B50) {
				break;
			}
			const method = readU16LE(bytes, ptr + 10);
			let compSize = readU32LE(bytes, ptr + 20);
			let uncompSize = readU32LE(bytes, ptr + 24);
			const nameLen = readU16LE(bytes, ptr + 28);
			const extraLen = readU16LE(bytes, ptr + 30);
			const commentLen = readU16LE(bytes, ptr + 32);
			let localOff = readU32LE(bytes, ptr + 42);

			const nameStart = ptr + 46;
			const extraStart = nameStart + nameLen;
			const nextPtr = extraStart + extraLen + commentLen;

			if (compSize === 0xFFFFFFFF || uncompSize === 0xFFFFFFFF || localOff === 0xFFFFFFFF) {
				let ex = extraStart;
				const exEnd = Math.min(len, extraStart + extraLen);
				while (ex + 4 <= exEnd) {
					const hdrId = readU16LE(bytes, ex);
					const hdrSize = readU16LE(bytes, ex + 2);
					let fieldPos = ex + 4;
					if (hdrId === 0x0001) {
						if (uncompSize === 0xFFFFFFFF && fieldPos + 8 <= ex + 4 + hdrSize) {
							uncompSize = readU64LE(bytes, fieldPos);
							fieldPos += 8;
						}
						if (compSize === 0xFFFFFFFF && fieldPos + 8 <= ex + 4 + hdrSize) {
							compSize = readU64LE(bytes, fieldPos);
							fieldPos += 8;
						}
						if (localOff === 0xFFFFFFFF && fieldPos + 8 <= ex + 4 + hdrSize) {
							localOff = readU64LE(bytes, fieldPos);
						}
						break;
					}
					ex += 4 + hdrSize;
				}
			}

			let entryName = decodeUtf8Bytes(bytes.subarray(nameStart, nameStart + nameLen));
			entryName = entryName.replace(/\\/g, "/").replace(/^\/+/, "");
			ptr = nextPtr;

			if (!entryName || entryName.endsWith("/")) {
				continue;
			}
			if (localOff + 30 > len || readU32LE(bytes, localOff) !== 0x04034B50) {
				continue;
			}
			const localNameLen = readU16LE(bytes, localOff + 26);
			const localExtraLen = readU16LE(bytes, localOff + 28);
			const dataStart = localOff + 30 + localNameLen + localExtraLen;
			const dataEnd = dataStart + compSize;
			if (dataEnd > len || (method !== 0 && method !== 8)) {
				continue;
			}
			entries.set(entryName, { method, compSize, uncompSize, dataStart, dataEnd });
		}
		return { bytes, entries };
	}

	function extractZipEntry(dir, entry) {
		if (!entry) return null;
		if (entry.method === 0) {
			return dir.bytes.slice(entry.dataStart, entry.dataEnd);
		}
		return inflateRaw(dir.bytes.subarray(entry.dataStart, entry.dataEnd), entry.uncompSize);
	}

	function materializeLazyBuffer(entry) {
		if (!entry) return null;
		if (entry instanceof Uint8Array) return entry;
		if (entry.method === 0) return entry.comp;
		return inflateRaw(entry.comp, entry.uncompSize);
	}

	function unzipJar(input) {
		const dir = scanZipDirectory(input);
		const entries = new Map();
		for (const [entryName, meta] of dir.entries.entries()) {
			entries.set(entryName, extractZipEntry(dir, meta));
		}
		return entries;
	}

	function decodeModifiedUtf8(bytes, offset, length) {
		if (length === 0) return "";
		const end = offset + length;
		// Fast ASCII path (99.9% of JVM constant pool UTF-8 strings)
		let ascii = true;
		for (let k = offset; k < end; k++) {
			if (bytes[k] >= 0x80) {
				ascii = false;
				break;
			}
		}
		if (ascii) {
			if (length <= 32) {
				let s = "";
				for (let k = offset; k < end; k++) s += String.fromCharCode(bytes[k]);
				return s;
			}
			if (utf8Decoder) {
				return utf8Decoder.decode(bytes.subarray(offset, end));
			}
			let s = "";
			for (let k = offset; k < end; k += 4096) {
				s += String.fromCharCode.apply(null, bytes.subarray(k, Math.min(k + 4096, end)));
			}
			return s;
		}
		let out = "";
		let i = offset;
		while (i < end) {
			const b1 = bytes[i++];
			if ((b1 & 0x80) === 0) {
				out += String.fromCharCode(b1);
			} else if ((b1 & 0xE0) === 0xC0) {
				const b2 = i < end ? bytes[i++] : 0;
				out += String.fromCharCode(((b1 & 0x1F) << 6) | (b2 & 0x3F));
			} else if ((b1 & 0xF0) === 0xE0) {
				const b2 = i < end ? bytes[i++] : 0;
				const b3 = i < end ? bytes[i++] : 0;
				out += String.fromCharCode(((b1 & 0x0F) << 12) | ((b2 & 0x3F) << 6) | (b3 & 0x3F));
			} else if ((b1 & 0xF8) === 0xF0 && i + 2 < end) {
				const b2 = bytes[i++];
				const b3 = bytes[i++];
				const b4 = bytes[i++];
				const cp = (((b1 & 0x07) << 18) | ((b2 & 0x3F) << 12) | ((b3 & 0x3F) << 6) | (b4 & 0x3F)) - 0x10000;
				out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
			} else {
				out += String.fromCharCode(b1);
			}
		}
		return out;
	}

	function descToInternalName(desc) {
		if (!desc) return desc;
		if (desc.length > 2 && desc.charCodeAt(0) === 76 && desc.charCodeAt(desc.length - 1) === 59) {
			return desc.slice(1, -1);
		}
		return desc;
	}

	function parseClass(input) {
		const bytes = toUint8Array(input);
		const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		let pos = 0;

		function u1() { return bytes[pos++]; }
		function u2() { const v = dv.getUint16(pos, false); pos += 2; return v; }
		function u4() { const v = dv.getUint32(pos, false); pos += 4; return v; }
		function i4() { const v = dv.getInt32(pos, false); pos += 4; return v; }
		function f4() { const v = Math.fround(dv.getFloat32(pos, false)); pos += 4; return v; }
		function f8() { const v = dv.getFloat64(pos, false); pos += 8; return v; }
		function i8() {
			const hi = dv.getInt32(pos, false);
			const lo = dv.getUint32(pos + 4, false);
			pos += 8;
			return (BigInt(hi) << 32n) | BigInt(lo);
		}

		const magic = u4();
		if (magic !== 0xCAFEBABE) {
			throw new Error("Invalid class file magic: 0x" + magic.toString(16));
		}

		const minorVersion = u2();
		const majorVersion = u2();
		if (majorVersion < 45 || majorVersion > 75) {
			throw new Error("Unsupported class file major version: " + majorVersion);
		}

		const cpCount = u2();
		const cp = new Array(cpCount);
		cp[0] = null;

		for (let i = 1; i < cpCount; i++) {
			const tag = u1();
			switch (tag) {
				case 1: { // Utf8
					const strLen = u2();
					const value = decodeModifiedUtf8(bytes, pos, strLen);
					pos += strLen;
					cp[i] = { tag: 1, value };
					break;
				}
				case 3: // Integer
					cp[i] = { tag: 3, value: i4() };
					break;
				case 4: // Float
					cp[i] = { tag: 4, value: f4() };
					break;
				case 5: // Long (2 slots)
					cp[i] = { tag: 5, value: i8() };
					cp[++i] = null;
					break;
				case 6: // Double (2 slots)
					cp[i] = { tag: 6, value: f8() };
					cp[++i] = null;
					break;
				case 7: // Class
					cp[i] = { tag: 7, nameIndex: u2(), name: null };
					break;
				case 8: // String
					cp[i] = { tag: 8, stringIndex: u2(), value: null };
					break;
				case 9: // Fieldref
				case 10: // Methodref
				case 11: // InterfaceMethodref
					cp[i] = { tag, classIndex: u2(), nameAndTypeIndex: u2(), owner: null, name: null, descriptor: null };
					break;
				case 12: // NameAndType
					cp[i] = { tag: 12, nameIndex: u2(), descriptorIndex: u2(), name: null, descriptor: null };
					break;
				case 15: // MethodHandle
					cp[i] = { tag: 15, referenceKind: u1(), referenceIndex: u2(), ref: null, owner: null, name: null, descriptor: null };
					break;
				case 16: // MethodType
					cp[i] = { tag: 16, descriptorIndex: u2(), descriptor: null };
					break;
				case 17: // Dynamic
				case 18: // InvokeDynamic
					cp[i] = { tag, bootstrapMethodAttrIndex: u2(), nameAndTypeIndex: u2(), name: null, descriptor: null };
					break;
				case 19: // Module
				case 20: // Package
					cp[i] = { tag, nameIndex: u2(), name: null };
					break;
				default:
					throw new Error("Unknown constant pool tag " + tag + " at index " + i);
			}
		}

		function cpUtf8(idx) {
			const e = cp[idx];
			return e && e.tag === 1 ? e.value : "";
		}

		// Resolve constant pool cross-references in dependency order
		for (let i = 1; i < cpCount; i++) {
			const e = cp[i];
			if (!e) continue;
			if (e.tag === 7 || e.tag === 19 || e.tag === 20) {
				e.name = cpUtf8(e.nameIndex);
			} else if (e.tag === 8) {
				e.value = cpUtf8(e.stringIndex);
			} else if (e.tag === 12) {
				e.name = cpUtf8(e.nameIndex);
				e.descriptor = cpUtf8(e.descriptorIndex);
			} else if (e.tag === 16) {
				e.descriptor = cpUtf8(e.descriptorIndex);
			}
		}
		for (let i = 1; i < cpCount; i++) {
			const e = cp[i];
			if (!e) continue;
			if (e.tag === 9 || e.tag === 10 || e.tag === 11) {
				const clsE = cp[e.classIndex];
				const natE = cp[e.nameAndTypeIndex];
				e.owner = clsE ? clsE.name : "";
				e.name = natE ? natE.name : "";
				e.descriptor = natE ? natE.descriptor : "";
			} else if (e.tag === 17 || e.tag === 18) {
				const natE = cp[e.nameAndTypeIndex];
				e.name = natE ? natE.name : "";
				e.descriptor = natE ? natE.descriptor : "";
			}
		}
		for (let i = 1; i < cpCount; i++) {
			const e = cp[i];
			if (e && e.tag === 15) {
				const ref = cp[e.referenceIndex];
				e.ref = ref || null;
				if (ref) {
					e.owner = ref.owner || "";
					e.name = ref.name || "";
					e.descriptor = ref.descriptor || "";
				}
			}
		}

		const accessFlags = u2();
		const thisClassIdx = u2();
		const superClassIdx = u2();
		const name = cp[thisClassIdx] ? cp[thisClassIdx].name : "";
		const superName = superClassIdx !== 0 && cp[superClassIdx] ? cp[superClassIdx].name : null;

		const ifaceCount = u2();
		const interfaces = new Array(ifaceCount);
		for (let i = 0; i < ifaceCount; i++) {
			const idx = u2();
			interfaces[i] = cp[idx] ? cp[idx].name : "";
		}

		function readElementValue(parentVisible) {
			const tag = String.fromCharCode(u1());
			switch (tag) {
				case "B":
				case "I":
				case "S":
				case "F":
				case "D":
				case "J": {
					const idx = u2();
					return { tag, val: cp[idx] ? cp[idx].value : 0 };
				}
				case "Z": {
					const idx = u2();
					return { tag, val: cp[idx] ? cp[idx].value !== 0 : false };
				}
				case "C": {
					const idx = u2();
					return { tag, val: cp[idx] ? String.fromCharCode(cp[idx].value & 0xFFFF) : "\0" };
				}
				case "s": {
					const idx = u2();
					return { tag, val: cpUtf8(idx) };
				}
				case "e": {
					const typeIdx = u2();
					const constIdx = u2();
					return {
						tag,
						val: {
							enumType: cpUtf8(typeIdx),
							constName: cpUtf8(constIdx)
						}
					};
				}
				case "c": {
					const idx = u2();
					const rawDesc = cpUtf8(idx);
					return {
						tag,
						val: {
							className: descToInternalName(rawDesc),
							descriptor: rawDesc
						}
					};
				}
				case "@":
					return { tag, val: readAnnotation(parentVisible) };
				case "[": {
					const arrLen = u2();
					const arr = new Array(arrLen);
					let elemTag = null;
					for (let k = 0; k < arrLen; k++) {
						const ev = readElementValue(parentVisible);
						arr[k] = ev.val;
						if (elemTag === null) elemTag = ev.tag;
					}
					return { tag: elemTag ? ("[" + elemTag) : "[", val: arr };
				}
				default:
					throw new Error("Unknown annotation element_value tag: " + tag);
			}
		}

		function readAnnotation(visible) {
			const typeDesc = cpUtf8(u2());
			const numPairs = u2();
			const values = Object.create(null);
			const valueTags = Object.create(null);
			for (let k = 0; k < numPairs; k++) {
				const elemName = cpUtf8(u2());
				const ev = readElementValue(visible);
				values[elemName] = ev.val;
				valueTags[elemName] = ev.tag;
			}
			return {
				type: typeDesc,
				internalName: descToInternalName(typeDesc),
				visible: !!visible,
				values,
				valueTags
			};
		}

		function readAttributes(ownerKind) {
			const count = u2();
			const result = {
				annotations: [],
				paramAnnotations: null,
				annotationDefault: undefined,
				constantValue: undefined,
				code: null,
				bootstrapMethods: null,
				sourceFile: null,
				recordComponents: null,
				nestHost: null,
				nestMembers: null,
				permittedSubclasses: null,
				innerClasses: null,
				enclosingMethod: null,
				signature: null,
				methodParameters: null,
				exceptions: null
			};
			for (let i = 0; i < count; i++) {
				const attrName = cpUtf8(u2());
				const attrLen = u4();
				const attrEnd = pos + attrLen;
				if (attrName === "RuntimeVisibleAnnotations" || attrName === "RuntimeInvisibleAnnotations") {
					const visible = attrName === "RuntimeVisibleAnnotations";
					const numAnn = u2();
					for (let a = 0; a < numAnn; a++) {
						result.annotations.push(readAnnotation(visible));
					}
				} else if ((attrName === "RuntimeVisibleParameterAnnotations" || attrName === "RuntimeInvisibleParameterAnnotations") && ownerKind === "method") {
					const visible = attrName === "RuntimeVisibleParameterAnnotations";
					const numParams = u1();
					if (!result.paramAnnotations) {
						result.paramAnnotations = new Array(numParams);
						for (let pi = 0; pi < numParams; pi++) result.paramAnnotations[pi] = [];
					}
					for (let pi = 0; pi < numParams; pi++) {
						if (!result.paramAnnotations[pi]) result.paramAnnotations[pi] = [];
						const numAnn = u2();
						for (let a = 0; a < numAnn; a++) {
							result.paramAnnotations[pi].push(readAnnotation(visible));
						}
					}
				} else if (attrName === "AnnotationDefault" && ownerKind === "method") {
					result.annotationDefault = readElementValue(true).val;
				} else if (attrName === "MethodParameters" && ownerKind === "method") {
					const pCount = u1();
					const mp = new Array(pCount);
					for (let pi = 0; pi < pCount; pi++) {
						const pNameIdx = u2();
						const pFlags = u2();
						mp[pi] = { name: pNameIdx ? cpUtf8(pNameIdx) : null, accessFlags: pFlags };
					}
					result.methodParameters = mp;
				} else if (attrName === "Exceptions" && ownerKind === "method") {
					const eCount = u2();
					const exList = new Array(eCount);
					for (let ei = 0; ei < eCount; ei++) {
						const ce = cp[u2()];
						exList[ei] = ce ? ce.name : "";
					}
					result.exceptions = exList;
				} else if (attrName === "ConstantValue" && ownerKind === "field") {
					const idx = u2();
					const entry = cp[idx];
					result.constantValue = entry ? entry.value : undefined;
				} else if (attrName === "Code" && ownerKind === "method") {
					const maxStack = u2();
					const maxLocals = u2();
					const codeLength = u4();
					const codeBytes = bytes.slice(pos, pos + codeLength);
					pos += codeLength;
					const exTableLen = u2();
					const exceptionTable = new Array(exTableLen);
					for (let e = 0; e < exTableLen; e++) {
						const startPc = u2();
						const endPc = u2();
						const handlerPc = u2();
						const catchIdx = u2();
						const catchType = catchIdx === 0 ? null : (cp[catchIdx] ? cp[catchIdx].name : null);
						exceptionTable[e] = { startPc, endPc, handlerPc, catchType };
					}
					let localVariableTable = null;
					let localVariableTypeTable = null;
					let lineNumberTable = null;
					const subAttrCount = u2();
					for (let s = 0; s < subAttrCount; s++) {
						const subName = cpUtf8(u2());
						const sLen = u4();
						const subEnd = pos + sLen;
						if (subName === "LocalVariableTable") {
							const lvCount = u2();
							localVariableTable = new Array(lvCount);
							for (let lv = 0; lv < lvCount; lv++) {
								localVariableTable[lv] = {
									startPc: u2(),
									length: u2(),
									name: cpUtf8(u2()),
									descriptor: cpUtf8(u2()),
									slot: u2()
								};
							}
						} else if (subName === "LineNumberTable") {
							const lnCount = u2();
							lineNumberTable = new Array(lnCount);
							for (let ln = 0; ln < lnCount; ln++) {
								lineNumberTable[ln] = { startPc: u2(), lineNumber: u2() };
							}
						}
						pos = subEnd;
					}
					result.code = {
						maxStack,
						maxLocals,
						bytes: codeBytes,
						exceptionTable,
						localVariableTable,
						localVariableTypeTable,
						lineNumberTable
					};
				} else if (attrName === "BootstrapMethods" && ownerKind === "class") {
					const numBsm = u2();
					const list = new Array(numBsm);
					for (let b = 0; b < numBsm; b++) {
						const mrefIdx = u2();
						const numArgs = u2();
						const bArgs = new Array(numArgs);
						for (let a = 0; a < numArgs; a++) {
							bArgs[a] = cp[u2()] || null;
						}
						list[b] = {
							methodRef: cp[mrefIdx] || null,
							args: bArgs
						};
					}
					result.bootstrapMethods = list;
				} else if (attrName === "Signature") {
					result.signature = cpUtf8(u2());
				} else if (attrName === "SourceFile" && ownerKind === "class") {
					result.sourceFile = cpUtf8(u2());
				} else if (attrName === "Record" && ownerKind === "class") {
					const compCount = u2();
					const comps = new Array(compCount);
					for (let c = 0; c < compCount; c++) {
						const cName = cpUtf8(u2());
						const cDesc = cpUtf8(u2());
						const cAttrs = readAttributes("record_component");
						comps[c] = {
							name: cName,
							descriptor: cDesc,
							signature: cAttrs.signature,
							annotations: cAttrs.annotations
						};
					}
					result.recordComponents = comps;
				} else if (attrName === "NestHost" && ownerKind === "class") {
					const hostIdx = u2();
					result.nestHost = cp[hostIdx] ? cp[hostIdx].name : null;
				} else if (attrName === "NestMembers" && ownerKind === "class") {
					const mCount = u2();
					const members = new Array(mCount);
					for (let k = 0; k < mCount; k++) {
						const ce = cp[u2()];
						members[k] = ce ? ce.name : "";
					}
					result.nestMembers = members;
				} else if (attrName === "PermittedSubclasses" && ownerKind === "class") {
					const pCount = u2();
					const subs = new Array(pCount);
					for (let k = 0; k < pCount; k++) {
						const ce = cp[u2()];
						subs[k] = ce ? ce.name : "";
					}
					result.permittedSubclasses = subs;
				} else if (attrName === "InnerClasses" && ownerKind === "class") {
					const icCount = u2();
					const icList = new Array(icCount);
					for (let k = 0; k < icCount; k++) {
						const innerIdx = u2();
						const outerIdx = u2();
						const innerNameIdx = u2();
						const innerFlags = u2();
						icList[k] = {
							inner: innerIdx && cp[innerIdx] ? cp[innerIdx].name : null,
							outer: outerIdx && cp[outerIdx] ? cp[outerIdx].name : null,
							innerName: innerNameIdx ? cpUtf8(innerNameIdx) : null,
							accessFlags: innerFlags
						};
					}
					result.innerClasses = icList;
				} else if (attrName === "EnclosingMethod" && ownerKind === "class") {
					const clsIdx = u2();
					const natIdx = u2();
					const natE = natIdx ? cp[natIdx] : null;
					result.enclosingMethod = {
						owner: clsIdx && cp[clsIdx] ? cp[clsIdx].name : null,
						name: natE ? natE.name : null,
						descriptor: natE ? natE.descriptor : null
					};
				}
				pos = attrEnd;
			}
			return result;
		}

		const fieldCount = u2();
		const fields = new Array(fieldCount);
		for (let i = 0; i < fieldCount; i++) {
			const fFlags = u2();
			const fName = cpUtf8(u2());
			const fDesc = cpUtf8(u2());
			const attrs = readAttributes("field");
			fields[i] = {
				name: fName,
				descriptor: fDesc,
				accessFlags: fFlags,
				constantValue: attrs.constantValue,
				annotations: attrs.annotations,
				signature: attrs.signature
			};
		}

		const methodCount = u2();
		const methods = new Array(methodCount);
		for (let i = 0; i < methodCount; i++) {
			const mFlags = u2();
			const mName = cpUtf8(u2());
			const mDesc = cpUtf8(u2());
			const attrs = readAttributes("method");
			methods[i] = {
				name: mName,
				descriptor: mDesc,
				accessFlags: mFlags,
				code: attrs.code,
				annotations: attrs.annotations,
				paramAnnotations: attrs.paramAnnotations,
				annotationDefault: attrs.annotationDefault,
				signature: attrs.signature,
				methodParameters: attrs.methodParameters,
				exceptions: attrs.exceptions
			};
		}

		const classAttrs = readAttributes("class");

		return {
			minorVersion,
			majorVersion,
			accessFlags,
			name,
			superName,
			interfaces,
			cp,
			fields,
			methods,
			bootstrapMethods: classAttrs.bootstrapMethods || [],
			annotations: classAttrs.annotations,
			sourceFile: classAttrs.sourceFile,
			recordComponents: classAttrs.recordComponents,
			nestHost: classAttrs.nestHost,
			nestMembers: classAttrs.nestMembers,
			permittedSubclasses: classAttrs.permittedSubclasses,
			innerClasses: classAttrs.innerClasses,
			enclosingMethod: classAttrs.enclosingMethod,
			signature: classAttrs.signature
		};
	}

	const METHOD_DESC_CACHE = new Map();

	function parseMethodDescriptor(desc) {
		let cached = METHOD_DESC_CACHE.get(desc);
		if (cached) return cached;
		const params = [];
		let paramSlots = 0;
		let i = 0;
		const len = desc.length;
		if (i < len && desc.charCodeAt(i) === 40) i++; // '('
		while (i < len && desc.charCodeAt(i) !== 41) { // ')'
			const start = i;
			while (i < len && desc.charCodeAt(i) === 91) i++; // '['
			if (i < len && desc.charCodeAt(i) === 76) { // 'L'
				const semi = desc.indexOf(";", i);
				i = semi >= 0 ? semi + 1 : len;
			} else {
				i++;
			}
			const p = desc.slice(start, i);
			params.push(p);
			paramSlots += (p === "J" || p === "D") ? 2 : 1;
		}
		if (i < len && desc.charCodeAt(i) === 41) i++;
		const ret = desc.slice(i) || "V";
		cached = { params, ret, paramSlots };
		METHOD_DESC_CACHE.set(desc, cached);
		return cached;
	}

	function defaultValueForDesc(desc) {
		if (!desc || desc === "V") return undefined;
		const ch = desc.charCodeAt(0);
		if (ch === 74) return 0n; // 'J'
		if (ch === 76 || ch === 91) return null; // 'L' or '['
		return 0;
	}

	function isCat2Desc(desc) {
		return desc === "J" || desc === "D";
	}

	const LONG_MAX = 9223372036854775807n;
	const LONG_MIN = -9223372036854775808n;

	function f2i(x) {
		if (Number.isNaN(x)) return 0;
		if (x >= 2147483647) return 2147483647;
		if (x <= -2147483648) return -2147483648;
		return Math.trunc(x) | 0;
	}

	function f2l(x) {
		if (Number.isNaN(x)) return 0n;
		if (x >= 9223372036854775808) return LONG_MAX;
		if (x <= -9223372036854775808) return LONG_MIN;
		return BigInt(Math.trunc(x));
	}

	function javaStringHashCode(str) {
		let h = 0;
		for (let i = 0; i < str.length; i++) {
			h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
		}
		return h;
	}

	const _fBitBuf = new ArrayBuffer(8);
	const _fBitView = new DataView(_fBitBuf);

	function javaFloatHashCode(v) {
		if (Number.isNaN(v)) return 0x7FC00000;
		_fBitView.setFloat32(0, v, false);
		return _fBitView.getInt32(0, false);
	}

	function javaDoubleHashCode(v) {
		if (Number.isNaN(v)) return 0x7FF80000;
		_fBitView.setFloat64(0, v, false);
		return (_fBitView.getInt32(0, false) ^ _fBitView.getInt32(4, false)) | 0;
	}

	function formatJavaFloat(v) {
		if (Number.isNaN(v)) return "NaN";
		if (v === Infinity) return "Infinity";
		if (v === -Infinity) return "-Infinity";
		if (Object.is(v, -0)) return "-0.0";
		if (Number.isInteger(v) && Math.abs(v) < 1e7) return v.toFixed(1);
		return String(v);
	}

	function isReservedFieldKey(k) {
		return k === "__proto__" || k === "constructor" || k === "prototype"
			|| k === "__cls" || k === "__fields" || k === "__samMethodMap"
			|| k === "__jsCallable" || k === "__interfaces" || k === "__isStub"
			|| k === "__proxyHandler" || k === "__proxyInterfaces"
			|| k === "__ctorRan" || k === "toString" || k === "valueOf";
	}

	const EMPTY_ARGS = Object.freeze([]);
	const STEP_LIMIT = 2000000;

	const ACC_STATIC = 0x0008;
	const ACC_NATIVE = 0x0100;
	const ACC_INTERFACE = 0x0200;
	const ACC_ABSTRACT = 0x0400;

	const INT_BOX_CACHE = new Array(256);
	for (let _icIdx = -128; _icIdx <= 127; _icIdx++) {
		INT_BOX_CACHE[_icIdx + 128] = { __cls: "java/lang/Integer", _numValue: _icIdx, value: _icIdx };
	}
	const BYTE_BOX_CACHE = new Array(256);
	const SHORT_BOX_CACHE = new Array(256);
	const LONG_BOX_CACHE = new Array(256);
	const CHAR_BOX_CACHE = new Array(128);

	const STACK_POOL_DEPTH = 32;
	const STACK_POOL_SIZE = 64;
	const STACK_POOL = new Array(STACK_POOL_DEPTH);
	for (let _spIdx = 0; _spIdx < STACK_POOL_DEPTH; _spIdx++) {
		STACK_POOL[_spIdx] = new Array(STACK_POOL_SIZE).fill(undefined);
	}

	function NOOP_INVOKER() { return undefined; }

	function trackIC(rt, ic) {
		if (!ic._inList) {
			ic._inList = true;
			rt._ics.push(ic);
		}
	}

	function isBoolRetDesc(d) {
		return !!d && d.length >= 2 && d.charCodeAt(d.length - 1) === 90 && d.charCodeAt(d.length - 2) === 41;
	}

	function makeStaticInvoker(found, nArgs, isBoolRet) {
		const fn = found.fn;
		if (fn.__isCompiled) {
			if (nArgs <= 7 && fn.__direct) return fn.__direct;
			let sc = fn.__compStaticInv;
			if (!sc) { sc = Object.create(null); fn.__compStaticInv = sc; }
			const cacheKey = (nArgs <= 7 ? nArgs : 99);
			if (sc[cacheKey]) return sc[cacheKey];
			let inv;
			switch (nArgs) {
				case 0: inv = function (r) { return fn(r, EMPTY_ARGS); }; break;
				case 1: inv = function (r, a0) { return fn(r, [a0]); }; break;
				case 2: inv = function (r, a0, a1) { return fn(r, [a0, a1]); }; break;
				case 3: inv = function (r, a0, a1, a2) { return fn(r, [a0, a1, a2]); }; break;
				case 4: inv = function (r, a0, a1, a2, a3) { return fn(r, [a0, a1, a2, a3]); }; break;
				case 5: inv = function (r, a0, a1, a2, a3, a4) { return fn(r, [a0, a1, a2, a3, a4]); }; break;
				case 6: inv = function (r, a0, a1, a2, a3, a4, a5) { return fn(r, [a0, a1, a2, a3, a4, a5]); }; break;
				case 7: inv = function (r, a0, a1, a2, a3, a4, a5, a6) { return fn(r, [a0, a1, a2, a3, a4, a5, a6]); }; break;
				default: inv = function (r, arr) { return fn(r, arr || EMPTY_ARGS); }; break;
			}
			sc[cacheKey] = inv;
			return inv;
		}
		const owner = found.owner;
		const coerceBool = !!(isBoolRet && !fn._jvmBool);
		const cacheKey = (nArgs <= 7 ? nArgs : 99) + (coerceBool ? 100 : 0);
		let nc = fn.__natStaticInv;
		if (nc && nc.owner === owner && nc[cacheKey]) return nc[cacheKey];
		let inv;
		if (coerceBool) {
			switch (nArgs) {
				case 0: inv = function (_r) { return fn.call(owner) ? 1 : 0; }; break;
				case 1: inv = function (_r, a0) { return fn.call(owner, a0) ? 1 : 0; }; break;
				case 2: inv = function (_r, a0, a1) { return fn.call(owner, a0, a1) ? 1 : 0; }; break;
				case 3: inv = function (_r, a0, a1, a2) { return fn.call(owner, a0, a1, a2) ? 1 : 0; }; break;
				case 4: inv = function (_r, a0, a1, a2, a3) { return fn.call(owner, a0, a1, a2, a3) ? 1 : 0; }; break;
				case 5: inv = function (_r, a0, a1, a2, a3, a4) { return fn.call(owner, a0, a1, a2, a3, a4) ? 1 : 0; }; break;
				case 6: inv = function (_r, a0, a1, a2, a3, a4, a5) { return fn.call(owner, a0, a1, a2, a3, a4, a5) ? 1 : 0; }; break;
				case 7: inv = function (_r, a0, a1, a2, a3, a4, a5, a6) { return fn.call(owner, a0, a1, a2, a3, a4, a5, a6) ? 1 : 0; }; break;
				default: inv = function (_r, arr) { return fn.apply(owner, arr) ? 1 : 0; }; break;
			}
		} else {
			switch (nArgs) {
				case 0: inv = function (_r) { return fn.call(owner); }; break;
				case 1: inv = function (_r, a0) { return fn.call(owner, a0); }; break;
				case 2: inv = function (_r, a0, a1) { return fn.call(owner, a0, a1); }; break;
				case 3: inv = function (_r, a0, a1, a2) { return fn.call(owner, a0, a1, a2); }; break;
				case 4: inv = function (_r, a0, a1, a2, a3) { return fn.call(owner, a0, a1, a2, a3); }; break;
				case 5: inv = function (_r, a0, a1, a2, a3, a4) { return fn.call(owner, a0, a1, a2, a3, a4); }; break;
				case 6: inv = function (_r, a0, a1, a2, a3, a4, a5) { return fn.call(owner, a0, a1, a2, a3, a4, a5); }; break;
				case 7: inv = function (_r, a0, a1, a2, a3, a4, a5, a6) { return fn.call(owner, a0, a1, a2, a3, a4, a5, a6); }; break;
				default: inv = function (_r, arr) { return fn.apply(owner, arr); }; break;
			}
		}
		if (!nc || nc.owner !== owner) {
			nc = { owner };
			fn.__natStaticInv = nc;
		}
		nc[cacheKey] = inv;
		return inv;
	}

	function makeInstanceInvoker(found, nArgs, isBoolRet) {
		const fn = found.fn;
		if (fn.__isCompiled) {
			if (nArgs <= 6 && fn.__direct) return fn.__direct;
			const compKey = (nArgs <= 6 ? nArgs : 99);
			let cc = fn.__compInstInv;
			if (!cc) { cc = Object.create(null); fn.__compInstInv = cc; }
			if (cc[compKey]) return cc[compKey];
			let inv;
			switch (nArgs) {
				case 0: inv = function (r, obj) { return fn(r, [obj]); }; break;
				case 1: inv = function (r, obj, a0) { return fn(r, [obj, a0]); }; break;
				case 2: inv = function (r, obj, a0, a1) { return fn(r, [obj, a0, a1]); }; break;
				case 3: inv = function (r, obj, a0, a1, a2) { return fn(r, [obj, a0, a1, a2]); }; break;
				case 4: inv = function (r, obj, a0, a1, a2, a3) { return fn(r, [obj, a0, a1, a2, a3]); }; break;
				case 5: inv = function (r, obj, a0, a1, a2, a3, a4) { return fn(r, [obj, a0, a1, a2, a3, a4]); }; break;
				case 6: inv = function (r, obj, a0, a1, a2, a3, a4, a5) { return fn(r, [obj, a0, a1, a2, a3, a4, a5]); }; break;
				default: inv = function (r, obj, arr) {
					const a = arr || EMPTY_ARGS;
					const len = a.length;
					const ca = new Array(len + 1);
					ca[0] = obj;
					for (let i = 0; i < len; i++) ca[i + 1] = a[i];
					return fn(r, ca);
				}; break;
			}
			cc[compKey] = inv;
			return inv;
		}
		const coerceBool = !!(isBoolRet && !fn._jvmBool);
		const cacheKey = (nArgs <= 6 ? nArgs : 99) + (coerceBool ? 100 : 0);
		let ic = fn.__natInstInv;
		if (!ic) { ic = Object.create(null); fn.__natInstInv = ic; }
		if (ic[cacheKey]) return ic[cacheKey];
		let inv;
		if (coerceBool) {
			switch (nArgs) {
				case 0: inv = function (_r, o) { return fn.call(o) ? 1 : 0; }; break;
				case 1: inv = function (_r, o, a0) { return fn.call(o, a0) ? 1 : 0; }; break;
				case 2: inv = function (_r, o, a0, a1) { return fn.call(o, a0, a1) ? 1 : 0; }; break;
				case 3: inv = function (_r, o, a0, a1, a2) { return fn.call(o, a0, a1, a2) ? 1 : 0; }; break;
				case 4: inv = function (_r, o, a0, a1, a2, a3) { return fn.call(o, a0, a1, a2, a3) ? 1 : 0; }; break;
				case 5: inv = function (_r, o, a0, a1, a2, a3, a4) { return fn.call(o, a0, a1, a2, a3, a4) ? 1 : 0; }; break;
				case 6: inv = function (_r, o, a0, a1, a2, a3, a4, a5) { return fn.call(o, a0, a1, a2, a3, a4, a5) ? 1 : 0; }; break;
				default: inv = function (_r, o, arr) { return fn.apply(o, arr) ? 1 : 0; }; break;
			}
		} else {
			switch (nArgs) {
				case 0: inv = function (_r, o) { return fn.call(o); }; break;
				case 1: inv = function (_r, o, a0) { return fn.call(o, a0); }; break;
				case 2: inv = function (_r, o, a0, a1) { return fn.call(o, a0, a1); }; break;
				case 3: inv = function (_r, o, a0, a1, a2) { return fn.call(o, a0, a1, a2); }; break;
				case 4: inv = function (_r, o, a0, a1, a2, a3) { return fn.call(o, a0, a1, a2, a3); }; break;
				case 5: inv = function (_r, o, a0, a1, a2, a3, a4) { return fn.call(o, a0, a1, a2, a3, a4); }; break;
				case 6: inv = function (_r, o, a0, a1, a2, a3, a4, a5) { return fn.call(o, a0, a1, a2, a3, a4, a5); }; break;
				default: inv = function (_r, o, arr) { return fn.apply(o, arr); }; break;
			}
		}
		ic[cacheKey] = inv;
		return inv;
	}

	function makeNativeCtorInvoker(ctor, nArgs) {
		switch (nArgs) {
			case 0: return function (_r, o) { if (!o.__ctorRan) { ctor.call(o); o.__ctorRan = true; } };
			case 1: return function (_r, o, a0) { ctor.call(o, a0); o.__ctorRan = true; };
			case 2: return function (_r, o, a0, a1) { ctor.call(o, a0, a1); o.__ctorRan = true; };
			case 3: return function (_r, o, a0, a1, a2) { ctor.call(o, a0, a1, a2); o.__ctorRan = true; };
			case 4: return function (_r, o, a0, a1, a2, a3) { ctor.call(o, a0, a1, a2, a3); o.__ctorRan = true; };
			case 5: return function (_r, o, a0, a1, a2, a3, a4) { ctor.call(o, a0, a1, a2, a3, a4); o.__ctorRan = true; };
			case 6: return function (_r, o, a0, a1, a2, a3, a4, a5) { ctor.call(o, a0, a1, a2, a3, a4, a5); o.__ctorRan = true; };
			default: return function (_r, o, arr) { ctor.apply(o, arr); o.__ctorRan = true; };
		}
	}

	function matchStaticIntrinsic(rt, canonOwner, canonName, desc, args) {
		if (rt && rt._patchedIntrinsicClasses && rt._patchedIntrinsicClasses.has(canonOwner)) {
			return null;
		}
		if (canonOwner === "java/lang/Math" || canonOwner === "java/lang/StrictMath") {
			const a0 = args[0], a1 = args[1], a2 = args[2];
			if (canonName === "abs") {
				if (desc === "(I)I") return "(" + a0 + " < 0 ? (-" + a0 + " | 0) : (" + a0 + " | 0))";
				if (desc === "(J)J") return "(" + a0 + " < 0n ? BigInt.asIntN(64, -" + a0 + ") : " + a0 + ")";
				if (desc === "(F)F") return "Math.fround(Math.abs(" + a0 + "))";
				if (desc === "(D)D") return "Math.abs(" + a0 + ")";
			} else if (canonName === "min") {
				if (desc === "(II)I" || desc === "(JJ)J") return "(" + a0 + " < " + a1 + " ? " + a0 + " : " + a1 + ")";
				if (desc === "(FF)F") return "Math.fround(Math.min(" + a0 + ", " + a1 + "))";
				if (desc === "(DD)D") return "Math.min(" + a0 + ", " + a1 + ")";
			} else if (canonName === "max") {
				if (desc === "(II)I" || desc === "(JJ)J") return "(" + a0 + " > " + a1 + " ? " + a0 + " : " + a1 + ")";
				if (desc === "(FF)F") return "Math.fround(Math.max(" + a0 + ", " + a1 + "))";
				if (desc === "(DD)D") return "Math.max(" + a0 + ", " + a1 + ")";
			} else if (canonName === "sin" && desc === "(D)D") {
				return "Math.sin(" + a0 + ")";
			} else if (canonName === "cos" && desc === "(D)D") {
				return "Math.cos(" + a0 + ")";
			} else if (canonName === "tan" && desc === "(D)D") {
				return "Math.tan(" + a0 + ")";
			} else if (canonName === "sqrt" && desc === "(D)D") {
				return "Math.sqrt(" + a0 + ")";
			} else if (canonName === "floor" && desc === "(D)D") {
				return "Math.floor(" + a0 + ")";
			} else if (canonName === "ceil" && desc === "(D)D") {
				return "Math.ceil(" + a0 + ")";
			} else if (canonName === "round") {
				if (desc === "(F)I") return "(Number.isNaN(" + a0 + ") ? 0 : H.f2i(Math.floor(" + a0 + " + 0.5)))";
				if (desc === "(D)J") return "(Number.isNaN(" + a0 + ") ? 0n : H.f2l(Math.floor(" + a0 + " + 0.5)))";
			} else if (canonName === "pow" && desc === "(DD)D") {
				return "Math.pow(" + a0 + ", " + a1 + ")";
			} else if (canonName === "atan2" && desc === "(DD)D") {
				return "Math.atan2(" + a0 + ", " + a1 + ")";
			} else if (canonName === "toRadians" && desc === "(D)D") {
				return "(" + a0 + " * 0.017453292519943295)";
			} else if (canonName === "toDegrees" && desc === "(D)D") {
				return "(" + a0 + " * 57.29577951308232)";
			} else if (canonName === "clamp") {
				if (desc === "(III)I") return "((" + a0 + " < " + a1 + " ? " + a1 + " : (" + a0 + " > " + a2 + " ? " + a2 + " : " + a0 + ")) | 0)";
				if (desc === "(JII)I") return "(Number(" + a0 + " < BigInt(" + a1 + ") ? " + a1 + " : (" + a0 + " > BigInt(" + a2 + ") ? " + a2 + " : " + a0 + ")) | 0)";
				if (desc === "(JJJ)J") return "(" + a0 + " < " + a1 + " ? " + a1 + " : (" + a0 + " > " + a2 + " ? " + a2 + " : " + a0 + "))";
				if (desc === "(FFF)F") return "Math.fround(" + a0 + " < " + a1 + " ? " + a1 + " : (" + a0 + " > " + a2 + " ? " + a2 + " : " + a0 + "))";
				if (desc === "(DDD)D") return "(" + a0 + " < " + a1 + " ? " + a1 + " : (" + a0 + " > " + a2 + " ? " + a2 + " : " + a0 + "))";
			}
			return null;
		}
		if (canonOwner === "net/minecraft/util/Mth") {
			const a0 = args[0], a1 = args[1], a2 = args[2];
			if (canonName === "clamp") {
				if (desc === "(III)I") return "((" + a0 + " < " + a1 + " ? " + a1 + " : (" + a0 + " > " + a2 + " ? " + a2 + " : " + a0 + ")) | 0)";
				if (desc === "(JJJ)J") return "(" + a0 + " < " + a1 + " ? " + a1 + " : (" + a0 + " > " + a2 + " ? " + a2 + " : " + a0 + "))";
				if (desc === "(FFF)F") return "Math.fround(" + a0 + " < " + a1 + " ? " + a1 + " : (" + a0 + " > " + a2 + " ? " + a2 + " : " + a0 + "))";
				if (desc === "(DDD)D") return "(" + a0 + " < " + a1 + " ? " + a1 + " : (" + a0 + " > " + a2 + " ? " + a2 + " : " + a0 + "))";
			} else if (canonName === "lerp") {
				if (desc === "(FFF)F") return "Math.fround(" + a1 + " + " + a0 + " * (" + a2 + " - " + a1 + "))";
				if (desc === "(DDD)D") return "(" + a1 + " + " + a0 + " * (" + a2 + " - " + a1 + "))";
			} else if (canonName === "floor") {
				if (desc === "(F)I" || desc === "(D)I") return "(Math.floor(" + a0 + ") | 0)";
			} else if (canonName === "ceil") {
				if (desc === "(F)I" || desc === "(D)I") return "(Math.ceil(" + a0 + ") | 0)";
			} else if (canonName === "abs") {
				if (desc === "(I)I") return "(" + a0 + " < 0 ? (-" + a0 + " | 0) : (" + a0 + " | 0))";
				if (desc === "(F)F") return "Math.fround(Math.abs(" + a0 + "))";
				if (desc === "(D)D") return "Math.abs(" + a0 + ")";
			} else if (canonName === "sin" && desc === "(F)F") {
				return "Math.fround(Math.sin(" + a0 + "))";
			} else if (canonName === "cos" && desc === "(F)F") {
				return "Math.fround(Math.cos(" + a0 + "))";
			} else if (canonName === "sqrt") {
				if (desc === "(F)F") return "Math.fround(Math.sqrt(" + a0 + "))";
				if (desc === "(D)D") return "Math.sqrt(" + a0 + ")";
			} else if (canonName === "wrapDegrees") {
				if (desc === "(F)F") return "Math.fround(H.wrapDeg(" + a0 + "))";
				if (desc === "(D)D") return "H.wrapDeg(" + a0 + ")";
				if (desc === "(I)I") return "(Math.trunc(H.wrapDeg(" + a0 + ")) | 0)";
			}
			return null;
		}
		if (canonName === "valueOf") {
			const a0 = args[0];
			if (canonOwner === "java/lang/Integer" && desc === "(I)Ljava/lang/Integer;") {
				return "rt._boxInt(" + a0 + ")";
			}
			if (canonOwner === "java/lang/Long" && desc === "(J)Ljava/lang/Long;") {
				return "rt._boxLong(" + a0 + ")";
			}
			if (canonOwner === "java/lang/Byte" && desc === "(B)Ljava/lang/Byte;") {
				return "rt._boxByte(" + a0 + ")";
			}
			if (canonOwner === "java/lang/Short" && desc === "(S)Ljava/lang/Short;") {
				return "rt._boxShort(" + a0 + ")";
			}
			if (canonOwner === "java/lang/Character" && desc === "(C)Ljava/lang/Character;") {
				return "rt._boxChar(" + a0 + ")";
			}
			if (canonOwner === "java/lang/Float" && desc === "(F)Ljava/lang/Float;") {
				return "rt._boxFloat(" + a0 + ")";
			}
			if (canonOwner === "java/lang/Double" && desc === "(D)Ljava/lang/Double;") {
				return "rt._boxDouble(" + a0 + ")";
			}
			if (canonOwner === "java/lang/Boolean" && desc === "(Z)Ljava/lang/Boolean;") {
				return "(" + a0 + " ? rt._boolTrue : rt._boolFalse)";
			}
		}
		return null;
	}

	function matchUnboxIntrinsic(rt, canonOwner, name, desc) {
		if (rt && rt._patchedIntrinsicClasses && rt._patchedIntrinsicClasses.has(canonOwner)) {
			return null;
		}
		if (name === "intValue" && desc === "()I" && (canonOwner === "java/lang/Integer" || canonOwner === "java/lang/Number")) {
			return { cls: "java/lang/Integer", expr: function (o) { return "(" + o + ".value | 0)"; } };
		}
		if (name === "floatValue" && desc === "()F" && (canonOwner === "java/lang/Float" || canonOwner === "java/lang/Number")) {
			return { cls: "java/lang/Float", expr: function (o) { return "Math.fround(" + o + ".value)"; } };
		}
		if (name === "doubleValue" && desc === "()D" && (canonOwner === "java/lang/Double" || canonOwner === "java/lang/Number")) {
			return { cls: "java/lang/Double", expr: function (o) { return "Number(" + o + ".value)"; } };
		}
		if (name === "booleanValue" && desc === "()Z" && canonOwner === "java/lang/Boolean") {
			return { cls: "java/lang/Boolean", expr: function (o) { return "(" + o + "._boolValue !== undefined ? (" + o + "._boolValue ? 1 : 0) : (" + o + ".value ? 1 : 0))"; } };
		}
		return null;
	}

	// ---- Bytecode-Level Mixin / MixinExtras Weaver Plan Resolver ----
	function parseMemberTargetSpec(raw) {
		if (!raw || typeof raw !== "string") return null;
		let s = raw.trim();
		let owner = null;
		let name = null;
		let desc = null;
		let isRegex = false;
		if (s.startsWith("L")) {
			const semi = s.indexOf(";");
			if (semi > 1) {
				owner = s.slice(1, semi).replace(/\./g, "/");
				s = s.slice(semi + 1);
			}
		} else {
			const dot = s.indexOf(".");
			if (dot > 0 && s.indexOf("(") !== 0 && !s.startsWith("/")) {
				const maybeOwner = s.slice(0, dot);
				if (maybeOwner.indexOf("/") >= 0 || /^[a-z0-9_$]+(\.[a-z0-9_$]+)*$/i.test(maybeOwner)) {
					owner = maybeOwner.replace(/\./g, "/");
					s = s.slice(dot + 1);
				}
			}
		}
		const colon = s.indexOf(":");
		const paren = s.indexOf("(");
		if (paren >= 0) {
			name = s.slice(0, paren);
			desc = s.slice(paren);
		} else if (colon >= 0) {
			name = s.slice(0, colon);
			desc = s.slice(colon + 1);
		} else {
			name = s;
		}
		if (name && name.length > 2 && name.startsWith("/") && name.endsWith("/")) {
			isRegex = true;
		}
		return { owner, name, desc, isRegex };
	}

	function matchMemberRef(rt, ref, rawSpec) {
		if (!ref) return false;
		if (!rawSpec) return true;
		const spec = parseMemberTargetSpec(rawSpec);
		if (!spec) return true;
		if (spec.owner) {
			const rOwn = rt.resolveClassName(ref.owner);
			const sOwn = rt.resolveClassName(spec.owner);
			if (rOwn !== sOwn && ref.owner !== spec.owner) return false;
		}
		if (spec.name && spec.name !== "*") {
			const rName = rt.resolveMemberAlias(ref.owner, ref.name);
			if (spec.isRegex) {
				try {
					const re = new RegExp(spec.name.slice(1, -1));
					if (!re.test(ref.name) && !re.test(rName)) return false;
				} catch (_e) { return false; }
			} else if (spec.name.endsWith("*")) {
				const pref = spec.name.slice(0, -1);
				if (!ref.name.startsWith(pref) && !rName.startsWith(pref)) return false;
			} else {
				const sAlias = spec.owner ? rt.resolveMemberAlias(spec.owner, spec.name) : spec.name;
				if (ref.name !== spec.name && rName !== spec.name && rName !== sAlias) return false;
			}
		}
		if (spec.desc) {
			const rDesc = rt.canonicalizeDescriptor(ref.descriptor);
			const sDesc = rt.canonicalizeDescriptor(spec.desc);
			if (ref.descriptor !== spec.desc && rDesc !== sDesc) return false;
		}
		return true;
	}

	function getConstantInsnValue(op, insn, cp) {
		if (op === 0x01) return { kind: "null", val: null };
		if (op >= 0x02 && op <= 0x08) return { kind: "int", val: op - 0x03 };
		if (op === 0x09) return { kind: "long", val: 0n };
		if (op === 0x0A) return { kind: "long", val: 1n };
		if (op === 0x0B) return { kind: "float", val: 0.0 };
		if (op === 0x0C) return { kind: "float", val: 1.0 };
		if (op === 0x0D) return { kind: "float", val: 2.0 };
		if (op === 0x0E) return { kind: "double", val: 0.0 };
		if (op === 0x0F) return { kind: "double", val: 1.0 };
		if (op === 0x10 || op === 0x11) return { kind: "int", val: insn.v };
		if (op === 0x12 || op === 0x13 || op === 0x14) {
			const e = cp[insn.idx];
			if (!e) return null;
			if (e.tag === 3) return { kind: "int", val: e.value };
			if (e.tag === 4) return { kind: "float", val: e.value };
			if (e.tag === 5) return { kind: "long", val: e.value };
			if (e.tag === 6) return { kind: "double", val: e.value };
			if (e.tag === 8) return { kind: "string", val: e.value };
			if (e.tag === 7) return { kind: "class", val: e.name };
		}
		return null;
	}

	function getLocalAccessInfo(op, insn) {
		if (op >= 0x15 && op <= 0x19) return { load: true, slot: insn.idx, cat2: op === 0x16 || op === 0x18 };
		if (op >= 0x1A && op <= 0x2D) {
			const base = op - 0x1A;
			const kind = (base / 4) | 0;
			return { load: true, slot: base & 3, cat2: kind === 1 || kind === 3 };
		}
		if (op >= 0x36 && op <= 0x3A) return { load: false, slot: insn.idx, cat2: op === 0x37 || op === 0x39 };
		if (op >= 0x3B && op <= 0x4E) {
			const base = op - 0x3B;
			const kind = (base / 4) | 0;
			return { load: false, slot: base & 3, cat2: kind === 1 || kind === 3 };
		}
		if (op === 0xC4) {
			const s = insn.subOp;
			if (s >= 0x15 && s <= 0x19) return { load: true, slot: insn.idx, cat2: s === 0x16 || s === 0x18 };
			if (s >= 0x36 && s <= 0x3A) return { load: false, slot: insn.idx, cat2: s === 0x37 || s === 0x39 };
		}
		return null;
	}

	function findAtMatches(rt, atSpec, insns, cp, code, fromIdx, toIdx) {
		const out = [];
		if (!atSpec || insns.length === 0) return out;
		const val = String(atSpec.value || "HEAD").toUpperCase();
		const target = atSpec.target || null;
		const opcode = typeof atSpec.opcode === "number" && atSpec.opcode > 0 ? atSpec.opcode : -1;
		const ordinal = typeof atSpec.ordinal === "number" ? atSpec.ordinal : -1;
		const lo = Math.max(0, fromIdx);
		const hi = Math.min(insns.length, toIdx);

		if (val === "HEAD") {
			out.push(lo);
		} else if (val === "CTOR_HEAD") {
			let ctorIdx = lo;
			for (let i = lo; i < hi; i++) {
				const insn = insns[i];
				if (insn.op === 0xB7 && cp[insn.idx] && cp[insn.idx].name === "<init>") {
					ctorIdx = Math.min(i + 1, hi - 1);
					break;
				}
			}
			out.push(ctorIdx);
		} else if (val === "TAIL") {
			for (let i = hi - 1; i >= lo; i--) {
				if (insns[i].op >= 0xAC && insns[i].op <= 0xB1) { out.push(i); break; }
			}
		} else if (val === "RETURN") {
			for (let i = lo; i < hi; i++) {
				if (insns[i].op >= 0xAC && insns[i].op <= 0xB1) out.push(i);
			}
		} else if (val === "INVOKE" || val === "INVOKE_ASSIGN" || val === "INVOKE_STRING") {
			for (let i = lo; i < hi; i++) {
				const op = insns[i].op;
				if (op === 0xB6 || op === 0xB7 || op === 0xB8 || op === 0xB9) {
					if (opcode > 0 && op !== opcode) continue;
					if (matchMemberRef(rt, cp[insns[i].idx], target)) out.push(i);
				}
			}
		} else if (val === "FIELD") {
			for (let i = lo; i < hi; i++) {
				const op = insns[i].op;
				if (op === 0xB2 || op === 0xB3 || op === 0xB4 || op === 0xB5) {
					if (opcode > 0 && op !== opcode) continue;
					if (matchMemberRef(rt, cp[insns[i].idx], target)) out.push(i);
				}
			}
		} else if (val === "NEW") {
			const wantCls = target ? parseMemberTargetSpec(target) : null;
			for (let i = lo; i < hi; i++) {
				if (insns[i].op === 0xBB) {
					const cRef = cp[insns[i].idx];
					if (!wantCls || !cRef) { out.push(i); continue; }
					const wantName = (wantCls.owner || wantCls.name || "").replace(/^L|;$/g, "").replace(/\./g, "/");
					if (!wantName || rt.resolveClassName(cRef.name) === rt.resolveClassName(wantName)) out.push(i);
				}
			}
		} else if (val === "CONSTANT") {
			const cSpec = atSpec.constant || null;
			for (let i = lo; i < hi; i++) {
				const op = insns[i].op;
				const cv = getConstantInsnValue(op, insns[i], cp);
				if (cv) {
					if (!cSpec) { out.push(i); continue; }
					if (cSpec.nullValue && cv.kind === "null") { out.push(i); continue; }
					if (cSpec.intValue !== undefined && cv.kind === "int" && cv.val === cSpec.intValue) { out.push(i); continue; }
					if (cSpec.floatValue !== undefined && cv.kind === "float" && Math.abs(cv.val - cSpec.floatValue) < 1e-6) { out.push(i); continue; }
					if (cSpec.doubleValue !== undefined && cv.kind === "double" && Math.abs(cv.val - cSpec.doubleValue) < 1e-9) { out.push(i); continue; }
					if (cSpec.longValue !== undefined && cv.kind === "long" && cv.val === BigInt(cSpec.longValue)) { out.push(i); continue; }
					if (cSpec.stringValue !== undefined && cv.kind === "string" && cv.val === cSpec.stringValue) { out.push(i); continue; }
					if (cSpec.classValue && cv.kind === "class" && rt.resolveClassName(cv.val) === rt.resolveClassName(cSpec.classValue)) { out.push(i); continue; }
				} else if (op === 0xC1 && cSpec && cSpec.classValue) {
					const cRef = cp[insns[i].idx];
					if (cRef && rt.resolveClassName(cRef.name) === rt.resolveClassName(cSpec.classValue)) out.push(i);
				}
			}
		} else if (val === "LOAD" || val === "STORE") {
			const wantLoad = val === "LOAD";
			const wantSlot = typeof atSpec.slot === "number" ? atSpec.slot : -1;
			for (let i = lo; i < hi; i++) {
				const info = getLocalAccessInfo(insns[i].op, insns[i]);
				if (info && info.load === wantLoad && (wantSlot < 0 || info.slot === wantSlot)) out.push(i);
			}
		} else if (val === "JUMP") {
			for (let i = lo; i < hi; i++) {
				const op = insns[i].op;
				if ((op >= 0x99 && op <= 0xA7) || op === 0xC6 || op === 0xC7) {
					if (opcode > 0 && op !== opcode) continue;
					out.push(i);
				}
			}
		} else if (val === "LINE" && code && code.lineNumberTable) {
			const wantLine = typeof atSpec.line === "number" ? atSpec.line : -1;
			for (let ln = 0; ln < code.lineNumberTable.length; ln++) {
				if (wantLine < 0 || code.lineNumberTable[ln].lineNumber === wantLine) {
					const lpc = code.lineNumberTable[ln].startPc;
					for (let i = lo; i < hi; i++) {
						if (insns[i].pc >= lpc) { out.push(i); break; }
					}
				}
			}
		} else if (val === "MIXINEXTRAS:EXPRESSION") {
			// Match against @Definition targets or fallback to first matching INVOKE/FIELD/CONSTANT/NEW
			const defs = Array.isArray(atSpec.definitions) ? atSpec.definitions : [];
			for (let di = 0; di < defs.length; di++) {
				const def = defs[di];
				if (def.method) {
					const sub = findAtMatches(rt, { value: "INVOKE", target: def.method }, insns, cp, code, lo, hi);
					for (let k = 0; k < sub.length; k++) out.push(sub[k]);
				} else if (def.field) {
					const sub = findAtMatches(rt, { value: "FIELD", target: def.field }, insns, cp, code, lo, hi);
					for (let k = 0; k < sub.length; k++) out.push(sub[k]);
				} else if (def.type) {
					const sub = findAtMatches(rt, { value: "NEW", target: def.type }, insns, cp, code, lo, hi);
					for (let k = 0; k < sub.length; k++) out.push(sub[k]);
				}
			}
			if (out.length === 0 && target) {
				const sub = findAtMatches(rt, { value: "INVOKE", target }, insns, cp, code, lo, hi);
				for (let k = 0; k < sub.length; k++) out.push(sub[k]);
			}
		}

		if (ordinal >= 0) {
			return ordinal < out.length ? [out[ordinal]] : [];
		}
		return out;
	}

	function resolveBytecodeWeaves(rt, cls, method, insns, cp) {
		const weaves = method._weaves;
		if (!weaves || weaves.length === 0) return null;
		const sorted = weaves.slice().sort(function (a, b) { return (a.priority || 1000) - (b.priority || 1000); });
		const prePcMap = new Map();
		const replacePcMap = new Map();
		const postPcMap = new Map();
		const returnWeaves = [];
		const wholeMethodWeaves = [];
		const pushMap = function (map, pc, item) {
			let list = map.get(pc);
			if (!list) { list = []; map.set(pc, list); }
			list.push(item);
		};
		for (let wi = 0; wi < sorted.length; wi++) {
			const w = sorted[wi];
			if (w.kind === "Overwrite" || w.kind === "WrapMethod") {
				wholeMethodWeaves.push(w);
				continue;
			}
			if (w.kind === "ModifyReturnValue") {
				returnWeaves.push(w);
				continue;
			}
			let fromIdx = 0;
			let toIdx = insns.length;
			if (w.slice) {
				if (w.slice.from) {
					const fm = findAtMatches(rt, w.slice.from, insns, cp, method.code, 0, insns.length);
					if (fm.length > 0) fromIdx = fm[0];
				}
				if (w.slice.to) {
					const tm = findAtMatches(rt, w.slice.to, insns, cp, method.code, fromIdx, insns.length);
					if (tm.length > 0) toIdx = tm[0] + 1;
				}
			}
			const atList = (Array.isArray(w.atList) && w.atList.length > 0) ? w.atList : [w.at || { value: w.kind === "ModifyConstant" ? "CONSTANT" : "HEAD" }];
			for (let ai = 0; ai < atList.length; ai++) {
				const atSpec = atList[ai];
				const matches = findAtMatches(rt, atSpec, insns, cp, method.code, fromIdx, toIdx);
				const shift = String(atSpec.shift || "").toUpperCase();
				const by = typeof atSpec.by === "number" ? atSpec.by : 0;
				for (let mi = 0; mi < matches.length; mi++) {
					let idx = matches[mi];
					if (shift === "BY" && by !== 0) {
						idx = Math.max(0, Math.min(insns.length - 1, idx + by));
					}
					const pc = insns[idx].pc;
					if (w.kind === "Redirect" || w.kind === "WrapOperation" || w.kind === "WrapWithCondition" || w.kind === "ModifyArg" || w.kind === "ModifyArgs" || w.kind === "ModifyReceiver") {
						let targetPc = pc;
						if (insns[idx].op === 0xBB && (w.kind === "Redirect" || w.kind === "WrapOperation" || w.kind === "ModifyArg" || w.kind === "ModifyArgs")) {
							const newRef = cp[insns[idx].idx];
							const newOwner = newRef ? rt.resolveClassName(newRef.name) : "";
							let depth = 0;
							for (let j = idx + 1; j < insns.length; j++) {
								const jOp = insns[j].op;
								if (jOp === 0xBB) {
									const jr = cp[insns[j].idx];
									if (jr && rt.resolveClassName(jr.name) === newOwner) depth++;
								} else if (jOp === 0xB7) {
									const jr = cp[insns[j].idx];
									if (jr && jr.name === "<init>" && rt.resolveClassName(jr.owner) === newOwner) {
										if (depth === 0) {
											targetPc = insns[j].pc;
											break;
										}
										depth--;
									}
								}
							}
						}
						pushMap(replacePcMap, targetPc, w);
					} else if (w.kind === "ModifyExpressionValue" || w.kind === "ModifyConstant") {
						pushMap(postPcMap, pc, w);
					} else if (w.kind === "ModifyVariable") {
						const atVal = String(atSpec.value || "HEAD").toUpperCase();
						if (atVal === "STORE" || shift === "AFTER") pushMap(postPcMap, pc, w);
						else pushMap(prePcMap, pc, w);
					} else {
						// @Inject
						const atVal = String(atSpec.value || "HEAD").toUpperCase();
						if (shift === "AFTER" || atVal === "INVOKE_ASSIGN") {
							pushMap(postPcMap, pc, w);
						} else {
							pushMap(prePcMap, pc, w);
						}
					}
				}
			}
		}
		const hasInline = prePcMap.size > 0 || replacePcMap.size > 0 || postPcMap.size > 0 || returnWeaves.length > 0;
		return { prePcMap, replacePcMap, postPcMap, returnWeaves, wholeMethodWeaves, hasInline };
	}

	function makeNativeUnimplementedStub(retDefault) {
		return function nativeUnimplementedStub() { return retDefault; };
	}

	function makeAbstractMethodTrap(rt, fqName) {
		return function abstractMethodTrap() {
			throw rt.makeException("java/lang/AbstractMethodError", fqName);
		};
	}

	function emptyJvmMethod() { return undefined; }

	function makeCompiledDirectWrapper(rt, directFn, totalArgs) {
		let boundFn;
		if (totalArgs === 0) {
			boundFn = function compiledJvmFunction0(runtimeArg) {
				const savedSd = COMPILED_HELPERS.sd;
				try { return directFn(runtimeArg || rt); }
				catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
			};
		} else if (totalArgs === 1) {
			boundFn = function compiledJvmFunction1(runtimeArg, callArgs) {
				const a = callArgs || EMPTY_ARGS;
				const savedSd = COMPILED_HELPERS.sd;
				try { return directFn(runtimeArg || rt, a[0]); }
				catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
			};
		} else if (totalArgs === 2) {
			boundFn = function compiledJvmFunction2(runtimeArg, callArgs) {
				const a = callArgs || EMPTY_ARGS;
				const savedSd = COMPILED_HELPERS.sd;
				try { return directFn(runtimeArg || rt, a[0], a[1]); }
				catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
			};
		} else if (totalArgs === 3) {
			boundFn = function compiledJvmFunction3(runtimeArg, callArgs) {
				const a = callArgs || EMPTY_ARGS;
				const savedSd = COMPILED_HELPERS.sd;
				try { return directFn(runtimeArg || rt, a[0], a[1], a[2]); }
				catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
			};
		} else if (totalArgs === 4) {
			boundFn = function compiledJvmFunction4(runtimeArg, callArgs) {
				const a = callArgs || EMPTY_ARGS;
				const savedSd = COMPILED_HELPERS.sd;
				try { return directFn(runtimeArg || rt, a[0], a[1], a[2], a[3]); }
				catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
			};
		} else if (totalArgs === 5) {
			boundFn = function compiledJvmFunction5(runtimeArg, callArgs) {
				const a = callArgs || EMPTY_ARGS;
				const savedSd = COMPILED_HELPERS.sd;
				try { return directFn(runtimeArg || rt, a[0], a[1], a[2], a[3], a[4]); }
				catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
			};
		} else if (totalArgs === 6) {
			boundFn = function compiledJvmFunction6(runtimeArg, callArgs) {
				const a = callArgs || EMPTY_ARGS;
				const savedSd = COMPILED_HELPERS.sd;
				try { return directFn(runtimeArg || rt, a[0], a[1], a[2], a[3], a[4], a[5]); }
				catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
			};
		} else {
			boundFn = function compiledJvmFunction7(runtimeArg, callArgs) {
				const a = callArgs || EMPTY_ARGS;
				const savedSd = COMPILED_HELPERS.sd;
				try { return directFn(runtimeArg || rt, a[0], a[1], a[2], a[3], a[4], a[5], a[6]); }
				catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
			};
		}
		boundFn.__direct = directFn;
		boundFn.__directArity = totalArgs;
		return boundFn;
	}

	function makeCompiledArrayWrapper(rt, arrayFn) {
		const boundFn = function compiledJvmFunctionN(runtimeArg, callArgs) {
			const savedSd = COMPILED_HELPERS.sd;
			try { return arrayFn(runtimeArg || rt, callArgs); }
			catch (e) { COMPILED_HELPERS.sd = savedSd; throw e; }
		};
		boundFn.__direct = null;
		return boundFn;
	}

	function makeWholeMethodWeaveWrapper(rt, kind, runFn, prevFn) {
		if (kind === "Overwrite") {
			return function overwrittenJvmMethod(runtimeArg, callArgs) {
				return runFn(runtimeArg || rt, callArgs || EMPTY_ARGS, prevFn);
			};
		}
		return function wrapMethodJvmMethod(runtimeArg, callArgs) {
			return runFn(runtimeArg || rt, callArgs || EMPTY_ARGS, prevFn);
		};
	}

	function compileJvmMethod(rt, cls, method) {
		const isStatic = (method.accessFlags & ACC_STATIC) !== 0;
		if (!method.code) {
			if ((method.accessFlags & ACC_NATIVE) !== 0) {
				return makeNativeUnimplementedStub(defaultValueForDesc(parseMethodDescriptor(method.descriptor).ret));
			}
			if ((method.accessFlags & ACC_ABSTRACT) !== 0) {
				return makeAbstractMethodTrap(rt, cls.name + "." + method.name + method.descriptor);
			}
			return emptyJvmMethod;
		}

		const code = method.code;
		const b = code.bytes;
		const len = b.length;
		const cp = cls.cp;
		const exTable = code.exceptionTable || [];
		const hasExTable = exTable.length > 0;
		const mDesc = parseMethodDescriptor(method.descriptor);
		const totalArgs = mDesc.params.length + (isStatic ? 0 : 1);
		const useDirectArgs = totalArgs <= 7;

		function s1(p) { const v = b[p]; return v > 127 ? v - 256 : v; }
		function u2(p) { return (b[p] << 8) | b[p + 1]; }
		function s2(p) { const v = (b[p] << 8) | b[p + 1]; return v > 32767 ? v - 65536 : v; }
		function s4(p) { return (b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]; }

		// Pass 1: Decode instructions, leaders, branch presence, and max referenced local slot
		const insns = [];
		const leaders = new Set([0]);
		let hasBranches = false;
		let maxLocalRef = Math.max(code.maxLocals || 0, mDesc.paramSlots + (isStatic ? 0 : 1), 1) - 1;
		for (let i = 0; i < exTable.length; i++) {
			leaders.add(exTable[i].startPc);
			leaders.add(exTable[i].endPc);
			leaders.add(exTable[i].handlerPc);
		}

		let p = 0;
		while (p < len) {
			const pc = p;
			const op = b[p++];
			const insn = { pc, op, nextPc: p };

			switch (op) {
				case 0x10: // bipush
					insn.v = s1(p);
					p += 1;
					break;
				case 0x11: // sipush
					insn.v = s2(p);
					p += 2;
					break;
				case 0x12: // ldc
				case 0xBC: // newarray
					insn.idx = b[p++];
					break;
				case 0x15: case 0x16: case 0x17: case 0x18: case 0x19: // xload
				case 0x36: case 0x37: case 0x38: case 0x39: case 0x3A: // xstore
					insn.idx = b[p++];
					if (insn.idx > maxLocalRef) maxLocalRef = insn.idx;
					break;
				case 0xA9: // ret
					insn.idx = b[p++];
					if (insn.idx > maxLocalRef) maxLocalRef = insn.idx;
					hasBranches = true;
					break;
				case 0x13: case 0x14: // ldc_w, ldc2_w
				case 0xB2: case 0xB3: case 0xB4: case 0xB5: // fields
				case 0xB6: case 0xB7: case 0xB8: // invokes
				case 0xBB: case 0xBD: case 0xC0: case 0xC1: // new, anewarray, checkcast, instanceof
					insn.idx = u2(p);
					p += 2;
					break;
				case 0x84: // iinc
					insn.idx = b[p];
					insn.delta = s1(p + 1);
					if (insn.idx > maxLocalRef) maxLocalRef = insn.idx;
					p += 2;
					break;
				case 0x99: case 0x9A: case 0x9B: case 0x9C: case 0x9D: case 0x9E:
				case 0x9F: case 0xA0: case 0xA1: case 0xA2: case 0xA3: case 0xA4:
				case 0xA5: case 0xA6: case 0xA7: case 0xC6: case 0xC7: { // 2-byte branch
					const target = pc + s2(p);
					p += 2;
					insn.target = target;
					leaders.add(target);
					hasBranches = true;
					break;
				}
				case 0xA8: { // jsr
					const target = pc + s2(p);
					p += 2;
					insn.target = target;
					leaders.add(target);
					leaders.add(p);
					hasBranches = true;
					break;
				}
				case 0xC8: { // goto_w
					const target = pc + s4(p);
					p += 4;
					insn.target = target;
					leaders.add(target);
					hasBranches = true;
					break;
				}
				case 0xC9: { // jsr_w
					const target = pc + s4(p);
					p += 4;
					insn.target = target;
					leaders.add(target);
					leaders.add(p);
					hasBranches = true;
					break;
				}
				case 0xAA: { // tableswitch
					p = (pc + 4) & ~3;
					const defTarget = pc + s4(p); p += 4;
					const low = s4(p); p += 4;
					const high = s4(p); p += 4;
					const count = high - low + 1;
					const targets = new Int32Array(count);
					leaders.add(defTarget);
					for (let k = 0; k < count; k++) {
						const t = pc + s4(p); p += 4;
						targets[k] = t;
						leaders.add(t);
					}
					insn.defTarget = defTarget;
					insn.low = low;
					insn.high = high;
					insn.targets = targets;
					hasBranches = true;
					break;
				}
				case 0xAB: { // lookupswitch
					p = (pc + 4) & ~3;
					const defTarget = pc + s4(p); p += 4;
					const npairs = s4(p); p += 4;
					const pairs = new Array(npairs);
					leaders.add(defTarget);
					for (let k = 0; k < npairs; k++) {
						const match = s4(p); p += 4;
						const t = pc + s4(p); p += 4;
						pairs[k] = [match, t];
						leaders.add(t);
					}
					insn.defTarget = defTarget;
					insn.pairs = pairs;
					hasBranches = true;
					break;
				}
				case 0xB9: // invokeinterface
					insn.idx = u2(p);
					p += 4;
					break;
				case 0xBA: // invokedynamic
					insn.idx = u2(p);
					p += 4;
					break;
				case 0xC4: { // wide
					const subOp = b[p++];
					insn.subOp = subOp;
					insn.idx = u2(p);
					if (insn.idx > maxLocalRef) maxLocalRef = insn.idx;
					p += 2;
					if (subOp === 0x84) {
						insn.delta = s2(p);
						p += 2;
					} else if (subOp === 0xA9) {
						hasBranches = true;
					}
					break;
				}
				case 0xC5: // multianewarray
					insn.idx = u2(p);
					insn.dims = b[p + 2];
					p += 3;
					break;
				default:
					if ((op >= 0x1A && op <= 0x2D) || (op >= 0x3B && op <= 0x4E)) {
						const immSlot = (op >= 0x1A && op <= 0x2D) ? ((op - 0x1A) & 3) : ((op - 0x3B) & 3);
						if (immSlot > maxLocalRef) maxLocalRef = immSlot;
					}
					break;
			}
			insn.nextPc = p;
			insns.push(insn);
		}

		function inTryRange(pc) {
			for (let i = 0; i < exTable.length; i++) {
				if (pc >= exTable[i].startPc && pc < exTable[i].endPc) return true;
			}
			return false;
		}

		const weavePlan = (method._weaves && method._weaves.length > 0)
			? resolveBytecodeWeaves(rt, cls, method, insns, cp)
			: null;
		const hasInlineWeaves = !!(weavePlan && weavePlan.hasInline);

		const maxStack = Math.max(code.maxStack || 0, 4) + 4;
		const maxLocals = maxLocalRef + 1;
		const useScalarLocals = !hasInlineWeaves && maxLocals <= 32;
		const isStraightLine = !hasInlineWeaves && leaders.size <= 1 && !hasExTable && !hasBranches;

		function loc(idx) {
			return useScalarLocals ? ("l" + idx) : ("L[" + idx + "]");
		}

		function emitParamBindings(outLines) {
			if (!useDirectArgs) {
				outLines.push("const _a = args || H.EMPTY_ARGS;");
			}
			let slot = 0;
			let argIdx = 0;
			function argExpr(i) {
				return useDirectArgs ? ("a" + i) : ("_a[" + i + "]");
			}
			if (!isStatic) {
				const ae = argExpr(0);
				outLines.push(loc(0) + " = " + ae + " === undefined ? null : " + ae + ";");
				slot = 1;
				argIdx = 1;
			}
			for (let i = 0; i < mDesc.params.length; i++) {
				const pd = mDesc.params[i];
				const ch = pd.charCodeAt(0);
				const expr = argExpr(argIdx);
				const dst = loc(slot);
				if (ch === 74) { // J
					outLines.push(dst + " = typeof " + expr + " === 'bigint' ? BigInt.asIntN(64, " + expr + ") : BigInt(Math.trunc(" + expr + " || 0));");
					slot += 2;
				} else if (ch === 68) { // D
					outLines.push(dst + " = (" + expr + " == null ? 0 : +" + expr + ");");
					slot += 2;
				} else if (ch === 70) { // F
					outLines.push(dst + " = (" + expr + " == null ? 0 : Math.fround(+" + expr + "));");
					slot += 1;
				} else if (ch === 90) { // Z
					outLines.push(dst + " = " + expr + " ? 1 : 0;");
					slot += 1;
				} else if (ch === 66) { // B
					outLines.push(dst + " = ((" + expr + " | 0) << 24) >> 24;");
					slot += 1;
				} else if (ch === 83) { // S
					outLines.push(dst + " = ((" + expr + " | 0) << 16) >> 16;");
					slot += 1;
				} else if (ch === 67) { // C
					outLines.push(dst + " = typeof " + expr + " === 'string' ? " + expr + ".charCodeAt(0) : (" + expr + " & 65535);");
					slot += 1;
				} else if (ch === 73) { // I
					outLines.push(dst + " = " + expr + " | 0;");
					slot += 1;
				} else { // L or [
					outLines.push(dst + " = " + expr + " === undefined ? null : " + expr + ";");
					slot += 1;
				}
				argIdx++;
			}
		}

		function emitLocalDecls(outLines) {
			if (useScalarLocals) {
				const decls = new Array(maxLocals);
				for (let i = 0; i < maxLocals; i++) decls[i] = "l" + i + " = 0";
				outLines.push("let " + decls.join(", ") + ";");
			} else {
				outLines.push("const L = new Array(" + maxLocals + ").fill(0);");
			}
		}

		function emitBody(scalarStackMode) {
			const C = [];
			function addConst(obj) {
				const id = C.length;
				C.push(obj);
				return id;
			}

			const usePooledStack = !scalarStackMode && maxStack <= STACK_POOL_SIZE;
			const exTableId = hasExTable ? addConst(exTable) : -1;
			let mCtxMetaCid = -1;
			let returnWeavesCid = -1;
			if (hasInlineWeaves) {
				const paramSlots = new Array(mDesc.params.length);
				let ps = isStatic ? 0 : 1;
				for (let pi = 0; pi < mDesc.params.length; pi++) {
					paramSlots[pi] = ps;
					ps += isCat2Desc(mDesc.params[pi]) ? 2 : 1;
				}
				mCtxMetaCid = addConst({
					lvt: code.localVariableTable || null,
					paramDescs: mDesc.params,
					paramSlots,
					retDesc: mDesc.ret,
					isStatic,
					clsName: cls.name,
					methodName: method.name,
					descriptor: method.descriptor
				});
				if (weavePlan.returnWeaves.length > 0) {
					returnWeavesCid = addConst(weavePlan.returnWeaves);
				}
			}
			const bodyLines = [];
			let curSp = 0;
			let peakSp = 0;
			let hasBackwardEdge = false;

			function emitCancelCheck() {
				return "if (_mCtx.cancelled) { " + (usePooledStack ? "H.sd = _sd; " : "") + "return _mCtx.returnValue; }";
			}

			function bumpPeak() {
				if (curSp > peakSp) peakSp = curSp;
			}

			function emitRet(valExpr, isCat2Pop) {
				if (scalarStackMode) {
					if (valExpr === null) {
						bodyLines.push("return undefined;");
					} else if (isCat2Pop) {
						const r = "s" + (curSp - 1);
						curSp -= 2;
						bodyLines.push("return " + r + ";");
					} else {
						curSp--;
						bodyLines.push("return s" + curSp + ";");
					}
					return;
				}
				const sdReset = usePooledStack ? "H.sd = _sd; " : "";
				if (returnWeavesCid >= 0) {
					if (valExpr === null) {
						bodyLines.push("H.runReturnWeaves(_mCtx, C[" + returnWeavesCid + "], undefined); " + sdReset + "return undefined;");
					} else if (isCat2Pop) {
						bodyLines.push("t0 = S[--sp]; sp--; t0 = H.runReturnWeaves(_mCtx, C[" + returnWeavesCid + "], t0); " + sdReset + "return t0;");
					} else {
						bodyLines.push("t0 = S[--sp]; t0 = H.runReturnWeaves(_mCtx, C[" + returnWeavesCid + "], t0); " + sdReset + "return t0;");
					}
					return;
				}
				if (usePooledStack) {
					if (valExpr === null) {
						bodyLines.push("H.sd = _sd; return undefined;");
					} else if (isCat2Pop) {
						bodyLines.push("t0 = S[--sp]; sp--; H.sd = _sd; return t0;");
					} else {
						bodyLines.push("t0 = S[--sp]; H.sd = _sd; return t0;");
					}
				} else {
					if (valExpr === null) {
						bodyLines.push("return undefined;");
					} else if (isCat2Pop) {
						bodyLines.push("t0 = S[--sp]; sp--; return t0;");
					} else {
						bodyLines.push("return S[--sp];");
					}
				}
			}

			function emitPush1(expr) {
				if (scalarStackMode) {
					const dst = "s" + curSp;
					curSp++;
					bumpPeak();
					bodyLines.push(dst + " = " + expr + ";");
				} else {
					bodyLines.push("S[sp++] = " + expr + ";");
				}
			}

			function emitPush2(expr) {
				if (scalarStackMode) {
					const dst0 = "s" + curSp;
					const dst1 = "s" + (curSp + 1);
					curSp += 2;
					bumpPeak();
					bodyLines.push("t0 = " + expr + "; " + dst0 + " = 0; " + dst1 + " = t0;");
				} else {
					bodyLines.push("t0 = " + expr + "; S[sp++] = 0; S[sp++] = t0;");
				}
			}

			function emitStoreRetExpr(retDesc, expr) {
				if (retDesc === "V") {
					return expr + ";";
				}
				if (scalarStackMode) {
					if (isCat2Desc(retDesc)) {
						const dst0 = "s" + curSp;
						const dst1 = "s" + (curSp + 1);
						curSp += 2;
						bumpPeak();
						return "t0 = " + expr + "; " + dst0 + " = 0; " + dst1 + " = t0;";
					}
					const dst = "s" + curSp;
					curSp++;
					bumpPeak();
					return dst + " = " + expr + ";";
				}
				if (isCat2Desc(retDesc)) {
					return "t0 = " + expr + "; S[sp++] = 0; S[sp++] = t0;";
				}
				return "S[sp++] = " + expr + ";";
			}

			function popInvokeArgs(params, hasRecv) {
				const n = params.length;
				if (scalarStackMode) {
					const argNames = new Array(n);
					for (let k = n - 1; k >= 0; k--) {
						if (isCat2Desc(params[k])) {
							argNames[k] = "s" + (curSp - 1);
							curSp -= 2;
						} else {
							curSp--;
							argNames[k] = "s" + curSp;
						}
					}
					let recvName = null;
					if (hasRecv) {
						curSp--;
						recvName = "s" + curSp;
					}
					return { setup: "", recv: recvName, args: argNames };
				}
				const parts = [];
				const argNames = new Array(n);
				for (let k = n - 1; k >= 0; k--) {
					const vName = "_p" + k;
					argNames[k] = vName;
					if (isCat2Desc(params[k])) {
						parts.push("const " + vName + " = S[--sp]; sp--;");
					} else {
						parts.push("const " + vName + " = S[--sp];");
					}
				}
				let recvName = null;
				if (hasRecv) {
					parts.push("const _o = S[--sp];");
					recvName = "_o";
				}
				return { setup: parts.join(" "), recv: recvName, args: argNames };
			}

			function emitBin1(fn) {
				if (scalarStackMode) {
					const bVar = "s" + (--curSp);
					const aVar = "s" + (curSp - 1);
					bodyLines.push(aVar + " = " + fn(aVar, bVar) + ";");
				} else {
					bodyLines.push("t1 = S[--sp]; S[sp - 1] = " + fn("S[sp - 1]", "t1") + ";");
				}
			}

			function emitBin2(fn) {
				if (scalarStackMode) {
					const bVar = "s" + (curSp - 1);
					curSp -= 2;
					const aVar = "s" + (curSp - 1);
					bodyLines.push(aVar + " = " + fn(aVar, bVar) + ";");
				} else {
					bodyLines.push("t1 = S[--sp]; sp--; S[sp - 1] = " + fn("S[sp - 1]", "t1") + ";");
				}
			}

			function emitUnaryTop(fn) {
				if (scalarStackMode) {
					const aVar = "s" + (curSp - 1);
					bodyLines.push(aVar + " = " + fn(aVar) + ";");
				} else {
					bodyLines.push("S[sp - 1] = " + fn("S[sp - 1]") + ";");
				}
			}

			function emitJump(curPc, targetPc) {
				if (targetPc <= curPc) {
					hasBackwardEdge = true;
					return "if (++steps > " + STEP_LIMIT + ") throw H.stepLimitError(); pc = " + targetPc + "; continue;";
				}
				return "pc = " + targetPc + "; continue;";
			}

			let prevInTry = false;
			for (let i = 0; i < insns.length; i++) {
				if (scalarStackMode && (curSp < 0 || peakSp > 32)) {
					return null; // Abort scalar-stack attempt and fall back cleanly
				}
				const insn = insns[i];
				const pc = insn.pc;
				const curInTry = hasExTable && inTryRange(pc);
				if (!scalarStackMode) {
					if (leaders.has(pc)) {
						bodyLines.push("case " + pc + ":");
						if (hasExTable) {
							bodyLines.push("epc = " + (curInTry ? pc : -1) + ";");
						}
					} else if (hasExTable && prevInTry && !curInTry) {
						bodyLines.push("epc = -1;");
					}
				}
				prevInTry = curInTry;
				const trackEx = curInTry;
				const op = insn.op;
				const preWeaves = hasInlineWeaves ? weavePlan.prePcMap.get(pc) : null;
				const replaceWeaves = hasInlineWeaves ? weavePlan.replacePcMap.get(pc) : null;
				const postWeaves = hasInlineWeaves ? weavePlan.postPcMap.get(pc) : null;
				if (preWeaves) {
					const pwid = addConst(preWeaves);
					const retPeek = (op >= 0xAC && op <= 0xB0) ? "S[sp - 1]" : "undefined";
					bodyLines.push("H.runPreWeaves(_mCtx, C[" + pwid + "], " + pc + ", " + retPeek + "); " + emitCancelCheck());
				}

				switch (op) {
					case 0x00: break; // nop
					case 0x01: emitPush1("null"); break;
					case 0x02: emitPush1("-1"); break;
					case 0x03: emitPush1("0"); break;
					case 0x04: emitPush1("1"); break;
					case 0x05: emitPush1("2"); break;
					case 0x06: emitPush1("3"); break;
					case 0x07: emitPush1("4"); break;
					case 0x08: emitPush1("5"); break;
					case 0x09: emitPush2("0n"); break;
					case 0x0A: emitPush2("1n"); break;
					case 0x0B: emitPush1("0"); break;
					case 0x0C: emitPush1("1"); break;
					case 0x0D: emitPush1("2"); break;
					case 0x0E: emitPush2("0"); break;
					case 0x0F: emitPush2("1"); break;
					case 0x10: // bipush
					case 0x11: // sipush
						emitPush1(String(insn.v));
						break;
					case 0x12: // ldc
					case 0x13: // ldc_w
					case 0x14: { // ldc2_w
						const entry = cp[insn.idx];
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (!entry) {
							emitPush1("null");
						} else if (entry.tag === 3) {
							emitPush1(String(entry.value | 0));
						} else if (entry.tag === 4) {
							const fv = entry.value;
							emitPush1(Number.isNaN(fv) ? "NaN" : (fv === Infinity ? "Infinity" : (fv === -Infinity ? "-Infinity" : (Object.is(fv, -0) ? "-0" : String(fv)))));
						} else if (entry.tag === 5) {
							emitPush2(entry.value.toString() + "n");
						} else if (entry.tag === 6) {
							const dv = entry.value;
							emitPush2(Number.isNaN(dv) ? "NaN" : (dv === Infinity ? "Infinity" : (dv === -Infinity ? "-Infinity" : (Object.is(dv, -0) ? "-0" : String(dv)))));
						} else if (entry.tag === 8) {
							const cid = addConst(entry.value);
							emitPush1("C[" + cid + "]");
						} else if (entry.tag === 7) {
							const cid = addConst(entry.name);
							emitPush1("rt.getClassObject(C[" + cid + "])");
						} else if (entry.tag === 15) {
							const cid = addConst(entry);
							emitPush1("rt._resolveMethodHandle(C[" + cid + "])");
						} else if (entry.tag === 16) {
							const cid = addConst(entry.descriptor);
							emitPush1("rt._resolveMethodType(C[" + cid + "])");
						} else if (entry.tag === 17) {
							const cid = addConst({ cls, entry, resolved: false, value: null });
							if (op === 0x14 || isCat2Desc(entry.descriptor)) {
								emitPush2("rt._resolveCondy(C[" + cid + "])");
							} else {
								emitPush1("rt._resolveCondy(C[" + cid + "])");
							}
						} else {
							emitPush1("null");
						}
						break;
					}
					// Loads
					case 0x15: case 0x17: case 0x19:
						emitPush1(loc(insn.idx));
						break;
					case 0x16: case 0x18:
						emitPush2(loc(insn.idx));
						break;
					case 0x1A: case 0x22: case 0x2A: emitPush1(loc(0)); break;
					case 0x1B: case 0x23: case 0x2B: emitPush1(loc(1)); break;
					case 0x1C: case 0x24: case 0x2C: emitPush1(loc(2)); break;
					case 0x1D: case 0x25: case 0x2D: emitPush1(loc(3)); break;
					case 0x1E: case 0x26: emitPush2(loc(0)); break;
					case 0x1F: case 0x27: emitPush2(loc(1)); break;
					case 0x20: case 0x28: emitPush2(loc(2)); break;
					case 0x21: case 0x29: emitPush2(loc(3)); break;

					// Array loads
					case 0x2E: case 0x30: case 0x32: case 0x33: case 0x34: case 0x35: {
						const hName = op === 0x2E ? "iaload" : op === 0x30 ? "faload" : op === 0x32 ? "aaload" : op === 0x33 ? "baload" : op === 0x34 ? "caload" : "saload";
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const iVar = "s" + (--curSp);
							const aVar = "s" + (--curSp);
							emitPush1("H." + hName + "(rt, " + aVar + ", " + iVar + ")");
						} else {
							bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; S[sp++] = H." + hName + "(rt, t0, t1);");
						}
						break;
					}
					case 0x2F: case 0x31: {
						const hName = op === 0x2F ? "laload" : "daload";
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const iVar = "s" + (--curSp);
							const aVar = "s" + (--curSp);
							emitPush2("H." + hName + "(rt, " + aVar + ", " + iVar + ")");
						} else {
							bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; S[sp++] = 0; S[sp++] = H." + hName + "(rt, t0, t1);");
						}
						break;
					}

					// Stores
					case 0x36: case 0x38: case 0x3A:
						if (scalarStackMode) {
							bodyLines.push(loc(insn.idx) + " = s" + (--curSp) + ";");
						} else {
							bodyLines.push(loc(insn.idx) + " = S[--sp];");
						}
						break;
					case 0x37: case 0x39:
						if (scalarStackMode) {
							const vVar = "s" + (curSp - 1);
							curSp -= 2;
							bodyLines.push(loc(insn.idx) + " = " + vVar + ";");
						} else {
							bodyLines.push(loc(insn.idx) + " = S[--sp]; sp--;");
						}
						break;
					case 0x3B: case 0x43: case 0x4B:
					case 0x3C: case 0x44: case 0x4C:
					case 0x3D: case 0x45: case 0x4D:
					case 0x3E: case 0x46: case 0x4E: {
						const slotIdx = (op - 0x3B) & 3;
						if (scalarStackMode) {
							bodyLines.push(loc(slotIdx) + " = s" + (--curSp) + ";");
						} else {
							bodyLines.push(loc(slotIdx) + " = S[--sp];");
						}
						break;
					}
					case 0x3F: case 0x47:
					case 0x40: case 0x48:
					case 0x41: case 0x49:
					case 0x42: case 0x4A: {
						const slotIdx = (op - 0x3F) & 3;
						if (scalarStackMode) {
							const vVar = "s" + (curSp - 1);
							curSp -= 2;
							bodyLines.push(loc(slotIdx) + " = " + vVar + ";");
						} else {
							bodyLines.push(loc(slotIdx) + " = S[--sp]; sp--;");
						}
						break;
					}

					// Array stores
					case 0x4F: case 0x51: case 0x53: case 0x54: case 0x55: case 0x56: {
						const hName = op === 0x4F ? "iastore" : op === 0x51 ? "fastore" : op === 0x53 ? "aastore" : op === 0x54 ? "bastore" : op === 0x55 ? "castore" : "sastore";
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const vVar = "s" + (--curSp);
							const iVar = "s" + (--curSp);
							const aVar = "s" + (--curSp);
							bodyLines.push("H." + hName + "(rt, " + aVar + ", " + iVar + ", " + vVar + ");");
						} else {
							bodyLines.push("t2 = S[--sp]; t1 = S[--sp]; t0 = S[--sp]; H." + hName + "(rt, t0, t1, t2);");
						}
						break;
					}
					case 0x50: case 0x52: {
						const hName = op === 0x50 ? "lastore" : "dastore";
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const vVar = "s" + (curSp - 1);
							curSp -= 2;
							const iVar = "s" + (--curSp);
							const aVar = "s" + (--curSp);
							bodyLines.push("H." + hName + "(rt, " + aVar + ", " + iVar + ", " + vVar + ");");
						} else {
							bodyLines.push("t2 = S[--sp]; sp--; t1 = S[--sp]; t0 = S[--sp]; H." + hName + "(rt, t0, t1, t2);");
						}
						break;
					}

					// Stack manipulation (exact 2-slot cat-2 model)
					case 0x57:
						if (scalarStackMode) curSp--;
						else bodyLines.push("sp--;");
						break;
					case 0x58:
						if (scalarStackMode) curSp -= 2;
						else bodyLines.push("sp -= 2;");
						break;
					case 0x59:
						if (scalarStackMode) {
							bodyLines.push("s" + curSp + " = s" + (curSp - 1) + ";");
							curSp++;
							bumpPeak();
						} else {
							bodyLines.push("S[sp] = S[sp - 1]; sp++;");
						}
						break;
					case 0x5A:
						if (scalarStackMode) {
							const a = curSp - 1, bIdx = curSp - 2;
							bodyLines.push("t0 = s" + a + "; s" + curSp + " = t0; s" + a + " = s" + bIdx + "; s" + bIdx + " = t0;");
							curSp++;
							bumpPeak();
						} else {
							bodyLines.push("t0 = S[sp - 1]; t1 = S[sp - 2]; S[sp - 2] = t0; S[sp - 1] = t1; S[sp] = t0; sp++;");
						}
						break;
					case 0x5B:
						if (scalarStackMode) {
							const a = curSp - 1, bIdx = curSp - 2, cIdx = curSp - 3;
							bodyLines.push("t0 = s" + a + "; s" + curSp + " = t0; s" + a + " = s" + bIdx + "; s" + bIdx + " = s" + cIdx + "; s" + cIdx + " = t0;");
							curSp++;
							bumpPeak();
						} else {
							bodyLines.push("t0 = S[sp - 1]; t1 = S[sp - 2]; t2 = S[sp - 3]; S[sp - 3] = t0; S[sp - 2] = t2; S[sp - 1] = t1; S[sp] = t0; sp++;");
						}
						break;
					case 0x5C:
						if (scalarStackMode) {
							bodyLines.push("s" + curSp + " = s" + (curSp - 2) + "; s" + (curSp + 1) + " = s" + (curSp - 1) + ";");
							curSp += 2;
							bumpPeak();
						} else {
							bodyLines.push("t0 = S[sp - 1]; t1 = S[sp - 2]; S[sp] = t1; S[sp + 1] = t0; sp += 2;");
						}
						break;
					case 0x5D:
						if (scalarStackMode) {
							const a = curSp - 1, bIdx = curSp - 2, cIdx = curSp - 3;
							bodyLines.push("t0 = s" + a + "; t1 = s" + bIdx + "; s" + (curSp + 1) + " = t0; s" + curSp + " = t1; s" + a + " = s" + cIdx + "; s" + bIdx + " = t0; s" + cIdx + " = t1;");
							curSp += 2;
							bumpPeak();
						} else {
							bodyLines.push("t0 = S[sp - 1]; t1 = S[sp - 2]; t2 = S[sp - 3]; S[sp - 3] = t1; S[sp - 2] = t0; S[sp - 1] = t2; S[sp] = t1; S[sp + 1] = t0; sp += 2;");
						}
						break;
					case 0x5E:
						if (scalarStackMode) {
							const a = curSp - 1, bIdx = curSp - 2, cIdx = curSp - 3, dIdx = curSp - 4;
							bodyLines.push("t0 = s" + a + "; t1 = s" + bIdx + "; s" + (curSp + 1) + " = t0; s" + curSp + " = t1; s" + a + " = s" + cIdx + "; s" + bIdx + " = s" + dIdx + "; s" + cIdx + " = t0; s" + dIdx + " = t1;");
							curSp += 2;
							bumpPeak();
						} else {
							bodyLines.push("t0 = S[sp - 1]; t1 = S[sp - 2]; t2 = S[sp - 3]; t3 = S[sp - 4]; S[sp - 4] = t1; S[sp - 3] = t0; S[sp - 2] = t3; S[sp - 1] = t2; S[sp] = t1; S[sp + 1] = t0; sp += 2;");
						}
						break;
					case 0x5F:
						if (scalarStackMode) {
							const a = curSp - 1, bIdx = curSp - 2;
							bodyLines.push("t0 = s" + a + "; s" + a + " = s" + bIdx + "; s" + bIdx + " = t0;");
						} else {
							bodyLines.push("t0 = S[sp - 1]; S[sp - 1] = S[sp - 2]; S[sp - 2] = t0;");
						}
						break;

					// Arithmetic
					case 0x60: emitBin1(function (a, b) { return "(" + a + " + " + b + ") | 0"; }); break;
					case 0x61: emitBin2(function (a, b) { return "BigInt.asIntN(64, " + a + " + " + b + ")"; }); break;
					case 0x62: emitBin1(function (a, b) { return "Math.fround(" + a + " + " + b + ")"; }); break;
					case 0x63: emitBin2(function (a, b) { return a + " + " + b; }); break;

					case 0x64: emitBin1(function (a, b) { return "(" + a + " - " + b + ") | 0"; }); break;
					case 0x65: emitBin2(function (a, b) { return "BigInt.asIntN(64, " + a + " - " + b + ")"; }); break;
					case 0x66: emitBin1(function (a, b) { return "Math.fround(" + a + " - " + b + ")"; }); break;
					case 0x67: emitBin2(function (a, b) { return a + " - " + b; }); break;

					case 0x68: emitBin1(function (a, b) { return "Math.imul(" + a + ", " + b + ")"; }); break;
					case 0x69: emitBin2(function (a, b) { return "BigInt.asIntN(64, " + a + " * " + b + ")"; }); break;
					case 0x6A: emitBin1(function (a, b) { return "Math.fround(" + a + " * " + b + ")"; }); break;
					case 0x6B: emitBin2(function (a, b) { return a + " * " + b; }); break;

					case 0x6C:
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const bVar = "s" + (--curSp);
							const aVar = "s" + (curSp - 1);
							bodyLines.push("if (" + bVar + " === 0) throw rt.makeException('java/lang/ArithmeticException', '/ by zero'); " + aVar + " = (" + aVar + " / " + bVar + ") | 0;");
						} else {
							bodyLines.push("t1 = S[--sp]; if (t1 === 0) throw rt.makeException('java/lang/ArithmeticException', '/ by zero'); S[sp - 1] = (S[sp - 1] / t1) | 0;");
						}
						break;
					case 0x6D:
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const bVar = "s" + (curSp - 1);
							curSp -= 2;
							const aVar = "s" + (curSp - 1);
							bodyLines.push("if (" + bVar + " === 0n) throw rt.makeException('java/lang/ArithmeticException', '/ by zero'); " + aVar + " = BigInt.asIntN(64, " + aVar + " / " + bVar + ");");
						} else {
							bodyLines.push("t1 = S[--sp]; sp--; if (t1 === 0n) throw rt.makeException('java/lang/ArithmeticException', '/ by zero'); S[sp - 1] = BigInt.asIntN(64, S[sp - 1] / t1);");
						}
						break;
					case 0x6E: emitBin1(function (a, b) { return "Math.fround(" + a + " / " + b + ")"; }); break;
					case 0x6F: emitBin2(function (a, b) { return a + " / " + b; }); break;

					case 0x70:
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const bVar = "s" + (--curSp);
							const aVar = "s" + (curSp - 1);
							bodyLines.push("if (" + bVar + " === 0) throw rt.makeException('java/lang/ArithmeticException', '/ by zero'); " + aVar + " = (" + aVar + " % " + bVar + ") | 0;");
						} else {
							bodyLines.push("t1 = S[--sp]; if (t1 === 0) throw rt.makeException('java/lang/ArithmeticException', '/ by zero'); S[sp - 1] = (S[sp - 1] % t1) | 0;");
						}
						break;
					case 0x71:
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const bVar = "s" + (curSp - 1);
							curSp -= 2;
							const aVar = "s" + (curSp - 1);
							bodyLines.push("if (" + bVar + " === 0n) throw rt.makeException('java/lang/ArithmeticException', '/ by zero'); " + aVar + " = " + aVar + " % " + bVar + ";");
						} else {
							bodyLines.push("t1 = S[--sp]; sp--; if (t1 === 0n) throw rt.makeException('java/lang/ArithmeticException', '/ by zero'); S[sp - 1] = S[sp - 1] % t1;");
						}
						break;
					case 0x72: emitBin1(function (a, b) { return "Math.fround(" + a + " % " + b + ")"; }); break;
					case 0x73: emitBin2(function (a, b) { return a + " % " + b; }); break;

					case 0x74: emitUnaryTop(function (a) { return "(-" + a + ") | 0"; }); break;
					case 0x75: emitUnaryTop(function (a) { return "BigInt.asIntN(64, -" + a + ")"; }); break;
					case 0x76: emitUnaryTop(function (a) { return "Math.fround(-" + a + ")"; }); break;
					case 0x77: emitUnaryTop(function (a) { return "-" + a; }); break;

					// Shifts & bitwise
					case 0x78: emitBin1(function (a, b) { return a + " << (" + b + " & 31)"; }); break;
					case 0x79:
						if (scalarStackMode) {
							const bVar = "s" + (--curSp);
							const aVar = "s" + (curSp - 1);
							bodyLines.push(aVar + " = BigInt.asIntN(64, " + aVar + " << BigInt(" + bVar + " & 63));");
						} else {
							bodyLines.push("t1 = BigInt(S[--sp] & 63); S[sp - 1] = BigInt.asIntN(64, S[sp - 1] << t1);");
						}
						break;
					case 0x7A: emitBin1(function (a, b) { return a + " >> (" + b + " & 31)"; }); break;
					case 0x7B:
						if (scalarStackMode) {
							const bVar = "s" + (--curSp);
							const aVar = "s" + (curSp - 1);
							bodyLines.push(aVar + " = " + aVar + " >> BigInt(" + bVar + " & 63);");
						} else {
							bodyLines.push("t1 = BigInt(S[--sp] & 63); S[sp - 1] = S[sp - 1] >> t1;");
						}
						break;
					case 0x7C: emitBin1(function (a, b) { return "(" + a + " >>> (" + b + " & 31)) | 0"; }); break;
					case 0x7D:
						if (scalarStackMode) {
							const bVar = "s" + (--curSp);
							const aVar = "s" + (curSp - 1);
							bodyLines.push(aVar + " = BigInt.asIntN(64, BigInt.asUintN(64, " + aVar + ") >> BigInt(" + bVar + " & 63));");
						} else {
							bodyLines.push("t1 = BigInt(S[--sp] & 63); S[sp - 1] = BigInt.asIntN(64, BigInt.asUintN(64, S[sp - 1]) >> t1);");
						}
						break;

					case 0x7E: emitBin1(function (a, b) { return a + " & " + b; }); break;
					case 0x7F: emitBin2(function (a, b) { return a + " & " + b; }); break;
					case 0x80: emitBin1(function (a, b) { return a + " | " + b; }); break;
					case 0x81: emitBin2(function (a, b) { return a + " | " + b; }); break;
					case 0x82: emitBin1(function (a, b) { return a + " ^ " + b; }); break;
					case 0x83: emitBin2(function (a, b) { return a + " ^ " + b; }); break;

					case 0x84: // iinc
						bodyLines.push(loc(insn.idx) + " = (" + loc(insn.idx) + " + (" + insn.delta + ")) | 0;");
						break;

					// Conversions
					case 0x85: // i2l
						if (scalarStackMode) { const a = "s" + (--curSp); emitPush2("BigInt(" + a + " | 0)"); }
						else bodyLines.push("t0 = S[--sp]; S[sp++] = 0; S[sp++] = BigInt(t0 | 0);");
						break;
					case 0x86: emitUnaryTop(function (a) { return "Math.fround(" + a + ")"; }); break;
					case 0x87: // i2d
						if (scalarStackMode) { const a = "s" + (--curSp); emitPush2(a); }
						else bodyLines.push("t0 = S[--sp]; S[sp++] = 0; S[sp++] = t0;");
						break;
					case 0x88: // l2i
						if (scalarStackMode) { const a = "s" + (curSp - 1); curSp -= 2; emitPush1("Number(BigInt.asIntN(32, " + a + "))"); }
						else bodyLines.push("t0 = S[--sp]; sp--; S[sp++] = Number(BigInt.asIntN(32, t0));");
						break;
					case 0x89: // l2f
						if (scalarStackMode) { const a = "s" + (curSp - 1); curSp -= 2; emitPush1("Math.fround(Number(" + a + "))"); }
						else bodyLines.push("t0 = S[--sp]; sp--; S[sp++] = Math.fround(Number(t0));");
						break;
					case 0x8A: emitUnaryTop(function (a) { return "Number(" + a + ")"; }); break;
					case 0x8B: emitUnaryTop(function (a) { return "H.f2i(" + a + ")"; }); break;
					case 0x8C: // f2l
						if (scalarStackMode) { const a = "s" + (--curSp); emitPush2("H.f2l(" + a + ")"); }
						else bodyLines.push("t0 = S[--sp]; S[sp++] = 0; S[sp++] = H.f2l(t0);");
						break;
					case 0x8D: // f2d
						if (scalarStackMode) { const a = "s" + (--curSp); emitPush2(a); }
						else bodyLines.push("t0 = S[--sp]; S[sp++] = 0; S[sp++] = t0;");
						break;
					case 0x8E: // d2i
						if (scalarStackMode) { const a = "s" + (curSp - 1); curSp -= 2; emitPush1("H.f2i(" + a + ")"); }
						else bodyLines.push("t0 = S[--sp]; sp--; S[sp++] = H.f2i(t0);");
						break;
					case 0x8F: emitUnaryTop(function (a) { return "H.f2l(" + a + ")"; }); break;
					case 0x90: // d2f
						if (scalarStackMode) { const a = "s" + (curSp - 1); curSp -= 2; emitPush1("Math.fround(" + a + ")"); }
						else bodyLines.push("t0 = S[--sp]; sp--; S[sp++] = Math.fround(t0);");
						break;
					case 0x91: emitUnaryTop(function (a) { return "(" + a + " << 24) >> 24"; }); break;
					case 0x92: emitUnaryTop(function (a) { return a + " & 65535"; }); break;
					case 0x93: emitUnaryTop(function (a) { return "(" + a + " << 16) >> 16"; }); break;

					// Comparisons
					case 0x94:
						if (scalarStackMode) { const bVar = "s" + (curSp - 1); curSp -= 2; const aVar = "s" + (curSp - 1); curSp -= 2; emitPush1(aVar + " > " + bVar + " ? 1 : (" + aVar + " < " + bVar + " ? -1 : 0)"); }
						else bodyLines.push("t1 = S[--sp]; sp--; t0 = S[--sp]; sp--; S[sp++] = t0 > t1 ? 1 : (t0 < t1 ? -1 : 0);");
						break;
					case 0x95:
						if (scalarStackMode) { const bVar = "s" + (--curSp); const aVar = "s" + (--curSp); emitPush1(aVar + " > " + bVar + " ? 1 : (" + aVar + " < " + bVar + " ? -1 : (" + aVar + " === " + bVar + " ? 0 : -1))"); }
						else bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; S[sp++] = t0 > t1 ? 1 : (t0 < t1 ? -1 : (t0 === t1 ? 0 : -1));");
						break;
					case 0x96:
						if (scalarStackMode) { const bVar = "s" + (--curSp); const aVar = "s" + (--curSp); emitPush1(aVar + " > " + bVar + " ? 1 : (" + aVar + " < " + bVar + " ? -1 : (" + aVar + " === " + bVar + " ? 0 : 1))"); }
						else bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; S[sp++] = t0 > t1 ? 1 : (t0 < t1 ? -1 : (t0 === t1 ? 0 : 1));");
						break;
					case 0x97:
						if (scalarStackMode) { const bVar = "s" + (curSp - 1); curSp -= 2; const aVar = "s" + (curSp - 1); curSp -= 2; emitPush1(aVar + " > " + bVar + " ? 1 : (" + aVar + " < " + bVar + " ? -1 : (" + aVar + " === " + bVar + " ? 0 : -1))"); }
						else bodyLines.push("t1 = S[--sp]; sp--; t0 = S[--sp]; sp--; S[sp++] = t0 > t1 ? 1 : (t0 < t1 ? -1 : (t0 === t1 ? 0 : -1));");
						break;
					case 0x98:
						if (scalarStackMode) { const bVar = "s" + (curSp - 1); curSp -= 2; const aVar = "s" + (curSp - 1); curSp -= 2; emitPush1(aVar + " > " + bVar + " ? 1 : (" + aVar + " < " + bVar + " ? -1 : (" + aVar + " === " + bVar + " ? 0 : 1))"); }
						else bodyLines.push("t1 = S[--sp]; sp--; t0 = S[--sp]; sp--; S[sp++] = t0 > t1 ? 1 : (t0 < t1 ? -1 : (t0 === t1 ? 0 : 1));");
						break;

					// Branches (backward-edge-only step guard!)
					case 0x99: bodyLines.push("if (S[--sp] === 0) { " + emitJump(pc, insn.target) + " }"); break;
					case 0x9A: bodyLines.push("if (S[--sp] !== 0) { " + emitJump(pc, insn.target) + " }"); break;
					case 0x9B: bodyLines.push("if (S[--sp] < 0) { " + emitJump(pc, insn.target) + " }"); break;
					case 0x9C: bodyLines.push("if (S[--sp] >= 0) { " + emitJump(pc, insn.target) + " }"); break;
					case 0x9D: bodyLines.push("if (S[--sp] > 0) { " + emitJump(pc, insn.target) + " }"); break;
					case 0x9E: bodyLines.push("if (S[--sp] <= 0) { " + emitJump(pc, insn.target) + " }"); break;

					case 0x9F: bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; if (t0 === t1) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xA0: bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; if (t0 !== t1) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xA1: bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; if (t0 < t1) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xA2: bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; if (t0 >= t1) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xA3: bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; if (t0 > t1) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xA4: bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; if (t0 <= t1) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xA5: bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; if (t0 === t1) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xA6: bodyLines.push("t1 = S[--sp]; t0 = S[--sp]; if (t0 !== t1) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xA7:
					case 0xC8:
						bodyLines.push(emitJump(pc, insn.target));
						break;
					case 0xA8:
					case 0xC9:
						bodyLines.push("S[sp++] = " + insn.nextPc + "; " + emitJump(pc, insn.target));
						break;
					case 0xA9:
						hasBackwardEdge = true;
						bodyLines.push("if (++steps > " + STEP_LIMIT + ") throw H.stepLimitError(); pc = " + loc(insn.idx) + "; continue;");
						break;
					case 0xAA: { // tableswitch
						const tid = addConst(insn.targets);
						let anyBack = insn.defTarget <= pc;
						if (!anyBack) {
							for (let k = 0; k < insn.targets.length; k++) {
								if (insn.targets[k] <= pc) { anyBack = true; break; }
							}
						}
						if (anyBack) {
							hasBackwardEdge = true;
							bodyLines.push("{ const _k = S[--sp]; pc = (_k >= " + insn.low + " && _k <= " + insn.high + ") ? C[" + tid + "][_k - " + insn.low + "] : " + insn.defTarget + "; if (pc <= " + pc + " && ++steps > " + STEP_LIMIT + ") throw H.stepLimitError(); continue; }");
						} else {
							bodyLines.push("{ const _k = S[--sp]; pc = (_k >= " + insn.low + " && _k <= " + insn.high + ") ? C[" + tid + "][_k - " + insn.low + "] : " + insn.defTarget + "; continue; }");
						}
						break;
					}
					case 0xAB: { // lookupswitch
						const sw = ["switch (S[--sp]) {"];
						let anyBack = insn.defTarget <= pc;
						for (let k = 0; k < insn.pairs.length; k++) {
							const tgt = insn.pairs[k][1];
							if (tgt <= pc) anyBack = true;
							sw.push("case " + insn.pairs[k][0] + ": pc = " + tgt + "; break;");
						}
						sw.push("default: pc = " + insn.defTarget + "; }");
						if (anyBack) {
							hasBackwardEdge = true;
							sw.push("if (pc <= " + pc + " && ++steps > " + STEP_LIMIT + ") throw H.stepLimitError();");
						}
						sw.push("continue;");
						bodyLines.push(sw.join(" "));
						break;
					}

					// Returns
					case 0xAC: case 0xAE: case 0xB0:
						emitRet("1", false);
						if (scalarStackMode) i = insns.length;
						break;
					case 0xAD: case 0xAF:
						emitRet("2", true);
						if (scalarStackMode) i = insns.length;
						break;
					case 0xB1:
						emitRet(null, false);
						if (scalarStackMode) i = insns.length;
						break;

					// Fields (with per-callsite ICs!)
					case 0xB2: { // getstatic IC
						const ref = cp[insn.idx];
						const cid = addConst({ t: 3, o: ref.owner, n: ref.name, d: ref.descriptor, sf: null, fn: null, _inList: false });
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (replaceWeaves) {
							const rwid = addConst(replaceWeaves);
							const origExpr = "(function(){ return _ic.sf ? _ic.sf[_ic.fn] : H.icGetStatic(rt, _ic); })";
							bodyLines.push("{ const _ic = C[" + cid + "]; " + emitStoreRetExpr(ref.descriptor, "H.runReplaceWeaves(_mCtx, C[" + rwid + "], " + origExpr + ", null, H.EMPTY_ARGS, '" + ref.descriptor + "', " + pc + ")") + " " + emitCancelCheck() + " }");
						} else if (isCat2Desc(ref.descriptor)) {
							if (scalarStackMode) {
								const dst0 = "s" + curSp, dst1 = "s" + (curSp + 1);
								curSp += 2; bumpPeak();
								bodyLines.push("{ const _ic = C[" + cid + "]; t0 = _ic.sf ? _ic.sf[_ic.fn] : H.icGetStatic(rt, _ic); " + dst0 + " = 0; " + dst1 + " = t0; }");
							} else {
								bodyLines.push("{ const _ic = C[" + cid + "]; t0 = _ic.sf ? _ic.sf[_ic.fn] : H.icGetStatic(rt, _ic); S[sp++] = 0; S[sp++] = t0; }");
							}
						} else {
							if (scalarStackMode) {
								const dst = "s" + curSp; curSp++; bumpPeak();
								bodyLines.push("{ const _ic = C[" + cid + "]; " + dst + " = _ic.sf ? _ic.sf[_ic.fn] : H.icGetStatic(rt, _ic); }");
							} else {
								bodyLines.push("{ const _ic = C[" + cid + "]; S[sp++] = _ic.sf ? _ic.sf[_ic.fn] : H.icGetStatic(rt, _ic); }");
							}
						}
						break;
					}
					case 0xB3: { // putstatic IC
						const ref = cp[insn.idx];
						const cid = addConst({ t: 3, o: ref.owner, n: ref.name, d: ref.descriptor, sf: null, fn: null, _inList: false });
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (replaceWeaves) {
							const rwid = addConst(replaceWeaves);
							const popVal = isCat2Desc(ref.descriptor) ? "t0 = S[--sp]; sp--;" : "t0 = S[--sp];";
							bodyLines.push("{ const _ic = C[" + cid + "]; " + popVal + " H.runReplaceWeaves(_mCtx, C[" + rwid + "], function(_r, _a){ if (_ic.sf) _ic.sf[_ic.fn] = _a[0]; else H.icPutStatic(rt, _ic, _a[0]); }, null, [t0], 'V', " + pc + "); " + emitCancelCheck() + " }");
						} else if (isCat2Desc(ref.descriptor)) {
							if (scalarStackMode) {
								const vVar = "s" + (curSp - 1); curSp -= 2;
								bodyLines.push("{ const _ic = C[" + cid + "]; if (_ic.sf) { _ic.sf[_ic.fn] = " + vVar + "; } else { H.icPutStatic(rt, _ic, " + vVar + "); } }");
							} else {
								bodyLines.push("{ const _ic = C[" + cid + "]; t0 = S[--sp]; sp--; if (_ic.sf) { _ic.sf[_ic.fn] = t0; } else { H.icPutStatic(rt, _ic, t0); } }");
							}
						} else {
							if (scalarStackMode) {
								const vVar = "s" + (--curSp);
								bodyLines.push("{ const _ic = C[" + cid + "]; if (_ic.sf) { _ic.sf[_ic.fn] = " + vVar + "; } else { H.icPutStatic(rt, _ic, " + vVar + "); } }");
							} else {
								bodyLines.push("{ const _ic = C[" + cid + "]; t0 = S[--sp]; if (_ic.sf) { _ic.sf[_ic.fn] = t0; } else { H.icPutStatic(rt, _ic, t0); } }");
							}
						}
						break;
					}
					case 0xB4: { // getfield IC + fast direct property read & inlined mode=2 trap getter
						const ref = cp[insn.idx];
						const cid = addConst({ t: 4, o: ref.owner, n: ref.name, d: ref.descriptor, def: defaultValueForDesc(ref.descriptor), cls: "", fn: "", mode: 0, get: null, _inList: false });
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (replaceWeaves) {
							const rwid = addConst(replaceWeaves);
							bodyLines.push("{ const _ic = C[" + cid + "]; t1 = S[--sp]; " + emitStoreRetExpr(ref.descriptor, "H.runReplaceWeaves(_mCtx, C[" + rwid + "], function(_r){ return (_r != null && _r.__cls === _ic.cls) ? (_ic.mode === 1 ? ((t2 = _r[_ic.fn]) !== undefined ? t2 : _ic.def) : (_ic.mode === 2 ? _ic.get.call(_r, rt) : H.icGetField(rt, _ic, _r))) : H.icGetField(rt, _ic, _r); }, t1, H.EMPTY_ARGS, '" + ref.descriptor + "', " + pc + ")") + " " + emitCancelCheck() + " }");
						} else if (isCat2Desc(ref.descriptor)) {
							if (scalarStackMode) {
								const oVar = "s" + (--curSp);
								const dst0 = "s" + curSp, dst1 = "s" + (curSp + 1);
								curSp += 2; bumpPeak();
								bodyLines.push("{ const _ic = C[" + cid + "]; t1 = " + oVar + "; t0 = (t1 != null && t1.__cls === _ic.cls) ? (_ic.mode === 1 ? ((t2 = t1[_ic.fn]) !== undefined ? t2 : _ic.def) : (_ic.mode === 2 ? _ic.get.call(t1, rt) : H.icGetField(rt, _ic, t1))) : H.icGetField(rt, _ic, t1); " + dst0 + " = 0; " + dst1 + " = t0; }");
							} else {
								bodyLines.push("{ const _ic = C[" + cid + "]; t1 = S[--sp]; t0 = (t1 != null && t1.__cls === _ic.cls) ? (_ic.mode === 1 ? ((t2 = t1[_ic.fn]) !== undefined ? t2 : _ic.def) : (_ic.mode === 2 ? _ic.get.call(t1, rt) : H.icGetField(rt, _ic, t1))) : H.icGetField(rt, _ic, t1); S[sp++] = 0; S[sp++] = t0; }");
							}
						} else {
							if (scalarStackMode) {
								const oVar = "s" + (--curSp);
								const dst = "s" + curSp; curSp++; bumpPeak();
								bodyLines.push("{ const _ic = C[" + cid + "]; t0 = " + oVar + "; " + dst + " = (t0 != null && t0.__cls === _ic.cls) ? (_ic.mode === 1 ? ((t1 = t0[_ic.fn]) !== undefined ? t1 : _ic.def) : (_ic.mode === 2 ? _ic.get.call(t0, rt) : H.icGetField(rt, _ic, t0))) : H.icGetField(rt, _ic, t0); }");
							} else {
								bodyLines.push("{ const _ic = C[" + cid + "]; t0 = S[--sp]; S[sp++] = (t0 != null && t0.__cls === _ic.cls) ? (_ic.mode === 1 ? ((t1 = t0[_ic.fn]) !== undefined ? t1 : _ic.def) : (_ic.mode === 2 ? _ic.get.call(t0, rt) : H.icGetField(rt, _ic, t0))) : H.icGetField(rt, _ic, t0); }");
							}
						}
						break;
					}
					case 0xB5: { // putfield IC + fast direct property write & inlined mode=2 trap setter
						const ref = cp[insn.idx];
						const cid = addConst({ t: 5, o: ref.owner, n: ref.name, d: ref.descriptor, cls: "", fn: "", mode: 0, set: null, _inList: false });
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (replaceWeaves) {
							const rwid = addConst(replaceWeaves);
							const popPair = isCat2Desc(ref.descriptor) ? "t1 = S[--sp]; sp--; t0 = S[--sp];" : "t1 = S[--sp]; t0 = S[--sp];";
							bodyLines.push("{ const _ic = C[" + cid + "]; " + popPair + " H.runReplaceWeaves(_mCtx, C[" + rwid + "], function(_r, _a){ if (_r != null && _r.__cls === _ic.cls) { if (_ic.mode === 1) _r[_ic.fn] = _a[0]; else if (_ic.mode === 2) _ic.set.call(_r, _a[0], rt); else H.icPutField(rt, _ic, _r, _a[0]); } else H.icPutField(rt, _ic, _r, _a[0]); }, t0, [t1], 'V', " + pc + "); " + emitCancelCheck() + " }");
						} else if (isCat2Desc(ref.descriptor)) {
							if (scalarStackMode) {
								const vVar = "s" + (curSp - 1); curSp -= 2;
								const oVar = "s" + (--curSp);
								bodyLines.push("{ const _ic = C[" + cid + "]; if (" + oVar + " != null && " + oVar + ".__cls === _ic.cls) { if (_ic.mode === 1) " + oVar + "[_ic.fn] = " + vVar + "; else if (_ic.mode === 2) _ic.set.call(" + oVar + ", " + vVar + ", rt); else H.icPutField(rt, _ic, " + oVar + ", " + vVar + "); } else { H.icPutField(rt, _ic, " + oVar + ", " + vVar + "); } }");
							} else {
								bodyLines.push("{ const _ic = C[" + cid + "]; t1 = S[--sp]; sp--; t0 = S[--sp]; if (t0 != null && t0.__cls === _ic.cls) { if (_ic.mode === 1) t0[_ic.fn] = t1; else if (_ic.mode === 2) _ic.set.call(t0, t1, rt); else H.icPutField(rt, _ic, t0, t1); } else { H.icPutField(rt, _ic, t0, t1); } }");
							}
						} else {
							if (scalarStackMode) {
								const vVar = "s" + (--curSp);
								const oVar = "s" + (--curSp);
								bodyLines.push("{ const _ic = C[" + cid + "]; if (" + oVar + " != null && " + oVar + ".__cls === _ic.cls) { if (_ic.mode === 1) " + oVar + "[_ic.fn] = " + vVar + "; else if (_ic.mode === 2) _ic.set.call(" + oVar + ", " + vVar + ", rt); else H.icPutField(rt, _ic, " + oVar + ", " + vVar + "); } else { H.icPutField(rt, _ic, " + oVar + ", " + vVar + "); } }");
							} else {
								bodyLines.push("{ const _ic = C[" + cid + "]; t1 = S[--sp]; t0 = S[--sp]; if (t0 != null && t0.__cls === _ic.cls) { if (_ic.mode === 1) t0[_ic.fn] = t1; else if (_ic.mode === 2) _ic.set.call(t0, t1, rt); else H.icPutField(rt, _ic, t0, t1); } else { H.icPutField(rt, _ic, t0, t1); } }");
							}
						}
						break;
					}

					// Invocations (with 4-entry PIC + zero-alloc positional args up to arity 7 + inlined intrinsics!)
					case 0xB6: // invokevirtual
					case 0xB9: { // invokeinterface
						const ref = cp[insn.idx];
						const pd = parseMethodDescriptor(ref.descriptor);
						const n = pd.params.length;
						const ia = popInvokeArgs(pd.params, true);
						const canonOwner = rt.resolveClassName(ref.owner);
						const icObj = {
							t: 1,
							o: ref.owner,
							n: ref.name,
							d: ref.descriptor,
							k: ref.name + ref.descriptor,
							ck: null,
							cls: "",
							isStr: false,
							fn: null,
							c1: "", f1: null,
							c2: "", f2: null,
							c3: "", f3: null,
							nArgs: n,
							isIface: op === 0xB9,
							_inList: false
						};
						const cid = addConst(icObj);
						if (trackEx) bodyLines.push("epc = " + pc + ";");

						if (replaceWeaves) {
							const rwid = addConst(replaceWeaves);
							const caExpr = n === 0 ? "H.EMPTY_ARGS" : ("[" + ia.args.join(",") + "]");
							let origTail = "";
							for (let k = 0; k < n && n <= 6; k++) origTail += ", _a[" + k + "]";
							const origCall = n <= 6
								? "function(_r, _a){ return H.icVirt" + n + "(rt, _ic, _r" + origTail + "); }"
								: "function(_r, _a){ return H.icVirtN(rt, _ic, _r, _a); }";
							bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, "H.runReplaceWeaves(_mCtx, C[" + rwid + "], " + origCall + ", " + ia.recv + ", " + caExpr + ", '" + pd.ret + "', " + pc + ")") + " " + emitCancelCheck() + " }");
							break;
						}

						const unbox = (!hasInlineWeaves && op === 0xB6) ? matchUnboxIntrinsic(rt, canonOwner, ref.name, ref.descriptor) : null;
						if (unbox) {
							const o = ia.recv;
							const expr = "(" + o + " != null && " + o + ".__cls === '" + unbox.cls + "') ? " + unbox.expr(o) + " : H.icVirt0(rt, C[" + cid + "], " + o + ")";
							if (ia.setup) {
								bodyLines.push("{ " + ia.setup + " " + emitStoreRetExpr(pd.ret, expr) + " }");
							} else {
								bodyLines.push(emitStoreRetExpr(pd.ret, expr));
							}
							break;
						}

						const o = ia.recv;
						let callExpr;
						const guard = "(" + o + " != null && ((" + o + ".__cls === _ic.cls && !" + o + ".__samMethodMap && !" + o + ".__proxyHandler) || (typeof " + o + " === 'string' && _ic.isStr)))";
						if (n <= 6) {
							const argList = n === 0 ? "" : (", " + ia.args.join(", "));
							callExpr = guard + " ? _ic.fn(rt, " + o + argList + ") : H.icVirt" + n + "(rt, _ic, " + o + argList + ")";
							bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, callExpr) + " }");
						} else {
							const caExpr = "[" + ia.args.join(",") + "]";
							callExpr = guard + " ? _ic.fn(rt, " + o + ", _ca) : H.icVirtN(rt, _ic, " + o + ", _ca)";
							bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ca = " + caExpr + "; const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, callExpr) + " }");
						}
						break;
					}
					case 0xB7: { // invokespecial IC
						const ref = cp[insn.idx];
						const pd = parseMethodDescriptor(ref.descriptor);
						const n = pd.params.length;
						const ia = popInvokeArgs(pd.params, true);
						if (trackEx) bodyLines.push("epc = " + pc + ";");

						// Fast-path java/lang/Object.<init>()V no-op constructor
						if (!replaceWeaves && ref.owner === "java/lang/Object" && ref.name === "<init>" && ref.descriptor === "()V") {
							const o = ia.recv;
							if (ia.setup) {
								bodyLines.push("{ " + ia.setup + " if (" + o + " == null) throw rt.makeException('java/lang/NullPointerException', 'Cannot invokeSpecial java/lang/Object.<init>()V on null'); }");
							} else {
								bodyLines.push("if (" + o + " == null) throw rt.makeException('java/lang/NullPointerException', 'Cannot invokeSpecial java/lang/Object.<init>()V on null');");
							}
							break;
						}

						const cid = addConst({
							t: 2,
							o: ref.owner,
							n: ref.name,
							d: ref.descriptor,
							k: ref.name + ref.descriptor,
							fn: null,
							nArgs: n,
							_inList: false
						});
						const o = ia.recv;
						if (replaceWeaves) {
							const rwid = addConst(replaceWeaves);
							const caExpr = n === 0 ? "H.EMPTY_ARGS" : ("[" + ia.args.join(",") + "]");
							let origTail = "";
							for (let k = 0; k < n && n <= 6; k++) origTail += ", _a[" + k + "]";
							const origCall = n <= 6
								? "function(_r, _a){ return H.icSpecial" + n + "(rt, _ic, _r" + origTail + "); }"
								: "function(_r, _a){ return H.icSpecialN(rt, _ic, _r, _a); }";
							if (ref.name === "<init>") {
								bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ic = C[" + cid + "]; const _nr = H.runReplaceWeaves(_mCtx, C[" + rwid + "], function(_r, _a){ (" + origCall + ")(_r, _a); return _r; }, " + o + ", " + caExpr + ", 'L" + ref.owner + ";', " + pc + "); if (_nr !== undefined && _nr !== " + o + " && sp > 0 && S[sp - 1] === " + o + ") S[sp - 1] = _nr; " + emitCancelCheck() + " }");
							} else {
								bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, "H.runReplaceWeaves(_mCtx, C[" + rwid + "], " + origCall + ", " + o + ", " + caExpr + ", '" + pd.ret + "', " + pc + ")") + " " + emitCancelCheck() + " }");
							}
							break;
						}
						if (n <= 6) {
							const argList = n === 0 ? "" : (", " + ia.args.join(", "));
							const callExpr = "(" + o + " != null && _ic.fn) ? _ic.fn(rt, " + o + argList + ") : H.icSpecial" + n + "(rt, _ic, " + o + argList + ")";
							bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, callExpr) + " }");
						} else {
							const caExpr = "[" + ia.args.join(",") + "]";
							const callExpr = "(" + o + " != null && _ic.fn) ? _ic.fn(rt, " + o + ", _ca) : H.icSpecialN(rt, _ic, " + o + ", _ca)";
							bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ca = " + caExpr + "; const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, callExpr) + " }");
						}
						break;
					}
					case 0xB8: { // invokestatic IC + compile-time inlined intrinsics
						const ref = cp[insn.idx];
						const pd = parseMethodDescriptor(ref.descriptor);
						const n = pd.params.length;
						const ia = popInvokeArgs(pd.params, false);
						const canonOwner = rt.resolveClassName(ref.owner);
						const canonName = rt.resolveMemberAlias(canonOwner, ref.name);

						const intrExpr = !hasInlineWeaves ? matchStaticIntrinsic(rt, canonOwner, canonName, ref.descriptor, ia.args) : null;
						if (intrExpr !== null) {
							if (ia.setup) {
								bodyLines.push("{ " + ia.setup + " " + emitStoreRetExpr(pd.ret, intrExpr) + " }");
							} else {
								bodyLines.push(emitStoreRetExpr(pd.ret, intrExpr));
							}
							break;
						}

						const cid = addConst({
							t: 2,
							o: ref.owner,
							n: ref.name,
							d: ref.descriptor,
							k: ref.name + ref.descriptor,
							fn: null,
							nArgs: n,
							_inList: false
						});
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (replaceWeaves) {
							const rwid = addConst(replaceWeaves);
							const caExpr = n === 0 ? "H.EMPTY_ARGS" : ("[" + ia.args.join(",") + "]");
							let origTail = "";
							for (let k = 0; k < n && n <= 7; k++) origTail += ", _a[" + k + "]";
							const origCall = n <= 7
								? "function(_r, _a){ return H.icStatic" + n + "(rt, _ic" + origTail + "); }"
								: "function(_r, _a){ return H.icStaticN(rt, _ic, _a); }";
							bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, "H.runReplaceWeaves(_mCtx, C[" + rwid + "], " + origCall + ", null, " + caExpr + ", '" + pd.ret + "', " + pc + ")") + " " + emitCancelCheck() + " }");
							break;
						}
						if (n <= 7) {
							const argList = n === 0 ? "" : (", " + ia.args.join(", "));
							const callExpr = "_ic.fn ? _ic.fn(rt" + argList + ") : H.icStatic" + n + "(rt, _ic" + argList + ")";
							bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, callExpr) + " }");
						} else {
							const caExpr = "[" + ia.args.join(",") + "]";
							const callExpr = "_ic.fn ? _ic.fn(rt, _ca) : H.icStaticN(rt, _ic, _ca)";
							bodyLines.push("{ " + (ia.setup ? ia.setup + " " : "") + "const _ca = " + caExpr + "; const _ic = C[" + cid + "]; " + emitStoreRetExpr(pd.ret, callExpr) + " }");
						}
						break;
					}
					case 0xBA: { // invokedynamic (inlined 0-arg LambdaMetafactory + simple StringConcatFactory)
						const indy = cp[insn.idx];
						const pd = parseMethodDescriptor(indy.descriptor);
						const ia = popInvokeArgs(pd.params, false);
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						const bsm = cls.bootstrapMethods && cls.bootstrapMethods[indy.bootstrapMethodAttrIndex];
						const bOwner = bsm && bsm.methodRef ? bsm.methodRef.owner : null;
						const bName = bsm && bsm.methodRef ? bsm.methodRef.name : null;

						// Inline simple StringConcatFactory directly into JS string concatenation (zero array alloc)
						if (bOwner === "java/lang/invoke/StringConcatFactory" && (bName === "makeConcat" || bName === "makeConcatWithConstants")) {
							const emitConcatArg = function (expr, desc) {
								if (desc === "Z") return "(" + expr + " ? 'true' : 'false')";
								if (desc === "C") return "(typeof " + expr + " === 'string' ? " + expr + " : String.fromCharCode((" + expr + " | 0) & 65535))";
								if (desc === "I" || desc === "B" || desc === "S") return "String(" + expr + " | 0)";
								if (desc === "J") return "String(" + expr + ")";
								if (desc === "F" || desc === "D") return "H.formatJavaFloat(" + expr + ")";
								if (desc === "Ljava/lang/String;") return "(" + expr + " == null ? 'null' : (typeof " + expr + " === 'string' ? " + expr + " : rt.jvmToString(" + expr + ", 'Ljava/lang/String;')))";
								return "rt.jvmToString(" + expr + ", 'Ljava/lang/Object;')";
							};
							let canInline = true;
							const parts = [];
							if (bName === "makeConcat") {
								for (let ci = 0; ci < pd.params.length; ci++) {
									parts.push(emitConcatArg(ia.args[ci], pd.params[ci]));
								}
							} else {
								const recipe = bsm.args[0] ? String(bsm.args[0].value || "") : "";
								let lit = "";
								let aIdx = 0;
								let cIdx = 1;
								for (let ri = 0; ri < recipe.length; ri++) {
									const ch = recipe.charCodeAt(ri);
									if (ch === 1) {
										if (lit) { parts.push("C[" + addConst(lit) + "]"); lit = ""; }
										if (aIdx >= pd.params.length) { canInline = false; break; }
										parts.push(emitConcatArg(ia.args[aIdx], pd.params[aIdx]));
										aIdx++;
									} else if (ch === 2) {
										const cEntry = bsm.args[cIdx++];
										if (!cEntry) {
											lit += "null";
										} else if (cEntry.tag === 7 || cEntry.tag === 17) {
											canInline = false;
											break;
										} else if (cEntry.tag === 4 || cEntry.tag === 6) {
											lit += formatJavaFloat(cEntry.value);
										} else {
											lit += String(cEntry.value !== undefined ? cEntry.value : "");
										}
									} else {
										lit += recipe[ri];
									}
								}
								if (lit) parts.push("C[" + addConst(lit) + "]");
								if (aIdx !== pd.params.length) canInline = false;
							}
							if (canInline) {
								const concatExpr = parts.length === 0 ? "''" : parts.join(" + ");
								if (ia.setup) {
									bodyLines.push("{ " + ia.setup + " " + emitStoreRetExpr(pd.ret, concatExpr) + " }");
								} else {
									bodyLines.push(emitStoreRetExpr(pd.ret, concatExpr));
								}
								break;
							}
						}

						const siteObj = {
							cls,
							indy,
							parsedDesc: pd,
							cachedTarget: null,
							_concatPlan: null
						};
						const cid = addConst(siteObj);
						if (bOwner === "java/lang/invoke/LambdaMetafactory" && (bName === "metafactory" || bName === "altMetafactory")) {
							if (pd.params.length === 0) {
								bodyLines.push(emitStoreRetExpr(pd.ret, "(C[" + cid + "].cachedTarget || rt._invokeDynamic(C[" + cid + "], H.EMPTY_ARGS))"));
								break;
							}
							if (pd.params.length === 1) {
								const callExpr = "H.icLambda1(rt, C[" + cid + "], " + ia.args[0] + ")";
								bodyLines.push(ia.setup ? ("{ " + ia.setup + " " + emitStoreRetExpr(pd.ret, callExpr) + " }") : emitStoreRetExpr(pd.ret, callExpr));
								break;
							}
							if (pd.params.length === 2) {
								const callExpr = "H.icLambda2(rt, C[" + cid + "], " + ia.args[0] + ", " + ia.args[1] + ")";
								bodyLines.push(ia.setup ? ("{ " + ia.setup + " " + emitStoreRetExpr(pd.ret, callExpr) + " }") : emitStoreRetExpr(pd.ret, callExpr));
								break;
							}
						}
						const arrExpr = pd.params.length === 0 ? "H.EMPTY_ARGS" : ("[" + ia.args.join(",") + "]");
						if (ia.setup) {
							bodyLines.push("{ " + ia.setup + " " + emitStoreRetExpr(pd.ret, "rt._invokeDynamic(C[" + cid + "], " + arrExpr + ")") + " }");
						} else {
							bodyLines.push(emitStoreRetExpr(pd.ret, "rt._invokeDynamic(C[" + cid + "], " + arrExpr + ")"));
						}
						break;
					}

					// Object & array creation, checks, exceptions, monitors
					case 0xBB: { // new IC
						const cRef = cp[insn.idx];
						const cid = addConst({ t: 6, o: cRef.name, alloc: null, _inList: false });
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (replaceWeaves) {
							const rwid = addConst(replaceWeaves);
							bodyLines.push("{ const _ic = C[" + cid + "]; S[sp++] = H.runReplaceWeaves(_mCtx, C[" + rwid + "], function(){ return _ic.alloc ? _ic.alloc() : H.icNew(rt, _ic); }, null, H.EMPTY_ARGS, 'L" + cRef.name + ";', " + pc + "); " + emitCancelCheck() + " }");
						} else if (scalarStackMode) {
							const dst = "s" + curSp; curSp++; bumpPeak();
							bodyLines.push("{ const _ic = C[" + cid + "]; " + dst + " = _ic.alloc ? _ic.alloc() : H.icNew(rt, _ic); }");
						} else {
							bodyLines.push("{ const _ic = C[" + cid + "]; S[sp++] = _ic.alloc ? _ic.alloc() : H.icNew(rt, _ic); }");
						}
						break;
					}
					case 0xBC: // newarray
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const cnt = "s" + (--curSp);
							emitPush1("rt._newPrimitiveArray(" + insn.idx + ", " + cnt + ")");
						} else {
							bodyLines.push("t0 = S[--sp]; S[sp++] = rt._newPrimitiveArray(" + insn.idx + ", t0);");
						}
						break;
					case 0xBD: { // anewarray
						const cRef = cp[insn.idx];
						const cid = addConst(cRef.name);
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const cnt = "s" + (--curSp);
							emitPush1("rt._newObjectArray(C[" + cid + "], " + cnt + ")");
						} else {
							bodyLines.push("t0 = S[--sp]; S[sp++] = rt._newObjectArray(C[" + cid + "], t0);");
						}
						break;
					}
					case 0xBE: // arraylength
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const aVar = "s" + (--curSp);
							const dst = "s" + curSp; curSp++; bumpPeak();
							bodyLines.push("if (" + aVar + " == null) throw rt.makeException('java/lang/NullPointerException', 'arraylength on null'); " + dst + " = " + aVar + ".length | 0;");
						} else {
							bodyLines.push("t0 = S[--sp]; if (t0 == null) throw rt.makeException('java/lang/NullPointerException', 'arraylength on null'); S[sp++] = t0.length | 0;");
						}
						break;
					case 0xBF: // athrow
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const eVar = "s" + (--curSp);
							bodyLines.push("if (" + eVar + " == null) throw rt.makeException('java/lang/NullPointerException', 'athrow null'); throw " + eVar + ";");
							i = insns.length;
						} else {
							bodyLines.push("t0 = S[--sp]; if (t0 == null) throw rt.makeException('java/lang/NullPointerException', 'athrow null'); throw t0;");
						}
						break;
					case 0xC0: { // checkcast with monomorphic IC + string fast path
						const cRef = cp[insn.idx];
						if (cRef.name === "java/lang/Object") {
							break;
						}
						const cid = addConst({ t: 7, tgt: cRef.name, cls: "", ok: 0, isStr: false, _inList: false });
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const topVar = "s" + (curSp - 1);
							bodyLines.push("{ const _ic = C[" + cid + "]; if (" + topVar + " != null && !((typeof " + topVar + " === 'string' && _ic.isStr) || (" + topVar + ".__cls === _ic.cls && _ic.ok === 1 && !" + topVar + ".__interfaces))) H.icCheckCast(rt, _ic, " + topVar + "); }");
						} else {
							bodyLines.push("{ const _ic = C[" + cid + "]; t0 = S[sp - 1]; if (t0 != null && !((typeof t0 === 'string' && _ic.isStr) || (t0.__cls === _ic.cls && _ic.ok === 1 && !t0.__interfaces))) H.icCheckCast(rt, _ic, t0); }");
						}
						break;
					}
					case 0xC1: { // instanceof with monomorphic IC + string fast path
						const cRef = cp[insn.idx];
						if (cRef.name === "java/lang/Object") {
							if (scalarStackMode) {
								const oVar = "s" + (--curSp);
								emitPush1(oVar + " != null ? 1 : 0");
							} else {
								bodyLines.push("t0 = S[--sp]; S[sp++] = t0 != null ? 1 : 0;");
							}
							break;
						}
						const cid = addConst({ t: 8, tgt: cRef.name, cls: "", ok: 0, strOk: 0, _inList: false });
						if (scalarStackMode) {
							const oVar = "s" + (--curSp);
							const dst = "s" + curSp; curSp++; bumpPeak();
							bodyLines.push("{ const _ic = C[" + cid + "]; t0 = " + oVar + "; " + dst + " = t0 == null ? 0 : (typeof t0 === 'string' ? (_ic.strOk !== 0 ? (_ic.strOk > 0 ? 1 : 0) : H.icInstanceOf(rt, _ic, t0)) : (t0.__cls === _ic.cls && _ic.ok !== 0 && !t0.__interfaces ? (_ic.ok > 0 ? 1 : 0) : H.icInstanceOf(rt, _ic, t0))); }");
						} else {
							bodyLines.push("{ const _ic = C[" + cid + "]; t0 = S[--sp]; S[sp++] = t0 == null ? 0 : (typeof t0 === 'string' ? (_ic.strOk !== 0 ? (_ic.strOk > 0 ? 1 : 0) : H.icInstanceOf(rt, _ic, t0)) : (t0.__cls === _ic.cls && _ic.ok !== 0 && !t0.__interfaces ? (_ic.ok > 0 ? 1 : 0) : H.icInstanceOf(rt, _ic, t0))); }");
						}
						break;
					}
					case 0xC2: // monitorenter
					case 0xC3: // monitorexit
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const mVar = "s" + (--curSp);
							bodyLines.push("if (" + mVar + " == null) throw rt.makeException('java/lang/NullPointerException', 'monitor on null');");
						} else {
							bodyLines.push("t0 = S[--sp]; if (t0 == null) throw rt.makeException('java/lang/NullPointerException', 'monitor on null');");
						}
						break;
					case 0xC4: { // wide
						const sub = insn.subOp;
						if (sub === 0x15 || sub === 0x17 || sub === 0x19) {
							emitPush1(loc(insn.idx));
						} else if (sub === 0x16 || sub === 0x18) {
							emitPush2(loc(insn.idx));
						} else if (sub === 0x36 || sub === 0x38 || sub === 0x3A) {
							if (scalarStackMode) bodyLines.push(loc(insn.idx) + " = s" + (--curSp) + ";");
							else bodyLines.push(loc(insn.idx) + " = S[--sp];");
						} else if (sub === 0x37 || sub === 0x39) {
							if (scalarStackMode) { const vVar = "s" + (curSp - 1); curSp -= 2; bodyLines.push(loc(insn.idx) + " = " + vVar + ";"); }
							else bodyLines.push(loc(insn.idx) + " = S[--sp]; sp--;");
						} else if (sub === 0x84) {
							bodyLines.push(loc(insn.idx) + " = (" + loc(insn.idx) + " + (" + insn.delta + ")) | 0;");
						} else if (sub === 0xA9) {
							hasBackwardEdge = true;
							bodyLines.push("if (++steps > " + STEP_LIMIT + ") throw H.stepLimitError(); pc = " + loc(insn.idx) + "; continue;");
						}
						break;
					}
					case 0xC5: { // multianewarray
						const cRef = cp[insn.idx];
						const cid = addConst(cRef.name);
						const d = insn.dims;
						if (trackEx) bodyLines.push("epc = " + pc + ";");
						if (scalarStackMode) {
							const dVars = new Array(d);
							for (let k = d - 1; k >= 0; k--) dVars[k] = "s" + (--curSp);
							emitPush1("rt.createMultiArray(C[" + cid + "], [" + dVars.join(",") + "], 0)");
						} else {
							const dParts = ["{ const _dims = new Array(" + d + ");"];
							for (let k = d - 1; k >= 0; k--) {
								dParts.push("_dims[" + k + "] = S[--sp];");
							}
							dParts.push("S[sp++] = rt.createMultiArray(C[" + cid + "], _dims, 0); }");
							bodyLines.push(dParts.join(" "));
						}
						break;
					}
					case 0xC6: bodyLines.push("if (S[--sp] == null) { " + emitJump(pc, insn.target) + " }"); break;
					case 0xC7: bodyLines.push("if (S[--sp] != null) { " + emitJump(pc, insn.target) + " }"); break;
					default:
						throw new Error("Unsupported JVM opcode 0x" + op.toString(16) + " at pc=" + pc + " in " + cls.name + "." + method.name);
				}

				if (postWeaves) {
					const postId = addConst(postWeaves);
					const localInfo = getLocalAccessInfo(op, insn);
					const storeSlot = (localInfo && !localInfo.load) ? localInfo.slot : -1;
					const pushesVal = (op >= 0x01 && op <= 0x35)
						|| (op >= 0x60 && op <= 0x83)
						|| (op >= 0x85 && op <= 0x98)
						|| op === 0xB2 || op === 0xB4
						|| op === 0xBB || op === 0xBC || op === 0xBD || op === 0xBE || op === 0xC1 || op === 0xC5
						|| ((op >= 0xB6 && op <= 0xBA) && cp[insn.idx] && parseMethodDescriptor(cp[insn.idx].descriptor).ret !== "V");
					if (pushesVal) {
						bodyLines.push("if (sp > 0) S[sp - 1] = H.runPostWeaves(_mCtx, C[" + postId + "], " + pc + ", S[sp - 1], " + storeSlot + "); else H.runPostWeaves(_mCtx, C[" + postId + "], " + pc + ", undefined, " + storeSlot + "); " + emitCancelCheck());
					} else {
						bodyLines.push("H.runPostWeaves(_mCtx, C[" + postId + "], " + pc + ", undefined, " + storeSlot + "); " + emitCancelCheck());
					}
				}
			}

			if (scalarStackMode && (curSp < 0 || peakSp > 32)) {
				return null;
			}

			// Assemble final prologue + body + epilogue
			const out = [];
			const hoistCount = Math.min(C.length, 48);
			let hoistHeader = "";
			if (hoistCount > 0) {
				const cDecls = new Array(hoistCount);
				for (let ci = 0; ci < hoistCount; ci++) cDecls[ci] = "_c" + ci + " = C[" + ci + "]";
				hoistHeader = "const " + cDecls.join(", ") + ";\n";
			}
			const cRefRe = hoistCount > 0 ? /C\[(\d+)\]/g : null;
			function replaceHoistedC(line) {
				if (!cRefRe) return line;
				return line.replace(cRefRe, function (m, idxStr) {
					const idx = Number(idxStr);
					return idx < hoistCount ? ("_c" + idx) : m;
				});
			}

			if (scalarStackMode) {
				emitLocalDecls(out);
				if (peakSp > 0) {
					const sDecls = new Array(peakSp);
					for (let s = 0; s < peakSp; s++) sDecls[s] = "s" + s;
					out.push("let " + sDecls.join(", ") + ", t0, t1, t2;");
				} else {
					out.push("let t0, t1, t2;");
				}
				emitParamBindings(out);
				for (let k = 0; k < bodyLines.length; k++) out.push(replaceHoistedC(bodyLines[k]));
				out.push("return undefined;");
			} else {
				if (usePooledStack) {
					out.push("const _sd = H.sd;");
					out.push("const S = _sd < " + STACK_POOL_DEPTH + " ? H.SP[_sd] : new Array(" + maxStack + ");");
					out.push("if (_sd < " + STACK_POOL_DEPTH + ") H.sd = _sd + 1;");
				} else {
					if (hasExTable) out.push("const _sd = H.sd;");
					out.push("const S = new Array(" + maxStack + ");");
				}
				emitLocalDecls(out);
				const hasBackwardHandler = hasExTable && exTable.some(function (he) { return he.handlerPc < he.endPc; });
				const needSteps = hasBackwardEdge || hasBackwardHandler;
				out.push("let sp = 0, pc = 0" + (needSteps ? ", steps = 0" : "") + ", t0, t1, t2, t3;");
				if (hasExTable) {
					out.push("let epc = -1;");
					out.push("const EX = " + (exTableId < hoistCount ? ("_c" + exTableId) : ("C[" + exTableId + "]")) + ";");
				}
				emitParamBindings(out);
				if (hasInlineWeaves) {
					const metaRef = mCtxMetaCid < hoistCount ? ("_c" + mCtxMetaCid) : ("C[" + mCtxMetaCid + "]");
					out.push("const _mCtx = { rt, self: " + (isStatic ? "null" : "L[0]") + ", locals: L, meta: " + metaRef + ", shares: null, cancelled: false, returnValue: undefined };");
				}
				out.push("while (true) {");
				if (hasExTable) {
					out.push("try {");
				}
				out.push("switch (pc) {");
				for (let k = 0; k < bodyLines.length; k++) out.push(replaceHoistedC(bodyLines[k]));
				out.push(usePooledStack ? "default: H.sd = _sd; return undefined;" : "default: return undefined;");
				out.push("}");
				out.push(usePooledStack ? "H.sd = _sd; return undefined;" : "return undefined;");
				if (hasExTable) {
					out.push("} catch (_ex) {");
					out.push("if (_ex && _ex.__jvmStepLimit) { H.sd = _sd; throw _ex; }");
					out.push("const _jex = rt.wrapException(_ex);");
					out.push("let _handled = false;");
					out.push("for (let _ei = 0; _ei < EX.length; _ei++) {");
					out.push("const _he = EX[_ei];");
					out.push("if (epc >= _he.startPc && epc < _he.endPc && (_he.catchType === null || rt.isInstanceOf(_jex, _he.catchType))) {");
					if (hasBackwardHandler) {
						out.push("if (_he.handlerPc <= epc && ++steps > " + STEP_LIMIT + ") { H.sd = _sd; throw H.stepLimitError(); }");
					}
					out.push("sp = 0; S[sp++] = _jex; pc = _he.handlerPc; _handled = true; break;");
					out.push("}");
					out.push("}");
					if (usePooledStack) {
						out.push("if (_handled) { if (_sd < " + STACK_POOL_DEPTH + ") H.sd = _sd + 1; continue; }");
					} else {
						out.push("if (_handled) { H.sd = _sd; continue; }");
					}
					out.push("H.sd = _sd; throw _ex;");
					out.push("}");
				}
				out.push("}");
			}
			return { C, hoistHeader, body: out.join("\n") };
		}

		let compiled = null;
		if (isStraightLine && maxStack <= 32) {
			compiled = emitBody(true);
		}
		if (!compiled) {
			compiled = emitBody(false);
		}

		const C = compiled.C;
		const hoistHeader = compiled.hoistHeader;
		const body = compiled.body;
		let boundFn;
		if (useDirectArgs) {
			const directFactory = new Function("H", "C", hoistHeader + "return function compiledDirect(rt, a0, a1, a2, a3, a4, a5, a6) {\n" + body + "\n};");
			const directFn = directFactory(COMPILED_HELPERS, C);
			boundFn = makeCompiledDirectWrapper(rt, directFn, totalArgs);
		} else {
			const arrayFactory = new Function("H", "C", hoistHeader + "return function compiledArgs(rt, args) {\n" + body + "\n};");
			const arrayFn = arrayFactory(COMPILED_HELPERS, C);
			boundFn = makeCompiledArrayWrapper(rt, arrayFn);
		}
		if (weavePlan && weavePlan.wholeMethodWeaves.length > 0) {
			let wrapped = boundFn;
			for (let wi = 0; wi < weavePlan.wholeMethodWeaves.length; wi++) {
				const w = weavePlan.wholeMethodWeaves[wi];
				if (w.kind === "Overwrite" || w.kind === "WrapMethod") {
					wrapped = makeWholeMethodWeaveWrapper(rt, w.kind, w.run, wrapped);
				}
			}
			wrapped.__direct = null;
			boundFn = wrapped;
		}
		boundFn.__isCompiled = true;
		boundFn.__clsName = cls.name;
		boundFn.__methodName = method.name;
		boundFn.__descriptor = method.descriptor;
		rt.compiledMethodCount++;
		return boundFn;
	}

	function checkArrayAccess(rt, arr, idx) {
		if (arr == null) {
			throw rt.makeException("java/lang/NullPointerException", "Array access on null");
		}
		const i = idx | 0;
		if (i < 0 || i >= arr.length) {
			throw rt.makeException("java/lang/ArrayIndexOutOfBoundsException", "Index " + i + " out of bounds for length " + arr.length);
		}
		return i;
	}

	function resolveIcStatic(rt, ic) {
		const cls = rt.loadClass(ic.o);
		const rName = rt.resolveMemberAlias(ic.o, ic.n);
		const found = rt._lookupMethodHierarchy(cls, rName, ic.d, false, rName === ic.n ? ic.k : null)
			|| (rName !== ic.n ? rt._lookupMethodHierarchy(cls, ic.n, ic.d, false, ic.k) : null);
		if (found) {
			const invoker = makeStaticInvoker(found, ic.nArgs, isBoolRetDesc(ic.d));
			if (cls.initState === 2) {
				ic.fn = invoker;
				trackIC(rt, ic);
			}
			return invoker;
		}
		if (cls.isStub || cls.isNative) {
			return null;
		}
		throw rt.makeException("java/lang/NoSuchMethodError", cls.name + "." + rName + ic.d);
	}

	function resolveIcSpecial(rt, ic, obj) {
		if (obj == null) {
			throw rt.makeException("java/lang/NullPointerException", "Cannot invokeSpecial " + ic.o + "." + ic.n + ic.d + " on null");
		}
		const cls = rt._resolveClassNoInit(ic.o);
		const rName = rt.resolveMemberAlias(ic.o, ic.n);
		let found;
		if (rName === "<init>") {
			found = rt._getCompiledOrNativeMethod(cls, "<init>", ic.d, null, ic.n === "<init>" ? ic.k : null);
		} else {
			found = rt._lookupMethodHierarchy(cls, rName, ic.d, true, rName === ic.n ? ic.k : null)
				|| (rName !== ic.n ? rt._lookupMethodHierarchy(cls, ic.n, ic.d, true, ic.k) : null);
		}
		if (found) {
			const invoker = makeInstanceInvoker(found, ic.nArgs, isBoolRetDesc(ic.d));
			ic.fn = invoker;
			trackIC(rt, ic);
			return invoker;
		}
		if (rName === "<init>" && cls.isNative) {
			const invoker = cls.ctor ? makeNativeCtorInvoker(cls.ctor, ic.nArgs) : NOOP_INVOKER;
			ic.fn = invoker;
			trackIC(rt, ic);
			return invoker;
		}
		if (cls.isStub || cls.isNative || rt._hasStubAncestor(cls)) {
			return null;
		}
		throw rt.makeException("java/lang/NoSuchMethodError", cls.name + "." + rName + ic.d);
	}

	const _virtRes = { kind: 0, invoker: null, jsFn: null, clsName: "", rName: "" };

	function resolveIcVirt(rt, ic, obj) {
		if (obj == null) {
			throw rt.makeException(
				"java/lang/NullPointerException",
				ic.isIface ? ("Cannot invokeInterface " + ic.o + "." + ic.n + ic.d + " on null") : ("Cannot invoke " + ic.n + ic.d + " on null")
			);
		}
		const clsName = rt._getClassName(obj);
		const cls = rt._resolveClassNoInit(clsName);
		const rName = ic.o ? rt.resolveMemberAlias(ic.o, ic.n) : rt.resolveMemberAlias(clsName, ic.n);
		let found = rt._lookupMethodHierarchy(cls, rName, ic.d, true, rName === ic.n ? ic.k : null)
			|| (rName !== ic.n ? rt._lookupMethodHierarchy(cls, ic.n, ic.d, true, ic.k) : null);
		if (!found && ic.isIface) {
			found = rt._lookupMethodHierarchy(rt._resolveClassNoInit(ic.o), rName, ic.d, true, rName === ic.n ? ic.k : null);
		}
		if (found) {
			const invoker = makeInstanceInvoker(found, ic.nArgs, isBoolRetDesc(ic.d));
			if (typeof obj === "string") {
				if (ic.cls !== "java/lang/String") {
					if (ic.c1 === "java/lang/String") {
						ic.c1 = ic.cls; ic.f1 = ic.fn;
					} else if (ic.c2 === "java/lang/String") {
						ic.c2 = ic.c1; ic.f2 = ic.f1;
						ic.c1 = ic.cls; ic.f1 = ic.fn;
					} else {
						ic.c3 = ic.c2; ic.f3 = ic.f2;
						ic.c2 = ic.c1; ic.f2 = ic.f1;
						ic.c1 = ic.cls; ic.f1 = ic.fn;
					}
					ic.cls = "java/lang/String";
					ic.fn = invoker;
				} else {
					ic.fn = invoker;
				}
				ic.isStr = true;
				trackIC(rt, ic);
			} else if (typeof obj.__cls === "string" && obj.__cls.length > 0 && !obj.__samMethodMap && !obj.__proxyHandler) {
				const oc = obj.__cls;
				if (ic.cls !== oc) {
					if (ic.c1 === oc) {
						ic.c1 = ic.cls; ic.f1 = ic.fn;
					} else if (ic.c2 === oc) {
						ic.c2 = ic.c1; ic.f2 = ic.f1;
						ic.c1 = ic.cls; ic.f1 = ic.fn;
					} else {
						ic.c3 = ic.c2; ic.f3 = ic.f2;
						ic.c2 = ic.c1; ic.f2 = ic.f1;
						ic.c1 = ic.cls; ic.f1 = ic.fn;
					}
					ic.cls = oc;
					ic.fn = invoker;
				} else {
					ic.fn = invoker;
				}
				ic.isStr = cls.name === "java/lang/String";
				trackIC(rt, ic);
			}
			_virtRes.kind = 1;
			_virtRes.invoker = invoker;
			return _virtRes;
		}
		if (typeof obj === "object" && typeof obj[rName] === "function") {
			_virtRes.kind = 2;
			_virtRes.jsFn = obj[rName];
			return _virtRes;
		}
		if (cls.isStub || cls.isNative || rt._hasStubAncestor(cls) || (ic.o && rt._resolveClassNoInit(ic.o).isStub)) {
			_virtRes.kind = 3;
			_virtRes.clsName = cls.name;
			_virtRes.rName = rName;
			return _virtRes;
		}
		throw rt.makeException(
			ic.isIface ? "java/lang/AbstractMethodError" : "java/lang/NoSuchMethodError",
			(ic.isIface ? ic.o : cls.name) + "." + rName + ic.d
		);
	}

	function lookupPicFn(ic, obj) {
		const oc = typeof obj === "string" ? "java/lang/String" : obj.__cls;
		if (!oc) return null;
		if (oc === ic.c1) return ic.f1;
		if (oc === ic.c2) return ic.f2;
		if (oc === ic.c3) return ic.f3;
		return null;
	}

	function lookupLambdaFn(rt, ic, obj) {
		const map = obj.__samMethodMap;
		let fn = map[ic.k];
		if (fn) return fn === true ? obj.__jsCallable : fn;
		if (ic.ck === null) {
			const cd = rt.canonicalizeDescriptor(ic.d);
			ic.ck = cd === ic.d ? "" : (ic.n + cd);
		}
		if (ic.ck) {
			fn = map[ic.ck];
			if (fn) return fn === true ? obj.__jsCallable : fn;
		}
		fn = map[ic.n];
		return fn ? (fn === true ? obj.__jsCallable : fn) : null;
	}

	function isNonProxyObjectMethod(name) {
		return name === "getClass" || name === "notify" || name === "notifyAll" || name === "wait";
	}

	const COMPILED_HELPERS = {
		EMPTY_ARGS,
		SP: STACK_POOL,
		sd: 0,
		f2i,
		f2l,
		formatJavaFloat,
		stepLimitError() {
			const e = new Error("JVM step limit exceeded");
			e.__jvmStepLimit = true;
			return e;
		},
		wrapDeg(deg) {
			let d = deg % 360.0;
			if (d >= 180.0) d -= 360.0;
			if (d < -180.0) d += 360.0;
			return d;
		},
		boxInt(v) {
			const i = v | 0;
			return (i >= -128 && i <= 127) ? INT_BOX_CACHE[i + 128] : { __cls: "java/lang/Integer", _numValue: i, value: i };
		},
		boxByte(v) {
			const b = (v << 24) >> 24;
			const idx = b + 128;
			return BYTE_BOX_CACHE[idx] || (BYTE_BOX_CACHE[idx] = { __cls: "java/lang/Byte", _numValue: b, value: b });
		},
		boxShort(v) {
			const s = (v << 16) >> 16;
			if (s >= -128 && s <= 127) {
				const idx = s + 128;
				return SHORT_BOX_CACHE[idx] || (SHORT_BOX_CACHE[idx] = { __cls: "java/lang/Short", _numValue: s, value: s });
			}
			return { __cls: "java/lang/Short", _numValue: s, value: s };
		},
		boxLong(v) {
			const l = typeof v === "bigint" ? BigInt.asIntN(64, v) : BigInt.asIntN(64, BigInt(Math.trunc(v || 0)));
			if (l >= -128n && l <= 127n) {
				const idx = Number(l) + 128;
				return LONG_BOX_CACHE[idx] || (LONG_BOX_CACHE[idx] = { __cls: "java/lang/Long", _numValue: l, value: l });
			}
			return { __cls: "java/lang/Long", _numValue: l, value: l };
		},
		boxChar(v) {
			const c = v & 0xFFFF;
			if (c <= 127) {
				return CHAR_BOX_CACHE[c] || (CHAR_BOX_CACHE[c] = { __cls: "java/lang/Character", _charValue: c, value: c });
			}
			return { __cls: "java/lang/Character", _charValue: c, value: c };
		},
		boxFloat(v) {
			const f = Math.fround(v);
			return { __cls: "java/lang/Float", _numValue: f, value: f };
		},
		boxDouble(v) {
			const d = Number(v);
			return { __cls: "java/lang/Double", _numValue: d, value: d };
		},
		runPreWeaves(mCtx, weaves, pc, retVal) {
			for (let i = 0; i < weaves.length; i++) {
				weaves[i].run(mCtx, retVal, pc);
				if (mCtx.cancelled) return;
			}
		},
		runReplaceWeaves(mCtx, weaves, origFn, recv, callArgs, retDesc, pc) {
			let curRecv = recv;
			let curArgs = callArgs;
			let curOp = origFn;
			for (let i = 0; i < weaves.length; i++) {
				const w = weaves[i];
				if (w.kind === "ModifyReceiver") {
					curRecv = w.run(mCtx, curRecv, curArgs, pc);
					if (mCtx.cancelled) return defaultValueForDesc(retDesc);
				} else if (w.kind === "ModifyArg" || w.kind === "ModifyArgs") {
					curArgs = w.run(mCtx, curRecv, curArgs, pc);
					if (mCtx.cancelled) return defaultValueForDesc(retDesc);
				} else if (w.kind === "WrapWithCondition") {
					const prevOp = curOp;
					curOp = function (r, a) {
						const ok = w.run(mCtx, r, a, pc);
						if (mCtx.cancelled || !ok) return defaultValueForDesc(retDesc);
						return prevOp(r, a);
					};
				} else if (w.kind === "WrapOperation") {
					const prevOp = curOp;
					curOp = function (r, a) {
						return w.run(mCtx, r, a, prevOp, pc);
					};
				} else if (w.kind === "Redirect") {
					curOp = function (r, a) {
						return w.run(mCtx, r, a, pc);
					};
				}
			}
			return curOp(curRecv, curArgs);
		},
		runPostWeaves(mCtx, weaves, pc, stackVal, storeSlot) {
			let val = stackVal;
			for (let i = 0; i < weaves.length; i++) {
				const w = weaves[i];
				if (w.kind === "ModifyExpressionValue" || w.kind === "ModifyConstant") {
					val = w.run(mCtx, val, pc);
				} else if (w.kind === "ModifyVariable") {
					w.run(mCtx, storeSlot, pc);
				} else {
					w.run(mCtx, val, pc);
				}
				if (mCtx.cancelled) return val;
			}
			return val;
		},
		runReturnWeaves(mCtx, weaves, retVal) {
			let val = retVal;
			for (let i = 0; i < weaves.length; i++) {
				val = weaves[i].run(mCtx, val);
			}
			return val;
		},
		icStatic0(rt, ic) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, EMPTY_ARGS);
		},
		icStatic1(rt, ic, a0) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt, a0) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0]);
		},
		icStatic2(rt, ic, a0, a1) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt, a0, a1) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1]);
		},
		icStatic3(rt, ic, a0, a1, a2) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt, a0, a1, a2) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2]);
		},
		icStatic4(rt, ic, a0, a1, a2, a3) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt, a0, a1, a2, a3) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2, a3]);
		},
		icStatic5(rt, ic, a0, a1, a2, a3, a4) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt, a0, a1, a2, a3, a4) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2, a3, a4]);
		},
		icStatic6(rt, ic, a0, a1, a2, a3, a4, a5) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt, a0, a1, a2, a3, a4, a5) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2, a3, a4, a5]);
		},
		icStatic7(rt, ic, a0, a1, a2, a3, a4, a5, a6) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt, a0, a1, a2, a3, a4, a5, a6) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2, a3, a4, a5, a6]);
		},
		icStaticN(rt, ic, arr) {
			const inv = resolveIcStatic(rt, ic);
			return inv ? inv(rt, arr) : rt._stubReturn(null, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, arr);
		},
		icSpecial0(rt, ic, obj) {
			const inv = resolveIcSpecial(rt, ic, obj);
			return inv ? inv(rt, obj) : rt._stubReturn(obj, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, EMPTY_ARGS);
		},
		icSpecial1(rt, ic, obj, a0) {
			const inv = resolveIcSpecial(rt, ic, obj);
			return inv ? inv(rt, obj, a0) : rt._stubReturn(obj, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0]);
		},
		icSpecial2(rt, ic, obj, a0, a1) {
			const inv = resolveIcSpecial(rt, ic, obj);
			return inv ? inv(rt, obj, a0, a1) : rt._stubReturn(obj, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1]);
		},
		icSpecial3(rt, ic, obj, a0, a1, a2) {
			const inv = resolveIcSpecial(rt, ic, obj);
			return inv ? inv(rt, obj, a0, a1, a2) : rt._stubReturn(obj, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2]);
		},
		icSpecial4(rt, ic, obj, a0, a1, a2, a3) {
			const inv = resolveIcSpecial(rt, ic, obj);
			return inv ? inv(rt, obj, a0, a1, a2, a3) : rt._stubReturn(obj, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2, a3]);
		},
		icSpecial5(rt, ic, obj, a0, a1, a2, a3, a4) {
			const inv = resolveIcSpecial(rt, ic, obj);
			return inv ? inv(rt, obj, a0, a1, a2, a3, a4) : rt._stubReturn(obj, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2, a3, a4]);
		},
		icSpecial6(rt, ic, obj, a0, a1, a2, a3, a4, a5) {
			const inv = resolveIcSpecial(rt, ic, obj);
			return inv ? inv(rt, obj, a0, a1, a2, a3, a4, a5) : rt._stubReturn(obj, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, [a0, a1, a2, a3, a4, a5]);
		},
		icSpecialN(rt, ic, obj, arr) {
			const inv = resolveIcSpecial(rt, ic, obj);
			return inv ? inv(rt, obj, arr) : rt._stubReturn(obj, rt.resolveClassName(ic.o), rt.resolveMemberAlias(ic.o, ic.n), ic.d, arr);
		},
		icVirt0(rt, ic, obj) {
			if (obj != null) {
				if (obj.__proxyHandler && !isNonProxyObjectMethod(ic.n)) {
					return rt._invokeReflectProxy(obj, ic.o, ic.n, ic.d, EMPTY_ARGS);
				}
				if (obj.__samMethodMap) {
					const lfn = lookupLambdaFn(rt, ic, obj);
					if (lfn) return lfn.call(obj);
				} else {
					const pfn = lookupPicFn(ic, obj);
					if (pfn) return pfn(rt, obj);
				}
			}
			const r = resolveIcVirt(rt, ic, obj);
			if (r.kind === 1) return r.invoker(rt, obj);
			if (r.kind === 2) { const rv = r.jsFn.call(obj); return isBoolRetDesc(ic.d) ? (rv ? 1 : 0) : rv; }
			return rt._stubReturn(obj, r.clsName, r.rName, ic.d, EMPTY_ARGS);
		},
		icVirt1(rt, ic, obj, a0) {
			if (obj != null) {
				if (obj.__proxyHandler && !isNonProxyObjectMethod(ic.n)) {
					return rt._invokeReflectProxy(obj, ic.o, ic.n, ic.d, [a0]);
				}
				if (obj.__samMethodMap) {
					const lfn = lookupLambdaFn(rt, ic, obj);
					if (lfn) return lfn.call(obj, a0);
				} else {
					const pfn = lookupPicFn(ic, obj);
					if (pfn) return pfn(rt, obj, a0);
				}
			}
			const r = resolveIcVirt(rt, ic, obj);
			if (r.kind === 1) return r.invoker(rt, obj, a0);
			if (r.kind === 2) { const rv = r.jsFn.call(obj, a0); return isBoolRetDesc(ic.d) ? (rv ? 1 : 0) : rv; }
			return rt._stubReturn(obj, r.clsName, r.rName, ic.d, [a0]);
		},
		icVirt2(rt, ic, obj, a0, a1) {
			if (obj != null) {
				if (obj.__proxyHandler && !isNonProxyObjectMethod(ic.n)) {
					return rt._invokeReflectProxy(obj, ic.o, ic.n, ic.d, [a0, a1]);
				}
				if (obj.__samMethodMap) {
					const lfn = lookupLambdaFn(rt, ic, obj);
					if (lfn) return lfn.call(obj, a0, a1);
				} else {
					const pfn = lookupPicFn(ic, obj);
					if (pfn) return pfn(rt, obj, a0, a1);
				}
			}
			const r = resolveIcVirt(rt, ic, obj);
			if (r.kind === 1) return r.invoker(rt, obj, a0, a1);
			if (r.kind === 2) { const rv = r.jsFn.call(obj, a0, a1); return isBoolRetDesc(ic.d) ? (rv ? 1 : 0) : rv; }
			return rt._stubReturn(obj, r.clsName, r.rName, ic.d, [a0, a1]);
		},
		icVirt3(rt, ic, obj, a0, a1, a2) {
			if (obj != null) {
				if (obj.__proxyHandler && !isNonProxyObjectMethod(ic.n)) {
					return rt._invokeReflectProxy(obj, ic.o, ic.n, ic.d, [a0, a1, a2]);
				}
				if (obj.__samMethodMap) {
					const lfn = lookupLambdaFn(rt, ic, obj);
					if (lfn) return lfn.call(obj, a0, a1, a2);
				} else {
					const pfn = lookupPicFn(ic, obj);
					if (pfn) return pfn(rt, obj, a0, a1, a2);
				}
			}
			const r = resolveIcVirt(rt, ic, obj);
			if (r.kind === 1) return r.invoker(rt, obj, a0, a1, a2);
			if (r.kind === 2) { const rv = r.jsFn.call(obj, a0, a1, a2); return isBoolRetDesc(ic.d) ? (rv ? 1 : 0) : rv; }
			return rt._stubReturn(obj, r.clsName, r.rName, ic.d, [a0, a1, a2]);
		},
		icVirt4(rt, ic, obj, a0, a1, a2, a3) {
			if (obj != null) {
				if (obj.__proxyHandler && !isNonProxyObjectMethod(ic.n)) {
					return rt._invokeReflectProxy(obj, ic.o, ic.n, ic.d, [a0, a1, a2, a3]);
				}
				if (obj.__samMethodMap) {
					const lfn = lookupLambdaFn(rt, ic, obj);
					if (lfn) return lfn.call(obj, a0, a1, a2, a3);
				} else {
					const pfn = lookupPicFn(ic, obj);
					if (pfn) return pfn(rt, obj, a0, a1, a2, a3);
				}
			}
			const r = resolveIcVirt(rt, ic, obj);
			if (r.kind === 1) return r.invoker(rt, obj, a0, a1, a2, a3);
			if (r.kind === 2) { const rv = r.jsFn.call(obj, a0, a1, a2, a3); return isBoolRetDesc(ic.d) ? (rv ? 1 : 0) : rv; }
			return rt._stubReturn(obj, r.clsName, r.rName, ic.d, [a0, a1, a2, a3]);
		},
		icVirt5(rt, ic, obj, a0, a1, a2, a3, a4) {
			if (obj != null) {
				if (obj.__proxyHandler && !isNonProxyObjectMethod(ic.n)) {
					return rt._invokeReflectProxy(obj, ic.o, ic.n, ic.d, [a0, a1, a2, a3, a4]);
				}
				if (obj.__samMethodMap) {
					const lfn = lookupLambdaFn(rt, ic, obj);
					if (lfn) return lfn.call(obj, a0, a1, a2, a3, a4);
				} else {
					const pfn = lookupPicFn(ic, obj);
					if (pfn) return pfn(rt, obj, a0, a1, a2, a3, a4);
				}
			}
			const r = resolveIcVirt(rt, ic, obj);
			if (r.kind === 1) return r.invoker(rt, obj, a0, a1, a2, a3, a4);
			if (r.kind === 2) { const rv = r.jsFn.call(obj, a0, a1, a2, a3, a4); return isBoolRetDesc(ic.d) ? (rv ? 1 : 0) : rv; }
			return rt._stubReturn(obj, r.clsName, r.rName, ic.d, [a0, a1, a2, a3, a4]);
		},
		icVirt6(rt, ic, obj, a0, a1, a2, a3, a4, a5) {
			if (obj != null) {
				if (obj.__proxyHandler && !isNonProxyObjectMethod(ic.n)) {
					return rt._invokeReflectProxy(obj, ic.o, ic.n, ic.d, [a0, a1, a2, a3, a4, a5]);
				}
				if (obj.__samMethodMap) {
					const lfn = lookupLambdaFn(rt, ic, obj);
					if (lfn) return lfn.call(obj, a0, a1, a2, a3, a4, a5);
				} else {
					const pfn = lookupPicFn(ic, obj);
					if (pfn) return pfn(rt, obj, a0, a1, a2, a3, a4, a5);
				}
			}
			const r = resolveIcVirt(rt, ic, obj);
			if (r.kind === 1) return r.invoker(rt, obj, a0, a1, a2, a3, a4, a5);
			if (r.kind === 2) { const rv = r.jsFn.call(obj, a0, a1, a2, a3, a4, a5); return isBoolRetDesc(ic.d) ? (rv ? 1 : 0) : rv; }
			return rt._stubReturn(obj, r.clsName, r.rName, ic.d, [a0, a1, a2, a3, a4, a5]);
		},
		icVirtN(rt, ic, obj, arr) {
			if (obj != null) {
				if (obj.__proxyHandler && !isNonProxyObjectMethod(ic.n)) {
					return rt._invokeReflectProxy(obj, ic.o, ic.n, ic.d, arr);
				}
				if (obj.__samMethodMap) {
					const lfn = lookupLambdaFn(rt, ic, obj);
					if (lfn) return lfn.apply(obj, arr);
				} else {
					const pfn = lookupPicFn(ic, obj);
					if (pfn) return pfn(rt, obj, arr);
				}
			}
			const r = resolveIcVirt(rt, ic, obj);
			if (r.kind === 1) return r.invoker(rt, obj, arr);
			if (r.kind === 2) { const rv = r.jsFn.apply(obj, arr); return isBoolRetDesc(ic.d) ? (rv ? 1 : 0) : rv; }
			return rt._stubReturn(obj, r.clsName, r.rName, ic.d, arr);
		},
		icGetStatic(rt, ic) {
			const cls = rt.loadClass(ic.o);
			const rName = rt.resolveMemberAlias(ic.o, ic.n);
			let cur = cls;
			let depth = 0;
			const visitedIfaces = new Set();
			while (cur && depth++ < 64) {
				if (Object.prototype.hasOwnProperty.call(cur.staticFields, rName)) {
					if (cls.initState === 2 && cur.initState === 2) {
						ic.sf = cur.staticFields;
						ic.fn = rName;
						trackIC(rt, ic);
					}
					return cur.staticFields[rName];
				}
				if (rName !== ic.n && Object.prototype.hasOwnProperty.call(cur.staticFields, ic.n)) {
					if (cls.initState === 2 && cur.initState === 2) {
						ic.sf = cur.staticFields;
						ic.fn = ic.n;
						trackIC(rt, ic);
					}
					return cur.staticFields[ic.n];
				}
				if (cur.interfaces && cur.interfaces.length > 0) {
					const queue = cur.interfaces.slice();
					let qi = 0;
					while (qi < queue.length && qi < 128) {
						const iName = queue[qi++];
						if (visitedIfaces.has(iName)) continue;
						visitedIfaces.add(iName);
						const icls = rt.loadClass(iName);
						if (Object.prototype.hasOwnProperty.call(icls.staticFields, rName)) {
							if (cls.initState === 2 && icls.initState === 2) {
								ic.sf = icls.staticFields;
								ic.fn = rName;
								trackIC(rt, ic);
							}
							return icls.staticFields[rName];
						}
						if (rName !== ic.n && Object.prototype.hasOwnProperty.call(icls.staticFields, ic.n)) {
							if (cls.initState === 2 && icls.initState === 2) {
								ic.sf = icls.staticFields;
								ic.fn = ic.n;
								trackIC(rt, ic);
							}
							return icls.staticFields[ic.n];
						}
						if (icls.interfaces && icls.interfaces.length > 0) {
							for (let k = 0; k < icls.interfaces.length; k++) queue.push(icls.interfaces[k]);
						}
					}
				}
				cur = cur.superName ? rt.loadClass(cur.superName) : null;
			}
			const synth = rt._stubStaticField(cls, rName, ic.d);
			if (synth !== undefined) {
				if (cls.initState === 2) {
					ic.sf = cls.staticFields;
					ic.fn = rName;
					trackIC(rt, ic);
				}
				return synth;
			}
			return defaultValueForDesc(ic.d);
		},
		icPutStatic(rt, ic, val) {
			const cls = rt.loadClass(ic.o);
			const rName = rt.resolveMemberAlias(ic.o, ic.n);
			let cur = cls;
			let depth = 0;
			while (cur && depth++ < 64) {
				if ((cur.staticFieldSet && cur.staticFieldSet.has(rName)) || Object.prototype.hasOwnProperty.call(cur.staticFields, rName)) {
					cur.staticFields[rName] = val;
					if (cls.initState === 2 && cur.initState === 2) {
						ic.sf = cur.staticFields;
						ic.fn = rName;
						trackIC(rt, ic);
					}
					return;
				}
				cur = cur.superName ? rt.loadClass(cur.superName) : null;
			}
			cls.staticFields[rName] = val;
			if (cls.initState === 2) {
				ic.sf = cls.staticFields;
				ic.fn = rName;
				trackIC(rt, ic);
			}
		},
		icGetField(rt, ic, obj) {
			if (obj == null) {
				throw rt.makeException("java/lang/NullPointerException", "Cannot read field " + ic.n + " on null");
			}
			if (obj.__cls === ic.cls && ic.mode === 2 && ic.get) {
				return ic.get.call(obj, rt);
			}
			const clsName = rt._getClassName(obj);
			const rName = rt.resolveMemberAlias(ic.o || clsName, ic.n);
			const cls = rt._resolveClassNoInit(clsName);
			const hasTraps = rt._hasFieldTraps(cls);
			if (hasTraps) {
				const nf = rt._findNativeFieldDef(cls, rName) || (rName !== ic.n ? rt._findNativeFieldDef(cls, ic.n) : null);
				if (nf && typeof nf === "object" && typeof nf.get === "function") {
					if (typeof obj.__cls === "string" && obj.__cls.length > 0) {
						ic.cls = obj.__cls;
						ic.get = nf.get;
						ic.mode = 2;
						trackIC(rt, ic);
					}
					return nf.get.call(obj, rt);
				}
			}
			if (obj.__fields && Object.prototype.hasOwnProperty.call(obj.__fields, rName)) {
				return obj.__fields[rName];
			}
			if (!isReservedFieldKey(rName) && typeof obj === "object" && rName in obj && typeof obj[rName] !== "function") {
				if (typeof obj.__cls === "string" && obj.__cls.length > 0 && (!cls.isNative || !(rName in cls.methods))) {
					ic.cls = obj.__cls;
					ic.fn = rName;
					ic.get = null;
					ic.mode = 1;
					trackIC(rt, ic);
				}
				return obj[rName];
			}
			if (rName !== ic.n) {
				if (obj.__fields && Object.prototype.hasOwnProperty.call(obj.__fields, ic.n)) {
					return obj.__fields[ic.n];
				}
				if (!isReservedFieldKey(ic.n) && typeof obj === "object" && ic.n in obj && typeof obj[ic.n] !== "function") {
					if (typeof obj.__cls === "string" && obj.__cls.length > 0 && (!cls.isNative || !(ic.n in cls.methods))) {
						ic.cls = obj.__cls;
						ic.fn = ic.n;
						ic.get = null;
						ic.mode = 1;
						trackIC(rt, ic);
					}
					return obj[ic.n];
				}
			}
			return ic.def;
		},
		icPutField(rt, ic, obj, val) {
			if (obj == null) {
				throw rt.makeException("java/lang/NullPointerException", "Cannot write field " + ic.n + " on null");
			}
			if (obj.__cls === ic.cls && ic.mode === 2 && ic.set) {
				ic.set.call(obj, val, rt);
				return;
			}
			const clsName = rt._getClassName(obj);
			const rName = rt.resolveMemberAlias(ic.o || clsName, ic.n);
			const cls = rt._resolveClassNoInit(clsName);
			const hasTraps = rt._hasFieldTraps(cls);
			if (hasTraps) {
				const nf = rt._findNativeFieldDef(cls, rName) || (rName !== ic.n ? rt._findNativeFieldDef(cls, ic.n) : null);
				if (nf && typeof nf === "object" && typeof nf.set === "function") {
					if (typeof obj.__cls === "string" && obj.__cls.length > 0) {
						ic.cls = obj.__cls;
						ic.set = nf.set;
						ic.mode = 2;
						trackIC(rt, ic);
					}
					nf.set.call(obj, val, rt);
					return;
				}
			}
			if (isReservedFieldKey(rName) || typeof obj[rName] === "function") {
				if (!obj.__fields) obj.__fields = Object.create(null);
				obj.__fields[rName] = val;
			} else {
				obj[rName] = val;
				if (typeof obj.__cls === "string" && obj.__cls.length > 0 && (!cls.isNative || !(rName in cls.methods))) {
					ic.cls = obj.__cls;
					ic.fn = rName;
					ic.set = null;
					ic.mode = 1;
					trackIC(rt, ic);
				}
			}
		},
		icNew(rt, ic) {
			const cls = rt.loadClass(ic.o);
			const alloc = rt._getAllocFn(cls);
			if (cls.initState === 2) {
				ic.alloc = alloc;
				trackIC(rt, ic);
			}
			return alloc();
		},
		icLambda1(rt, site, c0) {
			const plan = site._lambdaPlan;
			if (plan && plan.epoch === rt._cacheEpoch && plan.makeCap1) {
				return plan.makeCap1(c0);
			}
			return rt._invokeDynamic(site, [c0]);
		},
		icLambda2(rt, site, c0, c1) {
			const plan = site._lambdaPlan;
			if (plan && plan.epoch === rt._cacheEpoch && plan.makeCap2) {
				return plan.makeCap2(c0, c1);
			}
			return rt._invokeDynamic(site, [c0, c1]);
		},
		icCheckCast(rt, ic, obj) {
			if (rt.isInstanceOf(obj, ic.tgt) || rt._canCastThroughStub(obj, ic.tgt)) {
				if (typeof obj === "string") {
					ic.isStr = true;
					trackIC(rt, ic);
				} else if (typeof obj === "object" && typeof obj.__cls === "string" && obj.__cls.length > 0 && !obj.__interfaces) {
					ic.cls = obj.__cls;
					ic.ok = 1;
					trackIC(rt, ic);
				}
				return;
			}
			throw rt.makeException("java/lang/ClassCastException", rt._getClassName(obj) + " cannot be cast to " + ic.tgt);
		},
		icInstanceOf(rt, ic, obj) {
			const res = rt.isInstanceOf(obj, ic.tgt) ? 1 : 0;
			if (typeof obj === "string") {
				ic.strOk = res ? 1 : -1;
				trackIC(rt, ic);
			} else if (typeof obj === "object" && typeof obj.__cls === "string" && obj.__cls.length > 0 && !obj.__interfaces) {
				ic.cls = obj.__cls;
				ic.ok = res ? 1 : -1;
				trackIC(rt, ic);
			}
			return res;
		},
		iaload(rt, arr, idx) { return arr[checkArrayAccess(rt, arr, idx)] | 0; },
		laload(rt, arr, idx) { const v = arr[checkArrayAccess(rt, arr, idx)]; return typeof v === "bigint" ? v : BigInt(v || 0); },
		faload(rt, arr, idx) { return Math.fround(arr[checkArrayAccess(rt, arr, idx)]); },
		daload(rt, arr, idx) { return Number(arr[checkArrayAccess(rt, arr, idx)]); },
		aaload(rt, arr, idx) { const v = arr[checkArrayAccess(rt, arr, idx)]; return v === undefined ? null : v; },
		baload(rt, arr, idx) {
			const v = arr[checkArrayAccess(rt, arr, idx)];
			if (typeof v === "boolean") return v ? 1 : 0;
			return arr.__cls === "[Z" ? (v ? 1 : 0) : ((v << 24) >> 24);
		},
		caload(rt, arr, idx) {
			const v = arr[checkArrayAccess(rt, arr, idx)];
			return typeof v === "string" ? v.charCodeAt(0) : (v & 0xFFFF);
		},
		saload(rt, arr, idx) { return (arr[checkArrayAccess(rt, arr, idx)] << 16) >> 16; },
		iastore(rt, arr, idx, val) { arr[checkArrayAccess(rt, arr, idx)] = val | 0; },
		lastore(rt, arr, idx, val) { arr[checkArrayAccess(rt, arr, idx)] = BigInt.asIntN(64, val); },
		fastore(rt, arr, idx, val) { arr[checkArrayAccess(rt, arr, idx)] = Math.fround(val); },
		dastore(rt, arr, idx, val) { arr[checkArrayAccess(rt, arr, idx)] = Number(val); },
		aastore(rt, arr, idx, val) { arr[checkArrayAccess(rt, arr, idx)] = val === undefined ? null : val; },
		bastore(rt, arr, idx, val) {
			const i = checkArrayAccess(rt, arr, idx);
			arr[i] = arr.__cls === "[Z" ? (val & 1) : ((val << 24) >> 24);
		},
		castore(rt, arr, idx, val) { arr[checkArrayAccess(rt, arr, idx)] = val & 0xFFFF; },
		sastore(rt, arr, idx, val) { arr[checkArrayAccess(rt, arr, idx)] = (val << 16) >> 16; }
	};

	const PRIMITIVE_BOX_CLASS = {
		Z: "java/lang/Boolean",
		B: "java/lang/Byte",
		C: "java/lang/Character",
		S: "java/lang/Short",
		I: "java/lang/Integer",
		J: "java/lang/Long",
		F: "java/lang/Float",
		D: "java/lang/Double"
	};

	function installCoreJdkClasses(rt) {
		function strOf(v) {
			return rt.asJsString(v);
		}

		function makeBoxed(clsName, val) {
			return { __cls: clsName, value: val };
		}

		function makeListObj(items) {
			const obj = rt.newInstance("java/util/ArrayList");
			obj._items = items ? items.slice() : [];
			return obj;
		}

		function makeSetObj(items) {
			const obj = rt.newInstance("java/util/LinkedHashSet");
			obj._items = [];
			if (items) {
				for (let i = 0; i < items.length; i++) {
					rt.invokeVirtual(obj, "add", "(Ljava/lang/Object;)Z", [items[i]]);
				}
			}
			return obj;
		}

		function makeMapObj(entries) {
			const obj = rt.newInstance("java/util/LinkedHashMap");
			obj._entries = [];
			if (entries) {
				for (let i = 0; i < entries.length; i++) {
					rt.invokeVirtual(obj, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [entries[i][0], entries[i][1]]);
				}
			}
			return obj;
		}

		function jvmEquals(a, b) {
			if (a === b) return true;
			if (a == null || b == null) return false;
			if (typeof a === "string" || (a && a.__cls === "java/lang/String")) {
				if (typeof b === "string" || (b && b.__cls === "java/lang/String")) {
					return strOf(a) === strOf(b);
				}
				return false;
			}
			if (typeof a === "object") {
				return !!rt.invokeVirtual(a, "equals", "(Ljava/lang/Object;)Z", [b]);
			}
			return false;
		}

		function jvmHashCode(v) {
			if (v == null) return 0;
			if (typeof v === "string") return javaStringHashCode(v);
			if (typeof v === "number") return v | 0;
			if (typeof v === "bigint") return Number(BigInt.asIntN(32, v ^ (v >> 32n)));
			if (typeof v === "boolean") return v ? 1231 : 1237;
			if (typeof v === "object") {
				return rt.invokeVirtual(v, "hashCode", "()I", []) | 0;
			}
			return 0;
		}

		// Marker interfaces
		for (const iface of [
			"java/io/Serializable",
			"java/lang/Cloneable",
			"java/lang/Comparable",
			"java/lang/CharSequence",
			"java/lang/Runnable",
			"java/lang/AutoCloseable",
			"java/io/Closeable",
			"java/util/Collection",
			"java/util/Comparator",
			"java/util/function/Supplier",
			"java/util/function/Consumer",
			"java/util/function/BiConsumer",
			"java/util/function/Function",
			"java/util/function/BiFunction",
			"java/util/function/Predicate",
			"java/util/function/BiPredicate",
			"java/util/function/UnaryOperator",
			"java/util/function/BinaryOperator",
			"java/util/function/IntSupplier",
			"java/util/function/IntConsumer",
			"java/util/function/IntFunction",
			"java/util/function/IntPredicate",
			"java/util/function/BooleanSupplier"
		]) {
			rt.registerNativeClass(iface, { superName: "java/lang/Object", isInterface: true, methods: {} });
		}
		rt.registerNativeClass("java/lang/Iterable", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"forEach(Ljava/util/function/Consumer;)V": function (action) {
					if (!action) throw rt.makeException("java/lang/NullPointerException", null);
					const it = rt.invokeInterface(this, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
					while (it && rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
						const el = rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS);
						rt.invokeInterface(action, "java/util/function/Consumer", "accept", "(Ljava/lang/Object;)V", [el]);
					}
				}
			}
		});

		// java/lang/Object
		rt.registerNativeClass("java/lang/Object", {
			superName: null,
			methods: {
				"<init>()V": function () {},
				"getClass()Ljava/lang/Class;": function () {
					if (this && this.__lambdaSite) {
						return rt._getLambdaClassObject(this.__lambdaSite);
					}
					return rt.getClassObject(rt._getClassName(this));
				},
				"hashCode()I": function () {
					return rt._identityHash(this);
				},
				"equals(Ljava/lang/Object;)Z": function (other) {
					return this === other ? 1 : 0;
				},
				"toString()Ljava/lang/String;": function () {
					const cn = rt._getClassName(this).replace(/\//g, ".");
					const h = (rt._identityHash(this) >>> 0).toString(16);
					return cn + "@" + h;
				},
				"clone()Ljava/lang/Object;": function () {
					if (Array.isArray(this)) {
						const c = this.slice();
						c.__cls = this.__cls;
						c.__elemType = this.__elemType;
						return c;
					}
					if (ArrayBuffer.isView(this)) {
						const c = new this.constructor(this);
						c.__cls = this.__cls;
						c.__elemType = this.__elemType;
						return c;
					}
					const copy = Object.assign(Object.create(Object.getPrototypeOf(this)), this);
					if (this.__fields) copy.__fields = Object.assign(Object.create(null), this.__fields);
					return copy;
				},
				"notify()V": function () {},
				"notifyAll()V": function () {},
				"wait()V": function () {},
				"wait(J)V": function () {},
				"wait(JI)V": function () {}
			}
		});

		const UTF8_ENCODER = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

		const STR_RX_GLOBAL_CACHE = new Map();
		const STR_RX_PLAIN_CACHE = new Map();
		const STR_RX_MATCH_CACHE = new Map();
		const STR_RX_CACHE_MAX = 256;
		function getCachedStrRx(cache, pat, flags) {
			let re = cache.get(pat);
			if (re !== undefined) {
				if (flags === "g") re.lastIndex = 0;
				return re;
			}
			re = new RegExp(pat, flags);
			if (cache.size >= STR_RX_CACHE_MAX) {
				cache.delete(cache.keys().next().value);
			}
			cache.set(pat, re);
			return re;
		}
		function getCachedMatchRx(pat) {
			let re = STR_RX_MATCH_CACHE.get(pat);
			if (re !== undefined) return re;
			re = new RegExp("^(?:" + pat + ")$");
			if (STR_RX_MATCH_CACHE.size >= STR_RX_CACHE_MAX) {
				STR_RX_MATCH_CACHE.delete(STR_RX_MATCH_CACHE.keys().next().value);
			}
			STR_RX_MATCH_CACHE.set(pat, re);
			return re;
		}
		function extractLiteralSplitChar(pat) {
			const len = pat.length;
			if (len === 1) {
				if (".$|()[{^?*+\\".indexOf(pat) < 0) return pat;
			} else if (len === 2 && pat.charCodeAt(0) === 92) {
				const ch = pat.charAt(1);
				if (".$|()[{^?*+\\".indexOf(ch) >= 0) return ch;
			}
			return null;
		}

		function javaStringSplit(s, reStr, limit) {
			const lim = limit | 0;
			let parts;
			const litCh = extractLiteralSplitChar(reStr);
			if (litCh !== null) {
				if (lim > 0) {
					if (lim === 1) {
						parts = [s];
					} else {
						parts = [];
						let lIdx = 0;
						let fIdx;
						while (parts.length < lim - 1 && (fIdx = s.indexOf(litCh, lIdx)) !== -1) {
							parts.push(s.slice(lIdx, fIdx));
							lIdx = fIdx + 1;
						}
						parts.push(s.slice(lIdx));
					}
				} else {
					parts = s.split(litCh);
					if (lim === 0) {
						while (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
					}
				}
			} else if (lim > 0) {
				parts = [];
				if (lim === 1) {
					parts.push(s);
				} else {
					const rx = getCachedStrRx(STR_RX_GLOBAL_CACHE, reStr, "g");
					let lastIdx = 0;
					let m;
					while (parts.length < lim - 1 && (m = rx.exec(s)) !== null) {
						parts.push(s.slice(lastIdx, m.index));
						lastIdx = m.index + m[0].length;
						if (m[0].length === 0) rx.lastIndex++;
					}
					rx.lastIndex = 0;
					parts.push(s.slice(lastIdx));
				}
			} else {
				parts = s.split(getCachedStrRx(STR_RX_PLAIN_CACHE, reStr, ""));
				if (lim === 0) {
					while (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
				}
			}
			parts.__cls = "[Ljava/lang/String;";
			parts.__elemType = "java/lang/String";
			return parts;
		}

		// java/lang/String
		rt.registerNativeClass("java/lang/String", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable", "java/lang/Comparable", "java/lang/CharSequence"],
			methods: {
				"<init>()V": function () { this.__value = ""; },
				"<init>(Ljava/lang/String;)V": function (s) { this.__value = strOf(s); },
				"<init>([C)V": function (arr) {
					let out = "";
					if (arr) for (let i = 0; i < arr.length; i++) out += String.fromCharCode(arr[i] & 0xFFFF);
					this.__value = out;
				},
				"<init>([CII)V": function (arr, off, count) {
					let out = "";
					if (arr) for (let i = 0; i < count; i++) out += String.fromCharCode(arr[off + i] & 0xFFFF);
					this.__value = out;
				},
				"<init>([B)V": function (arr) {
					this.__value = arr ? decodeUtf8Bytes(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)) : "";
				},
				"<init>([BII)V": function (arr, off, count) {
					this.__value = arr ? decodeUtf8Bytes(new Uint8Array(arr.buffer, arr.byteOffset + off, count)) : "";
				},
				"<init>([BLjava/nio/charset/Charset;)V": function (arr) {
					this.__value = arr ? decodeUtf8Bytes(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)) : "";
				},
				"<init>([BLjava/lang/String;)V": function (arr) {
					this.__value = arr ? decodeUtf8Bytes(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)) : "";
				},
				"<init>(Ljava/lang/StringBuilder;)V": function (sb) {
					this.__value = sb ? String(sb._buf || "") : "";
				},
				"length()I": function () { return strOf(this).length | 0; },
				"isEmpty()Z": function () { return strOf(this).length === 0 ? 1 : 0; },
				"isBlank()Z": function () { return strOf(this).trim().length === 0 ? 1 : 0; },
				"charAt(I)C": function (i) {
					const s = strOf(this);
					if (i < 0 || i >= s.length) throw rt.makeException("java/lang/IndexOutOfBoundsException", "String index: " + i);
					return s.charCodeAt(i);
				},
				"codePointAt(I)I": function (i) { return strOf(this).codePointAt(i) | 0; },
				"equals(Ljava/lang/Object;)Z": function (o) {
					if (o == null) return 0;
					if (typeof o === "string" || o.__cls === "java/lang/String") {
						return strOf(this) === strOf(o) ? 1 : 0;
					}
					return 0;
				},
				"equalsIgnoreCase(Ljava/lang/String;)Z": function (o) {
					return o != null && strOf(this).toLowerCase() === strOf(o).toLowerCase() ? 1 : 0;
				},
				"compareTo(Ljava/lang/String;)I": function (o) {
					const a = strOf(this), b = strOf(o);
					const n = Math.min(a.length, b.length);
					for (let i = 0; i < n; i++) {
						const d = a.charCodeAt(i) - b.charCodeAt(i);
						if (d !== 0) return d;
					}
					return (a.length - b.length) | 0;
				},
				"compareTo(Ljava/lang/Object;)I": function (o) {
					return rt.invokeVirtual(this, "compareTo", "(Ljava/lang/String;)I", [o]);
				},
				"compareToIgnoreCase(Ljava/lang/String;)I": function (o) {
					return rt.invokeVirtual(strOf(this).toLowerCase(), "compareTo", "(Ljava/lang/String;)I", [strOf(o).toLowerCase()]);
				},
				"hashCode()I": function () { return javaStringHashCode(strOf(this)); },
				"indexOf(I)I": function (ch) { return strOf(this).indexOf(String.fromCharCode(ch)) | 0; },
				"indexOf(II)I": function (ch, from) { return strOf(this).indexOf(String.fromCharCode(ch), from) | 0; },
				"indexOf(Ljava/lang/String;)I": function (sub) { return strOf(this).indexOf(strOf(sub)) | 0; },
				"indexOf(Ljava/lang/String;I)I": function (sub, from) { return strOf(this).indexOf(strOf(sub), from) | 0; },
				"lastIndexOf(I)I": function (ch) { return strOf(this).lastIndexOf(String.fromCharCode(ch)) | 0; },
				"lastIndexOf(II)I": function (ch, from) { return strOf(this).lastIndexOf(String.fromCharCode(ch), from) | 0; },
				"lastIndexOf(Ljava/lang/String;)I": function (sub) { return strOf(this).lastIndexOf(strOf(sub)) | 0; },
				"lastIndexOf(Ljava/lang/String;I)I": function (sub, from) { return strOf(this).lastIndexOf(strOf(sub), from) | 0; },
				"substring(I)Ljava/lang/String;": function (begin) { return strOf(this).slice(begin); },
				"substring(II)Ljava/lang/String;": function (begin, end) { return strOf(this).slice(begin, end); },
				"subSequence(II)Ljava/lang/CharSequence;": function (begin, end) { return strOf(this).slice(begin, end); },
				"concat(Ljava/lang/String;)Ljava/lang/String;": function (o) { return strOf(this) + strOf(o); },
				"replace(CC)Ljava/lang/String;": function (oldC, newC) {
					return strOf(this).split(String.fromCharCode(oldC)).join(String.fromCharCode(newC));
				},
				"replace(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Ljava/lang/String;": function (a, b) {
					return strOf(this).split(strOf(a)).join(strOf(b));
				},
				"replaceAll(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;": function (re, rep) {
					return strOf(this).replace(getCachedStrRx(STR_RX_GLOBAL_CACHE, strOf(re), "g"), strOf(rep));
				},
				"replaceFirst(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;": function (re, rep) {
					return strOf(this).replace(getCachedStrRx(STR_RX_PLAIN_CACHE, strOf(re), ""), strOf(rep));
				},
				"matches(Ljava/lang/String;)Z": function (re) {
					return getCachedMatchRx(strOf(re)).test(strOf(this)) ? 1 : 0;
				},
				"contains(Ljava/lang/CharSequence;)Z": function (sub) {
					return strOf(this).indexOf(strOf(sub)) >= 0 ? 1 : 0;
				},
				"split(Ljava/lang/String;)[Ljava/lang/String;": function (re) {
					return javaStringSplit(strOf(this), strOf(re), 0);
				},
				"split(Ljava/lang/String;I)[Ljava/lang/String;": function (re, limit) {
					return javaStringSplit(strOf(this), strOf(re), limit);
				},
				"startsWith(Ljava/lang/String;)Z": function (p) { return strOf(this).startsWith(strOf(p)) ? 1 : 0; },
				"startsWith(Ljava/lang/String;I)Z": function (p, off) { return strOf(this).startsWith(strOf(p), off) ? 1 : 0; },
				"endsWith(Ljava/lang/String;)Z": function (s) { return strOf(this).endsWith(strOf(s)) ? 1 : 0; },
				"toLowerCase()Ljava/lang/String;": function () { return strOf(this).toLowerCase(); },
				"toLowerCase(Ljava/util/Locale;)Ljava/lang/String;": function () { return strOf(this).toLowerCase(); },
				"toUpperCase()Ljava/lang/String;": function () { return strOf(this).toUpperCase(); },
				"toUpperCase(Ljava/util/Locale;)Ljava/lang/String;": function () { return strOf(this).toUpperCase(); },
				"trim()Ljava/lang/String;": function () { return strOf(this).trim(); },
				"strip()Ljava/lang/String;": function () { return strOf(this).trim(); },
				"stripLeading()Ljava/lang/String;": function () { return strOf(this).trimStart(); },
				"stripTrailing()Ljava/lang/String;": function () { return strOf(this).trimEnd(); },
				"repeat(I)Ljava/lang/String;": function (n) { return strOf(this).repeat(Math.max(0, n | 0)); },
				"toCharArray()[C": function () {
					const s = strOf(this);
					const arr = new Uint16Array(s.length);
					for (let i = 0; i < s.length; i++) arr[i] = s.charCodeAt(i);
					arr.__cls = "[C";
					arr.__elemType = "C";
					return arr;
				},
				"getBytes()[B": function () {
					const s = strOf(this);
					const enc = UTF8_ENCODER ? UTF8_ENCODER.encode(s) : new Uint8Array(s.length);
					const arr = new Int8Array(enc.buffer, enc.byteOffset, enc.byteLength).slice();
					arr.__cls = "[B";
					arr.__elemType = "B";
					return arr;
				},
				"getBytes(Ljava/nio/charset/Charset;)[B": function () {
					return rt.invokeVirtual(this, "getBytes", "()[B", []);
				},
				"getBytes(Ljava/lang/String;)[B": function () {
					return rt.invokeVirtual(this, "getBytes", "()[B", []);
				},
				"toString()Ljava/lang/String;": function () { return strOf(this); },
				"intern()Ljava/lang/String;": function () { return strOf(this); },
				"valueOf(Ljava/lang/Object;)Ljava/lang/String;": function (v) { return rt.jvmToString(v, "Ljava/lang/Object;"); },
				"valueOf(Z)Ljava/lang/String;": function (v) { return v ? "true" : "false"; },
				"valueOf(C)Ljava/lang/String;": function (v) { return String.fromCharCode(v & 0xFFFF); },
				"valueOf(I)Ljava/lang/String;": function (v) { return String(v | 0); },
				"valueOf(J)Ljava/lang/String;": function (v) { return String(v); },
				"valueOf(F)Ljava/lang/String;": function (v) { return formatJavaFloat(v); },
				"valueOf(D)Ljava/lang/String;": function (v) { return formatJavaFloat(v); },
				"valueOf([C)Ljava/lang/String;": function (arr) {
					let out = "";
					if (arr) for (let i = 0; i < arr.length; i++) out += String.fromCharCode(arr[i] & 0xFFFF);
					return out;
				},
				"valueOf([CII)Ljava/lang/String;": function (arr, off, count) {
					let out = "";
					if (arr) for (let i = 0; i < count; i++) out += String.fromCharCode(arr[off + i] & 0xFFFF);
					return out;
				},
				"format(Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/String;": function (fmt, args) {
					return formatJavaPrintf(rt, strOf(fmt), args || []);
				},
				"format(Ljava/util/Locale;Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/String;": function (_loc, fmt, args) {
					return formatJavaPrintf(rt, strOf(fmt), args || []);
				},
				"formatted([Ljava/lang/Object;)Ljava/lang/String;": function (args) {
					return formatJavaPrintf(rt, strOf(this), args || []);
				},
				"join(Ljava/lang/CharSequence;[Ljava/lang/CharSequence;)Ljava/lang/String;": function (delim, elems) {
					const d = strOf(delim);
					if (!elems) return "";
					const out = [];
					for (let i = 0; i < elems.length; i++) out.push(rt.jvmToString(elems[i], "Ljava/lang/Object;"));
					return out.join(d);
				},
				"join(Ljava/lang/CharSequence;Ljava/lang/Iterable;)Ljava/lang/String;": function (delim, elems) {
					const d = strOf(delim);
					if (!elems) return "";
					const out = [];
					if (elems._items) {
						for (let i = 0; i < elems._items.length; i++) out.push(rt.jvmToString(elems._items[i], "Ljava/lang/Object;"));
					} else {
						const it = rt.invokeInterface(elems, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
						while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", [])) {
							out.push(rt.jvmToString(rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", []), "Ljava/lang/Object;"));
						}
					}
					return out.join(d);
				}
			}
		});

		// java/lang/StringBuilder & java/lang/StringBuffer
		const sbMethods = {
			"<init>()V": function () { this._buf = ""; },
			"<init>(I)V": function () { this._buf = ""; },
			"<init>(Ljava/lang/String;)V": function (s) { this._buf = s == null ? "" : strOf(s); },
			"<init>(Ljava/lang/CharSequence;)V": function (s) { this._buf = s == null ? "" : rt.jvmToString(s, "Ljava/lang/Object;"); },
			"append(Ljava/lang/String;)Ljava/lang/StringBuilder;": function (s) { this._buf = (this._buf || "") + (s == null ? "null" : strOf(s)); return this; },
			"append(Ljava/lang/Object;)Ljava/lang/StringBuilder;": function (o) { this._buf = (this._buf || "") + rt.jvmToString(o, "Ljava/lang/Object;"); return this; },
			"append(Ljava/lang/CharSequence;)Ljava/lang/StringBuilder;": function (o) { this._buf = (this._buf || "") + (o == null ? "null" : rt.jvmToString(o, "Ljava/lang/Object;")); return this; },
			"append(Ljava/lang/CharSequence;II)Ljava/lang/StringBuilder;": function (o, s, e) { this._buf = (this._buf || "") + (o == null ? "null" : rt.jvmToString(o, "Ljava/lang/Object;").slice(s, e)); return this; },
			"append(I)Ljava/lang/StringBuilder;": function (v) { this._buf = (this._buf || "") + String(v | 0); return this; },
			"append(J)Ljava/lang/StringBuilder;": function (v) { this._buf = (this._buf || "") + String(v); return this; },
			"append(F)Ljava/lang/StringBuilder;": function (v) { this._buf = (this._buf || "") + formatJavaFloat(v); return this; },
			"append(D)Ljava/lang/StringBuilder;": function (v) { this._buf = (this._buf || "") + formatJavaFloat(v); return this; },
			"append(Z)Ljava/lang/StringBuilder;": function (v) { this._buf = (this._buf || "") + (v ? "true" : "false"); return this; },
			"append(C)Ljava/lang/StringBuilder;": function (v) { this._buf = (this._buf || "") + String.fromCharCode(v & 0xFFFF); return this; },
			"append([C)Ljava/lang/StringBuilder;": function (arr) {
				let s = "";
				if (arr) for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i] & 0xFFFF);
				this._buf = (this._buf || "") + s;
				return this;
			},
			"append([CII)Ljava/lang/StringBuilder;": function (arr, off, count) {
				let s = "";
				if (arr) for (let i = 0; i < count; i++) s += String.fromCharCode(arr[off + i] & 0xFFFF);
				this._buf = (this._buf || "") + s;
				return this;
			},
			"append": function (v) { this._buf = (this._buf || "") + rt.jvmToString(v, "Ljava/lang/Object;"); return this; },
			"insert": function (idx, v) {
				const s = this._buf || "";
				this._buf = s.slice(0, idx) + rt.jvmToString(v, "Ljava/lang/Object;") + s.slice(idx);
				return this;
			},
			"delete": function (start, end) {
				const s = this._buf || "";
				this._buf = s.slice(0, start) + s.slice(end);
				return this;
			},
			"deleteCharAt": function (idx) {
				const s = this._buf || "";
				this._buf = s.slice(0, idx) + s.slice(idx + 1);
				return this;
			},
			"reverse": function () {
				this._buf = (this._buf || "").split("").reverse().join("");
				return this;
			},
			"length()I": function () { return (this._buf || "").length | 0; },
			"isEmpty()Z": function () { return (this._buf || "").length === 0 ? 1 : 0; },
			"setLength(I)V": function (n) {
				const s = this._buf || "";
				this._buf = n <= s.length ? s.slice(0, n) : s + "\0".repeat(n - s.length);
			},
			"charAt(I)C": function (i) { return (this._buf || "").charCodeAt(i); },
			"setCharAt(IC)V": function (i, c) {
				const s = this._buf || "";
				this._buf = s.slice(0, i) + String.fromCharCode(c & 0xFFFF) + s.slice(i + 1);
			},
			"substring(I)Ljava/lang/String;": function (a) { return (this._buf || "").slice(a); },
			"substring(II)Ljava/lang/String;": function (a, b) { return (this._buf || "").slice(a, b); },
			"indexOf(Ljava/lang/String;)I": function (sub) { return (this._buf || "").indexOf(strOf(sub)) | 0; },
			"toString()Ljava/lang/String;": function () { return this._buf || ""; }
		};
		rt.registerNativeClass("java/lang/StringBuilder", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/CharSequence", "java/io/Serializable"],
			ctor: function () { this._buf = ""; },
			methods: sbMethods
		});
		const sbufMethods = Object.create(null);
		for (const k of Object.keys(sbMethods)) {
			sbufMethods[k.replace(/Ljava\/lang\/StringBuilder;/g, "Ljava/lang/StringBuffer;")] = sbMethods[k];
		}
		rt.registerNativeClass("java/lang/StringBuffer", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/CharSequence", "java/io/Serializable"],
			ctor: function () { this._buf = ""; },
			methods: sbufMethods
		});

		// java/lang/Throwable and standard exception hierarchy
		const throwableCtors = {
			"<init>()V": function () { this.detailMessage = null; this.cause = null; },
			"<init>(Ljava/lang/String;)V": function (msg) { this.detailMessage = msg == null ? null : strOf(msg); this.cause = null; },
			"<init>(Ljava/lang/String;Ljava/lang/Throwable;)V": function (msg, cause) { this.detailMessage = msg == null ? null : strOf(msg); this.cause = cause || null; },
			"<init>(Ljava/lang/Throwable;)V": function (cause) { this.detailMessage = cause ? rt.jvmToString(cause, "Ljava/lang/Object;") : null; this.cause = cause || null; }
		};
		rt.registerNativeClass("java/lang/Throwable", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable"],
			methods: Object.assign({}, throwableCtors, {
				"getMessage()Ljava/lang/String;": function () { return this.detailMessage != null ? this.detailMessage : null; },
				"getLocalizedMessage()Ljava/lang/String;": function () { return this.detailMessage != null ? this.detailMessage : null; },
				"getCause()Ljava/lang/Throwable;": function () { return this.cause || null; },
				"initCause(Ljava/lang/Throwable;)Ljava/lang/Throwable;": function (c) { this.cause = c; return this; },
				"fillInStackTrace()Ljava/lang/Throwable;": function () { return this; },
				"getStackTrace()[Ljava/lang/StackTraceElement;": function () { const a = []; a.__cls = "[Ljava/lang/StackTraceElement;"; return a; },
				"addSuppressed(Ljava/lang/Throwable;)V": function (ex) {
					if (ex == null || ex === this) return;
					if (!this._suppressed) this._suppressed = [];
					this._suppressed.push(ex);
				},
				"getSuppressed()[Ljava/lang/Throwable;": function () {
					const src = this._suppressed || [];
					const arr = rt._newObjectArray("java/lang/Throwable", src.length);
					for (let i = 0; i < src.length; i++) arr[i] = src[i];
					return arr;
				},
				"printStackTrace()V": function () { console.error("[JVM]", rt.invokeVirtual(this, "toString", "()Ljava/lang/String;", [])); },
				"toString()Ljava/lang/String;": function () {
					const cn = (this.__cls || "java/lang/Throwable").replace(/\//g, ".");
					return this.detailMessage != null ? (cn + ": " + this.detailMessage) : cn;
				}
			})
		});

		const exHierarchy = [
			["java/lang/Error", "java/lang/Throwable"],
			["java/lang/LinkageError", "java/lang/Error"],
			["java/lang/NoClassDefFoundError", "java/lang/LinkageError"],
			["java/lang/IncompatibleClassChangeError", "java/lang/LinkageError"],
			["java/lang/AbstractMethodError", "java/lang/IncompatibleClassChangeError"],
			["java/lang/NoSuchMethodError", "java/lang/IncompatibleClassChangeError"],
			["java/lang/NoSuchFieldError", "java/lang/IncompatibleClassChangeError"],
			["java/lang/ExceptionInInitializerError", "java/lang/LinkageError"],
			["java/lang/AssertionError", "java/lang/Error"],
			["java/lang/Exception", "java/lang/Throwable"],
			["java/io/IOException", "java/lang/Exception"],
			["java/lang/ReflectiveOperationException", "java/lang/Exception"],
			["java/lang/ClassNotFoundException", "java/lang/ReflectiveOperationException"],
			["java/lang/NoSuchMethodException", "java/lang/ReflectiveOperationException"],
			["java/lang/NoSuchFieldException", "java/lang/ReflectiveOperationException"],
			["java/lang/IllegalAccessException", "java/lang/ReflectiveOperationException"],
			["java/lang/InstantiationException", "java/lang/ReflectiveOperationException"],
			["java/lang/reflect/InvocationTargetException", "java/lang/ReflectiveOperationException"],
			["java/util/ServiceConfigurationError", "java/lang/Error"],
			["java/lang/RuntimeException", "java/lang/Exception"],
			["java/lang/SecurityException", "java/lang/RuntimeException"],
			["java/lang/NullPointerException", "java/lang/RuntimeException"],
			["java/lang/ArithmeticException", "java/lang/RuntimeException"],
			["java/lang/ClassCastException", "java/lang/RuntimeException"],
			["java/lang/IndexOutOfBoundsException", "java/lang/RuntimeException"],
			["java/lang/ArrayIndexOutOfBoundsException", "java/lang/IndexOutOfBoundsException"],
			["java/lang/StringIndexOutOfBoundsException", "java/lang/IndexOutOfBoundsException"],
			["java/lang/IllegalArgumentException", "java/lang/RuntimeException"],
			["java/lang/NumberFormatException", "java/lang/IllegalArgumentException"],
			["java/lang/IllegalStateException", "java/lang/RuntimeException"],
			["java/lang/UnsupportedOperationException", "java/lang/RuntimeException"],
			["java/lang/NegativeArraySizeException", "java/lang/RuntimeException"],
			["java/lang/MatchException", "java/lang/RuntimeException"],
			["java/util/NoSuchElementException", "java/lang/RuntimeException"]
		];
		for (let i = 0; i < exHierarchy.length; i++) {
			rt.registerNativeClass(exHierarchy[i][0], { superName: exHierarchy[i][1], methods: Object.assign({}, throwableCtors) });
		}

		// java/lang/Enum & java/lang/Record
		rt.registerNativeClass("java/lang/Enum", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/Comparable", "java/io/Serializable"],
			methods: {
				"<init>(Ljava/lang/String;I)V": function (name, ordinal) {
					this._enumName = strOf(name);
					this._ordinal = ordinal | 0;
				},
				"name()Ljava/lang/String;": function () { return this._enumName || ""; },
				"ordinal()I": function () { return this._ordinal | 0; },
				"toString()Ljava/lang/String;": function () { return this._enumName || ""; },
				"equals(Ljava/lang/Object;)Z": function (o) { return this === o ? 1 : 0; },
				"hashCode()I": function () { return rt._identityHash(this); },
				"compareTo(Ljava/lang/Enum;)I": function (o) { return ((this._ordinal | 0) - (o._ordinal | 0)) | 0; },
				"compareTo(Ljava/lang/Object;)I": function (o) { return ((this._ordinal | 0) - (o._ordinal | 0)) | 0; },
				"getDeclaringClass()Ljava/lang/Class;": function () { return rt.getClassObject(this.__cls); },
				"valueOf(Ljava/lang/Class;Ljava/lang/String;)Ljava/lang/Enum;": function (enumClsObj, name) {
					const cn = enumClsObj && enumClsObj._internalName;
					const target = strOf(name);
					const c = rt.loadClass(cn);
					if (c && c.staticFields && c.staticFields[target]) return c.staticFields[target];
					throw rt.makeException("java/lang/IllegalArgumentException", "No enum constant " + cn + "." + target);
				}
			}
		});

		rt.registerNativeClass("java/lang/Record", {
			superName: "java/lang/Object",
			methods: { "<init>()V": function () {} }
		});

		// java/lang/Number & boxed primitives
		rt.registerNativeClass("java/lang/Number", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable"],
			methods: {
				"<init>()V": function () {},
				"intValue()I": function () { return typeof this.value === "bigint" ? Number(BigInt.asIntN(32, this.value)) : (this.value | 0); },
				"longValue()J": function () { return typeof this.value === "bigint" ? this.value : f2l(this.value == null ? 0 : +this.value); },
				"floatValue()F": function () { return this.value == null ? 0 : Math.fround(+this.value); },
				"doubleValue()D": function () { return this.value == null ? 0 : +this.value; },
				"byteValue()B": function () { return ((rt.invokeVirtual(this, "intValue", "()I", []) << 24) >> 24); },
				"shortValue()S": function () { return ((rt.invokeVirtual(this, "intValue", "()I", []) << 16) >> 16); }
			}
		});

		const BOOL_TRUE = { __cls: "java/lang/Boolean", _boolValue: true, value: 1 };
		const BOOL_FALSE = { __cls: "java/lang/Boolean", _boolValue: false, value: 0 };
		rt._boolTrue = BOOL_TRUE;
		rt._boolFalse = BOOL_FALSE;
		rt.registerNativeClass("java/lang/Boolean", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable", "java/lang/Comparable"],
			staticFields: { TRUE: BOOL_TRUE, FALSE: BOOL_FALSE, TYPE: rt._makePrimitiveClass("Z") },
			methods: {
				"<init>(Z)V": function (v) { this._boolValue = !!v; this.value = v ? 1 : 0; },
				"<init>(Ljava/lang/String;)V": function (s) { const b = strOf(s).toLowerCase() === "true"; this._boolValue = b; this.value = b ? 1 : 0; },
				"valueOf(Z)Ljava/lang/Boolean;": function (v) { return v ? rt._boolTrue : rt._boolFalse; },
				"valueOf(Ljava/lang/String;)Ljava/lang/Boolean;": function (s) { return strOf(s).toLowerCase() === "true" ? rt._boolTrue : rt._boolFalse; },
				"parseBoolean(Ljava/lang/String;)Z": function (s) { return s != null && strOf(s).toLowerCase() === "true" ? 1 : 0; },
				"booleanValue()Z": function () { return this.value ? 1 : 0; },
				"toString()Ljava/lang/String;": function () { return this.value ? "true" : "false"; },
				"toString(Z)Ljava/lang/String;": function (v) { return v ? "true" : "false"; },
				"hashCode()I": function () { return this.value ? 1231 : 1237; },
				"hashCode(Z)I": function (v) { return v ? 1231 : 1237; },
				"equals(Ljava/lang/Object;)Z": function (o) { return (o && o.__cls === "java/lang/Boolean" && Boolean(o.value) === Boolean(this.value)) ? 1 : 0; },
				"compare(ZZ)I": function (a, b) { return (a ? 1 : 0) - (b ? 1 : 0); },
				"compareTo(Ljava/lang/Boolean;)I": function (o) { return (this.value ? 1 : 0) - (o.value ? 1 : 0); },
				"compareTo(Ljava/lang/Object;)I": function (o) { return (this.value ? 1 : 0) - (o.value ? 1 : 0); }
			}
		});

		rt.registerNativeClass("java/lang/Byte", {
			superName: "java/lang/Number",
			interfaces: ["java/lang/Comparable"],
			staticFields: { MIN_VALUE: -128, MAX_VALUE: 127, TYPE: rt._makePrimitiveClass("B") },
			methods: {
				"<init>(B)V": function (v) { const b = (v << 24) >> 24; this._numValue = b; this.value = b; },
				"valueOf(B)Ljava/lang/Byte;": function (v) { return COMPILED_HELPERS.boxByte(v); },
				"valueOf(Ljava/lang/String;)Ljava/lang/Byte;": function (s) { return COMPILED_HELPERS.boxByte(parseInt(strOf(s), 10)); },
				"parseByte(Ljava/lang/String;)B": function (s) { const n = parseInt(strOf(s), 10); if (Number.isNaN(n)) throw rt.makeException("java/lang/NumberFormatException", s); return (n << 24) >> 24; },
				"toUnsignedInt(B)I": function (v) { return v & 0xFF; },
				"toString()Ljava/lang/String;": function () { return String(this.value | 0); },
				"toString(B)Ljava/lang/String;": function (v) { return String((v << 24) >> 24); },
				"hashCode()I": function () { return this.value | 0; },
				"equals(Ljava/lang/Object;)Z": function (o) { return (o && o.__cls === "java/lang/Byte" && o.value === this.value) ? 1 : 0; }
			}
		});

		rt.registerNativeClass("java/lang/Short", {
			superName: "java/lang/Number",
			interfaces: ["java/lang/Comparable"],
			staticFields: { MIN_VALUE: -32768, MAX_VALUE: 32767, TYPE: rt._makePrimitiveClass("S") },
			methods: {
				"<init>(S)V": function (v) { const s = (v << 16) >> 16; this._numValue = s; this.value = s; },
				"valueOf(S)Ljava/lang/Short;": function (v) { return COMPILED_HELPERS.boxShort(v); },
				"parseShort(Ljava/lang/String;)S": function (s) { const n = parseInt(strOf(s), 10); if (Number.isNaN(n)) throw rt.makeException("java/lang/NumberFormatException", s); return (n << 16) >> 16; },
				"toString()Ljava/lang/String;": function () { return String(this.value | 0); },
				"toString(S)Ljava/lang/String;": function (v) { return String((v << 16) >> 16); },
				"hashCode()I": function () { return this.value | 0; },
				"equals(Ljava/lang/Object;)Z": function (o) { return (o && o.__cls === "java/lang/Short" && o.value === this.value) ? 1 : 0; }
			}
		});

		rt.registerNativeClass("java/lang/Character", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable", "java/lang/Comparable"],
			staticFields: { MIN_VALUE: 0, MAX_VALUE: 65535, TYPE: rt._makePrimitiveClass("C") },
			methods: {
				"<init>(C)V": function (v) { const c = v & 0xFFFF; this._charValue = c; this.value = c; },
				"valueOf(C)Ljava/lang/Character;": function (v) { return COMPILED_HELPERS.boxChar(v); },
				"charValue()C": function () { return this.value & 0xFFFF; },
				"toString()Ljava/lang/String;": function () { return String.fromCharCode(this.value & 0xFFFF); },
				"toString(C)Ljava/lang/String;": function (v) { return String.fromCharCode(v & 0xFFFF); },
				"isDigit(C)Z": function (c) { return (c >= 48 && c <= 57) ? 1 : 0; },
				"isLetter(C)Z": function (c) { return /[a-zA-Z]/.test(String.fromCharCode(c)) ? 1 : 0; },
				"isLetterOrDigit(C)Z": function (c) { return /[a-zA-Z0-9]/.test(String.fromCharCode(c)) ? 1 : 0; },
				"isWhitespace(C)Z": function (c) { return /\s/.test(String.fromCharCode(c)) ? 1 : 0; },
				"toLowerCase(C)C": function (c) { return String.fromCharCode(c).toLowerCase().charCodeAt(0); },
				"toUpperCase(C)C": function (c) { return String.fromCharCode(c).toUpperCase().charCodeAt(0); },
				"hashCode()I": function () { return this.value | 0; },
				"equals(Ljava/lang/Object;)Z": function (o) { return (o && o.__cls === "java/lang/Character" && o.value === this.value) ? 1 : 0; }
			}
		});

		rt.registerNativeClass("java/lang/Integer", {
			superName: "java/lang/Number",
			interfaces: ["java/lang/Comparable"],
			staticFields: { MIN_VALUE: -2147483648, MAX_VALUE: 2147483647, SIZE: 32, BYTES: 4, TYPE: rt._makePrimitiveClass("I") },
			methods: {
				"<init>(I)V": function (v) { const i = v | 0; this._numValue = i; this.value = i; },
				"<init>(Ljava/lang/String;)V": function (s) { const i = parseInt(strOf(s), 10) | 0; this._numValue = i; this.value = i; },
				"valueOf(I)Ljava/lang/Integer;": function (v) { return COMPILED_HELPERS.boxInt(v); },
				"valueOf(Ljava/lang/String;)Ljava/lang/Integer;": function (s) { return COMPILED_HELPERS.boxInt(rt.invokeStatic("java/lang/Integer", "parseInt", "(Ljava/lang/String;)I", [s])); },
				"valueOf(Ljava/lang/String;I)Ljava/lang/Integer;": function (s, r) { return COMPILED_HELPERS.boxInt(rt.invokeStatic("java/lang/Integer", "parseInt", "(Ljava/lang/String;I)I", [s, r])); },
				"parseInt(Ljava/lang/String;)I": function (s) {
					const t = strOf(s).trim();
					if (!/^[+-]?\d+$/.test(t)) throw rt.makeException("java/lang/NumberFormatException", "For input string: " + t);
					return parseInt(t, 10) | 0;
				},
				"parseInt(Ljava/lang/String;I)I": function (s, r) {
					const n = parseInt(strOf(s).trim(), r | 0);
					if (Number.isNaN(n)) throw rt.makeException("java/lang/NumberFormatException", "For input string: " + s);
					return n | 0;
				},
				"toString()Ljava/lang/String;": function () { return String(this.value | 0); },
				"toString(I)Ljava/lang/String;": function (v) { return String(v | 0); },
				"toString(II)Ljava/lang/String;": function (v, r) { return (v | 0).toString(r | 0); },
				"toHexString(I)Ljava/lang/String;": function (v) { return (v >>> 0).toString(16); },
				"toBinaryString(I)Ljava/lang/String;": function (v) { return (v >>> 0).toString(2); },
				"numberOfLeadingZeros(I)I": function (v) { return Math.clz32(v | 0); },
				"numberOfTrailingZeros(I)I": function (v) { v |= 0; if (v === 0) return 32; return 31 - Math.clz32(v & -v); },
				"bitCount(I)I": function (v) { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24; },
				"highestOneBit(I)I": function (v) { v |= 0; return v === 0 ? 0 : (1 << (31 - Math.clz32(v))); },
				"rotateLeft(II)I": function (v, d) { d &= 31; return ((v << d) | (v >>> (32 - d))) | 0; },
				"rotateRight(II)I": function (v, d) { d &= 31; return ((v >>> d) | (v << (32 - d))) | 0; },
				"compare(II)I": function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); },
				"compareTo(Ljava/lang/Integer;)I": function (o) { return this.value < o.value ? -1 : (this.value > o.value ? 1 : 0); },
				"compareTo(Ljava/lang/Object;)I": function (o) { return this.value < o.value ? -1 : (this.value > o.value ? 1 : 0); },
				"max(II)I": function (a, b) { return a > b ? a : b; },
				"min(II)I": function (a, b) { return a < b ? a : b; },
				"sum(II)I": function (a, b) { return (a + b) | 0; },
				"hashCode()I": function () { return this.value | 0; },
				"hashCode(I)I": function (v) { return v | 0; },
				"equals(Ljava/lang/Object;)Z": function (o) { return (o && o.__cls === "java/lang/Integer" && o.value === this.value) ? 1 : 0; }
			}
		});

		rt.registerNativeClass("java/lang/Long", {
			superName: "java/lang/Number",
			interfaces: ["java/lang/Comparable"],
			staticFields: { MIN_VALUE: LONG_MIN, MAX_VALUE: LONG_MAX, SIZE: 64, BYTES: 8, TYPE: rt._makePrimitiveClass("J") },
			methods: {
				"<init>(J)V": function (v) { const l = BigInt.asIntN(64, v); this._numValue = l; this.value = l; },
				"valueOf(J)Ljava/lang/Long;": function (v) { return COMPILED_HELPERS.boxLong(v); },
				"valueOf(Ljava/lang/String;)Ljava/lang/Long;": function (s) { return COMPILED_HELPERS.boxLong(BigInt(strOf(s).trim())); },
				"parseLong(Ljava/lang/String;)J": function (s) {
					try { return BigInt.asIntN(64, BigInt(strOf(s).trim())); }
					catch (_e) { throw rt.makeException("java/lang/NumberFormatException", "For input string: " + s); }
				},
				"parseLong(Ljava/lang/String;I)J": function (s, r) {
					const n = parseInt(strOf(s).trim(), r | 0);
					if (Number.isNaN(n)) throw rt.makeException("java/lang/NumberFormatException", "For input string: " + s);
					return BigInt.asIntN(64, BigInt(n));
				},
				"toString()Ljava/lang/String;": function () { return String(this.value); },
				"toString(J)Ljava/lang/String;": function (v) { return String(v); },
				"toHexString(J)Ljava/lang/String;": function (v) { return BigInt.asUintN(64, v).toString(16); },
				"compare(JJ)I": function (a, b) { return a < b ? -1 : (a > b ? 1 : 0); },
				"compareTo(Ljava/lang/Long;)I": function (o) { return this.value < o.value ? -1 : (this.value > o.value ? 1 : 0); },
				"compareTo(Ljava/lang/Object;)I": function (o) { return this.value < o.value ? -1 : (this.value > o.value ? 1 : 0); },
				"max(JJ)J": function (a, b) { return a > b ? a : b; },
				"min(JJ)J": function (a, b) { return a < b ? a : b; },
				"sum(JJ)J": function (a, b) { return BigInt.asIntN(64, a + b); },
				"hashCode()I": function () { return Number(BigInt.asIntN(32, this.value ^ (BigInt.asUintN(64, this.value) >> 32n))); },
				"hashCode(J)I": function (v) { return Number(BigInt.asIntN(32, v ^ (BigInt.asUintN(64, v) >> 32n))); },
				"equals(Ljava/lang/Object;)Z": function (o) { return (o && o.__cls === "java/lang/Long" && o.value === this.value) ? 1 : 0; }
			}
		});

		const f32Buf = new ArrayBuffer(8);
		const f32View = new DataView(f32Buf);

		rt.registerNativeClass("java/lang/Float", {
			superName: "java/lang/Number",
			interfaces: ["java/lang/Comparable"],
			staticFields: { POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity, NaN: NaN, MAX_VALUE: 3.4028235e38, MIN_VALUE: 1.4e-45, TYPE: rt._makePrimitiveClass("F") },
			methods: {
				"<init>(F)V": function (v) { this.value = Math.fround(v); },
				"valueOf(F)Ljava/lang/Float;": function (v) { return makeBoxed("java/lang/Float", Math.fround(v)); },
				"valueOf(Ljava/lang/String;)Ljava/lang/Float;": function (s) { return makeBoxed("java/lang/Float", Math.fround(parseFloat(strOf(s)))); },
				"parseFloat(Ljava/lang/String;)F": function (s) {
					const n = parseFloat(strOf(s).trim());
					if (Number.isNaN(n) && strOf(s).trim() !== "NaN") throw rt.makeException("java/lang/NumberFormatException", s);
					return Math.fround(n);
				},
				"isNaN(F)Z": function (v) { return Number.isNaN(v) ? 1 : 0; },
				"isNaN()Z": function () { return Number.isNaN(this.value) ? 1 : 0; },
				"isInfinite(F)Z": function (v) { return (!Number.isFinite(v) && !Number.isNaN(v)) ? 1 : 0; },
				"isFinite(F)Z": function (v) { return Number.isFinite(v) ? 1 : 0; },
				"floatToIntBits(F)I": function (v) { if (Number.isNaN(v)) return 0x7FC00000; f32View.setFloat32(0, v, false); return f32View.getInt32(0, false); },
				"floatToRawIntBits(F)I": function (v) { f32View.setFloat32(0, v, false); return f32View.getInt32(0, false); },
				"intBitsToFloat(I)F": function (b) { f32View.setInt32(0, b | 0, false); return Math.fround(f32View.getFloat32(0, false)); },
				"compare(FF)I": function (a, b) { if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : 1; if (Number.isNaN(b)) return -1; return a < b ? -1 : (a > b ? 1 : 0); },
				"compareTo(Ljava/lang/Float;)I": function (o) { return rt.invokeStatic("java/lang/Float", "compare", "(FF)I", [this.value, o.value]); },
				"compareTo(Ljava/lang/Object;)I": function (o) { return rt.invokeStatic("java/lang/Float", "compare", "(FF)I", [this.value, o.value]); },
				"toString()Ljava/lang/String;": function () { return formatJavaFloat(this.value); },
				"toString(F)Ljava/lang/String;": function (v) { return formatJavaFloat(v); },
				"hashCode()I": function () { return rt.invokeStatic("java/lang/Float", "floatToIntBits", "(F)I", [this.value]); },
				"hashCode(F)I": function (v) { return rt.invokeStatic("java/lang/Float", "floatToIntBits", "(F)I", [v]); },
				"equals(Ljava/lang/Object;)Z": function (o) { return (o && o.__cls === "java/lang/Float" && (o.value === this.value || (Number.isNaN(o.value) && Number.isNaN(this.value)))) ? 1 : 0; }
			}
		});

		rt.registerNativeClass("java/lang/Double", {
			superName: "java/lang/Number",
			interfaces: ["java/lang/Comparable"],
			staticFields: { POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity, NaN: NaN, MAX_VALUE: Number.MAX_VALUE, MIN_VALUE: Number.MIN_VALUE, TYPE: rt._makePrimitiveClass("D") },
			methods: {
				"<init>(D)V": function (v) { this.value = Number(v); },
				"valueOf(D)Ljava/lang/Double;": function (v) { return makeBoxed("java/lang/Double", Number(v)); },
				"valueOf(Ljava/lang/String;)Ljava/lang/Double;": function (s) { return makeBoxed("java/lang/Double", parseFloat(strOf(s))); },
				"parseDouble(Ljava/lang/String;)D": function (s) {
					const n = parseFloat(strOf(s).trim());
					if (Number.isNaN(n) && strOf(s).trim() !== "NaN") throw rt.makeException("java/lang/NumberFormatException", s);
					return n;
				},
				"isNaN(D)Z": function (v) { return Number.isNaN(v) ? 1 : 0; },
				"isNaN()Z": function () { return Number.isNaN(this.value) ? 1 : 0; },
				"isInfinite(D)Z": function (v) { return (!Number.isFinite(v) && !Number.isNaN(v)) ? 1 : 0; },
				"isFinite(D)Z": function (v) { return Number.isFinite(v) ? 1 : 0; },
				"doubleToLongBits(D)J": function (v) {
					if (Number.isNaN(v)) return 0x7FF8000000000000n;
					f32View.setFloat64(0, v, false);
					return (BigInt(f32View.getInt32(0, false)) << 32n) | BigInt(f32View.getUint32(4, false));
				},
				"doubleToRawLongBits(D)J": function (v) {
					f32View.setFloat64(0, v, false);
					return (BigInt(f32View.getInt32(0, false)) << 32n) | BigInt(f32View.getUint32(4, false));
				},
				"longBitsToDouble(J)D": function (bits) {
					f32View.setInt32(0, Number(BigInt.asIntN(32, bits >> 32n)), false);
					f32View.setUint32(4, Number(BigInt.asUintN(32, bits)), false);
					return f32View.getFloat64(0, false);
				},
				"compare(DD)I": function (a, b) { if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : 1; if (Number.isNaN(b)) return -1; return a < b ? -1 : (a > b ? 1 : 0); },
				"compareTo(Ljava/lang/Double;)I": function (o) { return rt.invokeStatic("java/lang/Double", "compare", "(DD)I", [this.value, o.value]); },
				"compareTo(Ljava/lang/Object;)I": function (o) { return rt.invokeStatic("java/lang/Double", "compare", "(DD)I", [this.value, o.value]); },
				"toString()Ljava/lang/String;": function () { return formatJavaFloat(this.value); },
				"toString(D)Ljava/lang/String;": function (v) { return formatJavaFloat(v); },
				"hashCode()I": function () { const b = rt.invokeStatic("java/lang/Double", "doubleToLongBits", "(D)J", [this.value]); return Number(BigInt.asIntN(32, b ^ (BigInt.asUintN(64, b) >> 32n))); },
				"hashCode(D)I": function (v) { const b = rt.invokeStatic("java/lang/Double", "doubleToLongBits", "(D)J", [v]); return Number(BigInt.asIntN(32, b ^ (BigInt.asUintN(64, b) >> 32n))); },
				"equals(Ljava/lang/Object;)Z": function (o) { return (o && o.__cls === "java/lang/Double" && (o.value === this.value || (Number.isNaN(o.value) && Number.isNaN(this.value)))) ? 1 : 0; }
			}
		});

		// java/lang/Math & StrictMath
		const mathMethods = {
			"abs(I)I": function (a) { return a < 0 ? (-a | 0) : a; },
			"abs(J)J": function (a) { return a < 0n ? BigInt.asIntN(64, -a) : a; },
			"abs(F)F": function (a) { return Math.fround(Math.abs(a)); },
			"abs(D)D": function (a) { return Math.abs(a); },
			"min(II)I": function (a, b) { return a < b ? a : b; },
			"min(JJ)J": function (a, b) { return a < b ? a : b; },
			"min(FF)F": function (a, b) { return Math.fround(Math.min(a, b)); },
			"min(DD)D": function (a, b) { return Math.min(a, b); },
			"max(II)I": function (a, b) { return a > b ? a : b; },
			"max(JJ)J": function (a, b) { return a > b ? a : b; },
			"max(FF)F": function (a, b) { return Math.fround(Math.max(a, b)); },
			"max(DD)D": function (a, b) { return Math.max(a, b); },
			"clamp(JII)I": function (v, lo, hi) { const n = Number(v); return Math.min(hi, Math.max(lo, n)) | 0; },
			"clamp(JJJ)J": function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); },
			"clamp(FFF)F": function (v, lo, hi) { return Math.fround(Math.min(hi, Math.max(lo, v))); },
			"clamp(DDD)D": function (v, lo, hi) { return Math.min(hi, Math.max(lo, v)); },
			"floor(D)D": function (a) { return Math.floor(a); },
			"ceil(D)D": function (a) { return Math.ceil(a); },
			"round(F)I": function (a) { return Number.isNaN(a) ? 0 : f2i(Math.floor(a + 0.5)); },
			"round(D)J": function (a) { return Number.isNaN(a) ? 0n : f2l(Math.floor(a + 0.5)); },
			"rint(D)D": function (a) {
				if (!Number.isFinite(a) || a === 0) return a;
				const f = Math.floor(a);
				const d = a - f;
				if (d > 0.5) return f + 1;
				if (d < 0.5) return f;
				return (f % 2 === 0) ? f : f + 1;
			},
			"sqrt(D)D": function (a) { return Math.sqrt(a); },
			"cbrt(D)D": function (a) { return Math.cbrt(a); },
			"pow(DD)D": function (a, b) { return Math.pow(a, b); },
			"exp(D)D": function (a) { return Math.exp(a); },
			"log(D)D": function (a) { return Math.log(a); },
			"log10(D)D": function (a) { return Math.log10(a); },
			"log1p(D)D": function (a) { return Math.log1p(a); },
			"expm1(D)D": function (a) { return Math.expm1(a); },
			"sin(D)D": function (a) { return Math.sin(a); },
			"cos(D)D": function (a) { return Math.cos(a); },
			"tan(D)D": function (a) { return Math.tan(a); },
			"asin(D)D": function (a) { return Math.asin(a); },
			"acos(D)D": function (a) { return Math.acos(a); },
			"atan(D)D": function (a) { return Math.atan(a); },
			"atan2(DD)D": function (y, x) { return Math.atan2(y, x); },
			"sinh(D)D": function (a) { return Math.sinh(a); },
			"cosh(D)D": function (a) { return Math.cosh(a); },
			"tanh(D)D": function (a) { return Math.tanh(a); },
			"hypot(DD)D": function (a, b) { return Math.hypot(a, b); },
			"signum(F)F": function (a) { return Number.isNaN(a) ? NaN : Math.fround(Math.sign(a)); },
			"signum(D)D": function (a) { return Number.isNaN(a) ? NaN : Math.sign(a); },
			"copySign(FF)F": function (m, s) { return Math.fround(s < 0 || Object.is(s, -0) ? -Math.abs(m) : Math.abs(m)); },
			"copySign(DD)D": function (m, s) { return s < 0 || Object.is(s, -0) ? -Math.abs(m) : Math.abs(m); },
			"toRadians(D)D": function (deg) { return deg * (Math.PI / 180); },
			"toDegrees(D)D": function (rad) { return rad * (180 / Math.PI); },
			"random()D": function () { return Math.random(); },
			"floorDiv(II)I": function (x, y) { if (y === 0) throw rt.makeException("java/lang/ArithmeticException", "/ by zero"); return Math.floor(x / y) | 0; },
			"floorMod(II)I": function (x, y) { if (y === 0) throw rt.makeException("java/lang/ArithmeticException", "/ by zero"); return (((x % y) + y) % y) | 0; },
			"floorDiv(JJ)J": function (x, y) { if (y === 0n) throw rt.makeException("java/lang/ArithmeticException", "/ by zero"); let r = x / y; if ((x ^ y) < 0n && r * y !== x) r -= 1n; return r; },
			"floorMod(JJ)J": function (x, y) { if (y === 0n) throw rt.makeException("java/lang/ArithmeticException", "/ by zero"); let r = x % y; if ((x ^ y) < 0n && r !== 0n) r += y; return r; },
			"addExact(II)I": function (x, y) { const r = (x | 0) + (y | 0); if (r < -2147483648 || r > 2147483647) throw rt.makeException("java/lang/ArithmeticException", "integer overflow"); return r | 0; },
			"addExact(JJ)J": function (x, y) { const r = BigInt.asIntN(64, x + y); if (((x ^ r) & (y ^ r)) < 0n) throw rt.makeException("java/lang/ArithmeticException", "long overflow"); return r; },
			"subtractExact(II)I": function (x, y) { const r = (x | 0) - (y | 0); if (r < -2147483648 || r > 2147483647) throw rt.makeException("java/lang/ArithmeticException", "integer overflow"); return r | 0; },
			"subtractExact(JJ)J": function (x, y) { const r = BigInt.asIntN(64, x - y); if (((x ^ y) & (x ^ r)) < 0n) throw rt.makeException("java/lang/ArithmeticException", "long overflow"); return r; },
			"multiplyExact(II)I": function (x, y) { const r = (x | 0) * (y | 0); if (r < -2147483648 || r > 2147483647) throw rt.makeException("java/lang/ArithmeticException", "integer overflow"); return r | 0; },
			"multiplyExact(JJ)J": function (x, y) { const p = x * y; const r = BigInt.asIntN(64, p); if (r !== p) throw rt.makeException("java/lang/ArithmeticException", "long overflow"); return r; },
			"incrementExact(I)I": function (a) { if ((a | 0) === 2147483647) throw rt.makeException("java/lang/ArithmeticException", "integer overflow"); return ((a | 0) + 1) | 0; },
			"incrementExact(J)J": function (a) { if (a === 9223372036854775807n) throw rt.makeException("java/lang/ArithmeticException", "long overflow"); return a + 1n; },
			"decrementExact(I)I": function (a) { if ((a | 0) === -2147483648) throw rt.makeException("java/lang/ArithmeticException", "integer overflow"); return ((a | 0) - 1) | 0; },
			"decrementExact(J)J": function (a) { if (a === -9223372036854775808n) throw rt.makeException("java/lang/ArithmeticException", "long overflow"); return a - 1n; },
			"negateExact(I)I": function (a) { if ((a | 0) === -2147483648) throw rt.makeException("java/lang/ArithmeticException", "integer overflow"); return (-(a | 0)) | 0; },
			"negateExact(J)J": function (a) { if (a === -9223372036854775808n) throw rt.makeException("java/lang/ArithmeticException", "long overflow"); return -a; },
			"toIntExact(J)I": function (v) { if (v < -2147483648n || v > 2147483647n) throw rt.makeException("java/lang/ArithmeticException", "integer overflow"); return Number(v) | 0; },
			"fma(DDD)D": function (a, b, c) { return a * b + c; },
			"fma(FFF)F": function (a, b, c) { return Math.fround(a * b + c); }
		};
		rt.registerNativeClass("java/lang/Math", { superName: "java/lang/Object", staticFields: { PI: Math.PI, E: Math.E }, methods: mathMethods });
		rt.registerNativeClass("java/lang/StrictMath", { superName: "java/lang/Object", staticFields: { PI: Math.PI, E: Math.E }, methods: Object.assign({}, mathMethods) });

		// java/io/PrintStream & java/lang/System
		rt.registerNativeClass("java/io/PrintStream", {
			superName: "java/lang/Object",
			methods: {
				"println": function (v) {
					const fn = this._isErr ? console.warn : console.log;
					fn("[JVM]", arguments.length === 0 ? "" : rt.jvmToString(v, "Ljava/lang/Object;"));
				},
				"print": function (v) {
					const fn = this._isErr ? console.warn : console.log;
					fn("[JVM]", arguments.length === 0 ? "" : rt.jvmToString(v, "Ljava/lang/Object;"));
				},
				"printf": function (fmt, args) {
					const fn = this._isErr ? console.warn : console.log;
					fn("[JVM]", formatJavaPrintf(rt, strOf(fmt), args || []));
					return this;
				},
				"flush()V": function () {},
				"close()V": function () {}
			}
		});

		const sysOut = { __cls: "java/io/PrintStream", _isErr: false };
		const sysErr = { __cls: "java/io/PrintStream", _isErr: true };
		rt.registerNativeClass("java/lang/System", {
			superName: "java/lang/Object",
			staticFields: { out: sysOut, err: sysErr },
			methods: {
				"currentTimeMillis()J": function () { return BigInt(Date.now()); },
				"nanoTime()J": function () {
					const ms = typeof performance !== "undefined" ? performance.now() : Date.now();
					return BigInt(Math.round(ms * 1000000));
				},
				"arraycopy(Ljava/lang/Object;ILjava/lang/Object;II)V": function (src, srcPos, dst, dstPos, length) {
					if (src == null || dst == null) throw rt.makeException("java/lang/NullPointerException", "arraycopy null");
					const len = length | 0;
					if (len <= 0) return;
					const sPos = srcPos | 0;
					const dPos = dstPos | 0;
					if (ArrayBuffer.isView(src) && ArrayBuffer.isView(dst) && src.constructor === dst.constructor && sPos >= 0 && dPos >= 0 && sPos + len <= src.length && dPos + len <= dst.length) {
						if (src === dst) {
							dst.copyWithin(dPos, sPos, sPos + len);
						} else {
							dst.set(src.subarray(sPos, sPos + len), dPos);
						}
						return;
					}
					if (src === dst && dPos > sPos) {
						for (let i = len - 1; i >= 0; i--) dst[dPos + i] = src[sPos + i];
					} else {
						for (let i = 0; i < len; i++) dst[dPos + i] = src[sPos + i];
					}
				},
				"identityHashCode(Ljava/lang/Object;)I": function (o) { return rt._identityHash(o); },
				"lineSeparator()Ljava/lang/String;": function () { return "\n"; },
				"getProperty(Ljava/lang/String;)Ljava/lang/String;": function (k) {
					const key = strOf(k);
					if (key === "os.name") return "Linux";
					if (key === "java.version") return "21.0.0";
					if (key === "file.separator") return "/";
					if (key === "line.separator") return "\n";
					return null;
				},
				"getProperty(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;": function (k, def) {
					const v = rt.invokeStatic("java/lang/System", "getProperty", "(Ljava/lang/String;)Ljava/lang/String;", [k]);
					return v != null ? v : def;
				},
				"getenv(Ljava/lang/String;)Ljava/lang/String;": function () { return null; },
				"gc()V": function () {}
			}
		});

		// java/util/Objects
		rt.registerNativeClass("java/util/Objects", {
			superName: "java/lang/Object",
			methods: {
				"equals(Ljava/lang/Object;Ljava/lang/Object;)Z": function (a, b) { return jvmEquals(a, b) ? 1 : 0; },
				"deepEquals(Ljava/lang/Object;Ljava/lang/Object;)Z": function (a, b) { return jvmEquals(a, b) ? 1 : 0; },
				"hashCode(Ljava/lang/Object;)I": function (o) { return jvmHashCode(o); },
				"hash([Ljava/lang/Object;)I": function (arr) {
					if (!arr) return 0;
					let h = 1;
					for (let i = 0; i < arr.length; i++) h = (Math.imul(31, h) + jvmHashCode(arr[i])) | 0;
					return h;
				},
				"toString(Ljava/lang/Object;)Ljava/lang/String;": function (o) { return rt.jvmToString(o, "Ljava/lang/Object;"); },
				"toString(Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/String;": function (o, def) { return o == null ? def : rt.jvmToString(o, "Ljava/lang/Object;"); },
				"requireNonNull(Ljava/lang/Object;)Ljava/lang/Object;": function (o) { if (o == null) throw rt.makeException("java/lang/NullPointerException", null); return o; },
				"requireNonNull(Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/Object;": function (o, msg) { if (o == null) throw rt.makeException("java/lang/NullPointerException", strOf(msg)); return o; },
				"requireNonNull(Ljava/lang/Object;Ljava/util/function/Supplier;)Ljava/lang/Object;": function (o, sup) {
					if (o == null) {
						const m = sup ? rt.invokeInterface(sup, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", []) : null;
						throw rt.makeException("java/lang/NullPointerException", m == null ? null : strOf(m));
					}
					return o;
				},
				"requireNonNullElse(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (a, b) { return a != null ? a : b; },
				"isNull(Ljava/lang/Object;)Z": function (o) { return o == null ? 1 : 0; },
				"nonNull(Ljava/lang/Object;)Z": function (o) { return o != null ? 1 : 0; }
			}
		});

		// java/util/Arrays
		rt.registerNativeClass("java/util/Arrays", {
			superName: "java/lang/Object",
			methods: {
				"copyOf": function (arr, newLen) {
					if (!arr) throw rt.makeException("java/lang/NullPointerException", null);
					const n = Math.max(0, newLen | 0);
					if (ArrayBuffer.isView(arr)) {
						const out = new arr.constructor(n);
						out.set(arr.subarray(0, Math.min(arr.length, n)));
						out.__cls = arr.__cls;
						out.__elemType = arr.__elemType;
						return out;
					}
					const out = new Array(n).fill(null);
					for (let i = 0; i < Math.min(arr.length, n); i++) out[i] = arr[i];
					out.__cls = arr.__cls || "[Ljava/lang/Object;";
					out.__elemType = arr.__elemType;
					return out;
				},
				"copyOfRange": function (arr, from, to) {
					const f = from | 0;
					const n = Math.max(0, (to | 0) - f);
					if (ArrayBuffer.isView(arr)) {
						const out = new arr.constructor(n);
						if (n > 0 && f >= 0 && f < arr.length) {
							out.set(arr.subarray(f, Math.min(arr.length, f + n)), 0);
						}
						out.__cls = arr.__cls;
						out.__elemType = arr.__elemType;
						return out;
					}
					const out = new Array(n).fill(null);
					for (let i = 0; i < n && f + i < arr.length; i++) out[i] = arr[f + i];
					out.__cls = arr.__cls || "[Ljava/lang/Object;";
					out.__elemType = arr.__elemType;
					return out;
				},
				"fill": function (arr, a, b, c) {
					if (!arr) throw rt.makeException("java/lang/NullPointerException", null);
					if (arguments.length === 2) {
						arr.fill(a);
					} else {
						const s = a | 0, e = b | 0;
						if (s < e) arr.fill(c, s, e);
					}
				},
				"equals": function (a, b) {
					if (a === b) return 1;
					if (!a || !b || a.length !== b.length) return 0;
					for (let i = 0; i < a.length; i++) {
						if (!jvmEquals(a[i], b[i])) return 0;
					}
					return 1;
				},
				"hashCode": function (arr) {
					if (!arr) return 0;
					let h = 1;
					for (let i = 0; i < arr.length; i++) h = (Math.imul(31, h) + jvmHashCode(arr[i])) | 0;
					return h;
				},
				"toString": function (arr) {
					if (!arr) return "null";
					const parts = [];
					for (let i = 0; i < arr.length; i++) parts.push(rt.jvmToString(arr[i], "Ljava/lang/Object;"));
					return "[" + parts.join(", ") + "]";
				},
				"deepToString([Ljava/lang/Object;)Ljava/lang/String;": function (arr) {
					return rt.invokeStatic("java/util/Arrays", "toString", "([Ljava/lang/Object;)Ljava/lang/String;", [arr]);
				},
				"asList([Ljava/lang/Object;)Ljava/util/List;": function (arr) {
					return makeListObj(arr ? Array.from(arr) : []);
				},
				"sort": function (arr, cmp) {
					if (!arr) return;
					if (ArrayBuffer.isView(arr)) {
						arr.sort();
					} else if (cmp) {
						arr.sort(function (x, y) {
							return rt.invokeInterface(cmp, "java/util/Comparator", "compare", "(Ljava/lang/Object;Ljava/lang/Object;)I", [x, y]) | 0;
						});
					} else {
						arr.sort(function (x, y) {
							if (x === y) return 0;
							if (x == null) return -1;
							if (y == null) return 1;
							if (typeof x === "string" && typeof y === "string") return x < y ? -1 : 1;
							return rt.invokeVirtual(x, "compareTo", "(Ljava/lang/Object;)I", [y]) | 0;
						});
					}
				}
			}
		});

		// java/util/Comparator
		function naturalCmp(x, y) {
			if (x === y) return 0;
			if (x == null) return -1;
			if (y == null) return 1;
			if (typeof x === "string" && typeof y === "string") return x < y ? -1 : 1;
			if (typeof x === "number" && typeof y === "number") return x < y ? -1 : (x > y ? 1 : 0);
			if (typeof x === "bigint" && typeof y === "bigint") return x < y ? -1 : (x > y ? 1 : 0);
			return rt.invokeVirtual(x, "compareTo", "(Ljava/lang/Object;)I", [y]) | 0;
		}
		function makeComparator(fn) {
			return {
				__cls: "java/util/Comparator",
				_cmpFn: fn,
				__samMethodMap: {
					"compare(Ljava/lang/Object;Ljava/lang/Object;)I": fn,
					"compare": fn
				}
			};
		}
		function invokeComparator(cmp, a, b) {
			if (!cmp) return naturalCmp(a, b);
			if (cmp._cmpFn) return cmp._cmpFn(a, b) | 0;
			return rt.invokeInterface(cmp, "java/util/Comparator", "compare", "(Ljava/lang/Object;Ljava/lang/Object;)I", [a, b]) | 0;
		}
		rt.registerNativeClass("java/util/Comparator", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"compare(Ljava/lang/Object;Ljava/lang/Object;)I": function (a, b) {
					return this._cmpFn ? (this._cmpFn(a, b) | 0) : naturalCmp(a, b);
				},
				"reversed()Ljava/util/Comparator;": function () {
					const self = this;
					return makeComparator(function (a, b) { return invokeComparator(self, b, a); });
				},
				"thenComparing(Ljava/util/Comparator;)Ljava/util/Comparator;": function (other) {
					const self = this;
					return makeComparator(function (a, b) {
						const r = invokeComparator(self, a, b);
						return r !== 0 ? r : invokeComparator(other, a, b);
					});
				},
				"thenComparing(Ljava/util/function/Function;)Ljava/util/Comparator;": function (keyEx) {
					const self = this;
					return makeComparator(function (a, b) {
						const r = invokeComparator(self, a, b);
						if (r !== 0) return r;
						return naturalCmp(
							rt.invokeInterface(keyEx, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [a]),
							rt.invokeInterface(keyEx, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [b])
						);
					});
				},
				"thenComparing(Ljava/util/function/Function;Ljava/util/Comparator;)Ljava/util/Comparator;": function (keyEx, keyCmp) {
					const self = this;
					return makeComparator(function (a, b) {
						const r = invokeComparator(self, a, b);
						if (r !== 0) return r;
						return invokeComparator(
							keyCmp,
							rt.invokeInterface(keyEx, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [a]),
							rt.invokeInterface(keyEx, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [b])
						);
					});
				},
				"thenComparingInt(Ljava/util/function/ToIntFunction;)Ljava/util/Comparator;": function (fn) {
					const self = this;
					return makeComparator(function (a, b) {
						const r = invokeComparator(self, a, b);
						if (r !== 0) return r;
						const ka = rt.invokeInterface(fn, "java/util/function/ToIntFunction", "applyAsInt", "(Ljava/lang/Object;)I", [a]) | 0;
						const kb = rt.invokeInterface(fn, "java/util/function/ToIntFunction", "applyAsInt", "(Ljava/lang/Object;)I", [b]) | 0;
						return ka < kb ? -1 : (ka > kb ? 1 : 0);
					});
				},
				"thenComparingLong(Ljava/util/function/ToLongFunction;)Ljava/util/Comparator;": function (fn) {
					const self = this;
					return makeComparator(function (a, b) {
						const r = invokeComparator(self, a, b);
						if (r !== 0) return r;
						const ka = rt.invokeInterface(fn, "java/util/function/ToLongFunction", "applyAsLong", "(Ljava/lang/Object;)J", [a]);
						const kb = rt.invokeInterface(fn, "java/util/function/ToLongFunction", "applyAsLong", "(Ljava/lang/Object;)J", [b]);
						return ka < kb ? -1 : (ka > kb ? 1 : 0);
					});
				},
				"thenComparingDouble(Ljava/util/function/ToDoubleFunction;)Ljava/util/Comparator;": function (fn) {
					const self = this;
					return makeComparator(function (a, b) {
						const r = invokeComparator(self, a, b);
						if (r !== 0) return r;
						const ka = rt.invokeInterface(fn, "java/util/function/ToDoubleFunction", "applyAsDouble", "(Ljava/lang/Object;)D", [a]);
						const kb = rt.invokeInterface(fn, "java/util/function/ToDoubleFunction", "applyAsDouble", "(Ljava/lang/Object;)D", [b]);
						return ka < kb ? -1 : (ka > kb ? 1 : 0);
					});
				},
				"naturalOrder()Ljava/util/Comparator;": function () { return makeComparator(naturalCmp); },
				"reverseOrder()Ljava/util/Comparator;": function () { return makeComparator(function (a, b) { return naturalCmp(b, a); }); },
				"nullsFirst(Ljava/util/Comparator;)Ljava/util/Comparator;": function (cmp) {
					return makeComparator(function (a, b) {
						if (a == null) return b == null ? 0 : -1;
						if (b == null) return 1;
						return cmp ? invokeComparator(cmp, a, b) : 0;
					});
				},
				"nullsLast(Ljava/util/Comparator;)Ljava/util/Comparator;": function (cmp) {
					return makeComparator(function (a, b) {
						if (a == null) return b == null ? 0 : 1;
						if (b == null) return -1;
						return cmp ? invokeComparator(cmp, a, b) : 0;
					});
				},
				"comparing(Ljava/util/function/Function;)Ljava/util/Comparator;": function (keyEx) {
					return makeComparator(function (a, b) {
						return naturalCmp(
							rt.invokeInterface(keyEx, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [a]),
							rt.invokeInterface(keyEx, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [b])
						);
					});
				},
				"comparing(Ljava/util/function/Function;Ljava/util/Comparator;)Ljava/util/Comparator;": function (keyEx, keyCmp) {
					return makeComparator(function (a, b) {
						return invokeComparator(
							keyCmp,
							rt.invokeInterface(keyEx, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [a]),
							rt.invokeInterface(keyEx, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [b])
						);
					});
				},
				"comparingInt(Ljava/util/function/ToIntFunction;)Ljava/util/Comparator;": function (fn) {
					return makeComparator(function (a, b) {
						const ka = rt.invokeInterface(fn, "java/util/function/ToIntFunction", "applyAsInt", "(Ljava/lang/Object;)I", [a]) | 0;
						const kb = rt.invokeInterface(fn, "java/util/function/ToIntFunction", "applyAsInt", "(Ljava/lang/Object;)I", [b]) | 0;
						return ka < kb ? -1 : (ka > kb ? 1 : 0);
					});
				},
				"comparingLong(Ljava/util/function/ToLongFunction;)Ljava/util/Comparator;": function (fn) {
					return makeComparator(function (a, b) {
						const ka = rt.invokeInterface(fn, "java/util/function/ToLongFunction", "applyAsLong", "(Ljava/lang/Object;)J", [a]);
						const kb = rt.invokeInterface(fn, "java/util/function/ToLongFunction", "applyAsLong", "(Ljava/lang/Object;)J", [b]);
						return ka < kb ? -1 : (ka > kb ? 1 : 0);
					});
				},
				"comparingDouble(Ljava/util/function/ToDoubleFunction;)Ljava/util/Comparator;": function (fn) {
					return makeComparator(function (a, b) {
						const ka = rt.invokeInterface(fn, "java/util/function/ToDoubleFunction", "applyAsDouble", "(Ljava/lang/Object;)D", [a]);
						const kb = rt.invokeInterface(fn, "java/util/function/ToDoubleFunction", "applyAsDouble", "(Ljava/lang/Object;)D", [b]);
						return ka < kb ? -1 : (ka > kb ? 1 : 0);
					});
				}
			}
		});

		// java/util/Iterator
		rt.registerNativeClass("java/util/Iterator", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"hasNext()Z": function () { return this._idx < this._items.length ? 1 : 0; },
				"next()Ljava/lang/Object;": function () {
					if (this._idx >= this._items.length) throw rt.makeException("java/util/NoSuchElementException", null);
					return this._items[this._idx++];
				},
				"remove()V": function () {
					if (this._idx > 0 && this._backing) {
						this._backing.splice(--this._idx, 1);
						if (this._owner && typeof this._owner._idxCount === "number") {
							this._owner._idxCount = -1;
						}
					}
				}
			}
		});

		function makeIterator(items, backing, owner) {
			return { __cls: "java/util/Iterator", _items: items, _backing: backing || null, _owner: owner || null, _idx: 0 };
		}

		// O(1) hybrid hash-bucket helpers for Set and Map (preserves _items/_entries array contract!)
		function isPrimKey(k) {
			return k === null || k === undefined || typeof k !== "object";
		}
		function normPrimKey(k) {
			return k === 0 ? 0 : (k === undefined ? null : k);
		}
		function ensureSetIndex(s) {
			if (!s._items) s._items = [];
			if (s._pset && s._idxCount === s._items.length) return;
			const pset = new Set();
			const omap = new Map();
			const arr = s._items;
			for (let i = 0; i < arr.length; i++) {
				const v = arr[i];
				if (isPrimKey(v)) {
					pset.add(normPrimKey(v));
				} else {
					const h = jvmHashCode(v);
					const b = omap.get(h);
					if (b === undefined) omap.set(h, v);
					else if (Array.isArray(b)) b.push(v);
					else omap.set(h, [b, v]);
				}
			}
			s._pset = pset;
			s._omap = omap;
			s._idxCount = arr.length;
		}
		function setHasItem(s, o) {
			ensureSetIndex(s);
			if (isPrimKey(o)) return s._pset.has(normPrimKey(o));
			const b = s._omap.get(jvmHashCode(o));
			if (b === undefined) return false;
			if (!Array.isArray(b)) return jvmEquals(b, o);
			for (let i = 0; i < b.length; i++) if (jvmEquals(b[i], o)) return true;
			return false;
		}
		function setAddItem(s, o) {
			ensureSetIndex(s);
			if (isPrimKey(o)) {
				const pk = normPrimKey(o);
				if (s._pset.has(pk)) return 0;
				s._pset.add(pk);
				s._items.push(o);
				s._idxCount = s._items.length;
				return 1;
			}
			const h = jvmHashCode(o);
			const b = s._omap.get(h);
			if (b === undefined) {
				s._omap.set(h, o);
			} else if (Array.isArray(b)) {
				for (let i = 0; i < b.length; i++) if (jvmEquals(b[i], o)) return 0;
				b.push(o);
			} else {
				if (jvmEquals(b, o)) return 0;
				s._omap.set(h, [b, o]);
			}
			s._items.push(o);
			s._idxCount = s._items.length;
			return 1;
		}
		function setRemoveItem(s, o) {
			if (!setHasItem(s, o)) return 0;
			const arr = s._items;
			for (let i = 0; i < arr.length; i++) {
				if (jvmEquals(arr[i], o)) {
					arr.splice(i, 1);
					break;
				}
			}
			s._idxCount = -1;
			return 1;
		}

		function ensureMapIndex(m) {
			if (!m._entries) m._entries = [];
			if (m._pmap && m._idxCount === m._entries.length) return;
			const pmap = new Map();
			const omap = new Map();
			const arr = m._entries;
			for (let i = 0; i < arr.length; i++) {
				const e = arr[i];
				const k = e[0];
				if (isPrimKey(k)) {
					pmap.set(normPrimKey(k), e);
				} else {
					const h = jvmHashCode(k);
					const b = omap.get(h);
					if (b === undefined) omap.set(h, e);
					else if (Array.isArray(b) && Array.isArray(b[0])) b.push(e);
					else omap.set(h, [b, e]);
				}
			}
			m._pmap = pmap;
			m._omap = omap;
			m._idxCount = arr.length;
		}
		function mapFindEntry(m, k) {
			ensureMapIndex(m);
			if (isPrimKey(k)) return m._pmap.get(normPrimKey(k)) || null;
			const b = m._omap.get(jvmHashCode(k));
			if (b === undefined) return null;
			if (!Array.isArray(b[0])) return jvmEquals(b[0], k) ? b : null;
			for (let i = 0; i < b.length; i++) if (jvmEquals(b[i][0], k)) return b[i];
			return null;
		}
		function mapPutEntry(m, k, v) {
			const existing = mapFindEntry(m, k);
			if (existing) {
				const old = existing[1];
				existing[1] = v;
				return old;
			}
			const e = [k, v];
			m._entries.push(e);
			if (isPrimKey(k)) {
				m._pmap.set(normPrimKey(k), e);
			} else {
				const h = jvmHashCode(k);
				const b = m._omap.get(h);
				if (b === undefined) m._omap.set(h, e);
				else if (Array.isArray(b[0])) b.push(e);
				else m._omap.set(h, [b, e]);
			}
			m._idxCount = m._entries.length;
			return null;
		}
		function mapRemoveEntry(m, k) {
			const existing = mapFindEntry(m, k);
			if (!existing) return null;
			const old = existing[1];
			const arr = m._entries;
			const idx = arr.indexOf(existing);
			if (idx >= 0) arr.splice(idx, 1);
			if (isPrimKey(k)) {
				m._pmap.delete(normPrimKey(k));
				m._idxCount = arr.length;
			} else {
				m._idxCount = -1;
			}
			return old;
		}

		// java/util/List & ArrayList & LinkedList
		const listMethods = {
			"<init>()V": function () { this._items = []; },
			"<init>(I)V": function () { this._items = []; },
			"<init>(Ljava/util/Collection;)V": function (col) {
				this._items = [];
				if (col) rt.invokeVirtual(this, "addAll", "(Ljava/util/Collection;)Z", [col]);
			},
			"size()I": function () { return (this._items || []).length | 0; },
			"isEmpty()Z": function () { return (this._items || []).length === 0 ? 1 : 0; },
			"add(Ljava/lang/Object;)Z": function (v) { if (!this._items) this._items = []; this._items.push(v); return 1; },
			"add(ILjava/lang/Object;)V": function (i, v) { if (!this._items) this._items = []; this._items.splice(i | 0, 0, v); },
			"addAll(Ljava/util/Collection;)Z": function (col) {
				if (!this._items) this._items = [];
				if (!col) return 0;
				if (col._items) {
					for (let i = 0; i < col._items.length; i++) this._items.push(col._items[i]);
					return col._items.length > 0 ? 1 : 0;
				}
				const it = rt.invokeInterface(col, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
				let changed = 0;
				while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", [])) {
					this._items.push(rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", []));
					changed = 1;
				}
				return changed;
			},
			"addAll(ILjava/util/Collection;)Z": function (idx, col) {
				if (!this._items) this._items = [];
				if (!col) return 0;
				const added = [];
				if (col._items) {
					for (let i = 0; i < col._items.length; i++) added.push(col._items[i]);
				} else {
					const it = rt.invokeInterface(col, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
					while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", [])) {
						added.push(rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", []));
					}
				}
				if (added.length === 0) return 0;
				this._items.splice.apply(this._items, [idx | 0, 0].concat(added));
				return 1;
			},
			"get(I)Ljava/lang/Object;": function (i) {
				const arr = this._items || [];
				if (i < 0 || i >= arr.length) throw rt.makeException("java/lang/IndexOutOfBoundsException", "Index: " + i);
				return arr[i];
			},
			"set(ILjava/lang/Object;)Ljava/lang/Object;": function (i, v) {
				const arr = this._items || [];
				const prev = arr[i];
				arr[i] = v;
				return prev === undefined ? null : prev;
			},
			"remove(I)Ljava/lang/Object;": function (i) {
				const arr = this._items || [];
				return arr.splice(i | 0, 1)[0];
			},
			"remove(Ljava/lang/Object;)Z": function (o) {
				const arr = this._items || [];
				for (let i = 0; i < arr.length; i++) {
					if (jvmEquals(arr[i], o)) { arr.splice(i, 1); return 1; }
				}
				return 0;
			},
			"removeIf(Ljava/util/function/Predicate;)Z": function (pred) {
				const arr = this._items || [];
				let changed = 0;
				let w = 0;
				for (let i = 0; i < arr.length; i++) {
					if (rt.invokeInterface(pred, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", [arr[i]])) {
						changed = 1;
					} else {
						arr[w++] = arr[i];
					}
				}
				arr.length = w;
				return changed;
			},
			"contains(Ljava/lang/Object;)Z": function (o) {
				const arr = this._items || [];
				for (let i = 0; i < arr.length; i++) if (jvmEquals(arr[i], o)) return 1;
				return 0;
			},
			"containsAll(Ljava/util/Collection;)Z": function (col) {
				if (!col) return 1;
				const it = rt.invokeInterface(col, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
				while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", [])) {
					if (!rt.invokeVirtual(this, "contains", "(Ljava/lang/Object;)Z", [rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", [])])) return 0;
				}
				return 1;
			},
			"indexOf(Ljava/lang/Object;)I": function (o) {
				const arr = this._items || [];
				for (let i = 0; i < arr.length; i++) if (jvmEquals(arr[i], o)) return i;
				return -1;
			},
			"lastIndexOf(Ljava/lang/Object;)I": function (o) {
				const arr = this._items || [];
				for (let i = arr.length - 1; i >= 0; i--) if (jvmEquals(arr[i], o)) return i;
				return -1;
			},
			"subList(II)Ljava/util/List;": function (from, to) {
				return makeListObj((this._items || []).slice(from | 0, to | 0));
			},
			"sort(Ljava/util/Comparator;)V": function (cmp) {
				if (!this._items) return;
				this._items.sort(function (a, b) { return invokeComparator(cmp, a, b); });
			},
			"replaceAll(Ljava/util/function/UnaryOperator;)V": function (op) {
				const arr = this._items || [];
				for (let i = 0; i < arr.length; i++) {
					arr[i] = rt.invokeInterface(op, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [arr[i]]);
				}
			},
			"clear()V": function () { this._items = []; },
			"getFirst()Ljava/lang/Object;": function () { const a = this._items || []; return a.length ? a[0] : null; },
			"getLast()Ljava/lang/Object;": function () { const a = this._items || []; return a.length ? a[a.length - 1] : null; },
			"addFirst(Ljava/lang/Object;)V": function (v) { if (!this._items) this._items = []; this._items.unshift(v); },
			"addLast(Ljava/lang/Object;)V": function (v) { if (!this._items) this._items = []; this._items.push(v); },
			"removeFirst()Ljava/lang/Object;": function () { const a = this._items || []; return a.length ? a.shift() : null; },
			"removeLast()Ljava/lang/Object;": function () { const a = this._items || []; return a.length ? a.pop() : null; },
			"reversed()Ljava/util/List;": function () { return makeListObj((this._items || []).slice().reverse()); },
			"iterator()Ljava/util/Iterator;": function () { const a = this._items || []; return makeIterator(a, a, this); },
			"forEach(Ljava/util/function/Consumer;)V": function (fn) {
				const arr = this._items || [];
				for (let i = 0; i < arr.length; i++) {
					rt.invokeInterface(fn, "java/util/function/Consumer", "accept", "(Ljava/lang/Object;)V", [arr[i]]);
				}
			},
			"toArray()[Ljava/lang/Object;": function () {
				const out = (this._items || []).slice();
				out.__cls = "[Ljava/lang/Object;";
				return out;
			},
			"toArray([Ljava/lang/Object;)[Ljava/lang/Object;": function (target) {
				const src = this._items || [];
				const out = src.slice();
				out.__cls = (target && target.__cls) || "[Ljava/lang/Object;";
				return out;
			},
			"toString()Ljava/lang/String;": function () {
				const arr = this._items || [];
				return "[" + arr.map(function (x) { return rt.jvmToString(x, "Ljava/lang/Object;"); }).join(", ") + "]";
			},
			"equals(Ljava/lang/Object;)Z": function (o) {
				if (this === o) return 1;
				if (!o || !o._items || (this._items || []).length !== o._items.length) return 0;
				const a = this._items || [];
				for (let i = 0; i < a.length; i++) if (!jvmEquals(a[i], o._items[i])) return 0;
				return 1;
			},
			"hashCode()I": function () {
				const a = this._items || [];
				let h = 1;
				for (let i = 0; i < a.length; i++) h = (Math.imul(31, h) + jvmHashCode(a[i])) | 0;
				return h;
			},
			"of": function () {
				if (arguments.length === 1 && Array.isArray(arguments[0])) return makeListObj(arguments[0]);
				return makeListObj(Array.prototype.slice.call(arguments));
			},
			"copyOf(Ljava/util/Collection;)Ljava/util/List;": function (col) {
				const out = makeListObj([]);
				rt.invokeVirtual(out, "addAll", "(Ljava/util/Collection;)Z", [col]);
				return out;
			}
		};
		rt.registerNativeClass("java/util/List", { superName: "java/lang/Object", isInterface: true, interfaces: ["java/util/Collection", "java/lang/Iterable"], methods: listMethods });
		rt.registerNativeClass("java/util/ArrayList", { superName: "java/lang/Object", interfaces: ["java/util/List", "java/util/Collection", "java/lang/Iterable"], ctor: function () { this._items = []; }, methods: Object.assign({}, listMethods) });
		rt.registerNativeClass("java/util/LinkedList", { superName: "java/lang/Object", interfaces: ["java/util/List", "java/util/Collection", "java/lang/Iterable"], ctor: function () { this._items = []; }, methods: Object.assign({}, listMethods) });

		// java/util/Set & HashSet & LinkedHashSet (O(1) hybrid hash-indexed)
		const setMethods = {
			"<init>()V": function () { this._items = []; this._idxCount = -1; },
			"<init>(I)V": function () { this._items = []; this._idxCount = -1; },
			"<init>(IF)V": function () { this._items = []; this._idxCount = -1; },
			"<init>(Ljava/util/Collection;)V": function (col) {
				this._items = [];
				this._idxCount = -1;
				if (col) rt.invokeVirtual(this, "addAll", "(Ljava/util/Collection;)Z", [col]);
			},
			"size()I": function () { return (this._items || []).length | 0; },
			"isEmpty()Z": function () { return (this._items || []).length === 0 ? 1 : 0; },
			"contains(Ljava/lang/Object;)Z": function (o) {
				return setHasItem(this, o) ? 1 : 0;
			},
			"containsAll(Ljava/util/Collection;)Z": listMethods["containsAll(Ljava/util/Collection;)Z"],
			"add(Ljava/lang/Object;)Z": function (o) {
				return setAddItem(this, o);
			},
			"addAll(Ljava/util/Collection;)Z": function (col) {
				if (!col) return 0;
				let changed = 0;
				if (col._items) {
					for (let i = 0; i < col._items.length; i++) if (setAddItem(this, col._items[i])) changed = 1;
					return changed;
				}
				const it = rt.invokeInterface(col, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
				while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", [])) {
					if (setAddItem(this, rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", []))) changed = 1;
				}
				return changed;
			},
			"remove(Ljava/lang/Object;)Z": function (o) {
				return setRemoveItem(this, o);
			},
			"removeAll(Ljava/util/Collection;)Z": function (col) {
				if (!col) return 0;
				let changed = 0;
				const it = rt.invokeInterface(col, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
				while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", [])) {
					if (setRemoveItem(this, rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", []))) changed = 1;
				}
				return changed;
			},
			"retainAll(Ljava/util/Collection;)Z": function (col) {
				const arr = this._items || [];
				let changed = 0;
				let w = 0;
				for (let i = 0; i < arr.length; i++) {
					if (col && rt.invokeInterface(col, "java/util/Collection", "contains", "(Ljava/lang/Object;)Z", [arr[i]])) {
						arr[w++] = arr[i];
					} else {
						changed = 1;
					}
				}
				if (changed) { arr.length = w; this._idxCount = -1; }
				return changed;
			},
			"removeIf(Ljava/util/function/Predicate;)Z": function (pred) {
				const changed = listMethods["removeIf(Ljava/util/function/Predicate;)Z"].call(this, pred);
				if (changed) this._idxCount = -1;
				return changed;
			},
			"clear()V": function () { this._items = []; this._pset = null; this._omap = null; this._idxCount = -1; },
			"getFirst()Ljava/lang/Object;": function () { const a = this._items || []; return a.length ? a[0] : null; },
			"getLast()Ljava/lang/Object;": function () { const a = this._items || []; return a.length ? a[a.length - 1] : null; },
			"addFirst(Ljava/lang/Object;)V": function (v) { if (!this._items) this._items = []; this._items.unshift(v); this._idxCount = -1; },
			"addLast(Ljava/lang/Object;)V": function (v) { setAddItem(this, v); },
			"removeFirst()Ljava/lang/Object;": function () { const a = this._items || []; this._idxCount = -1; return a.length ? a.shift() : null; },
			"removeLast()Ljava/lang/Object;": function () { const a = this._items || []; this._idxCount = -1; return a.length ? a.pop() : null; },
			"reversed()Ljava/util/List;": function () { return makeListObj((this._items || []).slice().reverse()); },
			"iterator()Ljava/util/Iterator;": function () { const a = this._items || []; return makeIterator(a, a, this); },
			"forEach(Ljava/util/function/Consumer;)V": listMethods["forEach(Ljava/util/function/Consumer;)V"],
			"toArray()[Ljava/lang/Object;": listMethods["toArray()[Ljava/lang/Object;"],
			"toArray([Ljava/lang/Object;)[Ljava/lang/Object;": listMethods["toArray([Ljava/lang/Object;)[Ljava/lang/Object;"],
			"toString()Ljava/lang/String;": listMethods["toString()Ljava/lang/String;"],
			"equals(Ljava/lang/Object;)Z": function (o) {
				if (this === o) return 1;
				if (!o || !o._items || (this._items || []).length !== o._items.length) return 0;
				const a = this._items || [];
				for (let i = 0; i < a.length; i++) if (!setHasItem(o, a[i])) return 0;
				return 1;
			},
			"hashCode()I": function () {
				const a = this._items || [];
				let h = 0;
				for (let i = 0; i < a.length; i++) h = (h + jvmHashCode(a[i])) | 0;
				return h;
			},
			"of": function () {
				if (arguments.length === 1 && Array.isArray(arguments[0])) return makeSetObj(arguments[0]);
				return makeSetObj(Array.prototype.slice.call(arguments));
			},
			"copyOf(Ljava/util/Collection;)Ljava/util/Set;": function (col) {
				const out = makeSetObj([]);
				if (col) rt.invokeVirtual(out, "addAll", "(Ljava/util/Collection;)Z", [col]);
				return out;
			}
		};
		rt.registerNativeClass("java/util/Set", { superName: "java/lang/Object", isInterface: true, interfaces: ["java/util/Collection", "java/lang/Iterable"], methods: setMethods });
		rt.registerNativeClass("java/util/HashSet", { superName: "java/lang/Object", interfaces: ["java/util/Set", "java/util/Collection", "java/lang/Iterable"], ctor: function () { this._items = []; this._idxCount = -1; }, methods: Object.assign({}, setMethods) });
		rt.registerNativeClass("java/util/LinkedHashSet", { superName: "java/lang/Object", interfaces: ["java/util/Set", "java/util/Collection", "java/lang/Iterable"], ctor: function () { this._items = []; this._idxCount = -1; }, methods: Object.assign({}, setMethods) });

		// java/util/Map$Entry & Map & HashMap & LinkedHashMap & ConcurrentHashMap (O(1) hybrid hash-indexed)
		rt.registerNativeClass("java/util/Map$Entry", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"getKey()Ljava/lang/Object;": function () { return this._key; },
				"getValue()Ljava/lang/Object;": function () { return this._val; },
				"setValue(Ljava/lang/Object;)Ljava/lang/Object;": function (v) {
					const old = this._val;
					this._val = v;
					if (this._pair) this._pair[1] = v;
					return old;
				},
				"equals(Ljava/lang/Object;)Z": function (o) {
					if (this === o) return 1;
					if (!o) return 0;
					return (jvmEquals(this._key, o._key) && jvmEquals(this._val, o._val)) ? 1 : 0;
				},
				"hashCode()I": function () {
					return (jvmHashCode(this._key) ^ jvmHashCode(this._val)) | 0;
				}
			}
		});

		const mapMethods = {
			"<init>()V": function () { this._entries = []; this._idxCount = -1; },
			"<init>(I)V": function () { this._entries = []; this._idxCount = -1; },
			"<init>(IF)V": function () { this._entries = []; this._idxCount = -1; },
			"<init>(Ljava/util/Map;)V": function (m) {
				this._entries = [];
				this._idxCount = -1;
				if (m) mapMethods["putAll(Ljava/util/Map;)V"].call(this, m);
			},
			"size()I": function () { return (this._entries || []).length | 0; },
			"isEmpty()Z": function () { return (this._entries || []).length === 0 ? 1 : 0; },
			"put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (k, v) {
				return mapPutEntry(this, k, v);
			},
			"putAll(Ljava/util/Map;)V": function (m) {
				if (!m) return;
				if (m._entries) {
					for (let i = 0; i < m._entries.length; i++) mapPutEntry(this, m._entries[i][0], m._entries[i][1]);
					return;
				}
				const es = rt.invokeInterface(m, "java/util/Map", "entrySet", "()Ljava/util/Set;", []);
				if (!es) return;
				const it = rt.invokeInterface(es, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
				while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", [])) {
					const ent = rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", []);
					mapPutEntry(
						this,
						rt.invokeInterface(ent, "java/util/Map$Entry", "getKey", "()Ljava/lang/Object;", []),
						rt.invokeInterface(ent, "java/util/Map$Entry", "getValue", "()Ljava/lang/Object;", [])
					);
				}
			},
			"putIfAbsent(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (k, v) {
				const existing = mapFindEntry(this, k);
				if (existing && existing[1] != null) return existing[1];
				mapPutEntry(this, k, v);
				return null;
			},
			"get(Ljava/lang/Object;)Ljava/lang/Object;": function (k) {
				const e = mapFindEntry(this, k);
				return e ? e[1] : null;
			},
			"getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (k, def) {
				const e = mapFindEntry(this, k);
				return e ? e[1] : def;
			},
			"computeIfAbsent(Ljava/lang/Object;Ljava/util/function/Function;)Ljava/lang/Object;": function (k, fn) {
				const e = mapFindEntry(this, k);
				if (e && e[1] != null) return e[1];
				const v = rt.invokeInterface(fn, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
				if (v != null) mapPutEntry(this, k, v);
				return v;
			},
			"computeIfPresent(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;": function (k, fn) {
				const e = mapFindEntry(this, k);
				if (!e || e[1] == null) return null;
				const nv = rt.invokeInterface(fn, "java/util/function/BiFunction", "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, e[1]]);
				if (nv != null) { e[1] = nv; return nv; }
				mapRemoveEntry(this, k);
				return null;
			},
			"compute(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;": function (k, fn) {
				const e = mapFindEntry(this, k);
				const oldVal = e ? e[1] : null;
				const nv = rt.invokeInterface(fn, "java/util/function/BiFunction", "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, oldVal]);
				if (nv == null) {
					if (e) mapRemoveEntry(this, k);
					return null;
				}
				mapPutEntry(this, k, nv);
				return nv;
			},
			"merge(Ljava/lang/Object;Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;": function (k, val, remapper) {
				const e = mapFindEntry(this, k);
				const oldVal = e ? e[1] : null;
				const nv = (oldVal == null)
					? val
					: rt.invokeInterface(remapper, "java/util/function/BiFunction", "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [oldVal, val]);
				if (nv == null) {
					if (e) mapRemoveEntry(this, k);
					return null;
				}
				mapPutEntry(this, k, nv);
				return nv;
			},
			"replace(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (k, v) {
				const e = mapFindEntry(this, k);
				if (!e) return null;
				const old = e[1];
				e[1] = v;
				return old;
			},
			"replace(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)Z": function (k, oldVal, newVal) {
				const e = mapFindEntry(this, k);
				if (!e || !jvmEquals(e[1], oldVal)) return 0;
				e[1] = newVal;
				return 1;
			},
			"replaceAll(Ljava/util/function/BiFunction;)V": function (fn) {
				const arr = this._entries || [];
				for (let i = 0; i < arr.length; i++) {
					arr[i][1] = rt.invokeInterface(fn, "java/util/function/BiFunction", "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [arr[i][0], arr[i][1]]);
				}
			},
			"containsKey(Ljava/lang/Object;)Z": function (k) {
				return mapFindEntry(this, k) ? 1 : 0;
			},
			"containsValue(Ljava/lang/Object;)Z": function (v) {
				const arr = this._entries || [];
				for (let i = 0; i < arr.length; i++) if (jvmEquals(arr[i][1], v)) return 1;
				return 0;
			},
			"remove(Ljava/lang/Object;)Ljava/lang/Object;": function (k) {
				return mapRemoveEntry(this, k);
			},
			"remove(Ljava/lang/Object;Ljava/lang/Object;)Z": function (k, v) {
				const e = mapFindEntry(this, k);
				if (!e || !jvmEquals(e[1], v)) return 0;
				mapRemoveEntry(this, k);
				return 1;
			},
			"clear()V": function () { this._entries = []; this._pmap = null; this._omap = null; this._idxCount = -1; },
			"keySet()Ljava/util/Set;": function () {
				return makeSetObj((this._entries || []).map(function (e) { return e[0]; }));
			},
			"values()Ljava/util/Collection;": function () {
				return makeListObj((this._entries || []).map(function (e) { return e[1]; }));
			},
			"entrySet()Ljava/util/Set;": function () {
				return makeSetObj((this._entries || []).map(function (e) {
					return { __cls: "java/util/Map$Entry", _key: e[0], _val: e[1], _pair: e };
				}));
			},
			"forEach(Ljava/util/function/BiConsumer;)V": function (fn) {
				const arr = this._entries || [];
				for (let i = 0; i < arr.length; i++) {
					rt.invokeInterface(fn, "java/util/function/BiConsumer", "accept", "(Ljava/lang/Object;Ljava/lang/Object;)V", [arr[i][0], arr[i][1]]);
				}
			},
			"toString()Ljava/lang/String;": function () {
				const arr = this._entries || [];
				return "{" + arr.map(function (e) {
					return rt.jvmToString(e[0], "Ljava/lang/Object;") + "=" + rt.jvmToString(e[1], "Ljava/lang/Object;");
				}).join(", ") + "}";
			},
			"equals(Ljava/lang/Object;)Z": function (o) {
				if (this === o) return 1;
				if (!o || !o._entries || (this._entries || []).length !== o._entries.length) return 0;
				const arr = this._entries || [];
				for (let i = 0; i < arr.length; i++) {
					const oe = mapFindEntry(o, arr[i][0]);
					if (!oe || !jvmEquals(oe[1], arr[i][1])) return 0;
				}
				return 1;
			},
			"hashCode()I": function () {
				const arr = this._entries || [];
				let h = 0;
				for (let i = 0; i < arr.length; i++) h = (h + (jvmHashCode(arr[i][0]) ^ jvmHashCode(arr[i][1]))) | 0;
				return h;
			},
			"entry(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map$Entry;": function (k, v) {
				return { __cls: "java/util/Map$Entry", _key: k, _val: v };
			},
			"of": function () {
				const entries = [];
				for (let i = 0; i + 1 < arguments.length; i += 2) entries.push([arguments[i], arguments[i + 1]]);
				return makeMapObj(entries);
			},
			"ofEntries([Ljava/util/Map$Entry;)Ljava/util/Map;": function (arr) {
				const entries = [];
				if (arr) {
					for (let i = 0; i < arr.length; i++) {
						const e = arr[i];
						if (e) entries.push([e._key, e._val]);
					}
				}
				return makeMapObj(entries);
			},
			"copyOf(Ljava/util/Map;)Ljava/util/Map;": function (m) {
				const out = makeMapObj([]);
				if (m) mapMethods["putAll(Ljava/util/Map;)V"].call(out, m);
				return out;
			}
		};
		rt.registerNativeClass("java/util/Map", { superName: "java/lang/Object", isInterface: true, methods: mapMethods });
		rt.registerNativeClass("java/util/HashMap", { superName: "java/lang/Object", interfaces: ["java/util/Map"], ctor: function () { this._entries = []; this._idxCount = -1; }, methods: Object.assign({}, mapMethods) });
		rt.registerNativeClass("java/util/LinkedHashMap", { superName: "java/lang/Object", interfaces: ["java/util/Map"], ctor: function () { this._entries = []; this._idxCount = -1; }, methods: Object.assign({}, mapMethods) });
		rt.registerNativeClass("java/util/concurrent/ConcurrentHashMap", { superName: "java/lang/Object", interfaces: ["java/util/Map"], ctor: function () { this._entries = []; this._idxCount = -1; }, methods: Object.assign({}, mapMethods) });

		// java/util/Optional
		const OPT_EMPTY = { __cls: "java/util/Optional", _value: null };
		function optVal(o) {
			if (!o) return null;
			return o._value !== undefined ? o._value : (o._val !== undefined ? o._val : null);
		}
		rt.registerNativeClass("java/util/Optional", {
			superName: "java/lang/Object",
			methods: {
				"empty()Ljava/util/Optional;": function () { return OPT_EMPTY; },
				"of(Ljava/lang/Object;)Ljava/util/Optional;": function (v) {
					if (v == null) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/util/Optional", _value: v };
				},
				"ofNullable(Ljava/lang/Object;)Ljava/util/Optional;": function (v) {
					return v == null ? OPT_EMPTY : { __cls: "java/util/Optional", _value: v };
				},
				"isPresent()Z": function () { return optVal(this) != null ? 1 : 0; },
				"isEmpty()Z": function () { return optVal(this) == null ? 1 : 0; },
				"get()Ljava/lang/Object;": function () {
					const v = optVal(this);
					if (v == null) throw rt.makeException("java/util/NoSuchElementException", "No value present");
					return v;
				},
				"orElse(Ljava/lang/Object;)Ljava/lang/Object;": function (other) { const v = optVal(this); return v != null ? v : other; },
				"orElseGet(Ljava/util/function/Supplier;)Ljava/lang/Object;": function (sup) {
					const v = optVal(this);
					return v != null ? v : rt.invokeInterface(sup, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", []);
				},
				"orElseThrow()Ljava/lang/Object;": function () {
					const v = optVal(this);
					if (v == null) throw rt.makeException("java/util/NoSuchElementException", "No value present");
					return v;
				},
				"orElseThrow(Ljava/util/function/Supplier;)Ljava/lang/Object;": function (sup) {
					const v = optVal(this);
					if (v != null) return v;
					const ex = sup ? rt.invokeInterface(sup, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", []) : null;
					throw ex || rt.makeException("java/util/NoSuchElementException", "No value present");
				},
				"ifPresent(Ljava/util/function/Consumer;)V": function (fn) {
					const v = optVal(this);
					if (v != null) rt.invokeInterface(fn, "java/util/function/Consumer", "accept", "(Ljava/lang/Object;)V", [v]);
				},
				"ifPresentOrElse(Ljava/util/function/Consumer;Ljava/lang/Runnable;)V": function (fn, emptyAct) {
					const v = optVal(this);
					if (v != null) rt.invokeInterface(fn, "java/util/function/Consumer", "accept", "(Ljava/lang/Object;)V", [v]);
					else if (emptyAct) rt.invokeInterface(emptyAct, "java/lang/Runnable", "run", "()V", []);
				},
				"map(Ljava/util/function/Function;)Ljava/util/Optional;": function (fn) {
					const v = optVal(this);
					if (v == null) return OPT_EMPTY;
					const mapped = rt.invokeInterface(fn, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [v]);
					return mapped == null ? OPT_EMPTY : { __cls: "java/util/Optional", _value: mapped };
				},
				"flatMap(Ljava/util/function/Function;)Ljava/util/Optional;": function (fn) {
					const v = optVal(this);
					if (v == null) return OPT_EMPTY;
					return rt.invokeInterface(fn, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [v]) || OPT_EMPTY;
				},
				"or(Ljava/util/function/Supplier;)Ljava/util/Optional;": function (sup) {
					const v = optVal(this);
					if (v != null) return this;
					return rt.invokeInterface(sup, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", []) || OPT_EMPTY;
				},
				"filter(Ljava/util/function/Predicate;)Ljava/util/Optional;": function (pred) {
					const v = optVal(this);
					if (v == null) return OPT_EMPTY;
					return rt.invokeInterface(pred, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", [v]) ? this : OPT_EMPTY;
				},
				"equals(Ljava/lang/Object;)Z": function (o) {
					if (this === o) return 1;
					if (!o || o.__cls !== "java/util/Optional") return 0;
					return jvmEquals(optVal(this), optVal(o)) ? 1 : 0;
				},
				"hashCode()I": function () { const v = optVal(this); return v == null ? 0 : jvmHashCode(v); },
				"toString()Ljava/lang/String;": function () { const v = optVal(this); return v == null ? "Optional.empty" : ("Optional[" + rt.jvmToString(v, "Ljava/lang/Object;") + "]"); }
			}
		});

		// java/util/Collections
		rt.registerNativeClass("java/util/Collections", {
			superName: "java/lang/Object",
			methods: {
				"emptyList()Ljava/util/List;": function () { return makeListObj([]); },
				"emptySet()Ljava/util/Set;": function () { return makeSetObj([]); },
				"emptyMap()Ljava/util/Map;": function () { return makeMapObj([]); },
				"singletonList(Ljava/lang/Object;)Ljava/util/List;": function (v) { return makeListObj([v]); },
				"singleton(Ljava/lang/Object;)Ljava/util/Set;": function (v) { return makeSetObj([v]); },
				"singletonMap(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map;": function (k, v) { return makeMapObj([[k, v]]); },
				"unmodifiableList(Ljava/util/List;)Ljava/util/List;": function (l) { return l; },
				"unmodifiableSet(Ljava/util/Set;)Ljava/util/Set;": function (s) { return s; },
				"unmodifiableMap(Ljava/util/Map;)Ljava/util/Map;": function (m) { return m; },
				"sort(Ljava/util/List;)V": function (l) { if (l) rt.invokeInterface(l, "java/util/List", "sort", "(Ljava/util/Comparator;)V", [null]); },
				"sort(Ljava/util/List;Ljava/util/Comparator;)V": function (l, c) { if (l) rt.invokeInterface(l, "java/util/List", "sort", "(Ljava/util/Comparator;)V", [c]); },
				"reverse(Ljava/util/List;)V": function (l) { if (l && l._items) l._items.reverse(); }
			}
		});

		// java/util/Random (true Java 48-bit LCG seeded PRNG)
		const RNG_MULT = 0x5DEECE66Dn;
		const RNG_ADD = 0xBn;
		const RNG_MASK = (1n << 48n) - 1n;
		let rngUniquifier = 8682522807148012n;
		function rngNextBits(self, bits) {
			if (self._seed === undefined) {
				rngUniquifier = (rngUniquifier * 1181783497276652981n) & 0xFFFFFFFFFFFFFFFFn;
				self._seed = (rngUniquifier ^ BigInt(Date.now()) ^ RNG_MULT) & RNG_MASK;
			}
			self._seed = (self._seed * RNG_MULT + RNG_ADD) & RNG_MASK;
			return Number(self._seed >> BigInt(48 - bits)) | 0;
		}
		rt.registerNativeClass("java/util/Random", {
			superName: "java/lang/Object",
			methods: {
				"<init>()V": function () {
					rngUniquifier = (rngUniquifier * 1181783497276652981n) & 0xFFFFFFFFFFFFFFFFn;
					this._seed = (rngUniquifier ^ BigInt(Date.now()) ^ RNG_MULT) & RNG_MASK;
					this._haveNextGaussian = false;
				},
				"<init>(J)V": function (seed) {
					this._seed = (BigInt(seed || 0) ^ RNG_MULT) & RNG_MASK;
					this._haveNextGaussian = false;
				},
				"setSeed(J)V": function (seed) {
					this._seed = (BigInt(seed || 0) ^ RNG_MULT) & RNG_MASK;
					this._haveNextGaussian = false;
				},
				"next(I)I": function (bits) { return rngNextBits(this, bits | 0); },
				"nextInt()I": function () { return rngNextBits(this, 32) | 0; },
				"nextInt(I)I": function (bound) {
					const b = bound | 0;
					if (b <= 0) throw rt.makeException("java/lang/IllegalArgumentException", "bound must be positive");
					if ((b & -b) === b) return Number((BigInt(b) * BigInt(rngNextBits(this, 31) >>> 0)) >> 31n) | 0;
					let bits, val;
					do {
						bits = rngNextBits(this, 31) >>> 0;
						val = bits % b;
					} while (bits - val + (b - 1) < 0);
					return val | 0;
				},
				"nextInt(II)I": function (origin, bound) {
					const o = origin | 0, b = bound | 0;
					if (o >= b) throw rt.makeException("java/lang/IllegalArgumentException", "bound must be greater than origin");
					return (o + rt.invokeVirtual(this, "nextInt", "(I)I", [b - o])) | 0;
				},
				"nextFloat()F": function () { return Math.fround((rngNextBits(this, 24) >>> 0) / 16777216.0); },
				"nextDouble()D": function () {
					const hi = BigInt(rngNextBits(this, 26) >>> 0);
					const lo = BigInt(rngNextBits(this, 27) >>> 0);
					return Number((hi << 27n) + lo) / 9007199254740992.0;
				},
				"nextBoolean()Z": function () { return (rngNextBits(this, 1) & 1) !== 0 ? 1 : 0; },
				"nextLong()J": function () {
					const hi = BigInt(rngNextBits(this, 32));
					const lo = BigInt(rngNextBits(this, 32));
					return BigInt.asIntN(64, (hi << 32n) + lo);
				},
				"nextBytes([B)V": function (bytes) {
					if (!bytes) return;
					for (let i = 0; i < bytes.length;) {
						let rnd = rngNextBits(this, 32);
						for (let n = Math.min(bytes.length - i, 4); n-- > 0; rnd >>= 8) {
							bytes[i++] = (rnd << 24) >> 24;
						}
					}
				},
				"nextGaussian()D": function () {
					if (this._haveNextGaussian) { this._haveNextGaussian = false; return this._nextGaussian; }
					let v1, v2, s;
					do {
						v1 = 2 * rt.invokeVirtual(this, "nextDouble", "()D", []) - 1;
						v2 = 2 * rt.invokeVirtual(this, "nextDouble", "()D", []) - 1;
						s = v1 * v1 + v2 * v2;
					} while (s >= 1 || s === 0);
					const mult = Math.sqrt(-2 * Math.log(s) / s);
					this._nextGaussian = v2 * mult;
					this._haveNextGaussian = true;
					return v1 * mult;
				}
			}
		});

		// java/util/UUID
		rt.registerNativeClass("java/util/UUID", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable", "java/lang/Comparable"],
			methods: {
				"<init>(JJ)V": function (msb, lsb) {
					this._msb = BigInt.asIntN(64, msb);
					this._lsb = BigInt.asIntN(64, lsb);
				},
				"randomUUID()Ljava/util/UUID;": function () {
					const hex = function (n) {
						let s = "";
						for (let i = 0; i < n; i++) s += ((Math.random() * 16) | 0).toString(16);
						return s;
					};
					const str = hex(8) + "-" + hex(4) + "-4" + hex(3) + "-" + (8 + ((Math.random() * 4) | 0)).toString(16) + hex(3) + "-" + hex(12);
					return rt.invokeStatic("java/util/UUID", "fromString", "(Ljava/lang/String;)Ljava/util/UUID;", [str]);
				},
				"fromString(Ljava/lang/String;)Ljava/util/UUID;": function (s) {
					const clean = strOf(s).replace(/-/g, "");
					const msb = BigInt.asIntN(64, BigInt("0x" + clean.slice(0, 16)));
					const lsb = BigInt.asIntN(64, BigInt("0x" + clean.slice(16, 32)));
					return { __cls: "java/util/UUID", _msb: msb, _lsb: lsb, _str: strOf(s) };
				},
				"getMostSignificantBits()J": function () { return this._msb || 0n; },
				"getLeastSignificantBits()J": function () { return this._lsb || 0n; },
				"toString()Ljava/lang/String;": function () {
					if (this._str) return this._str;
					const h1 = BigInt.asUintN(64, this._msb || 0n).toString(16).padStart(16, "0");
					const h2 = BigInt.asUintN(64, this._lsb || 0n).toString(16).padStart(16, "0");
					return h1.slice(0, 8) + "-" + h1.slice(8, 12) + "-" + h1.slice(12, 16) + "-" + h2.slice(0, 4) + "-" + h2.slice(4, 16);
				},
				"equals(Ljava/lang/Object;)Z": function (o) {
					return (o && o.__cls === "java/util/UUID" && o._msb === this._msb && o._lsb === this._lsb) ? 1 : 0;
				},
				"hashCode()I": function () {
					const x = (this._msb || 0n) ^ (this._lsb || 0n);
					return Number(BigInt.asIntN(32, x ^ (BigInt.asUintN(64, x) >> 32n)));
				}
			}
		});

		// java/lang/Void
		rt.registerNativeClass("java/lang/Void", {
			superName: "java/lang/Object",
			staticFields: { TYPE: rt._makePrimitiveClass("V") },
			methods: {}
		});

		installReflectionAndCompatClasses(rt);
	}

	function classObjInternalName(clsObj) {
		if (!clsObj) return "";
		return String(clsObj._internalName || clsObj._name || "");
	}

	function classObjToDescriptor(clsObj) {
		if (!clsObj) return "Ljava/lang/Object;";
		const n = classObjInternalName(clsObj);
		if (clsObj._isPrimitive || (n.length === 1 && "ZBSCIJFDV".indexOf(n) >= 0)) {
			return n;
		}
		if (n.charCodeAt(0) === 91) return n;
		return "L" + n + ";";
	}

	function compareSemVerStrings(a, b) {
		function parseParts(s) {
			const str = String(s || "0").trim();
			const plus = str.indexOf("+");
			const noBuild = plus >= 0 ? str.slice(0, plus) : str;
			const dash = noBuild.indexOf("-");
			const core = dash >= 0 ? noBuild.slice(0, dash) : noBuild;
			const pre = dash >= 0 ? noBuild.slice(dash + 1) : null;
			const nums = core.split(".").map(function (p) {
				const n = parseInt(p, 10);
				return Number.isNaN(n) ? p : n;
			});
			return { nums, pre };
		}
		const pa = parseParts(a);
		const pb = parseParts(b);
		const maxLen = Math.max(pa.nums.length, pb.nums.length);
		for (let i = 0; i < maxLen; i++) {
			const va = i < pa.nums.length ? pa.nums[i] : 0;
			const vb = i < pb.nums.length ? pb.nums[i] : 0;
			if (typeof va === "number" && typeof vb === "number") {
				if (va !== vb) return va < vb ? -1 : 1;
			} else {
				const sa = String(va), sb = String(vb);
				if (sa !== sb) return sa < sb ? -1 : 1;
			}
		}
		if (pa.pre === pb.pre) return 0;
		if (pa.pre === null) return 1;
		if (pb.pre === null) return -1;
		return pa.pre < pb.pre ? -1 : 1;
	}

	function buildJavaLangClassMethods(rt) {
		function strOf(v) { return rt.asJsString(v); }
		function getInternal(self) { return classObjInternalName(self) || "java/lang/Object"; }
		function getCls(self) { return rt._resolveClassNoInit(getInternal(self)); }

		function collectFields(cls, publicOnly) {
			const out = [];
			const seen = new Set();
			function addFrom(c) {
				if (!c) return;
				if (c.parsed && c.parsed.fields) {
					for (let i = 0; i < c.parsed.fields.length; i++) {
						const f = c.parsed.fields[i];
						if (publicOnly && (f.accessFlags & 0x0001) === 0) continue;
						const key = c.name + "#" + f.name;
						if (seen.has(key)) continue;
						seen.add(key);
						out.push(rt._makeReflectField(c.name, f));
					}
				} else if (c.isNative) {
					if (c.staticFields) {
						const ks = Object.keys(c.staticFields);
						for (let i = 0; i < ks.length; i++) {
							const k = ks[i];
							if (k.charCodeAt(0) === 95) continue;
							out.push(rt._makeReflectField(c.name, { name: k, descriptor: "Ljava/lang/Object;", accessFlags: 0x0009, annotations: [] }));
						}
					}
					if (c.fields) {
						const ks = Object.keys(c.fields);
						for (let i = 0; i < ks.length; i++) {
							const k = ks[i];
							if (k.charCodeAt(0) === 95) continue;
							out.push(rt._makeReflectField(c.name, { name: k, descriptor: "Ljava/lang/Object;", accessFlags: 0x0001, annotations: [] }));
						}
					}
				}
			}
			if (!publicOnly) {
				addFrom(cls);
			} else {
				const queue = [cls];
				const visited = new Set();
				while (queue.length > 0) {
					const cur = queue.shift();
					if (!cur || visited.has(cur.name)) continue;
					visited.add(cur.name);
					addFrom(cur);
					if (cur.interfaces) {
						for (let i = 0; i < cur.interfaces.length; i++) queue.push(rt._resolveClassNoInit(cur.interfaces[i]));
					}
					if (cur.superName) queue.push(rt._resolveClassNoInit(cur.superName));
				}
			}
			const arr = rt._newObjectArray("java/lang/reflect/Field", out.length);
			for (let i = 0; i < out.length; i++) arr[i] = out[i];
			return arr;
		}

		function findField(cls, name, publicOnly) {
			const queue = [cls];
			const visited = new Set();
			while (queue.length > 0) {
				const cur = queue.shift();
				if (!cur || visited.has(cur.name)) continue;
				visited.add(cur.name);
				if (cur.parsed && cur.parsed.fields) {
					for (let i = 0; i < cur.parsed.fields.length; i++) {
						const f = cur.parsed.fields[i];
						if (f.name === name && (!publicOnly || (f.accessFlags & 0x0001) !== 0)) {
							return rt._makeReflectField(cur.name, f);
						}
					}
				} else if (cur.isNative) {
					if (cur.staticFields && Object.prototype.hasOwnProperty.call(cur.staticFields, name)) {
						return rt._makeReflectField(cur.name, { name, descriptor: "Ljava/lang/Object;", accessFlags: 0x0009, annotations: [] });
					}
					if (cur.fields && Object.prototype.hasOwnProperty.call(cur.fields, name)) {
						return rt._makeReflectField(cur.name, { name, descriptor: "Ljava/lang/Object;", accessFlags: 0x0001, annotations: [] });
					}
				}
				if (!publicOnly) break;
				if (cur.interfaces) {
					for (let i = 0; i < cur.interfaces.length; i++) queue.push(rt._resolveClassNoInit(cur.interfaces[i]));
				}
				if (cur.superName) queue.push(rt._resolveClassNoInit(cur.superName));
			}
			throw rt.makeException("java/lang/NoSuchFieldException", cls.name + "." + name);
		}

		function buildParamPrefix(paramClasses) {
			if (!paramClasses || paramClasses.length === 0) return "()";
			let s = "(";
			for (let i = 0; i < paramClasses.length; i++) {
				s += classObjToDescriptor(paramClasses[i]);
			}
			return s + ")";
		}

		function collectMethods(cls, publicOnly) {
			const out = [];
			const seen = new Set();
			function addFrom(c) {
				if (!c) return;
				if (c.parsed && c.parsed.methods) {
					for (let i = 0; i < c.parsed.methods.length; i++) {
						const m = c.parsed.methods[i];
						if (m.name === "<init>" || m.name === "<clinit>") continue;
						if (publicOnly && (m.accessFlags & 0x0001) === 0) continue;
						const sig = m.name + m.descriptor;
						if (seen.has(sig)) continue;
						seen.add(sig);
						out.push(rt._makeReflectMethod(c.name, m));
					}
				} else if (c.isNative && c.methods) {
					const ks = Object.keys(c.methods);
					for (let i = 0; i < ks.length; i++) {
						const k = ks[i];
						const p = k.indexOf("(");
						if (p <= 0) continue;
						const mn = k.slice(0, p);
						if (mn === "<init>" || mn === "<clinit>") continue;
						if (seen.has(k)) continue;
						seen.add(k);
						out.push(rt._makeReflectMethod(c.name, { name: mn, descriptor: k.slice(p), accessFlags: 0x0001, annotations: [] }));
					}
				}
			}
			if (!publicOnly) {
				addFrom(cls);
			} else {
				const queue = [cls];
				const visited = new Set();
				while (queue.length > 0) {
					const cur = queue.shift();
					if (!cur || visited.has(cur.name)) continue;
					visited.add(cur.name);
					addFrom(cur);
					if (cur.superName) queue.push(rt._resolveClassNoInit(cur.superName));
					if (cur.interfaces) {
						for (let i = 0; i < cur.interfaces.length; i++) queue.push(rt._resolveClassNoInit(cur.interfaces[i]));
					}
				}
			}
			const arr = rt._newObjectArray("java/lang/reflect/Method", out.length);
			for (let i = 0; i < out.length; i++) arr[i] = out[i];
			return arr;
		}

		function findMethod(cls, name, paramClasses, publicOnly) {
			const prefix = buildParamPrefix(paramClasses);
			const canonPrefix = rt.canonicalizeDescriptor(prefix);
			const queue = [cls];
			const visited = new Set();
			while (queue.length > 0) {
				const cur = queue.shift();
				if (!cur || visited.has(cur.name)) continue;
				visited.add(cur.name);
				if (cur.parsed && cur.parsed.methods) {
					for (let i = 0; i < cur.parsed.methods.length; i++) {
						const m = cur.parsed.methods[i];
						if (m.name !== name) continue;
						if (publicOnly && (m.accessFlags & 0x0001) === 0) continue;
						if (m.descriptor.startsWith(prefix) || rt.canonicalizeDescriptor(m.descriptor).startsWith(canonPrefix)) {
							return rt._makeReflectMethod(cur.name, m);
						}
					}
				} else if (cur.isNative && cur.methods) {
					const ks = Object.keys(cur.methods);
					for (let i = 0; i < ks.length; i++) {
						const k = ks[i];
						const p = k.indexOf("(");
						if (p <= 0) continue;
						if (k.slice(0, p) !== name) continue;
						const md = k.slice(p);
						if (md.startsWith(prefix) || rt.canonicalizeDescriptor(md).startsWith(canonPrefix)) {
							return rt._makeReflectMethod(cur.name, { name, descriptor: md, accessFlags: 0x0001, annotations: [] });
						}
					}
					if (Object.prototype.hasOwnProperty.call(cur.methods, name)) {
						return rt._makeReflectMethod(cur.name, { name, descriptor: prefix + "Ljava/lang/Object;", accessFlags: 0x0001, annotations: [] });
					}
				}
				if (!publicOnly) break;
				if (cur.superName) queue.push(rt._resolveClassNoInit(cur.superName));
				if (cur.interfaces) {
					for (let i = 0; i < cur.interfaces.length; i++) queue.push(rt._resolveClassNoInit(cur.interfaces[i]));
				}
			}
			throw rt.makeException("java/lang/NoSuchMethodException", cls.name + "." + name + prefix);
		}

		function collectConstructors(cls, publicOnly) {
			const out = [];
			if (cls.parsed && cls.parsed.methods) {
				for (let i = 0; i < cls.parsed.methods.length; i++) {
					const m = cls.parsed.methods[i];
					if (m.name !== "<init>") continue;
					if (publicOnly && (m.accessFlags & 0x0001) === 0) continue;
					out.push(rt._makeReflectCtor(cls.name, m));
				}
			} else if (cls.isNative) {
				let foundAny = false;
				if (cls.methods) {
					const ks = Object.keys(cls.methods);
					for (let i = 0; i < ks.length; i++) {
						if (ks[i].startsWith("<init>(")) {
							foundAny = true;
							out.push(rt._makeReflectCtor(cls.name, { name: "<init>", descriptor: ks[i].slice(6), accessFlags: 0x0001, annotations: [] }));
						}
					}
				}
				if (!foundAny && !cls.isInterface) {
					out.push(rt._makeReflectCtor(cls.name, { name: "<init>", descriptor: "()V", accessFlags: 0x0001, annotations: [] }));
				}
			}
			const arr = rt._newObjectArray("java/lang/reflect/Constructor", out.length);
			for (let i = 0; i < out.length; i++) arr[i] = out[i];
			return arr;
		}

		function findConstructor(cls, paramClasses, publicOnly) {
			const desc = buildParamPrefix(paramClasses) + "V";
			const canonDesc = rt.canonicalizeDescriptor(desc);
			if (cls.parsed && cls.parsed.methods) {
				for (let i = 0; i < cls.parsed.methods.length; i++) {
					const m = cls.parsed.methods[i];
					if (m.name !== "<init>") continue;
					if (publicOnly && (m.accessFlags & 0x0001) === 0) continue;
					if (m.descriptor === desc || rt.canonicalizeDescriptor(m.descriptor) === canonDesc) {
						return rt._makeReflectCtor(cls.name, m);
					}
				}
			} else if (cls.isNative) {
				if (cls.methods && (cls.methods["<init>" + desc] || cls.methods["<init>" + canonDesc] || cls.methods["<init>"])) {
					return rt._makeReflectCtor(cls.name, { name: "<init>", descriptor: desc, accessFlags: 0x0001, annotations: [] });
				}
				if (desc === "()V" && !cls.isInterface) {
					return rt._makeReflectCtor(cls.name, { name: "<init>", descriptor: "()V", accessFlags: 0x0001, annotations: [] });
				}
			}
			throw rt.makeException("java/lang/NoSuchMethodException", cls.name + ".<init>" + desc);
		}

		function forNameImpl(name, init) {
			const dot = strOf(name);
			let internal;
			if (dot.length > 0 && dot.charCodeAt(0) === 91) {
				internal = dot.replace(/\./g, "/");
			} else {
				internal = dot.replace(/\./g, "/");
			}
			if (!rt._classExists(internal)) {
				throw rt.makeException("java/lang/ClassNotFoundException", dot);
			}
			if (init) {
				rt.loadClass(internal);
			} else {
				rt._resolveClassNoInit(internal);
			}
			return rt.getClassObject(internal);
		}

		const methods = {
			"getName()Ljava/lang/String;": function () {
				const n = getInternal(this);
				if (this._isPrimitive) {
					const map = { Z: "boolean", B: "byte", C: "char", S: "short", I: "int", J: "long", F: "float", D: "double", V: "void" };
					return map[n] || n;
				}
				return n.replace(/\//g, ".");
			},
			"getSimpleName()Ljava/lang/String;": function () {
				const n = getInternal(this);
				if (this._isPrimitive) {
					const map = { Z: "boolean", B: "byte", C: "char", S: "short", I: "int", J: "long", F: "float", D: "double", V: "void" };
					return map[n] || n;
				}
				if (n.charCodeAt(0) === 91) {
					const comp = rt.invokeVirtual(this, "getComponentType", "()Ljava/lang/Class;", EMPTY_ARGS);
					return comp ? (rt.invokeVirtual(comp, "getSimpleName", "()Ljava/lang/String;", EMPTY_ARGS) + "[]") : "Object[]";
				}
				const slash = n.lastIndexOf("/");
				const base = slash >= 0 ? n.slice(slash + 1) : n;
				const dollar = base.lastIndexOf("$");
				return dollar >= 0 ? base.slice(dollar + 1) : base;
			},
			"getCanonicalName()Ljava/lang/String;": function () {
				return getInternal(this).replace(/\//g, ".").replace(/\$/g, ".");
			},
			"getTypeName()Ljava/lang/String;": function () {
				const n = getInternal(this);
				if (this._isPrimitive) {
					const map = { Z: "boolean", B: "byte", C: "char", S: "short", I: "int", J: "long", F: "float", D: "double", V: "void" };
					return map[n] || n;
				}
				if (n.charCodeAt(0) === 91) {
					let dims = 0;
					while (dims < n.length && n.charCodeAt(dims) === 91) dims++;
					const baseCls = rt._classForDescriptor(n.slice(dims));
					let baseName = baseCls ? methods["getTypeName()Ljava/lang/String;"].call(baseCls) : n.slice(dims);
					for (let d = 0; d < dims; d++) baseName += "[]";
					return baseName;
				}
				return n.replace(/\//g, ".");
			},
			"getPackageName()Ljava/lang/String;": function () {
				const n = getInternal(this);
				const slash = n.lastIndexOf("/");
				return slash >= 0 ? n.slice(0, slash).replace(/\//g, ".") : "";
			},
			"isInstance(Ljava/lang/Object;)Z": function (obj) {
				if (this._lambdaSite) {
					return (obj && obj.__lambdaSite === this._lambdaSite) ? 1 : 0;
				}
				return rt.isInstanceOf(obj, getInternal(this)) ? 1 : 0;
			},
			"isAssignableFrom(Ljava/lang/Class;)Z": function (other) {
				if (!other) throw rt.makeException("java/lang/NullPointerException", null);
				return rt._isAssignableFrom(getInternal(other), getInternal(this)) ? 1 : 0;
			},
			"isInterface()Z": function () {
				if (this._isPrimitive) return 0;
				const c = getCls(this);
				return c && c.isInterface ? 1 : 0;
			},
			"isArray()Z": function () {
				const n = getInternal(this);
				return n.length > 0 && n.charCodeAt(0) === 91 ? 1 : 0;
			},
			"isPrimitive()Z": function () {
				const n = getInternal(this);
				return (this._isPrimitive || (n.length === 1 && "ZBSCIJFDV".indexOf(n) >= 0)) ? 1 : 0;
			},
			"isEnum()Z": function () {
				const c = getCls(this);
				return c && c.superName === "java/lang/Enum" ? 1 : 0;
			},
			"isRecord()Z": function () {
				const c = getCls(this);
				if (!c || c.superName !== "java/lang/Record") return 0;
				return (!c.parsed || c.parsed.recordComponents !== null) ? 1 : 0;
			},
			"getRecordComponents()[Ljava/lang/reflect/RecordComponent;": function () {
				const c = getCls(this);
				if (!c || c.superName !== "java/lang/Record") return null;
				const comps = (c.parsed && Array.isArray(c.parsed.recordComponents)) ? c.parsed.recordComponents : [];
				const arr = rt._newObjectArray("java/lang/reflect/RecordComponent", comps.length);
				for (let i = 0; i < comps.length; i++) {
					const rc = comps[i];
					arr[i] = {
						__cls: "java/lang/reflect/RecordComponent",
						_declaringRecord: c.name,
						_name: rc.name,
						_descriptor: rc.descriptor,
						_signature: rc.signature || null,
						_annotations: rc.annotations || []
					};
				}
				return arr;
			},
			"isSealed()Z": function () {
				const c = getCls(this);
				return (c && c.parsed && Array.isArray(c.parsed.permittedSubclasses)) ? 1 : 0;
			},
			"getPermittedSubclasses()[Ljava/lang/Class;": function () {
				const c = getCls(this);
				if (!c || !c.parsed || !Array.isArray(c.parsed.permittedSubclasses)) return null;
				const subs = c.parsed.permittedSubclasses;
				const arr = rt._newObjectArray("java/lang/Class", subs.length);
				for (let i = 0; i < subs.length; i++) arr[i] = rt.getClassObject(subs[i]);
				return arr;
			},
			"getNestHost()Ljava/lang/Class;": function () {
				const c = getCls(this);
				if (c && c.parsed && c.parsed.nestHost) return rt.getClassObject(c.parsed.nestHost);
				return this;
			},
			"getNestMembers()[Ljava/lang/Class;": function () {
				const c = getCls(this);
				const hostName = (c && c.parsed && c.parsed.nestHost) ? c.parsed.nestHost : getInternal(this);
				const hostCls = rt._resolveClassNoInit(hostName);
				const members = (hostCls && hostCls.parsed && Array.isArray(hostCls.parsed.nestMembers))
					? [hostName].concat(hostCls.parsed.nestMembers)
					: [hostName];
				const arr = rt._newObjectArray("java/lang/Class", members.length);
				for (let i = 0; i < members.length; i++) arr[i] = rt.getClassObject(members[i]);
				return arr;
			},
			"getDeclaringClass()Ljava/lang/Class;": function () {
				const n = getInternal(this);
				const c = getCls(this);
				if (c && c.parsed && Array.isArray(c.parsed.innerClasses)) {
					for (let i = 0; i < c.parsed.innerClasses.length; i++) {
						const ic = c.parsed.innerClasses[i];
						if (ic && ic.inner === n && ic.outer) return rt.getClassObject(ic.outer);
					}
				}
				return null;
			},
			"getEnclosingClass()Ljava/lang/Class;": function () {
				const c = getCls(this);
				if (c && c.parsed && c.parsed.enclosingMethod && c.parsed.enclosingMethod.owner) {
					return rt.getClassObject(c.parsed.enclosingMethod.owner);
				}
				return methods["getDeclaringClass()Ljava/lang/Class;"].call(this);
			},
			"getDeclaredClasses()[Ljava/lang/Class;": function () {
				const n = getInternal(this);
				const c = getCls(this);
				const out = [];
				if (c && c.parsed && Array.isArray(c.parsed.innerClasses)) {
					for (let i = 0; i < c.parsed.innerClasses.length; i++) {
						const ic = c.parsed.innerClasses[i];
						if (ic && ic.outer === n && ic.inner && ic.inner !== n) out.push(rt.getClassObject(ic.inner));
					}
				}
				const arr = rt._newObjectArray("java/lang/Class", out.length);
				for (let i = 0; i < out.length; i++) arr[i] = out[i];
				return arr;
			},
			"isAnnotation()Z": function () {
				const c = getCls(this);
				if (!c) return 0;
				if (c.parsed && (c.parsed.accessFlags & 0x2000) !== 0) return 1;
				return c.interfaces && c.interfaces.indexOf("java/lang/annotation/Annotation") >= 0 ? 1 : 0;
			},
			"isSynthetic()Z": function () {
				const c = getCls(this);
				if (!c) return 0;
				if (c._isSynthetic) return 1;
				return c.parsed && (c.parsed.accessFlags & 0x1000) !== 0 ? 1 : 0;
			},
			"isAnonymousClass()Z": function () {
				const n = getInternal(this);
				const d = n.lastIndexOf("$");
				return d >= 0 && /^\d+$/.test(n.slice(d + 1)) ? 1 : 0;
			},
			"isLocalClass()Z": function () { return 0; },
			"isMemberClass()Z": function () {
				const n = getInternal(this);
				const d = n.lastIndexOf("$");
				return d >= 0 && !/^\d+$/.test(n.slice(d + 1)) ? 1 : 0;
			},
			"getModifiers()I": function () {
				const c = getCls(this);
				if (c && c.parsed) return c.parsed.accessFlags | 0;
				return (c && c.isInterface) ? 0x0601 : 0x0001;
			},
			"getComponentType()Ljava/lang/Class;": function () {
				const n = getInternal(this);
				if (!n || n.charCodeAt(0) !== 91) return null;
				return rt._classForDescriptor(n.slice(1));
			},
			"arrayType()Ljava/lang/Class;": function () {
				return rt.getClassObject("[" + classObjToDescriptor(this));
			},
			"getSuperclass()Ljava/lang/Class;": function () {
				if (this._isPrimitive) return null;
				const n = getInternal(this);
				if (n === "java/lang/Object") return null;
				if (n.charCodeAt(0) === 91) return rt.getClassObject("java/lang/Object");
				const c = getCls(this);
				if (!c || c.isInterface || !c.superName) return null;
				return rt.getClassObject(c.superName);
			},
			"getInterfaces()[Ljava/lang/Class;": function () {
				const c = getCls(this);
				const list = (c && c.interfaces) ? c.interfaces : [];
				const arr = rt._newObjectArray("java/lang/Class", list.length);
				for (let i = 0; i < list.length; i++) arr[i] = rt.getClassObject(list[i]);
				return arr;
			},
			"getGenericSuperclass()Ljava/lang/reflect/Type;": function () {
				if (this._isPrimitive) return null;
				const n = getInternal(this);
				if (n === "java/lang/Object") return null;
				if (n.charCodeAt(0) === 91) return rt.getClassObject("java/lang/Object");
				const c = getCls(this);
				if (!c || c.isInterface) return null;
				const info = rt._getClassGenericInfo ? rt._getClassGenericInfo(c) : null;
				if (info && info.genericSuperclass !== undefined) return info.genericSuperclass;
				return c.superName ? rt.getClassObject(c.superName) : null;
			},
			"getGenericInterfaces()[Ljava/lang/reflect/Type;": function () {
				if (this._isPrimitive) return rt._newObjectArray("java/lang/reflect/Type", 0);
				const c = getCls(this);
				const info = (c && rt._getClassGenericInfo) ? rt._getClassGenericInfo(c) : null;
				const list = (info && info.genericInterfaces) ? info.genericInterfaces : ((c && c.interfaces) ? c.interfaces.map(function (inm) { return rt.getClassObject(inm); }) : []);
				const arr = rt._newObjectArray("java/lang/reflect/Type", list.length);
				for (let i = 0; i < list.length; i++) arr[i] = list[i];
				return arr;
			},
			"getTypeParameters()[Ljava/lang/reflect/TypeVariable;": function () {
				if (this._isPrimitive) return rt._newObjectArray("java/lang/reflect/TypeVariable", 0);
				const c = getCls(this);
				const info = (c && rt._getClassGenericInfo) ? rt._getClassGenericInfo(c) : null;
				const list = (info && info.typeParameters) ? info.typeParameters : [];
				const arr = rt._newObjectArray("java/lang/reflect/TypeVariable", list.length);
				for (let i = 0; i < list.length; i++) arr[i] = list[i];
				return arr;
			},
			"getEnumConstants()[Ljava/lang/Object;": function () {
				const c = rt.loadClass(getInternal(this));
				if (!c || c.superName !== "java/lang/Enum") return null;
				if (c.methodDefs && c.methodDefs["values()[L" + c.name + ";"]) {
					return rt.invokeStatic(c.name, "values", "()[L" + c.name + ";", EMPTY_ARGS);
				}
				const out = [];
				if (c.staticFields) {
					const ks = Object.keys(c.staticFields);
					for (let i = 0; i < ks.length; i++) {
						const v = c.staticFields[ks[i]];
						if (v && typeof v === "object" && v.__cls === c.name) out.push(v);
					}
				}
				const arr = rt._newObjectArray(c.name, out.length);
				for (let i = 0; i < out.length; i++) arr[i] = out[i];
				return arr;
			},
			"cast(Ljava/lang/Object;)Ljava/lang/Object;": function (obj) {
				const tgt = getInternal(this);
				if (obj != null && !rt.isInstanceOf(obj, tgt) && !rt._canCastThroughStub(obj, tgt)) {
					throw rt.makeException("java/lang/ClassCastException", rt._getClassName(obj) + " cannot be cast to " + tgt);
				}
				return obj;
			},
			"asSubclass(Ljava/lang/Class;)Ljava/lang/Class;": function (sup) {
				if (!sup || !rt._isAssignableFrom(getInternal(this), getInternal(sup))) {
					throw rt.makeException("java/lang/ClassCastException", getInternal(this));
				}
				return this;
			},
			"getClassLoader()Ljava/lang/ClassLoader;": function () {
				return rt._getSystemClassLoader();
			},
			"getResourceAsStream(Ljava/lang/String;)Ljava/io/InputStream;": function (name) {
				const raw = strOf(name);
				let path;
				if (raw.startsWith("/")) {
					path = raw.slice(1);
				} else {
					const n = getInternal(this);
					const slash = n.lastIndexOf("/");
					const pkg = slash >= 0 ? n.slice(0, slash + 1) : "";
					path = pkg + raw;
				}
				return rt._openResourceStream(path);
			},
			"getResource(Ljava/lang/String;)Ljava/net/URL;": function (name) {
				const raw = strOf(name);
				const path = raw.startsWith("/") ? raw.slice(1) : raw;
				return rt._resources.has(path) ? { __cls: "java/net/URL", _url: "jar:memory:///" + path } : null;
			},
			"getAnnotation(Ljava/lang/Class;)Ljava/lang/annotation/Annotation;": function (annClsObj) {
				if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
				return rt._getClassAnnotation(getCls(this), getInternal(annClsObj), true);
			},
			"getDeclaredAnnotation(Ljava/lang/Class;)Ljava/lang/annotation/Annotation;": function (annClsObj) {
				if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
				return rt._getClassAnnotation(getCls(this), getInternal(annClsObj), false);
			},
			"isAnnotationPresent(Ljava/lang/Class;)Z": function (annClsObj) {
				if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
				return rt._getClassAnnotation(getCls(this), getInternal(annClsObj), true) != null ? 1 : 0;
			},
			"getAnnotations()[Ljava/lang/annotation/Annotation;": function () {
				return rt._getAllClassAnnotations(getCls(this), true);
			},
			"getDeclaredAnnotations()[Ljava/lang/annotation/Annotation;": function () {
				return rt._getAllClassAnnotations(getCls(this), false);
			},
			"getAnnotationsByType(Ljava/lang/Class;)[Ljava/lang/annotation/Annotation;": function (annClsObj) {
				if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
				const ann = rt._getClassAnnotation(getCls(this), getInternal(annClsObj), true);
				const arr = rt._newObjectArray(getInternal(annClsObj), ann ? 1 : 0);
				if (ann) arr[0] = ann;
				return arr;
			},
			"getDeclaredAnnotationsByType(Ljava/lang/Class;)[Ljava/lang/annotation/Annotation;": function (annClsObj) {
				if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
				const ann = rt._getClassAnnotation(getCls(this), getInternal(annClsObj), false);
				const arr = rt._newObjectArray(getInternal(annClsObj), ann ? 1 : 0);
				if (ann) arr[0] = ann;
				return arr;
			},
			"getDeclaredFields()[Ljava/lang/reflect/Field;": function () {
				return collectFields(getCls(this), false);
			},
			"getFields()[Ljava/lang/reflect/Field;": function () {
				return collectFields(getCls(this), true);
			},
			"getDeclaredField(Ljava/lang/String;)Ljava/lang/reflect/Field;": function (name) {
				return findField(getCls(this), strOf(name), false);
			},
			"getField(Ljava/lang/String;)Ljava/lang/reflect/Field;": function (name) {
				return findField(getCls(this), strOf(name), true);
			},
			"getDeclaredMethods()[Ljava/lang/reflect/Method;": function () {
				return collectMethods(getCls(this), false);
			},
			"getMethods()[Ljava/lang/reflect/Method;": function () {
				return collectMethods(getCls(this), true);
			},
			"getDeclaredMethod(Ljava/lang/String;[Ljava/lang/Class;)Ljava/lang/reflect/Method;": function (name, paramTypes) {
				return findMethod(getCls(this), strOf(name), paramTypes, false);
			},
			"getMethod(Ljava/lang/String;[Ljava/lang/Class;)Ljava/lang/reflect/Method;": function (name, paramTypes) {
				return findMethod(getCls(this), strOf(name), paramTypes, true);
			},
			"getDeclaredConstructors()[Ljava/lang/reflect/Constructor;": function () {
				return collectConstructors(getCls(this), false);
			},
			"getConstructors()[Ljava/lang/reflect/Constructor;": function () {
				return collectConstructors(getCls(this), true);
			},
			"getDeclaredConstructor([Ljava/lang/Class;)Ljava/lang/reflect/Constructor;": function (paramTypes) {
				return findConstructor(getCls(this), paramTypes, false);
			},
			"getConstructor([Ljava/lang/Class;)Ljava/lang/reflect/Constructor;": function (paramTypes) {
				return findConstructor(getCls(this), paramTypes, true);
			},
			"newInstance()Ljava/lang/Object;": function () {
				const cn = getInternal(this);
				const inst = rt.newInstance(cn);
				rt.invokeSpecial(inst, cn, "<init>", "()V", EMPTY_ARGS);
				return inst;
			},
			"desiredAssertionStatus()Z": function () { return 0; },
			"forName(Ljava/lang/String;)Ljava/lang/Class;": function (name) {
				return forNameImpl(name, true);
			},
			"forName(Ljava/lang/String;ZLjava/lang/ClassLoader;)Ljava/lang/Class;": function (name, init) {
				return forNameImpl(name, !!init);
			},
			"toString()Ljava/lang/String;": function () {
				if (this._isPrimitive) {
					return methods["getName()Ljava/lang/String;"].call(this);
				}
				const c = getCls(this);
				return (c && c.isInterface ? "interface " : "class ") + getInternal(this).replace(/\//g, ".");
			},
			"equals(Ljava/lang/Object;)Z": function (o) {
				return (o && o.__cls === "java/lang/Class" && getInternal(o) === getInternal(this)) ? 1 : 0;
			},
			"hashCode()I": function () {
				return javaStringHashCode(getInternal(this));
			}
		};
		// Also attach bare-name aliases so bare-name lookups (e.g. from bridge.js) use runtime-aware implementations
		const keys = Object.keys(methods);
		for (let i = 0; i < keys.length; i++) {
			const k = keys[i];
			const p = k.indexOf("(");
			if (p > 0) {
				const bare = k.slice(0, p);
				if (!Object.prototype.hasOwnProperty.call(methods, bare)) {
					methods[bare] = methods[k];
				}
			}
		}
		return methods;
	}

	function installReflectionAndCompatClasses(rt) {
		function strOf(v) { return rt.asJsString(v); }

		// Annotation & reflection marker interfaces
		for (const iface of [
			"java/lang/annotation/Annotation",
			"java/lang/annotation/Inherited",
			"java/lang/annotation/Retention",
			"java/lang/annotation/Target",
			"java/lang/annotation/Repeatable",
			"java/lang/reflect/AnnotatedElement",
			"java/lang/reflect/Member",
			"java/lang/reflect/GenericDeclaration",
			"java/lang/reflect/InvocationHandler"
		]) {
			rt.registerNativeClass(iface, { superName: "java/lang/Object", isInterface: true, methods: {} });
		}

		// java/lang/reflect/Type & generic type implementations (JVMS 4.7.9.1)
		function typeNameOf(t) {
			if (!t) return "null";
			if (t.__cls === "java/lang/Class") {
				return rt.invokeVirtual(t, "getTypeName", "()Ljava/lang/String;", EMPTY_ARGS);
			}
			if (t.__cls === "java/lang/reflect/ParameterizedType" || t.__cls === "java/lang/reflect/TypeVariable"
				|| t.__cls === "java/lang/reflect/GenericArrayType" || t.__cls === "java/lang/reflect/WildcardType") {
				return rt.invokeVirtual(t, "getTypeName", "()Ljava/lang/String;", EMPTY_ARGS);
			}
			return rt.jvmToString(t, "Ljava/lang/Object;");
		}
		function typesEqual(a, b) {
			if (a === b) return true;
			if (!a || !b) return false;
			return rt.invokeVirtual(a, "equals", "(Ljava/lang/Object;)Z", [b]) ? true : false;
		}
		function typeHash(t) {
			if (!t) return 0;
			return rt.invokeVirtual(t, "hashCode", "()I", EMPTY_ARGS) | 0;
		}
		function makeTypeArray(list) {
			const arr = rt._newObjectArray("java/lang/reflect/Type", list.length);
			for (let i = 0; i < list.length; i++) arr[i] = list[i];
			return arr;
		}
		function makeParameterizedType(rawType, actualArgs, ownerType) {
			return {
				__cls: "java/lang/reflect/ParameterizedType",
				_rawType: rawType,
				_actualTypeArguments: actualArgs ? actualArgs.slice() : [],
				_ownerType: ownerType || null
			};
		}
		function makeTypeVariable(name, decl, bounds) {
			return {
				__cls: "java/lang/reflect/TypeVariable",
				_name: name,
				_decl: decl || null,
				_bounds: bounds ? bounds.slice() : [rt.getClassObject("java/lang/Object")]
			};
		}
		function makeGenericArrayType(compType) {
			return {
				__cls: "java/lang/reflect/GenericArrayType",
				_componentType: compType
			};
		}
		function makeWildcardType(upperBounds, lowerBounds) {
			return {
				__cls: "java/lang/reflect/WildcardType",
				_upperBounds: upperBounds && upperBounds.length > 0 ? upperBounds.slice() : [rt.getClassObject("java/lang/Object")],
				_lowerBounds: lowerBounds ? lowerBounds.slice() : []
			};
		}

		rt.registerNativeClass("java/lang/reflect/Type", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"getTypeName()Ljava/lang/String;": function () {
					return rt.jvmToString(this, "Ljava/lang/Object;");
				}
			}
		});
		rt.registerNativeClass("java/lang/reflect/ParameterizedType", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/reflect/Type"],
			isInterface: true,
			methods: {
				"getActualTypeArguments()[Ljava/lang/reflect/Type;": function () {
					return makeTypeArray(this._actualTypeArguments || []);
				},
				"getRawType()Ljava/lang/reflect/Type;": function () { return this._rawType || rt.getClassObject("java/lang/Object"); },
				"getOwnerType()Ljava/lang/reflect/Type;": function () { return this._ownerType || null; },
				"getTypeName()Ljava/lang/String;": function () {
					const rawStr = typeNameOf(this._rawType);
					const args = this._actualTypeArguments || [];
					if (args.length === 0) return rawStr;
					const parts = new Array(args.length);
					for (let i = 0; i < args.length; i++) parts[i] = typeNameOf(args[i]);
					return rawStr + "<" + parts.join(", ") + ">";
				},
				"toString()Ljava/lang/String;": function () {
					return rt.invokeVirtual(this, "getTypeName", "()Ljava/lang/String;", EMPTY_ARGS);
				},
				"equals(Ljava/lang/Object;)Z": function (o) {
					if (this === o) return 1;
					if (!o || !rt.isInstanceOf(o, "java/lang/reflect/ParameterizedType")) return 0;
					const oRaw = rt.invokeInterface(o, "java/lang/reflect/ParameterizedType", "getRawType", "()Ljava/lang/reflect/Type;", EMPTY_ARGS);
					const oOwner = rt.invokeInterface(o, "java/lang/reflect/ParameterizedType", "getOwnerType", "()Ljava/lang/reflect/Type;", EMPTY_ARGS);
					if (!typesEqual(this._rawType, oRaw) || !typesEqual(this._ownerType, oOwner)) return 0;
					const oArgs = rt.invokeInterface(o, "java/lang/reflect/ParameterizedType", "getActualTypeArguments", "()[Ljava/lang/reflect/Type;", EMPTY_ARGS) || [];
					const myArgs = this._actualTypeArguments || [];
					if (myArgs.length !== oArgs.length) return 0;
					for (let i = 0; i < myArgs.length; i++) {
						if (!typesEqual(myArgs[i], oArgs[i])) return 0;
					}
					return 1;
				},
				"hashCode()I": function () {
					const myArgs = this._actualTypeArguments || [];
					let h = 1;
					for (let i = 0; i < myArgs.length; i++) h = (Math.imul(31, h) + typeHash(myArgs[i])) | 0;
					return (h ^ typeHash(this._ownerType) ^ typeHash(this._rawType)) | 0;
				}
			}
		});
		rt.registerNativeClass("java/lang/reflect/TypeVariable", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/reflect/Type", "java/lang/reflect/AnnotatedElement"],
			isInterface: true,
			methods: {
				"getBounds()[Ljava/lang/reflect/Type;": function () {
					return makeTypeArray(this._bounds || [rt.getClassObject("java/lang/Object")]);
				},
				"getGenericDeclaration()Ljava/lang/reflect/GenericDeclaration;": function () { return this._decl || null; },
				"getName()Ljava/lang/String;": function () { return this._name || "T"; },
				"getTypeName()Ljava/lang/String;": function () { return this._name || "T"; },
				"toString()Ljava/lang/String;": function () { return this._name || "T"; },
				"equals(Ljava/lang/Object;)Z": function (o) {
					if (this === o) return 1;
					if (!o || !rt.isInstanceOf(o, "java/lang/reflect/TypeVariable")) return 0;
					const oName = rt.invokeInterface(o, "java/lang/reflect/TypeVariable", "getName", "()Ljava/lang/String;", EMPTY_ARGS);
					const oDecl = rt.invokeInterface(o, "java/lang/reflect/TypeVariable", "getGenericDeclaration", "()Ljava/lang/reflect/GenericDeclaration;", EMPTY_ARGS);
					return (oName === this._name && typesEqual(this._decl, oDecl)) ? 1 : 0;
				},
				"hashCode()I": function () {
					return (typeHash(this._decl) ^ javaStringHashCode(this._name || "")) | 0;
				}
			}
		});
		rt.registerNativeClass("java/lang/reflect/GenericArrayType", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/reflect/Type"],
			isInterface: true,
			methods: {
				"getGenericComponentType()Ljava/lang/reflect/Type;": function () { return this._componentType; },
				"getTypeName()Ljava/lang/String;": function () { return typeNameOf(this._componentType) + "[]"; },
				"toString()Ljava/lang/String;": function () { return typeNameOf(this._componentType) + "[]"; },
				"equals(Ljava/lang/Object;)Z": function (o) {
					if (this === o) return 1;
					if (!o || !rt.isInstanceOf(o, "java/lang/reflect/GenericArrayType")) return 0;
					const oComp = rt.invokeInterface(o, "java/lang/reflect/GenericArrayType", "getGenericComponentType", "()Ljava/lang/reflect/Type;", EMPTY_ARGS);
					return typesEqual(this._componentType, oComp) ? 1 : 0;
				},
				"hashCode()I": function () { return typeHash(this._componentType); }
			}
		});
		rt.registerNativeClass("java/lang/reflect/WildcardType", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/reflect/Type"],
			isInterface: true,
			methods: {
				"getUpperBounds()[Ljava/lang/reflect/Type;": function () {
					return makeTypeArray(this._upperBounds || [rt.getClassObject("java/lang/Object")]);
				},
				"getLowerBounds()[Ljava/lang/reflect/Type;": function () {
					return makeTypeArray(this._lowerBounds || []);
				},
				"getTypeName()Ljava/lang/String;": function () {
					const lb = this._lowerBounds || [];
					const ub = this._upperBounds || [];
					if (lb.length > 0) return "? super " + typeNameOf(lb[0]);
					if (ub.length > 0 && !(ub[0] && ub[0].__cls === "java/lang/Class" && classObjInternalName(ub[0]) === "java/lang/Object")) {
						return "? extends " + typeNameOf(ub[0]);
					}
					return "?";
				},
				"toString()Ljava/lang/String;": function () {
					return rt.invokeVirtual(this, "getTypeName", "()Ljava/lang/String;", EMPTY_ARGS);
				},
				"equals(Ljava/lang/Object;)Z": function (o) {
					if (this === o) return 1;
					if (!o || !rt.isInstanceOf(o, "java/lang/reflect/WildcardType")) return 0;
					const oU = rt.invokeInterface(o, "java/lang/reflect/WildcardType", "getUpperBounds", "()[Ljava/lang/reflect/Type;", EMPTY_ARGS) || [];
					const oL = rt.invokeInterface(o, "java/lang/reflect/WildcardType", "getLowerBounds", "()[Ljava/lang/reflect/Type;", EMPTY_ARGS) || [];
					const mU = this._upperBounds || [], mL = this._lowerBounds || [];
					if (mU.length !== oU.length || mL.length !== oL.length) return 0;
					for (let i = 0; i < mU.length; i++) if (!typesEqual(mU[i], oU[i])) return 0;
					for (let i = 0; i < mL.length; i++) if (!typesEqual(mL[i], oL[i])) return 0;
					return 1;
				},
				"hashCode()I": function () {
					let hu = 1, hl = 1;
					const mU = this._upperBounds || [], mL = this._lowerBounds || [];
					for (let i = 0; i < mU.length; i++) hu = (Math.imul(31, hu) + typeHash(mU[i])) | 0;
					for (let i = 0; i < mL.length; i++) hl = (Math.imul(31, hl) + typeHash(mL[i])) | 0;
					return (hl ^ hu) | 0;
				}
			}
		});

		const BUILTIN_CLASS_SIGNATURES = {
			"java/util/function/Consumer": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/Supplier": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/Predicate": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/Function": "<T:Ljava/lang/Object;R:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/UnaryOperator": "<T:Ljava/lang/Object;>Ljava/lang/Object;Ljava/util/function/Function<TT;TT;>;",
			"java/util/function/BiConsumer": "<T:Ljava/lang/Object;U:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/BiPredicate": "<T:Ljava/lang/Object;U:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/BiFunction": "<T:Ljava/lang/Object;U:Ljava/lang/Object;R:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/BinaryOperator": "<T:Ljava/lang/Object;>Ljava/lang/Object;Ljava/util/function/BiFunction<TT;TT;TT;>;",
			"java/util/function/ToIntFunction": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/ToLongFunction": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/ToDoubleFunction": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/IntFunction": "<R:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/function/ObjIntConsumer": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/lang/Iterable": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/Collection": "<E:Ljava/lang/Object;>Ljava/lang/Object;Ljava/lang/Iterable<TE;>;",
			"java/util/List": "<E:Ljava/lang/Object;>Ljava/lang/Object;Ljava/util/Collection<TE;>;",
			"java/util/Set": "<E:Ljava/lang/Object;>Ljava/lang/Object;Ljava/util/Collection<TE;>;",
			"java/util/Map": "<K:Ljava/lang/Object;V:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/Map$Entry": "<K:Ljava/lang/Object;V:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/Iterator": "<E:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/Optional": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/Comparator": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/lang/Comparable": "<T:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/concurrent/Callable": "<V:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/concurrent/Future": "<V:Ljava/lang/Object;>Ljava/lang/Object;",
			"java/util/stream/Stream": "<T:Ljava/lang/Object;>Ljava/lang/Object;"
		};
		const BUILTIN_SAM_SIGNATURES = {
			"java/util/function/Consumer": "(TT;)V",
			"java/util/function/Supplier": "()TT;",
			"java/util/function/Predicate": "(TT;)Z",
			"java/util/function/Function": "(TT;)TR;",
			"java/util/function/UnaryOperator": "(TT;)TT;",
			"java/util/function/BiConsumer": "(TT;TU;)V",
			"java/util/function/BiPredicate": "(TT;TU;)Z",
			"java/util/function/BiFunction": "(TT;TU;)TR;",
			"java/util/function/BinaryOperator": "(TT;TT;)TT;",
			"java/util/function/ToIntFunction": "(TT;)I",
			"java/util/function/ToLongFunction": "(TT;)J",
			"java/util/function/ToDoubleFunction": "(TT;)D",
			"java/util/function/IntFunction": "(I)TR;",
			"java/util/function/ObjIntConsumer": "(TT;I)V",
			"java/util/Comparator": "(TT;TT;)I",
			"java/util/concurrent/Callable": "()TV;"
		};

		function createSigParser(sig) {
			let pos = 0;
			const len = sig.length;
			function skipRefTypeSig() {
				while (pos < len && sig.charCodeAt(pos) === 91) pos++; // '['
				if (pos >= len) return;
				const ch = sig.charCodeAt(pos);
				if (ch === 76) { // 'L'
					pos++;
					let depth = 0;
					while (pos < len) {
						const c = sig.charCodeAt(pos++);
						if (c === 60) depth++; // '<'
						else if (c === 62) depth--; // '>'
						else if (c === 59 && depth === 0) break; // ';'
					}
				} else if (ch === 84) { // 'T'
					pos++;
					while (pos < len && sig.charCodeAt(pos) !== 59) pos++;
					if (pos < len) pos++;
				} else {
					pos++;
				}
			}
			function resolveTypeVar(name, scope) {
				let cur = scope;
				while (cur) {
					if (cur.tvMap && cur.tvMap.has(name)) return cur.tvMap.get(name);
					cur = cur.parent;
				}
				return makeTypeVariable(name, scope ? scope.decl : null, [rt.getClassObject("java/lang/Object")]);
			}
			function parseTypeParameters(decl, parentScope) {
				if (pos >= len || sig.charCodeAt(pos) !== 60) {
					return { typeParams: [], scope: parentScope };
				}
				pos++; // '<'
				const tvMap = new Map();
				const scope = { decl, tvMap, parent: parentScope };
				const typeParams = [];
				const rawEntries = [];
				while (pos < len && sig.charCodeAt(pos) !== 62) {
					const nameStart = pos;
					while (pos < len && sig.charCodeAt(pos) !== 58) pos++; // ':'
					const name = sig.slice(nameStart, pos);
					const tv = makeTypeVariable(name, decl, null);
					typeParams.push(tv);
					tvMap.set(name, tv);
					const boundSlices = [];
					// ClassBound: ':' [ReferenceTypeSignature]
					if (pos < len && sig.charCodeAt(pos) === 58) {
						pos++;
						if (pos < len && sig.charCodeAt(pos) !== 58 && sig.charCodeAt(pos) !== 62) {
							const bStart = pos;
							skipRefTypeSig();
							boundSlices.push(sig.slice(bStart, pos));
						}
					}
					// InterfaceBound*: (':' ReferenceTypeSignature)*
					while (pos < len && sig.charCodeAt(pos) === 58) {
						pos++;
						const bStart = pos;
						skipRefTypeSig();
						boundSlices.push(sig.slice(bStart, pos));
					}
					rawEntries.push({ tv, boundSlices });
				}
				if (pos < len && sig.charCodeAt(pos) === 62) pos++; // '>'
				for (let i = 0; i < rawEntries.length; i++) {
					const entry = rawEntries[i];
					const bounds = [];
					for (let b = 0; b < entry.boundSlices.length; b++) {
						const bs = entry.boundSlices[b];
						if (!bs) continue;
						const sub = createSigParser(bs);
						bounds.push(sub.parseJavaTypeSig(scope));
					}
					entry.tv._bounds = bounds.length > 0 ? bounds : [rt.getClassObject("java/lang/Object")];
				}
				return { typeParams, scope };
			}
			function parseClassTypeSig(scope) {
				pos++; // 'L'
				let nameStart = pos;
				while (pos < len) {
					const c = sig.charCodeAt(pos);
					if (c === 59 || c === 60 || c === 46) break; // ';', '<', '.'
					pos++;
				}
				let currentInternal = sig.slice(nameStart, pos);
				let ownerType = null;
				while (pos < len) {
					const c = sig.charCodeAt(pos);
					if (c === 60) { // '<'
						pos++;
						const typeArgs = [];
						while (pos < len && sig.charCodeAt(pos) !== 62) {
							const tc = sig.charCodeAt(pos);
							if (tc === 42) { // '*'
								pos++;
								typeArgs.push(makeWildcardType([rt.getClassObject("java/lang/Object")], []));
							} else if (tc === 43) { // '+'
								pos++;
								typeArgs.push(makeWildcardType([parseJavaTypeSig(scope)], []));
							} else if (tc === 45) { // '-'
								pos++;
								typeArgs.push(makeWildcardType([rt.getClassObject("java/lang/Object")], [parseJavaTypeSig(scope)]));
							} else {
								typeArgs.push(parseJavaTypeSig(scope));
							}
						}
						if (pos < len && sig.charCodeAt(pos) === 62) pos++; // '>'
						ownerType = makeParameterizedType(rt.getClassObject(currentInternal), typeArgs, ownerType);
					} else if (ownerType !== null && c !== 46) {
						// Done after inner class without type args
					}
					if (pos < len && sig.charCodeAt(pos) === 46) { // '.'
						pos++;
						const innerStart = pos;
						while (pos < len) {
							const ic = sig.charCodeAt(pos);
							if (ic === 59 || ic === 60 || ic === 46) break;
							pos++;
						}
						const innerName = sig.slice(innerStart, pos);
						currentInternal = currentInternal + "$" + innerName;
						if (ownerType !== null && (pos >= len || sig.charCodeAt(pos) !== 60)) {
							ownerType = makeParameterizedType(rt.getClassObject(currentInternal), [], ownerType);
						}
					} else {
						break;
					}
				}
				if (pos < len && sig.charCodeAt(pos) === 59) pos++; // ';'
				return ownerType !== null ? ownerType : rt.getClassObject(currentInternal);
			}
			function parseJavaTypeSig(scope) {
				if (pos >= len) return rt.getClassObject("java/lang/Object");
				const c = sig.charCodeAt(pos);
				if (c === 76) return parseClassTypeSig(scope); // 'L'
				if (c === 84) { // 'T'
					pos++;
					const start = pos;
					while (pos < len && sig.charCodeAt(pos) !== 59) pos++;
					const name = sig.slice(start, pos);
					if (pos < len && sig.charCodeAt(pos) === 59) pos++;
					return resolveTypeVar(name, scope);
				}
				if (c === 91) { // '['
					pos++;
					const comp = parseJavaTypeSig(scope);
					if (comp && comp.__cls === "java/lang/Class") {
						return rt.getClassObject("[" + classObjToDescriptor(comp));
					}
					return makeGenericArrayType(comp);
				}
				const ch = sig.charAt(pos++);
				return rt._classForDescriptor(ch);
			}
			return {
				parseTypeParameters,
				parseJavaTypeSig,
				hasMore() { return pos < len; },
				peek() { return pos < len ? sig.charCodeAt(pos) : -1; },
				advance() { pos++; }
			};
		}

		function getClassGenericInfo(cls, visiting) {
			if (!cls) return null;
			if (cls._genericInfoCache) return cls._genericInfoCache;
			if (cls._syntheticGenericInterfaces) {
				const info = {
					typeParameters: [],
					genericSuperclass: rt.getClassObject("java/lang/Object"),
					genericInterfaces: cls._syntheticGenericInterfaces.slice(),
					scope: { decl: rt.getClassObject(cls.name), tvMap: new Map(), parent: null }
				};
				cls._genericInfoCache = info;
				return info;
			}
			const clsObj = rt.getClassObject(cls.name);
			const sig = (cls.parsed && cls.parsed.signature) || BUILTIN_CLASS_SIGNATURES[cls.name] || null;
			if (!sig) {
				const ifaces = cls.interfaces ? cls.interfaces.map(function (n) { return rt.getClassObject(n); }) : [];
				const sup = (cls.isInterface || cls.name === "java/lang/Object" || !cls.superName) ? null : rt.getClassObject(cls.superName);
				const info = {
					typeParameters: [],
					genericSuperclass: sup,
					genericInterfaces: ifaces,
					scope: { decl: clsObj, tvMap: new Map(), parent: null }
				};
				cls._genericInfoCache = info;
				return info;
			}
			const seen = visiting || new Set();
			if (seen.has(cls.name)) {
				return { typeParameters: [], genericSuperclass: cls.superName ? rt.getClassObject(cls.superName) : null, genericInterfaces: [], scope: { decl: clsObj, tvMap: new Map(), parent: null } };
			}
			seen.add(cls.name);
			let parentScope = null;
			const dollar = cls.name.lastIndexOf("$");
			if (dollar > 0) {
				const outerName = cls.name.slice(0, dollar);
				const outerCls = rt._resolveClassNoInit(outerName);
				if (outerCls && !seen.has(outerName)) {
					const outerInfo = getClassGenericInfo(outerCls, seen);
					if (outerInfo) parentScope = outerInfo.scope;
				}
			}
			const parser = createSigParser(sig);
			const tp = parser.parseTypeParameters(clsObj, parentScope);
			let genericSuperclass = null;
			if (parser.hasMore()) {
				const parsedSup = parser.parseJavaTypeSig(tp.scope);
				genericSuperclass = cls.isInterface ? null : parsedSup;
			}
			const genericInterfaces = [];
			while (parser.hasMore()) {
				genericInterfaces.push(parser.parseJavaTypeSig(tp.scope));
			}
			const info = {
				typeParameters: tp.typeParams,
				genericSuperclass,
				genericInterfaces,
				scope: tp.scope
			};
			cls._genericInfoCache = info;
			return info;
		}

		function parseMethodGenericSig(ownerName, methodObj) {
			if (!methodObj || !methodObj._signature) return null;
			if (methodObj._genericSigCache) return methodObj._genericSigCache;
			const ownerCls = ownerName ? rt._resolveClassNoInit(ownerName) : null;
			const ownerInfo = ownerCls ? getClassGenericInfo(ownerCls) : null;
			const parentScope = ownerInfo ? ownerInfo.scope : null;
			const parser = createSigParser(methodObj._signature);
			const tp = parser.parseTypeParameters(methodObj, parentScope);
			const params = [];
			if (parser.peek() === 40) { // '('
				parser.advance();
				while (parser.hasMore() && parser.peek() !== 41) { // ')'
					params.push(parser.parseJavaTypeSig(tp.scope));
				}
				if (parser.peek() === 41) parser.advance();
			}
			const ret = parser.hasMore() ? parser.parseJavaTypeSig(tp.scope) : rt._classForDescriptor("V");
			const res = { typeParameters: tp.typeParams, params, ret };
			methodObj._genericSigCache = res;
			return res;
		}

		function parseFieldGenericSig(ownerName, sigStr) {
			if (!sigStr) return null;
			const ownerCls = ownerName ? rt._resolveClassNoInit(ownerName) : null;
			const ownerInfo = ownerCls ? getClassGenericInfo(ownerCls) : null;
			const parser = createSigParser(sigStr);
			return parser.parseJavaTypeSig(ownerInfo ? ownerInfo.scope : null);
		}

		rt._makeParameterizedType = makeParameterizedType;
		rt._getClassGenericInfo = getClassGenericInfo;
		rt._parseMethodGenericSig = parseMethodGenericSig;
		rt._parseFieldGenericSig = parseFieldGenericSig;
		rt._builtinSamSignatures = BUILTIN_SAM_SIGNATURES;
		rt._createSigParser = createSigParser;

		// Upgrade java/lang/Class with full reflection + annotations
		rt.registerNativeClass("java/lang/Class", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable", "java/lang/reflect/Type", "java/lang/reflect/AnnotatedElement", "java/lang/reflect/GenericDeclaration"],
			methods: buildJavaLangClassMethods(rt)
		});

		// java/lang/reflect/InvocationTargetException constructor support
		rt.registerNativeClass("java/lang/reflect/InvocationTargetException", {
			superName: "java/lang/ReflectiveOperationException",
			methods: {
				"<init>(Ljava/lang/Throwable;)V": function (target) {
					this.target = target || null;
					this.cause = target || null;
					this.detailMessage = target ? rt.jvmToString(target, "Ljava/lang/Object;") : null;
				},
				"<init>(Ljava/lang/Throwable;Ljava/lang/String;)V": function (target, msg) {
					this.target = target || null;
					this.cause = target || null;
					this.detailMessage = msg == null ? null : strOf(msg);
				},
				"getTargetException()Ljava/lang/Throwable;": function () { return this.target || this.cause || null; },
				"getCause()Ljava/lang/Throwable;": function () { return this.target || this.cause || null; }
			}
		});

		// java/lang/ClassLoader
		rt.registerNativeClass("java/lang/ClassLoader", {
			superName: "java/lang/Object",
			methods: {
				"<init>()V": function () {},
				"<init>(Ljava/lang/ClassLoader;)V": function (parent) { this._parent = parent || null; },
				"getSystemClassLoader()Ljava/lang/ClassLoader;": function () { return rt._getSystemClassLoader(); },
				"getPlatformClassLoader()Ljava/lang/ClassLoader;": function () { return rt._getSystemClassLoader(); },
				"getParent()Ljava/lang/ClassLoader;": function () { return this._parent || null; },
				"loadClass(Ljava/lang/String;)Ljava/lang/Class;": function (name) {
					const dot = strOf(name);
					const internal = dot.replace(/\./g, "/");
					if (!rt._classExists(internal)) {
						throw rt.makeException("java/lang/ClassNotFoundException", dot);
					}
					rt._resolveClassNoInit(internal);
					return rt.getClassObject(internal);
				},
				"loadClass(Ljava/lang/String;Z)Ljava/lang/Class;": function (name) {
					return rt.invokeVirtual(this, "loadClass", "(Ljava/lang/String;)Ljava/lang/Class;", [name]);
				},
				"getResourceAsStream(Ljava/lang/String;)Ljava/io/InputStream;": function (name) {
					return rt._openResourceStream(strOf(name).replace(/^\/+/, ""));
				},
				"getResource(Ljava/lang/String;)Ljava/net/URL;": function (name) {
					const path = strOf(name).replace(/^\/+/, "");
					return rt._resources.has(path) ? { __cls: "java/net/URL", _url: "jar:memory:///" + path } : null;
				}
			}
		});

		// java/lang/reflect/AccessibleObject
		rt.registerNativeClass("java/lang/reflect/AccessibleObject", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/reflect/AnnotatedElement"],
			methods: {
				"setAccessible(Z)V": function (flag) { this._accessible = !!flag; },
				"trySetAccessible()Z": function () { this._accessible = true; return 1; },
				"isAccessible()Z": function () { return this._accessible ? 1 : 0; },
				"canAccess(Ljava/lang/Object;)Z": function () { return 1; },
				"getAnnotation(Ljava/lang/Class;)Ljava/lang/annotation/Annotation;": function (annClsObj) {
					if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
					return rt._findAnnotationOnList(this._annotations, classObjInternalName(annClsObj));
				},
				"getDeclaredAnnotation(Ljava/lang/Class;)Ljava/lang/annotation/Annotation;": function (annClsObj) {
					if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
					return rt._findAnnotationOnList(this._annotations, classObjInternalName(annClsObj));
				},
				"isAnnotationPresent(Ljava/lang/Class;)Z": function (annClsObj) {
					if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
					return rt._findAnnotationOnList(this._annotations, classObjInternalName(annClsObj)) != null ? 1 : 0;
				},
				"getAnnotations()[Ljava/lang/annotation/Annotation;": function () {
					return rt._materializeAnnotationArray(this._annotations);
				},
				"getDeclaredAnnotations()[Ljava/lang/annotation/Annotation;": function () {
					return rt._materializeAnnotationArray(this._annotations);
				},
				"getAnnotationsByType(Ljava/lang/Class;)[Ljava/lang/annotation/Annotation;": function (annClsObj) {
					const ann = rt._findAnnotationOnList(this._annotations, classObjInternalName(annClsObj));
					const arr = rt._newObjectArray(classObjInternalName(annClsObj), ann ? 1 : 0);
					if (ann) arr[0] = ann;
					return arr;
				},
				"getDeclaredAnnotationsByType(Ljava/lang/Class;)[Ljava/lang/annotation/Annotation;": function (annClsObj) {
					const ann = rt._findAnnotationOnList(this._annotations, classObjInternalName(annClsObj));
					const arr = rt._newObjectArray(classObjInternalName(annClsObj), ann ? 1 : 0);
					if (ann) arr[0] = ann;
					return arr;
				}
			}
		});

		// java/lang/reflect/Executable
		rt.registerNativeClass("java/lang/reflect/Executable", {
			superName: "java/lang/reflect/AccessibleObject",
			interfaces: ["java/lang/reflect/Member", "java/lang/reflect/GenericDeclaration"],
			methods: {
				"getName()Ljava/lang/String;": function () { return this._name || ""; },
				"getDeclaringClass()Ljava/lang/Class;": function () { return rt.getClassObject(this._owner || "java/lang/Object"); },
				"getModifiers()I": function () { return (this._accessFlags || 0) | 0; },
				"getParameterTypes()[Ljava/lang/Class;": function () {
					const params = parseMethodDescriptor(this._descriptor || "()V").params;
					const arr = rt._newObjectArray("java/lang/Class", params.length);
					for (let i = 0; i < params.length; i++) arr[i] = rt._classForDescriptor(params[i]);
					return arr;
				},
				"getGenericParameterTypes()[Ljava/lang/reflect/Type;": function () {
					if (this._signature && rt._parseMethodGenericSig) {
						const gs = rt._parseMethodGenericSig(this._owner, this);
						if (gs && gs.params) return makeTypeArray(gs.params);
					}
					return rt.invokeVirtual(this, "getParameterTypes", "()[Ljava/lang/Class;", EMPTY_ARGS);
				},
				"getTypeParameters()[Ljava/lang/reflect/TypeVariable;": function () {
					const list = (this._signature && rt._parseMethodGenericSig)
						? (rt._parseMethodGenericSig(this._owner, this).typeParameters || [])
						: [];
					const arr = rt._newObjectArray("java/lang/reflect/TypeVariable", list.length);
					for (let i = 0; i < list.length; i++) arr[i] = list[i];
					return arr;
				},
				"getParameterCount()I": function () {
					return parseMethodDescriptor(this._descriptor || "()V").params.length | 0;
				},
				"getParameterAnnotations()[[Ljava/lang/annotation/Annotation;": function () {
					const count = parseMethodDescriptor(this._descriptor || "()V").params.length;
					const outer = rt._newObjectArray("[Ljava/lang/annotation/Annotation;", count);
					const rawPA = this._paramAnnotations || [];
					for (let i = 0; i < count; i++) {
						const pList = (rawPA[i] || []).filter(function (a) { return a && a.visible !== false; });
						const inner = rt._newObjectArray("java/lang/annotation/Annotation", pList.length);
						for (let j = 0; j < pList.length; j++) inner[j] = rt._getAnnotationProxy(pList[j]);
						outer[i] = inner;
					}
					return outer;
				},
				"isVarArgs()Z": function () { return ((this._accessFlags || 0) & 0x0080) !== 0 ? 1 : 0; },
				"isSynthetic()Z": function () { return ((this._accessFlags || 0) & 0x1000) !== 0 ? 1 : 0; }
			}
		});

		function unboxReflectArgs(descriptor, rawArgs) {
			const params = parseMethodDescriptor(descriptor || "()V").params;
			const out = new Array(params.length);
			for (let i = 0; i < params.length; i++) {
				const raw = rawArgs && i < rawArgs.length ? rawArgs[i] : null;
				out[i] = rt._adaptValue(raw, "Ljava/lang/Object;", params[i]);
			}
			return out;
		}

		// java/lang/reflect/Method
		rt.registerNativeClass("java/lang/reflect/Method", {
			superName: "java/lang/reflect/Executable",
			methods: {
				"getReturnType()Ljava/lang/Class;": function () {
					return rt._classForDescriptor(parseMethodDescriptor(this._descriptor || "()V").ret);
				},
				"getGenericReturnType()Ljava/lang/reflect/Type;": function () {
					if (this._signature && rt._parseMethodGenericSig) {
						const gs = rt._parseMethodGenericSig(this._owner, this);
						if (gs && gs.ret) return gs.ret;
					}
					return rt._classForDescriptor(parseMethodDescriptor(this._descriptor || "()V").ret);
				},
				"getDefaultValue()Ljava/lang/Object;": function () {
					if (this._annotationDefault === undefined) return null;
					const ret = parseMethodDescriptor(this._descriptor || "()V").ret;
					const val = rt._materializeAnnotationValue(this._annotationDefault, ret);
					return rt._adaptValue(val, ret, "Ljava/lang/Object;");
				},
				"isDefault()Z": function () {
					const c = rt._resolveClassNoInit(this._owner);
					return (c && c.isInterface && ((this._accessFlags || 0) & (ACC_ABSTRACT | ACC_STATIC)) === 0) ? 1 : 0;
				},
				"isBridge()Z": function () { return ((this._accessFlags || 0) & 0x0040) !== 0 ? 1 : 0; },
				"invoke(Ljava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;": function (obj, args) {
					const desc = this._descriptor || "()V";
					const pd = parseMethodDescriptor(desc);
					const callArgs = unboxReflectArgs(desc, args);
					const isStatic = ((this._accessFlags || 0) & ACC_STATIC) !== 0;
					let res;
					if (isStatic) {
						res = rt.invokeStatic(this._owner, this._name, desc, callArgs);
					} else {
						if (obj == null) throw rt.makeException("java/lang/NullPointerException", "Method.invoke on null");
						res = rt.invokeVirtual(obj, this._name, desc, callArgs, this._owner);
					}
					if (pd.ret === "V") return null;
					return rt._adaptValue(res, pd.ret, "Ljava/lang/Object;");
				},
				"equals(Ljava/lang/Object;)Z": function (o) {
					return (o && o.__cls === "java/lang/reflect/Method"
						&& o._owner === this._owner && o._name === this._name && o._descriptor === this._descriptor) ? 1 : 0;
				},
				"hashCode()I": function () {
					return (javaStringHashCode(this._owner || "") ^ javaStringHashCode(this._name || "")) | 0;
				},
				"toString()Ljava/lang/String;": function () {
					return (this._owner || "").replace(/\//g, ".") + "." + (this._name || "") + (this._descriptor || "");
				}
			}
		});

		// java/lang/reflect/Constructor
		rt.registerNativeClass("java/lang/reflect/Constructor", {
			superName: "java/lang/reflect/Executable",
			methods: {
				"getName()Ljava/lang/String;": function () { return (this._owner || "").replace(/\//g, "."); },
				"newInstance([Ljava/lang/Object;)Ljava/lang/Object;": function (args) {
					const desc = this._descriptor || "()V";
					const callArgs = unboxReflectArgs(desc, args);
					const inst = rt.newInstance(this._owner);
					rt.invokeSpecial(inst, this._owner, "<init>", desc, callArgs);
					return inst;
				},
				"equals(Ljava/lang/Object;)Z": function (o) {
					return (o && o.__cls === "java/lang/reflect/Constructor"
						&& o._owner === this._owner && o._descriptor === this._descriptor) ? 1 : 0;
				},
				"hashCode()I": function () {
					return javaStringHashCode((this._owner || "") + (this._descriptor || ""));
				},
				"toString()Ljava/lang/String;": function () {
					return (this._owner || "").replace(/\//g, ".") + (this._descriptor || "()V");
				}
			}
		});

		// java/lang/reflect/Field
		rt.registerNativeClass("java/lang/reflect/Field", {
			superName: "java/lang/reflect/AccessibleObject",
			interfaces: ["java/lang/reflect/Member"],
			methods: {
				"getName()Ljava/lang/String;": function () { return this._name || ""; },
				"getDeclaringClass()Ljava/lang/Class;": function () { return rt.getClassObject(this._owner || "java/lang/Object"); },
				"getModifiers()I": function () { return (this._accessFlags || 0) | 0; },
				"getType()Ljava/lang/Class;": function () { return rt._classForDescriptor(this._descriptor || "Ljava/lang/Object;"); },
				"getGenericType()Ljava/lang/reflect/Type;": function () {
					if (this._signature && rt._parseFieldGenericSig) {
						return rt._parseFieldGenericSig(this._owner, this._signature);
					}
					return rt._classForDescriptor(this._descriptor || "Ljava/lang/Object;");
				},
				"isSynthetic()Z": function () { return ((this._accessFlags || 0) & 0x1000) !== 0 ? 1 : 0; },
				"isEnumConstant()Z": function () { return ((this._accessFlags || 0) & 0x4000) !== 0 ? 1 : 0; },
				"get(Ljava/lang/Object;)Ljava/lang/Object;": function (obj) {
					const isStatic = ((this._accessFlags || 0) & ACC_STATIC) !== 0;
					const v = isStatic
						? rt.getStatic(this._owner, this._name, this._descriptor)
						: rt.getField(obj, this._owner, this._name, this._descriptor);
					return rt._adaptValue(v, this._descriptor, "Ljava/lang/Object;");
				},
				"set(Ljava/lang/Object;Ljava/lang/Object;)V": function (obj, val) {
					const isStatic = ((this._accessFlags || 0) & ACC_STATIC) !== 0;
					const adapted = rt._adaptValue(val, "Ljava/lang/Object;", this._descriptor);
					if (isStatic) {
						rt.putStatic(this._owner, this._name, this._descriptor, adapted);
					} else {
						rt.putField(obj, this._owner, this._name, this._descriptor, adapted);
					}
				},
				"getBoolean(Ljava/lang/Object;)Z": function (obj) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [obj]);
					return rt._adaptValue(v, "Ljava/lang/Object;", "Z") ? 1 : 0;
				},
				"getByte(Ljava/lang/Object;)B": function (obj) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [obj]);
					return ((rt._adaptValue(v, "Ljava/lang/Object;", "I") << 24) >> 24);
				},
				"getChar(Ljava/lang/Object;)C": function (obj) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [obj]);
					return rt._adaptValue(v, "Ljava/lang/Object;", "C") & 0xFFFF;
				},
				"getShort(Ljava/lang/Object;)S": function (obj) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [obj]);
					return ((rt._adaptValue(v, "Ljava/lang/Object;", "I") << 16) >> 16);
				},
				"getInt(Ljava/lang/Object;)I": function (obj) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [obj]);
					return rt._adaptValue(v, "Ljava/lang/Object;", "I") | 0;
				},
				"getLong(Ljava/lang/Object;)J": function (obj) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [obj]);
					return rt._adaptValue(v, "Ljava/lang/Object;", "J");
				},
				"getFloat(Ljava/lang/Object;)F": function (obj) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [obj]);
					return Math.fround(rt._adaptValue(v, "Ljava/lang/Object;", "F"));
				},
				"getDouble(Ljava/lang/Object;)D": function (obj) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [obj]);
					return Number(rt._adaptValue(v, "Ljava/lang/Object;", "D"));
				},
				"setBoolean(Ljava/lang/Object;Z)V": function (obj, v) { rt.invokeVirtual(this, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [obj, v ? rt._boolTrue : rt._boolFalse]); },
				"setByte(Ljava/lang/Object;B)V": function (obj, v) { rt.invokeVirtual(this, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [obj, { __cls: "java/lang/Byte", value: (v << 24) >> 24 }]); },
				"setChar(Ljava/lang/Object;C)V": function (obj, v) { rt.invokeVirtual(this, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [obj, { __cls: "java/lang/Character", value: v & 0xFFFF }]); },
				"setShort(Ljava/lang/Object;S)V": function (obj, v) { rt.invokeVirtual(this, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [obj, { __cls: "java/lang/Short", value: (v << 16) >> 16 }]); },
				"setInt(Ljava/lang/Object;I)V": function (obj, v) { rt.invokeVirtual(this, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [obj, COMPILED_HELPERS.boxInt(v)]); },
				"setLong(Ljava/lang/Object;J)V": function (obj, v) { rt.invokeVirtual(this, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [obj, { __cls: "java/lang/Long", value: BigInt.asIntN(64, v) }]); },
				"setFloat(Ljava/lang/Object;F)V": function (obj, v) { rt.invokeVirtual(this, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [obj, COMPILED_HELPERS.boxFloat(v)]); },
				"setDouble(Ljava/lang/Object;D)V": function (obj, v) { rt.invokeVirtual(this, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [obj, COMPILED_HELPERS.boxDouble(v)]); },
				"equals(Ljava/lang/Object;)Z": function (o) {
					return (o && o.__cls === "java/lang/reflect/Field" && o._owner === this._owner && o._name === this._name) ? 1 : 0;
				},
				"hashCode()I": function () {
					return (javaStringHashCode(this._owner || "") ^ javaStringHashCode(this._name || "")) | 0;
				},
				"toString()Ljava/lang/String;": function () {
					return (this._owner || "").replace(/\//g, ".") + "." + (this._name || "");
				}
			}
		});

		// java/lang/reflect/Modifier
		rt.registerNativeClass("java/lang/reflect/Modifier", {
			superName: "java/lang/Object",
			staticFields: {
				PUBLIC: 0x0001, PRIVATE: 0x0002, PROTECTED: 0x0004, STATIC: 0x0008,
				FINAL: 0x0010, SYNCHRONIZED: 0x0020, VOLATILE: 0x0040, TRANSIENT: 0x0080,
				NATIVE: 0x0100, INTERFACE: 0x0200, ABSTRACT: 0x0400, STRICT: 0x0800
			},
			methods: {
				"isPublic(I)Z": function (m) { return (m & 0x0001) !== 0 ? 1 : 0; },
				"isPrivate(I)Z": function (m) { return (m & 0x0002) !== 0 ? 1 : 0; },
				"isProtected(I)Z": function (m) { return (m & 0x0004) !== 0 ? 1 : 0; },
				"isStatic(I)Z": function (m) { return (m & 0x0008) !== 0 ? 1 : 0; },
				"isFinal(I)Z": function (m) { return (m & 0x0010) !== 0 ? 1 : 0; },
				"isSynchronized(I)Z": function (m) { return (m & 0x0020) !== 0 ? 1 : 0; },
				"isVolatile(I)Z": function (m) { return (m & 0x0040) !== 0 ? 1 : 0; },
				"isTransient(I)Z": function (m) { return (m & 0x0080) !== 0 ? 1 : 0; },
				"isNative(I)Z": function (m) { return (m & 0x0100) !== 0 ? 1 : 0; },
				"isInterface(I)Z": function (m) { return (m & 0x0200) !== 0 ? 1 : 0; },
				"isAbstract(I)Z": function (m) { return (m & 0x0400) !== 0 ? 1 : 0; },
				"isStrict(I)Z": function (m) { return (m & 0x0800) !== 0 ? 1 : 0; }
			}
		});

		// java/lang/reflect/Array
		rt.registerNativeClass("java/lang/reflect/Array", {
			superName: "java/lang/Object",
			methods: {
				"newInstance(Ljava/lang/Class;I)Ljava/lang/Object;": function (compType, len) {
					if (!compType) throw rt.makeException("java/lang/NullPointerException", null);
					return rt.createArray("[" + classObjToDescriptor(compType), len | 0);
				},
				"newInstance(Ljava/lang/Class;[I)Ljava/lang/Object;": function (compType, dims) {
					if (!compType || !dims) throw rt.makeException("java/lang/NullPointerException", null);
					let prefix = "";
					for (let i = 0; i < dims.length; i++) prefix += "[";
					return rt.createMultiArray(prefix + classObjToDescriptor(compType), dims, 0);
				},
				"getLength(Ljava/lang/Object;)I": function (arr) {
					if (!arr) throw rt.makeException("java/lang/NullPointerException", null);
					return arr.length | 0;
				},
				"get(Ljava/lang/Object;I)Ljava/lang/Object;": function (arr, idx) {
					const i = checkArrayAccess(rt, arr, idx);
					const elemDesc = arr.__elemType && arr.__elemType.length === 1 ? arr.__elemType : "Ljava/lang/Object;";
					return rt._adaptValue(arr[i], elemDesc, "Ljava/lang/Object;");
				},
				"set(Ljava/lang/Object;ILjava/lang/Object;)V": function (arr, idx, val) {
					const i = checkArrayAccess(rt, arr, idx);
					const elemDesc = arr.__elemType && arr.__elemType.length === 1 ? arr.__elemType : "Ljava/lang/Object;";
					arr[i] = rt._adaptValue(val, "Ljava/lang/Object;", elemDesc);
				}
			}
		});

		// java/lang/reflect/Proxy
		rt.registerNativeClass("java/lang/reflect/Proxy", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable"],
			methods: {
				"<init>(Ljava/lang/reflect/InvocationHandler;)V": function (h) { this.h = h; },
				"newProxyInstance(Ljava/lang/ClassLoader;[Ljava/lang/Class;Ljava/lang/reflect/InvocationHandler;)Ljava/lang/Object;": function (loader, ifaces, handler) {
					return rt._createReflectProxy(loader, ifaces, handler);
				},
				"isProxyClass(Ljava/lang/Class;)Z": function (clsObj) {
					return (clsObj && rt._proxyClasses.has(classObjInternalName(clsObj))) ? 1 : 0;
				},
				"getInvocationHandler(Ljava/lang/Object;)Ljava/lang/reflect/InvocationHandler;": function (proxy) {
					if (!proxy || !proxy.__proxyHandler) {
						throw rt.makeException("java/lang/IllegalArgumentException", "not a proxy instance");
					}
					return proxy.__proxyHandler;
				},
				"getProxyClass(Ljava/lang/ClassLoader;[Ljava/lang/Class;)Ljava/lang/Class;": function (_loader, ifaces) {
					const names = [];
					if (ifaces) {
						for (let i = 0; i < ifaces.length; i++) {
							if (ifaces[i]) names.push(rt.resolveClassName(classObjInternalName(ifaces[i])));
						}
					}
					const pCls = rt._getOrCreateProxyClass(names);
					return rt.getClassObject(pCls.name);
				}
			}
		});

		// com/google/common/reflect/AbstractInvocationHandler (Guava)
		rt.registerNativeClass("com/google/common/reflect/AbstractInvocationHandler", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/reflect/InvocationHandler"],
			methods: {
				"<init>()V": function () {},
				"invoke(Ljava/lang/Object;Ljava/lang/reflect/Method;[Ljava/lang/Object;)Ljava/lang/Object;": function (proxy, method, args) {
					const safeArgs = args == null ? rt._newObjectArray("java/lang/Object", 0) : args;
					const mName = method ? (method._name || "") : "";
					const mParams = method ? parseMethodDescriptor(method._descriptor || "()V").params : [];
					if (safeArgs.length === 0 && mName === "hashCode" && mParams.length === 0) {
						return COMPILED_HELPERS.boxInt(rt.invokeVirtual(this, "hashCode", "()I", EMPTY_ARGS));
					}
					if (safeArgs.length === 1 && mName === "equals" && mParams.length === 1 && mParams[0] === "Ljava/lang/Object;") {
						const arg = safeArgs[0];
						if (arg == null) return rt._boolFalse;
						if (proxy === arg) return rt._boolTrue;
						if (arg.__proxyHandler && proxy.__cls === arg.__cls) {
							return rt.invokeVirtual(this, "equals", "(Ljava/lang/Object;)Z", [arg.__proxyHandler]) ? rt._boolTrue : rt._boolFalse;
						}
						return rt._boolFalse;
					}
					if (safeArgs.length === 0 && mName === "toString" && mParams.length === 0) {
						return rt.invokeVirtual(this, "toString", "()Ljava/lang/String;", EMPTY_ARGS);
					}
					return rt.invokeVirtual(this, "handleInvocation", "(Ljava/lang/Object;Ljava/lang/reflect/Method;[Ljava/lang/Object;)Ljava/lang/Object;", [proxy, method, safeArgs]);
				},
				"equals(Ljava/lang/Object;)Z": function (o) { return this === o ? 1 : 0; },
				"hashCode()I": function () { return rt._identityHash(this); },
				"toString()Ljava/lang/String;": function () {
					return (this.__cls || "com/google/common/reflect/AbstractInvocationHandler").replace(/\//g, ".") + "@" + (rt._identityHash(this) >>> 0).toString(16);
				}
			}
		});

		// java/lang/invoke/MethodType, MethodHandle, MethodHandles, MethodHandles$Lookup
		rt.registerNativeClass("java/lang/invoke/MethodType", {
			superName: "java/lang/Object",
			methods: {
				"methodType(Ljava/lang/Class;)Ljava/lang/invoke/MethodType;": function (retCls) {
					return { __cls: "java/lang/invoke/MethodType", _descriptor: "()" + classObjToDescriptor(retCls) };
				},
				"methodType(Ljava/lang/Class;[Ljava/lang/Class;)Ljava/lang/invoke/MethodType;": function (retCls, ptypes) {
					let p = "(";
					if (ptypes) for (let i = 0; i < ptypes.length; i++) p += classObjToDescriptor(ptypes[i]);
					p += ")" + classObjToDescriptor(retCls);
					return { __cls: "java/lang/invoke/MethodType", _descriptor: p };
				},
				"methodType(Ljava/lang/Class;Ljava/lang/Class;)Ljava/lang/invoke/MethodType;": function (retCls, p0) {
					return { __cls: "java/lang/invoke/MethodType", _descriptor: "(" + classObjToDescriptor(p0) + ")" + classObjToDescriptor(retCls) };
				},
				"methodType(Ljava/lang/Class;Ljava/lang/Class;[Ljava/lang/Class;)Ljava/lang/invoke/MethodType;": function (retCls, p0, rest) {
					let p = "(" + classObjToDescriptor(p0);
					if (rest) for (let i = 0; i < rest.length; i++) p += classObjToDescriptor(rest[i]);
					p += ")" + classObjToDescriptor(retCls);
					return { __cls: "java/lang/invoke/MethodType", _descriptor: p };
				},
				"toMethodDescriptorString()Ljava/lang/String;": function () { return this._descriptor || "()V"; },
				"toString()Ljava/lang/String;": function () { return this._descriptor || "()V"; }
			}
		});

		function invokeMethodHandleObj(mhObj, passedArgs, callRetDesc) {
			const bound = mhObj._boundArgs || EMPTY_ARGS;
			const all = bound.length > 0 ? bound.concat(passedArgs) : passedArgs;
			let res = null;
			if (mhObj._jsFn) {
				res = mhObj._jsFn.apply(null, all);
			} else if (mhObj._reflectMethod) {
				const m = mhObj._reflectMethod;
				const isStatic = ((m._accessFlags || 0) & ACC_STATIC) !== 0;
				const receiver = isStatic ? null : all[0];
				const callArgs = isStatic ? all : all.slice(1);
				if (mhObj._isSpecial && !isStatic) {
					const desc = m._descriptor || "()V";
					const unboxed = unboxReflectArgs(desc, callArgs);
					res = rt.invokeSpecial(receiver, m._owner, m._name, desc, unboxed);
					const retD = parseMethodDescriptor(desc).ret;
					if (retD !== "V" && (!callRetDesc || callRetDesc === "Ljava/lang/Object;")) {
						res = rt._adaptValue(res, retD, "Ljava/lang/Object;");
					}
				} else {
					res = rt.invokeVirtual(m, "invoke", "(Ljava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;", [receiver, callArgs]);
				}
			} else if (mhObj._reflectCtor) {
				res = rt.invokeVirtual(mhObj._reflectCtor, "newInstance", "([Ljava/lang/Object;)Ljava/lang/Object;", [all]);
			} else if (mhObj._reflectFieldGet) {
				res = rt.invokeVirtual(mhObj._reflectFieldGet, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [all[0]]);
			} else if (mhObj._reflectFieldSet) {
				rt.invokeVirtual(mhObj._reflectFieldSet, "set", "(Ljava/lang/Object;Ljava/lang/Object;)V", [all[0], all[1]]);
				return null;
			} else if (mhObj._mh) {
				res = rt._invokeMethodHandle(mhObj._mh, all, null, null);
			}
			if (callRetDesc && callRetDesc !== "V" && callRetDesc.length === 1 && res != null && typeof res === "object") {
				return rt._adaptValue(res, "Ljava/lang/Object;", callRetDesc);
			}
			return res;
		}
		rt._invokeMethodHandleObj = invokeMethodHandleObj;

		rt.registerNativeClass("java/lang/invoke/MethodHandle", {
			superName: "java/lang/Object",
			methods: {
				"bindTo(Ljava/lang/Object;)Ljava/lang/invoke/MethodHandle;": function (val) {
					const prev = this._boundArgs ? this._boundArgs.slice() : [];
					prev.push(val);
					return {
						__cls: "java/lang/invoke/MethodHandle",
						_mh: this._mh || null,
						_jsFn: this._jsFn || null,
						_isSpecial: !!this._isSpecial,
						_reflectMethod: this._reflectMethod || null,
						_reflectCtor: this._reflectCtor || null,
						_reflectFieldGet: this._reflectFieldGet || null,
						_reflectFieldSet: this._reflectFieldSet || null,
						_boundArgs: prev
					};
				},
				"invokeWithArguments([Ljava/lang/Object;)Ljava/lang/Object;": function (args) {
					return invokeMethodHandleObj(this, args ? Array.from(args) : [], "Ljava/lang/Object;");
				},
				"invokeWithArguments(Ljava/util/List;)Ljava/lang/Object;": function (list) {
					const arr = list ? rt.invokeInterface(list, "java/util/List", "toArray", "()[Ljava/lang/Object;", EMPTY_ARGS) : [];
					return invokeMethodHandleObj(this, arr ? Array.from(arr) : [], "Ljava/lang/Object;");
				},
				"invoke": function () {
					return invokeMethodHandleObj(this, Array.prototype.slice.call(arguments), null);
				},
				"invokeExact": function () {
					return invokeMethodHandleObj(this, Array.prototype.slice.call(arguments), null);
				},
				"asType(Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/MethodHandle;": function () { return this; },
				"asFixedArity()Ljava/lang/invoke/MethodHandle;": function () { return this; }
			}
		});

		// java/lang/invoke/CallSite, ConstantCallSite, MutableCallSite
		const callSiteMethods = {
			"<init>(Ljava/lang/invoke/MethodHandle;)V": function (target) { this._target = target; },
			"<init>(Ljava/lang/invoke/MethodType;)V": function (mt) { this._type = mt; this._target = null; },
			"getTarget()Ljava/lang/invoke/MethodHandle;": function () { return this._target || null; },
			"setTarget(Ljava/lang/invoke/MethodHandle;)V": function (t) { this._target = t; },
			"dynamicInvoker()Ljava/lang/invoke/MethodHandle;": function () { return this._target || null; }
		};
		rt.registerNativeClass("java/lang/invoke/CallSite", { superName: "java/lang/Object", methods: callSiteMethods });
		rt.registerNativeClass("java/lang/invoke/ConstantCallSite", { superName: "java/lang/invoke/CallSite", methods: Object.assign({}, callSiteMethods) });
		rt.registerNativeClass("java/lang/invoke/MutableCallSite", { superName: "java/lang/invoke/CallSite", methods: Object.assign({}, callSiteMethods) });
		rt.registerNativeClass("java/lang/invoke/VolatileCallSite", { superName: "java/lang/invoke/CallSite", methods: Object.assign({}, callSiteMethods) });

		// java/lang/invoke/VarHandle (field, static field, and array VarHandles)
		function vhGet(vh, args) {
			if (vh._arrayType) return args[0] ? args[0][args[1] | 0] : null;
			if (vh._isStatic) return rt.getStatic(vh._owner, vh._name, vh._type || "Ljava/lang/Object;");
			return rt.getField(args[0], vh._owner, vh._name, vh._type || "Ljava/lang/Object;");
		}
		function vhSet(vh, args) {
			if (vh._arrayType) { if (args[0]) args[0][args[1] | 0] = args[2]; return; }
			if (vh._isStatic) { rt.putStatic(vh._owner, vh._name, vh._type || "Ljava/lang/Object;", args[0]); return; }
			rt.putField(args[0], vh._owner, vh._name, vh._type || "Ljava/lang/Object;", args[1]);
		}
		const varHandleMethods = {
			"get": function () { return vhGet(this, arguments); },
			"getVolatile": function () { return vhGet(this, arguments); },
			"getAcquire": function () { return vhGet(this, arguments); },
			"getOpaque": function () { return vhGet(this, arguments); },
			"set": function () { vhSet(this, arguments); },
			"setVolatile": function () { vhSet(this, arguments); },
			"setRelease": function () { vhSet(this, arguments); },
			"setOpaque": function () { vhSet(this, arguments); },
			"getAndSet": function () {
				const prev = vhGet(this, arguments);
				vhSet(this, arguments);
				return prev;
			},
			"compareAndSet": function () {
				if (this._arrayType) {
					const arr = arguments[0], idx = arguments[1] | 0, exp = arguments[2], upd = arguments[3];
					if (arr && arr[idx] === exp) { arr[idx] = upd; return 1; }
					return 0;
				}
				if (this._isStatic) {
					const cur = vhGet(this, EMPTY_ARGS);
					if (cur === arguments[0]) { vhSet(this, [arguments[1]]); return 1; }
					return 0;
				}
				const cur = vhGet(this, [arguments[0]]);
				if (cur === arguments[1]) { vhSet(this, [arguments[0], arguments[2]]); return 1; }
				return 0;
			},
			"weakCompareAndSet": function () { return varHandleMethods.compareAndSet.apply(this, arguments); },
			"getAndAdd": function () {
				const prev = vhGet(this, arguments);
				const delta = this._arrayType ? arguments[2] : (this._isStatic ? arguments[0] : arguments[1]);
				const next = (typeof prev === "bigint") ? BigInt.asIntN(64, prev + BigInt(delta)) : (((prev | 0) + (delta | 0)) | 0);
				if (this._arrayType) vhSet(this, [arguments[0], arguments[1], next]);
				else if (this._isStatic) vhSet(this, [next]);
				else vhSet(this, [arguments[0], next]);
				return prev;
			}
		};
		rt.registerNativeClass("java/lang/invoke/VarHandle", { superName: "java/lang/Object", methods: varHandleMethods });

		const defaultLookup = { __cls: "java/lang/invoke/MethodHandles$Lookup" };
		rt.registerNativeClass("java/lang/invoke/MethodHandles$Lookup", {
			superName: "java/lang/Object",
			methods: {
				"unreflect(Ljava/lang/reflect/Method;)Ljava/lang/invoke/MethodHandle;": function (m) {
					if (!m) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/lang/invoke/MethodHandle", _reflectMethod: m, _boundArgs: [] };
				},
				"unreflectConstructor(Ljava/lang/reflect/Constructor;)Ljava/lang/invoke/MethodHandle;": function (c) {
					if (!c) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/lang/invoke/MethodHandle", _reflectCtor: c, _boundArgs: [] };
				},
				"unreflectGetter(Ljava/lang/reflect/Field;)Ljava/lang/invoke/MethodHandle;": function (f) {
					if (!f) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/lang/invoke/MethodHandle", _reflectFieldGet: f, _boundArgs: [] };
				},
				"unreflectSetter(Ljava/lang/reflect/Field;)Ljava/lang/invoke/MethodHandle;": function (f) {
					if (!f) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/lang/invoke/MethodHandle", _reflectFieldSet: f, _boundArgs: [] };
				},
				"findVirtual(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/MethodHandle;": function (refc, name, mt) {
					const desc = mt ? mt._descriptor : "()V";
					const m = rt._makeReflectMethod(classObjInternalName(refc), { name: strOf(name), descriptor: desc, accessFlags: 0x0001, annotations: [] });
					return { __cls: "java/lang/invoke/MethodHandle", _reflectMethod: m, _boundArgs: [] };
				},
				"findStatic(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/MethodHandle;": function (refc, name, mt) {
					const desc = mt ? mt._descriptor : "()V";
					const m = rt._makeReflectMethod(classObjInternalName(refc), { name: strOf(name), descriptor: desc, accessFlags: 0x0009, annotations: [] });
					return { __cls: "java/lang/invoke/MethodHandle", _reflectMethod: m, _boundArgs: [] };
				},
				"findSpecial(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/Class;)Ljava/lang/invoke/MethodHandle;": function (refc, name, mt) {
					const desc = mt ? mt._descriptor : "()V";
					const m = rt._makeReflectMethod(classObjInternalName(refc), { name: strOf(name), descriptor: desc, accessFlags: 0x0001, annotations: [] });
					return { __cls: "java/lang/invoke/MethodHandle", _reflectMethod: m, _isSpecial: true, _boundArgs: [] };
				},
				"findConstructor(Ljava/lang/Class;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/MethodHandle;": function (refc, mt) {
					const desc = mt ? mt._descriptor : "()V";
					const c = rt._makeReflectCtor(classObjInternalName(refc), { name: "<init>", descriptor: desc, accessFlags: 0x0001, annotations: [] });
					return { __cls: "java/lang/invoke/MethodHandle", _reflectCtor: c, _boundArgs: [] };
				},
				"findGetter(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/invoke/MethodHandle;": function (refc, name, typeCls) {
					const f = rt._makeReflectField(classObjInternalName(refc), { name: strOf(name), descriptor: classObjToDescriptor(typeCls), accessFlags: 0x0001, annotations: [] });
					return { __cls: "java/lang/invoke/MethodHandle", _reflectFieldGet: f, _boundArgs: [] };
				},
				"findSetter(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/invoke/MethodHandle;": function (refc, name, typeCls) {
					const f = rt._makeReflectField(classObjInternalName(refc), { name: strOf(name), descriptor: classObjToDescriptor(typeCls), accessFlags: 0x0001, annotations: [] });
					return { __cls: "java/lang/invoke/MethodHandle", _reflectFieldSet: f, _boundArgs: [] };
				},
				"findStaticGetter(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/invoke/MethodHandle;": function (refc, name, typeCls) {
					const f = rt._makeReflectField(classObjInternalName(refc), { name: strOf(name), descriptor: classObjToDescriptor(typeCls), accessFlags: 0x0009, annotations: [] });
					return { __cls: "java/lang/invoke/MethodHandle", _reflectFieldGet: f, _boundArgs: [] };
				},
				"findStaticSetter(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/invoke/MethodHandle;": function (refc, name, typeCls) {
					const f = rt._makeReflectField(classObjInternalName(refc), { name: strOf(name), descriptor: classObjToDescriptor(typeCls), accessFlags: 0x0009, annotations: [] });
					return { __cls: "java/lang/invoke/MethodHandle", _reflectFieldSet: f, _boundArgs: [] };
				},
				"findVarHandle(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/invoke/VarHandle;": function (refc, name, typeCls) {
					return { __cls: "java/lang/invoke/VarHandle", _owner: classObjInternalName(refc), _name: strOf(name), _type: classObjToDescriptor(typeCls), _isStatic: false };
				},
				"findStaticVarHandle(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/invoke/VarHandle;": function (refc, name, typeCls) {
					return { __cls: "java/lang/invoke/VarHandle", _owner: classObjInternalName(refc), _name: strOf(name), _type: classObjToDescriptor(typeCls), _isStatic: true };
				},
				"in(Ljava/lang/Class;)Ljava/lang/invoke/MethodHandles$Lookup;": function () { return this; }
			}
		});
		rt.registerNativeClass("java/lang/invoke/MethodHandles", {
			superName: "java/lang/Object",
			methods: {
				"lookup()Ljava/lang/invoke/MethodHandles$Lookup;": function () { return defaultLookup; },
				"publicLookup()Ljava/lang/invoke/MethodHandles$Lookup;": function () { return defaultLookup; },
				"privateLookupIn(Ljava/lang/Class;Ljava/lang/invoke/MethodHandles$Lookup;)Ljava/lang/invoke/MethodHandles$Lookup;": function () { return defaultLookup; },
				"constant(Ljava/lang/Class;Ljava/lang/Object;)Ljava/lang/invoke/MethodHandle;": function (_t, val) {
					return { __cls: "java/lang/invoke/MethodHandle", _jsFn: function () { return val; }, _boundArgs: [] };
				},
				"identity(Ljava/lang/Class;)Ljava/lang/invoke/MethodHandle;": function () {
					return { __cls: "java/lang/invoke/MethodHandle", _jsFn: function (x) { return x; }, _boundArgs: [] };
				},
				"arrayElementVarHandle(Ljava/lang/Class;)Ljava/lang/invoke/VarHandle;": function (arrCls) {
					return { __cls: "java/lang/invoke/VarHandle", _arrayType: classObjInternalName(arrCls) };
				}
			}
		});

		// java/util/ServiceLoader & ServiceLoader$Provider
		rt.registerNativeClass("java/util/ServiceLoader$Provider", {
			superName: "java/lang/Object",
			isInterface: true,
			interfaces: ["java/util/function/Supplier"],
			methods: {
				"type()Ljava/lang/Class;": function () { return rt.getClassObject(this._implInternal); },
				"get()Ljava/lang/Object;": function () {
					if (!this._instance) {
						const inst = rt.newInstance(this._implInternal);
						rt.invokeSpecial(inst, this._implInternal, "<init>", "()V", EMPTY_ARGS);
						this._instance = inst;
					}
					return this._instance;
				}
			}
		});

		function getServiceProviderNames(loaderObj) {
			const internal = loaderObj._serviceInternal || "";
			const dot = internal.replace(/\//g, ".");
			const list = rt._services.get(dot) || rt._services.get(internal) || [];
			return list;
		}

		function instantiateServiceProviders(loaderObj) {
			if (loaderObj._instances) return loaderObj._instances;
			const names = getServiceProviderNames(loaderObj);
			const out = [];
			for (let i = 0; i < names.length; i++) {
				const implInternal = names[i].replace(/\./g, "/");
				const inst = rt.newInstance(implInternal);
				rt.invokeSpecial(inst, implInternal, "<init>", "()V", EMPTY_ARGS);
				out.push(inst);
			}
			loaderObj._instances = out;
			return out;
		}

		rt.registerNativeClass("java/util/ServiceLoader", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/Iterable"],
			methods: {
				"load(Ljava/lang/Class;)Ljava/util/ServiceLoader;": function (svcCls) {
					if (!svcCls) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/util/ServiceLoader", _serviceInternal: rt.resolveClassName(classObjInternalName(svcCls)), _instances: null };
				},
				"load(Ljava/lang/Class;Ljava/lang/ClassLoader;)Ljava/util/ServiceLoader;": function (svcCls) {
					if (!svcCls) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/util/ServiceLoader", _serviceInternal: rt.resolveClassName(classObjInternalName(svcCls)), _instances: null };
				},
				"load(Ljava/lang/ModuleLayer;Ljava/lang/Class;)Ljava/util/ServiceLoader;": function (_layer, svcCls) {
					if (!svcCls) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/util/ServiceLoader", _serviceInternal: rt.resolveClassName(classObjInternalName(svcCls)), _instances: null };
				},
				"loadInstalled(Ljava/lang/Class;)Ljava/util/ServiceLoader;": function (svcCls) {
					if (!svcCls) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/util/ServiceLoader", _serviceInternal: rt.resolveClassName(classObjInternalName(svcCls)), _instances: null };
				},
				"iterator()Ljava/util/Iterator;": function () {
					const items = instantiateServiceProviders(this);
					return { __cls: "java/util/Iterator", _items: items.slice(), _arr: items.slice(), _backing: null, _idx: 0 };
				},
				"findFirst()Ljava/util/Optional;": function () {
					const names = getServiceProviderNames(this);
					if (names.length === 0) {
						return rt.invokeStatic("java/util/Optional", "empty", "()Ljava/util/Optional;", EMPTY_ARGS);
					}
					const items = instantiateServiceProviders(this);
					if (items.length === 0) {
						return rt.invokeStatic("java/util/Optional", "empty", "()Ljava/util/Optional;", EMPTY_ARGS);
					}
					return rt.invokeStatic("java/util/Optional", "of", "(Ljava/lang/Object;)Ljava/util/Optional;", [items[0]]);
				},
				"stream()Ljava/util/stream/Stream;": function () {
					const names = getServiceProviderNames(this);
					const arr = rt._newObjectArray("java/util/ServiceLoader$Provider", names.length);
					for (let i = 0; i < names.length; i++) {
						arr[i] = { __cls: "java/util/ServiceLoader$Provider", _implInternal: names[i].replace(/\./g, "/"), _instance: null };
					}
					return rt.invokeStatic("java/util/stream/Stream", "of", "([Ljava/lang/Object;)Ljava/util/stream/Stream;", [arr]);
				},
				"forEach(Ljava/util/function/Consumer;)V": function (fn) {
					const items = instantiateServiceProviders(this);
					for (let i = 0; i < items.length; i++) {
						rt.invokeInterface(fn, "java/util/function/Consumer", "accept", "(Ljava/lang/Object;)V", [items[i]]);
					}
				},
				"reload()V": function () { this._instances = null; }
			}
		});

		// java/lang/ThreadLocal & InheritableThreadLocal
		rt.registerNativeClass("java/lang/ThreadLocal", {
			superName: "java/lang/Object",
			ctor: function () { this._hasValue = false; this._value = null; this._supplier = null; },
			methods: {
				"<init>()V": function () { this._hasValue = false; this._value = null; this._supplier = null; },
				"initialValue()Ljava/lang/Object;": function () { return null; },
				"get()Ljava/lang/Object;": function () {
					if (!this._hasValue) {
						if (this._supplier) {
							this._value = rt.invokeInterface(this._supplier, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", EMPTY_ARGS);
						} else {
							this._value = rt.invokeVirtual(this, "initialValue", "()Ljava/lang/Object;", EMPTY_ARGS);
						}
						this._hasValue = true;
					}
					return this._value;
				},
				"set(Ljava/lang/Object;)V": function (v) { this._value = v; this._hasValue = true; },
				"remove()V": function () { this._value = null; this._hasValue = false; },
				"withInitial(Ljava/util/function/Supplier;)Ljava/lang/ThreadLocal;": function (sup) {
					if (!sup) throw rt.makeException("java/lang/NullPointerException", null);
					return { __cls: "java/lang/ThreadLocal", _hasValue: false, _value: null, _supplier: sup };
				}
			}
		});
		rt.registerNativeClass("java/lang/InheritableThreadLocal", {
			superName: "java/lang/ThreadLocal",
			methods: {
				"<init>()V": function () { this._hasValue = false; this._value = null; this._supplier = null; },
				"childValue(Ljava/lang/Object;)Ljava/lang/Object;": function (parentValue) { return parentValue; }
			}
		});

		// java/lang/Thread & java/lang/ScopedValue
		const mainThreadObj = { __cls: "java/lang/Thread", _name: "Render thread", _id: 1n, _ccl: null };
		rt.registerNativeClass("java/lang/Thread", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/Runnable"],
			methods: {
				"<init>()V": function () { this._name = "Thread-0"; this._id = 2n; this._target = null; },
				"<init>(Ljava/lang/String;)V": function (n) { this._name = strOf(n); this._id = 2n; this._target = null; },
				"<init>(Ljava/lang/Runnable;)V": function (r) { this._name = "Thread-0"; this._id = 2n; this._target = r; },
				"<init>(Ljava/lang/Runnable;Ljava/lang/String;)V": function (r, n) { this._name = strOf(n); this._id = 2n; this._target = r; },
				"currentThread()Ljava/lang/Thread;": function () { return mainThreadObj; },
				"getName()Ljava/lang/String;": function () { return this._name || "Render thread"; },
				"setName(Ljava/lang/String;)V": function (n) { this._name = strOf(n); },
				"getId()J": function () { return this._id || 1n; },
				"threadId()J": function () { return this._id || 1n; },
				"isAlive()Z": function () { return 1; },
				"isInterrupted()Z": function () { return 0; },
				"interrupted()Z": function () { return 0; },
				"setDaemon(Z)V": function () {},
				"setPriority(I)V": function () {},
				"getContextClassLoader()Ljava/lang/ClassLoader;": function () { return this._ccl || rt._getSystemClassLoader(); },
				"setContextClassLoader(Ljava/lang/ClassLoader;)V": function (cl) { this._ccl = cl; },
				"getStackTrace()[Ljava/lang/StackTraceElement;": function () { return rt._newObjectArray("java/lang/StackTraceElement", 0); },
				"start()V": function () {
					if (this._target) rt.invokeInterface(this._target, "java/lang/Runnable", "run", "()V", EMPTY_ARGS);
				},
				"run()V": function () {
					if (this._target) rt.invokeInterface(this._target, "java/lang/Runnable", "run", "()V", EMPTY_ARGS);
				},
				"sleep(J)V": function () {},
				"yield()V": function () {}
			}
		});
		function runWithScopedBindings(bindings, fn) {
			const prev = new Array(bindings.length);
			for (let i = 0; i < bindings.length; i++) {
				const k = bindings[i][0];
				prev[i] = [k, k._bound, k._value];
				k._bound = true;
				k._value = bindings[i][1];
			}
			try {
				return fn();
			} finally {
				for (let i = prev.length - 1; i >= 0; i--) {
					prev[i][0]._bound = prev[i][1];
					prev[i][0]._value = prev[i][2];
				}
			}
		}
		rt.registerNativeClass("java/lang/ScopedValue$Carrier", {
			superName: "java/lang/Object",
			methods: {
				"where(Ljava/lang/ScopedValue;Ljava/lang/Object;)Ljava/lang/ScopedValue$Carrier;": function (k, v) {
					const next = (this._bindings || []).slice();
					next.push([k, v]);
					return { __cls: "java/lang/ScopedValue$Carrier", _bindings: next };
				},
				"run(Ljava/lang/Runnable;)V": function (op) {
					runWithScopedBindings(this._bindings || [], function () {
						rt.invokeInterface(op, "java/lang/Runnable", "run", "()V", EMPTY_ARGS);
					});
				},
				"get(Ljava/util/function/Supplier;)Ljava/lang/Object;": function (op) {
					return runWithScopedBindings(this._bindings || [], function () {
						return rt.invokeInterface(op, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", EMPTY_ARGS);
					});
				},
				"call(Ljava/lang/ScopedValue$CallableOp;)Ljava/lang/Object;": function (op) {
					return runWithScopedBindings(this._bindings || [], function () {
						return rt.invokeInterface(op, "java/lang/ScopedValue$CallableOp", "call", "()Ljava/lang/Object;", EMPTY_ARGS);
					});
				}
			}
		});
		rt.registerNativeClass("java/lang/ScopedValue", {
			superName: "java/lang/Object",
			methods: {
				"newInstance()Ljava/lang/ScopedValue;": function () { return { __cls: "java/lang/ScopedValue", _bound: false, _value: null }; },
				"where(Ljava/lang/ScopedValue;Ljava/lang/Object;)Ljava/lang/ScopedValue$Carrier;": function (k, v) {
					return { __cls: "java/lang/ScopedValue$Carrier", _bindings: [[k, v]] };
				},
				"isBound()Z": function () { return this._bound ? 1 : 0; },
				"get()Ljava/lang/Object;": function () {
					if (!this._bound) throw rt.makeException("java/util/NoSuchElementException", "ScopedValue not bound");
					return this._value;
				},
				"orElse(Ljava/lang/Object;)Ljava/lang/Object;": function (other) { return this._bound ? this._value : other; },
				"orElseThrow(Ljava/util/function/Supplier;)Ljava/lang/Object;": function (sup) {
					if (this._bound) return this._value;
					const ex = sup ? rt.invokeInterface(sup, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", EMPTY_ARGS) : null;
					throw ex || rt.makeException("java/util/NoSuchElementException", "ScopedValue not bound");
				}
			}
		});

		// java/lang/ThreadGroup, java/lang/Runtime, locks, ForkJoinPool
		rt.registerNativeClass("java/lang/ThreadGroup", {
			superName: "java/lang/Object",
			methods: {
				"<init>(Ljava/lang/String;)V": function (n) { this._name = strOf(n); },
				"<init>(Ljava/lang/ThreadGroup;Ljava/lang/String;)V": function (p, n) { this._parent = p; this._name = strOf(n); },
				"getName()Ljava/lang/String;": function () { return this._name || "main"; },
				"getParent()Ljava/lang/ThreadGroup;": function () { return this._parent || null; }
			}
		});
		const runtimeSingleton = { __cls: "java/lang/Runtime" };
		rt.registerNativeClass("java/lang/Runtime", {
			superName: "java/lang/Object",
			methods: {
				"getRuntime()Ljava/lang/Runtime;": function () { return runtimeSingleton; },
				"availableProcessors()I": function () { return (typeof navigator !== "undefined" && navigator.hardwareConcurrency) ? (navigator.hardwareConcurrency | 0) : 4; },
				"freeMemory()J": function () { return 268435456n; },
				"totalMemory()J": function () { return 536870912n; },
				"maxMemory()J": function () { return 1073741824n; },
				"addShutdownHook(Ljava/lang/Thread;)V": function () {},
				"removeShutdownHook(Ljava/lang/Thread;)Z": function () { return 1; },
				"gc()V": function () {}
			}
		});
		const lockMethods = {
			"<init>()V": function () {},
			"<init>(Z)V": function () {},
			"lock()V": function () {},
			"lockInterruptibly()V": function () {},
			"tryLock()Z": function () { return 1; },
			"tryLock(JLjava/util/concurrent/TimeUnit;)Z": function () { return 1; },
			"unlock()V": function () {}
		};
		rt.registerNativeClass("java/util/concurrent/locks/Lock", { superName: "java/lang/Object", isInterface: true, methods: lockMethods });
		rt.registerNativeClass("java/util/concurrent/locks/ReentrantLock", { superName: "java/lang/Object", interfaces: ["java/util/concurrent/locks/Lock"], methods: lockMethods });
		rt.registerNativeClass("java/util/concurrent/locks/ReadWriteLock", { superName: "java/lang/Object", isInterface: true, methods: {} });
		const rwLockMethods = {
			"<init>()V": function () {
				this._read = { __cls: "java/util/concurrent/locks/ReentrantLock" };
				this._write = { __cls: "java/util/concurrent/locks/ReentrantLock" };
			},
			"<init>(Z)V": function () {
				this._read = { __cls: "java/util/concurrent/locks/ReentrantLock" };
				this._write = { __cls: "java/util/concurrent/locks/ReentrantLock" };
			},
			"readLock()Ljava/util/concurrent/locks/Lock;": function () { return this._read || (this._read = { __cls: "java/util/concurrent/locks/ReentrantLock" }); },
			"writeLock()Ljava/util/concurrent/locks/Lock;": function () { return this._write || (this._write = { __cls: "java/util/concurrent/locks/ReentrantLock" }); },
			"readLock()Ljava/util/concurrent/locks/ReentrantReadWriteLock$ReadLock;": function () { return this._read || (this._read = { __cls: "java/util/concurrent/locks/ReentrantLock" }); },
			"writeLock()Ljava/util/concurrent/locks/ReentrantReadWriteLock$WriteLock;": function () { return this._write || (this._write = { __cls: "java/util/concurrent/locks/ReentrantLock" }); }
		};
		rt.registerNativeClass("java/util/concurrent/locks/ReentrantReadWriteLock", {
			superName: "java/lang/Object",
			interfaces: ["java/util/concurrent/locks/ReadWriteLock"],
			methods: rwLockMethods
		});
		rt.registerNativeClass("java/util/concurrent/Executor", { superName: "java/lang/Object", isInterface: true, methods: {} });
		rt.registerNativeClass("java/util/concurrent/ExecutorService", { superName: "java/lang/Object", isInterface: true, interfaces: ["java/util/concurrent/Executor"], methods: {} });
		const commonFjp = { __cls: "java/util/concurrent/ForkJoinPool" };
		rt.registerNativeClass("java/util/concurrent/ForkJoinPool", {
			superName: "java/lang/Object",
			interfaces: ["java/util/concurrent/ExecutorService", "java/util/concurrent/Executor"],
			methods: {
				"<init>()V": function () {},
				"<init>(I)V": function () {},
				"<init>(ILjava/util/concurrent/ForkJoinPool$ForkJoinWorkerThreadFactory;Ljava/lang/Thread$UncaughtExceptionHandler;Z)V": function () {},
				"commonPool()Ljava/util/concurrent/ForkJoinPool;": function () { return commonFjp; },
				"execute(Ljava/lang/Runnable;)V": function (r) { if (r) rt.invokeInterface(r, "java/lang/Runnable", "run", "()V", EMPTY_ARGS); },
				"shutdown()V": function () {},
				"isShutdown()Z": function () { return 0; },
				"isTerminated()Z": function () { return 0; },
				"getParallelism()I": function () { return 1; }
			}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/longs/LongOpenHashSet", {
			superName: "java/lang/Object",
			methods: {
				"<init>()V": function () { this._set = new Set(); },
				"<init>(I)V": function () { this._set = new Set(); },
				"add(J)Z": function (v) {
					if (!this._set) this._set = new Set();
					const k = BigInt.asIntN(64, v);
					if (this._set.has(k)) return 0;
					this._set.add(k);
					return 1;
				},
				"contains(J)Z": function (v) { return (this._set && this._set.has(BigInt.asIntN(64, v))) ? 1 : 0; },
				"remove(J)Z": function (v) { return (this._set && this._set.delete(BigInt.asIntN(64, v))) ? 1 : 0; },
				"size()I": function () { return this._set ? (this._set.size | 0) : 0; },
				"isEmpty()Z": function () { return (!this._set || this._set.size === 0) ? 1 : 0; },
				"clear()V": function () { if (this._set) this._set.clear(); }
			}
		});

		// java/time/LocalDateTime & java/time/format/DateTimeFormatter
		rt.registerNativeClass("java/time/temporal/TemporalAccessor", { superName: "java/lang/Object", isInterface: true, methods: {} });
		rt.registerNativeClass("java/time/LocalDateTime", {
			superName: "java/lang/Object",
			interfaces: ["java/time/temporal/TemporalAccessor", "java/lang/Comparable", "java/io/Serializable"],
			methods: {
				"now()Ljava/time/LocalDateTime;": function () { return { __cls: "java/time/LocalDateTime", _date: new Date() }; },
				"getYear()I": function () { return (this._date || new Date()).getFullYear() | 0; },
				"getMonthValue()I": function () { return ((this._date || new Date()).getMonth() + 1) | 0; },
				"getDayOfMonth()I": function () { return (this._date || new Date()).getDate() | 0; },
				"getHour()I": function () { return (this._date || new Date()).getHours() | 0; },
				"getMinute()I": function () { return (this._date || new Date()).getMinutes() | 0; },
				"getSecond()I": function () { return (this._date || new Date()).getSeconds() | 0; },
				"format(Ljava/time/format/DateTimeFormatter;)Ljava/lang/String;": function (fmt) {
					return fmt ? rt.invokeVirtual(fmt, "format", "(Ljava/time/temporal/TemporalAccessor;)Ljava/lang/String;", [this]) : (this._date || new Date()).toISOString();
				},
				"toString()Ljava/lang/String;": function () { return (this._date || new Date()).toISOString().replace("Z", ""); }
			}
		});
		function makeDateTimeFormatter(pattern) {
			return { __cls: "java/time/format/DateTimeFormatter", _pattern: pattern || "yyyy-MM-dd HH:mm:ss" };
		}
		rt.registerNativeClass("java/time/format/DateTimeFormatter", {
			superName: "java/lang/Object",
			staticFields: {
				ISO_LOCAL_DATE_TIME: makeDateTimeFormatter("yyyy-MM-dd'T'HH:mm:ss"),
				ISO_LOCAL_DATE: makeDateTimeFormatter("yyyy-MM-dd"),
				ISO_LOCAL_TIME: makeDateTimeFormatter("HH:mm:ss")
			},
			methods: {
				"ofPattern(Ljava/lang/String;)Ljava/time/format/DateTimeFormatter;": function (pat) { return makeDateTimeFormatter(strOf(pat)); },
				"ofPattern(Ljava/lang/String;Ljava/util/Locale;)Ljava/time/format/DateTimeFormatter;": function (pat) { return makeDateTimeFormatter(strOf(pat)); },
				"format(Ljava/time/temporal/TemporalAccessor;)Ljava/lang/String;": function (ta) {
					const d = (ta && ta._date) ? ta._date : new Date();
					const pad = function (n, w) { return String(n).padStart(w || 2, "0"); };
					return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " "
						+ pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
				}
			}
		});

		// Guava Suppliers, ImmutableList, ImmutableSet, ImmutableMap
		rt.registerNativeClass("com/google/common/base/Supplier", {
			superName: "java/lang/Object",
			isInterface: true,
			interfaces: ["java/util/function/Supplier"],
			methods: {}
		});
		rt.registerNativeClass("com/google/common/base/Suppliers", {
			superName: "java/lang/Object",
			methods: {
				"memoize(Lcom/google/common/base/Supplier;)Lcom/google/common/base/Supplier;": function (delegate) {
					let initialized = false;
					let cached = null;
					const fn = function () {
						if (!initialized) {
							cached = rt.invokeInterface(delegate, "com/google/common/base/Supplier", "get", "()Ljava/lang/Object;", EMPTY_ARGS);
							initialized = true;
						}
						return cached;
					};
					return {
						__cls: "com/google/common/base/Supplier",
						__interfaces: ["com/google/common/base/Supplier", "java/util/function/Supplier"],
						__samMethodMap: { "get()Ljava/lang/Object;": fn, "get": fn }
					};
				},
				"ofInstance(Ljava/lang/Object;)Lcom/google/common/base/Supplier;": function (inst) {
					const fn = function () { return inst; };
					return {
						__cls: "com/google/common/base/Supplier",
						__interfaces: ["com/google/common/base/Supplier", "java/util/function/Supplier"],
						__samMethodMap: { "get()Ljava/lang/Object;": fn, "get": fn }
					};
				},
				"synchronizedSupplier(Lcom/google/common/base/Supplier;)Lcom/google/common/base/Supplier;": function (s) { return s; }
			}
		});
		function makeImmList(items) {
			const list = rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
			list.__cls = "com/google/common/collect/ImmutableList";
			for (let i = 0; i < items.length; i++) {
				rt.invokeVirtual(list, "add", "(Ljava/lang/Object;)Z", [items[i]]);
			}
			return list;
		}
		rt.registerNativeClass("com/google/common/collect/ImmutableList$Builder", {
			superName: "java/lang/Object",
			ctor: function () { this._arr = []; },
			methods: {
				"<init>()V": function () { this._arr = []; },
				"add(Ljava/lang/Object;)Lcom/google/common/collect/ImmutableList$Builder;": function (e) { if (!this._arr) this._arr = []; this._arr.push(e); return this; },
				"add([Ljava/lang/Object;)Lcom/google/common/collect/ImmutableList$Builder;": function (arr) { if (!this._arr) this._arr = []; if (arr) for (let i = 0; i < arr.length; i++) this._arr.push(arr[i]); return this; },
				"addAll(Ljava/lang/Iterable;)Lcom/google/common/collect/ImmutableList$Builder;": function (itb) {
					if (!this._arr) this._arr = [];
					if (itb) {
						const it = rt.invokeInterface(itb, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
						while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
							this._arr.push(rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS));
						}
					}
					return this;
				},
				"addAll(Ljava/util/Iterator;)Lcom/google/common/collect/ImmutableList$Builder;": function (it) {
					if (!this._arr) this._arr = [];
					if (it) {
						while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
							this._arr.push(rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS));
						}
					}
					return this;
				},
				"build()Lcom/google/common/collect/ImmutableList;": function () { return makeImmList(this._arr || []); }
			}
		});
		rt.registerNativeClass("com/google/common/collect/ImmutableList", {
			superName: "java/util/ArrayList",
			interfaces: ["java/util/List", "java/util/Collection", "java/lang/Iterable"],
			methods: {
				"of": function () {
					if (arguments.length === 1 && Array.isArray(arguments[0])) return makeImmList(arguments[0]);
					return makeImmList(Array.prototype.slice.call(arguments));
				},
				"copyOf(Ljava/util/Collection;)Lcom/google/common/collect/ImmutableList;": function (col) {
					const out = rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
					out.__cls = "com/google/common/collect/ImmutableList";
					if (col) rt.invokeVirtual(out, "addAll", "(Ljava/util/Collection;)Z", [col]);
					return out;
				},
				"copyOf(Ljava/lang/Iterable;)Lcom/google/common/collect/ImmutableList;": function (itb) {
					const items = [];
					if (itb) {
						const it = rt.invokeInterface(itb, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
						while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
							items.push(rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS));
						}
					}
					return makeImmList(items);
				},
				"copyOf([Ljava/lang/Object;)Lcom/google/common/collect/ImmutableList;": function (arr) {
					return makeImmList(arr ? Array.from(arr) : []);
				},
				"builder()Lcom/google/common/collect/ImmutableList$Builder;": function () {
					return { __cls: "com/google/common/collect/ImmutableList$Builder", _buf: [] };
				},
				"toImmutableList()Ljava/util/stream/Collector;": function () {
					return { __cls: "java/util/stream/Collector", _collect: function (a) { return makeImmList(a); } };
				}
			}
		});
		rt.registerNativeClass("com/google/common/collect/ImmutableSet", {
			superName: "java/util/LinkedHashSet",
			interfaces: ["java/util/Set", "java/util/Collection", "java/lang/Iterable"],
			methods: {
				"of": function () {
					const s = rt.newInstance("java/util/LinkedHashSet", EMPTY_ARGS);
					s.__cls = "com/google/common/collect/ImmutableSet";
					const items = (arguments.length === 1 && Array.isArray(arguments[0])) ? arguments[0] : Array.prototype.slice.call(arguments);
					for (let i = 0; i < items.length; i++) rt.invokeVirtual(s, "add", "(Ljava/lang/Object;)Z", [items[i]]);
					return s;
				},
				"copyOf": function (col) {
					const s = rt.newInstance("java/util/LinkedHashSet", EMPTY_ARGS);
					s.__cls = "com/google/common/collect/ImmutableSet";
					if (Array.isArray(col)) {
						for (let i = 0; i < col.length; i++) rt.invokeVirtual(s, "add", "(Ljava/lang/Object;)Z", [col[i]]);
					} else if (col) {
						const it = rt.invokeInterface(col, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
						while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
							rt.invokeVirtual(s, "add", "(Ljava/lang/Object;)Z", [rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS)]);
						}
					}
					return s;
				}
			}
		});
		rt.registerNativeClass("com/google/common/collect/ImmutableMap", {
			superName: "java/util/LinkedHashMap",
			interfaces: ["java/util/Map"],
			methods: {
				"of": function () {
					const m = rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
					m.__cls = "com/google/common/collect/ImmutableMap";
					for (let i = 0; i + 1 < arguments.length; i += 2) {
						rt.invokeVirtual(m, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [arguments[i], arguments[i + 1]]);
					}
					return m;
				}
			}
		});

		// Apache Commons Lang3 Mutable* & Pair
		rt.registerNativeClass("org/apache/commons/lang3/mutable/MutableLong", {
			superName: "java/lang/Number",
			interfaces: ["java/lang/Comparable"],
			methods: {
				"<init>()V": function () { this.value = 0n; },
				"<init>(J)V": function (v) { this.value = BigInt.asIntN(64, v); },
				"<init>(Ljava/lang/Number;)V": function (n) { this.value = n ? rt.invokeVirtual(n, "longValue", "()J", EMPTY_ARGS) : 0n; },
				"getValue()Ljava/lang/Long;": function () { return { __cls: "java/lang/Long", value: this.value || 0n }; },
				"getValue()Ljava/lang/Object;": function () { return { __cls: "java/lang/Long", value: this.value || 0n }; },
				"setValue(J)V": function (v) { this.value = BigInt.asIntN(64, v); },
				"setValue(Ljava/lang/Number;)V": function (n) { this.value = n ? rt.invokeVirtual(n, "longValue", "()J", EMPTY_ARGS) : 0n; },
				"setValue(Ljava/lang/Object;)V": function (n) { this.value = n ? rt.invokeVirtual(n, "longValue", "()J", EMPTY_ARGS) : 0n; },
				"longValue()J": function () { return this.value || 0n; },
				"intValue()I": function () { return Number(BigInt.asIntN(32, this.value || 0n)); },
				"increment()V": function () { this.value = BigInt.asIntN(64, (this.value || 0n) + 1n); },
				"decrement()V": function () { this.value = BigInt.asIntN(64, (this.value || 0n) - 1n); },
				"add(J)V": function (v) { this.value = BigInt.asIntN(64, (this.value || 0n) + BigInt.asIntN(64, v)); }
			}
		});
		rt.registerNativeClass("org/apache/commons/lang3/mutable/MutableInt", {
			superName: "java/lang/Number",
			interfaces: ["java/lang/Comparable"],
			methods: {
				"<init>()V": function () { this.value = 0; },
				"<init>(I)V": function (v) { this.value = v | 0; },
				"getValue()Ljava/lang/Integer;": function () { return COMPILED_HELPERS.boxInt(this.value | 0); },
				"getValue()Ljava/lang/Object;": function () { return COMPILED_HELPERS.boxInt(this.value | 0); },
				"setValue(I)V": function (v) { this.value = v | 0; },
				"intValue()I": function () { return this.value | 0; },
				"increment()V": function () { this.value = ((this.value | 0) + 1) | 0; },
				"decrement()V": function () { this.value = ((this.value | 0) - 1) | 0; }
			}
		});
		rt.registerNativeClass("org/apache/commons/lang3/mutable/MutableBoolean", {
			superName: "java/lang/Object",
			methods: {
				"<init>()V": function () { this.value = 0; },
				"<init>(Z)V": function (v) { this.value = v ? 1 : 0; },
				"booleanValue()Z": function () { return this.value ? 1 : 0; },
				"isTrue()Z": function () { return this.value ? 1 : 0; },
				"isFalse()Z": function () { return this.value ? 0 : 1; },
				"setTrue()V": function () { this.value = 1; },
				"setFalse()V": function () { this.value = 0; },
				"setValue(Z)V": function (v) { this.value = v ? 1 : 0; }
			}
		});
		rt.registerNativeClass("org/apache/commons/lang3/mutable/MutableObject", {
			superName: "java/lang/Object",
			methods: {
				"<init>()V": function () { this.value = null; },
				"<init>(Ljava/lang/Object;)V": function (v) { this.value = v; },
				"getValue()Ljava/lang/Object;": function () { return this.value; },
				"setValue(Ljava/lang/Object;)V": function (v) { this.value = v; }
			}
		});
		rt.registerNativeClass("org/apache/commons/lang3/tuple/Pair", {
			superName: "java/lang/Object",
			interfaces: ["java/util/Map$Entry", "java/lang/Comparable", "java/io/Serializable"],
			methods: {
				"of(Ljava/lang/Object;Ljava/lang/Object;)Lorg/apache/commons/lang3/tuple/Pair;": function (l, r) {
					return { __cls: "org/apache/commons/lang3/tuple/Pair", _left: l, _right: r };
				},
				"getLeft()Ljava/lang/Object;": function () { return this._left; },
				"getRight()Ljava/lang/Object;": function () { return this._right; },
				"getKey()Ljava/lang/Object;": function () { return this._left; },
				"getValue()Ljava/lang/Object;": function () { return this._right; },
				"equals(Ljava/lang/Object;)Z": function (o) {
					return (o && o.__cls === "org/apache/commons/lang3/tuple/Pair"
						&& rt.invokeStatic("java/util/Objects", "equals", "(Ljava/lang/Object;Ljava/lang/Object;)Z", [this._left, o._left])
						&& rt.invokeStatic("java/util/Objects", "equals", "(Ljava/lang/Object;Ljava/lang/Object;)Z", [this._right, o._right])) ? 1 : 0;
				},
				"hashCode()I": function () {
					return (rt.invokeStatic("java/util/Objects", "hashCode", "(Ljava/lang/Object;)I", [this._left])
						^ rt.invokeStatic("java/util/Objects", "hashCode", "(Ljava/lang/Object;)I", [this._right])) | 0;
				}
			}
		});

		// Log4j Level & Mojang LogUtils
		rt.registerNativeClass("com/mojang/logging/LogUtils", {
			superName: "java/lang/Object",
			methods: {
				"getLogger()Lorg/slf4j/Logger;": function () {
					if (rt.nativeClasses.has("org/slf4j/LoggerFactory")) {
						return rt.invokeStatic("org/slf4j/LoggerFactory", "getLogger", "(Ljava/lang/String;)Lorg/slf4j/Logger;", ["Minecraft"]);
					}
					return { __cls: "org/slf4j/Logger", _logName: "Minecraft" };
				},
				"getClassLogger()Lorg/slf4j/Logger;": function () {
					return rt.invokeStatic("com/mojang/logging/LogUtils", "getLogger", "()Lorg/slf4j/Logger;", EMPTY_ARGS);
				}
			}
		});

		// Extra JDK collections: IdentityHashMap (true === reference identity), WeakHashMap, CopyOnWriteArrayList, CopyOnWriteArraySet
		function idMapEnsure(m) {
			if (!m._idMap) {
				m._idMap = new Map();
				if (m._entries && m._entries.length > 0) {
					for (let i = 0; i < m._entries.length; i++) m._idMap.set(m._entries[i][0], m._entries[i]);
				}
			}
			if (!m._entries) m._entries = [];
		}
		if (!rt.nativeClasses.has("java/util/IdentityHashMap")) {
			rt.registerNativeClass("java/util/IdentityHashMap", {
				superName: "java/util/HashMap",
				interfaces: ["java/util/Map"],
				ctor: function () { this._entries = []; this._idMap = new Map(); },
				methods: {
					"<init>()V": function () { this._entries = []; this._idMap = new Map(); },
					"<init>(I)V": function () { this._entries = []; this._idMap = new Map(); },
					"<init>(Ljava/util/Map;)V": function (m) {
						this._entries = []; this._idMap = new Map();
						if (m) rt.invokeVirtual(this, "putAll", "(Ljava/util/Map;)V", [m]);
					},
					"put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (k, v) {
						idMapEnsure(this);
						const existing = this._idMap.get(k);
						if (existing) { const old = existing[1]; existing[1] = v; return old; }
						const e = [k, v];
						this._idMap.set(k, e);
						this._entries.push(e);
						return null;
					},
					"get(Ljava/lang/Object;)Ljava/lang/Object;": function (k) {
						idMapEnsure(this);
						const e = this._idMap.get(k);
						return e ? e[1] : null;
					},
					"getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (k, def) {
						idMapEnsure(this);
						const e = this._idMap.get(k);
						return e ? e[1] : def;
					},
					"containsKey(Ljava/lang/Object;)Z": function (k) {
						idMapEnsure(this);
						return this._idMap.has(k) ? 1 : 0;
					},
					"remove(Ljava/lang/Object;)Ljava/lang/Object;": function (k) {
						idMapEnsure(this);
						const e = this._idMap.get(k);
						if (!e) return null;
						this._idMap.delete(k);
						const idx = this._entries.indexOf(e);
						if (idx >= 0) this._entries.splice(idx, 1);
						return e[1];
					},
					"clear()V": function () { this._entries = []; this._idMap = new Map(); },
					"size()I": function () { idMapEnsure(this); return this._idMap.size | 0; },
					"isEmpty()Z": function () { idMapEnsure(this); return this._idMap.size === 0 ? 1 : 0; }
				}
			});
		}
		if (!rt.nativeClasses.has("java/util/WeakHashMap")) {
			rt.registerNativeClass("java/util/WeakHashMap", {
				superName: "java/util/HashMap",
				interfaces: ["java/util/Map"],
				methods: {
					"<init>()V": function () { this._entries = []; this._idxCount = -1; },
					"<init>(I)V": function () { this._entries = []; this._idxCount = -1; },
					"<init>(IF)V": function () { this._entries = []; this._idxCount = -1; }
				}
			});
		}
		rt.registerNativeClass("java/util/concurrent/CopyOnWriteArrayList", {
			superName: "java/util/ArrayList",
			interfaces: ["java/util/List", "java/util/Collection", "java/lang/Iterable"],
			methods: {
				"<init>()V": function () { const a = []; this._items = a; this._arr = a; },
				"<init>(Ljava/util/Collection;)V": function (c) {
					const a = []; this._items = a; this._arr = a;
					if (c) rt.invokeVirtual(this, "addAll", "(Ljava/util/Collection;)Z", [c]);
				},
				"<init>([Ljava/lang/Object;)V": function (arr) {
					const a = []; this._items = a; this._arr = a;
					if (arr) for (let i = 0; i < arr.length; i++) rt.invokeVirtual(this, "add", "(Ljava/lang/Object;)Z", [arr[i]]);
				}
			}
		});
		rt.registerNativeClass("java/util/concurrent/CopyOnWriteArraySet", {
			superName: "java/util/LinkedHashSet",
			interfaces: ["java/util/Set", "java/util/Collection", "java/lang/Iterable"],
			methods: {
				"<init>()V": function () { const a = []; this._items = a; this._arr = a; this._idxCount = -1; }
			}
		});

		// Guava Maps, Lists, Sets, BiMap, HashBiMap, Forwarding*, Multimaps, HashBasedTable, Stopwatch
		rt.registerNativeClass("com/google/common/collect/Maps", {
			superName: "java/lang/Object",
			methods: {
				"newHashMap()Ljava/util/HashMap;": function () { return rt.newInstance("java/util/HashMap", EMPTY_ARGS); },
				"newHashMap(Ljava/util/Map;)Ljava/util/HashMap;": function (m) {
					const out = rt.newInstance("java/util/HashMap", EMPTY_ARGS);
					if (m) rt.invokeVirtual(out, "putAll", "(Ljava/util/Map;)V", [m]);
					return out;
				},
				"newHashMapWithExpectedSize(I)Ljava/util/HashMap;": function () { return rt.newInstance("java/util/HashMap", EMPTY_ARGS); },
				"newLinkedHashMap()Ljava/util/LinkedHashMap;": function () { return rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS); },
				"newLinkedHashMap(Ljava/util/Map;)Ljava/util/LinkedHashMap;": function (m) {
					const out = rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
					if (m) rt.invokeVirtual(out, "putAll", "(Ljava/util/Map;)V", [m]);
					return out;
				},
				"newLinkedHashMapWithExpectedSize(I)Ljava/util/LinkedHashMap;": function () { return rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS); },
				"newConcurrentMap()Ljava/util/concurrent/ConcurrentMap;": function () { return rt.newInstance("java/util/concurrent/ConcurrentHashMap", EMPTY_ARGS); },
				"newIdentityHashMap()Ljava/util/IdentityHashMap;": function () { return rt.newInstance("java/util/IdentityHashMap", EMPTY_ARGS); },
				"newTreeMap()Ljava/util/TreeMap;": function () { return rt.newInstance("java/util/TreeMap", EMPTY_ARGS); },
				"newEnumMap(Ljava/lang/Class;)Ljava/util/EnumMap;": function () { return rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS); },
				"immutableEntry(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map$Entry;": function (k, v) {
					return { __cls: "java/util/Map$Entry", _key: k, _val: v, key: k, value: v };
				}
			}
		});
		rt.registerNativeClass("com/google/common/collect/Lists", {
			superName: "java/lang/Object",
			methods: {
				"newArrayList()Ljava/util/ArrayList;": function () { return rt.newInstance("java/util/ArrayList", EMPTY_ARGS); },
				"newArrayList([Ljava/lang/Object;)Ljava/util/ArrayList;": function (arr) {
					const out = rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
					if (arr) for (let i = 0; i < arr.length; i++) rt.invokeVirtual(out, "add", "(Ljava/lang/Object;)Z", [arr[i]]);
					return out;
				},
				"newArrayList(Ljava/lang/Iterable;)Ljava/util/ArrayList;": function (itb) {
					const out = rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
					if (itb) {
						const it = rt.invokeInterface(itb, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
						while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
							rt.invokeVirtual(out, "add", "(Ljava/lang/Object;)Z", [rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS)]);
						}
					}
					return out;
				},
				"newArrayListWithCapacity(I)Ljava/util/ArrayList;": function () { return rt.newInstance("java/util/ArrayList", EMPTY_ARGS); },
				"newArrayListWithExpectedSize(I)Ljava/util/ArrayList;": function () { return rt.newInstance("java/util/ArrayList", EMPTY_ARGS); },
				"newLinkedList()Ljava/util/LinkedList;": function () { return rt.newInstance("java/util/LinkedList", EMPTY_ARGS); },
				"newCopyOnWriteArrayList()Ljava/util/concurrent/CopyOnWriteArrayList;": function () { return rt.newInstance("java/util/concurrent/CopyOnWriteArrayList", EMPTY_ARGS); },
				"reverse(Ljava/util/List;)Ljava/util/List;": function (list) {
					const out = rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
					if (list) {
						const sz = rt.invokeInterface(list, "java/util/List", "size", "()I", EMPTY_ARGS) | 0;
						for (let i = sz - 1; i >= 0; i--) {
							rt.invokeVirtual(out, "add", "(Ljava/lang/Object;)Z", [rt.invokeInterface(list, "java/util/List", "get", "(I)Ljava/lang/Object;", [i])]);
						}
					}
					return out;
				}
			}
		});
		rt.registerNativeClass("com/google/common/collect/Sets", {
			superName: "java/lang/Object",
			methods: {
				"newHashSet()Ljava/util/HashSet;": function () { return rt.newInstance("java/util/HashSet", EMPTY_ARGS); },
				"newHashSet([Ljava/lang/Object;)Ljava/util/HashSet;": function (arr) {
					const out = rt.newInstance("java/util/HashSet", EMPTY_ARGS);
					if (arr) for (let i = 0; i < arr.length; i++) rt.invokeVirtual(out, "add", "(Ljava/lang/Object;)Z", [arr[i]]);
					return out;
				},
				"newLinkedHashSet()Ljava/util/LinkedHashSet;": function () { return rt.newInstance("java/util/LinkedHashSet", EMPTY_ARGS); },
				"newIdentityHashSet()Ljava/util/Set;": function () { return rt.newInstance("java/util/LinkedHashSet", EMPTY_ARGS); },
				"newConcurrentHashSet()Ljava/util/Set;": function () { return rt.newInstance("java/util/LinkedHashSet", EMPTY_ARGS); }
			}
		});
		rt.registerNativeClass("com/google/common/collect/BiMap", {
			superName: "java/lang/Object",
			isInterface: true,
			interfaces: ["java/util/Map"],
			methods: {}
		});
		rt.registerNativeClass("com/google/common/collect/HashBiMap", {
			superName: "java/util/LinkedHashMap",
			interfaces: ["com/google/common/collect/BiMap", "java/util/Map"],
			methods: {
				"create()Lcom/google/common/collect/HashBiMap;": function () {
					const m = rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
					m.__cls = "com/google/common/collect/HashBiMap";
					return m;
				},
				"create(I)Lcom/google/common/collect/HashBiMap;": function () {
					const m = rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
					m.__cls = "com/google/common/collect/HashBiMap";
					return m;
				},
				"forcePut(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (k, v) {
					return rt.invokeVirtual(this, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, v]);
				},
				"inverse()Lcom/google/common/collect/BiMap;": function () {
					const inv = rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
					inv.__cls = "com/google/common/collect/HashBiMap";
					const entries = this._entries || [];
					for (let i = 0; i < entries.length; i++) {
						rt.invokeVirtual(inv, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [entries[i][1], entries[i][0]]);
					}
					return inv;
				}
			}
		});
		rt.registerNativeClass("com/google/common/collect/ForwardingObject", {
			superName: "java/lang/Object",
			methods: { "<init>()V": function () {} }
		});
		rt.registerNativeClass("com/google/common/collect/ForwardingCollection", {
			superName: "com/google/common/collect/ForwardingObject",
			interfaces: ["java/util/Collection", "java/lang/Iterable"],
			methods: {
				"<init>()V": function () {},
				"size()I": function () { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/lang/Object;", EMPTY_ARGS), "java/util/Collection", "size", "()I", EMPTY_ARGS); },
				"isEmpty()Z": function () { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/lang/Object;", EMPTY_ARGS), "java/util/Collection", "isEmpty", "()Z", EMPTY_ARGS); },
				"add(Ljava/lang/Object;)Z": function (e) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/lang/Object;", EMPTY_ARGS), "java/util/Collection", "add", "(Ljava/lang/Object;)Z", [e]); },
				"addAll(Ljava/util/Collection;)Z": function (c) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/lang/Object;", EMPTY_ARGS), "java/util/Collection", "addAll", "(Ljava/util/Collection;)Z", [c]); },
				"contains(Ljava/lang/Object;)Z": function (e) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/lang/Object;", EMPTY_ARGS), "java/util/Collection", "contains", "(Ljava/lang/Object;)Z", [e]); },
				"remove(Ljava/lang/Object;)Z": function (e) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/lang/Object;", EMPTY_ARGS), "java/util/Collection", "remove", "(Ljava/lang/Object;)Z", [e]); },
				"clear()V": function () { rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/lang/Object;", EMPTY_ARGS), "java/util/Collection", "clear", "()V", EMPTY_ARGS); },
				"iterator()Ljava/util/Iterator;": function () { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/lang/Object;", EMPTY_ARGS), "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS); }
			}
		});
		rt.registerNativeClass("com/google/common/collect/ForwardingList", {
			superName: "com/google/common/collect/ForwardingCollection",
			interfaces: ["java/util/List", "java/util/Collection", "java/lang/Iterable"],
			methods: {
				"<init>()V": function () {},
				"get(I)Ljava/lang/Object;": function (i) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/List;", EMPTY_ARGS), "java/util/List", "get", "(I)Ljava/lang/Object;", [i]); },
				"set(ILjava/lang/Object;)Ljava/lang/Object;": function (i, v) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/List;", EMPTY_ARGS), "java/util/List", "set", "(ILjava/lang/Object;)Ljava/lang/Object;", [i, v]); },
				"add(ILjava/lang/Object;)V": function (i, v) { rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/List;", EMPTY_ARGS), "java/util/List", "add", "(ILjava/lang/Object;)V", [i, v]); },
				"remove(I)Ljava/lang/Object;": function (i) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/List;", EMPTY_ARGS), "java/util/List", "remove", "(I)Ljava/lang/Object;", [i]); },
				"indexOf(Ljava/lang/Object;)I": function (o) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/List;", EMPTY_ARGS), "java/util/List", "indexOf", "(Ljava/lang/Object;)I", [o]); }
			}
		});
		rt.registerNativeClass("com/google/common/collect/ForwardingMap", {
			superName: "com/google/common/collect/ForwardingObject",
			interfaces: ["java/util/Map"],
			methods: {
				"<init>()V": function () {},
				"size()I": function () { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "size", "()I", EMPTY_ARGS); },
				"isEmpty()Z": function () { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "isEmpty", "()Z", EMPTY_ARGS); },
				"get(Ljava/lang/Object;)Ljava/lang/Object;": function (k) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]); },
				"put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (k, v) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, v]); },
				"putAll(Ljava/util/Map;)V": function (m) { rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "putAll", "(Ljava/util/Map;)V", [m]); },
				"remove(Ljava/lang/Object;)Ljava/lang/Object;": function (k) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "remove", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]); },
				"containsKey(Ljava/lang/Object;)Z": function (k) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "containsKey", "(Ljava/lang/Object;)Z", [k]); },
				"containsValue(Ljava/lang/Object;)Z": function (v) { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "containsValue", "(Ljava/lang/Object;)Z", [v]); },
				"clear()V": function () { rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "clear", "()V", EMPTY_ARGS); },
				"keySet()Ljava/util/Set;": function () { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "keySet", "()Ljava/util/Set;", EMPTY_ARGS); },
				"values()Ljava/util/Collection;": function () { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "values", "()Ljava/util/Collection;", EMPTY_ARGS); },
				"entrySet()Ljava/util/Set;": function () { return rt.invokeInterface(rt.invokeVirtual(this, "delegate", "()Ljava/util/Map;", EMPTY_ARGS), "java/util/Map", "entrySet", "()Ljava/util/Set;", EMPTY_ARGS); }
			}
		});
		function makeMultimapObj(backingMap, listSupplier, clsName) {
			return {
				__cls: clsName || "com/google/common/collect/ListMultimap",
				_map: backingMap || rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS),
				_factory: listSupplier || null,
				_isSetMultimap: clsName === "com/google/common/collect/SetMultimap"
			};
		}
		if (!rt.nativeClasses.has("com/google/common/collect/Multimap")) {
			const multimapMethods = {
				"get(Ljava/lang/Object;)Ljava/util/List;": function (k) {
					let v = rt.invokeInterface(this._map, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
					if (!v) {
						v = this._factory
							? rt.invokeInterface(this._factory, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", EMPTY_ARGS)
							: rt.newInstance(this._isSetMultimap ? "java/util/LinkedHashSet" : "java/util/ArrayList", EMPTY_ARGS);
						rt.invokeInterface(this._map, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, v]);
					}
					return v;
				},
				"get(Ljava/lang/Object;)Ljava/util/Collection;": function (k) { return multimapMethods["get(Ljava/lang/Object;)Ljava/util/List;"].call(this, k); },
				"get(Ljava/lang/Object;)Ljava/util/Set;": function (k) { return multimapMethods["get(Ljava/lang/Object;)Ljava/util/List;"].call(this, k); },
				"put(Ljava/lang/Object;Ljava/lang/Object;)Z": function (k, v) {
					const col = multimapMethods["get(Ljava/lang/Object;)Ljava/util/List;"].call(this, k);
					return rt.invokeInterface(col, "java/util/Collection", "add", "(Ljava/lang/Object;)Z", [v]) ? 1 : 0;
				},
				"putAll(Ljava/lang/Object;Ljava/lang/Iterable;)Z": function (k, itb) {
					const col = multimapMethods["get(Ljava/lang/Object;)Ljava/util/List;"].call(this, k);
					let changed = 0;
					if (itb) {
						const it = rt.invokeInterface(itb, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
						while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
							if (rt.invokeInterface(col, "java/util/Collection", "add", "(Ljava/lang/Object;)Z", [rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS)])) changed = 1;
						}
					}
					return changed;
				},
				"containsKey(Ljava/lang/Object;)Z": function (k) { return rt.invokeInterface(this._map, "java/util/Map", "containsKey", "(Ljava/lang/Object;)Z", [k]) ? 1 : 0; },
				"keySet()Ljava/util/Set;": function () { return rt.invokeInterface(this._map, "java/util/Map", "keySet", "()Ljava/util/Set;", EMPTY_ARGS); },
				"asMap()Ljava/util/Map;": function () { return this._map; },
				"clear()V": function () { rt.invokeInterface(this._map, "java/util/Map", "clear", "()V", EMPTY_ARGS); },
				"isEmpty()Z": function () { return rt.invokeInterface(this._map, "java/util/Map", "isEmpty", "()Z", EMPTY_ARGS) ? 1 : 0; },
				"size()I": function () { return rt.invokeInterface(this._map, "java/util/Map", "size", "()I", EMPTY_ARGS) | 0; },
				"values()Ljava/util/Collection;": function () {
					const out = rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
					const vals = rt.invokeInterface(this._map, "java/util/Map", "values", "()Ljava/util/Collection;", EMPTY_ARGS);
					const it = rt.invokeInterface(vals, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
					while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
						rt.invokeVirtual(out, "addAll", "(Ljava/util/Collection;)Z", [rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS)]);
					}
					return out;
				}
			};
			rt.registerNativeClass("com/google/common/collect/Multimap", { superName: "java/lang/Object", isInterface: true, methods: multimapMethods });
			rt.registerNativeClass("com/google/common/collect/ListMultimap", { superName: "java/lang/Object", isInterface: true, interfaces: ["com/google/common/collect/Multimap"], methods: multimapMethods });
			rt.registerNativeClass("com/google/common/collect/SetMultimap", { superName: "java/lang/Object", isInterface: true, interfaces: ["com/google/common/collect/Multimap"], methods: multimapMethods });
		}
		rt.registerNativeClass("com/google/common/collect/Multimaps", {
			superName: "java/lang/Object",
			methods: {
				"newListMultimap(Ljava/util/Map;Lcom/google/common/base/Supplier;)Lcom/google/common/collect/ListMultimap;": function (m, sup) {
					return makeMultimapObj(m, sup, "com/google/common/collect/ListMultimap");
				},
				"newSetMultimap(Ljava/util/Map;Lcom/google/common/base/Supplier;)Lcom/google/common/collect/SetMultimap;": function (m, sup) {
					return makeMultimapObj(m, sup, "com/google/common/collect/SetMultimap");
				},
				"newMultimap(Ljava/util/Map;Lcom/google/common/base/Supplier;)Lcom/google/common/collect/Multimap;": function (m, sup) {
					return makeMultimapObj(m, sup, "com/google/common/collect/Multimap");
				},
				"synchronizedListMultimap(Lcom/google/common/collect/ListMultimap;)Lcom/google/common/collect/ListMultimap;": function (mm) { return mm; },
				"synchronizedSetMultimap(Lcom/google/common/collect/SetMultimap;)Lcom/google/common/collect/SetMultimap;": function (mm) { return mm; },
				"unmodifiableListMultimap(Lcom/google/common/collect/ListMultimap;)Lcom/google/common/collect/ListMultimap;": function (mm) { return mm; }
			}
		});
		if (!rt.nativeClasses.has("com/google/common/collect/Table")) {
			rt.registerNativeClass("com/google/common/collect/Table", { superName: "java/lang/Object", isInterface: true, methods: {} });
		}
		if (!rt.nativeClasses.has("com/google/common/collect/HashBasedTable")) {
			rt.registerNativeClass("com/google/common/collect/HashBasedTable", {
				superName: "java/lang/Object",
				interfaces: ["com/google/common/collect/Table"],
				methods: {
					"create()Lcom/google/common/collect/HashBasedTable;": function () {
						return { __cls: "com/google/common/collect/HashBasedTable", _rows: rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS) };
					},
					"put(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (r, c, v) {
						let row = rt.invokeInterface(this._rows, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [r]);
						if (!row) {
							row = rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
							rt.invokeInterface(this._rows, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [r, row]);
						}
						return rt.invokeInterface(row, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [c, v]);
					},
					"get(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;": function (r, c) {
						const row = rt.invokeInterface(this._rows, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [r]);
						return row ? rt.invokeInterface(row, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [c]) : null;
					},
					"row(Ljava/lang/Object;)Ljava/util/Map;": function (r) {
						let row = rt.invokeInterface(this._rows, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [r]);
						if (!row) {
							row = rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
							rt.invokeInterface(this._rows, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [r, row]);
						}
						return row;
					},
					"clear()V": function () { rt.invokeInterface(this._rows, "java/util/Map", "clear", "()V", EMPTY_ARGS); },
					"isEmpty()Z": function () { return rt.invokeInterface(this._rows, "java/util/Map", "isEmpty", "()Z", EMPTY_ARGS) ? 1 : 0; }
				}
			});
		}
		rt.registerNativeClass("com/google/common/base/Stopwatch", {
			superName: "java/lang/Object",
			methods: {
				"createUnstarted()Lcom/google/common/base/Stopwatch;": function () { return { __cls: "com/google/common/base/Stopwatch", _start: 0, _elapsed: 0, _running: false }; },
				"createStarted()Lcom/google/common/base/Stopwatch;": function () { return { __cls: "com/google/common/base/Stopwatch", _start: Date.now(), _elapsed: 0, _running: true }; },
				"start()Lcom/google/common/base/Stopwatch;": function () { this._start = Date.now(); this._running = true; return this; },
				"stop()Lcom/google/common/base/Stopwatch;": function () { if (this._running) { this._elapsed += Date.now() - this._start; this._running = false; } return this; },
				"reset()Lcom/google/common/base/Stopwatch;": function () { this._elapsed = 0; this._running = false; return this; },
				"isRunning()Z": function () { return this._running ? 1 : 0; },
				"toString()Ljava/lang/String;": function () { return (this._elapsed + (this._running ? (Date.now() - this._start) : 0)) + " ms"; }
			}
		});

		// Fastutil lightweight Map/Set implementations
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/Object2ObjectOpenHashMap", {
			superName: "java/util/LinkedHashMap",
			interfaces: ["java/util/Map"],
			methods: {
				"<init>()V": function () { this._entries = []; },
				"<init>(I)V": function () { this._entries = []; },
				"<init>(IF)V": function () { this._entries = []; },
				"<init>(Ljava/util/Map;)V": function (m) { this._entries = []; if (m) rt.invokeVirtual(this, "putAll", "(Ljava/util/Map;)V", [m]); }
			}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/Reference2ObjectOpenHashMap", {
			superName: "java/util/LinkedHashMap",
			interfaces: ["java/util/Map"],
			methods: {
				"<init>()V": function () { this._entries = []; },
				"<init>(I)V": function () { this._entries = []; }
			}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/Object2IntOpenHashMap", {
			superName: "java/util/LinkedHashMap",
			interfaces: ["java/util/Map"],
			methods: {
				"<init>()V": function () { this._entries = []; this._defRet = 0; },
				"<init>(I)V": function () { this._entries = []; this._defRet = 0; },
				"defaultReturnValue(I)V": function (v) { this._defRet = v | 0; },
				"defaultReturnValue()I": function () { return this._defRet | 0; },
				"getInt(Ljava/lang/Object;)I": function (k) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
					return v == null ? (this._defRet | 0) : (rt._adaptValue(v, "Ljava/lang/Object;", "I") | 0);
				},
				"put(Ljava/lang/Object;I)I": function (k, v) {
					const old = rt.invokeVirtual(this, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, COMPILED_HELPERS.boxInt(v)]);
					return old == null ? (this._defRet | 0) : (rt._adaptValue(old, "Ljava/lang/Object;", "I") | 0);
				}
			}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/Object2LongOpenHashMap", {
			superName: "java/util/LinkedHashMap",
			interfaces: ["java/util/Map"],
			methods: {
				"<init>()V": function () { this._entries = []; this._defRet = 0n; },
				"<init>(I)V": function () { this._entries = []; this._defRet = 0n; },
				"defaultReturnValue(J)V": function (v) { this._defRet = BigInt.asIntN(64, v); },
				"getLong(Ljava/lang/Object;)J": function (k) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
					return v == null ? (this._defRet || 0n) : rt._adaptValue(v, "Ljava/lang/Object;", "J");
				},
				"put(Ljava/lang/Object;J)J": function (k, v) {
					const old = rt.invokeVirtual(this, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, { __cls: "java/lang/Long", value: BigInt.asIntN(64, v) }]);
					return old == null ? (this._defRet || 0n) : rt._adaptValue(old, "Ljava/lang/Object;", "J");
				}
			}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/ReferenceOpenHashSet", {
			superName: "java/util/LinkedHashSet",
			interfaces: ["java/util/Set", "java/util/Collection", "java/lang/Iterable"],
			methods: {
				"<init>()V": function () { this._items = []; this._arr = []; },
				"<init>(I)V": function () { this._items = []; this._arr = []; }
			}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/ObjectOpenHashSet", {
			superName: "java/util/LinkedHashSet",
			interfaces: ["java/util/Set", "java/util/Collection", "java/lang/Iterable"],
			methods: {
				"<init>()V": function () { this._items = []; this._arr = []; },
				"<init>(I)V": function () { this._items = []; this._arr = []; }
			}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/Reference2BooleanMap", {
			superName: "java/lang/Object",
			isInterface: true,
			interfaces: ["java/util/Map"],
			methods: {}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/Reference2BooleanOpenHashMap", {
			superName: "java/util/LinkedHashMap",
			interfaces: ["it/unimi/dsi/fastutil/objects/Reference2BooleanMap", "java/util/Map"],
			methods: {
				"<init>()V": function () { this._entries = []; this._defRet = 0; },
				"getBoolean(Ljava/lang/Object;)Z": function (k) {
					const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
					return v == null ? (this._defRet ? 1 : 0) : (rt._adaptValue(v, "Ljava/lang/Object;", "Z") ? 1 : 0);
				},
				"put(Ljava/lang/Object;Z)Z": function (k, v) {
					const old = rt.invokeVirtual(this, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, v ? rt._boolTrue : rt._boolFalse]);
					return old == null ? (this._defRet ? 1 : 0) : (rt._adaptValue(old, "Ljava/lang/Object;", "Z") ? 1 : 0);
				}
			}
		});
		rt.registerNativeClass("it/unimi/dsi/fastutil/objects/Reference2BooleanMaps", {
			superName: "java/lang/Object",
			methods: {
				"synchronize(Lit/unimi/dsi/fastutil/objects/Reference2BooleanMap;)Lit/unimi/dsi/fastutil/objects/Reference2BooleanMap;": function (m) { return m; },
				"emptyMap()Lit/unimi/dsi/fastutil/objects/Reference2BooleanMap;": function () { return rt.newInstance("it/unimi/dsi/fastutil/objects/Reference2BooleanOpenHashMap", EMPTY_ARGS); }
			}
		});

		// Log4j Level
		function makeLogLevel(name, intLvl) {
			return { __cls: "org/apache/logging/log4j/Level", _name: name, _intLevel: intLvl };
		}
		rt.registerNativeClass("org/apache/logging/log4j/Level", {
			superName: "java/lang/Object",
			interfaces: ["java/lang/Comparable", "java/io/Serializable"],
			staticFields: {
				OFF: makeLogLevel("OFF", 0),
				FATAL: makeLogLevel("FATAL", 100),
				ERROR: makeLogLevel("ERROR", 200),
				WARN: makeLogLevel("WARN", 300),
				INFO: makeLogLevel("INFO", 400),
				DEBUG: makeLogLevel("DEBUG", 500),
				TRACE: makeLogLevel("TRACE", 600),
				ALL: makeLogLevel("ALL", 2147483647)
			},
			methods: {
				"name()Ljava/lang/String;": function () { return this._name || "INFO"; },
				"toString()Ljava/lang/String;": function () { return this._name || "INFO"; },
				"intLevel()I": function () { return (this._intLevel || 400) | 0; },
				"isMoreSpecificThan(Lorg/apache/logging/log4j/Level;)Z": function (o) {
					return ((this._intLevel || 400) <= (o ? (o._intLevel || 400) : 400)) ? 1 : 0;
				},
				"isLessSpecificThan(Lorg/apache/logging/log4j/Level;)Z": function (o) {
					return ((this._intLevel || 400) >= (o ? (o._intLevel || 400) : 400)) ? 1 : 0;
				},
				"compareTo(Lorg/apache/logging/log4j/Level;)I": function (o) {
					const a = this._intLevel || 400, b = o ? (o._intLevel || 400) : 400;
					return a < b ? -1 : (a > b ? 1 : 0);
				},
				"compareTo(Ljava/lang/Object;)I": function (o) {
					const a = this._intLevel || 400, b = o ? (o._intLevel || 400) : 400;
					return a < b ? -1 : (a > b ? 1 : 0);
				}
			}
		});

		installFunctionalCombinators(rt);

		// java/lang/reflect/RecordComponent (Java 16+)
		if (!rt.nativeClasses.has("java/lang/reflect/RecordComponent")) {
			rt.registerNativeClass("java/lang/reflect/RecordComponent", {
				superName: "java/lang/Object",
				interfaces: ["java/lang/reflect/AnnotatedElement"],
				methods: {
					"getName()Ljava/lang/String;": function () { return this._name || ""; },
					"getType()Ljava/lang/Class;": function () { return rt._classForDescriptor(this._descriptor || "Ljava/lang/Object;"); },
					"getGenericType()Ljava/lang/reflect/Type;": function () {
						if (this._signature && rt._parseFieldGenericSig) {
							return rt._parseFieldGenericSig(this._declaringRecord, this._signature);
						}
						return rt._classForDescriptor(this._descriptor || "Ljava/lang/Object;");
					},
					"getDeclaringRecord()Ljava/lang/Class;": function () { return rt.getClassObject(this._declaringRecord || "java/lang/Object"); },
					"getAccessor()Ljava/lang/reflect/Method;": function () {
						const desc = "()" + (this._descriptor || "Ljava/lang/Object;");
						const cls = rt._resolveClassNoInit(this._declaringRecord || "java/lang/Object");
						let m = null;
						if (cls && cls.parsed && cls.parsed.methods) {
							for (let i = 0; i < cls.parsed.methods.length; i++) {
								const pm = cls.parsed.methods[i];
								if (pm.name === this._name && pm.descriptor === desc) { m = pm; break; }
							}
						}
						return rt._makeReflectMethod(this._declaringRecord || "java/lang/Object", m || { name: this._name || "", descriptor: desc, accessFlags: 0x0001, annotations: [] });
					},
					"getAnnotation(Ljava/lang/Class;)Ljava/lang/annotation/Annotation;": function (annClsObj) {
						if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
						return rt._findAnnotationOnList(this._annotations, classObjInternalName(annClsObj));
					},
					"getDeclaredAnnotation(Ljava/lang/Class;)Ljava/lang/annotation/Annotation;": function (annClsObj) {
						if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
						return rt._findAnnotationOnList(this._annotations, classObjInternalName(annClsObj));
					},
					"isAnnotationPresent(Ljava/lang/Class;)Z": function (annClsObj) {
						if (!annClsObj) throw rt.makeException("java/lang/NullPointerException", null);
						return rt._findAnnotationOnList(this._annotations, classObjInternalName(annClsObj)) != null ? 1 : 0;
					},
					"getAnnotations()[Ljava/lang/annotation/Annotation;": function () { return rt._materializeAnnotationArray(this._annotations); },
					"getDeclaredAnnotations()[Ljava/lang/annotation/Annotation;": function () { return rt._materializeAnnotationArray(this._annotations); },
					"toString()Ljava/lang/String;": function () { return (this._descriptor || "") + " " + (this._name || ""); }
				}
			});
		}

		// java/lang/constant/ClassDesc & java/lang/Enum$EnumDesc (Java 12+ / SwitchBootstraps condy labels)
		if (!rt.nativeClasses.has("java/lang/constant/ClassDesc")) {
			const makeClassDesc = function (descStr) {
				return { __cls: "java/lang/constant/ClassDesc", _descriptor: descStr, _internalName: descToInternalName(descStr) };
			};
			rt.registerNativeClass("java/lang/constant/ClassDesc", {
				superName: "java/lang/Object",
				isInterface: true,
				methods: {
					"ofDescriptor(Ljava/lang/String;)Ljava/lang/constant/ClassDesc;": function (d) { return makeClassDesc(strOf(d)); },
					"of(Ljava/lang/String;)Ljava/lang/constant/ClassDesc;": function (n) { return makeClassDesc("L" + strOf(n).replace(/\./g, "/") + ";"); },
					"of(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/constant/ClassDesc;": function (pkg, n) {
						const p = strOf(pkg);
						return makeClassDesc("L" + (p ? (p.replace(/\./g, "/") + "/") : "") + strOf(n) + ";");
					},
					"descriptorString()Ljava/lang/String;": function () { return this._descriptor || "Ljava/lang/Object;"; },
					"toString()Ljava/lang/String;": function () { return "ClassDesc[" + (this._internalName || "") + "]"; }
				}
			});
		}
		if (!rt.nativeClasses.has("java/lang/Enum$EnumDesc")) {
			rt.registerNativeClass("java/lang/Enum$EnumDesc", {
				superName: "java/lang/Object",
				methods: {
					"of(Ljava/lang/constant/ClassDesc;Ljava/lang/String;)Ljava/lang/Enum$EnumDesc;": function (clsDesc, constName) {
						const cn = clsDesc ? (clsDesc._internalName || descToInternalName(clsDesc._descriptor || "")) : "";
						return { __cls: "java/lang/Enum$EnumDesc", _enumClass: cn, _constantName: strOf(constName) };
					},
					"constantName()Ljava/lang/String;": function () { return this._constantName || ""; },
					"constantType()Ljava/lang/constant/ClassDesc;": function () {
						return { __cls: "java/lang/constant/ClassDesc", _descriptor: "L" + (this._enumClass || "java/lang/Enum") + ";", _internalName: this._enumClass || "java/lang/Enum" };
					},
					"toString()Ljava/lang/String;": function () { return "EnumDesc[" + (this._enumClass || "") + "." + (this._constantName || "") + "]"; }
				}
			});
		}

		// java/lang/ref/{Reference, WeakReference, SoftReference, PhantomReference, ReferenceQueue}
		if (!rt.nativeClasses.has("java/lang/ref/ReferenceQueue")) {
			rt.registerNativeClass("java/lang/ref/ReferenceQueue", {
				superName: "java/lang/Object",
				methods: {
					"<init>()V": function () {},
					"poll()Ljava/lang/ref/Reference;": function () { return null; },
					"remove()Ljava/lang/ref/Reference;": function () { return null; },
					"remove(J)Ljava/lang/ref/Reference;": function () { return null; }
				}
			});
		}
		if (!rt.nativeClasses.has("java/lang/ref/Reference")) {
			const hasWeakRef = typeof WeakRef === "function";
			const setRef = function (self, v, isWeak) {
				if (v === undefined || v === null) { self._referent = null; self._wref = null; return; }
				if (isWeak && hasWeakRef && typeof v === "object") { self._referent = null; self._wref = new WeakRef(v); }
				else { self._referent = v; self._wref = null; }
			};
			const getRef = function (self) {
				if (self._wref) { const v = self._wref.deref(); return v === undefined ? null : v; }
				return self._referent === undefined ? null : self._referent;
			};
			rt.registerNativeClass("java/lang/ref/Reference", {
				superName: "java/lang/Object",
				methods: {
					"<init>(Ljava/lang/Object;)V": function (v) { setRef(this, v, false); },
					"<init>(Ljava/lang/Object;Ljava/lang/ref/ReferenceQueue;)V": function (v) { setRef(this, v, false); },
					"get()Ljava/lang/Object;": function () { return getRef(this); },
					"refersTo(Ljava/lang/Object;)Z": function (o) { return (getRef(this) === o) ? 1 : 0; },
					"clear()V": function () { this._referent = null; this._wref = null; },
					"enqueue()Z": function () { return 0; },
					"isEnqueued()Z": function () { return 0; },
					"reachabilityFence(Ljava/lang/Object;)V": function () {}
				}
			});
			for (const refSub of ["java/lang/ref/WeakReference", "java/lang/ref/SoftReference", "java/lang/ref/PhantomReference"]) {
				if (!rt.nativeClasses.has(refSub)) {
					const isPhantom = refSub === "java/lang/ref/PhantomReference";
					const isWeak = !isPhantom;
					rt.registerNativeClass(refSub, {
						superName: "java/lang/ref/Reference",
						methods: {
							"<init>(Ljava/lang/Object;)V": function (v) { setRef(this, isPhantom ? null : v, isWeak); },
							"<init>(Ljava/lang/Object;Ljava/lang/ref/ReferenceQueue;)V": function (v) { setRef(this, isPhantom ? null : v, isWeak); }
						}
					});
				}
			}
		}

		// java/security/AccessController & PrivilegedAction
		if (!rt.nativeClasses.has("java/security/PrivilegedAction")) {
			rt.registerNativeClass("java/security/PrivilegedAction", { superName: "java/lang/Object", isInterface: true, methods: {} });
		}
		if (!rt.nativeClasses.has("java/security/PrivilegedExceptionAction")) {
			rt.registerNativeClass("java/security/PrivilegedExceptionAction", { superName: "java/lang/Object", isInterface: true, methods: {} });
		}
		if (!rt.nativeClasses.has("java/security/PrivilegedActionException")) {
			rt.registerNativeClass("java/security/PrivilegedActionException", {
				superName: "java/lang/Exception",
				methods: {
					"<init>(Ljava/lang/Exception;)V": function (e) { this.cause = e || null; this._exception = e || null; },
					"getException()Ljava/lang/Exception;": function () { return this._exception || this.cause || null; },
					"getCause()Ljava/lang/Throwable;": function () { return this._exception || this.cause || null; }
				}
			});
		}
		if (!rt.nativeClasses.has("java/security/AccessController")) {
			rt.registerNativeClass("java/security/AccessController", {
				superName: "java/lang/Object",
				methods: {
					"doPrivileged(Ljava/security/PrivilegedAction;)Ljava/lang/Object;": function (action) {
						if (!action) throw rt.makeException("java/lang/NullPointerException", null);
						return rt.invokeInterface(action, "java/security/PrivilegedAction", "run", "()Ljava/lang/Object;", EMPTY_ARGS);
					},
					"doPrivileged(Ljava/security/PrivilegedAction;Ljava/security/AccessControlContext;)Ljava/lang/Object;": function (action) {
						if (!action) throw rt.makeException("java/lang/NullPointerException", null);
						return rt.invokeInterface(action, "java/security/PrivilegedAction", "run", "()Ljava/lang/Object;", EMPTY_ARGS);
					},
					"doPrivileged(Ljava/security/PrivilegedExceptionAction;)Ljava/lang/Object;": function (action) {
						if (!action) throw rt.makeException("java/lang/NullPointerException", null);
						return rt.invokeInterface(action, "java/security/PrivilegedExceptionAction", "run", "()Ljava/lang/Object;", EMPTY_ARGS);
					},
					"doPrivileged(Ljava/security/PrivilegedExceptionAction;Ljava/security/AccessControlContext;)Ljava/lang/Object;": function (action) {
						if (!action) throw rt.makeException("java/lang/NullPointerException", null);
						return rt.invokeInterface(action, "java/security/PrivilegedExceptionAction", "run", "()Ljava/lang/Object;", EMPTY_ARGS);
					},
					"getContext()Ljava/security/AccessControlContext;": function () {
						return { __cls: "java/security/AccessControlContext" };
					},
					"checkPermission(Ljava/security/Permission;)V": function () {}
				}
			});
		}

		// org/apache/commons/io/FileUtils (delegates to java/nio/file/Files VFS)
		if (!rt.nativeClasses.has("org/apache/commons/io/FileUtils")) {
			const fileToPath = function (file) {
				if (!file) throw rt.makeException("java/lang/NullPointerException", "file is null");
				return rt.invokeVirtual(file, "toPath", "()Ljava/nio/file/Path;", EMPTY_ARGS);
			};
			const readStr = function (file) {
				const p = fileToPath(file);
				return rt.invokeStatic("java/nio/file/Files", "readString", "(Ljava/nio/file/Path;)Ljava/lang/String;", [p]);
			};
			const writeStr = function (file, data) {
				const p = fileToPath(file);
				const parent = rt.invokeInterface(p, "java/nio/file/Path", "getParent", "()Ljava/nio/file/Path;", EMPTY_ARGS);
				if (parent) {
					rt.invokeStatic("java/nio/file/Files", "createDirectories", "(Ljava/nio/file/Path;[Ljava/nio/file/attribute/FileAttribute;)Ljava/nio/file/Path;", [parent, rt._newObjectArray("java/nio/file/attribute/FileAttribute", 0)]);
				}
				const s = data == null ? "" : strOf(data);
				rt.invokeStatic("java/nio/file/Files", "writeString", "(Ljava/nio/file/Path;Ljava/lang/CharSequence;[Ljava/nio/file/OpenOption;)Ljava/nio/file/Path;", [p, s, rt._newObjectArray("java/nio/file/OpenOption", 0)]);
			};
			rt.registerNativeClass("org/apache/commons/io/FileUtils", {
				superName: "java/lang/Object",
				methods: {
					"readFileToString(Ljava/io/File;)Ljava/lang/String;": readStr,
					"readFileToString(Ljava/io/File;Ljava/nio/charset/Charset;)Ljava/lang/String;": readStr,
					"readFileToString(Ljava/io/File;Ljava/lang/String;)Ljava/lang/String;": readStr,
					"write(Ljava/io/File;Ljava/lang/CharSequence;)V": writeStr,
					"write(Ljava/io/File;Ljava/lang/CharSequence;Ljava/nio/charset/Charset;)V": writeStr,
					"write(Ljava/io/File;Ljava/lang/CharSequence;Ljava/lang/String;)V": writeStr,
					"write(Ljava/io/File;Ljava/lang/CharSequence;Z)V": writeStr,
					"write(Ljava/io/File;Ljava/lang/CharSequence;Ljava/nio/charset/Charset;Z)V": writeStr,
					"write(Ljava/io/File;Ljava/lang/CharSequence;Ljava/lang/String;Z)V": writeStr,
					"writeStringToFile(Ljava/io/File;Ljava/lang/String;)V": writeStr,
					"writeStringToFile(Ljava/io/File;Ljava/lang/String;Ljava/nio/charset/Charset;)V": writeStr,
					"writeStringToFile(Ljava/io/File;Ljava/lang/String;Ljava/lang/String;)V": writeStr,
					"writeStringToFile(Ljava/io/File;Ljava/lang/String;Ljava/nio/charset/Charset;Z)V": writeStr,
					"readFileToByteArray(Ljava/io/File;)[B": function (file) {
						return rt.invokeStatic("java/nio/file/Files", "readAllBytes", "(Ljava/nio/file/Path;)[B", [fileToPath(file)]);
					},
					"writeByteArrayToFile(Ljava/io/File;[B)V": function (file, bytes) {
						const p = fileToPath(file);
						rt.invokeStatic("java/nio/file/Files", "write", "(Ljava/nio/file/Path;[B[Ljava/nio/file/OpenOption;)Ljava/nio/file/Path;", [p, bytes || rt._newPrimitiveArray(8, 0), rt._newObjectArray("java/nio/file/OpenOption", 0)]);
					},
					"forceMkdir(Ljava/io/File;)V": function (dir) {
						rt.invokeStatic("java/nio/file/Files", "createDirectories", "(Ljava/nio/file/Path;[Ljava/nio/file/attribute/FileAttribute;)Ljava/nio/file/Path;", [fileToPath(dir), rt._newObjectArray("java/nio/file/attribute/FileAttribute", 0)]);
					},
					"deleteQuietly(Ljava/io/File;)Z": function (file) {
						if (!file) return 0;
						try {
							return rt.invokeStatic("java/nio/file/Files", "deleteIfExists", "(Ljava/nio/file/Path;)Z", [fileToPath(file)]) ? 1 : 0;
						} catch (_e) { return 0; }
					}
				}
			});
		}

		// java/util/EnumSet (used by FabricRegistryBuilder & MC registries)
		if (!rt.nativeClasses.has("java/util/EnumSet")) {
			const makeEnumSetObj = function (elemType, items) {
				const arr = items ? items.slice() : [];
				return {
					__cls: "java/util/EnumSet",
					_enumType: elemType || null,
					_items: arr,
					_arr: arr
				};
			};
			const addUniqueEnum = function (arr, item) {
				if (item == null) return;
				for (let i = 0; i < arr.length; i++) if (arr[i] === item) return;
				arr.push(item);
			};
			rt.registerNativeClass("java/util/EnumSet", {
				superName: "java/util/LinkedHashSet",
				interfaces: ["java/util/Set", "java/util/Collection", "java/lang/Iterable", "java/lang/Cloneable", "java/io/Serializable"],
				methods: {
					"noneOf(Ljava/lang/Class;)Ljava/util/EnumSet;": function (clsObj) {
						return makeEnumSetObj(clsObj ? classObjInternalName(clsObj) : null, []);
					},
					"allOf(Ljava/lang/Class;)Ljava/util/EnumSet;": function (clsObj) {
						const cn = clsObj ? classObjInternalName(clsObj) : null;
						const consts = clsObj ? rt.invokeVirtual(clsObj, "getEnumConstants", "()[Ljava/lang/Object;", EMPTY_ARGS) : null;
						return makeEnumSetObj(cn, consts ? Array.from(consts) : []);
					},
					"of(Ljava/lang/Enum;)Ljava/util/EnumSet;": function (e1) {
						return makeEnumSetObj(e1 && e1.__cls, e1 != null ? [e1] : []);
					},
					"of(Ljava/lang/Enum;Ljava/lang/Enum;)Ljava/util/EnumSet;": function (e1, e2) {
						const arr = []; addUniqueEnum(arr, e1); addUniqueEnum(arr, e2);
						return makeEnumSetObj(e1 && e1.__cls, arr);
					},
					"of(Ljava/lang/Enum;Ljava/lang/Enum;Ljava/lang/Enum;)Ljava/util/EnumSet;": function (e1, e2, e3) {
						const arr = []; addUniqueEnum(arr, e1); addUniqueEnum(arr, e2); addUniqueEnum(arr, e3);
						return makeEnumSetObj(e1 && e1.__cls, arr);
					},
					"of(Ljava/lang/Enum;Ljava/lang/Enum;Ljava/lang/Enum;Ljava/lang/Enum;)Ljava/util/EnumSet;": function (e1, e2, e3, e4) {
						const arr = []; addUniqueEnum(arr, e1); addUniqueEnum(arr, e2); addUniqueEnum(arr, e3); addUniqueEnum(arr, e4);
						return makeEnumSetObj(e1 && e1.__cls, arr);
					},
					"of(Ljava/lang/Enum;Ljava/lang/Enum;Ljava/lang/Enum;Ljava/lang/Enum;Ljava/lang/Enum;)Ljava/util/EnumSet;": function (e1, e2, e3, e4, e5) {
						const arr = []; addUniqueEnum(arr, e1); addUniqueEnum(arr, e2); addUniqueEnum(arr, e3); addUniqueEnum(arr, e4); addUniqueEnum(arr, e5);
						return makeEnumSetObj(e1 && e1.__cls, arr);
					},
					"of(Ljava/lang/Enum;[Ljava/lang/Enum;)Ljava/util/EnumSet;": function (first, rest) {
						const arr = [];
						addUniqueEnum(arr, first);
						if (rest) for (let i = 0; i < rest.length; i++) addUniqueEnum(arr, rest[i]);
						return makeEnumSetObj(first && first.__cls, arr);
					},
					"copyOf(Ljava/util/EnumSet;)Ljava/util/EnumSet;": function (src) {
						const items = src ? (src._arr || src._items || []) : [];
						return makeEnumSetObj(src && src._enumType, items);
					},
					"copyOf(Ljava/util/Collection;)Ljava/util/EnumSet;": function (col) {
						const out = makeEnumSetObj(col && col._enumType, []);
						if (col) rt.invokeVirtual(out, "addAll", "(Ljava/util/Collection;)Z", [col]);
						return out;
					},
					"complementOf(Ljava/util/EnumSet;)Ljava/util/EnumSet;": function (src) {
						const cn = src && src._enumType;
						const all = cn ? rt.invokeVirtual(rt.getClassObject(cn), "getEnumConstants", "()[Ljava/lang/Object;", EMPTY_ARGS) : null;
						const cur = src ? (src._arr || src._items || []) : [];
						const out = [];
						if (all) {
							for (let i = 0; i < all.length; i++) {
								if (cur.indexOf(all[i]) === -1) out.push(all[i]);
							}
						}
						return makeEnumSetObj(cn, out);
					},
					"range(Ljava/lang/Enum;Ljava/lang/Enum;)Ljava/util/EnumSet;": function (from, to) {
						const cn = from && from.__cls;
						const all = cn ? rt.invokeVirtual(rt.getClassObject(cn), "getEnumConstants", "()[Ljava/lang/Object;", EMPTY_ARGS) : null;
						const lo = from ? (from._ordinal | 0) : 0;
						const hi = to ? (to._ordinal | 0) : lo;
						const out = [];
						if (all) {
							for (let i = 0; i < all.length; i++) {
								const ord = all[i] ? (all[i]._ordinal | 0) : i;
								if (ord >= lo && ord <= hi) out.push(all[i]);
							}
						}
						return makeEnumSetObj(cn, out);
					},
					"clone()Ljava/util/EnumSet;": function () {
						return makeEnumSetObj(this._enumType, this._arr || this._items || []);
					}
				}
			});
		}

		// java/nio/file/OpenOption & StandardOpenOption
		if (!rt.nativeClasses.has("java/nio/file/OpenOption")) {
			rt.registerNativeClass("java/nio/file/OpenOption", { superName: "java/lang/Object", isInterface: true, methods: {} });
		}
		if (!rt.nativeClasses.has("java/nio/file/StandardOpenOption")) {
			const optNames = ["READ", "WRITE", "APPEND", "TRUNCATE_EXISTING", "CREATE", "CREATE_NEW", "DELETE_ON_CLOSE", "SPARSE", "SYNC", "DSYNC"];
			const optStatics = Object.create(null);
			const optVals = rt._newObjectArray("java/nio/file/StandardOpenOption", optNames.length);
			for (let i = 0; i < optNames.length; i++) {
				const inst = { __cls: "java/nio/file/StandardOpenOption", _enumName: optNames[i], _ordinal: i };
				optStatics[optNames[i]] = inst;
				optVals[i] = inst;
			}
			rt.registerNativeClass("java/nio/file/StandardOpenOption", {
				superName: "java/lang/Enum",
				interfaces: ["java/nio/file/OpenOption"],
				staticFields: optStatics,
				methods: {
					"values()[Ljava/nio/file/StandardOpenOption;": function () {
						const copy = optVals.slice();
						copy.__cls = "[Ljava/nio/file/StandardOpenOption;";
						copy.__elemType = "java/nio/file/StandardOpenOption";
						return copy;
					},
					"valueOf(Ljava/lang/String;)Ljava/nio/file/StandardOpenOption;": function (n) {
						const v = optStatics[strOf(n)];
						if (!v) throw rt.makeException("java/lang/IllegalArgumentException", "No StandardOpenOption." + n);
						return v;
					}
				}
			});
		}

		// java/util/concurrent/Callable, Future, ScheduledFuture, ScheduledExecutorService, Executors
		if (!rt.nativeClasses.has("java/util/concurrent/Callable")) {
			rt.registerNativeClass("java/util/concurrent/Callable", { superName: "java/lang/Object", isInterface: true, methods: {} });
		}
		if (!rt.nativeClasses.has("java/util/concurrent/Future")) {
			rt.registerNativeClass("java/util/concurrent/Future", {
				superName: "java/lang/Object",
				isInterface: true,
				methods: {
					"get()Ljava/lang/Object;": function () { return this._val !== undefined ? this._val : null; },
					"get(JLjava/util/concurrent/TimeUnit;)Ljava/lang/Object;": function () { return this._val !== undefined ? this._val : null; },
					"isDone()Z": function () { return 1; },
					"isCancelled()Z": function () { return 0; },
					"cancel(Z)Z": function () { return 0; }
				}
			});
		}
		if (!rt.nativeClasses.has("java/util/concurrent/ScheduledFuture")) {
			rt.registerNativeClass("java/util/concurrent/ScheduledFuture", {
				superName: "java/lang/Object",
				isInterface: true,
				interfaces: ["java/util/concurrent/Future", "java/lang/Comparable"],
				methods: {
					"get()Ljava/lang/Object;": function () { return this._val !== undefined ? this._val : null; },
					"get(JLjava/util/concurrent/TimeUnit;)Ljava/lang/Object;": function () { return this._val !== undefined ? this._val : null; },
					"isDone()Z": function () { return 1; },
					"isCancelled()Z": function () { return 0; },
					"cancel(Z)Z": function () { return 0; },
					"getDelay(Ljava/util/concurrent/TimeUnit;)J": function () { return 0n; }
				}
			});
		}
		if (!rt.nativeClasses.has("java/util/concurrent/ScheduledExecutorService")) {
			rt.registerNativeClass("java/util/concurrent/ScheduledExecutorService", {
				superName: "java/lang/Object",
				isInterface: true,
				interfaces: ["java/util/concurrent/ExecutorService", "java/util/concurrent/Executor"],
				methods: {}
			});
		}
		if (!rt.nativeClasses.has("java/util/concurrent/Executors")) {
			const makeCompletedFuture = function (val, isSched) {
				return { __cls: isSched ? "java/util/concurrent/ScheduledFuture" : "java/util/concurrent/Future", _val: val !== undefined ? val : null };
			};
			const execSvcMethods = {
				"execute(Ljava/lang/Runnable;)V": function (r) {
					if (r) rt.invokeInterface(r, "java/lang/Runnable", "run", "()V", EMPTY_ARGS);
				},
				"submit(Ljava/lang/Runnable;)Ljava/util/concurrent/Future;": function (r) {
					if (r) rt.invokeInterface(r, "java/lang/Runnable", "run", "()V", EMPTY_ARGS);
					return makeCompletedFuture(null, false);
				},
				"submit(Ljava/lang/Runnable;Ljava/lang/Object;)Ljava/util/concurrent/Future;": function (r, res) {
					if (r) rt.invokeInterface(r, "java/lang/Runnable", "run", "()V", EMPTY_ARGS);
					return makeCompletedFuture(res, false);
				},
				"submit(Ljava/util/concurrent/Callable;)Ljava/util/concurrent/Future;": function (c) {
					const v = c ? rt.invokeInterface(c, "java/util/concurrent/Callable", "call", "()Ljava/lang/Object;", EMPTY_ARGS) : null;
					return makeCompletedFuture(v, false);
				},
				"schedule(Ljava/lang/Runnable;JLjava/util/concurrent/TimeUnit;)Ljava/util/concurrent/ScheduledFuture;": function (r) {
					if (r) rt.invokeInterface(r, "java/lang/Runnable", "run", "()V", EMPTY_ARGS);
					return makeCompletedFuture(null, true);
				},
				"schedule(Ljava/util/concurrent/Callable;JLjava/util/concurrent/TimeUnit;)Ljava/util/concurrent/ScheduledFuture;": function (c) {
					const v = c ? rt.invokeInterface(c, "java/util/concurrent/Callable", "call", "()Ljava/lang/Object;", EMPTY_ARGS) : null;
					return makeCompletedFuture(v, true);
				},
				"scheduleAtFixedRate": function () { return makeCompletedFuture(null, true); },
				"scheduleWithFixedDelay": function () { return makeCompletedFuture(null, true); },
				"shutdown()V": function () { this._shutdown = true; },
				"shutdownNow()Ljava/util/List;": function () { this._shutdown = true; return rt.newInstance("java/util/ArrayList", EMPTY_ARGS); },
				"isShutdown()Z": function () { return this._shutdown ? 1 : 0; },
				"isTerminated()Z": function () { return this._shutdown ? 1 : 0; },
				"awaitTermination(JLjava/util/concurrent/TimeUnit;)Z": function () { return 1; },
				"close()V": function () { this._shutdown = true; }
			};
			rt.registerNativeClass("java/util/concurrent/ThreadPoolExecutor", {
				superName: "java/lang/Object",
				interfaces: ["java/util/concurrent/ScheduledExecutorService", "java/util/concurrent/ExecutorService", "java/util/concurrent/Executor"],
				methods: execSvcMethods
			});
			const makeExec = function () { return { __cls: "java/util/concurrent/ThreadPoolExecutor", _shutdown: false }; };
			const defThreadFactory = {
				__cls: "java/util/concurrent/ThreadFactory",
				__interfaces: ["java/util/concurrent/ThreadFactory"],
				__samMethodMap: {
					"newThread(Ljava/lang/Runnable;)Ljava/lang/Thread;": function (r) {
						const t = rt.newInstance("java/lang/Thread");
						rt.invokeSpecial(t, "java/lang/Thread", "<init>", "(Ljava/lang/Runnable;)V", [r]);
						return t;
					},
					"newThread": function (r) {
						const t = rt.newInstance("java/lang/Thread");
						rt.invokeSpecial(t, "java/lang/Thread", "<init>", "(Ljava/lang/Runnable;)V", [r]);
						return t;
					}
				}
			};
			rt.registerNativeClass("java/util/concurrent/Executors", {
				superName: "java/lang/Object",
				methods: {
					"newSingleThreadExecutor": makeExec,
					"newFixedThreadPool": makeExec,
					"newCachedThreadPool": makeExec,
					"newScheduledThreadPool": makeExec,
					"newSingleThreadScheduledExecutor": makeExec,
					"newWorkStealingPool": makeExec,
					"newVirtualThreadPerTaskExecutor": makeExec,
					"unconfigurableExecutorService": function (e) { return e || makeExec(); },
					"unconfigurableScheduledExecutorService": function (e) { return e || makeExec(); },
					"defaultThreadFactory()Ljava/util/concurrent/ThreadFactory;": function () { return defThreadFactory; },
					"callable(Ljava/lang/Runnable;)Ljava/util/concurrent/Callable;": function (r) {
						const fn = function () { if (r) rt.invokeInterface(r, "java/lang/Runnable", "run", "()V", EMPTY_ARGS); return null; };
						return { __cls: "java/util/concurrent/Callable", __interfaces: ["java/util/concurrent/Callable"], __samMethodMap: { "call()Ljava/lang/Object;": fn, "call": fn } };
					},
					"callable(Ljava/lang/Runnable;Ljava/lang/Object;)Ljava/util/concurrent/Callable;": function (r, res) {
						const fn = function () { if (r) rt.invokeInterface(r, "java/lang/Runnable", "run", "()V", EMPTY_ARGS); return res; };
						return { __cls: "java/util/concurrent/Callable", __interfaces: ["java/util/concurrent/Callable"], __samMethodMap: { "call()Ljava/lang/Object;": fn, "call": fn } };
					}
				}
			});
		}

		// java/util/stream/IntStream (used by Xaero's Minimap / WorldMap & modern Java 21+ mods)
		if (!rt.nativeClasses.has("java/util/stream/IntStream")) {
			const makeIntStream = function (vals) {
				return { __cls: "java/util/stream/IntStream", _items: vals, _arr: vals };
			};
			rt.registerNativeClass("java/util/stream/IntStream", {
				superName: "java/lang/Object",
				isInterface: true,
				methods: {
					"empty()Ljava/util/stream/IntStream;": function () { return makeIntStream([]); },
					"of(I)Ljava/util/stream/IntStream;": function (v) { return makeIntStream([v | 0]); },
					"of([I)Ljava/util/stream/IntStream;": function (arr) {
						const out = [];
						if (arr) for (let i = 0; i < arr.length; i++) out.push(arr[i] | 0);
						return makeIntStream(out);
					},
					"range(II)Ljava/util/stream/IntStream;": function (s, e) {
						const out = [];
						for (let i = s | 0; i < (e | 0); i++) out.push(i);
						return makeIntStream(out);
					},
					"rangeClosed(II)Ljava/util/stream/IntStream;": function (s, e) {
						const out = [];
						for (let i = s | 0; i <= (e | 0); i++) out.push(i);
						return makeIntStream(out);
					},
					"filter(Ljava/util/function/IntPredicate;)Ljava/util/stream/IntStream;": function (pred) {
						const src = this._items || this._arr || [];
						const out = [];
						for (let i = 0; i < src.length; i++) {
							if (rt.invokeInterface(pred, "java/util/function/IntPredicate", "test", "(I)Z", [src[i]])) out.push(src[i]);
						}
						return makeIntStream(out);
					},
					"map(Ljava/util/function/IntUnaryOperator;)Ljava/util/stream/IntStream;": function (op) {
						const src = this._items || this._arr || [];
						const out = new Array(src.length);
						for (let i = 0; i < src.length; i++) {
							out[i] = rt.invokeInterface(op, "java/util/function/IntUnaryOperator", "applyAsInt", "(I)I", [src[i]]) | 0;
						}
						return makeIntStream(out);
					},
					"mapToObj(Ljava/util/function/IntFunction;)Ljava/util/stream/Stream;": function (fn) {
						const src = this._items || this._arr || [];
						const arr = rt._newObjectArray("java/lang/Object", src.length);
						for (let i = 0; i < src.length; i++) {
							arr[i] = rt.invokeInterface(fn, "java/util/function/IntFunction", "apply", "(I)Ljava/lang/Object;", [src[i]]);
						}
						return rt.invokeStatic("java/util/stream/Stream", "of", "([Ljava/lang/Object;)Ljava/util/stream/Stream;", [arr]);
					},
					"boxed()Ljava/util/stream/Stream;": function () {
						const src = this._items || this._arr || [];
						const arr = rt._newObjectArray("java/lang/Integer", src.length);
						for (let i = 0; i < src.length; i++) arr[i] = COMPILED_HELPERS.boxInt(src[i]);
						return rt.invokeStatic("java/util/stream/Stream", "of", "([Ljava/lang/Object;)Ljava/util/stream/Stream;", [arr]);
					},
					"forEach(Ljava/util/function/IntConsumer;)V": function (fn) {
						const src = this._items || this._arr || [];
						for (let i = 0; i < src.length; i++) {
							rt.invokeInterface(fn, "java/util/function/IntConsumer", "accept", "(I)V", [src[i]]);
						}
					},
					"toArray()[I": function () {
						const src = this._items || this._arr || [];
						const arr = rt._newPrimitiveArray(10, src.length);
						for (let i = 0; i < src.length; i++) arr[i] = src[i] | 0;
						return arr;
					},
					"sum()I": function () {
						const src = this._items || this._arr || [];
						let s = 0;
						for (let i = 0; i < src.length; i++) s = (s + src[i]) | 0;
						return s;
					},
					"count()J": function () { return BigInt((this._items || this._arr || []).length); },
					"limit(J)Ljava/util/stream/IntStream;": function (n) {
						const src = this._items || this._arr || [];
						return makeIntStream(src.slice(0, Math.max(0, Number(n))));
					},
					"skip(J)Ljava/util/stream/IntStream;": function (n) {
						const src = this._items || this._arr || [];
						return makeIntStream(src.slice(Math.max(0, Number(n))));
					},
					"distinct()Ljava/util/stream/IntStream;": function () {
						const src = this._items || this._arr || [];
						return makeIntStream(Array.from(new Set(src)));
					},
					"sorted()Ljava/util/stream/IntStream;": function () {
						const src = (this._items || this._arr || []).slice();
						src.sort(function (a, b) { return a - b; });
						return makeIntStream(src);
					},
					"anyMatch(Ljava/util/function/IntPredicate;)Z": function (pred) {
						const src = this._items || this._arr || [];
						for (let i = 0; i < src.length; i++) {
							if (rt.invokeInterface(pred, "java/util/function/IntPredicate", "test", "(I)Z", [src[i]])) return 1;
						}
						return 0;
					},
					"allMatch(Ljava/util/function/IntPredicate;)Z": function (pred) {
						const src = this._items || this._arr || [];
						for (let i = 0; i < src.length; i++) {
							if (!rt.invokeInterface(pred, "java/util/function/IntPredicate", "test", "(I)Z", [src[i]])) return 0;
						}
						return 1;
					},
					"noneMatch(Ljava/util/function/IntPredicate;)Z": function (pred) {
						const src = this._items || this._arr || [];
						for (let i = 0; i < src.length; i++) {
							if (rt.invokeInterface(pred, "java/util/function/IntPredicate", "test", "(I)Z", [src[i]])) return 0;
						}
						return 1;
					}
				}
			});
		}

		// Extra Fastutil collections commonly used by MC 26.3 Fabric mods (Jade, Xaero, Continuity, Fabric API)
		if (!rt.nativeClasses.has("it/unimi/dsi/fastutil/ints/Int2ObjectMap")) {
			rt.registerNativeClass("it/unimi/dsi/fastutil/ints/Int2ObjectMap", {
				superName: "java/lang/Object",
				isInterface: true,
				interfaces: ["java/util/Map"],
				methods: {}
			});
		}
		if (!rt.nativeClasses.has("it/unimi/dsi/fastutil/ints/Int2ObjectOpenHashMap")) {
			rt.registerNativeClass("it/unimi/dsi/fastutil/ints/Int2ObjectOpenHashMap", {
				superName: "java/util/LinkedHashMap",
				interfaces: ["it/unimi/dsi/fastutil/ints/Int2ObjectMap", "java/util/Map"],
				methods: {
					"<init>()V": function () { this._entries = []; this._defRet = null; },
					"<init>(I)V": function () { this._entries = []; this._defRet = null; },
					"<init>(IF)V": function () { this._entries = []; this._defRet = null; },
					"defaultReturnValue(Ljava/lang/Object;)V": function (v) { this._defRet = v; },
					"defaultReturnValue()Ljava/lang/Object;": function () { return this._defRet !== undefined ? this._defRet : null; },
					"get(I)Ljava/lang/Object;": function (k) {
						const v = rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [COMPILED_HELPERS.boxInt(k)]);
						return v != null ? v : (this._defRet !== undefined ? this._defRet : null);
					},
					"put(ILjava/lang/Object;)Ljava/lang/Object;": function (k, v) {
						const old = rt.invokeVirtual(this, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [COMPILED_HELPERS.boxInt(k), v]);
						return old != null ? old : (this._defRet !== undefined ? this._defRet : null);
					},
					"remove(I)Ljava/lang/Object;": function (k) {
						const old = rt.invokeVirtual(this, "remove", "(Ljava/lang/Object;)Ljava/lang/Object;", [COMPILED_HELPERS.boxInt(k)]);
						return old != null ? old : (this._defRet !== undefined ? this._defRet : null);
					},
					"containsKey(I)Z": function (k) {
						return rt.invokeVirtual(this, "containsKey", "(Ljava/lang/Object;)Z", [COMPILED_HELPERS.boxInt(k)]) ? 1 : 0;
					},
					"computeIfAbsent(ILjava/util/function/IntFunction;)Ljava/lang/Object;": function (k, fn) {
						const bk = COMPILED_HELPERS.boxInt(k);
						if (rt.invokeVirtual(this, "containsKey", "(Ljava/lang/Object;)Z", [bk])) {
							return rt.invokeVirtual(this, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [bk]);
						}
						const v = rt.invokeInterface(fn, "java/util/function/IntFunction", "apply", "(I)Ljava/lang/Object;", [k | 0]);
						if (v != null) rt.invokeVirtual(this, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [bk, v]);
						return v;
					}
				}
			});
		}
		if (!rt.nativeClasses.has("it/unimi/dsi/fastutil/objects/Reference2ReferenceOpenHashMap")) {
			rt.registerNativeClass("it/unimi/dsi/fastutil/objects/Reference2ReferenceOpenHashMap", {
				superName: "java/util/LinkedHashMap",
				interfaces: ["java/util/Map"],
				methods: {
					"<init>()V": function () { this._entries = []; },
					"<init>(I)V": function () { this._entries = []; },
					"<init>(IF)V": function () { this._entries = []; },
					"<init>(Ljava/util/Map;)V": function (m) { this._entries = []; if (m) rt.invokeVirtual(this, "putAll", "(Ljava/util/Map;)V", [m]); }
				}
			});
		}
		if (!rt.nativeClasses.has("it/unimi/dsi/fastutil/objects/ObjectArrayList")) {
			rt.registerNativeClass("it/unimi/dsi/fastutil/objects/ObjectArrayList", {
				superName: "java/util/ArrayList",
				interfaces: ["java/util/List", "java/util/Collection", "java/lang/Iterable"],
				methods: {
					"<init>()V": function () { const a = []; this._items = a; this._arr = a; },
					"<init>(I)V": function () { const a = []; this._items = a; this._arr = a; },
					"<init>(Ljava/util/Collection;)V": function (c) {
						const a = []; this._items = a; this._arr = a;
						if (c) rt.invokeVirtual(this, "addAll", "(Ljava/util/Collection;)Z", [c]);
					},
					"<init>([Ljava/lang/Object;)V": function (arr) {
						const a = arr ? Array.from(arr) : []; this._items = a; this._arr = a;
					}
				}
			});
		}
		if (!rt.nativeClasses.has("it/unimi/dsi/fastutil/ints/IntOpenHashSet")) {
			rt.registerNativeClass("it/unimi/dsi/fastutil/ints/IntOpenHashSet", {
				superName: "java/lang/Object",
				methods: {
					"<init>()V": function () { this._set = new Set(); },
					"<init>(I)V": function () { this._set = new Set(); },
					"add(I)Z": function (v) { if (!this._set) this._set = new Set(); const k = v | 0; if (this._set.has(k)) return 0; this._set.add(k); return 1; },
					"contains(I)Z": function (v) { return (this._set && this._set.has(v | 0)) ? 1 : 0; },
					"remove(I)Z": function (v) { return (this._set && this._set.delete(v | 0)) ? 1 : 0; },
					"size()I": function () { return this._set ? (this._set.size | 0) : 0; },
					"isEmpty()Z": function () { return (!this._set || this._set.size === 0) ? 1 : 0; },
					"clear()V": function () { if (this._set) this._set.clear(); }
				}
			});
		}
		if (!rt.nativeClasses.has("it/unimi/dsi/fastutil/ints/IntArrayList")) {
			rt.registerNativeClass("it/unimi/dsi/fastutil/ints/IntArrayList", {
				superName: "java/lang/Object",
				methods: {
					"<init>()V": function () { this._arr = []; },
					"<init>(I)V": function () { this._arr = []; },
					"add(I)Z": function (v) { if (!this._arr) this._arr = []; this._arr.push(v | 0); return 1; },
					"getInt(I)I": function (i) { return (this._arr ? this._arr[i | 0] : 0) | 0; },
					"set(II)I": function (i, v) { if (!this._arr) this._arr = []; const o = this._arr[i | 0] | 0; this._arr[i | 0] = v | 0; return o; },
					"size()I": function () { return (this._arr ? this._arr.length : 0) | 0; },
					"isEmpty()Z": function () { return (!this._arr || this._arr.length === 0) ? 1 : 0; },
					"clear()V": function () { this._arr = []; },
					"toIntArray()[I": function () {
						const src = this._arr || [];
						const out = rt._newPrimitiveArray(10, src.length);
						for (let i = 0; i < src.length; i++) out[i] = src[i] | 0;
						return out;
					}
				}
			});
		}
	}

	function installFunctionalCombinators(rt) {
		// java/util/function/Function, UnaryOperator, Predicate, Consumer combinators
		const identityFn = {
			__cls: "java/util/function/Function",
			__interfaces: ["java/util/function/Function"],
			__samMethodMap: {
				"apply(Ljava/lang/Object;)Ljava/lang/Object;": function (x) { return x; },
				"apply": function (x) { return x; }
			}
		};
		rt.registerNativeClass("java/util/function/Function", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"identity()Ljava/util/function/Function;": function () { return identityFn; },
				"identity": function () { return identityFn; },
				"andThen(Ljava/util/function/Function;)Ljava/util/function/Function;": function (after) {
					const self = this;
					const fn = function (x) {
						const mid = rt.invokeInterface(self, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [x]);
						return rt.invokeInterface(after, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [mid]);
					};
					return { __cls: "java/util/function/Function", __interfaces: ["java/util/function/Function"], __samMethodMap: { "apply(Ljava/lang/Object;)Ljava/lang/Object;": fn, "apply": fn } };
				},
				"compose(Ljava/util/function/Function;)Ljava/util/function/Function;": function (before) {
					const self = this;
					const fn = function (x) {
						const mid = rt.invokeInterface(before, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [x]);
						return rt.invokeInterface(self, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [mid]);
					};
					return { __cls: "java/util/function/Function", __interfaces: ["java/util/function/Function"], __samMethodMap: { "apply(Ljava/lang/Object;)Ljava/lang/Object;": fn, "apply": fn } };
				}
			}
		});
		rt.registerNativeClass("java/util/function/UnaryOperator", {
			superName: "java/lang/Object",
			isInterface: true,
			interfaces: ["java/util/function/Function"],
			methods: {
				"identity()Ljava/util/function/UnaryOperator;": function () { return identityFn; }
			}
		});
		rt.registerNativeClass("java/util/function/Predicate", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"and(Ljava/util/function/Predicate;)Ljava/util/function/Predicate;": function (other) {
					const self = this;
					const fn = function (x) {
						return (rt.invokeInterface(self, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", [x])
							&& rt.invokeInterface(other, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", [x])) ? 1 : 0;
					};
					return { __cls: "java/util/function/Predicate", __interfaces: ["java/util/function/Predicate"], __samMethodMap: { "test(Ljava/lang/Object;)Z": fn, "test": fn } };
				},
				"or(Ljava/util/function/Predicate;)Ljava/util/function/Predicate;": function (other) {
					const self = this;
					const fn = function (x) {
						return (rt.invokeInterface(self, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", [x])
							|| rt.invokeInterface(other, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", [x])) ? 1 : 0;
					};
					return { __cls: "java/util/function/Predicate", __interfaces: ["java/util/function/Predicate"], __samMethodMap: { "test(Ljava/lang/Object;)Z": fn, "test": fn } };
				},
				"negate()Ljava/util/function/Predicate;": function () {
					const self = this;
					const fn = function (x) {
						return rt.invokeInterface(self, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", [x]) ? 0 : 1;
					};
					return { __cls: "java/util/function/Predicate", __interfaces: ["java/util/function/Predicate"], __samMethodMap: { "test(Ljava/lang/Object;)Z": fn, "test": fn } };
				},
				"isEqual(Ljava/lang/Object;)Ljava/util/function/Predicate;": function (target) {
					const fn = function (x) {
						return rt.invokeStatic("java/util/Objects", "equals", "(Ljava/lang/Object;Ljava/lang/Object;)Z", [target, x]) ? 1 : 0;
					};
					return { __cls: "java/util/function/Predicate", __interfaces: ["java/util/function/Predicate"], __samMethodMap: { "test(Ljava/lang/Object;)Z": fn, "test": fn } };
				}
			}
		});
		rt.registerNativeClass("java/util/function/Consumer", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"andThen(Ljava/util/function/Consumer;)Ljava/util/function/Consumer;": function (after) {
					const self = this;
					const fn = function (x) {
						rt.invokeInterface(self, "java/util/function/Consumer", "accept", "(Ljava/lang/Object;)V", [x]);
						rt.invokeInterface(after, "java/util/function/Consumer", "accept", "(Ljava/lang/Object;)V", [x]);
					};
					return { __cls: "java/util/function/Consumer", __interfaces: ["java/util/function/Consumer"], __samMethodMap: { "accept(Ljava/lang/Object;)V": fn, "accept": fn } };
				}
			}
		});
	}

	function installPostBridgeCompat(rt) {
		rt.__postBridgeCompatInstalled = true;
		const prevDefer = rt._deferInvalidate;
		rt._deferInvalidate = true;
		try {
		// Re-install runtime-aware reflection on java/lang/Class so definedClasses & pendingClassBuffers are visible
		rt.registerNativeClass("java/lang/Class", {
			superName: "java/lang/Object",
			interfaces: ["java/io/Serializable", "java/lang/reflect/Type", "java/lang/reflect/AnnotatedElement", "java/lang/reflect/GenericDeclaration"],
			methods: buildJavaLangClassMethods(rt)
		});

		// Ensure Optional.orElseThrow() throws when empty & supports Supplier overload
		rt.registerNativeClass("java/util/Optional", {
			methods: {
				"orElseThrow()Ljava/lang/Object;": function () {
					const v = this._value !== undefined ? this._value : this._val;
					if (v == null) throw rt.makeException("java/util/NoSuchElementException", "No value present");
					return v;
				},
				"orElseThrow(Ljava/util/function/Supplier;)Ljava/lang/Object;": function (sup) {
					const v = this._value !== undefined ? this._value : this._val;
					if (v != null) return v;
					const ex = sup ? rt.invokeInterface(sup, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", EMPTY_ARGS) : null;
					throw ex || rt.makeException("java/util/NoSuchElementException", "No value present");
				}
			}
		});

		// Ensure IntStream.boxed() / mapToObj / asLongStream / asDoubleStream & LongStream/DoubleStream survive bridge override
		const makeLongStream = function (vals) { return { __cls: "java/util/stream/LongStream", _items: vals, _arr: vals }; };
		const makeDoubleStream = function (vals) { return { __cls: "java/util/stream/DoubleStream", _items: vals, _arr: vals }; };
		rt.registerNativeClass("java/util/stream/IntStream", {
			methods: {
				"boxed()Ljava/util/stream/Stream;": function () {
					const src = this._nums || this._items || this._arr || [];
					const arr = rt._newObjectArray("java/lang/Integer", src.length);
					for (let i = 0; i < src.length; i++) arr[i] = rt._boxInt(src[i]);
					return rt.invokeStatic("java/util/stream/Stream", "of", "([Ljava/lang/Object;)Ljava/util/stream/Stream;", [arr]);
				},
				"mapToObj(Ljava/util/function/IntFunction;)Ljava/util/stream/Stream;": function (fn) {
					const src = this._nums || this._items || this._arr || [];
					const arr = rt._newObjectArray("java/lang/Object", src.length);
					const fast = fn && typeof fn.__jsCallable === "function" ? fn.__jsCallable : null;
					if (fast) {
						for (let i = 0; i < src.length; i++) arr[i] = fast.call(fn, src[i] | 0);
					} else {
						for (let i = 0; i < src.length; i++) arr[i] = rt.invokeInterface(fn, "java/util/function/IntFunction", "apply", "(I)Ljava/lang/Object;", [src[i] | 0]);
					}
					return rt.invokeStatic("java/util/stream/Stream", "of", "([Ljava/lang/Object;)Ljava/util/stream/Stream;", [arr]);
				},
				"asLongStream()Ljava/util/stream/LongStream;": function () {
					const src = this._nums || this._items || this._arr || [];
					const out = new Array(src.length);
					for (let i = 0; i < src.length; i++) out[i] = BigInt(src[i] | 0);
					return makeLongStream(out);
				},
				"asDoubleStream()Ljava/util/stream/DoubleStream;": function () {
					const src = this._nums || this._items || this._arr || [];
					const out = new Array(src.length);
					for (let i = 0; i < src.length; i++) out[i] = Number(src[i] | 0);
					return makeDoubleStream(out);
				}
			}
		});
		if (!rt.nativeClasses.has("java/util/stream/LongStream")) {
			rt.registerNativeClass("java/util/stream/LongStream", {
				superName: "java/lang/Object",
				isInterface: true,
				methods: {
					"empty()Ljava/util/stream/LongStream;": function () { return makeLongStream([]); },
					"of(J)Ljava/util/stream/LongStream;": function (v) { return makeLongStream([BigInt.asIntN(64, v)]); },
					"range(JJ)Ljava/util/stream/LongStream;": function (s, e) { const o = []; for (let i = s; i < e; i++) o.push(i); return makeLongStream(o); },
					"boxed()Ljava/util/stream/Stream;": function () {
						const src = this._items || this._arr || [];
						const arr = rt._newObjectArray("java/lang/Long", src.length);
						for (let i = 0; i < src.length; i++) arr[i] = rt._boxLong(src[i]);
						return rt.invokeStatic("java/util/stream/Stream", "of", "([Ljava/lang/Object;)Ljava/util/stream/Stream;", [arr]);
					},
					"sum()J": function () { let s = 0n; const src = this._items || this._arr || []; for (let i = 0; i < src.length; i++) s += src[i]; return BigInt.asIntN(64, s); },
					"count()J": function () { return BigInt((this._items || this._arr || []).length); },
					"toArray()[J": function () {
						const src = this._items || this._arr || [];
						const out = rt._newPrimitiveArray(11, src.length);
						for (let i = 0; i < src.length; i++) out[i] = src[i];
						return out;
					}
				}
			});
		}
		if (!rt.nativeClasses.has("java/util/stream/DoubleStream")) {
			rt.registerNativeClass("java/util/stream/DoubleStream", {
				superName: "java/lang/Object",
				isInterface: true,
				methods: {
					"empty()Ljava/util/stream/DoubleStream;": function () { return makeDoubleStream([]); },
					"of(D)Ljava/util/stream/DoubleStream;": function (v) { return makeDoubleStream([Number(v)]); },
					"boxed()Ljava/util/stream/Stream;": function () {
						const src = this._items || this._arr || [];
						const arr = rt._newObjectArray("java/lang/Double", src.length);
						for (let i = 0; i < src.length; i++) arr[i] = rt._boxDouble(src[i]);
						return rt.invokeStatic("java/util/stream/Stream", "of", "([Ljava/lang/Object;)Ljava/util/stream/Stream;", [arr]);
					},
					"sum()D": function () { let s = 0; const src = this._items || this._arr || []; for (let i = 0; i < src.length; i++) s += src[i]; return s; },
					"count()J": function () { return BigInt((this._items || this._arr || []).length); },
					"toArray()[D": function () {
						const src = this._items || this._arr || [];
						const out = rt._newPrimitiveArray(7, src.length);
						for (let i = 0; i < src.length; i++) out[i] = src[i];
						return out;
					}
				}
			});
		}

		// Ensure Function.identity / Predicate / Consumer combinators survive bridge re-registration
		installFunctionalCombinators(rt);

		// Augment java/util/stream/Collectors with 3-arg and 4-arg toMap + toCollection
		function makeToMapCollector(kFn, vFn, mergeFn, mapSup) {
			const kFast = kFn && typeof kFn.__jsCallable === "function" ? kFn.__jsCallable : null;
			const vFast = vFn && typeof vFn.__jsCallable === "function" ? vFn.__jsCallable : null;
			const mFast = mergeFn && typeof mergeFn.__jsCallable === "function" ? mergeFn.__jsCallable : null;
			return {
				__cls: "java/util/stream/Collector",
				_collect: function (items) {
					const m = mapSup
						? rt.invokeInterface(mapSup, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", EMPTY_ARGS)
						: rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
					for (let i = 0; i < items.length; i++) {
						const item = items[i];
						const k = kFast ? kFast.call(kFn, item) : rt.invokeInterface(kFn, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [item]);
						let v = vFast ? vFast.call(vFn, item) : rt.invokeInterface(vFn, "java/util/function/Function", "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [item]);
						if (mergeFn && rt.invokeInterface(m, "java/util/Map", "containsKey", "(Ljava/lang/Object;)Z", [k])) {
							const old = rt.invokeInterface(m, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
							v = mFast ? mFast.call(mergeFn, old, v) : rt.invokeInterface(mergeFn, "java/util/function/BiFunction", "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [old, v]);
						}
						rt.invokeInterface(m, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, v]);
					}
					return m;
				}
			};
		}
		rt.registerNativeClass("java/util/stream/Collectors", {
			methods: {
				"toMap(Ljava/util/function/Function;Ljava/util/function/Function;Ljava/util/function/BinaryOperator;)Ljava/util/stream/Collector;": function (kFn, vFn, mergeFn) {
					return makeToMapCollector(kFn, vFn, mergeFn, null);
				},
				"toMap(Ljava/util/function/Function;Ljava/util/function/Function;Ljava/util/function/BinaryOperator;Ljava/util/function/Supplier;)Ljava/util/stream/Collector;": function (kFn, vFn, mergeFn, mapSup) {
					return makeToMapCollector(kFn, vFn, mergeFn, mapSup);
				},
				"toCollection(Ljava/util/function/Supplier;)Ljava/util/stream/Collector;": function (colSup) {
					return {
						__cls: "java/util/stream/Collector",
						_collect: function (items) {
							const col = rt.invokeInterface(colSup, "java/util/function/Supplier", "get", "()Ljava/lang/Object;", EMPTY_ARGS);
							for (let i = 0; i < items.length; i++) {
								rt.invokeInterface(col, "java/util/Collection", "add", "(Ljava/lang/Object;)Z", [items[i]]);
							}
							return col;
						}
					};
				}
			}
		});

		// Augment Fabric Event / EventFactory / ClientTickEvents (26.3 Mojmap renames & phased events)
		const fabricEventCls = rt.nativeClasses.get("net/fabricmc/fabric/api/event/Event");
		if (fabricEventCls) {
			const defPhase = rt.nativeClasses.has("net/minecraft/resources/Identifier")
				? rt.invokeStatic("net/minecraft/resources/Identifier", "fromNamespaceAndPath", "(Ljava/lang/String;Ljava/lang/String;)Lnet/minecraft/resources/Identifier;", ["fabric", "default"])
				: { __cls: "net/minecraft/resources/Identifier", namespace: "fabric", path: "default" };
			rt.registerNativeClass("net/fabricmc/fabric/api/event/Event", {
				staticFields: { DEFAULT_PHASE: defPhase },
				methods: {
					"addPhaseOrdering(Lnet/minecraft/resources/Identifier;Lnet/minecraft/resources/Identifier;)V": function () {},
					"addPhaseOrdering(Lnet/minecraft/resources/ResourceLocation;Lnet/minecraft/resources/ResourceLocation;)V": function () {}
				}
			});
		}
		const fabricEfCls = rt.nativeClasses.get("net/fabricmc/fabric/api/event/EventFactory");
		if (fabricEfCls) {
			rt.registerNativeClass("net/fabricmc/fabric/api/event/EventFactory", {
				methods: {
					"createWithPhases(Ljava/lang/Class;Ljava/util/function/Function;[Lnet/minecraft/resources/Identifier;)Lnet/fabricmc/fabric/api/event/Event;": function (t, f) {
						return rt.invokeStatic("net/fabricmc/fabric/api/event/EventFactory", "createArrayBacked", "(Ljava/lang/Class;Ljava/util/function/Function;)Lnet/fabricmc/fabric/api/event/Event;", [t, f]);
					},
					"createWithPhases(Ljava/lang/Class;Ljava/util/function/Function;[Lnet/minecraft/resources/ResourceLocation;)Lnet/fabricmc/fabric/api/event/Event;": function (t, f) {
						return rt.invokeStatic("net/fabricmc/fabric/api/event/EventFactory", "createArrayBacked", "(Ljava/lang/Class;Ljava/util/function/Function;)Lnet/fabricmc/fabric/api/event/Event;", [t, f]);
					},
					"isProfilingEnabled()Z": function () { return 0; },
					"invalidate()V": function () {},
					"getHandlerName(Ljava/lang/Object;)Ljava/lang/String;": function (h) { return h ? rt._getClassName(h).replace(/\//g, ".") : "null"; }
				}
			});
		}
		const cteCls = rt.nativeClasses.get("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents");
		if (cteCls && cteCls.staticFields) {
			const patchFields = {};
			if (!cteCls.staticFields.START_LEVEL_TICK && cteCls.staticFields.START_WORLD_TICK) {
				patchFields.START_LEVEL_TICK = cteCls.staticFields.START_WORLD_TICK;
			}
			if (!cteCls.staticFields.END_LEVEL_TICK && cteCls.staticFields.END_WORLD_TICK) {
				patchFields.END_LEVEL_TICK = cteCls.staticFields.END_WORLD_TICK;
			}
			if (Object.keys(patchFields).length > 0) {
				rt.registerNativeClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents", { staticFields: patchFields });
			}
			rt.registerNativeClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$StartLevelTick", { isInterface: true });
			rt.registerNativeClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$EndLevelTick", { isInterface: true });
		}

		// Augment InputConstants$Type with 26.3 Mojmap KEYBOARD alias (renamed from KEYSYM)
		const ictCls = rt.nativeClasses.get("com/mojang/blaze3d/platform/InputConstants$Type");
		if (ictCls && ictCls.staticFields && !ictCls.staticFields.KEYBOARD && ictCls.staticFields.KEYSYM) {
			rt.registerNativeClass("com/mojang/blaze3d/platform/InputConstants$Type", {
				staticFields: { KEYBOARD: ictCls.staticFields.KEYSYM }
			});
		}

		// Preserve synthetic lambda Class objects on Object.getClass() after bridge.install()
		const objCls = rt.nativeClasses.get("java/lang/Object");
		if (objCls && objCls.methods) {
			const origGetClass = objCls.methods["getClass()Ljava/lang/Class;"];
			const lambdaAwareGetClass = function () {
				if (this && this.__lambdaSite) {
					return rt._getLambdaClassObject(this.__lambdaSite);
				}
				return origGetClass ? origGetClass.call(this) : rt.getClassObject(rt._getClassName(this));
			};
			rt.registerNativeClass("java/lang/Object", {
				methods: {
					"getClass()Ljava/lang/Class;": lambdaAwareGetClass,
					"getClass": lambdaAwareGetClass
				}
			});
		}

		// Augment Log4j LogManager with getFormatterLogger & 0-arg getLogger
		if (rt.nativeClasses.has("org/apache/logging/log4j/LogManager")) {
			rt.registerNativeClass("org/apache/logging/log4j/LogManager", {
				methods: {
					"getLogger()Lorg/apache/logging/log4j/Logger;": function () {
						return rt.invokeStatic("org/apache/logging/log4j/LogManager", "getLogger", "(Ljava/lang/String;)Lorg/apache/logging/log4j/Logger;", ["mod"]);
					},
					"getFormatterLogger(Ljava/lang/String;)Lorg/apache/logging/log4j/Logger;": function (n) {
						return rt.invokeStatic("org/apache/logging/log4j/LogManager", "getLogger", "(Ljava/lang/String;)Lorg/apache/logging/log4j/Logger;", [n]);
					},
					"getFormatterLogger(Ljava/lang/Class;)Lorg/apache/logging/log4j/Logger;": function (c) {
						return rt.invokeStatic("org/apache/logging/log4j/LogManager", "getLogger", "(Ljava/lang/Class;)Lorg/apache/logging/log4j/Logger;", [c]);
					}
				}
			});
		}

		// Minimal DFU Codec, MapCodec, DataResult, JsonOps, RecordCodecBuilder, StreamCodec, ByteBufCodecs, CustomPacketPayload
		const dummyCodec = { __cls: "com/mojang/serialization/Codec" };
		const dummyMapCodec = { __cls: "com/mojang/serialization/MapCodec" };
		const dummyDataResult = { __cls: "com/mojang/serialization/DataResult", _val: null };
		const dummyCodecMethods = {
			"xmap": function () { return dummyCodec; },
			"comapFlatMap": function () { return dummyCodec; },
			"flatXmap": function () { return dummyCodec; },
			"flatComapMap": function () { return dummyCodec; },
			"listOf": function () { return dummyCodec; },
			"sizeLimitedListOf": function () { return dummyCodec; },
			"fieldOf": function () { return dummyMapCodec; },
			"optionalFieldOf": function () { return dummyMapCodec; },
			"lenientOptionalFieldOf": function () { return dummyMapCodec; },
			"unit": function () { return dummyCodec; },
			"dispatch": function () { return dummyCodec; },
			"unboundedMap": function () { return dummyCodec; },
			"orElse": function () { return dummyCodec; },
			"withAlternative": function () { return dummyCodec; },
			"intRange": function () { return dummyCodec; },
			"doubleRange": function () { return dummyCodec; },
			"floatRange": function () { return dummyCodec; },
			"recursive": function () { return dummyCodec; },
			"either": function () { return dummyCodec; },
			"pair": function () { return dummyCodec; },
			"validate": function () { return dummyCodec; },
			"promotePartial": function () { return dummyCodec; },
			"encodeStart": function (ops, v) {
				let encoded = null;
				if (ops != null) {
					try { encoded = rt.invokeInterface(ops, "com/mojang/serialization/DynamicOps", "emptyMap", "()Ljava/lang/Object;", EMPTY_ARGS); } catch (_e) {}
					if (encoded == null) {
						try { encoded = rt.invokeInterface(ops, "com/mojang/serialization/DynamicOps", "empty", "()Ljava/lang/Object;", EMPTY_ARGS); } catch (_e) {}
					}
				}
				if (encoded == null) {
					encoded = rt.nativeClasses.has("com/google/gson/JsonObject") ? rt.newInstance("com/google/gson/JsonObject") : rt.newInstance("java/util/LinkedHashMap");
				}
				return { __cls: "com/mojang/serialization/DataResult", _val: encoded };
			},
			"encode": function (v, ops, prefix) {
				if (prefix != null) {
					return { __cls: "com/mojang/serialization/DataResult", _val: prefix };
				}
				return dummyCodecMethods.encodeStart.call(this, ops, v);
			},
			"parse": function () { return dummyDataResult; },
			"decode": function () { return dummyDataResult; },
			"mapResult": function () { return dummyCodec; },
			"withLifecycle": function () { return dummyCodec; },
			"codec": function () { return dummyCodec; },
			"forGetter": function () { return dummyMapCodec; },
			"mapEither": function () { return dummyMapCodec; }
		};
		rt.registerNativeClass("com/mojang/serialization/Codec", {
			superName: "java/lang/Object",
			isInterface: true,
			staticFields: {
				BOOL: dummyCodec, BYTE: dummyCodec, SHORT: dummyCodec, INT: dummyCodec,
				LONG: dummyCodec, FLOAT: dummyCodec, DOUBLE: dummyCodec, STRING: dummyCodec,
				BYTE_BUFFER: dummyCodec, INT_STREAM: dummyCodec, LONG_STREAM: dummyCodec, PASSTHROUGH: dummyCodec
			},
			methods: dummyCodecMethods
		});
		rt.registerNativeClass("com/mojang/serialization/MapCodec", {
			superName: "java/lang/Object",
			methods: Object.assign({}, dummyCodecMethods, {
				"codec": function () { return dummyCodec; },
				"xmap": function () { return dummyMapCodec; },
				"comapFlatMap": function () { return dummyMapCodec; },
				"flatXmap": function () { return dummyMapCodec; },
				"orElse": function () { return dummyMapCodec; },
				"forGetter": function () { return dummyMapCodec; },
				"unit": function () { return dummyMapCodec; }
			})
		});
		rt.registerNativeClass("com/mojang/serialization/DataResult", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"success": function (v) { return { __cls: "com/mojang/serialization/DataResult", _val: v }; },
				"error": function () {
					if (arguments.length === 0) {
						return rt.invokeStatic("java/util/Optional", "empty", "()Ljava/util/Optional;", EMPTY_ARGS);
					}
					return dummyDataResult;
				},
				"error()Ljava/util/Optional;": function () {
					return rt.invokeStatic("java/util/Optional", "empty", "()Ljava/util/Optional;", EMPTY_ARGS);
				},
				"isError()Z": function () { return 0; },
				"isSuccess()Z": function () { return 1; },
				"result": function () {
					return this._val != null
						? rt.invokeStatic("java/util/Optional", "of", "(Ljava/lang/Object;)Ljava/util/Optional;", [this._val])
						: rt.invokeStatic("java/util/Optional", "empty", "()Ljava/util/Optional;", EMPTY_ARGS);
				},
				"resultOrPartial": function () {
					return this._val != null
						? rt.invokeStatic("java/util/Optional", "of", "(Ljava/lang/Object;)Ljava/util/Optional;", [this._val])
						: rt.invokeStatic("java/util/Optional", "empty", "()Ljava/util/Optional;", EMPTY_ARGS);
				},
				"promotePartial": function () { return this; },
				"map": function () { return this; },
				"flatMap": function () { return this; },
				"orElse": function (d) { return this._val != null ? this._val : d; },
				"getOrThrow": function () { return this._val; }
			}
		});
		const makeOpsEmptyObj = function () {
			return rt.nativeClasses.has("com/google/gson/JsonObject")
				? rt.newInstance("com/google/gson/JsonObject")
				: rt.newInstance("java/util/LinkedHashMap");
		};
		rt.registerNativeClass("com/mojang/serialization/RecordBuilder", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"add": function (k, v) {
					if (this._entries) this._entries.push([k, v]);
					return this;
				},
				"withErrorsFrom": function () { return this; },
				"build": function (prefix) {
					const out = prefix != null ? prefix : makeOpsEmptyObj();
					return { __cls: "com/mojang/serialization/DataResult", _val: out };
				},
				"ops": function () { return jsonOpsInst; }
			}
		});
		rt.registerNativeClass("com/mojang/serialization/DynamicOps", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"mapBuilder": function () { return { __cls: "com/mojang/serialization/RecordBuilder", _entries: [] }; },
				"empty": function () { return makeOpsEmptyObj(); },
				"emptyMap": function () {
					if (this && this.__cls && this.__cls !== "com/mojang/serialization/JsonOps") {
						try {
							const es = rt.invokeStatic("java/util/stream/Stream", "empty", "()Ljava/util/stream/Stream;", EMPTY_ARGS);
							const m = rt.invokeVirtual(this, "createMap", "(Ljava/util/stream/Stream;)Ljava/lang/Object;", [es]);
							if (m != null) return m;
						} catch (_e1) {}
						try {
							const e = rt.invokeVirtual(this, "empty", "()Ljava/lang/Object;", EMPTY_ARGS);
							if (e != null) return e;
						} catch (_e2) {}
					}
					return makeOpsEmptyObj();
				},
				"emptyList": function () {
					if (this && this.__cls && this.__cls !== "com/mojang/serialization/JsonOps") {
						try {
							const es = rt.invokeStatic("java/util/stream/Stream", "empty", "()Ljava/util/stream/Stream;", EMPTY_ARGS);
							const l = rt.invokeVirtual(this, "createList", "(Ljava/util/stream/Stream;)Ljava/lang/Object;", [es]);
							if (l != null) return l;
						} catch (_e1) {}
					}
					return rt.newInstance("java/util/ArrayList");
				},
				"createString": function (s) { return s; },
				"createInt": function (v) { return v; },
				"createBoolean": function (v) { return v; },
				"createFloat": function (v) { return v; },
				"createDouble": function (v) { return v; },
				"createLong": function (v) { return v; },
				"createByte": function (v) { return v; },
				"createShort": function (v) { return v; },
				"createNumeric": function (v) { return v; }
			}
		});
		if (!rt.nativeClasses.has("net/minecraft/util/GsonHelper")) {
			rt.registerNativeClass("net/minecraft/util/GsonHelper", {
				superName: "java/lang/Object",
				methods: {
					"writeValue(Lcom/google/gson/stream/JsonWriter;Lcom/google/gson/JsonElement;Ljava/util/Comparator;)V": function (jw, elem) {
						if (!jw) return;
						let str = "{}";
						try {
							if (rt.nativeClasses.has("com/google/gson/Gson")) {
								const g = rt.newInstance("com/google/gson/Gson", EMPTY_ARGS);
								const res = rt.invokeVirtual(g, "toJson", "(Lcom/google/gson/JsonElement;)Ljava/lang/String;", [elem]);
								if (res != null) str = rt.asJsString(res);
							}
						} catch (_ge) {}
						if (jw._writer) {
							rt.invokeVirtual(jw._writer, "write", "(Ljava/lang/String;)V", [str]);
						}
					},
					"parse(Ljava/lang/String;)Lcom/google/gson/JsonObject;": function (s) {
						return rt.invokeStatic("com/google/gson/JsonParser", "parseString", "(Ljava/lang/String;)Lcom/google/gson/JsonElement;", [s]);
					},
					"parse(Ljava/io/Reader;)Lcom/google/gson/JsonObject;": function (r) {
						return rt.invokeStatic("com/google/gson/JsonParser", "parseReader", "(Ljava/io/Reader;)Lcom/google/gson/JsonElement;", [r]);
					}
				}
			});
		}
		rt.registerNativeClass("com/mojang/serialization/codecs/RecordCodecBuilder", {
			superName: "java/lang/Object",
			methods: {
				"create": function () { return dummyCodec; },
				"mapCodec": function () { return dummyMapCodec; }
			}
		});
		const jsonOpsInst = { __cls: "com/mojang/serialization/JsonOps", __interfaces: ["com/mojang/serialization/DynamicOps"] };
		rt.registerNativeClass("com/mojang/serialization/JsonOps", {
			superName: "java/lang/Object",
			interfaces: ["com/mojang/serialization/DynamicOps"],
			staticFields: { INSTANCE: jsonOpsInst, COMPRESSED: jsonOpsInst }
		});
		if (rt.nativeClasses.has("net/minecraft/resources/Identifier")) {
			rt.registerNativeClass("net/minecraft/resources/Identifier", { staticFields: { CODEC: dummyCodec } });
		}

		const dummyStreamCodec = { __cls: "net/minecraft/network/codec/StreamCodec" };
		rt.registerNativeClass("net/minecraft/network/codec/StreamCodec", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"of": function () { return dummyStreamCodec; },
				"ofMember": function () { return dummyStreamCodec; },
				"unit": function () { return dummyStreamCodec; },
				"composite": function () { return dummyStreamCodec; },
				"recursive": function () { return dummyStreamCodec; },
				"map": function () { return dummyStreamCodec; },
				"apply": function () { return dummyStreamCodec; },
				"dispatch": function () { return dummyStreamCodec; },
				"cast": function () { return dummyStreamCodec; },
				"encode": function () {},
				"decode": function () { return null; }
			}
		});
		rt.registerNativeClass("net/minecraft/network/codec/ByteBufCodecs", {
			superName: "java/lang/Object",
			isInterface: true,
			staticFields: {
				BOOL: dummyStreamCodec, BYTE: dummyStreamCodec, SHORT: dummyStreamCodec, UNSIGNED_SHORT: dummyStreamCodec,
				INT: dummyStreamCodec, VAR_INT: dummyStreamCodec, OPTIONAL_VAR_INT: dummyStreamCodec,
				LONG: dummyStreamCodec, VAR_LONG: dummyStreamCodec, FLOAT: dummyStreamCodec, DOUBLE: dummyStreamCodec,
				BYTE_ARRAY: dummyStreamCodec, STRING_UTF8: dummyStreamCodec, TAG: dummyStreamCodec,
				TRUSTED_TAG: dummyStreamCodec, COMPOUND_TAG: dummyStreamCodec, TRUSTED_COMPOUND_TAG: dummyStreamCodec,
				OPTIONAL_COMPOUND_TAG: dummyStreamCodec, VECTOR3F: dummyStreamCodec, QUATERNIONF: dummyStreamCodec,
				CONTAINER_ID: dummyStreamCodec, GAME_PROFILE: dummyStreamCodec, RGB_COLOR: dummyStreamCodec,
				IDENTITY: dummyStreamCodec
			},
			methods: {
				"registry": function () { return dummyStreamCodec; },
				"holderRegistry": function () { return dummyStreamCodec; },
				"holder": function () { return dummyStreamCodec; },
				"fromCodec": function () { return dummyStreamCodec; },
				"fromCodecWithRegistries": function () { return dummyStreamCodec; },
				"fromCodecTrusted": function () { return dummyStreamCodec; },
				"fromCodecWithRegistriesTrusted": function () { return dummyStreamCodec; },
				"byteArray": function () { return dummyStreamCodec; },
				"stringUtf8": function () { return dummyStreamCodec; },
				"optional": function () { return dummyStreamCodec; },
				"list": function () { return dummyStreamCodec; },
				"collection": function () { return dummyStreamCodec; },
				"map": function () { return dummyStreamCodec; },
				"either": function () { return dummyStreamCodec; },
				"idMapper": function () { return dummyStreamCodec; },
				"varInt": function () { return dummyStreamCodec; }
			}
		});
		rt.registerNativeClass("net/minecraft/network/protocol/common/custom/CustomPacketPayload", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"codec": function () { return dummyStreamCodec; },
				"codec(Lnet/minecraft/network/codec/StreamMemberEncoder;Lnet/minecraft/network/codec/StreamDecoder;)Lnet/minecraft/network/codec/StreamCodec;": function () { return dummyStreamCodec; },
				"codec(Lnet/minecraft/network/codec/StreamMemberEncoder;Lnet/minecraft/network/codec/StreamDecoder;I)Lnet/minecraft/network/codec/StreamCodec;": function () { return dummyStreamCodec; }
			}
		});
		rt.registerNativeClass("net/minecraft/network/protocol/common/custom/CustomPacketPayload$Type", {
			superName: "java/lang/Record",
			methods: {
				"<init>(Lnet/minecraft/resources/Identifier;)V": function (id) { this.id = id; },
				"<init>(Lnet/minecraft/resources/ResourceLocation;)V": function (id) { this.id = id; },
				"id()Lnet/minecraft/resources/Identifier;": function () { return this.id; },
				"equals(Ljava/lang/Object;)Z": function (o) {
					return (o && o.__cls === "net/minecraft/network/protocol/common/custom/CustomPacketPayload$Type"
						&& rt.invokeStatic("java/util/Objects", "equals", "(Ljava/lang/Object;Ljava/lang/Object;)Z", [this.id, o.id])) ? 1 : 0;
				},
				"hashCode()I": function () { return rt.invokeStatic("java/util/Objects", "hashCode", "(Ljava/lang/Object;)I", [this.id]) | 0; }
			}
		});
		rt.registerNativeClass("io/netty/buffer/ByteBufUtil", {
			superName: "java/lang/Object",
			methods: {
				"utf8MaxBytes(Ljava/lang/CharSequence;)I": function (cs) { return (rt.asJsString(cs).length * 3) | 0; },
				"utf8MaxBytes(I)I": function (n) { return ((n | 0) * 3) | 0; },
				"getBytes(Lio/netty/buffer/ByteBuf;)[B": function () { return rt._newPrimitiveArray(8, 0); }
			}
		});
		rt.registerNativeClass("net/minecraft/network/VarInt", {
			superName: "java/lang/Object",
			methods: {
				"getByteSize(I)I": function (v) {
					const u = v >>> 0;
					for (let i = 1; i < 5; i++) {
						if ((u & (0xFFFFFFFF << (i * 7))) === 0) return i;
					}
					return 5;
				}
			}
		});
		rt.registerNativeClass("net/fabricmc/fabric/mixin/attachment/ClientboundCustomPayloadPacketAccessor", {
			superName: "java/lang/Object",
			isInterface: true,
			methods: {
				"getMaxPayloadSize()I": function () { return 1048576; }
			}
		});

		// Minimal MC Registry / DefaultedRegistry / BuiltInRegistries & NBT shims
		function makeRegistryObj(name) {
			return {
				__cls: "net/minecraft/core/DefaultedRegistry",
				_regName: name,
				_map: rt.newInstance("java/util/LinkedHashMap", EMPTY_ARGS)
			};
		}
		const regMethods = {
			"keySet()Ljava/util/Set;": function () {
				return this._map ? rt.invokeInterface(this._map, "java/util/Map", "keySet", "()Ljava/util/Set;", EMPTY_ARGS) : rt.newInstance("java/util/LinkedHashSet", EMPTY_ARGS);
			},
			"entrySet()Ljava/util/Set;": function () {
				return this._map ? rt.invokeInterface(this._map, "java/util/Map", "entrySet", "()Ljava/util/Set;", EMPTY_ARGS) : rt.newInstance("java/util/LinkedHashSet", EMPTY_ARGS);
			},
			"iterator()Ljava/util/Iterator;": function () {
				const vals = this._map ? rt.invokeInterface(this._map, "java/util/Map", "values", "()Ljava/util/Collection;", EMPTY_ARGS) : rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
				return rt.invokeInterface(vals, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
			},
			"stream()Ljava/util/stream/Stream;": function () {
				const vals = this._map ? rt.invokeInterface(this._map, "java/util/Map", "values", "()Ljava/util/Collection;", EMPTY_ARGS) : rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
				return rt.invokeInterface(vals, "java/util/Collection", "stream", "()Ljava/util/stream/Stream;", EMPTY_ARGS);
			},
			"get(Lnet/minecraft/resources/Identifier;)Ljava/lang/Object;": function (k) {
				return this._map ? rt.invokeInterface(this._map, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]) : null;
			},
			"getValue(Lnet/minecraft/resources/Identifier;)Ljava/lang/Object;": function (k) {
				return this._map ? rt.invokeInterface(this._map, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]) : null;
			},
			"getOptional(Lnet/minecraft/resources/Identifier;)Ljava/util/Optional;": function (k) {
				const v = this._map ? rt.invokeInterface(this._map, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]) : null;
				return rt.invokeStatic("java/util/Optional", "ofNullable", "(Ljava/lang/Object;)Ljava/util/Optional;", [v]);
			},
			"getKey(Ljava/lang/Object;)Lnet/minecraft/resources/Identifier;": function () { return null; },
			"containsKey(Lnet/minecraft/resources/Identifier;)Z": function (k) {
				return (this._map && rt.invokeInterface(this._map, "java/util/Map", "containsKey", "(Ljava/lang/Object;)Z", [k])) ? 1 : 0;
			},
			"size()I": function () { return this._map ? (rt.invokeInterface(this._map, "java/util/Map", "size", "()I", EMPTY_ARGS) | 0) : 0; },
			"byNameCodec()Lcom/mojang/serialization/Codec;": function () { return dummyCodec; },
			"register(Lnet/minecraft/core/Registry;Lnet/minecraft/resources/Identifier;Ljava/lang/Object;)Ljava/lang/Object;": function (reg, id, val) {
				if (reg && reg._map) rt.invokeInterface(reg._map, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [id, val]);
				return val;
			},
			"register(Lnet/minecraft/core/Registry;Ljava/lang/String;Ljava/lang/Object;)Ljava/lang/Object;": function (reg, id, val) {
				if (reg && reg._map) rt.invokeInterface(reg._map, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [id, val]);
				return val;
			}
		};
		if (!rt.nativeClasses.has("net/minecraft/core/Registry")) {
			rt.registerNativeClass("net/minecraft/core/Registry", {
				superName: "java/lang/Object",
				isInterface: true,
				interfaces: ["java/lang/Iterable"],
				methods: regMethods
			});
		}
		if (!rt.nativeClasses.has("net/minecraft/core/DefaultedRegistry")) {
			rt.registerNativeClass("net/minecraft/core/DefaultedRegistry", {
				superName: "java/lang/Object",
				isInterface: true,
				interfaces: ["net/minecraft/core/Registry", "java/lang/Iterable"],
				methods: regMethods
			});
		}
		const existingBuiltIn = rt.nativeClasses.get("net/minecraft/core/registries/BuiltInRegistries");
		const builtInRegKeys = [
			"REGISTRY", "ITEM", "BLOCK", "FLUID", "ENTITY_TYPE", "BLOCK_ENTITY_TYPE",
			"MOB_EFFECT", "SOUND_EVENT", "POTION", "PARTICLE_TYPE", "MENU", "RECIPE_TYPE",
			"RECIPE_SERIALIZER", "ATTRIBUTE", "DATA_COMPONENT_TYPE", "CREATIVE_MODE_TAB",
			"CUSTOM_STAT", "VILLAGER_PROFESSION", "VILLAGER_TYPE", "ENCHANTMENT",
			"CONSUME_EFFECT_TYPE", "LOOT_POOL_ENTRY_TYPE", "LOOT_FUNCTION_TYPE", "LOOT_CONDITION_TYPE"
		];
		if (existingBuiltIn && existingBuiltIn.staticFields) {
			for (const rk of builtInRegKeys) {
				if (existingBuiltIn.staticFields[rk] === undefined) {
					existingBuiltIn.staticFields[rk] = makeRegistryObj(rk);
				}
			}
		} else {
			const builtInRegFields = {};
			for (const rk of builtInRegKeys) {
				builtInRegFields[rk] = makeRegistryObj(rk);
			}
			rt.registerNativeClass("net/minecraft/core/registries/BuiltInRegistries", {
				superName: "java/lang/Object",
				staticFields: builtInRegFields,
				methods: {}
			});
		}
		rt.registerNativeClass("net/minecraft/nbt/Tag", { superName: "java/lang/Object", isInterface: true, methods: {} });
		rt.registerNativeClass("net/minecraft/nbt/CompoundTag", {
			superName: "java/lang/Object",
			interfaces: ["net/minecraft/nbt/Tag"],
			ctor: function () { this._tags = Object.create(null); },
			methods: {
				"<init>()V": function () { this._tags = Object.create(null); },
				"put(Ljava/lang/String;Lnet/minecraft/nbt/Tag;)Lnet/minecraft/nbt/Tag;": function (k, v) { if (!this._tags) this._tags = Object.create(null); const s = rt.asJsString(k); const o = this._tags[s] || null; this._tags[s] = v; return o; },
				"putString(Ljava/lang/String;Ljava/lang/String;)V": function (k, v) { if (!this._tags) this._tags = Object.create(null); this._tags[rt.asJsString(k)] = rt.asJsString(v); },
				"putInt(Ljava/lang/String;I)V": function (k, v) { if (!this._tags) this._tags = Object.create(null); this._tags[rt.asJsString(k)] = v | 0; },
				"putBoolean(Ljava/lang/String;Z)V": function (k, v) { if (!this._tags) this._tags = Object.create(null); this._tags[rt.asJsString(k)] = !!v; },
				"contains(Ljava/lang/String;)Z": function (k) { return (this._tags && Object.prototype.hasOwnProperty.call(this._tags, rt.asJsString(k))) ? 1 : 0; },
				"isEmpty()Z": function () { return (!this._tags || Object.keys(this._tags).length === 0) ? 1 : 0; },
				"size()I": function () { return this._tags ? Object.keys(this._tags).length : 0; },
				"copy()Lnet/minecraft/nbt/CompoundTag;": function () { return { __cls: "net/minecraft/nbt/CompoundTag", _tags: Object.assign(Object.create(null), this._tags || {}) }; },
				"toString()Ljava/lang/String;": function () { return JSON.stringify(this._tags || {}); }
			}
		});
		const nbtOpsInst = { __cls: "net/minecraft/nbt/NbtOps" };
		rt.registerNativeClass("net/minecraft/nbt/NbtOps", {
			superName: "java/lang/Object",
			staticFields: { INSTANCE: nbtOpsInst },
			methods: {}
		});
		rt.registerNativeClass("net/minecraft/nbt/TagParser", {
			superName: "java/lang/Object",
			methods: {
				"parseCompoundFully(Ljava/lang/String;)Lnet/minecraft/nbt/CompoundTag;": function () { return { __cls: "net/minecraft/nbt/CompoundTag", _tags: Object.create(null) }; },
				"parseTag(Ljava/lang/String;)Lnet/minecraft/nbt/CompoundTag;": function () { return { __cls: "net/minecraft/nbt/CompoundTag", _tags: Object.create(null) }; }
			}
		});

		// Augment Fabric Loader Version / SemanticVersion / EntrypointContainer / FabricLoader
		rt.registerNativeClass("net/fabricmc/loader/api/Version", {
			isInterface: true,
			interfaces: ["java/lang/Comparable"],
			methods: {
				"compareTo(Lnet/fabricmc/loader/api/Version;)I": function (other) {
					const a = this._ver || "0.0.0";
					const b = other ? (other._ver || rt.asJsString(rt.invokeInterface(other, "net/fabricmc/loader/api/Version", "getFriendlyString", "()Ljava/lang/String;", EMPTY_ARGS))) : "0.0.0";
					return compareSemVerStrings(a, b);
				},
				"compareTo(Ljava/lang/Object;)I": function (other) {
					return rt.invokeInterface(this, "net/fabricmc/loader/api/Version", "compareTo", "(Lnet/fabricmc/loader/api/Version;)I", [other]);
				}
			}
		});
		rt.registerNativeClass("net/fabricmc/loader/api/SemanticVersion", {
			isInterface: true,
			interfaces: ["net/fabricmc/loader/api/Version", "java/lang/Comparable"],
			methods: {
				"parse(Ljava/lang/String;)Lnet/fabricmc/loader/api/SemanticVersion;": function (s) {
					return { __cls: "net/fabricmc/loader/api/SemanticVersion", _ver: rt.asJsString(s) };
				},
				"getFriendlyString()Ljava/lang/String;": function () { return this._ver || "0.0.0"; },
				"toString()Ljava/lang/String;": function () { return this._ver || "0.0.0"; }
			}
		});
		rt.registerNativeClass("net/fabricmc/loader/api/entrypoint/EntrypointContainer", {
			isInterface: true,
			methods: {
				"getProvider()Lnet/fabricmc/loader/api/ModContainer;": function () { return this._provider; },
				"getEntrypoint()Ljava/lang/Object;": function () {
					if (!this._resolved) {
						this._resolved = true;
						const spec = this._spec || "";
						const parts = spec.split("::");
						const cn = parts[0].replace(/\./g, "/");
						const inst = rt.newInstance(cn);
						rt.invokeSpecial(inst, cn, "<init>", "()V", EMPTY_ARGS);
						this._instance = inst;
					}
					return this._instance;
				}
			}
		});
		if (rt.nativeClasses.has("net/fabricmc/loader/api/FabricLoader")) {
			rt.registerNativeClass("net/fabricmc/loader/api/FabricLoader", {
				methods: {
					"getEntrypointContainers(Ljava/lang/String;Ljava/lang/Class;)Ljava/util/List;": function (key, typeCls) {
						const k = rt.asJsString(key);
						const list = rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
						const entries = rt._modEntrypoints.get(k) || [];
						const targetType = typeCls ? classObjInternalName(typeCls) : "java/lang/Object";
						for (let i = 0; i < entries.length; i++) {
							const e = entries[i];
							const meta = {
								__cls: "net/fabricmc/loader/api/metadata/ModMetadata",
								_id: e.modId, _name: e.modName || e.modId, _version: e.modVersion || "1.0.0", _description: ""
							};
							const provider = { __cls: "net/fabricmc/loader/api/ModContainer", _meta: meta };
							const container = {
								__cls: "net/fabricmc/loader/api/entrypoint/EntrypointContainer",
								_provider: provider, _spec: e.spec, _resolved: false, _instance: null
							};
							try {
								const inst = rt.invokeInterface(container, "net/fabricmc/loader/api/entrypoint/EntrypointContainer", "getEntrypoint", "()Ljava/lang/Object;", EMPTY_ARGS);
								if (inst != null && (!targetType || targetType === "java/lang/Object" || rt.isInstanceOf(inst, targetType))) {
									rt.invokeVirtual(list, "add", "(Ljava/lang/Object;)Z", [container]);
								}
							} catch (_epErr) {}
						}
						return list;
					},
					"getEntrypoints(Ljava/lang/String;Ljava/lang/Class;)Ljava/util/List;": function (key, typeCls) {
						const containers = rt.invokeInterface(this, "net/fabricmc/loader/api/FabricLoader", "getEntrypointContainers", "(Ljava/lang/String;Ljava/lang/Class;)Ljava/util/List;", [key, typeCls]);
						const out = rt.newInstance("java/util/ArrayList", EMPTY_ARGS);
						const it = rt.invokeInterface(containers, "java/util/List", "iterator", "()Ljava/util/Iterator;", EMPTY_ARGS);
						while (rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", EMPTY_ARGS)) {
							const c = rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", EMPTY_ARGS);
							const ep = rt.invokeInterface(c, "net/fabricmc/loader/api/entrypoint/EntrypointContainer", "getEntrypoint", "()Ljava/lang/Object;", EMPTY_ARGS);
							rt.invokeVirtual(out, "add", "(Ljava/lang/Object;)Z", [ep]);
						}
						return out;
					}
				}
			});
		}
		} finally {
			rt._deferInvalidate = prevDefer;
			if (!prevDefer) rt._invalidateCaches();
		}
	}

	function formatJavaPrintf(rt, fmt, args) {
		let idx = 0;
		return fmt.replace(/%(?:(\d+)\$)?([-#+ 0,(]*)(?:\d+)?(?:\.(\d+))?([%sSdDxXoOfFeEgGbBcCn])/g, function (_m, pos, _flags, prec, spec) {
			if (spec === "%") return "%";
			if (spec === "n") return "\n";
			const aIdx = pos ? (parseInt(pos, 10) - 1) : idx++;
			const val = args[aIdx];
			if (spec === "s" || spec === "S") {
				const s = rt.jvmToString(val, "Ljava/lang/Object;");
				return spec === "S" ? s.toUpperCase() : s;
			}
			if (spec === "d" || spec === "x" || spec === "X" || spec === "o") {
				const num = val && typeof val === "object" && "value" in val ? val.value : val;
				const base = spec === "d" ? 10 : (spec === "o" ? 8 : 16);
				const str = typeof num === "bigint" ? num.toString(base) : (num | 0).toString(base);
				return spec === "X" ? str.toUpperCase() : str;
			}
			if (spec === "f" || spec === "F" || spec === "e" || spec === "E" || spec === "g" || spec === "G") {
				const num = Number(val && typeof val === "object" && "value" in val ? val.value : val);
				const p = prec !== undefined ? parseInt(prec, 10) : 6;
				return spec === "f" || spec === "F" ? num.toFixed(p) : num.toPrecision(Math.max(1, p));
			}
			if (spec === "b" || spec === "B") {
				const b = val != null && val !== false && val !== 0 && !(val.__cls === "java/lang/Boolean" && !val.value);
				return spec === "B" ? (b ? "TRUE" : "FALSE") : (b ? "true" : "false");
			}
			if (spec === "c" || spec === "C") {
				const ch = typeof val === "number" ? String.fromCharCode(val & 0xFFFF) : String(val);
				return spec === "C" ? ch.toUpperCase() : ch;
			}
			return rt.jvmToString(val, "Ljava/lang/Object;");
		});
	}

	function createRuntime() {
		const nativeClasses = new Map();
		const definedClasses = new Map();
		const pendingClassBuffers = new Map();
		const proxyClasses = new Map();
		const proxyClassByKey = new Map();
		const stubClasses = new Map();
		const loggedStubs = new Set();
		const aliases = new Map();
		const memberAliases = new Map(); // owner -> Map(fromName -> toName)
		const resolvedNameCache = new Map();
		const assignCache = new Map(); // src -> Map(tgt -> boolean)
		let assignCacheCount = 0;
		const modOwned = new Map(); // modId -> { classes, pending, resources, subModIds, services, mutations }
		const classObjects = new Map();
		const hooks = new Map(); // hookName -> Array<{ modId, fn }>
		const services = new Map(); // serviceDotName -> Array<implDotName>
		const resources = new Map(); // resourcePath -> Uint8Array | { comp, method, uncompSize }
		const modEntrypoints = new Map(); // entrypointKey -> Array<{ modId, modName, modVersion, spec }>
		const mods = new Map(); // modId -> { id, name, version, description }
		const annotationProxyCache = new WeakMap();
		const identityHashes = new WeakMap();
		const patchedIntrinsicClasses = new Set();
		const patchedIntrinsicCounts = new Map();
		function incPatchedIntrinsic(canonCls) {
			const c = (patchedIntrinsicCounts.get(canonCls) || 0) + 1;
			patchedIntrinsicCounts.set(canonCls, c);
			patchedIntrinsicClasses.add(canonCls);
		}
		function decPatchedIntrinsic(canonCls) {
			const c = (patchedIntrinsicCounts.get(canonCls) || 0) - 1;
			if (c <= 0) {
				patchedIntrinsicCounts.delete(canonCls);
				patchedIntrinsicClasses.delete(canonCls);
			} else {
				patchedIntrinsicCounts.set(canonCls, c);
			}
		}
		const activeICs = [];
		let systemClassLoaderObj = null;
		let nextProxyId = 0;
		let nextLambdaClassId = 0;
		let cacheEpoch = 1;
		let nextIdentityHash = 1;

		function getModOwned(modId) {
			const mid = String(modId || "");
			if (!mid) return null;
			let rec = modOwned.get(mid);
			if (!rec) {
				rec = { classes: new Set(), pending: new Set(), resources: new Set(), subModIds: new Set(), services: [], mutations: [] };
				modOwned.set(mid, rec);
			}
			return rec;
		}

		const rawMapHas = Map.prototype.has;
		const rawMapGet = Map.prototype.get;
		const rawMapSet = Map.prototype.set;

		function materializePendingClass(internalName) {
			const buf = pendingClassBuffers.get(internalName);
			if (!buf) return undefined;
			pendingClassBuffers.delete(internalName);
			const rawBytes = materializeLazyBuffer(buf);
			if (!rawBytes || rawBytes.length < 10 || rawBytes[0] !== 0xCA || rawBytes[1] !== 0xFE || rawBytes[2] !== 0xBA || rawBytes[3] !== 0xBE) {
				return undefined;
			}
			const parsed = parseClass(rawBytes);
			const ownerMod = buf && buf.modId ? buf.modId : null;
			const clsObj = rt.defineClass(parsed, true);
			if (ownerMod) {
				const mo = getModOwned(ownerMod);
				if (mo) {
					mo.pending.delete(internalName);
					mo.classes.add(parsed.name);
				}
			}
			return clsObj;
		}

		definedClasses.has = function (key) {
			return rawMapHas.call(definedClasses, key) || pendingClassBuffers.has(key);
		};
		definedClasses.get = function (key) {
			const hit = rawMapGet.call(definedClasses, key);
			if (hit !== undefined) return hit;
			if (pendingClassBuffers.has(key)) {
				return materializePendingClass(key);
			}
			return undefined;
		};

		function invalidateCaches() {
			if (rt._deferInvalidate) return;
			cacheEpoch++;
			rt._cacheEpoch = cacheEpoch;
			resolvedNameCache.clear();
			assignCache.clear();
			assignCacheCount = 0;
			if (rt._genericInfoCache && typeof rt._genericInfoCache.clear === "function") {
				rt._genericInfoCache.clear();
			}
			if (activeICs.length > 0) {
				for (let i = 0; i < activeICs.length; i++) {
					const ic = activeICs[i];
					switch (ic.t) {
						case 1:
							ic.ck = null;
							ic.cls = "";
							ic.isStr = false;
							ic.fn = null;
							ic.c1 = ""; ic.f1 = null;
							ic.c2 = ""; ic.f2 = null;
							ic.c3 = ""; ic.f3 = null;
							break;
						case 2:
							ic.fn = null;
							break;
						case 3:
							ic.sf = null;
							ic.fn = null;
							break;
						case 4:
							ic.cls = "";
							ic.fn = "";
							ic.mode = 0;
							ic.get = null;
							break;
						case 5:
							ic.cls = "";
							ic.fn = "";
							ic.mode = 0;
							ic.set = null;
							break;
						case 6:
							ic.alloc = null;
							break;
						case 7:
							ic.cls = "";
							ic.ok = 0;
							ic.isStr = false;
							break;
						case 8:
							ic.cls = "";
							ic.ok = 0;
							ic.strOk = 0;
							break;
						default:
							if ("fn" in ic) ic.fn = typeof ic.fn === "string" ? "" : null;
							if ("cls" in ic) ic.cls = "";
							if ("c1" in ic) { ic.c1 = ""; ic.f1 = null; }
							if ("c2" in ic) { ic.c2 = ""; ic.f2 = null; }
							if ("c3" in ic) { ic.c3 = ""; ic.f3 = null; }
							if ("isStr" in ic) ic.isStr = false;
							if ("sf" in ic) ic.sf = null;
							if ("alloc" in ic) ic.alloc = null;
							if ("mode" in ic) ic.mode = 0;
							if ("get" in ic) ic.get = null;
							if ("set" in ic) ic.set = null;
							if ("ck" in ic) ic.ck = null;
							if ("ok" in ic) ic.ok = 0;
							if ("strOk" in ic) ic.strOk = 0;
							break;
					}
					ic._inList = false;
				}
				activeICs.length = 0;
			}
		}

		const rt = {
			nativeClasses,
			definedClasses,
			stubClasses,
			hooks,
			mods,
			_pendingClassBuffers: pendingClassBuffers,
			_proxyClasses: proxyClasses,
			_services: services,
			_resources: resources,
			_modEntrypoints: modEntrypoints,
			_patchedIntrinsicClasses: patchedIntrinsicClasses,
			_ics: activeICs,
			_cacheEpoch: 1,
			_boolTrue: null,
			_boolFalse: null,
			_boxInt: COMPILED_HELPERS.boxInt,
			_boxLong: COMPILED_HELPERS.boxLong,
			_boxByte: COMPILED_HELPERS.boxByte,
			_boxShort: COMPILED_HELPERS.boxShort,
			_boxChar: COMPILED_HELPERS.boxChar,
			_boxFloat: COMPILED_HELPERS.boxFloat,
			_boxDouble: COMPILED_HELPERS.boxDouble,
			_deferInvalidate: false,
			compiledMethodCount: 0,
			currentModId: null,
			_modsEpoch: 0,
			__bridgeInstalled: false,

			parseMethodDescriptor,
			_invalidateCaches: invalidateCaches,

			_bindCompiledInstance(ffn, target, arity) {
				const dFn = ffn && ffn.__direct;
				if (!dFn) return null;
				const effArity = arity >= 0 ? arity : ((ffn.__directArity | 0) - 1);
				if (effArity < 0 || effArity > 6) return null;
				const selfRt = this;
				switch (effArity) {
					case 0: return function () { const s = COMPILED_HELPERS.sd; try { return dFn(selfRt, target); } catch (e) { COMPILED_HELPERS.sd = s; throw e; } };
					case 1: return function (a0) { const s = COMPILED_HELPERS.sd; try { return dFn(selfRt, target, a0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; } };
					case 2: return function (a0, a1) { const s = COMPILED_HELPERS.sd; try { return dFn(selfRt, target, a0, a1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; } };
					case 3: return function (a0, a1, a2) { const s = COMPILED_HELPERS.sd; try { return dFn(selfRt, target, a0, a1, a2); } catch (e) { COMPILED_HELPERS.sd = s; throw e; } };
					case 4: return function (a0, a1, a2, a3) { const s = COMPILED_HELPERS.sd; try { return dFn(selfRt, target, a0, a1, a2, a3); } catch (e) { COMPILED_HELPERS.sd = s; throw e; } };
					case 5: return function (a0, a1, a2, a3, a4) { const s = COMPILED_HELPERS.sd; try { return dFn(selfRt, target, a0, a1, a2, a3, a4); } catch (e) { COMPILED_HELPERS.sd = s; throw e; } };
					case 6: return function (a0, a1, a2, a3, a4, a5) { const s = COMPILED_HELPERS.sd; try { return dFn(selfRt, target, a0, a1, a2, a3, a4, a5); } catch (e) { COMPILED_HELPERS.sd = s; throw e; } };
					default: return null;
				}
			},

			_getSystemClassLoader() {
				if (!systemClassLoaderObj) {
					systemClassLoaderObj = { __cls: "java/lang/ClassLoader", _parent: null };
				}
				return systemClassLoaderObj;
			},

			_registerLazyClass(internalName, bytes, modId) {
				if (!internalName || nativeClasses.has(internalName)) return;
				const mid = modId || this.currentModId || null;
				if (bytes && !(bytes instanceof Uint8Array) && mid) {
					bytes.modId = mid;
				}
				pendingClassBuffers.set(internalName, bytes);
				stubClasses.delete(internalName);
				if (mid) {
					const mo = getModOwned(mid);
					if (mo) mo.pending.add(internalName);
				}
			},

			_registerServiceProvider(serviceName, providerName, modId) {
				if (!serviceName || !providerName) return;
				const key = String(serviceName).trim().replace(/\//g, ".");
				const impl = String(providerName).trim().replace(/\//g, ".");
				let list = services.get(key);
				if (!list) {
					list = [];
					services.set(key, list);
				}
				if (list.indexOf(impl) === -1) {
					list.push(impl);
					const mid = modId || this.currentModId || null;
					if (mid) {
						const mo = getModOwned(mid);
						if (mo) mo.services.push([key, impl]);
					}
				}
			},

			_registerResource(path, bytes, modId) {
				if (!path || !bytes) return;
				const clean = String(path).replace(/^\/+/, "");
				if (!resources.has(clean)) {
					resources.set(clean, bytes);
					const mid = modId || this.currentModId || null;
					if (mid) {
						const mo = getModOwned(mid);
						if (mo) mo.resources.add(clean);
					}
				}
			},

			_openResourceStream(path) {
				const clean = String(path || "").replace(/^\/+/, "");
				const raw = resources.get(clean);
				if (!raw) return null;
				const data = materializeLazyBuffer(raw);
				if (!data) return null;
				const signed = new Int8Array(data.length);
				for (let i = 0; i < data.length; i++) signed[i] = (data[i] << 24) >> 24;
				signed.__cls = "[B";
				signed.__elemType = "B";
				const stream = this.newInstance("java/io/ByteArrayInputStream");
				this.invokeSpecial(stream, "java/io/ByteArrayInputStream", "<init>", "([B)V", [signed]);
				return stream;
			},

			_registerModEntrypoints(modInfo, entrypointsObj) {
				if (!entrypointsObj || typeof entrypointsObj !== "object") return;
				const keys = Object.keys(entrypointsObj);
				for (let i = 0; i < keys.length; i++) {
					const k = keys[i];
					const specs = normalizeEntrypointList(entrypointsObj[k]);
					if (specs.length === 0) continue;
					let list = modEntrypoints.get(k);
					if (!list) {
						list = [];
						modEntrypoints.set(k, list);
					}
					for (let j = 0; j < specs.length; j++) {
						const spec = specs[j];
						let dup = false;
						for (let m = 0; m < list.length; m++) {
							if (list[m].modId === modInfo.id && list[m].spec === spec) { dup = true; break; }
						}
						if (!dup) {
							list.push({
								modId: modInfo.id,
								modName: modInfo.name || modInfo.id,
								modVersion: modInfo.version || "1.0.0",
								spec
							});
						}
					}
				}
			},

			_classExists(internalName) {
				const canon = this.resolveClassName(internalName);
				if (!canon) return false;
				if (canon.charCodeAt(0) === 91) {
					let dims = 0;
					while (dims < canon.length && canon.charCodeAt(dims) === 91) dims++;
					const elem = canon.slice(dims);
					if (elem.length === 1 && "ZBSCIJFD".indexOf(elem) >= 0) return true;
					if (elem.charCodeAt(0) === 76 && elem.charCodeAt(elem.length - 1) === 59) {
						return this._classExists(elem.slice(1, -1));
					}
					return false;
				}
				return nativeClasses.has(canon) || rawMapHas.call(definedClasses, canon) || pendingClassBuffers.has(canon) || proxyClasses.has(canon);
			},

			_classForDescriptor(desc) {
				if (!desc) return this.getClassObject("java/lang/Object");
				if (desc.length === 1 && "ZBSCIJFDV".indexOf(desc) >= 0) {
					return this._makePrimitiveClass(desc);
				}
				if (desc.charCodeAt(0) === 91) {
					return this.getClassObject(desc);
				}
				return this.getClassObject(descToInternalName(desc));
			},

			_makeReflectField(owner, f) {
				return {
					__cls: "java/lang/reflect/Field",
					_owner: owner,
					_name: f.name,
					_descriptor: f.descriptor || "Ljava/lang/Object;",
					_signature: f.signature || null,
					_accessFlags: f.accessFlags | 0,
					_annotations: f.annotations || [],
					_accessible: false
				};
			},

			_makeReflectMethod(owner, m) {
				return {
					__cls: "java/lang/reflect/Method",
					_owner: owner,
					_name: m.name,
					_descriptor: m.descriptor || "()V",
					_signature: m.signature || null,
					_accessFlags: m.accessFlags | 0,
					_annotations: m.annotations || [],
					_paramAnnotations: m.paramAnnotations || null,
					_annotationDefault: m.annotationDefault,
					_accessible: false
				};
			},

			_makeReflectCtor(owner, m) {
				return {
					__cls: "java/lang/reflect/Constructor",
					_owner: owner,
					_name: "<init>",
					_descriptor: m.descriptor || "()V",
					_signature: m.signature || null,
					_accessFlags: m.accessFlags | 0,
					_annotations: m.annotations || [],
					_paramAnnotations: m.paramAnnotations || null,
					_accessible: false
				};
			},

			_materializeAnnotationValue(rawVal, retDesc) {
				if (rawVal === undefined || rawVal === null) {
					return defaultValueForDesc(retDesc);
				}
				if (Array.isArray(rawVal)) {
					const arrDesc = (retDesc && retDesc.charCodeAt(0) === 91) ? retDesc : "[Ljava/lang/Object;";
					const elemDesc = arrDesc.slice(1);
					const arr = this.createArray(arrDesc, rawVal.length);
					for (let i = 0; i < rawVal.length; i++) {
						arr[i] = this._materializeAnnotationValue(rawVal[i], elemDesc);
					}
					return arr;
				}
				if (typeof rawVal === "object") {
					if (rawVal.enumType && rawVal.constName) {
						const enumClsName = descToInternalName(rawVal.enumType);
						return this.getStatic(enumClsName, rawVal.constName, rawVal.enumType);
					}
					if (rawVal.className !== undefined && rawVal.descriptor !== undefined) {
						return this._classForDescriptor(rawVal.descriptor);
					}
					if (rawVal.internalName && rawVal.values) {
						return this._createAnnotationProxy(rawVal);
					}
				}
				if (retDesc === "Z" || typeof rawVal === "boolean") return rawVal ? 1 : 0;
				if (retDesc === "C") return typeof rawVal === "string" ? rawVal.charCodeAt(0) : (rawVal & 0xFFFF);
				if (retDesc === "B") return ((rawVal | 0) << 24) >> 24;
				if (retDesc === "S") return ((rawVal | 0) << 16) >> 16;
				if (retDesc === "I") return rawVal | 0;
				if (retDesc === "J") return typeof rawVal === "bigint" ? rawVal : BigInt(rawVal | 0);
				if (retDesc === "F") return Math.fround(Number(rawVal));
				if (retDesc === "D") return Number(rawVal);
				return rawVal;
			},

			_createAnnotationProxy(annData) {
				if (!annData) return null;
				const cached = annotationProxyCache.get(annData);
				if (cached) return cached;
				const annInternal = this.resolveClassName(annData.internalName || descToInternalName(annData.type));
				const annCls = this._resolveClassNoInit(annInternal);
				const rawValues = annData.values || Object.create(null);
				const samMap = Object.create(null);
				const resolvedValues = Object.create(null);
				const self = this;

				function bindElem(mName, mDesc, rawVal) {
					const retDesc = parseMethodDescriptor(mDesc).ret;
					let computed = false;
					let cachedVal;
					const getter = function () {
						if (!computed) {
							cachedVal = self._materializeAnnotationValue(rawVal, retDesc);
							computed = true;
						}
						return cachedVal;
					};
					samMap[mName + mDesc] = getter;
					samMap[mName + self.canonicalizeDescriptor(mDesc)] = getter;
					samMap[mName] = getter;
					resolvedValues[mName] = getter;
				}

				const boundNames = new Set();
				if (annCls && annCls.parsed && annCls.parsed.methods) {
					for (let i = 0; i < annCls.parsed.methods.length; i++) {
						const m = annCls.parsed.methods[i];
						if (m.name === "<init>" || m.name === "<clinit>") continue;
						const hasExplicit = Object.prototype.hasOwnProperty.call(rawValues, m.name);
						const rawVal = hasExplicit ? rawValues[m.name] : m.annotationDefault;
						bindElem(m.name, m.descriptor, rawVal);
						boundNames.add(m.name);
					}
				}
				const extraKeys = Object.keys(rawValues);
				for (let i = 0; i < extraKeys.length; i++) {
					const k = extraKeys[i];
					if (boundNames.has(k)) continue;
					const rv = rawValues[k];
					let guessRet = "Ljava/lang/Object;";
					if (typeof rv === "string") guessRet = "Ljava/lang/String;";
					else if (typeof rv === "boolean") guessRet = "Z";
					else if (typeof rv === "number") guessRet = "I";
					else if (typeof rv === "bigint") guessRet = "J";
					bindElem(k, "()" + guessRet, rv);
				}

				const annTypeFn = function () { return self.getClassObject(annInternal); };
				const toStringFn = function () {
					const parts = [];
					const ks = Object.keys(resolvedValues);
					for (let i = 0; i < ks.length; i++) {
						parts.push(ks[i] + "=" + self.jvmToString(resolvedValues[ks[i]](), "Ljava/lang/Object;"));
					}
					return "@" + annInternal.replace(/\//g, ".") + "(" + parts.join(", ") + ")";
				};
				const equalsFn = function (other) {
					if (this === other) return 1;
					if (!other || !self.isInstanceOf(other, annInternal)) return 0;
					const ks = Object.keys(resolvedValues);
					for (let i = 0; i < ks.length; i++) {
						const k = ks[i];
						const va = resolvedValues[k]();
						const vb = other.__samMethodMap && other.__samMethodMap[k] ? other.__samMethodMap[k]() : self.invokeVirtual(other, k, "()Ljava/lang/Object;", EMPTY_ARGS);
						if (!self.invokeStatic("java/util/Objects", "equals", "(Ljava/lang/Object;Ljava/lang/Object;)Z", [va, vb])) return 0;
					}
					return 1;
				};
				const hashCodeFn = function () {
					let h = 0;
					const ks = Object.keys(resolvedValues);
					for (let i = 0; i < ks.length; i++) {
						const k = ks[i];
						const v = resolvedValues[k]();
						const vh = self.invokeStatic("java/util/Objects", "hashCode", "(Ljava/lang/Object;)I", [v]) | 0;
						h = (h + ((Math.imul(127, javaStringHashCode(k)) ^ vh) | 0)) | 0;
					}
					return h;
				};

				samMap["annotationType()Ljava/lang/Class;"] = annTypeFn;
				samMap["annotationType"] = annTypeFn;
				samMap["toString()Ljava/lang/String;"] = toStringFn;
				samMap["toString"] = toStringFn;
				samMap["equals(Ljava/lang/Object;)Z"] = equalsFn;
				samMap["equals"] = equalsFn;
				samMap["hashCode()I"] = hashCodeFn;
				samMap["hashCode"] = hashCodeFn;

				const proxy = {
					__cls: annInternal,
					__interfaces: [annInternal, "java/lang/annotation/Annotation"],
					__annotationType: annInternal,
					__samMethodMap: samMap
				};
				annotationProxyCache.set(annData, proxy);
				return proxy;
			},

			_findAnnotationOnList(annList, targetAnnInternal) {
				if (!annList || annList.length === 0) return null;
				const canonTarget = this.resolveClassName(targetAnnInternal);
				for (let i = 0; i < annList.length; i++) {
					const a = annList[i];
					if (!a || !a.visible) continue;
					if (this.resolveClassName(a.internalName || descToInternalName(a.type)) === canonTarget) {
						return this._createAnnotationProxy(a);
					}
				}
				return null;
			},

			_materializeAnnotationArray(annList) {
				const out = [];
				if (annList) {
					for (let i = 0; i < annList.length; i++) {
						if (annList[i] && annList[i].visible) {
							out.push(this._createAnnotationProxy(annList[i]));
						}
					}
				}
				const arr = this._newObjectArray("java/lang/annotation/Annotation", out.length);
				for (let i = 0; i < out.length; i++) arr[i] = out[i];
				return arr;
			},

			_isInheritedAnnotation(annInternal) {
				const annCls = this._resolveClassNoInit(annInternal);
				if (!annCls || !annCls.parsed || !annCls.parsed.annotations) return false;
				const anns = annCls.parsed.annotations;
				for (let i = 0; i < anns.length; i++) {
					if (anns[i] && anns[i].visible && (anns[i].internalName === "java/lang/annotation/Inherited")) {
						return true;
					}
				}
				return false;
			},

			_getClassAnnotation(cls, targetAnnInternal, checkInherited) {
				if (!cls) return null;
				const direct = cls.parsed ? this._findAnnotationOnList(cls.parsed.annotations, targetAnnInternal) : null;
				if (direct) return direct;
				if (!checkInherited || !cls.superName || !this._isInheritedAnnotation(targetAnnInternal)) {
					return null;
				}
				let cur = this._resolveClassNoInit(cls.superName);
				let depth = 0;
				while (cur && depth++ < 64) {
					if (cur.parsed) {
						const hit = this._findAnnotationOnList(cur.parsed.annotations, targetAnnInternal);
						if (hit) return hit;
					}
					cur = cur.superName ? this._resolveClassNoInit(cur.superName) : null;
				}
				return null;
			},

			_getAllClassAnnotations(cls, includeInherited) {
				const map = new Map();
				if (cls && cls.parsed && cls.parsed.annotations) {
					for (let i = 0; i < cls.parsed.annotations.length; i++) {
						const a = cls.parsed.annotations[i];
						if (a && a.visible) {
							const k = this.resolveClassName(a.internalName || descToInternalName(a.type));
							map.set(k, this._createAnnotationProxy(a));
						}
					}
				}
				if (includeInherited && cls && cls.superName) {
					let cur = this._resolveClassNoInit(cls.superName);
					let depth = 0;
					while (cur && depth++ < 64) {
						if (cur.parsed && cur.parsed.annotations) {
							for (let i = 0; i < cur.parsed.annotations.length; i++) {
								const a = cur.parsed.annotations[i];
								if (!a || !a.visible) continue;
								const k = this.resolveClassName(a.internalName || descToInternalName(a.type));
								if (!map.has(k) && this._isInheritedAnnotation(k)) {
									map.set(k, this._createAnnotationProxy(a));
								}
							}
						}
						cur = cur.superName ? this._resolveClassNoInit(cur.superName) : null;
					}
				}
				const vals = Array.from(map.values());
				const arr = this._newObjectArray("java/lang/annotation/Annotation", vals.length);
				for (let i = 0; i < vals.length; i++) arr[i] = vals[i];
				return arr;
			},

			_getOrCreateProxyClass(ifaceNames) {
				const key = ifaceNames.join(",");
				let pCls = proxyClassByKey.get(key);
				if (!pCls) {
					const name = "com/sun/proxy/$Proxy" + (nextProxyId++);
					pCls = {
						name,
						superName: "java/lang/reflect/Proxy",
						interfaces: ifaceNames.slice(),
						isInterface: false,
						isNative: true,
						isStub: false,
						isProxy: true,
						initState: 2,
						staticFields: Object.create(null),
						fields: Object.create(null),
						methods: Object.create(null),
						ctor: null
					};
					proxyClasses.set(name, pCls);
					proxyClassByKey.set(key, pCls);
				}
				return pCls;
			},

			_createReflectProxy(_loader, ifacesArr, handler) {
				if (!ifacesArr || !handler) {
					throw this.makeException("java/lang/NullPointerException", "Proxy.newProxyInstance requires interfaces and handler");
				}
				const ifaceNames = [];
				for (let i = 0; i < ifacesArr.length; i++) {
					const c = ifacesArr[i];
					if (c) ifaceNames.push(this.resolveClassName(classObjInternalName(c)));
				}
				const pCls = this._getOrCreateProxyClass(ifaceNames);
				return {
					__cls: pCls.name,
					__interfaces: ifaceNames,
					__proxyHandler: handler,
					__proxyInterfaces: ifaceNames,
					__methodCache: Object.create(null),
					h: handler
				};
			},

			_invokeReflectProxy(proxy, owner, name, desc, rawArgs) {
				const cacheKey = name + desc;
				let methodObj = proxy.__methodCache && proxy.__methodCache[cacheKey];
				if (!methodObj) {
					let declOwner = owner ? this.resolveClassName(owner) : "java/lang/Object";
					let mDef = null;
					if (name === "equals" && desc === "(Ljava/lang/Object;)Z") {
						declOwner = "java/lang/Object";
					} else if (name === "hashCode" && desc === "()I") {
						declOwner = "java/lang/Object";
					} else if (name === "toString" && desc === "()Ljava/lang/String;") {
						declOwner = "java/lang/Object";
					} else {
						// Search proxy interfaces (and super-interfaces) for exact method declaration
						const queue = (proxy.__proxyInterfaces || []).slice();
						if (owner) queue.push(declOwner);
						const visited = new Set();
						while (queue.length > 0 && !mDef) {
							const cn = this.resolveClassName(queue.shift());
							if (!cn || visited.has(cn)) continue;
							visited.add(cn);
							const ic = this._resolveClassNoInit(cn);
							if (ic && ic.parsed && ic.parsed.methods) {
								for (let i = 0; i < ic.parsed.methods.length; i++) {
									const pm = ic.parsed.methods[i];
									if (pm.name === name && pm.descriptor === desc) {
										declOwner = ic.name;
										mDef = pm;
										break;
									}
								}
							}
							if (!mDef && ic && ic.interfaces) {
								for (let i = 0; i < ic.interfaces.length; i++) queue.push(ic.interfaces[i]);
							}
						}
					}
					methodObj = this._makeReflectMethod(declOwner, mDef || { name, descriptor: desc, accessFlags: 0x0401, annotations: [] });
					if (proxy.__methodCache) proxy.__methodCache[cacheKey] = methodObj;
				}
				const pd = parseMethodDescriptor(desc);
				let boxedArgs = null;
				if (pd.params.length > 0) {
					boxedArgs = this._newObjectArray("java/lang/Object", pd.params.length);
					for (let i = 0; i < pd.params.length; i++) {
						boxedArgs[i] = this._adaptValue(rawArgs[i], pd.params[i], "Ljava/lang/Object;");
					}
				}
				const res = this.invokeInterface(
					proxy.__proxyHandler,
					"java/lang/reflect/InvocationHandler",
					"invoke",
					"(Ljava/lang/Object;Ljava/lang/reflect/Method;[Ljava/lang/Object;)Ljava/lang/Object;",
					[proxy, methodObj, boxedArgs]
				);
				if (pd.ret === "V") return undefined;
				return this._adaptValue(res, "Ljava/lang/Object;", pd.ret);
			},

			_identityHash(obj) {
				if (obj == null) return 0;
				if (typeof obj === "string") return javaStringHashCode(obj);
				if (typeof obj !== "object" && typeof obj !== "function") return Number(obj) | 0;
				let h = identityHashes.get(obj);
				if (h === undefined) {
					h = (Math.imul(nextIdentityHash++, 2654435761)) | 0;
					if (h === 0) h = 1;
					identityHashes.set(obj, h);
				}
				return h;
			},

			_makePrimitiveClass(primDesc) {
				const existing = classObjects.get(primDesc);
				if (existing) return existing;
				const obj = { __cls: "java/lang/Class", _internalName: primDesc, _isPrimitive: true };
				classObjects.set(primDesc, obj);
				return obj;
			},

			_getLambdaClassObject(site) {
				if (site._lambdaClassObj) return site._lambdaClassObj;
				const meta = site._lambdaMeta;
				if (!meta) return this.getClassObject("java/lang/Object");
				const synthName = meta.ownerName + "$$Lambda$" + (++nextLambdaClassId);
				const samIface = meta.samIface;
				const extraIfaces = meta.extraIfaces || [samIface];
				const samParsed = parseMethodDescriptor(meta.samDesc || "()V");
				const instParsed = parseMethodDescriptor(meta.instDesc || meta.samDesc || "()V");
				const primBoxMap = {
					Z: "Ljava/lang/Boolean;", B: "Ljava/lang/Byte;", C: "Ljava/lang/Character;",
					S: "Ljava/lang/Short;", I: "Ljava/lang/Integer;", J: "Ljava/lang/Long;",
					F: "Ljava/lang/Float;", D: "Ljava/lang/Double;"
				};
				const descToArgType = (d) => {
					if (!d || d === "V") return null;
					return this._classForDescriptor(primBoxMap[d] || d);
				};
				let resolvedArgs = null;
				const samCls = this._resolveClassNoInit(samIface);
				const samInfo = (samCls && this._getClassGenericInfo) ? this._getClassGenericInfo(samCls) : null;
				const typeParams = (samInfo && samInfo.typeParameters) ? samInfo.typeParameters : [];
				if (typeParams.length > 0) {
					let samMethodSig = (this._builtinSamSignatures && this._builtinSamSignatures[samIface]) || null;
					if (!samMethodSig && samCls && samCls.parsed && samCls.parsed.methods) {
						for (let i = 0; i < samCls.parsed.methods.length; i++) {
							const pm = samCls.parsed.methods[i];
							if (pm.name === meta.samName && pm.descriptor === meta.samDesc && pm.signature) {
								samMethodSig = pm.signature;
								break;
							}
						}
					}
					const bindings = new Map();
					if (samMethodSig && this._createSigParser) {
						const p = this._createSigParser(samMethodSig);
						const tp = p.parseTypeParameters(null, samInfo.scope);
						const gParams = [];
						if (p.peek() === 40) {
							p.advance();
							while (p.hasMore() && p.peek() !== 41) gParams.push(p.parseJavaTypeSig(tp.scope));
							if (p.peek() === 41) p.advance();
						}
						const gRet = p.hasMore() ? p.parseJavaTypeSig(tp.scope) : null;
						for (let i = 0; i < gParams.length && i < instParsed.params.length; i++) {
							const gp = gParams[i];
							if (gp && gp.__cls === "java/lang/reflect/TypeVariable" && !bindings.has(gp._name)) {
								const t = descToArgType(instParsed.params[i]);
								if (t) bindings.set(gp._name, t);
							}
						}
						if (gRet && gRet.__cls === "java/lang/reflect/TypeVariable" && !bindings.has(gRet._name)) {
							const rtArg = descToArgType(instParsed.ret);
							if (rtArg) bindings.set(gRet._name, rtArg);
						}
					}
					if (bindings.size > 0) {
						resolvedArgs = new Array(typeParams.length);
						for (let i = 0; i < typeParams.length; i++) {
							resolvedArgs[i] = bindings.get(typeParams[i]._name) || this.getClassObject("java/lang/Object");
						}
					}
				} else {
					const inferred = [];
					for (let i = 0; i < samParsed.params.length && i < instParsed.params.length; i++) {
						if (samParsed.params[i] === "Ljava/lang/Object;" && instParsed.params[i] !== "Ljava/lang/Object;") {
							const t = descToArgType(instParsed.params[i]);
							if (t) inferred.push(t);
						}
					}
					if (samParsed.ret === "Ljava/lang/Object;" && instParsed.ret !== "Ljava/lang/Object;" && instParsed.ret !== "V") {
						const rtArg = descToArgType(instParsed.ret);
						if (rtArg) inferred.push(rtArg);
					}
					if (inferred.length > 0) resolvedArgs = inferred;
				}
				const genIfaces = [];
				if (resolvedArgs && resolvedArgs.length > 0 && this._makeParameterizedType) {
					genIfaces.push(this._makeParameterizedType(this.getClassObject(samIface), resolvedArgs, null));
					for (let i = 1; i < extraIfaces.length; i++) genIfaces.push(this.getClassObject(extraIfaces[i]));
				} else {
					for (let i = 0; i < extraIfaces.length; i++) genIfaces.push(this.getClassObject(extraIfaces[i]));
				}
				const synthCls = {
					name: synthName,
					superName: "java/lang/Object",
					interfaces: extraIfaces.slice(),
					isInterface: false,
					isNative: false,
					isStub: false,
					_isSynthetic: true,
					_syntheticGenericInterfaces: genIfaces,
					initState: 2,
					staticFields: Object.create(null),
					fields: Object.create(null),
					methods: Object.create(null),
					methodDefs: Object.create(null),
					parsed: null
				};
				definedClasses.set(synthName, synthCls);
				if (this.currentModId) {
					const lMo = getModOwned(this.currentModId);
					if (lMo) lMo.classes.add(synthName);
				}
				const clsObj = this.getClassObject(synthName);
				clsObj._lambdaSite = site;
				site._lambdaClassObj = clsObj;
				return clsObj;
			},

			getClassObject(internalName) {
				const canon = this.resolveClassName(internalName);
				let obj = classObjects.get(canon);
				if (!obj) {
					obj = { __cls: "java/lang/Class", _internalName: canon, _isPrimitive: false };
					classObjects.set(canon, obj);
				}
				return obj;
			},

			registerAlias(fromName, toName) {
				const from = String(fromName).replace(/\./g, "/");
				const to = String(toName).replace(/\./g, "/");
				if (from && to && from !== to) {
					aliases.set(from, to);
					invalidateCaches();
				}
			},

			registerMemberAlias(owner, fromName, toName) {
				const ownKey = owner === "*" ? "*" : String(owner).replace(/\./g, "/");
				let map = memberAliases.get(ownKey);
				if (!map) {
					map = new Map();
					memberAliases.set(ownKey, map);
				}
				map.set(fromName, toName);
				invalidateCaches();
			},

			resolveClassName(name) {
				if (!name) return "";
				const cached = resolvedNameCache.get(name);
				if (cached !== undefined) return cached;
				let cur = name.indexOf(".") >= 0 ? String(name).replace(/\./g, "/") : String(name);
				if (cur.charCodeAt(0) === 91) { // array descriptor e.g. [Lnet/minecraft/class_310;
					let dims = 0;
					while (dims < cur.length && cur.charCodeAt(dims) === 91) dims++;
					if (cur.charCodeAt(dims) === 76 && cur.charCodeAt(cur.length - 1) === 59) {
						const elem = this.resolveClassName(cur.slice(dims + 1, -1));
						const res = cur.slice(0, dims) + "L" + elem + ";";
						resolvedNameCache.set(name, res);
						return res;
					}
					resolvedNameCache.set(name, cur);
					return cur;
				}
				for (let depth = 0; depth < 16; depth++) {
					const next = aliases.get(cur);
					if (!next || next === cur) break;
					cur = next;
				}
				resolvedNameCache.set(name, cur);
				return cur;
			},

			resolveMemberAlias(owner, memberName) {
				if (!memberName || memberAliases.size === 0) return memberName;
				if (owner) {
					const m1 = memberAliases.get(owner);
					if (m1) {
						const h1 = m1.get(memberName);
						if (h1 !== undefined) return h1;
					}
					const canonOwner = this.resolveClassName(owner);
					if (canonOwner !== owner) {
						const m2 = memberAliases.get(canonOwner);
						if (m2) {
							const h2 = m2.get(memberName);
							if (h2 !== undefined) return h2;
						}
					}
				}
				const wild = memberAliases.get("*");
				if (wild) {
					const hw = wild.get(memberName);
					if (hw !== undefined) return hw;
				}
				return memberName;
			},

			canonicalizeDescriptor(desc) {
				if (!desc || desc.indexOf("L") === -1) return desc;
				const self = this;
				return desc.replace(/L([^;]+);/g, function (_m, cn) {
					return "L" + self.resolveClassName(cn) + ";";
				});
			},

			registerNativeClass(internalName, def) {
				const rawName = String(internalName);
				const name = rawName.indexOf(".") >= 0 ? rawName.replace(/\./g, "/") : rawName;
				const d = def || {};
				let existing = nativeClasses.get(name);
				if (existing && !d.replace) {
					if (d.superName !== undefined) {
						const sn = d.superName ? String(d.superName) : null;
						existing.superName = sn ? (sn.indexOf(".") >= 0 ? sn.replace(/\./g, "/") : sn) : null;
					}
					if (d.interfaces && d.interfaces.length) {
						for (let i = 0; i < d.interfaces.length; i++) {
							const rawIf = String(d.interfaces[i]);
							const ifn = rawIf.indexOf(".") >= 0 ? rawIf.replace(/\./g, "/") : rawIf;
							if (existing.interfaces.indexOf(ifn) === -1) existing.interfaces.push(ifn);
						}
					}
					if (d.isInterface !== undefined) existing.isInterface = !!d.isInterface;
					if (d.ctor) existing.ctor = d.ctor;
					if (d.staticFields) copyOwnPropsWithDescriptors(existing.staticFields, d.staticFields);
					if (d.fields) Object.assign(existing.fields, d.fields);
					if (d.methods) Object.assign(existing.methods, d.methods);
				} else {
					const staticFields = Object.create(null);
					if (d.staticFields) copyOwnPropsWithDescriptors(staticFields, d.staticFields);
					const fields = Object.create(null);
					if (d.fields) Object.assign(fields, d.fields);
					let methods;
					if (d._ownMethods && d.methods) {
						methods = d.methods;
					} else {
						methods = Object.create(null);
						if (d.methods) Object.assign(methods, d.methods);
					}
					let superName;
					if (d.superName === undefined) {
						superName = name === "java/lang/Object" ? null : "java/lang/Object";
					} else if (d.superName) {
						const sn = String(d.superName);
						superName = sn.indexOf(".") >= 0 ? sn.replace(/\./g, "/") : sn;
					} else {
						superName = null;
					}
					let ifaces = [];
					if (d.interfaces && d.interfaces.length) {
						ifaces = new Array(d.interfaces.length);
						for (let i = 0; i < d.interfaces.length; i++) {
							const rawIf = String(d.interfaces[i]);
							ifaces[i] = rawIf.indexOf(".") >= 0 ? rawIf.replace(/\./g, "/") : rawIf;
						}
					}
					existing = {
						name,
						superName,
						interfaces: ifaces,
						isInterface: !!d.isInterface,
						isNative: true,
						isStub: false,
						initState: 2,
						staticFields,
						fields,
						methods,
						ctor: typeof d.ctor === "function" ? d.ctor : null,
						_vcache: Object.create(null),
						_vcacheEpoch: 0,
						_allocFn: null,
						_allocEpoch: 0,
						_hasFieldTraps: false,
						_trapsEpoch: 0
					};
					nativeClasses.set(name, existing);
				}
				if (name === "java/lang/Boolean" && existing.staticFields) {
					if (existing.staticFields.TRUE) this._boolTrue = existing.staticFields.TRUE;
					if (existing.staticFields.FALSE) this._boolFalse = existing.staticFields.FALSE;
				}
				if (stubClasses.size) stubClasses.delete(name);
				if (Array.isArray(d.aliases)) {
					for (let i = 0; i < d.aliases.length; i++) {
						this.registerAlias(d.aliases[i], name);
					}
				}
				if (!this._deferInvalidate) invalidateCaches();
				return existing;
			},

			defineClass(parsedClass, deferInvalidate) {
				if (!parsedClass || !parsedClass.name) {
					throw new Error("Invalid parsed ClassFile");
				}
				const name = parsedClass.name;
				// Never let bundled JiJ copies overwrite registered native bridge classes
				if (nativeClasses.has(name)) {
					return nativeClasses.get(name);
				}

				const staticFields = Object.create(null);
				const instanceFieldDefs = [];
				const staticFieldSet = new Set();
				for (let i = 0; i < parsedClass.fields.length; i++) {
					const f = parsedClass.fields[i];
					if ((f.accessFlags & ACC_STATIC) !== 0) {
						staticFieldSet.add(f.name);
						staticFields[f.name] = f.constantValue !== undefined ? f.constantValue : defaultValueForDesc(f.descriptor);
					} else {
						instanceFieldDefs.push(f);
					}
				}

				const methods = Object.create(null);
				const methodDefs = Object.create(null);
				for (let i = 0; i < parsedClass.methods.length; i++) {
					const m = parsedClass.methods[i];
					const key = m.name + m.descriptor;
					methodDefs[key] = m;
				}

				const clsObj = {
					name,
					superName: parsedClass.superName,
					interfaces: parsedClass.interfaces ? parsedClass.interfaces.slice() : [],
					isInterface: (parsedClass.accessFlags & ACC_INTERFACE) !== 0,
					isNative: false,
					isStub: false,
					initState: 0,
					initError: null,
					parsed: parsedClass,
					cp: parsedClass.cp,
					bootstrapMethods: parsedClass.bootstrapMethods || [],
					staticFields,
					staticFieldSet,
					instanceFieldDefs,
					fields: Object.create(null),
					methods,
					methodDefs,
					ctor: null,
					_vcache: Object.create(null),
					_vcacheEpoch: 0,
					_allocFn: null,
					_allocEpoch: 0,
					_hasFieldTraps: false,
					_trapsEpoch: 0
				};

				rawMapSet.call(definedClasses, name, clsObj);
				pendingClassBuffers.delete(name);
				if (this.currentModId) {
					const mo = getModOwned(this.currentModId);
					if (mo) mo.classes.add(name);
				}
				const hadStub = stubClasses.delete(name);
				if (!deferInvalidate || hadStub) {
					invalidateCaches();
				}
				return clsObj;
			},

			_resolveClassNoInit(internalName) {
				const canon = this.resolveClassName(internalName);
				if (!canon) return this._getOrCreateStub("java/lang/Object");
				let cls = nativeClasses.get(canon);
				if (cls) return cls;
				cls = rawMapGet.call(definedClasses, canon);
				if (cls) return cls;
				if (pendingClassBuffers.has(canon)) {
					return materializePendingClass(canon);
				}
				cls = proxyClasses.get(canon);
				if (cls) return cls;
				if (canon.charCodeAt(0) === 91) {
					let arrCls = stubClasses.get(canon);
					if (!arrCls) {
						arrCls = {
							name: canon,
							superName: "java/lang/Object",
							interfaces: ["java/lang/Cloneable", "java/io/Serializable"],
							isArray: true,
							isNative: true,
							isStub: false,
							initState: 2,
							staticFields: Object.create(null),
							fields: Object.create(null),
							methods: Object.create(null),
							ctor: null
						};
						stubClasses.set(canon, arrCls);
					}
					return arrCls;
				}
				return this._getOrCreateStub(canon);
			},

			_getOrCreateStub(canonName) {
				let stub = stubClasses.get(canonName);
				if (!stub) {
					stub = {
						name: canonName,
						superName: "java/lang/Object",
						interfaces: [],
						isNative: true,
						isStub: true,
						initState: 2,
						staticFields: Object.create(null),
						fields: Object.create(null),
						methods: Object.create(null),
						ctor: null
					};
					stubClasses.set(canonName, stub);
					if (!loggedStubs.has(canonName)) {
						if (loggedStubs.size < 512) loggedStubs.add(canonName);
						if (typeof console !== "undefined" && console.warn) {
							console.warn("[EaglerJvmTranslator] Soft-stubbing unknown class:", canonName);
						}
					}
				}
				return stub;
			},

			_ensureInitialized(cls) {
				if (!cls || cls.initState === 2 || cls.initState === 1 || cls.initState === 3) {
					return;
				}
				cls.initState = 1;
				const savedSd = COMPILED_HELPERS.sd;
				try {
					if (cls.superName) {
						const sup = this._resolveClassNoInit(cls.superName);
						if (sup && sup !== cls) {
							this._ensureInitialized(sup);
						}
					}
					const clinitDef = cls.methodDefs && cls.methodDefs["<clinit>()V"];
					if (clinitDef) {
						let fn = cls.methods["<clinit>()V"];
						if (!fn) {
							fn = this.compileMethod(cls, clinitDef);
							cls.methods["<clinit>()V"] = fn;
						}
						fn(this, EMPTY_ARGS);
						delete cls.methods["<clinit>()V"];
						delete cls.methodDefs["<clinit>()V"];
					}
					cls.initState = 2;
				} catch (err) {
					COMPILED_HELPERS.sd = savedSd;
					cls.initState = 3;
					cls.initError = err;
					throw err;
				}
			},

			loadClass(internalName) {
				const cls = this._resolveClassNoInit(internalName);
				if (cls.initState === 0) {
					this._ensureInitialized(cls);
				}
				return cls;
			},

			compileMethod(cls, method) {
				return compileJvmMethod(this, cls, method);
			},

			_getCompiledOrNativeMethod(cls, name, desc, canonDesc, preKey, skipAbstract) {
				if (!cls) return null;
				const rName = this.resolveMemberAlias(cls.name, name);
				const methods = cls.methods;
				const methodDefs = cls.methodDefs;
				const k0 = (preKey && rName === name) ? preKey : (rName + desc);

				const tryDef = (key) => {
					if (!methodDefs || !Object.prototype.hasOwnProperty.call(methodDefs, key)) return null;
					const mDef = methodDefs[key];
					if (skipAbstract && ((mDef.accessFlags & ACC_ABSTRACT) !== 0) && !mDef.code) return null;
					const compiled = this.compileMethod(cls, mDef);
					methods[key] = compiled;
					return { fn: compiled, owner: cls };
				};

				// 1. Fast exact descriptor hit (zero array allocation!)
				if (methods && Object.prototype.hasOwnProperty.call(methods, k0)) {
					const fn = methods[k0];
					if (!(skipAbstract && fn && fn.name === "abstractMethodTrap")) {
						return { fn, owner: cls };
					}
				}
				const d0 = tryDef(k0);
				if (d0) return d0;

				if (rName !== name) {
					const kRaw = preKey || (name + desc);
					if (methods && Object.prototype.hasOwnProperty.call(methods, kRaw)) {
						const fn = methods[kRaw];
						if (!(skipAbstract && fn && fn.name === "abstractMethodTrap")) {
							return { fn, owner: cls };
						}
					}
					const dRaw = tryDef(kRaw);
					if (dRaw) return dRaw;
				}

				// 2. Lazy canonicalized descriptor fallback (only if descriptor contains 'L')
				const cd = canonDesc !== null ? canonDesc : (desc.indexOf("L") >= 0 ? this.canonicalizeDescriptor(desc) : desc);
				if (cd !== desc) {
					const k1 = rName + cd;
					if (methods && Object.prototype.hasOwnProperty.call(methods, k1)) {
						const fn = methods[k1];
						if (!(skipAbstract && fn && fn.name === "abstractMethodTrap")) {
							return { fn, owner: cls };
						}
					}
					const d1 = tryDef(k1);
					if (d1) return d1;
					if (rName !== name) {
						const k2 = name + cd;
						if (methods && Object.prototype.hasOwnProperty.call(methods, k2)) {
							const fn = methods[k2];
							if (!(skipAbstract && fn && fn.name === "abstractMethodTrap")) {
								return { fn, owner: cls };
							}
						}
						const d2 = tryDef(k2);
						if (d2) return d2;
					}
				}

				// 3. Native name-only fallback
				if (cls.isNative && methods) {
					if (Object.prototype.hasOwnProperty.call(methods, rName)) {
						return { fn: methods[rName], owner: cls };
					}
					if (rName !== name && Object.prototype.hasOwnProperty.call(methods, name)) {
						return { fn: methods[name], owner: cls };
					}
				}
				return null;
			},

			_lookupMethodHierarchy(startCls, name, desc, searchInterfaces, preKey) {
				if (!startCls) return null;
				const cacheKey = preKey || (name + desc);
				if (searchInterfaces) {
					if (startCls._vcacheEpoch === cacheEpoch && startCls._vcache) {
						const cached = startCls._vcache[cacheKey];
						if (cached !== undefined) return cached;
					}
				} else if (startCls._scacheEpoch === cacheEpoch && startCls._scache) {
					const cached = startCls._scache[cacheKey];
					if (cached !== undefined) return cached;
				}
				const storeCache = (hit) => {
					if (searchInterfaces) {
						if (startCls._vcacheEpoch !== cacheEpoch || !startCls._vcache) {
							startCls._vcache = Object.create(null);
							startCls._vcacheEpoch = cacheEpoch;
						}
						startCls._vcache[cacheKey] = hit;
					} else {
						if (startCls._scacheEpoch !== cacheEpoch || !startCls._scache) {
							startCls._scache = Object.create(null);
							startCls._scacheEpoch = cacheEpoch;
						}
						startCls._scache[cacheKey] = hit;
					}
					return hit;
				};
				let canonDesc = null;
				let cur = startCls;
				let depth = 0;
				let abstractFallback = null;
				while (cur && depth++ < 64) {
					const hit = this._getCompiledOrNativeMethod(cur, name, desc, canonDesc, cacheKey, !!searchInterfaces);
					if (hit) return storeCache(hit);
					if (searchInterfaces && !abstractFallback) {
						abstractFallback = this._getCompiledOrNativeMethod(cur, name, desc, canonDesc, cacheKey, false);
					}
					cur = cur.superName ? this._resolveClassNoInit(cur.superName) : null;
				}
				if (searchInterfaces) {
					const queue = [];
					const ifaceVisited = new Set();
					const defaultHits = [];
					let c = startCls;
					let d2 = 0;
					while (c && d2++ < 64) {
						if (c.interfaces) {
							for (let i = 0; i < c.interfaces.length; i++) queue.push(c.interfaces[i]);
						}
						c = c.superName ? this._resolveClassNoInit(c.superName) : null;
					}
					let qi = 0;
					while (qi < queue.length && qi < 256) {
						const iname = queue[qi++];
						const icls = this._resolveClassNoInit(iname);
						if (!icls || ifaceVisited.has(icls.name)) continue;
						ifaceVisited.add(icls.name);
						const hit = this._getCompiledOrNativeMethod(icls, name, desc, canonDesc, cacheKey, true);
						if (hit) {
							defaultHits.push(hit);
						} else if (!abstractFallback) {
							abstractFallback = this._getCompiledOrNativeMethod(icls, name, desc, canonDesc, cacheKey, false);
						}
						if (icls.interfaces) {
							for (let i = 0; i < icls.interfaces.length; i++) queue.push(icls.interfaces[i]);
						}
					}
					if (defaultHits.length === 1) {
						return storeCache(defaultHits[0]);
					}
					if (defaultHits.length > 1) {
						// JVMS 5.4.3.3: select maximally-specific superinterface default method
						for (let i = 0; i < defaultHits.length; i++) {
							let dominated = false;
							const ci = defaultHits[i].owner.name;
							for (let j = 0; j < defaultHits.length; j++) {
								if (i === j) continue;
								const cj = defaultHits[j].owner.name;
								if (ci !== cj && this._isAssignableFrom(cj, ci)) {
									dominated = true;
									break;
								}
							}
							if (!dominated) return storeCache(defaultHits[i]);
						}
						return storeCache(defaultHits[0]);
					}
					if (abstractFallback) {
						return storeCache(abstractFallback);
					}
				}
				return null;
			},

			_callFound(found, receiver, args, desc) {
				const fn = found.fn;
				const savedSd = COMPILED_HELPERS.sd;
				try {
					if (fn.__isCompiled) {
						if (fn.__direct) {
							if (receiver !== undefined) {
								const n = args.length;
								if (n === 0) return fn.__direct(this, receiver);
								if (n === 1) return fn.__direct(this, receiver, args[0]);
								if (n === 2) return fn.__direct(this, receiver, args[0], args[1]);
								if (n === 3) return fn.__direct(this, receiver, args[0], args[1], args[2]);
							} else {
								const n = args.length;
								if (n === 0) return fn.__direct(this);
								if (n === 1) return fn.__direct(this, args[0]);
								if (n === 2) return fn.__direct(this, args[0], args[1]);
								if (n === 3) return fn.__direct(this, args[0], args[1], args[2]);
								if (n === 4) return fn.__direct(this, args[0], args[1], args[2], args[3]);
							}
						}
						if (receiver !== undefined) {
							const callArgs = new Array(args.length + 1);
							callArgs[0] = receiver;
							for (let i = 0; i < args.length; i++) callArgs[i + 1] = args[i];
							return fn(this, callArgs);
						}
						return fn(this, args);
					}
					const res = fn.apply(receiver !== undefined ? receiver : found.owner, args);
					return (isBoolRetDesc(desc) && !fn._jvmBool) ? (res ? 1 : 0) : res;
				} catch (err) {
					COMPILED_HELPERS.sd = savedSd;
					throw err;
				}
			},

			_hasStubAncestor(cls) {
				if (!cls) return false;
				const queue = [cls];
				const visited = new Set();
				let qi = 0;
				while (qi < queue.length && qi < 64) {
					const cur = queue[qi++];
					if (!cur || visited.has(cur.name)) continue;
					visited.add(cur.name);
					if (cur.isStub) return true;
					if (cur.superName && cur.superName !== "java/lang/Object") {
						queue.push(this._resolveClassNoInit(cur.superName));
					}
					if (cur.interfaces) {
						for (let i = 0; i < cur.interfaces.length; i++) {
							queue.push(this._resolveClassNoInit(cur.interfaces[i]));
						}
					}
				}
				return false;
			},

			_stubStaticField(cls, rName, desc) {
				if (!cls || (!cls.isStub && !cls.isNative)) return undefined;
				let val;
				if (desc === "Lnet/fabricmc/fabric/api/event/Event;") {
					val = { __cls: "net/fabricmc/fabric/api/event/Event", register: function () {}, invoker: function () { return null; } };
				} else if (desc === "Lcom/mojang/serialization/Codec;") {
					val = { __cls: "com/mojang/serialization/Codec" };
				} else if (desc === "Lcom/mojang/serialization/MapCodec;") {
					val = { __cls: "com/mojang/serialization/MapCodec" };
				} else if (desc === "Lnet/minecraft/network/codec/StreamCodec;") {
					val = { __cls: "net/minecraft/network/codec/StreamCodec" };
				} else {
					return undefined;
				}
				cls.staticFields[rName] = val;
				return val;
			},

			_stubReturn(receiver, clsName, name, desc, callArgs) {
				if (name === "<init>") return undefined;
				if (name === "toString" && desc === "()Ljava/lang/String;") return "[Stub:" + clsName + "]";
				if (name === "hashCode" && desc === "()I") return this._identityHash(receiver);
				const ret = parseMethodDescriptor(desc).ret;
				if (ret === "V") return undefined;
				if (receiver && receiver._stubHeldValue !== undefined && (!callArgs || callArgs.length === 0) &&
					(name === "value" || name === "get" || name === "getRealValue" || name === "getDefaultValue" || name === "defaultValue")) {
					return this._adaptValue(receiver._stubHeldValue, "Ljava/lang/Object;", ret);
				}
				const ch = ret.charCodeAt(0);
				if (ch === 74) return 0n; // J
				if (ch === 91) {
					const emptyArr = [];
					emptyArr.__cls = ret;
					emptyArr.__elemType = ret.slice(1);
					return emptyArr;
				}
				if (ch !== 76) return 0; // primitive
				const retClsName = this.resolveClassName(descToInternalName(ret));
				if (retClsName === "java/lang/String") return "";
				if (retClsName === "java/util/Optional") return this.invokeStatic("java/util/Optional", "empty", "()Ljava/util/Optional;", EMPTY_ARGS);
				if (retClsName === "java/util/List" || retClsName === "java/util/Collection" || retClsName === "java/lang/Iterable") {
					return this.newInstance("java/util/ArrayList", EMPTY_ARGS);
				}
				if (retClsName === "java/util/Set") return this.newInstance("java/util/LinkedHashSet", EMPTY_ARGS);
				if (retClsName === "java/util/Map") return this.newInstance("java/util/LinkedHashMap", EMPTY_ARGS);
				if (retClsName === "java/util/stream/Stream") return this.invokeStatic("java/util/stream/Stream", "empty", "()Ljava/util/stream/Stream;", EMPTY_ARGS);
				if (retClsName === "com/mojang/serialization/Codec") return { __cls: "com/mojang/serialization/Codec" };
				if (retClsName === "com/mojang/serialization/MapCodec") return { __cls: "com/mojang/serialization/MapCodec" };
				if (retClsName === "net/minecraft/network/codec/StreamCodec") return { __cls: "net/minecraft/network/codec/StreamCodec" };
				if (retClsName === "net/fabricmc/fabric/api/event/Event") {
					return { __cls: "net/fabricmc/fabric/api/event/Event", register: function () {}, invoker: function () { return null; } };
				}
				if (receiver && retClsName === clsName) return receiver; // fluent builder stub
				const isRetUnimplemented = !nativeClasses.has(retClsName) && !rawMapHas.call(definedClasses, retClsName) && !pendingClassBuffers.has(retClsName);
				if (isRetUnimplemented) {
					// If a stubbed holder carries a captured target config class (e.g. AutoConfig ConfigHolder.getConfig()), instantiate & cache it
					if (receiver && receiver._stubTargetClass && this._isAssignableFrom(receiver._stubTargetClass, retClsName)) {
						if (!receiver._stubTargetInst) {
							receiver._stubTargetInst = this._tryInstantiateConcrete(receiver._stubTargetClass);
						}
						if (receiver._stubTargetInst) return receiver._stubTargetInst;
					}
					// If a stubbed factory receives a concrete mod Class<?> arg (e.g. ConfigFactory.create(..., MyConfig.class)), instantiate or attach it
					let foundArgCls = null;
					if (callArgs && callArgs.length > 0) {
						for (let ai = 0; ai < callArgs.length; ai++) {
							const arg = callArgs[ai];
							if (arg && arg.__cls === "java/lang/Class" && arg._internalName) {
								const an = this.resolveClassName(arg._internalName);
								if (rawMapHas.call(definedClasses, an) || pendingClassBuffers.has(an)) {
									foundArgCls = an;
									break;
								}
							}
						}
					}
					if (foundArgCls) {
						if (this._isAssignableFrom(foundArgCls, retClsName)) {
							const inst = this._tryInstantiateConcrete(foundArgCls);
							if (inst) return inst;
						}
						const holder = this.newInstance(retClsName);
						holder._stubTargetClass = foundArgCls;
						return holder;
					}
					const holder = this.newInstance(retClsName);
					if (callArgs && callArgs.length > 0) {
						const candVal = callArgs.length === 1
							? callArgs[0]
							: (callArgs.length >= 2 && typeof callArgs[0] === "string" ? callArgs[1] : undefined);
						if (candVal !== undefined && candVal !== null) {
							holder._stubHeldValue = candVal;
						}
					}
					return holder;
				}
				return null;
			},

			_tryInstantiateConcrete(internalName) {
				try {
					const c = this.loadClass(internalName);
					if (!c || c.isInterface) return null;
					const obj = this._getAllocFn(c)();
					if (c.methodDefs && c.methodDefs["<init>()V"]) {
						try { this.invokeSpecial(obj, c.name, "<init>", "()V", EMPTY_ARGS); } catch (_e) {}
					}
					return obj;
				} catch (_e) {
					return null;
				}
			},

			newInstance(internalName, initArgs) {
				const cls = this.loadClass(internalName);
				const obj = this._getAllocFn(cls)();
				if (Array.isArray(initArgs)) {
					this.invokeSpecial(obj, cls.name, "<init>", "()V", initArgs);
				}
				return obj;
			},

			_getAllocFn(cls) {
				if (cls._allocFn && cls._allocEpoch === cacheEpoch) {
					return cls._allocFn;
				}
				const chain = [];
				const seen = new Set();
				let cur = cls;
				while (cur && !seen.has(cur.name)) {
					seen.add(cur.name);
					chain.push(cur);
					cur = cur.superName ? this._resolveClassNoInit(cur.superName) : null;
				}
				const plainMap = new Map();
				const reservedMap = new Map();
				const dynFields = [];
				for (let i = chain.length - 1; i >= 0; i--) {
					const c = chain[i];
					if (c.instanceFieldDefs) {
						for (let k = 0; k < c.instanceFieldDefs.length; k++) {
							const fd = c.instanceFieldDefs[k];
							const defVal = defaultValueForDesc(fd.descriptor);
							if (isReservedFieldKey(fd.name)) {
								reservedMap.set(fd.name, defVal);
							} else {
								plainMap.set(fd.name, defVal);
							}
						}
					}
					if (c.isNative && c.fields) {
						const fKeys = Object.keys(c.fields);
						for (let k = 0; k < fKeys.length; k++) {
							const fk = fKeys[k];
							const fv = c.fields[fk];
							if (fv && typeof fv === "object" && (typeof fv.get === "function" || typeof fv.set === "function")) {
								continue;
							}
							if (typeof fv === "function") {
								dynFields.push([fk, fv, isReservedFieldKey(fk)]);
							} else if (isReservedFieldKey(fk)) {
								reservedMap.set(fk, fv);
							} else {
								plainMap.set(fk, fv);
							}
						}
					}
				}
				const hasCtor = !!(cls.isNative && cls.ctor && cls.ctor.length === 0);
				const ctorFn = hasCtor ? cls.ctor : null;
				const clsName = cls.name;
				const isStub = !!cls.isStub;

				// Build a cached JS prototype of bare-name native methods whenever a non-Object
				// native class in the hierarchy defines bare-name methods (e.g. bridge.js java/io/Writer
				// where descriptor overloads call this.write(...) / this.flush()).
				let nativeProto = null;
				for (let i = chain.length - 1; i >= 0; i--) {
					const c = chain[i];
					if (!c.isNative || c.name === "java/lang/Object" || !c.methods) continue;
					const mKeys = Object.keys(c.methods);
					for (let k = 0; k < mKeys.length; k++) {
						const mk = mKeys[k];
						if (mk === "<init>" || mk === "<clinit>" || mk.indexOf("(") >= 0) continue;
						if (typeof c.methods[mk] === "function") {
							if (!nativeProto) nativeProto = Object.create(Object.prototype);
							nativeProto[mk] = c.methods[mk];
						}
					}
				}

				let canUseLiteral = !isStub && !nativeProto && reservedMap.size === 0 && dynFields.length === 0 && plainMap.size <= 32;
				let props = null;
				if (canUseLiteral) {
					props = ['"__cls":' + JSON.stringify(clsName)];
					for (const [k, v] of plainMap.entries()) {
						let lit;
						if (v === null) lit = "null";
						else if (v === 0) lit = "0";
						else if (v === 0n) lit = "0n";
						else if (typeof v === "number" && Number.isFinite(v)) lit = String(v);
						else if (typeof v === "boolean") lit = v ? "true" : "false";
						else if (typeof v === "string") lit = JSON.stringify(v);
						else { canUseLiteral = false; break; }
						props.push(JSON.stringify(k) + ":" + lit);
					}
				}

				let allocFn;
				if (canUseLiteral) {
					if (hasCtor) {
						const rawAlloc = new Function("ctor", "return function () { const o = {" + props.join(",") + "}; ctor.call(o); o.__ctorRan = true; return o; };");
						allocFn = rawAlloc(ctorFn);
					} else {
						allocFn = new Function("return {" + props.join(",") + "};");
					}
				} else {
					const plainEntries = Array.from(plainMap.entries());
					const reservedEntries = Array.from(reservedMap.entries());
					const self = this;
					const protoRef = nativeProto;
					allocFn = function () {
						const obj = protoRef ? Object.create(protoRef) : {};
						obj.__cls = clsName;
						if (isStub) obj.__isStub = true;
						for (let i = 0; i < plainEntries.length; i++) {
							obj[plainEntries[i][0]] = plainEntries[i][1];
						}
						if (reservedEntries.length > 0) {
							const rf = Object.create(null);
							for (let i = 0; i < reservedEntries.length; i++) {
								rf[reservedEntries[i][0]] = reservedEntries[i][1];
							}
							obj.__fields = rf;
						}
						for (let i = 0; i < dynFields.length; i++) {
							const df = dynFields[i];
							const val = df[1].call(obj, self);
							if (df[2]) {
								if (!obj.__fields) obj.__fields = Object.create(null);
								obj.__fields[df[0]] = val;
							} else {
								obj[df[0]] = val;
							}
						}
						if (ctorFn) {
							ctorFn.call(obj);
							obj.__ctorRan = true;
						}
						return obj;
					};
				}

				cls._allocFn = allocFn;
				cls._allocEpoch = cacheEpoch;
				return allocFn;
			},

			_hasFieldTraps(cls) {
				if (!cls) return false;
				if (cls._trapsEpoch === cacheEpoch) return cls._hasFieldTraps;
				let has = false;
				let cur = cls;
				let depth = 0;
				while (cur && depth++ < 64) {
					if (cur.isNative && cur.fields) {
						const ks = Object.keys(cur.fields);
						for (let i = 0; i < ks.length; i++) {
							const fv = cur.fields[ks[i]];
							if (fv && typeof fv === "object" && (typeof fv.get === "function" || typeof fv.set === "function")) {
								has = true;
								break;
							}
						}
						if (has) break;
					}
					cur = cur.superName ? this._resolveClassNoInit(cur.superName) : null;
				}
				cls._hasFieldTraps = has;
				cls._trapsEpoch = cacheEpoch;
				return has;
			},

			_newPrimitiveArray(atype, count) {
				const n = count | 0;
				if (n < 0) throw this.makeException("java/lang/NegativeArraySizeException", String(n));
				let arr;
				switch (atype) {
					case 4: arr = new Uint8Array(n); arr.__cls = "[Z"; arr.__elemType = "Z"; break;
					case 5: arr = new Uint16Array(n); arr.__cls = "[C"; arr.__elemType = "C"; break;
					case 6: arr = new Float32Array(n); arr.__cls = "[F"; arr.__elemType = "F"; break;
					case 7: arr = new Float64Array(n); arr.__cls = "[D"; arr.__elemType = "D"; break;
					case 8: arr = new Int8Array(n); arr.__cls = "[B"; arr.__elemType = "B"; break;
					case 9: arr = new Int16Array(n); arr.__cls = "[S"; arr.__elemType = "S"; break;
					case 10: arr = new Int32Array(n); arr.__cls = "[I"; arr.__elemType = "I"; break;
					case 11:
						arr = typeof BigInt64Array !== "undefined" ? new BigInt64Array(n) : new Array(n).fill(0n);
						arr.__cls = "[J";
						arr.__elemType = "J";
						break;
					default:
						throw new Error("Invalid newarray atype: " + atype);
				}
				return arr;
			},

			_newObjectArray(elemName, count) {
				const n = count | 0;
				if (n < 0) throw this.makeException("java/lang/NegativeArraySizeException", String(n));
				const canonElem = this.resolveClassName(elemName);
				const arr = new Array(n).fill(null);
				arr.__cls = canonElem.charCodeAt(0) === 91 ? ("[" + canonElem) : ("[L" + canonElem + ";");
				arr.__elemType = canonElem;
				return arr;
			},

			createArray(descriptor, count) {
				if (descriptor === "[Z") return this._newPrimitiveArray(4, count);
				if (descriptor === "[C") return this._newPrimitiveArray(5, count);
				if (descriptor === "[F") return this._newPrimitiveArray(6, count);
				if (descriptor === "[D") return this._newPrimitiveArray(7, count);
				if (descriptor === "[B") return this._newPrimitiveArray(8, count);
				if (descriptor === "[S") return this._newPrimitiveArray(9, count);
				if (descriptor === "[I") return this._newPrimitiveArray(10, count);
				if (descriptor === "[J") return this._newPrimitiveArray(11, count);
				const inner = descriptor.charCodeAt(0) === 91 ? descriptor.slice(1) : descriptor;
				return this._newObjectArray(descToInternalName(inner), count);
			},

			createMultiArray(arrayDesc, dims, dimIdx) {
				const n = dims[dimIdx] | 0;
				if (n < 0) throw this.makeException("java/lang/NegativeArraySizeException", String(n));
				if (dimIdx === dims.length - 1) {
					return this.createArray(arrayDesc, n);
				}
				const subDesc = arrayDesc.slice(1);
				const arr = new Array(n);
				arr.__cls = this.resolveClassName(arrayDesc);
				arr.__elemType = descToInternalName(subDesc);
				for (let i = 0; i < n; i++) {
					arr[i] = this.createMultiArray(subDesc, dims, dimIdx + 1);
				}
				return arr;
			},

			getStatic(owner, name, desc) {
				const cls = this.loadClass(owner);
				const rName = this.resolveMemberAlias(owner, name);
				let cur = cls;
				let depth = 0;
				while (cur && depth++ < 64) {
					if (Object.prototype.hasOwnProperty.call(cur.staticFields, rName)) return cur.staticFields[rName];
					if (rName !== name && Object.prototype.hasOwnProperty.call(cur.staticFields, name)) return cur.staticFields[name];
					// Check interfaces for static constants
					if (cur.interfaces && cur.interfaces.length > 0) {
						for (let i = 0; i < cur.interfaces.length; i++) {
							const icls = this.loadClass(cur.interfaces[i]);
							if (Object.prototype.hasOwnProperty.call(icls.staticFields, rName)) return icls.staticFields[rName];
							if (rName !== name && Object.prototype.hasOwnProperty.call(icls.staticFields, name)) return icls.staticFields[name];
						}
					}
					cur = cur.superName ? this.loadClass(cur.superName) : null;
				}
				const synth = this._stubStaticField(cls, rName, desc);
				if (synth !== undefined) return synth;
				return defaultValueForDesc(desc);
			},

			putStatic(owner, name, desc, val) {
				if (arguments.length === 3) {
					val = desc;
					desc = null;
				}
				const cls = this.loadClass(owner);
				const rName = this.resolveMemberAlias(owner, name);
				let cur = cls;
				let depth = 0;
				while (cur && depth++ < 64) {
					if ((cur.staticFieldSet && cur.staticFieldSet.has(rName)) || Object.prototype.hasOwnProperty.call(cur.staticFields, rName)) {
						cur.staticFields[rName] = val;
						return;
					}
					cur = cur.superName ? this.loadClass(cur.superName) : null;
				}
				cls.staticFields[rName] = val;
			},

			_findNativeFieldDef(cls, name) {
				let cur = cls;
				let depth = 0;
				while (cur && depth++ < 64) {
					if (cur.isNative && cur.fields && Object.prototype.hasOwnProperty.call(cur.fields, name)) {
						return cur.fields[name];
					}
					cur = cur.superName ? this._resolveClassNoInit(cur.superName) : null;
				}
				return null;
			},

			getField(obj, owner, name, desc) {
				if (obj == null) {
					throw this.makeException("java/lang/NullPointerException", "Cannot read field " + name + " on null");
				}
				const clsName = this._getClassName(obj);
				const rName = this.resolveMemberAlias(owner || clsName, name);
				const cls = this._resolveClassNoInit(clsName);
				if (this._hasFieldTraps(cls)) {
					const nf = this._findNativeFieldDef(cls, rName) || (rName !== name ? this._findNativeFieldDef(cls, name) : null);
					if (nf && typeof nf === "object" && typeof nf.get === "function") {
						return nf.get.call(obj, this);
					}
				}
				if (obj.__fields && Object.prototype.hasOwnProperty.call(obj.__fields, rName)) {
					return obj.__fields[rName];
				}
				if (!isReservedFieldKey(rName) && typeof obj === "object" && rName in obj && typeof obj[rName] !== "function") {
					return obj[rName];
				}
				if (rName !== name) {
					if (obj.__fields && Object.prototype.hasOwnProperty.call(obj.__fields, name)) {
						return obj.__fields[name];
					}
					if (!isReservedFieldKey(name) && typeof obj === "object" && name in obj && typeof obj[name] !== "function") {
						return obj[name];
					}
				}
				return defaultValueForDesc(desc);
			},

			putField(obj, owner, name, desc, val) {
				if (arguments.length === 4) {
					val = desc;
					desc = null;
				}
				if (obj == null) {
					throw this.makeException("java/lang/NullPointerException", "Cannot write field " + name + " on null");
				}
				const clsName = this._getClassName(obj);
				const rName = this.resolveMemberAlias(owner || clsName, name);
				const cls = this._resolveClassNoInit(clsName);
				if (this._hasFieldTraps(cls)) {
					const nf = this._findNativeFieldDef(cls, rName) || (rName !== name ? this._findNativeFieldDef(cls, name) : null);
					if (nf && typeof nf === "object" && typeof nf.set === "function") {
						nf.set.call(obj, val, this);
						return;
					}
				}
				if (isReservedFieldKey(rName) || typeof obj[rName] === "function") {
					if (!obj.__fields) obj.__fields = Object.create(null);
					obj.__fields[rName] = val;
				} else {
					obj[rName] = val;
				}
			},

			_invokeLambdaProxy(obj, name, desc, args) {
				const map = obj.__samMethodMap;
				if (!map) return null;
				const canonDesc = this.canonicalizeDescriptor(desc);
				let fn = map[name + desc] || map[name + canonDesc] || map[name];
				if (fn) {
					if (fn === true) fn = obj.__jsCallable;
					return { hit: true, value: fn.apply(obj, args || EMPTY_ARGS) };
				}
				return null;
			},

			invokeVirtual(obj, name, desc, args, declaredOwner) {
				if (obj == null) {
					throw this.makeException("java/lang/NullPointerException", "Cannot invoke " + name + desc + " on null");
				}
				const a = args || EMPTY_ARGS;
				if (obj.__proxyHandler && name !== "getClass" && name !== "notify" && name !== "notifyAll" && name !== "wait") {
					return this._invokeReflectProxy(obj, declaredOwner, name, desc, a);
				}
				if (obj.__samMethodMap) {
					const lr = this._invokeLambdaProxy(obj, name, desc, a);
					if (lr) return lr.value;
				}
				const clsName = this._getClassName(obj);
				const cls = this._resolveClassNoInit(clsName);
				const rName = declaredOwner ? this.resolveMemberAlias(declaredOwner, name) : this.resolveMemberAlias(clsName, name);
				const found = this._lookupMethodHierarchy(cls, rName, desc, true)
					|| (rName !== name ? this._lookupMethodHierarchy(cls, name, desc, true) : null);
				if (found) {
					return this._callFound(found, obj, a, desc);
				}
				// Plain JS object method fallback (for native bridge helper objects)
				if (typeof obj === "object" && typeof obj[rName] === "function") {
					const rv = obj[rName].apply(obj, a);
					return isBoolRetDesc(desc) ? (rv ? 1 : 0) : rv;
				}
				if (cls.isStub || this._hasStubAncestor(cls) || (declaredOwner && this._resolveClassNoInit(declaredOwner).isStub)) {
					return this._stubReturn(obj, cls.name, rName, desc, a);
				}
				// Graceful fallback for unimplemented optional methods on native bridge classes
				if (cls.isNative) {
					return this._stubReturn(obj, cls.name, rName, desc, a);
				}
				throw this.makeException("java/lang/NoSuchMethodError", cls.name + "." + rName + desc);
			},

			invokeSpecial(obj, owner, name, desc, args) {
				if (obj == null) {
					throw this.makeException("java/lang/NullPointerException", "Cannot invokeSpecial " + owner + "." + name + desc + " on null");
				}
				const a = args || EMPTY_ARGS;
				const cls = this._resolveClassNoInit(owner);
				const rName = this.resolveMemberAlias(owner, name);
				// Constructors (<init>) are never inherited from superclasses in the JVM
				let found;
				if (rName === "<init>") {
					found = this._getCompiledOrNativeMethod(cls, "<init>", desc, null, null);
				} else {
					found = this._lookupMethodHierarchy(cls, rName, desc, true)
						|| (rName !== name ? this._lookupMethodHierarchy(cls, name, desc, true) : null);
				}
				if (found) {
					return this._callFound(found, obj, a, desc);
				}
				if (rName === "<init>" && cls.isNative) {
					if (cls.ctor) {
						if (a.length > 0 || !obj.__ctorRan) {
							cls.ctor.apply(obj, a);
							obj.__ctorRan = true;
						}
					}
					return undefined;
				}
				if (cls.isStub || cls.isNative || this._hasStubAncestor(cls)) {
					return this._stubReturn(obj, cls.name, rName, desc, a);
				}
				throw this.makeException("java/lang/NoSuchMethodError", cls.name + "." + rName + desc);
			},

			invokeStatic(owner, name, desc, args) {
				const a = args || EMPTY_ARGS;
				const cls = this.loadClass(owner);
				const rName = this.resolveMemberAlias(owner, name);
				const found = this._lookupMethodHierarchy(cls, rName, desc, false)
					|| (rName !== name ? this._lookupMethodHierarchy(cls, name, desc, false) : null);
				if (found) {
					return this._callFound(found, undefined, a, desc);
				}
				if (cls.isStub || cls.isNative) {
					return this._stubReturn(null, cls.name, rName, desc, a);
				}
				throw this.makeException("java/lang/NoSuchMethodError", cls.name + "." + rName + desc);
			},

			invokeInterface(obj, owner, name, desc, args) {
				if (obj == null) {
					throw this.makeException("java/lang/NullPointerException", "Cannot invokeInterface " + owner + "." + name + desc + " on null");
				}
				const a = args || EMPTY_ARGS;
				if (obj.__proxyHandler && name !== "getClass" && name !== "notify" && name !== "notifyAll" && name !== "wait") {
					return this._invokeReflectProxy(obj, owner, name, desc, a);
				}
				if (obj.__samMethodMap) {
					const lr = this._invokeLambdaProxy(obj, name, desc, a);
					if (lr) return lr.value;
				}
				const clsName = this._getClassName(obj);
				const cls = this._resolveClassNoInit(clsName);
				const rName = this.resolveMemberAlias(owner, name);
				const found = this._lookupMethodHierarchy(cls, rName, desc, true)
					|| (rName !== name ? this._lookupMethodHierarchy(cls, name, desc, true) : null)
					|| this._lookupMethodHierarchy(this._resolveClassNoInit(owner), rName, desc, true);
				if (found) {
					return this._callFound(found, obj, a, desc);
				}
				if (typeof obj === "object" && typeof obj[rName] === "function") {
					const rv = obj[rName].apply(obj, a);
					return isBoolRetDesc(desc) ? (rv ? 1 : 0) : rv;
				}
				if (cls.isStub || cls.isNative || this._hasStubAncestor(cls) || this._resolveClassNoInit(owner).isStub) {
					return this._stubReturn(obj, cls.name, rName, desc, a);
				}
				throw this.makeException("java/lang/AbstractMethodError", owner + "." + rName + desc);
			},

			_getClassName(obj) {
				if (obj == null) return "java/lang/Object";
				if (typeof obj === "string") return "java/lang/String";
				if (typeof obj === "object" && obj.__cls) return this.resolveClassName(obj.__cls);
				if (Array.isArray(obj)) return "[Ljava/lang/Object;";
				if (obj instanceof Int32Array) return "[I";
				if (obj instanceof Int8Array) return "[B";
				if (obj instanceof Uint8Array) return "[Z";
				if (obj instanceof Uint16Array) return "[C";
				if (obj instanceof Int16Array) return "[S";
				if (obj instanceof Float32Array) return "[F";
				if (obj instanceof Float64Array) return "[D";
				if (typeof BigInt64Array !== "undefined" && obj instanceof BigInt64Array) return "[J";
				if (obj instanceof Error) return "java/lang/RuntimeException";
				return "java/lang/Object";
			},

			_isAssignableFrom(srcName, targetName) {
				const src = this.resolveClassName(srcName);
				const tgt = this.resolveClassName(targetName);
				if (src === tgt) return true;
				if (tgt === "java/lang/Object") return true;
				let bySrc = assignCache.get(src);
				if (bySrc !== undefined) {
					const cached = bySrc.get(tgt);
					if (cached !== undefined) return cached;
				}
				let res = false;
				if (src.charCodeAt(0) === 91) {
					if (tgt === "java/lang/Cloneable" || tgt === "java/io/Serializable") {
						res = true;
					} else if (tgt.charCodeAt(0) === 91) {
						const se = src.slice(1);
						const te = tgt.slice(1);
						if (se === te) {
							res = true;
						} else if ((se.charCodeAt(0) === 76 || se.charCodeAt(0) === 91) && (te.charCodeAt(0) === 76 || te.charCodeAt(0) === 91)) {
							res = this._isAssignableFrom(descToInternalName(se), descToInternalName(te));
						}
					}
				} else {
					const queue = [src];
					const visited = new Set();
					let qi = 0;
					while (qi < queue.length) {
						const curName = this.resolveClassName(queue[qi++]);
						if (!curName || visited.has(curName)) continue;
						visited.add(curName);
						if (curName === tgt) { res = true; break; }
						const cls = this._resolveClassNoInit(curName);
						if (!cls) continue;
						if (cls.superName) queue.push(cls.superName);
						if (cls.interfaces) {
							for (let i = 0; i < cls.interfaces.length; i++) queue.push(cls.interfaces[i]);
						}
					}
				}
				if (assignCacheCount < 4096) {
					if (bySrc === undefined) {
						bySrc = new Map();
						assignCache.set(src, bySrc);
					}
					bySrc.set(tgt, res);
					assignCacheCount++;
				}
				return res;
			},

			isInstanceOf(obj, targetName) {
				if (obj == null) return false;
				const tgt = this.resolveClassName(targetName);
				if (tgt === "java/lang/Object") return true;
				if (obj.__interfaces) {
					for (let i = 0; i < obj.__interfaces.length; i++) {
						if (this._isAssignableFrom(obj.__interfaces[i], tgt)) return true;
					}
				}
				const src = this._getClassName(obj);
				return this._isAssignableFrom(src, tgt);
			},

			_canCastThroughStub(obj, targetName) {
				if (obj == null) return true;
				if (obj.__anySam === true) {
					const ifc = this._resolveClassNoInit(this.resolveClassName(targetName));
					return !!(ifc && ifc.isInterface);
				}
				const srcName = this._getClassName(obj);
				const tgt = this.resolveClassName(targetName);
				if (!srcName || !tgt) return false;
				if (srcName.charCodeAt(0) === 91 || tgt.charCodeAt(0) === 91) return false;
				const srcCls = this._resolveClassNoInit(srcName);
				if (!srcCls || (!srcCls.isStub && !this._hasStubAncestor(srcCls))) return false;
				const tgtCls = this._resolveClassNoInit(tgt);
				if (!tgtCls) return false;
				if (tgtCls.isStub || tgtCls.isInterface) return true;
				// A soft-stubbed superclass (e.g. ColoredFallingBlock) loses its real native parent (e.g. Block);
				// allow casts to non-java/lang native classes so mod subclasses of stubbed MC classes cast cleanly.
				if (tgtCls.isNative && !tgt.startsWith("java/lang/")) return true;
				return false;
			},

			getDefinedClass(internalName) {
				const canon = this.resolveClassName(internalName);
				if (!canon) return null;
				const hit = rawMapGet.call(definedClasses, canon);
				if (hit) return hit;
				if (pendingClassBuffers.has(canon)) {
					return materializePendingClass(canon) || null;
				}
				return null;
			},

			_recordMutation(modId, undoFn) {
				const mid = modId || this.currentModId;
				if (!mid || typeof undoFn !== "function") return;
				const mo = getModOwned(mid);
				if (mo) mo.mutations.push(undoFn);
			},

			addInterface(clsName, ifaceName, modId) {
				if (!clsName || !ifaceName) return false;
				const canonIface = this.resolveClassName(ifaceName);
				const cls = this.getDefinedClass(clsName) || nativeClasses.get(this.resolveClassName(clsName));
				if (!cls || !canonIface) return false;
				if (!cls.interfaces) cls.interfaces = [];
				if (cls.interfaces.indexOf(canonIface) === -1) {
					cls.interfaces.push(canonIface);
					this._recordMutation(modId, function () {
						const idx = cls.interfaces.indexOf(canonIface);
						if (idx >= 0) cls.interfaces.splice(idx, 1);
					});
					invalidateCaches();
				}
				return true;
			},

			addField(clsName, fieldDef, modId) {
				if (!clsName || !fieldDef || !fieldDef.name) return false;
				const cls = this.getDefinedClass(clsName) || nativeClasses.get(this.resolveClassName(clsName));
				if (!cls) return false;
				const isStatic = ((fieldDef.accessFlags || 0) & ACC_STATIC) !== 0;
				const defVal = fieldDef.constantValue !== undefined ? fieldDef.constantValue : defaultValueForDesc(fieldDef.descriptor || "Ljava/lang/Object;");
				if (isStatic) {
					if (!Object.prototype.hasOwnProperty.call(cls.staticFields, fieldDef.name)) {
						cls.staticFields[fieldDef.name] = defVal;
						if (cls.staticFieldSet) cls.staticFieldSet.add(fieldDef.name);
						this._recordMutation(modId, function () {
							delete cls.staticFields[fieldDef.name];
							if (cls.staticFieldSet) cls.staticFieldSet.delete(fieldDef.name);
						});
					}
				} else if (cls.isNative) {
					if (!Object.prototype.hasOwnProperty.call(cls.fields, fieldDef.name)) {
						cls.fields[fieldDef.name] = defVal;
						this._recordMutation(modId, function () { delete cls.fields[fieldDef.name]; });
					}
				} else {
					if (!cls.instanceFieldDefs) cls.instanceFieldDefs = [];
					const exists = cls.instanceFieldDefs.some(function (f) { return f.name === fieldDef.name; });
					if (!exists) {
						cls.instanceFieldDefs.push(fieldDef);
						this._recordMutation(modId, function () {
							const idx = cls.instanceFieldDefs.indexOf(fieldDef);
							if (idx >= 0) cls.instanceFieldDefs.splice(idx, 1);
						});
					}
				}
				invalidateCaches();
				return true;
			},

			addMethod(clsName, methodName, desc, fn, modId) {
				if (!clsName || !methodName || typeof fn !== "function") return false;
				const canonCls = this.resolveClassName(clsName);
				const cls = this.getDefinedClass(canonCls) || nativeClasses.get(canonCls);
				if (!cls) return false;
				const key = desc ? (methodName + desc) : methodName;
				const hadPrev = Object.prototype.hasOwnProperty.call(cls.methods, key);
				const prevFn = hadPrev ? cls.methods[key] : undefined;
				cls.methods[key] = fn;
				incPatchedIntrinsic(canonCls);
				this._recordMutation(modId, function () {
					if (hadPrev) cls.methods[key] = prevFn;
					else delete cls.methods[key];
					decPatchedIntrinsic(canonCls);
				});
				invalidateCaches();
				return true;
			},

			overwriteMethod(clsName, methodName, desc, fn, modId) {
				if (!clsName || !methodName || typeof fn !== "function") return false;
				const canonCls = this.resolveClassName(clsName);
				const cls = this.getDefinedClass(canonCls) || nativeClasses.get(canonCls);
				if (!cls) return false;
				const key = desc ? (methodName + desc) : methodName;
				const canonKey = desc ? (methodName + this.canonicalizeDescriptor(desc)) : methodName;
				const hadPrev = Object.prototype.hasOwnProperty.call(cls.methods, key);
				const prevFn = hadPrev ? cls.methods[key] : undefined;
				const hadCanon = canonKey !== key && Object.prototype.hasOwnProperty.call(cls.methods, canonKey);
				const prevCanon = hadCanon ? cls.methods[canonKey] : undefined;
				cls.methods[key] = fn;
				if (canonKey !== key) cls.methods[canonKey] = fn;
				incPatchedIntrinsic(canonCls);
				this._recordMutation(modId, function () {
					if (hadPrev) cls.methods[key] = prevFn;
					else delete cls.methods[key];
					if (canonKey !== key) {
						if (hadCanon) cls.methods[canonKey] = prevCanon;
						else delete cls.methods[canonKey];
					}
					decPatchedIntrinsic(canonCls);
				});
				invalidateCaches();
				return true;
			},

			patchMethod(clsName, methodName, desc, wrapperFactory, modId) {
				if (!clsName || !methodName || typeof wrapperFactory !== "function") return false;
				const canonCls = this.resolveClassName(clsName);
				const cls = this.getDefinedClass(canonCls) || nativeClasses.get(canonCls);
				if (!cls) return false;
				const key = desc ? (methodName + desc) : methodName;
				const found = this._getCompiledOrNativeMethod(cls, methodName, desc || "()V", null, null, false);
				const origFn = found ? found.fn : null;
				const wrapped = wrapperFactory(origFn, cls);
				if (typeof wrapped !== "function") return false;
				return this.overwriteMethod(canonCls, methodName, desc, wrapped, modId);
			},

			addMethodWeave(clsName, methodName, desc, weaveSpec, modId) {
				if (!clsName || !methodName || !weaveSpec) return false;
				const canonCls = this.resolveClassName(clsName);
				const cls = this.getDefinedClass(canonCls);
				if (!cls || !cls.methodDefs) return false;
				const key = desc ? (methodName + desc) : null;
				const canonKey = desc ? (methodName + this.canonicalizeDescriptor(desc)) : null;
				const mKeys = Object.keys(cls.methodDefs);
				const matched = [];
				for (let i = 0; i < mKeys.length; i++) {
					const mk = mKeys[i];
					const md = cls.methodDefs[mk];
					if (!md) continue;
					if (key && (mk === key || mk === canonKey || (md.name === methodName && this.canonicalizeDescriptor(md.descriptor) === this.canonicalizeDescriptor(desc)))) {
						matched.push(mk);
					} else if (!desc && md.name === methodName) {
						matched.push(mk);
					}
				}
				if (matched.length === 0) return false;
				const mid = modId || (weaveSpec && weaveSpec.modId) || this.currentModId || null;
				const tagged = Object.assign({ _modId: mid }, weaveSpec);
				for (let i = 0; i < matched.length; i++) {
					const mk = matched[i];
					const md = cls.methodDefs[mk];
					if (!md._weaves) md._weaves = [];
					md._weaves.push(tagged);
					delete cls.methods[mk];
					const cmk = md.name + this.canonicalizeDescriptor(md.descriptor);
					if (cmk !== mk) delete cls.methods[cmk];
					this._recordMutation(mid, function () {
						if (md._weaves) {
							const idx = md._weaves.indexOf(tagged);
							if (idx >= 0) md._weaves.splice(idx, 1);
						}
						delete cls.methods[mk];
						if (cmk !== mk) delete cls.methods[cmk];
					});
				}
				incPatchedIntrinsic(canonCls);
				this._recordMutation(mid, function () {
					decPatchedIntrinsic(canonCls);
				});
				invalidateCaches();
				return true;
			},

			makeException(clsName, message) {
				const obj = this.newInstance(clsName);
				obj.detailMessage = message != null ? String(message) : null;
				obj.cause = null;
				return obj;
			},

			wrapException(err) {
				if (err && typeof err === "object" && err.__cls && this.isInstanceOf(err, "java/lang/Throwable")) {
					return err;
				}
				const msg = err && err.message ? String(err.message) : String(err);
				const jex = this.makeException("java/lang/RuntimeException", msg);
				jex.__jsError = err;
				return jex;
			},

			asJsString(v) {
				if (v == null) return "";
				if (typeof v === "string") return v;
				if (typeof v === "object" && v.__cls === "java/lang/String") return String(v.__value || "");
				return String(v);
			},

			jvmToString(val, desc) {
				if (desc === "Z") return val ? "true" : "false";
				if (desc === "C") return typeof val === "string" ? val : String.fromCharCode((val | 0) & 0xFFFF);
				if (desc === "I" || desc === "B" || desc === "S") return String(val | 0);
				if (desc === "J") return String(val);
				if (desc === "F" || desc === "D") return formatJavaFloat(val);
				if (val == null) return "null";
				if (typeof val === "string") return val;
				if (typeof val === "number") return String(val);
				if (typeof val === "bigint") return String(val);
				if (typeof val === "boolean") return val ? "true" : "false";
				if (val.__cls === "java/lang/String") return String(val.__value || "");
				try {
					const s = this.invokeVirtual(val, "toString", "()Ljava/lang/String;", EMPTY_ARGS);
					return s == null ? "null" : this.asJsString(s);
				} catch (_e) {
					return String(val);
				}
			},

			_adaptValue(val, fromDesc, toDesc) {
				if (!fromDesc || !toDesc || fromDesc === toDesc || toDesc === "V") return val;
				const fCh = fromDesc.charCodeAt(0);
				const tCh = toDesc.charCodeAt(0);
				const fromPrim = fCh !== 76 && fCh !== 91;
				const toPrim = tCh !== 76 && tCh !== 91;

				if (fromPrim && !toPrim) {
					const boxCls = PRIMITIVE_BOX_CLASS[fromDesc];
					if (boxCls) {
						return this.invokeStatic(boxCls, "valueOf", "(" + fromDesc + ")L" + boxCls + ";", [val]);
					}
					return val;
				}
				if (!fromPrim && toPrim) {
					if (val == null) return defaultValueForDesc(toDesc);
					if (typeof val === "object" && "value" in val) {
						const v = val.value;
						if (toDesc === "J") return typeof v === "bigint" ? v : BigInt(Math.trunc(Number(v)));
						if (toDesc === "D") return Number(v);
						if (toDesc === "F") return Math.fround(Number(v));
						if (toDesc === "Z") return v ? 1 : 0;
						return typeof v === "bigint" ? Number(BigInt.asIntN(32, v)) : (v | 0);
					}
					if (toDesc === "J") return typeof val === "bigint" ? val : BigInt(Math.trunc(Number(val)));
					if (toDesc === "D") return Number(val);
					if (toDesc === "F") return Math.fround(Number(val));
					if (toDesc === "Z") return val ? 1 : 0;
					return Number(val) | 0;
				}
				if (fromPrim && toPrim) {
					if (toDesc === "J") return typeof val === "bigint" ? val : BigInt(val | 0);
					if (toDesc === "D") return typeof val === "bigint" ? Number(val) : Number(val);
					if (toDesc === "F") return Math.fround(typeof val === "bigint" ? Number(val) : Number(val));
					return typeof val === "bigint" ? Number(BigInt.asIntN(32, val)) : (val | 0);
				}
				return val;
			},

			_resolveMethodHandle(mhEntry) {
				return { __cls: "java/lang/invoke/MethodHandle", _mh: mhEntry };
			},

			_resolveMethodType(desc) {
				return { __cls: "java/lang/invoke/MethodType", _descriptor: desc };
			},

			_resolveCpArg(cls, entry) {
				if (!entry) return null;
				if (entry.tag === 3 || entry.tag === 4 || entry.tag === 5 || entry.tag === 6 || entry.tag === 8) {
					return entry.value;
				}
				if (entry.tag === 7) return this.getClassObject(entry.name);
				if (entry.tag === 15) return this._resolveMethodHandle(entry);
				if (entry.tag === 16) return this._resolveMethodType(entry.descriptor);
				if (entry.tag === 17) return this._resolveCondy({ cls, entry, resolved: false, value: null });
				return entry.value !== undefined ? entry.value : entry;
			},

			_resolveCondy(site) {
				if (site.resolved) return site.value;
				const cls = site.cls;
				const entry = site.entry;
				// Per-CP-entry cache so repeated condy resolutions across sites share the same constant
				if (entry && entry._condyResolved) {
					site.resolved = true;
					site.value = entry._condyValue;
					return entry._condyValue;
				}
				const bsm = cls.bootstrapMethods && cls.bootstrapMethods[entry.bootstrapMethodAttrIndex];
				let val = null;
				if (bsm && bsm.methodRef) {
					const bo = bsm.methodRef.owner;
					const bn = bsm.methodRef.name;
					if (bo === "java/lang/invoke/ConstantBootstraps") {
						if (bn === "nullConstant") {
							val = null;
						} else if (bn === "primitiveClass") {
							val = this._makePrimitiveClass(entry.name);
						} else if (bn === "enumConstant") {
							const enumCls = descToInternalName(entry.descriptor);
							val = this.getStatic(enumCls, entry.name, entry.descriptor);
						} else if (bn === "getStaticFinal") {
							const fOwner = bsm.args[0] ? bsm.args[0].name : cls.name;
							val = this.getStatic(fOwner, entry.name, entry.descriptor);
						} else if (bn === "explicitCast") {
							const argEntry = bsm.args[0];
							const srcVal = this._resolveCpArg(cls, argEntry);
							let fromDesc = "Ljava/lang/Object;";
							if (argEntry) {
								if (argEntry.tag === 3) fromDesc = "I";
								else if (argEntry.tag === 4) fromDesc = "F";
								else if (argEntry.tag === 5) fromDesc = "J";
								else if (argEntry.tag === 6) fromDesc = "D";
								else if (argEntry.tag === 17 && argEntry.descriptor) fromDesc = argEntry.descriptor;
							}
							val = this._adaptValue(srcVal, fromDesc, entry.descriptor);
						} else if (bn === "invoke" && bsm.args[0] && bsm.args[0].tag === 15) {
							const mh = bsm.args[0];
							const self = this;
							const invokeArgs = bsm.args.slice(1).map(function (a) { return self._resolveCpArg(cls, a); });
							val = this._invokeMethodHandle(mh, invokeArgs, null, entry.descriptor);
						} else if (bn === "fieldVarHandle" || bn === "staticFieldVarHandle") {
							const fOwner = bsm.args[0] ? bsm.args[0].name : cls.name;
							const fType = bsm.args[1] ? bsm.args[1].name : "java/lang/Object";
							val = { __cls: "java/lang/invoke/VarHandle", _owner: fOwner, _name: entry.name, _type: fType, _isStatic: bn === "staticFieldVarHandle" };
						} else if (bn === "arrayVarHandle") {
							const arrType = bsm.args[0] ? bsm.args[0].name : "[Ljava/lang/Object;";
							val = { __cls: "java/lang/invoke/VarHandle", _arrayType: arrType };
						}
					} else if (bsm.methodRef.referenceKind === 6 || bsm.methodRef.tag === 15) {
						const self = this;
						const staticArgs = (bsm.args || []).map(function (a) { return self._resolveCpArg(cls, a); });
						const bsmCallArgs = [
							{ __cls: "java/lang/invoke/MethodHandles$Lookup" },
							entry.name,
							this._classForDescriptor(entry.descriptor)
						].concat(staticArgs);
						try {
							val = this._invokeMethodHandle(bsm.methodRef, bsmCallArgs, null, entry.descriptor);
						} catch (_ce) {
							val = defaultValueForDesc(entry.descriptor);
						}
					}
				}
				if (entry) {
					entry._condyResolved = true;
					entry._condyValue = val;
				}
				site.resolved = true;
				site.value = val;
				return val;
			},

			_invokeMethodHandle(mh, allArgs, callParamDescs, expectedRetDesc) {
				const kind = mh.referenceKind;
				const implDesc = mh._parsedDesc || (mh._parsedDesc = parseMethodDescriptor(mh.descriptor));
				const self = this;

				function adaptArgs(rawArgs, startIdx) {
					const n = implDesc.params.length;
					if (n === 0) return EMPTY_ARGS;
					const out = new Array(n);
					for (let i = 0; i < n; i++) {
						const raw = rawArgs[startIdx + i];
						const fromDesc = callParamDescs ? callParamDescs[startIdx + i] : null;
						out[i] = self._adaptValue(raw, fromDesc, implDesc.params[i]);
					}
					return out;
				}

				let res;
				if (kind === 1) { // REF_getField
					res = this.getField(allArgs[0], mh.owner, mh.name, mh.descriptor);
				} else if (kind === 2) { // REF_getStatic
					res = this.getStatic(mh.owner, mh.name, mh.descriptor);
				} else if (kind === 3) { // REF_putField
					this.putField(allArgs[0], mh.owner, mh.name, mh.descriptor, allArgs[1]);
					return undefined;
				} else if (kind === 4) { // REF_putStatic
					this.putStatic(mh.owner, mh.name, mh.descriptor, allArgs[0]);
					return undefined;
				} else if (kind === 5) { // REF_invokeVirtual
					res = this.invokeVirtual(allArgs[0], mh.name, mh.descriptor, adaptArgs(allArgs, 1), mh.owner);
				} else if (kind === 6) { // REF_invokeStatic
					res = this.invokeStatic(mh.owner, mh.name, mh.descriptor, adaptArgs(allArgs, 0));
				} else if (kind === 7) { // REF_invokeSpecial
					res = this.invokeSpecial(allArgs[0], mh.owner, mh.name, mh.descriptor, adaptArgs(allArgs, 1));
				} else if (kind === 8) { // REF_newInvokeSpecial
					const inst = this.newInstance(mh.owner);
					this.invokeSpecial(inst, mh.owner, "<init>", mh.descriptor, adaptArgs(allArgs, 0));
					res = inst;
				} else if (kind === 9) { // REF_invokeInterface
					res = this.invokeInterface(allArgs[0], mh.owner, mh.name, mh.descriptor, adaptArgs(allArgs, 1));
				} else {
					throw new Error("Unsupported MethodHandle referenceKind: " + kind);
				}

				const actualRet = kind === 8 ? ("L" + mh.owner + ";") : (kind === 1 || kind === 2 ? mh.descriptor : implDesc.ret);
				if (expectedRetDesc && expectedRetDesc !== "V") {
					return this._adaptValue(res, actualRet, expectedRetDesc);
				}
				return expectedRetDesc === "V" ? undefined : res;
			},

			_invokeDynamic(site, args) {
				const cls = site.cls;
				const indy = site.indy;
				const bsm = cls.bootstrapMethods && cls.bootstrapMethods[indy.bootstrapMethodAttrIndex];
				if (!bsm || !bsm.methodRef) {
					throw new Error("Missing BootstrapMethod #" + indy.bootstrapMethodAttrIndex + " in " + cls.name);
				}
				const bOwner = bsm.methodRef.owner;
				const bName = bsm.methodRef.name;

				// 1. LambdaMetafactory.metafactory & altMetafactory (cached site plan + zero-alloc direct invoker)
				if (bOwner === "java/lang/invoke/LambdaMetafactory" && (bName === "metafactory" || bName === "altMetafactory")) {
					if (args.length === 0 && site.cachedTarget) {
						return site.cachedTarget;
					}
					let plan = site._lambdaPlan;
					if (!plan || plan.epoch !== cacheEpoch) {
						const samType = bsm.args[0];
						const implMh = bsm.args[1];
						const instType = bsm.args[2] || samType;
						const samIface = this.resolveClassName(descToInternalName(site.parsedDesc.ret));
						const extraIfaces = [samIface];
						const bridgeDescs = [];

						if (bName === "altMetafactory" && bsm.args.length > 3) {
							const flags = bsm.args[3] ? (bsm.args[3].value | 0) : 0;
							let aIdx = 4;
							if ((flags & 1) !== 0) extraIfaces.push("java/io/Serializable");
							if ((flags & 2) !== 0 && aIdx < bsm.args.length) {
								const mCount = bsm.args[aIdx++].value | 0;
								for (let m = 0; m < mCount && aIdx < bsm.args.length; m++) {
									const mc = bsm.args[aIdx++];
									if (mc && mc.name) extraIfaces.push(this.resolveClassName(mc.name));
								}
							}
							if ((flags & 4) !== 0 && aIdx < bsm.args.length) {
								const bCount = bsm.args[aIdx++].value | 0;
								for (let br = 0; br < bCount && aIdx < bsm.args.length; br++) {
									const mt = bsm.args[aIdx++];
									if (mt && mt.descriptor) bridgeDescs.push(mt.descriptor);
								}
							}
						}

						const samName = indy.name;
						const capturedDescs = site.parsedDesc.params;
						const samParsed = parseMethodDescriptor(samType.descriptor);
						const instParsed = parseMethodDescriptor(instType.descriptor);
						const implDesc = implMh._parsedDesc || (implMh._parsedDesc = parseMethodDescriptor(implMh.descriptor));
						const allCallDescs = capturedDescs.concat(instParsed.params);

						const keySet = new Set();
						keySet.add(samName + samType.descriptor);
						keySet.add(samName + this.canonicalizeDescriptor(samType.descriptor));
						keySet.add(samName + instType.descriptor);
						keySet.add(samName + this.canonicalizeDescriptor(instType.descriptor));
						keySet.add(samName);
						for (let br = 0; br < bridgeDescs.length; br++) {
							keySet.add(samName + bridgeDescs[br]);
							keySet.add(samName + this.canonicalizeDescriptor(bridgeDescs[br]));
						}
						const samKeys = Array.from(keySet);
						const samKeyMap = Object.create(null);
						for (let ki = 0; ki < samKeys.length; ki++) {
							samKeyMap[samKeys[ki]] = true;
						}

						const needsAdapt = function (fromD, toD) {
							if (!fromD || !toD || fromD === toD || toD === "V") return false;
							const fCh = fromD.charCodeAt(0);
							const tCh = toD.charCodeAt(0);
							return (fCh !== 76 && fCh !== 91) || (tCh !== 76 && tCh !== 91);
						};
						const kind = implMh.referenceKind;
						const startIdx = (kind === 5 || kind === 7 || kind === 9) ? 1 : 0;
						const implN = implDesc.params.length;
						let canFast = (kind === 5 || kind === 6 || kind === 7 || kind === 9)
							&& allCallDescs.length === startIdx + implN
							&& samParsed.params.length === instParsed.params.length;
						if (canFast) {
							for (let i = 0; i < samParsed.params.length; i++) {
								if (needsAdapt(samParsed.params[i], instParsed.params[i])) { canFast = false; break; }
							}
						}
						if (canFast) {
							for (let i = 0; i < implN; i++) {
								if (needsAdapt(allCallDescs[startIdx + i], implDesc.params[i])) { canFast = false; break; }
							}
						}
						if (canFast) {
							if (samParsed.ret === "V") {
								if (implDesc.ret !== "V") canFast = false;
							} else if (needsAdapt(implDesc.ret, samParsed.ret)) {
								canFast = false;
							}
						}

						const self = this;
						const capNPlan = capturedDescs.length;
						const samNPlan = samParsed.params.length;
						const makeProxy = function (jsCallable) {
							return {
								__cls: samIface,
								__interfaces: extraIfaces,
								__samName: samName,
								__samMethodMap: samKeyMap,
								__jsCallable: jsCallable,
								__lambdaSite: site
							};
						};

						plan = {
							epoch: cacheEpoch,
							samIface,
							extraIfaces,
							samName,
							samKeys,
							samKeyMap,
							samParsed,
							instParsed,
							implMh,
							implDesc,
							allCallDescs,
							capN: capNPlan,
							samN: samNPlan,
							kind,
							implN,
							canFast,
							inv: null,
							invEpoch: 0,
							vCls: "",
							vIsStr: false,
							vInv: null,
							vEpoch: 0,
							makeProxy,
							makeCap0: null,
							makeCap1: null,
							makeCap2: null
						};

						if (canFast) {
							const implBoolRet = isBoolRetDesc(implMh.descriptor);
							if (kind === 6 && implN <= 7) {
								const getStaticInv = function () {
									if (plan.invEpoch === cacheEpoch && plan.inv) return plan.inv;
									const tCls = self.loadClass(implMh.owner);
									const rName = self.resolveMemberAlias(implMh.owner, implMh.name);
									const found = self._lookupMethodHierarchy(tCls, rName, implMh.descriptor, false)
										|| (rName !== implMh.name ? self._lookupMethodHierarchy(tCls, implMh.name, implMh.descriptor, false) : null);
									if (!found) return null;
									const inv = makeStaticInvoker(found, implN, implBoolRet);
									if (tCls.initState === 2) {
										plan.inv = inv;
										plan.invEpoch = cacheEpoch;
									}
									return inv;
								};
								if (capNPlan === 0) {
									if (samNPlan === 0) {
										plan.makeCap0 = function () {
											return makeProxy(function lambdaS0() {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, EMPTY_ARGS, allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 1) {
										plan.makeCap0 = function () {
											return makeProxy(function lambdaS1(a0) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [a0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, a0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 2) {
										plan.makeCap0 = function () {
											return makeProxy(function lambdaS2(a0, a1) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [a0, a1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, a0, a1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 3) {
										plan.makeCap0 = function () {
											return makeProxy(function lambdaS3(a0, a1, a2) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [a0, a1, a2], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, a0, a1, a2); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 4) {
										plan.makeCap0 = function () {
											return makeProxy(function lambdaS4(a0, a1, a2, a3) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [a0, a1, a2, a3], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, a0, a1, a2, a3); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									}
								} else if (capNPlan === 1) {
									if (samNPlan === 0) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaSC10() {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [c0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 1) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaSC11(a0) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [c0, a0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 2) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaSC12(a0, a1) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [c0, a0, a1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0, a1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 3) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaSC13(a0, a1, a2) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [c0, a0, a1, a2], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0, a1, a2); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									}
								} else if (capNPlan === 2) {
									if (samNPlan === 0) {
										plan.makeCap2 = function (c0, c1) {
											return makeProxy(function lambdaSC20() {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [c0, c1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, c1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 1) {
										plan.makeCap2 = function (c0, c1) {
											return makeProxy(function lambdaSC21(a0) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [c0, c1, a0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, c1, a0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 2) {
										plan.makeCap2 = function (c0, c1) {
											return makeProxy(function lambdaSC22(a0, a1) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getStaticInv();
												if (!inv) return self._invokeMethodHandle(implMh, [c0, c1, a0, a1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, c1, a0, a1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									}
								}
							} else if (kind === 7 && implN <= 6 && capNPlan >= 1) {
								const getSpecialInv = function () {
									if (plan.invEpoch === cacheEpoch && plan.inv) return plan.inv;
									const tCls = self.loadClass(implMh.owner);
									const rName = self.resolveMemberAlias(implMh.owner, implMh.name);
									const found = self._lookupMethodHierarchy(tCls, rName, implMh.descriptor, true)
										|| (rName !== implMh.name ? self._lookupMethodHierarchy(tCls, implMh.name, implMh.descriptor, true) : null);
									if (!found) return null;
									const inv = makeInstanceInvoker(found, implN, implBoolRet);
									plan.inv = inv;
									plan.invEpoch = cacheEpoch;
									return inv;
								};
								if (capNPlan === 1) {
									if (samNPlan === 0) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaSp10() {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getSpecialInv();
												if (!inv || c0 == null) return self._invokeMethodHandle(implMh, [c0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 1) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaSp11(a0) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getSpecialInv();
												if (!inv || c0 == null) return self._invokeMethodHandle(implMh, [c0, a0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 2) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaSp12(a0, a1) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getSpecialInv();
												if (!inv || c0 == null) return self._invokeMethodHandle(implMh, [c0, a0, a1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0, a1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 3) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaSp13(a0, a1, a2) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getSpecialInv();
												if (!inv || c0 == null) return self._invokeMethodHandle(implMh, [c0, a0, a1, a2], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0, a1, a2); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									}
								} else if (capNPlan === 2) {
									if (samNPlan === 0) {
										plan.makeCap2 = function (c0, c1) {
											return makeProxy(function lambdaSp20() {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getSpecialInv();
												if (!inv || c0 == null) return self._invokeMethodHandle(implMh, [c0, c1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, c1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 1) {
										plan.makeCap2 = function (c0, c1) {
											return makeProxy(function lambdaSp21(a0) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getSpecialInv();
												if (!inv || c0 == null) return self._invokeMethodHandle(implMh, [c0, c1, a0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, c1, a0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 2) {
										plan.makeCap2 = function (c0, c1) {
											return makeProxy(function lambdaSp22(a0, a1) {
												const inv = (plan.invEpoch === cacheEpoch && plan.inv) || getSpecialInv();
												if (!inv || c0 == null) return self._invokeMethodHandle(implMh, [c0, c1, a0, a1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, c1, a0, a1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									}
								}
							} else if ((kind === 5 || kind === 9) && implN <= 3) {
								const getVirtInv = function (recv) {
									if (recv == null) return null;
									if (plan.vEpoch === cacheEpoch && plan.vInv && ((recv.__cls === plan.vCls && !recv.__samMethodMap && !recv.__proxyHandler) || (typeof recv === "string" && plan.vIsStr))) {
										return plan.vInv;
									}
									if (recv.__samMethodMap || recv.__proxyHandler) return null;
									const rClsName = self._getClassName(recv);
									const rCls = self._resolveClassNoInit(rClsName);
									const rName = implMh.owner ? self.resolveMemberAlias(implMh.owner, implMh.name) : self.resolveMemberAlias(rClsName, implMh.name);
									let found = self._lookupMethodHierarchy(rCls, rName, implMh.descriptor, true)
										|| (rName !== implMh.name ? self._lookupMethodHierarchy(rCls, implMh.name, implMh.descriptor, true) : null);
									if (!found && kind === 9) {
										found = self._lookupMethodHierarchy(self._resolveClassNoInit(implMh.owner), rName, implMh.descriptor, true);
									}
									if (!found) return null;
									const inv = makeInstanceInvoker(found, implN, implBoolRet);
									if (typeof recv === "string") {
										plan.vCls = "java/lang/String";
										plan.vIsStr = true;
										plan.vInv = inv;
										plan.vEpoch = cacheEpoch;
									} else if (typeof recv.__cls === "string" && recv.__cls.length > 0) {
										plan.vCls = recv.__cls;
										plan.vIsStr = false;
										plan.vInv = inv;
										plan.vEpoch = cacheEpoch;
									}
									return inv;
								};
								if (capNPlan === 1) {
									if (samNPlan === 0) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaV10() {
												const inv = getVirtInv(c0);
												if (!inv) return self._invokeMethodHandle(implMh, [c0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 1) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaV11(a0) {
												const inv = getVirtInv(c0);
												if (!inv) return self._invokeMethodHandle(implMh, [c0, a0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 2) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaV12(a0, a1) {
												const inv = getVirtInv(c0);
												if (!inv) return self._invokeMethodHandle(implMh, [c0, a0, a1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0, a1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 3) {
										plan.makeCap1 = function (c0) {
											return makeProxy(function lambdaV13(a0, a1, a2) {
												const inv = getVirtInv(c0);
												if (!inv) return self._invokeMethodHandle(implMh, [c0, a0, a1, a2], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, c0, a0, a1, a2); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									}
								} else if (capNPlan === 0) {
									if (samNPlan === 1) {
										plan.makeCap0 = function () {
											return makeProxy(function lambdaV01(a0) {
												const inv = getVirtInv(a0);
												if (!inv) return self._invokeMethodHandle(implMh, [a0], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, a0); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 2) {
										plan.makeCap0 = function () {
											return makeProxy(function lambdaV02(a0, a1) {
												const inv = getVirtInv(a0);
												if (!inv) return self._invokeMethodHandle(implMh, [a0, a1], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, a0, a1); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									} else if (samNPlan === 3) {
										plan.makeCap0 = function () {
											return makeProxy(function lambdaV03(a0, a1, a2) {
												const inv = getVirtInv(a0);
												if (!inv) return self._invokeMethodHandle(implMh, [a0, a1, a2], allCallDescs, samParsed.ret);
												const s = COMPILED_HELPERS.sd;
												try { return inv(self, a0, a1, a2); } catch (e) { COMPILED_HELPERS.sd = s; throw e; }
											});
										};
									}
								}
							}
						}

						if (!plan.makeCap1 && capNPlan === 1) {
							plan.makeCap1 = function (c0) {
								return makeProxy(function lambdaAdapt1() {
									const callArgs = new Array(1 + arguments.length);
									callArgs[0] = c0;
									for (let i = 0; i < arguments.length; i++) {
										callArgs[1 + i] = self._adaptValue(arguments[i], samParsed.params[i], instParsed.params[i]);
									}
									return self._invokeMethodHandle(implMh, callArgs, allCallDescs, samParsed.ret);
								});
							};
						} else if (!plan.makeCap2 && capNPlan === 2) {
							plan.makeCap2 = function (c0, c1) {
								return makeProxy(function lambdaAdapt2() {
									const callArgs = new Array(2 + arguments.length);
									callArgs[0] = c0;
									callArgs[1] = c1;
									for (let i = 0; i < arguments.length; i++) {
										callArgs[2 + i] = self._adaptValue(arguments[i], samParsed.params[i], instParsed.params[i]);
									}
									return self._invokeMethodHandle(implMh, callArgs, allCallDescs, samParsed.ret);
								});
							};
						}

						site._lambdaPlan = plan;
						if (!site._lambdaMeta) {
							site._lambdaMeta = {
								ownerName: cls.name,
								samIface,
								extraIfaces,
								samName,
								samDesc: samType.descriptor,
								instDesc: instType.descriptor
							};
						}
					}

					const capN = args.length;
					if (capN === 1 && plan.makeCap1) {
						return plan.makeCap1(args[0]);
					}
					if (capN === 2 && plan.makeCap2) {
						return plan.makeCap2(args[0], args[1]);
					}
					if (capN === 0 && plan.makeCap0) {
						const proxy0 = plan.makeCap0();
						site.cachedTarget = proxy0;
						return proxy0;
					}

					const self = this;
					const implMh = plan.implMh;
					const samParsed = plan.samParsed;
					const instParsed = plan.instParsed;
					const allCallDescs = plan.allCallDescs;
					const captured = capN === 0 ? EMPTY_ARGS : args.slice();
					const jsCallable = function lambdaInvoke() {
						const callArgs = new Array(captured.length + arguments.length);
						for (let i = 0; i < captured.length; i++) callArgs[i] = captured[i];
						for (let i = 0; i < arguments.length; i++) {
							const raw = arguments[i];
							const fromD = samParsed.params[i];
							const toD = instParsed.params[i];
							callArgs[captured.length + i] = self._adaptValue(raw, fromD, toD);
						}
						return self._invokeMethodHandle(implMh, callArgs, allCallDescs, samParsed.ret);
					};
					const proxy = plan.makeProxy(jsCallable);
					if (capN === 0) {
						site.cachedTarget = proxy;
					}
					return proxy;
				}

				// 2. StringConcatFactory.makeConcatWithConstants & makeConcat
				if (bOwner === "java/lang/invoke/StringConcatFactory") {
					const paramDescs = site.parsedDesc.params;
					if (bName === "makeConcat") {
						let out = "";
						for (let i = 0; i < args.length; i++) {
							out += this.jvmToString(args[i], paramDescs[i]);
						}
						return out;
					}
					if (bName === "makeConcatWithConstants") {
						let plan = site._concatPlan;
						if (!plan) {
							const recipe = bsm.args[0] ? String(bsm.args[0].value || "") : "";
							plan = [];
							let lit = "";
							let aIdx = 0;
							let cIdx = 1;
							for (let i = 0; i < recipe.length; i++) {
								const ch = recipe.charCodeAt(i);
								if (ch === 1) {
									if (lit) { plan.push(lit); lit = ""; }
									plan.push(aIdx);
									aIdx++;
								} else if (ch === 2) {
									const cEntry = bsm.args[cIdx++];
									if (!cEntry) {
										lit += "null";
									} else if (cEntry.tag === 7) {
										lit += this.jvmToString(this.getClassObject(cEntry.name), "Ljava/lang/Object;");
									} else if (cEntry.tag === 4 || cEntry.tag === 6) {
										lit += formatJavaFloat(cEntry.value);
									} else if (cEntry.tag === 17) {
										const cv = this._resolveCondy({ cls, entry: cEntry, resolved: false, value: null });
										lit += this.jvmToString(cv, cEntry.descriptor || "Ljava/lang/Object;");
									} else {
										lit += String(cEntry.value !== undefined ? cEntry.value : "");
									}
								} else {
									lit += recipe[i];
								}
							}
							if (lit) plan.push(lit);
							site._concatPlan = plan;
						}
						let out = "";
						for (let i = 0; i < plan.length; i++) {
							const step = plan[i];
							if (typeof step === "string") {
								out += step;
							} else {
								out += this.jvmToString(args[step], paramDescs[step]);
							}
						}
						return out;
					}
				}

				// 3. ObjectMethods.bootstrap (Java record toString / equals / hashCode — cached per site!)
				if (bOwner === "java/lang/runtime/ObjectMethods" && bName === "bootstrap") {
					let om = site._omPlan;
					if (!om) {
						const recClsEntry = bsm.args[0];
						const recName = recClsEntry && recClsEntry.name ? recClsEntry.name : cls.name;
						const slash = recName.lastIndexOf("/");
						const simple = slash >= 0 ? recName.slice(slash + 1) : recName;
						const namesRaw = bsm.args[1] && bsm.args[1].value ? String(bsm.args[1].value) : "";
						const compNames = namesRaw.length > 0 ? namesRaw.split(";") : [];
						const getters = bsm.args.slice(2);
						const compDescs = new Array(getters.length);
						for (let i = 0; i < getters.length; i++) {
							const g = getters[i];
							compDescs[i] = !g ? "Ljava/lang/Object;" : (g.referenceKind <= 2 ? g.descriptor : parseMethodDescriptor(g.descriptor).ret);
						}
						om = { simple, compNames, getters, compDescs };
						site._omPlan = om;
					}
					const getters = om.getters;
					const compDescs = om.compDescs;
					const compNames = om.compNames;

					if (indy.name === "toString") {
						const target = args[0];
						const parts = new Array(getters.length);
						for (let i = 0; i < getters.length; i++) {
							const g = getters[i];
							const v = !g ? null : (g.referenceKind === 1 ? this.getField(target, g.owner, g.name, g.descriptor) : this._invokeMethodHandle(g, [target], null, null));
							parts[i] = (compNames[i] || ("f" + i)) + "=" + this.jvmToString(v, compDescs[i]);
						}
						return om.simple + "[" + parts.join(", ") + "]";
					}
					if (indy.name === "equals") {
						const a = args[0];
						const b = args[1];
						if (a === b) return 1;
						if (b == null || this._getClassName(a) !== this._getClassName(b)) return 0;
						for (let i = 0; i < getters.length; i++) {
							const d = compDescs[i];
							const g = getters[i];
							const va = !g ? null : (g.referenceKind === 1 ? this.getField(a, g.owner, g.name, g.descriptor) : this._invokeMethodHandle(g, [a], null, null));
							const vb = !g ? null : (g.referenceKind === 1 ? this.getField(b, g.owner, g.name, g.descriptor) : this._invokeMethodHandle(g, [b], null, null));
							if (d === "F" || d === "D") {
								if (!Object.is(va, vb)) return 0;
								continue;
							}
							if (d === "Z") {
								if (Boolean(va) !== Boolean(vb)) return 0;
								continue;
							}
							if (va === vb) continue;
							if (d.charCodeAt(0) === 91) return 0;
							if (va == null || vb == null) return 0;
							if (typeof va === "string" || va.__cls === "java/lang/String") {
								if (this.asJsString(va) !== this.asJsString(vb)) return 0;
							} else if (typeof va === "object") {
								if (!this.invokeVirtual(va, "equals", "(Ljava/lang/Object;)Z", [vb])) return 0;
							} else {
								return 0;
							}
						}
						return 1;
					}
					if (indy.name === "hashCode") {
						const target = args[0];
						let h = 0;
						for (let i = 0; i < getters.length; i++) {
							const d = compDescs[i];
							const g = getters[i];
							const v = !g ? null : (g.referenceKind === 1 ? this.getField(target, g.owner, g.name, g.descriptor) : this._invokeMethodHandle(g, [target], null, null));
							let ch = 0;
							if (d === "Z") ch = v ? 1231 : 1237;
							else if (d === "F") ch = javaFloatHashCode(v);
							else if (d === "D") ch = javaDoubleHashCode(v);
							else if (d === "J") ch = Number(BigInt.asIntN(32, v ^ (BigInt.asUintN(64, v) >> 32n)));
							else if (d === "I" || d === "B" || d === "S" || d === "C") ch = v | 0;
							else if (v == null) ch = 0;
							else if (typeof v === "string") ch = javaStringHashCode(v);
							else if (typeof v === "bigint") ch = Number(BigInt.asIntN(32, v ^ (BigInt.asUintN(64, v) >> 32n)));
							else if (typeof v === "number") ch = v | 0;
							else if (typeof v === "object") ch = this.invokeVirtual(v, "hashCode", "()I", EMPTY_ARGS) | 0;
							h = (Math.imul(31, h) + ch) | 0;
						}
						return h;
					}
				}

				// 4. SwitchBootstraps.typeSwitch / enumSwitch (Java 21-25+)
				if (bOwner === "java/lang/runtime/SwitchBootstraps") {
					const target = args[0];
					const start = (args[1] | 0);
					if (target == null) return -1;
					const labels = bsm.args;
					const targetDesc = site.parsedDesc.params[0] || "Ljava/lang/Object;";
					const getEnumName = (t) => {
						if (!t || typeof t !== "object") return null;
						if (typeof t._enumName === "string") return t._enumName;
						if (typeof t.name === "string") return t.name;
						if (typeof t._name === "string") return t._name;
						try {
							const n = this.invokeVirtual(t, "name", "()Ljava/lang/String;", EMPTY_ARGS);
							return n != null ? this.asJsString(n) : null;
						} catch (_e) { return null; }
					};
					const resolveLabelCondy = (idx, lbl) => {
						if (!site._resolvedLabels) site._resolvedLabels = new Array(labels.length);
						let cached = site._resolvedLabels[idx];
						if (!cached) {
							cached = { val: this._resolveCondy({ cls, entry: lbl, resolved: false, value: null }) };
							site._resolvedLabels[idx] = cached;
						}
						return cached.val;
					};
					const matchEnumDesc = (t, ed) => {
						if (!ed || ed.__cls !== "java/lang/Enum$EnumDesc") return false;
						if (ed._enumClass && !this.isInstanceOf(t, ed._enumClass)) return false;
						return getEnumName(t) === ed._constantName;
					};
					if (bName === "typeSwitch") {
						const boxedTarget = (typeof target === "number" || typeof target === "bigint" || typeof target === "boolean")
							? this._adaptValue(target, targetDesc, "Ljava/lang/Object;")
							: target;
						for (let i = Math.max(0, start); i < labels.length; i++) {
							const lbl = labels[i];
							if (!lbl) continue;
							if (lbl.tag === 7 && this.isInstanceOf(boxedTarget, lbl.name)) return i;
							if (lbl.tag === 8 && (typeof target === "string" || target.__cls === "java/lang/String") && this.asJsString(target) === lbl.value) return i;
							if (lbl.tag === 3) {
								if (typeof target === "number" && (target | 0) === lbl.value) return i;
								if (target && typeof target === "object") {
									const tc = target.__cls;
									if ((tc === "java/lang/Integer" || tc === "java/lang/Byte" || tc === "java/lang/Short" || tc === "java/lang/Character") && (target.value | 0) === lbl.value) return i;
								}
							}
							if ((lbl.tag === 4 || lbl.tag === 6) && ((typeof target === "number" && target === lbl.value) || (target && (target.__cls === "java/lang/Float" || target.__cls === "java/lang/Double") && target.value === lbl.value))) return i;
							if (lbl.tag === 5 && ((typeof target === "bigint" && target === lbl.value) || (target && target.__cls === "java/lang/Long" && target.value === lbl.value))) return i;
							if (lbl.tag === 17) {
								const cv = resolveLabelCondy(i, lbl);
								if (cv && cv.__cls === "java/lang/Enum$EnumDesc") {
									if (matchEnumDesc(target, cv)) return i;
								} else if (cv && cv.__cls === "java/lang/Class") {
									const cn = classObjInternalName(cv);
									if (cv._isPrimitive && PRIMITIVE_BOX_CLASS[cn]) {
										if (this.isInstanceOf(boxedTarget, PRIMITIVE_BOX_CLASS[cn])) return i;
									} else if (this.isInstanceOf(boxedTarget, cn)) {
										return i;
									}
								} else if (cv === target || (cv != null && this.invokeStatic("java/util/Objects", "equals", "(Ljava/lang/Object;Ljava/lang/Object;)Z", [target, cv]))) {
									return i;
								}
							}
						}
						return labels.length;
					}
					if (bName === "enumSwitch") {
						const enumName = getEnumName(target);
						for (let i = Math.max(0, start); i < labels.length; i++) {
							const lbl = labels[i];
							if (!lbl) continue;
							if (lbl.tag === 8 && enumName === lbl.value) return i;
							if (lbl.tag === 7 && this.isInstanceOf(target, lbl.name)) return i;
							if (lbl.tag === 17 && matchEnumDesc(target, resolveLabelCondy(i, lbl))) return i;
						}
						return labels.length;
					}
				}

				// 5. Generic custom invokedynamic BSM -> CallSite -> MethodHandle
				if (!site._customCsResolved) {
					site._customCsResolved = true;
					site._customCallSite = null;
					try {
						const self = this;
						const staticArgs = (bsm.args || []).map(function (a) { return self._resolveCpArg(cls, a); });
						const bsmCallArgs = [
							{ __cls: "java/lang/invoke/MethodHandles$Lookup" },
							indy.name,
							this._resolveMethodType(indy.descriptor)
						].concat(staticArgs);
						site._customCallSite = this._invokeMethodHandle(bsm.methodRef, bsmCallArgs, null, "Ljava/lang/invoke/CallSite;");
					} catch (_csErr) {
						site._customCallSite = null;
					}
				}
				if (site._customCallSite) {
					const tgt = site._customCallSite._target
						|| this.invokeVirtual(site._customCallSite, "getTarget", "()Ljava/lang/invoke/MethodHandle;", EMPTY_ARGS);
					if (tgt && this._invokeMethodHandleObj) {
						return this._invokeMethodHandleObj(tgt, args, site.parsedDesc.ret);
					}
				}

				return defaultValueForDesc(site.parsedDesc.ret);
			},

			// Hook Registry
			hasHook(hookName) {
				const list = hooks.get(hookName);
				return !!(list && list.length > 0);
			},

			hasHooks(hookName) {
				return this.hasHook(hookName);
			},

			registerHook(modId, hookName, fn) {
				if (typeof fn !== "function") return function () {};
				const mid = String(modId || this.currentModId || "unknown");
				const prev = hooks.get(hookName);
				const entry = { modId: mid, fn };
				const next = prev ? prev.concat(entry) : [entry];
				hooks.set(hookName, next);
				return function unregisterOne() {
					const arr = hooks.get(hookName);
					if (!arr) return;
					const idx = arr.indexOf(entry);
					if (idx >= 0) {
						if (arr.length === 1) {
							hooks.delete(hookName);
						} else {
							const copy = arr.slice();
							copy.splice(idx, 1);
							hooks.set(hookName, copy);
						}
					}
				};
			},

			unregisterMod(modId) {
				const mid = String(modId);
				for (const [hookName, list] of hooks.entries()) {
					let removedAny = false;
					for (let i = 0; i < list.length; i++) {
						if (list[i].modId === mid) { removedAny = true; break; }
					}
					if (!removedAny) continue;
					const kept = [];
					for (let i = 0; i < list.length; i++) {
						if (list[i].modId !== mid) kept.push(list[i]);
					}
					if (kept.length === 0) hooks.delete(hookName);
					else hooks.set(hookName, kept);
				}
				const owned = modOwned.get(mid);
				let classesChanged = false;
				let droppedClassSet = null;
				if (owned) {
					modOwned.delete(mid);
					if (owned.mutations && owned.mutations.length > 0) {
						for (let mi = owned.mutations.length - 1; mi >= 0; mi--) {
							try { owned.mutations[mi](); } catch (_mErr) {}
						}
						classesChanged = true;
					}
					for (const pn of owned.pending) {
						const cur = pendingClassBuffers.get(pn);
						if (!cur || !cur.modId || cur.modId === mid) {
							pendingClassBuffers.delete(pn);
						}
					}
					for (const cn of owned.classes) {
						if (rawMapHas.call(definedClasses, cn)) {
							definedClasses.delete(cn);
							classObjects.delete(cn);
							classObjects.delete("[L" + cn + ";");
							classObjects.delete("[[L" + cn + ";");
							if (!droppedClassSet) droppedClassSet = new Set();
							droppedClassSet.add(cn);
							classesChanged = true;
						}
					}
					if (droppedClassSet && proxyClasses.size > 0) {
						for (const [pName, pCls] of proxyClasses.entries()) {
							const pIfaces = pCls && pCls.interfaces;
							if (!pIfaces) continue;
							let usesDropped = false;
							for (let pi = 0; pi < pIfaces.length; pi++) {
								if (droppedClassSet.has(pIfaces[pi])) { usesDropped = true; break; }
							}
							if (usesDropped) {
								proxyClasses.delete(pName);
								classObjects.delete(pName);
								for (const [pk, pv] of proxyClassByKey.entries()) {
									if (pv === pCls) proxyClassByKey.delete(pk);
								}
								classesChanged = true;
							}
						}
					}
					for (const rp of owned.resources) {
						resources.delete(rp);
					}
					for (let si = 0; si < owned.services.length; si++) {
						const [sKey, sImpl] = owned.services[si];
						const sList = services.get(sKey);
						if (sList) {
							const idx = sList.indexOf(sImpl);
							if (idx >= 0) sList.splice(idx, 1);
							if (sList.length === 0) services.delete(sKey);
						}
					}
					const idsToDrop = new Set(owned.subModIds);
					idsToDrop.add(mid);
					for (const dropId of idsToDrop) {
						mods.delete(dropId);
					}
					for (const [epKey, epList] of modEntrypoints.entries()) {
						for (let i = epList.length - 1; i >= 0; i--) {
							if (idsToDrop.has(epList[i].modId)) epList.splice(i, 1);
						}
						if (epList.length === 0) modEntrypoints.delete(epKey);
					}
				} else {
					mods.delete(mid);
					for (const [epKey, epList] of modEntrypoints.entries()) {
						for (let i = epList.length - 1; i >= 0; i--) {
							if (epList[i].modId === mid) epList.splice(i, 1);
						}
						if (epList.length === 0) modEntrypoints.delete(epKey);
					}
				}
				if (this._loggedHookErrors) {
					const prefix = mid + "|";
					const errKeys = Object.keys(this._loggedHookErrors);
					let keptErrs = 0;
					for (let i = 0; i < errKeys.length; i++) {
						if (errKeys[i].startsWith(prefix)) delete this._loggedHookErrors[errKeys[i]];
						else keptErrs++;
					}
					this._loggedHookErrorCount = keptErrs;
				}
				// Clear transient operand stack pool slots & virtual resolution scratch so unloaded mod objects can GC
				if (COMPILED_HELPERS.sd === 0) {
					for (let spi = 0; spi < STACK_POOL_DEPTH; spi++) {
						STACK_POOL[spi].fill(undefined);
					}
				}
				_virtRes.invoker = null;
				_virtRes.jsFn = null;
				if (METHOD_DESC_CACHE.size > 16384) {
					METHOD_DESC_CACHE.clear();
				}
				if (classesChanged) {
					invalidateCaches();
				}
				this._modsEpoch = (this._modsEpoch | 0) + 1;
			},

			_trackSubMod(parentModId, subModId) {
				const mo = getModOwned(parentModId);
				if (mo && subModId) mo.subModIds.add(String(subModId));
			},

			_logHookOnce(modId, hookName, err) {
				const desc = err && err.__cls
					? err.__cls + (err.detailMessage ? ": " + err.detailMessage : "")
					: (err && err.message ? String(err.message) : String(err));
				if (!this._loggedHookErrors) {
					this._loggedHookErrors = Object.create(null);
					this._loggedHookErrorCount = 0;
				}
				const k = modId + "|" + hookName + "|" + desc;
				if (this._loggedHookErrors[k]) return;
				if (this._loggedHookErrorCount < 256) {
					this._loggedHookErrors[k] = true;
					this._loggedHookErrorCount++;
				}
				if (typeof console !== "undefined" && console.warn) {
					console.warn("[EaglerJvmTranslator] Hook skipped in " + modId + " (" + hookName + "): " + desc);
				}
			},

			dispatchHook(hookName, ctx) {
				const list = hooks.get(hookName);
				const context = ctx !== undefined ? ctx : {};
				if (!list || list.length === 0) return context;
				const savedSd = COMPILED_HELPERS.sd;
				for (let i = 0; i < list.length; i++) {
					const entry = list[i];
					try {
						entry.fn(context, this);
					} catch (err) {
						COMPILED_HELPERS.sd = savedSd;
						this._logHookOnce(entry.modId, hookName, err);
					}
				}
				return context;
			}
		};

		rt._deferInvalidate = true;
		try {
			installCoreJdkClasses(rt);
		} finally {
			rt._deferInvalidate = false;
			invalidateCaches();
		}
		// Pre-warm common Object / String / Number / Enum method keys in _vcache
		for (const warmClsName of ["java/lang/Object", "java/lang/String", "java/lang/Number", "java/lang/Integer", "java/lang/Float", "java/lang/Double", "java/lang/Boolean", "java/lang/Enum"]) {
			const wc = nativeClasses.get(warmClsName);
			if (wc) {
				wc._vcache = Object.create(null);
				wc._vcacheEpoch = cacheEpoch;
				const mk = Object.keys(wc.methods);
				for (let i = 0; i < mk.length; i++) {
					if (mk[i].indexOf("(") >= 0) {
						wc._vcache[mk[i]] = { fn: wc.methods[mk[i]], owner: wc };
					}
				}
			}
		}
		return rt;
	}

	function copyOwnPropsWithDescriptors(dst, src) {
		const keys = Object.keys(src);
		for (let i = 0; i < keys.length; i++) {
			const k = keys[i];
			const d = Object.getOwnPropertyDescriptor(src, k);
			if (!d) continue;
			if (!d.get && !d.set && d.writable && d.enumerable && d.configurable) {
				dst[k] = d.value;
			} else {
				Object.defineProperty(dst, k, d);
			}
		}
	}

	let sharedRuntime = null;
	const loadedModsById = new Map();
	const loadedModsByFilename = new Map();
	let modsEpoch = 0;

	const SKIP_JIJ_PATTERNS = /^(?:netty|lwjgl|jna|kotlin-stdlib|kotlinx-|scala-library|guava|fastutil|org\.ow2\.asm|asm-|sponge-mixin|mixinextras|log4j|slf4j|gson-|commons-)/i;
	const MAX_JIJ_BYTES = 2 * 1024 * 1024;
	const MAX_MR_JAVA_VERSION = 25;
	const SKIP_RESOURCE_EXT_RE = /\.(?:png|ogg|wav|mp3|jpg|jpeg|webp|dds|tga|bmp|gif|ttf|otf|woff2?|nbt|schematic|schem|litematic|class)$/i;

	function parseClassEntryPath(entryPath) {
		if (!entryPath.endsWith(".class") || entryPath.endsWith("module-info.class")) return null;
		if (entryPath.startsWith("META-INF/versions/")) {
			const rest = entryPath.slice("META-INF/versions/".length);
			const slash = rest.indexOf("/");
			if (slash <= 0) return null;
			const ver = parseInt(rest.slice(0, slash), 10);
			if (!(ver >= 9 && ver <= MAX_MR_JAVA_VERSION)) return null;
			const inner = rest.slice(slash + 1);
			if (!inner || inner === "module-info.class" || inner.endsWith("/module-info.class")) return null;
			return { internalName: inner.slice(0, -6), ver };
		}
		return { internalName: entryPath.slice(0, -6), ver: 0 };
	}

	function getBridge() {
		if (typeof window !== "undefined") {
			if (window.EaglerJvmBridge) return window.EaglerJvmBridge;
			if (window.MinecraftWebJvmBridge) return window.MinecraftWebJvmBridge;
		}
		if (globalScope) {
			if (globalScope.EaglerJvmBridge) return globalScope.EaglerJvmBridge;
			if (globalScope.MinecraftWebJvmBridge) return globalScope.MinecraftWebJvmBridge;
		}
		return null;
	}

	function getSharedRuntime() {
		if (!sharedRuntime) {
			sharedRuntime = createRuntime();
		}
		if (!sharedRuntime.__bridgeInstalled) {
			const bridge = getBridge();
			if (bridge && typeof bridge.install === "function") {
				sharedRuntime.__bridgeInstalled = true;
				sharedRuntime._deferInvalidate = true;
				try {
					bridge.install(sharedRuntime);
					installPostBridgeCompat(sharedRuntime);
				} finally {
					sharedRuntime._deferInvalidate = false;
					sharedRuntime._invalidateCaches();
				}
			}
		}
		return sharedRuntime;
	}

	function normalizeEntrypointList(raw) {
		if (!Array.isArray(raw)) return [];
		const out = [];
		for (let i = 0; i < raw.length; i++) {
			const item = raw[i];
			if (typeof item === "string" && item.trim()) {
				out.push(item.trim());
			} else if (item && typeof item === "object" && typeof item.value === "string" && item.value.trim()) {
				out.push(item.value.trim());
			}
		}
		return out;
	}

	function runEntrypoint(rt, kind, spec) {
		const defaultMethod = kind === "client" ? "onInitializeClient" : (kind === "preLaunch" ? "onPreLaunch" : "onInitialize");
		const parts = spec.split("::");
		const className = parts[0].replace(/\./g, "/");
		const memberName = parts[1] || defaultMethod;
		const cls = rt.loadClass(className);
		if (parts.length > 1) {
			// 1. Static method entrypoint (Class::staticMethod)
			const mDef = cls.methodDefs && cls.methodDefs[memberName + "()V"];
			if (mDef && (mDef.accessFlags & ACC_STATIC) !== 0) {
				rt.invokeStatic(className, memberName, "()V", EMPTY_ARGS);
				return;
			}
			// 2. Kotlin / static singleton field entrypoint (e.g., com.example.Mod::INSTANCE)
			if (cls.staticFields && Object.prototype.hasOwnProperty.call(cls.staticFields, memberName)) {
				const singleton = cls.staticFields[memberName];
				if (singleton != null) {
					rt.invokeVirtual(singleton, defaultMethod, "()V", EMPTY_ARGS);
					return;
				}
			}
		}
		// 3. Kotlin object singleton fallback (INSTANCE field when no public no-arg ctor)
		if (parts.length === 1 && cls.staticFields && Object.prototype.hasOwnProperty.call(cls.staticFields, "INSTANCE") && cls.staticFields.INSTANCE != null && !(cls.methodDefs && cls.methodDefs["<init>()V"])) {
			rt.invokeVirtual(cls.staticFields.INSTANCE, defaultMethod, "()V", EMPTY_ARGS);
			return;
		}
		const inst = rt.newInstance(className);
		rt.invokeSpecial(inst, className, "<init>", "()V", EMPTY_ARGS);
		rt.invokeVirtual(inst, memberName, "()V", EMPTY_ARGS);
	}

	function formatErrorShort(err) {
		if (!err) return "Unknown error";
		if (typeof err === "object" && err.__cls) {
			const cn = err.__cls.replace(/\//g, ".");
			return err.detailMessage ? (cn + ": " + err.detailMessage) : cn;
		}
		return err.message ? String(err.message) : String(err);
	}

	function loadJar(filename, uint8Array, opts) {
		const options = opts || {};
		const rt = options.runtime || getSharedRuntime();
		if (options.runtime && !rt.__postBridgeCompatInstalled && (rt.__bridgeInstalled || rt.nativeClasses.has("net/minecraft/client/Minecraft"))) {
			installPostBridgeCompat(rt);
		}
		const safeFilename = String(filename || "mod.jar");
		const errors = [];
		const entrypointsRun = [];
		const unsupportedTargets = [];
		let mixinsAttached = 0;
		let mixinsUnsupported = 0;
		let classesLoaded = 0;
		const compiledBefore = rt.compiledMethodCount;

		let outerDir;
		try {
			outerDir = scanZipDirectory(uint8Array);
		} catch (err) {
			const report = {
				ok: false,
				id: safeFilename.replace(/\.jar$/i, ""),
				name: safeFilename,
				version: "unknown",
				filename: safeFilename,
				classesLoaded: 0,
				methodsCompiled: 0,
				entrypointsRun,
				mixinsAttached: 0,
				mixinsUnsupported: 0,
				unsupportedTargets,
				errors: ["Unzip failed: " + formatErrorShort(err)],
				summary: "Failed to unzip " + safeFilename + ": " + formatErrorShort(err)
			};
			return report;
		}

		// Parse fabric.mod.json if present (lenient JSON: tolerates literal newlines, comments, trailing commas, BOM)
		let modJson = null;
		const fmjMeta = outerDir.entries.get("fabric.mod.json");
		if (fmjMeta) {
			try {
				modJson = parseLenientJson(decodeUtf8Bytes(extractZipEntry(outerDir, fmjMeta)));
			} catch (err) {
				errors.push("Invalid fabric.mod.json: " + formatErrorShort(err));
			}
		}

		const modId = (modJson && modJson.id) ? String(modJson.id) : safeFilename.replace(/\.jar$/i, "").replace(/[^a-zA-Z0-9_-]/g, "_");
		const modName = (modJson && modJson.name) ? String(modJson.name) : modId;
		const modVersion = (modJson && modJson.version) ? String(modJson.version) : "0.0.0";
		const modDesc = (modJson && modJson.description) ? String(modJson.description) : "";

		// Cleanly remove any previous load of this mod before registering new classes/resources/hooks
		const prevById = loadedModsById.get(modId);
		if (prevById && prevById.filename && prevById.filename !== safeFilename) {
			loadedModsByFilename.delete(prevById.filename);
		}
		rt.unregisterMod(modId);
		if (safeFilename !== modId) rt.unregisterMod(safeFilename);

		const prevModId = rt.currentModId;
		rt.currentModId = modId;

		function registerServiceEntry(entryPath, data) {
			const svcName = entryPath.slice("META-INF/services/".length).trim();
			if (!svcName) return;
			const text = decodeUtf8Bytes(data);
			const lines = text.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				const hash = lines[i].indexOf("#");
				const clean = (hash >= 0 ? lines[i].slice(0, hash) : lines[i]).trim();
				if (clean) {
					rt._registerServiceProvider(svcName, clean, modId);
				}
			}
		}

		function makeLazySlice(dir, meta) {
			return {
				comp: dir.bytes.slice(meta.dataStart, meta.dataEnd),
				method: meta.method,
				uncompSize: meta.uncompSize,
				modId
			};
		}

		const MAX_RESOURCE_BYTES = 512 * 1024;
		// Index classes lazily without upfront DEFLATE; support Multi-Release JARs (<= Java 25) & nested META-INF/jars/*.jar up to depth 3
		const allClassEntries = new Map(); // internalName -> lazySlice
		const classVerMap = new Map(); // internalName -> mrJavaVer (0 for base)
		const allJsonEntries = new Map(); // non-assets/data json path -> lazySlice
		const nestedJars = [];
		const collectedRawMixins = (modJson && Array.isArray(modJson.mixins)) ? modJson.mixins.slice() : [];
		const seenMixinCfgNames = new Set();
		function addClassCandidate(dir, entryPath, meta, allowReplace) {
			const info = parseClassEntryPath(entryPath);
			if (!info) return false;
			const prevVer = classVerMap.get(info.internalName);
			if (prevVer === undefined) {
				allClassEntries.set(info.internalName, makeLazySlice(dir, meta));
				classVerMap.set(info.internalName, info.ver);
			} else if (allowReplace && info.ver > prevVer) {
				allClassEntries.set(info.internalName, makeLazySlice(dir, meta));
				classVerMap.set(info.internalName, info.ver);
			}
			return true;
		}
		function indexNonClassEntry(dir, entryPath, meta) {
			if (entryPath.startsWith("META-INF/services/")) {
				registerServiceEntry(entryPath, extractZipEntry(dir, meta));
			}
			const isConfigJson = entryPath.endsWith(".json") && !entryPath.startsWith("assets/") && !entryPath.startsWith("data/");
			const keepResource = meta.uncompSize <= MAX_RESOURCE_BYTES && !SKIP_RESOURCE_EXT_RE.test(entryPath);
			if (!isConfigJson && !keepResource) return;
			const slice = makeLazySlice(dir, meta);
			if (isConfigJson && !allJsonEntries.has(entryPath)) {
				allJsonEntries.set(entryPath, slice);
			}
			if (keepResource) {
				rt._registerResource(entryPath, slice, modId);
			}
		}
		for (const [entryPath, meta] of outerDir.entries.entries()) {
			if (entryPath.endsWith(".class")) {
				addClassCandidate(outerDir, entryPath, meta, true);
			} else if (entryPath.startsWith("META-INF/jars/") && entryPath.endsWith(".jar")) {
				const base = entryPath.slice("META-INF/jars/".length);
				if (meta.uncompSize <= MAX_JIJ_BYTES && !SKIP_JIJ_PATTERNS.test(base)) {
					nestedJars.push({ dir: outerDir, base, meta, depth: 1 });
				}
			} else {
				indexNonClassEntry(outerDir, entryPath, meta);
			}
		}

		for (let ni = 0; ni < nestedJars.length && ni < 128; ni++) {
			const nj = nestedJars[ni];
			nestedJars[ni] = null;
			if (!nj) continue;
			const { dir: parentDir, base, meta, depth } = nj;
			try {
				const innerBytes = extractZipEntry(parentDir, meta);
				if (!innerBytes || innerBytes.length > MAX_JIJ_BYTES) continue;
				const innerDir = scanZipDirectory(innerBytes);
				const innerFmjMeta = innerDir.entries.get("fabric.mod.json");
				if (innerFmjMeta) {
					try {
						const ij = parseLenientJson(decodeUtf8Bytes(extractZipEntry(innerDir, innerFmjMeta)));
						if (ij && ij.id) {
							const subInfo = {
								id: String(ij.id),
								name: ij.name ? String(ij.name) : String(ij.id),
								version: ij.version ? String(ij.version) : "0.0.0",
								description: ij.description ? String(ij.description) : ""
							};
							if (!rt.mods.has(subInfo.id)) {
								rt.mods.set(subInfo.id, subInfo);
								rt._modsEpoch = (rt._modsEpoch | 0) + 1;
								if (typeof rt._trackSubMod === "function") rt._trackSubMod(modId, subInfo.id);
							}
							if (ij.entrypoints) rt._registerModEntrypoints(subInfo, ij.entrypoints);
						}
						if (ij && Array.isArray(ij.mixins)) {
							for (let mi = 0; mi < ij.mixins.length; mi++) collectedRawMixins.push(ij.mixins[mi]);
						}
					} catch (_ijErr) {}
				}
				const innerClassVer = new Map();
				for (const [inPath, inMeta] of innerDir.entries.entries()) {
					if (inPath.endsWith(".class")) {
						const info = parseClassEntryPath(inPath);
						if (!info) continue;
						if (allClassEntries.has(info.internalName) && !innerClassVer.has(info.internalName)) {
							continue; // Outer JAR class takes precedence over nested JiJ class
						}
						const prevV = innerClassVer.get(info.internalName);
						if (prevV === undefined || info.ver > prevV) {
							allClassEntries.set(info.internalName, makeLazySlice(innerDir, inMeta));
							innerClassVer.set(info.internalName, info.ver);
						}
					} else if (depth < 3 && inPath.startsWith("META-INF/jars/") && inPath.endsWith(".jar")) {
						const subBase = inPath.slice("META-INF/jars/".length);
						if (inMeta.uncompSize <= MAX_JIJ_BYTES && !SKIP_JIJ_PATTERNS.test(subBase)) {
							nestedJars.push({ dir: innerDir, base: subBase, meta: inMeta, depth: depth + 1 });
						}
					} else {
						indexNonClassEntry(innerDir, inPath, inMeta);
					}
				}
			} catch (err) {
				errors.push("Nested JAR " + base + " skipped: " + formatErrorShort(err));
			}
		}

		// Parse mixin configs listed in fabric.mod.json (including nested JiJ) so we know which classes need eager @Mixin inspection
		const mixinConfigs = [];
		const mixinCandidateNames = new Set();
		const mixinPkgPrefixes = [];
		let needFullMixinScan = false;
		for (let i = 0; i < collectedRawMixins.length; i++) {
			const mEntry = collectedRawMixins[i];
			let cfgFile = null;
			if (typeof mEntry === "string") {
				cfgFile = mEntry;
			} else if (mEntry && typeof mEntry === "object" && typeof mEntry.config === "string") {
				if (mEntry.environment === "server") continue;
				cfgFile = mEntry.config;
			}
			if (!cfgFile || seenMixinCfgNames.has(cfgFile)) continue;
			seenMixinCfgNames.add(cfgFile);
			const cfgSlice = allJsonEntries.get(cfgFile);
			const cfgBytes = cfgSlice ? materializeLazyBuffer(cfgSlice) : (outerDir.entries.has(cfgFile) ? extractZipEntry(outerDir, outerDir.entries.get(cfgFile)) : null);
			if (!cfgBytes) continue;
			try {
				const cfgObj = parseLenientJson(decodeUtf8Bytes(cfgBytes));
				let refmapData = null;
				if (cfgObj && typeof cfgObj.refmap === "string") {
					const rmSlice = allJsonEntries.get(cfgObj.refmap);
					const rmBytes = rmSlice ? materializeLazyBuffer(rmSlice) : (outerDir.entries.has(cfgObj.refmap) ? extractZipEntry(outerDir, outerDir.entries.get(cfgObj.refmap)) : null);
					if (rmBytes) {
						try { refmapData = parseLenientJson(decodeUtf8Bytes(rmBytes)); } catch (_e) {}
					}
				}
				if (cfgObj && typeof cfgObj === "object") {
					const pkg = String(cfgObj.package || "").replace(/\./g, "/").replace(/\/+$/, "");
					const hasPlugin = typeof cfgObj.plugin === "string" && cfgObj.plugin.trim().length > 0;
					if (hasPlugin) {
						mixinCandidateNames.add(cfgObj.plugin.trim().replace(/\./g, "/"));
					}
					const listed = []
						.concat(Array.isArray(cfgObj.mixins) ? cfgObj.mixins : [])
						.concat(Array.isArray(cfgObj.client) ? cfgObj.client : []);
					if (listed.length === 0) {
						const serverOnly = !hasPlugin && Array.isArray(cfgObj.server) && cfgObj.server.length > 0;
						if (!serverOnly) {
							needFullMixinScan = true;
							if (pkg) mixinPkgPrefixes.push(pkg + "/");
						}
					} else {
						if (pkg && (hasPlugin || /(?:^|\/)mixins?(?:$|\/)/i.test(pkg))) {
							mixinPkgPrefixes.push(pkg + "/");
						}
						for (let li = 0; li < listed.length; li++) {
							const rel = String(listed[li] || "").replace(/\./g, "/");
							if (rel) mixinCandidateNames.add(pkg ? (pkg + "/" + rel) : rel);
						}
					}
				}
				mixinConfigs.push({ filename: cfgFile, config: cfgObj, refmap: refmapData });
			} catch (err) {
				errors.push("Mixin config parse failed (" + cfgFile + "): " + formatErrorShort(err));
			}
		}

		// Register all valid .class files lazily; eagerly inflate & parse only mixin classes (or tiny JARs)
		const parsedClasses = new Map();
		const eagerAll = (mixinConfigs.length > 0 && needFullMixinScan) || allClassEntries.size <= 32;
		const prevLoadDefer = rt._deferInvalidate;
		rt._deferInvalidate = true;
		try {
			for (const [internalName, lazySlice] of allClassEntries.entries()) {
				if (lazySlice.uncompSize < 10) continue;
				let shouldParseNow = eagerAll || mixinCandidateNames.has(internalName);
				if (!shouldParseNow && mixinCandidateNames.size > 0) {
					const dollarIdx = internalName.indexOf("$");
					if (dollarIdx > 0 && mixinCandidateNames.has(internalName.slice(0, dollarIdx))) {
						shouldParseNow = true;
					}
				}
				if (!shouldParseNow && mixinPkgPrefixes.length > 0) {
					for (let p = 0; p < mixinPkgPrefixes.length; p++) {
						if (internalName.startsWith(mixinPkgPrefixes[p])) {
							shouldParseNow = true;
							break;
						}
					}
				}
				if (shouldParseNow) {
					try {
						const data = materializeLazyBuffer(lazySlice);
						if (!data || data.length < 10 || data[0] !== 0xCA || data[1] !== 0xFE || data[2] !== 0xBA || data[3] !== 0xBE) {
							continue;
						}
						const parsed = parseClass(data);
						parsedClasses.set(parsed.name, parsed);
						rt.defineClass(parsed, true);
						classesLoaded++;
					} catch (err) {
						errors.push("Class parse failed (" + internalName + ".class): " + formatErrorShort(err));
					}
				} else {
					rt._registerLazyClass(internalName, lazySlice, modId);
					classesLoaded++;
				}
			}
		} finally {
			rt._deferInvalidate = prevLoadDefer;
			if (!prevLoadDefer) {
				rt._invalidateCaches();
			}
		}

		// Register mod metadata and custom entrypoints before running entrypoints
		const selfModInfo = { id: modId, name: modName, version: modVersion, description: modDesc };
		rt.mods.set(modId, selfModInfo);
		rt._modsEpoch = (rt._modsEpoch | 0) + 1;
		if (modJson && modJson.entrypoints) {
			rt._registerModEntrypoints(selfModInfo, modJson.entrypoints);
		}

		const modRecord = {
			ok: true,
			id: modId,
			name: modName,
			version: modVersion,
			filename: safeFilename,
			classesLoaded,
			methodsCompiled: 0,
			entrypointsRun,
			mixinsAttached: 0,
			mixinsUnsupported: 0,
			unsupportedTargets,
			mixinReport: null,
			errors,
			summary: ""
		};
		loadedModsById.set(modId, modRecord);
		loadedModsByFilename.set(safeFilename, modRecord);
		modsEpoch = (modsEpoch + 1) | 0;

		try {
			// Run preLaunch entrypoints before mixin attachment (matches Fabric Loader lifecycle)
			const preLaunchEps = normalizeEntrypointList(modJson && modJson.entrypoints && modJson.entrypoints.preLaunch);
			for (let i = 0; i < preLaunchEps.length; i++) {
				const ep = preLaunchEps[i];
				try {
					runEntrypoint(rt, "preLaunch", ep);
					entrypointsRun.push("preLaunch:" + ep);
				} catch (err) {
					errors.push("Entrypoint preLaunch:" + ep + " failed: " + formatErrorShort(err));
				}
			}

			// Attach mixins before running main/client entrypoints so @Accessor/@Invoker/duck interfaces are ready during mod init
			const bridge = getBridge();
			if (bridge && typeof bridge.attachMixins === "function" && mixinConfigs.length > 0) {
				try {
					const mRes = bridge.attachMixins(rt, modRecord, mixinConfigs, parsedClasses);
					if (mRes && typeof mRes === "object") {
						if (typeof mRes.mixinsAttached === "number") mixinsAttached = mRes.mixinsAttached;
						if (typeof mRes.mixinsUnsupported === "number") mixinsUnsupported = mRes.mixinsUnsupported;
						if (mRes.mixinReport) modRecord.mixinReport = mRes.mixinReport;
						if (Array.isArray(mRes.unsupportedTargets)) {
							for (let i = 0; i < mRes.unsupportedTargets.length; i++) {
								unsupportedTargets.push(mRes.unsupportedTargets[i]);
							}
						}
						if (Array.isArray(mRes.errors)) {
							for (let i = 0; i < mRes.errors.length; i++) errors.push(mRes.errors[i]);
						}
					} else {
						mixinsAttached = modRecord.mixinsAttached | 0;
						mixinsUnsupported = modRecord.mixinsUnsupported | 0;
					}
				} catch (err) {
					errors.push("Mixin attachment failed: " + formatErrorShort(err));
				}
			} else if (bridge && typeof bridge.drainDeferredMixins === "function") {
				try { bridge.drainDeferredMixins(rt); } catch (_eDrain) {}
			}

			// Run main entrypoints first, then client entrypoints
			const mainEps = normalizeEntrypointList(modJson && modJson.entrypoints && modJson.entrypoints.main);
			const clientEps = normalizeEntrypointList(modJson && modJson.entrypoints && modJson.entrypoints.client);

			for (let i = 0; i < mainEps.length; i++) {
				const ep = mainEps[i];
				try {
					runEntrypoint(rt, "main", ep);
					entrypointsRun.push("main:" + ep);
				} catch (err) {
					errors.push("Entrypoint main:" + ep + " failed: " + formatErrorShort(err));
				}
			}
			for (let i = 0; i < clientEps.length; i++) {
				const ep = clientEps[i];
				try {
					runEntrypoint(rt, "client", ep);
					entrypointsRun.push("client:" + ep);
				} catch (err) {
					errors.push("Entrypoint client:" + ep + " failed: " + formatErrorShort(err));
				}
			}
		} finally {
			rt.currentModId = prevModId;
		}

		const methodsCompiled = Math.max(0, rt.compiledMethodCount - compiledBefore);
		modRecord.methodsCompiled = methodsCompiled;
		modRecord.mixinsAttached = mixinsAttached;
		modRecord.mixinsUnsupported = mixinsUnsupported;
		modRecord.ok = errors.length === 0 || entrypointsRun.length > 0 || mixinsAttached > 0;

		const summaryParts = [
			modName + " " + modVersion + " (" + modId + ")",
			classesLoaded + " classes",
			methodsCompiled + " compiled"
		];
		if (entrypointsRun.length > 0) summaryParts.push(entrypointsRun.length + " entrypoints");
		if (mixinsAttached > 0) summaryParts.push(mixinsAttached + " mixins attached");
		if (mixinsUnsupported > 0) summaryParts.push(mixinsUnsupported + " mixins unsupported");
		if (errors.length > 0) summaryParts.push(errors.length + " errors");
		modRecord.summary = summaryParts.join(", ");

		loadedModsById.set(modId, modRecord);
		loadedModsByFilename.set(safeFilename, modRecord);
		modsEpoch = (modsEpoch + 1) | 0;
		return modRecord;
	}

	function unloadMod(filenameOrId) {
		const key = String(filenameOrId || "");
		const rec = loadedModsById.get(key) || loadedModsByFilename.get(key);
		if (!rec) return false;
		if (sharedRuntime) {
			sharedRuntime.unregisterMod(rec.id);
			sharedRuntime.unregisterMod(rec.filename);
		}
		loadedModsById.delete(rec.id);
		loadedModsByFilename.delete(rec.filename);
		modsEpoch = (modsEpoch + 1) | 0;
		return true;
	}

	function getModReport(filenameOrId) {
		const key = String(filenameOrId || "");
		return loadedModsById.get(key) || loadedModsByFilename.get(key) || null;
	}

	function listTranslatedMods() {
		return Array.from(loadedModsById.values());
	}

	function getModsEpoch() {
		return modsEpoch;
	}

	function dispatchHook(hookName, ctx) {
		if (!sharedRuntime) return ctx !== undefined ? ctx : {};
		return sharedRuntime.dispatchHook(hookName, ctx);
	}

	function hasHook(hookName) {
		if (!sharedRuntime) return false;
		return sharedRuntime.hasHook(hookName);
	}

	function hasAnyHooks() {
		if (!sharedRuntime) return false;
		return sharedRuntime.hooks.size > 0;
	}

	const api = {
		unzipJar,
		parseClass,
		createRuntime,
		getSharedRuntime,
		loadJar,
		unloadMod,
		getModReport,
		listTranslatedMods,
		getModsEpoch,
		dispatchHook,
		hasHook,
		hasAnyHooks
	};

	if (globalScope) {
		globalScope.EaglerJvmTranslator = api;
		globalScope.MinecraftWebJvmTranslator = api;
	}
	if (typeof module !== "undefined" && module.exports) {
		module.exports = api;
	}
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));
