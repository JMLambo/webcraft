package net.minecraft.client.web.lod;

import com.mojang.blaze3d.systems.RenderSystem;
import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.commands.CommandEncoder;
import com.mojang.renderpearl.api.device.GpuDevice;
import it.unimi.dsi.fastutil.longs.Long2ObjectOpenHashMap;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.IntBuffer;
import java.util.Arrays;
import java.util.function.Supplier;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.renderer.LevelRenderer;
import net.minecraft.client.renderer.ViewArea;
import net.minecraft.client.renderer.chunk.CompiledSectionMesh;
import net.minecraft.client.renderer.chunk.SectionRenderDispatcher;
import net.minecraft.client.web.shaderpack.ShaderBlockIds;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.levelgen.Heightmap;
import org.jspecify.annotations.Nullable;

/**
 * Greedy-merged LOD region mesher (4x4 chunks = 64x64 blocks per region) producing exact
 * 28-byte {@code DefaultVertexFormat.BLOCK} vertex buffers for {@code RenderPipelines.SOLID_TERRAIN}
 * and {@code RenderPipelines.TRANSLUCENT_TERRAIN}.
 *
 * <p>Features:
 * <ul>
 *   <li>4 detail rings (Mip 0: 1x1, Mip 1: 2x2, Mip 2: 4x4, Mip 3: 8x8 blocks/cell)</li>
 *   <li>2D greedy rectangle merging on solid and water top surfaces</li>
 *   <li>Cross-region neighbor lookup + horizontally merged N/S/E/W cliff skirts</li>
 *   <li>Exact Minecraft directional shading (Top 1.0, N/S 0.8, E/W 0.6) + cliff-face tone shift</li>
 *   <li>Water depth seabed darkening + translucent depth-tinted water surface at {@code y + 0.88}</li>
 *   <li>Zero steady-state heap churn (reusable scratch grids &amp; vertex staging arrays)</li>
 * </ul>
 */
final class WebLodMesher {
	static final int REGION_SHIFT = 2; // 4x4 chunks per render region
	static final int REGION_CHUNKS = 1 << REGION_SHIFT; // 4
	static final int REGION_BLOCKS = REGION_CHUNKS << 4; // 64
	static final int VERTEX_INTS = 7; // 28 bytes (DefaultVertexFormat.BLOCK)
	static final int VERTEX_BYTES = VERTEX_INTS * 4;

	private static final short EMPTY_Y = WebLodChunkData.EMPTY_Y;
	private static final short VANILLA_SKIP_Y = (short) (WebLodChunkData.EMPTY_Y + 1);
	private static final short WATER_SKIP_Y = VANILLA_SKIP_Y;

	private static final int SHADE_TOP = 256;    // 1.00
	private static final int SHADE_NS = 205;     // 0.80
	private static final int SHADE_EW = 154;     // 0.60
	private static final int SHADE_BOTTOM = 128; // 0.50

	// ShaderBlockIds UV2.x bits 8..10 face normal tags (ONLY packed when ShaderBlockIds.active == true!)
	static final int SHADER_FACE_DOWN = 1 << 8;
	static final int SHADER_FACE_UP = 2 << 8;
	static final int SHADER_FACE_NORTH = 3 << 8;
	static final int SHADER_FACE_SOUTH = 4 << 8;
	static final int SHADER_FACE_WEST = 5 << 8;
	static final int SHADER_FACE_EAST = 6 << 8;

	private static final float WATER_SURFACE_OFFSET = 0.88F;
	private static final float BORDER_SINK_Y = 0.16F;
	static final int EDGE_SKIRT_DEPTH_DRY = 3;
	static final int VANILLA_BORDER_SKIRT_DEPTH_DRY = 4;
	static final int VANILLA_BORDER_SKIRT_DEPTH_WATER = 2;
	private static final int REGION_BOUNDS_SKIRT_PAD = 4;
	private static final int DEEP_SEABED_COALESCE_DEPTH = 6;
	private static final int DEEP_SEABED_RELAXED_COALESCE_DEPTH = 8;
	private static final int DEEP_OCEAN_WATER_4X4_MIN_DEPTH = 4;
	private static final BlockPos.MutableBlockPos SKIP_CHECK_POS = new BlockPos.MutableBlockPos();
	private static final Supplier<String> LABEL_LOD_SOLID = () -> "WebLOD Solid";
	private static final Supplier<String> LABEL_LOD_WATER = () -> "WebLOD Water";
	static final int ATLAS_RING_EXTRA_DESKTOP = 16;
	static final int ATLAS_RING_EXTRA_LOW_END = 8;
	static final int MAX_ATLAS_CLIFF_TILES_DESKTOP = 14;
	static final int MAX_ATLAS_CLIFF_TILES_LOW_END = 8;
	static final int MAX_ATLAS_CLIFF_TILES = MAX_ATLAS_CLIFF_TILES_DESKTOP;
	static final float GRAIN_UV_SCALE = 16.0F / WebLodRenderer.GRAIN_TEX_SIZE; // 16 texels per Minecraft block

	// Reusable scratch grids for up to 64x64 + 1-cell border halo (= 66x66)
	private static final int MAX_DIM = REGION_BLOCKS; // 64
	private static final int MAX_PAD = MAX_DIM + 2;   // 66
	private static final int MAX_PAD_CELLS = MAX_PAD * MAX_PAD;
	private static final int MAX_CELLS = MAX_DIM * MAX_DIM;

	private final short[] padSolidY = new short[MAX_PAD_CELLS];
	private final short[] padWaterY = new short[MAX_PAD_CELLS];
	private final short[] padSolidBottomY = new short[MAX_PAD_CELLS];
	private final short[] padSubSolidY = new short[MAX_PAD_CELLS];
	private final boolean[] padOverhangExposed = new boolean[MAX_PAD_CELLS];
	private final int[] overhangBfsQueue = new int[MAX_PAD_CELLS];
	private final short[] subSolidYGrid = new short[MAX_CELLS];
	private final int[] subSolidCLGrid = new int[MAX_CELLS];
	private final byte[] subSolidMatGrid = new byte[MAX_CELLS];
	private boolean regionHasOverhangs;
	private final int[] solidCL = new int[MAX_CELLS];
	private final int[] solidTopRgb = new int[MAX_CELLS];
	private final int[] solidMergeKey = new int[MAX_CELLS];
	private final byte[] solidMatGrid = new byte[MAX_CELLS];
	private final byte[] solidWaterDepth = new byte[MAX_CELLS];
	private final int[] waterCL = new int[MAX_CELLS];
	private final byte[] waterAlpha = new byte[MAX_CELLS];
	private final boolean[] borderCell = new boolean[MAX_CELLS];
	private final boolean[] visited = new boolean[MAX_CELLS];

	// Reusable growable vertex staging arrays (int32 = 4 bytes; package-private for self-tests)
	int[] opaqueInts = new int[16384];
	int opaqueIntCount;
	int[] waterInts = new int[4096];
	int waterIntCount;
	private boolean activeShaderTagged;
	private int activeWaterBlockBits;
	private @Nullable ByteBuffer uploadScratch;
	private @Nullable IntBuffer uploadIntScratch;

	static long regionKey(final int cx, final int cz) {
		return ChunkPos.pack(cx >> REGION_SHIFT, cz >> REGION_SHIFT);
	}

	static int desiredMipForDistance(final int chebyshevChunks, final int currentMip) {
		return desiredMipForDistance(chebyshevChunks, currentMip, false);
	}

	static int desiredMipForDistance(final int chebyshevChunks, final int currentMip, final boolean lowEnd) {
		// Hysteresis prevents mip thrashing when walking back and forth across a ring boundary.
		// Low-end / Chromebook profile keeps crisp 1x1 Mip 0 live Atlas hugging the vd=8 vanilla border
		// (r <= 9, hysteresis 11) and steps into 2x2 Mip 1 live Atlas at r > 9, slashing Mip 0 VBOs ~3x!
		if (lowEnd) {
			if (currentMip >= 0) {
				if (currentMip == 0 && chebyshevChunks <= 11) return 0;
				if (currentMip == 1 && chebyshevChunks >= 8 && chebyshevChunks <= 26) return 1;
				if (currentMip == 2 && chebyshevChunks >= 22 && chebyshevChunks <= 40) return 2;
				if (currentMip == 3 && chebyshevChunks >= 36 && chebyshevChunks <= 54) return 3;
				if (currentMip == 4 && chebyshevChunks >= 48) return 4;
			}
			if (chebyshevChunks <= 9) return 0;
			if (chebyshevChunks <= 24) return 1;
			if (chebyshevChunks <= 38) return 2;
			if (chebyshevChunks <= 52) return 3;
			return 4;
		}
		if (currentMip >= 0) {
			if (currentMip == 0 && chebyshevChunks <= 18) return 0;
			if (currentMip == 1 && chebyshevChunks >= 14 && chebyshevChunks <= 34) return 1;
			if (currentMip == 2 && chebyshevChunks >= 30 && chebyshevChunks <= 50) return 2;
			if (currentMip == 3 && chebyshevChunks >= 46 && chebyshevChunks <= 68) return 3;
			if (currentMip == 4 && chebyshevChunks >= 60) return 4;
		}
		if (chebyshevChunks <= 16) return 0;
		if (chebyshevChunks <= 32) return 1;
		if (chebyshevChunks <= 48) return 2;
		if (chebyshevChunks <= 64) return 3;
		return 4;
	}

	static boolean shouldUseAtlasTextures(
		final int distChunks,
		final int mip,
		final int vanillaRenderDist,
		final boolean lowEnd,
		final boolean currentlyAtlas
	) {
		if (mip > 1) {
			return false;
		}
		int maxDist = vanillaRenderDist + (lowEnd ? ATLAS_RING_EXTRA_LOW_END : ATLAS_RING_EXTRA_DESKTOP);
		return distChunks <= (currentlyAtlas ? (maxDist + 2) : maxDist);
	}

	static @Nullable ViewArea resolveViewArea() {
		try {
			Minecraft mc = Minecraft.getInstance();
			if (mc == null) {
				return null;
			}
			LevelRenderer lr = mc.levelRenderer;
			return lr != null ? lr.viewArea() : null;
		} catch (Throwable ignored) {
			return null;
		}
	}

	private static boolean isSectionCompiledInViewArea(
		final ViewArea viewArea,
		final int wx,
		final int wy,
		final int wz
	) {
		SKIP_CHECK_POS.set(wx, wy, wz);
		SectionRenderDispatcher.RenderSection rs = viewArea.getRenderSectionAt(SKIP_CHECK_POS);
		if (rs == null) {
			return false;
		}
		BlockPos origin = rs.getRenderOrigin();
		// Guard against RotatingSectionStorage modulo-wrap aliasing an unrelated chunk
		if (origin.getX() != wx || origin.getY() != wy || origin.getZ() != wz) {
			return false;
		}
		return rs.getSectionMesh() != CompiledSectionMesh.UNCOMPILED;
	}

	static boolean isVanillaChunkCompiledAnySurface(
		final boolean topCompiled,
		final boolean belowCompiled,
		final boolean centerSurfaceCompiled
	) {
		return topCompiled || belowCompiled || centerSurfaceCompiled;
	}

	private static boolean isVanillaChunkCompiled(
		final ClientLevel level,
		final @Nullable ViewArea viewArea,
		final int cx,
		final int cz,
		final LevelChunk chunk
	) {
		if (viewArea == null) {
			return true; // Headless unit-test fallback when Minecraft/ViewArea is absent
		}
		int topSecIdx = chunk.getHighestFilledSectionIndex();
		if (topSecIdx < 0) {
			return true;
		}
		int minSecY = level.getMinSectionY();
		int topSecY = minSecY + topSecIdx;
		int wx = cx << 4;
		int wz = cz << 4;
		// Check topSecY, topSecY - 1, and center WORLD_SURFACE section with OR (||):
		// In shallow coves/plains where topSecY - 1 is buried underground stone, SectionOcclusionGraph
		// keeps topSecY - 1 UNCOMPILED forever; OR skips LOD cleanly while preserving zero-moat on
		// truly uncompiled outer vanilla chunks (which have 0 compiled sections).
		if (isSectionCompiledInViewArea(viewArea, wx, topSecY << 4, wz)) {
			return true;
		}
		if (topSecY - 1 >= minSecY && isSectionCompiledInViewArea(viewArea, wx, (topSecY - 1) << 4, wz)) {
			return true;
		}
		try {
			int centerSurfSecY = chunk.getHeight(Heightmap.Types.WORLD_SURFACE, 8, 8) >> 4;
			if (centerSurfSecY >= minSecY && centerSurfSecY < topSecY - 1
				&& isSectionCompiledInViewArea(viewArea, wx, centerSurfSecY << 4, wz)) {
				return true;
			}
		} catch (Throwable ignored) {
		}
		return false;
	}

	/**
	 * Single-pass region AABB-culled computation of both the 16-bit vanilla solid skip mask (low 16 bits)
	 * and the 16-bit vanilla water skip mask (bits 16..31). Eliminates redundant {@code ViewArea},
	 * {@code getChunkNow}, and compiled-section lookups and rejects far regions in O(1).
	 */
	static long computeVanillaAndWaterSkipMasks(
		final int rx,
		final int rz,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final @Nullable ClientLevel level
	) {
		return computeVanillaAndWaterSkipMasks(rx, rz, camChunkX, camChunkZ, vanillaRenderDist, level, null, false);
	}

	static long computeVanillaAndWaterSkipMasks(
		final int rx,
		final int rz,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final @Nullable ClientLevel level,
		final @Nullable ViewArea preResolvedViewArea
	) {
		return computeVanillaAndWaterSkipMasks(rx, rz, camChunkX, camChunkZ, vanillaRenderDist, level, preResolvedViewArea, true);
	}

	private static long computeVanillaAndWaterSkipMasks(
		final int rx,
		final int rz,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final @Nullable ClientLevel level,
		final @Nullable ViewArea preResolvedViewArea,
		final boolean viewAreaResolved
	) {
		if (level == null) {
			return 0L;
		}
		final int waterRadius = Math.max(1, vanillaRenderDist);
		final int waterRadiusSq = waterRadius * waterRadius;
		final int baseCx = rx << REGION_SHIFT;
		final int baseCz = rz << REGION_SHIFT;
		// O(1) region AABB early-reject: skips 95%+ of regions outside vanilla render distance
		final int minDx = camChunkX < baseCx ? (baseCx - camChunkX)
			: (camChunkX > baseCx + REGION_CHUNKS - 1 ? (camChunkX - (baseCx + REGION_CHUNKS - 1)) : 0);
		final int minDz = camChunkZ < baseCz ? (baseCz - camChunkZ)
			: (camChunkZ > baseCz + REGION_CHUNKS - 1 ? (camChunkZ - (baseCz + REGION_CHUNKS - 1)) : 0);
		if (minDx * minDx + minDz * minDz > waterRadiusSq) {
			return 0L;
		}

		final ViewArea viewArea = viewAreaResolved ? preResolvedViewArea : resolveViewArea();
		final int skipRadius = Math.max(1, vanillaRenderDist - 1);
		final int skipRadiusSq = skipRadius * skipRadius;
		int vanillaMask = 0;
		int waterMask = 0;

		for (int lz = 0; lz < REGION_CHUNKS; lz++) {
			int cz = baseCz + lz;
			int dz = cz - camChunkZ;
			int dzSq = dz * dz;
			for (int lx = 0; lx < REGION_CHUNKS; lx++) {
				int cx = baseCx + lx;
				int dx = cx - camChunkX;
				int distSq = dx * dx + dzSq;
				if (distSq <= waterRadiusSq) {
					LevelChunk chunk = level.getChunkSource().getChunkNow(cx, cz);
					if (chunk != null && !chunk.isEmpty() && isVanillaChunkCompiled(level, viewArea, cx, cz, chunk)) {
						int bit = 1 << ((lz << REGION_SHIFT) | lx);
						waterMask |= bit;
						if (distSq < skipRadiusSq) {
							vanillaMask |= bit;
						}
					}
				}
			}
		}
		return (((long) waterMask) << 16) | (vanillaMask & 0xFFFFL);
	}

	/**
	 * Computes the 16-bit mask of chunks inside region {@code (rx, rz)} that are solidly covered
	 * by compiled vanilla chunks and should be skipped by LOD meshing.
	 */
	static int computeVanillaSkipMask(
		final int rx,
		final int rz,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final @Nullable ClientLevel level
	) {
		return (int) (computeVanillaAndWaterSkipMasks(rx, rz, camChunkX, camChunkZ, vanillaRenderDist, level) & 0xFFFFL);
	}

	/**
	 * Computes the 16-bit mask of chunks inside region {@code (rx, rz)} whose LOD water should be
	 * skipped because compiled vanilla chunks already render translucent water there.
	 */
	static int computeWaterSkipMask(
		final int rx,
		final int rz,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final @Nullable ClientLevel level
	) {
		return (int) ((computeVanillaAndWaterSkipMasks(rx, rz, camChunkX, camChunkZ, vanillaRenderDist, level) >>> 16) & 0xFFFFL);
	}

	/**
	 * Builds greedy-merged opaque and translucent water meshes for region {@code region} and uploads
	 * them to native RenderPearl {@link GpuBuffer}s. Must be called when no {@code RenderPass} is open.
	 */
	void rebuildRegion(
		final LodRegionMesh region,
		final int mipLevel,
		final int vanillaSkipMask,
		final int waterSkipMask,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final int worldMinY,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final long nowMillis
	) {
		rebuildRegion(region, mipLevel, vanillaSkipMask, waterSkipMask, camChunkX, camChunkZ,
			vanillaRenderDist, worldMinY, chunkCache, nowMillis, false, null);
	}

	void rebuildRegion(
		final LodRegionMesh region,
		final int mipLevel,
		final int vanillaSkipMask,
		final int waterSkipMask,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final int worldMinY,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final long nowMillis,
		final boolean wantAtlasTextures,
		final WebLodMaterials.@Nullable AtlasUvCache atlasCache
	) {
		rebuildRegion(region, mipLevel, vanillaSkipMask, waterSkipMask, camChunkX, camChunkZ,
			vanillaRenderDist, worldMinY, chunkCache, nowMillis, wantAtlasTextures, atlasCache, false);
	}

	void rebuildRegion(
		final LodRegionMesh region,
		final int mipLevel,
		final int vanillaSkipMask,
		final int waterSkipMask,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final int worldMinY,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final long nowMillis,
		final boolean wantAtlasTextures,
		final WebLodMaterials.@Nullable AtlasUvCache atlasCache,
		final boolean lowEnd
	) {
		final boolean shaderTagged = ShaderBlockIds.active;
		final int shaderBlockVer = ShaderBlockIds.version;
		final int waterBlockBits = shaderTagged ? ShaderBlockIds.waterBits() : 0;
		rebuildRegionInternal(region, mipLevel, vanillaSkipMask, waterSkipMask, camChunkX, camChunkZ,
			vanillaRenderDist, worldMinY, chunkCache, nowMillis, wantAtlasTextures, atlasCache, lowEnd,
			shaderTagged, shaderBlockVer, waterBlockBits);
	}

	/** Package-private overload allowing headless tests to verify UV2 shader face/water bit tagging. */
	void rebuildRegionForShaderTest(
		final LodRegionMesh region,
		final int mipLevel,
		final int vanillaSkipMask,
		final int waterSkipMask,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final int worldMinY,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final long nowMillis,
		final boolean wantAtlasTextures,
		final WebLodMaterials.@Nullable AtlasUvCache atlasCache,
		final boolean lowEnd,
		final boolean shaderTagged,
		final int shaderBlockVer,
		final int waterBlockBits
	) {
		rebuildRegionInternal(region, mipLevel, vanillaSkipMask, waterSkipMask, camChunkX, camChunkZ,
			vanillaRenderDist, worldMinY, chunkCache, nowMillis, wantAtlasTextures, atlasCache, lowEnd,
			shaderTagged, shaderBlockVer, waterBlockBits);
	}

	private void rebuildRegionInternal(
		final LodRegionMesh region,
		final int mipLevel,
		final int vanillaSkipMask,
		final int waterSkipMask,
		final int camChunkX,
		final int camChunkZ,
		final int vanillaRenderDist,
		final int worldMinY,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache,
		final long nowMillis,
		final boolean wantAtlasTextures,
		final WebLodMaterials.@Nullable AtlasUvCache atlasCache,
		final boolean lowEnd,
		final boolean shaderTagged,
		final int shaderBlockVer,
		final int waterBlockBits
	) {
		final int rx = region.regionX;
		final int rz = region.regionZ;
		final int baseCx = rx << REGION_SHIFT;
		final int baseCz = rz << REGION_SHIFT;
		final int clampedMip = Math.max(0, Math.min(4, mipLevel));
		final boolean useAtlas = (clampedMip <= 1) && wantAtlasTextures && atlasCache != null && atlasCache.isReady();
		final int cellSize = 1 << clampedMip;        // 1, 2, 4, 8, 16 blocks
		final int cellsPerChunk = 16 >>> clampedMip; // 16, 8, 4, 2, 1
		final int dim = REGION_CHUNKS * cellsPerChunk; // 64, 32, 16, 8, 4
		final int pad = dim + 2;

		region.builtMipLevel = clampedMip;
		region.builtVanillaMask = vanillaSkipMask;
		region.builtWaterMask = waterSkipMask;
		region.builtTexturedAtlas = useAtlas;
		region.builtAtlasVersion = useAtlas ? atlasCache.atlasVersion : 0;
		region.builtShaderTagged = shaderTagged;
		region.builtShaderBlockVersion = shaderBlockVer;
		region.dirty = false;
		this.activeShaderTagged = shaderTagged;
		this.activeWaterBlockBits = shaderTagged ? waterBlockBits : 0;

		if (vanillaSkipMask == 0xFFFF) {
			region.setEmpty();
			return;
		}

		// Clear padded grids
		final int padCells = pad * pad;
		final int interiorCells = dim * dim;
		Arrays.fill(this.padSolidY, 0, padCells, EMPTY_Y);
		Arrays.fill(this.padWaterY, 0, padCells, EMPTY_Y);
		this.regionHasOverhangs = false;
		Arrays.fill(this.borderCell, 0, interiorCells, false);
		Arrays.fill(this.solidWaterDepth, 0, interiorCells, (byte) 0);
		if (useAtlas) {
			Arrays.fill(this.solidMatGrid, 0, interiorCells, WebLodMaterials.MAT_NONE);
		}

		int minY = Integer.MAX_VALUE;
		int maxY = Integer.MIN_VALUE;
		boolean anySolid = false;
		boolean anyWater = false;
		boolean anyBorderCell = false;
		short minWaterY = Short.MAX_VALUE;
		short maxWaterY = Short.MIN_VALUE;
		boolean anyExposedDryCell = false;

		final int overlapOuterSq = vanillaRenderDist * vanillaRenderDist;
		final int chunkShift = Integer.numberOfTrailingZeros(cellsPerChunk);

		// 1. Populate interior from the 4x4 chunks of this region
		for (int czOff = 0; czOff < REGION_CHUNKS; czOff++) {
			final int cz = baseCz + czOff;
			final int dz = cz - camChunkZ;
			final int dzSq = dz * dz;
			for (int cxOff = 0; cxOff < REGION_CHUNKS; cxOff++) {
				final int bit = 1 << ((czOff << REGION_SHIFT) | cxOff);
				final int cx = baseCx + cxOff;
				final int gxBase = cxOff << chunkShift;
				final int gzBase = czOff << chunkShift;

				if ((vanillaSkipMask & bit) != 0) {
					for (int lz = 0; lz < cellsPerChunk; lz++) {
						int padRow = (gzBase + lz + 1) * pad + gxBase + 1;
						for (int lx = 0; lx < cellsPerChunk; lx++) {
							this.padSolidY[padRow + lx] = VANILLA_SKIP_Y;
							this.padWaterY[padRow + lx] = WATER_SKIP_Y;
						}
					}
					continue;
				}

				WebLodChunkData chunk = chunkCache.get(ChunkPos.pack(cx, cz));
				if (chunk == null || !chunk.hasAnyData) {
					continue;
				}

				final int dx = cx - camChunkX;
				final boolean isOverlapBorder = (dx * dx + dzSq) <= overlapOuterSq;
				if (isOverlapBorder) {
					anyBorderCell = true;
				}
				final boolean skipChunkWater = (waterSkipMask & bit) != 0;

				if (clampedMip == 4) {
					// Zero-allocation L4 (1x1 per chunk) direct scalar path for 64..256ch distant horizons
					final int dIdx = gzBase * dim + gxBase;
					final int pIdx = (gzBase + 1) * pad + gxBase + 1;
					final short sy = chunk.l4SolidY();
					final short wy = chunk.l4WaterY();
					this.borderCell[dIdx] = isOverlapBorder;

					if (sy != EMPTY_Y) {
						anySolid = true;
						this.padSolidY[pIdx] = sy;
						int cl = chunk.l4SolidCL();
						this.solidCL[dIdx] = cl;
						int rgb = cl & 0xFFFFFF;
						int depth = (wy != EMPTY_Y && wy > sy) ? Math.min(24, wy - sy) : 0;
						this.solidWaterDepth[dIdx] = (byte) depth;
						if (depth > 0) {
							rgb = tintUnderwaterSeabed(rgb, depth);
						}
						// Slightly coarser 4-5-4 color quantization on ultra-distant L4 horizon boosts greedy merge
						rgb &= 0xF0F8F0;
						this.solidTopRgb[dIdx] = rgb;
						this.solidMergeKey[dIdx] = (cl & 0xFF000000) | rgb;
						if (sy < minY) minY = sy;
						if (sy > maxY) maxY = sy;
					}

					if (skipChunkWater) {
						if (wy != EMPTY_Y) {
							this.padWaterY[pIdx] = WATER_SKIP_Y;
						} else if (sy > VANILLA_SKIP_Y) {
							anyExposedDryCell = true;
						}
					} else if (wy != EMPTY_Y) {
						anyWater = true;
						this.padWaterY[pIdx] = wy;
						if (wy < minWaterY) minWaterY = wy;
						if (wy > maxWaterY) maxWaterY = wy;
						int wcl = chunk.l4WaterCL();
						wcl = (wcl & 0xFF000000) | (wcl & 0xF0F8F0);
						this.waterCL[dIdx] = wcl;
						int depth = (sy != EMPTY_Y && wy > sy) ? Math.min(20, wy - sy) : 8;
						int alpha = Math.min(238, 178 + depth * 3) & 0xF0;
						this.waterAlpha[dIdx] = (byte) alpha;
						if (wy < minY) minY = wy;
						if (wy > maxY) maxY = wy;
					} else if (sy > VANILLA_SKIP_Y) {
						anyExposedDryCell = true;
					}
					continue;
				}

				final short[] cSolidY = chunk.solidYForMip(clampedMip);
				final int[] cSolidCL = chunk.solidColorLightForMip(clampedMip);
				final @Nullable byte[] cSolidMat = useAtlas ? chunk.solidMatForMip(clampedMip) : null;
				final short[] cWaterY = chunk.waterYForMip(clampedMip);
				final int[] cWaterCL = chunk.waterColorLightForMip(clampedMip);
				final @Nullable short[] cBotY = clampedMip <= 1 ? chunk.solidBottomYForMip(clampedMip) : null;
				final @Nullable short[] cSubY = cBotY != null ? chunk.subSolidYForMip(clampedMip) : null;
				final @Nullable int[] cSubCL = cBotY != null ? chunk.subSolidCLForMip(clampedMip) : null;
				final @Nullable byte[] cSubMat = (cBotY != null && useAtlas) ? chunk.subSolidMatForMip(clampedMip) : null;
				final boolean chunkHasOH = cBotY != null && cSubY != null && cSubCL != null;
				if (chunkHasOH) {
					ensureOverhangScratchCleared(dim, pad);
				}

				for (int lz = 0; lz < cellsPerChunk; lz++) {
					final int srcRow = lz << chunkShift;
					final int gz = gzBase + lz;
					final int dstRow = gz * dim + gxBase;
					final int padRow = (gz + 1) * pad + gxBase + 1;

					for (int lx = 0; lx < cellsPerChunk; lx++) {
						final int sIdx = srcRow + lx;
						final int dIdx = dstRow + lx;
						final int pIdx = padRow + lx;
						final short sy = cSolidY[sIdx];
						final short wy = cWaterY != null ? cWaterY[sIdx] : EMPTY_Y;
						final short sBot = (chunkHasOH && sy != EMPTY_Y) ? cBotY[sIdx] : EMPTY_Y;

						this.borderCell[dIdx] = isOverlapBorder;

						if (sy != EMPTY_Y) {
							anySolid = true;
							this.padSolidY[pIdx] = sy;
							int cl = cSolidCL[sIdx];
							this.solidCL[dIdx] = cl;
							int rgb = cl & 0xFFFFFF;
							int depth = (wy != EMPTY_Y && wy > sy) ? Math.min(24, wy - sy) : 0;
							this.solidWaterDepth[dIdx] = (byte) depth;
							if (useAtlas) {
								this.solidMatGrid[dIdx] = cSolidMat != null ? cSolidMat[sIdx] : WebLodMaterials.MAT_NONE;
								this.solidTopRgb[dIdx] = rgb;
							} else {
								if (depth > 0) {
									// Darken underwater seabed proportionally to water depth
									rgb = tintUnderwaterSeabed(rgb, depth);
								}
								if (clampedMip >= 1) {
									// 5-6-5 color quantization on distant mip rings boosts 2D greedy merging 2x-4x
									rgb &= 0xF8FCF8;
								}
								this.solidTopRgb[dIdx] = rgb;
								this.solidMergeKey[dIdx] = (cl & 0xFF000000) | rgb;
							}
							if (sy < minY) minY = sy;
							if (sy > maxY) maxY = sy;
							if (sBot != EMPTY_Y) {
								this.padSolidBottomY[pIdx] = sBot;
								short subY = cSubY[sIdx];
								this.padSubSolidY[pIdx] = subY;
								this.subSolidYGrid[dIdx] = subY;
								this.subSolidCLGrid[dIdx] = cSubCL[sIdx];
								if (useAtlas) {
									this.subSolidMatGrid[dIdx] = cSubMat != null ? cSubMat[sIdx] : WebLodMaterials.MAT_NONE;
								}
								if (sBot < minY) minY = sBot;
								if (subY != EMPTY_Y && subY < minY) minY = subY;
							}
						}

						if (skipChunkWater) {
							if (wy != EMPTY_Y) {
								// Mark water as vanilla-covered so adjacent outer ocean never emits a vertical border wall
								this.padWaterY[pIdx] = WATER_SKIP_Y;
							} else if (sy > VANILLA_SKIP_Y) {
								anyExposedDryCell = true;
							}
						} else if (wy != EMPTY_Y) {
							anyWater = true;
							this.padWaterY[pIdx] = wy;
							if (wy < minWaterY) minWaterY = wy;
							if (wy > maxWaterY) maxWaterY = wy;
							int wcl = cWaterCL[sIdx];
							if (clampedMip >= 1) {
								wcl = (wcl & 0xFF000000) | (wcl & 0xF8FCF8);
							}
							this.waterCL[dIdx] = wcl;
							int depth;
							if (sBot != EMPTY_Y && wy < sBot) {
								short subY = this.subSolidYGrid[dIdx];
								depth = (subY > VANILLA_SKIP_Y && wy > subY) ? Math.min(20, wy - subY) : 6;
							} else {
								depth = (sy != EMPTY_Y && wy > sy) ? Math.min(20, wy - sy) : 8;
							}
							int alpha = Math.min(238, 178 + depth * 3);
							if (clampedMip >= 1) {
								alpha &= 0xF0; // Bucket alpha on distant water for huge ocean quads
							}
							this.waterAlpha[dIdx] = (byte) alpha;
							if (wy < minY) minY = wy;
							if (wy > maxY) maxY = wy;
						} else if (sy > VANILLA_SKIP_Y) {
							anyExposedDryCell = true;
						}
					}
				}
			}
		}

		if (!anySolid && !anyWater) {
			region.setEmpty();
			return;
		}

		// 2. Populate 1-cell border halo from neighboring chunks for crack-free region edges
		populateHalo(baseCx, baseCz, clampedMip, cellsPerChunk, dim, pad, chunkCache);
		if (this.regionHasOverhangs && clampedMip <= 1) {
			computeOverhangExposure(dim, pad);
		}

		// Provably skip the 64x64x4 water-skirt scan on uniform flat open-ocean regions
		final boolean needWaterSkirts = anyWater
			&& (anyExposedDryCell || minWaterY != maxWaterY || haloHasExposedWaterDrop(minWaterY, dim, pad));

		// 3. Emit either live resource-pack Atlas quads (Mip 0 + Mip 1) or greedy-merged pixel-grain quads (Mip 2..4)
		this.opaqueIntCount = 0;
		this.waterIntCount = 0;

		if (useAtlas) {
			final int maxCliffTiles = lowEnd ? MAX_ATLAS_CLIFF_TILES_LOW_END : MAX_ATLAS_CLIFF_TILES_DESKTOP;
			if (anySolid) {
				emitAtlasSolidTops(dim, pad, cellSize, atlasCache);
				emitAtlasSolidSkirts(dim, pad, cellSize, clampedMip, worldMinY, maxCliffTiles, atlasCache);
				if (this.regionHasOverhangs && clampedMip <= 1) {
					emitOverhangUndersidesAndFloors(dim, pad, cellSize, clampedMip, worldMinY, maxCliffTiles, atlasCache);
				}
			}
			if (anyWater) {
				emitAtlasWaterTops(dim, pad, cellSize, atlasCache);
				if (needWaterSkirts) {
					emitAtlasWaterSkirts(dim, pad, cellSize, atlasCache);
				}
			}
		} else {
			if (anySolid) {
				emitGreedySolidTops(dim, pad, cellSize, anyBorderCell);
				emitGreedySolidSkirts(dim, pad, cellSize, clampedMip, worldMinY, anyBorderCell);
				if (this.regionHasOverhangs && clampedMip <= 1) {
					emitOverhangUndersidesAndFloors(dim, pad, cellSize, clampedMip, worldMinY, MAX_ATLAS_CLIFF_TILES_LOW_END, null);
				}
			}
			if (anyWater) {
				emitGreedyWaterTops(dim, pad, cellSize);
				if (needWaterSkirts) {
					emitGreedyWaterSkirts(dim, pad, cellSize);
				}
			}
		}

		int opaqueQuads = this.opaqueIntCount / (VERTEX_INTS * 4);
		int waterQuads = this.waterIntCount / (VERTEX_INTS * 4);

		region.minY = (float) Math.max(worldMinY, minY - REGION_BOUNDS_SKIRT_PAD);
		region.maxY = (float) (maxY + 2);
		region.upload(this, this.opaqueInts, this.opaqueIntCount, opaqueQuads,
			this.waterInts, this.waterIntCount, waterQuads, nowMillis);
	}

	private void ensureOverhangScratchCleared(final int dim, final int pad) {
		if (this.regionHasOverhangs) {
			return;
		}
		this.regionHasOverhangs = true;
		final int padCells = pad * pad;
		final int interiorCells = dim * dim;
		Arrays.fill(this.padSolidBottomY, 0, padCells, EMPTY_Y);
		Arrays.fill(this.padSubSolidY, 0, padCells, EMPTY_Y);
		Arrays.fill(this.padOverhangExposed, 0, padCells, false);
		Arrays.fill(this.subSolidYGrid, 0, interiorCells, EMPTY_Y);
		Arrays.fill(this.subSolidMatGrid, 0, interiorCells, WebLodMaterials.MAT_NONE);
	}

	/**
	 * Marks only overhang/cave cells connected to an exterior cliff drop ({@code nbSy < sBot}) or
	 * sunlit gap ({@code subSky > 0}) as exposed so completely sealed underground pockets emit zero quads.
	 */
	private void computeOverhangExposure(final int dim, final int pad) {
		final short[] pSY = this.padSolidY;
		final short[] pBot = this.padSolidBottomY;
		final boolean[] exp = this.padOverhangExposed;
		final int[] queue = this.overhangBfsQueue;
		int qHead = 0;
		int qTail = 0;

		// Seed halo overhangs as exposed so cross-region caves stay seamlessly open
		final int southRowBase = (dim + 1) * pad;
		for (int gx = 1; gx <= dim; gx++) {
			if (pBot[gx] != EMPTY_Y) { exp[gx] = true; queue[qTail++] = gx; }
			int sIdx = southRowBase + gx;
			if (pBot[sIdx] != EMPTY_Y) { exp[sIdx] = true; queue[qTail++] = sIdx; }
		}
		for (int gz = 1; gz <= dim; gz++) {
			int wIdx = gz * pad;
			if (pBot[wIdx] != EMPTY_Y) { exp[wIdx] = true; queue[qTail++] = wIdx; }
			int eIdx = wIdx + dim + 1;
			if (pBot[eIdx] != EMPTY_Y) { exp[eIdx] = true; queue[qTail++] = eIdx; }
		}

		for (int gz = 0; gz < dim; gz++) {
			final int row = gz * dim;
			final int padRow = (gz + 1) * pad + 1;
			final int northRow = gz * pad + 1;
			final int southRow = (gz + 2) * pad + 1;
			for (int gx = 0; gx < dim; gx++) {
				final int pIdx = padRow + gx;
				final short sBot = pBot[pIdx];
				if (sBot == EMPTY_Y || pSY[pIdx] <= VANILLA_SKIP_Y) {
					continue;
				}
				final int subSky = (this.subSolidCLGrid[row + gx] >>> 28) & 0xF;
				if (subSky > 0
					|| pSY[northRow + gx] < sBot
					|| pSY[southRow + gx] < sBot
					|| pSY[pIdx - 1] < sBot
					|| pSY[pIdx + 1] < sBot) {
					exp[pIdx] = true;
					queue[qTail++] = pIdx;
				}
			}
		}

		// Flood-fill exposure through connected overhang cells (e.g. deeper cave tunnels)
		while (qHead < qTail) {
			final int cur = queue[qHead++];
			final int cx = cur % pad;
			final int cz = cur / pad;
			if (cz > 1) {
				int nb = cur - pad;
				if (!exp[nb] && pBot[nb] != EMPTY_Y) { exp[nb] = true; queue[qTail++] = nb; }
			}
			if (cz < dim) {
				int nb = cur + pad;
				if (!exp[nb] && pBot[nb] != EMPTY_Y) { exp[nb] = true; queue[qTail++] = nb; }
			}
			if (cx > 1) {
				int nb = cur - 1;
				if (!exp[nb] && pBot[nb] != EMPTY_Y) { exp[nb] = true; queue[qTail++] = nb; }
			}
			if (cx < dim) {
				int nb = cur + 1;
				if (!exp[nb] && pBot[nb] != EMPTY_Y) { exp[nb] = true; queue[qTail++] = nb; }
			}
		}
	}

	private void populateHalo(
		final int baseCx,
		final int baseCz,
		final int mip,
		final int cpc,
		final int dim,
		final int pad,
		final Long2ObjectOpenHashMap<WebLodChunkData> chunkCache
	) {
		if (mip == 4) {
			// Zero-allocation L4 (1 cell per chunk) halo
			for (int cxOff = 0; cxOff < REGION_CHUNKS; cxOff++) {
				WebLodChunkData nb = chunkCache.get(ChunkPos.pack(baseCx + cxOff, baseCz - 1));
				if (nb != null && nb.hasAnyData) {
					this.padSolidY[1 + cxOff] = nb.l4SolidY();
					short wy = nb.l4WaterY();
					if (wy != EMPTY_Y) this.padWaterY[1 + cxOff] = wy;
				}
			}
			final int southRowBase = (dim + 1) * pad;
			for (int cxOff = 0; cxOff < REGION_CHUNKS; cxOff++) {
				WebLodChunkData nb = chunkCache.get(ChunkPos.pack(baseCx + cxOff, baseCz + REGION_CHUNKS));
				if (nb != null && nb.hasAnyData) {
					this.padSolidY[southRowBase + 1 + cxOff] = nb.l4SolidY();
					short wy = nb.l4WaterY();
					if (wy != EMPTY_Y) this.padWaterY[southRowBase + 1 + cxOff] = wy;
				}
			}
			for (int czOff = 0; czOff < REGION_CHUNKS; czOff++) {
				WebLodChunkData nb = chunkCache.get(ChunkPos.pack(baseCx - 1, baseCz + czOff));
				if (nb != null && nb.hasAnyData) {
					int pIdx = (czOff + 1) * pad;
					this.padSolidY[pIdx] = nb.l4SolidY();
					short wy = nb.l4WaterY();
					if (wy != EMPTY_Y) this.padWaterY[pIdx] = wy;
				}
			}
			for (int czOff = 0; czOff < REGION_CHUNKS; czOff++) {
				WebLodChunkData nb = chunkCache.get(ChunkPos.pack(baseCx + REGION_CHUNKS, baseCz + czOff));
				if (nb != null && nb.hasAnyData) {
					int pIdx = (czOff + 1) * pad + (dim + 1);
					this.padSolidY[pIdx] = nb.l4SolidY();
					short wy = nb.l4WaterY();
					if (wy != EMPTY_Y) this.padWaterY[pIdx] = wy;
				}
			}
			return;
		}

		final int shift = Integer.numberOfTrailingZeros(cpc);
		final boolean copyOH = mip <= 1;
		// North halo (gz = -1 => pad row 0, neighbor chunk cz = baseCz - 1, lz = cpc - 1)
		for (int cxOff = 0; cxOff < REGION_CHUNKS; cxOff++) {
			WebLodChunkData nb = chunkCache.get(ChunkPos.pack(baseCx + cxOff, baseCz - 1));
			if (nb == null || !nb.hasAnyData) continue;
			short[] sy = nb.solidYForMip(mip);
			short[] wy = nb.waterYForMip(mip);
			short[] botY = copyOH ? nb.solidBottomYForMip(mip) : null;
			short[] subY = botY != null ? nb.subSolidYForMip(mip) : null;
			if (botY != null) ensureOverhangScratchCleared(dim, pad);
			int srcOff = (cpc - 1) << shift;
			int dstOff = 1 + (cxOff << shift);
			for (int lx = 0; lx < cpc; lx++) {
				this.padSolidY[dstOff + lx] = sy[srcOff + lx];
				if (wy != null) this.padWaterY[dstOff + lx] = wy[srcOff + lx];
				if (botY != null) {
					this.padSolidBottomY[dstOff + lx] = botY[srcOff + lx];
					if (subY != null) this.padSubSolidY[dstOff + lx] = subY[srcOff + lx];
				}
			}
		}
		// South halo (gz = dim => pad row dim + 1, neighbor chunk cz = baseCz + REGION_CHUNKS, lz = 0)
		final int southRowBase = (dim + 1) * pad;
		for (int cxOff = 0; cxOff < REGION_CHUNKS; cxOff++) {
			WebLodChunkData nb = chunkCache.get(ChunkPos.pack(baseCx + cxOff, baseCz + REGION_CHUNKS));
			if (nb == null || !nb.hasAnyData) continue;
			short[] sy = nb.solidYForMip(mip);
			short[] wy = nb.waterYForMip(mip);
			short[] botY = copyOH ? nb.solidBottomYForMip(mip) : null;
			short[] subY = botY != null ? nb.subSolidYForMip(mip) : null;
			if (botY != null) ensureOverhangScratchCleared(dim, pad);
			int dstOff = southRowBase + 1 + (cxOff << shift);
			for (int lx = 0; lx < cpc; lx++) {
				this.padSolidY[dstOff + lx] = sy[lx];
				if (wy != null) this.padWaterY[dstOff + lx] = wy[lx];
				if (botY != null) {
					this.padSolidBottomY[dstOff + lx] = botY[lx];
					if (subY != null) this.padSubSolidY[dstOff + lx] = subY[lx];
				}
			}
		}
		// West halo (gx = -1 => pad col 0, neighbor chunk cx = baseCx - 1, lx = cpc - 1)
		for (int czOff = 0; czOff < REGION_CHUNKS; czOff++) {
			WebLodChunkData nb = chunkCache.get(ChunkPos.pack(baseCx - 1, baseCz + czOff));
			if (nb == null || !nb.hasAnyData) continue;
			short[] sy = nb.solidYForMip(mip);
			short[] wy = nb.waterYForMip(mip);
			short[] botY = copyOH ? nb.solidBottomYForMip(mip) : null;
			short[] subY = botY != null ? nb.subSolidYForMip(mip) : null;
			if (botY != null) ensureOverhangScratchCleared(dim, pad);
			int gzBase = czOff << shift;
			for (int lz = 0; lz < cpc; lz++) {
				int sIdx = (lz << shift) + (cpc - 1);
				int pIdx = (gzBase + lz + 1) * pad;
				this.padSolidY[pIdx] = sy[sIdx];
				if (wy != null) this.padWaterY[pIdx] = wy[sIdx];
				if (botY != null) {
					this.padSolidBottomY[pIdx] = botY[sIdx];
					if (subY != null) this.padSubSolidY[pIdx] = subY[sIdx];
				}
			}
		}
		// East halo (gx = dim => pad col dim + 1, neighbor chunk cx = baseCx + REGION_CHUNKS, lx = 0)
		for (int czOff = 0; czOff < REGION_CHUNKS; czOff++) {
			WebLodChunkData nb = chunkCache.get(ChunkPos.pack(baseCx + REGION_CHUNKS, baseCz + czOff));
			if (nb == null || !nb.hasAnyData) continue;
			short[] sy = nb.solidYForMip(mip);
			short[] wy = nb.waterYForMip(mip);
			short[] botY = copyOH ? nb.solidBottomYForMip(mip) : null;
			short[] subY = botY != null ? nb.subSolidYForMip(mip) : null;
			if (botY != null) ensureOverhangScratchCleared(dim, pad);
			int gzBase = czOff << shift;
			for (int lz = 0; lz < cpc; lz++) {
				int sIdx = lz << shift;
				int pIdx = (gzBase + lz + 1) * pad + (dim + 1);
				this.padSolidY[pIdx] = sy[sIdx];
				if (wy != null) this.padWaterY[pIdx] = wy[sIdx];
				if (botY != null) {
					this.padSolidBottomY[pIdx] = botY[sIdx];
					if (subY != null) this.padSubSolidY[pIdx] = subY[sIdx];
				}
			}
		}
	}

	private boolean haloHasExposedWaterDrop(final short waterY, final int dim, final int pad) {
		final short[] pWY = this.padWaterY;
		final short[] pSY = this.padSolidY;
		final int southRowBase = (dim + 1) * pad;
		for (int gx = 1; gx <= dim; gx++) {
			if (waterExposedSide(waterY, pWY[gx], pSY[gx])) {
				return true;
			}
			int sIdx = southRowBase + gx;
			if (waterExposedSide(waterY, pWY[sIdx], pSY[sIdx])) {
				return true;
			}
		}
		for (int gz = 1; gz <= dim; gz++) {
			int wIdx = gz * pad;
			if (waterExposedSide(waterY, pWY[wIdx], pSY[wIdx])) {
				return true;
			}
			int eIdx = wIdx + dim + 1;
			if (waterExposedSide(waterY, pWY[eIdx], pSY[eIdx])) {
				return true;
			}
		}
		return false;
	}

	// ---- Near/Mid-Ring Live Resource-Pack Atlas Emitters (Mip 0 & Mip 1, AtlasIds.BLOCKS) ----

	private void emitAtlasSolidTops(
		final int dim,
		final int pad,
		final int cellSize,
		final WebLodMaterials.AtlasUvCache atlas
	) {
		final int[] topU0Bits = atlas.topU0Bits;
		final int[] topV0Bits = atlas.topV0Bits;
		final int[] topU1Bits = atlas.topU1Bits;
		final int[] topV1Bits = atlas.topV1Bits;

		// Process in 2x2 tiles: coalesce flat deep underwater ocean seabeds (depth >= 6) and gentle
		// 1-block undulating deep seabeds (depth >= 8, |dy| <= 1) 4:1 while preserving 100% 1x1
		// native Atlas resolution on all dry land, beaches, cliffs, shallows, and builds!
		for (int gz = 0; gz < dim; gz += 2) {
			final int row0 = gz * dim;
			final int row1 = row0 + dim;
			final int padRow0 = (gz + 1) * pad + 1;
			final int padRow1 = padRow0 + pad;
			final boolean hasZ1 = gz + 1 < dim;
			final int bz0 = Float.floatToRawIntBits((float) (gz * cellSize));
			final int bz1 = Float.floatToRawIntBits((float) ((gz + 1) * cellSize));
			final int bz2 = Float.floatToRawIntBits((float) ((gz + 2) * cellSize));
			for (int gx = 0; gx < dim; gx += 2) {
				final boolean hasX1 = gx + 1 < dim;
				if (hasX1 && hasZ1) {
					final short sy00 = this.padSolidY[padRow0 + gx];
					final int i00 = row0 + gx;
					final int d00 = this.solidWaterDepth[i00] & 0xFF;
					if (sy00 > VANILLA_SKIP_Y && d00 >= DEEP_SEABED_COALESCE_DEPTH) {
						final short sy10 = this.padSolidY[padRow0 + gx + 1];
						final short sy01 = this.padSolidY[padRow1 + gx];
						final short sy11 = this.padSolidY[padRow1 + gx + 1];
						final boolean exactFlat = (sy10 == sy00 && sy01 == sy00 && sy11 == sy00);
						short emitSy = sy00;
						boolean heightOk = exactFlat;
						if (!heightOk && d00 >= DEEP_SEABED_RELAXED_COALESCE_DEPTH
							&& sy10 > VANILLA_SKIP_Y && sy01 > VANILLA_SKIP_Y && sy11 > VANILLA_SKIP_Y) {
							short minS = sy00;
							short maxS = sy00;
							if (sy10 < minS) minS = sy10; else if (sy10 > maxS) maxS = sy10;
							if (sy01 < minS) minS = sy01; else if (sy01 > maxS) maxS = sy01;
							if (sy11 < minS) minS = sy11; else if (sy11 > maxS) maxS = sy11;
							if (maxS - minS <= 1) {
								emitSy = maxS;
								heightOk = true;
							}
						}
						if (heightOk) {
							final int i10 = i00 + 1;
							final int i01 = row1 + gx;
							final int i11 = i01 + 1;
							final int d10 = this.solidWaterDepth[i10] & 0xFF;
							final int d01 = this.solidWaterDepth[i01] & 0xFF;
							final int d11 = this.solidWaterDepth[i11] & 0xFF;
							final int minReqD = exactFlat ? DEEP_SEABED_COALESCE_DEPTH : DEEP_SEABED_RELAXED_COALESCE_DEPTH;
							final byte mat = this.solidMatGrid[i00];
							final int cl = this.solidCL[i00];
							final boolean sink = this.borderCell[i00];
							if (d10 >= minReqD && d01 >= minReqD && d11 >= minReqD
								&& this.solidMatGrid[i10] == mat && this.solidMatGrid[i01] == mat && this.solidMatGrid[i11] == mat
								&& this.solidCL[i10] == cl && this.solidCL[i01] == cl && this.solidCL[i11] == cl
								&& this.borderCell[i10] == sink && this.borderCell[i01] == sink && this.borderCell[i11] == sink
								&& Math.abs(d10 - d00) <= 1 && Math.abs(d01 - d00) <= 1 && Math.abs(d11 - d00) <= 1) {
								if (!exactFlat) {
									// Snap 2x2 padSolidY to maxS before skirt emission -> 0 internal skirts & 0 cracks
									this.padSolidY[padRow0 + gx] = emitSy;
									this.padSolidY[padRow0 + gx + 1] = emitSy;
									this.padSolidY[padRow1 + gx] = emitSy;
									this.padSolidY[padRow1 + gx + 1] = emitSy;
								}
								final int m = WebLodMaterials.clampIndex(mat);
								int rgb = tintUnderwaterSeabed(WebLodMaterials.atlasTintFor(mat, this.solidTopRgb[i00]), d00);
								int by = Float.floatToRawIntBits((float) (emitSy + 1) - (sink ? BORDER_SINK_Y : 0.0F));
								int abgr = rgbToAbgrShaded(rgb, 255, SHADE_TOP);
								int light = packVertexLight(cl & 0xFF000000);
								emitTopQuadOpaqueBits(
									Float.floatToRawIntBits((float) (gx * cellSize)),
									Float.floatToRawIntBits((float) ((gx + 2) * cellSize)),
									by, bz0, bz2,
									topU0Bits[m], topV0Bits[m], topU1Bits[m], topV1Bits[m], abgr, light);
								continue;
							}
						}
					}
				}
				final int dzEnd = hasZ1 ? 2 : 1;
				final int dxEnd = hasX1 ? 2 : 1;
				for (int dz = 0; dz < dzEnd; dz++) {
					final int cz = gz + dz;
					final int cRow = cz * dim;
					final int cPadRow = (cz + 1) * pad + 1;
					final int bcz0 = dz == 0 ? bz0 : bz1;
					final int bcz1 = dz == 0 ? bz1 : bz2;
					for (int dx = 0; dx < dxEnd; dx++) {
						final int cx = gx + dx;
						final short sy = this.padSolidY[cPadRow + cx];
						if (sy <= VANILLA_SKIP_Y) {
							continue;
						}
						final int idx = cRow + cx;
						final byte mat = this.solidMatGrid[idx];
						final int m = WebLodMaterials.clampIndex(mat);
						int rgb = WebLodMaterials.atlasTintFor(mat, this.solidTopRgb[idx]);
						int depth = this.solidWaterDepth[idx] & 0xFF;
						if (depth > 0) {
							rgb = tintUnderwaterSeabed(rgb, depth);
						}
						int by = Float.floatToRawIntBits((float) (sy + 1) - (this.borderCell[idx] ? BORDER_SINK_Y : 0.0F));
						int abgr = rgbToAbgrShaded(rgb, 255, SHADE_TOP);
						int light = packVertexLight(this.solidCL[idx] & 0xFF000000);
						emitTopQuadOpaqueBits(
							Float.floatToRawIntBits((float) (cx * cellSize)),
							Float.floatToRawIntBits((float) ((cx + 1) * cellSize)),
							by, bcz0, bcz1,
							topU0Bits[m], topV0Bits[m], topU1Bits[m], topV1Bits[m], abgr, light);
					}
				}
			}
		}
	}

	private void emitAtlasSolidSkirts(
		final int dim,
		final int pad,
		final int cellSize,
		final int mip,
		final int worldMinY,
		final int maxCliffTiles,
		final WebLodMaterials.AtlasUvCache atlas
	) {
		final boolean sealMipEdges = mip >= 1;
		for (int gz = 0; gz < dim; gz++) {
			final int row = gz * dim;
			final int padRow = (gz + 1) * pad + 1;
			final int northPadRow = gz * pad + 1;
			final int southPadRow = (gz + 2) * pad + 1;
			final boolean isNorthEdge = sealMipEdges && (gz == 0);
			final boolean isSouthEdge = sealMipEdges && (gz == dim - 1);
			final int bz0 = Float.floatToRawIntBits((float) (gz * cellSize));
			final int bz1 = Float.floatToRawIntBits((float) ((gz + 1) * cellSize));

			for (int gx = 0; gx < dim; gx++) {
				final short sy = this.padSolidY[padRow + gx];
				if (sy <= VANILLA_SKIP_Y) {
					continue;
				}
				final int idx = row + gx;
				final int top = sy + 1;
				final boolean sink = this.borderCell[idx];
				final int waterDepth = this.solidWaterDepth[idx] & 0xFF;
				final boolean underwater = waterDepth != 0;
				final float sinkOff = sink ? BORDER_SINK_Y : 0.0F;
				final byte mat = this.solidMatGrid[idx];
				final int rawRgb = this.solidTopRgb[idx];
				final int light = packVertexLight(this.solidCL[idx] & 0xFF000000);
				final int bx0 = Float.floatToRawIntBits((float) (gx * cellSize));
				final int bx1 = Float.floatToRawIntBits((float) ((gx + 1) * cellSize));
				final int pIdx = padRow + gx;
				final boolean hasOH = this.regionHasOverhangs;
				final short myBot = hasOH ? this.padSolidBottomY[pIdx] : EMPTY_Y;

				// NORTH (-Z)
				emitAtlasDirSkirtAndCaveWall(0, pIdx, northPadRow + gx, sy, top, myBot, hasOH, worldMinY,
					isNorthEdge && !sink, underwater, bx0, bx1, bz0, bz1, cellSize, sinkOff, mat, rawRgb, light, waterDepth, maxCliffTiles, atlas);
				// SOUTH (+Z)
				emitAtlasDirSkirtAndCaveWall(1, pIdx, southPadRow + gx, sy, top, myBot, hasOH, worldMinY,
					isSouthEdge && !sink, underwater, bx0, bx1, bz0, bz1, cellSize, sinkOff, mat, rawRgb, light, waterDepth, maxCliffTiles, atlas);
				// WEST (-X)
				emitAtlasDirSkirtAndCaveWall(2, pIdx, pIdx - 1, sy, top, myBot, hasOH, worldMinY,
					sealMipEdges && (gx == 0) && !sink, underwater, bx0, bx1, bz0, bz1, cellSize, sinkOff, mat, rawRgb, light, waterDepth, maxCliffTiles, atlas);
				// EAST (+X)
				emitAtlasDirSkirtAndCaveWall(3, pIdx, pIdx + 1, sy, top, myBot, hasOH, worldMinY,
					sealMipEdges && (gx == dim - 1) && !sink, underwater, bx0, bx1, bz0, bz1, cellSize, sinkOff, mat, rawRgb, light, waterDepth, maxCliffTiles, atlas);
			}
		}
	}

	private void emitAtlasDirSkirtAndCaveWall(
		final int dir,
		final int pIdx,
		final int nbPIdx,
		final short sy,
		final int top,
		final short myBot,
		final boolean hasOH,
		final int worldMinY,
		final boolean sealEdge,
		final boolean underwater,
		final int bx0,
		final int bx1,
		final int bz0,
		final int bz1,
		final int cellSize,
		final float sinkOff,
		final byte mat,
		final int rawRgb,
		final int light,
		final int waterDepth,
		final int maxCliffTiles,
		final WebLodMaterials.AtlasUvCache atlas
	) {
		int bot = skirtBottom(sy, this.padSolidY[nbPIdx], worldMinY, sealEdge, underwater);
		if (myBot != EMPTY_Y && bot < myBot) {
			// Stop overhang roof skirt cleanly at its real underside instead of extruding a solid pillar/curtain!
			bot = myBot;
		}
		if (bot < top) {
			emitAtlasCliffFace(dir, bx0, bx1, bz0, bz1, bot, top, cellSize, sinkOff, mat, rawRgb, light, waterDepth, maxCliffTiles, atlas);
		}
		if (hasOH) {
			final short nbBot = this.padOverhangExposed[nbPIdx] ? this.padSolidBottomY[nbPIdx] : EMPTY_Y;
			if (nbBot != EMPTY_Y) {
				// Neighbor has an open cave/overhang gap below nbBot -> emit solid interior cave side wall
				// or stepped cave-ceiling vertical face so cave mouths stay 100% watertight.
				final short nbSub = this.padSubSolidY[nbPIdx];
				final int nbFloorTop = (nbSub > VANILLA_SKIP_Y) ? (nbSub + 1) : worldMinY;
				final int myFloor = (myBot != EMPTY_Y) ? myBot : worldMinY;
				final int caveTop = Math.min(top, Math.min(bot, nbBot));
				final int caveBot = Math.max(myFloor, nbFloorTop);
				if (caveBot < caveTop) {
					int wallLight = (myBot == EMPTY_Y) ? capPackedLightSky(light, 7) : light;
					byte wallMat = (myBot == EMPTY_Y) ? WebLodMaterials.trunkMatForLeaf(mat) : mat;
					emitAtlasCliffFace(dir, bx0, bx1, bz0, bz1, caveBot, caveTop, cellSize, sinkOff, wallMat, rawRgb, wallLight, 0, maxCliffTiles, atlas);
				}
			}
		}
	}

	private static int capPackedLightSky(final int packedLight, final int maxSky4) {
		int sky = (packedLight >>> 20) & 0xF;
		if (sky <= maxSky4) {
			return packedLight;
		}
		return (packedLight & 0xFF00FFFF) | ((maxSky4 << 4) << 16);
	}

	private static boolean isGrassOrLeafMaterial(final byte mat) {
		return mat == WebLodMaterials.MAT_GRASS
			|| mat == WebLodMaterials.MAT_MOSS;
	}

	/**
	 * Emits crisp 1:1 square-aspect stacked atlas cliff tiles on dry &amp; shallow terrain (tiling by
	 * {@code cellSize} blocks up to {@code maxCliffTiles} with proportional V-cropping on partial
	 * remainders so dry textures never vertically stretch). Deep underwater seabed drops
	 * ({@code waterDepth >= 6}) emit a single quad to eliminate stacked hidden trench quads.
	 */
	private void emitAtlasCliffFace(
		final int dir,
		final int bx0,
		final int bx1,
		final int bz0,
		final int bz1,
		final int bottom,
		final int top,
		final int cellSize,
		final float sinkOff,
		final byte mat,
		final int rawRgb,
		final int light,
		final int waterDepth,
		final int maxCliffTiles,
		final WebLodMaterials.AtlasUvCache atlas
	) {
		final int m = WebLodMaterials.clampIndex(mat);
		final int shade = (dir < 2) ? SHADE_NS : SHADE_EW;
		final int drop = top - bottom;
		// Deep underwater seabed drops (depth >= 6): emit 1 single quad (cuts ocean trench skirts >60%)
		if (waterDepth >= DEEP_SEABED_COALESCE_DEPTH) {
			final boolean useTop = (drop <= cellSize) && !((drop >= 3) && WebLodMaterials.usesStoneOnSteepCliff(mat));
			final int abgr = rgbToAbgrShaded(WebLodMaterials.atlasCliffTintFor(mat, rawRgb, !useTop), 255, shade);
			final int by0 = Float.floatToRawIntBits((float) bottom - sinkOff);
			final int by1 = Float.floatToRawIntBits((float) top - sinkOff);
			if (useTop) {
				final int bv1 = drop == cellSize
					? atlas.cliffTopV1Bits[m]
					: Float.floatToRawIntBits(atlas.cliffTopV0[m]
						+ (atlas.cliffTopV1[m] - atlas.cliffTopV0[m]) * ((float) drop / (float) cellSize));
				emitOpaqueSideByDirBits(dir, bx0, bx1, by0, by1, bz0, bz1,
					atlas.cliffTopU0Bits[m], atlas.cliffTopV0Bits[m], atlas.cliffTopU1Bits[m], bv1, abgr, light);
			} else {
				emitOpaqueSideByDirBits(dir, bx0, bx1, by0, by1, bz0, bz1,
					atlas.cliffDeepU0Bits[m], atlas.cliffDeepV0Bits[m], atlas.cliffDeepU1Bits[m], atlas.cliffDeepV1Bits[m], abgr, light);
			}
			return;
		}
		if (drop == 1 && isGrassOrLeafMaterial(mat)) {
			final int grassAbgr = rgbToAbgrShaded(WebLodMaterials.atlasTintFor(mat, rawRgb), 255, shade);
			final int bv1 = cellSize == 1
				? atlas.topV1Bits[m]
				: Float.floatToRawIntBits(atlas.topV0[m]
					+ (atlas.topV1[m] - atlas.topV0[m]) * (1.0F / (float) cellSize));
			emitOpaqueSideByDirBits(dir, bx0, bx1,
				Float.floatToRawIntBits((float) bottom - sinkOff),
				Float.floatToRawIntBits((float) top - sinkOff),
				bz0, bz1,
				atlas.topU0Bits[m], atlas.topV0Bits[m], atlas.topU1Bits[m], bv1, grassAbgr, light);
			return;
		}
		final boolean steepStone = (drop >= 3) && WebLodMaterials.usesStoneOnSteepCliff(mat);
		int curTop = top;

		if (!steepStone) {
			final int tileH = Math.min(cellSize, curTop - bottom);
			final int nextBot = curTop - tileH;
			final int topAbgr = rgbToAbgrShaded(WebLodMaterials.atlasCliffTintFor(mat, rawRgb, false), 255, shade);
			final int bv1 = tileH == cellSize
				? atlas.cliffTopV1Bits[m]
				: Float.floatToRawIntBits(atlas.cliffTopV0[m]
					+ (atlas.cliffTopV1[m] - atlas.cliffTopV0[m]) * ((float) tileH / (float) cellSize));
			emitOpaqueSideByDirBits(dir, bx0, bx1,
				Float.floatToRawIntBits((float) nextBot - sinkOff),
				Float.floatToRawIntBits((float) curTop - sinkOff),
				bz0, bz1,
				atlas.cliffTopU0Bits[m], atlas.cliffTopV0Bits[m], atlas.cliffTopU1Bits[m], bv1, topAbgr, light);
			curTop = nextBot;
			if (curTop <= bottom) {
				return;
			}
		}

		final int deepAbgr = rgbToAbgrShaded(WebLodMaterials.atlasCliffTintFor(mat, rawRgb, true), 255, shade);
		final int bdu0 = atlas.cliffDeepU0Bits[m];
		final int bdv0 = atlas.cliffDeepV0Bits[m];
		final int bdu1 = atlas.cliffDeepU1Bits[m];
		final int bdv1 = atlas.cliffDeepV1Bits[m];
		final float dv0 = atlas.cliffDeepV0[m];
		final float dv1 = atlas.cliffDeepV1[m];

		int tiles = 0;
		while (curTop > bottom && tiles < maxCliffTiles) {
			final int tileH = Math.min(cellSize, curTop - bottom);
			final int nextBot = curTop - tileH;
			final int tileV1Bits = tileH == cellSize
				? bdv1
				: Float.floatToRawIntBits(dv0 + (dv1 - dv0) * ((float) tileH / (float) cellSize));
			emitOpaqueSideByDirBits(dir, bx0, bx1,
				Float.floatToRawIntBits((float) nextBot - sinkOff),
				Float.floatToRawIntBits((float) curTop - sinkOff),
				bz0, bz1,
				bdu0, bdv0, bdu1, tileV1Bits, deepAbgr, light);
			curTop = nextBot;
			tiles++;
		}
		// Continue sheer cliffs taller than maxCliffTiles with gentle 2:1 tiles so tall solid faces
		// never stretch a single 16x16 sprite into 40:1 vertical barcode streaks.
		final int stretchStep = cellSize << 1;
		int stretchTiles = 0;
		while (curTop > bottom && stretchTiles < maxCliffTiles) {
			final int tileH = Math.min(stretchStep, curTop - bottom);
			final int nextBot = curTop - tileH;
			final int tileV1Bits = tileH >= stretchStep
				? bdv1
				: Float.floatToRawIntBits(dv0 + (dv1 - dv0) * ((float) tileH / (float) stretchStep));
			emitOpaqueSideByDirBits(dir, bx0, bx1,
				Float.floatToRawIntBits((float) nextBot - sinkOff),
				Float.floatToRawIntBits((float) curTop - sinkOff),
				bz0, bz1,
				bdu0, bdv0, bdu1, tileV1Bits, deepAbgr, light);
			curTop = nextBot;
			stretchTiles++;
		}
		if (curTop > bottom) {
			emitOpaqueSideByDirBits(dir, bx0, bx1,
				Float.floatToRawIntBits((float) bottom - sinkOff),
				Float.floatToRawIntBits((float) curTop - sinkOff),
				bz0, bz1,
				bdu0, bdv0, bdu1, bdv1, deepAbgr, light);
		}
	}

	private void emitOpaqueSideByDirBits(
		final int dir,
		final int bx0,
		final int bx1,
		final int by0,
		final int by1,
		final int bz0,
		final int bz1,
		final int bu0,
		final int bv0,
		final int bu1,
		final int bv1,
		final int abgr,
		final int light
	) {
		switch (dir) {
			case 0:
				emitNorthQuadOpaqueBits(bx0, bx1, by0, by1, bz0, bu0, bv0, bu1, bv1, abgr, light);
				break;
			case 1:
				emitSouthQuadOpaqueBits(bx0, bx1, by0, by1, bz1, bu0, bv0, bu1, bv1, abgr, light);
				break;
			case 2:
				emitWestQuadOpaqueBits(bx0, by0, by1, bz0, bz1, bu0, bv0, bu1, bv1, abgr, light);
				break;
			default:
				emitEastQuadOpaqueBits(bx1, by0, by1, bz0, bz1, bu0, bv0, bu1, bv1, abgr, light);
				break;
		}
	}

	private void emitAtlasWaterTops(
		final int dim,
		final int pad,
		final int cellSize,
		final WebLodMaterials.AtlasUvCache atlas
	) {
		final int bu0 = atlas.waterU0Bits;
		final int bv0 = atlas.waterV0Bits;
		final int bu1 = atlas.waterU1Bits;
		final int bv1 = atlas.waterV1Bits;

		// On Mip 0 (cellSize == 1), coalesce 4x4 deep open-ocean tiles (depth >= 4) 16:1 and
		// 2x2 shallow/coastal uniform water tiles 4:1 while preserving 1-block crisp shorelines!
		if (cellSize == 1) {
			final short[] pWY = this.padWaterY;
			final short[] pSY = this.padSolidY;
			final int[] wCL = this.waterCL;
			final byte[] wDepth = this.solidWaterDepth;
			for (int gz = 0; gz < dim; gz += 4) {
				final boolean hasZ4 = gz + 3 < dim;
				final int bz0 = Float.floatToRawIntBits((float) gz);
				final int bz4 = Float.floatToRawIntBits((float) (gz + 4));
				for (int gx = 0; gx < dim; gx += 4) {
					if (hasZ4 && gx + 3 < dim) {
						final short wy00 = pWY[(gz + 1) * pad + 1 + gx];
						if (wy00 > WATER_SKIP_Y) {
							final int cl = wCL[gz * dim + gx];
							boolean allMatch = true;
							outer4:
							for (int dz = 0; dz < 4; dz++) {
								final int pr = (gz + dz + 1) * pad + 1 + gx;
								final int dr = (gz + dz) * dim + gx;
								for (int dx = 0; dx < 4; dx++) {
									if (pWY[pr + dx] != wy00 || wCL[dr + dx] != cl) {
										allMatch = false;
										break outer4;
									}
									if ((wDepth[dr + dx] & 0xFF) < DEEP_OCEAN_WATER_4X4_MIN_DEPTH && pSY[pr + dx] != EMPTY_Y) {
										allMatch = false;
										break outer4;
									}
								}
							}
							if (allMatch) {
								int tint = WebLodMaterials.atlasWaterTintFor(cl & 0xFFFFFF);
								int abgr = rgbToAbgrShaded(tint, 255, SHADE_TOP);
								int light = packVertexLight(cl & 0xFF000000);
								emitTopQuadWaterBits(
									Float.floatToRawIntBits((float) gx),
									Float.floatToRawIntBits((float) (gx + 4)),
									Float.floatToRawIntBits((float) wy00 + WATER_SURFACE_OFFSET),
									bz0, bz4, bu0, bv0, bu1, bv1, abgr, light);
								continue;
							}
						}
					}
					final int zLim = Math.min(dim, gz + 4);
					final int xLim = Math.min(dim, gx + 4);
					for (int sz = gz; sz < zLim; sz += 2) {
						for (int sx = gx; sx < xLim; sx += 2) {
							emitAtlasWater2x2Tile(sz, sx, dim, pad, cellSize, bu0, bv0, bu1, bv1);
						}
					}
				}
			}
			return;
		}

		// Mip 1 (cellSize == 2): 2x2 coalesce already spans 4x4 blocks on open ocean
		for (int gz = 0; gz < dim; gz += 2) {
			for (int gx = 0; gx < dim; gx += 2) {
				emitAtlasWater2x2Tile(gz, gx, dim, pad, cellSize, bu0, bv0, bu1, bv1);
			}
		}
	}

	private void emitAtlasWater2x2Tile(
		final int gz,
		final int gx,
		final int dim,
		final int pad,
		final int cellSize,
		final int bu0,
		final int bv0,
		final int bu1,
		final int bv1
	) {
		final int row0 = gz * dim;
		final int row1 = row0 + dim;
		final int padRow0 = (gz + 1) * pad + 1;
		final int padRow1 = padRow0 + pad;
		final boolean hasZ1 = gz + 1 < dim;
		final boolean hasX1 = gx + 1 < dim;
		if (hasX1 && hasZ1) {
			final short wy00 = this.padWaterY[padRow0 + gx];
			if (wy00 > WATER_SKIP_Y
				&& this.padWaterY[padRow0 + gx + 1] == wy00
				&& this.padWaterY[padRow1 + gx] == wy00
				&& this.padWaterY[padRow1 + gx + 1] == wy00) {
				final int i00 = row0 + gx;
				final int cl = this.waterCL[i00];
				if (this.waterCL[i00 + 1] == cl
					&& this.waterCL[row1 + gx] == cl
					&& this.waterCL[row1 + gx + 1] == cl) {
					int tint = WebLodMaterials.atlasWaterTintFor(cl & 0xFFFFFF);
					int abgr = rgbToAbgrShaded(tint, 255, SHADE_TOP);
					int light = packVertexLight(cl & 0xFF000000);
					emitTopQuadWaterBits(
						Float.floatToRawIntBits((float) (gx * cellSize)),
						Float.floatToRawIntBits((float) ((gx + 2) * cellSize)),
						Float.floatToRawIntBits((float) wy00 + WATER_SURFACE_OFFSET),
						Float.floatToRawIntBits((float) (gz * cellSize)),
						Float.floatToRawIntBits((float) ((gz + 2) * cellSize)),
						bu0, bv0, bu1, bv1, abgr, light);
					return;
				}
			}
		}
		final int dzEnd = hasZ1 ? 2 : 1;
		final int dxEnd = hasX1 ? 2 : 1;
		for (int dz = 0; dz < dzEnd; dz++) {
			final int cz = gz + dz;
			final int cRow = cz * dim;
			final int cPadRow = (cz + 1) * pad + 1;
			final int bcz0 = Float.floatToRawIntBits((float) (cz * cellSize));
			final int bcz1 = Float.floatToRawIntBits((float) ((cz + 1) * cellSize));
			for (int dx = 0; dx < dxEnd; dx++) {
				final int cx = gx + dx;
				final short wy = this.padWaterY[cPadRow + cx];
				if (wy <= WATER_SKIP_Y) {
					continue;
				}
				final int idx = cRow + cx;
				final int cl = this.waterCL[idx];
				// water_still carries native translucency alpha, so vertex alpha stays 255 (exact vanilla match)
				int tint = WebLodMaterials.atlasWaterTintFor(cl & 0xFFFFFF);
				int abgr = rgbToAbgrShaded(tint, 255, SHADE_TOP);
				int light = packVertexLight(cl & 0xFF000000);
				emitTopQuadWaterBits(
					Float.floatToRawIntBits((float) (cx * cellSize)),
					Float.floatToRawIntBits((float) ((cx + 1) * cellSize)),
					Float.floatToRawIntBits((float) wy + WATER_SURFACE_OFFSET),
					bcz0, bcz1, bu0, bv0, bu1, bv1, abgr, light);
			}
		}
	}

	private void emitAtlasWaterSkirts(
		final int dim,
		final int pad,
		final int cellSize,
		final WebLodMaterials.AtlasUvCache atlas
	) {
		final int bu0 = atlas.waterU0Bits;
		final int bv0 = atlas.waterV0Bits;
		final int bu1 = atlas.waterU1Bits;
		final int bv1 = atlas.waterV1Bits;

		for (int gz = 0; gz < dim; gz++) {
			final int row = gz * dim;
			final int padRow = (gz + 1) * pad + 1;
			final int northPad = gz * pad + 1;
			final int southPad = (gz + 2) * pad + 1;
			final int bz0 = Float.floatToRawIntBits((float) (gz * cellSize));
			final int bz1 = Float.floatToRawIntBits((float) ((gz + 1) * cellSize));
			for (int gx = 0; gx < dim; gx++) {
				final short wy = this.padWaterY[padRow + gx];
				if (wy <= WATER_SKIP_Y) {
					continue;
				}
				final short sy = this.padSolidY[padRow + gx];
				final int floorY = sy > VANILLA_SKIP_Y ? (sy + 1) : (wy - 4);
				final float yTop = (float) wy + WATER_SURFACE_OFFSET;
				final float yBot = (float) floorY;
				if (yTop <= yBot + 0.05F) {
					continue;
				}
				final int idx = row + gx;
				final int cl = this.waterCL[idx];
				final int tint = WebLodMaterials.atlasWaterTintFor(cl & 0xFFFFFF);
				final int light = packVertexLight(cl & 0xFF000000);
				final int bx0 = Float.floatToRawIntBits((float) (gx * cellSize));
				final int bx1 = Float.floatToRawIntBits((float) ((gx + 1) * cellSize));
				final int by0 = Float.floatToRawIntBits(yBot);
				final int by1 = Float.floatToRawIntBits(yTop);

				if (waterExposedSide(wy, this.padWaterY[northPad + gx], this.padSolidY[northPad + gx])) {
					emitNorthQuadWaterBits(bx0, bx1, by0, by1, bz0, bu0, bv0, bu1, bv1, rgbToAbgrShaded(tint, 255, SHADE_NS), light);
				}
				if (waterExposedSide(wy, this.padWaterY[southPad + gx], this.padSolidY[southPad + gx])) {
					emitSouthQuadWaterBits(bx0, bx1, by0, by1, bz1, bu0, bv0, bu1, bv1, rgbToAbgrShaded(tint, 255, SHADE_NS), light);
				}
				if (waterExposedSide(wy, this.padWaterY[padRow + gx - 1], this.padSolidY[padRow + gx - 1])) {
					emitWestQuadWaterBits(bx0, by0, by1, bz0, bz1, bu0, bv0, bu1, bv1, rgbToAbgrShaded(tint, 255, SHADE_EW), light);
				}
				if (waterExposedSide(wy, this.padWaterY[padRow + gx + 1], this.padSolidY[padRow + gx + 1])) {
					emitEastQuadWaterBits(bx1, by0, by1, bz0, bz1, bu0, bv0, bu1, bv1, rgbToAbgrShaded(tint, 255, SHADE_EW), light);
				}
			}
		}
	}

	// ---- Mid/Far Greedy-Merged Emitters (Tileable 64x64 Minecraft Pixel-Grain Sampler0) ----

	private void emitGreedySolidTops(final int dim, final int pad, final int cellSize, final boolean anyBorderCell) {
		final int total = dim * dim;
		final boolean[] vis = this.visited;
		final short[] pSY = this.padSolidY;
		final int[] mKey = this.solidMergeKey;
		final boolean[] bCell = this.borderCell;
		Arrays.fill(vis, 0, total, false);

		for (int gz = 0; gz < dim; gz++) {
			final int row = gz * dim;
			final int padRow = (gz + 1) * pad + 1;
			for (int gx = 0; gx < dim; gx++) {
				final int idx = row + gx;
				if (vis[idx]) {
					continue;
				}
				final short sy = pSY[padRow + gx];
				if (sy <= VANILLA_SKIP_Y) {
					continue;
				}
				final int key = mKey[idx];
				final boolean sink = anyBorderCell && bCell[idx];

				// Expand along +X (single-int key compares light + rgb in 1 load!)
				int w = 1;
				if (!anyBorderCell) {
					while (gx + w < dim) {
						int nIdx = idx + w;
						if (vis[nIdx] || pSY[padRow + gx + w] != sy || mKey[nIdx] != key) {
							break;
						}
						w++;
					}
				} else {
					while (gx + w < dim) {
						int nIdx = idx + w;
						if (vis[nIdx] || pSY[padRow + gx + w] != sy || mKey[nIdx] != key || bCell[nIdx] != sink) {
							break;
						}
						w++;
					}
				}

				// Expand along +Z
				int h = 1;
				if (!anyBorderCell) {
					outerZFast:
					while (gz + h < dim) {
						int nextRow = (gz + h) * dim + gx;
						int nextPadRow = (gz + h + 1) * pad + 1 + gx;
						for (int k = 0; k < w; k++) {
							int nIdx = nextRow + k;
							if (vis[nIdx] || pSY[nextPadRow + k] != sy || mKey[nIdx] != key) {
								break outerZFast;
							}
						}
						h++;
					}
				} else {
					outerZBorder:
					while (gz + h < dim) {
						int nextRow = (gz + h) * dim + gx;
						int nextPadRow = (gz + h + 1) * pad + 1 + gx;
						for (int k = 0; k < w; k++) {
							int nIdx = nextRow + k;
							if (vis[nIdx] || pSY[nextPadRow + k] != sy || mKey[nIdx] != key || bCell[nIdx] != sink) {
								break outerZBorder;
							}
						}
						h++;
					}
				}

				for (int dz = 0; dz < h; dz++) {
					int vRow = (gz + dz) * dim + gx;
					for (int dx = 0; dx < w; dx++) {
						vis[vRow + dx] = true;
					}
				}

				float x0 = (float) (gx * cellSize);
				float x1 = (float) ((gx + w) * cellSize);
				float z0 = (float) (gz * cellSize);
				float z1 = (float) ((gz + h) * cellSize);
				float y = (float) (sy + 1) - (sink ? BORDER_SINK_Y : 0.0F);
				int abgr = rgbToAbgrShaded(key & 0xFFFFFF, 255, SHADE_TOP);
				int light = packVertexLight(key & 0xFF000000);
				emitTopQuadOpaque(x0, x1, y, z0, z1,
					x0 * GRAIN_UV_SCALE, z0 * GRAIN_UV_SCALE, x1 * GRAIN_UV_SCALE, z1 * GRAIN_UV_SCALE,
					abgr, light);
			}
		}
	}

	private void emitGreedySolidSkirts(
		final int dim,
		final int pad,
		final int cellSize,
		final int mip,
		final int worldMinY,
		final boolean anyBorderCell
	) {
		final boolean sealMipEdges = mip >= 1;
		final short[] pSY = this.padSolidY;
		final boolean hasOH = this.regionHasOverhangs;
		final short[] pBotY = this.padSolidBottomY;
		final int[] topRgbArr = this.solidTopRgb;
		final int[] sCL = this.solidCL;
		final byte[] wDepth = this.solidWaterDepth;
		final boolean[] bCell = this.borderCell;

		// NORTH (-Z) and SOUTH (+Z) skirts: scan along X per Z row
		for (int gz = 0; gz < dim; gz++) {
			final int row = gz * dim;
			final int padRow = (gz + 1) * pad + 1;
			final int northPadRow = gz * pad + 1;
			final int southPadRow = (gz + 2) * pad + 1;
			final boolean isNorthEdge = sealMipEdges && (gz == 0);
			final boolean isSouthEdge = sealMipEdges && (gz == dim - 1);

			// NORTH (-Z)
			int gx = 0;
			while (gx < dim) {
				int idx = row + gx;
				short sy = pSY[padRow + gx];
				if (sy <= VANILLA_SKIP_Y) {
					gx++;
					continue;
				}
				boolean sink = anyBorderCell && bCell[idx];
				boolean sealN = isNorthEdge && !sink;
				int bottom = skirtBottom(sy, pSY[northPadRow + gx], worldMinY, sealN, wDepth[idx] != 0);
				if (hasOH) {
					short myBot = pBotY[padRow + gx];
					if (myBot != EMPTY_Y && bottom < myBot) bottom = myBot;
				}
				if (bottom >= sy + 1) {
					gx++;
					continue;
				}
				int top = sy + 1;
				int baseTopRgb = topRgbArr[idx];
				int drop = top - bottom;
				int rgb = cliffColor(baseTopRgb, drop, top);
				int lightBits = sCL[idx] & 0xFF000000;
				int w = 1;
				while (gx + w < dim) {
					int nIdx = row + gx + w;
					short nSy = pSY[padRow + gx + w];
					if (nSy != sy || (anyBorderCell && bCell[nIdx] != sink)) break;
					int nBot = skirtBottom(nSy, pSY[northPadRow + gx + w], worldMinY, sealN, wDepth[nIdx] != 0);
					if (hasOH) {
						short nbMyBot = pBotY[padRow + gx + w];
						if (nbMyBot != EMPTY_Y && nBot < nbMyBot) nBot = nbMyBot;
					}
					if (nBot != bottom) break;
					if ((sCL[nIdx] & 0xFF000000) != lightBits) break;
					int nTopRgb = topRgbArr[nIdx];
					if (nTopRgb != baseTopRgb && cliffColor(nTopRgb, drop, top) != rgb) break;
					w++;
				}
				float x0 = (float) (gx * cellSize);
				float x1 = (float) ((gx + w) * cellSize);
				float z = (float) (gz * cellSize);
				float y1 = (float) top - (sink ? BORDER_SINK_Y : 0.0F);
				float y0 = (float) bottom - (sink ? BORDER_SINK_Y : 0.0F);
				emitNorthQuadOpaque(x0, x1, y0, y1, z,
					x0 * GRAIN_UV_SCALE, y1 * GRAIN_UV_SCALE, x1 * GRAIN_UV_SCALE, y0 * GRAIN_UV_SCALE,
					rgbToAbgrShaded(rgb, 255, SHADE_NS), packVertexLight(lightBits));
				gx += w;
			}

			// SOUTH (+Z)
			gx = 0;
			while (gx < dim) {
				int idx = row + gx;
				short sy = pSY[padRow + gx];
				if (sy <= VANILLA_SKIP_Y) {
					gx++;
					continue;
				}
				boolean sink = anyBorderCell && bCell[idx];
				boolean sealS = isSouthEdge && !sink;
				int bottom = skirtBottom(sy, pSY[southPadRow + gx], worldMinY, sealS, wDepth[idx] != 0);
				if (hasOH) {
					short myBot = pBotY[padRow + gx];
					if (myBot != EMPTY_Y && bottom < myBot) bottom = myBot;
				}
				if (bottom >= sy + 1) {
					gx++;
					continue;
				}
				int top = sy + 1;
				int baseTopRgb = topRgbArr[idx];
				int drop = top - bottom;
				int rgb = cliffColor(baseTopRgb, drop, top);
				int lightBits = sCL[idx] & 0xFF000000;
				int w = 1;
				while (gx + w < dim) {
					int nIdx = row + gx + w;
					short nSy = pSY[padRow + gx + w];
					if (nSy != sy || (anyBorderCell && bCell[nIdx] != sink)) break;
					int nBot = skirtBottom(nSy, pSY[southPadRow + gx + w], worldMinY, sealS, wDepth[nIdx] != 0);
					if (hasOH) {
						short nbMyBot = pBotY[padRow + gx + w];
						if (nbMyBot != EMPTY_Y && nBot < nbMyBot) nBot = nbMyBot;
					}
					if (nBot != bottom) break;
					if ((sCL[nIdx] & 0xFF000000) != lightBits) break;
					int nTopRgb = topRgbArr[nIdx];
					if (nTopRgb != baseTopRgb && cliffColor(nTopRgb, drop, top) != rgb) break;
					w++;
				}
				float x0 = (float) (gx * cellSize);
				float x1 = (float) ((gx + w) * cellSize);
				float z = (float) ((gz + 1) * cellSize);
				float y1 = (float) top - (sink ? BORDER_SINK_Y : 0.0F);
				float y0 = (float) bottom - (sink ? BORDER_SINK_Y : 0.0F);
				emitSouthQuadOpaque(x0, x1, y0, y1, z,
					x0 * GRAIN_UV_SCALE, y1 * GRAIN_UV_SCALE, x1 * GRAIN_UV_SCALE, y0 * GRAIN_UV_SCALE,
					rgbToAbgrShaded(rgb, 255, SHADE_NS), packVertexLight(lightBits));
				gx += w;
			}
		}

		// WEST (-X) and EAST (+X) skirts: scan along Z per X column
		for (int gx = 0; gx < dim; gx++) {
			final boolean isWestEdge = sealMipEdges && (gx == 0);
			final boolean isEastEdge = sealMipEdges && (gx == dim - 1);

			// WEST (-X)
			int gz = 0;
			while (gz < dim) {
				int idx = gz * dim + gx;
				int pIdx = (gz + 1) * pad + gx + 1;
				short sy = pSY[pIdx];
				if (sy <= VANILLA_SKIP_Y) {
					gz++;
					continue;
				}
				boolean sink = anyBorderCell && bCell[idx];
				boolean sealW = isWestEdge && !sink;
				int bottom = skirtBottom(sy, pSY[pIdx - 1], worldMinY, sealW, wDepth[idx] != 0);
				if (hasOH) {
					short myBot = pBotY[pIdx];
					if (myBot != EMPTY_Y && bottom < myBot) bottom = myBot;
				}
				if (bottom >= sy + 1) {
					gz++;
					continue;
				}
				int top = sy + 1;
				int baseTopRgb = topRgbArr[idx];
				int drop = top - bottom;
				int rgb = cliffColor(baseTopRgb, drop, top);
				int lightBits = sCL[idx] & 0xFF000000;
				int h = 1;
				while (gz + h < dim) {
					int nIdx = (gz + h) * dim + gx;
					int npIdx = (gz + h + 1) * pad + gx + 1;
					short nSy = pSY[npIdx];
					if (nSy != sy || (anyBorderCell && bCell[nIdx] != sink)) break;
					int nBot = skirtBottom(nSy, pSY[npIdx - 1], worldMinY, sealW, wDepth[nIdx] != 0);
					if (hasOH) {
						short nbMyBot = pBotY[npIdx];
						if (nbMyBot != EMPTY_Y && nBot < nbMyBot) nBot = nbMyBot;
					}
					if (nBot != bottom) break;
					if ((sCL[nIdx] & 0xFF000000) != lightBits) break;
					int nTopRgb = topRgbArr[nIdx];
					if (nTopRgb != baseTopRgb && cliffColor(nTopRgb, drop, top) != rgb) break;
					h++;
				}
				float x = (float) (gx * cellSize);
				float z0 = (float) (gz * cellSize);
				float z1 = (float) ((gz + h) * cellSize);
				float y1 = (float) top - (sink ? BORDER_SINK_Y : 0.0F);
				float y0 = (float) bottom - (sink ? BORDER_SINK_Y : 0.0F);
				emitWestQuadOpaque(x, y0, y1, z0, z1,
					z0 * GRAIN_UV_SCALE, y1 * GRAIN_UV_SCALE, z1 * GRAIN_UV_SCALE, y0 * GRAIN_UV_SCALE,
					rgbToAbgrShaded(rgb, 255, SHADE_EW), packVertexLight(lightBits));
				gz += h;
			}

			// EAST (+X)
			gz = 0;
			while (gz < dim) {
				int idx = gz * dim + gx;
				int pIdx = (gz + 1) * pad + gx + 1;
				short sy = pSY[pIdx];
				if (sy <= VANILLA_SKIP_Y) {
					gz++;
					continue;
				}
				boolean sink = anyBorderCell && bCell[idx];
				boolean sealE = isEastEdge && !sink;
				int bottom = skirtBottom(sy, pSY[pIdx + 1], worldMinY, sealE, wDepth[idx] != 0);
				if (hasOH) {
					short myBot = pBotY[pIdx];
					if (myBot != EMPTY_Y && bottom < myBot) bottom = myBot;
				}
				if (bottom >= sy + 1) {
					gz++;
					continue;
				}
				int top = sy + 1;
				int baseTopRgb = topRgbArr[idx];
				int drop = top - bottom;
				int rgb = cliffColor(baseTopRgb, drop, top);
				int lightBits = sCL[idx] & 0xFF000000;
				int h = 1;
				while (gz + h < dim) {
					int nIdx = (gz + h) * dim + gx;
					int npIdx = (gz + h + 1) * pad + gx + 1;
					short nSy = pSY[npIdx];
					if (nSy != sy || (anyBorderCell && bCell[nIdx] != sink)) break;
					int nBot = skirtBottom(nSy, pSY[npIdx + 1], worldMinY, sealE, wDepth[nIdx] != 0);
					if (hasOH) {
						short nbMyBot = pBotY[npIdx];
						if (nbMyBot != EMPTY_Y && nBot < nbMyBot) nBot = nbMyBot;
					}
					if (nBot != bottom) break;
					if ((sCL[nIdx] & 0xFF000000) != lightBits) break;
					int nTopRgb = topRgbArr[nIdx];
					if (nTopRgb != baseTopRgb && cliffColor(nTopRgb, drop, top) != rgb) break;
					h++;
				}
				float x = (float) ((gx + 1) * cellSize);
				float z0 = (float) (gz * cellSize);
				float z1 = (float) ((gz + h) * cellSize);
				float y1 = (float) top - (sink ? BORDER_SINK_Y : 0.0F);
				float y0 = (float) bottom - (sink ? BORDER_SINK_Y : 0.0F);
				emitEastQuadOpaque(x, y0, y1, z0, z1,
					z0 * GRAIN_UV_SCALE, y1 * GRAIN_UV_SCALE, z1 * GRAIN_UV_SCALE, y0 * GRAIN_UV_SCALE,
					rgbToAbgrShaded(rgb, 255, SHADE_EW), packVertexLight(lightBits));
				gz += h;
			}
		}
	}

	/**
	 * Emits underside ceiling quads, lower cave-floor top quads, and lower floor side skirts for
	 * exposed overhang/cave columns (runs ONLY when {@code regionHasOverhangs && mip <= 1}).
	 */
	private void emitOverhangUndersidesAndFloors(
		final int dim,
		final int pad,
		final int cellSize,
		final int mip,
		final int worldMinY,
		final int maxCliffTiles,
		final WebLodMaterials.@Nullable AtlasUvCache atlas
	) {
		final boolean useAtlas = atlas != null;
		final short[] pSY = this.padSolidY;
		final short[] pBot = this.padSolidBottomY;
		final short[] pSub = this.padSubSolidY;
		final int[] topU0Bits = useAtlas ? atlas.topU0Bits : null;
		final int[] topV0Bits = useAtlas ? atlas.topV0Bits : null;
		final int[] topU1Bits = useAtlas ? atlas.topU1Bits : null;
		final int[] topV1Bits = useAtlas ? atlas.topV1Bits : null;
		final int[] deepU0Bits = useAtlas ? atlas.cliffDeepU0Bits : null;
		final int[] deepV0Bits = useAtlas ? atlas.cliffDeepV0Bits : null;
		final int[] deepU1Bits = useAtlas ? atlas.cliffDeepU1Bits : null;
		final int[] deepV1Bits = useAtlas ? atlas.cliffDeepV1Bits : null;

		for (int gz = 0; gz < dim; gz++) {
			final int row = gz * dim;
			final int padRow = (gz + 1) * pad + 1;
			final int northPadRow = gz * pad + 1;
			final int southPadRow = (gz + 2) * pad + 1;
			final float fz0 = (float) (gz * cellSize);
			final float fz1 = (float) ((gz + 1) * cellSize);
			final int bz0 = Float.floatToRawIntBits(fz0);
			final int bz1 = Float.floatToRawIntBits(fz1);

			for (int gx = 0; gx < dim; gx++) {
				final int pIdx = padRow + gx;
				final short sy = pSY[pIdx];
				if (sy <= VANILLA_SKIP_Y) {
					continue;
				}
				final int idx = row + gx;
				final short sBot = pBot[pIdx];
				final float fx0 = (float) (gx * cellSize);
				final float fx1 = (float) ((gx + 1) * cellSize);
				final int bx0 = Float.floatToRawIntBits(fx0);
				final int bx1 = Float.floatToRawIntBits(fx1);
				final float sinkOff = this.borderCell[idx] ? BORDER_SINK_Y : 0.0F;

				// Grain-mode interior cave walls (Atlas mode already emitted them in emitAtlasDirSkirtAndCaveWall)
				if (!useAtlas) {
					final int top = sy + 1;
					final int myFloor = (sBot != EMPTY_Y) ? sBot : worldMinY;
					final int upperLight = packVertexLight(this.solidCL[idx] & 0xFF000000);
					final int wallLight = (sBot == EMPTY_Y) ? capPackedLightSky(upperLight, 7) : upperLight;
					final int baseRgb = this.solidTopRgb[idx];
					emitGrainInteriorCaveWall(0, pIdx, northPadRow + gx, sy, top, myFloor, worldMinY, fx0, fx1, fz0, fz1, sinkOff, baseRgb, wallLight);
					emitGrainInteriorCaveWall(1, pIdx, southPadRow + gx, sy, top, myFloor, worldMinY, fx0, fx1, fz0, fz1, sinkOff, baseRgb, wallLight);
					emitGrainInteriorCaveWall(2, pIdx, pIdx - 1, sy, top, myFloor, worldMinY, fx0, fx1, fz0, fz1, sinkOff, baseRgb, wallLight);
					emitGrainInteriorCaveWall(3, pIdx, pIdx + 1, sy, top, myFloor, worldMinY, fx0, fx1, fz0, fz1, sinkOff, baseRgb, wallLight);
				}

				if (sBot == EMPTY_Y || !this.padOverhangExposed[pIdx]) {
					continue;
				}
				final short subY = this.subSolidYGrid[idx];
				final int subCL = this.subSolidCLGrid[idx];
				final int nP = northPadRow + gx;
				final int sP = southPadRow + gx;
				final int wP = pIdx - 1;
				final int eP = pIdx + 1;

				// 1. Overhang underside ceiling quad (facing -Y, SHADE_BOTTOM = 0.50)
				final int upperLight = packVertexLight(this.solidCL[idx] & 0xFF000000);
				final int underLight = (subY > VANILLA_SKIP_Y)
					? packVertexLight(subCL & 0xFF000000)
					: capPackedLightSky(upperLight, 10);
				final int byUnder = Float.floatToRawIntBits((float) sBot - sinkOff);
				if (useAtlas) {
					final byte topMat = this.solidMatGrid[idx];
					final int m = WebLodMaterials.clampIndex(topMat);
					final int underAbgr = rgbToAbgrShaded(WebLodMaterials.atlasCliffTintFor(topMat, this.solidTopRgb[idx], true), 255, SHADE_BOTTOM);
					emitBottomQuadOpaqueBits(bx0, bx1, byUnder, bz0, bz1,
						deepU0Bits[m], deepV0Bits[m], deepU1Bits[m], deepV1Bits[m], underAbgr, underLight);
				} else {
					final int underRgb = cliffColor(this.solidTopRgb[idx], 4, sBot);
					final int underAbgr = rgbToAbgrShaded(underRgb, 255, SHADE_BOTTOM);
					emitBottomQuadOpaqueBits(bx0, bx1, byUnder, bz0, bz1,
						Float.floatToRawIntBits(fx0 * GRAIN_UV_SCALE), Float.floatToRawIntBits(fz0 * GRAIN_UV_SCALE),
						Float.floatToRawIntBits(fx1 * GRAIN_UV_SCALE), Float.floatToRawIntBits(fz1 * GRAIN_UV_SCALE),
						underAbgr, underLight);
				}

				// 2. Lower cave floor top surface + side skirts
				if (subY <= VANILLA_SKIP_Y) {
					continue;
				}
				final int subTop = subY + 1;
				final int subRawRgb = subCL & 0xFFFFFF;
				final int subLight = packVertexLight(subCL & 0xFF000000);
				final int bySubTop = Float.floatToRawIntBits((float) subTop - sinkOff);
				final byte subMat = useAtlas ? this.subSolidMatGrid[idx] : WebLodMaterials.MAT_NONE;

				if (useAtlas) {
					final int sm = WebLodMaterials.clampIndex(subMat);
					final int subTopAbgr = rgbToAbgrShaded(WebLodMaterials.atlasTintFor(subMat, subRawRgb), 255, SHADE_TOP);
					emitTopQuadOpaqueBits(bx0, bx1, bySubTop, bz0, bz1,
						topU0Bits[sm], topV0Bits[sm], topU1Bits[sm], topV1Bits[sm], subTopAbgr, subLight);
				} else {
					final int subTopAbgr = rgbToAbgrShaded(subRawRgb, 255, SHADE_TOP);
					emitTopQuadOpaqueBits(bx0, bx1, bySubTop, bz0, bz1,
						Float.floatToRawIntBits(fx0 * GRAIN_UV_SCALE), Float.floatToRawIntBits(fz0 * GRAIN_UV_SCALE),
						Float.floatToRawIntBits(fx1 * GRAIN_UV_SCALE), Float.floatToRawIntBits(fz1 * GRAIN_UV_SCALE),
						subTopAbgr, subLight);
				}

				// Cave floor N/S/W/E skirts
				for (int dir = 0; dir < 4; dir++) {
					final int nbP = (dir == 0) ? nP : (dir == 1 ? sP : (dir == 2 ? wP : eP));
					final short nbSy = pSY[nbP];
					final short nbEffY;
					if (nbSy == VANILLA_SKIP_Y) {
						nbEffY = VANILLA_SKIP_Y;
					} else if (pBot[nbP] != EMPTY_Y) {
						nbEffY = pSub[nbP];
					} else {
						nbEffY = nbSy;
					}
					final int fBot = skirtBottom(subY, nbEffY, worldMinY, false, false);
					if (fBot < subTop) {
						if (useAtlas) {
							emitAtlasCliffFace(dir, bx0, bx1, bz0, bz1, fBot, subTop, cellSize, sinkOff,
								subMat, subRawRgb, subLight, 0, maxCliffTiles, atlas);
						} else {
							final int shade = (dir < 2) ? SHADE_NS : SHADE_EW;
							final int fRgb = cliffColor(subRawRgb, subTop - fBot, subTop);
							final int fAbgr = rgbToAbgrShaded(fRgb, 255, shade);
							final float fy0 = (float) fBot - sinkOff;
							final float fy1 = (float) subTop - sinkOff;
							if (dir == 0) {
								emitNorthQuadOpaque(fx0, fx1, fy0, fy1, fz0,
									fx0 * GRAIN_UV_SCALE, fy1 * GRAIN_UV_SCALE, fx1 * GRAIN_UV_SCALE, fy0 * GRAIN_UV_SCALE, fAbgr, subLight);
							} else if (dir == 1) {
								emitSouthQuadOpaque(fx0, fx1, fy0, fy1, fz1,
									fx0 * GRAIN_UV_SCALE, fy1 * GRAIN_UV_SCALE, fx1 * GRAIN_UV_SCALE, fy0 * GRAIN_UV_SCALE, fAbgr, subLight);
							} else if (dir == 2) {
								emitWestQuadOpaque(fx0, fy0, fy1, fz0, fz1,
									fz0 * GRAIN_UV_SCALE, fy1 * GRAIN_UV_SCALE, fz1 * GRAIN_UV_SCALE, fy0 * GRAIN_UV_SCALE, fAbgr, subLight);
							} else {
								emitEastQuadOpaque(fx1, fy0, fy1, fz0, fz1,
									fz0 * GRAIN_UV_SCALE, fy1 * GRAIN_UV_SCALE, fz1 * GRAIN_UV_SCALE, fy0 * GRAIN_UV_SCALE, fAbgr, subLight);
							}
						}
					}
				}
			}
		}
	}

	private void emitGrainInteriorCaveWall(
		final int dir,
		final int pIdx,
		final int nbPIdx,
		final short sy,
		final int top,
		final int myFloor,
		final int worldMinY,
		final float fx0,
		final float fx1,
		final float fz0,
		final float fz1,
		final float sinkOff,
		final int baseRgb,
		final int wallLight
	) {
		final short nbBot = this.padOverhangExposed[nbPIdx] ? this.padSolidBottomY[nbPIdx] : EMPTY_Y;
		if (nbBot == EMPTY_Y) {
			return;
		}
		final int upperBot = skirtBottom(sy, this.padSolidY[nbPIdx], worldMinY, false, false);
		final int clampedUpperBot = Math.max(upperBot, myFloor);
		final short nbSub = this.padSubSolidY[nbPIdx];
		final int nbFloorTop = (nbSub > VANILLA_SKIP_Y) ? (nbSub + 1) : worldMinY;
		final int caveTop = Math.min(top, Math.min(clampedUpperBot, nbBot));
		final int caveBot = Math.max(myFloor, nbFloorTop);
		if (caveBot >= caveTop) {
			return;
		}
		final int shade = (dir < 2) ? SHADE_NS : SHADE_EW;
		final int abgr = rgbToAbgrShaded(cliffColor(baseRgb, caveTop - caveBot, caveTop), 255, shade);
		final float fy0 = (float) caveBot - sinkOff;
		final float fy1 = (float) caveTop - sinkOff;
		if (dir == 0) {
			emitNorthQuadOpaque(fx0, fx1, fy0, fy1, fz0,
				fx0 * GRAIN_UV_SCALE, fy1 * GRAIN_UV_SCALE, fx1 * GRAIN_UV_SCALE, fy0 * GRAIN_UV_SCALE, abgr, wallLight);
		} else if (dir == 1) {
			emitSouthQuadOpaque(fx0, fx1, fy0, fy1, fz1,
				fx0 * GRAIN_UV_SCALE, fy1 * GRAIN_UV_SCALE, fx1 * GRAIN_UV_SCALE, fy0 * GRAIN_UV_SCALE, abgr, wallLight);
		} else if (dir == 2) {
			emitWestQuadOpaque(fx0, fy0, fy1, fz0, fz1,
				fz0 * GRAIN_UV_SCALE, fy1 * GRAIN_UV_SCALE, fz1 * GRAIN_UV_SCALE, fy0 * GRAIN_UV_SCALE, abgr, wallLight);
		} else {
			emitEastQuadOpaque(fx1, fy0, fy1, fz0, fz1,
				fz0 * GRAIN_UV_SCALE, fy1 * GRAIN_UV_SCALE, fz1 * GRAIN_UV_SCALE, fy0 * GRAIN_UV_SCALE, abgr, wallLight);
		}
	}

	private void emitGreedyWaterTops(final int dim, final int pad, final int cellSize) {
		final int total = dim * dim;
		Arrays.fill(this.visited, 0, total, false);

		for (int gz = 0; gz < dim; gz++) {
			final int row = gz * dim;
			final int padRow = (gz + 1) * pad + 1;
			for (int gx = 0; gx < dim; gx++) {
				final int idx = row + gx;
				if (this.visited[idx]) {
					continue;
				}
				final short wy = this.padWaterY[padRow + gx];
				if (wy <= WATER_SKIP_Y) {
					continue;
				}
				final int cl = this.waterCL[idx];
				final byte alpha = this.waterAlpha[idx];

				int w = 1;
				while (gx + w < dim) {
					int nIdx = idx + w;
					if (this.visited[nIdx]
						|| this.padWaterY[padRow + gx + w] != wy
						|| this.waterCL[nIdx] != cl
						|| this.waterAlpha[nIdx] != alpha) {
						break;
					}
					w++;
				}

				int h = 1;
				outerZ:
				while (gz + h < dim) {
					int nextRow = (gz + h) * dim;
					int nextPadRow = (gz + h + 1) * pad + 1;
					for (int k = 0; k < w; k++) {
						int nIdx = nextRow + gx + k;
						if (this.visited[nIdx]
							|| this.padWaterY[nextPadRow + gx + k] != wy
							|| this.waterCL[nIdx] != cl
							|| this.waterAlpha[nIdx] != alpha) {
							break outerZ;
						}
					}
					h++;
				}

				for (int dz = 0; dz < h; dz++) {
					int vRow = (gz + dz) * dim + gx;
					for (int dx = 0; dx < w; dx++) {
						this.visited[vRow + dx] = true;
					}
				}

				float x0 = (float) (gx * cellSize);
				float x1 = (float) ((gx + w) * cellSize);
				float z0 = (float) (gz * cellSize);
				float z1 = (float) ((gz + h) * cellSize);
				float y = (float) wy + WATER_SURFACE_OFFSET;
				int abgr = rgbToAbgrShaded(cl & 0xFFFFFF, alpha & 0xFF, SHADE_TOP);
				int light = packVertexLight(cl & 0xFF000000);
				emitTopQuadWater(x0, x1, y, z0, z1,
					x0 * GRAIN_UV_SCALE, z0 * GRAIN_UV_SCALE, x1 * GRAIN_UV_SCALE, z1 * GRAIN_UV_SCALE,
					abgr, light);
			}
		}
	}

	private void emitGreedyWaterSkirts(final int dim, final int pad, final int cellSize) {
		// Emit water side skirts only where water cascades over lower terrain or meets an empty boundary
		for (int gz = 0; gz < dim; gz++) {
			final int row = gz * dim;
			final int padRow = (gz + 1) * pad + 1;
			final int northPad = gz * pad + 1;
			final int southPad = (gz + 2) * pad + 1;
			for (int gx = 0; gx < dim; gx++) {
				int idx = row + gx;
				short wy = this.padWaterY[padRow + gx];
				if (wy <= WATER_SKIP_Y) continue;
				short sy = this.padSolidY[padRow + gx];
				int floorY = sy > VANILLA_SKIP_Y ? (sy + 1) : (wy - 4);
				float yTop = (float) wy + WATER_SURFACE_OFFSET;
				float yBot = (float) floorY;
				if (yTop <= yBot + 0.05F) continue;

				int cl = this.waterCL[idx];
				int a = this.waterAlpha[idx] & 0xFF;
				int light = packVertexLight(cl & 0xFF000000);
				float x0 = (float) (gx * cellSize);
				float x1 = (float) ((gx + 1) * cellSize);
				float z0 = (float) (gz * cellSize);
				float z1 = (float) ((gz + 1) * cellSize);

				// Check N, S, W, E neighbors for open water drops (waterfalls/aqueducts)
				if (waterExposedSide(wy, this.padWaterY[northPad + gx], this.padSolidY[northPad + gx])) {
					emitNorthQuadWater(x0, x1, yBot, yTop, z0,
						x0 * GRAIN_UV_SCALE, yTop * GRAIN_UV_SCALE, x1 * GRAIN_UV_SCALE, yBot * GRAIN_UV_SCALE,
						rgbToAbgrShaded(cl & 0xFFFFFF, a, SHADE_NS), light);
				}
				if (waterExposedSide(wy, this.padWaterY[southPad + gx], this.padSolidY[southPad + gx])) {
					emitSouthQuadWater(x0, x1, yBot, yTop, z1,
						x0 * GRAIN_UV_SCALE, yTop * GRAIN_UV_SCALE, x1 * GRAIN_UV_SCALE, yBot * GRAIN_UV_SCALE,
						rgbToAbgrShaded(cl & 0xFFFFFF, a, SHADE_NS), light);
				}
				if (waterExposedSide(wy, this.padWaterY[padRow + gx - 1], this.padSolidY[padRow + gx - 1])) {
					emitWestQuadWater(x0, yBot, yTop, z0, z1,
						z0 * GRAIN_UV_SCALE, yTop * GRAIN_UV_SCALE, z1 * GRAIN_UV_SCALE, yBot * GRAIN_UV_SCALE,
						rgbToAbgrShaded(cl & 0xFFFFFF, a, SHADE_EW), light);
				}
				if (waterExposedSide(wy, this.padWaterY[padRow + gx + 1], this.padSolidY[padRow + gx + 1])) {
					emitEastQuadWater(x1, yBot, yTop, z0, z1,
						z0 * GRAIN_UV_SCALE, yTop * GRAIN_UV_SCALE, z1 * GRAIN_UV_SCALE, yBot * GRAIN_UV_SCALE,
						rgbToAbgrShaded(cl & 0xFFFFFF, a, SHADE_EW), light);
				}
			}
		}
	}

	private static boolean waterExposedSide(final short wy, final short nbWaterY, final short nbSolidY) {
		if (nbWaterY == WATER_SKIP_Y) {
			return false;
		}
		if (nbWaterY != EMPTY_Y && nbWaterY >= wy) {
			return false;
		}
		if (nbSolidY > VANILLA_SKIP_Y && nbSolidY >= wy) {
			return false;
		}
		// Only emit side face if neighbor actually has terrain lower than this water (waterfall)
		return nbSolidY > VANILLA_SKIP_Y && nbSolidY < wy;
	}

	static int skirtBottom(
		final short sy,
		final short nbSy,
		final int worldMinY,
		final boolean sealMipEdge,
		final boolean isUnderwater
	) {
		if (nbSy == EMPTY_Y) {
			// Underwater seabeds never dangle void curtains below the ocean floor; dry frontier
			// terrain gets a crisp 3-block lip instead of a 16-block floating concrete wall.
			return isUnderwater ? (sy + 1) : Math.max(worldMinY, sy + 1 - EDGE_SKIRT_DEPTH_DRY);
		}
		if (nbSy == VANILLA_SKIP_Y) {
			int depth = isUnderwater ? VANILLA_BORDER_SKIRT_DEPTH_WATER : VANILLA_BORDER_SKIRT_DEPTH_DRY;
			return Math.max(worldMinY, sy + 1 - depth);
		}
		int bot = nbSy + 1;
		if (sealMipEdge && nbSy <= sy) {
			// 2-block buried skirt on Mip >= 1 outer region edges seals inter-mip height step seams
			bot = Math.max(worldMinY, Math.min(bot, sy + 1) - 2);
		}
		return bot;
	}

	private static int tintUnderwaterSeabed(final int rgb, final int depth) {
		int r = (rgb >> 16) & 0xFF;
		int g = (rgb >> 8) & 0xFF;
		int b = rgb & 0xFF;
		int keep = Math.max(96, 240 - depth * 7);
		r = (r * keep) >> 8;
		g = ((g * Math.min(255, keep + 10)) >> 8);
		b = Math.min(255, ((b * Math.min(255, keep + 28)) >> 8) + 8);
		return (r << 16) | (g << 8) | b;
	}

	static int cliffColor(final int topRgb, final int dropHeight) {
		return cliffColor(topRgb, dropHeight, 140);
	}

	static int cliffColor(final int topRgb, final int dropHeight, final int topY) {
		if (dropHeight <= 1) {
			return topRgb;
		}
		int r = (topRgb >> 16) & 0xFF;
		int g = (topRgb >> 8) & 0xFF;
		int b = topRgb & 0xFF;
		// Preserve dark blue-green conifer canopies (spruce / snowy taiga) on distant hills so 3D pine
		// crowns standing above white snow never turn into grey stone pillars.
		boolean isDarkConifer = (g >= r + 14) && (g >= b + 14) && (g <= 128) && (Math.abs(r - b) <= 8);
		if (isDarkConifer) {
			return topRgb;
		}
		// Steep cliff below lush green grass OR yellow-olive savanna/swamp grass:
		// expose crisp Minecraft stone grey on drops >= 3 (earth dirt on gentle drop == 2),
		// while preserving bright desert sand, End stone, red sand, and badlands terracotta.
		boolean isGreenGrass = (g >= r + 6) && (g >= b + 8);
		boolean isSavannaGrass = (g >= b + 35) && (r <= 196) && (b <= 115) && (r - g <= 20) && (g - r <= 20);
		if (isGreenGrass || isSavannaGrass) {
			return dropHeight >= 3 ? 0x7F8286 : 0x886346;
		}
		// Steep alpine rock face beneath high-altitude snow-capped mountain peaks ONLY (topY >= 120),
		// so sea-level snow-capped Frozen Ocean icebergs (Y = 63..105) stay crisp white snow!
		if (topY >= 120 && dropHeight >= 4 && r >= 220 && g >= 225 && b >= 225) {
			return 0x82868B;
		}
		return topRgb;
	}

	private static int rgbToAbgrShaded(final int rgb, final int alpha, final int shade256) {
		int r = (((rgb >> 16) & 0xFF) * shade256) >> 8;
		int g = (((rgb >> 8) & 0xFF) * shade256) >> 8;
		int b = ((rgb & 0xFF) * shade256) >> 8;
		return ((alpha & 0xFF) << 24) | ((b & 0xFF) << 16) | ((g & 0xFF) << 8) | (r & 0xFF);
	}

	private static int packVertexLight(final int colorLightHighByte) {
		int block = (colorLightHighByte >>> 24) & 0xF;
		int sky = (colorLightHighByte >>> 28) & 0xF;
		return ((sky << 4) << 16) | (block << 4);
	}

	private void ensureOpaqueCap(final int extraInts) {
		int need = this.opaqueIntCount + extraInts;
		if (need > this.opaqueInts.length) {
			this.opaqueInts = Arrays.copyOf(this.opaqueInts, Math.max(need, this.opaqueInts.length << 1));
		}
	}

	private void ensureWaterCap(final int extraInts) {
		int need = this.waterIntCount + extraInts;
		if (need > this.waterInts.length) {
			this.waterInts = Arrays.copyOf(this.waterInts, Math.max(need, this.waterInts.length << 1));
		}
	}

	// ---- CCW Quad emitters matching DefaultVertexFormat.BLOCK (Position, Color, UV0, UV2) ----
	// Explicit (u0,v0)->(u0,v1)->(u1,v1)->(u1,v0) spans support both live AtlasIds.BLOCKS sprites and
	// world-scale repeating pixel-grain UVs with strictly non-zero dpdx/dpdy in sampleNearest/RGSS.
	// When ShaderBlockIds.active == true, UV2 high bytes carry exact 3-bit face normals + water mc_Entity;
	// when false, high bytes remain strictly 0 (pure vanilla lightmap coords).

	private void emitTopQuadOpaque(
		final float x0, final float x1, final float y, final float z0, final float z1,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitTopQuadOpaqueBits(
			Float.floatToRawIntBits(x0), Float.floatToRawIntBits(x1), Float.floatToRawIntBits(y),
			Float.floatToRawIntBits(z0), Float.floatToRawIntBits(z1),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitTopQuadOpaqueBits(
		final int bx0, final int bx1, final int by, final int bz0, final int bz1,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureOpaqueCap(28);
		int[] b = this.opaqueInts;
		int p = this.opaqueIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_UP) : light;
		// v0: (x0, y, z0)
		b[p] = bx0; b[p + 1] = by; b[p + 2] = bz0; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		// v1: (x0, y, z1)
		b[p + 7] = bx0; b[p + 8] = by; b[p + 9] = bz1; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		// v2: (x1, y, z1)
		b[p + 14] = bx1; b[p + 15] = by; b[p + 16] = bz1; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		// v3: (x1, y, z0)
		b[p + 21] = bx1; b[p + 22] = by; b[p + 23] = bz0; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.opaqueIntCount = p + 28;
	}

	private void emitBottomQuadOpaqueBits(
		final int bx0, final int bx1, final int by, final int bz0, final int bz1,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureOpaqueCap(28);
		int[] b = this.opaqueInts;
		int p = this.opaqueIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_DOWN) : light;
		// CCW facing -Y (visible from below looking up into caves/overhangs): (x0,z0)->(x1,z0)->(x1,z1)->(x0,z1)
		b[p] = bx0; b[p + 1] = by; b[p + 2] = bz0; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx1; b[p + 8] = by; b[p + 9] = bz0; b[p + 10] = abgr; b[p + 11] = bu1; b[p + 12] = bv0; b[p + 13] = vLight;
		b[p + 14] = bx1; b[p + 15] = by; b[p + 16] = bz1; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx0; b[p + 22] = by; b[p + 23] = bz1; b[p + 24] = abgr; b[p + 25] = bu0; b[p + 26] = bv1; b[p + 27] = vLight;
		this.opaqueIntCount = p + 28;
	}

	private void emitNorthQuadOpaque(
		final float x0, final float x1, final float y0, final float y1, final float z,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitNorthQuadOpaqueBits(
			Float.floatToRawIntBits(x0), Float.floatToRawIntBits(x1),
			Float.floatToRawIntBits(y0), Float.floatToRawIntBits(y1), Float.floatToRawIntBits(z),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitNorthQuadOpaqueBits(
		final int bx0, final int bx1, final int by0, final int by1, final int bz,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureOpaqueCap(28);
		int[] b = this.opaqueInts;
		int p = this.opaqueIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_NORTH) : light;
		// CCW facing -Z: (x1,y1,z) -> (x1,y0,z) -> (x0,y0,z) -> (x0,y1,z)
		b[p] = bx1; b[p + 1] = by1; b[p + 2] = bz; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx1; b[p + 8] = by0; b[p + 9] = bz; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx0; b[p + 15] = by0; b[p + 16] = bz; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx0; b[p + 22] = by1; b[p + 23] = bz; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.opaqueIntCount = p + 28;
	}

	private void emitSouthQuadOpaque(
		final float x0, final float x1, final float y0, final float y1, final float z,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitSouthQuadOpaqueBits(
			Float.floatToRawIntBits(x0), Float.floatToRawIntBits(x1),
			Float.floatToRawIntBits(y0), Float.floatToRawIntBits(y1), Float.floatToRawIntBits(z),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitSouthQuadOpaqueBits(
		final int bx0, final int bx1, final int by0, final int by1, final int bz,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureOpaqueCap(28);
		int[] b = this.opaqueInts;
		int p = this.opaqueIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_SOUTH) : light;
		// CCW facing +Z: (x0,y1,z) -> (x0,y0,z) -> (x1,y0,z) -> (x1,y1,z)
		b[p] = bx0; b[p + 1] = by1; b[p + 2] = bz; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx0; b[p + 8] = by0; b[p + 9] = bz; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx1; b[p + 15] = by0; b[p + 16] = bz; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx1; b[p + 22] = by1; b[p + 23] = bz; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.opaqueIntCount = p + 28;
	}

	private void emitWestQuadOpaque(
		final float x, final float y0, final float y1, final float z0, final float z1,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitWestQuadOpaqueBits(
			Float.floatToRawIntBits(x), Float.floatToRawIntBits(y0), Float.floatToRawIntBits(y1),
			Float.floatToRawIntBits(z0), Float.floatToRawIntBits(z1),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitWestQuadOpaqueBits(
		final int bx, final int by0, final int by1, final int bz0, final int bz1,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureOpaqueCap(28);
		int[] b = this.opaqueInts;
		int p = this.opaqueIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_WEST) : light;
		// CCW facing -X: (x,y1,z0) -> (x,y0,z0) -> (x,y0,z1) -> (x,y1,z1)
		b[p] = bx; b[p + 1] = by1; b[p + 2] = bz0; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx; b[p + 8] = by0; b[p + 9] = bz0; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx; b[p + 15] = by0; b[p + 16] = bz1; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx; b[p + 22] = by1; b[p + 23] = bz1; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.opaqueIntCount = p + 28;
	}

	private void emitEastQuadOpaque(
		final float x, final float y0, final float y1, final float z0, final float z1,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitEastQuadOpaqueBits(
			Float.floatToRawIntBits(x), Float.floatToRawIntBits(y0), Float.floatToRawIntBits(y1),
			Float.floatToRawIntBits(z0), Float.floatToRawIntBits(z1),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitEastQuadOpaqueBits(
		final int bx, final int by0, final int by1, final int bz0, final int bz1,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureOpaqueCap(28);
		int[] b = this.opaqueInts;
		int p = this.opaqueIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_EAST) : light;
		// CCW facing +X: (x,y1,z1) -> (x,y0,z1) -> (x,y0,z0) -> (x,y1,z0)
		b[p] = bx; b[p + 1] = by1; b[p + 2] = bz1; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx; b[p + 8] = by0; b[p + 9] = bz1; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx; b[p + 15] = by0; b[p + 16] = bz0; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx; b[p + 22] = by1; b[p + 23] = bz0; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.opaqueIntCount = p + 28;
	}

	private void emitTopQuadWater(
		final float x0, final float x1, final float y, final float z0, final float z1,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitTopQuadWaterBits(
			Float.floatToRawIntBits(x0), Float.floatToRawIntBits(x1), Float.floatToRawIntBits(y),
			Float.floatToRawIntBits(z0), Float.floatToRawIntBits(z1),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitTopQuadWaterBits(
		final int bx0, final int bx1, final int by, final int bz0, final int bz1,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureWaterCap(28);
		int[] b = this.waterInts;
		int p = this.waterIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_UP | this.activeWaterBlockBits) : light;
		b[p] = bx0; b[p + 1] = by; b[p + 2] = bz0; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx0; b[p + 8] = by; b[p + 9] = bz1; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx1; b[p + 15] = by; b[p + 16] = bz1; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx1; b[p + 22] = by; b[p + 23] = bz0; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.waterIntCount = p + 28;
	}

	private void emitNorthQuadWater(
		final float x0, final float x1, final float y0, final float y1, final float z,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitNorthQuadWaterBits(
			Float.floatToRawIntBits(x0), Float.floatToRawIntBits(x1),
			Float.floatToRawIntBits(y0), Float.floatToRawIntBits(y1), Float.floatToRawIntBits(z),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitNorthQuadWaterBits(
		final int bx0, final int bx1, final int by0, final int by1, final int bz,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureWaterCap(28);
		int[] b = this.waterInts;
		int p = this.waterIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_NORTH | this.activeWaterBlockBits) : light;
		b[p] = bx1; b[p + 1] = by1; b[p + 2] = bz; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx1; b[p + 8] = by0; b[p + 9] = bz; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx0; b[p + 15] = by0; b[p + 16] = bz; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx0; b[p + 22] = by1; b[p + 23] = bz; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.waterIntCount = p + 28;
	}

	private void emitSouthQuadWater(
		final float x0, final float x1, final float y0, final float y1, final float z,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitSouthQuadWaterBits(
			Float.floatToRawIntBits(x0), Float.floatToRawIntBits(x1),
			Float.floatToRawIntBits(y0), Float.floatToRawIntBits(y1), Float.floatToRawIntBits(z),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitSouthQuadWaterBits(
		final int bx0, final int bx1, final int by0, final int by1, final int bz,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureWaterCap(28);
		int[] b = this.waterInts;
		int p = this.waterIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_SOUTH | this.activeWaterBlockBits) : light;
		b[p] = bx0; b[p + 1] = by1; b[p + 2] = bz; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx0; b[p + 8] = by0; b[p + 9] = bz; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx1; b[p + 15] = by0; b[p + 16] = bz; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx1; b[p + 22] = by1; b[p + 23] = bz; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.waterIntCount = p + 28;
	}

	private void emitWestQuadWater(
		final float x, final float y0, final float y1, final float z0, final float z1,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitWestQuadWaterBits(
			Float.floatToRawIntBits(x), Float.floatToRawIntBits(y0), Float.floatToRawIntBits(y1),
			Float.floatToRawIntBits(z0), Float.floatToRawIntBits(z1),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitWestQuadWaterBits(
		final int bx, final int by0, final int by1, final int bz0, final int bz1,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureWaterCap(28);
		int[] b = this.waterInts;
		int p = this.waterIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_WEST | this.activeWaterBlockBits) : light;
		b[p] = bx; b[p + 1] = by1; b[p + 2] = bz0; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx; b[p + 8] = by0; b[p + 9] = bz0; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx; b[p + 15] = by0; b[p + 16] = bz1; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx; b[p + 22] = by1; b[p + 23] = bz1; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.waterIntCount = p + 28;
	}

	private void emitEastQuadWater(
		final float x, final float y0, final float y1, final float z0, final float z1,
		final float u0, final float v0, final float u1, final float v1,
		final int abgr, final int light
	) {
		emitEastQuadWaterBits(
			Float.floatToRawIntBits(x), Float.floatToRawIntBits(y0), Float.floatToRawIntBits(y1),
			Float.floatToRawIntBits(z0), Float.floatToRawIntBits(z1),
			Float.floatToRawIntBits(u0), Float.floatToRawIntBits(v0),
			Float.floatToRawIntBits(u1), Float.floatToRawIntBits(v1),
			abgr, light);
	}

	private void emitEastQuadWaterBits(
		final int bx, final int by0, final int by1, final int bz0, final int bz1,
		final int bu0, final int bv0, final int bu1, final int bv1,
		final int abgr, final int light
	) {
		ensureWaterCap(28);
		int[] b = this.waterInts;
		int p = this.waterIntCount;
		int vLight = this.activeShaderTagged ? (light | SHADER_FACE_EAST | this.activeWaterBlockBits) : light;
		b[p] = bx; b[p + 1] = by1; b[p + 2] = bz1; b[p + 3] = abgr; b[p + 4] = bu0; b[p + 5] = bv0; b[p + 6] = vLight;
		b[p + 7] = bx; b[p + 8] = by0; b[p + 9] = bz1; b[p + 10] = abgr; b[p + 11] = bu0; b[p + 12] = bv1; b[p + 13] = vLight;
		b[p + 14] = bx; b[p + 15] = by0; b[p + 16] = bz0; b[p + 17] = abgr; b[p + 18] = bu1; b[p + 19] = bv1; b[p + 20] = vLight;
		b[p + 21] = bx; b[p + 22] = by1; b[p + 23] = bz0; b[p + 24] = abgr; b[p + 25] = bu1; b[p + 26] = bv0; b[p + 27] = vLight;
		this.waterIntCount = p + 28;
	}

	ByteBuffer packIntsToScratch(final int[] ints, final int intCount) {
		int byteLen = intCount * 4;
		ByteBuffer buf = this.uploadScratch;
		IntBuffer intBuf = this.uploadIntScratch;
		if (buf == null || intBuf == null || buf.capacity() < byteLen) {
			int cap = Math.max(byteLen, 65536);
			buf = ByteBuffer.allocateDirect(cap).order(ByteOrder.LITTLE_ENDIAN);
			intBuf = buf.asIntBuffer();
			this.uploadScratch = buf;
			this.uploadIntScratch = intBuf;
		}
		intBuf.clear();
		intBuf.put(ints, 0, intCount);
		buf.position(0).limit(byteLen);
		return buf;
	}

	/**
	 * Cached GPU mesh for one 4x4 chunk LOD region. Holds separate opaque solid and translucent
	 * water vertex buffers uploaded once per rebuild (zero per-frame uploads).
	 */
	static final class LodRegionMesh implements AutoCloseable {
		final int regionX;
		final int regionZ;
		final int originX;
		final int originZ;

		float minY;
		float maxY;
		int builtMipLevel = -1;
		int builtVanillaMask = -1;
		int builtWaterMask = -1;
		boolean builtTexturedAtlas;
		int builtAtlasVersion;
		boolean builtShaderTagged;
		int builtShaderBlockVersion;
		boolean dirty = true;
		long firstBuildMillis;

		@Nullable GpuBuffer opaqueBuffer;
		@Nullable GpuBufferSlice opaqueSlice;
		int opaqueQuads;
		int opaqueIndexCount;

		@Nullable GpuBuffer waterBuffer;
		@Nullable GpuBufferSlice waterSlice;
		int waterQuads;
		int waterIndexCount;

		// Per-frame sort/visibility/UBO scratch & O(1) dense list membership indices
		float camDistSq;
		int frameUboSlot = -1;
		int nonEmptyListIdx = -1;
		int dirtyListIdx = -1;

		LodRegionMesh(final int regionX, final int regionZ) {
			this.regionX = regionX;
			this.regionZ = regionZ;
			this.originX = regionX * REGION_BLOCKS;
			this.originZ = regionZ * REGION_BLOCKS;
		}

		boolean hasGeometry() {
			return this.opaqueIndexCount > 0 || this.waterIndexCount > 0;
		}

		void setEmpty() {
			releaseBuffers();
			this.opaqueQuads = 0;
			this.opaqueIndexCount = 0;
			this.waterQuads = 0;
			this.waterIndexCount = 0;
		}

		void upload(
			final WebLodMesher mesher,
			final int[] oInts,
			final int oCount,
			final int oQuads,
			final int[] wInts,
			final int wCount,
			final int wQuads,
			final long nowMillis
		) {
			GpuDevice device = RenderSystem.tryGetDevice();
			if (device == null) {
				setEmpty();
				return;
			}

			CommandEncoder encoder = null;

			if (oQuads > 0 && oCount > 0) {
				ByteBuffer data = mesher.packIntsToScratch(oInts, oCount);
				int byteLen = oCount * 4;
				GpuBuffer existing = this.opaqueBuffer;
				if (existing != null && !existing.isClosed()
					&& byteLen <= existing.size() && byteLen >= (existing.size() >>> 1)) {
					GpuBufferSlice slice = (this.opaqueSlice != null && this.opaqueSlice.length() == byteLen)
						? this.opaqueSlice
						: existing.slice(0L, byteLen);
					if (encoder == null) {
						encoder = device.createCommandEncoder();
					}
					encoder.writeToBuffer(slice, data);
					this.opaqueSlice = slice;
				} else {
					releaseOpaqueBuffer();
					GpuBuffer buf = device.createBuffer(LABEL_LOD_SOLID, GpuBuffer.USAGE_VERTEX | GpuBuffer.USAGE_COPY_DST, data);
					this.opaqueBuffer = buf;
					this.opaqueSlice = buf.slice(0L, byteLen);
				}
				this.opaqueQuads = oQuads;
				this.opaqueIndexCount = oQuads * 6;
			} else {
				releaseOpaqueBuffer();
				this.opaqueQuads = 0;
				this.opaqueIndexCount = 0;
			}

			if (wQuads > 0 && wCount > 0) {
				ByteBuffer data = mesher.packIntsToScratch(wInts, wCount);
				int byteLen = wCount * 4;
				GpuBuffer existing = this.waterBuffer;
				if (existing != null && !existing.isClosed()
					&& byteLen <= existing.size() && byteLen >= (existing.size() >>> 1)) {
					GpuBufferSlice slice = (this.waterSlice != null && this.waterSlice.length() == byteLen)
						? this.waterSlice
						: existing.slice(0L, byteLen);
					if (encoder == null) {
						encoder = device.createCommandEncoder();
					}
					encoder.writeToBuffer(slice, data);
					this.waterSlice = slice;
				} else {
					releaseWaterBuffer();
					GpuBuffer buf = device.createBuffer(LABEL_LOD_WATER, GpuBuffer.USAGE_VERTEX | GpuBuffer.USAGE_COPY_DST, data);
					this.waterBuffer = buf;
					this.waterSlice = buf.slice(0L, byteLen);
				}
				this.waterQuads = wQuads;
				this.waterIndexCount = wQuads * 6;
			} else {
				releaseWaterBuffer();
				this.waterQuads = 0;
				this.waterIndexCount = 0;
			}

			if (this.firstBuildMillis == 0L && (this.opaqueIndexCount > 0 || this.waterIndexCount > 0)) {
				this.firstBuildMillis = nowMillis;
			}
		}

		private void releaseOpaqueBuffer() {
			if (this.opaqueBuffer != null) {
				try {
					this.opaqueBuffer.close();
				} catch (Throwable ignored) {
				}
				this.opaqueBuffer = null;
				this.opaqueSlice = null;
			}
		}

		private void releaseWaterBuffer() {
			if (this.waterBuffer != null) {
				try {
					this.waterBuffer.close();
				} catch (Throwable ignored) {
				}
				this.waterBuffer = null;
				this.waterSlice = null;
			}
		}

		private void releaseBuffers() {
			releaseOpaqueBuffer();
			releaseWaterBuffer();
		}

		@Override
		public void close() {
			releaseBuffers();
			this.opaqueQuads = 0;
			this.opaqueIndexCount = 0;
			this.waterQuads = 0;
			this.waterIndexCount = 0;
		}
	}
}
