// minecraft-web by chiikabu (https://github.com/chiikabu)

package com.mojang.blaze3d.webgpu;

import org.teavm.jso.JSBody;
import org.teavm.jso.JSFunctor;
import org.teavm.jso.JSObject;
import org.teavm.jso.typedarrays.Int8Array;

public final class WebGpuNatives {
	private WebGpuNatives() {
	}

	@JSFunctor
	interface ReadyFn extends JSObject {
		void run();
	}

	@JSFunctor
	interface ReadFn extends JSObject {
		void run(Int8Array data);
	}

	@JSFunctor
	interface PipelineFn extends JSObject {
		void run(JSObject pipeline);
	}

	@JSFunctor
	interface PackPipeReadyFn extends JSObject {
		void run(int pipeHandle);
	}

	@JSFunctor
	interface PackPipeErrorFn extends JSObject {
		void run(String message);
	}

	static final int BUF_MAP_READ = 1;
	static final int BUF_MAP_WRITE = 2;
	static final int BUF_COPY_SRC = 4;
	static final int BUF_COPY_DST = 8;
	static final int BUF_INDEX = 16;
	static final int BUF_VERTEX = 32;
	static final int BUF_UNIFORM = 64;
	static final int BUF_STORAGE = 128;
	static final int BUF_INDIRECT = 256;

	static final int TEX_COPY_SRC = 1;
	static final int TEX_COPY_DST = 2;
	static final int TEX_BINDING = 4;
	static final int TEX_RENDER = 16;

	static final int VIS_VERTEX = 1;
	static final int VIS_FRAGMENT = 2;

	@JSBody(params = {}, script = "return !!(navigator.gpu && navigator.gpu.requestAdapter);")
	static native boolean hasGpu();

	@JSBody(params = {}, script = "return window.__minecraftWebGpuState || 'not-started';")
	static native String state();

	@JSBody(params = {}, script = "return !!window.__minecraftWebGpuDevice;")
	static native boolean hasDevice();

	@JSBody(params = {}, script =
		"if (window.__minecraftWebGpuState) { return; }\n"
		+ "var early = window.__minecraftEarlyWebGpu;\n"
		+ "if (!early || typeof early.then !== 'function') { return; }\n"
		+ "window.__minecraftWebGpuState = 'probing';\n"
		+ "var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;\n"
		+ "function applyAdapter(adapter) {\n"
		+ "  var limits = {};\n"
		+ "  if (adapter.limits) { for (var k in adapter.limits) { limits[k] = adapter.limits[k]; } }\n"
		+ "  window.__minecraftWebGpuLimits = limits;\n"
		+ "  if (adapter.info || !window.__minecraftWebGpuAdapterInfo) { window.__minecraftWebGpuAdapterInfo = adapter.info || {}; }\n"
		+ "}\n"
		+ "function applyDevice(device) {\n"
		+ "  if (window.__minecraftWebGpuState !== 'probing') { try { device.destroy(); } catch (e) {} return; }\n"
		+ "  window.__minecraftWebGpuDevice = device;\n"
		+ "  window.__minecraftWebGpuState = 'ready';\n"
		+ "  window.__minecraftWebGpuProbeMs = Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : 0) - t0);\n"
		+ "  if (device.lost && typeof device.lost.then === 'function') {\n"
		+ "    device.lost.then(function (info) { window.__minecraftWebGpuState = 'lost: ' + (info ? info.reason : 'unknown'); });\n"
		+ "  }\n"
		+ "}\n"
		+ "function buildDeviceDesc(adapter) {\n"
		+ "  var desc = {};\n"
		+ "  var reqFeatures = [];\n"
		+ "  var wantFeatures = ['indirect-first-instance', 'chromium-experimental-multi-draw-indirect', 'timestamp-query', 'float32-filterable', 'float32-blendable', 'depth-clip-control', 'depth32float-stencil8', 'rg11b10ufloat-renderable', 'texture-formats-tier1', 'bgra8unorm-storage'];\n"
		+ "  if (adapter.features && typeof adapter.features.has === 'function') {\n"
		+ "    for (var fi = 0; fi < wantFeatures.length; fi++) {\n"
		+ "      if (adapter.features.has(wantFeatures[fi])) { reqFeatures.push(wantFeatures[fi]); }\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (reqFeatures.length) { desc.requiredFeatures = reqFeatures; }\n"
		+ "  var reqLimits = {};\n"
		+ "  var hasLimits = false;\n"
		+ "  var desired = {\n"
		+ "    maxBufferSize: 536870912,\n"
		+ "    maxStorageBufferBindingSize: 268435456,\n"
		+ "    maxTextureDimension2D: 16384,\n"
		+ "    maxUniformBufferBindingSize: 262144,\n"
		+ "    maxComputeWorkgroupStorageSize: 32768,\n"
		+ "    maxComputeInvocationsPerWorkgroup: 1024,\n"
		+ "    maxColorAttachments: 8,\n"
		+ "    maxColorAttachmentBytesPerSample: 128,\n"
		+ "    maxDynamicUniformBuffersPerPipelineLayout: 64,\n"
		+ "    maxSampledTexturesPerShaderStage: 64,\n"
		+ "    maxSamplersPerShaderStage: 32,\n"
		+ "    maxInterStageShaderVariables: 32\n"
		+ "  };\n"
		+ "  if (adapter.limits) {\n"
		+ "    for (var lk in desired) {\n"
		+ "      var av = adapter.limits[lk];\n"
		+ "      if (typeof av === 'number' && isFinite(av) && av > 0) {\n"
		+ "        reqLimits[lk] = Math.min(desired[lk], av);\n"
		+ "        hasLimits = true;\n"
		+ "      }\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (hasLimits) { desc.requiredLimits = reqLimits; }\n"
		+ "  return desc;\n"
		+ "}\n"
		+ "early.then(function (res) {\n"
		+ "  if (window.__minecraftWebGpuState !== 'probing') { return; }\n"
		+ "  if (!res) { window.__minecraftWebGpuState = window.__minecraftWebGpuDevice ? 'ready' : 'no adapter'; return; }\n"
		+ "  if (typeof res.requestDevice === 'function') {\n"
		+ "    applyAdapter(res);\n"
		+ "    if (res.isFallbackAdapter) { window.__minecraftWebGpuState = 'software fallback adapter'; return; }\n"
		+ "    var desc = buildDeviceDesc(res);\n"
		+ "    return res.requestDevice(desc).catch(function () { return res.requestDevice(); }).then(applyDevice);\n"
		+ "  }\n"
		+ "  if (res.device && res.device.queue) {\n"
		+ "    if (res.adapter) {\n"
		+ "      applyAdapter(res.adapter);\n"
		+ "      if (res.adapter.isFallbackAdapter) { try { res.device.destroy(); } catch (e) {} window.__minecraftWebGpuState = 'software fallback adapter'; return; }\n"
		+ "    }\n"
		+ "    applyDevice(res.device);\n"
		+ "    return;\n"
		+ "  }\n"
		+ "  if (res.queue && res.limits) {\n"
		+ "    applyDevice(res);\n"
		+ "    return;\n"
		+ "  }\n"
		+ "  window.__minecraftWebGpuState = window.__minecraftWebGpuDevice ? 'ready' : 'no adapter';\n"
		+ "}).catch(function (e) {\n"
		+ "  if (window.__minecraftWebGpuState === 'probing') { window.__minecraftWebGpuState = 'error: ' + e; }\n"
		+ "});")
	public static native void hookEarlyProbe();

	@JSBody(params = {"fn", "timeoutMs"}, script =
		"var cur = window.__minecraftWebGpuState || 'not-started';\n"
		+ "if (cur !== 'probing') { fn(); return; }\n"
		+ "var done = false;\n"
		+ "var timer = null;\n"
		+ "function finish() {\n"
		+ "  if (done) { return; }\n"
		+ "  done = true;\n"
		+ "  if (timer !== null) { clearTimeout(timer); timer = null; }\n"
		+ "  fn();\n"
		+ "}\n"
		+ "function check() {\n"
		+ "  if ((window.__minecraftWebGpuState || 'not-started') !== 'probing') { finish(); }\n"
		+ "}\n"
		+ "timer = setTimeout(function () {\n"
		+ "  timer = null;\n"
		+ "  if (!done && (window.__minecraftWebGpuState || 'not-started') === 'probing') {\n"
		+ "    window.__minecraftWebGpuState = 'timeout after ' + timeoutMs + ' ms';\n"
		+ "  }\n"
		+ "  finish();\n"
		+ "}, timeoutMs);\n"
		+ "var watched = false;\n"
		+ "try {\n"
		+ "  var waiters = window.__minecraftWebGpuWaiters || (window.__minecraftWebGpuWaiters = []);\n"
		+ "  waiters.push(finish);\n"
		+ "  if (!window.__minecraftWebGpuStateHooked) {\n"
		+ "    var val = window.__minecraftWebGpuState;\n"
		+ "    Object.defineProperty(window, '__minecraftWebGpuState', {\n"
		+ "      configurable: true,\n"
		+ "      enumerable: true,\n"
		+ "      get: function () { return val; },\n"
		+ "      set: function (next) {\n"
		+ "        val = next;\n"
		+ "        if (next && next !== 'probing') {\n"
		+ "          var list = window.__minecraftWebGpuWaiters;\n"
		+ "          if (list && list.length) {\n"
		+ "            window.__minecraftWebGpuWaiters = [];\n"
		+ "            Promise.resolve().then(function () {\n"
		+ "              for (var i = 0; i < list.length; i++) { list[i](); }\n"
		+ "            });\n"
		+ "          }\n"
		+ "        }\n"
		+ "      }\n"
		+ "    });\n"
		+ "    window.__minecraftWebGpuStateHooked = true;\n"
		+ "  }\n"
		+ "  watched = true;\n"
		+ "} catch (e) {}\n"
		+ "var early = window.__minecraftEarlyWebGpu;\n"
		+ "if (early && typeof early.then === 'function') {\n"
		+ "  early.then(check, check);\n"
		+ "  watched = true;\n"
		+ "}\n"
		+ "if (!watched) {\n"
		+ "  function poll() {\n"
		+ "    if (done) { return; }\n"
		+ "    if ((window.__minecraftWebGpuState || 'not-started') !== 'probing') { finish(); return; }\n"
		+ "    setTimeout(poll, 10);\n"
		+ "  }\n"
		+ "  setTimeout(poll, 10);\n"
		+ "}")
	static native void waitSettled(ReadyFn fn, int timeoutMs);

	@JSBody(params = {}, script = "return !!window.__mcgpu;")
	private static native boolean installed();

	@JSBody(script = HELPER)
	private static native void installHelper();

	@JSBody(script = HELPER_PACK)
	private static native void installHelperPack();

	static void install() {
		if (!installed()) {
			installHelper();
			installHelperPack();
		}
	}

	@JSBody(params = {}, script =
		"var canvas = document.getElementById('game_frame');\n"
		+ "if (!canvas || !window.__minecraftWebGpuDevice || !window.__mcgpu) { return false; }\n"
		+ "var ctx = canvas.getContext('webgpu');\n"
		+ "if (!ctx) { return false; }\n"
		+ "var format = navigator.gpu.getPreferredCanvasFormat();\n"
		+ "ctx.configure({ device: window.__minecraftWebGpuDevice, format: format, alphaMode: 'opaque' });\n"
		+ "window.__minecraftWebGpuContext = ctx;\n"
		+ "window.__minecraftWebGpuCanvasFormat = format;\n"
		+ "window.__mcgpu.init(window.__minecraftWebGpuDevice, ctx, format);\n"
		+ "return true;")
	static native boolean configureCanvas();

	@JSBody(params = {}, script =
		"if (window.__mcgpu && window.__mcgpu.invalidateBundles) { window.__mcgpu.invalidateBundles(); }\n"
		+ "try { if (window.__minecraftWebGpuContext) { window.__minecraftWebGpuContext.unconfigure(); } } catch (e) {}\n"
		+ "try { if (window.__minecraftWebGpuDevice) { window.__minecraftWebGpuDevice.destroy(); } } catch (e) {}\n"
		+ "window.__minecraftWebGpuContext = null; window.__minecraftWebGpuDevice = null;\n"
		+ "window.__minecraftWebGpuState = 'released';")
	static native void release();

	@JSBody(params = {}, script =
		"var info = window.__minecraftWebGpuAdapterInfo || {};\n"
		+ "return (info.vendor || 'unknown') + '|' + (info.device || info.description || 'WebGPU') + '|' + (info.architecture || '');")
	static native String adapterIdentity();

	@JSBody(params = {"key", "fallback"}, script =
		"var d = window.__minecraftWebGpuDevice;\n"
		+ "var l = d && d.limits;\n"
		+ "var v = l ? l[key] : undefined;\n"
		+ "return (typeof v === 'number' && isFinite(v)) ? v : fallback;")
	static native double limit(String key, double fallback);

	@JSBody(params = {}, script =
		"var d = window.__minecraftWebGpuDevice;\n"
		+ "return !!(d && d.features && typeof d.features.has === 'function' && d.features.has('indirect-first-instance'));")
	static native boolean hasIndirectFirstInstance();

	@JSBody(params = {}, script =
		"var d = window.__minecraftWebGpuDevice;\n"
		+ "return !!(d && d.features && typeof d.features.has === 'function' && d.features.has('chromium-experimental-multi-draw-indirect')"
		+ " && typeof GPURenderPassEncoder !== 'undefined' && typeof GPURenderPassEncoder.prototype.multiDrawIndexedIndirect === 'function');")
	static native boolean hasMultiDrawIndirect();

	@JSBody(params = {}, script =
		"try {\n"
		+ "  var p = new URLSearchParams(window.location.search);\n"
		+ "  var v = p.get('indirect');\n"
		+ "  return v ? String(v).toLowerCase() : '';\n"
		+ "} catch (e) { return ''; }")
	static native String indirectModeOverride();

	@JSBody(params = {}, script = "return window.__mcgpu ? window.__mcgpu.errors : 0;")
	static native int errorCount();

	@JSBody(params = {}, script = "return window.__mcgpu ? window.__mcgpu.lastError : '';")
	static native String lastError();

	@JSBody(params = {"size", "usage", "label"}, script = "return window.__mcgpu.buffer(size, usage, label);")
	static native JSObject createBuffer(int size, int usage, String label);

	@JSBody(params = {"width", "height", "layers", "mips", "format", "usage", "label"}, script =
		"return window.__mcgpu.texture(width, height, layers, mips, format, usage, label);")
	static native JSObject createTexture(int width, int height, int layers, int mips, String format, int usage, String label);

	@JSBody(params = {"tex", "baseMip", "mips", "dimension"}, script = "return window.__mcgpu.view(tex, baseMip, mips, dimension);")
	static native JSObject createView(JSObject tex, int baseMip, int mips, String dimension);

	@JSBody(params = {"addressU", "addressV", "mag", "min", "aniso", "hasMaxLod", "maxLod"}, script =
		"return window.__mcgpu.sampler(addressU, addressV, mag, min, aniso, hasMaxLod, maxLod);")
	static native JSObject createSampler(String addressU, String addressV, String mag, String min, int aniso, boolean hasMaxLod, float maxLod);

	@JSBody(params = {"obj"}, script = "if (obj && obj.destroy) { var G = window.__mcgpu; G.trash.push(obj); G.onDestroy(obj); }")
	static native void destroy(JSObject obj);

	@JSBody(params = {"buf", "off", "data"}, script = "var G = window.__mcgpu; if (G.tracing && G.frames < 2) { G.tr('write ' + (buf.label || 'buf') + '#' + buf.size + '@' + off + '+' + data.length + ' [' + G.f32(data, 0, Math.min(20, data.length >> 2)) + ']'); } G.dev.queue.writeBuffer(buf, off, data.buffer, data.byteOffset, data.length);")
	static native void writeBuffer(JSObject buf, int off, Int8Array data);

	@JSBody(params = {"staging", "stagingOff", "buf", "off", "len"}, script = "var G = window.__mcgpu; if (G.tracing && G.frames < 2) { G.tr('copy ' + (staging.label || 'stg') + '@' + stagingOff + ' -> ' + (buf.label || 'buf') + '#' + buf.size + '@' + off + '+' + len); } G.encoder().copyBufferToBuffer(staging, stagingOff, buf, off, len);")
	static native void copyBuffer(JSObject staging, int stagingOff, JSObject buf, int off, int len);

	@JSBody(params = {"tex", "mip", "x", "y", "layer", "w", "h", "data", "bytesPerRow"}, script =
		"window.__mcgpu.dev.queue.writeTexture({ texture: tex, mipLevel: mip, origin: { x: x, y: y, z: layer } }, data.buffer,"
		+ " { offset: data.byteOffset, bytesPerRow: bytesPerRow, rowsPerImage: h }, { width: w, height: h, depthOrArrayLayers: 1 });")
	static native void writeTexture(JSObject tex, int mip, int x, int y, int layer, int w, int h, Int8Array data, int bytesPerRow);

	@JSBody(params = {"buf", "off", "addr", "len"}, script = "var M = globalThis.__teavmMemory; if (!M) { throw new Error('teavm.memory not published'); }\n"
		+ "window.__mcgpu.dev.queue.writeBuffer(buf, off, M.buffer, addr >>> 0, len);")
	static native void writeBufferMem(JSObject buf, int off, int addr, int len);

	@JSBody(params = {"tex", "mip", "x", "y", "layer", "w", "h", "addr", "bytesPerRow"}, script = "var M = globalThis.__teavmMemory; if (!M) { throw new Error('teavm.memory not published'); }\n"
		+ "window.__mcgpu.dev.queue.writeTexture({ texture: tex, mipLevel: mip, origin: { x: x, y: y, z: layer } }, M.buffer, { offset: addr >>> 0, bytesPerRow: bytesPerRow, rowsPerImage: h }, { width: w, height: h, depthOrArrayLayers: 1 });")
	static native void writeTextureMem(JSObject tex, int mip, int x, int y, int layer, int w, int h, int addr, int bytesPerRow);

	@JSBody(params = {"buf", "off", "bytesPerRow", "rowsPerImage", "tex", "mip", "x", "y", "layer", "w", "h"}, script =
		"window.__mcgpu.encoder().copyBufferToTexture("
		+ "{ buffer: buf, offset: off, bytesPerRow: bytesPerRow, rowsPerImage: rowsPerImage },"
		+ " { texture: tex, mipLevel: mip, origin: { x: x, y: y, z: layer } },"
		+ " { width: w, height: h, depthOrArrayLayers: 1 });")
	static native void copyBufferToTexture(JSObject buf, int off, int bytesPerRow, int rowsPerImage, JSObject tex, int mip, int x, int y, int layer, int w, int h);

	@JSBody(params = {"addr", "data", "n"}, script = "var M = globalThis.__teavmMemory; if (!M) { throw new Error('teavm.memory not published'); }\n"
		+ "new Int8Array(M.buffer, addr >>> 0, n).set(n === data.length ? data : data.subarray(0, n));")
	static native void copyToMem(int addr, Int8Array data, int n);

	@JSBody(params = {"src", "sm", "sx", "sy", "dst", "dm", "dx", "dy", "w", "h"}, script =
		"window.__mcgpu.encoder().copyTextureToTexture({ texture: src, mipLevel: sm, origin: { x: sx, y: sy, z: 0 } },"
		+ " { texture: dst, mipLevel: dm, origin: { x: dx, y: dy, z: 0 } }, { width: w, height: h, depthOrArrayLayers: 1 });")
	static native void copyTexture(JSObject src, int sm, int sx, int sy, JSObject dst, int dm, int dx, int dy, int w, int h);

	@JSBody(params = {"tex", "mip", "x", "y", "w", "h", "bpp", "fn"}, script = "window.__mcgpu.readTexture(tex, mip, x, y, w, h, bpp, fn);")
	static native void readTexture(JSObject tex, int mip, int x, int y, int w, int h, int bpp, ReadFn fn);

	@JSBody(params = {"tex", "r", "g", "b", "a"}, script = "window.__mcgpu.clearColor(tex, r, g, b, a);")
	static native void clearColor(JSObject tex, float r, float g, float b, float a);

	@JSBody(params = {"tex", "depth"}, script = "window.__mcgpu.clearDepth(tex, depth);")
	static native void clearDepth(JSObject tex, float depth);

	@JSBody(params = {"tex", "r", "g", "b", "a", "depthTex", "depth"}, script = "window.__mcgpu.clearColorAndDepth(tex, r, g, b, a, depthTex, depth);")
	static native void clearColorAndDepth(JSObject tex, float r, float g, float b, float a, JSObject depthTex, float depth);

	@JSBody(params = {"tex", "depthTex", "r", "g", "b", "a", "depth", "x", "y", "w", "h", "mip"}, script = "window.__mcgpu.clearRegion(tex, depthTex, r, g, b, a, depth, x, y, w, h, mip);")
	static native void clearRegion(JSObject tex, JSObject depthTex, float r, float g, float b, float a, float depth, int x, int y, int w, int h, int mip);

	@JSBody(params = {"code", "label"}, script = "return window.__mcgpu.module(code, label);")
	static native JSObject createModule(String code, String label);

	@JSBody(params = {"entriesJson", "label"}, script = "return window.__mcgpu.layout(entriesJson, label);")
	static native JSObject createLayout(String entriesJson, String label);

	@JSBody(params = {"vert", "frag", "layout", "descJson", "label"}, script = "return window.__mcgpu.pipeline(vert, frag, layout, descJson, label);")
	static native JSObject createPipeline(JSObject vert, JSObject frag, JSObject layout, String descJson, String label);

	@JSBody(params = {"vert", "frag", "layout", "descJson", "label", "fn"}, script = "window.__mcgpu.pipelineAsync(vert, frag, layout, descJson, label, fn);")
	static native void createPipelineAsync(JSObject vert, JSObject frag, JSObject layout, String descJson, String label, PipelineFn fn);

	@JSBody(params = {}, script = "window.__mcgpu.bg = [];")
	static native void bindGroupBegin();

	@JSBody(params = {"binding", "buf", "off", "size"}, script = "window.__mcgpu.bg.push({ binding: binding, resource: { buffer: buf, offset: off, size: Math.min((size + 15) & ~15, buf.size - off) } });")
	static native void bindGroupBuffer(int binding, JSObject buf, int off, int size);

	@JSBody(params = {"binding", "view"}, script = "window.__mcgpu.bg.push({ binding: binding, resource: view });")
	static native void bindGroupTexture(int binding, JSObject view);

	@JSBody(params = {"binding", "sampler"}, script = "window.__mcgpu.bg.push({ binding: binding, resource: sampler });")
	static native void bindGroupSampler(int binding, JSObject sampler);

	@JSBody(params = {"layout"}, script = "var G = window.__mcgpu; var g = G.dev.createBindGroup({ layout: layout.bgl, entries: G.bg });"
		+ " var res = []; for (var bi = 0; bi < G.bg.length; bi++) { var r = G.bg[bi].resource; if (r) { if (r.buffer) { res.push(r.buffer); } else if (r.__tex) { res.push(r.__tex); } } } g.__res = res;"
		+ " if (G.tracing) { g.__desc = G.bg.map(function (e) { return e.binding + '=' + G.desc(e.resource); }).join(' '); } G.bg = null; return g;")
	static native JSObject bindGroupEnd(JSObject layout);

	@JSBody(params = {}, script = "window.__mcgpu.passBegin();")
	static native void passBegin();

	@JSBody(params = {"view", "tex", "clear", "r", "g", "b", "a"}, script = "window.__mcgpu.passColor(view, tex, clear, r, g, b, a);")
	static native void passColor(JSObject view, JSObject tex, boolean clear, float r, float g, float b, float a);

	@JSBody(params = {}, script = "var G = window.__mcgpu; G.pc.push(null); if (G.pcFmts) { G.pcFmts.push(null); }")
	static native void passColorNull();

	@JSBody(params = {"view", "clear", "depth"}, script = "window.__mcgpu.passDepth(view, clear, depth);")
	static native void passDepth(JSObject view, boolean clear, float depth);

	@JSBody(params = {"label", "depthFmt"}, script = "return window.__mcgpu.passStart(label, depthFmt);")
	static native JSObject passStart(String label, String depthFmt);

	@JSBody(params = {}, script = "window.__mcgpu.passEnd();")
	static native void passEnd();

	static final int CMD_PIPELINE = 1;
	static final int CMD_BIND_GROUP = 2;
	static final int CMD_VERTEX_BUFFER = 3;
	static final int CMD_INDEX_BUFFER = 4;
	static final int CMD_SCISSOR = 5;
	static final int CMD_DRAW_INDEXED = 6;
	static final int CMD_DRAW = 7;
	static final int CMD_MULTI_DRAW_INDEXED_INDIRECT = 8;
	static final int CMD_MULTI_DRAW_INDEXED_MEM = 9;
	static final int CMD_MULTI_DRAW_INDIRECT = 10;
	static final int CMD_MULTI_DRAW_MEM = 11;

	@JSBody(params = {"obj"}, script = "return window.__mcgpu.put(obj);")
	static native int put(JSObject obj);

	@JSBody(params = {"id"}, script = "var G = window.__mcgpu; G.dropIds.push(id); G.onDropId(id);")
	static native void dropLater(int id);

	@JSBody(params = {"pass", "addr", "n"}, script = "window.__mcgpu.replay(pass, addr, n);")
	static native void replay(JSObject pass, int addr, int n);

	static void submit() {
		WebGpuPackBridge.notifyBeforeSubmit();
		submitNative();
	}

	@JSBody(params = {}, script = "window.__mcgpu.submit();")
	private static native void submitNative();

	static boolean blit(JSObject view) {
		if (WebGpuDevice.current != null) {
			WebGpuDevice.current.flushPendingClears();
		}
		return blitNative(view);
	}

	@JSBody(params = {"view"}, script = "return window.__mcgpu.blit(view);")
	private static native boolean blitNative(JSObject view);

	@JSBody(params = {}, script = "return window.__mcgpu.draws;")
	static native int drawCount();

	@JSBody(params = {"n"}, script = "var a = new Int8Array(n); return a;")
	static native Int8Array alloc(int n);

	@JSBody(params = {"name"}, script = "return window.__mcgpu ? window.__mcgpu.hasFeature(name) : false;")
	static native boolean hasFeature(String name);

	@JSBody(params = {"name", "fallback"}, script = "return window.__mcgpu ? window.__mcgpu.limit(name, fallback) : fallback;")
	static native int packLimit(String name, int fallback);

	@JSBody(params = {"size", "usage", "label"}, script = "return window.__mcgpu ? window.__mcgpu.packCreateBuffer(size, usage, label) : 0;")
	static native int packCreateBuffer(int size, int usage, String label);

	@JSBody(params = {"w", "h", "depthOrLayers", "mips", "format", "usage", "dim", "label"}, script =
		"return window.__mcgpu ? window.__mcgpu.packTexture(w, h, depthOrLayers, mips, format, usage, dim, label) : 0;")
	static native int packTexture(int w, int h, int depthOrLayers, int mips, String format, int usage, String dim, String label);

	@JSBody(params = {"texHandle", "dim", "aspect", "baseMip", "mipCount"}, script =
		"return window.__mcgpu ? window.__mcgpu.packTextureView(texHandle, dim, aspect, baseMip, mipCount) : 0;")
	static native int packTextureView(int texHandle, String dim, String aspect, int baseMip, int mipCount);

	@JSBody(params = {"linear", "repeat", "compareLessEqual", "mipLinear"}, script =
		"return window.__mcgpu ? window.__mcgpu.packSampler(linear, repeat, compareLessEqual, mipLinear) : 0;")
	static native int packSampler(boolean linear, boolean repeat, boolean compareLessEqual, boolean mipLinear);

	@JSBody(params = {"handle"}, script = "if (window.__mcgpu) { window.__mcgpu.destroyPackObj(handle); }")
	static native void destroyPackObj(int handle);

	@JSBody(params = {"wgsl", "label"}, script = "return window.__mcgpu ? window.__mcgpu.packShaderModule(wgsl, label) : 0;")
	static native int packShaderModule(String wgsl, String label);

	@JSBody(params = {"specJson"}, script = "return window.__mcgpu ? window.__mcgpu.packLayout(specJson) : 0;")
	static native int packLayout(String specJson);

	@JSBody(params = {"layoutHandle", "entriesJson"}, script =
		"return window.__mcgpu ? window.__mcgpu.packBindGroup(layoutHandle, entriesJson) : 0;")
	static native int packBindGroup(int layoutHandle, String entriesJson);

	@JSBody(params = {"specJson", "vsMod", "fsMod", "layoutHandle", "onReady", "onError"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packPipelineAsync(specJson, vsMod, fsMod, layoutHandle, onReady, onError); }"
		+ " else if (onError) { onError('webgpu not installed'); }")
	static native void packPipelineAsync(String specJson, int vsMod, int fsMod, int layoutHandle, PackPipeReadyFn onReady, PackPipeErrorFn onError);

	@JSBody(params = {"bufHandle", "dstOffset", "memAddr", "byteLen"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packWriteBufferMem(bufHandle, dstOffset, memAddr, byteLen); }")
	static native void packWriteBufferMem(int bufHandle, int dstOffset, int memAddr, int byteLen);

	@JSBody(params = {"texHandle", "memAddr", "w", "h", "bytesPerRow"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packWriteTextureData(texHandle, memAddr, w, h, bytesPerRow); }")
	static native void packWriteTextureData(int texHandle, int memAddr, int w, int h, int bytesPerRow);

	@JSBody(params = {"srcTex", "dstTex", "w", "h"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packCopyTexture(srcTex, dstTex, w, h); }")
	static native void packCopyTexture(int srcTex, int dstTex, int w, int h);

	@JSBody(params = {"texHandle", "format", "w", "h", "mipCount"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packGenerateMipmaps(texHandle, format, w, h, mipCount); }")
	static native void packGenerateMipmaps(int texHandle, String format, int w, int h, int mipCount);

	@JSBody(params = {"srcDepthView", "dstDepthView", "dstColorView", "srcColorView", "dstColorFmt"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packPrepDepth(srcDepthView, dstDepthView, dstColorView, srcColorView, dstColorFmt); }")
	static native void packPrepDepth(int srcDepthView, int dstDepthView, int dstColorView, int srcColorView, String dstColorFmt);

	@JSBody(params = {"pipeHandle", "bgHandle", "dynOff", "colorViewsCsv", "colorFmtsCsv", "clearColor", "depthView", "depthFmt", "w", "h"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packFullscreenDraw(pipeHandle, bgHandle, dynOff, colorViewsCsv, colorFmtsCsv, clearColor, depthView, depthFmt, w, h); }")
	static native void packFullscreenDraw(int pipeHandle, int bgHandle, int dynOff, String colorViewsCsv, String colorFmtsCsv, boolean clearColor, int depthView, String depthFmt, int w, int h);

	@JSBody(params = {"pipeHandle", "bgHandle", "dynOff", "v0", "v1", "v2", "v3", "v4", "v5", "v6", "v7", "count", "clearFlags", "depthView", "w", "h"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packFullscreenDrawViews(pipeHandle, bgHandle, dynOff, v0, v1, v2, v3, v4, v5, v6, v7, count, clearFlags, depthView, w, h); }")
	static native void packFullscreenDrawViews(
		int pipeHandle, int bgHandle, int dynOff,
		int v0, int v1, int v2, int v3, int v4, int v5, int v6, int v7,
		int count, int clearFlags, int depthView, int w, int h
	);

	@JSBody(params = {"addr", "count"}, script =
		"if (window.__mcgpu) { window.__mcgpu.packClearBatch(addr, count); }")
	static native void packClearBatch(int addr, int count);

	@JSBody(params = {"viewHandle", "fmt", "clear", "r", "g", "b", "a"}, script =
		"window.__mcgpu.passColorHandle(viewHandle, fmt, clear, r, g, b, a);")
	static native void passColorHandle(int viewHandle, String fmt, boolean clear, float r, float g, float b, float a);

	@JSBody(params = {"viewHandle", "clear", "depth"}, script =
		"window.__mcgpu.passDepthHandle(viewHandle, clear, depth);")
	static native void passDepthHandle(int viewHandle, boolean clear, float depth);

	@JSBody(params = {"viewHandle"}, script = "return window.__mcgpu ? window.__mcgpu.viewWidth(viewHandle) : 0;")
	static native int viewWidth(int viewHandle);

	@JSBody(params = {"viewHandle"}, script = "return window.__mcgpu ? window.__mcgpu.viewHeight(viewHandle) : 0;")
	static native int viewHeight(int viewHandle);

	static void flushEncoder() {
		WebGpuPackBridge.notifyBeforeSubmit();
		flushEncoderNative();
	}

	@JSBody(params = {}, script = "if (window.__mcgpu) { window.__mcgpu.flushEncoder(); }")
	private static native void flushEncoderNative();

	static final String HELPER = ""
		+ "var G = window.__mcgpu = {};\n"
		+ "G.dev = null; G.ctx = null; G.fmt = 'bgra8unorm'; G.enc = null; G.pass = null; G.bg = null; G.pc = null; G.pcFmts = null; G.pd = null;\n"
		+ "G.u32 = new Uint32Array(64); G.memBuf = null; G.memI32 = null; G.memU32 = null; G.memF32 = null; G.errors = 0; G.lastError = ''; G.draws = 0; G.frames = 0; G.reads = []; G.blitState = null;\n"
		+ "G.trash = []; G.blits = 0; G.passes = 0; G.lastColorTex = null; G.layouts = {}; G.mdi = false;\n"
		+ "G.bundleOff = !!(typeof location !== 'undefined' && location && /[?&]nowgpubundle(?:[=&]|$)/.test(location.search || '') && !/[?&]nowgpubundle=0(?:&|$)/.test(location.search || ''));\n"
		+ "G.canBundle = false; G.resourceGen = 0; G.bundleGen = 0; G.bundles = []; G.bundleByKey = new Map(); G.bundleSeen = []; G.bundleSeenByKey = new Map();\n"
		+ "G.bundleHits = 0; G.bundleBuilds = 0; G.bundleMisses = 0; G.bundleDrawsSaved = 0;\n"
		+ "G.bundleMinDraws = 4; G.bundleMaxDraws = 16384; G.bundleMaxPerPipe = 64; G.bundleMaxTotal = 256; G.bundleSeenMax = 256; G.execArr = [null]; G.fsViews = new Int32Array(8);\n"
		+ "G.packLayouts = {}; G.packSamplers = {}; G.packMipPipes = {}; G.packMipModF = null; G.packMipModU = null; G.packMipBglF = null; G.packMipBglU = null; G.packMipPlF = null; G.packMipPlU = null; G.packMipSamp = null; G.packPrepPipes = {};\n"
		+ "G.passColorFmts = null; G.passDepthFmt = null; G.passSampleCount = 1; G.passFmtKey = null; G.passFmtId = 0; G.passFmtIds = {}; G.nextPassFmtId = 1;\n"
		+ "G.curPipe = 0; G.curBg = 0; G.curDyn = G.u32; G.curDynN = 0; G.curVbId = new Int32Array(16); G.curVbOff = new Int32Array(16); G.curVbLen = new Int32Array(16); G.curVbMask = 0;\n"
		+ "G.curIbId = 0; G.curIbU32 = 0; G.curIbOff = 0; G.curIbLen = 0; G.passNeedRestore = false;\n"
		+ "G.traceLog = []; G.tracing = /[?&]gputrace/.test(location.search);\n"
		+ "G.tr = function (line) { if (G.tracing && G.frames < 2 && G.traceLog.length < 600) { G.traceLog.push(G.frames + ': ' + line); } };\n"
		+ "G.desc = function (r) { if (!r) { return 'null'; } if (r.buffer) { return (r.buffer.label || 'buf') + '#' + r.buffer.size + '@' + (r.offset || 0) + '+' + (r.size || '*'); } return r.label || (r.constructor && r.constructor.name) || 'res'; };\n"
		+ "G.f32 = function (data, off, n) { try { var b = data.buffer || data; var o = (data.byteOffset || 0) + off; var f = new Float32Array(b.slice(o, o + n * 4)); return Array.prototype.slice.call(f).map(function (v) { return +v.toFixed(3); }).join(','); } catch (e) { return '?' + e; } };\n"
		+ "G.bundleAdd = function (e) {\n"
		+ "  e.idx = G.bundles.length;\n"
		+ "  G.bundles.push(e);\n"
		+ "  var bucket = G.bundleByKey.get(e.bk);\n"
		+ "  if (bucket) { bucket.push(e); }\n"
		+ "  else { G.bundleByKey.set(e.bk, [e]); }\n"
		+ "};\n"
		+ "G.bundleRemoveAt = function (idx) {\n"
		+ "  var b = G.bundles, last = b.length - 1, e = b[idx];\n"
		+ "  if (idx !== last) { var moved = b[last]; b[idx] = moved; moved.idx = idx; }\n"
		+ "  b.length = last;\n"
		+ "  e.idx = -1;\n"
		+ "  var bucket = G.bundleByKey.get(e.bk);\n"
		+ "  if (bucket) {\n"
		+ "    if (bucket.length === 1) { if (bucket[0] === e) { G.bundleByKey.delete(e.bk); } }\n"
		+ "    else { var bi = bucket.indexOf(e); if (bi >= 0) { bucket.splice(bi, 1); if (!bucket.length) { G.bundleByKey.delete(e.bk); } } }\n"
		+ "  }\n"
		+ "};\n"
		+ "G.seenAdd = function (e) {\n"
		+ "  e.idx = G.bundleSeen.length;\n"
		+ "  G.bundleSeen.push(e);\n"
		+ "  var bucket = G.bundleSeenByKey.get(e.bk);\n"
		+ "  if (bucket) { bucket.push(e); }\n"
		+ "  else { G.bundleSeenByKey.set(e.bk, [e]); }\n"
		+ "};\n"
		+ "G.seenRemoveAt = function (idx) {\n"
		+ "  var s = G.bundleSeen, last = s.length - 1, e = s[idx];\n"
		+ "  if (idx !== last) { var moved = s[last]; s[idx] = moved; moved.idx = idx; }\n"
		+ "  s.length = last;\n"
		+ "  e.idx = -1;\n"
		+ "  var bucket = G.bundleSeenByKey.get(e.bk);\n"
		+ "  if (bucket) {\n"
		+ "    if (bucket.length === 1) { if (bucket[0] === e) { G.bundleSeenByKey.delete(e.bk); } }\n"
		+ "    else { var bi = bucket.indexOf(e); if (bi >= 0) { bucket.splice(bi, 1); if (!bucket.length) { G.bundleSeenByKey.delete(e.bk); } } }\n"
		+ "  }\n"
		+ "};\n"
		+ "G.matchBundleState = function (e, fmtId, op, pipeId, bgId, cnt, slotMask, dn, ibId, indBufId, arg2, h1, h2) {\n"
		+ "  if (e.h1 !== h1 || e.h2 !== h2 || e.fmtId !== fmtId || e.op !== op || e.pipeId !== pipeId || e.bgId !== bgId || e.cnt !== cnt || e.slotMask !== slotMask || e.dn !== dn) { return false; }\n"
		+ "  if (dn > 0) {\n"
		+ "    var ed = e.dyn, cd = G.curDyn;\n"
		+ "    for (var i = 0; i < dn; i++) { if (ed[i] !== cd[i]) { return false; } }\n"
		+ "  }\n"
		+ "  if (slotMask !== 0) {\n"
		+ "    var ev = e.vbs, sm = slotMask, vi = 0;\n"
		+ "    for (var s = 0; sm !== 0; s++, sm >>>= 1) {\n"
		+ "      if (sm & 1) {\n"
		+ "        if (ev[vi] !== G.curVbId[s] || ev[vi + 1] !== G.curVbOff[s] || ev[vi + 2] !== G.curVbLen[s]) { return false; }\n"
		+ "        vi += 3;\n"
		+ "      }\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (op === 8 || op === 9) {\n"
		+ "    if (e.ibId !== ibId || e.ibU32 !== G.curIbU32 || e.ibOff !== G.curIbOff || e.ibLen !== G.curIbLen) { return false; }\n"
		+ "  }\n"
		+ "  if (op === 8 || op === 10) {\n"
		+ "    if (e.indBufId !== indBufId || e.indOff !== arg2) { return false; }\n"
		+ "  }\n"
		+ "  return true;\n"
		+ "};\n"
		+ "G.invalidateBundles = function () {\n"
		+ "  G.bundles.length = 0; G.bundleByKey.clear(); G.bundleSeen.length = 0; G.bundleSeenByKey.clear(); G.resourceGen++; G.bundleGen = G.resourceGen;\n"
		+ "};\n"
		+ "G.onDestroy = function (obj) {\n"
		+ "  if (!obj || !G.bundles.length) { return; }\n"
		+ "  var evicted = false;\n"
		+ "  for (var i = G.bundles.length - 1; i >= 0; i--) {\n"
		+ "    var e = G.bundles[i];\n"
		+ "    if (!e.tracked || e.objs.indexOf(obj) >= 0) {\n"
		+ "      G.bundleRemoveAt(i);\n"
		+ "      evicted = true;\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (evicted) { G.bundleSeen.length = 0; G.bundleSeenByKey.clear(); G.resourceGen++; G.bundleGen = G.resourceGen; }\n"
		+ "};\n"
		+ "G.onDropId = function (id) {\n"
		+ "  if (!G.bundles.length && !G.bundleSeen.length) { return; }\n"
		+ "  var evicted = false;\n"
		+ "  for (var i = G.bundles.length - 1; i >= 0; i--) {\n"
		+ "    if (G.bundles[i].ids.indexOf(id) >= 0) {\n"
		+ "      G.bundleRemoveAt(i);\n"
		+ "      evicted = true;\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (evicted) {\n"
		+ "    G.bundleSeen.length = 0; G.bundleSeenByKey.clear(); G.resourceGen++; G.bundleGen = G.resourceGen;\n"
		+ "  } else if (G.bundleSeen.length) {\n"
		+ "    for (var si = G.bundleSeen.length - 1; si >= 0; si--) {\n"
		+ "      var sIds = G.bundleSeen[si].ids;\n"
		+ "      if (sIds && sIds.indexOf(id) >= 0) { G.seenRemoveAt(si); }\n"
		+ "    }\n"
		+ "  }\n"
		+ "};\n"
		+ "G.init = function (dev, ctx, fmt) {\n"
		+ "  G.dev = dev; G.ctx = ctx; G.fmt = fmt;\n"
		+ "  G.clearBuf = null; G.clearMod = null; G.clearPipes = {}; G.clearSlot = 0; G.blitState = null; G.layouts = {};\n"
		+ "  G.packLayouts = {}; G.packSamplers = {}; G.packMipPipes = {}; G.packMipModF = null; G.packMipModU = null; G.packMipBglF = null; G.packMipBglU = null; G.packMipPlF = null; G.packMipPlU = null; G.packMipSamp = null; G.packPrepPipes = {};\n"
		+ "  G.mdi = !!(dev && dev.features && typeof dev.features.has === 'function' && dev.features.has('chromium-experimental-multi-draw-indirect') && typeof GPURenderPassEncoder !== 'undefined' && typeof GPURenderPassEncoder.prototype.multiDrawIndexedIndirect === 'function');\n"
		+ "  G.canBundle = !G.bundleOff && !!(dev && typeof dev.createRenderBundleEncoder === 'function');\n"
		+ "  G.bundleHits = 0; G.bundleBuilds = 0; G.bundleMisses = 0; G.bundleDrawsSaved = 0;\n"
		+ "  G.invalidateBundles();\n"
		+ "  G.passColorFmts = null; G.passDepthFmt = null; G.passSampleCount = 1; G.passFmtKey = null; G.passFmtId = 0; G.passFmtIds = {}; G.nextPassFmtId = 1;\n"
		+ "  G.curPipe = 0; G.curBg = 0; G.curDynN = 0; G.curVbMask = 0; G.curIbId = 0; G.passNeedRestore = false;\n"
		+ "  dev.addEventListener('uncapturederror', function (e) {\n"
		+ "    G.errors++; G.lastError = String(e.error && e.error.message || e.error);\n"
		+ "    if (G.errors <= 20) { console.error('[webgpu] ' + G.lastError); }\n"
		+ "  });\n"
		+ "  dev.lost.then(function (info) { G.lastError = 'device lost: ' + info.reason + ' ' + info.message; G.errors++; console.error('[webgpu] ' + G.lastError); });\n"
		+ "};\n"
		+ "G.reg = [null]; G.freeIds = []; G.dropIds = [];\n"
		+ "G.put = function (o) { var id = G.freeIds.length ? G.freeIds.pop() : G.reg.length; G.reg[id] = o; return id; };\n"
		+ "G.restorePassState = function (pass) {\n"
		+ "  var R = G.reg;\n"
		+ "  if (G.curPipe && R[G.curPipe]) { pass.setPipeline(R[G.curPipe]); }\n"
		+ "  if (G.curBg && R[G.curBg]) {\n"
		+ "    if (G.curDynN === 0) { pass.setBindGroup(0, R[G.curBg]); }\n"
		+ "    else { pass.setBindGroup(0, R[G.curBg], G.curDyn, 0, G.curDynN); }\n"
		+ "  }\n"
		+ "  var mask = G.curVbMask;\n"
		+ "  for (var s = 0; mask !== 0; s++, mask >>>= 1) {\n"
		+ "    if ((mask & 1) && G.curVbId[s] && R[G.curVbId[s]]) {\n"
		+ "      pass.setVertexBuffer(s, R[G.curVbId[s]], G.curVbOff[s], G.curVbLen[s]);\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (G.curIbId && R[G.curIbId]) {\n"
		+ "    pass.setIndexBuffer(R[G.curIbId], G.curIbU32 ? 'uint32' : 'uint16', G.curIbOff, G.curIbLen);\n"
		+ "  }\n"
		+ "  G.passNeedRestore = false;\n"
		+ "};\n"
		+ "G.replayMultiDraw = function (pass, op, arg1, arg2, cnt, M, U) {\n"
		+ "  var fmtId = G.passFmtId;\n"
		+ "  if (!G.canBundle || !fmtId || cnt < G.bundleMinDraws || cnt > G.bundleMaxDraws) { return false; }\n"
		+ "  if (G.tracing && G.frames < 2) { return false; }\n"
		+ "  if (!pass || typeof pass.executeBundles !== 'function') { return false; }\n"
		+ "  if (G.bundleGen !== G.resourceGen) { G.bundles.length = 0; G.bundleByKey.clear(); G.bundleSeen.length = 0; G.bundleSeenByKey.clear(); G.bundleGen = G.resourceGen; }\n"
		+ "  var R = G.reg;\n"
		+ "  var pipeId = G.curPipe, bgId = G.curBg;\n"
		+ "  var pipe = pipeId ? R[pipeId] : null, bg = bgId ? R[bgId] : null;\n"
		+ "  if (!pipe || !bg) { return false; }\n"
		+ "  var indexed = (op === 8 || op === 9);\n"
		+ "  var ibId = indexed ? G.curIbId : 0;\n"
		+ "  var ib = indexed ? (ibId ? R[ibId] : null) : null;\n"
		+ "  if (indexed && !ib) { return false; }\n"
		+ "  var isMem = (op === 9 || op === 11);\n"
		+ "  var indBufId = isMem ? 0 : arg1;\n"
		+ "  var indBuf = isMem ? null : (indBufId ? R[indBufId] : null);\n"
		+ "  if (!isMem && !indBuf) { return false; }\n"
		+ "  var slotMask = (pipe.__slotMask !== undefined) ? pipe.__slotMask : G.curVbMask;\n"
		+ "  if ((G.curVbMask & slotMask) !== slotMask) { return false; }\n"
		+ "  var stride = indexed ? 5 : 4;\n"
		+ "  var totalInts = isMem ? (cnt * stride) : 0;\n"
		+ "  var p0 = arg1;\n"
		+ "  if (isMem && (p0 < 0 || p0 + totalInts > M.length)) { return false; }\n"
		+ "  var sh = Math.imul(fmtId ^ 0x811c9dc5, 0x01000193);\n"
		+ "  sh = Math.imul(sh ^ op, 0x01000193);\n"
		+ "  sh = Math.imul(sh ^ pipeId, 0x01000193);\n"
		+ "  sh = Math.imul(sh ^ bgId, 0x01000193);\n"
		+ "  sh = Math.imul(sh ^ cnt, 0x01000193);\n"
		+ "  var dn = G.curDynN;\n"
		+ "  sh = Math.imul(sh ^ dn, 0x01000193);\n"
		+ "  for (var di = 0; di < dn; di++) { sh = Math.imul(sh ^ G.curDyn[di], 0x01000193); }\n"
		+ "  sh = Math.imul(sh ^ slotMask, 0x01000193);\n"
		+ "  var sm = slotMask;\n"
		+ "  for (var s = 0; sm !== 0; s++, sm >>>= 1) {\n"
		+ "    if (sm & 1) {\n"
		+ "      var vid = G.curVbId[s];\n"
		+ "      if (!vid || !R[vid]) { return false; }\n"
		+ "      sh = Math.imul(sh ^ vid, 0x01000193);\n"
		+ "      sh = Math.imul(sh ^ G.curVbOff[s], 0x01000193);\n"
		+ "      sh = Math.imul(sh ^ G.curVbLen[s], 0x01000193);\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (indexed) {\n"
		+ "    sh = Math.imul(sh ^ ibId, 0x01000193);\n"
		+ "    sh = Math.imul(sh ^ G.curIbU32, 0x01000193);\n"
		+ "    sh = Math.imul(sh ^ G.curIbOff, 0x01000193);\n"
		+ "    sh = Math.imul(sh ^ G.curIbLen, 0x01000193);\n"
		+ "  }\n"
		+ "  if (!isMem) {\n"
		+ "    sh = Math.imul(sh ^ indBufId, 0x01000193);\n"
		+ "    sh = Math.imul(sh ^ arg2, 0x01000193);\n"
		+ "  }\n"
		+ "  var h1 = 0x811c9dc5 | 0, h2 = 0x9e3779b9 | 0;\n"
		+ "  if (isMem) {\n"
		+ "    var pEnd = p0 + totalInts;\n"
		+ "    for (var idx = p0; idx < pEnd; idx++) {\n"
		+ "      var v = M[idx];\n"
		+ "      h1 = Math.imul(h1 ^ v, 0x01000193);\n"
		+ "      h2 = Math.imul(h2 + v + 0x9e3779b9, 0x85ebca6b);\n"
		+ "      h2 ^= (h2 >>> 13);\n"
		+ "    }\n"
		+ "  } else {\n"
		+ "    h1 = Math.imul(indBufId ^ 0x811c9dc5, 0x01000193);\n"
		+ "    h2 = Math.imul((arg2 ^ cnt) + 0x9e3779b9, 0x85ebca6b);\n"
		+ "  }\n"
		+ "  var bk = (sh ^ h1) | 0;\n"
		+ "  var bucket = G.bundleByKey.get(bk);\n"
		+ "  if (bucket) {\n"
		+ "    for (var bi = 0; bi < bucket.length; bi++) {\n"
		+ "      var e = bucket[bi];\n"
		+ "      if (G.matchBundleState(e, fmtId, op, pipeId, bgId, cnt, slotMask, dn, ibId, indBufId, arg2, h1, h2)) {\n"
		+ "        if (isMem) {\n"
		+ "          var snap = e.draws;\n"
		+ "          if (!snap || snap.length !== totalInts) { continue; }\n"
		+ "          var eq = true;\n"
		+ "          for (var j = 0; j < totalInts; j++) { if (M[p0 + j] !== snap[j]) { eq = false; break; } }\n"
		+ "          if (!eq) { continue; }\n"
		+ "        }\n"
		+ "        e.lastFrame = G.frames;\n"
		+ "        G.execArr[0] = e.bundle;\n"
		+ "        pass.executeBundles(G.execArr);\n"
		+ "        G.execArr[0] = null;\n"
		+ "        G.passNeedRestore = true;\n"
		+ "        G.bundleHits++;\n"
		+ "        G.bundleDrawsSaved += (cnt - 1);\n"
		+ "        return true;\n"
		+ "      }\n"
		+ "    }\n"
		+ "  }\n"
		+ "  var seenBucket = G.bundleSeenByKey.get(bk);\n"
		+ "  var promote = false, seenEntry = null;\n"
		+ "  if (seenBucket) {\n"
		+ "    for (var si = 0; si < seenBucket.length; si++) {\n"
		+ "      var se = seenBucket[si];\n"
		+ "      if (G.matchBundleState(se, fmtId, op, pipeId, bgId, cnt, slotMask, dn, ibId, indBufId, arg2, h1, h2)) {\n"
		+ "        seenEntry = se;\n"
		+ "        if (se.frame < G.frames && (G.frames - se.frame) <= 6) { promote = true; }\n"
		+ "        else { se.frame = G.frames; }\n"
		+ "        break;\n"
		+ "      }\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (!promote) {\n"
		+ "    if (!seenEntry) {\n"
		+ "      var dynSnap = dn > 0 ? G.curDyn.slice(0, dn) : null;\n"
		+ "      var vbs = [], ids = [pipeId, bgId];\n"
		+ "      sm = slotMask;\n"
		+ "      for (var vs0 = 0; sm !== 0; vs0++, sm >>>= 1) {\n"
		+ "        if (sm & 1) { var vid0 = G.curVbId[vs0]; ids.push(vid0); vbs.push(vid0, G.curVbOff[vs0], G.curVbLen[vs0]); }\n"
		+ "      }\n"
		+ "      if (indexed) { ids.push(ibId); }\n"
		+ "      if (!isMem) { ids.push(indBufId); }\n"
		+ "      var rec = { bk: bk, h1: h1, h2: h2, fmtId: fmtId, op: op, pipeId: pipeId, bgId: bgId, cnt: cnt, slotMask: slotMask, dn: dn, dyn: dynSnap, vbs: vbs, ibId: ibId, ibU32: indexed ? G.curIbU32 : 0, ibOff: indexed ? G.curIbOff : 0, ibLen: indexed ? G.curIbLen : 0, indBufId: indBufId, indOff: isMem ? 0 : arg2, frame: G.frames, ids: ids, idx: -1 };\n"
		+ "      if (G.bundleSeen.length >= G.bundleSeenMax) {\n"
		+ "        var seen = G.bundleSeen, oldIdx = 0, oldFrame = seen[0].frame;\n"
		+ "        for (var oi = 1; oi < seen.length; oi++) { if (seen[oi].frame < oldFrame) { oldFrame = seen[oi].frame; oldIdx = oi; } }\n"
		+ "        G.seenRemoveAt(oldIdx);\n"
		+ "      }\n"
		+ "      G.seenAdd(rec);\n"
		+ "    }\n"
		+ "    G.bundleMisses++;\n"
		+ "    return false;\n"
		+ "  }\n"
		+ "  if (seenEntry && seenEntry.idx >= 0) { G.seenRemoveAt(seenEntry.idx); }\n"
		+ "  var bDesc = { colorFormats: G.passColorFmts.slice(), sampleCount: G.passSampleCount || 1 };\n"
		+ "  if (G.passDepthFmt) { bDesc.depthStencilFormat = G.passDepthFmt; bDesc.depthReadOnly = false; bDesc.stencilReadOnly = false; }\n"
		+ "  var bEnc;\n"
		+ "  try { bEnc = G.dev.createRenderBundleEncoder(bDesc); } catch (err) { G.canBundle = false; return false; }\n"
		+ "  bEnc.setPipeline(pipe);\n"
		+ "  if (dn === 0) { bEnc.setBindGroup(0, bg); }\n"
		+ "  else { bEnc.setBindGroup(0, bg, G.curDyn, 0, dn); }\n"
		+ "  var objs = [pipe, bg];\n"
		+ "  var tracked = !!bg.__res;\n"
		+ "  if (bg.__res) { for (var ri = 0; ri < bg.__res.length; ri++) { objs.push(bg.__res[ri]); } }\n"
		+ "  sm = slotMask;\n"
		+ "  for (var vs = 0; sm !== 0; vs++, sm >>>= 1) {\n"
		+ "    if (sm & 1) {\n"
		+ "      var vb = R[G.curVbId[vs]];\n"
		+ "      bEnc.setVertexBuffer(vs, vb, G.curVbOff[vs], G.curVbLen[vs]);\n"
		+ "      objs.push(vb);\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (indexed) {\n"
		+ "    bEnc.setIndexBuffer(ib, G.curIbU32 ? 'uint32' : 'uint16', G.curIbOff, G.curIbLen);\n"
		+ "    objs.push(ib);\n"
		+ "  }\n"
		+ "  if (op === 9) {\n"
		+ "    var q = p0;\n"
		+ "    for (var k = 0; k < cnt; k++, q += 5) { bEnc.drawIndexed(U[q], U[q + 1], U[q + 2], M[q + 3], U[q + 4]); }\n"
		+ "  } else if (op === 8) {\n"
		+ "    objs.push(indBuf);\n"
		+ "    for (var k2 = 0; k2 < cnt; k2++) { bEnc.drawIndexedIndirect(indBuf, arg2 + k2 * 20); }\n"
		+ "  } else if (op === 11) {\n"
		+ "    var q2 = p0;\n"
		+ "    for (var k3 = 0; k3 < cnt; k3++, q2 += 4) { bEnc.draw(U[q2], U[q2 + 1], U[q2 + 2], U[q2 + 3]); }\n"
		+ "  } else {\n"
		+ "    objs.push(indBuf);\n"
		+ "    for (var k4 = 0; k4 < cnt; k4++) { bEnc.drawIndirect(indBuf, arg2 + k4 * 16); }\n"
		+ "  }\n"
		+ "  var bundle = bEnc.finish();\n"
		+ "  var drawsSnap = isMem ? M.slice(p0, p0 + totalInts) : null;\n"
		+ "  var entry = { bk: bk, h1: h1, h2: h2, fmtId: fmtId, op: op, pipeId: pipeId, bgId: bgId, cnt: cnt, slotMask: slotMask, dn: dn, dyn: seenEntry.dyn, vbs: seenEntry.vbs, ibId: ibId, ibU32: indexed ? G.curIbU32 : 0, ibOff: indexed ? G.curIbOff : 0, ibLen: indexed ? G.curIbLen : 0, indBufId: indBufId, indOff: isMem ? 0 : arg2, bundle: bundle, ids: seenEntry.ids, objs: objs, tracked: tracked, draws: drawsSnap, lastFrame: G.frames, idx: -1 };\n"
		+ "  var bundles = G.bundles;\n"
		+ "  var pipeCount = 0, pipeOldIdx = -1, pipeOldFrame = 1e15;\n"
		+ "  for (var ci = 0; ci < bundles.length; ci++) {\n"
		+ "    if (bundles[ci].pipeId === pipeId) {\n"
		+ "      pipeCount++;\n"
		+ "      if (bundles[ci].lastFrame < pipeOldFrame) { pipeOldFrame = bundles[ci].lastFrame; pipeOldIdx = ci; }\n"
		+ "    }\n"
		+ "  }\n"
		+ "  if (pipeCount >= G.bundleMaxPerPipe && pipeOldIdx >= 0) {\n"
		+ "    G.bundleRemoveAt(pipeOldIdx);\n"
		+ "  } else if (bundles.length >= G.bundleMaxTotal) {\n"
		+ "    var gOldIdx = 0, gOldFrame = bundles[0].lastFrame;\n"
		+ "    for (var gi = 1; gi < bundles.length; gi++) { if (bundles[gi].lastFrame < gOldFrame) { gOldFrame = bundles[gi].lastFrame; gOldIdx = gi; } }\n"
		+ "    G.bundleRemoveAt(gOldIdx);\n"
		+ "  }\n"
		+ "  G.bundleAdd(entry);\n"
		+ "  G.bundleBuilds++;\n"
		+ "  G.execArr[0] = bundle;\n"
		+ "  pass.executeBundles(G.execArr);\n"
		+ "  G.execArr[0] = null;\n"
		+ "  G.passNeedRestore = true;\n"
		+ "  return true;\n"
		+ "};\n"
		+ "G.replay = function (pass, addr, n) {\n"
		+ "  var buf = globalThis.__teavmMemory.buffer;\n"
		+ "  if (G.memBuf !== buf) { G.memBuf = buf; G.memI32 = new Int32Array(buf); G.memU32 = new Uint32Array(buf); G.memF32 = new Float32Array(buf); }\n"
		+ "  var M = G.memI32, U = G.memU32, R = G.reg, base = addr >>> 2, i = base, end = base + n, c, k, b, bId, off, cnt, p, slot;\n"
		+ "  while (i < end) {\n"
		+ "    switch (M[i]) {\n"
		+ "      case 1: G.curPipe = M[i + 1]; if (!G.passNeedRestore) { pass.setPipeline(R[G.curPipe]); } i += 2; break;\n"
		+ "      case 2: c = M[i + 2]; G.curBg = M[i + 1]; G.curDynN = c; if (c > G.curDyn.length) { G.curDyn = G.u32 = new Uint32Array(c); } for (k = 0; k < c; k++) { G.curDyn[k] = M[i + 3 + k]; } if (!G.passNeedRestore) { if (c === 0) { pass.setBindGroup(0, R[G.curBg]); } else { pass.setBindGroup(0, R[G.curBg], G.curDyn, 0, c); } } i += 3 + c; break;\n"
		+ "      case 3: slot = M[i + 1]; b = R[M[i + 2]]; off = M[i + 3]; cnt = M[i + 4]; if (cnt <= 0 && b && typeof b.size === 'number') { cnt = Math.max(0, b.size - off); } if (slot >= 0 && slot < 16) { G.curVbId[slot] = M[i + 2]; G.curVbOff[slot] = off; G.curVbLen[slot] = cnt; G.curVbMask |= (1 << slot); } if (!G.passNeedRestore) { pass.setVertexBuffer(slot, b, off, cnt); } i += 5; break;\n"
		+ "      case 4: G.curIbId = M[i + 1]; G.curIbU32 = M[i + 2] ? 1 : 0; G.curIbOff = M[i + 3]; G.curIbLen = M[i + 4]; if (!G.passNeedRestore) { pass.setIndexBuffer(R[G.curIbId], G.curIbU32 ? 'uint32' : 'uint16', G.curIbOff, G.curIbLen); } i += 5; break;\n"
		+ "      case 5: pass.setScissorRect(M[i + 1], M[i + 2], M[i + 3], M[i + 4]); i += 5; break;\n"
		+ "      case 6: if (G.passNeedRestore) { G.restorePassState(pass); } pass.drawIndexed(M[i + 1], M[i + 2], M[i + 3], M[i + 4], M[i + 5]); G.draws++; i += 6; break;\n"
		+ "      case 7: if (G.passNeedRestore) { G.restorePassState(pass); } pass.draw(M[i + 1], M[i + 2], M[i + 3], M[i + 4]); G.draws++; i += 5; break;\n"
		+ "      case 8: bId = M[i + 1]; b = R[bId]; off = M[i + 2] >>> 0; cnt = M[i + 3]; if (G.mdi && pass.multiDrawIndexedIndirect) { if (G.passNeedRestore) { G.restorePassState(pass); } pass.multiDrawIndexedIndirect(b, off, cnt); } else if (!G.replayMultiDraw(pass, 8, bId, off, cnt, M, U)) { if (G.passNeedRestore) { G.restorePassState(pass); } for (k = 0; k < cnt; k++) { pass.drawIndexedIndirect(b, off + k * 20); } } G.draws += cnt; i += 4; break;\n"
		+ "      case 9: p = M[i + 1] >>> 2; cnt = M[i + 2]; if (!G.replayMultiDraw(pass, 9, p, 0, cnt, M, U)) { if (G.passNeedRestore) { G.restorePassState(pass); } for (k = 0; k < cnt; k++, p += 5) { pass.drawIndexed(U[p], U[p + 1], U[p + 2], M[p + 3], U[p + 4]); } } G.draws += cnt; i += 3; break;\n"
		+ "      case 10: bId = M[i + 1]; b = R[bId]; off = M[i + 2] >>> 0; cnt = M[i + 3]; if (G.mdi && pass.multiDrawIndirect) { if (G.passNeedRestore) { G.restorePassState(pass); } pass.multiDrawIndirect(b, off, cnt); } else if (!G.replayMultiDraw(pass, 10, bId, off, cnt, M, U)) { if (G.passNeedRestore) { G.restorePassState(pass); } for (k = 0; k < cnt; k++) { pass.drawIndirect(b, off + k * 16); } } G.draws += cnt; i += 4; break;\n"
		+ "      case 11: p = M[i + 1] >>> 2; cnt = M[i + 2]; if (!G.replayMultiDraw(pass, 11, p, 0, cnt, M, U)) { if (G.passNeedRestore) { G.restorePassState(pass); } for (k = 0; k < cnt; k++, p += 4) { pass.draw(U[p], U[p + 1], U[p + 2], U[p + 3]); } } G.draws += cnt; i += 3; break;\n"
		+ "      default: throw new Error('webgpu: bad command ' + M[i] + ' at ' + (i - base) + '/' + n);\n"
		+ "    }\n"
		+ "  }\n"
		+ "};\n"
		+ "G.encoder = function () { if (!G.enc) { G.enc = G.dev.createCommandEncoder(); } return G.enc; };\n"
		+ "G.submit = function () {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  if (G.enc) { G.dev.queue.submit([G.enc.finish()]); G.enc = null; }\n"
		+ "  G.frames++;\n"
		+ "  G.clearSlot = 0;\n"
		+ "  if (G.dropIds.length) { for (var di = 0; di < G.dropIds.length; di++) { var id = G.dropIds[di]; G.onDropId(id); if (G.reg[id] !== null && G.reg[id] !== undefined) { G.reg[id] = null; G.freeIds.push(id); } } G.dropIds.length = 0; }\n"
		+ "  if (G.trash.length) { var trash = G.trash; G.trash = []; for (var i = 0; i < trash.length; i++) { G.onDestroy(trash[i]); try { trash[i].destroy(); } catch (e) {} } }\n"
		+ "  if (G.reads.length) { var reads = G.reads; G.reads = []; reads.forEach(G.finishRead); }\n"
		+ "};\n"
		+ "G.buffer = function (size, usage, label) { return G.dev.createBuffer({ size: size, usage: usage, label: label || undefined }); };\n"
		+ "G.texture = function (w, h, layers, mips, format, usage, label) {\n"
		+ "  return G.dev.createTexture({ size: { width: w, height: h, depthOrArrayLayers: layers }, mipLevelCount: mips, format: format, usage: usage, label: label || undefined });\n"
		+ "};\n"
		+ "G.view = function (tex, baseMip, mips, dimension) { var v = tex.createView({ dimension: dimension, baseMipLevel: baseMip, mipLevelCount: mips }); v.__tex = tex; return v; };\n"
		+ "G.sampler = function (au, av, mag, min, aniso, hasMaxLod, maxLod) {\n"
		+ "  var mip = min === 'nearest' ? 'nearest' : 'linear';\n"
		+ "  var d = { addressModeU: au, addressModeV: av, addressModeW: 'clamp-to-edge', magFilter: mag, minFilter: min, mipmapFilter: mip };\n"
		+ "  if (hasMaxLod) { d.lodMaxClamp = Math.max(0, maxLod); }\n"
		+ "  if (aniso > 1 && mag === 'linear' && min === 'linear' && mip === 'linear') { d.maxAnisotropy = aniso; }\n"
		+ "  return G.dev.createSampler(d);\n"
		+ "};\n"
		+ "G.module = function (code, label) {\n"
		+ "  var m = G.dev.createShaderModule({ code: code, label: label });\n"
		+ "  m.getCompilationInfo().then(function (info) {\n"
		+ "    for (var i = 0; i < info.messages.length; i++) { var msg = info.messages[i]; if (msg.type === 'error') { G.errors++; G.lastError = label + ': ' + msg.message; console.error('[webgpu] shader ' + label + ':' + msg.lineNum + ' ' + msg.message); } }\n"
		+ "  });\n"
		+ "  return m;\n"
		+ "};\n"
		+ "G.layout = function (entriesJson, label) {\n"
		+ "  var cached = G.layouts[entriesJson];\n"
		+ "  if (cached) { return cached; }\n"
		+ "  var src = JSON.parse(entriesJson), entries = [];\n"
		+ "  for (var i = 0; i < src.length; i++) {\n"
		+ "    var e = src[i], out = { binding: e.b, visibility: e.v };\n"
		+ "    if (e.k === 'uniform') { out.buffer = { type: 'uniform', hasDynamicOffset: e.dyn !== undefined ? !!e.dyn : true }; }\n"
		+ "    else if (e.k === 'storage') { out.buffer = { type: 'read-only-storage', hasDynamicOffset: !!e.dyn }; }\n"
		+ "    else if (e.k === 'sampler') { out.sampler = { type: e.st || (e.d ? 'non-filtering' : 'filtering') }; }\n"
		+ "    else if (e.k === 'texture_cube') { out.texture = { sampleType: e.st || 'float', viewDimension: 'cube' }; }\n"
		+ "    else { out.texture = { sampleType: e.st || (e.d ? 'unfilterable-float' : 'float'), viewDimension: e.dim || '2d' }; }\n"
		+ "    entries.push(out);\n"
		+ "  }\n"
		+ "  var bgl = G.dev.createBindGroupLayout({ entries: entries, label: label });\n"
		+ "  var res = { bgl: bgl, pl: G.dev.createPipelineLayout({ bindGroupLayouts: [bgl], label: label }) };\n"
		+ "  G.layouts[entriesJson] = res;\n"
		+ "  return res;\n"
		+ "};\n"
		+ "G.slotMaskOf = function (desc) {\n"
		+ "  var bufs = desc && desc.vertex && desc.vertex.buffers;\n"
		+ "  if (!bufs) { return 0; }\n"
		+ "  var m = 0;\n"
		+ "  for (var i = 0; i < bufs.length && i < 31; i++) { if (bufs[i]) { m |= (1 << i); } }\n"
		+ "  return m;\n"
		+ "};\n"
		+ "G.pipelineDesc = function (vert, frag, layout, descJson, label) {\n"
		+ "  var d = JSON.parse(descJson);\n"
		+ "  var desc = { label: label, layout: layout.pl,\n"
		+ "    vertex: { module: vert, entryPoint: 'main', buffers: d.buffers },\n"
		+ "    primitive: { topology: d.topology, cullMode: d.cull, frontFace: 'cw' },\n"
		+ "    multisample: { count: 1 } };\n"
		+ "  if (d.strip) { desc.primitive.stripIndexFormat = d.strip; }\n"
		+ "  if (d.depth) { desc.depthStencil = { format: d.depth.format, depthWriteEnabled: d.depth.write, depthCompare: d.depth.compare, depthBias: d.depth.bias, depthBiasSlopeScale: d.depth.slope }; }\n"
		+ "  if (frag) { desc.fragment = { module: frag, entryPoint: 'main', targets: d.targets }; }\n"
		+ "  return desc;\n"
		+ "};\n"
		+ "G.pipeline = function (vert, frag, layout, descJson, label) {\n"
		+ "  var desc = G.pipelineDesc(vert, frag, layout, descJson, label);\n"
		+ "  var sm = G.slotMaskOf(desc);\n"
		+ "  G.dev.pushErrorScope('validation');\n"
		+ "  var p = G.dev.createRenderPipeline(desc);\n"
		+ "  if (p) { p.__slotMask = sm; }\n"
		+ "  G.dev.popErrorScope().then(function (err) { if (err) { G.errors++; G.lastError = label + ': ' + err.message; console.error('[webgpu] pipeline ' + label + ': ' + err.message); } });\n"
		+ "  return p;\n"
		+ "};\n"
		+ "G.pipelineAsync = function (vert, frag, layout, descJson, label, fn) {\n"
		+ "  if (!G.dev || typeof G.dev.createRenderPipelineAsync !== 'function') { return; }\n"
		+ "  var desc = G.pipelineDesc(vert, frag, layout, descJson, label);\n"
		+ "  var sm = G.slotMaskOf(desc);\n"
		+ "  try {\n"
		+ "    G.dev.createRenderPipelineAsync(desc).then(function (p) { if (p) { p.__slotMask = sm; fn(p); } }, function () {});\n"
		+ "  } catch (e) {}\n"
		+ "};\n"
		+ "G.passBegin = function () { G.pc = []; G.pcFmts = []; G.pd = null; G.passSampleCount = 1; };\n"
		+ "G.passColor = function (view, tex, clear, r, g, b, a) {\n"
		+ "  G.lastColorTex = tex;\n"
		+ "  G.pc.push({ view: view, loadOp: clear ? 'clear' : 'load', storeOp: 'store', clearValue: { r: r, g: g, b: b, a: a } });\n"
		+ "  if (G.pcFmts) { G.pcFmts.push(tex && tex.format ? tex.format : null); }\n"
		+ "  if (tex && tex.sampleCount > 1) { G.passSampleCount = tex.sampleCount; }\n"
		+ "};\n"
		+ "G.passDepth = function (view, clear, depth) {\n"
		+ "  G.pd = { view: view, depthLoadOp: clear ? 'clear' : 'load', depthStoreOp: 'store', depthClearValue: depth };\n"
		+ "};\n"
		+ "G.passStart = function (label, depthFmt) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var d = { colorAttachments: G.pc, label: label };\n"
		+ "  if (G.pd) { d.depthStencilAttachment = G.pd; }\n"
		+ "  G.pass = G.encoder().beginRenderPass(d); G.passes++;\n"
		+ "  G.passColorFmts = G.pcFmts;\n"
		+ "  G.passDepthFmt = G.pd ? (depthFmt || null) : null;\n"
		+ "  G.passSampleCount = G.passSampleCount || 1;\n"
		+ "  G.passFmtKey = null; G.passFmtId = 0;\n"
		+ "  if (G.passColorFmts && (!G.pd || G.passDepthFmt)) {\n"
		+ "    var okFmt = true, fk = '';\n"
		+ "    for (var fi = 0; fi < G.pc.length; fi++) {\n"
		+ "      if (fi > 0) { fk += ','; }\n"
		+ "      var cf = G.passColorFmts[fi];\n"
		+ "      if (G.pc[fi] && !cf) { okFmt = false; break; }\n"
		+ "      fk += (cf || '-');\n"
		+ "    }\n"
		+ "    if (okFmt) {\n"
		+ "      fk += '|' + (G.passDepthFmt || '-') + '|' + G.passSampleCount;\n"
		+ "      G.passFmtKey = fk;\n"
		+ "      var fid = G.passFmtIds[fk];\n"
		+ "      if (!fid) { fid = G.passFmtIds[fk] = G.nextPassFmtId++; }\n"
		+ "      G.passFmtId = fid;\n"
		+ "    }\n"
		+ "  }\n"
		+ "  G.curPipe = 0; G.curBg = 0; G.curDynN = 0; G.curVbMask = 0; G.curIbId = 0; G.passNeedRestore = false;\n"
		+ "  if (G.tracing && G.frames < 2) { G.tr('pass ' + label + ' color=' + d.colorAttachments.map(function (c) { return c ? (c.loadOp + ' ' + (c.view.label || '')) : 'null'; }).join(';') + ' depth=' + (d.depthStencilAttachment ? d.depthStencilAttachment.depthLoadOp + ' ' + d.depthStencilAttachment.depthClearValue : 'none')); G.pass = G.wrapPass(G.pass); }\n"
		+ "  G.pc = null; G.pcFmts = null; G.pd = null;\n"
		+ "  return G.pass;\n"
		+ "};\n"
		+ "G.passEnd = function () {\n"
		+ "  if (G.pass) { G.pass.end(); G.pass = null; }\n"
		+ "  G.passColorFmts = null; G.passDepthFmt = null; G.passFmtKey = null; G.passFmtId = 0;\n"
		+ "  G.curPipe = 0; G.curBg = 0; G.curDynN = 0; G.curVbMask = 0; G.curIbId = 0; G.passNeedRestore = false;\n"
		+ "};\n"
		+ "G.wrapPass = function (p) {\n"
		+ "  var w = { end: function () { p.end(); } };\n"
		+ "  w.setPipeline = function (x) { G.tr('  pipeline ' + x.label); p.setPipeline(x); };\n"
		+ "  w.setBindGroup = function (i, g, o, st, n) { G.tr('  bind ' + (g.__desc || '?') + ' dyn=[' + (o ? Array.prototype.slice.call(o, st || 0, (st || 0) + (n === undefined ? o.length : n)).join(',') : '') + ']'); p.setBindGroup.apply(p, arguments); };\n"
		+ "  w.setVertexBuffer = function (s, b, o, n) { G.tr('  vb' + s + ' ' + (b.label || 'buf') + '#' + b.size + '@' + o + '+' + n); p.setVertexBuffer(s, b, o, n); };\n"
		+ "  w.setIndexBuffer = function (b, f, o, n) { G.tr('  ib ' + (b.label || 'buf') + '#' + b.size + '@' + o + '+' + n + ' ' + f); p.setIndexBuffer(b, f, o, n); };\n"
		+ "  w.setScissorRect = function (x, y, ww, h) { G.tr('  scissor ' + [x, y, ww, h].join(',')); p.setScissorRect(x, y, ww, h); };\n"
		+ "  w.drawIndexed = function (c, i, f, bv, fi) { G.tr('  drawIndexed ' + [c, i, f, bv, fi].join(',')); p.drawIndexed(c, i, f, bv, fi); };\n"
		+ "  w.draw = function (c, i, f, fi) { G.tr('  draw ' + [c, i, f, fi].join(',')); p.draw(c, i, f, fi); };\n"
		+ "  w.drawIndexedIndirect = function (b, o) { G.tr('  drawIndexedIndirect ' + (b.label || 'buf') + '@' + o); p.drawIndexedIndirect(b, o); };\n"
		+ "  w.drawIndirect = function (b, o) { G.tr('  drawIndirect ' + (b.label || 'buf') + '@' + o); p.drawIndirect(b, o); };\n"
		+ "  if (p.multiDrawIndexedIndirect) { w.multiDrawIndexedIndirect = function (b, o, c) { G.tr('  multiDrawIndexedIndirect ' + (b.label || 'buf') + '@' + o + 'x' + c); p.multiDrawIndexedIndirect(b, o, c); }; }\n"
		+ "  if (p.multiDrawIndirect) { w.multiDrawIndirect = function (b, o, c) { G.tr('  multiDrawIndirect ' + (b.label || 'buf') + '@' + o + 'x' + c); p.multiDrawIndirect(b, o, c); }; }\n"
		+ "  if (p.executeBundles) { w.executeBundles = function (bs) { G.tr('  executeBundles x' + bs.length); p.executeBundles(bs); }; }\n"
		+ "  return w;\n"
		+ "};\n"
		+ "G.mipView = function (tex, m) { var c = tex.__mipViews || (tex.__mipViews = []); return c[m] || (c[m] = tex.createView({ dimension: '2d', baseMipLevel: m, mipLevelCount: 1, baseArrayLayer: 0, arrayLayerCount: 1 })); };\n"
		+ "G.clearColor = function (tex, r, g, b, a) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  for (var m = 0; m < tex.mipLevelCount; m++) {\n"
		+ "    var p = G.encoder().beginRenderPass({ colorAttachments: [{ view: G.mipView(tex, m), loadOp: 'clear', storeOp: 'store', clearValue: { r: r, g: g, b: b, a: a } }] });\n"
		+ "    p.end();\n"
		+ "  }\n"
		+ "};\n"
		+ "G.clearDepth = function (tex, depth) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  for (var m = 0; m < tex.mipLevelCount; m++) {\n"
		+ "    var p = G.encoder().beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: G.mipView(tex, m), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: depth } });\n"
		+ "    p.end();\n"
		+ "  }\n"
		+ "};\n"
		+ "G.clearColorAndDepth = function (tex, r, g, b, a, depthTex, depth) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  if (tex.mipLevelCount !== depthTex.mipLevelCount || tex.width !== depthTex.width || tex.height !== depthTex.height) {\n"
		+ "    G.clearColor(tex, r, g, b, a);\n"
		+ "    G.clearDepth(depthTex, depth);\n"
		+ "    return;\n"
		+ "  }\n"
		+ "  for (var m = 0; m < tex.mipLevelCount; m++) {\n"
		+ "    var p = G.encoder().beginRenderPass({\n"
		+ "      colorAttachments: [{ view: G.mipView(tex, m), loadOp: 'clear', storeOp: 'store', clearValue: { r: r, g: g, b: b, a: a } }],\n"
		+ "      depthStencilAttachment: { view: G.mipView(depthTex, m), depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: depth }\n"
		+ "    });\n"
		+ "    p.end();\n"
		+ "  }\n"
		+ "};\n"
		+ "G.clearCode = 'struct C { color: vec4<f32>, depth: f32 }; @group(0) @binding(0) var<uniform> c: C;\\n'\n"
		+ "  + '@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> { let x = f32(i32(i & 1u) * 4 - 1); let y = f32(i32(i & 2u) * 2 - 1); return vec4<f32>(x, y, 0.0, 1.0); }\\n'\n"
		+ "  + 'struct FO { @location(0) color: vec4<f32>, @builtin(frag_depth) depth: f32 };\\n'\n"
		+ "  + '@fragment fn fs() -> FO { var o: FO; o.color = c.color; o.depth = c.depth; return o; }\\n';\n"
		+ "G.clearPipes = {}; G.clearMod = null; G.clearBuf = null; G.clearF32 = new Float32Array(8); G.clearDyn = new Uint32Array(1); G.clearSlot = 0;\n"
		+ "G.clearRegion = function (tex, depthTex, r, g, b, a, depth, x, y, w, h, mip) {\n"
		+ "  mip = mip || 0; var tw = Math.max(1, tex.width >> mip), th = Math.max(1, tex.height >> mip);\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var top = Math.max(0, Math.min(th, y));\n"
		+ "  var sx = Math.max(0, Math.min(tw, x)), sw = Math.max(0, Math.min(tw - sx, w)), sh = Math.max(0, Math.min(th - top, h));\n"
		+ "  if (sw === 0 || sh === 0) { return; }\n"
		+ "  if (!G.clearBuf) {\n"
		+ "    G.clearBuf = G.dev.createBuffer({ size: 4096, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'region-clear' });\n"
		+ "  }\n"
		+ "  var key = tex.format + '|' + (depthTex ? depthTex.format : '-');\n"
		+ "  var st = G.clearPipes[key];\n"
		+ "  if (!st) {\n"
		+ "    var m = G.clearMod || (G.clearMod = G.dev.createShaderModule({ code: G.clearCode, label: 'region-clear' }));\n"
		+ "    var bgl = G.dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: 3, buffer: { type: 'uniform', hasDynamicOffset: true } }] });\n"
		+ "    var desc = { label: 'region-clear', layout: G.dev.createPipelineLayout({ bindGroupLayouts: [bgl] }),\n"
		+ "      vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: tex.format }] }, primitive: { topology: 'triangle-list' } };\n"
		+ "    if (depthTex) { desc.depthStencil = { format: depthTex.format, depthWriteEnabled: true, depthCompare: 'always' }; }\n"
		+ "    var stBg = G.dev.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: G.clearBuf, offset: 0, size: 32 } }] });\n"
		+ "    st = G.clearPipes[key] = { bgl: bgl, bg: stBg, pipeline: G.dev.createRenderPipeline(desc) };\n"
		+ "  }\n"
		+ "  var f = G.clearF32; f[0] = r; f[1] = g; f[2] = b; f[3] = a; f[4] = depth; f[5] = 0; f[6] = 0; f[7] = 0;\n"
		+ "  var bg;\n"
		+ "  if (G.clearSlot < 16) {\n"
		+ "    var off = G.clearSlot * 256;\n"
		+ "    G.clearSlot++;\n"
		+ "    G.dev.queue.writeBuffer(G.clearBuf, off, f);\n"
		+ "    G.clearDyn[0] = off;\n"
		+ "    bg = st.bg;\n"
		+ "  } else {\n"
		+ "    var ub = G.dev.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'region-clear' });\n"
		+ "    G.dev.queue.writeBuffer(ub, 0, f);\n"
		+ "    G.trash.push(ub);\n"
		+ "    bg = G.dev.createBindGroup({ layout: st.bgl, entries: [{ binding: 0, resource: { buffer: ub, offset: 0, size: 32 } }] });\n"
		+ "    G.clearDyn[0] = 0;\n"
		+ "  }\n"
		+ "  var d = { colorAttachments: [{ view: G.mipView(tex, mip), loadOp: 'load', storeOp: 'store' }] };\n"
		+ "  if (depthTex) { d.depthStencilAttachment = { view: G.mipView(depthTex, mip), depthLoadOp: 'load', depthStoreOp: 'store' }; }\n"
		+ "  var p = G.encoder().beginRenderPass(d);\n"
		+ "  p.setScissorRect(sx, top, sw, sh); p.setPipeline(st.pipeline); p.setBindGroup(0, bg, G.clearDyn, 0, 1); p.draw(3, 1, 0, 0); p.end();\n"
		+ "};\n"
		+ "G.readTexture = function (tex, mip, x, y, w, h, bpp, fn) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var row = w * bpp, padded = (row + 255) & ~255;\n"
		+ "  var staging = G.dev.createBuffer({ size: padded * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST, label: 'readback' });\n"
		+ "  G.encoder().copyTextureToBuffer({ texture: tex, mipLevel: mip, origin: { x: x, y: y, z: 0 } }, { buffer: staging, bytesPerRow: padded, rowsPerImage: h }, { width: w, height: h, depthOrArrayLayers: 1 });\n"
		+ "  G.reads.push({ staging: staging, row: row, padded: padded, h: h, fn: fn });\n"
		+ "};\n"
		+ "G.finishRead = function (r) {\n"
		+ "  r.staging.mapAsync(GPUMapMode.READ).then(function () {\n"
		+ "    var src = new Int8Array(r.staging.getMappedRange()), out = new Int8Array(r.row * r.h);\n"
		+ "    for (var i = 0; i < r.h; i++) { out.set(src.subarray(i * r.padded, i * r.padded + r.row), i * r.row); }\n"
		+ "    r.staging.unmap(); r.staging.destroy();\n"
		+ "    r.fn(out);\n"
		+ "  }, function (e) { G.errors++; G.lastError = 'readback: ' + e; console.error('[webgpu] readback failed', e); r.fn(new Int8Array(r.row * r.h)); });\n"
		+ "};\n"
		+ "G.blitCode = 'struct VO { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };\\n'\n"
		+ "  + '@vertex fn vs(@builtin(vertex_index) i: u32) -> VO { var o: VO; let x = f32(i32(i & 1u) * 4 - 1); let y = f32(i32(i & 2u) * 2 - 1);'\n"
		+ "  + ' o.pos = vec4<f32>(x, y, 0.0, 1.0); o.uv = vec2<f32>((x + 1.0) * 0.5, (y + 1.0) * 0.5); return o; }\\n'\n"
		+ "  + '@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler;\\n'\n"
		+ "  + '@fragment fn fs(i: VO) -> @location(0) vec4<f32> { return vec4<f32>(textureSample(t, s, i.uv).rgb, 1.0); }\\n';\n"
		+ "G.blit = function (view) {\n"
		+ "  if (!G.ctx) { return false; }\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var st = G.blitState;\n"
		+ "  if (!st) {\n"
		+ "    var m = G.dev.createShaderModule({ code: G.blitCode, label: 'present-blit' });\n"
		+ "    var bgl = G.dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2, texture: { sampleType: 'float' } }, { binding: 1, visibility: 2, sampler: { type: 'non-filtering' } }] });\n"
		+ "    st = G.blitState = {\n"
		+ "      bgl: bgl,\n"
		+ "      pipeline: G.dev.createRenderPipeline({ label: 'present-blit', layout: G.dev.createPipelineLayout({ bindGroupLayouts: [bgl] }),\n"
		+ "        vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: G.fmt }] }, primitive: { topology: 'triangle-list' } }),\n"
		+ "      sampler: G.dev.createSampler({ magFilter: 'nearest', minFilter: 'nearest' }), view: null, group: null };\n"
		+ "  }\n"
		+ "  if (st.view !== view) { st.view = view; st.group = G.dev.createBindGroup({ layout: st.bgl, entries: [{ binding: 0, resource: view }, { binding: 1, resource: st.sampler }] }); }\n"
		+ "  var p = G.encoder().beginRenderPass({ colorAttachments: [{ view: G.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });\n"
		+ "  p.setPipeline(st.pipeline); p.setBindGroup(0, st.group); p.draw(3, 1, 0, 0); p.end(); G.blits++;\n"
		+ "  return true;\n"
		+ "};\n"
		+ "G.debugStats = function () {\n"
		+ "  var t = G.lastColorTex; if (!t) { return Promise.resolve(null); }\n"
		+ "  return new Promise(function (ok) { G.readTexture(t, 0, 0, 0, t.width, t.height, 4, function (px) {\n"
		+ "    var sum = 0, nz = 0; for (var i = 0; i < px.length; i += 4) { var v = (px[i] & 255) + (px[i + 1] & 255) + (px[i + 2] & 255); sum += v; if (v > 30) { nz++; } }\n"
		+ "    ok({ w: t.width, h: t.height, format: t.format, mean: +(sum / (px.length / 4 * 3)).toFixed(1), nonblack: +(nz / (px.length / 4)).toFixed(3) });\n"
		+ "  }); G.submit(); });\n"
		+ "};\n"
		+ "G.hasFeature = function (name) {\n"
		+ "  return !!(G.dev && G.dev.features && typeof G.dev.features.has === 'function' && G.dev.features.has(name));\n"
		+ "};\n"
		+ "G.limit = function (name, fallback) {\n"
		+ "  var l = G.dev && G.dev.limits;\n"
		+ "  var v = l ? l[name] : undefined;\n"
		+ "  return (typeof v === 'number' && isFinite(v)) ? (v > 2147483647 ? 2147483647 : (v | 0)) : fallback;\n"
		+ "};\n"
		+ "G.flushEncoder = function () {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  if (G.enc) { G.dev.queue.submit([G.enc.finish()]); G.enc = null; }\n"
		+ "};\n"
		+ "G.viewWidth = function (vh) {\n"
		+ "  var v = vh > 0 ? G.reg[vh] : null;\n"
		+ "  return (v && v.__tex && v.__tex.width) ? (v.__tex.width | 0) : 0;\n"
		+ "};\n"
		+ "G.viewHeight = function (vh) {\n"
		+ "  var v = vh > 0 ? G.reg[vh] : null;\n"
		+ "  return (v && v.__tex && v.__tex.height) ? (v.__tex.height | 0) : 0;\n"
		+ "};\n"
		+ "G.passColorHandle = function (vh, fmt, clear, r, g, b, a) {\n"
		+ "  var v = vh > 0 ? G.reg[vh] : null;\n"
		+ "  if (!v) { G.pc.push(null); if (G.pcFmts) { G.pcFmts.push(null); } return; }\n"
		+ "  var tex = v.__tex || null;\n"
		+ "  if (tex) { G.lastColorTex = tex; }\n"
		+ "  G.pc.push({ view: v, loadOp: clear ? 'clear' : 'load', storeOp: 'store', clearValue: { r: r, g: g, b: b, a: a } });\n"
		+ "  if (G.pcFmts) { G.pcFmts.push(fmt || (tex && tex.format) || null); }\n"
		+ "  if (tex && tex.sampleCount > 1) { G.passSampleCount = tex.sampleCount; }\n"
		+ "};\n"
		+ "G.passDepthHandle = function (vh, clear, depth) {\n"
		+ "  var v = vh > 0 ? G.reg[vh] : null;\n"
		+ "  if (!v) { return; }\n"
		+ "  G.pd = { view: v, depthLoadOp: clear ? 'clear' : 'load', depthStoreOp: 'store', depthClearValue: depth };\n"
		+ "};\n";

	static final String HELPER_PACK = ""
		+ "var G = window.__mcgpu;\n"
		+ "G.packCreateBuffer = function (size, usage, label) {\n"
		+ "  if (!G.dev) { return 0; }\n"
		+ "  var u = usage || (64 | 8);\n"
		+ "  var sz = Math.max(4, (size + 3) & ~3);\n"
		+ "  if (u & 64) { sz = (sz + 15) & ~15; }\n"
		+ "  var hasScope = typeof G.dev.pushErrorScope === 'function';\n"
		+ "  if (hasScope) { G.dev.pushErrorScope('validation'); }\n"
		+ "  var b = null;\n"
		+ "  try { b = G.dev.createBuffer({ size: sz, usage: u, label: label || 'pack-buf' }); } catch (e) { b = null; }\n"
		+ "  if (hasScope) { G.dev.popErrorScope().then(function (err) { if (err) { console.warn('[webgpu-pack] buffer ' + (label || '') + ': ' + err.message); } }, function () {}); }\n"
		+ "  return b ? G.put(b) : 0;\n"
		+ "};\n"
		+ "G.packTexture = function (w, h, depthOrLayers, mips, formatStr, usageFlags, dimStr, label) {\n"
		+ "  if (!G.dev || w <= 0 || h <= 0) { return 0; }\n"
		+ "  var dim = dimStr || '2d';\n"
		+ "  if (dim === 'cube' || dim === '2d-array' || dim === 'cube-array') { dim = '2d'; }\n"
		+ "  var u = usageFlags > 0 ? usageFlags : (4 | 2 | 1);\n"
		+ "  var hasScope = typeof G.dev.pushErrorScope === 'function';\n"
		+ "  if (hasScope) { G.dev.pushErrorScope('validation'); }\n"
		+ "  var t = null;\n"
		+ "  try {\n"
		+ "    t = G.dev.createTexture({\n"
		+ "      size: { width: w, height: h, depthOrArrayLayers: Math.max(1, depthOrLayers || 1) },\n"
		+ "      mipLevelCount: Math.max(1, mips || 1),\n"
		+ "      dimension: dim,\n"
		+ "      format: formatStr,\n"
		+ "      usage: u,\n"
		+ "      label: label || 'pack-tex'\n"
		+ "    });\n"
		+ "  } catch (e) { console.warn('[webgpu-pack] texture ' + (label || '') + ': ' + e); t = null; }\n"
		+ "  if (hasScope) { G.dev.popErrorScope().then(function (err) { if (err) { console.warn('[webgpu-pack] texture validation ' + (label || '') + ': ' + err.message); } }, function () {}); }\n"
		+ "  return t ? G.put(t) : 0;\n"
		+ "};\n"
		+ "G.packTextureView = function (texHandle, dimStr, aspectStr, baseMip, mipCount) {\n"
		+ "  var tex = texHandle > 0 ? G.reg[texHandle] : null;\n"
		+ "  if (!tex || typeof tex.createView !== 'function') { return 0; }\n"
		+ "  var d = {};\n"
		+ "  if (dimStr) { d.dimension = dimStr; }\n"
		+ "  if (aspectStr) { d.aspect = aspectStr; }\n"
		+ "  if (baseMip >= 0) { d.baseMipLevel = baseMip; }\n"
		+ "  if (mipCount > 0) { d.mipLevelCount = mipCount; }\n"
		+ "  var hasScope = typeof G.dev.pushErrorScope === 'function';\n"
		+ "  if (hasScope) { G.dev.pushErrorScope('validation'); }\n"
		+ "  var v = null;\n"
		+ "  try { v = tex.createView(d); } catch (e) { v = null; }\n"
		+ "  if (hasScope) { G.dev.popErrorScope().then(function (err) { if (err) { console.warn('[webgpu-pack] view validation: ' + err.message); } }, function () {}); }\n"
		+ "  if (!v) { return 0; }\n"
		+ "  v.__tex = tex;\n"
		+ "  return G.put(v);\n"
		+ "};\n"
		+ "G.packSampler = function (linear, repeat, compareLessEqual, mipLinear) {\n"
		+ "  if (!G.dev) { return 0; }\n"
		+ "  var key = (linear ? 1 : 0) | (repeat ? 2 : 0) | (compareLessEqual ? 4 : 0) | (mipLinear ? 8 : 0);\n"
		+ "  if (G.packSamplers[key]) { return G.packSamplers[key]; }\n"
		+ "  var addr = repeat ? 'repeat' : 'clamp-to-edge';\n"
		+ "  var flt = linear ? 'linear' : 'nearest';\n"
		+ "  var mip = mipLinear ? 'linear' : 'nearest';\n"
		+ "  var d = { addressModeU: addr, addressModeV: addr, addressModeW: addr, magFilter: flt, minFilter: flt, mipmapFilter: mip };\n"
		+ "  if (compareLessEqual) { d.compare = 'less-equal'; }\n"
		+ "  var s = G.dev.createSampler(d);\n"
		+ "  s.__cachedSampler = true;\n"
		+ "  var id = G.put(s);\n"
		+ "  G.packSamplers[key] = id;\n"
		+ "  return id;\n"
		+ "};\n"
		+ "G.destroyPackObj = function (handle) {\n"
		+ "  if (!handle || handle <= 0) { return; }\n"
		+ "  var o = G.reg[handle];\n"
		+ "  if (!o || o.__cachedSampler || o.__dropped) { return; }\n"
		+ "  o.__dropped = true;\n"
		+ "  if (o.__packLayout && o.__cacheKey && G.packLayouts[o.__cacheKey] === handle) { delete G.packLayouts[o.__cacheKey]; }\n"
		+ "  G.onDropId(handle);\n"
		+ "  G.onDestroy(o);\n"
		+ "  G.dropIds.push(handle);\n"
		+ "  if (typeof o.destroy === 'function') { G.trash.push(o); }\n"
		+ "};\n"
		+ "G.packShaderModule = function (wgsl, label) {\n"
		+ "  if (!G.dev || !wgsl) { return 0; }\n"
		+ "  var hasScope = typeof G.dev.pushErrorScope === 'function';\n"
		+ "  if (hasScope) { G.dev.pushErrorScope('validation'); }\n"
		+ "  var m = null;\n"
		+ "  try { m = G.dev.createShaderModule({ code: wgsl, label: label || 'pack-shader' }); } catch (e) { console.warn('[webgpu-pack] shader exception ' + (label || '') + ': ' + e); m = null; }\n"
		+ "  if (hasScope) {\n"
		+ "    G.dev.popErrorScope().then(function (err) {\n"
		+ "      if (err) { if (m) { m.__packInvalid = true; m.__packError = err.message || String(err); } console.warn('[webgpu-pack] shader validation ' + (label || '') + ': ' + (err.message || err)); }\n"
		+ "    }, function () {});\n"
		+ "  }\n"
		+ "  if (m && typeof m.getCompilationInfo === 'function') {\n"
		+ "    m.getCompilationInfo().then(function (info) {\n"
		+ "      if (!info || !info.messages) { return; }\n"
		+ "      for (var i = 0; i < info.messages.length; i++) {\n"
		+ "        var msg = info.messages[i];\n"
		+ "        if (msg.type === 'error') {\n"
		+ "          m.__packInvalid = true;\n"
		+ "          m.__packError = (m.__packError ? m.__packError + '; ' : '') + 'L' + msg.lineNum + ':' + msg.linePos + ' ' + msg.message;\n"
		+ "          console.warn('[webgpu-pack] wgsl ' + (label || '') + ':' + msg.lineNum + ':' + msg.linePos + ' ' + msg.message);\n"
		+ "        }\n"
		+ "      }\n"
		+ "    }, function () {});\n"
		+ "  }\n"
		+ "  return m ? G.put(m) : 0;\n"
		+ "};\n"
		+ "G.packLayout = function (specJson) {\n"
		+ "  if (!G.dev || !specJson) { return 0; }\n"
		+ "  var cached = G.packLayouts[specJson];\n"
		+ "  if (cached && G.reg[cached]) { return cached; }\n"
		+ "  var parsed = JSON.parse(specJson);\n"
		+ "  var src = Array.isArray(parsed) ? parsed : (parsed && parsed.entries ? parsed.entries : []);\n"
		+ "  var label = (!Array.isArray(parsed) && parsed && parsed.label) ? parsed.label : 'pack-bgl';\n"
		+ "  var entries = [], dynCount = 0;\n"
		+ "  for (var i = 0; i < src.length; i++) {\n"
		+ "    var e = src[i];\n"
		+ "    var binding = (e.binding !== undefined) ? e.binding : e.b;\n"
		+ "    var vis = (e.visibility !== undefined) ? e.visibility : (e.v !== undefined ? e.v : 3);\n"
		+ "    var out = { binding: binding, visibility: vis };\n"
		+ "    if (e.buffer) {\n"
		+ "      out.buffer = { type: e.buffer.type || 'uniform', hasDynamicOffset: !!e.buffer.hasDynamicOffset };\n"
		+ "      if (out.buffer.hasDynamicOffset) { dynCount++; }\n"
		+ "    } else if (e.texture) {\n"
		+ "      out.texture = { sampleType: e.texture.sampleType || 'float', viewDimension: e.texture.viewDimension || '2d' };\n"
		+ "    } else if (e.sampler) {\n"
		+ "      out.sampler = { type: e.sampler.type || 'filtering' };\n"
		+ "    } else if (e.storageTexture) {\n"
		+ "      out.storageTexture = e.storageTexture;\n"
		+ "    } else {\n"
		+ "      var k = e.kind || e.k || '';\n"
		+ "      if (k === 'uniform' || k === 'buffer' || k === 'buf') {\n"
		+ "        var hasDyn = (e.hasDynamicOffset !== undefined) ? !!e.hasDynamicOffset : ((e.dynamic !== undefined) ? !!e.dynamic : (e.dyn !== undefined ? !!e.dyn : true));\n"
		+ "        out.buffer = { type: e.bufferType || e.type || 'uniform', hasDynamicOffset: hasDyn };\n"
		+ "        if (hasDyn) { dynCount++; }\n"
		+ "      } else if (k === 'storage' || k === 'read-only-storage') {\n"
		+ "        var sDyn = !!(e.hasDynamicOffset || e.dynamic || e.dyn);\n"
		+ "        out.buffer = { type: k === 'storage' ? (e.bufferType || 'read-only-storage') : k, hasDynamicOffset: sDyn };\n"
		+ "        if (sDyn) { dynCount++; }\n"
		+ "      } else if (k === 'sampler' || k === 'samp' || k === 'comparison-sampler' || k === 'sampler_comparison' || k === 'non-filtering-sampler') {\n"
		+ "        var sType = e.samplerType || e.type || e.st || (k === 'comparison-sampler' || k === 'sampler_comparison' ? 'comparison' : (k === 'non-filtering-sampler' || e.d ? 'non-filtering' : 'filtering'));\n"
		+ "        out.sampler = { type: sType };\n"
		+ "      } else {\n"
		+ "        var dim = e.viewDimension || e.dim || (k === 'texture_cube' ? 'cube' : (k === 'texture_3d' ? '3d' : (k === 'texture_2d_array' ? '2d-array' : '2d')));\n"
		+ "        var st = e.sampleType || e.st || (k === 'texture_depth' || k === 'depth' ? 'depth' : (e.d ? 'unfilterable-float' : 'float'));\n"
		+ "        out.texture = { sampleType: st, viewDimension: dim };\n"
		+ "      }\n"
		+ "    }\n"
		+ "    entries.push(out);\n"
		+ "  }\n"
		+ "  var hasScope = typeof G.dev.pushErrorScope === 'function';\n"
		+ "  if (hasScope) { G.dev.pushErrorScope('validation'); }\n"
		+ "  var obj = null;\n"
		+ "  try {\n"
		+ "    var bgl = G.dev.createBindGroupLayout({ entries: entries, label: label });\n"
		+ "    var pl = G.dev.createPipelineLayout({ bindGroupLayouts: [bgl], label: label });\n"
		+ "    obj = { bgl: bgl, pl: pl, __packLayout: true, __cacheKey: specJson, __dynCount: dynCount };\n"
		+ "  } catch (err) { console.warn('[webgpu-pack] layout exception: ' + err); obj = null; }\n"
		+ "  if (hasScope) { G.dev.popErrorScope().then(function (err) { if (err) { console.warn('[webgpu-pack] layout validation: ' + err.message); } }, function () {}); }\n"
		+ "  if (!obj) { return 0; }\n"
		+ "  var id = G.put(obj);\n"
		+ "  G.packLayouts[specJson] = id;\n"
		+ "  return id;\n"
		+ "};\n"
		+ "G.packBindGroup = function (layoutHandle, entriesJson) {\n"
		+ "  if (!G.dev || !layoutHandle || !entriesJson) { return 0; }\n"
		+ "  var lo = G.reg[layoutHandle];\n"
		+ "  if (!lo) { return 0; }\n"
		+ "  var bgl = lo.bgl || lo;\n"
		+ "  var src = JSON.parse(entriesJson), entries = [], res = [];\n"
		+ "  for (var i = 0; i < src.length; i++) {\n"
		+ "    var e = src[i];\n"
		+ "    var binding = (e.binding !== undefined) ? e.binding : e.b;\n"
		+ "    var kind = e.kind || e.k || '';\n"
		+ "    var obj = e.handle > 0 ? G.reg[e.handle] : null;\n"
		+ "    if (!obj) { console.warn('[webgpu-pack] missing bind resource handle=' + e.handle + ' binding=' + binding); return 0; }\n"
		+ "    if (kind === 'buf' || kind === 'buffer' || kind === 'uniform' || kind === 'storage') {\n"
		+ "      var boff = e.offset || 0;\n"
		+ "      var bres = { buffer: obj, offset: boff };\n"
		+ "      if (e.size !== undefined && e.size > 0) {\n"
		+ "        var pad = (kind === 'storage') ? ((e.size + 3) & ~3) : ((e.size + 15) & ~15);\n"
		+ "        var avail = typeof obj.size === 'number' ? Math.max(0, obj.size - boff) : pad;\n"
		+ "        bres.size = Math.min(pad, avail);\n"
		+ "      }\n"
		+ "      entries.push({ binding: binding, resource: bres });\n"
		+ "      res.push(obj);\n"
		+ "    } else if (kind === 'tex' || kind === 'texture') {\n"
		+ "      entries.push({ binding: binding, resource: obj });\n"
		+ "      res.push(obj.__tex || obj);\n"
		+ "    } else {\n"
		+ "      entries.push({ binding: binding, resource: obj });\n"
		+ "    }\n"
		+ "  }\n"
		+ "  var hasScope = typeof G.dev.pushErrorScope === 'function';\n"
		+ "  if (hasScope) { G.dev.pushErrorScope('validation'); }\n"
		+ "  var g = null;\n"
		+ "  try { g = G.dev.createBindGroup({ layout: bgl, entries: entries }); } catch (e2) { console.warn('[webgpu-pack] bindGroup exception: ' + e2); g = null; }\n"
		+ "  if (hasScope) { G.dev.popErrorScope().then(function (err) { if (err) { console.warn('[webgpu-pack] bindGroup validation: ' + err.message); } }, function () {}); }\n"
		+ "  if (!g) { return 0; }\n"
		+ "  g.__res = res;\n"
		+ "  g.__dynCount = lo.__dynCount || 0;\n"
		+ "  return G.put(g);\n"
		+ "};\n"
		+ "G.packPipelineAsync = function (specJson, vsMod, fsMod, layoutHandle, onReady, onError) {\n"
		+ "  if (!G.dev || typeof G.dev.createRenderPipelineAsync !== 'function') { if (onError) { onError('createRenderPipelineAsync unavailable'); } return; }\n"
		+ "  var vs = vsMod > 0 ? G.reg[vsMod] : null;\n"
		+ "  var fs = fsMod > 0 ? G.reg[fsMod] : null;\n"
		+ "  var lo = layoutHandle > 0 ? G.reg[layoutHandle] : null;\n"
		+ "  if (!vs) { if (onError) { onError('missing vertex shader module'); } return; }\n"
		+ "  var d;\n"
		+ "  try { d = JSON.parse(specJson || '{}'); } catch (e) { if (onError) { onError('bad specJson: ' + e); } return; }\n"
		+ "  var vBufs = d.buffers || d.vertexBuffers || (d.vertex && d.vertex.buffers) || [];\n"
		+ "  var vsEntry = d.vsEntry || d.vertexEntry || (d.vertex && d.vertex.entryPoint) || '';\n"
		+ "  var fsEntry = d.fsEntry || d.fragmentEntry || (d.fragment && d.fragment.entryPoint) || '';\n"
		+ "  var vStage = { module: vs, buffers: vBufs };\n"
		+ "  if (vsEntry) { vStage.entryPoint = vsEntry; }\n"
		+ "  var prim = {\n"
		+ "    topology: d.topology || (d.primitive && d.primitive.topology) || 'triangle-list',\n"
		+ "    cullMode: d.cull || d.cullMode || (d.primitive && d.primitive.cullMode) || 'none',\n"
		+ "    frontFace: d.frontFace || (d.primitive && d.primitive.frontFace) || 'cw'\n"
		+ "  };\n"
		+ "  var strip = d.strip || d.stripIndexFormat || (d.primitive && d.primitive.stripIndexFormat);\n"
		+ "  if (strip) { prim.stripIndexFormat = strip; }\n"
		+ "  var desc = {\n"
		+ "    label: d.label || 'pack-pipe',\n"
		+ "    layout: lo ? (lo.pl || lo) : 'auto',\n"
		+ "    vertex: vStage,\n"
		+ "    primitive: prim,\n"
		+ "    multisample: { count: (d.multisample && d.multisample.count) || d.sampleCount || 1 }\n"
		+ "  };\n"
		+ "  if (d.depthStencil) {\n"
		+ "    desc.depthStencil = d.depthStencil;\n"
		+ "  } else if (d.depth) {\n"
		+ "    desc.depthStencil = {\n"
		+ "      format: d.depth.format || 'depth32float',\n"
		+ "      depthWriteEnabled: d.depth.write !== undefined ? !!d.depth.write : (d.depth.depthWriteEnabled !== undefined ? !!d.depth.depthWriteEnabled : true),\n"
		+ "      depthCompare: d.depth.compare || d.depth.depthCompare || 'less-equal',\n"
		+ "      depthBias: d.depth.bias || d.depth.depthBias || 0,\n"
		+ "      depthBiasSlopeScale: d.depth.slope || d.depth.depthBiasSlopeScale || 0\n"
		+ "    };\n"
		+ "  }\n"
		+ "  if (fs) {\n"
		+ "    var rawTargets = d.targets || (d.fragment && d.fragment.targets) || [];\n"
		+ "    var targets = [];\n"
		+ "    for (var ti = 0; ti < rawTargets.length; ti++) {\n"
		+ "      var rt = rawTargets[ti];\n"
		+ "      targets.push(typeof rt === 'string' ? { format: rt } : rt);\n"
		+ "    }\n"
		+ "    var fStage = { module: fs, targets: targets };\n"
		+ "    if (fsEntry) { fStage.entryPoint = fsEntry; }\n"
		+ "    desc.fragment = fStage;\n"
		+ "  }\n"
		+ "  var sm = G.slotMaskOf(desc);\n"
		+ "  var hasScope = typeof G.dev.pushErrorScope === 'function';\n"
		+ "  if (hasScope) { G.dev.pushErrorScope('validation'); }\n"
		+ "  var prom;\n"
		+ "  try { prom = G.dev.createRenderPipelineAsync(desc); } catch (e2) {\n"
		+ "    if (hasScope) { G.dev.popErrorScope().then(function () {}, function () {}); }\n"
		+ "    if (onError) { onError(String(e2)); }\n"
		+ "    return;\n"
		+ "  }\n"
		+ "  if (hasScope) { G.dev.popErrorScope().then(function () {}, function () {}); }\n"
		+ "  prom.then(function (p) {\n"
		+ "    if (!p) { if (onError) { onError('null pipeline'); } return; }\n"
		+ "    p.__slotMask = sm;\n"
		+ "    var pid = G.put(p);\n"
		+ "    if (onReady) { onReady(pid); }\n"
		+ "  }, function (err) {\n"
		+ "    var msg = (err && err.message) ? err.message : String(err);\n"
		+ "    if (vs.__packError) { msg += ' | VS: ' + vs.__packError; }\n"
		+ "    if (fs && fs.__packError) { msg += ' | FS: ' + fs.__packError; }\n"
		+ "    if (onError) { onError(msg); }\n"
		+ "  });\n"
		+ "};\n"
		+ "G.packWriteBufferMem = function (bufHandle, dstOffset, memAddr, byteLen) {\n"
		+ "  var M = globalThis.__teavmMemory;\n"
		+ "  var b = bufHandle > 0 ? G.reg[bufHandle] : null;\n"
		+ "  if (!G.dev || !M || !b || byteLen <= 0) { return; }\n"
		+ "  var off = dstOffset >>> 0, addr = memAddr >>> 0;\n"
		+ "  var len = (byteLen + 3) & ~3;\n"
		+ "  var maxLen = Math.min(b.size - off, M.buffer.byteLength - addr) & ~3;\n"
		+ "  if (len > maxLen) { len = maxLen; }\n"
		+ "  if (len > 0) { G.dev.queue.writeBuffer(b, off, M.buffer, addr, len); }\n"
		+ "};\n"
		+ "G.packWriteTextureData = function (texHandle, memAddr, w, h, bytesPerRow) {\n"
		+ "  var M = globalThis.__teavmMemory;\n"
		+ "  var t = texHandle > 0 ? G.reg[texHandle] : null;\n"
		+ "  if (!G.dev || !M || !t || w <= 0 || h <= 0) { return; }\n"
		+ "  if (t.__tex) { t = t.__tex; }\n"
		+ "  G.dev.queue.writeTexture({ texture: t, mipLevel: 0, origin: { x: 0, y: 0, z: 0 } }, M.buffer,\n"
		+ "    { offset: memAddr >>> 0, bytesPerRow: bytesPerRow, rowsPerImage: h }, { width: w, height: h, depthOrArrayLayers: 1 });\n"
		+ "};\n"
		+ "G.packCopyTexture = function (srcTex, dstTex, w, h) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var s = srcTex > 0 ? G.reg[srcTex] : null, d = dstTex > 0 ? G.reg[dstTex] : null;\n"
		+ "  if (!s || !d || w <= 0 || h <= 0) { return; }\n"
		+ "  if (s.__tex) { s = s.__tex; }\n"
		+ "  if (d.__tex) { d = d.__tex; }\n"
		+ "  G.encoder().copyTextureToTexture({ texture: s, mipLevel: 0, origin: { x: 0, y: 0, z: 0 } },\n"
		+ "    { texture: d, mipLevel: 0, origin: { x: 0, y: 0, z: 0 } }, { width: w, height: h, depthOrArrayLayers: 1 });\n"
		+ "};\n"
		+ "G.packMipCodeF = 'struct VO { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };\\n'\n"
		+ "  + '@vertex fn vs(@builtin(vertex_index) i: u32) -> VO { var o: VO; let x = f32(i32(i & 1u) * 4 - 1); let y = f32(i32(i & 2u) * 2 - 1);'\n"
		+ "  + ' o.pos = vec4<f32>(x, y, 0.0, 1.0); o.uv = vec2<f32>((x + 1.0) * 0.5, (1.0 - y) * 0.5); return o; }\\n'\n"
		+ "  + '@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler;\\n'\n"
		+ "  + '@fragment fn fs(i: VO) -> @location(0) vec4<f32> { return textureSample(t, s, i.uv); }\\n';\n"
		+ "G.packMipCodeU = '@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {'\n"
		+ "  + ' let x = f32(i32(i & 1u) * 4 - 1); let y = f32(i32(i & 2u) * 2 - 1); return vec4<f32>(x, y, 0.0, 1.0); }\\n'\n"
		+ "  + '@group(0) @binding(0) var t: texture_2d<f32>;\\n'\n"
		+ "  + '@fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {'\n"
		+ "  + ' let dim = vec2<i32>(textureDimensions(t, 0)) - vec2<i32>(1); let b = vec2<i32>(pos.xy) * 2;'\n"
		+ "  + ' return (textureLoad(t, min(b, dim), 0) + textureLoad(t, min(b + vec2<i32>(1, 0), dim), 0)'\n"
		+ "  + ' + textureLoad(t, min(b + vec2<i32>(0, 1), dim), 0) + textureLoad(t, min(b + vec2<i32>(1, 1), dim), 0)) * 0.25; }\\n';\n"
		+ "G.packGenerateMipmaps = function (texHandle, formatStr, width, height, mipCount) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var tex = texHandle > 0 ? G.reg[texHandle] : null;\n"
		+ "  if (!G.dev || !tex) { return; }\n"
		+ "  if (tex.__tex) { tex = tex.__tex; }\n"
		+ "  var mips = mipCount > 0 ? Math.min(mipCount, tex.mipLevelCount || mipCount) : (tex.mipLevelCount || 1);\n"
		+ "  if (mips <= 1) { return; }\n"
		+ "  var fmt = formatStr || tex.format;\n"
		+ "  var filterable = !(fmt.indexOf('32float') >= 0 && !G.hasFeature('float32-filterable'));\n"
		+ "  var pKey = (filterable ? 'F:' : 'U:') + fmt;\n"
		+ "  var pipe = G.packMipPipes[pKey];\n"
		+ "  var bgl;\n"
		+ "  if (filterable) {\n"
		+ "    if (!G.packMipBglF) {\n"
		+ "      G.packMipModF = G.dev.createShaderModule({ code: G.packMipCodeF, label: 'pack-mip-f' });\n"
		+ "      G.packMipBglF = G.dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2, texture: { sampleType: 'float' } }, { binding: 1, visibility: 2, sampler: { type: 'filtering' } }] });\n"
		+ "      G.packMipPlF = G.dev.createPipelineLayout({ bindGroupLayouts: [G.packMipBglF] });\n"
		+ "      G.packMipSamp = G.dev.createSampler({ addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', magFilter: 'linear', minFilter: 'linear' });\n"
		+ "    }\n"
		+ "    bgl = G.packMipBglF;\n"
		+ "    if (!pipe) {\n"
		+ "      var hs = typeof G.dev.pushErrorScope === 'function';\n"
		+ "      if (hs) { G.dev.pushErrorScope('validation'); }\n"
		+ "      pipe = G.dev.createRenderPipeline({ label: 'pack-mip-' + fmt, layout: G.packMipPlF, vertex: { module: G.packMipModF, entryPoint: 'vs' }, fragment: { module: G.packMipModF, entryPoint: 'fs', targets: [{ format: fmt }] }, primitive: { topology: 'triangle-list' } });\n"
		+ "      if (hs) { G.dev.popErrorScope().then(function () {}, function () {}); }\n"
		+ "      G.packMipPipes[pKey] = pipe;\n"
		+ "    }\n"
		+ "  } else {\n"
		+ "    if (!G.packMipBglU) {\n"
		+ "      G.packMipModU = G.dev.createShaderModule({ code: G.packMipCodeU, label: 'pack-mip-u' });\n"
		+ "      G.packMipBglU = G.dev.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2, texture: { sampleType: 'unfilterable-float' } }] });\n"
		+ "      G.packMipPlU = G.dev.createPipelineLayout({ bindGroupLayouts: [G.packMipBglU] });\n"
		+ "    }\n"
		+ "    bgl = G.packMipBglU;\n"
		+ "    if (!pipe) {\n"
		+ "      var hs2 = typeof G.dev.pushErrorScope === 'function';\n"
		+ "      if (hs2) { G.dev.pushErrorScope('validation'); }\n"
		+ "      pipe = G.dev.createRenderPipeline({ label: 'pack-mip-u-' + fmt, layout: G.packMipPlU, vertex: { module: G.packMipModU, entryPoint: 'vs' }, fragment: { module: G.packMipModU, entryPoint: 'fs', targets: [{ format: fmt }] }, primitive: { topology: 'triangle-list' } });\n"
		+ "      if (hs2) { G.dev.popErrorScope().then(function () {}, function () {}); }\n"
		+ "      G.packMipPipes[pKey] = pipe;\n"
		+ "    }\n"
		+ "  }\n"
		+ "  var bgs = tex.__mipBgs || (tex.__mipBgs = []);\n"
		+ "  var enc = G.encoder();\n"
		+ "  for (var m = 1; m < mips; m++) {\n"
		+ "    var bg = bgs[m];\n"
		+ "    if (!bg) {\n"
		+ "      var entries = [{ binding: 0, resource: G.mipView(tex, m - 1) }];\n"
		+ "      if (filterable) { entries.push({ binding: 1, resource: G.packMipSamp }); }\n"
		+ "      bg = bgs[m] = G.dev.createBindGroup({ layout: bgl, entries: entries });\n"
		+ "    }\n"
		+ "    var p = enc.beginRenderPass({ colorAttachments: [{ view: G.mipView(tex, m), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });\n"
		+ "    p.setPipeline(pipe); p.setBindGroup(0, bg); p.draw(3, 1, 0, 0); p.end();\n"
		+ "    G.passes++; G.draws++;\n"
		+ "  }\n"
		+ "};\n"
		+ "G.packPrepDepth = function (srcDepthView, dstDepthView, dstColorView, srcColorView, dstColorFmt) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var sd = srcDepthView > 0 ? G.reg[srcDepthView] : null;\n"
		+ "  var dd = dstDepthView > 0 ? G.reg[dstDepthView] : null;\n"
		+ "  if (!G.dev || !sd || !dd) { return; }\n"
		+ "  var dc = dstColorView > 0 ? G.reg[dstColorView] : null;\n"
		+ "  var sc = srcColorView > 0 ? G.reg[srcColorView] : null;\n"
		+ "  var hasColor = !!(dc && sc);\n"
		+ "  var srcIsDepth = !(sd.__tex && sd.__tex.format && sd.__tex.format.indexOf('depth') !== 0);\n"
		+ "  var ddFmt = (dd.__tex && dd.__tex.format) || 'r32float';\n"
		+ "  var dstIsDepth = ddFmt.indexOf('depth') === 0;\n"
		+ "  var dcFmt = hasColor ? (dstColorFmt || (dc.__tex && dc.__tex.format) || 'rgba16float') : '-';\n"
		+ "  var key = (srcIsDepth ? 'D' : 'F') + '|' + ddFmt + '|' + dcFmt;\n"
		+ "  var st = G.packPrepPipes[key];\n"
		+ "  if (!st) {\n"
		+ "    var code = '@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> { let x = f32(i32(i & 1u) * 4 - 1); let y = f32(i32(i & 2u) * 2 - 1); return vec4<f32>(x, y, 0.0, 1.0); }\\n'\n"
		+ "      + '@group(0) @binding(0) var srcD: ' + (srcIsDepth ? 'texture_depth_2d' : 'texture_2d<f32>') + ';\\n';\n"
		+ "    if (hasColor) { code += '@group(0) @binding(1) var srcC: texture_2d<f32>;\\n'; }\n"
		+ "    var dExpr = srcIsDepth ? 'textureLoad(srcD, p, 0)' : 'textureLoad(srcD, p, 0).r';\n"
		+ "    if (!dstIsDepth && !hasColor) {\n"
		+ "      code += '@fragment fn fs(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> { let p = vec2<i32>(pos.xy); return vec4<f32>(1.0 - ' + dExpr + ', 0.0, 0.0, 1.0); }\\n';\n"
		+ "    } else if (!dstIsDepth && hasColor) {\n"
		+ "      code += 'struct FO { @location(0) depth: vec4<f32>, @location(1) color: vec4<f32> };\\n'\n"
		+ "        + '@fragment fn fs(@builtin(position) pos: vec4<f32>) -> FO { let p = vec2<i32>(pos.xy); var o: FO; o.depth = vec4<f32>(1.0 - ' + dExpr + ', 0.0, 0.0, 1.0); o.color = textureLoad(srcC, p, 0); return o; }\\n';\n"
		+ "    } else if (dstIsDepth && !hasColor) {\n"
		+ "      code += '@fragment fn fs(@builtin(position) pos: vec4<f32>) -> @builtin(frag_depth) f32 { let p = vec2<i32>(pos.xy); return 1.0 - ' + dExpr + '; }\\n';\n"
		+ "    } else {\n"
		+ "      code += 'struct FO { @location(0) color: vec4<f32>, @builtin(frag_depth) depth: f32 };\\n'\n"
		+ "        + '@fragment fn fs(@builtin(position) pos: vec4<f32>) -> FO { let p = vec2<i32>(pos.xy); var o: FO; o.color = textureLoad(srcC, p, 0); o.depth = 1.0 - ' + dExpr + '; return o; }\\n';\n"
		+ "    }\n"
		+ "    var bglEntries = [{ binding: 0, visibility: 2, texture: { sampleType: srcIsDepth ? 'depth' : 'unfilterable-float', viewDimension: '2d' } }];\n"
		+ "    if (hasColor) { bglEntries.push({ binding: 1, visibility: 2, texture: { sampleType: 'unfilterable-float', viewDimension: '2d' } }); }\n"
		+ "    var hasScope = typeof G.dev.pushErrorScope === 'function';\n"
		+ "    if (hasScope) { G.dev.pushErrorScope('validation'); }\n"
		+ "    var mod = G.dev.createShaderModule({ code: code, label: 'pack-prep-depth' });\n"
		+ "    var bgl = G.dev.createBindGroupLayout({ entries: bglEntries });\n"
		+ "    var pDesc = { label: 'pack-prep-depth', layout: G.dev.createPipelineLayout({ bindGroupLayouts: [bgl] }),\n"
		+ "      vertex: { module: mod, entryPoint: 'vs' }, primitive: { topology: 'triangle-list' } };\n"
		+ "    if (dstIsDepth) {\n"
		+ "      pDesc.fragment = { module: mod, entryPoint: 'fs', targets: hasColor ? [{ format: dcFmt }] : [] };\n"
		+ "      pDesc.depthStencil = { format: ddFmt, depthWriteEnabled: true, depthCompare: 'always' };\n"
		+ "    } else {\n"
		+ "      pDesc.fragment = { module: mod, entryPoint: 'fs', targets: hasColor ? [{ format: ddFmt }, { format: dcFmt }] : [{ format: ddFmt }] };\n"
		+ "    }\n"
		+ "    var pipe = G.dev.createRenderPipeline(pDesc);\n"
		+ "    if (hasScope) { G.dev.popErrorScope().then(function () {}, function () {}); }\n"
		+ "    st = G.packPrepPipes[key] = { bgl: bgl, pipe: pipe, lastSd: null, lastSc: null, bg: null };\n"
		+ "  }\n"
		+ "  if (st.lastSd !== sd || st.lastSc !== sc) {\n"
		+ "    var bgEntries = [{ binding: 0, resource: sd }];\n"
		+ "    if (hasColor) { bgEntries.push({ binding: 1, resource: sc }); }\n"
		+ "    st.bg = G.dev.createBindGroup({ layout: st.bgl, entries: bgEntries });\n"
		+ "    st.lastSd = sd; st.lastSc = sc;\n"
		+ "  }\n"
		+ "  var passDesc = dstIsDepth\n"
		+ "    ? { colorAttachments: hasColor ? [{ view: dc, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] : [],\n"
		+ "        depthStencilAttachment: { view: dd, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1.0 } }\n"
		+ "    : { colorAttachments: hasColor\n"
		+ "        ? [{ view: dd, loadOp: 'clear', storeOp: 'store', clearValue: { r: 1, g: 0, b: 0, a: 1 } }, { view: dc, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }]\n"
		+ "        : [{ view: dd, loadOp: 'clear', storeOp: 'store', clearValue: { r: 1, g: 0, b: 0, a: 1 } }] };\n"
		+ "  var p = G.encoder().beginRenderPass(passDesc);\n"
		+ "  p.setPipeline(st.pipe); p.setBindGroup(0, st.bg); p.draw(3, 1, 0, 0); p.end();\n"
		+ "  G.passes++; G.draws++;\n"
		+ "};\n"
		+ "G.packFullscreenDraw = function (pipeHandle, bgHandle, dynOff, colorViewsCsv, colorFmtsCsv, clearFlags, depthView, depthFmt, w, h) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var pipe = pipeHandle > 0 ? G.reg[pipeHandle] : null;\n"
		+ "  if (!G.dev || !pipe) { return; }\n"
		+ "  var bg = bgHandle > 0 ? G.reg[bgHandle] : null;\n"
		+ "  var atts = [], firstView = null;\n"
		+ "  if (colorViewsCsv) {\n"
		+ "    var parts = String(colorViewsCsv).split(',');\n"
		+ "    for (var i = 0; i < parts.length; i++) {\n"
		+ "      var vh = parseInt(parts[i], 10) | 0;\n"
		+ "      var v = vh > 0 ? G.reg[vh] : null;\n"
		+ "      if (!v) { atts.push(null); continue; }\n"
		+ "      if (!firstView) { firstView = v; }\n"
		+ "      var doClr = (typeof clearFlags === 'boolean') ? clearFlags : !!((clearFlags >>> i) & 1);\n"
		+ "      atts.push({ view: v, loadOp: doClr ? 'clear' : 'load', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } });\n"
		+ "    }\n"
		+ "  }\n"
		+ "  var passDesc = { colorAttachments: atts, label: 'pack-fs' };\n"
		+ "  if (depthView > 0 && G.reg[depthView]) {\n"
		+ "    var dv = G.reg[depthView];\n"
		+ "    if (!firstView) { firstView = dv; }\n"
		+ "    passDesc.depthStencilAttachment = { view: dv, depthLoadOp: 'load', depthStoreOp: 'store' };\n"
		+ "  }\n"
		+ "  var p = G.encoder().beginRenderPass(passDesc);\n"
		+ "  if (firstView && firstView.__tex && w > 0 && h > 0 && (w < firstView.__tex.width || h < firstView.__tex.height)) {\n"
		+ "    var vw = Math.min(w, firstView.__tex.width), vh2 = Math.min(h, firstView.__tex.height);\n"
		+ "    p.setViewport(0, 0, vw, vh2, 0, 1); p.setScissorRect(0, 0, vw, vh2);\n"
		+ "  }\n"
		+ "  p.setPipeline(pipe);\n"
		+ "  if (bg) {\n"
		+ "    var dc = bg.__dynCount || 0;\n"
		+ "    if (dc > 0 && dynOff >= 0) {\n"
		+ "      G.u32[0] = dynOff >>> 0;\n"
		+ "      for (var di = 1; di < dc; di++) { G.u32[di] = 0; }\n"
		+ "      p.setBindGroup(0, bg, G.u32, 0, dc);\n"
		+ "    } else {\n"
		+ "      p.setBindGroup(0, bg);\n"
		+ "    }\n"
		+ "  }\n"
		+ "  p.draw(3, 1, 0, 0);\n"
		+ "  p.end();\n"
		+ "  G.passes++; G.draws++;\n"
		+ "};\n"
		+ "G.packFullscreenDrawViews = function (pipeHandle, bgHandle, dynOff, v0, v1, v2, v3, v4, v5, v6, v7, count, clearFlags, depthView, w, h) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  var pipe = pipeHandle > 0 ? G.reg[pipeHandle] : null;\n"
		+ "  if (!G.dev || !pipe) { return; }\n"
		+ "  var bg = bgHandle > 0 ? G.reg[bgHandle] : null;\n"
		+ "  var n = count > 8 ? 8 : (count < 0 ? 0 : count);\n"
		+ "  var fv = G.fsViews;\n"
		+ "  if (n > 0) { fv[0] = v0; }\n"
		+ "  if (n > 1) { fv[1] = v1; }\n"
		+ "  if (n > 2) { fv[2] = v2; }\n"
		+ "  if (n > 3) { fv[3] = v3; }\n"
		+ "  if (n > 4) { fv[4] = v4; }\n"
		+ "  if (n > 5) { fv[5] = v5; }\n"
		+ "  if (n > 6) { fv[6] = v6; }\n"
		+ "  if (n > 7) { fv[7] = v7; }\n"
		+ "  var atts = new Array(n), firstView = null, R = G.reg;\n"
		+ "  for (var i = 0; i < n; i++) {\n"
		+ "    var vh = fv[i];\n"
		+ "    var v = vh > 0 ? R[vh] : null;\n"
		+ "    if (!v) { atts[i] = null; continue; }\n"
		+ "    if (!firstView) { firstView = v; }\n"
		+ "    var doClr = !!((clearFlags >>> i) & 1);\n"
		+ "    atts[i] = { view: v, loadOp: doClr ? 'clear' : 'load', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } };\n"
		+ "  }\n"
		+ "  var passDesc = { colorAttachments: atts, label: 'pack-fs' };\n"
		+ "  if (depthView > 0 && R[depthView]) {\n"
		+ "    var dv = R[depthView];\n"
		+ "    if (!firstView) { firstView = dv; }\n"
		+ "    passDesc.depthStencilAttachment = { view: dv, depthLoadOp: 'load', depthStoreOp: 'store' };\n"
		+ "  }\n"
		+ "  var p = G.encoder().beginRenderPass(passDesc);\n"
		+ "  if (firstView && firstView.__tex && w > 0 && h > 0 && (w < firstView.__tex.width || h < firstView.__tex.height)) {\n"
		+ "    var vw = Math.min(w, firstView.__tex.width), vh2 = Math.min(h, firstView.__tex.height);\n"
		+ "    p.setViewport(0, 0, vw, vh2, 0, 1); p.setScissorRect(0, 0, vw, vh2);\n"
		+ "  }\n"
		+ "  p.setPipeline(pipe);\n"
		+ "  if (bg) {\n"
		+ "    var dc = bg.__dynCount || 0;\n"
		+ "    if (dc > 0 && dynOff >= 0) {\n"
		+ "      G.u32[0] = dynOff >>> 0;\n"
		+ "      for (var di = 1; di < dc; di++) { G.u32[di] = 0; }\n"
		+ "      p.setBindGroup(0, bg, G.u32, 0, dc);\n"
		+ "    } else {\n"
		+ "      p.setBindGroup(0, bg);\n"
		+ "    }\n"
		+ "  }\n"
		+ "  p.draw(3, 1, 0, 0);\n"
		+ "  p.end();\n"
		+ "  G.passes++; G.draws++;\n"
		+ "};\n"
		+ "G.packClearBatch = function (addr, count) {\n"
		+ "  if (G.pass) { G.passEnd(); }\n"
		+ "  if (!G.dev || count <= 0) { return; }\n"
		+ "  var buf = globalThis.__teavmMemory.buffer;\n"
		+ "  if (G.memBuf !== buf || !G.memF32) {\n"
		+ "    G.memBuf = buf; G.memI32 = new Int32Array(buf); G.memU32 = new Uint32Array(buf); G.memF32 = new Float32Array(buf);\n"
		+ "  }\n"
		+ "  var I = G.memI32, F = G.memF32, R = G.reg, base = addr >>> 2, atts = [];\n"
		+ "  for (var i = 0; i < count; i++, base += 5) {\n"
		+ "    var vh = I[base];\n"
		+ "    var v = vh > 0 ? R[vh] : null;\n"
		+ "    if (!v) { continue; }\n"
		+ "    atts.push({ view: v, loadOp: 'clear', storeOp: 'store', clearValue: { r: F[base + 1], g: F[base + 2], b: F[base + 3], a: F[base + 4] } });\n"
		+ "  }\n"
		+ "  if (!atts.length) { return; }\n"
		+ "  var p = G.encoder().beginRenderPass({ colorAttachments: atts, label: 'pack-clear' });\n"
		+ "  p.end();\n"
		+ "  G.passes++;\n"
		+ "};\n";
}
