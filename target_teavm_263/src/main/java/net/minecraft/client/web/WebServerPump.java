// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import java.io.IOException;
import java.util.function.Function;
import net.minecraft.core.SectionPos;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerChunkCache;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.util.Mth;
import net.minecraft.util.Util;
import net.minecraft.world.phys.AABB;

public final class WebServerPump implements MinecraftServer.ServerLoopHost {
	private static final long CATCHUP_BUDGET_NANOS = 30L * 1000000L;

	private static final long WORKER_CATCHUP_BUDGET_NANOS = 40L * 1000000L;

	private static long workerBudgetNanos = -1L;

	private static long workerBudgetNanos() {
		if (workerBudgetNanos < 0L) {
			int ms = WebWorkerTransport.pageServerDrainMs();
			if (ms < 0) {
				ms = workerCoresAtMostTwo() ? 25 : 40;
			}
			ms = Math.max(5, Math.min(45, ms));
			workerBudgetNanos = ms * 1000000L;
			System.out.println("[26.3-server] worker tick budget " + ms + " ms");
		}
		return workerBudgetNanos;
	}

	@org.teavm.jso.JSBody(script = "return (typeof navigator !== 'undefined' && navigator.hardwareConcurrency || 2) <= 2;")
	private static native boolean workerCoresAtMostTwo();

	private static final int MIN_CATCHUP_TICKS = 1;

	private static final int MAX_CATCHUP_TICKS = 20;

	private static final long MIN_DRAIN_NANOS = 2L * 1000000L;

	private static final WebServerPump INSTANCE = new WebServerPump();

	private static int cachedInWorker = -1;

	private static boolean isInWorker() {
		int v = cachedInWorker;
		if (v < 0) {
			v = WebWorkerTransport.inWorker() ? 1 : 0;
			cachedInWorker = v;
		}
		return v == 1;
	}

	private static MinecraftServer server;

	private static int churnMicros;
	private static int churnTicks;
	private static int churnWorstMicros;
	private static int churnWorstTicks;

	public static int[] churnCounters() {
		return new int[] {churnMicros, churnTicks, churnWorstMicros, churnWorstTicks};
	}

	private WebServerPump() {
	}

	public static void install() {
		MinecraftServer.loopHost = INSTANCE;
		net.minecraft.server.level.ChunkMap.web263SingleThreaded = true;
		if (net.minecraft.world.level.levelgen.structure.templatesystem.loader.TemplateSource.gzipInflater == null) {
			net.minecraft.world.level.levelgen.structure.templatesystem.loader.TemplateSource.gzipInflater = WebInflate::gzip;
		}
	}

	@Override
	public <S extends MinecraftServer> S spin(final Function<Thread, S> factory) {
		S newServer = factory.apply(Thread.currentThread());
		server = newServer;
		try {
			if (!newServer.startServerLoop()) {
				throw new IOException("initServer() failed");
			}
		} catch (IOException e) {
			server = null;
			newServer.exitServerLoop();
			throw new IllegalStateException("Failed to initialize server", e);
		}
		newServer.runServerFrame(false);
		return newServer;
	}

	private static boolean shuttingDown;

	@Override
	public void halted(final MinecraftServer haltedServer) {
		net.minecraft.server.Web263SpawnBiomes.clear();
		if (server == haltedServer) {
			server = null;
			holdStart = 0L;
			holdGaveUp = false;
		}
		if (shuttingDown) {
			return;
		}
		if (!haltedServer.isShutdown()) {
			shuttingDown = true;
			try {
				WebGenLane.stop();
				haltedServer.exitServerLoop();
			} finally {
				shuttingDown = false;
			}
		}
		net.minecraft.util.profiling.metrics.MetricsRegistry.INSTANCE.clear();
		net.minecraft.world.level.levelgen.feature.FeatureCountTracker.clearCounts();
		net.minecraft.world.level.block.RedstoneTorchBlock.web263ClearRecentToggles();
		net.minecraft.world.level.chunk.storage.SerializableChunkData.web263ClearBiomeLookupCache();
	}

	public static boolean drainIdle(final long budgetNanos) {
		MinecraftServer current = server;
		if (current == null || !current.isRunning()) {
			return false;
		}
		long now = Util.getNanos();
		long nextTick = current.getNextTickTime();
		if (now >= nextTick) {
			return true;
		}
		try {
			long deadline = Math.min(now + budgetNanos, nextTick);
			if (current.drainIdleTasks(deadline)) {
				return true;
			}
			if (org.teavm.classlib.impl.Trampoline.hasWork()) {
				org.teavm.classlib.impl.Trampoline.drainUntil(deadline);
				return org.teavm.classlib.impl.Trampoline.hasWork();
			}
			return false;
		} catch (Throwable e) {
			org.slf4j.LoggerFactory.getLogger("26.3-web").error("idle drain failed, halting integrated server", e);
			current.halt(false);
			return false;
		}
	}

	// Server tune "tickHold" (default on; ?tickhold=0 disables). A tick or an inbound packet that reads
	// a player's chunk before it is loaded waits inside that read, and while it waits nothing can arrive
	// from the worldgen workers, so the chunk's whole dependency pyramid is generated on this thread.
	// With the switch on the server does not start a tick, and leaves inbound packets queued, while a
	// chunk in the player's 3x3 neighborhood is missing; it keeps running chunk tasks and worker results
	// instead. The simulation reads the same chunks and runs the same ticks: the pause only moves to the
	// tick boundary, capped by MAX_HOLD_NANOS so it never deadlocks.
	public static boolean tickHold = true;
	public static int holds;
	public static long holdNanos;
	private static final long MAX_HOLD_NANOS = 10_000L * 1_000_000L;
	private static long holdStart;
	private static boolean holdGaveUp;

	public static boolean holdForPlayerChunks() {
		if (!tickHold) {
			return false;
		}
		MinecraftServer current = server;
		boolean waiting = false;
		if (current != null && current.isRunning() && net.minecraft.server.Web263Lan.remoteGuests == 0) {
			java.util.List<ServerPlayer> players = current.getPlayerList().getPlayers();
			int count = players.size();
			if (count == 1) {
				waiting = playerChunkMissing(players.get(0));
			}
		}
		if (!waiting) {
			if (holdStart != 0L) {
				holdNanos += System.nanoTime() - holdStart;
				holdStart = 0L;
			}
			holdGaveUp = false;
			return false;
		}
		if (holdGaveUp) {
			return false;
		}
		long now = System.nanoTime();
		if (holdStart == 0L) {
			holdStart = now;
			holds++;
		} else if (now - holdStart > MAX_HOLD_NANOS) {
			// Never wait here longer than this: the tick then runs and waits the old way.
			holdNanos += now - holdStart;
			holdStart = 0L;
			holdGaveUp = true;
			return false;
		}
		return true;
	}

	// The 3x3 chunk neighborhood around the player (expanded to cover its bounding box +/- 1 block).
	// A missing chunk is requested the way the blocking read would request it, without blocking.
	private static boolean playerChunkMissing(final MinecraftServer current) {
		try {
			java.util.List<ServerPlayer> players = current.getPlayerList().getPlayers();
			boolean missing = false;
			for (int i = 0, n = players.size(); i < n; i++) {
				if (playerChunkMissing(players.get(i))) {
					missing = true;
				}
			}
			return missing;
		} catch (Throwable e) {
			return false;
		}
	}

	private static boolean playerChunkMissing(final ServerPlayer player) {
		if (player == null || player.isRemoved()) {
			return false;
		}
		boolean missing = false;
		try {
			AABB box = player.getBoundingBox();
			ServerChunkCache chunks = player.level().getChunkSource();
			int cx = SectionPos.blockToSectionCoord(Mth.floor(player.getX()));
			int cz = SectionPos.blockToSectionCoord(Mth.floor(player.getZ()));
			int x0 = Math.min(cx - 1, SectionPos.blockToSectionCoord(Mth.floor(box.minX - 1.0)));
			int x1 = Math.max(cx + 1, SectionPos.blockToSectionCoord(Mth.floor(box.maxX + 1.0)));
			int z0 = Math.min(cz - 1, SectionPos.blockToSectionCoord(Mth.floor(box.minZ - 1.0)));
			int z1 = Math.max(cz + 1, SectionPos.blockToSectionCoord(Mth.floor(box.maxZ + 1.0)));
			for (int x = x0; x <= x1; x++) {
				for (int z = z0; z <= z1; z++) {
					if (!chunks.web263FullOrRequest(x, z)) {
						missing = true;
					}
				}
			}
		} catch (Throwable e) {
			return false;
		}
		return missing;
	}

	// One loop turn of what a blocking chunk wait runs: the chunk tasks of every level and the
	// trampoline, until the budget ends or the hold is over (true), or nothing is runnable (false).
	public static boolean drainHeld(final long budgetNanos) {
		MinecraftServer current = server;
		if (current == null || !current.isRunning()) {
			return false;
		}
		long deadline = System.nanoTime() + budgetNanos;
		try {
			for (int n = 1; ; n++) {
				boolean ran = false;
				for (ServerLevel level : current.getAllLevels()) {
					if (level.getChunkSource().pollTask()) {
						ran = true;
					}
				}
				long now = System.nanoTime();
				if (now >= deadline || ((n & 7) == 0 && !playerChunkMissing(current))) {
					return true;
				}
				if (!ran) {
					if (!org.teavm.classlib.impl.Trampoline.hasWork()) {
						return !playerChunkMissing(current);
					}
					org.teavm.classlib.impl.Trampoline.drainUntil(Math.min(deadline, now + 1_000_000L));
				}
			}
		} catch (Throwable e) {
			org.slf4j.LoggerFactory.getLogger("26.3-web").error("held drain failed, halting integrated server", e);
			current.halt(false);
			return false;
		}
	}

	public static int millisUntilNextTick(final int cap) {
		MinecraftServer current = server;
		if (current == null || !current.isRunning()) {
			return cap;
		}
		long nanos = current.getNextTickTime() - Util.getNanos();
		return nanos <= 0L ? 0 : (int)Math.min(cap, nanos / 1_000_000L);
	}

	/** Sends F3 stats; called every loop turn, including while ticks are held for missing player chunks. */
	public static void publishStats() {
		MinecraftServer current = server;
		if (current != null && current.isRunning()) {
			WebWorkerServer.publishStats(current);
		}
	}

	public static void pumpIfRunning() {
		MinecraftServer current = server;
		if (current == null) {
			return;
		}
		if (!current.isRunning()) {
			server = null;
			return;
		}
		long now = Util.getNanos();
		if (now < current.getNextTickTime()) {
			return;
		}
		long pumpStart = now;
		int ticks = 0;
		try {
			long deadline = now + (isInWorker() ? workerBudgetNanos() : CATCHUP_BUDGET_NANOS);
			for (int i = 0; i < MAX_CATCHUP_TICKS && now >= current.getNextTickTime(); i++) {
				MinecraftServer.taskDrainBudgetNanos = Math.max(MIN_DRAIN_NANOS, deadline - now);
				long tickStart = now;
				current.runServerFrame(false);
				now = Util.getNanos();
				net.minecraft.server.Web263ServerTickProbe.endTick(now - tickStart);
				ticks++;
				if (i >= MIN_CATCHUP_TICKS - 1 && now >= deadline) {
					break;
				}
			}
			int pumpMicros = (int)((now - pumpStart) / 1000L);
			churnMicros += pumpMicros;
			churnTicks += ticks;
			if (pumpMicros > churnWorstMicros) {
				churnWorstMicros = pumpMicros;
				churnWorstTicks = ticks;
			}
		} catch (Throwable e) {
			org.slf4j.LoggerFactory.getLogger("26.3-web").error("server tick failed, halting integrated server", e);
			current.halt(false);
		} finally {
			MinecraftServer.taskDrainBudgetNanos = 0L;
		}
	}
}
