// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.jpountz.lz4;

import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Arrays;
import net.minecraft.client.web.WebSimdKernels;

/**
 * Standard {@code net.jpountz.lz4.LZ4Block} framing output stream matching the
 * exact wire format used by Minecraft 1.20.5-26.3 ({@code RegionFileVersion.VERSION_LZ4}).
 *
 * <p>Uses the zero-copy WASM LZ4 + SIMD XXHash32 kernels via {@link WebSimdKernels}
 * when available, with a bit-identical pure-Java fallback.
 */
public class LZ4BlockOutputStream extends FilterOutputStream {
	static final byte[] MAGIC = new byte[] { 'L', 'Z', '4', 'B', 'l', 'o', 'c', 'k' };
	static final int MAGIC_LENGTH = MAGIC.length;
	static final int HEADER_LENGTH = MAGIC_LENGTH + 1 + 4 + 4 + 4; // 21 bytes

	static final int COMPRESSION_LEVEL_BASE = 10;
	static final int MIN_BLOCK_SIZE = 64;
	static final int MAX_BLOCK_SIZE = 1 << (COMPRESSION_LEVEL_BASE + 0x0F); // 32 MiB
	static final int DEFAULT_BLOCK_SIZE = 1 << 16; // 64 KiB

	static final int COMPRESSION_METHOD_RAW = 0x10;
	static final int COMPRESSION_METHOD_LZ4 = 0x20;

	static final int DEFAULT_SEED = 0x9747b28c;
	static final int CHECKSUM_MASK = 0x0FFFFFFF;

	private static final int XXH_PRIME1 = -1640531535; // 0x9E3779B1
	private static final int XXH_PRIME2 = -2048144777; // 0x85EBCA77
	private static final int XXH_PRIME3 = -1028477379; // 0xC2B2AE3D
	private static final int XXH_PRIME4 = 668265263;   // 0x27D4EB2F
	private static final int XXH_PRIME5 = 374761393;   // 0x165667B1

	private static final int LZ4_HASH_LOG = 12;
	private static final int LZ4_HASH_SIZE = 1 << LZ4_HASH_LOG;
	private static final int LZ4_MIN_MATCH = 4;
	private static final int LZ4_LAST_LITERALS = 5;
	private static final int LZ4_MF_LIMIT = 12;
	private static final int LZ4_MAX_DISTANCE = 65535;

	private static byte[] pooledBuffer;
	private static byte[] pooledCompressedBuffer;
	private static int[] pooledHashTable;

	private final int blockSize;
	private final int compressionLevel;
	private byte[] buffer;
	private byte[] compressedBuffer;
	private final boolean syncFlush;
	private final int[] hashScratch = new int[1];
	private int[] javaHashTable;
	private boolean finished;
	private boolean released;
	private int o;

	public LZ4BlockOutputStream(final OutputStream out) {
		this(out, DEFAULT_BLOCK_SIZE, false);
	}

	public LZ4BlockOutputStream(final OutputStream out, final int blockSize) {
		this(out, blockSize, false);
	}

	public LZ4BlockOutputStream(final OutputStream out, final int blockSize, final boolean syncFlush) {
		super(out);
		this.blockSize = blockSize;
		this.compressionLevel = compressionLevel(blockSize);
		if (blockSize == DEFAULT_BLOCK_SIZE && pooledBuffer != null) {
			this.buffer = pooledBuffer;
			pooledBuffer = null;
		} else {
			this.buffer = new byte[blockSize];
		}
		if (blockSize == DEFAULT_BLOCK_SIZE && pooledCompressedBuffer != null) {
			this.compressedBuffer = pooledCompressedBuffer;
			pooledCompressedBuffer = null;
		} else {
			this.compressedBuffer = new byte[HEADER_LENGTH + blockSize];
			System.arraycopy(MAGIC, 0, this.compressedBuffer, 0, MAGIC_LENGTH);
		}
		this.syncFlush = syncFlush;
		this.o = 0;
		this.finished = false;
	}

	private static int compressionLevel(final int blockSize) {
		if (blockSize < MIN_BLOCK_SIZE) {
			throw new IllegalArgumentException("blockSize must be >= " + MIN_BLOCK_SIZE + ", got " + blockSize);
		}
		if (blockSize > MAX_BLOCK_SIZE) {
			throw new IllegalArgumentException("blockSize must be <= " + MAX_BLOCK_SIZE + ", got " + blockSize);
		}
		int level = 32 - Integer.numberOfLeadingZeros(blockSize - 1);
		return Math.max(0, level - COMPRESSION_LEVEL_BASE);
	}

	private void ensureNotFinished() {
		if (this.finished) {
			throw new IllegalStateException("This stream is already closed");
		}
	}

	@Override
	public void write(final int b) throws IOException {
		ensureNotFinished();
		if (this.o == this.blockSize) {
			flushBufferedData();
		}
		this.buffer[this.o++] = (byte) b;
	}

	@Override
	public void write(final byte[] b, int off, int len) throws IOException {
		if (b == null) {
			throw new NullPointerException();
		}
		if (off < 0 || len < 0 || off > b.length - len) {
			throw new IndexOutOfBoundsException();
		}
		ensureNotFinished();
		while (this.o + len > this.blockSize) {
			int l = this.blockSize - this.o;
			System.arraycopy(b, off, this.buffer, this.o, l);
			this.o = this.blockSize;
			flushBufferedData();
			off += l;
			len -= l;
		}
		System.arraycopy(b, off, this.buffer, this.o, len);
		this.o += len;
	}

	@Override
	public void write(final byte[] b) throws IOException {
		ensureNotFinished();
		write(b, 0, b.length);
	}

	private void flushBufferedData() throws IOException {
		int origLen = this.o;
		if (origLen == 0) {
			return;
		}
		int compLen = WebSimdKernels.lz4CompressBlockWithHash(
			this.buffer, 0, origLen,
			this.compressedBuffer, HEADER_LENGTH, origLen - 1,
			DEFAULT_SEED, this.hashScratch
		);
		int check;
		if (compLen == Integer.MIN_VALUE) {
			check = xxHash32Java(this.buffer, 0, origLen, DEFAULT_SEED) & CHECKSUM_MASK;
			if (origLen > 1) {
				if (this.javaHashTable == null) {
					if (pooledHashTable != null) {
						this.javaHashTable = pooledHashTable;
						pooledHashTable = null;
					} else {
						this.javaHashTable = new int[LZ4_HASH_SIZE];
					}
				}
				compLen = compressBlockJava(
					this.buffer, 0, origLen,
					this.compressedBuffer, HEADER_LENGTH, origLen - 1,
					this.javaHashTable
				);
			} else {
				compLen = 0;
			}
		} else {
			check = this.hashScratch[0] & CHECKSUM_MASK;
		}

		int compressMethod;
		if (compLen > 0 && compLen < origLen) {
			compressMethod = COMPRESSION_METHOD_LZ4;
		} else {
			compressMethod = COMPRESSION_METHOD_RAW;
			compLen = origLen;
			System.arraycopy(this.buffer, 0, this.compressedBuffer, HEADER_LENGTH, origLen);
		}

		this.compressedBuffer[MAGIC_LENGTH] = (byte) (compressMethod | this.compressionLevel);
		writeIntLE(compLen, this.compressedBuffer, MAGIC_LENGTH + 1);
		writeIntLE(origLen, this.compressedBuffer, MAGIC_LENGTH + 5);
		writeIntLE(check, this.compressedBuffer, MAGIC_LENGTH + 9);
		this.out.write(this.compressedBuffer, 0, HEADER_LENGTH + compLen);
		this.o = 0;
	}

	@Override
	public void flush() throws IOException {
		if (this.out != null) {
			if (this.syncFlush) {
				flushBufferedData();
			}
			this.out.flush();
		}
	}

	public void finish() throws IOException {
		ensureNotFinished();
		flushBufferedData();
		this.compressedBuffer[MAGIC_LENGTH] = (byte) (COMPRESSION_METHOD_RAW | this.compressionLevel);
		writeIntLE(0, this.compressedBuffer, MAGIC_LENGTH + 1);
		writeIntLE(0, this.compressedBuffer, MAGIC_LENGTH + 5);
		writeIntLE(0, this.compressedBuffer, MAGIC_LENGTH + 9);
		this.out.write(this.compressedBuffer, 0, HEADER_LENGTH);
		this.finished = true;
		this.out.flush();
	}

	private void releaseBuffers() {
		if (this.released) {
			return;
		}
		this.released = true;
		if (this.blockSize == DEFAULT_BLOCK_SIZE) {
			if (this.buffer != null && pooledBuffer == null) {
				pooledBuffer = this.buffer;
			}
			if (this.compressedBuffer != null && pooledCompressedBuffer == null) {
				pooledCompressedBuffer = this.compressedBuffer;
			}
		}
		if (this.javaHashTable != null && pooledHashTable == null) {
			pooledHashTable = this.javaHashTable;
		}
		this.buffer = null;
		this.compressedBuffer = null;
		this.javaHashTable = null;
	}

	@Override
	public void close() throws IOException {
		try {
			if (!this.finished) {
				finish();
			}
		} finally {
			releaseBuffers();
			if (this.out != null) {
				OutputStream target = this.out;
				this.out = null;
				target.close();
			}
		}
	}

	static void writeIntLE(final int i, final byte[] buf, final int off) {
		buf[off] = (byte) i;
		buf[off + 1] = (byte) (i >>> 8);
		buf[off + 2] = (byte) (i >>> 16);
		buf[off + 3] = (byte) (i >>> 24);
	}

	static int readIntLE(final byte[] buf, final int off) {
		return (buf[off] & 0xFF)
			| ((buf[off + 1] & 0xFF) << 8)
			| ((buf[off + 2] & 0xFF) << 16)
			| ((buf[off + 3] & 0xFF) << 24);
	}

	static int xxHash32Java(final byte[] buf, int off, final int len, final int seed) {
		final int end = off + len;
		int h32;
		if (len >= 16) {
			final int limit = end - 16;
			int v1 = seed + XXH_PRIME1 + XXH_PRIME2;
			int v2 = seed + XXH_PRIME2;
			int v3 = seed;
			int v4 = seed - XXH_PRIME1;
			do {
				v1 = Integer.rotateLeft(v1 + readIntLE(buf, off) * XXH_PRIME2, 13) * XXH_PRIME1;
				off += 4;
				v2 = Integer.rotateLeft(v2 + readIntLE(buf, off) * XXH_PRIME2, 13) * XXH_PRIME1;
				off += 4;
				v3 = Integer.rotateLeft(v3 + readIntLE(buf, off) * XXH_PRIME2, 13) * XXH_PRIME1;
				off += 4;
				v4 = Integer.rotateLeft(v4 + readIntLE(buf, off) * XXH_PRIME2, 13) * XXH_PRIME1;
				off += 4;
			} while (off <= limit);
			h32 = Integer.rotateLeft(v1, 1)
				+ Integer.rotateLeft(v2, 7)
				+ Integer.rotateLeft(v3, 12)
				+ Integer.rotateLeft(v4, 18);
		} else {
			h32 = seed + XXH_PRIME5;
		}

		h32 += len;
		while (off <= end - 4) {
			h32 = Integer.rotateLeft(h32 + readIntLE(buf, off) * XXH_PRIME3, 17) * XXH_PRIME4;
			off += 4;
		}
		while (off < end) {
			h32 = Integer.rotateLeft(h32 + (buf[off++] & 0xFF) * XXH_PRIME5, 11) * XXH_PRIME1;
		}

		h32 ^= h32 >>> 15;
		h32 *= XXH_PRIME2;
		h32 ^= h32 >>> 13;
		h32 *= XXH_PRIME3;
		h32 ^= h32 >>> 16;
		return h32;
	}

	private static int lz4Hash4(final int seq) {
		return (seq * XXH_PRIME1) >>> (32 - LZ4_HASH_LOG);
	}

	static int compressBlockJava(
		final byte[] src, final int srcOff, final int srcLen,
		final byte[] dst, final int dstOff, final int dstCap,
		final int[] hashTable
	) {
		if (srcLen <= 0 || dstCap <= 0) {
			return 0;
		}
		int op = 0;
		int anchor = 0;

		if (srcLen >= LZ4_MF_LIMIT + 1) {
			Arrays.fill(hashTable, -1);
			final int mfLimit = srcLen - LZ4_MF_LIMIT;
			final int matchLimit = srcLen - LZ4_LAST_LITERALS;
			hashTable[lz4Hash4(readIntLE(src, srcOff))] = 0;
			int ip = 1;

			mainLoop:
			while (true) {
				int ref;
				int miss = 0;
				while (true) {
					if (ip > mfLimit) {
						break mainLoop;
					}
					int seq = readIntLE(src, srcOff + ip);
					int h = lz4Hash4(seq);
					int cand = hashTable[h];
					hashTable[h] = ip;
					if (cand >= 0 && (ip - cand) <= LZ4_MAX_DISTANCE && readIntLE(src, srcOff + cand) == seq) {
						ref = cand;
						break;
					}
					int step = 1 + (miss >>> 6);
					miss++;
					ip += step;
				}

				while (ip > anchor && ref > 0 && src[srcOff + ip - 1] == src[srcOff + ref - 1]) {
					ip--;
					ref--;
				}

				int matchStart = ip;
				int offset = ip - ref;
				int ip2 = ip + LZ4_MIN_MATCH;
				int ref2 = ref + LZ4_MIN_MATCH;
				while (ip2 + 4 <= matchLimit && readIntLE(src, srcOff + ip2) == readIntLE(src, srcOff + ref2)) {
					ip2 += 4;
					ref2 += 4;
				}
				while (ip2 < matchLimit && src[srcOff + ip2] == src[srcOff + ref2]) {
					ip2++;
					ref2++;
				}
				int matchLen = ip2 - matchStart;

				int litLen = matchStart - anchor;
				int litExtra = litLen >= 15 ? ((litLen - 15) / 255 + 1) : 0;
				int mlCode = matchLen - LZ4_MIN_MATCH;
				int mlExtra = mlCode >= 15 ? ((mlCode - 15) / 255 + 1) : 0;
				int seqBytes = 1 + litExtra + litLen + 2 + mlExtra;
				if (op > dstCap - seqBytes) {
					return 0;
				}

				int litNib = Math.min(litLen, 15);
				int mlNib = Math.min(mlCode, 15);
				dst[dstOff + op++] = (byte) ((litNib << 4) | mlNib);
				if (litLen >= 15) {
					int rem = litLen - 15;
					while (rem >= 255) {
						dst[dstOff + op++] = (byte) 255;
						rem -= 255;
					}
					dst[dstOff + op++] = (byte) rem;
				}
				if (litLen > 0) {
					System.arraycopy(src, srcOff + anchor, dst, dstOff + op, litLen);
					op += litLen;
				}
				dst[dstOff + op++] = (byte) offset;
				dst[dstOff + op++] = (byte) (offset >>> 8);
				if (mlCode >= 15) {
					int rem = mlCode - 15;
					while (rem >= 255) {
						dst[dstOff + op++] = (byte) 255;
						rem -= 255;
					}
					dst[dstOff + op++] = (byte) rem;
				}

				ip = ip2;
				anchor = ip;
				if (ip > mfLimit) {
					break;
				}
				hashTable[lz4Hash4(readIntLE(src, srcOff + ip - 2))] = ip - 2;
			}
		}

		int lastLit = srcLen - anchor;
		int lastExtra = lastLit >= 15 ? ((lastLit - 15) / 255 + 1) : 0;
		if (op > dstCap - (1 + lastExtra + lastLit)) {
			return 0;
		}
		int litNib = Math.min(lastLit, 15);
		dst[dstOff + op++] = (byte) (litNib << 4);
		if (lastLit >= 15) {
			int rem = lastLit - 15;
			while (rem >= 255) {
				dst[dstOff + op++] = (byte) 255;
				rem -= 255;
			}
			dst[dstOff + op++] = (byte) rem;
		}
		if (lastLit > 0) {
			System.arraycopy(src, srcOff + anchor, dst, dstOff + op, lastLit);
			op += lastLit;
		}
		return op;
	}

	static int decompressBlockJava(
		final byte[] src, final int srcOff, final int srcLen,
		final byte[] dst, final int dstOff, final int dstCap
	) {
		if (srcLen < 0 || dstCap < 0) {
			return -1;
		}
		if (srcLen == 0) {
			return 0;
		}
		int ip = srcOff;
		final int srcEnd = srcOff + srcLen;
		int op = dstOff;
		final int dstEnd = dstOff + dstCap;

		while (ip < srcEnd) {
			int token = src[ip++] & 0xFF;
			int litLen = token >>> 4;
			if (litLen == 15) {
				int s;
				do {
					if (ip >= srcEnd) {
						return -1;
					}
					s = src[ip++] & 0xFF;
					litLen += s;
					if (litLen > dstCap) {
						return -1;
					}
				} while (s == 255);
			}
			if (srcEnd - ip < litLen || dstEnd - op < litLen) {
				return -1;
			}
			if (litLen > 0) {
				System.arraycopy(src, ip, dst, op, litLen);
				ip += litLen;
				op += litLen;
			}
			if (ip >= srcEnd) {
				break;
			}
			if (srcEnd - ip < 2) {
				return -1;
			}
			int offset = (src[ip] & 0xFF) | ((src[ip + 1] & 0xFF) << 8);
			ip += 2;
			if (offset == 0 || offset > op - dstOff) {
				return -1;
			}
			int matchLen = (token & 15) + LZ4_MIN_MATCH;
			if ((token & 15) == 15) {
				int s;
				do {
					if (ip >= srcEnd) {
						return -1;
					}
					s = src[ip++] & 0xFF;
					matchLen += s;
					if (matchLen > dstCap) {
						return -1;
					}
				} while (s == 255);
			}
			if (dstEnd - op < matchLen) {
				return -1;
			}
			int match = op - offset;
			if (offset >= matchLen) {
				System.arraycopy(dst, match, dst, op, matchLen);
				op += matchLen;
			} else {
				for (int i = 0; i < matchLen; i++) {
					dst[op++] = dst[match + i];
				}
			}
		}
		return op - dstOff;
	}
}
