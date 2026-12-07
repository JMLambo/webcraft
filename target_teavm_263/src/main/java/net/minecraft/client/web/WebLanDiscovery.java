// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import net.minecraft.client.server.LanServerDetection;
import net.minecraft.client.server.LanServerDetection.LanServerList;
import org.teavm.jso.JSBody;
import org.teavm.jso.JSFunctor;
import org.teavm.jso.JSObject;

public final class WebLanDiscovery {
	private WebLanDiscovery() {
	}

	@JSFunctor
	public interface ServerSink extends JSObject {
		void add(String motd, String address);
	}

	public static void install() {
		LanServerDetection.webDiscovery = list -> poll(list);
	}

	private static final int REPOLL_MS = 3000;
	private static int generation;

	private static void poll(final LanServerList list) {
		pollChain(list, ++generation);
	}

	private static void pollChain(final LanServerList list, final int gen) {
		if (gen != generation || WebRelayAuth.relaySocketUrl().isEmpty()) {
			return;
		}
		WebRelayRpc.post("/lan", "{}", (status, body) -> {
			if (gen != generation) {
				return;
			}
			if (status == 200) {
				acceptLan(body, (motd, address) -> list.addWebServer(motd, address), MAX_LAN_BODY_BYTES, MAX_LAN_SERVERS);
			}
			System.out.println("[26.3-web] lan poll: status " + status + " " + (body == null ? "" : body.length() > 200 ? body.substring(0, 200) : body));
			if (net.minecraft.client.Minecraft.getInstance().gui.screen()
					instanceof net.minecraft.client.gui.screens.multiplayer.JoinMultiplayerScreen) {
				setTimeoutJs(() -> pollChain(list, gen), REPOLL_MS);
			}
		});
	}

	@JSFunctor
	private interface Task extends JSObject {
		void run();
	}

	@JSBody(params = { "cb", "ms" }, script = "setTimeout(function () { cb(); }, ms);")
	private static native void setTimeoutJs(Task cb, int ms);

	private static final int MAX_LAN_BODY_BYTES = 128 * 1024;
	private static final int MAX_LAN_SERVERS = 128;

	@JSBody(params = {"body", "sink", "maxBody", "maxServers"}, script = ""
		+ "try {"
		+ "  if (typeof body !== 'string' || body.length > maxBody) { return; }"
		+ "  var j = JSON.parse(body);"
		+ "  var s = (j && Array.isArray(j.servers)) ? j.servers : [];"
		+ "  var cap = s.length < maxServers ? s.length : maxServers;"
		+ "  for (var i = 0; i < cap; i++) {"
		+ "    var e = s[i];"
		+ "    if (!e || e.port == null) { continue; }"
		+ "    var host = e.host == null ? '127.0.0.1' : String(e.host).trim();"
		+ "    if (host !== '127.0.0.1') { continue; }"
		+ "    var port = Number(e.port);"
		+ "    if (!(port >= 1 && port <= 65535) || Math.floor(port) !== port) { continue; }"
		+ "    var name = String(e.name == null ? '' : e.name).replace(/[\\u0000-\\u001F\\u007F\\u202A-\\u202E\\u2066-\\u2069]/g, '');"
		+ "    if (name.length > 256) { name = name.substring(0, 256); }"
		+ "    sink(name, '127.0.0.1:' + (port | 0));"
		+ "  }"
		+ "} catch (e) {}")
	private static native void acceptLan(String body, ServerSink sink, int maxBody, int maxServers);
}
