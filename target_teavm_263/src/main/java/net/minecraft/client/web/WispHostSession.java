// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import io.netty.channel.Channel;
import io.netty.channel.relay.RelayHostChannel;
import java.net.SocketAddress;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;

public class WispHostSession {
	public interface Socket {
		void send(byte[] frame);

		void close();

		default void sendPeer(final int streamId, final byte[] buffer, final int offset, final int length,
				final boolean batched, final int[] large, final int largeCount) {
			if (batched) {
				byte[] frame = buffer;
				if (offset != WispCodec.HEADER_BYTES || buffer.length != offset + length) {
					frame = new byte[WispCodec.HEADER_BYTES + length];
					System.arraycopy(buffer, offset, frame, WispCodec.HEADER_BYTES, length);
				}
				WispCodec.dataHeader(frame, streamId);
				this.send(frame);
				return;
			}
			int at = offset;
			int end = offset + length;
			while (at < end) {
				int size = 0;
				int shift = 0;
				byte b;
				do {
					b = buffer[at++];
					size |= (b & 127) << shift;
					shift += 7;
				} while ((b & 128) != 0);
				byte[] frame = new byte[WispCodec.HEADER_BYTES + size];
				System.arraycopy(buffer, at, frame, WispCodec.HEADER_BYTES, size);
				WispCodec.dataHeader(frame, streamId);
				at += size;
				this.send(frame);
			}
		}

		default void closePeer(final int streamId) {
			this.send(WispCodec.close(streamId, 0));
		}

		default void closePeer(final int streamId, final int reason) {
			this.send(WispCodec.close(streamId, reason));
		}
	}

	public interface PeerPipeline {
		void init(Channel peerChannel);
	}

	@FunctionalInterface
	public interface Clock {
		long nowMillis();
	}

	public static final class DdosStats {
		public long rejectedConnFlood;
		public long rejectedPendingCap;
		public long rejectedOriginCap;
		public long rejectedBanned;
		public long rejectedRateLimit;
		public long rejectedOversized;
		public long rejectedMalformed;
		public long rejectedSlowloris;
		public long rejectedAuthFail;
		public long rejectedModMismatch;
		public long manifestQueriesServed;
		public long modBlobsServed;
		public long rejectedBlobLimit;
		public long originsBannedTotal;
	}

	public static boolean batchFrames = true;

	public static final int DEFAULT_MAX_ACTIVE_PEERS = 16;
	public static final int HARD_MAX_ACTIVE_PEERS = 48;
	public static final int DEFAULT_MAX_PENDING_HANDSHAKES = 8;
	public static final int DEFAULT_MAX_PEERS_PER_ORIGIN = 4;
	public static final long DEFAULT_HANDSHAKE_TIMEOUT_MS = 5_000L;
	public static final long P2P_MOD_SYNC_TIMEOUT_MS = 180_000L;
	public static final int MAX_P2P_MANIFEST_QUERIES = 4;
	public static final int MAX_P2P_BLOB_TRANSFERS = 16;
	public static final double DEFAULT_ORIGIN_BLOBS_PER_SEC = 0.5;
	public static final double DEFAULT_ORIGIN_BLOB_BURST = 16.0;
	public static final double DEFAULT_GLOBAL_BLOBS_PER_SEC = 4.0;
	public static final double DEFAULT_GLOBAL_BLOB_BURST = 32.0;
	public static final double DEFAULT_GLOBAL_BLOB_BYTES_PER_SEC = 2_097_152.0;
	public static final double DEFAULT_GLOBAL_BLOB_BYTE_BURST = 33_554_432.0;
	public static final int DEFAULT_MAX_UNAUTH_FRAME_BYTES = 4_096;
	public static final int DEFAULT_MAX_AUTH_FRAME_BYTES = 262_144;
	public static final double DEFAULT_PEER_PACKETS_PER_SEC = 140.0;
	public static final double DEFAULT_PEER_PACKET_BURST = 240.0;
	public static final double DEFAULT_PEER_BYTES_PER_SEC = 262_144.0;
	public static final double DEFAULT_PEER_BYTE_BURST = 524_288.0;
	public static final double DEFAULT_GLOBAL_PACKETS_PER_SEC = 2000.0;
	public static final double DEFAULT_GLOBAL_PACKET_BURST = 3000.0;
	public static final double DEFAULT_GLOBAL_BYTES_PER_SEC = 4_194_304.0;
	public static final double DEFAULT_GLOBAL_BYTE_BURST = 8_388_608.0;
	public static final double DEFAULT_ORIGIN_CONNS_PER_SEC = 2.0;
	public static final double DEFAULT_ORIGIN_CONN_BURST = 20.0;
	public static final double DEFAULT_ORIGIN_QUERIES_PER_SEC = 2.0;
	public static final double DEFAULT_ORIGIN_QUERY_BURST = 4.0;
	public static final double DEFAULT_GLOBAL_QUERIES_PER_SEC = 16.0;
	public static final double DEFAULT_GLOBAL_QUERY_BURST = 24.0;
	public static final int STRIKE_BAN_THRESHOLD = 5;
	public static final long INITIAL_BAN_MS = 30_000L;
	public static final long MAX_BAN_MS = 300_000L;
	public static final long STRIKE_DECAY_MS = 60_000L;
	public static final int MAX_TRACKED_ORIGINS = 512;

	private final Socket socket;
	private final PeerPipeline pipeline;
	private final int port;
	private final String motd;
	private final boolean announce;
	private final Clock clock;

	private final Map<Integer, RelayHostChannel> peers = new HashMap<>();
	private final Map<Integer, PeerTransport> transports = new HashMap<>();
	private final Map<Integer, PeerGuard> guards = new HashMap<>();
	private final Set<Integer> admitted = new HashSet<>();
	private final Map<String, OriginState> origins = new HashMap<>();

	private final TokenBucket globalPackets;
	private final TokenBucket globalBytes;
	private final TokenBucket globalQueries;
	private final TokenBucket globalBlobs;
	private final TokenBucket globalBlobBytes;
	private final DdosStats stats = new DdosStats();
	private final Map<String, byte[]> hostModBlobs = new HashMap<>();

	private int maxActivePeers = DEFAULT_MAX_ACTIVE_PEERS;
	private int maxPendingHandshakes = DEFAULT_MAX_PENDING_HANDSHAKES;
	private int maxPeersPerOrigin = DEFAULT_MAX_PEERS_PER_ORIGIN;
	private long handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS;
	private int maxUnauthFrameBytes = DEFAULT_MAX_UNAUTH_FRAME_BYTES;
	private int maxAuthFrameBytes = DEFAULT_MAX_AUTH_FRAME_BYTES;

	private String passwordHash = "";
	private String modManifestJson = "";
	private String requiredModHash = "";
	private String requiredModsSummary = "";

	private int hostedPort = -1;
	private String hostedAddress;
	private int errorReason;
	private boolean closed;
	private int packetsGone;
	private int bytesGone;
	private long lastSweepMs;

	public WispHostSession(final Socket socket, final PeerPipeline pipeline,
			final int port, final String motd, final boolean announce) {
		this(socket, pipeline, port, motd, announce, System::currentTimeMillis);
	}

	public WispHostSession(final Socket socket, final PeerPipeline pipeline,
			final int port, final String motd, final boolean announce, final Clock clock) {
		this.socket = socket;
		this.pipeline = pipeline;
		this.port = port;
		this.motd = motd;
		this.announce = announce;
		this.clock = clock == null ? System::currentTimeMillis : clock;
		long now = this.clock.nowMillis();
		this.globalPackets = new TokenBucket(DEFAULT_GLOBAL_PACKET_BURST, DEFAULT_GLOBAL_PACKETS_PER_SEC, now);
		this.globalBytes = new TokenBucket(DEFAULT_GLOBAL_BYTE_BURST, DEFAULT_GLOBAL_BYTES_PER_SEC, now);
		this.globalQueries = new TokenBucket(DEFAULT_GLOBAL_QUERY_BURST, DEFAULT_GLOBAL_QUERIES_PER_SEC, now);
		this.globalBlobs = new TokenBucket(DEFAULT_GLOBAL_BLOB_BURST, DEFAULT_GLOBAL_BLOBS_PER_SEC, now);
		this.globalBlobBytes = new TokenBucket(DEFAULT_GLOBAL_BLOB_BYTE_BURST, DEFAULT_GLOBAL_BLOB_BYTES_PER_SEC, now);
		this.lastSweepMs = now;
	}

	public void setPasswordHash(final String hash) {
		this.passwordHash = hash == null ? "" : hash;
	}

	public void setMaxPlayersHint(final int maxPlayers) {
		int clamped = Math.max(2, Math.min(32, maxPlayers));
		this.maxActivePeers = Math.min(HARD_MAX_ACTIVE_PEERS, Math.max(8, clamped + 6));
	}

	public void setLimits(final int maxActivePeers, final int maxPendingHandshakes, final int maxPeersPerOrigin,
			final long handshakeTimeoutMs) {
		this.maxActivePeers = Math.max(1, Math.min(HARD_MAX_ACTIVE_PEERS, maxActivePeers));
		this.maxPendingHandshakes = Math.max(1, Math.min(this.maxActivePeers, maxPendingHandshakes));
		this.maxPeersPerOrigin = Math.max(1, Math.min(this.maxActivePeers, maxPeersPerOrigin));
		this.handshakeTimeoutMs = Math.max(500L, handshakeTimeoutMs);
	}

	public void setModManifest(final String manifestJson, final String requiredModHash, final String requiredModsSummary) {
		this.modManifestJson = manifestJson == null ? "" : manifestJson;
		this.requiredModHash = requiredModHash == null ? "" : requiredModHash;
		this.requiredModsSummary = requiredModsSummary == null ? "" : requiredModsSummary;
	}

	/** Registers bounded local-only mod blobs eligible for verified in-band host-to-guest transfer. */
	public void setHostModBlobs(final Map<String, byte[]> blobs) {
		this.hostModBlobs.clear();
		if (blobs == null || blobs.isEmpty()) {
			return;
		}
		long total = 0L;
		for (Map.Entry<String, byte[]> e : blobs.entrySet()) {
			if (this.hostModBlobs.size() >= LanGate.MAX_HOST_TRANSFER_FILES) {
				break;
			}
			String name = e.getKey();
			byte[] data = e.getValue();
			if (!LanGate.isSafeModFilename(name) || data == null || data.length == 0
					|| data.length > LanGate.MAX_HOST_TRANSFER_FILE_BYTES) {
				continue;
			}
			if (total + data.length > LanGate.MAX_HOST_TRANSFER_TOTAL_BYTES) {
				continue;
			}
			total += data.length;
			this.hostModBlobs.put(name, data);
		}
	}

	public DdosStats ddosStats() {
		return this.stats;
	}

	public void start() {
		this.socket.send(WispCodec.hostOpen(this.port, this.motd, this.announce));
	}

	public String hostedAddress() {
		return this.hostedAddress;
	}

	public int hostedPort() {
		return this.hostedPort;
	}

	public int errorReason() {
		return this.errorReason;
	}

	public int peerCount() {
		return this.peers.size();
	}

	public int pendingHandshakeCount() {
		return Math.max(0, this.peers.size() - this.admitted.size());
	}

	public int batchedPeers() {
		int n = 0;
		for (PeerTransport transport : this.transports.values()) {
			if (transport.batched) {
				n++;
			}
		}
		return n;
	}

	public int packetsOut() {
		int n = this.packetsGone;
		for (RelayHostChannel channel : this.peers.values()) {
			n += channel.packetsOut();
		}
		return n;
	}

	public int bytesOut() {
		int n = this.bytesGone;
		for (RelayHostChannel channel : this.peers.values()) {
			n += channel.bytesOut();
		}
		return n;
	}

	public int sweepTimeouts() {
		if (this.closed) {
			return 0;
		}
		long now = this.clock.nowMillis();
		this.lastSweepMs = now;
		int evicted = 0;
		List<Integer> expired = null;
		for (Map.Entry<Integer, PeerGuard> entry : this.guards.entrySet()) {
			int id = entry.getKey();
			PeerGuard guard = entry.getValue();
			long limitMs = guard.modSyncGrace ? P2P_MOD_SYNC_TIMEOUT_MS : this.handshakeTimeoutMs;
			if (!this.admitted.contains(id) && (now - guard.openedAtMs) >= limitMs) {
				if (expired == null) {
					expired = new ArrayList<>();
				}
				expired.add(id);
			}
		}
		if (expired != null) {
			for (int id : expired) {
				PeerGuard guard = this.guards.get(id);
				if (guard != null) {
					this.recordStrike(guard.originKey, now, "stalled handshake (slowloris)");
				}
				this.stats.rejectedSlowloris++;
				this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "stalled handshake timeout");
				evicted++;
			}
		}
		return evicted;
	}

	public void onFrame(final byte[] frame) {
		if (this.closed) {
			return;
		}
		if (frame == null || frame.length < WispCodec.HEADER_BYTES) {
			this.stats.rejectedMalformed++;
			return;
		}
		long now = this.clock.nowMillis();
		if (frame.length > WispCodec.MAX_FRAME_BYTES) {
			this.stats.rejectedOversized++;
			int badId = (frame[1] & 0xFF)
				| ((frame[2] & 0xFF) << 8)
				| ((frame[3] & 0xFF) << 16)
				| ((frame[4] & 0xFF) << 24);
			if (WispCodec.isPeerStream(badId)) {
				PeerGuard guard = this.guards.get(badId);
				if (guard != null) {
					this.recordStrike(guard.originKey, now, "oversized raw frame (" + frame.length + " B)");
				}
				this.dropPeer(badId, WispCodec.CLOSE_PROTOCOL_ERROR, "oversized raw frame");
			}
			return;
		}
		if (now - this.lastSweepMs >= 1000L) {
			this.sweepTimeouts();
		}
		int type = WispCodec.type(frame);
		switch (type) {
			case WispCodec.TYPE_HOST_OPENED -> {
				try {
					this.hostedPort = WispCodec.hostOpenedPort(frame);
					this.hostedAddress = WispCodec.hostOpenedAddress(frame);
				} catch (RuntimeException e) {
					this.stats.rejectedMalformed++;
				}
			}
			case WispCodec.TYPE_HOST_ERROR -> {
				try {
					this.errorReason = WispCodec.hostErrorReason(frame);
				} catch (RuntimeException e) {
					this.stats.rejectedMalformed++;
					this.errorReason = WispCodec.CLOSE_PROTOCOL_ERROR;
				}
				this.teardown(false);
			}
			case WispCodec.TYPE_PEER_OPEN -> this.handlePeerOpen(frame, now);
			case WispCodec.TYPE_DATA -> this.handlePeerData(frame, now);
			case WispCodec.TYPE_CLOSE -> {
				final int id = WispCodec.streamId(frame);
				if (WispCodec.isPeerStream(id)) {
					final RelayHostChannel channel = this.forget(id);
					if (channel != null) {
						int reason = frame.length > WispCodec.HEADER_BYTES ? WispCodec.closeReason(frame) : 0;
						this.logPeerClose(channel.remoteAddress(), reason);
						channel.close();
					}
				}
			}
			default -> {
			}
		}
	}

	private void handlePeerOpen(final byte[] frame, final long now) {
		final int id;
		final String rawAddr;
		try {
			id = WispCodec.peerOpenStreamId(frame);
			rawAddr = WispCodec.peerOpenAddress(frame);
		} catch (RuntimeException e) {
			this.stats.rejectedMalformed++;
			return;
		}
		final String originKey = normalizeOrigin(rawAddr);
		final OriginState origin = this.getOrCreateOrigin(originKey, now);

		if (origin.isBanned(now)) {
			this.stats.rejectedBanned++;
			this.socket.closePeer(id, WispCodec.CLOSE_RATE_LIMITED);
			return;
		}
		if (!origin.connBucket.tryConsume(1.0, now)) {
			this.stats.rejectedRateLimit++;
			this.recordStrike(originKey, now, "connection flood");
			this.socket.closePeer(id, WispCodec.CLOSE_RATE_LIMITED);
			return;
		}
		if (this.peers.containsKey(id)) {
			this.stats.rejectedMalformed++;
			this.recordStrike(originKey, now, "duplicate peer stream id");
			this.dropPeer(id, WispCodec.CLOSE_PROTOCOL_ERROR, "duplicate peer stream id");
		}
		if (this.peers.size() >= this.maxActivePeers) {
			this.sweepTimeouts();
			if (this.peers.size() >= this.maxActivePeers) {
				this.stats.rejectedConnFlood++;
				this.socket.closePeer(id, WispCodec.CLOSE_RATE_LIMITED);
				return;
			}
		}
		if (this.pendingHandshakeCount() >= this.maxPendingHandshakes) {
			this.sweepTimeouts();
			if (this.pendingHandshakeCount() >= this.maxPendingHandshakes) {
				this.stats.rejectedPendingCap++;
				this.socket.closePeer(id, WispCodec.CLOSE_RATE_LIMITED);
				return;
			}
		}
		if (origin.activePeers >= this.maxPeersPerOrigin) {
			this.stats.rejectedOriginCap++;
			this.recordStrike(originKey, now, "per-origin concurrent peer cap exceeded");
			this.socket.closePeer(id, WispCodec.CLOSE_RATE_LIMITED);
			return;
		}

		final SocketAddress guest = new GuestAddress(rawAddr);
		final PeerGuard guard = new PeerGuard(originKey, now);
		final PeerTransport transport = new PeerTransport(id, guard.p2pPeer);
		final RelayHostChannel channel = new RelayHostChannel(guest, transport);
		this.pipeline.init(channel);
		channel.activate();
		this.peers.put(id, channel);
		this.transports.put(id, transport);
		this.guards.put(id, guard);
		origin.activePeers++;
	}

	private void handlePeerData(final byte[] frame, final long now) {
		final int id = WispCodec.streamId(frame);
		if (!WispCodec.isPeerStream(id)) {
			return;
		}
		final RelayHostChannel channel = this.peers.get(id);
		final PeerGuard guard = this.guards.get(id);
		if (channel == null || guard == null) {
			return;
		}
		final int payloadLen = frame.length - WispCodec.HEADER_BYTES;
		final boolean isAdmitted = this.admitted.contains(id);
		final int maxLen = isAdmitted ? this.maxAuthFrameBytes : this.maxUnauthFrameBytes;
		if (payloadLen <= 0 || payloadLen > maxLen) {
			this.stats.rejectedOversized++;
			this.recordStrike(guard.originKey, now, "oversized frame (" + payloadLen + " B)");
			this.dropPeer(id, WispCodec.CLOSE_PROTOCOL_ERROR, "oversized frame");
			return;
		}
		if (!this.globalPackets.tryConsume(1.0, now) || !this.globalBytes.tryConsume(payloadLen, now)) {
			this.stats.rejectedRateLimit++;
			this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "global ingress rate limit");
			return;
		}
		if (!guard.packetBucket.tryConsume(1.0, now) || !guard.byteBucket.tryConsume(payloadLen, now)) {
			this.stats.rejectedRateLimit++;
			this.recordStrike(guard.originKey, now, "packet/byte flood");
			this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "peer packet/byte flood");
			return;
		}

		final byte[] payload = WispCodec.payload(frame);
		if (isAdmitted) {
			if (guard.statusOnly) {
				if (++guard.statusPackets > 3) {
					this.stats.rejectedRateLimit++;
					this.recordStrike(guard.originKey, now, "status ping packet flood");
					this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "excess status packets");
					return;
				}
			}
			if (guard.p2pPeer) {
				// Direct P2P guests send VarInt-framed Minecraft packets (no relay in between to strip outer length).
				List<byte[]> packets = LanGate.unwrapFramedPackets(payload, this.maxAuthFrameBytes);
				if (packets == null) {
					this.stats.rejectedMalformed++;
					this.recordStrike(guard.originKey, now, "corrupt P2P framed packet");
					this.dropPeer(id, WispCodec.CLOSE_PROTOCOL_ERROR, "corrupt P2P framed packet");
					return;
				}
				for (int i = 0; i < packets.size() && channel.isOpen(); i++) {
					channel.onData(packets.get(i));
				}
				return;
			}
			channel.onData(payload);
			return;
		}

		byte[] handshakePayload = payload;
		List<byte[]> trailingP2pPackets = null;
		if (guard.p2pPeer && payload.length > 0 && payload[0] != 0x00) {
			// Direct P2P guests send VarInt-framed handshakes/queries; unwrap to match relay-stripped payload.
			// Netty may coalesce Handshake + LoginStart into one flush, so permit up to 8 packets and forward
			// any trailing packets strictly after admission.
			List<byte[]> packets = LanGate.unwrapFramedPackets(payload, this.maxUnauthFrameBytes);
			if (packets == null || packets.isEmpty() || packets.size() > 8) {
				this.stats.rejectedMalformed++;
				this.recordStrike(guard.originKey, now, "malformed P2P framed handshake");
				this.dropPeer(id, WispCodec.CLOSE_PROTOCOL_ERROR, "malformed P2P framed handshake");
				return;
			}
			handshakePayload = packets.get(0);
			if (packets.size() > 1) {
				trailingP2pPackets = packets.subList(1, packets.size());
			}
		}

		final LanGate.Decision decision = LanGate.check(handshakePayload, this.passwordHash, this.requiredModHash, this.requiredModsSummary);
		if (decision.malformed) {
			this.stats.rejectedMalformed++;
			this.recordStrike(guard.originKey, now, "malformed handshake");
			this.dropPeer(id, WispCodec.CLOSE_PROTOCOL_ERROR, "malformed handshake");
			return;
		}
		if (decision.modManifestQuery) {
			if (trailingP2pPackets != null) {
				this.stats.rejectedMalformed++;
				this.recordStrike(guard.originKey, now, "trailing data on manifest query");
				this.dropPeer(id, WispCodec.CLOSE_PROTOCOL_ERROR, "trailing data on manifest query");
				return;
			}
			OriginState origin = this.getOrCreateOrigin(guard.originKey, now);
			if (!this.globalQueries.tryConsume(1.0, now) || !origin.queryBucket.tryConsume(1.0, now)) {
				this.stats.rejectedRateLimit++;
				this.recordStrike(guard.originKey, now, "manifest query flood");
				this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "manifest query flood");
				return;
			}
			if (decision.authFailed) {
				this.stats.rejectedAuthFail++;
				this.recordStrike(guard.originKey, now, "wrong password on manifest query");
				this.sendPeerControlData(id, guard, decision.reply);
				if (guard.p2pPeer && !origin.isBanned(now) && ++guard.manifestQueries <= MAX_P2P_MANIFEST_QUERIES) {
					// Keep the Direct P2P link open for bounded password retry (still strike-counted & banned on abuse).
					guard.modSyncGrace = true;
					guard.openedAtMs = now;
					return;
				}
				this.dropPeer(id, WispCodec.CLOSE_AUTH_FAILED, "wrong password on manifest query");
				return;
			}
			byte[] reply = LanGate.encodeModManifestResponse(this.modManifestJson);
			this.stats.manifestQueriesServed++;
			this.sendPeerControlData(id, guard, reply);
			if (guard.p2pPeer && ++guard.manifestQueries <= MAX_P2P_MANIFEST_QUERIES) {
				// Keep the single P2P WebRTC DataChannel alive while the guest reviews/downloads mods.
				guard.modSyncGrace = true;
				guard.openedAtMs = now;
				return;
			}
			this.dropPeer(id, 0, null);
			return;
		}
		if (!decision.modBlobRequest.isEmpty()) {
			if (trailingP2pPackets != null) {
				this.stats.rejectedMalformed++;
				this.recordStrike(guard.originKey, now, "trailing data on mod blob request");
				this.dropPeer(id, WispCodec.CLOSE_PROTOCOL_ERROR, "trailing data on mod blob request");
				return;
			}
			this.handleModBlobRequest(id, guard, decision, now);
			return;
		}
		if (decision.forward == null) {
			if (decision.authFailed) {
				this.stats.rejectedAuthFail++;
				this.recordStrike(guard.originKey, now, "no or wrong world password");
				this.log("refused guest " + channel.remoteAddress() + ": no or wrong world password");
			} else if (decision.modMismatch) {
				this.stats.rejectedModMismatch++;
				this.log("refused guest " + channel.remoteAddress() + ": missing required LAN mods");
			}
			if (decision.reply != null) {
				this.sendPeerControlData(id, guard, decision.reply);
			}
			int closeCode = decision.modMismatch ? WispCodec.CLOSE_MODS_REQUIRED : WispCodec.CLOSE_AUTH_FAILED;
			this.dropPeer(id, closeCode, null);
			return;
		}
		if (decision.intent == LanGate.INTENT_STATUS) {
			OriginState origin = this.getOrCreateOrigin(guard.originKey, now);
			if (!this.globalQueries.tryConsume(1.0, now) || !origin.queryBucket.tryConsume(1.0, now)) {
				this.stats.rejectedRateLimit++;
				this.recordStrike(guard.originKey, now, "status ping flood");
				this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "status ping flood");
				return;
			}
			guard.statusOnly = true;
		}
		this.admitted.add(id);
		if (batchFrames && LanGate.hasCap(decision.caps, LanGate.CAP_BATCH)) {
			PeerTransport transport = this.transports.get(id);
			if (transport != null) {
				transport.batched = true;
				this.sendPeerControlData(id, guard, LanBatchReader.magic());
			}
		}
		channel.onData(decision.forward);
		if (trailingP2pPackets != null) {
			for (int i = 0; i < trailingP2pPackets.size() && channel.isOpen(); i++) {
				if (guard.statusOnly && ++guard.statusPackets > 3) {
					this.stats.rejectedRateLimit++;
					this.recordStrike(guard.originKey, now, "status ping packet flood");
					this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "excess status packets");
					return;
				}
				channel.onData(trailingP2pPackets.get(i));
			}
		}
	}

	/**
	 * Sends a host-to-guest payload over WISP {@code TYPE_DATA}. On a Relay, the Relay prepends the
	 * outer VarInt length prefix; on Direct P2P (no Relay), we prepend it ourselves for exact parity.
	 */
	private void sendPeerControlData(final int id, final PeerGuard guard, final byte[] payload) {
		byte[] wire = guard.p2pPeer ? LanGate.frameWithVarInt(payload) : payload;
		this.socket.send(WispCodec.data(id, wire));
	}

	private void handleModBlobRequest(final int id, final PeerGuard guard, final LanGate.Decision decision, final long now) {
		if (decision.authFailed) {
			this.stats.rejectedAuthFail++;
			this.recordStrike(guard.originKey, now, "wrong password on mod transfer");
			if (decision.reply != null) {
				this.sendPeerControlData(id, guard, decision.reply);
			}
			this.dropPeer(id, WispCodec.CLOSE_AUTH_FAILED, "wrong password on mod transfer");
			return;
		}
		OriginState origin = this.getOrCreateOrigin(guard.originKey, now);
		if (!this.globalBlobs.tryConsume(1.0, now) || !origin.blobBucket.tryConsume(1.0, now)) {
			this.stats.rejectedBlobLimit++;
			this.stats.rejectedRateLimit++;
			this.recordStrike(guard.originKey, now, "mod blob transfer rate limit");
			this.sendPeerControlData(id, guard, LanGate.encodeModManifestError("rate_limited", "Too many mod download requests"));
			this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "mod blob transfer flood");
			return;
		}
		byte[] blob = this.hostModBlobs.get(decision.modBlobRequest);
		if (blob == null || blob.length == 0 || blob.length > LanGate.MAX_HOST_TRANSFER_FILE_BYTES) {
			this.stats.rejectedMalformed++;
			this.recordStrike(guard.originKey, now, "unknown mod blob requested");
			this.sendPeerControlData(id, guard, LanGate.encodeModManifestError("not_found", "Requested mod is not offered by host"));
			if (guard.p2pPeer && ++guard.blobTransfers <= MAX_P2P_BLOB_TRANSFERS) {
				guard.modSyncGrace = true;
				guard.openedAtMs = now;
				return;
			}
			this.dropPeer(id, WispCodec.CLOSE_PROTOCOL_ERROR, "unknown mod blob");
			return;
		}
		if (!this.globalBlobBytes.tryConsume(blob.length, now)) {
			this.stats.rejectedBlobLimit++;
			this.stats.rejectedRateLimit++;
			this.sendPeerControlData(id, guard, LanGate.encodeModManifestError("bandwidth_limit", "Host upload budget temporarily full"));
			if (guard.p2pPeer && ++guard.blobTransfers <= MAX_P2P_BLOB_TRANSFERS) {
				guard.modSyncGrace = true;
				guard.openedAtMs = now;
				return;
			}
			this.dropPeer(id, WispCodec.CLOSE_RATE_LIMITED, "host blob bandwidth limit");
			return;
		}
		this.stats.modBlobsServed++;
		this.sendPeerControlData(id, guard, LanGate.encodeModBlobHeader(blob.length));
		int off = 0;
		while (off < blob.length) {
			int n = Math.min(LanGate.HOST_TRANSFER_CHUNK_BYTES, blob.length - off);
			byte[] chunk = new byte[n];
			System.arraycopy(blob, off, chunk, 0, n);
			this.sendPeerControlData(id, guard, chunk);
			off += n;
		}
		if (guard.p2pPeer && ++guard.blobTransfers <= MAX_P2P_BLOB_TRANSFERS) {
			guard.modSyncGrace = true;
			guard.openedAtMs = now;
			return;
		}
		this.dropPeer(id, 0, null);
	}

	private void dropPeer(final int id, final int closeReason, final String logReason) {
		final RelayHostChannel channel = this.forget(id);
		if (channel != null) {
			if (logReason != null) {
				this.log("anti-ddos dropped guest " + channel.remoteAddress() + ": " + logReason);
			}
			if (closeReason != 0) {
				this.socket.closePeer(id, closeReason);
			}
			channel.close();
		} else if (closeReason != 0) {
			this.socket.closePeer(id, closeReason);
		}
	}

	private RelayHostChannel forget(final int id) {
		RelayHostChannel channel = this.peers.remove(id);
		this.transports.remove(id);
		this.admitted.remove(id);
		PeerGuard guard = this.guards.remove(id);
		if (guard != null) {
			OriginState origin = this.origins.get(guard.originKey);
			if (origin != null && origin.activePeers > 0) {
				origin.activePeers--;
			}
		}
		if (channel != null) {
			this.packetsGone += channel.packetsOut();
			this.bytesGone += channel.bytesOut();
		}
		return channel;
	}

	private OriginState getOrCreateOrigin(final String originKey, final long now) {
		OriginState state = this.origins.get(originKey);
		if (state != null) {
			state.lastSeenMs = now;
			return state;
		}
		if (this.origins.size() >= MAX_TRACKED_ORIGINS) {
			this.evictOrigin(now);
		}
		state = new OriginState(now);
		this.origins.put(originKey, state);
		return state;
	}

	private void evictOrigin(final long now) {
		String victim = null;
		long oldest = Long.MAX_VALUE;
		Iterator<Map.Entry<String, OriginState>> it = this.origins.entrySet().iterator();
		while (it.hasNext()) {
			Map.Entry<String, OriginState> e = it.next();
			OriginState s = e.getValue();
			if (s.activePeers == 0 && !s.isBanned(now) && s.lastSeenMs < oldest) {
				oldest = s.lastSeenMs;
				victim = e.getKey();
			}
		}
		if (victim == null) {
			for (Map.Entry<String, OriginState> e : this.origins.entrySet()) {
				OriginState s = e.getValue();
				if (s.activePeers == 0 && s.lastSeenMs < oldest) {
					oldest = s.lastSeenMs;
					victim = e.getKey();
				}
			}
		}
		if (victim != null) {
			this.origins.remove(victim);
		}
	}

	private void recordStrike(final String originKey, final long now, final String reason) {
		OriginState origin = this.getOrCreateOrigin(originKey, now);
		if (now - origin.lastStrikeMs >= STRIKE_DECAY_MS) {
			origin.strikes = 0;
		}
		origin.lastStrikeMs = now;
		origin.strikes++;
		if (origin.strikes >= STRIKE_BAN_THRESHOLD) {
			origin.banCount++;
			long duration = Math.min(MAX_BAN_MS, INITIAL_BAN_MS << Math.min(4, origin.banCount - 1));
			origin.bannedUntilMs = now + duration;
			origin.strikes = 0;
			this.stats.originsBannedTotal++;
			this.log("anti-ddos temporarily banned origin " + originKey + " for " + (duration / 1000L) + "s (" + reason + ")");
		}
	}

	public boolean isOriginBanned(final String rawAddr) {
		OriginState state = this.origins.get(normalizeOrigin(rawAddr));
		return state != null && state.isBanned(this.clock.nowMillis());
	}

	static String normalizeOrigin(final String rawAddr) {
		if (rawAddr == null || rawAddr.isEmpty()) {
			return "unknown";
		}
		String s = rawAddr.trim();
		if (s.startsWith("[")) {
			int close = s.indexOf(']');
			if (close > 1) {
				s = s.substring(1, close);
				if (s.length() > 64) {
					s = s.substring(0, 64);
				}
				return s.toLowerCase(java.util.Locale.ROOT);
			}
		}
		int lastColon = s.lastIndexOf(':');
		int firstColon = s.indexOf(':');
		if (lastColon > 0 && lastColon == firstColon) {
			s = s.substring(0, lastColon);
		}
		if (s.length() > 64) {
			s = s.substring(0, 64);
		}
		return s.isEmpty() ? "unknown" : s.toLowerCase(java.util.Locale.ROOT);
	}

	public void close() {
		this.socket.send(WispCodec.hostClose());
		this.teardown(false);
	}

	/** Tears down all active peer channels and cached blobs when the underlying relay socket closes unexpectedly. */
	public void onSocketClosed() {
		this.teardown(false);
	}

	private void teardown(final boolean sendHostClose) {
		if (this.closed) {
			return;
		}
		this.closed = true;
		if (sendHostClose) {
			this.socket.send(WispCodec.hostClose());
		}
		for (final RelayHostChannel channel : new ArrayList<>(this.peers.values())) {
			channel.close();
		}
		this.peers.clear();
		this.transports.clear();
		this.guards.clear();
		this.admitted.clear();
		this.origins.clear();
		this.hostModBlobs.clear();
		this.socket.close();
	}

	protected void logPeerClose(final SocketAddress guest, final int reason) {
		if (reason == WispCodec.CLOSE_BAD_INFO) {
			this.log("relay dropped guest " + guest + ": hosted LAN is offline-mode only, but this guest"
				+ " negotiated encryption — the relay closed it rather than forward corruption");
		} else {
			this.log("relay closed guest " + guest + " (reason " + reason + ")");
		}
	}

	protected void log(final String message) {
		org.slf4j.LoggerFactory.getLogger("26.3-relay").info(message);
	}

	private static final class TokenBucket {
		private final double capacity;
		private final double refillPerMs;
		private double tokens;
		private long lastMs;

		TokenBucket(final double capacity, final double ratePerSec, final long nowMs) {
			this.capacity = capacity;
			this.refillPerMs = ratePerSec / 1000.0;
			this.tokens = capacity;
			this.lastMs = nowMs;
		}

		boolean tryConsume(final double cost, final long nowMs) {
			if (nowMs > this.lastMs) {
				double added = (nowMs - this.lastMs) * this.refillPerMs;
				this.tokens = Math.min(this.capacity, this.tokens + added);
				this.lastMs = nowMs;
			}
			if (this.tokens < cost) {
				return false;
			}
			this.tokens -= cost;
			return true;
		}
	}

	private static final class PeerGuard {
		final String originKey;
		final boolean p2pPeer;
		long openedAtMs;
		boolean modSyncGrace;
		int manifestQueries;
		int blobTransfers;
		final TokenBucket packetBucket;
		final TokenBucket byteBucket;
		boolean statusOnly;
		int statusPackets;

		PeerGuard(final String originKey, final long nowMs) {
			this.originKey = originKey;
			this.p2pPeer = originKey != null && originKey.startsWith("p2p");
			this.openedAtMs = nowMs;
			this.packetBucket = new TokenBucket(DEFAULT_PEER_PACKET_BURST, DEFAULT_PEER_PACKETS_PER_SEC, nowMs);
			this.byteBucket = new TokenBucket(DEFAULT_PEER_BYTE_BURST, DEFAULT_PEER_BYTES_PER_SEC, nowMs);
		}
	}

	private static final class OriginState {
		final TokenBucket connBucket;
		final TokenBucket queryBucket;
		final TokenBucket blobBucket;
		int activePeers;
		int strikes;
		int banCount;
		long lastStrikeMs;
		long bannedUntilMs;
		long lastSeenMs;

		OriginState(final long nowMs) {
			this.connBucket = new TokenBucket(DEFAULT_ORIGIN_CONN_BURST, DEFAULT_ORIGIN_CONNS_PER_SEC, nowMs);
			this.queryBucket = new TokenBucket(DEFAULT_ORIGIN_QUERY_BURST, DEFAULT_ORIGIN_QUERIES_PER_SEC, nowMs);
			this.blobBucket = new TokenBucket(DEFAULT_ORIGIN_BLOB_BURST, DEFAULT_ORIGIN_BLOBS_PER_SEC, nowMs);
			this.lastSeenMs = nowMs;
		}

		boolean isBanned(final long nowMs) {
			return nowMs < this.bannedUntilMs;
		}
	}

	private final class PeerTransport implements RelayHostChannel.Transport {
		private final int streamId;
		private final boolean p2pPeer;
		private boolean batched;

		PeerTransport(final int streamId, final boolean p2pPeer) {
			this.streamId = streamId;
			this.p2pPeer = p2pPeer;
		}

		@Override
		public void send(final byte[] packet) {
			byte[] wire = this.p2pPeer ? LanGate.frameWithVarInt(packet) : packet;
			WispHostSession.this.socket.send(WispCodec.data(this.streamId, wire));
		}

		@Override
		public int headroom() {
			return WispCodec.HEADER_BYTES;
		}

		@Override
		public void sendFlush(final byte[] buffer, final int offset, final int length, final int[] large, final int largeCount) {
			if (this.p2pPeer) {
				if (this.batched) {
					// Emulate Relay outer VarInt framing so guest LanBatchReader strips exact batch length.
					WispHostSession.this.socket.send(WispCodec.data(this.streamId, LanGate.frameWithVarInt(buffer, offset, length)));
				} else {
					// buffer[offset..offset+length] already contains VarInt-framed Minecraft packets for guest rawPipe=true.
					byte[] raw = new byte[length];
					System.arraycopy(buffer, offset, raw, 0, length);
					WispHostSession.this.socket.send(WispCodec.data(this.streamId, raw));
				}
				return;
			}
			WispHostSession.this.socket.sendPeer(this.streamId, buffer, offset, length, this.batched, large, largeCount);
		}

		@Override
		public void close() {
			WispHostSession.this.socket.closePeer(this.streamId);
		}
	}

	private static final class GuestAddress extends SocketAddress {
		private final String display;

		GuestAddress(final String display) {
			this.display = display;
		}

		@Override
		public String toString() {
			return this.display;
		}
	}
}
