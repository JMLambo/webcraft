package net.minecraft.client.web.lod;

import com.mojang.blaze3d.systems.RenderSystem;
import com.mojang.renderpearl.api.commands.RenderPass;
import it.unimi.dsi.fastutil.longs.Long2ObjectOpenHashMap;
import it.unimi.dsi.fastutil.longs.LongArrayFIFOQueue;
import it.unimi.dsi.fastutil.longs.LongOpenHashSet;
import it.unimi.dsi.fastutil.objects.ObjectIterator;
import java.util.Arrays;
import net.minecraft.client.Camera;
import net.minecraft.client.Minecraft;
import net.minecraft.client.color.block.BlockColors;
import net.minecraft.client.color.block.BlockTintSource;
import net.minecraft.client.gui.screens.LevelLoadingScreen;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.renderer.BiomeColors;
import net.minecraft.client.renderer.ViewArea;
import net.minecraft.client.renderer.chunk.CompiledSectionMesh;
import net.minecraft.client.renderer.fog.FogData;
import net.minecraft.client.renderer.state.level.CameraRenderState;
import net.minecraft.client.web.WebWorkerLifecycle;
import net.minecraft.client.web.shaderpack.ShaderBlockIds;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Holder;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.LightLayer;
import net.minecraft.world.level.biome.Biome;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.level.lighting.LayerLightEventListener;
import net.minecraft.world.level.lighting.LevelLightEngine;
import net.minecraft.world.level.material.Fluid;
import net.minecraft.world.level.material.FluidState;
import net.minecraft.world.level.material.Fluids;
import net.minecraft.world.level.material.FogType;
import net.minecraft.world.level.material.MapColor;
import net.minecraft.world.phys.Vec3;
import org.joml.Matrix4fc;
import org.jspecify.annotations.Nullable;
import org.teavm.jso.JSBody;

/**
 * Native WasmGC Distant-Horizons-style Level-of-Detail (LOD) Engine for Webcraft 26.3.
 *
 * <p>Architecture:
 * <ol>
 *   <li><b>Surface + Water-Depth Capture</b>: Extracts compact multi-mip (16x16 / 8x8 / 4x4 / 2x2)
 *       surface summaries as chunks load/update into a bounded spatial cache covering 64-128+ chunks
 *       beyond vanilla render distance, using reusable scratch positions with zero hot-loop allocations.</li>
 *   <li><b>Offline Persistence ({@link WebLodStorage})</b>: Persists compact binary RLE + palette
 *       region files under {@code /config/weblod/<world>/<dim>/} via {@code WebSaves} so explored
 *       horizons survive reloads 100% offline in {@code file://} HTML builds.</li>
 *   <li><b>Greedy-Merged Mesher ({@link WebLodMesher})</b>: Rebuilds at most 6 4x4-chunk LOD regions
 *       per frame (prioritized nearest-first) with directional shading, seamless cross-region cliff
 *       skirts, water-depth translucency, and clean vanilla render-distance handoff.</li>
 *   <li><b>Native WebGPU + WebGL2 Renderer ({@link WebLodRenderer})</b>: Renders directly inside
 *       {@code LevelRenderer.addMainPass} via pre-baked {@code SOLID_TERRAIN} / {@code TRANSLUCENT_TERRAIN}
 *       sharing the live Reversed-Z depth buffer and smooth horizon fog.</li>
 * </ol>
 *
 * <p><b>Zero overhead when disabled</b>: all entry points exit immediately on a single static
 * boolean check ({@link #enabled}) without allocating caches or GPU resources.
 */
public final class WebLodEngine {
	public static final short EMPTY_Y = WebLodChunkData.EMPTY_Y;
	public static final int DEFAULT_LOD_DISTANCE_CHUNKS = 64;
	public static final int DESKTOP_FIRST_ENABLE_LOD_CHUNKS = 48;
	public static final int LOW_END_DEFAULT_LOD_DISTANCE_CHUNKS = 32;
	public static final int MIN_VANILLA_RENDER_DISTANCE = 2;
	public static final int MIN_LOD_DISTANCE_CHUNKS = 16;
	public static final int MAX_LOD_DISTANCE_CHUNKS = 256;
	public static final int MAX_REAL_CHUNKS_DESKTOP = 12;
	public static final int MAX_REAL_CHUNKS_LOW_END = 8;

	static final String STORAGE_KEY_DIST = "webcraft.lod.dist";
	static final String STORAGE_KEY_GEN = "webcraft.lod.gen";
	static final String STORAGE_KEY_AUTO_BUMPED = "webcraft.lod.autoRd";

	/**
	 * Optional callback registered by the worker transport layer ({@code CH_LOD}) so
	 * {@link WebLodEngine} can request seed-accurate background distant-terrain sampling without
	 * coupling directly to worker transport classes.
	 */
	public interface ProceduralRequestHook {
		void onRequest(boolean enabled, int epoch, String dimKey, int camCx, int camCz, int vanillaRd, int lodDist, boolean lowEnd);
	}

	static final int MAX_CACHED_CHUNKS_DESKTOP = 12288;
	static final int MAX_CACHED_CHUNKS_DESKTOP_FAR = 220000;
	static final int MAX_CACHED_CHUNKS_LOW_END = 3072;
	static final int MAX_CACHED_CHUNKS_LOW_END_FAR = 65536;
	static final int MAX_CAPTURES_DESKTOP = 4;
	static final int MAX_CAPTURES_BURST_DESKTOP = 8;
	static final int MAX_CAPTURES_LOW_END = 1;
	static final int MAX_CAPTURES_BURST_LOW_END = 2;
	static final int MAX_MESH_BUILDS_DESKTOP = 6;
	static final int MAX_MESH_BUILDS_LOW_END = 1;
	static final int MAX_MESH_BUILDS_LOW_END_WARMUP = 2;
	static final int MAX_SCAN_SLOTS_DESKTOP = 48;
	static final int MAX_SCAN_SLOTS_LOW_END = 16;
	static final int MAX_WATER_DEPTH_SCAN_DESKTOP = 48;
	static final int MAX_WATER_DEPTH_SCAN_LOW_END = 20;
	static final long FRAME_WORK_BUDGET_NS_DESKTOP = 3_500_000L; // 3.5 ms hard cap
	static final long FRAME_WORK_BUDGET_NS_LOW_END = 1_500_000L; // 1.5 ms hard cap (Chromebook)
	private static final long DISK_IO_BUDGET_CUTOFF_NS = 1_500_000L;
	static final int DISK_IO_STARVATION_FRAMES = 15;

	private static final int RECAPTURE_INTERVAL_DESKTOP = 20;
	private static final int RECAPTURE_INTERVAL_LOW_END = 40;
	private static final int RECAPTURE_AGE_DESKTOP = 600;
	private static final int RECAPTURE_AGE_LOW_END = 900;
	private static final int LIGHT_RECAPTURE_DELAY_FRAMES = 30;
	private static final int MAX_EMERGENCY_UNLOAD_CAPTURES_DESKTOP = 6;
	private static final int MAX_EMERGENCY_UNLOAD_CAPTURES_LOW_END = 2;
	private static final int MAX_CAPTURE_QUEUE = 4096;
	private static final int DEFAULT_WATER_RGB = 0x3F76E4;
	private static final int LAVA_RGB = 0xE85A14;
	// Match vanilla grayscale texture average luminance so biome-tinted LODs blend seamlessly at border
	private static final int GRASS_TEX_LUMA_256 = 220;   // ~0.86 (grass_block_top.png)
	private static final int FOLIAGE_TEX_LUMA_256 = 188; // ~0.73 (leaves)
	private static final int WATER_TEX_LUMA_256 = 212;   // ~0.83 (water_still.png)

	private static volatile boolean enabled;
	private static volatile int lodDistanceChunks = DEFAULT_LOD_DISTANCE_CHUNKS;
	private static volatile boolean proceduralGenEnabled = true;
	private static volatile boolean vanillaSliderSynced;
	private static volatile int syncedEffectiveVanillaChunks = 8;
	private static int lastSyncedSliderRd = -1;
	private static int lastSyncedEffectiveRd = -1;
	private static boolean lodDistanceUserSet;
	private static boolean settingsLoaded;
	private static boolean autoBumpChecked;
	// Cached Chromebook / low-end device flag: -1 = unknown, 0 = desktop, 1 = low-end
	private static byte cachedLowEnd = -1;
	// Test-only override: -1 = auto, 0 = force desktop, 1 = force low-end
	private static byte testLowEndOverride = -1;
	static @Nullable SettingsStorageBackend testStorageBackend;

	interface SettingsStorageBackend {
		String get(String key);
		void set(String key, String value);
		void remove(String key);
	}

	// Lazily allocated engine state (zero memory footprint when never enabled)
	private static @Nullable Long2ObjectOpenHashMap<WebLodChunkData> chunkCache;
	private static @Nullable Long2ObjectOpenHashMap<WebLodMesher.LodRegionMesh> regionMeshes;
	private static @Nullable LongArrayFIFOQueue captureQueue;
	private static @Nullable LongOpenHashSet captureQueueSet;
	private static @Nullable LongArrayFIFOQueue lightRecaptureQueue;
	private static @Nullable LongOpenHashSet lightRecaptureSet;
	private static @Nullable WebLodStorage storage;
	private static @Nullable WebLodMesher mesher;
	private static @Nullable WebLodRenderer renderer;
	private static WebLodMaterials.@Nullable AtlasUvCache atlasUvCache;
	private static @Nullable ProceduralRequestHook proceduralRequestHook;

	// Reusable scratch objects (zero hot-loop allocations)
	private static BlockPos.@Nullable MutableBlockPos scratchPos;
	private static BlockPos.@Nullable MutableBlockPos scratchLightPos;
	private static WebLodMesher.LodRegionMesh[] dirtyBuildScratch = new WebLodMesher.LodRegionMesh[16];
	private static int[] dirtyBuildDistScratch = new int[16];

	// Dense O(1) region lists (zero per-frame HashMap iterator allocs & O(dirty) meshing pickup)
	private static WebLodMesher.LodRegionMesh[] nonEmptyRegions = new WebLodMesher.LodRegionMesh[256];
	private static int nonEmptyRegionCount;
	private static WebLodMesher.LodRegionMesh[] dirtyRegions = new WebLodMesher.LodRegionMesh[256];
	private static int dirtyRegionCount;

	// Reusable per-chunk 2x2 biome tint caches (8x8 = 64 cells; 4x fewer BiomeColors kernel calls)
	private static final int[] waterTintGen64 = new int[64];
	private static final int[] waterTintRgb64 = new int[64];
	private static final int[] solidTintGen64 = new int[64];
	private static final int[] solidTintRgb64 = new int[64];
	private static final @Nullable BlockState[] solidTintState64 = new BlockState[64];
	private static final int[] canopyTintGen64 = new int[64];
	private static final int[] canopyTintRgb64 = new int[64];
	private static final @Nullable BlockState[] canopyTintState64 = new BlockState[64];
	private static int captureTintEpoch;

	// Active world/dimension session & camera tracking
	private static @Nullable ClientLevel activeLevel;
	private static String activeSessionKey = "";
	private static String activeDimKey = "";
	private static int sessionEpoch;
	private static int frameIndex;
	private static int lastCamChunkX = Integer.MIN_VALUE;
	private static int lastCamChunkZ = Integer.MIN_VALUE;
	private static int lastVanillaRd = -1;
	private static int lastLodDist = -1;
	private static int lastVanillaMeshSeq = Integer.MIN_VALUE;
	private static int lastNearMaskRefreshFrame = -100;
	private static boolean lastShaderTagged;
	private static int lastShaderBlockVersion = -1;
	private static final WebLodStorage.RegionLoadedCallback ON_DISK_CHUNK_RESTORED = (rcx, rcz) -> {
		ensureRegionExistsForChunk(rcx, rcz);
		markRegionDirtyForChunk(rcx, rcz, true);
	};
	private static int scanCursor;
	private static int scanCenterCx = Integer.MIN_VALUE;
	private static int scanCenterCz = Integer.MIN_VALUE;
	private static int refreshCursor;
	private static int diskIoStarvedFrames;
	private static int lastEmergencyFlushFrame = -DISK_IO_STARVATION_FRAMES;
	private static int emergencyUnloadCapturesThisFrame;
	private static long totalChunksCaptured;
	private static long totalProceduralAccepted;
	private static long totalRegionsBuilt;

	// Procedural worker sync deduplication state
	private static boolean lastReqSent;
	private static boolean lastReqEnabled;
	private static int lastReqEpoch;
	private static String lastReqDimKey = "";
	private static int lastReqCamCx = Integer.MIN_VALUE;
	private static int lastReqCamCz = Integer.MIN_VALUE;
	private static int lastReqVanillaRd = -1;
	private static int lastReqLodDist = -1;
	private static boolean lastReqLowEnd;

	// Diagnostic telemetry (replaces silent error swallowing)
	private static int errorCount;
	private static String lastError = "";

	private WebLodEngine() {
	}

	@JSBody(script = "try {"
		+ " if (typeof window !== 'undefined' && typeof window.__minecraftWebWeakGpu === 'function' && window.__minecraftWebWeakGpu()) { return 1; }"
		+ " if (typeof navigator !== 'undefined') {"
		+ "  var ua = navigator.userAgent || '';"
		+ "  if (/\\bCrOS\\b/.test(ua)) { return 1; }"
		+ "  if (navigator.deviceMemory > 0 && navigator.deviceMemory <= 4) { return 1; }"
		+ "  if (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4) { return 1; }"
		+ " }"
		+ " if (typeof window !== 'undefined' && window.__minecraftWebWeakGpuReady === false) { return -1; }"
		+ "} catch (e) {}"
		+ "return 0;")
	private static native int jsDetectLowEndState();

	@JSBody(params = {"key"}, script = "try {"
		+ " if (typeof window !== 'undefined' && window.localStorage) {"
		+ "  var v = window.localStorage.getItem(key);"
		+ "  return v === null || v === undefined ? '' : String(v);"
		+ " }"
		+ "} catch (e) {}"
		+ "return '';")
	private static native String jsStorageGet(String key);

	@JSBody(params = {"key", "val"}, script = "try {"
		+ " if (typeof window !== 'undefined' && window.localStorage) {"
		+ "  window.localStorage.setItem(key, val);"
		+ " }"
		+ "} catch (e) {}")
	private static native void jsStorageSet(String key, String val);

	@JSBody(params = {"key"}, script = "try {"
		+ " if (typeof window !== 'undefined' && window.localStorage) {"
		+ "  window.localStorage.removeItem(key);"
		+ " }"
		+ "} catch (e) {}")
	private static native void jsStorageRemove(String key);

	private static String storageGet(final String key) {
		SettingsStorageBackend test = testStorageBackend;
		if (test != null) {
			String v = test.get(key);
			return v == null ? "" : v;
		}
		try {
			String v = jsStorageGet(key);
			return v == null ? "" : v;
		} catch (Throwable ignored) {
			return "";
		}
	}

	private static void storageSet(final String key, final String val) {
		SettingsStorageBackend test = testStorageBackend;
		if (test != null) {
			test.set(key, val);
			return;
		}
		try {
			jsStorageSet(key, val);
		} catch (Throwable ignored) {
		}
	}

	private static void storageRemove(final String key) {
		SettingsStorageBackend test = testStorageBackend;
		if (test != null) {
			test.remove(key);
			return;
		}
		try {
			jsStorageRemove(key);
		} catch (Throwable ignored) {
		}
	}

	private static void ensureSettingsLoaded() {
		if (settingsLoaded) {
			return;
		}
		settingsLoaded = true;
		// Minecraft's normal Options.renderDistance slider is the single source of truth for distance.
		// Purge any stale legacy webcraft.lod.dist (e.g. 256 from older builds) so LOD never defaults to 256.
		storageRemove(STORAGE_KEY_DIST);
		String rawGen = storageGet(STORAGE_KEY_GEN);
		if (!rawGen.isEmpty()) {
			String t = rawGen.trim();
			if ("0".equals(t) || "false".equalsIgnoreCase(t)) {
				proceduralGenEnabled = false;
			} else if ("1".equals(t) || "true".equalsIgnoreCase(t)) {
				proceduralGenEnabled = true;
			}
		}
	}

	/**
	 * Cached low-end / Chromebook detector ({@code CrOS}, {@code cores <= 4}, {@code deviceMemory <= 4},
	 * or {@code __minecraftWebWeakGpu()}). Waits for {@code __minecraftWebWeakGpuReady} before caching
	 * {@code false}; zero WasmGC-&gt;JS crossings per frame once resolved.
	 */
	static boolean isLowEndDevice() {
		byte ov = testLowEndOverride;
		if (ov >= 0) {
			return ov != 0;
		}
		byte c = cachedLowEnd;
		if (c >= 0) {
			return c != 0;
		}
		int state = 0;
		try {
			state = jsDetectLowEndState();
		} catch (Throwable ignored) {
			state = 0;
		}
		if (state > 0) {
			cachedLowEnd = 1;
			return true;
		}
		if (state < 0) {
			// GPU probe still pending — do not lock in false yet
			return false;
		}
		// Cache false once GPU probe / RenderSystem device is live
		boolean deviceReady = false;
		try {
			deviceReady = RenderSystem.tryGetDevice() != null;
		} catch (Throwable ignored) {
		}
		if (deviceReady) {
			cachedLowEnd = 0;
		}
		return false;
	}

	public static boolean isLowEndProfile() {
		return isLowEndDevice();
	}

	static void setLowEndOverrideForTest(final int overrideState) {
		testLowEndOverride = (byte) overrideState;
		cachedLowEnd = -1;
	}

	static void resetDistanceUserSetForTest() {
		settingsLoaded = false;
		autoBumpChecked = false;
		lodDistanceUserSet = false;
		vanillaSliderSynced = false;
		syncedEffectiveVanillaChunks = 8;
		lastSyncedSliderRd = -1;
		lastSyncedEffectiveRd = -1;
		lodDistanceChunks = DEFAULT_LOD_DISTANCE_CHUNKS;
		proceduralGenEnabled = true;
		lastLodDist = -1;
		lastReqSent = false;
	}

	static void simulateReloadSettingsForTest() {
		settingsLoaded = false;
		lodDistanceUserSet = false;
		vanillaSliderSynced = false;
		syncedEffectiveVanillaChunks = 8;
		lastSyncedSliderRd = -1;
		lastSyncedEffectiveRd = -1;
		lodDistanceChunks = DEFAULT_LOD_DISTANCE_CHUNKS;
		proceduralGenEnabled = true;
		lastLodDist = -1;
	}

	static void setActiveDimKeyForTest(final String dimKey) {
		activeDimKey = dimKey == null ? "" : dimKey;
		sessionEpoch++;
		lastReqSent = false;
	}

	static void clearErrorsForTest() {
		errorCount = 0;
		lastError = "";
	}

	static @Nullable Long2ObjectOpenHashMap<WebLodChunkData> getChunkCacheForTest() {
		return chunkCache;
	}

	static void pushProceduralRequestForTest(
		final int camCx,
		final int camCz,
		final int vanillaRd,
		final int lodDist,
		final boolean lowEnd
	) {
		lastCamChunkX = camCx;
		lastCamChunkZ = camCz;
		pushProceduralRequestIfNeeded(camCx, camCz, vanillaRd, lodDist, lowEnd);
	}

	static int maxCachedChunks(final boolean lowEnd) {
		return lowEnd ? MAX_CACHED_CHUNKS_LOW_END : MAX_CACHED_CHUNKS_DESKTOP;
	}

	static int maxCachedChunks(final boolean lowEnd, final int lodDist) {
		if (lowEnd) {
			if (lodDist <= LOW_END_DEFAULT_LOD_DISTANCE_CHUNKS) {
				return MAX_CACHED_CHUNKS_LOW_END;
			}
			long circle = (long) Math.ceil(3.2 * lodDist * lodDist);
			return (int) Math.min(MAX_CACHED_CHUNKS_LOW_END_FAR, Math.max(MAX_CACHED_CHUNKS_LOW_END, circle));
		}
		if (lodDist <= DEFAULT_LOD_DISTANCE_CHUNKS) {
			return MAX_CACHED_CHUNKS_DESKTOP;
		}
		long circle = (long) Math.ceil(3.2 * lodDist * lodDist);
		return (int) Math.min(MAX_CACHED_CHUNKS_DESKTOP_FAR, Math.max(MAX_CACHED_CHUNKS_DESKTOP, circle));
	}

	static int maxCapturesPerFrame(final boolean lowEnd, final int queueSize) {
		if (lowEnd) {
			return queueSize > 24 ? MAX_CAPTURES_BURST_LOW_END : MAX_CAPTURES_LOW_END;
		}
		return queueSize > 24 ? MAX_CAPTURES_BURST_DESKTOP : MAX_CAPTURES_DESKTOP;
	}

	static int maxMeshBuildsPerFrame(final boolean lowEnd, final long regionsBuiltSoFar) {
		if (lowEnd) {
			return regionsBuiltSoFar < 16L ? MAX_MESH_BUILDS_LOW_END_WARMUP : MAX_MESH_BUILDS_LOW_END;
		}
		return MAX_MESH_BUILDS_DESKTOP;
	}

	static long frameWorkBudgetNs(final boolean lowEnd) {
		return lowEnd ? FRAME_WORK_BUDGET_NS_LOW_END : FRAME_WORK_BUDGET_NS_DESKTOP;
	}

	private static void applyDefaultDistanceForProfile(final boolean lowEnd) {
		if (!lodDistanceUserSet && lowEnd && lodDistanceChunks == DEFAULT_LOD_DISTANCE_CHUNKS) {
			lodDistanceChunks = LOW_END_DEFAULT_LOD_DISTANCE_CHUNKS;
			lastLodDist = -1;
		}
	}

	// ---- Public Configuration & Telemetry API ----

	public static void setProceduralRequestHook(final @Nullable ProceduralRequestHook hook) {
		proceduralRequestHook = hook;
		lastReqSent = false;
		if (hook != null && enabled && !activeDimKey.isEmpty() && lastCamChunkX != Integer.MIN_VALUE) {
			pushProceduralRequestIfNeeded(
				lastCamChunkX,
				lastCamChunkZ,
				lastVanillaRd > 0 ? lastVanillaRd : 4,
				lodDistanceChunks,
				isLowEndDevice()
			);
		}
	}

	/**
	 * Maximum real (server + {@code ClientChunkCache}) render distance when native LOD is enabled.
	 * Vanilla {@code Options.renderDistance} slides up to {@value #MAX_LOD_DISTANCE_CHUNKS} chunks
	 * while real loaded chunks stay capped to this safe memory/CPU budget.
	 */
	public static int maxRealChunksForVanilla() {
		return isLowEndDevice() ? MAX_REAL_CHUNKS_LOW_END : MAX_REAL_CHUNKS_DESKTOP;
	}

	/**
	 * Synchronizes LOD distance directly from Minecraft's normal vanilla Render Distance slider.
	 *
	 * <p>When {@code totalSliderChunks <= effectiveVanillaChunks}, LOD renders zero extra chunks
	 * beyond {@code totalSliderChunks} and pauses background procedural sampling while keeping
	 * explored chunks cached. When {@code totalSliderChunks > effectiveVanillaChunks}, LOD renders
	 * seamlessly from {@code effectiveVanillaChunks} out to {@code totalSliderChunks}.
	 */
	public static void syncFromVanillaRenderDistance(final int totalSliderChunks, final int effectiveVanillaChunks) {
		ensureSettingsLoaded();
		int clampedTotal = Math.max(MIN_VANILLA_RENDER_DISTANCE, Math.min(MAX_LOD_DISTANCE_CHUNKS, totalSliderChunks));
		int clampedEffective = Math.max(MIN_VANILLA_RENDER_DISTANCE, Math.min(clampedTotal, effectiveVanillaChunks));
		vanillaSliderSynced = true;
		lodDistanceUserSet = true;
		lastSyncedSliderRd = clampedTotal;
		lastSyncedEffectiveRd = clampedEffective;
		syncedEffectiveVanillaChunks = clampedEffective;

		boolean changed = (lodDistanceChunks != clampedTotal);
		lodDistanceChunks = clampedTotal;
		if (changed) {
			lastLodDist = -1;
			lastReqSent = false;
		}
		if (!enabled) {
			return;
		}
		if (clampedTotal <= clampedEffective) {
			if (renderer != null) {
				renderer.clearPreparedFrame();
			}
			pushProceduralDisable();
		} else if (changed && proceduralGenEnabled && !activeDimKey.isEmpty() && lastCamChunkX != Integer.MIN_VALUE) {
			pushProceduralRequestIfNeeded(
				lastCamChunkX,
				lastCamChunkZ,
				clampedEffective,
				clampedTotal,
				isLowEndDevice()
			);
		}
	}

	static boolean isLodRenderingActiveForCurrentDistance(final int totalDist, final int effectiveVanillaRd) {
		return totalDist > effectiveVanillaRd;
	}

	private static void syncFromMinecraftOptions(final @Nullable Minecraft mc, final boolean force) {
		if (mc == null || mc.options == null) {
			return;
		}
		try {
			if (mc.options.renderDistance() == null) {
				return;
			}
			Integer sliderVal = mc.options.renderDistance().get();
			if (sliderVal == null) {
				return;
			}
			int sliderRd = sliderVal.intValue();
			int effRd = Math.max(MIN_VANILLA_RENDER_DISTANCE, mc.options.getEffectiveRenderDistance());
			if (force || !vanillaSliderSynced || sliderRd != lastSyncedSliderRd || effRd != lastSyncedEffectiveRd) {
				syncFromVanillaRenderDistance(sliderRd, effRd);
			}
		} catch (Throwable ignored) {
		}
	}

	public static boolean isEnabled() {
		return enabled;
	}

	static int computeFirstEnableSliderBump(
		final int currentSliderRd,
		final int maxRealChunks,
		final boolean lowEnd,
		final boolean alreadyAutoBumped
	) {
		if (alreadyAutoBumped || currentSliderRd > maxRealChunks) {
			return currentSliderRd;
		}
		return lowEnd ? LOW_END_DEFAULT_LOD_DISTANCE_CHUNKS : DESKTOP_FIRST_ENABLE_LOD_CHUNKS;
	}

	private static void maybeBumpSliderOnFirstEnable(final @Nullable Minecraft mc, final boolean lowEnd) {
		if (autoBumpChecked) {
			return;
		}
		if ("1".equals(storageGet(STORAGE_KEY_AUTO_BUMPED))) {
			autoBumpChecked = true;
			return;
		}
		if (mc == null || mc.options == null) {
			return;
		}
		try {
			if (mc.options.renderDistance() == null) {
				return;
			}
			Integer curVal = mc.options.renderDistance().get();
			if (curVal == null) {
				return;
			}
			int curRd = curVal.intValue();
			int realCap = maxRealChunksForVanilla();
			int bumped = computeFirstEnableSliderBump(curRd, realCap, lowEnd, false);
			if (bumped != curRd) {
				// Unlock DynamicRenderDistanceRange up to 256 BEFORE set() so vanillaMax (16/32) never drops the bump!
				mc.options.web263SyncLodRenderDistance(true, realCap);
				mc.options.renderDistance().set(bumped);
				Integer afterVal = mc.options.renderDistance().get();
				if (afterVal != null && afterVal.intValue() == bumped) {
					mc.options.save();
					storageSet(STORAGE_KEY_AUTO_BUMPED, "1");
					autoBumpChecked = true;
				}
			} else {
				storageSet(STORAGE_KEY_AUTO_BUMPED, "1");
				autoBumpChecked = true;
			}
		} catch (Throwable ignored) {
		}
	}

	public static void setEnabled(final boolean enable) {
		if (enabled == enable) {
			return;
		}
		enabled = enable;
		if (enable) {
			ensureInitialized();
			ensureSettingsLoaded();
			final boolean lowEnd = isLowEndDevice();
			Minecraft mc = Minecraft.getInstance();
			maybeBumpSliderOnFirstEnable(mc, lowEnd);
			syncFromMinecraftOptions(mc, true);
			applyDefaultDistanceForProfile(lowEnd);
			lastReqSent = false;
			if (mc != null && mc.level != null) {
				syncWorldSession(mc.level);
				resetLoadedChunkScan();
			}
		} else {
			shutdownSession(true);
		}
	}

	public static int getLodDistanceChunks() {
		ensureSettingsLoaded();
		applyDefaultDistanceForProfile(isLowEndDevice());
		return lodDistanceChunks;
	}

	public static void setLodDistanceChunks(final int chunks) {
		ensureSettingsLoaded();
		lodDistanceUserSet = true;
		int clamped = Math.max(MIN_VANILLA_RENDER_DISTANCE, Math.min(MAX_LOD_DISTANCE_CHUNKS, chunks));
		if (lodDistanceChunks != clamped) {
			lodDistanceChunks = clamped;
			lastLodDist = -1; // Triggers clean ring update on next frame
			lastReqSent = false;
			if (enabled) {
				int effRd = lastVanillaRd > 0 ? lastVanillaRd : syncedEffectiveVanillaChunks;
				if (clamped <= effRd) {
					if (renderer != null) {
						renderer.clearPreparedFrame();
					}
					pushProceduralDisable();
				} else if (proceduralGenEnabled && !activeDimKey.isEmpty() && lastCamChunkX != Integer.MIN_VALUE) {
					pushProceduralRequestIfNeeded(
						lastCamChunkX,
						lastCamChunkZ,
						effRd,
						lodDistanceChunks,
						isLowEndDevice()
					);
				}
			}
		}
	}

	public static boolean isProceduralGenEnabled() {
		ensureSettingsLoaded();
		return proceduralGenEnabled;
	}

	public static void setProceduralGenEnabled(final boolean enable) {
		ensureSettingsLoaded();
		storageSet(STORAGE_KEY_GEN, enable ? "1" : "0");
		if (proceduralGenEnabled != enable) {
			proceduralGenEnabled = enable;
			if (!enable) {
				pushProceduralDisable();
			} else {
				lastReqSent = false;
				if (enabled && !activeDimKey.isEmpty() && lastCamChunkX != Integer.MIN_VALUE) {
					pushProceduralRequestIfNeeded(
						lastCamChunkX,
						lastCamChunkZ,
						lastVanillaRd > 0 ? lastVanillaRd : syncedEffectiveVanillaChunks,
						lodDistanceChunks,
						isLowEndDevice()
					);
				}
			}
		}
	}

	public static void resetConfigToDefaults() {
		settingsLoaded = true;
		autoBumpChecked = false;
		lodDistanceUserSet = false;
		vanillaSliderSynced = false;
		lastSyncedSliderRd = -1;
		lastSyncedEffectiveRd = -1;
		storageRemove(STORAGE_KEY_DIST);
		storageRemove(STORAGE_KEY_GEN);
		storageRemove(STORAGE_KEY_AUTO_BUMPED);
		boolean lowEnd = isLowEndDevice();
		int defDist = lowEnd ? LOW_END_DEFAULT_LOD_DISTANCE_CHUNKS : DEFAULT_LOD_DISTANCE_CHUNKS;
		lodDistanceChunks = defDist;
		proceduralGenEnabled = true;
		lastLodDist = -1;
		lastReqSent = false;
		if (enabled && !activeDimKey.isEmpty() && lastCamChunkX != Integer.MIN_VALUE) {
			pushProceduralRequestIfNeeded(
				lastCamChunkX,
				lastCamChunkZ,
				lastVanillaRd > 0 ? lastVanillaRd : syncedEffectiveVanillaChunks,
				lodDistanceChunks,
				lowEnd
			);
		}
	}

	public static String getStatsSummary() {
		if (!enabled) {
			return "LOD Off";
		}
		int chunks = chunkCache != null ? chunkCache.size() : 0;
		if (vanillaSliderSynced && !isLodRenderingActiveForCurrentDistance(lodDistanceChunks, syncedEffectiveVanillaChunks)) {
			return "LOD standby (" + lodDistanceChunks + "ch <= vanilla " + syncedEffectiveVanillaChunks + "ch) | "
				+ chunks + " cached";
		}
		int regions = regionMeshes != null ? regionMeshes.size() : 0;
		int drawn = renderer != null ? renderer.lastRegionsDrawn : 0;
		int quads = renderer != null ? (renderer.lastOpaqueQuadsDrawn + renderer.lastWaterQuadsDrawn) : 0;
		int pending = captureQueue != null ? captureQueue.size() : 0;
		boolean shadersSkip = renderer != null && renderer.lastSkippedByShaders;
		String quadStr = quads >= 1000 ? ((quads / 100) / 10.0F) + "k" : Integer.toString(quads);
		return "LOD " + lodDistanceChunks + "ch | " + chunks + " chunks | "
			+ drawn + "/" + regions + " reg | " + quadStr + " quads"
			+ (pending > 0 ? " (+" + pending + "q)" : "")
			+ (shadersSkip ? " [paused: shaders]" : "");
	}

	public static String getStatsJson() {
		int chunks = 0;
		int realChunks = 0;
		int proceduralChunks = 0;
		if (chunkCache != null) {
			chunks = chunkCache.size();
			ObjectIterator<WebLodChunkData> it = chunkCache.values().iterator();
			while (it.hasNext()) {
				WebLodChunkData d = it.next();
				if (d != null && d.isProcedural) {
					proceduralChunks++;
				} else {
					realChunks++;
				}
			}
		}
		int regions = regionMeshes != null ? regionMeshes.size() : 0;
		int drawn = renderer != null ? renderer.lastRegionsDrawn : 0;
		int atlasDrawn = renderer != null ? renderer.lastAtlasRegionsDrawn : 0;
		boolean atlasReady = atlasUvCache != null && atlasUvCache.isReady();
		int opaqueQuads = renderer != null ? renderer.lastOpaqueQuadsDrawn : 0;
		int waterQuads = renderer != null ? renderer.lastWaterQuadsDrawn : 0;
		int pending = captureQueue != null ? captureQueue.size() : 0;
		int loadedDisk = storage != null ? storage.getLoadedRegionCount() : 0;
		int dirtyDisk = storage != null ? storage.getDirtyRegionCount() : 0;
		int knownDisk = storage != null ? storage.getKnownDiskRegionCount() : 0;
		boolean skippedByShaders = renderer != null && renderer.lastSkippedByShaders;
		int distChunks = getLodDistanceChunks();
		int effVanilla = lastVanillaRd > 0 ? lastVanillaRd : syncedEffectiveVanillaChunks;
		boolean lodActive = enabled && (!vanillaSliderSynced || isLodRenderingActiveForCurrentDistance(distChunks, effVanilla));
		String reportedError = !lastError.isEmpty()
			? lastError
			: (renderer != null && renderer.lastDrawError != null ? renderer.lastDrawError : "");
		return "{\"enabled\":" + enabled
			+ ",\"lodActive\":" + lodActive
			+ ",\"lowEnd\":" + (enabled && isLowEndDevice())
			+ ",\"distanceChunks\":" + distChunks
			+ ",\"effectiveVanillaChunks\":" + effVanilla
			+ ",\"maxRealChunks\":" + maxRealChunksForVanilla()
			+ ",\"maxDistanceChunks\":" + MAX_LOD_DISTANCE_CHUNKS
			+ ",\"proceduralGenEnabled\":" + isProceduralGenEnabled()
			+ ",\"atlasReady\":" + atlasReady
			+ ",\"atlasRegionsDrawn\":" + atlasDrawn
			+ ",\"cachedChunks\":" + chunks
			+ ",\"realChunks\":" + realChunks
			+ ",\"proceduralChunks\":" + proceduralChunks
			+ ",\"regionsTotal\":" + regions
			+ ",\"regionsDrawn\":" + drawn
			+ ",\"opaqueQuads\":" + opaqueQuads
			+ ",\"waterQuads\":" + waterQuads
			+ ",\"pendingCaptures\":" + pending
			+ ",\"chunksCaptured\":" + totalChunksCaptured
			+ ",\"proceduralAccepted\":" + totalProceduralAccepted
			+ ",\"regionsBuilt\":" + totalRegionsBuilt
			+ ",\"storageRegionsLoaded\":" + loadedDisk
			+ ",\"storageRegionsKnown\":" + knownDisk
			+ ",\"storageRegionsDirty\":" + dirtyDisk
			+ ",\"skippedByShaders\":" + skippedByShaders
			+ ",\"errorCount\":" + errorCount
			+ ",\"lastError\":\"" + escapeJson(reportedError) + "\""
			+ "}";
	}

	// ---- Public World & Chunk Lifecycle Hooks ----

	public static void onWorldJoin() {
		if (!enabled) {
			return;
		}
		Minecraft mc = Minecraft.getInstance();
		if (mc != null && mc.level != null) {
			onWorldJoin(mc.level);
		}
	}

	public static void onWorldJoin(final @Nullable ClientLevel level) {
		if (!enabled || level == null) {
			return;
		}
		ensureInitialized();
		syncWorldSession(level);
		resetLoadedChunkScan();
	}

	public static void onWorldLeave() {
		if (chunkCache == null && regionMeshes == null && storage == null && renderer == null) {
			activeLevel = null;
			activeSessionKey = "";
			activeDimKey = "";
			pushProceduralDisable();
			return;
		}
		shutdownSession(true);
	}

	public static void onChunkLoad(final int cx, final int cz) {
		if (!enabled) {
			return;
		}
		ensureInitialized();
		enqueueChunkCapture(cx, cz);
		markRegionDirtyForChunk(cx, cz, true);
	}

	public static void onChunkLoad(final @Nullable ClientLevel level, final @Nullable LevelChunk chunk) {
		if (!enabled || level == null || chunk == null || chunk.isEmpty()) {
			return;
		}
		ensureInitialized();
		ChunkPos pos = chunk.getPos();
		if (pos == null) {
			return;
		}
		enqueueChunkCapture(pos.x(), pos.z());
		markRegionDirtyForChunk(pos.x(), pos.z(), true);
	}

	public static void onChunkLoaded(final @Nullable ClientLevel level, final @Nullable LevelChunk chunk) {
		onChunkLoad(level, chunk);
	}

	/**
	 * Captures a loaded chunk synchronously right BEFORE {@code ClientChunkCache.drop(pos)} if it
	 * has not yet been captured as real block data this session (bounded per frame so teleports
	 * never hitch), ensuring Bobby / Distant Horizons leave zero holes when moving fast.
	 */
	public static void onChunkUnloadBeforeDrop(final @Nullable ClientLevel level, final @Nullable LevelChunk chunk) {
		if (!enabled || level == null || chunk == null || chunk.isEmpty()) {
			return;
		}
		if (level != activeLevel || activeSessionKey.isEmpty()) {
			return;
		}
		Minecraft mc = Minecraft.getInstance();
		if (mc != null && mc.gui != null && mc.gui.screen() instanceof LevelLoadingScreen) {
			return;
		}
		ensureInitialized();
		ChunkPos pos = chunk.getPos();
		if (pos == null) {
			return;
		}
		final int cx = pos.x();
		final int cz = pos.z();
		final long key = ChunkPos.pack(cx, cz);
		WebLodChunkData existing = chunkCache.get(key);
		if (existing != null && !existing.isProcedural && existing.capturedAtFrame > 0 && !existing.needsLightRecapture) {
			return;
		}
		final boolean lowEnd = isLowEndDevice();
		final int maxEmergency = lowEnd ? MAX_EMERGENCY_UNLOAD_CAPTURES_LOW_END : MAX_EMERGENCY_UNLOAD_CAPTURES_DESKTOP;
		if (emergencyUnloadCapturesThisFrame >= maxEmergency) {
			return;
		}
		emergencyUnloadCapturesThisFrame++;
		if (captureQueueSet != null) {
			captureQueueSet.remove(key);
		}
		try {
			int waterDepth = lowEnd ? MAX_WATER_DEPTH_SCAN_LOW_END : MAX_WATER_DEPTH_SCAN_DESKTOP;
			captureChunk(level, chunk, cx, cz, key, waterDepth);
		} catch (Throwable t) {
			recordError("unloadCapture", t);
		}
	}

	public static void onChunkUnload(final int cx, final int cz) {
		if (!enabled || regionMeshes == null) {
			return;
		}
		// Chunk just left vanilla render area -> mark its LOD region + border neighbors dirty for seamless handoff
		markRegionDirtyForChunk(cx, cz, true);
	}

	/**
	 * Ingests a coarse procedural distant-terrain chunk sampled off-thread by the server worker.
	 *
	 * <p>Inserts only when no real captured or disk-restored chunk exists for {@code (cx, cz)}
	 * (or when upgrading an existing procedural chunk to a finer {@code gridN}). Never marks
	 * procedural chunks dirty for IndexedDB persistence.
	 */
	public static void acceptProceduralChunk(
		final String dimKey,
		final int cx,
		final int cz,
		final int gridN,
		final short[] solidY,
		final int[] solidRgb,
		final @Nullable short[] waterY,
		final @Nullable int[] waterRgb
	) {
		acceptProceduralChunk(dimKey, cx, cz, gridN, solidY, solidRgb, null, waterY, waterRgb);
	}

	public static void acceptProceduralChunk(
		final String dimKey,
		final int cx,
		final int cz,
		final int gridN,
		final short[] solidY,
		final int[] solidRgb,
		final @Nullable byte[] solidMat,
		final @Nullable short[] waterY,
		final @Nullable int[] waterRgb
	) {
		if (!enabled || !proceduralGenEnabled || dimKey == null || dimKey.isEmpty() || activeDimKey.isEmpty() || !dimKey.equals(activeDimKey)) {
			return;
		}
		ensureInitialized();
		if (lastCamChunkX != Integer.MIN_VALUE) {
			int maxRange = lodDistanceChunks + 8;
			if (Math.abs(cx - lastCamChunkX) > maxRange || Math.abs(cz - lastCamChunkZ) > maxRange) {
				return;
			}
		}
		long key = ChunkPos.pack(cx, cz);
		WebLodChunkData existing = chunkCache.get(key);
		if (existing != null) {
			if (!existing.isProcedural) {
				// Real captured or disk-restored chunk always wins over procedural terrain
				return;
			}
			if (existing.proceduralGridN >= gridN) {
				return;
			}
		}
		// Use compact L4-only storage (~48B/chunk, zero 256-entry arrays) for 1x1 far horizon chunks
		WebLodChunkData data = existing != null ? existing : new WebLodChunkData(cx, cz, gridN == 1);
		int skyLight = (activeLevel != null && activeLevel.dimensionType() != null && activeLevel.dimensionType().hasCeiling())
			? 0
			: 15;
		if (!data.fillFromCoarseGrid(gridN, solidY, solidRgb, solidMat, waterY, waterRgb, skyLight)) {
			return;
		}
		data.lastAccessFrame = frameIndex;
		if (existing == null) {
			chunkCache.put(key, data);
		}
		totalProceduralAccepted++;
		ensureRegionExistsForChunk(cx, cz);
		markRegionDirtyForChunk(cx, cz, true);
	}

	/**
	 * Ingests a bilinearly-sampled 5x5-corner + 4x4-cell procedural chunk from the server worker
	 * ({@code FLAG_BILINEAR_5X5}). Interpolates continuous 1-block slopes across chunk seams,
	 * upgrades coarser {@code 1x1}/{@code 2x2}/{@code 4x4} procedural entries, and never overwrites
	 * real captured or disk-restored chunks.
	 */
	public static void acceptProceduralBilinear5x5(
		final String dimKey,
		final int cx,
		final int cz,
		final short[] cornerY25,
		final int[] cellRgb16,
		final @Nullable byte[] cellMat16,
		final @Nullable short[] cellWaterY16,
		final @Nullable int[] cellWaterRgb16
	) {
		if (!enabled || !proceduralGenEnabled || dimKey == null || dimKey.isEmpty() || activeDimKey.isEmpty() || !dimKey.equals(activeDimKey)) {
			return;
		}
		ensureInitialized();
		final boolean lowEnd = isLowEndDevice();
		final int distFromCam = lastCamChunkX != Integer.MIN_VALUE
			? Math.max(Math.abs(cx - lastCamChunkX), Math.abs(cz - lastCamChunkZ))
			: -1;
		if (distFromCam >= 0) {
			int maxRange = lodDistanceChunks + 8;
			if (distFromCam > maxRange) {
				return;
			}
		}
		// Mid-ring 5x5 chunks rendered strictly at Mip 1 (r >= 13 lowEnd / r >= 20 desktop) store compact
		// 8x8 Mip 1 arrays (~700B vs ~4.3KB) and skip mip1SolidMat[64] outside the live Atlas ring.
		final int compactMip1MinDist = lowEnd ? 13 : 20;
		final boolean useCompactMip1 = (distFromCam >= compactMip1MinDist);
		final int effVanillaRd = lastVanillaRd > 0 ? lastVanillaRd : syncedEffectiveVanillaChunks;
		final int atlasMaxDist = effVanillaRd + (lowEnd ? WebLodMesher.ATLAS_RING_EXTRA_LOW_END : WebLodMesher.ATLAS_RING_EXTRA_DESKTOP) + 4;
		final boolean includeMat = (distFromCam < 0 || distFromCam <= atlasMaxDist);

		long key = ChunkPos.pack(cx, cz);
		WebLodChunkData existing = chunkCache.get(key);
		if (existing != null) {
			if (!existing.isProcedural) {
				return;
			}
			if (existing.proceduralGridN > 5) {
				return;
			}
			if (existing.proceduralGridN == 5) {
				boolean needsUpgrade = (existing.isCompactMip1() && !useCompactMip1)
					|| (existing.isCompactMip1() && includeMat && existing.mip1SolidMat == null);
				if (!needsUpgrade) {
					return;
				}
			}
		}
		WebLodChunkData data = existing != null ? existing : new WebLodChunkData(cx, cz, useCompactMip1);
		int skyLight = (activeLevel != null && activeLevel.dimensionType() != null && activeLevel.dimensionType().hasCeiling())
			? 0
			: 15;
		boolean ok = useCompactMip1
			? data.fillFromBilinear5x5CompactMip1(cornerY25, cellRgb16, cellMat16, cellWaterY16, cellWaterRgb16, skyLight, includeMat)
			: data.fillFromBilinear5x5(cornerY25, cellRgb16, cellMat16, cellWaterY16, cellWaterRgb16, skyLight);
		if (!ok) {
			return;
		}
		data.lastAccessFrame = frameIndex;
		if (existing == null) {
			chunkCache.put(key, data);
		}
		totalProceduralAccepted++;
		ensureRegionExistsForChunk(cx, cz);
		markRegionDirtyForChunk(cx, cz, true);
	}

	/**
	 * Ingests a bilinearly-sampled 3x3-corner + 2x2-cell mid-distance procedural chunk from the
	 * server worker ({@code FLAG_BILINEAR_3X3}). Interpolates smooth slopes across {@code r = detailRing+1..64}
	 * matching {@code 5x5} borders at shared corners {@code {0, 8, 16}}, upgrades {@code 1x1}/{@code 2x2}
	 * entries, and never downgrades {@code 5x5} or real captured chunks.
	 */
	public static void acceptProceduralBilinear3x3(
		final String dimKey,
		final int cx,
		final int cz,
		final short[] cornerY9,
		final int[] cellRgb4,
		final @Nullable byte[] cellMat4,
		final @Nullable short[] cellWaterY4,
		final @Nullable int[] cellWaterRgb4
	) {
		if (!enabled || !proceduralGenEnabled || dimKey == null || dimKey.isEmpty() || activeDimKey.isEmpty() || !dimKey.equals(activeDimKey)) {
			return;
		}
		ensureInitialized();
		final boolean lowEnd = isLowEndDevice();
		final int distFromCam = lastCamChunkX != Integer.MIN_VALUE
			? Math.max(Math.abs(cx - lastCamChunkX), Math.abs(cz - lastCamChunkZ))
			: -1;
		if (distFromCam >= 0) {
			int maxRange = lodDistanceChunks + 8;
			if (distFromCam > maxRange) {
				return;
			}
		}
		// Far mid-ring 3x3 chunks rendered strictly at Mip 2..3 store compact 4x4 Mip 2 arrays (~180B);
		// Mip 1 ring 3x3 chunks store compact 8x8 Mip 1 arrays (~700B vs ~4.3KB).
		final int compactMip2MinDist = lowEnd ? 26 : 34;
		final int compactMip1MinDist = lowEnd ? 13 : 20;
		final boolean useCompactMip2 = (distFromCam >= compactMip2MinDist);
		final boolean useCompactMip1 = !useCompactMip2 && (distFromCam >= compactMip1MinDist);
		final int effVanillaRd = lastVanillaRd > 0 ? lastVanillaRd : syncedEffectiveVanillaChunks;
		final int atlasMaxDist = effVanillaRd + (lowEnd ? WebLodMesher.ATLAS_RING_EXTRA_LOW_END : WebLodMesher.ATLAS_RING_EXTRA_DESKTOP) + 4;
		final boolean includeMat = (distFromCam < 0 || distFromCam <= atlasMaxDist);

		long key = ChunkPos.pack(cx, cz);
		WebLodChunkData existing = chunkCache.get(key);
		if (existing != null) {
			if (!existing.isProcedural) {
				return;
			}
			if (existing.proceduralGridN > 3) {
				return;
			}
			// Allow upgrading compact Mip 2 -> compact Mip 1 -> full 3x3 (or adding Atlas mats) if player walked closer
			if (existing.proceduralGridN == 3) {
				boolean needsUpgrade = (existing.isCompactMip2() && !useCompactMip2)
					|| (existing.isCompactMip1() && !useCompactMip2 && !useCompactMip1)
					|| (existing.isCompactMip1() && useCompactMip1 && includeMat && existing.mip1SolidMat == null);
				if (!needsUpgrade) {
					return;
				}
			}
		}
		WebLodChunkData data = existing != null ? existing : new WebLodChunkData(cx, cz, useCompactMip2 || useCompactMip1);
		int skyLight = (activeLevel != null && activeLevel.dimensionType() != null && activeLevel.dimensionType().hasCeiling())
			? 0
			: 15;
		boolean ok = useCompactMip2
			? data.fillFromBilinear3x3CompactMip2(cornerY9, cellRgb4, cellMat4, cellWaterY4, cellWaterRgb4, skyLight)
			: (useCompactMip1
				? data.fillFromBilinear3x3CompactMip1(cornerY9, cellRgb4, cellMat4, cellWaterY4, cellWaterRgb4, skyLight, includeMat)
				: data.fillFromBilinear3x3(cornerY9, cellRgb4, cellMat4, cellWaterY4, cellWaterRgb4, skyLight));
		if (!ok) {
			return;
		}
		data.lastAccessFrame = frameIndex;
		if (existing == null) {
			chunkCache.put(key, data);
		}
		totalProceduralAccepted++;
		ensureRegionExistsForChunk(cx, cz);
		markRegionDirtyForChunk(cx, cz, true);
	}

	public static void onBlockChanged(final int x, final int y, final int z) {
		if (!enabled) {
			return;
		}
		ensureInitialized();
		enqueueChunkCapture(x >> 4, z >> 4);
	}

	/**
	 * Adjusts vanilla {@link FogData} render-distance fog so terrain at vanilla render distance
	 * (especially RD 4..12) does not turn solid fog-white right before crisp LOD terrain begins.
	 *
	 * <p>Preserves underwater, lava, powder-snow, blindness, and darkness fog untouched.
	 * Zero overhead when disabled. Designed to wire directly into {@code FogRenderer.webFogHook}.
	 */
	public static void adjustVanillaFog(final @Nullable FogData fog, final float vanillaRenderDistanceBlocks) {
		if (!enabled || fog == null) {
			return;
		}
		FogType fogType = FogType.NONE;
		try {
			Minecraft mc = Minecraft.getInstance();
			syncFromMinecraftOptions(mc, false);
			if (mc != null && mc.gameRenderer != null) {
				Camera cam = mc.gameRenderer.mainCamera();
				if (cam != null) {
					fogType = cam.getFluidInCamera();
				}
			}
		} catch (Throwable ignored) {
		}
		adjustVanillaFogInternal(fog, fogType, vanillaRenderDistanceBlocks, lodDistanceChunks * 16.0F);
	}

	static void adjustVanillaFogInternal(
		final FogData fog,
		final @Nullable FogType fogType,
		final float vanillaRenderDistanceBlocks,
		final float lodDistBlocks
	) {
		if (fogType == FogType.WATER || fogType == FogType.LAVA || fogType == FogType.POWDER_SNOW) {
			return;
		}
		if (fog.environmentalEnd > 0.0F && fog.environmentalEnd < 48.0F) {
			return;
		}
		if (lodDistBlocks <= vanillaRenderDistanceBlocks) {
			return;
		}
		fog.renderDistanceStart = Math.max(fog.renderDistanceStart, lodDistBlocks * 0.65F);
		fog.renderDistanceEnd = Math.max(fog.renderDistanceEnd, lodDistBlocks);
		fog.skyEnd = Math.max(fog.skyEnd, lodDistBlocks);
		fog.cloudEnd = Math.max(fog.cloudEnd, lodDistBlocks);
		if (fog.environmentalEnd >= 256.0F) {
			fog.environmentalEnd = Math.max(fog.environmentalEnd, lodDistBlocks * 1.15F);
		}
	}

	// ---- Public Rendering Entry Points ----

	/**
	 * Runs budgeted LOD capture, offline storage I/O, greedy region meshing, frustum culling,
	 * and UBO staging BEFORE the main {@link RenderPass} opens.
	 *
	 * <p>Call once per frame inside {@code LevelRenderer.addMainPass} right before
	 * {@code prepareTranslucents()} (while {@code passOpen == false}). Zero overhead when disabled.
	 */
	public static void prepareFrame(
		final @Nullable CameraRenderState cameraState,
		final @Nullable Matrix4fc viewRot,
		final @Nullable Matrix4fc proj
	) {
		if (!enabled || cameraState == null || viewRot == null || proj == null) {
			return;
		}
		Minecraft mc = Minecraft.getInstance();
		if (mc == null || mc.level == null) {
			return;
		}
		// Never compete with initial chunk compilation while "Loading terrain..." is active
		if (mc.gui != null && mc.gui.screen() instanceof LevelLoadingScreen) {
			if (renderer != null) {
				renderer.clearPreparedFrame();
			}
			return;
		}
		ClientLevel level = mc.level;
		ensureInitialized();

		try {
			frameIndex++;
			emergencyUnloadCapturesThisFrame = 0;
			ensureSettingsLoaded();
			final boolean lowEnd = isLowEndDevice();
			if (!autoBumpChecked) {
				maybeBumpSliderOnFirstEnable(mc, lowEnd);
			}
			syncFromMinecraftOptions(mc, false);
			applyDefaultDistanceForProfile(lowEnd);
			syncWorldSession(level);

			final long workStartNs = System.nanoTime();
			final long budgetNs = frameWorkBudgetNs(lowEnd);
			final long workDeadlineNs = workStartNs + budgetNs;
			// Cap chunk captures to 50% of frame budget so tickRegionMeshing can never starve while flying
			final long captureDeadlineNs = workStartNs + (budgetNs >>> 1);

			Vec3 camPos = cameraState.pos != null ? cameraState.pos : Vec3.ZERO;
			int camCx = ((int) Math.floor(camPos.x)) >> 4;
			int camCz = ((int) Math.floor(camPos.z)) >> 4;
			int vanillaRd = mc.options != null ? Math.max(MIN_VANILLA_RENDER_DISTANCE, mc.options.getEffectiveRenderDistance()) : 8;
			int lodDist = lodDistanceChunks;
			long nowMillis = System.currentTimeMillis();
			boolean lodActiveBeyondVanilla = isLodRenderingActiveForCurrentDistance(lodDist, vanillaRd);

			// 0. Keep off-thread singleplayer procedural sampler synced (auto-paused when slider <= effective vanilla RD)
			if (lodActiveBeyondVanilla) {
				pushProceduralRequestIfNeeded(camCx, camCz, vanillaRd, lodDist, lowEnd);
			} else {
				pushProceduralDisable();
			}

			// 1. Incrementally discover already-loaded vanilla chunks around camera (handles mid-session enable)
			tickLoadedChunkScanner(level, camCx, camCz, vanillaRd, lowEnd);
			tickLightRecaptureQueue(level);

			// 2. Capture budgeted queued chunks within 50% cap (zero-alloc column scan)
			tickChunkCaptures(level, lowEnd, captureDeadlineNs);

			// Refresh live AtlasIds.BLOCKS sprite UVs (O(1) reference check; auto-detects resource pack reloads)
			boolean atlasReloaded = atlasUvCache.refreshFromMinecraft(mc);

			// 3. Update vanilla-skip masks, mip levels, atlas & shader-tag state when camera/RD/atlas/shader changes,
			//    or refresh ONLY near regions whenever vanilla finishes compiling GPU section meshes.
			int curMeshSeq = CompiledSectionMesh.web263GlobalMeshSeq();
			boolean curShaderTagged = ShaderBlockIds.active;
			int curShaderBlockVer = ShaderBlockIds.version;
			boolean shaderStateChanged = (curShaderTagged != lastShaderTagged) || (curShaderBlockVer != lastShaderBlockVersion);
			boolean layoutMoved = atlasReloaded
				|| shaderStateChanged
				|| (camCx != lastCamChunkX)
				|| (camCz != lastCamChunkZ)
				|| (vanillaRd != lastVanillaRd)
				|| (lodDist != lastLodDist);
			if (layoutMoved) {
				lastCamChunkX = camCx;
				lastCamChunkZ = camCz;
				lastVanillaRd = vanillaRd;
				lastLodDist = lodDist;
				lastVanillaMeshSeq = curMeshSeq;
				lastNearMaskRefreshFrame = frameIndex;
				lastShaderTagged = curShaderTagged;
				lastShaderBlockVersion = curShaderBlockVer;
				refreshRegionStates(level, camCx, camCz, vanillaRd, lodDist, lowEnd, curShaderTagged, curShaderBlockVer);
			} else if (curMeshSeq != lastVanillaMeshSeq && (frameIndex - lastNearMaskRefreshFrame) >= 4) {
				lastVanillaMeshSeq = curMeshSeq;
				lastNearMaskRefreshFrame = frameIndex;
				refreshNearVanillaMasks(level, camCx, camCz, vanillaRd);
			}

			// 4. Check disk-I/O starvation escape hatch: if disk loads/saves have been starved >= 15 frames
			// on a slow CPU, dedicate this frame to disk I/O (skipping meshing) so storage never starves
			// and cache eviction never thrashes.
			boolean cacheOverLimit = chunkCache.size() > maxCachedChunks(lowEnd, lodDist);
			boolean diskWorkPending = storage.hasPendingDiskWork(camCx, camCz, lodDist, lowEnd, cacheOverLimit);
			boolean forceDiskIoFrame = shouldForceDiskIoFrame(diskWorkPending, diskIoStarvedFrames);

			if (lodActiveBeyondVanilla && !forceDiskIoFrame) {
				// Rebuild budgeted nearest dirty regions within hard frame time cap
				tickRegionMeshing(level, camCx, camCz, vanillaRd, lodDist, nowMillis, lowEnd, workDeadlineNs);
			}

			// 5. Load 1 nearest offline region / periodically flush 1 dirty region
			boolean allowDiskIo = forceDiskIoFrame || ((System.nanoTime() - workStartNs) < DISK_IO_BUDGET_CUTOFF_NS);
			if (allowDiskIo || !diskWorkPending) {
				diskIoStarvedFrames = 0;
			} else {
				diskIoStarvedFrames++;
			}
			storage.tickFrame(camCx, camCz, lodDist, chunkCache, frameIndex, lowEnd, allowDiskIo, cacheOverLimit, ON_DISK_CHUNK_RESTORED);

			// 6. Keep chunk cache strictly bounded in memory
			evictFarthestChunksIfOverLimit(camCx, camCz, lodDist, lowEnd, allowDiskIo);

			// 7. Frustum cull, sort, and stage UBOs (render 0 extra chunks when slider <= effective vanilla RD)
			if (lodActiveBeyondVanilla) {
				renderer.prepareDrawList(cameraState, viewRot, proj, nonEmptyRegions, nonEmptyRegionCount, lodDist, nowMillis, lowEnd, atlasUvCache);
			} else {
				renderer.clearPreparedFrame();
			}
		} catch (Throwable t) {
			recordError("prepareFrame", t);
		}
	}

	static boolean shouldForceDiskIoFrame(final boolean diskWorkPending, final int starvedFrames) {
		return diskWorkPending && starvedFrames >= DISK_IO_STARVATION_FRAMES;
	}

	/**
	 * Draws prepared LOD opaque terrain inside the active main {@link RenderPass} (right after
	 * {@code executeSolid} and BEFORE {@code ShaderPacks.beforeTranslucent()} so shaderpacks see
	 * LOD opaque depth in {@code depthtex1} and run {@code deferred*} lighting on distant hills).
	 * Restores default uniforms before returning. Zero overhead when disabled.
	 */
	public static void renderOpaque(final @Nullable RenderPass renderPass) {
		if (!enabled || renderPass == null || renderer == null) {
			return;
		}
		try {
			renderer.drawPreparedOpaque(renderPass);
		} catch (Throwable t) {
			recordError("renderOpaque", t);
		}
	}

	/**
	 * Draws prepared LOD translucent water inside the translucent pass (AFTER
	 * {@code ShaderPacks.beforeTranslucent()} and BEFORE vanilla translucent terrain &amp; clouds/weather
	 * so shaderpacks shade distant water via {@code gbuffers_water} with exact {@code depthtex1}
	 * seabed depth). Restores default uniforms before returning. Zero overhead when disabled.
	 */
	public static void renderWater(final @Nullable RenderPass renderPass) {
		if (!enabled || renderPass == null || renderer == null) {
			return;
		}
		try {
			renderer.drawPreparedWater(renderPass);
		} catch (Throwable t) {
			recordError("renderWater", t);
		}
	}

	/**
	 * Backwards-compatible combined render entry point drawing both LOD opaque terrain and
	 * translucent water inside an active {@link RenderPass}. Zero overhead when disabled.
	 */
	public static void render(final @Nullable RenderPass renderPass) {
		if (!enabled || renderPass == null || renderer == null) {
			return;
		}
		try {
			renderer.drawPrepared(renderPass);
		} catch (Throwable t) {
			recordError("render", t);
		}
	}

	/**
	 * Standalone 3-arg render entry point for callers invoking LOD outside an active
	 * {@link RenderPass}. Zero overhead when disabled.
	 */
	public static void render(
		final @Nullable CameraRenderState cameraState,
		final @Nullable Matrix4fc viewRot,
		final @Nullable Matrix4fc proj
	) {
		if (!enabled) {
			return;
		}
		prepareFrame(cameraState, viewRot, proj);
		if (renderer != null) {
			try {
				renderer.drawStandalone();
			} catch (Throwable t) {
				recordError("renderStandalone", t);
			}
		}
	}

	// ---- Internal Engine Implementation ----

	private static void ensureInitialized() {
		if (chunkCache == null) {
			chunkCache = new Long2ObjectOpenHashMap<>(1024);
		}
		if (regionMeshes == null) {
			regionMeshes = new Long2ObjectOpenHashMap<>(256);
		}
		if (captureQueue == null) {
			captureQueue = new LongArrayFIFOQueue(256);
		}
		if (captureQueueSet == null) {
			captureQueueSet = new LongOpenHashSet(256);
		}
		if (lightRecaptureQueue == null) {
			lightRecaptureQueue = new LongArrayFIFOQueue(64);
		}
		if (lightRecaptureSet == null) {
			lightRecaptureSet = new LongOpenHashSet(64);
		}
		if (storage == null) {
			storage = new WebLodStorage();
		}
		if (mesher == null) {
			mesher = new WebLodMesher();
		}
		if (renderer == null) {
			renderer = new WebLodRenderer();
		}
		if (atlasUvCache == null) {
			atlasUvCache = new WebLodMaterials.AtlasUvCache();
		}
		if (scratchPos == null) {
			scratchPos = new BlockPos.MutableBlockPos();
		}
		if (scratchLightPos == null) {
			scratchLightPos = new BlockPos.MutableBlockPos();
		}
	}

	private static void shutdownSession(final boolean flushStorage) {
		if (flushStorage && storage != null && chunkCache != null) {
			storage.closeWorld(chunkCache);
		}
		if (regionMeshes != null) {
			ObjectIterator<WebLodMesher.LodRegionMesh> it = regionMeshes.values().iterator();
			while (it.hasNext()) {
				it.next().close();
			}
			regionMeshes.clear();
		}
		clearRegionLists();
		Arrays.fill(solidTintState64, null);
		Arrays.fill(canopyTintState64, null);
		if (chunkCache != null) {
			chunkCache.clear();
		}
		if (captureQueue != null) {
			captureQueue.clear();
		}
		if (captureQueueSet != null) {
			captureQueueSet.clear();
		}
		if (lightRecaptureQueue != null) {
			lightRecaptureQueue.clear();
		}
		if (lightRecaptureSet != null) {
			lightRecaptureSet.clear();
		}
		if (renderer != null) {
			renderer.close();
		}
		if (atlasUvCache != null) {
			atlasUvCache.clear();
		}
		activeLevel = null;
		activeSessionKey = "";
		activeDimKey = "";
		lastCamChunkX = Integer.MIN_VALUE;
		lastCamChunkZ = Integer.MIN_VALUE;
		lastVanillaRd = -1;
		lastLodDist = -1;
		lastVanillaMeshSeq = Integer.MIN_VALUE;
		lastNearMaskRefreshFrame = -100;
		lastShaderTagged = false;
		lastShaderBlockVersion = -1;
		emergencyUnloadCapturesThisFrame = 0;
		resetLoadedChunkScan();
		pushProceduralDisable();
	}

	private static void syncWorldSession(final ClientLevel level) {
		String worldKey = resolveWorldKey(Minecraft.getInstance());
		String dimKey = resolveDimensionKey(level);
		String sessionKey = worldKey + "|" + dimKey;
		if (level == activeLevel && sessionKey.equals(activeSessionKey)) {
			return;
		}
		if (!activeSessionKey.isEmpty()) {
			// Flush & clear previous world/dimension before opening the new one
			if (storage != null && chunkCache != null) {
				storage.closeWorld(chunkCache);
			}
			if (regionMeshes != null) {
				ObjectIterator<WebLodMesher.LodRegionMesh> it = regionMeshes.values().iterator();
				while (it.hasNext()) {
					it.next().close();
				}
				regionMeshes.clear();
			}
			clearRegionLists();
			Arrays.fill(solidTintState64, null);
			Arrays.fill(canopyTintState64, null);
			if (chunkCache != null) {
				chunkCache.clear();
			}
			if (captureQueue != null) {
				captureQueue.clear();
			}
			if (captureQueueSet != null) {
				captureQueueSet.clear();
			}
			if (lightRecaptureQueue != null) {
				lightRecaptureQueue.clear();
			}
			if (lightRecaptureSet != null) {
				lightRecaptureSet.clear();
			}
		}
		activeLevel = level;
		activeSessionKey = sessionKey;
		activeDimKey = dimKey;
		sessionEpoch++;
		lastReqSent = false;
		lastCamChunkX = Integer.MIN_VALUE;
		lastCamChunkZ = Integer.MIN_VALUE;
		lastVanillaRd = -1;
		lastLodDist = -1;
		lastVanillaMeshSeq = Integer.MIN_VALUE;
		lastNearMaskRefreshFrame = -100;
		lastShaderTagged = false;
		lastShaderBlockVersion = -1;
		emergencyUnloadCapturesThisFrame = 0;
		resetLoadedChunkScan();
		storage.openWorld(worldKey, dimKey);
	}

	private static void resetLoadedChunkScan() {
		scanCursor = 0;
		scanCenterCx = Integer.MIN_VALUE;
		scanCenterCz = Integer.MIN_VALUE;
		refreshCursor = 0;
		diskIoStarvedFrames = 0;
		lastEmergencyFlushFrame = -DISK_IO_STARVATION_FRAMES;
	}

	private static void tickLoadedChunkScanner(
		final ClientLevel level,
		final int camCx,
		final int camCz,
		final int vanillaRd,
		final boolean lowEnd
	) {
		int radius = Math.min(32, Math.max(2, vanillaRd));
		int side = radius * 2 + 1;
		int totalSlots = side * side;
		int maxDistSq = (radius + 1) * (radius + 1);
		if (Math.abs(camCx - scanCenterCx) >= 2 || Math.abs(camCz - scanCenterCz) >= 2) {
			scanCenterCx = camCx;
			scanCenterCz = camCz;
			scanCursor = 0;
		}
		if (scanCursor < totalSlots) {
			final int maxScanSlots = lowEnd ? MAX_SCAN_SLOTS_LOW_END : MAX_SCAN_SLOTS_DESKTOP;
			int checked = 0;
			while (scanCursor < totalSlots && checked < maxScanSlots) {
				int idx = scanCursor++;
				int dx = (idx % side) - radius;
				int dz = (idx / side) - radius;
				if (dx * dx + dz * dz > maxDistSq) {
					continue;
				}
				int cx = scanCenterCx + dx;
				int cz = scanCenterCz + dz;
				long key = ChunkPos.pack(cx, cz);
				WebLodChunkData existing = chunkCache.get(key);
				if ((existing == null || existing.capturedAtFrame == 0) && !captureQueueSet.contains(key)) {
					LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
					if (chunk != null && !chunk.isEmpty()) {
						enqueueChunkCapture(cx, cz);
					}
				}
				checked++;
			}
			return;
		}

		// Steady-state lazy nearby refresh: silently pick up player builds/mining without hitching
		final int recaptureInterval = lowEnd ? RECAPTURE_INTERVAL_LOW_END : RECAPTURE_INTERVAL_DESKTOP;
		if ((frameIndex % recaptureInterval) != 0 || !captureQueue.isEmpty()) {
			return;
		}
		final int recaptureAge = lowEnd ? RECAPTURE_AGE_LOW_END : RECAPTURE_AGE_DESKTOP;
		int nearRad = Math.min(6, radius);
		int nearSide = nearRad * 2 + 1;
		int nearTotal = nearSide * nearSide;
		for (int step = 0; step < 8; step++) {
			int idx = refreshCursor % nearTotal;
			refreshCursor = (idx + 1) % nearTotal;
			int dx = (idx % nearSide) - nearRad;
			int dz = (idx / nearSide) - nearRad;
			int cx = camCx + dx;
			int cz = camCz + dz;
			long key = ChunkPos.pack(cx, cz);
			WebLodChunkData existing = chunkCache.get(key);
			if (existing != null && (frameIndex - existing.capturedAtFrame) >= recaptureAge) {
				LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
				if (chunk != null && !chunk.isEmpty()) {
					enqueueChunkCapture(cx, cz);
					return;
				}
			}
		}
	}

	private static void enqueueChunkCapture(final int cx, final int cz) {
		if (captureQueue == null || captureQueueSet == null) {
			return;
		}
		long key = ChunkPos.pack(cx, cz);
		if (captureQueueSet.contains(key)) {
			return;
		}
		if (captureQueue.size() >= MAX_CAPTURE_QUEUE) {
			long dropped = captureQueue.dequeueLong();
			captureQueueSet.remove(dropped);
		}
		captureQueue.enqueue(key);
		captureQueueSet.add(key);
	}

	private static void enqueueLightRecapture(final long key) {
		if (lightRecaptureQueue == null || lightRecaptureSet == null || lightRecaptureSet.contains(key)) {
			return;
		}
		if (lightRecaptureQueue.size() >= 512) {
			long dropped = lightRecaptureQueue.dequeueLong();
			lightRecaptureSet.remove(dropped);
		}
		lightRecaptureQueue.enqueue(key);
		lightRecaptureSet.add(key);
	}

	private static void tickLightRecaptureQueue(final ClientLevel level) {
		if (lightRecaptureQueue == null || lightRecaptureQueue.isEmpty() || chunkCache == null) {
			return;
		}
		int checked = 0;
		int queued = 0;
		int maxCheck = Math.min(8, lightRecaptureQueue.size());
		while (checked < maxCheck && queued < 2 && !lightRecaptureQueue.isEmpty()) {
			long key = lightRecaptureQueue.firstLong();
			WebLodChunkData data = chunkCache.get(key);
			if (data == null || !data.needsLightRecapture || data.isProcedural) {
				lightRecaptureQueue.dequeueLong();
				lightRecaptureSet.remove(key);
				checked++;
				continue;
			}
			if ((frameIndex - data.capturedAtFrame) < LIGHT_RECAPTURE_DELAY_FRAMES) {
				break; // FIFO ordered by capture time: remaining entries are even newer
			}
			lightRecaptureQueue.dequeueLong();
			lightRecaptureSet.remove(key);
			checked++;
			int cx = ChunkPos.getX(key);
			int cz = ChunkPos.getZ(key);
			LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
			if (chunk != null && !chunk.isEmpty()) {
				data.lightRecaptured = true;
				data.needsLightRecapture = false;
				enqueueChunkCapture(cx, cz);
				queued++;
			}
		}
	}

	private static void tickChunkCaptures(final ClientLevel level, final boolean lowEnd, final long workDeadlineNs) {
		if (captureQueue == null || captureQueue.isEmpty()) {
			return;
		}
		final int budget = maxCapturesPerFrame(lowEnd, captureQueue.size());
		final int maxWaterDepthScan = lowEnd ? MAX_WATER_DEPTH_SCAN_LOW_END : MAX_WATER_DEPTH_SCAN_DESKTOP;
		int captured = 0;
		int attempts = 0;
		int maxAttempts = budget * 3;
		while (!captureQueue.isEmpty() && captured < budget && attempts < maxAttempts) {
			if (captured > 0 && System.nanoTime() >= workDeadlineNs) {
				break;
			}
			attempts++;
			long key = captureQueue.dequeueLong();
			captureQueueSet.remove(key);
			int cx = ChunkPos.getX(key);
			int cz = ChunkPos.getZ(key);
			LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
			if (chunk == null || chunk.isEmpty()) {
				continue;
			}
			if (captureChunk(level, chunk, cx, cz, key, maxWaterDepthScan)) {
				captured++;
			}
		}
	}

	/**
	 * Extracts the 16x16 solid surface + water-depth column summary from a loaded {@link LevelChunk}
	 * with zero allocations in the inner 16x16 loop.
	 */
	private static boolean captureChunk(
		final ClientLevel level,
		final LevelChunk chunk,
		final int cx,
		final int cz,
		final long chunkKey,
		final int maxWaterDepthScan
	) {
		final int minY = level.getMinY();
		final int maxY = level.getMaxY();
		final int minSectionY = level.getMinSectionY();
		final LevelChunkSection[] sections = chunk.getSections();
		final int sectionCount = sections != null ? sections.length : 0;
		if (sectionCount == 0) {
			return false;
		}

		int highestNonEmptyTopY = minY - 1;
		for (int s = sectionCount - 1; s >= 0; s--) {
			LevelChunkSection sec = sections[s];
			if (sec != null && !sec.hasOnlyAir()) {
				highestNonEmptyTopY = Math.min(maxY, ((minSectionY + s) << 4) + 15);
				break;
			}
		}
		if (highestNonEmptyTopY < minY) {
			return false;
		}

		final boolean hasCeiling = level.dimensionType() != null && level.dimensionType().hasCeiling();
		// Ensure vanilla heightmaps are primed before reading
		Heightmap worldSurface = null;
		Heightmap motionBlocking = null;
		if (!hasCeiling) {
			chunk.getHeight(Heightmap.Types.WORLD_SURFACE, 0, 0);
			chunk.getHeight(Heightmap.Types.MOTION_BLOCKING, 0, 0);
			worldSurface = chunk.getOrCreateHeightmapUnprimed(Heightmap.Types.WORLD_SURFACE);
			motionBlocking = chunk.getOrCreateHeightmapUnprimed(Heightmap.Types.MOTION_BLOCKING);
		}

		Minecraft mc = Minecraft.getInstance();
		BlockColors blockColors = mc != null ? mc.getBlockColors() : null;
		LevelLightEngine lightEngine = level.getLightEngine();
		LayerLightEventListener blockLightListener = lightEngine != null ? lightEngine.getLayerListener(LightLayer.BLOCK) : null;
		LayerLightEventListener skyLightListener = lightEngine != null ? lightEngine.getLayerListener(LightLayer.SKY) : null;

		WebLodChunkData data = chunkCache.get(chunkKey);
		if (data == null) {
			data = new WebLodChunkData(cx, cz);
			chunkCache.put(chunkKey, data);
		}
		data.ensureBaseArrays();
		data.isProcedural = false;
		data.proceduralGridN = 0;
		data.lastAccessFrame = frameIndex;
		data.capturedAtFrame = frameIndex;

		final short[] solidY = data.solidY;
		final int[] solidCL = data.solidColorLight;
		final byte[] solidMat = data.solidMat;
		Arrays.fill(solidY, WebLodChunkData.EMPTY_Y);
		Arrays.fill(solidMat, WebLodMaterials.MAT_NONE);
		if (data.waterY != null) {
			Arrays.fill(data.waterY, WebLodChunkData.EMPTY_Y);
		}
		if (data.solidBottomY != null) {
			Arrays.fill(data.solidBottomY, WebLodChunkData.EMPTY_Y);
		}
		if (data.subSolidY != null) {
			Arrays.fill(data.subSolidY, WebLodChunkData.EMPTY_Y);
		}

		final BlockPos.MutableBlockPos pos = scratchPos;
		final BlockPos.MutableBlockPos lightPos = scratchLightPos;
		final int baseX = cx << 4;
		final int baseZ = cz << 4;
		final int defaultSky = hasCeiling ? 0 : 15;
		final int maxOverhangScan = isLowEndDevice() ? 40 : 64;
		boolean chunkHasWater = false;
		boolean chunkHasOverhangs = false;
		int solidColCount = 0;
		int litSkyColCount = 0;
		// Per-chunk last-state caches (skip ~85% of BlockColors/Tag/classifyBlockState/isSolidTerrainBlock lookups)
		BlockState lastSolidTerrainState = null;
		MapColor lastSolidTerrainMapColor = MapColor.NONE;
		BlockState lastInnerSolidState = null;
		BlockState lastSubSolidState = null;
		MapColor lastSubSolidMapColor = MapColor.NONE;
		byte lastSubSolidMat = WebLodMaterials.MAT_NONE;
		BlockState lastTintState = null;
		BlockTintSource lastTintSource = null;
		boolean lastTintIsGrass = false;
		boolean lastTintIsLeaves = false;
		byte lastSolidMat = WebLodMaterials.MAT_NONE;
		BlockState lastCanopyTintState = null;
		BlockTintSource lastCanopyTintSource = null;
		boolean lastCanopyIsGrass = false;
		boolean lastCanopyIsLeaves = false;
		byte lastCanopyMat = WebLodMaterials.MAT_OAK_LEAVES;

		int tintEpoch = ++captureTintEpoch;
		if (tintEpoch == 0) {
			Arrays.fill(waterTintGen64, 0);
			Arrays.fill(solidTintGen64, 0);
			Arrays.fill(canopyTintGen64, 0);
			tintEpoch = 1;
			captureTintEpoch = 1;
		}

		for (int lz = 0; lz < 16; lz++) {
			final int wz = baseZ | lz;
			final int rowOff = lz << 4;
			final int qRow = (lz >> 1) << 3;
			for (int lx = 0; lx < 16; lx++) {
				final int wx = baseX | lx;
				final int colIdx = rowOff | lx;
				final int qIdx = qRow | (lx >> 1);

				int startY;
				if (hasCeiling) {
					// Nether / ceiling dimensions: descend past roof bedrock into the open cavern
					startY = Math.min(highestNonEmptyTopY, minY + 120);
					boolean foundAir = false;
					while (startY >= minY) {
						int secIdx = (startY >> 4) - minSectionY;
						if (secIdx < 0 || secIdx >= sectionCount) {
							startY = ((startY >> 4) << 4) - 1;
							continue;
						}
						LevelChunkSection sec = sections[secIdx];
						if (sec == null || sec.hasOnlyAir()) {
							foundAir = true;
							startY = ((startY >> 4) << 4) - 1;
							break;
						}
						BlockState st = sec.getBlockState(lx, startY & 15, lz);
						if (st.isAir()) {
							foundAir = true;
							break;
						}
						startY--;
					}
					if (!foundAir) {
						startY = Math.min(highestNonEmptyTopY, minY + 64);
					}
				} else {
					startY = Math.max(
						worldSurface.getFirstAvailable(lx, lz) - 1,
						motionBlocking.getFirstAvailable(lx, lz) - 1
					);
					if (startY < minY || startY > highestNonEmptyTopY) {
						startY = highestNonEmptyTopY;
					}
				}

				int foundSolidY = WebLodChunkData.EMPTY_Y;
				BlockState foundSolidState = null;
				MapColor foundSolidMapColor = MapColor.NONE;
				boolean foundLava = false;

				int foundWaterY = WebLodChunkData.EMPTY_Y;
				int waterScanLimitY = minY;

				// Descend through floating tree canopies, giant mushrooms, bee nests & tree trunks to true
				// terrain ground so tall forest trees and dark-forest mushrooms never extrude into solid
				// vertical skyscrapers, while preserving sunlit canopy tint and thin snow on dry ground.
				BlockState canopyState = null;
				MapColor canopyMapColor = MapColor.NONE;
				int canopyY = WebLodChunkData.EMPTY_Y;
				boolean sawMushroomCap = false;
				boolean sawSnowLayer = false;

				int y = startY;
				while (y >= minY) {
					int secIdx = (y >> 4) - minSectionY;
					if (secIdx < 0 || secIdx >= sectionCount) {
						y = ((y >> 4) << 4) - 1;
						continue;
					}
					LevelChunkSection sec = sections[secIdx];
					if (sec == null || sec.hasOnlyAir()) {
						y = ((y >> 4) << 4) - 1;
						continue;
					}
					BlockState st = sec.getBlockState(lx, y & 15, lz);
					if (!st.isAir()) {
						FluidState fs = st.getFluidState();
						boolean isFluid = fs != null && !fs.isEmpty();
						if (isFluid) {
							Fluid ft = fs.getType();
							if (ft == Fluids.WATER || ft == Fluids.FLOWING_WATER) {
								if (foundWaterY == WebLodChunkData.EMPTY_Y) {
									foundWaterY = y;
									waterScanLimitY = Math.max(minY, y - maxWaterDepthScan);
								}
								// Keep descending through water to capture the real underwater seabed
								if (y <= waterScanLimitY) {
									// Deep ocean floor below scan limit: synthesize deep stone seabed
									foundSolidY = y;
									foundSolidMapColor = MapColor.STONE;
									break;
								}
								y--;
								continue;
							}
							if (ft == Fluids.LAVA || ft == Fluids.FLOWING_LAVA) {
								foundSolidY = y;
								foundSolidState = st;
								foundLava = true;
								break;
							}
						}

						pos.set(wx, y, wz);
						if (st.is(Blocks.SNOW) && !st.isCollisionShapeFullBlock(level, pos)) {
							if (foundWaterY == WebLodChunkData.EMPTY_Y) {
								sawSnowLayer = true;
							}
							y--;
							continue;
						}
						if (st.is(BlockTags.LEAVES) || st.is(Blocks.MANGROVE_ROOTS)) {
							if (canopyState == null && foundWaterY == WebLodChunkData.EMPTY_Y) {
								MapColor leafCol = st.getMapColor(level, pos);
								if (leafCol != null && leafCol != MapColor.NONE) {
									canopyState = st;
									canopyMapColor = leafCol;
									canopyY = y;
								}
							}
							y--;
							continue;
						}
						if (st.is(Blocks.RED_MUSHROOM_BLOCK)
							|| st.is(Blocks.BROWN_MUSHROOM_BLOCK)
							|| st.is(Blocks.NETHER_WART_BLOCK)
							|| st.is(Blocks.WARPED_WART_BLOCK)
							|| st.is(Blocks.SHROOMLIGHT)) {
							sawMushroomCap = true;
							if (canopyState == null && foundWaterY == WebLodChunkData.EMPTY_Y) {
								MapColor capCol = st.getMapColor(level, pos);
								if (capCol != null && capCol != MapColor.NONE) {
									canopyState = st;
									canopyMapColor = capCol;
									canopyY = y;
								}
							}
							y--;
							continue;
						}
						if (st.is(Blocks.MUSHROOM_STEM)) {
							if (sawMushroomCap || canopyState != null
								|| isLikelyMushroomStem(sections, minSectionY, sectionCount, lx, y, lz)) {
								y--;
								continue;
							}
						}
						if (st.is(Blocks.BEE_NEST)) {
							y--;
							continue;
						}
						if (st.is(BlockTags.LOGS)) {
							if (canopyState != null || isLikelyTreeLog(sections, minSectionY, sectionCount, lx, y, lz)) {
								y--;
								continue;
							}
						}
						if (st == lastSolidTerrainState) {
							foundSolidY = y;
							foundSolidState = st;
							foundSolidMapColor = lastSolidTerrainMapColor;
							break;
						}
						if (!isSolidTerrainBlock(level, st, pos)) {
							y--;
							continue;
						}

						MapColor mcCol = st.getMapColor(level, pos);
						if (mcCol != null && mcCol != MapColor.NONE) {
							lastSolidTerrainState = st;
							lastSolidTerrainMapColor = mcCol;
							foundSolidY = y;
							foundSolidState = st;
							foundSolidMapColor = mcCol;
							break;
						}
					}
					y--;
				}

				// Fallback for skyblock/void-overhanging leaf platforms with no terrain underneath
				if (foundSolidY == WebLodChunkData.EMPTY_Y && canopyState != null) {
					foundSolidY = canopyY;
					foundSolidState = canopyState;
					foundSolidMapColor = canopyMapColor;
					canopyState = null;
					canopyY = WebLodChunkData.EMPTY_Y;
				}

				final boolean topIsDry = (foundWaterY == WebLodChunkData.EMPTY_Y);
				// Detect exposed overhangs, cave mouths, arches, and protruding cliff ledges on dry columns
				// so LOD meshing cuts out caves cleanly instead of extruding solid vertical curtains/pillars.
				if (!hasCeiling && topIsDry && !foundLava && foundSolidY != WebLodChunkData.EMPTY_Y && foundSolidY > minY + 2) {
					final int scanMinY = Math.max(minY, foundSolidY - maxOverhangScan);
					int curSecIdx = -999;
					LevelChunkSection curSec = null;
					int gapTop = WebLodChunkData.EMPTY_Y;
					int oy = foundSolidY - 1;
					while (oy >= scanMinY) {
						int secIdx = (oy >> 4) - minSectionY;
						if (secIdx != curSecIdx) {
							curSecIdx = secIdx;
							curSec = (secIdx >= 0 && secIdx < sectionCount) ? sections[secIdx] : null;
						}
						if (curSec == null || curSec.hasOnlyAir()) {
							gapTop = oy;
							break;
						}
						BlockState ost = curSec.getBlockState(lx, oy & 15, lz);
						if (ost.isAir()) {
							gapTop = oy;
							break;
						}
						if (ost == lastInnerSolidState || ost == lastSolidTerrainState) {
							oy--;
							continue;
						}
						FluidState ofs = ost.getFluidState();
						if (ofs != null && !ofs.isEmpty()) {
							gapTop = oy;
							break;
						}
						pos.set(wx, oy, wz);
						if (isSolidTerrainBlock(level, ost, pos)) {
							lastInnerSolidState = ost;
							oy--;
							continue;
						}
						gapTop = oy;
						break;
					}

					if (gapTop != WebLodChunkData.EMPTY_Y) {
						final int bottomSolidY = gapTop + 1;
						final int caveMinY = Math.max(minY, gapTop - 96);
						int subY = WebLodChunkData.EMPTY_Y;
						BlockState subState = null;
						MapColor subMapColor = MapColor.NONE;
						boolean subLava = false;
						int underWaterY = WebLodChunkData.EMPTY_Y;
						int underWaterLimitY = caveMinY;

						int cy = gapTop;
						while (cy >= caveMinY) {
							int secIdx = (cy >> 4) - minSectionY;
							if (secIdx != curSecIdx) {
								curSecIdx = secIdx;
								curSec = (secIdx >= 0 && secIdx < sectionCount) ? sections[secIdx] : null;
							}
							if (curSec == null || curSec.hasOnlyAir()) {
								cy = ((cy >> 4) << 4) - 1;
								continue;
							}
							BlockState cst = curSec.getBlockState(lx, cy & 15, lz);
							if (!cst.isAir()) {
								FluidState cfs = cst.getFluidState();
								if (cfs != null && !cfs.isEmpty()) {
									Fluid cft = cfs.getType();
									if (cft == Fluids.WATER || cft == Fluids.FLOWING_WATER) {
										if (underWaterY == WebLodChunkData.EMPTY_Y) {
											underWaterY = cy;
											underWaterLimitY = Math.max(caveMinY, cy - maxWaterDepthScan);
										}
										if (cy <= underWaterLimitY) {
											subY = cy;
											subMapColor = MapColor.STONE;
											break;
										}
										cy--;
										continue;
									}
									if (cft == Fluids.LAVA || cft == Fluids.FLOWING_LAVA) {
										subY = cy;
										subState = cst;
										subLava = true;
										break;
									}
								}
								if (cst == lastSubSolidState) {
									subY = cy;
									subState = cst;
									subMapColor = lastSubSolidMapColor;
									break;
								}
								pos.set(wx, cy, wz);
								if (isSolidTerrainBlock(level, cst, pos)) {
									MapColor subCol = cst.getMapColor(level, pos);
									if (subCol != null && subCol != MapColor.NONE) {
										lastSubSolidState = cst;
										lastSubSolidMapColor = subCol;
										lastSubSolidMat = WebLodMaterials.classifyBlockState(cst);
										subY = cy;
										subState = cst;
										subMapColor = subCol;
										break;
									}
								}
							}
							cy--;
						}

						final int airGap = subY != WebLodChunkData.EMPTY_Y
							? (bottomSolidY - subY - 1)
							: 4;
						if (airGap >= 2) {
							int gapSky = defaultSky;
							if (skyLightListener != null) {
								gapSky = skyLightListener.getLightValue(lightPos.set(wx, gapTop, wz)) & 0xF;
								if (gapSky == 0 && airGap >= 3) {
									int midY = subY != WebLodChunkData.EMPTY_Y
										? ((gapTop + subY + 1) >> 1)
										: Math.max(minY, gapTop - 2);
									gapSky = skyLightListener.getLightValue(lightPos.set(wx, midY, wz)) & 0xF;
								}
							}
							final int roofThick = foundSolidY - bottomSolidY + 1;
							if (gapSky > 0 || roofThick <= 6 || underWaterY != WebLodChunkData.EMPTY_Y) {
								chunkHasOverhangs = true;
								data.ensureOverhangArrays();
								data.solidBottomY[colIdx] = (short) bottomSolidY;
								if (underWaterY != WebLodChunkData.EMPTY_Y) {
									foundWaterY = underWaterY;
								}
								if (subY != WebLodChunkData.EMPTY_Y) {
									int subRgb;
									int subBlk;
									int subSky;
									byte subMat;
									if (subLava) {
										subRgb = LAVA_RGB;
										subBlk = 15;
										subSky = 0;
										subMat = WebLodMaterials.MAT_LAVA;
									} else if (subState == null) {
										subRgb = subMapColor.col & 0xFFFFFF;
										subBlk = 0;
										subSky = Math.max(0, gapSky - 2);
										subMat = WebLodMaterials.MAT_STONE;
									} else {
										pos.set(wx, subY, wz);
										BlockTintSource subTint = blockColors != null ? blockColors.getTintSource(subState, 0) : null;
										subRgb = resolveSurfaceColor(level, subState, subMapColor, pos,
											subTint, subState.is(BlockTags.GRASS_BLOCKS), subState.is(BlockTags.LEAVES));
										subMat = (subState == lastSubSolidState)
											? lastSubSolidMat
											: WebLodMaterials.classifyBlockState(subState);
										int subLightY = Math.min(maxY, subY + 1);
										lightPos.set(wx, subLightY, wz);
										subBlk = blockLightListener != null ? (blockLightListener.getLightValue(lightPos) & 0xF) : 0;
										subSky = skyLightListener != null ? (skyLightListener.getLightValue(lightPos) & 0xF) : gapSky;
										int subEmit = subState.getLightEmission() & 0xF;
										if (subEmit > subBlk) {
											subBlk = subEmit;
										}
									}
									data.subSolidY[colIdx] = (short) subY;
									data.subSolidCL[colIdx] = WebLodChunkData.packColorLight(subRgb, subBlk, subSky);
									data.subSolidMat[colIdx] = subMat;
								} else {
									data.subSolidY[colIdx] = WebLodChunkData.EMPTY_Y;
									data.subSolidCL[colIdx] = 0;
									data.subSolidMat[colIdx] = WebLodMaterials.MAT_NONE;
								}
							}
						}
					}
				}

				if (foundWaterY != WebLodChunkData.EMPTY_Y) {
					chunkHasWater = true;
					data.ensureWaterArrays();
					int wRgb;
					if (waterTintGen64[qIdx] == tintEpoch) {
						wRgb = waterTintRgb64[qIdx];
					} else {
						wRgb = DEFAULT_WATER_RGB;
						try {
							// Read directly from this chunk's own noise biome grid (zero cross-chunk BiomeManager
							// lookups, eliminating unloaded-neighbor PLAINS #3F76E4 streaks & BlockTintCache poisoning).
							Holder<Biome> bh = chunk.getNoiseBiome(lx >> 2, foundWaterY >> 2, lz >> 2);
							if (bh != null && bh.isBound()) {
								Biome b = bh.value();
								if (b != null) {
									int biomeWater = b.getWaterColor() & 0xFFFFFF;
									if (biomeWater != 0) {
										wRgb = biomeWater;
									}
								}
							}
						} catch (Throwable ignored) {
						}
						wRgb = scaleRgb256(wRgb, WATER_TEX_LUMA_256);
						waterTintGen64[qIdx] = tintEpoch;
						waterTintRgb64[qIdx] = wRgb;
					}
					int wLightY = Math.min(maxY, foundWaterY + 1);
					lightPos.set(wx, wLightY, wz);
					int wBlk = blockLightListener != null ? (blockLightListener.getLightValue(lightPos) & 0xF) : 0;
					int wSky = skyLightListener != null ? (skyLightListener.getLightValue(lightPos) & 0xF) : defaultSky;
					data.waterY[colIdx] = (short) foundWaterY;
					data.waterColorLight[colIdx] = WebLodChunkData.packColorLight(wRgb, wBlk, wSky);
				}

				if (foundSolidY != WebLodChunkData.EMPTY_Y) {
					int rgb;
					int sBlk;
					int sSky;
					byte mat;
					if (foundLava) {
						rgb = LAVA_RGB;
						sBlk = 15;
						sSky = defaultSky;
						mat = WebLodMaterials.MAT_LAVA;
					} else if (foundSolidState == null) {
						rgb = foundSolidMapColor.col & 0xFFFFFF;
						sBlk = 0;
						sSky = Math.max(0, defaultSky - 4);
						mat = WebLodMaterials.MAT_STONE;
					} else {
						if (sawSnowLayer && topIsDry) {
							rgb = MapColor.SNOW.col & 0xFFFFFF;
							mat = WebLodMaterials.MAT_SNOW;
						} else {
							if (foundSolidState != lastTintState) {
								lastTintState = foundSolidState;
								lastTintSource = blockColors != null ? blockColors.getTintSource(foundSolidState, 0) : null;
								lastTintIsGrass = foundSolidState.is(BlockTags.GRASS_BLOCKS);
								lastTintIsLeaves = foundSolidState.is(BlockTags.LEAVES);
								lastSolidMat = WebLodMaterials.classifyBlockState(foundSolidState);
							}
							if (solidTintGen64[qIdx] == tintEpoch && solidTintState64[qIdx] == foundSolidState) {
								rgb = solidTintRgb64[qIdx];
							} else {
								pos.set(wx, foundSolidY, wz);
								rgb = resolveSurfaceColor(level, foundSolidState, foundSolidMapColor, pos,
									lastTintSource, lastTintIsGrass, lastTintIsLeaves);
								solidTintGen64[qIdx] = tintEpoch;
								solidTintState64[qIdx] = foundSolidState;
								solidTintRgb64[qIdx] = rgb;
							}
							if (canopyState != null && topIsDry) {
								if (canopyState != lastCanopyTintState) {
									lastCanopyTintState = canopyState;
									lastCanopyTintSource = blockColors != null ? blockColors.getTintSource(canopyState, 0) : null;
									lastCanopyIsGrass = canopyState.is(BlockTags.GRASS_BLOCKS);
									lastCanopyIsLeaves = canopyState.is(BlockTags.LEAVES);
									lastCanopyMat = WebLodMaterials.classifyCanopyState(canopyState);
								}
								int leafRgb;
								if (canopyTintGen64[qIdx] == tintEpoch && canopyTintState64[qIdx] == canopyState) {
									leafRgb = canopyTintRgb64[qIdx];
								} else {
									pos.set(wx, canopyY, wz);
									leafRgb = resolveSurfaceColor(level, canopyState, canopyMapColor, pos,
										lastCanopyTintSource, lastCanopyIsGrass, lastCanopyIsLeaves);
									canopyTintGen64[qIdx] = tintEpoch;
									canopyTintState64[qIdx] = canopyState;
									canopyTintRgb64[qIdx] = leafRgb;
								}
								rgb = blendRgb256(rgb, leafRgb, 166); // ~65% sunlit canopy foliage, ~35% ground
								mat = lastCanopyMat;
							} else {
								mat = lastSolidMat;
							}
						}
						int lightBaseY = (canopyY != WebLodChunkData.EMPTY_Y && topIsDry)
							? canopyY
							: foundSolidY;
						int sampleY = Math.min(maxY, lightBaseY + 1);
						lightPos.set(wx, sampleY, wz);
						sBlk = blockLightListener != null ? (blockLightListener.getLightValue(lightPos) & 0xF) : 0;
						sSky = skyLightListener != null ? (skyLightListener.getLightValue(lightPos) & 0xF) : defaultSky;
						int emit = foundSolidState.getLightEmission() & 0xF;
						if (emit > sBlk) {
							sBlk = emit;
						}
						// Underwater seabed inherits some skylight from surface if underwater light engine is dim
						if (!topIsDry && sSky < 4 && defaultSky > 0) {
							sSky = Math.max(sSky, 6);
						}
					}
					solidY[colIdx] = (short) foundSolidY;
					solidCL[colIdx] = WebLodChunkData.packColorLight(rgb, sBlk, sSky);
					solidMat[colIdx] = mat;
					solidColCount++;
					if (sSky > 0) {
						litSkyColCount++;
					}
				}
			}
		}

		if (!chunkHasWater) {
			data.clearWaterArrays();
		}
		if (!chunkHasOverhangs) {
			data.clearOverhangArrays();
		}
		// Light-race self-guard: if an open-sky chunk was scanned before its ClientboundLightUpdatePacket
		// applied (all surface columns read skyLight == 0), upgrade surface skyLight to 15 immediately
		// so it never renders pitch-black and schedule a one-shot recapture once real light arrives.
		if (!hasCeiling && solidColCount > 0 && litSkyColCount == 0) {
			applyOpenSkyFallback(data);
			if (!data.lightRecaptured && skyLightListener != null) {
				data.needsLightRecapture = true;
				enqueueLightRecapture(chunkKey);
			}
		} else {
			data.needsLightRecapture = false;
			data.lightRecaptured = true;
		}
		data.recomputeBounds();
		data.dirtyForStorage = true;
		storage.markChunkDirty(cx, cz);

		ensureRegionExistsForChunk(cx, cz);
		markRegionDirtyForChunk(cx, cz, true);
		totalChunksCaptured++;
		return true;
	}

	private static int resolveSurfaceColor(
		final ClientLevel level,
		final BlockState state,
		final MapColor mapColor,
		final BlockPos.MutableBlockPos pos,
		final @Nullable BlockTintSource tintSource,
		final boolean stateIsGrassTag,
		final boolean isLeaves
	) {
		int rgb = mapColor.col & 0xFFFFFF;
		boolean isGrass = mapColor == MapColor.GRASS || stateIsGrassTag;
		boolean isPlant = mapColor == MapColor.PLANT;

		if (tintSource != null) {
			try {
				int tint = tintSource.colorInWorld(state, level, pos) & 0xFFFFFF;
				if (tint != 0 && tint != 0xFFFFFF) {
					if (isLeaves) {
						return scaleRgb256(tint, FOLIAGE_TEX_LUMA_256);
					}
					if (isGrass) {
						return scaleRgb256(tint, GRASS_TEX_LUMA_256);
					}
					if (isPlant) {
						return scaleRgb256(tint, FOLIAGE_TEX_LUMA_256);
					}
					if (rgb != 0) {
						int r = (((rgb >> 16) & 0xFF) * ((tint >> 16) & 0xFF)) / 255;
						int g = (((rgb >> 8) & 0xFF) * ((tint >> 8) & 0xFF)) / 255;
						int b = ((rgb & 0xFF) * (tint & 0xFF)) / 255;
						return (r << 16) | (g << 8) | b;
					}
				}
			} catch (Throwable ignored) {
			}
		} else if (isGrass) {
			try {
				int grassBiome = BiomeColors.getAverageGrassColor(level, pos) & 0xFFFFFF;
				if (grassBiome != 0) {
					return scaleRgb256(grassBiome, GRASS_TEX_LUMA_256);
				}
			} catch (Throwable ignored) {
			}
		}
		return rgb;
	}

	/**
	 * Returns {@code true} only for solid terrain and architectural blocks, filtering out non-terrain
	 * decorations (plants, flowers, cacti, cactus_flower, dead_bush, dry_grass, bamboo, sugar_cane,
	 * vines, fences, walls, signs, torches, carpets, rails, etc.) so single-block flora never become
	 * opaque vertical LOD pillars.
	 */
	static boolean isSolidTerrainBlock(final ClientLevel level, final BlockState state, final BlockPos pos) {
		if (state.isCollisionShapeFullBlock(level, pos)) {
			return true;
		}
		return state.is(Blocks.DIRT_PATH)
			|| state.is(Blocks.FARMLAND)
			|| state.is(Blocks.SOUL_SAND)
			|| state.is(Blocks.MUD)
			|| state.is(Blocks.POWDER_SNOW)
			|| state.is(BlockTags.SLABS)
			|| state.is(BlockTags.STAIRS);
	}

	/**
	 * Zero-allocation check for an exposed tree trunk or branch: returns {@code true} if any
	 * {@link BlockTags#LEAVES} block sits immediately adjacent at {@code y .. y + 4} within the chunk,
	 * distinguishing natural trees (including tall birch and diagonal acacia trunks) from player-built
	 * log cabins/bridges.
	 */
	private static boolean isLikelyTreeLog(
		final LevelChunkSection[] sections,
		final int minSectionY,
		final int sectionCount,
		final int lx,
		final int y,
		final int lz
	) {
		final int x0 = Math.max(0, lx - 1);
		final int x1 = Math.min(15, lx + 1);
		final int z0 = Math.max(0, lz - 1);
		final int z1 = Math.min(15, lz + 1);
		for (int dy = 0; dy <= 4; dy++) {
			int ny = y + dy;
			int secIdx = (ny >> 4) - minSectionY;
			if (secIdx < 0 || secIdx >= sectionCount) {
				continue;
			}
			LevelChunkSection sec = sections[secIdx];
			if (sec == null || sec.hasOnlyAir()) {
				continue;
			}
			int ly = ny & 15;
			for (int nz = z0; nz <= z1; nz++) {
				for (int nx = x0; nx <= x1; nx++) {
					if (dy == 0 && nx == lx && nz == lz) {
						continue;
					}
					if (sec.getBlockState(nx, ly, nz).is(BlockTags.LEAVES)) {
						return true;
					}
				}
			}
		}
		return false;
	}

	/**
	 * Zero-allocation check for a giant mushroom stem whose overhanging red/brown cap sits in an
	 * adjacent column at {@code y .. y + 4}.
	 */
	private static boolean isLikelyMushroomStem(
		final LevelChunkSection[] sections,
		final int minSectionY,
		final int sectionCount,
		final int lx,
		final int y,
		final int lz
	) {
		final int x0 = Math.max(0, lx - 1);
		final int x1 = Math.min(15, lx + 1);
		final int z0 = Math.max(0, lz - 1);
		final int z1 = Math.min(15, lz + 1);
		for (int dy = 0; dy <= 4; dy++) {
			int ny = y + dy;
			int secIdx = (ny >> 4) - minSectionY;
			if (secIdx < 0 || secIdx >= sectionCount) {
				continue;
			}
			LevelChunkSection sec = sections[secIdx];
			if (sec == null || sec.hasOnlyAir()) {
				continue;
			}
			int ly = ny & 15;
			for (int nz = z0; nz <= z1; nz++) {
				for (int nx = x0; nx <= x1; nx++) {
					if (dy == 0 && nx == lx && nz == lz) {
						continue;
					}
					BlockState adj = sec.getBlockState(nx, ly, nz);
					if (adj.is(Blocks.RED_MUSHROOM_BLOCK) || adj.is(Blocks.BROWN_MUSHROOM_BLOCK)) {
						return true;
					}
				}
			}
		}
		return false;
	}

	static int blendRgb256(final int baseRgb, final int topRgb, final int topWeight256) {
		int w = Math.max(0, Math.min(256, topWeight256));
		int inv = 256 - w;
		int r = ((((baseRgb >> 16) & 0xFF) * inv) + (((topRgb >> 16) & 0xFF) * w)) >> 8;
		int g = ((((baseRgb >> 8) & 0xFF) * inv) + (((topRgb >> 8) & 0xFF) * w)) >> 8;
		int b = (((baseRgb & 0xFF) * inv) + ((topRgb & 0xFF) * w)) >> 8;
		return (r << 16) | (g << 8) | b;
	}

	static int scaleRgb256(final int rgb, final int scale256) {
		int r = Math.min(255, (((rgb >> 16) & 0xFF) * scale256) >> 8);
		int g = Math.min(255, (((rgb >> 8) & 0xFF) * scale256) >> 8);
		int b = Math.min(255, ((rgb & 0xFF) * scale256) >> 8);
		return (r << 16) | (g << 8) | b;
	}

	private static void addDirtyRegion(final WebLodMesher.LodRegionMesh reg) {
		reg.dirty = true;
		if (reg.dirtyListIdx >= 0) {
			return;
		}
		if (dirtyRegionCount >= dirtyRegions.length) {
			dirtyRegions = Arrays.copyOf(dirtyRegions, dirtyRegions.length << 1);
		}
		reg.dirtyListIdx = dirtyRegionCount;
		dirtyRegions[dirtyRegionCount++] = reg;
	}

	private static void removeDirtyRegion(final WebLodMesher.LodRegionMesh reg) {
		reg.dirty = false;
		int idx = reg.dirtyListIdx;
		if (idx < 0) {
			return;
		}
		int last = --dirtyRegionCount;
		if (idx != last) {
			WebLodMesher.LodRegionMesh swapped = dirtyRegions[last];
			dirtyRegions[idx] = swapped;
			swapped.dirtyListIdx = idx;
		}
		dirtyRegions[last] = null;
		reg.dirtyListIdx = -1;
	}

	private static void syncNonEmptyRegion(final WebLodMesher.LodRegionMesh reg) {
		if (reg.hasGeometry()) {
			if (reg.nonEmptyListIdx < 0) {
				if (nonEmptyRegionCount >= nonEmptyRegions.length) {
					nonEmptyRegions = Arrays.copyOf(nonEmptyRegions, nonEmptyRegions.length << 1);
				}
				reg.nonEmptyListIdx = nonEmptyRegionCount;
				nonEmptyRegions[nonEmptyRegionCount++] = reg;
			}
		} else if (reg.nonEmptyListIdx >= 0) {
			int idx = reg.nonEmptyListIdx;
			int last = --nonEmptyRegionCount;
			if (idx != last) {
				WebLodMesher.LodRegionMesh swapped = nonEmptyRegions[last];
				nonEmptyRegions[idx] = swapped;
				swapped.nonEmptyListIdx = idx;
			}
			nonEmptyRegions[last] = null;
			reg.nonEmptyListIdx = -1;
		}
	}

	private static void removeRegionFromLists(final WebLodMesher.LodRegionMesh reg) {
		removeDirtyRegion(reg);
		if (reg.nonEmptyListIdx >= 0) {
			int idx = reg.nonEmptyListIdx;
			int last = --nonEmptyRegionCount;
			if (idx != last) {
				WebLodMesher.LodRegionMesh swapped = nonEmptyRegions[last];
				nonEmptyRegions[idx] = swapped;
				swapped.nonEmptyListIdx = idx;
			}
			nonEmptyRegions[last] = null;
			reg.nonEmptyListIdx = -1;
		}
	}

	private static void clearRegionLists() {
		for (int i = 0; i < nonEmptyRegionCount; i++) {
			WebLodMesher.LodRegionMesh r = nonEmptyRegions[i];
			if (r != null) {
				r.nonEmptyListIdx = -1;
				nonEmptyRegions[i] = null;
			}
		}
		nonEmptyRegionCount = 0;
		for (int i = 0; i < dirtyRegionCount; i++) {
			WebLodMesher.LodRegionMesh r = dirtyRegions[i];
			if (r != null) {
				r.dirtyListIdx = -1;
				dirtyRegions[i] = null;
			}
		}
		dirtyRegionCount = 0;
	}

	static int getDirtyRegionCountForTest() {
		return dirtyRegionCount;
	}

	static int getNonEmptyRegionCountForTest() {
		return nonEmptyRegionCount;
	}

	private static void ensureRegionExistsForChunk(final int cx, final int cz) {
		long rKey = WebLodMesher.regionKey(cx, cz);
		if (!regionMeshes.containsKey(rKey)) {
			int rx = cx >> WebLodMesher.REGION_SHIFT;
			int rz = cz >> WebLodMesher.REGION_SHIFT;
			WebLodMesher.LodRegionMesh reg = new WebLodMesher.LodRegionMesh(rx, rz);
			regionMeshes.put(rKey, reg);
			addDirtyRegion(reg);
		}
	}

	private static void markRegionDirtyForChunk(final int cx, final int cz, final boolean includeBorderNeighbors) {
		if (regionMeshes == null) {
			return;
		}
		int rx = cx >> WebLodMesher.REGION_SHIFT;
		int rz = cz >> WebLodMesher.REGION_SHIFT;
		markRegionDirty(rx, rz);

		if (includeBorderNeighbors) {
			int lx = cx & (WebLodMesher.REGION_CHUNKS - 1);
			int lz = cz & (WebLodMesher.REGION_CHUNKS - 1);
			if (lx == 0) markRegionDirty(rx - 1, rz);
			else if (lx == WebLodMesher.REGION_CHUNKS - 1) markRegionDirty(rx + 1, rz);
			if (lz == 0) markRegionDirty(rx, rz - 1);
			else if (lz == WebLodMesher.REGION_CHUNKS - 1) markRegionDirty(rx, rz + 1);
		}
	}

	private static void setRegionDirty(final WebLodMesher.LodRegionMesh reg) {
		addDirtyRegion(reg);
	}

	private static void markRegionDirty(final int rx, final int rz) {
		WebLodMesher.LodRegionMesh reg = regionMeshes.get(ChunkPos.pack(rx, rz));
		if (reg != null) {
			setRegionDirty(reg);
		}
	}

	private static void refreshNearVanillaMasks(
		final ClientLevel level,
		final int camCx,
		final int camCz,
		final int vanillaRd
	) {
		if (regionMeshes == null || regionMeshes.isEmpty()) {
			return;
		}
		final ViewArea viewArea = WebLodMesher.resolveViewArea();
		final int nearRadius = vanillaRd + WebLodMesher.REGION_CHUNKS;
		final int minRx = (camCx - nearRadius) >> WebLodMesher.REGION_SHIFT;
		final int maxRx = (camCx + nearRadius) >> WebLodMesher.REGION_SHIFT;
		final int minRz = (camCz - nearRadius) >> WebLodMesher.REGION_SHIFT;
		final int maxRz = (camCz + nearRadius) >> WebLodMesher.REGION_SHIFT;
		for (int rz = minRz; rz <= maxRz; rz++) {
			for (int rx = minRx; rx <= maxRx; rx++) {
				WebLodMesher.LodRegionMesh reg = regionMeshes.get(ChunkPos.pack(rx, rz));
				if (reg == null || reg.dirty) {
					continue;
				}
				long masks = WebLodMesher.computeVanillaAndWaterSkipMasks(rx, rz, camCx, camCz, vanillaRd, level, viewArea);
				int wantMask = (int) (masks & 0xFFFFL);
				int wantWaterMask = (int) ((masks >>> 16) & 0xFFFFL);
				if (wantMask != reg.builtVanillaMask || wantWaterMask != reg.builtWaterMask) {
					setRegionDirty(reg);
				}
			}
		}
	}

	private static void refreshRegionStates(
		final ClientLevel level,
		final int camCx,
		final int camCz,
		final int vanillaRd,
		final int lodDist,
		final boolean lowEnd,
		final boolean shaderTagged,
		final int shaderBlockVer
	) {
		final ViewArea viewArea = WebLodMesher.resolveViewArea();
		final int evictDistChunks = lodDist + (lowEnd ? 8 : 16);
		final boolean atlasReady = atlasUvCache != null && atlasUvCache.isReady();
		final int atlasVer = atlasReady ? atlasUvCache.atlasVersion : 0;
		ObjectIterator<WebLodMesher.LodRegionMesh> it = regionMeshes.values().iterator();
		while (it.hasNext()) {
			WebLodMesher.LodRegionMesh reg = it.next();
			int distChunks = regionDistanceChunks(reg, camCx, camCz);
			if (distChunks > evictDistChunks) {
				removeRegionFromLists(reg);
				reg.close();
				it.remove();
				continue;
			}
			int wantMip = WebLodMesher.desiredMipForDistance(distChunks, reg.builtMipLevel, lowEnd);
			long masks = WebLodMesher.computeVanillaAndWaterSkipMasks(reg.regionX, reg.regionZ, camCx, camCz, vanillaRd, level, viewArea);
			int wantMask = (int) (masks & 0xFFFFL);
			int wantWaterMask = (int) ((masks >>> 16) & 0xFFFFL);
			boolean wantAtlas = atlasReady && WebLodMesher.shouldUseAtlasTextures(distChunks, wantMip, vanillaRd, lowEnd, reg.builtTexturedAtlas);
			boolean atlasVersionStale = wantAtlas && (reg.builtAtlasVersion != atlasVer);
			boolean shaderStale = (reg.builtShaderTagged != shaderTagged)
				|| (shaderTagged && reg.builtShaderBlockVersion != shaderBlockVer);
			if (wantMip != reg.builtMipLevel || wantMask != reg.builtVanillaMask || wantWaterMask != reg.builtWaterMask
				|| wantAtlas != reg.builtTexturedAtlas || atlasVersionStale || shaderStale) {
				setRegionDirty(reg);
			}
		}
	}

	private static void tickRegionMeshing(
		final ClientLevel level,
		final int camCx,
		final int camCz,
		final int vanillaRd,
		final int lodDist,
		final long nowMillis,
		final boolean lowEnd,
		final long workDeadlineNs
	) {
		if (dirtyRegionCount <= 0 || regionMeshes.isEmpty() || System.nanoTime() >= workDeadlineNs) {
			return;
		}
		final int maxBuilds = maxMeshBuildsPerFrame(lowEnd, totalRegionsBuilt);
		// Pick up to maxBuilds nearest dirty regions in O(dirtyCount) (zero HashMap iterator / full scan!)
		final int maxDist = lodDist + 4;
		int picked = 0;

		final WebLodMesher.LodRegionMesh[] dirtyArr = dirtyRegions;
		for (int idx = 0, n = dirtyRegionCount; idx < n; idx++) {
			WebLodMesher.LodRegionMesh reg = dirtyArr[idx];
			if (reg == null || !reg.dirty) {
				continue;
			}
			int dist = regionDistanceChunks(reg, camCx, camCz);
			if (dist > maxDist) {
				continue;
			}
			if (picked < maxBuilds) {
				dirtyBuildScratch[picked] = reg;
				dirtyBuildDistScratch[picked] = dist;
				picked++;
			} else {
				// Replace farthest picked candidate if this one is closer
				int worstIdx = 0;
				int worstDist = dirtyBuildDistScratch[0];
				for (int i = 1; i < maxBuilds; i++) {
					if (dirtyBuildDistScratch[i] > worstDist) {
						worstDist = dirtyBuildDistScratch[i];
						worstIdx = i;
					}
				}
				if (dist < worstDist) {
					dirtyBuildScratch[worstIdx] = reg;
					dirtyBuildDistScratch[worstIdx] = dist;
				}
			}
		}

		if (picked == 0) {
			return;
		}

		// Sort picked regions nearest-first so any hard nanoTime budget cutoff always completes closest terrain
		for (int i = 1; i < picked; i++) {
			WebLodMesher.LodRegionMesh keyReg = dirtyBuildScratch[i];
			int keyDist = dirtyBuildDistScratch[i];
			int j = i - 1;
			while (j >= 0 && dirtyBuildDistScratch[j] > keyDist) {
				dirtyBuildScratch[j + 1] = dirtyBuildScratch[j];
				dirtyBuildDistScratch[j + 1] = dirtyBuildDistScratch[j];
				j--;
			}
			dirtyBuildScratch[j + 1] = keyReg;
			dirtyBuildDistScratch[j + 1] = keyDist;
		}

		final int worldMinY = level.getMinY();
		final ViewArea viewArea = WebLodMesher.resolveViewArea();
		for (int i = 0; i < picked; i++) {
			WebLodMesher.LodRegionMesh reg = dirtyBuildScratch[i];
			dirtyBuildScratch[i] = null;
			if (i > 0 && System.nanoTime() >= workDeadlineNs) {
				// Clear remaining scratch refs so GC never pins stale region meshes
				for (int k = i + 1; k < picked; k++) {
					dirtyBuildScratch[k] = null;
				}
				break;
			}
			int dist = dirtyBuildDistScratch[i];
			int mip = WebLodMesher.desiredMipForDistance(dist, reg.builtMipLevel, lowEnd);
			long masks = WebLodMesher.computeVanillaAndWaterSkipMasks(reg.regionX, reg.regionZ, camCx, camCz, vanillaRd, level, viewArea);
			int vanillaMask = (int) (masks & 0xFFFFL);
			int waterMask = (int) ((masks >>> 16) & 0xFFFFL);
			boolean wantAtlas = atlasUvCache != null && atlasUvCache.isReady()
				&& WebLodMesher.shouldUseAtlasTextures(dist, mip, vanillaRd, lowEnd, reg.builtTexturedAtlas);
			mesher.rebuildRegion(reg, mip, vanillaMask, waterMask, camCx, camCz, vanillaRd, worldMinY, chunkCache, nowMillis,
				wantAtlas, atlasUvCache, lowEnd);
			removeDirtyRegion(reg);
			syncNonEmptyRegion(reg);
			totalRegionsBuilt++;
		}
	}

	private static void evictFarthestChunksIfOverLimit(
		final int camCx,
		final int camCz,
		final int lodDist,
		final boolean lowEnd,
		final boolean allowDiskIo
	) {
		final int maxCached = maxCachedChunks(lowEnd, lodDist);
		if (chunkCache == null || chunkCache.size() <= maxCached) {
			return;
		}
		int evictRadius = lodDist + (lowEnd ? 8 : 16);
		int targetRemove = Math.min(256, chunkCache.size() - maxCached + 128);
		int removed = 0;

		ObjectIterator<WebLodChunkData> it = chunkCache.values().iterator();
		while (it.hasNext() && removed < targetRemove) {
			WebLodChunkData d = it.next();
			int dist = Math.max(Math.abs(d.chunkX - camCx), Math.abs(d.chunkZ - camCz));
			if (dist > evictRadius && (d.isProcedural || !d.dirtyForStorage)) {
				it.remove();
				removed++;
			}
		}
		// Second pass: prefer evicting procedural placeholders inside evictRadius (cheap to resample, zero disk I/O)
		if (chunkCache.size() > maxCached && removed < targetRemove) {
			int innerKeep = Math.max(8, lodDist >>> 1);
			ObjectIterator<WebLodChunkData> itProc = chunkCache.values().iterator();
			while (itProc.hasNext() && removed < targetRemove) {
				WebLodChunkData d = itProc.next();
				if (!d.isProcedural) {
					continue;
				}
				int dist = Math.max(Math.abs(d.chunkX - camCx), Math.abs(d.chunkZ - camCz));
				if (dist > innerKeep) {
					itProc.remove();
					removed++;
				}
			}
		}
		// Third pass if dense real exploration inside evictRadius still exceeds memory cap
		if (chunkCache.size() > maxCached && removed < targetRemove) {
			int innerKeep = Math.max(8, lodDist >>> 1);
			ObjectIterator<WebLodChunkData> it2 = chunkCache.values().iterator();
			while (it2.hasNext() && removed < targetRemove) {
				WebLodChunkData d = it2.next();
				int dist = Math.max(Math.abs(d.chunkX - camCx), Math.abs(d.chunkZ - camCz));
				if (dist > innerKeep && !d.dirtyForStorage) {
					it2.remove();
					removed++;
				}
			}
		}
		// If still over cap (all dirty), flush on a budgeted disk-I/O frame (never thrash every frame)
		if (allowDiskIo && chunkCache.size() > maxCached && storage != null
			&& (frameIndex - lastEmergencyFlushFrame) >= DISK_IO_STARVATION_FRAMES) {
			lastEmergencyFlushFrame = frameIndex;
			storage.flushDirtyRegions(chunkCache, lowEnd ? 1 : 2, false);
		}
	}

	private static int regionDistanceChunks(final WebLodMesher.LodRegionMesh reg, final int camCx, final int camCz) {
		int minCx = reg.regionX << WebLodMesher.REGION_SHIFT;
		int maxCx = minCx + WebLodMesher.REGION_CHUNKS - 1;
		int minCz = reg.regionZ << WebLodMesher.REGION_SHIFT;
		int maxCz = minCz + WebLodMesher.REGION_CHUNKS - 1;
		int dx = camCx < minCx ? (minCx - camCx) : (camCx > maxCx ? (camCx - maxCx) : 0);
		int dz = camCz < minCz ? (minCz - camCz) : (camCz > maxCz ? (camCz - maxCz) : 0);
		return Math.max(dx, dz);
	}

	private static String resolveWorldKey(final @Nullable Minecraft mc) {
		if (mc == null) {
			return "world";
		}
		try {
			if (mc.getSingleplayerServer() != null && mc.getSingleplayerServer().getWorldData() != null) {
				String name = mc.getSingleplayerServer().getWorldData().getLevelName();
				if (name != null && !name.isEmpty()) {
					return "sp_" + name;
				}
			}
		} catch (Throwable ignored) {
		}
		try {
			if (WebWorkerLifecycle.active()) {
				String id = WebWorkerLifecycle.currentWorldId();
				if (id != null && !id.isEmpty()) {
					return "sp_" + id;
				}
				String name = WebWorkerLifecycle.currentWorldName();
				if (name != null && !name.isEmpty()) {
					return "sp_" + name;
				}
			}
		} catch (Throwable ignored) {
		}
		try {
			ServerData sd = mc.getCurrentServer();
			if (sd != null) {
				if (sd.ip != null && !sd.ip.isEmpty()) {
					return "mp_" + sd.ip;
				}
				if (sd.name != null && !sd.name.isEmpty()) {
					return "mp_" + sd.name;
				}
			}
		} catch (Throwable ignored) {
		}
		return "world";
	}

	private static String resolveDimensionKey(final ClientLevel level) {
		try {
			if (level.dimension() != null && level.dimension().identifier() != null) {
				return level.dimension().identifier().toString();
			}
		} catch (Throwable ignored) {
		}
		return "minecraft:overworld";
	}

	static void applyOpenSkyFallback(final WebLodChunkData data) {
		if (data.solidY == null || data.solidColorLight == null) {
			if (data.mip1SolidY != null && data.mip1SolidCL != null) {
				short[] sy = data.mip1SolidY;
				int[] scl = data.mip1SolidCL;
				for (int i = 0; i < 64; i++) {
					if (sy[i] != WebLodChunkData.EMPTY_Y) {
						scl[i] = (scl[i] & 0x0FFFFFFF) | (15 << 28);
					}
				}
				if (data.mip1WaterY != null && data.mip1WaterCL != null) {
					short[] wy = data.mip1WaterY;
					int[] wcl = data.mip1WaterCL;
					for (int i = 0; i < 64; i++) {
						if (wy[i] != WebLodChunkData.EMPTY_Y) {
							wcl[i] = (wcl[i] & 0x0FFFFFFF) | (15 << 28);
						}
					}
				}
				return;
			}
			if (data.mip2SolidY != null && data.mip2SolidCL != null) {
				short[] sy = data.mip2SolidY;
				int[] scl = data.mip2SolidCL;
				for (int i = 0; i < 16; i++) {
					if (sy[i] != WebLodChunkData.EMPTY_Y) {
						scl[i] = (scl[i] & 0x0FFFFFFF) | (15 << 28);
					}
				}
				if (data.mip2WaterY != null && data.mip2WaterCL != null) {
					short[] wy = data.mip2WaterY;
					int[] wcl = data.mip2WaterCL;
					for (int i = 0; i < 16; i++) {
						if (wy[i] != WebLodChunkData.EMPTY_Y) {
							wcl[i] = (wcl[i] & 0x0FFFFFFF) | (15 << 28);
						}
					}
				}
				return;
			}
			if (data.l4SolidY != WebLodChunkData.EMPTY_Y) {
				data.l4SolidCL = (data.l4SolidCL & 0x0FFFFFFF) | (15 << 28);
			}
			if (data.l4WaterY != WebLodChunkData.EMPTY_Y) {
				data.l4WaterCL = (data.l4WaterCL & 0x0FFFFFFF) | (15 << 28);
			}
			return;
		}
		short[] sy = data.solidY;
		int[] scl = data.solidColorLight;
		for (int i = 0; i < 256; i++) {
			if (sy[i] != WebLodChunkData.EMPTY_Y) {
				scl[i] = (scl[i] & 0x0FFFFFFF) | (15 << 28);
			}
		}
		if (data.waterY != null && data.waterColorLight != null) {
			short[] wy = data.waterY;
			int[] wcl = data.waterColorLight;
			for (int i = 0; i < 256; i++) {
				if (wy[i] != WebLodChunkData.EMPTY_Y) {
					wcl[i] = (wcl[i] & 0x0FFFFFFF) | (15 << 28);
				}
			}
		}
	}

	private static void pushProceduralRequestIfNeeded(
		final int camCx,
		final int camCz,
		final int vanillaRd,
		final int lodDist,
		final boolean lowEnd
	) {
		ProceduralRequestHook hook = proceduralRequestHook;
		if (hook == null || !enabled || activeDimKey.isEmpty()) {
			return;
		}
		if (!proceduralGenEnabled || lodDist <= vanillaRd) {
			pushProceduralDisable();
			return;
		}
		if (lastReqSent
			&& lastReqEnabled
			&& lastReqEpoch == sessionEpoch
			&& activeDimKey.equals(lastReqDimKey)
			&& camCx == lastReqCamCx
			&& camCz == lastReqCamCz
			&& vanillaRd == lastReqVanillaRd
			&& lodDist == lastReqLodDist
			&& lowEnd == lastReqLowEnd) {
			return;
		}
		lastReqSent = true;
		lastReqEnabled = true;
		lastReqEpoch = sessionEpoch;
		lastReqDimKey = activeDimKey;
		lastReqCamCx = camCx;
		lastReqCamCz = camCz;
		lastReqVanillaRd = vanillaRd;
		lastReqLodDist = lodDist;
		lastReqLowEnd = lowEnd;
		try {
			hook.onRequest(true, sessionEpoch, activeDimKey, camCx, camCz, vanillaRd, lodDist, lowEnd);
		} catch (Throwable t) {
			recordError("proceduralHook", t);
		}
	}

	private static void pushProceduralDisable() {
		sessionEpoch++;
		ProceduralRequestHook hook = proceduralRequestHook;
		if (hook == null) {
			lastReqSent = false;
			lastReqEnabled = false;
			return;
		}
		if (!lastReqSent || lastReqEnabled) {
			lastReqSent = true;
			lastReqEnabled = false;
			lastReqEpoch = sessionEpoch;
			lastReqDimKey = "";
			lastReqCamCx = Integer.MIN_VALUE;
			lastReqCamCz = Integer.MIN_VALUE;
			lastReqVanillaRd = -1;
			lastReqLodDist = -1;
			try {
				hook.onRequest(false, sessionEpoch, "", 0, 0, 0, lodDistanceChunks, isLowEndDevice());
			} catch (Throwable t) {
				recordError("proceduralHookDisable", t);
			}
		}
	}

	private static void recordError(final String phase, final Throwable t) {
		errorCount++;
		String type = t != null ? t.getClass().getSimpleName() : "Error";
		String msg = t != null && t.getMessage() != null ? t.getMessage() : "";
		String combined = msg.isEmpty() ? (phase + ": " + type) : (phase + ": " + type + " - " + msg);
		if (combined.length() > 160) {
			combined = combined.substring(0, 160);
		}
		lastError = combined;
		if (errorCount <= 5 || (errorCount % 100) == 0) {
			System.out.println("[weblod] ERROR (#" + errorCount + ") " + combined);
		}
	}

	private static String escapeJson(final @Nullable String s) {
		if (s == null || s.isEmpty()) {
			return "";
		}
		StringBuilder sb = new StringBuilder(s.length() + 8);
		for (int i = 0; i < s.length(); i++) {
			char c = s.charAt(i);
			switch (c) {
				case '"':
					sb.append("\\\"");
					break;
				case '\\':
					sb.append("\\\\");
					break;
				case '\n':
					sb.append("\\n");
					break;
				case '\r':
					sb.append("\\r");
					break;
				case '\t':
					sb.append("\\t");
					break;
				default:
					if (c >= 0x20) {
						sb.append(c);
					}
					break;
			}
		}
		return sb.toString();
	}
}
