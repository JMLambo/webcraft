// minecraft-web by chiikabu (https://github.com/chiikabu)

package io.netty.channel.websocket;

import io.netty.channel.ChannelFuture;
import io.netty.channel.ChannelHandler;
import java.net.InetSocketAddress;
import net.minecraft.client.web.LanBatchReader;
import net.minecraft.client.web.LanGate;
import net.minecraft.client.web.LanServers;
import net.minecraft.client.web.WebRelayAuth;
import net.minecraft.client.web.WebRelayRpc;
import net.minecraft.client.web.WispTransitSession;
import org.teavm.jso.JSBody;
import org.teavm.jso.JSFunctor;
import org.teavm.jso.JSObject;
import org.teavm.jso.browser.Window;
import org.teavm.jso.typedarrays.Int8Array;

public final class JsWispTransport implements WebSocketChannel.Transport {
	private static final int CONNECT_TIMEOUT_MS = 15000;

	private final WispTransitSession session;
	private final JSObject p2pHandle;
	private final long lanModSessionId;
	private String passwordHash;
	private String caps;
	private boolean closed;

	private JsWispTransport(final WispTransitSession session, final JSObject p2pHandle,
			final String passwordHash, final String caps, final long lanModSessionId) {
		this.session = session;
		this.p2pHandle = p2pHandle;
		this.lanModSessionId = lanModSessionId;
		this.passwordHash = passwordHash == null ? "" : passwordHash;
		this.caps = caps == null ? "" : caps;
	}

	private static boolean lanWorld(final String host) {
		return LanServers.LOOPBACK.equals(host);
	}

	@JSBody(script = "try { return !/[?&]lanbatch=0(?:&|$)/.test(location.search || ''); } catch (e) { return true; }")
	private static native boolean batchingWanted();

	public static ChannelFuture connect(final String host, final int port, final ChannelHandler initializer) {
		if (LanServers.isP2pAddress(host, port)) {
			return connectP2p(host, port, initializer);
		}
		final long lanModSession = lanWorld(host) ? LanServers.activeLanModSessionId() : 0L;
		WebSocketChannel channel = new WebSocketChannel(InetSocketAddress.createUnresolved(host, port), true);
		String uri = WebRelayAuth.relaySocketUrl();
		if (initializer != null) {
			channel.pipeline().addLast(initializer);
		}
		if (uri == null || uri.isEmpty()) {
			Window.setTimeout(() -> {
				if (lanModSession > 0L) {
					LanServers.endLanModSession(lanModSession);
				}
				channel.onError(
					"No relay node configured. Add a relay in Relays, or use Direct P2P (P2PO code) for relayless LAN.");
			}, 0);
			return channel.connectPromise();
		}
		int streamId = WebRelayRpc.allocateStreamId();

		final LanBatchReader batches =
			lanWorld(host) && batchingWanted() ? new LanBatchReader() : null;
		String modHash = LanServers.takeManifestHash(host, port);
		String caps = LanGate.buildCaps(batches != null, modHash);
		WispTransitSession session = new WispTransitSession(
			new WispTransitSession.Socket() {
				@Override
				public void send(final byte[] frame) {
					WebRelayRpc.sendBinary(streamId, frame);
				}

				@Override
				public void close() {
					WebRelayRpc.forgetBinaryStream(streamId);
				}
			},
			new WispTransitSession.Sink() {
				@Override
				public void data(final byte[] mcBytes) {
					this.data(mcBytes, 0, mcBytes.length);
				}

				@Override
				public void data(final byte[] frame, final int offset, final int length) {
					if (batches == null) {
						channel.onBinaryFrame(frame, offset, length);
						return;
					}
					byte[] stream;
					try {
						stream = batches.feed(frame, offset, length);
					} catch (IllegalStateException e) {
						WebRelayRpc.forgetBinaryStream(streamId);
						channel.onError("relay tunnel to " + host + ":" + port + " is corrupt: " + e.getMessage());
						return;
					}
					if (stream.length > 0) {
						channel.onBinaryFrame(stream);
					}
				}

				@Override
				public void closed(final int reason) {
					WebRelayRpc.forgetBinaryStream(streamId);
					channel.onClosed("relay closed the tunnel to " + host + ":" + port + " (reason " + reason + ")");
				}
			},
			streamId, host, port);
		channel.attach(new JsWispTransport(session, null, LanServers.takePassword(host, port), caps, lanModSession));

		final int qAt = uri.indexOf('?');
		final String safeUri = qAt >= 0 ? uri.substring(0, qAt) : uri;
		final int connectTimeout = Window.setTimeout(
			() -> {
				WebRelayRpc.forgetBinaryStream(streamId);
				channel.onError("timed out opening relay tunnel " + safeUri);
			}, CONNECT_TIMEOUT_MS);

		WebRelayRpc.registerBinaryStream(streamId, new WebRelayRpc.BinaryHandler() {
			@Override
			public void event(final int kind, final Int8Array data, final String reason) {
				switch (kind) {
					case WebRelayRpc.BINARY_OPENED -> {
						Window.clearTimeout(connectTimeout);
						session.start();
						channel.onOpen();
					}
					case WebRelayRpc.BINARY_FRAME -> session.onFrame(data.copyToJavaArray());
					case WebRelayRpc.BINARY_CLOSED -> {
						Window.clearTimeout(connectTimeout);
						channel.onClosed(reason);
					}
					default -> {
					}
				}
			}
		});
		return channel.connectPromise();
	}

	private static ChannelFuture connectP2p(final String host, final int port, final ChannelHandler initializer) {
		final long lanModSession = LanServers.activeLanModSessionId();
		WebSocketChannel channel = new WebSocketChannel(InetSocketAddress.createUnresolved(host, port), true);
		if (initializer != null) {
			channel.pipeline().addLast(initializer);
		}
		final LanBatchReader batches = batchingWanted() ? new LanBatchReader() : null;
		String modHash = LanServers.takeManifestHash(host, port);
		String caps = LanGate.buildCaps(batches != null, modHash);
		JSObject handle = attachP2pGuest((kind, data, reason) -> {
			switch (kind) {
				case 0 -> channel.onOpen();
				case 1 -> {
					if (data == null) {
						return;
					}
					byte[] raw = data.copyToJavaArray();
					if (batches == null) {
						channel.onBinaryFrame(raw);
						return;
					}
					byte[] stream;
					try {
						stream = batches.feed(raw);
					} catch (IllegalStateException e) {
						channel.onError("P2P LAN stream is corrupt: " + e.getMessage());
						return;
					}
					if (stream.length > 0) {
						channel.onBinaryFrame(stream);
					}
				}
				case 2 -> channel.onClosed(reason == null || reason.isEmpty() ? "P2P LAN host closed connection" : reason);
				default -> channel.onError(reason == null || reason.isEmpty() ? "P2P LAN connection error" : reason);
			}
		});
		if (handle == null) {
			Window.setTimeout(() -> {
				if (lanModSession > 0L) {
					LanServers.endLanModSession(lanModSession);
				}
				channel.onError("WebRTC P2P LAN session is not open");
			}, 0);
			return channel.connectPromise();
		}
		channel.attach(new JsWispTransport(null, handle, LanServers.takePassword(host, port), caps, lanModSession));
		return channel.connectPromise();
	}

	@Override
	public void send(final byte[] frame) {
		byte[] outbound = frame;
		if (!this.passwordHash.isEmpty() || !this.caps.isEmpty()) {
			outbound = LanGate.tagFramedHandshake(frame, this.passwordHash, this.caps);
			this.passwordHash = "";
			this.caps = "";
		}
		if (this.p2pHandle != null) {
			p2pSend(this.p2pHandle, Int8Array.copyFromJavaArray(outbound));
		} else if (this.session != null) {
			this.session.send(outbound);
		}
	}

	@Override
	public void close() {
		if (this.closed) {
			return;
		}
		this.closed = true;
		if (this.p2pHandle != null) {
			p2pClose(this.p2pHandle);
		} else if (this.session != null) {
			this.session.close();
		}
		if (this.lanModSessionId > 0L) {
			final long token = this.lanModSessionId;
			Window.setTimeout(() -> LanServers.endLanModSession(token), 0);
		}
	}

	@JSFunctor
	private interface P2pEvents extends JSObject {
		void event(int kind, Int8Array data, String reason);
	}

	@JSBody(params = { "cb" }, script = "return globalThis.__minecraftP2pLan ? globalThis.__minecraftP2pLan.attachGuestTransport(cb) : null;")
	private static native JSObject attachP2pGuest(P2pEvents cb);

	@JSBody(params = { "h", "bytes" }, script = "if (h && h.send) { h.send(bytes); }")
	private static native void p2pSend(JSObject h, Int8Array bytes);

	@JSBody(params = { "h" }, script = ""
		+ "if (h && h.close) { h.close(); }"
		+ "if (globalThis.__minecraftP2pLan && globalThis.__minecraftP2pLan.closeGuest) {"
		+ "  globalThis.__minecraftP2pLan.closeGuest();"
		+ "}")
	private static native void p2pClose(JSObject h);
}
