// minecraft-web by chiikabu (https://github.com/chiikabu)
//
// Writes shader-warm.json for a staged site: the WebGL2 programs the engine links during its first
// resource reload, with their final shader text. index.html compiles them in a worker while the
// engine is still starting, so on a first visit the engine's own links find them in the GPU
// process's program cache instead of waiting on each one in turn (cold boot to the title screen
// 13.2-13.5 s -> 9.9-10.1 s on a desktop GPU). Run it once per engine build, against the site it is
// for; a list from another build only costs GPU time it does not save.
//
//   node scripts/capture_shader_warm.mjs --url http://localhost:8262/ --out <site>/shader-warm.json
//        [--chrome <chrome.exe>]   (Node 22+; drives a headless Chrome with a throwaway profile)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf("--" + name); return i < 0 ? fallback : args[i + 1]; };
const url = opt("url", "http://localhost:8262/");
const outFile = opt("out", null);
const chromePath = opt("chrome", process.env.BENCH_CHROME || (process.platform === "win32"
	? "C:/Program Files/Google/Chrome/Application/chrome.exe"
	: process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome"));
if (!outFile) { console.error("--out <site>/shader-warm.json is required"); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Records shader text, attribute bindings and transform feedback of each linked program, and the
// extensions the engine turns on. Installed before the page's own scripts, so the text it sees is
// the text after the page's shaderSource rewrites.
const HOOK = `(() => {
	if (typeof WebGL2RenderingContext === "undefined") { return; }
	const P = WebGL2RenderingContext.prototype, shaders = new WeakMap(), programs = new WeakMap(), out = [], exts = new Set();
	const cs = P.createShader, ss = P.shaderSource, as = P.attachShader, ba = P.bindAttribLocation, lp = P.linkProgram, ge = P.getExtension, tf = P.transformFeedbackVaryings;
	const rec = (p) => { let e = programs.get(p); if (!e) { e = { sh: [], attribs: [], tf: null }; programs.set(p, e); } return e; };
	P.createShader = function (type) { const s = cs.call(this, type); if (s) { shaders.set(s, { type, src: null }); } return s; };
	P.shaderSource = function (s, src) { const e = shaders.get(s); if (e) { e.src = String(src); } return ss.call(this, s, src); };
	P.attachShader = function (p, s) { rec(p).sh.push(s); return as.call(this, p, s); };
	P.bindAttribLocation = function (p, i, n) { rec(p).attribs.push([i, n]); return ba.call(this, p, i, n); };
	P.transformFeedbackVaryings = function (p, v, m) { rec(p).tf = [Array.from(v), m]; return tf.call(this, p, v, m); };
	P.linkProgram = function (p) {
		const e = programs.get(p);
		if (e) {
			let vs = null, fs = null;
			for (const s of e.sh) { const x = shaders.get(s); if (x && x.type === this.VERTEX_SHADER) { vs = x.src; } else if (x) { fs = x.src; } }
			out.push({ vs, fs, attribs: e.attribs.slice(), tf: e.tf });
		}
		return lp.call(this, p);
	};
	P.getExtension = function (name) { exts.add(name); return ge.call(this, name); };
	window.__shaderWarmCapture = () => JSON.stringify({ programs: out, exts: [...exts] });
})();`;

const profile = mkdtempSync(join(tmpdir(), "shader-warm-"));
const port = 9500 + Math.floor(Math.random() * 400);
const chrome = spawn(chromePath, [`--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, "--headless=new",
	"--no-first-run", "--no-default-browser-check", "--disable-extensions", "--mute-audio", "--window-size=1000,640", "about:blank"], { stdio: "ignore" });
let code = 1;
try {
	let version = null;
	for (let i = 0; i < 100 && !version; i++) { await sleep(150); try { version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch (e) { /* starting */ } }
	if (!version) { throw new Error("Chrome did not open its debugging port"); }
	const ws = new WebSocket(version.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => { ws.addEventListener("open", resolve); ws.addEventListener("error", reject); });
	let next = 1; const pending = new Map(); let titleSeen = false;
	ws.addEventListener("message", (ev) => {
		const msg = JSON.parse(ev.data);
		if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); if (msg.error) { p.reject(new Error(msg.error.message)); } else { p.resolve(msg.result); } }
		else if (msg.method === "Runtime.consoleAPICalled") {
			const text = msg.params.args.map((a) => a.value !== undefined ? String(a.value) : "").join(" ");
			if (/ screen=TitleScreen overlay=- /.test(text)) { titleSeen = true; }
		}
	});
	const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
		const id = next++; pending.set(id, { resolve, reject });
		ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
	});
	const target = (await send("Target.getTargets")).targetInfos.find((t) => t.type === "page");
	const { sessionId } = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
	await send("Runtime.enable", {}, sessionId);
	await send("Page.enable", {}, sessionId);
	await send("Emulation.setDeviceMetricsOverride", { width: 854, height: 480, deviceScaleFactor: 1, mobile: false }, sessionId);
	await send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK }, sessionId);
	// ?webgl: the warm-up is for the WebGL2 backend; ?noshaderwarm: capture what the engine links itself
	await send("Page.navigate", { url: url + (url.includes("?") ? "&" : "?") + "webgl&noshaderwarm" }, sessionId);
	const end = Date.now() + 300000;
	while (!titleSeen) { if (Date.now() > end) { throw new Error("no title screen within 5 minutes"); } await sleep(250); }
	await sleep(1500);
	const r = await send("Runtime.evaluate", { expression: "window.__shaderWarmCapture ? window.__shaderWarmCapture() : ''", returnByValue: true }, sessionId);
	const cap = JSON.parse(r.result.value || "{}");
	const sources = [], index = new Map(), programs = [], seen = new Set();
	const idx = (s) => { if (!index.has(s)) { index.set(s, sources.length); sources.push(s); } return index.get(s); };
	for (const p of cap.programs || []) {
		if (p.vs == null || p.fs == null) { continue; }
		const key = JSON.stringify([p.vs, p.fs, p.attribs, p.tf]);
		if (seen.has(key)) { continue; }
		seen.add(key);
		programs.push({ vs: idx(p.vs), fs: idx(p.fs), attribs: p.attribs, tf: p.tf });
	}
	if (!programs.length) { throw new Error("the engine linked no WebGL2 programs (did it start on WebGPU?)"); }
	const exts = (cap.exts || []).filter((e) => !/^WEBGL_(debug_renderer_info|lose_context)$/.test(e));
	const body = { v: 1, exts, sources, programs };
	body.id = createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16);
	const text = Buffer.from(JSON.stringify(body));
	writeFileSync(outFile, text);
	// the siblings serve_minecraft_web.py sends with Content-Encoding (written after the file, so newer)
	writeFileSync(outFile + ".gz", gzipSync(text, { level: 9 }));
	writeFileSync(outFile + ".br", brotliCompressSync(text));
	console.log(`shader-warm.json: ${programs.length} programs, ${sources.length} shaders, id ${body.id}`);
	try { await send("Browser.close"); } catch (e) { /* closing */ }
	code = 0;
} catch (e) {
	console.error("capture_shader_warm: " + (e && e.message || e));
} finally {
	await sleep(1500);
	try { chrome.kill(); } catch (e) { /* gone */ }
	try { rmSync(profile, { recursive: true, force: true }); } catch (e) { /* Chrome may still hold it */ }
}
process.exit(code);
