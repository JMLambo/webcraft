// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import com.mojang.authlib.GameProfile;
import com.mojang.serialization.Dynamic;
import java.io.File;
import java.net.Proxy;
import java.net.SocketAddress;
import java.nio.file.Path;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import net.minecraft.SystemReport;
import net.minecraft.commands.Commands;
import net.minecraft.core.LayeredRegistryAccess;
import net.minecraft.core.Registry;
import net.minecraft.core.registries.Registries;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.RegistryLayer;
import net.minecraft.server.Services;
import net.minecraft.server.WorldLoader;
import net.minecraft.server.WorldStem;
import net.minecraft.server.level.progress.LevelLoadListener;
import net.minecraft.server.level.progress.LoggingLevelLoadListener;
import net.minecraft.server.level.progress.ChunkLoadStatusView;
import net.minecraft.server.notifications.NotificationManager;
import net.minecraft.server.packs.repository.PackRepository;
import net.minecraft.server.packs.repository.ServerPacksSource;
import net.minecraft.server.permissions.LevelBasedPermissionSet;
import net.minecraft.server.permissions.PermissionSet;
import net.minecraft.server.players.NameAndId;
import net.minecraft.server.players.PlayerList;
import net.minecraft.util.datafix.DataFixers;
import net.minecraft.util.debugchart.LocalSampleLogger;
import net.minecraft.util.debugchart.SampleLogger;
import net.minecraft.world.level.chunk.storage.RegionStorageInfo;
import net.minecraft.world.level.chunk.status.ChunkStatus;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.Difficulty;
import net.minecraft.world.level.GameType;
import net.minecraft.world.level.LevelSettings;
import net.minecraft.world.level.WorldDataConfiguration;
import net.minecraft.world.level.dimension.LevelStem;
import net.minecraft.world.level.levelgen.WorldDimensions;
import net.minecraft.world.level.levelgen.WorldGenSettings;
import net.minecraft.world.level.levelgen.WorldOptions;
import net.minecraft.world.level.levelgen.presets.WorldPreset;
import net.minecraft.world.level.storage.LevelDataAndDimensions;
import net.minecraft.world.level.storage.LevelStorageSource;
import net.minecraft.world.level.storage.PlayerDataStorage;
import net.minecraft.world.level.storage.PrimaryLevelData;
import net.minecraft.core.HolderLookup;
import net.minecraft.resources.ResourceKey;
import net.minecraft.resources.Identifier;

public final class WebWorkerServer extends MinecraftServer {

	private static WebWorkerServer current;

	private final LocalSampleLogger sampleLogger = new LocalSampleLogger(4);
	private int viewDistance;
	private int simulationDistance;
	private int previousSimulationDistance;
	private boolean published;
	private boolean pauseRequested;
	private boolean paused;
	private boolean worldInitialAllowCommands;
	private GameType gameTypeForOtherPlayers;
	private Boolean commandsAllowedForOtherPlayers;
	private boolean lanForceGameMode = true;

	void applyOtherPlayerSettings(final int gameType, final int commands) {
		GameType type = gameType < 0 ? null : GameType.byId(gameType);
		if (type != null) {
			this.gameTypeForOtherPlayers = type;
			if (!this.isHardcore()) {
				this.setDefaultGameType(type);
			}
			for (net.minecraft.server.level.ServerPlayer player : this.getPlayerList().getPlayers()) {
				if (!this.isSingleplayerOwner(player.nameAndId())) {
					player.setGameMode(type);
				}
			}
		}
		if (commands >= 0) {
			boolean allow = commands != 0;
			this.commandsAllowedForOtherPlayers = allow;
			if (allow) {
				this.getWorldData().setAllowCommands(true);
			} else {
				this.getWorldData().setAllowCommands(this.worldInitialAllowCommands);
			}
			for (net.minecraft.server.level.ServerPlayer player : this.getPlayerList().getPlayers()) {
				this.getPlayerList().sendPlayerPermissionLevel(player);
			}
		}
	}

	void applyHostSelfGameMode(final int gameType) {
		if (gameType < 0 || gameType > 3 || this.isHardcore()) {
			return;
		}
		GameType type = GameType.byId(gameType);
		if (type == null) {
			return;
		}
		for (net.minecraft.server.level.ServerPlayer player : this.getPlayerList().getPlayers()) {
			if (this.isSingleplayerOwner(player.nameAndId())) {
				player.setGameMode(type);
				break;
			}
		}
	}

	@Override
	public GameType getForcedGameType() {
		return this.published && this.lanForceGameMode && !this.isHardcore() && this.gameTypeForOtherPlayers != null
			? this.gameTypeForOtherPlayers : null;
	}

	@Override
	public boolean forceGameMode() {
		return this.published && this.lanForceGameMode && !this.isHardcore() && this.gameTypeForOtherPlayers != null;
	}
	private static JsWispHost lanHost;

	private WebWorkerServer(
		final Thread serverThread,
		final LevelStorageSource.LevelStorageAccess storage,
		final PackRepository packRepository,
		final WorldStem worldStem,
		final Services services,
		final LevelLoadListener loadListener,
		final GameProfile host,
		final int viewDistance,
		final int simulationDistance
	) {
		super(
			serverThread,
			storage,
			packRepository,
			worldStem,
			Optional.empty(),
			Proxy.NO_PROXY,
			DataFixers.getDataFixer(),
			services,
			loadListener,
			false,
			new NotificationManager()
		);
		this.viewDistance = viewDistance;
		this.simulationDistance = simulationDistance;
		this.setSingleplayerProfile(host);
		this.setDemo(false);
		this.setPlayerList(new WorkerPlayerList(this, this.registries(), this.playerDataStorage));
	}

	public static MinecraftServer current() {
		return current;
	}

	@org.teavm.jso.JSFunctor
	private interface ServerTuneFn extends org.teavm.jso.JSObject {
		double set(String name, double value);
	}

	@org.teavm.jso.JSFunctor
	private interface ServerStatsFn extends org.teavm.jso.JSObject {
		String stats();
	}

	// Benchmark hooks of the server worker, called from DevTools on the worker's own console:
	// self.__minecraftServerTune(name, value) flips a candidate switch without a restart,
	// self.__minecraftServerStats() reports the chunk pipeline (cumulative chunks sent, chunks
	// waiting to be sent to players, player tickets in execution, synchronous chunk waits).
	static void installBenchHooks() {
		registerBenchHooks((ServerTuneFn) WebWorkerServer::tune, (ServerStatsFn) WebWorkerServer::benchStats,
			(ServerHashFn) WebWorkerServer::chunkHashes);
	}

	@org.teavm.jso.JSFunctor
	private interface ServerHashFn extends org.teavm.jso.JSObject {
		String hash(int radius);
	}

	// self.__minecraftServerHash(r): one hash of the block states of every full chunk within r chunks of
	// the first player (null where a chunk is not full), so two runs can be compared chunk by chunk.
	@org.teavm.jso.JSBody(params = {"tune", "stats", "hash"}, script = "self.__minecraftServerTune = function(n, v) { return tune(n, +v); };"
		+ "self.__minecraftServerStats = function() { return JSON.parse(stats()); };"
		+ "self.__minecraftServerHash = function(r) { return JSON.parse(hash(r | 0)); };")
	private static native void registerBenchHooks(ServerTuneFn tune, ServerStatsFn stats, ServerHashFn hash);

	private static String chunkHashes(final int radius) {
		MinecraftServer server = current;
		if (server == null || server.getPlayerList().getPlayers().isEmpty()) {
			return "null";
		}
		net.minecraft.server.level.ServerPlayer player = server.getPlayerList().getPlayers().get(0);
		net.minecraft.server.level.ServerChunkCache chunks = player.level().getChunkSource();
		ChunkPos at = player.chunkPosition();
		int r = Math.max(0, Math.min(12, radius));
		StringBuilder out = new StringBuilder(32 + (2 * r + 1) * (2 * r + 1) * 12);
		out.append("{\"x\":").append(at.x()).append(",\"z\":").append(at.z()).append(",\"r\":").append(r).append(",\"h\":[");
		for (int dz = -r; dz <= r; dz++) {
			for (int dx = -r; dx <= r; dx++) {
				if (dx != -r || dz != -r) {
					out.append(',');
				}
				net.minecraft.world.level.chunk.LevelChunk chunk = chunks.getChunkNow(at.x() + dx, at.z() + dz);
				if (chunk == null) {
					out.append("null");
					continue;
				}
				long h = 0xcbf29ce484222325L;
				for (net.minecraft.world.level.chunk.LevelChunkSection section : chunk.getSections()) {
					if (section.hasOnlyAir()) {
						h = (h ^ 0xffffL) * 0x100000001b3L;
						continue;
					}
					for (int y = 0; y < 16; y++) {
						for (int z = 0; z < 16; z++) {
							for (int x = 0; x < 16; x++) {
								h = (h ^ net.minecraft.world.level.block.Block.getId(section.getBlockState(x, y, z))) * 0x100000001b3L;
							}
						}
					}
				}
				out.append((int)(h ^ (h >>> 32)));
			}
		}
		return out.append("]}").toString();
	}

	private static double tune(final String name, final double value) {
		switch (name) {
			case "ticketSlots":
				net.minecraft.server.Web263Lan.localTicketSlots = Math.max(0, Math.min(64, (int)value));
				return net.minecraft.server.Web263Lan.localTicketSlots;
			case "tickHold":
				WebServerPump.tickHold = value != 0;
				return value != 0 ? 1 : 0;
			case "releaseOnSend":
				net.minecraft.server.Web263Lan.localReleaseOnSend = value != 0;
				return value != 0 ? 1 : 0;
			case "eagerSaveDelayMs":
				net.minecraft.server.Web263ServerLoad.eagerSaveDelayMs = Math.max(0, Math.min(60_000, (int)value));
				return net.minecraft.server.Web263ServerLoad.eagerSaveDelayMs;
			default:
				return Double.NaN;
		}
	}

	private static String benchStats() {
		MinecraftServer server = current;
		int pending = 0;
		int players = 0;
		if (server != null) {
			for (net.minecraft.server.level.ServerPlayer player : server.getPlayerList().getPlayers()) {
				if (player.connection != null) {
					pending += player.connection.chunkSender.web263PendingCount();
					players++;
				}
			}
		}
		return "{\"sent\":" + net.minecraft.server.Web263ServerTickProbe.totalSent
			+ ",\"pending\":" + pending
			+ ",\"players\":" + players
			+ ",\"inExecution\":" + net.minecraft.server.Web263Lan.ticketsInExecution
			+ ",\"ticks\":" + (server == null ? 0 : server.getTickCount())
			+ ",\"chunkWaits\":" + net.minecraft.server.Web263Lan.chunkWaits
			+ ",\"chunkWaitMs\":" + net.minecraft.server.Web263Lan.chunkWaitNanos / 1_000_000L
			+ ",\"ticketSlots\":" + net.minecraft.server.Web263Lan.localTicketSlots
			+ ",\"tickHold\":" + WebServerPump.tickHold
			+ ",\"holds\":" + WebServerPump.holds
			+ ",\"holdMs\":" + WebServerPump.holdNanos / 1_000_000L
			+ ",\"releaseOnSend\":" + net.minecraft.server.Web263Lan.localReleaseOnSend
			+ ",\"eagerSaveDelayMs\":" + net.minecraft.server.Web263ServerLoad.eagerSaveDelayMs
			+ ",\"saves\":" + net.minecraft.server.Web263ServerLoad.savesTotal
			+ ",\"savesEager\":" + net.minecraft.server.Web263ServerLoad.savesEager
			+ ",\"savesUnload\":" + net.minecraft.server.Web263ServerLoad.savesUnload
			+ ",\"busyMs\":" + WebServerMain.busyNanos / 1_000_000L
			+ ",\"gen\":\"" + WebGenLane.stats() + "\"}";
	}

	private static final class PendingOpen {
		final int generation;
		final WebLifecycleMsg.OpenSpec spec;
		final LevelStorageSource.LevelStorageAccess access;
		final PackRepository packRepository;
		final WorldStem stem;

		PendingOpen(
			final int generation,
			final WebLifecycleMsg.OpenSpec spec,
			final LevelStorageSource.LevelStorageAccess access,
			final PackRepository packRepository,
			final WorldStem stem
		) {
			this.generation = generation;
			this.spec = spec;
			this.access = access;
			this.packRepository = packRepository;
			this.stem = stem;
		}
	}

	private static PendingOpen pendingOpen;
	private static int openGeneration;

	@org.teavm.jso.JSFunctor
	private interface YieldCallback extends org.teavm.jso.JSObject {
		void run();
	}

	private static final YieldCallback COMPLETE_PENDING_OPEN = WebWorkerServer::completePendingOpen;

	@org.teavm.jso.JSBody(params = {"cb"}, script = "self.setTimeout(function() { cb(); }, 0);")
	private static native void yieldOnce(YieldCallback cb);

	private static PendingOpen prepareOpen(final WebLifecycleMsg.OpenSpec spec) throws Exception {
		if (current != null || pendingOpen != null) {
			throw new IllegalStateException("a world is already open in this worker");
		}
		LevelStorageSource levelSource = LevelStorageSource.createDefault(Path.of(WebSaves.SAVES));
		LevelStorageSource.LevelStorageAccess access = levelSource.createAccess(spec.levelId);
		if (!spec.packNames.isEmpty()) {
			try {
				String dir = access.getLevelPath(net.minecraft.world.level.storage.LevelResource.DATAPACK_DIR)
					.toAbsolutePath().normalize().toString();
				WebSaves.mkdirs(dir);
				for (int i = 0; i < spec.packNames.size(); i++) {
					WebSaves.writeFile(dir + "/" + spec.packNames.get(i), spec.packData.get(i));
				}
				System.out.println("[26.3-server] stored " + spec.packNames.size() + " data pack(s) in " + dir);
				spec.packData.clear();
				spec.packNames.clear();
			} catch (Exception e) {
				access.safeClose();
				throw e;
			}
		}
		preparePendingServerMods();
		PackRepository packRepository = ServerPacksSource.createPackRepository(access);
		WorldStem stem;
		try {
			stem = spec.create ? createStem(access, spec, packRepository) : openStem(access, spec, packRepository);
		} catch (Exception e) {
			access.safeClose();
			throw e;
		}
		try {
			java.nio.file.Path worldModsPath = access.getLevelPath(net.minecraft.world.level.storage.LevelResource.ROOT)
				.toAbsolutePath().normalize().resolve("webcraft-world-mods.json");
			if (spec.worldModsJson != null && !spec.worldModsJson.isEmpty()) {
				WebSaves.writeFile(worldModsPath.toString(),
					spec.worldModsJson.getBytes(java.nio.charset.StandardCharsets.UTF_8));
			} else {
				java.nio.file.Files.deleteIfExists(worldModsPath);
			}
		} catch (Throwable ignored) {
		}
		if (spec.create) {
			try {
				access.saveDataTag(stem.worldDataAndGenSettings().data());
			} catch (Exception e) {
				try {
					stem.close();
				} catch (Throwable ignored) {
				}
				access.safeClose();
				throw e;
			}
		}
		return new PendingOpen(++openGeneration, spec, access, packRepository, stem);
	}

	private static void finishOpen(final PendingOpen prepared, final boolean preSpawnAttempted) {
		GameProfile host = new GameProfile(prepared.spec.playerId, prepared.spec.playerName);
		ServerProgressRelay listener = new ServerProgressRelay(LoggingLevelLoadListener.forSingleplayer());
		applyLanFlags(false);
		WebServerPump.install();
		try {
			current = MinecraftServer.spin(thread -> {
				WebWorkerServer server = new WebWorkerServer(thread, prepared.access, prepared.packRepository, prepared.stem, offlineServices(), listener, host,
					prepared.spec.viewDistance, prepared.spec.simulationDistance);
				listener.bind(server);
				current = server;
				return server;
			});
		} catch (RuntimeException | Error e) {
			current = null;
			WebGenLane.stop();
			throw e;
		}
		if (preSpawnAttempted) {
			WebGenLane.activate();
		} else {
			WebGenLane.start();
		}
	}

	private static void closePendingOpen(final PendingOpen prepared) {
		try {
			prepared.stem.close();
		} catch (Throwable ignored) {
		}
		prepared.access.safeClose();
	}

	private static void completeOpen(final PendingOpen prepared, final boolean preSpawnAttempted) {
		finishOpen(prepared, preSpawnAttempted);
		MinecraftServer server = current;
		if (server == null) {
			reply(WebLifecycleMsg.encodeFatal("the server did not start"));
			return;
		}
		server.getConnection().startMemoryChannel();
		reply(WebLifecycleMsg.encodeSimple(WebLifecycleMsg.READY));
	}

	private static void completePendingOpen() {
		PendingOpen prepared = pendingOpen;
		if (prepared == null) {
			return;
		}
		pendingOpen = null;
		if (prepared.generation != openGeneration) {
			closePendingOpen(prepared);
			return;
		}
		try {
			completeOpen(prepared, true);
		} catch (Throwable e) {
			pendingServerMods = null;
			unloadServerMods();
			org.slf4j.LoggerFactory.getLogger("26.3-server").error("world open failed", e);
			reply(WebLifecycleMsg.encodeFatal(String.valueOf(e)));
		} finally {
			WebServerMain.wake();
		}
	}

	public static void open(final WebLifecycleMsg.OpenSpec spec) throws Exception {
		PendingOpen prepared = prepareOpen(spec);
		finishOpen(prepared, false);
	}

	public static void stop() {
		openGeneration++;
		awaitingOpenStructures = false;
		PendingOpen pending = pendingOpen;
		pendingOpen = null;
		if (pending != null) {
			closePendingOpen(pending);
		}
		MinecraftServer server = current;
		pendingServerMods = null;
		pendingHostModBlobs = java.util.Collections.emptyMap();
		unloadServerMods();
		closeLan();
		current = null;
		WebWorkerLodSampler.reset();
		WebGenLane.stop();
		if (server != null) {
			server.halt(false);
		}
		net.minecraft.server.Web263SpawnBiomes.clear();
		net.minecraft.util.profiling.metrics.MetricsRegistry.INSTANCE.clear();
		net.minecraft.world.level.levelgen.feature.FeatureCountTracker.clearCounts();
		net.minecraft.world.level.block.RedstoneTorchBlock.web263ClearRecentToggles();
		net.minecraft.world.level.chunk.storage.SerializableChunkData.web263ClearBiomeLookupCache();
		WebSimdKernels.releaseTransientArenas();
		discardPrewarm();
		startPrewarm();
	}

	static void drainLan() {
		JsWispHost host = lanHost;
		if (host != null) {
			host.drain();
		}
	}

	private static final int LAN_COMPRESSION_ANNOUNCED = 1 << 20;
	private static boolean lanCompress = true;
	private static int lanGenSharePercent = 25;

	static int lanGenShare() {
		return net.minecraft.server.Web263Lan.remoteGuests > 0 && lanGenSharePercent < 100 ? lanGenSharePercent : 0;
	}

	private static void applyLanFlags(final boolean hosting) {
		boolean weakHost = WebWorkerTransport.pageCores() <= 2;
		lanCompress = WebWorkerTransport.queryInt("lancompress", 1) != 0;
		JsWispHost.deflateBytes = lanCompress ? Math.max(256, WebWorkerTransport.queryInt("landeflate", 2048)) : 0;
		io.netty.channel.relay.RelayHostChannel.largePacketBytes = Math.max(256, JsWispHost.deflateBytes);
		WispHostSession.batchFrames = WebWorkerTransport.queryInt("lanbatch", 1) != 0;
		net.minecraft.server.Web263Lan.holdMode = Math.max(0, Math.min(2, WebWorkerTransport.queryInt("lanhold", 2)));
		net.minecraft.server.Web263Lan.loadedMode = Math.max(0, Math.min(2, WebWorkerTransport.queryInt("lanloaded", 1)));
		net.minecraft.server.Web263Lan.chunkWindowMax = Math.max(2, Math.min(256, WebWorkerTransport.queryInt("lanwindow", 24)));
		net.minecraft.server.Web263Lan.chunkWindowStart = Math.min(8, net.minecraft.server.Web263Lan.chunkWindowMax);
		net.minecraft.server.Web263Lan.chunkBudgetPerTick = Math.max(1, Math.min(64, WebWorkerTransport.queryInt("lanchunks", weakHost ? 2 : 8)));
		net.minecraft.server.Web263Lan.ticketSlots = Math.max(1, Math.min(4, WebWorkerTransport.queryInt("lanslots", weakHost ? 1 : 4)));
		net.minecraft.server.Web263Lan.ticketTurnNanos = Math.max(1, Math.min(120, WebWorkerTransport.queryInt("lanturn", 15))) * 1_000_000_000L;
		lanGenSharePercent = Math.max(5, Math.min(100, WebWorkerTransport.queryInt("langenshare", 25)));
		playerSaveSeconds = Math.max(0, Math.min(300, WebWorkerTransport.queryInt("playersave", 10)));
		int raise = WebWorkerTransport.queryInt("srvraise", 0);
		int lower = WebWorkerTransport.queryInt("srvlower", 0);
		if (raise > 0) {
			net.minecraft.server.Web263ServerLoad.RAISE_MS = raise;
		}
		if (lower > 0) {
			net.minecraft.server.Web263ServerLoad.LOWER_MS = lower;
		}
		if (!hosting) {
			return;
		}
		System.out.println("[26.3-lan] hosting: compress=" + lanCompress + " (over " + JsWispHost.deflateBytes + " B) batch=" + WispHostSession.batchFrames
			+ " hold=" + net.minecraft.server.Web263Lan.holdMode + " loaded=" + net.minecraft.server.Web263Lan.loadedMode
			+ " chunkWindow=" + net.minecraft.server.Web263Lan.chunkWindowStart + ".." + net.minecraft.server.Web263Lan.chunkWindowMax
			+ " chunksPerTick=" + net.minecraft.server.Web263Lan.chunkBudgetPerTick + " genShare=" + lanGenSharePercent + " ticketSlots=" + net.minecraft.server.Web263Lan.ticketSlots
			+ " cores=" + WebWorkerTransport.pageCores());
	}

	private static void openLan(final WebLifecycleMsg.HostSpec spec) {
		WebWorkerServer server = current;
		if (server == null) {
			replyHostState(WebLifecycleMsg.HOST_ERROR, "", -1, "no integrated server is running");
			return;
		}
		closeLan();
		applyLanFlags(true);
		server.applyOtherPlayerSettings(spec.gameType, spec.commands);
		server.lanMaxPlayers = spec.maxPlayers;
		server.lanIcon = spec.icon.length > 0 ? new net.minecraft.network.protocol.status.ServerStatus.Favicon(spec.icon) : null;
		String motd = spec.motd.isEmpty() ? server.getMotd() : spec.motd;
		boolean isModded = spec.modManifestJson != null && spec.modManifestJson.contains("\"modded\":true");
		if (isModded && !motd.contains(LanServers.MODDED_SUFFIX)) {
			motd = motd + LanServers.MODDED_SUFFIX;
		}
		if (!spec.passwordHash.isEmpty()) {
			motd = motd + LanServers.LOCKED_SUFFIX;
		}
		JsWispHost.Listener stateCb = (state, address, port, message) -> {
			if (current != server) {
				return;
			}
			server.published = state == WebLifecycleMsg.HOST_BOUND;
			server.setPort(server.published ? port : -1);
			replyHostState(state, address, port, message);
		};
		if (spec.p2pMode) {
			WispHostSession.Socket p2pSocket = new WispHostSession.Socket() {
				@Override
				public void send(final byte[] frame) {
					reply(WebLifecycleMsg.encodeP2pFrame(frame));
				}

				@Override
				public void close() {
				}
			};
			lanHost = JsWispHost.createP2p(
				channel -> channel.pipeline().addLast(server.getConnection().newRemoteChildHandler()),
				motd, spec.passwordHash, p2pSocket, stateCb);
		} else {
			lanHost = new JsWispHost(spec.socketUrl,
				channel -> channel.pipeline().addLast(server.getConnection().newRemoteChildHandler()),
				spec.port, motd, spec.announce, spec.passwordHash, stateCb);
		}
		lanHost.setMaxPlayersHint(spec.maxPlayers);
		lanHost.setModManifest(spec.modManifestJson, spec.requiredModHash, spec.requiredModsSummary);
		if (!pendingHostModBlobs.isEmpty()) {
			lanHost.setHostModBlobs(pendingHostModBlobs);
		}
	}

	private static void closeLan() {
		JsWispHost host = lanHost;
		lanHost = null;
		if (host != null) {
			host.close();
		} else if (current != null && current.published) {
			current.published = false;
			current.setPort(-1);
			replyHostState(WebLifecycleMsg.HOST_IDLE, "", -1, "");
		}
	}

	private static void replyHostState(final byte state, final String address, final int port, final String message) {
		WebLifecycleMsg.HostState value = new WebLifecycleMsg.HostState();
		value.state = state;
		value.address = address == null ? "" : address;
		value.port = port;
		value.message = message == null ? "" : message;
		reply(WebLifecycleMsg.encodeHostState(value));
	}

	private static WebLifecycleMsg.Pipe pipe;

	public static void attach(final WebLifecycleMsg.Pipe out) {
		pipe = out;
	}

	private static void reply(final byte[] message) {
		if (pipe == null) {
			System.out.println("[26.3-server] no page channel attached; dropping a lifecycle reply");
			return;
		}
		pipe.post(message);
	}

	private static final class ServerProgressRelay implements LevelLoadListener {
		private static final int RADIUS = 11;
		private static final int DIAMETER = RADIUS * 2 + 1;
		private static final long PROGRESS_UPDATE_INTERVAL_NANOS = 33_000_000L;
		private final LevelLoadListener delegate;
		private final WebLifecycleMsg.ProgressSnapshot snapshot = new WebLifecycleMsg.ProgressSnapshot();
		private final byte[] statuses = new byte[DIAMETER * DIAMETER];
		private ChunkLoadStatusView statusView;
		private Stage stage = Stage.START_SERVER;
		private int currentChunks;
		private int totalChunks;
		private long lastProgressSendNanos;

		ServerProgressRelay(final LevelLoadListener delegate) {
			this.delegate = delegate;
			this.snapshot.radius = RADIUS;
			this.snapshot.statuses = this.statuses;
		}

		void bind(final MinecraftServer server) {
			this.statusView = server.createChunkLoadStatusView(RADIUS);
		}

		@Override
		public void start(final Stage stage, final int totalChunks) {
			this.delegate.start(stage, totalChunks);
			this.stage = stage;
			this.currentChunks = 0;
			this.totalChunks = totalChunks;
			send(WebLifecycleMsg.PROGRESS_START);
		}

		@Override
		public void update(final Stage stage, final int currentChunks, final int totalChunks) {
			this.delegate.update(stage, currentChunks, totalChunks);
			this.stage = stage;
			this.currentChunks = currentChunks;
			this.totalChunks = totalChunks;
			send(WebLifecycleMsg.PROGRESS_UPDATE);
		}

		@Override
		public void finish(final Stage stage) {
			this.delegate.finish(stage);
			this.stage = stage;
			send(WebLifecycleMsg.PROGRESS_FINISH);
		}

		@Override
		public void updateFocus(final ResourceKey<net.minecraft.world.level.Level> dimension, final ChunkPos chunkPos) {
			this.delegate.updateFocus(dimension, chunkPos);
			if (this.statusView != null) {
				this.statusView.moveTo(dimension, chunkPos);
			}
			send(WebLifecycleMsg.PROGRESS_UPDATE);
		}

		private void send(final byte event) {
			if (this.statusView == null) {
				return;
			}
			long now = System.nanoTime();
			if (event == WebLifecycleMsg.PROGRESS_UPDATE
				&& this.lastProgressSendNanos != 0L
				&& (now - this.lastProgressSendNanos) < PROGRESS_UPDATE_INTERVAL_NANOS) {
				return;
			}
			this.lastProgressSendNanos = now;
			WebLifecycleMsg.ProgressSnapshot snap = this.snapshot;
			snap.event = event;
			snap.stage = (byte)this.stage.ordinal();
			snap.currentChunks = this.currentChunks;
			snap.totalChunks = this.totalChunks;
			byte[] grid = this.statuses;
			for (int z = 0; z < DIAMETER; z++) {
				int row = z * DIAMETER;
				for (int x = 0; x < DIAMETER; x++) {
					ChunkStatus status = this.statusView.get(x, z);
					grid[row + x] = status == null ? -1 : (byte)status.getIndex();
				}
			}
			reply(WebLifecycleMsg.encodeProgress(snap));
		}
	}

	private static boolean awaitingOpenStructures;

	private static void handleOpenSpec(final WebLifecycleMsg.OpenSpec spec) {
		try {
			PendingOpen prepared = prepareOpen(spec);
			boolean earlyGen = WebWorkerTransport.queryInt("earlygen", 1) != 0;
			if (earlyGen) {
				if (WebGenLane.preSpawn()) {
					pendingOpen = prepared;
					yieldOnce(COMPLETE_PENDING_OPEN);
					return;
				}
				completeOpen(prepared, true);
			} else {
				completeOpen(prepared, false);
			}
		} catch (Throwable e) {
			pendingServerMods = null;
			unloadServerMods();
			org.slf4j.LoggerFactory.getLogger("26.3-server").error("world open failed", e);
			reply(WebLifecycleMsg.encodeFatal(String.valueOf(e)));
		}
	}

	public static void serve(final byte[] message) {
		switch (WebLifecycleMsg.opOf(message)) {
			case WebLifecycleMsg.OPEN: {
				WebLifecycleMsg.OpenSpec spec = WebLifecycleMsg.decodeOpen(message);
				if (spec == null) {
					reply(WebLifecycleMsg.encodeFatal("malformed world open request"));
					return;
				}
				pendingHostModBlobs = java.util.Collections.emptyMap();
				if (WebPackResources.structuresPending()) {
					final int gen = openGeneration;
					awaitingOpenStructures = true;
					WebPackResources.awaitStructures(() -> {
						awaitingOpenStructures = false;
						if (gen != openGeneration) {
							return;
						}
						handleOpenSpec(spec);
						WebServerMain.wake();
					});
					return;
				}
				handleOpenSpec(spec);
				break;
			}
			case WebLifecycleMsg.STOP:
				try {
					stop();
				} catch (Throwable e) {
					org.slf4j.LoggerFactory.getLogger("26.3-server").error("shutdown failed", e);
				}
				WebSaves.flush();
				WebServerMain.pushWorldList();
				reply(WebLifecycleMsg.encodeSimple(WebLifecycleMsg.STOPPED));
				break;
			case WebLifecycleMsg.HOST_OPEN:
			case WebLifecycleMsg.P2P_HOST_OPEN: {
				WebLifecycleMsg.HostSpec spec = WebLifecycleMsg.decodeHostOpen(message);
				if (spec == null) {
					replyHostState(WebLifecycleMsg.HOST_ERROR, "", -1, "malformed relay host request");
					return;
				}
				try {
					openLan(spec);
				} catch (Throwable e) {
					org.slf4j.LoggerFactory.getLogger("26.3-server").error("relay hosting failed", e);
					replyHostState(WebLifecycleMsg.HOST_ERROR, "", -1, String.valueOf(e));
				}
				break;
			}
			case WebLifecycleMsg.HOST_CLOSE:
				closeLan();
				replyHostState(WebLifecycleMsg.HOST_IDLE, "", -1, "");
				break;
			case WebLifecycleMsg.HOST_SETTINGS: {
				WebLifecycleMsg.HostSpec settings = WebLifecycleMsg.decodeHostSettings(message);
				if (settings != null && current != null) {
					current.applyOtherPlayerSettings(settings.gameType, settings.commands);
					current.lanMaxPlayers = settings.maxPlayers;
					if (lanHost != null) {
						lanHost.setPasswordHash(settings.passwordHash);
						lanHost.setMaxPlayersHint(settings.maxPlayers);
					}
				}
				break;
			}
			case WebLifecycleMsg.HOST_SELF_GAMEMODE: {
				int selfMode = WebLifecycleMsg.decodeHostSelfGameMode(message);
				if (selfMode >= 0 && current != null) {
					current.applyHostSelfGameMode(selfMode);
				}
				break;
			}
			case WebLifecycleMsg.HOST_MOD_MANIFEST: {
				String[] manifest = WebLifecycleMsg.decodeHostModManifest(message);
				if (manifest != null && lanHost != null) {
					lanHost.setModManifest(manifest[0], manifest[1], manifest[2]);
				}
				break;
			}
			case WebLifecycleMsg.P2P_FRAME: {
				byte[] p2pFrame = WebLifecycleMsg.decodeP2pFrame(message);
				if (p2pFrame != null && lanHost != null && lanHost.isP2p()) {
					lanHost.enqueueRawFrame(p2pFrame);
				}
				break;
			}
			case WebLifecycleMsg.HOST_MOD_BLOBS: {
				java.util.Map<String, byte[]> blobs = WebLifecycleMsg.decodeHostModBlobs(message);
				if (blobs != null) {
					pendingHostModBlobs = blobs;
					if (lanHost != null) {
						lanHost.setHostModBlobs(blobs);
					}
				}
				break;
			}
			case WebLifecycleMsg.SERVER_MODS: {
				WebLifecycleMsg.ServerModsSpec modsSpec = WebLifecycleMsg.decodeServerMods(message);
				if (modsSpec != null) {
					applyServerMods(modsSpec);
				}
				break;
			}
			case WebLifecycleMsg.DISTANCES: {
				int[] distances = WebLifecycleMsg.decodeDistances(message);
				if (distances != null && current != null) {
					current.viewDistance = distances[0];
					current.simulationDistance = distances[1];
				}
				break;
			}
			case WebLifecycleMsg.PAUSE: {
				Boolean requested = WebLifecycleMsg.decodePause(message);
				if (requested != null && current != null) {
					current.pauseRequested = requested.booleanValue();
				}
				break;
			}
			default:
				break;
		}
	}

	private static WorldStem createStem(
			final LevelStorageSource.LevelStorageAccess access,
			final WebLifecycleMsg.OpenSpec spec,
			final PackRepository packRepository) throws Exception {
		WorldDataConfiguration dataConfiguration = dataConfigurationOf(spec);
		LevelSettings settings = new LevelSettings(
			spec.levelName,
			GameType.byId(spec.gameType),
			new LevelSettings.DifficultySettings(Difficulty.byId(spec.difficulty), spec.hardcore, spec.difficultyLocked),
			spec.allowCommands,
			dataConfiguration
		);
		long seed = spec.seed;
		String fixed = WebWorkerTransport.pageFixedSeed();
		if (!fixed.isEmpty()) {
			seed = Long.parseLong(fixed);
			System.out.println("[26.3-server] using fixed seed " + seed);
		}
		WorldOptions options = new WorldOptions(seed, spec.generateStructures, spec.bonusChest);
		return loadWithModPackRecovery(
			access,
			new WorldLoader.PackConfig(packRepository, dataConfiguration, false, false),
			context -> {
				WorldDimensions baseDimensions = dimensionsFor(spec.preset, context.datapackWorldRegistries());
				WorldDimensions activeDimensions = applyModBiomeRegions(baseDimensions, options.seed(), context.datapackWorldRegistries());
				WorldDimensions.Complete complete = activeDimensions.bake(context.datapackDimensions().lookupOrThrow(Registries.LEVEL_STEM));
				return new WorldLoader.DataLoadOutput<>(
					new LevelDataAndDimensions.WorldDataAndGenSettings(
						new PrimaryLevelData(settings.withDataConfiguration(context.dataConfiguration()),
							complete.specialWorldProperty(), complete.lifecycle()),
						new WorldGenSettings(options, baseDimensions)
					),
					complete.dimensionsRegistryAccess()
				);
			},
			true
		);
	}

	private static WorldDataConfiguration dataConfigurationOf(final WebLifecycleMsg.OpenSpec spec) {
		if (spec.enabledPacks.isEmpty() && spec.features.isEmpty()) {
			return WorldDataConfiguration.DEFAULT;
		}
		List<Identifier> flags = new java.util.ArrayList<>();
		for (String name : spec.features) {
			Identifier id = Identifier.tryParse(name);
			if (id != null) {
				flags.add(id);
			}
		}
		net.minecraft.world.flag.FeatureFlagSet features = flags.isEmpty()
			? net.minecraft.world.flag.FeatureFlags.DEFAULT_FLAGS
			: net.minecraft.world.flag.FeatureFlags.REGISTRY.fromNames(flags);
		net.minecraft.world.level.DataPackConfig packs = spec.enabledPacks.isEmpty()
			? net.minecraft.world.level.DataPackConfig.DEFAULT
			: new net.minecraft.world.level.DataPackConfig(List.copyOf(spec.enabledPacks), List.copyOf(spec.disabledPacks));
		System.out.println("[26.3-server] creating with data packs " + packs.getEnabled() + ", features " + spec.features);
		return new WorldDataConfiguration(packs, features);
	}

	private static WorldLoader.PackConfig withAdditionalEnabledModPacks(
			final WorldLoader.PackConfig base, final List<String> extraEnabled) {
		if (extraEnabled == null || extraEnabled.isEmpty()) {
			return base;
		}
		base.packRepository().reload();
		WorldDataConfiguration cfg = base.initialDataConfig();
		List<String> enabled = new java.util.ArrayList<>(cfg.dataPacks().getEnabled());
		List<String> disabled = new java.util.ArrayList<>(cfg.dataPacks().getDisabled());
		boolean changed = false;
		for (String packId : extraEnabled) {
			if (!isAutoModDataPackId(packId) || base.packRepository().getPack(packId) == null) {
				continue;
			}
			if (disabled.remove(packId)) {
				changed = true;
			}
			if (!enabled.contains(packId)) {
				enabled.add(packId);
				changed = true;
			}
		}
		if (!changed) {
			return base;
		}
		WorldDataConfiguration nextCfg = new WorldDataConfiguration(
			new net.minecraft.world.level.DataPackConfig(List.copyOf(enabled), List.copyOf(disabled)),
			cfg.enabledFeatures());
		return new WorldLoader.PackConfig(base.packRepository(), nextCfg, base.safeMode(), base.initMode());
	}

	private static WorldStem openStem(
			final LevelStorageSource.LevelStorageAccess access,
			final WebLifecycleMsg.OpenSpec spec,
			final PackRepository packRepository) throws Exception {
		Dynamic<?> levelDataTag = access.getUnfixedDataTag(false);
		WorldLoader.PackConfig packConfig = withAdditionalEnabledModPacks(
			LevelStorageSource.getPackConfig(levelDataTag, packRepository, false),
			spec != null ? spec.enabledPacks : null
		);
		return loadWithModPackRecovery(
			access,
			packConfig,
			context -> {
				Registry<LevelStem> datapackDimensions = context.datapackDimensions().lookupOrThrow(Registries.LEVEL_STEM);
				LevelDataAndDimensions data = LevelStorageSource.getLevelDataAndDimensions(
					access, levelDataTag, context.dataConfiguration(), datapackDimensions, context.datapackWorldRegistries()
				);
				WorldGenSettings savedGen = data.worldDataAndGenSettings().genSettings();
				WorldDimensions activeDimensions = applyModBiomeRegions(
					savedGen.dimensions(), savedGen.options().seed(), context.datapackWorldRegistries()
				);
				net.minecraft.core.RegistryAccess.Frozen finalDims = activeDimensions != savedGen.dimensions()
					? activeDimensions.bake(datapackDimensions).dimensionsRegistryAccess()
					: data.dimensions().dimensionsRegistryAccess();
				return new WorldLoader.DataLoadOutput<>(data.worldDataAndGenSettings(), finalDims);
			},
			false
		);
	}

	private static boolean isAutoModDataPackId(final String packId) {
		return packId != null && packId.startsWith("file/mod_") && packId.endsWith("_data.zip");
	}

	private static String collectErrorDiagnostic(final Throwable root) {
		StringBuilder sb = new StringBuilder();
		java.util.Set<Throwable> seen = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
		Throwable cur = root;
		while (cur != null && seen.add(cur)) {
			if (sb.length() > 0) {
				sb.append('\n');
			}
			sb.append(cur.toString());
			if (cur instanceof net.minecraft.ReportedException re && re.getReport() != null) {
				try {
					sb.append('\n').append(re.getReport().getFriendlyReport(net.minecraft.ReportType.CRASH));
				} catch (Throwable ignored) {
				}
			}
			cur = cur.getCause();
		}
		return sb.toString();
	}

	private static java.util.Set<String> packDataNamespaces(final PackRepository repo, final String packId) {
		java.util.Set<String> out = new java.util.LinkedHashSet<>();
		try {
			net.minecraft.server.packs.repository.Pack pack = repo.getPack(packId);
			if (pack != null) {
				try (java.util.stream.Stream<net.minecraft.server.packs.PackResources> stream = pack.open()) {
					stream.forEach(res -> {
						try (res) {
							for (String ns : res.getNamespaces(net.minecraft.server.packs.PackType.SERVER_DATA)) {
								if (!"minecraft".equals(ns) && !"c".equals(ns)) {
									out.add(ns);
								}
							}
						} catch (Throwable ignored) {
						}
					});
				}
			}
		} catch (Throwable ignored) {
		}
		return out;
	}

	private static WorldLoader.PackConfig withoutModPacks(
			final WorldLoader.PackConfig base, final java.util.Set<String> dropPackIds) {
		WorldDataConfiguration cfg = base.initialDataConfig();
		List<String> enabled = new java.util.ArrayList<>();
		List<String> disabled = new java.util.ArrayList<>(cfg.dataPacks().getDisabled());
		for (String id : cfg.dataPacks().getEnabled()) {
			if (dropPackIds.contains(id)) {
				if (!disabled.contains(id)) {
					disabled.add(id);
				}
			} else {
				enabled.add(id);
			}
		}
		if (enabled.isEmpty()) {
			enabled.add("vanilla");
		}
		WorldDataConfiguration nextCfg = new WorldDataConfiguration(
			new net.minecraft.world.level.DataPackConfig(List.copyOf(enabled), List.copyOf(disabled)),
			cfg.enabledFeatures());
		return new WorldLoader.PackConfig(base.packRepository(), nextCfg, base.safeMode(), base.initMode());
	}

	private static void deleteIsolatedModPackFiles(
			final LevelStorageSource.LevelStorageAccess access, final java.util.Collection<String> droppedIds) {
		if (access == null || droppedIds.isEmpty()) {
			return;
		}
		try {
			String dir = access.getLevelPath(net.minecraft.world.level.storage.LevelResource.DATAPACK_DIR)
				.toAbsolutePath().normalize().toString();
			for (String id : droppedIds) {
				if (id.startsWith("file/")) {
					String fn = id.substring("file/".length());
					if (WebLifecycleMsg.safePackName(fn)) {
						new File(dir + "/" + fn).delete();
					}
				}
			}
		} catch (Throwable ignored) {
		}
	}

	private static WorldStem loadWithModPackRecovery(
			final LevelStorageSource.LevelStorageAccess access,
			final WorldLoader.PackConfig packConfig,
			final WorldLoader.WorldDataSupplier<LevelDataAndDimensions.WorldDataAndGenSettings> supplier,
			final boolean removeFailedFiles) throws Exception {
		try {
			return load(packConfig, supplier);
		} catch (Exception firstErr) {
			List<String> enabledModPacks = new java.util.ArrayList<>();
			for (String id : packConfig.initialDataConfig().dataPacks().getEnabled()) {
				if (isAutoModDataPackId(id)) {
					enabledModPacks.add(id);
				}
			}
			if (enabledModPacks.isEmpty()) {
				throw firstErr;
			}

			String diag = collectErrorDiagnostic(firstErr);
			java.util.Set<String> implicated = new java.util.LinkedHashSet<>();
			for (String packId : enabledModPacks) {
				for (String ns : packDataNamespaces(packConfig.packRepository(), packId)) {
					if (diag.contains(ns + ":") || diag.contains("/" + ns + "/")) {
						implicated.add(packId);
						break;
					}
				}
			}

			if (!implicated.isEmpty() && implicated.size() < enabledModPacks.size()) {
				System.out.println("[26.3-server] isolating incompatible mod data pack(s) after registry error: " + implicated);
				try {
					WorldStem recovered = load(withoutModPacks(packConfig, implicated), supplier);
					if (removeFailedFiles) {
						deleteIsolatedModPackFiles(access, implicated);
					}
					return recovered;
				} catch (Exception secondErr) {
					System.out.println("[26.3-server] partial mod data pack recovery failed (" + secondErr + "); isolating remaining mod data packs");
				}
			}

			java.util.Set<String> allModPacks = new java.util.LinkedHashSet<>(enabledModPacks);
			System.out.println("[26.3-server] skipping incompatible auto-attached mod data pack(s) after registry error: " + allModPacks);
			WorldStem recovered = load(withoutModPacks(packConfig, allModPacks), supplier);
			if (removeFailedFiles) {
				deleteIsolatedModPackFiles(access, allModPacks);
			}
			return recovered;
		}
	}

	private static final java.util.ArrayDeque<Runnable> prewarmQueue = new java.util.ArrayDeque<>();
	private static PrewarmState prewarm;

	private static final class PrewarmState {
		net.minecraft.server.packs.resources.CloseableResourceManager resources;
		LayeredRegistryAccess<RegistryLayer> initial;
		List<Registry.PendingTags<?>> staticTags;
		net.minecraft.core.RegistryAccess.Frozen worldgen;
		HolderLookup.Provider worldProvider;
		net.minecraft.core.RegistryAccess.Frozen datapackDimensions;
		net.minecraft.core.RegistryAccess.Frozen normalDimensions;
		net.minecraft.server.ReloadableServerResources dataPackResources;
		boolean done;
		boolean cancelled;
		Throwable failed;
		long startMillis;

		void closeResources() {
			if (this.resources != null) {
				try {
					this.resources.close();
				} catch (Throwable ignored) {
				}
				this.resources = null;
			}
		}
	}

	private static boolean prewarmAwaitingStructures;

	private static final YieldCallback FALLBACK_PREWARM = () -> {
		clearFallbackPrewarmTimer();
		startPrewarm();
		WebServerMain.wake();
	};

	@org.teavm.jso.JSBody(params = {"cb", "ms"}, script =
		"if (self.__minecraftPrewarmTimer) { self.clearTimeout(self.__minecraftPrewarmTimer); }"
		+ "self.__minecraftPrewarmTimer = self.setTimeout(function() { self.__minecraftPrewarmTimer = 0; cb(); }, ms | 0);")
	private static native void setFallbackPrewarmTimer(YieldCallback cb, int ms);

	@org.teavm.jso.JSBody(script =
		"if (self.__minecraftPrewarmTimer) { self.clearTimeout(self.__minecraftPrewarmTimer); self.__minecraftPrewarmTimer = 0; }")
	private static native void clearFallbackPrewarmTimer();

	static void scheduleFallbackPrewarm(final int delayMs) {
		if (current != null || pendingOpen != null || awaitingOpenStructures || prewarm != null) {
			return;
		}
		if (WebWorkerTransport.queryInt("prewarm", 1) == 0) {
			return;
		}
		setFallbackPrewarmTimer(FALLBACK_PREWARM, delayMs);
	}

	static void onClientTitle() {
		clearFallbackPrewarmTimer();
		startPrewarm();
		WebServerMain.wake();
	}

	static void startPrewarm() {
		if (current != null || pendingOpen != null || awaitingOpenStructures || prewarm != null) {
			return;
		}
		if (WebWorkerTransport.queryInt("prewarm", 1) == 0) {
			return;
		}
		if (WebPackResources.structuresPending()) {
			if (!prewarmAwaitingStructures) {
				prewarmAwaitingStructures = true;
				WebPackResources.awaitStructures(() -> {
					prewarmAwaitingStructures = false;
					startPrewarm();
					WebServerMain.wake();
				});
			}
			return;
		}
		clearFallbackPrewarmTimer();
		PrewarmState p = new PrewarmState();
		p.startMillis = System.currentTimeMillis();
		prewarm = p;
		prewarmQueue.clear();
		java.util.concurrent.Executor exec = r -> {
			if (!p.cancelled) {
				prewarmQueue.add(r);
			}
		};
		exec.execute(() -> {
			if (p.cancelled) {
				return;
			}
			try {
				PackRepository vanillaRepo = ServerPacksSource.createVanillaTrustedRepository();
				WorldLoader.PackConfig packConfig = new WorldLoader.PackConfig(vanillaRepo, WorldDataConfiguration.DEFAULT, false, false);
				com.mojang.datafixers.util.Pair<WorldDataConfiguration, net.minecraft.server.packs.resources.CloseableResourceManager> opened =
					packConfig.createResourceManager();
				WorldDataConfiguration configured = opened.getFirst();
				p.resources = opened.getSecond();
				p.initial = RegistryLayer.createRegistryAccess();
				p.staticTags = net.minecraft.tags.TagLoader.loadTagsForExistingRegistries(p.resources, p.initial.getLayer(RegistryLayer.STATIC));
				net.minecraft.core.RegistryAccess.Frozen loadContext = p.initial.getAccessForLoading(RegistryLayer.WORLD);
				List<HolderLookup.RegistryLookup<?>> lookups = net.minecraft.tags.TagLoader.buildUpdatedLookups(loadContext, p.staticTags);
				net.minecraft.resources.RegistryDataLoader.load(
					p.resources, lookups, net.minecraft.resources.RegistryDataLoader.WORLD_REGISTRIES, exec
				).thenComposeAsync(worldgen -> {
					if (p.cancelled) {
						return CompletableFuture.completedFuture(null);
					}
					p.worldgen = worldgen;
					List<HolderLookup.RegistryLookup<?>> worldLookups = java.util.stream.Stream.concat(
						lookups.stream(), worldgen.listRegistries()
					).toList();
					p.worldProvider = HolderLookup.Provider.create(worldLookups.stream());
					return net.minecraft.resources.RegistryDataLoader.load(
						p.resources, worldLookups, net.minecraft.resources.RegistryDataLoader.DIMENSION_REGISTRIES, exec
					);
				}, exec).thenComposeAsync(datapackDims -> {
					if (p.cancelled || datapackDims == null) {
						return CompletableFuture.completedFuture(null);
					}
					p.datapackDimensions = datapackDims;
					WorldDimensions normalDims = net.minecraft.world.level.levelgen.presets.WorldPresets.createNormalWorldDimensions(p.worldProvider);
					WorldDimensions.Complete complete = normalDims.bake(datapackDims.lookupOrThrow(Registries.LEVEL_STEM));
					p.normalDimensions = complete.dimensionsRegistryAccess();
					LayeredRegistryAccess<RegistryLayer> registries = p.initial.replaceFrom(RegistryLayer.WORLD, p.worldgen, p.normalDimensions);
					return net.minecraft.server.ReloadableServerResources.loadResources(
						p.resources,
						registries,
						p.staticTags,
						configured.enabledFeatures(),
						Commands.CommandSelection.INTEGRATED,
						LevelBasedPermissionSet.GAMEMASTER,
						exec,
						exec
					);
				}, exec).whenComplete((managers, err) -> {
					if (p.cancelled) {
						p.closeResources();
						return;
					}
					if (err != null) {
						p.failed = err;
						p.closeResources();
						System.out.println("[26.3-server] vanilla prewarm failed (" + err + "); will load on demand");
					} else if (managers != null) {
						p.dataPackResources = managers;
						p.done = true;
						System.out.println("[26.3-server] vanilla registries & data packs pre-warmed in "
							+ (System.currentTimeMillis() - p.startMillis) + "ms");
					}
				});
			} catch (Throwable e) {
				p.failed = e;
				p.closeResources();
				System.out.println("[26.3-server] vanilla prewarm failed (" + e + "); will load on demand");
			}
		});
	}

	static boolean tickPrewarm(final long budgetNanos) {
		PrewarmState p = prewarm;
		if (p == null || p.done || p.failed != null || p.cancelled || prewarmQueue.isEmpty()) {
			return false;
		}
		long deadline = System.nanoTime() + budgetNanos;
		while (!p.done && p.failed == null && !p.cancelled) {
			Runnable task = prewarmQueue.poll();
			if (task == null) {
				return false;
			}
			task.run();
			if (System.nanoTime() >= deadline) {
				break;
			}
		}
		return !p.done && p.failed == null && !p.cancelled && !prewarmQueue.isEmpty();
	}

	private static void discardPrewarm() {
		PrewarmState p = prewarm;
		prewarm = null;
		prewarmQueue.clear();
		if (p != null) {
			p.cancelled = true;
			p.closeResources();
		}
	}

	private static void drainPrewarmBlocking(final PrewarmState p) {
		while (!p.done && p.failed == null && !p.cancelled) {
			Runnable task = prewarmQueue.poll();
			if (task != null) {
				task.run();
			} else if (org.teavm.classlib.impl.Trampoline.hasWork()) {
				org.teavm.classlib.impl.Trampoline.drainUntil(System.nanoTime() + 50_000_000L);
			} else {
				break;
			}
		}
	}

	private static boolean isVanillaDefault(final WorldDataConfiguration config, final PackRepository packRepository) {
		List<String> enabled = config.dataPacks().getEnabled();
		java.util.Collection<String> selected = packRepository.getSelectedIds();
		return enabled.size() == 1 && "vanilla".equals(enabled.get(0))
			&& selected.size() == 1 && selected.contains("vanilla")
			&& net.minecraft.world.flag.FeatureFlags.DEFAULT_FLAGS.equals(config.enabledFeatures());
	}

	private static boolean sameDimensionKeys(
		final net.minecraft.core.RegistryAccess.Frozen a,
		final net.minecraft.core.RegistryAccess.Frozen b
	) {
		return a.lookupOrThrow(Registries.LEVEL_STEM).registryKeySet()
			.equals(b.lookupOrThrow(Registries.LEVEL_STEM).registryKeySet());
	}

	private static WorldStem load(
		final WorldLoader.PackConfig packConfig,
		final WorldLoader.WorldDataSupplier<LevelDataAndDimensions.WorldDataAndGenSettings> supplier
	) throws Exception {
		PrewarmState p = prewarm;
		if (p != null && p.failed == null && !p.cancelled) {
			WorldDataConfiguration actualConfig = MinecraftServer.configurePackRepository(
				packConfig.packRepository(), packConfig.initialDataConfig(), packConfig.initMode(), packConfig.safeMode());
			if (isVanillaDefault(actualConfig, packConfig.packRepository())) {
				prewarm = null;
				long t0 = System.currentTimeMillis();
				drainPrewarmBlocking(p);
				if (p.done && p.failed == null && !p.cancelled && p.resources != null) {
					try {
						WorldLoader.DataLoadContext context = new WorldLoader.DataLoadContext(
							p.resources, actualConfig, p.worldProvider, p.datapackDimensions);
						WorldLoader.DataLoadOutput<LevelDataAndDimensions.WorldDataAndGenSettings> output = supplier.get(context);
						LayeredRegistryAccess<RegistryLayer> registries = p.initial.replaceFrom(
							RegistryLayer.WORLD, p.worldgen, output.finalDimensions());
						net.minecraft.server.ReloadableServerResources managers;
						if (sameDimensionKeys(p.normalDimensions, output.finalDimensions())) {
							managers = p.dataPackResources;
						} else {
							managers = net.minecraft.server.ReloadableServerResources.loadResources(
								p.resources,
								registries,
								p.staticTags,
								actualConfig.enabledFeatures(),
								Commands.CommandSelection.INTEGRATED,
								LevelBasedPermissionSet.GAMEMASTER,
								net.minecraft.util.Util.backgroundExecutor(),
								Runnable::run
							).join();
						}
						managers.updateComponentsAndStaticRegistryTags();
						net.minecraft.server.packs.resources.CloseableResourceManager resources = p.resources;
						p.resources = null;
						System.out.println("[26.3-server] reused pre-warmed vanilla stem in " + (System.currentTimeMillis() - t0) + "ms");
						return new WorldStem(resources, managers, registries, output.cookie());
					} catch (Throwable e) {
						p.closeResources();
						System.out.println("[26.3-server] pre-warmed stem reuse failed (" + e + "); falling back to full load");
					}
				} else {
					p.closeResources();
				}
			} else {
				discardPrewarm();
			}
		} else {
			discardPrewarm();
		}

		WorldLoader.InitConfig config = new WorldLoader.InitConfig(
			packConfig, Commands.CommandSelection.INTEGRATED, LevelBasedPermissionSet.GAMEMASTER);
		CompletableFuture<WorldStem> future = WorldLoader.load(
			config, supplier, WorldStem::new, net.minecraft.util.Util.backgroundExecutor(), Runnable::run);
		return future.join();
	}

	private static WorldDimensions dimensionsFor(final String preset, final HolderLookup.Provider registries) {
		Identifier id = Identifier.tryParse(preset);
		if (id != null) {
			ResourceKey<WorldPreset> key = ResourceKey.create(Registries.WORLD_PRESET, id);
			Optional<WorldDimensions> dimensions = registries.lookup(Registries.WORLD_PRESET)
				.flatMap(lookup -> lookup.get(key))
				.map(holder -> holder.value().createWorldDimensions());
			if (dimensions.isPresent()) {
				return dimensions.get();
			}
			System.out.println("[26.3-server] unknown world preset " + preset + "; falling back to normal");
		}
		return net.minecraft.world.level.levelgen.presets.WorldPresets.createNormalWorldDimensions(registries);
	}

	private static Services offlineServices() {
		return Services.create(com.mojang.authlib.services.MinecraftServicesDiscoveryService.createOffline(Proxy.NO_PROXY), new File("/"));
	}

	@Override
	protected boolean initServer() {
		this.setUsesAuthentication(false);
		this.loadLevel();
		this.worldInitialAllowCommands = this.getWorldData().isAllowCommands();
		GameProfile host = this.getSingleplayerProfile();
		String levelName = this.getWorldData().getLevelName();
		this.setMotd(host != null ? host.name() + " - " + levelName : levelName);
		this.saveEverything(false, true, true);
		activatePendingServerMods(this);
		return true;
	}

	@Override
	protected void tickServer(final java.util.function.BooleanSupplier haveTime) {
		boolean wasPaused = this.paused;
		this.paused = shouldPause(this.pauseRequested, this.published);
		if (!wasPaused && this.paused) {
			net.minecraft.util.profiling.ProfilerFiller profiler = net.minecraft.util.profiling.Profiler.get();
			profiler.push("autoSave");
			this.saveEverything(false, false, false);
			profiler.pop();
		}
		if (this.paused) {
			this.tickPaused();
		} else {
			if (wasPaused) {
				this.forceGameTimeSynchronization();
			}
			super.tickServer(haveTime);
			if (serverModsActive) {
				dispatchServerModTick(this.getTickCount(), this.serverMetaJson());
			}
			this.tickLan();
			this.savePlayersInTurn();
			if (this.viewDistance != this.getPlayerList().getViewDistance()) {
				this.getPlayerList().setViewDistance(this.viewDistance);
			}
			if (this.simulationDistance != this.previousSimulationDistance) {
				this.getPlayerList().setSimulationDistance(this.simulationDistance);
				this.previousSimulationDistance = this.simulationDistance;
			}
		}
	}

	static boolean shouldPause(final boolean requested, final boolean published) {
		return requested && !published;
	}

	private static int playerSaveSeconds = 10;
	private int playerSaveTicks;
	private int playerSaveNext;

	private void savePlayersInTurn() {
		if (playerSaveSeconds <= 0) {
			return;
		}
		java.util.List<net.minecraft.server.level.ServerPlayer> players = this.getPlayerList().getPlayers();
		if (players.isEmpty()) {
			this.playerSaveTicks = 0;
			return;
		}
		if (++this.playerSaveTicks < Math.max(20, playerSaveSeconds * 20 / players.size())) {
			return;
		}
		this.playerSaveTicks = 0;
		if (this.playerSaveNext >= players.size()) {
			this.playerSaveNext = 0;
		}
		this.playerDataStorage.save(players.get(this.playerSaveNext++));
	}

	private static final int LAN_REPORT_TICKS = 200;
	private int lanReportTick;
	private long lanReportNanos;
	private double[] lanReportCounters = new double[7];
	private int lanReportPackets;
	private int lanReportHolds;
	private int lanReportChunks;
	private int lanReportAcks;
	private int lanReportAckMillis;
	private int lanReportWaits;
	private long lanReportWaitNanos;
	private int waitReportTick;
	private int waitReportWaits;
	private long waitReportNanos;
	private int waitReportSkips;
	private int lanReportSkips;
	private int lanReportSlices;
	private int lanReportTurnsDone;
	private int lanReportTurnsCut;
	private static int chunkWaitReportFlag = -1;

	private static boolean chunkWaitReport() {
		if (chunkWaitReportFlag < 0) {
			chunkWaitReportFlag = WebWorkerTransport.queryInt("chunkwaits", 0) != 0 ? 1 : 0;
		}
		return chunkWaitReportFlag == 1;
	}

	private void tickLan() {
		int guests = 0;
		java.util.List<net.minecraft.server.level.ServerPlayer> players = this.getPlayerList().getPlayers();
		for (int i = 0; i < players.size(); i++) {
			if (!this.isSingleplayerOwner(players.get(i).nameAndId())) {
				guests++;
			}
		}
		net.minecraft.server.Web263Lan.remoteGuests = guests;
		if (chunkWaitReport() && ++this.waitReportTick >= LAN_REPORT_TICKS) {
			this.waitReportTick = 0;
			System.out.println("[26.3-wait] chunkWaits=" + (net.minecraft.server.Web263Lan.chunkWaits - this.waitReportWaits)
				+ " ms=" + (net.minecraft.server.Web263Lan.chunkWaitNanos - this.waitReportNanos) / 1000000L
				+ " notWaited=" + (net.minecraft.server.Web263Lan.chunkSkips - this.waitReportSkips) + " in " + LAN_REPORT_TICKS + " ticks");
			this.waitReportSkips = net.minecraft.server.Web263Lan.chunkSkips;
			this.waitReportWaits = net.minecraft.server.Web263Lan.chunkWaits;
			this.waitReportNanos = net.minecraft.server.Web263Lan.chunkWaitNanos;
		}
		JsWispHost host = lanHost;
		if (host == null || guests == 0 && this.lanReportNanos == 0L) {
			return;
		}
		if (++this.lanReportTick < LAN_REPORT_TICKS && this.lanReportNanos != 0L) {
			return;
		}
		this.lanReportTick = 0;
		long now = System.nanoTime();
		double[] counters = new double[7];
		String[] parts = WebRelayRpc.lanCounters().split(",");
		for (int i = 0; i < counters.length && i < parts.length; i++) {
			try {
				counters[i] = Double.parseDouble(parts[i]);
			} catch (NumberFormatException e) {
				counters[i] = 0.0;
			}
		}
		int packets = host.session().packetsOut();
		if (this.lanReportNanos != 0L) {
			double seconds = Math.max(0.001, (now - this.lanReportNanos) / 1.0E9);
			double[] last = this.lanReportCounters;
			int acks = net.minecraft.server.Web263Lan.acks - this.lanReportAcks;
			StringBuilder line = new StringBuilder("[26.3-lan] guests=").append(guests)
				.append(" wire=").append(oneDecimal((counters[0] - last[0]) / 1024.0 / seconds)).append("KB/s")
				.append(" raw=").append(oneDecimal((counters[1] - last[1]) / 1024.0 / seconds)).append("KB/s")
				.append(" frames=").append(oneDecimal((counters[2] - last[2]) / seconds)).append("/s")
				.append(" packets=").append(oneDecimal((packets - this.lanReportPackets) / seconds)).append("/s")
				.append(" deflated=").append((int)(counters[3] - last[3]))
				.append(" (").append((int)((counters[4] - last[4]) / 1024.0)).append("->").append((int)((counters[5] - last[5]) / 1024.0)).append("KB)")
				.append(" socketBuffered=").append((int)(counters[6] / 1024.0)).append("KB")
				.append(" chunks=").append(oneDecimal((net.minecraft.server.Web263Lan.chunksSent - this.lanReportChunks) / seconds)).append("/s")
				.append(" ackMs=").append(acks > 0 ? (net.minecraft.server.Web263Lan.ackMillis - this.lanReportAckMillis) / acks : 0)
				.append(" holds=").append(net.minecraft.server.Web263Lan.holds - this.lanReportHolds)
				.append(" chunkWaits=").append(net.minecraft.server.Web263Lan.chunkWaits - this.lanReportWaits)
				.append("/").append((net.minecraft.server.Web263Lan.chunkWaitNanos - this.lanReportWaitNanos) / 1000000L).append("ms")
				.append(" notWaited=").append(net.minecraft.server.Web263Lan.chunkSkips - this.lanReportSkips)
				.append(" ticksFirst=").append(net.minecraft.server.Web263Lan.genSlicesSkipped - this.lanReportSlices)
				.append(" turns=").append(net.minecraft.server.Web263Lan.ticketTurnsDone - this.lanReportTurnsDone)
				.append("+").append(net.minecraft.server.Web263Lan.ticketTurnsCut - this.lanReportTurnsCut)
				.append("cut,").append(net.minecraft.server.Web263Lan.ticketsInExecution).append("now")
				.append(" batched=").append(host.session().batchedPeers()).append("/").append(host.session().peerCount());
			for (int i = 0; i < players.size(); i++) {
				net.minecraft.server.level.ServerPlayer player = players.get(i);
				if (!this.isSingleplayerOwner(player.nameAndId())) {
					line.append(" ").append(player.getGameProfile().name())
						.append(":ping=").append(player.connection.latency())
						.append(",window=").append(player.connection.chunkSender.web263InFlight()).append("/").append(player.connection.chunkSender.web263Window());
				}
			}
			System.out.println(line);
		}
		this.lanReportNanos = guests == 0 ? 0L : now;
		this.lanReportCounters = counters;
		this.lanReportPackets = packets;
		this.lanReportHolds = net.minecraft.server.Web263Lan.holds;
		this.lanReportChunks = net.minecraft.server.Web263Lan.chunksSent;
		this.lanReportAcks = net.minecraft.server.Web263Lan.acks;
		this.lanReportAckMillis = net.minecraft.server.Web263Lan.ackMillis;
		this.lanReportWaits = net.minecraft.server.Web263Lan.chunkWaits;
		this.lanReportWaitNanos = net.minecraft.server.Web263Lan.chunkWaitNanos;
		this.lanReportSkips = net.minecraft.server.Web263Lan.chunkSkips;
		this.lanReportSlices = net.minecraft.server.Web263Lan.genSlicesSkipped;
		this.lanReportTurnsDone = net.minecraft.server.Web263Lan.ticketTurnsDone;
		this.lanReportTurnsCut = net.minecraft.server.Web263Lan.ticketTurnsCut;
	}

	private static String oneDecimal(final double value) {
		long tenths = Math.round(value * 10.0);
		return (tenths / 10L) + "." + Math.abs(tenths % 10L);
	}

	private void tickPaused() {
		this.tickConnection();
		for (net.minecraft.server.level.ServerPlayer player : this.getPlayerList().getPlayers()) {
			player.awardStat(net.minecraft.stats.Stats.TOTAL_WORLD_TIME);
		}
	}

	@Override
	protected SampleLogger getTickTimeLogger() {
		return this.sampleLogger;
	}

	@Override
	public boolean isTickTimeLoggingEnabled() {
		return false;
	}

	@Override
	public SystemReport fillServerSystemReport(final SystemReport systemReport) {
		systemReport.setDetail("Type", "Worker integrated server");
		return systemReport;
	}

	@Override
	public LevelBasedPermissionSet getProfilePermissions(final net.minecraft.server.players.NameAndId nameAndId) {
		if (this.isSingleplayerOwner(nameAndId)) {
			boolean hostCheats = this.getWorldData().isAllowCommands()
				|| Boolean.TRUE.equals(this.commandsAllowedForOtherPlayers)
				|| this.getPlayerList().getOps().get(nameAndId) != null;
			return hostCheats ? LevelBasedPermissionSet.OWNER : LevelBasedPermissionSet.ALL;
		}
		net.minecraft.server.players.ServerOpListEntry opEntry = this.getPlayerList().getOps().get(nameAndId);
		if (opEntry != null) {
			return opEntry.permissions();
		}
		if (this.commandsAllowedForOtherPlayers != null) {
			return this.commandsAllowedForOtherPlayers ? LevelBasedPermissionSet.GAMEMASTER : LevelBasedPermissionSet.ALL;
		}
		return super.getProfilePermissions(nameAndId);
	}

	@Override
	public LevelBasedPermissionSet operatorUserPermissions() {
		return LevelBasedPermissionSet.GAMEMASTER;
	}

	@Override
	public PermissionSet getFunctionCompilationPermissions() {
		return LevelBasedPermissionSet.GAMEMASTER;
	}

	@Override
	public boolean shouldRconBroadcast() {
		return true;
	}

	@Override
	public boolean shouldInformAdmins() {
		return true;
	}

	@Override
	public boolean isDedicatedServer() {
		return false;
	}

	@Override
	public int getRateLimitPacketsPerSecond() {
		return 300;
	}

	@Override
	public int getCommandSpamThresholdSeconds() {
		return this.published ? 10 : 0;
	}

	@Override
	public int getChatSpamThresholdSeconds() {
		return this.published ? 10 : 0;
	}

	@Override
	public boolean useNativeTransport() {
		return false;
	}

	@Override
	public boolean isPublished() {
		return this.published;
	}

	@Override
	public boolean isPaused() {
		return this.paused;
	}

	@Override
	public boolean forceSynchronousWrites() {
		return false;
	}

	int lanMaxPlayers = 8;
	net.minecraft.network.protocol.status.ServerStatus.@org.jspecify.annotations.Nullable Favicon lanIcon;

	@Override
	public int getCompressionThreshold() {
		return lanCompress ? LAN_COMPRESSION_ANNOUNCED : -1;
	}

	@Override
	public net.minecraft.network.protocol.status.@org.jspecify.annotations.Nullable ServerStatus getStatus() {
		net.minecraft.network.protocol.status.ServerStatus status = super.getStatus();
		if (status == null || !this.published) {
			return status;
		}
		return new net.minecraft.network.protocol.status.ServerStatus(
			net.minecraft.network.chat.Component.literal(this.getWorldData().getLevelName()), status.players(), status.version(),
			this.lanIcon != null ? java.util.Optional.of(this.lanIcon) : status.favicon(), status.enforcesSecureChat());
	}

	@Override
	public int getMaxPlayers() {
		return this.lanMaxPlayers;
	}

	@Override
	public boolean isSingleplayerOwner(final NameAndId nameAndId) {
		GameProfile host = this.getSingleplayerProfile();
		return host != null && (host.id().equals(nameAndId.id()) || nameAndId.name().equalsIgnoreCase(host.name()));
	}

	// ---- Server-Side Fabric/Common Mods in Integrated Server Worker ----
	private static WebLifecycleMsg.ServerModsSpec pendingServerMods;
	private static java.util.Map<String, byte[]> pendingHostModBlobs = java.util.Collections.emptyMap();
	private static final java.util.List<String> loadedServerModKeys = new java.util.ArrayList<>();
	private static final java.util.Set<String> registeredServerCmds = new java.util.HashSet<>();
	private static final java.util.Map<java.util.UUID, double[]> serverCmdRateTokens = new java.util.HashMap<>();
	private static final double SERVER_MOD_CMD_RATE_PER_SEC = 8.0;
	private static final double SERVER_MOD_CMD_BURST = 16.0;
	private static final int SERVER_MOD_CMD_MAX_ARGS = 512;
	private static boolean serverModsActive;
	private static boolean serverModsStartedOnServer;
	private static String loadedServerModsFingerprint = "";
	private static boolean serverHostHooksInstalled;

	private static String computeServerModsFingerprint(final WebLifecycleMsg.ServerModsSpec spec) {
		if (spec == null || spec.mods.isEmpty()) {
			return "";
		}
		StringBuilder sb = new StringBuilder(spec.mods.size() * 48);
		for (WebLifecycleMsg.ServerModBlob mod : spec.mods) {
			if (mod == null || mod.bytes == null || mod.bytes.length == 0) {
				continue;
			}
			sb.append(mod.filename).append(':').append(mod.bytes.length).append(':')
				.append(java.util.Arrays.hashCode(mod.bytes)).append('\n');
		}
		return sb.toString();
	}

	private static void applyServerMods(final WebLifecycleMsg.ServerModsSpec spec) {
		if (spec == null || spec.mods.isEmpty()) {
			pendingServerMods = null;
			unloadServerMods();
			return;
		}
		pendingServerMods = spec;
		WebWorkerServer srv = current;
		if (srv != null) {
			activatePendingServerMods(srv);
		}
	}

	private static void preparePendingServerMods() {
		WebLifecycleMsg.ServerModsSpec spec = pendingServerMods;
		if (spec == null) {
			return;
		}
		pendingServerMods = null;
		String nextFingerprint = computeServerModsFingerprint(spec);
		if (nextFingerprint.isEmpty()) {
			unloadServerMods();
			return;
		}
		if (serverModsActive && nextFingerprint.equals(loadedServerModsFingerprint)) {
			// Preserve running server-side mod runtime state (e.g. clicking "Start LAN" on an already-open world).
			return;
		}
		unloadServerMods();
		if (!ensureServerModRuntimeJs(spec.translatorSource, spec.bridgeSource)) {
			System.out.println("[26.3-server] server-side mod runtime unavailable in worker; skipping " + spec.mods.size() + " mod(s)");
			return;
		}
		ensureServerHostCallbacks();
		if (!installServerBridgeJs()) {
			System.out.println("[26.3-server] failed to initialize server-side mod bridge");
			return;
		}
		int loaded = 0;
		for (WebLifecycleMsg.ServerModBlob mod : spec.mods) {
			if (mod.bytes == null || mod.bytes.length == 0) {
				continue;
			}
			boolean ok = loadServerModJarJs(mod.filename, org.teavm.jso.typedarrays.Int8Array.copyFromJavaArray(mod.bytes));
			if (ok) {
				loadedServerModKeys.add(mod.filename);
				if (!mod.modId.isEmpty()) {
					loadedServerModKeys.add(mod.modId);
				}
				loaded++;
			}
		}
		if (loaded > 0) {
			serverModsActive = true;
			serverModsStartedOnServer = false;
			loadedServerModsFingerprint = nextFingerprint;
			System.out.println("[26.3-server] loaded " + loaded + " server-side mod(s) in worker");
		}
	}

	private static void activatePendingServerMods(final WebWorkerServer server) {
		if (pendingServerMods != null) {
			preparePendingServerMods();
		}
		if (!serverModsActive) {
			return;
		}
		if (serverModsStartedOnServer) {
			bindServerModCommands(server);
			return;
		}
		serverModsStartedOnServer = true;
		bindServerModCommands(server);
		dispatchServerModStartJs(server.serverMetaJson());
		// Re-bind in case any mod registered commands during SERVER_STARTING/SERVER_STARTED hooks.
		bindServerModCommands(server);
		for (net.minecraft.server.level.ServerPlayer p : server.getPlayerList().getPlayers()) {
			server.getPlayerList().sendPlayerPermissionLevel(p);
			onServerModPlayerJoin(p);
		}
	}

	private static void unloadServerMods() {
		serverCmdRateTokens.clear();
		loadedServerModsFingerprint = "";
		serverModsStartedOnServer = false;
		if (!serverModsActive && loadedServerModKeys.isEmpty()) {
			return;
		}
		serverModsActive = false;
		registeredServerCmds.clear();
		try {
			dispatchServerModStopJs();
		} catch (Throwable ignored) {
		}
		if (!loadedServerModKeys.isEmpty()) {
			String joined = String.join("\n", loadedServerModKeys);
			loadedServerModKeys.clear();
			try {
				unloadServerModsJs(joined);
			} catch (Throwable ignored) {
			}
		}
	}

	// ---- TerraBlender / Mod Worldgen Biome Injection ----
	private static final int MAX_TB_REGIONS = 64;
	private static final int MAX_TB_PALETTE = 4096;
	private static final int MAX_TB_POINTS_PER_REGION = 16384;
	private static final int TB_POINT_STRIDE = 14;
	private static final String TB_DEFERRED_PLACEHOLDER = "terrablender:deferred_placeholder";

	private static final class SixAxisKey {
		final long t0, t1, h0, h1, c0, c1, e0, e1, d0, d1, w0, w1;
		final int hash;

		SixAxisKey(final net.minecraft.world.level.biome.Climate.ParameterPoint pt) {
			this.t0 = pt.temperature().min();
			this.t1 = pt.temperature().max();
			this.h0 = pt.humidity().min();
			this.h1 = pt.humidity().max();
			this.c0 = pt.continentalness().min();
			this.c1 = pt.continentalness().max();
			this.e0 = pt.erosion().min();
			this.e1 = pt.erosion().max();
			this.d0 = pt.depth().min();
			this.d1 = pt.depth().max();
			this.w0 = pt.weirdness().min();
			this.w1 = pt.weirdness().max();
			long h = 0x9E3779B97F4A7C15L;
			h = mix64(h ^ t0);
			h = mix64(h ^ t1);
			h = mix64(h ^ h0);
			h = mix64(h ^ h1);
			h = mix64(h ^ c0);
			h = mix64(h ^ c1);
			h = mix64(h ^ e0);
			h = mix64(h ^ e1);
			h = mix64(h ^ d0);
			h = mix64(h ^ d1);
			h = mix64(h ^ w0);
			h = mix64(h ^ w1);
			this.hash = (int)(h ^ (h >>> 32));
		}

		@Override
		public int hashCode() {
			return this.hash;
		}

		@Override
		public boolean equals(final Object o) {
			if (this == o) {
				return true;
			}
			if (!(o instanceof SixAxisKey k)) {
				return false;
			}
			return t0 == k.t0 && t1 == k.t1 && h0 == k.h0 && h1 == k.h1
				&& c0 == k.c0 && c1 == k.c1 && e0 == k.e0 && e1 == k.e1
				&& d0 == k.d0 && d1 == k.d1 && w0 == k.w0 && w1 == k.w1;
		}
	}

	private static final class ParsedTerraBlenderRegion {
		final String name;
		final int weight;
		final java.util.List<com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>> pointEntries = new java.util.ArrayList<>();
		final java.util.Map<SixAxisKey, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> pointMap = new java.util.HashMap<>();
		final java.util.Map<String, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> replacements = new java.util.HashMap<>();
		net.minecraft.world.level.biome.Climate.ParameterList<com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>> lookupTree;
		boolean fullGrid;

		ParsedTerraBlenderRegion(final String name, final int weight) {
			this.name = name;
			this.weight = weight;
		}
	}

	private static final class ParsedTerraBlenderPayload {
		int vanillaWeight = 10;
		final java.util.List<ParsedTerraBlenderRegion> regions = new java.util.ArrayList<>();
	}

	private static long mix64(long z) {
		z = (z ^ (z >>> 30)) * 0xBF58476D1CE4E5B9L;
		z = (z ^ (z >>> 27)) * 0x94D049BB133111EBL;
		return z ^ (z >>> 31);
	}

	private static long mixClimatePointHash(final long worldSeed, final net.minecraft.world.level.biome.Climate.ParameterPoint pt) {
		long h = mix64(worldSeed ^ 0x517CC1B727220A95L);
		h = mix64(h ^ pt.temperature().min() ^ (pt.temperature().max() << 17));
		h = mix64(h ^ pt.humidity().min() ^ (pt.humidity().max() << 17));
		h = mix64(h ^ pt.continentalness().min() ^ (pt.continentalness().max() << 17));
		h = mix64(h ^ pt.erosion().min() ^ (pt.erosion().max() << 17));
		h = mix64(h ^ pt.depth().min() ^ (pt.depth().max() << 17));
		h = mix64(h ^ pt.weirdness().min() ^ (pt.weirdness().max() << 17));
		return h;
	}

	private static net.minecraft.world.level.biome.Climate.TargetPoint midpointOf(
			final net.minecraft.world.level.biome.Climate.ParameterPoint pt) {
		return new net.minecraft.world.level.biome.Climate.TargetPoint(
			pt.temperature().min() + ((pt.temperature().max() - pt.temperature().min()) >> 1),
			pt.humidity().min() + ((pt.humidity().max() - pt.humidity().min()) >> 1),
			pt.continentalness().min() + ((pt.continentalness().max() - pt.continentalness().min()) >> 1),
			pt.erosion().min() + ((pt.erosion().max() - pt.erosion().min()) >> 1),
			pt.depth().min() + ((pt.depth().max() - pt.depth().min()) >> 1),
			pt.weirdness().min() + ((pt.weirdness().max() - pt.weirdness().min()) >> 1)
		);
	}

	private static boolean containsTarget(
			final net.minecraft.world.level.biome.Climate.ParameterPoint pt,
			final net.minecraft.world.level.biome.Climate.TargetPoint target) {
		return pt.temperature().distance(target.temperature()) == 0L
			&& pt.humidity().distance(target.humidity()) == 0L
			&& pt.continentalness().distance(target.continentalness()) == 0L
			&& pt.erosion().distance(target.erosion()) == 0L
			&& pt.depth().distance(target.depth()) == 0L
			&& pt.weirdness().distance(target.weirdness()) == 0L;
	}

	private static String holderIdOf(final net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome> holder) {
		if (holder == null) {
			return "";
		}
		Optional<ResourceKey<net.minecraft.world.level.biome.Biome>> key = holder.unwrapKey();
		return key.isPresent() ? key.get().identifier().toString() : "";
	}

	private static net.minecraft.world.level.biome.Climate.Parameter makeParam(final long a, final long b) {
		return a <= b
			? new net.minecraft.world.level.biome.Climate.Parameter(a, b)
			: new net.minecraft.world.level.biome.Climate.Parameter(b, a);
	}

	private static ParsedTerraBlenderPayload parseTerraBlenderPayload(
			final String regionsJson,
			final java.util.Map<String, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> biomesById) {
		if (regionsJson == null || regionsJson.isEmpty() || biomesById == null || biomesById.isEmpty()) {
			return null;
		}
		com.google.gson.JsonElement rootEl;
		try {
			rootEl = com.google.gson.JsonParser.parseString(regionsJson);
		} catch (Throwable e) {
			System.out.println("[26.3-server] failed to parse TerraBlender regions JSON: " + e);
			return null;
		}
		if (rootEl == null || !rootEl.isJsonObject()) {
			return null;
		}
		com.google.gson.JsonObject root = rootEl.getAsJsonObject();
		ParsedTerraBlenderPayload payload = new ParsedTerraBlenderPayload();
		if (root.has("vanillaWeight") && root.get("vanillaWeight").isJsonPrimitive()) {
			try {
				payload.vanillaWeight = Math.max(1, Math.min(1000, root.get("vanillaWeight").getAsInt()));
			} catch (Throwable ignored) {
			}
		}

		@SuppressWarnings("unchecked")
		net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>[] paletteHolders =
			(net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>[]) new net.minecraft.core.Holder<?>[0];
		if (root.has("palette") && root.get("palette").isJsonArray()) {
			com.google.gson.JsonArray palArr = root.getAsJsonArray("palette");
			int palLen = Math.min(palArr.size(), MAX_TB_PALETTE);
			@SuppressWarnings("unchecked")
			net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>[] tmp =
				(net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>[]) new net.minecraft.core.Holder<?>[palLen];
			for (int i = 0; i < palLen; i++) {
				com.google.gson.JsonElement el = palArr.get(i);
				if (el != null && el.isJsonPrimitive()) {
					String id = el.getAsString();
					if (id != null && !id.isEmpty() && !TB_DEFERRED_PLACEHOLDER.equals(id)) {
						tmp[i] = biomesById.get(id);
					}
				}
			}
			paletteHolders = tmp;
		}

		if (!root.has("regions") || !root.get("regions").isJsonArray()) {
			return null;
		}
		com.google.gson.JsonArray regArr = root.getAsJsonArray("regions");
		int regCount = Math.min(regArr.size(), MAX_TB_REGIONS);
		for (int i = 0; i < regCount; i++) {
			com.google.gson.JsonElement rEl = regArr.get(i);
			if (rEl == null || !rEl.isJsonObject()) {
				continue;
			}
			com.google.gson.JsonObject rObj = rEl.getAsJsonObject();
			String name = rObj.has("name") && rObj.get("name").isJsonPrimitive()
				? rObj.get("name").getAsString() : ("region_" + i);
			int weight = 10;
			if (rObj.has("weight") && rObj.get("weight").isJsonPrimitive()) {
				try {
					weight = Math.max(0, Math.min(1000, rObj.get("weight").getAsInt()));
				} catch (Throwable ignored) {
				}
			}
			if (weight <= 0) {
				continue;
			}
			ParsedTerraBlenderRegion reg = new ParsedTerraBlenderRegion(name, weight);

			if (rObj.has("replacements") && rObj.get("replacements").isJsonObject()) {
				com.google.gson.JsonObject repObj = rObj.getAsJsonObject("replacements");
				for (java.util.Map.Entry<String, com.google.gson.JsonElement> e : repObj.entrySet()) {
					String fromId = e.getKey();
					com.google.gson.JsonElement v = e.getValue();
					if (fromId == null || fromId.isEmpty() || v == null || !v.isJsonPrimitive()) {
						continue;
					}
					String toId = v.getAsString();
					if (toId == null || toId.isEmpty() || TB_DEFERRED_PLACEHOLDER.equals(toId)) {
						continue;
					}
					net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome> target = biomesById.get(toId);
					if (target != null) {
						reg.replacements.put(fromId, target);
					}
				}
			}

			if (rObj.has("points") && rObj.get("points").isJsonArray()) {
				com.google.gson.JsonArray pts = rObj.getAsJsonArray("points");
				int count = Math.min(pts.size() / TB_POINT_STRIDE, MAX_TB_POINTS_PER_REGION);
				for (int p = 0; p < count; p++) {
					int base = p * TB_POINT_STRIDE;
					int palIdx;
					try {
						palIdx = pts.get(base + 13).getAsInt();
					} catch (Throwable ignored) {
						continue;
					}
					if (palIdx < 0 || palIdx >= paletteHolders.length) {
						continue;
					}
					net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome> holder = paletteHolders[palIdx];
					if (holder == null) {
						continue;
					}
					long t0, t1, h0, h1, c0, c1, e0, e1, d0, d1, w0, w1, off;
					try {
						t0 = pts.get(base).getAsLong();
						t1 = pts.get(base + 1).getAsLong();
						h0 = pts.get(base + 2).getAsLong();
						h1 = pts.get(base + 3).getAsLong();
						c0 = pts.get(base + 4).getAsLong();
						c1 = pts.get(base + 5).getAsLong();
						e0 = pts.get(base + 6).getAsLong();
						e1 = pts.get(base + 7).getAsLong();
						d0 = pts.get(base + 8).getAsLong();
						d1 = pts.get(base + 9).getAsLong();
						w0 = pts.get(base + 10).getAsLong();
						w1 = pts.get(base + 11).getAsLong();
						off = pts.get(base + 12).getAsLong();
					} catch (Throwable ignored) {
						continue;
					}
					net.minecraft.world.level.biome.Climate.ParameterPoint pt =
						new net.minecraft.world.level.biome.Climate.ParameterPoint(
							makeParam(t0, t1), makeParam(h0, h1), makeParam(c0, c1),
							makeParam(e0, e1), makeParam(d0, d1), makeParam(w0, w1), off);
					reg.pointEntries.add(com.mojang.datafixers.util.Pair.of(pt, holder));
					reg.pointMap.put(new SixAxisKey(pt), holder);
				}
			}

			if (!reg.pointEntries.isEmpty() || !reg.replacements.isEmpty()) {
				payload.regions.add(reg);
			}
		}
		return payload.regions.isEmpty() ? null : payload;
	}

	private static net.minecraft.world.level.biome.Climate.ParameterList<net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>
			mergeNetherTerraBlenderBiomes(
				final net.minecraft.world.level.biome.Climate.ParameterList<net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> baseList,
				final ParsedTerraBlenderPayload payload,
				final long worldSeed) {
		List<com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>> baseEntries =
			baseList.values();
		List<com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>> out =
			new java.util.ArrayList<>(baseEntries.size() + 16);
		java.util.List<long[]> placedCoords = new java.util.ArrayList<>(baseEntries.size() + 16);
		java.util.Set<String> presentIds = new java.util.HashSet<>();
		for (com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> pair : baseEntries) {
			out.add(pair);
			String id = holderIdOf(pair.getSecond());
			if (!id.isEmpty()) {
				presentIds.add(id);
			}
			net.minecraft.world.level.biome.Climate.ParameterPoint pt = pair.getFirst();
			placedCoords.add(new long[] {
				pt.temperature().min() + ((pt.temperature().max() - pt.temperature().min()) >> 1),
				pt.humidity().min() + ((pt.humidity().max() - pt.humidity().min()) >> 1)
			});
		}

		// Collect unique non-vanilla Nether biomes from all regions with their highest weight and requested (t, h)
		java.util.Map<String, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> modHolders = new java.util.LinkedHashMap<>();
		java.util.Map<String, long[]> modReqCoords = new java.util.HashMap<>();
		java.util.Map<String, Integer> modBestWeight = new java.util.HashMap<>();
		for (ParsedTerraBlenderRegion r : payload.regions) {
			for (com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> entry : r.pointEntries) {
				String id = holderIdOf(entry.getSecond());
				if (id.isEmpty() || id.startsWith("minecraft:") || presentIds.contains(id)) {
					continue;
				}
				Integer prevW = modBestWeight.get(id);
				if (prevW == null || r.weight > prevW) {
					modHolders.put(id, entry.getSecond());
					modBestWeight.put(id, r.weight);
					net.minecraft.world.level.biome.Climate.ParameterPoint pt = entry.getFirst();
					modReqCoords.put(id, new long[] {
						pt.temperature().min() + ((pt.temperature().max() - pt.temperature().min()) >> 1),
						pt.humidity().min() + ((pt.humidity().max() - pt.humidity().min()) >> 1)
					});
				}
			}
			for (net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome> target : r.replacements.values()) {
				String id = holderIdOf(target);
				if (id.isEmpty() || id.startsWith("minecraft:") || presentIds.contains(id)) {
					continue;
				}
				if (!modHolders.containsKey(id)) {
					modHolders.put(id, target);
					modBestWeight.put(id, r.weight);
					modReqCoords.put(id, new long[] { 0L, 0L });
				}
			}
		}

		if (modHolders.isEmpty()) {
			return null;
		}

		final long[][] candidateSlots = new long[][] {
			{ -3500L, -3500L }, {  3500L,  3500L }, { -3500L,  3500L }, {  3500L, -3500L },
			{ -2500L, -1800L }, {  2500L,  1800L }, { -2500L,  1800L }, {  2500L, -1800L },
			{ -4500L, -2200L }, {  4500L,  2200L }, { -2200L,  4500L }, {  2200L, -4500L },
			{ -4500L,  2200L }, {  4500L, -2200L }, { -2200L, -4500L }, {  2200L,  4500L }
		};
		net.minecraft.world.level.biome.Climate.Parameter zero = net.minecraft.world.level.biome.Climate.Parameter.point(0.0F);
		int injected = 0;
		for (java.util.Map.Entry<String, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> e : modHolders.entrySet()) {
			String id = e.getKey();
			long[] req = modReqCoords.get(id);
			int weight = modBestWeight.getOrDefault(id, 10);
			long bestT = req[0];
			long bestH = req[1];
			long minDistSqAtReq = minSqDist2D(bestT, bestH, placedCoords);
			if (minDistSqAtReq < 2200L * 2200L) {
				long bestScore = Long.MIN_VALUE;
				int start = (int) Long.remainderUnsigned(mix64(worldSeed ^ id.hashCode()), candidateSlots.length);
				for (int s = 0; s < candidateSlots.length; s++) {
					long[] cand = candidateSlots[(start + s) % candidateSlots.length];
					long dPlaced = minSqDist2D(cand[0], cand[1], placedCoords);
					long dReq = (cand[0] - req[0]) * (cand[0] - req[0]) + (cand[1] - req[1]) * (cand[1] - req[1]);
					// Prefer unoccupied spots well separated from existing points, secondarily close to requested (t, h)
					long score = Math.min(dPlaced, 3200L * 3200L) * 4L - dReq;
					if (score > bestScore) {
						bestScore = score;
						bestT = cand[0];
						bestH = cand[1];
					}
				}
			}
			long off = weight >= 8 ? 500L : (weight >= 4 ? 1200L : 2000L);
			net.minecraft.world.level.biome.Climate.ParameterPoint pt =
				new net.minecraft.world.level.biome.Climate.ParameterPoint(
					new net.minecraft.world.level.biome.Climate.Parameter(bestT, bestT),
					new net.minecraft.world.level.biome.Climate.Parameter(bestH, bestH),
					zero, zero, zero, zero, off);
			out.add(com.mojang.datafixers.util.Pair.of(pt, e.getValue()));
			placedCoords.add(new long[] { bestT, bestH });
			injected++;
		}
		if (injected == 0) {
			return null;
		}
		System.out.println("[26.3-server] TerraBlender injected " + injected + " Nether mod biome(s) from " + payload.regions.size() + " region(s)");
		return new net.minecraft.world.level.biome.Climate.ParameterList<>(out);
	}

	private static long minSqDist2D(final long t, final long h, final java.util.List<long[]> coords) {
		long min = Long.MAX_VALUE;
		for (long[] c : coords) {
			long dt = t - c[0];
			long dh = h - c[1];
			long d2 = dt * dt + dh * dh;
			if (d2 < min) {
				min = d2;
			}
		}
		return min;
	}

	private static boolean anyRegionCovers(
			final java.util.List<ParsedTerraBlenderRegion> regions,
			final net.minecraft.world.level.biome.Climate.TargetPoint target) {
		for (int i = 0; i < regions.size(); i++) {
			ParsedTerraBlenderRegion r = regions.get(i);
			if (r.lookupTree == null) {
				continue;
			}
			com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> hit =
				r.lookupTree.findValue(target);
			if (hit != null && containsTarget(hit.getFirst(), target)) {
				return true;
			}
		}
		return false;
	}

	static net.minecraft.world.level.biome.Climate.ParameterList<net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>
			mergeTerraBlenderParameterList(
				final net.minecraft.world.level.biome.Climate.ParameterList<net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> baseList,
				final String regionsJson,
				final long worldSeed,
				final java.util.Map<String, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> biomesById,
				final boolean isNether) {
		if (baseList == null) {
			return null;
		}
		ParsedTerraBlenderPayload payload = parseTerraBlenderPayload(regionsJson, biomesById);
		if (payload == null) {
			return null;
		}
		List<com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>> baseEntries =
			baseList.values();
		if (baseEntries.isEmpty()) {
			return null;
		}
		if (isNether || baseEntries.size() < 32) {
			return mergeNetherTerraBlenderBiomes(baseList, payload, worldSeed);
		}

		// Build per-region spatial RTree lookup indexes and identify full-grid regions (if any)
		java.util.List<ParsedTerraBlenderRegion> fullGridRegions = new java.util.ArrayList<>();
		int maxFullPoints = 0;
		for (ParsedTerraBlenderRegion r : payload.regions) {
			if (!r.pointEntries.isEmpty()) {
				List<com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint,
					com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>>> wrapped =
					new java.util.ArrayList<>(r.pointEntries.size());
				for (com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> e : r.pointEntries) {
					wrapped.add(com.mojang.datafixers.util.Pair.of(e.getFirst(), e));
				}
				r.lookupTree = new net.minecraft.world.level.biome.Climate.ParameterList<>(wrapped);
				r.fullGrid = r.pointEntries.size() >= 100;
				if (r.fullGrid) {
					fullGridRegions.add(r);
					if (r.pointEntries.size() > maxFullPoints) {
						maxFullPoints = r.pointEntries.size();
					}
				}
			}
		}

		java.util.Map<SixAxisKey, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> baseByKey =
			new java.util.HashMap<>(baseEntries.size() * 2);
		for (com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> pair : baseEntries) {
			baseByKey.putIfAbsent(new SixAxisKey(pair.getFirst()), pair.getSecond());
		}

		// Build the non-overlapping climate partition grid: union of all full-grid regions (preserving BoP's
		// COMMON/RARE weirdness splits even when Primary defers a cell that Secondary/Rare fills) + any
		// uncovered vanilla cells or weirdness slices, else vanilla's own base grid.
		List<net.minecraft.world.level.biome.Climate.ParameterPoint> grid = new java.util.ArrayList<>(
			!fullGridRegions.isEmpty() ? maxFullPoints + 512 : baseEntries.size());
		if (!fullGridRegions.isEmpty()) {
			java.util.Set<SixAxisKey> seen = new java.util.HashSet<>(maxFullPoints * 2);
			for (ParsedTerraBlenderRegion fg : fullGridRegions) {
				for (com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> e : fg.pointEntries) {
					if (seen.add(new SixAxisKey(e.getFirst()))) {
						grid.add(e.getFirst());
					}
				}
			}
			for (com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> pair : baseEntries) {
				net.minecraft.world.level.biome.Climate.ParameterPoint bPt = pair.getFirst();
				SixAxisKey bKey = new SixAxisKey(bPt);
				if (seen.contains(bKey)) {
					continue;
				}
				net.minecraft.world.level.biome.Climate.TargetPoint center = midpointOf(bPt);
				if (!anyRegionCovers(fullGridRegions, center)) {
					if (seen.add(bKey)) {
						grid.add(bPt);
					}
				} else if (bPt.weirdness().min() < 3500L && bPt.weirdness().max() > 3500L) {
					// Check if BoP's RARE_RARENESS_RANGE [0.35, max] half was deferred by all full-grid regions
					long rareW = 3500L + ((bPt.weirdness().max() - 3500L) >> 1);
					net.minecraft.world.level.biome.Climate.TargetPoint rareProbe = new net.minecraft.world.level.biome.Climate.TargetPoint(
						center.temperature(), center.humidity(), center.continentalness(),
						center.erosion(), center.depth(), rareW);
					if (!anyRegionCovers(fullGridRegions, rareProbe)) {
						net.minecraft.world.level.biome.Climate.ParameterPoint rareSlice =
							new net.minecraft.world.level.biome.Climate.ParameterPoint(
								bPt.temperature(), bPt.humidity(), bPt.continentalness(),
								bPt.erosion(), bPt.depth(), makeParam(3500L, bPt.weirdness().max()), bPt.offset());
						if (seen.add(new SixAxisKey(rareSlice))) {
							grid.add(rareSlice);
						}
					}
				}
			}
		} else {
			for (com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> pair : baseEntries) {
				grid.add(pair.getFirst());
			}
		}

		int maxCandidates = payload.regions.size() + 1;
		@SuppressWarnings("unchecked")
		net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>[] candHolders =
			(net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>[]) new net.minecraft.core.Holder<?>[maxCandidates];
		int[] candWeights = new int[maxCandidates];

		List<com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>>> merged =
			new java.util.ArrayList<>(grid.size() + 32);
		java.util.Set<String> presentBiomeIds = new java.util.HashSet<>();
		java.util.Set<String> injectedModBiomes = new java.util.HashSet<>();
		int replacedCount = 0;

		for (net.minecraft.world.level.biome.Climate.ParameterPoint pt : grid) {
			SixAxisKey key = new SixAxisKey(pt);
			net.minecraft.world.level.biome.Climate.TargetPoint center = midpointOf(pt);
			net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome> vanillaHolder = baseByKey.get(key);
			if (vanillaHolder == null) {
				vanillaHolder = baseList.findValue(center);
			}
			if (vanillaHolder == null) {
				continue;
			}
			String vanillaId = holderIdOf(vanillaHolder);

			int candCount = 1;
			candHolders[0] = vanillaHolder;
			candWeights[0] = payload.vanillaWeight;
			int totalWeight = payload.vanillaWeight;
			boolean anyDifferent = false;

			for (int rIdx = 0; rIdx < payload.regions.size(); rIdx++) {
				ParsedTerraBlenderRegion r = payload.regions.get(rIdx);
				net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome> regHolder = r.pointMap.get(key);
				if (regHolder == null && r.lookupTree != null) {
					com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> hit =
						r.lookupTree.findValue(center);
					if (hit != null && containsTarget(hit.getFirst(), center)) {
						regHolder = hit.getSecond();
					}
				}
				if (regHolder == null && !vanillaId.isEmpty() && !r.replacements.isEmpty()) {
					regHolder = r.replacements.get(vanillaId);
				}
				if (regHolder != null) {
					candHolders[candCount] = regHolder;
					candWeights[candCount] = r.weight;
					candCount++;
					totalWeight += r.weight;
					if (!regHolder.equals(vanillaHolder)) {
						anyDifferent = true;
					}
				}
			}

			net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome> winner = vanillaHolder;
			if (anyDifferent && totalWeight > 0) {
				long h = mixClimatePointHash(worldSeed, pt);
				int pick = (int) Long.remainderUnsigned(h, totalWeight);
				for (int c = 0; c < candCount; c++) {
					if (pick < candWeights[c]) {
						winner = candHolders[c];
						break;
					}
					pick -= candWeights[c];
				}
				if (!winner.equals(vanillaHolder)) {
					replacedCount++;
				}
			}

			merged.add(com.mojang.datafixers.util.Pair.of(pt, winner));
			String winId = holderIdOf(winner);
			if (!winId.isEmpty()) {
				presentBiomeIds.add(winId);
				if (!winId.startsWith("minecraft:")) {
					injectedModBiomes.add(winId);
				}
			}
		}

		// Ensure sparse custom Region.addBiome(...) entries that did not overlap any grid midpoint are still reachable
		for (ParsedTerraBlenderRegion r : payload.regions) {
			if (r.fullGrid || r.pointEntries.isEmpty()) {
				continue;
			}
			for (com.mojang.datafixers.util.Pair<net.minecraft.world.level.biome.Climate.ParameterPoint, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> e : r.pointEntries) {
				String id = holderIdOf(e.getSecond());
				if (!id.isEmpty() && !id.startsWith("minecraft:") && presentBiomeIds.add(id)) {
					merged.add(e);
					injectedModBiomes.add(id);
					replacedCount++;
				}
			}
		}

		if (replacedCount == 0) {
			return null;
		}
		System.out.println("[26.3-server] TerraBlender injected " + injectedModBiomes.size()
			+ " mod biome(s) across " + replacedCount + "/" + merged.size()
			+ " overworld climate cells from " + payload.regions.size() + " region(s)");
		return new net.minecraft.world.level.biome.Climate.ParameterList<>(merged);
	}

	private static WorldDimensions applyModBiomeRegions(
			final WorldDimensions dimensions,
			final long worldSeed,
			final HolderLookup.Provider registries) {
		if (!serverModsActive || dimensions == null || registries == null) {
			return dimensions;
		}
		try {
			Optional<? extends HolderLookup.RegistryLookup<net.minecraft.world.level.biome.Biome>> biomeLookupOpt =
				registries.lookup(Registries.BIOME);
			Optional<? extends HolderLookup.RegistryLookup<net.minecraft.world.level.biome.MultiNoiseBiomeSourceParameterList>> paramLookupOpt =
				registries.lookup(Registries.MULTI_NOISE_BIOME_SOURCE_PARAMETER_LIST);
			if (biomeLookupOpt.isEmpty() || paramLookupOpt.isEmpty()) {
				return dimensions;
			}
			HolderLookup.RegistryLookup<net.minecraft.world.level.biome.Biome> biomeLookup = biomeLookupOpt.get();
			HolderLookup.RegistryLookup<net.minecraft.world.level.biome.MultiNoiseBiomeSourceParameterList> paramLookup = paramLookupOpt.get();

			java.util.Map<String, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> biomesById = new java.util.HashMap<>();
			StringBuilder knownCsv = new StringBuilder(4096);
			biomeLookup.listElements().forEach(ref -> {
				String id = ref.key().identifier().toString();
				biomesById.put(id, ref);
				if (knownCsv.length() > 0) {
					knownCsv.append('\n');
				}
				knownCsv.append(id);
			});
			if (biomesById.isEmpty()) {
				return dimensions;
			}
			String knownBiomesStr = knownCsv.toString();

			java.util.Map<ResourceKey<LevelStem>, LevelStem> updated = null;
			updated = maybePatchDimensionBiomes(dimensions, updated, LevelStem.OVERWORLD,
				net.minecraft.world.level.biome.MultiNoiseBiomeSourceParameterLists.OVERWORLD,
				"overworld", false, knownBiomesStr, biomesById, paramLookup, worldSeed);
			updated = maybePatchDimensionBiomes(dimensions, updated, LevelStem.NETHER,
				net.minecraft.world.level.biome.MultiNoiseBiomeSourceParameterLists.NETHER,
				"nether", true, knownBiomesStr, biomesById, paramLookup, worldSeed);
			return updated != null ? new WorldDimensions(updated) : dimensions;
		} catch (Throwable e) {
			System.out.println("[26.3-server] TerraBlender biome injection failed (falling back to vanilla): " + e);
			return dimensions;
		}
	}

	private static java.util.Map<ResourceKey<LevelStem>, LevelStem> maybePatchDimensionBiomes(
			final WorldDimensions original,
			java.util.Map<ResourceKey<LevelStem>, LevelStem> updated,
			final ResourceKey<LevelStem> dimKey,
			final ResourceKey<net.minecraft.world.level.biome.MultiNoiseBiomeSourceParameterList> presetKey,
			final String dimName,
			final boolean isNether,
			final String knownBiomesStr,
			final java.util.Map<String, net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> biomesById,
			final HolderLookup.RegistryLookup<net.minecraft.world.level.biome.MultiNoiseBiomeSourceParameterList> paramLookup,
			final long worldSeed) {
		Optional<LevelStem> stemOpt = original.get(dimKey);
		if (stemOpt.isEmpty()) {
			return updated;
		}
		LevelStem stem = stemOpt.get();
		if (!(stem.generator() instanceof net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator noiseGen)) {
			return updated;
		}
		if (!(noiseGen.getBiomeSource() instanceof net.minecraft.world.level.biome.MultiNoiseBiomeSource multiNoise)) {
			return updated;
		}
		if (!multiNoise.stable(presetKey)) {
			return updated;
		}
		String regionsJson = getTerraBlenderRegionsJsonJs(dimName, knownBiomesStr);
		if (regionsJson == null || regionsJson.isEmpty()) {
			return updated;
		}
		Optional<net.minecraft.core.Holder.Reference<net.minecraft.world.level.biome.MultiNoiseBiomeSourceParameterList>> presetHolder =
			paramLookup.get(presetKey);
		if (presetHolder.isEmpty()) {
			return updated;
		}
		net.minecraft.world.level.biome.Climate.ParameterList<net.minecraft.core.Holder<net.minecraft.world.level.biome.Biome>> mergedList =
			mergeTerraBlenderParameterList(presetHolder.get().value().parameters(), regionsJson, worldSeed, biomesById, isNether);
		if (mergedList == null) {
			return updated;
		}
		net.minecraft.world.level.biome.MultiNoiseBiomeSource moddedSource =
			net.minecraft.world.level.biome.MultiNoiseBiomeSource.createFromList(mergedList);
		net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator moddedGen =
			new net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator(moddedSource, noiseGen.generatorSettings());
		if (updated == null) {
			updated = new java.util.LinkedHashMap<>(original.dimensions());
		}
		updated.put(dimKey, new LevelStem(stem.type(), moddedGen));
		return updated;
	}

	@org.teavm.jso.JSBody(params = { "dimType", "knownBiomesCsv" }, script = ""
		+ "try {"
		+ "  var b = self.EaglerJvmBridge;"
		+ "  if (b && typeof b.getTerraBlenderRegionsJson === 'function') {"
		+ "    var out = b.getTerraBlenderRegionsJson(String(dimType || 'overworld'), String(knownBiomesCsv || ''));"
		+ "    return typeof out === 'string' ? out : '';"
		+ "  }"
		+ "} catch (e) { try { console.warn('[26.3-server] getTerraBlenderRegionsJson failed:', e); } catch (e2) {} }"
		+ "return '';")
	private static native String getTerraBlenderRegionsJsonJs(String dimType, String knownBiomesCsv);

	private static void bindServerModCommands(final WebWorkerServer server) {
		String raw = listRegisteredServerCommandsJs();
		if (raw == null || raw.isEmpty()) {
			return;
		}
		com.mojang.brigadier.CommandDispatcher<net.minecraft.commands.CommandSourceStack> dispatcher =
			server.getCommands().getDispatcher();
		for (String line : raw.split("\n")) {
			final String cmd = line.trim();
			if (cmd.isEmpty() || cmd.indexOf(' ') >= 0 || !registeredServerCmds.add(cmd)) {
				continue;
			}
			if (dispatcher.getRoot().getChild(cmd) != null) {
				continue;
			}
			dispatcher.register(
				net.minecraft.commands.Commands.literal(cmd)
					.executes(ctx -> invokeServerModCommand(cmd, "", ctx.getSource()))
					.then(net.minecraft.commands.Commands.argument("args",
							com.mojang.brigadier.arguments.StringArgumentType.greedyString())
						.executes(ctx -> invokeServerModCommand(cmd,
							com.mojang.brigadier.arguments.StringArgumentType.getString(ctx, "args"),
							ctx.getSource())))
			);
		}
	}

	private static boolean allowServerModCommand(final net.minecraft.server.level.ServerPlayer player) {
		WebWorkerServer srv = current;
		if (player == null || (srv != null && srv.isSingleplayerOwner(player.nameAndId()))) {
			return true;
		}
		if (serverCmdRateTokens.size() > 256) {
			serverCmdRateTokens.clear();
		}
		long nowMs = System.currentTimeMillis();
		double[] state = serverCmdRateTokens.get(player.getUUID());
		if (state == null) {
			state = new double[] { SERVER_MOD_CMD_BURST, nowMs };
			serverCmdRateTokens.put(player.getUUID(), state);
		} else if (nowMs > state[1]) {
			state[0] = Math.min(SERVER_MOD_CMD_BURST, state[0] + ((nowMs - state[1]) / 1000.0) * SERVER_MOD_CMD_RATE_PER_SEC);
			state[1] = nowMs;
		}
		if (state[0] < 1.0) {
			player.sendSystemMessage(Component.literal("Rate limited: please wait before running more mod commands."));
			return false;
		}
		state[0] -= 1.0;
		return true;
	}

	private static int invokeServerModCommand(final String cmd, final String args,
			final net.minecraft.commands.CommandSourceStack source) {
		net.minecraft.server.level.ServerPlayer player = source.getPlayer();
		if (!allowServerModCommand(player)) {
			return 0;
		}
		String safeArgs = args == null ? "" : (args.length() > SERVER_MOD_CMD_MAX_ARGS ? args.substring(0, SERVER_MOD_CMD_MAX_ARGS) : args);
		String full = safeArgs.isEmpty() ? cmd : (cmd + " " + safeArgs);
		String senderJson = player != null ? playerInfoJson(player)
			: "{\"name\":\"Server\",\"uuid\":\"\",\"isOp\":true,\"console\":true}";
		return dispatchServerModCommandJs(full, senderJson);
	}

	private static void onServerModPlayerJoin(final net.minecraft.server.level.ServerPlayer player) {
		if (serverModsActive && player != null) {
			try {
				dispatchServerModPlayerJoinJs(playerInfoJson(player));
			} catch (Throwable ignored) {
			}
		}
	}

	private static void onServerModPlayerLeave(final net.minecraft.server.level.ServerPlayer player) {
		if (player != null) {
			serverCmdRateTokens.remove(player.getUUID());
		}
		if (serverModsActive && player != null) {
			try {
				dispatchServerModPlayerLeaveJs(playerInfoJson(player));
			} catch (Throwable ignored) {
			}
		}
	}

	private String serverMetaJson() {
		StringBuilder sb = new StringBuilder(160);
		sb.append("{\"levelName\":\"").append(escapeJsonStr(this.getWorldData().getLevelName()))
			.append("\",\"published\":").append(this.published)
			.append(",\"tickCount\":").append(this.getTickCount())
			.append(",\"maxPlayers\":").append(this.getMaxPlayers())
			.append(",\"defaultGameMode\":\"").append(this.getDefaultGameType().getName())
			.append("\",\"allowCommands\":").append(this.getWorldData().isAllowCommands())
			.append(",\"playerCount\":").append(this.getPlayerList().getPlayerCount())
			.append('}');
		return sb.toString();
	}

	private static String playerInfoJson(final net.minecraft.server.level.ServerPlayer p) {
		String dim = p.level() != null ? p.level().dimension().identifier().toString() : "minecraft:overworld";
		boolean isOp = p.permissions().hasPermission(net.minecraft.server.permissions.Permissions.COMMANDS_GAMEMASTER);
		return "{\"name\":\"" + escapeJsonStr(p.getGameProfile().name())
			+ "\",\"uuid\":\"" + p.getUUID()
			+ "\",\"x\":" + p.getX() + ",\"y\":" + p.getY() + ",\"z\":" + p.getZ()
			+ ",\"dim\":\"" + escapeJsonStr(dim)
			+ "\",\"gamemode\":\"" + p.gameMode().getName()
			+ "\",\"isOp\":" + isOp + "}";
	}

	private static String escapeJsonStr(final String s) {
		if (s == null || s.isEmpty()) {
			return "";
		}
		StringBuilder sb = new StringBuilder(s.length() + 4);
		for (int i = 0; i < s.length(); i++) {
			char c = s.charAt(i);
			if (c == '\\' || c == '"') {
				sb.append('\\').append(c);
			} else if (c >= 0x20) {
				sb.append(c);
			}
		}
		return sb.toString();
	}

	private static void ensureServerHostCallbacks() {
		if (serverHostHooksInstalled) {
			return;
		}
		serverHostHooksInstalled = true;
		installServerHostJs(
			text -> {
				WebWorkerServer s = current;
				if (s != null && text != null) {
					s.getPlayerList().broadcastSystemMessage(Component.literal(text), false);
				}
			},
			(playerName, text) -> {
				WebWorkerServer s = current;
				if (s != null && playerName != null && text != null) {
					net.minecraft.server.level.ServerPlayer p = s.getPlayerList().getPlayerByName(playerName);
					if (p != null) {
						p.sendSystemMessage(Component.literal(text));
					}
				}
			},
			cmd -> {
				WebWorkerServer s = current;
				if (s != null && cmd != null && !cmd.isEmpty()) {
					s.getCommands().performPrefixedCommand(s.createCommandSourceStack(), cmd);
				}
			},
			() -> {
				WebWorkerServer s = current;
				if (s == null) {
					return "[]";
				}
				StringBuilder sb = new StringBuilder("[");
				java.util.List<net.minecraft.server.level.ServerPlayer> list = s.getPlayerList().getPlayers();
				for (int i = 0; i < list.size(); i++) {
					if (i > 0) {
						sb.append(',');
					}
					sb.append(playerInfoJson(list.get(i)));
				}
				return sb.append(']').toString();
			},
			() -> current == null ? "{}" : current.serverMetaJson(),
			(playerName, modeName) -> {
				WebWorkerServer s = current;
				if (s == null || playerName == null || modeName == null) {
					return;
				}
				net.minecraft.server.level.ServerPlayer p = s.getPlayerList().getPlayerByName(playerName);
				GameType mode = GameType.byName(modeName, null);
				if (p != null && mode != null) {
					p.setGameMode(mode);
				}
			}
		);
	}

	@org.teavm.jso.JSFunctor
	private interface StrConsumerFn extends org.teavm.jso.JSObject {
		void call(String a);
	}

	@org.teavm.jso.JSFunctor
	private interface BiStrConsumerFn extends org.teavm.jso.JSObject {
		void call(String a, String b);
	}

	@org.teavm.jso.JSFunctor
	private interface StrSupplierFn extends org.teavm.jso.JSObject {
		String get();
	}

	@org.teavm.jso.JSBody(params = { "broadcast", "sendTo", "runCmd", "getPlayers", "getMeta", "setMode" }, script = ""
		+ "self.__webcraftServerHost = {"
		+ "  broadcastChat: function(t) { try { broadcast(String(t == null ? '' : t)); } catch (e) {} },"
		+ "  sendPlayerMessage: function(n, t) { try { sendTo(String(n || ''), String(t == null ? '' : t)); } catch (e) {} },"
		+ "  runVanillaCommand: function(c) { try { runCmd(String(c || '')); } catch (e) {} },"
		+ "  getPlayersJson: function() { try { return String(getPlayers() || '[]'); } catch (e) { return '[]'; } },"
		+ "  getServerMetaJson: function() { try { return String(getMeta() || '{}'); } catch (e) { return '{}'; } },"
		+ "  setPlayerGameMode: function(n, m) { try { setMode(String(n || ''), String(m || '')); } catch (e) {} }"
		+ "};")
	private static native void installServerHostJs(StrConsumerFn broadcast, BiStrConsumerFn sendTo,
			StrConsumerFn runCmd, StrSupplierFn getPlayers, StrSupplierFn getMeta, BiStrConsumerFn setMode);

	@org.teavm.jso.JSBody(params = { "translatorSrc", "bridgeSrc" }, script = ""
		+ "try {"
		+ "  if (self.EaglerJvmTranslator && self.EaglerJvmBridge) { return true; }"
		+ "  if (translatorSrc && translatorSrc.length > 0 && !self.EaglerJvmTranslator) { (0, eval)(translatorSrc); }"
		+ "  if (bridgeSrc && bridgeSrc.length > 0 && !self.EaglerJvmBridge) { (0, eval)(bridgeSrc); }"
		+ "  if (self.EaglerJvmTranslator && self.EaglerJvmBridge) { return true; }"
		+ "  if (self.__minecraftBase && !self.__minecraftServerRuntimeSource && /^https?:/i.test(String(self.__minecraftBase))) {"
		+ "    var tUrl = new URL('minecraft-web-jvm-translator.js', self.__minecraftBase).href;"
		+ "    var bUrl = new URL('minecraft-web-jvm-bridge.js', self.__minecraftBase).href;"
		+ "    importScripts(tUrl, bUrl);"
		+ "  }"
		+ "  return !!(self.EaglerJvmTranslator && self.EaglerJvmBridge);"
		+ "} catch (e) { try { console.warn('[26.3-server] ensureServerModRuntimeJs failed:', e); } catch (e2) {} return false; }")
	private static native boolean ensureServerModRuntimeJs(String translatorSrc, String bridgeSrc);

	@org.teavm.jso.JSBody(script = ""
		+ "try {"
		+ "  if (!self.EaglerJvmTranslator || !self.EaglerJvmBridge) { return false; }"
		+ "  var host = self.__webcraftServerHost || null;"
		+ "  var rt = (typeof self.EaglerJvmTranslator.getServerRuntime === 'function')"
		+ "    ? self.EaglerJvmTranslator.getServerRuntime({ host: host })"
		+ "    : (typeof self.EaglerJvmTranslator.getSharedRuntime === 'function'"
		+ "      ? self.EaglerJvmTranslator.getSharedRuntime() : null);"
		+ "  if (typeof self.EaglerJvmBridge.setServerHost === 'function') {"
		+ "    self.EaglerJvmBridge.setServerHost(host, rt);"
		+ "  }"
		+ "  if (rt && !rt.__bridgeInstalled && typeof self.EaglerJvmBridge.install === 'function') {"
		+ "    self.EaglerJvmBridge.install(rt, { side: 'SERVER', host: host });"
		+ "  }"
		+ "  return !!rt;"
		+ "} catch (e) { return false; }")
	private static native boolean installServerBridgeJs();

	@org.teavm.jso.JSBody(params = { "filename", "bytes" }, script = ""
		+ "try {"
		+ "  if (!self.EaglerJvmTranslator) { return false; }"
		+ "  var u8 = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);"
		+ "  var opts = { side: 'server', host: self.__webcraftServerHost || null };"
		+ "  var res;"
		+ "  if (typeof self.EaglerJvmTranslator.loadServerJar === 'function') {"
		+ "    res = self.EaglerJvmTranslator.loadServerJar(filename, u8, opts);"
		+ "  } else if (typeof self.EaglerJvmTranslator.loadJar === 'function') {"
		+ "    res = self.EaglerJvmTranslator.loadJar(filename, u8, opts);"
		+ "  }"
		+ "  if (res && res.errors && res.errors.length) {"
		+ "    try { console.warn('[26.3-server] mod ' + filename + ' errors:', res.errors); } catch (e2) {}"
		+ "  }"
		+ "  return !!(res && res.ok !== false && !res.error);"
		+ "} catch (e) { try { console.warn('[26.3-server] loadServerModJarJs failed for ' + filename + ':', e); } catch (e2) {} return false; }")
	private static native boolean loadServerModJarJs(String filename, org.teavm.jso.typedarrays.Int8Array bytes);

	@org.teavm.jso.JSBody(script = ""
		+ "try {"
		+ "  var b = self.EaglerJvmBridge;"
		+ "  if (b && typeof b.getRegisteredServerCommands === 'function') {"
		+ "    var arr = b.getRegisteredServerCommands();"
		+ "    if (Array.isArray(arr) && arr.length) { return arr.join('\\n'); }"
		+ "  }"
		+ "} catch (e) {}"
		+ "return '';")
	private static native String listRegisteredServerCommandsJs();

	@org.teavm.jso.JSBody(params = { "metaJson" }, script = ""
		+ "try { var b = self.EaglerJvmBridge; if (b && typeof b.dispatchServerStart === 'function') { b.dispatchServerStart(JSON.parse(metaJson)); } } catch (e) {}")
	private static native void dispatchServerModStartJs(String metaJson);

	@org.teavm.jso.JSBody(params = { "tick", "metaJson" }, script = ""
		+ "try { var b = self.EaglerJvmBridge; if (b && typeof b.dispatchServerTick === 'function') { b.dispatchServerTick(tick | 0, JSON.parse(metaJson)); } } catch (e) {}")
	private static native void dispatchServerModTick(int tick, String metaJson);

	@org.teavm.jso.JSBody(params = { "rawCmd", "senderJson" }, script = ""
		+ "try {"
		+ "  var b = self.EaglerJvmBridge;"
		+ "  if (b && typeof b.dispatchServerCommand === 'function') {"
		+ "    var r = b.dispatchServerCommand(rawCmd, JSON.parse(senderJson));"
		+ "    return typeof r === 'number' ? (r | 0) : (r ? 1 : 0);"
		+ "  }"
		+ "} catch (e) {}"
		+ "return 0;")
	private static native int dispatchServerModCommandJs(String rawCmd, String senderJson);

	@org.teavm.jso.JSBody(params = { "infoJson" }, script = ""
		+ "try { var b = self.EaglerJvmBridge; if (b && typeof b.dispatchServerPlayerJoin === 'function') { b.dispatchServerPlayerJoin(JSON.parse(infoJson)); } } catch (e) {}")
	private static native void dispatchServerModPlayerJoinJs(String infoJson);

	@org.teavm.jso.JSBody(params = { "infoJson" }, script = ""
		+ "try { var b = self.EaglerJvmBridge; if (b && typeof b.dispatchServerPlayerLeave === 'function') { b.dispatchServerPlayerLeave(JSON.parse(infoJson)); } } catch (e) {}")
	private static native void dispatchServerModPlayerLeaveJs(String infoJson);

	@org.teavm.jso.JSBody(script = ""
		+ "try { var b = self.EaglerJvmBridge; if (b && typeof b.dispatchServerStop === 'function') { b.dispatchServerStop(); } } catch (e) {}")
	private static native void dispatchServerModStopJs();

	@org.teavm.jso.JSBody(params = { "keysCsv" }, script = ""
		+ "try {"
		+ "  var keys = keysCsv ? keysCsv.split('\\n') : [];"
		+ "  if (self.EaglerJvmTranslator && typeof self.EaglerJvmTranslator.unloadMods === 'function') {"
		+ "    self.EaglerJvmTranslator.unloadMods(keys);"
		+ "  } else if (self.EaglerJvmTranslator && typeof self.EaglerJvmTranslator.unloadMod === 'function') {"
		+ "    for (var i = 0; i < keys.length; i++) { self.EaglerJvmTranslator.unloadMod(keys[i]); }"
		+ "  }"
		+ "  if (self.EaglerJvmBridge && typeof self.EaglerJvmBridge.onModsUnloaded === 'function') {"
		+ "    self.EaglerJvmBridge.onModsUnloaded(keys);"
		+ "  }"
		+ "} catch (e) {}")
	private static native void unloadServerModsJs(String keysCsv);

	@Override
	public void reportChunkLoadFailure(final Throwable throwable, final RegionStorageInfo storageInfo, final ChunkPos pos) {
		org.slf4j.LoggerFactory.getLogger("26.3-server").error("failed to load chunk " + pos, throwable);
	}

	@Override
	public void reportChunkSaveFailure(final Throwable throwable, final RegionStorageInfo storageInfo, final ChunkPos pos) {
		org.slf4j.LoggerFactory.getLogger("26.3-server").error("failed to save chunk " + pos, throwable);
	}

	@Override
	public void sendLowDiskSpaceWarning() {
	}

	private static final class WorkerPlayerList extends PlayerList {
		WorkerPlayerList(
			final MinecraftServer server,
			final LayeredRegistryAccess<RegistryLayer> registries,
			final PlayerDataStorage playerDataStorage
		) {
			super(server, registries, playerDataStorage, server.notificationManager());
			this.setViewDistance(10);
		}

		@Override
		public Component canPlayerLogin(final SocketAddress address, final NameAndId nameAndId) {
			return this.getServer().isSingleplayerOwner(nameAndId) && this.getPlayerByName(nameAndId.name()) != null
				? Component.translatable("multiplayer.disconnect.name_taken")
				: super.canPlayerLogin(address, nameAndId);
		}

		@Override
		public void placeNewPlayer(final net.minecraft.network.Connection connection,
				final net.minecraft.server.level.ServerPlayer player,
				final net.minecraft.server.network.CommonListenerCookie cookie) {
			super.placeNewPlayer(connection, player, cookie);
			WebWorkerServer srv = (WebWorkerServer)this.getServer();
			boolean isOwner = srv.isSingleplayerOwner(player.nameAndId());
			if (!isOwner && srv.isPublished() && srv.lanForceGameMode && !srv.isHardcore()
					&& srv.gameTypeForOtherPlayers != null && player.gameMode() != srv.gameTypeForOtherPlayers) {
				player.setGameMode(srv.gameTypeForOtherPlayers);
			}
			this.sendPlayerPermissionLevel(player);
			onServerModPlayerJoin(player);
		}

		@Override
		public void remove(final net.minecraft.server.level.ServerPlayer player) {
			onServerModPlayerLeave(player);
			super.remove(player);
		}
	}
}
