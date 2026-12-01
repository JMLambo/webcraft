// minecraft-web by chiikabu (https://github.com/chiikabu)

package io.netty.channel.worker;

import io.netty.buffer.ByteBuf;
import io.netty.buffer.Unpooled;
import io.netty.channel.AbstractChannel;
import io.netty.channel.ChannelPromise;
import io.netty.util.ReferenceCountUtil;
import java.net.SocketAddress;
import java.nio.channels.ClosedChannelException;
import java.util.ArrayDeque;
import java.util.Queue;
import net.minecraft.network.HiddenByteBuf;

public class WorkerChannel extends AbstractChannel {
	public interface Transport {
		void send(byte[] packet);

		default void send(final byte[] packet, final int offset, final int length) {
			if (offset == 0 && length == packet.length) {
				this.send(packet);
			} else {
				byte[] copy = new byte[length];
				System.arraycopy(packet, offset, copy, 0, length);
				this.send(copy);
			}
		}

		default void sendBatch(final byte[] frame) {
			this.sendBatch(frame, 0, frame.length);
		}

		default void sendBatch(final byte[] frame, final int offset, final int length) {
			int at = offset;
			int end = offset + length;
			while (at + 4 <= end) {
				int pktLen = (frame[at] & 255) << 24 | (frame[at + 1] & 255) << 16 | (frame[at + 2] & 255) << 8 | frame[at + 3] & 255;
				at += 4;
				this.send(frame, at, pktLen);
				at += pktLen;
			}
		}

		void close();
	}

	private static final int SCRATCH_MAX_RETAIN = 262_144;

	private final SocketAddress localAddress;
	private final SocketAddress remoteAddress;
	private final Transport transport;
	private final Queue<ByteBuf> outbound = new ArrayDeque<>();
	private byte[] flushScratch;

	public WorkerChannel(final SocketAddress localAddress, final SocketAddress remoteAddress, final Transport transport) {
		this.localAddress = localAddress;
		this.remoteAddress = remoteAddress;
		this.transport = transport;
	}

	public void onPacket(final byte[] packet) {
		this.onPacket(packet, 0, packet.length);
	}

	public void onPacket(final byte[] packet, final int offset, final int length) {
		if (!this.isOpen()) {
			return;
		}
		final ByteBuf buf = (offset == 0 && length == packet.length)
			? Unpooled.wrappedBuffer(packet)
			: Unpooled.wrappedBuffer(packet, offset, length);
		this.pipeline().fireChannelRead(buf);
	}

	@Override
	public SocketAddress localAddress() {
		return this.localAddress;
	}

	@Override
	public SocketAddress remoteAddress() {
		return this.remoteAddress;
	}

	@Override
	protected void doWrite(final Object msg, final ChannelPromise promise) {
		if (!this.isOpen()) {
			ReferenceCountUtil.release(msg);
			promise.tryFailure(new ClosedChannelException());
			return;
		}
		if (!(HiddenByteBuf.unpack(msg) instanceof ByteBuf buf)) {
			ReferenceCountUtil.release(msg);
			promise.tryFailure(new IllegalArgumentException("worker channel writes ByteBufs, got " + msg));
			return;
		}
		this.outbound.add(buf);
		promise.trySuccess();
	}

	private byte[] acquireScratch(final int length) {
		if (length > SCRATCH_MAX_RETAIN) {
			return new byte[length];
		}
		byte[] buf = this.flushScratch;
		if (buf == null || buf.length < length) {
			int cap = buf == null ? 4096 : buf.length;
			while (cap < length) {
				cap <<= 1;
			}
			if (cap > SCRATCH_MAX_RETAIN) {
				cap = SCRATCH_MAX_RETAIN;
			}
			buf = new byte[cap];
			this.flushScratch = buf;
		}
		return buf;
	}

	@Override
	protected void doFlush() {
		if (this.outbound.size() > 1 && this.isOpen() && this.transport != null) {
			int total = 0;
			for (ByteBuf queued : this.outbound) {
				total += 4 + queued.readableBytes();
			}
			byte[] frame = acquireScratch(total);
			int at = 0;
			ByteBuf queued;
			while ((queued = this.outbound.poll()) != null) {
				try {
					int length = queued.readableBytes();
					frame[at] = (byte)(length >>> 24);
					frame[at + 1] = (byte)(length >>> 16);
					frame[at + 2] = (byte)(length >>> 8);
					frame[at + 3] = (byte)length;
					queued.getBytes(queued.readerIndex(), frame, at + 4, length);
					at += 4 + length;
				} finally {
					ReferenceCountUtil.release(queued);
				}
			}
			this.transport.sendBatch(frame, 0, total);
			return;
		}
		ByteBuf buf;
		while ((buf = this.outbound.poll()) != null) {
			try {
				if (this.isOpen() && this.transport != null) {
					int length = buf.readableBytes();
					if (buf.hasArray()) {
						this.transport.send(buf.array(), buf.arrayOffset() + buf.readerIndex(), length);
					} else {
						byte[] scratch = acquireScratch(length);
						buf.getBytes(buf.readerIndex(), scratch, 0, length);
						this.transport.send(scratch, 0, length);
					}
				}
			} finally {
				ReferenceCountUtil.release(buf);
			}
		}
	}

	@Override
	protected void doClose() {
		WorkerChannelRegistry.onClientClosed(this);
		ByteBuf buf;
		while ((buf = this.outbound.poll()) != null) {
			ReferenceCountUtil.release(buf);
		}
		this.flushScratch = null;
		if (this.transport != null) {
			this.transport.close();
		}
	}
}
