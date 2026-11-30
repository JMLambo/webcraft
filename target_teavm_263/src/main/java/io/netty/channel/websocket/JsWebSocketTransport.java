// minecraft-web by chiikabu (https://github.com/chiikabu)

package io.netty.channel.websocket;

import io.netty.channel.ChannelFuture;
import io.netty.channel.ChannelHandler;
import java.net.InetSocketAddress;
import org.teavm.jso.JSBody;
import org.teavm.jso.browser.Window;
import org.teavm.jso.typedarrays.Int8Array;
import org.teavm.jso.websocket.WebSocket;

public final class JsWebSocketTransport implements WebSocketChannel.Transport {
	private static final int CONNECT_TIMEOUT_MS = 15000;

	private final WebSocket socket;

	private JsWebSocketTransport(final WebSocket socket) {
		this.socket = socket;
	}

	public static ChannelFuture connect(final String host, final int port, final ChannelHandler initializer) {
		if (host.trim().indexOf("://") < 0) {
			if (JsDirectTcpTransport.available()) {
				return JsDirectTcpTransport.connect(host.trim(), port, initializer);
			}
			return JsWispTransport.connect(host.trim(), port, initializer);
		}
		return EaglerWsSession.connect(host, port, initializer);
	}

	@Override
	public void send(final byte[] frame) {
		this.socket.send(Int8Array.copyFromJavaArray(frame));
	}

	@Override
	public void close() {
		try {
			this.socket.close();
		} catch (Throwable e) {
		}
	}

	@JSBody(script = "try { return String(globalThis.location && globalThis.location.protocol) === 'https:'; }"
		+ " catch (e) { return false; }")
	private static native boolean pageIsSecure();

	@JSBody(params = { "data" }, script = "return data instanceof ArrayBuffer;")
	private static native boolean isArrayBuffer(org.teavm.jso.JSObject data);
}
