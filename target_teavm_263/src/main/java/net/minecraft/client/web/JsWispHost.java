// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import java.util.ArrayDeque;
import org.teavm.jso.typedarrays.Int8Array;

public final class JsWispHost {
	public interface Listener {
		void state(byte state, String address, int port, String message);
	}

	public static int deflateBytes;

	private static final int MAX_INBOUND_FRAMES = 512;
	private static final int MAX_INBOUND_BYTES = 4 * 1024 * 1024;
	private static final int MAX_CONTROL_INBOUND_FRAMES = 1024;
	private static final int MAX_CONTROL_INBOUND_BYTES = 8 * 1024 * 1024;
	private static final int MAX_DRAIN_FRAMES_PER_TURN = 128;
	private static final long MAX_DRAIN_NANOS = 8_000_000L;

	private final int streamId;
	private final WispHostSession session;
	private final Listener listener;
	private final ArrayDeque<byte[]> inbound = new ArrayDeque<>();
	private int inboundBytes;
	private long droppedInboundFrames;
	private boolean closed;

	public JsWispHost(final String socketUrl, final WispHostSession.PeerPipeline pipeline,
			final int port, final String motd, final boolean announce, final String passwordHash, final Listener listener) {
		this.streamId = WebRelayRpc.allocateStreamId();
		this.listener = listener;
		this.session = new WispHostSession(new WispHostSession.Socket() {
			@Override
			public void send(final byte[] frame) {
				WebRelayRpc.sendBinary(JsWispHost.this.streamId, frame);
			}

			@Override
			public void sendPeer(final int peerStreamId, final byte[] buffer, final int offset, final int length,
					final boolean batched, final int[] large, final int largeCount) {
				byte[] exact = buffer;
				if (offset != WispCodec.HEADER_BYTES || buffer.length != offset + length) {
					exact = new byte[WispCodec.HEADER_BYTES + length];
					System.arraycopy(buffer, offset, exact, WispCodec.HEADER_BYTES, length);
				}
				int firstLarge = largeCount > 0 && deflateBytes > 0 ? large[0] - offset + WispCodec.HEADER_BYTES : -1;
				WebRelayRpc.sendLan(JsWispHost.this.streamId, peerStreamId, Int8Array.copyFromJavaArray(exact), batched,
					firstLarge, deflateBytes);
			}

			@Override
			public void closePeer(final int peerStreamId) {
				WebRelayRpc.sendLanOrdered(JsWispHost.this.streamId, peerStreamId,
					Int8Array.copyFromJavaArray(WispCodec.close(peerStreamId, 0)));
			}

			@Override
			public void closePeer(final int peerStreamId, final int reason) {
				WebRelayRpc.sendLanOrdered(JsWispHost.this.streamId, peerStreamId,
					Int8Array.copyFromJavaArray(WispCodec.close(peerStreamId, reason)));
			}

			@Override
			public void close() {
				WebRelayRpc.forgetBinaryStream(JsWispHost.this.streamId);
			}
		}, pipeline, port, motd, announce);
		this.session.setPasswordHash(passwordHash);

		listener.state(WebLifecycleMsg.HOST_OPENING, "", -1, "");
		WebRelayRpc.registerBinaryStreamAt(socketUrl, this.streamId, new WebRelayRpc.BinaryHandler() {
			@Override
			public void event(final int kind, final Int8Array data, final String reason) {
				JsWispHost.this.onEvent(kind, data, reason);
			}
		});
	}

	/** Creates a local/relayless P2P-backed host session (frames delivered over worker IPC). */
	public static JsWispHost createP2p(final WispHostSession.PeerPipeline pipeline, final String motd,
			final String passwordHash, final WispHostSession.Socket p2pSocket, final Listener listener) {
		return new JsWispHost(pipeline, motd, passwordHash, p2pSocket, listener);
	}

	private JsWispHost(final WispHostSession.PeerPipeline pipeline, final String motd, final String passwordHash,
			final WispHostSession.Socket p2pSocket, final Listener listener) {
		this.streamId = -1;
		this.listener = listener;
		this.session = new WispHostSession(p2pSocket, pipeline, 0, motd, false);
		this.session.setPasswordHash(passwordHash);
		listener.state(WebLifecycleMsg.HOST_BOUND, "p2p", 65534, "");
	}

	public boolean isP2p() {
		return this.streamId < 0;
	}

	public void setPasswordHash(final String passwordHash) {
		this.session.setPasswordHash(passwordHash);
	}

	public void setMaxPlayersHint(final int maxPlayers) {
		this.session.setMaxPlayersHint(maxPlayers);
	}

	public void setModManifest(final String manifestJson, final String requiredModHash, final String requiredModsSummary) {
		this.session.setModManifest(manifestJson, requiredModHash, requiredModsSummary);
	}

	public void setHostModBlobs(final java.util.Map<String, byte[]> blobs) {
		this.session.setHostModBlobs(blobs);
	}

	public long droppedInboundFrames() {
		return this.droppedInboundFrames;
	}

	public WispHostSession session() {
		return this.session;
	}

	private boolean acceptInboundLength(final int typeByte, final int len) {
		if (typeByte == WispCodec.TYPE_HOST_OPENED || typeByte == WispCodec.TYPE_HOST_ERROR) {
			return true;
		}
		if (typeByte == WispCodec.TYPE_DATA) {
			return this.inbound.size() < MAX_INBOUND_FRAMES && this.inboundBytes + len <= MAX_INBOUND_BYTES;
		}
		// Control frames get dedicated headroom above data floods, but still obey a hard cap against control-flood OOM.
		return this.inbound.size() < MAX_CONTROL_INBOUND_FRAMES && this.inboundBytes + len <= MAX_CONTROL_INBOUND_BYTES;
	}

	public void enqueueRawFrame(final byte[] frame) {
		if (this.closed || frame == null || frame.length < WispCodec.HEADER_BYTES || frame.length > WispCodec.MAX_FRAME_BYTES) {
			this.droppedInboundFrames++;
			return;
		}
		int typeByte = frame[0] & 0xFF;
		if (!this.acceptInboundLength(typeByte, frame.length)) {
			this.droppedInboundFrames++;
			return;
		}
		this.inbound.add(frame);
		this.inboundBytes += frame.length;
		WebServerMain.wake();
	}

	private void onEvent(final int kind, final Int8Array data, final String reason) {
		if (this.closed) {
			return;
		}
		switch (kind) {
			case WebRelayRpc.BINARY_OPENED -> {
				try {
					this.session.start();
				} catch (RuntimeException e) {
					this.fail("invalid relay host frame: " + e.getMessage());
				}
			}
			case WebRelayRpc.BINARY_FRAME -> {
				if (data == null) {
					return;
				}
				int len = data.getLength();
				if (len < WispCodec.HEADER_BYTES || len > WispCodec.MAX_FRAME_BYTES) {
					this.droppedInboundFrames++;
					return;
				}
				int typeByte = data.get(0) & 0xFF;
				if (!this.acceptInboundLength(typeByte, len)) {
					this.droppedInboundFrames++;
					return;
				}
				byte[] copy = data.copyToJavaArray();
				this.inbound.add(copy);
				this.inboundBytes += copy.length;
				WebServerMain.wake();
			}
			case WebRelayRpc.BINARY_CLOSED -> {
				this.closed = true;
				this.inbound.clear();
				this.inboundBytes = 0;
				this.session.onSocketClosed();
				this.listener.state(WebLifecycleMsg.HOST_ERROR, "", -1,
					reason == null || reason.isEmpty() ? "relay socket closed" : reason);
			}
			default -> {
			}
		}
	}

	public void drain() {
		if (this.closed) {
			return;
		}
		this.session.sweepTimeouts();
		long deadline = System.nanoTime() + MAX_DRAIN_NANOS;
		int processed = 0;
		byte[] frame;
		while (!this.closed && processed < MAX_DRAIN_FRAMES_PER_TURN && (frame = this.inbound.poll()) != null) {
			this.inboundBytes = Math.max(0, this.inboundBytes - frame.length);
			processed++;
			try {
				int type = WispCodec.type(frame);
				this.session.onFrame(frame);
				if (type == WispCodec.TYPE_HOST_OPENED) {
					this.listener.state(WebLifecycleMsg.HOST_BOUND, this.session.hostedAddress(),
						this.session.hostedPort(), "");
				} else if (type == WispCodec.TYPE_HOST_ERROR) {
					this.closed = true;
					this.inbound.clear();
					this.inboundBytes = 0;
					this.session.onSocketClosed();
					this.listener.state(WebLifecycleMsg.HOST_ERROR, "", -1,
						hostError(this.session.errorReason()));
				}
			} catch (RuntimeException e) {
				if (this.isP2p()) {
					this.droppedInboundFrames++;
				} else {
					this.fail("invalid relay host frame: " + e.getMessage());
				}
			}
			if (processed >= 16 && System.nanoTime() >= deadline) {
				break;
			}
		}
		if (!this.closed && !this.inbound.isEmpty()) {
			WebServerMain.wake();
		}
	}

	private void fail(final String message) {
		this.closed = true;
		this.inbound.clear();
		this.inboundBytes = 0;
		this.session.onSocketClosed();
		if (this.streamId >= 0) {
			WebRelayRpc.forgetBinaryStream(this.streamId);
		}
		this.listener.state(WebLifecycleMsg.HOST_ERROR, "", -1, message);
	}

	public void close() {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.inbound.clear();
		this.inboundBytes = 0;
		this.session.close();
		this.listener.state(WebLifecycleMsg.HOST_IDLE, "", -1, "");
	}

	private static String hostError(final int reason) {
		return switch (reason) {
			case 1 -> "relay port is already in use";
			case 2 -> "relay hosting is disabled";
			case 3 -> "relay has no routable LAN interface";
			default -> "relay refused hosting (reason " + reason + ")";
		};
	}
}
