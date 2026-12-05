#!/usr/bin/env python3
# minecraft-web by chiikabu (https://github.com/chiikabu)
"""Pack the staged 26.3 WASM-GC game into single offline files that open from disk.

Reads what site/ serves (the page scripts, the linked client engine, the asset shards)
and writes self-contained files that run from file:// with no server and no network
(multiplayer still needs a relay or a ws:// server):

  * two parallel XZ archives hold (1) the client WASM module (`p-wasm`) and (2) assets.bin,
    the asset index, the object pack (sounds, languages), small JSON catalogs, the TeaVM
    runtime, and large non-boot page scripts (`p-rest`); a tiny WASM xz decoder unpacks both
    in parallel across 2 inline Web Workers while overlapping WebAssembly.compile;
  * `html` uses Base122-HTML (`--encoding b122`, default, +14.29% UTF-8 HTTP-safe overhead)
    or Win1252-HTML (`--encoding win1252`, +1.18% overhead, `<meta charset="windows-1252">`
    for ultra-compact `file://` HTML); `xhtml`, `xml`, and `svg` use XML-UTF8-hybrid
    (+17.77% UTF-8 overhead, strictly XML 1.0 & expat-safe);
  * the server worker runs the same client module, started via WebWorkerTransport's embedded
    or shared-module path;
  * the chunk mesh worker starts from a blob: URL unpacked from `p-rest`.

Formats (one archive pair, several containers):

  html   ordinary HTML page
  xhtml  the same page as XHTML (application/xhtml+xml)
  xml    the same XHTML document saved as .xml; browsers render XHTML-namespaced XML and run it
  svg    an SVG document whose foreignObject holds the XHTML page

MHTML is not produced: Chrome and Edge open .mhtml archives with scripts disabled, so a game
cannot run from one.

Sounds: "sound" embeds every sound effect (no music: the 290 MB of music would push a single file
past what a browser will hold as one string); "silent" embeds none.

    python scripts/make_offline.py                                  # all formats, both variants
    python scripts/make_offline.py --formats html svg --variants silent
"""

import argparse
import base64
import concurrent.futures
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import zipfile
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from minecraft_xz import (
    base122_html_decode,
    base122_html_encode,
    container as xz_container,
    html85,
    unpack_container,
    win1252_bytes_to_str,
    win1252_html_decode,
    win1252_html_encode,
    xml_utf8_decode,
    xml_utf8_encode,
)
from build_xz_decoder import build as build_decoder
import encode_relays
from ogvp_v4 import encode_ogg_pack

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(REPO, "site")
MC_OBJECTS = os.path.join(os.path.expanduser("~"), "AppData", "Roaming", ".minecraft", "assets", "objects")
DEFAULT_ZIG = os.environ.get("ZIG", "")
MESH_WORKER_SPAWN = 'new Worker(new URL("minecraft-web-mesh-worker.js", location.href))'
MESH_WORKER_RE = re.compile(r'new Worker\(\s*new URL\(\s*["\']minecraft-web-mesh-worker\.js["\']\s*,\s*location\.href\s*\)\s*\)')
PAGE_SCRIPTS = (
    "minecraft_blobstore.js",
    "minecraft-web-net.js",
    "minecraft-web-shell.js",
)
PACKED_SCRIPTS = (
    ("js_mesh", "minecraft-web-mesh.js"),
    ("js_touch", "minecraft-web-touch.js"),
    ("js_translator", "minecraft-web-jvm-translator.js"),
    ("js_bridge", "minecraft-web-jvm-bridge.js"),
    ("js_modrinth", "minecraft-web-modrinth.js"),
    ("js_mesh_worker", "minecraft-web-mesh-worker.js"),
    ("js_simd_kernels", "minecraft-web-simd-kernels.js"),
    ("js_wgsl", "minecraft-web-wgsl.js"),
    ("js_updater", "minecraft-web-updater.js"),
)
FORMATS = ("html", "xhtml", "xml", "svg")
VARIANTS = {"sound": "sfx", "silent": "none"}
XHTML_NS = "http://www.w3.org/1999/xhtml"
BG = "#ef323d"

def read(path):
    with open(path, "rb") as handle:
        return handle.read()

def text(path):
    return read(path).decode("utf-8")

def sha256(data):
    return hashlib.sha256(data).hexdigest()

def data_uri(path, mime):
    return "data:%s;base64,%s" % (mime, base64.b64encode(read(path)).decode("ascii"))

def _opt_nbt(data):
    if len(data) < 2 or data[:2] != b"\x1f\x8b":
        return data, False
    try:
        raw = gzip.decompress(data)
        co = zlib.compressobj(0, zlib.DEFLATED, 31)
        repacked = co.compress(raw) + co.flush()
        return repacked, True
    except Exception:
        return data, False

def _opt_zip(data):
    if len(data) < 4 or data[:2] != b"PK":
        return data, False
    try:
        src_buf = io.BytesIO(data)
        dst_buf = io.BytesIO()
        with zipfile.ZipFile(src_buf, "r") as zin, zipfile.ZipFile(dst_buf, "w", compression=zipfile.ZIP_STORED) as zout:
            for info in zin.infolist():
                payload = zin.read(info.filename)
                out_info = zipfile.ZipInfo(filename=info.filename, date_time=(1980, 1, 1, 0, 0, 0))
                out_info.compress_type = zipfile.ZIP_STORED
                out_info.external_attr = info.external_attr
                zout.writestr(out_info, payload)
        return dst_buf.getvalue(), True
    except Exception:
        return data, False

def _opt_png(data):
    if len(data) < 33 or data[:8] != b"\x89PNG\r\n\x1a\n":
        return data, False
    try:
        pos = 8
        n = len(data)
        chunks = []
        idat_indices = []
        while pos + 12 <= n:
            clen = struct.unpack_from(">I", data, pos)[0]
            ctype = data[pos + 4:pos + 8]
            end = pos + 12 + clen
            if end > n:
                return data, False
            if ctype == b"IDAT":
                idat_indices.append(len(chunks))
            chunks.append((ctype, data[pos + 8:pos + 8 + clen], data[pos:end]))
            pos = end
        if pos != n or not idat_indices:
            return data, False
        first_idat, last_idat = idat_indices[0], idat_indices[-1]
        if last_idat - first_idat + 1 != len(idat_indices):
            return data, False
        idat_zlib = b"".join(chunks[i][1] for i in idat_indices)
        raw_scanlines = zlib.decompress(idat_zlib)
        repacked_idat = zlib.compress(raw_scanlines, level=0)
        crc = zlib.crc32(b"IDAT" + repacked_idat) & 0xFFFFFFFF
        new_idat = struct.pack(">I", len(repacked_idat)) + b"IDAT" + repacked_idat + struct.pack(">I", crc)
        parts = [b"\x89PNG\r\n\x1a\n"]
        for c in chunks[:first_idat]:
            parts.append(c[2])
        parts.append(new_idat)
        for c in chunks[last_idat + 1:]:
            parts.append(c[2])
        return b"".join(parts), True
    except Exception:
        return data, False

def _opt_json(data):
    try:
        parsed = json.loads(data.decode("utf-8"))
        minified = json.dumps(parsed, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        if len(minified) < len(data):
            return minified, True
        return data, False
    except Exception:
        return data, False

def _decode_index_spans(index_obj):
    spans = {}
    cur = 0
    for path, val in index_obj.items():
        if isinstance(val, list):
            off, length = int(val[0]), int(val[1])
        else:
            off, length = cur, int(val)
            cur += length
        spans[path] = (off, length)
    return spans

def optimize_assets_bundle(assets_bytes, index_bytes):
    """Losslessly pre-unpack gzipped .nbt, .zip, PNG IDAT zlib streams, and minify .json inside assets.bin."""
    spans = _decode_index_spans(json.loads(index_bytes.decode("utf-8")))
    out_chunks = []
    new_index = {}
    counts = {"nbt": 0, "zip": 0, "png": 0, "json": 0}
    for path in sorted(spans):
        off, length = spans[path]
        data = assets_bytes[off:off + length]
        low = path.lower()
        if low.endswith(".nbt"):
            data, ok = _opt_nbt(data)
            if ok:
                counts["nbt"] += 1
        elif low.endswith(".zip"):
            data, ok = _opt_zip(data)
            if ok:
                counts["zip"] += 1
        elif low.endswith(".png"):
            data, ok = _opt_png(data)
            if ok:
                counts["png"] += 1
        elif low.endswith(".json"):
            data, ok = _opt_json(data)
            if ok:
                counts["json"] += 1
        new_index[path] = len(data)
        out_chunks.append(data)
    new_index_bytes = json.dumps(new_index, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return b"".join(out_chunks), new_index_bytes, counts

def object_pack(sounds_mode, use_ogvp=True, zig="zig"):
    served = gzip.decompress(read(os.path.join(SRC, "objects.bin.gz")))
    served_map = json.loads(text(os.path.join(SRC, "objects_sha.json")))
    sounds = json.loads(text(os.path.join(SRC, "sounds_index.json")))
    languages = json.loads(text(os.path.join(SRC, "lang_index.json")))
    chunks, sha_map, offset = [], {}, 0
    for sha, (start, length) in served_map.items():
        raw, _ = _opt_json(served[start:start + length])
        chunks.append(raw)
        sha_map[sha] = [offset, len(raw)]
        offset += len(raw)
    missing = 0
    ogvp_paths = {}
    if sounds_mode != "none":
        for name, sha in sorted(sounds.items()):
            if sha in sha_map or sha in ogvp_paths:
                continue
            if sounds_mode == "sfx" and ("/music/" in name or "/records/" in name):
                continue
            path = os.path.join(SRC, "objects", sha[:2], sha)
            if not os.path.isfile(path):
                path = os.path.join(MC_OBJECTS, sha[:2], sha)
            if not os.path.isfile(path):
                missing += 1
                continue
            data = read(path)
            if hashlib.sha1(data).hexdigest() != sha:
                raise ValueError("object %s does not match its hash" % path)
            if use_ogvp and len(data) >= 64 and data[:4] == b"OggS":
                ogvp_paths[sha] = path
            else:
                chunks.append(data)
                sha_map[sha] = [offset, len(data)]
                offset += len(data)
    if missing:
        print("warning: %d sound objects missing from %s" % (missing, MC_OBJECTS))

    ogvp_meta, ogvp_audio, ogvp_wasm = b"", b"", b""
    if ogvp_paths:
        ogvp_meta, ogvp_audio, ogvp_wasm = encode_ogg_pack(ogvp_paths, zig=zig)

    present = set(sha_map) | set(ogvp_paths)
    sounds = {name: sha for name, sha in sounds.items() if sha in present}
    languages["files"] = {name: sha for name, sha in languages["files"].items() if sha in sha_map}
    languages["languages"] = {name: info for name, info in languages["languages"].items()
                              if name == "en_us" or name in languages["files"]}
    languages.pop("lazy", None)
    return b"".join(chunks), sha_map, sounds, languages, ogvp_meta, ogvp_audio, ogvp_wasm

XML_PRELUDE = r"""(function () {
	var X = "http://www.w3.org/1999/xhtml";
	var D = Document.prototype;
	if (document.createElement("div").namespaceURI !== X) {
		var createNS = D.createElementNS;
		D.createElement = function (name, options) {
			return createNS.call(this, X, String(name).toLowerCase(), options);
		};
	}
	if (!document.body) {
		Object.defineProperty(document, "body", { configurable: true, get: function () {
			return document.getElementsByTagNameNS(X, "body")[0] || null;
		} });
	}
	if (!document.head) {
		Object.defineProperty(document, "head", { configurable: true, get: function () {
			return document.getElementsByTagNameNS(X, "head")[0] || null;
		} });
	}
})();"""

BOOT = r""""use strict";
(function () {
	window.__minecraftProbeGlRenderer = function () {
		try {
			var cached = sessionStorage.getItem("minecraft-web.glRenderer");
			if (cached !== null) { return cached; }
		} catch (e) {}
		var glName = "";
		try {
			var probeCanvas = document.createElement("canvas");
			var probeGl = probeCanvas.getContext("webgl2", { powerPreference: "high-performance" });
			var dbg = probeGl && probeGl.getExtension("WEBGL_debug_renderer_info");
			glName = dbg ? String(probeGl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "";
			var loseP = probeGl && probeGl.getExtension("WEBGL_lose_context");
			if (loseP) { loseP.loseContext(); }
		} catch (e) { glName = ""; }
		try { sessionStorage.setItem("minecraft-web.glRenderer", glName); } catch (e) {}
		return glName;
	};
	var earlyGpuWanted = true;
	try {
		var sp = new URLSearchParams(location.search);
		if ((sp.has("webgl") && sp.get("webgl") !== "0") || sp.get("webgpu") === "0") { earlyGpuWanted = false; }
		if (sessionStorage.getItem("minecraft-web.webgpuFailed")) { earlyGpuWanted = false; }
		if (sp.get("webgpushaders") === "0" && localStorage.getItem("minecraft.shaderpack.selected")) { earlyGpuWanted = false; }
	} catch (e) {}
	window.__minecraftEarlyWebGpuWanted = !!(earlyGpuWanted && typeof navigator !== "undefined" && navigator.gpu && navigator.gpu.requestAdapter);
	window.__minecraftEarlyWebGpu = null;
	if (window.__minecraftEarlyWebGpuWanted && !window.__minecraftWebGpuState) {
		window.__minecraftWebGpuState = "probing";
		var gpuT0 = performance.now();
		window.__minecraftEarlyWebGpu = new Promise(function (resolve) {
			setTimeout(function () {
				if (window.__minecraftWebGpuState !== "probing") { resolve(null); return; }
				navigator.gpu.requestAdapter({ powerPreference: "high-performance" }).then(function (adapter) {
					if (window.__minecraftWebGpuState !== "probing") { return null; }
					if (!adapter) { window.__minecraftWebGpuState = "no adapter"; return null; }
					var limits = {};
					if (adapter.limits) {
						for (var k in adapter.limits) { limits[k] = adapter.limits[k]; }
					}
					window.__minecraftWebGpuLimits = limits;
					window.__minecraftWebGpuAdapterInfo = adapter.info || {};
					if (adapter.isFallbackAdapter) { window.__minecraftWebGpuState = "software fallback adapter"; return null; }
					var info = window.__minecraftWebGpuAdapterInfo;
					var gpuDesc = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" ");
					var isDiscreteRe = /NVIDIA|GeForce|RTX|GTX|Quadro|Radeon\s*(RX|Pro)|Arc\s*A\d|Apple\s*M/i;
					var isIntegratedRe = /Intel|UHD|HD Graphics|Iris|Radeon\(TM\) Graphics|Vega|Mali|Adreno/i;
					var forceWebGpu = false;
					try { var sp2 = new URLSearchParams(location.search); forceWebGpu = sp2.get("webgpu") === "1"; } catch (e) {}
					if (!forceWebGpu && gpuDesc && isIntegratedRe.test(gpuDesc) && !isDiscreteRe.test(gpuDesc)) {
						try {
							var glName = window.__minecraftProbeGlRenderer();
							if (glName && isDiscreteRe.test(glName)) {
								console.info("[26.3-gpu] WebGPU selected integrated GPU (" + gpuDesc + ") while discrete GPU (" + glName + ") is available via WebGL2; preferring discrete GPU");
								window.__minecraftWebGpuState = "discrete-webgl2-preferred: " + glName;
								return null;
							}
						} catch (e) {}
					}
					var desc = {};
					var reqFeatures = [];
					var wantFeatures = [
						"indirect-first-instance", "chromium-experimental-multi-draw-indirect",
						"timestamp-query", "float32-filterable", "float32-blendable",
						"depth-clip-control", "depth32float-stencil8", "rg11b10ufloat-renderable",
						"texture-formats-tier1", "bgra8unorm-storage"
					];
					if (adapter.features && typeof adapter.features.has === "function") {
						for (var fi = 0; fi < wantFeatures.length; fi++) {
							if (adapter.features.has(wantFeatures[fi])) { reqFeatures.push(wantFeatures[fi]); }
						}
					}
					if (reqFeatures.length) { desc.requiredFeatures = reqFeatures; }
					var reqLimits = {}, hasLimits = false;
					var desired = {
						maxBufferSize: 536870912, maxStorageBufferBindingSize: 268435456,
						maxTextureDimension2D: 16384, maxUniformBufferBindingSize: 262144,
						maxComputeWorkgroupStorageSize: 32768, maxComputeInvocationsPerWorkgroup: 1024,
						maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 128,
						maxDynamicUniformBuffersPerPipelineLayout: 64,
						maxSampledTexturesPerShaderStage: 64, maxSamplersPerShaderStage: 32,
						maxInterStageShaderVariables: 32
					};
					if (adapter.limits) {
						for (var lk in desired) {
							var av = adapter.limits[lk];
							if (typeof av === "number" && isFinite(av) && av > 0) {
								reqLimits[lk] = Math.min(desired[lk], av);
								hasLimits = true;
							}
						}
					}
					if (hasLimits) { desc.requiredLimits = reqLimits; }
					return adapter.requestDevice(desc).catch(function () { return adapter.requestDevice(); }).then(function (device) {
						if (window.__minecraftWebGpuState !== "probing") { try { device.destroy(); } catch (e) {} return null; }
						window.__minecraftWebGpuDevice = device;
						window.__minecraftWebGpuState = "ready";
						window.__minecraftWebGpuProbeMs = Math.round(performance.now() - gpuT0);
						if (device.lost && typeof device.lost.then === "function") {
							device.lost.then(function (info) { window.__minecraftWebGpuState = "lost: " + (info ? info.reason : "unknown"); });
						}
						return { adapter: adapter, device: device, info: window.__minecraftWebGpuAdapterInfo };
					});
				}).catch(function (e) {
					if (window.__minecraftWebGpuState === "probing") { window.__minecraftWebGpuState = "error: " + e; }
					return null;
				}).then(resolve);
			}, 0);
		});
	}
})();
(function () {
	if (typeof WebGL2RenderingContext !== "undefined") {
		// 26.3's compiler emits two forms WebGL2 rejects (same fix as the served index.html).
		var proto = WebGL2RenderingContext.prototype;
		var shaderSource = proto.shaderSource;
		var unrolled = [
			"_frag_output_00[0][0] = coefficients[0];", "_frag_output_00[0][1] = coefficients[1];",
			"_frag_output_00[0][2] = coefficients[2];", "_frag_output_00[0][3] = coefficients[3];",
			"_frag_output_00[1][0] = coefficients[4];", "_frag_output_00[1][1] = coefficients[5];",
			"_frag_output_00[1][2] = coefficients[6];", "_frag_output_00[1][3] = coefficients[7];"
		].join("\n");
		proto.shaderSource = function (shader, source) {
			var t = String(source);
			if (t.indexOf("floatfloat(") >= 0) { t = t.split("floatfloat(").join("float("); }
			if (t.indexOf("_frag_output_00") >= 0) {
				t = t.replace(/_frag_output_00\s*\[\s*attachmentIndex\s*\]\s*\[\s*i_1\s*\]\s*=\s*coefficients\s*\[\s*\(\s*attachmentIndex\s*\*\s*4\s*\)\s*\+\s*i_1\s*\]\s*;/g, unrolled);
			}
			return shaderSource.call(this, shader, t);
		};
	}
})();
(function () {
	var shell = window.MinecraftWeb;
	var stage = shell.bootStage;
	window.addEventListener("error", function (e) { console.error(e.error || e.message); });
	window.addEventListener("unhandledrejection", function (e) { console.error(e.reason); });

	var PHONE_PIXEL_BUDGET = 1150000;
	var WEAK_GPU_PIXEL_BUDGET = 786432;
	var WEAK_GPU_RE = /Intel.*\b(U?HD|Iris\(R\) Graphics [56]|GMA|gen-?(?:[7-9]|1[0-2])(?:lp)?)\b|Intel\(R\) Graphics\b|Mesa Intel|Mali|\b(midgard|bifrost|valhall)\b|PowerVR|\b(img|imagination)\b|Adreno\s*(?:\(TM\)\s*)?[- ]?[1-6][0-9x]|Panfrost|Freedreno|Turnip|virgl|V3D|AMD.*(Stoney|Radeon\(TM\) R[2-5]|Vega [1-3]|610M)|SwiftShader|llvmpipe/i;
	var forcedScale = parseFloat((/[?&]scale=([0-9.]+)/.exec(location.search) || [])[1]);
	// ?renderscale=0.5 .. 1: the 3D scene is drawn at that fraction of the canvas and stretched, the interface is not
	var sceneScale = parseFloat((/[?&]renderscale=([0-9.]+)/.exec(location.search) || [])[1]);
	if (!(sceneScale >= 0.5 && sceneScale < 1)) { sceneScale = 1; }
	// A weak GPU with a pack selected draws the scene at the pixel count the old whole-canvas 0.5 gave, keeping the interface sharp.
	window.__minecraftWebSceneScale = function () {
		if (sceneScale < 1) { return sceneScale; }
		if (forcedScale >= 0.25 || !isWeakGpu() || !shaderPackSelected()) { return 1; }
		var c = document.getElementById("game_frame");
		var r = c ? window.__minecraftWebPixelRatio(c) : 1;
		return r > 0.5 ? Math.max(0.5, 0.5 / r) : 1;
	};
	// Same as index.html: laptops with weak integrated GPUs stay within WEAK_GPU_PIXEL_BUDGET (~720p)
	// and avoid HiDPI over-rendering. Avoid blocking cold unpack with a throwaway WebGL2 context.
	var weakGpu = null;
	var glProbeReady = false;
	window.__minecraftWebWeakGpuReady = false;
	function isWeakGpu() {
		if (weakGpu !== null) {
			window.__minecraftWebWeakGpuReady = true;
			return weakGpu;
		}
		try {
			var cachedWeak = sessionStorage.getItem("minecraft-web.weakGpu");
			if (cachedWeak === "1" || cachedWeak === "0") {
				weakGpu = cachedWeak === "1";
				window.__minecraftWebWeakGpuReady = true;
				return weakGpu;
			}
		} catch (e) {}
		try {
			if (typeof navigator !== "undefined" && (/\bCrOS\b/.test(navigator.userAgent || "") || (navigator.deviceMemory > 0 && navigator.deviceMemory <= 4) || (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4))) {
				weakGpu = true;
				window.__minecraftWebWeakGpuReady = true;
				try { sessionStorage.setItem("minecraft-web.weakGpu", "1"); } catch (e2) {}
				return weakGpu;
			}
			var gpuInfo = window.__minecraftWebGpuAdapterInfo;
			if (gpuInfo) {
				var detail = [gpuInfo.architecture, gpuInfo.device, gpuInfo.description].filter(Boolean).join(" ");
				var desc = [gpuInfo.vendor, detail].filter(Boolean).join(" ");
				if (detail) {
					weakGpu = WEAK_GPU_RE.test(desc);
					window.__minecraftWebWeakGpuReady = true;
					try { sessionStorage.setItem("minecraft-web.weakGpu", weakGpu ? "1" : "0"); } catch (e2) {}
					return weakGpu;
				}
				if (desc && WEAK_GPU_RE.test(desc)) {
					weakGpu = true;
					window.__minecraftWebWeakGpuReady = true;
					try { sessionStorage.setItem("minecraft-web.weakGpu", "1"); } catch (e2) {}
					return true;
				}
			}
			if (!glProbeReady) { return false; }
			var name = window.__minecraftProbeGlRenderer ? window.__minecraftProbeGlRenderer() : "";
			weakGpu = WEAK_GPU_RE.test(name);
			window.__minecraftWebWeakGpuReady = true;
			if (name) {
				try { sessionStorage.setItem("minecraft-web.weakGpu", weakGpu ? "1" : "0"); } catch (e2) {}
			}
		} catch (e) { weakGpu = false; window.__minecraftWebWeakGpuReady = true; }
		return !!weakGpu;
	}
	window.__minecraftWebWeakGpu = isWeakGpu;
	// The game mirrors its shader pack choice here (ShaderPacks.LS_SELECTED).
	function shaderPackSelected() {
		try { return !!window.localStorage.getItem("minecraft.shaderpack.selected"); } catch (e) { return false; }
	}
	window.__minecraftWebPixelRatio = function (c) {
		var r = window.devicePixelRatio || 1;
		if (forcedScale >= 0.25 && forcedScale <= 3) { return forcedScale; }
		var coarse = !!(window.matchMedia && matchMedia("(pointer: coarse)").matches);
		var weak = isWeakGpu();
		var css = (c.clientWidth || 1) * (c.clientHeight || 1);
		if (coarse) {
			r = Math.min(r, 2);
			if (css * r * r > PHONE_PIXEL_BUDGET) { r = Math.max(1, Math.sqrt(PHONE_PIXEL_BUDGET / css)); }
		}
		if (weak) {
			if (!coarse && r > 1) { r = 1; }
			if (css * r * r > WEAK_GPU_PIXEL_BUDGET) {
				r = Math.min(r, Math.max(0.65, Math.sqrt(WEAK_GPU_PIXEL_BUDGET / css)));
			}
		}
		return r;
	};
	function fitCanvas() {
		var c = document.getElementById("game_frame");
		if (!c) { return; }
		var r = window.__minecraftWebPixelRatio(c);
		var w = Math.max(1, Math.round(c.clientWidth * r) | 0);
		var h = Math.max(1, Math.round(c.clientHeight * r) | 0);
		if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
		var crisp = r <= 0.55 ? "pixelated" : "";
		if (c.style.imageRendering !== crisp) { c.style.imageRendering = crisp; }
	}
	window.addEventListener("resize", fitCanvas);
	// Picking or clearing a pack changes the ratio; the engine re-reads it on resize.
	function onShaderPackChange(e) {
		if (e && e.type === "storage" && e.key && e.key !== "minecraft.shaderpack.selected") { return; }
		fitCanvas();
		window.dispatchEvent(new Event("resize"));
	}
	window.addEventListener("minecraft-web:shaderpack", onShaderPackChange);
	window.addEventListener("storage", onShaderPackChange);
	document.addEventListener("fullscreenchange", fitCanvas);
	if (window.visualViewport) { window.visualViewport.addEventListener("resize", fitCanvas); }
	fitCanvas();

	var shaderWarmStarted = false;
	function startShaderWarm(warmBytes) {
		if (shaderWarmStarted || !warmBytes || !warmBytes.length) { return; }
		if (/[?&]noshaderwarm(?:[=&]|$)/.test(location.search)) { return; }
		if (window.__minecraftWebGpuState === "ready") { return; }
		if (typeof OffscreenCanvas === "undefined" || typeof Worker === "undefined") { return; }
		shaderWarmStarted = true;
		try {
			var src = "onmessage = function (e) {\n"
				+ "  var t0 = performance.now();\n"
				+ "  try {\n"
				+ "    var w = JSON.parse(new TextDecoder().decode(new Uint8Array(e.data.buf)));\n"
				+ "    if (!w || w.v !== 1 || !w.programs || !w.programs.length) { postMessage({ n: 0 }); return; }\n"
				+ "    var gl = new OffscreenCanvas(1, 1).getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });\n"
				+ "    if (!gl) { postMessage({ n: 0 }); return; }\n"
				+ "    (w.exts || []).forEach(function (x) { try { gl.getExtension(x); } catch (err) {} });\n"
				+ "    var par = gl.getExtension('KHR_parallel_shader_compile');\n"
				+ "    var sh = [];\n"
				+ "    var shader = function (i, type) { if (!sh[i]) { var s = gl.createShader(type); gl.shaderSource(s, w.sources[i]); gl.compileShader(s); sh[i] = s; } return sh[i]; };\n"
				+ "    var progs = w.programs.map(function (p) {\n"
				+ "      var pr = gl.createProgram();\n"
				+ "      gl.attachShader(pr, shader(p.vs, gl.VERTEX_SHADER)); gl.attachShader(pr, shader(p.fs, gl.FRAGMENT_SHADER));\n"
				+ "      (p.attribs || []).forEach(function (a) { gl.bindAttribLocation(pr, a[0], a[1]); });\n"
				+ "      if (p.tf) { gl.transformFeedbackVaryings(pr, p.tf[0], p.tf[1]); }\n"
				+ "      gl.linkProgram(pr); return pr;\n"
				+ "    });\n"
				+ "    gl.flush();\n"
				+ "    var next = 0;\n"
				+ "    var poll = function () {\n"
				+ "      if (par) {\n"
				+ "        while (next < progs.length) {\n"
				+ "          if (!gl.getProgramParameter(progs[next], 0x91B1)) { setTimeout(poll, 25); return; }\n"
				+ "          next++;\n"
				+ "        }\n"
				+ "      }\n"
				+ "      var ok = 0; for (var j = 0; j < progs.length; j++) { if (gl.getProgramParameter(progs[j], gl.LINK_STATUS)) { ok++; } }\n"
				+ "      postMessage({ n: progs.length, ok: ok, id: w.id, ms: Math.round(performance.now() - t0) });\n"
				+ "      var l = gl.getExtension('WEBGL_lose_context'); if (l) { l.loseContext(); }\n"
				+ "    };\n"
				+ "    if (par) { setTimeout(poll, 25); } else { poll(); }\n"
				+ "  } catch (err) { postMessage({ n: 0, error: String(err) }); }\n"
				+ "};\n";
			var url = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
			var worker = new Worker(url);
			var finish = function () { try { worker.terminate(); } catch (e) {} URL.revokeObjectURL(url); };
			worker.onmessage = function (e) {
				var d = e.data || {};
				window.__minecraftShaderWarm = { programs: d.n, linked: d.ok, workerMs: d.ms, doneAt: Math.round(performance.now()) };
				finish();
			};
			worker.onerror = finish;
			var copy = warmBytes.slice();
			worker.postMessage({ buf: copy.buffer }, [copy.buffer]);
		} catch (e) {}
	}

	var PANO_PREFIX = "assets/minecraft/textures/gui/title/background/panorama_";
	var WGSL_MANIFEST_KEY = "assets/minecraft/shaders/wgsl/manifest.json";
	function buildParsedAssetsIndex(indexVal) {
		var obj = typeof indexVal === "string" ? JSON.parse(indexVal) : indexVal;
		if (!obj || typeof obj !== "object") { return null; }
		var keys = Object.keys(obj);
		var n = keys.length;
		var offs = new Int32Array(n);
		var lens = new Int32Array(n);
		var sorted = true;
		var cur = 0;
		var serverTotal = 0;
		var structBytes = 0;
		var clientTotal = 0;
		var hasWgsl = false;
		var panoSpans = {};
		var panoCount = 0;
		for (var i = 0; i < n; i++) {
			var k = keys[i];
			if (i > 0 && keys[i - 1] > k) { sorted = false; }
			var e = obj[k], o0, l0;
			if (Array.isArray(e)) { o0 = e[0] | 0; l0 = e[1] | 0; }
			else { o0 = cur; l0 = e | 0; cur += l0; }
			offs[i] = o0;
			lens[i] = l0;
			if (k.indexOf("assets/minecraft/") !== 0) {
				serverTotal += l0;
				if (k.indexOf("data/minecraft/structure/") === 0) { structBytes += l0; }
				else { clientTotal += l0; }
			} else {
				clientTotal += l0;
				if (k.indexOf("assets/minecraft/lang/") === 0) { serverTotal += l0; }
				else if (k === WGSL_MANIFEST_KEY) { hasWgsl = true; }
				else if (panoCount < 6 && k.length === PANO_PREFIX.length + 5 && k.indexOf(PANO_PREFIX) === 0 && k.indexOf(".png", PANO_PREFIX.length + 1) === PANO_PREFIX.length + 1) {
					var ch = k.charCodeAt(PANO_PREFIX.length);
					if (ch >= 48 && ch <= 53 && !panoSpans[k]) {
						panoSpans[k] = [o0, l0];
						panoCount++;
					}
				}
			}
		}
		var sortedKeys = keys, sortedOffs = offs, sortedLens = lens;
		if (!sorted) {
			var ord = new Array(n);
			for (var j = 0; j < n; j++) { ord[j] = j; }
			ord.sort(function (a, b) { return keys[a] < keys[b] ? -1 : (keys[a] > keys[b] ? 1 : 0); });
			sortedKeys = new Array(n);
			sortedOffs = new Int32Array(n);
			sortedLens = new Int32Array(n);
			for (var m = 0; m < n; m++) {
				var p = ord[m];
				sortedKeys[m] = keys[p];
				sortedOffs[m] = offs[p];
				sortedLens[m] = lens[p];
			}
		}
		return {
			obj: obj,
			keys: keys,
			offs: offs,
			lens: lens,
			sortedOffs: sortedOffs,
			sortedLens: sortedLens,
			joinedPaths: sortedKeys.join("\n"),
			hasWgsl: hasWgsl,
			panoramaSpans: panoSpans,
			panoramaCount: panoCount,
			structBytes: structBytes,
			clientTotal: clientTotal,
			serverTotal: serverTotal
		};
	}

	function predecodePanorama(indexInput, assetsBin) {
		if (typeof createImageBitmap !== "function" || !indexInput || !assetsBin || !assetsBin.byteLength) { return; }
		if (/[?&]nopanoramabitmap(?:[=&]|$)/.test(location.search)) { return; }
		var suffixOrder = [1, 3, 5, 4, 0, 2];
		var spans;
		if (typeof indexInput === "object" && indexInput.panoramaSpans) {
			if (indexInput.panoramaCount < 6) { return; }
			spans = indexInput.panoramaSpans;
		} else {
			var idxObj = typeof indexInput === "string" ? JSON.parse(indexInput) : indexInput;
			if (!idxObj || typeof idxObj !== "object") { return; }
			spans = {};
			var wanted = {};
			var remaining = 6;
			for (var wi = 0; wi < 6; wi++) { wanted[PANO_PREFIX + suffixOrder[wi] + ".png"] = true; }
			var keys = Object.keys(idxObj);
			var cur = 0;
			for (var ki = 0; ki < keys.length && remaining > 0; ki++) {
				var k = keys[ki], e = idxObj[k], o0, l0;
				if (Array.isArray(e)) { o0 = e[0] | 0; l0 = e[1] | 0; }
				else { o0 = cur; l0 = e | 0; cur += l0; }
				if (wanted[k]) { spans[k] = [o0, l0]; remaining--; }
			}
			if (remaining > 0) { return; }
		}
		var promises = new Array(6);
		var opts = { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none" };
		for (var i = 0; i < 6; i++) {
			var sp = spans[PANO_PREFIX + suffixOrder[i] + ".png"];
			if (!sp) { return; }
			var off = sp[0], len = sp[1];
			if (!(off >= 0 && len > 0 && off + len <= assetsBin.byteLength)) { return; }
			var slice = assetsBin.subarray(off, off + len);
			promises[i] = createImageBitmap(new Blob([slice], { type: "image/png" }), opts);
		}
		var state = { promise: null, bitmaps: null, width: 0, height: 0, ready: false, consumed: false };
		state.promise = Promise.all(promises).then(function (bmps) {
			if (!bmps || bmps.length !== 6) { return null; }
			var w = bmps[0] ? (bmps[0].width | 0) : 0;
			var h = bmps[0] ? (bmps[0].height | 0) : 0;
			if (!(w > 0 && w === h)) {
				for (var k = 0; k < bmps.length; k++) { try { if (bmps[k]) { bmps[k].close(); } } catch (e) {} }
				return null;
			}
			for (var j = 1; j < 6; j++) {
				if (!bmps[j] || (bmps[j].width | 0) !== w || (bmps[j].height | 0) !== h) {
					for (var k2 = 0; k2 < bmps.length; k2++) { try { if (bmps[k2]) { bmps[k2].close(); } } catch (e) {} }
					return null;
				}
			}
			if (state.consumed) {
				for (var k3 = 0; k3 < bmps.length; k3++) { try { if (bmps[k3]) { bmps[k3].close(); } } catch (e) {} }
				return null;
			}
			state.bitmaps = bmps;
			state.width = w;
			state.height = h;
			state.ready = true;
			return bmps;
		}, function () {
			return null;
		});
		window.__minecraftPanoramaBitmaps = state;
	}

	function payload(id) {
		var el = document.getElementById(id);
		var t = el ? el.textContent : null;
		if (el && el.parentNode) { el.parentNode.removeChild(el); }
		return t;
	}
	function removeEl(el) {
		if (el && el.parentNode) { el.parentNode.removeChild(el); }
	}
	function b64(s) {
		s = String(s || "").replace(/\s+/g, "");
		var out = new Uint8Array((s.length / 4) * 3 | 0), n = 0, CH = 4 * 65536;
		for (var i = 0; i < s.length; i += CH) {
			var part = atob(s.substr(i, CH));
			for (var j = 0; j < part.length; j++) { out[n++] = part.charCodeAt(j); }
		}
		return out.subarray(0, n);
	}
	function idle() {
		return new Promise(function (r) {
			if (typeof requestAnimationFrame === "function") { requestAnimationFrame(function () { setTimeout(r, 0); }); }
			setTimeout(r, 100); // hidden tabs pause animation frames
		});
	}
	function getCacheKey() {
		var metaEl = document.querySelector('meta[name="minecraft-cache-key"]');
		if (metaEl && metaEl.content) { return metaEl.content; }
		var buildEl = document.querySelector('meta[name="minecraft-build"]');
		return buildEl && buildEl.content ? buildEl.content : "";
	}
	function isWasmMagic(b) {
		return b && b.length >= 8 && b[0] === 0 && b[1] === 97 && b[2] === 115 && b[3] === 109;
	}

	async function createOgvpDecoder(wasmBytes, metaBytes, audioBytes) {
		if (!wasmBytes || !metaBytes || !audioBytes || !wasmBytes.length || !metaBytes.length) { return null; }
		var loaded = await WebAssembly.instantiate(wasmBytes, {});
		wasmBytes = null;
		var ex = loaded.instance.exports;
		if (typeof ex._initialize === "function") { ex._initialize(); }
		var dv = new DataView(metaBytes.buffer, metaBytes.byteOffset, metaBytes.byteLength);
		var magic = "";
		for (var mi = 0; mi < 8; mi++) { magic += String.fromCharCode(metaBytes[mi]); }
		if (magic !== "OGVP4M01") { throw new Error("Invalid OGVP4M01 header"); }
		var numSetups = dv.getUint32(8, true);
		var numEntries = dv.getUint32(12, true);
		var priorSize = dv.getUint32(16, true);
		var off = 20;
		for (var sid = 0; sid < numSetups; sid++) {
			var il = dv.getUint16(off, true), sl = dv.getUint16(off + 2, true);
			off += 4;
			var idB = metaBytes.subarray(off, off + il); off += il;
			var suB = metaBytes.subarray(off, off + sl); off += sl;
			var prB = metaBytes.subarray(off, off + priorSize); off += priorSize;
			var pId = ex.malloc(il) >>> 0, pSu = ex.malloc(sl) >>> 0, pPr = ex.malloc(priorSize) >>> 0;
			var mem = new Uint8Array(ex.memory.buffer);
			mem.set(idB, pId); mem.set(suB, pSu); mem.set(prB, pPr);
			var rc = ex.ogvp_init_setup(sid, pId, il, pSu, sl, pPr);
			ex.free(pId); ex.free(pSu); ex.free(pPr);
			if (rc !== 0) { throw new Error("OGVP setup init failed: " + rc); }
		}
		var entryMeta = metaBytes.slice(off);
		metaBytes = null;
		dv = new DataView(entryMeta.buffer, entryMeta.byteOffset, entryMeta.byteLength);
		off = 0;
		var HEX = "0123456789abcdef";
		var entries = Object.create(null);
		for (var ei = 0; ei < numEntries; ei++) {
			var sha = "";
			for (var hi = 0; hi < 20; hi++) {
				var b = entryMeta[off + hi];
				sha += HEX[(b >>> 4) & 15] + HEX[b & 15];
			}
			off += 20;
			var origLen = dv.getUint32(off, true); off += 4;
			var aOff = dv.getUint32(off, true); off += 4;
			var aLen = dv.getUint32(off, true); off += 4;
			var mLen = dv.getUint32(off, true); off += 4;
			entries[sha] = [origLen, aOff, aLen, off, mLen];
			off += mLen;
		}
		dv = null;
		var pM = 0, capM = 0, pA = 0, capA = 0, pO = 0, capO = 0;
		return {
			count: numEntries,
			decode: function (sha) {
				var e = entries[sha];
				if (!e) { return null; }
				var origLen = e[0], aOff = e[1], aLen = e[2], mOff = e[3], mLen = e[4];
				var needO = origLen + 4096;
				if (mLen > capM) { if (pM) { ex.free(pM); } capM = Math.max(4096, mLen); pM = ex.malloc(capM) >>> 0; }
				if (aLen > capA) { if (pA) { ex.free(pA); } capA = Math.max(65536, aLen); pA = ex.malloc(capA) >>> 0; }
				if (needO > capO) { if (pO) { ex.free(pO); } capO = Math.max(131072, needO); pO = ex.malloc(capO) >>> 0; }
				var mem = new Uint8Array(ex.memory.buffer);
				mem.set(entryMeta.subarray(mOff, mOff + mLen), pM);
				mem.set(audioBytes.subarray(aOff, aOff + aLen), pA);
				var outLen = ex.ogvp_decode_split(pM, mLen, pA, aLen, pO, capO);
				if (outLen !== origLen) {
					console.error("[26.3-offline] OGVP decode error for " + sha + ": " + outLen + " vs " + origLen);
					return null;
				}
				mem = new Uint8Array(ex.memory.buffer);
				return mem.slice(pO, pO + outLen);
			}
		};
	}

	function bytesToBinaryString(bytes) {
		var len = bytes.length;
		if (!len) { return ""; }
		var parts = [];
		for (var i = 0; i < len; i += 8192) {
			parts.push(String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 8192, len))));
		}
		return parts.length === 1 ? parts[0] : parts.join("");
	}

	function installObjectShim(bin, map, getOgvp, ensureOgvp) {
		var files = null;
		var objectUrls = {};
		var objectUrlOrder = [];
		var MAX_OBJECT_URLS = 8;
		var textFor = function (url) {
			if (files === null) {
				var rawFiles = window.__minecraftFiles;
				if (rawFiles && typeof rawFiles === "object") { files = rawFiles; }
				else { try { files = JSON.parse(rawFiles || "{}"); } catch (e) { files = {}; } }
			}
			var name = String(url || "").replace(/^.*\//, "").replace(/[?#].*$/, "");
			return Object.prototype.hasOwnProperty.call(files, name) ? files[name] : null;
		};
		var shaFor = function (url) {
			var m = /objects\/[0-9a-f]{2}\/([0-9a-f]{40})/.exec(url || "");
			return m ? m[1] : null;
		};
		var sliceForSha = function (sha) {
			if (!sha) { return null; }
			var span = map[sha];
			if (span) { return bin.subarray(span[0], span[0] + span[1]); }
			var dec = getOgvp ? getOgvp() : null;
			return dec ? dec.decode(sha) : null;
		};
		var sliceFor = function (url) { return sliceForSha(shaFor(url)); };
		window.__minecraftObjectUrl = function (url) {
			var sha = shaFor(url);
			if (!sha) { return url; }
			if (objectUrls[sha]) {
				var idx = objectUrlOrder.indexOf(sha);
				if (idx >= 0 && idx !== objectUrlOrder.length - 1) {
					objectUrlOrder.splice(idx, 1);
					objectUrlOrder.push(sha);
				}
				return objectUrls[sha];
			}
			var slice = sliceForSha(sha);
			if (!slice) { return url; }
			var blobUrl = URL.createObjectURL(new Blob([slice], { type: "audio/ogg" }));
			objectUrls[sha] = blobUrl;
			objectUrlOrder.push(sha);
			while (objectUrlOrder.length > MAX_OBJECT_URLS) {
				var oldSha = objectUrlOrder.shift();
				var oldUrl = objectUrls[oldSha];
				delete objectUrls[oldSha];
				if (oldUrl) { try { URL.revokeObjectURL(oldUrl); } catch (e) {} }
			}
			return blobUrl;
		};
		var P = XMLHttpRequest.prototype, open = P.open, send = P.send, overrideMime = P.overrideMimeType;
		P.open = function (method, url, async) {
			this.__eagText = textFor(url);
			var sha = this.__eagText === null ? shaFor(url) : null;
			this.__eagHit = sha ? sliceForSha(sha) : null;
			this.__eagAsync = async !== false;
			this.__eagBinaryText = false;
			this.__eagOgvpSha = (sha && !this.__eagHit && this.__eagAsync && ensureOgvp && (!getOgvp || !getOgvp())) ? sha : null;
			if (this.__eagText !== null || this.__eagHit || this.__eagOgvpSha) { return; }
			return open.apply(this, arguments);
		};
		P.overrideMimeType = function (mime) {
			if (this.__eagText !== null || this.__eagHit || this.__eagOgvpSha) {
				this.__eagBinaryText = typeof mime === "string" && mime.indexOf("x-user-defined") >= 0;
				return;
			}
			return overrideMime.apply(this, arguments);
		};
		function finishShim(self, text, hit, binaryText, isAsync) {
			var define = function (key, value) { Object.defineProperty(self, key, { value: value, configurable: true }); };
			var isArrayBuffer = self.responseType === "arraybuffer" && hit;
			var body = "";
			if (text !== null) {
				if (binaryText && /[^\x00-\x7f]/.test(text) && typeof TextEncoder === "function") {
					body = bytesToBinaryString(new TextEncoder().encode(text));
				} else {
					body = text;
				}
			} else if (!isArrayBuffer) {
				body = bytesToBinaryString(hit);
			}
			define("status", 200); define("readyState", 4); define("statusText", "OK");
			if (!isArrayBuffer) { define("responseText", body); }
			define("response", isArrayBuffer
				? hit.buffer.slice(hit.byteOffset, hit.byteOffset + hit.byteLength) : body);
			var fire = function () {
				if (self.onreadystatechange) { self.onreadystatechange(); }
				if (self.onload) { self.onload(); }
			};
			if (isAsync) { setTimeout(fire, 0); } else { fire(); }
		}
		P.send = function () {
			var self = this, hit = this.__eagHit, text = this.__eagText, ogvpSha = this.__eagOgvpSha;
			if (text === null && !hit && !ogvpSha) { return send.apply(this, arguments); }
			if (ogvpSha) {
				var binText = this.__eagBinaryText;
				ensureOgvp().then(function (dec) {
					var decoded = dec ? dec.decode(ogvpSha) : null;
					if (decoded) {
						finishShim(self, null, decoded, binText, true);
					} else {
						Object.defineProperty(self, "status", { value: 404, configurable: true });
						Object.defineProperty(self, "readyState", { value: 4, configurable: true });
						if (self.onreadystatechange) { self.onreadystatechange(); }
						if (self.onerror) { self.onerror(); }
					}
				}, function () {
					Object.defineProperty(self, "status", { value: 500, configurable: true });
					Object.defineProperty(self, "readyState", { value: 4, configurable: true });
					if (self.onreadystatechange) { self.onreadystatechange(); }
					if (self.onerror) { self.onerror(); }
				});
				return;
			}
			finishShim(self, text, hit, this.__eagBinaryText, this.__eagAsync);
		};
	}

	// The bundled shader packs go through the game's own pack picker (silent, no toast) once the game
	// is up, so they appear in Options > Video Settings > Shader Packs. Each is added once per browser:
	// one the player deletes stays deleted.
	function seedShaderPacks(bin, list) {
		if (!bin || !list || !list.length || typeof DataTransfer !== "function") { return; }
		var KEY = "minecraft.offline.shaderpacks";
		var done = {};
		try { done = JSON.parse(window.localStorage.getItem(KEY) || "{}") || {}; } catch (e) { done = {}; }
		if (list.every(function (p) { return done[p.file]; })) { return; }
		var tries = 0;
		var wait = function () {
			var input = document.getElementById("minecraft-shaderpack-file");
			if (typeof window.__shaderPackStatus !== "function" || !input) {
				if (++tries < 1200) { setTimeout(wait, 500); }
				return;
			}
			setTimeout(function () {
				var stored = (/(?:^|\n)stored: (.*)$/m.exec(String(window.__shaderPackStatus())) || [])[1] || "";
				var have = stored.split(", ");
				var todo = list.filter(function (p) {
					if (have.indexOf(p.file) >= 0) { done[p.file] = 1; }
					return !done[p.file];
				});
				var next = function () {
					var p = todo.shift();
					if (!p) {
						bin = null;
						try { window.localStorage.setItem(KEY, JSON.stringify(done)); } catch (e) { /* re-adds next time */ }
						return;
					}
					try {
						var dt = new DataTransfer();
						dt.items.add(new File([bin.subarray(p.offset, p.offset + p.size)], p.file, { type: "application/zip" }));
						input.files = dt.files;
						input.dispatchEvent(new Event("change"));
						done[p.file] = 1;
						console.log("[26.3-offline] added shader pack " + p.file);
					} catch (e) { console.error("[26.3-offline] could not add shader pack " + p.file, e); }
					setTimeout(next, 400);
				};
				next();
			}, 3000); // let the saved /config folder load first
		};
		wait();
	}

	async function boot() {
		try {
			// A one-struct-type module validates only with Wasm GC.
			if (typeof WebAssembly !== "object"
				|| !WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 95, 1, 127, 0]))) {
				throw new Error("this browser has no WebAssembly GC: use current Chrome, Edge or Firefox, or Safari 18.2+");
			}
			if (navigator.storage && navigator.storage.persist) { try { navigator.storage.persist().catch(function () {}); } catch (e) {} }
			stage("Unpacking", 3);
			await idle();

			function packArchive(entries) {
				var te = new TextEncoder();
				var names = Object.keys(entries);
				var hdrSize = 12;
				var encodedNames = [];
				var dataSize = 0;
				for (var i = 0; i < names.length; i++) {
					var nb = te.encode(names[i]);
					encodedNames.push(nb);
					hdrSize += 12 + nb.length;
					dataSize += entries[names[i]].byteLength;
				}
				var out = new Uint8Array(hdrSize + dataSize);
				out.set([77, 67, 88, 90, 48, 48, 49, 0], 0);
				var dv = new DataView(out.buffer);
				dv.setUint32(8, names.length, true);
				var hCur = 12, dCur = hdrSize;
				for (var j = 0; j < names.length; j++) {
					var nBytes = encodedNames[j];
					var payload = entries[names[j]];
					dv.setUint16(hCur, nBytes.length, true);
					dv.setUint16(hCur + 2, 0, true);
					dv.setUint32(hCur + 4, dCur, true);
					dv.setUint32(hCur + 8, payload.byteLength, true);
					hCur += 12;
					out.set(nBytes, hCur);
					hCur += nBytes.length;
					out.set(payload, dCur);
					dCur += payload.byteLength;
				}
				return out;
			}

			var wasmEl = document.getElementById("p-wasm");
			var restEl = document.getElementById("p-rest");
			var td = new TextDecoder();
			var wasm = null;
			var rest = null;
			var compilePromise = null;
			var earlyParsedIndex = null;
			var earlyPanoramaStarted = false;
			var pendingOfflineCacheWrite = null;
			var offlineCache = null;
			var structKey = null;

			if (wasmEl && restEl) {
				var cacheKey = getCacheKey();
				var skipCache = /[?&]nocache=1(?:[&]|$)/.test(location.search || "");
				offlineCache = (!skipCache && cacheKey && window.__minecraftInstallOfflineCache)
					? window.__minecraftInstallOfflineCache() : null;
				var wasmKey = cacheKey + ":wasm";
				var restKey = cacheKey + ":rest";
				structKey = cacheKey + ":structures";
				var hasStructMeta = !!document.querySelector('meta[name="minecraft-has-structures"]');
				var warmHit = false;

				var mayHaveCache = true;
				if (offlineCache && window.__minecraftHasCacheHints) {
					mayHaveCache = window.__minecraftHasCacheHints(
						offlineCache, hasStructMeta ? [wasmKey, restKey, structKey] : [wasmKey, restKey]
					);
				}
				if (offlineCache && mayHaveCache) {
					try {
						var cachedWasmP = Promise.resolve(offlineCache.get(wasmKey)).catch(function () { return null; }).then(function (w) {
							if (isWasmMagic(w)) {
								compilePromise = WebAssembly.compile(w, { builtins: ["js-string"] });
								return w;
							}
							return null;
						});
						var cachedRestP = Promise.resolve(offlineCache.get(restKey)).catch(function () { return null; }).then(function (rawRest) {
							if (!rawRest || !rawRest.length) { return null; }
							var unpackedRest = window.__minecraftArchiveUnpack(rawRest);
							if (unpackedRest && unpackedRest.index && unpackedRest.assets) {
								try {
									earlyParsedIndex = buildParsedAssetsIndex(td.decode(unpackedRest.index));
									if (earlyParsedIndex) {
										predecodePanorama(earlyParsedIndex, unpackedRest.assets);
										earlyPanoramaStarted = true;
									}
								} catch (e) {}
							}
							return unpackedRest;
						});
						var cachedPair = await Promise.all([cachedWasmP, cachedRestP]);
						cachedWasmP = null;
						cachedRestP = null;
						if (cachedPair[0] && cachedPair[1]) {
							rest = cachedPair[1];
							wasm = cachedPair[0];
							cachedPair = null;
							warmHit = true;
							removeEl(wasmEl);
							removeEl(restEl);
							removeEl(document.getElementById("p-loader"));
							stage("Compiling", 40);
							console.info("[26.3-offline] warm-boot hit from IndexedDB cache");
						} else {
							if (window.__minecraftRemoveCacheHint) {
								if (!cachedPair[0]) { window.__minecraftRemoveCacheHint(offlineCache, wasmKey); }
								if (!cachedPair[1]) { window.__minecraftRemoveCacheHint(offlineCache, restKey); }
							}
							cachedPair = null;
							earlyParsedIndex = null;
							earlyPanoramaStarted = false;
							if (compilePromise) {
								compilePromise.catch(function () {});
								compilePromise = null;
							}
						}
					} catch (cacheErr) {
						cachedWasmP = null;
						cachedRestP = null;
						cachedPair = null;
						earlyParsedIndex = null;
						earlyPanoramaStarted = false;
						if (compilePromise) { compilePromise.catch(function () {}); }
						warmHit = false;
						wasm = null;
						rest = null;
						compilePromise = null;
					}
				}

				if (!warmHit) {
					stage("Unpacking", 10);
					var loaderB64 = payload("p-loader");
					var rawRestToCache = null;
					var unpack = window.__minecraftParallelUnpack(wasmEl, restEl, loaderB64, function (kind, data, rawRestBytes) {
						if (kind === "wasm") {
							wasm = data;
							compilePromise = WebAssembly.compile(wasm, { builtins: ["js-string"] });
							stage("Compiling", 35);
						} else if (kind === "rest") {
							if (offlineCache && rawRestBytes) {
								rawRestToCache = rawRestBytes;
							}
							if (data && data.index && data.assets) {
								try {
									earlyParsedIndex = buildParsedAssetsIndex(td.decode(data.index));
									if (earlyParsedIndex) {
										predecodePanorama(earlyParsedIndex, data.assets);
										earlyPanoramaStarted = true;
									}
								} catch (e) {}
							}
						}
					});
					loaderB64 = null;
					var unpacked = await unpack;
					unpack = null;
					wasm = unpacked.wasm;
					rest = unpacked.rest;
					unpacked = null;
					if (!compilePromise) {
						compilePromise = WebAssembly.compile(wasm, { builtins: ["js-string"] });
					}
					if (offlineCache && (wasm || rawRestToCache)) {
						pendingOfflineCacheWrite = {
							cache: offlineCache,
							wasmKey: wasmKey,
							restKey: restKey,
							structKey: structKey,
							wasm: wasm,
							rest: rawRestToCache
						};
					}
					rawRestToCache = null;
				}
			} else {
				var xzEl = document.getElementById("p-xz");
				var packed = window.__minecraftPayloadDecode(xzEl);
				removeEl(xzEl);
				var loader = b64(payload("p-loader"));
				stage("Unpacking", 10);
				await idle();
				var singleArchive = await window.__minecraftXZDecode(packed, loader);
				packed = loader = null;
				wasm = singleArchive.wasm.slice();
				compilePromise = WebAssembly.compile(wasm, { builtins: ["js-string"] });
				rest = singleArchive;
				singleArchive = null;
			}

			var simdSrc = "";
			if (rest.js_mesh_worker && rest.js_mesh_worker.length) {
				window.__minecraftWebMeshWorkerUrl = URL.createObjectURL(
					new Blob([rest.js_mesh_worker], { type: "text/javascript" })
				);
			}
			if (rest.js_mesh && rest.js_mesh.length) {
				(0, eval)(td.decode(rest.js_mesh));
			}
			if (rest.js_touch && rest.js_touch.length
				&& ((typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) || /[?&]touch=1(?:&|$)/.test(location.search || ""))) {
				(0, eval)(td.decode(rest.js_touch));
			}
			if (rest.js_simd_kernels && rest.js_simd_kernels.length) {
				simdSrc = td.decode(rest.js_simd_kernels);
				(0, eval)(simdSrc);
			} else {
				var simdEl = document.getElementById("simd-kernels-src");
				if (simdEl) { simdSrc = simdEl.textContent; }
			}
			var runtime = td.decode(rest.runtime);
			(0, eval)(runtime);
			if (!window.TeaVM || !TeaVM.wasmGC) { throw new Error("TeaVM WASM-GC runtime did not load"); }

			var hasSavedJavaMods = false;
			try { hasSavedJavaMods = window.localStorage.getItem("minecraft.webmods.hasJavaMods") === "1"; } catch (e) {}
			var canGzipLazy = typeof CompressionStream === "function" && typeof DecompressionStream === "function";
			var lazyGzipQueue = [];
			var lazyGzipScheduled = false;
			function compressSlotAsync(slot) {
				if (!slot || !slot.raw || slot.evaled || !canGzipLazy) { return Promise.resolve(); }
				try {
					var cs = new CompressionStream("gzip");
					var w = cs.writable.getWriter();
					w.write(slot.raw).catch(function () {});
					w.close().catch(function () {});
					return new Response(cs.readable).arrayBuffer().then(function (ab) {
						if (slot.raw && !slot.evaled) {
							slot.gz = new Uint8Array(ab);
							slot.raw = null;
						}
					}, function () {});
				} catch (e) {
					return Promise.resolve();
				}
			}
			function drainLazyGzipQueue() {
				var next = lazyGzipQueue.shift();
				if (!next) { return; }
				compressSlotAsync(next).then(function () {
					if (lazyGzipQueue.length) {
						setTimeout(drainLazyGzipQueue, 250);
					}
				});
			}
			function makeLazyJsSlot(srcU8) {
				if (!srcU8 || !srcU8.length) { return null; }
				var slot = { raw: srcU8.slice(), gz: null, evaled: false };
				if (canGzipLazy) {
					lazyGzipQueue.push(slot);
					if (!lazyGzipScheduled) {
						lazyGzipScheduled = true;
						setTimeout(drainLazyGzipQueue, 3000);
					}
				}
				return slot;
			}
			function evalLazyJsSlot(slot) {
				if (!slot || slot.evaled) { return Promise.resolve(); }
				if (slot.raw) {
					try {
						(0, eval)(td.decode(slot.raw));
						slot.evaled = true;
						slot.raw = null;
						slot.gz = null;
						return Promise.resolve();
					} catch (err) {
						return Promise.reject(err);
					}
				}
				if (slot.gz) {
					var ds = new DecompressionStream("gzip");
					var w = ds.writable.getWriter();
					w.write(slot.gz).catch(function () {});
					w.close().catch(function () {});
					return new Response(ds.readable).text().then(function (txt) {
						(0, eval)(txt);
						slot.evaled = true;
						slot.gz = null;
					});
				}
				return Promise.resolve();
			}
			var packedTranslator = null, packedBridge = null, packedModrinth = null;
			if (hasSavedJavaMods) {
				if (rest.js_translator && rest.js_translator.length) { (0, eval)(td.decode(rest.js_translator)); }
				if (rest.js_bridge && rest.js_bridge.length) { (0, eval)(td.decode(rest.js_bridge)); }
			} else {
				packedTranslator = makeLazyJsSlot(rest.js_translator);
				packedBridge = makeLazyJsSlot(rest.js_bridge);
			}
			var jvmModsLazyPromise = null;
			window.__minecraftEnsureJvmMods = function () {
				if (window.EaglerJvmTranslator && window.EaglerJvmBridge) { return Promise.resolve(true); }
				if (!jvmModsLazyPromise) {
					jvmModsLazyPromise = evalLazyJsSlot(packedTranslator).then(function () {
						return evalLazyJsSlot(packedBridge);
					}).then(function () {
						var ok = !!window.EaglerJvmTranslator;
						if (ok) {
							packedTranslator = null;
							packedBridge = null;
						} else {
							jvmModsLazyPromise = null;
						}
						return ok;
					}, function (err) {
						console.error("[26.3-offline] lazy JVM mod runtime eval failed", err);
						jvmModsLazyPromise = null;
						return false;
					});
				}
				return jvmModsLazyPromise;
			};
			packedModrinth = makeLazyJsSlot(rest.js_modrinth);
			var packedUpdater = (rest.js_updater && rest.js_updater.length) ? rest.js_updater.slice() : null;
			window.__minecraftOfflineMode = true;
			var modrinthLazyPromise = null;
			window.__minecraftEnsureModrinth = function () {
				if (window.MinecraftWebModrinth) { return Promise.resolve(true); }
				if (!modrinthLazyPromise) {
					modrinthLazyPromise = evalLazyJsSlot(packedModrinth).then(function () {
						var ok = !!window.MinecraftWebModrinth;
						if (ok) {
							packedModrinth = null;
						} else {
							modrinthLazyPromise = null;
						}
						return ok;
					}, function (err) {
						console.error("[26.3-offline] lazy Modrinth eval failed", err);
						modrinthLazyPromise = null;
						return false;
					});
				}
				return modrinthLazyPromise;
			};
			var packedWgslJs = null, packedWgslWasm = null;
			if (window.__minecraftEarlyWebGpuWanted) {
				if (shaderPackSelected()) {
					if (rest.wgsl_wasm && rest.wgsl_wasm.length) { window.__minecraftWgslTranslatorBytes = rest.wgsl_wasm.slice(); }
					if (rest.js_wgsl && rest.js_wgsl.length) { (0, eval)(td.decode(rest.js_wgsl)); }
				} else {
					packedWgslJs = (rest.js_wgsl && rest.js_wgsl.length) ? rest.js_wgsl.slice() : null;
					packedWgslWasm = (rest.wgsl_wasm && rest.wgsl_wasm.length) ? rest.wgsl_wasm.slice() : null;
				}
			}
			window.__minecraftEnsureWgsl = function () {
				if (window.__mcwgsl) { return Promise.resolve(true); }
				try {
					if (packedWgslWasm) { window.__minecraftWgslTranslatorBytes = packedWgslWasm; packedWgslWasm = null; }
					if (packedWgslJs) { (0, eval)(td.decode(packedWgslJs)); packedWgslJs = null; }
					return Promise.resolve(!!window.__mcwgsl);
				} catch (err) {
					console.error("[26.3-offline] lazy WGSL compiler eval failed", err);
					return Promise.resolve(false);
				}
			};

			var meta = JSON.parse(td.decode(rest.meta));
			window.__minecraftFiles = meta.files || {};
			window.__minecraftHasSounds = !!(meta.files && meta.files["sounds_index.json"] && meta.files["sounds_index.json"].length > 2);
			var parsedIndex = earlyParsedIndex;
			earlyParsedIndex = null;
			if (!parsedIndex) {
				try { parsedIndex = buildParsedAssetsIndex(td.decode(rest.index)); } catch (e) { parsedIndex = null; }
			}
			window.__minecraftAssetsIndex = parsedIndex ? parsedIndex.obj : td.decode(rest.index);
			window.__minecraftParsedAssetsIndex = parsedIndex;
			if (rest.structures && rest.structures.length && rest.structures_index && rest.structures_index.length) {
				window.__minecraftStructuresReady = {
					bin: rest.structures.slice(),
					index: td.decode(rest.structures_index)
				};
				window.__minecraftReleaseStructures = function () {
					window.__minecraftStructuresReady = null;
				};
			} else if (meta.hasStructures && offlineCache && structKey) {
				var lazyStructPromise = null;
				var sStore = offlineCache, sKey = structKey;
				window.__minecraftEnsureStructures = function () {
					if (window.__minecraftStructuresReady) {
						return Promise.resolve(window.__minecraftStructuresReady);
					}
					if (!lazyStructPromise) {
						lazyStructPromise = Promise.resolve(sStore.get(sKey)).then(function (rawS) {
							if (!rawS || !rawS.length) {
								if (window.__minecraftRemoveCacheHint) { window.__minecraftRemoveCacheHint(sStore, sKey); }
								return null;
							}
							var sEnt = window.__minecraftArchiveUnpack(rawS);
							if (!sEnt || !sEnt.structures || !sEnt.structures_index) { return null; }
							var ready = { bin: sEnt.structures, index: td.decode(sEnt.structures_index) };
							window.__minecraftStructuresReady = ready;
							return ready;
						}, function () {
							return null;
						});
					}
					return lazyStructPromise;
				};
				window.__minecraftReleaseStructures = function () {
					window.__minecraftStructuresReady = null;
					lazyStructPromise = null;
				};
			}
			// Only slice assets.bin if non-asset slack in the backing buffer exceeds 16 MiB
			// (avoids a peak RAM spike and memcpy on default 2-stream offline boots).
			var assets = (rest.assets.buffer.byteLength - rest.assets.byteLength > 16 * 1024 * 1024)
				? rest.assets.slice() : rest.assets;
			if (!earlyPanoramaStarted) {
				predecodePanorama(parsedIndex || window.__minecraftAssetsIndex, assets);
			}
			var objects = rest.objects.slice();
			var shaderPacks = rest.shaderpacks ? rest.shaderpacks.slice() : null;
			var shaderWarm = rest.shader_warm ? rest.shader_warm.slice() : null;
			var ogvpWasm = rest.ogvp_wasm ? rest.ogvp_wasm.slice() : null;
			var ogvpMeta = rest.ogvp_meta ? rest.ogvp_meta.slice() : null;
			rest = null;
			var hasWgsl = parsedIndex
				? parsedIndex.hasWgsl
				: (typeof window.__minecraftAssetsIndex === "string" && window.__minecraftAssetsIndex.indexOf(WGSL_MANIFEST_KEY) >= 0);
			if (!hasWgsl) {
				if (window.__minecraftWebGpuDevice) {
					try { window.__minecraftWebGpuDevice.destroy(); } catch (e) {}
					window.__minecraftWebGpuDevice = null;
				}
				window.__minecraftWebGpuState = "no wgsl";
				window.__minecraftEarlyWebGpu = null;
				startShaderWarm(shaderWarm);
			} else if (!window.__minecraftEarlyWebGpu) {
				startShaderWarm(shaderWarm);
			} else if (shaderWarm) {
				var warmForFallback = shaderWarm;
				window.__minecraftEarlyWebGpu.then(function (res) {
					var wf = warmForFallback; warmForFallback = null;
					if (!res && wf) { startShaderWarm(wf); }
				}, function () {
					var wf = warmForFallback; warmForFallback = null;
					if (wf) { startShaderWarm(wf); }
				});
			}
			shaderWarm = null;
			var ogvp = null;
			var ogvpPromise = null;
			var sfxEl = document.getElementById("p-sfx");
			var ensureOgvp = null;
			if (sfxEl && ogvpWasm && ogvpMeta) {
				ensureOgvp = function () {
					if (!ogvpPromise) {
						ogvpPromise = (async function () {
							var sfxT0 = performance.now();
							var ogvpAudio = window.__minecraftPayloadDecode(sfxEl);
							removeEl(sfxEl);
							sfxEl = null;
							var wBytes = ogvpWasm, mBytes = ogvpMeta;
							ogvpWasm = null; ogvpMeta = null;
							ogvp = await createOgvpDecoder(wBytes, mBytes, ogvpAudio);
							console.info("[26.3-offline] OGVP-V4 lazy audio decoder ready (" + (ogvp ? ogvp.count : 0) + " sounds, " + Math.round(performance.now() - sfxT0) + "ms)");
							return ogvp;
						})().catch(function (err) {
							console.error("[26.3-offline] OGVP-V4 audio decoder failed", err);
							return null;
						});
					}
					return ogvpPromise;
				};
			} else if (sfxEl) {
				removeEl(sfxEl);
				sfxEl = null;
			}
			window.__minecraftAssetsBinRaw = assets;
			window.__minecraftWorkerAssetsRaw = assets;
			window.__minecraftWorkerAssetsIndex = window.__minecraftAssetsIndex;
			assets = null;
			installObjectShim(objects, meta.objects, function () { return ogvp; }, ensureOgvp);
			objects = null;
			shell.mark("assets");

			stage("Compiling", 45);
			var module = await compilePromise;
			compilePromise = null;
			shell.mark("engine");
			window.__minecraftWebSharedModule = module;
			window.__minecraftClientModule = module;
			// The server worker shares __minecraftWebSharedModule; only retain raw wasm bytes if ?splitwasm is requested.
			var simdBindHook = "\n;(function(){var G=typeof globalThis!=='undefined'?globalThis:self;"
				+ "var T=G.TeaVM&&G.TeaVM.wasmGC;if(T&&T.load&&!T.__mcWebSimdHook){T.__mcWebSimdHook=1;"
				+ "var origLoad=T.load;T.load=function(){return Promise.resolve(origLoad.apply(this,arguments)).then(function(inst){"
				+ "try{var s=G.__mcWebSimd||G.__twitSimd;var m=G.__teavmMemory||(inst&&inst.exports&&inst.exports['teavm.memory']);"
				+ "if(s&&m){s.bind(m);}}catch(e){}return inst;});};}})();";
			window.__minecraftWorkerServerRuntime = simdSrc ? (simdSrc + "\n" + runtime + simdBindHook) : runtime;
			simdSrc = "";
			runtime = "";
			if (/[?&]splitwasm(?:[=&]|$)/.test(location.search || "")) {
				window.__minecraftWorkerServerWasm = pendingOfflineCacheWrite ? wasm.slice() : wasm;
			}
			wasm = null;
			window.__minecraftServerModuleUrl = "embedded:";
			var compile = WebAssembly.compile;
			WebAssembly.compile = function (src, opts) {
				return src instanceof WebAssembly.Module ? Promise.resolve(src) : compile.call(WebAssembly, src, opts);
			};
			var before = Promise.resolve(shell.beforeMain ? shell.beforeMain() : null).catch(function () {});
			var teavm = (await Promise.all([TeaVM.wasmGC.load(module), before]))[0];
			if (typeof teavm.exports.main !== "function") { throw new Error("TeaVM WASM-GC module did not export main"); }
			var simd = window.__mcWebSimd || window.__twitSimd;
			if (simd) {
				var simdMem = window.__teavmMemory || teavm.exports["teavm.memory"];
				if (simdMem) { simd.bind(simdMem); }
			}
			glProbeReady = true;
			stage("Starting", 100);
			fitCanvas();
			shell.engineStarting();
			teavm.exports.main([]);
			var offlineTitleNotified = false;
			function notifyOfflineTitle() {
				if (offlineTitleNotified) { return; }
				offlineTitleNotified = true;
				if (typeof window.__minecraftNotifyWorkerTitle === "function") {
					window.__minecraftNotifyWorkerTitle();
				}
				if (packedUpdater) {
					try {
						(0, eval)(td.decode(packedUpdater));
						packedUpdater = null;
						if (window.WebcraftUpdater && typeof window.WebcraftUpdater.checkNow === "function") {
							window.WebcraftUpdater.checkNow(false);
						}
					} catch (uErr) {}
				}
			}
			var offlineCacheFlushed = false;
			function flushOfflineCache() {
				if (offlineCacheFlushed) { return; }
				offlineCacheFlushed = true;
				notifyOfflineTitle();
				var job = pendingOfflineCacheWrite;
				pendingOfflineCacheWrite = null;
				if (!job || !job.cache) { return; }
				var cStore = job.cache, wKey = job.wasmKey, rKey = job.restKey, sKey = job.structKey;
				var wRef = job.wasm, rRef = job.rest;
				job.wasm = null; job.rest = null;
				var keepKeys = [wKey, rKey];
				Promise.resolve().then(function () {
					if (!wRef) { return; }
					var buf = wRef; wRef = null;
					return Promise.resolve(cStore.put(wKey, buf)).then(function () {
						if (window.__minecraftAddCacheHint) { window.__minecraftAddCacheHint(cStore, wKey); }
					});
				}).catch(function () {}).then(function () {
					if (!rRef) { return; }
					var rawBuf = rRef; rRef = null;
					var slimBuf = rawBuf;
					var structBuf = null;
					if (sKey) {
						try {
							var ents = window.__minecraftArchiveUnpack(rawBuf);
							if (ents && ents.structures && ents.structures.length && ents.structures_index && ents.structures_index.length) {
								structBuf = packArchive({ structures: ents.structures, structures_index: ents.structures_index });
								var slimEnts = {};
								var ek = Object.keys(ents);
								for (var ei = 0; ei < ek.length; ei++) {
									if (ek[ei] !== "structures" && ek[ei] !== "structures_index") {
										slimEnts[ek[ei]] = ents[ek[ei]];
									}
								}
								slimBuf = packArchive(slimEnts);
								keepKeys.push(sKey);
							}
						} catch (e) {
							slimBuf = rawBuf;
							structBuf = null;
						}
					}
					rawBuf = null;
					var pStruct = structBuf
						? Promise.resolve(cStore.put(sKey, structBuf)).then(function () {
							if (window.__minecraftAddCacheHint) { window.__minecraftAddCacheHint(cStore, sKey); }
						})
						: Promise.resolve();
					structBuf = null;
					return pStruct.then(function () {
						var b = slimBuf; slimBuf = null;
						return Promise.resolve(cStore.put(rKey, b)).then(function () {
							if (window.__minecraftAddCacheHint) { window.__minecraftAddCacheHint(cStore, rKey); }
							if (window.__minecraftPruneStore) {
								return window.__minecraftPruneStore(cStore, keepKeys);
							}
						});
					});
				}).catch(function () {});
			}
			if (shell && typeof shell.on === "function") {
				shell.on("title", function () {
					notifyOfflineTitle();
					setTimeout(flushOfflineCache, 250);
				});
				shell.on("reloaded", function () {
					notifyOfflineTitle();
					setTimeout(flushOfflineCache, 500);
				});
			}
			setTimeout(flushOfflineCache, 15000);
			if (ensureOgvp) {
				var ogvpScheduled = false;
				var scheduleOgvp = function () {
					if (ogvpScheduled) { return; }
					ogvpScheduled = true;
					if (typeof requestIdleCallback === "function") {
						requestIdleCallback(function () { ensureOgvp(); }, { timeout: 2000 });
					} else {
						setTimeout(function () { ensureOgvp(); }, 250);
					}
				};
				if (shell && typeof shell.on === "function") {
					shell.on("title", scheduleOgvp);
					shell.on("reloaded", function () { setTimeout(scheduleOgvp, 2000); });
				} else {
					setTimeout(scheduleOgvp, 2500);
				}
			}
			seedShaderPacks(shaderPacks, meta.shaderpacks);
			shaderPacks = null;
		} catch (error) {
			shell.bootFailed(error);
			console.error("[26.3-offline] startup failed", error);
		}
	}
	boot();
})();"""

def shader_pack_bundle(folder):
    if not folder:
        return b"", []
    listing = json.loads(text(os.path.join(folder, "packs.json")))
    blob, spans = bytearray(), []
    for entry in listing:
        data = read(os.path.join(folder, entry["file"]))
        if data[:2] != b"PK":
            raise ValueError("%s is not a zip" % entry["file"])
        data, _ = _opt_zip(data)
        spans.append({"file": entry["file"], "offset": len(blob), "size": len(data)})
        blob += data
    return bytes(blob), spans

def _check_index_html():
    index_html = text(os.path.join(SRC, "index.html"))
    for needle in ("floatfloat(", "_frag_output_00", "classes263.wasm-runtime.js", "minecraft-web-mesh.js",
                   "minecraft-web-simd-kernels.js",
                   "minecraft-web-jvm-translator.js", "minecraft-web-jvm-bridge.js",
                   "minecraft-web-modrinth.js", "WEAK_GPU_PIXEL_BUDGET"):
        if needle not in index_html:
            raise ValueError("served index.html changed (%s missing); update this packager's BOOT" % needle)

def _extract_script_payload_with_enc(doc, script_id):
    pattern = r'<script\s+([^>]*\bid="%s"[^>]*)>(.*?)</script>' % re.escape(script_id)
    match = re.search(pattern, doc, re.S)
    if not match:
        return None, None
    attrs, body = match.group(1), match.group(2)
    enc_match = re.search(r'\bdata-enc="([^"]+)"', attrs)
    enc = enc_match.group(1) if enc_match else "h85"
    if body.startswith("<![CDATA[") and body.endswith("]]>"):
        body = body[9:-3].replace("]]]]><![CDATA[>", "]]>")
    elif script_id == "p-loader" or enc == "h85":
        body = body.strip()
    return body, enc

def _extract_script_payload(doc, script_id):
    body, _ = _extract_script_payload_with_enc(doc, script_id)
    if body is None:
        raise ValueError("script#%s not found in source offline bundle" % script_id)
    return body

def _decode_payload_text(body, enc):
    if enc == "b122":
        return base122_html_decode(body)
    if enc == "xutf":
        return xml_utf8_decode(body)
    if enc == "win1252":
        return win1252_html_decode(body)
    if enc == "h85":
        cleaned = re.sub(r"[\t\n\f\r ]+", "", body)
        return base64.b85decode(cleaned.replace(".", "<"))
    raise ValueError("unknown payload encoding: %s" % enc)

def _read_bundle_text(path):
    raw = read(path)
    head = raw[:2048].lower()
    if b'charset="windows-1252"' in head or b"charset=windows-1252" in head:
        return win1252_bytes_to_str(raw)
    return raw.decode("utf-8")

def _check_container_header(packed, label):
    if len(packed) < 16 or packed[:8] not in (b"MCXC001\x00", b"MCGC001\x00"):
        raise ValueError("%s has invalid compressed container magic" % label)
    raw_size, packed_size = struct.unpack_from("<II", packed, 8)
    if raw_size < 12 or packed_size != len(packed) - 16 or raw_size + packed_size > 1024 * 1024 * 1024:
        raise ValueError("%s failed container size check (raw=%d, packed=%d, len=%d)" % (
            label, raw_size, packed_size, len(packed)))
    return raw_size, packed_size

def load_prebuilt_decoder(path):
    """Load the compiled XZ decoder WASM from a .wasm file or an existing offline HTML/XML/SVG bundle."""
    raw = read(path)
    if raw[:4] == b"\x00asm":
        return raw
    doc = _read_bundle_text(path)
    loader_b64 = _extract_script_payload(doc, "p-loader")
    wasm = base64.b64decode(loader_b64)
    if wasm[:4] != b"\x00asm":
        raise ValueError("prebuilt decoder in %s does not start with WebAssembly magic" % path)
    return wasm

def load_archive_from_bundle(path, verify_archive=False):
    """Reuse the verified XZ archive(s) + WASM XZ decoder from an existing offline bundle (<2s rebuild)."""
    started = time.time()
    _check_index_html()
    doc = _read_bundle_text(path)
    loader_b64 = _extract_script_payload(doc, "p-loader")
    loader_wasm = base64.b64decode(loader_b64)
    if loader_wasm[:4] != b"\x00asm":
        raise ValueError("p-loader in %s is not a valid WebAssembly module" % path)

    version = json.loads(text(os.path.join(SRC, "version.json")))["id"]
    wasm_sha = ""
    inferred_variant = "silent"
    meta_match = re.search(r'<meta\s+name="minecraft-build"\s+content="([^"]+)"', doc)
    if meta_match:
        build_match = re.match(r'^(\S+)\s+offline,\s+engine\s+([0-9a-f]+),\s+(\S+)$', meta_match.group(1).strip())
        if build_match:
            version = build_match.group(1)
            wasm_sha = build_match.group(2)
            inferred_variant = build_match.group(3)
    cache_match = re.search(r'<meta\s+name="minecraft-cache-key"\s+content="([0-9a-f]+)(?:_[0-9a-f]+)?_([^"_]+)"', doc)
    if cache_match:
        if len(cache_match.group(1)) >= len(wasm_sha):
            wasm_sha = cache_match.group(1)
        inferred_variant = cache_match.group(2)

    wasm_body, wasm_enc = _extract_script_payload_with_enc(doc, "p-wasm")
    rest_body, rest_enc = _extract_script_payload_with_enc(doc, "p-rest")
    if wasm_body is not None and rest_body is not None:
        wasm_packed = _decode_payload_text(wasm_body, wasm_enc)
        rest_packed = _decode_payload_text(rest_body, rest_enc)
        w_raw, _ = _check_container_header(wasm_packed, "p-wasm in " + path)
        r_raw, _ = _check_container_header(rest_packed, "p-rest in " + path)
        meta = {"version": version, "wasmSha256": wasm_sha}
        if verify_archive:
            unpack_container(wasm_packed)
            rest_entries = unpack_container(rest_packed)
            meta = json.loads(rest_entries["meta"].decode("utf-8"))
            version = meta.get("version", version)
            wasm_sha = meta.get("wasmSha256", wasm_sha)
        else:
            wasm_path = os.path.join(SRC, "wasm-gc", "classes263.wasm")
            if os.path.isfile(wasm_path):
                cur_sha = sha256(read(wasm_path))
                if wasm_sha and not cur_sha.startswith(wasm_sha):
                    print("warning: staged classes263.wasm (%s) differs from reused archive (%s)" % (
                        cur_sha[:12], wasm_sha[:12]), flush=True)
                elif not wasm_sha:
                    meta["wasmSha256"] = cur_sha
        print("[reuse] loaded 2-stream archive from %s (loader %d B, wasm %.1f MB + rest %.1f MB -> %.1f MB raw) in %.2fs" % (
            os.path.relpath(path, REPO), len(loader_wasm), len(wasm_packed) / 1e6, len(rest_packed) / 1e6,
            (w_raw + r_raw) / 1e6, time.time() - started), flush=True)
        out = {"version": version, "meta": meta, "wasm_packed": wasm_packed, "rest_packed": rest_packed,
               "loader": loader_b64, "variant": inferred_variant}
        if wasm_enc in ("b122", "xutf"):
            out["wasm_" + wasm_enc] = wasm_body
        if rest_enc in ("b122", "xutf"):
            out["rest_" + rest_enc] = rest_body
        sfx_body, sfx_enc = _extract_script_payload_with_enc(doc, "p-sfx")
        if sfx_body is not None:
            out["sfx_packed"] = _decode_payload_text(sfx_body, sfx_enc)
            if sfx_enc in ("b122", "xutf"):
                out["sfx_" + sfx_enc] = sfx_body
        return out

    # Legacy single-stream bundle reuse
    xz_body, xz_enc = _extract_script_payload_with_enc(doc, "p-xz")
    if xz_body is None:
        raise ValueError("neither p-wasm/p-rest nor p-xz found in %s" % path)
    packed_bytes = _decode_payload_text(xz_body, xz_enc)
    raw_size, _ = _check_container_header(packed_bytes, "p-xz in " + path)
    meta = {"version": version, "wasmSha256": wasm_sha}
    if verify_archive:
        entries = unpack_container(packed_bytes)
        meta = json.loads(entries["meta"].decode("utf-8"))
        version = meta.get("version", version)
        wasm_sha = meta.get("wasmSha256", wasm_sha)
    print("[reuse] loaded legacy archive from %s (loader %d B, container %.1f MB -> %.1f MB raw) in %.2fs" % (
        os.path.relpath(path, REPO), len(loader_wasm), len(packed_bytes) / 1e6, raw_size / 1e6,
        time.time() - started), flush=True)
    return {"version": version, "meta": meta, "xz": xz_body, "xz_enc": xz_enc, "loader": loader_b64,
            "variant": inferred_variant}

def build_archive(sounds_mode, xz_preset, xz_extreme, zig, shaderpacks_dir=None, prebuilt_decoder=None, use_ogvp=True, shared_cache=None):
    started = time.time()
    wasm_dir = os.path.join(SRC, "wasm-gc")
    wasm = read(os.path.join(wasm_dir, "classes263.wasm"))
    runtime = read(os.path.join(wasm_dir, "classes263.wasm-runtime.js"))
    if wasm[:4] != b"\x00asm":
        raise ValueError("classes263.wasm has no WebAssembly header (is a link running?)")
    if b"callInFiber" not in runtime:
        raise ValueError("classes263.wasm-runtime.js is unpatched (patchWasmGCRuntime did not run)")
    _check_index_html()

    if shared_cache is not None and "assets_opt" in shared_cache:
        assets, index, struct_assets, struct_index, opt_counts, raw_assets_len = shared_cache["assets_opt"]
        print("[%s] OPT pre-unpack: reused cached assets %.1f MB -> %.1f MB (+ structures %.1f MB)" % (
            sounds_mode, raw_assets_len / 1e6, len(assets) / 1e6, len(struct_assets) / 1e6), flush=True)
    else:
        raw_assets = gzip.decompress(read(os.path.join(SRC, "assets.bin.gz")))
        raw_index = gzip.decompress(read(os.path.join(SRC, "assets_index.json.gz")))
        spans_map = _decode_index_spans(json.loads(raw_index.decode("utf-8")))
        extra_chunks = []
        cursor = len(raw_assets)
        lazy_path = os.path.join(SRC, "lazy_assets.json")
        if os.path.isfile(lazy_path):
            lazy_map = json.loads(text(lazy_path))
            if lazy_map:
                for asset_path, sha in sorted(lazy_map.items()):
                    if asset_path in spans_map:
                        continue
                    obj_path = os.path.join(SRC, "objects", sha[:2], sha)
                    if not os.path.isfile(obj_path):
                        obj_path = os.path.join(MC_OBJECTS, sha[:2], sha)
                    if not os.path.isfile(obj_path):
                        raise FileNotFoundError("lazy asset %s (%s) missing from %s" % (asset_path, sha, SRC))
                    blob = read(obj_path)
                    if hashlib.sha1(blob).hexdigest() != sha:
                        raise ValueError("lazy asset %s does not match its hash" % obj_path)
                    spans_map[asset_path] = (cursor, len(blob))
                    extra_chunks.append(blob)
                    cursor += len(blob)
        if extra_chunks:
            raw_assets = raw_assets + b"".join(extra_chunks)
            raw_index = json.dumps(
                {k: [off, length] for k, (off, length) in sorted(spans_map.items())},
                separators=(",", ":")
            ).encode("utf-8")
        assets, index, opt_counts = optimize_assets_bundle(raw_assets, raw_index)
        raw_assets_len = len(raw_assets)
        struct_assets, struct_index = b"", b""
        struct_bin_path = os.path.join(SRC, "structures.bin.gz")
        struct_idx_path = os.path.join(SRC, "structures_index.json.gz")
        if os.path.isfile(struct_bin_path) and os.path.isfile(struct_idx_path):
            s_raw_bin = gzip.decompress(read(struct_bin_path))
            s_raw_idx = gzip.decompress(read(struct_idx_path))
            struct_assets, struct_index, s_counts = optimize_assets_bundle(s_raw_bin, s_raw_idx)
            for ck in opt_counts:
                opt_counts[ck] += s_counts[ck]
            raw_assets_len += len(s_raw_bin)
        if shared_cache is not None:
            shared_cache["assets_opt"] = (assets, index, struct_assets, struct_index, opt_counts, raw_assets_len)
        print("[%s] OPT pre-unpack: assets %.1f MB -> %.1f MB (+ structures %.1f MB, nbt=%d, zip=%d, png=%d, json=%d)" % (
            sounds_mode, raw_assets_len / 1e6, len(assets) / 1e6, len(struct_assets) / 1e6,
            opt_counts["nbt"], opt_counts["zip"], opt_counts["png"], opt_counts["json"]), flush=True)

    objects, sha_map, sounds, languages, ogvp_meta, ogvp_audio, ogvp_wasm = object_pack(
        sounds_mode, use_ogvp=use_ogvp, zig=zig)
    version_raw = text(os.path.join(SRC, "version.json"))
    version = json.loads(version_raw)["id"]
    def _subtitle_only_sounds_json(raw_text):
        try:
            events = json.loads(raw_text)
        except Exception:
            return "{}"
        if not isinstance(events, dict):
            return "{}"
        slim = {}
        for event_id, entry in events.items():
            if isinstance(entry, dict) and entry.get("subtitle"):
                slim[event_id] = {"sounds": [], "subtitle": entry["subtitle"]}
        return json.dumps(slim, sort_keys=True, separators=(",", ":"))

    raw_sounds_json = text(os.path.join(SRC, "sounds.json"))
    if sounds_mode == "none":
        packed_sounds_json = _subtitle_only_sounds_json(raw_sounds_json)
    else:
        opt_sounds_bytes, _ = _opt_json(raw_sounds_json.encode("utf-8"))
        packed_sounds_json = opt_sounds_bytes.decode("utf-8")
    opt_version_bytes, _ = _opt_json(version_raw.encode("utf-8"))
    files = {
        "sounds_index.json": json.dumps(sounds, separators=(",", ":")),
        "lang_index.json": json.dumps(languages, separators=(",", ":")),
        "version.json": opt_version_bytes.decode("utf-8"),
        "sounds.json": packed_sounds_json,
    }
    meta = {"version": version, "files": files, "objects": sha_map, "sounds": sounds_mode,
            "hasStructures": bool(struct_assets and struct_index),
            "wasmSha256": sha256(wasm), "runtimeSha256": sha256(runtime), "assetsSha256": sha256(assets),
            "built": time.strftime("%Y-%m-%dT%H:%M:%S")}
    if ogvp_audio:
        meta["ogvp"] = "v4"
        meta["sfxSha256"] = sha256(ogvp_audio)
    packs, pack_spans = shader_pack_bundle(shaderpacks_dir)
    if pack_spans:
        meta["shaderpacks"] = pack_spans

    wasm_entries = {"wasm": wasm}
    rest_entries = {
        "meta": json.dumps(meta, separators=(",", ":")).encode("utf-8"),
        "index": index,
        "runtime": runtime,
        "assets": assets,
        "objects": objects,
    }
    if struct_assets and struct_index:
        rest_entries["structures"] = struct_assets
        rest_entries["structures_index"] = struct_index
    shader_warm_path = os.path.join(SRC, "shader-warm.json")
    if os.path.isfile(shader_warm_path):
        sw_bytes, _ = _opt_json(read(shader_warm_path))
        rest_entries["shader_warm"] = sw_bytes
    if ogvp_meta and ogvp_wasm:
        rest_entries["ogvp_wasm"] = ogvp_wasm
        rest_entries["ogvp_meta"] = ogvp_meta
    for entry_key, filename in PACKED_SCRIPTS:
        script_path = os.path.join(SRC, filename)
        if os.path.isfile(script_path):
            if entry_key == "js_mesh":
                mesh_src = text(script_path)
                mesh_src, mesh_subs = MESH_WORKER_RE.subn(
                    'new Worker(window.__minecraftWebMeshWorkerUrl || new URL("minecraft-web-mesh-worker.js", location.href))',
                    mesh_src)
                if mesh_subs != 1:
                    raise ValueError("minecraft-web-mesh.js no longer spawns its worker the expected way")
                rest_entries[entry_key] = mesh_src.encode("utf-8")
            else:
                rest_entries[entry_key] = read(script_path)
    wgsl_wasm_path = os.path.join(wasm_dir, "minecraft_web_wgsl.wasm")
    if os.path.isfile(wgsl_wasm_path):
        rest_entries["wgsl_wasm"] = read(wgsl_wasm_path)
    if pack_spans:
        rest_entries["shaderpacks"] = packs
        print("[%s] shader packs: %d, %.1f MB" % (sounds_mode, len(pack_spans), len(packs) / 1e6), flush=True)

    print("[%s] 2-stream archive: wasm %.1f MB | rest: assets %.1f MB%s, objects %.1f MB (%d sounds%s), %d packed JS; xz -%d%s ..." % (
        sounds_mode, len(wasm) / 1e6, len(assets) / 1e6,
        (" + structures %.1f MB" % (len(struct_assets) / 1e6)) if struct_assets else "",
        len(objects) / 1e6, len(sounds),
        (", OGVP-V4 %.2f MB raw audio" % (len(ogvp_audio) / 1e6)) if ogvp_audio else "",
        len(PACKED_SCRIPTS), xz_preset, "e" if xz_extreme else ""), flush=True)
    if shared_cache is not None and "loader_wasm" in shared_cache:
        loader_wasm = shared_cache["loader_wasm"]
    else:
        loader_wasm = load_prebuilt_decoder(prebuilt_decoder) if prebuilt_decoder else build_decoder(zig)
        if shared_cache is not None:
            shared_cache["loader_wasm"] = loader_wasm

    wasm_cached = shared_cache.get("wasm_xz") if shared_cache is not None else None
    if wasm_cached is not None:
        wasm_packed, wasm_raw_b, wasm_packed_b = wasm_cached
        rest_packed, rest_raw_b, rest_packed_b = xz_container(rest_entries, xz_preset, xz_extreme, 128)
    else:
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            f_wasm = pool.submit(xz_container, wasm_entries, xz_preset, xz_extreme, 128)
            f_rest = pool.submit(xz_container, rest_entries, xz_preset, xz_extreme, 128)
            wasm_packed, wasm_raw_b, wasm_packed_b = f_wasm.result()
            rest_packed, rest_raw_b, rest_packed_b = f_rest.result()
        if shared_cache is not None:
            shared_cache["wasm_xz"] = (wasm_packed, wasm_raw_b, wasm_packed_b)

    if wasm_cached is None:
        unpacked_wasm = unpack_container(wasm_packed)
        if unpacked_wasm["wasm"] != wasm:
            raise ValueError("archive round trip failed")
    unpacked_rest = unpack_container(rest_packed)
    if unpacked_rest["assets"] != assets or unpacked_rest["objects"] != objects \
            or (struct_assets and (unpacked_rest.get("structures") != struct_assets or unpacked_rest.get("structures_index") != struct_index)) \
            or (pack_spans and unpacked_rest["shaderpacks"] != packs) \
            or ("shader_warm" in rest_entries and unpacked_rest["shader_warm"] != rest_entries["shader_warm"]) \
            or (ogvp_meta and (unpacked_rest["ogvp_meta"] != ogvp_meta or unpacked_rest["ogvp_wasm"] != ogvp_wasm)):
        raise ValueError("archive round trip failed")
    for entry_key, _ in PACKED_SCRIPTS:
        if entry_key in rest_entries and unpacked_rest[entry_key] != rest_entries[entry_key]:
            raise ValueError("packed script round trip failed: " + entry_key)
    if "wgsl_wasm" in rest_entries and unpacked_rest["wgsl_wasm"] != rest_entries["wgsl_wasm"]:
        raise ValueError("wgsl_wasm round trip failed")

    print("[%s] compressed %.1f MB -> %.1f MB (wasm %.1f MB + rest %.1f MB%s) in %.0fs" % (
        sounds_mode, (wasm_raw_b + rest_raw_b) / 1e6,
        (wasm_packed_b + rest_packed_b + len(ogvp_audio)) / 1e6,
        wasm_packed_b / 1e6, rest_packed_b / 1e6,
        (" + ogvp-v4 %.1f MB" % (len(ogvp_audio) / 1e6)) if ogvp_audio else "",
        time.time() - started), flush=True)
    res = {
        "version": version,
        "meta": meta,
        "wasm_packed": wasm_packed,
        "rest_packed": rest_packed,
        "loader": base64.b64encode(loader_wasm).decode("ascii"),
    }
    if ogvp_audio:
        res["sfx_packed"] = ogvp_audio
    return res

_MINIFY_CACHE = {}

def _minify_css(css):
    if "</style" in css.lower() or "]]>" in css:
        return css
    key = ("css", hashlib.sha256(css.encode("utf-8")).hexdigest())
    if key in _MINIFY_CACHE:
        return _MINIFY_CACHE[key]
    out = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
    out = re.sub(r"\s+", " ", out)
    out = re.sub(r"\s*([{};,])\s*", r"\1", out)
    out = re.sub(r":\s+", ":", out)
    out = out.replace(";}", "}").strip()
    if not out or "</style" in out.lower() or "]]>" in out:
        out = css
    _MINIFY_CACHE[key] = out
    return out

def _minify_net_js(source):
    node_bin = shutil.which("node")
    uglify_bin = os.path.join(REPO, "build", "teavm", "source", "core", "node_modules", "uglify-js", "bin", "uglifyjs")
    if not node_bin or not os.path.isfile(uglify_bin):
        return source
    try:
        with tempfile.TemporaryDirectory(prefix="offline-net-") as work:
            src_path = os.path.join(work, "in.js")
            out_path = os.path.join(work, "out.js")
            with open(src_path, "w", encoding="utf-8", newline="\n") as handle:
                handle.write(source)
            proc = subprocess.run(
                [node_bin, uglify_bin, src_path, "-c", "-m",
                 "-b", "beautify=false,inline_script=true", "-o", out_path],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60,
            )
            if proc.returncode != 0 or not os.path.isfile(out_path):
                return source
            minified = open(out_path, encoding="utf-8").read()
            if not minified or re.search(r"</script|<!--|\]\]>", minified, re.I):
                return source
            chk = subprocess.run([node_bin, "--check", out_path],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
            return minified if chk.returncode == 0 else source
    except (OSError, subprocess.SubprocessError):
        return source

def _minify_inline_js(source):
    key = ("js", hashlib.sha256(source.encode("utf-8")).hexdigest())
    if key in _MINIFY_CACHE:
        return _MINIFY_CACHE[key]
    minified = _minify_net_js(source)
    if minified is source and "`" not in source:
        # Zero-dependency fallback: strip full-line // comments, blank lines, and indentation.
        lines = []
        for raw_line in source.replace("\r\n", "\n").split("\n"):
            s = raw_line.strip()
            if not s or s.startswith("//"):
                continue
            lines.append(s)
        cand = "\n".join(lines)
        if cand and len(cand) < len(source) and not re.search(r"</script|<!--|\]\]>", cand, re.I):
            node_bin = shutil.which("node")
            if node_bin:
                try:
                    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
                        tf.write(cand)
                        tf_path = tf.name
                    try:
                        chk = subprocess.run([node_bin, "--check", tf_path],
                                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=15)
                        if chk.returncode == 0:
                            minified = cand
                    finally:
                        try:
                            os.unlink(tf_path)
                        except OSError:
                            pass
                except (OSError, subprocess.SubprocessError):
                    pass
            else:
                minified = cand
    _MINIFY_CACHE[key] = minified
    return minified

def _resolve_net_js(relays_file=None, auto_relays=True):
    staged_path = os.path.join(SRC, "minecraft-web-net.js")
    tpl_path = os.path.join(REPO, "target_teavm_263", "wasm-gc", "minecraft-web-net.js")
    if relays_file:
        if not os.path.isfile(relays_file):
            raise ValueError("relays file not found: %s" % relays_file)
        entries = encode_relays.load_file(relays_file)
        if not entries:
            raise ValueError("no relays found in %s" % relays_file)
        patched = encode_relays.patch_source(text(tpl_path).replace("\r\n", "\n"), entries)
        print("relays: %d built-in (obfuscated from %s)" % (len(entries), relays_file), flush=True)
        return _minify_inline_js(patched)
    staged = text(staged_path)
    if encode_relays.has_baked_relays(staged):
        return staged
    default_relays = os.path.join(REPO, "relays.local.txt")
    if auto_relays and os.path.isfile(default_relays):
        entries = encode_relays.load_file(default_relays)
        if entries:
            patched = encode_relays.patch_source(text(tpl_path).replace("\r\n", "\n"), entries)
            print("relays: %d built-in (obfuscated from relays.local.txt)" % len(entries), flush=True)
            return _minify_inline_js(patched)
    print("NOTE: offline bundle has 0 built-in relays (add relays.local.txt or pass --relays <file>)", flush=True)
    return staged

def page_parts(relays_file=None, auto_relays=True):
    scripts = [("minecraft_xz_loader.js", text(os.path.join(REPO, "scripts", "minecraft_xz_loader.js")))]
    for name in PAGE_SCRIPTS:
        if name == "minecraft-web-net.js":
            body = _resolve_net_js(relays_file=relays_file, auto_relays=auto_relays)
        else:
            body = text(os.path.join(SRC, name))
        scripts.append((name, body))
    for required in ("boot-logo.png", "favicon.png"):
        if not os.path.isfile(os.path.join(SRC, required)):
            raise ValueError("%s missing from %s: stage the site first" % (required, SRC))
    return {
        "css": text(os.path.join(SRC, "minecraft-web.css")),
        "scripts": scripts,
        "logo": data_uri(os.path.join(SRC, "boot-logo.png"), "image/png"),
        "icon": data_uri(os.path.join(SRC, "favicon.png"), "image/png"),
    }

def html_raw(source, name):
    if re.search(r"</script|<!--", source, re.I):
        raise ValueError("%s cannot be inlined into HTML: contains </script or <!--" % name)
    return source

def _js_escape_non_ascii(source):
    def repl(m):
        cp = ord(m.group(0))
        if cp <= 0xFFFF:
            return "\\u%04x" % cp
        cp -= 0x10000
        return "\\u%04x\\u%04x" % (0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF))
    return re.sub(r"[^\x00-\x7f]", repl, source)

def cdata(source):
    return "<![CDATA[" + source.replace("]]>", "]]]]><![CDATA[>") + "]]>"

def _encode_stream(archive, key, fmt, html_encoding="b122"):
    enc = html_encoding if fmt == "html" else "xutf"
    cache_field = "%s_%s" % (key, enc)
    if cache_field in archive:
        return archive[cache_field], enc
    raw = archive[key + "_packed"]
    if enc == "b122":
        encoded = base122_html_encode(raw)
    elif enc == "win1252":
        encoded = win1252_html_encode(raw)
    else:
        encoded = xml_utf8_encode(raw)
    archive[cache_field] = encoded
    return encoded, enc

def render(fmt, parts, archive, variant, html_encoding="b122"):
    xml = fmt != "html"
    use_win1252 = (fmt == "html" and html_encoding == "win1252")
    wasm_sha = archive["meta"]["wasmSha256"]
    rest_sha = sha256(archive["rest_packed"])[:16] if "rest_packed" in archive else ""
    build_tag = "%s offline, engine %s, %s" % (archive["version"], wasm_sha[:12], variant)
    cache_key = "%s_%s_%s" % (wasm_sha[:32], rest_sha, variant) if rest_sha else "%s_%s" % (wasm_sha, variant)

    def script(source, name, attrs=""):
        source = _minify_inline_js(source)
        if use_win1252:
            source = _js_escape_non_ascii(source)
        body = cdata("\n" + source + "\n") if xml else "\n" + html_raw(source, name) + "\n"
        return "<script%s>%s</script>" % (attrs, body)

    def data(sid, payload, enc=None):
        enc_attr = (' data-enc="%s"' % enc) if enc else ""
        if isinstance(payload, (bytes, bytearray)):
            if b"\x00" in payload or b"\x0d" in payload or re.search(rb"</script|<!--", payload, re.I):
                raise ValueError("binary payload %s contains forbidden HTML sequence" % sid)
            return (('<script type="application/octet-stream" id="%s"%s>' % (sid, enc_attr)).encode("ascii")
                    + bytes(payload) + b"</script>")
        if re.search(r"</script|<!--", payload, re.I):
            raise ValueError("payload %s contains </script or <!--" % sid)
        if xml and enc == "xutf":
            if "<" in payload or "&" in payload or "]]>" in payload:
                raise ValueError("xutf payload %s contains forbidden XML sequence" % sid)
            body = payload
        else:
            body = cdata(payload) if xml else payload
        return '<script type="application/octet-stream" id="%s"%s>%s</script>' % (sid, enc_attr, body)

    css = _minify_css(parts["css"])
    if "</style" in css:
        raise ValueError("minecraft-web.css contains </style")
    if use_win1252:
        css = re.sub(r"[^\x00-\x7f]", lambda m: "\\%x " % ord(m.group(0)), css)
    style = "<style>%s</style>" % (("/*" + cdata("*/\n" + css + "\n/*") + "*/") if xml else "\n" + css + "\n")
    charset = "windows-1252" if use_win1252 else "UTF-8"
    def _xml_attr(val):
        return str(val).replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;").replace(">", "&gt;")

    app_ver_info = {}
    for candidate in (os.path.join(SRC, "webcraft-version.json"), os.path.join(REPO, "webcraft-version.json")):
        if os.path.isfile(candidate):
            try:
                app_ver_info = json.loads(text(candidate))
            except Exception:
                app_ver_info = {}
            break

    head = [
        '<meta charset="%s" />' % charset,
        '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover" />',
        '<title>webcraft</title>',
        '<meta name="author" content="chiikabu (github.com/chiikabu)" />',
        '<meta name="theme-color" content="%s" />' % BG,
        '<meta name="minecraft-build" content="%s" />' % build_tag,
        '<meta name="minecraft-cache-key" content="%s" />' % cache_key,
    ]
    if app_ver_info.get("version"):
        head.append('<meta name="webcraft-version" content="%s" />' % _xml_attr(app_ver_info["version"]))
    if app_ver_info.get("feedUrl"):
        head.append('<meta name="webcraft-update-feed" content="%s" />' % _xml_attr(app_ver_info["feedUrl"]))
    if app_ver_info.get("downloadUrl"):
        head.append('<meta name="webcraft-download-url" content="%s" />' % _xml_attr(app_ver_info["downloadUrl"]))
    if app_ver_info.get("offlineHtmlUrl"):
        head.append('<meta name="webcraft-offline-url" content="%s" />' % _xml_attr(app_ver_info["offlineHtmlUrl"]))
    if archive["meta"].get("hasStructures"):
        head.append('<meta name="minecraft-has-structures" content="1" />')
    head.extend([
        '<link rel="icon" href="%s" />' % parts["icon"],
        style,
    ])
    if xml:
        head.append(script(XML_PRELUDE, "xml prelude"))
    for name, source in parts["scripts"]:
        head.append(script(source, name))

    body = [
        '<canvas id="game_frame" width="854" height="480"></canvas>',
        '<div id="log"></div>',
        '<div id="boot" role="progressbar" aria-label="Loading webcraft" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">',
        '<img id="logo" src="%s" alt="Mojang Studios" />' % parts["logo"],
        '<div id="bar"><div id="fill"></div></div>',
        '<div id="stage">Loading. If this stays here, open the file with Chrome, Edge or Safari instead of a file viewer.</div>',
        '<div id="joining" hidden="hidden"></div>',
        '</div>',
        data("p-loader", archive["loader"]),
    ]
    if "wasm_packed" in archive and "rest_packed" in archive:
        wasm_text, wasm_enc = _encode_stream(archive, "wasm", fmt, html_encoding)
        rest_text, rest_enc = _encode_stream(archive, "rest", fmt, html_encoding)
        body.append(data("p-wasm", wasm_text, wasm_enc))
        body.append(data("p-rest", rest_text, rest_enc))
        if archive.get("sfx_packed"):
            sfx_text, sfx_enc = _encode_stream(archive, "sfx", fmt, html_encoding)
            body.append(data("p-sfx", sfx_text, sfx_enc))
    else:
        body.append(data("p-xz", archive["xz"], archive.get("xz_enc", "h85")))
    body.append(script(BOOT, "boot"))

    html_attrs = 'lang="en" style="width:100%%;height:100%%;margin:0;background:%s;"' % BG
    if use_win1252:
        out_parts = [
            ("<!DOCTYPE html>\n<html %s>\n<head>\n" % html_attrs).encode("ascii"),
            ("\n".join(head)).encode("ascii"),
            b"\n</head>\n<body>\n",
        ]
        for idx, item in enumerate(body):
            if idx:
                out_parts.append(b"\n")
            out_parts.append(item if isinstance(item, bytes) else item.encode("ascii"))
        out_parts.append(b"\n</body>\n</html>\n")
        return b"".join(out_parts)

    page = "<head>\n%s\n</head>\n<body>\n%s\n</body>" % ("\n".join(head), "\n".join(body))
    if fmt == "html":
        return "<!DOCTYPE html>\n<html %s>\n%s\n</html>\n" % (html_attrs, page)
    if fmt in ("xhtml", "xml"):
        return ('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="%s" %s>\n%s\n</html>\n'
                % (XHTML_NS, html_attrs, page))

    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<svg xmlns="http://www.w3.org/2000/svg" width="100%%" height="100%%" style="display:block;background:%s;">\n'
            '<title>webcraft</title>\n'
            '<foreignObject x="0" y="0" width="100%%" height="100%%">\n'
            '<html xmlns="%s" %s>\n%s\n</html>\n'
            '</foreignObject>\n</svg>\n' % (BG, XHTML_NS, html_attrs, page))

def check_xml(path):
    import xml.parsers.expat
    parser = xml.parsers.expat.ParserCreate()
    with open(path, "rb") as handle:
        while True:
            chunk = handle.read(1 << 22)
            parser.Parse(chunk, not chunk)
            if not chunk:
                break

def main():
    global SRC
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--web", help="the staged site folder to pack (default: site)")
    parser.add_argument("--out-dir", default=os.path.join(REPO, "dist"))
    parser.add_argument("--out", metavar="FILE",
                        help="write a single output file to this exact path (requires one format and one variant)")
    parser.add_argument("--formats", nargs="+", choices=FORMATS, default=list(FORMATS))
    parser.add_argument("--variants", nargs="+", choices=sorted(VARIANTS), default=None)
    parser.add_argument("--encoding", choices=("b122", "win1252"), default="b122",
                        help="HTML payload encoding: b122 (UTF-8 HTTP-safe, default) or win1252 (ultra-compact +1.18%% file:// HTML)")
    parser.add_argument("--xz-preset", type=int, choices=range(0, 10), default=8)
    parser.add_argument("--no-xz-extreme", action="store_true")
    parser.add_argument("--no-ogvp", action="store_true",
                        help="disable OGVP-V4 lossless Vorbis bitstream re-coding for sound variants")
    parser.add_argument("--zig", default=DEFAULT_ZIG if os.path.isfile(DEFAULT_ZIG) else "zig")
    parser.add_argument("--prebuilt-decoder", metavar="PATH",
                        help="use a prebuilt XZ decoder .wasm or extract p-loader from an existing offline bundle instead of running zig")
    parser.add_argument("--reuse-archive-from", metavar="BUNDLE",
                        help="fast mode: reuse the XZ archive and decoder from an existing offline bundle while re-inlining the latest page scripts/CSS/BOOT")
    parser.add_argument("--verify-archive", action="store_true",
                        help="with --reuse-archive-from, fully decompress and verify the reused XZ archive before writing")
    parser.add_argument("--shaderpacks", metavar="DIR",
                        help="optionally bundle shader packs listed in DIR/packs.json (none bundled by default)")
    parser.add_argument("--no-shaderpacks", action="store_true",
                        help="do not bundle any shader packs (default)")
    parser.add_argument("--relays", metavar="FILE", default=None,
                        help="bake obfuscated built-in relays from FILE into the offline bundle "
                             "(default: keeps staged site relays or auto-uses relays.local.txt)")
    parser.add_argument("--no-relays", action="store_true",
                        help="do not auto-load relays.local.txt when site/minecraft-web-net.js has none")
    args = parser.parse_args()
    if args.no_shaderpacks:
        args.shaderpacks = None
    if args.web:
        SRC = os.path.abspath(args.web)
    parts = page_parts(relays_file=args.relays, auto_relays=(not args.no_relays))

    if args.reuse_archive_from:
        if args.variants is not None and len(args.variants) != 1:
            parser.error("--reuse-archive-from holds one archive; pass at most one --variants value")
        if args.out and len(args.formats) != 1:
            parser.error("--out requires exactly one format and one variant")
        archive = load_archive_from_bundle(args.reuse_archive_from, verify_archive=args.verify_archive)
        variants = args.variants if args.variants is not None else [archive.get("variant") or "silent"]
        archive_iter = [(variants[0], archive)]
    else:
        variants = args.variants if args.variants is not None else ["sound", "silent"]
        if args.out and (len(variants) != 1 or len(args.formats) != 1):
            parser.error("--out requires exactly one format and one variant")
        shared_cache = {}
        archive_iter = (
            (variant, build_archive(VARIANTS[variant], args.xz_preset, not args.no_xz_extreme, args.zig,
                                    args.shaderpacks, prebuilt_decoder=args.prebuilt_decoder,
                                    use_ogvp=(not args.no_ogvp), shared_cache=shared_cache))
            for variant in variants
        )

    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    else:
        os.makedirs(args.out_dir, exist_ok=True)

    for variant, archive in archive_iter:
        for fmt in args.formats:
            out = os.path.abspath(args.out) if args.out else os.path.join(
                args.out_dir, "minecraft-%s-offline-%s.%s" % (archive["version"], variant, fmt))
            document = render(fmt, parts, archive, variant, html_encoding=args.encoding)
            tmp = out + ".tmp"
            if isinstance(document, bytes):
                with open(tmp, "wb") as handle:
                    handle.write(document)
            else:
                with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
                    handle.write(document)
            if fmt != "html":
                check_xml(tmp)
            os.replace(tmp, out)
            print("wrote %s (%.1f MB)" % (os.path.relpath(out, REPO), os.path.getsize(out) / 1e6), flush=True)
    return 0

if __name__ == "__main__":
    sys.exit(main())
