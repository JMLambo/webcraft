// minecraft-web by chiikabu (https://github.com/chiikabu)

(function () {
	"use strict";
	if (typeof WebGL2RenderingContext === "undefined") return;
	var P = WebGL2RenderingContext.prototype, bind = P.bindBufferRange, data = P.bufferData;
	if (!bind || bind.__std140) return;
	var sizes = new WeakMap();
	var fixed = function (target, index, buffer, offset, size) {
		if (this.__engineStd140) {
			this.bindBufferRange = bind;
			return bind.call(this, target, index, buffer, offset, size);
		}
		if (target === 0x8A11 && buffer && (size & 15)) {
			var padded = (size + 15) & ~15;
			var total = sizes.get(buffer);
			if (total !== undefined) {
				return bind.call(this, target, index, buffer, offset, offset + padded <= total ? padded : size);
			}
			var r = bind.call(this, target, index, buffer, offset, size);
			total = this.getBufferParameter(0x8A11, 0x8764) || 0;
			sizes.set(buffer, total);
			if (offset + padded <= total) {
				bind.call(this, target, index, buffer, offset, padded);
			}
			return r;
		}
		return bind.call(this, target, index, buffer, offset, size);
	};
	fixed.__std140 = true;
	fixed.__rawBindBufferRange = bind;
	P.__rawBindBufferRange = bind;
	P.bindBufferRange = fixed;
	function allocBytes(src, srcOffset, length) {
		if (typeof src === "number") return src;
		if (src instanceof ArrayBuffer) return src.byteLength;
		if (ArrayBuffer.isView(src)) {
			var unit = src.BYTES_PER_ELEMENT || 1;
			return length ? length * unit : src.byteLength - (srcOffset || 0) * unit;
		}
		return -1;
	}
	if (data) {
		P.__rawBufferData = data;
		P.bufferData = function (target, src, usage, srcOffset, length) {
			if (this.__engineStd140) {
				this.bufferData = data;
				return arguments.length === 3 ? data.call(this, target, src, usage) : data.apply(this, arguments);
			}
			if (target !== 0x8892 && target !== 0x8893) {
				var bytes = allocBytes(src, srcOffset, length);
				var finalBytes = bytes;
				var padded = 0;
				if (bytes > 0 && (bytes & 15)) {
					padded = (bytes + 15) & ~15;
					finalBytes = padded;
				}
				if (target === 0x8A11) {
					var buffer = this.getParameter(0x8A28);
					if (buffer) {
						if (finalBytes >= 0) {
							sizes.set(buffer, finalBytes);
						} else {
							sizes.delete(buffer);
						}
					}
				}
				if (padded) {
					if (typeof src === "number") return data.call(this, target, padded, usage);
					data.call(this, target, padded, usage);
					if (ArrayBuffer.isView(src) && arguments.length > 3) {
						this.bufferSubData(target, 0, src, srcOffset || 0, length || 0);
					} else {
						this.bufferSubData(target, 0, src);
					}
					return;
				}
			}
			return arguments.length === 3 ? data.call(this, target, src, usage) : data.apply(this, arguments);
		};
	}
})();

(function () {
	"use strict";

	var T = window.MinecraftWeb = window.MinecraftWeb || {};
	T.credit = { author: "chiikabu", github: "https://github.com/chiikabu" };
	console.info("minecraft-web by " + T.credit.author + " - " + T.credit.github);
	T.config = Object.assign({
		name: "Minecraft"
	}, T.config || {});

	var params = new URLSearchParams(location.search);
	T.base = new URL(".", location.href).href;

	var CLEAN_HOST = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*";
	var CLEAN_PORT = "(?::\\d{1,5})?";
	var CLEAN_PLAIN = new RegExp("^" + CLEAN_HOST + CLEAN_PORT + "$");
	var CLEAN_WS = new RegExp("^wss?://" + CLEAN_HOST + CLEAN_PORT + "(?:/[A-Za-z0-9._~%/-]*)?$");

	T.cleanServer = function (value) {
		if (typeof value !== "string") { return null; }
		value = value.trim();
		if (!value || value.length > 200) { return null; }
		return CLEAN_PLAIN.test(value) || CLEAN_WS.test(value) ? value : null;
	};

	T.serverLink = function (server) {
		return T.base + "play/" + encodeURIComponent(server);
	};

	T.linkServer = T.cleanServer(params.get("server"));
	T.linkWorld = (params.get("world") || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || null;
	if (T.linkServer) {
		window.__minecraftWebServer = T.linkServer;
	}
	T.currentServer = T.linkServer;

	function parseExperimentTags() {
		var tags = [];
		var seen = Object.create(null);
		function addList(raw) {
			if (!raw) { return; }
			var parts = String(raw).split(",");
			for (var i = 0; i < parts.length; i++) {
				var t = parts[i].trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
				if (t && t !== "none" && t !== "0" && t !== "false" && !seen[t]) {
					seen[t] = true;
					tags.push(t);
				}
			}
		}
		try {
			var metaEl = document.querySelector('meta[name="webcraft-experiments"]');
			if (metaEl && metaEl.content) { addList(metaEl.content); }
		} catch (e) {}
		try {
			if (typeof params.getAll === "function") {
				var qAll = params.getAll("experiment");
				for (var qi = 0; qi < qAll.length; qi++) { addList(qAll[qi]); }
				var qAll2 = params.getAll("experiments");
				for (var qj = 0; qj < qAll2.length; qj++) { addList(qAll2[qj]); }
			} else {
				addList(params.get("experiment"));
				addList(params.get("experiments"));
			}
		} catch (e) {}
		return tags;
	}
	var activeExperiments = parseExperimentTags();
	T.experiments = activeExperiments;
	T.hasExperiment = function (tag) {
		return activeExperiments.indexOf(String(tag || "").trim().toLowerCase()) >= 0;
	};
	window.__webcraftExperiments = activeExperiments.slice();
	if (activeExperiments.length) {
		console.info("[webcraft-experiment] active: " + activeExperiments.join(", "));
	}

	function el(tag, attrs, children) {
		var node = document.createElement(tag);
		Object.keys(attrs || {}).forEach(function (k) {
			if (k === "text") { node.textContent = attrs[k]; }
			else if (k.slice(0, 2) === "on") { node.addEventListener(k.slice(2), attrs[k]); }
			else { node.setAttribute(k, attrs[k]); }
		});
		(children || []).forEach(function (c) { if (c) { node.appendChild(c); } });
		return node;
	}
	T.el = el;

	function ready(fn) {
		if (document.body) { fn(); } else { document.addEventListener("DOMContentLoaded", fn); }
	}
	T.ready = ready;

	var booting = true;
	var shownPct = 0;

	T.bootStage = function (text, pct) {
		var stageEl = document.getElementById("stage");
		var fillEl = document.getElementById("fill");
		var bootEl = document.getElementById("boot");
		if (stageEl && text != null) { stageEl.textContent = text; }
		if (pct != null) {
			shownPct = Math.max(shownPct, Math.min(100, pct));
			if (fillEl) { fillEl.style.width = shownPct + "%"; }
			if (bootEl) { bootEl.setAttribute("aria-valuenow", String(Math.round(shownPct))); }
		}
	};

	T.guiUnit = function (cssWidth, cssHeight) {
		var canvas = document.getElementById("game_frame");
		var dpr = (window.__minecraftWebPixelRatio && canvas && window.__minecraftWebPixelRatio(canvas)) || window.devicePixelRatio || 1;
		var fw = cssWidth * dpr, fh = cssHeight * dpr, s = 1;
		while (fw / (s + 1) >= 320 && fh / (s + 1) >= 240) { s++; }
		return s / dpr;
	};

	function layoutBoot() {
		var bootEl = document.getElementById("boot");
		if (!bootEl) { return; }
		var w = bootEl.clientWidth || window.innerWidth, h = bootEl.clientHeight || window.innerHeight;
		var gu = T.guiUnit(w, h);
		var lh = Math.floor(Math.min(w / gu * 0.75, h / gu) * 0.25) * gu;
		bootEl.style.setProperty("--lh", lh + "px");
		bootEl.style.setProperty("--gu", gu + "px");
	}
	window.addEventListener("resize", layoutBoot);

	ready(function () {
		layoutBoot();
		if (T.linkServer) {
			var j = document.getElementById("joining");
			if (j) { j.textContent = "Joining " + T.linkServer; j.hidden = false; }
		}
		if (activeExperiments.length && !document.getElementById("wc-exp-badge")) {
			var expBadge = el("div", {
				id: "wc-exp-badge",
				role: "status",
				title: "Experimental build/runtime flags active: " + activeExperiments.join(", ")
			}, [
				el("span", { class: "wc-exp-tag", text: "EXP" }),
				el("span", { class: "wc-exp-list", text: activeExperiments.join(", ") }),
				el("button", {
					type: "button",
					class: "wc-exp-close",
					"aria-label": "Dismiss experiment badge",
					text: "x",
					onclick: function () { expBadge.hidden = true; }
				})
			]);
			document.body.appendChild(expBadge);
		}
	});

	var nativeFetch = window.fetch;
	var progress = { read: 0, expect: 0 };
	var lastProgressPaint = 0;
	function encodedRatio(encoding) {
		if (encoding === "br" || encoding === "zstd") { return 4; }
		if (encoding === "gzip" || encoding === "deflate") { return 3.3; }
		return 1;
	}
	function updateDownload(force) {
		if (!booting || progress.expect <= 0) { return; }
		var now = performance.now();
		if (!force && now - lastProgressPaint < 80) { return; }
		lastProgressPaint = now;
		var mb = progress.read / 1048576;
		T.bootStage("Downloading " + mb.toFixed(mb < 10 ? 1 : 0) + " MB", 2 + 93 * Math.min(1, progress.read / progress.expect));
	}
	window.fetch = function (input) {
		var pending = nativeFetch.apply(this, arguments);
		if (!booting || typeof TransformStream === "undefined") { return pending; }
		var reqUrl = typeof input === "string" ? input : (input && typeof input.url === "string" ? input.url : "");
		// Leave .wasm fetches unwrapped so Chrome/V8 HTTP WebAssembly code caching works on compileStreaming.
		if (/\.wasm(?:[?#]|$)/i.test(reqUrl)) { return pending; }
		return pending.then(function (response) {
			try {
				if (!response.ok || !response.body) { return response; }
				var contentType = response.headers.get("content-type") || "";
				var resUrl = response.url || reqUrl;
				if (/application\/wasm/i.test(contentType) || /\.wasm(?:[?#]|$)/i.test(resUrl)) { return response; }
				var length = +response.headers.get("content-length") || 0;
				var expect = Math.round(length * encodedRatio(response.headers.get("content-encoding")));
				var seen = 0;
				progress.expect += expect;
				var counter = new TransformStream({
					transform: function (chunk, controller) {
						seen += chunk.byteLength;
						progress.read += chunk.byteLength;
						if (seen > expect) { progress.expect += chunk.byteLength; expect = seen; }
						updateDownload(false);
						controller.enqueue(chunk);
					},
					flush: function () {
						updateDownload(true);
					}
				});
				return new Response(response.body.pipeThrough(counter), {
					status: response.status, statusText: response.statusText, headers: response.headers
				});
			} catch (e) {
				return response;
			}
		});
	};

	var splashTimer = 0;
	T.engineStarting = function () {
		T.mark("main");
		T.bootStage("Starting", 100);
		window.fetch = nativeFetch;
		splashTimer = setTimeout(hideSplash, 20000);
	};

	function hideSplash() {
		clearTimeout(splashTimer);
		booting = false;
		window.removeEventListener("resize", layoutBoot);
		var bootEl = document.getElementById("boot");
		if (!bootEl || bootEl.classList.contains("gone")) { return; }
		bootEl.classList.add("gone");
		setTimeout(function () { bootEl.style.display = "none"; }, 400);
		T.emit("ready");
	}

	T.bootFailed = function (error) {
		booting = false;
		window.fetch = nativeFetch;
		var message = error && error.message ? error.message : String(error);
		if (/out of memory/i.test(message) && /Firefox\//.test(navigator.userAgent)) {
			T.bootStage("Firefox runs out of memory loading the game. Use Chrome, Edge, Brave, Opera or Safari.", null);
		} else {
			T.bootStage("Couldn't start: " + message, null);
		}
		var bootEl = document.getElementById("boot");
		if (bootEl) { bootEl.classList.add("failed"); }
	};

	var recoveryNotice = null;
	T.bootRecovery = function (profile, message) {
		var text = message || ("Mod profile '" + profile + "' failed to boot \u2014 falling back to Vanilla 26.3...");
		recoveryNotice = text;
		clearTimeout(splashTimer);
		booting = true;
		window.addEventListener("resize", layoutBoot);
		if (shownPct >= 100) {
			shownPct = 5;
			var fillEl = document.getElementById("fill");
			if (fillEl) { fillEl.style.width = "5%"; }
		}
		ready(function () {
			layoutBoot();
			var bootEl = document.getElementById("boot");
			if (bootEl) {
				bootEl.classList.remove("gone");
				bootEl.classList.remove("failed");
				bootEl.style.display = "";
				var noticeEl = document.getElementById("boot-notice") || bootEl.appendChild(el("div", { id: "boot-notice", role: "status" }));
				noticeEl.textContent = text;
				noticeEl.hidden = false;
			}
			T.bootStage(text, null);
		});
	};

	var listeners = Object.create(null);
	T.on = function (name, fn) {
		if (typeof fn !== "function") { return; }
		var list = listeners[name];
		if (!list) { listeners[name] = [fn]; }
		else if (list.indexOf(fn) < 0) { list.push(fn); }
	};
	T.off = function (name, fn) {
		var list = listeners[name];
		if (!list) { return; }
		var idx = list.indexOf(fn);
		if (idx >= 0) { list.splice(idx, 1); }
	};
	T.emit = function (name, data) {
		var list = listeners[name];
		if (!list || !list.length) { return; }
		if (list.length === 1) {
			try { list[0](data); } catch (e) { console.error(e); }
			return;
		}
		var snap = list.slice();
		for (var i = 0; i < snap.length; i++) {
			try { snap[i](data); } catch (e) { console.error(e); }
		}
	};

	var LOADING_SCREENS = /screen=(GenericMessageScreen|ConnectScreen|LevelLoadingScreen|ReceivingLevelScreen|ProgressScreen)|overlay=LoadingOverlay/;
	var TITLE_RE = / screen=TitleScreen overlay=- /;
	var IN_WORLD_RE = / level=true player=true/;
	var SCREEN_RE = / screen=(\S+)/;
	var loading = true;
	T.quickPlaySupported = false;

	var marks = [];
	T.mark = function (name) {
		marks.push(name + " " + (performance.now() / 1000).toFixed(1) + "s");
		if (name === "title") {
			console.info("[minecraft-web] boot: " + marks.join(", "));
			T.emit("title");
		}
	};
	T.marks = marks;

	function onLogLine(text) {
		if (text.indexOf("[26.3-web] frame ") >= 0 && text.indexOf(" screen=") >= 0) {
			if (!T.titleSeen && TITLE_RE.test(text)) { T.titleSeen = true; T.mark("title"); }
			loading = LOADING_SCREENS.test(text);
			T.inWorld = IN_WORLD_RE.test(text);
			var screen = SCREEN_RE.exec(text);
			T.screen = screen ? screen[1] : "-";
			T.menuOpen = T.screen !== "-";
			T.emit("status", text);
		}
		if (text.indexOf("MILESTONE 4: first client frame") >= 0) {
			T.mark("firstFrame");
			hideSplash();
		} else if (text.indexOf("[26.3-web] quick play: joining") >= 0) {
			T.quickPlaySupported = true;
		} else if (text.indexOf("Resource reload finished") >= 0) {
			T.mark("resourcesLoaded");
			T.emit("reloaded");
		}
	}
	var authGuard = window.__webcraftAuthGuard;
	if (authGuard && typeof authGuard.onScrubbedConsoleLine === "function") {
		authGuard.onScrubbedConsoleLine(function (line) {
			try {
				if (typeof line === "string" && line.length < 400) { onLogLine(line); }
			} catch (e) {}
		});
	} else {
		["log", "info"].forEach(function (level) {
			try {
				var original = console[level];
				console[level] = function () {
					try {
						var first = arguments[0];
						if (typeof first === "string" && first.length < 400) { onLogLine(first); }
					} catch (e) {}
					return original.apply(this, arguments);
				};
			} catch (e) {}
		});
	}

	var nativeRaf = window.requestAnimationFrame.bind(window);
	var nativeCancel = window.cancelAnimationFrame.bind(window);
	var boostDeadline = performance.now() + 240000;
	window.requestAnimationFrame = function (callback) {
		// Restore native rAF immediately once initial boot reaches TitleScreen (avoids 4 min per-frame
		// performance.now() overhead and prevents 20ms timer racing vsync on 30fps Chromebooks).
		if ((T.titleSeen && !loading) || performance.now() > boostDeadline) {
			window.requestAnimationFrame = nativeRaf;
			return nativeRaf(callback);
		}
		if (!loading || document.hidden) {
			return nativeRaf(callback);
		}
		var fired = false, timer = 0;
		var id = nativeRaf(function (t) {
			if (fired) { return; }
			fired = true;
			clearTimeout(timer);
			callback(t);
		});
		timer = setTimeout(function () {
			if (fired) { return; }
			fired = true;
			nativeCancel(id);
			callback(performance.now());
		}, 20);
		return id;
	};

	var NativeWebSocket = window.WebSocket;
	if (NativeWebSocket) {
		var Wrapped = function (url, protocols) {
			var socket = protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
			try {
				var urlStr = String(url);
				var isRelay = /\/socket\/?(?:\?|$)/i.test(urlStr);
				var clean = !isRelay && T.cleanServer(urlStr);
				if (clean) {
					T.currentServer = clean;
					T.emit("server", clean);
				}
			} catch (e) {}
			return socket;
		};
		Wrapped.prototype = NativeWebSocket.prototype;
		["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (k) { Wrapped[k] = NativeWebSocket[k]; });
		window.WebSocket = Wrapped;
	}

	T.toast = function (title, body, actions, ms) {
		ready(function () {
			var stack = document.getElementById("tc-toasts") || document.body.appendChild(el("div", { id: "tc-toasts", "aria-live": "polite" }));
			var row = el("div", { class: "tc-toast-actions" });
			var toast = el("div", { class: "tc-toast", role: "status" }, [
				el("div", { class: "tc-toast-title", text: title }),
				body ? el("div", { class: "tc-toast-body", text: body }) : null,
				row
			]);
			(actions || []).forEach(function (a) {
				row.appendChild(el("button", { class: "tc-btn tc-small", text: a.label, onclick: function () { a.run(); close(); } }));
			});
			var closed = false;
			var autoTimer = 0;
			function close() {
				if (closed) { return; }
				closed = true;
				clearTimeout(autoTimer);
				toast.classList.add("out");
				setTimeout(function () { toast.remove(); }, 300);
			}
			stack.appendChild(toast);
			autoTimer = setTimeout(close, ms || 6000);
		});
	};

	T.on("title", function () {
		if (T.linkServer && !T.quickPlaySupported) {
			T.toast("Server link", T.linkServer + " — Multiplayer → Direct Connection", null, 15000);
		}
		if (recoveryNotice) {
			T.toast("Mod profile fallback", recoveryNotice, null, 9000);
			recoveryNotice = null;
		}
	});

	var dropOverlay = null;
	var dragDepth = 0;

	function isFileDrag(e) {
		var dt = e && e.dataTransfer;
		if (!dt) { return false; }
		var types = dt.types;
		if (!types) { return true; }
		if (typeof types.indexOf === "function") { return types.indexOf("Files") >= 0; }
		for (var i = 0; i < types.length; i++) {
			if (types[i] === "Files") { return true; }
		}
		return false;
	}

	function ensureDropOverlay() {
		if (dropOverlay && document.body && document.body.contains(dropOverlay)) { return dropOverlay; }
		if (!document.body) { return null; }
		dropOverlay = document.getElementById("eagler-drop-overlay") || document.body.appendChild(
			el("div", { id: "eagler-drop-overlay", "aria-hidden": "true" }, [
				el("div", { class: "eagler-drop-card" }, [
					el("div", { class: "eagler-drop-title", text: "Drop Mod (.jar / .js), Shader Pack, or Resource Pack" }),
					el("div", { class: "eagler-drop-sub", text: "Release anywhere on the game window to install" })
				])
			])
		);
		return dropOverlay;
	}

	function showDropOverlay() {
		var node = ensureDropOverlay();
		if (node) { node.classList.add("visible"); }
	}

	function hideDropOverlay() {
		dragDepth = 0;
		if (dropOverlay) { dropOverlay.classList.remove("visible"); }
	}

	ready(function () {
		ensureDropOverlay();
		document.addEventListener("dragenter", function (e) {
			if (!isFileDrag(e)) { return; }
			dragDepth++;
			showDropOverlay();
		});
		document.addEventListener("dragover", function (e) {
			if (!isFileDrag(e)) { return; }
			e.preventDefault();
			if (e.dataTransfer) {
				try { e.dataTransfer.dropEffect = "copy"; } catch (err) {}
			}
			if (dragDepth <= 0) { dragDepth = 1; }
			showDropOverlay();
		});
		document.addEventListener("dragleave", function (e) {
			if (dragDepth > 0) { dragDepth--; }
			var leftWindow = !e.relatedTarget && (
				e.clientX <= 0 || e.clientY <= 0
				|| e.clientX >= window.innerWidth || e.clientY >= window.innerHeight
			);
			if (dragDepth <= 0 || leftWindow) {
				hideDropOverlay();
			}
		});
		document.addEventListener("drop", function (e) {
			if (isFileDrag(e)) { e.preventDefault(); }
			hideDropOverlay();
			var modDrop = window.MinecraftWebMods && typeof window.MinecraftWebMods.handleDrop === "function"
				? window.MinecraftWebMods.handleDrop : null;
			if (modDrop && isFileDrag(e)) {
				try { modDrop(e); } catch (err) { console.error("[minecraft-web] mod drop hook failed", err); }
			}
		});
		window.addEventListener("dragend", hideDropOverlay);
		window.addEventListener("blur", hideDropOverlay);
		document.addEventListener("visibilitychange", function () {
			if (document.hidden) { hideDropOverlay(); }
		});
		window.addEventListener("keydown", function (e) {
			if (e && e.key === "Escape" && dragDepth > 0) { hideDropOverlay(); }
		});
	});
})();
