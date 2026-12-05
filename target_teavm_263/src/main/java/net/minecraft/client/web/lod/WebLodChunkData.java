package net.minecraft.client.web.lod;

import java.util.Arrays;
import org.jspecify.annotations.Nullable;

/**
 * Compact multi-mip (16x16, 8x8, 4x4, 2x2, 1x1 L4) surface + water-depth column summary for one chunk.
 *
 * <p>Uses flat primitive arrays with optional water storage (null in dry chunks, Nether, End), and
 * supports ultra-compact L4-only storage ({@code solidY == null}, ~48 bytes/chunk) for distant
 * {@code 1x1} procedural chunks beyond 64 chunks so 256-chunk horizons fit easily in WasmGC memory.
 *
 * <p>Color + light packing: {@code ((skyLight & 0xF) << 28) | ((blockLight & 0xF) << 24) | (rgb & 0xFFFFFF)}.
 */
final class WebLodChunkData {
	static final short EMPTY_Y = Short.MIN_VALUE;

	final int chunkX;
	final int chunkZ;

	// Mip 0: 16x16 (1x1 block cells), index = (lz << 4) | lx (null in compact L4-only far chunks)
	@Nullable short[] solidY;
	@Nullable int[] solidColorLight;
	@Nullable byte[] solidMat;
	@Nullable short[] waterY;
	@Nullable int[] waterColorLight;
	// Optional overhang / cave-mouth layer (null in chunks without exposed overhangs -> 0 B overhead!)
	@Nullable short[] solidBottomY;
	@Nullable short[] subSolidY;
	@Nullable int[] subSolidCL;
	@Nullable byte[] subSolidMat;

	// Mip 1: 8x8 (2x2 block cells), index = (mz << 3) | mx
	@Nullable short[] mip1SolidY;
	@Nullable int[] mip1SolidCL;
	@Nullable byte[] mip1SolidMat;
	@Nullable short[] mip1WaterY;
	@Nullable int[] mip1WaterCL;
	@Nullable short[] mip1SolidBottomY;
	@Nullable short[] mip1SubSolidY;
	@Nullable int[] mip1SubSolidCL;
	@Nullable byte[] mip1SubSolidMat;

	// Mip 2: 4x4 (4x4 block cells), index = (mz << 2) | mx
	@Nullable short[] mip2SolidY;
	@Nullable int[] mip2SolidCL;
	@Nullable short[] mip2WaterY;
	@Nullable int[] mip2WaterCL;

	// Mip 3: 2x2 (8x8 block cells), index = (mz << 1) | mx
	@Nullable short[] mip3SolidY;
	@Nullable int[] mip3SolidCL;
	@Nullable short[] mip3WaterY;
	@Nullable int[] mip3WaterCL;

	// Mip 4 (L4): 1x1 (16x16 block cell per chunk, stored inline as scalars for 0 array overhead)
	short l4SolidY = EMPTY_Y;
	int l4SolidCL;
	byte l4SolidMat;
	short l4WaterY = EMPTY_Y;
	int l4WaterCL;

	short minY = Short.MAX_VALUE;
	short maxY = Short.MIN_VALUE;
	boolean hasAnyData;
	boolean hasWater;
	boolean hasOverhangs;
	// Bitmask of lazily built mip levels: bit 0 = mip1 (8x8), bit 1 = mip2 (4x4), bit 2 = mip3 (2x2), bit 3 = mip4 (1x1 L4)
	byte builtMipMask;
	boolean isProcedural;
	byte proceduralGridN;
	boolean needsLightRecapture;
	boolean lightRecaptured;
	boolean dirtyForStorage;
	int lastAccessFrame;
	int capturedAtFrame;

	WebLodChunkData(final int chunkX, final int chunkZ) {
		this(chunkX, chunkZ, false);
	}

	WebLodChunkData(final int chunkX, final int chunkZ, final boolean compactL4Only) {
		this.chunkX = chunkX;
		this.chunkZ = chunkZ;
		if (!compactL4Only) {
			this.solidY = new short[256];
			this.solidColorLight = new int[256];
			this.solidMat = new byte[256];
			Arrays.fill(this.solidY, EMPTY_Y);
		}
	}

	boolean isCompactL4() {
		return this.solidY == null && this.mip1SolidY == null && this.mip2SolidY == null;
	}

	boolean isCompactMip1() {
		return this.solidY == null && this.mip1SolidY != null;
	}

	boolean isCompactMip2() {
		return this.solidY == null && this.mip1SolidY == null && this.mip2SolidY != null;
	}

	void ensureBaseArrays() {
		if (this.solidY == null) {
			this.solidY = new short[256];
			Arrays.fill(this.solidY, EMPTY_Y);
		}
		if (this.solidColorLight == null) {
			this.solidColorLight = new int[256];
		}
		if (this.solidMat == null) {
			this.solidMat = new byte[256];
		}
	}

	private void materializeBaseFromL4() {
		if (this.solidY != null && this.solidColorLight != null && this.solidMat != null) {
			return;
		}
		this.solidY = new short[256];
		this.solidColorLight = new int[256];
		this.solidMat = new byte[256];
		if (this.mip1SolidY != null && this.mip1SolidCL != null) {
			// Expand compact 8x8 Mip 1 arrays into 16x16 base arrays if player walks within Mip 0 range
			final short[] srcSY = this.mip1SolidY;
			final int[] srcSCL = this.mip1SolidCL;
			final byte[] srcSMat = this.mip1SolidMat;
			final short[] srcWY = this.mip1WaterY;
			final int[] srcWCL = this.mip1WaterCL;
			final boolean copyWater = this.hasWater && srcWY != null && srcWCL != null;
			if (copyWater) {
				ensureWaterArrays();
			} else {
				this.waterY = null;
				this.waterColorLight = null;
			}
			for (int mz = 0; mz < 8; mz++) {
				int zStart = mz << 1;
				int mRow = mz << 3;
				for (int mx = 0; mx < 8; mx++) {
					int mIdx = mRow + mx;
					short sy = srcSY[mIdx];
					int scl = srcSCL[mIdx];
					byte smat = srcSMat != null ? srcSMat[mIdx] : WebLodMaterials.MAT_NONE;
					short wy = copyWater ? srcWY[mIdx] : EMPTY_Y;
					int wcl = copyWater ? srcWCL[mIdx] : 0;
					int xStart = mx << 1;
					int dRow0 = zStart << 4;
					int dRow1 = (zStart + 1) << 4;
					int i00 = dRow0 | xStart;
					int i10 = i00 + 1;
					int i01 = dRow1 | xStart;
					int i11 = i01 + 1;
					this.solidY[i00] = sy; this.solidY[i10] = sy; this.solidY[i01] = sy; this.solidY[i11] = sy;
					this.solidColorLight[i00] = scl; this.solidColorLight[i10] = scl;
					this.solidColorLight[i01] = scl; this.solidColorLight[i11] = scl;
					this.solidMat[i00] = smat; this.solidMat[i10] = smat; this.solidMat[i01] = smat; this.solidMat[i11] = smat;
					if (copyWater) {
						this.waterY[i00] = wy; this.waterY[i10] = wy; this.waterY[i01] = wy; this.waterY[i11] = wy;
						this.waterColorLight[i00] = wcl; this.waterColorLight[i10] = wcl;
						this.waterColorLight[i01] = wcl; this.waterColorLight[i11] = wcl;
					}
				}
			}
			return;
		}
		if (this.mip2SolidY != null && this.mip2SolidCL != null) {
			// Expand compact 4x4 Mip 2 arrays into 16x16 base arrays if player walks within Mip 0..1 range
			final short[] srcSY = this.mip2SolidY;
			final int[] srcSCL = this.mip2SolidCL;
			final short[] srcWY = this.mip2WaterY;
			final int[] srcWCL = this.mip2WaterCL;
			final boolean copyWater = this.hasWater && srcWY != null && srcWCL != null;
			if (copyWater) {
				ensureWaterArrays();
			} else {
				this.waterY = null;
				this.waterColorLight = null;
			}
			for (int mz = 0; mz < 4; mz++) {
				int zStart = mz << 2;
				int mRow = mz << 2;
				for (int mx = 0; mx < 4; mx++) {
					int mIdx = mRow + mx;
					short sy = srcSY[mIdx];
					int scl = srcSCL[mIdx];
					short wy = copyWater ? srcWY[mIdx] : EMPTY_Y;
					int wcl = copyWater ? srcWCL[mIdx] : 0;
					int xStart = mx << 2;
					for (int dz = 0; dz < 4; dz++) {
						int dRow = (zStart + dz) << 4;
						for (int dx = 0; dx < 4; dx++) {
							int dIdx = dRow | (xStart + dx);
							this.solidY[dIdx] = sy;
							this.solidColorLight[dIdx] = scl;
							this.solidMat[dIdx] = WebLodMaterials.MAT_NONE;
							if (copyWater) {
								this.waterY[dIdx] = wy;
								this.waterColorLight[dIdx] = wcl;
							}
						}
					}
				}
			}
			return;
		}
		Arrays.fill(this.solidY, this.l4SolidY);
		Arrays.fill(this.solidColorLight, this.l4SolidCL);
		Arrays.fill(this.solidMat, this.l4SolidMat);
		if (this.hasWater && this.l4WaterY != EMPTY_Y) {
			ensureWaterArrays();
			Arrays.fill(this.waterY, this.l4WaterY);
			Arrays.fill(this.waterColorLight, this.l4WaterCL);
		} else {
			this.waterY = null;
			this.waterColorLight = null;
		}
	}

	@Nullable byte[] solidMatForMip0() {
		return solidMatForMip(0);
	}

	@Nullable byte[] solidMatForMip(final int level) {
		if (level <= 0) {
			if (this.solidY == null) {
				materializeBaseFromL4();
			}
			return this.solidMat;
		}
		if (level == 1) {
			ensureMipLevel(1);
			return this.mip1SolidMat;
		}
		return null;
	}

	static int packColorLight(final int rgb, final int blockLight, final int skyLight) {
		return ((skyLight & 0xF) << 28) | ((blockLight & 0xF) << 24) | (rgb & 0xFFFFFF);
	}

	static int unpackRgb(final int colorLight) {
		return colorLight & 0xFFFFFF;
	}

	static int unpackBlockLight(final int colorLight) {
		return (colorLight >>> 24) & 0xF;
	}

	static int unpackSkyLight(final int colorLight) {
		return (colorLight >>> 28) & 0xF;
	}

	void ensureWaterArrays() {
		if (this.waterY == null) {
			this.waterY = new short[256];
			Arrays.fill(this.waterY, EMPTY_Y);
		}
		if (this.waterColorLight == null) {
			this.waterColorLight = new int[256];
		}
	}

	void clearWaterArrays() {
		this.hasWater = false;
		this.waterY = null;
		this.waterColorLight = null;
		this.mip1WaterY = null;
		this.mip1WaterCL = null;
		this.mip2WaterY = null;
		this.mip2WaterCL = null;
		this.mip3WaterY = null;
		this.mip3WaterCL = null;
	}

	void ensureOverhangArrays() {
		if (this.solidBottomY == null) {
			this.solidBottomY = new short[256];
			Arrays.fill(this.solidBottomY, EMPTY_Y);
		}
		if (this.subSolidY == null) {
			this.subSolidY = new short[256];
			Arrays.fill(this.subSolidY, EMPTY_Y);
		}
		if (this.subSolidCL == null) {
			this.subSolidCL = new int[256];
		}
		if (this.subSolidMat == null) {
			this.subSolidMat = new byte[256];
		}
	}

	void clearOverhangArrays() {
		this.hasOverhangs = false;
		this.solidBottomY = null;
		this.subSolidY = null;
		this.subSolidCL = null;
		this.subSolidMat = null;
		this.mip1SolidBottomY = null;
		this.mip1SubSolidY = null;
		this.mip1SubSolidCL = null;
		this.mip1SubSolidMat = null;
	}

	/**
	 * Populates this chunk from a coarse procedural grid ({@code gridN} in {@code {1, 2, 4, 8, 16}},
	 * row-major {@code gz * gridN + gx}) sampled off-thread by the server worker.
	 *
	 * <p>Upsamples each coarse cell as a constant {@code step x step} block into the 16x16 base grid
	 * so greedy meshing collapses each cell into a single quad with seamless borders against real
	 * 16x16 captures and zero temporary allocations.
	 */
	boolean fillFromCoarseGrid(
		final int gridN,
		final short[] srcSolidY,
		final int[] srcSolidRgb,
		final @Nullable short[] srcWaterY,
		final @Nullable int[] srcWaterRgb,
		final int skyLight
	) {
		return fillFromCoarseGrid(gridN, srcSolidY, srcSolidRgb, null, srcWaterY, srcWaterRgb, skyLight);
	}

	boolean fillFromCoarseGrid(
		final int gridN,
		final short[] srcSolidY,
		final int[] srcSolidRgb,
		final @Nullable byte[] srcSolidMat,
		final @Nullable short[] srcWaterY,
		final @Nullable int[] srcWaterRgb,
		final int skyLight
	) {
		if (gridN != 1 && gridN != 2 && gridN != 4 && gridN != 8 && gridN != 16) {
			return false;
		}
		final int count = gridN * gridN;
		if (srcSolidY == null || srcSolidRgb == null || srcSolidY.length < count || srcSolidRgb.length < count) {
			return false;
		}
		final boolean hasMat = srcSolidMat != null && srcSolidMat.length >= count;

		// Fast-path for gridN == 1 (1x1 L4 far horizon): store inline as scalars with ZERO 256-entry array allocation
		if (gridN == 1) {
			final int clampedSky = skyLight & 0xF;
			final short sy = srcSolidY[0];
			final byte smat = (sy != EMPTY_Y && hasMat) ? srcSolidMat[0] : WebLodMaterials.MAT_NONE;
			int l4Rgb = srcSolidRgb[0] & 0xFFFFFF;
			if (smat == WebLodMaterials.MAT_SNOWY_LEAVES) {
				// Blend snowy conifer forest canopy with snowy ground (~40% snow) on far 16x16 L4 horizon
				l4Rgb = blendRgb256(l4Rgb, 0xEEF4F5, 104);
			}
			final int scl = sy != EMPTY_Y ? packColorLight(l4Rgb, 0, clampedSky) : 0;
			final short wy = (srcWaterY != null && srcWaterRgb != null && srcWaterY.length >= 1 && srcWaterRgb.length >= 1)
				? srcWaterY[0]
				: EMPTY_Y;
			final int wcl = wy != EMPTY_Y ? packColorLight(srcWaterRgb[0] & 0xFFFFFF, 0, clampedSky) : 0;

			this.l4SolidY = sy;
			this.l4SolidCL = scl;
			this.l4SolidMat = smat;
			this.l4WaterY = wy;
			this.l4WaterCL = wcl;
			this.solidY = null;
			this.solidColorLight = null;
			this.solidMat = null;
			this.waterY = null;
			this.waterColorLight = null;
			this.mip1SolidY = null;
			this.mip1SolidCL = null;
			this.mip1SolidMat = null;
			this.mip1WaterY = null;
			this.mip1WaterCL = null;
			this.mip2SolidY = null;
			this.mip2SolidCL = null;
			this.mip2WaterY = null;
			this.mip2WaterCL = null;
			this.mip3SolidY = null;
			this.mip3SolidCL = null;
			this.mip3WaterY = null;
			this.mip3WaterCL = null;

			this.hasWater = wy != EMPTY_Y;
			this.hasAnyData = sy != EMPTY_Y || this.hasWater;
			if (this.hasAnyData) {
				short lo = sy != EMPTY_Y ? sy : wy;
				short hi = lo;
				if (this.hasWater) {
					if (wy < lo) lo = wy;
					if (wy > hi) hi = wy;
				}
				this.minY = lo;
				this.maxY = hi;
			} else {
				this.minY = 0;
				this.maxY = 0;
			}
			this.builtMipMask = 8; // L4 scalar already populated
			this.isProcedural = true;
			this.proceduralGridN = 1;
			this.dirtyForStorage = false;
			this.capturedAtFrame = 0;
			this.needsLightRecapture = false;
			this.lightRecaptured = false;
			return this.hasAnyData;
		}

		ensureBaseArrays();
		boolean anyWater = false;
		if (srcWaterY != null && srcWaterRgb != null && srcWaterY.length >= count && srcWaterRgb.length >= count) {
			for (int i = 0; i < count; i++) {
				if (srcWaterY[i] != EMPTY_Y) {
					anyWater = true;
					break;
				}
			}
		}

		final short[] dstSY = this.solidY;
		final int[] dstSCL = this.solidColorLight;
		final byte[] dstSMat = this.solidMat;
		short[] dstWY = null;
		int[] dstWCL = null;
		if (anyWater) {
			ensureWaterArrays();
			dstWY = this.waterY;
			dstWCL = this.waterColorLight;
		} else {
			clearWaterArrays();
		}

		final int step = 16 / gridN;
		final int clampedSky = skyLight & 0xF;
		for (int gz = 0; gz < gridN; gz++) {
			final int srcRow = gz * gridN;
			final int zStart = gz * step;
			final int zEnd = zStart + step;
			for (int gx = 0; gx < gridN; gx++) {
				final int sIdx = srcRow + gx;
				final short sy = srcSolidY[sIdx];
				final int scl = sy != EMPTY_Y ? packColorLight(srcSolidRgb[sIdx] & 0xFFFFFF, 0, clampedSky) : 0;
				final byte smat = (sy != EMPTY_Y && hasMat) ? srcSolidMat[sIdx] : WebLodMaterials.MAT_NONE;
				final short wy = anyWater ? srcWaterY[sIdx] : EMPTY_Y;
				final int wcl = (anyWater && wy != EMPTY_Y)
					? packColorLight(srcWaterRgb[sIdx] & 0xFFFFFF, 0, clampedSky)
					: 0;

				final int xStart = gx * step;
				final int xEnd = xStart + step;
				for (int lz = zStart; lz < zEnd; lz++) {
					final int dstRow = lz << 4;
					for (int lx = xStart; lx < xEnd; lx++) {
						final int dIdx = dstRow | lx;
						dstSY[dIdx] = sy;
						dstSCL[dIdx] = scl;
						dstSMat[dIdx] = smat;
						if (anyWater) {
							dstWY[dIdx] = wy;
							dstWCL[dIdx] = wcl;
						}
					}
				}
			}
		}

		recomputeBounds();
		this.isProcedural = true;
		this.proceduralGridN = (byte) gridN;
		this.dirtyForStorage = false;
		this.capturedAtFrame = 0;
		this.needsLightRecapture = false;
		this.lightRecaptured = false;
		return this.hasAnyData;
	}

	/**
	 * Populates this chunk's 16x16 base grid by bilinearly interpolating a 5x5 grid of chunk-corner
	 * heights ({@code lx, lz in {0, 4, 8, 12, 16}}, row-major {@code cz * 5 + cx}) paired with 4x4
	 * cell biome colors, materials, and optional water levels.
	 *
	 * <p>Uses exact symmetric cell-center weights ({@code wx1 = 2*dx + 1}, {@code wx0 = 8 - wx1},
	 * divisor 64) so neighboring chunks sharing boundary corners ({@code lx=16 == next lx=0})
	 * produce continuous 1-block stepped slopes across every chunk seam with zero 4x4 blocky
	 * towers, crisp 1-block diagonal shorelines, and bare stone on steep dry cliffs.
	 */
	static short sanitizeProceduralCellWaterY(
		final short rawWY,
		final int minC,
		final int maxC,
		final int validCount,
		final short minChunkWaterY
	) {
		if (rawWY == EMPTY_Y) {
			return EMPTY_Y;
		}
		if (validCount > 0 && rawWY <= minC) {
			return EMPTY_Y;
		}
		// Guard against cliff-surface height mismatches (e.g. steep Amplified cliff > 16 blocks tall
		// where a single cell's water height jumps far above chunk sea level or matches the cliff top).
		if (validCount >= 2 && (maxC - minC) >= 16) {
			if (minChunkWaterY != EMPTY_Y && rawWY > minChunkWaterY + 8) {
				return minC < minChunkWaterY ? minChunkWaterY : EMPTY_Y;
			}
			if (minC <= 62 && rawWY > 64 && rawWY >= maxC - 6) {
				return minC < 62 ? (short) 62 : EMPTY_Y;
			}
		}
		return rawWY;
	}

	private static short findMinChunkWaterY(final @Nullable short[] arr, final int len) {
		if (arr == null || arr.length < len) {
			return EMPTY_Y;
		}
		short best = Short.MAX_VALUE;
		for (int i = 0; i < len; i++) {
			short w = arr[i];
			if (w != EMPTY_Y && w < best) {
				best = w;
			}
		}
		return best == Short.MAX_VALUE ? EMPTY_Y : best;
	}

	private static int blendRgb256(final int baseRgb, final int topRgb, final int topWeight256) {
		final int w = Math.max(0, Math.min(256, topWeight256));
		final int inv = 256 - w;
		final int r = ((((baseRgb >> 16) & 0xFF) * inv) + (((topRgb >> 16) & 0xFF) * w)) >> 8;
		final int g = ((((baseRgb >> 8) & 0xFF) * inv) + (((topRgb >> 8) & 0xFF) * w)) >> 8;
		final int b = (((baseRgb & 0xFF) * inv) + ((topRgb & 0xFF) * w)) >> 8;
		return (r << 16) | (g << 8) | b;
	}

	private static int hashTreeCell(final int cellX, final int cellZ) {
		int h = cellX * 374761393 + cellZ * 668265263;
		h = (h ^ (h >>> 13)) * 1274126177;
		return h ^ (h >>> 16);
	}

	private static byte forestGroundMat(final byte leafMat) {
		if (leafMat == WebLodMaterials.MAT_SNOWY_LEAVES) {
			return WebLodMaterials.MAT_SNOW;
		}
		if (leafMat == WebLodMaterials.MAT_MANGROVE_LEAVES) {
			return WebLodMaterials.MAT_MUD;
		}
		return WebLodMaterials.MAT_GRASS;
	}

	private static int forestGroundRgb(final byte leafMat) {
		switch (leafMat) {
			case WebLodMaterials.MAT_SNOWY_LEAVES:
				return 0xEEF4F5;
			case WebLodMaterials.MAT_MANGROVE_LEAVES:
				return 0x3C383C;
			case WebLodMaterials.MAT_SPRUCE_LEAVES:
				return 0x6B9468;
			case WebLodMaterials.MAT_DARK_OAK_LEAVES:
				return 0x466B2C;
			case WebLodMaterials.MAT_JUNGLE_LEAVES:
				return 0x4CAD34;
			case WebLodMaterials.MAT_BIRCH_LEAVES:
				return 0x75A058;
			case WebLodMaterials.MAT_CHERRY_LEAVES:
				return 0x71A05E;
			case WebLodMaterials.MAT_PALE_OAK_LEAVES:
				return 0x646E64;
			default:
				return 0x68A54D;
		}
	}

	private static int forestDensityThreshold16(final byte leafMat) {
		if (leafMat == WebLodMaterials.MAT_DARK_OAK_LEAVES || leafMat == WebLodMaterials.MAT_JUNGLE_LEAVES) {
			return 12;
		}
		if (leafMat == WebLodMaterials.MAT_SNOWY_LEAVES
			|| leafMat == WebLodMaterials.MAT_SPRUCE_LEAVES
			|| leafMat == WebLodMaterials.MAT_MANGROVE_LEAVES) {
			return 10;
		}
		if (leafMat == WebLodMaterials.MAT_CHERRY_LEAVES) {
			return 7;
		}
		return 9;
	}

	/**
	 * Deterministically stamps a miniature 3D tree strictly inside one 4x4 cell ({@code gx, gz in 0..3})
	 * at Mip 0 using the overhang layer ({@code solidBottomY} + {@code subSolidY}) so tree crowns float
	 * cleanly over real snow/grass ground with matching wood trunks and zero chunk-seam clipping.
	 */
	private void stampProceduralTree4x4Mip0(
		final int gx,
		final int gz,
		final byte leafMat,
		final int leafRgb,
		final byte groundMat,
		final int groundRgb,
		final int clampedSky,
		final boolean anyWater
	) {
		final int h = hashTreeCell((this.chunkX << 2) + gx, (this.chunkZ << 2) + gz);
		if ((h & 15) >= forestDensityThreshold16(leafMat)) {
			return;
		}
		final int xBase = gx << 2;
		final int zBase = gz << 2;
		final int tx = 1 + ((h >>> 4) & 1);
		final int tz = 1 + ((h >>> 5) & 1);
		final int cIdx = ((zBase + tz) << 4) | (xBase + tx);
		final short[] dstSY = this.solidY;
		final short[] dstWY = this.waterY;
		final short baseY = dstSY[cIdx];
		if (baseY == EMPTY_Y || (anyWater && dstWY != null && dstWY[cIdx] != EMPTY_Y)) {
			return;
		}

		final int[] dstSCL = this.solidColorLight;
		final byte[] dstSMat = this.solidMat;
		final int leafCL = packColorLight(leafRgb, 0, clampedSky);
		final int shadedGroundCL = packColorLight(groundRgb, 0, Math.max(4, clampedSky - 5));
		final boolean conifer = (leafMat == WebLodMaterials.MAT_SNOWY_LEAVES
			|| leafMat == WebLodMaterials.MAT_SPRUCE_LEAVES);

		final int tipH;
		final int cardH;
		final int diagH;
		final int crownBotOff;
		if (conifer) {
			tipH = 6 + ((h >>> 6) & 3);
			cardH = tipH - 2;
			diagH = 3 + ((h >>> 8) & 1);
			crownBotOff = 2;
		} else {
			int baseTall = leafMat == WebLodMaterials.MAT_JUNGLE_LEAVES ? 7
				: (leafMat == WebLodMaterials.MAT_DARK_OAK_LEAVES ? 6 : 5);
			tipH = baseTall + ((h >>> 6) & 1) * 2;
			cardH = tipH - 1;
			diagH = Math.max(4, tipH - 2);
			crownBotOff = Math.max(3, tipH - 3);
		}

		ensureOverhangArrays();
		final short[] dstBot = this.solidBottomY;
		final short[] dstSubY = this.subSolidY;
		final int[] dstSubCL = this.subSolidCL;
		final byte[] dstSubMat = this.subSolidMat;

		// Center trunk + spire top (solid down to ground -> mesher renders matching wood bark trunk!)
		dstSY[cIdx] = (short) (baseY + tipH);
		dstSCL[cIdx] = leafCL;
		dstSMat[cIdx] = leafMat;
		dstBot[cIdx] = EMPTY_Y;
		dstSubY[cIdx] = EMPTY_Y;

		final short crownBot = (short) (baseY + crownBotOff);
		for (int dz = -1; dz <= 1; dz++) {
			final int lz = zBase + tz + dz;
			final int row = lz << 4;
			for (int dx = -1; dx <= 1; dx++) {
				if (dx == 0 && dz == 0) {
					continue;
				}
				final int nIdx = row | (xBase + tx + dx);
				final short gY = dstSY[nIdx];
				if (gY == EMPTY_Y || (anyWater && dstWY != null && dstWY[nIdx] != EMPTY_Y)) {
					continue;
				}
				final boolean cardinal = (dx == 0 || dz == 0);
				final short topY = (short) (baseY + (cardinal ? cardH : diagH));
				if (topY <= gY + 1) {
					continue;
				}
				dstSY[nIdx] = topY;
				dstSCL[nIdx] = leafCL;
				dstSMat[nIdx] = leafMat;
				if (crownBot >= gY + 2 && topY >= crownBot) {
					dstBot[nIdx] = crownBot;
					dstSubY[nIdx] = gY;
					dstSubCL[nIdx] = shadedGroundCL;
					dstSubMat[nIdx] = groundMat;
				}
			}
		}
	}

	/**
	 * Deterministically stamps compact 2x2 tree crowns inside one 4x4 cell ({@code gx, gz in 0..3})
	 * on Mip 1 (8x8 grid) using the exact same cell hash as Mip 0 and ZERO overhang array allocations.
	 */
	private void stampProceduralTree4x4Mip1(
		final int gx,
		final int gz,
		final byte leafMat,
		final int leafRgb,
		final int clampedSky,
		final boolean anyWater
	) {
		final int h = hashTreeCell((this.chunkX << 2) + gx, (this.chunkZ << 2) + gz);
		if ((h & 15) >= forestDensityThreshold16(leafMat)) {
			return;
		}
		final short[] dstSY = this.mip1SolidY;
		final int[] dstSCL = this.mip1SolidCL;
		final byte[] dstSMat = this.mip1SolidMat;
		final short[] dstWY = this.mip1WaterY;
		if (dstSY == null || dstSCL == null) {
			return;
		}
		final int mxBase = gx << 1;
		final int mzBase = gz << 1;
		final int pick = (h >>> 4) & 3;
		final int sx = pick & 1;
		final int sz = (pick >>> 1) & 1;
		final int dIdx = ((mzBase + sz) << 3) | (mxBase + sx);
		final short gY = dstSY[dIdx];
		if (gY == EMPTY_Y || (anyWater && dstWY != null && dstWY[dIdx] != EMPTY_Y)) {
			return;
		}
		final boolean tall = (leafMat == WebLodMaterials.MAT_SNOWY_LEAVES
			|| leafMat == WebLodMaterials.MAT_SPRUCE_LEAVES
			|| leafMat == WebLodMaterials.MAT_JUNGLE_LEAVES
			|| leafMat == WebLodMaterials.MAT_DARK_OAK_LEAVES);
		final int addH = (tall ? 4 : 3) + ((h >>> 6) & 3);
		final int leafCL = packColorLight(leafRgb, 0, clampedSky);
		dstSY[dIdx] = (short) (gY + addH);
		dstSCL[dIdx] = leafCL;
		if (dstSMat != null) {
			dstSMat[dIdx] = leafMat;
		}
		// Dense forests add a lower secondary crown shoulder on an adjacent 2x2 sub-cell
		if (tall && ((h >>> 8) & 1) == 0) {
			final int sx2 = sx ^ 1;
			final int dIdx2 = ((mzBase + sz) << 3) | (mxBase + sx2);
			final short gY2 = dstSY[dIdx2];
			if (gY2 != EMPTY_Y && (!anyWater || dstWY == null || dstWY[dIdx2] == EMPTY_Y)) {
				dstSY[dIdx2] = (short) (gY2 + 2 + ((h >>> 9) & 1));
				dstSCL[dIdx2] = leafCL;
				if (dstSMat != null) {
					dstSMat[dIdx2] = leafMat;
				}
			}
		}
	}

	boolean fillFromBilinear5x5(
		final short[] cornerY25,
		final int[] cellRgb16,
		final @Nullable byte[] cellMat16,
		final @Nullable short[] cellWaterY16,
		final @Nullable int[] cellWaterRgb16,
		final int skyLight
	) {
		if (cornerY25 == null || cornerY25.length < 25 || cellRgb16 == null || cellRgb16.length < 16) {
			return false;
		}
		final boolean hasMat = cellMat16 != null && cellMat16.length >= 16;
		final short minChunkWaterY = (cellWaterY16 != null && cellWaterRgb16 != null
			&& cellWaterY16.length >= 16 && cellWaterRgb16.length >= 16)
			? findMinChunkWaterY(cellWaterY16, 16)
			: EMPTY_Y;
		final boolean anyWater = minChunkWaterY != EMPTY_Y;

		ensureBaseArrays();
		clearOverhangArrays();
		final short[] dstSY = this.solidY;
		final int[] dstSCL = this.solidColorLight;
		final byte[] dstSMat = this.solidMat;
		short[] dstWY = null;
		int[] dstWCL = null;
		if (anyWater) {
			ensureWaterArrays();
			dstWY = this.waterY;
			dstWCL = this.waterColorLight;
		} else {
			clearWaterArrays();
		}

		final int clampedSky = skyLight & 0xF;
		for (int gz = 0; gz < 4; gz++) {
			final int cRow0 = gz * 5;
			final int cRow1 = cRow0 + 5;
			final int sRow = gz << 2;
			final int zBase = gz << 2;
			for (int gx = 0; gx < 4; gx++) {
				final int sIdx = sRow + gx;
				final int xBase = gx << 2;

				final short h00 = cornerY25[cRow0 + gx];
				final short h10 = cornerY25[cRow0 + gx + 1];
				final short h01 = cornerY25[cRow1 + gx];
				final short h11 = cornerY25[cRow1 + gx + 1];

				final boolean allValid = (h00 != EMPTY_Y) && (h10 != EMPTY_Y) && (h01 != EMPTY_Y) && (h11 != EMPTY_Y);
				int validCount = 0;
				int minC = Integer.MAX_VALUE;
				int maxC = Integer.MIN_VALUE;
				if (h00 != EMPTY_Y) { validCount++; if (h00 < minC) minC = h00; if (h00 > maxC) maxC = h00; }
				if (h10 != EMPTY_Y) { validCount++; if (h10 < minC) minC = h10; if (h10 > maxC) maxC = h10; }
				if (h01 != EMPTY_Y) { validCount++; if (h01 < minC) minC = h01; if (h01 > maxC) maxC = h01; }
				if (h11 != EMPTY_Y) { validCount++; if (h11 < minC) minC = h11; if (h11 > maxC) maxC = h11; }

				final int cellSpan = validCount >= 2 ? (maxC - minC) : 0;
				final int baseRgb = cellRgb16[sIdx] & 0xFFFFFF;
				final byte baseMat = hasMat ? cellMat16[sIdx] : WebLodMaterials.MAT_NONE;
				final boolean isForestCell = WebLodMaterials.isLeafMaterial(baseMat);
				final boolean steepDryStone = (cellSpan >= 6)
					&& (baseMat != WebLodMaterials.MAT_NONE)
					&& (WebLodMaterials.usesStoneOnSteepCliff(baseMat)
						|| (isForestCell && baseMat != WebLodMaterials.MAT_SNOWY_LEAVES));

				final short cellWY = anyWater
					? sanitizeProceduralCellWaterY(cellWaterY16[sIdx], minC, maxC, validCount, minChunkWaterY)
					: EMPTY_Y;
				final int cellWCL = (anyWater && cellWY != EMPTY_Y)
					? packColorLight(cellWaterRgb16[sIdx] & 0xFFFFFF, 0, clampedSky)
					: 0;

				// Localized shoreline continuity: if a dry cell shares a submerged corner with an
				// immediately adjacent water cell in the same chunk, inherit that neighbor's water level
				// ONLY for columns whose interpolated ground dips below that sea level.
				short edgeWaterY = EMPTY_Y;
				int edgeWaterCL = 0;
				if (anyWater && cellWY == EMPTY_Y && validCount > 0) {
					if (gx > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY16[sIdx - 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h01 != EMPTY_Y && h01 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb16[sIdx - 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gx < 3) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY16[sIdx + 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h10 != EMPTY_Y && h10 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb16[sIdx + 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY16[sIdx - 4], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h10 != EMPTY_Y && h10 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb16[sIdx - 4] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz < 3) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY16[sIdx + 4], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h01 != EMPTY_Y && h01 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb16[sIdx + 4] & 0xFFFFFF, 0, clampedSky);
						}
					}
				}

				final int dryRgb = steepDryStone ? 0x7F8286 : (isForestCell ? forestGroundRgb(baseMat) : baseRgb);
				final byte dryMat = steepDryStone ? WebLodMaterials.MAT_STONE : (isForestCell ? forestGroundMat(baseMat) : baseMat);
				final int dryCL = packColorLight(dryRgb, 0, clampedSky);
				final int wetCL = packColorLight(baseRgb, 0, clampedSky);

				for (int dz = 0; dz < 4; dz++) {
					final int wz1 = (dz << 1) + 1;
					final int wz0 = 8 - wz1;
					final int dstRow = (zBase + dz) << 4;
					for (int dx = 0; dx < 4; dx++) {
						final int wx1 = (dx << 1) + 1;
						final int wx0 = 8 - wx1;
						final int dIdx = dstRow | (xBase + dx);

						final short interpY;
						if (allValid) {
							final int sum = h00 * (wx0 * wz0)
								+ h10 * (wx1 * wz0)
								+ h01 * (wx0 * wz1)
								+ h11 * (wx1 * wz1);
							interpY = (short) ((sum + 32) >> 6);
						} else if (validCount == 0) {
							interpY = EMPTY_Y;
						} else {
							int validW = 0;
							int wSum = 0;
							if (h00 != EMPTY_Y) { int w = wx0 * wz0; validW += w; wSum += h00 * w; }
							if (h10 != EMPTY_Y) { int w = wx1 * wz0; validW += w; wSum += h10 * w; }
							if (h01 != EMPTY_Y) { int w = wx0 * wz1; validW += w; wSum += h01 * w; }
							if (h11 != EMPTY_Y) { int w = wx1 * wz1; validW += w; wSum += h11 * w; }
							if (validW >= 32) {
								final int half = validW >> 1;
								final int rounded = wSum >= 0 ? ((wSum + half) / validW) : -((-wSum + half) / validW);
								interpY = (short) rounded;
							} else {
								interpY = EMPTY_Y;
							}
						}

						short colWY = EMPTY_Y;
						int colWCL = 0;
						if (anyWater) {
							if (cellWY != EMPTY_Y) {
								if (interpY == EMPTY_Y || interpY < cellWY) {
									colWY = cellWY;
									colWCL = cellWCL;
								}
							} else if (edgeWaterY != EMPTY_Y && interpY != EMPTY_Y && interpY < edgeWaterY) {
								colWY = edgeWaterY;
								colWCL = edgeWaterCL;
							}
							dstWY[dIdx] = colWY;
							dstWCL[dIdx] = colWCL;
						}

						dstSY[dIdx] = interpY;
						if (interpY == EMPTY_Y) {
							dstSCL[dIdx] = 0;
							dstSMat[dIdx] = WebLodMaterials.MAT_NONE;
						} else if (colWY != EMPTY_Y) {
							dstSCL[dIdx] = wetCL;
							dstSMat[dIdx] = baseMat;
						} else {
							dstSCL[dIdx] = dryCL;
							dstSMat[dIdx] = dryMat;
						}
					}
				}
				if (isForestCell && !steepDryStone && cellSpan <= 4) {
					stampProceduralTree4x4Mip0(gx, gz, baseMat, baseRgb, dryMat, dryRgb, clampedSky, anyWater);
				}
			}
		}

		recomputeBounds();
		this.isProcedural = true;
		this.proceduralGridN = 5;
		this.dirtyForStorage = false;
		this.capturedAtFrame = 0;
		this.needsLightRecapture = false;
		this.lightRecaptured = false;
		return this.hasAnyData;
	}

	/**
	 * Populates this chunk's 16x16 base grid by bilinearly interpolating a 3x3 grid of shared
	 * chunk-corner/edge heights ({@code lx, lz in {0, 8, 16}}, row-major {@code cz * 3 + cx})
	 * paired with 2x2 cell biome colors, materials, and optional water levels.
	 *
	 * <p>Eliminates flat 8x8 monolith towers across mid-distance rings ({@code r = detailRing+1..64})
	 * while matching adjacent {@code 5x5} bilinear chunks bit-exact at shared corners {@code {0, 8, 16}}.
	 * Tagged with {@code proceduralGridN = 3} so {@code 1 < 2 < 3 < 4 < 5 < real} precedence holds.
	 */
	boolean fillFromBilinear3x3(
		final short[] cornerY9,
		final int[] cellRgb4,
		final @Nullable byte[] cellMat4,
		final @Nullable short[] cellWaterY4,
		final @Nullable int[] cellWaterRgb4,
		final int skyLight
	) {
		if (cornerY9 == null || cornerY9.length < 9 || cellRgb4 == null || cellRgb4.length < 4) {
			return false;
		}
		final boolean hasMat = cellMat4 != null && cellMat4.length >= 4;
		final short minChunkWaterY = (cellWaterY4 != null && cellWaterRgb4 != null
			&& cellWaterY4.length >= 4 && cellWaterRgb4.length >= 4)
			? findMinChunkWaterY(cellWaterY4, 4)
			: EMPTY_Y;
		final boolean anyWater = minChunkWaterY != EMPTY_Y;

		ensureBaseArrays();
		clearOverhangArrays();
		final short[] dstSY = this.solidY;
		final int[] dstSCL = this.solidColorLight;
		final byte[] dstSMat = this.solidMat;
		short[] dstWY = null;
		int[] dstWCL = null;
		if (anyWater) {
			ensureWaterArrays();
			dstWY = this.waterY;
			dstWCL = this.waterColorLight;
		} else {
			clearWaterArrays();
		}

		final int clampedSky = skyLight & 0xF;
		for (int gz = 0; gz < 2; gz++) {
			final int cRow0 = gz * 3;
			final int cRow1 = cRow0 + 3;
			final int sRow = gz << 1;
			final int zBase = gz << 3;
			for (int gx = 0; gx < 2; gx++) {
				final int sIdx = sRow + gx;
				final int xBase = gx << 3;

				final short h00 = cornerY9[cRow0 + gx];
				final short h10 = cornerY9[cRow0 + gx + 1];
				final short h01 = cornerY9[cRow1 + gx];
				final short h11 = cornerY9[cRow1 + gx + 1];

				final boolean allValid = (h00 != EMPTY_Y) && (h10 != EMPTY_Y) && (h01 != EMPTY_Y) && (h11 != EMPTY_Y);
				int validCount = 0;
				int minC = Integer.MAX_VALUE;
				int maxC = Integer.MIN_VALUE;
				if (h00 != EMPTY_Y) { validCount++; if (h00 < minC) minC = h00; if (h00 > maxC) maxC = h00; }
				if (h10 != EMPTY_Y) { validCount++; if (h10 < minC) minC = h10; if (h10 > maxC) maxC = h10; }
				if (h01 != EMPTY_Y) { validCount++; if (h01 < minC) minC = h01; if (h01 > maxC) maxC = h01; }
				if (h11 != EMPTY_Y) { validCount++; if (h11 < minC) minC = h11; if (h11 > maxC) maxC = h11; }

				final int cellSpan = validCount >= 2 ? (maxC - minC) : 0;
				final int baseRgb = cellRgb4[sIdx] & 0xFFFFFF;
				final byte baseMat = hasMat ? cellMat4[sIdx] : WebLodMaterials.MAT_NONE;
				final boolean isForestCell = WebLodMaterials.isLeafMaterial(baseMat);
				// Scaled for 8x8 cell width (slope >= ~1.38 blocks/block) so rolling hills stay green
				final boolean steepDryStone = (cellSpan >= 11)
					&& (baseMat != WebLodMaterials.MAT_NONE)
					&& (WebLodMaterials.usesStoneOnSteepCliff(baseMat)
						|| (isForestCell && baseMat != WebLodMaterials.MAT_SNOWY_LEAVES));

				final short cellWY = anyWater
					? sanitizeProceduralCellWaterY(cellWaterY4[sIdx], minC, maxC, validCount, minChunkWaterY)
					: EMPTY_Y;
				final int cellWCL = (anyWater && cellWY != EMPTY_Y)
					? packColorLight(cellWaterRgb4[sIdx] & 0xFFFFFF, 0, clampedSky)
					: 0;

				short edgeWaterY = EMPTY_Y;
				int edgeWaterCL = 0;
				if (anyWater && cellWY == EMPTY_Y && validCount > 0) {
					if (gx > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx - 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h01 != EMPTY_Y && h01 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx - 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gx < 1) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx + 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h10 != EMPTY_Y && h10 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx + 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx - 2], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h10 != EMPTY_Y && h10 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx - 2] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz < 1) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx + 2], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h01 != EMPTY_Y && h01 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx + 2] & 0xFFFFFF, 0, clampedSky);
						}
					}
				}

				final int dryRgb = steepDryStone ? 0x7F8286 : (isForestCell ? forestGroundRgb(baseMat) : baseRgb);
				final byte dryMat = steepDryStone ? WebLodMaterials.MAT_STONE : (isForestCell ? forestGroundMat(baseMat) : baseMat);
				final int dryCL = packColorLight(dryRgb, 0, clampedSky);
				final int wetCL = packColorLight(baseRgb, 0, clampedSky);

				for (int dz = 0; dz < 8; dz++) {
					final int wz1 = (dz << 1) + 1;
					final int wz0 = 16 - wz1;
					final int dstRow = (zBase + dz) << 4;
					for (int dx = 0; dx < 8; dx++) {
						final int wx1 = (dx << 1) + 1;
						final int wx0 = 16 - wx1;
						final int dIdx = dstRow | (xBase + dx);

						final short interpY;
						if (allValid) {
							final int sum = h00 * (wx0 * wz0)
								+ h10 * (wx1 * wz0)
								+ h01 * (wx0 * wz1)
								+ h11 * (wx1 * wz1);
							interpY = (short) ((sum + 128) >> 8);
						} else if (validCount == 0) {
							interpY = EMPTY_Y;
						} else {
							int validW = 0;
							int wSum = 0;
							if (h00 != EMPTY_Y) { int w = wx0 * wz0; validW += w; wSum += h00 * w; }
							if (h10 != EMPTY_Y) { int w = wx1 * wz0; validW += w; wSum += h10 * w; }
							if (h01 != EMPTY_Y) { int w = wx0 * wz1; validW += w; wSum += h01 * w; }
							if (h11 != EMPTY_Y) { int w = wx1 * wz1; validW += w; wSum += h11 * w; }
							if (validW >= 128) {
								final int half = validW >> 1;
								final int rounded = wSum >= 0 ? ((wSum + half) / validW) : -((-wSum + half) / validW);
								interpY = (short) rounded;
							} else {
								interpY = EMPTY_Y;
							}
						}

						short colWY = EMPTY_Y;
						int colWCL = 0;
						if (anyWater) {
							if (cellWY != EMPTY_Y) {
								if (interpY == EMPTY_Y || interpY < cellWY) {
									colWY = cellWY;
									colWCL = cellWCL;
								}
							} else if (edgeWaterY != EMPTY_Y && interpY != EMPTY_Y && interpY < edgeWaterY) {
								colWY = edgeWaterY;
								colWCL = edgeWaterCL;
							}
							dstWY[dIdx] = colWY;
							dstWCL[dIdx] = colWCL;
						}

						dstSY[dIdx] = interpY;
						if (interpY == EMPTY_Y) {
							dstSCL[dIdx] = 0;
							dstSMat[dIdx] = WebLodMaterials.MAT_NONE;
						} else if (colWY != EMPTY_Y) {
							dstSCL[dIdx] = wetCL;
							dstSMat[dIdx] = baseMat;
						} else {
							dstSCL[dIdx] = dryCL;
							dstSMat[dIdx] = dryMat;
						}
					}
				}
				if (isForestCell && !steepDryStone && cellSpan <= 8) {
					final int cgx0 = gx << 1;
					final int cgz0 = gz << 1;
					stampProceduralTree4x4Mip0(cgx0, cgz0, baseMat, baseRgb, dryMat, dryRgb, clampedSky, anyWater);
					stampProceduralTree4x4Mip0(cgx0 + 1, cgz0, baseMat, baseRgb, dryMat, dryRgb, clampedSky, anyWater);
					stampProceduralTree4x4Mip0(cgx0, cgz0 + 1, baseMat, baseRgb, dryMat, dryRgb, clampedSky, anyWater);
					stampProceduralTree4x4Mip0(cgx0 + 1, cgz0 + 1, baseMat, baseRgb, dryMat, dryRgb, clampedSky, anyWater);
				}
			}
		}

		recomputeBounds();
		this.isProcedural = true;
		this.proceduralGridN = 3;
		this.dirtyForStorage = false;
		this.capturedAtFrame = 0;
		this.needsLightRecapture = false;
		this.lightRecaptured = false;
		return this.hasAnyData;
	}

	/**
	 * Ultra-compact Mip-2-only variant of {@link #fillFromBilinear3x3} for far mid-ring chunks
	 * ({@code r >= 34} desktop / {@code r >= 26} low-end) rendered strictly at Mip 2 ({@code 4x4})
	 * or Mip 3 ({@code 8x8}). Evaluates the 16 Mip 2 cell centers directly from {@code cornerY9}
	 * with ZERO 256-entry base or 64-entry Mip 1 array allocations (~18x less WasmGC heap and
	 * ~16x faster ingestion on 4 GB Chromebooks).
	 */
	boolean fillFromBilinear3x3CompactMip2(
		final short[] cornerY9,
		final int[] cellRgb4,
		final @Nullable byte[] cellMat4,
		final @Nullable short[] cellWaterY4,
		final @Nullable int[] cellWaterRgb4,
		final int skyLight
	) {
		if (cornerY9 == null || cornerY9.length < 9 || cellRgb4 == null || cellRgb4.length < 4) {
			return false;
		}
		final boolean hasMat = cellMat4 != null && cellMat4.length >= 4;
		final short minChunkWaterY = (cellWaterY4 != null && cellWaterRgb4 != null
			&& cellWaterY4.length >= 4 && cellWaterRgb4.length >= 4)
			? findMinChunkWaterY(cellWaterY4, 4)
			: EMPTY_Y;
		final boolean anyWater = minChunkWaterY != EMPTY_Y;

		// Drop 256-entry base & 64-entry Mip 1 arrays completely (~180 B/chunk instead of ~4.3 KB)
		this.solidY = null;
		this.solidColorLight = null;
		this.solidMat = null;
		this.waterY = null;
		this.waterColorLight = null;
		this.mip1SolidY = null;
		this.mip1SolidCL = null;
		this.mip1SolidMat = null;
		this.mip1WaterY = null;
		this.mip1WaterCL = null;
		this.mip3SolidY = null;
		this.mip3SolidCL = null;
		this.mip3WaterY = null;
		this.mip3WaterCL = null;

		if (this.mip2SolidY == null) {
			this.mip2SolidY = new short[16];
			this.mip2SolidCL = new int[16];
		}
		short[] dstWY = null;
		int[] dstWCL = null;
		if (anyWater) {
			if (this.mip2WaterY == null) {
				this.mip2WaterY = new short[16];
				this.mip2WaterCL = new int[16];
			}
			dstWY = this.mip2WaterY;
			dstWCL = this.mip2WaterCL;
		} else {
			this.mip2WaterY = null;
			this.mip2WaterCL = null;
		}

		final short[] dstSY = this.mip2SolidY;
		final int[] dstSCL = this.mip2SolidCL;
		final int clampedSky = skyLight & 0xF;

		for (int gz = 0; gz < 2; gz++) {
			final int cRow0 = gz * 3;
			final int cRow1 = cRow0 + 3;
			final int sRow = gz << 1;
			final int mzBase = gz << 1;
			for (int gx = 0; gx < 2; gx++) {
				final int sIdx = sRow + gx;
				final int mxBase = gx << 1;

				final short h00 = cornerY9[cRow0 + gx];
				final short h10 = cornerY9[cRow0 + gx + 1];
				final short h01 = cornerY9[cRow1 + gx];
				final short h11 = cornerY9[cRow1 + gx + 1];

				final boolean allValid = (h00 != EMPTY_Y) && (h10 != EMPTY_Y) && (h01 != EMPTY_Y) && (h11 != EMPTY_Y);
				int validCount = 0;
				int minC = Integer.MAX_VALUE;
				int maxC = Integer.MIN_VALUE;
				if (h00 != EMPTY_Y) { validCount++; if (h00 < minC) minC = h00; if (h00 > maxC) maxC = h00; }
				if (h10 != EMPTY_Y) { validCount++; if (h10 < minC) minC = h10; if (h10 > maxC) maxC = h10; }
				if (h01 != EMPTY_Y) { validCount++; if (h01 < minC) minC = h01; if (h01 > maxC) maxC = h01; }
				if (h11 != EMPTY_Y) { validCount++; if (h11 < minC) minC = h11; if (h11 > maxC) maxC = h11; }

				final int cellSpan = validCount >= 2 ? (maxC - minC) : 0;
				final int baseRgb = cellRgb4[sIdx] & 0xFFFFFF;
				final byte baseMat = hasMat ? cellMat4[sIdx] : WebLodMaterials.MAT_NONE;
				final boolean isForestCell = WebLodMaterials.isLeafMaterial(baseMat);
				final boolean steepDryStone = (cellSpan >= 11)
					&& (baseMat != WebLodMaterials.MAT_NONE)
					&& (WebLodMaterials.usesStoneOnSteepCliff(baseMat)
						|| (isForestCell && baseMat != WebLodMaterials.MAT_SNOWY_LEAVES));

				final short cellWY = anyWater
					? sanitizeProceduralCellWaterY(cellWaterY4[sIdx], minC, maxC, validCount, minChunkWaterY)
					: EMPTY_Y;
				final int cellWCL = (anyWater && cellWY != EMPTY_Y)
					? packColorLight(cellWaterRgb4[sIdx] & 0xFFFFFF, 0, clampedSky)
					: 0;

				short edgeWaterY = EMPTY_Y;
				int edgeWaterCL = 0;
				if (anyWater && cellWY == EMPTY_Y && validCount > 0) {
					if (gx > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx - 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h01 != EMPTY_Y && h01 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx - 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gx < 1) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx + 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h10 != EMPTY_Y && h10 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx + 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx - 2], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h10 != EMPTY_Y && h10 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx - 2] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz < 1) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx + 2], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h01 != EMPTY_Y && h01 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx + 2] & 0xFFFFFF, 0, clampedSky);
						}
					}
				}

				final int dryRgb = steepDryStone ? 0x7F8286 : (isForestCell ? forestGroundRgb(baseMat) : baseRgb);
				final int dryCL = packColorLight(dryRgb, 0, clampedSky);
				final int leafCL = packColorLight(baseRgb, 0, clampedSky);
				final int wetCL = packColorLight(baseRgb, 0, clampedSky);
				final int forestDens = isForestCell ? forestDensityThreshold16(baseMat) : 0;
				final int forestBump = (baseMat == WebLodMaterials.MAT_SNOWY_LEAVES
					|| baseMat == WebLodMaterials.MAT_SPRUCE_LEAVES
					|| baseMat == WebLodMaterials.MAT_JUNGLE_LEAVES
					|| baseMat == WebLodMaterials.MAT_DARK_OAK_LEAVES) ? 3 : 2;

				// Evaluate the 2x2 Mip 2 sub-cells inside this 8x8 quadrant (centers at 1/4 and 3/4, divisor 16)
				for (int sz = 0; sz < 2; sz++) {
					final int wz1 = sz == 0 ? 1 : 3;
					final int wz0 = 4 - wz1;
					final int mz = mzBase + sz;
					final int dstRow = mz << 2;
					for (int sx = 0; sx < 2; sx++) {
						final int wx1 = sx == 0 ? 1 : 3;
						final int wx0 = 4 - wx1;
						final int mx = mxBase + sx;
						final int dIdx = dstRow | mx;

						final short interpY;
						if (allValid) {
							final int sum = h00 * (wx0 * wz0)
								+ h10 * (wx1 * wz0)
								+ h01 * (wx0 * wz1)
								+ h11 * (wx1 * wz1);
							interpY = (short) ((sum + 8) >> 4);
						} else if (validCount == 0) {
							interpY = EMPTY_Y;
						} else {
							int validW = 0;
							int wSum = 0;
							if (h00 != EMPTY_Y) { int w = wx0 * wz0; validW += w; wSum += h00 * w; }
							if (h10 != EMPTY_Y) { int w = wx1 * wz0; validW += w; wSum += h10 * w; }
							if (h01 != EMPTY_Y) { int w = wx0 * wz1; validW += w; wSum += h01 * w; }
							if (h11 != EMPTY_Y) { int w = wx1 * wz1; validW += w; wSum += h11 * w; }
							if (validW >= 8) {
								final int half = validW >> 1;
								final int rounded = wSum >= 0 ? ((wSum + half) / validW) : -((-wSum + half) / validW);
								interpY = (short) rounded;
							} else {
								interpY = EMPTY_Y;
							}
						}

						short colWY = EMPTY_Y;
						int colWCL = 0;
						if (anyWater) {
							if (cellWY != EMPTY_Y) {
								if (interpY == EMPTY_Y || interpY < cellWY) {
									colWY = cellWY;
									colWCL = cellWCL;
								}
							} else if (edgeWaterY != EMPTY_Y && interpY != EMPTY_Y && interpY < edgeWaterY) {
								colWY = edgeWaterY;
								colWCL = edgeWaterCL;
							}
							dstWY[dIdx] = colWY;
							dstWCL[dIdx] = colWCL;
						}

						if (interpY == EMPTY_Y) {
							dstSY[dIdx] = EMPTY_Y;
							dstSCL[dIdx] = 0;
						} else if (colWY != EMPTY_Y) {
							dstSY[dIdx] = interpY;
							dstSCL[dIdx] = wetCL;
						} else if (isForestCell && !steepDryStone && cellSpan <= 8
							&& (hashTreeCell((this.chunkX << 2) + mx, (this.chunkZ << 2) + mz) & 15) < forestDens) {
							dstSY[dIdx] = (short) (interpY + forestBump);
							dstSCL[dIdx] = leafCL;
						} else {
							dstSY[dIdx] = interpY;
							dstSCL[dIdx] = dryCL;
						}
					}
				}
			}
		}

		recomputeBounds();
		this.isProcedural = true;
		this.proceduralGridN = 3;
		this.dirtyForStorage = false;
		this.capturedAtFrame = 0;
		this.needsLightRecapture = false;
		this.lightRecaptured = false;
		return this.hasAnyData;
	}

	/**
	 * Compact Mip-1-only variant of {@link #fillFromBilinear5x5} for mid-ring procedural chunks
	 * ({@code r >= 13} low-end / {@code r >= 20} desktop) rendered strictly at Mip 1 ({@code 8x8})
	 * or coarser. Evaluates the 64 Mip 1 cell centers directly from {@code cornerY25} with ZERO
	 * 256-entry base array allocations (~5x-6x less WasmGC heap and ~4x faster ingestion), and
	 * omits {@code mip1SolidMat[64]} outside the live Atlas ring.
	 */
	boolean fillFromBilinear5x5CompactMip1(
		final short[] cornerY25,
		final int[] cellRgb16,
		final @Nullable byte[] cellMat16,
		final @Nullable short[] cellWaterY16,
		final @Nullable int[] cellWaterRgb16,
		final int skyLight,
		final boolean includeMat
	) {
		if (cornerY25 == null || cornerY25.length < 25 || cellRgb16 == null || cellRgb16.length < 16) {
			return false;
		}
		final boolean hasMat = cellMat16 != null && cellMat16.length >= 16;
		final boolean storeMat = includeMat && hasMat;
		final short minChunkWaterY = (cellWaterY16 != null && cellWaterRgb16 != null
			&& cellWaterY16.length >= 16 && cellWaterRgb16.length >= 16)
			? findMinChunkWaterY(cellWaterY16, 16)
			: EMPTY_Y;
		final boolean anyWater = minChunkWaterY != EMPTY_Y;

		// Drop 256-entry base arrays and coarser mips (~700B/chunk instead of ~4.3KB)
		this.solidY = null;
		this.solidColorLight = null;
		this.solidMat = null;
		this.waterY = null;
		this.waterColorLight = null;
		this.mip2SolidY = null;
		this.mip2SolidCL = null;
		this.mip2WaterY = null;
		this.mip2WaterCL = null;
		this.mip3SolidY = null;
		this.mip3SolidCL = null;
		this.mip3WaterY = null;
		this.mip3WaterCL = null;

		if (this.mip1SolidY == null) {
			this.mip1SolidY = new short[64];
			this.mip1SolidCL = new int[64];
		}
		byte[] dstSMat = null;
		if (storeMat) {
			if (this.mip1SolidMat == null) {
				this.mip1SolidMat = new byte[64];
			}
			dstSMat = this.mip1SolidMat;
		} else {
			this.mip1SolidMat = null;
		}
		short[] dstWY = null;
		int[] dstWCL = null;
		if (anyWater) {
			if (this.mip1WaterY == null) {
				this.mip1WaterY = new short[64];
				this.mip1WaterCL = new int[64];
			}
			dstWY = this.mip1WaterY;
			dstWCL = this.mip1WaterCL;
		} else {
			this.mip1WaterY = null;
			this.mip1WaterCL = null;
		}

		final short[] dstSY = this.mip1SolidY;
		final int[] dstSCL = this.mip1SolidCL;
		final int clampedSky = skyLight & 0xF;

		for (int gz = 0; gz < 4; gz++) {
			final int cRow0 = gz * 5;
			final int cRow1 = cRow0 + 5;
			final int sRow = gz << 2;
			final int mzBase = gz << 1;
			for (int gx = 0; gx < 4; gx++) {
				final int sIdx = sRow + gx;
				final int mxBase = gx << 1;

				final short h00 = cornerY25[cRow0 + gx];
				final short h10 = cornerY25[cRow0 + gx + 1];
				final short h01 = cornerY25[cRow1 + gx];
				final short h11 = cornerY25[cRow1 + gx + 1];

				final boolean allValid = (h00 != EMPTY_Y) && (h10 != EMPTY_Y) && (h01 != EMPTY_Y) && (h11 != EMPTY_Y);
				int validCount = 0;
				int minC = Integer.MAX_VALUE;
				int maxC = Integer.MIN_VALUE;
				if (h00 != EMPTY_Y) { validCount++; if (h00 < minC) minC = h00; if (h00 > maxC) maxC = h00; }
				if (h10 != EMPTY_Y) { validCount++; if (h10 < minC) minC = h10; if (h10 > maxC) maxC = h10; }
				if (h01 != EMPTY_Y) { validCount++; if (h01 < minC) minC = h01; if (h01 > maxC) maxC = h01; }
				if (h11 != EMPTY_Y) { validCount++; if (h11 < minC) minC = h11; if (h11 > maxC) maxC = h11; }

				final int cellSpan = validCount >= 2 ? (maxC - minC) : 0;
				final int baseRgb = cellRgb16[sIdx] & 0xFFFFFF;
				final byte baseMat = hasMat ? cellMat16[sIdx] : WebLodMaterials.MAT_NONE;
				final boolean isForestCell = WebLodMaterials.isLeafMaterial(baseMat);
				final boolean steepDryStone = (cellSpan >= 6)
					&& (baseMat != WebLodMaterials.MAT_NONE)
					&& (WebLodMaterials.usesStoneOnSteepCliff(baseMat)
						|| (isForestCell && baseMat != WebLodMaterials.MAT_SNOWY_LEAVES));

				final short cellWY = anyWater
					? sanitizeProceduralCellWaterY(cellWaterY16[sIdx], minC, maxC, validCount, minChunkWaterY)
					: EMPTY_Y;
				final int cellWCL = (anyWater && cellWY != EMPTY_Y)
					? packColorLight(cellWaterRgb16[sIdx] & 0xFFFFFF, 0, clampedSky)
					: 0;

				short edgeWaterY = EMPTY_Y;
				int edgeWaterCL = 0;
				if (anyWater && cellWY == EMPTY_Y && validCount > 0) {
					if (gx > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY16[sIdx - 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h01 != EMPTY_Y && h01 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb16[sIdx - 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gx < 3) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY16[sIdx + 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h10 != EMPTY_Y && h10 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb16[sIdx + 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY16[sIdx - 4], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h10 != EMPTY_Y && h10 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb16[sIdx - 4] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz < 3) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY16[sIdx + 4], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h01 != EMPTY_Y && h01 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb16[sIdx + 4] & 0xFFFFFF, 0, clampedSky);
						}
					}
				}

				final int dryRgb = steepDryStone ? 0x7F8286 : (isForestCell ? forestGroundRgb(baseMat) : baseRgb);
				final byte dryMat = steepDryStone ? WebLodMaterials.MAT_STONE : (isForestCell ? forestGroundMat(baseMat) : baseMat);
				final int dryCL = packColorLight(dryRgb, 0, clampedSky);
				final int wetCL = packColorLight(baseRgb, 0, clampedSky);

				// Evaluate the 2x2 Mip 1 sub-cells inside this 4x4 cell (centers at 1/4 and 3/4, divisor 16)
				for (int sz = 0; sz < 2; sz++) {
					final int wz1 = sz == 0 ? 1 : 3;
					final int wz0 = 4 - wz1;
					final int dstRow = (mzBase + sz) << 3;
					for (int sx = 0; sx < 2; sx++) {
						final int wx1 = sx == 0 ? 1 : 3;
						final int wx0 = 4 - wx1;
						final int dIdx = dstRow | (mxBase + sx);

						final short interpY;
						if (allValid) {
							final int sum = h00 * (wx0 * wz0)
								+ h10 * (wx1 * wz0)
								+ h01 * (wx0 * wz1)
								+ h11 * (wx1 * wz1);
							interpY = (short) ((sum + 8) >> 4);
						} else if (validCount == 0) {
							interpY = EMPTY_Y;
						} else {
							int validW = 0;
							int wSum = 0;
							if (h00 != EMPTY_Y) { int w = wx0 * wz0; validW += w; wSum += h00 * w; }
							if (h10 != EMPTY_Y) { int w = wx1 * wz0; validW += w; wSum += h10 * w; }
							if (h01 != EMPTY_Y) { int w = wx0 * wz1; validW += w; wSum += h01 * w; }
							if (h11 != EMPTY_Y) { int w = wx1 * wz1; validW += w; wSum += h11 * w; }
							if (validW >= 8) {
								final int half = validW >> 1;
								final int rounded = wSum >= 0 ? ((wSum + half) / validW) : -((-wSum + half) / validW);
								interpY = (short) rounded;
							} else {
								interpY = EMPTY_Y;
							}
						}

						short colWY = EMPTY_Y;
						int colWCL = 0;
						if (anyWater) {
							if (cellWY != EMPTY_Y) {
								if (interpY == EMPTY_Y || interpY < cellWY) {
									colWY = cellWY;
									colWCL = cellWCL;
								}
							} else if (edgeWaterY != EMPTY_Y && interpY != EMPTY_Y && interpY < edgeWaterY) {
								colWY = edgeWaterY;
								colWCL = edgeWaterCL;
							}
							dstWY[dIdx] = colWY;
							dstWCL[dIdx] = colWCL;
						}

						dstSY[dIdx] = interpY;
						if (interpY == EMPTY_Y) {
							dstSCL[dIdx] = 0;
							if (dstSMat != null) dstSMat[dIdx] = WebLodMaterials.MAT_NONE;
						} else if (colWY != EMPTY_Y) {
							dstSCL[dIdx] = wetCL;
							if (dstSMat != null) dstSMat[dIdx] = baseMat;
						} else {
							dstSCL[dIdx] = dryCL;
							if (dstSMat != null) dstSMat[dIdx] = dryMat;
						}
					}
				}
				if (isForestCell && !steepDryStone && cellSpan <= 4) {
					stampProceduralTree4x4Mip1(gx, gz, baseMat, baseRgb, clampedSky, anyWater);
				}
			}
		}

		recomputeBounds();
		this.isProcedural = true;
		this.proceduralGridN = 5;
		this.dirtyForStorage = false;
		this.capturedAtFrame = 0;
		this.needsLightRecapture = false;
		this.lightRecaptured = false;
		return this.hasAnyData;
	}

	/**
	 * Compact Mip-1-only variant of {@link #fillFromBilinear3x3} for mid-ring procedural chunks
	 * ({@code r = 13..25} low-end / {@code r = 20..33} desktop) rendered strictly at Mip 1 ({@code 8x8}).
	 * Evaluates the 64 Mip 1 cell centers directly from {@code cornerY9} with ZERO 256-entry base
	 * allocations and omits {@code mip1SolidMat[64]} outside the live Atlas ring.
	 */
	boolean fillFromBilinear3x3CompactMip1(
		final short[] cornerY9,
		final int[] cellRgb4,
		final @Nullable byte[] cellMat4,
		final @Nullable short[] cellWaterY4,
		final @Nullable int[] cellWaterRgb4,
		final int skyLight,
		final boolean includeMat
	) {
		if (cornerY9 == null || cornerY9.length < 9 || cellRgb4 == null || cellRgb4.length < 4) {
			return false;
		}
		final boolean hasMat = cellMat4 != null && cellMat4.length >= 4;
		final boolean storeMat = includeMat && hasMat;
		final short minChunkWaterY = (cellWaterY4 != null && cellWaterRgb4 != null
			&& cellWaterY4.length >= 4 && cellWaterRgb4.length >= 4)
			? findMinChunkWaterY(cellWaterY4, 4)
			: EMPTY_Y;
		final boolean anyWater = minChunkWaterY != EMPTY_Y;

		this.solidY = null;
		this.solidColorLight = null;
		this.solidMat = null;
		this.waterY = null;
		this.waterColorLight = null;
		this.mip2SolidY = null;
		this.mip2SolidCL = null;
		this.mip2WaterY = null;
		this.mip2WaterCL = null;
		this.mip3SolidY = null;
		this.mip3SolidCL = null;
		this.mip3WaterY = null;
		this.mip3WaterCL = null;

		if (this.mip1SolidY == null) {
			this.mip1SolidY = new short[64];
			this.mip1SolidCL = new int[64];
		}
		byte[] dstSMat = null;
		if (storeMat) {
			if (this.mip1SolidMat == null) {
				this.mip1SolidMat = new byte[64];
			}
			dstSMat = this.mip1SolidMat;
		} else {
			this.mip1SolidMat = null;
		}
		short[] dstWY = null;
		int[] dstWCL = null;
		if (anyWater) {
			if (this.mip1WaterY == null) {
				this.mip1WaterY = new short[64];
				this.mip1WaterCL = new int[64];
			}
			dstWY = this.mip1WaterY;
			dstWCL = this.mip1WaterCL;
		} else {
			this.mip1WaterY = null;
			this.mip1WaterCL = null;
		}

		final short[] dstSY = this.mip1SolidY;
		final int[] dstSCL = this.mip1SolidCL;
		final int clampedSky = skyLight & 0xF;

		for (int gz = 0; gz < 2; gz++) {
			final int cRow0 = gz * 3;
			final int cRow1 = cRow0 + 3;
			final int sRow = gz << 1;
			final int mzBase = gz << 2;
			for (int gx = 0; gx < 2; gx++) {
				final int sIdx = sRow + gx;
				final int mxBase = gx << 2;

				final short h00 = cornerY9[cRow0 + gx];
				final short h10 = cornerY9[cRow0 + gx + 1];
				final short h01 = cornerY9[cRow1 + gx];
				final short h11 = cornerY9[cRow1 + gx + 1];

				final boolean allValid = (h00 != EMPTY_Y) && (h10 != EMPTY_Y) && (h01 != EMPTY_Y) && (h11 != EMPTY_Y);
				int validCount = 0;
				int minC = Integer.MAX_VALUE;
				int maxC = Integer.MIN_VALUE;
				if (h00 != EMPTY_Y) { validCount++; if (h00 < minC) minC = h00; if (h00 > maxC) maxC = h00; }
				if (h10 != EMPTY_Y) { validCount++; if (h10 < minC) minC = h10; if (h10 > maxC) maxC = h10; }
				if (h01 != EMPTY_Y) { validCount++; if (h01 < minC) minC = h01; if (h01 > maxC) maxC = h01; }
				if (h11 != EMPTY_Y) { validCount++; if (h11 < minC) minC = h11; if (h11 > maxC) maxC = h11; }

				final int cellSpan = validCount >= 2 ? (maxC - minC) : 0;
				final int baseRgb = cellRgb4[sIdx] & 0xFFFFFF;
				final byte baseMat = hasMat ? cellMat4[sIdx] : WebLodMaterials.MAT_NONE;
				final boolean isForestCell = WebLodMaterials.isLeafMaterial(baseMat);
				final boolean steepDryStone = (cellSpan >= 11)
					&& (baseMat != WebLodMaterials.MAT_NONE)
					&& (WebLodMaterials.usesStoneOnSteepCliff(baseMat)
						|| (isForestCell && baseMat != WebLodMaterials.MAT_SNOWY_LEAVES));

				final short cellWY = anyWater
					? sanitizeProceduralCellWaterY(cellWaterY4[sIdx], minC, maxC, validCount, minChunkWaterY)
					: EMPTY_Y;
				final int cellWCL = (anyWater && cellWY != EMPTY_Y)
					? packColorLight(cellWaterRgb4[sIdx] & 0xFFFFFF, 0, clampedSky)
					: 0;

				short edgeWaterY = EMPTY_Y;
				int edgeWaterCL = 0;
				if (anyWater && cellWY == EMPTY_Y && validCount > 0) {
					if (gx > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx - 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h01 != EMPTY_Y && h01 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx - 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gx < 1) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx + 1], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h10 != EMPTY_Y && h10 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx + 1] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz > 0) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx - 2], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h00 != EMPTY_Y && h00 < nwy) || (h10 != EMPTY_Y && h10 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx - 2] & 0xFFFFFF, 0, clampedSky);
						}
					}
					if (edgeWaterY == EMPTY_Y && gz < 1) {
						short nwy = sanitizeProceduralCellWaterY(cellWaterY4[sIdx + 2], minC, maxC, validCount, minChunkWaterY);
						if (nwy != EMPTY_Y && ((h01 != EMPTY_Y && h01 < nwy) || (h11 != EMPTY_Y && h11 < nwy))) {
							edgeWaterY = nwy;
							edgeWaterCL = packColorLight(cellWaterRgb4[sIdx + 2] & 0xFFFFFF, 0, clampedSky);
						}
					}
				}

				final int dryRgb = steepDryStone ? 0x7F8286 : (isForestCell ? forestGroundRgb(baseMat) : baseRgb);
				final byte dryMat = steepDryStone ? WebLodMaterials.MAT_STONE : (isForestCell ? forestGroundMat(baseMat) : baseMat);
				final int dryCL = packColorLight(dryRgb, 0, clampedSky);
				final int wetCL = packColorLight(baseRgb, 0, clampedSky);

				// Evaluate the 4x4 Mip 1 sub-cells inside this 8x8 quadrant (centers at 1/8..7/8, divisor 64)
				for (int sz = 0; sz < 4; sz++) {
					final int wz1 = (sz << 1) + 1;
					final int wz0 = 8 - wz1;
					final int dstRow = (mzBase + sz) << 3;
					for (int sx = 0; sx < 4; sx++) {
						final int wx1 = (sx << 1) + 1;
						final int wx0 = 8 - wx1;
						final int dIdx = dstRow | (mxBase + sx);

						final short interpY;
						if (allValid) {
							final int sum = h00 * (wx0 * wz0)
								+ h10 * (wx1 * wz0)
								+ h01 * (wx0 * wz1)
								+ h11 * (wx1 * wz1);
							interpY = (short) ((sum + 32) >> 6);
						} else if (validCount == 0) {
							interpY = EMPTY_Y;
						} else {
							int validW = 0;
							int wSum = 0;
							if (h00 != EMPTY_Y) { int w = wx0 * wz0; validW += w; wSum += h00 * w; }
							if (h10 != EMPTY_Y) { int w = wx1 * wz0; validW += w; wSum += h10 * w; }
							if (h01 != EMPTY_Y) { int w = wx0 * wz1; validW += w; wSum += h01 * w; }
							if (h11 != EMPTY_Y) { int w = wx1 * wz1; validW += w; wSum += h11 * w; }
							if (validW >= 32) {
								final int half = validW >> 1;
								final int rounded = wSum >= 0 ? ((wSum + half) / validW) : -((-wSum + half) / validW);
								interpY = (short) rounded;
							} else {
								interpY = EMPTY_Y;
							}
						}

						short colWY = EMPTY_Y;
						int colWCL = 0;
						if (anyWater) {
							if (cellWY != EMPTY_Y) {
								if (interpY == EMPTY_Y || interpY < cellWY) {
									colWY = cellWY;
									colWCL = cellWCL;
								}
							} else if (edgeWaterY != EMPTY_Y && interpY != EMPTY_Y && interpY < edgeWaterY) {
								colWY = edgeWaterY;
								colWCL = edgeWaterCL;
							}
							dstWY[dIdx] = colWY;
							dstWCL[dIdx] = colWCL;
						}

						dstSY[dIdx] = interpY;
						if (interpY == EMPTY_Y) {
							dstSCL[dIdx] = 0;
							if (dstSMat != null) dstSMat[dIdx] = WebLodMaterials.MAT_NONE;
						} else if (colWY != EMPTY_Y) {
							dstSCL[dIdx] = wetCL;
							if (dstSMat != null) dstSMat[dIdx] = baseMat;
						} else {
							dstSCL[dIdx] = dryCL;
							if (dstSMat != null) dstSMat[dIdx] = dryMat;
						}
					}
				}
				if (isForestCell && !steepDryStone && cellSpan <= 8) {
					final int cgx0 = gx << 1;
					final int cgz0 = gz << 1;
					stampProceduralTree4x4Mip1(cgx0, cgz0, baseMat, baseRgb, clampedSky, anyWater);
					stampProceduralTree4x4Mip1(cgx0 + 1, cgz0, baseMat, baseRgb, clampedSky, anyWater);
					stampProceduralTree4x4Mip1(cgx0, cgz0 + 1, baseMat, baseRgb, clampedSky, anyWater);
					stampProceduralTree4x4Mip1(cgx0 + 1, cgz0 + 1, baseMat, baseRgb, clampedSky, anyWater);
				}
			}
		}

		recomputeBounds();
		this.isProcedural = true;
		this.proceduralGridN = 3;
		this.dirtyForStorage = false;
		this.capturedAtFrame = 0;
		this.needsLightRecapture = false;
		this.lightRecaptured = false;
		return this.hasAnyData;
	}

	void recomputeBounds() {
		if (this.solidY == null) {
			clearOverhangArrays();
			if (this.mip1SolidY != null) {
				short lo = Short.MAX_VALUE;
				short hi = Short.MIN_VALUE;
				boolean any = false;
				boolean water = false;
				short[] sy = this.mip1SolidY;
				short[] wy = this.mip1WaterY;
				for (int i = 0; i < 64; i++) {
					short s = sy[i];
					if (s != EMPTY_Y) {
						any = true;
						if (s < lo) lo = s;
						if (s > hi) hi = s;
					}
					if (wy != null) {
						short w = wy[i];
						if (w != EMPTY_Y) {
							any = true;
							water = true;
							if (w < lo) lo = w;
							if (w > hi) hi = w;
						}
					}
				}
				this.hasAnyData = any;
				this.hasWater = water;
				if (!water) {
					this.mip1WaterY = null;
					this.mip1WaterCL = null;
					this.mip2WaterY = null;
					this.mip2WaterCL = null;
					this.mip3WaterY = null;
					this.mip3WaterCL = null;
				}
				if (any) {
					this.minY = lo;
					this.maxY = hi;
				} else {
					this.minY = 0;
					this.maxY = 0;
				}
				this.builtMipMask = 1; // Mip 1 already populated
				return;
			}
			if (this.mip2SolidY != null) {
				short lo = Short.MAX_VALUE;
				short hi = Short.MIN_VALUE;
				boolean any = false;
				boolean water = false;
				short[] sy = this.mip2SolidY;
				short[] wy = this.mip2WaterY;
				for (int i = 0; i < 16; i++) {
					short s = sy[i];
					if (s != EMPTY_Y) {
						any = true;
						if (s < lo) lo = s;
						if (s > hi) hi = s;
					}
					if (wy != null) {
						short w = wy[i];
						if (w != EMPTY_Y) {
							any = true;
							water = true;
							if (w < lo) lo = w;
							if (w > hi) hi = w;
						}
					}
				}
				this.hasAnyData = any;
				this.hasWater = water;
				if (!water) {
					this.mip2WaterY = null;
					this.mip2WaterCL = null;
					this.mip3WaterY = null;
					this.mip3WaterCL = null;
				}
				if (any) {
					this.minY = lo;
					this.maxY = hi;
				} else {
					this.minY = 0;
					this.maxY = 0;
				}
				this.builtMipMask = 2; // Mip 2 already populated
				return;
			}
			this.hasWater = this.l4WaterY != EMPTY_Y;
			this.hasAnyData = this.l4SolidY != EMPTY_Y || this.hasWater;
			if (this.hasAnyData) {
				short lo = this.l4SolidY != EMPTY_Y ? this.l4SolidY : this.l4WaterY;
				short hi = lo;
				if (this.hasWater) {
					if (this.l4WaterY < lo) lo = this.l4WaterY;
					if (this.l4WaterY > hi) hi = this.l4WaterY;
				}
				this.minY = lo;
				this.maxY = hi;
			} else {
				this.minY = 0;
				this.maxY = 0;
			}
			this.builtMipMask = 8;
			return;
		}
		short lo = Short.MAX_VALUE;
		short hi = Short.MIN_VALUE;
		boolean any = false;
		boolean water = false;
		boolean overhang = false;
		short[] sy = this.solidY;
		short[] wy = this.waterY;
		short[] sBot = this.solidBottomY;
		short[] subY = this.subSolidY;
		for (int i = 0; i < 256; i++) {
			short s = sy[i];
			if (s != EMPTY_Y) {
				any = true;
				if (s < lo) {
					lo = s;
				}
				if (s > hi) {
					hi = s;
				}
			}
			if (wy != null) {
				short w = wy[i];
				if (w != EMPTY_Y) {
					any = true;
					water = true;
					if (w < lo) {
						lo = w;
					}
					if (w > hi) {
						hi = w;
					}
				}
			}
			if (sBot != null) {
				short b = sBot[i];
				if (b != EMPTY_Y) {
					overhang = true;
					if (b < lo) {
						lo = b;
					}
					if (subY != null) {
						short sub = subY[i];
						if (sub != EMPTY_Y && sub < lo) {
							lo = sub;
						}
					}
				}
			}
		}
		this.hasAnyData = any;
		this.hasWater = water;
		this.hasOverhangs = overhang;
		if (!overhang) {
			clearOverhangArrays();
		}
		if (!water) {
			this.waterY = null;
			this.waterColorLight = null;
			this.mip1WaterY = null;
			this.mip1WaterCL = null;
			this.mip2WaterY = null;
			this.mip2WaterCL = null;
			this.mip3WaterY = null;
			this.mip3WaterCL = null;
		}
		if (any) {
			this.minY = lo;
			this.maxY = hi;
		} else {
			this.minY = 0;
			this.maxY = 0;
		}
		this.builtMipMask = 0;
	}

	void ensureMipLevel(final int level) {
		if (level <= 0) {
			return;
		}
		// Compact far chunks (solidY == null): serve compact Mip-1-only, Mip-2-only, and L4-only
		// without ever allocating 256-entry base arrays unless player walks into Mip 0 range!
		if (this.solidY == null) {
			clearOverhangArrays();
			if (this.mip1SolidY != null) {
				if (level == 1) {
					return;
				}
				final boolean wantMip1Water = this.hasWater && this.mip1WaterY != null && this.mip1WaterCL != null;
				if ((this.builtMipMask & 2) == 0) {
					if (this.mip2SolidY == null) {
						this.mip2SolidY = new short[16];
						this.mip2SolidCL = new int[16];
					}
					if (wantMip1Water) {
						if (this.mip2WaterY == null) {
							this.mip2WaterY = new short[16];
							this.mip2WaterCL = new int[16];
						}
					} else {
						this.mip2WaterY = null;
						this.mip2WaterCL = null;
					}
					downsample2x2(8, this.mip1SolidY, this.mip1SolidCL, null, this.mip1WaterY, this.mip1WaterCL,
						this.mip2SolidY, this.mip2SolidCL, null, this.mip2WaterY, this.mip2WaterCL);
					this.builtMipMask |= 2;
				}
				if (level == 2) {
					return;
				}
				if ((this.builtMipMask & 4) == 0) {
					if (this.mip3SolidY == null) {
						this.mip3SolidY = new short[4];
						this.mip3SolidCL = new int[4];
					}
					if (wantMip1Water && this.mip2WaterY != null && this.mip2WaterCL != null) {
						if (this.mip3WaterY == null) {
							this.mip3WaterY = new short[4];
							this.mip3WaterCL = new int[4];
						}
					} else {
						this.mip3WaterY = null;
						this.mip3WaterCL = null;
					}
					downsample2x2(4, this.mip2SolidY, this.mip2SolidCL, null, this.mip2WaterY, this.mip2WaterCL,
						this.mip3SolidY, this.mip3SolidCL, null, this.mip3WaterY, this.mip3WaterCL);
					this.builtMipMask |= 4;
				}
				if (level == 3) {
					return;
				}
				if ((this.builtMipMask & 8) == 0) {
					downsampleMip3ToL4();
					this.builtMipMask |= 8;
				}
				return;
			}
			if (this.mip2SolidY != null) {
				if (level == 2) {
					return;
				}
				if (level >= 3) {
					final boolean wantMip2Water = this.hasWater && this.mip2WaterY != null && this.mip2WaterCL != null;
					if ((this.builtMipMask & 4) == 0) {
						if (this.mip3SolidY == null) {
							this.mip3SolidY = new short[4];
							this.mip3SolidCL = new int[4];
						}
						if (wantMip2Water) {
							if (this.mip3WaterY == null) {
								this.mip3WaterY = new short[4];
								this.mip3WaterCL = new int[4];
							}
						} else {
							this.mip3WaterY = null;
							this.mip3WaterCL = null;
						}
						downsample2x2(4, this.mip2SolidY, this.mip2SolidCL, null, this.mip2WaterY, this.mip2WaterCL,
							this.mip3SolidY, this.mip3SolidCL, null, this.mip3WaterY, this.mip3WaterCL);
						this.builtMipMask |= 4;
					}
					if (level == 3) {
						return;
					}
					if ((this.builtMipMask & 8) == 0) {
						downsampleMip3ToL4();
						this.builtMipMask |= 8;
					}
					return;
				}
				// Player walked within Mip 1 range of compact Mip 2 chunk -> materialize base arrays
				materializeBaseFromL4();
			} else {
				if (level >= 4) {
					return;
				}
				if (level == 3) {
					if ((this.builtMipMask & 4) == 0) {
						if (this.mip3SolidY == null) {
							this.mip3SolidY = new short[4];
							this.mip3SolidCL = new int[4];
						}
						Arrays.fill(this.mip3SolidY, this.l4SolidY);
						Arrays.fill(this.mip3SolidCL, this.l4SolidCL);
						if (this.hasWater && this.l4WaterY != EMPTY_Y) {
							if (this.mip3WaterY == null) {
								this.mip3WaterY = new short[4];
								this.mip3WaterCL = new int[4];
							}
							Arrays.fill(this.mip3WaterY, this.l4WaterY);
							Arrays.fill(this.mip3WaterCL, this.l4WaterCL);
						} else {
							this.mip3WaterY = null;
							this.mip3WaterCL = null;
						}
						this.builtMipMask |= 4;
					}
					return;
				}
				// Player moved within mip 1..2 range of a compact L4 chunk before upgrade arrived -> materialize base arrays
				materializeBaseFromL4();
			}
		}

		final boolean wantWater = this.hasWater && this.waterY != null && this.waterColorLight != null;

		if ((this.builtMipMask & 1) == 0) {
			if (this.mip1SolidY == null) {
				this.mip1SolidY = new short[64];
				this.mip1SolidCL = new int[64];
			}
			if (this.mip1SolidMat == null) {
				this.mip1SolidMat = new byte[64];
			}
			if (wantWater) {
				if (this.mip1WaterY == null) {
					this.mip1WaterY = new short[64];
					this.mip1WaterCL = new int[64];
				}
			} else {
				this.mip1WaterY = null;
				this.mip1WaterCL = null;
			}
			downsample2x2(16, this.solidY, this.solidColorLight, this.solidMat, this.waterY, this.waterColorLight,
				this.mip1SolidY, this.mip1SolidCL, this.mip1SolidMat, this.mip1WaterY, this.mip1WaterCL);
			if (this.hasOverhangs && this.solidBottomY != null && this.subSolidY != null && this.subSolidCL != null) {
				if (this.mip1SolidBottomY == null) {
					this.mip1SolidBottomY = new short[64];
					this.mip1SubSolidY = new short[64];
					this.mip1SubSolidCL = new int[64];
					this.mip1SubSolidMat = new byte[64];
				}
				downsampleOverhangs2x2(
					this.solidY, this.solidBottomY, this.subSolidY, this.subSolidCL, this.subSolidMat,
					this.mip1SolidY, this.mip1SolidBottomY, this.mip1SubSolidY, this.mip1SubSolidCL, this.mip1SubSolidMat);
			} else {
				this.mip1SolidBottomY = null;
				this.mip1SubSolidY = null;
				this.mip1SubSolidCL = null;
				this.mip1SubSolidMat = null;
			}
			this.builtMipMask |= 1;
		}
		if (level == 1) {
			return;
		}

		if ((this.builtMipMask & 2) == 0) {
			if (this.mip2SolidY == null) {
				this.mip2SolidY = new short[16];
				this.mip2SolidCL = new int[16];
			}
			if (wantWater) {
				if (this.mip2WaterY == null) {
					this.mip2WaterY = new short[16];
					this.mip2WaterCL = new int[16];
				}
			} else {
				this.mip2WaterY = null;
				this.mip2WaterCL = null;
			}
			downsample2x2(8, this.mip1SolidY, this.mip1SolidCL, null, this.mip1WaterY, this.mip1WaterCL,
				this.mip2SolidY, this.mip2SolidCL, null, this.mip2WaterY, this.mip2WaterCL);
			this.builtMipMask |= 2;
		}
		if (level == 2) {
			return;
		}

		if ((this.builtMipMask & 4) == 0) {
			if (this.mip3SolidY == null) {
				this.mip3SolidY = new short[4];
				this.mip3SolidCL = new int[4];
			}
			if (wantWater) {
				if (this.mip3WaterY == null) {
					this.mip3WaterY = new short[4];
					this.mip3WaterCL = new int[4];
				}
			} else {
				this.mip3WaterY = null;
				this.mip3WaterCL = null;
			}
			downsample2x2(4, this.mip2SolidY, this.mip2SolidCL, null, this.mip2WaterY, this.mip2WaterCL,
				this.mip3SolidY, this.mip3SolidCL, null, this.mip3WaterY, this.mip3WaterCL);
			this.builtMipMask |= 4;
		}
		if (level == 3) {
			return;
		}

		if ((this.builtMipMask & 8) == 0) {
			downsampleMip3ToL4();
			this.builtMipMask |= 8;
		}
	}

	short l4SolidY() {
		if ((this.builtMipMask & 8) == 0) {
			ensureMipLevel(4);
		}
		return this.l4SolidY;
	}

	int l4SolidCL() {
		if ((this.builtMipMask & 8) == 0) {
			ensureMipLevel(4);
		}
		return this.l4SolidCL;
	}

	short l4WaterY() {
		if (!this.hasWater) {
			return EMPTY_Y;
		}
		if ((this.builtMipMask & 8) == 0) {
			ensureMipLevel(4);
		}
		return this.l4WaterY;
	}

	int l4WaterCL() {
		if (!this.hasWater) {
			return 0;
		}
		if ((this.builtMipMask & 8) == 0) {
			ensureMipLevel(4);
		}
		return this.l4WaterCL;
	}

	private void downsampleMip3ToL4() {
		final short[] srcSY = this.mip3SolidY;
		final int[] srcSCL = this.mip3SolidCL;
		final long packed = merge4SolidMedian(
			srcSY[0], srcSCL[0],
			srcSY[1], srcSCL[1],
			srcSY[2], srcSCL[2],
			srcSY[3], srcSCL[3]
		);
		this.l4SolidY = (short) (packed >>> 32);
		this.l4SolidCL = (int) packed;

		final short[] srcWY = this.mip3WaterY;
		final int[] srcWCL = this.mip3WaterCL;
		if (srcWY != null && srcWCL != null) {
			final long wPacked = merge4WaterLowerMedian(
				srcWY[0], srcWCL[0],
				srcWY[1], srcWCL[1],
				srcWY[2], srcWCL[2],
				srcWY[3], srcWCL[3],
				this.l4SolidY
			);
			this.l4WaterY = (short) (wPacked >>> 32);
			this.l4WaterCL = (int) wPacked;
		} else {
			this.l4WaterY = EMPTY_Y;
			this.l4WaterCL = 0;
		}
	}

	short[] solidYForMip(final int level) {
		if (level <= 0) {
			if (this.solidY == null) {
				materializeBaseFromL4();
			}
			return this.solidY;
		}
		if (level >= 4) {
			return new short[]{l4SolidY()};
		}
		ensureMipLevel(level);
		switch (level) {
			case 1:
				return this.mip1SolidY;
			case 2:
				return this.mip2SolidY;
			default:
				return this.mip3SolidY;
		}
	}

	int[] solidColorLightForMip(final int level) {
		if (level <= 0) {
			if (this.solidColorLight == null) {
				materializeBaseFromL4();
			}
			return this.solidColorLight;
		}
		if (level >= 4) {
			return new int[]{l4SolidCL()};
		}
		ensureMipLevel(level);
		switch (level) {
			case 1:
				return this.mip1SolidCL;
			case 2:
				return this.mip2SolidCL;
			default:
				return this.mip3SolidCL;
		}
	}

	@Nullable short[] waterYForMip(final int level) {
		if (!this.hasWater) {
			return null;
		}
		if (level <= 0) {
			if (this.waterY == null) {
				materializeBaseFromL4();
			}
			return this.waterY;
		}
		if (level >= 4) {
			short wy = l4WaterY();
			return wy != EMPTY_Y ? new short[]{wy} : null;
		}
		ensureMipLevel(level);
		switch (level) {
			case 1:
				return this.mip1WaterY;
			case 2:
				return this.mip2WaterY;
			default:
				return this.mip3WaterY;
		}
	}

	@Nullable short[] solidBottomYForMip(final int level) {
		if (!this.hasOverhangs || level >= 2) {
			return null;
		}
		if (level <= 0) {
			return this.solidBottomY;
		}
		ensureMipLevel(1);
		return this.mip1SolidBottomY;
	}

	@Nullable short[] subSolidYForMip(final int level) {
		if (!this.hasOverhangs || level >= 2) {
			return null;
		}
		if (level <= 0) {
			return this.subSolidY;
		}
		ensureMipLevel(1);
		return this.mip1SubSolidY;
	}

	@Nullable int[] subSolidCLForMip(final int level) {
		if (!this.hasOverhangs || level >= 2) {
			return null;
		}
		if (level <= 0) {
			return this.subSolidCL;
		}
		ensureMipLevel(1);
		return this.mip1SubSolidCL;
	}

	@Nullable byte[] subSolidMatForMip(final int level) {
		if (!this.hasOverhangs || level >= 2) {
			return null;
		}
		if (level <= 0) {
			return this.subSolidMat;
		}
		ensureMipLevel(1);
		return this.mip1SubSolidMat;
	}

	private static void downsampleOverhangs2x2(
		final short[] srcSY,
		final short[] srcBotY,
		final short[] srcSubY,
		final int[] srcSubCL,
		final @Nullable byte[] srcSubMat,
		final short[] dstSY,
		final short[] dstBotY,
		final short[] dstSubY,
		final int[] dstSubCL,
		final byte[] dstSubMat
	) {
		for (int mz = 0; mz < 8; mz++) {
			final int r0 = (mz << 1) << 4;
			final int r1 = r0 + 16;
			final int dRow = mz << 3;
			for (int mx = 0; mx < 8; mx++) {
				final int dIdx = dRow + mx;
				final short mSY = dstSY[dIdx];
				if (mSY == EMPTY_Y) {
					dstBotY[dIdx] = EMPTY_Y;
					dstSubY[dIdx] = EMPTY_Y;
					dstSubCL[dIdx] = 0;
					dstSubMat[dIdx] = WebLodMaterials.MAT_NONE;
					continue;
				}
				final int x0 = mx << 1;
				final int i0 = r0 + x0;
				final int i1 = i0 + 1;
				final int i2 = r1 + x0;
				final int i3 = i2 + 1;

				int ohCount = 0;
				int botSum = 0;
				short sub0 = EMPTY_Y, sub1 = EMPTY_Y, sub2 = EMPTY_Y, sub3 = EMPTY_Y;
				int scl0 = 0, scl1 = 0, scl2 = 0, scl3 = 0;
				byte mat0 = WebLodMaterials.MAT_NONE, mat1 = WebLodMaterials.MAT_NONE,
					mat2 = WebLodMaterials.MAT_NONE, mat3 = WebLodMaterials.MAT_NONE;

				short b0 = srcBotY[i0];
				if (b0 != EMPTY_Y && srcSY[i0] >= mSY - 4) {
					ohCount++;
					botSum += b0;
					sub0 = srcSubY[i0];
					scl0 = srcSubCL[i0];
					mat0 = srcSubMat != null ? srcSubMat[i0] : WebLodMaterials.MAT_NONE;
				}
				short b1 = srcBotY[i1];
				if (b1 != EMPTY_Y && srcSY[i1] >= mSY - 4) {
					ohCount++;
					botSum += b1;
					sub1 = srcSubY[i1];
					scl1 = srcSubCL[i1];
					mat1 = srcSubMat != null ? srcSubMat[i1] : WebLodMaterials.MAT_NONE;
				}
				short b2 = srcBotY[i2];
				if (b2 != EMPTY_Y && srcSY[i2] >= mSY - 4) {
					ohCount++;
					botSum += b2;
					sub2 = srcSubY[i2];
					scl2 = srcSubCL[i2];
					mat2 = srcSubMat != null ? srcSubMat[i2] : WebLodMaterials.MAT_NONE;
				}
				short b3 = srcBotY[i3];
				if (b3 != EMPTY_Y && srcSY[i3] >= mSY - 4) {
					ohCount++;
					botSum += b3;
					sub3 = srcSubY[i3];
					scl3 = srcSubCL[i3];
					mat3 = srcSubMat != null ? srcSubMat[i3] : WebLodMaterials.MAT_NONE;
				}

				if (ohCount < 2) {
					dstBotY[dIdx] = EMPTY_Y;
					dstSubY[dIdx] = EMPTY_Y;
					dstSubCL[dIdx] = 0;
					dstSubMat[dIdx] = WebLodMaterials.MAT_NONE;
					continue;
				}

				short avgBot = (short) Math.min(mSY, botSum >= 0
					? (botSum + (ohCount >> 1)) / ohCount
					: -((-botSum + (ohCount >> 1)) / ohCount));
				final long subPacked = merge4SolidMedian(sub0, scl0, sub1, scl1, sub2, scl2, sub3, scl3);
				final short mSubY = (short) (subPacked >>> 32);
				final int mSubCL = (int) subPacked;
				if (mSubY != EMPTY_Y && avgBot - mSubY < 3) {
					// Cave gap collapsed to < 2 open air blocks at Mip 1 -> treat as solid
					dstBotY[dIdx] = EMPTY_Y;
					dstSubY[dIdx] = EMPTY_Y;
					dstSubCL[dIdx] = 0;
					dstSubMat[dIdx] = WebLodMaterials.MAT_NONE;
					continue;
				}
				dstBotY[dIdx] = avgBot;
				dstSubY[dIdx] = mSubY;
				dstSubCL[dIdx] = mSubCL;
				dstSubMat[dIdx] = mSubY != EMPTY_Y
					? pickRepresentativeMaterial(mSubY, sub0, mat0, sub1, mat1, sub2, mat2, sub3, mat3)
					: WebLodMaterials.MAT_NONE;
			}
		}
	}

	private static byte pickRepresentativeMaterial(
		final short targetY,
		final short y0, final byte m0,
		final short y1, final byte m1,
		final short y2, final byte m2,
		final short y3, final byte m3
	) {
		byte bestMat = WebLodMaterials.MAT_NONE;
		int bestDist = Integer.MAX_VALUE;
		if (y0 != EMPTY_Y && m0 != WebLodMaterials.MAT_NONE) {
			int d = Math.abs(y0 - targetY);
			if (d < bestDist) { bestDist = d; bestMat = m0; }
		}
		if (y1 != EMPTY_Y && m1 != WebLodMaterials.MAT_NONE) {
			int d = Math.abs(y1 - targetY);
			if (d < bestDist) { bestDist = d; bestMat = m1; }
		}
		if (y2 != EMPTY_Y && m2 != WebLodMaterials.MAT_NONE) {
			int d = Math.abs(y2 - targetY);
			if (d < bestDist) { bestDist = d; bestMat = m2; }
		}
		if (y3 != EMPTY_Y && m3 != WebLodMaterials.MAT_NONE) {
			int d = Math.abs(y3 - targetY);
			if (d < bestDist) { bestMat = m3; }
		}
		return bestMat;
	}

	@Nullable int[] waterColorLightForMip(final int level) {
		if (!this.hasWater) {
			return null;
		}
		if (level <= 0) {
			if (this.waterColorLight == null) {
				materializeBaseFromL4();
			}
			return this.waterColorLight;
		}
		if (level >= 4) {
			return l4WaterY() != EMPTY_Y ? new int[]{l4WaterCL()} : null;
		}
		ensureMipLevel(level);
		switch (level) {
			case 1:
				return this.mip1WaterCL;
			case 2:
				return this.mip2WaterCL;
			default:
				return this.mip3WaterCL;
		}
	}

	/**
	 * Spike-immune zero-allocation 2x2 solid cell merger.
	 *
	 * <p>Uses a primitive sorting network to compute the median height of valid sub-cells and averages
	 * color/light strictly from sub-cells close to the median height, preventing isolated 1-column
	 * pillars or spikes from bloating into wide towers across Mip 1..4 while preserving smooth
	 * slopes and cliff edges.
	 *
	 * @return packed {@code ((long) outY << 32) | (outCL & 0xFFFFFFFFL)}
	 */
	static long merge4SolidMedian(
		final short s0, final int c0,
		final short s1, final int c1,
		final short s2, final int c2,
		final short s3, final int c3
	) {
		int vy0 = 0, vc0 = 0;
		int vy1 = 0, vc1 = 0;
		int vy2 = 0, vc2 = 0;
		int vy3 = 0, vc3 = 0;
		int n = 0;

		if (s0 != EMPTY_Y) { vy0 = s0; vc0 = c0; n = 1; }
		if (s1 != EMPTY_Y) {
			if (n == 0) { vy0 = s1; vc0 = c1; } else { vy1 = s1; vc1 = c1; }
			n++;
		}
		if (s2 != EMPTY_Y) {
			if (n == 0) { vy0 = s2; vc0 = c2; }
			else if (n == 1) { vy1 = s2; vc1 = c2; }
			else { vy2 = s2; vc2 = c2; }
			n++;
		}
		if (s3 != EMPTY_Y) {
			if (n == 0) { vy0 = s3; vc0 = c3; }
			else if (n == 1) { vy1 = s3; vc1 = c3; }
			else if (n == 2) { vy2 = s3; vc2 = c3; }
			else { vy3 = s3; vc3 = c3; }
			n++;
		}

		if (n == 0) {
			return ((long) EMPTY_Y) << 32;
		}
		if (n == 1) {
			return (((long) (short) vy0) << 32) | (vc0 & 0xFFFFFFFFL);
		}
		if (n == 2) {
			int outY = (vy0 + vy1) >> 1;
			int r = (((vc0 >> 16) & 0xFF) + ((vc1 >> 16) & 0xFF)) >> 1;
			int g = (((vc0 >> 8) & 0xFF) + ((vc1 >> 8) & 0xFF)) >> 1;
			int b = ((vc0 & 0xFF) + (vc1 & 0xFF)) >> 1;
			int blk = Math.max((vc0 >>> 24) & 0xF, (vc1 >>> 24) & 0xF);
			int sky = Math.max((vc0 >>> 28) & 0xF, (vc1 >>> 28) & 0xF);
			int cl = packColorLight((r << 16) | (g << 8) | b, blk, sky);
			return (((long) (short) outY) << 32) | (cl & 0xFFFFFFFFL);
		}

		int outY;
		int colorTol;
		if (n == 3) {
			if (vy0 > vy1) { int ty = vy0; vy0 = vy1; vy1 = ty; int tc = vc0; vc0 = vc1; vc1 = tc; }
			if (vy1 > vy2) { int ty = vy1; vy1 = vy2; vy2 = ty; int tc = vc1; vc1 = vc2; vc2 = tc; }
			if (vy0 > vy1) { int ty = vy0; vy0 = vy1; vy1 = ty; int tc = vc0; vc0 = vc1; vc1 = tc; }
			outY = vy1;
			colorTol = 2;
		} else {
			if (vy0 > vy1) { int ty = vy0; vy0 = vy1; vy1 = ty; int tc = vc0; vc0 = vc1; vc1 = tc; }
			if (vy2 > vy3) { int ty = vy2; vy2 = vy3; vy3 = ty; int tc = vc2; vc2 = vc3; vc3 = tc; }
			if (vy0 > vy2) { int ty = vy0; vy0 = vy2; vy2 = ty; int tc = vc0; vc0 = vc2; vc2 = tc; }
			if (vy1 > vy3) { int ty = vy1; vy1 = vy3; vy3 = ty; int tc = vc1; vc1 = vc3; vc3 = tc; }
			if (vy1 > vy2) { int ty = vy1; vy1 = vy2; vy2 = ty; int tc = vc1; vc1 = vc2; vc2 = tc; }
			outY = (vy1 + vy2) >> 1;
			colorTol = Math.max(2, (vy2 - vy1 + 1) >> 1);
		}

		int rSum = 0;
		int gSum = 0;
		int bSum = 0;
		int cCount = 0;
		int maxSky = 0;
		int maxBlock = 0;

		if (Math.abs(vy0 - outY) <= colorTol) {
			rSum += (vc0 >> 16) & 0xFF;
			gSum += (vc0 >> 8) & 0xFF;
			bSum += vc0 & 0xFF;
			int bl = (vc0 >>> 24) & 0xF;
			int sl = (vc0 >>> 28) & 0xF;
			if (bl > maxBlock) maxBlock = bl;
			if (sl > maxSky) maxSky = sl;
			cCount++;
		}
		if (Math.abs(vy1 - outY) <= colorTol) {
			rSum += (vc1 >> 16) & 0xFF;
			gSum += (vc1 >> 8) & 0xFF;
			bSum += vc1 & 0xFF;
			int bl = (vc1 >>> 24) & 0xF;
			int sl = (vc1 >>> 28) & 0xF;
			if (bl > maxBlock) maxBlock = bl;
			if (sl > maxSky) maxSky = sl;
			cCount++;
		}
		if (Math.abs(vy2 - outY) <= colorTol) {
			rSum += (vc2 >> 16) & 0xFF;
			gSum += (vc2 >> 8) & 0xFF;
			bSum += vc2 & 0xFF;
			int bl = (vc2 >>> 24) & 0xF;
			int sl = (vc2 >>> 28) & 0xF;
			if (bl > maxBlock) maxBlock = bl;
			if (sl > maxSky) maxSky = sl;
			cCount++;
		}
		if (n == 4 && Math.abs(vy3 - outY) <= colorTol) {
			rSum += (vc3 >> 16) & 0xFF;
			gSum += (vc3 >> 8) & 0xFF;
			bSum += vc3 & 0xFF;
			int bl = (vc3 >>> 24) & 0xF;
			int sl = (vc3 >>> 28) & 0xF;
			if (bl > maxBlock) maxBlock = bl;
			if (sl > maxSky) maxSky = sl;
			cCount++;
		}

		int avgRgb = cCount > 0
			? (((rSum / cCount) << 16) | ((gSum / cCount) << 8) | (bSum / cCount))
			: (vc1 & 0xFFFFFF);
		int outCL = packColorLight(avgRgb, maxBlock, maxSky);
		return (((long) (short) outY) << 32) | (outCL & 0xFFFFFFFFL);
	}

	private static byte pickMedianMaterial(
		final short outY,
		final short y0, final byte m0,
		final short y1, final byte m1,
		final short y2, final byte m2,
		final short y3, final byte m3
	) {
		final int d0 = y0 != EMPTY_Y ? Math.abs(y0 - outY) : 100000;
		final int d1 = y1 != EMPTY_Y ? Math.abs(y1 - outY) : 100000;
		final int d2 = y2 != EMPTY_Y ? Math.abs(y2 - outY) : 100000;
		final int d3 = y3 != EMPTY_Y ? Math.abs(y3 - outY) : 100000;
		int minD = d0;
		if (d1 < minD) minD = d1;
		if (d2 < minD) minD = d2;
		if (d3 < minD) minD = d3;
		if (minD >= 100000) {
			return WebLodMaterials.MAT_NONE;
		}
		final int tol = minD + 1;

		int bestScore = Integer.MIN_VALUE;
		byte bestMat = WebLodMaterials.MAT_NONE;
		if (d0 <= tol) {
			int votes = 1;
			if (m0 != WebLodMaterials.MAT_NONE) {
				if (d1 <= tol && m1 == m0) votes++;
				if (d2 <= tol && m2 == m0) votes++;
				if (d3 <= tol && m3 == m0) votes++;
			}
			int score = (votes << 10) + (m0 != WebLodMaterials.MAT_NONE ? 256 : 0) - d0;
			if (score > bestScore) { bestScore = score; bestMat = m0; }
		}
		if (d1 <= tol) {
			int votes = 1;
			if (m1 != WebLodMaterials.MAT_NONE) {
				if (d0 <= tol && m0 == m1) votes++;
				if (d2 <= tol && m2 == m1) votes++;
				if (d3 <= tol && m3 == m1) votes++;
			}
			int score = (votes << 10) + (m1 != WebLodMaterials.MAT_NONE ? 256 : 0) - d1;
			if (score > bestScore) { bestScore = score; bestMat = m1; }
		}
		if (d2 <= tol) {
			int votes = 1;
			if (m2 != WebLodMaterials.MAT_NONE) {
				if (d0 <= tol && m0 == m2) votes++;
				if (d1 <= tol && m1 == m2) votes++;
				if (d3 <= tol && m3 == m2) votes++;
			}
			int score = (votes << 10) + (m2 != WebLodMaterials.MAT_NONE ? 256 : 0) - d2;
			if (score > bestScore) { bestScore = score; bestMat = m2; }
		}
		if (d3 <= tol) {
			int votes = 1;
			if (m3 != WebLodMaterials.MAT_NONE) {
				if (d0 <= tol && m0 == m3) votes++;
				if (d1 <= tol && m1 == m3) votes++;
				if (d2 <= tol && m2 == m3) votes++;
			}
			int score = (votes << 10) + (m3 != WebLodMaterials.MAT_NONE ? 256 : 0) - d3;
			if (score > bestScore) { bestScore = score; bestMat = m3; }
		}
		return bestMat;
	}

	/**
	 * Spike-immune zero-allocation 2x2 water merger for Mip 1..4 downsampling.
	 *
	 * <p>Requires at least 2 valid water sub-cells ({@code n >= 2}), picks the lower-median water
	 * surface (never {@code wMaxY}), and drops water whenever {@code outWY <= mergedSolid}. This
	 * preserves oceans, rivers, and lakes at exact sea/river level while completely preventing
	 * isolated 1-block mountain cliff springs or waterfalls from bloating into wide water towers.
	 *
	 * @return packed {@code ((long) outWY << 32) | (outWCL & 0xFFFFFFFFL)}
	 */
	static long merge4WaterLowerMedian(
		final short w0, final int c0,
		final short w1, final int c1,
		final short w2, final int c2,
		final short w3, final int c3,
		final short mergedSolid
	) {
		int vy0 = 0, vc0 = 0;
		int vy1 = 0, vc1 = 0;
		int vy2 = 0, vc2 = 0;
		int vy3 = 0, vc3 = 0;
		int n = 0;

		if (w0 != EMPTY_Y) { vy0 = w0; vc0 = c0; n = 1; }
		if (w1 != EMPTY_Y) {
			if (n == 0) { vy0 = w1; vc0 = c1; } else { vy1 = w1; vc1 = c1; }
			n++;
		}
		if (w2 != EMPTY_Y) {
			if (n == 0) { vy0 = w2; vc0 = c2; }
			else if (n == 1) { vy1 = w2; vc1 = c2; }
			else { vy2 = w2; vc2 = c2; }
			n++;
		}
		if (w3 != EMPTY_Y) {
			if (n == 0) { vy0 = w3; vc0 = c3; }
			else if (n == 1) { vy1 = w3; vc1 = c3; }
			else if (n == 2) { vy2 = w3; vc2 = c3; }
			else { vy3 = w3; vc3 = c3; }
			n++;
		}

		// Drop isolated 1-cell springs/waterfalls so they never bloat across Mip 1..4
		if (n < 2) {
			return ((long) EMPTY_Y) << 32;
		}

		int outWY;
		if (n == 2) {
			if (vy0 > vy1) { int ty = vy0; vy0 = vy1; vy1 = ty; int tc = vc0; vc0 = vc1; vc1 = tc; }
			outWY = (vy1 - vy0 <= 2) ? ((vy0 + vy1) >> 1) : vy0;
		} else if (n == 3) {
			if (vy0 > vy1) { int ty = vy0; vy0 = vy1; vy1 = ty; int tc = vc0; vc0 = vc1; vc1 = tc; }
			if (vy1 > vy2) { int ty = vy1; vy1 = vy2; vy2 = ty; int tc = vc1; vc1 = vc2; vc2 = tc; }
			if (vy0 > vy1) { int ty = vy0; vy0 = vy1; vy1 = ty; int tc = vc0; vc0 = vc1; vc1 = tc; }
			outWY = vy1;
		} else {
			if (vy0 > vy1) { int ty = vy0; vy0 = vy1; vy1 = ty; int tc = vc0; vc0 = vc1; vc1 = tc; }
			if (vy2 > vy3) { int ty = vy2; vy2 = vy3; vy3 = ty; int tc = vc2; vc2 = vc3; vc3 = tc; }
			if (vy0 > vy2) { int ty = vy0; vy0 = vy2; vy2 = ty; int tc = vc0; vc0 = vc2; vc2 = tc; }
			if (vy1 > vy3) { int ty = vy1; vy1 = vy3; vy3 = ty; int tc = vc1; vc1 = vc3; vc3 = tc; }
			if (vy1 > vy2) { int ty = vy1; vy1 = vy2; vy2 = ty; int tc = vc1; vc1 = vc2; vc2 = tc; }
			outWY = (vy2 - vy1 <= 2) ? ((vy1 + vy2) >> 1) : vy1;
		}

		if (mergedSolid != EMPTY_Y && outWY <= mergedSolid) {
			return ((long) EMPTY_Y) << 32;
		}

		int wr = 0, wg = 0, wb = 0, wCount = 0, wSky = 0, wBlk = 0;
		if (Math.abs(vy0 - outWY) <= 2) {
			wr += (vc0 >> 16) & 0xFF; wg += (vc0 >> 8) & 0xFF; wb += vc0 & 0xFF;
			int bl = (vc0 >>> 24) & 0xF; int sl = (vc0 >>> 28) & 0xF;
			if (bl > wBlk) wBlk = bl; if (sl > wSky) wSky = sl;
			wCount++;
		}
		if (Math.abs(vy1 - outWY) <= 2) {
			wr += (vc1 >> 16) & 0xFF; wg += (vc1 >> 8) & 0xFF; wb += vc1 & 0xFF;
			int bl = (vc1 >>> 24) & 0xF; int sl = (vc1 >>> 28) & 0xF;
			if (bl > wBlk) wBlk = bl; if (sl > wSky) wSky = sl;
			wCount++;
		}
		if (n >= 3 && Math.abs(vy2 - outWY) <= 2) {
			wr += (vc2 >> 16) & 0xFF; wg += (vc2 >> 8) & 0xFF; wb += vc2 & 0xFF;
			int bl = (vc2 >>> 24) & 0xF; int sl = (vc2 >>> 28) & 0xF;
			if (bl > wBlk) wBlk = bl; if (sl > wSky) wSky = sl;
			wCount++;
		}
		if (n == 4 && Math.abs(vy3 - outWY) <= 2) {
			wr += (vc3 >> 16) & 0xFF; wg += (vc3 >> 8) & 0xFF; wb += vc3 & 0xFF;
			int bl = (vc3 >>> 24) & 0xF; int sl = (vc3 >>> 28) & 0xF;
			if (bl > wBlk) wBlk = bl; if (sl > wSky) wSky = sl;
			wCount++;
		}
		int avgWRgb = wCount > 0
			? (((wr / wCount) << 16) | ((wg / wCount) << 8) | (wb / wCount))
			: (vc0 & 0xFFFFFF);
		int outCL = packColorLight(avgWRgb, wBlk, wSky);
		return (((long) (short) outWY) << 32) | (outCL & 0xFFFFFFFFL);
	}

	/**
	 * Downsamples an {@code srcDim x srcDim} grid into {@code (srcDim/2) x (srcDim/2)} with zero
	 * allocations using spike-immune median height and median-band color/material averaging.
	 */
	private static void downsample2x2(
		final int srcDim,
		final short[] srcSY,
		final int[] srcSCL,
		final @Nullable byte[] srcSMat,
		final @Nullable short[] srcWY,
		final @Nullable int[] srcWCL,
		final short[] dstSY,
		final int[] dstSCL,
		final @Nullable byte[] dstSMat,
		final @Nullable short[] dstWY,
		final @Nullable int[] dstWCL
	) {
		final int dstDim = srcDim >>> 1;
		final boolean doMat = srcSMat != null && dstSMat != null;
		final boolean doWater = srcWY != null && srcWCL != null && dstWY != null && dstWCL != null;

		for (int dz = 0; dz < dstDim; dz++) {
			final int sz0 = (dz << 1) * srcDim;
			final int sz1 = sz0 + srcDim;
			final int dstRow = dz * dstDim;
			for (int dx = 0; dx < dstDim; dx++) {
				final int sx0 = dx << 1;
				final int i0 = sz0 + sx0;
				final int i1 = i0 + 1;
				final int i2 = sz1 + sx0;
				final int i3 = i2 + 1;

				final int dstIdx = dstRow + dx;
				final long packed = merge4SolidMedian(
					srcSY[i0], srcSCL[i0],
					srcSY[i1], srcSCL[i1],
					srcSY[i2], srcSCL[i2],
					srcSY[i3], srcSCL[i3]
				);
				final short outY = (short) (packed >>> 32);
				dstSY[dstIdx] = outY;
				dstSCL[dstIdx] = (int) packed;

				if (doMat) {
					dstSMat[dstIdx] = outY == EMPTY_Y
						? WebLodMaterials.MAT_NONE
						: pickMedianMaterial(
							outY,
							srcSY[i0], srcSMat[i0],
							srcSY[i1], srcSMat[i1],
							srcSY[i2], srcSMat[i2],
							srcSY[i3], srcSMat[i3]
						);
				}

				if (doWater) {
					final short w0 = srcWY[i0];
					final short w1 = srcWY[i1];
					final short w2 = srcWY[i2];
					final short w3 = srcWY[i3];
					if (w0 == EMPTY_Y && w1 == EMPTY_Y && w2 == EMPTY_Y && w3 == EMPTY_Y) {
						dstWY[dstIdx] = EMPTY_Y;
						dstWCL[dstIdx] = 0;
					} else {
						final long wPacked = merge4WaterLowerMedian(
							w0, srcWCL[i0],
							w1, srcWCL[i1],
							w2, srcWCL[i2],
							w3, srcWCL[i3],
							outY
						);
						dstWY[dstIdx] = (short) (wPacked >>> 32);
						dstWCL[dstIdx] = (int) wPacked;
					}
				}
			}
		}
	}
}
