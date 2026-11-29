// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.jpountz.lz4;

import java.io.EOFException;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import net.minecraft.client.web.WebSimdKernels;

/**
 * Standard {@code net.jpountz.lz4.LZ4Block} framing input stream matching the
 * exact wire format used by Minecraft 1.20.5-26.3 ({@code RegionFileVersion.VERSION_LZ4}).
 *
 * <p>Uses the zero-copy WASM LZ4 + SIMD XXHash32 kernels via {@link WebSimdKernels}
 * when available, with a bit-identical pure-Java fallback.
 */
public class LZ4BlockInputStream extends FilterInputStream {
	private final boolean stopOnEmptyBlock;
	private final int[] hashScratch = new int[1];
	private byte[] buffer;
	private byte[] compressedBuffer;
	private int originalLen;
	private int o;
	private boolean finished;

	public LZ4BlockInputStream(final InputStream in) {
		this(in, true);
	}

	public LZ4BlockInputStream(final InputStream in, final boolean stopOnEmptyBlock) {
		super(in);
		this.stopOnEmptyBlock = stopOnEmptyBlock;
		this.buffer = new byte[0];
		this.compressedBuffer = new byte[LZ4BlockOutputStream.HEADER_LENGTH];
		this.originalLen = 0;
		this.o = 0;
		this.finished = false;
	}

	@Override
	public int available() throws IOException {
		return this.originalLen - this.o;
	}

	@Override
	public int read() throws IOException {
		if (this.finished) {
			return -1;
		}
		if (this.o == this.originalLen) {
			refill();
		}
		if (this.finished) {
			return -1;
		}
		return this.buffer[this.o++] & 0xFF;
	}

	@Override
	public int read(final byte[] b, final int off, int len) throws IOException {
		if (b == null) {
			throw new NullPointerException();
		}
		if (off < 0 || len < 0 || off > b.length - len) {
			throw new IndexOutOfBoundsException();
		}
		if (this.finished) {
			return -1;
		}
		if (this.o == this.originalLen) {
			refill();
		}
		if (this.finished) {
			return -1;
		}
		len = Math.min(len, this.originalLen - this.o);
		System.arraycopy(this.buffer, this.o, b, off, len);
		this.o += len;
		return len;
	}

	@Override
	public int read(final byte[] b) throws IOException {
		return read(b, 0, b.length);
	}

	@Override
	public long skip(final long n) throws IOException {
		if (n <= 0L || this.finished) {
			return 0L;
		}
		if (this.o == this.originalLen) {
			refill();
		}
		if (this.finished) {
			return 0L;
		}
		int skipped = (int) Math.min(n, this.originalLen - this.o);
		this.o += skipped;
		return skipped;
	}

	private void refill() throws IOException {
		while (true) {
			if (!tryReadFully(this.compressedBuffer, LZ4BlockOutputStream.HEADER_LENGTH)) {
				if (!this.stopOnEmptyBlock) {
					this.finished = true;
					return;
				}
				throw new EOFException("Stream ended prematurely");
			}

			for (int i = 0; i < LZ4BlockOutputStream.MAGIC_LENGTH; i++) {
				if (this.compressedBuffer[i] != LZ4BlockOutputStream.MAGIC[i]) {
					throw new IOException("Stream is corrupted");
				}
			}

			int token = this.compressedBuffer[LZ4BlockOutputStream.MAGIC_LENGTH] & 0xFF;
			int compressMethod = token & 0xF0;
			int compressionLevel = LZ4BlockOutputStream.COMPRESSION_LEVEL_BASE + (token & 0x0F);
			if (compressMethod != LZ4BlockOutputStream.COMPRESSION_METHOD_RAW
				&& compressMethod != LZ4BlockOutputStream.COMPRESSION_METHOD_LZ4) {
				throw new IOException("Stream is corrupted");
			}

			int compressedLen = LZ4BlockOutputStream.readIntLE(this.compressedBuffer, LZ4BlockOutputStream.MAGIC_LENGTH + 1);
			this.originalLen = LZ4BlockOutputStream.readIntLE(this.compressedBuffer, LZ4BlockOutputStream.MAGIC_LENGTH + 5);
			int check = LZ4BlockOutputStream.readIntLE(this.compressedBuffer, LZ4BlockOutputStream.MAGIC_LENGTH + 9);

			if (this.originalLen > (1 << compressionLevel)
				|| this.originalLen < 0
				|| compressedLen < 0
				|| (this.originalLen == 0 && compressedLen != 0)
				|| (this.originalLen != 0 && compressedLen == 0)
				|| (compressMethod == LZ4BlockOutputStream.COMPRESSION_METHOD_RAW && this.originalLen != compressedLen)) {
				throw new IOException("Stream is corrupted");
			}

			if (this.originalLen == 0 && compressedLen == 0) {
				if (check != 0) {
					throw new IOException("Stream is corrupted");
				}
				if (this.stopOnEmptyBlock) {
					this.finished = true;
					return;
				}
				continue;
			}

			if (this.buffer.length < this.originalLen) {
				this.buffer = new byte[Math.max(this.originalLen, (this.buffer.length * 3) / 2)];
			}

			int actualCheck;
			if (compressMethod == LZ4BlockOutputStream.COMPRESSION_METHOD_RAW) {
				readFully(this.buffer, this.originalLen);
				if (WebSimdKernels.xxHash32(this.buffer, 0, this.originalLen, LZ4BlockOutputStream.DEFAULT_SEED, this.hashScratch)) {
					actualCheck = this.hashScratch[0] & LZ4BlockOutputStream.CHECKSUM_MASK;
				} else {
					actualCheck = LZ4BlockOutputStream.xxHash32Java(this.buffer, 0, this.originalLen, LZ4BlockOutputStream.DEFAULT_SEED)
						& LZ4BlockOutputStream.CHECKSUM_MASK;
				}
			} else {
				if (this.compressedBuffer.length < compressedLen) {
					this.compressedBuffer = new byte[Math.max(compressedLen, (this.compressedBuffer.length * 3) / 2)];
				}
				readFully(this.compressedBuffer, compressedLen);
				int decLen = WebSimdKernels.lz4DecompressBlockWithHash(
					this.compressedBuffer, 0, compressedLen,
					this.buffer, 0, this.originalLen,
					LZ4BlockOutputStream.DEFAULT_SEED, this.hashScratch
				);
				if (decLen == Integer.MIN_VALUE) {
					decLen = LZ4BlockOutputStream.decompressBlockJava(
						this.compressedBuffer, 0, compressedLen,
						this.buffer, 0, this.originalLen
					);
					if (decLen != this.originalLen) {
						throw new IOException("Stream is corrupted");
					}
					actualCheck = LZ4BlockOutputStream.xxHash32Java(this.buffer, 0, this.originalLen, LZ4BlockOutputStream.DEFAULT_SEED)
						& LZ4BlockOutputStream.CHECKSUM_MASK;
				} else {
					if (decLen != this.originalLen) {
						throw new IOException("Stream is corrupted");
					}
					actualCheck = this.hashScratch[0] & LZ4BlockOutputStream.CHECKSUM_MASK;
				}
			}

			if (actualCheck != check) {
				throw new IOException("Stream is corrupted");
			}
			this.o = 0;
			return;
		}
	}

	private boolean tryReadFully(final byte[] b, final int len) throws IOException {
		int read = 0;
		while (read < len) {
			int r = this.in.read(b, read, len - read);
			if (r < 0) {
				return false;
			}
			read += r;
		}
		return true;
	}

	private void readFully(final byte[] b, final int len) throws IOException {
		if (!tryReadFully(b, len)) {
			throw new EOFException("Stream ended prematurely");
		}
	}

	@Override
	public boolean markSupported() {
		return false;
	}

	@Override
	public void mark(final int readlimit) {
	}

	@Override
	public void reset() throws IOException {
		throw new IOException("mark/reset not supported");
	}
}
