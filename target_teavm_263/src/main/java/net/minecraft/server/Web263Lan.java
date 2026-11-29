// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.server;

public final class Web263Lan {
	public static int remoteGuests;

	public static int holdMode = 2;

	public static int loadedMode = 1;

	public static int ticketSlots = 4;
	public static long ticketTurnNanos = 15_000_000_000L;
	public static int ticketTurnsDone;
	public static int ticketTurnsCut;
	public static int ticketsInExecution;
	// Server tune "ticketSlots" (default 12; 0 falls back to vanilla's 4): player-loading chunks
	// generated concurrently for a local player, keeping background generation workers fed.
	public static int localTicketSlots = 12;
	// Server tune "releaseOnSend" (default true): with no remote guests, a player-loading slot is
	// freed when its chunk can be sent (the chunk and its 8 neighbours are full / ticking) instead
	// of when the chunk is entity-ticking (24 neighbours full), so the ring beyond the view distance
	// is generated last.
	public static boolean localReleaseOnSend = true;

	public static int chunkWindowStart = 8;
	public static int chunkWindowMin = 2;
	public static int chunkWindowMax = 24;
	public static int chunkFastAckMs = 500;
	public static int chunkSlowAckMs = 1500;
	public static int chunkBudgetPerTick = 8;

	public static int holds;
	public static int chunksSent;
	public static int acks;
	public static int ackMillis;
	public static int chunkWaits;
	public static long chunkWaitNanos;
	public static int chunkSkips;
	public static int genSlicesSkipped;

	private Web263Lan() {
	}

	public static boolean strictLoaded() {
		return loadedMode == 2 || (loadedMode == 1 && remoteGuests > 0);
	}

	public static int chunksPerGuestPerTick() {
		return Math.max(1, chunkBudgetPerTick / Math.max(1, remoteGuests));
	}
}
