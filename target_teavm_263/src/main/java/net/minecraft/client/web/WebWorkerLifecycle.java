// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import io.netty.channel.local.LocalAddress;
import java.net.SocketAddress;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.AlertScreen;
import net.minecraft.client.gui.screens.GenericMessageScreen;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.gui.screens.LevelLoadingScreen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.client.multiplayer.LevelLoadTracker;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.level.progress.ChunkLoadStatusView;
import net.minecraft.server.level.progress.LevelLoadListener;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.LevelSettings;
import net.minecraft.world.level.chunk.status.ChunkStatus;
import net.minecraft.world.level.levelgen.WorldOptions;

public final class WebWorkerLifecycle {

	public static final String CHANNEL = WebLifecycleMsg.CHANNEL;

	private static WebLifecycleMsg.Pipe pipe;

	private static WebLifecycleMsg.OpenSpec pending;

	private static WebLifecycleMsg.OpenSpec current;

	private static boolean stopping;

	private static LevelLoadTracker loadTracker;

	private static boolean open;

	private static WebLifecycleMsg.HostState lanState = new WebLifecycleMsg.HostState();

	private static int pauseSent = -1;

	private WebWorkerLifecycle() {
	}

	public static void attach(final WebLifecycleMsg.Pipe out) {
		pipe = out;
		workerModsRuntimeSent = false;
	}

	private static void post(final byte[] message) {
		if (pipe == null) {
			System.out.println("[26.3-web] no worker channel attached; dropping a lifecycle message");
			return;
		}
		pipe.post(message);
	}

	public static final Minecraft.WorkerWorldHost HOST = new Minecraft.WorkerWorldHost() {
		@Override
		public boolean hosted() {
			return WebWorkerLifecycle.hosted();
		}

		@Override
		public boolean active() {
			return WebWorkerLifecycle.active();
		}

		@Override
		public boolean canPause() {
			return WebWorkerLifecycle.canPause();
		}

		@Override
		public void setPaused(final boolean paused) {
			WebWorkerLifecycle.setPaused(paused);
		}

		@Override
		public void openExisting(final String levelId) {
			requestOpen(loadSpec(levelId));
		}

		@Override
		public void createNew(final String levelId, final LevelSettings settings, final WorldOptions options,
				final String preset) {
			requestOpen(createSpec(levelId, settings, options, preset));
		}

		@Override
		public void requestStop(final Screen afterStop) {
			WebWorkerLifecycle.requestStop();
			WebWorkerLifecycle.afterStop = afterStop;
		}
	};

	public static boolean hosted() {
		return true;
	}

	public static void createNewWorld(final String levelId, final LevelSettings settings, final WorldOptions options,
			final String preset) {
		requestOpen(createSpec(levelId, settings, options, preset));
	}

	private static WebLifecycleMsg.OpenSpec forPlayer(final String levelId) {
		WebLifecycleMsg.OpenSpec spec = new WebLifecycleMsg.OpenSpec();
		spec.levelId = levelId;
		Minecraft minecraft = Minecraft.getInstance();
		if (minecraft != null) {
			spec.playerName = minecraft.getUser().getName();
			spec.playerId = minecraft.getUser().getProfileId();
			spec.viewDistance = minecraft.options.getEffectiveClientRenderDistance();
			spec.simulationDistance = minecraft.options.simulationDistance().get();
		}
		return spec;
	}

	public static WebLifecycleMsg.OpenSpec loadSpec(final String levelId) {
		WebLifecycleMsg.OpenSpec spec = forPlayer(levelId);
		spec.create = false;
		return spec;
	}

	public static WebLifecycleMsg.OpenSpec createSpec(final String levelId, final LevelSettings settings, final WorldOptions options,
			final String preset) {
		WebLifecycleMsg.OpenSpec spec = forPlayer(levelId);
		spec.create = true;
		spec.levelName = settings.levelName();
		spec.gameType = settings.gameType().getId();
		spec.difficulty = settings.difficultySettings().difficulty().getId();
		spec.hardcore = settings.difficultySettings().hardcore();
		spec.difficultyLocked = settings.difficultySettings().locked();
		spec.allowCommands = settings.allowCommands();
		spec.seed = options.seed();
		spec.generateStructures = options.generateStructures();
		spec.bonusChest = options.generateBonusChest();
		spec.preset = preset == null ? "" : preset;
		net.minecraft.world.level.WorldDataConfiguration dataConfiguration = settings.dataConfiguration();
		spec.enabledPacks.addAll(dataConfiguration.dataPacks().getEnabled());
		spec.disabledPacks.addAll(dataConfiguration.dataPacks().getDisabled());
		for (net.minecraft.resources.Identifier flag
				: net.minecraft.world.flag.FeatureFlags.REGISTRY.toNames(dataConfiguration.enabledFeatures())) {
			spec.features.add(flag.toString());
		}
		return spec;
	}

	private static void collectDataPacks(final WebLifecycleMsg.OpenSpec spec) {
		java.nio.file.Path dir = net.minecraft.client.gui.screens.worldselection.CreateWorldScreen.webDataPackDir;
		if (dir != null) {
			String key = dir.toAbsolutePath().normalize().toString();
			org.teavm.runtime.fs.VirtualFile directory = org.teavm.runtime.fs.VirtualFileSystemProvider.getInstance().getFile(key);
			String[] names = directory.isDirectory() ? directory.listFiles() : null;
			if (names != null) {
				long bytes = 0;
				for (String name : names) {
					if (!WebLifecycleMsg.safePackName(name)) {
						continue;
					}
					byte[] data = WebSaves.readFile(key + "/" + name);
					if (data != null) {
						spec.packNames.add(name);
						spec.packData.add(data);
						bytes += data.length;
					}
				}
				if (!spec.packNames.isEmpty()) {
					System.out.println("[26.3-web] sending " + spec.packNames.size() + " data pack(s) to the worker (" + bytes + " bytes): " + spec.packNames);
				}
			}
		}
		net.minecraft.client.web.mods.WebMods.appendDataPacksTo(spec, WorldModProfile.getAllowedDataPackModFiles(spec.levelId));
	}

	public static void requestOpen(final WebLifecycleMsg.OpenSpec spec) {
		if (!WebWorkerNet.pageStarted()) {
			System.out.println("[26.3-web] cannot open a singleplayer world: server worker is not ready");
			return;
		}
		LanServers.endLanModSession(0L);
		resetLanUiDefaults();
		WorldModProfile.setActiveWorldProfile(spec.levelId);
		if (spec.create && spec.packNames.isEmpty()) {
			collectDataPacks(spec);
		} else if (!spec.create && spec.packNames.isEmpty()) {
			net.minecraft.client.web.mods.WebMods.appendDataPacksTo(spec, WorldModProfile.getAllowedDataPackModFiles(spec.levelId));
		}
		String worldMods = WorldModProfile.serializeForWorld(spec.levelId);
		if (worldMods != null && !worldMods.isEmpty()) {
			spec.worldModsJson = worldMods;
		}
		Minecraft minecraft = Minecraft.getInstance();
		if (minecraft != null) {
			minecraft.disconnectWithProgressScreen();
			loadTracker = new LevelLoadTracker(spec.create ? 500L : 0L);
			minecraft.setScreenAndShow(new LevelLoadingScreen(loadTracker, LevelLoadingScreen.Reason.OTHER));
		}
		pending = spec;
		pushServerSideModsForWorld(spec.levelId);
		System.out.println("[26.3-web] -> worker: asking the worker to " + (spec.create ? "create " : "open ") + spec.levelId
			+ (spec.packNames.isEmpty() ? "" : " (" + spec.packNames.size() + " data pack(s))"));
		post(WebLifecycleMsg.encodeOpen(spec));
		spec.packData.clear();
		spec.packNames.clear();
	}

	public static void updateDistances(final int viewDistance, final int simulationDistance) {
		if (current == null || stopping
			|| (current.viewDistance == viewDistance && current.simulationDistance == simulationDistance)) {
			return;
		}
		post(WebLifecycleMsg.encodeDistances(viewDistance, simulationDistance));
		current.viewDistance = viewDistance;
		current.simulationDistance = simulationDistance;
	}

	public static void requestStop() {
		if (stopping) {
			return;
		}
		stopping = true;
		open = false;
		pauseSent = -1;
		loadTracker = null;
		System.out.println("[26.3-web] ?worker: asking the worker to save and stop");
		post(WebLifecycleMsg.encodeSimple(WebLifecycleMsg.STOP));
	}

	public static boolean active() {
		return pending != null || open || stopping;
	}

	public static boolean canPause() {
		return open && !stopping && lanState.state != WebLifecycleMsg.HOST_BOUND;
	}

	public static void setPaused(final boolean paused) {
		if (!open || stopping) {
			pauseSent = -1;
			return;
		}
		int next = paused ? 1 : 0;
		if (pauseSent != next) {
			post(WebLifecycleMsg.encodePause(paused));
			pauseSent = next;
		}
	}

	public static String currentWorldName() {
		return current == null || current.levelName == null ? "" : current.levelName;
	}

	public static String currentWorldId() {
		return current == null || current.levelId == null ? "" : current.levelId;
	}

	public static String currentWorldType() {
		if (current == null || current.preset == null) {
			return "remote";
		}
		return current.preset.endsWith(":flat") ? "superflat" : "normal";
	}

	public static int lanGameType = -1;
	public static int lanCommands = -1;
	public static String lanPassword = "";
	public static boolean lanPrivate;
	public static int lanMaxPlayers = 8;
	public static String lanModSyncMode = LanGate.SYNC_REQUIRED;
	public static boolean lanP2pActive;

	public static void resetLanUiDefaults() {
		lanGameType = -1;
		lanCommands = -1;
		lanPassword = "";
		lanPrivate = false;
		lanMaxPlayers = 8;
		lanModSyncMode = LanGate.SYNC_REQUIRED;
		lanP2pActive = false;
		stopP2pHostJs();
	}

	public static LanGate.LanModManifest buildCurrentLanManifest() {
		String worldId = currentWorldId();
		String worldName = currentWorldName();
		WorldModProfile.LanWorldManifest worldManifest = worldId.isEmpty()
			? WorldModProfile.buildActiveLanWorldManifest()
			: WorldModProfile.buildLanWorldManifest(worldId);
		if (worldManifest == null || !worldManifest.modded) {
			return LanGate.LanModManifest.empty(worldName);
		}
		String mode = LanGate.normalizeSyncMode(lanModSyncMode);
		java.util.List<LanGate.LanModItem> items = new java.util.ArrayList<>(worldManifest.mods.size());
		long hostTransferTotal = 0L;
		int hostTransferFiles = 0;
		for (net.minecraft.client.web.mods.WebMods.LanModEntry e : worldManifest.mods) {
			if (e == null || !LanGate.isSafeModFilename(e.filename)) {
				continue;
			}
			boolean serverOnly = e.serverOnly || LanGate.SYNC_SERVER_ONLY.equals(mode);
			boolean clientReq = !serverOnly && e.clientRequired;
			boolean req = clientReq && LanGate.SYNC_REQUIRED.equals(mode);
			String sha512 = e.sha512;
			String sha1 = e.sha1;
			long fileSize = e.fileSize;
			boolean noRemoteSource = (e.downloadUrl == null || e.downloadUrl.isEmpty())
				&& (e.projectId == null || e.projectId.isEmpty())
				&& (e.versionId == null || e.versionId.isEmpty());
			boolean hostTransfer = false;
			if (clientReq && noRemoteSource && hostTransferFiles < LanGate.MAX_HOST_TRANSFER_FILES) {
				byte[] localBytes = net.minecraft.client.web.mods.WebMods.readStoredModBytes(e.filename);
				if (localBytes != null && localBytes.length > 0
						&& localBytes.length <= LanGate.MAX_HOST_TRANSFER_FILE_BYTES
						&& hostTransferTotal + localBytes.length <= LanGate.MAX_HOST_TRANSFER_TOTAL_BYTES) {
					fileSize = localBytes.length;
					if (sha1 == null || sha1.isEmpty()) {
						sha1 = net.minecraft.client.web.mods.ModJarInspector.sha1Hex(localBytes);
					}
					if (sha512 == null || sha512.isEmpty()) {
						sha512 = sha512Hex(localBytes);
					}
					if (!sha512.isEmpty() || !sha1.isEmpty()) {
						hostTransfer = true;
						hostTransferTotal += localBytes.length;
						hostTransferFiles++;
					}
				}
			}
			items.add(new LanGate.LanModItem(
				e.id, e.name, e.version, e.filename, sha512, sha1, fileSize,
				e.projectId, e.versionId, e.downloadUrl, e.environment, req, serverOnly, clientReq, hostTransfer));
		}
		return new LanGate.LanModManifest(
			true, mode, worldName,
			worldManifest.modpackId, worldManifest.modpackSlug, worldManifest.modpackName, worldManifest.modpackVersion,
			items, "", "", 0);
	}

	private static String sha512Hex(final byte[] bytes) {
		try {
			java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-512");
			byte[] digest = md.digest(bytes);
			char[] hex = new char[digest.length * 2];
			final char[] digits = "0123456789abcdef".toCharArray();
			for (int i = 0; i < digest.length; i++) {
				int v = digest[i] & 0xFF;
				hex[i * 2] = digits[v >>> 4];
				hex[i * 2 + 1] = digits[v & 0x0F];
			}
			return new String(hex);
		} catch (Throwable ignored) {
			return "";
		}
	}

	private static void pushHostModBlobsForLan(final LanGate.LanModManifest manifest) {
		java.util.Map<String, byte[]> blobs = new java.util.LinkedHashMap<>();
		if (manifest != null && manifest.modded) {
			long total = 0L;
			for (LanGate.LanModItem item : manifest.mods) {
				if (blobs.size() >= LanGate.MAX_HOST_TRANSFER_FILES) {
					break;
				}
				if (item == null || !item.isHostTransferable()) {
					continue;
				}
				byte[] data = net.minecraft.client.web.mods.WebMods.readStoredModBytes(item.filename);
				if (data == null || data.length == 0 || data.length > LanGate.MAX_HOST_TRANSFER_FILE_BYTES) {
					continue;
				}
				if (total + data.length > LanGate.MAX_HOST_TRANSFER_TOTAL_BYTES) {
					continue;
				}
				total += data.length;
				blobs.put(item.filename, data);
			}
		}
		post(WebLifecycleMsg.encodeHostModBlobs(blobs));
	}

	public static void pushServerSideModsForWorld(final String worldFolder) {
		java.util.List<String> files = (worldFolder != null && !worldFolder.isEmpty())
			? WorldModProfile.getActiveServerModFiles(worldFolder)
			: WorldModProfile.getActiveServerModFiles();
		WebLifecycleMsg.ServerModsSpec spec = new WebLifecycleMsg.ServerModsSpec();
		if (files != null && !files.isEmpty()) {
			java.util.Map<String, net.minecraft.client.web.mods.WebMods.InstalledMod> byFile = new java.util.HashMap<>();
			for (net.minecraft.client.web.mods.WebMods.InstalledMod m : net.minecraft.client.web.mods.WebMods.listMods()) {
				if (m != null && m.file != null) {
					byFile.put(m.file, m);
				}
			}
			for (String filename : files) {
				if (!LanGate.isSafeModFilename(filename)) {
					System.out.println("[26.3-web] skipping server mod " + filename + " (rejected by filename safety check)");
					continue;
				}
				byte[] bytes = net.minecraft.client.web.mods.WebMods.readStoredModBytes(filename);
				if (bytes == null || bytes.length == 0 || bytes.length > WebLifecycleMsg.MAX_SERVER_MOD_BYTES) {
					System.out.println("[26.3-web] skipping server mod " + filename
						+ (bytes == null || bytes.length == 0 ? " (missing bytes)" : " (" + bytes.length + " B exceeds limit)"));
					continue;
				}
				net.minecraft.client.web.mods.WebMods.InstalledMod m = byFile.get(filename);
				String modId = m != null && m.info != null ? m.info.id : "";
				String env = m != null && m.info != null ? m.info.environment : "*";
				spec.mods.add(new WebLifecycleMsg.ServerModBlob(filename, modId, env, bytes));
			}
			if (spec.mods.size() > 1) {
				java.util.List<net.minecraft.client.web.mods.ModJarInspector.ModInfo> infos =
					new java.util.ArrayList<>(spec.mods.size());
				for (WebLifecycleMsg.ServerModBlob b : spec.mods) {
					net.minecraft.client.web.mods.WebMods.InstalledMod m = byFile.get(b.filename);
					infos.add(m != null ? m.info : null);
				}
				java.util.List<Integer> order = net.minecraft.client.web.mods.ModJarInspector.topoSortIndices(infos);
				java.util.List<WebLifecycleMsg.ServerModBlob> sorted = new java.util.ArrayList<>(spec.mods.size());
				for (int idx : order) {
					if (idx >= 0 && idx < spec.mods.size()) {
						sorted.add(spec.mods.get(idx));
					}
				}
				if (sorted.size() == spec.mods.size()) {
					spec.mods.clear();
					spec.mods.addAll(sorted);
				}
			}
		}
		if (!spec.mods.isEmpty() && !workerModsRuntimeSent && !isWorkerHttpImportScriptsJs()) {
			spec.translatorSource = readOfflineScriptSourceJs("translator");
			spec.bridgeSource = readOfflineScriptSourceJs("bridge");
			if (!spec.translatorSource.isEmpty() && !spec.bridgeSource.isEmpty()) {
				workerModsRuntimeSent = true;
			}
		}
		post(WebLifecycleMsg.encodeServerMods(spec));
	}

	private static boolean workerModsRuntimeSent;

	@org.teavm.jso.JSBody(script = ""
		+ "try {"
		+ "  if (typeof window === 'undefined' || !window.location) { return false; }"
		+ "  if (window.__minecraftServerRuntimeSource || window.__minecraftOffline || window.__minecraftOfflineMode"
		+ "      || window.__minecraftServerModuleUrl === 'embedded:'"
		+ "      || typeof window.__minecraftReadJvmModSources === 'function') { return false; }"
		+ "  return /^https?:$/i.test(String(window.location.protocol || ''));"
		+ "} catch (e) { return false; }")
	private static native boolean isWorkerHttpImportScriptsJs();

	public static void requestLanSettings() {
		if (open) {
			post(WebLifecycleMsg.encodeHostSettings(lanGameType, lanCommands, LanGate.hash(lanPassword), lanMaxPlayers));
		}
	}

	public static void requestHostSelfGameMode(final int gameType) {
		if (open && gameType >= 0 && gameType <= 3) {
			post(WebLifecycleMsg.encodeHostSelfGameMode(gameType));
		}
	}

	public static void requestLanModManifestUpdate() {
		if (!open) {
			return;
		}
		LanGate.LanModManifest manifest = buildCurrentLanManifest();
		String reqHash = manifest.enforcesClientMods() ? manifest.sha256Prefix : "";
		pushHostModBlobsForLan(manifest);
		post(WebLifecycleMsg.encodeHostModManifest(manifest.canonicalJson, reqHash, manifest.summaryLabel()));
	}

	private static WebLifecycleMsg.HostSpec buildHostSpec(final String socketUrl, final boolean p2p) {
		WebLifecycleMsg.HostSpec spec = new WebLifecycleMsg.HostSpec();
		spec.socketUrl = p2p ? "" : (socketUrl == null ? "" : socketUrl);
		spec.port = 0;
		spec.announce = !p2p && !lanPrivate;
		spec.gameType = lanGameType < 0 ? 0 : lanGameType;
		spec.commands = lanCommands < 0 ? 0 : lanCommands;
		spec.passwordHash = LanGate.hash(lanPassword);
		spec.maxPlayers = lanMaxPlayers;
		spec.icon = WebProfile.faceIcon();
		LanGate.LanModManifest manifest = buildCurrentLanManifest();
		spec.modManifestJson = manifest.canonicalJson;
		spec.requiredModHash = manifest.enforcesClientMods() ? manifest.sha256Prefix : "";
		spec.requiredModsSummary = manifest.summaryLabel();
		spec.p2pMode = p2p;
		return spec;
	}

	public static void requestLanOpen(final String socketUrl) {
		if (!open) {
			setLanError("no local world is open");
			return;
		}
		stopP2pHostJs();
		lanP2pActive = false;
		pushServerSideModsForWorld(currentWorldId());
		LanGate.LanModManifest manifest = buildCurrentLanManifest();
		pushHostModBlobsForLan(manifest);
		WebLifecycleMsg.HostSpec spec = buildHostSpec(socketUrl, false);
		lanState = hostState(WebLifecycleMsg.HOST_OPENING, "", -1, "");
		post(WebLifecycleMsg.encodeHostOpen(spec));
	}

	public static void requestLanP2pOpen() {
		if (!open) {
			setLanError("no local world is open");
			return;
		}
		if (!isP2pSupportedJs()) {
			setLanError("WebRTC P2P is unavailable in this browser");
			return;
		}
		lanP2pActive = true;
		startP2pHostJs(frame -> {
			if (open && lanP2pActive && frame != null) {
				post(WebLifecycleMsg.encodeP2pFrame(frame.copyToJavaArray()));
			}
		});
		pushServerSideModsForWorld(currentWorldId());
		LanGate.LanModManifest manifest = buildCurrentLanManifest();
		pushHostModBlobsForLan(manifest);
		WebLifecycleMsg.HostSpec spec = buildHostSpec("", true);
		lanState = hostState(WebLifecycleMsg.HOST_OPENING, "p2p", LanServers.P2P_PORT, "");
		post(WebLifecycleMsg.encodeHostOpen(spec));
	}

	public static void requestLanClose() {
		lanP2pActive = false;
		stopP2pHostJs();
		post(WebLifecycleMsg.encodeSimple(WebLifecycleMsg.HOST_CLOSE));
	}

	@org.teavm.jso.JSFunctor
	private interface P2pFrameHandler extends org.teavm.jso.JSObject {
		void onFrame(org.teavm.jso.typedarrays.Int8Array frame);
	}

	@org.teavm.jso.JSBody(script = "return !!(globalThis.__minecraftP2pLan && globalThis.__minecraftP2pLan.isSupported());")
	public static native boolean isP2pSupportedJs();

	@org.teavm.jso.JSBody(params = { "cb" }, script = "if (globalThis.__minecraftP2pLan) { globalThis.__minecraftP2pLan.startHost(cb); }")
	private static native void startP2pHostJs(P2pFrameHandler cb);

	@org.teavm.jso.JSBody(script = "if (globalThis.__minecraftP2pLan) { globalThis.__minecraftP2pLan.stopHost(); }")
	private static native void stopP2pHostJs();

	@org.teavm.jso.JSBody(params = { "frame" }, script = "if (globalThis.__minecraftP2pLan) { globalThis.__minecraftP2pLan.sendHostWispFrame(frame); }")
	private static native void sendP2pHostFrameJs(org.teavm.jso.typedarrays.Int8Array frame);

	@org.teavm.jso.JSBody(params = { "kind" }, script = ""
		+ "try {"
		+ "  if (typeof globalThis.__minecraftReadJvmModSources === 'function') {"
		+ "    var src = globalThis.__minecraftReadJvmModSources();"
		+ "    return (src && typeof src[kind] === 'string') ? src[kind] : '';"
		+ "  }"
		+ "} catch (e) {}"
		+ "return '';")
	private static native String readOfflineScriptSourceJs(String kind);

	public static byte lanStatus() {
		return lanState.state;
	}

	public static String lanAddress() {
		return lanState.address;
	}

	public static int lanPort() {
		return lanState.port;
	}

	public static String lanMessage() {
		return lanState.message;
	}

	private static WebLifecycleMsg.HostState hostState(final byte state, final String address,
			final int port, final String message) {
		WebLifecycleMsg.HostState value = new WebLifecycleMsg.HostState();
		value.state = state;
		value.address = address == null ? "" : address;
		value.port = port;
		value.message = message == null ? "" : message;
		return value;
	}

	private static void setLanError(final String message) {
		lanState = hostState(WebLifecycleMsg.HOST_ERROR, "", -1, message);
	}

	private static void onReady() {
		WebLifecycleMsg.OpenSpec spec = pending;
		pending = null;
		open = spec != null;
		current = spec;
		pauseSent = -1;
		Minecraft minecraft = Minecraft.getInstance();
		if (minecraft == null || spec == null) {
			return;
		}
		System.out.println("[26.3-web] ?worker: worker reports ready; connecting");
		SocketAddress address = new LocalAddress("worker:server");
		minecraft.connectToWorkerServer(address, spec.create);
	}

	private static Screen afterStop;

	private static void onStopped() {
		stopping = false;
		current = null;
		loadTracker = null;
		lanState = new WebLifecycleMsg.HostState();
		resetLanUiDefaults();
		WorldModProfile.clearActiveWorldProfile();
		pauseSent = -1;
		System.out.println("[26.3-web] ?worker: worker saved and stopped; worker kept alive for the world list");
		Screen next = afterStop;
		afterStop = null;
		Minecraft minecraft = Minecraft.getInstance();
		if (next != null && minecraft != null && minecraft.gui.screen() instanceof GenericMessageScreen) {
			minecraft.setScreenAndShow(next);
		}
	}

	private static void onFatal(final String message) {
		workerModsRuntimeSent = false;
		afterStop = null;
		pending = null;
		current = null;
		stopping = false;
		open = false;
		loadTracker = null;
		lanState = new WebLifecycleMsg.HostState();
		resetLanUiDefaults();
		WorldModProfile.clearActiveWorldProfile();
		pauseSent = -1;
		org.slf4j.LoggerFactory.getLogger("26.3-web").error("worker server failed: " + message);
		Minecraft minecraft = Minecraft.getInstance();
		if (minecraft != null) {
			minecraft.gui.setScreen(new AlertScreen(
				() -> minecraft.gui.setScreen(new TitleScreen()),
				Component.translatableWithFallback("selectWorld.futureworld.error.title", "An error occurred!"),
				Component.literal(message)
			));
		}
	}

	private static void onProgress(final WebLifecycleMsg.ProgressSnapshot snapshot) {
		LevelLoadTracker tracker = loadTracker;
		if (tracker == null || snapshot == null) {
			return;
		}
		ChunkLoadStatusView statusView = tracker.statusView();
		RemoteChunkStatusView remote;
		if (statusView instanceof RemoteChunkStatusView existing && existing.radius() == snapshot.radius) {
			remote = existing;
		} else {
			remote = new RemoteChunkStatusView(snapshot.radius);
			tracker.setServerChunkStatusView(remote);
		}
		remote.update(snapshot.statuses);
		LevelLoadListener.Stage[] stages = LevelLoadListener.Stage.values();
		LevelLoadListener.Stage stage = stages[snapshot.stage];
		switch (snapshot.event) {
			case WebLifecycleMsg.PROGRESS_START:
				tracker.start(stage, snapshot.totalChunks);
				break;
			case WebLifecycleMsg.PROGRESS_UPDATE:
				tracker.update(stage, snapshot.currentChunks, snapshot.totalChunks);
				break;
			case WebLifecycleMsg.PROGRESS_FINISH:
				tracker.finish(stage);
				break;
			default:
				break;
		}
	}

	private static final class RemoteChunkStatusView implements ChunkLoadStatusView {
		private static final java.util.List<ChunkStatus> STATUSES = ChunkStatus.getStatusList();
		private final int radius;
		private byte[] statuses;

		RemoteChunkStatusView(final int radius) {
			this.radius = radius;
			int diameter = radius * 2 + 1;
			this.statuses = new byte[diameter * diameter];
			java.util.Arrays.fill(this.statuses, (byte)-1);
		}

		void update(final byte[] statuses) {
			this.statuses = statuses.clone();
		}

		@Override
		public void moveTo(final ResourceKey<Level> dimension, final ChunkPos centerChunk) {
		}

		@Override
		public ChunkStatus get(final int x, final int z) {
			int diameter = this.radius * 2 + 1;
			int index = this.statuses[z * diameter + x];
			return index < 0 ? null : STATUSES.get(index);
		}

		@Override
		public int radius() {
			return this.radius;
		}
	}

	public static void receive(final byte[] message) {
		switch (WebLifecycleMsg.opOf(message)) {
			case WebLifecycleMsg.READY:
				onReady();
				break;
			case WebLifecycleMsg.STOPPED:
				onStopped();
				break;
			case WebLifecycleMsg.FATAL:
				onFatal(WebLifecycleMsg.decodeFatal(message));
				break;
			case WebLifecycleMsg.PROGRESS:
				onProgress(WebLifecycleMsg.decodeProgress(message));
				break;
			case WebLifecycleMsg.HOST_STATE: {
				WebLifecycleMsg.HostState state = WebLifecycleMsg.decodeHostState(message);
				if (state != null) {
					lanState = state;
					if (state.state == WebLifecycleMsg.HOST_IDLE || state.state == WebLifecycleMsg.HOST_ERROR) {
						lanP2pActive = false;
						stopP2pHostJs();
					}
				}
				break;
			}
			case WebLifecycleMsg.P2P_FRAME: {
				byte[] wispFrame = WebLifecycleMsg.decodeP2pFrame(message);
				if (wispFrame != null && lanP2pActive) {
					sendP2pHostFrameJs(org.teavm.jso.typedarrays.Int8Array.copyFromJavaArray(wispFrame));
				}
				break;
			}
			default:
				break;
		}
	}
}
