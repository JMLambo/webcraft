// minecraft-web by chiikabu (https://github.com/chiikabu)

package com.mojang.blaze3d.webgpu;

import com.mojang.renderpearl.api.buffers.GpuBuffer;
import com.mojang.renderpearl.api.textures.GpuTexture;
import com.mojang.renderpearl.api.textures.GpuTextureView;
import java.nio.ByteBuffer;
import java.util.function.Consumer;
import java.util.function.IntConsumer;
import org.lwjgl.system.MemoryUtil;

public final class WebGpuPackBridge {
	private static final int CLEAR_BATCH_MAX = 8;
	private static final int CLEAR_BATCH_ENTRY_BYTES = 20;
	private static ByteBuffer clearBatchBuf;
	private static long clearBatchAddr;

	public interface WorldHook {
		boolean isActive();

		default int stateVersion() {
			return 0;
		}

		int overridePipelineHandle(
			Object renderPass,
			Object vanillaBackendPipeline,
			int vanillaPipeId,
			int[] vanillaTexHandles,
			int[] vanillaSampHandles,
			int[] vanillaUboHandles,
			int[] vanillaUboOffsets,
			int[] vanillaUboSizes,
			int[] outResult
		);

		void onPassClosing(Object renderPass);

		default void onBeforeSubmit() {
		}
	}

	static WorldHook worldHook;

	private WebGpuPackBridge() {
	}

	public static int closeGeneration() {
		return WebGpuIds.closeGeneration;
	}

	public static int packCloseGeneration() {
		return WebGpuIds.packCloseGeneration;
	}

	public static boolean handleAlive(int handle) {
		return handle > 0 && isLive() && WebGpuNatives.packHandleAlive(handle);
	}

	public static void flushEncoder() {
		if (isLive()) {
			WebGpuCommandEncoder enc = WebGpuDevice.current.encoder;
			enc.endActivePhysicalPass();
			enc.flushPendingClears();
			WebGpuNatives.flushEncoder();
		}
	}

	static boolean hasActiveWorldHook() {
		WorldHook hook = worldHook;
		return hook != null && hook.isActive();
	}

	static void notifyBeforeSubmit() {
		WorldHook hook = worldHook;
		if (hook != null) {
			hook.onBeforeSubmit();
		}
	}

	private static long ensureClearBatchAddr() {
		if (clearBatchAddr == 0L) {
			clearBatchBuf = MemoryUtil.memAlloc(CLEAR_BATCH_MAX * CLEAR_BATCH_ENTRY_BYTES);
			clearBatchAddr = MemoryUtil.memAddress(clearBatchBuf);
		}
		return clearBatchAddr;
	}

	public static boolean isLive() {
		return WebGpuBackend.live() && WebGpuDevice.current != null;
	}

	public static void setWorldHook(WorldHook hook) {
		worldHook = hook;
	}

	public static boolean hasFeature(String name) {
		return isLive() && name != null && WebGpuNatives.hasFeature(name);
	}

	public static int limit(String name, int fallback) {
		return isLive() && name != null ? WebGpuNatives.packLimit(name, fallback) : fallback;
	}

	public static int textureHandle(GpuTexture tex) {
		return tex instanceof WebGpuTexture t && !t.isClosed() ? t.jsId() : 0;
	}

	public static int textureViewHandle(GpuTextureView view) {
		return view instanceof WebGpuTextureView v && !v.isClosed() ? v.jsId() : 0;
	}

	public static int bufferHandle(GpuBuffer buf) {
		return buf instanceof WebGpuBuffer b && !b.isClosed() ? b.jsId : 0;
	}

	public static String pipelineLocation(Object backendPipeline) {
		return backendPipeline instanceof WebGpuPipeline p ? p.label : "";
	}

	public static String pipelineVertexLayoutJson(Object backendPipeline) {
		return backendPipeline instanceof WebGpuPipeline p ? p.vertexLayoutJson() : "[]";
	}

	public static boolean pipelineBlendEnabled(Object backendPipeline) {
		return backendPipeline instanceof WebGpuPipeline p && p.blendEnabled;
	}

	public static String[] pipelineBlendFactors(Object backendPipeline) {
		return backendPipeline instanceof WebGpuPipeline p ? p.blendFactors : null;
	}

	public static String renderPassLabel(Object renderPass) {
		return renderPass instanceof WebGpuRenderPass rp && rp.passLabel != null ? rp.passLabel : "";
	}

	public static boolean pipelineCullEnabled(Object backendPipeline) {
		return backendPipeline instanceof WebGpuPipeline p && p.info.cull();
	}

	public static boolean pipelineDepthWrite(Object backendPipeline) {
		if (!(backendPipeline instanceof WebGpuPipeline p)) {
			return true;
		}
		com.mojang.renderpearl.api.pipeline.DepthStencilState ds = p.info.depthStencilState();
		return ds != null && ds.writeDepth();
	}

	public static String pipelineDepthCompare(Object backendPipeline) {
		if (!(backendPipeline instanceof WebGpuPipeline p)) {
			return "greater-equal";
		}
		com.mojang.renderpearl.api.pipeline.DepthStencilState ds = p.info.depthStencilState();
		return ds != null ? WebGpuPipeline.compare(ds.depthTest()) : "always";
	}

	public static int pipelineDepthBias(Object backendPipeline) {
		if (!(backendPipeline instanceof WebGpuPipeline p)) {
			return 0;
		}
		com.mojang.renderpearl.api.pipeline.DepthStencilState ds = p.info.depthStencilState();
		return ds != null ? (int) ds.depthBiasConstant() : 0;
	}

	public static float pipelineDepthSlope(Object backendPipeline) {
		if (!(backendPipeline instanceof WebGpuPipeline p)) {
			return 0.0F;
		}
		com.mojang.renderpearl.api.pipeline.DepthStencilState ds = p.info.depthStencilState();
		return ds != null ? ds.depthBiasScaleFactor() : 0.0F;
	}

	public static float pipelineDepthBiasSlope(Object backendPipeline) {
		return pipelineDepthSlope(backendPipeline);
	}

	public static int createBuffer(int size, int usage, String label) {
		if (!isLive() || size <= 0) {
			return 0;
		}
		return WebGpuNatives.packCreateBuffer(size, usage, label == null ? "pack-buf" : label);
	}

	public static int createTexture(int w, int h, int depthOrLayers, int mips, String format, int usage, String dim, String label) {
		if (!isLive() || w <= 0 || h <= 0 || format == null) {
			return 0;
		}
		return WebGpuNatives.packTexture(
			w, h, Math.max(1, depthOrLayers), Math.max(1, mips), format, usage,
			dim == null ? "2d" : dim, label == null ? "pack-tex" : label
		);
	}

	public static int createTextureView(int texHandle, String dim, String aspect, int baseMip, int mipCount) {
		if (!isLive() || texHandle <= 0) {
			return 0;
		}
		return WebGpuNatives.packTextureView(texHandle, dim == null ? "" : dim, aspect == null ? "" : aspect, baseMip, mipCount);
	}

	public static int createSampler(boolean linear, boolean repeat, boolean compareLessEqual, boolean mipLinear) {
		if (!isLive()) {
			return 0;
		}
		return WebGpuNatives.packSampler(linear, repeat, compareLessEqual, mipLinear);
	}

	public static void destroyHandle(int handle) {
		if (handle > 0 && WebGpuBackend.live()) {
			WebGpuNatives.destroyPackObj(handle);
		}
	}

	public static int createShaderModule(String wgsl, String label) {
		if (!isLive() || wgsl == null || wgsl.isEmpty()) {
			return 0;
		}
		return WebGpuNatives.packShaderModule(wgsl, label == null ? "pack-shader" : label);
	}

	public static int createBindGroupLayout(String specJson) {
		if (!isLive() || specJson == null || specJson.isEmpty()) {
			return 0;
		}
		return WebGpuNatives.packLayout(specJson);
	}

	public static int createBindGroup(int layoutHandle, String entriesJson) {
		if (!isLive() || layoutHandle <= 0 || entriesJson == null || entriesJson.isEmpty()) {
			return 0;
		}
		return WebGpuNatives.packBindGroup(layoutHandle, entriesJson);
	}

	public static int createBindGroupMem(int layoutHandle, long memAddr, int count) {
		if (!isLive() || layoutHandle <= 0 || memAddr == 0L || count <= 0) {
			return 0;
		}
		return WebGpuNatives.packBindGroupMem(layoutHandle, (int) memAddr, count);
	}

	public static void createPipelineAsync(
		String specJson, int vsMod, int fsMod, int layoutHandle, IntConsumer onReady, Consumer<String> onError
	) {
		if (!isLive()) {
			if (onError != null) {
				onError.accept("WebGPU device is not live");
			}
			return;
		}
		WebGpuNatives.packPipelineAsync(
			specJson == null ? "{}" : specJson,
			vsMod,
			fsMod,
			layoutHandle,
			pipeHandle -> {
				if (onReady != null) {
					onReady.accept(pipeHandle);
				}
			},
			msg -> {
				if (onError != null) {
					onError.accept(msg);
				}
			}
		);
	}

	public static void writeBufferMem(int bufHandle, int dstOffset, long memAddr, int byteLen) {
		if (!isLive() || bufHandle <= 0 || byteLen <= 0) {
			return;
		}
		WebGpuNatives.packWriteBufferMem(bufHandle, dstOffset, (int) memAddr, byteLen);
	}

	public static void writeTextureMem(int texHandle, long memAddr, int w, int h, int bytesPerRow) {
		if (!isLive() || texHandle <= 0 || w <= 0 || h <= 0 || bytesPerRow <= 0) {
			return;
		}
		WebGpuNatives.packWriteTextureData(texHandle, (int) memAddr, w, h, bytesPerRow);
	}

	public static void copyTexture(int srcTex, int dstTex, int w, int h) {
		if (!isLive() || srcTex <= 0 || dstTex <= 0 || w <= 0 || h <= 0) {
			return;
		}
		WebGpuCommandEncoder enc = WebGpuDevice.current.encoder;
		enc.endActivePhysicalPass();
		enc.flushPendingClears();
		WebGpuNatives.packCopyTexture(srcTex, dstTex, w, h);
		enc.countCopy();
	}

	public static void generateMipmaps(int texHandle, String format, int w, int h, int mipCount) {
		if (!isLive() || texHandle <= 0 || mipCount <= 1) {
			return;
		}
		WebGpuCommandEncoder enc = WebGpuDevice.current.encoder;
		enc.endActivePhysicalPass();
		enc.flushPendingClears();
		WebGpuNatives.packGenerateMipmaps(texHandle, format == null ? "" : format, w, h, mipCount);
		enc.countCopy();
	}

	public static void prepDepth(int srcDepthView, int dstDepthView, int dstColorView, int srcColorView, String dstColorFmt) {
		if (!isLive() || srcDepthView <= 0 || dstDepthView <= 0) {
			return;
		}
		WebGpuCommandEncoder enc = WebGpuDevice.current.encoder;
		enc.endActivePhysicalPass();
		enc.flushPendingClears();
		WebGpuNatives.packPrepDepth(srcDepthView, dstDepthView, dstColorView, srcColorView, dstColorFmt == null ? "" : dstColorFmt);
		enc.countCopy();
	}

	public static void fullscreenDrawViews(
		int pipeHandle, int bgHandle, int dynOff,
		int[] colorViews, int colorCount, int clearFlags,
		int depthView, int w, int h
	) {
		if (!isLive() || pipeHandle <= 0) {
			return;
		}
		int n = colorViews == null ? 0 : Math.min(Math.min(colorCount, colorViews.length), 8);
		int v0 = n > 0 ? colorViews[0] : 0;
		int v1 = n > 1 ? colorViews[1] : 0;
		int v2 = n > 2 ? colorViews[2] : 0;
		int v3 = n > 3 ? colorViews[3] : 0;
		int v4 = n > 4 ? colorViews[4] : 0;
		int v5 = n > 5 ? colorViews[5] : 0;
		int v6 = n > 6 ? colorViews[6] : 0;
		int v7 = n > 7 ? colorViews[7] : 0;
		WebGpuCommandEncoder enc = WebGpuDevice.current.encoder;
		enc.endActivePhysicalPass();
		enc.flushPendingClears();
		WebGpuNatives.packFullscreenDrawViews(
			pipeHandle, bgHandle, dynOff,
			v0, v1, v2, v3, v4, v5, v6, v7,
			n, clearFlags, depthView, w, h
		);
		enc.countDraw();
	}

	public static void fullscreenDrawSingle(
		int pipeHandle, int bgHandle, int dynOff,
		int colorView, boolean clearColor,
		int depthView, int w, int h
	) {
		if (!isLive() || pipeHandle <= 0) {
			return;
		}
		WebGpuCommandEncoder enc = WebGpuDevice.current.encoder;
		enc.endActivePhysicalPass();
		enc.flushPendingClears();
		WebGpuNatives.packFullscreenDrawViews(
			pipeHandle, bgHandle, dynOff,
			colorView, 0, 0, 0, 0, 0, 0, 0,
			colorView > 0 ? 1 : 0, clearColor ? 1 : 0, depthView, w, h
		);
		enc.countDraw();
	}

	public static void clearColorBatch(int[] viewHandles, float[] rgba, int count) {
		if (!isLive() || viewHandles == null || rgba == null || count <= 0) {
			return;
		}
		int n = Math.min(count, Math.min(CLEAR_BATCH_MAX, Math.min(viewHandles.length, rgba.length >> 2)));
		if (n <= 0) {
			return;
		}
		long base = ensureClearBatchAddr();
		int written = 0;
		for (int i = 0; i < n; i++) {
			int vh = viewHandles[i];
			if (vh <= 0) {
				continue;
			}
			long p = base + written * 20L;
			int ci = i << 2;
			MemoryUtil.memPutInt(p, vh);
			MemoryUtil.memPutFloat(p + 4L, rgba[ci]);
			MemoryUtil.memPutFloat(p + 8L, rgba[ci + 1]);
			MemoryUtil.memPutFloat(p + 12L, rgba[ci + 2]);
			MemoryUtil.memPutFloat(p + 16L, rgba[ci + 3]);
			written++;
		}
		if (written == 0) {
			return;
		}
		WebGpuCommandEncoder enc = WebGpuDevice.current.encoder;
		enc.endActivePhysicalPass();
		enc.flushPendingClears();
		WebGpuNatives.packClearBatch((int) base, written);
		enc.countCopy();
	}

	public static void switchActivePass(
		int[] colorViews, String[] colorFmts, int colorCount,
		int depthView, String depthFmt,
		boolean clearColor, float r, float g, float b, float a,
		boolean clearDepth, float depthClear
	) {
		if (!isLive()) {
			return;
		}
		WebGpuDevice.current.encoder.switchActivePass(
			colorViews, colorFmts, colorCount, depthView, depthFmt,
			clearColor, r, g, b, a, clearDepth, depthClear
		);
	}

	public static void endActivePhysicalPass() {
		if (isLive()) {
			WebGpuDevice.current.encoder.endActivePhysicalPass();
		} else if (WebGpuBackend.live()) {
			WebGpuNatives.passEnd();
		}
	}

	public static void setActivePassScissor(int x, int y, int w, int h) {
		if (isLive()) {
			WebGpuDevice.current.encoder.setActivePassScissor(x, y, w, h);
		}
	}

	public static void clearActivePassScissor() {
		if (isLive()) {
			WebGpuDevice.current.encoder.clearActivePassScissor();
		}
	}

	public static void flushPendingEncoder() {
		if (isLive()) {
			WebGpuDevice.current.encoder.flushPendingEncoder();
		} else if (WebGpuBackend.live()) {
			WebGpuNatives.flushEncoder();
		}
	}
}
