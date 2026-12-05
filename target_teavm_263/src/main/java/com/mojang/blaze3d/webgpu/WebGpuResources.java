// minecraft-web by chiikabu (https://github.com/chiikabu)

package com.mojang.blaze3d.webgpu;

import com.mojang.renderpearl.api.GpuFormat;
import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.buffers.GpuBufferSlice;
import com.mojang.renderpearl.api.commands.GpuFence;
import com.mojang.renderpearl.api.commands.GpuQueryPool;
import com.mojang.renderpearl.api.textures.AddressMode;
import com.mojang.renderpearl.api.textures.FilterMode;
import com.mojang.renderpearl.api.textures.GpuSampler;
import com.mojang.renderpearl.api.textures.GpuTexture;
import com.mojang.renderpearl.api.textures.GpuTextureView;
import com.mojang.renderpearl.backend.common.BaseGpuBuffer;
import com.mojang.renderpearl.backend.common.BaseGpuTexture;
import com.mojang.renderpearl.backend.common.BaseGpuTextureView;
import java.nio.ByteBuffer;
import java.util.OptionalDouble;
import java.util.OptionalLong;
import org.jspecify.annotations.Nullable;
import org.teavm.jso.JSObject;

final class WebGpuIds {
	private static int next = 1;
	static int closeGeneration;
	static int closeGenBuffer;
	static int closeGenView;
	static int closeGenSampler;
	static int packCloseGeneration;

	static int next() {
		return next++;
	}

	private WebGpuIds() {
	}
}

final class WebGpuTexture extends BaseGpuTexture {
	final JSObject handle;
	final int id = WebGpuIds.next();
	final String wgpuFormat;
	boolean boundInGroup;
	boolean boundInPackGroup;
	boolean pendingClear;
	boolean pendingClearIsDepth;
	float clearR;
	float clearG;
	float clearB;
	float clearA;
	float clearDepth;
	private int jsId;
	private boolean closed;

	WebGpuTexture(int usage, String label, GpuFormat format, int width, int height, int depth, int mips, JSObject handle, String wgpuFormat) {
		super(usage, label, format, width, height, depth, mips);
		this.handle = handle;
		this.wgpuFormat = wgpuFormat;
	}

	int jsId() {
		if (jsId == 0 && handle != null && !closed) {
			jsId = WebGpuNatives.put(handle);
		}
		return jsId;
	}

	boolean isCube() {
		return (usage() & GpuTexture.USAGE_CUBEMAP_COMPATIBLE) != 0 && getDepthOrLayers() == 6;
	}

	@Override
	public void close() {
		if (!closed) {
			closed = true;
			pendingClear = false;
			if (boundInGroup) {
				WebGpuIds.closeGeneration++;
				WebGpuIds.closeGenView++;
			}
			if (boundInPackGroup) {
				WebGpuIds.packCloseGeneration++;
			}
			if (jsId != 0) {
				WebGpuNatives.dropLater(jsId);
				jsId = 0;
			}
			WebGpuNatives.destroy(handle);
		}
	}

	@Override
	public boolean isClosed() {
		return closed;
	}
}

final class WebGpuTextureView extends BaseGpuTextureView {
	final JSObject handle;
	private JSObject attachmentHandle;
	final int id = WebGpuIds.next();
	final WebGpuTexture tex;
	boolean boundInGroup;
	boolean boundInPackGroup;
	private int jsId;
	private boolean closed;

	WebGpuTextureView(WebGpuTexture texture, int baseMip, int mips) {
		super(texture, baseMip, mips);
		this.tex = texture;
		this.handle = WebGpuNatives.createView(texture.handle, baseMip, mips, texture.isCube() ? "cube" : "2d");
	}

	int jsId() {
		if (jsId == 0 && handle != null && !closed) {
			jsId = WebGpuNatives.put(handle);
		}
		return jsId;
	}

	JSObject attachmentHandle() {
		if (attachmentHandle == null) {
			attachmentHandle = (mipLevels() == 1 && !tex.isCube())
				? handle
				: WebGpuNatives.createView(tex.handle, baseMipLevel(), 1, "2d");
		}
		return attachmentHandle;
	}

	@Override
	public void close() {
		if (!closed) {
			closed = true;
			attachmentHandle = null;
			if (boundInGroup) {
				WebGpuIds.closeGeneration++;
				WebGpuIds.closeGenView++;
			}
			if (boundInPackGroup) {
				WebGpuIds.packCloseGeneration++;
			}
			if (jsId != 0) {
				WebGpuNatives.dropLater(jsId);
				jsId = 0;
			}
		}
	}

	@Override
	public boolean isClosed() {
		return closed || tex.isClosed();
	}
}

final class WebGpuBuffer extends BaseGpuBuffer {
	private static final Runnable NOOP = () -> {};
	private static final int MAP_SCRATCH_MAX = 262_144;
	private static long mapScratchPtr;
	private static int mapScratchCap;
	private static boolean mapScratchInUse;

	static void releaseMapScratch() {
		if (mapScratchPtr != 0L && !mapScratchInUse) {
			org.lwjgl.system.MemoryUtil.nmemFree(mapScratchPtr);
			mapScratchPtr = 0L;
			mapScratchCap = 0;
		}
	}

	private static long acquireMapScratch(int len) {
		if (mapScratchPtr == 0L || mapScratchCap < len) {
			if (mapScratchPtr != 0L) {
				org.lwjgl.system.MemoryUtil.nmemFree(mapScratchPtr);
			}
			int cap = Math.max(4096, Math.min(MAP_SCRATCH_MAX, (len + 4095) & ~4095));
			mapScratchPtr = org.lwjgl.system.MemoryUtil.nmemAlloc(cap);
			mapScratchCap = cap;
		}
		mapScratchInUse = true;
		return mapScratchPtr;
	}

	private static final class ScratchUnmap implements Runnable {
		WebGpuBuffer buf;
		int off;
		int len;
		long ptr;
		boolean done = true;

		void reset(WebGpuBuffer buf, int off, int len, long ptr) {
			this.buf = buf;
			this.off = off;
			this.len = len;
			this.ptr = ptr;
			this.done = false;
		}

		@Override
		public void run() {
			if (done) {
				return;
			}
			done = true;
			WebGpuBuffer b = this.buf;
			this.buf = null;
			try {
				if (b != null && !b.closed && b.handle != null) {
					WebGpuDevice.uploadLinear(b, off, ptr, len);
				}
			} finally {
				mapScratchInUse = false;
			}
		}
	}

	private static final ScratchUnmap SHARED_SCRATCH_UNMAP = new ScratchUnmap();

	private final class MapUnmap implements Runnable {
		int mode;
		int start;
		int end;
		boolean stage;
		boolean holdsCachedView;
		boolean inUse;

		@Override
		public void run() {
			if (!inUse) {
				return;
			}
			inUse = false;
			if (holdsCachedView) {
				holdsCachedView = false;
				cachedMapInUse = false;
			}
			if (!closed) {
				if (mode == 1) {
					WebGpuDevice.finishMapWrite(WebGpuBuffer.this, start, end, stage);
				} else if (mode == 2) {
					WebGpuDevice.uploadLinear(WebGpuBuffer.this, start, cpu + start, end);
				} else if (mode == 3 && shadow != null) {
					WebGpuDevice.upload(WebGpuBuffer.this, start, shadow, start, end);
				}
			}
		}
	}

	@Nullable
	final JSObject handle;
	final int id = WebGpuIds.next();
	final int jsId;
	final boolean owned;
	final boolean coalesceWrites;
	byte[] shadow;
	long cpu;
	int dirtyLo = Integer.MAX_VALUE;
	int dirtyHi;
	boolean dirtyQueued;
	int lastReadFrame = -1;
	int stagedFrame = -1;
	int writeGen;
	boolean boundInGroup;
	boolean boundInPackGroup;
	private boolean closed;
	private GpuBufferSlice cachedMapSlice;
	private long cachedSliceOff = -1L;
	private long cachedSliceLen;
	private ByteBuffer cachedMapView;
	private int cachedMapOff = -1;
	private int cachedMapLen;
	private boolean cachedMapInUse;
	private MapUnmap cachedUnmap;

	WebGpuBuffer(int usage, long size, @Nullable JSObject handle, boolean owned, byte[] shadow) {
		this(usage, size, handle, owned, shadow, false);
	}

	WebGpuBuffer(int usage, long size, @Nullable JSObject handle, boolean owned, byte[] shadow, boolean coalesceWrites) {
		super(usage, size);
		this.handle = handle;
		this.jsId = handle == null ? 0 : WebGpuNatives.put(handle);
		this.owned = owned;
		this.shadow = shadow;
		this.coalesceWrites = coalesceWrites;
	}

	boolean isDirty() {
		return dirtyLo < dirtyHi;
	}

	boolean overlapsDirty(int start, int end) {
		return dirtyLo < dirtyHi && start < dirtyHi && end > dirtyLo;
	}

	void flushDirtyNow() {
		int lo = dirtyLo;
		int hi = dirtyHi;
		dirtyLo = Integer.MAX_VALUE;
		dirtyHi = 0;
		if (lo >= hi || handle == null) {
			return;
		}
		int len = hi - lo;
		if (cpu != 0) {
			WebGpuNatives.writeBufferMem(handle, lo, (int) (cpu + lo), len);
		} else if (shadow != null) {
			WebGpuNatives.writeBuffer(handle, lo, WebGpuDevice.toJs(shadow, lo, len));
		}
	}

	byte[] shadow() {
		if (shadow == null) {
			shadow = new byte[((int) size() + 3) & ~3];
		}
		return shadow;
	}

	boolean mirrored() {
		return cpu != 0 || shadow != null;
	}

	long mirror() {
		if (cpu == 0) {
			cpu = org.lwjgl.system.MemoryUtil.nmemCalloc(Math.max(4, ((int) size() + 3) & ~3), 1);
		}
		return cpu;
	}

	ByteBuffer cpuView(int off, int len) {
		if (cpu != 0 || org.lwjgl.system.MemoryUtil.LINEAR) {
			return org.lwjgl.system.MemoryUtil.memByteBuffer(mirror() + off, len);
		}
		return ByteBuffer.wrap(shadow(), off, len).slice().order(java.nio.ByteOrder.LITTLE_ENDIAN);
	}

	private GpuBufferSlice cachedSlice(long offset, long length) {
		GpuBufferSlice s = cachedMapSlice;
		if (s != null && cachedSliceOff == offset && cachedSliceLen == length) {
			return s;
		}
		s = slice(offset, length);
		cachedMapSlice = s;
		cachedSliceOff = offset;
		cachedSliceLen = length;
		return s;
	}

	private ByteBuffer acquireCachedCpuView(int off, int len) {
		if (!cachedMapInUse && (cpu != 0 || shadow != null)) {
			ByteBuffer v = cachedMapView;
			if (v != null && cachedMapOff == off && cachedMapLen == len) {
				v.clear().order(java.nio.ByteOrder.LITTLE_ENDIAN);
				cachedMapInUse = true;
				return v;
			}
			v = cpuView(off, len);
			cachedMapView = v;
			cachedMapOff = off;
			cachedMapLen = len;
			cachedMapInUse = true;
			return v;
		}
		return cpuView(off, len);
	}

	private MapUnmap tryAcquireUnmap(int mode, int start, int end, boolean stage, boolean holdsCachedView) {
		MapUnmap u = cachedUnmap;
		if (u == null) {
			u = new MapUnmap();
			cachedUnmap = u;
		}
		if (u.inUse) {
			return null;
		}
		u.mode = mode;
		u.start = start;
		u.end = end;
		u.stage = stage;
		u.holdsCachedView = holdsCachedView;
		u.inUse = true;
		return u;
	}

	@Override
	public boolean isClosed() {
		return closed;
	}

	@Override
	public void close() {
		if (!closed) {
			if (dirtyLo < dirtyHi && handle != null) {
				flushDirtyNow();
			}
			closed = true;
			cachedMapSlice = null;
			cachedMapView = null;
			cachedMapInUse = false;
			if (cachedUnmap != null) {
				cachedUnmap.inUse = false;
				cachedUnmap.holdsCachedView = false;
			}
			if (boundInGroup) {
				WebGpuIds.closeGeneration++;
				WebGpuIds.closeGenBuffer++;
			}
			if (boundInPackGroup) {
				WebGpuIds.packCloseGeneration++;
			}
			if (jsId != 0) {
				WebGpuNatives.dropLater(jsId);
			}
			if (owned) {
				if (handle != null) {
					WebGpuNatives.destroy(handle);
				}
				if (cpu != 0) {
					org.lwjgl.system.MemoryUtil.nmemFree(cpu);
					cpu = 0;
				}
				shadow = null;
			}
		}
	}

	@Override
	public GpuBufferSlice.MappedView map(long offset, long length, boolean read, boolean write) {
		int off = (int) offset;
		int len = (int) length;
		if (read) {
			if (write && handle != null && coalesceWrites) {
				int start = off & ~3;
				int end = (off + len + 3) & ~3;
				boolean stage = WebGpuDevice.prepareMapWrite(this, start, end);
				boolean canCacheView = !cachedMapInUse && (cpu != 0 || shadow != null);
				MapUnmap u = tryAcquireUnmap(1, start, end, stage, canCacheView);
				if (u != null) {
					ByteBuffer view = canCacheView ? acquireCachedCpuView(off, len) : cpuView(off, len);
					return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, u);
				}
				ByteBuffer view = cpuView(off, len);
				return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, () -> {
					if (!closed) {
						WebGpuDevice.finishMapWrite(this, start, end, stage);
					}
				});
			}
			ByteBuffer view = cpuView(off, len);
			return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, () -> {
				if (write && !closed && handle != null) {
					WebGpuDevice.write(this, off, cpuView(off, len));
				}
			});
		}
		if (cpu != 0) {
			if (handle == null) {
				return new GpuBufferSlice.MappedView(cachedSlice(offset, length), cpuView(off, len), NOOP);
			}
			if (coalesceWrites) {
				int start = off & ~3;
				int end = (off + len + 3) & ~3;
				boolean stage = WebGpuDevice.prepareMapWrite(this, start, end);
				boolean canCacheView = !cachedMapInUse;
				MapUnmap u = tryAcquireUnmap(1, start, end, stage, canCacheView);
				if (u != null) {
					ByteBuffer view = canCacheView ? acquireCachedCpuView(off, len) : cpuView(off, len);
					return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, u);
				}
				return new GpuBufferSlice.MappedView(cachedSlice(offset, length), cpuView(off, len), () -> {
					if (!closed) {
						WebGpuDevice.finishMapWrite(this, start, end, stage);
					}
				});
			}
			boolean canCacheView = !cachedMapInUse;
			MapUnmap u = tryAcquireUnmap(2, off, len, false, canCacheView);
			if (u != null) {
				ByteBuffer view = canCacheView ? acquireCachedCpuView(off, len) : cpuView(off, len);
				return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, u);
			}
			return new GpuBufferSlice.MappedView(cachedSlice(offset, length), cpuView(off, len), () -> {
				if (!closed) {
					WebGpuDevice.uploadLinear(this, off, cpu + off, len);
				}
			});
		}
		if (org.lwjgl.system.MemoryUtil.LINEAR) {
			if (!mapScratchInUse && len > 0 && len <= MAP_SCRATCH_MAX) {
				long scratch = acquireMapScratch(len);
				SHARED_SCRATCH_UNMAP.reset(this, off, len, scratch);
				return new GpuBufferSlice.MappedView(
					cachedSlice(offset, length),
					org.lwjgl.system.MemoryUtil.memByteBuffer(scratch, len),
					SHARED_SCRATCH_UNMAP
				);
			}
			long tmp = org.lwjgl.system.MemoryUtil.nmemAlloc(len);
			return new GpuBufferSlice.MappedView(cachedSlice(offset, length), org.lwjgl.system.MemoryUtil.memByteBuffer(tmp, len), () -> {
				if (!closed && handle != null) {
					WebGpuDevice.uploadLinear(this, off, tmp, len);
				}
				org.lwjgl.system.MemoryUtil.nmemFree(tmp);
			});
		}
		if (shadow != null) {
			if (handle == null) {
				ByteBuffer view = ByteBuffer.wrap(shadow, off, len).slice().order(java.nio.ByteOrder.LITTLE_ENDIAN);
				return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, NOOP);
			}
			if (coalesceWrites) {
				int start = off & ~3;
				int end = (off + len + 3) & ~3;
				boolean stage = WebGpuDevice.prepareMapWrite(this, start, end);
				boolean canCacheView = !cachedMapInUse;
				MapUnmap u = tryAcquireUnmap(1, start, end, stage, canCacheView);
				if (u != null) {
					ByteBuffer view = canCacheView ? acquireCachedCpuView(off, len) : cpuView(off, len);
					return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, u);
				}
				ByteBuffer view = ByteBuffer.wrap(shadow, off, len).slice().order(java.nio.ByteOrder.LITTLE_ENDIAN);
				return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, () -> {
					if (!closed) {
						WebGpuDevice.finishMapWrite(this, start, end, stage);
					}
				});
			}
			boolean canCacheView = !cachedMapInUse;
			MapUnmap u = tryAcquireUnmap(3, off, len, false, canCacheView);
			if (u != null) {
				ByteBuffer view = canCacheView ? acquireCachedCpuView(off, len) : cpuView(off, len);
				return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, u);
			}
			ByteBuffer view = ByteBuffer.wrap(shadow, off, len).slice().order(java.nio.ByteOrder.LITTLE_ENDIAN);
			return new GpuBufferSlice.MappedView(cachedSlice(offset, length), view, () -> {
				if (!closed) {
					WebGpuDevice.upload(this, off, shadow, off, len);
				}
			});
		}
		byte[] data = new byte[len];
		return new GpuBufferSlice.MappedView(cachedSlice(offset, length), ByteBuffer.wrap(data).order(java.nio.ByteOrder.LITTLE_ENDIAN), () -> {
			if (!closed && handle != null) {
				WebGpuDevice.upload(this, off, data, 0, len);
			}
		});
	}
}

final class WebGpuSampler implements GpuSampler {
	final JSObject handle;
	final int id = WebGpuIds.next();
	private final AddressMode u;
	private final AddressMode v;
	private final FilterMode min;
	private final FilterMode mag;
	private final int aniso;
	private final OptionalDouble lod;
	final boolean filtering;
	boolean boundInGroup;
	boolean boundInPackGroup;
	private int jsId;
	private boolean closed;

	WebGpuSampler(AddressMode u, AddressMode v, FilterMode min, FilterMode mag, int aniso, OptionalDouble lod) {
		this.u = u;
		this.v = v;
		this.min = min;
		this.mag = mag;
		this.aniso = aniso;
		this.lod = lod;
		this.filtering = min == FilterMode.LINEAR || mag == FilterMode.LINEAR;
		this.handle = WebGpuNatives.createSampler(
			address(u), address(v), filter(mag), filter(min), aniso, lod.isPresent(), lod.isPresent() ? (float) lod.getAsDouble() : 0f
		);
	}

	int jsId() {
		if (jsId == 0 && handle != null && !closed) {
			jsId = WebGpuNatives.put(handle);
		}
		return jsId;
	}

	private static String address(AddressMode mode) {
		return mode == AddressMode.REPEAT ? "repeat" : "clamp-to-edge";
	}

	private static String filter(FilterMode mode) {
		return mode == FilterMode.LINEAR ? "linear" : "nearest";
	}

	@Override
	public AddressMode getAddressModeU() {
		return u;
	}

	@Override
	public AddressMode getAddressModeV() {
		return v;
	}

	@Override
	public FilterMode getMinFilter() {
		return min;
	}

	@Override
	public FilterMode getMagFilter() {
		return mag;
	}

	@Override
	public int getMaxAnisotropy() {
		return aniso;
	}

	@Override
	public OptionalDouble getMaxLod() {
		return lod;
	}

	@Override
	public boolean isClosed() {
		return closed;
	}

	@Override
	public void close() {
		if (!closed) {
			closed = true;
			if (boundInGroup) {
				WebGpuIds.closeGeneration++;
				WebGpuIds.closeGenSampler++;
			}
			if (boundInPackGroup) {
				WebGpuIds.packCloseGeneration++;
			}
			if (jsId != 0) {
				WebGpuNatives.dropLater(jsId);
				jsId = 0;
			}
		}
	}
}

final class WebGpuFence implements GpuFence {
	@Override
	public void close() {
	}

	@Override
	public boolean awaitCompletion(long timeoutNS) {
		return true;
	}
}

final class WebGpuQueryPool implements GpuQueryPool {
	private final int size;

	WebGpuQueryPool(int size) {
		this.size = size;
	}

	@Override
	public int size() {
		return size;
	}

	@Override
	public OptionalLong getValue(int index) {
		return OptionalLong.empty();
	}

	@Override
	public OptionalLong[] getValues(int index, int count) {
		OptionalLong[] out = new OptionalLong[count];
		for (int i = 0; i < count; i++) {
			out[i] = OptionalLong.empty();
		}
		return out;
	}

	@Override
	public void close() {
	}
}
