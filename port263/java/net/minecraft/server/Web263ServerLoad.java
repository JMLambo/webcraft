// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.server;

import java.util.List;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.ExperienceOrb;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.entity.projectile.Projectile;

public final class Web263ServerLoad {
	public static boolean enabled = true;
	public static double RAISE_MS = 38.0;
	public static double LOWER_MS = 23.0;
	public static double GEN_RAISE_MS = 20.0;
	public static double GEN_LOWER_MS = 12.0;
	public static int GEN_BACKLOG_THRESHOLD = 16;
	public static double NEAR_BLOCKS = 40.0;
	private static final double FAR_BLOCKS_SQ = 64.0 * 64.0;
	private static final double VERY_FAR_BLOCKS_SQ = 96.0 * 96.0;
	private static final int MAX_LEVEL = 3;
	private static final int TICKS_BETWEEN_RAISES = 6;
	private static final int TICKS_BETWEEN_LOWERS = 20;

	public static java.util.function.IntSupplier externalBacklog;
	private static int chunkBacklog;

	// Server tune "eagerSaveDelayMs" (default 10000 ms, 0 = vanilla): a chunk's first eager save waits this
	// long after the chunk first became unsaved, as every later one already waits 10 s, so the light
	// that arrives from neighbours generated just after it does not cause a second full save.
	public static int eagerSaveDelayMs = 10_000;
	public static int savesTotal;
	public static int savesEager;
	public static int savesUnload;

	private static int level;
	private static boolean activeLoad;
	private static double smoothedMs;
	private static int ticksSinceChange;
	private static int skipped;

	private Web263ServerLoad() {
	}

	public static void setChunkBacklog(final int backlog) {
		chunkBacklog = backlog;
	}

	public static int chunkBacklog() {
		int backlog = chunkBacklog;
		java.util.function.IntSupplier ext = externalBacklog;
		if (ext != null) {
			backlog += ext.getAsInt();
		}
		return backlog;
	}

	public static void endTick(final long nanos) {
		double ms = nanos / 1.0E6;
		double alpha = ms > RAISE_MS ? 0.2 : 0.1;
		smoothedMs = smoothedMs == 0.0 ? ms : smoothedMs * (1.0 - alpha) + ms * alpha;
		if (!enabled) {
			level = 0;
			activeLoad = false;
			return;
		}

		boolean heavyGen = chunkBacklog() > GEN_BACKLOG_THRESHOLD;
		double raiseMs = heavyGen ? Math.min(RAISE_MS, GEN_RAISE_MS) : RAISE_MS;
		double lowerMs = heavyGen ? Math.min(LOWER_MS, GEN_LOWER_MS) : LOWER_MS;
		activeLoad = heavyGen || smoothedMs > GEN_RAISE_MS || ms > RAISE_MS;

		ticksSinceChange++;
		int raiseTicks = (heavyGen || smoothedMs > RAISE_MS || ms > RAISE_MS) ? TICKS_BETWEEN_RAISES : TICKS_BETWEEN_LOWERS;
		if (ticksSinceChange >= raiseTicks && smoothedMs > raiseMs && level < MAX_LEVEL) {
			level++;
			ticksSinceChange = 0;
		} else if (ticksSinceChange >= TICKS_BETWEEN_LOWERS && smoothedMs < lowerMs && level > 0) {
			level--;
			ticksSinceChange = 0;
		}
	}

	public static boolean shouldSkip(final Entity entity, final ServerLevel serverLevel) {
		if (!enabled) {
			return false;
		}
		int current = level;
		if (current == 0 && !activeLoad) {
			return false;
		}
		if (!isThrottleCandidate(entity)) {
			return false;
		}

		double nearSq = NEAR_BLOCKS * NEAR_BLOCKS;
		double minDistSq = Double.POSITIVE_INFINITY;
		List<ServerPlayer> players = serverLevel.players();
		for (int i = 0, n = players.size(); i < n; i++) {
			double dSq = players.get(i).distanceToSqr(entity);
			if (dSq < nearSq) {
				return false;
			}
			if (dSq < minDistSq) {
				minDistSq = dSq;
			}
		}

		return shouldSkipEntity(entity, minDistSq, serverLevel.getGameTime());
	}

	public static boolean shouldSkipEntity(final Entity entity, final double distSq) {
		if (!enabled || !isThrottleCandidate(entity)) {
			return false;
		}
		long gameTime = entity.level() != null ? entity.level().getGameTime() : 0L;
		return shouldSkipEntity(entity, distSq, gameTime);
	}

	private static boolean isThrottleCandidate(final Entity entity) {
		if (entity instanceof Player || entity instanceof Projectile || entity.isVehicle()) {
			return false;
		}
		if (entity instanceof Mob mob) {
			return mob.getTarget() == null;
		}
		return entity instanceof ItemEntity || entity instanceof ExperienceOrb;
	}

	private static boolean shouldSkipEntity(final Entity entity, final double distSq, final long gameTime) {
		double nearSq = NEAR_BLOCKS * NEAR_BLOCKS;
		if (distSq < nearSq) {
			return false;
		}

		int current = level;
		boolean itemOrXp = entity instanceof ItemEntity || entity instanceof ExperienceOrb;
		int shift;
		if (current >= 1) {
			if (distSq > VERY_FAR_BLOCKS_SQ) {
				shift = Math.min(4, current + 2);
			} else if (distSq > FAR_BLOCKS_SQ) {
				shift = Math.min(3, current + 1);
			} else {
				shift = itemOrXp ? Math.min(3, current + 1) : current;
			}
		} else if (activeLoad && distSq > FAR_BLOCKS_SQ) {
			if (distSq > VERY_FAR_BLOCKS_SQ || itemOrXp) {
				shift = 2;
			} else {
				shift = 1;
			}
		} else {
			return false;
		}

		if (((entity.getId() + gameTime) & ((1L << shift) - 1L)) == 0L) {
			return false;
		}

		skipped++;
		return true;
	}

	public static int level() {
		return level;
	}

	public static boolean spawnThisTick(final long gameTime) {
		return level == 0 || (gameTime & ((1 << level) - 1)) == 0L;
	}

	public static int scaleMobCap(final int cap) {
		return level >= 2 ? cap / 2 : level == 1 ? cap * 3 / 4 : cap;
	}

	public static double smoothedMs() {
		return smoothedMs;
	}

	public static int takeSkipped() {
		int value = skipped;
		skipped = 0;
		return value;
	}
}
