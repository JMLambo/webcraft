package net.minecraft.client.web.lod;

import it.unimi.dsi.fastutil.longs.Long2ObjectOpenHashMap;
import it.unimi.dsi.fastutil.longs.LongIterator;
import it.unimi.dsi.fastutil.longs.LongOpenHashSet;
import java.io.IOException;
import java.util.Arrays;
import net.minecraft.client.web.WebSaves;
import net.minecraft.world.level.ChunkPos;
import org.jspecify.annotations.Nullable;
import org.teavm.runtime.fs.VirtualFile;
import org.teavm.runtime.fs.VirtualFileSystem;
import org.teavm.runtime.fs.VirtualFileSystemProvider;

/**
 * Compact offline binary LOD region storage backed by {@link WebSaves} under
 * {@code /config/weblod/<worldKey>/<dimKey>/r.<rx>.<rz>.wlod}.
 *
 * <p>Because {@link WebSaves} mirrors {@code /config} to IndexedDB on the main page realm
 * (even when worker mode owns {@code /saves}), explored distant terrain persists across reloads
 * and works 100% offline in single-file {@code file://} HTML builds.
 *
 * <p>Each region file covers 16x16 chunks (256 chunks) compressed with run-length encoding for
 * heights and per-chunk color+light palettes + RLE (~25-60 KB per full 256-chunk region).
 */
final class WebLodStorage {
	private static final String ROOT_DIR = "/config/weblod";
	private static final int MAGIC = 0x574C4F44; // "WLOD"
	private static final int FORMAT_VERSION = 5; // v5: adds optional overhang/cave-mouth solidBottomY + subSolid layer
	private static final int REGION_SHIFT = 4; // 16x16 chunks per storage region
	private static final int REGION_SIZE = 1 << REGION_SHIFT;
	private static final int MAX_STORED_REGIONS_DESKTOP = 64;
	private static final int MAX_STORED_REGIONS_LOW_END = 32;
	static final int SAVE_INTERVAL_FRAMES_DESKTOP = 180;
	static final int SAVE_INTERVAL_FRAMES_LOW_END = 300;

	private String activeDir = "";
	private final LongOpenHashSet knownDiskRegions = new LongOpenHashSet(64);
	private final LongOpenHashSet loadedDiskRegions = new LongOpenHashSet(64);
	private final LongOpenHashSet dirtyRegions = new LongOpenHashSet(32);

	// Reusable serialization scratch buffers (zero steady-state allocations)
	private byte[] writeBuf = new byte[32768];
	private int writePos;
	private final int[] paletteScratch = new int[256];
	private final byte[] indexScratch = new byte[256];
	private final short[] skipShortScratch = new short[256];
	private final int[] skipIntScratch = new int[256];
	private final byte[] skipByteScratch = new byte[256];
	private final byte[] zeroMatScratch = new byte[256];
	// Reusable O(1) open-addressed palette hash table for zero-hitch saves on Celeron Chromebooks
	private static final int PAL_HASH_SIZE = 512;
	private static final int PAL_HASH_MASK = PAL_HASH_SIZE - 1;
	private final int[] palHashKeys = new int[PAL_HASH_SIZE];
	private final short[] palHashVals = new short[PAL_HASH_SIZE];
	private final int[] palHashGen = new int[PAL_HASH_SIZE];
	private int palHashEpoch;
	private int framesSinceSave;
	private int loadedRegionCount;
	private int savedRegionCount;

	static long storageRegionKey(final int cx, final int cz) {
		return ChunkPos.pack(cx >> REGION_SHIFT, cz >> REGION_SHIFT);
	}

	void openWorld(final String worldKey, final String dimKey) {
		this.knownDiskRegions.clear();
		this.loadedDiskRegions.clear();
		this.dirtyRegions.clear();
		this.framesSinceSave = 0;
		this.loadedRegionCount = 0;

		String cleanWorld = sanitizeKey(worldKey, "world");
		String cleanDim = sanitizeKey(dimKey, "minecraft_overworld");
		this.activeDir = ROOT_DIR + "/" + cleanWorld + "/" + cleanDim;

		try {
			VirtualFileSystem vfs = VirtualFileSystemProvider.getInstance();
			if (vfs == null) {
				return;
			}
			VirtualFile dir = vfs.getFile(this.activeDir);
			if (dir == null || !dir.isDirectory()) {
				return;
			}
			String[] names = dir.listFiles();
			if (names == null) {
				return;
			}
			for (int i = 0; i < names.length; i++) {
				long key = parseRegionFileName(names[i]);
				if (key != Long.MIN_VALUE) {
					this.knownDiskRegions.add(key);
				}
			}
		} catch (Throwable ignored) {
		}
	}

	void closeWorld(final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache) {
		if (!this.activeDir.isEmpty() && !this.dirtyRegions.isEmpty()) {
			flushDirtyRegions(chunkCache, 32, true);
		}
		this.activeDir = "";
		this.knownDiskRegions.clear();
		this.loadedDiskRegions.clear();
		this.dirtyRegions.clear();
		this.framesSinceSave = 0;
	}

	void markChunkDirty(final int cx, final int cz) {
		if (this.activeDir.isEmpty()) {
			return;
		}
		this.dirtyRegions.add(storageRegionKey(cx, cz));
	}

	int getLoadedRegionCount() {
		return this.loadedRegionCount;
	}

	int getDirtyRegionCount() {
		return this.dirtyRegions.size();
	}

	int getKnownDiskRegionCount() {
		return this.knownDiskRegions.size();
	}

	int getSavedRegionCount() {
		return this.savedRegionCount;
	}

	boolean hasUnloadedRegionInRange(
		final int camChunkX,
		final int camChunkZ,
		final int lodRadiusChunks
	) {
		if (this.activeDir.isEmpty() || this.knownDiskRegions.isEmpty()
			|| this.loadedDiskRegions.size() >= this.knownDiskRegions.size()) {
			return false;
		}
		final int camRx = camChunkX >> REGION_SHIFT;
		final int camRz = camChunkZ >> REGION_SHIFT;
		final int regionRadius = (lodRadiusChunks + REGION_SIZE - 1) >> REGION_SHIFT;
		LongIterator it = this.knownDiskRegions.iterator();
		while (it.hasNext()) {
			long key = it.nextLong();
			if (this.loadedDiskRegions.contains(key)) {
				continue;
			}
			int rx = ChunkPos.getX(key);
			int rz = ChunkPos.getZ(key);
			if (Math.abs(rx - camRx) <= regionRadius && Math.abs(rz - camRz) <= regionRadius) {
				return true;
			}
		}
		return false;
	}

	boolean hasPendingDiskWork(
		final int camChunkX,
		final int camChunkZ,
		final int lodRadiusChunks,
		final boolean lowEnd,
		final boolean cacheOverLimit
	) {
		if (this.activeDir.isEmpty()) {
			return false;
		}
		final int saveInterval = lowEnd ? SAVE_INTERVAL_FRAMES_LOW_END : SAVE_INTERVAL_FRAMES_DESKTOP;
		if (!this.dirtyRegions.isEmpty() && (cacheOverLimit || this.framesSinceSave >= saveInterval)) {
			return true;
		}
		return hasUnloadedRegionInRange(camChunkX, camChunkZ, lodRadiusChunks);
	}

	/**
	 * Performs bounded per-frame offline storage I/O:
	 * <ul>
	 *   <li>Loads at most 1 nearest unloaded disk region within {@code lodRadiusChunks} (skipped if
	 *       {@code allowDiskIo} is {@code false} because capture/meshing already spent the frame budget)</li>
	 *   <li>Persists at most 1 dirty region every {@value #SAVE_INTERVAL_FRAMES_DESKTOP} frames
	 *       ({@value #SAVE_INTERVAL_FRAMES_LOW_END} on low-end/Chromebook devices), or sooner when
	 *       {@code cacheOverLimit} is {@code true}</li>
	 * </ul>
	 *
	 * @return number of chunks newly loaded from offline storage this frame
	 */
	int tickFrame(
		final int camChunkX,
		final int camChunkZ,
		final int lodRadiusChunks,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final int frameIndex,
		final boolean lowEnd,
		final boolean allowDiskIo,
		final boolean cacheOverLimit,
		final RegionLoadedCallback onChunkLoaded
	) {
		if (this.activeDir.isEmpty()) {
			return 0;
		}
		int loadedChunks = 0;

		// 1. Load at most 1 nearest region file from VFS per frame (skip if frame hit budget or all loaded)
		if (allowDiskIo && !this.knownDiskRegions.isEmpty()
			&& this.loadedDiskRegions.size() < this.knownDiskRegions.size()) {
			final int camRx = camChunkX >> REGION_SHIFT;
			final int camRz = camChunkZ >> REGION_SHIFT;
			final int regionRadius = (lodRadiusChunks + REGION_SIZE - 1) >> REGION_SHIFT;

			long bestKey = Long.MIN_VALUE;
			int bestDistSq = Integer.MAX_VALUE;

			LongIterator it = this.knownDiskRegions.iterator();
			while (it.hasNext()) {
				long key = it.nextLong();
				if (this.loadedDiskRegions.contains(key)) {
					continue;
				}
				int rx = ChunkPos.getX(key);
				int rz = ChunkPos.getZ(key);
				int dx = rx - camRx;
				int dz = rz - camRz;
				if (Math.abs(dx) > regionRadius || Math.abs(dz) > regionRadius) {
					continue;
				}
				int distSq = dx * dx + dz * dz;
				if (distSq < bestDistSq) {
					bestDistSq = distSq;
					bestKey = key;
				}
			}

			if (bestKey != Long.MIN_VALUE) {
				this.loadedDiskRegions.add(bestKey);
				loadedChunks = loadRegionFile(bestKey, chunkCache, frameIndex, onChunkLoaded);
				if (loadedChunks > 0) {
					this.loadedRegionCount++;
				}
			}
		}

		// 2. Periodically save 1 dirty region to VFS (WebSaves mirrors /config to IndexedDB)
		final int saveInterval = lowEnd ? SAVE_INTERVAL_FRAMES_LOW_END : SAVE_INTERVAL_FRAMES_DESKTOP;
		if (!this.dirtyRegions.isEmpty()) {
			this.framesSinceSave++;
			if (allowDiskIo && (this.framesSinceSave >= saveInterval || cacheOverLimit)) {
				this.framesSinceSave = 0;
				flushDirtyRegions(chunkCache, 1, false, frameIndex, lowEnd, onChunkLoaded);
			}
		}

		return loadedChunks;
	}

	void flushDirtyRegions(
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final int maxRegions,
		final boolean triggerWebSavesFlush
	) {
		flushDirtyRegions(chunkCache, maxRegions, triggerWebSavesFlush, 0, WebLodEngine.isLowEndDevice(), null);
	}

	void flushDirtyRegions(
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final int maxRegions,
		final boolean triggerWebSavesFlush,
		final int frameIndex,
		final boolean lowEnd,
		final @Nullable RegionLoadedCallback onMergedChunk
	) {
		if (this.activeDir.isEmpty() || this.dirtyRegions.isEmpty()) {
			return;
		}
		int saved = 0;
		LongIterator it = this.dirtyRegions.iterator();
		while (it.hasNext() && saved < maxRegions) {
			long regionKey = it.nextLong();
			it.remove();
			if (saveRegionFile(regionKey, chunkCache, frameIndex, onMergedChunk)) {
				this.knownDiskRegions.add(regionKey);
				this.loadedDiskRegions.add(regionKey);
				this.savedRegionCount++;
				saved++;
			}
		}
		if (saved > 0) {
			try {
				WebSaves.trimFiles(this.activeDir, lowEnd ? MAX_STORED_REGIONS_LOW_END : MAX_STORED_REGIONS_DESKTOP);
			} catch (Throwable ignored) {
			}
			if (triggerWebSavesFlush) {
				try {
					WebSaves.flush();
				} catch (Throwable ignored) {
				}
			}
		}
	}

	interface RegionLoadedCallback {
		void onChunkRestored(int cx, int cz);
	}

	private String regionPath(final int rx, final int rz) {
		return this.activeDir + "/r." + rx + "." + rz + ".wlod";
	}

	private int loadRegionFile(
		final long regionKey,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final int frameIndex,
		final @Nullable RegionLoadedCallback callback
	) {
		int rx = ChunkPos.getX(regionKey);
		int rz = ChunkPos.getZ(regionKey);
		byte[] bytes;
		try {
			bytes = WebSaves.readFile(regionPath(rx, rz));
		} catch (Throwable ignored) {
			return 0;
		}
		if (bytes == null || bytes.length < 7) {
			return 0;
		}
		int[] pos = new int[]{0};
		int magic = readInt(bytes, pos);
		if (magic != MAGIC) {
			return 0;
		}
		int version = readByte(bytes, pos) & 0xFF;
		if (version != FORMAT_VERSION) {
			return 0;
		}
		int count = readShort(bytes, pos) & 0xFFFF;
		if (count > 256) {
			return 0;
		}

		final int baseCx = rx << REGION_SHIFT;
		final int baseCz = rz << REGION_SHIFT;
		int restored = 0;

		for (int i = 0; i < count; i++) {
			if (pos[0] + 2 > bytes.length) {
				break;
			}
			int local = readByte(bytes, pos) & 0xFF;
			int flags = readByte(bytes, pos) & 0xFF;
			int cx = baseCx | ((local >>> 4) & 15);
			int cz = baseCz | (local & 15);
			boolean hasWater = (flags & 1) != 0;
			boolean hasOverhangs = (flags & 2) != 0;

			long chunkKey = ChunkPos.pack(cx, cz);
			WebLodChunkData existing = chunkCache.get(chunkKey);
			// Real live captures win over disk, while disk restores ALWAYS overwrite procedural placeholders
			boolean overwrite = existing == null || existing.isProcedural;
			WebLodChunkData target = overwrite ? (existing != null ? existing : new WebLodChunkData(cx, cz)) : null;
			if (target != null) {
				target.ensureBaseArrays();
			}
			short[] tmpSY = target != null ? target.solidY : this.skipShortScratch;
			int[] tmpSCL = target != null ? target.solidColorLight : this.skipIntScratch;
			byte[] tmpSMat = target != null ? target.solidMat : this.skipByteScratch;

			if (!readShortRle(bytes, pos, tmpSY)) {
				break;
			}
			if (!readColorLightRle(bytes, pos, tmpSCL)) {
				break;
			}
			if (!readByteRle(bytes, pos, tmpSMat)) {
				break;
			}
			if (hasWater) {
				if (target != null) {
					target.ensureWaterArrays();
				}
				short[] tmpWY = target != null ? target.waterY : this.skipShortScratch;
				int[] tmpWCL = target != null ? target.waterColorLight : this.skipIntScratch;
				if (!readShortRle(bytes, pos, tmpWY)) {
					break;
				}
				if (!readColorLightRle(bytes, pos, tmpWCL)) {
					break;
				}
			} else if (target != null) {
				target.clearWaterArrays();
			}
			if (hasOverhangs) {
				if (target != null) {
					target.ensureOverhangArrays();
				}
				short[] tmpBotY = target != null ? target.solidBottomY : this.skipShortScratch;
				short[] tmpSubY = target != null ? target.subSolidY : this.skipShortScratch;
				int[] tmpSubCL = target != null ? target.subSolidCL : this.skipIntScratch;
				byte[] tmpSubMat = target != null ? target.subSolidMat : this.skipByteScratch;
				if (!readShortRle(bytes, pos, tmpBotY)) {
					break;
				}
				if (!readShortRle(bytes, pos, tmpSubY)) {
					break;
				}
				if (!readColorLightRle(bytes, pos, tmpSubCL)) {
					break;
				}
				if (!readByteRle(bytes, pos, tmpSubMat)) {
					break;
				}
			} else if (target != null) {
				target.clearOverhangArrays();
			}

			if (target != null) {
				target.isProcedural = false;
				target.proceduralGridN = 0;
				target.needsLightRecapture = false;
				target.recomputeBounds();
				target.dirtyForStorage = false;
				target.lastAccessFrame = frameIndex;
				if (target.hasAnyData) {
					if (existing == null) {
						chunkCache.put(chunkKey, target);
					}
					restored++;
					if (callback != null) {
						callback.onChunkRestored(cx, cz);
					}
				}
			}
		}

		return restored;
	}

	private boolean saveRegionFile(
		final long regionKey,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final int frameIndex,
		final @Nullable RegionLoadedCallback onMergedChunk
	) {
		// Merge any not-yet-loaded chunks from an existing region file so partial saves never drop prior exploration
		if (this.knownDiskRegions.contains(regionKey) && !this.loadedDiskRegions.contains(regionKey)) {
			this.loadedDiskRegions.add(regionKey);
			int merged = loadRegionFile(regionKey, chunkCache, frameIndex, onMergedChunk);
			if (merged > 0) {
				this.loadedRegionCount++;
			}
		}
		final int rx = ChunkPos.getX(regionKey);
		final int rz = ChunkPos.getZ(regionKey);
		final int baseCx = rx << REGION_SHIFT;
		final int baseCz = rz << REGION_SHIFT;

		// Count present real (non-procedural) chunks in this 16x16 region
		int count = 0;
		for (int lx = 0; lx < REGION_SIZE; lx++) {
			for (int lz = 0; lz < REGION_SIZE; lz++) {
				WebLodChunkData data = chunkCache.get(ChunkPos.pack(baseCx | lx, baseCz | lz));
				if (data != null && data.hasAnyData && !data.isProcedural && data.solidY != null && data.solidColorLight != null) {
					count++;
				}
			}
		}
		if (count == 0) {
			return false;
		}

		this.writePos = 0;
		writeInt(MAGIC);
		writeByte(FORMAT_VERSION);
		writeShort(count);

		for (int lx = 0; lx < REGION_SIZE; lx++) {
			for (int lz = 0; lz < REGION_SIZE; lz++) {
				WebLodChunkData data = chunkCache.get(ChunkPos.pack(baseCx | lx, baseCz | lz));
				if (data == null || !data.hasAnyData || data.isProcedural || data.solidY == null || data.solidColorLight == null) {
					continue;
				}
				boolean hasWater = data.hasWater && data.waterY != null && data.waterColorLight != null;
				boolean hasOverhangs = data.hasOverhangs && data.solidBottomY != null && data.subSolidY != null && data.subSolidCL != null;
				writeByte(((lx & 15) << 4) | (lz & 15));
				writeByte((hasWater ? 1 : 0) | (hasOverhangs ? 2 : 0));
				writeShortRle(data.solidY);
				writeColorLightRle(data.solidColorLight);
				writeByteRle(data.solidMat != null ? data.solidMat : this.zeroMatScratch);
				if (hasWater) {
					writeShortRle(data.waterY);
					writeColorLightRle(data.waterColorLight);
				}
				if (hasOverhangs) {
					writeShortRle(data.solidBottomY);
					writeShortRle(data.subSolidY);
					writeColorLightRle(data.subSolidCL);
					writeByteRle(data.subSolidMat != null ? data.subSolidMat : this.zeroMatScratch);
				}
				data.dirtyForStorage = false;
			}
		}

		byte[] exact = Arrays.copyOf(this.writeBuf, this.writePos);
		try {
			WebSaves.mkdirs(this.activeDir);
			WebSaves.writeFile(regionPath(rx, rz), exact);
			return true;
		} catch (IOException ignored) {
			return false;
		}
	}

	private void ensureCapacity(final int extra) {
		int need = this.writePos + extra;
		if (need <= this.writeBuf.length) {
			return;
		}
		int newCap = Math.max(need, this.writeBuf.length << 1);
		this.writeBuf = Arrays.copyOf(this.writeBuf, newCap);
	}

	private void writeByte(final int v) {
		ensureCapacity(1);
		this.writeBuf[this.writePos++] = (byte) v;
	}

	private void writeShort(final int v) {
		ensureCapacity(2);
		this.writeBuf[this.writePos++] = (byte) (v >>> 8);
		this.writeBuf[this.writePos++] = (byte) v;
	}

	private void writeInt(final int v) {
		ensureCapacity(4);
		this.writeBuf[this.writePos++] = (byte) (v >>> 24);
		this.writeBuf[this.writePos++] = (byte) (v >>> 16);
		this.writeBuf[this.writePos++] = (byte) (v >>> 8);
		this.writeBuf[this.writePos++] = (byte) v;
	}

	private void writeShortRle(final short[] arr) {
		int i = 0;
		while (i < 256) {
			short val = arr[i];
			int run = 1;
			while (i + run < 256 && run < 128 && arr[i + run] == val) {
				run++;
			}
			if (run >= 2) {
				writeByte(run - 1); // bit7 = 0 => repeat run
				writeShort(val);
				i += run;
			} else {
				int litStart = i;
				int lit = 1;
				while (litStart + lit < 256 && lit < 128) {
					int next = litStart + lit;
					if (next + 1 < 256 && arr[next] == arr[next + 1]) {
						break;
					}
					lit++;
				}
				writeByte(0x80 | (lit - 1)); // bit7 = 1 => literal run
				ensureCapacity(lit * 2);
				for (int k = 0; k < lit; k++) {
					short v = arr[litStart + k];
					this.writeBuf[this.writePos++] = (byte) (v >>> 8);
					this.writeBuf[this.writePos++] = (byte) v;
				}
				i = litStart + lit;
			}
		}
	}

	private void writeColorLightRle(final int[] arr) {
		int[] pal = this.paletteScratch;
		byte[] idxs = this.indexScratch;
		int[] hKeys = this.palHashKeys;
		short[] hVals = this.palHashVals;
		int[] hGen = this.palHashGen;
		int epoch = ++this.palHashEpoch;
		if (epoch == 0) {
			Arrays.fill(hGen, 0);
			epoch = 1;
			this.palHashEpoch = 1;
		}
		int palSize = 0;
		boolean overflow = false;
		int lastVal = 0;
		byte lastIdx = 0;

		for (int i = 0; i < 256; i++) {
			int v = arr[i];
			if (i > 0 && v == lastVal) {
				idxs[i] = lastIdx;
				continue;
			}
			int slot = ((v * 0x9E3779B9) >>> 23) & PAL_HASH_MASK;
			int found = -1;
			while (hGen[slot] == epoch) {
				if (hKeys[slot] == v) {
					found = hVals[slot] & 0xFF;
					break;
				}
				slot = (slot + 1) & PAL_HASH_MASK;
			}
			if (found < 0) {
				if (palSize >= 256) {
					overflow = true;
					break;
				}
				found = palSize;
				pal[palSize++] = v;
				hGen[slot] = epoch;
				hKeys[slot] = v;
				hVals[slot] = (short) found;
			}
			lastVal = v;
			lastIdx = (byte) found;
			idxs[i] = lastIdx;
		}

		if (overflow) {
			// Fallback: raw 256 ints (palSize = 0 sentinel)
			writeShort(0);
			ensureCapacity(1024);
			for (int i = 0; i < 256; i++) {
				int v = arr[i];
				this.writeBuf[this.writePos++] = (byte) (v >>> 24);
				this.writeBuf[this.writePos++] = (byte) (v >>> 16);
				this.writeBuf[this.writePos++] = (byte) (v >>> 8);
				this.writeBuf[this.writePos++] = (byte) v;
			}
			return;
		}

		writeShort(palSize);
		ensureCapacity(palSize * 4);
		for (int p = 0; p < palSize; p++) {
			int v = pal[p];
			this.writeBuf[this.writePos++] = (byte) (v >>> 24);
			this.writeBuf[this.writePos++] = (byte) (v >>> 16);
			this.writeBuf[this.writePos++] = (byte) (v >>> 8);
			this.writeBuf[this.writePos++] = (byte) v;
		}

		writeByteRle(idxs);
	}

	private void writeByteRle(final byte[] arr) {
		int i = 0;
		while (i < 256) {
			byte val = arr[i];
			int run = 1;
			while (i + run < 256 && run < 128 && arr[i + run] == val) {
				run++;
			}
			if (run >= 3) {
				writeByte(run - 1); // repeat run
				writeByte(val & 0xFF);
				i += run;
			} else {
				int litStart = i;
				int lit = 1;
				while (litStart + lit < 256 && lit < 128) {
					int next = litStart + lit;
					if (next + 2 < 256 && arr[next] == arr[next + 1] && arr[next] == arr[next + 2]) {
						break;
					}
					lit++;
				}
				writeByte(0x80 | (lit - 1)); // literal run
				ensureCapacity(lit);
				System.arraycopy(arr, litStart, this.writeBuf, this.writePos, lit);
				this.writePos += lit;
				i = litStart + lit;
			}
		}
	}

	private static boolean readByteRle(final byte[] b, final int[] pos, final byte[] out) {
		int idx = 0;
		while (idx < 256) {
			if (pos[0] >= b.length) {
				return false;
			}
			int hdr = b[pos[0]++] & 0xFF;
			int len = (hdr & 0x7F) + 1;
			if (idx + len > 256) {
				return false;
			}
			if ((hdr & 0x80) == 0) {
				if (pos[0] >= b.length) {
					return false;
				}
				byte val = b[pos[0]++];
				for (int k = 0; k < len; k++) {
					out[idx++] = val;
				}
			} else {
				if (pos[0] + len > b.length) {
					return false;
				}
				System.arraycopy(b, pos[0], out, idx, len);
				pos[0] += len;
				idx += len;
			}
		}
		return true;
	}

	private static int readByte(final byte[] b, final int[] pos) {
		return b[pos[0]++];
	}

	private static short readShort(final byte[] b, final int[] pos) {
		int p = pos[0];
		pos[0] = p + 2;
		return (short) (((b[p] & 0xFF) << 8) | (b[p + 1] & 0xFF));
	}

	private static int readInt(final byte[] b, final int[] pos) {
		int p = pos[0];
		pos[0] = p + 4;
		return ((b[p] & 0xFF) << 24)
			| ((b[p + 1] & 0xFF) << 16)
			| ((b[p + 2] & 0xFF) << 8)
			| (b[p + 3] & 0xFF);
	}

	private static boolean readShortRle(final byte[] b, final int[] pos, final short[] out) {
		int idx = 0;
		while (idx < 256) {
			if (pos[0] >= b.length) {
				return false;
			}
			int hdr = b[pos[0]++] & 0xFF;
			int len = (hdr & 0x7F) + 1;
			if (idx + len > 256) {
				return false;
			}
			if ((hdr & 0x80) == 0) {
				if (pos[0] + 2 > b.length) {
					return false;
				}
				short val = readShort(b, pos);
				for (int k = 0; k < len; k++) {
					out[idx++] = val;
				}
			} else {
				if (pos[0] + len * 2 > b.length) {
					return false;
				}
				for (int k = 0; k < len; k++) {
					out[idx++] = readShort(b, pos);
				}
			}
		}
		return true;
	}

	private boolean readColorLightRle(final byte[] b, final int[] pos, final int[] out) {
		if (pos[0] + 2 > b.length) {
			return false;
		}
		int palSize = readShort(b, pos) & 0xFFFF;
		if (palSize == 0) {
			if (pos[0] + 1024 > b.length) {
				return false;
			}
			for (int i = 0; i < 256; i++) {
				out[i] = readInt(b, pos);
			}
			return true;
		}
		if (palSize > 256 || pos[0] + palSize * 4 > b.length) {
			return false;
		}
		int[] pal = this.paletteScratch;
		for (int p = 0; p < palSize; p++) {
			pal[p] = readInt(b, pos);
		}
		int idx = 0;
		while (idx < 256) {
			if (pos[0] >= b.length) {
				return false;
			}
			int hdr = b[pos[0]++] & 0xFF;
			int len = (hdr & 0x7F) + 1;
			if (idx + len > 256) {
				return false;
			}
			if ((hdr & 0x80) == 0) {
				if (pos[0] >= b.length) {
					return false;
				}
				int pIdx = b[pos[0]++] & 0xFF;
				if (pIdx >= palSize) {
					return false;
				}
				int val = pal[pIdx];
				for (int k = 0; k < len; k++) {
					out[idx++] = val;
				}
			} else {
				if (pos[0] + len > b.length) {
					return false;
				}
				for (int k = 0; k < len; k++) {
					int pIdx = b[pos[0]++] & 0xFF;
					if (pIdx >= palSize) {
						return false;
					}
					out[idx++] = pal[pIdx];
				}
			}
		}
		return true;
	}

	private static long parseRegionFileName(final @Nullable String name) {
		if (name == null || !name.startsWith("r.") || !name.endsWith(".wlod")) {
			return Long.MIN_VALUE;
		}
		int dot2 = name.indexOf('.', 2);
		int dot3 = name.length() - 5;
		if (dot2 <= 2 || dot2 >= dot3 - 1) {
			return Long.MIN_VALUE;
		}
		try {
			int rx = Integer.parseInt(name.substring(2, dot2));
			int rz = Integer.parseInt(name.substring(dot2 + 1, dot3));
			return ChunkPos.pack(rx, rz);
		} catch (NumberFormatException ignored) {
			return Long.MIN_VALUE;
		}
	}

	private static String sanitizeKey(final @Nullable String raw, final String fallback) {
		if (raw == null || raw.isEmpty()) {
			return fallback;
		}
		StringBuilder sb = new StringBuilder(Math.min(64, raw.length()));
		for (int i = 0; i < raw.length() && sb.length() < 64; i++) {
			char c = raw.charAt(i);
			if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
				|| c == '_' || c == '-' || c == '.') {
				sb.append(c);
			} else {
				sb.append('_');
			}
		}
		String s = sb.toString();
		while (s.contains("..")) {
			s = s.replace("..", "_");
		}
		return s.isEmpty() ? fallback : s;
	}
}
