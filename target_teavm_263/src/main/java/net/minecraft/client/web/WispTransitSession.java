// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

public final class WispTransitSession {
	public interface Socket {
		void send(byte[] frame);

		void close();
	}

	public interface Sink {
		void data(byte[] mcBytes);

		default void data(final byte[] frame, final int offset, final int length) {
			byte[] copy = new byte[length];
			System.arraycopy(frame, offset, copy, 0, length);
			this.data(copy);
		}

		void closed(int reason);
	}

	private final Socket socket;
	private final Sink sink;
	private final int streamId;
	private final String host;
	private final int port;
	private boolean closed;

	public WispTransitSession(final Socket socket, final Sink sink, final int streamId,
			final String host, final int port) {
		this.socket = socket;
		this.sink = sink;
		this.streamId = streamId;
		this.host = host;
		this.port = port;
	}

	public void start() {
		this.socket.send(WispCodec.connect(this.streamId, this.host, this.port));
	}

	public void send(final byte[] mcBytes) {
		if (!this.closed && mcBytes != null && mcBytes.length <= WispCodec.MAX_FRAME_BYTES - WispCodec.HEADER_BYTES) {
			this.socket.send(WispCodec.data(this.streamId, mcBytes));
		}
	}

	public void onFrame(final byte[] frame) {
		if (this.closed || frame == null) {
			return;
		}
		if (frame.length < WispCodec.HEADER_BYTES || frame.length > WispCodec.MAX_FRAME_BYTES) {
			this.closed = true;
			this.socket.close();
			this.sink.closed(WispCodec.CLOSE_PROTOCOL_ERROR);
			return;
		}
		int type;
		int id;
		try {
			type = WispCodec.type(frame);
			id = WispCodec.streamId(frame);
		} catch (RuntimeException e) {
			this.closed = true;
			this.socket.close();
			this.sink.closed(WispCodec.CLOSE_PROTOCOL_ERROR);
			return;
		}
		switch (type) {
			case WispCodec.TYPE_DATA -> {
				if (id == this.streamId) {
					int payloadLen = frame.length - WispCodec.HEADER_BYTES;
					if (payloadLen > 0) {
						this.sink.data(frame, WispCodec.HEADER_BYTES, payloadLen);
					}
				}
			}
			case WispCodec.TYPE_CLOSE -> {
				if (id == this.streamId) {
					this.closed = true;
					int reason = frame.length > WispCodec.HEADER_BYTES ? (frame[WispCodec.HEADER_BYTES] & 0xff) : 0;
					this.sink.closed(reason);
				}
			}
			default -> {
			}
		}
	}

	public void close() {
		if (!this.closed) {
			this.closed = true;
			this.socket.send(WispCodec.close(this.streamId, 0));
		}
		this.socket.close();
	}
}
