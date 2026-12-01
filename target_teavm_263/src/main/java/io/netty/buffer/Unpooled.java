// minecraft-web by chiikabu (https://github.com/chiikabu)

package io.netty.buffer;

public final class Unpooled {
	public static final ByteBuf EMPTY_BUFFER = new ByteBuf(new byte[0]) {
		@Override
		public int refCnt() {
			return 1;
		}

		@Override
		public ByteBuf retain() {
			return this;
		}

		@Override
		public ByteBuf retain(final int increment) {
			return this;
		}

		@Override
		public ByteBuf touch() {
			return this;
		}

		@Override
		public ByteBuf touch(final Object hint) {
			return this;
		}

		@Override
		public boolean release() {
			return false;
		}

		@Override
		public boolean release(final int decrement) {
			return false;
		}
	};

	private Unpooled() {
	}

	public static ByteBuf wrappedBuffer(final byte[] array) {
		return new ByteBuf(array);
	}

	public static ByteBuf wrappedBuffer(final byte[] array, final int offset, final int length) {
		if (offset < 0 || length < 0 || offset > array.length - length) {
			throw new IndexOutOfBoundsException("offset: " + offset + ", length: " + length + " (expected: 0.." + array.length + ")");
		}
		return length == 0 ? EMPTY_BUFFER : new ByteBuf(array, offset, length);
	}

	public static ByteBuf copiedBuffer(final byte[] array) {
		return new ByteBuf(array.clone());
	}

	public static ByteBuf buffer() {
		return new ByteBuf(new byte[256], true, Integer.MAX_VALUE);
	}

	public static ByteBuf buffer(final int initialCapacity) {
		return new ByteBuf(new byte[initialCapacity], true, Integer.MAX_VALUE);
	}

	public static ByteBuf buffer(final int initialCapacity, final int maxCapacity) {
		return new ByteBuf(new byte[initialCapacity], true, maxCapacity);
	}

	public static ByteBuf directBuffer(final int initialCapacity) {
		return buffer(initialCapacity);
	}
}
