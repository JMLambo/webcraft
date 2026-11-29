// minecraft-web
// Lazy loader + ephemeral Web Worker pool for the Naga GLSL->WGSL WASM translator.
// Zero bytes fetched on normal boot; WASM is only loaded when a shader pack activates on WebGPU.
(function () {
	"use strict";
	var g = typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this);
	if (g.__mcwgsl) { return; }

	var WORKER_COUNT = 2;
	var DEFAULT_WASM_PATH = "wasm-gc/minecraft_web_wgsl.wasm";

	var compiledModule = null;
	var compilePromise = null;
	var workerBlobUrl = null;
	var workers = [];
	var mainExports = null;
	var useMainThread = false;
	var initState = 0; // 0 = idle, 1 = loading, 2 = ready
	var pendingReady = [];
	var pendingError = [];
	var nextWorker = 0;
	var nextSeq = 1;
	var inflight = {};

	var textEncoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
	var textDecoder = typeof TextDecoder === "function" ? new TextDecoder() : null;

	function encodeUtf8(str) {
		if (textEncoder) { return textEncoder.encode(str); }
		var out = [];
		for (var i = 0; i < str.length; i++) {
			var c = str.charCodeAt(i);
			if (c < 0x80) {
				out.push(c);
			} else if (c < 0x800) {
				out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
			} else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
				var c2 = str.charCodeAt(++i);
				var cp = 0x10000 + (((c & 0x3FF) << 10) | (c2 & 0x3FF));
				out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F));
			} else {
				out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
			}
		}
		return new Uint8Array(out);
	}

	function decodeUtf8(bytes) {
		if (textDecoder) { return textDecoder.decode(bytes); }
		var out = "";
		var i = 0;
		var n = bytes.length;
		while (i < n) {
			var b0 = bytes[i++];
			if (b0 < 0x80) {
				out += String.fromCharCode(b0);
			} else if ((b0 & 0xE0) === 0xC0 && i < n) {
				out += String.fromCharCode(((b0 & 0x1F) << 6) | (bytes[i++] & 0x3F));
			} else if ((b0 & 0xF0) === 0xE0 && i + 1 < n) {
				out += String.fromCharCode(((b0 & 0x0F) << 12) | ((bytes[i++] & 0x3F) << 6) | (bytes[i++] & 0x3F));
			} else if ((b0 & 0xF8) === 0xF0 && i + 2 < n) {
				var cp = (((b0 & 0x07) << 18) | ((bytes[i++] & 0x3F) << 12) | ((bytes[i++] & 0x3F) << 6) | (bytes[i++] & 0x3F)) - 0x10000;
				out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
			}
		}
		return out;
	}

	function decodeBase64ToBytes(b64) {
		var bin = atob(b64);
		var arr = new Uint8Array(bin.length);
		for (var i = 0; i < bin.length; i++) {
			arr[i] = bin.charCodeAt(i) & 0xFF;
		}
		return arr;
	}

	function errorJson(msg) {
		return JSON.stringify({ ok: false, error: String(msg || "WGSL translator error") });
	}

	function invokeSafe(fn, a, b) {
		if (typeof fn !== "function") { return; }
		try {
			fn(a, b);
		} catch (e) {
			if (typeof console !== "undefined" && console.error) {
				console.error("[minecraft-web] __mcwgsl callback error:", e);
			}
		}
	}

	function flushWaiters(ok, errMsg) {
		var okList = pendingReady;
		var errList = pendingError;
		pendingReady = [];
		pendingError = [];
		var i;
		if (ok) {
			for (i = 0; i < okList.length; i++) { invokeSafe(okList[i]); }
		} else {
			for (i = 0; i < errList.length; i++) { invokeSafe(errList[i], errMsg); }
		}
	}

	function workerScriptSource() {
		return [
			"\"use strict\";",
			"var wasmMod = null;",
			"var ex = null;",
			"var enc = new TextEncoder();",
			"var dec = new TextDecoder();",
			"function initInst() {",
			"  ex = new WebAssembly.Instance(wasmMod, {}).exports;",
			"}",
			"function runTranslate(vs, fs) {",
			"  if (!ex) { initInst(); }",
			"  var va = enc.encode(vs || \"\");",
			"  var fb = enc.encode(fs || \"\");",
			"  var pa = ex.mcw_alloc(va.length);",
			"  var pb = ex.mcw_alloc(fb.length);",
			"  try {",
			"    var mem = new Uint8Array(ex.memory.buffer);",
			"    mem.set(va, pa);",
			"    mem.set(fb, pb);",
			"    var r = ex.mcw_translate(2, pa, va.length, pb, fb.length);",
			"    var view = new DataView(ex.memory.buffer);",
			"    var len = view.getUint32(r, true);",
			"    var json = dec.decode(new Uint8Array(ex.memory.buffer, r + 4, len));",
			"    ex.mcw_free_result(r);",
			"    return json;",
			"  } finally {",
			"    try { ex.mcw_free(pa, va.length); } catch (e1) {}",
			"    try { ex.mcw_free(pb, fb.length); } catch (e2) {}",
			"  }",
			"}",
			"self.onmessage = function (ev) {",
			"  var d = ev.data;",
			"  if (!d) { return; }",
			"  if (d.type === \"init\") {",
			"    try {",
			"      wasmMod = d.module;",
			"      initInst();",
			"      self.postMessage({ type: \"ready\" });",
			"    } catch (err) {",
			"      self.postMessage({ type: \"initError\", error: String(err) });",
			"    }",
			"    return;",
			"  }",
			"  if (d.type === \"translate\") {",
			"    var json;",
			"    try {",
			"      json = runTranslate(d.vs, d.fs);",
			"    } catch (err) {",
			"      ex = null;",
			"      try { initInst(); } catch (e2) {}",
			"      json = JSON.stringify({ ok: false, error: \"translator trapped: \" + String(err) });",
			"    }",
			"    self.postMessage({ type: \"result\", seq: d.seq, json: json });",
			"  }",
			"};"
		].join("\n");
	}

	function runMainThread(vs, fs) {
		if (!mainExports) {
			mainExports = new WebAssembly.Instance(compiledModule, {}).exports;
		}
		var va = encodeUtf8(vs || "");
		var fb = encodeUtf8(fs || "");
		var pa = mainExports.mcw_alloc(va.length);
		var pb = mainExports.mcw_alloc(fb.length);
		try {
			var mem = new Uint8Array(mainExports.memory.buffer);
			mem.set(va, pa);
			mem.set(fb, pb);
			var r = mainExports.mcw_translate(2, pa, va.length, pb, fb.length);
			var view = new DataView(mainExports.memory.buffer);
			var len = view.getUint32(r, true);
			var json = decodeUtf8(new Uint8Array(mainExports.memory.buffer, r + 4, len));
			mainExports.mcw_free_result(r);
			return json;
		} catch (err) {
			mainExports = null;
			try { mainExports = new WebAssembly.Instance(compiledModule, {}).exports; } catch (e2) {}
			return errorJson("translator trapped: " + String(err));
		} finally {
			if (mainExports) {
				try { mainExports.mcw_free(pa, va.length); } catch (e1) {}
				try { mainExports.mcw_free(pb, fb.length); } catch (e2) {}
			}
		}
	}

	function resolveWasmUrl() {
		var rel = g.__minecraftWgslTranslatorUrl || DEFAULT_WASM_PATH;
		try {
			if (typeof URL === "function" && typeof location !== "undefined" && location.href) {
				return new URL(rel, location.href).href;
			}
		} catch (e) {}
		return rel;
	}

	function compileWasmModule() {
		if (compiledModule) {
			return Promise.resolve(compiledModule);
		}
		if (compilePromise) {
			return compilePromise;
		}
		if (typeof WebAssembly !== "object" || typeof WebAssembly.compile !== "function") {
			return Promise.reject(new Error("WebAssembly is unavailable"));
		}

		var embedded = g.__minecraftWgslTranslatorBytes;
		if (embedded) {
			try {
				var raw = null;
				if (embedded instanceof Uint8Array) {
					raw = embedded;
				} else if (embedded instanceof ArrayBuffer) {
					raw = new Uint8Array(embedded);
				} else if (typeof embedded === "string") {
					raw = decodeBase64ToBytes(embedded);
				}
				if (raw && raw.byteLength > 0) {
					compilePromise = WebAssembly.compile(raw).then(function (mod) {
						compiledModule = mod;
						compilePromise = null;
						return mod;
					}, function (err) {
						compilePromise = null;
						throw err;
					});
					return compilePromise;
				}
			} catch (e) {
				return Promise.reject(e);
			}
		}

		if (typeof fetch !== "function") {
			return Promise.reject(new Error("fetch is unavailable to load " + DEFAULT_WASM_PATH));
		}

		var url = resolveWasmUrl();
		compilePromise = fetch(url).then(function (resp) {
			if (!resp || !resp.ok) {
				throw new Error("Failed to fetch " + url + " (HTTP " + (resp ? resp.status : "?") + ")");
			}
			if (typeof WebAssembly.compileStreaming === "function") {
				var fallbackResp = typeof resp.clone === "function" ? resp.clone() : null;
				return WebAssembly.compileStreaming(resp).catch(function (streamErr) {
					if (!fallbackResp) { throw streamErr; }
					return fallbackResp.arrayBuffer().then(function (buf) {
						return WebAssembly.compile(buf);
					});
				});
			}
			return resp.arrayBuffer().then(function (buf) {
				return WebAssembly.compile(buf);
			});
		}).then(function (mod) {
			compiledModule = mod;
			compilePromise = null;
			return mod;
		}, function (err) {
			compilePromise = null;
			throw err;
		});
		return compilePromise;
	}

	function destroyWorkersOnly() {
		for (var i = 0; i < workers.length; i++) {
			var slot = workers[i];
			if (slot && slot.w) {
				try { slot.w.onmessage = null; } catch (e1) {}
				try { slot.w.onerror = null; } catch (e2) {}
				try { slot.w.terminate(); } catch (e3) {}
			}
		}
		workers = [];
		nextWorker = 0;
		if (workerBlobUrl) {
			try { URL.revokeObjectURL(workerBlobUrl); } catch (e4) {}
			workerBlobUrl = null;
		}
	}

	function activateMainThreadFallback() {
		destroyWorkersOnly();
		useMainThread = true;
		try {
			mainExports = new WebAssembly.Instance(compiledModule, {}).exports;
			initState = 2;
			flushWaiters(true);
		} catch (err) {
			mainExports = null;
			useMainThread = false;
			initState = 0;
			flushWaiters(false, "WGSL WASM instantiation failed: " + String(err));
		}
	}

	function pickHealthyWorker() {
		var count = workers.length;
		if (!count) { return null; }
		for (var i = 0; i < count; i++) {
			var idx = (nextWorker + i) % count;
			var slot = workers[idx];
			if (slot && slot.ready && !slot.dead) {
				nextWorker = (idx + 1) % count;
				return slot;
			}
		}
		return null;
	}

	function dispatchJob(job) {
		var slot = useMainThread ? null : pickHealthyWorker();
		if (slot) {
			job.slot = slot;
			try {
				slot.w.postMessage({ type: "translate", seq: job.seq, vs: job.vs, fs: job.fs });
				return;
			} catch (e) {
				slot.dead = true;
				job.slot = null;
				var alt = pickHealthyWorker();
				if (alt) {
					job.slot = alt;
					alt.w.postMessage({ type: "translate", seq: job.seq, vs: job.vs, fs: job.fs });
					return;
				}
			}
		}
		// Main-thread fallback (keeps async callback semantics)
		setTimeout(function () {
			if (!inflight[job.seq]) { return; }
			delete inflight[job.seq];
			var json;
			if (!compiledModule) {
				json = errorJson("WGSL translator not initialized");
			} else {
				json = runMainThread(job.vs, job.fs);
			}
			invokeSafe(job.cb, job.id, json);
		}, 0);
	}

	function handleWorkerFailure(slot, errMsg) {
		if (slot.dead) { return; }
		slot.dead = true;
		slot.ready = false;
		try { slot.w.terminate(); } catch (e) {}

		// Re-dispatch any jobs that were assigned to this dead worker.
		var seqKeys = Object.keys(inflight);
		for (var i = 0; i < seqKeys.length; i++) {
			var job = inflight[seqKeys[i]];
			if (job && job.slot === slot) {
				job.slot = null;
				dispatchJob(job);
			}
		}

		// If still initializing and all workers failed, fall back to main thread.
		if (initState === 1) {
			var anyAlive = false;
			var allDone = true;
			for (var j = 0; j < workers.length; j++) {
				if (!workers[j].dead) {
					anyAlive = true;
					if (!workers[j].ready) { allDone = false; }
				}
			}
			if (!anyAlive) {
				activateMainThreadFallback();
			} else if (allDone) {
				initState = 2;
				flushWaiters(true);
			}
		}
	}

	function spawnWorkers() {
		if (typeof Worker !== "function" || typeof Blob !== "function" || typeof URL === "undefined" || !URL || typeof URL.createObjectURL !== "function") {
			activateMainThreadFallback();
			return;
		}
		destroyWorkersOnly();
		useMainThread = false;
		try {
			workerBlobUrl = URL.createObjectURL(new Blob([workerScriptSource()], { type: "text/javascript" }));
		} catch (e) {
			activateMainThreadFallback();
			return;
		}

		var count = WORKER_COUNT;
		var readyCount = 0;
		for (var i = 0; i < count; i++) {
			(function () {
				var slot = { w: null, ready: false, dead: false };
				try {
					slot.w = new Worker(workerBlobUrl);
				} catch (e) {
					slot.dead = true;
					workers.push(slot);
					return;
				}
				slot.w.onmessage = function (ev) {
					var d = ev.data;
					if (!d) { return; }
					if (d.type === "ready") {
						if (slot.dead) { return; }
						slot.ready = true;
						readyCount++;
						if (initState === 1) {
							var allSettled = true;
							for (var k = 0; k < workers.length; k++) {
								if (!workers[k].dead && !workers[k].ready) { allSettled = false; break; }
							}
							if (allSettled && readyCount > 0) {
								initState = 2;
								flushWaiters(true);
							}
						}
						return;
					}
					if (d.type === "initError") {
						handleWorkerFailure(slot, d.error);
						return;
					}
					if (d.type === "result") {
						var job = inflight[d.seq];
						if (!job) { return; }
						delete inflight[d.seq];
						invokeSafe(job.cb, job.id, d.json);
					}
				};
				slot.w.onerror = function (ev) {
					handleWorkerFailure(slot, ev && ev.message ? ev.message : "worker error");
				};
				workers.push(slot);
				try {
					slot.w.postMessage({ type: "init", module: compiledModule });
				} catch (e) {
					handleWorkerFailure(slot, String(e));
				}
			})();
		}

		var alive = 0;
		for (var m = 0; m < workers.length; m++) {
			if (!workers[m].dead) { alive++; }
		}
		if (alive === 0) {
			activateMainThreadFallback();
		}
	}

	function isReady() {
		if (initState !== 2 || !compiledModule) { return false; }
		if (useMainThread) { return !!mainExports; }
		for (var i = 0; i < workers.length; i++) {
			if (workers[i] && workers[i].ready && !workers[i].dead) { return true; }
		}
		return false;
	}

	function ensureReady(onReady, onError) {
		if (isReady()) {
			invokeSafe(onReady);
			return;
		}
		if (typeof onReady === "function") { pendingReady.push(onReady); }
		if (typeof onError === "function") { pendingError.push(onError); }
		if (initState === 1) { return; }
		initState = 1;

		compileWasmModule().then(function () {
			if (initState !== 1) { return; }
			spawnWorkers();
		}, function (err) {
			if (initState !== 1) { return; }
			initState = 0;
			flushWaiters(false, String(err && err.message ? err.message : err));
		});
	}

	function translateProgram(id, vsGlsl, fsGlsl, callback) {
		var seq = nextSeq++;
		var job = {
			seq: seq,
			id: id,
			vs: typeof vsGlsl === "string" ? vsGlsl : String(vsGlsl || ""),
			fs: typeof fsGlsl === "string" ? fsGlsl : String(fsGlsl || ""),
			cb: callback,
			slot: null
		};
		inflight[seq] = job;
		if (isReady()) {
			dispatchJob(job);
			return;
		}
		ensureReady(function () {
			if (!inflight[seq]) { return; }
			dispatchJob(job);
		}, function (errMsg) {
			if (!inflight[seq]) { return; }
			delete inflight[seq];
			invokeSafe(callback, id, errorJson(errMsg));
		});
	}

	function releaseWorkers() {
		var seqKeys = Object.keys(inflight);
		for (var i = 0; i < seqKeys.length; i++) {
			var job = inflight[seqKeys[i]];
			delete inflight[seqKeys[i]];
			if (job) {
				invokeSafe(job.cb, job.id, errorJson("WGSL translator workers released"));
			}
		}
		destroyWorkersOnly();
		mainExports = null;
		useMainThread = false;
		if (initState === 1) {
			initState = 0;
			flushWaiters(false, "WGSL translator workers released");
		} else {
			initState = 0;
		}
	}

	g.__mcwgsl = {
		ready: isReady,
		ensureReady: ensureReady,
		translateProgram: translateProgram,
		releaseWorkers: releaseWorkers
	};
})();
