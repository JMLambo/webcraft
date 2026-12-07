// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import java.io.ByteArrayOutputStream;
import java.util.Arrays;

public final class LanBatchReader {
	public static final int MAX_FRAME_BYTES = 2 * 1024 * 1024;
	public static final int MAX_INPUT_SLICE_BYTES = 2 * 1024 * 1024;
	public static final int MAX_FRAMES_PER_BATCH = 4096;
	public static final int MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

	private static final byte[] MAGIC_BYTES = { 0x7F, 'T', 'W', 'B', '1' };
	private static final byte[] NOTHING = new byte[0];
	private static final int PROBE = 0;
	private static final int PLAIN = 1;
	private static final int BATCH = 2;

	private int mode = PROBE;
	private byte[] held = NOTHING;
	private int remaining;
	private int lengthSoFar;
	private int lengthShift;

	public static byte[] magic() {
		return MAGIC_BYTES.clone();
	}

	public boolean batching() {
		return this.mode == BATCH;
	}

	public byte[] feed(final byte[] slice) {
		if (slice == null) {
			throw new IllegalStateException("null relay frame slice");
		}
		return this.feed(slice, 0, slice.length);
	}

	public byte[] feed(final byte[] data, final int offset, final int length) {
		if (data == null || offset < 0 || length < 0 || offset > data.length || length > data.length - offset) {
			throw new IllegalStateException("invalid relay frame bounds");
		}
		if (length > MAX_INPUT_SLICE_BYTES) {
			throw new IllegalStateException("relay frame slice exceeds max size: " + length);
		}
		if (length == 0) {
			return NOTHING;
		}
		if (this.mode == PLAIN) {
			return offset == 0 && length == data.length ? data : Arrays.copyOfRange(data, offset, offset + length);
		}
		if (this.mode == BATCH) {
			return this.unwrap(data, offset, offset + length);
		}
		byte[] seen = this.held.length == 0
			? (offset == 0 && length == data.length ? data : Arrays.copyOfRange(data, offset, offset + length))
			: concat(this.held, data, offset, length);
		int compare = Math.min(seen.length, 1 + MAGIC_BYTES.length);
		for (int i = 0; i < compare; i++) {
			if (seen[i] != (i == 0 ? MAGIC_BYTES.length : MAGIC_BYTES[i - 1])) {
				this.mode = PLAIN;
				this.held = NOTHING;
				return seen;
			}
		}
		if (seen.length < 1 + MAGIC_BYTES.length) {
			this.held = seen;
			return NOTHING;
		}
		this.mode = BATCH;
		this.held = NOTHING;
		return this.unwrap(seen, 1 + MAGIC_BYTES.length, seen.length);
	}

	private byte[] unwrap(final byte[] data, final int from, final int end) {
		int length = end - from;
		if (length <= 0) {
			return NOTHING;
		}
		if (this.remaining >= length) {
			this.remaining -= length;
			return from == 0 && end == data.length ? data : Arrays.copyOfRange(data, from, end);
		}
		ByteArrayOutputStream out = new ByteArrayOutputStream(Math.min(length, MAX_OUTPUT_BYTES));
		int at = from;
		int framesInBatch = 0;
		int emitted = 0;
		while (at < end) {
			if (this.remaining > 0) {
				int n = Math.min(this.remaining, end - at);
				if (emitted + n > MAX_OUTPUT_BYTES) {
					throw new IllegalStateException("batched relay frame output exceeds max limit");
				}
				out.write(data, at, n);
				emitted += n;
				at += n;
				this.remaining -= n;
			} else {
				int b = data[at++] & 0xFF;
				if (this.lengthShift >= 21) {
					throw new IllegalStateException("batched relay frame length is wider than 21 bits");
				}
				this.lengthSoFar |= (b & 127) << this.lengthShift;
				this.lengthShift += 7;
				if ((b & 128) == 0) {
					int declared = this.lengthSoFar;
					this.lengthSoFar = 0;
					this.lengthShift = 0;
					if (declared <= 0 || declared > MAX_FRAME_BYTES) {
						throw new IllegalStateException("batched relay frame length out of bounds: " + declared);
					}
					if (++framesInBatch > MAX_FRAMES_PER_BATCH) {
						throw new IllegalStateException("too many subframes in single relay batch");
					}
					this.remaining = declared;
				} else if (this.lengthShift >= 21) {
					throw new IllegalStateException("batched relay frame length is wider than 21 bits");
				}
			}
		}
		return out.toByteArray();
	}

	private static byte[] concat(final byte[] a, final byte[] b, final int bOff, final int bLen) {
		byte[] out = Arrays.copyOf(a, a.length + bLen);
		System.arraycopy(b, bOff, out, a.length, bLen);
		return out;
	}
}
