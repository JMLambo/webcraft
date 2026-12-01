// minecraft-web by chiikabu (https://github.com/chiikabu)
// Auto-updater: checks webcraft-version.json on opening, shows changelog modal,
// supports Ignore persistence, and exposes state for the TitleScreen corner button.
(function (root) {
	"use strict";
	if (!root || root.WebcraftUpdater) { return; }

	var LS_IGNORED = "webcraft.updater.ignoredVersion";
	var DEFAULT_FEED = "https://raw.githubusercontent.com/chiikabu/webcraft/main/webcraft-version.json";
	var DEFAULT_DOWNLOAD = "https://github.com/chiikabu/webcraft/releases/latest";
	var DEFAULT_OFFLINE_HTML = "https://github.com/chiikabu/webcraft/releases/latest/download/webcraft-26.3.html";
	var FETCH_TIMEOUT_MS = 6000;
	var SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

	function readMeta(name, fallback) {
		try {
			if (typeof document !== "undefined" && document.querySelector) {
				var el = document.querySelector('meta[name="' + name + '"]');
				if (el && el.content) { return String(el.content).trim(); }
			}
		} catch (e) {}
		return fallback || "";
	}

	function getQueryParam(key) {
		try {
			if (typeof location !== "undefined" && location.search && typeof URLSearchParams === "function") {
				return new URLSearchParams(location.search).get(key);
			}
		} catch (e) {}
		return null;
	}

	function parseVersion(ver) {
		if (typeof ver !== "string") { return null; }
		var m = SEMVER_RE.exec(ver.trim());
		if (!m) { return null; }
		return {
			major: parseInt(m[1], 10),
			minor: parseInt(m[2], 10),
			patch: parseInt(m[3], 10),
			pre: m[4] ? m[4].split(".") : null
		};
	}

	function compareVersions(aStr, bStr) {
		var a = parseVersion(aStr);
		var b = parseVersion(bStr);
		if (!a || !b) { return NaN; }
		if (a.major !== b.major) { return a.major > b.major ? 1 : -1; }
		if (a.minor !== b.minor) { return a.minor > b.minor ? 1 : -1; }
		if (a.patch !== b.patch) { return a.patch > b.patch ? 1 : -1; }
		if (!a.pre && !b.pre) { return 0; }
		if (!a.pre) { return 1; }
		if (!b.pre) { return -1; }
		var len = Math.max(a.pre.length, b.pre.length);
		for (var i = 0; i < len; i++) {
			if (i >= a.pre.length) { return -1; }
			if (i >= b.pre.length) { return 1; }
			var ap = a.pre[i], bp = b.pre[i];
			if (ap === bp) { continue; }
			var an = /^\d+$/.test(ap), bn = /^\d+$/.test(bp);
			if (an && bn) {
				var ai = parseInt(ap, 10), bi = parseInt(bp, 10);
				if (ai !== bi) { return ai > bi ? 1 : -1; }
			} else if (an !== bn) {
				return an ? -1 : 1;
			} else {
				return ap > bp ? 1 : -1;
			}
		}
		return 0;
	}

	function getIgnoredVersion() {
		try {
			return (typeof localStorage !== "undefined" && localStorage.getItem(LS_IGNORED)) || "";
		} catch (e) { return ""; }
	}

	function setIgnoredVersion(v) {
		try {
			if (typeof localStorage !== "undefined") {
				if (v) { localStorage.setItem(LS_IGNORED, String(v)); }
				else { localStorage.removeItem(LS_IGNORED); }
			}
		} catch (e) {}
	}

	function collectChangelog(manifest, currentVer) {
		var out = [];
		var latest = manifest && typeof manifest.version === "string" ? manifest.version.trim() : "";
		if (manifest && Array.isArray(manifest.releases)) {
			for (var i = 0; i < manifest.releases.length; i++) {
				var rel = manifest.releases[i];
				if (!rel || typeof rel.version !== "string") { continue; }
				var rv = rel.version.trim();
				var cmpCur = compareVersions(rv, currentVer);
				var cmpMax = latest ? compareVersions(rv, latest) : 0;
				if (cmpCur > 0 && !(cmpMax > 0)) {
					var items = [];
					if (Array.isArray(rel.changes)) {
						for (var j = 0; j < rel.changes.length; j++) {
							var line = String(rel.changes[j] == null ? "" : rel.changes[j]).trim();
							if (line) { items.push(line); }
						}
					}
					out.push({
						version: rv,
						date: typeof rel.date === "string" ? rel.date.trim() : "",
						changes: items
					});
				}
			}
			out.sort(function (x, y) {
				var c = compareVersions(y.version, x.version);
				return isNaN(c) ? 0 : c;
			});
		}
		if (out.length === 0 && latest) {
			var fallbackChanges = [];
			if (manifest && Array.isArray(manifest.changes)) {
				for (var k = 0; k < manifest.changes.length; k++) {
					var fl = String(manifest.changes[k] == null ? "" : manifest.changes[k]).trim();
					if (fl) { fallbackChanges.push(fl); }
				}
			}
			out.push({
				version: latest,
				date: manifest && typeof manifest.releaseDate === "string" ? manifest.releaseDate.trim() : "",
				changes: fallbackChanges.length ? fallbackChanges : ["Includes bug fixes and performance updates."]
			});
		}
		return out;
	}

	function isOfflineBuild() {
		try {
			if (root.__minecraftOfflineMode) { return true; }
			if (typeof location !== "undefined" && location.protocol === "file:") { return true; }
			if (typeof document !== "undefined" && document.getElementById && (document.getElementById("p-wasm") || document.getElementById("p-xz"))) {
				return true;
			}
		} catch (e) {}
		return false;
	}

	function fetchJsonWithTimeout(url, timeoutMs) {
		if (typeof fetch !== "function") { return Promise.reject(new Error("fetch unavailable")); }
		var ctrl = typeof AbortController === "function" ? new AbortController() : null;
		var timer = null;
		if (ctrl && timeoutMs > 0) {
			timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, timeoutMs);
		}
		var opts = { cache: "no-store", mode: "cors" };
		if (ctrl) { opts.signal = ctrl.signal; }
		return fetch(url, opts).then(function (resp) {
			if (timer) { clearTimeout(timer); }
			if (!resp || !resp.ok) { throw new Error("HTTP " + (resp ? resp.status : 0)); }
			return resp.json();
		}, function (err) {
			if (timer) { clearTimeout(timer); }
			throw err;
		});
	}

	var currentVersion = root.__webcraftVersion || readMeta("webcraft-version", "26.3.1");
	var configuredFeed = root.__webcraftUpdateFeed || readMeta("webcraft-update-feed", DEFAULT_FEED);
	var configuredDownload = root.__webcraftDownloadUrl || readMeta("webcraft-download-url", DEFAULT_DOWNLOAD);
	var configuredOfflineHtml = root.__webcraftOfflineHtmlUrl || readMeta("webcraft-offline-url", DEFAULT_OFFLINE_HTML);

	var state = {
		checked: false,
		checking: false,
		available: false,
		currentVersion: currentVersion,
		latestVersion: "",
		releaseDate: "",
		releases: [],
		downloadUrl: configuredDownload,
		offlineHtmlUrl: configuredOfflineHtml,
		ignored: false,
		error: ""
	};

	root.__webcraftVersion = currentVersion;
	root.__webcraftUpdateAvailable = false;
	root.__webcraftUpdateVersion = "";

	var modalBackdrop = null;
	var statusNoteEl = null;
	var keyListenerInstalled = false;

	function syncGlobals() {
		root.__webcraftUpdateAvailable = !!state.available;
		root.__webcraftUpdateVersion = state.available ? state.latestVersion : "";
	}

	function buildMockManifest(testParam) {
		var cur = parseVersion(currentVersion) || { major: 26, minor: 3, patch: 1 };
		var mockVer = (testParam && parseVersion(testParam))
			? testParam.trim()
			: (cur.major + "." + cur.minor + "." + (cur.patch + 1));
		return {
			schemaVersion: 1,
			version: mockVer,
			minecraftVersion: cur.major + "." + cur.minor,
			releaseDate: new Date().toISOString().slice(0, 10),
			downloadUrl: configuredDownload,
			offlineHtmlUrl: configuredOfflineHtml,
			releases: [
				{
					version: mockVer,
					date: new Date().toISOString().slice(0, 10),
					changes: [
						"Test update preview triggered via ?testupdate",
						"Verified changelog scrolling, Ignore persistence, and main menu corner button",
						"Confirm Update button reloads hosted builds or downloads updated offline HTML"
					]
				}
			]
		};
	}

	function applyManifest(manifest, forceShow) {
		if (!manifest || typeof manifest !== "object" || typeof manifest.version !== "string") {
			return false;
		}
		var remoteVer = manifest.version.trim();
		var cmp = compareVersions(remoteVer, currentVersion);
		if (!(cmp > 0)) {
			state.available = false;
			state.latestVersion = remoteVer;
			state.releases = [];
			syncGlobals();
			return false;
		}
		state.available = true;
		state.latestVersion = remoteVer;
		state.releaseDate = typeof manifest.releaseDate === "string" ? manifest.releaseDate.trim() : "";
		state.releases = collectChangelog(manifest, currentVersion);
		if (typeof manifest.downloadUrl === "string" && manifest.downloadUrl.trim()) {
			state.downloadUrl = manifest.downloadUrl.trim();
		}
		if (typeof manifest.offlineHtmlUrl === "string" && manifest.offlineHtmlUrl.trim()) {
			state.offlineHtmlUrl = manifest.offlineHtmlUrl.trim();
		}
		var ignoredVer = getIgnoredVersion();
		state.ignored = (ignoredVer === remoteVer);
		syncGlobals();
		if (forceShow || !state.ignored) {
			openPrompt();
		}
		return true;
	}

	function resolveCandidateUrls() {
		var custom = getQueryParam("updateurl");
		if (custom) { return [custom]; }
		var urls = [];
		var hosted = false;
		try {
			hosted = typeof location !== "undefined" && (location.protocol === "http:" || location.protocol === "https:");
		} catch (e) {}
		if (hosted && !isOfflineBuild()) {
			try {
				var localUrl = new URL("webcraft-version.json", location.href);
				localUrl.searchParams.set("t", String(Date.now()));
				urls.push(localUrl.href);
			} catch (e) {}
		}
		if (configuredFeed) {
			var sep = configuredFeed.indexOf("?") >= 0 ? "&" : "?";
			urls.push(configuredFeed + sep + "t=" + Date.now());
		}
		return urls;
	}

	function checkNow(forceShow) {
		if (state.checking) { return Promise.resolve(state.available); }
		if (state.checked && !forceShow) { return Promise.resolve(state.available); }
		var testParam = getQueryParam("testupdate");
		if (testParam !== null && testParam !== "0" && testParam !== "false") {
			state.checked = true;
			state.error = "";
			return Promise.resolve(applyManifest(buildMockManifest(testParam === "1" ? "" : testParam), !!forceShow));
		}
		if (getQueryParam("noupdate") === "1") {
			state.checked = true;
			return Promise.resolve(false);
		}
		var urls = resolveCandidateUrls();
		if (!urls.length) {
			state.checked = true;
			return Promise.resolve(false);
		}
		state.checking = true;
		state.error = "";

		function tryIndex(idx) {
			if (idx >= urls.length) {
				state.checking = false;
				state.checked = true;
				return false;
			}
			return fetchJsonWithTimeout(urls[idx], FETCH_TIMEOUT_MS).then(function (data) {
				if (data && typeof data.version === "string" && parseVersion(data.version)) {
					state.checking = false;
					state.checked = true;
					return applyManifest(data, !!forceShow);
				}
				return tryIndex(idx + 1);
			}, function (err) {
				state.error = err && err.message ? String(err.message) : "Network error";
				return tryIndex(idx + 1);
			});
		}

		return tryIndex(0);
	}

	function closePrompt() {
		if (modalBackdrop && modalBackdrop.parentNode) {
			modalBackdrop.parentNode.removeChild(modalBackdrop);
		}
		modalBackdrop = null;
		statusNoteEl = null;
	}

	function ignoreUpdate() {
		if (state.latestVersion) {
			setIgnoredVersion(state.latestVersion);
			state.ignored = true;
		}
		closePrompt();
	}

	function clearCacheStore(dbName) {
		return new Promise(function (resolve) {
			try {
				if (typeof indexedDB === "undefined" || !indexedDB || !indexedDB.deleteDatabase) {
					resolve();
					return;
				}
				var req = indexedDB.deleteDatabase(dbName);
				var done = false;
				var finish = function () { if (!done) { done = true; resolve(); } };
				req.onsuccess = finish;
				req.onerror = finish;
				req.onblocked = finish;
				setTimeout(finish, 800);
			} catch (e) { resolve(); }
		});
	}

	function applyUpdate() {
		var offline = isOfflineBuild();
		if (offline) {
			var targetUrl = state.offlineHtmlUrl || state.downloadUrl || DEFAULT_DOWNLOAD;
			if (statusNoteEl) {
				statusNoteEl.textContent = "Opening download for v" + state.latestVersion + ". Open the downloaded HTML file to finish updating.";
			}
			try {
				var a = document.createElement("a");
				a.href = targetUrl;
				a.target = "_blank";
				a.rel = "noopener noreferrer";
				if (state.offlineHtmlUrl && targetUrl === state.offlineHtmlUrl) {
					a.download = "webcraft-" + state.latestVersion + ".html";
				}
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
			} catch (e) {
				try { window.open(targetUrl, "_blank", "noopener,noreferrer"); } catch (e2) {}
			}
			return;
		}
		if (statusNoteEl) {
			statusNoteEl.textContent = "Clearing cached assets and reloading v" + state.latestVersion + "...";
		}
		try {
			if (typeof localStorage !== "undefined") {
				localStorage.removeItem("minecraft-web.shards_v1");
				localStorage.removeItem("minecraft-offline-cache.shards_v1");
				localStorage.removeItem(LS_IGNORED);
			}
		} catch (e) {}
		Promise.all([
			clearCacheStore("minecraft-web"),
			clearCacheStore("minecraft-offline-cache")
		]).then(function () {
			try {
				var u = new URL(location.href);
				u.searchParams.set("updated", state.latestVersion || String(Date.now()));
				location.replace(u.href);
			} catch (e) {
				location.reload();
			}
		});
	}

	function makeButton(label, primary, onClick) {
		var btn = document.createElement("button");
		btn.type = "button";
		btn.textContent = label;
		btn.style.fontFamily = "inherit";
		btn.style.fontSize = "14px";
		btn.style.fontWeight = "600";
		btn.style.padding = "9px 18px";
		btn.style.borderRadius = "4px";
		btn.style.cursor = "pointer";
		btn.style.border = primary ? "2px solid #55cc55" : "2px solid #5a5a5a";
		btn.style.background = primary ? "#2e7d32" : "#3a3a3a";
		btn.style.color = "#ffffff";
		btn.style.textShadow = "1px 1px 0 rgba(0,0,0,0.7)";
		btn.style.minWidth = "112px";
		btn.addEventListener("mouseenter", function () {
			btn.style.background = primary ? "#388e3c" : "#4c4c4c";
		});
		btn.addEventListener("mouseleave", function () {
			btn.style.background = primary ? "#2e7d32" : "#3a3a3a";
		});
		btn.addEventListener("click", onClick);
		return btn;
	}

	function openPrompt() {
		if (!state.available || typeof document === "undefined" || !document.body) { return false; }
		closePrompt();
		try {
			if (document.pointerLockElement && document.exitPointerLock) {
				document.exitPointerLock();
			}
		} catch (e) {}

		var backdrop = document.createElement("div");
		backdrop.id = "webcraft-update-modal";
		backdrop.setAttribute("role", "dialog");
		backdrop.setAttribute("aria-modal", "true");
		backdrop.setAttribute("aria-label", "Update Available");
		backdrop.style.position = "fixed";
		backdrop.style.inset = "0";
		backdrop.style.zIndex = "99999";
		backdrop.style.background = "rgba(0, 0, 0, 0.72)";
		backdrop.style.display = "flex";
		backdrop.style.alignItems = "center";
		backdrop.style.justifyContent = "center";
		backdrop.style.padding = "16px";
		backdrop.style.fontFamily = "system-ui, -apple-system, Segoe UI, Roboto, sans-serif";
		backdrop.style.color = "#f0f0f0";

		var panel = document.createElement("div");
		panel.style.width = "min(520px, 100%)";
		panel.style.maxHeight = "85vh";
		panel.style.display = "flex";
		panel.style.flexDirection = "column";
		panel.style.background = "#1e1e1e";
		panel.style.border = "2px solid #555555";
		panel.style.borderRadius = "6px";
		panel.style.boxShadow = "0 16px 48px rgba(0,0,0,0.65)";
		panel.style.overflow = "hidden";

		var header = document.createElement("div");
		header.style.padding = "16px 20px 12px";
		header.style.borderBottom = "1px solid #333333";
		header.style.background = "#262626";

		var titleRow = document.createElement("div");
		titleRow.style.display = "flex";
		titleRow.style.alignItems = "center";
		titleRow.style.justifyContent = "space-between";
		titleRow.style.gap = "10px";

		var heading = document.createElement("h2");
		heading.textContent = "Update Available";
		heading.style.margin = "0";
		heading.style.fontSize = "18px";
		heading.style.fontWeight = "700";
		heading.style.color = "#ffca28";

		var badge = document.createElement("span");
		badge.textContent = "v" + state.currentVersion + " -> v" + state.latestVersion;
		badge.style.fontSize = "12px";
		badge.style.fontFamily = "ui-monospace, Menlo, Consolas, monospace";
		badge.style.padding = "3px 8px";
		badge.style.borderRadius = "4px";
		badge.style.background = "#333333";
		badge.style.border = "1px solid #4d4d4d";
		badge.style.color = "#a5d6a7";

		titleRow.appendChild(heading);
		titleRow.appendChild(badge);
		header.appendChild(titleRow);

		var sub = document.createElement("div");
		sub.textContent = state.releaseDate
			? ("Released " + state.releaseDate + " — Changelog")
			: "Changelog of changes and fixes";
		sub.style.marginTop = "6px";
		sub.style.fontSize = "12px";
		sub.style.color = "#b0b0b0";
		header.appendChild(sub);

		var body = document.createElement("div");
		body.style.padding = "14px 20px";
		body.style.overflowY = "auto";
		body.style.flex = "1 1 auto";
		body.style.lineHeight = "1.45";
		body.style.fontSize = "13px";

		for (var i = 0; i < state.releases.length; i++) {
			var rel = state.releases[i];
			var section = document.createElement("div");
			if (i > 0) { section.style.marginTop = "14px"; }

			var verTitle = document.createElement("div");
			verTitle.textContent = "v" + rel.version + (rel.date ? (" (" + rel.date + ")") : "");
			verTitle.style.fontWeight = "700";
			verTitle.style.color = "#ffffff";
			verTitle.style.marginBottom = "6px";
			section.appendChild(verTitle);

			var list = document.createElement("ul");
			list.style.margin = "0";
			list.style.paddingLeft = "18px";
			list.style.color = "#dcdcdc";
			for (var j = 0; j < rel.changes.length; j++) {
				var li = document.createElement("li");
				li.textContent = rel.changes[j];
				li.style.marginBottom = "4px";
				list.appendChild(li);
			}
			section.appendChild(list);
			body.appendChild(section);
		}

		var footer = document.createElement("div");
		footer.style.padding = "12px 20px 16px";
		footer.style.borderTop = "1px solid #333333";
		footer.style.background = "#232323";

		var note = document.createElement("div");
		note.textContent = "If you ignore now, you can reopen this anytime from the top-right corner of the main menu.";
		note.style.fontSize = "11px";
		note.style.color = "#9e9e9e";
		note.style.marginBottom = "12px";
		statusNoteEl = note;

		var actions = document.createElement("div");
		actions.style.display = "flex";
		actions.style.justifyContent = "flex-end";
		actions.style.gap = "10px";
		actions.style.flexWrap = "wrap";

		var ignoreBtn = makeButton("Ignore", false, ignoreUpdate);
		var updateLabel = isOfflineBuild() ? "Download Update" : "Update Now";
		var updateBtn = makeButton(updateLabel, true, applyUpdate);

		actions.appendChild(ignoreBtn);
		actions.appendChild(updateBtn);
		footer.appendChild(note);
		footer.appendChild(actions);

		panel.appendChild(header);
		panel.appendChild(body);
		panel.appendChild(footer);
		backdrop.appendChild(panel);
		backdrop.addEventListener("click", function (ev) {
			if (ev.target === backdrop) { closePrompt(); }
		});
		document.body.appendChild(backdrop);
		modalBackdrop = backdrop;

		if (!keyListenerInstalled && typeof window !== "undefined" && window.addEventListener) {
			keyListenerInstalled = true;
			window.addEventListener("keydown", function (ev) {
				if (modalBackdrop && ev.key === "Escape") {
					ev.preventDefault();
					closePrompt();
				}
			});
		}
		return true;
	}

	var api = {
		currentVersion: currentVersion,
		compareVersions: compareVersions,
		collectChangelog: collectChangelog,
		isAvailable: function () { return !!state.available; },
		getAvailableVersion: function () { return state.available ? state.latestVersion : ""; },
		getStatus: function () {
			return {
				checked: state.checked,
				checking: state.checking,
				available: state.available,
				currentVersion: state.currentVersion,
				latestVersion: state.latestVersion,
				releaseDate: state.releaseDate,
				releases: state.releases.slice(),
				downloadUrl: state.downloadUrl,
				offlineHtmlUrl: state.offlineHtmlUrl,
				ignored: state.ignored,
				isOffline: isOfflineBuild(),
				error: state.error
			};
		},
		checkNow: checkNow,
		openPrompt: openPrompt,
		closePrompt: closePrompt,
		ignoreUpdate: ignoreUpdate,
		applyUpdate: applyUpdate
	};

	root.WebcraftUpdater = api;

	// Schedule non-blocking check on opening once TitleScreen appears (with a safe fallback timer)
	try {
		var scheduled = false;
		var runInitialCheck = function () {
			if (scheduled) { return; }
			scheduled = true;
			setTimeout(function () { checkNow(false); }, 150);
		};
		if (root.MinecraftWeb && typeof root.MinecraftWeb.on === "function") {
			root.MinecraftWeb.on("title", runInitialCheck);
		}
		if (typeof setTimeout === "function") {
			setTimeout(runInitialCheck, 4500);
		}
	} catch (e) {}
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));
