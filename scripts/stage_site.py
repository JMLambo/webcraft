#!/usr/bin/env python3
# minecraft-web by chiikabu (https://github.com/chiikabu)
"""Stage the playable web folder from a vanilla client jar, the launcher's asset store and a linked engine.

    python scripts/stage_site.py --jar <.minecraft>/versions/26.3/26.3.jar \\
        --assets <.minecraft>/assets --engine <dir with classes263.wasm> --out <new dir>

Everything in the output comes from those three inputs and this repository:

  index.html, minecraft-web*.js, minecraft-web.css,       page layer (target_teavm_263/wasm-gc,
  minecraft_blobstore.js                          scripts/minecraft_blobstore.js)
  boot-logo.png, favicon.png                      drawn from the jar
  wasm-gc/classes263.wasm (+ runtime)             the engine, copied as given; it must already be
                                                  split (port263/split_huge_wasm.py)
  assets.bin.gz, assets_index.json.gz             jar assets, the launcher's title panorama, the
                                                  shader bake and WebGPU shaders (unifont zips lazy
                                                  under objects/ unless --inline-unifont)
  objects.bin.gz, objects_sha.json                boot object pack (empty by default; regional
                                                  English variants if --pack-english)
  shard_meta.json                                 sha256 of each shard; the page's cache keys
  lang_index.json, sounds_index.json,             what objects/ holds
  lazy_assets.json
  assets/minecraft/sounds.json                    sound manifest
  objects/<2>/<sha1>                              sounds, languages and lazy font zips, fetched on
                                                  demand (hard links into the launcher store)
  version.json, sounds.json, pipelines.json       not fetched by the page; scripts/make_offline.py
                                                  reads them from a staged folder

Two build steps run the game's own classes on a desktop JVM, so a JDK of the game's Java version
(26.3: Java 25) is needed, plus the launcher's version JSON and libraries. Those are looked for
next to the jar and next to the asset store; --version-json and --libraries name other places.

  * The shader bake (scripts/bake_shaders_263.py). The engine cannot draw without it.
    --shader-bake reuses the baked263.bin of an earlier run and needs no JVM.
  * The pipeline list for the WebGPU shaders, which also need naga (cargo install naga-cli).
    Without naga they are left out: WebGL2, the default, does not use them, and ?webgpu falls
    back to WebGL2.

Nothing is fetched from the network. Sounds or languages the launcher store lacks are counted,
named and left out; --download fetches them (sha1-checked) into the store from the server the
launcher uses.

The engine and page files also get .br/.gz siblings (--no-precompress skips them); a server should
send those with Content-Encoding, as serve_minecraft_web.py does, so the browser can keep the engine
in its HTTP cache and reuse its compiled code. The shards (*.bin.gz, *.json.gz) are sent as they are
(no Content-Encoding):

    python scripts/serve_minecraft_web.py --web <out> --port 8262
"""
import argparse
import concurrent.futures
import gzip
import hashlib
import json
import mmap
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
STAGE_CACHE = REPO / "build" / "stage-cache"
UGLIFY_BIN = REPO / "build" / "teavm" / "source" / "core" / "node_modules" / "uglify-js" / "bin" / "uglifyjs"
sys.path.insert(0, str(HERE))
from bake_shaders_263 import library_classpath
import encode_relays
from gen_asset_index import LAZY_UNIFONT_ASSETS, extract_lazy_assets, object_overlay, wanted
from gen_lang_index import langs_of
from gen_sound_index import download, stage

TEMPLATES = REPO / "target_teavm_263" / "wasm-gc"
PAGE_FILES = ("index.html", "minecraft-web.css", "minecraft-web-net.js", "minecraft-web-shell.js",
              "minecraft-web-touch.js", "minecraft-web-mesh.js", "minecraft-web-mesh-worker.js",
              "minecraft-web-simd-kernels.js",
              "minecraft-web-jvm-translator.js", "minecraft-web-jvm-bridge.js",
              "minecraft-web-modrinth.js", "minecraft-web-wgsl.js", "minecraft-web-updater.js")
ENGINE_FILES = ("classes263.wasm", "classes263.wasm-runtime.js")
WGSL_TRANSLATOR_WASM = "minecraft_web_wgsl.wasm"

ENGINE_DEBUG_FILES = ("classes263.wasm-deobfuscator.wasm", "classes263.wasm.teadbg")
PIPELINE_SOURCE = REPO / "game263" / "src" / "desktop" / "java" / "net" / "minecraft" / "web263" / "WgslManifest.java"
BAKE_ASSET = "assets/minecraft/shaders/baked263.bin"
WGSL_ASSETS = "assets/minecraft/shaders/wgsl/"
SOUNDS = "minecraft/sounds/"
SOUND_MANIFEST = "minecraft/sounds.json"
PACK_META = "pack.mcmeta"

BOOT_PACK_LANGUAGE = re.compile(r"en_[a-z]+")

MAX_FUNCTION_BYTES = 7654321

class StageError(Exception):
    pass

def sha256(data):
    return hashlib.sha256(data).hexdigest()

def file_hash(path, kind="sha256"):
    h = hashlib.new(kind)
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()

def find_naga(explicit=None):
    exe = "naga.exe" if os.name == "nt" else "naga"
    cargo_home = os.environ.get("CARGO_HOME")
    candidates = [
        explicit,
        os.environ.get("NAGA"),
        shutil.which("naga"),
        str(Path(cargo_home) / "bin" / exe) if cargo_home else None,
        str(Path.home() / "Tools" / "cargo" / "bin" / exe),
        str(Path.home() / ".cargo" / "bin" / exe),
        str(Path.home() / ".cargo" / "bin" / "naga"),
    ]
    for cand in candidates:
        if not cand:
            continue
        resolved = shutil.which(cand) or cand
        if os.path.isfile(resolved):
            return str(Path(resolved).resolve())
    return None

def find_wgsl_translator_wasm(explicit=None, engine_dir=None):
    candidates = [
        explicit,
        os.environ.get("WGSL_TRANSLATOR_WASM"),
        (Path(engine_dir) / WGSL_TRANSLATOR_WASM) if engine_dir else None,
        REPO / "build" / "wgsl-translator" / WGSL_TRANSLATOR_WASM,
        REPO / "tools" / "wgsl-translator" / "target" / "wasm32-unknown-unknown" / "release" / WGSL_TRANSLATOR_WASM,
    ]
    for cand in candidates:
        if not cand:
            continue
        path = Path(cand)
        if not path.is_file():
            continue
        try:
            with open(path, "rb") as handle:
                if handle.read(8) == b"\0asm\1\0\0\0":
                    return path.resolve()
        except OSError:
            continue
    return None

def naga_fingerprint(naga_path):
    try:
        proc = subprocess.run([naga_path, "--version"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, timeout=10)
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        st = os.stat(naga_path)
        return "%d:%d" % (st.st_size, st.st_mtime_ns)
    except OSError:
        return str(naga_path)

def cache_write_bytes(path, data):
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_name(path.name + ".%d.part" % os.getpid())
        part.write_bytes(data)
        os.replace(part, path)
    except OSError:
        pass

def cache_copy_in(src, dst):
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        part = dst.with_name(dst.name + ".%d.part" % os.getpid())
        shutil.copyfile(src, part)
        os.replace(part, dst)
    except OSError:
        pass

def minify_json_bytes(data):
    try:
        parsed = json.loads(data.decode("utf-8"))
        minified = json.dumps(parsed, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        return minified if len(minified) < len(data) else data
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        return data

def minify_json_assets(files):
    saved = 0
    count = 0
    for name in list(files):
        if not name.lower().endswith(".json"):
            continue
        raw = files[name]
        out = minify_json_bytes(raw)
        if len(out) < len(raw):
            saved += len(raw) - len(out)
            count += 1
            files[name] = out
    return count, saved

def compact_json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("utf-8")

def gz(data):

    return gzip.compress(data, 9, mtime=0)

def megabytes(count):
    return "%.1f MB" % (count / 1e6)

def some(names, limit=4):
    return ", ".join(names[:limit]) + (", ..." if len(names) > limit else "")

def run(command, what, cwd=None):
    result = subprocess.run(command, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, errors="replace")
    if result.returncode:
        raise StageError("%s failed:\n%s" % (what, result.stdout[-4000:]))
    return result.stdout

def launcher_metadata(args):
    path = args.version_json or args.jar.with_suffix(".json")
    if not path.is_file():
        if args.version_json:
            raise StageError("version JSON not found: %s" % path)
        return None, path
    meta = json.loads(path.read_text(encoding="utf-8"))
    if "inheritsFrom" in meta:
        raise StageError("%s is a mod loader profile; pass the vanilla version JSON" % path)
    return meta, path

def find_asset_index(args, meta):
    indexes = args.assets / "indexes"
    name = args.asset_index or (meta or {}).get("assetIndex", {}).get("id")
    if name:
        path = Path(name) if name.endswith(".json") else indexes / (name + ".json")
        if not path.is_file():
            raise StageError("asset index not found: %s (start this version once in the launcher)" % path)
        return path
    found = sorted(indexes.glob("*.json"))
    if len(found) != 1:
        raise StageError("cannot tell which of the %d asset indexes in %s belongs to this jar; "
                         "pass --asset-index or --version-json" % (len(found), indexes))
    return found[0]

def find_jdk(args, meta, meta_path, needed):
    home = os.environ.get("JAVA_HOME")
    java = shutil.which(args.java or (str(Path(home) / "bin" / "java") if home else "java"))
    if not java:
        return None, "no java found"
    java = Path(java)
    if not java.with_name("javac" + java.suffix).is_file():
        return None, "%s is not a JDK (no javac next to it)" % java
    version = subprocess.run([str(java), "-version"], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    major = re.search(r'version "(\d+)', version.stdout)
    if not major or int(major.group(1)) < needed:
        return None, "%s is Java %s" % (java, major.group(1) if major else "?")
    if not meta:
        return None, "no launcher version JSON at %s" % meta_path
    if not args.libraries.is_dir():
        return None, "no launcher libraries at %s" % args.libraries
    return java, None

def uleb(data, at):
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 0x7F) << shift
        if byte < 0x80:
            return value, at
        shift += 7

def check_engine(folder):
    for name in ENGINE_FILES:
        if not (folder / name).is_file():
            raise StageError("engine file missing: %s" % (folder / name))
    if b"callInFiber" not in (folder / ENGINE_FILES[1]).read_bytes():
        raise StageError("%s is unpatched: the link did not finish (patchWasmGCRuntime)" % ENGINE_FILES[1])
    not_wasm = StageError("%s is not a WebAssembly module (is a link running?)" % ENGINE_FILES[0])
    if (folder / ENGINE_FILES[0]).stat().st_size < 8:
        raise not_wasm
    largest = 0
    with open(folder / ENGINE_FILES[0], "rb") as handle, \
            mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ) as data:
        if data[:8] != b"\0asm\1\0\0\0":
            raise not_wasm
        at = 8
        while at < len(data):
            section = data[at]
            size, at = uleb(data, at + 1)
            if section == 10:
                count, body = uleb(data, at)
                for _ in range(count):
                    length, body = uleb(data, body)
                    largest = max(largest, length)
                    body += length
            at += size
    if largest > MAX_FUNCTION_BYTES:
        raise StageError("%s is not split: its largest function is %d bytes and browsers stop at %d. "
                         "Run port263/split_huge_wasm.py on it first." % (ENGINE_FILES[0], largest, MAX_FUNCTION_BYTES))

def jar_assets(jar, index_path, store):
    entries = sorted((e for e in jar.infolist() if not e.is_dir() and wanted(e.filename)), key=lambda e: e.filename)
    try:
        overlay = object_overlay(jar, str(index_path), str(store / "objects"))
    except (OSError, ValueError) as error:
        raise StageError("the launcher store lacks files the asset bundle needs (title panorama, unifont): %s\n"
                         "Start this version once in the launcher, or re-run with --download." % error)
    files = {e.filename: overlay[e.filename] if e.filename in overlay else jar.read(e) for e in entries}
    files.update((name, overlay[name]) for name in sorted(overlay) if name not in files and wanted(name))
    return files

def bake_shaders(args, java, meta_path, work):
    out = work / "baked263.bin"

    log = run([sys.executable, str(HERE / "bake_shaders_263.py"), "--jar", str(args.jar),
               "--version-json", str(meta_path), "--libraries", str(args.libraries),
               "--java", str(java), "--output", str(out)], "shader bake", cwd=work)
    for line in log.splitlines():
        if line.startswith("[bake] pipelines"):
            print("shader bake: " + line[len("[bake] "):])
    return out.read_bytes()

def pipeline_list(args, java, meta_path, work):
    out = work / "pipelines.json"
    classpath = os.pathsep.join([str(args.jar)] + library_classpath(str(meta_path), str(args.libraries)))
    run([str(java), "-Xmx512m", "--class-path", classpath, str(PIPELINE_SOURCE), str(out)],
        "pipeline list (WgslManifest)", cwd=work)
    return out.read_bytes()

def wgsl_modules(files, pipelines, naga, work):
    from webgpu_generate_wgsl import generate
    shaders = work / "assets" / "minecraft" / "shaders"
    for name, data in files.items():
        if name.startswith(("assets/minecraft/shaders/", "assets/minecraft/post_effect/")):
            path = work / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
    out = shaders / "wgsl"
    renderpearl = any(p.get("backend") == "renderpearl" for p in json.loads(pipelines))
    try:
        generate(shaders, out, Path(naga), work / "pipelines.json", emit_locations=renderpearl)
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        raise StageError("WebGPU shader translation failed: %s" % error)
    return {WGSL_ASSETS + path.relative_to(out).as_posix(): path.read_bytes()
            for path in sorted(out.rglob("*")) if path.is_file()}

def bundle(entries):
    index, parts, offset = {}, [], 0
    for name, data in entries:
        index[name] = [offset, len(data)]
        parts.append(data)
        offset += len(data)
    return b"".join(parts), index

def bundle_compact(entries):
    index, parts = {}, []
    for name, data in sorted(entries, key=lambda kv: kv[0]):
        index[name] = len(data)
        parts.append(data)
    return b"".join(parts), index

def intact(store, objects, name, verify=False):
    entry = objects.get(name)
    if not entry:
        return None
    digest = entry["hash"]
    path = store / "objects" / digest[:2] / digest
    try:
        st = path.stat()
    except OSError:
        return None
    if st.st_size != entry["size"]:
        return None
    if verify:
        try:
            data = path.read_bytes()
        except OSError:
            return None
        if len(data) != entry["size"] or hashlib.sha1(data).hexdigest() != digest:
            return None
    return path

def split_present(store, objects, names, verify=False):
    present, missing = [], []
    for name in sorted(names):
        (present if intact(store, objects, name, verify=verify) else missing).append(name)
    return present, missing

def selected(args, objects):
    codes = {"minecraft/lang/%s.json" % code: code for code in langs_of(objects)
             if args.languages == "all" or BOOT_PACK_LANGUAGE.fullmatch(code)}
    sounds = [name for name in objects if name.startswith(SOUNDS)] if args.sounds == "all" else []
    return codes, sounds

def launcher_content(args, objects, notes):
    store = args.assets
    verify = bool(getattr(args, "verify_objects", False))
    codes, names = selected(args, objects)
    listing = {}
    pack_meta = intact(store, objects, PACK_META, verify=verify)
    if pack_meta:
        listing = json.loads(pack_meta.read_text(encoding="utf-8")).get("language", {})
    else:
        notes.append("%s is not in the launcher store: English (US) only" % PACK_META)
        codes = {}
    present, missing = split_present(store, objects, codes, verify=verify)
    if missing:
        notes.append("%d languages missing or damaged in the launcher store, left out: %s"
                     % (len(missing), some([codes[name] for name in missing])))
    languages = {codes[name]: objects[name]["hash"] for name in present}
    listing = {code: entry for code, entry in listing.items() if code == "en_us" or code in languages}

    manifest = intact(store, objects, SOUND_MANIFEST, verify=verify)
    if names and not manifest:
        notes.append("%s is not in the launcher store: no sounds" % SOUND_MANIFEST)
        names = []
    present, lost = split_present(store, objects, names, verify=verify)
    if lost:
        notes.append("%d of %d sounds missing or damaged in the launcher store, left out: %s"
                     % (len(lost), len(names), some(lost)))
    sounds = {name: objects[name]["hash"] for name in present}
    if sounds:
        sound_manifest = minify_json_bytes(manifest.read_bytes())
    else:

        events = json.loads(manifest.read_text(encoding="utf-8")) if manifest else {}
        for event in events.values():
            event["sounds"] = []
        sound_manifest = compact_json(events)
    if missing or lost:
        notes.append("what is still left out is damaged in the store: delete those objects there and re-run"
                     if args.download else "--download fetches what the launcher store lacks")
    return languages, listing, sounds, sound_manifest

def page_images(jar, out):
    from io import BytesIO
    from PIL import Image
    studio = Image.open(BytesIO(jar.read("assets/minecraft/textures/gui/title/mojangstudios.png"))).convert("RGBA")
    half = studio.height // 2
    logo = Image.new("RGBA", (studio.width * 2, half), (0, 0, 0, 0))
    logo.paste(studio.crop((0, 0, studio.width, half)), (0, 0))
    logo.paste(studio.crop((0, half, studio.width, studio.height)), (studio.width, 0))
    logo.save(out / "boot-logo.png", optimize=True)
    grass = Image.open(BytesIO(jar.read("assets/minecraft/textures/block/grass_block_side.png"))).convert("RGBA")
    grass.resize((192, 192), Image.NEAREST).save(out / "favicon.png", optimize=True)

def _minify_js_one(node_bin, uglify_bin, name, raw_bytes, work_dir, use_cache=True):
    cache_path = STAGE_CACHE / ("js-%s.min.js" % sha256(raw_bytes)[:24]) if use_cache else None
    if cache_path and cache_path.is_file():
        cached = cache_path.read_bytes()
        if cached and len(cached) < len(raw_bytes):
            return name, cached, True
    src_path = work_dir / ("in_" + name)
    out_path = work_dir / ("out_" + name)
    try:
        src_path.write_bytes(raw_bytes)
        proc = subprocess.run(
            [node_bin, str(uglify_bin), str(src_path), "-c", "-m",
             "-b", "beautify=false,inline_script=true", "-o", str(out_path)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60,
        )
        if proc.returncode != 0 or not out_path.is_file():
            return name, raw_bytes, False
        minified = out_path.read_bytes()
        if not minified or len(minified) >= len(raw_bytes):
            return name, raw_bytes, False
        if re.search(rb"</script|<!--|\]\]>", minified, re.I):
            return name, raw_bytes, False
        chk = subprocess.run([node_bin, "--check", str(out_path)],
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        if chk.returncode != 0:
            return name, raw_bytes, False
        if cache_path:
            cache_write_bytes(cache_path, minified)
        return name, minified, True
    except (OSError, subprocess.SubprocessError):
        return name, raw_bytes, False

def _apply_relays_to_net_js(args, data):
    src = data.decode("utf-8")
    relays_arg = getattr(args, "relays", None)
    no_relays = getattr(args, "no_relays", False)
    if relays_arg:
        rpath = Path(relays_arg)
        if not rpath.is_file():
            raise StageError("relays file not found: %s" % rpath)
        entries = encode_relays.load_file(str(rpath))
        if not entries:
            raise StageError("no relays found in %s" % rpath)
        patched = encode_relays.patch_source(src, entries)
        return patched.encode("utf-8"), len(entries), str(rpath), True
    existing = encode_relays.count_relays(src)
    if existing > 0:
        return data, existing, "minecraft-web-net.js", False
    default_file = REPO / "relays.local.txt"
    if not no_relays and default_file.is_file():
        entries = encode_relays.load_file(str(default_file))
        if entries:
            patched = encode_relays.patch_source(src, entries)
            return patched.encode("utf-8"), len(entries), "relays.local.txt", True
    return data, 0, "", False

def _minify_css_bytes(data):
    try:
        css = data.decode("utf-8")
        if "</style" in css.lower() or "]]>" in css:
            return data
        out = re.sub(r"/\*.*?\*/", "", css, flags=re.S)
        out = re.sub(r"\s+", " ", out)
        out = re.sub(r"\s*([{};,])\s*", r"\1", out)
        out = re.sub(r":\s+", ":", out)
        out = out.replace(";}", "}").strip()
        if not out or "</style" in out.lower() or "]]>" in out:
            return data
        return out.encode("utf-8")
    except Exception:
        return data

def stage_page(args, jar, out, work):
    sources = [(TEMPLATES / name, name) for name in PAGE_FILES]
    sources.append((HERE / "minecraft_blobstore.js", "minecraft_blobstore.js"))
    node_bin = shutil.which("node")
    minify_enabled = not getattr(args, "no_minify", False)
    do_minify = minify_enabled and bool(node_bin) and UGLIFY_BIN.is_file()
    use_cache = not getattr(args, "no_cache", False)
    js_jobs = []
    relay_info = (0, "")
    for source, name in sources:
        data = source.read_bytes().replace(b"\r\n", b"\n")
        file_cache = use_cache
        if name == "minecraft-web-net.js":
            data, rcount, rsrc, freshly_encoded = _apply_relays_to_net_js(args, data)
            relay_info = (rcount, rsrc)
            if freshly_encoded or rcount > 0:
                file_cache = False
        if do_minify and name.endswith(".js"):
            js_jobs.append((name, data, file_cache))
        elif minify_enabled and name.endswith(".css"):
            (out / name).write_bytes(_minify_css_bytes(data))
        else:
            (out / name).write_bytes(data)
    if js_jobs:
        min_work = work / "jsmin"
        min_work.mkdir(exist_ok=True)
        raw_total = sum(len(d) for _, d, _ in js_jobs)
        min_total = 0
        min_ok = 0
        workers = min(len(js_jobs), max(2, min(os.cpu_count() or 4, 6)))
        with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [pool.submit(_minify_js_one, node_bin, UGLIFY_BIN, name, data, min_work, fcache)
                    for name, data, fcache in js_jobs]
            for fut in futs:
                name, result, ok = fut.result()
                (out / name).write_bytes(result)
                min_total += len(result)
                if ok:
                    min_ok += 1
        print("js minify: %d/%d files, %.2f MB -> %.2f MB (-%.1f%%)" % (
            min_ok, len(js_jobs), raw_total / 1e6, min_total / 1e6,
            100.0 * (1.0 - min_total / max(1, raw_total))))
    try:
        page_images(jar, out)
    except ImportError as error:
        raise StageError("the boot logo and favicon need Pillow (pip install pillow): %s" % error)
    engine = out / "wasm-gc"
    engine.mkdir()
    for name in ENGINE_FILES + ENGINE_DEBUG_FILES:
        if (args.engine / name).is_file():
            shutil.copyfile(args.engine / name, engine / name)
    wgsl_wasm = find_wgsl_translator_wasm(getattr(args, "wgsl_translator_wasm", None), args.engine)
    if wgsl_wasm:
        shutil.copyfile(wgsl_wasm, engine / WGSL_TRANSLATOR_WASM)
    app_ver_src = REPO / "webcraft-version.json"
    app_ver_meta = {}
    if app_ver_src.is_file():
        app_ver_bytes = app_ver_src.read_bytes().replace(b"\r\n", b"\n")
        (out / "webcraft-version.json").write_bytes(app_ver_bytes)
        try:
            app_ver_meta = json.loads(app_ver_bytes.decode("utf-8"))
        except Exception as err:
            raise StageError("webcraft-version.json is invalid JSON: %s" % err)
    html = (out / "index.html").read_text(encoding="utf-8")
    if app_ver_meta:
        meta_pairs = (
            ("webcraft-version", app_ver_meta.get("version", "")),
            ("webcraft-update-feed", app_ver_meta.get("feedUrl", "")),
            ("webcraft-download-url", app_ver_meta.get("downloadUrl", "")),
            ("webcraft-offline-url", app_ver_meta.get("offlineHtmlUrl", "")),
        )
        for mname, mval in meta_pairs:
            if mval:
                safe_val = str(mval).replace("&", "&amp;").replace('"', "&quot;").replace("<", "&lt;").replace(">", "&gt;")
                html = re.sub(
                    r'(<meta\s+name="' + re.escape(mname) + r'"\s+content=")[^"]*(")',
                    lambda m, v=safe_val: m.group(1) + v + m.group(2),
                    html,
                )
        (out / "index.html").write_text(html, encoding="utf-8")
    for needle in ("id=\"boot\"", "__minecraftInstallWebStore"):
        if needle not in html:
            raise StageError("index.html is not the shard launcher (%s missing)" % needle)
    for ref in re.findall(r'(?:src|href)="([^":?#]+)"', html):
        if not (out / ref).is_file():
            raise StageError("index.html loads %s, which was not staged" % ref)
    return relay_info

def build(args, out, work):
    with open(REPO / "port_version.json", encoding="utf-8") as handle:
        port_version = json.load(handle)["version"]
    notes = []

    check_engine(args.engine)
    meta, meta_path = launcher_metadata(args)
    index_path = find_asset_index(args, meta)
    objects = json.loads(index_path.read_text(encoding="utf-8"))["objects"]
    store = args.assets

    with zipfile.ZipFile(args.jar) as jar:
        version_json = jar.read("version.json")
        version = json.loads(version_json)
        if version["id"] != port_version:
            raise StageError("this port is for Minecraft %s; the jar is %s" % (port_version, version["id"]))
        jar_sha1 = file_hash(args.jar, "sha1")
        client = (meta or {}).get("downloads", {}).get("client", {})
        if client.get("sha1") and jar_sha1 != client["sha1"]:
            notes.append("the jar is not the vanilla client that %s names" % meta_path.name)

        if args.download:
            jar_names = {e.filename for e in jar.infolist()}
            codes, names = selected(args, objects)
            names = set(names)
            needed = {name: entry["hash"] for name, entry in objects.items()
                      if name in codes or name in names or name in (PACK_META, SOUND_MANIFEST)
                      or "assets/" + name in jar_names or name.startswith("minecraft/font/")}
            print("downloaded %d objects into %s" % (download(needed, str(store)), store))

        files = jar_assets(jar, index_path, store)
        use_cache = not getattr(args, "no_cache", False)
        manifest_sha = sha256(PIPELINE_SOURCE.read_bytes()) if PIPELINE_SOURCE.is_file() else "none"
        bake_hasher = hashlib.sha256()
        bake_hasher.update((HERE / "bake_shaders_263.py").read_bytes())
        for bake_src in sorted((HERE / "shader_bake_263" / "src").rglob("*.java")):
            bake_hasher.update(bake_src.relative_to(HERE).as_posix().encode("utf-8"))
            bake_hasher.update(bake_src.read_bytes())
        bake_script_sha = bake_hasher.hexdigest()
        bake_cache = STAGE_CACHE / ("baked263-v2-%s.bin" % sha256(
            ("%s:%s:%s" % (jar_sha1, manifest_sha, bake_script_sha)).encode())[:24])
        pipes_cache = STAGE_CACHE / ("pipelines-%s.json" % sha256(
            ("%s:%s" % (jar_sha1, manifest_sha)).encode())[:24])

        java = None
        why = None
        if args.shader_bake:
            baked = args.shader_bake.read_bytes()
        elif use_cache and bake_cache.is_file() and bake_cache.read_bytes()[:4] == b"MCSB":
            baked = bake_cache.read_bytes()
            print("shader bake: cached (%s)" % bake_cache.name)
        else:
            java, why = find_jdk(args, meta, meta_path, int(version.get("java_version", 0)))
            if java:
                baked = bake_shaders(args, java, meta_path, work)
                if use_cache and baked[:4] == b"MCSB":
                    cache_write_bytes(bake_cache, baked)
            else:
                raise StageError("the shader bake runs the game's shader compiler on a Java %s JDK (%s). "
                                 "Pass --java <jdk>/bin/java, or --shader-bake <baked263.bin> from an earlier run."
                                 % (version.get("java_version"), why))
        if baked[:4] != b"MCSB":
            raise StageError("the shader bake has the wrong header")

        if use_cache and pipes_cache.is_file():
            pipelines = pipes_cache.read_bytes()
            (work / "pipelines.json").write_bytes(pipelines)
        else:
            if java is None and why is None:
                java, why = find_jdk(args, meta, meta_path, int(version.get("java_version", 0)))
            pipelines = pipeline_list(args, java, meta_path, work) if java else None
            if pipelines and use_cache:
                cache_write_bytes(pipes_cache, pipelines)

        wgsl_count = 0
        if pipelines and args.naga:
            gen_wgsl_path = HERE / "webgpu_generate_wgsl.py"
            gen_wgsl_sha = sha256(gen_wgsl_path.read_bytes()) if gen_wgsl_path.is_file() else "none"
            wgsl_key = sha256(("%s:%s:%s:%s" % (
                jar_sha1, manifest_sha, gen_wgsl_sha, naga_fingerprint(args.naga))).encode())[:24]
            wgsl_cache = STAGE_CACHE / ("wgsl-%s.zip" % wgsl_key)
            wgsl_files = None
            if use_cache and wgsl_cache.is_file():
                try:
                    with zipfile.ZipFile(wgsl_cache, "r") as zf:
                        wgsl_files = {name: zf.read(name) for name in zf.namelist()}
                    print("wgsl:      cached (%d files, %s)" % (len(wgsl_files), wgsl_cache.name))
                except (OSError, zipfile.BadZipFile):
                    wgsl_files = None
            if wgsl_files is None:
                wgsl_files = wgsl_modules(files, pipelines, args.naga, work)
                if use_cache and wgsl_files:
                    try:
                        wgsl_cache.parent.mkdir(parents=True, exist_ok=True)
                        part = wgsl_cache.with_name(wgsl_cache.name + ".%d.part" % os.getpid())
                        with zipfile.ZipFile(part, "w", zipfile.ZIP_STORED) as zf:
                            for wname, wdata in sorted(wgsl_files.items()):
                                zf.writestr(zipfile.ZipInfo(wname, (1980, 1, 1, 0, 0, 0)), wdata)
                        os.replace(part, wgsl_cache)
                    except OSError:
                        pass
            wgsl_count = len(wgsl_files)
            files.update(wgsl_files)
        elif pipelines:
            notes.append("no WebGPU shaders (naga not found, see --naga); WebGL2, the default, does not use them")
        else:
            notes.append("no pipelines.json and no WebGPU shaders (%s); WebGL2, the default, needs neither" % why)
        files[BAKE_ASSET] = baked
        extra_assets_dir = REPO / "target_teavm_263" / "src" / "main" / "resources" / "assets"
        extra_count = 0
        if extra_assets_dir.is_dir():
            for p in sorted(extra_assets_dir.rglob("*")):
                if p.is_file():
                    rel = "assets/" + p.relative_to(extra_assets_dir).as_posix()
                    files[rel] = p.read_bytes()
                    extra_count += 1
        if extra_count:
            print("extra:     %d bundled web resource asset(s)" % extra_count)
        lazy_assets, lazy_blobs = ({}, {}) if args.inline_unifont else extract_lazy_assets(files, LAZY_UNIFONT_ASSETS)
        json_min_count, json_min_saved = minify_json_assets(files)
        struct_files = {name: files.pop(name) for name in sorted(files) if name.startswith("data/minecraft/structure/")}
        assets, assets_index = bundle_compact(files.items())
        index_json = compact_json(assets_index)
        structures_bin, structures_index = bundle_compact(struct_files.items()) if struct_files else (b"", {})
        structures_index_json = compact_json(structures_index) if struct_files else b""

        languages, listing, sounds, sound_manifest = launcher_content(args, objects, notes)

        merged = ["assets/" + SOUND_MANIFEST] + ["assets/" + name for name in sounds] \
            + ["assets/minecraft/lang/%s.json" % code for code in languages] \
            + list(lazy_assets)
        bundled_keys = set(assets_index) | set(structures_index)
        if set(merged) & bundled_keys:
            raise StageError("launcher objects collide with bundled assets: %s"
                             % some(sorted(set(merged) & bundled_keys)))
        packed = (sorted(digest for code, digest in languages.items() if BOOT_PACK_LANGUAGE.fullmatch(code))
                  if args.pack_english else [])
        if packed:
            objects_bin, objects_map = bundle((digest, (store / "objects" / digest[:2] / digest).read_bytes())
                                              for digest in packed)
        else:
            # 1-byte sentinel (21 B gzipped) so minecraft_blobstore.js (cached && cached.length) hits IDB on warm boots.
            objects_bin, objects_map = b"\x00", {}
        objects_map_json = compact_json(objects_map)

        shard_meta = {
            "v": 1,
            "hasWgsl": bool(wgsl_count),
            "hasSounds": bool(sounds),
            "objectsEmpty": not bool(packed),
            "bakedSha256": sha256(baked),
            "indexSha256": sha256(index_json),
            "assetsSha256": sha256(assets),
            "objectsSha256": sha256(objects_bin),
            "objectsMapSha256": sha256(objects_map_json),
            "shards": [
                {"key": "index", "url": "assets_index.json.gz", "gzip": True},
                {"key": "assets", "url": "assets.bin.gz", "gzip": True},
                {"key": "objects", "url": "objects.bin.gz", "gzip": True},
                {"key": "objectsMap", "url": "objects_sha.json", "gzip": False},
            ],
        }
        if struct_files:
            shard_meta["structuresIndexSha256"] = sha256(structures_index_json)
            shard_meta["structuresSha256"] = sha256(structures_bin)
        outputs = {
            "assets.bin.gz": gz(assets),
            "assets_index.json.gz": gz(index_json),
            "objects.bin.gz": gz(objects_bin),
            "objects_sha.json": objects_map_json,
            "shard_meta.json": json.dumps(shard_meta, separators=(",", ":")).encode() + b"\n",
            "lang_index.json": compact_json({"files": languages, "languages": listing, "lazy": lazy_assets}),
            "lazy_assets.json": compact_json(lazy_assets),
            "sounds_index.json": compact_json(sounds),
            "assets/minecraft/sounds.json": sound_manifest,

            "version.json": version_json,
            "sounds.json": sound_manifest,
        }
        if struct_files:
            outputs["structures.bin.gz"] = gz(structures_bin)
            outputs["structures_index.json.gz"] = gz(structures_index_json)
        if pipelines:
            outputs["pipelines.json"] = pipelines
        if args.raw_assets:
            outputs["assets.bin"] = assets
            outputs["assets_index.json"] = index_json
            if struct_files:
                outputs["structures.bin"] = structures_bin
                outputs["structures_index.json"] = structures_index_json
        for name, data in outputs.items():
            path = out / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

        loose = dict(sounds)
        loose.update((code, digest) for code, digest in languages.items() if digest not in objects_map)
        lazy_inline_bytes = 0
        for lazy_name, (digest, data) in lazy_blobs.items():
            store_obj = store / "objects" / digest[:2] / digest
            if store_obj.is_file() and store_obj.stat().st_size == len(data):
                loose[lazy_name] = digest
            else:
                dst = out / "objects" / digest[:2] / digest
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_bytes(data)
                lazy_inline_bytes += len(data)
        loose_bytes, _, _, gone = stage(loose, str(store), str(out))
        loose_bytes += lazy_inline_bytes
        if gone:
            raise StageError("objects disappeared from the launcher store while staging: %s" % some(gone))
        relay_count, relay_source = stage_page(args, jar, out, work)
        if not args.no_precompress:
            # .br/.gz/.zst siblings of the engine and the page files, sent with Content-Encoding by
            # serve_minecraft_web.py. The uncompressed 57 MB engine is too big for Chrome's HTTP cache,
            # so without them every visit downloads it again and V8's compiled-code cache never applies
            # (measured: warm boot to the title screen 8.9-9.5 s uncompressed, 7.4-7.9 s with .br).
            cached_wasms = []
            for wasm_rel, prefix in ((ENGINE_FILES[0], "wasm"), ("minecraft_web_wgsl.wasm", "wgsl-wasm")):
                wasm_out = out / "wasm-gc" / wasm_rel
                if not wasm_out.is_file():
                    continue
                wasm_sha = file_hash(wasm_out, "sha256") if use_cache else None
                if not wasm_sha:
                    continue
                cmap = {
                    ".br": STAGE_CACHE / ("%s-%s-br%d.br" % (prefix, wasm_sha[:24], args.brotli_quality)),
                    ".gz": STAGE_CACHE / ("%s-%s.gz" % (prefix, wasm_sha[:24])),
                    ".zst": STAGE_CACHE / ("%s-%s-zst19.zst" % (prefix, wasm_sha[:24])),
                }
                for suffix, cpath in cmap.items():
                    if cpath.is_file():
                        dst = wasm_out.with_name(wasm_out.name + suffix)
                        shutil.copyfile(cpath, dst)
                        os.utime(dst, None)
                        print("  %-60s cached %s (%6.1f MB)" % (
                            os.path.relpath(str(wasm_out), str(out)), suffix, dst.stat().st_size / 1e6))
                cached_wasms.append((wasm_out, cmap))
            from serve_minecraft_web import precompress
            precompress(str(out), args.brotli_quality)
            for wasm_out, cmap in cached_wasms:
                for suffix, cpath in cmap.items():
                    dst = wasm_out.with_name(wasm_out.name + suffix)
                    if dst.is_file() and not cpath.is_file():
                        cache_copy_in(dst, cpath)

    print("assets:    %d files, %s (%s gzipped; %d JSON minified, -%s)" % (
        len(assets_index), megabytes(len(assets)), megabytes(len(outputs["assets.bin.gz"])),
        json_min_count, megabytes(json_min_saved)))
    if lazy_assets:
        lazy_total = sum(len(data) for _, data in lazy_blobs.values())
        print("lazy:      %d files, %s (in objects/ via lazy_assets.json)" % (
            len(lazy_assets), megabytes(lazy_total)))
    if wgsl_count:
        print("wgsl:      %d files" % wgsl_count)
    print("languages: %d (%d in the boot pack, %s)" % (
        len(languages) + 1, len(packed), megabytes(len(objects_bin) if packed else 0)))
    print("sounds:    %d" % len(sounds))
    print("objects/:  %d files, %s" % (len(loose), megabytes(loose_bytes)))
    print("engine:    %s" % megabytes((out / "wasm-gc" / ENGINE_FILES[0]).stat().st_size))
    if relay_count:
        print("relays:    %d built-in (obfuscated from %s)" % (relay_count, relay_source))
    else:
        notes.append("no built-in relays configured (add relays.local.txt or pass --relays <file>)")
    wgsl_wasm_out = out / "wasm-gc" / WGSL_TRANSLATOR_WASM
    if wgsl_wasm_out.is_file():
        print("wgsl wasm: %s (%s)" % (megabytes(wgsl_wasm_out.stat().st_size), WGSL_TRANSLATOR_WASM))
    else:
        notes.append("no WebGPU shader pack translator (%s not found in build/wgsl-translator/); "
                     "run 'python build.py wgsl-translator' to build it" % WGSL_TRANSLATOR_WASM)
    for note in notes:
        print("NOTE: " + note)

def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--jar", type=Path, required=True, help="vanilla client jar")
    parser.add_argument("--assets", type=Path, required=True, help="launcher asset store (indexes/ and objects/)")
    parser.add_argument("--engine", type=Path, required=True,
                        help="folder with the split classes263.wasm and classes263.wasm-runtime.js")
    parser.add_argument("--out", type=Path, required=True, help="output folder; must not exist yet")
    parser.add_argument("--version-json", type=Path, help="launcher version JSON (default: next to the jar)")
    parser.add_argument("--libraries", type=Path, help="launcher libraries folder (default: next to the asset store)")
    parser.add_argument("--asset-index", help="asset index id or file (default: the one the version JSON names)")
    parser.add_argument("--java", help="java of a JDK for the game's Java version (default: JAVA_HOME, then PATH)")
    parser.add_argument("--shader-bake", type=Path, help="baked263.bin from an earlier run; skips the bake")
    parser.add_argument("--naga", default=None,
                        help="naga binary for the WebGPU shaders (default: NAGA, PATH, or cargo bin)")
    parser.add_argument("--wgsl-translator-wasm", type=Path, default=None,
                        help="prebuilt minecraft_web_wgsl.wasm for WebGPU shader pack translation "
                             "(default: build/wgsl-translator/minecraft_web_wgsl.wasm)")
    parser.add_argument("--sounds", choices=("all", "none"), default="all",
                        help="all: every sound in the launcher store, under objects/; none: a silent build")
    parser.add_argument("--languages", choices=("all", "english"), default="all",
                        help="all: every language in the launcher store; english: the English variants only")
    parser.add_argument("--pack-english", action="store_true",
                        help="pack regional English variants (en_*) into objects.bin.gz at boot instead of lazy objects/")
    parser.add_argument("--inline-unifont", action="store_true",
                        help="inline unifont.zip and unifont_jp.zip inside assets.bin.gz instead of lazy objects/")
    parser.add_argument("--download", action="store_true",
                        help="fetch objects the launcher store lacks from the launcher's download server")
    parser.add_argument("--verify-objects", action="store_true",
                        help="SHA-1 verify every sound/language object in the launcher store instead of size only")
    parser.add_argument("--no-minify", action="store_true",
                        help="do not minify staged site/*.js with uglify-js even when present")
    parser.add_argument("--relays", type=Path, default=None,
                        help="bake obfuscated built-in relays from this file into staged minecraft-web-net.js "
                             "(default: auto-uses relays.local.txt if present and template has none)")
    parser.add_argument("--no-relays", action="store_true",
                        help="do not auto-load relays.local.txt when staging minecraft-web-net.js")
    parser.add_argument("--no-cache", action="store_true",
                        help="ignore and do not update build/stage-cache/")
    parser.add_argument("--raw-assets", action="store_true",
                        help="also write assets.bin and assets_index.json uncompressed")
    parser.add_argument("--no-precompress", action="store_true",
                        help="skip the .br/.gz siblings of the engine and page files (serve_minecraft_web.py"
                             " sends them with Content-Encoding; without them the engine is not HTTP-cached)")
    parser.add_argument("--brotli-quality", type=int, default=9, choices=range(12), metavar="0-11",
                        help="Brotli quality of the .br siblings (default 9; 11, for release builds, makes the"
                             " engine about 14%% smaller and takes about 4 minutes)")
    args = parser.parse_args()
    args.naga = find_naga(args.naga)
    for name in ("jar", "assets", "engine", "out", "version_json", "libraries", "shader_bake",
                 "wgsl_translator_wasm", "relays"):
        if getattr(args, name):
            setattr(args, name, getattr(args, name).resolve())
    args.libraries = args.libraries or args.assets.parent / "libraries"

    out = args.out
    staging = None
    try:
        if not args.jar.is_file():
            raise StageError("client jar not found: %s" % args.jar)
        if not (args.assets / "indexes").is_dir() or not (args.assets / "objects").is_dir():
            raise StageError("%s is not a launcher asset store (no indexes/ and objects/)" % args.assets)
        if out.exists() and (not out.is_dir() or any(out.iterdir())):
            raise StageError("%s already exists; --out must be a new folder" % out)
        out.parent.mkdir(parents=True, exist_ok=True)

        staging = Path(tempfile.mkdtemp(prefix=out.name + ".", suffix=".staging", dir=out.parent))
        with tempfile.TemporaryDirectory(prefix="stage-site-") as work:
            build(args, staging, Path(work))
        if out.exists():
            out.rmdir()
        staging.rename(out)
        staging = None
    except (StageError, OSError, KeyError, zipfile.BadZipFile, json.JSONDecodeError) as error:
        print("stage_site: %s" % error, file=sys.stderr)
        return 1
    finally:
        if staging:
            shutil.rmtree(staging, ignore_errors=True)
    print("staged %s" % out)
    print("serve:  python scripts/serve_minecraft_web.py --web %s --port 8262" % out)
    return 0

if __name__ == "__main__":
    sys.exit(main())
