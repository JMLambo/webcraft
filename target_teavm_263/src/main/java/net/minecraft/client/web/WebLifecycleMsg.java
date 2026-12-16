// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.UUID;

public final class WebLifecycleMsg {

	public static final String CHANNEL = "LFC";

	public static final byte OPEN = 0;
	public static final byte READY = 1;
	public static final byte STOP = 2;
	public static final byte STOPPED = 3;
	public static final byte FATAL = 4;
	public static final byte PROGRESS = 5;
	public static final byte HOST_OPEN = 6;
	public static final byte HOST_CLOSE = 7;
	public static final byte HOST_STATE = 8;
	public static final byte HOST_SETTINGS = 9;
	public static final byte DISTANCES = 10;
	public static final byte PAUSE = 11;
	public static final byte SERVER_MODS = 12;
	public static final byte HOST_SELF_GAMEMODE = 13;
	public static final byte HOST_MOD_MANIFEST = 14;
	public static final byte P2P_HOST_OPEN = 15;
	public static final byte P2P_FRAME = 16;
	public static final byte HOST_MOD_BLOBS = 17;
	public static final byte STATS = 18;
	public static final byte CHUNK_DEBUG_REQUEST = 19;
	public static final byte CHUNK_DEBUG = 20;
	/** Vanilla's chunk debug view covers 12 chunks each way. */
	public static final int CHUNK_DEBUG_RADIUS = 12;

	public static final int MAX_SERVER_MODS = 128;
	public static final int MAX_SERVER_MOD_BYTES = 32 * 1024 * 1024;
	public static final int MAX_SERVER_MODS_TOTAL_BYTES = 128 * 1024 * 1024;

	public static final byte HOST_IDLE = 0;
	public static final byte HOST_OPENING = 1;
	public static final byte HOST_BOUND = 2;
	public static final byte HOST_ERROR = 3;

	public static final byte PROGRESS_START = 0;
	public static final byte PROGRESS_UPDATE = 1;
	public static final byte PROGRESS_FINISH = 2;
	private static final int MAX_PROGRESS_RADIUS = 32;

	public static final class OpenSpec {
		public String levelId = "";
		public String levelName = "";
		public boolean create;
		public int gameType;
		public int difficulty = 2;
		public boolean hardcore;
		public boolean difficultyLocked;
		public boolean allowCommands;
		public long seed;
		public boolean generateStructures = true;
		public boolean bonusChest;
		public String preset = "";
		public String playerName = "Player";
		public UUID playerId = new UUID(0L, 0L);
		public int viewDistance = 10;
		public int simulationDistance = 10;
		public java.util.List<String> enabledPacks = new java.util.ArrayList<>();
		public java.util.List<String> disabledPacks = new java.util.ArrayList<>();
		public java.util.List<String> features = new java.util.ArrayList<>();
		public java.util.List<String> packNames = new java.util.ArrayList<>();
		public java.util.List<byte[]> packData = new java.util.ArrayList<>();
		public String worldModsJson = "";
	}

	public static final class ProgressSnapshot {
		public byte event;
		public byte stage;
		public int currentChunks;
		public int totalChunks;
		public int radius;
		public byte[] statuses = new byte[0];
	}

	public static final class HostSpec {
		public String socketUrl = "";
		public int port;
		public String motd = "";
		public boolean announce = true;
		public int gameType = -1;
		public int commands = -1;
		public String passwordHash = "";
		public int maxPlayers = 8;
		public byte[] icon = new byte[0];
		public String modManifestJson = "";
		public String requiredModHash = "";
		public String requiredModsSummary = "";
		public boolean p2pMode;
	}

	public static final class ServerModBlob {
		public final String filename;
		public final String modId;
		public final String environment;
		public final byte[] bytes;

		public ServerModBlob(final String filename, final String modId, final String environment, final byte[] bytes) {
			this.filename = filename == null ? "" : filename;
			this.modId = modId == null ? "" : modId;
			this.environment = environment == null ? "*" : environment;
			this.bytes = bytes == null ? new byte[0] : bytes;
		}
	}

	public static final class ServerModsSpec {
		public final java.util.List<ServerModBlob> mods = new java.util.ArrayList<>();
		public String translatorSource = "";
		public String bridgeSource = "";
	}

	public static final class HostState {
		public byte state;
		public String address = "";
		public int port = -1;
		public String message = "";
	}

	public interface Pipe {
		void post(byte[] message);

		default void post(final byte[] message, final int offset, final int length) {
			if (offset == 0 && length == message.length) {
				post(message);
			} else {
				post(java.util.Arrays.copyOfRange(message, offset, offset + length));
			}
		}
	}

	private WebLifecycleMsg() {
	}

	public static byte[] encodeOpen(final OpenSpec spec) {
		return encode(out -> {
			out.writeByte(OPEN);
			out.writeUTF(spec.levelId);
			out.writeUTF(spec.levelName);
			out.writeBoolean(spec.create);
			out.writeByte(spec.gameType);
			out.writeByte(spec.difficulty);
			out.writeBoolean(spec.hardcore);
			out.writeBoolean(spec.difficultyLocked);
			out.writeBoolean(spec.allowCommands);
			out.writeLong(spec.seed);
			out.writeBoolean(spec.generateStructures);
			out.writeBoolean(spec.bonusChest);
			out.writeUTF(spec.preset);
			out.writeUTF(spec.playerName);
			out.writeLong(spec.playerId.getMostSignificantBits());
			out.writeLong(spec.playerId.getLeastSignificantBits());
			out.writeInt(spec.viewDistance);
			out.writeInt(spec.simulationDistance);
			writeStrings(out, spec.enabledPacks);
			writeStrings(out, spec.disabledPacks);
			writeStrings(out, spec.features);
			out.writeInt(spec.packNames.size());
			for (int i = 0; i < spec.packNames.size(); i++) {
				out.writeUTF(spec.packNames.get(i));
				byte[] data = spec.packData.get(i);
				out.writeInt(data.length);
				out.write(data);
			}
			if (spec.worldModsJson != null && !spec.worldModsJson.isEmpty()) {
				byte[] wm = spec.worldModsJson.getBytes(java.nio.charset.StandardCharsets.UTF_8);
				if (wm.length <= LanGate.MAX_MANIFEST_BYTES) {
					out.writeInt(wm.length);
					out.write(wm);
				}
			}
		});
	}

	private static void writeStrings(final DataOutputStream out, final java.util.List<String> values) throws IOException {
		out.writeInt(values.size());
		for (String value : values) {
			out.writeUTF(value);
		}
	}

	private static boolean readStrings(final DataInputStream in, final java.util.List<String> into) throws IOException {
		int count = in.readInt();
		if (count < 0 || count > 4096) {
			return false;
		}
		for (int i = 0; i < count; i++) {
			into.add(in.readUTF());
		}
		return true;
	}

	static boolean safePackName(final String name) {
		return !name.isEmpty() && name.length() <= 128 && !name.contains("/") && !name.contains("\\")
			&& !name.contains(":") && !name.contains("..") && name.toLowerCase(java.util.Locale.ROOT).endsWith(".zip");
	}

	public static byte[] encodeSimple(final byte op) {
		return encode(out -> out.writeByte(op));
	}

	public static byte[] encodeFatal(final String message) {
		return encodeText(FATAL, message == null ? "unknown error" : message);
	}

	public static byte[] encodeProgress(final ProgressSnapshot snapshot) {
		return encode(out -> {
			out.writeByte(PROGRESS);
			out.writeByte(snapshot.event);
			out.writeByte(snapshot.stage);
			out.writeInt(snapshot.currentChunks);
			out.writeInt(snapshot.totalChunks);
			out.writeByte(snapshot.radius);
			out.write(snapshot.statuses);
		});
	}

	public static byte[] encodeHostOpen(final HostSpec spec) {
		return encode(out -> {
			out.writeByte(spec.p2pMode ? P2P_HOST_OPEN : HOST_OPEN);
			out.writeUTF(spec.socketUrl == null ? "" : spec.socketUrl);
			out.writeInt(spec.port);
			out.writeUTF(truncate(spec.motd == null ? "" : spec.motd));
			out.writeBoolean(spec.announce);
			out.writeInt(spec.gameType);
			out.writeInt(spec.commands);
			out.writeUTF(spec.passwordHash == null ? "" : spec.passwordHash);
			out.writeInt(spec.maxPlayers);
			byte[] icon = spec.icon == null ? new byte[0] : spec.icon;
			out.writeInt(icon.length);
			out.write(icon);
			byte[] manifestBytes = spec.modManifestJson == null ? new byte[0]
				: spec.modManifestJson.getBytes(java.nio.charset.StandardCharsets.UTF_8);
			if (manifestBytes.length > LanGate.MAX_MANIFEST_BYTES) {
				manifestBytes = new byte[0];
			}
			out.writeInt(manifestBytes.length);
			out.write(manifestBytes);
			out.writeUTF(truncateShort(spec.requiredModHash, 64));
			out.writeUTF(truncateShort(spec.requiredModsSummary, 256));
			out.writeBoolean(spec.p2pMode);
		});
	}

	public static byte[] encodeHostSelfGameMode(final int gameType) {
		return encode(out -> {
			out.writeByte(HOST_SELF_GAMEMODE);
			out.writeInt(gameType);
		});
	}

	public static int decodeHostSelfGameMode(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != HOST_SELF_GAMEMODE) {
				return -1;
			}
			int mode = in.readInt();
			return in.available() == 0 && mode >= 0 && mode <= 3 ? mode : -1;
		} catch (IOException | RuntimeException e) {
			return -1;
		}
	}

	public static byte[] encodeHostModManifest(final String manifestJson, final String requiredModHash, final String requiredModsSummary) {
		return encode(out -> {
			out.writeByte(HOST_MOD_MANIFEST);
			byte[] manifestBytes = manifestJson == null ? new byte[0]
				: manifestJson.getBytes(java.nio.charset.StandardCharsets.UTF_8);
			if (manifestBytes.length > LanGate.MAX_MANIFEST_BYTES) {
				manifestBytes = new byte[0];
			}
			out.writeInt(manifestBytes.length);
			out.write(manifestBytes);
			out.writeUTF(truncateShort(requiredModHash, 64));
			out.writeUTF(truncateShort(requiredModsSummary, 256));
		});
	}

	public static String[] decodeHostModManifest(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != HOST_MOD_MANIFEST) {
				return null;
			}
			int len = in.readInt();
			if (len < 0 || len > LanGate.MAX_MANIFEST_BYTES || len > in.available()) {
				return null;
			}
			byte[] bytes = new byte[len];
			in.readFully(bytes);
			String json = new String(bytes, java.nio.charset.StandardCharsets.UTF_8);
			String hash = in.readUTF();
			String summary = in.readUTF();
			return in.available() == 0 ? new String[] { json, hash, summary } : null;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	public static byte[] encodeP2pFrame(final byte[] wispFrame) {
		return encode(out -> {
			out.writeByte(P2P_FRAME);
			byte[] data = wispFrame == null ? new byte[0] : wispFrame;
			out.writeInt(data.length);
			out.write(data);
		});
	}

	public static byte[] decodeP2pFrame(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != P2P_FRAME) {
				return null;
			}
			int len = in.readInt();
			if (len < WispCodec.HEADER_BYTES || len > WispCodec.MAX_FRAME_BYTES || len > in.available()) {
				return null;
			}
			byte[] data = new byte[len];
			in.readFully(data);
			return in.available() == 0 ? data : null;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	public static byte[] encodeHostModBlobs(final java.util.Map<String, byte[]> blobs) {
		return encode(out -> {
			out.writeByte(HOST_MOD_BLOBS);
			if (blobs == null || blobs.isEmpty()) {
				out.writeInt(0);
				return;
			}
			java.util.List<java.util.Map.Entry<String, byte[]>> safe = new java.util.ArrayList<>();
			long total = 0L;
			for (java.util.Map.Entry<String, byte[]> e : blobs.entrySet()) {
				if (safe.size() >= LanGate.MAX_HOST_TRANSFER_FILES) {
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
				safe.add(e);
			}
			out.writeInt(safe.size());
			for (java.util.Map.Entry<String, byte[]> e : safe) {
				out.writeUTF(truncateShort(e.getKey(), 128));
				out.writeInt(e.getValue().length);
				out.write(e.getValue());
			}
		});
	}

	public static java.util.Map<String, byte[]> decodeHostModBlobs(final byte[] message) {
		java.util.Map<String, byte[]> out = new java.util.LinkedHashMap<>();
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != HOST_MOD_BLOBS) {
				return null;
			}
			int count = in.readInt();
			if (count < 0 || count > LanGate.MAX_HOST_TRANSFER_FILES) {
				return null;
			}
			long total = 0L;
			for (int i = 0; i < count; i++) {
				String filename = in.readUTF();
				int len = in.readInt();
				if (len <= 0 || len > LanGate.MAX_HOST_TRANSFER_FILE_BYTES || len > in.available()) {
					return null;
				}
				total += len;
				if (total > LanGate.MAX_HOST_TRANSFER_TOTAL_BYTES) {
					return null;
				}
				byte[] data = new byte[len];
				in.readFully(data);
				if (LanGate.isSafeModFilename(filename)) {
					out.put(filename, data);
				}
			}
			return in.available() == 0 ? out : null;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	public static byte[] encodeServerMods(final ServerModsSpec spec) {
		return encode(out -> {
			out.writeByte(SERVER_MODS);
			java.util.List<ServerModBlob> list = spec == null ? java.util.Collections.emptyList() : spec.mods;
			int count = Math.min(list.size(), MAX_SERVER_MODS);
			out.writeInt(count);
			for (int i = 0; i < count; i++) {
				ServerModBlob b = list.get(i);
				out.writeUTF(truncateShort(b.filename, 128));
				out.writeUTF(truncateShort(b.modId, 96));
				out.writeUTF(truncateShort(b.environment, 16));
				out.writeInt(b.bytes.length);
				out.write(b.bytes);
			}
			writeLongUtf(out, spec == null ? "" : spec.translatorSource);
			writeLongUtf(out, spec == null ? "" : spec.bridgeSource);
		});
	}

	public static ServerModsSpec decodeServerMods(final byte[] message) {
		ServerModsSpec out = new ServerModsSpec();
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != SERVER_MODS) {
				return null;
			}
			int count = in.readInt();
			if (count < 0 || count > MAX_SERVER_MODS) {
				return null;
			}
			long total = 0L;
			for (int i = 0; i < count; i++) {
				String filename = in.readUTF();
				String modId = in.readUTF();
				String env = in.readUTF();
				int len = in.readInt();
				if (len < 0 || len > MAX_SERVER_MOD_BYTES || len > in.available()) {
					return null;
				}
				total += len;
				if (total > MAX_SERVER_MODS_TOTAL_BYTES) {
					return null;
				}
				byte[] data = new byte[len];
				in.readFully(data);
				if (LanGate.isSafeModFilename(filename)) {
					out.mods.add(new ServerModBlob(filename, modId, env, data));
				}
			}
			if (in.available() > 0) {
				out.translatorSource = readLongUtf(in, 8 * 1024 * 1024);
				out.bridgeSource = readLongUtf(in, 8 * 1024 * 1024);
			}
			return out;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	private static void writeLongUtf(final DataOutputStream out, final String value) throws IOException {
		if (value == null || value.isEmpty()) {
			out.writeInt(0);
			return;
		}
		byte[] bytes = value.getBytes(java.nio.charset.StandardCharsets.UTF_8);
		out.writeInt(bytes.length);
		out.write(bytes);
	}

	private static String readLongUtf(final DataInputStream in, final int maxBytes) throws IOException {
		int len = in.readInt();
		if (len <= 0) {
			return "";
		}
		if (len > maxBytes || len > in.available()) {
			throw new IOException("UTF payload exceeds limit: " + len);
		}
		byte[] bytes = new byte[len];
		in.readFully(bytes);
		return new String(bytes, java.nio.charset.StandardCharsets.UTF_8);
	}

	private static String truncateShort(final String s, final int max) {
		if (s == null) {
			return "";
		}
		return s.length() <= max ? s : s.substring(0, max);
	}

	public static byte[] encodeHostSettings(final int gameType, final int commands, final String passwordHash, final int maxPlayers) {
		return encode(out -> {
			out.writeByte(HOST_SETTINGS);
			out.writeInt(gameType);
			out.writeInt(commands);
			out.writeUTF(passwordHash == null ? "" : passwordHash);
			out.writeInt(maxPlayers);
		});
	}

	public static byte[] encodeChunkDebugRequest(final int chunkX, final int chunkZ) {
		return encode(out -> {
			out.writeByte(CHUNK_DEBUG_REQUEST);
			out.writeInt(chunkX);
			out.writeInt(chunkZ);
		});
	}

	public static int[] decodeChunkDebugRequest(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			return in.readByte() != CHUNK_DEBUG_REQUEST ? null : new int[] {in.readInt(), in.readInt()};
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	/** Chunk statuses around (chunkX, chunkZ), x outer and z inner. */
	public static byte[] encodeChunkDebug(final int chunkX, final int chunkZ, final java.util.List<String> values) {
		return encode(out -> {
			out.writeByte(CHUNK_DEBUG);
			out.writeInt(chunkX);
			out.writeInt(chunkZ);
			for (String value : values) {
				out.writeUTF(truncate(value));
			}
		});
	}

	public static java.util.Map<net.minecraft.world.level.ChunkPos, String> decodeChunkDebug(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != CHUNK_DEBUG) {
				return null;
			}
			int chunkX = in.readInt();
			int chunkZ = in.readInt();
			java.util.Map<net.minecraft.world.level.ChunkPos, String> values = new java.util.HashMap<>();
			for (int x = chunkX - CHUNK_DEBUG_RADIUS; x <= chunkX + CHUNK_DEBUG_RADIUS; x++) {
				for (int z = chunkZ - CHUNK_DEBUG_RADIUS; z <= chunkZ + CHUNK_DEBUG_RADIUS; z++) {
					values.put(new net.minecraft.world.level.ChunkPos(x, z), in.readUTF());
				}
			}
			return values;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	public static byte[] encodeDistances(final int viewDistance, final int simulationDistance) {
		return encode(out -> {
			out.writeByte(DISTANCES);
			out.writeInt(viewDistance);
			out.writeInt(simulationDistance);
		});
	}

	public static byte[] encodePause(final boolean paused) {
		return encode(out -> {
			out.writeByte(PAUSE);
			out.writeBoolean(paused);
		});
	}

	public static Boolean decodePause(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != PAUSE) {
				return null;
			}
			boolean paused = in.readBoolean();
			return in.available() == 0 ? Boolean.valueOf(paused) : null;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	public static int[] decodeDistances(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != DISTANCES) {
				return null;
			}
			int view = in.readInt();
			int simulation = in.readInt();
			return in.available() == 0 && view >= 2 && view <= 32 && simulation >= 2 && simulation <= 32
				? new int[] {view, simulation} : null;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	public static HostSpec decodeHostSettings(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != HOST_SETTINGS) {
				return null;
			}
			HostSpec out = new HostSpec();
			out.gameType = in.readInt();
			out.commands = in.readInt();
			out.passwordHash = in.readUTF();
			out.maxPlayers = in.readInt();
			return in.available() == 0 && validMaxPlayers(out.maxPlayers) ? out : null;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	public static final int MAX_ICON_BYTES = 65536;

	public static boolean validMaxPlayers(final int maxPlayers) {
		return maxPlayers >= 1 && maxPlayers <= 100;
	}

	public static byte[] encodeHostState(final HostState state) {
		return encode(out -> {
			out.writeByte(HOST_STATE);
			out.writeByte(state.state);
			out.writeUTF(truncate(state.address));
			out.writeInt(state.port);
			out.writeUTF(truncate(state.message));
		});
	}

	private static byte[] encodeText(final byte op, final String message) {
		return encode(out -> {
			out.writeByte(op);
			out.writeUTF(truncate(message));
		});
	}

	private static String truncate(final String s) {
		return s.length() <= 4096 ? s : s.substring(0, 4096) + "...";
	}

	public static int opOf(final byte[] message) {
		return message == null || message.length == 0 ? -1 : message[0];
	}

	public static OpenSpec decodeOpen(final byte[] message) {
		OpenSpec spec = new OpenSpec();
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != OPEN) {
				return null;
			}
			spec.levelId = in.readUTF();
			spec.levelName = in.readUTF();
			spec.create = in.readBoolean();
			spec.gameType = in.readByte();
			spec.difficulty = in.readByte();
			spec.hardcore = in.readBoolean();
			spec.difficultyLocked = in.readBoolean();
			spec.allowCommands = in.readBoolean();
			spec.seed = in.readLong();
			spec.generateStructures = in.readBoolean();
			spec.bonusChest = in.readBoolean();
			spec.preset = in.readUTF();
			spec.playerName = in.readUTF();
			spec.playerId = new UUID(in.readLong(), in.readLong());
			spec.viewDistance = in.readInt();
			spec.simulationDistance = in.readInt();
			if (in.available() > 0) {
				if (!readStrings(in, spec.enabledPacks) || !readStrings(in, spec.disabledPacks) || !readStrings(in, spec.features)) {
					return null;
				}
				int packs = in.readInt();
				if (packs < 0 || packs > 256) {
					return null;
				}
				for (int i = 0; i < packs; i++) {
					String name = in.readUTF();
					int length = in.readInt();
					if (length < 0 || length > in.available()) {
						return null;
					}
					byte[] data = new byte[length];
					in.readFully(data);
					if (safePackName(name)) {
						spec.packNames.add(name);
						spec.packData.add(data);
					}
				}
				if (in.available() >= 4) {
					int wmLen = in.readInt();
					if (wmLen > 0 && wmLen <= LanGate.MAX_MANIFEST_BYTES && wmLen <= in.available()) {
						byte[] wmBytes = new byte[wmLen];
						in.readFully(wmBytes);
						spec.worldModsJson = new String(wmBytes, java.nio.charset.StandardCharsets.UTF_8);
					}
				}
			}
		} catch (IOException | RuntimeException e) {
			return null;
		}
		if (spec.levelId.isEmpty() || spec.levelId.contains("/") || spec.levelId.contains("\\")
				|| spec.levelId.contains("..")) {
			return null;
		}
		return spec;
	}

	public static String decodeFatal(final byte[] message) {
		return decodeText(FATAL, message);
	}

	public static ProgressSnapshot decodeProgress(final byte[] message) {
		ProgressSnapshot snapshot = new ProgressSnapshot();
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != PROGRESS) {
				return null;
			}
			snapshot.event = in.readByte();
			snapshot.stage = in.readByte();
			snapshot.currentChunks = in.readInt();
			snapshot.totalChunks = in.readInt();
			snapshot.radius = in.readUnsignedByte();
			if (snapshot.event < PROGRESS_START || snapshot.event > PROGRESS_FINISH
					|| snapshot.stage < 0 || snapshot.stage > 3
					|| snapshot.currentChunks < 0 || snapshot.totalChunks < 0
					|| snapshot.radius > MAX_PROGRESS_RADIUS) {
				return null;
			}
			int diameter = snapshot.radius * 2 + 1;
			int cells = diameter * diameter;
			if (in.available() != cells) {
				return null;
			}
			snapshot.statuses = new byte[cells];
			in.readFully(snapshot.statuses);
			for (byte status : snapshot.statuses) {
				if (status < -1 || status > 11) {
					return null;
				}
			}
			return snapshot;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	public static HostSpec decodeHostOpen(final byte[] message) {
		HostSpec spec = new HostSpec();
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			byte op = in.readByte();
			if (op != HOST_OPEN && op != P2P_HOST_OPEN) {
				return null;
			}
			spec.p2pMode = op == P2P_HOST_OPEN;
			spec.socketUrl = in.readUTF();
			spec.port = in.readInt();
			spec.motd = in.readUTF();
			spec.announce = in.readBoolean();
			spec.gameType = in.readInt();
			spec.commands = in.readInt();
			spec.passwordHash = in.readUTF();
			spec.maxPlayers = in.readInt();
			int iconLength = in.readInt();
			if (iconLength < 0 || iconLength > MAX_ICON_BYTES || iconLength > in.available()) {
				return null;
			}
			spec.icon = new byte[iconLength];
			in.readFully(spec.icon);
			if (in.available() > 0) {
				int mLen = in.readInt();
				if (mLen < 0 || mLen > LanGate.MAX_MANIFEST_BYTES || mLen > in.available()) {
					return null;
				}
				byte[] mb = new byte[mLen];
				in.readFully(mb);
				spec.modManifestJson = new String(mb, java.nio.charset.StandardCharsets.UTF_8);
				spec.requiredModHash = in.readUTF();
				spec.requiredModsSummary = in.readUTF();
				if (in.available() > 0) {
					boolean flag = in.readBoolean();
					spec.p2pMode = spec.p2pMode || flag;
				}
			}
			if (in.available() != 0) {
				return null;
			}
		} catch (IOException | RuntimeException e) {
			return null;
		}
		if ((!spec.p2pMode && !spec.socketUrl.startsWith("ws://") && !spec.socketUrl.startsWith("wss://"))
				|| spec.port < 0 || spec.port > 65535 || !validMaxPlayers(spec.maxPlayers)) {
			return null;
		}
		return spec;
	}

	public static HostState decodeHostState(final byte[] message) {
		HostState state = new HostState();
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != HOST_STATE) {
				return null;
			}
			state.state = in.readByte();
			state.address = in.readUTF();
			state.port = in.readInt();
			state.message = in.readUTF();
			if (in.available() != 0 || state.state < HOST_IDLE || state.state > HOST_ERROR
					|| state.port < -1 || state.port > 65535) {
				return null;
			}
			return state;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	private static String decodeText(final byte op, final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			return in.readByte() == op ? in.readUTF() : "";
		} catch (IOException | RuntimeException e) {
			return "";
		}
	}

	private interface Body {
		void write(DataOutputStream out) throws IOException;
	}

	private static byte[] encode(final Body body) {
		ByteArrayOutputStream bytes = new ByteArrayOutputStream();
		try (DataOutputStream out = new DataOutputStream(bytes)) {
			body.write(out);
		} catch (IOException e) {
			throw new IllegalStateException("encoding a lifecycle message cannot fail", e);
		}
		return bytes.toByteArray();
	}
	/** Server -> page, about once a second: what F3 shows about the server. */
	public static final class Stats {
		public float tps;
		public float msPerTick;
		public float worstMsPerTick;
		/** Server-side F3 lines, each preceded by "\\n". */
		public String details = "";
	}

	public static byte[] encodeStats(final Stats stats) {
		return encode(out -> {
			out.writeByte(STATS);
			out.writeFloat(stats.tps);
			out.writeFloat(stats.msPerTick);
			out.writeFloat(stats.worstMsPerTick);
			out.writeUTF(truncate(stats.details));
		});
	}

	public static Stats decodeStats(final byte[] message) {
		try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(message))) {
			if (in.readByte() != STATS) {
				return null;
			}
			Stats stats = new Stats();
			stats.tps = in.readFloat();
			stats.msPerTick = in.readFloat();
			stats.worstMsPerTick = in.readFloat();
			stats.details = in.readUTF();
			return stats;
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

}
